import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import {
    MAX_CHECKSUMS_BYTES,
    MAX_REDIRECT_HOPS,
    NO_ASSETS_STAMP_TTL_SECONDS,
    extractSafeTarGz,
    fetchBufferWithLimit,
    parseSha256Sums,
    seedReleaseAssets,
} from '../scripts/seed-release-assets.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// src/prebuilt-lib.js and src/frontend-assets.js only exist once the prebuilt-lib and frontend-asset builds are
// merged, and a seeder that finds them validates what it unpacks. Tests pin the world they test with these.
const NO_HELPER_MODULES = Object.freeze({ prebuiltLib: null, frontendAssets: null });
// Synthetic local tarballs in this suite have no Sigstore provenance, so bypass attestation checks here.
const PASS_TEST_ATTESTATION = () => {};
const TEST_SEEDER_SHIM = [
    'import process from \'node:process\';',
    'import { parseSeedReleaseAssetsArgs, seedReleaseAssets } from \'./seed-release-assets.real.js\';',
    'const result = await seedReleaseAssets({ ...parseSeedReleaseAssetsArgs(process.argv.slice(2)), verifyAttestation: () => {} });',
    'if (!result.ok) { process.exitCode = 1; }',
    '',
].join('\n');

function installTestSeeder(scriptsDir) {
    fs.copyFileSync(path.join(repoRoot, 'scripts', 'seed-release-assets.js'), path.join(scriptsDir, 'seed-release-assets.real.js'));
    fs.writeFileSync(path.join(scriptsDir, 'seed-release-assets.js'), TEST_SEEDER_SHIM);
}

function sha256Hex(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function makePaxRecord(key, value) {
    const body = ` ${key}=${value}\n`;
    let length = Buffer.byteLength(body, 'utf8') + 1;
    while (true) {
        const candidate = `${length}${body}`;
        const actualLength = Buffer.byteLength(candidate, 'utf8');
        if (actualLength === length) {
            return Buffer.from(candidate, 'utf8');
        }
        length = actualLength;
    }
}

function makeUstarHeader({ name, typeflag = '0', size = 0, linkname = '' }) {
    const header = Buffer.alloc(512, 0);
    Buffer.from(name, 'utf8').copy(header, 0, 0, Math.min(100, Buffer.byteLength(name, 'utf8')));
    Buffer.from('0000644\0', 'ascii').copy(header, 100);
    Buffer.from('0000000\0', 'ascii').copy(header, 108);
    Buffer.from('0000000\0', 'ascii').copy(header, 116);
    Buffer.from(`${size.toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 124);
    Buffer.from(`${(0).toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = typeflag.charCodeAt(0);
    if (linkname) {
        Buffer.from(linkname, 'utf8').copy(header, 157, 0, Math.min(100, Buffer.byteLength(linkname, 'utf8')));
    }
    Buffer.from('ustar\0', 'ascii').copy(header, 257);
    Buffer.from('00', 'ascii').copy(header, 263);

    let checksum = 0;
    for (let i = 0; i < 512; i += 1) {
        checksum += header[i];
    }
    Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(header, 148);
    return header;
}

function pushBlockPadded(blocks, buffer) {
    if (buffer.length > 0) {
        blocks.push(buffer);
        const remainder = buffer.length % 512;
        if (remainder !== 0) {
            blocks.push(Buffer.alloc(512 - remainder, 0));
        }
    }
}

function makeUstarArchive(entries) {
    const blocks = [];
    for (const entry of entries) {
        const name = entry.name;
        const typeflag = entry.typeflag || '0';
        const data = entry.content ? Buffer.from(entry.content) : Buffer.alloc(0);

        if (entry.paxPath) {
            const paxData = makePaxRecord('path', entry.paxPath);
            blocks.push(makeUstarHeader({ name: 'PaxHeader/entry', typeflag: 'x', size: paxData.length }));
            pushBlockPadded(blocks, paxData);
        }

        blocks.push(makeUstarHeader({
            name,
            typeflag,
            size: data.length,
            linkname: entry.linkname || '',
        }));
        pushBlockPadded(blocks, data);
    }
    blocks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(blocks));
}

describe('release tarball seeder, Dockerfile layer caching, and direct Docker init', () => {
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

    beforeAll(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-pr12-seeder-'));
        emptyGitConfigPath = path.join(tempDir, 'empty.gitconfig');
        fs.writeFileSync(emptyGitConfigPath, '');
    });

    afterEach(async () => {
        if (server) {
            await new Promise(resolve => server.close(resolve));
            server = null;
        }
    });

    afterAll(() => {
        if (tempDir) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('scripts/seed-release-assets.js, Dockerfile, and docker-entrypoint.sh preserve strict LF and wiring contracts', () => {
        const seederSource = fs.readFileSync(path.join(repoRoot, 'scripts', 'seed-release-assets.js'), 'utf8');
        const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
        const entrypoint = fs.readFileSync(path.join(repoRoot, 'docker', 'docker-entrypoint.sh'), 'utf8');

        expect(seederSource.includes('\r')).toBe(false);
        expect(dockerfile.includes('\r')).toBe(false);
        expect(entrypoint.includes('\r')).toBe(false);

        // Zero non-node:* static imports so the seeder works standalone before PR 11/13 merge.
        const staticSpecifiers = [...seederSource.matchAll(/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/gm)]
            .map(match => match[1]);
        expect(staticSpecifiers.length).toBeGreaterThan(0);
        expect(staticSpecifiers.every(specifier => specifier.startsWith('node:'))).toBe(true);

        // terser is a devDependency, so the builder stage installs full packages while the runtime stage stays production-only.
        const dockerfileCode = dockerfile.replace(/^\s*#.*$/gm, '');
        const stageStarts = [...dockerfileCode.matchAll(/^FROM\s+.+$/gm)].map(match => match.index);
        expect(stageStarts).toHaveLength(2);
        const preamble = dockerfileCode.slice(0, stageStarts[0]);
        const builderStage = dockerfileCode.slice(stageStarts[0], stageStarts[1]);
        const runtimeStage = dockerfileCode.slice(stageStarts[1]);

        expect(preamble).toMatch(/^ARG APP_HOME=\/home\/bun\/app$/m);

        expect(builderStage).toMatch(/^FROM oven\/bun:1\.4\.5-alpine AS builder$/m);
        expect(builderStage).toMatch(/^ARG APP_HOME$/m);
        expect(builderStage).toMatch(/^RUN apk add --no-cache\b[^\n]*\bgcompat\b[^\n]*\bnodejs\b/m);
        expect(builderStage).not.toMatch(/--production\b|--omit(?:=|\s+)dev\b|\bNODE_ENV\s*(?:=|\s)\s*['"]?production\b/);
        const builderWorkdirIdx = builderStage.indexOf('WORKDIR ${APP_HOME}');
        const builderCopyPkgIdx = builderStage.indexOf('COPY --chown=bun:bun package.json bun.lock .npmrc ./');
        const builderInstallMatch = /\bbun install --frozen-lockfile\b/.exec(builderStage);
        const builderCopyAllIdx = builderStage.indexOf('COPY --chown=bun:bun . ./');
        expect(builderWorkdirIdx).toBeGreaterThan(-1);
        expect(builderCopyPkgIdx).toBeGreaterThan(builderWorkdirIdx);
        expect(builderInstallMatch).not.toBeNull();
        expect(builderInstallMatch.index).toBeGreaterThan(builderCopyPkgIdx);
        expect(builderCopyAllIdx).toBeGreaterThan(builderInstallMatch.index);
        const builderPostCopy = builderStage.slice(builderCopyAllIdx);
        expect(builderPostCopy).toContain('node "./scripts/build-prebuilt-lib.js"');
        expect(builderPostCopy).toContain('bun "./docker/build-lib.js"');
        expect(builderPostCopy).toContain('node "./scripts/build-frontend-assets.js" --require-terser');
        expect(builderPostCopy).toContain('chown -R bun:bun dist');

        expect(runtimeStage).toMatch(/^FROM oven\/bun:1\.4\.5-alpine$/m);
        expect(runtimeStage).toMatch(/^ARG APP_HOME$/m);
        expect(runtimeStage).toContain('ENV NODE_ENV=production');
        expect(runtimeStage).toContain('ENV SILLYBUNNY_DOCKER=1');
        const runtimeWorkdirIdx = runtimeStage.indexOf('WORKDIR ${APP_HOME}');
        const runtimeCopyPkgIdx = runtimeStage.indexOf('COPY --chown=bun:bun package.json bun.lock .npmrc ./');
        const runtimeInstallIdx = runtimeStage.indexOf('bun install --frozen-lockfile --production');
        const runtimeCopyAllIdx = runtimeStage.indexOf('COPY --chown=bun:bun . ./');
        const copyDistIdx = runtimeStage.indexOf('COPY --from=builder --chown=bun:bun ${APP_HOME}/dist ./dist');
        expect(runtimeWorkdirIdx).toBeGreaterThan(-1);
        expect(runtimeCopyPkgIdx).toBeGreaterThan(runtimeWorkdirIdx);
        expect(runtimeInstallIdx).toBeGreaterThan(runtimeCopyPkgIdx);
        expect(runtimeCopyAllIdx).toBeGreaterThan(runtimeInstallIdx);
        expect(copyDistIdx).toBeGreaterThan(runtimeCopyAllIdx);
        expect(runtimeStage).not.toContain('build-prebuilt-lib.js');
        expect(runtimeStage).not.toContain('build-lib.js');
        expect(runtimeStage).not.toContain('build-frontend-assets.js');

        // docker-entrypoint.sh runs server-init.js directly.
        expect(entrypoint).toContain('$PREFIX bun src/server-init.js');
        expect(entrypoint).not.toContain('bun run init');
    });

    // The Dockerfile RUN block executes under /bin/sh, which Windows does not provide.
    (process.platform === 'win32' ? describe.skip : describe)('the Dockerfile step that builds the prebuilt assets', () => {
        // Runs the real RUN text from the Dockerfile with /bin/sh -c, as the image build does, with stub node, bun and chown
        // commands. A stub frontend build leaves output in dist/frontend before it exits, like a build that stops half way.
        function runBuildStep({ failing = {}, withFrontendScript = true } = {}) {
            const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
            const stageStarts = [...dockerfile.matchAll(/^FROM\s+.+$/gm)].map(match => match.index);
            const builderStage = dockerfile.slice(stageStarts[0], stageStarts[1]);
            const block = builderStage.split('\n\n').find(part => part.includes('build-lib.js'));
            const runMatch = /^RUN\s/m.exec(block);
            const stepText = block.slice(runMatch.index + runMatch[0].length).replace(/\\\n/g, ' ');

            const appDir = fs.mkdtempSync(path.join(tempDir, 'docker-step-'));
            const binDir = path.join(appDir, 'stub-bin');
            const callsLog = path.join(appDir, 'calls.log');
            fs.mkdirSync(binDir);
            fs.mkdirSync(path.join(appDir, 'scripts'));
            fs.mkdirSync(path.join(appDir, 'docker'));
            const scripts = ['scripts/build-prebuilt-lib.js', 'docker/build-lib.js', ...(withFrontendScript ? ['scripts/build-frontend-assets.js'] : [])];
            for (const script of scripts) {
                fs.writeFileSync(path.join(appDir, script), '');
            }
            const failCases = Object.entries(failing).map(([name, code]) => `*${name}*) exit ${code} ;;`).join('\n');
            for (const command of ['node', 'bun']) {
                fs.writeFileSync(
                    path.join(binDir, command),
                    [
                        '#!/bin/sh',
                        `echo "${command} $*" >> "${callsLog}"`,
                        'case "$*" in *build-frontend-assets.js*) mkdir -p dist/frontend && echo partial > dist/frontend/app.js ;; esac',
                        'case "$*" in',
                        failCases,
                        'esac',
                        'exit 0',
                        '',
                    ].join('\n'),
                );
                fs.chmodSync(path.join(binDir, command), 0o755);
            }
            fs.writeFileSync(path.join(binDir, 'chown'), `#!/bin/sh\necho "chown $*" >> "${callsLog}"\nexit 0\n`);
            fs.chmodSync(path.join(binDir, 'chown'), 0o755);

            const result = spawnSync('/bin/sh', ['-c', stepText], {
                cwd: appDir,
                env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}` },
                encoding: 'utf8',
            });
            return {
                status: result.status,
                outputLines: `${result.stdout}${result.stderr}`.split('\n').filter(Boolean),
                calls: fs.existsSync(callsLog) ? fs.readFileSync(callsLog, 'utf8') : '',
                distExists: fs.existsSync(path.join(appDir, 'dist')),
                frontendExists: fs.existsSync(path.join(appDir, 'dist', 'frontend')),
            };
        }

        const HEADER_LINE = '*** Build prebuilt lib.js and dist/frontend assets ***';

        test('a failed build of the prebuilt library fails the image build', () => {
            const { status, calls } = runBuildStep({ failing: { 'build-prebuilt-lib.js': 3, 'build-lib.js': 3 } });
            expect(status).not.toBe(0);
            expect(calls).toMatch(/build-(?:prebuilt-)?lib\.js/);
            expect(calls).not.toContain('build-frontend-assets.js');
        });

        test('a frontend build that succeeds leaves dist/frontend and prints nothing of its own', () => {
            const result = runBuildStep();
            expect(result.status).toBe(0);
            expect(result.outputLines).toEqual([HEADER_LINE]);
            expect(result.calls).toContain('node ./scripts/build-frontend-assets.js --require-terser');
            expect(result.frontendExists).toBe(true);
            expect(result.calls).toContain('chown -R bun:bun dist');
        });

        test('a frontend build that fails is removed, named once with its exit code, and the image build goes on', () => {
            const result = runBuildStep({ failing: { 'build-frontend-assets.js': 3 } });
            expect(result.status).toBe(0);
            expect(result.frontendExists).toBe(false);
            expect(result.distExists).toBe(true);
            expect(result.outputLines).toHaveLength(2);
            expect(result.outputLines[0]).toBe(HEADER_LINE);
            expect(result.outputLines[1]).toContain('node ./scripts/build-frontend-assets.js --require-terser');
            expect(result.outputLines[1]).toContain('exit code 3');
            expect(result.calls).toContain('chown -R bun:bun dist');
        });

        test('an image tree without the frontend build script builds as before', () => {
            const result = runBuildStep({ withFrontendScript: false });
            expect(result.status).toBe(0);
            expect(result.outputLines).toEqual([HEADER_LINE]);
            expect(result.calls).not.toContain('build-frontend-assets.js');
            expect(result.distExists).toBe(true);
            expect(result.frontendExists).toBe(false);
        });
    });

    test('parseSha256Sums handles standard and binary-mode GNU sha256sum lines', () => {
        const hashA = '1'.repeat(64);
        const hashB = '2'.repeat(64);
        const parsed = parseSha256Sums([
            '# comment line',
            `${hashA}  sillybunny-prebuilt-lib.tar.gz`,
            `${hashB} *dist/sillybunny-frontend-assets.tar.gz`,
            'not-a-valid-line',
        ].join('\n'));

        expect(parsed.get('sillybunny-prebuilt-lib.tar.gz')).toBe(hashA);
        expect(parsed.get('sillybunny-frontend-assets.tar.gz')).toBe(hashB);
        expect(parsed.size).toBe(2);
    });

    test('extractSafeTarGz extracts valid USTAR/PAX entries and rejects traversal, outside prefix, and symlinks', () => {
        const happyDest = path.join(tempDir, 'happy-dest');
        const longRelPath = 'dist/frontend/scripts/nested/' + 'segment-'.repeat(12) + 'mod-abcdef123456.js';
        const happyTar = makeUstarArchive([
            { name: 'dist/frontend/', typeflag: '5' },
            { name: 'dist/frontend/asset-manifest.json', content: '{"schemaVersion":2}' },
            { name: 'dist/frontend/truncated-name', paxPath: longRelPath, content: 'export const ok = 1;\n' },
        ]);

        const extracted = extractSafeTarGz(happyTar, { expectedPrefix: 'dist/frontend', destDir: happyDest });
        expect(extracted.fileCount).toBe(2);
        expect(fs.readFileSync(path.join(happyDest, 'asset-manifest.json'), 'utf8')).toBe('{"schemaVersion":2}');
        expect(fs.readFileSync(path.join(happyDest, ...longRelPath.slice('dist/frontend/'.length).split('/')), 'utf8')).toBe('export const ok = 1;\n');

        const unsafeDest = path.join(tempDir, 'unsafe-dest');

        const traversalTar = makeUstarArchive([
            { name: 'dist/lib/../../escape.txt', content: 'nope' },
        ]);
        expect(() => extractSafeTarGz(traversalTar, { expectedPrefix: 'dist/lib/', destDir: unsafeDest })).toThrow(/traversal|Unsafe/i);

        const outsidePrefixTar = makeUstarArchive([
            { name: 'other/lib.js', content: 'nope' },
        ]);
        expect(() => extractSafeTarGz(outsidePrefixTar, { expectedPrefix: 'dist/lib/', destDir: unsafeDest })).toThrow(/outside expected prefix/i);

        const symlinkTar = makeUstarArchive([
            { name: 'dist/lib/link.js', typeflag: '2', linkname: '/etc/passwd' },
        ]);
        expect(() => extractSafeTarGz(symlinkTar, { expectedPrefix: 'dist/lib/', destDir: unsafeDest })).toThrow(/Unsupported tar entry type/i);
    });

    test('seedReleaseAssets downloads, verifies SHA-256, extracts dist/lib & dist/frontend, stamps HEAD, skips on rerun, and re-seeds on HEAD change', async () => {
        const fixtureRepo = path.join(tempDir, 'seed-git-repo');
        fs.mkdirSync(fixtureRepo, { recursive: true });
        git(tempDir, 'init', '--quiet', '--initial-branch=release', fixtureRepo);
        fs.writeFileSync(path.join(fixtureRepo, 'package.json'), JSON.stringify({ name: 'sillybunny', version: '2.0.0' }));
        git(fixtureRepo, 'add', 'package.json');
        git(fixtureRepo, 'commit', '--quiet', '-m', 'release 2.0.0');
        const headV1 = git(fixtureRepo, 'rev-parse', 'HEAD');

        const libTarV1 = makeUstarArchive([
            { name: 'dist/lib/lib.js', content: 'export const v = 1;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1, cacheVersion: 'v1' }) },
        ]);
        const frontendTarV1 = makeUstarArchive([
            { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2, assets: {} }) },
            { name: 'dist/frontend/style-abc123def456.css', content: 'body{color:#fff}\n' },
        ]);
        const sumsV1 = [
            `${sha256Hex(libTarV1)}  sillybunny-prebuilt-lib.tar.gz`,
            `${sha256Hex(frontendTarV1)}  sillybunny-frontend-assets.tar.gz`,
        ].join('\n') + '\n';

        const libTarV2 = makeUstarArchive([
            { name: 'dist/lib/lib.js', content: 'export const v = 2;\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1, cacheVersion: 'v2' }) },
        ]);
        const frontendTarV2 = makeUstarArchive([
            { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2, assets: { a: 'b' } }) },
        ]);
        const sumsV2 = [
            `${sha256Hex(libTarV2)}  sillybunny-prebuilt-lib.tar.gz`,
            `${sha256Hex(frontendTarV2)}  sillybunny-frontend-assets.tar.gz`,
        ].join('\n') + '\n';

        let requestCount = 0;
        server = http.createServer((req, res) => {
            requestCount += 1;
            const routes = {
                '/v2.0.0/SHA256SUMS': sumsV1,
                '/v2.0.0/sillybunny-prebuilt-lib.tar.gz': libTarV1,
                '/v2.0.0/sillybunny-frontend-assets.tar.gz': frontendTarV1,
                '/v2.0.1/SHA256SUMS': sumsV2,
                '/v2.0.1/sillybunny-prebuilt-lib.tar.gz': libTarV2,
                '/v2.0.1/sillybunny-frontend-assets.tar.gz': frontendTarV2,
            };
            const payload = routes[req.url];
            if (payload !== undefined) {
                res.writeHead(200);
                res.end(payload);
                return;
            }
            res.writeHead(404);
            res.end('not found');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        const firstRun = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.0',
            baseUrl,
            helpers: NO_HELPER_MODULES,
            verifyAttestation: PASS_TEST_ATTESTATION,
            env: makeGitEnv(),
            stdout: () => {},
            stderr: () => {},
        });
        expect(firstRun.ok).toBe(true);
        expect(firstRun.seeded).toEqual(['prebuiltLib', 'frontendAssets']);
        expect(fs.readFileSync(path.join(fixtureRepo, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const v = 1;\n');
        expect(fs.readFileSync(path.join(fixtureRepo, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(headV1);

        // Rerun on same HEAD makes zero HTTP requests.
        const countAfterFirst = requestCount;
        const secondRun = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.0',
            baseUrl,
            helpers: NO_HELPER_MODULES,
            verifyAttestation: PASS_TEST_ATTESTATION,
            env: makeGitEnv(),
            stdout: () => {},
            stderr: () => {},
        });
        expect(secondRun.ok).toBe(true);
        expect(secondRun.seeded).toEqual([]);
        expect(secondRun.skipped).toEqual(['already-fresh']);
        expect(requestCount).toBe(countAfterFirst);

        // Advancing HEAD invalidates .release-assets-head and triggers fresh download for v2.0.1.
        fs.writeFileSync(path.join(fixtureRepo, 'package.json'), JSON.stringify({ name: 'sillybunny', version: '2.0.1' }));
        git(fixtureRepo, 'add', 'package.json');
        git(fixtureRepo, 'commit', '--quiet', '-m', 'release 2.0.1');
        const headV2 = git(fixtureRepo, 'rev-parse', 'HEAD');

        const thirdRun = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.1',
            baseUrl,
            helpers: NO_HELPER_MODULES,
            verifyAttestation: PASS_TEST_ATTESTATION,
            env: makeGitEnv(),
            stdout: () => {},
            stderr: () => {},
        });
        expect(thirdRun.ok).toBe(true);
        expect(thirdRun.seeded).toEqual(['prebuiltLib', 'frontendAssets']);
        expect(fs.readFileSync(path.join(fixtureRepo, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const v = 2;\n');
        expect(fs.readFileSync(path.join(fixtureRepo, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(headV2);
    });

    test('seedReleaseAssets rejects mismatched SHA-256, insecure base URLs, and honours SILLYBUNNY_SKIP_RELEASE_ASSETS', async () => {
        const fixtureRepo = path.join(tempDir, 'bad-sha-repo');
        fs.mkdirSync(fixtureRepo, { recursive: true });
        const badTar = makeUstarArchive([{ name: 'dist/lib/lib.js', content: 'tampered' }]);

        server = http.createServer((req, res) => {
            if (req.url === '/v2.0.2/SHA256SUMS') {
                res.writeHead(200);
                res.end(`${'0'.repeat(64)}  sillybunny-prebuilt-lib.tar.gz\n`);
                return;
            }
            if (req.url === '/v2.0.2/sillybunny-prebuilt-lib.tar.gz') {
                res.writeHead(200);
                res.end(badTar);
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        const strictResult = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.2',
            baseUrl,
            optional: false,
            verifyAttestation: PASS_TEST_ATTESTATION,
            stdout: () => {},
            stderr: () => {},
        });
        expect(strictResult.ok).toBe(false);
        expect(fs.existsSync(path.join(fixtureRepo, 'dist', 'lib', 'lib.js'))).toBe(false);

        const optionalResult = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.2',
            baseUrl,
            optional: true,
            verifyAttestation: PASS_TEST_ATTESTATION,
            stdout: () => {},
            stderr: () => {},
        });
        expect(optionalResult.ok).toBe(true);
        expect(optionalResult.seeded).toEqual([]);

        const insecureResult = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.2',
            baseUrl: 'http://example.com/releases',
            optional: false,
            verifyAttestation: PASS_TEST_ATTESTATION,
            stdout: () => {},
            stderr: () => {},
        });
        expect(insecureResult.ok).toBe(false);
        expect(insecureResult.skipped).toEqual(['invalid-base-url']);

        const disabledResult = await seedReleaseAssets({
            repoDir: fixtureRepo,
            tag: 'v2.0.2',
            baseUrl,
            verifyAttestation: PASS_TEST_ATTESTATION,
            env: { SILLYBUNNY_SKIP_RELEASE_ASSETS: '1' },
            stdout: () => {},
            stderr: () => {},
        });
        expect(disabledResult).toEqual({ ok: true, seeded: [], skipped: ['disabled'] });
    });

    function createReleaseRepo(name, version) {
        const repo = path.join(tempDir, name);
        fs.mkdirSync(repo, { recursive: true });
        git(tempDir, 'init', '--quiet', '--initial-branch=release', repo);
        fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'sillybunny', version }));
        git(repo, 'add', 'package.json');
        git(repo, 'commit', '--quiet', '-m', `release ${version}`);
        return repo;
    }

    async function listen(handler) {
        server = http.createServer(handler);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        return `http://127.0.0.1:${server.address().port}`;
    }

    describe('release without published tarballs on the launch path', () => {
        function optionalSeed(repo, baseUrl, extra = {}) {
            const stderrLines = [];
            const promise = seedReleaseAssets({
                repoDir: repo,
                tag: 'v2.3.0',
                baseUrl,
                optional: true,
                verifyAttestation: PASS_TEST_ATTESTATION,
                env: makeGitEnv(),
                stdout: () => {},
                stderr: message => stderrLines.push(message),
                ...extra,
            });
            return promise.then(result => ({ result, stderrLines }));
        }

        const noAssetsStamp = repo => path.join(repo, 'dist', '.release-assets-none');

        test('a 404 for SHA256SUMS is remembered per tag, is silent, and is not asked again', async () => {
            const repo = createReleaseRepo('no-assets-404', '2.3.0');
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                res.writeHead(404);
                res.end('not found');
            });

            const first = await optionalSeed(repo, baseUrl);
            expect(first.result).toEqual({ ok: true, seeded: [], skipped: ['no-assets'] });
            expect(first.stderrLines).toEqual([]);
            expect(requestedUrls).toEqual(['/v2.3.0/SHA256SUMS']);
            const [stampedTag, stampedTs] = fs.readFileSync(noAssetsStamp(repo), 'utf8').trim().split(/\r?\n/);
            expect(stampedTag).toBe('v2.3.0');
            expect(stampedTs).toMatch(/^[1-9]\d+$/);

            const second = await optionalSeed(repo, baseUrl);
            expect(second.result).toEqual({ ok: true, seeded: [], skipped: ['no-assets'] });
            expect(second.stderrLines).toEqual([]);
            expect(requestedUrls).toHaveLength(1);

            // A new release asks again, once.
            await optionalSeed(repo, baseUrl, { tag: 'v2.3.1' });
            await optionalSeed(repo, baseUrl, { tag: 'v2.3.1' });
            expect(requestedUrls).toEqual(['/v2.3.0/SHA256SUMS', '/v2.3.1/SHA256SUMS']);

            // An explicit run is not the launch path: it asks and it reports the 404.
            const stderrLines = [];
            const explicit = await seedReleaseAssets({
                repoDir: repo,
                tag: 'v2.3.1',
                baseUrl,
                optional: false,
                verifyAttestation: PASS_TEST_ATTESTATION,
                env: makeGitEnv(),
                stdout: () => {},
                stderr: message => stderrLines.push(message),
            });
            expect(explicit.ok).toBe(false);
            expect(stderrLines.join('\n')).toContain('HTTP 404');
            expect(requestedUrls).toHaveLength(3);
        });

        test('an expired, legacy 1-line, or future-dated no-assets stamp retries and seeds late-published assets', async () => {
            const repo = createReleaseRepo('no-assets-ttl', '2.3.0');
            const libTar = makeUstarArchive([
                { name: 'dist/lib/lib.js', content: 'export const late = true;\n' },
                { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
            ]);
            const frontendTar = makeUstarArchive([
                { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2 }) },
            ]);
            const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`;

            let published = false;
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                if (!published) {
                    res.writeHead(404);
                    res.end('not found');
                    return;
                }
                const payload = {
                    '/v2.3.0/SHA256SUMS': sums,
                    '/v2.3.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                    '/v2.3.0/sillybunny-frontend-assets.tar.gz': frontendTar,
                }[req.url];
                res.writeHead(payload === undefined ? 404 : 200);
                res.end(payload);
            });

            fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
            fs.writeFileSync(noAssetsStamp(repo), 'v2.3.0\n', 'utf8');
            const legacyCheck = await optionalSeed(repo, baseUrl, { helpers: NO_HELPER_MODULES });
            expect(legacyCheck.result).toEqual({ ok: true, seeded: [], skipped: ['no-assets'] });
            expect(requestedUrls).toEqual(['/v2.3.0/SHA256SUMS']);

            const nowSec = Math.floor(Date.now() / 1000);
            fs.writeFileSync(noAssetsStamp(repo), `v2.3.0\n${nowSec + 600}\n`, 'utf8');
            await optionalSeed(repo, baseUrl, { helpers: NO_HELPER_MODULES });
            expect(requestedUrls).toHaveLength(2);

            published = true;
            fs.writeFileSync(noAssetsStamp(repo), `v2.3.0\n${nowSec - NO_ASSETS_STAMP_TTL_SECONDS}\n`, 'utf8');
            const recovered = await optionalSeed(repo, baseUrl, { helpers: NO_HELPER_MODULES });
            expect(recovered.result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
            expect(recovered.stderrLines).toEqual([]);
            expect(fs.existsSync(noAssetsStamp(repo))).toBe(false);
            expect(fs.readFileSync(path.join(repo, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const late = true;\n');
        });

        test('a SHA256SUMS without the tarball lines is remembered too', async () => {
            const repo = createReleaseRepo('no-assets-sums', '2.3.0');
            let requests = 0;
            const baseUrl = await listen((req, res) => {
                requests += 1;
                res.writeHead(200);
                res.end(`${sha256Hex('source')}  sillybunny-2.3.0.zip\n`);
            });

            const first = await optionalSeed(repo, baseUrl);
            expect(first.result.ok).toBe(true);
            expect(first.result.seeded).toEqual([]);
            expect(first.stderrLines).toEqual([]);
            const [stampedTag, stampedTs] = fs.readFileSync(noAssetsStamp(repo), 'utf8').trim().split(/\r?\n/);
            expect(stampedTag).toBe('v2.3.0');
            expect(stampedTs).toMatch(/^[1-9]\d+$/);

            await optionalSeed(repo, baseUrl);
            expect(requests).toBe(1);
        });

        test('SILLYBUNNY_SKIP_RELEASE_ASSETS makes no request and writes no stamp', async () => {
            const repo = createReleaseRepo('no-assets-skip', '2.3.0');
            let requests = 0;
            const baseUrl = await listen((req, res) => {
                requests += 1;
                res.writeHead(404);
                res.end();
            });

            const { result } = await optionalSeed(repo, baseUrl, { env: makeGitEnv({ SILLYBUNNY_SKIP_RELEASE_ASSETS: '1' }) });
            expect(result).toEqual({ ok: true, seeded: [], skipped: ['disabled'] });
            expect(requests).toBe(0);
            expect(fs.existsSync(noAssetsStamp(repo))).toBe(false);
        });

        test('a refused connection, a server error and a stalled server are never remembered', async () => {
            const repo = createReleaseRepo('no-assets-errors', '2.3.0');

            // Nothing listens on this port any more.
            const deadBase = await listen((req, res) => res.end());
            await new Promise(resolve => server.close(resolve));
            server = null;
            const refused = await optionalSeed(repo, deadBase);
            expect(refused.result.ok).toBe(true);
            expect(refused.result.skipped).toContain('error');
            expect(refused.stderrLines).toHaveLength(1);
            expect(fs.existsSync(noAssetsStamp(repo))).toBe(false);

            const failingBase = await listen((req, res) => {
                res.writeHead(503);
                res.end('unavailable');
            });
            const unavailable = await optionalSeed(repo, failingBase);
            expect(unavailable.result.skipped).toContain('error');
            expect(unavailable.stderrLines).toHaveLength(1);
            expect(fs.existsSync(noAssetsStamp(repo))).toBe(false);
            await new Promise(resolve => server.close(resolve));
            server = null;

            const stalledBase = await listen(() => {});
            const startedAt = Date.now();
            const stalled = await optionalSeed(repo, stalledBase, { deadlineMs: 300 });
            expect(Date.now() - startedAt).toBeLessThan(3000);
            expect(stalled.result.skipped).toContain('error');
            expect(stalled.stderrLines).toHaveLength(1);
            expect(stalled.stderrLines[0]).toContain('Timed out');
            expect(fs.existsSync(noAssetsStamp(repo))).toBe(false);
            server.closeAllConnections();
        });

        test('one deadline covers all requests of the run, not each request on its own', async () => {
            const repo = createReleaseRepo('no-assets-deadline', '2.3.0');
            const libSum = `${sha256Hex('lib')}  sillybunny-prebuilt-lib.tar.gz\n`;
            const baseUrl = await listen((req, res) => {
                setTimeout(() => {
                    res.writeHead(200);
                    res.end(req.url.endsWith('SHA256SUMS') ? libSum : 'lib');
                }, 300);
            });

            const startedAt = Date.now();
            const { result, stderrLines } = await optionalSeed(repo, baseUrl, { deadlineMs: 500 });
            const elapsed = Date.now() - startedAt;
            // Two requests of 300 ms each fit a per-request limit of 15 s but not a 500 ms deadline. The report names the
            // time that was left for the request, so a per-request timeout would name its own limit instead.
            expect(result.skipped).toContain('error');
            expect(stderrLines).toHaveLength(1);
            expect(stderrLines[0]).toContain('Timed out');
            expect(stderrLines[0]).not.toContain('Timed out after 15000 ms');
            // Far below the per-request limit, with room for a slow machine.
            expect(elapsed).toBeLessThan(10_000);
            expect(fs.existsSync(noAssetsStamp(repo))).toBe(false);
            server.closeAllConnections();
        });
    });

    describe('what a release download may do', () => {
        // GitHub answers a release download with a redirect to an HTTPS object store. Here the release host and the
        // object store are local servers: fetchImpl sends the object store's https URL to the second one, so the
        // seeder's redirect rules see the real URLs.
        const OBJECT_STORE_HOST = 'objects.example.test';
        const MIB = 1024 * 1024;
        const extraServers = new Set();

        afterEach(async () => {
            for (const extra of extraServers) {
                extra.closeAllConnections();
                await new Promise(resolve => extra.close(resolve));
            }
            extraServers.clear();
        });

        async function startServer(handler) {
            const extra = http.createServer(handler);
            extraServers.add(extra);
            await new Promise(resolve => extra.listen(0, '127.0.0.1', resolve));
            return { port: extra.address().port, url: `http://127.0.0.1:${extra.address().port}` };
        }

        function routeObjectStoreTo(port, seenUrls = []) {
            return (url, init) => {
                seenUrls.push(String(url));
                const target = new URL(String(url));
                return target.hostname === OBJECT_STORE_HOST
                    ? global.fetch(`http://127.0.0.1:${port}${target.pathname}${target.search}`, init)
                    : global.fetch(url, init);
            };
        }

        function seedOptional(repo, baseUrl, extra = {}) {
            const stderrLines = [];
            return seedReleaseAssets({
                repoDir: repo,
                tag: 'v2.3.0',
                baseUrl,
                optional: true,
                helpers: NO_HELPER_MODULES,
                verifyAttestation: PASS_TEST_ATTESTATION,
                env: makeGitEnv(),
                stdout: () => {},
                stderr: message => stderrLines.push(message),
                ...extra,
            }).then(result => ({ result, stderrLines }));
        }

        // Writes `limitBytes` of a body without a Content-Length, or until the client is gone.
        function streamBody(response, stats, { chunkBytes = 16 * 1024, limitBytes = 100 * MIB } = {}) {
            const chunk = Buffer.alloc(chunkBytes, 0x61);
            response.writeHead(200);
            response.on('close', () => {
                stats.clientGone = !response.writableFinished;
            });
            const pump = () => {
                while (!response.destroyed && stats.written < limitBytes) {
                    stats.written += chunk.length;
                    if (!response.write(chunk)) {
                        response.once('drain', pump);
                        return;
                    }
                }
                if (!response.destroyed) {
                    response.end();
                }
            };
            pump();
        }

        function bytesReadFrom(error) {
            return Number(/\((\d+) > \d+\)/.exec(error.message)?.[1]);
        }

        describe('a redirect', () => {
            test('to an HTTPS URL is followed, and what is downloaded there is installed', async () => {
                const libTar = makeUstarArchive([
                    { name: 'dist/lib/lib.js', content: 'export const viaRedirect = 1;\n' },
                    { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1, cacheVersion: 'v1' }) },
                ]);
                const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n`;
                const objectStore = await startServer((req, res) => {
                    const payload = { '/v2.3.0/SHA256SUMS': sums, '/v2.3.0/sillybunny-prebuilt-lib.tar.gz': libTar }[req.url];
                    res.writeHead(payload === undefined ? 404 : 200);
                    res.end(payload);
                });
                const releaseHost = await startServer((req, res) => {
                    res.writeHead(302, { Location: `https://${OBJECT_STORE_HOST}${req.url}` });
                    res.end();
                });
                const repo = createReleaseRepo('redirect-https', '2.3.0');
                const seenUrls = [];

                const { result, stderrLines } = await seedOptional(repo, releaseHost.url, { fetchImpl: routeObjectStoreTo(objectStore.port, seenUrls) });

                expect(stderrLines).toEqual([]);
                expect(result.seeded).toEqual(['prebuiltLib']);
                expect(fs.readFileSync(path.join(repo, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const viaRedirect = 1;\n');
                expect(seenUrls).toContain(`https://${OBJECT_STORE_HOST}/v2.3.0/SHA256SUMS`);
                expect(seenUrls).toContain(`https://${OBJECT_STORE_HOST}/v2.3.0/sillybunny-prebuilt-lib.tar.gz`);
            });

            test.each([
                ['an absolute http: URL on another server', hitsPort => `http://127.0.0.1:${hitsPort}/v2.3.0/SHA256SUMS`, 'absolute-http'],
                ['a relative URL on the same plain-http server', () => '/elsewhere/SHA256SUMS', 'relative'],
                ['an ftp: URL', () => 'ftp://127.0.0.1/v2.3.0/SHA256SUMS', 'ftp'],
            ])('to %s is refused, nothing is installed, and the launch can go on', async (_label, location, id) => {
                const hits = [];
                const target = await startServer((req, res) => {
                    hits.push(req.url);
                    res.writeHead(200);
                    res.end('# nothing\n');
                });
                const releaseHost = await startServer((req, res) => {
                    res.writeHead(302, { Location: location(target.port) });
                    res.end();
                });
                const repo = createReleaseRepo(`redirect-refused-${id}`, '2.3.0');

                const { result, stderrLines } = await seedOptional(repo, releaseHost.url);

                expect(result).toEqual({ ok: true, seeded: [], skipped: ['error'] });
                expect(stderrLines).toHaveLength(1);
                expect(stderrLines[0]).toMatch(/redirect/i);
                expect(hits).toEqual([]);
                // Not a release without assets: nothing is remembered, and nothing was written.
                expect(fs.existsSync(path.join(repo, 'dist'))).toBe(false);

                const explicit = await seedReleaseAssets({
                    repoDir: repo,
                    tag: 'v2.3.0',
                    baseUrl: releaseHost.url,
                    helpers: NO_HELPER_MODULES,
                    verifyAttestation: PASS_TEST_ATTESTATION,
                    env: makeGitEnv(),
                    stdout: () => {},
                    stderr: () => {},
                });
                expect(explicit.ok).toBe(false);
            });

            test('without a usable Location is refused', async () => {
                const releaseHost = await startServer((req, res) => {
                    res.writeHead(302);
                    res.end();
                });

                await expect(fetchBufferWithLimit(`${releaseHost.url}/x`)).rejects.toThrow(/redirect/i);
            });

            // A chain of `hops` redirects that ends in a 200. Every hop after the first goes to the HTTPS object store.
            async function startChain(hops) {
                const requested = [];
                const chain = await startServer((req, res) => {
                    requested.push(req.url);
                    const step = Number(req.url.split('/').pop());
                    if (step < hops) {
                        res.writeHead(302, { Location: `https://${OBJECT_STORE_HOST}/chain/${step + 1}` });
                        res.end();
                        return;
                    }
                    res.writeHead(200);
                    res.end('arrived');
                });
                const attempt = fetchBufferWithLimit(`${chain.url}/chain/0`, { fetchImpl: routeObjectStoreTo(chain.port) });
                return { attempt, requested };
            }

            test('as many hops as the limit allows are followed', async () => {
                const { attempt, requested } = await startChain(MAX_REDIRECT_HOPS);

                expect((await attempt).toString()).toBe('arrived');
                expect(requested).toHaveLength(MAX_REDIRECT_HOPS + 1);
            });

            test('one hop more than the limit is refused, and the chain is not followed further', async () => {
                const { attempt, requested } = await startChain(MAX_REDIRECT_HOPS + 1);

                await expect(attempt).rejects.toThrow(/Too many redirects/);
                expect(requested).toHaveLength(MAX_REDIRECT_HOPS + 1);
            });
        });

        describe('a download over the size limit', () => {
            test('is refused from its Content-Length, before the body is read, and the request is dropped', async () => {
                const stats = { clientGone: false };
                const lying = await startServer((req, res) => {
                    res.on('close', () => {
                        stats.clientGone = true;
                    });
                    res.writeHead(200, { 'Content-Length': String(10 * MIB) });
                    res.write('only the start of it');
                });

                await expect(fetchBufferWithLimit(`${lying.url}/big`, { maxBytes: MIB })).rejects.toThrow(/exceeded maximum allowed size \(10485760 > 1048576\)/);
                for (let wait = 0; wait < 100 && !stats.clientGone; wait += 1) {
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
                expect(stats.clientGone).toBe(true);
            });

            test('without a Content-Length is cut off at the limit, with the bytes read counted and the request dropped', async () => {
                const stats = { written: 0, clientGone: false };
                const endless = await startServer((req, res) => streamBody(res, stats));
                const cap = 256 * 1024;

                const error = await fetchBufferWithLimit(`${endless.url}/big`, { maxBytes: cap }).catch(caught => caught);

                expect(error).toBeInstanceOf(Error);
                expect(error.message).toMatch(/exceeded maximum allowed size/);
                // The read stops with the chunk that crosses the limit.
                expect(bytesReadFrom(error)).toBeGreaterThan(cap);
                expect(bytesReadFrom(error)).toBeLessThanOrEqual(cap + MIB);
                for (let wait = 0; wait < 100 && !stats.clientGone; wait += 1) {
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
                expect(stats.clientGone).toBe(true);
                // Socket buffers hold some of what the server wrote, but not the whole of an endless body.
                expect(stats.written).toBeLessThan(40 * MIB);
            });

            test('that is exactly the limit is accepted', async () => {
                const exact = await startServer((req, res) => {
                    res.writeHead(200);
                    res.write(Buffer.alloc(100 * 1024, 0x62));
                    res.end(Buffer.alloc(28 * 1024, 0x62));
                });

                const body = await fetchBufferWithLimit(`${exact.url}/exact`, { maxBytes: 128 * 1024 });

                expect(body).toHaveLength(128 * 1024);
            });

            test('is refused for SHA256SUMS at its 64 KiB limit, and nothing is remembered about the release', async () => {
                const stats = { written: 0, clientGone: false };
                const endless = await startServer((req, res) => streamBody(res, stats));
                const repo = createReleaseRepo('sums-over-limit', '2.3.0');

                expect(MAX_CHECKSUMS_BYTES).toBe(64 * 1024);
                const { result, stderrLines } = await seedOptional(repo, endless.url);

                expect(result).toEqual({ ok: true, seeded: [], skipped: ['error'] });
                expect(stderrLines).toHaveLength(1);
                expect(stderrLines[0]).toContain('exceeded maximum allowed size');
                expect(stderrLines[0]).toContain(`> ${MAX_CHECKSUMS_BYTES})`);
                expect(bytesReadFrom(new Error(stderrLines[0]))).toBeLessThanOrEqual(MAX_CHECKSUMS_BYTES + MIB);
                expect(fs.existsSync(path.join(repo, 'dist'))).toBe(false);
                expect(stats.written).toBeLessThan(40 * MIB);
            });

            test('is refused for a tarball from its Content-Length, and nothing is installed', async () => {
                const sums = `${sha256Hex('whatever')}  sillybunny-prebuilt-lib.tar.gz\n`;
                const declared = 64 * MIB + 1;
                const host = await startServer((req, res) => {
                    if (req.url.endsWith('/SHA256SUMS')) {
                        res.writeHead(200);
                        res.end(sums);
                        return;
                    }
                    if (!req.url.endsWith('/sillybunny-prebuilt-lib.tar.gz')) {
                        res.writeHead(404);
                        res.end();
                        return;
                    }
                    res.writeHead(200, { 'Content-Length': String(declared) });
                    res.write('the start of a tarball that never comes');
                });
                const repo = createReleaseRepo('tarball-declared-size', '2.3.0');

                const { result, stderrLines } = await seedOptional(repo, host.url);

                expect(result).toEqual({ ok: true, seeded: [], skipped: ['error'] });
                expect(stderrLines).toHaveLength(1);
                expect(stderrLines[0]).toContain(`(${declared} > ${64 * MIB})`);
                expect(fs.existsSync(path.join(repo, 'dist', 'lib'))).toBe(false);
            });

            test('is cut off for a tarball at 64 MiB when it has no Content-Length', async () => {
                const sums = `${sha256Hex('whatever')}  sillybunny-prebuilt-lib.tar.gz\n`;
                const stats = { written: 0, clientGone: false };
                const host = await startServer((req, res) => {
                    if (req.url.endsWith('/SHA256SUMS')) {
                        res.writeHead(200);
                        res.end(sums);
                        return;
                    }
                    if (!req.url.endsWith('/sillybunny-prebuilt-lib.tar.gz')) {
                        res.writeHead(404);
                        res.end();
                        return;
                    }
                    streamBody(res, stats, { chunkBytes: 64 * 1024, limitBytes: 150 * MIB });
                });
                const repo = createReleaseRepo('tarball-chunked', '2.3.0');

                const { result, stderrLines } = await seedOptional(repo, host.url, { timeoutMs: 60_000, deadlineMs: 0 });

                expect(result).toEqual({ ok: true, seeded: [], skipped: ['error'] });
                expect(stderrLines).toHaveLength(1);
                expect(bytesReadFrom(new Error(stderrLines[0]))).toBeGreaterThan(64 * MIB);
                expect(bytesReadFrom(new Error(stderrLines[0]))).toBeLessThanOrEqual(65 * MIB);
                expect(stats.written).toBeLessThan(100 * MIB);
                expect(fs.existsSync(path.join(repo, 'dist', 'lib'))).toBe(false);
            }, 30_000);
        });
    });

    describe('when the helper modules are present, the seeder validates what it unpacks', () => {
        const hashOfPackageJson = (rootDir, prefix) => sha256Hex(`${prefix}${fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')}`);

        // Same contract as src/prebuilt-lib.js and src/frontend-assets.js; the inputs hash depends on the checkout's package.json.
        function makeHelperModules() {
            const stampCalls = [];
            const modules = {
                prebuiltLib: {
                    computePublicLibInputsHash: ({ rootDir }) => hashOfPackageJson(rootDir, 'lib:'),
                    readPrebuiltPublicLibManifest: (dir) => {
                        try {
                            const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'lib.manifest.json'), 'utf8'));
                            return typeof manifest.inputsHash === 'string' ? manifest : null;
                        } catch {
                            return null;
                        }
                    },
                },
                frontendAssets: {
                    computeFrontendInputsHash: ({ repoRoot }) => hashOfPackageJson(repoRoot, 'frontend:'),
                    writeFrontendInputsStamp: (hash, options) => {
                        stampCalls.push({ hash, ...options });
                        return true;
                    },
                },
            };
            return { modules, stampCalls };
        }

        function makeTarballs({ libHash, frontendHash, marker = 'v1' }) {
            const libTar = makeUstarArchive([
                { name: 'dist/lib/lib.js', content: `export const marker = '${marker}';\n` },
                { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1, cacheVersion: 'c', inputsHash: libHash }) },
            ]);
            const frontendTar = makeUstarArchive([
                { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2, inputsHash: frontendHash }) },
                { name: 'dist/frontend/app-0123456789ab.js', content: `export const marker = '${marker}';\n` },
            ]);
            const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`;
            return { libTar, frontendTar, sums };
        }

        function serveTarballs(tarballs, requestedUrls) {
            return listen((req, res) => {
                requestedUrls.push(req.url);
                const body = {
                    SHA256SUMS: tarballs.sums,
                    'sillybunny-prebuilt-lib.tar.gz': tarballs.libTar,
                    'sillybunny-frontend-assets.tar.gz': tarballs.frontendTar,
                }[req.url.split('/').pop()];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });
        }

        function seedWith(repo, baseUrl, modules, extra = {}) {
            const stderrLines = [];
            const promise = seedReleaseAssets({
                repoDir: repo,
                tag: 'v2.6.0',
                baseUrl,
                optional: true,
                helpers: modules,
                verifyAttestation: PASS_TEST_ATTESTATION,
                env: makeGitEnv(),
                stdout: () => {},
                stderr: message => stderrLines.push(message),
                ...extra,
            });
            return promise.then(result => ({ result, stderrLines }));
        }

        test('tarballs that fit the checkout are installed and stamped, and the next run asks for nothing', async () => {
            const repo = createReleaseRepo('helpers-valid', '2.6.0');
            const { modules, stampCalls } = makeHelperModules();
            const libHash = modules.prebuiltLib.computePublicLibInputsHash({ rootDir: repo });
            const frontendHash = modules.frontendAssets.computeFrontendInputsHash({ repoRoot: repo });
            const requestedUrls = [];
            const baseUrl = await serveTarballs(makeTarballs({ libHash, frontendHash }), requestedUrls);

            const first = await seedWith(repo, baseUrl, modules);
            expect(first.result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
            expect(first.stderrLines).toEqual([]);
            expect(fs.readFileSync(path.join(repo, 'dist', 'lib', 'lib.js'), 'utf8')).toContain('marker = \'v1\'');
            expect(fs.existsSync(path.join(repo, 'dist', 'frontend', 'app-0123456789ab.js'))).toBe(true);
            expect(fs.readFileSync(path.join(repo, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(git(repo, 'rev-parse', 'HEAD'));
            expect(stampCalls).toEqual([{
                hash: frontendHash,
                distRoot: path.join(repo, 'dist', 'frontend'),
                repoRoot: repo,
                publicRoot: path.join(repo, 'public'),
            }]);

            const requestsAfterFirstRun = requestedUrls.length;
            const second = await seedWith(repo, baseUrl, modules);
            expect(second.result).toEqual({ ok: true, seeded: [], skipped: ['already-fresh'] });
            expect(requestedUrls).toHaveLength(requestsAfterFirstRun);

            // The checkout's build inputs change: the installed files are stale and this release's tarballs no longer fit.
            fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'sillybunny', version: '2.6.0', edited: true }));
            const third = await seedWith(repo, baseUrl, modules);
            expect(third.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(third.stderrLines).toHaveLength(2);
            expect(fs.readFileSync(path.join(repo, 'dist', 'lib', 'lib.js'), 'utf8')).toContain('marker = \'v1\'');
            expect(stampCalls).toHaveLength(1);
        });

        test('tarballs that do not fit the checkout are not installed, not stamped, and reported', async () => {
            const repo = createReleaseRepo('helpers-mismatch', '2.6.0');
            const { modules, stampCalls } = makeHelperModules();
            const requestedUrls = [];
            const baseUrl = await serveTarballs(makeTarballs({ libHash: 'f'.repeat(64), frontendHash: 'e'.repeat(64) }), requestedUrls);

            const optionalRun = await seedWith(repo, baseUrl, modules);
            expect(optionalRun.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(optionalRun.stderrLines).toHaveLength(2);
            expect(optionalRun.stderrLines[0]).toContain('sillybunny-prebuilt-lib.tar.gz does not match this checkout');
            expect(optionalRun.stderrLines[1]).toContain('sillybunny-frontend-assets.tar.gz does not match this checkout');
            expect(fs.existsSync(path.join(repo, 'dist', 'lib'))).toBe(false);
            expect(fs.existsSync(path.join(repo, 'dist', 'frontend'))).toBe(false);
            expect(fs.existsSync(path.join(repo, 'dist', '.release-assets-head'))).toBe(false);
            // A mismatch says something about this checkout, not about the release, so it is not remembered as "no assets".
            expect(fs.existsSync(path.join(repo, 'dist', '.release-assets-none'))).toBe(false);
            expect(stampCalls).toEqual([]);
            expect(fs.readdirSync(path.join(repo, 'dist')).filter(name => name.endsWith('.tmp'))).toEqual([]);

            const explicitRun = await seedWith(repo, baseUrl, modules, { optional: false });
            expect(explicitRun.result.ok).toBe(false);
            expect(explicitRun.stderrLines[0]).toContain('Failed to seed release assets (v2.6.0)');
        });

        test('incompatible tarballs are not re-downloaded on subsequent optional launches until the checkout or release changes', async () => {
            const repo = createReleaseRepo('helpers-mismatch-remembered', '2.6.0');
            const { modules } = makeHelperModules();
            const incompatibleStampPath = path.join(repo, 'dist', '.release-assets-incompatible.json');

            let activeTarballs = makeTarballs({ libHash: 'f'.repeat(64), frontendHash: 'e'.repeat(64), marker: 'bad' });
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                const body = {
                    SHA256SUMS: activeTarballs.sums,
                    'sillybunny-prebuilt-lib.tar.gz': activeTarballs.libTar,
                    'sillybunny-frontend-assets.tar.gz': activeTarballs.frontendTar,
                }[req.url.split('/').pop()];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });

            let attestCalls = 0;
            const verifyAttestation = () => { attestCalls += 1; };

            const first = await seedWith(repo, baseUrl, modules, { verifyAttestation });
            expect(first.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(first.stderrLines).toHaveLength(2);
            expect(attestCalls).toBe(2);
            expect(fs.existsSync(incompatibleStampPath)).toBe(true);

            const requestsAfterFirst = requestedUrls.length;
            const second = await seedWith(repo, baseUrl, modules, { verifyAttestation });
            expect(second.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(second.stderrLines).toEqual([]);
            expect(requestedUrls).toHaveLength(requestsAfterFirst);
            expect(attestCalls).toBe(2);

            const expiredStamp = JSON.parse(fs.readFileSync(incompatibleStampPath, 'utf8'));
            const staleSec = Math.floor(Date.now() / 1000) - NO_ASSETS_STAMP_TTL_SECONDS;
            expiredStamp.targets.prebuiltLib.recordedAtSec = staleSec;
            expiredStamp.targets.frontendAssets.recordedAtSec = staleSec;
            fs.writeFileSync(incompatibleStampPath, `${JSON.stringify(expiredStamp, null, 2)}\n`, 'utf8');

            const afterTtlUnchanged = await seedWith(repo, baseUrl, modules, { verifyAttestation });
            expect(afterTtlUnchanged.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(afterTtlUnchanged.stderrLines).toEqual([]);
            expect(requestedUrls.slice(requestsAfterFirst)).toEqual(['/v2.6.0/SHA256SUMS']);
            expect(attestCalls).toBe(2);

            const refreshedStamp = JSON.parse(fs.readFileSync(incompatibleStampPath, 'utf8'));
            expect(refreshedStamp.targets.prebuiltLib.recordedAtSec).toBeGreaterThan(staleSec);
            expect(refreshedStamp.targets.frontendAssets.recordedAtSec).toBeGreaterThan(staleSec);
            const requestsAfterRefresh = requestedUrls.length;
            const afterRefresh = await seedWith(repo, baseUrl, modules, { verifyAttestation });
            expect(afterRefresh.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(requestedUrls).toHaveLength(requestsAfterRefresh);

            const matchingLibHash = modules.prebuiltLib.computePublicLibInputsHash({ rootDir: repo });
            const matchingFrontendHash = modules.frontendAssets.computeFrontendInputsHash({ repoRoot: repo });
            activeTarballs = makeTarballs({ libHash: matchingLibHash, frontendHash: matchingFrontendHash, marker: 'fixed' });
            refreshedStamp.targets.prebuiltLib.recordedAtSec = staleSec;
            refreshedStamp.targets.frontendAssets.recordedAtSec = staleSec;
            fs.writeFileSync(incompatibleStampPath, `${JSON.stringify(refreshedStamp, null, 2)}\n`, 'utf8');

            const afterReleaseFix = await seedWith(repo, baseUrl, modules, { verifyAttestation });
            expect(afterReleaseFix.result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
            expect(afterReleaseFix.stderrLines).toEqual([]);
            expect(attestCalls).toBe(4);
            expect(fs.existsSync(incompatibleStampPath)).toBe(false);
            expect(fs.readFileSync(path.join(repo, 'dist', 'lib', 'lib.js'), 'utf8')).toContain('marker = \'fixed\'');
        });

        test('a stale mismatch entry is evicted when SHA256SUMS publishes a new SHA that fails transiently, and a published checksum clears no-assets', async () => {
            const repo = createReleaseRepo('helpers-mismatch-evict-on-new-sha', '2.6.0');
            const { modules } = makeHelperModules();
            const incompatibleStampPath = path.join(repo, 'dist', '.release-assets-incompatible.json');
            const noAssetsPath = path.join(repo, 'dist', '.release-assets-none');
            const matchingLibHash = modules.prebuiltLib.computePublicLibInputsHash({ rootDir: repo });
            const matchingFrontendHash = modules.frontendAssets.computeFrontendInputsHash({ repoRoot: repo });

            const badFrontend = makeTarballs({ libHash: matchingLibHash, frontendHash: 'e'.repeat(64), marker: 'bad' });
            const goodAll = makeTarballs({ libHash: matchingLibHash, frontendHash: matchingFrontendHash, marker: 'good' });
            let phase = 'phase1';
            const baseUrl = await listen((req, res) => {
                const name = req.url.split('/').pop();
                if (phase === 'phase1') {
                    if (name === 'SHA256SUMS') {
                        res.writeHead(200);
                        res.end(`${sha256Hex(badFrontend.frontendTar)}  sillybunny-frontend-assets.tar.gz\n`);
                        return;
                    }
                    if (name === 'sillybunny-frontend-assets.tar.gz') {
                        res.writeHead(200);
                        res.end(badFrontend.frontendTar);
                        return;
                    }
                    res.writeHead(404);
                    res.end();
                    return;
                }
                if (phase === 'phase2') {
                    if (name === 'SHA256SUMS') {
                        res.writeHead(200);
                        res.end(goodAll.sums);
                        return;
                    }
                    if (name === 'sillybunny-prebuilt-lib.tar.gz') {
                        res.writeHead(200);
                        res.end(goodAll.libTar);
                        return;
                    }
                    if (name === 'sillybunny-frontend-assets.tar.gz') {
                        res.writeHead(503);
                        res.end('transient error');
                        return;
                    }
                    res.writeHead(404);
                    res.end();
                    return;
                }
                const body = {
                    SHA256SUMS: goodAll.sums,
                    'sillybunny-prebuilt-lib.tar.gz': goodAll.libTar,
                    'sillybunny-frontend-assets.tar.gz': goodAll.frontendTar,
                }[name];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });

            const run1 = await seedWith(repo, baseUrl, modules);
            expect(run1.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:missing-checksum', 'frontendAssets:mismatch'] });
            expect(fs.existsSync(incompatibleStampPath)).toBe(true);

            fs.writeFileSync(noAssetsPath, `v2.6.0\n${Math.floor(Date.now() / 1000)}\n`, 'utf8');
            phase = 'phase2';
            const explicitRun2 = await seedWith(repo, baseUrl, modules, { optional: false });
            expect(explicitRun2.result.ok).toBe(false);
            expect(fs.existsSync(noAssetsPath)).toBe(false);
            expect(fs.existsSync(incompatibleStampPath)).toBe(false);

            phase = 'phase1';
            fs.rmSync(path.join(repo, 'dist', 'lib'), { recursive: true, force: true });
            const reSeedMismatch = await seedWith(repo, baseUrl, modules);
            expect(reSeedMismatch.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:missing-checksum', 'frontendAssets:mismatch'] });
            expect(fs.existsSync(incompatibleStampPath)).toBe(true);

            phase = 'phase2';
            const run2 = await seedWith(repo, baseUrl, modules);
            expect(run2.result).toEqual({ ok: true, seeded: ['prebuiltLib'], skipped: ['error'] });
            expect(fs.existsSync(incompatibleStampPath)).toBe(false);

            phase = 'phase3';
            const run3 = await seedWith(repo, baseUrl, modules);
            expect(run3.result).toEqual({ ok: true, seeded: ['frontendAssets'], skipped: [] });
            expect(fs.readFileSync(path.join(repo, 'dist', 'frontend', 'app-0123456789ab.js'), 'utf8')).toContain('marker = \'good\'');
        });

        test('a checkout input change retries immediately without waiting for the mismatch TTL', async () => {
            const repo = createReleaseRepo('helpers-mismatch-input-change', '2.6.0');
            const { modules } = makeHelperModules();
            const originalPkg = fs.readFileSync(path.join(repo, 'package.json'), 'utf8');
            const expectedLibHash = modules.prebuiltLib.computePublicLibInputsHash({ rootDir: repo });
            const expectedFrontendHash = modules.frontendAssets.computeFrontendInputsHash({ repoRoot: repo });
            const requestedUrls = [];
            const baseUrl = await serveTarballs(makeTarballs({ libHash: expectedLibHash, frontendHash: expectedFrontendHash, marker: 'clean' }), requestedUrls);

            fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'sillybunny', version: '2.6.0', localEdit: true }));
            const mismatchRun = await seedWith(repo, baseUrl, modules);
            expect(mismatchRun.result).toEqual({ ok: true, seeded: [], skipped: ['prebuiltLib:mismatch', 'frontendAssets:mismatch'] });
            expect(fs.existsSync(path.join(repo, 'dist', '.release-assets-incompatible.json'))).toBe(true);

            fs.writeFileSync(path.join(repo, 'package.json'), originalPkg);
            const recoveredRun = await seedWith(repo, baseUrl, modules);
            expect(recoveredRun.result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
            expect(recoveredRun.stderrLines).toEqual([]);
            expect(fs.existsSync(path.join(repo, 'dist', '.release-assets-incompatible.json'))).toBe(false);
            expect(fs.readFileSync(path.join(repo, 'dist', 'lib', 'lib.js'), 'utf8')).toContain('marker = \'clean\'');
        });

        test('stale crash-leftover extract temp directories are swept during extraction and already-fresh launches', async () => {
            const repo = createReleaseRepo('stale-temp-cleanup', '2.6.0');
            const distDir = path.join(repo, 'dist');
            const libDir = path.join(distDir, 'lib');
            const frontendDir = path.join(distDir, 'frontend');
            fs.mkdirSync(distDir, { recursive: true });

            const deadSeedDir = path.join(distDir, '.lib.seed-99999999-deadbeef.tmp');
            const deadPrevDir = path.join(distDir, '.lib.prev-99999999-cafebabe.tmp');
            const agedLiveDir = path.join(distDir, `.lib.prev-${process.pid}-11223344.tmp`);
            const recentLiveDir = path.join(distDir, `.lib.seed-${process.pid}-55667788.tmp`);
            const unrelatedFile = path.join(distDir, '.lib.prev-99999999-aabbccdd.tmp');
            const linkTarget = path.join(repo, 'outside-link-target');
            const linkedOrphan = path.join(distDir, '.lib.prev-99999999-12345678.tmp');
            for (const dir of [deadSeedDir, deadPrevDir, agedLiveDir, recentLiveDir, linkTarget]) {
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(path.join(dir, 'stale.txt'), 'leftover\n');
            }
            const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
            fs.utimesSync(agedLiveDir, thirtyMinutesAgo, thirtyMinutesAgo);
            fs.writeFileSync(unrelatedFile, 'not a dir\n');
            fs.symlinkSync(linkTarget, linkedOrphan, process.platform === 'win32' ? 'junction' : 'dir');

            const libTar = makeUstarArchive([
                { name: 'dist/lib/lib.js', content: 'export const ok = 1;\n' },
                { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
            ]);
            extractSafeTarGz(libTar, { expectedPrefix: 'dist/lib', destDir: libDir });

            expect(fs.existsSync(deadSeedDir)).toBe(false);
            expect(fs.existsSync(deadPrevDir)).toBe(false);
            expect(fs.existsSync(agedLiveDir)).toBe(false);
            expect(fs.existsSync(recentLiveDir)).toBe(true);
            expect(fs.existsSync(unrelatedFile)).toBe(true);
            expect(fs.existsSync(linkedOrphan)).toBe(true);
            expect(fs.existsSync(path.join(linkTarget, 'stale.txt'))).toBe(true);

            const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
            fs.utimesSync(libDir, twoHoursAgo, twoHoursAgo);
            let backupMtimeMs = 0;
            const originalRenameSync = fs.renameSync;
            const renameSpy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
                originalRenameSync(from, to);
                if (from === libDir) {
                    backupMtimeMs = fs.lstatSync(to).mtimeMs;
                }
            });
            try {
                extractSafeTarGz(libTar, { expectedPrefix: 'dist/lib', destDir: libDir });
            } finally {
                renameSpy.mockRestore();
            }
            expect(Date.now() - backupMtimeMs).toBeLessThan(60_000);

            fs.mkdirSync(frontendDir, { recursive: true });
            fs.writeFileSync(path.join(frontendDir, 'asset-manifest.json'), JSON.stringify({ schemaVersion: 2 }));
            fs.writeFileSync(path.join(distDir, '.release-assets-head'), `${git(repo, 'rev-parse', 'HEAD')}\n`);
            const postSwapOrphan = path.join(distDir, '.frontend.prev-99999999-feedface.tmp');
            fs.mkdirSync(postSwapOrphan, { recursive: true });
            fs.writeFileSync(path.join(postSwapOrphan, 'old.js'), 'old\n');

            const freshRun = await seedReleaseAssets({
                repoDir: repo,
                tag: 'v2.6.0',
                optional: true,
                helpers: NO_HELPER_MODULES,
                verifyAttestation: PASS_TEST_ATTESTATION,
                env: makeGitEnv(),
                stdout: () => {},
                stderr: () => {},
            });
            expect(freshRun).toEqual({ ok: true, seeded: [], skipped: ['already-fresh'] });
            expect(fs.existsSync(postSwapOrphan)).toBe(false);
        });

        test('a tarball that fits is installed even when the other one does not', async () => {
            const repo = createReleaseRepo('helpers-partial', '2.6.0');
            const { modules, stampCalls } = makeHelperModules();
            const libHash = modules.prebuiltLib.computePublicLibInputsHash({ rootDir: repo });
            const requestedUrls = [];
            const baseUrl = await serveTarballs(makeTarballs({ libHash, frontendHash: 'e'.repeat(64) }), requestedUrls);

            const { result, stderrLines } = await seedWith(repo, baseUrl, modules);
            expect(result).toEqual({ ok: true, seeded: ['prebuiltLib'], skipped: ['frontendAssets:mismatch'] });
            expect(stderrLines).toHaveLength(1);
            expect(fs.existsSync(path.join(repo, 'dist', 'lib', 'lib.js'))).toBe(true);
            expect(fs.existsSync(path.join(repo, 'dist', 'frontend'))).toBe(false);
            expect(fs.existsSync(path.join(repo, 'dist', '.release-assets-head'))).toBe(false);
            expect(stampCalls).toEqual([]);

            const requestsAfterFirst = requestedUrls.length;
            const second = await seedWith(repo, baseUrl, modules);
            expect(second.result).toEqual({ ok: true, seeded: [], skipped: ['frontendAssets:mismatch'] });
            expect(second.stderrLines).toEqual([]);
            expect(requestedUrls).toHaveLength(requestsAfterFirst);
        });

        test('a helper module that lacks its functions counts as absent', async () => {
            const repo = createReleaseRepo('helpers-incomplete', '2.6.0');
            const baseUrl = await serveTarballs(makeTarballs({ libHash: 'f'.repeat(64), frontendHash: 'e'.repeat(64) }), []);

            const { result } = await seedWith(repo, baseUrl, { prebuiltLib: {}, frontendAssets: { computeFrontendInputsHash: 'nope' } });
            expect(result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
            expect(fs.readFileSync(path.join(repo, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(git(repo, 'rev-parse', 'HEAD'));
        });

        const realHelpersPresent = fs.existsSync(path.join(repoRoot, 'src', 'prebuilt-lib.js'))
            && fs.readFileSync(path.join(repoRoot, 'src', 'frontend-assets.js'), 'utf8').includes('export function computeFrontendInputsHash');
        const describeWithRealHelpers = realHelpersPresent ? describe : describe.skip;

        describeWithRealHelpers('with the real helper modules next to the script', () => test('matching tarballs are accepted and the others refused', async () => {
            const prebuiltLib = await import('../src/prebuilt-lib.js');
            const frontendAssets = await import('../src/frontend-assets.js');
            const repo = createReleaseRepo('helpers-real', '2.6.0');
            const libJs = Buffer.from('export const bundled = true;\n');
            const buildTarballs = (libHash, frontendHash) => {
                const libTar = makeUstarArchive([
                    { name: 'dist/lib/lib.js', content: libJs },
                    {
                        name: 'dist/lib/lib.manifest.json',
                        content: JSON.stringify({
                            schemaVersion: 1,
                            cacheVersion: 'real',
                            inputsHash: libHash,
                            file: 'lib.js',
                            sha256: sha256Hex(libJs),
                            bundleBytes: libJs.length,
                            webpackVersion: '5.0.0',
                            builtWithNode: true,
                        }),
                    },
                ]);
                const frontendTar = makeUstarArchive([
                    { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2, inputsHash: frontendHash }) },
                ]);
                return {
                    libTar,
                    frontendTar,
                    sums: `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`,
                };
            };

            const libHash = prebuiltLib.computePublicLibInputsHash({ rootDir: repo });
            const frontendHash = frontendAssets.computeFrontendInputsHash({ repoRoot: repo, publicRoot: path.join(repo, 'public') });
            const requestedUrls = [];
            const matching = buildTarballs(libHash, frontendHash);
            const baseUrl = await serveTarballs(matching, requestedUrls);

            // No `helpers` option: the seeder loads the modules that sit next to it.
            const first = await seedWith(repo, baseUrl, undefined);
            expect(first.stderrLines).toEqual([]);
            expect(first.result).toEqual({ ok: true, seeded: ['prebuiltLib', 'frontendAssets'], skipped: [] });
            expect(fs.readFileSync(path.join(repo, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(git(repo, 'rev-parse', 'HEAD'));
            const inputsStamp = JSON.parse(fs.readFileSync(path.join(repo, 'dist', 'frontend', frontendAssets.FRONTEND_INPUTS_STAMP_FILE), 'utf8'));
            expect(inputsStamp.inputsHash).toBe(frontendHash);

            const requestsAfterFirstRun = requestedUrls.length;
            expect((await seedWith(repo, baseUrl, undefined)).result.skipped).toEqual(['already-fresh']);
            expect(requestedUrls).toHaveLength(requestsAfterFirstRun);

            await new Promise(resolve => server.close(resolve));
            server = null;
            const otherRepo = createReleaseRepo('helpers-real-mismatch', '2.6.1');
            const mismatching = buildTarballs('f'.repeat(64), 'e'.repeat(64));
            const mismatchUrl = await listen((req, res) => {
                const name = req.url.split('/').pop();
                const body = { SHA256SUMS: mismatching.sums, 'sillybunny-prebuilt-lib.tar.gz': mismatching.libTar, 'sillybunny-frontend-assets.tar.gz': mismatching.frontendTar }[name];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });
            const refused = await seedWith(otherRepo, mismatchUrl, undefined, { tag: 'v2.6.1' });
            expect(refused.result.seeded).toEqual([]);
            expect(refused.stderrLines).toHaveLength(2);
            expect(fs.existsSync(path.join(otherRepo, 'dist', 'lib'))).toBe(false);
            expect(fs.existsSync(path.join(otherRepo, 'dist', '.release-assets-head'))).toBe(false);
        }));
    });

    describe('updaters on a release checkout whose release has no tarballs', () => {
        // Modules with the contract of src/prebuilt-lib.js and src/frontend-assets.js, placed where the seeder imports them from.
        const FAKE_PREBUILT_LIB_MODULE = `import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export function computePublicLibInputsHash({ rootDir }) {
    return crypto.createHash('sha256').update('lib:' + fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).digest('hex');
}
export function readPrebuiltPublicLibManifest(dir) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'lib.manifest.json'), 'utf8')); } catch { return null; }
}
`;
        const FAKE_FRONTEND_ASSETS_MODULE = `import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export function computeFrontendInputsHash({ repoRoot }) {
    return crypto.createHash('sha256').update('frontend:' + fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).digest('hex');
}
export function writeFrontendInputsStamp(hash, { distRoot }) {
    fs.writeFileSync(path.join(distRoot, '.inputs-stamp.json'), JSON.stringify({ inputsHash: hash }));
    return true;
}
`;

        function createReleaseClone(name, version, { withHelperModules = false } = {}) {
            const workParent = path.join(tempDir, name);
            const remoteDir = path.join(workParent, 'remote.git');
            const upstreamDir = path.join(workParent, 'upstream');
            const cloneDir = path.join(workParent, 'clone');
            fs.mkdirSync(workParent, { recursive: true });

            git(workParent, 'init', '--quiet', '--bare', '--initial-branch=release', remoteDir);
            git(workParent, 'init', '--quiet', '--initial-branch=release', upstreamDir);
            fs.mkdirSync(path.join(upstreamDir, 'scripts'), { recursive: true });
            installTestSeeder(path.join(upstreamDir, 'scripts'));
            fs.copyFileSync(path.join(repoRoot, 'scripts', 'self-update.sh'), path.join(upstreamDir, 'scripts', 'self-update.sh'));
            fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'sillybunny', type: 'module', version }));
            fs.writeFileSync(path.join(upstreamDir, '.gitignore'), '/dist\n');
            if (withHelperModules) {
                fs.mkdirSync(path.join(upstreamDir, 'src'), { recursive: true });
                fs.writeFileSync(path.join(upstreamDir, 'src', 'prebuilt-lib.js'), FAKE_PREBUILT_LIB_MODULE);
                fs.writeFileSync(path.join(upstreamDir, 'src', 'frontend-assets.js'), FAKE_FRONTEND_ASSETS_MODULE);
            }
            git(upstreamDir, 'add', '-A');
            git(upstreamDir, 'commit', '--quiet', '-m', `v${version}`);
            git(upstreamDir, 'remote', 'add', 'origin', remoteDir);
            git(upstreamDir, 'push', '--quiet', '-u', 'origin', 'release');
            git(workParent, 'clone', '--quiet', '--branch', 'release', remoteDir, cloneDir);
            return cloneDir;
        }

        // The test's own HTTP server answers from this process, so the updater has to run asynchronously.
        function runUpdater(kind, cloneDir, baseUrl) {
            const [command, args] = kind === 'js'
                ? [process.execPath, [path.join(repoRoot, 'scripts', 'self-update.js'), '--optional', '--repo', cloneDir]]
                : ['bash', [path.join(cloneDir, 'scripts', 'self-update.sh'), '--optional']];
            return new Promise((resolve, reject) => {
                const startedAt = Date.now();
                const child = spawn(command, args, {
                    cwd: cloneDir,
                    env: makeGitEnv({ SILLYBUNNY_RELEASE_ASSET_BASE_URL: baseUrl }),
                    windowsHide: true,
                });
                let stdout = '';
                let stderr = '';
                child.stdout.setEncoding('utf8');
                child.stderr.setEncoding('utf8');
                child.stdout.on('data', chunk => { stdout += chunk; });
                child.stderr.on('data', chunk => { stderr += chunk; });
                child.on('error', reject);
                child.on('close', status => resolve({ status, stdout, stderr, elapsedMs: Date.now() - startedAt }));
            });
        }

        // Windows skips the shell updater because bash rejects native Windows drive paths.
        const updaterKinds = process.platform === 'win32' ? [['js']] : [['js'], ['sh']];

        test.each(updaterKinds)('self-update.%s asks for the tarballs once per release and says nothing on the 404', async (kind) => {
            const cloneDir = createReleaseClone(`release-clone-404-${kind}`, '2.4.0');
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                res.writeHead(404);
                res.end('not found');
            });

            const firstLaunch = await runUpdater(kind, cloneDir, baseUrl);
            expect(firstLaunch.status).toBe(0);
            expect(firstLaunch.stdout).toContain('SillyBunny is already up to date.');
            expect(firstLaunch.stderr).toBe('');

            // From here on the updater must not even start the seeder.
            const marker = path.join(cloneDir, 'seeder-was-started');
            const seedScript = path.join(cloneDir, 'scripts', 'seed-release-assets.js');
            git(cloneDir, 'update-index', '--skip-worktree', 'scripts/seed-release-assets.js');
            fs.writeFileSync(seedScript, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'started');\n`);

            for (let launch = 0; launch < 2; launch += 1) {
                const result = await runUpdater(kind, cloneDir, baseUrl);
                expect(result.status).toBe(0);
                expect(result.stdout).toContain('SillyBunny is already up to date.');
                expect(result.stderr).toBe('');
            }
            expect(fs.existsSync(marker)).toBe(false);
            expect(requestedUrls).toEqual(['/v2.4.0/SHA256SUMS']);
        });

        test.each(updaterKinds)('self-update.%s re-runs the seeder on legacy 1-line, future-dated, and expired .release-assets-none stamps', async (kind) => {
            const cloneDir = createReleaseClone(`release-clone-ttl-${kind}`, '2.4.0');
            const libTar = makeUstarArchive([
                { name: 'dist/lib/lib.js', content: 'export const late = 1;\n' },
                { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
            ]);
            const frontendTar = makeUstarArchive([
                { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2 }) },
            ]);
            const sums = `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`;

            let published = false;
            const requestedUrls = [];
            const baseUrl = await listen((req, res) => {
                requestedUrls.push(req.url);
                if (!published) {
                    res.writeHead(404);
                    res.end('not found');
                    return;
                }
                const payload = {
                    '/v2.4.0/SHA256SUMS': sums,
                    '/v2.4.0/sillybunny-prebuilt-lib.tar.gz': libTar,
                    '/v2.4.0/sillybunny-frontend-assets.tar.gz': frontendTar,
                }[req.url];
                res.writeHead(payload === undefined ? 404 : 200);
                res.end(payload);
            });

            const stampPath = path.join(cloneDir, 'dist', '.release-assets-none');
            const first = await runUpdater(kind, cloneDir, baseUrl);
            expect(first.status).toBe(0);
            expect(first.stderr).toBe('');
            expect(requestedUrls).toEqual(['/v2.4.0/SHA256SUMS']);

            fs.writeFileSync(stampPath, 'v2.4.0\n', 'utf8');
            expect((await runUpdater(kind, cloneDir, baseUrl)).status).toBe(0);
            expect(requestedUrls).toHaveLength(2);

            const nowSec = Math.floor(Date.now() / 1000);
            fs.writeFileSync(stampPath, `v2.4.0\n${nowSec + 600}\n`, 'utf8');
            expect((await runUpdater(kind, cloneDir, baseUrl)).status).toBe(0);
            expect(requestedUrls).toHaveLength(3);

            published = true;
            const expiredSec = nowSec - NO_ASSETS_STAMP_TTL_SECONDS;
            fs.writeFileSync(stampPath, `v2.4.0\n${expiredSec}\n`, 'utf8');

            const recovered = await runUpdater(kind, cloneDir, baseUrl);
            expect(recovered.status).toBe(0);
            expect(recovered.stderr).toBe('');
            expect(recovered.stdout).toContain('Seeded release asset sillybunny-prebuilt-lib.tar.gz (v2.4.0).');
            expect(fs.existsSync(stampPath)).toBe(false);
            expect(fs.existsSync(path.join(cloneDir, 'dist', 'lib', 'lib.js'))).toBe(true);
        }, 20_000);

        describe.each(updaterKinds)('self-update.%s with helper modules in src/', (kind) => {
            const hashOf = (cloneDir, prefix) => sha256Hex(`${prefix}${fs.readFileSync(path.join(cloneDir, 'package.json'), 'utf8')}`);
            const tarballsFor = (libHash, frontendHash) => {
                const libTar = makeUstarArchive([
                    { name: 'dist/lib/lib.js', content: 'export const bundled = true;\n' },
                    { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ inputsHash: libHash }) },
                ]);
                const frontendTar = makeUstarArchive([
                    { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ inputsHash: frontendHash }) },
                ]);
                return { libTar, frontendTar };
            };
            const serve = ({ libTar, frontendTar }) => listen((req, res) => {
                const body = {
                    SHA256SUMS: `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz\n${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz\n`,
                    'sillybunny-prebuilt-lib.tar.gz': libTar,
                    'sillybunny-frontend-assets.tar.gz': frontendTar,
                }[req.url.split('/').pop()];
                res.writeHead(body === undefined ? 404 : 200);
                res.end(body);
            });

            test('installs and stamps tarballs that fit the checkout', async () => {
                const cloneDir = createReleaseClone(`release-clone-helpers-ok-${kind}`, '2.6.0', { withHelperModules: true });
                const baseUrl = await serve(tarballsFor(hashOf(cloneDir, 'lib:'), hashOf(cloneDir, 'frontend:')));

                const result = await runUpdater(kind, cloneDir, baseUrl);
                expect(result.status).toBe(0);
                expect(result.stderr).toBe('');
                expect(result.stdout).toContain('Seeded release asset sillybunny-prebuilt-lib.tar.gz (v2.6.0).');
                expect(result.stdout).toContain('Seeded release asset sillybunny-frontend-assets.tar.gz (v2.6.0).');
                expect(fs.existsSync(path.join(cloneDir, 'dist', 'lib', 'lib.js'))).toBe(true);
                expect(JSON.parse(fs.readFileSync(path.join(cloneDir, 'dist', 'frontend', '.inputs-stamp.json'), 'utf8')).inputsHash).toBe(hashOf(cloneDir, 'frontend:'));
                expect(fs.readFileSync(path.join(cloneDir, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(git(cloneDir, 'rev-parse', 'HEAD'));
            });

            test('does not install tarballs that fail validation, says so, and lets the launch go on', async () => {
                const cloneDir = createReleaseClone(`release-clone-helpers-bad-${kind}`, '2.6.0', { withHelperModules: true });
                const baseUrl = await serve(tarballsFor('f'.repeat(64), 'e'.repeat(64)));

                const result = await runUpdater(kind, cloneDir, baseUrl);
                expect(result.status).toBe(0);
                expect(result.stdout).toContain('SillyBunny is already up to date.');
                expect(result.stdout).not.toContain('Seeded release asset');
                expect(result.stderr.trim().split('\n')).toEqual([
                    'Skipping release asset seed (v2.6.0): sillybunny-prebuilt-lib.tar.gz does not match this checkout and was not installed.',
                    'Skipping release asset seed (v2.6.0): sillybunny-frontend-assets.tar.gz does not match this checkout and was not installed.',
                ]);
                expect(fs.existsSync(path.join(cloneDir, 'dist', 'lib'))).toBe(false);
                expect(fs.existsSync(path.join(cloneDir, 'dist', 'frontend'))).toBe(false);
                expect(fs.existsSync(path.join(cloneDir, 'dist', '.release-assets-head'))).toBe(false);
            });
        });

        test('both updaters stop waiting for a server that never answers within the seed deadline', async () => {
            const clones = updaterKinds.map(([kind]) => ({
                kind,
                cloneDir: createReleaseClone(`release-clone-stall-${kind}`, '2.5.0'),
            }));
            const baseUrl = await listen(() => {});

            const results = await Promise.all(
                clones.map(({ kind, cloneDir }) => runUpdater(kind, cloneDir, baseUrl)),
            );
            server.closeAllConnections();

            for (const result of results) {
                expect(result.status).toBe(0);
                expect(result.stderr).toContain('Skipping release asset seed (v2.5.0): Timed out');
                // A request timeout of 15 s per request, up to three requests, was the limit before.
                expect(result.elapsedMs).toBeLessThan(12_000);
            }
            for (const { cloneDir } of clones) {
                expect(fs.existsSync(path.join(cloneDir, 'dist', '.release-assets-none'))).toBe(false);
            }
        }, 30_000);
    });

    test('self-update.js resolves package.json release tag after --no-tags pull and seeds release assets', async () => {
        const workParent = path.join(tempDir, 'self-update-seed');
        const remoteDir = path.join(workParent, 'remote.git');
        const upstreamDir = path.join(workParent, 'upstream');
        const cloneDir = path.join(workParent, 'clone');
        fs.mkdirSync(workParent, { recursive: true });

        git(workParent, 'init', '--quiet', '--bare', '--initial-branch=release', remoteDir);
        git(workParent, 'init', '--quiet', '--initial-branch=release', upstreamDir);
        fs.mkdirSync(path.join(upstreamDir, 'scripts'), { recursive: true });
        installTestSeeder(path.join(upstreamDir, 'scripts'));
        fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'sillybunny', type: 'module', version: '2.1.0' }));
        git(upstreamDir, 'add', 'package.json', 'scripts/seed-release-assets.js', 'scripts/seed-release-assets.real.js');
        git(upstreamDir, 'commit', '--quiet', '-m', 'v2.1.0');
        git(upstreamDir, 'remote', 'add', 'origin', remoteDir);
        git(upstreamDir, 'push', '--quiet', '-u', 'origin', 'release');
        git(workParent, 'clone', '--quiet', '--branch', 'release', remoteDir, cloneDir);

        // Advance upstream to 2.1.1 without pushing any tag locally.
        fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'sillybunny', type: 'module', version: '2.1.1' }));
        git(upstreamDir, 'add', 'package.json');
        git(upstreamDir, 'commit', '--quiet', '-m', 'v2.1.1');
        git(upstreamDir, 'push', '--quiet', 'origin', 'release');
        const expectedHead = git(upstreamDir, 'rev-parse', 'HEAD');

        const libTar = makeUstarArchive([
            { name: 'dist/lib/lib.js', content: 'export const updated = "2.1.1";\n' },
            { name: 'dist/lib/lib.manifest.json', content: JSON.stringify({ schemaVersion: 1 }) },
        ]);
        const frontendTar = makeUstarArchive([
            { name: 'dist/frontend/asset-manifest.json', content: JSON.stringify({ schemaVersion: 2 }) },
        ]);
        const sums = [
            `${sha256Hex(libTar)}  sillybunny-prebuilt-lib.tar.gz`,
            `${sha256Hex(frontendTar)}  sillybunny-frontend-assets.tar.gz`,
        ].join('\n') + '\n';

        server = http.createServer((req, res) => {
            if (req.url === '/v2.1.1/SHA256SUMS') {
                res.writeHead(200);
                res.end(sums);
                return;
            }
            if (req.url === '/v2.1.1/sillybunny-prebuilt-lib.tar.gz') {
                res.writeHead(200);
                res.end(libTar);
                return;
            }
            if (req.url === '/v2.1.1/sillybunny-frontend-assets.tar.gz') {
                res.writeHead(200);
                res.end(frontendTar);
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        const selfUpdateScript = path.join(repoRoot, 'scripts', 'self-update.js');
        const result = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [selfUpdateScript, '--optional', '--repo', cloneDir], {
                cwd: cloneDir,
                env: makeGitEnv({ SILLYBUNNY_RELEASE_ASSET_BASE_URL: baseUrl }),
                windowsHide: true,
            });
            let stdout = '';
            let stderr = '';
            child.stdout.setEncoding('utf8');
            child.stderr.setEncoding('utf8');
            child.stdout.on('data', chunk => { stdout += chunk; });
            child.stderr.on('data', chunk => { stderr += chunk; });
            child.on('error', reject);
            child.on('close', status => resolve({ status, stdout, stderr }));
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Updated SillyBunny from ');
        expect(result.stdout).toContain('Seeded release asset sillybunny-prebuilt-lib.tar.gz (v2.1.1).');
        expect(fs.readFileSync(path.join(cloneDir, 'dist', 'lib', 'lib.js'), 'utf8')).toBe('export const updated = "2.1.1";\n');
        expect(fs.readFileSync(path.join(cloneDir, 'dist', '.release-assets-head'), 'utf8').trim()).toBe(expectedHead);
    });
});
