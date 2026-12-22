/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import cookieSession from 'cookie-session';
import express from 'express';

import {
    PASSED_BODY,
    callMiddleware,
    closeApps,
    closeSeededAccounts,
    createTempDirectory,
    removeTempDirectory,
    resetServerModules,
    seedAccounts,
    startApp,
    writeErrorPage,
} from '../../support/util/middleware-harness.js';
import { MODULE_RELOAD_TIMEOUT_MS } from '../../support/util/module-reload-timeout.js';

jest.setTimeout(MODULE_RELOAD_TIMEOUT_MS);

const src = relative => fileURLToPath(new URL(`../../../src/${relative}`, import.meta.url));
const defaultConfigPath = fileURLToPath(new URL('../../../default/config.yaml', import.meta.url));

function basicHeader(username, password) {
    return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function parseSetCookiePairs(setCookies) {
    const map = new Map();
    for (const raw of setCookies) {
        const [pair] = raw.split(';');
        const idx = pair.indexOf('=');
        if (idx > 0) {
            map.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
        }
    }
    return map;
}

function formatCookieHeader(cookieMap) {
    return [...cookieMap.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function lastLoggedCodeFromMock(logSpy) {
    const line = logSpy.mock.calls
        .map(([message]) => String(message ?? '').replace(/\u001b\[[0-9;]*m/g, ''))
        .filter(message => message.includes('code is: '))
        .at(-1);
    return line ? line.match(/code is: (\d{6})/)?.[1] ?? null : null;
}

/**
 * Boots the real `src/server-main.js` Express app with CSRF enabled and controllable auth/SSL flags.
 * @param {object} [options] Options
 * @param {boolean} [options.ssl] Whether SSL mode is enabled
 * @param {Record<string, string>} [options.env] Environment overrides
 * @param {boolean} [options.withUser] Initial authenticated user state
 */
async function bootHardenedServerMain({ ssl = false, env = {}, withUser = true } = {}) {
    await resetServerModules(env);
    const tempRoot = createTempDirectory('sillybunny-auth-hardening-server-');
    const previousDataRoot = globalThis.DATA_ROOT;
    const previousCliArgs = globalThis.COMMAND_LINE_ARGS;

    globalThis.DATA_ROOT = tempRoot;
    globalThis.COMMAND_LINE_ARGS = {
        configPath: defaultConfigPath,
        dataRoot: tempRoot,
        port: 0,
        listen: false,
        listenAddressIPv6: '[::]',
        listenAddressIPv4: '127.0.0.1',
        enableIPv4: true,
        enableIPv6: false,
        dnsPreferIPv6: false,
        heartbeatInterval: 0,
        browserLaunchEnabled: false,
        browserLaunchHostname: 'auto',
        browserLaunchPort: -1,
        browserLaunchAvoidLocalhost: false,
        enableCorsProxy: false,
        disableCsrf: false,
        ssl,
        certPath: '',
        keyPath: '',
        keyPassphrase: '',
        whitelistMode: false,
        basicAuthMode: false,
        enableKeepAlive: false,
        requestProxyEnabled: false,
        requestProxyUrl: '',
        requestProxyBypass: [],
        getIPv4ListenUrl: () => new URL(`${ssl ? 'https' : 'http'}://127.0.0.1:0/`),
        getIPv6ListenUrl: () => new URL(`${ssl ? 'https' : 'http'}://[::1]:0/`),
        getBrowserLaunchHostname: async () => '127.0.0.1',
        getBrowserLaunchUrl: () => new URL(`${ssl ? 'https' : 'http'}://127.0.0.1:0/`),
    };

    const realUsers = await import('../../../src/users.js');
    let currentUser = withUser ? { profile: { handle: 'alice', admin: true }, directories: { root: tempRoot } } : null;
    let capturedApp = null;
    const startupDone = Promise.withResolvers();
    const noopMiddleware = (_req, _res, next) => next();

    await jest.unstable_mockModule(src('server-log-buffer.js'), () => ({
        getServerLogSnapshot: jest.fn(() => ({ entries: [] })),
    }));
    await jest.unstable_mockModule(src('middleware/webpack-serve.js'), () => ({
        default: () => {
            const middleware = (_req, _res, next) => next();
            middleware.runWebpackCompiler = jest.fn(async () => {});
            return middleware;
        },
    }));
    await jest.unstable_mockModule(src('server-startup.js'), () => ({
        setupPrivateEndpoints: jest.fn(),
        ServerStartup: class ServerStartup {
            constructor(app) {
                capturedApp = app;
            }
            async start() {
                return { v4Failed: false, v6Failed: true };
            }
        },
    }));
    await jest.unstable_mockModule(src('users.js'), () => ({
        ...realUsers,
        initUserStorage: jest.fn(async () => {}),
        getCookieSecret: jest.fn(() => 'test-cookie-secret'),
        getCookieSessionName: jest.fn(() => 'test-session'),
        ensurePublicDirectoriesExist: jest.fn(async () => {}),
        getUserDirectoriesList: jest.fn(async () => []),
        getAllUserHandles: jest.fn(async () => []),
        migrateSystemPrompts: jest.fn(async () => {}),
        migrateUserData: jest.fn(async () => {}),
        requireLoginMiddleware: noopMiddleware,
        requireAdminMiddleware: noopMiddleware,
        setUserDataMiddleware: (req, _res, next) => {
            if (currentUser) {
                req.user = currentUser;
            }
            next();
        },
        shouldRedirectToLogin: jest.fn(() => false),
        cleanUploads: jest.fn(),
        getSessionCookieAge: jest.fn(() => 60_000),
        getSessionCookieExpires: jest.fn(() => new Date(Date.now() + 60_000)),
        verifySecuritySettings: jest.fn(),
        loginPageMiddleware: noopMiddleware,
        migratePublicOverrides: jest.fn(async () => {}),
    }));
    await jest.unstable_mockModule(src('endpoints/users-public.js'), () => ({ router: noopMiddleware }));
    await jest.unstable_mockModule(src('endpoints/content-manager.js'), () => ({
        checkForNewContent: jest.fn(async () => {}),
        PRESET_CONTENT_TYPES: [],
    }));
    await jest.unstable_mockModule(src('endpoints/settings.js'), () => ({ init: jest.fn(async () => {}) }));
    await jest.unstable_mockModule(src('endpoints/stats.js'), () => ({
        init: jest.fn(async () => {}),
        onExit: jest.fn(async () => {}),
    }));
    await jest.unstable_mockModule(src('endpoints/groups.js'), () => ({
        migrateGroupChatsMetadataFormat: jest.fn(async () => {}),
    }));
    await jest.unstable_mockModule(src('endpoints/secrets.js'), () => ({ migrateFlatSecrets: jest.fn() }));
    await jest.unstable_mockModule(src('endpoints/characters.js'), () => ({ characterIndex: { close: jest.fn() } }));
    await jest.unstable_mockModule(src('conversation-index.js'), () => ({ conversationIndex: { close: jest.fn() } }));
    await jest.unstable_mockModule(src('plugin-loader.js'), () => ({
        getLoadedServerPlugins: jest.fn(() => []),
        loadPlugins: jest.fn(async () => async () => {}),
    }));
    await jest.unstable_mockModule(src('middleware/accessLogWriter.js'), () => ({
        default: () => noopMiddleware,
        getAccessLogPath: jest.fn(() => path.join(tempRoot, 'access.log')),
        migrateAccessLog: jest.fn(),
    }));
    await jest.unstable_mockModule(src('server-listen.js'), () => ({ closeListeningServers: jest.fn(async () => {}) }));
    await jest.unstable_mockModule(src('request-proxy.js'), () => ({ default: jest.fn() }));
    await jest.unstable_mockModule(src('private-request-filter.js'), () => ({ default: jest.fn() }));

    const { serverEvents, EVENT_NAMES } = await import('../../../src/server-events.js');
    serverEvents.once(EVENT_NAMES.SERVER_STARTED, () => startupDone.resolve());

    const originalProcessOn = process.on.bind(process);
    const processOnSpy = jest.spyOn(process, 'on').mockImplementation((event, listener) => {
        if (['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK', 'uncaughtException', 'unhandledRejection'].includes(event)) {
            return process;
        }
        return originalProcessOn(event, listener);
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation((...args) => {
        startupDone.reject(new Error(`server-main startup error: ${args.map(String).join(' ')}`));
    });

    try {
        await import('../../../src/server-main.js');
        await startupDone.promise;
    } finally {
        processOnSpy.mockRestore();
        logSpy.mockImplementation(() => {});
        warnSpy.mockImplementation(() => {});
        infoSpy.mockImplementation(() => {});
        errorSpy.mockImplementation(() => {});
    }

    const server = await new Promise((resolve, reject) => {
        const listener = http.createServer(capturedApp).listen(0, '127.0.0.1', () => resolve(listener));
        listener.once('error', reject);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    return {
        app: capturedApp,
        baseUrl,
        setUser(nextUser) {
            currentUser = nextUser;
        },
        async cleanup() {
            server.closeAllConnections?.();
            await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
            globalThis.DATA_ROOT = previousDataRoot;
            globalThis.COMMAND_LINE_ARGS = previousCliArgs;
            removeTempDirectory(tempRoot);
        },
    };
}

describe('server auth and security hardening', () => {
    beforeEach(() => {
        for (const method of ['debug', 'error', 'info', 'log', 'warn']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
    });

    afterEach(async () => {
        await closeApps();
        jest.restoreAllMocks();
    });

    describe('cookie-secret.txt permissions and getSessionCookieExpires', () => {
        test('writes cookie-secret.txt with mode 0600 and tightens existing permissions on POSIX', async () => {
            await resetServerModules();
            const { getCookieSecret, getSessionCookieExpires } = await import('../../../src/users.js');
            const tempRoot = createTempDirectory('sillybunny-cookie-secret-');
            try {
                const secret = getCookieSecret(tempRoot);
                expect(typeof secret).toBe('string');
                expect(secret.length).toBeGreaterThan(20);

                const secretPath = path.join(tempRoot, 'cookie-secret.txt');
                expect(fs.existsSync(secretPath)).toBe(true);
                expect(getCookieSecret(tempRoot)).toBe(secret);

                const expectedMode = process.platform === 'win32' ? null : 0o600;
                const actualMode = process.platform === 'win32' ? null : (fs.statSync(secretPath).mode & 0o777);
                expect(actualMode).toBe(expectedMode);

                const usersSource = fs.readFileSync(src('users.js'), 'utf8');
                expect(usersSource).toContain('{ encoding: \'utf8\', mode: 0o600 }');

                expect(getSessionCookieExpires(0)).toBeUndefined();
                const shortExpiry = getSessionCookieExpires(120);
                expect(shortExpiry).toBeInstanceOf(Date);
                expect(shortExpiry.getTime()).toBeGreaterThan(Date.now() + 60_000);
                const longExpiry = getSessionCookieExpires(-1);
                expect(longExpiry).toBeInstanceOf(Date);
                expect(longExpiry.getTime()).toBeGreaterThan(Date.now() + 300 * 24 * 60 * 60 * 1000);
            } finally {
                removeTempDirectory(tempRoot);
            }
        });
    });

    describe('basicAuthMiddleware stale/disabled session cookies and concurrent rate-limit TOCTOU', () => {
        let dataRoot;
        let accountsRoot;

        beforeEach(() => {
            dataRoot = createTempDirectory('sillybunny-basic-hardening-');
            accountsRoot = createTempDirectory('sillybunny-basic-hardening-accounts-');
            writeErrorPage(dataRoot, 'unauthorized.html', 'unauthorized');
            globalThis.DATA_ROOT = dataRoot;
        });

        afterEach(async () => {
            await closeSeededAccounts();
            removeTempDirectory(dataRoot);
            removeTempDirectory(accountsRoot);
        });

        test('rejects deleted, disabled, and password-rotated session cookies and clears request.session.handle', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_BASICAUTHUSER_USERNAME: 'admin',
                SILLYTAVERN_BASICAUTHUSER_PASSWORD: 'secret',
            });
            await seedAccounts(accountsRoot);
            const { default: basicAuthMiddleware } = await import('../../../src/middleware/basicAuth.js');
            const { setUserDataMiddleware } = await import('../../../src/users.js');

            const deletedSession = { handle: 'removed-account', version: 'v1' };
            const deletedResult = await callMiddleware(basicAuthMiddleware, {
                socket: { remoteAddress: '127.0.0.1' },
                headers: {},
                session: deletedSession,
                method: 'GET',
                originalUrl: '/',
            });
            expect(deletedResult.status).toBe(401);
            expect(deletedSession.handle).toBeNull();

            const disabledSession = { handle: 'bob' };
            const disabledResult = await callMiddleware(basicAuthMiddleware, {
                socket: { remoteAddress: '127.0.0.1' },
                headers: {},
                session: disabledSession,
                method: 'GET',
                originalUrl: '/',
            });
            expect(disabledResult.status).toBe(401);
            expect(disabledSession.handle).toBeNull();

            const rotatedSession = { handle: 'alice', version: 'stale-version' };
            const rotatedResult = await callMiddleware(basicAuthMiddleware, {
                socket: { remoteAddress: '127.0.0.1' },
                headers: {},
                session: rotatedSession,
                method: 'GET',
                originalUrl: '/',
            });
            expect(rotatedResult.status).toBe(401);
            expect(rotatedSession.handle).toBeNull();

            const storage = (await import('node-persist')).default;
            const users = await import('../../../src/users.js');
            const activeUser = await storage.getItem(users.toKey('alice'));
            const activeSession = { handle: 'alice', version: users.getAccountVersion(activeUser) };
            const activeResult = await callMiddleware(basicAuthMiddleware, {
                socket: { remoteAddress: '127.0.0.1' },
                headers: {},
                session: activeSession,
                method: 'GET',
                originalUrl: '/',
            });
            expect(activeResult.passed).toBe(true);

            const staleForUserData = { handle: 'bob' };
            const userDataResult = await callMiddleware(setUserDataMiddleware, {
                session: staleForUserData,
                method: 'GET',
                path: '/login',
            });
            expect(userDataResult.passed).toBe(true);
            expect(staleForUserData.handle).toBeNull();
        });

        test('prevents concurrent Basic Auth burst TOCTOU while allowing parallel valid requests', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_PERUSERBASICAUTH: 'true',
                SILLYTAVERN_RATELIMITING_BASICAUTHMAXATTEMPTS: '3',
            });
            await seedAccounts(accountsRoot);
            const { default: basicAuthMiddleware } = await import('../../../src/middleware/basicAuth.js');
            const app = await startApp(basicAuthMiddleware);

            const validBurst = await Promise.all(
                Array.from({ length: 12 }, () => fetch(app.url, {
                    headers: { Authorization: basicHeader('alice', 'alice-pass') },
                }).then(r => r.status)),
            );
            expect(validBurst).toEqual(Array(12).fill(200));

            const wrongPromises = Array.from({ length: 10 }, (_, idx) => fetch(app.url, {
                headers: { Authorization: basicHeader('alice', `wrong-${idx}`) },
            }).then(r => r.status));
            const burstStatuses = await Promise.all(wrongPromises);
            expect(burstStatuses.filter(s => s === 401)).toHaveLength(3);
            expect(burstStatuses.filter(s => s === 429)).toHaveLength(7);

            const rightAfterLockout = await fetch(app.url, {
                headers: { Authorization: basicHeader('alice', 'alice-pass') },
            });
            expect(rightAfterLockout.status).toBe(429);
        });

        test('rate-limits GET /login Basic Auth auto-login even when listen is false', async () => {
            const previousCliArgs = globalThis.COMMAND_LINE_ARGS;
            globalThis.COMMAND_LINE_ARGS = { listen: false, basicAuthMode: true };
            try {
                await resetServerModules({
                    SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                    SILLYTAVERN_PERUSERBASICAUTH: 'true',
                    SILLYTAVERN_RATELIMITING_BASICAUTHMAXATTEMPTS: '2',
                });
                await seedAccounts(accountsRoot);
                const { loginPageMiddleware } = await import('../../../src/users.js');

                const app = express();
                app.use(cookieSession({ name: 'test-login', secret: 'test-secret' }));
                app.get('/login', loginPageMiddleware);
                const listener = await new Promise(resolve => {
                    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
                });
                const url = `http://127.0.0.1:${listener.address().port}/login`;

                try {
                    const plain = await fetch(url, { redirect: 'manual' });
                    expect(plain.status).toBe(200);

                    const fail1 = await fetch(url, { headers: { Authorization: basicHeader('alice', 'wrong-1') }, redirect: 'manual' });
                    const fail2 = await fetch(url, { headers: { Authorization: basicHeader('alice', 'wrong-2') }, redirect: 'manual' });
                    expect(fail1.status).toBe(200);
                    expect(fail2.status).toBe(200);

                    const locked = await fetch(url, { headers: { Authorization: basicHeader('alice', 'alice-pass') }, redirect: 'manual' });
                    expect(locked.status).toBe(429);
                    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
                } finally {
                    listener.closeAllConnections?.();
                    await new Promise((resolve, reject) => listener.close(err => err ? reject(err) : resolve()));
                }
            } finally {
                globalThis.COMMAND_LINE_ARGS = previousCliArgs;
            }
        });
    });

    describe('sessionAuth Bearer token revocation, live re-check, bounded map, and timingSafeEqual', () => {
        let dataRoot;

        beforeEach(() => {
            dataRoot = createTempDirectory('sillybunny-bearer-hardening-');
            writeErrorPage(dataRoot, 'unauthorized.html', 'unauthorized');
            globalThis.DATA_ROOT = dataRoot;
        });

        afterEach(async () => {
            await closeSeededAccounts();
            removeTempDirectory(dataRoot);
        });

        test('revokes per-user Bearer tokens on password change, recovery, disable, delete, and out-of-band mutations', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_PERUSERBASICAUTH: 'true',
                SILLYTAVERN_SESSIONAUTH_ENABLED: 'true',
                SILLYTAVERN_RATELIMITING_BASICAUTHMAXATTEMPTS: '0',
                SILLYTAVERN_RATELIMITING_ACCOUNTSLOGINMAXATTEMPTS: '0',
                SILLYTAVERN_RATELIMITING_ACCOUNTSRECOVERMAXATTEMPTS: '0',
            });
            await seedAccounts(dataRoot);

            const { default: storage } = await import('node-persist');
            const users = await import('../../../src/users.js');
            const sessionAuth = await import('../../../src/middleware/sessionAuth.js');
            const { default: basicAuthMiddleware } = await import('../../../src/middleware/basicAuth.js');
            const { router: publicRouter } = await import('../../../src/endpoints/users-public.js');
            const { router: privateRouter } = await import('../../../src/endpoints/users-private.js');
            const { router: adminRouter } = await import('../../../src/endpoints/users-admin.js');

            const salt = users.getPasswordSalt();
            await storage.setItem(users.toKey('erin'), {
                handle: 'erin',
                name: 'Erin',
                created: Date.now(),
                password: users.getPasswordHash('erin-pass', salt),
                salt,
                admin: false,
                enabled: true,
            });
            const aliceRecord = await storage.getItem(users.toKey('alice'));
            await storage.setItem(users.toKey('alice'), { ...aliceRecord, admin: true, name: 'Alice' });

            const authApp = express();
            authApp.use(express.json());
            await sessionAuth.registerSessionAuthRoutes(authApp, { whitelistMode: false });
            authApp.use('/protected', basicAuthMiddleware, (_req, res) => res.status(200).send(PASSED_BODY));
            authApp.use('/api/users', publicRouter);
            authApp.use('/api/users', (req, _res, next) => {
                req.session = { handle: 'alice' };
                req.user = { profile: { handle: 'alice', admin: true }, directories: users.getUserDirectories('alice') };
                next();
            }, privateRouter, adminRouter);

            const server = await new Promise(resolve => {
                const srv = authApp.listen(0, '127.0.0.1', () => resolve(srv));
            });
            const base = `http://127.0.0.1:${server.address().port}`;

            const loginBearer = async (username, password) => {
                const res = await fetch(`${base}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password }),
                });
                expect(res.status).toBe(200);
                return (await res.json()).token;
            };
            const hitProtected = token => fetch(`${base}/protected`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.status);

            try {
                const erinToken1 = await loginBearer('erin', 'erin-pass');
                const aliceToken = await loginBearer('alice', 'alice-pass');
                expect(await hitProtected(erinToken1)).toBe(200);
                expect(await hitProtected(aliceToken)).toBe(200);

                const changeRes = await fetch(`${base}/api/users/change-password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'erin', newPassword: 'erin-pass-2' }),
                });
                expect(changeRes.status).toBe(204);
                expect(await sessionAuth.validateActiveSession(erinToken1)).toBeNull();
                expect(await hitProtected(erinToken1)).toBe(401);
                expect(await hitProtected(aliceToken)).toBe(200);

                const erinToken2 = await loginBearer('erin', 'erin-pass-2');
                expect(await hitProtected(erinToken2)).toBe(200);
                const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
                logSpy.mockClear();
                expect((await fetch(`${base}/api/users/recover-step1`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'erin' }),
                })).status).toBe(204);
                const recoveryCode = lastLoggedCodeFromMock(logSpy);
                expect(recoveryCode).toMatch(/^\d{6}$/);
                expect((await fetch(`${base}/api/users/recover-step2`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'erin', code: recoveryCode, newPassword: 'erin-pass-3' }),
                })).status).toBe(204);
                expect(await hitProtected(erinToken2)).toBe(401);

                const erinToken3 = await loginBearer('erin', 'erin-pass-3');
                expect(await hitProtected(erinToken3)).toBe(200);
                expect((await fetch(`${base}/api/users/disable`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'erin' }),
                })).status).toBe(204);
                expect(await hitProtected(erinToken3)).toBe(401);

                expect((await fetch(`${base}/api/users/enable`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'erin' }),
                })).status).toBe(204);
                const erinToken4 = await loginBearer('erin', 'erin-pass-3');
                expect(await hitProtected(erinToken4)).toBe(200);
                const currentErin = await storage.getItem(users.toKey('erin'));
                const newSalt = users.getPasswordSalt();
                await storage.setItem(users.toKey('erin'), {
                    ...currentErin,
                    salt: newSalt,
                    password: users.getPasswordHash('out-of-band-pass', newSalt),
                });
                expect(await hitProtected(erinToken4)).toBe(401);

                const erinToken5 = await loginBearer('erin', 'out-of-band-pass');
                expect(await hitProtected(erinToken5)).toBe(200);
                expect((await fetch(`${base}/api/users/delete`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'erin' }),
                })).status).toBe(204);
                expect(await hitProtected(erinToken5)).toBe(401);

                const timingSpy = jest.spyOn(crypto, 'timingSafeEqual');
                expect(await sessionAuth.validateCredentials('alice', 'alice-pass')).toBe(true);
                expect(timingSpy).toHaveBeenCalled();
            } finally {
                server.closeAllConnections?.();
                await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
            }
        });

        test('bounds active Bearer sessions map and prunes expired tokens before evicting live ones', async () => {
            await resetServerModules();
            const sessionAuth = await import('../../../src/middleware/sessionAuth.js');

            const tokens = [];
            for (let i = 0; i < 1005; i++) {
                tokens.push(sessionAuth.createSession(`user-${i}`));
            }
            for (let i = 0; i < 5; i++) {
                expect(await sessionAuth.validateActiveSession(tokens[i])).toBeNull();
            }
            expect(await sessionAuth.validateActiveSession(tokens[5])).not.toBeNull();
            expect(await sessionAuth.validateActiveSession(tokens[1004])).not.toBeNull();

            for (const token of tokens) {
                sessionAuth.destroySession(token);
            }
            const baseNow = Date.UTC(2026, 5, 1, 0, 0, 0);
            const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
            const expiredToken = sessionAuth.createSession('old-user');
            nowSpy.mockReturnValue(baseNow + 500 * 60 * 1000);
            const freshTokens = [];
            for (let i = 0; i < 1000; i++) {
                freshTokens.push(sessionAuth.createSession(`fresh-${i}`));
            }
            expect(await sessionAuth.validateActiveSession(expiredToken)).toBeNull();
            expect(await sessionAuth.validateActiveSession(freshTokens[0])).not.toBeNull();
            expect(await sessionAuth.validateActiveSession(freshTokens[999])).not.toBeNull();
        });
    });

    describe('discreet login parity, concurrent recover/reset bursts, SSO trustedProxies, reserved handles, reset-step2 guards, and getAllEnabledUsers', () => {
        let dataRoot;
        let originalCwd;

        beforeEach(() => {
            originalCwd = process.cwd();
            dataRoot = createTempDirectory('sillybunny-users-hardening-');
            globalThis.DATA_ROOT = dataRoot;
            process.chdir(dataRoot);
        });

        afterEach(async () => {
            process.chdir(originalCwd);
            await closeSeededAccounts();
            const { conversationIndex } = await import('../../../src/conversation-index.js');
            conversationIndex.close();
            removeTempDirectory(dataRoot);
        });

        test('enforces discreet-login response parity and dummy scrypt work on /login, /recover-step1, and /recover-step2', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_ENABLEDISCREETLOGIN: 'true',
                SILLYTAVERN_RATELIMITING_ACCOUNTSLOGINMAXATTEMPTS: '0',
                SILLYTAVERN_RATELIMITING_ACCOUNTSRECOVERMAXATTEMPTS: '0',
            });
            await seedAccounts(dataRoot);
            const { router: publicRouter } = await import('../../../src/endpoints/users-public.js');
            const app = await startApp(
                express.json(),
                cookieSession({ name: 'discreet-test', secret: 'secret' }),
                publicRouter,
            );

            const scryptSpy = jest.spyOn(crypto, 'scryptSync');

            const loginUnknown = await fetch(`${app.url}login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'nonexistent-user', password: 'pw' }),
            });
            const loginDisabled = await fetch(`${app.url}login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'bob', password: 'bob-pass' }),
            });
            const loginWrong = await fetch(`${app.url}login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'alice', password: 'wrong' }),
            });

            expect(loginUnknown.status).toBe(403);
            expect(loginDisabled.status).toBe(403);
            expect(loginWrong.status).toBe(403);
            expect(await loginUnknown.json()).toEqual({ error: 'Incorrect credentials' });
            expect(await loginDisabled.json()).toEqual({ error: 'Incorrect credentials' });
            expect(await loginWrong.json()).toEqual({ error: 'Incorrect credentials' });
            expect(scryptSpy).toHaveBeenCalledTimes(3);

            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            logSpy.mockClear();
            const rec1Unknown = await fetch(`${app.url}recover-step1`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'nonexistent-user' }),
            });
            const rec1Disabled = await fetch(`${app.url}recover-step1`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'bob' }),
            });
            expect(rec1Unknown.status).toBe(204);
            expect(rec1Disabled.status).toBe(204);
            expect(lastLoggedCodeFromMock(logSpy)).toBeNull();

            const rec2Unknown = await fetch(`${app.url}recover-step2`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'nonexistent-user', code: '123456' }),
            });
            const rec2Disabled = await fetch(`${app.url}recover-step2`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'bob', code: '123456' }),
            });
            const rec2Wrong = await fetch(`${app.url}recover-step2`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ handle: 'alice', code: '123456' }),
            });
            expect(rec2Unknown.status).toBe(403);
            expect(rec2Disabled.status).toBe(403);
            expect(rec2Wrong.status).toBe(403);
            expect(await rec2Unknown.json()).toEqual({ error: 'Incorrect code' });
            expect(await rec2Disabled.json()).toEqual({ error: 'Incorrect code' });
            expect(await rec2Wrong.json()).toEqual({ error: 'Incorrect code' });
        });

        test('blocks concurrent bursts on /recover-step2 and /reset-step2 at the configured limit', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_RATELIMITING_ACCOUNTSRECOVERMAXATTEMPTS: '3',
                SILLYTAVERN_RATELIMITING_ACCOUNTSRESETMAXATTEMPTS: '3',
            });
            await seedAccounts(dataRoot);
            const users = await import('../../../src/users.js');
            const { router: publicRouter } = await import('../../../src/endpoints/users-public.js');
            const { router: privateRouter } = await import('../../../src/endpoints/users-private.js');

            const app = await startApp(
                express.json(),
                cookieSession({ name: 'burst-test', secret: 'secret' }),
                (req, _res, next) => {
                    req.user = { profile: { handle: 'carol', name: 'Carol', password: '', admin: false }, directories: users.getUserDirectories('carol') };
                    next();
                },
                publicRouter,
                privateRouter,
            );

            const recoverBurst = await Promise.all(
                Array.from({ length: 10 }, (_, idx) => fetch(`${app.url}recover-step2`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: 'alice', code: String(100000 + idx) }),
                }).then(r => r.status)),
            );
            expect(recoverBurst.filter(s => s === 403)).toHaveLength(3);
            expect(recoverBurst.filter(s => s === 429)).toHaveLength(7);

            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            expect((await fetch(`${app.url}reset-step1`, { method: 'POST' })).status).toBe(204);
            const resetCode = lastLoggedCodeFromMock(logSpy);
            const wrongCode = resetCode === '000000' ? '000001' : '000000';
            const resetBurst = await Promise.all(
                Array.from({ length: 10 }, () => fetch(`${app.url}reset-step2`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ code: wrongCode }),
                }).then(r => r.status)),
            );
            expect(resetBurst.filter(s => s === 400)).toHaveLength(3);
            expect(resetBurst.filter(s => s === 429)).toHaveLength(7);
        });

        test('honors explicit sso.trustedProxies: ["*"] while default trustedProxies rejects remote IPs', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_SSO_AUTHELIAAUTH: 'true',
                SILLYTAVERN_SSO_TRUSTEDPROXIES: JSON.stringify(['*']),
            });
            await seedAccounts(dataRoot);
            const usersWildcard = await import('../../../src/users.js');
            const wildcardReq = {
                session: {},
                query: {},
                socket: { remoteAddress: '203.0.113.50' },
                get: header => header.toLowerCase() === 'remote-user' ? 'alice' : undefined,
            };
            expect(await usersWildcard.tryAutoLogin(wildcardReq, false)).toBe(true);
            expect(wildcardReq.session.handle).toBe('alice');

            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_SSO_AUTHELIAAUTH: 'true',
            });
            await seedAccounts(dataRoot);
            const usersDefault = await import('../../../src/users.js');
            const remoteReq = {
                session: {},
                query: {},
                socket: { remoteAddress: '203.0.113.50' },
                get: header => header.toLowerCase() === 'remote-user' ? 'alice' : undefined,
            };
            expect(await usersDefault.tryAutoLogin(remoteReq, false)).toBe(false);
            expect(remoteReq.session.handle).toBeUndefined();
        });

        test('rejects Windows reserved device handles in POST /api/users/create before writing to storage', async () => {
            await resetServerModules({ SILLYTAVERN_ENABLEUSERACCOUNTS: 'true' });
            await seedAccounts(dataRoot);
            const { default: storage } = await import('node-persist');
            const users = await import('../../../src/users.js');
            const { router: adminRouter } = await import('../../../src/endpoints/users-admin.js');

            const app = await startApp(
                express.json(),
                (req, _res, next) => {
                    req.user = { profile: { handle: 'alice', admin: true }, directories: users.getUserDirectories('alice') };
                    next();
                },
                adminRouter,
            );

            for (const reserved of ['CON', 'prn', 'AUX', 'nul', 'COM1', 'lpt9']) {
                const res = await fetch(`${app.url}create`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: reserved, name: 'Reserved Name' }),
                });
                expect(res.status).toBe(400);
                expect(await res.json()).toEqual({ error: 'Invalid handle' });
                expect(await storage.getItem(users.toKey(reserved.toLowerCase()))).toBeUndefined();
            }
        });

        test('guards POST /api/users/reset-step2 with isUserRootInsideDataRoot and purges conversationIndex', async () => {
            await resetServerModules({
                SILLYTAVERN_ENABLEUSERACCOUNTS: 'true',
                SILLYTAVERN_RATELIMITING_ACCOUNTSRESETMAXATTEMPTS: '0',
            });
            await seedAccounts(dataRoot);
            const users = await import('../../../src/users.js');
            const { router: privateRouter } = await import('../../../src/endpoints/users-private.js');
            const { conversationIndex } = await import('../../../src/conversation-index.js');
            const { createConversation, listConversations } = await import('../../../src/conversation-store.js');

            let activeUser;
            const app = await startApp(
                express.json(),
                (req, _res, next) => {
                    req.user = activeUser;
                    next();
                },
                privateRouter,
            );

            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            const sentinelPath = path.join(dataRoot, 'keep-sentinel.txt');
            fs.writeFileSync(sentinelPath, 'keep');
            activeUser = { profile: { handle: '.', name: 'Root', password: '', admin: false }, directories: users.getUserDirectories('.') };
            expect((await fetch(`${app.url}reset-step1`, { method: 'POST' })).status).toBe(204);
            const dotCode = lastLoggedCodeFromMock(logSpy);
            const dotRes = await fetch(`${app.url}reset-step2`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: dotCode }),
            });
            expect(dotRes.status).toBe(400);
            expect(await dotRes.json()).toEqual({ error: 'Invalid handle' });
            expect(fs.readFileSync(sentinelPath, 'utf8')).toBe('keep');

            const seedConversation = (handle, text) => {
                const targetUser = { profile: { handle }, directories: users.getUserDirectories(handle) };
                const { conversation } = createConversation(targetUser, {
                    kind: 'direct',
                    personaId: 'user-default.png',
                    characters: ['Nova.png'],
                    chats: [{
                        id: 'main',
                        records: [
                            { chat_metadata: {}, user_name: 'unused', character_name: 'unused' },
                            { id: 'm1', name: 'Nova', is_user: false, is_system: false, role: 'character', send_date: '2026-01-01T00:00:00.000Z', created_at: 1, mes: text, extra: {} },
                        ],
                    }],
                });
                listConversations(targetUser);
                const chatPath = path.join(targetUser.directories.conversations, conversation.id, 'chats', 'main.jsonl');
                return { chatPath, stat: fs.statSync(chatPath) };
            };

            const resetSeed = seedConversation('carol', 'Reset preview secret');
            const keptSeed = seedConversation('alice', 'Kept preview secret');
            expect(conversationIndex.get(resetSeed.chatPath, resetSeed.stat, '')).toMatchObject({ preview: 'Reset preview secret' });
            expect(conversationIndex.get(keptSeed.chatPath, keptSeed.stat, '')).toMatchObject({ preview: 'Kept preview secret' });

            activeUser = { profile: { handle: 'carol', name: 'Carol', password: '', admin: false }, directories: users.getUserDirectories('carol') };
            expect((await fetch(`${app.url}reset-step1`, { method: 'POST' })).status).toBe(204);
            const carolCode = lastLoggedCodeFromMock(logSpy);
            const resetRes = await fetch(`${app.url}reset-step2`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: carolCode }),
            });
            expect(resetRes.status).toBe(204);
            expect(conversationIndex.get(resetSeed.chatPath, resetSeed.stat, '')).toBeUndefined();
            expect(conversationIndex.get(keptSeed.chatPath, keptSeed.stat, '')).toMatchObject({ preview: 'Kept preview secret' });
        });

        test('getAllEnabledUsers ignores avatar:* blobs and non-user storage keys', async () => {
            await resetServerModules({ SILLYTAVERN_ENABLEUSERACCOUNTS: 'true' });
            await seedAccounts(dataRoot);
            const { default: storage } = await import('node-persist');
            const users = await import('../../../src/users.js');

            await storage.setItem(users.toAvatarKey('alice'), 'data:image/png;base64,AAAA');
            await storage.setItem('misc:null-entry', null);
            await storage.setItem('misc:fake-user', { handle: 'fake', enabled: true });

            const enabled = await users.getAllEnabledUsers();
            const handles = enabled.map(u => u.handle).sort();
            expect(handles).toContain('alice');
            expect(handles).toContain('carol');
            expect(handles).not.toContain('bob');
            expect(handles).not.toContain('fake');
            expect(enabled.every(u => typeof u === 'object' && u !== null && typeof u.handle === 'string')).toBe(true);
        });
    });

    // Keep server-main mock boot tests last because jest.unstable_mockModule persists within the file.
    describe('POST /api/cookies/clear CSRF, auth, and cookie-cap hardening', () => {
        test('rejects missing CSRF token and unauthenticated requests, and caps hostile Cookie header names', async () => {
            const booted = await bootHardenedServerMain({
                env: { SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES: JSON.stringify(['127.0.0.1']) },
                withUser: true,
            });
            try {
                const tokenRes = await fetch(`${booted.baseUrl}/csrf-token`);
                expect(tokenRes.status).toBe(200);
                const tokenSetCookies = tokenRes.headers.getSetCookie();
                expect(tokenSetCookies.length).toBeGreaterThan(0);
                for (const cookie of tokenSetCookies) {
                    expect(cookie).not.toMatch(/;\s*secure\b/i);
                }
                const { token } = await tokenRes.json();
                const cookies = parseSetCookiePairs(tokenSetCookies);

                const noCsrfRes = await fetch(`${booted.baseUrl}/api/cookies/clear`, {
                    method: 'POST',
                    headers: { Cookie: formatCookieHeader(cookies) },
                });
                expect(noCsrfRes.status).toBe(403);

                booted.setUser(null);
                const unauthRes = await fetch(`${booted.baseUrl}/api/cookies/clear`, {
                    method: 'POST',
                    headers: {
                        Cookie: formatCookieHeader(cookies),
                        'X-CSRF-Token': token,
                    },
                });
                expect(unauthRes.status).toBe(403);

                booted.setUser({ profile: { handle: 'alice', admin: true }, directories: { root: os.tmpdir() } });
                const hostilePairs = [];
                for (let index = 0; index < 150; index++) {
                    hostilePairs.push(`hostile_${index}=1`);
                }
                hostilePairs.push('bad name with spaces=1');
                const clearRes = await fetch(`${booted.baseUrl}/api/cookies/clear`, {
                    method: 'POST',
                    headers: {
                        Cookie: `${formatCookieHeader(cookies)}; ${hostilePairs.join('; ')}`,
                        'X-CSRF-Token': token,
                    },
                });
                expect(clearRes.status).toBe(200);
                const body = await clearRes.json();
                expect(body.success).toBe(true);
                expect(body.clearedCookieNames).toBeLessThanOrEqual(68);
                expect(body.clearedCookieNames).toBeGreaterThanOrEqual(4);
                expect(body.expirationAttempts).toBeLessThanOrEqual(128);
            } finally {
                await booted.cleanup();
            }
        });

        test('sets Secure on session cookies for trusted HTTPS proxies, ignores spoofed headers from untrusted IPs, and enables secure option under SSL', async () => {
            const trustedProxyBoot = await bootHardenedServerMain({
                env: { SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES: JSON.stringify(['127.0.0.1']) },
            });
            try {
                const httpsProxyRes = await fetch(`${trustedProxyBoot.baseUrl}/csrf-token`, {
                    headers: { 'X-Forwarded-Proto': 'https' },
                });
                expect(httpsProxyRes.status).toBe(200);
                const setCookies = httpsProxyRes.headers.getSetCookie();
                expect(setCookies.length).toBeGreaterThanOrEqual(2);
                for (const cookie of setCookies) {
                    expect(cookie).toMatch(/;\s*secure\b/i);
                }
            } finally {
                await trustedProxyBoot.cleanup();
            }

            const untrustedProxyBoot = await bootHardenedServerMain({
                env: { SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES: JSON.stringify(['192.0.2.10']) },
            });
            try {
                const spoofedRes = await fetch(`${untrustedProxyBoot.baseUrl}/csrf-token`, {
                    headers: { 'X-Forwarded-Proto': 'https' },
                });
                expect(spoofedRes.status).toBe(200);
                const setCookies = spoofedRes.headers.getSetCookie();
                expect(setCookies.length).toBeGreaterThanOrEqual(2);
                for (const cookie of setCookies) {
                    expect(cookie).not.toMatch(/;\s*secure\b/i);
                }
            } finally {
                await untrustedProxyBoot.cleanup();
            }

            const sslBoot = await bootHardenedServerMain({ ssl: true });
            try {
                const serverMainSource = fs.readFileSync(src('server-main.js'), 'utf8');
                expect(serverMainSource).toContain('secure: cliArgs.ssl ? true : undefined');
                expect(serverMainSource).toContain('req.sessionOptions.expires = getSessionCookieExpires(sessionTimeoutSeconds);');
            } finally {
                await sslBoot.cleanup();
            }
        });
    });
});
