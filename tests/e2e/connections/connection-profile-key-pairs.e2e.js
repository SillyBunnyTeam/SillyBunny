import { expect, test } from '@playwright/test';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { bootApp } from '../../support/app/boot.js';
import { toastWithText } from '../../support/helpers/toasts.js';

// A request names a server, a key and, for a Custom or KoboldCpp server, its request headers. A profile switch changes them all, so
// no request may take the key or the headers of one server and the address of the other: not during the switch, not after a
// rollback of a failed or overtaken apply, not when the switch lands while a request is built, and not when the profile has no key
// or headers of its own. All routes are stubbed, so no key reaches a provider.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

const URL_A = 'http://127.0.0.1:9/host-a/v1';
const URL_B = 'http://127.0.0.1:9/host-b/v1';
const KEY_OF = { [URL_A]: 'ka', [URL_B]: 'kb' };
const HEADERS_OF = { [URL_A]: 'X-Server: a', [URL_B]: 'X-Server: b' };
const FAILING = { 'reasoning-effort': 'not-a-level' };
const STORED_KEYS = [
    { id: 'ka', value: '****', label: 'Key A', active: true },
    { id: 'kb', value: '****', label: 'Key B', active: false },
];
/** The empty key that an earlier switch to a server without a key has stored. */
const EMPTY_KEY = { id: 'empty', value: '**********', label: 'No key', active: false };

/**
 * Stubs the key store and every route that can carry a key, and records the order of those requests.
 * Each status, follow-up or generate entry names the key that the server would send: the one with the `secret_id` of the request, else the
 * active one. The entry has no key when that key is empty or not stored.
 * A `canceled` entry names the server of a Text Completion status check that the page ended before its answer.
 * `waits` holds the message of each command that waited for a connection until its limit.
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {string} options.keyName Secret key of the source under test
 * @param {'openai' | 'textgenerationwebui'} options.backend
 * @param {(settings: any) => void} options.settings Settings patch
 * @param {string} [options.holdStatusOf] Server URL whose status checks wait until `answerStatus()` or `release()`
 * @param {string} [options.holdRotationTo] Key id whose rotation waits until `release()`
 * @param {string} [options.holdRotatedTo] Key id whose rotation takes effect at once and is answered after `release()`
 * @param {string} [options.failRotationTo] Key id whose rotation fails with a server error
 * @param {boolean} [options.holdBias] Whether logit bias requests wait until `release()`
 * @param {{ id: string, value: string, label: string, active: boolean }[]} [options.keys] Stored keys
 */
async function setup(page, { keyName, backend, settings, holdStatusOf, holdRotationTo, holdRotatedTo, failRotationTo, holdBias = false, keys = STORED_KEYS }) {
    const log = [];
    const waits = [];
    page.on('console', message => {
        if (/Timeout waiting for API to connect|Could not connect after 5 seconds/.test(message.text())) waits.push(message.text());
    });
    page.on('requestfailed', request => {
        if (request.url().endsWith('/text-completions/status')) log.push({ what: 'canceled', url: request.postDataJSON().api_server });
    });
    const secrets = structuredClone(keys);
    const emptyKeys = new Set(secrets.filter(secret => secret.label === EMPTY_KEY.label).map(secret => secret.id));
    const sentKey = ({ secret_id: id, custom_auth: auth }) => {
        if (auth && !auth.credential.id) return undefined;
        const named = auth?.credential.id ?? id;
        const secret = secrets.find(item => named ? item.id === named : item.active);
        return emptyKeys.has(secret?.id) ? undefined : secret?.id;
    };
    let release, answerStatus;
    const released = new Promise(resolve => release = resolve);
    const statusReleased = Promise.race([released, new Promise(resolve => answerStatus = resolve)]);

    await page.route('**/api/backends/chat-completions/status', async route => {
        const body = route.request().postDataJSON();
        const url = body.custom_url ?? body.koboldcpp_url;
        log.push({ what: 'status', url, key: sentKey(body), headers: body.custom_include_headers ?? body.koboldcpp_include_headers });
        if (url === holdStatusOf) await statusReleased;
        await route.fulfill({ json: { data: [{ id: 'model-a' }, { id: 'model-b' }] } }).catch(() => {});
    });
    await page.route('**/api/backends/text-completions/status', async route => {
        const body = route.request().postDataJSON();
        log.push({ what: 'status', url: body.api_server, key: sentKey(body) });
        if (body.api_server === holdStatusOf) await statusReleased;
        await route.fulfill({ json: { result: 'model-a', data: [{ id: 'model-a' }, { id: 'model-b' }] } }).catch(() => {});
    });
    // The requests that follow the answer of a KoboldCpp status check: its model list and its chat template.
    const followUps = {
        'koboldcpp/models': { admin: 0, entries: [], loadedModel: 'model-a', loadedFiles: [], loadedFile: null, contextSize: null, vision: false, audio: false },
        props: {},
    };
    for (const [path, json] of Object.entries(followUps)) {
        await page.route(`**/api/backends/text-completions/${path}`, async route => {
            const body = route.request().postDataJSON();
            log.push({ what: 'follow-up', url: body.api_server, key: sentKey(body) });
            await route.fulfill({ json });
        });
    }
    await page.route('**/api/backends/chat-completions/bias**', async route => {
        log.push({ what: 'bias' });
        if (holdBias) await released;
        await route.fulfill({ json: {} }).catch(() => {});
    });
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const body = route.request().postDataJSON();
        log.push({ what: 'generate', url: body.custom_url ?? body.koboldcpp_url, key: sentKey(body), headers: body.custom_include_headers || body.koboldcpp_include_headers || undefined });
        await route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] } });
    });
    await page.route('**/api/backends/text-completions/generate', async route => {
        const body = route.request().postDataJSON();
        log.push({ what: 'generate', url: body.api_server, key: sentKey(body) });
        await route.fulfill({ json: { choices: [{ text: 'ok' }] } });
    });
    await page.route('**/api/secrets/rotate', async route => {
        const { key, id } = route.request().postDataJSON();
        log.push({ what: 'rotate', key, id });
        if (id === holdRotationTo) await released;
        if (key !== keyName || id === failRotationTo) {
            await route.fulfill({ status: 500 }).catch(() => {});
            return;
        }
        for (const secret of secrets) secret.active = secret.id === id;
        if (id === holdRotatedTo) await released;
        await route.fulfill({ status: 204 }).catch(() => {});
    });
    await page.route('**/api/secrets/write', async route => {
        const { key, value, label } = route.request().postDataJSON();
        log.push({ what: 'write', key });
        if (key !== keyName || value !== '') {
            await route.fulfill({ status: 500 });
            return;
        }
        const id = `empty-${emptyKeys.size}`;
        emptyKeys.add(id);
        for (const secret of secrets) secret.active = false;
        secrets.push({ id, value: '**********', label, active: true });
        await route.fulfill({ json: { id } });
    });
    await page.route('**/api/secrets/read', async route => {
        const state = await fetchJsonOrSkip(route);
        if (!state) return;
        await route.fulfill({ json: { ...state, [keyName]: secrets.length ? structuredClone(secrets) : null } });
    });

    await bootApp(page, { writes: 'stubbed', backend, settings });
    return { log, waits, release: () => release(), answerStatus: () => answerStatus() };
}

/**
 * Settings of a legacy Custom connection to server A, with a selected connection profile for it.
 * @param {object} profileB Fields of the profile for server B
 * @param {{ endpoints?: boolean }} [options] Whether Custom endpoint profiles A and B exist and A is selected
 */
function customSettings(profileB, { endpoints = true } = {}) {
    const endpointA = { name: 'Endpoint A', url: URL_A, key: '', model: 'model-a', secretId: 'ka' };
    const endpointB = { name: 'Endpoint B', url: URL_B, key: '', model: 'model-b', secretId: 'kb' };
    const none = { name: 'None', url: '', key: '', model: '' };
    return settings => {
        settings.oai_settings = settings.oai_settings ?? {};
        Object.assign(settings.oai_settings, { chat_completion_source: 'custom', custom_url: URL_A, custom_model: 'model-a' });
        delete settings.oai_settings.custom_provider_state;
        settings.custom_endpoint_presets = endpoints ? [none, endpointA, endpointB] : [none];
        settings.selected_custom_endpoint_preset = endpoints ? endpointA : none;
        const endpointOf = name => endpoints ? { 'custom-endpoint-profile': name } : {};
        settings.extension_settings.connectionManager = {
            folders: [],
            selectedProfile: 'pa',
            profiles: [
                { id: 'pa', name: 'Profile A', mode: 'cc', api: 'custom', exclude: [], folderId: null, fav: false, 'secret-id': 'ka', ...endpointOf('Endpoint A'), 'api-url': URL_A, model: 'model-a' },
                { id: 'pb', name: 'Profile B', mode: 'cc', api: 'custom', exclude: [], folderId: null, fav: false, 'secret-id': 'kb', ...endpointOf('Endpoint B'), 'api-url': URL_B, model: 'model-b', ...profileB },
            ],
        };
    };
}

async function choose(page, profileId) {
    // eslint-disable-next-line playwright/no-force-option -- the picker is on the closed Connections page.
    await page.locator('#connection_profiles').selectOption(profileId, { force: true });
}

async function readConnection(page, keyName) {
    return page.evaluate(async keyName => {
        const { oai_settings, selected_custom_endpoint_preset } = await import('/scripts/openai.js');
        const { textgenerationwebui_settings } = await import('/scripts/textgen-settings.js');
        const { secret_state } = await import('/scripts/secrets.js');
        const { online_status } = await import('/script.js');
        const { extension_settings } = await import('/scripts/extensions.js');
        return {
            customUrl: oai_settings.custom_url,
            koboldUrl: oai_settings.koboldcpp_url,
            vllmUrl: textgenerationwebui_settings.server_urls?.vllm,
            endpoint: selected_custom_endpoint_preset?.name ?? 'None',
            activeKey: secret_state[keyName]?.find(secret => secret.active)?.id,
            online: online_status !== 'no_connection',
            selectedProfile: extension_settings.connectionManager.selectedProfile,
        };
    }, keyName);
}

function toastText(page) {
    return page.evaluate(() => document.querySelector('#toast-container')?.textContent ?? '');
}

function mixed(log) {
    return log.filter(entry => ['status', 'follow-up', 'generate'].includes(entry.what)
        && (KEY_OF[entry.url] !== entry.key || entry.headers && HEADERS_OF[entry.url] !== entry.headers));
}

const statusChecks = log => log.filter(entry => entry.what === 'status');

function profile(fields) {
    return { mode: 'cc', exclude: [], folderId: null, fav: false, ...fields };
}

/** Settings of a Text Completion connection to server A. */
function textSettings(settings, type) {
    settings.textgenerationwebui_settings = settings.textgenerationwebui_settings ?? {};
    settings.textgenerationwebui_settings.type = type;
    settings.textgenerationwebui_settings.server_urls = { ...(settings.textgenerationwebui_settings.server_urls ?? {}), [type]: URL_A };
}

function koboldSettings(settings, url, headers = '') {
    settings.oai_settings = settings.oai_settings ?? {};
    Object.assign(settings.oai_settings, { chat_completion_source: 'koboldcpp', koboldcpp_url: url, koboldcpp_include_headers: headers });
}

/** Offers one profile, with none selected. */
function offer(settings, fields) {
    settings.extension_settings.connectionManager = { folders: [], selectedProfile: null, profiles: [profile(fields)] };
}

async function sendQuietRequest(page) {
    await page.evaluate(() => window.SillyTavern.getContext().generateRaw({ prompt: 'hello', systemPrompt: '' }));
}

/** Settings of a Custom connection to server A with no endpoint profile, and a profile for server B. */
function plainCustom(settings, profileB = {}) {
    customSettings({ 'custom-include-headers': HEADERS_OF[URL_B], ...profileB }, { endpoints: false })(settings);
    settings.oai_settings.custom_include_headers = HEADERS_OF[URL_A];
}

test.describe('a connection profile switch', () => {
    async function expectConnectedTo(page, keyName, expected) {
        await expect.poll(() => readConnection(page, keyName), { timeout: 20000 }).toMatchObject({ activeKey: 'kb', online: true, ...expected });
    }

    test('checks a Custom server without an endpoint profile only with its own key and headers', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log } = await setup(page, { keyName, backend: 'openai', settings: settings => plainCustom(settings) });

        await choose(page, 'pb');
        await expectConnectedTo(page, keyName, { customUrl: URL_B, selectedProfile: 'pb' });

        expect(mixed(log)).toEqual([]);
        expect(statusChecks(log).at(-1)).toEqual({ what: 'status', url: URL_B, key: 'kb', headers: HEADERS_OF[URL_B] });
    });

    test('a preset that brings its own server URL starts no check before the key of the profile', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log, waits } = await setup(page, {
            keyName,
            backend: 'openai',
            settings: (settings, answer) => {
                plainCustom(settings, { preset: 'Preset B' });
                settings.oai_settings.bind_preset_to_connection = true;
                const preset = { ...JSON.parse(answer.openai_settings[0]), chat_completion_source: 'custom', custom_url: URL_B, custom_model: 'model-b', custom_include_headers: HEADERS_OF[URL_B] };
                answer.openai_settings.push(JSON.stringify(preset));
                answer.openai_setting_names.push('Preset B');
            },
        });

        await choose(page, 'pb');
        await expectConnectedTo(page, keyName, { customUrl: URL_B, selectedProfile: 'pb' });

        expect(mixed(log)).toEqual([]);
        expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_B, key: 'kb' });
        expect(waits).toEqual([]);
    });

    test('checks a KoboldCpp Chat Completion server only with its own key and headers', async ({ page }) => {
        const keyName = 'api_key_koboldcpp';
        const { log } = await setup(page, {
            keyName,
            backend: 'openai',
            settings: settings => {
                koboldSettings(settings, URL_A, HEADERS_OF[URL_A]);
                offer(settings, { id: 'kb', name: 'Kobold B', api: 'koboldcpp-chat', 'secret-id': 'kb', 'api-url': URL_B, 'custom-include-headers': HEADERS_OF[URL_B] });
            },
        });

        await choose(page, 'kb');
        await expectConnectedTo(page, keyName, { koboldUrl: URL_B, selectedProfile: 'kb' });

        expect(mixed(log)).toEqual([]);
        expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_B, key: 'kb', headers: HEADERS_OF[URL_B] });
    });

    test('a switch of the API does not check the KoboldCpp Chat Completion server with the key of the Text Completion server', async ({ page }) => {
        const keyName = 'api_key_koboldcpp';
        const { log, waits } = await setup(page, {
            keyName,
            backend: 'textgenerationwebui',
            settings: settings => {
                textSettings(settings, 'koboldcpp');
                koboldSettings(settings, URL_B);
                offer(settings, { id: 'kb', name: 'Kobold B', api: 'koboldcpp-chat', 'secret-id': 'kb', 'api-url': URL_B });
            },
        });

        await choose(page, 'kb');
        await expectConnectedTo(page, keyName, { koboldUrl: URL_B, selectedProfile: 'kb' });

        expect(mixed(log)).toEqual([]);
        expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_B, key: 'kb' });
        expect(waits).toEqual([]);
    });

    test('checks a Text Completion server only with its own key, and stays connected', async ({ page }) => {
        const keyName = 'api_key_vllm';
        const { log } = await setup(page, {
            keyName,
            backend: 'textgenerationwebui',
            settings: settings => {
                textSettings(settings, 'vllm');
                offer(settings, { id: 'vb', name: 'vLLM B', mode: 'tc', api: 'vllm', 'api-url': URL_B, model: 'model-b', 'secret-id': 'kb' });
            },
        });

        await choose(page, 'vb');
        await expectConnectedTo(page, keyName, { vllmUrl: URL_B, selectedProfile: 'vb' });

        expect(mixed(log)).toEqual([]);
        expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_B, key: 'kb' });
    });

    test('drops a key that was typed for the old server and not saved', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log } = await setup(page, { keyName, backend: 'openai', settings: settings => plainCustom(settings) });
        await page.evaluate(() => window.$('#api_key_custom').val('typed for server A').trigger('input'));

        await choose(page, 'pb');
        await expectConnectedTo(page, keyName, { customUrl: URL_B, selectedProfile: 'pb' });

        expect(log.filter(entry => entry.what === 'write')).toEqual([]);
        expect(mixed(log)).toEqual([]);
        await expect(page.locator('#api_key_custom')).toHaveValue('');
    });

    test('a profile of another source leaves the Custom headers alone that it recorded before SillyTavern 1.20', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log } = await setup(page, {
            keyName,
            backend: 'openai',
            settings: settings => {
                plainCustom(settings);
                offer(settings, { id: 'old', name: 'Old OpenRouter', api: 'openrouter', 'custom-include-body': 'top_k: 40', 'custom-exclude-body': '', 'custom-include-headers': HEADERS_OF[URL_B] });
            },
        });

        await choose(page, 'old');
        await expect.poll(() => readConnection(page, keyName), { timeout: 20000 }).toMatchObject({ selectedProfile: 'old' });
        await page.evaluate(async () => {
            const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
            await SlashCommandParser.commands.api.callback({ quiet: 'true' }, 'custom');
        });

        await expect.poll(() => statusChecks(log).length).toBeGreaterThan(0);
        expect(mixed(log)).toEqual([]);
        expect(statusChecks(log).at(-1)).toEqual({ what: 'status', url: URL_A, key: 'ka', headers: HEADERS_OF[URL_A] });
    });
});

test.describe('a rolled-back connection profile', () => {
    test('a later failing command restores the Custom key and endpoint profile with the URL', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log } = await setup(page, { keyName, backend: 'openai', settings: customSettings(FAILING) });

        await choose(page, 'pb');
        await expect.poll(() => toastText(page), { timeout: 20000 }).toContain('Could not load connection profile');
        await expect.poll(() => readConnection(page, keyName)).toMatchObject({ customUrl: URL_A, endpoint: 'Endpoint A', activeKey: 'ka', selectedProfile: 'pa' });

        expect(log.filter(entry => entry.what === 'rotate').map(entry => entry.id)).toEqual(['kb', 'ka']);
        expect(log.filter(entry => entry.what === 'write')).toEqual([]);
        expect(mixed(log)).toEqual([]);

        await sendQuietRequest(page);
        expect(log.filter(entry => entry.what === 'generate').at(-1)).toEqual({ what: 'generate', url: URL_A, key: 'ka' });

        // Update reads the restored connection into the selected profile.
        const stored = await page.evaluate(async () => {
            const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
            const { extension_settings } = await import('/scripts/extensions.js');
            await SlashCommandParser.commands['profile-update'].callback({}, '');
            return extension_settings.connectionManager.profiles.find(profile => profile.id === 'pa');
        });
        expect(stored).toMatchObject({ 'secret-id': 'ka', 'custom-endpoint-profile': 'Endpoint A', 'api-url': URL_A });
        expect(stored['custom-connection']).toMatchObject({ settings: { custom_url: URL_A }, credential: { mode: 'legacy-custom', id: 'ka' } });
    });

    test('a second pick during the status check restores the Custom key and endpoint profile with the URL', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log, release } = await setup(page, { keyName, backend: 'openai', settings: customSettings({}), holdStatusOf: URL_B });
        try {
            await choose(page, 'pb');
            await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ customUrl: URL_B, endpoint: 'Endpoint B', activeKey: 'kb' });
            await choose(page, '');
            await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ customUrl: URL_A, endpoint: 'Endpoint A', activeKey: 'ka', selectedProfile: '' });

            expect(log.filter(entry => entry.what === 'rotate').map(entry => entry.id)).toEqual(['kb', 'ka']);
            expect(log.filter(entry => entry.what === 'write')).toEqual([]);
            expect(mixed(log)).toEqual([]);
            await sendQuietRequest(page);
            expect(log.filter(entry => entry.what === 'generate').at(-1)).toEqual({ what: 'generate', url: URL_A, key: 'ka' });
        } finally {
            release();
        }
    });

    test('a second pick while the key rotation is on its way waits for it, then restores the key', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log, release } = await setup(page, { keyName, backend: 'openai', settings: customSettings({}, { endpoints: false }), holdRotationTo: 'kb' });

        await choose(page, 'pb');
        await expect.poll(() => log.some(entry => entry.what === 'rotate' && entry.id === 'kb'), { timeout: 15000 }).toBe(true);
        await choose(page, '');
        release();
        await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ customUrl: URL_A, activeKey: 'ka', selectedProfile: '' });

        expect(log.filter(entry => entry.what === 'rotate').map(entry => entry.id)).toEqual(['kb', 'ka']);
        expect(mixed(log)).toEqual([]);
        await sendQuietRequest(page);
        expect(log.filter(entry => entry.what === 'generate').at(-1)).toEqual({ what: 'generate', url: URL_A, key: 'ka' });
    });

    test('a key that cannot be restored leaves the connection off', async ({ page }) => {
        const keyName = 'api_key_custom';
        const { log } = await setup(page, { keyName, backend: 'openai', settings: customSettings(FAILING, { endpoints: false }), failRotationTo: 'ka' });

        await choose(page, 'pb');
        await expect.poll(() => toastText(page), { timeout: 20000 }).toContain('Could not load connection profile');
        await expect.poll(() => log.some(entry => entry.what === 'rotate' && entry.id === 'ka')).toBe(true);
        // No endpoint profile names the key in each request, so the URL goes empty rather than back to server A.
        await expect.poll(() => readConnection(page, keyName)).toMatchObject({ customUrl: '', activeKey: 'kb', online: false, selectedProfile: 'pa' });
        await expect(page.locator('#custom_api_url_text')).toHaveValue('');

        // Nothing reaches server A with key B afterwards: no status check of the rollback, and no quiet request either.
        const failedRestore = log.findIndex(entry => entry.what === 'rotate' && entry.id === 'ka');
        await sendQuietRequest(page).catch(() => {});
        expect(log.slice(failedRestore + 1).filter(entry => entry.what === 'status')).toEqual([]);
        expect(log.slice(failedRestore + 1).filter(entry => entry.url === URL_A)).toEqual([]);
        expect(log.filter(entry => entry.what === 'write')).toEqual([]);
    });

    test('a rolled-back KoboldCpp Chat Completion profile restores its key with its URL', async ({ page }) => {
        const keyName = 'api_key_koboldcpp';
        const { log } = await setup(page, {
            keyName,
            backend: 'openai',
            settings: settings => {
                koboldSettings(settings, URL_A);
                offer(settings, { id: 'kb', name: 'Kobold B', api: 'koboldcpp-chat', 'secret-id': 'kb', 'api-url': URL_B, ...FAILING });
            },
        });

        await choose(page, 'kb');
        await expect.poll(() => toastText(page), { timeout: 20000 }).toContain('Could not load connection profile');
        await expect.poll(() => readConnection(page, keyName)).toMatchObject({ koboldUrl: URL_A, activeKey: 'ka' });

        const restore = log.findIndex(entry => entry.what === 'rotate' && entry.id === 'ka');
        expect(restore).toBeGreaterThan(-1);
        await expect.poll(() => statusChecks(log.slice(restore)).length).toBeGreaterThan(0);
        expect(mixed(log)).toEqual([]);
    });

    test('an overtaken Text Completion profile restores its server URL with its key', async ({ page }) => {
        const keyName = 'api_key_vllm';
        const { log, release } = await setup(page, {
            keyName,
            backend: 'textgenerationwebui',
            holdStatusOf: URL_B,
            settings: settings => {
                textSettings(settings, 'vllm');
                offer(settings, { id: 'vb', name: 'vLLM B', mode: 'tc', api: 'vllm', 'api-url': URL_B, model: 'model-b', 'secret-id': 'kb' });
            },
        });
        try {
            await choose(page, 'vb');
            await expect.poll(() => statusChecks(log).length, { timeout: 15000 }).toBeGreaterThan(0);
            await choose(page, '');
            // The rollback checks the restored server, so the user is not left without a connection.
            await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ vllmUrl: URL_A, activeKey: 'ka', online: true, selectedProfile: '' });

            expect(mixed(log)).toEqual([]);
            expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_A, key: 'ka' });
        } finally {
            release();
        }
    });

    test('an answer that arrives after an overtaken KoboldCpp profile restored the key starts no request with it', async ({ page }) => {
        const keyName = 'api_key_koboldcpp';
        const { log, release, answerStatus } = await setup(page, {
            keyName,
            backend: 'textgenerationwebui',
            holdStatusOf: URL_B,
            holdRotatedTo: 'ka',
            settings: settings => {
                textSettings(settings, 'koboldcpp');
                offer(settings, { id: 'kb', name: 'Kobold B', mode: 'tc', api: 'koboldcpp', 'api-url': URL_B, 'secret-id': 'kb', model: 'model-b' });
            },
        });
        try {
            await choose(page, 'kb');
            await expect.poll(() => statusChecks(log).at(-1)?.url, { timeout: 15000 }).toBe(URL_B);
            const beforeRollback = log.length;
            await choose(page, '');
            await expect.poll(() => log.some(entry => entry.what === 'rotate' && entry.id === 'ka'), { timeout: 15000 }).toBe(true);

            // Key A is active again and the rollback waits until `release()`. The page has either canceled the check of server B, or it
            // reads the answer and asks server B for its chat template.
            answerStatus();
            await expect.poll(() => log.slice(beforeRollback).some(entry => ['canceled', 'follow-up'].includes(entry.what)), { timeout: 15000 }).toBe(true);
            expect(mixed(log)).toEqual([]);

            release();
            await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ activeKey: 'ka', online: true, selectedProfile: '' });
            expect(mixed(log)).toEqual([]);
            expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_A, key: 'ka' });
        } finally {
            release();
        }
    });
});

test.describe('a profile without a key or headers of its own', () => {
    const NO_KEY = 'No API key was sent to this server. If it needs one, please choose it and press Update';
    const DELETED_KEY = 'The API key of this profile was deleted, so no key is sent. Please choose another one, and press Update';
    const NO_KEY_IN_REQUEST = 'No API key was sent to this server. If it needs one, please switch to this profile, choose the key and press Update';
    const NO_PARAMETERS = 'The Additional Parameters of the previous server were removed. Please set them and press Update if this server needs them';

    /** The sources whose servers share one stored key: the settings of a connection to server A, and a profile for server B. */
    const SOURCES = {
        'Custom without an endpoint profile': {
            keyName: 'api_key_custom',
            backend: 'openai',
            chatSource: 'custom',
            live: settings => plainCustom(settings),
            profileB: { api: 'custom', model: 'model-b' },
        },
        'KoboldCpp Chat Completion': {
            keyName: 'api_key_koboldcpp',
            backend: 'openai',
            chatSource: 'koboldcpp',
            live: settings => koboldSettings(settings, URL_A, HEADERS_OF[URL_A]),
            profileB: { api: 'koboldcpp-chat' },
        },
        'KoboldCpp Text Completion': {
            keyName: 'api_key_koboldcpp',
            backend: 'textgenerationwebui',
            live: settings => textSettings(settings, 'koboldcpp'),
            profileB: { mode: 'tc', api: 'koboldcpp', model: 'model-b' },
        },
        vLLM: {
            keyName: 'api_key_vllm',
            backend: 'textgenerationwebui',
            live: settings => textSettings(settings, 'vllm'),
            profileB: { mode: 'tc', api: 'vllm', model: 'model-b' },
        },
    };

    /**
     * Boots with a connection to server A that uses key A, and one profile named Server B.
     * @param {string} source Name of the source in `SOURCES`
     * @param {object} [fields] Fields of the profile
     * @param {object} [options] Options of `setup()`; `settings` runs after the settings of the source
     */
    async function connectedToA(page, source, fields = {}, { settings: patch = () => {}, ...options } = {}) {
        const { keyName, backend, live, profileB } = SOURCES[source];
        const stubs = await setup(page, {
            keyName,
            backend,
            settings: (settings, answer) => {
                live(settings);
                offer(settings, { id: 'pb', name: 'Server B', 'api-url': URL_B, ...profileB, ...fields });
                patch(settings, answer);
            },
            ...options,
        });
        return { ...stubs, keyName };
    }

    /** Adds a Chat Completion preset that holds no connection fields but the given ones. */
    function addPreset(answer, name, connection = {}) {
        const preset = JSON.parse(answer.openai_settings[0]);
        for (const field of ['url', 'include_headers', 'include_body', 'exclude_body']) {
            for (const source of ['custom', 'koboldcpp']) delete preset[`${source}_${field}`];
        }
        answer.openai_settings.push(JSON.stringify({ ...preset, ...connection }));
        answer.openai_setting_names.push(name);
    }

    /** Sends a request through a profile, as an in-chat agent does, with no switch to it. */
    async function sendThrough(page, id, preset) {
        await page.evaluate(async ({ id, preset }) => {
            const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
            const { extension_settings } = await import('/scripts/extensions.js');
            if (preset) extension_settings.connectionManager.profiles.find(item => item.id === id).preset = preset;
            await ConnectionManagerRequestService.sendRequest(id, 'hello', 16, { includeInstruct: false });
        }, { id, preset });
    }

    const requestsTo = (log, url) => log.filter(entry => ['status', 'follow-up', 'generate'].includes(entry.what) && entry.url === url);
    const leaksTo = (log, url) => requestsTo(log, url).filter(entry => entry.key || entry.headers);
    const writes = log => log.filter(entry => entry.what === 'write');

    async function expectSelected(page, keyName, expected) {
        await expect.poll(() => readConnection(page, keyName), { timeout: 20000 }).toMatchObject({ selectedProfile: 'pb', ...expected });
    }

    async function update(page) {
        return page.evaluate(async () => {
            const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
            const { extension_settings } = await import('/scripts/extensions.js');
            await SlashCommandParser.commands['profile-update'].callback({}, '');
            return extension_settings.connectionManager.profiles.find(item => item.id === extension_settings.connectionManager.selectedProfile);
        });
    }

    for (const source of Object.keys(SOURCES)) {
        for (const { title, fields, message } of [
            { title: 'records no key', fields: {}, message: NO_KEY },
            { title: 'names a deleted key', fields: { 'secret-id': 'gone' }, message: DELETED_KEY },
        ]) {
            test(`${source}: a profile that ${title} sends none to another server, and says so`, async ({ page }) => {
                const { keyName, log } = await connectedToA(page, source, fields);

                await choose(page, 'pb');
                await expectSelected(page, keyName, { online: true });
                await sendQuietRequest(page);

                expect(requestsTo(log, URL_B).map(entry => entry.what)).toEqual(expect.arrayContaining(['status', 'generate']));
                expect(leaksTo(log, URL_B)).toEqual([]);
                await expect(toastWithText(page, message)).toContainText('Server B');
                // The keys stay stored, so a profile that records one can use it again.
                expect(await page.evaluate(async name => (await import('/scripts/secrets.js')).secret_state[name].map(secret => secret.id), keyName)).toEqual(expect.arrayContaining(['ka', 'kb']));
            });
        }

        test(`${source}: a request through a profile without a key takes neither the key nor the headers of another server along`, async ({ page }) => {
            const { chatSource } = SOURCES[source];
            const { keyName, log } = await connectedToA(page, source, {}, {
                settings: (_settings, answer) => {
                    addPreset(answer, 'Without a connection');
                    addPreset(answer, 'Saved with server A', { [`${chatSource}_url`]: URL_A, [`${chatSource}_include_headers`]: HEADERS_OF[URL_A] });
                },
            });

            // Such a request starts from the live settings, and a preset replaces some of them.
            for (const preset of ['Without a connection', 'Saved with server A']) await sendThrough(page, 'pb', chatSource && preset);

            expect(requestsTo(log, URL_B)).toHaveLength(2);
            expect(leaksTo(log, URL_B)).toEqual([]);
            await expect(toastWithText(page, NO_KEY_IN_REQUEST)).toHaveCount(1);
            expect(await readConnection(page, keyName)).toMatchObject({ activeKey: 'ka' });
            expect(writes(log)).toEqual([]);
        });
    }

    test('a request through a Custom profile that names an endpoint profile and no URL goes to that server, with its key and headers', async ({ page }) => {
        const { log } = await connectedToA(page, 'Custom without an endpoint profile', { 'api-url': undefined, model: undefined, 'custom-endpoint-profile': 'Endpoint B' }, {
            settings: (settings, answer) => {
                settings.custom_endpoint_presets.push({ name: 'Endpoint B', url: URL_B, key: '', model: 'model-b', secretId: 'kb', custom_include_headers: HEADERS_OF[URL_B] });
                addPreset(answer, 'Without a connection');
            },
        });
        log.length = 0;

        await sendThrough(page, 'pb', 'Without a connection');

        expect(log.filter(entry => entry.what === 'generate')).toEqual([{ what: 'generate', url: URL_B, key: 'kb', headers: HEADERS_OF[URL_B] }]);
    });

    test('a switch while a request through a profile of the server in use is built does not change its key', async ({ page }) => {
        const { keyName, log, release } = await connectedToA(page, 'Custom without an endpoint profile', { 'secret-id': 'kb' }, {
            holdBias: true,
            settings: (settings, answer) => {
                settings.extension_settings.connectionManager.profiles.push(profile({ id: 'agent', name: 'Agent', api: 'custom', 'api-url': URL_A, model: 'model-a', preset: 'With a bias' }));
                addPreset(answer, 'With a bias', { bias_presets: { Held: [{ text: 'word', value: -1 }] }, bias_preset_selected: 'Held' });
            },
        });
        try {
            const sent = sendThrough(page, 'agent');
            await expect.poll(() => log.some(entry => entry.what === 'bias'), { timeout: 15000 }).toBe(true);
            await choose(page, 'pb');
            await expectSelected(page, keyName, { activeKey: 'kb', online: true });
            release();
            await sent;

            expect(log.filter(entry => entry.what === 'generate')).toEqual([{ what: 'generate', url: URL_A, key: 'ka', headers: HEADERS_OF[URL_A] }]);
        } finally {
            release();
        }
    });

    test('a switch back to a profile with a key uses that key again', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'vLLM', {}, {
            settings: settings => settings.extension_settings.connectionManager.profiles.push(profile({ id: 'pa', name: 'Server A', mode: 'tc', api: 'vllm', 'api-url': URL_A, 'secret-id': 'ka' })),
        });
        await choose(page, 'pb');
        await expectSelected(page, keyName, { online: true });

        await choose(page, 'pa');
        await expectSelected(page, keyName, { selectedProfile: 'pa', activeKey: 'ka', vllmUrl: URL_A, online: true });

        expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_A, key: 'ka' });
        expect(leaksTo(log, URL_B)).toEqual([]);
        await expect(toastWithText(page, NO_KEY)).toHaveCount(0);
    });

    for (const source of Object.keys(SOURCES)) {
        test(`${source}: a switch back to a profile without a key or headers uses the ones of its server again`, async ({ page }) => {
            const { keyName, log } = await connectedToA(page, source, {}, {
                settings: settings => settings.extension_settings.connectionManager.profiles.push(profile({ ...SOURCES[source].profileB, id: 'pa', name: 'Server A', 'api-url': URL_A })),
            });
            await choose(page, 'pb');
            await expectSelected(page, keyName, { online: true });
            await expect(toastWithText(page, NO_KEY)).toContainText('Server B');

            await choose(page, 'pa');
            await expectSelected(page, keyName, { selectedProfile: 'pa', activeKey: 'ka', online: true });
            await sendQuietRequest(page);

            expect(requestsTo(log, URL_A).at(-1)).toEqual({ what: 'generate', url: URL_A, key: 'ka', headers: SOURCES[source].chatSource && HEADERS_OF[URL_A] });
            expect(leaksTo(log, URL_B)).toEqual([]);
            await expect(toastWithText(page, 'press Update')).toHaveCount(0);
        });
    }

    for (const source of ['Custom without an endpoint profile', 'vLLM']) {
        test(`${source}: Update records that the server gets no key, and the next switch says nothing`, async ({ page }) => {
            const { keyName, log } = await connectedToA(page, source, {}, {
                settings: settings => settings.extension_settings.connectionManager.profiles.push(profile({
                    ...SOURCES[source].profileB, id: 'pa', name: 'Server A', 'api-url': URL_A, 'secret-id': 'ka', 'custom-include-headers': HEADERS_OF[URL_A],
                })),
            });
            await choose(page, 'pb');
            await expectSelected(page, keyName, { online: true });
            await expect(toastWithText(page, NO_KEY)).toHaveCount(1);

            await update(page);
            await expect(toastWithText(page, NO_KEY)).toHaveCount(0);
            await choose(page, 'pa');
            await expectSelected(page, keyName, { selectedProfile: 'pa' });
            await choose(page, 'pb');
            await expectSelected(page, keyName, { online: true });
            await sendQuietRequest(page);

            expect(requestsTo(log, URL_B).at(-1)).toMatchObject({ what: 'generate' });
            expect(leaksTo(log, URL_B)).toEqual([]);
            expect(writes(log)).toHaveLength(1);
            await expect(toastWithText(page, NO_KEY)).toHaveCount(0);
            await expect(toastWithText(page, 'Could not load connection profile')).toHaveCount(0);
        });
    }

    test('a Custom profile that records the endpoint profile None and empty Additional Parameters drops only the key', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'Custom without an endpoint profile', {
            'custom-endpoint-profile': 'None', 'custom-include-headers': '', 'custom-include-body': '', 'custom-exclude-body': '',
        });

        await choose(page, 'pb');
        await expectSelected(page, keyName, { online: true });
        await sendQuietRequest(page);

        expect(requestsTo(log, URL_B).at(-1)).toMatchObject({ what: 'generate' });
        expect(leaksTo(log, URL_B)).toEqual([]);
        await expect(toastWithText(page, NO_KEY)).toHaveCount(1);
        await expect(toastWithText(page, NO_PARAMETERS)).toHaveCount(0);
    });

    test('a newer profile gets its own key when the older one still waits for the empty key', async ({ page }) => {
        const { keyName, log, release } = await connectedToA(page, 'vLLM', {}, {
            keys: [...STORED_KEYS, EMPTY_KEY],
            holdRotationTo: EMPTY_KEY.id,
            settings: settings => settings.extension_settings.connectionManager.profiles.push(profile({ id: 'pa', name: 'Server A', mode: 'tc', api: 'vllm', 'api-url': URL_A, 'secret-id': 'ka' })),
        });
        try {
            await choose(page, 'pb');
            await expect.poll(() => log.some(entry => entry.what === 'rotate' && entry.id === EMPTY_KEY.id), { timeout: 15000 }).toBe(true);
            await choose(page, 'pa');
            release();
            await expectSelected(page, keyName, { selectedProfile: 'pa', vllmUrl: URL_A, activeKey: 'ka', online: true });
            await sendQuietRequest(page);

            expect(log.filter(entry => entry.what === 'generate')).toEqual([{ what: 'generate', url: URL_A, key: 'ka' }]);
            expect(mixed(log)).toEqual([]);
            await expect(toastWithText(page, 'press Update')).toHaveCount(0);
        } finally {
            release();
        }
    });

    test('a profile of the same server keeps the key and the headers, also when its URL is written in another way', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'Custom without an endpoint profile', { 'api-url': 'http://localhost:9/host-a/' });

        await choose(page, 'pb');
        await expectSelected(page, keyName, { activeKey: 'ka', online: true });

        expect(statusChecks(log).at(-1)).toMatchObject({ url: 'http://localhost:9/host-a/', key: 'ka', headers: HEADERS_OF[URL_A] });
        expect(writes(log)).toEqual([]);
        await expect(toastWithText(page, 'press Update')).toHaveCount(0);
    });

    test('a profile that leaves the key out on purpose keeps the active one', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'vLLM', { exclude: ['secret-id'] });

        await choose(page, 'pb');
        await expectSelected(page, keyName, { activeKey: 'ka', online: true });

        expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_B, key: 'ka' });
        await expect(toastWithText(page, 'press Update')).toHaveCount(0);
    });

    test('an old Custom profile does not take the key of the endpoint profile that is selected', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'Custom without an endpoint profile', {}, {
            settings: settings => {
                const endpointA = { name: 'Endpoint A', url: URL_A, key: '', model: 'model-a', secretId: 'ka', custom_include_headers: HEADERS_OF[URL_A] };
                settings.custom_endpoint_presets.push(endpointA);
                settings.selected_custom_endpoint_preset = endpointA;
            },
        });

        await choose(page, 'pb');
        await expectSelected(page, keyName, { endpoint: 'None', online: true });
        await sendQuietRequest(page);

        expect(leaksTo(log, URL_B)).toEqual([]);
    });

    for (const source of ['Custom without an endpoint profile', 'KoboldCpp Chat Completion']) {
        test(`${source}: a profile with a key and without headers does not send the headers of the old server, and says so`, async ({ page }) => {
            const { keyName, log } = await connectedToA(page, source, { 'secret-id': 'kb' });

            await choose(page, 'pb');
            await expectSelected(page, keyName, { activeKey: 'kb', online: true });
            await sendQuietRequest(page);

            expect(requestsTo(log, URL_B).filter(entry => entry.key !== 'kb' || entry.headers)).toEqual([]);
            await expect(toastWithText(page, NO_PARAMETERS)).toContainText('Server B');
            await expect(toastWithText(page, NO_KEY)).toHaveCount(0);
        });
    }

    test('an old Custom profile does not take the headers of a managed connection', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'Custom without an endpoint profile', { 'secret-id': 'kb' }, {
            settings: settings => {
                const active = { provider: null, models: { mode: 'discover', suggestions: [] }, auth: { mode: 'bearer', required: false }, credential: { mode: 'legacy-custom', id: 'ka' } };
                settings.oai_settings.custom_provider_state = { version: 1, active, manual: null, drafts: {} };
            },
        });

        await choose(page, 'pb');
        await expectSelected(page, keyName, { customUrl: URL_B });
        await sendQuietRequest(page);

        expect(requestsTo(log, URL_B).map(entry => entry.what)).toEqual(expect.arrayContaining(['status', 'generate']));
        expect(requestsTo(log, URL_B).filter(entry => entry.key !== 'kb' || entry.headers)).toEqual([]);
        await expect(toastWithText(page, NO_PARAMETERS)).toContainText('Server B');
    });

    for (const { server, outcome, url, headers } of [
        { server: 'the same server', outcome: 'stay', url: URL_B, headers: HEADERS_OF[URL_B] },
        { server: 'another server', outcome: 'do not go along', url: 'http://127.0.0.1:9/host-c/v1', headers: '' },
    ]) {
        test(`the headers of a bound preset that was saved with ${server} ${outcome}`, async ({ page }) => {
            const { keyName, log } = await connectedToA(page, 'Custom without an endpoint profile', { preset: 'Bound', 'secret-id': 'kb' }, {
                settings: (settings, answer) => {
                    settings.oai_settings.bind_preset_to_connection = true;
                    addPreset(answer, 'Bound', { chat_completion_source: 'custom', custom_url: url, custom_model: 'model-b', custom_include_headers: HEADERS_OF[url] ?? 'X-Server: c' });
                },
            });

            await choose(page, 'pb');
            await expectSelected(page, keyName, { activeKey: 'kb', online: true });

            expect(mixed(log)).toEqual([]);
            expect(statusChecks(log).at(-1)).toMatchObject({ url: URL_B, key: 'kb', headers });
            await expect(toastWithText(page, 'press Update')).toHaveCount(headers ? 0 : 1);
        });
    }

    test('a rollback restores the key and the headers that the profile did not have', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'KoboldCpp Chat Completion', FAILING);

        await choose(page, 'pb');
        await expect.poll(() => toastText(page), { timeout: 20000 }).toContain('Could not load connection profile');
        await expect.poll(() => readConnection(page, keyName)).toMatchObject({ koboldUrl: URL_A, activeKey: 'ka' });
        await sendQuietRequest(page);

        expect(log.filter(entry => entry.what === 'generate').at(-1)).toEqual({ what: 'generate', url: URL_A, key: 'ka', headers: HEADERS_OF[URL_A] });
        expect(leaksTo(log, URL_B)).toEqual([]);
        await expect(toastWithText(page, 'press Update')).toHaveCount(0);
    });

    test('a key that cannot be made active stops the switch, and the new server gets nothing', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'vLLM', { 'secret-id': 'kb' }, { failRotationTo: 'kb' });

        await choose(page, 'pb');
        await expect.poll(() => toastText(page), { timeout: 20000 }).toContain('Could not load connection profile');

        await expect.poll(() => readConnection(page, keyName)).toMatchObject({ vllmUrl: URL_A, activeKey: 'ka' });
        expect(requestsTo(log, URL_B)).toEqual([]);
    });

    test('a key that is typed for the old server and not saved does not go to the new one', async ({ page }) => {
        const { keyName, log } = await connectedToA(page, 'vLLM', {}, { keys: [] });
        await page.evaluate(() => window.$('#api_key_vllm').val('typed for server A').trigger('input'));

        await choose(page, 'pb');
        await expectSelected(page, keyName, { online: true });

        expect(writes(log)).toEqual([]);
        await expect(page.locator('#api_key_vllm')).toHaveValue('');
        await expect(toastWithText(page, 'press Update')).toHaveCount(0);
    });
});

test('a profile switch while a Custom request waits on its logit bias keeps the key of the request with its URL', async ({ page }) => {
    const keyName = 'api_key_custom';
    const { log, release } = await setup(page, { keyName, backend: 'openai', settings: customSettings({}), holdBias: true });
    try {
        await page.evaluate(async () => {
            const { oai_settings } = await import('/scripts/openai.js');
            oai_settings.bias_preset_selected = 'Anti-bond';
            window.keyPairsRequest = window.SillyTavern.getContext().generateRaw({ prompt: 'hello', systemPrompt: '' });
        });
        await expect.poll(() => log.some(entry => entry.what === 'bias'), { timeout: 15000 }).toBe(true);
        await choose(page, 'pb');
        await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ customUrl: URL_B, endpoint: 'Endpoint B', activeKey: 'kb', selectedProfile: 'pb' });
        release();
        await page.evaluate(() => window.keyPairsRequest);

        const generated = log.filter(entry => entry.what === 'generate');
        expect(generated).toHaveLength(1);
        expect(mixed(generated)).toEqual([]);
    } finally {
        release();
    }
});
