/* global globalThis */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
let compileIpPatterns;
let getForwardedIps;
let getTrustedProxies;
let isIpInPatterns;
let getWhitelistMiddleware;

const tempDirs = [];

function makeTempDir(prefix = 'sb-perf-pr5-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

beforeAll(async () => {
    ({ getForwardedIps, getTrustedProxies } = await import('../../../src/express-common.js'));
    ({ compileIpPatterns, isIpInPatterns } = await import('../../../src/ip-patterns.js'));
    ({ default: getWhitelistMiddleware } = await import('../../../src/middleware/whitelist.js'));
});

afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('Precompiled CIDR whitelist, getForwardedIps fast-path, and Handlebars-free 403', () => {
    test('precompiles CIDR entries once per whitelist snapshot and re-compiles on array or push mutation', () => {
        const patterns = ['127.0.0.1', '192.168.0.0/16', '10.0.0.0/8'];
        const initialCompiled = compileIpPatterns(patterns);

        expect(isIpInPatterns('127.0.0.1', patterns)).toBe(true);
        expect(isIpInPatterns('::ffff:127.0.0.1', patterns)).toBe(true);
        expect(isIpInPatterns('::1', patterns)).toBe(false);

        for (let i = 0; i < 100; i++) {
            expect(isIpInPatterns('127.0.0.1', patterns)).toBe(true);
            expect(isIpInPatterns('192.168.1.50', patterns)).toBe(true);
            expect(isIpInPatterns('203.0.113.9', patterns)).toBe(false);
        }
        expect(compileIpPatterns(patterns)).toBe(initialCompiled);

        patterns.push('203.0.113.9');
        expect(isIpInPatterns('203.0.113.9', patterns)).toBe(true);
        expect(compileIpPatterns(patterns)).not.toBe(initialCompiled);

        const freshCompiled = compileIpPatterns(['::1']);
        expect(freshCompiled.allowsIpv6Loopback).toBe(true);
        expect(freshCompiled.allowsIpv4Loopback).toBe(false);
    });

    test('keeps getTrustedProxies cached by value when the trusted-proxy env var returns a fresh array per lookup', () => {
        const previousEnv = process.env.SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES;
        try {
            process.env.SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES = JSON.stringify(['127.0.0.1', '::1', '192.168.0.0/16']);
            const first = getTrustedProxies();
            const second = getTrustedProxies();
            expect(second).toBe(first);
            expect(first).toEqual(['127.0.0.1', '::1', '192.168.0.0/16']);

            process.env.SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES = JSON.stringify(['127.0.0.1', '10.0.0.0/8']);
            const updated = getTrustedProxies();
            expect(updated).not.toBe(first);
            expect(updated).toEqual(['127.0.0.1', '10.0.0.0/8']);
            expect(getTrustedProxies()).toBe(updated);
        } finally {
            if (previousEnv === undefined) {
                delete process.env.SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES;
            } else {
                process.env.SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES = previousEnv;
            }
            getTrustedProxies();
        }
    });

    test('short-circuits getForwardedIps with zero config lookups when no forwarded headers exist', () => {
        const readConfig = jest.fn((_key, defaultValue) => defaultValue);
        const ips = getForwardedIps(
            { headers: { host: '127.0.0.1:4444', 'user-agent': 'Mozilla/5.0' } },
            ['127.0.0.1'],
            { readConfig },
        );
        expect(ips).toEqual([]);
        expect(readConfig).not.toHaveBeenCalled();

        const withHeader = getForwardedIps(
            { headers: { 'x-real-ip': '198.51.100.8' } },
            ['127.0.0.1'],
            { readConfig },
        );
        expect(withHeader).toEqual(['198.51.100.8']);
        expect(readConfig).toHaveBeenCalledTimes(1);
    });

    test('renders escaped 403 whitelist page without importing handlebars', async () => {
        const whitelistSource = fs.readFileSync(path.join(repoRoot, 'src', 'middleware', 'whitelist.js'), 'utf8');
        expect(whitelistSource).not.toMatch(/from\s+['"]handlebars['"]/);

        const dataRoot = makeTempDir('sb-wl-403-');
        fs.mkdirSync(path.join(dataRoot, '_errors'), { recursive: true });
        fs.writeFileSync(path.join(dataRoot, '_errors', 'forbidden-by-whitelist.html'), '<p>Blocked: {{ipDetails}}</p>');
        const previousDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = dataRoot;

        try {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const middleware = await getWhitelistMiddleware();
            let status = 200;
            let body = '';
            middleware(
                {
                    socket: { remoteAddress: '203.0.113.99' },
                    headers: { 'user-agent': 'test' },
                    path: '/test',
                },
                {
                    status(code) {
                        status = code;
                        return this;
                    },
                    send(payload) {
                        body = payload;
                        return this;
                    },
                },
                () => {},
            );
            expect(status).toBe(403);
            expect(body).toBe('<p>Blocked: 203.0.113.99</p>');
        } finally {
            globalThis.DATA_ROOT = previousDataRoot;
        }
    });
});
