/*
 * A stand-in for a Playwright `Page` that keeps the routes it is given and answers requests the way Playwright does: page
 * routes before context routes, the route registered last first, and `route.fallback()` handing the request to the next one.
 * It lets a unit test check what a helper does to a page without a browser. It cannot run code in the page, so a test of
 * what the page does (a predicate, an animation) belongs in a Playwright spec.
 */

/** @param {string | RegExp} pattern */
function toRegExp(pattern) {
    if (pattern instanceof RegExp) return pattern;
    const source = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\/|\*\*|\*/g, token => ({ '**/': '\0prefix', '**': '\0any', '*': '\0segment' })[token])
        .replace(/\0prefix/g, '(?:.*/)?')
        .replace(/\0any/g, '.*')
        .replace(/\0segment/g, '[^/]*');
    return new RegExp(`^${source}$`);
}

/**
 * A stand-in for a `BrowserContext`: the routes that its pages share, and the listeners of its `response` events, which a
 * page's `send()` emits. Pass one to several pages to make them one context. `calls` lists its `setOffline()` and `close()` calls in
 * order; `setOffline()` rejects once the context is closed, as Playwright's does.
 * @returns {{ routes: { pattern: string | RegExp, handler: Function }[], calls: Array<[string, ...unknown[]]>, route: (pattern: string | RegExp, handler: Function) => Promise<void>, setOffline: (offline: boolean) => Promise<void>, close: (options?: object) => Promise<string>, on: (event: string, handler: Function) => void, emit: (event: string, payload: unknown) => void }}
 */
export function createFakeContext() {
    const routes = [];
    const listeners = new Map();
    const calls = [];
    let closed = false;
    return {
        routes,
        calls,
        route: async (pattern, handler) => { routes.unshift({ pattern, handler }); },
        setOffline: async (offline) => {
            if (closed) throw new Error('Target page, context or browser has been closed');
            calls.push(['setOffline', offline]);
        },
        close: async (options) => {
            calls.push(['close', options]);
            closed = true;
            return 'closed';
        },
        on: (event, handler) => { listeners.set(event, [...(listeners.get(event) ?? []), handler]); },
        emit: (event, payload) => { for (const handler of listeners.get(event) ?? []) handler(payload); },
    };
}

/**
 * @param {object} [options]
 * @param {ReturnType<typeof createFakeContext>} [options.context] The context of the page; the pages that share one share its routes.
 * @param {string} [options.url] The page's address.
 * @param {(request: { url: string, method: string, body: unknown }) => { status?: number, json?: unknown, body?: string }} [options.server]
 *   Answers a request that a route sends on with `route.fetch()`.
 * @param {Array<string | false | Error>} [options.startupStates] What each call of `waitForFunction()` ends with: a state
 *   string, an Error to throw, or `'hang'` for a wait that never ends. `false` is a poll that finds nothing yet, and is skipped.
 * @param {boolean[]} [options.accounts] The accounts of a login page, true for one that has no password.
 * @param {(page: object) => unknown} [options.onLoad] Runs when the page loads an address, as a browser would send its requests then.
 */
export function createFakePage({ context = createFakeContext(), url = 'http://app.test/', server = () => ({ status: 200, json: {} }), startupStates = ['ready'], accounts = [], onLoad } = {}) {
    /** @type {{ pattern: string | RegExp, handler: Function }[]} */
    const pageRoutes = [];
    const listeners = new Map();
    const initScripts = [];
    /** @type {Array<[string, ...unknown[]]>} */
    const calls = [];
    const states = startupStates.filter(state => state !== false);
    let bodyClass = '';
    let clickedAccount = -1;

    const page = {
        calls,
        initScripts,
        listeners,
        /** Sets the class of `<body>`, which the fake `locator('body.login')` reads. */
        setBodyClass(value) { bodyClass = value; },
        url: () => url,
        context: () => context,
        route: async (pattern, handler) => { pageRoutes.unshift({ pattern, handler }); },
        on: (event, handler) => { listeners.set(event, [...(listeners.get(event) ?? []), handler]); },
        off: (event, handler) => { listeners.set(event, (listeners.get(event) ?? []).filter(known => known !== handler)); },
        addInitScript: async (script) => { initScripts.push(script); },
        goto: async (address, options) => { calls.push(['goto', address, options]); await onLoad?.(page); },
        reload: async (options) => { calls.push(['reload', options]); },
        locator: (selector) => (selector === '#userList .userSelect'
            ? { count: async () => accounts.length, nth: index => ({ click: async () => { clickedAccount = index; calls.push(['click-account', index]); } }) }
            : { count: async () => (selector === 'body.login' && bodyClass.includes('login') ? 1 : 0) }),
        waitForLoadState: async () => {},
        waitForURL: async () => {
            if (!accounts[clickedAccount]) throw new Error('still on the login page');
        },
        waitForFunction: async (predicate, arg, options) => {
            calls.push(['waitForFunction', predicate.name, arg, options]);
            const state = states.length > 1 ? states.shift() : states[0];
            if (state instanceof Error) throw state;
            if (state === 'hang') return new Promise(() => {});
            return { jsonValue: async () => state, dispose: async () => {} };
        },

        /**
         * Sends a request through the routes and reports how the last route to answer ended it. Like a browser, it then
         * tells the context's `response` listeners about the response, unless the request was aborted. The response has a
         * server address only when the request went on to the server (`continue()`, or no route answered).
         * @param {string} address
         * @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [request]
         * @returns {Promise<{ type: 'fulfill' | 'abort' | 'continue' | 'unanswered', options?: any, fetched?: any }>}
         */
        async send(address, { method = 'POST', body, headers = {} } = {}) {
            const chain = [...pageRoutes, ...context.routes].filter(({ pattern }) => toRegExp(pattern).test(address));
            const buffer = body === undefined ? null : Buffer.from(JSON.stringify(body));
            const requestSeen = { url: address, method, body };
            const run = async (index) => {
                if (index >= chain.length) return { type: 'unanswered' };
                let outcome = null;
                let fetched;
                const route = {
                    request: () => ({
                        url: () => address,
                        method: () => method,
                        headers: () => headers,
                        postDataBuffer: () => buffer,
                        postData: () => buffer?.toString() ?? null,
                        postDataJSON: () => body,
                    }),
                    fulfill: async (options) => { outcome = { type: 'fulfill', options, fetched }; },
                    abort: async () => { outcome = { type: 'abort' }; },
                    continue: async () => { outcome = { type: 'continue' }; },
                    fallback: async () => { outcome = await run(index + 1); },
                    fetch: async (options) => {
                        const answer = server({ ...requestSeen, ...(options?.postData === undefined ? {} : { body: options.postData }) });
                        fetched = { options, answer };
                        return {
                            status: () => answer.status ?? 200,
                            headers: () => ({}),
                            json: async () => structuredClone(answer.json),
                            body: async () => Buffer.from(answer.body ?? JSON.stringify(answer.json ?? {})),
                        };
                    },
                };
                await chain[index].handler(route);
                return outcome ?? { type: 'unanswered' };
            };
            const outcome = await run(0);
            if (outcome.type !== 'abort') {
                const reachedServer = outcome.type === 'continue' || outcome.type === 'unanswered';
                const request = { url: () => address, method: () => method, headers: () => headers, postDataBuffer: () => buffer };
                context.emit('response', {
                    url: () => address,
                    request: () => request,
                    serverAddr: async () => (reachedServer ? { ipAddress: '127.0.0.1', port: 4444 } : null),
                });
            }
            return outcome;
        },
    };
    return page;
}
