import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { parse } from 'yaml';

const workflow = parse(fs.readFileSync(new URL('../.github/workflows/pr-auto-manager.yml', import.meta.url), 'utf8'));
const branchLabels = parse(fs.readFileSync(new URL('../.github/pr-auto-labels-by-branch.yml', import.meta.url), 'utf8'));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function getClearReleaseStep() {
    return workflow.jobs['label-by-branches'].steps.find(
        step => step.name === 'Clear Release-Branch Warning Label When Allowed',
    );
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

describe('pull request manager workflow', () => {
    test('relabels by branch when a pull request changes its base branch', () => {
        // GitHub sends a base-branch change as `edited` with `changes.base`; `synchronize` carries no `changes`.
        expect(workflow.on.pull_request_target.types).toContain('edited');
        const condition = workflow.jobs['label-by-branches'].if;
        expect(condition).toContain('github.event.action == \'opened\'');
        expect(condition).toContain('github.event.action == \'edited\' && github.event.changes.base');
        expect(condition).not.toContain('\'synchronize\' && github.event.changes.base');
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
        const headRule = branchLabels['❗ Against Release Branch'][0].all.find(rule => rule['head-branch'])['head-branch'][0];
        const expectedPrefixes = headRule.match(/^\^\(\?!([^)]+)\)$/)?.[1].split('|') ?? [];
        expect(expectedPrefixes).toEqual(['release/v', 'hotfix/', 'rollback/v', 'actions/']);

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
});
