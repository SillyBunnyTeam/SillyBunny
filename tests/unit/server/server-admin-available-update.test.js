import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import storage from 'node-persist';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { dropAmbientGitVariables, isolatedGitEnv } from '../../support/util/isolated-git-env.js';

// The route runs against a real checkout whose remote is a second folder. The mocked module keeps one path for the whole file.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-available-update-')));
const upstream = path.join(root, 'upstream');
const checkout = path.join(root, 'checkout');

const actualServerDirectory = await import('../../../src/server-directory.js');
await jest.unstable_mockModule('../../../src/server-directory.js', () => ({ ...actualServerDirectory, serverDirectory: checkout }));
// Docker wins over a Git checkout, and the machine that runs the tests can be a container.
let installType = 'git';
const actualInstallType = await import('../../../src/install-type.js');
await jest.unstable_mockModule('../../../src/install-type.js', () => ({ ...actualInstallType, getInstallType: () => installType }));
let pkgVersion = '2.0.0';
const actualUtil = await import('../../../src/util.js');
await jest.unstable_mockModule('../../../src/util.js', () => ({ ...actualUtil, getVersion: async () => ({ pkgVersion }) }));

const { resetUpdateCheckForTests } = await import('../../../src/sillybunny-update-check.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8' }).trim();
function commit(folder, message, version) {
    if (version) fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ version }));
    git(folder, 'add', '.');
    git(folder, 'commit', '--quiet', '--allow-empty', '-m', message);
}

describe('POST /api/server-admin/available-update', () => {
    let server;
    let baseUrl;
    let updater;
    let restoreEnvironment;

    beforeAll(async () => {
        restoreEnvironment = dropAmbientGitVariables();
        fs.writeFileSync(path.join(root, 'config.yaml'), '{}\n');
        actualUtil.setConfigFilePath(path.join(root, 'config.yaml'));
        await storage.init({ dir: path.join(root, '_storage'), ttl: false });
        updater = await import('../../../src/server-admin-updater.js');
        const router = express.Router();
        updater.registerServerAdminUpdaterRoutes(router, { scheduleRestart: jest.fn() });
        const app = express();
        app.use((request, _response, next) => {
            request.user = { profile: { handle: request.headers['x-handle'], admin: request.headers['x-admin'] === 'true' } };
            next();
        });
        app.use(router);
        server = await new Promise((resolve) => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
        restoreEnvironment();
    });

    beforeEach(async () => {
        await storage.clear();
        installType = 'git';
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'], now: new Date('2026-10-04T12:00:00') });
        for (const folder of [upstream, checkout]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
        pkgVersion = '2.0.0';
        fs.mkdirSync(upstream);
        git(upstream, 'init', '--quiet', '--initial-branch=staging');
        commit(upstream, 'first', '2.0.0');
        git(root, 'clone', '--quiet', upstream, checkout);
        updater.resetGitRunGateForTests();
        resetUpdateCheckForTests();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        delete process.env.SILLYBUNNY_ANDROID_APP;
        delete process.env.SILLYBUNNY_ANDROID_APP_VERSION_CODE;
        delete process.env.SILLYBUNNY_ANDROID_STATUS_DIR;
    });

    async function ask({ admin = true, handle = 'one' } = {}) {
        const response = await fetch(`${baseUrl}/available-update`, { method: 'POST', headers: { 'x-admin': String(admin), 'x-handle': handle } });
        const text = await response.text();
        return response.ok ? JSON.parse(text).update : response.status;
    }

    const nextDay = () => jest.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);

    test('names the version and the number of changes, and changes nothing in the checkout', async () => {
        expect(await ask()).toBeNull();
        commit(upstream, 'second');
        commit(upstream, 'third', '2.1.0');
        // A launcher writes this file, and the update puts it back by itself.
        fs.writeFileSync(path.join(checkout, 'package.json'), '{"version":"2.0.0","written":"by a launcher"}');
        nextDay();
        const before = [git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'status', '--porcelain')];

        expect(await ask()).toEqual({ commit: git(upstream, 'rev-parse', 'HEAD'), changes: 2, version: '2.1.0' });
        expect([git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'status', '--porcelain')]).toEqual(before);
    });

    test('asks GitHub once a day for all administrators and tabs, and tells each administrator of an update once', async () => {
        expect(await ask()).toBeNull();
        commit(upstream, 'second', '2.1.0');
        expect(await ask()).toBeNull();
        expect(await ask({ handle: 'two' })).toBeNull();

        nextDay();
        expect(await ask()).toMatchObject({ version: '2.1.0' });
        fs.rmSync(upstream, { recursive: true, force: true });
        expect(await ask()).toBeNull();
        expect(await ask({ handle: 'two' })).toMatchObject({ version: '2.1.0' });
        expect(await ask({ handle: 'two' })).toBeNull();
    });

    test('keeps the day and who was told over a restart of the server', async () => {
        commit(upstream, 'second', '2.1.0');
        expect(await ask()).toMatchObject({ version: '2.1.0' });
        await storage.init({ dir: path.join(root, '_storage'), ttl: false });
        expect(await ask()).toBeNull();
        nextDay();
        expect(await ask()).toBeNull();
    });

    test('names an update only when it can be installed, and then on the same day', async () => {
        commit(upstream, 'second', '2.1.0');
        const edited = path.join(checkout, 'config-of-mine.txt');
        fs.writeFileSync(edited, 'mine');
        expect(await ask()).toBeNull();
        fs.rmSync(edited);
        expect(await ask()).toMatchObject({ version: '2.1.0' });
    });

    test('names an update over local changes that the server stashes by itself', async () => {
        commit(upstream, 'second', '2.1.0');
        fs.writeFileSync(path.join(checkout, 'mine.txt'), 'mine');
        process.env.SILLYTAVERN_AUTOSTASHBEFOREPULL = 'true';
        try {
            expect(await ask()).toMatchObject({ version: '2.1.0' });
        } finally {
            delete process.env.SILLYTAVERN_AUTOSTASHBEFOREPULL;
        }
    });

    test('names no update that needs a newer Android app, and leaves the notice of the app alone', async () => {
        const statusFolder = path.join(root, 'android-status');
        Object.assign(process.env, { SILLYBUNNY_ANDROID_APP: '1', SILLYBUNNY_ANDROID_APP_VERSION_CODE: '5', SILLYBUNNY_ANDROID_STATUS_DIR: statusFolder });
        fs.mkdirSync(path.join(upstream, 'android'));
        fs.writeFileSync(path.join(upstream, 'android', 'min-app-version'), '6\n');
        commit(upstream, 'second', '2.1.0');
        expect(await ask()).toBeNull();
        expect(fs.existsSync(statusFolder)).toBe(false);

        process.env.SILLYBUNNY_ANDROID_APP_VERSION_CODE = '6';
        expect(await ask()).toMatchObject({ version: '2.1.0' });
    });

    test.each(['docker', 'unsupported'])('never runs Git for a copy that was installed as %s', async (type) => {
        commit(upstream, 'second', '2.1.0');
        installType = type;
        expect(await ask()).toBeNull();
        expect(git(checkout, 'rev-parse', 'origin/staging')).toBe(git(checkout, 'rev-parse', 'HEAD'));
    });

    test('names no version when it is the installed one', async () => {
        commit(upstream, 'second');
        expect(await ask()).toMatchObject({ changes: 1, version: '' });
    });

    test.each([
        ['a branch with commits of its own', () => commit(checkout, 'local')],
        ['a branch that follows no remote', () => git(checkout, 'branch', '--unset-upstream')],
        ['a copy without a repository', () => fs.rmSync(path.join(checkout, '.git'), { recursive: true, force: true })],
    ])('finds none for %s', async (_name, change) => {
        commit(upstream, 'second', '2.1.0');
        change();
        expect(await ask()).toBeNull();
    });

    test('answers with an error and no details when the remote cannot be reached, and tries again within the day', async () => {
        const away = `${upstream}-away`;
        fs.renameSync(upstream, away);
        expect(await ask()).toBe(502);
        fs.renameSync(away, upstream);
        commit(upstream, 'second', '2.1.0');
        // Every open page of an administrator asks, so a failure holds back the next attempt for a while.
        expect(await ask()).toBeNull();
        jest.setSystemTime(Date.now() + 60 * 60 * 1000);
        expect(await ask()).toMatchObject({ version: '2.1.0' });
    });

    test('is for administrators, and gives way to another git task', async () => {
        expect(await ask({ admin: false })).toBe(403);
        let finish;
        const running = updater.runExclusiveGitTask(() => new Promise((resolve) => { finish = resolve; }), () => null);
        expect(await ask()).toBe(409);
        finish();
        await running;
        expect(await ask()).toBeNull();
    });
});
