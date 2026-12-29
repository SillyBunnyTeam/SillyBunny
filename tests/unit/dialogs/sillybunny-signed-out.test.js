/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { installBroadcastChannel, openChannels } from '../../support/util/broadcast-channel.js';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/scripts/${relative}`, import.meta.url));

const saveSettings = jest.fn(async () => {});
const saveChatConditional = jest.fn(async () => true);
/** The account that the server sees, or null when nobody is signed in. */
let account = null;
let pageToken = 'first';
let serverToken = 'first';
/** What script.js does: a token only for the account of the page. */
const refreshCsrfToken = jest.fn(async () => {
    if (account !== 'alice') return null;
    pageToken = serverToken;
    return pageToken;
});

await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/script.js', import.meta.url)), () => ({
    getCurrentChatId: () => 'Old day',
    getRequestHeaders: () => ({ 'X-CSRF-Token': pageToken }),
    refreshCsrfToken,
    saveChatConditional,
    saveSettings,
}));
await jest.unstable_mockModule(pub('i18n.js'), () => createI18nMock());

installBroadcastChannel();
const harness = useToastrHarness();
const { advance, finishAnimations } = harness;

let announceSignIn;
let canSendAgain;
let checkSignIn;
let showSignedOut;
let store;

const banner = () => harness.toastQueue.getNotificationQueue().shown[0] ?? null;
const settle = async () => {
    for (let turn = 0; turn < 8; turn += 1) await advance(1);
    await finishAnimations();
};
async function comeBack() {
    window.dispatchEvent(new Event('focus'));
    await settle();
}
async function signIn(handle) {
    account = handle;
    serverToken = `token ${Math.random()}`;
    await comeBack();
}

beforeAll(async () => {
    globalThis.toastr = harness.toastr;
    ({ canSendAgain, checkSignIn, showSignedOut } = await import('../../../public/scripts/sillybunny-signed-out.js'));
    ({ announceSignIn } = await import('../../../public/scripts/csrf-token-refresh.js'));
    store = harness.toastQueue.notificationStore;
});

beforeEach(async () => {
    window.open = jest.fn();
    // Each test starts with an account that is signed in.
    await signIn('alice');
    account = null;
    jest.clearAllMocks();
});

describe('an account that was signed out while the page is open', () => {
    test('gets one message that stays, however many requests are refused', async () => {
        showSignedOut();
        showSignedOut();
        await advance(60_000);

        expect(harness.toastQueue.getNotificationQueue().waiting).toEqual([]);
        expect(banner().querySelector('.toast-title').textContent).toBe('Your account was signed out');
        expect(banner().querySelector('.toast-message').textContent).toBe('Your changes will not be saved until the next sign-inSign In');
        expect(store.has(banner())).toBe(true);
        expect(saveSettings).not.toHaveBeenCalled();
    });

    test('signs in on the login page in a new tab, and the page then saves what it holds', async () => {
        showSignedOut();
        banner().querySelector('button.menu_button').click();
        await settle();
        expect(window.open).toHaveBeenCalledWith('/login', '_blank', 'noopener');

        await signIn('alice');
        expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
        expect(saveSettings).toHaveBeenCalledTimes(1);
        expect(saveChatConditional).toHaveBeenCalledTimes(1);
        expect(banner()).toBeNull();
        expect(store.entries).toEqual([]);
    });

    test('has no message left when the user signed in without its button', async () => {
        showSignedOut();
        const card = banner();
        await signIn('alice');
        expect(store.has(card)).toBe(false);
        expect(card.isConnected).toBe(false);
    });

    test('gets the message again when the user comes back from Sign In without a sign-in, but not after Dismiss', async () => {
        showSignedOut();
        banner().querySelector('button.menu_button').click();
        await settle();
        await comeBack();
        expect(banner()).not.toBeNull();

        banner().querySelector('.toast-close-button').click();
        await settle();
        await comeBack();
        showSignedOut();
        expect(banner()).toBeNull();
    });

    test('saves nothing and keeps the message while another account is signed in, and goes on when its own is back', async () => {
        showSignedOut();
        await signIn('bob');
        expect(saveSettings).not.toHaveBeenCalled();
        expect(banner()).not.toBeNull();

        await signIn('alice');
        expect(saveSettings).toHaveBeenCalledTimes(1);
        expect(banner()).toBeNull();
    });

    test('hears of it from a refusal when another account took its place without a sign-out', async () => {
        account = 'bob';
        await checkSignIn();
        await settle();
        expect(banner().querySelector('.toast-title').textContent).toBe('Your account was signed out');
        expect(saveSettings).not.toHaveBeenCalled();
    });
});

describe('a save that the server refused', () => {
    test('waits for the sign-in of its account, however many wait, and is then sent again', async () => {
        const usedToken = pageToken;
        const answers = [];
        for (const name of ['first', 'second']) canSendAgain(usedToken).then(mayGo => answers.push([name, mayGo]));
        await settle();
        expect(banner().querySelector('.toast-title').textContent).toBe('Your account was signed out');
        await signIn('bob');
        expect(answers).toEqual([]);

        await signIn('alice');
        expect(answers).toEqual([['first', 'signed-in'], ['second', 'signed-in']]);
    });

    test('goes at the moment of the sign-in in another tab, before the user comes back', async () => {
        const answers = [];
        canSendAgain(pageToken).then(mayGo => answers.push(mayGo));
        await settle();
        account = 'bob';
        announceSignIn();
        await settle();
        expect(answers).toEqual([]);

        account = 'alice';
        announceSignIn();
        await settle();
        expect(answers).toEqual(['signed-in']);
        expect(saveSettings).toHaveBeenCalledTimes(1);
        expect(openChannels.size).toBe(0);

        announceSignIn();
        await settle();
        expect(saveSettings).toHaveBeenCalledTimes(1);
    });

    test('goes again at once with a token that was renewed meanwhile', async () => {
        account = 'alice';
        serverToken = 'renewed';
        await expect(Promise.all([canSendAgain('stale one'), canSendAgain(pageToken)])).resolves.toEqual(['renewed', 'renewed']);
        expect(banner()).toBeNull();
    });

    test('does not go again when neither the account nor the token was the cause', async () => {
        account = 'alice';
        pageToken = serverToken;
        await expect(canSendAgain(pageToken)).resolves.toBeNull();
        expect(saveSettings).not.toHaveBeenCalled();
    });

    test('is not given up when the server cannot be reached for the check', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        refreshCsrfToken.mockRejectedValueOnce(new TypeError('offline'));
        await expect(canSendAgain(pageToken)).resolves.toBeNull();
    });
});

test('a stale token of an account that is signed in is renewed without a message', async () => {
    account = 'alice';
    serverToken = 'after a restart';
    await checkSignIn();
    await settle();
    expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(banner()).toBeNull();
});

test('a refusal that has nothing to do with the token starts no save, which would be refused again', async () => {
    account = 'alice';
    pageToken = serverToken;
    await checkSignIn();
    await settle();
    expect(saveSettings).not.toHaveBeenCalled();
    expect(saveChatConditional).not.toHaveBeenCalled();
    expect(banner()).toBeNull();
});
