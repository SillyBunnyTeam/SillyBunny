import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('Dockerfile and docker-entrypoint prebuilt asset build', () => {
    let tempDir = '';

    beforeAll(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-pr12-seeder-'));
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

        // Zero non-node:* static imports so the seeder works standalone when the helper modules are absent.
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
});
