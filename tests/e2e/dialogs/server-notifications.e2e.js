import { expect, test } from '@playwright/test';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP, PHONE } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

const MINUTE = 60_000;
const title = page => page.locator('#sb-topbar-title');
const mark = page => page.locator('.sb-topbar-brand');
const centre = page => page.getByRole('dialog', { name: 'Notifications' });
const entries = page => centre(page).getByRole('listitem');
const banner = page => page.locator(NOTIFICATION_FORM_SELECTOR);

/**
 * Starts the app with a list of the server that the test holds.
 * @param {import('@playwright/test').Page} page
 * @param {{ id: string, kind: string, minutesAgo: number, values: object }[]} held Entries, newest first
 */
async function start(page, held) {
    const calls = { opened: 0, dismissed: /** @type {string[]} */ ([]) };
    await page.route('**/api/ping*', route => route.fulfill({ status: 204, headers: { 'X-Unseen-Notifications': String(held.length) } }));
    await page.route('**/api/sillybunny/notifications/*', (route) => {
        if (route.request().url().endsWith('/open')) {
            calls.opened += 1;
            // The boot can take minutes on a loaded machine, so the age counts from here.
            return route.fulfill({ json: { notifications: held.map(({ minutesAgo, ...entry }) => ({ ...entry, time: Date.now() - minutesAgo * MINUTE })) } });
        }
        calls.dismissed.push(...route.request().postDataJSON().ids);
        return route.fulfill({ status: 204 });
    });
    await bootApp(page, { writes: 'stubbed', settings: settings => applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true }) }) });
    await showToasts(page);
    return calls;
}

const HELD = Object.freeze([
    { id: 'plugin', kind: 'plugin-failed', minutesAgo: 12, values: { plugin: 'clock' } },
    { id: 'backup', kind: 'backup-incomplete', minutesAgo: 125, values: { count: 3 } },
]);

inEngines(() => {
    for (const [name, viewport] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
        test(`the dot stands for entries of the server, which load when the list opens (${name})`, async ({ page }) => {
            await page.setViewportSize(viewport);
            const calls = await start(page, HELD);
            await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'unseen');
            expect(calls.opened, 'the page asked for no entry').toBe(0);

            await title(page).click();
            await expect(entries(page)).toHaveText([
                /Server plugin “clock” could not start.*Please check SillyBunny’s server console for details/s,
                /Your backup is incomplete.*3 files were left out of the archive/s,
            ]);
            await expect(entries(page).first()).toContainText('12 minutes ago');
            await expect(entries(page).last()).toContainText('2 hours ago');
            await expect(banner(page)).toHaveCount(0);
            await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');

            await entries(page).last().getByRole('button', { name: 'Dismiss' }).click();
            await expect(entries(page)).toHaveCount(1);
            await expect.poll(() => calls.dismissed).toEqual(['backup']);
        });
    }

    test('a press on an entry of the server does what it says and closes the list', async ({ page }) => {
        const calls = await start(page, HELD);
        await title(page).click();
        await entries(page).first().getByText('Server plugin').click();
        await expect(centre(page)).toBeHidden();
        await expect(page.locator('[data-sb-panel="server"]')).toBeVisible();
        await expect.poll(() => calls.dismissed).toEqual(['plugin']);
    });
});

test('an account that was signed out signs in from a new tab, and the page then saves again', async ({ page, context }) => {
    await start(page, []);
    await page.unroute('**/api/ping*');
    const handle = await page.evaluate(async () => (await import('/scripts/user.js')).getCurrentUserHandle());
    const answers = [];
    let hasSession = false;
    // Without a session the server refuses the save, so nothing is written. After the sign-in the answer of the boot stands in.
    await page.route('**/api/settings/save', async (route) => {
        if (hasSession) {
            answers.push(200);
            return route.fallback();
        }
        const response = await route.fetch();
        answers.push(response.status());
        return route.fulfill({ response });
    });
    const change = value => page.evaluate(async (text) => {
        const { accountStorage } = await import('/scripts/util/AccountStorage.js');
        accountStorage.setItem('sb-signed-out-spec', text);
    }, value);

    await context.clearCookies();
    await change('one');
    const message = banner(page).filter({ hasText: 'Your account was signed out' });
    // One banner shows at a time, and the message about the settings that were not saved came first.
    await expect(message).toBeVisible({ timeout: 20_000 });
    await expect(message).toContainText('Your changes will not be saved until the next sign-in');
    // The app can save by itself meanwhile. Each save is refused, and the message stays the only one.
    expect(new Set(answers)).toEqual(new Set([403]));
    await expect(message).toHaveCount(1);

    const [login] = await Promise.all([context.waitForEvent('page'), message.getByRole('button', { name: 'Sign In' }).click()]);
    await login.locator('#userList .userSelect').filter({ has: login.locator('.userHandle').getByText(handle, { exact: true }) }).click();
    await login.waitForURL(url => url.pathname !== '/login');
    await login.close();

    hasSession = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => answers.at(-1), 'the page saves what it could not save').toBe(200);
    await expect(message).toHaveCount(0);
    const pinged = await page.evaluate(async () => {
        const { getRequestHeaders } = window.SillyTavern.getContext();
        return (await fetch('/api/ping', { method: 'POST', headers: getRequestHeaders() })).status;
    });
    expect(pinged, 'the page has the token of the new session').toBe(204);
});
