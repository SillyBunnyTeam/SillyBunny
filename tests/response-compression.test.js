import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';

import getResponseCompressionMiddleware, {
    createZstdResponseMiddleware,
    resolveStaticRequest,
    shouldCompressResponse,
} from '../src/middleware/response-compression.js';

const LARGE_JSON = Object.freeze({
    message: 'compressible response payload '.repeat(256),
});
const FIRST_EVENT = 'data: first\n\n';
const SECOND_EVENT = 'data: second\n\n';
const REQUEST_TIMEOUT_MS = 2_000;

function createResponse(headers = {}) {
    const normalizedHeaders = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    return {
        getHeader(name) {
            return normalizedHeaders.get(String(name).toLowerCase());
        },
    };
}

function openHttpResponse(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const request = http.get(url, { headers });
        request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error(`Request timed out: ${url}`)));
        request.once('response', resolve);
        request.once('error', reject);
    });
}

async function getRawResponse(url, headers = {}) {
    const response = await openHttpResponse(url, headers);
    const chunks = [];

    for await (const chunk of response) {
        chunks.push(chunk);
    }

    return {
        body: Buffer.concat(chunks),
        headers: response.headers,
        statusCode: response.statusCode,
    };
}

async function readDelayedEventStream(response, releaseSecondEvent) {
    let body = '';
    let firstEventObservedBeforeCompletion = false;

    for await (const chunk of response) {
        body += chunk;
        if (!firstEventObservedBeforeCompletion && body.includes(FIRST_EVENT)) {
            firstEventObservedBeforeCompletion = !response.complete;
            releaseSecondEvent();
        }
    }

    return { body, firstEventObservedBeforeCompletion };
}

describe('response compression middleware', () => {
    test('skips server-sent event streams', () => {
        expect(shouldCompressResponse({}, createResponse({
            'Content-Type': 'text/event-stream; charset=utf-8',
        }))).toBe(false);
    });

    test('honors no-transform cache directives', () => {
        expect(shouldCompressResponse({}, createResponse({
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-transform',
        }))).toBe(false);
    });

    test('keeps default compression behavior for regular JSON responses', () => {
        expect(shouldCompressResponse({}, createResponse({
            'Content-Type': 'application/json',
        }))).toBe(true);
    });

    describe('HTTP integration', () => {
        let baseUrl;
        let releaseSecondEvent;
        let server;

        beforeAll(async () => {
            const app = express();
            const secondEventDelay = new Promise(resolve => {
                releaseSecondEvent = resolve;
            });

            app.use(getResponseCompressionMiddleware());
            app.get('/json', (_request, response) => response.json(LARGE_JSON));
            app.get('/no-transform', (_request, response) => {
                response.set('Cache-Control', 'public, no-transform');
                response.json(LARGE_JSON);
            });
            app.get('/events', (_request, response) => {
                response.set({
                    'Cache-Control': 'no-cache',
                    'Content-Type': 'text/event-stream; charset=utf-8',
                });
                response.flushHeaders();
                response.write(FIRST_EVENT);
                secondEventDelay.then(() => {
                    if (!response.destroyed) {
                        response.end(SECOND_EVENT);
                    }
                });
            });

            await new Promise(resolve => {
                server = app.listen(0, '127.0.0.1', resolve);
            });
            baseUrl = `http://127.0.0.1:${server.address().port}`;
        });

        afterAll(async () => {
            releaseSecondEvent?.();
            if (server) {
                await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
        });

        test('bypasses dynamic compression on direct loopback requests without proxy headers', async () => {
            const response = await getRawResponse(`${baseUrl}/json`, {
                'Accept-Encoding': 'gzip',
            });

            expect(response.statusCode).toBe(200);
            expect(response.headers['content-encoding']).toBeUndefined();
            expect(JSON.parse(response.body.toString('utf8'))).toEqual(LARGE_JSON);
        });

        test('compresses large JSON with gzip behind a proxy header and updates representation headers', async () => {
            const response = await getRawResponse(`${baseUrl}/json`, {
                'Accept-Encoding': 'gzip',
                'X-Forwarded-For': '203.0.113.10',
            });
            const decodedBody = zlib.gunzipSync(response.body);

            expect(response.statusCode).toBe(200);
            expect(response.headers['content-encoding']).toBe('gzip');
            expect(response.headers.vary?.split(',').map(value => value.trim().toLowerCase())).toContain('accept-encoding');
            expect(response.headers['content-length']).toBeUndefined();
            expect(response.body.length).toBeLessThan(decodedBody.length);
            expect(JSON.parse(decodedBody.toString('utf8'))).toEqual(LARGE_JSON);
        });

        test('keeps no-transform responses uncompressed', async () => {
            const response = await getRawResponse(`${baseUrl}/no-transform`, {
                'Accept-Encoding': 'gzip',
                'X-Forwarded-For': '203.0.113.10',
            });

            expect(response.statusCode).toBe(200);
            expect(response.headers['content-encoding']).toBeUndefined();
            expect(response.body.toString('utf8')).toBe(JSON.stringify(LARGE_JSON));
        });

        test('streams the first SSE event before the delayed response completes', async () => {
            const response = await openHttpResponse(`${baseUrl}/events`, {
                'Accept-Encoding': 'gzip',
                'X-Forwarded-For': '203.0.113.10',
            });
            let stream;

            try {
                expect(response.headers['content-encoding']).toBeUndefined();
                response.setEncoding('utf8');
                stream = await readDelayedEventStream(response, releaseSecondEvent);
            } finally {
                releaseSecondEvent();
                response.destroy();
            }

            expect(stream.firstEventObservedBeforeCompletion).toBe(true);
            expect(stream.body).toBe(FIRST_EVENT + SECOND_EVENT);
        });
    });
});

describe('resolveStaticRequest', () => {
    // The function only maps strings, so the root does not have to exist.
    const root = path.resolve('static-root-that-need-not-exist');
    const file = relativePath => ({ type: 'file', filePath: path.join(root, ...relativePath.split('/')) });
    const refused = { type: 'refused' };
    const directory = { type: 'directory' };

    test.each([
        ['a plain name', '/a.js', file('a.js')],
        ['a nested name', '/sub/b.css', file('sub/b.css')],
        ['a repeated slash', '//a.js', file('a.js')],
        ['a dot segment', '/./a.js', file('a.js')],
        ['a dot segment in a directory', '/sub/./b.css', file('sub/b.css')],
        ['an encoded dot segment', '/sub/%2e/b.css', file('sub/b.css')],
        ['an encoded dot before the extension', '/a%2ejs', file('a.js')],
        ['an upper-case escape', '/a%2Ejs', file('a.js')],
        ['an encoded letter', '/%61.js', file('a.js')],
        ['a trailing dot segment', '/a.js/.', file('a.js')],
        ['an encoded trailing dot segment', '/a.js/%2e', file('a.js')],
        ['a non-ASCII letter as UTF-8 escapes', '/%C3%B6.js', file('ö.js')],
        ['an at sign, raw and encoded', '/a@b.js', file('a@b.js')],
        ['an at sign encoded', '/a%40b.js', file('a@b.js')],
        ['a space', '/a%20b.js', file('a b.js')],
        ['a dot in a directory name', '/.hidden/secret.json', file('.hidden/secret.json')],
    ])('names the file that express.static streams: %s', (_label, requestPath, expected) => {
        expect(resolveStaticRequest(root, requestPath)).toEqual(expected);
    });

    test.each([
        ['the root', '/'],
        ['an empty path', ''],
        ['a trailing slash', '/sub/'],
        ['a file name with a trailing slash', '/a.js/'],
        ['a dot segment at the end', '/.'],
    ])('names no file for a directory request: %s', (_label, requestPath) => {
        expect(resolveStaticRequest(root, requestPath)).toEqual(directory);
    });

    test.each([
        ['a parent segment', '/../a.js'],
        ['an encoded parent segment', '/%2e%2e/a.js'],
        ['a parent segment behind an encoded slash', '/sub/..%2f..%2fa.js'],
        ['a parent segment behind a backslash', '/a%5C..%5Ca.js'],
        ['an encoded slash', '/sub%2fb.css'],
        ['an upper-case encoded slash', '/sub%2Fb.css'],
        ['an encoded slash at the end', '/a.js%2F'],
        ['an encoded backslash', '/sub%5cb.css'],
        ['a literal backslash separator', '/sub\\b.css'],
        ['a trailing backslash on a file name', '/a.js\\'],
        ['a doubled trailing backslash on a file name', '/a.js\\\\'],
        ['a dot segment followed by a trailing backslash', '/a.js/.\\'],
        ['a null byte', '/a%00.js'],
        ['a malformed escape', '/%zz'],
        ['a lone percent sign', '/%'],
        ['a percent sign at the end', '/a%'],
        ['an overlong slash', '/%c0%afa.js'],
        ['a dot file', '/.dot.js'],
        ['an encoded dot file', '/%2edot.js'],
        ['a dot file in a directory', '/sub/.dot.js'],
        ['a trailing dot on a file name', '/a.js.'],
        ['an encoded trailing dot on a file name', '/a.js%2e'],
        ['multiple trailing dots on a file name', '/a.js...'],
        ['a trailing space on a file name', '/a.js '],
        ['an encoded trailing space on a file name', '/a.js%20'],
        ['trailing mixed dots and spaces on a file name', '/a.js . '],
        ['a trailing dot on a directory segment', '/sub./a.js'],
        ['an encoded trailing space on a directory segment', '/sub%20/a.js'],
        ['an NTFS alternate data stream', '/a.js::$DATA'],
        ['an encoded NTFS alternate data stream', '/a.js%3a%3a$DATA'],
        ['a named NTFS stream', '/a.js:zone.identifier'],
        ['an NTFS stream on a directory segment', '/sub::$INDEX_ALLOCATION/a.js'],
    ])('refuses what send refuses, encoded separators, and Windows NTFS aliases: %s', (_label, requestPath) => {
        expect(resolveStaticRequest(root, requestPath)).toEqual(refused);
    });

    test('a double-encoded dot names a file whose name holds a percent sign', () => {
        expect(resolveStaticRequest(root, '/a%252ejs')).toEqual(file('a%2ejs'));
    });
});

// zstd arrived in Node.js 22.15, while the engine floor is 22.13, so the zstd cases skip where it is missing.
const hasZstd = typeof zlib.zstdDecompressSync === 'function' && typeof zlib.createZstdCompress === 'function';
const describeWithZstd = hasZstd ? describe : describe.skip;

describeWithZstd('zstd compression error handling', () => {
    const PAYLOAD = JSON.stringify(LARGE_JSON);
    const ZSTD_HEADERS = { 'Accept-Encoding': 'zstd;q=1, gzip;q=0.5' };
    const noopFallback = (_request, _response, next) => next();

    async function withTestServer(middleware, registerRoutes, run) {
        const app = express();
        app.use(middleware);
        registerRoutes(app);
        const server = http.createServer(app);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        try {
            return await run(baseUrl);
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    }

    function fetchExpectingAbort(url, headers = {}) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (outcome) => {
                if (!settled) {
                    settled = true;
                    resolve(outcome);
                }
            };
            const request = http.get(url, { headers });
            request.setTimeout(REQUEST_TIMEOUT_MS, () => {
                request.destroy();
                finish({ aborted: false, reason: 'timeout' });
            });
            request.once('error', (error) => {
                finish({ aborted: true, errorCode: error.code ?? error.message });
            });
            request.once('response', (response) => {
                const chunks = [];
                response.on('data', chunk => chunks.push(chunk));
                response.once('aborted', () => finish({ aborted: true, statusCode: response.statusCode, complete: response.complete }));
                response.once('error', (error) => finish({ aborted: true, statusCode: response.statusCode, errorCode: error.code ?? error.message }));
                response.once('close', () => {
                    if (!response.complete) {
                        finish({ aborted: true, statusCode: response.statusCode, complete: false });
                    }
                });
                response.once('end', () => {
                    finish({
                        aborted: !response.complete,
                        statusCode: response.statusCode,
                        headers: response.headers,
                        body: Buffer.concat(chunks),
                        complete: response.complete,
                    });
                });
            });
        });
    }

    test('aborts the connection instead of sending clean EOF when a zstd stream fails after headers and partial bytes are sent', async () => {
        const middleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            createStream: () => {
                let emitted = false;
                return new Transform({
                    transform(chunk, _encoding, callback) {
                        if (!emitted) {
                            emitted = true;
                            this.push(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x01]));
                            setImmediate(() => callback(new Error('mid-stream zstd failure')));
                            return;
                        }
                        callback();
                    },
                });
            },
        });

        let serverResponse;
        let resolveServerClose;
        const serverClosed = new Promise(resolve => {
            resolveServerClose = resolve;
        });

        await withTestServer(middleware, (app) => {
            app.get('/stream-fail', (_request, response) => {
                serverResponse = response;
                response.once('close', resolveServerClose);
                response.setHeader('Content-Type', 'application/json');
                response.write(PAYLOAD.slice(0, 2048));
            });
            app.get('/health', (_request, response) => {
                response.status(200).send('ok');
            });
        }, async (baseUrl) => {
            const outcome = await fetchExpectingAbort(`${baseUrl}/stream-fail`, ZSTD_HEADERS);
            expect(outcome.aborted).toBe(true);
            await serverClosed;

            let lateWriteCalled = false;
            let lateEndCalled = false;
            expect(serverResponse.write(PAYLOAD.slice(2048), () => {
                lateWriteCalled = true;
            })).toBe(false);
            expect(() => serverResponse.flush?.()).not.toThrow();
            serverResponse.end(() => {
                lateEndCalled = true;
            });
            expect(lateWriteCalled).toBe(true);
            expect(lateEndCalled).toBe(true);

            const health = await getRawResponse(`${baseUrl}/health`);
            expect(health.statusCode).toBe(200);
            expect(health.body.toString('utf8')).toBe('ok');
        });
    });

    test('responds with non-cacheable HTTP 500 without Content-Encoding when a zstd stream fails before headers are sent', async () => {
        const middleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            createStream: () => new Transform({
                transform(_chunk, _encoding, callback) {
                    callback(new Error('pre-header zstd failure'));
                },
            }),
        });

        await withTestServer(middleware, (app) => {
            app.get('/stream-early-fail', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
                response.setHeader('ETag', '"should-be-cleared"');
                response.setHeader('Last-Modified', new Date(0).toUTCString());
                response.write(PAYLOAD);
                response.end();
            });
        }, async (baseUrl) => {
            const response = await getRawResponse(`${baseUrl}/stream-early-fail`, ZSTD_HEADERS);
            expect(response.statusCode).toBe(500);
            expect(response.headers['content-encoding']).toBeUndefined();
            expect(response.headers['cache-control']).toBe('no-store');
            expect(response.headers.etag).toBeUndefined();
            expect(response.headers['last-modified']).toBeUndefined();
        });
    });

    test('aborts buffered zstd fallback after writeHead already sent Content-Encoding: zstd, and falls back uncompressed when headers were not sent', async () => {
        const middleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            createStream: null,
            compressBuffer: () => Promise.reject(new Error('buffered zstd failure')),
        });

        await withTestServer(middleware, (app) => {
            app.get('/buffered-after-writehead', (_request, response) => {
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.write(PAYLOAD.slice(0, 2048));
                response.end(PAYLOAD.slice(2048));
            });
            app.get('/buffered-pre-header', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.write(PAYLOAD.slice(0, 2048));
                response.end(PAYLOAD.slice(2048));
            });
            app.get('/single-shot-pre-header', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.end(PAYLOAD);
            });
            app.get('/flush-headers-before-end', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.flushHeaders();
                response.end(PAYLOAD);
            });
        }, async (baseUrl) => {
            const abortedOutcome = await fetchExpectingAbort(`${baseUrl}/buffered-after-writehead`, ZSTD_HEADERS);
            expect(abortedOutcome.aborted).toBe(true);

            const bufferedFallback = await getRawResponse(`${baseUrl}/buffered-pre-header`, ZSTD_HEADERS);
            expect(bufferedFallback.statusCode).toBe(200);
            expect(bufferedFallback.headers['content-encoding']).toBeUndefined();
            expect(bufferedFallback.body.toString('utf8')).toBe(PAYLOAD);

            const singleShotFallback = await getRawResponse(`${baseUrl}/single-shot-pre-header`, ZSTD_HEADERS);
            expect(singleShotFallback.statusCode).toBe(200);
            expect(singleShotFallback.headers['content-encoding']).toBeUndefined();
            expect(singleShotFallback.body.toString('utf8')).toBe(PAYLOAD);

            const flushedAbort = await fetchExpectingAbort(`${baseUrl}/flush-headers-before-end`, ZSTD_HEADERS);
            expect(flushedAbort.aborted).toBe(true);
        });
    });

    test('passes through uncompressed without throwing when headers were already sent before zstd middleware ran', async () => {
        const app = express();
        app.use((_request, response, next) => {
            response.setHeader('Content-Type', 'application/json');
            response.flushHeaders();
            next();
        });
        app.use(createZstdResponseMiddleware(noopFallback, { threshold: 16 }));
        app.get('/already-flushed', (_request, response) => {
            response.end(PAYLOAD);
        });

        const server = http.createServer(app);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        try {
            const response = await getRawResponse(`${baseUrl}/already-flushed`, ZSTD_HEADERS);
            expect(response.statusCode).toBe(200);
            expect(response.headers['content-encoding']).toBeUndefined();
            expect(response.body.toString('utf8')).toBe(PAYLOAD);
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('aborts single-shot zstd compression if headers were flushed before async rejection', async () => {
        let rejectCompress;
        let markCompressStarted;
        const compressStarted = new Promise(resolve => {
            markCompressStarted = resolve;
        });
        let compressCalls = 0;
        let expressError = null;
        let endCallbackCalled = false;

        const middleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            compressBuffer: () => {
                compressCalls += 1;
                return new Promise((_resolve, reject) => {
                    rejectCompress = reject;
                    markCompressStarted();
                });
            },
        });

        await withTestServer(middleware, (app) => {
            app.get('/single-shot-after-flush', async (_request, response, next) => {
                try {
                    response.setHeader('Content-Type', 'application/json');
                    response.end(PAYLOAD, () => {
                        endCallbackCalled = true;
                    });
                    response.flushHeaders();
                    await compressStarted;
                    rejectCompress(new Error('late single-shot zstd failure'));
                } catch (error) {
                    next(error);
                }
            });
            app.use((error, _request, response, _next) => {
                expressError = error;
                if (!response.headersSent) {
                    response.status(500).end();
                }
            });
        }, async (baseUrl) => {
            const outcome = await fetchExpectingAbort(`${baseUrl}/single-shot-after-flush`, ZSTD_HEADERS);
            await new Promise(resolve => setImmediate(resolve));
            expect(outcome.aborted).toBe(true);
            expect(compressCalls).toBe(1);
            expect(expressError).toBeNull();
            expect(endCallbackCalled).toBe(true);
        });
    });

    test('handles duplicate end/write calls safely across single-shot, streaming, and buffered zstd paths', async () => {
        let bufferedCompressCalls = 0;
        const singleLate = {};
        const streamLate = {};

        // Single-shot and streaming paths with real zstd compression.
        await withTestServer(createZstdResponseMiddleware(noopFallback, { threshold: 16 }), (app) => {
            app.get('/single-shot-double-end', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.end(PAYLOAD);
                singleLate.writeCb = false;
                singleLate.endCb = false;
                singleLate.writeResult = response.write('late', () => {
                    singleLate.writeCb = true;
                });
                response.end('late', () => {
                    singleLate.endCb = true;
                });
            });
            app.get('/stream-double-end', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.write(PAYLOAD.slice(0, 2048));
                response.end(PAYLOAD.slice(2048));
                streamLate.writeCb = false;
                streamLate.endCb = false;
                streamLate.writeResult = response.write('late', () => {
                    streamLate.writeCb = true;
                });
                response.end('late', () => {
                    streamLate.endCb = true;
                });
            });
        }, async (baseUrl) => {
            const single = await getRawResponse(`${baseUrl}/single-shot-double-end`, ZSTD_HEADERS);
            expect(single.statusCode).toBe(200);
            expect(single.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(single.body).toString('utf8')).toBe(PAYLOAD);
            expect(singleLate).toEqual({ writeResult: false, writeCb: true, endCb: true });

            const streamed = await getRawResponse(`${baseUrl}/stream-double-end`, ZSTD_HEADERS);
            expect(streamed.statusCode).toBe(200);
            expect(streamed.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(streamed.body).toString('utf8')).toBe(PAYLOAD);
            expect(streamLate).toEqual({ writeResult: false, writeCb: true, endCb: true });
        });

        // Buffered fallback path must compress strictly once even when end() is called twice.
        const bufferedMiddleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            createStream: null,
            compressBuffer: async (buf) => {
                bufferedCompressCalls += 1;
                return buf;
            },
        });
        await withTestServer(bufferedMiddleware, (app) => {
            app.get('/buffered-double-end', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.write(PAYLOAD);
                response.end();
                response.write('late');
                response.end();
            });
        }, async (baseUrl) => {
            const response = await getRawResponse(`${baseUrl}/buffered-double-end`, ZSTD_HEADERS);
            expect(response.statusCode).toBe(200);
            expect(bufferedCompressCalls).toBe(1);
            expect(response.body.toString('utf8')).toBe(PAYLOAD);
        });
    });

    test('skips zstd stream allocation and buffer compression when the client disconnects before the first write or end', async () => {
        let streamsCreated = 0;
        let compressCalls = 0;
        const middleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            createStream: () => {
                streamsCreated += 1;
                return new Transform({
                    transform(chunk, _encoding, callback) {
                        callback(null, chunk);
                    },
                });
            },
            compressBuffer: async (buf) => {
                compressCalls += 1;
                return buf;
            },
        });

        let finishWriteRoute;
        let finishEndRoute;
        const writeRouteDone = new Promise(resolve => {
            finishWriteRoute = resolve;
        });
        const endRouteDone = new Promise(resolve => {
            finishEndRoute = resolve;
        });

        const routeReady = {
            '/abort-before-write': null,
            '/abort-before-end': null,
        };
        const routeEntered = {
            '/abort-before-write': new Promise(resolve => {
                routeReady['/abort-before-write'] = resolve;
            }),
            '/abort-before-end': new Promise(resolve => {
                routeReady['/abort-before-end'] = resolve;
            }),
        };

        await withTestServer(middleware, (app) => {
            app.get('/abort-before-write', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.once('close', () => {
                    response.write(PAYLOAD);
                    response.end();
                    finishWriteRoute();
                });
                routeReady['/abort-before-write']();
            });
            app.get('/abort-before-end', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.once('close', () => {
                    response.end(PAYLOAD);
                    finishEndRoute();
                });
                routeReady['/abort-before-end']();
            });
        }, async (baseUrl) => {
            for (const route of ['/abort-before-write', '/abort-before-end']) {
                await new Promise((resolve) => {
                    let settled = false;
                    const done = () => {
                        if (!settled) {
                            settled = true;
                            resolve();
                        }
                    };
                    const req = http.get(`${baseUrl}${route}`, { headers: ZSTD_HEADERS });
                    req.once('error', done);
                    req.once('close', done);
                    routeEntered[route].then(() => req.destroy());
                });
            }

            await Promise.all([writeRouteDone, endRouteDone]);
            expect(streamsCreated).toBe(0);
            expect(compressCalls).toBe(0);
        });
    });

    test('falls back cleanly to uncompressed passthrough if createStream throws synchronously', async () => {
        const middleware = createZstdResponseMiddleware(noopFallback, {
            threshold: 16,
            createStream: () => {
                throw new Error('zstd stream init failed');
            },
        });

        await withTestServer(middleware, (app) => {
            app.get('/sync-init-throw', (_request, response) => {
                response.setHeader('Content-Type', 'application/json');
                response.write(PAYLOAD.slice(0, 2048));
                response.end(PAYLOAD.slice(2048));
            });
        }, async (baseUrl) => {
            const response = await getRawResponse(`${baseUrl}/sync-init-throw`, ZSTD_HEADERS);
            expect(response.statusCode).toBe(200);
            expect(response.headers['content-encoding']).toBeUndefined();
            expect(response.body.toString('utf8')).toBe(PAYLOAD);
        });
    });
});
