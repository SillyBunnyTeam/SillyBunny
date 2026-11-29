import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import getResponseCompressionMiddleware, { resolveStaticRequest, shouldCompressResponse } from '../src/middleware/response-compression.js';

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
            const decodedBody = gunzipSync(response.body);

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
