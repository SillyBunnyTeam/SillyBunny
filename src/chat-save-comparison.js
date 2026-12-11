import { isDeepStrictEqual } from 'node:util';

import { isRecognizedChatHeader, parseChatJsonl } from './chat-recovery.js';

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeChatMessageExtraForComparison(extra) {
    if (!isPlainObject(extra)) {
        return extra;
    }

    const normalized = JSON.parse(JSON.stringify(extra));
    if (Object.hasOwn(normalized, 'file')) {
        normalized.files = Array.isArray(normalized.files) ? normalized.files : [];
        if (normalized.file) {
            normalized.files.push(normalized.file);
        }
        delete normalized.file;
    }
    if (Array.isArray(normalized.image_swipes)) {
        normalized.media = Array.isArray(normalized.media) ? normalized.media : [];
        for (const imageUrl of normalized.image_swipes) {
            if (typeof imageUrl === 'string' && imageUrl) {
                normalized.media_display = 'gallery';
                normalized.media.push({ type: 'image', url: imageUrl });
            }
        }
        delete normalized.image_swipes;
    }
    if (Object.hasOwn(normalized, 'image')) {
        normalized.media = Array.isArray(normalized.media) ? normalized.media : [];
        const imageUrl = normalized.image;
        if (typeof imageUrl === 'string' && imageUrl) {
            normalized.media.push({ type: 'image', url: imageUrl });
        }
        if (normalized.media_display === 'gallery' && typeof imageUrl === 'string' && imageUrl) {
            const selectedIndex = normalized.media.findIndex(media => media?.url === imageUrl);
            if (selectedIndex > -1) {
                normalized.media_index = selectedIndex;
            }
        }
        // Retain unknown media entries verbatim so comparison does not discard data or block saves.
        normalized.media = normalized.media.filter((media, index, allMedia) => !isPlainObject(media)
            || typeof media.url !== 'string' || !media.url
            || index === allMedia.findIndex(other => other?.url === media.url));
        delete normalized.image;
    }
    if (Object.hasOwn(normalized, 'video')) {
        normalized.media = Array.isArray(normalized.media) ? normalized.media : [];
        if (typeof normalized.video === 'string' && normalized.video) {
            normalized.media.push({ type: 'video', url: normalized.video });
        }
        delete normalized.video;
    }

    // Remove empty hydration containers so on-disk chats without media/files
    // compare identical to in-memory hydrated chats whose media/files arrays were initialized to [].
    if (Array.isArray(normalized.media) && normalized.media.length === 0) {
        delete normalized.media;
        if (normalized.media_display === 'gallery') {
            delete normalized.media_display;
        }
        if (normalized.media_index === 0) {
            delete normalized.media_index;
        }
    }
    if (Array.isArray(normalized.files) && normalized.files.length === 0) {
        delete normalized.files;
    }
    return normalized;
}

function normalizeChatMessageForComparison(message, chatMetadata, messageCount) {
    // Reparse JSONL data so retained and synthesized nested values share one realm for strict comparison.
    const normalized = JSON.parse(JSON.stringify(message));
    normalized.extra = normalizeChatMessageExtraForComparison(normalized.extra);
    if (normalized.is_user || normalized.extra?.isSmallSys) {
        return normalized;
    }

    if (!Array.isArray(normalized.swipes)) {
        normalized.swipes = [normalized.mes ?? ''];
    }
    if (typeof normalized.swipe_id !== 'number') {
        normalized.swipe_id = 0;
    }
    const createSwipeInfo = () => {
        const info = { extra: {} };
        for (const key of ['send_date', 'gen_started', 'gen_finished']) {
            if (normalized[key] !== undefined) {
                info[key] = normalized[key];
            }
        }
        return info;
    };
    if (!Array.isArray(normalized.swipe_info)) {
        normalized.swipe_info = normalized.swipes.map(createSwipeInfo);
    }
    for (let index = 0; index < normalized.swipes.length; index++) {
        if (typeof normalized.swipes[index] !== 'string') {
            normalized.swipes[index] = '';
        }
        if (!isPlainObject(normalized.swipe_info[index])) {
            normalized.swipe_info[index] = createSwipeInfo();
        } else {
            // Client hydration normalizes swipe_info.extra alongside message.extra, so unnormalized inactive swipes would cause false diffs.
            normalized.swipe_info[index].extra = normalizeChatMessageExtraForComparison(normalized.swipe_info[index].extra);
        }
    }

    const activeSwipe = normalized.swipe_id;
    if (typeof normalized.swipes[activeSwipe] === 'string' && isPlainObject(normalized.swipe_info[activeSwipe])) {
        if (chatMetadata.tainted || messageCount > 1) {
            normalized.swipes[activeSwipe] = normalized.mes;
        }
        const swipeInfo = normalized.swipe_info[activeSwipe];
        for (const key of ['send_date', 'gen_started', 'gen_finished']) {
            if (normalized[key] === undefined) {
                delete swipeInfo[key];
            } else {
                swipeInfo[key] = normalized[key];
            }
        }
        if (normalized.extra === undefined) {
            delete swipeInfo.extra;
        } else {
            swipeInfo.extra = JSON.parse(JSON.stringify(normalized.extra));
        }
    }
    return normalized;
}

// Row-level comparison helpers avoid JSON.parse/normalization on byte-equal chat rows.
export function parseStrictPlainJsonObject(line) {
    let parsed;
    try {
        parsed = JSON.parse(line);
    } catch {
        return null;
    }
    if (parsed === null || typeof parsed !== 'object') {
        return null;
    }
    const prototype = Object.getPrototypeOf(parsed);
    if (prototype !== Object.prototype && prototype !== null) {
        return null;
    }
    return parsed;
}

/**
 * Splits serialized UTF-8 chat text into non-blank lines for fast comparison,
 * matching `parseChatJsonl` (strips UTF-8 BOM only at offset 0, skips blank lines, strips trailing `\r`).
 * @param {string} rawText
 * @returns {{ lines: string[], hasBom: boolean, isCanonical: boolean }}
 */
export function splitChatLinesForComparison(rawText) {
    const serialized = String(rawText ?? '');
    const hasBom = serialized.charCodeAt(0) === 0xFEFF;
    const text = hasBom ? serialized.slice(1) : serialized;
    const rawSplit = text.split('\n');
    const lines = [];
    let hasBlankOrCr = false;
    for (let index = 0; index < rawSplit.length; index++) {
        const line = rawSplit[index];
        if (line.trim() === '') {
            hasBlankOrCr = true;
            continue;
        }
        if (line.endsWith('\r')) {
            hasBlankOrCr = true;
            lines.push(line.slice(0, -1));
        } else {
            lines.push(line);
        }
    }
    return {
        lines,
        hasBom,
        isCanonical: !hasBom && !hasBlankOrCr,
    };
}

export function normalizeChatHeaderForComparison(headerRecord, { ignoreDerivedMetadata = true } = {}) {
    if (!isRecognizedChatHeader(headerRecord)) {
        return null;
    }
    const sourceMetadata = isPlainObject(headerRecord.chat_metadata) ? headerRecord.chat_metadata : {};
    const chatMetadata = { ...sourceMetadata };
    delete chatMetadata.integrity;
    if (ignoreDerivedMetadata) {
        delete chatMetadata.chat_id_hash;
        if (isPlainObject(chatMetadata.variables) && Object.keys(chatMetadata.variables).length === 0) {
            delete chatMetadata.variables;
        }
    }
    return { chat_metadata: chatMetadata };
}

function getChatSaveComparisonRecords(data, { ignoreDerivedMetadata = true } = {}) {
    const parsedChat = parseChatJsonl(String(data ?? ''));
    if (parsedChat.status !== 'ok') {
        return null;
    }

    const [header, ...messages] = parsedChat.records;
    const chatMetadata = { ...header.chat_metadata };
    delete chatMetadata.integrity;
    if (ignoreDerivedMetadata) {
        delete chatMetadata.chat_id_hash;
        if (isPlainObject(chatMetadata.variables) && Object.keys(chatMetadata.variables).length === 0) {
            delete chatMetadata.variables;
        }
    }

    // Chat loads retain chat_metadata but discard and recreate the outer header envelope.
    return [
        { chat_metadata: chatMetadata },
        ...messages.map(message => normalizeChatMessageForComparison(message, chatMetadata, messages.length)),
    ];
}

export function isSameChatSaveContentLegacy(left, right, options = {}) {
    const leftRecords = getChatSaveComparisonRecords(left, options);
    const rightRecords = getChatSaveComparisonRecords(right, options);
    return leftRecords !== null && rightRecords !== null && isDeepStrictEqual(leftRecords, rightRecords);
}

// True when the incoming save keeps the existing metadata and every message unchanged
// and in order, so it can only append without rolling back another client's metadata changes.
export function isChatSaveExtensionLegacy(newSerializedChat, existingSerializedChat, options = {}) {
    const incomingRecords = getChatSaveComparisonRecords(newSerializedChat, options);
    const existingRecords = getChatSaveComparisonRecords(existingSerializedChat, options);
    if (incomingRecords === null || existingRecords === null) {
        return false;
    }

    const [incomingHeader, ...incomingMessages] = incomingRecords;
    const [existingHeader, ...existingMessages] = existingRecords;
    return isDeepStrictEqual(incomingHeader, existingHeader)
        && incomingMessages.length >= existingMessages.length
        && isDeepStrictEqual(incomingMessages.slice(0, existingMessages.length), existingMessages);
}

/**
 * Row-level fast comparison equivalent to `isSameChatSaveContentLegacy`.
 * Parses only row 0 and differing message rows (`i >= 1`), skipping byte-equal rows.
 * @param {{ lines: string[], header?: object|null, validated?: boolean }} incoming
 * @param {{ lines: string[], header?: object|null, validated?: boolean }} existing
 * @param {{ ignoreDerivedMetadata?: boolean }} [options]
 * @returns {boolean}
 */
export function isSameChatSaveContentFast(incoming, existing, { ignoreDerivedMetadata = true } = {}) {
    const inLines = incoming?.lines;
    const diskLines = existing?.lines;
    if (!Array.isArray(inLines) || !Array.isArray(diskLines) || inLines.length === 0 || diskLines.length === 0) {
        return false;
    }
    if (inLines.length !== diskLines.length) {
        return false;
    }

    const inHeaderRaw = incoming.header ?? parseStrictPlainJsonObject(inLines[0]);
    const diskHeaderRaw = existing.header ?? parseStrictPlainJsonObject(diskLines[0]);
    if (!inHeaderRaw || !diskHeaderRaw) {
        return false;
    }
    const inHeaderNorm = normalizeChatHeaderForComparison(inHeaderRaw, { ignoreDerivedMetadata });
    const diskHeaderNorm = normalizeChatHeaderForComparison(diskHeaderRaw, { ignoreDerivedMetadata });
    if (!inHeaderNorm || !diskHeaderNorm || !isDeepStrictEqual(inHeaderNorm, diskHeaderNorm)) {
        return false;
    }

    const messageCount = inLines.length - 1;
    const inValidated = incoming.validated === true;
    const diskValidated = existing.validated === true;

    for (let index = 1; index < inLines.length; index++) {
        const inLine = inLines[index];
        const diskLine = diskLines[index];
        if (inLine === diskLine) {
            if (!inValidated && !diskValidated && !parseStrictPlainJsonObject(inLine)) {
                return false;
            }
            continue;
        }

        const inMsg = parseStrictPlainJsonObject(inLine);
        const diskMsg = parseStrictPlainJsonObject(diskLine);
        if (!inMsg || !diskMsg) {
            return false;
        }
        const normIn = normalizeChatMessageForComparison(inMsg, inHeaderNorm.chat_metadata, messageCount);
        const normDisk = normalizeChatMessageForComparison(diskMsg, diskHeaderNorm.chat_metadata, messageCount);
        if (!isDeepStrictEqual(normIn, normDisk)) {
            return false;
        }
    }
    return true;
}

/**
 * Row-level fast extension check equivalent to `isChatSaveExtensionLegacy`.
 * Falls back to exact legacy full compare whenever normalization context `(tainted, messageCount > 1)`
 * differs (`n_disk === 1 && n_in > 1 && !tainted` or differing `tainted`).
 * @param {{ lines: string[], header?: object|null, validated?: boolean, rawText?: string, getRawText?: () => string }} incoming
 * @param {{ lines: string[], header?: object|null, validated?: boolean, rawText?: string, getRawText?: () => string }} existing
 * @param {{ ignoreDerivedMetadata?: boolean }} [options]
 * @returns {boolean}
 */
export function isChatSaveExtensionFast(incoming, existing, { ignoreDerivedMetadata = true } = {}) {
    const inLines = incoming?.lines;
    const diskLines = existing?.lines;
    if (!Array.isArray(inLines) || !Array.isArray(diskLines) || inLines.length === 0 || diskLines.length === 0) {
        return false;
    }

    const inMessageCount = inLines.length - 1;
    const diskMessageCount = diskLines.length - 1;
    if (inMessageCount < diskMessageCount) {
        return false;
    }

    const inHeaderRaw = incoming.header ?? parseStrictPlainJsonObject(inLines[0]);
    const diskHeaderRaw = existing.header ?? parseStrictPlainJsonObject(diskLines[0]);
    if (!inHeaderRaw || !diskHeaderRaw) {
        return false;
    }
    const inHeaderNorm = normalizeChatHeaderForComparison(inHeaderRaw, { ignoreDerivedMetadata });
    const diskHeaderNorm = normalizeChatHeaderForComparison(diskHeaderRaw, { ignoreDerivedMetadata });
    if (!inHeaderNorm || !diskHeaderNorm) {
        return false;
    }

    const inTainted = Boolean(inHeaderNorm.chat_metadata.tainted);
    const diskTainted = Boolean(diskHeaderNorm.chat_metadata.tainted);

    if (inTainted !== diskTainted || (diskMessageCount === 1 && inMessageCount > 1 && !diskTainted)) {
        const inRaw = incoming.rawText ?? (typeof incoming.getRawText === 'function' ? incoming.getRawText() : inLines.join('\n'));
        const diskRaw = existing.rawText ?? (typeof existing.getRawText === 'function' ? existing.getRawText() : diskLines.join('\n'));
        return isChatSaveExtensionLegacy(inRaw, diskRaw, { ignoreDerivedMetadata });
    }

    if (!isDeepStrictEqual(inHeaderNorm, diskHeaderNorm)) {
        return false;
    }

    const inValidated = incoming.validated === true;
    const diskValidated = existing.validated === true;

    for (let index = 1; index < diskLines.length; index++) {
        const inLine = inLines[index];
        const diskLine = diskLines[index];
        if (inLine === diskLine) {
            if (!inValidated && !diskValidated && !parseStrictPlainJsonObject(inLine)) {
                return false;
            }
            continue;
        }

        const inMsg = parseStrictPlainJsonObject(inLine);
        const diskMsg = parseStrictPlainJsonObject(diskLine);
        if (!inMsg || !diskMsg) {
            return false;
        }
        const normIn = normalizeChatMessageForComparison(inMsg, inHeaderNorm.chat_metadata, inMessageCount);
        const normDisk = normalizeChatMessageForComparison(diskMsg, diskHeaderNorm.chat_metadata, diskMessageCount);
        if (!isDeepStrictEqual(normIn, normDisk)) {
            return false;
        }
    }

    if (!inValidated) {
        for (let index = diskLines.length; index < inLines.length; index++) {
            if (!parseStrictPlainJsonObject(inLines[index])) {
                return false;
            }
        }
    }

    return true;
}

/**
 * Classifies a save that would replace an existing chat with substantially less content
 * using precomputed non-blank row counts (avoiding redundant full-string splits).
 * A chat payload carries one metadata header, so a length below two rows has no messages at all.
 * @param {number} newRowCount Incoming chat row count.
 * @param {number} existingRowCount Current non-blank row count on disk.
 * @returns {''|'emptied'|'shrink'} Reason the save is destructive, or an empty string.
 */
export function getDestructiveChatSaveReasonByCount(newRowCount, existingRowCount) {
    if (existingRowCount < 2) {
        return '';
    }

    if (newRowCount < 2) {
        return 'emptied';
    }

    if (existingRowCount <= 5) {
        return '';
    }

    return newRowCount < existingRowCount * 0.5 ? 'shrink' : '';
}
