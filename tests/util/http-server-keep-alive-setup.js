import http from 'node:http';
import https from 'node:https';

// Same values as `applyHttpServerTimeouts` in src/server-main.js.
const TEST_SERVER_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const TEST_SERVER_HEADERS_TIMEOUT_MS = 66_000;

const NODE_DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 5_000;
const PATCHED = Symbol.for('sillybunny.tests.httpServerKeepAlive');

/**
 * Many test files keep one in-process server across tests and call it with the
 * global `fetch`, which pools sockets. Node closes an idle server socket after
 * 5 s. A test that blocks the event loop for longer than that makes the server
 * destroy the pooled socket before the next `fetch` can notice, and the
 * request then fails with `fetch failed` or `ECONNRESET`. Raising the timeout
 * here, at the first `listen`, covers every `createServer`, `app.listen` and
 * `new Server` path. A server whose test already chose its own timeout keeps it.
 * @param {typeof http.Server.prototype} prototype
 */
function patchListen(prototype) {
    if (prototype[PATCHED]) {
        return;
    }
    const originalListen = prototype.listen;
    prototype.listen = function listenWithKeepAlive(...args) {
        if (this.keepAliveTimeout === NODE_DEFAULT_KEEP_ALIVE_TIMEOUT_MS) {
            this.keepAliveTimeout = TEST_SERVER_KEEP_ALIVE_TIMEOUT_MS;
            this.headersTimeout = TEST_SERVER_HEADERS_TIMEOUT_MS;
        }
        return originalListen.apply(this, args);
    };
    Object.defineProperty(prototype, PATCHED, { value: true });
}

patchListen(http.Server.prototype);
patchListen(https.Server.prototype);
