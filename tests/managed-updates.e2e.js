import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { makeCharacterCard, withoutAssistantAccount } from './helpers/assistant-library.js';
import { assistantRestoreError, assistantUpdateError } from './helpers/copy-home.js';
import { installFixtureChats, registerFixtureChat } from './helpers/fixture-chats.js';
import { applyHomeTestSettings } from './helpers/getting-started-state.js';
import { showToasts } from './helpers/maintainer-server.js';
import { DESKTOP, matrixViewports } from './helpers/matrix.js';
import { readTextContrast, TEXT_CONTRAST } from './helpers/page-contrast.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { TOAST_MESSAGE_SELECTOR, TOAST_SELECTOR } from './helpers/toasts.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 90_000 });

const STARTUP_TIMEOUT = 30_000;
const DISMISSED_KEY = 'WelcomePage_ManagedDismissed';

const REISEN = 'default_AssistantReisen.png';
const TEWI = 'default_AssistantTewi.png';
const NAMES = { [REISEN]: 'Assistant Reisen', [TEWI]: 'Assistant Tewi' };
const MIGRATED = { WelcomePage_AssistantPointerMigrated: 'true' };
const THUMBNAIL = readFileSync(new URL('../public/img/ai4.png', import.meta.url));

// The files that the server would manage are the ones of the fixture manifest, so the specs name what ships in it.
const FIXTURE_ITEMS = JSON.parse(readFileSync(new URL('./fixtures/managed-content/content/sillybunny-managed.json', import.meta.url), 'utf8'))
    .items.map(({ filename, type, version }) => ({ filename, type, version }));
const SPRITES = 'Assistant Reisen';
const WORLD = 'SillyBunny Lexicon.json';

const HOME = '#chat > .welcomePanel';
const cardOf = (page, key) => page.locator(`${HOME} .sbHomeCard[data-sb-home-key="${key}"]`);
const menuOf = card => card.locator('.sbHomeRowMenu');
const hosts = page => page.locator('dialog.sb-dialog-host:not([closing])');
const alertOf = page => hosts(page).locator('.sb-dialog--alert');
const restoreOf = (page, key = 'assistant-reisen') => cardOf(page, key).locator('.sbHomeFootButton', { hasText: 'Restore' });
// Every failure toast of an assistant card ends the same way, so a check that none is shown covers all three.
const failureToast = page => page.locator(TOAST_MESSAGE_SELECTOR, { hasText: 'Try again, or reload SillyBunny.' });
const stored = (page, key) => page.evaluate(async storageKey => (await import('/scripts/util/AccountStorage.js')).accountStorage.getItem(storageKey), key);
const renderHome = page => page.evaluate(async () => (await import('/scripts/welcome-screen.js')).openWelcomeScreen({ force: true }));
// The app shows other success toasts of its own at start, so the message is told by its text.
/** A toast stays for a few seconds, so a check that it is absent must look at once: a retrying check would pass when the toast leaves. */
const expectNoToast = async locator => expect(await locator.count()).toBe(0);
const updatedToast = page => page.locator(`${TOAST_SELECTOR}.toast-success .toast-message`).filter({ hasText: 'A backup of your version was kept' });
const labelsOfOpenMenu = async (page, key) => {
    await openMenu(page, key);
    const labels = await menuLabels(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    return labels;
};
const openMenu = async (page, key) => {
    await menuOf(cardOf(page, key)).click();
    await expect(page.getByRole('menu')).toBeVisible();
};
const menuLabels = page => page.getByRole('menuitem').allTextContents();
/** The card that Restore brings back is made after the app reads the library, the groups and the picture again, which are requests of the real server. */
const RESTORE_TIMEOUT = 30_000;
/** Waits until the app has taken in the answer of every read of the status that it sent, which is when the cards that an answer changes are made. */
const statusTaken = (page, options) => expect.poll(
    () => page.evaluate(() => window.qaStatusReads.sent > 0 && window.qaStatusReads.sent === window.qaStatusReads.taken),
    { message: 'the app took in every answer of the status', ...options },
).toBe(true);

/**
 * Starts the app on Home with a library and a managed content server that the test makes up, in memory. The status
 * the server answers with and the requests it receives are the test's; no file of the data root is read or written.
 * Without `statusHeld` it returns once the app has read the first answer, so the cards are the ones that answer makes.
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {string[]} options.library The avatars of the cards in the library.
 * @param {Record<string, object>} [options.status] Per bundled filename, what the status says beyond a current file.
 * @param {Record<string, string>} [options.accountStorage]
 * @param {number} [options.statusDelay] How long the server takes to answer the status, in milliseconds.
 * @param {boolean} [options.statusHeld] Whether the server holds every read of the status until `world.releaseStatus()`. Home is then
 *   on screen with no answer, which is how the app starts when the server is slow.
 * @param {boolean} [options.statusFirst] Whether the template of Home is held until the app has taken in the first answer, so the render
 *   that makes the cards has it.
 * @param {boolean} [options.statusFails] Whether the status route refuses every read.
 * @param {boolean} [options.statusEmpty] Whether the status lists no file, which is what a server with no managed content sends.
 * @param {string} [options.theme] The name of a bundled theme to copy into the settings, as if the user had picked it.
 * @param {object[]} [options.recent] What the server lists as Recent Chats, one entry per row.
 */
async function boot(page, { library, status = {}, accountStorage = {}, statusDelay = 0, statusHeld = false, statusFirst = false, statusFails = false, statusEmpty = false, theme = null, recent = null }) {
    let release = () => {};
    const world = {
        library: new Set(library),
        status: new Map(Object.entries(status)),
        requests: [],
        thumbnails: [],
        refuse: {},
        statusFails,
        statusEmpty,
        statusDelay,
        statusReads: 0,
        statusAnswers: 0,
        /** What a read waits for before it is answered. */
        statusHold: Promise.resolve(),
        holdStatus() {
            this.statusHold = new Promise((resolve) => { release = resolve; });
        },
        releaseStatus() {
            release();
        },
    };
    const statusOf = filename => ({ status: 'current', updateAvailable: false, ...world.status.get(filename) });
    if (statusHeld) world.holdStatus();

    // Counts how often the card of Reisen is put into the page, which tells a render that made the cards twice from one that made them once.
    await page.addInitScript(() => {
        window.qaCardMounts = 0;
        document.addEventListener('DOMContentLoaded', () => {
            const selector = '.sbHomeCard[data-sb-home-key="assistant-reisen"]';
            new MutationObserver((records) => {
                for (const node of records.flatMap(record => [...record.addedNodes])) {
                    if (node instanceof Element) window.qaCardMounts += node.matches(selector) ? 1 : node.querySelectorAll(selector).length;
                }
            }).observe(document.body, { childList: true, subtree: true });
        }, { once: true });
    });
    // Counts the reads of the status that the app sends and the ones it has taken in. The cards that an answer changes are made again in
    // the same task as the app takes the answer in, so a page with as many answers as reads has the cards of the last answer.
    // The request is sent without the timeout of the app, because a test that holds a read must not have the app give it up as an answer.
    await page.addInitScript(() => {
        window.qaStatusReads = { sent: 0, taken: 0 };
        const send = window.fetch;
        window.fetch = async function fetchStatus(input, init) {
            if (!String(input?.url ?? input).includes('/managed-content/status')) {
                return send.call(this, input, init);
            }
            window.qaStatusReads.sent += 1;
            let response;
            try {
                response = await send.call(this, input, { ...init, signal: undefined });
            } catch (error) {
                window.qaStatusReads.taken += 1;
                throw error;
            }
            const json = response.json.bind(response);
            response.json = async () => {
                try {
                    return await json();
                } finally {
                    window.qaStatusReads.taken += 1;
                }
            };
            return response;
        };
    });
    if (statusFirst) {
        await page.route('**/scripts/templates/sillybunnyHome.html*', async (route) => {
            await statusTaken(page, { timeout: STARTUP_TIMEOUT });
            await route.fallback();
        });
    }
    await installFixtureChats(page);
    for (const avatar of library) {
        registerFixtureChat(page, { avatar, name: NAMES[avatar] ?? avatar, chat: `qa-${avatar}` });
    }
    // A picture that loads keeps the image in the card, which is what a refresh of the cached file finds again.
    await page.route('**/thumbnail?*', (route) => {
        const request = route.request();
        // A picture asks as an image, and the refresh of a cached file asks with fetch.
        world.thumbnails.push({ search: new URL(request.url()).search, fetched: request.resourceType() === 'fetch' });
        return route.fulfill({ contentType: 'image/png', body: THUMBNAIL });
    });
    if (recent) {
        await page.route('**/api/chats/recent', route => route.fulfill({ json: recent }));
    }
    await page.route('**/api/characters/all', async (route) => {
        const real = await fetchJsonOrSkip(route);
        if (!real) return;
        const others = real.filter(entry => ![REISEN, TEWI].includes(entry.avatar));
        return route.fulfill({ json: [...others, ...[...world.library].map(avatar => makeCharacterCard(avatar, NAMES[avatar] ?? avatar))] });
    });
    await page.route('**/api/sillybunny/managed-content/status', async (route) => {
        world.statusReads += 1;
        // The answer describes the files as they are when the read arrives, and the server takes its time to send it.
        const body = { items: world.statusEmpty ? [] : FIXTURE_ITEMS.map(item => ({ ...item, ...statusOf(item.filename) })) };
        await world.statusHold;
        await new Promise(resolve => setTimeout(resolve, world.statusDelay));
        world.statusAnswers += 1;
        if (world.statusFails) return route.fulfill({ status: 500, json: { error: 'status_failed' } });
        return route.fulfill({ json: body });
    });
    await page.route(/\/api\/sillybunny\/managed-content\/(?:apply|restore)$/, (route) => {
        const action = new URL(route.request().url()).pathname.split('/').pop();
        const { filename } = route.request().postDataJSON();
        world.requests.push({ action, filename });
        if (world.refuse[action]) return route.fulfill(world.refuse[action]);
        world.status.set(filename, { status: 'current', updateAvailable: false });
        if (action === 'restore' && [REISEN, TEWI].includes(filename)) world.library.add(filename);
        return route.fulfill({ json: { backup: 'managed/backup' } });
    });

    await openQuietChatForSmoke(page, {
        selectCharacter: false,
        writes: 'stubbed',
        settings: (settings, answer) => {
            applyHomeTestSettings(settings);
            settings.accountStorage = { ...withoutAssistantAccount(settings.accountStorage), ...MIGRATED, ...accountStorage };
            if (theme) {
                const { name, ...palette } = answer.themes.find(entry => entry.name === theme);
                settings.power_user = { ...settings.power_user, ...palette, theme: name };
            }
        },
    });
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on', { timeout: STARTUP_TIMEOUT });
    await expect(page.locator(HOME)).toBeAttached({ timeout: STARTUP_TIMEOUT });
    await showToasts(page);
    // The first render waits a short time for the first answer. A slower answer replaces the cards, and a menu that is opened
    // before that holds the replacement back, so a read of the cards is made once the answer is in.
    if (!statusHeld) await statusTaken(page, { timeout: STARTUP_TIMEOUT });
    return world;
}


/** Records every source that a picture of a card is given, from the page's first script, so one that is replaced a moment later is still seen. Read it from `window.qaCardSources`. */
const recordCardSources = page => page.addInitScript(() => {
    window.qaCardSources = [];
    const record = (node) => {
        for (const image of node instanceof HTMLImageElement ? [node] : (node instanceof Element ? node.querySelectorAll('img') : [])) {
            if (image.closest('.sbHomeArt')) window.qaCardSources.push(image.getAttribute('src'));
        }
    };
    document.addEventListener('DOMContentLoaded', () => {
        new MutationObserver((records) => {
            for (const entry of records) {
                record(entry.type === 'attributes' ? entry.target : null);
                entry.addedNodes.forEach(record);
            }
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
    }, { once: true });
});

/** Records every source that a picture of a Recent Chats row is given, with the avatar of the row, from the page's first script. Read it from `window.qaRowSources`. */
const recordRowSources = page => page.addInitScript(() => {
    window.qaRowSources = [];
    const record = (node) => {
        for (const image of node instanceof HTMLImageElement ? [node] : (node instanceof Element ? node.querySelectorAll('img') : [])) {
            const row = image.closest('.recentChat');
            if (row && image.closest('.avatar')) window.qaRowSources.push({ avatar: row.dataset.avatar, src: image.getAttribute('src') });
        }
    };
    document.addEventListener('DOMContentLoaded', () => {
        new MutationObserver((records) => {
            for (const entry of records) {
                record(entry.type === 'attributes' ? entry.target : null);
                entry.addedNodes.forEach(record);
            }
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
    }, { once: true });
});

/** Lets the page run for a while, where the test asserts that something does not happen. */
const settle = (page, milliseconds) => page.evaluate(wait => new Promise((resolve) => { setTimeout(resolve, wait); }), milliseconds);
/** Marks the card of Reisen in the page, so a test can tell whether Home made the cards again. */
const markCard = page => cardOf(page, 'assistant-reisen').evaluate(card => card.setAttribute('data-qa-made', '1'));
const cardMark = page => page.evaluate(() => document.querySelector('#chat > .welcomePanel .sbHomeCard[data-sb-home-key="assistant-reisen"]')?.getAttribute('data-qa-made') ?? null);
const markPanel = page => page.evaluate(() => document.querySelector('#chat > .welcomePanel')?.setAttribute('data-qa-made', '1'));
const panelMark = page => page.evaluate(() => document.querySelector('#chat > .welcomePanel')?.getAttribute('data-qa-made') ?? null);

/**
 * Waits until Home was rendered again after `markPanel`, and until the dialog that the step closed is gone. A card menu that is
 * read before that shows the cards of the old panel. A menu that is opened holds the replacement of the cards back, and so does
 * a dialog that is still closing, so the wait opens no menu and a status answer comes after it (`statusTaken`).
 */
async function homeRendered(page) {
    await expect.poll(() => panelMark(page), { message: 'Home was rendered again' }).toBeNull();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
}

const EDITED = { status: 'modified', updateAvailable: true, version: 2 };
const DELETED = { status: 'deleted', updateAvailable: false };
const REISEN_DELETED_ACCOUNT = { bundledAssistantReisenDeleted: 'true' };

const VIEWPORTS = [
    { name: 'desktop 1440x900', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone 390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];


for (const { name, options } of matrixViewports(VIEWPORTS, [DESKTOP])) {
    test.describe(`Restore and Update Available at ${name}`, () => {
        test.use(options);

        test.describe('Restore', () => {
            test('is the one control of the footer of a deleted bundled card, which has no menu button', async ({ page }) => {
                await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });
                const reisen = cardOf(page, 'assistant-reisen');

                await expect(reisen.locator('.sbHomeCardFooter > *')).toHaveCount(1);
                await expect(restoreOf(page)).toBeVisible();
                await expect(restoreOf(page)).toBeEnabled();
                await expect(restoreOf(page)).toHaveAccessibleName('Restore Reisen');
                await expect(restoreOf(page).locator('.sbHomeFootLabel')).toHaveText('Restore');
                await expect(menuOf(reisen)).toHaveCount(0);
                await expect(reisen.locator('.sbHomeCardOpen')).toBeDisabled();
                await expect(cardOf(page, 'assistant-tewi').locator('.sbHomeFootButton')).toHaveCount(2);
            });

            test('puts the bundled card back and renders Home again with the card usable', async ({ page }) => {
                const world = await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });

                await restoreOf(page).click();

                const reisen = cardOf(page, 'assistant-reisen');
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: RESTORE_TIMEOUT });
                await expect(reisen.locator('.sbHomeFootButton')).toHaveCount(2);
                await expect(reisen.locator('.sbHomeFootButton').first()).toBeEnabled();
                await expect(restoreOf(page)).toHaveCount(0);
                expect(world.requests).toEqual([{ action: 'restore', filename: REISEN }]);
                expect(await stored(page, 'bundledAssistantReisenDeleted')).toBeNull();
                await expectNoToast(failureToast(page));
            });

            test('is the one control of a missing bundled card that the account never recorded as deleted, and brings the card back', async ({ page }) => {
                const world = await boot(page, { library: [TEWI], status: { [REISEN]: DELETED } });
                const reisen = cardOf(page, 'assistant-reisen');

                await expect(reisen.locator('.sbHomeFootButton')).toHaveText(['Restore']);
                await expect(reisen.locator('.sbHomeFootButton', { hasText: /New Chat|Temporary Chat/ })).toHaveCount(0);
                await expect(reisen.locator('.sbHomeCardOpen')).toBeDisabled();

                await restoreOf(page).click();

                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: RESTORE_TIMEOUT });
                await expect(reisen.locator('.sbHomeFootButton')).toHaveText(['Start New Chat', 'Temporary Chat']);
                expect(world.requests).toEqual([{ action: 'restore', filename: REISEN }]);
            });

            test('shows no message of its own, because the card coming back is the answer', async ({ page }) => {
                await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });

                await restoreOf(page).click();
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: RESTORE_TIMEOUT });

                await expectNoToast(page.locator(TOAST_MESSAGE_SELECTOR).filter({ hasText: /Reisen|backup/ }));
            });

            test('leaves the keyboard on the restored card, at its first chat button, and not on the page', async ({ page }) => {
                await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });
                await restoreOf(page).focus();

                await page.keyboard.press('Enter');

                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: RESTORE_TIMEOUT });
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeFootButton').first()).toBeFocused();
            });

            test('tells the user that the restore failed, by the name of the card, and the card stays deleted', async ({ page }) => {
                const world = await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });
                world.refuse.restore = { status: 500, json: { error: 'write_failed' } };
                const unhandled = [];
                page.on('pageerror', error => unhandled.push(error.message));

                await restoreOf(page).click();

                const toast = failureToast(page);
                await expect(toast).toBeVisible();
                await expect(toast).toHaveText(assistantRestoreError('Reisen'));
                await expect(restoreOf(page)).toBeEnabled();
                expect(await stored(page, 'bundledAssistantReisenDeleted')).toBe('true');
                expect(unhandled).toEqual([]);
            });

            test('can be tried again after a refusal', async ({ page }) => {
                const world = await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });
                world.refuse.restore = { status: 500, json: { error: 'write_failed' } };
                await restoreOf(page).click();
                await expect(failureToast(page)).toBeVisible();
                delete world.refuse.restore;

                await restoreOf(page).click();

                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: RESTORE_TIMEOUT });
                expect(world.requests.map(request => request.action)).toEqual(['restore', 'restore']);
            });

            test('is offered for a card whose file went away outside the app, which the account never deleted', async ({ page }) => {
                const world = await boot(page, { library: [TEWI], status: { [REISEN]: DELETED } });
                await expect(restoreOf(page)).toBeVisible();

                await restoreOf(page).click();

                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: RESTORE_TIMEOUT });
                expect(world.requests).toEqual([{ action: 'restore', filename: REISEN }]);
            });

            for (const status of ['current', 'updated', 'modified', 'not-installed']) {
                test(`is not offered for a deleted card whose bundled file the server reports as ${status}`, async ({ page }) => {
                    await boot(page, { library: [TEWI], status: { [REISEN]: { status, updateAvailable: false } }, accountStorage: REISEN_DELETED_ACCOUNT });

                    await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeDisabled();
                    await expect(restoreOf(page)).toHaveCount(0);
                    await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeFootButton')).toHaveCount(0);
                });
            }

            test('is not offered for a card that has its file, even when the server reports the bundled file as deleted', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: DELETED } });

                await expect(restoreOf(page)).toHaveCount(0);
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled();
            });
        });

        test.describe('Update Available', () => {
            test('is an item after the chat item of an edited card that has a newer bundled version', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });

                await openMenu(page, 'assistant-reisen');

                expect(await menuLabels(page)).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('is not an item of a card that nobody edited, or of a card with no newer version', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: { status: 'modified', updateAvailable: false, version: 1 }, [TEWI]: { status: 'current', updateAvailable: false } } });

                for (const key of ['assistant-reisen', 'assistant-tewi']) {
                    expect(await labelsOfOpenMenu(page, key), key).toEqual(['New Chat in Conversation']);
                }
            });

            test('asks first, with Keep Mine and Update as the answers and the name of the card in the text', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');

                await page.getByRole('menuitem', { name: 'Update Available' }).click();

                const alert = alertOf(page);
                await expect(alert).toBeVisible();
                // The DOM order is the Tab order, so it follows the drawing: Cancel first in a row, the affirmative first in a stacked sheet.
                const stacked = await alert.locator('.sb-dialog__responses.is-stacked').count() > 0;
                await expect(alert.getByRole('button')).toHaveText(stacked ? ['Update', 'Keep Mine'] : ['Keep Mine', 'Update']);
                await expect(alert.getByRole('heading', { name: 'Update Reisen?' })).toBeVisible();
                await expect(alert.locator('[data-sb-managed-update="body"]')).toHaveText('A newer version of Reisen is available, but you\'ve edited your copy. Would you like to update anyway? Your copy is saved as a backup.');
                await expect(alert.locator('[data-sb-copy-placeholder]')).toHaveCount(0);
                await expect(alert.getByRole('button', { name: 'Keep Mine' })).toBeFocused();
                expect(world.requests).toEqual([]);
            });

            test('Update applies the bundled card, tells the user that a backup was kept, and Home no longer offers an update', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                await markPanel(page);

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                await expect(hosts(page)).toHaveCount(0);
                await expect(updatedToast(page)).toHaveText('Updated Reisen. A backup of your version was kept.');
                await expect(updatedToast(page)).not.toHaveAttribute('data-sb-copy-placeholder', 'true');
                expect(world.requests).toEqual([{ action: 'apply', filename: REISEN }]);
                await homeRendered(page);
                await statusTaken(page);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation']);
                expect(await stored(page, DISMISSED_KEY)).toBeNull();
                await expectNoToast(failureToast(page));
            });

            test('Update refreshes the cached file of the mobile preset, which is the one that Home loads', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                // The toast comes before Home shows the change, which is where the cached files are refreshed.
                await expect(updatedToast(page)).toBeVisible();
                await expect.poll(() => world.thumbnails.filter(({ search, fetched }) => fetched && search.includes(`file=${REISEN}&preset=mobile`)).length).toBeGreaterThan(0);
            });

            test('Update gives the picture of the card a new source on the mobile preset, never the full-size file', async ({ page }) => {
                await recordCardSources(page);
                await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeArt img')).toHaveCount(1);
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                const sourcesOfCards = () => page.evaluate(() => window.qaCardSources);
                // The picture is given its new source after the toast, once the cached files are refreshed.
                await expect.poll(async () => (await sourcesOfCards()).some(source => /&t=\d+/.test(source))).toBe(true);
                const sources = await sourcesOfCards();
                expect(sources.filter(source => !source.includes('preset=mobile'))).toEqual([]);
                expect(sources.some(source => source.includes(`file=${REISEN}&preset=mobile&t=`))).toBe(true);
            });

            test('Update gives the picture of a Recent Chats row of that card a new source on the mobile preset, never the full-size file', async ({ page }) => {
                await recordRowSources(page);
                await boot(page, {
                    library: [REISEN, TEWI],
                    status: { [REISEN]: EDITED },
                    recent: [{ file_name: 'qa-reisen-row.jsonl', avatar: REISEN, last_mes: Date.now(), mes: 'Preview', chat_items: 3, file_size: '1kb' }],
                });
                await expect(page.locator(`${HOME} .recentChat[data-avatar="${REISEN}"] .avatar img`)).toHaveCount(1);
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                const sourcesOfRows = () => page.evaluate(() => window.qaRowSources);
                // The picture is given its new source after the toast, once the cached files are refreshed.
                await expect.poll(async () => (await sourcesOfRows()).some(entry => /&t=\d+/.test(entry.src))).toBe(true);
                const sources = await sourcesOfRows();
                expect(sources.filter(entry => !entry.src.includes('preset=mobile'))).toEqual([]);
                expect(sources.some(entry => entry.src.includes(`file=${REISEN}&preset=mobile&t=`))).toBe(true);
            });

            test('Update shows the card as current at once, before the server answers the status again', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                world.holdStatus();
                const answers = world.statusAnswers;
                await markCard(page);

                await alertOf(page).getByRole('button', { name: 'Update' }).click();
                await expect(updatedToast(page)).toBeVisible();

                // The status that was read before the update still says that the file is edited, so the cards that replace the marked one
                // show the update as applied only when Home does not wait for the read that would correct it, which the server holds.
                // The wait opens no menu, because an open menu holds the replacement of the cards back.
                await expect.poll(() => cardMark(page)).toBeNull();
                expect(world.statusAnswers, 'the cards were made again after the held status was answered').toBe(answers);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation']);
            });

            test('Update of Tewi names Tewi in the message', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI], status: { [TEWI]: EDITED } });
                await openMenu(page, 'assistant-tewi');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                await expect(updatedToast(page)).toHaveText('Updated Tewi. A backup of your version was kept.');
            });

            test('Update that went through is not called a failure when showing the result fails', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                const unhandled = [];
                page.on('pageerror', error => unhandled.push(error.message));
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                // Home reads the scroll position of #chat before it renders again, so the render fails after the server did its part.
                await page.evaluate(() => {
                    Object.defineProperty(document.getElementById('chat'), 'scrollTop', { configurable: true, get() { throw new Error('QA render failure'); } });
                });
                // The app notes a render that failed after the change went through, and that ends the action.
                const noted = page.waitForEvent('console', message => message.text().includes('Could not show the change of the bundled assistant'));

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                await expect(updatedToast(page)).toBeVisible();
                await expect(hosts(page)).toHaveCount(0);
                expect(world.requests).toEqual([{ action: 'apply', filename: REISEN }]);
                await noted;
                await expectNoToast(failureToast(page));
                expect(unhandled).toEqual([]);
            });

            test('Keep Mine stores the offered version, applies nothing, says nothing and stops the offer', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                await markPanel(page);

                await alertOf(page).getByRole('button', { name: 'Keep Mine' }).click();

                await expect(hosts(page)).toHaveCount(0);
                // Home is rendered again with the kept version, and a menu read before that shows the cards of the old panel.
                await homeRendered(page);
                await statusTaken(page);
                expect(world.requests).toEqual([]);
                expect(JSON.parse(await stored(page, DISMISSED_KEY))).toEqual({ [REISEN]: 2 });
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation']);
                await expectNoToast(updatedToast(page));
            });

            test('comes back for a bundled version newer than the one that was kept, and not for the same one', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED }, accountStorage: { [DISMISSED_KEY]: JSON.stringify({ [REISEN]: 2 }) } });
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation']);

                world.status.set(REISEN, { ...EDITED, version: 3 });
                await renderHome(page);
                // The cards of the render are made from the status that was known, and the answer that follows replaces them.
                await statusTaken(page);

                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('keeps only the file that it was kept for', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED, [TEWI]: EDITED }, accountStorage: { [DISMISSED_KEY]: JSON.stringify({ [REISEN]: 2 }) } });

                await openMenu(page, 'assistant-tewi');

                expect(await menuLabels(page)).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('Escape leaves the card as it is and asks again the next time', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                await expect(alertOf(page)).toBeVisible();

                await page.keyboard.press('Escape');

                await expect(hosts(page)).toHaveCount(0);
                expect(world.requests).toEqual([]);
                expect(await stored(page, DISMISSED_KEY)).toBeNull();
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('tells the user that the update failed, by the name of the card, and the offer stays', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                world.refuse.apply = { status: 500, json: { error: 'backup_failed' } };
                const unhandled = [];
                page.on('pageerror', error => unhandled.push(error.message));
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                const toast = failureToast(page);
                await expect(toast).toBeVisible();
                await expect(toast).toHaveText(assistantUpdateError('Reisen'));
                await expect(hosts(page)).toHaveCount(0);
                await expectNoToast(updatedToast(page));
                expect(await stored(page, DISMISSED_KEY)).toBeNull();
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
                expect(unhandled).toEqual([]);
            });

            test('reads the status again when the server says the file is current already, so a stale offer goes', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                world.refuse.apply = { status: 409, json: { error: 'already_current' } };
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                world.status.set(REISEN, { status: 'current', updateAvailable: false });
                world.holdStatus();
                await markPanel(page);

                await alertOf(page).getByRole('button', { name: 'Update' }).click();

                await expect(failureToast(page)).toBeVisible();
                await expectNoToast(updatedToast(page));
                // The failed update renders Home again. The cards of that render still offer the update, and the status that it reads takes
                // the offer away. The answer is held until the alert is gone, because a dialog that is open holds the new cards back.
                await homeRendered(page);
                world.releaseStatus();
                await statusTaken(page);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation']);
            });
        });

        test.describe('what stays silent', () => {
            test('is a modified sprite folder or world, and a deleted one, on any card', async ({ page }) => {
                await boot(page, {
                    library: [REISEN, TEWI],
                    status: {
                        [SPRITES]: EDITED,
                        [WORLD]: EDITED,
                        'Assistant Tewi': DELETED,
                    },
                });

                for (const key of ['assistant-reisen', 'assistant-tewi']) {
                    expect(await labelsOfOpenMenu(page, key), key).toEqual(['New Chat in Conversation']);
                }
                await expect(hosts(page)).toHaveCount(0);
                await expectNoToast(failureToast(page));
            });

            test('is every card while the status cannot be read, and Home renders as before', async ({ page }) => {
                await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT, statusFails: true });

                await expect(cardOf(page, 'assistant-tewi').locator('.sbHomeCardOpen')).toBeEnabled();
                await expect(restoreOf(page)).toHaveCount(0);
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeFootButton')).toHaveCount(0);
                await expectNoToast(failureToast(page));
            });

            test('keeps the last status that was read when a later read fails, so the offers stay', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                world.statusFails = true;

                await renderHome(page);

                // The cards of the render offer the update from the status that was known, before and after the read fails.
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
                await statusTaken(page);
                expect(world.statusAnswers).toBeGreaterThan(1);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('is every card when the server has no managed content, which is what the status answers then', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI] });
                await page.route('**/api/sillybunny/managed-content/status', route => route.fulfill({ json: { items: [] } }));
                await renderHome(page);
                await statusTaken(page);

                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation']);
            });
        });

        test.describe('the status', () => {
            test('is read for each render of Home, so an edit made elsewhere shows on the next one', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI] });
                const reads = world.statusReads;
                world.status.set(REISEN, EDITED);

                await renderHome(page);
                // The cards of the render are made from the status that was known, and the answer that follows replaces them.
                await statusTaken(page);

                expect(world.statusReads).toBeGreaterThan(reads);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('is waited for by the first render of Home only briefly, and a slow answer replaces the cards when it arrives', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED }, statusHeld: true });

                // Home is on screen while the server holds the answer, so the first render did not wait for all of it.
                expect(world.statusAnswers).toBe(0);
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled();
                world.releaseStatus();
                await statusTaken(page);

                expect(world.statusAnswers).toBe(1);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('makes the cards once when the first answer is in before they are made, so they never show without their offers', async ({ page }) => {
                await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED }, statusFirst: true });
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled();

                expect(await page.evaluate(() => window.qaCardMounts)).toBe(1);
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            for (const [what, options] of [['is empty', { statusEmpty: true }], ['lists files that all need nothing', {}]]) {
                test(`does not make the cards again when the first answer comes late and ${what}`, async ({ page }) => {
                    const world = await boot(page, { library: [REISEN, TEWI], statusHeld: true, ...options });
                    await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled();

                    world.releaseStatus();
                    await statusTaken(page);

                    // The first answer came after the first render, but it changes nothing that a card shows, so a press or a menu click is not lost to a new card.
                    expect(await page.evaluate(() => window.qaCardMounts)).toBe(1);
                });
            }

            test('does not make the cards again when only a file that Home never acts on changes', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI] });
                world.holdStatus();
                world.status.set(SPRITES, EDITED);
                world.status.set(WORLD, EDITED);
                await renderHome(page);
                const mounts = await page.evaluate(() => window.qaCardMounts);

                world.releaseStatus();
                await statusTaken(page);

                expect(await page.evaluate(() => window.qaCardMounts)).toBe(mounts);
            });

            test('never holds up a later render of Home, whatever the server takes', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI] });
                // The time is read in the page, where the round trips of the test are not in it. A render that waits for a read that the server
                // holds never ends, so the page gives it up and reports it as slow.
                const timeRender = () => page.evaluate(async () => {
                    const started = performance.now();
                    const rendered = (await import('/scripts/welcome-screen.js')).openWelcomeScreen({ force: true }).then(() => true);
                    const gaveUp = new Promise((resolve) => { setTimeout(resolve, 10_000, false); });
                    return await Promise.race([rendered, gaveUp]) ? performance.now() - started : Infinity;
                });
                // A slow turn of the machine only adds time, so the fastest render of each kind is the one that tells, and the two kinds alternate
                // so that a slow stretch of the machine falls on both.
                const quick = [];
                const slow = [];
                for (let sample = 0; sample < 4; sample += 1) {
                    quick.push(await timeRender());
                    world.holdStatus();
                    slow.push(await timeRender());
                    world.releaseStatus();
                    await statusTaken(page);
                }

                // A render that waited at all, even for the short time of the first one, would take longer by that time.
                const [fastest, fastestHeld] = [Math.min(...quick), Math.min(...slow)];
                expect(fastestHeld - fastest, `a render took ${fastestHeld} ms with a held status and ${fastest} ms with a fast one`).toBeLessThan(150);
                await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled();
            });

            test('shows the last known offers at once on a later render, and not the empty cards of a first one', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                world.holdStatus();

                await renderHome(page);

                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('replaces the cards of a later render when the answer differs, and not when it is the same', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI] });
                world.holdStatus();
                await renderHome(page);
                await markCard(page);
                world.releaseStatus();
                await statusTaken(page);
                expect(await cardMark(page), 'the cards were made again for the same status').toBe('1');

                world.status.set(REISEN, EDITED);
                world.holdStatus();
                await renderHome(page);
                await markCard(page);
                world.releaseStatus();

                await expect.poll(() => cardMark(page), { message: 'the cards were not made again for a new status' }).toBeNull();
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('does not replace the cards while a menu is open, and does once it is closed', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI] });
                world.holdStatus();
                world.status.set(REISEN, EDITED);
                await renderHome(page);
                await markCard(page);
                await openMenu(page, 'assistant-tewi');

                world.releaseStatus();
                await statusTaken(page);
                await settle(page, 700);

                await expect(page.getByRole('menu')).toBeVisible();
                expect(await cardMark(page), 'the cards were made again under an open menu').toBe('1');
                await page.keyboard.press('Escape');
                await expect.poll(() => cardMark(page)).toBeNull();
                expect(await labelsOfOpenMenu(page, 'assistant-reisen')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('does not replace the cards while the update alert is open, and does once it is closed', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
                await openMenu(page, 'assistant-reisen');
                await page.getByRole('menuitem', { name: 'Update Available' }).click();
                await expect(alertOf(page)).toBeVisible();
                world.holdStatus();
                world.status.set(TEWI, EDITED);
                await renderHome(page);
                await markCard(page);

                world.releaseStatus();
                await statusTaken(page);
                await settle(page, 700);

                await expect(alertOf(page)).toBeVisible();
                expect(await cardMark(page), 'the cards were made again under the alert').toBe('1');
                await page.keyboard.press('Escape');
                await expect(hosts(page)).toHaveCount(0);
                // An open menu holds the new cards back, so the wait for them must not open one on each try.
                await expect.poll(() => cardMark(page)).toBeNull();
                expect(await labelsOfOpenMenu(page, 'assistant-tewi')).toEqual(['New Chat in Conversation', 'Update Available']);
            });

            test('keeps the focus on the control of a card that is made again', async ({ page }) => {
                const world = await boot(page, { library: [REISEN, TEWI] });
                world.holdStatus();
                world.status.set(REISEN, EDITED);
                await renderHome(page);
                await markCard(page);
                await cardOf(page, 'assistant-tewi').locator('.sbHomeFootButton').first().focus();

                world.releaseStatus();
                await expect.poll(() => cardMark(page)).toBeNull();

                await expect(cardOf(page, 'assistant-tewi').locator('.sbHomeFootButton').first()).toBeFocused();
            });
        });
    });
}

for (const { name, options } of matrixViewports(VIEWPORTS, [DESKTOP])) {
    test.describe(`Restore and Update Available in Libadwaita Light at ${name}`, () => {
        test.use(options);

        test('the Update Available item of the card menu reads at 4.5:1', async ({ page }) => {
            await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED }, theme: 'Libadwaita Light' });
            expect(await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.theme)).toBe('Libadwaita Light');

            await openMenu(page, 'assistant-reisen');

            expect(await readTextContrast(page, page.getByRole('menuitem', { name: 'Update Available' }))).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        });

        test('Keep Mine and Update read at 4.5:1 in the question', async ({ page }) => {
            await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED }, theme: 'Libadwaita Light' });
            await openMenu(page, 'assistant-reisen');
            await page.getByRole('menuitem', { name: 'Update Available' }).click();
            await expect(alertOf(page)).toBeVisible();
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

            for (const answer of ['Keep Mine', 'Update']) {
                expect(await readTextContrast(page, alertOf(page).getByRole('button', { name: answer, exact: true })), answer).toBeGreaterThanOrEqual(TEXT_CONTRAST);
            }
        });

        test('Restore reads at 4.5:1 on the card of a deleted assistant', async ({ page }) => {
            await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT, theme: 'Libadwaita Light' });

            expect(await readTextContrast(page, restoreOf(page))).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        });
    });

    test.describe(`Restore and Update Available in forced colours at ${name}`, () => {
        test.use({ ...options, forcedColors: 'active' });

        test('the Update Available item keeps its text readable', async ({ page }) => {
            await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });

            await openMenu(page, 'assistant-reisen');

            expect(await readTextContrast(page, page.getByRole('menuitem', { name: 'Update Available' }))).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        });

        test('Keep Mine and Update have a border each and readable text', async ({ page }) => {
            await boot(page, { library: [REISEN, TEWI], status: { [REISEN]: EDITED } });
            await openMenu(page, 'assistant-reisen');
            await page.getByRole('menuitem', { name: 'Update Available' }).click();
            await expect(alertOf(page)).toBeVisible();
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

            for (const answer of ['Keep Mine', 'Update']) {
                const button = alertOf(page).getByRole('button', { name: answer, exact: true });
                const edge = await button.evaluate((node) => {
                    const style = getComputedStyle(node);
                    return { borderStyle: style.borderTopStyle, borderWidth: style.borderTopWidth };
                });
                expect(edge.borderStyle !== 'none' && edge.borderWidth !== '0px', `${answer} has a border: ${JSON.stringify(edge)}`).toBe(true);
                expect(await readTextContrast(page, button), `${answer}: text on what is behind it`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
            }
        });

        test('Restore keeps its text readable on the card of a deleted assistant', async ({ page }) => {
            await boot(page, { library: [TEWI], status: { [REISEN]: DELETED }, accountStorage: REISEN_DELETED_ACCOUNT });

            expect(await readTextContrast(page, restoreOf(page))).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        });
    });
}
