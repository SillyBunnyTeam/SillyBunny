/*
 * The account was signed out while this page was open, on this device or because the session ended. The server then refuses
 * each save, so one message says so until the user has signed in again. The user does that in another tab, because a reload
 * would lose what this page could not save. This page then needs a new CSRF token, and saves what it still holds.
 */

import { getCurrentChatId, getRequestHeaders, refreshCsrfToken, saveChatConditional, saveSettings } from '../script.js';
import { t } from './i18n.js';
import { getCurrentUserHandle } from './user.js';

/** The message, or null when there is none. The Sign In button also ends it. @type {any} */
let message = null;
let isSignedOut = false;
let isChecking = false;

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

/**
 * The page belongs to the account that opened it. When another one signs in, this page keeps its old token, so that nothing of
 * the first account is saved to the second.
 */
async function isSameAccount() {
    const response = await fetch('/api/users/me', { headers: getRequestHeaders(), cache: 'no-store' });
    return response.ok && (await response.json()).handle === getCurrentUserHandle();
}

async function checkSignIn() {
    if (isChecking || document.visibilityState === 'hidden') {
        return;
    }
    isChecking = true;
    try {
        if (!await isSameAccount()) {
            if (isSignedOut && message === null) showMessage();
            return;
        }
        await refreshCsrfToken();
        isSignedOut = false;
        window.removeEventListener('focus', checkSignIn);
        document.removeEventListener('visibilitychange', checkSignIn);
        if (message) toastr.clear(message, { force: true });
        message = null;
        await saveSettings();
        if (getCurrentChatId() !== undefined) await saveChatConditional();
    } catch (error) {
        console.warn('Could not check the sign-in:', error);
    } finally {
        isChecking = false;
    }
}

/**
 * The server refused a request with 403. Without a signed-in account it stays that way until a sign-in. With one, only the
 * token of this page is stale, because the account signed out and in again elsewhere.
 * @param {boolean} hasNoAccount
 */
export async function checkRefusal(hasNoAccount) {
    if (!hasNoAccount) {
        await checkSignIn();
    } else if (!isSignedOut && !isChecking) {
        isSignedOut = true;
        showMessage();
        window.addEventListener('focus', checkSignIn);
        document.addEventListener('visibilitychange', checkSignIn);
    }
}
