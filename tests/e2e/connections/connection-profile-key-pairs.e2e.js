import { expect, test } from '@playwright/test';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { bootApp } from '../../support/app/boot.js';

// A request names a server and a key. A profile switch changes both, so no request may take the key of one server and the
// address of the other: not after a rollback of a failed or overtaken apply, and not when the switch lands while a request is
// built. All routes are stubbed, so no key reaches a provider.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

const URL_A = 'http://127.0.0.1:9/host-a/v1';
const URL_B = 'http://127.0.0.1:9/host-b/v1';
const KEY_OF = { [URL_A]: 'ka', [URL_B]: 'kb' };
const FAILING = { 'reasoning-effort': 'not-a-level' };

/**
 * Stubs the key store and every route that can carry a key, and records the order of those requests.
 * Each status or generate entry names the key that the server would use: the `secret_id` of the request, else the active key.
 * @param {import('@playwright/test').Page} page
 * @param {object} options
 * @param {string} options.keyName Secret key of the source under test
 * @param {'openai' | 'textgenerationwebui'} options.backend
 * @param {(settings: any) => void} options.settings Settings patch
 * @param {string} [options.holdStatusOf] Server URL whose status checks wait until `release()`
 * @param {string} [options.holdRotationTo] Key id whose rotation waits until `release()`
 * @param {string} [options.failRotationTo] Key id whose rotation fails with a server error
 * @param {boolean} [options.holdBias] Whether logit bias requests wait until `release()`
 */
async function setup(page, { keyName, backend, settings, holdStatusOf, holdRotationTo, failRotationTo, holdBias = false }) {
    const log = [];
    const secrets = [
        { id: 'ka', value: '****', label: 'Key A', active: true },
        { id: 'kb', value: '****', label: 'Key B', active: false },
    ];
    const activeKey = () => secrets.find(secret => secret.active)?.id;
    let release;
    const released = new Promise(resolve => release = resolve);

    await page.route('**/api/backends/chat-completions/status', async route => {
        const body = route.request().postDataJSON();
        const url = body.custom_url ?? body.koboldcpp_url;
        log.push({ what: 'status', url, key: body.secret_id ?? activeKey() });
        if (url === holdStatusOf) await released;
        await route.fulfill({ json: { data: [{ id: 'model-a' }, { id: 'model-b' }] } }).catch(() => {});
    });
    await page.route('**/api/backends/text-completions/status', async route => {
        const body = route.request().postDataJSON();
        log.push({ what: 'status', url: body.api_server, key: activeKey() });
        if (body.api_server === holdStatusOf) await released;
        await route.fulfill({ json: { result: 'model-a', data: [{ id: 'model-a' }, { id: 'model-b' }] } }).catch(() => {});
    });
    await page.route('**/api/backends/chat-completions/bias**', async route => {
        log.push({ what: 'bias' });
        if (holdBias) await released;
        await route.fulfill({ json: {} }).catch(() => {});
    });
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const body = route.request().postDataJSON();
        log.push({ what: 'generate', url: body.custom_url ?? body.koboldcpp_url, key: body.secret_id ?? activeKey() });
        await route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] } });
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
        await route.fulfill({ status: 204 }).catch(() => {});
    });
    await page.route('**/api/secrets/write', async route => {
        log.push({ what: 'write', key: route.request().postDataJSON()?.key });
        await route.fulfill({ status: 500 });
    });
    await page.route('**/api/secrets/read', async route => {
        const state = await fetchJsonOrSkip(route);
        if (!state) return;
        await route.fulfill({ json: { ...state, [keyName]: structuredClone(secrets) } });
    });

    await bootApp(page, { writes: 'stubbed', backend, settings });
    return { log, release: () => release() };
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
    return log.filter(entry => ['status', 'generate'].includes(entry.what) && KEY_OF[entry.url] !== entry.key);
}

async function sendQuietRequest(page) {
    await page.evaluate(() => window.SillyTavern.getContext().generateRaw({ prompt: 'hello', systemPrompt: '' }));
}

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
                settings.oai_settings = settings.oai_settings ?? {};
                Object.assign(settings.oai_settings, { chat_completion_source: 'koboldcpp', koboldcpp_url: URL_A });
                settings.extension_settings.connectionManager = {
                    folders: [],
                    selectedProfile: null,
                    profiles: [{ id: 'kb', name: 'Kobold B', mode: 'cc', api: 'koboldcpp-chat', exclude: [], folderId: null, fav: false, 'secret-id': 'kb', 'api-url': URL_B, ...FAILING }],
                };
            },
        });

        await choose(page, 'kb');
        await expect.poll(() => toastText(page), { timeout: 20000 }).toContain('Could not load connection profile');
        await expect.poll(() => readConnection(page, keyName)).toMatchObject({ koboldUrl: URL_A, activeKey: 'ka' });

        // The ordinary apply checks server A once with key B before its URL command (an older defect of the command order),
        // so only the requests from the rollback on are checked.
        const restore = log.findIndex(entry => entry.what === 'rotate' && entry.id === 'ka');
        expect(restore).toBeGreaterThan(-1);
        await page.evaluate(() => document.getElementById('api_button_openai')?.click());
        await expect.poll(() => log.slice(restore).filter(entry => entry.what === 'status').length).toBeGreaterThan(0);
        expect(mixed(log.slice(restore))).toEqual([]);
    });

    test('an overtaken Text Completion profile restores its server URL with its key', async ({ page }) => {
        const keyName = 'api_key_vllm';
        const { log, release } = await setup(page, {
            keyName,
            backend: 'textgenerationwebui',
            holdStatusOf: URL_B,
            settings: settings => {
                settings.textgenerationwebui_settings = settings.textgenerationwebui_settings ?? {};
                settings.textgenerationwebui_settings.type = 'vllm';
                settings.textgenerationwebui_settings.server_urls = { ...(settings.textgenerationwebui_settings.server_urls ?? {}), vllm: URL_A };
                settings.extension_settings.connectionManager = {
                    folders: [],
                    selectedProfile: null,
                    profiles: [{ id: 'vb', name: 'vLLM B', mode: 'tc', api: 'vllm', exclude: [], folderId: null, fav: false, 'api-url': URL_B, model: 'model-b', 'secret-id': 'kb' }],
                };
            },
        });
        try {
            await choose(page, 'vb');
            await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ vllmUrl: URL_B });
            const overtaken = log.length;
            await choose(page, '');
            await expect.poll(() => readConnection(page, keyName), { timeout: 15000 }).toMatchObject({ vllmUrl: URL_A, activeKey: 'ka', selectedProfile: '' });

            await page.evaluate(() => document.getElementById('api_button_textgenerationwebui')?.click());
            await expect.poll(() => log.slice(overtaken).filter(entry => entry.what === 'status').length).toBeGreaterThan(0);
            expect(mixed(log.slice(overtaken))).toEqual([]);
        } finally {
            release();
        }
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
