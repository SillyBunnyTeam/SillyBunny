import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { dropAmbientGitVariables, isolatedGitEnv } from '../../support/util/isolated-git-env.js';

// The route runs against a real checkout whose remote is a second folder. The mocked module keeps one path for the whole file.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-available-update-')));
const upstream = path.join(root, 'upstream');
const checkout = path.join(root, 'checkout');

const actualServerDirectory = await import('../../../src/server-directory.js');
await jest.unstable_mockModule('../../../src/server-directory.js', () => ({ ...actualServerDirectory, serverDirectory: checkout }));
let pkgVersion = '2.0.0';
const actualUtil = await import('../../../src/util.js');
await jest.unstable_mockModule('../../../src/util.js', () => ({ ...actualUtil, getVersion: async () => ({ pkgVersion }) }));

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
        updater = await import('../../../src/server-admin-updater.js');
        const router = express.Router();
        updater.registerServerAdminUpdaterRoutes(router, { scheduleRestart: jest.fn() });
        const app = express();
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'one', admin: request.headers['x-admin'] === 'true' } };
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

    beforeEach(() => {
        for (const folder of [upstream, checkout]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
        pkgVersion = '2.0.0';
        fs.mkdirSync(upstream);
        git(upstream, 'init', '--quiet', '--initial-branch=staging');
        commit(upstream, 'first', '2.0.0');
        git(root, 'clone', '--quiet', upstream, checkout);
        updater.resetGitRunGateForTests();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    async function ask({ admin = true } = {}) {
        const response = await fetch(`${baseUrl}/available-update`, { method: 'POST', headers: { 'x-admin': String(admin) } });
        const text = await response.text();
        return response.ok ? JSON.parse(text).update : response.status;
    }

    test('names the version and the number of changes, and changes nothing in the checkout', async () => {
        expect(await ask()).toBeNull();
        commit(upstream, 'second');
        commit(upstream, 'third', '2.1.0');
        fs.writeFileSync(path.join(checkout, 'package.json'), 'edited by the user');
        const before = [git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'status', '--porcelain')];

        expect(await ask()).toEqual({ commit: git(upstream, 'rev-parse', 'HEAD'), changes: 2, version: '2.1.0' });
        expect([git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'status', '--porcelain')]).toEqual(before);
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

    test('answers with an error and no details when the remote cannot be reached', async () => {
        fs.rmSync(upstream, { recursive: true, force: true });
        expect(await ask()).toBe(502);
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
