import { spawnSync } from 'node:child_process';
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');

describe('release pipeline workflows', () => {
    test('calls the reusable shard workflow without a staging SHA, so it tests the pull request merge ref', () => {
        const caller = parse(readWorkflow('release-e2e.yml')).jobs['e2e-shards'];
        expect(caller.with).not.toHaveProperty('staging-sha');
        expect(caller.with).not.toHaveProperty('ref');
    });

    test('draft release is tag-triggered, verified against package.json, and never publishes', () => {
        const source = readWorkflow('release.yml');
        expect(source).toContain('- \'v[0-9]+.[0-9]+.[0-9]+\'');
        expect(source).toContain('- \'v[0-9]+.[0-9]+.[0-9]+-rc.[0-9]+\'');
        expect(source).toContain('node scripts/bump-version.js --check');
        expect(source).toContain('--draft --verify-tag --generate-notes');
        expect(source).toContain('Release candidate $TAG must be tagged on staging or release.');
        expect(source).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/release');
        // The approval gate sits on publishing (docker-publish.yml), not on drafting.
        expect(source).not.toContain('environment:');
    });

    test('release.yml isolates untrusted npm builds to a contents:read job and stages the attestation bundle in draft-release', () => {
        const source = readWorkflow('release.yml');
        const workflow = parse(source);
        const { 'validate-tag': validateTag, 'build-assets': buildAssets, 'draft-release': draftRelease } = workflow.jobs;

        expect(validateTag).toBeDefined();
        expect(buildAssets).toBeDefined();
        expect(draftRelease).toBeDefined();

        expect(validateTag.permissions).toEqual({ contents: 'read' });
        expect(buildAssets.permissions).toEqual({ contents: 'read' });
        expect(buildAssets.needs).toBe('validate-tag');
        expect(draftRelease.needs).toEqual(['validate-tag', 'build-assets']);
        expect(draftRelease.permissions).toEqual({
            contents: 'write',
            'id-token': 'write',
            attestations: 'write',
        });

        // Every job checks out the exact tagged commit SHA validated up front to avoid tag-move TOCTOU races.
        for (const job of [validateTag, buildAssets, draftRelease]) {
            const checkout = job.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
            expect(checkout).toBeDefined();
            expect(checkout.with?.ref).toBe('${{ github.sha }}');
        }
        const buildCheckout = buildAssets.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
        expect(buildCheckout.with?.['persist-credentials']).toBe(false);
        const draftCheckout = draftRelease.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
        expect(draftCheckout.with?.['persist-credentials']).toBe(false);

        const buildRuns = buildAssets.steps.map(step => step.run || '').join('\n');
        expect(buildRuns).toContain('npm ci --ignore-scripts');
        expect(buildRuns).toContain('if npm run build:lib -- --verify --tarball');
        expect(buildRuns).toContain('::warning title=Prebuilt lib.js skipped::');
        expect(buildRuns).toContain('npm run build:frontend -- --tarball "$out/sillybunny-frontend-assets.tar.gz"');
        const uploadStep = buildAssets.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@'));
        expect(uploadStep).toBeDefined();
        expect(uploadStep.if).toBe('steps.build.outputs.has-tarballs == \'true\'');
        expect(uploadStep.with?.name).toBe('release-tarballs');
        expect(uploadStep.with?.['if-no-files-found']).toBe('error');
        expect(uploadStep.with?.['compression-level']).toBe(0);

        const draftRuns = draftRelease.steps.map(step => step.run || '').join('\n');
        expect(draftRuns).not.toContain('npm ci');
        expect(draftRuns).not.toContain('npm run build:lib');
        expect(draftRuns).not.toContain('npm run build:frontend');
        expect(draftRuns).toContain('if [ -L "$entry" ] || [ ! -f "$entry" ]; then');
        expect(draftRuns).toContain('sillybunny-prebuilt-lib.tar.gz | sillybunny-frontend-assets.tar.gz)');
        expect(draftRuns).toContain('if [ -d scripts/bootstrap ]; then');
        expect(draftRuns).toContain('sha256sum -- * > SHA256SUMS');
        expect(draftRuns).toContain('cp "$BUNDLE_PATH" "$ASSET_DIR/release-attestations.jsonl"');

        const downloadStep = draftRelease.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/download-artifact@'));
        expect(downloadStep).toBeDefined();
        expect(downloadStep.if).toBe('needs.build-assets.outputs.has-tarballs == \'true\'');
        expect(downloadStep.with?.name).toBe('release-tarballs');

        const collectIndex = draftRelease.steps.findIndex(step => step.name === 'Collect release assets');
        const attestIndex = draftRelease.steps.findIndex(step => typeof step.uses === 'string' && step.uses.startsWith('actions/attest-build-provenance@'));
        const stageBundleIndex = draftRelease.steps.findIndex(step => step.name === 'Stage attestation bundle');
        const createIndex = draftRelease.steps.findIndex(step => step.name === 'Create draft release');
        expect(collectIndex).toBeGreaterThan(-1);
        expect(attestIndex).toBeGreaterThan(collectIndex);
        expect(stageBundleIndex).toBeGreaterThan(attestIndex);
        expect(createIndex).toBeGreaterThan(stageBundleIndex);

        const attestStep = draftRelease.steps[attestIndex];
        expect(attestStep.id).toBe('attest');
        expect(attestStep.if).toBe('steps.assets.outputs.has-assets == \'true\'');
        expect(attestStep.with?.['subject-path']).toBe('${{ steps.assets.outputs.dir }}/*');

        const stageBundleStep = draftRelease.steps[stageBundleIndex];
        expect(stageBundleStep.if).toBe('steps.assets.outputs.has-assets == \'true\'');
        expect(stageBundleStep.env?.BUNDLE_PATH).toBe('${{ steps.attest.outputs.bundle-path }}');
        expect(stageBundleStep.env?.ASSET_DIR).toBe('${{ steps.assets.outputs.dir }}');
        expect(stageBundleStep.run).toContain('if [ -z "$BUNDLE_PATH" ] || [ ! -s "$BUNDLE_PATH" ]; then');

        const createStep = draftRelease.steps[createIndex];
        expect(createStep?.env?.PRERELEASE).toBe('${{ needs.validate-tag.outputs.prerelease }}');
    });

    const describePosix = process.platform === 'win32' ? describe.skip : describe;
    describePosix('release.yml Collect release assets allowlist behavior', () => {
        function runCollectStep(setupBuiltTarballs) {
            const workflow = parse(readWorkflow('release.yml'));
            const collectStep = workflow.jobs['draft-release'].steps.find(step => step.name === 'Collect release assets');
            expect(collectStep?.run).toBeDefined();

            const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-release-collect-'));
            const runnerTemp = path.join(workDir, 'runner-temp');
            const builtDir = path.join(runnerTemp, 'built-tarballs');
            const repoDir = path.join(workDir, 'repo');
            const githubOutput = path.join(workDir, 'github-output');
            fs.mkdirSync(builtDir, { recursive: true });
            fs.mkdirSync(path.join(repoDir, 'scripts', 'bootstrap'), { recursive: true });
            fs.writeFileSync(path.join(repoDir, 'scripts', 'bootstrap', 'install.sh'), '#!/bin/sh\n');
            fs.writeFileSync(path.join(repoDir, 'scripts', 'bootstrap', 'install.ps1'), 'Write-Output ok\n');
            fs.writeFileSync(path.join(repoDir, 'scripts', 'bootstrap', 'install.cmd'), '@echo off\r\n');
            fs.writeFileSync(githubOutput, '');

            try {
                setupBuiltTarballs(builtDir, workDir);
                const result = spawnSync('bash', ['-c', collectStep.run], {
                    cwd: repoDir,
                    env: {
                        ...process.env,
                        RUNNER_TEMP: runnerTemp,
                        GITHUB_OUTPUT: githubOutput,
                    },
                    encoding: 'utf8',
                });
                const outputs = fs.readFileSync(githubOutput, 'utf8');
                const assetDir = path.join(runnerTemp, 'release-assets');
                const stagedFiles = fs.existsSync(assetDir) ? fs.readdirSync(assetDir).sort() : [];
                const sumsText = fs.existsSync(path.join(assetDir, 'SHA256SUMS'))
                    ? fs.readFileSync(path.join(assetDir, 'SHA256SUMS'), 'utf8')
                    : '';
                return { result, outputs, stagedFiles, sumsText };
            } finally {
                fs.rmSync(workDir, { recursive: true, force: true });
            }
        }

        test('accepts a partial tarball set alongside git-sourced bootstrap scripts and writes SHA256SUMS', () => {
            const { result, outputs, stagedFiles, sumsText } = runCollectStep((builtDir) => {
                fs.writeFileSync(path.join(builtDir, 'sillybunny-frontend-assets.tar.gz'), 'frontend-tar-bytes');
            });
            expect(result.status).toBe(0);
            expect(outputs).toContain('has-assets=true');
            expect(stagedFiles).toEqual([
                'SHA256SUMS',
                'install.cmd',
                'install.ps1',
                'install.sh',
                'sillybunny-frontend-assets.tar.gz',
            ]);
            expect(sumsText).toContain('sillybunny-frontend-assets.tar.gz');
            expect(sumsText).toContain('install.sh');
            expect(sumsText).not.toContain('SHA256SUMS');
        });

        test('rejects unexpected filenames, symlinks, and subdirectories inside built-tarballs', () => {
            const unexpected = runCollectStep((builtDir) => {
                fs.writeFileSync(path.join(builtDir, 'install.sh'), 'malicious');
            });
            expect(unexpected.result.status).not.toBe(0);
            expect(unexpected.result.stderr).toContain('Unexpected file in release-tarballs artifact: install.sh');

            const symlink = runCollectStep((builtDir, workDir) => {
                const target = path.join(workDir, 'outside.txt');
                fs.writeFileSync(target, 'outside');
                fs.symlinkSync(target, path.join(builtDir, 'sillybunny-prebuilt-lib.tar.gz'));
            });
            expect(symlink.result.status).not.toBe(0);
            expect(symlink.result.stderr).toContain('Unexpected non-file entry in release-tarballs artifact: sillybunny-prebuilt-lib.tar.gz');

            const subdir = runCollectStep((builtDir) => {
                fs.mkdirSync(path.join(builtDir, 'sillybunny-prebuilt-lib.tar.gz'));
            });
            expect(subdir.result.status).not.toBe(0);
            expect(subdir.result.stderr).toContain('Unexpected non-file entry in release-tarballs artifact: sillybunny-prebuilt-lib.tar.gz');
        });
    });

    test('prepare-release branches from staging into a release/v* branch that pr-metadata accepts', () => {
        const source = readWorkflow('prepare-release.yml');
        const prMetadata = readWorkflow('pr-metadata.yml');
        expect(source).toContain('ref: staging');
        expect(source).toContain('echo "branch=release/v$version"');
        expect(source).toContain('--base release');
        expect(source).toContain('--title "chore: release v$VERSION"');
        expect(prMetadata).toContain('release/v* | hotfix/* | rollback/v*');
    });

    test('post-release stacks the -dev bump on the back-merge and skips prereleases', () => {
        const source = readWorkflow('post-release.yml');
        expect(source).toContain('if: ${{ !github.event.release.prerelease }}');
        const merge = source.indexOf('git merge --no-ff');
        const bump = source.indexOf('node scripts/bump-version.js');
        expect(merge).toBeGreaterThan(-1);
        expect(bump).toBeGreaterThan(merge);
        expect(source).toContain('gh pr create --base staging --head release');
        expect(source).toContain('sort -V');
    });

    test('docker publishing gates release images behind the release environment', () => {
        const source = readWorkflow('docker-publish.yml');
        const releaseJob = source.slice(source.indexOf('publish-release:'), source.indexOf('publish-staging:'));
        const stagingJob = source.slice(source.indexOf('publish-staging:'));
        expect(releaseJob).toContain('environment: release');
        expect(releaseJob).toContain('type=raw,value=latest,enable=${{ !github.event.release.prerelease }}');
        expect(stagingJob).not.toContain('environment:');
        expect(stagingJob).toContain('type=raw,value=staging');
        expect(source).toContain('platforms: linux/amd64,linux/arm64');
    });

    test('release-e2e runs on every PR into release so it can be a required check', () => {
        const source = readWorkflow('release-e2e.yml');
        const workflow = parse(source);
        const pullRequestBlock = source.slice(source.indexOf('  pull_request:'), source.indexOf('  push:'));
        expect(pullRequestBlock).toContain('- release');
        expect(pullRequestBlock).not.toContain('paths-ignore');

        // Branch protection names this job, and a skipped required job would count as a pass.
        const required = workflow.jobs['run-release-e2e'];
        expect(required.name).toBe('Run Chromium E2E suite');
        expect(required.needs).toBe('e2e-shards');
        expect(required.if).toBe('always()');
        expect(required.steps[0].env.SHARDS_RESULT).toBe('${{ needs.e2e-shards.result }}');
        expect(required.steps[0].run).toContain('[ "$SHARDS_RESULT" != "success" ]');
        expect(required.steps[0].run).toContain('exit 1');
    });

    test('release-e2e shards the suite over managed servers instead of one hand-started server', () => {
        const source = readWorkflow('release-e2e.yml');
        const shards = parse(source).jobs['e2e-shards'];
        expect(shards.uses).toBe('./.github/workflows/e2e-chromium-shards.yml');
        expect(shards.with.shards).toBeGreaterThan(1);
        expect(shards.with.coverage).toBeUndefined();
        expect(source).not.toContain('SILLYBUNNY_TEST_BASE_URL');
        expect(source).not.toContain('server.js');
    });

    test('every third-party action in the new workflows is pinned to a full commit SHA', () => {
        for (const name of ['release.yml', 'prepare-release.yml', 'post-release.yml', 'docker-publish.yml', 'release-checks.yml']) {
            const uses = [...readWorkflow(name).matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
            expect(uses.length).toBeGreaterThan(0);
            for (const reference of uses) {
                expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
            }
        }
    });
});
