import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { acceptPopup } from '../../support/helpers/popup.js';
import { installFixtureChats, pickFixtureCharacters } from '../../support/helpers/fixture-chats.js';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { TOAST_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

// End-to-end coverage for the connection profile change notice: one summary toast per user switch,
// silent scripted switches, the "Also sets" card line, and the id-keyed View popup.
// Run it against an isolated server through an out-of-repo config (absolute testDir, channel 'msedge', baseURL of
// that server). Such a config resolves '@playwright/test' from its own folder, so set NODE_PATH=<repo>/tests/node_modules.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

// Silent windows without a pending settle move this clock instead of waiting in real time. It runs at real speed
// otherwise. One test loads the app twice, so the clock is installed once per test, not in loadApp().
test.beforeEach(async ({ page }) => {
    await page.clock.install();
});

// Longer than the 750 ms quiet window plus the 3 s busy grace, so a late summary would have shown.
const SILENT_WAIT_MS = 4000;
const AUTOSAVE_DELAY_MS = 1000;
const SUMMARY_TIMEOUT_MS = 10000;
const MOBILE_VIEWPORT = Object.freeze({ width: 390, height: 844 });
// A user preset cloned from the bundled Default, so a switch to CC_B changes the preset.
const SECOND_PRESET = 'SB Notice Second';
// The prompt-editor guard can hold the preset step of a switch for the preset manager's 10 s wait.
const GUARDED_SUMMARY_TIMEOUT_MS = 25000;
// A write that the debounce starts reaches the route handler in real time, after the clock has moved.
const WRITE_TAIL_MS = 300;
// Longer than the 750 ms quiet window, so a report that does not wait for the Regex apply closes before the save returns.
const REGEX_SAVE_DELAY_MS = 1800;

const REGEX_PRESET_A = Object.freeze({ id: 'sb-e2e-regex-a', name: 'SB Regex A', isSelected: true, global: [], scoped: [], preset: [] });
const REGEX_PRESET_B = Object.freeze({ id: 'sb-e2e-regex-b', name: 'SB Regex B', isSelected: false, global: [], scoped: [], preset: [] });
// A scoped script that SB Regex B enables, shaped like the ones the Regex extension stores on a character.
const SCOPED_REGEX_SCRIPT = Object.freeze({ id: 'sb-e2e-scoped', scriptName: 'SB Scoped', findRegex: 'x', replaceString: 'x', placement: [], disabled: true, runOnEdit: false });

/**
 * Builds a profile shaped like the ones `readProfileFromCommands` writes, snapshot fields included.
 * @param {object} fields Profile fields
 * @returns {object} Profile
 */
function profile(fields) {
    return {
        exclude: [],
        folderId: null,
        fav: false,
        'active-agents': '<None>',
        samplers: 'Temperature: 1, Top P: 1, Top K: 0',
        'instruct-template': 'Alpaca',
        'context-template': 'Alpaca',
        'system-prompt': 'Neutral - Chat',
        'world-info-active-count': '0',
        ...fields,
    };
}

/**
 * A Chat Completion profile on the bundled `Default` preset.
 * @param {object} fields Profile fields
 * @returns {object} Profile
 */
function ccProfile(fields) {
    return profile({
        mode: 'cc',
        api: 'openai',
        preset: 'Default',
        'stop-strings': '',
        'start-reply-with': '',
        'reasoning-template': 'DeepSeek',
        ...fields,
    });
}

const CC_A = ccProfile({ id: 'sb-e2e-cc-a', name: 'CC_A', 'reasoning-effort': 'high', verbosity: 'low' });
const CC_B = ccProfile({ id: 'sb-e2e-cc-b', name: 'CC_B', preset: SECOND_PRESET, 'reasoning-effort': 'low', verbosity: 'high' });
const CC_HTML = ccProfile({ id: 'sb-e2e-cc-html', name: '<b>x</b>', 'start-reply-with': '<u>y</u>', 'reasoning-effort': 'medium', verbosity: 'medium' });
const CC_REGEX = ccProfile({ id: 'sb-e2e-cc-regex', name: 'CC_REGEX', 'regex-preset': REGEX_PRESET_B.id });
const TC_A = profile({
    id: 'sb-e2e-tc-a',
    name: 'TC_A',
    mode: 'tc',
    api: 'ooba',
    preset: 'Default',
    'sysprompt-state': 'true',
    sysprompt: 'Neutral - Chat',
    'instruct-state': 'true',
    instruct: 'Alpaca',
    context: 'Alpaca',
    'stop-strings': '',
    'start-reply-with': '',
    'reasoning-template': 'DeepSeek',
});
const PROFILES = Object.freeze([CC_A, CC_B, CC_HTML, CC_REGEX, TC_A]);
// Exclude entries the Edit popup does not render: a TC command, a legacy snapshot field and an unknown id.
const CC_LEGACY = ccProfile({ id: 'sb-e2e-cc-legacy', name: 'CC_LEGACY', exclude: ['instruct', 'system-prompt', 'sb-unknown'] });

/**
 * Loads the app with every write intercepted before navigation, the fixture profiles, two Regex presets and the
 * second user preset seeded.
 * @param {import('@playwright/test').Page} page
 * @param {{ autosave?: boolean, profiles?: object[] }} [options]
 * @returns {Promise<{ saves: object[] }>} Bodies of the preset saves, filled as they happen
 */
async function loadApp(page, { autosave = true, profiles = PROFILES } = {}) {
    const saves = [];
    const origin = new URL(test.info().project.use.baseURL).origin;
    const readOnlyEndpoints = new Set([
        '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
        '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/users/me', '/api/presets/defaults',
    ]);
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/presets/save') {
            const body = request.postDataJSON();
            saves.push(body);
            return route.fulfill({ json: { name: body?.name ?? '' } });
        }
        if (url.pathname === '/api/settings/save') return route.fulfill({ json: { version: Date.now() } });
        // No backend is ever contacted: every status check reports no connection.
        if (/^\/api\/backends\/[^/]+\/status/.test(url.pathname)) return route.fulfill({ json: { error: true } });
        if (readOnlyEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/')) return route.fallback();
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) && url.pathname.startsWith('/api/')) {
            return route.fulfill({ json: {} });
        }
        return route.fallback();
    });
    // The catch-all above is the write guard, so the writes are the real ones as far as `bootApp()` is concerned.
    await bootApp(page, {
        writes: 'real',
        settings: (settings, answer) => {
            answer.request_compression = { ...answer.request_compression, enabled: false };
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            settings.main_api = 'openai';
            settings.power_user.sb_preset_autosave = autosave;
            settings.extension_settings.connectionManager = { profiles: structuredClone(profiles), folders: [], selectedProfile: null };
            settings.extension_settings.regex_presets = structuredClone([REGEX_PRESET_A, REGEX_PRESET_B]);
            // Cloned from the bundled defaults, so the suite never depends on local preset files.
            answer.openai_settings.push(answer.openai_settings[answer.openai_setting_names.indexOf('Default')]);
            answer.openai_setting_names.push(SECOND_PRESET);
            answer.textgenerationwebui_presets.push(answer.textgenerationwebui_presets[answer.textgenerationwebui_preset_names.indexOf('Default')]);
            answer.textgenerationwebui_preset_names.push(SECOND_PRESET);
        },
    });
    return { saves };
}

/**
 * Opens a chat of a character, so that a Regex preset change has a chat to reload. The chat is a fixture that exists
 * only in the browser, so the spec does not depend on what the server saved. Call it after `loadApp`: the fixture
 * routes sit above the ones of `loadApp` and pass every other request on to them.
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await installFixtureChats(page);
    const [fixture] = await pickFixtureCharacters(page, 1);
    await page.evaluate(async ({ avatar, chat }) => {
        const { characters, selectCharacterById } = await import('/script.js');
        const id = characters.findIndex(character => character?.avatar === avatar);
        characters[id].chat = chat;
        await selectCharacterById(id, { switchMenu: false });
    }, fixture);
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).toBe(fixture.chat);
    await expect(page.locator('#chat .mes')).toHaveCount(1);
}

/**
 * Opens a left-shell tab and waits for its panel.
 * @param {import('@playwright/test').Page} page
 * @param {string} tab Tab id
 */
async function openPanel(page, tab) {
    await openPage(page, `left:${tab}`);
    const panel = page.locator(`[data-sb-panel="${tab}"]`);
    await expect(panel).toHaveAttribute('aria-hidden', 'false');
    return panel;
}

const openConnections = page => openPanel(page, 'connections');

/** @param {import('@playwright/test').Page} page @param {string} label */
async function selectProfileMenuAction(page, label) {
    await page.locator('.sb-connections-profile .ds-select-row__menu').click();
    await page.locator('.sb-action-menu-item', { hasText: label }).click();
}

/** @param {import('@playwright/test').Page} page */
const summaryOf = page => page.locator(`${TOAST_SELECTOR}.toast-info:has(.sb-profile-switch-summary)`);

/** @param {import('@playwright/test').Page} page @param {number} ms */
const sleep = (page, ms) => page.evaluate(ms => new Promise(resolve => setTimeout(resolve, ms)), ms);

/**
 * Starts listening for the profile load event of one profile name. Resolves once it fires.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Profile name, or `<None>`
 * @returns {Promise<void>}
 */
function waitForProfileLoaded(page, name) {
    return page.evaluate(name => new Promise(resolve => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        const listener = loadedName => {
            if (loadedName !== name) return;
            eventSource.removeListener(eventTypes.CONNECTION_PROFILE_LOADED, listener);
            resolve();
        };
        eventSource.on(eventTypes.CONNECTION_PROFILE_LOADED, listener);
    }), name);
}

/**
 * Selects a profile by its option label and waits until the switch has applied.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Option label
 * @param {{ picker?: string }} [options] Picker selector
 */
async function selectProfile(page, name, { picker = '#connection_profiles' } = {}) {
    const loaded = waitForProfileLoaded(page, name);
    await page.locator(picker).selectOption({ label: name });
    await loaded;
}

/**
 * Runs the `/profile` callback the way Quick Replies and scripts do.
 * @param {import('@playwright/test').Page} page
 * @param {object} args Named arguments
 * @param {string} name Profile name
 */
async function runProfileCommand(page, args, name) {
    await page.evaluate(async ({ args, name }) => {
        const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
        await SlashCommandParser.commands['profile'].callback(args, name);
    }, { args, name });
}

const summaryTitle = name => `Switched to “${name}”`;

/**
 * Waits for the one summary of a switch to a profile.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Profile that the title names
 * @param {number} [timeout] How long the summary may take to appear
 */
async function expectSummaryFor(page, name, timeout = SUMMARY_TIMEOUT_MS) {
    const summary = summaryOf(page);
    await expect(summary.locator('.toast-title', { hasText: name })).toHaveCount(1, { timeout });
    await expect(summary).toHaveCount(1);
    await expect(summary.locator('.toast-title')).toHaveText(summaryTitle(name));
}

/** Removes every toast at once, so the next assertion only sees what comes after. */
async function clearToasts(page) {
    await page.evaluate(() => window.toastr.remove());
    await expect(page.locator(TOAST_SELECTOR)).toHaveCount(0);
}

/**
 * Applies a profile and waits for its summary, then clears the toasts: the starting state of a case.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Profile name
 */
async function startFrom(page, name) {
    await selectProfile(page, name);
    await expectSummaryFor(page, name);
    await clearToasts(page);
}

/**
 * Starts recording every attribute and child list write under some elements, until `stopRecordingMutations`.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} selectors Elements to watch
 */
async function startRecordingMutations(page, selectors) {
    await page.evaluate(selectors => {
        window.sbMutationRecords = [];
        window.sbMutationObserver = new MutationObserver(list => window.sbMutationRecords.push(...list));
        for (const selector of selectors) {
            window.sbMutationObserver.observe(document.querySelector(selector), { attributes: true, childList: true, subtree: true });
        }
    }, selectors);
}

/**
 * Stops the recording `startRecordingMutations` started.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>} One line per mutation record: its type, the attribute name and the target
 */
function stopRecordingMutations(page) {
    return page.evaluate(() => {
        window.sbMutationRecords.push(...window.sbMutationObserver.takeRecords());
        window.sbMutationObserver.disconnect();
        return window.sbMutationRecords.map(record => `${record.type} ${record.attributeName ?? ''} ${record.target.id || record.target.className}`.trim());
    });
}

/**
 * Starts recording the title of every summary toast the page adds, each toast once (the shell can move the toast
 * container, which re-adds its toasts). Read the titles with `readSummaryTitles`.
 * @param {import('@playwright/test').Page} page
 */
async function recordSummaryTitles(page) {
    await page.evaluate(() => {
        const seen = new WeakSet();
        window.sbSummaryTitles = [];
        const collect = element => {
            const toasts = [element, ...element.querySelectorAll('.toast-info')].filter(toast => toast.matches('.toast-info'));
            for (const toast of toasts.filter(toast => !seen.has(toast) && toast.querySelector('.sb-profile-switch-summary'))) {
                seen.add(toast);
                window.sbSummaryTitles.push(toast.querySelector('.toast-title')?.textContent ?? '');
            }
        };
        new MutationObserver(list => list.forEach(record => record.addedNodes.forEach(node => node instanceof Element && collect(node))))
            .observe(document.body, { childList: true, subtree: true });
    });
}

/** @param {import('@playwright/test').Page} page @returns {Promise<string[]>} Titles recorded so far */
const readSummaryTitles = page => page.evaluate(() => window.sbSummaryTitles);

/**
 * Starts recording the text of every toast the page adds, each toast once. While a popup is open toastr keeps its
 * container inside the dialog, so a toast shown as a popup closes can leave with the dialog before a locator sees it.
 * Read the texts with `readToastTexts`.
 * @param {import('@playwright/test').Page} page
 */
async function recordToastTexts(page) {
    await page.evaluate(() => {
        const seen = new WeakSet();
        window.sbToastTexts = [];
        const collect = element => {
            const toasts = [element, ...element.querySelectorAll('.toast')].filter(toast => toast.matches('.toast') && !seen.has(toast));
            for (const toast of toasts) {
                seen.add(toast);
                window.sbToastTexts.push(toast.textContent ?? '');
            }
        };
        new MutationObserver(list => list.forEach(record => record.addedNodes.forEach(node => node instanceof Element && collect(node))))
            .observe(document.body, { childList: true, subtree: true });
    });
}

/** @param {import('@playwright/test').Page} page @returns {Promise<string[]>} Toast texts recorded so far */
const readToastTexts = page => page.evaluate(() => window.sbToastTexts);

/**
 * Holds every preset save for a while before it succeeds. Registered after `loadApp`, so it wins over its route.
 * @param {import('@playwright/test').Page} page
 * @param {number} ms How long each save is held
 */
async function delayPresetSaves(page, ms) {
    await page.route('**/api/presets/save', async route => {
        await new Promise(resolve => setTimeout(resolve, ms));
        await route.fulfill({ json: { name: route.request().postDataJSON()?.name ?? '' } });
    });
}

/**
 * Records the first `CHAT_CHANGED` dispatch and summary toast as `performance.now()` times.
 * Stop and read the times with `stopRecordingSwitchTimes`.
 * @param {import('@playwright/test').Page} page
 */
async function startRecordingSwitchTimes(page) {
    await page.evaluate(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        const times = { chatChanged: null, summary: null };
        const onChatChanged = () => {
            times.chatChanged ??= performance.now();
        };
        const isSummaryToast = node => node instanceof Element
            && [node, ...node.querySelectorAll('.toast')].some(toast => toast.matches('.toast') && toast.querySelector('.sb-profile-switch-summary'));
        const observer = new MutationObserver(list => {
            if (times.summary === null && list.some(record => [...record.addedNodes].some(isSummaryToast))) {
                times.summary = performance.now();
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        // Native listeners are awaited in order; a tail listener would timestamp their completion, not dispatch.
        eventSource.makeFirst(eventTypes.CHAT_CHANGED, onChatChanged);
        window.sbSwitchTimes = {
            times,
            stop: () => {
                eventSource.removeListener(eventTypes.CHAT_CHANGED, onChatChanged);
                observer.disconnect();
            },
        };
    });
}

/** @param {import('@playwright/test').Page} page @returns {Promise<number | null>} Time of the first CHAT_CHANGED so far */
const readChatChangedTime = page => page.evaluate(() => window.sbSwitchTimes.times.chatChanged);

/**
 * Stops the recording `startRecordingSwitchTimes` started.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ chatChanged: number | null, summary: number | null }>} The recorded times, null when nothing came
 */
function stopRecordingSwitchTimes(page) {
    return page.evaluate(() => {
        window.sbSwitchTimes.stop();
        return window.sbSwitchTimes.times;
    });
}

/**
 * Reads the label texts of the open View popup.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>} Labels, trimmed
 */
async function readViewLabels(page) {
    await selectProfileMenuAction(page, 'View Details');
    const scope = page.locator('dialog[open] .profile-summary-scope');
    await expect(scope).toBeVisible();
    await expect(page.locator('#connection_profile_details_content')).toBeHidden();
    return (await scope.locator('strong.profile-summary-label').allTextContents()).map(text => text.trim());
}

test('a picker switch shows one summary toast and saves no preset', async ({ page }) => {
    const { saves } = await loadApp(page);
    await openConnections(page);
    await selectProfile(page, 'CC_A');
    await expectSummaryFor(page, 'CC_A');
    await selectProfile(page, 'CC_B');
    await expectSummaryFor(page, 'CC_B');
    const summary = summaryOf(page);
    await expect(summary).toHaveCount(1);
    await expect(summary.locator('li')).toContainText(['Chat Completion Presets', 'Reasoning Effort']);
    await expect(summary.locator('li', { hasText: 'Chat Completion Presets' })).toHaveText(`Chat Completion Presets: Default → ${SECOND_PRESET}`);
    await expect(summary.locator('li', { hasText: 'Reasoning Effort' })).toHaveText('Reasoning Effort: High → Low');
    await page.clock.runFor(AUTOSAVE_DELAY_MS + 700);
    // eslint-disable-next-line playwright/no-wait-for-timeout -- A write that was not sent has no event to wait for.
    await page.waitForTimeout(WRITE_TAIL_MS);
    expect(saves).toHaveLength(0);
});

test('Reload shows the summary beside the reloaded toast', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await startFrom(page, 'CC_A');
    const presets = await openPanel(page, 'prompting');
    await presets.locator('#openai_reasoning_effort').selectOption('low');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort)).toBe('low');
    await openConnections(page);
    await selectProfileMenuAction(page, 'Reload');
    await expect(page.locator('.toast-success', { hasText: 'Connection profile reloaded' })).toBeVisible();
    await expectSummaryFor(page, 'CC_A');
    await expect(summaryOf(page).locator('li')).toHaveText(['Reasoning Effort: Low → High']);
});

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`Update offers Undo in its toast and Undo restores the saved profile at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        await startFrom(page, 'CC_A');
        const presets = await openPanel(page, 'prompting');
        await presets.locator('#openai_reasoning_effort').selectOption('low');
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort)).toBe('low');
        await openConnections(page);

        const readSaved = () => page.evaluate(id => structuredClone(window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(item => item.id === id)), CC_A.id);
        const before = await readSaved();
        expect(before['reasoning-effort']).toBe('high');
        await page.evaluate(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            window.sbProfileEvents = [];
            eventSource.on(eventTypes.CONNECTION_PROFILE_UPDATED, () => window.sbProfileEvents.push('updated'));
            eventSource.on(eventTypes.CONNECTION_PROFILE_LOADED, () => window.sbProfileEvents.push('loaded'));
        });

        await selectProfileMenuAction(page, 'Update');
        const toast = page.locator(TOAST_SELECTOR, { hasText: 'Connection profile updated' });
        const undo = toast.getByRole('button', { name: 'Undo' });
        await expect(undo).toBeVisible({ timeout: SUMMARY_TIMEOUT_MS });
        expect((await readSaved())['reasoning-effort']).toBe('low');
        expect(await readSaved()).not.toEqual(before);
        expect(await page.evaluate(() => window.sbProfileEvents)).toEqual(['updated', 'loaded']);

        await undo.click();
        await expect(toast).toHaveCount(0);
        expect(await readSaved()).toEqual(before);
        // Undo restores the saved record only: the live setting keeps the user's change and no profile is applied again.
        expect(await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort)).toBe('low');
        expect(await page.evaluate(() => window.sbProfileEvents)).toEqual(['updated', 'loaded', 'updated']);
        expect(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile)).toBe(CC_A.id);
    });
}

const UNSAVED_CHANGES = /Unsaved Changes/;
// The mark follows a trailing 500 ms debounce, so a clean reading has to outlast it to mean anything.
const MARK_SETTLE_MS = 1500;
const MARK_TIMEOUT_MS = 2500;
// A Reload applies the whole profile first, and a status check that fails offline can hold the apply for seconds.
const MARK_RELOAD_TIMEOUT_MS = 12000;
const CC_LONG = ccProfile({ id: 'sb-e2e-cc-long', name: 'A connection profile with a deliberately long selected name', 'reasoning-effort': 'high' });
// Only the keys upstream SillyTavern records for a Chat Completion profile: none of the fork's, no snapshot fields.
const CC_UPSTREAM = Object.freeze({
    id: 'sb-e2e-cc-upstream',
    name: 'CC_UPSTREAM',
    mode: 'cc',
    api: 'openai',
    preset: 'Default',
    model: 'gpt-4o',
    proxy: 'None',
    'stop-strings': '',
    'start-reply-with': '',
    'reasoning-template': 'DeepSeek',
    'prompt-post-processing': 'semi',
    'regex-preset': REGEX_PRESET_A.id,
    exclude: [],
    folderId: null,
    fav: false,
});

/** @param {import('@playwright/test').Page} page */
function profileRowLocators(page) {
    const trigger = page.locator('.sb-connections-profile .ds-profile-row .ds-select-row__trigger');
    return { trigger, mark: trigger.locator('.sb-connections-profile-dirty') };
}

/**
 * The text a trigger is described by, read from the ids in its `aria-describedby` the way a screen reader does: a hidden
 * element that the attribute points at is still read.
 * @param {import('@playwright/test').Locator} trigger
 * @returns {Promise<string>}
 */
const readDescribedByText = trigger => trigger.evaluate(button => (button.getAttribute('aria-describedby') ?? '')
    .split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim());

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`the unsaved-changes mark follows a live change, Update, Undo and Reload at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A Reload that applies a whole profile.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        await startFrom(page, 'CC_A');
        const { trigger, mark } = profileRowLocators(page);

        await sleep(page, MARK_SETTLE_MS);
        await expect(mark).toBeHidden();
        await expect(trigger).not.toHaveAccessibleDescription(UNSAVED_CHANGES);
        expect(await readDescribedByText(trigger)).not.toMatch(UNSAVED_CHANGES);
        // Hidden is not enough: the trigger's name stays the row label and the profile, whatever the dot does.
        await expect(trigger).toHaveAccessibleName('Profile CC_A');

        const presets = await openPanel(page, 'prompting');
        await presets.locator('#openai_reasoning_effort').selectOption('low');
        await openConnections(page);
        await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
        await expect(trigger).toHaveAccessibleDescription(UNSAVED_CHANGES);
        await expect(trigger).toHaveAccessibleName('Profile CC_A');
        // The dot has no role of its own: a role inside a button is flattened away, and a live region would say it twice.
        await expect(mark).toHaveAttribute('aria-hidden', 'true');
        await expect(mark).not.toHaveAttribute('role', /.+/);

        await selectProfileMenuAction(page, 'Update');
        const toast = page.locator(TOAST_SELECTOR, { hasText: 'Connection profile updated' });
        await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible({ timeout: SUMMARY_TIMEOUT_MS });
        await expect(mark).toBeHidden({ timeout: MARK_TIMEOUT_MS });
        await expect(trigger).not.toHaveAccessibleDescription(UNSAVED_CHANGES);
        expect(await readDescribedByText(trigger)).not.toMatch(UNSAVED_CHANGES);

        await toast.getByRole('button', { name: 'Undo' }).click();
        await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
        await expect(trigger).toHaveAccessibleDescription(UNSAVED_CHANGES);

        await selectProfileMenuAction(page, 'Reload');
        await expect(mark).toBeHidden({ timeout: MARK_RELOAD_TIMEOUT_MS });
        await expect(trigger).not.toHaveAccessibleDescription(UNSAVED_CHANGES);
        // The profile summary line stays among the descriptions through every state change.
        await expect(trigger).toHaveAttribute('aria-describedby', /sb-connection-profile-sets/);
        // Another full second: a read that lands late must not bring the mark back.
        await sleep(page, MARK_SETTLE_MS);
        await expect(mark).toBeHidden();
    });
}

test('the unsaved-changes mark passes axe while it shows, and its name truncates before it at 390px', async ({ page }) => {
    await page.setViewportSize(MOBILE_VIEWPORT);
    await loadApp(page, { profiles: [...PROFILES, CC_LONG] });
    await openConnections(page);
    await selectProfile(page, CC_LONG.name);
    await sleep(page, MARK_SETTLE_MS);
    const { trigger, mark } = profileRowLocators(page);
    await expect(mark).toBeHidden();

    const presets = await openPanel(page, 'prompting');
    await presets.locator('#openai_reasoning_effort').selectOption('low');
    await openConnections(page);
    await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });

    const boxes = await page.evaluate(() => {
        const trigger = document.querySelector('.sb-connections-profile .ds-profile-row .ds-select-row__trigger');
        const rect = element => {
            const { left, right, top, bottom } = element.getBoundingClientRect();
            return { left, right, top, bottom };
        };
        const value = trigger.querySelector('.ds-select-row__value');
        return {
            trigger: rect(trigger),
            value: rect(value),
            mark: rect(trigger.querySelector('.sb-connections-profile-dirty')),
            arrow: rect(trigger.querySelector('.ds-select-row__arrow')),
            menu: rect(document.querySelector('.sb-connections-profile .ds-select-row__menu')),
            truncated: value.scrollWidth > value.clientWidth,
            ellipsis: getComputedStyle(value).textOverflow,
            viewportWidth: window.innerWidth,
            pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        };
    });
    expect(boxes.truncated).toBe(true);
    expect(boxes.ellipsis).toBe('ellipsis');
    // The name ends before the mark, the mark ends before the chevron, and nothing leaves the trigger or the screen.
    expect(boxes.value.right).toBeLessThanOrEqual(boxes.mark.left + 1);
    expect(boxes.mark.right).toBeLessThanOrEqual(boxes.arrow.left + 1);
    expect(boxes.mark.left).toBeGreaterThanOrEqual(boxes.trigger.left);
    expect(boxes.arrow.right).toBeLessThanOrEqual(boxes.trigger.right + 1);
    expect(boxes.trigger.right).toBeLessThanOrEqual(boxes.menu.left + 1);
    expect(boxes.menu.right).toBeLessThanOrEqual(boxes.viewportWidth);
    expect(boxes.pageOverflow).toBe(false);
    // Same line: the mark is centred on the name's line, not pushed under it.
    expect(Math.abs((boxes.mark.top + boxes.mark.bottom) / 2 - (boxes.value.top + boxes.value.bottom) / 2)).toBeLessThanOrEqual(2);

    const results = await new AxeBuilder({ page }).include('.sb-connections-profile .ds-profile-row').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
    await expect(trigger).toHaveAccessibleDescription(UNSAVED_CHANGES);
});

/** Types into the chat composer the way a user does as far as the page can tell: a value and a bubbling `input` event. */
const typeInComposer = (page, text) => page.locator('#send_textarea').evaluate((textarea, value) => {
    textarea.value = value;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
}, text);

/** Counts the reads of the Update comparison, each of which logs one line. */
function countComparisonReads(page) {
    const counter = { reads: 0 };
    page.on('console', message => {
        if (message.text().includes('No name provided for /preset command')) counter.reads += 1;
    });
    return counter;
}

test('the mark does not read the live settings while another tab than Connections is shown', async ({ page }) => {
    const counter = countComparisonReads(page);
    await loadApp(page);
    await openConnections(page);
    await startFrom(page, 'CC_A');
    await sleep(page, MARK_SETTLE_MS);
    expect(counter.reads).toBeGreaterThan(0);
    const { mark } = profileRowLocators(page);
    await expect(mark).toBeHidden();

    const presets = await openPanel(page, 'prompting');
    await sleep(page, 700);
    counter.reads = 0;
    await presets.locator('#openai_reasoning_effort').selectOption('low');
    await typeInComposer(page, 'typing in the composer');
    await sleep(page, MARK_SETTLE_MS);
    expect(counter.reads).toBe(0);
});

test('the mark shows a change made away from Connections when the tab is shown again, and reads stop once it is left', async ({ page }) => {
    const counter = countComparisonReads(page);
    await loadApp(page);
    await openConnections(page);
    await startFrom(page, 'CC_A');
    await sleep(page, MARK_SETTLE_MS);
    const { trigger, mark } = profileRowLocators(page);
    await expect(mark).toBeHidden();
    const presets = await openPanel(page, 'prompting');
    await presets.locator('#openai_reasoning_effort').selectOption('low');

    counter.reads = 0;
    await openConnections(page);
    await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
    await expect(trigger).toHaveAccessibleDescription(UNSAVED_CHANGES);
    expect(counter.reads).toBeGreaterThan(0);

    await openPanel(page, 'prompting');
    await sleep(page, 700);
    counter.reads = 0;
    await typeInComposer(page, 'typing again');
    await sleep(page, MARK_SETTLE_MS);
    expect(counter.reads).toBe(0);
});

test('a profile in the upstream format shows no mark once it has settled', async ({ page }) => {
    await loadApp(page, { profiles: [...PROFILES, CC_UPSTREAM] });
    await openConnections(page);
    await selectProfile(page, CC_UPSTREAM.name);
    await sleep(page, MARK_SETTLE_MS);
    const { trigger, mark } = profileRowLocators(page);
    await expect(mark).toBeHidden();
    await expect(trigger).not.toHaveAccessibleDescription(UNSAVED_CHANGES);

    // A setting the profile does not record is one Update would only add, so it is not a change to what the profile applies.
    const presets = await openPanel(page, 'prompting');
    await presets.locator('#openai_reasoning_effort').selectOption('low');
    await openConnections(page);
    await sleep(page, MARK_SETTLE_MS);
    await expect(mark).toBeHidden();

    // A setting it does record shows the mark, so the quiet above is the rule at work and not a dead controller.
    await page.locator('#custom_prompt_post_processing').evaluate(select => {
        select.value = 'strict';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
});

const LEAVE_DIALOG = 'dialog.popup[open]:not([closing])';

/** @param {import('@playwright/test').Page} page */
const leaveDialogOf = page => page.locator(LEAVE_DIALOG, { hasText: 'You have unsaved changes' });

/**
 * Picks a profile in the Profile row's own picker, as a user does. The native select's `selectOption()` skips the row, and
 * so skips the guard.
 * @param {import('@playwright/test').Page} page
 * @param {string} name Option label
 */
async function pickProfileInRow(page, name) {
    await profileRowLocators(page).trigger.click();
    await page.locator('.sb-picker__list [role="option"]', { hasText: name }).click();
}

/**
 * Selects `CC_A`, then changes a setting it applies in the live settings, until the mark shows.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<() => Promise<object>>} Reads the saved record of `CC_A`
 */
async function startDirtyOnProfileA(page) {
    await openConnections(page);
    await startFrom(page, 'CC_A');
    return makeLiveChange(page, 'low', CC_A.id);
}

/**
 * Sets Reasoning Effort in the live settings from the Prompting tab, back on Connections the mark shows.
 * @param {import('@playwright/test').Page} page
 * @param {string} effort Value of the Reasoning Effort select
 * @param {string} id Profile id whose record the returned reader gives
 * @returns {Promise<() => Promise<object>>}
 */
async function makeLiveChange(page, effort, id) {
    const presets = await openPanel(page, 'prompting');
    await presets.locator('#openai_reasoning_effort').selectOption(effort);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort)).toBe(effort);
    await openConnections(page);
    await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
    return () => page.evaluate(id => structuredClone(window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(item => item.id === id)), id);
}

const selectedProfileId = page => page.evaluate(() => window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile);

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`a pick with unsaved changes asks first: Cancel and Escape stay, Discard switches at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // Two switches and a mark that settles each time.
        await page.setViewportSize(viewport);
        await loadApp(page);
        const readSaved = await startDirtyOnProfileA(page);
        const before = await readSaved();
        const { trigger, mark } = profileRowLocators(page);
        const dialog = leaveDialogOf(page);

        await pickProfileInRow(page, 'CC_B');
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('p')).toHaveText('You have unsaved changes');
        // The theme orders the buttons on screen; the markup order is not the point here.
        await expect(dialog.getByRole('button')).toHaveCount(3);
        for (const name of ['Cancel', 'Discard', 'Save']) await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
        await expect(dialog.locator('.sb-editor-discard')).toHaveText('Discard');
        // Save is the default response: it holds the first focus, and Escape still answers Cancel (below).
        await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeFocused();

        // Cancel: nothing changes, and the focus goes back to the control the user came from.
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);
        await expect(trigger).toHaveText(/CC_A/);
        await expect(mark).toBeVisible();
        expect(await readSaved()).toEqual(before);
        await expect(trigger).toBeFocused();

        // Escape is the same answer.
        await pickProfileInRow(page, 'CC_B');
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);
        await expect(mark).toBeVisible();
        expect(await readSaved()).toEqual(before);
        await expect(trigger).toBeFocused();
        expect(await selectedProfileId(page)).toBe(CC_A.id);

        // Discard: the switch goes on and the saved record of the old profile stays as it was.
        const loaded = waitForProfileLoaded(page, 'CC_B');
        await pickProfileInRow(page, 'CC_B');
        await expect(dialog).toBeVisible();
        await dialog.locator('.sb-editor-discard').click();
        await loaded;
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_B.id);
        await expect(trigger).toHaveText(/CC_B/);
        expect(await readSaved()).toEqual(before);
        expect(await selectedProfileId(page)).toBe(CC_B.id);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect(trigger).toBeFocused();
    });

    test(`Return on the dialog's default Save updates the profile with its Undo toast, then switches at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // An Update and a switch.
        await page.setViewportSize(viewport);
        await loadApp(page);
        const readSaved = await startDirtyOnProfileA(page);
        const before = await readSaved();
        expect(before['reasoning-effort']).toBe('high');
        await recordToastTexts(page);
        await page.evaluate(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            window.sbProfileEvents = [];
            eventSource.on(eventTypes.CONNECTION_PROFILE_UPDATED, () => window.sbProfileEvents.push('updated'));
            eventSource.on(eventTypes.CONNECTION_PROFILE_LOADED, name => window.sbProfileEvents.push(`loaded ${name}`));
        });
        const dialog = leaveDialogOf(page);

        const loaded = waitForProfileLoaded(page, 'CC_B');
        await pickProfileInRow(page, 'CC_B');
        await expect(dialog).toBeVisible();
        // Return activates the default response, Save.
        await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
        await page.keyboard.press('Enter');
        await loaded;

        // The Update ran first and completely, so its events and its toast come before the switch.
        expect(await page.evaluate(() => window.sbProfileEvents)).toEqual(['updated', 'loaded CC_A', 'loaded CC_B']);
        const saved = await readSaved();
        expect(saved['reasoning-effort']).toBe('low');
        expect(await readToastTexts(page)).toEqual(expect.arrayContaining([expect.stringMatching(/Connection profile updated\s*Undo/)]));
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_B.id);
        expect(await selectedProfileId(page)).toBe(CC_B.id);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        // B was applied over the live settings and its own record is untouched.
        const readB = () => page.evaluate(id => window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(item => item.id === id)['reasoning-effort'], CC_B.id);
        expect(await readB()).toBe('low');
        await expect(profileRowLocators(page).trigger).toBeFocused();
    });

    test(`a pick that has nothing to lose asks nothing: clean, <None> and /profile at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // Four switches, three of them behind a mark that settles.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        const dialogs = page.locator('dialog.popup[open]');
        const { trigger, mark } = profileRowLocators(page);

        // A clean profile: the mark is hidden for a full settle, and the pick goes straight through.
        await startFrom(page, 'CC_A');
        await sleep(page, MARK_SETTLE_MS);
        await expect(mark).toBeHidden();
        let loaded = waitForProfileLoaded(page, 'CC_B');
        await pickProfileInRow(page, 'CC_B');
        await loaded;
        await expect(dialogs).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_B.id);
        await expect(trigger).toHaveText(/CC_B/);

        // A profile with unsaved changes (the mark shows): picking the same profile is a no-op and keeps unsaved edits.
        await sleep(page, MARK_SETTLE_MS);
        await makeLiveChange(page, 'high', CC_B.id);
        await pickProfileInRow(page, 'CC_B');
        await sleep(page, 400);
        await expect(dialogs).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_B.id);
        expect(await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort)).toBe('high');

        // Picking <None> asks nothing and keeps the live settings.
        loaded = waitForProfileLoaded(page, '<None>');
        await pickProfileInRow(page, 'None');
        await loaded;
        await expect(dialogs).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue('');
        expect(await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort)).toBe('high');

        // /profile from a script never asks, with the mark showing.
        await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_A');
        await expect.poll(() => selectedProfileId(page)).toBe(CC_A.id);
        await sleep(page, MARK_SETTLE_MS);
        await makeLiveChange(page, 'low', CC_A.id);
        await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_B');
        await expect.poll(() => selectedProfileId(page)).toBe(CC_B.id);
        await expect(dialogs).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_B.id);
    });
}

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`the Profile row reads None in the placeholder colour while no profile is selected at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        const { trigger } = profileRowLocators(page);
        const value = trigger.locator('.ds-select-row__value');
        const colourOf = locator => locator.evaluate(element => getComputedStyle(element).color);
        const placeholderColour = await page.evaluate(() => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--sb-input-placeholder)';
            document.body.append(probe);
            const colour = getComputedStyle(probe).color;
            probe.remove();
            return colour;
        });

        await expect(page.locator('#connection_profiles')).toHaveValue('');
        await expect(value).toHaveText('None');
        await expect(value).toHaveClass(/is-placeholder/);
        expect(await colourOf(value)).toBe(placeholderColour);
        await expect(trigger).toHaveAccessibleName('Profile None');
        // Only the row reads None: the native option keeps upstream's text and value.
        await expect(page.locator('#connection_profiles option[value=""]')).toHaveText('<None>');

        await trigger.click();
        const noneOption = page.locator('.sb-picker__list [role="option"]', { hasText: 'None' });
        await expect(noneOption).toHaveText('None');
        await page.locator('.sb-picker__search').fill('non');
        await expect(noneOption).toBeVisible();
        await page.keyboard.press('Escape');

        await selectProfile(page, 'CC_A');
        await expect(value).toHaveText('CC_A');
        await expect(value).not.toHaveClass(/is-placeholder/);
        expect(await colourOf(value)).not.toBe(placeholderColour);

        await selectProfile(page, '<None>');
        await expect(value).toHaveText('None');
        await expect(value).toHaveClass(/is-placeholder/);
    });
}

const mainApiOf = page => page.evaluate(() => window.SillyTavern.getContext().mainApi);

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`a backend picked by hand keeps the profile and shows the mark, and a pick from there asks nothing at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A Text Completion apply waits for a connection that never comes.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        await startFrom(page, 'CC_A');
        await sleep(page, MARK_SETTLE_MS);
        const { trigger, mark } = profileRowLocators(page);
        const dialogs = page.locator('dialog.popup[open]');
        const profileSelect = page.locator('#connection_profiles');
        await expect(mark).toBeHidden();

        // Text Completions by hand: the profile stays, and the mark shows because the mode differs.
        await page.locator('.ds-toggle-row input[value="text"]').check();
        await expect.poll(() => mainApiOf(page)).toBe('textgenerationwebui');
        await expect(profileSelect).toHaveValue(CC_A.id);
        await expect(trigger).toHaveText(/CC_A/);
        await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
        await expect(trigger).toHaveAccessibleDescription(UNSAVED_CHANGES);
        await expect(summaryOf(page)).toHaveCount(0);

        // Chat Completions again: the live settings match the profile, so the mark goes once the read has settled.
        await page.locator('.ds-toggle-row input[value="chat"]').check();
        await expect.poll(() => mainApiOf(page)).toBe('openai');
        await expect(profileSelect).toHaveValue(CC_A.id);
        await expect(mark).toBeHidden({ timeout: MARK_RELOAD_TIMEOUT_MS });

        // Text Completions again, then another profile: nothing is asked, because Save would run Update in the wrong mode.
        await page.locator('.ds-toggle-row input[value="text"]').check();
        await expect(mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
        const record = () => page.evaluate(id => structuredClone(window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(item => item.id === id)), CC_A.id);
        const before = await record();
        const loaded = waitForProfileLoaded(page, 'TC_A');
        await pickProfileInRow(page, 'TC_A');
        await loaded;
        await expect(dialogs).toHaveCount(0);
        await expect(profileSelect).toHaveValue(TC_A.id);
        await expect(trigger).toHaveText(/TC_A/);
        expect(await page.evaluate(id => window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(item => item.id === id), CC_A.id)).toEqual(before);
    });
}

const SAVE_LATER = 'Switch Backend Type back to Chat Completions to save them';
// A Chat Completion profile that records its model, which depends on the live API.
const CC_MODEL = ccProfile({ id: 'sb-e2e-cc-model', name: 'CC_MODEL', model: 'gpt-4o' });

/**
 * Changes Start Reply With in the live settings the way typing in the field does. It is a setting that every backend
 * reads from the same place, so it does not depend on the live API.
 * @param {import('@playwright/test').Page} page
 * @param {string} text New value
 */
async function typeStartReplyWith(page, text) {
    await page.evaluate(text => {
        const field = document.querySelector('#start_reply_with');
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }, text);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.user_prompt_bias)).toBe(text);
}

/**
 * Changes the Chat Completion model in the live settings, a setting that depends on the live API.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>} The model that was set
 */
async function changeLiveModel(page) {
    const model = await page.evaluate(() => {
        const select = document.querySelector('#model_openai_select');
        const other = [...select.options].find(option => option.value !== select.value);
        select.value = other.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return other.value;
    });
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.openai_model)).toBe(model);
    return model;
}

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`edits on a profile's own Backend Type, then a hand switch and a pick: Cancel and Escape stay, Discard switches at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // Reasoning Effort edit, a hand switch and three picks, one of them an apply that waits for a connection.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        await startFrom(page, 'CC_A');
        await sleep(page, MARK_SETTLE_MS);
        const readSaved = await makeLiveChange(page, 'low', CC_A.id);
        const before = await readSaved();
        const { trigger } = profileRowLocators(page);
        const dialog = leaveDialogOf(page);

        // Text Completions by hand: the profile stays selected.
        await page.locator('.ds-toggle-row input[value="text"]').check();
        await expect.poll(() => mainApiOf(page)).toBe('textgenerationwebui');
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);

        await pickProfileInRow(page, 'TC_A');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('heading', { name: 'You have unsaved changes' })).toBeVisible();
        await expect(dialog.locator('.sb-editor-leave-detail')).toHaveText(SAVE_LATER);
        await expect(dialog.locator('[data-sb-copy-placeholder]')).toHaveCount(0);
        // Cancel and Discard only: Save would run Update on the other Backend Type.
        await expect(dialog.getByRole('button')).toHaveCount(2);
        for (const name of ['Cancel', 'Discard']) await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
        await expect(dialog.locator('.sb-editor-discard')).toHaveText('Discard');
        // A destructive choice has no default response: Cancel holds the first focus.
        await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();

        // Escape stays on the profile, with its record and the live settings as they were.
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);
        await expect(trigger).toHaveText(/CC_A/);
        expect(await readSaved()).toEqual(before);
        expect(await mainApiOf(page)).toBe('textgenerationwebui');
        await expect(trigger).toBeFocused();

        // Return answers Cancel too, because Cancel has the focus.
        await pickProfileInRow(page, 'TC_A');
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);
        expect(await readSaved()).toEqual(before);

        // Discard switches, and the saved record of the old profile stays as it was.
        const loaded = waitForProfileLoaded(page, 'TC_A');
        await pickProfileInRow(page, 'TC_A');
        await expect(dialog).toBeVisible();
        await dialog.locator('.sb-editor-discard').click();
        await loaded;
        await expect(page.locator('#connection_profiles')).toHaveValue(TC_A.id);
        await expect(trigger).toHaveText(/TC_A/);
        expect(await readSaved()).toEqual(before);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    });

    test(`an edit of a setting that depends on the live API is carried through the hand switch at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A hand switch and a pick that waits for a connection.
        await page.setViewportSize(viewport);
        await loadApp(page, { profiles: [...PROFILES, CC_MODEL] });
        await openConnections(page);
        await startFrom(page, 'CC_MODEL');
        await sleep(page, MARK_SETTLE_MS);
        await changeLiveModel(page);
        await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_TIMEOUT_MS });
        const dialog = leaveDialogOf(page);

        // The Chat Completion model is not read while Text Completions is live, so only the capture before the hand switch knows it.
        await page.locator('.ds-toggle-row input[value="text"]').check();
        await expect.poll(() => mainApiOf(page)).toBe('textgenerationwebui');
        await pickProfileInRow(page, 'TC_A');
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('.sb-editor-leave-detail')).toHaveText(SAVE_LATER);
        await expect(dialog.getByRole('button')).toHaveCount(2);

        // Back on Chat Completions the edit is live again, so the full dialog with Save is the question, and the carried edit is gone.
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await page.locator('.ds-toggle-row input[value="chat"]').check();
        await expect.poll(() => mainApiOf(page)).toBe('openai');
        await pickProfileInRow(page, 'CC_B');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
        await expect(dialog.locator('.sb-editor-leave-detail')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
    });

    test(`an edit made in a setting that does not depend on the API, after the hand switch, asks at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A hand switch and a pick.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        await startFrom(page, 'CC_A');
        await sleep(page, MARK_SETTLE_MS);
        const dialog = leaveDialogOf(page);

        // Text Completions by hand, then an edit in a setting that every backend reads from the same place.
        await page.locator('.ds-toggle-row input[value="text"]').check();
        await expect.poll(() => mainApiOf(page)).toBe('textgenerationwebui');
        await typeStartReplyWith(page, 'Sure');
        await pickProfileInRow(page, 'TC_A');
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('.sb-editor-leave-detail')).toHaveText(SAVE_LATER);
        await expect(dialog.getByRole('button')).toHaveCount(2);
        await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);

        // The edit is undone by hand: nothing is left to lose, and the pick goes through.
        await typeStartReplyWith(page, '');
        const loaded = waitForProfileLoaded(page, 'TC_A');
        await pickProfileInRow(page, 'TC_A');
        await loaded;
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect(page.locator('#connection_profiles')).toHaveValue(TC_A.id);
    });
}

test('/profile is silent and quiet=false reports', async ({ page }) => {
    test.slow(); // Two switches and a 4 s silent window.
    await loadApp(page);
    await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_B');
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile)).toBe(CC_B.id);
    await page.clock.runFor(SILENT_WAIT_MS);
    await expect(summaryOf(page)).toHaveCount(0);

    await runProfileCommand(page, { await: 'true', quiet: 'false', timeout: '0' }, 'CC_A');
    await expectSummaryFor(page, 'CC_A');
    await expect(summaryOf(page).locator('li')).toContainText(['Reasoning Effort: Low → High', 'Verbosity: High → Low']);
});

test('<None>, the backend pill and a no-op switch show nothing', async ({ page }) => {
    test.slow(); // Four switches and two 4 s silent windows.
    await loadApp(page);
    await openConnections(page);
    await startFrom(page, 'CC_A');

    await selectProfile(page, '<None>');
    await selectProfile(page, 'CC_A');
    await selectProfile(page, 'CC_A');
    await sleep(page, SILENT_WAIT_MS);
    await expect(summaryOf(page)).toHaveCount(0);

    // A backend chosen by hand keeps the profile and changes the backend; that is not a profile switch.
    await page.locator('.ds-toggle-row input[value="text"]').check();
    await expect(page.locator('#connection_profiles')).toHaveValue(CC_A.id);
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().mainApi)).toBe('textgenerationwebui');
    await sleep(page, SILENT_WAIT_MS);
    await expect(summaryOf(page)).toHaveCount(0);
});

test('the card line sits in the card, hides with no profile and fits at 390px', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    const line = page.locator('.ds-profile-row #sb-connection-profile-sets');
    await expect(line).toHaveCount(1);
    await expect(page.locator('#connection_profiles')).toHaveValue('');
    await expect(line).toBeHidden();

    await selectProfile(page, 'CC_A');
    await expect(line).toBeVisible();
    await expect(line).toContainText('Reasoning Effort');
    await expect(line.locator('span')).toHaveAttribute('data-sb-profile-copy', 'true');

    await selectProfile(page, '<None>');
    await expect(line).toBeHidden();
    await expect(line).toBeEmpty();

    await selectProfile(page, 'CC_A');
    await page.setViewportSize(MOBILE_VIEWPORT);
    await openConnections(page);
    await expect(line).toBeVisible();
    expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('the Connections tab writes nothing while idle', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await selectProfile(page, 'CC_A');
    await expectSummaryFor(page, 'CC_A');
    await expect(page.locator('.sb-connections-profile')).toHaveCount(1);
    await startRecordingMutations(page, ['.sb-connections-profile']);
    await page.clock.runFor(3000);
    expect(await stopRecordingMutations(page)).toEqual([]);
});

test('View opens a dialog with unique labels and no TC rows on a CC profile', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await selectProfile(page, 'CC_A');
    const labels = await readViewLabels(page);
    expect(labels).toContain('Reasoning Effort');
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).not.toContain('Instruct Template');
    expect(labels).not.toContain('Context Template');
    expect(labels).not.toContain('System Prompt');
});

test('a regex-preset profile reports after the chat reload', async ({ page }) => {
    await loadApp(page);
    await openChat(page);
    await openConnections(page);
    // CC_REGEX switches from SB Regex A to SB Regex B, whose script lists already match the live scripts.
    // The reload renders messages before dispatching CHAT_CHANGED; the summary must follow that dispatch.
    await delayPresetSaves(page, REGEX_SAVE_DELAY_MS);
    await startRecordingSwitchTimes(page);
    await selectProfile(page, 'CC_REGEX');
    const summary = summaryOf(page);
    await expect(summary).toHaveCount(1, { timeout: 9000 });
    await expect(summary.locator('.toast-title')).toHaveText(summaryTitle('CC_REGEX'));
    await expect(summary.locator('li')).toContainText(['Regex Presets: SB Regex A → SB Regex B']);
    await expect.poll(() => readChatChangedTime(page)).toEqual(expect.any(Number));
    const times = await stopRecordingSwitchTimes(page);
    expect(times.summary).toBeGreaterThan(times.chatChanged);
});

test('a regex-preset profile with no chat open reports and reloads nothing', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    expect(await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).toBeUndefined();
    const welcome = page.locator('#chat > .welcomePanel');
    await expect(welcome).toHaveCount(1);
    await delayPresetSaves(page, REGEX_SAVE_DELAY_MS);
    await startRecordingSwitchTimes(page);
    await selectProfile(page, 'CC_REGEX');
    const summary = summaryOf(page);
    await expect(summary).toHaveCount(1, { timeout: 9000 });
    await expect(summary.locator('.toast-title')).toHaveText(summaryTitle('CC_REGEX'));
    await expect(summary.locator('li')).toContainText(['Regex Presets: SB Regex A → SB Regex B']);
    // Without the guard in the Regex preset apply, the reload of the neutral chat dispatches CHAT_CHANGED before the report.
    const times = await stopRecordingSwitchTimes(page);
    expect(times.chatChanged).toBeNull();
    await expect(welcome).toHaveCount(1);
});

test('content reloaded shows with autosave on and off', async ({ page }) => {
    test.slow(); // Two app loads.
    // Each load starts from empty browser storage, as a fresh test would: on a second load Quick Image Gen
    // finds the first load's browser-only settings and asks whether to import them.
    await page.addInitScript(() => window.localStorage.clear());
    for (const autosave of [true, false]) {
        await test.step(`autosave ${autosave}`, async () => {
            await page.unrouteAll({ behavior: 'ignoreErrors' });
            await loadApp(page, { autosave });
            await openConnections(page);
            await startFrom(page, 'CC_A');
            const presets = await openPanel(page, 'prompting');
            const prefix = presets.locator('#reasoning_prefix');
            await prefix.scrollIntoViewIfNeeded();
            await prefix.click();
            await page.keyboard.press('End');
            await page.keyboard.type(' edited');
            await expect.poll(() => page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.reasoning.prefix)).toMatch(/ edited$/);
            await runProfileCommand(page, { await: 'true', quiet: 'false', timeout: '0' }, 'CC_A');
            await expectSummaryFor(page, 'CC_A');
            const line = summaryOf(page).locator('li', { hasText: 'Reasoning Template' });
            await expect(line).toHaveCount(1);
            await expect(line.locator('[data-sb-profile-copy]')).toHaveText('(content reloaded)');
            await expect(prefix).not.toHaveValue(/ edited$/);
        });
    }
});

test('rapid A then B shows one toast for B', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await recordSummaryTitles(page);
    const loaded = waitForProfileLoaded(page, 'CC_B');
    const picker = page.locator('#connection_profiles');
    await picker.selectOption({ label: 'CC_A' });
    await picker.selectOption({ label: 'CC_B' });
    await loaded;
    await expectSummaryFor(page, 'CC_B');
    // B carries A's BEFORE forward (spec 4.3), so the lines run from the fresh-load values, not from CC_A's.
    const summary = summaryOf(page);
    await expect(summary.locator('li', { hasText: 'Reasoning Effort' })).toHaveText('Reasoning Effort: None → Low');
    await expect(summary.locator('li', { hasText: 'Verbosity' })).toHaveText('Verbosity: Auto → High');
    await page.clock.runFor(SILENT_WAIT_MS);
    await expect(summary).toHaveCount(1);
    await expect(summary.locator('.toast-title')).toHaveText(summaryTitle('CC_B'));
    expect(await readSummaryTitles(page)).toEqual([summaryTitle('CC_B')]);
});

test('a CC switch with a dirty editor draft does not throw', async ({ page }) => {
    test.slow(); // The guard holds the preset step for up to 10 s.
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await loadApp(page);
    const editor = await openPanel(page, 'editor');
    const firstPrompt = editor.locator('.sb-prompt-order .sb-prompt-row').first();
    await expect(firstPrompt).toHaveAttribute('data-prompt-id', 'main');
    await firstPrompt.locator('.sb-prompt-row-name').click();
    const content = editor.locator('.sb-prompt-textarea');
    await content.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' draft');
    await expect(editor.locator('.sb-prompt-dirty')).toBeVisible();

    // CC_B changes the Chat Completion preset, so #870's prompt-editor guard asks about the draft during the switch
    // (spec Section 8: it can hold the preset step for up to 10 s, cancel it, or replay it). Cancel keeps the draft and
    // cancels the preset step; the switch still finishes and reports. The picker is used from the Editor tab, because
    // leaving that tab with a draft asks as well.
    const guards = [];
    await page.addLocatorHandler(page.locator('dialog.popup[open]', { hasText: 'You have unsaved changes' }), async dialog => {
        guards.push(await dialog.locator('.popup-button-cancel').textContent());
        await dialog.locator('.popup-button-cancel').click();
    });
    const loaded = waitForProfileLoaded(page, 'CC_B');
    // eslint-disable-next-line playwright/no-force-option -- the picker sits on the hidden Connections tab (see above).
    await page.locator('#connection_profiles').selectOption({ label: 'CC_B' }, { force: true });
    await expectSummaryFor(page, 'CC_B', GUARDED_SUMMARY_TIMEOUT_MS);
    await loaded;
    expect(guards).toEqual(['Cancel']);
    await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    await expect(editor.locator('.sb-prompt-dirty')).toBeVisible();
    await expect(summaryOf(page).locator('li')).toContainText(['Reasoning Effort: None → Low']);
    expect(errors).toEqual([]);
});

test('names render literally in the toast', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await selectProfile(page, '<b>x</b>');
    const summary = summaryOf(page);
    await expect(summary).toHaveCount(1, { timeout: SUMMARY_TIMEOUT_MS });
    await expect(summary.locator('.toast-title')).toHaveText(summaryTitle('<b>x</b>'));
    await expect(summary.locator('b')).toHaveCount(0);
    await expect(summary.locator('li', { hasText: 'Start Reply With' })).toHaveText('Start Reply With: <Empty> → <u>y</u>');
    await expect(summary.locator('li u')).toHaveCount(0);
});

test('a TC profile with instruct on shows one Instruct Template row and no snapshot duplicate', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await selectProfile(page, 'TC_A');
    const labels = await readViewLabels(page);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.filter(label => label === 'Instruct Template')).toHaveLength(1);
    expect(labels).not.toContain('System Prompt');
});

test('a Text Completions to Chat Completions switch reports the Chat Completions lines', async ({ page }) => {
    test.slow(); // Two switches across backends, each waiting for its summary.
    await loadApp(page);
    await openConnections(page);
    await startFrom(page, 'TC_A');
    await selectProfile(page, 'CC_A');
    await expectSummaryFor(page, 'CC_A');
    const summary = summaryOf(page);
    await expect(summary.locator('li', { hasText: 'Reasoning Effort' })).toHaveText('Reasoning Effort: None → High');
    await expect(summary.locator('li', { hasText: 'Verbosity' })).toHaveText('Verbosity: Auto → Low');
});

test('legacy exclude entries survive View and Edit', async ({ page }) => {
    await loadApp(page, { profiles: [...PROFILES, CC_LEGACY] });
    await openConnections(page);
    await selectProfile(page, 'CC_LEGACY');

    await selectProfileMenuAction(page, 'View Details');
    const view = page.locator('dialog[open]', { has: page.locator('.profile-summary-scope') });
    await expect(view.locator('[data-sb-editor-field="omitted-settings"] .ds-row-property__value')).toHaveText('Instruct Template, System Prompt, sb-unknown');
    await acceptPopup(view);
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    await selectProfileMenuAction(page, 'Edit…');
    const edit = page.locator('dialog[open]', { has: page.locator('input[name="exclude"]') });
    await expect(edit).toBeVisible();
    await recordToastTexts(page);
    // The handler shows "Included settings list updated" before it saves and announces the update.
    await page.evaluate(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        window.sbProfileUpdated = new Promise(resolve => eventSource.once(eventTypes.CONNECTION_PROFILE_UPDATED, resolve));
    });
    await edit.locator('.popup-button-ok', { hasText: /^Save$/ }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await page.evaluate(() => window.sbProfileUpdated);
    expect((await readToastTexts(page)).filter(text => text.includes('Included settings list updated'))).toEqual([]);
    const exclude = await page.evaluate(id => window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(item => item.id === id).exclude, CC_LEGACY.id);
    expect(exclude).toEqual(CC_LEGACY.exclude);
});

test('a same-override-set switch writes nothing to the card line', async ({ page }) => {
    await loadApp(page);
    await openConnections(page);
    await selectProfile(page, 'CC_A');
    await expectSummaryFor(page, 'CC_A');
    await expect(page.locator('#sb-connection-profile-sets')).toBeVisible();
    // CC_B applies the same override ids as CC_A, so neither the card line nor the hidden details need a write. The
    // whole card is not watched: upstream's toggleProfileSpecificButtons rewrites aria-disabled on its buttons.
    await startRecordingMutations(page, ['#sb-connection-profile-sets', '#connection_profile_details_content']);
    await selectProfile(page, 'CC_B');
    await expectSummaryFor(page, 'CC_B');
    expect(await stopRecordingMutations(page)).toEqual([]);
});

test('a same-id regex reapply with a slow save still reports the scoped change', async ({ page }) => {
    test.slow(); // The Regex apply holds on a 1.8 s preset save.
    await loadApp(page);
    await openConnections(page);
    // SB Regex B, which CC_REGEX applies, is already selected and shown, and it enables a scoped script that is disabled
    // on the bundled character: the switch reapplies the same preset id and only the scoped script changes.
    await page.evaluate(async ({ presetId, script }) => {
        const { characters, setCharacterId } = await import('/script.js');
        const { extension_settings } = await import('/scripts/extensions.js');
        setCharacterId(0);
        characters[0].data.extensions.regex_scripts = [{ ...script }];
        extension_settings.regex_presets.find(preset => preset.id === presetId).scoped = [{ id: script.id }];
        extension_settings.regex_presets.forEach(preset => {
            preset.isSelected = preset.id === presetId;
        });
        document.getElementById('regex_presets').value = presetId;
    }, { presetId: REGEX_PRESET_B.id, script: SCOPED_REGEX_SCRIPT });
    // The Regex apply saves the completion preset's scripts before the scoped ones, so the scoped script stays disabled
    // until this save returns.
    await delayPresetSaves(page, REGEX_SAVE_DELAY_MS);
    await selectProfile(page, 'CC_REGEX');
    const summary = summaryOf(page).filter({ has: page.locator('.toast-title', { hasText: 'CC_REGEX' }) });
    await expect(summary.locator('li', { hasText: 'Regex Presets' })).toHaveText('Regex Presets (content reloaded)', { timeout: SUMMARY_TIMEOUT_MS });
    const scopedDisabled = await page.evaluate(async () => (await import('/script.js')).characters[0].data.extensions.regex_scripts[0].disabled);
    expect(scopedDisabled).toBe(false);
});

test('a same-id regex reapply with a slow save reports an order-only scoped change', async ({ page }) => {
    test.slow();
    const orderedProfile = profile({ id: 'sb-e2e-regex-order', name: 'Regex order', mode: 'cc', 'regex-preset': REGEX_PRESET_B.id });
    const scripts = ['a', 'b'].map(id => ({ ...SCOPED_REGEX_SCRIPT, id: `sb-e2e-order-${id}`, disabled: false }));
    await loadApp(page, { autosave: false, profiles: [...PROFILES, orderedProfile] });
    await page.evaluate(async ({ presetId, scripts }) => {
        const { characters, setCharacterId } = await import('/script.js');
        const { extension_settings } = await import('/scripts/extensions.js');
        setCharacterId(0);
        characters[0].data.extensions.regex_scripts = [...scripts].reverse();
        extension_settings.regex_presets.find(preset => preset.id === presetId).scoped = scripts.map(script => ({ id: script.id }));
        extension_settings.regex_presets.forEach(preset => {
            preset.isSelected = preset.id === presetId;
        });
        document.getElementById('regex_presets').value = presetId;
    }, { presetId: REGEX_PRESET_B.id, scripts });
    // The earlier completion-preset save delays the scoped reorder beyond the report's quiet window.
    await delayPresetSaves(page, REGEX_SAVE_DELAY_MS);
    await runProfileCommand(page, { await: 'true', quiet: 'false', timeout: '0' }, orderedProfile.name);
    await expectSummaryFor(page, orderedProfile.name);
    await expect(summaryOf(page).locator('li')).toHaveText(['Regex Presets (content reloaded)']);
    const applied = await page.evaluate(async () => (await import('/script.js')).characters[0].data.extensions.regex_scripts.map(script => ({ id: script.id, disabled: script.disabled })));
    expect(applied).toEqual(scripts.map(script => ({ id: script.id, disabled: false })));
});

// Unsaved values kept across a Reload (Undo) and across a script's `/profile` round trip (Restore).
const RESTORE_BODY = 'A script switched to another connection profile';
// Longer than the quiet time of the Restore notification (5 s) plus the apply and the events that restart it.
const RESTORE_NOTICE_TIMEOUT_MS = 20000;
const liveEffort = page => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.reasoning_effort);
const restoreNotice = page => page.locator(TOAST_SELECTOR, { hasText: RESTORE_BODY });

/**
 * Counts every time the Restore notification is made, so that a notification that came and went is seen as well.
 * @param {import('@playwright/test').Page} page
 */
async function countRestoreNotices(page) {
    await page.evaluate(body => {
        window.sbRestoreShown = 0;
        const info = window.toastr.info.bind(window.toastr);
        window.toastr.info = (message, ...rest) => {
            if (String(message?.textContent ?? message).includes(body)) window.sbRestoreShown += 1;
            return info(message, ...rest);
        };
    }, RESTORE_BODY);
}
const restoreNoticeCount = page => page.evaluate(() => window.sbRestoreShown);

for (const viewport of [{ width: 1440, height: 900 }, MOBILE_VIEWPORT]) {
    test(`Reload with unsaved changes offers Undo, which brings the value and the mark back at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A Reload that applies a whole profile, and an Undo that applies it again.
        await page.setViewportSize(viewport);
        await loadApp(page);
        const readSaved = await startDirtyOnProfileA(page);
        const before = await readSaved();
        const { mark } = profileRowLocators(page);

        await selectProfileMenuAction(page, 'Reload');
        const toast = page.locator(TOAST_SELECTOR, { hasText: 'Connection profile reloaded' });
        const undo = toast.getByRole('button', { name: 'Undo' });
        await expect(undo).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
        // The toast lives for a few seconds, so Undo is pressed before anything else is waited for.
        await undo.click();
        await expect(toast).toHaveCount(0);
        await expect.poll(() => liveEffort(page), { timeout: MARK_RELOAD_TIMEOUT_MS }).toBe('low');
        await expect(mark).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
        expect(await selectedProfileId(page)).toBe(CC_A.id);
        // The saved record never changes: Undo applies live values and writes nothing to the profile.
        expect(await readSaved()).toEqual(before);
    });

    test(`Reload of a clean profile keeps upstream's toast, with no Undo at ${viewport.width}px`, async ({ page }) => {
        test.slow();
        await page.setViewportSize(viewport);
        await loadApp(page);
        await openConnections(page);
        await startFrom(page, 'CC_A');
        await sleep(page, MARK_SETTLE_MS);
        await expect(profileRowLocators(page).mark).toBeHidden();

        await selectProfileMenuAction(page, 'Reload');
        const toast = page.locator(TOAST_SELECTOR, { hasText: 'Connection profile reloaded' });
        await expect(toast).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
        await expect(toast.getByRole('button')).toHaveCount(0);
    });

    test(`a scripted round trip keeps the unsaved value, applies it before LOADED and shows no notification at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // Two scripted switches, a restore and a mark that settles.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);
        // What the live setting is when a script's `await=true` resumes: the restore has to be done by then.
        await page.evaluate(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            window.sbLoadedEfforts = [];
            eventSource.on(eventTypes.CONNECTION_PROFILE_LOADED, async name => {
                window.sbLoadedEfforts.push([name, (await import('/scripts/openai.js')).oai_settings.reasoning_effort]);
            });
        });

        await countRestoreNotices(page);
        await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_B');
        await expect.poll(() => selectedProfileId(page)).toBe(CC_B.id);
        expect(await liveEffort(page)).toBe('low');
        // A gap shorter than the quiet time: with no quiet time the notification would show in it.
        await sleep(page, 2000);
        await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_A');
        expect(await selectedProfileId(page)).toBe(CC_A.id);

        expect(await liveEffort(page)).toBe('low');
        expect(await page.evaluate(() => window.sbLoadedEfforts.at(-1))).toEqual(['CC_A', 'low']);
        await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
        // Past the quiet time with the profile back: nothing to tell.
        await sleep(page, 6000);
        await expect(restoreNotice(page)).toHaveCount(0);
        expect(await restoreNoticeCount(page)).toBe(0);
    });

    test(`Guided Generations' own switch and restore around one generation keep the unsaved value at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // Two `/profile await=true` switches and a mark that settles.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);

        await countRestoreNotices(page);
        // The functions Guided Generations calls around a generation (`guidedImpersonate()`): the generation itself is left out.
        const result = await page.evaluate(async ({ targetId, originalId }) => {
            const { handleSwitching } = await import('/scripts/extensions/guided-generations/scripts/presetUtils.js');
            const { oai_settings } = await import('/scripts/openai.js');
            const switching = await handleSwitching(targetId, '', originalId);
            await switching.switch();
            const during = window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile;
            await new Promise(resolve => setTimeout(resolve, 2000));
            await switching.restore();
            return { during, after: window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile, effort: oai_settings.reasoning_effort };
        }, { targetId: CC_B.id, originalId: CC_A.id });

        expect(result).toEqual({ during: CC_B.id, after: CC_A.id, effort: 'low' });
        await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
        await sleep(page, 6000);
        await expect(restoreNotice(page)).toHaveCount(0);
        expect(await restoreNoticeCount(page)).toBe(0);
    });

    test(`Guided Generations' own switch with a target profile and a target preset restores the unsaved value, and tells nothing at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A switch, a preset change, a gap and the restore.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);
        await countRestoreNotices(page);

        // The target profile CC_B is on another preset, and Guided Generations then selects `Default`: the target has unsaved changes of its own when it is left.
        const result = await page.evaluate(async ({ targetId, originalId, preset }) => {
            const { handleSwitching } = await import('/scripts/extensions/guided-generations/scripts/presetUtils.js');
            const { oai_settings } = await import('/scripts/openai.js');
            const switching = await handleSwitching(targetId, preset, originalId);
            await switching.switch();
            const during = window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile;
            await new Promise(resolve => setTimeout(resolve, 2000));
            await switching.restore();
            return { during, after: window.SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile, effort: oai_settings.reasoning_effort };
        }, { targetId: CC_B.id, originalId: CC_A.id, preset: 'Default' });

        expect(result).toEqual({ during: CC_B.id, after: CC_A.id, effort: 'low' });
        await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
        // The preset change holds the notification back for longer than the quiet time, so wait past that.
        await sleep(page, 20000);
        await expect(restoreNotice(page)).toHaveCount(0);
        expect(await restoreNoticeCount(page)).toBe(0);
    });

    test(`a generation in flight holds the Restore notification back, and it shows after the generation ends at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // Waits through the quiet time twice.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);
        await countRestoreNotices(page);

        // A profile on the same preset, so that no preset change holds the notification back by itself.
        await runProfileCommand(page, { await: 'true', timeout: '0' }, CC_HTML.name);
        // A generation that has started and is still before the stage where the app counts it (the interceptors): only its events tell.
        await page.evaluate(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            window.sbGenerationSignal = new AbortController().signal;
            return eventSource.emit(eventTypes.GENERATION_STARTED, 'quiet', { signal: window.sbGenerationSignal }, false);
        });
        await sleep(page, 8000);
        expect(await restoreNoticeCount(page)).toBe(0);
        await page.evaluate(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            return eventSource.emit(eventTypes.GENERATION_ENDED, 1);
        });
        await expect(restoreNotice(page)).toBeVisible({ timeout: RESTORE_NOTICE_TIMEOUT_MS });
    });

    test(`with no generation in flight the Restore notification shows inside the wait that a generation holds back at ${viewport.width}px`, async ({ page }) => {
        test.slow();
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);
        await runProfileCommand(page, { await: 'true', timeout: '0' }, CC_HTML.name);
        // Inside the 8 s that the case above holds it back for.
        await expect(restoreNotice(page)).toBeVisible({ timeout: 7500 });
    });

    test(`a script's /profile to the profile that is already selected keeps its unsaved value for Restore at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A scripted switch, the quiet time and a restore.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);

        await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_A');
        expect(await selectedProfileId(page)).toBe(CC_A.id);
        expect(await liveEffort(page)).toBe('high');
        const notice = restoreNotice(page);
        await expect(notice).toBeVisible({ timeout: RESTORE_NOTICE_TIMEOUT_MS });
        await notice.getByRole('button', { name: 'Restore' }).click();
        await expect(notice).toHaveCount(0);
        await expect.poll(() => liveEffort(page), { timeout: MARK_RELOAD_TIMEOUT_MS }).toBe('low');
        expect(await selectedProfileId(page)).toBe(CC_A.id);
        await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
    });

    test(`a scripted switch with no way back shows the Restore notification, and Restore brings the profile and its value back at ${viewport.width}px`, async ({ page }) => {
        test.slow(); // A scripted switch, the quiet time and a restore.
        await page.setViewportSize(viewport);
        await loadApp(page);
        await startDirtyOnProfileA(page);
        await sleep(page, MARK_SETTLE_MS);
        await clearToasts(page);

        await runProfileCommand(page, { await: 'true', timeout: '0' }, 'CC_B');
        await expect.poll(() => selectedProfileId(page)).toBe(CC_B.id);
        expect(await liveEffort(page)).toBe('low');

        const notice = restoreNotice(page);
        await expect(notice).toBeVisible({ timeout: RESTORE_NOTICE_TIMEOUT_MS });
        await expect(notice.locator('.toast-title')).toHaveText('Your changes to “CC_A” were replaced');
        await expect(notice.getByRole('button', { name: 'Restore' })).toBeVisible();
        await expect(notice.locator('[data-sb-copy-placeholder]')).toHaveCount(0);

        await notice.getByRole('button', { name: 'Restore' }).click();
        await expect(notice).toHaveCount(0);
        await expect.poll(() => selectedProfileId(page)).toBe(CC_A.id);
        await expect.poll(() => liveEffort(page), { timeout: MARK_RELOAD_TIMEOUT_MS }).toBe('low');
        await expect(profileRowLocators(page).mark).toBeVisible({ timeout: MARK_RELOAD_TIMEOUT_MS });
    });
}
