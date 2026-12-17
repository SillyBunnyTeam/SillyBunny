import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { appendFileSync } from 'node:fs';
import { isolateConversations } from '../helpers/conversation-isolation.js';
import { fetchBodyOrSkip } from '../helpers/route-fetch.js';
import { resetAccount } from './account.js';

/*
 * Internal to `boot.js`: the answers that `bootApp(page, { writes: 'stubbed' })` gives to every request that would write
 * to the data root of the run.
 *
 * They are routes of the browser context, and Playwright asks the routes of a page before those of its context. A route
 * that a spec registers on its page therefore answers first, whether the spec registers it before the boot or after it, and
 * `route.fallback()` hands the request on to the answers below. A spec can replace one answer without the order of its calls
 * mattering.
 *
 * A route that ends in `route.continue()` does not hand on: the request goes to the server and skips the stubs. A page of
 * stubbed writes therefore watches its context, and a write that the server answered is held against the test that made it
 * (see `guardWrites()` and `ESCAPED_WRITE`). A write that falls due after the test, when the routes no longer answer, is cut
 * off by the context going offline as its close begins (see `cutNetworkAtClose()`).
 */

/**
 * What a write that reaches the server does to the test: `'fail'` fails the test that made the request, `'report'` adds an
 * annotation `write-escape` to it and prints the request. The default is `'fail'`. `SILLYBUNNY_WRITE_ESCAPES=report` turns one run
 * into an audit, which lists every escape of the run in its report (the `write-escape` annotations) and fails none of them; the
 * proof of this guard in `tests/e2e/ci/support-modules.e2e.js` uses it too.
 * @type {'fail' | 'report'}
 */
const ESCAPED_WRITE = 'fail';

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
 * The answers of `stubWrites()`, in the order that Playwright asks them (the last registered first). A request that matches
 * `pattern` is a write that must not reach the server. `isWrite` is for a route that also serves reads: it names the
 * payloads that write, and the answer reads the others through.
 * @param {string[]} titlePath
 * @returns {{ pattern: RegExp, answer: (route: import('@playwright/test').Route) => unknown, isWrite?: (payload: any) => boolean }[]}
 */
const writeStubs = titlePath => [
    {
        pattern: /\/api\/settings\/save$/,
        answer: (route) => {
            auditSettings(titlePath, { kind: 'context-stub', method: route.request().method() });
            const payload = readPayload(route.request());
            return route.fulfill({ json: { result: 'ok', version: payload._version + 1 } });
        },
    },
    {
        pattern: /\/api\/chats\/(?:group\/)?get$/,
        // A chat read with allow_create can write a new file; only probe without creation.
        isWrite: payload => Boolean(payload.allow_create),
        answer: async (route) => {
            const request = route.request();
            const payload = readPayload(request);
            if (!payload.allow_create) return route.fallback();
            const fetched = await fetchBodyOrSkip(route, response => response.body(), { headers: headersForNewBody(request), postData: { ...payload, allow_create: false } });
            if (!fetched) return;
            const { response, body } = fetched;
            return response.status() === 404 ? route.fulfill({ json: [] }) : route.fulfill({ response, body });
        },
    },
    { pattern: /\/api\/chats\/(?:group\/)?(?:save|delete|rename)$/, answer: route => route.fulfill({ json: {} }) },
    { pattern: /\/api\/stats\/(?:update|recreate)$/, answer: route => route.fulfill({ json: {} }) },
    { pattern: /\/api\/(?:characters|groups)\/(?:edit[^/]*|save[^/]*|merge-attributes)$/, answer: route => route.fulfill({ body: 'ok' }) },
    { pattern: /\/api\/(?:characters|groups)\/(?:create|delete|rename|duplicate)$/, answer: route => route.abort() },
    // The real route records the chat in entity-last-chat.json on the data root. It answers sendStatus(200).
    { pattern: /\/api\/characters\/last-chat$/, answer: route => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'OK' }) },
    { pattern: /\/api\/presets\/save$/, answer: route => route.fulfill({ json: { name: readPayload(route.request())?.name ?? '' } }) },
    { pattern: /\/api\/presets\/delete$/, answer: route => route.fulfill({ body: 'OK' }) },
    { pattern: /\/api\/presets\/restore-defaults$/, answer: route => route.fulfill({ json: { ok: true, restored: [], failed: [] } }) },
    {
        pattern: /\/api\/presets\/restore$/,
        isWrite: payload => payload.clearTombstone === true,
        answer: async (route) => {
            const request = route.request();
            const payload = readPayload(request);
            if (payload.clearTombstone !== true) return route.fallback();
            // clearTombstone deletes a tombstone file; read the default preset without it.
            const fetched = await fetchBodyOrSkip(route, response => response.body(), { headers: headersForNewBody(request), postData: { ...payload, clearTombstone: false } });
            if (!fetched) return;
            return route.fulfill({ response: fetched.response, body: fetched.body });
        },
    },
    // Key status tests mock /api/secrets/read instead of storing keys.
    { pattern: /\/api\/secrets\/write$/, answer: route => route.fulfill({ json: { id: 'sb-qa-stub' } }) },
    { pattern: /\/api\/secrets\/(?:delete|rotate|rename)$/, answer: route => route.fulfill({ status: 204 }) },
    { pattern: /\/api\/in-chat-agents\/(?:save|delete|groups\/save|groups\/delete)$/, answer: route => route.fulfill({ body: 'OK' }) },
];

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The escapes that a context has reported, so that a write that repeats (an autosave) is reported once. */
const reportedEscapes = new WeakMap();

const escapeMatcher = expect.extend({
    toHaveReachedNoServer: (_received, message) => ({ pass: false, message: () => message, name: 'toHaveReachedNoServer' }),
});

/** Says that a write reached the server, as `ESCAPED_WRITE` says: it fails the running test or only annotates it. */
function reportEscape(request) {
    const { pathname } = new URL(request.url());
    const message = `${request.method()} ${pathname} reached the server, but this page asked for stubbed writes. A route of the test that ends in route.continue() skips the stubs: end it in route.fallback(), or boot with writes: 'real' if the request is meant to be real.`;
    let info;
    try {
        info = test.info();
    } catch {
        // Outside a test (a global setup) nothing can fail.
        console.error(`[write-escape] ${message}`);
        return;
    }
    if ((process.env.SILLYBUNNY_WRITE_ESCAPES ?? ESCAPED_WRITE) === 'report') {
        info.annotations.push({ type: 'write-escape', description: message });
        console.warn(`[write-escape] ${info.titlePath.join(' > ')}: ${message}`);
        return;
    }
    // A soft expectation keeps the test running and names the test that was running when the response came, also during its teardown.
    escapeMatcher.soft(null).toHaveReachedNoServer(message);
}

/**
 * Holds a write of the stub list that the server answered against the test that made it (see `ESCAPED_WRITE`). A response that a route fulfilled has no
 * server address, so this holds for every way past the stubs: a page route that ends in `continue()`, a route of a popup, a
 * service worker that fetches. It does not see a request that is still in flight when the context closes (the cut of
 * `cutNetworkAtClose()` stops that one), or one that a route sends with `route.fetch()` or a test sends with `page.request`,
 * because those are not requests of the browser.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {ReturnType<typeof writeStubs>} stubs
 */
function guardWrites(context, stubs) {
    if (reportedEscapes.has(context)) return;
    const reported = new Set();
    reportedEscapes.set(context, reported);
    context.on('response', (response) => {
        const request = response.request();
        if (READ_METHODS.has(request.method())) return;
        const stub = stubs.find(({ pattern }) => pattern.test(request.url()));
        if (!stub || (stub.isWrite && !stub.isWrite(safePayload(request)))) return;
        response.serverAddr().then((address) => {
            const key = `${request.method()} ${new URL(request.url()).pathname}`;
            if (!address || reported.has(key)) return;
            reported.add(key);
            reportEscape(request);
        }, () => {});
    });
}

const cutContexts = new WeakSet();

/**
 * Cuts the network of the context when its close begins, so that a save that falls due after the test cannot reach the server.
 * `bootApp()` does it for each context that it boots, with real writes as well: a spec that answers its own saves with a route
 * of the page needs the cut as much as one of stubbed writes does.
 *
 * The app saves its settings from a debounce timer, so the save of a test's last change is often on its way as the test ends.
 * From the first call of `context.close()` Playwright answers no request with a route of the test, page route or context route,
 * and leaves the request pending until the page is gone. Chromium and Firefox drop the save of the app with the page; WebKit
 * sends it to the server, with the whole state of the page. No stub can be asked then, and no test is running to be told, so
 * the context goes offline while the stubs still answer. Playwright calls `context.close()` right after the test and its hooks, and a spec that makes its
 * own context calls it too, so the call is the one place that every test passes. Nothing is waited for: a save that is cut
 * is a save of a page that nobody reads.
 * @param {import('@playwright/test').BrowserContext} context
 */
export function cutNetworkAtClose(context) {
    if (cutContexts.has(context)) return;
    cutContexts.add(context);
    const close = context.close.bind(context);
    context.close = async (...args) => {
        // It rejects when the context is closed already, and then there is nothing left to cut.
        await context.setOffline(true).catch(() => {});
        // After the cut, so that no save of the page lands behind the reset. A failed reset must not keep the context open.
        const resetFailure = await resetAccount(context).then(() => null, error => error);
        const closed = await close(...args);
        if (resetFailure) throw resetFailure;
        return closed;
    };
}

/** The payload of a request, or one that counts as a write when the body is not JSON. */
function safePayload(request) {
    try {
        return readPayload(request);
    } catch {
        return { allow_create: true, clearTombstone: true };
    }
}

/**
 * Answers the writes of a page without sending them to the server, and fails the test if one reaches it anyway.
 * @param {import('@playwright/test').Page} page
 * @param {{ titlePath?: string[] }} [options] `titlePath` names the test in the settings audit log.
 */
export async function stubWrites(page, { titlePath = [] } = {}) {
    // A context route also covers popups and requests that are made while a page's routes are being removed.
    const context = page.context();
    const stubs = writeStubs(titlePath);
    for (const { pattern, answer } of stubs) await context.route(pattern, answer);
    page.on('response', async response => {
        if (new URL(response.url()).pathname !== '/api/settings/save') return;
        const server = await response.serverAddr().catch(() => null);
        auditSettings(titlePath, { kind: 'settings-response', server, status: response.status() });
    });
    // Conversations are kept on the server, which other specs share, so this context gets conversations of its own.
    if (!conversationPrefixes.has(context)) conversationPrefixes.set(context, `qa-${randomUUID().slice(0, 8)}-`);
    await isolateConversations(context, conversationPrefixes.get(context));
    guardWrites(context, stubs);
    cutNetworkAtClose(context);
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
