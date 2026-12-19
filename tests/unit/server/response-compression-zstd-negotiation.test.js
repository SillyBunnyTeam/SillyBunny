/* eslint-disable playwright/no-standalone-expect */
/* global globalThis */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import compression from 'compression';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';
import getResponseCompressionMiddleware, {
    compressZstdBuffer,
    isZstdSupported,
    MAX_ACCEPT_ENCODING_LENGTH,
    negotiateCompressionEncoding,
    parseAcceptEncoding,
    shouldCompressResponse,
} from '../../../src/middleware/response-compression.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

function openRawHttpRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 0 } = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const req = http.request({
            hostname: parsed.hostname,
            port: parsed.port,
            path: `${parsed.pathname}${parsed.search}`,
            method,
            headers,
        }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve({
                statusCode: response.statusCode,
                headers: response.headers,
                body: Buffer.concat(chunks),
            }));
            response.on('error', reject);
        });
        req.on('error', reject);
        if (timeoutMs > 0) {
            req.setTimeout(timeoutMs, () => req.destroy(new Error(`No answer within ${timeoutMs} ms`)));
        }
        if (body !== null) {
            req.write(body);
        }
        req.end();
    });
}

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('native zstd compression and Accept-Encoding negotiation', () => {
    let tempRoot;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-platform-'));
    });

    afterEach(() => {
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    test('native zstd negotiation compresses JSON and streamed responses while respecting q-values and SSE/no-transform', async () => {
        expect(isZstdSupported()).toBe(true);
        expect(parseAcceptEncoding('gzip;q=0.5, zstd;q=1.0').get('zstd')).toBe(1);
        expect(negotiateCompressionEncoding('zstd;q=0, gzip')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip;q=1, zstd;q=0.5')).toBe('gzip');
        expect(negotiateCompressionEncoding('zstd', { zstdSupported: false })).toBeNull();

        const rawPayload = Buffer.from('zstd payload check '.repeat(200));
        const directCompressed = await compressZstdBuffer(rawPayload);
        expect(zlib.zstdDecompressSync(directCompressed).equals(rawPayload)).toBe(true);

        const largeJson = { payload: 'compressible zstd text '.repeat(200) };
        const pipedFilePath = path.join(tempRoot, 'large-static.css');
        const pipedPayload = Buffer.from('.zstd-rule { color: #123456; padding: 8px; }\n'.repeat(4500));
        fs.writeFileSync(pipedFilePath, pipedPayload);

        const app = express();
        app.use(getResponseCompressionMiddleware({ loopbackBypass: false }));
        app.get('/json', (_req, res) => res.json(largeJson));
        app.get('/stream', (_req, res) => {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.write('stream chunk one '.repeat(120));
            res.end('stream chunk two '.repeat(120));
        });
        app.get('/piped-file', (_req, res) => {
            res.setHeader('Content-Type', 'text/css; charset=utf-8');
            fs.createReadStream(pipedFilePath).pipe(res);
        });
        app.get('/small', (_req, res) => res.json({ ok: true }));
        app.get('/no-transform', (_req, res) => {
            res.setHeader('Cache-Control', 'public, no-transform');
            res.json(largeJson);
        });
        app.get('/sse', (_req, res) => {
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            res.flushHeaders();
            res.end('data: hello\n\n');
        });

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const jsonRes = await openRawHttpRequest(`${baseUrl}/json`, { headers: { 'Accept-Encoding': 'gzip;q=0.5, zstd' } });
            expect(jsonRes.headers['content-encoding']).toBe('zstd');
            expect(jsonRes.headers.vary?.toLowerCase()).toContain('accept-encoding');
            expect(JSON.parse(zlib.zstdDecompressSync(jsonRes.body).toString('utf8'))).toEqual(largeJson);

            const streamRes = await openRawHttpRequest(`${baseUrl}/stream`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(streamRes.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(streamRes.body).toString('utf8')).toBe('stream chunk one '.repeat(120) + 'stream chunk two '.repeat(120));

            const pipedRes = await openRawHttpRequest(`${baseUrl}/piped-file`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(pipedRes.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(pipedRes.body).equals(pipedPayload)).toBe(true);

            const smallRes = await openRawHttpRequest(`${baseUrl}/small`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(smallRes.headers['content-encoding']).toBeUndefined();

            const noTransformRes = await openRawHttpRequest(`${baseUrl}/no-transform`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(noTransformRes.headers['content-encoding']).toBeUndefined();

            const sseRes = await openRawHttpRequest(`${baseUrl}/sse`, { headers: { 'Accept-Encoding': 'zstd' } });
            expect(sseRes.headers['content-encoding']).toBeUndefined();
            expect(sseRes.body.toString('utf8')).toBe('data: hello\n\n');
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('encoding negotiation picks zstd only when the client ranks it strictly above brotli and gzip', () => {
        const browserHeader = 'gzip, deflate, br, zstd';
        expect(negotiateCompressionEncoding(browserHeader)).toBe('br');
        expect(negotiateCompressionEncoding(browserHeader, { zstdSupported: false })).toBe('br');
        expect(negotiateCompressionEncoding('zstd, br')).toBe('br');
        expect(negotiateCompressionEncoding('br, zstd;q=0.9')).toBe('br');
        expect(negotiateCompressionEncoding('br;q=0.5, zstd;q=0.5, gzip;q=0.4')).toBe('br');
        expect(negotiateCompressionEncoding('gzip, br, zstd;q=0.5')).toBe('br');
        expect(negotiateCompressionEncoding('gzip, br;q=0.5, zstd;q=0.5')).toBe('gzip');

        expect(negotiateCompressionEncoding('gzip, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, deflate, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, br;q=0, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, br;q=0.5, zstd')).toBe('gzip');
        expect(negotiateCompressionEncoding('gzip, deflate, zstd', { zstdSupported: false })).toBe('gzip');

        expect(negotiateCompressionEncoding('gzip;q=0.5, zstd;q=1')).toBe('zstd');
        expect(negotiateCompressionEncoding('gzip;q=0.5, br;q=0.5, zstd')).toBe('zstd');
        expect(negotiateCompressionEncoding('br;q=0.8, zstd')).toBe('zstd');
        expect(negotiateCompressionEncoding('br;q=0.8, zstd;q=0.9, gzip;q=0.7')).toBe('zstd');
        expect(negotiateCompressionEncoding('zstd')).toBe('zstd');
    });

    // Each row: a weight parameter and the weight that parseAcceptEncoding() reads from it. A plain decimal
    // from 0 to 1 gives the number that negotiator (`parseFloat` of the text after `=`) gives. `Q=` and
    // spaces around `=` are read here and ignored by negotiator, which takes them as weight 1.
    const READ_WEIGHT_ROWS = [
        ['q=0', 0],
        ['q=1', 1],
        ['q=0.5', 0.5],
        ['q=1.0', 1],
        ['q=0.001', 0.001],
        ['q=1.000', 1],
        ['q=.5', 0.5],
        ['q=0.12345', 0.12345],
        ['q=1.0000', 1],
        ['q=1.', 1],
        ['q=0.', 0],
        ['q=00.5', 0.5],
        ['q= 0.8', 0.8],
        ['q = 0.8', 0.8],
        ['q =0.8', 0.8],
        ['Q=0.3', 0.3],
    ];

    // Every other form of the weight is left to the compression package, which reads each of them as
    // some number or as NaN (not acceptable).
    const LEFT_TO_COMPRESSION_WEIGHTS = [
        'q=2', 'q=1.5', 'q=10', 'q=-1', 'q=abc', 'q=', 'q', 'q=.', 'q=NaN', 'q=Infinity', 'q=1e-1', 'q=0.5x', 'q=+1', 'q=0x1', 'q=5.5.5',
    ];

    test.each(READ_WEIGHT_ROWS)('weight parameter %j is read as the number %j', (parameter, expected) => {
        expect(parseAcceptEncoding(`gzip;${parameter}`).get('gzip')).toBe(expected);
    });

    test.each(LEFT_TO_COMPRESSION_WEIGHTS)('weight parameter %j leaves the header to the compression package', (parameter) => {
        expect(parseAcceptEncoding(`gzip;${parameter}`).size).toBe(0);
        expect(negotiateCompressionEncoding(`zstd;${parameter}`)).toBeNull();
    });

    // Each row: header, answer of the compression package alone (measured on `staging`), answer of this middleware.
    // A header whose weights are all well-formed gets zstd only when zstd ranks strictly above brotli and gzip.
    // A header with a malformed weight, or with two weights for one coding, gets the answer of the compression package.
    const ACCEPT_ENCODING_ROWS = [
        ['zstd', 'identity', 'zstd'],
        ['zstd;q=0.5', 'identity', 'zstd'],
        ['zstd;q=.5', 'identity', 'zstd'],
        ['zstd;q=1.', 'identity', 'zstd'],
        ['zstd;q=1.0000', 'identity', 'zstd'],
        ['zstd;q=0.12345', 'identity', 'zstd'],
        ['ZSTD;Q=0.3', 'identity', 'zstd'],
        ['zstd;q = 0.8', 'identity', 'zstd'],
        ['gzip;q=0.5, zstd', 'gzip', 'zstd'],
        ['gzip;q=0.12345, zstd;q=0.5', 'gzip', 'zstd'],
        ['gzip;q=0.1, zstd;q=0.12345', 'gzip', 'zstd'],
        ['zstd;q=1.0000, gzip;q=0.5', 'gzip', 'zstd'],
        ['zstd;x=1;q=0.9, gzip;q=0.5', 'gzip', 'zstd'],

        ['gzip;q=0.5, zstd;q=0.5', 'gzip', 'gzip'],
        ['gzip;q=1.0000, zstd', 'gzip', 'gzip'],
        ['gzip;q=0.5, zstd;q=0.4999', 'gzip', 'gzip'],
        ['br;q=0.5, zstd;q=0.5', 'br', 'br'],
        ['zstd;q=0', 'identity', 'identity'],
        ['zstd;q=0., gzip', 'gzip', 'gzip'],
        ['gzip, zstd;q=1.0000', 'gzip', 'gzip'],

        ['zstd;q=2', 'identity', 'identity'],
        ['zstd;q=2, gzip;q=0.5', 'gzip', 'gzip'],
        ['zstd;q=-1, gzip;q=0.5', 'gzip', 'gzip'],
        ['gzip;q=0.1, zstd;q=abc', 'gzip', 'gzip'],
        ['zstd;q=', 'identity', 'identity'],
        ['zstd;q=, gzip;q=0.5', 'gzip', 'gzip'],
        ['zstd;q', 'identity', 'identity'],
        ['zstd;q, gzip;q=0.5', 'gzip', 'gzip'],
        ['gzip;q=abc, zstd', 'identity', 'identity'],
        ['gzip;q=-1, zstd', 'identity', 'identity'],
        ['gzip;q=2, zstd', 'gzip', 'gzip'],
        ['br;q=2, zstd', 'br', 'br'],
        ['deflate;q=abc, zstd', 'identity', 'identity'],
        ['gzip;q=, zstd', 'identity', 'identity'],
        ['zstd;q=0.5x', 'identity', 'identity'],
        ['zstd;q=1e-1', 'identity', 'identity'],
        ['zstd;q=+1', 'identity', 'identity'],
        ['zstd;q=0x1', 'identity', 'identity'],
        ['zstd;q=Infinity', 'identity', 'identity'],
        ['zstd;q=5.5.5', 'identity', 'identity'],
        ['zstd;q=.', 'identity', 'identity'],
        ['zstd;q=0.9;q=0.1', 'identity', 'identity'],
        ['zstd;q=0;q=1', 'identity', 'identity'],
        ['gzip;q=0.5;q=abc, zstd;q=0.7', 'gzip', 'gzip'],
    ];

    test('Accept-Encoding headers with odd weights get the compression package answer unless zstd is ranked first by well-formed weights', async () => {
        const payload = { text: 'compressible response body for the weight table check '.repeat(150) };
        const mount = middleware => {
            const app = express();
            app.use(middleware);
            app.get('/json', (_req, res) => res.json(payload));
            return new Promise(resolve => {
                const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
            });
        };
        const servers = [
            await mount(getResponseCompressionMiddleware({ loopbackBypass: false })),
            await mount(compression({ filter: shouldCompressResponse })),
        ];
        const [ours, reference] = servers.map(srv => `http://127.0.0.1:${srv.address().port}/json`);
        const encodingOf = async (url, acceptEncoding) => {
            const response = await openRawHttpRequest(url, { headers: { 'Accept-Encoding': acceptEncoding } });
            expect(response.statusCode).toBe(200);
            return response.headers['content-encoding'] ?? 'identity';
        };

        try {
            for (const [header, staging, expected] of ACCEPT_ENCODING_ROWS) {
                expect({ header, reference: await encodingOf(reference, header) }).toEqual({ header, reference: staging });
                expect({ header, ours: await encodingOf(ours, header) }).toEqual({ header, ours: expected });
            }
        } finally {
            await Promise.all(servers.map(srv => new Promise(resolve => srv.close(resolve))));
        }
    });

    test('an oversized or hostile Accept-Encoding header gets the answer of the header without the bad segment', async () => {
        const payload = { text: 'compressible response body for the hostile header check '.repeat(150) };
        const app = express();
        app.use(getResponseCompressionMiddleware({ loopbackBypass: false }));
        app.get('/json', (_req, res) => res.json(payload));
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const url = `http://127.0.0.1:${server.address().port}/json`;
        const request = acceptEncoding => openRawHttpRequest(url, { headers: { 'Accept-Encoding': acceptEncoding } });

        try {
            const clean = await request('gzip');
            expect(clean.statusCode).toBe(200);
            expect(clean.headers['content-encoding']).toBe('gzip');

            // About 16 KB, the largest header block that Node.js and Bun accept by default.
            for (const hostileSegment of [`x-hostile;q=${'1'.repeat(15000)}x`, `x-hostile;q=0.${'1'.repeat(15000)}x`, `x-hostile;q=${'1'.repeat(7500)}.${'1'.repeat(7500)}x`, `x-hostile;${' '.repeat(15000)}q=1`]) {
                const hostile = await request(`gzip, ${hostileSegment}`);
                expect(hostile.statusCode).toBe(clean.statusCode);
                expect(hostile.headers['content-encoding']).toBe(clean.headers['content-encoding']);
                expect(hostile.body.equals(clean.body)).toBe(true);
            }
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('a header over the parse limit is left to the compression package, one at the limit is parsed', () => {
        const withPadding = length => `gzip;q=0.5,${' '.repeat(length - 'gzip;q=0.5,zstd'.length)}zstd`;
        expect(withPadding(MAX_ACCEPT_ENCODING_LENGTH)).toHaveLength(MAX_ACCEPT_ENCODING_LENGTH);
        expect(negotiateCompressionEncoding(withPadding(MAX_ACCEPT_ENCODING_LENGTH))).toBe('zstd');
        expect(negotiateCompressionEncoding(withPadding(MAX_ACCEPT_ENCODING_LENGTH + 1))).toBeNull();
        expect(negotiateCompressionEncoding(withPadding(64 * 1024))).toBeNull();
        expect(parseAcceptEncoding(withPadding(MAX_ACCEPT_ENCODING_LENGTH + 1)).size).toBe(0);
    });

    test('the weight of an Accept-Encoding parameter is read in linear time', () => {
        // The limit is raised so that the weight reader itself sees the whole run of digits.
        const options = { maxLength: 64 * 1024 };
        const digitRun = `gzip;q=${'1'.repeat(64000)}x`;
        const hostileValues = [
            digitRun,
            digitRun,
            digitRun,
            `gzip;q=${'1'.repeat(32000)}.${'1'.repeat(32000)}x`,
            `gzip;q=.${'1'.repeat(64000)}x`,
            `gzip;q=${' '.repeat(64000)}x`,
        ];

        const startedAt = Date.now();
        const sizes = hostileValues.map(value => parseAcceptEncoding(value, options).size);
        const elapsedMs = Date.now() - startedAt;

        // Guard against quadratic backtracking, not a speed test. The linear parse needs a few
        // milliseconds for all six values, a quadratic expression needs about three seconds for
        // each copy of the digit run, and the bound is far above what a loaded machine adds.
        expect(elapsedMs).toBeLessThan(5000);
        expect(sizes).toEqual([0, 0, 0, 0, 0, 0]);
    });

    test('every Accept-Encoding that does not rank zstd strictly first gets the compression package answer byte for byte', async () => {
        const payload = { text: 'compressible response body for the negotiation order check '.repeat(150) };
        const mount = middleware => {
            const app = express();
            app.use(middleware);
            app.get('/json', (_req, res) => res.json(payload));
            return new Promise(resolve => {
                const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
            });
        };
        const servers = [
            await mount(getResponseCompressionMiddleware({ loopbackBypass: false })),
            await mount(compression({ filter: shouldCompressResponse })),
        ];
        const [ours, reference] = servers.map(srv => `http://127.0.0.1:${srv.address().port}/json`);

        try {
            const request = (url, acceptEncoding) => openRawHttpRequest(url, { headers: { 'Accept-Encoding': acceptEncoding } });
            const expectedJson = JSON.stringify(payload);

            const browser = await request(ours, 'gzip, deflate, br, zstd');
            expect(browser.headers['content-encoding']).toBe('br');
            expect(zlib.brotliDecompressSync(browser.body).toString('utf8')).toBe(expectedJson);
            expect(browser.body.equals((await request(reference, 'gzip, deflate, br, zstd')).body)).toBe(true);

            const gzipOnly = await request(ours, 'gzip, deflate');
            expect(gzipOnly.headers['content-encoding']).toBe('gzip');
            expect(zlib.gunzipSync(gzipOnly.body).toString('utf8')).toBe(expectedJson);
            expect(gzipOnly.body.equals((await request(reference, 'gzip, deflate')).body)).toBe(true);

            for (const header of ['gzip, zstd', 'gzip, deflate, zstd']) {
                const gzipAndZstd = await request(ours, header);
                expect(gzipAndZstd.headers['content-encoding']).toBe('gzip');
                expect(zlib.gunzipSync(gzipAndZstd.body).toString('utf8')).toBe(expectedJson);
                expect(gzipAndZstd.body.equals((await request(reference, header)).body)).toBe(true);
            }

            const brotliAheadOfZstd = await request(ours, 'br, zstd;q=0.9');
            expect(brotliAheadOfZstd.headers['content-encoding']).toBe('br');
            expect(brotliAheadOfZstd.body.equals((await request(reference, 'br, zstd;q=0.9')).body)).toBe(true);

            const zstdRankedFirst = await request(ours, 'gzip;q=0.5, zstd;q=1');
            expect(zstdRankedFirst.headers['content-encoding']).toBe('zstd');
            expect(zlib.zstdDecompressSync(zstdRankedFirst.body).toString('utf8')).toBe(expectedJson);
        } finally {
            await Promise.all(servers.map(srv => new Promise(resolve => srv.close(resolve))));
        }
    });
});
