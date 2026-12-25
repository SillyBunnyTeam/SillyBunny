import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

import { callMiddleware, closeApps, createTempDirectory, removeTempDirectory, resetServerModules, sendRequest, startApp } from '../../support/util/middleware-harness.js';
import { MODULE_RELOAD_TIMEOUT_MS } from '../../support/util/module-reload-timeout.js';

const REMOTE = '198.51.100.20';
const LISTED_PROXY = '192.0.2.50';
const CLIENT = '203.0.113.9';

function fromAddress(ip, hostname, headers = {}) {
    return { ip, hostname, secure: false, headers: { host: hostname, ...headers } };
}

describe('requireHttps client address', () => {
    let middleware;
    let app;

    beforeAll(async () => {
        await resetServerModules({
            SILLYTAVERN_REQUIREHTTPS: 'true',
            SILLYTAVERN_WHITELIST: JSON.stringify(['127.0.0.1', LISTED_PROXY]),
            SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES: JSON.stringify(['127.0.0.1', LISTED_PROXY]),
        });
        ({ default: middleware } = await import('../../../src/middleware/requireHttps.js'));
        app = await startApp(middleware);
    }, MODULE_RELOAD_TIMEOUT_MS);

    afterAll(async () => {
        await closeApps();
    });

    test.each([
        ['localhost', 'localhost'],
        ['a name that starts with 127.', '127.app.example'],
    ])('answers 403 to plain HTTP from a remote client whose Host header is %s', async (_name, hostname) => {
        const result = await callMiddleware(middleware, fromAddress(REMOTE, hostname));

        expect(result.passed).toBe(false);
        expect(result.status).toBe(403);
    });

    test('answers 403 to X-Forwarded-Proto from a client that is not a listed proxy', async () => {
        const result = await callMiddleware(middleware, fromAddress(REMOTE, 'app.example', { 'x-forwarded-proto': 'https' }));

        expect(result.status).toBe(403);
    });

    test('lets through X-Forwarded-Proto from a listed proxy on another machine', async () => {
        const result = await callMiddleware(middleware, fromAddress(LISTED_PROXY, 'app.example', { 'x-forwarded-proto': 'https', 'x-forwarded-for': CLIENT }));

        expect(result.passed).toBe(true);
    });

    test.each([
        ['a remote host name', 'app.example'],
        ['a bracketed IPv6 loopback literal', '[::1]'],
        ['a bracketed IPv6 loopback literal with a port', '[::1]:8080'],
    ])('lets through plain HTTP from this machine with %s in the Host header', async (_name, host) => {
        const response = await sendRequest(app.port, { Host: host });

        expect(response.status).toBe(200);
    });

    test('answers 403 to plain HTTP that a proxy on this machine forwards, whatever the Host header says', async () => {
        const response = await sendRequest(app.port, { Host: 'localhost', 'X-Forwarded-For': CLIENT });

        expect(response.status).toBe(403);
    });

    test('lets through a forwarded request when the first X-Forwarded-Proto value is https', async () => {
        const response = await sendRequest(app.port, { Host: 'app.example', 'X-Forwarded-For': CLIENT, 'X-Forwarded-Proto': 'https, http' });

        expect(response.status).toBe(200);
    });

    test('answers 403 to a forwarded request that a proxy on this machine marks as HTTP', async () => {
        const response = await sendRequest(app.port, { Host: 'app.example', 'X-Forwarded-For': CLIENT, 'X-Forwarded-Proto': 'http' });

        expect(response.status).toBe(403);
    });
});

describe('requireHttps with a config from before SillyTavern 1.20', () => {
    let tempDirectory;

    beforeAll(() => {
        tempDirectory = createTempDirectory('sillybunny-old-proxy-config-');
    });

    afterAll(() => {
        removeTempDirectory(tempDirectory);
    });

    test('lets through X-Forwarded-Proto from a proxy that the old config lists only in its whitelist', async () => {
        const configPath = path.join(tempDirectory, 'config.yaml');
        fs.writeFileSync(configPath, `requireHttps: true\nwhitelist:\n  - ::1\n  - 127.0.0.1\n  - ${LISTED_PROXY}\n  - 10.9.0.0/16\n`);
        await resetServerModules({}, configPath);
        const { addMissingConfigValues } = await import('../../../src/config-init.js');
        jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            addMissingConfigValues(configPath);
        } finally {
            jest.restoreAllMocks();
        }
        await resetServerModules({}, configPath);
        const { default: middleware } = await import('../../../src/middleware/requireHttps.js');

        const result = await callMiddleware(middleware, fromAddress(LISTED_PROXY, 'app.example', { 'x-forwarded-proto': 'https', 'x-forwarded-for': CLIENT }));

        expect(result.passed).toBe(true);
    }, MODULE_RELOAD_TIMEOUT_MS);
});
