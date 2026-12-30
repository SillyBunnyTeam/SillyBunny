import { expect, test } from '@playwright/test';
import { quietChatForSmoke, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP, PHONE } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

/*
 * The list of the notification centre after another load of the page. What the storage keeps, checks and leaves out has unit tests
 * (sillybunny-kept-notifications.test.js); a spec is for what needs a browser: its loads, its tabs and its storage.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: DESKTOP });
// Each case boots the whole app more than once.
test.describe.configure({ timeout: 120_000 });

const title = page => page.locator('#sb-topbar-title');
const mark = page => page.locator('.sb-topbar-brand');
const centre = page => page.getByRole('dialog', { name: 'Notifications' });
const entries = page => centre(page).getByRole('listitem');
const entry = (page, name) => entries(page).filter({ hasText: name });
const banner = page => page.locator(NOTIFICATION_FORM_SELECTOR);
const stored = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('sb-notification:')).length);

async function boot(page) {
    await bootApp(page, { writes: 'stubbed', settings: settings => applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true }) }) });
    await showToasts(page);
}

/** The app with an empty list, also in the storage. */
async function start(page) {
    await boot(page);
    await page.evaluate(async () => {
        const { notificationStore } = await import('/scripts/sillybunny-toast-motion.js');
        window.toastr.remove(undefined, { force: true });
        notificationStore.clear();
    });
    await expect.poll(() => stored(page)).toBe(0);
}

async function reload(page) {
    await reloadApp(page);
    await showToasts(page);
}

/** Raises failures whose banner is over at once, so that they are in the list, oldest first. */
const list = (page, names) => page.evaluate(async (all) => {
    for (const name of all) {
        const $toast = window.toastr.error(`${name} text`, name, { timeOut: 1, extendedTimeOut: 1 });
        await new Promise((resolve) => {
            const look = () => ($toast[0].closest('#sb-notification-list') ? resolve(undefined) : requestAnimationFrame(look));
            look();
        });
    }
}, names);

inEngines(() => {
    for (const [name, viewport] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
        test(`the list is there after a reload, and says nothing a second time (${name})`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await start(page);
            await list(page, ['First']);
            await title(page).click();
            await expect(entry(page, 'First')).toBeVisible();
            await title(page).click();
            await expect(centre(page)).toBeHidden();
            await reload(page);
            await expect(mark(page), 'the user has seen it').toHaveAttribute('data-sb-notifications', 'none');

            await list(page, ['Second']);
            await page.evaluate(() => {
                window.toastr.warning('<img src="x" onerror="window.sbHit = true"> <b>is text</b>', 'Markup');
                window.toastr.error('<div>Its words stay</div><button>Undo</button>', 'With a button', { escapeHtml: false });
            });
            // The banner of the last two is still to leave.
            await reload(page);
            const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').filter(({ name: url }) => /notification-(centre|kept)/.test(url)).length);
            expect(await loaded(), 'the page has loaded nothing of the list').toBe(0);
            await expect(banner(page)).toHaveCount(0);
            await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'unseen');
            await expect(page.locator('[aria-live].sr-only').filter({ hasText: 'Second' })).toHaveCount(0);

            await title(page).click();
            await expect(entries(page)).toHaveText([/With a button.*Its words stay/, /Markup.*<img src="x" onerror="window.sbHit = true"> <b>is text<\/b>/, /Second/, /First/]);
            await expect(entry(page, 'With a button').getByRole('button')).toHaveAccessibleName('Dismiss');
            expect(await page.evaluate(() => 'sbHit' in window)).toBe(false);
            await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
        });
    }

    test('what fails because the page goes is not in the list of the next one', async ({ page }) => {
        await start(page);
        await list(page, ['Before']);
        await page.route('**/a-slow-save', () => {});
        await page.evaluate(() => {
            window.addEventListener('beforeunload', () => sessionStorage.setItem('sb-qa-failed', 'no'));
            fetch('/a-slow-save', { method: 'POST' }).catch(() => {
                sessionStorage.setItem('sb-qa-failed', 'yes');
                window.toastr.error('Check the server connection', 'It could not be saved');
            });
        });
        await reload(page);
        expect(await page.evaluate(() => sessionStorage.getItem('sb-qa-failed')), 'the reload has broken the request').toBe('yes');
        await title(page).click();
        await expect(entries(page)).toHaveText([/Before/]);
    });

    test('Dismiss and Clear hold for the next load', async ({ page }) => {
        await start(page);
        await list(page, ['First', 'Second', 'Third']);
        await title(page).click();
        await entry(page, 'Second').getByRole('button', { name: 'Dismiss' }).click();
        await expect(entries(page)).toHaveCount(2);
        await reload(page);
        await title(page).click();
        await expect(entries(page)).toHaveText([/Third/, /First/]);

        await entry(page, 'Third').getByRole('button', { name: 'Dismiss' }).click();
        await expect(entries(page)).toHaveCount(1);
        await list(page, ['Fourth']);
        await centre(page).getByRole('button', { name: 'Clear All Notifications' }).click();
        await expect(centre(page).getByText('No Notifications')).toBeVisible();
        await reload(page);
        await title(page).click();
        await expect(centre(page).getByText('No Notifications')).toBeVisible();
    });

    test('a press on an entry does what it said before the load, and the entry goes', async ({ page }) => {
        await start(page);
        await page.evaluate(async () => {
            const [{ reportReplacedModel }, { notifyNotConnected }] = await Promise.all([import('/scripts/sillybunny-model-options.js'), import('/scripts/sillybunny-connection-notices.js')]);
            reportReplacedModel({ source: 'openai', previous: 'old-model', builtIn: '', current: 'new-model' });
            notifyNotConnected();
        });
        await reload(page);
        await title(page).click();
        await expect(entries(page)).toHaveCount(2);
        await entry(page, 'Not connected').getByRole('button', { name: 'Show Me' }).click();
        await expect(centre(page)).toBeHidden();
        await expect(page.locator('[data-sb-panel="connections"]')).toBeVisible();

        await title(page).click();
        await expect(entries(page)).toHaveText([/Your model was changed to “new-model”/]);
        await entries(page).getByText('no longer lists').click();
        await expect(centre(page)).toBeHidden();
        await title(page).click();
        await expect(entries(page)).toHaveCount(0);
        await reload(page);
        expect(await stored(page)).toBe(0);
    });

    test('the details of an error open in a window after a reload, as text', async ({ page }) => {
        await start(page);
        await page.evaluate(async () => {
            const { ToolManager } = await import('/scripts/tool-calling.js');
            ToolManager.showToolCallError([new Error('<b>No answer</b>', { cause: 'weather' }), new Error('Too late', { cause: 'dice' })]);
        });
        await reload(page);
        await title(page).click();
        await entry(page, 'An error occurred while invoking function tools').getByText('Click here').click();
        const details = page.locator('dialog[open]').last();
        await expect(details).toContainText('Tool Calling Errors');
        await expect(details.locator('samp')).toHaveText('weather: <b>No answer</b>\ndice: Too late');
    });
});

test('a tab that was closed has its list when it is opened again', async ({ page, context }) => {
    await start(page);
    await list(page, ['First']);
    // A page that goes without a word, as this one does, leaves out what it reported in its last second.
    await page.evaluate(async () => {
        window.toastr.error('It is still on screen.', 'Second');
        await new Promise(resolve => setTimeout(resolve, 1100));
    });
    await expect(banner(page)).toHaveText([/Second/]);
    expect(await stored(page)).toBe(2);
    await page.close();
    const other = await context.newPage();
    await other.setViewportSize(DESKTOP);
    await boot(other);
    await title(other).click();
    await expect(entries(other)).toHaveText([/Second/, /First/]);
});

test('a server that was started again ends the list with the next load, and not before', async ({ page }) => {
    await start(page);
    await list(page, ['Before']);
    // What the server says of itself after another start.
    await page.route('**/version', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), serverBootId: 'another-start' } });
    });
    await page.route('**/api/ping*', route => route.fulfill({ status: 204, headers: { 'X-Server-Run': 'another-start' } }));
    await title(page).click();
    await expect(entry(page, 'Before')).toBeVisible();
    await reload(page);
    await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
    expect(await stored(page)).toBe(0);
    await list(page, ['After']);
    await reload(page);
    await title(page).click();
    await expect(entries(page)).toHaveText([/After/]);
});

test('two tabs lose nothing of each other, and what one dismisses stays away', async ({ page, context }) => {
    await start(page);
    await list(page, ['Shared', 'Kept']);
    const other = await context.newPage();
    await other.setViewportSize(DESKTOP);
    await boot(other);
    await list(page, ['Of the first']);
    await list(other, ['Of the second']);

    await title(other).click();
    await entry(other, 'Shared').getByRole('button', { name: 'Dismiss' }).click();
    await expect(entries(other)).toHaveCount(2);
    await title(page).click();
    await expect(entries(page), 'nothing goes from under the eyes of the user').toHaveText([/Of the first/, /Kept/, /Shared/]);
    await expect.poll(() => stored(page)).toBe(3);

    await reload(page);
    await title(page).click();
    await expect(entries(page)).toHaveText([/Of the second/, /Of the first/, /Kept/]);
});

test('another account of the browser has a list of its own', async ({ page }) => {
    await start(page);
    await list(page, ['Of the first account']);
    let handle = 'somebody-else';
    await page.route('**/csrf-token', async (route) => {
        const response = await route.fetch();
        const answer = await response.json();
        await route.fulfill({ response, json: handle ? { ...answer, handle } : answer });
    });
    await reload(page);
    await list(page, ['Of the other account']);
    await title(page).click();
    await expect(entries(page)).toHaveText([/Of the other account/]);
    await centre(page).getByRole('button', { name: 'Clear All Notifications' }).click();
    await expect(entries(page)).toHaveCount(0);
    handle = '';
    await reload(page);
    await title(page).click();
    await expect(entries(page)).toHaveText([/Of the first account/]);
});

test('a message of a temporary chat is in the list, and never in the browser’s storage', async ({ page }) => {
    await start(page);
    await quietChatForSmoke(page);
    await selectSampleCharacter(page);
    await page.evaluate(async () => {
        const [{ selectCharacterById, this_chid }, { isTemporaryChat }] = await Promise.all([import('/script.js'), import('/scripts/sillybunny-temporary-chat-state.js')]);
        await selectCharacterById(this_chid, { temporary: true });
        if (!isTemporaryChat()) throw new Error('The chat is not temporary.');
    });
    await list(page, ['A secret']);
    await title(page).click();
    await expect(entry(page, 'A secret')).toBeVisible();
    // The storage gets a change after a moment, and nothing comes to wait for.
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(500);
    expect(await stored(page)).toBe(0);
});
