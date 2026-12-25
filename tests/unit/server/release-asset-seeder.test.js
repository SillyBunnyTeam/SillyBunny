import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    MAX_CHECKSUMS_BYTES,
    MAX_REDIRECT_HOPS,
    NO_ASSETS_STAMP_TTL_SECONDS,
    extractSafeTarGz,
    fetchBufferWithLimit,
    parseSha256Sums,
    seedReleaseAssets,
} from '../../../scripts/seed-release-assets.js';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';
import { makeUstarArchive, sha256Hex } from '../../support/helpers/release-tarball-fixtures.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// src/prebuilt-lib.js and src/frontend-assets.js only exist once the prebuilt-lib and frontend-asset builds are
// merged, and a seeder that finds them validates what it unpacks. Tests pin the world they test with these.
const NO_HELPER_MODULES = Object.freeze({ prebuiltLib: null, frontendAssets: null });
// Synthetic local tarballs in this suite have no Sigstore provenance, so bypass attestation checks here.
const PASS_TEST_ATTESTATION = () => {};

describe('release tarball seeder', () => {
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
            const prebuiltLib = await import('../../../src/prebuilt-lib.js');
            const frontendAssets = await import('../../../src/frontend-assets.js');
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
});
