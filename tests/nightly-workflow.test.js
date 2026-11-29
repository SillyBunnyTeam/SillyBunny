import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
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

    test('serves raw client modules for e2e coverage in the checks job', () => {
        const checks = workflow.jobs.checks;
        expect(checks['runs-on']).toBe('ubuntu-24.04');
        expect(checks.env.SILLYBUNNY_TEST_BASE_URL).toBe('http://127.0.0.1:4444');
        expect(checks.steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@')).with['bun-version']).toBe('1.4.4');

        const e2eStep = checks.steps.find(step => step.name === 'Bun boot smoke and e2e');
        expect(e2eStep.env).toEqual({
            SB_DEV: '1',
            SILLYBUNNY_LAUNCHER: '1',
            SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH: '1',
            SILLYBUNNY_E2E_COVERAGE_DIR: '${{ runner.temp }}/e2e-coverage-raw',
        });
        expect(e2eStep.run).toContain('npm run test:e2e --prefix tests -- --workers=1 --reporter=line,html');
        const coverageReportStep = checks.steps.find(step => step.name === 'Report e2e client module coverage');
        expect(coverageReportStep.run).toContain('--json-out "$RUNNER_TEMP/e2e-client-coverage/report.json"');
        expect(coverageReportStep.run).toContain('--markdown-out "$RUNNER_TEMP/e2e-client-coverage/report.md"');
    });

    test('runs WebKit blocking and Firefox non-blocking e2e legs on isolated managed Bun servers', () => {
        const job = workflow.jobs['e2e-browsers'];
        expect(job.needs).toBe('gate');
        expect(job.if).toBe('needs.gate.outputs.run == \'true\'');
        expect(job['runs-on']).toBe('ubuntu-24.04');
        expect(job.strategy['fail-fast']).toBe(false);
        expect(job.strategy.matrix.include).toEqual([
            { browser: 'webkit', non_blocking: false },
            { browser: 'firefox', non_blocking: true },
        ]);
        expect(job['continue-on-error']).toBe('${{ matrix.non_blocking }}');
        expect(job.env).toEqual({
            CI: 'true',
            PLAYWRIGHT_HTML_OPEN: 'never',
        });
        expect(job.env).not.toHaveProperty('SILLYBUNNY_TEST_BASE_URL');

        const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkout.with).toEqual({
            ref: 'staging',
            'fetch-depth': 0,
            'persist-credentials': false,
        });

        const installBrowser = job.steps.find(step => step.name === 'Install browser');
        expect(installBrowser.env).toEqual({ BROWSER: '${{ matrix.browser }}' });
        expect(installBrowser.run).toContain('npx --no-install playwright install --with-deps "$BROWSER"');

        const runStep = job.steps.find(step => step.name === 'Run browser e2e');
        expect(runStep.env).toEqual({
            BROWSER: '${{ matrix.browser }}',
            SILLYBUNNY_LAUNCHER: '1',
            SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH: '1',
            SILLYBUNNY_TEST_SERVER_RUNTIME: 'bun',
            SILLYBUNNY_TEST_SERVERS: '1',
            SILLYBUNNY_TEST_ISOLATE_ACCOUNTS: '1',
            SILLYBUNNY_TEST_SERVER_LOG: '${{ runner.temp }}/sillybunny-server.log',
        });
        expect(runStep.run).toBe('npm run "test:e2e:$BROWSER" --prefix tests -- --workers=2 --reporter=line,html');
        expect(runStep.run).not.toContain('bun server.js');
        expect(runStep.run).not.toContain('e2e-servers-prime.js');

        const logStep = job.steps.find(step => step.name === 'Print server log on failure');
        const uploadStep = job.steps.find(step => step.name === 'Upload failure diagnostics');
        expect(logStep.if).toBe('failure() || cancelled()');
        expect(uploadStep.if).toBe('failure() || cancelled()');

        const report = workflow.jobs.report;
        expect(report.needs).toEqual(['gate', 'checks', 'e2e-browsers', 'e2e-foundation']);
        const reportStep = report.steps[0];
        expect(reportStep.env.CHECKS_RESULT).toBe('${{ needs.checks.result }}');
        expect(reportStep.env.BROWSERS_RESULT).toBe('${{ needs.e2e-browsers.result }}');
        expect(reportStep.env.FOUNDATION_RESULT).toBe('${{ needs.e2e-foundation.result }}');
        expect(reportStep.run).toContain('"$FOUNDATION_RESULT" = "success"');
        expect(reportStep.run).toContain('"$FOUNDATION_RESULT" = "failure"');
        expect(reportStep.run).toContain('"$FOUNDATION_RESULT" = "cancelled"');
        expect(reportStep.run).toContain('e2e-foundation=$FOUNDATION_RESULT');
    });

    test('runs the Chromium and WebKit foundation E2E suite on Ubuntu 24.04', () => {
        const job = workflow.jobs['e2e-foundation'];
        expect(job.name).toBe('🌙 Foundation E2E (Chromium & WebKit)');
        expect(job.needs).toBe('gate');
        expect(job.if).toBe('needs.gate.outputs.run == \'true\'');
        expect(job['runs-on']).toBe('ubuntu-24.04');
        expect(job['timeout-minutes']).toBe(60);
        expect(job.env).toEqual({
            CI: 'true',
            PLAYWRIGHT_HTML_OPEN: 'never',
        });

        const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkout.with).toEqual({
            ref: 'staging',
            'fetch-depth': 0,
            'persist-credentials': false,
        });
        const setupNode = job.steps.find(step => step.uses?.startsWith('actions/setup-node@'));
        expect(setupNode.with['node-version']).toBe(24);

        const installStep = job.steps.find(step => step.name === 'Install Chromium and WebKit');
        expect(installStep['working-directory']).toBe('tests');
        expect(installStep.run).toBe('npx --no-install playwright install --with-deps chromium webkit');

        const runStep = job.steps.find(step => step.name === 'Run foundation e2e');
        expect(runStep['working-directory']).toBe('tests');
        expect(runStep.run).toBe('npx --no-install playwright test --config playwright.foundation.config.js --reporter=line,html');

        const uploadStep = job.steps.find(step => step.name === 'Upload failure diagnostics');
        expect(uploadStep.if).toBe('failure() || cancelled()');
        expect(uploadStep.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    });

    test('pins every action to a full commit SHA', () => {
        const uses = [...source.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
        expect(uses.length).toBeGreaterThan(0);
        for (const reference of uses) {
            expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        }
    });
});
