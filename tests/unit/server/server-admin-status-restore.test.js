import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { dropAmbientGitVariables, isolatedGitEnv } from '../../support/util/isolated-git-env.js';

// A status poll of the update page discards edits of package.json and package-lock.json alone (the install writes
// them), and leaves every other change as it is. The test runs the real route against a real temporary repository.
// The mocked module keeps one path for the whole file, so each test rebuilds the content of this folder.
const repository = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-status-restore-repo-')));
const gitOptionsSeen = [];
let failRestore = false;
const rawCalls = [];

const actualSimpleGit = await import('simple-git');
await jest.unstable_mockModule('simple-git', () => ({
    ...actualSimpleGit,
    simpleGit: (options) => {
        gitOptionsSeen.push(options);
        const git = actualSimpleGit.simpleGit(options);
        const raw = git.raw.bind(git);
        git.raw = async (args, ...rest) => {
            rawCalls.push(args[0]);
            if (failRestore && args[0] === 'restore') {
                throw new Error('git restore is not available');
            }
            return raw(args, ...rest);
        };
        return git;
    },
}));
const actualServerDirectory = await import('../../../src/server-directory.js');
await jest.unstable_mockModule('../../../src/server-directory.js', () => ({
    ...actualServerDirectory,
    serverDirectory: repository,
}));

const git = (...args) => execFileSync('git', args, { cwd: repository, env: isolatedGitEnv(), encoding: 'utf8' });

describe('server status and the generated install files', () => {
    let configDirectory;
    let server;
    let baseUrl;
    let restoreEnvironment;

    beforeAll(async () => {
        restoreEnvironment = dropAmbientGitVariables();
        configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-status-restore-config-'));
        const configPath = path.join(configDirectory, 'config.yaml');
        fs.writeFileSync(configPath, '{}\n');
        const { setConfigFilePath } = await import('../../../src/util.js');
        setConfigFilePath(configPath);

        const { router } = await import('../../../src/endpoints/server-admin.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'admin', admin: true }, directories: {} };
            next();
        });
        app.use('/api/server-admin', router);
        server = await new Promise((resolve) => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(configDirectory, { recursive: true, force: true });
        fs.rmSync(repository, { recursive: true, force: true });
        restoreEnvironment();
    });

    beforeEach(() => {
        for (const entry of fs.readdirSync(repository)) {
            fs.rmSync(path.join(repository, entry), { recursive: true, force: true });
        }
        git('init', '--quiet', '--initial-branch=main');
        // The route restores files with the machine's git configuration, where Git for Windows sets core.autocrlf=true and
        // would give the restored files CRLF line ends.
        git('config', 'core.autocrlf', 'false');
        fs.writeFileSync(path.join(repository, 'package.json'), '{"name":"fixture"}\n');
        fs.writeFileSync(path.join(repository, 'package-lock.json'), '{"lockfileVersion":3}\n');
        fs.writeFileSync(path.join(repository, 'other.txt'), 'original\n');
        git('add', '.');
        git('commit', '--quiet', '-m', 'initial');
        gitOptionsSeen.length = 0;
        rawCalls.length = 0;
        failRestore = false;
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const readFile = name => fs.readFileSync(path.join(repository, name), 'utf8');
    async function poll() {
        const response = await fetch(`${baseUrl}/api/server-admin/status`, { method: 'POST' });
        expect(response.status).toBe(200);
        return (await response.json()).repository;
    }

    function editGeneratedFiles() {
        fs.writeFileSync(path.join(repository, 'package.json'), '{"name":"fixture","edited":true}\n');
        git('add', 'package.json');
        fs.rmSync(path.join(repository, 'package-lock.json'));
    }

    test('discards a staged edit and a deleted file of the generated install files and reports a clean repository', async () => {
        editGeneratedFiles();

        const status = await poll();

        expect(readFile('package.json')).toBe('{"name":"fixture"}\n');
        expect(readFile('package-lock.json')).toBe('{"lockfileVersion":3}\n');
        expect(git('status', '--porcelain')).toBe('');
        expect(status).toMatchObject({ isRepo: true, hasLocalChanges: false, changedFilesCount: 0 });
    });

    test('touches nothing when another file has a change too', async () => {
        editGeneratedFiles();
        fs.writeFileSync(path.join(repository, 'other.txt'), 'edited by the user\n');

        const status = await poll();

        expect(readFile('package.json')).toBe('{"name":"fixture","edited":true}\n');
        expect(fs.existsSync(path.join(repository, 'package-lock.json'))).toBe(false);
        expect(readFile('other.txt')).toBe('edited by the user\n');
        expect(status.hasLocalChanges).toBe(true);
        expect(status.changedFiles.map(file => file.path).sort()).toEqual(['other.txt', 'package-lock.json', 'package.json']);
    });

    test('touches nothing when a new file sits next to the generated install files', async () => {
        editGeneratedFiles();
        fs.writeFileSync(path.join(repository, 'untracked.txt'), 'mine\n');

        const status = await poll();

        expect(readFile('package.json')).toBe('{"name":"fixture","edited":true}\n');
        expect(readFile('untracked.txt')).toBe('mine\n');
        expect(status.hasLocalChanges).toBe(true);
    });

    test('falls back to reset and checkout when git restore fails', async () => {
        editGeneratedFiles();
        failRestore = true;

        const status = await poll();

        expect(rawCalls).toEqual(expect.arrayContaining(['restore', 'reset', 'checkout']));
        expect(readFile('package.json')).toBe('{"name":"fixture"}\n');
        expect(readFile('package-lock.json')).toBe('{"lockfileVersion":3}\n');
        expect(status.hasLocalChanges).toBe(false);
    });

    test('runs every git call with background maintenance switched off, which git itself accepts', async () => {
        await poll();

        expect(gitOptionsSeen.length).toBeGreaterThan(0);
        const options = gitOptionsSeen[0];
        expect(options.config).toEqual(expect.arrayContaining(['gc.auto=0', 'maintenance.auto=false']));
        expect(options.timeout?.block).toBeGreaterThan(0);

        // The options that the route used, handed to git, give the values that a detached maintenance process would need to differ.
        const probe = actualSimpleGit.simpleGit({ baseDir: repository, ...options });
        expect((await probe.raw(['config', '--get', 'gc.auto'])).trim()).toBe('0');
        expect((await probe.raw(['config', '--get', 'maintenance.auto'])).trim()).toBe('false');
    });
});
