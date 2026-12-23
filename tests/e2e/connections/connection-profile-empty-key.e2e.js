import http from 'node:http';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { fetchBodyOrSkip } from '../../support/helpers/route-fetch.js';

// A Custom server that needs no key has an empty stored key, and a connection profile captures the ID of that key. SillyBunny's
// server decides whether a captured key can be used, so these tests run against its real key store, with a provider that records
// what it receives.
test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

const KEY = 'api_key_custom';
const PROFILE = 'Local server';
const REPLY = 'Hello from the local server';
const OTHER_KEY = 'key-of-another-server';

/** @type {{ url: string, requests: { path: string, authorization?: string }[], close: () => Promise<void> }} */
let provider;
/** @type {string[]} */
let storedKeyIds;

async function startProvider() {
    const requests = [];
    const server = http.createServer((request, response) => {
        requests.push({ path: request.url, authorization: request.headers.authorization });
        request.resume();
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(request.url.endsWith('/models')
            ? { data: [{ id: 'local-model' }] }
            : { choices: [{ message: { role: 'assistant', content: REPLY }, finish_reason: 'stop' }] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

test.beforeEach(async ({ page }) => {
    provider = await startProvider();
    storedKeyIds = [];
    // Of all writes, only the new keys reach the server.
    await page.route('**/api/secrets/write', async route => {
        const saved = await fetchBodyOrSkip(route, response => response.json());
        if (!saved) return;
        storedKeyIds.push(saved.body.id);
        await route.fulfill({ response: saved.response, json: saved.body });
    });
    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings: settings => {
            const none = { name: 'None', url: '', key: '', model: '' };
            Object.assign(settings.oai_settings, { chat_completion_source: 'custom', custom_url: '', custom_model: 'local-model' });
            delete settings.oai_settings.custom_provider_state;
            settings.custom_endpoint_presets = [none];
            settings.selected_custom_endpoint_preset = none;
            settings.extension_settings.connectionManager = { folders: [], selectedProfile: null, profiles: [] };
        },
    });
    await openPage(page, 'left:connections');
});

test.afterEach(async ({ page }) => {
    const { token } = await (await page.request.get('/csrf-token')).json();
    for (const id of storedKeyIds) {
        const response = await page.request.post('/api/secrets/delete', { headers: { 'X-CSRF-Token': token }, data: { key: KEY, id } });
        expect(response.ok()).toBe(true);
    }
    await provider.close();
});

/** Stores a key as the key manager does. */
async function storeKey(page, value, label) {
    await page.evaluate(async ({ key, value, label }) => (await import('/scripts/secrets.js')).writeSecret(key, value, label, { allowEmpty: true }), { key: KEY, value, label });
}

async function readConnection(page) {
    return page.evaluate(async key => {
        const { online_status } = await import('/script.js');
        const { oai_settings } = await import('/scripts/openai.js');
        const { secret_state } = await import('/scripts/secrets.js');
        const { extension_settings } = await import('/scripts/extensions.js');
        const { profiles, selectedProfile } = extension_settings.connectionManager;
        return {
            status: online_status,
            error: document.querySelector('#custom_provider_error').textContent,
            activeKey: secret_state[key]?.find(secret => secret.active)?.id,
            captured: profiles[0]?.['custom-connection'].credential,
            profile: profiles.find(profile => profile.id === selectedProfile)?.name ?? '',
            credential: oai_settings.custom_provider_state?.active?.credential ?? null,
        };
    }, KEY);
}

for (const { title, connect } of [
    {
        title: 'an endpoint profile without an API key',
        connect: async page => {
            await page.locator('#custom_api_url_text').fill(provider.url);
            await page.getByRole('button', { name: 'Custom Endpoint Profiles' }).click();
            await page.locator('#custom_endpoint_preset_name').fill('Local endpoint');
            await page.locator('#save_custom_endpoint').click();
        },
    },
    {
        title: 'an empty key from the key manager',
        connect: async page => {
            await storeKey(page, '', 'Empty');
            await page.locator('#custom_api_url_text').fill(provider.url);
            await page.locator('#api_button_openai').click();
        },
    },
]) {
    test(`a connection profile of ${title} connects and gets no key`, async ({ page }) => {
        // Save gives the active key to an endpoint profile without one, and the cleanup would make another key active.
        expect((await readConnection(page)).activeKey, 'the account must have no Custom key').toBeUndefined();
        await connect(page);
        await expect.poll(() => provider.requests.length).toBeGreaterThan(0);
        await page.evaluate(async name => (await import('/scripts/slash-commands/SlashCommandParser.js')).SlashCommandParser.commands['profile-create'].callback({}, name), PROFILE);
        const captured = { mode: 'legacy-custom', id: storedKeyIds[0] };
        await expect.poll(() => readConnection(page)).toMatchObject({ profile: PROFILE, captured, credential: null });
        await page.locator('.sb-connections-profile .ds-profile-row .ds-select-row__trigger').click();
        await page.locator('.sb-picker:visible, .sb-picker-sheet:visible').last().getByRole('option', { name: 'None', exact: true }).click();
        // The key of another server is the active one now, and a request that names no key gets the active key.
        await storeKey(page, OTHER_KEY, 'Another server');
        await expect.poll(() => readConnection(page)).toMatchObject({ profile: '', activeKey: storedKeyIds[1] });
        provider.requests.length = 0;

        await page.locator('.sb-connections-profile .ds-profile-row .ds-select-row__trigger').click();
        await page.locator('.sb-picker:visible, .sb-picker-sheet:visible').last().getByRole('option', { name: PROFILE, exact: true }).click();
        await expect.poll(() => readConnection(page), { timeout: 15_000 }).toMatchObject({ profile: PROFILE, credential: captured, status: 'Valid', error: '' });
        const reply = await page.evaluate(() => window.SillyTavern.getContext().generateRaw({ prompt: 'Hello', systemPrompt: '' }));

        expect(reply).toBe(REPLY);
        await expect.poll(() => provider.requests.map(({ path }) => path)).toEqual(expect.arrayContaining(['/v1/models', '/v1/chat/completions']));
        expect(provider.requests.filter(({ authorization }) => authorization !== undefined)).toEqual([]);
    });
}
