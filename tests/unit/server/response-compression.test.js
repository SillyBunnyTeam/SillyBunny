/* global globalThis */
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';

import getResponseCompressionMiddleware, {
    MAX_CONCURRENT_STATIC_WARMS,
    MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES,
    MAX_QUEUED_STATIC_WARMS,
    createCompressedStaticMiddleware,
    createStaticCompressionCache,
    createZstdResponseMiddleware,
    resolveStaticRequest,
    shouldCompressResponse,
} from '../../../src/middleware/response-compression.js';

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

describe('compressed static revalidation parity, capture, and warm concurrency cap', () => {
    const tempDirs = [];
    const STATIC_BODY = `export const payload = "${'static-cache-parity-'.repeat(300)}";\n`;
    const PROXIED_BR_HEADERS = {
        'Accept-Encoding': 'br, gzip',
        'Via': '1.1 edge',
    };

    function makeTempDir(prefix) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    }

    function sendHttpRequest(url, { method = 'GET', headers = {}, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
        return new Promise((resolve, reject) => {
            const request = http.request(url, { method, headers });
            request.setTimeout(timeoutMs, () => request.destroy(new Error(`Request timed out: ${method} ${url}`)));
            request.once('error', reject);
            request.once('response', (response) => {
                const chunks = [];
                response.on('data', chunk => chunks.push(chunk));
                response.once('error', reject);
                response.once('end', () => {
                    resolve({
                        statusCode: response.statusCode,
                        headers: response.headers,
                        body: Buffer.concat(chunks),
                    });
                });
            });
            request.end();
        });
    }

    async function withServer(app, run) {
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

    afterEach(() => {
        jest.restoreAllMocks();
        while (tempDirs.length > 0) {
            fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
        }
    });

    test('matches express.static on cold-to-warm first revalidation, If-Modified-Since, Cache-Control: no-cache, 304 headers, Range + If-Range, and If-Match', async () => {
        const staticRoot = makeTempDir('sb-static-reval-');
        const filePath = path.join(staticRoot, 'app.js');
        fs.writeFileSync(filePath, STATIC_BODY, 'utf8');
        // Fractional milliseconds exercise Node.js rounding in `stat.mtime.getTime()` versus `Math.trunc(stat.mtimeMs)`.
        const fractionalSeconds = 1_700_000_000.6789;
        fs.utimesSync(filePath, fractionalSeconds, fractionalSeconds);

        const setHeaders = (res) => {
            res.setHeader('Cache-Control', 'no-cache');
        };
        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });

        const cachedApp = express();
        cachedApp.use(getResponseCompressionMiddleware({ env: {} }));
        cachedApp.use(createCompressedStaticMiddleware(staticRoot, {
            cache,
            preferGzip: false,
            env: {},
            setHeaders,
        }));
        cachedApp.use(express.static(staticRoot, { setHeaders }));

        const referenceApp = express();
        referenceApp.use(getResponseCompressionMiddleware({ env: {} }));
        referenceApp.use(express.static(staticRoot, { setHeaders }));

        await withServer(cachedApp, async (cachedBaseUrl) => {
            await withServer(referenceApp, async (referenceBaseUrl) => {
                const coldCached = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers: PROXIED_BR_HEADERS });
                const coldRef = await sendHttpRequest(`${referenceBaseUrl}/app.js`, { headers: PROXIED_BR_HEADERS });

                expect(coldCached.statusCode).toBe(200);
                expect(coldCached.headers['content-encoding']).toBe('br');
                expect(coldCached.headers.etag).toBe(coldRef.headers.etag);
                expect(coldCached.headers.etag).toMatch(/^W\/"/);
                expect(coldCached.headers['last-modified']).toBe(coldRef.headers['last-modified']);
                expect(zlib.brotliDecompressSync(coldCached.body).toString('utf8')).toBe(STATIC_BODY);
                expect(cache.stats().entries).toBe(1);

                const etag = coldCached.headers.etag;
                const lastModified = coldCached.headers['last-modified'];
                const lastModifiedMs = Date.parse(lastModified);
                const olderHttpDate = new Date(lastModifiedMs - 3_600_000).toUTCString();
                const newerHttpDate = new Date(lastModifiedMs + 3_600_000).toUTCString();

                const conditionalCases = [
                    ['first revalidation after warm-up via cold ETag', { 'If-None-Match': etag }, 304],
                    ['strong form of ETag in If-None-Match', { 'If-None-Match': etag.replace(/^W\//, '') }, 304],
                    ['comma-separated ETag list', { 'If-None-Match': `W/"other", ${etag}` }, 304],
                    ['wildcard If-None-Match', { 'If-None-Match': '*' }, 304],
                    ['If-Modified-Since equal to Last-Modified', { 'If-Modified-Since': lastModified }, 304],
                    ['If-Modified-Since newer than Last-Modified', { 'If-Modified-Since': newerHttpDate }, 304],
                    ['If-Modified-Since older than Last-Modified', { 'If-Modified-Since': olderHttpDate }, 200],
                    ['invalid If-Modified-Since date', { 'If-Modified-Since': 'not-a-date' }, 200],
                    ['matching If-None-Match and fresh If-Modified-Since', { 'If-None-Match': etag, 'If-Modified-Since': lastModified }, 304],
                    ['matching If-None-Match and stale If-Modified-Since', { 'If-None-Match': etag, 'If-Modified-Since': olderHttpDate }, 200],
                    ['stale If-None-Match and fresh If-Modified-Since', { 'If-None-Match': 'W/"stale"', 'If-Modified-Since': newerHttpDate }, 200],
                    ['If-None-Match bypassed by Cache-Control: no-cache', { 'If-None-Match': etag, 'Cache-Control': 'no-cache' }, 200],
                    ['If-Modified-Since bypassed by Cache-Control: max-age=0, no-cache', { 'If-Modified-Since': lastModified, 'Cache-Control': 'max-age=0, no-cache' }, 200],
                    ['If-None-Match allowed with Cache-Control: max-age=0', { 'If-None-Match': etag, 'Cache-Control': 'max-age=0' }, 304],
                ];

                for (const [label, extraHeaders, expectedStatus] of conditionalCases) {
                    const headers = { ...PROXIED_BR_HEADERS, ...extraHeaders };
                    const cachedRes = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers });
                    const refRes = await sendHttpRequest(`${referenceBaseUrl}/app.js`, { headers });

                    expect({ label, status: cachedRes.statusCode }).toEqual({ label, status: expectedStatus });
                    expect({ label, status: cachedRes.statusCode }).toEqual({ label, status: refRes.statusCode });
                    expect({ label, etag: cachedRes.headers.etag }).toEqual({ label, etag: refRes.headers.etag });
                    expect({ label, lastModified: cachedRes.headers['last-modified'] }).toEqual({ label, lastModified: refRes.headers['last-modified'] });
                    expect({ label, cacheControl: cachedRes.headers['cache-control'] }).toEqual({ label, cacheControl: refRes.headers['cache-control'] });

                    const is304 = expectedStatus === 304;
                    expect({
                        label,
                        body: is304 ? cachedRes.body.length : zlib.brotliDecompressSync(cachedRes.body).toString('utf8'),
                        contentType: is304 ? cachedRes.headers['content-type'] : Boolean(cachedRes.headers['content-type']),
                        contentEncoding: cachedRes.headers['content-encoding'],
                        hasContentLength: cachedRes.headers['content-length'] !== undefined,
                        varyHasAcceptEncoding: cachedRes.headers.vary?.toLowerCase().includes('accept-encoding') ?? false,
                    }).toEqual({
                        label,
                        body: is304 ? 0 : STATIC_BODY,
                        contentType: is304 ? undefined : true,
                        contentEncoding: is304 ? undefined : 'br',
                        hasContentLength: !is304,
                        varyHasAcceptEncoding: true,
                    });
                }

                // RFC 9110 section 8.8.3 gives an entity tag one optional `W/` prefix, so `W/W/"..."` is not an entity tag.
                // The cache treats it as no match and sends the body. `fresh`, behind `express.static`, accepts it and answers 304.
                // This stays the one known difference from the route: an extra body is safe, a 304 for a malformed tag is not asked for.
                const doubleWeakHeaders = { ...PROXIED_BR_HEADERS, 'If-None-Match': `W/${etag}` };
                const doubleWeak = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers: doubleWeakHeaders });
                const doubleWeakRef = await sendHttpRequest(`${referenceBaseUrl}/app.js`, { headers: doubleWeakHeaders });
                expect(doubleWeak.statusCode).toBe(200);
                expect(doubleWeakRef.statusCode).toBe(304);

                const warmHead200 = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { method: 'HEAD', headers: PROXIED_BR_HEADERS });
                expect(warmHead200.statusCode).toBe(200);
                expect(warmHead200.headers['content-encoding']).toBe('br');
                expect(Number(warmHead200.headers['content-length'])).toBeGreaterThan(0);
                expect(warmHead200.body.length).toBe(0);

                const warmHead304 = await sendHttpRequest(`${cachedBaseUrl}/app.js`, {
                    method: 'HEAD',
                    headers: { ...PROXIED_BR_HEADERS, 'If-Modified-Since': lastModified },
                });
                expect(warmHead304.statusCode).toBe(304);
                expect(warmHead304.headers['content-type']).toBeUndefined();
                expect(warmHead304.headers['content-encoding']).toBeUndefined();
                expect(warmHead304.headers['content-length']).toBeUndefined();
                expect(warmHead304.body.length).toBe(0);

                const warmHit = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers: PROXIED_BR_HEADERS });
                expect(warmHit.statusCode).toBe(200);
                expect(warmHit.headers.etag).toBe(etag);
                expect(cache.stats().hits).toBeGreaterThanOrEqual(conditionalCases.length);

                const rangeAndPreconditionCases = [
                    ['Range + If-Range with Last-Modified', { Range: 'bytes=0-15', 'If-Range': warmHit.headers['last-modified'] }, 206],
                    ['Range + If-Range with warm ETag', { Range: 'bytes=0-15', 'If-Range': warmHit.headers.etag }, 206],
                    ['Range + If-Range with stale ETag', { Range: 'bytes=0-15', 'If-Range': '"stale-etag"' }, 200],
                    ['If-Match with warm ETag', { 'If-Match': warmHit.headers.etag }, 200],
                    ['If-Match with stale ETag', { 'If-Match': '"stale-etag"' }, 412],
                    ['If-Unmodified-Since equal to Last-Modified', { 'If-Unmodified-Since': warmHit.headers['last-modified'] }, 200],
                    ['If-Unmodified-Since older than Last-Modified', { 'If-Unmodified-Since': olderHttpDate }, 412],
                ];

                for (const [label, extraHeaders, expectedStatus] of rangeAndPreconditionCases) {
                    const headers = { ...PROXIED_BR_HEADERS, ...extraHeaders };
                    const cachedRes = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers });
                    const refRes = await sendHttpRequest(`${referenceBaseUrl}/app.js`, { headers });

                    expect({ label, status: cachedRes.statusCode }).toEqual({ label, status: expectedStatus });
                    expect({ label, status: cachedRes.statusCode }).toEqual({ label, status: refRes.statusCode });
                    expect({ label, contentRange: cachedRes.headers['content-range'] }).toEqual({ label, contentRange: refRes.headers['content-range'] });
                    expect({
                        label,
                        partialSlice: expectedStatus === 206 ? cachedRes.body.toString('utf8') : null,
                    }).toEqual({
                        label,
                        partialSlice: expectedStatus === 206 ? STATIC_BODY.slice(0, 16) : null,
                    });
                }

                cache.clear();
                const afterEviction = await sendHttpRequest(`${cachedBaseUrl}/app.js`, {
                    headers: { ...PROXIED_BR_HEADERS, 'If-None-Match': warmHit.headers.etag },
                });
                expect(afterEviction.statusCode).toBe(304);
                expect(cache.stats().entries).toBe(0);
            });
        });
    });

    test('captures cold compressed static responses once without double-compressing, and skips warming on 304, HEAD, or oversized output', async () => {
        const staticRoot = makeTempDir('sb-static-capture-');
        const brFile = path.join(staticRoot, 'br.js');
        const gzipFile = path.join(staticRoot, 'gzip.js');
        const headFile = path.join(staticRoot, 'head.js');
        const tinyCapFile = path.join(staticRoot, 'tiny-cap.js');
        fs.writeFileSync(brFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(gzipFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(headFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(tinyCapFile, STATIC_BODY, 'utf8');

        function createFinishTracker() {
            let pendingFinish = Promise.resolve();
            const middleware = (_request, response, next) => {
                pendingFinish = new Promise((resolve) => {
                    response.once('finish', resolve);
                    response.once('close', resolve);
                });
                next();
            };
            return {
                middleware,
                waitForFinish: async () => {
                    await pendingFinish;
                    await new Promise(resolve => setImmediate(resolve));
                },
            };
        }

        const brCache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const brWarmSpy = jest.spyOn(brCache, 'warm');
        const brSetSpy = jest.spyOn(brCache, 'set');
        const brFinish = createFinishTracker();

        const brApp = express();
        brApp.use(brFinish.middleware);
        brApp.use(getResponseCompressionMiddleware({ env: {} }));
        brApp.use(createCompressedStaticMiddleware(staticRoot, { cache: brCache, preferGzip: false, env: {} }));
        brApp.use(express.static(staticRoot));

        await withServer(brApp, async (baseUrl) => {
            const coldHead = await sendHttpRequest(`${baseUrl}/head.js`, { method: 'HEAD', headers: PROXIED_BR_HEADERS });
            await brFinish.waitForFinish();
            expect(coldHead.statusCode).toBe(200);
            expect(brWarmSpy).not.toHaveBeenCalled();
            expect(brCache.stats().entries).toBe(0);

            const coldBr = await sendHttpRequest(`${baseUrl}/br.js`, { headers: PROXIED_BR_HEADERS });
            await brFinish.waitForFinish();
            expect(coldBr.statusCode).toBe(200);
            expect(coldBr.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(coldBr.body).toString('utf8')).toBe(STATIC_BODY);
            expect(brWarmSpy).not.toHaveBeenCalled();
            expect(brSetSpy).toHaveBeenCalledTimes(1);
            expect(brCache.stats().entries).toBe(1);

            const warmBr = await sendHttpRequest(`${baseUrl}/br.js`, { headers: PROXIED_BR_HEADERS });
            await brFinish.waitForFinish();
            expect(warmBr.statusCode).toBe(200);
            expect(warmBr.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(warmBr.body).toString('utf8')).toBe(STATIC_BODY);
            expect(brCache.stats().hits).toBe(1);

            const coldGzip = await sendHttpRequest(`${baseUrl}/gzip.js`, {
                headers: { 'Accept-Encoding': 'gzip', 'Via': '1.1 edge' },
            });
            await brFinish.waitForFinish();
            expect(coldGzip.statusCode).toBe(200);
            expect(coldGzip.headers['content-encoding']).toBe('gzip');
            expect(zlib.gunzipSync(coldGzip.body).toString('utf8')).toBe(STATIC_BODY);
            expect(brWarmSpy).not.toHaveBeenCalled();
            expect(brSetSpy).toHaveBeenCalledTimes(2);
            expect(brCache.stats().entries).toBe(2);

            const cold304 = await sendHttpRequest(`${baseUrl}/head.js`, {
                headers: { ...PROXIED_BR_HEADERS, 'If-None-Match': coldHead.headers.etag },
            });
            await brFinish.waitForFinish();
            expect(cold304.statusCode).toBe(304);
            expect(brWarmSpy).not.toHaveBeenCalled();
            expect(brCache.stats().entries).toBe(2);
        });

        const customEtagCache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const customEtagWarmSpy = jest.spyOn(customEtagCache, 'warm');
        const customEtagFinish = createFinishTracker();
        const customSetHeaders = (res) => {
            res.setHeader('ETag', 'W/"custom-tag"');
        };
        const customEtagApp = express();
        customEtagApp.use(customEtagFinish.middleware);
        customEtagApp.use(getResponseCompressionMiddleware({ env: {} }));
        customEtagApp.use(createCompressedStaticMiddleware(staticRoot, {
            cache: customEtagCache,
            preferGzip: false,
            env: {},
            setHeaders: customSetHeaders,
        }));
        customEtagApp.use(express.static(staticRoot, { setHeaders: customSetHeaders }));

        await withServer(customEtagApp, async (baseUrl) => {
            const coldCustom = await sendHttpRequest(`${baseUrl}/br.js`, { headers: PROXIED_BR_HEADERS });
            await customEtagFinish.waitForFinish();
            expect(coldCustom.statusCode).toBe(200);
            expect(coldCustom.headers.etag).toBe('W/"custom-tag"');
            expect(customEtagWarmSpy).not.toHaveBeenCalled();
            expect(customEtagCache.stats().entries).toBe(1);

            const warmCustom304 = await sendHttpRequest(`${baseUrl}/br.js`, {
                headers: { ...PROXIED_BR_HEADERS, 'If-None-Match': 'W/"custom-tag"' },
            });
            await customEtagFinish.waitForFinish();
            expect(warmCustom304.statusCode).toBe(304);
            expect(warmCustom304.headers.etag).toBe('W/"custom-tag"');
            expect(customEtagCache.stats().hits).toBe(1);
        });

        const tinyCache = createStaticCompressionCache({ maxBytes: 16 });
        const tinyWarmSpy = jest.spyOn(tinyCache, 'warm');
        const tinyFinish = createFinishTracker();
        const tinyApp = express();
        tinyApp.use(tinyFinish.middleware);
        tinyApp.use(getResponseCompressionMiddleware({ env: {} }));
        tinyApp.use(createCompressedStaticMiddleware(staticRoot, { cache: tinyCache, preferGzip: false, env: {} }));
        tinyApp.use(express.static(staticRoot));

        await withServer(tinyApp, async (baseUrl) => {
            const res = await sendHttpRequest(`${baseUrl}/tiny-cap.js`, { headers: PROXIED_BR_HEADERS });
            await tinyFinish.waitForFinish();
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(res.body).toString('utf8')).toBe(STATIC_BODY);
            expect(tinyWarmSpy).not.toHaveBeenCalled();
            expect(tinyCache.stats().entries).toBe(0);
        });

        const mismatchCache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const mismatchWarmSpy = jest.spyOn(mismatchCache, 'warm');
        const mismatchFinish = createFinishTracker();
        const mismatchApp = express();
        mismatchApp.use(mismatchFinish.middleware);
        mismatchApp.use(getResponseCompressionMiddleware({ env: {} }));
        mismatchApp.use(createCompressedStaticMiddleware(staticRoot, { cache: mismatchCache, preferGzip: true, env: {} }));
        mismatchApp.use(express.static(staticRoot));

        try {
            await withServer(mismatchApp, async (baseUrl) => {
                const miss = await sendHttpRequest(`${baseUrl}/br.js`, { headers: PROXIED_BR_HEADERS });
                await mismatchFinish.waitForFinish();
                expect(miss.statusCode).toBe(200);
                expect(miss.headers['content-encoding']).toBe('br');
                expect(mismatchWarmSpy).toHaveBeenCalledTimes(1);
                await mismatchWarmSpy.mock.results[0].value;
                expect(mismatchCache.stats().entries).toBe(1);
                expect(mismatchCache.get(brFile, fs.statSync(brFile), 'gzip')).not.toBeNull();
                expect(mismatchCache.get(brFile, fs.statSync(brFile), 'br')).toBeNull();
            });
        } finally {
            mismatchCache.clear();
            await Promise.allSettled(mismatchWarmSpy.mock.results.map(result => result.value));
        }

        const originalBun = Object.getOwnPropertyDescriptor(globalThis, 'Bun');
        if (!originalBun) {
            Object.defineProperty(globalThis, 'Bun', {
                value: { version: '1.4.5' },
                configurable: true,
                writable: true,
            });
        }
        const defaultBunCache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const defaultBunWarmSpy = jest.spyOn(defaultBunCache, 'warm');
        const defaultBunSetSpy = jest.spyOn(defaultBunCache, 'set');
        const defaultBunFinish = createFinishTracker();
        const defaultBunApp = express();
        defaultBunApp.use(defaultBunFinish.middleware);
        defaultBunApp.use(getResponseCompressionMiddleware({ env: {} }));
        defaultBunApp.use(createCompressedStaticMiddleware(staticRoot, { cache: defaultBunCache, env: {} }));
        defaultBunApp.use(express.static(staticRoot));

        try {
            await withServer(defaultBunApp, async (baseUrl) => {
                const cold = await sendHttpRequest(`${baseUrl}/br.js`, { headers: PROXIED_BR_HEADERS });
                await defaultBunFinish.waitForFinish();
                expect(cold.statusCode).toBe(200);
                expect(cold.headers['content-encoding']).toBe('br');
                expect(zlib.brotliDecompressSync(cold.body).toString('utf8')).toBe(STATIC_BODY);
                expect(defaultBunWarmSpy).not.toHaveBeenCalled();
                expect(defaultBunSetSpy).toHaveBeenCalledTimes(1);
                expect(defaultBunSetSpy.mock.calls[0][2]).toBe('br');

                const warm = await sendHttpRequest(`${baseUrl}/br.js`, { headers: PROXIED_BR_HEADERS });
                await defaultBunFinish.waitForFinish();
                expect(warm.statusCode).toBe(200);
                expect(warm.headers['content-encoding']).toBe('br');
                expect(zlib.brotliDecompressSync(warm.body).toString('utf8')).toBe(STATIC_BODY);
                expect(defaultBunCache.stats().hits).toBe(1);
            });
        } finally {
            defaultBunCache.clear();
            if (!originalBun) {
                delete globalThis.Bun;
            }
        }
    });

    test('caps static cache warm concurrency globally across cache instances, cancels queued warms on clear(), and bounds queue depth', async () => {
        const staticRoot = makeTempDir('sb-static-cap-');
        const files = [];
        for (let i = 0; i < 8; i += 1) {
            const filePath = path.join(staticRoot, `asset-${i}.js`);
            fs.writeFileSync(filePath, `export const id = ${i}; export const pad = "${'concurrency-'.repeat(300)}";\n`, 'utf8');
            files.push({ filePath, stat: fs.statSync(filePath) });
        }

        const realReadFile = fs.promises.readFile.bind(fs.promises);
        let activeReads = 0;
        let peakActiveReads = 0;
        let allowImmediateReads = false;
        let failNextPath = null;
        const heldReads = [];
        const readWaiters = [];
        const notifyReadWaiters = () => {
            while (readWaiters.length > 0) {
                readWaiters.shift()();
            }
        };
        const waitForHeldCount = async (expectedCount) => {
            while (heldReads.length < expectedCount) {
                await new Promise(resolve => readWaiters.push(resolve));
            }
        };

        jest.spyOn(fs.promises, 'readFile').mockImplementation(async (targetPath, ...rest) => {
            if (typeof targetPath === 'string' && targetPath.startsWith(staticRoot)) {
                activeReads += 1;
                peakActiveReads = Math.max(peakActiveReads, activeReads);
                try {
                    if (!allowImmediateReads) {
                        await new Promise(resolve => {
                            heldReads.push({ filePath: targetPath, release: resolve });
                            notifyReadWaiters();
                        });
                    }
                    if (failNextPath && targetPath === failNextPath) {
                        failNextPath = null;
                        throw new Error('simulated read failure');
                    }
                    return await realReadFile(targetPath, ...rest);
                } finally {
                    activeReads -= 1;
                }
            }
            return realReadFile(targetPath, ...rest);
        });

        const drainHeldReads = async (pendingJobs) => {
            let remaining = pendingJobs.length;
            const onSettle = () => {
                remaining -= 1;
                notifyReadWaiters();
            };
            for (const job of pendingJobs) {
                job.then(onSettle, onSettle);
            }
            while (remaining > 0) {
                if (heldReads.length > 0) {
                    heldReads.shift().release();
                } else {
                    await new Promise(resolve => readWaiters.push(resolve));
                }
            }
        };

        const cacheA = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const cacheB = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const queueCache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const allStartedJobs = [];

        try {
            const jobs = files.map((file, index) => (index % 2 === 0 ? cacheA : cacheB).warm(file.filePath, file.stat, 'gzip'));
            allStartedJobs.push(...jobs);
            await waitForHeldCount(MAX_CONCURRENT_STATIC_WARMS);
            await new Promise(resolve => setImmediate(resolve));

            expect(activeReads).toBe(MAX_CONCURRENT_STATIC_WARMS);
            expect(peakActiveReads).toBe(MAX_CONCURRENT_STATIC_WARMS);
            expect(heldReads.length).toBe(MAX_CONCURRENT_STATIC_WARMS);

            await drainHeldReads(jobs);

            const results = await Promise.all(jobs);
            expect(results.every(Boolean)).toBe(true);
            expect(peakActiveReads).toBe(MAX_CONCURRENT_STATIC_WARMS);
            expect(cacheA.stats().entries).toBe(4);
            expect(cacheB.stats().entries).toBe(4);
            expect(cacheA.stats().inFlight).toBe(0);
            expect(cacheB.stats().inFlight).toBe(0);

            cacheA.clear();
            cacheB.clear();
            peakActiveReads = 0;

            const cacheAJobs = files.slice(0, 4).map(file => cacheA.warm(file.filePath, file.stat, 'gzip'));
            const cacheBJobs = files.slice(4, 6).map(file => cacheB.warm(file.filePath, file.stat, 'gzip'));
            allStartedJobs.push(...cacheAJobs, ...cacheBJobs);
            await waitForHeldCount(MAX_CONCURRENT_STATIC_WARMS);

            expect(heldReads.length).toBe(MAX_CONCURRENT_STATIC_WARMS);
            cacheA.clear();

            await expect(cacheAJobs[2]).resolves.toBeNull();
            await expect(cacheAJobs[3]).resolves.toBeNull();

            await drainHeldReads([...cacheAJobs, ...cacheBJobs]);

            expect(await Promise.all(cacheAJobs)).toEqual([null, null, null, null]);
            expect((await Promise.all(cacheBJobs)).every(Boolean)).toBe(true);
            expect(peakActiveReads).toBeLessThanOrEqual(MAX_CONCURRENT_STATIC_WARMS);
            expect(cacheA.stats().entries).toBe(0);
            expect(cacheA.stats().inFlight).toBe(0);
            expect(cacheB.stats().entries).toBe(2);
            expect(cacheB.stats().inFlight).toBe(0);

            const activeHolders = files.slice(0, MAX_CONCURRENT_STATIC_WARMS).map(file => cacheA.warm(file.filePath, file.stat, 'gzip'));
            allStartedJobs.push(...activeHolders);
            await waitForHeldCount(MAX_CONCURRENT_STATIC_WARMS);
            expect(heldReads.length).toBe(MAX_CONCURRENT_STATIC_WARMS);

            const rawPayload = Buffer.from(STATIC_BODY, 'utf8');
            const syntheticStat = { size: rawPayload.byteLength, mtimeMs: 1_700_000_000_000 };
            const queuedPromises = [];
            for (let i = 0; i < MAX_QUEUED_STATIC_WARMS; i += 1) {
                queuedPromises.push(queueCache.warm(path.join(staticRoot, `queued-${i}.js`), syntheticStat, 'gzip', rawPayload));
            }
            allStartedJobs.push(...queuedPromises);

            const droppedResult = await queueCache.warm(path.join(staticRoot, 'overflow.js'), syntheticStat, 'gzip', rawPayload);
            expect(droppedResult).toBeNull();
            expect(queueCache.stats().inFlight).toBe(MAX_QUEUED_STATIC_WARMS);

            queueCache.clear();
            expect((await Promise.all(queuedPromises)).every(entry => entry === null)).toBe(true);
            expect(queueCache.stats().inFlight).toBe(0);

            await drainHeldReads(activeHolders);
            await Promise.all(activeHolders);

            cacheA.clear();
            allowImmediateReads = true;
            failNextPath = files[0].filePath;
            const errorWave = files.slice(0, 4).map(file => cacheA.warm(file.filePath, file.stat, 'gzip'));
            allStartedJobs.push(...errorWave);
            const errorWaveResults = await Promise.all(errorWave);
            expect(errorWaveResults[0]).toBeNull();
            expect(errorWaveResults.slice(1).every(Boolean)).toBe(true);
            expect(cacheA.stats().entries).toBe(3);
            expect(cacheA.stats().inFlight).toBe(0);
        } finally {
            allowImmediateReads = true;
            cacheA.clear();
            cacheB.clear();
            queueCache.clear();
            while (heldReads.length > 0) {
                heldReads.shift().release();
            }
            await Promise.allSettled(allStartedJobs);
        }
    });

    test('disarms or supersedes an earlier static mount capture when a chained static mount answers warm or cold', async () => {
        const firstRoot = makeTempDir('sb-static-chain-a-');
        const secondRoot = makeTempDir('sb-static-chain-b-');
        const firstBody = `export const fromFirst = "${'first-root-'.repeat(300)}";\n`;
        const secondBody = `export const fromSecond = "${'second-root-'.repeat(300)}";\n`;
        const warmSecondBody = `export const fromSecondWarm = "${'second-warm-'.repeat(300)}";\n`;
        const firstFile = path.join(firstRoot, 'shared.js');
        const secondFile = path.join(secondRoot, 'shared.js');
        const firstColdFile = path.join(firstRoot, 'cold-chain.js');
        const secondColdFile = path.join(secondRoot, 'cold-chain.js');
        fs.writeFileSync(firstFile, firstBody, 'utf8');
        fs.writeFileSync(secondFile, warmSecondBody, 'utf8');
        fs.writeFileSync(firstColdFile, firstBody, 'utf8');
        fs.writeFileSync(secondColdFile, secondBody, 'utf8');

        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        await cache.warm(secondFile, fs.statSync(secondFile), 'br');
        const warmSpy = jest.spyOn(cache, 'warm');

        const pendingFinishes = [];
        const waitForAllFinishes = async () => {
            await Promise.all(pendingFinishes.splice(0));
            await new Promise(resolve => setImmediate(resolve));
        };
        const app = express();
        app.use((_request, response, next) => {
            pendingFinishes.push(new Promise((resolve) => {
                response.once('finish', resolve);
                response.once('close', resolve);
            }));
            next();
        });
        app.use(getResponseCompressionMiddleware({ env: {} }));
        // Omit express.static(firstRoot) so the first mount arms capture and falls through to secondRoot.
        app.use(createCompressedStaticMiddleware(firstRoot, { cache, preferGzip: false, env: {} }));
        app.use(createCompressedStaticMiddleware(secondRoot, { cache, preferGzip: false, env: {} }));
        app.use(express.static(secondRoot));

        await withServer(app, async (baseUrl) => {
            const warmChained = await sendHttpRequest(`${baseUrl}/shared.js`, { headers: PROXIED_BR_HEADERS });
            await waitForAllFinishes();
            expect(warmChained.statusCode).toBe(200);
            expect(warmChained.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(warmChained.body).toString('utf8')).toBe(warmSecondBody);
            expect(warmSpy).not.toHaveBeenCalled();
            expect(cache.get(firstFile, fs.statSync(firstFile), 'br')).toBeNull();

            const coldChained = await sendHttpRequest(`${baseUrl}/cold-chain.js`, { headers: PROXIED_BR_HEADERS });
            await waitForAllFinishes();
            expect(coldChained.statusCode).toBe(200);
            expect(coldChained.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(coldChained.body).toString('utf8')).toBe(secondBody);
            expect(warmSpy).not.toHaveBeenCalled();
            expect(cache.get(firstColdFile, fs.statSync(firstColdFile), 'br')).toBeNull();
            expect(cache.get(secondColdFile, fs.statSync(secondColdFile), 'br')).not.toBeNull();
        });
    });

    test('does not populate the cache when the client disconnects before arm, before send, mid-stream, or on socket-only close, and releases capture ownership', async () => {
        const staticRoot = makeTempDir('sb-static-abort-');
        const asyncDropFile = path.join(staticRoot, 'async-drop.js');
        const preSendFile = path.join(staticRoot, 'pre-send.js');
        const midStreamFile = path.join(staticRoot, 'mid-stream.js');
        const socketDropFile = path.join(staticRoot, 'socket-drop.js');
        const keepAliveFile = path.join(staticRoot, 'keep-alive.js');
        fs.writeFileSync(asyncDropFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(preSendFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(midStreamFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(socketDropFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(keepAliveFile, STATIC_BODY, 'utf8');

        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const warmSpy = jest.spyOn(cache, 'warm');

        let markAsyncEntered;
        let markAsyncDone;
        const asyncEntered = new Promise(resolve => {
            markAsyncEntered = resolve;
        });
        const asyncDone = new Promise(resolve => {
            markAsyncDone = resolve;
        });
        let interceptAsyncDrop = true;

        let releasePreSend;
        let markPreSendEntered;
        const preSendEntered = new Promise(resolve => {
            markPreSendEntered = resolve;
        });
        const preSendClosed = new Promise(resolve => {
            releasePreSend = resolve;
        });

        let markMidStreamClosed;
        const midStreamClosed = new Promise(resolve => {
            markMidStreamClosed = resolve;
        });
        let interceptMidStream = true;
        const midStreamStat = fs.statSync(midStreamFile);
        const midStreamEtag = `W/"${midStreamStat.size.toString(16)}-${midStreamStat.mtime.getTime().toString(16)}"`;

        const app = express();
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.use((request, response, next) => {
            if (request.path === '/async-drop.js' && interceptAsyncDrop) {
                interceptAsyncDrop = false;
                markAsyncEntered();
                response.once('close', () => {
                    next();
                    markAsyncDone();
                });
                return;
            }
            next();
        });
        app.use(createCompressedStaticMiddleware(staticRoot, { cache, preferGzip: false, env: {} }));
        app.use((request, response, next) => {
            if (request.path === '/pre-send.js') {
                markPreSendEntered();
                response.once('close', releasePreSend);
                preSendClosed.then(() => {
                    if (!response.destroyed) {
                        next();
                    }
                });
                return;
            }
            if (request.path === '/mid-stream.js' && interceptMidStream) {
                interceptMidStream = false;
                response.once('close', markMidStreamClosed);
                response.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                response.setHeader('ETag', midStreamEtag);
                response.write(STATIC_BODY.slice(0, 3000));
                response.flush?.();
                return;
            }
            next();
        });
        app.use(express.static(staticRoot));

        await withServer(app, async (baseUrl) => {
            await new Promise((resolve, reject) => {
                let settled = false;
                let destroyedByProbe = false;
                const finish = (error) => {
                    if (!settled) {
                        settled = true;
                        if (error) {
                            reject(error);
                        } else {
                            resolve();
                        }
                    }
                };
                const req = http.get(`${baseUrl}/async-drop.js`, { headers: PROXIED_BR_HEADERS });
                req.setTimeout(REQUEST_TIMEOUT_MS, () => {
                    finish(new Error('Async pre-arm disconnect probe timed out'));
                    req.destroy();
                });
                req.once('error', error => finish(destroyedByProbe ? null : error));
                req.once('close', () => finish(destroyedByProbe ? null : new Error('Async pre-arm probe closed unexpectedly')));
                asyncEntered.then(() => {
                    destroyedByProbe = true;
                    req.destroy();
                });
            });
            await asyncDone;
            await new Promise(resolve => setImmediate(resolve));

            expect(warmSpy).not.toHaveBeenCalled();
            expect(cache.stats().entries).toBe(0);

            await new Promise((resolve, reject) => {
                let settled = false;
                let destroyedByProbe = false;
                const finish = (error) => {
                    if (!settled) {
                        settled = true;
                        if (error) {
                            reject(error);
                        } else {
                            resolve();
                        }
                    }
                };
                const req = http.get(`${baseUrl}/pre-send.js`, { headers: PROXIED_BR_HEADERS });
                req.setTimeout(REQUEST_TIMEOUT_MS, () => {
                    finish(new Error('Pre-send disconnect probe timed out'));
                    req.destroy();
                });
                req.once('error', error => finish(destroyedByProbe ? null : error));
                req.once('close', () => finish(destroyedByProbe ? null : new Error('Pre-send probe closed unexpectedly')));
                preSendEntered.then(() => {
                    destroyedByProbe = true;
                    req.destroy();
                });
            });
            await preSendClosed;
            await new Promise(resolve => setImmediate(resolve));

            expect(warmSpy).not.toHaveBeenCalled();
            expect(cache.stats().entries).toBe(0);

            await new Promise((resolve, reject) => {
                let settled = false;
                let destroyedByProbe = false;
                const done = (error) => {
                    if (!settled) {
                        settled = true;
                        if (error) {
                            reject(error);
                        } else {
                            resolve();
                        }
                    }
                };
                const req = http.get(`${baseUrl}/mid-stream.js`, { headers: PROXIED_BR_HEADERS });
                req.setTimeout(REQUEST_TIMEOUT_MS, () => {
                    done(new Error('Mid-stream disconnect probe timed out'));
                    req.destroy();
                });
                req.once('error', error => done(destroyedByProbe ? null : error));
                req.once('response', (res) => {
                    res.once('data', () => {
                        destroyedByProbe = true;
                        done();
                        req.destroy();
                    });
                    res.once('error', error => done(destroyedByProbe ? null : error));
                });
            });
            await midStreamClosed;
            await new Promise(resolve => setImmediate(resolve));

            expect(warmSpy).not.toHaveBeenCalled();
            expect(cache.stats().entries).toBe(0);

            const asyncRecovery = await sendHttpRequest(`${baseUrl}/async-drop.js`, { headers: PROXIED_BR_HEADERS });
            expect(asyncRecovery.statusCode).toBe(200);
            expect(asyncRecovery.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(asyncRecovery.body).toString('utf8')).toBe(STATIC_BODY);
            expect(cache.stats().entries).toBe(1);

            const preSendRecovery = await sendHttpRequest(`${baseUrl}/pre-send.js`, { headers: PROXIED_BR_HEADERS });
            expect(preSendRecovery.statusCode).toBe(200);
            expect(preSendRecovery.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(preSendRecovery.body).toString('utf8')).toBe(STATIC_BODY);
            expect(cache.stats().entries).toBe(2);

            const cleanRecovery = await sendHttpRequest(`${baseUrl}/mid-stream.js`, { headers: PROXIED_BR_HEADERS });
            expect(cleanRecovery.statusCode).toBe(200);
            expect(cleanRecovery.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(cleanRecovery.body).toString('utf8')).toBe(STATIC_BODY);
            expect(cache.stats().entries).toBe(3);
        });

        // Use a synthetic socket because Node.js emits `close` on `response` rather than only on
        // `request.socket` like Bun 1.3.x, and a synthetic emitter lets us inspect `listenerCount('close')`.
        const socketCache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const socketWarmSpy = jest.spyOn(socketCache, 'warm');
        const compressionMw = getResponseCompressionMiddleware({ env: {} });
        const staticMw = createCompressedStaticMiddleware(staticRoot, { cache: socketCache, preferGzip: true, env: {} });
        const createMockResponse = ({ onRawWrite } = {}) => {
            const headers = new Map();
            const res = new EventEmitter();
            res.statusCode = 200;
            res.destroyed = false;
            res.writableEnded = false;
            res.writableAborted = false;
            res.errored = null;
            res.headersSent = false;
            res.setHeader = (name, value) => headers.set(String(name).toLowerCase(), value);
            res.getHeader = name => headers.get(String(name).toLowerCase());
            res.removeHeader = name => headers.delete(String(name).toLowerCase());
            res.status = (code) => {
                res.statusCode = code;
                return res;
            };
            res.writeHead = (code) => {
                res.statusCode = code;
                res.headersSent = true;
                return res;
            };
            res.write = (chunk) => {
                onRawWrite?.(chunk);
                return true;
            };
            res.end = (chunk) => {
                if (chunk) {
                    onRawWrite?.(chunk);
                }
                res.writableEnded = true;
                res.emit('finish');
                return res;
            };
            return res;
        };

        const runSyntheticGet = (reqPath, socket, { acceptEncoding = 'gzip', onRawWrite, onFallback } = {}) => new Promise((resolve, reject) => {
            const req = {
                method: 'GET',
                path: reqPath,
                headers: { 'accept-encoding': acceptEncoding, via: '1.1 edge' },
                socket,
            };
            const res = createMockResponse({ onRawWrite });
            res.once('finish', () => resolve(res));
            compressionMw(req, res, (compErr) => {
                if (compErr) {
                    reject(compErr);
                    return;
                }
                staticMw(req, res, (staticErr) => {
                    if (staticErr) {
                        reject(staticErr);
                        return;
                    }
                    onFallback?.(res, resolve);
                });
            });
        });

        try {
            const sharedSocket = new EventEmitter();
            sharedSocket.remoteAddress = '127.0.0.1';
            sharedSocket.destroyed = false;
            const keepAliveStat = fs.statSync(keepAliveFile);
            const keepAliveEtag = `W/"${keepAliveStat.size.toString(16)}-${keepAliveStat.mtime.getTime().toString(16)}"`;
            for (let i = 0; i < 3; i += 1) {
                await runSyntheticGet('/keep-alive.js', sharedSocket, {
                    onFallback: (res) => {
                        res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                        res.setHeader('ETag', keepAliveEtag);
                        res.end(STATIC_BODY);
                    },
                });
                expect(sharedSocket.listenerCount('close')).toBe(0);
            }
            expect(socketCache.stats().entries).toBe(1);
            expect(socketCache.stats().hits).toBe(2);

            const preSendDropSocket = new EventEmitter();
            preSendDropSocket.remoteAddress = '127.0.0.1';
            preSendDropSocket.destroyed = false;
            const socketDropStat = fs.statSync(socketDropFile);
            const socketDropEtag = `W/"${socketDropStat.size.toString(16)}-${socketDropStat.mtime.getTime().toString(16)}"`;
            await runSyntheticGet('/socket-drop.js', preSendDropSocket, {
                onFallback: (res) => {
                    preSendDropSocket.destroyed = true;
                    preSendDropSocket.emit('close');
                    res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                    res.setHeader('ETag', socketDropEtag);
                    res.end(STATIC_BODY);
                },
            });
            await new Promise(resolve => setImmediate(resolve));
            expect(preSendDropSocket.listenerCount('close')).toBe(0);
            expect(socketWarmSpy).not.toHaveBeenCalled();
            expect(socketCache.get(socketDropFile, socketDropStat, 'gzip')).toBeNull();

            const mismatchDropSocket = new EventEmitter();
            mismatchDropSocket.remoteAddress = '127.0.0.1';
            mismatchDropSocket.destroyed = false;
            let mismatchChunkSeen = false;
            await runSyntheticGet('/socket-drop.js', mismatchDropSocket, {
                acceptEncoding: 'br, gzip',
                onRawWrite: (chunk) => {
                    if (!mismatchChunkSeen && chunk && chunk.length > 0) {
                        mismatchChunkSeen = true;
                        mismatchDropSocket.destroyed = true;
                        mismatchDropSocket.emit('close');
                    }
                },
                onFallback: (res) => {
                    res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                    res.setHeader('ETag', socketDropEtag);
                    res.write(STATIC_BODY.slice(0, 3000));
                    res.flush?.();
                    setImmediate(() => res.end(STATIC_BODY.slice(3000)));
                },
            });
            await new Promise(resolve => setImmediate(resolve));
            expect(mismatchChunkSeen).toBe(true);
            expect(mismatchDropSocket.listenerCount('close')).toBe(0);
            expect(socketWarmSpy).not.toHaveBeenCalled();
            expect(socketCache.get(socketDropFile, socketDropStat, 'gzip')).toBeNull();

            const dropSocket = new EventEmitter();
            dropSocket.remoteAddress = '127.0.0.1';
            dropSocket.destroyed = false;
            let compressedChunkCaptured = false;
            let resolveSocketDrop;
            await runSyntheticGet('/socket-drop.js', dropSocket, {
                onRawWrite: (chunk) => {
                    if (!compressedChunkCaptured && chunk && chunk.length > 0) {
                        compressedChunkCaptured = true;
                        setImmediate(() => {
                            dropSocket.destroyed = true;
                            dropSocket.emit('close');
                            resolveSocketDrop?.();
                        });
                    }
                },
                onFallback: (res, done) => {
                    resolveSocketDrop = done;
                    res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                    res.setHeader('ETag', socketDropEtag);
                    res.write(STATIC_BODY.slice(0, 3000));
                    res.flush?.();
                },
            });
            expect(compressedChunkCaptured).toBe(true);
            expect(dropSocket.listenerCount('close')).toBe(0);
            expect(socketWarmSpy).not.toHaveBeenCalled();
            expect(socketCache.get(socketDropFile, socketDropStat, 'gzip')).toBeNull();

            const freshSocket = new EventEmitter();
            freshSocket.remoteAddress = '127.0.0.1';
            freshSocket.destroyed = false;
            await runSyntheticGet('/socket-drop.js', freshSocket, {
                onFallback: (res) => {
                    res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                    res.setHeader('ETag', socketDropEtag);
                    res.end(STATIC_BODY);
                },
            });
            expect(freshSocket.listenerCount('close')).toBe(0);
            expect(socketCache.get(socketDropFile, socketDropStat, 'gzip')).not.toBeNull();
        } finally {
            socketCache.clear();
        }
    });

    test('deduplicates concurrent captures per key and skips pre-send ETag changes, mid-stream file mutations or deletions, and cleared generations', async () => {
        const staticRoot = makeTempDir('sb-static-capture-bounds-');
        const dedupFile = path.join(staticRoot, 'dedup.js');
        const preSendMutatedFile = path.join(staticRoot, 'pre-send-mutated.js');
        const midStreamMutatedFile = path.join(staticRoot, 'mid-stream-mutated.js');
        const midStreamUnlinkedFile = path.join(staticRoot, 'mid-stream-unlinked.js');
        const clearedFile = path.join(staticRoot, 'cleared.js');
        fs.writeFileSync(dedupFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(preSendMutatedFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(midStreamMutatedFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(midStreamUnlinkedFile, STATIC_BODY, 'utf8');
        fs.writeFileSync(clearedFile, STATIC_BODY, 'utf8');

        const statEtag = (filePath) => {
            const st = fs.statSync(filePath);
            return `W/"${st.size.toString(16)}-${st.mtime.getTime().toString(16)}"`;
        };
        const midMutatedEtag = statEtag(midStreamMutatedFile);
        const midUnlinkedEtag = statEtag(midStreamUnlinkedFile);
        const clearedEtag = statEtag(clearedFile);

        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const setSpy = jest.spyOn(cache, 'set');
        const warmSpy = jest.spyOn(cache, 'warm');

        let dedupInFlight = 0;
        let releaseDedup;
        let markDedupReady;
        const dedupReady = new Promise(resolve => {
            markDedupReady = resolve;
        });
        const dedupGate = new Promise(resolve => {
            releaseDedup = resolve;
        });
        const pendingFinishes = [];
        const waitForAllFinishes = async () => {
            await Promise.all(pendingFinishes.splice(0));
            await new Promise(resolve => setImmediate(resolve));
        };

        const app = express();
        app.use((_request, response, next) => {
            pendingFinishes.push(new Promise((resolve) => {
                response.once('finish', resolve);
                response.once('close', resolve);
            }));
            next();
        });
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.use(createCompressedStaticMiddleware(staticRoot, { cache, preferGzip: false, env: {} }));
        app.use((request, response, next) => {
            if (request.path === '/dedup.js') {
                dedupInFlight += 1;
                if (dedupInFlight === 2) {
                    markDedupReady();
                }
                dedupGate.then(() => {
                    if (!response.destroyed) {
                        next();
                    }
                });
                return;
            }
            if (request.path === '/pre-send-mutated.js') {
                fs.writeFileSync(preSendMutatedFile, `${STATIC_BODY}export const preSend = true;\n`, 'utf8');
                const later = new Date(Date.now() + 20_000);
                fs.utimesSync(preSendMutatedFile, later, later);
                next();
                return;
            }
            if (request.path === '/mid-stream-mutated.js') {
                response.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                response.setHeader('ETag', midMutatedEtag);
                response.write(STATIC_BODY.slice(0, 3000));
                response.flush?.();
                fs.writeFileSync(midStreamMutatedFile, `${STATIC_BODY}export const midStream = true;\n`, 'utf8');
                const later = new Date(Date.now() + 20_000);
                fs.utimesSync(midStreamMutatedFile, later, later);
                response.end(STATIC_BODY.slice(3000));
                return;
            }
            if (request.path === '/mid-stream-unlinked.js') {
                response.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                response.setHeader('ETag', midUnlinkedEtag);
                response.write(STATIC_BODY.slice(0, 3000));
                response.flush?.();
                fs.unlinkSync(midStreamUnlinkedFile);
                response.end(STATIC_BODY.slice(3000));
                return;
            }
            if (request.path === '/cleared.js') {
                response.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                response.setHeader('ETag', clearedEtag);
                response.write(STATIC_BODY.slice(0, 3000));
                response.flush?.();
                cache.clear();
                response.end(STATIC_BODY.slice(3000));
                return;
            }
            next();
        });
        app.use(express.static(staticRoot));

        try {
            await withServer(app, async (baseUrl) => {
                const firstReq = sendHttpRequest(`${baseUrl}/dedup.js`, { headers: PROXIED_BR_HEADERS });
                const secondReq = sendHttpRequest(`${baseUrl}/dedup.js`, { headers: PROXIED_BR_HEADERS });
                const dedupResponses = Promise.all([firstReq, secondReq]);
                await Promise.race([
                    dedupReady,
                    dedupResponses.then(() => {
                        throw new Error('Dedup requests finished before both reached the gate');
                    }),
                ]);
                releaseDedup();

                const [res1, res2] = await dedupResponses;
                await waitForAllFinishes();
                expect(res1.statusCode).toBe(200);
                expect(res2.statusCode).toBe(200);
                expect(zlib.brotliDecompressSync(res1.body).toString('utf8')).toBe(STATIC_BODY);
                expect(zlib.brotliDecompressSync(res2.body).toString('utf8')).toBe(STATIC_BODY);
                expect(setSpy).toHaveBeenCalledTimes(1);
                expect(warmSpy).not.toHaveBeenCalled();

                cache.clear();
                setSpy.mockClear();

                const preSendMutated = await sendHttpRequest(`${baseUrl}/pre-send-mutated.js`, { headers: PROXIED_BR_HEADERS });
                await waitForAllFinishes();
                expect(preSendMutated.statusCode).toBe(200);
                expect(cache.stats().entries).toBe(0);
                expect(warmSpy).not.toHaveBeenCalled();

                const midMutated = await sendHttpRequest(`${baseUrl}/mid-stream-mutated.js`, { headers: PROXIED_BR_HEADERS });
                await waitForAllFinishes();
                expect(midMutated.statusCode).toBe(200);
                expect(midMutated.headers['content-encoding']).toBe('br');
                expect(zlib.brotliDecompressSync(midMutated.body).toString('utf8')).toBe(STATIC_BODY);
                expect(cache.stats().entries).toBe(0);
                expect(warmSpy).not.toHaveBeenCalled();

                const midUnlinked = await sendHttpRequest(`${baseUrl}/mid-stream-unlinked.js`, { headers: PROXIED_BR_HEADERS });
                await waitForAllFinishes();
                expect(midUnlinked.statusCode).toBe(200);
                expect(midUnlinked.headers['content-encoding']).toBe('br');
                expect(zlib.brotliDecompressSync(midUnlinked.body).toString('utf8')).toBe(STATIC_BODY);
                expect(cache.stats().entries).toBe(0);
                expect(warmSpy).not.toHaveBeenCalled();

                const clearedMidStream = await sendHttpRequest(`${baseUrl}/cleared.js`, { headers: PROXIED_BR_HEADERS });
                await waitForAllFinishes();
                expect(clearedMidStream.statusCode).toBe(200);
                expect(clearedMidStream.headers['content-encoding']).toBe('br');
                expect(zlib.brotliDecompressSync(clearedMidStream.body).toString('utf8')).toBe(STATIC_BODY);
                expect(cache.stats().entries).toBe(0);
                expect(warmSpy).not.toHaveBeenCalled();
            });
        } finally {
            releaseDedup?.();
            cache.clear();
        }
    });

    test('enforces the global in-flight capture byte cap and releases buffered capture bytes immediately on cache.clear()', async () => {
        // Pair incompressible random bytes with compressible padding so each file compresses under
        // its raw size while six concurrent captures exceed MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES.
        const capRoot = makeTempDir('sb-static-capture-global-cap-');
        const randomHalf = crypto.randomBytes(3_400_000);
        const zeroHalf = Buffer.alloc(3_400_000, 0x20);
        const bigPayload = Buffer.concat([randomHalf, zeroHalf]);
        const capBaseFile = path.join(capRoot, 'cap-0.js');
        fs.writeFileSync(capBaseFile, bigPayload);
        const capNames = ['cap-0.js'];
        for (let i = 1; i < 6; i += 1) {
            const name = `cap-${i}.js`;
            const target = path.join(capRoot, name);
            try {
                fs.linkSync(capBaseFile, target);
            } catch {
                fs.writeFileSync(target, bigPayload);
            }
            capNames.push(name);
        }
        const postClearName = 'post-clear.js';
        const postClearFile = path.join(capRoot, postClearName);
        try {
            fs.linkSync(capBaseFile, postClearFile);
        } catch {
            fs.writeFileSync(postClearFile, bigPayload);
        }
        const capStats = new Map([...capNames, postClearName].map((name) => {
            const st = fs.statSync(path.join(capRoot, name));
            return [name, `W/"${st.size.toString(16)}-${st.mtime.getTime().toString(16)}"`];
        }));

        const capCache = createStaticCompressionCache({ maxBytes: MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES * 2 });
        const capWarmSpy = jest.spyOn(capCache, 'warm');
        let releaseCapStream;
        let capGate = new Promise(resolve => {
            releaseCapStream = resolve;
        });
        let pauseStreams = true;

        const capPendingFinishes = [];
        const waitForCapFinishes = async () => {
            await Promise.all(capPendingFinishes.splice(0));
            await new Promise(resolve => setImmediate(resolve));
        };

        const capApp = express();
        capApp.use((_request, response, next) => {
            capPendingFinishes.push(new Promise((resolve) => {
                response.once('finish', resolve);
                response.once('close', resolve);
            }));
            next();
        });
        capApp.use(getResponseCompressionMiddleware({ env: {} }));
        capApp.use(createCompressedStaticMiddleware(capRoot, { cache: capCache, preferGzip: true, env: {} }));
        capApp.use((request, response, next) => {
            const name = request.path.slice(1);
            const expectedEtag = capStats.get(name);
            if (!expectedEtag) {
                next();
                return;
            }
            response.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
            response.setHeader('ETag', expectedEtag);
            response.write(randomHalf);
            response.flush?.();
            if (!pauseStreams || name === postClearName) {
                response.end(zeroHalf);
                return;
            }
            capGate.then(() => {
                if (!response.destroyed) {
                    response.end(zeroHalf);
                }
            });
        });

        const gzipProxied = { 'Accept-Encoding': 'gzip', 'Via': '1.1 edge' };
        const openRequests = new Set();
        const openTrackedGroup = async (baseUrl, names) => {
            let flushedClients = 0;
            let resolveFirstHalf;
            let rejectFirstHalf;
            const firstHalfReady = new Promise((resolve, reject) => {
                resolveFirstHalf = resolve;
                rejectFirstHalf = reject;
            });

            const pending = names.map(name => new Promise((resolve, reject) => {
                const req = http.request(`${baseUrl}/${name}`, { method: 'GET', headers: gzipProxied });
                openRequests.add(req);
                const cleanup = () => openRequests.delete(req);
                req.setTimeout(10_000, () => {
                    cleanup();
                    req.destroy(new Error(`Timeout ${name}`));
                });
                req.once('error', (error) => {
                    cleanup();
                    reject(error);
                });
                req.once('response', (res) => {
                    let bytesSeen = 0;
                    let counted = false;
                    res.on('data', (chunk) => {
                        bytesSeen += chunk.byteLength;
                        if (!counted && bytesSeen >= randomHalf.byteLength) {
                            counted = true;
                            flushedClients += 1;
                            if (flushedClients === names.length) {
                                resolveFirstHalf();
                            }
                        }
                    });
                    res.once('error', (error) => {
                        cleanup();
                        reject(error);
                    });
                    res.once('end', () => {
                        cleanup();
                        if (!counted) {
                            reject(new Error(`Response ended before first half for ${name} (status ${res.statusCode})`));
                            return;
                        }
                        resolve({ statusCode: res.statusCode, headers: res.headers });
                    });
                });
                req.end();
            }));
            const allDone = Promise.all(pending);
            allDone.catch(rejectFirstHalf);
            await firstHalfReady;
            return { done: allDone };
        };

        try {
            await withServer(capApp, async (baseUrl) => {
                const capGroup = await openTrackedGroup(baseUrl, capNames);
                releaseCapStream();
                const responses = await capGroup.done;
                await waitForCapFinishes();

                expect(responses.every(r => r.statusCode === 200 && r.headers['content-encoding'] === 'gzip')).toBe(true);
                expect(capCache.stats().entries).toBeGreaterThan(0);
                expect(capCache.stats().entries).toBeLessThan(capNames.length);
                expect(capWarmSpy).not.toHaveBeenCalled();

                const uncachedName = capNames.find(name => !capCache.get(path.join(capRoot, name), fs.statSync(path.join(capRoot, name)), 'gzip'));
                expect(uncachedName).toBeDefined();
                pauseStreams = false;
                const recovery = await sendHttpRequest(`${baseUrl}/${uncachedName}`, { headers: gzipProxied, timeoutMs: 10_000 });
                await waitForCapFinishes();
                expect(recovery.statusCode).toBe(200);
                expect(capCache.get(path.join(capRoot, uncachedName), fs.statSync(path.join(capRoot, uncachedName)), 'gzip')).not.toBeNull();

                // Hold four paused captures, then call clear() while they remain open so the fifth post-clear
                // capture only fits under MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES when clear() releases their bytes.
                capCache.clear();
                pauseStreams = true;
                capGate = new Promise(resolve => {
                    releaseCapStream = resolve;
                });
                const pausedFour = capNames.slice(0, 4);
                const pausedFourGroup = await openTrackedGroup(baseUrl, pausedFour);
                capCache.clear();

                const postClearRes = await sendHttpRequest(`${baseUrl}/${postClearName}`, { headers: gzipProxied, timeoutMs: 10_000 });
                expect(postClearRes.statusCode).toBe(200);
                expect(capCache.get(postClearFile, fs.statSync(postClearFile), 'gzip')).not.toBeNull();

                releaseCapStream();
                await pausedFourGroup.done;
                await waitForCapFinishes();
                expect(capCache.stats().entries).toBe(1);
                expect(capWarmSpy).not.toHaveBeenCalled();
            });
        } finally {
            releaseCapStream?.();
            capCache.clear();
            for (const req of openRequests) {
                req.destroy();
            }
            openRequests.clear();
        }
    }, 20_000);

    test('with preferGzip, as on Bun, a cold file is sent as br, warmed as gzip by the deferred warm, and answered from the cache as gzip', async () => {
        // The outer compression middleware answers br to a browser, while the static negotiation picks gzip under Bun.
        // The encodings differ, so nothing is captured from the cold response and the warm compresses the file again.
        // A change that lets the capture work on Bun makes this test fail on purpose, so the new behaviour is chosen in the open.
        const staticRoot = makeTempDir('sb-static-prefer-gzip-');
        const filePath = path.join(staticRoot, 'app.js');
        fs.writeFileSync(filePath, STATIC_BODY, 'utf8');
        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const setSpy = jest.spyOn(cache, 'set');
        const warmSpy = jest.spyOn(cache, 'warm');
        let pendingFinish = Promise.resolve();

        const app = express();
        app.use((_request, response, next) => {
            pendingFinish = new Promise((resolve) => {
                response.once('finish', resolve);
                response.once('close', resolve);
            });
            next();
        });
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.use(createCompressedStaticMiddleware(staticRoot, { cache, preferGzip: true, env: {} }));
        app.use(express.static(staticRoot));

        const browserHeaders = { 'Accept-Encoding': 'gzip, deflate, br', 'Via': '1.1 edge' };
        await withServer(app, async (baseUrl) => {
            const cold = await sendHttpRequest(`${baseUrl}/app.js`, { headers: browserHeaders });
            await pendingFinish;
            await new Promise(resolve => setImmediate(resolve));

            expect(cold.statusCode).toBe(200);
            expect(cold.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(cold.body).toString('utf8')).toBe(STATIC_BODY);
            expect(setSpy).not.toHaveBeenCalled();
            expect(warmSpy).toHaveBeenCalledTimes(1);
            await warmSpy.mock.results[0].value;
            expect(cache.stats().entries).toBe(1);
            expect(cache.get(filePath, fs.statSync(filePath), 'gzip')).not.toBeNull();
            expect(cache.get(filePath, fs.statSync(filePath), 'br')).toBeNull();

            const warm = await sendHttpRequest(`${baseUrl}/app.js`, { headers: browserHeaders });
            await pendingFinish;
            expect(warm.statusCode).toBe(200);
            expect(warm.headers['content-encoding']).toBe('gzip');
            expect(warm.headers.etag).toBe(cold.headers.etag);
            expect(zlib.gunzipSync(warm.body).toString('utf8')).toBe(STATIC_BODY);
            expect(warmSpy).toHaveBeenCalledTimes(1);
        });
    });

    test('a warm 304 carries no Content-Type, even when the route sets one before the freshness check', async () => {
        const staticRoot = makeTempDir('sb-static-304-content-type-');
        fs.writeFileSync(path.join(staticRoot, 'app.js'), STATIC_BODY, 'utf8');
        const setHeaders = (res) => {
            res.setHeader('Content-Type', 'text/plain; charset=UTF-8');
        };
        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });

        const cachedApp = express();
        cachedApp.use(getResponseCompressionMiddleware({ env: {} }));
        cachedApp.use(createCompressedStaticMiddleware(staticRoot, { cache, preferGzip: false, env: {}, setHeaders }));
        cachedApp.use(express.static(staticRoot, { setHeaders }));

        const referenceApp = express();
        referenceApp.use(getResponseCompressionMiddleware({ env: {} }));
        referenceApp.use(express.static(staticRoot, { setHeaders }));

        await withServer(cachedApp, async (cachedBaseUrl) => {
            await withServer(referenceApp, async (referenceBaseUrl) => {
                const cold = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers: PROXIED_BR_HEADERS });
                expect(cold.statusCode).toBe(200);
                await new Promise(resolve => setImmediate(resolve));
                expect(cache.stats().entries).toBe(1);

                const headers = { ...PROXIED_BR_HEADERS, 'If-None-Match': cold.headers.etag };
                const warm304 = await sendHttpRequest(`${cachedBaseUrl}/app.js`, { headers });
                const reference304 = await sendHttpRequest(`${referenceBaseUrl}/app.js`, { headers });

                expect(cache.stats().hits).toBe(1);
                expect(reference304.statusCode).toBe(304);
                expect(reference304.headers['content-type']).toBeUndefined();
                expect(warm304.statusCode).toBe(304);
                expect(warm304.headers['content-type']).toBeUndefined();
            });
        });
    });

    test('cache.clear() during a warm compression leaves the cache empty', async () => {
        const staticRoot = makeTempDir('sb-static-clear-during-warm-');
        const filePath = path.join(staticRoot, 'app.js');
        fs.writeFileSync(filePath, STATIC_BODY, 'utf8');
        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });

        // The raw buffer skips every read and stat, so the job reaches the compression call within the
        // microtasks below, and the compression result cannot arrive before the next event loop turn.
        const job = cache.warm(filePath, fs.statSync(filePath), 'gzip', Buffer.from(STATIC_BODY));
        await Promise.resolve();
        await Promise.resolve();
        cache.clear();

        expect(await job).toBeNull();
        expect(cache.stats().entries).toBe(0);
    });

    test('does not capture a response whose ETag differs from the one that the cache planned for', async () => {
        const staticRoot = makeTempDir('sb-static-capture-etag-');
        fs.writeFileSync(path.join(staticRoot, 'app.js'), STATIC_BODY, 'utf8');
        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const warmSpy = jest.spyOn(cache, 'warm');
        let pendingFinish = Promise.resolve();

        const app = express();
        app.use((_request, response, next) => {
            pendingFinish = new Promise((resolve) => {
                response.once('finish', resolve);
                response.once('close', resolve);
            });
            next();
        });
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.use(createCompressedStaticMiddleware(staticRoot, { cache, preferGzip: false, env: {} }));
        // A later handler may set another ETag for an unchanged file; the cache would then answer with the wrong validator.
        app.use((_request, response) => {
            response.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
            response.setHeader('ETag', 'W/"set-after-the-cache-planned"');
            response.end(STATIC_BODY);
        });

        await withServer(app, async (baseUrl) => {
            const res = await sendHttpRequest(`${baseUrl}/app.js`, { headers: PROXIED_BR_HEADERS });
            await pendingFinish;
            await new Promise(resolve => setImmediate(resolve));

            expect(res.statusCode).toBe(200);
            expect(res.headers.etag).toBe('W/"set-after-the-cache-planned"');
            expect(zlib.brotliDecompressSync(res.body).toString('utf8')).toBe(STATIC_BODY);
            expect(cache.stats().entries).toBe(0);
            expect(warmSpy).not.toHaveBeenCalled();
        });
    });

    test('warms a file whose compressed output passes the capture bound but fits the cache', async () => {
        // The capture bound has a fixed ceiling, so only a file whose compressed form passes it can reach this path.
        const bigRoot = makeTempDir('sb-static-capture-over-bound-');
        const bigFile = path.join(bigRoot, 'big.js');
        fs.writeFileSync(bigFile, crypto.randomBytes(22_500_000).toString('base64'), 'utf8');
        const bigStat = fs.statSync(bigFile);

        const bigCache = createStaticCompressionCache({ maxBytes: MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES * 4 });
        const bigWarmSpy = jest.spyOn(bigCache, 'warm');
        let pendingFinish = Promise.resolve();
        const bigApp = express();
        bigApp.use((_request, response, next) => {
            pendingFinish = new Promise((resolve) => {
                response.once('finish', resolve);
                response.once('close', resolve);
            });
            next();
        });
        bigApp.use(getResponseCompressionMiddleware({ env: {} }));
        bigApp.use(createCompressedStaticMiddleware(bigRoot, { cache: bigCache, preferGzip: false, env: {} }));
        bigApp.use(express.static(bigRoot));

        const gzipProxied = { 'Accept-Encoding': 'gzip', 'Via': '1.1 edge' };
        try {
            await withServer(bigApp, async (baseUrl) => {
                const cold = await sendHttpRequest(`${baseUrl}/big.js`, { headers: gzipProxied, timeoutMs: 20_000 });
                await pendingFinish;
                await new Promise(resolve => setImmediate(resolve));

                expect(cold.statusCode).toBe(200);
                expect(cold.headers['content-encoding']).toBe('gzip');
                expect(cold.body.byteLength).toBeGreaterThan(MAX_IN_FLIGHT_STATIC_CAPTURE_BYTES);
                expect(bigWarmSpy).toHaveBeenCalledTimes(1);
                await bigWarmSpy.mock.results[0].value;
                expect(bigCache.get(bigFile, bigStat, 'gzip')).not.toBeNull();
            });
        } finally {
            bigCache.clear();
            await Promise.allSettled(bigWarmSpy.mock.results.map(result => result.value));
        }
    }, 30_000);
});
