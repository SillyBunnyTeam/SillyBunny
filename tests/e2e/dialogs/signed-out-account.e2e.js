import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { SERVER_LIST_VARIABLE, isAccountIsolationEnabled } from '../../e2e-servers.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';

/*
 * The tabs of a browser share one session. These tests use two accounts of their own in a browser context of their own, with
 * real writes, so the account of the worker stays as it is.
 */

const hasAccounts = Boolean(process.env[SERVER_LIST_VARIABLE]) && isAccountIsolationEnabled(process.env, true);
// eslint-disable-next-line playwright/no-skipped-test -- Accounts exist only on a managed server that isolates its workers.
test.skip(!hasAccounts, 'needs a managed server with accounts on');

// The first start of an account copies its content and shows Welcome.
test.describe.configure({ timeout: 180_000 });

const NOTICE = 'Your account was signed out';
const notice = page => page.locator(NOTIFICATION_FORM_SELECTOR).filter({ hasText: NOTICE });
/** Every message of a save that failed, on screen, waiting or in the notification centre. */
const failures = page => page.locator('.toast-title, .toast-message').filter({ hasText: /not (?:be )?saved/ }).filter({ hasNotText: 'Your changes will not be saved until' });
/** Whether the browser would ask before it leaves the page. */
const asksBeforeLeaving = page => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
});

/** A client of the server that sends the CSRF token of the session that its cookies name. */
const post = async (request, url, data = {}) => {
    const { token } = await (await request.get('/csrf-token')).json();
    return request.post(url, { headers: { 'X-CSRF-Token': token }, data });
};

/** Signs in on the login page of a second tab, over whichever account is signed in, as the user does. */
async function signInFromAnotherTab(context, handle, open = async () => {
    const tab = await context.newPage();
    await tab.goto('/login');
    return tab;
}) {
    const tab = await open();
    await tab.locator('#userList .userSelect').filter({ has: tab.locator('.userHandle').getByText(handle, { exact: true }) }).click();
    await tab.waitForURL(url => url.pathname !== '/login', { waitUntil: 'commit', timeout: 20_000 });
    await tab.close();
}

/** What an account has of the things that the old tab saves. */
async function readAccount(request, { chat, conversation, book, value }) {
    const group = await post(request, '/api/chats/group/info', { id: chat });
    const mode = await post(request, '/api/sillybunny-conversation/chat/get', { id: conversation, chatId: 'main' });
    const { settings, world_names: books } = await (await post(request, '/api/settings/get')).json();
    return {
        group: group.ok() ? (await group.json()).mes : null,
        conversation: mode.ok() ? (await mode.json()).chat.slice(1).map(({ mes }) => mes) : null,
        book: books.includes(book),
        setting: settings.includes(value),
    };
}

/** Starts the app as the first account, with a group and a conversation of its own. */
async function openTab(context, names) {
    const page = await context.newPage();
    await bootApp(page, { writes: 'real', timeout: 90_000 });
    await showToasts(page);
    const conversation = await page.evaluate(async ({ chat }) => {
        const [{ groups, openGroupById }, { characters, getRequestHeaders }, { conversationData }] = await Promise.all([
            import('/scripts/group-chats.js'), import('/script.js'), import('/scripts/sillybunny-conversation/conversation-data-browser.js'),
        ]);
        const group = { name: 'Crew', members: [characters[0].avatar], chat_id: chat, chats: [chat] };
        const saved = await (await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(group) })).json();
        groups.push(saved);
        if (!await openGroupById(saved.id)) throw new Error('The group did not open.');
        await conversationData.whenReady();
        const { conversation: made } = await conversationData.createConversation({ kind: 'direct', personaId: 'user-default.png', characters: [characters[0].avatar] });
        await conversationData.loadChat({ conversationId: made.id, chatId: made.activeChatId });
        return made.id;
    }, names);
    /** @type {number[]} */
    const groupSaves = [];
    page.on('response', response => response.url().endsWith('/api/chats/group/save') && groupSaves.push(response.status()));
    return { page, conversation, groupSaves };
}

/** Changes what the page holds and starts its saves. The answers that come later are kept in `window.saves`. */
const change = (page, names) => page.evaluate(async ({ conversation, book, value }) => {
    const [{ saveGroupChat, selected_group }, { chat }, { saveWorldInfo }, { accountStorage }, { conversationData }] = await Promise.all([
        import('/scripts/group-chats.js'), import('/script.js'), import('/scripts/world-info.js'), import('/scripts/util/AccountStorage.js'),
        import('/scripts/sillybunny-conversation/conversation-data-browser.js'),
    ]);
    chat.push({ name: 'User', is_user: true, mes: value, send_date: new Date().toISOString(), extra: {} });
    accountStorage.setItem('sb-signed-out-spec', value);
    conversationData.commitChat({ conversationId: conversation, chatId: 'main' }, ({ messages }) => {
        messages.push({ name: 'User', is_user: true, mes: value, extra: { sb_conversation: { id: value } } });
    });
    window.saves = { book: 'waits' };
    saveWorldInfo(book, { entries: {} }, true).then((name) => { window.saves.book = name; }, (error) => { window.saves.book = String(error); });
    return saveGroupChat(selected_group, false);
}, names);

test('an old tab writes nothing into the account that took its place, and saves everything when its own is back', async ({ browser, context }) => {
    const id = randomUUID().slice(0, 8);
    const [first, second] = [`tab-one-${id}`, `tab-two-${id}`];
    const names = { chat: `Old day ${id}`, book: `Held book ${id}`, value: `held-${id}`, conversation: '' };
    for (const handle of [first, second]) {
        expect((await post(context.request, '/api/users/create', { handle, name: handle })).ok()).toBe(true);
    }
    const own = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: DESKTOP, reducedMotion: 'reduce' });
    try {
        expect((await post(own.request, '/api/users/login', { handle: first, password: '' })).ok()).toBe(true);
        const tab = await openTab(own, names);
        const { page, groupSaves } = tab;
        names.conversation = tab.conversation;

        // Nobody signs out: the login page is there for a signed-in account, too.
        await signInFromAnotherTab(own, second);
        expect(await change(page, names), 'the save of the group chat').toBe(false);
        expect(groupSaves).toEqual([403]);
        await expect(notice(page)).toBeVisible({ timeout: 20_000 });
        await expect(notice(page)).toContainText('Your changes will not be saved until the next sign-in');
        expect(await readAccount(own.request, names)).toEqual({ group: null, conversation: null, book: false, setting: false });
        expect(await page.evaluate(() => window.saves.book)).toBe('waits');
        // The account is the reason of all of them, so its message is the only one.
        await expect(failures(page)).toHaveCount(0);
        expect(await asksBeforeLeaving(page)).toBe(true);

        await signInFromAnotherTab(own, first, async () => {
            const [login] = await Promise.all([own.waitForEvent('page'), notice(page).getByRole('button', { name: 'Sign In' }).click()]);
            return login;
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(notice(page)).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => window.saves.book)).toBe(names.book);
        await expect.poll(() => readAccount(own.request, names)).toEqual({ group: names.value, conversation: [names.value], book: true, setting: true });

        await expect(failures(page)).toHaveCount(0);
        await expect.poll(() => asksBeforeLeaving(page), 'nothing is left to lose').toBe(false);

        await reloadApp(page);
        const kept = await page.evaluate(async () => (await import('/scripts/util/AccountStorage.js')).accountStorage.getItem('sb-signed-out-spec'));
        expect(kept, 'the setting after a reload').toBe(names.value);
    } finally {
        await own.close();
        for (const handle of [first, second]) await post(context.request, '/api/users/delete', { handle, purge: true });
    }
});

test('an account that was signed out says so once, and the page saves what it held at the sign-in, not over a later change', async ({ browser, context }) => {
    const id = randomUUID().slice(0, 8);
    const handle = `tab-out-${id}`;
    const names = { chat: `Old day ${id}`, book: `Held book ${id}`, value: `held-${id}`, conversation: '' };
    expect((await post(context.request, '/api/users/create', { handle, name: handle })).ok()).toBe(true);
    const own = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: DESKTOP, reducedMotion: 'reduce' });
    try {
        expect((await post(own.request, '/api/users/login', { handle, password: '' })).ok()).toBe(true);
        const tab = await openTab(own, names);
        names.conversation = tab.conversation;

        // The way that Log Out goes: it ends the sessions of the account, and this tab does not hear of it.
        expect((await post(own.request, '/api/users/logout')).ok()).toBe(true);
        await change(tab.page, names);
        await expect(notice(tab.page)).toBeVisible({ timeout: 20_000 });
        await tab.page.evaluate(async () => {
            const { getGroupPastChats, selected_group } = await import('/scripts/group-chats.js');
            await getGroupPastChats(selected_group);
        });
        await expect(notice(tab.page)).toHaveCount(1);
        await expect(failures(tab.page)).toHaveCount(0);

        await signInFromAnotherTab(own, handle, async () => {
            const [login] = await Promise.all([own.waitForEvent('page'), notice(tab.page).getByRole('button', { name: 'Sign In' }).click()]);
            return login;
        });
        // The user has not come back to the old tab yet.
        await expect(notice(tab.page)).toHaveCount(0);
        await expect.poll(() => readAccount(own.request, names)).toEqual({ group: names.value, conversation: [names.value], book: true, setting: true });

        const entries = { 0: { uid: 0, key: ['forest'], content: 'Written in the new tab' } };
        expect((await post(own.request, '/api/worldinfo/edit', { name: names.book, data: { entries } })).ok()).toBe(true);
        await tab.page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect.poll(() => asksBeforeLeaving(tab.page), 'nothing waits any more').toBe(false);
        expect(await (await post(own.request, '/api/worldinfo/get', { name: names.book })).json()).toMatchObject({ entries });
    } finally {
        await own.close();
        await post(context.request, '/api/users/delete', { handle, purge: true });
    }
});

test('a login page that was open before a sign-in in another tab still signs in', async ({ browser, context }) => {
    const id = randomUUID().slice(0, 8);
    const handles = [`login-one-${id}`, `login-two-${id}`];
    for (const handle of handles) {
        expect((await post(context.request, '/api/users/create', { handle, name: handle })).ok()).toBe(true);
    }
    const own = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
        const pages = [];
        for (const handle of handles) {
            const page = await own.newPage();
            await page.goto('/login?noauto=true');
            await page.locator('#userList .userSelect').first().waitFor();
            pages.push([handle, page]);
        }
        for (const [handle, page] of pages) {
            await signInFromAnotherTab(own, handle, async () => page);
            expect((await (await own.request.get('/api/users/me')).json()).handle).toBe(handle);
        }
    } finally {
        await own.close();
        for (const handle of handles) await post(context.request, '/api/users/delete', { handle, purge: true });
    }
});
