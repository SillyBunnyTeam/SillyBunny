import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants, gunzipSync, gzipSync } from 'node:zlib';

import { afterEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import getResponseCompressionMiddleware, {
    ANDROID_STATIC_COMPRESSION_CACHE_BYTES,
    DESKTOP_STATIC_COMPRESSION_CACHE_BYTES,
    createCompressedStaticMiddleware,
    createStaticCompressionCache,
    getDefaultStaticCompressionCacheMaxBytes,
    isDirectLoopbackRequest,
    shouldBypassLoopbackCompression,
} from '../../../src/middleware/response-compression.js';
import { applyFrontendAssetHeaders } from '../../../src/frontend-assets.js';
import { setPublicAssetHeaders } from '../../../src/middleware/frontend-assets.js';
import getWebpackServeMiddleware from '../../../src/middleware/webpack-serve.js';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const tempDirs = [];

function makeTempDir(prefix = 'sb-perf-pr5-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function getRawHttp(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { headers });
        req.setTimeout(3000, () => req.destroy(new Error(`Timeout: ${url}`)));
        req.once('error', reject);
        req.once('response', async (res) => {
            const chunks = [];
            for await (const chunk of res) {
                chunks.push(chunk);
            }
            resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks),
            });
        });
    });
}

function getRawPath(port, rawPath, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
        // `http.get(url)` would normalize dot segments and double slashes, so the request line is built by hand.
        const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers });
        req.setTimeout(3000, () => req.destroy(new Error(`Timeout: ${rawPath}`)));
        req.once('error', reject);
        req.once('response', async (res) => {
            const chunks = [];
            for await (const chunk of res) {
                chunks.push(chunk);
            }
            resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks),
            });
        });
        req.end();
    });
}

afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('Loopback compression bypass and bounded static LRU', () => {
    test('bypasses loopback ONLY when no proxy headers are present', () => {
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '127.0.0.2' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::FFFF:127.0.0.1' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.2' }, headers: {} })).toBe(true);
        expect(isDirectLoopbackRequest({ socket: { remoteAddress: '192.168.1.25' }, headers: {} })).toBe(false);

        for (const proxyHeader of ['x-forwarded-for', 'forwarded', 'via', 'x-real-ip', 'cf-connecting-ip', 'x-forwarded-proto', 'x-forwarded-host']) {
            const req = {
                socket: { remoteAddress: '127.0.0.1' },
                headers: { [proxyHeader]: '203.0.113.5' },
            };
            expect(isDirectLoopbackRequest(req)).toBe(false);
            expect(shouldBypassLoopbackCompression(req, { loopbackBypass: 'auto', env: {} })).toBe(false);
        }

        const directLoopback = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
        expect(shouldBypassLoopbackCompression(directLoopback, { loopbackBypass: 'auto', env: {} })).toBe(true);
        expect(shouldBypassLoopbackCompression(directLoopback, { loopbackBypass: false, env: {} })).toBe(false);
        expect(shouldBypassLoopbackCompression(directLoopback, { loopbackBypass: 'auto', env: { SILLYBUNNY_TEST_COMPRESSION: '1' } })).toBe(false);
    });

    test('judges a request by its socket address and never by request.ip, which follows X-Forwarded-For under trust proxy', () => {
        // With trust proxy on, Express sets `ip` from the header, so a remote client can make `ip` read as loopback.
        expect(isDirectLoopbackRequest({ ip: '127.0.0.1', socket: { remoteAddress: '192.0.2.10' }, headers: {} })).toBe(false);
        expect(isDirectLoopbackRequest({ ip: '192.0.2.10', socket: { remoteAddress: '127.0.0.1' }, headers: {} })).toBe(true);
    });

    test('the loopback bypass and requireHttps judge the same requests local, except that Via and X-Forwarded-Host only end the bypass', async () => {
        const previousRequireHttps = process.env.SILLYTAVERN_REQUIREHTTPS;
        process.env.SILLYTAVERN_REQUIREHTTPS = 'true';
        let requireHttpsMiddleware;
        try {
            ({ default: requireHttpsMiddleware } = await import('../../../src/middleware/requireHttps.js'));
        } finally {
            if (previousRequireHttps === undefined) {
                delete process.env.SILLYTAVERN_REQUIREHTTPS;
            } else {
                process.env.SILLYTAVERN_REQUIREHTTPS = previousRequireHttps;
            }
        }

        // requireHttps lets plain HTTP through only for a request from this machine, so a pass on a request that says
        // "http" over a non-secure connection means it judged the request local.
        const requireHttpsJudgesLocal = (address, headers) => {
            let passed = false;
            requireHttpsMiddleware(
                { ip: address, socket: { remoteAddress: address }, secure: false, hostname: 'app.example', headers },
                { status() { return this; }, json() {} },
                () => { passed = true; },
            );
            return passed;
        };
        const bypassJudgesLocal = (address, headers) => shouldBypassLoopbackCompression(
            { ip: address, socket: { remoteAddress: address }, headers },
            { loopbackBypass: 'auto', env: {} },
        );

        const loopbackAddresses = ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.2'];
        const remoteAddresses = ['192.0.2.10', '::ffff:192.0.2.10', '2001:db8::1'];
        const sharedHeaders = ['forwarded', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'cf-connecting-ip'];
        const headerSets = [{}, { host: 'localhost' }, ...sharedHeaders.map(name => ({ [name]: 'http' })), { 'x-forwarded-for': '' }];

        const disagreements = [];
        let judgedLocal = 0;
        for (const address of [...loopbackAddresses, ...remoteAddresses]) {
            for (const headers of headerSets) {
                const forRequireHttps = requireHttpsJudgesLocal(address, headers);
                const forBypass = bypassJudgesLocal(address, headers);
                judgedLocal += forBypass ? 1 : 0;
                if (forRequireHttps !== forBypass) {
                    disagreements.push({ address, headers, requireHttps: forRequireHttps, bypass: forBypass });
                }
            }
        }
        expect(disagreements).toEqual([]);
        expect(judgedLocal).toBeGreaterThan(0);

        // HTTPS enforcement keeps a fixed header list so extra forwarding headers do not reject local requests.
        // The bypass only saves CPU, so for it a wrong "not local" costs a compressed response and it counts both headers.
        for (const address of loopbackAddresses) {
            for (const headerName of ['via', 'x-forwarded-host']) {
                const headers = { [headerName]: 'proxy.example' };
                expect({ address, headerName, requireHttpsLocal: requireHttpsJudgesLocal(address, headers) })
                    .toEqual({ address, headerName, requireHttpsLocal: true });
                expect({ address, headerName, bypass: bypassJudgesLocal(address, headers) })
                    .toEqual({ address, headerName, bypass: false });
            }
        }
        for (const address of remoteAddresses) {
            expect(requireHttpsJudgesLocal(address, { via: '1.1 proxy' })).toBe(false);
        }
    });

    test('compresses proxied dynamic responses at the compression package defaults and keeps the 2048-byte threshold', async () => {
        const largePayload = { text: 'sillybunny-perf-payload-'.repeat(200) };
        const smallPayload = { text: 'tiny' };
        let observedAcceptEncoding = null;

        const app = express();
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.get('/large', (req, res) => {
            observedAcceptEncoding = req.headers['accept-encoding'];
            res.json(largePayload);
        });
        app.get('/small', (_req, res) => res.json(smallPayload));
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const url = `http://127.0.0.1:${server.address().port}`;
            const largeJson = Buffer.from(JSON.stringify(largePayload));
            const brotliDefault = brotliCompressSync(largeJson, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
            const gzipDefault = gzipSync(largeJson, { level: 6 });

            const directRes = await getRawHttp(`${url}/large`, { 'Accept-Encoding': 'gzip, deflate, br' });
            expect(directRes.headers['content-encoding']).toBeUndefined();

            const proxiedBrotli = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'gzip, deflate, br',
                'X-Real-IP': '198.51.100.42',
            });
            expect(proxiedBrotli.headers['content-encoding']).toBe('br');
            expect(proxiedBrotli.body.equals(brotliDefault)).toBe(true);

            const proxiedGzip = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'gzip',
                'X-Real-IP': '198.51.100.42',
            });
            expect(proxiedGzip.headers['content-encoding']).toBe('gzip');
            expect(proxiedGzip.body.length).toBe(gzipDefault.length);
            expect(gunzipSync(proxiedGzip.body).equals(largeJson)).toBe(true);

            // A client that accepts brotli keeps getting brotli whatever the runtime, and the request headers reach routes untouched.
            const proxiedZstdClient = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'gzip, deflate, br, zstd',
                'Forwarded': 'for=198.51.100.42',
            });
            expect(proxiedZstdClient.headers['content-encoding']).toBe('br');
            expect(observedAcceptEncoding).toBe('gzip, deflate, br, zstd');
            expect(JSON.parse(brotliDecompressSync(proxiedZstdClient.body).toString('utf8'))).toEqual(largePayload);

            const proxiedBrOnly = await getRawHttp(`${url}/large`, {
                'Accept-Encoding': 'br, gzip;q=0',
                'Via': '1.1 reverse-proxy',
            });
            expect(proxiedBrOnly.headers['content-encoding']).toBe('br');

            const proxiedSmall = await getRawHttp(`${url}/small`, {
                'Accept-Encoding': 'gzip, deflate, br',
                'X-Real-IP': '198.51.100.42',
            });
            expect(proxiedSmall.headers['content-encoding']).toBeUndefined();
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('caps static compressed LRU at 32 MB Android / 128 MB desktop, evicts old bytes, and invalidates on mtime/size change', async () => {
        expect(getDefaultStaticCompressionCacheMaxBytes({ platform: 'android', env: {} })).toBe(ANDROID_STATIC_COMPRESSION_CACHE_BYTES);
        expect(getDefaultStaticCompressionCacheMaxBytes({ platform: 'linux', env: { SILLYBUNNY_ANDROID_APP: '1' } })).toBe(ANDROID_STATIC_COMPRESSION_CACHE_BYTES);
        expect(getDefaultStaticCompressionCacheMaxBytes({ platform: 'win32', env: {} })).toBe(DESKTOP_STATIC_COMPRESSION_CACHE_BYTES);

        const staticRoot = makeTempDir('sb-static-lru-');
        const assetAPath = path.join(staticRoot, 'a.js');
        const assetBPath = path.join(staticRoot, 'b.js');
        fs.writeFileSync(assetAPath, `export const a = "${'alpha-'.repeat(800)}";\n`);
        fs.writeFileSync(assetBPath, `export const b = "${'bravo-'.repeat(800)}";\n`);

        const statA = fs.statSync(assetAPath);
        const entryAProbeCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const warmedProbe = await entryAProbeCache.warm(assetAPath, statA, 'gzip');
        expect(warmedProbe).not.toBeNull();

        const boundedCache = createStaticCompressionCache({ maxBytes: warmedProbe.buffer.byteLength + 16 });
        await boundedCache.warm(assetAPath, statA, 'gzip');
        expect(boundedCache.get(assetAPath, statA, 'gzip')).not.toBeNull();

        const statB = fs.statSync(assetBPath);
        await boundedCache.warm(assetBPath, statB, 'gzip');
        expect(boundedCache.stats().bytesUsed).toBeLessThanOrEqual(warmedProbe.buffer.byteLength + 16);
        expect(boundedCache.get(assetAPath, statA, 'gzip')).toBeNull();
        expect(boundedCache.get(assetBPath, statB, 'gzip')).not.toBeNull();

        const middlewareCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const app = express();
        app.use(createCompressedStaticMiddleware(staticRoot, { cache: middlewareCache, preferGzip: true, loopbackBypass: false }));
        app.use(express.static(staticRoot));
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const url = `http://127.0.0.1:${server.address().port}/a.js`;
            const firstMiss = await getRawHttp(url, { 'Accept-Encoding': 'gzip' });
            expect(firstMiss.statusCode).toBe(200);
            expect(firstMiss.headers.vary).toContain('Accept-Encoding');

            await middlewareCache.warm(assetAPath, statA, 'gzip');
            const secondHit = await getRawHttp(url, { 'Accept-Encoding': 'gzip' });
            expect(secondHit.headers['content-encoding']).toBe('gzip');
            expect(secondHit.headers.vary).toContain('Accept-Encoding');
            expect(secondHit.headers.etag).toBe(firstMiss.headers.etag);
            expect(secondHit.headers.etag).toMatch(/^W\/"/);
            expect(gunzipSync(secondHit.body).toString('utf8')).toContain('export const a =');

            const notModified = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'If-None-Match': secondHit.headers.etag,
            });
            expect(notModified.statusCode).toBe(304);

            const strongFormNotModified = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'If-None-Match': secondHit.headers.etag.replace(/^W\//, ''),
            });
            expect(strongFormNotModified.statusCode).toBe(304);

            const wildcardNotModified = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'If-None-Match': '*',
            });
            expect(wildcardNotModified.statusCode).toBe(304);

            const updatedSource = `export const a = "${'updated-delta-'.repeat(900)}";\n`;
            fs.writeFileSync(assetAPath, updatedSource);
            const future = new Date(Date.now() + 10_000);
            fs.utimesSync(assetAPath, future, future);

            const afterMutate = await getRawHttp(url, { 'Accept-Encoding': 'gzip' });
            expect(afterMutate.body.toString('utf8')).toBe(updatedSource);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('compressed static cache answers every request path like express.static, whether the cache is cold or warm', async () => {
        const parentRoot = makeTempDir('sb-static-parity-');
        const staticRoot = path.join(parentRoot, 'public');
        const body = `export const value = "${'parity-'.repeat(800)}";\n`;
        const realFiles = ['a.js', '.dot.js', 'sub/b.css', '.hidden/secret.json', 'sub/index.html'];
        for (const relative of realFiles) {
            fs.mkdirSync(path.dirname(path.join(staticRoot, relative)), { recursive: true });
            fs.writeFileSync(path.join(staticRoot, relative), body);
        }

        const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
        const cachedApp = express();
        cachedApp.use(createCompressedStaticMiddleware(staticRoot, { cache, loopbackBypass: false, env: {} }));
        cachedApp.use(express.static(staticRoot));
        const referenceApp = express();
        referenceApp.use(express.static(staticRoot));

        const listen = app => new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const cachedServer = await listen(cachedApp);
        const referenceServer = await listen(referenceApp);

        const rootName = path.basename(staticRoot);
        const requestPaths = [
            '/a.js',
            '//a.js',
            '/./a.js',
            '/sub/../a.js',
            '/a.js?cache=1',
            '/.dot.js',
            '/sub/.dot.js',
            '/.hidden/secret.json',
            '/a.js/',
            '/a.js%2F',
            '/.dot.js/',
            '/.dot.js%2F',
            '/sub/b.css',
            '/sub/b.css/',
            '/sub/index.html',
            '/sub/index.html/',
            '/sub/',
            '/missing.js',
            '/../a.js',
            '/%2e%2e/a.js',
            '/sub/..%2f..%2fa.js',
            `/sub/../../${rootName}/a.js`,
            `/sub/..%2f..%2f${rootName}%2fa.js`,
            '/a%5C..%5Ca.js',
            '/a.js%00',
            '/%E0%A4%A.js',
        ];

        const readAll = async (port, headers) => {
            const results = [];
            for (const requestPath of requestPaths) {
                const response = await getRawPath(port, requestPath, headers);
                const decoded = response.headers['content-encoding'] === 'gzip' ? gunzipSync(response.body) : response.body;
                results.push({ requestPath, statusCode: response.statusCode, servedBody: response.statusCode === 200 ? decoded.equals(Buffer.from(body)) : null });
            }
            return results;
        };

        try {
            const headers = { 'Accept-Encoding': 'gzip' };
            const expected = await readAll(referenceServer.address().port, headers);
            expect(expected.find(r => r.requestPath === '/a.js').statusCode).toBe(200);
            expect(expected.find(r => r.requestPath === '/.dot.js').statusCode).toBe(404);

            const cold = await readAll(cachedServer.address().port, headers);
            expect(cold).toEqual(expected);

            for (const relative of realFiles) {
                const filePath = path.join(staticRoot, relative);
                await cache.warm(filePath, fs.statSync(filePath), 'gzip');
            }
            const warm = await readAll(cachedServer.address().port, headers);
            expect(warm).toEqual(expected);

            const warmHit = await getRawPath(cachedServer.address().port, '/a.js', headers);
            expect(warmHit.headers['content-encoding']).toBe('gzip');

            const failedPrecondition = await getRawPath(cachedServer.address().port, '/a.js', { ...headers, 'If-Match': '"not-the-etag"' });
            const referencePrecondition = await getRawPath(referenceServer.address().port, '/a.js', { ...headers, 'If-Match': '"not-the-etag"' });
            expect(referencePrecondition.statusCode).toBe(412);
            expect(failedPrecondition.statusCode).toBe(412);
        } finally {
            await new Promise(resolve => cachedServer.close(resolve));
            await new Promise(resolve => referenceServer.close(resolve));
        }
    });

    test('mounts static compressed LRU in server-main.js, honors no-transform, and rejects mid-warm file mutations', async () => {
        const serverMainSource = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');
        const staticLruPos = serverMainSource.indexOf('createCompressedStaticMiddleware(publicDirectory');
        const expressStaticPos = serverMainSource.indexOf('express.static(publicDirectory');
        expect(staticLruPos).toBeGreaterThan(-1);
        expect(expressStaticPos).toBeGreaterThan(staticLruPos);

        const staticRoot = makeTempDir('sb-static-live-');
        const scriptPath = path.join(staticRoot, 'app.js');
        const noTransformPath = path.join(staticRoot, 'raw.js');
        const payloadText = `export const msg = "${'live-lru-'.repeat(600)}";\n`;
        fs.writeFileSync(scriptPath, payloadText);
        fs.writeFileSync(noTransformPath, payloadText);

        const staleCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const initialStat = fs.statSync(scriptPath);
        const mismatchedWarm = await staleCache.warm(scriptPath, {
            size: initialStat.size + 10,
            mtimeMs: initialStat.mtimeMs,
        }, 'gzip');
        expect(mismatchedWarm).toBeNull();
        expect(staleCache.stats().entries).toBe(0);

        const liveCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });
        const customSetHeaders = (res, filePath) => {
            if (filePath.endsWith('raw.js')) {
                res.setHeader('Cache-Control', 'public, no-transform');
                return;
            }
            setPublicAssetHeaders(res, filePath);
        };

        const app = express();
        app.use(getResponseCompressionMiddleware({ env: {} }));
        app.use(createCompressedStaticMiddleware(staticRoot, {
            cache: liveCache,
            preferGzip: true,
            env: {},
            setHeaders: customSetHeaders,
        }));
        app.use(express.static(staticRoot, { setHeaders: customSetHeaders }));

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            const directLoopback = await getRawHttp(`${baseUrl}/app.js`, { 'Accept-Encoding': 'gzip, br' });
            expect(directLoopback.headers['content-encoding']).toBeUndefined();
            expect(liveCache.stats().entries).toBe(0);

            const proxiedMiss = await getRawHttp(`${baseUrl}/app.js`, {
                'Accept-Encoding': 'gzip, br',
                'Via': '1.1 edge',
            });
            expect(proxiedMiss.headers['content-encoding']).toBe('br');
            expect(brotliDecompressSync(proxiedMiss.body).toString('utf8')).toBe(payloadText);

            await liveCache.warm(scriptPath, fs.statSync(scriptPath), 'gzip');
            const proxiedHit = await getRawHttp(`${baseUrl}/app.js`, {
                'Accept-Encoding': 'gzip, br',
                'Via': '1.1 edge',
            });
            expect(proxiedHit.headers['content-encoding']).toBe('gzip');
            expect(proxiedHit.headers['cache-control']).toBe('no-cache');
            expect(proxiedHit.headers.etag).toBe(proxiedMiss.headers.etag);
            expect(proxiedHit.headers.etag).toMatch(/^W\/"/);
            expect(proxiedHit.headers.vary).toContain('Accept-Encoding');
            expect(liveCache.stats().hits).toBeGreaterThanOrEqual(1);
            expect(gunzipSync(proxiedHit.body).toString('utf8')).toBe(payloadText);

            const noTransformRes = await getRawHttp(`${baseUrl}/raw.js`, {
                'Accept-Encoding': 'gzip, br',
                'Via': '1.1 edge',
            });
            expect(noTransformRes.headers['content-encoding']).toBeUndefined();
            expect(noTransformRes.headers.vary).toBeUndefined();
            expect(noTransformRes.body.toString('utf8')).toBe(payloadText);
            expect(liveCache.get(noTransformPath, fs.statSync(noTransformPath), 'gzip')).toBeNull();
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('serves hashed /frontend-assets/ through compressed static LRU (br/gzip, immutable, ETag, 304) for proxied clients and bypasses direct loopback', async () => {
        const distDir = makeTempDir('sb-dist-frontend-');
        const hashedFile = 'style-0123456789ab.css';
        const cssBody = 'body { background: #111; color: #eee; }\n'.repeat(120);
        const hashedPath = path.join(distDir, hashedFile);
        fs.writeFileSync(hashedPath, cssBody, 'utf8');

        const assetCache = createStaticCompressionCache({ maxBytes: 1024 * 1024 });

        const app = express();
        app.use('/frontend-assets', createCompressedStaticMiddleware(distDir, {
            cache: assetCache,
            setHeaders: applyFrontendAssetHeaders,
            loopbackBypass: 'auto',
            preferGzip: false,
        }), express.static(distDir, { setHeaders: applyFrontendAssetHeaders }));

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });

        try {
            const url = `http://127.0.0.1:${server.address().port}/frontend-assets/${hashedFile}`;

            // First proxied request warms the LRU asynchronously while serving 200.
            const firstProxied = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
                'X-Forwarded-For': '203.0.113.42',
            });
            expect(firstProxied.statusCode).toBe(200);
            expect(firstProxied.headers.vary).toMatch(/Accept-Encoding/i);

            // Warm both br and gzip encodings explicitly for deterministic assertions.
            const stat = fs.statSync(hashedPath);
            await assetCache.warm(hashedPath, stat, 'br');
            await assetCache.warm(hashedPath, stat, 'gzip');

            const brRes = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
                'X-Forwarded-For': '203.0.113.42',
            });
            expect(brRes.statusCode).toBe(200);
            expect(brRes.headers['content-encoding']).toBe('br');
            expect(brRes.headers['cache-control']).toContain('immutable');
            expect(brRes.headers.etag).toBeTruthy();
            expect(brotliDecompressSync(brRes.body).toString('utf8')).toBe(cssBody);

            const gzipRes = await getRawHttp(url, {
                'Accept-Encoding': 'gzip',
                'X-Forwarded-For': '203.0.113.42',
            });
            expect(gzipRes.statusCode).toBe(200);
            expect(gzipRes.headers['content-encoding']).toBe('gzip');
            expect(gzipRes.headers['cache-control']).toContain('immutable');
            expect(gzipRes.headers.etag).toBeTruthy();
            expect(gunzipSync(gzipRes.body).toString('utf8')).toBe(cssBody);

            const conditional = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
                'X-Forwarded-For': '203.0.113.42',
                'If-None-Match': brRes.headers.etag,
            });
            expect(conditional.statusCode).toBe(304);

            const loopback = await getRawHttp(url, {
                'Accept-Encoding': 'br, gzip',
            });
            expect(loopback.statusCode).toBe(200);
            expect(loopback.headers['content-encoding']).toBeUndefined();
            expect(loopback.body.toString('utf8')).toBe(cssBody);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    describe('canServe option of the compressed static middleware', () => {
        const body = `export const value = "${'can-serve-'.repeat(400)}";\n`;
        const gzipHeaders = { 'Accept-Encoding': 'gzip' };

        function makeRoot(files = { 'a.js': body }) {
            const staticRoot = makeTempDir('sb-can-serve-');
            for (const [relative, content] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(staticRoot, relative)), { recursive: true });
                fs.writeFileSync(path.join(staticRoot, relative), content);
            }
            return staticRoot;
        }

        /** Runs `run(port)` against `app` and closes the server, kept-alive sockets included, whatever the outcome. */
        async function withServer(app, run) {
            const server = await new Promise(resolve => {
                const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
            });
            try {
                return await run(server.address().port);
            } finally {
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        }

        function mountWithFallback(staticRoot, options) {
            const app = express();
            app.use(createCompressedStaticMiddleware(staticRoot, { loopbackBypass: false, ...options }));
            app.use(express.static(staticRoot));
            return app;
        }

        test('does not answer, set a header, look up or warm the cache for a file that canServe refuses, even when the cache already holds it', async () => {
            const staticRoot = makeRoot();
            const filePath = path.join(staticRoot, 'a.js');
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            await cache.warm(filePath, fs.statSync(filePath), 'gzip');
            expect(cache.stats().entries).toBe(1);
            const get = jest.spyOn(cache, 'get');
            const warm = jest.spyOn(cache, 'warm');
            const canServe = jest.fn(() => false);

            await withServer(mountWithFallback(staticRoot, { cache, canServe }), async (port) => {
                for (let attempt = 1; attempt <= 3; attempt += 1) {
                    const response = await getRawPath(port, '/a.js', gzipHeaders);
                    expect(response.statusCode).toBe(200);
                    expect(response.headers['content-encoding']).toBeUndefined();
                    expect(response.headers.vary).toBeUndefined();
                    expect(response.headers.etag).toMatch(/^W\/"/);
                    expect(response.body.toString('utf8')).toBe(body);
                }
            });

            expect(canServe).toHaveBeenCalledTimes(3);
            expect(get).not.toHaveBeenCalled();
            expect(warm).not.toHaveBeenCalled();
        });

        test('gives canServe the resolved absolute path and the stat, and keeps serving an allowed file from the cache', async () => {
            const staticRoot = makeRoot();
            const filePath = path.join(staticRoot, 'a.js');
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const canServe = jest.fn(() => true);

            await withServer(mountWithFallback(staticRoot, { cache, canServe }), async (port) => {
                const cold = await getRawPath(port, '/./a.js?cache=1', gzipHeaders);
                expect(cold.statusCode).toBe(200);
                expect(cold.headers['content-encoding']).toBeUndefined();

                await cache.warm(filePath, fs.statSync(filePath), 'gzip');
                const warm = await getRawPath(port, '/a.js', gzipHeaders);
                expect(warm.headers['content-encoding']).toBe('gzip');
                expect(gunzipSync(warm.body).toString('utf8')).toBe(body);
            });

            expect(canServe).toHaveBeenCalledTimes(2);
            for (const [targetPath, fileStat] of canServe.mock.calls) {
                expect(targetPath).toBe(filePath);
                expect(fileStat.isFile()).toBe(true);
                expect(fileStat.size).toBe(Buffer.byteLength(body));
            }
            expect(cache.stats().hits).toBe(1);
        });

        test('does not call canServe for a request that the middleware passes on anyway', async () => {
            const staticRoot = makeRoot({
                'a.js': body,
                'raw.js': body,
                '.dot.js': body,
                'a.png': body,
                'sub/index.html': body,
            });
            const canServe = jest.fn(() => true);
            const setHeaders = (res, filePath) => {
                if (filePath.endsWith('raw.js')) {
                    res.setHeader('Cache-Control', 'public, no-transform');
                }
            };
            const passedOn = [
                ['a POST', '/a.js', gzipHeaders, 'POST'],
                ['a Range request', '/a.js', { ...gzipHeaders, Range: 'bytes=0-9' }],
                ['an If-Match request', '/a.js', { ...gzipHeaders, 'If-Match': '"x"' }],
                ['an If-Unmodified-Since request', '/a.js', { ...gzipHeaders, 'If-Unmodified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT' }],
                ['a client without Accept-Encoding', '/a.js', {}],
                ['a client that refuses both encodings', '/a.js', { 'Accept-Encoding': 'identity' }],
                ['a missing file', '/missing.js', gzipHeaders],
                ['a directory', '/sub', gzipHeaders],
                ['a dotfile', '/.dot.js', gzipHeaders],
                ['a trailing slash', '/a.js/', gzipHeaders],
                ['a malformed escape', '/%E0%A4%A.js', gzipHeaders],
                ['an extension that is not compressed', '/a.png', gzipHeaders],
                ['a file that opts out with no-transform', '/raw.js', gzipHeaders],
            ];

            await withServer(mountWithFallback(staticRoot, { cache: createStaticCompressionCache(), canServe, setHeaders }), async (port) => {
                for (const [label, requestPath, headers, method] of passedOn) {
                    await getRawPath(port, requestPath, headers, method);
                    expect({ label, calls: canServe.mock.calls.length }).toEqual({ label, calls: 0 });
                }

                await getRawPath(port, '/a.js', gzipHeaders);
                expect(canServe).toHaveBeenCalledTimes(1);
            });

            const loopbackApp = mountWithFallback(staticRoot, { cache: createStaticCompressionCache(), canServe, loopbackBypass: 'auto', env: {} });
            await withServer(loopbackApp, async (port) => {
                await getRawPath(port, '/a.js', gzipHeaders);
                expect(canServe).toHaveBeenCalledTimes(1);
            });
        });

        test('treats a canServe that throws, or that does not return true, as "do not serve", and does not answer 500 itself', async () => {
            const staticRoot = makeRoot();
            const filePath = path.join(staticRoot, 'a.js');
            const refusals = {
                throws: () => {
                    throw new Error('predicate failed');
                },
                returnsNothing: () => undefined,
                returnsPromise: () => Promise.resolve(true),
            };

            for (const [label, canServe] of Object.entries(refusals)) {
                const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
                await cache.warm(filePath, fs.statSync(filePath), 'gzip');
                const warm = jest.spyOn(cache, 'warm');

                await withServer(mountWithFallback(staticRoot, { cache, canServe }), async (port) => {
                    for (let attempt = 1; attempt <= 2; attempt += 1) {
                        const response = await getRawPath(port, '/a.js', gzipHeaders);
                        expect({ label, status: response.statusCode, encoding: response.headers['content-encoding'] }).toEqual({ label, status: 200, encoding: undefined });
                        expect(response.body.toString('utf8')).toBe(body);
                    }
                });

                expect(warm).not.toHaveBeenCalled();
            }
        });

        test('server-main.js hands the immutable route\'s predicate to the compressed middleware of /frontend-assets/ and to no other mount', () => {
            const serverMainSource = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');
            const immutableMount = /const compressedFrontendImmutableMiddleware = createCompressedStaticMiddleware\(FRONTEND_DIST_ROOT, \{[^}]*\}\);/.exec(serverMainSource);
            expect(immutableMount?.[0]).toContain('canServe: frontendAssetMiddleware.canServeImmutable');
            expect(serverMainSource.match(/\bcanServe:/g)).toHaveLength(1);
        });
    });

    test('wires compressed static LRU ahead of /frontend-assets/, dist/frontend/ fallbacks, and /lib.js', () => {
        const serverMainSource = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');
        expect(serverMainSource).toContain('FRONTEND_DIST_ROOT');
        expect(serverMainSource).toContain('applyFrontendAssetHeaders');
        expect(serverMainSource).toContain('createCompressedStaticMiddleware(FRONTEND_DIST_ROOT');
        expect(serverMainSource).toContain('app.use(FRONTEND_ASSET_PREFIX, compressedFrontendImmutableMiddleware, frontendAssetMiddleware.immutableAssets);');
        expect(serverMainSource).toContain('compressedFrontendPublicMiddleware(request, response');

        const webpackServeSource = fs.readFileSync(path.join(repoRoot, 'src', 'middleware', 'webpack-serve.js'), 'utf8');
        expect(webpackServeSource).toContain('createCompressedStaticMiddleware');
        expect(webpackServeSource).toContain('getCompressedLibHandler(outputPath)');
        expect(webpackServeSource).toContain('response.setHeader(\'Cache-Control\', \'no-cache\')');
        expect(webpackServeSource).toContain('error.code !== \'ENOENT\'');
        expect(typeof getWebpackServeMiddleware).toBe('function');
    });
});
