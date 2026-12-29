/*
 * What the server has to tell the user, in words. Two things come here: the entries of the list that the server keeps for the
 * account (src/sillybunny-notifications.js), and what it adds to an answer (noteServerAnswer() in sillybunny-request-errors.js).
 * The server sends kinds and values, never text or markup. An entry becomes a card of the notification centre like any other
 * message, and the server hears of it when the card goes.
 */

import { characters, eventSource, event_types, getCurrentChatId, getRequestHeaders, isGenerating, openCharacterChat, this_chid } from '../script.js';
import { groups, openGroupChat, selected_group } from './group-chats.js';
import { t } from './i18n.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { noteServerAnswer } from './sillybunny-request-errors.js';
import { notificationStore } from './sillybunny-toast-motion.js';

const API = '/api/sillybunny/notifications';
/** The most ids that the server takes at once. */
const MAX_DISMISSALS = 40;
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * @typedef {{ id: string, kind: string, time: number, values: Record<string, any> }} ServerNotification
 * @typedef {{ type: 'info'|'warning'|'error', title: string, text: string, onPress?: (notification: ServerNotification) => unknown }} Words `onPress` returns false when it could not do what the card says.
 */

const openServerPage = () => void openShellTarget('server');

/** @type {Record<string, (values: Record<string, any>) => Words>} */
const WORDS = {
    'backups-failing': () => ({
        type: 'error',
        title: t`Your backups could not be saved`,
        text: t`Check that the server has free disk space and can write to its backups folder`,
    }),
    'backup-incomplete': ({ count }) => ({
        type: 'warning',
        title: t`Your backup is incomplete`,
        text: count === 1 ? t`1 file was left out of the archive` : t`${count} files were left out of the archive`,
    }),
    'reply-ready': ({ chat, preview }) => ({
        type: 'info',
        title: t`Reply in “${chat}” is ready`,
        text: preview,
        onPress: openReply,
    }),
    'plugin-failed': ({ plugin }) => ({
        type: 'error',
        title: t`Server plugin “${plugin}” could not start`,
        text: t`Please check SillyBunny’s server console for details`,
        onPress: openServerPage,
    }),
    'migration-incomplete': ({ count }) => ({
        type: 'error',
        title: count === 1 ? t`1 user file could not be moved` : t`${count} user files could not be moved`,
        text: t`Please check SillyBunny’s server console for details`,
    }),
};

/** The cards of the server's entries, by the id of the entry. @type {Map<string, { card: any, notification: ServerNotification }>} */
const cards = new Map();
/** Entries that the user pressed, while the press still does its work. Their cards are gone, and the server has not heard of it. */
const pressed = new Set();
/** Entries that the user dismissed, until the server has confirmed it. */
const dismissed = new Set();

/**
 * @param {ServerNotification} notification
 * @param {{ banner?: boolean }} [options] Without `banner` the entry goes straight into the list, at the time when it happened.
 */
export function showServerNotification(notification, { banner = false } = {}) {
    // A server that is newer than this page can know more kinds.
    if (!Object.hasOwn(WORDS, notification.kind) || [cards, pressed, dismissed].some(ids => ids.has(notification.id))) {
        return;
    }
    const { type, title, text, onPress } = WORDS[notification.kind](notification.values);
    const card = toastr[type](text, title, {
        escapeHtml: true,
        ...(onPress && { onclick: () => void press(notification, onPress) }),
        ...(!banner && { raisedAt: notification.time }),
    });
    if (card) {
        cards.set(notification.id, { card, notification });
    }
}

/** The card goes as it is pressed. An action that could not do what the card says, and returns false, brings it back. */
async function press(notification, onPress) {
    const { id } = notification;
    cards.delete(id);
    pressed.add(id);
    let isDone = false;
    try {
        isDone = await onPress(notification) !== false;
    } catch (error) {
        console.error('[SillyBunny] The action of a notification failed:', error);
        toastr.error(String(error?.message ?? error));
    }
    pressed.delete(id);
    if (isDone) {
        dismiss([id]);
    } else {
        showServerNotification(notification);
    }
}

/** Takes cards away whose entry no longer holds. */
function withdraw(ids) {
    for (const id of ids) {
        const { card } = cards.get(id);
        cards.delete(id);
        toastr.clear(card, { force: true });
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

notificationStore.subscribe(() => {
    const ids = [...cards].filter(([, { card }]) => !notificationStore.has(card[0])).map(([id]) => id);
    if (ids.length) {
        ids.forEach(id => cards.delete(id));
        dismiss(ids);
    }
});

/** Brings the list of the notification centre up to date with the server's. Call it when the centre opens. */
export function syncServerNotifications() {
    return inOrder(async () => {
        await tryToSendDismissals();
        // A card that comes while the answer is on its way is news to that answer.
        const known = [...cards.keys()];
        const response = await post(`${API}/open`, {});
        noteServerAnswer(response);
        if (!response.ok) {
            return;
        }
        const { notifications } = await response.json();
        const held = new Set(notifications.map(({ id }) => id));
        withdraw(known.filter(id => cards.has(id) && !held.has(id)));
        notifications.reverse().forEach(notification => showServerNotification(notification));
        notificationStore.expectUnloaded()(false);
    });
}

// A reply that is ready

const isOwnerSelected = ({ group, avatar }) => (group ? group === String(selected_group) : !selected_group && avatar === characters[this_chid]?.avatar);
const isOpenChat = values => values.chat === getCurrentChatId() && isOwnerSelected(values);

async function hasChat({ group, avatar, chat }) {
    if (group) {
        return Boolean(groups.find(({ id }) => id === group)?.chats.includes(chat));
    }
    const response = await post('/api/characters/chats', { avatar_url: avatar, file_name: chat, simple: true });
    noteServerAnswer(response);
    const files = response.ok ? await response.json() : [];
    return Object.values(files).some(({ file_name } = {}) => file_name === `${chat}.jsonl`);
}

/**
 * Opens the chat of the reply, over whatever is open.
 * @param {ServerNotification} notification
 * @returns {Promise<boolean>} False when the chat is not open after it: it is gone or did not load, or the user stayed or went elsewhere.
 */
async function openReply({ values }) {
    const { group, avatar, chat } = values;
    if (isGenerating()) {
        toastr.info(t`Please stop the message generation first.`);
        return false;
    }
    const place = () => JSON.stringify([selected_group, characters[this_chid]?.avatar, getCurrentChatId()]);
    const placeOfPress = place();
    if (!await hasChat(values) || place() !== placeOfPress) {
        return false;
    }
    const { openItem } = await import('./sillybunny-switcher/library.js');
    const isOpened = await openItem({ kind: group ? 'groups' : 'characters', id: group || avatar, current: false }, () => globalThis.SillyBunnyShell?.showChat?.());
    if (!isOpened || !isOwnerSelected(values)) {
        return false;
    }
    if (!isOpenChat(values)) {
        await (group ? openGroupChat(group, chat) : openCharacterChat(chat));
    }
    return isOpenChat(values);
}

eventSource.on(event_types.CHAT_CHANGED, () => {
    withdraw([...cards].filter(([, { notification: { kind, values } }]) => kind === 'reply-ready' && isOpenChat(values)).map(([id]) => id));
});

// What the server adds to an answer

/** @param {string} chat */
export function reportRecoveredChat(chat) {
    toastr.warning(t`The chat file was damaged or missing. The newest messages may be lost`, t`“${chat}” was opened from a recovery copy`, { escapeHtml: true });
}

/** @param {string} name The new name of the character. */
export function reportIncompleteRename(name) {
    toastr.warning(t`Some conversations will still use the old name`, t`Rename of ${name} is incomplete`, { escapeHtml: true });
}

/** @param {string} name The character or persona that was deleted. */
export function reportKeptConversations(name) {
    toastr.error(t`Their files are still saved on the server`, t`Some conversations with ${name} could not be deleted`, { escapeHtml: true });
}
