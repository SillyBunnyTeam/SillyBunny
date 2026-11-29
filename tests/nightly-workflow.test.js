import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const source = readFileSync(path.join(repoRoot, '.github', 'workflows', 'nightly.yml'), 'utf8');
const workflow = parse(source);

describe('nightly workflow', () => {
    test('runs on a schedule and pins every staging job to the resolved staging commit', () => {
        expect(workflow.on.schedule).toEqual([{ cron: '17 3 * * *' }]);
        expect(source).toContain('gh api "repos/$REPOSITORY/commits/staging" --jq .sha');
        expect(source).not.toContain('ref: ${{ needs.gate.outputs.sha }}');

        const gateRun = workflow.jobs.gate.steps[0].run;
        expect(gateRun).toContain('grep -Eq \'^[0-9a-f]{40}$\' <<< "$sha"');
        expect(gateRun).toContain('gh api "repos/$REPOSITORY/commits/$sha/status"');

        for (const jobName of ['checks', 'e2e-chromium', 'e2e-coverage-report', 'e2e-browsers', 'e2e-foundation']) {
            const steps = workflow.jobs[jobName].steps;
            const checkoutIndex = steps.findIndex(step => step.uses?.startsWith('actions/checkout@'));
            const pinIndex = steps.findIndex(step => step.name === 'Pin checkout to resolved staging commit');
            const setupNodeIndex = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'));

            expect(checkoutIndex).toBeGreaterThanOrEqual(0);
            expect(pinIndex).toBe(checkoutIndex + 1);
            expect(setupNodeIndex).toBeGreaterThan(pinIndex);

            expect(steps[checkoutIndex].with).toEqual({
                ref: 'refs/heads/staging',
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

        const stalenessCheckout = workflow.jobs.staleness.steps.find(step => step.uses?.startsWith('actions/checkout@'));
        expect(stalenessCheckout.with).toEqual({
            ref: 'refs/heads/staging',
            'fetch-depth': 0,
            'persist-credentials': false,
        });
    });

    test('skips a staging SHA that already passed unless forced', () => {
        const gateRun = workflow.jobs.gate.steps[0].run;
        expect(gateRun).toContain('if [ "$FORCE" != "true" ] && [ "$state" = "success" ]; then');
        for (const jobName of ['checks', 'e2e-chromium', 'e2e-browsers', 'e2e-foundation']) {
            expect(workflow.jobs[jobName].if).toBe('needs.gate.outputs.run == \'true\'');
        }
    });

    test('keeps one failure issue and one staleness reminder', () => {
        expect(workflow.env.FAILURE_LABEL).toBe('nightly-failure');
        expect(workflow.env.REMINDER_LABEL).toBe('release-reminder');
        expect(workflow.jobs.report.steps[0].run).toContain('gh issue list --label "$FAILURE_LABEL" --state open --limit 1');
        expect(workflow.jobs.staleness.steps[1].run).toContain('gh issue list --label "$REMINDER_LABEL" --state open --limit 1');
        expect(workflow.jobs.staleness.steps[1].run).toContain('repos/$GH_REPO/releases/latest');
    });

    test('keeps launcher flags off the unit-test step in checks', () => {
        // tests/server-supervisor.test.js asserts these are unset, so job-level env would fail every nightly.
        const checks = workflow.jobs.checks;
        const unitStep = checks.steps.find(step => step.name === 'Unit tests');

        expect(checks['runs-on']).toBe('ubuntu-24.04');
        expect(checks['timeout-minutes']).toBe(30);
        expect(checks.env).toEqual({
            CI: 'true',
            SILLYBUNNY_TEST_BASE_URL: 'http://127.0.0.1:4444',
        });
        expect(unitStep.env).toBeUndefined();
        expect(unitStep.run).toBe('npm run test:unit --prefix tests');
        expect(checks.steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@')).with['bun-version']).toBe('1.4.4');
    });

    test('lints the root and tests packages', () => {
        const lintStep = workflow.jobs.checks.steps.find(step => step.name === 'Lint');
        expect(lintStep.run).toContain('npm run lint\n');
        expect(lintStep.run).toContain('npm run lint --prefix tests');
    });

    test('shards Chromium e2e with SB_DEV client coverage and merges shard reports', () => {
        const job = workflow.jobs['e2e-chromium'];
        expect(job.needs).toBe('gate');
        expect(job.if).toBe('needs.gate.outputs.run == \'true\'');
        expect(job['runs-on']).toBe('ubuntu-24.04');
        expect(job['timeout-minutes']).toBe(90);
        expect(job.strategy['fail-fast']).toBe(false);
        expect(job.strategy.matrix.shard).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(job.env).toEqual({
            CI: 'true',
            PLAYWRIGHT_HTML_OPEN: 'never',
        });
        expect(job.env).not.toHaveProperty('SILLYBUNNY_TEST_BASE_URL');
        expect(job.steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@')).with['bun-version']).toBe('1.4.4');

        const runStep = job.steps.find(step => step.name === 'Run Chromium e2e shard');
        expect(runStep.env).toEqual({
            SB_DEV: '1',
            SILLYBUNNY_LAUNCHER: '1',
            SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH: '1',
            SILLYBUNNY_TEST_SERVER_RUNTIME: 'bun',
            SILLYBUNNY_TEST_SERVERS: '2',
            SILLYBUNNY_TEST_ISOLATE_ACCOUNTS: '1',
            SILLYBUNNY_TEST_SERVER_LOG: '${{ runner.temp }}/sillybunny-server.log',
            SILLYBUNNY_E2E_COVERAGE_DIR: '${{ runner.temp }}/e2e-coverage-raw',
            SHARD: '${{ matrix.shard }}',
            SHARDS: '8',
        });
        expect(runStep.run).toBe('npm run test:e2e --prefix tests -- --shard="$SHARD/$SHARDS" --workers=2 --reporter=line,html');

        const uploadRaw = job.steps.find(step => step.name === 'Upload raw e2e client coverage shard');
        expect(uploadRaw.if).toBe('always()');
        expect(uploadRaw.with.path).toBe('${{ runner.temp }}/e2e-coverage-raw/');

        const logStep = job.steps.find(step => step.name === 'Print server log on failure');
        const uploadDiag = job.steps.find(step => step.name === 'Upload failure diagnostics');
        expect(logStep.if).toBe('failure() || cancelled()');
        expect(uploadDiag.if).toBe('failure() || cancelled()');

        const reportJob = workflow.jobs['e2e-coverage-report'];
        expect(reportJob.needs).toEqual(['gate', 'e2e-chromium']);
        expect(reportJob.if).toBe('always() && needs.gate.outputs.run == \'true\'');
        expect(reportJob['continue-on-error']).toBe(true);

        const guardStep = reportJob.steps.find(step => step.name === 'Check coverage reporter support');
        expect(guardStep.id).toBe('coverage');
        expect(guardStep.run).toContain('[ -f scripts/report-e2e-client-coverage.js ]');

        const downloadStep = reportJob.steps.find(step => step.name === 'Download raw e2e client coverage shards');
        expect(downloadStep.if).toBe('steps.coverage.outputs.ready == \'true\'');
        expect(downloadStep.uses).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/);

        const coverageReportStep = reportJob.steps.find(step => step.name === 'Report e2e client module coverage');
        expect(coverageReportStep.if).toBe('steps.coverage.outputs.ready == \'true\'');
        expect(coverageReportStep.run).toContain('node scripts/report-e2e-client-coverage.js');
        expect(coverageReportStep.run).toContain('--json-out "$RUNNER_TEMP/e2e-client-coverage/report.json"');
        expect(coverageReportStep.run).toContain('--markdown-out "$RUNNER_TEMP/e2e-client-coverage/report.md"');

        const uploadReport = reportJob.steps.find(step => step.name === 'Upload e2e client coverage report');
        expect(uploadReport.if).toBe('always() && steps.coverage.outputs.ready == \'true\'');
        expect(uploadReport.with.path).toContain('e2e-client-coverage/');
    });

    test('runs WebKit blocking and Firefox non-blocking e2e legs with pre-#1067 harness guard', () => {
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

        const guardStep = job.steps.find(step => step.name === 'Check managed browser harness support');
        expect(guardStep.id).toBe('harness');
        expect(guardStep.run).toContain('resolvePrimeBrowser');
        expect(guardStep.run).toContain('managedServers');

        const installBrowser = job.steps.find(step => step.name === 'Install browser');
        expect(installBrowser.if).toBe('steps.harness.outputs.ready == \'true\'');
        expect(installBrowser.env).toEqual({ BROWSER: '${{ matrix.browser }}' });
        expect(installBrowser.run).toContain('npx --no-install playwright install --with-deps "$BROWSER"');

        const runStep = job.steps.find(step => step.name === 'Run browser e2e');
        expect(runStep.if).toBe('steps.harness.outputs.ready == \'true\'');
        expect(runStep.env).toEqual({
            BROWSER: '${{ matrix.browser }}',
            SILLYBUNNY_LAUNCHER: '1',
            SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH: '1',
            SILLYBUNNY_TEST_SERVER_RUNTIME: 'bun',
            SILLYBUNNY_TEST_SERVERS: '1',
            SILLYBUNNY_TEST_ISOLATE_ACCOUNTS: '1',
            SILLYBUNNY_TEST_SERVER_LOG: '${{ runner.temp }}/sillybunny-server.log',
        });
        expect(runStep.run).toBe('timeout --kill-after=2m --signal=SIGTERM 75m npm run "test:e2e:$BROWSER" --prefix tests -- --workers=2 --reporter=line,html');
        expect(runStep.run).not.toContain('bun server.js');
        expect(runStep.run).not.toContain('e2e-servers-prime.js');

        const logStep = job.steps.find(step => step.name === 'Print server log on failure');
        const uploadStep = job.steps.find(step => step.name === 'Upload failure diagnostics');
        expect(logStep.if).toBe('steps.harness.outputs.ready == \'true\' && (failure() || cancelled())');
        expect(uploadStep.if).toBe('steps.harness.outputs.ready == \'true\' && (failure() || cancelled())');

        const report = workflow.jobs.report;
        expect(report.needs).toEqual(['gate', 'checks', 'e2e-chromium', 'e2e-browsers', 'e2e-foundation']);
        const reportStep = report.steps[0];
        expect(reportStep.env.CHECKS_RESULT).toBe('${{ needs.checks.result }}');
        expect(reportStep.env.CHROMIUM_RESULT).toBe('${{ needs.e2e-chromium.result }}');
        expect(reportStep.env.BROWSERS_RESULT).toBe('${{ needs.e2e-browsers.result }}');
        expect(reportStep.env.FOUNDATION_RESULT).toBe('${{ needs.e2e-foundation.result }}');
        expect(reportStep.run).toContain('"$CHROMIUM_RESULT" = "success"');
        expect(reportStep.run).toContain('"$FOUNDATION_RESULT" = "success"');
        expect(reportStep.run).toContain('"$FOUNDATION_RESULT" = "failure"');
        expect(reportStep.run).toContain('"$FOUNDATION_RESULT" = "cancelled"');
        expect(reportStep.run).toContain('e2e-chromium=$CHROMIUM_RESULT');
        expect(reportStep.run).toContain('e2e-foundation=$FOUNDATION_RESULT');
        expect(reportStep.run).toContain('elif [ "$state" = "failure" ] || [ "$state" = "error" ]; then');
    });

    test('runs the Chromium and WebKit foundation E2E suite on Ubuntu 24.04 with pre-#1067 guard', () => {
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

        const guardStep = job.steps.find(step => step.name === 'Check foundation E2E harness support');
        expect(guardStep.id).toBe('harness');
        expect(guardStep.run).toContain('PRIMED_WORLD_INFO_ALERT_FLAGS');

        const setupNode = job.steps.find(step => step.uses?.startsWith('actions/setup-node@'));
        expect(setupNode.if).toBe('steps.harness.outputs.ready == \'true\'');
        expect(setupNode.with['node-version']).toBe(24);

        const installStep = job.steps.find(step => step.name === 'Install Chromium and WebKit');
        expect(installStep.if).toBe('steps.harness.outputs.ready == \'true\'');
        expect(installStep['working-directory']).toBe('tests');
        expect(installStep.run).toBe('npx --no-install playwright install --with-deps chromium webkit');

        const runStep = job.steps.find(step => step.name === 'Run foundation e2e');
        expect(runStep.if).toBe('steps.harness.outputs.ready == \'true\'');
        expect(runStep['working-directory']).toBe('tests');
        expect(runStep.run).toBe('npx --no-install playwright test --config playwright.foundation.config.js --reporter=line,html');

        const uploadStep = job.steps.find(step => step.name === 'Upload failure diagnostics');
        expect(uploadStep.if).toBe('steps.harness.outputs.ready == \'true\' && (failure() || cancelled())');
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
