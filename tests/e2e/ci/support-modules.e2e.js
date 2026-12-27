import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { REISEN_AVATAR, withoutAssistantAccount } from '../../support/helpers/assistant-library.js';
import { installFixtureChats, registerFixtureChat } from '../../support/helpers/fixture-chats.js';
import { applyHomeTestSettings } from '../../support/helpers/getting-started-state.js';
import { assertIsolatedServer } from '../../support/helpers/maintainer-server.js';
import { WELCOME_SELECTOR, applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { bootApp, reloadApp, waitUntilReady, writesAreStubbed } from '../../support/app/boot.js';
import { DEFAULT_TIMEOUT as OPEN_CHAT_TIMEOUT, openChatFromHome } from '../../support/app/chat.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * The behaviour of `bootApp()`, `openPage()` and `openChatFromHome()` that a fake page cannot show: what the app does with the answers that they
 * install, and what the page has finished when they return. The options and ids that they refuse are in
 * tests/unit/ci/support-app-boot.test.js, tests/unit/ci/support-app-open.test.js and tests/unit/ci/support-app-chat.test.js.
 */

test.setTimeout(120_000);

const MARKER_KEY = 'sbSupportModulesMarker';

const WRITE_ESCAPE_CONFIG = fileURLToPath(new URL('../../support/fixtures/write-escape/write-escape.config.js', import.meta.url));
const LATE_SAVE_CONFIG = fileURLToPath(new URL('../../support/fixtures/write-escape/late-save.config.js', import.meta.url));
const ACCOUNT_LEAK_CONFIG = fileURLToPath(new URL('../../support/fixtures/write-escape/account-leak.config.js', import.meta.url));
const playwrightCli = createRequire(import.meta.url).resolve('@playwright/test/cli');

/**
 * Runs a fixture of tests/support/fixtures/write-escape in a child Playwright process, in the browser of this project, and
 * returns how each of its tests ended: `{ [title]: { status, message, annotations } }`. The child needs its own process
 * because a test that must fail cannot be asserted from inside itself.
 * @param {string} config The config of the fixture.
 * @param {string} browserName
 * @param {string} outputDir
 * @param {Record<string, string>} fixtureEnv What the config of the fixture reads.
 */
const runFixture = (config, browserName, outputDir, fixtureEnv = {}) => new Promise((resolve, reject) => {
    // The worker's own variables would make the child believe that it runs inside this worker, and the report variables
    // of a wrapper would send the child's report to the file of the run that this test belongs to.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:PW_TEST|TEST_|SILLYBUNNY_|PLAYWRIGHT_(?:JSON|HTML|BLOB))/.test(name)));
    execFile(process.execPath, [playwrightCli, 'test', '-c', config, '--reporter=json'], {
        env: { ...env, ...fixtureEnv, SB_FIXTURE_BROWSER: browserName, SB_FIXTURE_OUTPUT: outputDir },
        maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
        let report;
        try {
            report = JSON.parse(stdout);
        } catch {
            reject(new Error(`The fixture printed no report: ${error?.message ?? ''}\n${stderr}`));
            return;
        }
        const outcomes = {};
        const walk = (suite) => {
            for (const spec of suite.specs ?? []) {
                const result = spec.tests[0].results.at(-1);
                outcomes[spec.title] = {
                    status: result.status,
                    message: result.errors.map(failure => failure.message).join('\n'),
                    annotations: spec.tests[0].annotations.filter(({ type }) => type === 'write-escape').map(({ description }) => description),
                };
            }
            for (const inner of suite.suites ?? []) walk(inner);
        };
        report.suites.forEach(walk);
        resolve(outcomes);
    });
});

/**
 * @param {string} browserName
 * @param {string} outputDir
 * @param {'fail' | 'report'} mode What the guard does with a write that reaches the server: `'fail'` is its default, and `'report'` is
 *   what `SILLYBUNNY_WRITE_ESCAPES=report` asks for.
 */
const runWriteEscapeFixture = (browserName, outputDir, mode) => runFixture(WRITE_ESCAPE_CONFIG, browserName, outputDir, mode === 'report' ? { SILLYBUNNY_WRITE_ESCAPES: 'report' } : {});

const SETTINGS_PAGES = [
    'left:connections', 'left:sampling', 'left:prompting', 'left:editor', 'left:context', 'left:agents',
    'right:appearance', 'right:backgrounds', 'right:interface', 'right:bars', 'right:chat-style', 'right:messages', 'right:replies', 'right:characters-prompts', 'right:extensions', 'right:data-security', 'right:thumbnails', 'right:server', 'right:logs',
];
const CHARACTERS_PAGES = ['characters:characters', 'characters:groups', 'characters:editor', 'characters:world-info', 'characters:persona', 'characters:import'];

/** What a page that `openPage()` has returned from must show, whichever page it is. */
const readHost = page => page.evaluate(() => ({
    open: document.documentElement.dataset.sbSettingsOpen,
    animations: document.getElementById('sb-settings-page').getAnimations().length,
}));

/** Records, from the first script of the page, that the Welcome dialog was open at some moment. */
const rememberWelcome = page => page.addInitScript((selector) => {
    window.__welcomeWasOpen = false;
    new MutationObserver(() => {
        if (document.querySelector(selector)) window.__welcomeWasOpen = true;
    }).observe(document, { subtree: true, childList: true, attributes: true });
}, WELCOME_SELECTOR);

const csrfHeaders = async (request) => {
    const { token } = await (await request.get('/csrf-token')).json();
    return { 'X-CSRF-Token': token };
};

/** The settings that the server holds for the account of the worker, read outside the page, so that no route can answer. */
const readServerSettings = async (request) => {
    const answer = await (await request.post('/api/settings/get', { headers: await csrfHeaders(request), data: {} })).json();
    return JSON.parse(answer.settings);
};

/** Saves the settings as they are plus one account value, from the page, as the app does, and returns the answer of the save. */
const saveMarkerFromPage = (page, value) => page.evaluate(async ({ key, marker }) => {
    const { getRequestHeaders } = await import('/script.js');
    const read = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
    const settings = JSON.parse((await read.json()).settings);
    settings.accountStorage = { ...settings.accountStorage, [key]: marker };
    const saved = await fetch('/api/settings/save', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(settings) });
    return { status: saved.status, answer: await saved.json(), version: settings._version };
}, { key: MARKER_KEY, marker: value });

// Start-up timing differs most between the engines (the first-run Welcome walk, the end of the preloader, a settings page
// that scales in), and `bootApp()` and `openPage()` are the start of the app and of a settings page for every spec.
inEngines(() => {
    test.describe('bootApp', () => {
        test('a fresh account that shows Welcome is answered and booted to ready', async ({ page }) => {
            await rememberWelcome(page);

            await bootApp(page, {
                writes: 'stubbed',
                settings: (settings) => {
                    settings.firstRun = true;
                    applyWelcomeSettings(settings, { welcome: 'never-seen' });
                },
            });

            expect(await page.evaluate(() => window.__welcomeWasOpen)).toBe(true);
            await expect(page.locator('dialog[open]')).toHaveCount(0);
            expect(await page.evaluate(() => window.SillyTavern.getContext().name1)).toBe('Test User');
            expect(await page.evaluate(() => Boolean(document.getElementById('preloader')))).toBe(false);
        });

        test('an account that has finished its first run boots with no Welcome dialog', async ({ page }) => {
            await rememberWelcome(page);

            await bootApp(page, { writes: 'stubbed' });

            expect(await page.evaluate(() => window.__welcomeWasOpen)).toBe(false);
        });

        test('firstRun: show leaves Welcome open for a spec that tests it', async ({ page }) => {
            await bootApp(page, {
                writes: 'stubbed',
                firstRun: 'show',
                settings: (settings) => {
                    settings.firstRun = false;
                    applyWelcomeSettings(settings, { welcome: 'show-at-startup' });
                },
            });

            await expect(page.locator(WELCOME_SELECTOR)).toBeVisible();
        });

        test('backend and settings reach the app, and the settings function reaches the rest of the answer', async ({ page }) => {
            await bootApp(page, {
                writes: 'stubbed',
                backend: 'textgenerationwebui',
                settings: (settings, answer) => {
                    settings.power_user.reduced_motion = false;
                    settings.power_user.sb_support_marker = 'set';
                    answer.world_names = ['sb-support-book'];
                },
            });

            const state = await page.evaluate(async () => {
                const { getRequestHeaders } = await import('/script.js');
                const { power_user } = await import('/scripts/power-user.js');
                const read = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
                return {
                    mainApi: window.SillyTavern.getContext().mainApi,
                    selected: document.getElementById('main_api').value,
                    reducedMotion: power_user.reduced_motion,
                    marker: power_user.sb_support_marker,
                    worldNames: (await read.json()).world_names,
                };
            });

            expect(state).toEqual({ mainApi: 'textgenerationwebui', selected: 'textgenerationwebui', reducedMotion: false, marker: 'set', worldNames: ['sb-support-book'] });
        });

        test('a settings function that throws fails the boot at once, with its message', async ({ page }) => {
            const started = Date.now();

            await expect(bootApp(page, { writes: 'stubbed', settings: () => { throw new Error('the fixture is missing'); } }))
                .rejects.toThrow('The settings answer of the boot could not be built: the fixture is missing');
            expect(Date.now() - started).toBeLessThan(30_000);
        });

        test('writes: stubbed keeps a save from the server', async ({ page, request }) => {
            await bootApp(page, { writes: 'stubbed' });
            expect(writesAreStubbed(page)).toBe(true);

            const saved = await saveMarkerFromPage(page, 'stubbed');

            expect(saved.status).toBe(200);
            expect(saved.answer).toEqual({ result: 'ok', version: saved.version + 1 });
            expect((await readServerSettings(request)).accountStorage?.[MARKER_KEY]).toBeUndefined();
        });

        test('writes: real lets a save reach the account of the worker', async ({ page, request, baseURL }) => {
            assertIsolatedServer(baseURL, 'Support modules');
            await bootApp(page, { writes: 'real' });
            expect(writesAreStubbed(page)).toBe(false);

            try {
                const saved = await saveMarkerFromPage(page, 'real');

                expect(saved.status).toBe(200);
                expect((await readServerSettings(request)).accountStorage?.[MARKER_KEY]).toBe('real');
            } finally {
                const restored = await readServerSettings(request);
                delete restored.accountStorage[MARKER_KEY];
                await request.post('/api/settings/save', { headers: await csrfHeaders(request), data: restored });
            }
            expect((await readServerSettings(request)).accountStorage?.[MARKER_KEY]).toBeUndefined();
        });

        test('path starts the page at an address of the app, with its query string', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed', path: '/?x=1' });

            expect(new URL(page.url()).search).toBe('?x=1');
            expect(await page.evaluate(() => Boolean(window.SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready')))).toBe(true);
        });

        test('reloadApp loads the page again with the same answers and returns when it takes input', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed', backend: 'novel' });
            await page.evaluate(() => { window.__beforeReload = true; });

            await reloadApp(page);

            expect(await page.evaluate(() => window.__beforeReload)).toBeUndefined();
            expect(await page.evaluate(() => window.SillyTavern.getContext().mainApi)).toBe('novel');
        });
    });

    test.describe('waitUntilReady', () => {
        const appHasFired = page => page.evaluate(() => ({
            ready: Boolean(window.SillyTavern?.getContext?.()?.eventSource?.autoFireLastArgs?.has('app_ready')),
            preloader: Boolean(document.getElementById('preloader')),
        }));

        test('returns when the app of a page that the spec loaded has fired app_ready', async ({ page }) => {
            await page.goto('/', { waitUntil: 'commit' });

            await waitUntilReady(page);

            expect(await appHasFired(page)).toEqual({ ready: true, preloader: false });
        });

        test('waits for the app that starts under an open Welcome dialog, and leaves the dialog open', async ({ page }) => {
        // An account that has finished its first run opens Welcome at startup and goes on starting under it.
            await bootApp(page, {
                writes: 'stubbed',
                firstRun: 'show',
                settings: (settings) => {
                    settings.firstRun = false;
                    applyWelcomeSettings(settings, { welcome: 'show-at-startup' });
                },
            });
            await expect(page.locator(WELCOME_SELECTOR)).toBeVisible();

            await waitUntilReady(page);

            expect(await appHasFired(page)).toEqual({ ready: true, preloader: false });
            await expect(page.locator(WELCOME_SELECTOR)).toBeVisible();
        });
    });

    test.describe('a stubbed write that reaches the server', () => {
        const WHILE_GOING_ON = 'a save through a route that ends in continue() while the test goes on';
        const LAST_STEP = 'a save through a route that ends in continue() as the last step of the test';
        const SENT_ON = 'a save through a route that ends in fallback()';
        const NEXT_TEST = 'a test that follows a failed one is not blamed';
        const REQUEST = 'POST /api/settings/save reached the server, but this page asked for stubbed writes.';
        const FIX = 'end it in route.fallback()';

        test('fails the test that made it, with the request and the way to fix it, and no other test', async ({ browserName }, testInfo) => {
            const outcomes = await runWriteEscapeFixture(browserName, testInfo.outputPath('fail'), 'fail');

            for (const title of [WHILE_GOING_ON, LAST_STEP]) {
                expect(outcomes[title].status, title).toBe('failed');
                expect(outcomes[title].message, title).toContain(REQUEST);
                expect(outcomes[title].message, title).toContain(FIX);
            }
            expect(outcomes[SENT_ON].status).toBe('passed');
            expect(outcomes[NEXT_TEST].status).toBe('passed');
        });

        test('only annotates the test that made it while the guard is set to report', async ({ browserName }, testInfo) => {
            const outcomes = await runWriteEscapeFixture(browserName, testInfo.outputPath('report'), 'report');

            for (const title of [WHILE_GOING_ON, LAST_STEP]) {
                expect(outcomes[title].status, title).toBe('passed');
                expect(outcomes[title].annotations, title).toHaveLength(1);
                expect(outcomes[title].annotations[0], title).toContain(REQUEST);
            }
            expect(outcomes[SENT_ON].annotations).toEqual([]);
            expect(outcomes[NEXT_TEST].annotations).toEqual([]);
        });
    });

    test.describe('a save that falls due after a test', () => {
        const TESTS = [
            'a page that bootApp() started',
            'a context that the test made and closed as its last act',
            'a page of real writes whose test stubs its saves with its own route',
            'a page that only called stubWrites()',
            'a popup of the booted page',
        ];
        const keyOf = title => `sbLateSave ${title}`;

        test('never reaches the server, whichever way the page and its context were made', async ({ browserName, request, baseURL }, testInfo) => {
            assertIsolatedServer(baseURL, 'Support modules');
            const { storageState, extraHTTPHeaders } = testInfo.project.use;
            const use = { baseURL, storageState, extraHTTPHeaders };

            try {
                const outcomes = await runFixture(LATE_SAVE_CONFIG, browserName, testInfo.outputPath('late-save'), { SB_FIXTURE_USE: JSON.stringify(use) });

                // The child's pages have closed, and a save that reached the server did so within the close of each context.
                expect(Object.fromEntries(TESTS.map(title => [title, outcomes[title]?.status]))).toEqual(Object.fromEntries(TESTS.map(title => [title, 'passed'])));
                const { power_user: saved } = await readServerSettings(request);
                expect(TESTS.filter(title => keyOf(title) in saved)).toEqual([]);
            } finally {
                const restored = await readServerSettings(request);
                for (const title of TESTS) delete restored.power_user[keyOf(title)];
                await request.post('/api/settings/save', { headers: await csrfHeaders(request), data: restored });
            }
        });
    });

    test.describe('a spec of real writes that leaves the account changed', () => {
        const LEAVES = 'a spec of real writes leaves the backend and reduced motion changed';
        const NEXT = 'the next spec of the worker finds the account as the first one found it';

        test('leaves the settings of the account of its worker as it found them', async ({ browserName, request, baseURL }, testInfo) => {
            assertIsolatedServer(baseURL, 'Support modules');
            const { storageState, extraHTTPHeaders } = testInfo.project.use;
            const use = { baseURL, storageState, extraHTTPHeaders };
            const before = await readServerSettings(request);

            try {
                const outcomes = await runFixture(ACCOUNT_LEAK_CONFIG, browserName, testInfo.outputPath('account-leak'), { SB_FIXTURE_USE: JSON.stringify(use) });

                expect(Object.fromEntries([LEAVES, NEXT].map(title => [title, outcomes[title]?.status])), outcomes[NEXT]?.message).toEqual({ [LEAVES]: 'passed', [NEXT]: 'passed' });
            } finally {
                // A leak that the guard missed must not reach the specs that follow this one.
                const left = await readServerSettings(request);
                left.main_api = before.main_api;
                left.power_user.reduced_motion = before.power_user.reduced_motion;
                await request.post('/api/settings/save', { headers: await csrfHeaders(request), data: left });
            }
        });
    });

    test.describe('openPage', () => {
        test('returns only after the opening animation of the settings page has ended', async ({ page }) => {
        // The page scales in for a quarter of a second, which the steps before the end of `openPage()` can outlast on a quiet
        // machine. A slower animation makes a return that does not wait for the end show.
            await page.addInitScript(() => {
                window.__pageAnimations = 0;
                const animate = Element.prototype.animate;
                Element.prototype.animate = function (keyframes, options) {
                    if (this.id !== 'sb-settings-page') return animate.call(this, keyframes, options);
                    window.__pageAnimations++;
                    return animate.call(this, keyframes, { ...options, duration: 2500 });
                };
            });
            await bootApp(page, { writes: 'stubbed', settings: (settings) => { settings.power_user.reduced_motion = false; } });

            // A bare openTab() returns while the page still scales in, which is what a click right after it meets.
            const whileOpening = await page.evaluate(() => {
                window.SillyBunnyShell.openTab('right', 'appearance');
                const host = document.getElementById('sb-settings-page');
                return { opening: host.classList.contains('sb-settings-page--opening'), animating: host.getAnimations().length > 0 };
            });
            expect(whileOpening).toEqual({ opening: true, animating: true });
            await page.locator('#sb-settings-close').evaluate(button => button.click());
            await expect(page.locator('#sb-settings-page')).toBeHidden();
            const animatedBefore = await page.evaluate(() => window.__pageAnimations);

            await openPage(page, 'right:appearance');

            const atReturn = await page.evaluate(() => {
                const host = document.getElementById('sb-settings-page');
                return {
                    hidden: host.hidden,
                    opening: host.classList.contains('sb-settings-page--opening'),
                    animations: host.getAnimations().length,
                    panel: document.querySelector('[data-sb-panel="appearance"]')?.getAttribute('aria-hidden'),
                    busy: document.querySelectorAll('[data-sb-panel="appearance"][aria-busy="true"]').length,
                    animated: window.__pageAnimations,
                };
            });
            // The page did animate during this open, so that the empty list of animations at return is the end of one.
            expect(atReturn.animated).toBeGreaterThan(animatedBefore);
            expect({ ...atReturn, animated: undefined }).toEqual({ hidden: false, opening: false, animations: 0, panel: 'false', busy: 0, animated: undefined });
        });

        test('opens every settings page, one after the other, each shown and still', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });

            for (const id of SETTINGS_PAGES) {
                await openPage(page, id);
                expect({ id, ...await readHost(page) }).toEqual({ id, open: 'true', animations: 0 });
                await expect(page.locator(`[data-sb-panel="${id.split(':')[1]}"]`)).toHaveAttribute('aria-hidden', 'false');
            }
        });

        test('opens every page of the Characters shell, one after the other, each still', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });

            for (const id of CHARACTERS_PAGES) {
                await openPage(page, id);
                expect({ id, ...await readHost(page) }).toEqual({ id, open: 'true', animations: 0 });
            }
        });

        test('names the known pages when it gets an id that does not exist', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });

            await expect(openPage(page, 'right:unknown')).rejects.toThrow(/known ids are left:connections/);
        });
    });
    test.describe('openChatFromHome', () => {
        const CARD = '#chat > .welcomePanel .sbHomeCard[data-sb-home-key="assistant-reisen"]';
        const EXISTING_CHAT = 'qa-existing-chat';

        /**
         * Starts Home with a Reisen card that already has a chat file, so that Start New Chat loads twice: the chat she has,
         * then a new one. A chat prints its messages first and then waits for every listener of `CHAT_CHANGED` before the load
         * ends (`CHAT_LOADED`), and an extension can be slow there. A listener that the test adds holds the second load at that
         * point: until `release()` the new chat's greeting is on screen and the load has not ended.
         */
        async function bootWithSlowSecondLoad(page) {
            await installFixtureChats(page);
            registerFixtureChat(page, { avatar: REISEN_AVATAR, name: 'Assistant Reisen', chat: EXISTING_CHAT });
            await bootApp(page, {
                writes: 'stubbed',
                settings: (settings) => {
                    applyHomeTestSettings(settings);
                    settings.accountStorage = { ...withoutAssistantAccount(settings.accountStorage), WelcomePage_LastMode: 'roleplay' };
                },
            });
            await expect(page.locator(`${CARD} .sbHomeCardOpen`)).toBeEnabled();
            await page.evaluate(async () => {
                const { eventSource, event_types } = await import('/scripts/events.js');
                let changes = 0;
                let release = () => {};
                const gate = new Promise((resolve) => { release = resolve; });
                window.sbSecondLoad = { release, held: false };
                eventSource.on(event_types.CHAT_CHANGED, () => {
                    changes += 1;
                    if (changes !== 2) return undefined;
                    window.sbSecondLoad.held = true;
                    return gate;
                });
            });
            return {
                held: () => page.evaluate(() => window.sbSecondLoad.held),
                release: () => page.evaluate(() => window.sbSecondLoad.release()),
            };
        }

        const loadsOf = page => page.evaluate(() => window.sbOpenChatFromHome.loads);
        const chatIdOf = page => page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
        const startNewChat = page => page.locator(`${CARD} .sbHomeFootButton`).first();

        test('does not return while the new chat shows its greeting and its load has not ended, and returns when it has', async ({ page }) => {
            const { held, release } = await bootWithSlowSecondLoad(page);

            let returned = false;
            const opening = openChatFromHome(page, startNewChat(page), { avatar: REISEN_AVATAR }).then(() => { returned = true; });
            // The second load starts only after the first has ended. On a loaded WebKit both together take longer than the 5 s that a poll waits by default.
            await expect.poll(held, { timeout: OPEN_CHAT_TIMEOUT }).toBe(true);

            // What a wait for the greeting sees here: the greeting, shown, in a chat whose load is still running.
            await expect(page.locator('#chat .mes[mesid="0"]')).toBeVisible();
            expect(await loadsOf(page)).toBe(1);
            expect(returned).toBe(false);

            await release();
            await opening;

            expect(await loadsOf(page)).toBe(2);
            await expect(page.locator('#chat .mes[mesid="0"]')).toBeVisible();
        });

        test('a message sent after it returns stays in the open chat', async ({ page }) => {
            const { held, release } = await bootWithSlowSecondLoad(page);

            const opening = openChatFromHome(page, startNewChat(page), { avatar: REISEN_AVATAR });
            await expect.poll(held, { timeout: OPEN_CHAT_TIMEOUT }).toBe(true);
            await release();
            await opening;
            await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/send Hello there.'));

            await expect(page.locator('#chat .mes[is_user="true"]')).toHaveCount(1);
            expect(await page.evaluate(() => window.SillyTavern.getContext().chat.filter(message => message.is_user).length)).toBe(1);
        });

        for (const [name, control, options, check] of [
            ['a character that has no chat file after its one load', 0, { avatar: REISEN_AVATAR }, async page => expect(await page.evaluate(() => window.sbOpenChatFromHome.loads)).toBe(1)],
            ['a temporary chat after its one load', 1, { temporary: true }, async page => expect(await chatIdOf(page)).toMatch(/^Temporary Chat: /)],
        ]) {
            test(`returns for ${name}`, async ({ page }) => {
                await page.route(/\/api\/characters\/chats$/, route => route.fulfill({ json: [] }));
                await bootApp(page, {
                    writes: 'stubbed',
                    settings: (settings) => {
                        applyHomeTestSettings(settings);
                        settings.accountStorage = { ...withoutAssistantAccount(settings.accountStorage), WelcomePage_LastMode: 'roleplay' };
                    },
                });
                await expect(page.locator(`${CARD} .sbHomeCardOpen`)).toBeEnabled();

                await openChatFromHome(page, page.locator(`${CARD} .sbHomeFootButton`).nth(control), options);

                await expect(page.locator('#chat .mes[mesid="0"]')).toBeVisible();
                await check(page);
            });
        }
    });
});
