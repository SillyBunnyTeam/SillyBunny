/**
 * SillyBunny: what happened on the server while no page could tell the user, for the notification centre of the page.
 *
 * Each account has a short list in memory, and the administrators share one more. An entry is a kind and the few values that
 * its text needs; the page holds the words. A restart empties the lists.
 */

import crypto from 'node:crypto';

export const MAX_NOTIFICATIONS_PER_LIST = 20;
/** The longest file name, because the name of a chat and of an avatar must stay whole to be found again. */
const MAX_TEXT_LENGTH = 255;

/** The owner of the list that every administrator sees. A symbol cannot be the handle of an account. */
export const ADMINISTRATORS = Symbol('administrators');

/** The values that an entry of each kind may hold. Anything else that a caller passes is dropped. */
const KINDS = Object.freeze({
    'backups-failing': {},
    'backup-incomplete': { count: 'number' },
    'reply-ready': { chat: 'text', preview: 'text', avatar: 'text', group: 'text' },
    'plugin-failed': { plugin: 'text' },
    'migration-incomplete': { count: 'number' },
});

/**
 * @typedef {keyof typeof KINDS} NotificationKind
 * @typedef {string|typeof ADMINISTRATORS} NotificationOwner The handle of an account, or the administrators.
 * @typedef {{ id: string, kind: NotificationKind, time: number, values: Record<string, string|number> }} ServerNotification
 * @typedef {{ notification: ServerNotification, key: string, seenBy: Set<string>, dismissedBy: Set<string> }} StoredNotification
 */

/** Oldest first. @type {Map<NotificationOwner, StoredNotification[]>} */
const lists = new Map();

function pickValues(kind, values) {
    return Object.fromEntries(Object.entries(KINDS[kind]).map(([name, type]) => [
        name,
        type === 'number' ? Math.max(0, Math.trunc(Number(values[name]) || 0)) : [...String(values[name] ?? '')].slice(0, MAX_TEXT_LENGTH).join(''),
    ]));
}

/**
 * Adds an entry in place of an earlier one with the same key. The oldest entry of a full list goes.
 * @param {NotificationOwner} owner
 * @param {NotificationKind} kind
 * @param {Record<string, unknown>} [values]
 * @param {string} [key] What the entry is about, when several of one kind can hold at once.
 * @returns {ServerNotification}
 */
export function raiseNotification(owner, kind, values = {}, key = '') {
    const notification = { id: crypto.randomUUID(), kind, time: Date.now(), values: pickValues(kind, values) };
    withdrawNotification(owner, kind, key);
    lists.set(owner, [
        ...(lists.get(owner) ?? []),
        { notification, key: `${kind}\0${key}`, seenBy: new Set(), dismissedBy: new Set() },
    ].slice(-MAX_NOTIFICATIONS_PER_LIST));
    return notification;
}

/**
 * Takes an entry away that no longer holds.
 * @param {NotificationOwner} owner
 * @param {NotificationKind} kind
 * @param {string} [key]
 */
export function withdrawNotification(owner, kind, key = '') {
    const kept = (lists.get(owner) ?? []).filter(entry => entry.key !== `${kind}\0${key}`);
    if (kept.length) {
        lists.set(owner, kept);
    } else {
        lists.delete(owner);
    }
}

/**
 * @param {{ handle: string, admin?: boolean }} profile
 * @returns {StoredNotification[]} What the account may see and has not dismissed.
 */
function getEntriesFor({ handle, admin }) {
    return [...(lists.get(handle) ?? []), ...(admin ? lists.get(ADMINISTRATORS) ?? [] : [])]
        .filter(entry => !entry.dismissedBy.has(handle));
}

/** @param {{ handle: string, admin?: boolean }} profile */
export function countUnseenNotifications(profile) {
    return getEntriesFor(profile).filter(entry => !entry.seenBy.has(profile.handle)).length;
}

/**
 * Lists the entries of an account for a page that shows them now, so they count as seen.
 * @param {{ handle: string, admin?: boolean }} profile
 * @returns {ServerNotification[]} Newest first.
 */
export function openNotifications(profile) {
    const entries = getEntriesFor(profile);
    entries.forEach(entry => entry.seenBy.add(profile.handle));
    return entries.map(entry => entry.notification).sort((a, b) => b.time - a.time);
}

/**
 * @param {{ handle: string, admin?: boolean }} profile
 * @param {string} id
 * @returns {ServerNotification|null} The entry, when the account has neither seen nor dismissed it and it still holds.
 */
export function getNewNotification(profile, id) {
    return getEntriesFor(profile).find(entry => entry.notification.id === id && !entry.seenBy.has(profile.handle))?.notification ?? null;
}

/**
 * The user of the account has dismissed these entries. Another administrator still sees the ones of the shared list.
 * @param {{ handle: string, admin?: boolean }} profile
 * @param {string[]} ids
 */
export function dismissNotifications(profile, ids) {
    for (const entry of getEntriesFor(profile)) {
        if (ids.includes(entry.notification.id)) {
            entry.dismissedBy.add(profile.handle);
        }
    }
    const own = lists.get(profile.handle)?.filter(entry => !entry.dismissedBy.has(profile.handle));
    if (own) {
        lists.set(profile.handle, own);
    }
}

/** An account was deleted, and its handle can be used again. @param {string} handle */
export function forgetAccountNotifications(handle) {
    lists.delete(handle);
    for (const { seenBy, dismissedBy } of lists.get(ADMINISTRATORS) ?? []) {
        seenBy.delete(handle);
        dismissedBy.delete(handle);
    }
}

export function resetNotificationsForTests() {
    lists.clear();
}
