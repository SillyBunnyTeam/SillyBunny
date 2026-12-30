import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { SERVER_LIST_VARIABLE, isAccountIsolationEnabled } from '../../e2e-servers.js';
import { bootApp } from '../../support/app/boot.js';
import { toastWithText } from '../../support/helpers/toasts.js';

/*
 * The tabs of a browser share one session. Each test makes two accounts and signs in to them in a browser context of its own,
 * with real writes, so the account of the worker stays as it is.
 */

const hasAccounts = Boolean(process.env[SERVER_LIST_VARIABLE]) && isAccountIsolationEnabled(process.env, true);

// The first start of an account copies its content and shows Welcome, so the boot needs longer than the default timeout.
test.describe.configure({ timeout: 180_000 });

/** Sends a request with the CSRF token of the session that the cookies of the client name. */
async function post(request, url, data = {}) {
    const { token } = await (await request.get('/csrf-token')).json();
    return request.post(url, { headers: { 'X-CSRF-Token': token }, data });
}

/** Runs `body` with a browser context that nobody has signed in to, and with two accounts that exist only while it runs. */
async function withTwoAccounts({ browser, request, baseURL }, body) {
    const id = randomUUID().slice(0, 8);
    const handles = [`switch-one-${id}`, `switch-two-${id}`];
    for (const handle of handles) {
        expect((await post(request, '/api/users/create', { handle, name: handle })).ok()).toBe(true);
    }
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', storageState: { cookies: [], origins: [] } });
    try {
        await body(context, handles);
    } finally {
        await context.close();
        for (const handle of handles) {
            await post(request, '/api/users/delete', { handle, purge: true });
        }
    }
}

async function openLoginPage(context) {
    const page = await context.newPage();
    await page.goto('/login?noauto=true');
    await page.locator('#userList .userSelect').first().waitFor();
    return page;
}

/** Picks an account on a login page, as the user does, and closes the tab once the home page has loaded. */
async function pickAccount(page, handle) {
    await page.locator('#userList .userSelect').filter({ has: page.locator('.userHandle').getByText(handle, { exact: true }) }).click();
    // A close that lands while the home page is still loading can leave the tab open for the rest of the test.
    await page.waitForURL(url => url.pathname !== '/login', { timeout: 20_000 });
    await page.close();
}

const readHandle = async context => (await (await context.request.get('/api/users/me')).json()).handle;

/** What the account that is signed in has of the things that the old tab saves. */
async function readAccount(context, { chat, book, value }) {
    const group = await post(context.request, '/api/chats/group/info', { id: chat });
    const { settings, world_names: books } = await (await post(context.request, '/api/settings/get')).json();
    return { group: group.ok() ? (await group.json()).mes : null, book: books.includes(book), setting: settings.includes(value) };
}

/** Opens a group chat in the page, for the save that renews a CSRF token by itself. */
const openGroup = (page, chat) => page.evaluate(async (chat) => {
    const [{ groups, openGroupById }, { characters, getRequestHeaders }] = await Promise.all([import('/scripts/group-chats.js'), import('/script.js')]);
    const group = { name: 'Crew', members: [characters[0].avatar], chat_id: chat, chats: [chat] };
    const saved = await (await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(group) })).json();
    groups.push(saved);
    if (!await openGroupById(saved.id)) throw new Error('The group did not open.');
}, chat);

/** Writes in the chat, a lorebook and a setting of the page, and saves each. Tells which of the three saves the server took. */
const changeAndSave = (page, names) => page.evaluate(async ({ book, value }) => {
    const [{ saveGroupChat, selected_group }, { chat, saveSettings }, { saveWorldInfo }, { accountStorage }] = await Promise.all([
        import('/scripts/group-chats.js'), import('/script.js'), import('/scripts/world-info.js'), import('/scripts/util/AccountStorage.js'),
    ]);
    chat.push({ name: 'User', is_user: true, mes: value, send_date: new Date().toISOString(), extra: {} });
    accountStorage.setItem('sb-account-switch-spec', value);
    // The lorebook save goes first, so it is the save that must refresh the token by itself; the saves after it reuse that token.
    const saved = await saveWorldInfo(book, { entries: {} }, true).then(Boolean, () => false);
    // Settings that reach the other account can meet its newer ones, and that save waits for an answer to a dialog.
    const asks = new Promise(resolve => setTimeout(() => resolve('asks'), 30_000));
    const setting = await Promise.race([saveSettings(0, { returnResult: true }), asks]);
    const group = await saveGroupChat(selected_group, false);
    return { group, book: saved, setting };
}, names);

const ALL = { group: true, book: true, setting: true };
const NONE = { group: false, book: false, setting: false };

test.describe('two accounts in one browser', () => {
    // eslint-disable-next-line playwright/no-skipped-test -- Accounts exist only on a managed server that isolates its workers.
    test.skip(!hasAccounts, 'needs a managed server with accounts on');

    test('an old tab saves nothing into the account that took its place, says so, and saves again when its own is back', async ({ browser, request, baseURL }) => {
        await withTwoAccounts({ browser, request, baseURL }, async (context, [first, second]) => {
            const id = randomUUID().slice(0, 8);
            const names = round => ({ chat: `Old day ${id}`, book: `Book ${round} ${id}`, value: `written ${round} ${id}` });
            const nothing = { group: null, book: false, setting: false };
            await pickAccount(await openLoginPage(context), first);
            const page = await context.newPage();
            await bootApp(page, { writes: 'real', timeout: 90_000 });
            await openGroup(page, names(0).chat);

            // Nobody signs out: the login page is there for a signed-in account, too.
            await pickAccount(await openLoginPage(context), second);
            expect(await changeAndSave(page, names(1))).toEqual(NONE);
            await expect(toastWithText(page, 'Group Chat could not be saved').first()).toBeAttached();
            await expect(toastWithText(page, 'Settings could not be saved').first()).toBeAttached();
            expect(await readHandle(context)).toBe(second);
            expect(await readAccount(context, names(1))).toEqual(nothing);

            await pickAccount(await openLoginPage(context), first);
            expect(await changeAndSave(page, names(2))).toEqual(ALL);
            expect(await readAccount(context, names(2))).toEqual({ group: names(2).value, book: true, setting: true });

            expect((await post(context.request, '/api/users/logout')).ok()).toBe(true);
            await pickAccount(await openLoginPage(context), second);
            expect(await changeAndSave(page, names(3))).toEqual(NONE);
            expect(await readHandle(context)).toBe(second);
            expect(await readAccount(context, names(3))).toEqual(nothing);
        });
    });

    test('a login page that was open before a sign-in in another tab still signs in', async ({ browser, request, baseURL }) => {
        await withTwoAccounts({ browser, request, baseURL }, async (context, [first, second]) => {
            const [one, two] = [await openLoginPage(context), await openLoginPage(context)];
            await pickAccount(one, first);
            expect(await readHandle(context)).toBe(first);
            await pickAccount(two, second);
            expect(await readHandle(context)).toBe(second);
        });
    });
});
