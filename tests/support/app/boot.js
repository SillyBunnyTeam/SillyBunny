import { test } from '@playwright/test';
import { answerFirstRunWelcome, applyWelcomeSettings } from '../helpers/welcome-dialog.js';
import { fetchBodyOrSkip } from '../helpers/route-fetch.js';
import { rememberAccount } from './account.js';
import { cutNetworkAtClose, hasStubbedWrites, stubWrites } from './writes.js';

/*
 * The one way a SillyBunny spec starts the app. It installs the answers that the spec asked for before the page loads,
 * loads the page, and returns when the page takes input.
 *
 * Only the interface below is for callers. The file keeps the rest private so that a change to how the app starts
 * (a new first-run step, a new readiness signal) is one change here and none in the specs.
 */

/** The values of `main_api` that the app knows (the options of `#main_api`). */
const BACKENDS = Object.freeze(['openai', 'textgenerationwebui', 'novel', 'koboldhorde', 'kobold']);
const WRITES = Object.freeze(['stubbed', 'real']);
const OPTION_NAMES = Object.freeze(['backend', 'settings', 'firstRun', 'writes', 'timeout', 'path']);
const DEFAULT_TIMEOUT = 60_000;

/**
 * What a page was booted with, so that `reloadApp()` waits for the same things. `failure` is armed before every load; the
 * settings route rejects it when the `settings` function throws, which can happen before the load call returns.
 * @type {WeakMap<import('@playwright/test').Page, { firstRun: 'show' | undefined, timeout: number, failure: { promise: Promise<never>, reject: (error: Error) => void } | null }>}
 */
const bootedPages = new WeakMap();

/** @typedef {(settings: Record<string, any>, answer: Record<string, any>) => unknown} SettingsPatch */

/** @param {unknown} value */
const describeValue = value => (typeof value === 'string' ? `'${value}'` : String(value));

/**
 * A path is on the origin of the app when it starts with a slash and a base address keeps its origin: `//host/` and `/\\host/`
 * start with a slash too, and the URL parser reads them as another host.
 * @param {unknown} path
 */
function isPathOfApp(path) {
    return typeof path === 'string' && path.startsWith('/') && new URL(path, 'http://app.invalid').origin === 'http://app.invalid';
}

/**
 * Checks the options before anything touches the page, so that a mistake names the option instead of showing as a timeout.
 * @param {Record<string, unknown> | undefined} options
 */
function validateOptions(options) {
    if (options === null || typeof options !== 'object') {
        throw new Error('bootApp(page, options) needs an options object with `writes`: \'stubbed\' keeps saves from the server, \'real\' lets them reach the account of the worker.');
    }
    const unknown = Object.keys(options).filter(name => !OPTION_NAMES.includes(name));
    if (unknown.length) {
        throw new Error(`bootApp() has no option ${unknown.map(name => `\`${name}\``).join(', ')}. Its options are ${OPTION_NAMES.map(name => `\`${name}\``).join(', ')}.`);
    }
    if (!WRITES.includes(/** @type {string} */ (options.writes))) {
        throw new Error(`bootApp() needs \`writes\`, and it has no default. Choose 'stubbed' to keep saves from the server (a spec that changes settings, chats or characters), or 'real' to let them reach the account of the worker. Got ${describeValue(options.writes)}.`);
    }
    if (options.firstRun !== undefined && options.firstRun !== 'show') {
        throw new Error(`bootApp() takes \`firstRun: 'show'\` to leave Welcome open for a spec that tests it, or no \`firstRun\`. Got ${describeValue(options.firstRun)}.`);
    }
    if (options.backend !== undefined && !BACKENDS.includes(/** @type {string} */ (options.backend))) {
        throw new Error(`bootApp() \`backend\` is a value of \`main_api\`: ${BACKENDS.map(describeValue).join(', ')}. Got ${describeValue(options.backend)}.`);
    }
    if (options.settings !== undefined && ![options.settings].flat().every(patch => typeof patch === 'function')) {
        throw new Error('bootApp() `settings` is a function (settings, answer) that edits the parsed settings, and the rest of the answer of /api/settings/get, in place, or a list of such functions that run in order.');
    }
    if (options.timeout !== undefined && !(Number(options.timeout) > 0)) {
        throw new Error(`bootApp() \`timeout\` is a number of milliseconds. Got ${describeValue(options.timeout)}.`);
    }
    if (options.path !== undefined && !isPathOfApp(options.path)) {
        throw new Error(`bootApp() \`path\` is an address on the origin of the app that starts with one slash, such as '/?x=1'. Got ${describeValue(options.path)}.`);
    }
}

/**
 * The settings route patches the real answer and never replaces it, because a canned answer would hide the saved state of
 * the worker's account that the spec has not named (themes, presets, the character list's order).
 * @param {import('@playwright/test').Page} page
 * @param {{ firstRun: 'show' | undefined, writes: string, backend?: string, settings?: SettingsPatch | SettingsPatch[] }} plan
 */
async function patchSettingsAnswer(page, plan) {
    await page.route('**/api/settings/get', async (route) => {
        // One retry: the fetch can land on a keep-alive socket that the server has just closed.
        const fetched = await fetchBodyOrSkip(route, response => response.json(), undefined, { retryOnce: true });
        if (!fetched) return;
        const { response, body: answer } = fetched;
        try {
            if (plan.writes === 'real') rememberAccount(page.context(), answer.settings);
            const settings = JSON.parse(answer.settings);
            if (plan.firstRun !== 'show' && plan.writes === 'stubbed') {
                // A save that is stubbed can never store the end of the first run or the fact that Welcome was seen, so the
                // answer has to say both. With real writes the account's own state stands, and a Welcome dialog is answered
                // for real, which stores it.
                settings.firstRun = false;
                applyWelcomeSettings(settings);
            }
            if (plan.backend) settings.main_api = plan.backend;
            for (const patch of [plan.settings ?? []].flat()) await patch(settings, answer);
            answer.settings = JSON.stringify(settings);
        } catch (error) {
            bootedPages.get(page)?.failure?.reject(new Error(`The settings answer of the boot could not be built: ${error?.message ?? error}`));
            await route.abort().catch(() => {});
            return;
        }
        return route.fulfill({ response, json: answer });
    });
}

/**
 * Makes ready a promise that rejects when the settings of the next load cannot be built, so that the wait fails with that
 * message instead of with its own timeout.
 * @param {import('@playwright/test').Page} page
 */
function armFailure(page) {
    let reject = () => {};
    const promise = new Promise((_, rejectPromise) => { reject = rejectPromise; });
    promise.catch(() => {});
    bootedPages.get(page).failure = { promise, reject };
}

/**
 * Signs in to the first account that has no password when the server shows its login page (a server that has accounts and a
 * browser with no session).
 * @param {import('@playwright/test').Page} page
 */
async function signInIfAsked(page) {
    if (await page.locator('body.login').count() === 0) return;
    // eslint-disable-next-line playwright/no-networkidle
    await page.waitForLoadState('networkidle');
    // A password-protected account stays on the login page when clicked, so the accounts are tried from last to first.
    const accounts = page.locator('#userList .userSelect');
    for (let index = await accounts.count() - 1; index >= 0; index--) {
        await accounts.nth(index).click();
        const signedIn = await page.waitForURL(url => url.pathname !== '/login', { timeout: 3000 }).then(() => true, () => false);
        if (signedIn) return;
    }
    throw new Error('Could not sign in to any account that has no password.');
}

/**
 * Reads the state of the start-up from inside the page: `welcome` and `popup` while a dialog of the first run is open,
 * `ready` once the app can take input (or, when the spec keeps Welcome, once Welcome is open), otherwise false. With `appOnly`
 * no dialog counts: the state is `ready` once the app has fired `app_ready` and the preloader is gone, whatever is open.
 * A `getContext()` call throws while the app's modules are still initialising, and a `waitForFunction` predicate that throws
 * fails the wait instead of trying again, so a throw means not ready yet.
 * @param {{ answerWelcome: boolean, appOnly?: boolean }} options
 * @returns {'welcome' | 'popup' | 'ready' | false}
 */
function readStartupState({ answerWelcome, appOnly }) {
    // A dialog that is closing keeps `open` until its exit animation ends, and the answer to Welcome ends in that state, so
    // a closing dialog is not an open one. A spec that keeps Welcome is done waiting once the dialog is open, because a first
    // run holds the start-up there.
    if (!appOnly && document.querySelector('dialog[open]:not([closing]) .sbWelcomeDialog')) return answerWelcome ? 'welcome' : 'ready';
    if (!appOnly && document.querySelector('dialog[open] .onboarding')) return 'popup';
    let appReady = false;
    try {
        // The emitter records `app_ready` after every listener has finished, so the shell, the extensions and the lists are built.
        appReady = Boolean(window.SillyTavern?.getContext?.()?.eventSource?.autoFireLastArgs?.has('app_ready'));
    } catch {
        appReady = false;
    }
    // The app lets the preloader go before its start-up has finished, and `app_ready` can precede the removal of the preloader
    // on a slow page, so both are needed.
    return appReady && !document.getElementById('preloader') ? 'ready' : false;
}

/**
 * Waits for a load that has started: the app has fired `app_ready`, the preloader is gone, and no dialog of the first run is
 * left open. A Welcome dialog is answered (unless the spec keeps it with `firstRun: 'show'`); the onboarding popup of upstream
 * fails the wait, because answering it would hide a Welcome dialog that did not load.
 * @param {import('@playwright/test').Page} page
 * @param {{ answerWelcome: boolean, appOnly?: boolean, timeout: number, failure?: Promise<never> }} wait `failure` rejects when the
 *   settings answer of the load could not be built.
 */
async function waitForStartup(page, { answerWelcome, appOnly, timeout, failure }) {
    const deadline = Date.now() + timeout;
    const args = appOnly ? { answerWelcome, appOnly } : { answerWelcome };
    const next = async () => {
        const handle = await page.waitForFunction(readStartupState, args, { timeout: Math.max(1, deadline - Date.now()) });
        try {
            return await handle.jsonValue();
        } finally {
            await handle.dispose();
        }
    };
    for (;;) {
        const pending = next();
        // When the settings function fails first, this wait is left behind and may reject later; nobody reads it then.
        pending.catch(() => {});
        const state = await Promise.race(failure ? [pending, failure] : [pending]);
        if (state === 'ready') return;
        if (state === 'popup') {
            throw new Error('The first run showed the onboarding popup of upstream, so the Welcome dialog did not load.');
        }
        await answerFirstRunWelcome(page);
    }
}

/**
 * Waits for the load that `bootApp()` or `reloadApp()` started, with the options of the boot.
 * @param {import('@playwright/test').Page} page
 */
function waitAfterLoad(page) {
    const booted = bootedPages.get(page);
    return waitForStartup(page, { answerWelcome: booted.firstRun !== 'show', timeout: booted.timeout, failure: booted.failure.promise });
}

/**
 * Waits until the app of a page has fired `app_ready` and the preloader is gone, for a page that a spec loads itself on purpose
 * (it holds an answer of the start, or reads the page while it starts, so `bootApp()` cannot do the load). It does not answer
 * a Welcome dialog and does not mind an open one: a spec that tests Welcome answers it, and then waits for the app that
 * started under it. A page that `bootApp()` started also fails the wait when a settings function throws during the load.
 * @param {import('@playwright/test').Page} page
 * @param {{ timeout?: number }} [options] How long the app may take, 60 s without it.
 */
export async function waitUntilReady(page, { timeout = DEFAULT_TIMEOUT } = {}) {
    await waitForStartup(page, { answerWelcome: false, appOnly: true, timeout, failure: bootedPages.get(page)?.failure?.promise });
}

/**
 * Starts the app on a page and returns when the page takes input.
 *
 * "Takes input" means: the app has fired `app_ready`, so every start-up listener has finished and the shell, the lists and
 * the extensions are built; the preloader is gone; and no dialog of the first run is open. A chat that the app opens is not
 * part of it: a chat is opened by a step of the spec (a Home card, a Recent Chats entry), and waiting for the chat to load
 * once, and the composer to take the focus, belongs to that step.
 *
 * The page's settings answer is the real one, patched. Before `settings` runs, `backend` is applied and, with
 * `writes: 'stubbed'`, the first run is ended and Welcome is closed (see `writes` and `firstRun`).
 *
 * It also runs outside a test (the server prime does); the settings audit log then has no test name.
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {'stubbed' | 'real'} options.writes No default. `'stubbed'` answers every request that writes settings, chats,
 *   characters, presets, secrets or agents without sending it to the server, hides toasts (`showToasts()` of
 *   `helpers/maintainer-server.js` shows them again), and gives the pages of its context conversations of their own;
 *   the settings answer then says that the first run is over, because no save can store its end. `'real'` lets writes reach
 *   the account of the worker, and leaves the account's own first-run state. With either, the context goes offline as its
 *   close begins, so a save that falls due after the test reaches no server (see `cutNetworkAtClose()` in `writes.js`). With
 *   `'real'` the settings of the account are then written back as the first answer of the boot held them (see `account.js`).
 * @param {'openai' | 'textgenerationwebui' | 'novel' | 'koboldhorde' | 'kobold'} [options.backend] The `main_api` of the
 *   settings. Prompt rows and sampler pages show only for the backend that owns them.
 * @param {SettingsPatch | SettingsPatch[]} [options.settings] Edits the parsed `settings` of the answer, and the other fields
 *   of the answer (`themes`, `world_names`, the preset lists), in place. It runs on every read of the settings, after the
 *   patches above, so a reload meets it again. A list runs in order, so that a helper's patch and a spec's own patch compose
 *   without a second route. A return value is ignored. A function that throws fails the boot with its message.
 * @param {'show'} [options.firstRun] Leaves Welcome and the first-run state of the answer as they are, and does not answer
 *   Welcome, for a spec that tests the dialog. Without it, a Welcome dialog that opens is answered (the persona is named
 *   "Test User" and Show at Startup stays off), and the onboarding popup of upstream fails the boot.
 * @param {number} [options.timeout] How long the boot may take, 60 s without it. A first boot of a server that other servers
 *   boot beside it can need longer.
 * @param {string} [options.path] The address that the page loads, `/` without it. It is on the origin of the app, for a spec
 *   about a start with a query string (`/?x=1`).
 */
export async function bootApp(page, options) {
    validateOptions(options);
    const { writes, backend, settings, firstRun, timeout = DEFAULT_TIMEOUT, path = '/' } = options;
    bootedPages.set(page, { firstRun, timeout, failure: null });
    armFailure(page);
    // A spec with `writes: 'real'` often answers its own saves with a route of the page. Once the context closes, that route
    // stops answering, so the save that falls due then must find no network, as with stubbed writes.
    cutNetworkAtClose(page.context());
    if (writes === 'stubbed') {
        await stubWrites(page, { titlePath: testTitlePath() });
    }
    // Each boot is the first of its day for the account, and the daily check would then fetch the branch of the checkout from GitHub.
    await page.context().route('**/api/server-admin/available-update', route => route.fulfill({ json: { update: null } }));
    await patchSettingsAnswer(page, { firstRun, writes, backend, settings });
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await signInIfAsked(page);
    await waitAfterLoad(page);
}

/**
 * Loads the page again and returns when it takes input, with the routes and the options of `bootApp()`. A page that an
 * editor holds a draft in asks "leave site?", and nobody answers a dialog that is not answered, so the dialog is accepted.
 * @param {import('@playwright/test').Page} page A page that `bootApp()` started.
 */
export async function reloadApp(page) {
    if (!bootedPages.has(page)) {
        throw new Error('reloadApp() needs a page that bootApp() started.');
    }
    armFailure(page);
    const leave = dialog => dialog.accept().catch(() => {});
    page.on('dialog', leave);
    try {
        await page.reload({ waitUntil: 'domcontentloaded' });
    } finally {
        page.off('dialog', leave);
    }
    await waitAfterLoad(page);
}

/**
 * Whether the page was started with `writes: 'stubbed'`. A helper that changes a setting through the app's own handlers
 * checks it, because those handlers save.
 * @param {import('@playwright/test').Page} page
 */
export const writesAreStubbed = hasStubbedWrites;

/** The title of the running test, for the settings audit log; empty outside a test. */
function testTitlePath() {
    try {
        return test.info().titlePath;
    } catch {
        return [];
    }
}
