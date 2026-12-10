import { test } from '@playwright/test';
import { bootApp, waitUntilReady } from '../../support/app/boot.js';
import { stubWrites } from '../../support/app/writes.js';

/*
 * Not a spec of the suite (it does not end in `.e2e.js`). tests/support-modules.e2e.js runs it as a child process against its
 * own server and then reads that server's settings. Each test changes a setting as its last act, starts the save and ends at
 * once, so that the save is on its way when Playwright closes the context and the routes of the test stop answering. Each
 * test sets `power_user['sbLateSave ' + its title]`, so that the parent can tell which of them reached the server.
 */

/** Changes a setting on the page and starts its save without waiting for it. */
const changeSettingAndStartSave = page => page.evaluate(async (name) => {
    const { saveSettings } = await import('/script.js');
    const { power_user } = await import('/scripts/power-user.js');
    power_user[name] = 'late';
    saveSettings();
}, `sbLateSave ${test.info().title}`);

const stubbedBoot = { writes: 'stubbed' };

test('a page that bootApp() started', async ({ page }) => {
    await bootApp(page, stubbedBoot);

    await changeSettingAndStartSave(page);
});

test('a context that the test made and closed as its last act', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await bootApp(page, stubbedBoot);

    await changeSettingAndStartSave(page);
    await context.close();
});

test('a page of real writes whose test stubs its saves with its own route', async ({ page }) => {
    let version = Date.now();
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok', version: ++version } }));
    await bootApp(page, { writes: 'real' });

    await changeSettingAndStartSave(page);
});

test('a page that only called stubWrites()', async ({ page }) => {
    await stubWrites(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitUntilReady(page);

    await changeSettingAndStartSave(page);
});

test('a popup of the booted page', async ({ page }) => {
    await bootApp(page, stubbedBoot);
    const popupOpened = page.waitForEvent('popup');
    await page.evaluate(() => { window.open('/'); });
    const popup = await popupOpened;
    await popup.waitForLoadState('domcontentloaded');
    await waitUntilReady(popup);

    await changeSettingAndStartSave(popup);
});
