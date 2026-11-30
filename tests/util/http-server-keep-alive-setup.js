import http from 'node:http';
import https from 'node:https';

// Same values as `applyHttpServerTimeouts` in src/server-main.js.
const TEST_SERVER_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const TEST_SERVER_HEADERS_TIMEOUT_MS = 66_000;

const NODE_DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 5_000;
// `close()` ends only the sockets that are idle at that moment. A socket that finishes a response afterwards
// stays open until its keep-alive timeout, so `close(callback)` would wait for the long timeout.
const CLOSING_KEEP_ALIVE_TIMEOUT_MS = 1;
const PATCHED = Symbol.for('sillybunny.tests.httpServerKeepAlive');

/**
 * Many test files keep one in-process server across tests and call it with the
 * global `fetch`, which pools sockets. Node closes an idle server socket after
 * 5 s. A test that blocks the event loop for longer than that makes the server
 * destroy the pooled socket before the next `fetch` can notice, and the
 * request then fails with `fetch failed` or `ECONNRESET`. Raising the timeout
 * at the first `listen` covers every `createServer`, `app.listen` and
 * `new Server` path. A server whose test already chose its own timeout keeps it.
 * @param {object} prototype The prototype of `http.Server` or `https.Server`.
 */
function patchServer(prototype) {
    if (prototype[PATCHED]) {
        return;
    }
    /** @type {WeakSet<object>} */
    const raised = new WeakSet();
    const originalListen = prototype.listen;
    const originalClose = prototype.close;
    prototype.listen = function listenWithKeepAlive(...args) {
        if (this.keepAliveTimeout === NODE_DEFAULT_KEEP_ALIVE_TIMEOUT_MS) {
            this.keepAliveTimeout = TEST_SERVER_KEEP_ALIVE_TIMEOUT_MS;
            this.headersTimeout = TEST_SERVER_HEADERS_TIMEOUT_MS;
            raised.add(this);
        }
        return originalListen.apply(this, args);
    };
    prototype.close = function closeWithoutKeepAlive(...args) {
        if (raised.has(this)) {
            this.keepAliveTimeout = CLOSING_KEEP_ALIVE_TIMEOUT_MS;
        }
        return originalClose.apply(this, args);
    };
    Object.defineProperty(prototype, PATCHED, { value: true });
}

patchServer(http.Server.prototype);
patchServer(https.Server.prototype);
