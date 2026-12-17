import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

// A connection profile stores and applies the model of Azure OpenAI, Gemini Interactions and both KoboldCpp forms, and its
// unsaved-changes mark sees a changed model. Each test walks one backend through a profile saved before the model was part
// of it, Update, a live change, Reload, and a switch away and back.
test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120_000);

const MARK_SETTLE_MS = 1500;
const MARK_TIMEOUT_MS = 4000;
const MARK_RELOAD_TIMEOUT_MS = 20_000;
const SWITCH_TIMEOUT_MS = 30_000;
const LIST_DELAY_MS = 700;
const KOBOLD_URL = 'http://127.0.0.1:5001';
const AZURE_URL = 'http://127.0.0.1:5999/';

/**
 * A profile in the shape the Connection Manager keeps, with no model: the shape of a profile saved before the model of
 * these backends was part of it.
 * @param {object} fields Profile fields
 * @returns {object} Profile
 */
function profile(fields) {
    return { exclude: [], folderId: null, fav: false, ...fields };
}

const AWAY = profile({ id: 'away', name: 'Away', mode: 'cc', api: 'claude', preset: 'Default', model: 'claude-sonnet-5-5' });

/**
 * Starts the app with the given backend live, every backend request answered by `answer`, and the profiles seeded.
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {(settings: Record<string, any>) => void} options.settings Puts the backend live
 * @param {object[]} options.profiles Seeded profiles
 * @param {(route: import('@playwright/test').Route) => Promise<unknown>} options.answer Answers the backend routes of the test
 */
async function start(page, { settings, profiles, answer }) {
    await page.route('**/api/backends/**', answer);
    await bootApp(page, {
        writes: 'stubbed',
        settings: (answerSettings) => {
            answerSettings.main_api = 'openai';
            answerSettings.power_user = { ...answerSettings.power_user, auto_connect: false };
            settings(answerSettings);
            answerSettings.extension_settings.connectionManager = { profiles: structuredClone(profiles), folders: [], selectedProfile: null };
        },
    });
    await openPage(page, 'left:connections');
}

/** @param {import('@playwright/test').Page} page @param {string} name */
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

/** @param {import('@playwright/test').Page} page @param {string} name Option label */
async function selectProfile(page, name) {
    const loaded = waitForProfileLoaded(page, name);
    await page.locator('#connection_profiles').selectOption({ label: name });
    await loaded;
}

/** @param {import('@playwright/test').Page} page @param {string} label */
async function selectProfileMenuAction(page, label) {
    await page.locator('.sb-connections-profile .ds-select-row__menu').click();
    await page.locator('.sb-action-menu-item', { hasText: label }).click();
}

/** @param {import('@playwright/test').Page} page */
const readMark = page => page.locator('.sb-connections-profile .ds-profile-row .ds-select-row__trigger .sb-connections-profile-dirty');

/** @param {import('@playwright/test').Page} page @param {string} id Profile id @returns {Promise<string | undefined>} The model that the saved profile holds */
const readSavedModel = (page, id) => page.evaluate(
    profileId => window.SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(entry => entry.id === profileId)?.model,
    id,
);

/** @param {import('@playwright/test').Page} page @returns {Promise<string>} What `/model` answers for the live backend */
const readModelCommand = page => page.evaluate(async () => {
    const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
    return SlashCommandParser.commands.model.callback({ quiet: 'true' }, '');
});

/**
 * Waits out the debounce of the mark, so that a mark that is about to appear has appeared.
 * @param {import('@playwright/test').Page} page
 */
const settle = page => page.evaluate(ms => new Promise(resolve => setTimeout(resolve, ms)), MARK_SETTLE_MS);

/**
 * Presses Update on the selected profile and waits until the profile holds the live model.
 * @param {import('@playwright/test').Page} page
 * @param {string} id Profile id
 * @param {string} model The model that the saved profile must hold afterwards
 */
async function pressUpdate(page, id, model) {
    await selectProfileMenuAction(page, 'Update');
    await expect.poll(() => readSavedModel(page, id)).toBe(model);
    await expect(readMark(page)).toBeHidden({ timeout: MARK_TIMEOUT_MS });
}

/**
 * The part of the walk that every backend shares: the old profile loads clean and applies no model, and Update stores the
 * live one.
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {{ id: string, name: string }} options.saved Profile saved before the model was part of it
 * @param {string} options.liveModel The model that is live when the profile loads
 */
async function loadOldProfileAndUpdate(page, { saved, liveModel }) {
    await selectProfile(page, saved.name);
    await settle(page);

    expect(await readSavedModel(page, saved.id)).toBeUndefined();
    await expect(readMark(page)).toBeHidden();
    expect(await readModelCommand(page)).toBe(liveModel);

    await pressUpdate(page, saved.id, liveModel);
}

test.describe('the model of a connection profile', () => {
    test('Azure OpenAI: the model that the deployment reports is stored, marked when it changes, and applied', async ({ page }) => {
        const azure = { model: 'gpt-4o-2024-05-13' };
        const saved = profile({ id: 'azure', name: 'Azure', mode: 'cc', api: 'azure_openai', preset: 'Default' });
        // Connect asks for the key of the source first.
        await page.route('**/api/secrets/read', route => route.fulfill({ json: { api_key_azure_openai: [{ id: 'azure-key', value: '**********', label: 'Azure', active: true }] } }));
        await start(page, {
            profiles: [saved, AWAY],
            settings: (settings) => {
                settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'azure_openai', azure_base_url: AZURE_URL, azure_deployment_name: 'deployment', azure_openai_model: azure.model };
            },
            answer: (route) => {
                const body = route.request().postDataJSON();
                if (!route.request().url().endsWith('/chat-completions/status')) return route.fulfill({ status: 404, json: {} });
                return route.fulfill({ json: { data: body?.chat_completion_source === 'azure_openai' ? [{ id: azure.model }] : [{ id: 'claude-sonnet-5-5' }] } });
            },
        });
        await page.locator('#api_button_openai').click();
        await expect(page.locator('#azure_openai_model')).toHaveValue(azure.model);

        await loadOldProfileAndUpdate(page, { saved, liveModel: azure.model });

        // The deployment is now backed by another model. Connect reads it, and the profile is marked until Update stores it.
        azure.model = 'gpt-4o-mini';
        await page.locator('#api_button_openai').click();
        await expect(page.locator('#azure_openai_model')).toHaveValue('gpt-4o-mini');
        await expect(readMark(page)).toBeVisible({ timeout: MARK_TIMEOUT_MS });
        await pressUpdate(page, saved.id, 'gpt-4o-mini');

        await selectProfile(page, AWAY.name);
        await expect(page.locator('#model_claude_select')).toHaveValue('claude-sonnet-5-5');
        await selectProfile(page, saved.name);
        await expect(page.locator('#azure_openai_model')).toHaveValue('gpt-4o-mini');
        expect(await readModelCommand(page)).toBe('gpt-4o-mini');
        await settle(page);
        await expect(readMark(page)).toBeHidden();
    });

    test('Gemini Interactions: the model of the Google form is stored, marked when it changes, and applied', async ({ page }) => {
        const saved = profile({ id: 'gemini', name: 'Gemini A', mode: 'cc', api: 'gemini_interactions', preset: 'Default' });
        const other = profile({ id: 'gemini-b', name: 'Gemini B', mode: 'cc', api: 'gemini_interactions', preset: 'Default', model: 'gemini-b' });
        await start(page, {
            profiles: [saved, other, AWAY],
            settings: (settings) => {
                settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'gemini_interactions', google_model: 'gemini-a' };
            },
            answer: (route) => {
                const body = route.request().postDataJSON();
                if (!route.request().url().endsWith('/chat-completions/status')) return route.fulfill({ status: 404, json: {} });
                return route.fulfill({ json: { data: body?.chat_completion_source === 'gemini_interactions' ? [{ id: 'gemini-a' }, { id: 'gemini-b' }] : [{ id: 'claude-sonnet-5-5' }] } });
            },
        });
        await page.locator('#api_button_openai').click();
        await expect(page.locator('#makersuite_model_id')).toHaveValue('gemini-a');

        await loadOldProfileAndUpdate(page, { saved, liveModel: 'gemini-a' });

        // The user types another model into the field.
        await page.evaluate(() => window.$('#makersuite_model_id').val('gemini-b').trigger('input'));
        await expect(readMark(page)).toBeVisible({ timeout: MARK_TIMEOUT_MS });

        await selectProfileMenuAction(page, 'Reload');
        await expect(page.locator('#makersuite_model_id')).toHaveValue('gemini-a');
        await expect(readMark(page)).toBeHidden({ timeout: MARK_RELOAD_TIMEOUT_MS });

        await selectProfile(page, other.name);
        await expect(page.locator('#makersuite_model_id')).toHaveValue('gemini-b');
        await selectProfile(page, AWAY.name);
        await selectProfile(page, saved.name);
        await expect(page.locator('#makersuite_model_id')).toHaveValue('gemini-a');
        expect(await readModelCommand(page)).toBe('gemini-a');
        await settle(page);
        await expect(readMark(page)).toBeHidden();
    });

    /**
     * A mocked KoboldCpp in admin mode. A load request makes it report the requested file, as a restarted KoboldCpp does.
     * @returns {{ server: { loaded: string, loads: string[] }, answer: (route: import('@playwright/test').Route) => Promise<unknown> }}
     */
    function mockKoboldCpp() {
        const server = { loaded: 'alpha.gguf', loads: [] };
        const list = () => ({
            admin: 1,
            entries: [
                ...['alpha.gguf', 'beta.gguf'].map(name => ({ name, type: 'model' })),
                { name: 'initial_model', type: 'action' },
                { name: 'unload_model', type: 'action' },
            ],
            loadedModel: `koboldcpp/${server.loaded.replace(/\.gguf$/, '')}`,
            loadedFiles: [server.loaded],
            loadedFile: server.loaded,
        });
        const answer = async (route) => {
            const { pathname } = new URL(route.request().url());
            // KoboldCpp takes a moment to list its files, as a real one does.
            if (pathname.endsWith('/koboldcpp/models')) await new Promise(resolve => setTimeout(resolve, LIST_DELAY_MS));
            if (pathname === '/api/backends/text-completions/status') return route.fulfill({ json: { result: list().loadedModel } });
            if (pathname === '/api/backends/chat-completions/status') {
                const source = route.request().postDataJSON()?.chat_completion_source;
                return route.fulfill({ json: { data: source === 'claude' ? [{ id: 'claude-sonnet-5-5' }] : [] } });
            }
            if (pathname === '/api/backends/text-completions/koboldcpp/models') return route.fulfill({ json: list() });
            if (pathname === '/api/backends/text-completions/koboldcpp/load') {
                server.loaded = route.request().postDataJSON().filename;
                server.loads.push(server.loaded);
                return route.fulfill({ json: { success: true } });
            }
            // A worker that is younger than the load request is the restarted one.
            if (pathname === '/api/backends/text-completions/koboldcpp/uptime') return route.fulfill({ json: { online: true, uptime: 0 } });
            return route.fulfill({ status: 404, json: {} });
        };
        return { server, answer };
    }

    for (const form of [
        { api: 'koboldcpp-chat', mode: 'cc', mainApi: 'openai', connect: '#api_button_openai', select: '#koboldcpp_chat_model', away: AWAY, title: 'KoboldCpp Chat Completion' },
        {
            api: 'koboldcpp',
            mode: 'tc',
            mainApi: 'textgenerationwebui',
            connect: '#api_button_textgenerationwebui',
            select: '#koboldcpp_model',
            away: profile({ id: 'away-tc', name: 'Away', mode: 'tc', api: 'ooba', 'api-url': 'http://127.0.0.1:5003', preset: 'Default' }),
            title: 'KoboldCpp Text Completion',
        },
    ]) {
        test(`${form.title}: the loaded model file is stored, marked when it changes, and loaded again by the profile`, async ({ page }) => {
            const { server, answer } = mockKoboldCpp();
            const saved = profile({ id: 'kobold', name: 'KoboldCpp', mode: form.mode, api: form.api, 'api-url': KOBOLD_URL, preset: 'Default' });
            const { away } = form;
            await start(page, {
                profiles: [saved, away],
                settings: (settings) => {
                    settings.main_api = form.mainApi;
                    settings.textgenerationwebui_settings = {
                        ...settings.textgenerationwebui_settings,
                        type: 'koboldcpp',
                        server_urls: { ...settings.textgenerationwebui_settings?.server_urls, koboldcpp: KOBOLD_URL },
                    };
                    // Both forms are set, and `main_api` says which one is live.
                    settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'koboldcpp', koboldcpp_url: KOBOLD_URL };
                },
                answer,
            });
            await page.locator(form.connect).click();
            await expect(page.locator(form.select)).toHaveValue('alpha.gguf');

            await loadOldProfileAndUpdate(page, { saved, liveModel: 'alpha.gguf' });
            // Update reads the control and loads nothing.
            expect(server.loads).toEqual([]);

            // The user picks another file, which makes KoboldCpp restart with it, and the profile is marked.
            await page.evaluate(selector => window.$(selector).val('beta.gguf').trigger('change'), form.select);
            await expect(page.locator(form.select)).toHaveValue('beta.gguf', { timeout: SWITCH_TIMEOUT_MS });
            await expect(readMark(page)).toBeVisible({ timeout: MARK_TIMEOUT_MS });
            expect(server.loads).toEqual(['beta.gguf']);

            // Reload applies the stored model, and KoboldCpp restarts with that file again.
            await selectProfileMenuAction(page, 'Reload');
            await expect(page.locator(form.select)).toHaveValue('alpha.gguf', { timeout: SWITCH_TIMEOUT_MS });
            await expect(readMark(page)).toBeHidden({ timeout: MARK_RELOAD_TIMEOUT_MS });
            expect(server.loads).toEqual(['beta.gguf', 'alpha.gguf']);

            // Away and back: the profile names the file that KoboldCpp has loaded, so it loads nothing again.
            await selectProfile(page, away.name);
            await selectProfile(page, saved.name);
            await expect(page.locator(form.select)).toHaveValue('alpha.gguf', { timeout: SWITCH_TIMEOUT_MS });
            expect(await readModelCommand(page)).toBe('alpha.gguf');
            await settle(page);
            await expect(readMark(page)).toBeHidden();
            expect(server.loads).toEqual(['beta.gguf', 'alpha.gguf']);
            // The list of files was in the select when the profile applied its model, so the apply raised no warning.
            await expect(page.locator('.toast', { hasText: 'Profile application incomplete' })).toHaveCount(0);
        });
    }
});
