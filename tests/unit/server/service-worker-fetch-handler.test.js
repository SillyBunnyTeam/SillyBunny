import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { describe, expect, test } from '@jest/globals';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const swSource = fs.readFileSync(path.join(repoRoot, 'public', 'sw.js'), 'utf8');

function createSwHarness(origin = 'http://127.0.0.1:4444') {
    const listeners = new Map();
    const cacheStores = new Map();
    let pendingPutBarrier = null;
    const putCalls = [];
    const fetchCalls = [];

    const caches = {
        async open(name) {
            if (!cacheStores.has(name)) {
                cacheStores.set(name, new Map());
            }
            const store = cacheStores.get(name);
            return {
                async match(request) {
                    return store.get(request.url) ?? undefined;
                },
                async put(request, response) {
                    putCalls.push({ cacheName: name, url: request.url, body: response.bodyText });
                    if (pendingPutBarrier) {
                        await pendingPutBarrier;
                    }
                    store.set(request.url, response);
                },
            };
        },
        async keys() {
            return [...cacheStores.keys()];
        },
        async delete(name) {
            return cacheStores.delete(name);
        },
    };

    function makeResponse(url, bodyText = `body:${url}`) {
        return {
            ok: true,
            type: 'basic',
            bodyText,
            consumed: false,
            clone() {
                if (this.consumed) {
                    throw new Error('Cannot clone an already-consumed Response');
                }
                return makeResponse(url, bodyText);
            },
        };
    }

    const context = vm.createContext({
        URL,
        Object,
        Promise,
        caches,
        console: { debug: () => {}, error: () => {} },
        fetch: async (request) => {
            fetchCalls.push(request.url);
            return makeResponse(request.url);
        },
        self: {
            location: new URL(origin),
            skipWaiting: () => {},
            clients: { claim: async () => {} },
            addEventListener(type, handler) {
                listeners.set(type, handler);
            },
        },
    });

    vm.runInContext(swSource, context);

    return {
        putCalls,
        fetchCalls,
        setPutBarrier(promise) {
            pendingPutBarrier = promise;
        },
        dispatchFetch(pathname, method = 'GET') {
            const url = new URL(pathname, origin).toString();
            let respondedPromise = null;
            const waitUntilPromises = [];
            const event = {
                request: { url, method },
                respondWith(promise) {
                    respondedPromise = Promise.resolve(promise).then((res) => {
                        if (res) {
                            res.consumed = true;
                        }
                        return res;
                    });
                },
                waitUntil(promise) {
                    waitUntilPromises.push(Promise.resolve(promise));
                },
            };
            listeners.get('fetch')(event);
            return { respondedPromise, waitUntilPromises };
        },
    };
}

describe('Service Worker disk-thrash & loopback SWR fixes (public/sw.js)', () => {
    test('does not intercept unhashed .js/.mjs modules or loopback SWR assets', async () => {
        const loopbackSw = createSwHarness('http://127.0.0.1:4444');

        expect(loopbackSw.dispatchFetch('/script.js').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/scripts/sillybunny-tabs.js').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/scripts/module.mjs').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/css/sillybunny-theme.css').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/lib/jquery.min.js').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/img/ai4.png').respondedPromise).toBeNull();
        expect(loopbackSw.dispatchFetch('/webfonts/fa-solid-900.woff2').respondedPromise).toBeNull();
        expect(loopbackSw.putCalls).toHaveLength(0);

        const remoteSw = createSwHarness('https://sillybunny.example.com');
        const remoteCss = remoteSw.dispatchFetch('/css/sillybunny-theme.css');
        expect(remoteCss.respondedPromise).not.toBeNull();
        await remoteCss.respondedPromise;
        await Promise.all(remoteCss.waitUntilPromises);
        expect(remoteSw.putCalls).toHaveLength(1);
    });

    test('returns immutable /frontend-assets/ responses without awaiting cache.put on the critical path', async () => {
        const sw = createSwHarness('https://sillybunny.example.com');
        let releasePut;
        sw.setPutBarrier(new Promise((resolve) => {
            releasePut = resolve;
        }));

        const { respondedPromise, waitUntilPromises } = sw.dispatchFetch('/frontend-assets/style-89abcdef.css');
        expect(respondedPromise).not.toBeNull();

        const response = await respondedPromise;
        expect(response.ok).toBe(true);
        expect(waitUntilPromises.length).toBeGreaterThan(0);

        releasePut();
        await Promise.all(waitUntilPromises);
        expect(sw.putCalls).toHaveLength(1);
    });
});
