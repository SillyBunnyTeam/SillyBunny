/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/scripts/${relative}`, import.meta.url));

const refreshCsrfToken = jest.fn(async () => 'new');
const saveSettings = jest.fn(async () => {});
const saveChatConditional = jest.fn(async () => true);
/** The account that the server sees, or null when nobody is signed in. */
let account = null;

await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/script.js', import.meta.url)), () => ({
    getCurrentChatId: () => 'Old day',
    getRequestHeaders: () => ({}),
    refreshCsrfToken,
    saveChatConditional,
    saveSettings,
}));
await jest.unstable_mockModule(pub('i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('user.js'), () => ({ getCurrentUserHandle: () => 'alice' }));

const harness = useToastrHarness();
const { advance, finishAnimations } = harness;

let checkRefusal;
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
    await comeBack();
}

beforeAll(async () => {
    globalThis.toastr = harness.toastr;
    ({ checkRefusal } = await import('../../../public/scripts/sillybunny-signed-out.js'));
    store = harness.toastQueue.notificationStore;
});

beforeEach(async () => {
    window.open = jest.fn();
    globalThis.fetch = jest.fn(async () => (account ? { ok: true, json: async () => ({ handle: account }) } : { ok: false, status: 403 }));
    // Each test starts with an account that is signed in.
    await signIn('alice');
    account = null;
    jest.clearAllMocks();
});

describe('an account that was signed out while the page is open', () => {
    test('gets one message that stays, however many requests are refused', async () => {
        await checkRefusal(true);
        await checkRefusal(true);
        await advance(60_000);

        expect(harness.toastQueue.getNotificationQueue().waiting).toEqual([]);
        expect(banner().querySelector('.toast-title').textContent).toBe('Your account was signed out');
        expect(banner().querySelector('.toast-message').textContent).toBe('Your changes will not be saved until the next sign-inSign In');
        expect(store.has(banner())).toBe(true);
        expect(refreshCsrfToken).not.toHaveBeenCalled();
    });

    test('signs in on the login page in a new tab, and the page then saves what it holds', async () => {
        await checkRefusal(true);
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
        await checkRefusal(true);
        const card = banner();
        await signIn('alice');
        expect(store.has(card)).toBe(false);
        expect(card.isConnected).toBe(false);
    });

    test('gets the message again when the user comes back from Sign In without a sign-in, but not after Dismiss', async () => {
        await checkRefusal(true);
        banner().querySelector('button.menu_button').click();
        await settle();
        await comeBack();
        expect(banner()).not.toBeNull();

        banner().querySelector('.toast-close-button').click();
        await settle();
        await comeBack();
        await checkRefusal(true);
        expect(banner()).toBeNull();
    });

    test('keeps its token to itself when another account signs in', async () => {
        await checkRefusal(true);
        await signIn('bob');
        expect(refreshCsrfToken).not.toHaveBeenCalled();
        expect(saveSettings).not.toHaveBeenCalled();
        expect(banner()).not.toBeNull();
    });
});

test('a stale token of an account that is signed in is renewed without a message', async () => {
    account = 'alice';
    await checkRefusal(false);
    await settle();
    expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(banner()).toBeNull();
});
