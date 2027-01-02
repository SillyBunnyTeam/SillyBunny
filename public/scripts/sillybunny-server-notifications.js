/*
 * What the server has to tell the user, in words. Two things come here: the entries of the list that the server keeps for the
 * account (src/sillybunny-notifications.js), and what it adds to an answer (noteServerAnswer() in sillybunny-request-errors.js).
 * The server sends kinds and values, never text or markup. An entry becomes a notice of the page like any other message, and the
 * server hears of it when the notice goes.
 */

import { getRequestHeaders, isGenerating } from '../script.js';
import { t } from './i18n.js';
import { getChatName, getTargetKey, isOpenChat, openRoleplayChat } from './server-generations.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { hasNotice, noteServerAnswer, raiseNotice, reportFailure, withdrawNotice } from './sillybunny-request-errors.js';
import { notificationStore } from './sillybunny-toast-motion.js';

const API = '/api/sillybunny/notifications';
/** The most ids that the server takes at once. */
const MAX_DISMISSALS = 40;
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * @typedef {{ id: string, kind: string, time: number, values: Record<string, any> }} ServerNotification
 * @typedef {object} Words What `raiseNotice()` takes, and `onPress`, which returns false when it could not do what the notice says.
 * @property {'info'|'warning'|'error'} type
 * @property {string} title
 * @property {string} text
 * @property {import('./server-generations.js').ChatTarget} [chat]
 * @property {import('./sillybunny-toast-form.js').MessageSource} [from]
 * @property {() => boolean} [holds]
 * @property {() => unknown} [onPress]
 */

const openServerPage = () => void openShellTarget('server');

/** @type {Record<string, (values: Record<string, any>) => Words>} */
const WORDS = {
    'backups-failing': () => ({
        type: 'error',
        title: t`Your backups could not be saved`,
        text: t`Check that the server has free disk space and can write to its backups folder`,
        from: { page: 'data-security' },
    }),
    'backup-incomplete': ({ count }) => ({
        type: 'warning',
        title: t`Your backup is incomplete`,
        text: count === 1 ? t`1 file was left out of the archive` : t`${count} files were left out of the archive`,
        from: { page: 'data-security' },
    }),
    'reply-ready': ({ chat: file, preview, avatar, group }) => {
        const target = { chat: group ? { group } : { avatar }, file };
        return {
            type: 'info',
            title: t`Reply in “${getChatName(target)}” is ready`,
            text: preview,
            chat: target,
            holds: () => !isOpenChat(target),
            onPress: () => openReply(target),
        };
    },
    'plugin-failed': ({ plugin }) => ({
        type: 'error',
        title: t`Server plugin “${plugin}” could not start`,
        text: t`Please check SillyBunny’s server console for details`,
        from: { page: 'server' },
        onPress: openServerPage,
    }),
    'migration-incomplete': ({ count }) => ({
        type: 'error',
        title: count === 1 ? t`1 user file could not be moved` : t`${count} user files could not be moved`,
        text: t`Please check SillyBunny’s server console for details`,
        from: { page: 'server' },
    }),
};

/** The entries that have a notice now. @type {Set<string>} */
const shown = new Set();
/** Entries that the user pressed, while the press still does its work. Their notices are gone, and the server has not heard of it. */
const pressed = new Set();
/** Entries that the user dismissed, until the server has confirmed it. */
const dismissed = new Set();

const keyOf = id => `server:${id}`;

/**
 * @param {ServerNotification} notification
 * @param {{ banner?: boolean }} [options] Without `banner` the entry goes straight into the list, at the time when it happened.
 */
export function showServerNotification(notification, { banner = false } = {}) {
    const { id, kind, time, values } = notification;
    // A server that is newer than this page can know more kinds.
    if (!Object.hasOwn(WORDS, kind) || [shown, pressed, dismissed].some(ids => ids.has(id))) {
        return;
    }
    const { onPress, ...notice } = WORDS[kind](values);
    raiseNotice(keyOf(id), {
        ...notice,
        ...(onPress && { onclick: () => press(notification, onPress) }),
        ...(!banner && { raisedAt: time }),
        kept: false, // The server keeps it.
    });
    if (hasNotice(keyOf(id))) {
        shown.add(id);
    }
}

/** @param {ServerNotification} notification @returns {string} */
const describePressFailure = ({ kind, values: { chat: file, avatar, group } }) => (kind === 'reply-ready'
    ? t`The chat with “${getChatName({ chat: group ? { group } : { avatar }, file })}” could not be opened`
    : t`The Server page could not be opened`);

/** The notice goes as it is pressed. An action that could not do what it says, and returns false, brings it back. */
async function press(notification, onPress) {
    const { id } = notification;
    shown.delete(id);
    pressed.add(id);
    let isDone = false;
    try {
        isDone = await onPress() !== false;
    } catch (error) {
        reportFailure(describePressFailure(notification), error);
    }
    pressed.delete(id);
    if (isDone) {
        dismiss([id]);
    } else {
        showServerNotification(notification);
    }
}

/** Takes notices away whose entry the server no longer has. */
function withdraw(ids) {
    for (const id of ids) {
        shown.delete(id);
        withdrawNotice(keyOf(id));
    }
}

const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout?.(REQUEST_TIMEOUT_MS) });

/** One request at a time, so that no answer about the list is older than the one before it. @type {Promise<unknown>} */
let lastRequest = Promise.resolve();
function inOrder(request) {
    const result = lastRequest.then(request);
    lastRequest = result.catch(() => {});
    return result;
}

/** What fails stays in `dismissed`, and goes with the next dismissal or the next look at the list. */
async function sendDismissals() {
    const ids = [...dismissed].slice(0, MAX_DISMISSALS);
    if (!ids.length) {
        return;
    }
    const response = await post(`${API}/dismiss`, { ids });
    noteServerAnswer(response);
    if (!response.ok) {
        throw new Error(`The server answered ${response.status}`);
    }
    ids.forEach(id => dismissed.delete(id));
}

const tryToSendDismissals = () => sendDismissals().catch(error => console.warn('Could not dismiss notifications on the server:', error));

function dismiss(ids) {
    ids.forEach(id => dismissed.add(id));
    void inOrder(tryToSendDismissals);
}

// The user has dismissed them, or what they are about is over.
notificationStore.subscribe(() => {
    const ids = [...shown].filter(id => !hasNotice(keyOf(id)));
    if (ids.length) {
        ids.forEach(id => shown.delete(id));
        dismiss(ids);
    }
});

/** Brings the list of the notification centre up to date with the server's. Call it when the centre opens. */
export function syncServerNotifications() {
    return inOrder(async () => {
        await tryToSendDismissals();
        // An entry that comes while the answer is on its way is news to that answer.
        const known = [...shown];
        const response = await post(`${API}/open`, {});
        noteServerAnswer(response);
        if (!response.ok) {
            return;
        }
        const { notifications } = await response.json();
        const held = new Set(notifications.map(({ id }) => id));
        withdraw(known.filter(id => shown.has(id) && !held.has(id)));
        notifications.reverse().forEach(notification => showServerNotification(notification));
        notificationStore.expectUnloaded()(false);
    });
}

// A reply that is ready

/** @returns {Promise<boolean|null>} False when the chat is not open after it, and null when it is gone. */
async function openReply(target) {
    if (isGenerating()) {
        toastr.info(t`Please stop the message generation first`);
        return false;
    }
    return openRoleplayChat(target);
}

// What the server adds to an answer

/**
 * @typedef {import('./server-generations.js').ChatTarget | { conversationId: string, chatId: string } | { id: string, name: string }} Subject
 * A Roleplay chat, a chat of Conversation mode, or a character or persona by its avatar and name.
 */

/** @param {any} subject A chat */
export async function reportRecoveredChat(subject) {
    let key = '';
    let name = '';
    if (subject.conversationId) {
        const { getConversationChatName } = await import('./sillybunny-conversation/context.js');
        key = `${subject.conversationId}:${subject.chatId}`;
        name = getConversationChatName(subject.conversationId, subject.chatId);
    } else {
        key = getTargetKey(subject);
        name = getChatName(subject);
    }
    raiseNotice(`chat-recovered:${key}`, {
        type: 'warning',
        title: t`“${name}” was opened from a recovery copy`,
        text: t`The chat file was damaged or missing. The newest messages may be lost`,
        ...(subject.conversationId ? { from: { conversation: subject.conversationId } } : { chat: subject }),
    });
}

/** @param {any} subject The character, with its new name */
export function reportIncompleteRename({ id, name }) {
    raiseNotice(`conversations-not-renamed:${id}`, {
        type: 'warning',
        title: t`Rename of ${name} is incomplete`,
        text: t`Some conversations will still use the old name`,
        from: { avatar: id },
    });
}

/** @param {any} subject The character or persona that was deleted */
export function reportKeptConversations({ id, name }) {
    raiseNotice(`conversations-not-deleted:${id}`, {
        type: 'error',
        title: t`Some conversations with ${name} could not be deleted`,
        text: t`Their files are still saved on the server`,
    });
}
