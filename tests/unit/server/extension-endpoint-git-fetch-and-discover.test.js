/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import '../../../src/fetch-patch.js';
import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
const defaultDataRoot = path.join(repoRoot, 'data');

const environment = {
    SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true',
    SILLYTAVERN_PERFORMANCE_MEMORYCACHECAPACITY: '100mb',
    SILLYTAVERN_GIT_BACKEND: 'auto',
    SILLYTAVERN_EXTENSIONS_ENABLED: 'true',
};
const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
Object.assign(process.env, environment);
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = defaultDataRoot;

const mockGit = {
    checkIsRepo: jest.fn(async () => true),
    revparse: jest.fn(async () => 'abcdef1234567890abcdef1234567890abcdef12'),
    branch: jest.fn(async () => ({ current: 'main', tracking: 'origin/main', all: ['main'] })),
    fetch: jest.fn(async () => {}),
    getRemotes: jest.fn(async () => [{ name: 'origin', refs: { fetch: 'https://example.test/ext.git' } }]),
    raw: jest.fn(async () => '0\t0\n'),
    status: jest.fn(async () => ({ isClean: () => true, files: [] })),
    pull: jest.fn(async () => {}),
    stash: jest.fn(async () => {}),
};

const simpleGitFactory = () => ({
    CheckRepoActions: { IS_REPO_ROOT: 'root' },
    simpleGit: jest.fn(() => mockGit),
});
if (typeof jest.unstable_mockModule === 'function') {
    jest.unstable_mockModule('simple-git', simpleGitFactory);
} else {
    const bunTestSpecifier = 'bun:test';
    const { mock } = await import(bunTestSpecifier);
    mock.module('simple-git', simpleGitFactory);
}
const {
    clearExtensionManifestCache,
    router: extensionsRouter,
} = await import('../../../src/endpoints/extensions.js');

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.chdir(originalWorkingDirectory);
});

function resetMockGit() {
    mockGit.checkIsRepo.mockReset().mockResolvedValue(true);
    mockGit.revparse.mockReset().mockResolvedValue('abcdef1234567890abcdef1234567890abcdef12');
    mockGit.branch.mockReset().mockResolvedValue({ current: 'main', tracking: 'origin/main', all: ['main'] });
    mockGit.fetch.mockReset().mockResolvedValue(undefined);
    mockGit.getRemotes.mockReset().mockResolvedValue([{ name: 'origin', refs: { fetch: 'https://example.test/ext.git' } }]);
    mockGit.raw.mockReset().mockResolvedValue('0\t0\n');
    mockGit.status.mockReset().mockResolvedValue({ isClean: () => true, files: [] });
    mockGit.pull.mockReset().mockResolvedValue(undefined);
    mockGit.stash.mockReset().mockResolvedValue(undefined);
}

describe('hot APIs media & extension optimizations', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    let tempRoot;
    let directories;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'perf-test-user', admin: true },
                directories,
            };
            next();
        });
        app.use('/api/extensions', extensionsRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        resetMockGit();
        clearExtensionManifestCache();

        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-media-'));
        directories = {
            root: tempRoot,
            avatars: path.join(tempRoot, 'User Avatars'),
            backgrounds: path.join(tempRoot, 'backgrounds'),
            characters: path.join(tempRoot, 'characters'),
            extensions: path.join(tempRoot, 'extensions'),
            worlds: path.join(tempRoot, 'worlds'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            thumbnailsBg: path.join(tempRoot, 'thumbnails', 'bg'),
            thumbnailsBgMobile: path.join(tempRoot, 'thumbnails', 'bg', 'mobile'),
            thumbnailsPersona: path.join(tempRoot, 'thumbnails', 'persona'),
            thumbnailsPersonaMobile: path.join(tempRoot, 'thumbnails', 'persona', 'mobile'),
        };
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        removeTempDir(tempRoot);
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    describe('extensions.js', () => {
        test('GET /discover defaults to { type, name } without manifest, and ?manifests=1 returns inline manifests', async () => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const validDir = path.join(directories.extensions, 'AlphaExt');
            const brokenDir = path.join(directories.extensions, 'BrokenManifestExt');
            const missingDir = path.join(directories.extensions, 'EmptyHusk');
            fs.mkdirSync(validDir);
            fs.mkdirSync(brokenDir);
            fs.mkdirSync(missingDir);
            fs.writeFileSync(path.join(validDir, 'manifest.json'), JSON.stringify({ display_name: 'Alpha', version: '1.0.0' }));
            fs.writeFileSync(path.join(brokenDir, 'manifest.json'), '{not-valid-json');
            // Regular file directly inside extensions dir must be ignored by withFileTypes check.
            fs.writeFileSync(path.join(directories.extensions, 'README.txt'), 'ignore me');

            const defaultRes = await fetch(`${baseUrl}/api/extensions/discover`);
            expect(defaultRes.status).toBe(200);
            const defaultList = await defaultRes.json();
            const defaultAlpha = defaultList.find(item => item.name === 'third-party/AlphaExt');
            expect(defaultAlpha).toEqual({ type: 'local', name: 'third-party/AlphaExt' });
            expect('manifest' in defaultAlpha).toBe(false);
            expect(defaultList.some(item => item.name === 'third-party/EmptyHusk')).toBe(false);

            const inlineRes = await fetch(`${baseUrl}/api/extensions/discover?manifests=1`);
            expect(inlineRes.status).toBe(200);
            const inlineList = await inlineRes.json();
            const inlineAlpha = inlineList.find(item => item.name === 'third-party/AlphaExt');
            expect(inlineAlpha).toEqual({
                type: 'local',
                name: 'third-party/AlphaExt',
                manifest: { display_name: 'Alpha', version: '1.0.0' },
            });
            // Corrupt manifest is skipped cleanly rather than 500-ing discovery.
            expect(inlineList.some(item => item.name === 'third-party/BrokenManifestExt')).toBe(false);
            expect(inlineList.some(item => item.name === 'third-party/EmptyHusk')).toBe(false);

            // Editing manifest.json invalidates the cached inline manifest.
            const manifestPath = path.join(validDir, 'manifest.json');
            fs.writeFileSync(manifestPath, JSON.stringify({ display_name: 'Alpha v2', version: '2.0.0' }));
            const updatedRes = await fetch(`${baseUrl}/api/extensions/discover?manifests=1`);
            const updatedList = await updatedRes.json();
            expect(updatedList.find(item => item.name === 'third-party/AlphaExt')?.manifest).toEqual({
                display_name: 'Alpha v2',
                version: '2.0.0',
            });
        });

        test('POST /version calls git.fetch("origin") only once', async () => {
            const extDir = path.join(directories.extensions, 'TrackedExt');
            fs.mkdirSync(extDir);

            const response = await fetch(`${baseUrl}/api/extensions/version`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'TrackedExt', global: false }),
            });

            expect(response.status).toBe(200);
            const payload = await response.json();
            expect(payload).toEqual({
                currentBranchName: 'main',
                currentCommitHash: 'abcdef1234567890abcdef1234567890abcdef12',
                isUpToDate: true,
                remoteUrl: 'https://example.test/ext.git',
            });
            expect(mockGit.fetch).toHaveBeenCalledTimes(1);
            expect(mockGit.fetch).toHaveBeenCalledWith('origin');
        });

        test('POST /update calls git.fetch("origin") only once when up to date and when pulling', async () => {
            const extDir = path.join(directories.extensions, 'UpdateExt');
            fs.mkdirSync(extDir);

            const upToDateRes = await fetch(`${baseUrl}/api/extensions/update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'UpdateExt', global: false }),
            });
            expect(upToDateRes.status).toBe(200);
            expect(await upToDateRes.json()).toMatchObject({
                shortCommitHash: 'abcdef1',
                isUpToDate: true,
                remoteUrl: 'https://example.test/ext.git',
            });
            expect(mockGit.fetch).toHaveBeenCalledTimes(1);
            expect(mockGit.pull).not.toHaveBeenCalled();

            resetMockGit();
            mockGit.raw.mockResolvedValue('0\t2\n');
            const behindRes = await fetch(`${baseUrl}/api/extensions/update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'UpdateExt', global: false }),
            });
            expect(behindRes.status).toBe(200);
            expect(await behindRes.json()).toMatchObject({
                shortCommitHash: 'abcdef1',
                isUpToDate: false,
                remoteUrl: 'https://example.test/ext.git',
            });
            expect(mockGit.fetch).toHaveBeenCalledTimes(1);
            expect(mockGit.pull).toHaveBeenCalledTimes(1);
            expect(mockGit.pull).toHaveBeenCalledWith('origin', 'main');
        });
    });
});
