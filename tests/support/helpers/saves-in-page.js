import { gunzipSync } from 'node:zlib';
import { fetchJsonOrSkip } from './route-fetch.js';

function readPayload(request) {
    const buffer = request.postDataBuffer();
    return JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString());
}

/**
 * Keeps what a spec saves in memory and gives it back on the next read, so a spec that saves settings, Chat Completion
 * presets and keys, then reloads or reads them again, works without a write to the server. The routes answer before the
 * stubs of `bootApp(page, { writes: 'stubbed' })`, which still answer every other write.
 *
 * The settings read is not a route of its own: pass `kept.replay` to `bootApp()` as (or in the list of) `settings`, so that
 * what was saved is the state of every later boot and reload.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ settings: Record<string, any> | null, presets: Map<string, Record<string, any>>, secrets: Map<string, object[]>, replay: (settings: Record<string, any>, answer: Record<string, any>) => void }>}
 *   What the page saved: the settings object, the presets by name, and the key state by secret key; and the settings patch
 *   that puts them back into the answer of a settings read. It changes nothing until the page has saved something.
 */
export async function keepSavesInPage(page) {
    let version = 0;
    const kept = {
        settings: null,
        presets: new Map(),
        secrets: new Map(),
        replay(settings, answer) {
            if (kept.settings) {
                // The settings object of the answer is edited in place, so it takes the saved one key by key.
                for (const key of Object.keys(settings)) delete settings[key];
                Object.assign(settings, kept.settings, { _version: version });
            }
            for (const [name, preset] of kept.presets) {
                // The server sends each preset as the text of its file.
                const index = answer.openai_setting_names.indexOf(name);
                if (index >= 0) {
                    answer.openai_settings[index] = JSON.stringify(preset);
                } else {
                    answer.openai_setting_names.push(name);
                    answer.openai_settings.push(JSON.stringify(preset));
                }
            }
        },
    };

    await page.route('**/api/settings/save', (route) => {
        kept.settings = readPayload(route.request());
        version = (kept.settings._version ?? version) + 1;
        return route.fulfill({ json: { result: 'ok', version } });
    });
    await page.route('**/api/presets/save', (route) => {
        const { apiId, name, preset } = readPayload(route.request());
        if (apiId === 'openai') kept.presets.set(name, preset);
        return route.fulfill({ json: { name } });
    });
    await page.route('**/api/secrets/write', (route) => {
        const { key, value, label } = readPayload(route.request());
        const id = `kept-${kept.secrets.size + 1}`;
        kept.secrets.set(key, [{ id, value: '*'.repeat(String(value).length), label, active: true }]);
        return route.fulfill({ json: { id } });
    });
    await page.route('**/api/secrets/read', async (route) => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;
        return route.fulfill({ json: { ...data, ...Object.fromEntries(kept.secrets) } });
    });
    return kept;
}
