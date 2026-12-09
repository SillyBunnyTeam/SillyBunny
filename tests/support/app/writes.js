import { gunzipSync } from 'node:zlib';
import { appendFileSync } from 'node:fs';
import { isolateConversations } from '../../helpers/conversation-isolation.js';
import { fetchBodyOrSkip } from '../../helpers/route-fetch.js';

/*
 * Internal to `boot.js`: the answers that `bootApp(page, { writes: 'stubbed' })` gives to every request that would write
 * to the data root of the run. A test may register a route of its own after boot; the last route registered answers first.
 */

const stubbedPages = new WeakSet();

/**
 * Whether the page was booted with `writes: 'stubbed'`. Its settings saves then cannot reach the settings conflict prompt,
 * and Welcome stays closed.
 * @param {import('@playwright/test').Page} page
 */
export const hasStubbedWrites = page => stubbedPages.has(page);

function auditSettings(titlePath, event) {
    if (!process.env.SILLYBUNNY_SETTINGS_AUDIT) return;
    appendFileSync(process.env.SILLYBUNNY_SETTINGS_AUDIT, `${JSON.stringify({ test: titlePath, ...event })}\n`);
}

function readPayload(request) {
    const buffer = request.headers()['content-encoding'] === 'gzip'
        ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer();
    return JSON.parse(buffer.toString());
}

/** The headers of a request that is sent again with a new body. */
function headersForNewBody(request) {
    const headers = { ...request.headers() };
    delete headers['content-encoding'];
    delete headers['content-length'];
    return headers;
}

/**
 * Answers the writes of a page without sending them to the server.
 * @param {import('@playwright/test').Page} page
 * @param {{ conversationPrefix?: string, titlePath?: string[] }} [options] `conversationPrefix` is shared by the pages of
 *   one spec that must see each other's conversations. `titlePath` names the test in the settings audit log.
 */
export async function stubWrites(page, { conversationPrefix, titlePath = [] } = {}) {
    // The context route also covers popups and requests that are made while a page's routes are being removed.
    await page.context().route('**/api/settings/save', route => {
        auditSettings(titlePath, { kind: 'context-stub', method: route.request().method() });
        const payload = readPayload(route.request());
        return route.fulfill({ json: { result: 'ok', version: payload._version + 1 } });
    });
    page.on('response', async response => {
        if (new URL(response.url()).pathname !== '/api/settings/save') return;
        const server = await response.serverAddr().catch(() => null);
        auditSettings(titlePath, { kind: 'settings-response', server, status: response.status() });
    });
    await page.route('**/api/settings/save', route => {
        const payload = readPayload(route.request());
        return route.fulfill({ json: { result: 'ok', version: payload._version + 1 } });
    });
    // Conversations are kept on the server, which other specs share, so this page gets conversations of its own.
    await isolateConversations(page, conversationPrefix);
    await page.route(/\/api\/chats\/(?:group\/)?get$/, async route => {
        const request = route.request();
        const payload = readPayload(request);
        if (!payload.allow_create) return route.continue();
        // A chat read with allow_create can write a new file; only probe without creation.
        const fetched = await fetchBodyOrSkip(route, response => response.body(), { headers: headersForNewBody(request), postData: { ...payload, allow_create: false } });
        if (!fetched) return;
        const { response, body } = fetched;
        return response.status() === 404 ? route.fulfill({ json: [] }) : route.fulfill({ response, body });
    });
    await page.route(/\/api\/chats\/(?:group\/)?(?:save|delete|rename)$/, route => route.fulfill({ json: {} }));
    await page.route(/\/api\/stats\/(?:update|recreate)$/, route => route.fulfill({ json: {} }));
    await page.route(/\/api\/(?:characters|groups)\/(?:edit[^/]*|save[^/]*|merge-attributes)$/, route => route.fulfill({ body: 'ok' }));
    await page.route(/\/api\/(?:characters|groups)\/(?:create|delete|rename|duplicate)$/, route => route.abort());
    // The real route records the chat in entity-last-chat.json on the data root. It answers sendStatus(200).
    await page.route('**/api/characters/last-chat', route => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'OK' }));
    await page.route('**/api/presets/save', route => route.fulfill({ json: { name: readPayload(route.request())?.name ?? '' } }));
    await page.route('**/api/presets/delete', route => route.fulfill({ body: 'OK' }));
    await page.route('**/api/presets/restore-defaults', route => route.fulfill({ json: { ok: true, restored: [], failed: [] } }));
    await page.route('**/api/presets/restore', async route => {
        const request = route.request();
        const payload = readPayload(request);
        if (payload.clearTombstone !== true) return route.continue();
        // clearTombstone deletes a tombstone file; read the default preset without it.
        const fetched = await fetchBodyOrSkip(route, response => response.body(), { headers: headersForNewBody(request), postData: { ...payload, clearTombstone: false } });
        if (!fetched) return;
        return route.fulfill({ response: fetched.response, body: fetched.body });
    });
    // Key status tests mock /api/secrets/read instead of storing keys.
    await page.route('**/api/secrets/write', route => route.fulfill({ json: { id: 'sb-qa-stub' } }));
    await page.route(/\/api\/secrets\/(?:delete|rotate|rename)$/, route => route.fulfill({ status: 204 }));
    await page.route(/\/api\/in-chat-agents\/(?:save|delete|groups\/save|groups\/delete)$/, route => route.fulfill({ body: 'OK' }));
    // The safety defaults hide toasts so that none covers the page under test. `showToasts()` in `helpers/maintainer-server.js` shows them again.
    await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style');
            style.textContent = 'html:not([data-qa-show-toasts]) :is(#toast-container, #sb-toast-overlay) { display: none !important; }';
            document.head.append(style);
        }, { once: true });
    });
    stubbedPages.add(page);
}
