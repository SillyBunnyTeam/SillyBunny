import { afterAll, afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NO_ASSETS_STAMP_TTL_SECONDS } from '../../../scripts/seed-release-assets.js';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';
import { installTestSeeder, makeUstarArchive, sha256Hex } from '../../support/helpers/release-tarball-fixtures.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('self-update release asset seeding', () => {
    let tempDir = '';
    let emptyGitConfigPath = '';
    let server = null;

    function makeGitEnv(extraEnv = {}) {
        return isolatedGitEnv({ GIT_CONFIG_GLOBAL: emptyGitConfigPath, ...extraEnv });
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

    async function listen(handler) {
        server = http.createServer(handler);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        return `http://127.0.0.1:${server.address().port}`;
    }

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
