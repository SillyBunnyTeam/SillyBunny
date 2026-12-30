/*
 * The account of this page was signed out while the page was open, on this device or because the session ended, or another
 * account signed in since. The server then refuses each save, so one message says so until the user has signed in again. The
 * user does that in another tab, because a reload would lose what this page could not save. This page then needs a new CSRF
 * token, which `refreshCsrfToken()` takes only for the account that the page was loaded for. It saves the settings and the chat
 * again, and the saves that waited (`fetchSave()` in csrf-token-refresh.js) go on. That happens as soon as a tab of this browser
 * signs in, because most routes write whatever they get: a save that waits longer could replace what the user changes in that tab.
 */

import { getCurrentChatId, getRequestHeaders, refreshCsrfToken, saveChatConditional, saveSettings } from '../script.js';
import { followSignIns, holdSave, releaseSave } from './csrf-token-refresh.js';
import { t } from './i18n.js';
import { raiseNotice, withdrawNotice } from './sillybunny-request-errors.js';

const NOTICE = 'signed-out';
/** The user went to the login page, which ends the message. */
let isSigningIn = false;
let isSignedOut = false;
let stopFollowingSignIns = () => {};
/** @type {Promise<void>|null} */
let checking = null;
/** The settings and the chats that were refused, and that the page has not saved since. @type {Set<string>} */
const refused = new Set();
let isSavingAgain = false;
/** Saves that wait for the sign-in. @type {(() => void)[]} */
const waiting = [];

function showMessage() {
    raiseNotice(NOTICE, {
        type: 'warning',
        title: t`Your account was signed out`,
        text: t`Your changes will not be saved until the next sign-in`,
        critical: true,
        holdsWork: false, // Only a save that was refused is work, see `holdRefusedSave()`.
        button: {
            label: t`Sign In`,
            run: () => {
                isSigningIn = true;
                window.open('/login', '_blank', 'noopener');
            },
        },
    });
}

/**
 * Says once that the account of this page is not signed in, and looks for it at each sign-in in this browser. A sign-in on another
 * device cannot be heard, so the page looks when the user comes back to it, too.
 */
export function showSignedOut() {
    if (isSignedOut) {
        return;
    }
    isSignedOut = true;
    showMessage();
    stopFollowingSignIns = followSignIns(() => void checkSignIn());
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
}

function onReturn() {
    if (document.visibilityState !== 'hidden') void checkSignIn();
}

const getToken = () => getRequestHeaders()['X-CSRF-Token'];

/**
 * Looks whether the account of this page is signed in, and then saves with a new token. Call it when the server refused a
 * request without saying that nobody is signed in: the account can have signed out and in again elsewhere.
 * @returns {Promise<void>} Resolves when the page knows, which is before it has saved.
 */
export function checkSignIn() {
    checking ??= renewToken()
        .catch(error => console.warn('Could not check the sign-in:', error))
        .finally(() => { checking = null; });
    return checking;
}

async function renewToken() {
    const staleToken = getToken();
    const token = await refreshCsrfToken();
    if (token === null) {
        if (!isSignedOut) {
            showSignedOut();
        } else if (isSigningIn) {
            isSigningIn = false;
            showMessage();
        }
        return;
    }
    // The token was good, so the refusal had another cause, unless something else has renewed it since.
    if (!isSignedOut && token === staleToken && refused.size === 0) {
        return;
    }
    isSignedOut = false;
    stopFollowingSignIns();
    window.removeEventListener('focus', onReturn);
    document.removeEventListener('visibilitychange', onReturn);
    isSigningIn = false;
    withdrawNotice(NOTICE);
    waiting.splice(0).forEach(resolve => resolve());
    void saveOpenPage().catch(error => console.warn('Could not save after the sign-in:', error));
}

/** The settings and the chat do not wait for the sign-in, because a save that waits would hold back the navigation. */
async function saveOpenPage() {
    isSavingAgain = true;
    try {
        await saveSettings();
        if (getCurrentChatId() !== undefined) await saveChatConditional();
    } finally {
        isSavingAgain = false;
        refused.forEach(releaseSave);
        refused.clear();
    }
}

/**
 * The server refused the settings or a chat because of the account. The page holds them until it has saved again.
 * @param {object} refusal
 * @param {boolean} refusal.hasNoAccount The server said that nobody is signed in.
 * @param {string} [refusal.usedToken] The CSRF token that the save had, when it can be older than the one of this page.
 * @param {string} [refusal.what] What the save was of
 * @returns {Promise<boolean>} Whether the message about the account stands for this save. It does not when the server refuses the
 *     new token as well, because then no sign-in will help.
 */
export async function holdRefusedSave({ hasNoAccount, usedToken = getToken(), what = 'settings' }) {
    if (hasNoAccount) {
        showSignedOut();
    } else if (isSavingAgain && !isSignedOut && usedToken === getToken()) {
        return false;
    }
    refused.add(what);
    holdSave(what);
    if (!hasNoAccount) await checkSignIn();
    return true;
}

/**
 * Waits until the page may write again, for a save that the server refused with 403.
 * @param {string} usedToken The CSRF token that the save had
 * @returns {Promise<'signed-in'|'renewed'|null>} Null when the refusal had another cause than the account
 */
export async function canSendAgain(usedToken) {
    if (!isSignedOut && getToken() === usedToken) {
        await checkSignIn();
    }
    if (isSignedOut) {
        await new Promise(resolve => waiting.push(resolve));
        return 'signed-in';
    }
    return getToken() === usedToken ? null : 'renewed';
}
