import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, request as playwrightRequest } from '@playwright/test';
import { bootApp } from './support/app/boot.js';
import { fetchRestartCacheClearCookies } from './support/helpers/restart-cache-clear-seed.js';
import {
    ALLOW_MAINTAINER_SERVER_VARIABLE,
    DEFAULT_USER_HANDLE,
    MAINTAINER_DEFAULT_URL,
    MAINTAINER_PORT,
    SERVER_LIST_VARIABLE,
    STORAGE_DIRECTORY,
    getWorkerAccountHandle,
    getWorkerStorageStatePath,
    isAccountIsolationEnabled,
    isFirstRunOver,
    waitUntilFirstRunIsOver,
} from './e2e-servers.js';

const LAUNCHERS = { chromium, firefox, webkit };
const PRIMED_SUBDIRECTORIES = ['InChatAgents', 'InChatAgentGroups', 'thumbnails'];
export const PRIMED_WORLD_INFO_ALERT_FLAGS = Object.freeze([
    'AlertWI_default_AssistantNahida.png',
    'AlertWI_default_AssistantReisen.png',
    'AlertWI_default_AssistantTewi.png',
    'AlertWI_default_Seraphina.png',
    'AlertWI_default_SillyBunnyGuide.png',
]);
const currentFile = fileURLToPath(import.meta.url);
const repositoryDirectory = path.resolve(path.dirname(currentFile), '..');

export function resolvePrimeBrowser(browserName = 'chromium') {
    const launcher = LAUNCHERS[browserName];
    if (!launcher) {
        throw new Error(`Unsupported prime browser "${browserName}". Expected one of: ${Object.keys(LAUNCHERS).join(', ')}.`);
    }
    return launcher;
}

function mergeCookies(primary, secondary) {
    const seen = new Set(primary.map(cookie => cookie.name));
    return [...primary, ...secondary.filter(cookie => !seen.has(cookie.name))];
}

async function loginAccount(baseURL, handle) {
    const client = await playwrightRequest.newContext({ baseURL });
    try {
        const csrfResponse = await client.get('/csrf-token');
        if (!csrfResponse.ok()) {
            throw new Error(`GET /csrf-token on ${baseURL} answered ${csrfResponse.status()}.`);
        }
        const { token } = await csrfResponse.json();
        const loginResponse = await client.post('/api/users/login', {
            headers: { 'X-CSRF-Token': token },
            data: { handle, password: '' },
        });
        if (!loginResponse.ok()) {
            throw new Error(`Could not sign in as "${handle}" on ${baseURL} (${loginResponse.status()}): ${await loginResponse.text()}`);
        }
        const authedCsrf = await client.get('/csrf-token');
        if (!authedCsrf.ok()) {
            throw new Error(`GET /csrf-token after login on ${baseURL} answered ${authedCsrf.status()}.`);
        }
        const { token: authedToken } = await authedCsrf.json();
        const { cookies } = await client.storageState();
        return { client, token: authedToken, cookies };
    } catch (error) {
        await client.dispose();
        throw error;
    }
}

/**
 * Follows the thumbnail requests of a page. The server answers them after it has written the thumbnail, so once none is
 * pending, the thumbnails that the page asked for are on disk.
 * @param {{ on: (event: string, listener: (request: { url: () => string }) => void) => unknown }} page
 * @returns {{ settled: (options?: { timeoutMs?: number, intervalMs?: number }) => Promise<void> }}
 */
export function trackThumbnailRequests(page) {
    const pending = new Set();
    page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/thumbnail') {
            pending.add(request);
        }
    });
    const end = request => pending.delete(request);
    page.on('requestfinished', end);
    page.on('requestfailed', end);
    return {
        async settled({ timeoutMs = 60_000, intervalMs = 50 } = {}) {
            const deadline = Date.now() + timeoutMs;
            while (pending.size > 0) {
                if (Date.now() >= deadline) {
                    throw new Error(`${pending.size} thumbnail requests of the prime page were still pending after ${timeoutMs / 1000} s.`);
                }
                await new Promise(resolve => setTimeout(resolve, intervalMs));
            }
        },
    };
}

/**
 * Marks bundled character World Info alerts as seen in settings.json so embedded lorebook popups do not block specs.
 * @param {string} dataRoot
 * @param {string} [handle]
 * @returns {boolean} True when settings.json was updated
 */
export function seedPrimedAccountStorageFlags(dataRoot, handle = DEFAULT_USER_HANDLE) {
    const settingsPath = path.join(dataRoot, handle, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const accountStorage = settings.accountStorage && typeof settings.accountStorage === 'object' && !Array.isArray(settings.accountStorage)
        ? settings.accountStorage
        : {};
    let changed = settings.accountStorage !== accountStorage;
    for (const flag of PRIMED_WORLD_INFO_ALERT_FLAGS) {
        if (accountStorage[flag] !== 'true') {
            accountStorage[flag] = 'true';
            changed = true;
        }
    }
    if (!changed) {
        return false;
    }
    settings.accountStorage = accountStorage;
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 4));
    return true;
}

/**
 * Copies the primed first-run settings, bundled agent definitions and avatar thumbnails from default-user into a worker account.
 * The server makes the thumbnails of an account on its first Home load, which takes seconds, and the first test of a worker
 * would pay for it. A copy is a valid cache because it is newer than the account's own copies of the characters.
 * Per-account secrets, stats and backups stay untouched so each worker keeps its own CSRF secret and clean state.
 * @param {string} dataRoot
 * @param {string} handle
 */
export function copyPrimedUserFiles(dataRoot, handle) {
    const sourceRoot = path.join(dataRoot, DEFAULT_USER_HANDLE);
    const targetRoot = path.join(dataRoot, handle);
    fs.copyFileSync(path.join(sourceRoot, 'settings.json'), path.join(targetRoot, 'settings.json'));
    for (const subdirectory of PRIMED_SUBDIRECTORIES) {
        const sourceDir = path.join(sourceRoot, subdirectory);
        if (fs.existsSync(sourceDir)) {
            fs.cpSync(sourceDir, path.join(targetRoot, subdirectory), { recursive: true, force: true });
        }
    }
}

/**
 * Boots the app once on each server to complete first-run setup using the requested browser engine, and when
 * managing isolated test servers, seeds per-worker admin accounts and writes worker storage states.
 * @param {{ url: string, dataRoot: string }[]} servers
 * @param {string} [browserName]
 * @param {{ workerCount?: number, isolateAccounts?: boolean, writeStorageState?: boolean }} [options]
 */
async function primeServerList(servers, browserName = 'chromium', options = {}) {
    const {
        workerCount = 1,
        isolateAccounts = false,
        writeStorageState = false,
    } = options;
    const targets = writeStorageState
        ? servers
        : servers.filter(({ dataRoot }) => !isFirstRunOver(dataRoot));
    if (!targets.length) {
        return;
    }

    const browser = await resolvePrimeBrowser(browserName).launch();
    try {
        await Promise.all(targets.map(async (server, serverIndex) => {
            const { url, dataRoot } = server;
            const cacheClearCookies = await fetchRestartCacheClearCookies(url);
            let adminSession = null;
            try {
                if (isolateAccounts) {
                    adminSession = await loginAccount(url, DEFAULT_USER_HANDLE);
                }

                if (!isFirstRunOver(dataRoot)) {
                    const primeCookies = mergeCookies(adminSession?.cookies ?? [], cacheClearCookies);
                    const context = await browser.newContext({
                        baseURL: url,
                        storageState: { cookies: primeCookies, origins: [] },
                    });
                    try {
                        // All servers do their first boot at the same time, which can take longer than the default 30 s.
                        context.setDefaultTimeout(180_000);
                        const page = await context.newPage();
                        const thumbnails = trackThumbnailRequests(page);
                        // The writes are real: the first run has to end in this data root, and the app saves its end after a delay.
                        await bootApp(page, { writes: 'real', timeout: 180_000 });
                        // The app saves the end of the first run after a delay. A page that closes before that save leaves
                        // the first run open, and each later boot shows the first-run prompt.
                        await waitUntilFirstRunIsOver(dataRoot);
                        // The thumbnails that Home asks for are copied to the worker accounts below, so they must be written first.
                        await thumbnails.settled();
                    } finally {
                        await context.close();
                    }
                }

                seedPrimedAccountStorageFlags(dataRoot);

                if (!writeStorageState) {
                    return;
                }

                fs.mkdirSync(path.join(dataRoot, STORAGE_DIRECTORY), { recursive: true });
                if (!isolateAccounts) {
                    const statePath = getWorkerStorageStatePath(server, 0, { isolateAccounts: false });
                    fs.writeFileSync(statePath, JSON.stringify({ cookies: cacheClearCookies, origins: [] }));
                    return;
                }

                // Create and sign in worker accounts sequentially per server so node-persist, content.log and loginLimiter do not race.
                for (let workerIndex = 0; workerIndex < workerCount; workerIndex++) {
                    if (workerIndex % servers.length !== serverIndex) {
                        continue;
                    }
                    const handle = getWorkerAccountHandle(workerIndex);
                    const createResponse = await adminSession.client.post('/api/users/create', {
                        headers: { 'X-CSRF-Token': adminSession.token },
                        data: { handle, name: `Worker ${workerIndex}`, password: '', admin: true },
                    });
                    if (!createResponse.ok() && createResponse.status() !== 409) {
                        throw new Error(`Could not create test account "${handle}" on ${url} (${createResponse.status()}): ${await createResponse.text()}`);
                    }
                    copyPrimedUserFiles(dataRoot, handle);
                    const workerSession = await loginAccount(url, handle);
                    await workerSession.client.dispose();
                    const statePath = getWorkerStorageStatePath(server, workerIndex, { isolateAccounts: true });
                    fs.writeFileSync(statePath, JSON.stringify({
                        cookies: mergeCookies(workerSession.cookies, cacheClearCookies),
                        origins: [],
                    }));
                }
            } finally {
                await adminSession?.client.dispose();
            }
        }));
    } finally {
        await browser.close();
    }
}

export default async function primeServers(config) {
    const servers = JSON.parse(process.env[SERVER_LIST_VARIABLE]);
    const browserName = config?.projects?.[0]?.use?.browserName || 'chromium';
    const workerCount = Math.max(1, Number(config?.workers) || 1);
    const isolateAccounts = isAccountIsolationEnabled(process.env, true);
    await primeServerList(servers, browserName, {
        workerCount,
        isolateAccounts,
        writeStorageState: true,
    });
}

export function parsePrimeCliArgs(argv, env = process.env) {
    let browserName = 'chromium';
    let url = env.SILLYBUNNY_TEST_BASE_URL || env.ST_BASE_URL || env.PLAYWRIGHT_BASE_URL || '';
    let dataRoot = path.join(repositoryDirectory, 'data');

    for (const arg of argv) {
        if (arg.startsWith('--browser=')) {
            browserName = arg.slice('--browser='.length);
        } else if (arg.startsWith('--url=')) {
            url = arg.slice('--url='.length);
        } else if (arg.startsWith('--data-root=')) {
            dataRoot = path.resolve(arg.slice('--data-root='.length));
        } else {
            throw new Error(`Unknown argument "${arg}".`);
        }
    }

    resolvePrimeBrowser(browserName);
    if (!url) {
        if (!env.CI && env[ALLOW_MAINTAINER_SERVER_VARIABLE] !== '1') {
            throw new Error(
                `Refusing to default to ${MAINTAINER_DEFAULT_URL} outside CI. `
                + 'Pass --url=<url>, set SILLYBUNNY_TEST_BASE_URL (or ST_BASE_URL / PLAYWRIGHT_BASE_URL), '
                + `or set ${ALLOW_MAINTAINER_SERVER_VARIABLE}=1 to target port ${MAINTAINER_PORT} explicitly.`,
            );
        }
        url = MAINTAINER_DEFAULT_URL;
    }
    return { browserName, url, dataRoot };
}

function resolveRealPath(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync.native(resolved);
    } catch {
        return resolved;
    }
}

export function isEntryPoint(entryArg, targetFile = currentFile) {
    if (!entryArg) {
        return false;
    }
    const left = resolveRealPath(entryArg);
    const right = resolveRealPath(targetFile);
    return process.platform === 'win32'
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
}

if (isEntryPoint(process.argv[1])) {
    const { browserName, url, dataRoot } = parsePrimeCliArgs(process.argv.slice(2));
    await primeServerList([{ url, dataRoot }], browserName);
}
