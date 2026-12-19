import { test, expect } from '@playwright/test';
import { bootApp, waitUntilReady } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { answerFirstRunWelcome } from '../../support/helpers/welcome-dialog.js';
import { SERVER_LIST_VARIABLE, WORKER_HANDLE_VARIABLE, isAccountIsolationEnabled } from '../../e2e-servers.js';

// A managed server has accounts on and gives each worker an admin account, so the admin cases use the session of the worker and the
// member cases make a member account for the length of the test. A run on a server that has no accounts (an external one, or
// SILLYBUNNY_TEST_ISOLATE_ACCOUNTS=0) has no admin and no member, so those cases skip there.
const hasAccounts = Boolean(process.env[SERVER_LIST_VARIABLE]) && isAccountIsolationEnabled(process.env, true);

/**
 * Makes the test skip when its server has no accounts.
 */
function requireAccounts() {
    // eslint-disable-next-line playwright/no-skipped-test -- An admin and a member exist only on a server that has accounts, and a run on an external server or with SILLYBUNNY_TEST_ISOLATE_ACCOUNTS=0 has none.
    test.skip(!hasAccounts, 'needs a managed server with accounts on');
}

/**
 * Runs `body` with a page that is signed in as a member, an account that exists only while it runs. The worker's own admin session
 * (`request`) makes and removes the account, and the page gets its own browser context so that it does not carry that session.
 * @param {{ browser: import('@playwright/test').Browser, request: import('@playwright/test').APIRequestContext, baseURL: string }} fixtures
 * @param {(page: import('@playwright/test').Page) => Promise<void>} body
 */
async function asMember({ browser, request, baseURL }, body) {
    const handle = `member-${process.env[WORKER_HANDLE_VARIABLE]}`;
    const { token } = await (await request.get('/csrf-token')).json();
    const headers = { 'X-CSRF-Token': token };
    const remove = () => request.post('/api/users/delete', { data: { handle, purge: true }, headers });
    // An account that a worker that crashed left behind would answer 409.
    await remove();
    expect((await request.post('/api/users/create', { data: { handle, name: handle, password: '', admin: false }, headers })).status()).toBe(200);
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    try {
        const { token: memberToken } = await (await context.request.get('/csrf-token')).json();
        const login = await context.request.post('/api/users/login', { data: { handle, password: '' }, headers: { 'X-CSRF-Token': memberToken } });
        expect(login.status()).toBe(200);
        await body(await context.newPage());
    } finally {
        await context.close();
        expect((await remove()).status()).toBe(204);
    }
}

/**
 * Opens the import card on the Data & Security tab, which shows Import & Restore as a flat section without a drawer.
 * @param {import('@playwright/test').Page} page Page
 */
async function openImportCard(page) {
    await openPage(page, 'right:data-security');
    await expect(page.locator('#sb-import-card')).toBeVisible();
}

function folderPane(page) {
    return page.locator('#sb-import-card .sb-import-pane', { hasText: 'Import From Folder Path' });
}

function zipPane(page) {
    return page.locator('#sb-import-card .sb-import-pane', { hasText: 'Import From Backup ZIP' });
}

// The writes stay real: a member's page saves its settings to the account that the test makes and removes.
const startApp = (page, options = {}) => bootApp(page, { writes: 'real', ...options });

test.describe('folder import pane, accounts off', () => {
    test('shows the folder import to the single user', async ({ page }) => {
        // A server that has accounts off answers the settings request with `enable_accounts: false`, and that is all the page reads
        // to decide what a single user sees. The managed server has accounts on, so its answer is made to say so.
        await startApp(page, { settings: (_settings, answer) => { answer.enable_accounts = false; } });
        expect(await page.evaluate(async () => (await import('/scripts/user.js')).accountsEnabled)).toBe(false);

        await openImportCard(page);

        await expect(folderPane(page)).toBeVisible();
        await expect(zipPane(page)).toBeVisible();
    });
});

test.describe('folder import pane, accounts on', () => {
    test('shows the folder import to an admin', async ({ page }) => {
        requireAccounts();
        await startApp(page);

        await openImportCard(page);

        await expect(folderPane(page)).toBeVisible();
        await expect(zipPane(page)).toBeVisible();
    });

    test('hides the folder import from a member and keeps the backup ZIP import', async ({ browser, request, baseURL }) => {
        requireAccounts();
        await asMember({ browser, request, baseURL }, async (page) => {
            await startApp(page);

            await openImportCard(page);

            await expect(folderPane(page)).toBeHidden();
            await expect(zipPane(page)).toBeVisible();
        });
    });

    test('shows the folder import to an admin whose user data arrives after the card is built', async ({ page }) => {
        requireAccounts();
        let releaseUserData;
        const userDataReleased = new Promise(resolve => {
            releaseUserData = resolve;
        });
        await page.route('**/api/users/me', async route => {
            await userDataReleased;
            await route.fallback();
        });
        // The client asks for /api/users/me after it turns the account controls on, so isAdmin() is false from then until the answer.
        const userDataRequested = page.waitForRequest('**/api/users/me');
        // eslint-disable-next-line no-restricted-syntax -- The test holds the answer of /api/users/me while it reads the page, so the boot cannot be waited for yet.
        await page.goto('/', { waitUntil: 'commit' });
        await userDataRequested;
        await page.waitForFunction(() => window.SillyBunnyShell?.openTab);
        await openPage(page, 'right:data-security');
        await expect(page.locator('#sb-import-card')).toBeAttached();
        expect(await page.evaluate(async () => (await import('/scripts/user.js')).isAdmin())).toBe(false);
        await expect(folderPane(page)).toHaveCSS('display', 'none');

        releaseUserData();
        await waitUntilReady(page);

        await expect(folderPane(page)).not.toHaveCSS('display', 'none');
    });

    test('hides the folder import from a member whose user data arrives after the card is built', async ({ browser, request, baseURL }) => {
        requireAccounts();
        await asMember({ browser, request, baseURL }, async (page) => {
            let releaseSettings;
            const settingsReleased = new Promise(resolve => {
                releaseSettings = resolve;
            });
            await page.route('**/api/settings/get', async route => {
                await settingsReleased;
                await route.fallback();
            });
            // Until the settings answer, the client does not know that accounts are on, so isAdmin() is true.
            const settingsRequested = page.waitForRequest('**/api/settings/get');
            // eslint-disable-next-line no-restricted-syntax -- The test holds the settings answer while it reads the page, so the boot cannot be waited for yet.
            await page.goto('/', { waitUntil: 'commit' });
            await settingsRequested;
            await page.waitForFunction(() => window.SillyBunnyShell?.openTab);
            await openPage(page, 'right:data-security');
            await expect(page.locator('#sb-import-card')).toBeAttached();
            expect(await page.evaluate(async () => (await import('/scripts/user.js')).isAdmin())).toBe(true);
            await expect(folderPane(page)).not.toHaveCSS('display', 'none');

            releaseSettings();
            // The member's account is new, so its first run holds the start at Welcome until the dialog is answered.
            await answerFirstRunWelcome(page);
            await waitUntilReady(page);

            await expect(folderPane(page)).toHaveCSS('display', 'none');
        });
    });
});
