import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs, { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parse } from 'yaml';

import { attachUpdateManifest } from '../../../android/release/attach-update-manifest.mjs';
import { stagedRuntimeProblems } from '../../../android/release/check-staged-runtime.mjs';
import { ReleaseToolError, UsageError } from '../../../android/release/common.mjs';
import { decideRelease } from '../../../android/release/release-decision.mjs';
import { formatSigningCert } from '../../../android/release/update-manifest.mjs';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';

// Step scripts and CLIs run as child processes, which are slow on Windows.
jest.setTimeout(60_000);

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');
const readRepoFile = name => readFileSync(path.join(repoRoot, ...name.split('/')), 'utf8');

/** Creates fake executables that log their arguments, so a workflow script runs without the real tools. */
function makeFakeBin(workDir, names) {
    const binDir = path.join(workDir, 'fake-bin');
    const log = path.join(workDir, 'calls.log');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(log, '');
    for (const name of names) {
        const file = path.join(binDir, name);
        const exitVariable = `\${FAKE_EXIT_${name.toUpperCase()}:-0}`;
        fs.writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "$FAKE_LOG"\nprintf '%s\\n' "$FAKE_STDOUT"\nexit "${exitVariable}"\n`);
        fs.chmodSync(file, 0o755);
    }
    return { binDir, log };
}

const readCalls = log => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);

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
        expect(source).toContain('args=(release create "$TAG" --draft --verify-tag --title "$TAG")');
        expect(source).toContain('Release candidate $TAG must be tagged on staging or release.');
        expect(source).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/release');
        // The approval gate sits on publishing (docker-publish.yml), not on drafting. The one exception is the
        // Android signing job's environment, which the Android tests below pin to that job.
        expect(source.match(/^\s*environment:.*$/gm)).toEqual(['    environment: android-signing']);
    });

    test('release.yml isolates untrusted npm builds to a contents:read job and stages the attestation bundle in draft-release', () => {
        const source = readWorkflow('release.yml');
        const workflow = parse(source);
        // Tag validation is the first step of decide, which also decides the Android APKs.
        const { decide, 'build-assets': buildAssets, 'draft-release': draftRelease } = workflow.jobs;

        expect(decide).toBeDefined();
        expect(buildAssets).toBeDefined();
        expect(draftRelease).toBeDefined();

        expect(buildAssets.permissions).toEqual({ contents: 'read' });
        expect(buildAssets.needs).toBe('decide');
        expect(draftRelease.needs).toEqual(expect.arrayContaining(['decide', 'build-assets']));
        // The draft job runs after skipped Android jobs, so it names the build result it requires.
        expect(draftRelease.if).toContain('needs.build-assets.result == \'success\'');
        expect(draftRelease.permissions).toEqual({
            contents: 'write',
            'id-token': 'write',
            attestations: 'write',
        });

        // Every job checks out the exact tagged commit SHA validated up front to avoid tag-move TOCTOU races.
        for (const job of [decide, buildAssets, draftRelease]) {
            const checkout = job.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
            expect(checkout).toBeDefined();
            expect(checkout.with?.ref).toBe('${{ github.sha }}');
            // No job pushes with the checkout's token, so none of them leaves it in .git/config for later steps to read.
            expect(checkout.with?.['persist-credentials']).toBe(false);
        }

        const buildRuns = buildAssets.steps.map(step => step.run || '').join('\n');
        expect(buildRuns).toContain('npm ci --ignore-scripts');
        expect(buildRuns).toContain('if npm run build:lib -- --verify --tarball');
        expect(buildRuns).toContain('::warning title=Prebuilt lib.js skipped::');
        expect(buildRuns).toContain('npm run build:frontend -- --require-terser --tarball "$out/sillybunny-frontend-assets.tar.gz"');
        const uploadStep = buildAssets.steps.find(step => typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@'));
        expect(uploadStep).toBeDefined();
        expect(uploadStep.if).toBe('steps.build.outputs.has-tarballs == \'true\'');
        expect(uploadStep.with?.name).toBe('release-tarballs');
        expect(uploadStep.with?.['if-no-files-found']).toBe('error');
        expect(uploadStep.with?.['compression-level']).toBe(0);
        // The draft job downloads the tarballs after the signing approval, which can wait as long as the unsigned APKs are kept.
        const unsignedApks = workflow.jobs['android-build'].steps.find(step => step.with?.name === 'android-unsigned-apks');
        expect(uploadStep.with?.['retention-days']).toBe(unsignedApks.with['retention-days']);

        const draftRuns = draftRelease.steps.map(step => step.run || '').join('\n');
        expect(draftRuns).not.toContain('npm ci');
        expect(draftRuns).not.toContain('npm run build:lib');
        expect(draftRuns).not.toContain('npm run build:frontend');
        expect(draftRuns).toContain('if [ -L "$entry" ] || [ ! -f "$entry" ]; then');
        expect(draftRuns).toContain('sillybunny-prebuilt-lib.tar.gz | sillybunny-frontend-assets.tar.gz)');
        expect(draftRuns).toContain('if [ -d scripts/bootstrap ]; then');
        expect(draftRuns).toContain('sha256sum -- * > SHA256SUMS');
        expect(draftRuns).toContain('cp "$BUNDLE_PATH" "$ASSET_DIR/release-attestations.jsonl"');

        const downloadStep = draftRelease.steps.find(step => step.name === 'Download built tarballs');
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
        expect(createStep?.env?.PRERELEASE).toBe('${{ needs.decide.outputs.prerelease }}');
    });

    test('release.yml carries the changelog section and the list of merged PRs to the draft from a job that can only read', () => {
        const workflow = parse(readWorkflow('release.yml'));
        const { decide, 'release-notes': releaseNotes, 'build-assets': buildAssets, 'draft-release': draftRelease } = workflow.jobs;

        // The notes and the list need only read access, and write-capable jobs never run scripts/release-notes.js.
        expect(workflow.permissions).toEqual({ contents: 'read' });
        expect(releaseNotes.permissions).toEqual({ 'contents': 'read', 'pull-requests': 'read' });
        expect(releaseNotes.needs).toBeUndefined();
        expect(releaseNotes.if).toBeUndefined();
        expect(releaseNotes.environment).toBeUndefined();
        expect(releaseNotes['timeout-minutes']).toBeGreaterThan(0);
        expect(decide.permissions).toEqual({ contents: 'write' });
        expect(buildAssets.permissions).toEqual({ contents: 'read' });
        expect(draftRelease.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
        expect(decide.outputs).not.toHaveProperty('has-notes');
        for (const job of [decide, draftRelease]) {
            expect(job.steps.map(step => step.run || '').join('\n')).not.toContain('scripts/release-notes.js');
        }

        const checkout = releaseNotes.steps.find(step => step.uses?.startsWith('actions/checkout@'));
        // The list needs the history back to the previous release, and its tag.
        expect(checkout.with).toEqual({ 'ref': '${{ github.sha }}', 'fetch-depth': 0, 'persist-credentials': false });
        expect(checkout.uses).toBe(decide.steps.find(step => step.uses?.startsWith('actions/checkout@')).uses);
        expect(releaseNotes.steps.find(step => step.uses?.startsWith('actions/setup-node@')).uses)
            .toBe(decide.steps.find(step => step.uses?.startsWith('actions/setup-node@')).uses);

        expect(releaseNotes.outputs).toEqual({ 'has-notes': '${{ steps.notes.outputs.has-notes }}', 'has-list': '${{ steps.list.outputs.has-list }}' });
        const notesIndex = releaseNotes.steps.findIndex(step => step.id === 'notes');
        expect(notesIndex).toBeGreaterThan(-1);
        expect(releaseNotes.steps[notesIndex].env).toEqual({ TAG: '${{ github.ref_name }}' });
        expect(releaseNotes.steps[notesIndex].run).toContain('version="${TAG#v}"');
        expect(releaseNotes.steps[notesIndex].run).toContain('node scripts/release-notes.js extract --version "$version" > "$notes_file"');

        const listStep = releaseNotes.steps.find(step => step.id === 'list');
        expect(listStep.env).toEqual({ GH_TOKEN: '${{ github.token }}', TAG: '${{ github.ref_name }}' });
        expect(listStep['continue-on-error']).toBe(true);
        expect(listStep['timeout-minutes']).toBeLessThan(releaseNotes['timeout-minutes']);

        const buildUpload = buildAssets.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
        const unsignedApks = workflow.jobs['android-build'].steps.find(step => step.with?.name === 'android-unsigned-apks');
        const notesUpload = releaseNotes.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
        expect(notesUpload.uses).toBe(buildUpload.uses);
        expect(notesUpload.if).toBe('steps.notes.outputs.has-notes == \'true\' || steps.list.outputs.has-list == \'true\'');
        expect(notesUpload.with.name).toBe('release-notes');
        expect(notesUpload.with.path).toBe('${{ runner.temp }}/release-notes');
        expect(notesUpload.with['if-no-files-found']).toBe('error');
        expect(notesUpload.with['retention-days']).toBe(unsignedApks.with['retention-days']);
        expect(notesUpload.with.overwrite).toBe(true);

        // A notes failure must not block the draft: draft-release omits release-notes from its job condition, and the
        // download fails open so the draft degrades to generated notes.
        expect(needsOf(draftRelease)).toContain('release-notes');
        expect(draftRelease.if).toBe('${{ !cancelled() && needs.decide.result == \'success\' && needs.build-assets.result == \'success\' }}');
        expect(draftRelease.if).not.toContain('release-notes');

        const tarballDownload = draftRelease.steps.find(step => step.with?.name === 'release-tarballs');
        const notesDownload = draftRelease.steps.find(step => step.with?.name === 'release-notes');
        expect(notesDownload.uses).toBe(tarballDownload.uses);
        expect(notesDownload.if).toBe('needs.release-notes.result == \'success\' && (needs.release-notes.outputs.has-notes == \'true\' || needs.release-notes.outputs.has-list == \'true\')');
        expect(notesDownload['continue-on-error']).toBe(true);
        expect(notesDownload.id).toBe('notes');
        expect(notesDownload.with.path).toBe('${{ runner.temp }}/release-notes');

        const createStep = draftRelease.steps.find(step => step.name === 'Create draft release');
        expect(createStep.env.HAS_NOTES).toBe('${{ steps.notes.outcome == \'success\' && needs.release-notes.outputs.has-notes || \'false\' }}');
        expect(createStep.env.HAS_LIST).toBe('${{ steps.notes.outcome == \'success\' && needs.release-notes.outputs.has-list || \'false\' }}');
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
                'Install-SillyBunny.sh',
                'SHA256SUMS',
                'install.cmd',
                'install.ps1',
                'sillybunny-frontend-assets.tar.gz',
            ]);
            expect(sumsText).toContain('sillybunny-frontend-assets.tar.gz');
            expect(sumsText).toContain('Install-SillyBunny.sh');
            expect(sumsText).not.toContain(' install.sh');
            expect(sumsText).not.toContain('SHA256SUMS');
        });

        test('rejects unexpected filenames, symlinks, and subdirectories inside built-tarballs', () => {
            const unexpected = runCollectStep((builtDir) => {
                fs.writeFileSync(path.join(builtDir, 'Install-SillyBunny.sh'), 'malicious');
            });
            expect(unexpected.result.status).not.toBe(0);
            expect(unexpected.result.stderr).toContain('Unexpected file in release-tarballs artifact: Install-SillyBunny.sh');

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

    describePosix('release.yml Extract release notes behavior', () => {
        function runNotesStep({ scriptExists = true, tag = 'v2.0.0', exitCode = 0, stdout = '' }) {
            const workflow = parse(readWorkflow('release.yml'));
            const step = workflow.jobs['release-notes'].steps.find(candidate => candidate.id === 'notes');
            expect(step?.run).toBeDefined();

            const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-release-notes-'));
            try {
                const { binDir, log } = makeFakeBin(workDir, ['node']);
                const runnerTemp = path.join(workDir, 'runner-temp');
                const repoDir = path.join(workDir, 'repo');
                const githubOutput = path.join(workDir, 'github-output');
                fs.mkdirSync(path.join(repoDir, 'scripts'), { recursive: true });
                fs.mkdirSync(runnerTemp, { recursive: true });
                if (scriptExists) fs.writeFileSync(path.join(repoDir, 'scripts', 'release-notes.js'), '');
                fs.writeFileSync(githubOutput, '');

                const result = spawnSync('bash', ['-c', step.run], {
                    cwd: repoDir,
                    env: {
                        ...process.env,
                        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
                        TAG: tag,
                        RUNNER_TEMP: runnerTemp,
                        GITHUB_OUTPUT: githubOutput,
                        FAKE_LOG: log,
                        FAKE_EXIT_NODE: String(exitCode),
                        FAKE_STDOUT: stdout,
                    },
                    encoding: 'utf8',
                });
                const notesFile = path.join(runnerTemp, 'release-notes', 'notes.md');
                return {
                    result,
                    outputs: fs.readFileSync(githubOutput, 'utf8'),
                    notes: fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : null,
                    calls: readCalls(log),
                };
            } finally {
                fs.rmSync(workDir, { recursive: true, force: true });
            }
        }

        test('writes the section and reports has-notes=true when the script succeeds', () => {
            const { result, outputs, notes, calls } = runNotesStep({ stdout: '### Highlights\nText' });
            expect(result.status).toBe(0);
            expect(outputs).toBe('has-notes=true\n');
            expect(notes).toBe('### Highlights\nText\n');
            expect(result.stdout).not.toContain('::warning');
            expect(calls).toEqual(['node scripts/release-notes.js extract --version 2.0.0']);
        });

        test('never fails the job and leaves no file when the script does not exist at the tag', () => {
            const { result, outputs, notes, calls } = runNotesStep({ scriptExists: false, stdout: 'ignored' });
            expect(result.status).toBe(0);
            expect(outputs).toBe('has-notes=false\n');
            expect(notes).toBeNull();
            expect(calls).toEqual([]);
            expect(result.stdout).toContain('::warning title=Release notes skipped::scripts/release-notes.js does not exist at v2.0.0');
        });

        test('never fails the job and removes the partial file when the section does not exist (exit 2)', () => {
            const { result, outputs, notes } = runNotesStep({ tag: 'v2.0.0-rc.1', exitCode: 2, stdout: 'partial' });
            expect(result.status).toBe(0);
            expect(outputs).toBe('has-notes=false\n');
            expect(notes).toBeNull();
            expect(result.stdout).toContain('::warning title=Release notes skipped::docs/CHANGELOG.md has no section for 2.0.0-rc.1');
        });

        test('never fails the job and leaves no file when the extracted section is blank', () => {
            const { result, outputs, notes } = runNotesStep({ stdout: '   ' });
            expect(result.status).toBe(0);
            expect(outputs).toBe('has-notes=false\n');
            expect(notes).toBeNull();
            expect(result.stdout).toContain('::warning title=Release notes skipped::docs/CHANGELOG.md section for 2.0.0 is empty');
        });

        test('never fails the job and removes the partial file on any other failure (exit 1)', () => {
            const { result, outputs, notes } = runNotesStep({ exitCode: 1, stdout: 'partial' });
            expect(result.status).toBe(0);
            expect(outputs).toBe('has-notes=false\n');
            expect(notes).toBeNull();
            expect(result.stdout).toContain('::warning title=Release notes skipped::release-notes extract failed with exit code 1');
        });
    });

    describePosix('release.yml List the merged PRs behavior', () => {
        function runListStep(exitCode, stdout = '## What\'s Changed') {
            const step = parse(readWorkflow('release.yml')).jobs['release-notes'].steps.find(candidate => candidate.id === 'list');
            const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-release-list-'));
            try {
                const { binDir, log } = makeFakeBin(workDir, ['node']);
                const githubOutput = path.join(workDir, 'github-output');
                fs.writeFileSync(githubOutput, '');
                const result = spawnSync('bash', ['-c', step.run], {
                    cwd: workDir,
                    env: {
                        ...process.env,
                        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
                        TAG: 'v2.1.0',
                        GITHUB_REPOSITORY: 'team/app',
                        RUNNER_TEMP: workDir,
                        GITHUB_OUTPUT: githubOutput,
                        FAKE_LOG: log,
                        FAKE_EXIT_NODE: String(exitCode),
                        FAKE_STDOUT: stdout,
                    },
                    encoding: 'utf8',
                });
                const listFile = path.join(workDir, 'release-notes', 'pull-requests.md');
                const leftover = fs.readdirSync(workDir).filter(name => name.startsWith('pull-requests.'));
                return { result, outputs: fs.readFileSync(githubOutput, 'utf8'), list: fs.existsSync(listFile) ? fs.readFileSync(listFile, 'utf8') : null, calls: readCalls(log), leftover };
            } finally {
                fs.rmSync(workDir, { recursive: true, force: true });
            }
        }

        test('writes the list and reports has-list=true when the script succeeds', () => {
            const { result, outputs, list, calls, leftover } = runListStep(0);
            expect([result.status, outputs, list, leftover]).toEqual([0, 'has-list=true\n', '## What\'s Changed\n', []]);
            expect(calls).toEqual(['node scripts/release-notes.js pull-requests --version 2.1.0 --repository team/app']);
        });

        test('never fails the job, and leaves no partial list when the script fails or prints nothing', () => {
            for (const [exitCode, stdout] of [[1, '## What\'s Changed'], [0, '   ']]) {
                const { result, outputs, list, leftover } = runListStep(exitCode, stdout);
                expect([result.status, outputs, list, leftover]).toEqual([0, 'has-list=false\n', null, []]);
                expect(result.stdout).toContain('::warning title=List of merged PRs skipped::');
            }
        });
    });

    test('release-checks.yml adds the What\'s New check as a job that checks releases/v* and hotfix/* branches only', () => {
        const workflow = parse(readWorkflow('release-checks.yml'));
        const jobIds = Object.keys(workflow.jobs);
        expect(jobIds.indexOf('check-whats-new')).toBeGreaterThan(jobIds.indexOf('check-copy-placeholders'));

        const job = workflow.jobs['check-whats-new'];
        // Branch protection requires the check by this exact name.
        expect(job.name).toBe('\u2705 Check What\'s New');
        expect(job.steps[0].with.ref).toBe('${{ github.event.pull_request.head.sha }}');
        expect(job.steps[1].uses).toBe(workflow.jobs['check-copy-placeholders'].steps[1].uses);
        expect(job.steps[1].with['node-version']).toBe(24);

        const step = job.steps.find(candidate => candidate.run);
        expect(step.env).toEqual({
            HEAD_REF: '${{ github.head_ref }}',
            BASE_SHA: '${{ github.event.pull_request.base.sha }}',
        });
        // An expression inside run: would let a branch name inject shell code.
        for (const candidate of job.steps) {
            expect(candidate.run || '').not.toContain('${{');
        }

        const run = step.run;
        const checkedArm = 'releases/v* | hotfix/*)';
        const releaseArm = run.indexOf(checkedArm);
        const checkCall = run.indexOf('node scripts/release-notes.js check --release --base-ref FETCH_HEAD');
        const otherArm = run.indexOf('*)', releaseArm + checkedArm.length);
        expect(releaseArm).toBeGreaterThan(-1);
        // Rollbacks and actions/* PRs carry no new release notes, so they take the arm that exits 0.
        expect(run).not.toMatch(/rollback|actions\//);
        expect(checkCall).toBeGreaterThan(releaseArm);
        expect(otherArm).toBeGreaterThan(checkCall);
        expect(run.match(/release-notes\.js/g)).toHaveLength(1);
        expect(run).toContain('git fetch --no-tags --depth=1 origin "$BASE_SHA"');
    });

    describePosix('release-checks.yml Check What\'s New behavior', () => {
        function runCheckStep(headRef, exitCode = 0) {
            const workflow = parse(readWorkflow('release-checks.yml'));
            const step = workflow.jobs['check-whats-new'].steps.find(candidate => candidate.run);

            const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-whats-new-check-'));
            try {
                const { binDir, log } = makeFakeBin(workDir, ['node', 'git']);
                const result = spawnSync('bash', ['-c', step.run], {
                    cwd: workDir,
                    env: {
                        ...process.env,
                        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
                        HEAD_REF: headRef,
                        BASE_SHA: 'b'.repeat(40),
                        FAKE_LOG: log,
                        FAKE_EXIT_NODE: String(exitCode),
                        FAKE_STDOUT: '',
                    },
                    encoding: 'utf8',
                });
                return { result, calls: readCalls(log) };
            } finally {
                fs.rmSync(workDir, { recursive: true, force: true });
            }
        }

        test.each(['releases/v2.0.0', 'hotfix/x'])('fetches the base commit and runs the release check on %s', (headRef) => {
            const { result, calls } = runCheckStep(headRef);
            expect(result.status).toBe(0);
            expect(calls).toEqual([
                `git fetch --no-tags --depth=1 origin ${'b'.repeat(40)}`,
                'node scripts/release-notes.js check --release --base-ref FETCH_HEAD',
            ]);
        });

        test.each(['releases/v2.0.0', 'hotfix/x'])('fails the job on %s with the exit code of the release check', (headRef) => {
            const { result, calls } = runCheckStep(headRef, 1);
            expect(result.status).toBe(1);
            expect(calls).toHaveLength(2);
        });

        test.each(['rollback/v1.2.3', 'actions/x', 'feature/releases/v2.0.0', 'feature/hotfix/x', 'staging'])('reports success without a check on %s', (headRef) => {
            const { result, calls } = runCheckStep(headRef, 1);
            expect(result.status).toBe(0);
            expect(calls).toEqual([]);
            expect(result.stdout.trim().split('\n')).toHaveLength(1);
            expect(result.stdout).toContain(headRef);
        });

        test('does not run a branch name as shell code', () => {
            const marker = path.join(os.tmpdir(), `sb-injection-${process.pid}`);
            const { result } = runCheckStep(`x"; touch ${marker}; "`);
            expect(result.status).toBe(0);
            expect(fs.existsSync(marker)).toBe(false);
        });
    });

    test('release-checks makes the stable Android decision on every PR into release except a rollback', () => {
        const job = parse(readWorkflow('release-checks.yml')).jobs['check-android-version'];
        expect(job.if).toBe('${{ !startsWith(github.head_ref, \'rollback/\') }}');
        expect(job.permissions).toBeUndefined();
        expect(job.steps[0].with).toEqual({ 'ref': '${{ github.event.pull_request.head.sha }}', 'persist-credentials': false });
        const step = job.steps.at(-1);
        expect(step.env).toEqual({ GITHUB_TOKEN: '${{ github.token }}', HEAD_SHA: '${{ github.event.pull_request.head.sha }}' });
        // The same flags as release.yml's decide, for a stable release, without the tag that does not exist yet.
        expect(step.run).toContain('node android/release/release-decision.mjs --prerelease false --commit "$HEAD_SHA"');
        expect(step.run).toContain('--github-repository "$GITHUB_REPOSITORY" --github-api-url "$GITHUB_API_URL" --skip-unpinned-runtime; then');
        expect(step.run).not.toContain('--allow-unpinned-runtime');
        expect(step.run).not.toContain('--exclude-tag');
    });

    test('prepare-release branches from staging into a releases/v* branch that pr-metadata accepts', () => {
        const source = readWorkflow('prepare-release.yml');
        const prMetadata = readWorkflow('pr-metadata.yml');
        expect(source).toContain('ref: staging');
        expect(source).toContain('echo "branch=releases/v$version"');
        expect(source).toContain('--base release');
        expect(source).toContain('--title "chore: release v$VERSION"');
        expect(prMetadata).toContain('releases/v* | hotfix/* | rollback/v*');
    });

    test('prepare-release scaffolds and syncs the release notes and stages exactly the files they write', () => {
        const source = readWorkflow('prepare-release.yml');
        const steps = parse(source).jobs['prepare-release'].steps;
        const bump = steps.find(step => step.name === 'Bump version and scaffold release notes');
        expect(bump).toBeDefined();
        expect(bump.env).not.toHaveProperty('GH_TOKEN');
        const scaffold = bump.run.indexOf('node scripts/release-notes.js scaffold --version "$VERSION"');
        const sync = bump.run.indexOf('node scripts/release-notes.js sync');
        expect(scaffold).toBeGreaterThan(bump.run.indexOf('node scripts/bump-version.js "$VERSION"'));
        expect(sync).toBeGreaterThan(scaffold);

        const commit = steps.find(step => step.name === 'Commit and push release branch');
        expect(commit.run).toContain('git add package.json package-lock.json public/script.js src/endpoints/horde.js docs/CHANGELOG.md public/scripts/sillybunny-whats-new.js\n');

        // PREVIOUS_TAG names the previous stable release in the PR body.
        expect(source.match(/PREVIOUS_TAG/g)).toHaveLength(2);
        expect(source).not.toContain('update-changelog-merged-prs');
        expect(source).not.toMatch(/(^|[^/])changelog\.md/m);
        expect(source).not.toContain('Latest Release');
    });

    test('prepare-release checklist starts with the release notes steps and keeps the other four', () => {
        const open = parse(readWorkflow('prepare-release.yml')).jobs['prepare-release'].steps.find(step => step.name === 'Open release PR');
        const checklist = open.run.split('\n').filter(line => line.includes('echo "- [ ]')).map(line => line.trim());
        expect(checklist).toEqual([
            'echo "- [ ] Write the release notes for v$VERSION in \\`docs/CHANGELOG.md\\`"',
            'echo "- [ ] Run \\`npm run release-notes:sync\\` to update What\'s New"',
            'echo "- [ ] Record the SillyTavern base release in the changelog"',
            'echo "- [ ] Required checks green, including Release E2E"',
            'echo "- [ ] Merge with **Create a merge commit**"',
            'echo "- [ ] After merge: tag \\`v$VERSION\\` on \\`release\\` and push only that tag"',
        ]);
    });

    test('pr-metadata lets actions/* branches change the release notes script and not the page that parses them', () => {
        const source = readWorkflow('pr-metadata.yml');
        expect(source).toContain('or . == "scripts/release-notes.js";');
        expect(source).toContain('scripts/check-copy-placeholders.js and scripts/release-notes.js."');
        expect(source).not.toContain('update-changelog-merged-prs');
        // The parser is shipped app code, which reaches release only through release PRs.
        expect(source).not.toContain('startswith("public/');
        expect(source).not.toContain('public/scripts/sillybunny');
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
        expect(workflow.on.pull_request.branches).toContain('release');
        expect(workflow.on.pull_request).not.toHaveProperty('paths');
        expect(workflow.on.pull_request).not.toHaveProperty('paths-ignore');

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
        // The one local reference: release.yml's job-level call of the shared Android smoke.
        for (const [name, local] of [
            ['release.yml', [ANDROID_SMOKE]],
            ['prepare-release.yml', []],
            ['post-release.yml', []],
            ['docker-publish.yml', []],
            ['release-checks.yml', []],
        ]) {
            const uses = [...readWorkflow(name).matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
            expect(uses.length).toBeGreaterThan(0);
            expect(uses.filter(reference => !/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(reference))).toEqual(local);
        }
        const jobs = parse(readWorkflow('release.yml')).jobs;
        expect(Object.values(jobs).map(job => job.uses).filter(Boolean)).toEqual([ANDROID_SMOKE]);
        expect(Object.values(jobs).flatMap(job => job.steps ?? []).map(step => step.uses).filter(Boolean)
            .every(reference => /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(reference))).toBe(true);
    });
});

const ANDROID_SMOKE = './.github/workflows/android-smoke.yml';
const SIGNING_SECRETS = ['ANDROID_KEYSTORE_B64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];
const DECISION_FAILED_ANNOTATION = '::error title=Release decision failed::release-decision.mjs failed. The step log says which rule or request failed.';
const MIRROR_CHECK_ANNOTATION = '::error title=Input mirror check failed::runtime-mirror.py --check failed. The step log shows why, for example a missing mirror tag.';
const SIGNING_CERT_ANNOTATION = '::error title=Signing certificate check failed::The APK signing certificate does not match android/signing-cert-sha256 or earlier releases, or could not be checked. Android refuses to update an installed app with an APK signed by a different certificate. The step log has the details.';
const JOBS_INCOMPLETE_ANNOTATION = '::error title=Android jobs incomplete::The Android build, smoke, signing and re-attach jobs did not end as the release decision requires, so no draft is created. The step log lists each result.';
const DECISION_CHANGED_ANNOTATION = '::error title=Android decision changed::The Android decision no longer holds, for example because another release was drafted while this run waited. Re-run the workflow to decide again.';
const SIGNER = 'a6f296b190227ca0f0f6327ef06f3705f026a81562b10def548addb0f668e0f3';
const OTHER_SIGNER = '88c7b96f568d4735349049df6693a0c029c71a52e45c179345f565e4634da7b8';
const HASH_A = 'a1'.repeat(32);
const HASH_B = 'b2'.repeat(32);
const describePosix = process.platform === 'win32' ? describe.skip : describe;

const releaseSource = readWorkflow('release.yml');
const release = parse(releaseSource);
const jobs = release.jobs;
const needsOf = job => [job.needs ?? []].flat();
const stepNamed = (job, name) => job.steps.find(step => step.name === name);
const stepIndex = (job, name) => job.steps.findIndex(step => step.name === name);

describe('Android APK release jobs', () => {
    test('the job graph decides, builds or re-attaches, runs the smoke, signs, then drafts', () => {
        expect(Object.keys(jobs)).toEqual(['decide', 'release-notes', 'build-assets', 'android-build', 'android-smoke', 'android-sign', 'android-reattach', 'draft-release']);
        expect(Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, needsOf(job)]))).toEqual({
            'decide': [],
            'release-notes': [],
            'build-assets': ['decide'],
            'android-build': ['decide'],
            'android-smoke': ['decide'],
            'android-sign': ['decide', 'android-build', 'android-smoke'],
            'android-reattach': ['decide', 'android-smoke'],
            'draft-release': ['decide', 'release-notes', 'build-assets', 'android-build', 'android-smoke', 'android-sign', 'android-reattach'],
        });
        expect(Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, job.if]))).toEqual({
            'decide': undefined,
            'release-notes': undefined,
            'build-assets': undefined,
            'android-build': 'needs.decide.outputs.android == \'build\'',
            'android-smoke': 'needs.decide.outputs.android-smoke == \'true\'',
            // A release never signs an APK whose smoke did not pass, and re-attaches without smoke only when decide skipped it.
            'android-sign': 'needs.decide.outputs.android == \'build\' && needs.android-smoke.outputs.outcome == \'passed\'',
            'android-reattach': '${{ !cancelled() && needs.decide.result == \'success\' && needs.decide.outputs.android == \'reattach\' && ((needs.decide.outputs.android-smoke == \'true\' && needs.android-smoke.result == \'success\' && needs.android-smoke.outputs.outcome == \'passed\') || (needs.decide.outputs.android-smoke == \'false\' && needs.android-smoke.result == \'skipped\')) }}',
            'draft-release': '${{ !cancelled() && needs.decide.result == \'success\' && needs.build-assets.result == \'success\' }}',
        });
        expect(jobs.decide.outputs).toEqual({
            'prerelease': '${{ steps.tag.outputs.prerelease }}',
            'android': '${{ steps.android.outputs.action }}',
            'android-smoke': '${{ steps.smoke.outputs.run }}',
            'default-ref': '${{ steps.android.outputs.default-ref }}',
            'inputs-hash': '${{ steps.android.outputs.inputs-hash }}',
            'previous-tag': '${{ steps.android.outputs.previous-tag }}',
            'expected-signing-cert': '${{ steps.android.outputs.expected-signing-cert }}',
        });
        // Tag validation moved into decide unchanged, so nothing downstream runs for a bad tag.
        expect(stepIndex(jobs.decide, 'Validate tag')).toBeLessThan(stepIndex(jobs.decide, 'Decide the Android APKs'));
        expect(jobs['draft-release'].steps.some(step => step.id === 'tag')).toBe(false);
    });

    test('each job has least-privilege permissions', () => {
        expect(release.permissions).toEqual({ contents: 'read' });
        expect(Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, job.permissions]))).toEqual({
            // Draft releases are listed only to a token with push access, and the versionCode rule counts them.
            'decide': { 'contents': 'write' },
            // The job that reads the changelog and the titles of pull requests never holds write access.
            'release-notes': { 'contents': 'read', 'pull-requests': 'read' },
            'build-assets': { 'contents': 'read' },
            'android-build': { 'contents': 'read' },
            'android-smoke': { 'contents': 'read' },
            'android-sign': { 'contents': 'read' },
            'android-reattach': { 'contents': 'read' },
            'draft-release': { 'contents': 'write', 'id-token': 'write', 'attestations': 'write' },
        });
    });

    test('every job has a realistic timeout except the reusable-workflow call, where GitHub forbids one', () => {
        expect(Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, job['timeout-minutes']]))).toEqual({
            'decide': 15,
            'release-notes': 10,
            'build-assets': 15,
            'android-build': 120,
            'android-smoke': undefined,
            'android-sign': 20,
            'android-reattach': 20,
            'draft-release': 30,
        });
    });

    test('the smoke is the shared android-smoke.yml, called with the decided default-ref and nothing else', () => {
        expect(jobs['android-smoke']).toEqual({
            'needs': 'decide',
            'if': 'needs.decide.outputs.android-smoke == \'true\'',
            'permissions': { contents: 'read' },
            'uses': ANDROID_SMOKE,
            'with': { 'default-ref': '${{ needs.decide.outputs.default-ref }}' },
        });
        const smoke = parse(readWorkflow('android-smoke.yml'));
        expect(Object.keys(smoke.on)).toEqual(['workflow_call']);
        expect(Object.keys(smoke.on.workflow_call.inputs)).toEqual(['default-ref', 'staging-sha']);
        expect(Object.keys(smoke.on.workflow_call.outputs)).toEqual(['outcome']);
    });

    test('decide keeps its re-attach smoke file patterns in sync with bootstrap-smoke.yml', () => {
        const smokeStep = stepNamed(jobs.decide, 'Decide whether Android smoke is needed');
        const bootstrapDetect = parse(readWorkflow('bootstrap-smoke.yml')).jobs['android-changes'].steps.find(step => step.id === 'detect');
        expect(smokeStep.id).toBe('smoke');
        expect(smokeStep.env.ACTION).toBe('${{ steps.android.outputs.action }}');
        expect(smokeStep.env.PREVIOUS_TAG).toBe('${{ steps.android.outputs.previous-tag }}');
        const patterns = text => text.split('\n').map(line => line.trim()).filter(Boolean);
        expect(patterns(smokeStep.env.ANDROID_FILES)).toEqual(patterns(bootstrapDetect.env.ANDROID_FILES));
    });

    test('only the signing job uses the android-signing environment, and only its signing step sees the secrets', () => {
        for (const [id, job] of Object.entries(jobs)) {
            expect([id, job.environment]).toEqual([id, id === 'android-sign' ? 'android-signing' : undefined]);
            expect([id, job.secrets]).toEqual([id, undefined]);
        }
        const signStep = jobs['android-sign'].steps.find(step => step.id === 'sign');
        expect(signStep.env).toEqual(Object.fromEntries(SIGNING_SECRETS.map(name => [name, `\${{ secrets.${name} }}`])));
        expect([...releaseSource.matchAll(/secrets\.(\w+)/g)].map(match => match[1]).sort()).toEqual([...SIGNING_SECRETS].sort());
        const otherSteps = Object.values(jobs).flatMap(job => job.steps ?? []).filter(step => step !== signStep);
        expect(otherSteps.filter(step => JSON.stringify(step).includes('secrets.'))).toEqual([]);
        expect(signStep.run).toContain('bash android/release/sign-release-apks.sh "$RUNNER_TEMP/android-unsigned" "$RUNNER_TEMP/android-release"');
        // The keystore never outlives the job, even when signing fails.
        expect(stepNamed(jobs['android-sign'], 'Delete the keystore')).toEqual({
            name: 'Delete the keystore',
            if: 'always()',
            run: 'rm -f android/.gradle/signing/release.keystore',
        });
    });

    test('nothing caches or uploads android/.gradle/', () => {
        const steps = Object.values(jobs).flatMap(job => job.steps ?? []);
        expect(steps.filter(step => String(step.uses).startsWith('actions/cache'))).toEqual([]);
        const uploads = steps.filter(step => String(step.uses).startsWith('actions/upload-artifact@'));
        expect(uploads.length).toBeGreaterThan(0);
        for (const upload of uploads) {
            expect(upload.with.path).not.toMatch(/\.gradle/);
        }
        for (const job of ['android-build', 'android-sign', 'android-reattach']) {
            expect(jobs[job].steps[0]).toMatchObject({ name: 'Checkout tag', with: { 'persist-credentials': false } });
        }
        expect(stepNamed(jobs['draft-release'], 'Checkout tag')).toMatchObject({ with: { 'persist-credentials': false } });
        expect(jobs['draft-release'].concurrency).toEqual({
            group: 'draft-release-android-draft',
            'cancel-in-progress': false,
        });
    });

    test('decide passes --skip-unpinned-runtime, never --allow-unpinned-runtime, and announces a skip', () => {
        const step = stepNamed(jobs.decide, 'Decide the Android APKs');
        expect(step.id).toBe('android');
        expect(step.env).toEqual({ GITHUB_TOKEN: '${{ github.token }}', TAG: '${{ github.ref_name }}', PRERELEASE: '${{ steps.tag.outputs.prerelease }}' });
        expect(step.run).toContain('node android/release/release-decision.mjs --prerelease "$PRERELEASE" --commit "$GITHUB_SHA"');
        expect(step.run).toContain('--exclude-tag "$TAG"');
        expect(step.run).toContain('--skip-unpinned-runtime');
        expect(releaseSource).not.toContain('--allow-unpinned-runtime');
        expect(step.run).toContain('echo \'::notice title=Android APKs skipped::android/runtime.lock does not pin the Node or npm payload yet, so this release is drafted without APKs.\'');
        expect(step.run).toContain('>> "$GITHUB_STEP_SUMMARY"');
    });

    test('decide checks the input mirror right after the decision, only for a build and without a token', () => {
        expect(stepIndex(jobs.decide, 'Check the input mirror')).toBe(stepIndex(jobs.decide, 'Decide the Android APKs') + 1);
        const step = stepNamed(jobs.decide, 'Check the input mirror');
        expect(step.if).toBe('steps.android.outputs.action == \'build\'');
        expect([step.env, jobs.decide.env, release.env]).toEqual([undefined, undefined, undefined]);
        expect(step.run).toContain('if ! python3 -I -B android/runtime/runtime-mirror.py --check; then');
        expect(step.run).toContain(`echo '${MIRROR_CHECK_ANNOTATION}'`);
    });

    test('the build runs the one recipe script with only the channel and an output directory', () => {
        const build = jobs['android-build'];
        const runs = build.steps.map(step => step.run).filter(Boolean);
        expect(runs).toContain('bash android/release/build-release-apks.sh "$DEFAULT_REF" "$RUNNER_TEMP/android-unsigned"');
        expect(stepNamed(build, 'Build the unsigned APKs and the sources archive').env).toEqual({ DEFAULT_REF: '${{ needs.decide.outputs.default-ref }}' });
        // Every option that changes the APK bytes lives in the recipe, which inputsHash covers.
        expect(releaseSource).not.toMatch(/gradlew|fetch-termux|fetch-node|build-npm|build-sources|notices\.py|includeX86_64|-PdefaultRef/);
        // Both are downloaded after the signing approval, which can wait up to 30 days.
        expect(stepNamed(build, 'Upload the unsigned APKs').with).toMatchObject({ 'name': 'android-unsigned-apks', 'path': '${{ runner.temp }}/android-unsigned/SillyBunny-android-*-unsigned.apk', 'retention-days': 30 });
        expect(stepNamed(build, 'Upload the sources archive').with).toMatchObject({ 'name': 'android-sources', 'path': '${{ runner.temp }}/android-unsigned/SillyBunny-android-sources.tar.zst', 'retention-days': 30 });
    });

    test('the signing job writes android-update.json from the signed APKs with the tools required', () => {
        const step = stepNamed(jobs['android-sign'], 'Write android-update.json');
        expect(step.run).toMatch(/^node android\/release\/update-manifest\.mjs --prerelease "\$PRERELEASE" --release-tag "\$TAG" /);
        for (const part of ['--inputs-hash "$INPUTS_HASH"', '--signing-cert-sha256 "$CERTIFICATE"', '--min-sdk "$MIN_SDK"', '--verify-tools require',
            '--apk "arm64-v8a=$RUNNER_TEMP/android-release/SillyBunny-android-arm64-v8a.apk"',
            '--out "$RUNNER_TEMP/android-release/android-update.json"']) {
            expect(step.run).toContain(part);
        }
        expect(stepIndex(jobs['android-sign'], 'Delete the keystore')).toBeLessThan(stepIndex(jobs['android-sign'], 'Write android-update.json'));
        expect(stepNamed(jobs['android-sign'], 'Upload the signed APKs and android-update.json').with).toMatchObject({ name: 'android-release', path: '${{ runner.temp }}/android-release' });
        expect(stepNamed(jobs['android-reattach'], 'Upload the APKs and android-update.json').with).toMatchObject({ name: 'android-release', path: '${{ runner.temp }}/android-release' });
    });

    test('the draft job adds the APKs, the manifest and the sources archive to SHA256SUMS and the attestation, and attaches the manifest last', () => {
        const draft = jobs['draft-release'];
        expect(draft.steps.map(step => step.name)).toEqual([
            'Check the Android jobs',
            'Checkout tag',
            'Setup Node.js',
            'Download the APKs and android-update.json',
            'Download the sources archive',
            'Check the APKs against android-update.json',
            'Check the Android decision again',
            'Download built tarballs',
            'Download release notes',
            'Collect release assets',
            'Attest release assets',
            'Stage attestation bundle',
            'Create draft release',
            'Attach android-update.json',
        ]);
        expect(stepNamed(draft, 'Check the Android decision again').env).toEqual({
            GITHUB_TOKEN: '${{ github.token }}',
            TAG: '${{ github.ref_name }}',
            PRERELEASE: '${{ needs.decide.outputs.prerelease }}',
            ANDROID: '${{ needs.decide.outputs.android }}',
            INPUTS_HASH: '${{ needs.decide.outputs.inputs-hash }}',
            PREVIOUS_TAG: '${{ needs.decide.outputs.previous-tag }}',
        });
        expect(stepNamed(draft, 'Download the APKs and android-update.json')).toMatchObject({
            if: 'needs.decide.outputs.android != \'skip\'',
            with: { name: 'android-release', path: '${{ runner.temp }}/android-release' },
        });
        expect(stepNamed(draft, 'Download the sources archive')).toMatchObject({
            if: 'needs.decide.outputs.android == \'build\'',
            with: { name: 'android-sources', path: '${{ runner.temp }}/android-sources' },
        });
        const collect = stepNamed(draft, 'Collect release assets');
        expect(collect.run).toContain('for file in "$RUNNER_TEMP/android-release"/* "$RUNNER_TEMP/android-sources"/*; do');
        expect(collect.run.indexOf('android-release')).toBeLessThan(collect.run.indexOf('sha256sum -- * > SHA256SUMS'));
        expect(stepNamed(draft, 'Attest release assets').with).toEqual({ 'subject-path': '${{ steps.assets.outputs.dir }}/*' });
        expect(stepNamed(draft, 'Create draft release').env.PRERELEASE).toBe('${{ needs.decide.outputs.prerelease }}');
        expect(stepNamed(draft, 'Attach android-update.json')).toMatchObject({
            if: 'needs.decide.outputs.android != \'skip\'',
            env: { GITHUB_TOKEN: '${{ github.token }}', RELEASE_URL: '${{ steps.release.outputs.url }}', ASSET_DIR: '${{ steps.assets.outputs.dir }}' },
        });
        expect(stepNamed(draft, 'Attach android-update.json').run).toContain('node android/release/attach-update-manifest.mjs --repository "$GITHUB_REPOSITORY"');
        // Nothing ever publishes, deletes or replaces a release or its assets.
        expect(releaseSource).not.toMatch(/gh release (edit|delete|upload)|--clobber|draft=false|--draft=false/);
    });

    test('every path to the android-release upload and to the draft checks the signing certificate first', () => {
        const order = (job, names) => {
            const indexes = names.map(name => stepIndex(job, name));
            expect([names, indexes.every(index => index >= 0)]).toEqual([names, true]);
            expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
            return indexes;
        };
        const checks = [
            [jobs['android-sign'], ['Sign the APKs', 'Delete the keystore', 'Check the signing certificate', 'Write android-update.json', 'Upload the signed APKs and android-update.json']],
            [jobs['android-reattach'], ['Download and check the previous release\'s APKs', 'Check the signing certificate', 'Upload the APKs and android-update.json']],
            [jobs['draft-release'], ['Download the APKs and android-update.json', 'Check the APKs against android-update.json', 'Check the Android decision again',
                'Collect release assets', 'Attest release assets', 'Create draft release', 'Attach android-update.json']],
        ];
        for (const [job, names] of checks) {
            const check = order(job, names)[names.findIndex(name => name.startsWith('Check the signing certificate') || name === 'Check the Android decision again')];
            const step = job.steps[check];
            expect(step.if).toBeUndefined();
            expect(step['continue-on-error']).toBeUndefined();
            expect(step.run).toMatch(/node android\/release\/release-decision\.mjs --check-signing-cert "\$(CERTIFICATE|certificate)" \\\n\s+--expected-signing-cert "\$(EXPECTED|expected)"/);
            // No later step overrides the default success() condition, so nothing runs after a failed check.
            const later = job.steps.slice(check + 1).filter(candidate => /always\(\)|failure\(\)|cancelled\(\)/.test(String(candidate.if ?? '')));
            expect(later).toEqual([]);
        }
        expect(stepNamed(jobs['android-sign'], 'Check the signing certificate').env).toEqual({
            EXPECTED: '${{ needs.decide.outputs.expected-signing-cert }}',
            CERTIFICATE: '${{ steps.sign.outputs.certificate }}',
        });
        expect(stepNamed(jobs['android-reattach'], 'Check the signing certificate').env).toEqual({ EXPECTED: '${{ needs.decide.outputs.expected-signing-cert }}' });
        // The draft compares the manifest it attaches with the decision it has just made again, not with decide's.
        const again = stepNamed(jobs['draft-release'], 'Check the Android decision again').run;
        expect(again).toContain('certificate=$(jq -r \'.signingCertSha256\' "$RUNNER_TEMP/android-release/android-update.json")');
        expect(again).toContain('expected=$(jq -r \'.expectedSigningCert // empty\' "$decision")');
        expect(again.indexOf('> "$decision"')).toBeLessThan(again.indexOf('--check-signing-cert'));
    });

    test('CODEOWNERS covers the Android app and its signing path', () => {
        const owners = readFileSync(path.join(repoRoot, '.github', 'CODEOWNERS'), 'utf8').split('\n');
        expect(owners).toContain('/android/** @TheLonelyDevil9 @Geechan');
        expect(owners).toContain('/.github/workflows/** @TheLonelyDevil9 @Geechan');
    });
});

describe('Android release scripts', () => {
    test('the build recipe reads the pinned inputs only from the input mirror and the pinned digests, unsigned and without x86_64', () => {
        const recipe = readRepoFile('android/release/build-release-apks.sh');
        // build-sources.sh caches the Node source files from the mirror before build-npm.py reads them offline.
        const order = [
            'run_step fetch-termux bash "$runtime/fetch-termux.sh" --mirror-only\n',
            'run_step fetch-node python3 -I -B "$runtime/fetch-node.py" --abi arm64-v8a',
            'run_step build-sources bash "$runtime/build-sources.sh" --mirror-only --require-node --output "$out/SillyBunny-android-sources.tar.zst"',
            'run_step build-npm python3 -I -B "$runtime/build-npm.py" --offline\n',
            // fetch-bun.py reads the Bun archives that build-sources.sh cached, so it cannot run before that step.
            'run_step fetch-bun python3 -I -B "$runtime/fetch-bun.py" --from-lock --if-pinned --offline --abi arm64-v8a\n',
            'run_step check-staged-runtime node "$root/android/release/check-staged-runtime.mjs"',
            './gradlew --no-daemon --console=plain "-PdefaultRef=$2" :app:assembleRelease',
        ].map(line => recipe.indexOf(line));
        expect(order.every(index => index > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        const commands = recipe.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n');
        expect(commands).not.toMatch(/--local|--fetch-release|--with-bun|includeX86_64|-PrequireRuntime|sillybunny\.(node|bun)Dir/);
    });

    test('the smoke build keeps the origin fallback of the input mirror', () => {
        // A pin refresh PR's smoke builds pins that only the merge to staging mirrors.
        expect(readRepoFile('.github/workflows/android-smoke.yml')).not.toContain('--mirror-only');
    });

    test('the signing script zipaligns before signing, signs v2 and v3 only, and passes passwords by reference', () => {
        const script = readRepoFile('android/release/sign-release-apks.sh');
        const align = script.indexOf('"$tools/zipalign" -P 16 -f 4 "$unsigned" "$aligned"');
        const sign = script.indexOf('"$tools/apksigner" sign');
        expect(align).toBeGreaterThan(0);
        expect(sign).toBeGreaterThan(align);
        expect(script).toContain('--v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false');
        expect(script).toContain('--ks-pass env:ANDROID_KEYSTORE_PASSWORD');
        expect(script).toContain('--key-pass env:ANDROID_KEY_PASSWORD');
        expect(script).toContain('keystore="$root/android/.gradle/signing/release.keystore"');
        expect(script).toContain('trap cleanup EXIT');
        expect(script).toContain('verify --min-sdk-version "$min_sdk" --max-sdk-version "$target_sdk" --verbose --print-certs');
    });
});

// A runtime.lock whose node and npm pins fix their payloads.
const pinnedBinary = abi => ({
    repository: 'ghcr.io/sillybunnyteam/sillybunny-android-runtime',
    tag: `node-24.22.0-1494da0071c0-${abi}`,
    digest: `sha256:${(abi === 'arm64-v8a' ? '1' : '2').repeat(64)}`,
    sha256: (abi === 'arm64-v8a' ? '3' : '4').repeat(64),
    size: abi === 'arm64-v8a' ? 4096 : 2048,
});
const PINNED_LOCK = {
    schema: 1,
    node: {
        version: '24.22.0',
        source: { tarball: 'node-v24.22.0.tar.xz', tarballSha256: 'f'.repeat(64) },
        patchSet: { sha256: '1494da0071c0'.padEnd(64, '0') },
        binaries: { 'arm64-v8a': pinnedBinary('arm64-v8a') },
    },
    npm: { version: '11.19.1', source: 'node' },
};
const UNPINNED_LOCK = {
    ...PINNED_LOCK,
    node: { ...PINNED_LOCK.node, binaries: { ...PINNED_LOCK.node.binaries, 'arm64-v8a': { ...pinnedBinary('arm64-v8a'), digest: null, sha256: null, size: null } } },
};

function manifestFixture({ versionCode = 1, prerelease = false, inputsHash = HASH_A, releaseTag, assets, signingCertSha256 = SIGNER } = {}) {
    return {
        schema: 1,
        versionCode,
        versionName: `1.${versionCode}.0`,
        prerelease,
        releaseTag: releaseTag ?? (prerelease ? `v2.${versionCode}.0-rc.1` : `v2.${versionCode}.0`),
        defaultRef: prerelease ? 'staging' : 'release',
        minSdk: 29,
        signingCertSha256,
        inputsHash,
        assets: assets ?? {
            'arm64-v8a': { name: 'SillyBunny-android-arm64-v8a.apk', sha256: 'cd'.repeat(32), size: 131073 },
        },
        runtime: { node: '24.22.0', bun: null, git: '2.56.0', bash: '5.3.20', npm: '11.19.1' },
    };
}

const releaseOf = (manifest, extra = {}) => ({ tag: manifest.releaseTag, draft: false, prerelease: manifest.prerelease, publishedAt: '2026-10-01T00:00:00Z', manifest, ...extra });
const decide = ({ previous = [], ...rest } = {}) => decideRelease({
    prerelease: false, inputsHash: HASH_B, versionCode: 2, versionName: '1.2.0', minAppVersion: 1n, runtimeLock: PINNED_LOCK, signingCert: SIGNER, previous, ...rest,
});

/** The JSON details after the given lead of an error message. */
function detailsOf(error, lead) {
    expect(error.message.slice(0, lead.length + 2)).toBe(`${lead} {`);
    return JSON.parse(error.message.slice(lead.length + 1));
}

function thrown(run) {
    try {
        run();
    } catch (error) {
        return error;
    }
    throw new Error('expected an error');
}

describe('the decision with an unpinned runtime.lock (--skip-unpinned-runtime)', () => {
    test('skips the APKs when no earlier release carries android-update.json', () => {
        const decision = decide({ runtimeLock: UNPINNED_LOCK, skipUnpinnedRuntime: true });
        expect(decision).toMatchObject({ action: 'skip', previous: null, prerelease: false, defaultRef: 'release', unpinnedRuntime: ['node'] });
        expect(decision.reasons).toEqual(['android/runtime.lock does not pin the Node or npm payload yet and no earlier release has an android-update.json, so this release is drafted without APKs: {"code":"unpinned-runtime-skip","unpinned":["node"]}']);
        expect(decide({ prerelease: true, runtimeLock: UNPINNED_LOCK, skipUnpinnedRuntime: true })).toMatchObject({ action: 'skip', defaultRef: 'staging' });
    });

    test('fails before anything is drafted once a release, even a draft, carries android-update.json', () => {
        for (const previous of [
            [releaseOf(manifestFixture({ versionCode: 1 }))],
            [releaseOf(manifestFixture({ versionCode: 1, prerelease: true }), { draft: true, publishedAt: null })],
        ]) {
            const error = thrown(() => decide({ runtimeLock: UNPINNED_LOCK, skipUnpinnedRuntime: true, previous }));
            expect(error).toBeInstanceOf(ReleaseToolError);
            expect(detailsOf(error, 'android/runtime.lock does not pin the Node or npm payload yet, and an earlier release has an android-update.json, so this release would become the newest one without it. Pin them first:')).toEqual({
                code: 'unpinned-runtime-after-android-release',
                unpinned: ['node'],
                release: previous[0].tag,
                draft: previous[0].draft,
            });
        }
    });

    test('has no effect once the runtime is pinned, and cannot be combined with --allow-unpinned-runtime', () => {
        expect(decide({ skipUnpinnedRuntime: true })).toMatchObject({ action: 'build', versionCode: 2 });
        const previous = [releaseOf(manifestFixture({ versionCode: 2, inputsHash: HASH_B }))];
        expect(decide({ skipUnpinnedRuntime: true, previous })).toMatchObject({ action: 'reattach', previous: { tag: 'v2.2.0' } });
        const error = thrown(() => decide({ runtimeLock: UNPINNED_LOCK, skipUnpinnedRuntime: true, allowUnpinnedRuntime: true }));
        expect(error).toBeInstanceOf(UsageError);
        expect(detailsOf(error, 'allowUnpinnedRuntime and skipUnpinnedRuntime cannot be used together:').code).toBe('conflicting-options');
    });
});

function stagedFixture() {
    const tarball = { filename: 'node-v24.22.0.tar.xz', sha256: 'f'.repeat(64), url: 'https://nodejs.org/dist/v24.22.0/node-v24.22.0.tar.xz' };
    const nodeJson = {
        schema: 1,
        version: '24.22.0',
        abis: Object.fromEntries(['arm64-v8a'].map(abi => [abi, { sha256: pinnedBinary(abi).sha256, size: pinnedBinary(abi).size }])),
        source: {
            kind: 'ghcr',
            repository: 'ghcr.io/sillybunnyteam/sillybunny-android-runtime',
            patchSetSha256: PINNED_LOCK.node.patchSet.sha256,
            artifacts: Object.fromEntries(['arm64-v8a'].map(abi => [abi, { tag: pinnedBinary(abi).tag, digest: pinnedBinary(abi).digest }])),
            tarball,
        },
    };
    const npmJson = { schema: 1, version: '11.19.1', sha256: '5'.repeat(64), size: 1000, files: 10, contentBytes: 2000, source: { kind: 'node-source-tarball', node: '24.22.0', tarball } };
    return { nodeJson, npmJson };
}

describe('the staged runtime check (check-staged-runtime.mjs)', () => {
    test('accepts Node fetched from the pinned digests and npm from the pinned Node source', () => {
        expect(stagedRuntimeProblems({ runtimeLock: PINNED_LOCK, ...stagedFixture() })).toEqual([]);
    });

    test('refuses an unpinned lock, --local Node, extra ABIs and payloads that differ from the pins', () => {
        const problems = mutate => {
            const fixture = stagedFixture();
            mutate(fixture);
            return stagedRuntimeProblems({ runtimeLock: PINNED_LOCK, ...fixture }).map(problem => `${problem.code} ${problem.file} ${problem.field}`);
        };
        expect(stagedRuntimeProblems({ runtimeLock: UNPINNED_LOCK, ...stagedFixture() })).toEqual([{ code: 'runtime-unpinned', unpinned: ['node'] }]);
        expect(problems(({ nodeJson }) => {
            nodeJson.source = { kind: 'local', tarball: nodeJson.source.tarball };
        })).toEqual([
            'mismatch node.json source.kind',
            'mismatch node.json source.repository',
            'mismatch node.json source.patchSetSha256',
            'mismatch node.json source.artifacts',
            'mismatch node.json source.artifacts.arm64-v8a',
        ]);
        expect(problems(({ nodeJson }) => {
            nodeJson.abis.x86_64 = { sha256: '6'.repeat(64), size: 1 };
        })).toEqual(['mismatch node.json abis']);
        expect(problems(({ nodeJson }) => {
            nodeJson.abis['arm64-v8a'].size += 1;
            nodeJson.source.artifacts['arm64-v8a'].digest = `sha256:${'7'.repeat(64)}`;
        })).toEqual(['mismatch node.json source.artifacts.arm64-v8a', 'mismatch node.json abis.arm64-v8a']);
        expect(problems(({ nodeJson, npmJson }) => {
            delete nodeJson.source.tarball;
            npmJson.version = '11.0.0';
            npmJson.source.node = '22.0.0';
            delete npmJson.sha256;
        })).toEqual([
            'mismatch node.json source.tarball',
            'mismatch npm.json version',
            'mismatch npm.json source.node',
            'invalid npm.json sha256',
        ]);
        expect(stagedRuntimeProblems({ runtimeLock: PINNED_LOCK, nodeJson: null, npmJson: [] })).toEqual([
            { code: 'not-an-object', file: 'node.json' },
            { code: 'not-an-object', file: 'npm.json' },
        ]);
    });

    test('the command line also compares the staged files with their records', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'release-staged-runtime-'));
        try {
            const lock = JSON.parse(JSON.stringify(PINNED_LOCK));
            const { nodeJson, npmJson } = stagedFixture();
            const write = (file, bytes) => {
                mkdirSync(path.dirname(file), { recursive: true });
                writeFileSync(file, bytes);
            };
            for (const abi of ['arm64-v8a']) {
                const bytes = randomBytes(lock.node.binaries[abi].size);
                write(path.join(dir, 'node-out', abi, 'libnode.so'), bytes);
                lock.node.binaries[abi].sha256 = createHash('sha256').update(bytes).digest('hex');
                nodeJson.abis[abi].sha256 = lock.node.binaries[abi].sha256;
            }
            const npmZip = randomBytes(1000);
            npmJson.sha256 = createHash('sha256').update(npmZip).digest('hex');
            write(path.join(dir, 'npm-out', 'npm.zip'), npmZip);
            write(path.join(dir, 'runtime.lock'), JSON.stringify(lock));
            write(path.join(dir, 'node-out', 'node.json'), JSON.stringify(nodeJson));
            write(path.join(dir, 'npm-out', 'npm.json'), JSON.stringify(npmJson));
            const run = () => spawnSync(process.execPath, [path.join(repoRoot, 'android', 'release', 'check-staged-runtime.mjs'),
                '--runtime-lock', path.join(dir, 'runtime.lock'), '--node-out', path.join(dir, 'node-out'), '--npm-out', path.join(dir, 'npm-out')], { encoding: 'utf8' });
            const passed = run();
            expect([passed.status, passed.stderr]).toEqual([0, '']);
            expect(JSON.parse(passed.stdout)).toEqual({ node: '24.22.0', bun: null, npm: '11.19.1', abis: ['arm64-v8a'], source: 'ghcr', tarball: 'node-v24.22.0.tar.xz' });
            write(path.join(dir, 'npm-out', 'npm.zip'), Buffer.concat([npmZip.subarray(1), Buffer.from('x')]));
            const failed = run();
            expect(failed.status).toBe(1);
            const details = JSON.parse(/^check-staged-runtime: Staged Node, npm and Bun payloads failed the check against android\/runtime\.lock: (\{.*\})\n$/.exec(failed.stderr)[1]);
            expect(details).toMatchObject({ code: 'staged-runtime-mismatch', problems: [{ code: 'mismatch', file: 'npm.zip', field: 'bytes' }] });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

// A lock that also pins Bun by its release archives, and the bun.json that fetch-bun.py --from-lock stages for it.
const BUN_ARCHIVES = {
    'arm64-v8a': { asset: 'bun-linux-aarch64-android.zip', member: 'bun-linux-aarch64-android/bun', sha256: '7'.repeat(64), size: 4000, binarySha256: '8'.repeat(64), binarySize: 9000 },
    'x86_64': { asset: 'bun-linux-x64-android.zip', member: 'bun-linux-x64-android/bun', sha256: '9'.repeat(64), size: 4100, binarySha256: 'a'.repeat(64), binarySize: 9100 },
};
const BUN_PIN = {
    version: '1.4.5',
    source: {
        repository: 'https://github.com/oven-sh/bun',
        tag: 'bun-v1.4.5',
        commit: 'b'.repeat(40),
        webkit: { repository: 'https://github.com/oven-sh/WebKit', commit: 'c'.repeat(40) },
    },
    archives: BUN_ARCHIVES,
};
const PINNED_BUN_LOCK = { ...PINNED_LOCK, bun: BUN_PIN };

function stagedBunFixture(abis = ['arm64-v8a']) {
    const { repository, tag, commit, webkit } = BUN_PIN.source;
    return {
        schema: 1,
        version: BUN_PIN.version,
        abis: Object.fromEntries(abis.map(abi => [abi, { sha256: BUN_ARCHIVES[abi].binarySha256, size: BUN_ARCHIVES[abi].binarySize }])),
        source: {
            kind: 'lock',
            repository,
            tag,
            commit,
            webkit,
            // fetch-bun.py records the lock's archive pin and the URL it read, as the lock names them.
            archives: Object.fromEntries(abis.map(abi => [abi, { ...BUN_ARCHIVES[abi], url: `https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/${BUN_ARCHIVES[abi].asset}` }])),
        },
    };
}

describe('the staged Bun check (check-staged-runtime.mjs)', () => {
    const problemsOf = (mutate, runtimeLock = PINNED_BUN_LOCK) => {
        const fixture = { ...stagedFixture(), bunJson: stagedBunFixture() };
        mutate(fixture);
        return stagedRuntimeProblems({ runtimeLock, ...fixture }).map(problem => `${problem.code} ${problem.file} ${problem.field}`);
    };

    test('accepts the Bun that fetch-bun.py staged from the pinned archives, and ignores bun.json while the lock pins null', () => {
        expect(problemsOf(() => {})).toEqual([]);
        expect(problemsOf(fixture => {
            fixture.bunJson = null;
        }, PINNED_LOCK)).toEqual([]);
        expect(problemsOf(fixture => {
            fixture.bunJson = { schema: 7 };
        }, { ...PINNED_LOCK, bun: null })).toEqual([]);
    });

    test('refuses a missing bun.json, a Bun that did not come from the lock and every field that differs from the pin', () => {
        expect(problemsOf(fixture => {
            delete fixture.bunJson;
        })).toEqual(['not-an-object bun.json undefined']);
        expect(problemsOf(fixture => {
            fixture.bunJson.source.kind = 'github-release';
        })).toEqual(['mismatch bun.json source.kind']);
        expect(problemsOf(fixture => {
            fixture.bunJson.version = '1.4.6';
            fixture.bunJson.source.tag = 'bun-v1.4.6';
            fixture.bunJson.source.commit = 'd'.repeat(40);
            fixture.bunJson.source.webkit = null;
        })).toEqual(['mismatch bun.json version', 'mismatch bun.json source.tag', 'mismatch bun.json source.commit', 'mismatch bun.json source.webkit']);
        expect(problemsOf(fixture => {
            fixture.bunJson.abis['arm64-v8a'].sha256 = 'e'.repeat(64);
            fixture.bunJson.source.archives['arm64-v8a'].size += 1;
        })).toEqual(['mismatch bun.json abis.arm64-v8a', 'mismatch bun.json source.archives.arm64-v8a']);
        expect(problemsOf(fixture => {
            fixture.bunJson = stagedBunFixture(['arm64-v8a', 'x86_64']);
        })).toEqual(['mismatch bun.json abis', 'mismatch bun.json source.archives']);
        expect(problemsOf(fixture => {
            fixture.bunJson.abis = {};
        })).toEqual(['mismatch bun.json abis', 'mismatch bun.json abis.arm64-v8a']);
    });

    test('the command line compares each libbun.so with the lock and refuses an ABI that is not a release ABI', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'release-staged-bun-'));
        try {
            const write = (file, bytes) => {
                mkdirSync(path.dirname(file), { recursive: true });
                writeFileSync(file, bytes);
            };
            const lock = JSON.parse(JSON.stringify(PINNED_BUN_LOCK));
            const { nodeJson, npmJson } = stagedFixture();
            const nodeBytes = randomBytes(lock.node.binaries['arm64-v8a'].size);
            write(path.join(dir, 'node-out', 'arm64-v8a', 'libnode.so'), nodeBytes);
            lock.node.binaries['arm64-v8a'].sha256 = createHash('sha256').update(nodeBytes).digest('hex');
            nodeJson.abis['arm64-v8a'].sha256 = lock.node.binaries['arm64-v8a'].sha256;
            const npmZip = randomBytes(1000);
            npmJson.sha256 = createHash('sha256').update(npmZip).digest('hex');
            write(path.join(dir, 'npm-out', 'npm.zip'), npmZip);
            write(path.join(dir, 'node-out', 'node.json'), JSON.stringify(nodeJson));
            write(path.join(dir, 'npm-out', 'npm.json'), JSON.stringify(npmJson));
            const bunBytes = randomBytes(BUN_ARCHIVES['arm64-v8a'].binarySize);
            lock.bun.archives['arm64-v8a'].binarySha256 = createHash('sha256').update(bunBytes).digest('hex');
            const bunJson = stagedBunFixture();
            bunJson.abis['arm64-v8a'].sha256 = lock.bun.archives['arm64-v8a'].binarySha256;
            bunJson.source.archives['arm64-v8a'].binarySha256 = lock.bun.archives['arm64-v8a'].binarySha256;
            write(path.join(dir, 'bun-out', 'arm64-v8a', 'libbun.so'), bunBytes);
            write(path.join(dir, 'bun-out', 'bun.json'), JSON.stringify(bunJson));
            write(path.join(dir, 'runtime.lock'), JSON.stringify(lock));
            const run = () => spawnSync(process.execPath, [path.join(repoRoot, 'android', 'release', 'check-staged-runtime.mjs'),
                '--runtime-lock', path.join(dir, 'runtime.lock'), '--node-out', path.join(dir, 'node-out'), '--npm-out', path.join(dir, 'npm-out'),
                '--bun-out', path.join(dir, 'bun-out')], { encoding: 'utf8' });
            const problemsOfRun = result => JSON.parse(/: (\{.*\})\n$/.exec(result.stderr)[1]).problems;

            const passed = run();
            expect([passed.status, passed.stderr]).toEqual([0, '']);
            expect(JSON.parse(passed.stdout)).toMatchObject({ node: '24.22.0', bun: '1.4.5', abis: ['arm64-v8a'] });

            write(path.join(dir, 'bun-out', 'x86_64', 'libbun.so'), randomBytes(10));
            const extra = run();
            expect(extra.status).toBe(1);
            expect(problemsOfRun(extra)).toEqual([{ code: 'unexpected', file: 'bun-out/x86_64' }]);
            rmSync(path.join(dir, 'bun-out', 'x86_64'), { recursive: true });

            write(path.join(dir, 'bun-out', 'arm64-v8a', 'libbun.so'), Buffer.concat([bunBytes.subarray(1), Buffer.from('x')]));
            const changed = run();
            expect(changed.status).toBe(1);
            expect(problemsOfRun(changed)).toMatchObject([{ code: 'mismatch', file: 'arm64-v8a/libbun.so', field: 'bytes' }]);

            // A lock that pins null needs no bun-out at all.
            rmSync(path.join(dir, 'bun-out'), { recursive: true });
            expect(run().stderr).toContain('"file":"bun.json"');
            write(path.join(dir, 'runtime.lock'), JSON.stringify({ ...lock, bun: null }));
            const nodeOnly = run();
            expect([nodeOnly.status, nodeOnly.stderr]).toEqual([0, '']);
            expect(JSON.parse(nodeOnly.stdout).bun).toBeNull();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

function fakeResponse(status, { body = '', headers = {} } = {}) {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get: name => headers[name.toLowerCase()] ?? null },
        json: async () => JSON.parse(bytes.toString('utf8')),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
}

const API = 'https://api.github.com';
const DRAFT_URL = 'https://github.com/team/app/releases/tag/untagged-0123456789abcdef';
const LIST = `${API}/repos/team/app/releases?per_page=100&page=1`;
const UPLOAD = 'https://uploads.github.com/repos/team/app/releases/7/assets';
const STORAGE = 'https://release-assets.githubusercontent.test';

/** A draft release on a fake GitHub that serves its APK assets from a storage host and accepts uploads. */
function fakeRelease({ release: changes = {}, apks: apkChanges = {}, extraAssets = [], readBack } = {}) {
    const apks = {
        'arm64-v8a': randomBytes(4099),
    };
    const assets = Object.fromEntries(Object.entries(apks).map(([abi, bytes]) => [abi, {
        name: `SillyBunny-android-${abi}.apk`,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
    }]));
    const manifestBytes = Buffer.from(`${JSON.stringify(manifestFixture({ versionCode: 3, prerelease: true, assets }), null, 2)}\n`);
    const served = { ...apks, ...apkChanges };
    const releaseAssets = Object.keys(apks).map((abi, index) => ({
        id: index + 1,
        name: assets[abi].name,
        size: assets[abi].size,
        state: 'uploaded',
        url: `${API}/repos/team/app/releases/assets/${index + 1}`,
    }));
    const release = {
        id: 7,
        html_url: DRAFT_URL,
        tag_name: 'v2.3.0-rc.1',
        draft: true,
        prerelease: true,
        upload_url: `${UPLOAD}{?name,label}`,
        assets: [...releaseAssets, ...extraAssets],
        ...changes,
    };
    const calls = [];
    let uploaded = null;
    const fetch = async (url, init) => {
        calls.push({ url, method: init.method, authorization: init.headers.Authorization ?? null, redirect: init.redirect });
        if (url === LIST) {
            return fakeResponse(200, { body: [{ id: 6, html_url: 'https://github.com/team/app/releases/tag/v2.2.0', draft: false, assets: [] }, release] });
        }
        const asset = /\/releases\/assets\/(\d+)$/.exec(url);
        if (asset && init.method === 'GET') {
            return fakeResponse(302, { headers: { location: `${STORAGE}/asset-${asset[1]}?token=signed` } });
        }
        const stored = /^https:\/\/release-assets\.githubusercontent\.test\/asset-(\d+)\?token=signed$/.exec(url);
        if (stored) {
            const id = Number(stored[1]);
            if (id === 99) {
                return fakeResponse(200, { body: readBack ?? uploaded });
            }
            return fakeResponse(200, { body: served[Object.keys(apks)[id - 1]] });
        }
        if (url === `${UPLOAD}?name=android-update.json` && init.method === 'POST') {
            uploaded = Buffer.from(init.body);
            return fakeResponse(201, { body: { id: 99, name: 'android-update.json', size: uploaded.length, state: 'uploaded', url: `${API}/repos/team/app/releases/assets/99` } });
        }
        return fakeResponse(404);
    };
    return { fetch, calls, manifestBytes, apks };
}

const attach = (fake, options = {}) => attachUpdateManifest({
    repository: 'team/app', releaseUrl: DRAFT_URL, manifestBytes: fake.manifestBytes, token: 'test-token', fetch: fake.fetch, attempts: 2, sleep: async () => {}, ...options,
});

async function attachError(fake, options) {
    try {
        await attach(fake, options);
    } catch (error) {
        return error;
    }
    throw new Error('expected attachUpdateManifest to fail');
}

describe('attaching android-update.json to the draft (attach-update-manifest.mjs)', () => {
    test('checks every listed APK on the draft, then uploads the manifest and reads it back', async () => {
        const fake = fakeRelease();
        const summary = await attach(fake);
        expect(summary).toMatchObject({ release: DRAFT_URL, draft: true, prerelease: true, releaseTag: 'v2.3.0-rc.1', versionCode: 3 });
        expect(summary.assets['arm64-v8a']).toEqual({ name: 'SillyBunny-android-arm64-v8a.apk', size: 4099, sha256: createHash('sha256').update(fake.apks['arm64-v8a']).digest('hex') });
        expect(summary.manifest).toEqual({ name: 'android-update.json', size: fake.manifestBytes.length, sha256: createHash('sha256').update(fake.manifestBytes).digest('hex') });
        const order = fake.calls.map(call => `${call.method} ${call.url.split('?')[0]}`);
        const post = order.indexOf(`POST ${UPLOAD}`);
        expect(order.lastIndexOf(`GET ${STORAGE}/asset-1`)).toBeGreaterThan(-1);
        expect(order.lastIndexOf(`GET ${STORAGE}/asset-1`)).toBeLessThan(post);
        expect(order.slice(post + 1)).toEqual([`GET ${API}/repos/team/app/releases/assets/99`, `GET ${STORAGE}/asset-99`]);
        // The token reaches only the API and upload hosts, never the asset storage host.
        for (const call of fake.calls) {
            expect([call.url.split('?')[0], call.authorization]).toEqual([call.url.split('?')[0], call.url.startsWith(STORAGE) ? null : 'Bearer test-token']);
            expect(call.redirect).toBe('manual');
        }
    });

    test('uploads nothing unless every APK the manifest lists is on the draft with its size and SHA-256', async () => {
        const cases = [
            [{ release: { assets: [] } }, 'apk-asset-count'],
            [{ apks: { 'arm64-v8a': randomBytes(4099) } }, 'apk-asset-mismatch'],
            [{ apks: { 'arm64-v8a': randomBytes(4098) } }, 'apk-asset-mismatch'],
            [{ release: { draft: false } }, 'release-not-draft'],
            [{ release: { prerelease: false } }, 'prerelease-mismatch'],
            [{ release: { html_url: 'https://github.com/team/app/releases/tag/untagged-other' } }, 'release-not-found'],
            [{ release: { upload_url: 'https://uploads.example.test/repos/team/app/releases/7/assets{?name,label}' } }, 'upload-host-untrusted'],
        ];
        for (const [changes, code] of cases) {
            const fake = fakeRelease(changes);
            const error = await attachError(fake);
            expect([code, error.details?.code]).toEqual([code, code]);
            expect(fake.calls.filter(call => call.method === 'POST')).toEqual([]);
        }
        const listed = { name: 'android-update.json', size: 1, state: 'uploaded', url: `${API}/repos/team/app/releases/assets/50` };
        const fake = fakeRelease({ extraAssets: [listed] });
        expect((await attachError(fake)).details.code).toBe('manifest-already-attached');
        expect(fake.calls.filter(call => call.method === 'POST')).toEqual([]);
        const sizes = fakeRelease();
        sizes.manifestBytes = Buffer.from(sizes.manifestBytes.toString('utf8').replace('"size": 4099', '"size": 4100'));
        expect((await attachError(sizes)).details.code).toBe('apk-asset-size');
        expect(sizes.calls.filter(call => call.method === 'POST')).toEqual([]);
    });

    test('fails when the uploaded manifest does not read back byte for byte, and rejects invalid manifests', async () => {
        const fake = fakeRelease({ readBack: Buffer.from('{}') });
        expect((await attachError(fake)).details.code).toBe('manifest-read-back-mismatch');
        const invalid = fakeRelease();
        invalid.manifestBytes = Buffer.from('{"schema": 1}');
        expect((await attachError(invalid)).details.code).toBe('manifest-invalid');
        expect(invalid.calls).toEqual([]);
        const error = await attachError(fakeRelease(), { repository: 'not a repository' });
        expect(error).toBeInstanceOf(UsageError);
    });
});

/** Files a fake command can use: `bin` goes first on PATH. */
function makeBin(dir, commands) {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    for (const [name, script] of Object.entries(commands)) {
        writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${script}`);
        chmodSync(path.join(bin, name), 0o755);
    }
    return bin;
}

/** Runs a `run:` block like the runner's default shell (`bash -e`), with GITHUB_OUTPUT and GITHUB_STEP_SUMMARY. */
function runStep(script, { env = {}, cwd, bin } = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'release-step-'));
    try {
        const file = path.join(dir, 'step.sh');
        const output = path.join(dir, 'output');
        const summary = path.join(dir, 'summary');
        writeFileSync(file, script);
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const result = spawnSync('bash', ['-e', file], {
            cwd: cwd ?? dir,
            env: {
                PATH: bin ? `${bin}${path.delimiter}${process.env.PATH}` : process.env.PATH,
                HOME: process.env.HOME,
                RUNNER_TEMP: dir,
                ...env,
                GITHUB_OUTPUT: output,
                GITHUB_STEP_SUMMARY: summary,
            },
            encoding: 'utf8',
        });
        const outputs = Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
        return { code: result.status, stdout: result.stdout, stderr: result.stderr, outputs, summary: readFileSync(summary, 'utf8') };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex');

/** RUNNER_TEMP contents for the draft job: android-release (APKs, manifest) and, for a build, android-sources. */
function writeAndroidFiles(temp, { releaseTag = 'v2.3.0', sources = true, signingCertSha256 = SIGNER } = {}) {
    const dir = path.join(temp, 'android-release');
    mkdirSync(dir, { recursive: true });
    const assets = {};
    for (const abi of ['arm64-v8a']) {
        const bytes = randomBytes(1024);
        writeFileSync(path.join(dir, `SillyBunny-android-${abi}.apk`), bytes);
        assets[abi] = { name: `SillyBunny-android-${abi}.apk`, sha256: sha256Of(bytes), size: bytes.length };
    }
    const manifest = manifestFixture({ versionCode: 3, releaseTag, assets, inputsHash: HASH_B, signingCertSha256 });
    writeFileSync(path.join(dir, 'android-update.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    if (sources) {
        mkdirSync(path.join(temp, 'android-sources'));
        writeFileSync(path.join(temp, 'android-sources', 'SillyBunny-android-sources.tar.zst'), randomBytes(512));
    }
    return dir;
}

describePosix('release.yml step scripts (POSIX)', () => {
    let temp;
    beforeAll(() => {
        temp = mkdtempSync(path.join(tmpdir(), 'release-workflow-'));
    });
    afterAll(() => {
        rmSync(temp, { recursive: true, force: true });
    });

    test('decide outputs the decision, and a skip leaves a notice and a job-summary line', () => {
        const step = stepNamed(jobs.decide, 'Decide the Android APKs');
        const dir = mkdtempSync(path.join(temp, 'decide-'));
        const bin = makeBin(dir, {
            node: 'printf \'%s\\n\' "$*" > "$NODE_ARGS"\ncat "$DECISION"\nexit "${DECISION_STATUS:-0}"\n',
        });
        const run = (decision, status = 0) => {
            writeFileSync(path.join(dir, 'decision.json'), JSON.stringify(decision));
            return runStep(step.run, { bin, env: {
                DECISION: path.join(dir, 'decision.json'), DECISION_STATUS: String(status), NODE_ARGS: path.join(dir, 'args'),
                PRERELEASE: 'false', TAG: 'v2.3.0', GITHUB_SHA: 'c'.repeat(40), GITHUB_REPOSITORY: 'team/app', GITHUB_API_URL: API,
            } });
        };
        const base = { defaultRef: 'release', inputsHash: HASH_B, previous: null, expectedSigningCert: SIGNER };
        const skip = run({ ...base, action: 'skip' });
        expect(skip.code).toBe(0);
        expect(skip.outputs).toEqual({ 'action': 'skip', 'default-ref': 'release', 'inputs-hash': HASH_B, 'previous-tag': '', 'expected-signing-cert': SIGNER });
        expect(skip.stdout).toContain('::notice title=Android APKs skipped::android/runtime.lock does not pin the Node or npm payload yet, so this release is drafted without APKs.\n');
        expect(skip.summary).toBe('Android APKs skipped\n\n- android: `skip`\n- reason: `unpinned-runtime`\n');
        expect(readFileSync(path.join(dir, 'args'), 'utf8')).toBe(`android/release/release-decision.mjs --prerelease false --commit ${'c'.repeat(40)} --github-repository team/app --github-api-url ${API} --exclude-tag v2.3.0 --skip-unpinned-runtime\n`);
        const reattach = run({ ...base, action: 'reattach', previous: { tag: 'v2.2.0' }, expectedSigningCert: SIGNER });
        expect([reattach.code, reattach.outputs.action, reattach.outputs['previous-tag'], reattach.summary]).toEqual([0, 'reattach', 'v2.2.0', '']);
        expect(reattach.outputs['expected-signing-cert']).toBe(SIGNER);
        expect(reattach.stdout).not.toContain('::notice');
        expect(run({ ...base, action: 'build' }).outputs).toMatchObject({ 'action': 'build', 'expected-signing-cert': SIGNER });
        const failed = run({}, 1);
        expect([failed.code, failed.outputs]).toEqual([1, {}]);
        expect(failed.stdout).toContain(DECISION_FAILED_ANNOTATION);
        expect(run({ ...base, action: 'publish' }).code).toBe(1);
    });

    test('decide fails with an error annotation when runtime-mirror.py --check finds no input mirror', () => {
        const step = stepNamed(jobs.decide, 'Check the input mirror');
        const dir = mkdtempSync(path.join(temp, 'mirror-check-'));
        const bin = makeBin(dir, { python3: 'printf \'%s\\n\' "$*" > "$PYTHON_ARGS"\nexit "$CHECK_STATUS"\n' });
        const run = status => runStep(step.run, { bin, env: { PYTHON_ARGS: path.join(dir, 'args'), CHECK_STATUS: String(status) } });
        const present = run(0);
        expect([present.code, present.stdout]).toEqual([0, '']);
        expect(readFileSync(path.join(dir, 'args'), 'utf8')).toBe('-I -B android/runtime/runtime-mirror.py --check\n');
        const missing = run(1);
        expect([missing.code, missing.stdout]).toEqual([1, `${MIRROR_CHECK_ANNOTATION}\n`]);
    });

    test('the draft job makes the decision again with decide\'s flags and stops if it changed', () => {
        const step = stepNamed(jobs['draft-release'], 'Check the Android decision again');
        const dir = mkdtempSync(path.join(temp, 'decide-again-'));
        // A fake decision; the signing certificate check runs the real release-decision.mjs.
        const bin = makeBin(dir, {
            node: [
                'if [ "$2" = --check-signing-cert ]; then',
                '    printf \'%s\\n\' "$*" > "$CHECK_ARGS"',
                '    exec "$REAL_NODE" "$@"',
                'fi',
                'printf \'%s\\n\' "$*" > "$NODE_ARGS"',
                'cat "$DECISION"',
                'exit "${DECISION_STATUS:-0}"',
                '',
            ].join('\n'),
        });
        const runner = path.join(dir, 'runner');
        writeAndroidFiles(runner, { signingCertSha256: formatSigningCert(SIGNER) });
        const checkArgs = path.join(dir, 'check-args');
        const run = (decision, env = {}, status = 0) => {
            writeFileSync(path.join(dir, 'decision.json'), JSON.stringify(decision));
            rmSync(checkArgs, { force: true });
            return runStep(step.run, { cwd: repoRoot, bin, env: {
                DECISION: path.join(dir, 'decision.json'), DECISION_STATUS: String(status), NODE_ARGS: path.join(dir, 'args'),
                CHECK_ARGS: checkArgs, REAL_NODE: process.execPath, RUNNER_TEMP: runner,
                PRERELEASE: 'false', TAG: 'v2.3.0', GITHUB_SHA: 'c'.repeat(40), GITHUB_REPOSITORY: 'team/app', GITHUB_API_URL: API,
                ANDROID: 'build', INPUTS_HASH: HASH_B, PREVIOUS_TAG: '', ...env,
            } });
        };
        const build = { action: 'build', defaultRef: 'release', inputsHash: HASH_B, previous: null, expectedSigningCert: SIGNER };
        expect(run(build).code).toBe(0);
        expect(readFileSync(path.join(dir, 'args'), 'utf8')).toBe(`android/release/release-decision.mjs --prerelease false --commit ${'c'.repeat(40)} --github-repository team/app --github-api-url ${API} --exclude-tag v2.3.0 --skip-unpinned-runtime\n`);
        expect(readFileSync(checkArgs, 'utf8')).toBe(`android/release/release-decision.mjs --check-signing-cert ${formatSigningCert(SIGNER)} --expected-signing-cert ${SIGNER}\n`);
        expect(run({ ...build, action: 'reattach', previous: { tag: 'v2.2.0' } }, { ANDROID: 'reattach', PREVIOUS_TAG: 'v2.2.0' }).code).toBe(0);
        const missingExpected = run({ ...build, expectedSigningCert: null });
        expect([missingExpected.code, missingExpected.stdout]).toEqual([1, `${SIGNING_CERT_ANNOTATION}\n`]);
        expect(readFileSync(checkArgs, 'utf8')).toBe(`android/release/release-decision.mjs --check-signing-cert ${formatSigningCert(SIGNER)} --expected-signing-cert \n`);
        // A skip has no android-update.json to compare.
        expect(run({ ...build, action: 'skip' }, { ANDROID: 'skip', RUNNER_TEMP: dir }).code).toBe(0);
        expect(existsSync(checkArgs)).toBe(false);
        for (const [decision, status] of [
            [{ ...build, action: 'reattach', previous: { tag: 'v2.3.0-rc.1' } }, 0],
            [{ ...build, inputsHash: HASH_A }, 0],
            [{ ...build, previous: { tag: 'v2.2.0' } }, 0],
            [{}, 1],
        ]) {
            const result = run(decision, {}, status);
            expect([decision, result.code]).toEqual([decision, 1]);
            expect(result.stdout).toContain(DECISION_CHANGED_ANNOTATION);
            expect(JSON.parse(result.stderr.trim().split('\n').at(-1)).code).toBe('android-decision-changed');
        }
        // Another tag's run drafted a release signed with another certificate while this one waited.
        for (const [decision, env] of [
            [{ ...build, expectedSigningCert: OTHER_SIGNER }, {}],
            [{ ...build, action: 'reattach', previous: { tag: 'v2.2.0' }, expectedSigningCert: OTHER_SIGNER }, { ANDROID: 'reattach', PREVIOUS_TAG: 'v2.2.0' }],
        ]) {
            const result = run(decision, env);
            expect([decision.action, result.code, result.stdout]).toEqual([decision.action, 1, `${SIGNING_CERT_ANNOTATION}\n`]);
            expect(JSON.parse(result.stderr.trim().split('\n').at(-1))).toEqual({ code: 'signing-cert-mismatch', expected: OTHER_SIGNER, actual: SIGNER });
        }
    });

    test('the signing job stops before android-update.json when the certificate differs from the previous releases', () => {
        const step = stepNamed(jobs['android-sign'], 'Check the signing certificate');
        const run = (EXPECTED, CERTIFICATE) => runStep(step.run, { cwd: repoRoot, env: { EXPECTED, CERTIFICATE } });
        const same = run(SIGNER, SIGNER);
        expect([same.code, same.stdout, same.stderr, same.summary]).toEqual([0, '', '', '']);
        expect(run(formatSigningCert(SIGNER), SIGNER).code).toBe(0);
        const other = run(SIGNER, OTHER_SIGNER);
        expect([other.code, other.stdout, other.summary]).toEqual([1, `${SIGNING_CERT_ANNOTATION}\n`, '']);
        expect(JSON.parse(other.stderr.trim().split('\n').at(-1))).toEqual({ code: 'signing-cert-mismatch', expected: SIGNER, actual: OTHER_SIGNER });
        // An empty expected certificate fails closed because android/signing-cert-sha256 pins the signer.
        const missingExpected = run('', SIGNER);
        expect([missingExpected.code, missingExpected.stdout, missingExpected.summary]).toEqual([1, `${SIGNING_CERT_ANNOTATION}\n`, '']);
        for (const certificate of ['', 'null']) {
            for (const expected of [SIGNER, '']) {
                const broken = run(expected, certificate);
                expect([certificate, expected, broken.code, broken.stdout, broken.summary]).toEqual([certificate, expected, 1, `${SIGNING_CERT_ANNOTATION}\n`, '']);
            }
        }
    });

    test('a re-attach checks the previous release\'s certificate against decide\'s before the upload', () => {
        const step = stepNamed(jobs['android-reattach'], 'Check the signing certificate');
        const runner = path.join(temp, 'reattach-certificate');
        writeAndroidFiles(runner, { releaseTag: 'v2.2.0', sources: false, signingCertSha256: formatSigningCert(SIGNER) });
        const run = EXPECTED => runStep(step.run, { cwd: repoRoot, env: { RUNNER_TEMP: runner, EXPECTED } });
        const same = run(SIGNER);
        expect([same.code, same.stdout, same.stderr]).toEqual([0, '', '']);
        const other = run(OTHER_SIGNER);
        expect([other.code, other.stdout]).toEqual([1, `${SIGNING_CERT_ANNOTATION}\n`]);
        expect(JSON.parse(other.stderr.trim().split('\n').at(-1))).toEqual({ code: 'signing-cert-mismatch', expected: OTHER_SIGNER, actual: SIGNER });
        const empty = run('');
        expect([empty.code, empty.stdout]).toEqual([1, `${SIGNING_CERT_ANNOTATION}\n`]);
    });

    test('decide runs Android smoke on every build, skips on skip, and checks Android-relevant changes on re-attach', () => {
        const step = stepNamed(jobs.decide, 'Decide whether Android smoke is needed');
        const repo = mkdtempSync(path.join(temp, 'smoke-decide-'));
        const gitEnv = isolatedGitEnv({
            GIT_AUTHOR_NAME: 'Release',
            GIT_AUTHOR_EMAIL: 'release@sillybunny.invalid',
            GIT_COMMITTER_NAME: 'Release',
            GIT_COMMITTER_EMAIL: 'release@sillybunny.invalid',
        });
        const git = (...args) => {
            const res = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, env: gitEnv, encoding: 'utf8' });
            expect([args, res.status, res.stderr]).toEqual([args, 0, '']);
            return res.stdout.trim();
        };
        git('init', '--quiet');
        const pkg = (version, deps = { express: '^5.0.0' }) => `${JSON.stringify({ name: 'sillybunny', version, dependencies: deps }, null, 4)}\n`;
        const lock = (version, pkgVersion = version, resolved = '1.0.0') => `${JSON.stringify({
            name: 'sillybunny',
            version,
            lockfileVersion: 3,
            packages: {
                '': { name: 'sillybunny', version: pkgVersion },
                'node_modules/example': { version: resolved },
            },
        }, null, 4)}\n`;
        writeFileSync(path.join(repo, 'README.md'), 'base\n');
        writeFileSync(path.join(repo, 'package.json'), pkg('2.2.0'));
        writeFileSync(path.join(repo, 'package-lock.json'), lock('2.2.0'));
        mkdirSync(path.join(repo, 'src', 'endpoints'), { recursive: true });
        writeFileSync(path.join(repo, 'src', 'endpoints', 'server-admin.js'), 'export {};\n');
        git('add', '-A');
        git('commit', '--quiet', '-m', 'base');
        git('tag', '-a', 'v2.2.0', '-m', 'v2.2.0');

        const commitTree = (label, mutate) => {
            git('checkout', '--quiet', '-B', label, 'v2.2.0');
            mutate();
            git('add', '-A');
            git('commit', '--quiet', '-m', label);
            return git('rev-parse', 'HEAD');
        };
        const cleanHead = commitTree('clean-hotfix', () => {
            writeFileSync(path.join(repo, 'README.md'), 'docs hotfix\n');
            writeFileSync(path.join(repo, 'package.json'), pkg('2.2.1'));
            writeFileSync(path.join(repo, 'package-lock.json'), lock('2.2.1'));
        });
        const pkgDepHead = commitTree('pkg-dep', () => {
            writeFileSync(path.join(repo, 'package.json'), pkg('2.2.1', { express: '^5.1.0' }));
            writeFileSync(path.join(repo, 'package-lock.json'), lock('2.2.1'));
        });
        const lockDepHead = commitTree('lock-dep', () => {
            writeFileSync(path.join(repo, 'package.json'), pkg('2.2.1'));
            writeFileSync(path.join(repo, 'package-lock.json'), lock('2.2.1', '2.2.1', '1.0.1'));
        });
        const badJsonHead = commitTree('bad-json', () => {
            writeFileSync(path.join(repo, 'package.json'), '{not json\n');
        });
        const deletedPkgHead = commitTree('deleted-pkg', () => {
            rmSync(path.join(repo, 'package.json'));
        });
        const missingLockRootHead = commitTree('missing-lock-root', () => {
            writeFileSync(path.join(repo, 'package-lock.json'), `${JSON.stringify({ name: 'sillybunny', version: '2.2.1', lockfileVersion: 3, packages: {} }, null, 4)}\n`);
        });
        git('checkout', '--quiet', '-B', 'symlink-pkg', 'v2.2.0');
        rmSync(path.join(repo, 'package.json'));
        const linkBlob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, env: gitEnv, input: 'README.md', encoding: 'utf8' }).stdout.trim();
        git('update-index', '--add', '--cacheinfo', `120000,${linkBlob},package.json`);
        git('commit', '--quiet', '-m', 'symlink-pkg');
        const symlinkPkgHead = git('rev-parse', 'HEAD');
        const androidHead = commitTree('server-admin', () => {
            writeFileSync(path.join(repo, 'src', 'endpoints', 'server-admin.js'), 'export const changed = true;\n');
        });
        const renamedHead = commitTree('renamed-admin', () => {
            git('mv', 'src/endpoints/server-admin.js', 'src/endpoints/server-admin-renamed.js');
        });
        const wildcardHead = commitTree('script-wildcard', () => {
            mkdirSync(path.join(repo, 'scripts'), { recursive: true });
            writeFileSync(path.join(repo, 'scripts', 'helper.sh'), '#!/usr/bin/env bash\n');
        });

        const run = env => runStep(step.run, {
            cwd: repo,
            env: { ANDROID_FILES: step.env.ANDROID_FILES, GITHUB_SHA: cleanHead, ...env },
        });
        expect(run({ ACTION: 'build', PREVIOUS_TAG: '' }).outputs).toEqual({ run: 'true' });
        expect(run({ ACTION: 'skip', PREVIOUS_TAG: '' }).outputs).toEqual({ run: 'false' });

        const skipped = run({ ACTION: 'reattach', PREVIOUS_TAG: 'v2.2.0', GITHUB_SHA: cleanHead });
        expect([skipped.code, skipped.outputs]).toEqual([0, { run: 'false' }]);
        expect(skipped.stdout).toContain('::notice title=Android smoke skipped::Re-attaching APKs from v2.2.0 with no Android-relevant file changes since v2.2.0.');
        expect(skipped.summary).toContain('- reason: `no-android-changes`');

        for (const [label, sha, expectedFile] of [
            ['pkg-dep', pkgDepHead, 'package.json'],
            ['lock-dep', lockDepHead, 'package-lock.json'],
            ['bad-json', badJsonHead, 'package.json'],
            ['deleted-pkg', deletedPkgHead, 'package.json'],
            ['missing-lock-root', missingLockRootHead, 'package-lock.json'],
            ['symlink-pkg', symlinkPkgHead, 'package.json'],
            ['server-admin', androidHead, 'src/endpoints/server-admin.js'],
            ['renamed-admin', renamedHead, 'src/endpoints/server-admin.js'],
            ['script-wildcard', wildcardHead, 'scripts/helper.sh'],
        ]) {
            const needed = run({ ACTION: 'reattach', PREVIOUS_TAG: 'v2.2.0', GITHUB_SHA: sha });
            expect([label, needed.code, needed.outputs]).toEqual([label, 0, { run: 'true' }]);
            expect(needed.stdout).toContain(`Android-relevant change since v2.2.0: ${expectedFile}`);
        }

        for (const badTag of ['', 'v9.9.9', '--all', '../bad']) {
            const fallback = run({ ACTION: 'reattach', PREVIOUS_TAG: badTag, GITHUB_SHA: cleanHead });
            expect([badTag, fallback.code, fallback.outputs]).toEqual([badTag, 0, { run: 'true' }]);
        }
        const emptySha = run({ ACTION: 'reattach', PREVIOUS_TAG: 'v2.2.0', GITHUB_SHA: '' });
        expect([emptySha.code, emptySha.outputs]).toEqual([0, { run: 'true' }]);
    });

    test('the draft job runs only after Android jobs that match the decision', () => {
        const step = stepNamed(jobs['draft-release'], 'Check the Android jobs');
        const check = (ANDROID, NEEDS_SMOKE, BUILD, SMOKE, SMOKE_OUTCOME, SIGN, REATTACH) => runStep(step.run, {
            env: { ANDROID, NEEDS_SMOKE, BUILD, SMOKE, SMOKE_OUTCOME, SIGN, REATTACH },
        });
        expect(check('skip', 'false', 'skipped', 'skipped', '', 'skipped', 'skipped').code).toBe(0);
        expect(check('build', 'true', 'success', 'success', 'passed', 'success', 'skipped').code).toBe(0);
        expect(check('reattach', 'true', 'skipped', 'success', 'passed', 'skipped', 'success').code).toBe(0);
        expect(check('reattach', 'false', 'skipped', 'skipped', '', 'skipped', 'success').code).toBe(0);
        for (const failing of [
            ['build', 'true', 'success', 'success', 'skipped', 'skipped', 'skipped'],
            ['build', 'false', 'success', 'skipped', '', 'success', 'skipped'],
            ['build', 'true', 'failure', 'success', 'passed', 'skipped', 'skipped'],
            ['build', 'true', 'success', 'failure', '', 'skipped', 'skipped'],
            ['build', 'true', 'success', 'success', 'passed', 'failure', 'skipped'],
            ['reattach', 'true', 'skipped', 'success', 'passed', 'skipped', 'failure'],
            ['reattach', 'true', 'skipped', 'success', 'skipped', 'skipped', 'skipped'],
            ['reattach', 'true', 'skipped', 'skipped', '', 'skipped', 'success'],
            ['reattach', 'false', 'skipped', 'skipped', '', 'skipped', 'failure'],
            ['reattach', 'false', 'skipped', 'failure', '', 'skipped', 'success'],
            ['skip', 'false', 'skipped', 'skipped', '', 'skipped', 'success'],
            ['skip', 'true', 'skipped', 'skipped', '', 'skipped', 'skipped'],
        ]) {
            const result = check(...failing);
            expect([failing, result.code]).toEqual([failing, 1]);
            expect(result.stdout).toContain(JOBS_INCOMPLETE_ANNOTATION);
            expect(JSON.parse(result.stderr).code).toBe('android-jobs-incomplete');
        }
    });

    test('the draft job checks the APKs against android-update.json before collecting them', () => {
        const step = stepNamed(jobs['draft-release'], 'Check the APKs against android-update.json');
        const env = runner => ({ RUNNER_TEMP: runner, TAG: 'v2.3.0', PRERELEASE: 'false', INPUTS_HASH: HASH_B, ANDROID: 'build' });
        const fresh = name => {
            const runner = path.join(temp, name);
            mkdirSync(runner);
            return runner;
        };
        const ok = fresh('check-ok');
        writeAndroidFiles(ok);
        expect(runStep(step.run, { cwd: repoRoot, env: env(ok) }).code).toBe(0);

        const changed = fresh('check-changed');
        const dir = writeAndroidFiles(changed);
        writeFileSync(path.join(dir, 'SillyBunny-android-arm64-v8a.apk'), randomBytes(1024));
        const mismatch = runStep(step.run, { cwd: repoRoot, env: env(changed) });
        expect(mismatch.code).toBe(1);
        expect(mismatch.stderr).toMatch(/arm64-v8a APK .* has 1024 bytes and SHA-256 [0-9a-f]{64}; android-update\.json lists 1024 bytes/);

        const extra = fresh('check-extra');
        writeFileSync(path.join(writeAndroidFiles(extra), 'stray.apk'), 'x');
        expect(JSON.parse(runStep(step.run, { cwd: repoRoot, env: env(extra) }).stderr.trim().split('\n').at(-1)).code).toBe('android-release-files');

        // A re-attached manifest keeps the release tag of the release that first carried its APKs.
        const reattached = fresh('check-reattach');
        writeAndroidFiles(reattached, { releaseTag: 'v2.2.0', sources: false });
        expect(JSON.parse(runStep(step.run, { cwd: repoRoot, env: env(reattached) }).stderr.trim().split('\n').at(-1)).code).toBe('android-release-tag');
        expect(runStep(step.run, { cwd: repoRoot, env: { ...env(reattached), ANDROID: 'reattach' } }).code).toBe(0);
        expect(runStep(step.run, { cwd: repoRoot, env: { ...env(ok), INPUTS_HASH: HASH_A } }).code).toBe(1);
    });

    test('SHA256SUMS covers the bootstrap installers, prebuilt bundles, the APKs, android-update.json and the sources archive', () => {
        const step = stepNamed(jobs['draft-release'], 'Collect release assets');
        const checkout = path.join(temp, 'collect-checkout');
        mkdirSync(path.join(checkout, 'scripts', 'bootstrap'), { recursive: true });
        writeFileSync(path.join(checkout, 'scripts', 'bootstrap', 'install.sh'), '#!/bin/sh\n');
        writeFileSync(path.join(checkout, 'scripts', 'bootstrap', 'install.ps1'), 'Write-Host\n');
        // The step builds nothing: the tarballs come from the build-assets job's artifact.
        const collect = runner => {
            mkdirSync(path.join(runner, 'built-tarballs'));
            writeFileSync(path.join(runner, 'built-tarballs', 'sillybunny-prebuilt-lib.tar.gz'), 'prebuilt-lib-tarball');
            writeFileSync(path.join(runner, 'built-tarballs', 'sillybunny-frontend-assets.tar.gz'), 'frontend-tarball');
            return runStep(step.run, { cwd: checkout, env: { RUNNER_TEMP: runner } });
        };
        const sums = dir => readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n').map(line => line.split('  ')[1]);

        const build = path.join(temp, 'collect-build');
        mkdirSync(build);
        writeAndroidFiles(build);
        const built = collect(build);
        expect([built.code, built.outputs]).toEqual([0, { 'has-assets': 'true', 'dir': path.join(build, 'release-assets') }]);
        expect(sums(built.outputs.dir)).toEqual([
            'Install-SillyBunny.sh',
            'SillyBunny-android-arm64-v8a.apk',
            'SillyBunny-android-sources.tar.zst',
            'android-update.json',
            'install.ps1',
            'sillybunny-frontend-assets.tar.gz',
            'sillybunny-prebuilt-lib.tar.gz',
        ]);
        const apk = readFileSync(path.join(build, 'android-release', 'SillyBunny-android-arm64-v8a.apk'));
        expect(readFileSync(path.join(built.outputs.dir, 'SHA256SUMS'), 'utf8')).toContain(`${sha256Of(apk)}  SillyBunny-android-arm64-v8a.apk\n`);

        // Without Android files (a skip) the assets are exactly what they were before the APKs.
        const skip = path.join(temp, 'collect-skip');
        mkdirSync(skip);
        const skipped = collect(skip);
        expect(skipped.code).toBe(0);
        expect(sums(skipped.outputs.dir)).toEqual([
            'Install-SillyBunny.sh',
            'install.ps1',
            'sillybunny-frontend-assets.tar.gz',
            'sillybunny-prebuilt-lib.tar.gz',
        ]);
        expect(readdirSync(skipped.outputs.dir).sort()).toEqual([
            'Install-SillyBunny.sh',
            'SHA256SUMS',
            'install.ps1',
            'sillybunny-frontend-assets.tar.gz',
            'sillybunny-prebuilt-lib.tar.gz',
        ]);

        const collision = path.join(temp, 'collect-collision');
        writeFileSync(path.join(writeAndroidFiles(collision), 'Install-SillyBunny.sh'), 'x');
        const collided = collect(collision);
        expect(collided.code).toBe(1);
        expect(JSON.parse(collided.stderr)).toEqual({ code: 'asset-name-collision', name: 'Install-SillyBunny.sh' });
    });

    test('the draft is created with every asset except android-update.json, and its URL is kept for the manifest', () => {
        const step = stepNamed(jobs['draft-release'], 'Create draft release');
        const dir = mkdtempSync(path.join(temp, 'create-'));
        const assets = path.join(dir, 'assets');
        mkdirSync(assets);
        for (const name of ['SHA256SUMS', 'SillyBunny-android-arm64-v8a.apk', 'SillyBunny-android-sources.tar.zst', 'android-update.json', 'install.sh']) {
            writeFileSync(path.join(assets, name), name);
        }
        const bin = makeBin(dir, { gh: [
            'printf \'%s\\n\' "$@" > "$GH_ARGS"',
            ': > "$GH_BODY"',
            'while [ $# -gt 0 ]; do if [ "$1" = --notes-file ]; then cat "$2" > "$GH_BODY"; fi; shift; done',
            'printf \'%s\\n\' "$GH_PRINTS"',
            '',
        ].join('\n') });
        const create = (env = {}) => {
            const result = runStep(step.run, { bin, env: { TMPDIR: dir, GH_ARGS: path.join(dir, 'args'), GH_BODY: path.join(dir, 'body'), GH_PRINTS: DRAFT_URL, TAG: 'v2.3.0', PRERELEASE: 'false', HAS_NOTES: 'false', HAS_LIST: 'false', RUNNER_TEMP: '/runner', ASSET_DIR: assets, ...env } });
            const args = readFileSync(path.join(dir, 'args'), 'utf8').trim().split('\n');
            return { ...result, args, generated: args.includes('--generate-notes'), body: readFileSync(path.join(dir, 'body'), 'utf8') };
        };
        const stable = create();
        expect(stable.code).toBe(0);
        expect(stable.outputs).toEqual({ url: DRAFT_URL });
        expect(stable.args).toEqual([
            'release', 'create', 'v2.3.0', '--draft', '--verify-tag', '--title', 'v2.3.0', '--generate-notes', '--latest',
            ...['SHA256SUMS', 'SillyBunny-android-arm64-v8a.apk', 'SillyBunny-android-sources.tar.zst', 'install.sh'].map(name => path.join(assets, name)),
        ]);
        expect(create({ PRERELEASE: 'true' }).args[8]).toBe('--prerelease');

        const notesRunner = path.join(dir, 'runner');
        mkdirSync(path.join(notesRunner, 'release-notes'), { recursive: true });
        const notesText = '### Highlights\nText\n';
        writeFileSync(path.join(notesRunner, 'release-notes', 'notes.md'), notesText);
        writeFileSync(path.join(notesRunner, 'release-notes', 'pull-requests.md'), '## What\'s Changed\n');
        const draft = env => {
            const { code, generated, body } = create({ RUNNER_TEMP: notesRunner, ...env });
            return [code, generated, body];
        };
        expect(draft({ HAS_NOTES: 'true', HAS_LIST: 'true' })).toEqual([0, false, `${notesText}\n## What's Changed\n`]);
        expect(draft({ HAS_LIST: 'true' })).toEqual([0, false, '## What\'s Changed\n']);
        expect(draft({ HAS_NOTES: 'true' })).toEqual([0, true, notesText]);
        expect(draft({ HAS_NOTES: '', HAS_LIST: '' })).toEqual([0, true, '']);
        expect(create({ HAS_NOTES: 'true', HAS_LIST: 'true', RUNNER_TEMP: path.join(dir, 'missing-runner') }).args).toEqual(stable.args);
        // GitHub refuses a longer body, and a refused draft is worse than an incomplete list.
        const maxFit = 'x'.repeat(124_999 - Buffer.byteLength(notesText));
        writeFileSync(path.join(notesRunner, 'release-notes', 'pull-requests.md'), maxFit);
        expect(draft({ HAS_NOTES: 'true', HAS_LIST: 'true' })).toEqual([0, false, `${notesText}\n${maxFit}`]);
        writeFileSync(path.join(notesRunner, 'release-notes', 'pull-requests.md'), `${maxFit}x`);
        const oversized = create({ RUNNER_TEMP: notesRunner, HAS_NOTES: 'true', HAS_LIST: 'true' });
        expect([oversized.code, oversized.generated, oversized.body]).toEqual([0, true, notesText]);
        expect(oversized.stdout).toContain('::warning title=List of merged PRs too large::');
        expect(fs.readdirSync(dir).filter(name => name.startsWith('tmp.'))).toEqual([]);

        // Without a usable URL the manifest step fails; drafting itself stays as before.
        const odd = create({ GH_PRINTS: 'created' });
        expect([odd.code, odd.outputs]).toEqual([0, {}]);
        const attachStep = stepNamed(jobs['draft-release'], 'Attach android-update.json');
        const noUrl = runStep(attachStep.run, { env: { RELEASE_URL: '', ASSET_DIR: assets, GITHUB_REPOSITORY: 'team/app', GITHUB_API_URL: API } });
        expect(noUrl.code).toBe(1);
        expect(JSON.parse(noUrl.stderr)).toEqual({ code: 'release-url-unexpected' });
    });

    test('a re-attach downloads the previous release\'s manifest and APKs and checks them byte for byte', () => {
        const step = jobs['android-reattach'].steps.find(candidate => candidate.name === 'Download and check the previous release\'s APKs');
        const dir = mkdtempSync(path.join(temp, 'reattach-'));
        const previous = writeAndroidFiles(path.join(dir, 'previous'), { releaseTag: 'v2.2.0', sources: false });
        const bin = makeBin(dir, {
            gh: '[ "$1 $2 $3 $4 $5" = "release download v2.2.0 --repo team/app" ] || exit 3\n[ "$6" = --pattern ] && [ "$8" = --dir ] || exit 4\ncp "$PREVIOUS/$7" "$9/"\n',
        });
        const run = runner => runStep(step.run, { cwd: repoRoot, bin, env: {
            RUNNER_TEMP: runner, PREVIOUS: previous, PREVIOUS_TAG: 'v2.2.0', PRERELEASE: 'false', INPUTS_HASH: HASH_B, GITHUB_REPOSITORY: 'team/app',
        } });
        const runner = path.join(dir, 'runner');
        mkdirSync(runner);
        const result = run(runner);
        expect(result.code).toBe(0);
        expect(readdirSync(path.join(runner, 'android-release')).sort()).toEqual(['SillyBunny-android-arm64-v8a.apk', 'android-update.json']);
        for (const name of readdirSync(previous)) {
            expect(readFileSync(path.join(runner, 'android-release', name)).equals(readFileSync(path.join(previous, name)))).toBe(true);
        }
        writeFileSync(path.join(previous, 'SillyBunny-android-arm64-v8a.apk'), randomBytes(1024));
        const tampered = path.join(dir, 'tampered');
        mkdirSync(tampered);
        expect(run(tampered).code).toBe(1);
    });
});

describePosix('the Android release scripts with fake tools (POSIX)', () => {
    let temp;
    beforeAll(() => {
        temp = mkdtempSync(path.join(tmpdir(), 'release-scripts-'));
    });
    afterAll(() => {
        rmSync(temp, { recursive: true, force: true });
    });

    /** A copy of `script` in a minimal checkout, so it never touches this repository's android/ directory. */
    function checkoutWith(name, script, files = {}) {
        const root = path.join(temp, name);
        mkdirSync(path.join(root, 'android', 'release'), { recursive: true });
        copyFileSync(path.join(repoRoot, 'android', 'release', script), path.join(root, 'android', 'release', script));
        for (const [file, content] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
            writeFileSync(path.join(root, file), content);
            chmodSync(path.join(root, file), 0o755);
        }
        return root;
    }

    const lastJson = text => JSON.parse(text.trim().split('\n').at(-1));

    test('build-release-apks.sh runs every step in order with only the channel varying, and stops at the first failure', () => {
        const log = path.join(temp, 'build.log');
        const logLine = 'printf \'%s\\n\' "$(basename "$0") $*" >> "$RECIPE_LOG"\n';
        const root = checkoutWith('build', 'build-release-apks.sh', {
            'android/runtime/fetch-termux.sh': logLine,
            'android/runtime/fetch-node.py': logLine,
            'android/runtime/build-npm.py': logLine,
            'android/runtime/fetch-bun.py': logLine,
            'android/runtime/build-sources.sh': `${logLine}touch "\${@: -1}"\n`,
            'android/release/check-staged-runtime.mjs': '',
            'android/gradlew': `${logLine}[ -z "$FAIL_GRADLE" ] || exit 7\nfor abi in arm64-v8a; do mkdir -p app/build/outputs/apk/release; echo "$abi" > "app/build/outputs/apk/release/app-$abi-release-unsigned.apk"; done\n`,
        });
        const bin = makeBin(path.join(temp, 'build-tools'), {
            java: 'echo "    java.specification.version = ${FAKE_JAVA:-21}" >&2\n',
            python3: '[ "$1 $2" = "-I -B" ] || exit 9\nshift 2\nscript=$1\nshift\nbash "$script" "$@"\n',
            node: `${logLine.replace('$(basename "$0")', 'node')}`,
        });
        const run = (args, env = {}) => {
            writeFileSync(log, '');
            const result = spawnSync('bash', [path.join(root, 'android', 'release', 'build-release-apks.sh'), ...args], {
                encoding: 'utf8', env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: process.env.HOME, RECIPE_LOG: log, ...env },
            });
            return { ...result, log: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
        };
        const out = path.join(temp, 'build-out');
        const built = run(['release', out]);
        expect([built.status, built.stderr.includes('build-release-apks.sh failed:')]).toEqual([0, false]);
        expect(built.log).toEqual([
            'fetch-termux.sh --mirror-only',
            'fetch-node.py --abi arm64-v8a',
            `build-sources.sh --mirror-only --require-node --output ${out}/SillyBunny-android-sources.tar.zst`,
            'build-npm.py --offline',
            'fetch-bun.py --from-lock --if-pinned --offline --abi arm64-v8a',
            `node ${root}/android/release/check-staged-runtime.mjs`,
            'gradlew --no-daemon --console=plain -PdefaultRef=release :app:assembleRelease',
        ]);
        expect(readdirSync(out).sort()).toEqual(['SillyBunny-android-arm64-v8a-unsigned.apk', 'SillyBunny-android-sources.tar.zst']);
        expect(run(['staging', path.join(temp, 'build-out-staging')]).log.at(-1)).toBe('gradlew --no-daemon --console=plain -PdefaultRef=staging :app:assembleRelease');

        expect(lastJson(run(['release', out]).stderr)).toEqual({ code: 'output-not-empty', dir: out });
        expect(lastJson(run(['nightly', path.join(temp, 'x')]).stderr)).toEqual({ code: 'invalid-channel', channel: 'nightly' });
        expect(run(['release']).status).toBe(2);
        const signed = run(['release', path.join(temp, 'build-signed')], { ANDROID_KEY_ALIAS: 'release' });
        expect([signed.status, lastJson(signed.stderr), signed.log]).toEqual([1, { code: 'signing-variable-set', name: 'ANDROID_KEY_ALIAS' }, []]);
        expect(lastJson(run(['release', path.join(temp, 'build-jdk')], { FAKE_JAVA: '17' }).stderr)).toEqual({ code: 'jdk-21-required', found: '17' });
        const failed = run(['release', path.join(temp, 'build-failed')], { FAIL_GRADLE: '1' });
        expect([failed.status, lastJson(failed.stderr)]).toEqual([1, { code: 'step-failed', step: 'assemble-release', status: '7' }]);
    });

    const CERT = 'c0'.repeat(32);
    const KEYSTORE = randomBytes(300);
    const FAKE_SDK_TOOLS = {
        aapt2: [
            '[ "$1 $2" = "dump badging" ] || exit 2',
            'abi=$(sed -n \'s/^abi=//p\' "$3")',
            'echo "package: name=\'${FAKE_PACKAGE:-io.github.sillybunnyteam.sillybunny}\' versionCode=\'2\' versionName=\'1.2.0\'"',
            'echo "minSdkVersion:\'29\'"',
            'echo "targetSdkVersion:\'37\'"',
            'if grep -qx debuggable "$3"; then echo application-debuggable; fi',
            'echo "native-code: \'${FAKE_NATIVE_CODE:-$abi}\'"',
            '',
        ].join('\n'),
        zipalign: [
            'printf \'%s\\n\' "zipalign $*" >> "$TOOL_LOG"',
            'if [ "$1" = -c ]; then exit "${FAKE_ALIGN_STATUS:-0}"; fi',
            '[ "$1 $2 $3 $4" = "-P 16 -f 4" ] || exit 2',
            'cp "$5" "$6"',
            '',
        ].join('\n'),
        apksigner: [
            'printf \'%s\\n\' "apksigner $*" >> "$TOOL_LOG"',
            'command=$1',
            'shift',
            'if [ "$command" = sign ]; then',
            '    while [ "$#" -gt 1 ]; do',
            '        case "$1" in',
            '            --out) out=$2; shift 2 ;;',
            '            --ks) keystore=$2; shift 2 ;;',
            '            --ks-pass | --key-pass) variable=${2#env:}; [ -n "${!variable}" ] || exit 8; shift 2 ;;',
            '            *) shift ;;',
            '        esac',
            '    done',
            '    cmp -s "$keystore" "$EXPECTED_KEYSTORE" || exit 7',
            '    stat -c "keystore mode %a" "$keystore" >> "$TOOL_LOG"',
            '    { cat "$1"; echo signed; } > "$out"',
            '    if [ -n "$FAKE_IDSIG" ]; then : > "$out.idsig"; fi',
            '    exit 0',
            'fi',
            'file=${!#}',
            'abi=$(sed -n \'s/^abi=//p\' "$file")',
            'if [ -n "$FAKE_VERIFY_FAIL" ]; then echo "DOES NOT VERIFY"; exit 1; fi',
            'echo Verifies',
            'echo "Verified using v1 scheme (JAR signing): false"',
            'if [ "$2" = 24 ]; then echo "Verified using v2 scheme (APK Signature Scheme v2): true"; exit 0; fi',
            'echo "Verified using v2 scheme (APK Signature Scheme v2): false"',
            'echo "Verified using v3 scheme (APK Signature Scheme v3): true"',
            'echo "Verified using v3.1 scheme (APK Signature Scheme v3.1): false"',
            'echo "Verified using v4 scheme (APK Signature Scheme v4): false"',
            'echo "Number of signers: 1"',
            'cert=$FAKE_CERT',
            'echo "V3.0 Signer: certificate SHA-256 digest: $cert"',
            '',
        ].join('\n'),
    };

    function signSetup(name, { debuggable = false } = {}) {
        const root = checkoutWith(name, 'sign-release-apks.sh', { 'android/app/build.gradle.kts': 'android {\n    buildToolsVersion = "37.0.0"\n}\n' });
        const sdk = path.join(temp, `${name}-sdk`);
        const tools = path.join(sdk, 'build-tools', '37.0.0');
        mkdirSync(tools, { recursive: true });
        for (const [tool, script] of Object.entries(FAKE_SDK_TOOLS)) {
            writeFileSync(path.join(tools, tool), `#!/usr/bin/env bash\n${script}`);
            chmodSync(path.join(tools, tool), 0o755);
        }
        const unsigned = path.join(temp, `${name}-unsigned`);
        mkdirSync(unsigned);
        for (const abi of ['arm64-v8a']) {
            writeFileSync(path.join(unsigned, `SillyBunny-android-${abi}-unsigned.apk`), `abi=${abi}\n${debuggable ? 'debuggable\n' : ''}`);
        }
        const expected = path.join(temp, `${name}-keystore`);
        writeFileSync(expected, KEYSTORE);
        const log = path.join(temp, `${name}-tools.log`);
        writeFileSync(log, '');
        const run = (env = {}) => {
            const result = spawnSync('bash', [path.join(root, 'android', 'release', 'sign-release-apks.sh'), unsigned, path.join(temp, `${name}-out`)], {
                encoding: 'utf8',
                env: {
                    PATH: process.env.PATH,
                    HOME: process.env.HOME,
                    ANDROID_HOME: sdk,
                    TOOL_LOG: log,
                    EXPECTED_KEYSTORE: expected,
                    FAKE_CERT: CERT,
                    ANDROID_KEYSTORE_B64: KEYSTORE.toString('base64').replace(/.{60}/g, '$&\n'),
                    ANDROID_KEYSTORE_PASSWORD: 'store-secret',
                    ANDROID_KEY_ALIAS: 'release',
                    ANDROID_KEY_PASSWORD: 'key-secret',
                    ...env,
                },
            });
            return { ...result, log: readFileSync(log, 'utf8') };
        };
        return { root, sdk, tools, out: path.join(temp, `${name}-out`), keystore: path.join(root, 'android', '.gradle', 'signing', 'release.keystore'), run };
    }

    test('sign-release-apks.sh signs v2 and v3 after zipalign, verifies, prints the certificate and deletes the keystore', () => {
        const setup = signSetup('sign');
        const result = setup.run();
        expect([result.status, result.stderr.includes('sign-release-apks.sh failed:')]).toEqual([0, false]);
        expect(JSON.parse(result.stdout)).toEqual({ signingCertSha256: CERT, minSdk: 29, targetSdk: 37, buildTools: setup.tools });
        expect(readdirSync(setup.out).sort()).toEqual(['SillyBunny-android-arm64-v8a.apk']);
        expect(existsSync(setup.keystore)).toBe(false);
        const lines = result.log.trim().split('\n');
        const arm = [
            'zipalign -P 16 -f 4',
            'apksigner sign',
            'keystore mode 600',
            'zipalign -c -P 16 4',
            'apksigner verify --min-sdk-version 29 --max-sdk-version 37 --verbose --print-certs',
            'apksigner verify --min-sdk-version 24 --max-sdk-version 27 --verbose',
        ];
        expect(lines.map(line => arm.find(prefix => line.startsWith(prefix)) ?? line)).toEqual(arm);
        const sign = lines.find(line => line.startsWith('apksigner sign'));
        expect(sign).toContain('--ks-pass env:ANDROID_KEYSTORE_PASSWORD --ks-key-alias release --key-pass env:ANDROID_KEY_PASSWORD');
        expect(sign).toContain('--v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false');
        expect(result.log).not.toMatch(/store-secret|key-secret/);
        expect(statSync(path.join(setup.out, 'SillyBunny-android-arm64-v8a.apk')).size).toBeGreaterThan(0);
    });

    test('sign-release-apks.sh refuses debuggable or mismatched APKs and failed checks, and never leaves the keystore behind', () => {
        const debuggable = signSetup('sign-debuggable', { debuggable: true });
        const refused = debuggable.run();
        expect([refused.status, lastJson(refused.stderr).code]).toEqual([1, 'apk-debuggable']);
        expect(refused.log).not.toContain('apksigner sign');
        expect(existsSync(debuggable.keystore)).toBe(false);

        const cases = [
            [{ FAKE_VERIFY_FAIL: '1' }, 'verify-failed'],
            [{ FAKE_IDSIG: '1' }, 'v4-signature-written'],
            [{ FAKE_ALIGN_STATUS: '1' }, 'not-aligned'],
            [{ FAKE_NATIVE_CODE: 'x86_64' }, 'apk-native-code'],
            [{ FAKE_PACKAGE: 'io.github.other' }, 'apk-package'],
            [{ ANDROID_KEY_PASSWORD: '' }, 'signing-variable-missing'],
            [{ ANDROID_KEYSTORE_B64: '%%%' }, 'keystore-not-base64'],
        ];
        for (const [env, code] of cases) {
            const setup = signSetup(`sign-${code}`);
            const result = setup.run(env);
            expect([code, result.status, lastJson(result.stderr).code]).toEqual([code, 1, code]);
            expect(existsSync(setup.keystore)).toBe(false);
        }

        // A keystore that is already there is someone else's: refused and left alone.
        const existing = signSetup('sign-existing');
        mkdirSync(path.dirname(existing.keystore), { recursive: true });
        writeFileSync(existing.keystore, 'other');
        const kept = existing.run();
        expect([kept.status, lastJson(kept.stderr).code, readFileSync(existing.keystore, 'utf8')]).toEqual([1, 'keystore-exists', 'other']);
    });
});
