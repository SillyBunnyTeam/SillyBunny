import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { PUBLIC_DIRECTORIES } from '../../../src/constants.js';
import { setConfigFilePath } from '../../../src/util.js';
import initPrivateRequestFilter from '../../../src/private-request-filter.js';
import { GitRemoteNotAllowedError } from '../../../src/git/remote-access.js';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';
import { nativeTmpDir } from '../../support/util/platform-capabilities.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

jest.setTimeout(60_000);

const homepage = 'https://example.invalid/extension.git';
const manifest = JSON.stringify({ homepage });
const name = 'GlobalExtension';
let root;
let extension;
let remote;
let server;

function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8', stdio: 'pipe' }).trim();
}

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(nativeTmpDir(), 'sb-extension-bootstrap-'));
    extension = path.join(root, name);
    remote = path.join(root, 'remote.git');
    const config = path.join(root, 'gitconfig');
    // The manifest needs an HTTP URL. Only the local file transport is available to git, even if the URL does not match.
    git(root, 'config', '--file', config, 'protocol.allow', 'never');
    git(root, 'config', '--file', config, 'protocol.file.allow', 'always');
    git(root, 'config', '--file', config, `url.${remote.split(path.sep).join('/')}.insteadOf`, homepage);
    // The app's git options let simple-git pass the isolated config to its child processes.
    jest.replaceProperty(process, 'env', isolatedGitEnv({ SILLYBUNNY_ANDROID_APP: '1', GIT_CONFIG_GLOBAL: config }));
    jest.replaceProperty(PUBLIC_DIRECTORIES, 'globalExtensions', root);
    setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
    const { router } = await import('../../../src/endpoints/extensions.js');
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'admin', admin: true } };
        next();
    });
    app.use('/api/extensions', router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
});

afterAll(async () => {
    if (server) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    jest.restoreAllMocks();
    removeTempDir(root);
});

beforeEach(() => {
    fs.mkdirSync(path.join(extension, 'src'), { recursive: true });
    fs.writeFileSync(path.join(extension, 'manifest.json'), manifest);
    fs.writeFileSync(path.join(extension, 'src', 'index.js'), 'shipped');
    git(root, 'init', '--bare', '-b', 'stable', remote);
});

afterEach(() => {
    removeTempDir(extension);
    removeTempDir(remote);
});

async function version() {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/extensions/version`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extensionName: name, global: true }),
    });
    const result = await response.json();
    expect(response.status).toBe(200);
    return result;
}

test('version checks out the remote default branch and commits the shipped files on top', async () => {
    const source = path.join(root, 'source');
    git(root, 'init', '-b', 'stable', source);
    fs.mkdirSync(path.join(source, 'src'));
    fs.writeFileSync(path.join(source, 'src', 'index.js'), 'upstream');
    git(source, 'add', '.');
    git(source, 'commit', '-m', 'upstream');
    git(source, 'checkout', '-b', 'main');
    git(source, 'commit', '--allow-empty', '-m', 'not the default branch');
    git(remote, 'fetch', source, 'stable:stable', 'main:main');

    const result = await version();

    expect(result.currentBranchName).toBe('stable');
    expect(result.currentCommitHash).toBe(git(extension, 'rev-parse', 'HEAD'));
    expect(git(extension, 'rev-parse', 'HEAD^')).toBe(git(source, 'rev-parse', 'stable'));
    expect(git(extension, 'show', 'HEAD:src/index.js')).toBe('shipped');
    expect(git(extension, 'show', 'HEAD:manifest.json')).toBe(manifest);
    expect(git(extension, 'status', '--porcelain')).toBe('');
});

async function expectRollback(error) {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        expect(await version()).toEqual({ currentBranchName: '', currentCommitHash: '', isUpToDate: true, remoteUrl: '' });
        expect(log).toHaveBeenCalledWith(expect.stringContaining('Failed to bootstrap'), error);
        expect(fs.readdirSync(extension).sort()).toEqual(['manifest.json', 'src']);
        expect(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8')).toBe(manifest);
        expect(fs.readFileSync(path.join(extension, 'src', 'index.js'), 'utf8')).toBe('shipped');
    } finally {
        log.mockRestore();
    }
}

test('version restores the snapshot when the bare remote has no branch to check out', async () => {
    await expectRollback(expect.objectContaining({ message: 'Could not determine the default remote branch.' }));
});

test('version refuses the local remote before fetching when the private request filter is enabled', async () => {
    const httpAgent = http.globalAgent;
    const httpsAgent = https.globalAgent;
    try {
        // A fetch before the check would fail with a git error instead of the refusal.
        removeTempDir(remote);
        initPrivateRequestFilter({ mode: true, privateAddressWhitelist: [] });
        await expectRollback(expect.any(GitRemoteNotAllowedError));
    } finally {
        initPrivateRequestFilter({ mode: false });
        http.globalAgent = httpAgent;
        https.globalAgent = httpsAgent;
    }
});
