import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { dropAmbientGitVariables, isolatedGitEnv } from './util/isolated-git-env.js';

// An extension route that changes the files of an extension makes the browsers of the affected users clear their
// caches. A user's own extension is served to that user only, so it bumps the value of that user alone. A global
// extension, and a move between the two scopes, is served to everybody, so it bumps the value of every user.

const testsDirectory = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-ext-cache-bump-')));
const globalDirectory = path.join(serverRoot, 'public', 'scripts', 'extensions', 'third-party');
const bundledDirectory = path.join(serverRoot, 'public', 'scripts', 'extensions', 'quick-image-gen');
const remoteDirectory = path.join(serverRoot, 'remote');
const HANDLES = ['alice', 'bob', 'root'];
const users = {
    alice: { admin: false },
    bob: { admin: false },
    root: { admin: true },
};
for (const [handle, user] of Object.entries(users)) {
    user.extensions = path.join(serverRoot, 'data', handle, 'extensions');
    fs.mkdirSync(user.extensions, { recursive: true });
}
fs.mkdirSync(globalDirectory, { recursive: true });
fs.mkdirSync(bundledDirectory, { recursive: true });
fs.mkdirSync(path.join(serverRoot, 'scripts'), { recursive: true });
fs.writeFileSync(path.join(bundledDirectory, 'manifest.json'), JSON.stringify({ display_name: 'Quick Image Gen', auto_update: true, homepage: 'https://github.com/platberlitz/sillytavern-image-gen' }));
fs.writeFileSync(path.join(serverRoot, 'scripts', 'sync-quick-image-gen.sh'), '#!/bin/bash\nexit 0\n');

// The module reads its paths relative to the working folder when it loads.
const originalWorkingDirectory = process.cwd();
process.chdir(serverRoot);

const cloneMock = jest.fn(async (_url, destination) => {
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify({ display_name: 'Installed', version: '1.0.0' }));
});
await jest.unstable_mockModule('../src/git/client.js', () => ({ createGitClient: () => ({ clone: cloneMock }) }));

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.resolve(testsDirectory, '..', 'default', 'config.yaml'));
const { getRestartCacheBootId } = await import('../src/server-boot-marker.js');
const { router } = await import('../src/endpoints/extensions.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8' });

function commitInRemote(file, content) {
    fs.writeFileSync(path.join(remoteDirectory, file), content);
    git(remoteDirectory, 'add', '.');
    git(remoteDirectory, 'commit', '--quiet', '-m', `change ${file}`);
}

describe('extension routes and the cache-clear value of the users', () => {
    let server;
    let baseUrl;
    let restoreEnvironment;

    beforeAll(async () => {
        restoreEnvironment = dropAmbientGitVariables();
        fs.mkdirSync(remoteDirectory);
        git(remoteDirectory, 'init', '--quiet', '--initial-branch=main');
        commitInRemote('manifest.json', JSON.stringify({ display_name: 'Remote', version: '1.0.0' }));
        git(remoteDirectory, 'checkout', '--quiet', '-b', 'feature');
        commitInRemote('feature.txt', 'feature');
        git(remoteDirectory, 'checkout', '--quiet', 'main');

        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            const handle = request.headers['x-test-user'];
            request.user = {
                profile: { handle, admin: users[handle].admin },
                directories: { extensions: users[handle].extensions },
            };
            next();
        });
        app.use(router);
        server = await new Promise((resolve) => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        process.chdir(originalWorkingDirectory);
        fs.rmSync(serverRoot, { recursive: true, force: true });
        restoreEnvironment();
    });

    beforeEach(() => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'debug').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const bootIds = () => Object.fromEntries(HANDLES.map(handle => [handle, getRestartCacheBootId({ mode: 'content', userHandle: handle })]));

    /** Sends a request as a user and returns the handles whose cache-clear value changed. */
    async function changedBy(handle, route, body, expectedStatus) {
        const before = bootIds();
        const response = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-user': handle },
            body: JSON.stringify(body),
        });
        expect(response.status).toBe(expectedStatus);
        const after = bootIds();
        return HANDLES.filter(name => after[name] !== before[name]);
    }

    /** A clone of the remote in the extensions folder of a scope, as an install leaves it. */
    function cloneRemote(parent, name) {
        fs.mkdirSync(parent, { recursive: true });
        git(parent, 'clone', '--quiet', remoteDirectory, name);
    }

    test('install', async () => {
        const own = await changedBy('alice', '/install', { url: 'https://example.com/org/own-ext.git' }, 200);
        const shared = await changedBy('root', '/install', { url: 'https://example.com/org/shared-ext.git', global: true }, 200);

        expect(own).toEqual(['alice']);
        expect(shared).toEqual(HANDLES);
    });

    test('update', async () => {
        cloneRemote(users.alice.extensions, 'own-update');
        cloneRemote(globalDirectory, 'shared-update');
        commitInRemote('update.txt', 'new');

        const own = await changedBy('alice', '/update', { extensionName: 'own-update' }, 200);
        const shared = await changedBy('root', '/update', { extensionName: 'shared-update', global: true }, 200);

        expect(fs.existsSync(path.join(users.alice.extensions, 'own-update', 'update.txt'))).toBe(true);
        expect(own).toEqual(['alice']);
        expect(shared).toEqual(HANDLES);
    });

    test('update of an extension that is up to date changes no value', async () => {
        cloneRemote(users.alice.extensions, 'current-ext');

        expect(await changedBy('alice', '/update', { extensionName: 'current-ext' }, 200)).toEqual([]);
    });

    test('switch', async () => {
        cloneRemote(users.alice.extensions, 'own-switch');
        cloneRemote(globalDirectory, 'shared-switch');

        const own = await changedBy('alice', '/switch', { extensionName: 'own-switch', branch: 'origin/feature' }, 204);
        const shared = await changedBy('root', '/switch', { extensionName: 'shared-switch', branch: 'origin/feature', global: true }, 204);

        expect(fs.existsSync(path.join(users.alice.extensions, 'own-switch', 'feature.txt'))).toBe(true);
        expect(own).toEqual(['alice']);
        expect(shared).toEqual(HANDLES);
    });

    test('move between the scopes changes the value of every user, because the extension changes who sees it', async () => {
        fs.mkdirSync(path.join(users.root.extensions, 'moved-ext'), { recursive: true });
        fs.writeFileSync(path.join(users.root.extensions, 'moved-ext', 'manifest.json'), '{}');

        const moved = await changedBy('root', '/move', { extensionName: 'moved-ext', source: 'local', destination: 'global' }, 204);

        expect(fs.existsSync(path.join(globalDirectory, 'moved-ext', 'manifest.json'))).toBe(true);
        expect(moved).toEqual(HANDLES);
    });

    test('sync of a bundled extension changes the value of every user', async () => {
        const synced = await changedBy('root', '/sync', { extensionName: 'quick-image-gen' }, 200);

        expect(synced).toEqual(HANDLES);
    });
});
