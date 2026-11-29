import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = path.resolve(process.cwd(), '..');
const source = readFileSync(path.join(repoRoot, '.github', 'workflows', 'nightly.yml'), 'utf8');
const workflow = parse(source);

describe('nightly workflow', () => {
    test('runs on a schedule and pins every staging test job to the resolved staging commit', () => {
        expect(source).toContain('- cron: \'17 3 * * *\'');
        expect(source).toContain('gh api "repos/$REPOSITORY/commits/staging" --jq .sha');
        expect(source).not.toContain('ref: ${{ needs.gate.outputs.sha }}');

        const gateRun = workflow.jobs.gate.steps[0].run;
        expect(gateRun).toContain('grep -Eq \'^[0-9a-f]{40}$\' <<< "$sha"');

        for (const jobName of ['checks', 'e2e-browsers', 'e2e-foundation']) {
            const steps = workflow.jobs[jobName].steps;
            const checkoutIndex = steps.findIndex(step => step.uses?.startsWith('actions/checkout@'));
            const pinIndex = steps.findIndex(step => step.name === 'Pin checkout to resolved staging commit');
            const setupNodeIndex = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'));

            expect(checkoutIndex).toBeGreaterThanOrEqual(0);
            expect(pinIndex).toBe(checkoutIndex + 1);
            expect(setupNodeIndex).toBeGreaterThan(pinIndex);

            expect(steps[checkoutIndex].with).toEqual({
                ref: 'staging',
                'fetch-depth': 0,
                'persist-credentials': false,
            });
            expect(steps[pinIndex].env).toEqual({
                TARGET_COMMIT: '${{ needs.gate.outputs.sha }}',
            });
            expect(steps[pinIndex].run).toContain('grep -Eq \'^[0-9a-f]{40}$\' <<< "$TARGET_COMMIT"');
            expect(steps[pinIndex].run).toContain('git merge-base --is-ancestor "$TARGET_COMMIT" HEAD');
            expect(steps[pinIndex].run).toContain('git checkout --quiet --detach "$TARGET_COMMIT"');
        }
    });

    test('skips a staging SHA that already passed unless forced', () => {
        expect(source).toContain('if [ "$FORCE" != "true" ] && [ "$state" = "success" ]; then');
        expect(source).toContain('if: needs.gate.outputs.run == \'true\'');
    });

    test('keeps one failure issue and one staleness reminder', () => {
        expect(source).toContain('FAILURE_LABEL: nightly-failure');
        expect(source).toContain('gh issue list --label "$FAILURE_LABEL" --state open --limit 1');
        expect(source).toContain('gh issue list --label "$REMINDER_LABEL" --state open --limit 1');
        expect(source).toContain('repos/$GH_REPO/releases/latest');
    });

    test('keeps launcher flags off the unit-test step', () => {
        // tests/server-supervisor.test.js asserts these are unset, so job-level env would fail every nightly.
        const checksJob = source.slice(source.indexOf('  checks:'), source.indexOf('  report:'));
        const jobEnv = checksJob.slice(0, checksJob.indexOf('    steps:'));
        const unitStep = checksJob.slice(checksJob.indexOf('- name: Unit tests'), checksJob.indexOf('- name: Frontend budgets'));
        for (const block of [jobEnv, unitStep]) {
            expect(block).not.toContain('SILLYBUNNY_LAUNCHER');
            expect(block).not.toContain('SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH');
        }
    });

    test('lints the root and tests packages', () => {
        const lintStep = source.slice(source.indexOf('- name: Lint'), source.indexOf('- name: Unit tests'));
        expect(lintStep).toContain('npm run lint\n');
        expect(lintStep).toContain('npm run lint --prefix tests');
    });

    test('pins every action to a full commit SHA', () => {
        const uses = [...source.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
        expect(uses.length).toBeGreaterThan(0);
        for (const reference of uses) {
            expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        }
    });
});
