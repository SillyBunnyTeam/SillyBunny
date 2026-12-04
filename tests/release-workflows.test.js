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

    test('release.yml carries the changelog section to the draft without widening any permission', () => {
        const workflow = parse(readWorkflow('release.yml'));
        const { 'validate-tag': validateTag, 'build-assets': buildAssets, 'draft-release': draftRelease } = workflow.jobs;

        // Reading the notes must not grant anything: the privileged job stays the only writer.
        expect(workflow.permissions).toEqual({ contents: 'read' });
        expect(validateTag.permissions).toEqual({ contents: 'read' });
        expect(buildAssets.permissions).toEqual({ contents: 'read' });
        expect(draftRelease.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });

        expect(validateTag.outputs['has-notes']).toBe('${{ steps.notes.outputs.has-notes }}');
        const tagIndex = validateTag.steps.findIndex(step => step.id === 'tag');
        const notesIndex = validateTag.steps.findIndex(step => step.id === 'notes');
        expect(notesIndex).toBe(tagIndex + 1);
        expect(validateTag.steps[notesIndex].run).toContain('node scripts/release-notes.js extract --version "$version" > "$notes_file"');

        const buildUpload = buildAssets.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
        const notesUpload = validateTag.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
        expect(notesUpload.uses).toBe(buildUpload.uses);
        expect(notesUpload.if).toBe('steps.notes.outputs.has-notes == \'true\'');
        expect(notesUpload.with.name).toBe('release-notes');
        expect(notesUpload.with.path).toBe('${{ runner.temp }}/release-notes/notes.md');

        const tarballDownload = draftRelease.steps.find(step => step.with?.name === 'release-tarballs');
        const notesDownload = draftRelease.steps.find(step => step.with?.name === 'release-notes');
        expect(notesDownload.uses).toBe(tarballDownload.uses);
        expect(notesDownload.if).toBe('needs.validate-tag.outputs.has-notes == \'true\'');
        expect(notesDownload.with.path).toBe('${{ runner.temp }}/release-notes');

        const createStep = draftRelease.steps.find(step => step.name === 'Create draft release');
        expect(createStep.env.HAS_NOTES).toBe('${{ needs.validate-tag.outputs.has-notes }}');
        // The generated PR list stays below the written text, and --notes-file is added only when the text exists.
        expect(createStep.run).toContain('--draft --verify-tag --generate-notes');
        expect(createStep.run.match(/args\+=\(--notes-file/g)).toHaveLength(1);
        expect(createStep.run).toMatch(/if \[ "\$HAS_NOTES" = "true" \]; then\n\s+args\+=\(--notes-file "\$RUNNER_TEMP\/release-notes\/notes\.md"\)\nfi/);
        expect(draftRelease.steps.map(step => step.run || '').join('\n')).not.toContain('scripts/release-notes.js');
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

    describePosix('release.yml Extract release notes behavior', () => {
        function runNotesStep({ scriptExists = true, tag = 'v2.0.0', exitCode = 0, stdout = '' }) {
            const workflow = parse(readWorkflow('release.yml'));
            const step = workflow.jobs['validate-tag'].steps.find(candidate => candidate.id === 'notes');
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

        test('never fails the job and removes the partial file on any other failure (exit 1)', () => {
            const { result, outputs, notes } = runNotesStep({ exitCode: 1, stdout: 'partial' });
            expect(result.status).toBe(0);
            expect(outputs).toBe('has-notes=false\n');
            expect(notes).toBeNull();
            expect(result.stdout).toContain('::warning title=Release notes skipped::release-notes extract failed with exit code 1');
        });
    });

    test('release-checks.yml adds the What\'s New check as a job that checks release/v* and hotfix/* branches only', () => {
        const workflow = parse(readWorkflow('release-checks.yml'));
        const jobIds = Object.keys(workflow.jobs);
        expect(jobIds.indexOf('check-whats-new')).toBe(jobIds.indexOf('check-copy-placeholders') + 1);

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
        const checkedArm = 'release/v* | hotfix/*)';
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

        test.each(['release/v2.0.0', 'hotfix/x'])('fetches the base commit and runs the release check on %s', (headRef) => {
            const { result, calls } = runCheckStep(headRef);
            expect(result.status).toBe(0);
            expect(calls).toEqual([
                `git fetch --no-tags --depth=1 origin ${'b'.repeat(40)}`,
                'node scripts/release-notes.js check --release --base-ref FETCH_HEAD',
            ]);
        });

        test.each(['release/v2.0.0', 'hotfix/x'])('fails the job on %s with the exit code of the release check', (headRef) => {
            const { result, calls } = runCheckStep(headRef, 1);
            expect(result.status).toBe(1);
            expect(calls).toHaveLength(2);
        });

        test.each(['rollback/v1.2.3', 'actions/x', 'feature/release/v2.0.0', 'feature/hotfix/x', 'staging'])('reports success without a check on %s', (headRef) => {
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

    test('prepare-release branches from staging into a release/v* branch that pr-metadata accepts', () => {
        const source = readWorkflow('prepare-release.yml');
        const prMetadata = readWorkflow('pr-metadata.yml');
        expect(source).toContain('ref: staging');
        expect(source).toContain('echo "branch=release/v$version"');
        expect(source).toContain('--base release');
        expect(source).toContain('--title "chore: release v$VERSION"');
        expect(prMetadata).toContain('release/v* | hotfix/* | rollback/v*');
    });

    test('prepare-release scaffolds and syncs the release notes and stages exactly the files they write', () => {
        const source = readWorkflow('prepare-release.yml');
        const steps = parse(source).jobs['prepare-release'].steps;
        const bump = steps.find(step => step.name === 'Bump version and scaffold release notes');
        expect(bump).toBeDefined();
        const scaffold = bump.run.indexOf('node scripts/release-notes.js scaffold --version "$VERSION"');
        const sync = bump.run.indexOf('node scripts/release-notes.js sync');
        expect(scaffold).toBeGreaterThan(bump.run.indexOf('node scripts/bump-version.js "$VERSION"'));
        expect(sync).toBeGreaterThan(scaffold);

        const commit = steps.find(step => step.name === 'Commit and push release branch');
        expect(commit.run).toContain('git add package.json package-lock.json public/script.js src/endpoints/horde.js docs/CHANGELOG.md public/scripts/sillybunny-whats-new.js\n');

        // PREVIOUS_TAG still names the previous release in the PR body, so its computation stays.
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
