import { afterAll, afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import {
    ATTESTATION_BUNDLE_FILENAME,
    ATTESTATION_HOSTNAME,
    DEFAULT_ATTESTATION_REPO,
    DEFAULT_ATTESTATION_SIGNER_WORKFLOW,
    buildGhAttestationVerifyArgs,
    describeGhState,
    seedReleaseAssets,
} from '../scripts/seed-release-assets.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const seedScriptPath = path.join(repoRoot, 'scripts', 'seed-release-assets.js');
const NO_HELPER_MODULES = Object.freeze({ prebuiltLib: null, frontendAssets: null });
const FAKE_GH_VERIFY_HELP = [
    'USAGE',
    '  gh attestation verify [<file-path>] [flags]',
    'FLAGS',
    '  -b, --bundle string',
    '      --cert-oidc-issuer string',
    '      --deny-self-hosted-runners',
    '      --hostname string',
    '      --predicate-type string',
    '  -R, --repo string',
    '      --signer-workflow string',
    '      --source-digest string',
    '      --source-ref string',
    '',
].join('\n');

function sha256Hex(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function makeUstarHeader(name, size) {
    const header = Buffer.alloc(512, 0);
    Buffer.from(name, 'utf8').copy(header, 0, 0, Math.min(100, Buffer.byteLength(name, 'utf8')));
    Buffer.from('0000644\0', 'ascii').copy(header, 100);
    Buffer.from('0000000\0', 'ascii').copy(header, 108);
    Buffer.from('0000000\0', 'ascii').copy(header, 116);
    Buffer.from(`${size.toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 124);
    Buffer.from('00000000000\0', 'ascii').copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = '0'.charCodeAt(0);
    Buffer.from('ustar\0', 'ascii').copy(header, 257);
    Buffer.from('00', 'ascii').copy(header, 263);
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) {
        checksum += header[i];
    }
    Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(header, 148);
    return header;
}

function makeTarGz(entries) {
    const blocks = [];
    for (const { name, content } of entries) {
        const data = Buffer.from(content);
        blocks.push(makeUstarHeader(name, data.length));
        if (data.length > 0) {
            blocks.push(data);
            const remainder = data.length % 512;
            if (remainder !== 0) {
                blocks.push(Buffer.alloc(512 - remainder, 0));
            }
        }
    }
    blocks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(blocks));
}

function isGhVerifyHelpCall(args) {
    return args[0] === 'attestation' && args[1] === 'verify' && args[2] === '--help';
}

describe('release asset Sigstore / gh attestation fail-closed verification', () => {
    let tempDir = '';
    let emptyGitConfigPath = '';
    let server = null;

    function makeGitEnv(extraEnv = {}) {
        const env = {
            ...process.env,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: emptyGitConfigPath,
            GIT_AUTHOR_NAME: 'Test Author',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test Author',
            GIT_COMMITTER_EMAIL: 'test@example.com',
            ...extraEnv,
        };
        delete env.GIT_DIR;
        delete env.GIT_WORK_TREE;
        delete env.GIT_INDEX_FILE;
        return env;
    }

    function makeEnvWithPath(pathValue, extraEnv = {}) {
        const env = { ...makeGitEnv(extraEnv) };
        for (const key of Object.keys(env)) {
            if (key.toLowerCase() === 'path') {
                delete env[key];
            }
        }
        env.PATH = pathValue;
        return env;
    }

    function git(cwd, ...args) {
        const result = spawnSync('git', args, {
            cwd,
            env: makeGitEnv(),
            encoding: 'utf8',
            windowsHide: true,
        });
        if (result.status !== 0) {
            throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
        }
        return result.stdout.trim();
    }

    function createRepo(name, version = '2.7.0', { tagHead = true } = {}) {
        const repoDir = path.join(tempDir, name);
        fs.mkdirSync(repoDir, { recursive: true });
        git(tempDir, 'init', '--quiet', '--initial-branch=release', repoDir);
        fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'sillybunny', version }));
        git(repoDir, 'add', 'package.json');
        git(repoDir, 'commit', '--quiet', '-m', `release ${version}`);
        if (tagHead) {
            git(repoDir, 'tag', `v${version}`);
        }
        return { repoDir, headSha: git(repoDir, 'rev-parse', 'HEAD') };
    }

    async function listen(handler) {
        server = http.createServer(handler);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        return `http://127.0.0.1:${server.address().port}`;
    }

    async function closeServer() {
        if (!server) {
            return;
        }
        const active = server;
        server = null;
        active.closeAllConnections?.();
        await new Promise(resolve => active.close(resolve));
    }

    function runCommandAsync(command, args, { cwd, env, timeoutMs = 20_000 }) {
        return new Promise((resolve, reject) => {
            const child = spawn(command, args, {
                cwd,
                env,
                windowsHide: true,
            });
            let stdout = '';
            let stderr = '';
            child.stdout.setEncoding('utf8');
            child.stderr.setEncoding('utf8');
            child.stdout.on('data', chunk => { stdout += chunk; });
            child.stderr.on('data', chunk => { stderr += chunk; });
            const timer = setTimeout(() => {
                child.kill('SIGKILL');
                reject(new Error(`Child process timed out after ${timeoutMs} ms`));
            }, timeoutMs);
            child.on('error', (err) => {
                clearTimeout(timer);
                reject(err);
            });
            child.on('close', (status) => {
                clearTimeout(timer);
                resolve({ status, stdout, stderr });
            });
        });
    }

    beforeAll(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-attest-seed-'));
        emptyGitConfigPath = path.join(tempDir, 'empty.gitconfig');
        fs.writeFileSync(emptyGitConfigPath, '');
    });

    afterEach(async () => {
        await closeServer();
    });

    afterAll(() => {
        if (tempDir) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('buildGhAttestationVerifyArgs pins literal hostname, repo, signer workflow, tag ref, lowercased digest, OIDC issuer, and bundle', () => {
        expect(DEFAULT_ATTESTATION_REPO).toBe('SillyBunnyTeam/SillyBunny');
        expect(DEFAULT_ATTESTATION_SIGNER_WORKFLOW).toBe('SillyBunnyTeam/SillyBunny/.github/workflows/release.yml');
        expect(ATTESTATION_HOSTNAME).toBe('github.com');
        expect(ATTESTATION_BUNDLE_FILENAME).toBe('release-attestations.jsonl');

        const upperSha = 'A'.repeat(40);
        const args = buildGhAttestationVerifyArgs({
            filePath: '/tmp/sillybunny-prebuilt-lib.tar.gz',
            bundlePath: '/tmp/release-attestations.jsonl',
            tag: 'v2.7.0',
            sourceDigest: upperSha,
        });

        expect(args).toEqual([
            'attestation',
            'verify',
            '/tmp/sillybunny-prebuilt-lib.tar.gz',
            '--hostname',
            'github.com',
            '--repo',
            'SillyBunnyTeam/SillyBunny',
            '--signer-workflow',
            'SillyBunnyTeam/SillyBunny/.github/workflows/release.yml',
            '--deny-self-hosted-runners',
            '--predicate-type',
            'https://slsa.dev/provenance/v1',
            '--cert-oidc-issuer',
            'https://token.actions.githubusercontent.com',
            '--bundle',
            '/tmp/release-attestations.jsonl',
            '--source-ref',
            'refs/tags/v2.7.0',
            '--source-digest',
            'a'.repeat(40),
        ]);

        const withoutOptional = buildGhAttestationVerifyArgs({
            filePath: '/tmp/lib.tar.gz',
            sourceDigest: 'not-a-sha',
        });
        expect(withoutOptional).not.toContain('--bundle');
        expect(withoutOptional).not.toContain('--source-ref');
        expect(withoutOptional).not.toContain('--source-digest');
    });

    test('fails closed with zero HTTP requests when gh is missing, exits non-zero, or lacks required verify flags', async () => {
        const cases = [
            [
                'missing-gh',
                () => {
                    const err = new Error('spawnSync gh ENOENT');
                    err.code = 'ENOENT';
                    return { status: null, stdout: '', stderr: '', error: err };
                },
            ],
            [
                'old-gh-nonzero',
                () => ({ status: 1, stdout: '', stderr: 'unknown command "attestation" for "gh"\n' }),
            ],
            [
                'old-gh-missing-flags',
                () => ({ status: 0, stdout: 'FLAGS\n  -R, --repo string\n  --bundle string\n', stderr: '' }),
            ],
        ];

        for (const [label, ghResult] of cases) {
            const { repoDir } = createRepo(`unavailable-${label}`);
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                res.writeHead(200);
                res.end();
            });

            const spawnStub = (cmd, args, opts) => (cmd === 'gh' ? ghResult(args) : spawnSync(cmd, args, opts));

            const optionalStderr = [];
            const optionalRes = await seedReleaseAssets({
                repoDir,
                tag: 'v2.7.0',
                baseUrl,
                optional: true,
                helpers: NO_HELPER_MODULES,
                env: makeGitEnv(),
                spawnSyncImpl: spawnStub,
                stdout: () => {},
                stderr: msg => optionalStderr.push(msg),
            });
            expect(optionalRes).toEqual({ ok: true, seeded: [], skipped: ['attestation-unavailable'] });
            expect(optionalStderr).toEqual([]);
            expect(requestedUrls).toEqual([]);
            // The only thing the optional run may leave in dist/ is the "cannot verify" stamp.
            expect(fs.readdirSync(path.join(repoDir, 'dist'))).toEqual(['.release-assets-no-gh']);

            const strictStderr = [];
            const strictRes = await seedReleaseAssets({
                repoDir,
                tag: 'v2.7.0',
                baseUrl,
                optional: false,
                helpers: NO_HELPER_MODULES,
                env: makeGitEnv(),
                spawnSyncImpl: spawnStub,
                stdout: () => {},
                stderr: msg => strictStderr.push(msg),
            });
            expect(strictRes).toEqual({ ok: false, seeded: [], skipped: ['attestation-unavailable'] });
            expect(strictStderr[0]).toMatch(/GitHub CLI \(gh\)/);
            expect(requestedUrls).toEqual([]);
            expect(fs.readdirSync(path.join(repoDir, 'dist'))).toEqual(['.release-assets-no-gh']);

            await closeServer();
        }
    });

    test('passes downloaded tarball and release-attestations.jsonl bundle to gh attestation verify and cleans temp files', async () => {
        const { repoDir, headSha } = createRepo('bundle-verify-ok');
        const libTar = makeTarGz([
            { name: 'dist/lib/lib.js', content: 'export const ok = true;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
        ]);
        const frontendTar = makeTarGz([
            { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2 }) },
        ]);
        const bundlePayload = Buffer.from('{"mediaType":"application/vnd.dev.sigstore.bundle+json;version=0.2"}\n', 'utf8');
        const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`;

        const requestedUrls = [];
        const baseUrl = await listen((req, res) => {
            requestedUrls.push(req.url);
            const map = {
                '/v2.7.0/SHA256SUMS': sums,
                '/v2.7.0/release-attestations.jsonl': bundlePayload,
                '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                '/v2.7.0/sillybunny-frontend-assets.tar.gz': frontendTar,
            };
            const body = map[req.url];
            res.writeHead(body === undefined ? 404 : 200);
            res.end(body);
        });

        const ghCalls = [];
        const tempDirsSeen = [];
        const fakeSpawnSync = (cmd, args, opts) => {
            if (cmd !== 'gh') {
                return spawnSync(cmd, args, opts);
            }
            if (isGhVerifyHelpCall(args)) {
                return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
            }
            const filePath = args[2];
            const bundleIdx = args.indexOf('--bundle');
            const bundlePath = bundleIdx >= 0 ? args[bundleIdx + 1] : '';
            tempDirsSeen.push(path.dirname(filePath));
            ghCalls.push({
                args: [...args],
                fileBytes: fs.readFileSync(filePath),
                bundleBytes: bundlePath ? fs.readFileSync(bundlePath) : null,
            });
            return { status: 0, stdout: 'Verification succeeded!', stderr: '' };
        };

        const result = await seedReleaseAssets({
            repoDir,
            tag: 'v2.7.0',
            baseUrl,
            optional: false,
            helpers: NO_HELPER_MODULES,
            env: makeGitEnv(),
            spawnSyncImpl: fakeSpawnSync,
            stdout: () => {},
            stderr: () => {},
        });

        expect(result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
        expect(requestedUrls.filter(url => url === '/v2.7.0/release-attestations.jsonl')).toHaveLength(1);
        expect(ghCalls).toHaveLength(2);
        expect(ghCalls[0].fileBytes.equals(libTar)).toBe(true);
        expect(ghCalls[0].bundleBytes.equals(bundlePayload)).toBe(true);
        expect(ghCalls[0].args).toContain('--hostname');
        expect(ghCalls[0].args).toContain('github.com');
        expect(ghCalls[0].args).toContain('--source-ref');
        expect(ghCalls[0].args).toContain('refs/tags/v2.7.0');
        expect(ghCalls[0].args).toContain('--source-digest');
        expect(ghCalls[0].args).toContain(headSha);
        expect(ghCalls[1].fileBytes.equals(frontendTar)).toBe(true);
        expect(ghCalls[1].bundleBytes.equals(bundlePayload)).toBe(true);

        for (const dir of tempDirsSeen) {
            expect(fs.existsSync(dir)).toBe(false);
        }
        expect(fs.readFileSync(path.join(repoDir, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const ok = true;\n');
    });

    // Serves one prebuilt-lib tarball and records every gh call, so a test can read the argument list and the environment.
    async function seedWithRecordingGh(repoDir, { optional = false, env = makeGitEnv(), ...extra } = {}) {
        const libTar = makeTarGz([
            { name: 'dist/lib/lib.js', content: 'export const recorded = true;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
        ]);
        const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n`;
        const requestedUrls = [];
        const baseUrl = await listen((req, res) => {
            requestedUrls.push(req.url);
            const map = {
                '/v2.7.0/SHA256SUMS': sums,
                '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
            };
            const body = map[req.url];
            res.writeHead(body === undefined ? 404 : 200);
            res.end(body);
        });
        const ghCalls = [];
        const result = await seedReleaseAssets({
            repoDir,
            tag: 'v2.7.0',
            baseUrl,
            optional,
            helpers: NO_HELPER_MODULES,
            env,
            spawnSyncImpl: (cmd, args, opts) => {
                if (cmd !== 'gh') {
                    return spawnSync(cmd, args, opts);
                }
                ghCalls.push({ args: [...args], env: opts.env, timeout: opts.timeout });
                return isGhVerifyHelpCall(args)
                    ? { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' }
                    : { status: 0, stdout: 'Verification succeeded!', stderr: '' };
            },
            stdout: () => {},
            stderr: () => {},
            ...extra,
        });
        return { result, ghCalls, requestedUrls };
    }

    test('pins --source-digest when the local tag points at HEAD', async () => {
        const { repoDir, headSha } = createRepo('digest-head-is-tag');
        const { result, ghCalls } = await seedWithRecordingGh(repoDir);

        expect(result.seeded).toEqual(['prebuiltLib']);
        const verifyArgs = ghCalls.find(call => !isGhVerifyHelpCall(call.args)).args;
        expect(verifyArgs.slice(verifyArgs.indexOf('--source-ref'))).toEqual([
            '--source-ref',
            'refs/tags/v2.7.0',
            '--source-digest',
            headSha,
        ]);
    });

    test('pins --source-digest for an annotated tag at HEAD', async () => {
        const { repoDir, headSha } = createRepo('digest-annotated-tag', '2.7.0', { tagHead: false });
        git(repoDir, 'tag', '-a', 'v2.7.0', '-m', 'release 2.7.0');
        const { ghCalls } = await seedWithRecordingGh(repoDir);

        const verifyArgs = ghCalls.find(call => !isGhVerifyHelpCall(call.args)).args;
        expect(verifyArgs.slice(verifyArgs.indexOf('--source-digest'))).toEqual(['--source-digest', headSha]);
    });

    test('omits --source-digest but keeps every other pin when HEAD is past the tag commit', async () => {
        const { repoDir, headSha } = createRepo('digest-head-past-tag');
        fs.writeFileSync(path.join(repoDir, 'later.txt'), 'merged after the tag\n');
        git(repoDir, 'add', 'later.txt');
        git(repoDir, 'commit', '--quiet', '-m', 'actions change after the tag');
        expect(git(repoDir, 'rev-parse', 'HEAD')).not.toBe(headSha);

        const { result, ghCalls } = await seedWithRecordingGh(repoDir);

        expect(result.seeded).toEqual(['prebuiltLib']);
        const verifyArgs = ghCalls.find(call => !isGhVerifyHelpCall(call.args)).args;
        expect(verifyArgs).not.toContain('--source-digest');
        expect(verifyArgs.slice(3)).toEqual([
            '--hostname',
            'github.com',
            '--repo',
            'SillyBunnyTeam/SillyBunny',
            '--signer-workflow',
            'SillyBunnyTeam/SillyBunny/.github/workflows/release.yml',
            '--deny-self-hosted-runners',
            '--predicate-type',
            'https://slsa.dev/provenance/v1',
            '--cert-oidc-issuer',
            'https://token.actions.githubusercontent.com',
            '--source-ref',
            'refs/tags/v2.7.0',
        ]);
    });

    test('omits --source-digest when the release tag does not exist locally', async () => {
        const { repoDir } = createRepo('digest-no-local-tag', '2.7.0', { tagHead: false });
        const { result, ghCalls } = await seedWithRecordingGh(repoDir);

        expect(result.seeded).toEqual(['prebuiltLib']);
        const verifyArgs = ghCalls.find(call => !isGhVerifyHelpCall(call.args)).args;
        expect(verifyArgs).not.toContain('--source-digest');
        expect(verifyArgs.slice(verifyArgs.indexOf('--source-ref'))).toEqual(['--source-ref', 'refs/tags/v2.7.0']);
    });

    test('runs every gh spawn with telemetry, update checks and prompts off, on top of the inherited environment', async () => {
        const { repoDir } = createRepo('gh-privacy-env');
        // A hostile or user-set value must not win: the seeder runs gh on a launch path.
        const env = makeGitEnv({ SB_TEST_INHERITED: 'kept', GH_TELEMETRY: 'true', DO_NOT_TRACK: '0' });
        const { ghCalls } = await seedWithRecordingGh(repoDir, { env });

        expect(ghCalls.map(call => isGhVerifyHelpCall(call.args))).toEqual([true, false]);
        for (const call of ghCalls) {
            expect(call.env).toMatchObject({
                GH_TELEMETRY: 'false',
                DO_NOT_TRACK: '1',
                GH_NO_UPDATE_NOTIFIER: '1',
                GH_PROMPT_DISABLED: '1',
                SB_TEST_INHERITED: 'kept',
            });
        }
        expect(env.GH_TELEMETRY).toBe('true');
    });

    test('counts the gh probe against the run deadline', async () => {
        const { repoDir } = createRepo('deadline-includes-probe');
        const probeDurations = [];
        const { result, ghCalls, requestedUrls } = await seedWithRecordingGh(repoDir, {
            deadlineMs: 150,
            spawnSyncImpl: (cmd, args, opts) => {
                if (cmd !== 'gh') {
                    return spawnSync(cmd, args, opts);
                }
                probeDurations.push(opts.timeout);
                // A probe that uses up the whole budget.
                const end = Date.now() + 200;
                while (Date.now() < end) { /* busy wait */ }
                return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
            },
        });

        expect(probeDurations).toEqual([150]);
        expect(ghCalls).toEqual([]);
        expect(requestedUrls).toEqual([]);
        expect(result.ok).toBe(false);
        expect(result.skipped).toEqual(['error']);
        expect(fs.existsSync(path.join(repoDir, 'dist'))).toBe(false);
    });

    test('remembers "cannot verify" per tag and gh state, and an explicit run ignores it', async () => {
        const { repoDir } = createRepo('cannot-verify-stamp');
        let ghSpawns = 0;
        const requestedUrls = [];
        const baseUrl = await listen((req, res) => {
            requestedUrls.push(req.url);
            res.writeHead(200);
            res.end();
        });
        const oldGh = () => {
            ghSpawns += 1;
            return { status: 1, stdout: '', stderr: 'unknown command "attestation" for "gh"\n' };
        };
        const run = (options = {}) => seedReleaseAssets({
            repoDir,
            tag: 'v2.7.0',
            baseUrl,
            optional: true,
            helpers: NO_HELPER_MODULES,
            env: makeEnvWithPath(''),
            spawnSyncImpl: (cmd, args, opts) => (cmd === 'gh' ? oldGh() : spawnSync(cmd, args, opts)),
            stdout: () => {},
            stderr: () => {},
            ...options,
        });

        expect(await run()).toEqual({ ok: true, seeded: [], skipped: ['attestation-unavailable'] });
        expect(ghSpawns).toBe(1);
        expect(fs.readFileSync(path.join(repoDir, 'dist', '.release-assets-no-gh'), 'utf8')).toBe('v2.7.0\nmissing\n');

        // The same tag with the same gh state costs no gh spawn.
        expect(await run()).toEqual({ ok: true, seeded: [], skipped: ['attestation-unavailable'] });
        expect(ghSpawns).toBe(1);

        // An explicit run probes again and reports the failure.
        const explicitStderr = [];
        const explicit = await run({ optional: false, stderr: msg => explicitStderr.push(msg) });
        expect(explicit.ok).toBe(false);
        expect(ghSpawns).toBe(2);
        expect(explicitStderr[0]).toMatch(/GitHub CLI \(gh\)/);

        // Another tag is a new question.
        await run({ tag: 'v2.7.1' });
        expect(ghSpawns).toBe(3);
        expect(requestedUrls).toEqual([]);
    });

    test('retries a remembered "cannot verify" once gh appears on the PATH or changes', async () => {
        const { repoDir } = createRepo('cannot-verify-gh-changes');
        const ghDir = path.join(tempDir, 'cannot-verify-gh-changes-bin');
        fs.mkdirSync(ghDir, { recursive: true });
        const ghFile = path.join(ghDir, process.platform === 'win32' ? 'gh.exe' : 'gh');
        let ghSpawns = 0;
        const run = () => seedReleaseAssets({
            repoDir,
            tag: 'v2.7.0',
            optional: true,
            helpers: NO_HELPER_MODULES,
            env: makeEnvWithPath(ghDir),
            spawnSyncImpl: (cmd, args, opts) => {
                if (cmd !== 'gh') {
                    return spawnSync(cmd, args, opts);
                }
                ghSpawns += 1;
                return { status: 1, stdout: '', stderr: 'unknown command\n' };
            },
            stdout: () => {},
            stderr: () => {},
        });

        await run();
        expect(ghSpawns).toBe(1);
        expect(fs.readFileSync(path.join(repoDir, 'dist', '.release-assets-no-gh'), 'utf8')).toBe('v2.7.0\nmissing\n');

        fs.writeFileSync(ghFile, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        await run();
        expect(ghSpawns).toBe(2);
        const stampedAfterInstall = fs.readFileSync(path.join(repoDir, 'dist', '.release-assets-no-gh'), 'utf8');
        expect(stampedAfterInstall).toBe(`v2.7.0\n${describeGhState(makeEnvWithPath(ghDir))}\n`);
        expect(stampedAfterInstall).toContain(`${ghFile}|`);

        await run();
        expect(ghSpawns).toBe(2);

        // An upgrade replaces the file, which changes its size or mtime.
        fs.writeFileSync(ghFile, '#!/bin/sh\n# a newer gh\nexit 1\n', { mode: 0o755 });
        await run();
        expect(ghSpawns).toBe(3);
    });

    test('does not remember a gh probe that timed out or was killed', async () => {
        for (const [label, outcome] of [
            ['timeout', { status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }],
            ['signal', { status: null, signal: 'SIGTERM', stdout: '', stderr: '' }],
        ]) {
            const { repoDir } = createRepo(`cannot-verify-not-remembered-${label}`);
            const res = await seedReleaseAssets({
                repoDir,
                tag: 'v2.7.0',
                optional: true,
                helpers: NO_HELPER_MODULES,
                env: makeGitEnv(),
                spawnSyncImpl: (cmd, args, opts) => (cmd === 'gh' ? outcome : spawnSync(cmd, args, opts)),
                stdout: () => {},
                stderr: () => {},
            });
            expect(res).toEqual({ ok: true, seeded: [], skipped: ['attestation-unavailable'] });
            expect(fs.existsSync(path.join(repoDir, 'dist'))).toBe(false);
        }
    });

    test('falls back to online gh attestation verify when release-attestations.jsonl returns 404', async () => {
        const { repoDir, headSha } = createRepo('bundle-404-online');
        const libTar = makeTarGz([
            { name: 'dist/lib/lib.js', content: 'export const online = true;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
        ]);
        const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n`;

        const baseUrl = await listen((req, res) => {
            const map = {
                '/v2.7.0/SHA256SUMS': sums,
                '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
            };
            const body = map[req.url];
            res.writeHead(body === undefined ? 404 : 200);
            res.end(body);
        });

        const seenCalls = [];
        const tempDirsSeen = [];
        const fakeSpawnSync = (cmd, args, opts) => {
            if (cmd !== 'gh') {
                return spawnSync(cmd, args, opts);
            }
            if (isGhVerifyHelpCall(args)) {
                return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
            }
            const attestDir = path.dirname(args[2]);
            tempDirsSeen.push(attestDir);
            seenCalls.push({
                args: [...args],
                entries: fs.readdirSync(attestDir),
            });
            return { status: 0, stdout: 'ok', stderr: '' };
        };

        const result = await seedReleaseAssets({
            repoDir,
            tag: 'v2.7.0',
            baseUrl,
            optional: false,
            helpers: NO_HELPER_MODULES,
            env: makeGitEnv(),
            spawnSyncImpl: fakeSpawnSync,
            stdout: () => {},
            stderr: () => {},
        });

        expect(result).toEqual({ ok: true, seeded: ['prebuiltLib'], skipped: ['frontendAssets:missing-checksum'] });
        expect(seenCalls).toHaveLength(1);
        expect(seenCalls[0].args).not.toContain('--bundle');
        expect(seenCalls[0].args).toContain('--hostname');
        expect(seenCalls[0].args).toContain('github.com');
        expect(seenCalls[0].args).toContain('--repo');
        expect(seenCalls[0].args).toContain('SillyBunnyTeam/SillyBunny');
        expect(seenCalls[0].args).toContain('--source-digest');
        expect(seenCalls[0].args).toContain(headSha);
        expect(seenCalls[0].entries).toEqual(['sillybunny-prebuilt-lib.tar.gz']);
        expect(fs.existsSync(tempDirsSeen[0])).toBe(false);
        expect(fs.readFileSync(path.join(repoDir, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const online = true;\n');
    });

    test('refuses extraction without writing stamps when gh rejects a tarball in strict or optional mode', async () => {
        const libTar = makeTarGz([
            { name: 'dist/lib/lib.js', content: 'export const tampered = true;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
        ]);
        const frontendTar = makeTarGz([
            { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2 }) },
        ]);
        const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`;

        const baseUrl = await listen((req, res) => {
            const map = {
                '/v2.7.0/SHA256SUMS': sums,
                '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                '/v2.7.0/sillybunny-frontend-assets.tar.gz': frontendTar,
            };
            const body = map[req.url];
            res.writeHead(body === undefined ? 404 : 200);
            res.end(body);
        });

        const tempDirsSeen = [];
        const fakeSpawnSync = (cmd, args, opts) => {
            if (cmd !== 'gh') {
                return spawnSync(cmd, args, opts);
            }
            if (isGhVerifyHelpCall(args)) {
                return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
            }
            tempDirsSeen.push(path.dirname(args[2]));
            if (args[2].endsWith('sillybunny-prebuilt-lib.tar.gz')) {
                return { status: 1, stdout: '', stderr: 'Verification failed: signer workflow mismatch\n' };
            }
            return { status: 0, stdout: 'ok', stderr: '' };
        };

        for (const optional of [false, true]) {
            const { repoDir } = createRepo(`verify-reject-${optional ? 'optional' : 'strict'}`);
            const stderrLines = [];
            const res = await seedReleaseAssets({
                repoDir,
                tag: 'v2.7.0',
                baseUrl,
                optional,
                helpers: NO_HELPER_MODULES,
                env: makeGitEnv(),
                spawnSyncImpl: fakeSpawnSync,
                stdout: () => {},
                stderr: msg => stderrLines.push(msg),
            });

            expect(res).toEqual({
                ok: optional,
                seeded: ['frontendAssets'],
                skipped: ['prebuiltLib:attestation-failed'],
            });
            expect(stderrLines).toHaveLength(1);
            expect(stderrLines[0]).toContain('signer workflow mismatch');
            expect(fs.existsSync(path.join(repoDir, 'dist', 'lib'))).toBe(false);
            expect(fs.existsSync(path.join(repoDir, 'dist', 'frontend', 'asset-manifest.json'))).toBe(true);
            expect(fs.existsSync(path.join(repoDir, 'dist', '.release-assets-head'))).toBe(false);
            expect(fs.existsSync(path.join(repoDir, 'dist', '.release-assets-none'))).toBe(false);
        }

        for (const dir of tempDirsSeen) {
            expect(fs.existsSync(dir)).toBe(false);
        }
    });

    test('handles gh ETIMEDOUT and SIGTERM termination cleanly without extracting or leaving temp dirs', async () => {
        const libTar = makeTarGz([
            { name: 'dist/lib/lib.js', content: 'export const lib = true;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
        ]);
        const frontendTar = makeTarGz([
            { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2 }) },
        ]);
        const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`;

        const baseUrl = await listen((req, res) => {
            const map = {
                '/v2.7.0/SHA256SUMS': sums,
                '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                '/v2.7.0/sillybunny-frontend-assets.tar.gz': frontendTar,
            };
            const body = map[req.url];
            res.writeHead(body === undefined ? 404 : 200);
            res.end(body);
        });

        const timeoutDirs = [];
        const timeoutStderr = [];
        const { repoDir: timeoutRepo } = createRepo('gh-etimedout');
        const timeoutRes = await seedReleaseAssets({
            repoDir: timeoutRepo,
            tag: 'v2.7.0',
            baseUrl,
            optional: false,
            helpers: NO_HELPER_MODULES,
            env: makeGitEnv(),
            spawnSyncImpl: (cmd, args, opts) => {
                if (cmd !== 'gh') {
                    return spawnSync(cmd, args, opts);
                }
                if (isGhVerifyHelpCall(args)) {
                    return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
                }
                timeoutDirs.push(path.dirname(args[2]));
                const err = new Error('spawnSync gh ETIMEDOUT');
                err.code = 'ETIMEDOUT';
                return { status: null, stdout: '', stderr: '', error: err };
            },
            stdout: () => {},
            stderr: msg => timeoutStderr.push(msg),
        });
        expect(timeoutRes).toEqual({ ok: false, seeded: [], skipped: ['error'] });
        expect(timeoutStderr[0]).toMatch(/Timed out after \d+ ms verifying attestation for sillybunny-prebuilt-lib\.tar\.gz/);
        expect(fs.existsSync(path.join(timeoutRepo, 'dist'))).toBe(false);
        expect(fs.existsSync(timeoutDirs[0])).toBe(false);

        const signalDirs = [];
        const signalStderr = [];
        const { repoDir: signalRepo } = createRepo('gh-sigterm');
        const signalRes = await seedReleaseAssets({
            repoDir: signalRepo,
            tag: 'v2.7.0',
            baseUrl,
            optional: false,
            helpers: NO_HELPER_MODULES,
            env: makeGitEnv(),
            spawnSyncImpl: (cmd, args, opts) => {
                if (cmd !== 'gh') {
                    return spawnSync(cmd, args, opts);
                }
                if (isGhVerifyHelpCall(args)) {
                    return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
                }
                signalDirs.push(path.dirname(args[2]));
                return { status: null, signal: 'SIGTERM', stdout: '', stderr: '' };
            },
            stdout: () => {},
            stderr: msg => signalStderr.push(msg),
        });
        expect(signalRes).toEqual({
            ok: false,
            seeded: [],
            skipped: ['prebuiltLib:attestation-failed', 'frontendAssets:attestation-failed'],
        });
        expect(signalStderr[0]).toContain('gh terminated by SIGTERM');
        expect(fs.existsSync(path.join(signalRepo, 'dist'))).toBe(false);
        for (const dir of signalDirs) {
            expect(fs.existsSync(dir)).toBe(false);
        }
    });

    test('fails closed on HTTP 500, empty, oversized Content-Length, or oversized chunked release-attestations.jsonl', async () => {
        const FOUR_MIB = 4 * 1024 * 1024;
        const cases = [
            [
                'server-500',
                (res) => {
                    res.writeHead(500);
                    res.end('err');
                },
                /HTTP 500/,
            ],
            [
                'empty-bundle',
                (res) => {
                    res.writeHead(200);
                    res.end('');
                },
                /Empty attestation bundle release-attestations\.jsonl/,
            ],
            [
                'oversized-header',
                (res) => {
                    res.writeHead(200, { 'Content-Length': String(FOUR_MIB + 1) });
                    res.write('x');
                },
                /Response exceeded maximum allowed size \(4194305 > 4194304\)/,
            ],
            [
                'oversized-chunked',
                (res) => {
                    res.writeHead(200);
                    const chunk = Buffer.alloc(256 * 1024, 0x61);
                    for (let i = 0; i < 17; i += 1) {
                        res.write(chunk);
                    }
                    res.end();
                },
                /Downloaded payload exceeded maximum allowed size/,
            ],
        ];

        for (const [label, respondBundle, expectedStderr] of cases) {
            const { repoDir } = createRepo(`bad-bundle-${label}`);
            const libTar = makeTarGz([{ name: 'dist/lib/lib.js', content: 'x' }]);
            const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n`;
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                if (req.url === '/v2.7.0/SHA256SUMS') {
                    res.writeHead(200);
                    res.end(sums);
                    return;
                }
                if (req.url === '/v2.7.0/release-attestations.jsonl') {
                    respondBundle(res);
                    return;
                }
                res.writeHead(200);
                res.end(libTar);
            });

            const stderrLines = [];
            let ghVerifyCalls = 0;
            const res = await seedReleaseAssets({
                repoDir,
                tag: 'v2.7.0',
                baseUrl,
                optional: false,
                helpers: NO_HELPER_MODULES,
                env: makeGitEnv(),
                spawnSyncImpl: (cmd, args, opts) => {
                    if (cmd !== 'gh') {
                        return spawnSync(cmd, args, opts);
                    }
                    if (isGhVerifyHelpCall(args)) {
                        return { status: 0, stdout: FAKE_GH_VERIFY_HELP, stderr: '' };
                    }
                    ghVerifyCalls += 1;
                    return { status: 0, stdout: 'ok', stderr: '' };
                },
                stdout: () => {},
                stderr: msg => stderrLines.push(msg),
            });

            expect(res.ok).toBe(false);
            expect(res.seeded).toEqual([]);
            expect(res.skipped).toContain('error');
            expect(stderrLines[0]).toMatch(expectedStderr);
            expect(requestedUrls).toEqual(['/v2.7.0/SHA256SUMS', '/v2.7.0/release-attestations.jsonl']);
            expect(ghVerifyCalls).toBe(0);
            expect(fs.existsSync(path.join(repoDir, 'dist'))).toBe(false);
            await closeServer();
        }
    });

    test('CLI fails closed when gh is missing from PATH', async () => {
        const { repoDir } = createRepo('cli-no-gh');
        const requestedUrls = [];
        const baseUrl = await listen((req, res) => {
            requestedUrls.push(req.url);
            res.writeHead(200);
            res.end();
        });

        const noGhEnv = makeEnvWithPath('');

        const optionalRun = await runCommandAsync(process.execPath, [seedScriptPath, '--optional', '--repo', repoDir, '--tag', 'v2.7.0', '--base-url', baseUrl], {
            cwd: repoDir,
            env: noGhEnv,
        });
        expect(optionalRun.status).toBe(0);
        expect(optionalRun.stderr).toBe('');
        expect(requestedUrls).toEqual([]);

        const strictRun = await runCommandAsync(process.execPath, [seedScriptPath, '--repo', repoDir, '--tag', 'v2.7.0', '--base-url', baseUrl], {
            cwd: repoDir,
            env: noGhEnv,
        });
        expect(strictRun.status).toBe(1);
        expect(strictRun.stderr).toMatch(/GitHub CLI \(gh\)/);
        expect(requestedUrls).toEqual([]);
        expect(fs.readFileSync(path.join(repoDir, 'dist', '.release-assets-no-gh'), 'utf8')).toBe('v2.7.0\nmissing\n');
        expect(fs.readdirSync(path.join(repoDir, 'dist'))).toEqual(['.release-assets-no-gh']);
    });

    test('unshimmed self-update.js fails closed silently with zero HTTP requests when gh is missing from PATH', async () => {
        const workParent = path.join(tempDir, 'self-update-no-gh');
        const remoteDir = path.join(workParent, 'remote.git');
        const upstreamDir = path.join(workParent, 'upstream');
        const cloneDir = path.join(workParent, 'clone');
        fs.mkdirSync(workParent, { recursive: true });

        git(workParent, 'init', '--quiet', '--bare', '--initial-branch=release', remoteDir);
        git(workParent, 'init', '--quiet', '--initial-branch=release', upstreamDir);
        fs.mkdirSync(path.join(upstreamDir, 'scripts'), { recursive: true });
        fs.copyFileSync(seedScriptPath, path.join(upstreamDir, 'scripts', 'seed-release-assets.js'));
        fs.copyFileSync(path.join(repoRoot, 'scripts', 'self-update.js'), path.join(upstreamDir, 'scripts', 'self-update.js'));
        fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'sillybunny', type: 'module', version: '2.7.0' }));
        git(upstreamDir, 'add', 'package.json', 'scripts/seed-release-assets.js', 'scripts/self-update.js');
        git(upstreamDir, 'commit', '--quiet', '-m', 'v2.7.0');
        git(upstreamDir, 'remote', 'add', 'origin', remoteDir);
        git(upstreamDir, 'push', '--quiet', '-u', 'origin', 'release');
        git(workParent, 'clone', '--quiet', '--branch', 'release', remoteDir, cloneDir);

        const requestedUrls = [];
        const baseUrl = await listen((req, res) => {
            requestedUrls.push(req.url);
            res.writeHead(200);
            res.end();
        });

        const gitExe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8', windowsHide: true })
            .stdout.trim().split(/\r?\n/)[0].trim();
        let isolatedPath;
        if (process.platform === 'win32') {
            isolatedPath = path.dirname(gitExe);
        } else {
            const isolatedBin = path.join(workParent, 'bin-only-git');
            fs.mkdirSync(isolatedBin, { recursive: true });
            fs.symlinkSync(gitExe, path.join(isolatedBin, 'git'));
            isolatedPath = isolatedBin;
        }
        const env = makeEnvWithPath(isolatedPath, {
            SILLYBUNNY_RELEASE_ASSET_BASE_URL: baseUrl,
        });

        const run = await runCommandAsync(process.execPath, [path.join(cloneDir, 'scripts', 'self-update.js'), '--optional'], {
            cwd: cloneDir,
            env,
        });
        expect(run.status).toBe(0);
        expect(run.stdout).toContain('SillyBunny is already up to date.');
        expect(run.stderr).toBe('');
        expect(requestedUrls).toEqual([]);
        expect(fs.existsSync(path.join(cloneDir, 'dist', '.release-assets-none'))).toBe(false);
        expect(fs.readFileSync(path.join(cloneDir, 'dist', '.release-assets-no-gh'), 'utf8')).toBe('v2.7.0\nmissing\n');
    });

    // The stand-in for an old gh is a shell script, which the seeder never runs on Windows: it looks for gh.exe there,
    // and hosted Windows runners have a current gh.exe on the PATH. The shell updater is POSIX-only as well.
    const describeOnPosix = process.platform === 'win32' ? describe.skip : describe;
    describeOnPosix('a remembered "cannot verify" stamp', () => {
        test.each([['js'], ['sh']])('self-update.%s starts no seeder for a remembered "cannot verify" until gh changes', async (kind) => {
            const workParent = path.join(tempDir, `self-update-cannot-verify-${kind}`);
            const remoteDir = path.join(workParent, 'remote.git');
            const upstreamDir = path.join(workParent, 'upstream');
            const cloneDir = path.join(workParent, 'clone');
            const ghDir = path.join(workParent, 'gh-bin');
            const ghFile = path.join(ghDir, 'gh');
            fs.mkdirSync(ghDir, { recursive: true });
            // An old gh: it exits 1 for `attestation verify --help`, which the seeder remembers as "cannot verify".
            fs.writeFileSync(ghFile, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

            git(workParent, 'init', '--quiet', '--bare', '--initial-branch=release', remoteDir);
            git(workParent, 'init', '--quiet', '--initial-branch=release', upstreamDir);
            fs.mkdirSync(path.join(upstreamDir, 'scripts'), { recursive: true });
            fs.copyFileSync(seedScriptPath, path.join(upstreamDir, 'scripts', 'seed-release-assets.js'));
            fs.copyFileSync(path.join(repoRoot, 'scripts', 'self-update.js'), path.join(upstreamDir, 'scripts', 'self-update.js'));
            fs.copyFileSync(path.join(repoRoot, 'scripts', 'self-update.sh'), path.join(upstreamDir, 'scripts', 'self-update.sh'));
            fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'sillybunny', type: 'module', version: '2.7.0' }));
            fs.writeFileSync(path.join(upstreamDir, '.gitignore'), '/dist\n');
            git(upstreamDir, 'add', '-A');
            git(upstreamDir, 'commit', '--quiet', '-m', 'v2.7.0');
            git(upstreamDir, 'remote', 'add', 'origin', remoteDir);
            git(upstreamDir, 'push', '--quiet', '-u', 'origin', 'release');
            git(workParent, 'clone', '--quiet', '--branch', 'release', remoteDir, cloneDir);

            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                res.writeHead(404);
                res.end();
            });
            const env = makeGitEnv({
                PATH: `${ghDir}${path.delimiter}${process.env.PATH || ''}`,
                SILLYBUNNY_RELEASE_ASSET_BASE_URL: baseUrl,
            });
            const runUpdater = () => runCommandAsync(
                kind === 'js' ? process.execPath : 'bash',
                [path.join(cloneDir, 'scripts', kind === 'js' ? 'self-update.js' : 'self-update.sh'), '--optional'],
                { cwd: cloneDir, env },
            );
            const stampPath = path.join(cloneDir, 'dist', '.release-assets-no-gh');

            const first = await runUpdater();
            expect(first.status).toBe(0);
            expect(first.stderr).toBe('');
            expect(fs.readFileSync(stampPath, 'utf8')).toBe(`v2.7.0\n${describeGhState(env)}\n`);
            expect(requestedUrls).toEqual([]);

            // From here on a started seeder leaves a marker.
            const marker = path.join(cloneDir, 'seeder-was-started');
            git(cloneDir, 'update-index', '--skip-worktree', 'scripts/seed-release-assets.js');
            fs.writeFileSync(
                path.join(cloneDir, 'scripts', 'seed-release-assets.js'),
                `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(marker)}, 'started\\n');\n`,
            );

            for (let launch = 0; launch < 2; launch += 1) {
                const result = await runUpdater();
                expect(result.status).toBe(0);
                expect(result.stderr).toBe('');
            }
            expect(fs.existsSync(marker)).toBe(false);

            // A new gh (a different size) is a new question.
            fs.writeFileSync(ghFile, '#!/bin/sh\n# upgraded\nexit 1\n', { mode: 0o755 });
            await runUpdater();
            expect(fs.readFileSync(marker, 'utf8')).toBe('started\n');
        }, 60_000);
    });

    const ghProbe = spawnSync('gh', ['attestation', 'verify', '--help'], { encoding: 'utf8', windowsHide: true });
    const hasRealGh = ghProbe.status === 0 && String(ghProbe.stdout || '').includes('--source-digest') && String(ghProbe.stdout || '').includes('--hostname');
    const describeWithRealGh = hasRealGh ? describe : describe.skip;
    describeWithRealGh('with the real gh CLI on PATH', () => {
        test('rejects an unattested tarball even under a hostile GH_HOST and leaves dist/ untouched', async () => {
            const { repoDir } = createRepo('cli-real-gh-reject');
            const libTar = makeTarGz([
                { name: 'dist/lib/lib.js', content: 'export const forged = true;\n' },
                { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
            ]);
            const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n`;
            const fakeBundle = '{"invalid":true}\n';
            const baseUrl = await listen((req, res) => {
                const map = {
                    '/v2.7.0/SHA256SUMS': sums,
                    '/v2.7.0/release-attestations.jsonl': fakeBundle,
                    '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                };
                const body = map[req.url];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });

            const ghConfigDir = path.join(tempDir, 'empty-gh-config');
            fs.mkdirSync(ghConfigDir, { recursive: true });
            const env = makeGitEnv({
                GH_CONFIG_DIR: ghConfigDir,
                GH_HOST: 'corp.ghe.com',
                GH_TOKEN: '',
                GITHUB_TOKEN: '',
            });

            const result = await runCommandAsync(process.execPath, [seedScriptPath, '--repo', repoDir, '--tag', 'v2.7.0', '--base-url', baseUrl], {
                cwd: repoDir,
                env,
                timeoutMs: 25_000,
            });

            expect(result.status).toBe(1);
            expect(result.stderr).toMatch(/Attestation verification failed/i);
            expect(result.stderr).not.toMatch(/unknown flag/i);
            expect(result.stderr).not.toMatch(/unsupported host/i);
            expect(fs.existsSync(path.join(repoDir, 'dist'))).toBe(false);
        }, 30_000);
    });

    const describePosix = process.platform === 'win32' ? describe.skip : describe;
    describePosix('with a POSIX gh stub on PATH', () => {
        test('invokes gh with pinned flags, verifies files on disk, and removes temp dirs', async () => {
            const prebuiltLib = await import('../src/prebuilt-lib.js');
            const { repoDir, headSha } = createRepo('cli-posix-stub-gh');
            const libJs = Buffer.from('export const attested = true;\n');
            const libHash = prebuiltLib.computePublicLibInputsHash({ rootDir: repoDir });
            const libTar = makeTarGz([
                { name: 'dist/lib/lib.js', content: libJs },
                {
                    name: 'dist/lib/lib.manifest.json',
                    content: JSON.stringify({
                        schemaVersion: 1,
                        cacheVersion: 'attested',
                        inputsHash: libHash,
                        file: 'lib.js',
                        sha256: sha256Hex(libJs),
                        bundleBytes: libJs.length,
                        webpackVersion: '5.0.0',
                        builtWithNode: true,
                    }),
                },
            ]);
            const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n`;
            const bundlePayload = Buffer.from('{"bundle":"test"}\n', 'utf8');
            const baseUrl = await listen((req, res) => {
                const map = {
                    '/v2.7.0/SHA256SUMS': sums,
                    '/v2.7.0/release-attestations.jsonl': bundlePayload,
                    '/v2.7.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                };
                const body = map[req.url];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });

            const stubBin = path.join(tempDir, 'stub-gh-bin');
            const logFile = path.join(tempDir, 'stub-gh.log');
            fs.mkdirSync(stubBin, { recursive: true });
            const envLogFile = path.join(tempDir, 'stub-gh-env.log');
            fs.writeFileSync(path.join(stubBin, 'gh'), [
                '#!/bin/sh',
                `printf '%s|%s|%s|%s\\n' "$GH_TELEMETRY" "$DO_NOT_TRACK" "$GH_NO_UPDATE_NOTIFIER" "$GH_PROMPT_DISABLED" >> ${JSON.stringify(envLogFile)}`,
                `printf '%s\\n' '---CALL---' >> ${JSON.stringify(logFile)}`,
                'for arg in "$@"; do',
                `  printf '%s\\n' "$arg" >> ${JSON.stringify(logFile)}`,
                'done',
                'if [ "$1" = "attestation" ] && [ "$2" = "verify" ] && [ "$3" = "--help" ]; then',
                '  cat <<\'EOF\'',
                FAKE_GH_VERIFY_HELP,
                'EOF',
                '  exit 0',
                'fi',
                'if [ ! -f "$3" ]; then echo "missing file" >&2; exit 2; fi',
                'bundle=""',
                'while [ $# -gt 0 ]; do',
                '  if [ "$1" = "--bundle" ]; then bundle="$2"; shift 2; continue; fi',
                '  shift',
                'done',
                'if [ -z "$bundle" ] || [ ! -f "$bundle" ]; then echo "missing bundle" >&2; exit 3; fi',
                'exit 0',
                '',
            ].join('\n'));
            fs.chmodSync(path.join(stubBin, 'gh'), 0o755);

            const env = makeGitEnv({ GH_TELEMETRY: 'true', PATH: `${stubBin}${path.delimiter}${process.env.PATH || ''}` });
            const result = await runCommandAsync(process.execPath, [seedScriptPath, '--repo', repoDir, '--tag', 'v2.7.0', '--base-url', baseUrl], {
                cwd: repoDir,
                env,
            });

            expect(result.status).toBe(0);
            const calls = fs.readFileSync(logFile, 'utf8')
                .split('---CALL---\n')
                .filter(Boolean)
                .map(block => block.trimEnd().split('\n'));
            expect(calls).toHaveLength(2);
            expect(calls[0]).toEqual(['attestation', 'verify', '--help']);
            // The probe and the verification both ran with gh's telemetry and prompts off.
            expect(fs.readFileSync(envLogFile, 'utf8').trim().split('\n')).toEqual(['false|1|1|1', 'false|1|1|1']);

            const verifyArgs = calls[1];
            const fileArg = verifyArgs[2];
            const bundleIdx = verifyArgs.indexOf('--bundle');
            expect(bundleIdx).toBeGreaterThan(2);
            expect(verifyArgs).toEqual([
                'attestation',
                'verify',
                fileArg,
                '--hostname',
                'github.com',
                '--repo',
                'SillyBunnyTeam/SillyBunny',
                '--signer-workflow',
                'SillyBunnyTeam/SillyBunny/.github/workflows/release.yml',
                '--deny-self-hosted-runners',
                '--predicate-type',
                'https://slsa.dev/provenance/v1',
                '--cert-oidc-issuer',
                'https://token.actions.githubusercontent.com',
                '--bundle',
                path.join(path.dirname(fileArg), 'release-attestations.jsonl'),
                '--source-ref',
                'refs/tags/v2.7.0',
                '--source-digest',
                headSha,
            ]);
            expect(fs.existsSync(path.dirname(fileArg))).toBe(false);
            expect(fs.readFileSync(path.join(repoDir, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const attested = true;\n');
        });
    });
});
