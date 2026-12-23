import http from 'node:http';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { fetchBodyOrSkip } from '../../support/helpers/route-fetch.js';
import { toastWithText } from '../../support/helpers/toasts.js';

// The servers of one source share one list of stored keys, and SillyBunny's server adds the active key to each request. These tests change the
// server without a connection profile. They use the real key store and two servers that record the keys they receive, because the key that a
// server must not get is added after the request has left the page.
test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

const CLOUD_KEY = 'key-of-the-cloud-server';
const HOME_KEY = 'key-of-the-home-server';
const NEW_SERVER = 'No API key is sent to this server. If it needs one, please choose it';
const DELETED_KEY = 'The API key of this server was deleted, so no key is sent. Please choose another one';

const NO_ENDPOINT = { name: 'None', url: '', key: '', model: '' };
const chat = (source, settings) => (all, url) => {
    Object.assign(all.oai_settings, { chat_completion_source: source, custom_model: 'local-model', ...settings(url) });
    delete all.oai_settings.custom_provider_state;
    all.custom_endpoint_presets = [NO_ENDPOINT];
    all.selected_custom_endpoint_preset = NO_ENDPOINT;
};
const text = type => (all, url) => Object.assign(all.textgenerationwebui_settings, { type, server_urls: { [type]: url } });

const SOURCES = {
    custom: { name: 'Custom', key: 'api_key_custom', backend: 'openai', use: chat('custom', url => ({ custom_url: url })), field: '#custom_api_url_text' },
    koboldChat: { name: 'KoboldCpp Chat Completion', key: 'api_key_koboldcpp', backend: 'openai', use: chat('koboldcpp', url => ({ koboldcpp_url: url })), field: '#koboldcpp_chat_url_text' },
    koboldText: { name: 'KoboldCpp Text Completion', key: 'api_key_koboldcpp', backend: 'textgenerationwebui', use: text('koboldcpp'), field: '#koboldcpp_api_url_text' },
    vllm: { name: 'vLLM', key: 'api_key_vllm', backend: 'textgenerationwebui', use: text('vllm'), field: '#vllm_api_url_text' },
};

/** @type {{ url: string, host: string, keys: () => string[], count: () => number, clear: () => void, close: () => Promise<void> }[]} */
let servers;
/** @type {{ key: string, id: string }[]} The keys that the test stored on SillyBunny's server */
let storedKeys;

/** Starts a server that records the key of each request, "none" for a request without one. */
async function startServer(hosts) {
    const received = [];
    const server = http.createServer((request, response) => {
        received.push(request.headers.authorization?.replace(/^Bearer\s*/, '') || 'none');
        request.resume();
        response.setHeader('Content-Type', 'application/json');
        const answers = [
            [/\/models$/, { data: [{ id: 'local-model' }] }],
            [/\/completions$/, { choices: [{ text: 'ok', message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }],
            [/version/, { result: 'KoboldCpp', version: '1.100' }],
            [/\/model$/, { result: 'koboldcpp/local-model' }],
        ];
        response.end(JSON.stringify(answers.find(([path]) => path.test(request.url))?.[1] ?? {}));
    });
    for (const host of hosts) {
        const listens = await new Promise(resolve => {
            server.once('error', () => resolve(false));
            server.listen(0, host, () => resolve(true));
        });
        if (!listens) continue;
        const address = `${host.includes(':') ? `[${host}]` : host}:${server.address().port}`;
        const started = {
            url: `http://${address}/v1`,
            host: address,
            keys: () => [...new Set(received)],
            count: () => received.length,
            clear: () => { received.length = 0; },
            close: () => new Promise(resolve => server.close(resolve)),
        };
        servers.push(started);
        return started;
    }
    throw new Error(`No server could listen on ${hosts.join(' or ')}.`);
}

const startCloud = () => startServer(['127.0.0.1']);
// Another port of one host is the same server, so this one needs another address of this computer. macOS has no 127.0.0.2.
const startHome = () => startServer(['127.0.0.2', '::1']);

test.beforeEach(async ({ page }) => {
    servers = [];
    storedKeys = [];
    // Of all writes, only the ones to the key store reach the server.
    await page.route(/\/api\/secrets\/(?:write|rotate|delete)$/, async route => {
        const saved = await fetchBodyOrSkip(route, response => response.text());
        if (!saved) return;
        if (route.request().url().endsWith('/write')) storedKeys.push({ key: route.request().postDataJSON().key, id: JSON.parse(saved.body).id });
        await route.fulfill({ response: saved.response, body: saved.body });
    });
});

test.afterEach(async ({ page }) => {
    const { token } = await (await page.request.get('/csrf-token')).json();
    for (const data of storedKeys) await page.request.post('/api/secrets/delete', { headers: { 'X-CSRF-Token': token }, data });
    for (const server of servers) await server.close();
});

/** Starts the app with a server address and without connection profiles, and opens Connections. */
async function boot(page, source, url, settings = () => {}) {
    await bootApp(page, {
        writes: 'stubbed',
        backend: source.backend,
        settings: (all, answer) => {
            source.use(all, url);
            all.extension_settings.connectionManager = { folders: [], selectedProfile: null, profiles: [] };
            settings(all, answer);
        },
    });
    await openPage(page, 'left:connections');
}

/**
 * Connects to a server with a stored key, and opens Connections.
 * @param {import('@playwright/test').Page} page
 * @param {typeof SOURCES[keyof typeof SOURCES]} source
 * @param {{ url: string, keys: () => string[], clear: () => void }} server
 * @param {{ keys?: [value: string, label: string][], settings?: (settings: any, answer: any) => void }} [options] Stored keys, the active one last
 */
async function connect(page, source, server, { keys = [[CLOUD_KEY, 'Cloud key']], settings = () => {} } = {}) {
    // The first check must not come before the key is stored.
    await boot(page, source, '', settings);
    for (const [value, label] of keys) {
        await page.evaluate(async args => (await import('/scripts/secrets.js')).writeSecret(...args), [source.key, value, label]);
    }
    await typeAddress(page, source, server);
    await expect.poll(() => server.keys()).toEqual([keys.at(-1)[0]]);
    await waitUntilConnected(page);
    server.clear();
}

async function waitUntilConnected(page) {
    await expect(page.locator('html')).toHaveAttribute('data-sb-connection', 'online');
}

const connectButton = (page, source) => page.locator(source.backend === 'openai' ? '#api_button_openai' : '#api_button_textgenerationwebui');

/** Types the address of a server over the one in the field, and presses Connect. */
async function typeAddress(page, source, server) {
    await page.locator(source.field).fill(server.url);
    const before = server.count();
    await connectButton(page, source).click();
    await expect.poll(() => server.count()).toBeGreaterThan(before);
    await waitUntilConnected(page);
}

async function sendMessage(page) {
    await page.evaluate(() => window.SillyTavern.getContext().generateRaw({ prompt: 'hello', systemPrompt: '' }));
}

/** @returns {Promise<string>} Label of the active key, as the key list shows it */
function readActiveKey(page, key) {
    return page.evaluate(async key => (await import('/scripts/secrets.js')).secret_state[key].find(entry => entry.active).label, key);
}

/** Opens the key list of a source, and gives the row of a key. */
async function openKeyRow(page, source, label) {
    await page.locator(`.manage-api-keys[data-key="${source.key}"]:visible`).click();
    return page.locator('dialog[open] .secretKeyManagerItem').filter({ hasText: label });
}

/** Deletes a key in the key list, which stays open. */
async function deleteKey(page, source, label) {
    const row = await openKeyRow(page, source, label);
    await row.locator('.sb-secret-row__menu').click();
    await page.locator('#sb-action-menu [role="menuitem"][data-action="delete-secret"]').click();
    await page.locator('dialog[open] .popup-button-ok.is-destructive').click();
    await expect(row).toHaveCount(0);
}

/** Saves the Custom connection as an endpoint profile, which connects. */
async function saveEndpointProfile(page, server) {
    const before = server.count();
    await page.locator('#save_custom_endpoint').click();
    await expect.poll(() => server.count()).toBeGreaterThan(before);
    await waitUntilConnected(page);
}

const notice = (page, message, server) => toastWithText(page, message).filter({ hasText: server.host });

for (const source of Object.values(SOURCES)) {
    test(`${source.name}: a new server that is typed over another one gets no key, and the other one keeps its own`, async ({ page }) => {
        const cloud = await startCloud();
        const home = await startHome();
        await connect(page, source, cloud);

        await typeAddress(page, source, home);
        await sendMessage(page);
        expect(home.keys()).toEqual(['none']);
        await expect(notice(page, NEW_SERVER, home)).toHaveCount(1);
        expect(await readActiveKey(page, source.key)).toBe('No key');

        await typeAddress(page, source, cloud);
        await sendMessage(page);
        expect(cloud.keys()).toEqual([CLOUD_KEY]);
        await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);

        home.clear();
        await typeAddress(page, source, home);
        expect(home.keys()).toEqual(['none']);
        await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);
    });

    test(`${source.name}: the server gets no key of another server when its own one is deleted`, async ({ page }) => {
        const cloud = await startCloud();
        await connect(page, source, cloud, { keys: [[HOME_KEY, 'Home key'], [CLOUD_KEY, 'Cloud key']] });

        await deleteKey(page, source, 'Cloud key');
        await expect(notice(page, DELETED_KEY, cloud)).toHaveCount(1);
        expect(await readActiveKey(page, source.key)).toBe('No key');

        await page.keyboard.press('Escape');
        const before = cloud.count();
        await connectButton(page, source).click();
        await expect.poll(() => cloud.count()).toBeGreaterThan(before);
        await waitUntilConnected(page);
        await sendMessage(page);
        expect(cloud.keys()).toEqual(['none']);
    });
}

for (const source of [SOURCES.vllm, SOURCES.custom]) {
    test(`${source.name}: a message that is sent right after the address is typed waits until the key of the old server is away`, async ({ page }) => {
        const cloud = await startCloud();
        const home = await startHome();
        await connect(page, source, cloud);
        // A slow answer of the key store, during which the message could overtake the change of the key.
        await page.route(/\/api\/secrets\/(?:write|rotate)$/, async route => {
            await new Promise(resolve => setTimeout(resolve, 1500));
            await route.fallback();
        });

        await page.locator(source.field).fill(home.url);
        await page.locator(source.field).press('Tab');
        await sendMessage(page);

        expect(home.keys()).toEqual(['none']);
        await expect(notice(page, NEW_SERVER, home)).toHaveCount(1);
    });
}

test('the button of the notice uses the old key with the new server, and both servers keep it', async ({ page }) => {
    const cloud = await startCloud();
    const home = await startHome();
    await connect(page, SOURCES.vllm, cloud);
    await typeAddress(page, SOURCES.vllm, home);
    home.clear();

    await showToasts(page);
    await notice(page, NEW_SERVER, home).getByRole('button', { name: 'Use “Cloud key”' }).click();
    await expect.poll(() => home.keys()).toEqual([CLOUD_KEY]);
    await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);

    await typeAddress(page, SOURCES.vllm, cloud);
    await typeAddress(page, SOURCES.vllm, home);
    expect([cloud.keys(), home.keys()]).toEqual([[CLOUD_KEY], [CLOUD_KEY]]);
});

for (const source of [SOURCES.vllm, SOURCES.custom]) {
    test(`${source.name}: the first address that is typed after an update gets no key, also without auto-connect`, async ({ page }) => {
        const cloud = await startCloud();
        const home = await startHome();
        // An older version stored the key, and nothing tells yet which server it is for.
        const { token } = await (await page.request.get('/csrf-token')).json();
        const written = await page.request.post('/api/secrets/write', { headers: { 'X-CSRF-Token': token }, data: { key: source.key, value: CLOUD_KEY, label: 'Cloud key' } });
        storedKeys.push({ key: source.key, id: (await written.json()).id });
        await boot(page, source, cloud.url, all => { all.power_user.auto_connect = false; });

        await typeAddress(page, source, home);
        await sendMessage(page);

        expect(home.keys()).toEqual(['none']);
        await typeAddress(page, source, cloud);
        expect(cloud.keys()).toEqual([CLOUD_KEY]);
    });
}

for (const source of [SOURCES.vllm, SOURCES.custom]) {
    test(`${source.name}: a key that is typed with the address of its server goes there, and nothing is reported`, async ({ page }) => {
        const cloud = await startCloud();
        const home = await startHome();
        await connect(page, source, cloud);

        await page.locator(`#${source.key}`).fill(HOME_KEY);
        await typeAddress(page, source, home);
        await typeAddress(page, source, cloud);
        await typeAddress(page, source, home);

        expect([cloud.keys(), home.keys()]).toEqual([[CLOUD_KEY], [HOME_KEY]]);
        await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);
    });
}

test('another port of the same host keeps the key', async ({ page }) => {
    const cloud = await startCloud();
    const otherPort = await startCloud();
    await connect(page, SOURCES.vllm, cloud);

    await typeAddress(page, SOURCES.vllm, otherPort);

    expect(otherPort.keys()).toEqual([CLOUD_KEY]);
    await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);
});

test('KoboldCpp: a switch from Chat Completion to Text Completion on another server takes no key along', async ({ page }) => {
    const cloud = await startCloud();
    const home = await startHome();
    await connect(page, SOURCES.koboldChat, cloud, { settings: all => text('koboldcpp')(all, home.url) });

    await page.evaluate(() => window.$('#main_api').val('textgenerationwebui').trigger('change'));
    await connectButton(page, SOURCES.koboldText).click();
    await expect.poll(() => home.count()).toBeGreaterThan(0);
    await waitUntilConnected(page);

    expect(home.keys()).toEqual(['none']);
    await expect(notice(page, NEW_SERVER, home)).toHaveCount(1);
});

test('Custom: a preset that brings its server gets no key of the other server', async ({ page }) => {
    const cloud = await startCloud();
    const home = await startHome();
    await connect(page, SOURCES.custom, cloud, {
        settings: (all, answer) => {
            all.oai_settings.bind_preset_to_connection = true;
            answer.openai_settings.push(JSON.stringify({ ...JSON.parse(answer.openai_settings[0]), chat_completion_source: 'custom', custom_url: home.url, custom_model: 'local-model' }));
            answer.openai_setting_names.push('Home preset');
        },
    });

    await page.evaluate(() => {
        const select = document.querySelector('#settings_preset_openai');
        select.value = [...select.options].find(option => option.textContent.trim() === 'Home preset').value;
        window.$(select).trigger('change');
    });
    await expect.poll(() => home.count()).toBeGreaterThan(0);
    await waitUntilConnected(page);
    await sendMessage(page);

    expect(home.keys()).toEqual(['none']);
});

test('Custom: an address that is typed over the one of an endpoint profile gets no key of the profile, also after Save', async ({ page }) => {
    const cloud = await startCloud();
    const home = await startHome();
    await connect(page, SOURCES.custom, cloud);
    await page.getByRole('button', { name: 'Custom Endpoint Profiles' }).click();
    await page.locator('#custom_endpoint_preset_name').fill('Cloud endpoint');
    await saveEndpointProfile(page, cloud);

    await typeAddress(page, SOURCES.custom, home);
    await sendMessage(page);
    // A request that names no key gets the active one, so at the address of the profile that is the key of the profile.
    await typeAddress(page, SOURCES.custom, cloud);
    expect(await readActiveKey(page, SOURCES.custom.key)).toBe('Cloud key');
    await typeAddress(page, SOURCES.custom, home);
    expect(await readActiveKey(page, SOURCES.custom.key)).toBe('No key');
    await saveEndpointProfile(page, home);
    await sendMessage(page);

    expect(home.keys()).toEqual(['none']);
    await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);
});

for (const { title, choose } of [
    {
        title: 'the button of the notice',
        choose: async page => {
            await showToasts(page);
            await toastWithText(page, NEW_SERVER).getByRole('button', { name: 'Use “Cloud key”' }).click();
        },
    },
    { title: 'the key list', choose: async page => (await openKeyRow(page, SOURCES.custom, 'Cloud key')).click() },
]) {
    test(`Custom: an endpoint profile that is saved with a new address gets the key that the user chooses in ${title}`, async ({ page }) => {
        const cloud = await startCloud();
        const home = await startHome();
        await connect(page, SOURCES.custom, cloud);
        await page.getByRole('button', { name: 'Custom Endpoint Profiles' }).click();
        await page.locator('#custom_endpoint_preset_name').fill('My endpoint');
        await saveEndpointProfile(page, cloud);

        // The press of Save is what ends the typing, so the notice comes during the save.
        await page.locator(SOURCES.custom.field).fill(home.url);
        await saveEndpointProfile(page, home);
        expect(home.keys()).toEqual(['none']);
        await expect(notice(page, NEW_SERVER, home)).toHaveCount(1);
        home.clear();

        await choose(page);
        await expect.poll(() => home.keys()).toEqual([CLOUD_KEY]);
        await waitUntilConnected(page);
        await sendMessage(page);
        expect(home.keys()).toEqual([CLOUD_KEY]);
        await expect(toastWithText(page, NEW_SERVER)).toHaveCount(0);
    });
}

test('Custom: an endpoint profile that is saved under another name with a typed key gives that key to the new one only', async ({ page }) => {
    const cloud = await startCloud();
    const home = await startHome();
    await connect(page, SOURCES.custom, cloud);
    await page.getByRole('button', { name: 'Custom Endpoint Profiles' }).click();
    await page.locator('#custom_endpoint_preset_name').fill('Without a key');
    await page.locator(SOURCES.custom.field).fill(home.url);
    await saveEndpointProfile(page, home);

    await page.locator('#custom_endpoint_preset_name').fill('With a key');
    await page.locator('#api_key_custom').fill(HOME_KEY);
    await saveEndpointProfile(page, home);
    await expect.poll(() => home.keys()).toEqual(['none', HOME_KEY]);

    home.clear();
    await page.locator('#custom_endpoint_preset').selectOption('Without a key');
    await expect.poll(() => home.keys()).toEqual(['none']);
});

for (const source of [SOURCES.vllm, SOURCES.custom]) {
    test(`${source.name}: a script that leaves a profile and returns while an address is typed does not send it the old key`, async ({ page }) => {
        const cloud = await startCloud();
        const home = await startHome();
        const other = await startServer(['127.0.0.3', '::1']);
        const isText = source.backend === 'textgenerationwebui';
        const profile = (id, url) => ({ id, name: `Profile ${id}`, mode: isText ? 'tc' : 'cc', api: isText ? 'vllm' : 'custom', exclude: [], folderId: null, fav: false, 'api-url': url, model: 'local-model' });
        await connect(page, source, cloud, {
            settings: all => { all.extension_settings.connectionManager = { folders: [], selectedProfile: 'a', profiles: [profile('a', cloud.url), profile('b', other.url)] }; },
        });

        // The field keeps the focus, so nothing says that the address is complete.
        await page.locator(source.field).fill(home.url);
        for (const name of ['Profile b', 'Profile a']) {
            await page.evaluate(async name => (await import('/scripts/slash-commands.js')).executeSlashCommandsWithOptions(`/profile await=true ${name}`), name);
        }

        await expect(page.locator(source.field)).toHaveValue(home.url);
        await expect.poll(() => home.keys()).toEqual(['none']);
    });
}

test('Custom: a key that is chosen after the one of an endpoint profile was deleted goes to its server', async ({ page }) => {
    const cloud = await startCloud();
    await connect(page, SOURCES.custom, cloud, { keys: [[HOME_KEY, 'Home key'], [CLOUD_KEY, 'Cloud key']] });
    await page.getByRole('button', { name: 'Custom Endpoint Profiles' }).click();
    await page.locator('#custom_endpoint_preset_name').fill('Cloud endpoint');
    await saveEndpointProfile(page, cloud);
    cloud.clear();

    await deleteKey(page, SOURCES.custom, 'Cloud key');
    await expect(notice(page, DELETED_KEY, cloud)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await sendMessage(page);
    expect(cloud.keys()).toEqual(['none']);
    cloud.clear();

    await (await openKeyRow(page, SOURCES.custom, 'Home key')).click();
    await expect.poll(() => cloud.keys()).toEqual([HOME_KEY]);
    await expect(toastWithText(page, DELETED_KEY)).toHaveCount(0);
});

test('/api-url brings no key of the other server along', async ({ page }) => {
    const cloud = await startCloud();
    const home = await startHome();
    await connect(page, SOURCES.vllm, cloud);

    await page.evaluate(async url => (await import('/scripts/slash-commands/SlashCommandParser.js')).SlashCommandParser.commands['api-url'].callback({ connect: 'false' }, url), home.url);
    await expect.poll(() => readActiveKey(page, SOURCES.vllm.key)).toBe('No key');
    await sendMessage(page);

    expect(home.keys()).toEqual(['none']);
});
