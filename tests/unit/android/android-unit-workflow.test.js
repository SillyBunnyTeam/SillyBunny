import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readWorkflow = name => parse(readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8'));
const workflow = readWorkflow('android-unit.yml');
const smokeWorkflow = readWorkflow('android-smoke.yml');
const job = workflow.jobs.unit;
const step = name => job.steps.find(candidate => candidate.name === name);
const isCheckout = candidate => candidate.uses?.startsWith('actions/checkout@');

/**
 * Runs the runtime recipe step in bash in a folder with the given test files, where each file is a shell script that
 * exits with its own status. A shim stands in for python3 and a stub for zstd. `hasZstd: false` makes
 * `command -v zstd` fail, where a zstd of the host would otherwise answer.
 */
function runRecipeTests({ files, hasZstd = true }) {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'android-unit-'));
    try {
        mkdirSync(path.join(directory, 'android', 'runtime'), { recursive: true });
        mkdirSync(path.join(directory, 'bin'));
        writeFileSync(path.join(directory, 'bin', 'python3'), '#!/bin/bash\nshift\nbash "$@"\n');
        writeFileSync(path.join(directory, 'bin', 'zstd'), '#!/bin/bash\n');
        chmodSync(path.join(directory, 'bin', 'python3'), 0o755);
        chmodSync(path.join(directory, 'bin', 'zstd'), 0o755);
        for (const [name, status] of Object.entries(files)) {
            writeFileSync(path.join(directory, 'android', 'runtime', name), `echo "ran ${name}"\nexit ${status}\n`);
        }
        const hideZstd = 'command() { if [ "$1" = -v ] && [ "$2" = zstd ]; then return 1; fi; builtin command "$@"; }\n';
        try {
            const output = execFileSync('bash', ['-c', (hasZstd ? '' : hideZstd) + step('Run the runtime recipe tests').run], {
                cwd: directory,
                env: { PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}` },
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return { status: 0, output };
        } catch (error) {
            return { status: error.status, output: String(error.stdout) + String(error.stderr) };
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

describe('Android unit tests workflow', () => {
    test('runs for pull requests into staging and release that change android/, and when nightly.yml calls it', () => {
        expect(workflow.on.pull_request.branches).toEqual(['staging', 'release']);
        expect(workflow.on.pull_request.paths).toEqual(['android/**', '.github/workflows/android-unit.yml']);
        expect(workflow.on.workflow_call.inputs['staging-sha']).toMatchObject({ type: 'string', default: '' });
        expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'workflow_call']);
    });

    test('takes no write permission and no secret', () => {
        expect(workflow.permissions).toEqual({});
        expect(job.permissions).toEqual({ contents: 'read' });
        expect(JSON.stringify(workflow)).not.toContain('secrets.');
    });

    test('tests the caller commit, or a pinned staging commit, in the way of the Android smoke', () => {
        const checkouts = job.steps.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => isCheckout(candidate));
        expect(checkouts).toHaveLength(2);
        const [caller, staging] = checkouts.map(({ candidate }) => candidate);
        expect(caller.if).toBe('inputs.staging-sha == \'\'');
        expect(caller.with).toEqual({ 'persist-credentials': false });
        expect(staging.if).toBe('inputs.staging-sha != \'\'');
        expect(staging.with).toEqual({ ref: 'refs/heads/staging', 'fetch-depth': 0, 'persist-credentials': false });

        const pin = job.steps[checkouts[1].index + 1];
        const smokePin = smokeWorkflow.jobs.plan.steps.find(candidate => candidate.name === 'Pin checkout to resolved staging commit');
        expect(pin.name).toBe('Pin checkout to resolved staging commit');
        expect(pin.if).toBe('inputs.staging-sha != \'\'');
        expect(pin.env.TARGET_COMMIT).toBe('${{ inputs.staging-sha }}');
        expect(pin.run).toBe(smokePin.run);
        // Nothing may run before the pin, or it would test the tip of staging.
        expect(job.steps.slice(0, checkouts[1].index).filter(candidate => candidate.run)).toEqual([]);
    });

    test('uses JDK 21 and the SDK packages that the Gradle build declares', () => {
        const run = step('Set up JDK 21 and the Android SDK packages').run;
        expect(run).toContain('JAVA_HOME=$JAVA_HOME_21_X64');
        const gradle = readFileSync(path.join(repoRoot, 'android', 'app', 'build.gradle.kts'), 'utf8');
        const buildTools = /buildToolsVersion = "([^"]+)"/.exec(gradle)[1];
        const ndk = /ndkVersion = "([^"]+)"/.exec(gradle)[1];
        expect(run).toContain(`'build-tools;${buildTools}'`);
        expect(run).toContain(`'ndk;${ndk}'`);
        expect(job['runs-on']).toBe('ubuntu-24.04');
    });

    test('runs the app tests, the build logic tests and the recipe tests, each on its own condition', () => {
        const app = step('Run the app unit tests');
        const logic = step('Run the build logic unit tests');
        const recipes = step('Run the runtime recipe tests');
        expect(app['working-directory']).toBe('android');
        expect(app.run).toContain(':app:testDebugUnitTest');
        expect(logic['working-directory']).toBe('android');
        expect(logic.run).toContain('-p build-logic test');
        expect(app.run).not.toContain('-PrequireRuntime');
        for (const candidate of [logic, recipes]) {
            expect(candidate.if).toBe('${{ !cancelled() }}');
        }
        expect(job.steps.indexOf(app)).toBeLessThan(job.steps.indexOf(logic));
    });

    test('uploads test reports, never the Gradle state folder, after a failure or a cancel', () => {
        const upload = step('Upload test reports');
        expect(upload.if).toBe('failure() || cancelled()');
        expect(upload.with.path).not.toMatch(/\.gradle/);
        expect(upload.with['if-no-files-found']).toBe('ignore');
    });

    test('limits the job time below the limit of the nightly shard jobs', () => {
        expect(job['timeout-minutes']).toBeLessThanOrEqual(60);
    });

    describe('recipe tests', () => {
        test('run every android/runtime/test-*.py file, and the step fails when any of them does', () => {
            const passing = runRecipeTests({ files: { 'test-a.py': 0, 'test-b.py': 0 } });
            expect(passing.status).toBe(0);
            expect(passing.output).toContain('ran test-a.py');
            expect(passing.output).toContain('ran test-b.py');

            const failing = runRecipeTests({ files: { 'test-a.py': 1, 'test-b.py': 0, 'test-c.py': 0 } });
            expect(failing.status).toBe(1);
            // A failed file does not stop the files after it.
            expect(failing.output).toContain('ran test-b.py');
            expect(failing.output).toContain('ran test-c.py');
        });

        test('are found in the repository, so the loop is not empty', () => {
            const found = readdirSync(path.join(repoRoot, 'android', 'runtime')).filter(name => /^test-.*\.py$/.test(name));
            expect(found.length).toBeGreaterThanOrEqual(6);
        });

        test('fail when no test file exists, and when zstd is missing, because the tests skip their zstd cases then', () => {
            expect(runRecipeTests({ files: {} }).status).not.toBe(0);
            const withoutZstd = runRecipeTests({ files: { 'test-a.py': 0 }, hasZstd: false });
            expect(withoutZstd.status).toBe(1);
            expect(withoutZstd.output).toContain('zstd is missing');
        });
    });
});
