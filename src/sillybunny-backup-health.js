/**
 * SillyBunny: tells an account that its automatic backups fail. A full disk or a missing right stops each kind of backup, so
 * all of them share one notification, and it goes once no kind fails. A failure that goes on raises no second one, also after
 * the user has dismissed the first.
 */

import { raiseNotification, withdrawNotification } from './sillybunny-notifications.js';

/** The kinds whose last backup failed, for each account. @type {Map<string, Set<'chat'|'chat-recovery'|'settings'>>} */
const failing = new Map();

/** An account was deleted, and its handle can be used again. @param {string} handle */
export function forgetAutomaticBackups(handle) {
    failing.delete(handle);
}

/**
 * @param {string} handle
 * @param {'chat'|'chat-recovery'|'settings'} kind
 * @param {boolean} succeeded
 */
export function reportAutomaticBackup(handle, kind, succeeded) {
    if (!handle) {
        return;
    }
    const kinds = failing.get(handle) ?? new Set();
    const wasFailing = kinds.size > 0;
    if (succeeded) {
        kinds.delete(kind);
    } else {
        kinds.add(kind);
    }
    if (kinds.size > 0) {
        failing.set(handle, kinds);
        if (!wasFailing) raiseNotification(handle, 'backups-failing');
    } else if (wasFailing) {
        failing.delete(handle);
        withdrawNotification(handle, 'backups-failing');
    }
}
