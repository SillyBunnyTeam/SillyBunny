import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import _ from 'lodash';
import sanitize from 'sanitize-filename';

import { chatInfoCache, currentTimeNs } from './chat-io-fastpath.js';
import { formatBytes, isPathUnderParent, tryParse } from './util.js';

// Incremental matcher scans each message once instead of rescanning matchBuffer on every line.
const INCREMENTAL_MATCHER_SYMBOL = Symbol('createIncrementalChatMatcher');

/**
 * Truncates a chat preview message to its trailing 400 characters.
 * @param {string} [lastMessage] The message to truncate
 * @returns {string} A truncated preview of the last message or empty string if no messages
 */
export function getPreviewMessage(lastMessage) {
    const strlen = 400;

    if (!lastMessage) {
        return '';
    }

    return lastMessage.length > strlen
        ? '...' + lastMessage.substring(lastMessage.length - strlen)
        : lastMessage;
}

/**
 * @typedef {(textArray: string[]) => boolean} ChatMatchFunction
 */

/**
 * Builds an O(M×F) fragment matcher for `/api/chats/search` using a `Set` of remaining unmatched fragments.
 * Remains callable as a standard `ChatMatchFunction` `(textArray: string[]) => boolean` for `file_id` checks.
 * @param {string[]} fragments Lowercased non-empty query fragments
 * @returns {ChatMatchFunction}
 */
export function createFragmentSearchMatcher(fragments) {
    const uniqueFragments = [...new Set(fragments)];
    const matcher = (textArray) => {
        if (uniqueFragments.length === 0) {
            return true;
        }
        const remaining = new Set(uniqueFragments);
        for (const text of textArray) {
            const lower = String(text ?? '').toLowerCase();
            for (const fragment of remaining) {
                if (lower.includes(fragment)) {
                    remaining.delete(fragment);
                    if (remaining.size === 0) {
                        return true;
                    }
                }
            }
        }
        return false;
    };
    matcher[INCREMENTAL_MATCHER_SYMBOL] = () => {
        const remaining = new Set(uniqueFragments);
        return (messageText) => {
            if (remaining.size === 0) {
                return true;
            }
            const lower = String(messageText ?? '').toLowerCase();
            for (const fragment of remaining) {
                if (lower.includes(fragment)) {
                    remaining.delete(fragment);
                    if (remaining.size === 0) {
                        return true;
                    }
                }
            }
            return false;
        };
    };
    return matcher;
}

/**
 * @typedef {Object} ChatInfo
 * @property {string} [file_id] - The name of the chat file (without extension)
 * @property {string} [file_name] - The name of the chat file (with extension)
 * @property {string} [file_size] - The size of the chat file in a human-readable format
 * @property {number} [chat_items] - The number of chat items in the file
 * @property {number} [token_estimate] - The approximate number of tokens in the chat
 * @property {string} [mes] - The last message in the chat
 * @property {number|string} [last_mes] - The timestamp of the last message
 * @property {object} [chat_metadata] - Additional chat metadata
 * @property {object[]} [preview_messages] - Trailing messages captured for chat list previews
 * @property {boolean} [match] - Whether the chat matches the search criteria
 */

/**
 * Reads the information from a chat file.
 * Uses a bounded stat-tuple cache when no search matcher is supplied, and O(M×F) incremental matching when supplied a fragment matcher.
 * @param {string} pathToFile - Path to the chat file
 * @param {object} [additionalData] - Additional data to include in the result
 * @param {boolean} [withMetadata] - Whether to read chat metadata
 * @param {ChatMatchFunction|null} [matcher] - Optional function to match messages
 * @param {number} [previewMessageLimit] - Optional trailing message count to include as previews
 * @returns {Promise<ChatInfo>}
 */
export async function getChatInfo(pathToFile, additionalData = {}, withMetadata = false, matcher = null, previewMessageLimit = 0) {
    try {
        const parsedPath = path.parse(pathToFile);
        const validatedAtNs = currentTimeNs();
        // Bigint stat preserves full 64-bit NTFS inode IDs for ChatInfoCache validation.
        const stats = await fs.promises.stat(pathToFile, { bigint: true });
        const fileSize = Number(stats.size);
        const mtimeMs = typeof stats.mtimeNs === 'bigint'
            ? Number(stats.mtimeNs) / 1_000_000
            : Number(stats.mtimeMs);
        const hasMatcher = (typeof matcher === 'function');
        const previewLimit = Math.max(0, Number(previewMessageLimit) || 0);

        /** @type {ChatInfo} */
        const chatData = {
            match: false,
            file_id: parsedPath.name,
            file_name: parsedPath.base,
            file_size: formatBytes(fileSize),
            chat_items: 0,
            token_estimate: 0,
            mes: '[The chat is empty]',
            last_mes: mtimeMs,
            ...additionalData,
        };

        if (fileSize === 0) {
            return chatData;
        }

        if (!hasMatcher) {
            const cachedInfo = chatInfoCache.getIfStatMatches(pathToFile, stats, previewLimit);
            if (cachedInfo) {
                chatData.chat_items = cachedInfo.chatItems;
                chatData.token_estimate = cachedInfo.tokenEstimate;
                chatData.mes = cachedInfo.mes;
                chatData.last_mes = cachedInfo.lastMes;
                chatData.match = true;
                if (withMetadata && cachedInfo.chatMetadataJson !== null) {
                    chatData.chat_metadata = JSON.parse(cachedInfo.chatMetadataJson);
                }
                if (previewLimit > 0 && cachedInfo.previewMessagesJson !== null) {
                    const cachedPreviews = JSON.parse(cachedInfo.previewMessagesJson);
                    chatData.preview_messages = cachedPreviews.length > previewLimit
                        ? cachedPreviews.slice(-previewLimit)
                        : cachedPreviews;
                }
                return chatData;
            }
        }

        const incrementalMatcher = hasMatcher && typeof matcher[INCREMENTAL_MATCHER_SYMBOL] === 'function'
            ? matcher[INCREMENTAL_MATCHER_SYMBOL]()
            : null;

        const fileStream = fs.createReadStream(pathToFile);
        const rl = readline.createInterface({
            input: fileStream,
            crlfDelay: Infinity,
        });

        return await new Promise((res, rej) => {
            let lastLine;
            let itemCounter = 0;
            let hasAnyMatch = false;
            let matchBuffer = [];
            let messageCharacters = 0;
            let capturedChatMetadata = null;
            const previewMessages = [];

            fileStream.once('error', rej);
            rl.once('error', rej);

            rl.on('line', (line) => {
                const isMessageLine = itemCounter > 0;
                let jsonData = null;

                if (!isMessageLine) {
                    jsonData = tryParse(line);
                    if (jsonData && _.isObjectLike(jsonData.chat_metadata)) {
                        capturedChatMetadata = jsonData.chat_metadata;
                        if (withMetadata) {
                            chatData.chat_metadata = jsonData.chat_metadata;
                        }
                    }
                }

                if (isMessageLine) {
                    jsonData = tryParse(line);
                    if (jsonData) {
                        // Nothing catches a throw in this event, and converting some objects to a string throws, so only string text counts.
                        const messageText = typeof jsonData.mes === 'string' ? jsonData.mes : '';
                        messageCharacters += messageText.length;

                        if (hasMatcher && !hasAnyMatch) {
                            if (incrementalMatcher) {
                                if (incrementalMatcher(messageText)) {
                                    hasAnyMatch = true;
                                }
                            } else {
                                matchBuffer.push(messageText);
                                if (matcher(matchBuffer)) {
                                    hasAnyMatch = true;
                                    matchBuffer = [];
                                }
                            }
                        }

                        if (previewLimit > 0) {
                            previewMessages.push(jsonData);
                            if (previewMessages.length > previewLimit) {
                                previewMessages.shift();
                            }
                        }
                    }
                }
                itemCounter++;
                lastLine = line;
            });
            rl.on('close', () => {
                if (!lastLine) {
                    res(chatData);
                    return;
                }

                const jsonData = tryParse(lastLine);
                if (jsonData && (jsonData.name || jsonData.character_name || jsonData.chat_metadata)) {
                    chatData.chat_items = (itemCounter - 1);
                    // Expose a cheap chat length indicator for chat selectors.
                    chatData.token_estimate = Math.round(messageCharacters / 4);
                    chatData.mes = jsonData.mes || '[The message is empty]';
                    chatData.last_mes = jsonData.send_date || new Date(Math.round(mtimeMs)).toISOString();
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    if (previewLimit > 0) {
                        chatData.preview_messages = previewMessages;
                    }

                    const existingCached = chatInfoCache.getIfStatMatches(pathToFile, stats, 0);
                    if (!existingCached || previewLimit >= existingCached.previewLimitCached) {
                        chatInfoCache.set(pathToFile, stats, {
                            chatItems: chatData.chat_items,
                            tokenEstimate: chatData.token_estimate,
                            mes: chatData.mes,
                            lastMes: chatData.last_mes,
                            chatMetadataJson: capturedChatMetadata !== null ? JSON.stringify(capturedChatMetadata) : null,
                            previewLimitCached: previewLimit,
                            previewMessagesJson: previewLimit > 0 ? JSON.stringify(previewMessages) : null,
                        }, validatedAtNs);
                    }

                    res(chatData);
                } else {
                    console.warn('Found an invalid or corrupted last line in a chat file:', pathToFile);
                    chatData.chat_items = Math.max(itemCounter - 2, 0);
                    chatData.token_estimate = Math.round(messageCharacters / 4);
                    chatData.mes = '[The message is empty]';
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    if (previewLimit > 0) {
                        chatData.preview_messages = previewMessages;
                    }
                    res(chatData);
                }
            });
        });
    } catch (error) {
        if (error?.code === 'ENOENT') {
            console.warn('Chat file was deleted while it was being scanned:', pathToFile);
            return { match: false };
        }
        console.error('Failed to read chat info:', pathToFile, error);
        return {};
    }
}

export async function getListableGroupChatInfo(chatFilePath, id) {
    const chatInfo = await getChatInfo(chatFilePath);
    const fileName = String(chatInfo?.file_name ?? '').trim();

    if (fileName) {
        return chatInfo;
    }

    const fallbackFileName = sanitize(`${id}.jsonl`);
    const fallbackFileId = path.parse(fallbackFileName).name;
    const normalizedChatInfo = chatInfo && typeof chatInfo === 'object' ? chatInfo : {};

    // Keep corrupted group chats visible so chat selectors do not enter empty-list retry storms.
    return {
        ...normalizedChatInfo,
        file_id: String(normalizedChatInfo.file_id ?? '').trim() || fallbackFileId,
        file_name: fallbackFileName,
    };
}

// Group files keep chat IDs as clients send them, so a joined chat path must stay inside the group chats folder.
/**
 * Joins a chat ID from a group's chat list into the path of its chat file.
 * @param {string} groupChatsDirectory Group chats folder
 * @param {unknown} chatId Chat ID from a group's chat list
 * @returns {string|null} Path of the chat file, or null when the ID names no file inside the group chats folder
 */
export function getGroupChatPath(groupChatsDirectory, chatId) {
    if (typeof chatId !== 'string' && typeof chatId !== 'number') {
        return null;
    }

    const chatFilePath = path.join(groupChatsDirectory, `${chatId}.jsonl`);
    return isPathUnderParent(groupChatsDirectory, chatFilePath) ? chatFilePath : null;
}
