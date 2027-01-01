/**
 * What the list shows for a chat, worked out in the browser for a chat that is loaded. It must give the answer of
 * `summarizeChatRecords()` in `src/conversation-schema.js` for the same messages (a test runs both), so that a badge
 * does not change when the page loads the list from the server again.
 */

const PREVIEW_LENGTH = 160;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const SUMMARY_FIELDS = Object.freeze(['messageCount', 'lastMessageAt', 'preview', 'previewKind', 'unread', 'lastMessageRole', 'hasUserMessage']);
const EMPTY_SUMMARY = Object.freeze({ messageCount: 0, lastMessageAt: 0, preview: '', previewKind: '', unread: 0, lastMessageRole: '', hasUserMessage: false });

function isTimestamp(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIMESTAMP;
}

function isUserLine(message) {
    return message.is_user === true || message.role === 'user';
}

function isSystemLine(message) {
    return message.is_system === true || message.role === 'system';
}

function getLineTime(message) {
    if (isTimestamp(message.created_at)) {
        return message.created_at;
    }
    const parsed = typeof message.send_date === 'string' ? Date.parse(message.send_date) : Number.NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function getLineRole(message) {
    if (isUserLine(message)) {
        return 'user';
    }
    if (isSystemLine(message)) {
        return 'system';
    }
    return message.role === 'member' ? 'member' : 'character';
}

function getPreviewKind(message, preview) {
    if (preview) {
        return '';
    }
    const extra = message.extra;
    const medium = Array.isArray(extra?.media) ? extra.media.find(item => item?.url) : null;
    if (medium) {
        const type = medium.type ?? 'image';
        return ['image', 'video', 'audio'].includes(type) ? type : 'file';
    }
    if (typeof extra?.image_url === 'string' && extra.image_url) {
        return 'image';
    }
    return Array.isArray(extra?.files) && extra.files.some(item => item?.url) ? 'file' : '';
}

function toPreview(text) {
    // `[^<>]` ends a tag at the next "<": with `[^>]` every lone "<" scanned to the end of the text, so the time grew with its square.
    return String(text ?? '').replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LENGTH);
}

export function truncateConversationReplyPreview(value, maxLength = 160) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

export function stripPreviewText(messageText) {
    // `[^<>]` ends a tag at the next "<": with `[^>]` every lone "<" scanned to the end of the text, so the time grew with its square.
    return String(messageText || '')
        .replace(/<[^<>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 130);
}

/**
 * @param {object[]} messages The messages of the chat, without its header.
 * @param {string} readThrough The id of the last message that the user has seen. Empty: nothing was read. An id that
 * names no message counts no unread message.
 * @returns {{ messageCount: number, lastMessageAt: number, preview: string, previewKind: string, unread: number, lastMessageRole: string, hasUserMessage: boolean }}
 */
export function summarizeChat(messages, readThrough) {
    const last = messages[messages.length - 1];
    let firstUnread = 0;
    if (readThrough) {
        const readIndex = messages.findIndex(message => message.id === readThrough);
        firstUnread = readIndex < 0 ? messages.length : readIndex + 1;
    }
    const preview = last ? toPreview(last.mes) : '';
    return {
        messageCount: messages.length,
        lastMessageAt: last ? getLineTime(last) : 0,
        preview,
        previewKind: last ? getPreviewKind(last, preview) : '',
        unread: messages.slice(firstUnread).filter(message => !isUserLine(message) && !isSystemLine(message)).length,
        lastMessageRole: last ? getLineRole(last) : '',
        hasUserMessage: messages.some(isUserLine),
    };
}

export function pickSummary(entry) {
    return Object.fromEntries(SUMMARY_FIELDS.map(field => [field, entry?.[field] ?? EMPTY_SUMMARY[field]]));
}

export function recomputeAggregates(view) {
    const chats = view.chats ?? [];
    const latest = chats.reduce((best, entry) => ((entry.lastMessageAt ?? 0) > (best.lastMessageAt ?? 0) ? entry : best), { lastMessageAt: 0, preview: '', previewKind: '', lastMessageRole: '' });
    view.messageCount = chats.reduce((sum, entry) => sum + (entry.messageCount ?? 0), 0);
    view.unread = chats.reduce((sum, entry) => sum + (entry.unread ?? 0), 0);
    view.lastMessageAt = latest.lastMessageAt ?? 0;
    view.preview = latest.preview ?? '';
    view.previewKind = latest.previewKind ?? '';
    view.lastMessageRole = latest.lastMessageRole ?? '';
    view.hasUserMessage = chats.some(entry => entry.hasUserMessage);
}
