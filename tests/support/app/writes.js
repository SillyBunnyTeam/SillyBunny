import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { appendFileSync } from 'node:fs';
import { isolateConversations } from '../../helpers/conversation-isolation.js';
import { fetchBodyOrSkip } from '../../helpers/route-fetch.js';

/*
 * Internal to `boot.js`: the answers that `bootApp(page, { writes: 'stubbed' })` gives to every request that would write
 * to the data root of the run.
 *
 * They are routes of the browser context, and Playwright asks the routes of a page before those of its context. A route
 * that a spec registers on its page therefore answers first, whether the spec registers it before the boot or after it, and
 * `route.fallback()` hands the request on to the answers below. A spec can replace one answer without the order of its calls
 * mattering.
 */

const stubbedPages = new WeakSet();

/**
 * The prefix of the conversations of each context. The pages of one context belong to one spec, and a spec lets one page
 * close a conversation and another open it, so they share the prefix. A new context gets a new one.
 * @type {WeakMap<import('@playwright/test').BrowserContext, string>}
 */
const conversationPrefixes = new WeakMap();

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
 * @param {{ titlePath?: string[] }} [options] `titlePath` names the test in the settings audit log.
 */
export async function stubWrites(page, { titlePath = [] } = {}) {
    // A context route also covers popups and requests that are made while a page's routes are being removed.
    const context = page.context();
    await context.route('**/api/settings/save', route => {
        auditSettings(titlePath, { kind: 'context-stub', method: route.request().method() });
        const payload = readPayload(route.request());
        return route.fulfill({ json: { result: 'ok', version: payload._version + 1 } });
    });
    page.on('response', async response => {
        if (new URL(response.url()).pathname !== '/api/settings/save') return;
        const server = await response.serverAddr().catch(() => null);
        auditSettings(titlePath, { kind: 'settings-response', server, status: response.status() });
    });
    // Conversations are kept on the server, which other specs share, so this context gets conversations of its own.
    if (!conversationPrefixes.has(context)) conversationPrefixes.set(context, `qa-${randomUUID().slice(0, 8)}-`);
    await isolateConversations(context, conversationPrefixes.get(context));
    await context.route(/\/api\/chats\/(?:group\/)?get$/, async route => {
        const request = route.request();
        const payload = readPayload(request);
        if (!payload.allow_create) return route.continue();
        // A chat read with allow_create can write a new file; only probe without creation.
        const fetched = await fetchBodyOrSkip(route, response => response.body(), { headers: headersForNewBody(request), postData: { ...payload, allow_create: false } });
        if (!fetched) return;
        const { response, body } = fetched;
        return response.status() === 404 ? route.fulfill({ json: [] }) : route.fulfill({ response, body });
    });
    await context.route(/\/api\/chats\/(?:group\/)?(?:save|delete|rename)$/, route => route.fulfill({ json: {} }));
    await context.route(/\/api\/stats\/(?:update|recreate)$/, route => route.fulfill({ json: {} }));
    await context.route(/\/api\/(?:characters|groups)\/(?:edit[^/]*|save[^/]*|merge-attributes)$/, route => route.fulfill({ body: 'ok' }));
    await context.route(/\/api\/(?:characters|groups)\/(?:create|delete|rename|duplicate)$/, route => route.abort());
    // The real route records the chat in entity-last-chat.json on the data root. It answers sendStatus(200).
    await context.route('**/api/characters/last-chat', route => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'OK' }));
    await context.route('**/api/presets/save', route => route.fulfill({ json: { name: readPayload(route.request())?.name ?? '' } }));
    await context.route('**/api/presets/delete', route => route.fulfill({ body: 'OK' }));
    await context.route('**/api/presets/restore-defaults', route => route.fulfill({ json: { ok: true, restored: [], failed: [] } }));
    await context.route('**/api/presets/restore', async route => {
        const request = route.request();
        const payload = readPayload(request);
        if (payload.clearTombstone !== true) return route.continue();
        // clearTombstone deletes a tombstone file; read the default preset without it.
        const fetched = await fetchBodyOrSkip(route, response => response.body(), { headers: headersForNewBody(request), postData: { ...payload, clearTombstone: false } });
        if (!fetched) return;
        return route.fulfill({ response: fetched.response, body: fetched.body });
    });
    // Key status tests mock /api/secrets/read instead of storing keys.
    await context.route('**/api/secrets/write', route => route.fulfill({ json: { id: 'sb-qa-stub' } }));
    await context.route(/\/api\/secrets\/(?:delete|rotate|rename)$/, route => route.fulfill({ status: 204 }));
    await context.route(/\/api\/in-chat-agents\/(?:save|delete|groups\/save|groups\/delete)$/, route => route.fulfill({ body: 'OK' }));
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
