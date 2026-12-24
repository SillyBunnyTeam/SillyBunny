import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const workflow = parse(fs.readFileSync(new URL('../../../.github/workflows/pr-auto-manager.yml', import.meta.url), 'utf8'));
const branchLabels = parse(fs.readFileSync(new URL('../../../.github/pr-auto-labels-by-branch.yml', import.meta.url), 'utf8'));
const fileLabels = parse(fs.readFileSync(new URL('../../../.github/pr-auto-labels-by-files.yml', import.meta.url), 'utf8'));
const releaseConfig = parse(fs.readFileSync(new URL('../../../.github/release.yml', import.meta.url), 'utf8'));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function getClearReleaseStep() {
    return workflow.jobs['label-by-branches'].steps.find(
        step => step.name === 'Clear Release-Branch Warning Label When Allowed',
    );
}

function getTitleLabelStep() {
    return workflow.jobs['label-by-branches'].steps.find(
        step => step.name === 'Apply Labels Based on PR Title',
    );
}

function getExpectedReleasePrefixes() {
    const headRule = branchLabels['❗ Against Release Branch'][0].all.find(rule => rule['head-branch'])['head-branch'][0];
    return headRule.match(/^\^\(\?!([^)]+)\)$/)?.[1].split('|') ?? [];
}

async function runClearReleaseScript({ baseRef, headRef, headRepoFullName = 'SillyBunnyTeam/SillyBunny', removeLabelImpl } = {}) {
    const step = getClearReleaseStep();
    const removeLabel = jest.fn(removeLabelImpl ?? (async () => ({})));
    const context = {
        repo: { owner: 'SillyBunnyTeam', repo: 'SillyBunny' },
        issue: { number: 42 },
        payload: {
            pull_request: {
                base: { ref: baseRef },
                head: {
                    ref: headRef,
                    repo: headRepoFullName === null ? null : { full_name: headRepoFullName },
                },
            },
        },
    };
    const github = { rest: { issues: { removeLabel } } };
    const fn = new AsyncFunction('github', 'context', step.with.script);
    await fn(github, context);
    return removeLabel;
}

async function runTitleLabelScript({ title, existingLabels = [], includePullRequest = true } = {}) {
    const step = getTitleLabelStep();
    const addLabels = jest.fn(async () => ({}));
    const listLabelsOnIssue = Symbol('listLabelsOnIssue');
    const github = {
        rest: {
            issues: {
                listLabelsOnIssue,
                addLabels,
            },
        },
        paginate: jest.fn(async (route, params) => {
            if (route !== listLabelsOnIssue) {
                throw new Error('Unexpected API route');
            }
            expect(params).toEqual({
                owner: 'SillyBunnyTeam',
                repo: 'SillyBunny',
                issue_number: 42,
                per_page: 100,
            });
            return existingLabels.map(name => ({ name }));
        }),
    };
    const context = {
        repo: { owner: 'SillyBunnyTeam', repo: 'SillyBunny' },
        issue: { number: 42 },
        payload: includePullRequest ? { pull_request: { title } } : {},
    };
    const fn = new AsyncFunction('github', 'context', step.with.script);
    await fn(github, context);
    return { addLabels, paginate: github.paginate };
}

// The changed-files modes the labeler config uses, with the meaning actions/labeler gives them.
const FILE_MATCH_MODES = {
    'any-glob-to-any-file': (files, globs) => files.some(file => globs.some(glob => path.posix.matchesGlob(file, glob))),
    'any-glob-to-all-files': (files, globs) => files.every(file => globs.some(glob => path.posix.matchesGlob(file, glob))),
};

/** Labels that the file rules give a pull request that changes `filePaths`. */
function matchFileLabels(...filePaths) {
    const matched = [];
    for (const [label, ruleGroups] of Object.entries(fileLabels)) {
        const hit = ruleGroups.some(group => (group['changed-files'] ?? []).some(cfg => {
            const [[mode, globs]] = Object.entries(cfg);
            return FILE_MATCH_MODES[mode](filePaths, globs);
        }));
        if (hit) {
            matched.push(label);
        }
    }
    return matched.sort();
}

function matchBranchLabels(headBranch) {
    const matched = [];
    for (const [label, ruleGroups] of Object.entries(branchLabels)) {
        const hit = ruleGroups.some(group => Array.isArray(group['head-branch'])
            && group['head-branch'].some(pattern => new RegExp(pattern).test(headBranch)));
        if (hit) {
            matched.push(label);
        }
    }
    return matched.sort();
}

describe('pull request manager workflow', () => {
    test('relabels by branch when a pull request changes its base branch and by title on title edits', () => {
        // GitHub sends a base-branch or title change as `edited` with `changes.base` or `changes.title`; `synchronize` carries no `changes`.
        expect(workflow.on.pull_request_target.types).toContain('edited');
        const condition = workflow.jobs['label-by-branches'].if;
        expect(condition).toContain('!cancelled()');
        expect(condition).toContain('github.event.action == \'opened\'');
        expect(condition).toContain('github.event.action == \'edited\' && github.event.changes.base');
        expect(condition).toContain('github.event.action == \'edited\' && github.event.changes.title');
        expect(condition).not.toContain('\'synchronize\' && github.event.changes.base');

        const branchLabelerStep = workflow.jobs['label-by-branches'].steps.find(
            step => step.uses?.startsWith('actions/labeler@'),
        );
        expect(branchLabelerStep.if).toContain('github.event.action == \'opened\'');
        expect(branchLabelerStep.if).toContain('github.event.action == \'edited\' && github.event.changes.base');
        expect(branchLabelerStep.if).not.toContain('changes.title');
    });

    test('clears only the release-branch warning label after retargeting away from release', async () => {
        const steps = workflow.jobs['label-by-branches'].steps;
        const labelerStep = steps.find(step => step.uses?.startsWith('actions/labeler@'));
        expect(labelerStep?.with?.['sync-labels']).toBeUndefined();

        const clearStep = getClearReleaseStep();
        expect(clearStep).toBeDefined();
        expect(clearStep.uses).toMatch(/^actions\/github-script@[0-9a-f]{40}$/);
        expect(clearStep.with['github-token']).toBe('${{ steps.app.outputs.token || github.token }}');
        expect(clearStep.if).toContain('github.event.action == \'edited\' && github.event.changes.base');

        // Both pr-auto-manager.yml and .github/pr-auto-labels-by-branch.yml must agree on every allowed release prefix.
        const expectedPrefixes = getExpectedReleasePrefixes();
        expect(expectedPrefixes).toEqual(['releases/v', 'hotfix/', 'rollback/v', 'actions/']);

        const onStaging = await runClearReleaseScript({ baseRef: 'staging', headRef: 'fix/button' });
        expect(onStaging).toHaveBeenCalledWith({
            owner: 'SillyBunnyTeam',
            repo: 'SillyBunny',
            issue_number: 42,
            name: '❗ Against Release Branch',
        });

        for (const prefix of expectedPrefixes) {
            const allowedOnRelease = await runClearReleaseScript({ baseRef: 'release', headRef: `${prefix}test` });
            expect(allowedOnRelease).toHaveBeenCalledTimes(1);

            const forkOnRelease = await runClearReleaseScript({
                baseRef: 'release',
                headRef: `${prefix}test`,
                headRepoFullName: 'SomeoneElse/SillyBunny',
            });
            expect(forkOnRelease).not.toHaveBeenCalled();
        }

        const disallowedOnRelease = await runClearReleaseScript({ baseRef: 'release', headRef: 'fix/button' });
        expect(disallowedOnRelease).not.toHaveBeenCalled();

        const deletedForkOnRelease = await runClearReleaseScript({
            baseRef: 'release',
            headRef: 'hotfix/crash',
            headRepoFullName: null,
        });
        expect(deletedForkOnRelease).not.toHaveBeenCalled();

        const absentLabel = await runClearReleaseScript({
            baseRef: 'staging',
            headRef: 'fix/button',
            removeLabelImpl: async () => {
                const err = new Error('Not Found');
                err.status = 404;
                throw err;
            },
        });
        expect(absentLabel).toHaveBeenCalledTimes(1);

        await expect(runClearReleaseScript({
            baseRef: 'staging',
            headRef: 'fix/button',
            removeLabelImpl: async () => {
                const err = new Error('Forbidden');
                err.status = 403;
                throw err;
            },
        })).rejects.toThrow('Forbidden');
    });

    test('labels pull requests by changed files after branch labeling without races, checkouts, or cancellation leaks', () => {
        expect(workflow.permissions).toEqual({
            contents: 'read',
            issues: 'write',
            'pull-requests': 'write',
        });
        expect(workflow.concurrency['cancel-in-progress']).toBe(false);
        expect(workflow.concurrency.queue).toBe('max');
        expect(workflow.concurrency.group).toContain('github.event.label.id || github.event.label.name');
        expect(workflow.concurrency.group).toContain('github.event.changes.base || github.event.changes.title');
        expect(workflow.concurrency.group).toContain('\'updates\' || \'checks\'');

        const fileJob = workflow.jobs['label-by-files'];
        expect(fileJob).toBeDefined();
        expect(fileJob.needs).toEqual(['label-by-branches']);
        expect(fileJob.if).toBe('always() && !cancelled() && (github.event.action == \'opened\' || github.event.action == \'synchronize\')');
        expect(fileJob.permissions).toEqual({
            contents: 'read',
            issues: 'write',
            'pull-requests': 'write',
        });

        // Downstream jobs depend on label-by-files so actions/labeler finishes before label-by-size reads and updates labels.
        expect(workflow.jobs['check-merge-blocking-labels'].needs).toContain('label-by-files');
        expect(workflow.jobs['write-auto-comments'].needs).toContain('label-by-files');
        expect(workflow.jobs['label-by-size'].needs).toContain('label-by-files');

        for (const job of Object.values(workflow.jobs)) {
            expect(job.if).toContain('!cancelled()');
            expect(job['timeout-minutes']).toBeGreaterThan(0);
            expect(job['timeout-minutes']).toBeLessThanOrEqual(15);
            for (const step of job.steps.filter(s => s.uses)) {
                expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
            }
        }
        expect(workflow.jobs['check-merge-blocking-labels'].if).toContain('github.event_name == \'pull_request_target\'');
        expect(workflow.jobs['write-auto-comments'].if).toContain('github.event_name == \'pull_request_target\'');
        expect(workflow.jobs['write-auto-comments'].if).toContain('github.event.action == \'labeled\'');
        expect(workflow.jobs['write-auto-comments'].if).toContain('github.event.action == \'unlabeled\'');

        const checkoutInBranchJob = workflow.jobs['label-by-branches'].steps.find(
            step => step.uses?.startsWith('actions/checkout@'),
        );
        const checkoutInFileJob = fileJob.steps.find(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkoutInBranchJob).toBeUndefined();
        expect(checkoutInFileJob).toBeUndefined();

        const commentCheckout = workflow.jobs['write-auto-comments'].steps.find(
            step => step.uses?.startsWith('actions/checkout@'),
        );
        expect(commentCheckout?.with?.['persist-credentials']).toBe(false);

        // Without actions/checkout, actions/labeler fetches its config via repos.getContent and needs contents: read on the App token.
        for (const jobName of ['label-by-branches', 'label-by-files']) {
            const mintStep = workflow.jobs[jobName].steps.find(
                step => step.uses?.startsWith('actions/create-github-app-token@'),
            );
            expect(mintStep?.with?.['permission-contents']).toBe('read');
            expect(mintStep?.with?.['permission-issues']).toBe('write');
            expect(mintStep?.with?.['permission-pull-requests']).toBe('write');
        }

        const branchLabeler = workflow.jobs['label-by-branches'].steps.find(
            step => step.uses?.startsWith('actions/labeler@'),
        );
        const fileLabeler = fileJob.steps.find(step => step.uses?.startsWith('actions/labeler@'));
        expect(fileLabeler).toBeDefined();
        expect(fileLabeler.uses).toBe(branchLabeler.uses);
        expect(fileLabeler.uses).toMatch(/^actions\/labeler@[0-9a-f]{40}$/);
        expect(fileLabeler.with['configuration-path']).toBe('.github/pr-auto-labels-by-files.yml');
        expect(fileLabeler.with['repo-token']).toBe('${{ steps.app.outputs.token || github.token }}');
        expect(fileLabeler.with['sync-labels']).toBeUndefined();
        expect(fileLabeler.with.dot).not.toBe(false);

        for (const prefix of ['actions/create-github-app-token@', 'actions/github-script@', 'actions/labeler@']) {
            const pins = new Set(
                Object.values(workflow.jobs)
                    .flatMap(job => job.steps)
                    .filter(step => step.uses?.startsWith(prefix))
                    .map(step => step.uses),
            );
            expect(pins.size).toBe(1);
        }
    });

    test('matches expected file paths and never applies merge-blocking labels from changed files', () => {
        const blockingLabels = new Set([
            '⛔ Don\'t Merge',
            '🔨 Needs Work',
            '🔬 Needs Testing',
            '⛔ Waiting For External/Upstream',
            '💥💣 Breaking Changes',
        ]);

        for (const [label, ruleGroups] of Object.entries(fileLabels)) {
            expect(blockingLabels.has(label)).toBe(false);
            expect(Array.isArray(ruleGroups)).toBe(true);
            expect(ruleGroups.length).toBeGreaterThan(0);
            for (const group of ruleGroups) {
                expect(Object.keys(group)).toEqual(['changed-files']);
                expect(Array.isArray(group['changed-files'])).toBe(true);
                for (const cfg of group['changed-files']) {
                    const modes = Object.keys(cfg);
                    expect(modes).toHaveLength(1);
                    expect(Object.keys(FILE_MATCH_MODES)).toContain(modes[0]);
                    expect(Array.isArray(cfg[modes[0]])).toBe(true);
                    expect(cfg[modes[0]].length).toBeGreaterThan(0);
                }
            }
        }

        expect(matchFileLabels('android/app/src/main/Main.kt')).toEqual(['📱 Android']);
        expect(matchFileLabels('android/runtime.lock')).toEqual(['📥 Dependencies', '📱 Android']);
        expect(matchFileLabels('src/endpoints/server-admin.js')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('server.js')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('plugins.js')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('recover.js')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('Start.bat')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('Start-Bun.bat')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('Start-Node.bat')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('Start.command')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('Start-Bun.command')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('Start-Node.command')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('start.sh')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('start-bun.sh')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('start-node.sh')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('start-termux-bun.sh')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('start-termux-node.sh')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('default/config.yaml')).toEqual(['⚙️ config.yaml', '🏭 Backend Changes']);
        expect(matchFileLabels('.github/workflows/pr-auto-manager.yml')).toEqual(['🛠️ Build Changes']);
        expect(matchFileLabels('docker/docker-entrypoint.sh')).toEqual(['🛠️ Build Changes']);
        expect(matchFileLabels('.dockerignore')).toEqual(['🛠️ Build Changes']);
        expect(matchFileLabels('Dockerfile')).toEqual(['🛠️ Build Changes']);
        expect(matchFileLabels('webpack.config.js')).toEqual(['🏭 Backend Changes', '🛠️ Build Changes']);
        expect(matchFileLabels('docs/CONTRIBUTING.md')).toEqual(['documentation']);
        expect(matchFileLabels('docs/lessons/ci-workflows-and-ratchets.md')).toEqual(['documentation']);
        expect(matchFileLabels('public/locales/en.json')).toEqual(['🌐 Language']);
        expect(matchFileLabels('public/lib/dompurify.min.js')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('package.json')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('package-lock.json')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('bun.lock')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('plugins/package.json')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('scripts/art/package.json')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('scripts/art/package-lock.json')).toEqual(['📥 Dependencies']);
        expect(matchFileLabels('tests/unit/ci/pr-auto-manager-workflow.test.js')).toEqual(['🧪 Tests']);
        expect(matchFileLabels('tests/package.json')).toEqual(['📥 Dependencies', '🧪 Tests']);
        expect(matchFileLabels('tests/package-lock.json')).toEqual(['📥 Dependencies', '🧪 Tests']);

        expect(matchFileLabels('public/scripts/sillybunny-tabs.js')).toEqual([]);
        expect(matchFileLabels('README.md')).toEqual([]);
        expect(matchFileLabels('android-extra/Main.kt')).toEqual([]);
        expect(matchFileLabels('docs-extra/note.md')).toEqual([]);
        expect(matchFileLabels('tests-extra/helper.js')).toEqual([]);

        // A pull request gets the Tests or documentation label only when every changed file is a test or a doc.
        expect(matchFileLabels('tests/a.test.js', 'tests/support/util/b.js')).toEqual(['🧪 Tests']);
        expect(matchFileLabels('tests/a.test.js', 'src/users.js')).toEqual(['🏭 Backend Changes']);
        expect(matchFileLabels('docs/CONTRIBUTING.md', 'docs/lessons/ci-workflows-and-ratchets.md')).toEqual(['documentation']);
        expect(matchFileLabels('docs/UPSTREAM-TOUCH-LEDGER.md', 'public/scripts/sillybunny-tabs.js')).toEqual([]);
        expect(matchFileLabels('tests/package.json', 'package.json')).toEqual(['📥 Dependencies']);
    });

    test('pastes no expression into a script, checks out no pull request code, and keeps each job\'s permissions', () => {
        const steps = Object.values(workflow.jobs).flatMap(job => job.steps);
        for (const step of steps) {
            // pull_request_target runs with a write token, so outsider-controlled text reaches scripts only through env or context.payload.
            expect(step.run ?? '').not.toContain('${{');
            expect(step.with?.script ?? '').not.toContain('${{');
        }
        const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkouts.length).toBeGreaterThan(0);
        for (const checkout of checkouts) {
            expect(checkout.with?.ref).toBeUndefined();
            expect(checkout.with?.repository).toBeUndefined();
        }

        const labelWriter = { contents: 'read', issues: 'write', 'pull-requests': 'write' };
        const jobPermissions = Object.fromEntries(
            Object.entries(workflow.jobs).map(([name, job]) => [name, job.permissions ?? 'workflow']),
        );
        expect(jobPermissions).toEqual({
            'label-by-size': labelWriter,
            'label-by-branches': 'workflow',
            'label-by-files': labelWriter,
            'check-merge-blocking-labels': { checks: 'write', contents: 'read', 'pull-requests': 'read' },
            'write-auto-comments': 'workflow',
        });
    });

    test('labels test, chore, style, and revert pull requests from title and branch prefix', async () => {
        const titleStep = getTitleLabelStep();
        expect(titleStep).toBeDefined();
        expect(titleStep.uses).toMatch(/^actions\/github-script@[0-9a-f]{40}$/);
        expect(titleStep.with['github-token']).toBe('${{ steps.app.outputs.token || github.token }}');
        expect(titleStep.if).toBe('github.event.action == \'opened\' || (github.event.action == \'edited\' && github.event.changes.title)');

        const cases = [
            ['test: add route tests', '🧪 Tests'],
            ['test(server): add route tests', '🧪 Tests'],
            ['test!: rewrite harness', '🧪 Tests'],
            ['chore: bump bun', '🧹 Chore'],
            ['chore!: drop old flag', '🧹 Chore'],
            ['chore(deps)!: update lockfile', '🧹 Chore'],
            ['style: format yaml', '🎨 Style'],
            ['revert: undo broken merge', '⏪ Revert'],
        ];
        for (const [title, expected] of cases) {
            const { addLabels } = await runTitleLabelScript({
                title,
                existingLabels: ['🏭 Backend Changes'],
            });
            expect(addLabels).toHaveBeenCalledWith({
                owner: 'SillyBunnyTeam',
                repo: 'SillyBunny',
                issue_number: 42,
                labels: [expected],
            });
        }

        const alreadyPresent = await runTitleLabelScript({
            title: 'test: add route tests',
            existingLabels: ['🧪 Tests'],
        });
        expect(alreadyPresent.addLabels).not.toHaveBeenCalled();

        for (const ignoredTitle of [
            'fix: bug',
            'feat(ui): new option',
            'docs: clarify readme',
            'test(): empty scope',
            'test:no-space',
            'tests: plural type',
            'test:   ',
            'Test: uppercase type',
            '',
            undefined,
        ]) {
            const { addLabels, paginate } = await runTitleLabelScript({ title: ignoredTitle });
            expect(addLabels).not.toHaveBeenCalled();
            expect(paginate).not.toHaveBeenCalled();
        }

        const missingPayload = await runTitleLabelScript({ includePullRequest: false });
        expect(missingPayload.addLabels).not.toHaveBeenCalled();
        expect(missingPayload.paginate).not.toHaveBeenCalled();

        expect(matchBranchLabels('test/route-inputs')).toContain('🧪 Tests');
        expect(matchBranchLabels('tests/route-inputs')).toContain('🧪 Tests');
        expect(matchBranchLabels('chore/bun-1.4.5')).toContain('🧹 Chore');
        expect(matchBranchLabels('style/format-json')).toContain('🎨 Style');
        expect(matchBranchLabels('revert/bad-merge')).toContain('⏪ Revert');
        expect(matchBranchLabels('revert-123-fix/foo')).toContain('⏪ Revert');
        expect(matchBranchLabels('feat/android-apk')).toContain('📱 Android');

        expect(matchBranchLabels('fix/retest-button')).not.toContain('🧪 Tests');
        expect(matchBranchLabels('feat/chore-cleanup')).not.toContain('🧹 Chore');
        expect(matchBranchLabels('feat/styles')).not.toContain('🎨 Style');
        expect(matchBranchLabels('fix/reverted')).not.toContain('⏪ Revert');
    });

    test('keeps file-labeled dependency PRs in generated release notes while still excluding bot authors', () => {
        expect(releaseConfig.changelog.exclude.labels).not.toContain('📥 Dependencies');
        expect(releaseConfig.changelog.exclude.authors).toEqual(
            expect.arrayContaining(['dependabot', 'dependabot[bot]']),
        );
    });
});
