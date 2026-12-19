/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://sillybunny.local/"}
 */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';
import vm from 'node:vm';

import { importScriptModule } from '../../support/util/script-harness.js';

if (typeof window.TextEncoder === 'undefined') {
    window.TextEncoder = TextEncoder;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const swPath = path.join(repoRoot, 'public', 'sw.js');

let loaded = null;
const restoreFns = [];

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    while (restoreFns.length) restoreFns.pop()();
    jest.restoreAllMocks();
});

function defineRestorable(target, key, value) {
    const hadOwn = Object.prototype.hasOwnProperty.call(target, key);
    const prevDesc = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restoreFns.push(() => {
        if (hadOwn && prevDesc) {
            Object.defineProperty(target, key, prevDesc);
        } else {
            delete target[key];
        }
    });
}

function createFakeResponse(body, { ok = true, status = 200, type = 'basic' } = {}) {
    return {
        body,
        ok,
        status,
        type,
        clone() {
            return createFakeResponse(body, { ok, status, type });
        },
    };
}

function createFakeCacheStorage(initialCaches = {}) {
    const stores = new Map();

    for (const [cacheName, entries] of Object.entries(initialCaches)) {
        stores.set(cacheName, new Map(Object.entries(entries)));
    }

    const getOrCreateStore = (cacheName) => {
        if (!stores.has(cacheName)) {
            stores.set(cacheName, new Map());
        }
        return stores.get(cacheName);
    };

    const keyOf = request => (typeof request === 'string' ? request : request.url);

    return {
        stores,
        api: {
            keys: async () => [...stores.keys()],
            delete: async name => stores.delete(name),
            open: async name => {
                const store = getOrCreateStore(name);
                return {
                    match: async request => store.get(keyOf(request)),
                    put: async (request, response) => {
                        store.set(keyOf(request), response);
                    },
                };
            },
        },
    };
}

function createServiceWorkerSandbox({ initialCaches = {}, fetchImpl = async () => createFakeResponse('fresh'), origin = 'https://sillybunny.local' } = {}) {
    const swSource = readFileSync(swPath, 'utf8');
    const listeners = new Map();
    const skipWaiting = jest.fn(() => Promise.resolve());
    const claim = jest.fn(() => Promise.resolve());
    const cacheStorage = createFakeCacheStorage(initialCaches);

    const self = {
        location: { origin },
        skipWaiting,
        clients: { claim },
        addEventListener: (type, handler) => {
            listeners.set(type, handler);
        },
    };

    const context = vm.createContext({
        self,
        caches: cacheStorage.api,
        fetch: jest.fn(fetchImpl),
        URL,
        Object,
        Promise,
        console: { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() },
    });

    vm.runInContext(swSource, context);

    const versionMatch = swSource.match(/const\s+SB_SW_CACHE_VERSION\s*=\s*'([^']+)'/);
    const cacheVersion = versionMatch?.[1] ?? '';

    return {
        context,
        self,
        listeners,
        skipWaiting,
        claim,
        cacheStorage,
        cacheVersion,
        fetch: context.fetch,
    };
}

describe('service worker cache refresh and iOS clear flow (#380)', () => {
    test('sw.js activates immediately, deletes stale sillybunny-cache-* stores, and claims clients', async () => {
        const swProbe = createServiceWorkerSandbox();
        const currentStatic = `${swProbe.cacheVersion}-static`;
        const currentShell = `${swProbe.cacheVersion}-shell`;

        const sw = createServiceWorkerSandbox({
            initialCaches: {
                'sillybunny-cache-v20260603e-static': { 'https://sillybunny.local/css/old.css': createFakeResponse('old') },
                'sillybunny-cache-v20260603e-shell': { 'https://sillybunny.local/script.js': createFakeResponse('old-js') },
                [currentStatic]: { 'https://sillybunny.local/css/cur.css': createFakeResponse('cur') },
                [currentShell]: { 'https://sillybunny.local/': createFakeResponse('cur-html') },
                'unrelated-cache': { 'https://sillybunny.local/other': createFakeResponse('keep') },
            },
        });

        sw.listeners.get('install')({});
        expect(sw.skipWaiting).toHaveBeenCalledTimes(1);

        const waitPromises = [];
        sw.listeners.get('activate')({
            waitUntil: promise => waitPromises.push(promise),
        });
        await Promise.all(waitPromises);

        expect(sw.claim).toHaveBeenCalledTimes(1);
        expect([...sw.cacheStorage.stores.keys()].sort()).toEqual([
            currentShell,
            currentStatic,
            'unrelated-cache',
        ].sort());
    });

    test('sw.js handles SB_CLEAR_CACHES by deleting every sillybunny-cache-* store and replying done', async () => {
        const swProbe = createServiceWorkerSandbox();
        const currentStatic = `${swProbe.cacheVersion}-static`;
        const currentShell = `${swProbe.cacheVersion}-shell`;

        const sw = createServiceWorkerSandbox({
            initialCaches: {
                'sillybunny-cache-v20260603e-static': {},
                [currentStatic]: { 'https://sillybunny.local/css/app.css': createFakeResponse('css') },
                [currentShell]: { 'https://sillybunny.local/script.js': createFakeResponse('js') },
                'unrelated-cache': {},
            },
        });

        const reply = jest.fn();
        const waitPromises = [];
        const messageHandler = sw.listeners.get('message');
        expect(typeof messageHandler).toBe('function');

        messageHandler({
            data: { type: 'SB_CLEAR_CACHES' },
            ports: [{ postMessage: reply }],
            waitUntil: promise => waitPromises.push(promise),
        });
        await Promise.all(waitPromises);

        expect([...sw.cacheStorage.stores.keys()]).toEqual(['unrelated-cache']);
        expect(reply).toHaveBeenCalledWith({ type: 'SB_CLEAR_CACHES_DONE', ok: true });
    });

    test('sw.js serves HTML documents network-first and falls back to the updated shell cache when offline', async () => {
        const swProbe = createServiceWorkerSandbox();
        const currentShell = `${swProbe.cacheVersion}-shell`;
        const htmlUrl = 'https://sillybunny.local/index.html';
        let online = true;

        const sw = createServiceWorkerSandbox({
            initialCaches: {
                [currentShell]: { [htmlUrl]: createFakeResponse('stale-html') },
            },
            fetchImpl: async () => {
                if (!online) {
                    throw new Error('offline');
                }
                return createFakeResponse('fresh-html');
            },
        });

        let firstResponse;
        const waitPromises = [];
        sw.listeners.get('fetch')({
            request: { method: 'GET', url: htmlUrl },
            respondWith: promise => { firstResponse = promise; },
            waitUntil: promise => { waitPromises.push(promise); },
        });
        expect((await firstResponse).body).toBe('fresh-html');
        expect(waitPromises).toHaveLength(1);
        await Promise.all(waitPromises);

        online = false;
        let offlineResponse;
        sw.listeners.get('fetch')({
            request: { method: 'GET', url: htmlUrl },
            respondWith: promise => { offlineResponse = promise; },
            waitUntil: promise => { waitPromises.push(promise); },
        });
        expect((await offlineResponse).body).toBe('fresh-html');
    });

    test('sw.js does not intercept /script.js module requests', () => {
        const sw = createServiceWorkerSandbox();
        const respondWith = jest.fn();
        const waitUntil = jest.fn();

        sw.listeners.get('fetch')({
            request: { method: 'GET', url: 'https://sillybunny.local/script.js' },
            respondWith,
            waitUntil,
        });

        expect(respondWith).not.toHaveBeenCalled();
        expect(waitUntil).not.toHaveBeenCalled();
        expect(sw.fetch).not.toHaveBeenCalled();
    });

    test('the cache version moves with sw.js, so a change of the worker does not keep the caches of the old one', () => {
        // A new version drops every cache of the old worker on activate. The fixture holds the version and the hash that were last
        // checked together; the hash is taken over the text with LF line ends, whatever the checkout does to them.
        const recorded = JSON.parse(readFileSync(path.join(repoRoot, 'tests', 'support', 'fixtures', 'sw-cache-version.json'), 'utf8'));
        const swSource = readFileSync(swPath, 'utf8');
        const version = swSource.match(/const SB_SW_CACHE_VERSION = '([^']+)'/)?.[1];
        const sha256 = createHash('sha256').update(swSource.replace(/\r\n/g, '\n')).digest('hex');
        const record = `{ "version": "<the key>", "sha256": "${sha256}" }`;
        const problems = [];

        if (recorded.sha256 !== sha256 && recorded.version === version) {
            problems.push(`public/sw.js changed and SB_SW_CACHE_VERSION is still ${version}. A change of what the caches hold or of a route needs a new key: set it in public/sw.js and in the ?v= of the registration in public/script.js. Then write ${record} to tests/support/fixtures/sw-cache-version.json. A change that leaves every stored entry as it was keeps the key; write the new hash only.`);
        } else if (recorded.sha256 !== sha256 || recorded.version !== version) {
            problems.push(`The fixture is out of date. Write ${record} to tests/support/fixtures/sw-cache-version.json.`);
        }

        expect(problems).toEqual([]);
    });

    test('script.js startup registers the matching sw.js version with updateViaCache none and triggers update()', async () => {
        const swSource = readFileSync(swPath, 'utf8');
        const versionMatch = swSource.match(/const\s+SB_SW_CACHE_VERSION\s*=\s*'sillybunny-cache-v([^']+)'/);
        expect(versionMatch).not.toBeNull();
        const expectedSwVersion = versionMatch[1];

        const update = jest.fn(async () => {});
        const register = jest.fn(async () => ({ update }));

        defineRestorable(window, 'isSecureContext', true);
        defineRestorable(navigator, 'serviceWorker', { register });
        defineRestorable(document, 'readyState', 'complete');

        loaded = await importScriptModule();
        await loaded.runReady();
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(register).toHaveBeenCalledWith(
            `/sw.js?v=${expectedSwVersion}`,
            { updateViaCache: 'none' },
        );
        expect(update).toHaveBeenCalledTimes(1);
    });

    test('clearFrontendCache purges caches, messages the controlling service worker, and unregisters every service worker registration', async () => {
        const cacheStorage = createFakeCacheStorage({
            'sillybunny-cache-v20260603e-static': {},
            'sillybunny-cache-v20260622g-shell': {},
        });
        const unregisterA = jest.fn(async () => true);
        const unregisterB = jest.fn(async () => true);
        const getRegistrations = jest.fn(async () => [
            { unregister: unregisterA },
            { unregister: unregisterB },
        ]);
        const controllerMessages = [];
        const controller = {
            postMessage: jest.fn((message, [port]) => {
                controllerMessages.push(message);
                if (message?.type === 'SB_CLEAR_CACHES' && port) {
                    port.postMessage({ type: 'SB_CLEAR_CACHES_DONE', ok: true });
                }
            }),
        };

        class FakeMessageChannel {
            constructor() {
                this.port1 = { onmessage: null };
                this.port2 = {
                    postMessage: data => {
                        this.port1.onmessage?.({ data });
                    },
                };
            }
        }

        const droppedStores = [];
        const confirmSpy = jest.fn(async () => 1);
        const sessionStorageClear = jest.spyOn(Storage.prototype, 'clear');

        defineRestorable(window, 'caches', cacheStorage.api);
        defineRestorable(navigator, 'serviceWorker', { controller, getRegistrations });
        defineRestorable(window, 'MessageChannel', FakeMessageChannel);

        loaded = await importScriptModule({
            mocks: {
                'lib.js': base => ({
                    ...base,
                    localforage: {
                        ...base.localforage,
                        dropInstance: jest.fn(async ({ name }) => {
                            droppedStores.push(name);
                        }),
                    },
                }),
                'scripts/popup.js': base => ({
                    ...base,
                    Popup: Object.assign(base.Popup, {
                        show: {
                            ...base.Popup.show,
                            confirm: confirmSpy,
                        },
                    }),
                }),
            },
        });

        const cleared = await loaded.script.clearFrontendCache({ skipConfirmation: false, saveBeforeClear: false });

        expect(cleared).toBe(true);
        expect(cacheStorage.stores.size).toBe(0);
        expect(getRegistrations).toHaveBeenCalledTimes(1);
        expect(unregisterA).toHaveBeenCalledTimes(1);
        expect(unregisterB).toHaveBeenCalledTimes(1);
        expect(controllerMessages).toContainEqual({ type: 'SB_CLEAR_CACHES' });
        expect(confirmSpy).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringMatching(/service worker/i),
            expect.any(Object),
        );
        expect(droppedStores).toEqual([
            'SillyTavern_ChatCompletions',
            'SillyTavern_Prompts',
            'SillyTavern_Thumbnails',
            'SillyTavern_TextCompletions',
        ]);
        expect(sessionStorageClear).toHaveBeenCalledTimes(1);
    });
});

describe('icons and the manifest at the fetch handler of the worker', () => {
    const publicDir = path.join(repoRoot, 'public');
    const readPublic = file => readFileSync(path.join(publicDir, file), 'utf8');

    /** The hrefs of the `<link>` tags of a page whose `rel` is `rel`, as paths from the site root. */
    function linkedPaths(htmlFile, rel) {
        const doc = new DOMParser().parseFromString(readPublic(htmlFile), 'text/html');
        return [...doc.querySelectorAll('link[rel]')]
            .filter(link => link.getAttribute('rel').split(/\s+/).includes(rel))
            .map(link => new URL(link.getAttribute('href'), 'https://sillybunny.local/').pathname);
    }

    const manifestPath = linkedPaths('index.html', 'manifest')[0];
    const manifestIcons = JSON.parse(readPublic('manifest.json')).icons
        .map(icon => new URL(icon.src, new URL(manifestPath, 'https://sillybunny.local/')).pathname);
    const iconPaths = [...new Set([
        ...linkedPaths('index.html', 'icon'),
        ...linkedPaths('index.html', 'apple-touch-icon'),
        ...linkedPaths('login.html', 'icon'),
        ...linkedPaths('login.html', 'apple-touch-icon'),
        ...manifestIcons,
    ])].sort();

    function dispatchFetch(sw, url) {
        const respondWith = jest.fn();
        const waitUntil = jest.fn();
        sw.listeners.get('fetch')({ request: { method: 'GET', url }, respondWith, waitUntil });
        return { respondWith, waitUntil };
    }

    test('the pages and the manifest name icons, and every one is a file of the app', () => {
        expect(manifestPath).toBe('/manifest.json');
        expect(iconPaths.length).toBeGreaterThan(8);
        const missing = iconPaths.filter(iconPath => {
            try {
                readFileSync(path.join(publicDir, iconPath));
                return false;
            } catch {
                return true;
            }
        });
        expect(missing).toEqual([]);
    });

    test.each(iconPaths)('on a remote host the worker answers %s from the static cache and refreshes it from the network', async (iconPath) => {
        const url = `https://sillybunny.local${iconPath}`;
        const sw = createServiceWorkerSandbox({ fetchImpl: async () => createFakeResponse('network-icon') });
        const staticCache = `${sw.cacheVersion}-static`;

        const first = dispatchFetch(sw, url);
        expect(first.respondWith).toHaveBeenCalledTimes(1);
        expect((await first.respondWith.mock.calls[0][0]).body).toBe('network-icon');
        await Promise.all(first.waitUntil.mock.calls.map(([promise]) => promise));
        expect(sw.cacheStorage.stores.get(staticCache).get(url).body).toBe('network-icon');

        // A second request is answered at once from the stored copy; the network is asked again to renew it.
        const calls = sw.fetch.mock.calls.length;
        sw.cacheStorage.stores.get(staticCache).set(url, createFakeResponse('stored-icon'));
        const second = dispatchFetch(sw, url);
        expect((await second.respondWith.mock.calls[0][0]).body).toBe('stored-icon');
        expect(sw.fetch.mock.calls.length).toBe(calls + 1);
        await Promise.all(second.waitUntil.mock.calls.map(([promise]) => promise));
        expect(sw.cacheStorage.stores.get(staticCache).get(url).body).toBe('network-icon');
        expect([...sw.cacheStorage.stores.keys()]).toEqual([staticCache]);
    });

    test.each(iconPaths)('on a loopback host the worker lets %s pass', (iconPath) => {
        for (const origin of ['http://127.0.0.1:8000', 'http://localhost:8000', 'http://[::1]:8000']) {
            const sw = createServiceWorkerSandbox({ origin });
            const { respondWith, waitUntil } = dispatchFetch(sw, `${origin}${iconPath}`);
            expect(respondWith).not.toHaveBeenCalled();
            expect(waitUntil).not.toHaveBeenCalled();
            expect(sw.fetch).not.toHaveBeenCalled();
        }
    });

    test.each([manifestPath, '/favicon.ico'])('the worker lets %s pass, so the browser asks the server for it', (assetPath) => {
        const sw = createServiceWorkerSandbox();
        const { respondWith, waitUntil } = dispatchFetch(sw, `https://sillybunny.local${assetPath}`);
        expect(respondWith).not.toHaveBeenCalled();
        expect(waitUntil).not.toHaveBeenCalled();
        expect(sw.fetch).not.toHaveBeenCalled();
    });

    test('an icon of another origin or a request that is not a GET passes', () => {
        const sw = createServiceWorkerSandbox();
        const iconPath = iconPaths[0];
        const other = dispatchFetch(sw, `https://cdn.example${iconPath}`);
        expect(other.respondWith).not.toHaveBeenCalled();

        const respondWith = jest.fn();
        sw.listeners.get('fetch')({ request: { method: 'POST', url: `https://sillybunny.local${iconPath}` }, respondWith, waitUntil: jest.fn() });
        expect(respondWith).not.toHaveBeenCalled();
    });
});
