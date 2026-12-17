import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

import { ATTRIBUTE_INPUTS, EXTRA_INPUTS } from '../../../android/release/inputs-hash.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');

const source = readWorkflow('android-build.yml');
const workflow = parse(source);
const build = workflow.jobs.build;
const release = parse(readWorkflow('release.yml'));
const releaseBuild = release.jobs['android-build'];
const androidRuntime = parse(readWorkflow('android-runtime.yml'));
const stepNamed = (job, name) => job.steps.find(step => step.name === name);
const USES_LINE = /^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*$/;
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describe('android-build.yml', () => {
    test('runs on staging pushes that change an APK input or the workflow, and on manual runs', () => {
        expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
        expect(workflow.on.push.branches).toEqual(['staging']);
        expect(workflow.on.push.paths).toEqual([
            'android/**',
            ...EXTRA_INPUTS,
            ...ATTRIBUTE_INPUTS,
            '.github/workflows/android-build.yml',
        ]);
        expect(workflow.on.workflow_dispatch).toBeNull();
    });

    test('never cancels in-progress runs and separates push runs from manual dispatches', () => {
        expect(workflow.concurrency).toEqual({
            group: 'android-build-${{ github.event_name }}-${{ github.ref }}',
            'cancel-in-progress': false,
        });
    });

    test('has one read-only job guarded against fork pushes, with a time limit and no secrets, caches, signing or publishing', () => {
        expect(workflow.permissions).toEqual({});
        expect(workflow.env).toBeUndefined();
        expect(Object.keys(workflow.jobs)).toEqual(['build']);
        expect(build.if).toBe('github.event_name != \'push\' || github.repository == \'SillyBunnyTeam/SillyBunny\'');
        expect(build['runs-on']).toBe(releaseBuild['runs-on']);
        expect(build.permissions).toEqual({ contents: 'read', actions: 'read' });
        expect(build['timeout-minutes']).toBe(releaseBuild['timeout-minutes']);
        expect(build.environment).toBeUndefined();
        expect(build.env).toBeUndefined();
        expect(stepNamed(build, 'Checkout Repository').with).toEqual({ 'persist-credentials': false });
        expect(source).not.toMatch(/secrets\.|ANDROID_KEYSTORE_|android-signing|sign-release-apks|upload-release|gh release|actions\/cache/);
    });

    test('pins every action to the commit that release.yml pins, with a version comment', () => {
        const uses = job => job.steps.map(step => step.uses).filter(Boolean);
        const usesLines = source.split('\n').filter(line => /^\s*(?:-\s+)?uses:/.test(line));
        expect(uses(build).length).toBeGreaterThanOrEqual(4);
        expect(usesLines).toHaveLength(uses(build).length);
        for (const line of usesLines) {
            expect(line.replace(/^\s*(?:-\s+)?uses:\s*/, '')).toMatch(USES_LINE);
        }
        for (const action of uses(build)) {
            expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
            expect(uses(releaseBuild)).toContain(action);
        }
    });

    test('prepares the host with the same steps as the release build', () => {
        for (const name of ['Setup Node.js', 'Install the runtime tools', 'Set up oras', 'Set up JDK 21 and the Android SDK packages']) {
            expect([name, stepNamed(build, name)]).toEqual([name, stepNamed(releaseBuild, name)]);
        }
    });

    test('waits for an in-flight input mirror on pushes and checks the mirror before host setup and the release recipe', () => {
        const names = build.steps.map(step => step.name);
        const checkout = stepNamed(build, 'Checkout Repository');
        const waitMirror = stepNamed(build, 'Wait for the input mirror');
        const mirror = stepNamed(build, 'Check the input mirror');
        const setupNode = stepNamed(build, 'Setup Node.js');
        const sdk = stepNamed(build, 'Set up JDK 21 and the Android SDK packages');
        const recipe = stepNamed(build, 'Build the unsigned APK and the sources archive');

        expect(names.indexOf(checkout.name)).toBeLessThan(names.indexOf(waitMirror.name));
        expect(names.indexOf(waitMirror.name)).toBeLessThan(names.indexOf(mirror.name));
        expect(names.indexOf(mirror.name)).toBeLessThan(names.indexOf(setupNode.name));
        expect(names.indexOf(sdk.name)).toBeLessThan(names.indexOf(recipe.name));

        expect(waitMirror.if).toBe('github.event_name == \'push\'');
        expect(waitMirror.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
        expect(waitMirror.run).toContain('android/runtime/runtime-mirror.py --plan');
        expect(waitMirror.run).toContain('android/runtime/update-node-digests.py --plan');
        expect(waitMirror.run).toContain('.needsBuild');
        expect(waitMirror.run).toContain('actions/workflows/android-runtime.yml/runs?branch=staging');
        expect(waitMirror.run).toContain(`select(.name == "${androidRuntime.jobs.plan.name}")`);
        expect(waitMirror.run).toContain(`select(.name == "${androidRuntime.jobs.mirror.name}")`);
        expect(build.steps.filter(step => step !== waitMirror && JSON.stringify(step).includes('github.token'))).toEqual([]);

        expect(mirror.if).toBeUndefined();
        expect(mirror.env).toBeUndefined();
        expect(mirror.run).toBe(stepNamed(release.jobs.decide, 'Check the input mirror').run);
        expect(recipe.run).toBe(stepNamed(releaseBuild, 'Build the unsigned APKs and the sources archive').run);
        expect(recipe.env).toEqual({ DEFAULT_REF: '${{ github.ref_name == \'release\' && \'release\' || \'staging\' }}' });
        // Every option that changes the APK bytes lives in the recipe, as in release.yml.
        expect(source).not.toMatch(/gradlew|fetch-termux|fetch-node|build-npm|build-sources|notices\.py|includeX86_64|-PdefaultRef/);
    });

    test('uploads build reports only, and only after a failed or cancelled build', () => {
        const uploads = build.steps.filter(step => String(step.uses ?? '').startsWith('actions/upload-artifact@'));
        expect(uploads).toHaveLength(1);
        expect(uploads[0].if).toBe('failure() || cancelled()');
        expect(uploads[0].with.path).not.toMatch(/\.gradle|\.apk|android-unsigned/);
    });
});

describePosix('android-build.yml Wait for the input mirror script (POSIX)', () => {
    const REFERENCE = 'ghcr.io/sillybunnyteam/sillybunny-android-runtime:inputs-0123456789ab';
    const waitScript = stepNamed(build, 'Wait for the input mirror').run;
    let temp;

    beforeAll(() => {
        temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'android-build-workflow-')));
    });

    afterAll(() => {
        rmSync(temp, { recursive: true, force: true });
    });

    function runWaitStep(name, { python3, curl }) {
        const dir = path.join(temp, name);
        const bin = path.join(dir, 'bin');
        mkdirSync(bin, { recursive: true });
        const commands = {
            python3,
            curl,
            sleep: 'printf \'sleep %s\\n\' "$*" >> "$RUNNER_TEMP/log"\n',
        };
        for (const [command, body] of Object.entries(commands)) {
            writeFileSync(path.join(bin, command), `#!/usr/bin/env bash\n${body}`);
            chmodSync(path.join(bin, command), 0o755);
        }
        writeFileSync(path.join(dir, 'step.sh'), waitScript);
        writeFileSync(path.join(dir, 'log'), '');
        const result = spawnSync('bash', ['-e', path.join(dir, 'step.sh')], {
            cwd: dir,
            env: {
                PATH: `${bin}${path.delimiter}${process.env.PATH}`,
                HOME: process.env.HOME,
                RUNNER_TEMP: dir,
                GH_TOKEN: 'test-token',
                GITHUB_API_URL: 'https://api.example.test',
                GITHUB_REPOSITORY: 'SillyBunnyTeam/SillyBunny',
            },
            encoding: 'utf8',
        });
        const log = readFileSync(path.join(dir, 'log'), 'utf8').split('\n').filter(Boolean);
        return { code: result.status, stdout: result.stdout, stderr: result.stderr, log };
    }

    test('exits immediately without API calls when the mirror tag is already present', () => {
        const result = runWaitStep('present', {
            python3: `printf 'python3 %s\\n' "$*" >> "$RUNNER_TEMP/log"\nprintf '{"reference":"${REFERENCE}","present":true}\\n'\n`,
            curl: 'printf \'curl %s\\n\' "$*" >> "$RUNNER_TEMP/log"\nexit 99\n',
        });
        expect(result.code).toBe(0);
        expect(result.log).toEqual(['python3 -I -B android/runtime/runtime-mirror.py --plan']);
    });

    test('skips waiting when Node digests are unpinned', () => {
        const result = runWaitStep('unpinned', {
            python3: [
                'printf \'python3 %s\\n\' "$*" >> "$RUNNER_TEMP/log"',
                'case "$*" in',
                `  *runtime-mirror.py*) printf '{"reference":"${REFERENCE}","present":false}\\n' ;;`,
                '  *update-node-digests.py*) printf \'{"needsBuild":true}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
            curl: 'printf \'curl %s\\n\' "$*" >> "$RUNNER_TEMP/log"\nexit 99\n',
        });
        expect(result.code).toBe(0);
        expect(result.stdout).toContain('Node digests are unpinned');
        expect(result.log).toEqual([
            'python3 -I -B android/runtime/runtime-mirror.py --plan',
            'python3 -I -B android/runtime/update-node-digests.py --plan',
        ]);
    });

    test('polls while android-runtime.yml mirror job is active and returns once the tag appears', () => {
        const result = runWaitStep('active-then-present', {
            python3: [
                'printf \'python3 %s\\n\' "$*" >> "$RUNNER_TEMP/log"',
                'case "$*" in',
                '  *runtime-mirror.py*)',
                '    n=$(cat "$RUNNER_TEMP/mirror_count" 2>/dev/null || echo 0)',
                '    n=$((n + 1))',
                '    printf \'%s\' "$n" > "$RUNNER_TEMP/mirror_count"',
                '    if [ "$n" -ge 3 ]; then',
                `      printf '{"reference":"${REFERENCE}","present":true}\\n'`,
                '    else',
                `      printf '{"reference":"${REFERENCE}","present":false}\\n'`,
                '    fi ;;',
                '  *update-node-digests.py*) printf \'{"needsBuild":false}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
            curl: [
                'url="${@: -1}"',
                'printf \'curl %s\\n\' "$url" >> "$RUNNER_TEMP/log"',
                'case "$url" in',
                '  */actions/workflows/android-runtime.yml/runs*)',
                '    printf \'{"workflow_runs":[{"id":101,"status":"in_progress"}]}\\n\' ;;',
                '  */actions/runs/101/jobs*)',
                '    printf \'{"jobs":[{"name":"Plan","status":"completed","conclusion":"success"},{"name":"Publish the input mirror","status":"in_progress","conclusion":null}]}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
        });
        expect(result.code).toBe(0);
        expect(result.stdout).toContain(`Input mirror ${REFERENCE} is now available.`);
        expect(result.log.filter(line => line === 'sleep 30')).toHaveLength(2);
    });

    test('stops waiting after the startup grace window when only a Node build remains active with mirror already completed', () => {
        const result = runWaitStep('mirror-done-node-still-running', {
            python3: [
                'case "$*" in',
                `  *runtime-mirror.py*) printf '{"reference":"${REFERENCE}","present":false}\\n' ;;`,
                '  *update-node-digests.py*) printf \'{"needsBuild":false}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
            curl: [
                'url="${@: -1}"',
                'case "$url" in',
                '  */actions/workflows/android-runtime.yml/runs*)',
                '    printf \'{"workflow_runs":[{"id":202,"status":"in_progress"}]}\\n\' ;;',
                '  */actions/runs/202/jobs*)',
                '    printf \'{"jobs":[{"name":"Plan","status":"completed","conclusion":"success"},{"name":"Publish the input mirror","status":"completed","conclusion":"failure"},{"name":"Build Node (arm64-v8a)","status":"in_progress","conclusion":null}]}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
        });
        expect(result.code).toBe(0);
        expect(result.log.filter(line => line === 'sleep 30')).toHaveLength(3);
    });

    test('breaks immediately once a previously active mirror job completes without publishing', () => {
        const result = runWaitStep('active-then-failed', {
            python3: [
                'case "$*" in',
                `  *runtime-mirror.py*) printf '{"reference":"${REFERENCE}","present":false}\\n' ;;`,
                '  *update-node-digests.py*) printf \'{"needsBuild":false}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
            curl: [
                'url="${@: -1}"',
                'case "$url" in',
                '  */actions/workflows/android-runtime.yml/runs*)',
                '    n=$(cat "$RUNNER_TEMP/runs_count" 2>/dev/null || echo 0)',
                '    n=$((n + 1))',
                '    printf \'%s\' "$n" > "$RUNNER_TEMP/runs_count"',
                '    if [ "$n" -eq 1 ]; then',
                '      printf \'{"workflow_runs":[{"id":303,"status":"in_progress"}]}\\n\'',
                '    else',
                '      printf \'{"workflow_runs":[{"id":303,"status":"completed"}]}\\n\'',
                '    fi ;;',
                '  */actions/runs/303/jobs*)',
                '    printf \'{"jobs":[{"name":"Plan","status":"completed","conclusion":"success"},{"name":"Publish the input mirror","status":"in_progress","conclusion":null}]}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
        });
        expect(result.code).toBe(0);
        expect(result.log.filter(line => line === 'sleep 30')).toHaveLength(1);
    });

    test('stops waiting after repeated API errors so Check the input mirror can decide', () => {
        const result = runWaitStep('api-errors', {
            python3: [
                'case "$*" in',
                `  *runtime-mirror.py*) printf '{"reference":"${REFERENCE}","present":false}\\n' ;;`,
                '  *update-node-digests.py*) printf \'{"needsBuild":false}\\n\' ;;',
                'esac',
            ].join('\n') + '\n',
            curl: 'exit 22\n',
        });
        expect(result.code).toBe(0);
        expect(result.stdout).toContain('GitHub Actions API query failed repeatedly');
        expect(result.log.filter(line => line === 'sleep 30')).toHaveLength(2);
    });
});
