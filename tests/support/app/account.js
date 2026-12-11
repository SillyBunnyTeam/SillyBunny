/*
 * Internal to `boot.js` and `writes.js`: gives back the settings of the account of the worker that decide how the app behaves, as
 * a spec of real writes found them.
 *
 * A worker keeps one account for every spec that it runs, and a stubbed boot loads that account. A spec that lets its saves reach
 * the server (to reload what it saved, for example) leaves them there, and so does the app, which writes the operating system's
 * reduced motion preference into `reduced_motion` with a save. The next spec of the worker then starts with another backend or
 * another motion setting, and which spec that is depends on how the run was split into shards.
 *
 * Only these settings are given back. The rest of the account is state that the app builds as it starts (the first run, the
 * extensions' own settings, the seen flags), and specs rely on it being there: an account that is reset to its first boot makes
 * the next spec meet that start-up again, and the extensions then raise their own toasts.
 */

/** The paths, in the settings, of what a spec leaves behind that changes the behaviour of the next spec's page. */
const SWITCHES = Object.freeze([
    // The backend decides which tokenizer counts a chat (a temporary chat posts `/api/tokenizers/llama/encode` for a text backend).
    ['main_api'],
    // The stored flag wins over a media preference of "no preference", so a spec of motion finds `body.reduced-motion`.
    ['power_user', 'reduced_motion'],
]);

/**
 * The switches as the first answer of the boot held them, by context.
 * @type {WeakMap<import('@playwright/test').BrowserContext, string>}
 */
const found = new WeakMap();

/**
 * Keeps the settings of the answer, if the context has none yet. A later answer of the same context (a reload) holds what the
 * spec saved, and a second context has its own copy.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} settingsText The `settings` text of an answer of `/api/settings/get`.
 */
export function rememberAccount(context, settingsText) {
    if (!found.has(context)) found.set(context, settingsText);
}

const valueAt = (settings, path) => path.reduce((node, key) => node?.[key], settings);

/** Sets the value at the path, and removes the key when the value is `undefined`. */
function setValueAt(settings, path, value) {
    const parent = path.slice(0, -1).reduce((node, key) => (node[key] ??= {}), settings);
    const key = path.at(-1);
    if (value === undefined) delete parent[key];
    else parent[key] = value;
}

/**
 * Saves the settings that the server holds now with the switches that the first answer held, when a switch differs. The save
 * carries the version that the server holds, which its route asks for. A context that remembered nothing is left alone. The
 * context's own request client does it, because it needs no route of the test and the context is offline then.
 * @param {import('@playwright/test').BrowserContext} context
 */
export async function resetAccount(context) {
    const text = found.get(context);
    if (text === undefined) return;
    // A second close of the context finds nothing to give back, and its request client is gone.
    found.delete(context);
    const { token } = await (await context.request.get('/csrf-token')).json();
    const headers = { 'X-CSRF-Token': token };
    const read = await context.request.post('/api/settings/get', { headers, data: {} });
    const current = JSON.parse((await read.json()).settings);
    const original = JSON.parse(text);
    const changed = SWITCHES.filter(path => valueAt(current, path) !== valueAt(original, path));
    if (!changed.length) return;
    for (const path of changed) setValueAt(current, path, valueAt(original, path));
    const saved = await context.request.post('/api/settings/save', { headers, data: current });
    if (!saved.ok()) {
        throw new Error(`The settings of the account could not be given back after the test: ${saved.status()} ${await saved.text()}`);
    }
}
