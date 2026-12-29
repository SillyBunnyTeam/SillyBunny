/*
 * What the server has to tell the user, in words. Two things come here: the entries of the list that the server keeps for the
 * account (src/sillybunny-notifications.js), and what it adds to an answer (noteServerAnswer() in sillybunny-request-errors.js).
 * The server sends kinds and values, never text or markup. An entry becomes a card of the notification centre like any other
 * message, and the server hears of it when the card goes.
 */

import { characters, eventSource, event_types, getCurrentChatId, getPastCharacterChats, getRequestHeaders, isGenerating, openCharacterChat, this_chid } from '../script.js';
import { openGroupChat, selected_group } from './group-chats.js';
import { t } from './i18n.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { noteServerAnswer } from './sillybunny-request-errors.js';
import { notificationStore } from './sillybunny-toast-motion.js';

const API = '/api/sillybunny/notifications';

/**
 * @typedef {{ id: string, kind: string, time: number, values: Record<string, any> }} ServerNotification
 * @typedef {{ type: 'info'|'warning'|'error', title: string, text: string, onPress?: (notification: ServerNotification) => unknown }} Words
 */

const openServerPage = () => openShellTarget('server');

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
/** An answer that was on its way when the user dismissed an entry still names it. */
const dismissed = new Set();

/**
 * @param {ServerNotification} notification
 * @param {{ banner?: boolean }} [options] Without `banner` the entry goes straight into the list, at the time when it happened.
 */
export function showServerNotification(notification, { banner = false } = {}) {
    // A server that is newer than this page can know more kinds.
    if (!Object.hasOwn(WORDS, notification.kind) || cards.has(notification.id) || dismissed.has(notification.id)) {
        return;
    }
    const { type, title, text, onPress } = WORDS[notification.kind](notification.values);
    const card = toastr[type](text, title, {
        escapeHtml: true,
        ...(onPress && { onclick: () => void Promise.resolve(onPress(notification)).catch(reportFailedPress) }),
        ...(!banner && { raisedAt: notification.time }),
    });
    if (card) {
        cards.set(notification.id, { card, notification });
    }
}

function reportFailedPress(error) {
    console.error('[SillyBunny] The action of a notification failed:', error);
    toastr.error(String(error?.message ?? error));
}

/** Takes cards away whose entry no longer holds. */
function withdraw(ids) {
    for (const id of ids) {
        const { card } = cards.get(id);
        cards.delete(id);
        toastr.clear(card, { force: true });
    }
}

const post = (route, body) => fetch(`${API}/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });

notificationStore.subscribe(() => {
    const ids = [...cards].filter(([, { card }]) => !notificationStore.has(card[0])).map(([id]) => id);
    if (!ids.length) {
        return;
    }
    for (const id of ids) {
        cards.delete(id);
        dismissed.add(id);
    }
    post('dismiss', { ids }).catch(error => console.warn('Could not dismiss notifications on the server:', error));
});

/** Brings the list of the notification centre up to date with the server's. Call it when the centre opens. */
export async function syncServerNotifications() {
    const response = await post('open', {});
    noteServerAnswer(response);
    if (!response.ok) {
        return;
    }
    const { notifications } = await response.json();
    const held = new Set(notifications.map(({ id }) => id));
    withdraw([...cards.keys()].filter(id => !held.has(id)));
    notifications.reverse().forEach(notification => showServerNotification(notification));
}

// A reply that is ready

const isOpenChat = ({ group, avatar, chat }) => chat === getCurrentChatId()
    && (group ? group === String(selected_group) : !selected_group && avatar === characters[this_chid]?.avatar);

/** Opens the chat of the reply, over whatever is open. A chat that is gone leaves the last chat of its character or group. */
async function openReply(notification) {
    const { group, avatar, chat } = notification.values;
    if (isGenerating()) {
        toastr.info(t`Please stop the message generation first.`);
        // The press takes the card away, and it is still needed.
        cards.delete(notification.id);
        setTimeout(() => showServerNotification(notification));
        return;
    }
    const { openItem } = await import('./sillybunny-switcher/library.js');
    await openItem({ kind: group ? 'groups' : 'characters', id: group || avatar, current: false }, () => globalThis.SillyBunnyShell?.showChat?.());
    if (getCurrentChatId() === chat) {
        return;
    }
    if (group) {
        await openGroupChat(group, chat);
    } else if (characters[this_chid]?.avatar === avatar && (await getPastCharacterChats()).some(({ file_name }) => file_name === `${chat}.jsonl`)) {
        await openCharacterChat(chat);
    }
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
