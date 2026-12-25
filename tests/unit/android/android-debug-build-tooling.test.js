import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readRepoFile = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8');

describe('Android debug build tooling', () => {
    test('android-debug-apk.yml is manual-only, SHA-pinned, least-privilege, and never touches signing secrets', () => {
        const source = readRepoFile('.github', 'workflows', 'android-debug-apk.yml');
        const workflow = parse(source);

        expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
        expect(workflow.permissions).toEqual({});
        expect(workflow.jobs.build.permissions).toEqual({ contents: 'read' });

        // Every third-party action must be pinned to a full 40-char commit SHA.
        const uses = [...source.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
        expect(uses.length).toBeGreaterThanOrEqual(3);
        expect(uses.filter(ref => !/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(ref))).toEqual([]);

        // Never touches release signing secrets or environments.
        expect(source).not.toMatch(/ANDROID_KEYSTORE_|android-signing|assembleRelease/);
        expect(source).toContain('bash android/runtime/fetch-prebuilt.sh');
        // The lock decides whether Bun is staged: fetch-prebuilt.sh stages the Bun that android/runtime.lock pins.
        expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(['default_ref', 'abi', 'require_runtime']);
        // Never let a workflow_dispatch input choose the checkout ref (avoids CodeQL default-branch cache poisoning).
        expect(source).not.toMatch(/^\s*ref:\s*\$\{\{/m);
        // The input's label names every runtime that the build can bundle, so it does not read as Node-only.
        expect(workflow.on.workflow_dispatch.inputs.require_runtime.description).toMatch(/Node\/npm\/Termux.*\bBun\b.*runtime\.lock pins it/);
        expect(source).not.toMatch(/with_bun|bun_version|BUN_VERSION|WITH_BUN|--with-bun|artifact_suffix/);
        expect(source).toContain('-PdebugDefaultRef=$DEFAULT_REF');
        expect(source).toContain(':app:assembleDebug');
    });

    test('the runtime packaging plugin decides about Bun by the lock pin and the build type, in a unit-tested policy', () => {
        const plugin = readRepoFile('android', 'build-logic', 'src', 'main', 'kotlin', 'io', 'github', 'sillybunnyteam', 'sillybunny', 'buildlogic', 'RuntimePackagingPlugin.kt');
        const policy = readRepoFile('android', 'build-logic', 'src', 'main', 'kotlin', 'io', 'github', 'sillybunnyteam', 'sillybunny', 'buildlogic', 'BunPackaging.kt');
        const policyTest = readRepoFile('android', 'build-logic', 'src', 'test', 'kotlin', 'io', 'github', 'sillybunnyteam', 'sillybunny', 'buildlogic', 'BunPackagingTest.kt');

        // The old rule packaged Bun only in debuggable builds, so a release build could never carry it.
        expect(plugin).not.toContain('isDebuggable && hasBunForAbis');
        expect(plugin).toContain('BunPackaging.plan(bunPinnedVersion, isDebuggable, abis, BunPackaging.absentInputs(runtimeBunDir, abis))');
        expect(plugin).toContain('bunPlan.missing');
        expect(plugin).toContain('BunPackaging.pinProblems(lock, bun, abis.get(), attributionRequired.get())');
        // Only a release build of a lock that pins Bun asks notices.py for the staged Bun.
        expect(plugin).toContain('task.requireBun.set(bunPinnedVersion != null && !isDebuggable)');
        expect(plugin).toContain('"--require-bun"');
        expect(policy).toContain('FETCH_BUN = "android/runtime/fetch-bun.py"');
        expect(policy).toContain('--from-lock');
        for (const name of [
            'aReleaseBuildBundlesTheStagedPinnedBun',
            'aReleaseBuildFailsWithoutTheStagedPinnedBunAndNamesWhatToRun',
            'aDebuggableBuildOnlyWarnsWhenThePinnedBunIsNotStaged',
            'aNullPinPackagesAStagedBunInADebuggableBuildOnly',
            'aRequiredBuildRefusesABunThatDidNotComeFromTheLock',
        ]) {
            expect(policyTest).toContain(`fun ${name}()`);
        }
    });

    test('Dockerfile.build pins the exact SDK, build-tools, NDK, and oras checksum matching build.gradle.kts', () => {
        const dockerfile = readRepoFile('android', 'docker', 'Dockerfile.build');
        const buildGradle = readRepoFile('android', 'app', 'build.gradle.kts');
        const smokeWorkflow = readRepoFile('.github', 'workflows', 'android-smoke.yml');

        const buildToolsMatch = buildGradle.match(/buildToolsVersion\s*=\s*"([^"]+)"/);
        const ndkMatch = buildGradle.match(/ndkVersion\s*=\s*"([^"]+)"/);
        const orasChecksumMatch = smokeWorkflow.match(/checksum:\s*([0-9a-f]{64})/);

        expect(buildToolsMatch).not.toBeNull();
        expect(ndkMatch).not.toBeNull();
        expect(orasChecksumMatch).not.toBeNull();

        expect(dockerfile).toContain('FROM ubuntu:24.04');
        expect(dockerfile).toContain('openjdk-21-jdk-headless');
        expect(dockerfile).toContain(`build-tools;${buildToolsMatch[1]}`);
        expect(dockerfile).toContain(`ndk;${ndkMatch[1]}`);
        expect(dockerfile).toContain('platforms;android-37.0');
        expect(dockerfile).toContain(`ORAS_SHA256=${orasChecksumMatch[1]}`);
        expect(dockerfile).toContain('sha256sum -c -');
    });

    test('fetch-prebuilt.sh documents and enforces the staging order and ABI allowlist', () => {
        const script = readRepoFile('android', 'runtime', 'fetch-prebuilt.sh');

        expect(script).toContain('set -euo pipefail');
        expect(script).toContain('arm64-v8a|x86_64');
        expect(script).not.toContain('armeabi-v7a');
        expect(script).toContain('fetch-termux.sh');
        expect(script).toContain('fetch-node.py');
        expect(script).toContain('build-npm.py');
        expect(script).toContain('build-sources.sh');
    });
});
