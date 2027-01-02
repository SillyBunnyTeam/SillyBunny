import {
    characters,
    chat_metadata,
    getCurrentChatId,
    getRequestHeaders,
    isChatLoading,
    queueChatFileChange,
    refreshCsrfToken,
    saveChatConditional,
    saveChatDebounced,
    saveSettings,
    saveSettingsDebounced,
    this_chid,
} from '../script.js';
import { fetchChatRaw, fetchGroupChatRaw } from './chat-reload-guard.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { extension_settings } from './extensions.js';
import { selected_group } from './group-chats.js';
import { compressRequest } from './request-compression.js';
import { isTemporaryChat } from './sillybunny-temporary-chat-state.js';
import { delay } from './utils.js';

/*
 * The lists of files in the Data Bank. An upload, a dialog or a download can take long, and the user can open another chat meanwhile. So
 * each of them takes the owner of the list once, at its start, and the file goes to that owner.
 */

const LOAD_POLL_MS = 50;
const MAX_CONFLICTS = 3;

/**
 * @typedef {object} AttachmentOwner Whose list a file is in
 * @property {string} source One of `ATTACHMENT_SOURCE`
 * @property {string} [avatar] The character of the list, or of the chat of the list
 * @property {string} [name] The name of that character
 * @property {string} [group] The group of the chat of the list
 * @property {string} [file] The chat of the list. Without it, no file holds the chat that is open.
 */

/**
 * @param {string} source One of `ATTACHMENT_SOURCE`
 * @returns {AttachmentOwner} The owner of that list at this moment
 */
export function getAttachmentOwner(source) {
    if (source !== 'character' && source !== 'chat') return { source };
    const { avatar, name } = characters[this_chid] ?? {};
    if (source === 'character') return { source, avatar };
    const file = isTemporaryChat() ? undefined : getCurrentChatId();
    return selected_group ? { source, group: String(selected_group), file } : { source, avatar, name, file };
}

/** @param {AttachmentOwner} owner The owner of the list of a chat */
function isOpen({ group, avatar, file }) {
    const open = getAttachmentOwner('chat');
    return open.file === file && open.group === group && open.avatar === avatar;
}

/** The metadata of a chat that loads is still that of the chat before it, and the load replaces it. @param {AttachmentOwner} owner */
async function waitForLoad(owner) {
    while (owner.file && isChatLoading && isOpen(owner)) await delay(LOAD_POLL_MS);
}

/**
 * Changes the list of an owner, also when its chat is not open any more.
 * @template {{ url: string }} T
 * @param {AttachmentOwner} owner
 * @param {(list: T[]) => T[]} change
 * @returns {Promise<boolean>} False when the owner is gone or its chat file could not be changed. The list is as it was then.
 */
export async function changeAttachments(owner, change) {
    const changed = list => change(Array.isArray(list) ? list : []);
    if (owner.source === 'global') {
        extension_settings.attachments = changed(extension_settings.attachments);
        saveSettingsDebounced();
        return true;
    }
    if (owner.source === 'character') {
        if (!characters.some(({ avatar }) => avatar === owner.avatar)) return false;
        extension_settings.character_attachments ??= {};
        extension_settings.character_attachments[owner.avatar] = changed(extension_settings.character_attachments[owner.avatar]);
        saveSettingsDebounced();
        return true;
    }

    for (let conflicts = 0; conflicts < MAX_CONFLICTS;) {
        await waitForLoad(owner);
        if (isOpen(owner)) {
            chat_metadata.attachments = changed(chat_metadata.attachments);
            // Opening another chat waits for a debounced save of the chat, and drops one of its metadata.
            saveChatDebounced();
            return true;
        }
        if (!owner.file) return false;
        const result = await changeClosedChat(owner, changed);
        if (result === 'saved') return true;
        if (result === 'failed') return false;
        if (result === 'conflict') conflicts++;
    }
    return false;
}

/**
 * Saves the list of an owner now.
 * @param {AttachmentOwner} owner
 * @returns {Promise<boolean>} Whether a reload of the page would read the list as it is
 */
export async function saveAttachments(owner) {
    if (owner.source !== 'chat') return await saveSettings(0, { returnResult: true }) === true;
    // A chat that was left was saved then, and a chat without a file ends with the page.
    return !owner.file || !isOpen(owner) || await saveChatConditional() === true;
}

/**
 * Changes the list in the file of a chat that is not open. The server compares the save with the file that was read, so what another page
 * saves in between is never overwritten.
 * @param {AttachmentOwner} owner
 * @param {(list: unknown) => object[]} changed
 * @returns {Promise<'saved'|'failed'|'conflict'|'opened'>}
 */
async function changeClosedChat(owner, changed) {
    const { avatar, name, group, file } = owner;
    try {
        return await queueChatFileChange(async (signal) => {
            if (isOpen(owner)) return 'opened';
            const headers = getRequestHeaders();
            const { messages, metadata } = group
                ? await fetchGroupChatRaw({ chatId: file, headers })
                : await fetchChatRaw({ characterName: name, fileName: file, avatarUrl: avatar, headers });
            if (isOpen(owner)) return 'opened';

            const chat = [{ chat_metadata: { ...metadata, attachments: changed(metadata.attachments) }, user_name: 'unused', character_name: 'unused' }, ...messages];
            const body = JSON.stringify(group ? { id: file, chat } : { ch_name: name, file_name: file, avatar_url: avatar, chat });
            const response = await fetchWithCsrfRetry(group ? '/api/chats/group/save' : '/api/chats/save',
                () => compressRequest({ method: 'POST', headers: getRequestHeaders(), cache: 'no-cache', body, signal }), { refreshCsrfToken });
            const { error, integrity } = await response.json().catch(() => ({}));
            if (!response.ok) {
                if (error === 'integrity') return 'conflict';
                throw new Error(`The chat was not saved: HTTP ${response.status}`);
            }

            // A chat that was already opening can have read its file before this save.
            await waitForLoad(owner);
            if (isOpen(owner) && chat_metadata.integrity !== integrity) {
                chat_metadata.attachments = changed(chat_metadata.attachments);
                chat_metadata.integrity = integrity;
            }
            return 'saved';
        });
    } catch (error) {
        console.error('[Data Bank] Could not change the files of a chat that is not open:', error);
        return 'failed';
    }
}
