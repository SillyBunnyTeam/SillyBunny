import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

import { ATTRIBUTE_INPUTS, EXTRA_INPUTS } from '../android/release/inputs-hash.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');

const source = readWorkflow('android-build.yml');
const workflow = parse(source);
const build = workflow.jobs.build;
const release = parse(readWorkflow('release.yml'));
const releaseBuild = release.jobs['android-build'];
const stepNamed = (job, name) => job.steps.find(step => step.name === name);

describe('android-build.yml', () => {
    test('runs on staging pushes that change an APK input or the workflow, and on manual runs', () => {
        expect(Object.keys(workflow.on)).toEqual(['push', 'workflow_dispatch']);
        expect(workflow.on.push.branches).toEqual(['staging']);
        expect(workflow.on.push.paths).toEqual([
            'android/**',
            ...EXTRA_INPUTS,
            ...ATTRIBUTE_INPUTS,
            '.github/workflows/android-build.yml',
        ]);
        expect(workflow.on.workflow_dispatch).toBeNull();
    });

    test('has one read-only job with a time limit and no secrets, signing or publishing', () => {
        expect(workflow.permissions).toEqual({});
        expect(Object.keys(workflow.jobs)).toEqual(['build']);
        expect(build.permissions).toEqual({ contents: 'read' });
        expect(build['timeout-minutes']).toBe(releaseBuild['timeout-minutes']);
        expect(build.environment).toBeUndefined();
        expect(stepNamed(build, 'Checkout Repository').with).toEqual({ 'persist-credentials': false });
        expect(source).not.toMatch(/secrets\.|ANDROID_KEYSTORE_|android-signing|sign-release-apks|upload-release|gh release/);
    });

    test('pins every action to the commit that release.yml pins', () => {
        const uses = job => job.steps.map(step => step.uses).filter(Boolean);
        expect(uses(build).length).toBeGreaterThanOrEqual(4);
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

    test('checks the input mirror, then runs the release recipe with only the channel and an output directory', () => {
        const names = build.steps.map(step => step.name);
        const mirror = stepNamed(build, 'Check the input mirror');
        const recipe = stepNamed(build, 'Build the unsigned APK and the sources archive');
        expect(names.indexOf(mirror.name)).toBeLessThan(names.indexOf(recipe.name));
        expect(mirror.if).toBeUndefined();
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
