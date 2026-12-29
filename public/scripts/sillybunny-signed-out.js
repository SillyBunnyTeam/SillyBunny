/*
 * The account of this page was signed out while the page was open, on this device or because the session ended, or another
 * account signed in since. The server then refuses each save, so one message says so until the user has signed in again. The
 * user does that in another tab, because a reload would lose what this page could not save. This page then needs a new CSRF
 * token, which `refreshCsrfToken()` takes only for the account that the page was loaded for. It saves the settings and the chat
 * again, and the saves that waited (`fetchSave()` in csrf-token-refresh.js) go on.
 */

import { getCurrentChatId, getRequestHeaders, refreshCsrfToken, saveChatConditional, saveSettings } from '../script.js';
import { t } from './i18n.js';

/** The message, or null when there is none. The Sign In button also ends it. @type {any} */
let message = null;
let isSignedOut = false;
/** @type {Promise<void>|null} */
let checking = null;
/** Saves that wait for the sign-in. @type {(() => void)[]} */
const waiting = [];

function showMessage() {
    const signIn = document.createElement('button');
    signIn.type = 'button';
    signIn.className = 'menu_button';
    signIn.textContent = t`Sign In`;
    signIn.addEventListener('click', () => {
        message = null;
        window.open('/login', '_blank', 'noopener');
    });
    const text = document.createElement('div');
    text.textContent = t`Your changes will not be saved until the next sign-in`;
    const content = document.createElement('div');
    content.append(text, signIn);
    message = toastr.warning(content, t`Your account was signed out`, { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });
}

/** Says once that the account of this page is not signed in, and looks for a sign-in when the user comes back to the page. */
export function showSignedOut() {
    if (isSignedOut) {
        return;
    }
    isSignedOut = true;
    showMessage();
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
        if (!isSignedOut) showSignedOut();
        else if (message === null) showMessage();
        return;
    }
    // The token was good, so the refusal had another cause, and another save would only be refused again.
    if (!isSignedOut && token === staleToken) {
        return;
    }
    isSignedOut = false;
    window.removeEventListener('focus', onReturn);
    document.removeEventListener('visibilitychange', onReturn);
    if (message) toastr.clear(message, { force: true });
    message = null;
    waiting.splice(0).forEach(resolve => resolve());
    void saveOpenPage().catch(error => console.warn('Could not save after the sign-in:', error));
}

/** The settings and the chat do not wait for the sign-in, because a save that waits would hold back the navigation. */
async function saveOpenPage() {
    await saveSettings();
    if (getCurrentChatId() !== undefined) await saveChatConditional();
}

/**
 * Waits until the page may write again, for a save that the server refused with 403.
 * @param {string} usedToken The CSRF token that the save had
 * @returns {Promise<boolean>} False when the refusal had another cause than the account
 */
export async function canSendAgain(usedToken) {
    if (!isSignedOut && getToken() === usedToken) {
        await checkSignIn();
    }
    if (isSignedOut) {
        await new Promise(resolve => waiting.push(resolve));
        return true;
    }
    return getToken() !== usedToken;
}
