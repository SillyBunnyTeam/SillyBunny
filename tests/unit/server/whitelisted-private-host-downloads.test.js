import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import { setConfigFilePath } from '../../../src/util.js';
import { MODULE_RELOAD_TIMEOUT_MS } from '../../support/util/module-reload-timeout.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-whitelisted-private-'));
const configPath = path.join(tempRoot, 'config.yaml');
// This suite whitelists localhost and keeps the private request filter off.
fs.writeFileSync(configPath, fs.readFileSync(path.join(repoRoot, 'default', 'config.yaml'), 'utf8'));
process.env.SILLYTAVERN_WHITELISTIMPORTDOMAINS = JSON.stringify(['localhost']);
setConfigFilePath(configPath);

const { fetchUntrustedUrl } = await import('../../../src/provider-url-validation.js');
const { router: assetsRouter } = await import('../../../src/endpoints/assets.js');
const { router: contentRouter } = await import('../../../src/endpoints/content-manager.js');

const directories = {
    root: path.join(tempRoot, 'user'),
    assets: path.join(tempRoot, 'user', 'assets'),
};
fs.mkdirSync(directories.assets, { recursive: true });

/** @type {http.Server} */
let fixture;
let fixturePort;
let localhostBase;
/** @type {string[]} */
let fixtureHits;
/** What the routes logged as an error or a warning during the test, so a failure says why the route answered as it did. */
let serverLog = [];
/** @type {http.Server} */
let appServer;
let appBase;

async function postJson(route, body) {
    const response = await fetch(`${appBase}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
}

beforeAll(async () => {
    fixture = http.createServer((request, response) => {
        fixtureHits.push(`${request.headers.host}${request.url}`);
        if (request.url === '/to-unlisted') {
            response.writeHead(302, { Location: `http://127.0.0.1:${fixturePort}/secret.png` });
            response.end();
            return;
        }
        response.writeHead(200, { 'Content-Type': 'image/png' });
        response.end(PNG_BYTES);
    });
    await new Promise(resolve => fixture.listen(0, 'localhost', resolve));
    fixturePort = /** @type {import('node:net').AddressInfo} */ (fixture.address()).port;
    localhostBase = `http://localhost:${fixturePort}`;

    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { directories, profile: { handle: 'private-host-user', name: 'Tester' } };
        next();
    });
    app.use('/api/assets', assetsRouter);
    app.use('/api/content', contentRouter);
    appServer = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    appBase = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (appServer.address()).port}`;
});

beforeEach(() => {
    fixtureHits = [];
    serverLog = [];
    for (const method of ['debug', 'error', 'info', 'log', 'warn']) {
        jest.spyOn(console, method).mockImplementation((...args) => {
            if (method === 'error' || method === 'warn') {
                serverLog.push(args.map(arg => (arg instanceof Error ? arg.stack : String(arg))).join(' '));
            }
        });
    }
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(path.join(directories.assets, 'bgm', 'song.mp3'), { force: true });
});

afterAll(async () => {
    for (const server of [fixture, appServer]) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5 });
});

describe('a host that the operator put in whitelistImportDomains may be private', () => {
    test('POST /api/assets/download stores a file from the whitelisted localhost', async () => {
        const reply = await postJson('/api/assets/download', { url: `${localhostBase}/song.mp3`, category: 'bgm', filename: 'song.mp3' });

        // The log is in the object so that a failure shows why the route answered as it did.
        expect({ status: reply.status, serverLog }).toMatchObject({ status: 200 });
        expect(fs.readFileSync(path.join(directories.assets, 'bgm', 'song.mp3')).equals(PNG_BYTES)).toBe(true);
    }, MODULE_RELOAD_TIMEOUT_MS);

    test('POST /api/content/importURL returns the card bytes from the whitelisted localhost', async () => {
        const reply = await postJson('/api/content/importURL', { url: `${localhostBase}/card.png` });

        // The log is in the object so that a failure shows why the route answered as it did.
        expect({ status: reply.status, serverLog }).toMatchObject({ status: 200 });
        expect(reply.bytes.equals(PNG_BYTES)).toBe(true);
    }, MODULE_RELOAD_TIMEOUT_MS);
});

describe('the whitelist stays the boundary', () => {
    test.each([
        ['/api/assets/download', { category: 'bgm', filename: 'song.mp3' }],
        ['/api/content/importURL', {}],
    ])('%s refuses a redirect from the whitelisted host to a host that is not whitelisted', async (route, extra) => {
        const reply = await postJson(route, { url: `${localhostBase}/to-unlisted`, ...extra });

        expect(reply.status).toBe(500);
        expect(fixtureHits).toEqual([`localhost:${fixturePort}/to-unlisted`]);
        expect(fs.existsSync(path.join(directories.assets, 'bgm', 'song.mp3'))).toBe(false);
    }, MODULE_RELOAD_TIMEOUT_MS);

    test.each([
        ['a private address', () => `http://127.0.0.1:${fixturePort}/song.mp3`],
        ['a public host', () => 'http://example.com/song.mp3'],
    ])('both routes refuse %s that is not whitelisted without a request', async (_label, makeUrl) => {
        const url = makeUrl();

        const download = await postJson('/api/assets/download', { url, category: 'bgm', filename: 'song.mp3' });
        const importUrl = await postJson('/api/content/importURL', { url });

        expect(download.status).toBe(404);
        expect(importUrl.status).toBe(404);
        expect(fixtureHits).toEqual([]);
        expect(fs.existsSync(path.join(directories.assets, 'bgm', 'song.mp3'))).toBe(false);
    }, MODULE_RELOAD_TIMEOUT_MS);

    test('fetchUntrustedUrl refuses a private address unless the caller allows it', async () => {
        await expect(fetchUntrustedUrl(`${localhostBase}/card.png`, { timeoutMs: 3000 })).rejects.toThrow(/private IP address/);
        expect(fixtureHits).toEqual([]);

        const allowed = await fetchUntrustedUrl(`${localhostBase}/card.png`, { timeoutMs: 3000, allowPrivateAddresses: true });
        expect(allowed.ok).toBe(true);
        expect(Buffer.from(await allowed.arrayBuffer()).equals(PNG_BYTES)).toBe(true);
    }, MODULE_RELOAD_TIMEOUT_MS);

    test('concurrent cold fetchUntrustedUrl calls share one sequential transport load', async () => {
        jest.resetModules();
        const { setConfigFilePath: setFreshConfigFilePath } = await import('../../../src/util.js');
        setFreshConfigFilePath(configPath);
        const { fetchUntrustedUrl: coldFetchUntrustedUrl } = await import('../../../src/provider-url-validation.js');

        const [first, second] = await Promise.all([
            coldFetchUntrustedUrl(`${localhostBase}/cold-a.png`, { timeoutMs: 3000, allowPrivateAddresses: true }),
            coldFetchUntrustedUrl(`${localhostBase}/cold-b.png`, { timeoutMs: 3000, allowPrivateAddresses: true }),
        ]);

        expect(first.ok).toBe(true);
        expect(second.ok).toBe(true);
        expect(Buffer.from(await first.arrayBuffer()).equals(PNG_BYTES)).toBe(true);
        expect(Buffer.from(await second.arrayBuffer()).equals(PNG_BYTES)).toBe(true);
    }, MODULE_RELOAD_TIMEOUT_MS);
});
