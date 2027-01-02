import { t } from '../i18n.js';
import { playMessageSound } from '../power-user.js';
import { raiseNotice, settleNotices, withdrawNotice } from '../sillybunny-request-errors.js';
import { CHROME_IDS, CONVERSATION_OPENED_EVENT, CONVERSATION_UNREAD_CHANGED_EVENT, CONVERSATION_UNREAD_DATASET, SAFE_TOAST_OPTIONS } from './constants.js';
import {
    clearLegacyConversationUnreadStorage,
    getCharacterForAvatar,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationRecord,
    getConversationKey,
    getConversationName,
    getCurrentCharAvatar,
    shouldSurfaceConversationNotification,
} from './context.js';
import { conversationData } from './conversation-data-browser.js';
import { selectConversation } from './lazy-parts.js';
import { stripPreviewText } from './conversation-summary.js';
import { getSettings } from './settings-store.js';
import { conversationState } from './state.js';

/** The messages after the read marker that the user has not seen, in one chat or in the whole conversation. */
export function getUnreadCount(avatar, { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const view = getConversationRecord(avatar, { groupId, personaId });
    if (!view) {
        return 0;
    }
    return chatId ? view.chats.find(chat => chat.id === chatId)?.unread ?? 0 : view.unread ?? 0;
}

/**
 * Sets the read marker of a chat, or of every chat of the conversation, to its last message. A chat that is not loaded
 * is loaded first, because its last message is not in the list.
 * @returns {Promise<void>}
 */
export async function markConversationRead(avatar, { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const view = getConversationRecord(avatar, { groupId, personaId });
    if (!view) {
        return;
    }
    const chats = chatId ? view.chats.filter(chat => chat.id === chatId) : view.chats;
    await Promise.all(chats.filter(chat => chat.unread > 0).map(chat => conversationData.markRead({ conversationId: view.id, chatId: chat.id })));
}

export function clearUnreadCount(avatar, options = {}) {
    return markConversationRead(avatar, options);
}

/** A conversation counts toward the badges when its character is in the library (a group: when one of its members is). */
function isUnreadConversationCountable(view) {
    return view.characters.some(avatar => getCharacterForAvatar(avatar));
}

/**
 * Marks every conversation of the current persona as read.
 * @returns {Promise<{ changed: boolean, cleared: number, removedLegacy: number }>} `cleared` is the number of messages that were unread.
 */
export async function clearAllConversationUnreadCounts() {
    const personaId = getConversationPersonaId();
    const views = conversationData.list({ personaId }).filter(view => view.unread > 0 && isUnreadConversationCountable(view));
    const cleared = views.reduce((sum, view) => sum + view.unread, 0);
    await Promise.all(views.map(view => Promise.all(view.chats.filter(chat => chat.unread > 0).map(chat => conversationData.markRead({ conversationId: view.id, chatId: chat.id })))));
    const removedLegacy = clearLegacyConversationUnreadStorage();
    const changed = cleared > 0 || removedLegacy > 0;
    if (changed) {
        updateConversationNotificationIndicators();
    }

    return { changed, cleared, removedLegacy };
}

function getTotalUnreadCount() {
    return conversationData.totalUnread(getConversationPersonaId(), isUnreadConversationCountable);
}

export function getBadgeLabel(count) {
    return count > 99 ? '99+' : String(count || '');
}

function getDocumentTitleBase() {
    const currentTitle = String(document.title || '').replace(/^\(\d+\+?\)\s+/, '').trim();
    if (!conversationState.originalDocumentTitle || /^\(\d+\+?\)\s+/.test(conversationState.originalDocumentTitle)) {
        conversationState.originalDocumentTitle = currentTitle || 'SillyBunny';
    }
    return conversationState.originalDocumentTitle;
}

// The badge canvas is 32 px, so it starts from the 32 px logo and draws it 1:1, with no scaling.
const BADGE_FAVICON_SELECTOR = 'link[rel~="icon"][sizes="32x32"]';

export function getFaviconLink() {
    let link = document.querySelector(BADGE_FAVICON_SELECTOR) ?? document.querySelector('link[rel~="icon"]');
    if (!(link instanceof HTMLLinkElement)) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
    }

    if (!conversationState.originalFaviconHref && link.href) {
        conversationState.originalFaviconHref = link.href;
    }
    return link;
}

function updateConversationTitleBadge(totalUnread = getTotalUnreadCount()) {
    const baseTitle = getDocumentTitleBase();
    document.title = totalUnread > 0 ? `(${getBadgeLabel(totalUnread)}) ${baseTitle}` : baseTitle;
}

export function updateConversationFaviconBadge(totalUnread = getTotalUnreadCount()) {
    const link = getFaviconLink();
    const sourceHref = conversationState.originalFaviconHref || link.href;
    if (!sourceHref) {
        return;
    }

    const token = ++conversationState.faviconUpdateToken;
    if (totalUnread <= 0) {
        link.href = sourceHref;
        return;
    }

    const image = new Image();
    image.onload = () => {
        if (token !== conversationState.faviconUpdateToken) {
            return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            return;
        }

        // The 32 px logo is drawn by hand, so a smoothed copy would blur its pixels.
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 0, 0, 32, 32);
        ctx.fillStyle = '#fb7185';
        ctx.beginPath();
        ctx.arc(23, 9, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1b1f26';
        ctx.font = '700 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(totalUnread > 9 ? '9+' : String(totalUnread), 23, 9);
        try {
            link.href = canvas.toDataURL('image/png');
        } catch (error) {
            console.warn('Conversation Mode: favicon badge failed', error);
        }
    };
    image.onerror = () => {
        if (token === conversationState.faviconUpdateToken) {
            link.href = sourceHref;
        }
    };
    image.src = sourceHref;
}

function updateListToggleBadge(totalUnread = getTotalUnreadCount()) {
    const badge = document.querySelector(`#${CHROME_IDS.listToggle} .sb-conversation-list-toggle-badge`);
    if (!(badge instanceof HTMLElement)) {
        return;
    }

    badge.textContent = getBadgeLabel(totalUnread);
    badge.hidden = totalUnread <= 0;
}

/**
 * The unread badge of the control for the chat mode: the count and its accessible name, or null when none shows. A user in
 * Conversation Mode does not need it, because the list there holds the counts.
 * @param {number} totalUnread
 * @param {boolean} workspaceOpen
 * @returns {{ text: string, name: string }|null}
 */
export function describeModeToggleUnread(totalUnread, workspaceOpen) {
    if (workspaceOpen || !(totalUnread > 0)) {
        return null;
    }

    const text = getBadgeLabel(totalUnread);
    return { text, name: `${text} Unread` };
}

/** Publishes the badge of `describeModeToggleUnread()` for the top bar, and sends the event when it changes. */
export function updateModeToggleUnread(totalUnread = getTotalUnreadCount()) {
    const badge = describeModeToggleUnread(totalUnread, Boolean(conversationState.conversationWorkspaceOpen));
    const text = badge?.text ?? '';
    const name = badge?.name ?? '';
    const { dataset } = document.documentElement;
    if ((dataset[CONVERSATION_UNREAD_DATASET.text] ?? '') === text && (dataset[CONVERSATION_UNREAD_DATASET.name] ?? '') === name) {
        return;
    }

    if (badge) {
        dataset[CONVERSATION_UNREAD_DATASET.text] = text;
        dataset[CONVERSATION_UNREAD_DATASET.name] = name;
    } else {
        delete dataset[CONVERSATION_UNREAD_DATASET.text];
        delete dataset[CONVERSATION_UNREAD_DATASET.name];
    }
    window.dispatchEvent(new CustomEvent(CONVERSATION_UNREAD_CHANGED_EVENT, { detail: { text, name } }));
}

export function updateConversationNotificationIndicators() {
    const totalUnread = getTotalUnreadCount();
    updateListToggleBadge(totalUnread);
    updateConversationTitleBadge(totalUnread);
    updateConversationFaviconBadge(totalUnread);
    updateModeToggleUnread(totalUnread);
}

export function getActiveConversationKey() {
    if (!conversationState.conversationWorkspaceOpen) {
        return '';
    }

    return getConversationKey(getCurrentCharAvatar(), conversationState.conversationSelectedGroupId || '');
}

export function isConversationActive(avatar, groupId = getConversationGroupIdForAvatar(avatar), { chatId = '', personaId = getConversationPersonaId() } = {}) {
    const currentPersonaId = getConversationPersonaId();
    const conversationRecord = getConversationRecord(avatar, { groupId, personaId });
    return Boolean(
        conversationState.conversationWorkspaceOpen
        && avatar
        && personaId === currentPersonaId
        && getConversationKey(avatar, groupId || '', { personaId }) === getActiveConversationKey()
        && (!chatId || chatId === conversationRecord?.activeChatId),
    );
}

/**
 * Opens a conversation, and one chat of it, by their ids. Its members, its chats and its persona can have changed since a message
 * named it. An editor with changes asks first, before anything has changed.
 * @param {string} conversationId
 * @param {{ chatId?: string }} [options]
 * @returns {Promise<boolean>} False when the user stays, or when the conversation, the chat or all its characters are gone.
 */
export async function openConversationById(conversationId, { chatId = '' } = {}) {
    const find = () => {
        const view = conversationData.get(conversationId);
        const avatar = view?.characters.find(member => getCharacterForAvatar(member));
        return avatar && (!chatId || hasConversationChat({ conversationId, chatId })) ? { view, avatar } : null;
    };
    const { confirmActiveEditorLeave } = await import('../sillybunny-editor/navigation.js');
    if (!find() || !await confirmActiveEditorLeave()) {
        return false;
    }
    const target = find();
    if (!target) {
        return false;
    }
    const { view, avatar } = target;
    const isOpened = await selectConversation(avatar, { chatId, groupId: view.kind === 'group' ? view.id : null, personaId: view.personaId, showToast: false });
    return Boolean(isOpened) && getActiveConversationKey() === conversationId;
}

/** @param {{ conversationId: string, chatId: string }} address */
export const hasConversationChat = ({ conversationId, chatId }) => Boolean(conversationData.get(conversationId)?.chats.some(({ id }) => id === chatId));

const messageNoticeOf = conversationId => `conversation-message:${conversationId}`;

/** One notification for each conversation, with its newest message, however many come. It goes once the user has read or opened the chat of that message. */
function showMessageNotice(avatar, message, { chatId = '', groupId = null, personaId = getConversationPersonaId() } = {}) {
    const conversationId = getConversationKey(avatar, groupId || '', { personaId });
    const values = { conversation: conversationId, chat: chatId || conversationData.get(conversationId)?.activeChatId || '' };
    const name = message.name || getCharacterForAvatar(avatar)?.name || 'Character';
    const { run, holds } = createMessageAction(values);
    raiseNotice(messageNoticeOf(conversationId), {
        type: 'info',
        title: t`New message from ${name}`,
        text: stripPreviewText(message.mes) || 'New Conversation message',
        from: { conversation: conversationId, ...(!groupId && { avatar }) },
        timeOut: 6000,
        onclick: run,
        action: { name: 'open-conversation', values },
        holds,
    });
}

/** Before that, nobody can say that a conversation is gone. */
export const isListLoaded = () => conversationData.status().state === 'ready';

/** What the notification of a new message does, also after a load of the page. @param {{ conversation: string, chat: string }} values */
export function createMessageAction({ conversation, chat }) {
    let wasUnread = false;
    return {
        run: () => openConversationById(conversation, { chatId: chat }),
        holds: () => {
            if (!isListLoaded()) {
                return true;
            }
            const view = conversationData.get(conversation);
            const entry = view?.chats.find(({ id }) => id === chat);
            if (!entry || (getActiveConversationKey() === conversation && view.activeChatId === chat)) {
                return false;
            }
            // A chat whose read marker names no message counts nothing as unread, so a count of 0 says only then that it was read.
            const isRead = wasUnread && !(entry.unread > 0);
            wasUnread ||= entry.unread > 0;
            return !isRead;
        },
    };
}

export function notifyNewConversationMessage(avatar, message, shouldNotify, { chatId = '', groupId = null, personaId = getConversationPersonaId() } = {}) {
    updateConversationNotificationIndicators();
    if (!shouldNotify || !message || message.role === 'user' || message.role === 'system') {
        return;
    }

    const settings = getSettings(avatar, { groupId, personaId });
    if (!shouldSurfaceConversationNotification(settings)) {
        return;
    }

    try {
        playMessageSound({ force: true });
    } catch (error) {
        console.warn('Conversation Mode: notification sound failed', error);
    }

    showMessageNotice(avatar, message, { chatId, groupId, personaId });
}

/** Tells the user about a reminder that no further try will deliver, until a late reply delivers it or the user deletes it. */
export function reportMissedReminder({ id: conversationId }, reminder) {
    const name = (reminder.avatar && getCharacterForAvatar(reminder.avatar)?.name) || getConversationName(conversationId);
    const time = new Date(reminder.triggerAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    const values = { conversation: conversationId, reminder: reminder.id };
    const { run, holds } = createReminderAction(values);
    raiseNotice(`conversation-reminder:${conversationId}:${reminder.id}`, {
        type: 'error',
        title: t`Reminder from ${name} could not be delivered`,
        text: t`“${reminder.text}” was due at ${time}`,
        from: { conversation: conversationId },
        onclick: run,
        action: { name: 'open-reminder', values },
        holds,
    });
}

/** What the notification of a missed reminder does, also after a load of the page. @param {{ conversation: string, reminder: string }} values */
export function createReminderAction({ conversation, reminder }) {
    return {
        async run() {
            if (await openConversationById(conversation)) {
                const { openConversationDetails } = await import('./chrome.js');
                await openConversationDetails(conversation, { page: 'behaviour' });
            }
        },
        holds: () => !isListLoaded() || conversationData.get(conversation)?.reminders.some(({ id, fired }) => id === reminder && !fired) === true,
    };
}

/** The list is read again every few seconds while it fails, and the user is told once until it is back. */
let isListMissing = false;
const LIST_NOTICE = 'conversation-list';
const saveNoticeOf = ({ conversationId, chatId }) => `conversation-save:${conversationId}:${chatId}`;

function showListStatus(state) {
    if (state === 'failed' && !isListMissing) {
        isListMissing = true;
        raiseNotice(LIST_NOTICE, { type: 'error', title: t`Your conversations could not be loaded`, text: t`SillyBunny will try again automatically`, kept: false });
    } else if (state === 'ready') {
        isListMissing = false;
        withdrawNotice(LIST_NOTICE);
    }
}

function showDataError({ code, address, unsaved }) {
    if (address && unsaved) {
        // The newest messages exist only in this page.
        raiseNotice(saveNoticeOf(address), {
            type: 'error',
            title: t`Your conversation with ${getConversationName(address.conversationId)} could not be saved`,
            text: code === 'integrity'
                ? t`Another page or device is currently editing this conversation. Keep this page open until the chat saves`
                : t`Check the server connection and keep this page open until the chat saves`,
            from: { conversation: address.conversationId },
            critical: true,
            kept: false,
            holds: () => hasConversationChat(address),
        });
    } else if (address && code === 'destructive') {
        withdrawNotice(saveNoticeOf(address));
        globalThis.toastr?.error?.(t`Saving them would have removed most of its messages`, t`Your changes to the conversation with ${getConversationName(address.conversationId)} were undone`, { ...SAFE_TOAST_OPTIONS, about: `conversation-undone:${address.conversationId}:${address.chatId}`, from: { conversation: address.conversationId } });
    } else if (code === 'not_found') {
        globalThis.toastr?.error?.(t`The conversation no longer exists`, t`Your change could not be saved`, { ...SAFE_TOAST_OPTIONS, preventDuplicates: true });
    } else {
        globalThis.toastr?.error?.('Try the change again', 'A conversation change was not saved', { ...SAFE_TOAST_OPTIONS, preventDuplicates: true });
    }
}

function showDataEvent(event) {
    if (event.type === 'status') {
        showListStatus(event.status.state);
    } else if (event.type === 'error') {
        showDataError(event);
    } else if (event.type === 'saved') {
        withdrawNotice(saveNoticeOf(event.address));
    } else if (event.type === 'list' || event.type === 'chat') {
        settleNotices();
    } else if (event.type === 'conflict') {
        // The page has merged the server's chat with its own. What it added itself is still to be saved, and that can fail again.
        if (!event.unsaved) {
            withdrawNotice(saveNoticeOf(event.address));
        }
        if (event.lostEdits > 0 || event.lostDeletes > 0) {
            globalThis.toastr?.warning?.(t`Some of your edits or deletions on this page were replaced`, t`Your conversation with ${getConversationName(event.address.conversationId)} changed elsewhere`, { ...SAFE_TOAST_OPTIONS, preventDuplicates: true, from: { conversation: event.address.conversationId } });
        }
    }
}

/**
 * Tells the user when the conversations of the page cannot be read or saved, and lets each message go once it no longer holds. A
 * conversation or a chat that is deleted leaves the list only when the server has deleted it.
 */
export function installConversationDataNotices() {
    conversationData.subscribe(showDataEvent);
    // The event comes before the chat is chosen, and the chat of an open workspace can change without it.
    window.addEventListener(CONVERSATION_OPENED_EVENT, () => setTimeout(settleNotices));
}
