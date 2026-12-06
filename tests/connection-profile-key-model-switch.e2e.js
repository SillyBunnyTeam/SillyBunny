import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { testSetup } from './frontend/frontent-test-utils.js';
import { protectMaintainerServer } from './helpers/maintainer-server.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';

// End-to-end coverage for switching between duplicate connection profiles with distinct API keys and models:
// LinkAPI (key-scoped dynamic models, custom/bracket-tagged IDs, region, CMRS), plus <select>-backed providers
// (Claude, Groq, OpenRouter) under realistic status-check latency and offline failures.
test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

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

async function setupHarness(page, { statusDelayMs = 150, failLinkApiStatus = false } = {}) {
    // Other specs share the server. Without these stubs, the profiles, the keys and the reduced motion that
    // `prefers-reduced-motion: reduce` turns on are saved there, and the specs that read them later fail.
    await protectMaintainerServer(page);
    const activeSecretByKey = new Map();
    /** @type {Map<string, { id: string, value: string, label: string, active: boolean }[]>} */
    const secrets = new Map();
    const generateBodies = [];
    const keysHolder = { keys: null };

    await page.route('**/api/backends/chat-completions/status', async route => {
        const body = route.request().postDataJSON();
        const source = body?.chat_completion_source;
        const explicitSecretId = body?.secret_id;
        const keyMap = {
            linkapi: 'api_key_linkapi',
            claude: 'api_key_claude',
            groq: 'api_key_groq',
            openrouter: 'api_key_openrouter',
        };
        const activeKeyId = explicitSecretId || activeSecretByKey.get(keyMap[source]);
        if (statusDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, statusDelayMs));
        }

        if (source === 'linkapi' && failLinkApiStatus) {
            await route.fulfill({ json: { error: true } });
            return;
        }

        const k = keysHolder.keys;
        let models = [];
        if (source === 'linkapi' && k) {
            models = activeKeyId === k.linkapiA
                ? [{ id: 'la-first' }, { id: 'la-target' }]
                : [{ id: 'lb-first' }, { id: 'lb-target' }];
        } else if (source === 'claude' && k) {
            models = activeKeyId === k.claudeA
                ? [{ id: 'cla-first' }, { id: 'cla-target' }]
                : [{ id: 'clb-first' }, { id: 'clb-target' }];
        } else if (source === 'groq' && k) {
            models = activeKeyId === k.groqA
                ? [{ id: 'ga-first' }, { id: 'ga-target' }]
                : [{ id: 'gb-first' }, { id: 'gb-target' }];
        } else if (source === 'openrouter' && k) {
            models = activeKeyId === k.openrouterA
                ? [{ id: 'ora-first', name: 'ora-first' }, { id: 'ora-target', name: 'ora-target' }]
                : [{ id: 'orb-first', name: 'orb-first' }, { id: 'orb-target', name: 'orb-target' }];
        }
        await route.fulfill({ json: { data: models } });
    });

    await page.route('**/api/backends/chat-completions/generate', async route => {
        generateBodies.push(route.request().postDataJSON());
        await route.fulfill({
            json: {
                choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            },
        });
    });

    // The keys live in this page, with the server's rules: a new key becomes the active one, and a rotation
    // activates the key it names.
    await page.route('**/api/secrets/write', async route => {
        const { key, label } = route.request().postDataJSON();
        const id = randomUUID();
        const others = (secrets.get(key) ?? []).map(secret => ({ ...secret, active: false }));
        secrets.set(key, [...others, { id, value: '**********', label, active: true }]);
        activeSecretByKey.set(key, id);
        await route.fulfill({ json: { id } });
    });

    await page.route('**/api/secrets/rotate', async route => {
        const { key, id } = route.request().postDataJSON();
        secrets.set(key, (secrets.get(key) ?? []).map(secret => ({ ...secret, active: secret.id === id })));
        activeSecretByKey.set(key, id);
        await route.fulfill({ status: 204 });
    });

    await page.route('**/api/secrets/read', async route => {
        const state = await fetchJsonOrSkip(route);
        if (!state) return;
        await route.fulfill({ json: { ...state, ...Object.fromEntries(secrets) } });
    });

    await page.route('**/api/settings/get', async route => {
        const resp = await route.fetch();
        const data = await resp.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        applyWelcomeSettings(settings);
        settings.main_api = 'openai';
        settings.extension_settings.connectionManager = { profiles: [], folders: [], selectedProfile: null };
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response: resp, json: data });
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await testSetup.waitForAppReady({ page });

    const keys = await page.evaluate(async () => {
        const { writeSecret, SECRET_KEYS } = await import('/scripts/secrets.js');
        return {
            linkapiA: await writeSecret(SECRET_KEYS.LINKAPI, 'sk-la-test', 'LinkAPI A'),
            linkapiB: await writeSecret(SECRET_KEYS.LINKAPI, 'sk-lb-test', 'LinkAPI B'),
            claudeA: await writeSecret(SECRET_KEYS.CLAUDE, 'sk-cla-test', 'Claude A'),
            claudeB: await writeSecret(SECRET_KEYS.CLAUDE, 'sk-clb-test', 'Claude B'),
            groqA: await writeSecret(SECRET_KEYS.GROQ, 'sk-ga-test', 'Groq A'),
            groqB: await writeSecret(SECRET_KEYS.GROQ, 'sk-gb-test', 'Groq B'),
            openrouterA: await writeSecret(SECRET_KEYS.OPENROUTER, 'sk-ora-test', 'OR A'),
            openrouterB: await writeSecret(SECRET_KEYS.OPENROUTER, 'sk-orb-test', 'OR B'),
        };
    });
    keysHolder.keys = keys;

    return { keys, generateBodies };
}

test('duplicate LinkAPI and select-backed profiles switch models accurately across distinct API keys', async ({ page }) => {
    const { keys, generateBodies } = await setupHarness(page, { statusDelayMs: 150 });

    await page.evaluate(async (k) => {
        const { extension_settings } = await import('/scripts/extensions.js');
        const profiles = [
            { id: 'la', name: 'LinkAPI A', mode: 'cc', api: 'linkapi', 'api-url': 'global', 'secret-id': k.linkapiA, model: 'la-target', preset: 'Default', exclude: [] },
            { id: 'lb', name: 'LinkAPI B', mode: 'cc', api: 'linkapi', 'api-url': 'us', 'secret-id': k.linkapiB, model: 'lb-target', preset: 'Default', exclude: [] },
            { id: 'lb-custom', name: 'LinkAPI Bracket', mode: 'cc', api: 'linkapi', 'api-url': 'hk', 'secret-id': k.linkapiB, model: '[SP]claude-sonnet-4-5', preset: 'Default', exclude: [] },
            { id: 'cla', name: 'Claude A', mode: 'cc', api: 'claude', 'secret-id': k.claudeA, model: 'cla-target', preset: 'Default', exclude: [] },
            { id: 'clb', name: 'Claude B', mode: 'cc', api: 'claude', 'secret-id': k.claudeB, model: 'clb-target', preset: 'Default', exclude: [] },
            { id: 'ga', name: 'Groq A', mode: 'cc', api: 'groq', 'secret-id': k.groqA, model: 'ga-target', preset: 'Default', exclude: [] },
            { id: 'gb', name: 'Groq B', mode: 'cc', api: 'groq', 'secret-id': k.groqB, model: 'gb-target', preset: 'Default', exclude: [] },
            { id: 'ora', name: 'OR A', mode: 'cc', api: 'openrouter', 'secret-id': k.openrouterA, model: 'ora-target', preset: 'Default', exclude: [] },
            { id: 'orb', name: 'OR B', mode: 'cc', api: 'openrouter', 'secret-id': k.openrouterB, model: 'orb-target', preset: 'Default', exclude: [] },
        ];
        extension_settings.connectionManager.profiles = profiles;
        const select = document.getElementById('connection_profiles');
        for (const p of profiles) {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.name;
            select.appendChild(opt);
        }
    }, keys);

    // 1. User picker switch: LinkAPI A -> LinkAPI B -> LinkAPI A
    const switchPicker = async (id, name) => {
        const loaded = waitForProfileLoaded(page, name);
        // eslint-disable-next-line playwright/no-force-option -- picker is on the closed Connections tab.
        await page.locator('#connection_profiles').selectOption(id, { force: true });
        await loaded;
    };

    const readLinkApiState = () => page.evaluate(async () => {
        const { oai_settings } = await import('/scripts/openai.js');
        const { SECRET_KEYS, secret_state } = await import('/scripts/secrets.js');
        const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
        return {
            activeKey: secret_state[SECRET_KEYS.LINKAPI]?.find(s => s.active)?.id,
            model: oai_settings.linkapi_model,
            endpoint: oai_settings.linkapi_endpoint,
            inputVal: document.getElementById('linkapi_model_id')?.value,
            selectVal: document.getElementById('model_linkapi_select')?.value,
            otherModelsOptions: Array.from(document.querySelectorAll('#linkapi_other_models option')).map(o => o.value),
            modelCmd: await SlashCommandParser.commands.model.callback({}, ''),
            apiUrlCmd: await SlashCommandParser.commands['api-url'].callback({}, ''),
        };
    });

    await switchPicker('la', 'LinkAPI A');
    expect(await readLinkApiState()).toMatchObject({
        activeKey: keys.linkapiA,
        model: 'la-target',
        endpoint: 'global',
        inputVal: 'la-target',
        selectVal: 'la-target',
        otherModelsOptions: ['la-first', 'la-target'],
        modelCmd: 'la-target',
        apiUrlCmd: 'global',
    });

    await switchPicker('lb', 'LinkAPI B');
    expect(await readLinkApiState()).toMatchObject({
        activeKey: keys.linkapiB,
        model: 'lb-target',
        endpoint: 'us',
        inputVal: 'lb-target',
        selectVal: 'lb-target',
        otherModelsOptions: ['lb-first', 'lb-target'],
        modelCmd: 'lb-target',
        apiUrlCmd: 'us',
    });

    // 2. Bracket-tagged unlisted model ID survives switch and is not clobbered by status refresh
    await switchPicker('lb-custom', 'LinkAPI Bracket');
    expect(await readLinkApiState()).toMatchObject({
        activeKey: keys.linkapiB,
        model: '[SP]claude-sonnet-4-5',
        endpoint: 'hk',
        inputVal: '[SP]claude-sonnet-4-5',
        selectVal: '[SP]claude-sonnet-4-5',
        otherModelsOptions: ['lb-first', 'lb-target'],
        modelCmd: '[SP]claude-sonnet-4-5',
        apiUrlCmd: 'hk',
    });

    // 3. Scripted /profile switch (used by Guided Generations and macros)
    await page.evaluate(async () => {
        const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
        await SlashCommandParser.commands.profile.callback({ await: 'true', timeout: '0' }, 'LinkAPI A');
        await SlashCommandParser.commands.profile.callback({ await: 'true', timeout: '0' }, 'LinkAPI B');
    });
    expect(await readLinkApiState()).toMatchObject({
        activeKey: keys.linkapiB,
        model: 'lb-target',
        endpoint: 'us',
    });

    // 4. ConnectionManagerRequestService (used by In-Chat Agents) honors LinkAPI model, secret_id, and linkapi_endpoint
    generateBodies.length = 0;
    await page.evaluate(async () => {
        const { ConnectionManagerRequestService } = window.SillyTavern.getContext();
        await ConnectionManagerRequestService.sendRequest('lb-custom', [{ role: 'user', content: 'hi' }], 32);
    });
    expect(generateBodies[0]).toMatchObject({
        chat_completion_source: 'linkapi',
        model: '[SP]claude-sonnet-4-5',
        secret_id: keys.linkapiB,
        linkapi_endpoint: 'hk',
    });

    // 5. Other <select>-backed providers (Claude, Groq, OpenRouter) also switch accurately across disjoint keys
    const readModel = field => page.evaluate(async f => (await import('/scripts/openai.js')).oai_settings[f], field);

    await switchPicker('cla', 'Claude A');
    expect(await readModel('claude_model')).toBe('cla-target');
    await switchPicker('clb', 'Claude B');
    expect(await readModel('claude_model')).toBe('clb-target');

    await switchPicker('ga', 'Groq A');
    expect(await readModel('groq_model')).toBe('ga-target');
    await switchPicker('gb', 'Groq B');
    expect(await readModel('groq_model')).toBe('gb-target');

    await switchPicker('ora', 'OR A');
    expect(await readModel('openrouter_model')).toBe('ora-target');
    await switchPicker('orb', 'OR B');
    expect(await readModel('openrouter_model')).toBe('orb-target');
});

test('offline LinkAPI profile switch does not wait out the status check timeout and still updates the model', async ({ page }) => {
    const { keys } = await setupHarness(page, { statusDelayMs: 20, failLinkApiStatus: true });

    await page.evaluate(async (k) => {
        const { extension_settings } = await import('/scripts/extensions.js');
        const profiles = [
            { id: 'la', name: 'LinkAPI Offline A', mode: 'cc', api: 'linkapi', 'secret-id': k.linkapiA, model: 'claude-sonnet-4-5', preset: 'Default', exclude: [] },
            { id: 'lb', name: 'LinkAPI Offline B', mode: 'cc', api: 'linkapi', 'secret-id': k.linkapiB, model: 'gemini-2.5-pro', preset: 'Default', exclude: [] },
        ];
        extension_settings.connectionManager.profiles = profiles;
        const select = document.getElementById('connection_profiles');
        for (const p of profiles) {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.name;
            select.appendChild(opt);
        }
    }, keys);

    // Start on LinkAPI already so /api does not wait 5s for initial connection, then switch between duplicate keys offline.
    await page.evaluate(async () => {
        const { oai_settings } = await import('/scripts/openai.js');
        oai_settings.chat_completion_source = 'linkapi';
        document.getElementById('chat_completion_source').value = 'linkapi';
    });

    // The wait for a pending status check logs this warning only when it ran into its 5 s limit.
    const timeoutWarnings = [];
    page.on('console', message => {
        if (message.type() === 'warning' && message.text().includes('the status check did not finish in time')) {
            timeoutWarnings.push(message.text());
        }
    });

    const loadedB = waitForProfileLoaded(page, 'LinkAPI Offline B');
    // eslint-disable-next-line playwright/no-force-option -- picker is on the closed Connections tab.
    await page.locator('#connection_profiles').selectOption('lb', { force: true });
    await loadedB;

    const state = await page.evaluate(async () => {
        const { oai_settings } = await import('/scripts/openai.js');
        return {
            model: oai_settings.linkapi_model,
            inputVal: document.getElementById('linkapi_model_id')?.value,
            selectVal: document.getElementById('model_linkapi_select')?.value,
        };
    });

    expect(timeoutWarnings).toEqual([]);
    expect(state).toEqual({
        model: 'gemini-2.5-pro',
        inputVal: 'gemini-2.5-pro',
        selectVal: 'gemini-2.5-pro',
    });
});
