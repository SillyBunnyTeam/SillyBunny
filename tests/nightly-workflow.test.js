import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');
const source = readWorkflow('nightly.yml');
const workflow = parse(source);
const shardsSource = readWorkflow('e2e-chromium-shards.yml');
const shardsWorkflow = parse(shardsSource);

const GATE_SHA = '${{ needs.gate.outputs.sha }}';
// These jobs report on request or on a schedule of their own, so the nightly result does not wait for them.
const OUTSIDE_RESULT = new Set(['gate', 'report', 'staleness', 'e2e-chromium-coverage', 'e2e-coverage-report']);

// The gate resolves the SHA, the report reads job results, and the staleness reminder reads staging on purpose.
const SKIPS_CHECKOUT = new Set(['gate', 'report', 'staleness']);

function findCheckoutStep(job) {
    return job.steps?.find(step => step.uses?.startsWith('actions/checkout@'));
}

describe('nightly workflow', () => {
    test('pins every action to a full commit SHA, and every local workflow it calls exists', () => {
        const references = [source, shardsSource].flatMap(text => [...text.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]));
        const local = references.filter(reference => reference.startsWith('./'));
        const remote = references.filter(reference => !reference.startsWith('./'));

        expect(remote.length).toBeGreaterThan(0);
        expect(remote.filter(reference => !/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(reference))).toEqual([]);
        expect(local.filter(reference => !existsSync(path.join(repoRoot, reference)))).toEqual([]);
    });

    test('runs on a schedule and tests the SHA that the gate resolved in every job', () => {
        expect(workflow.on.schedule).toHaveLength(1);

        const refs = {};
        const persisted = {};
        for (const [name, job] of Object.entries(workflow.jobs)) {
            if (SKIPS_CHECKOUT.has(name)) {
                continue;
            }
            const checkout = findCheckoutStep(job);
            refs[name] = checkout ? checkout.with.ref : job.with?.ref;
            if (checkout) {
                persisted[name] = checkout.with['persist-credentials'];
            }
        }
        expect(Object.keys(refs).sort()).toEqual(Object.keys(workflow.jobs).filter(name => !SKIPS_CHECKOUT.has(name)).sort());
        expect(Object.values(refs).filter(ref => ref !== GATE_SHA)).toEqual([]);
        expect(Object.values(persisted).filter(value => value !== false)).toEqual([]);
    });

    test('skips a staging SHA that already passed unless forced, and runs every gated job only then', () => {
        const gateRun = workflow.jobs.gate.steps[0].run;
        expect(gateRun).toContain('"$FORCE" != "true"');
        expect(gateRun).toContain('commits/$sha/status');

        const ungated = Object.entries(workflow.jobs)
            .filter(([name]) => name !== 'gate' && name !== 'staleness')
            .filter(([, job]) => !job.if?.includes('needs.gate.outputs.run'))
            .map(([name]) => name);
        expect(ungated).toEqual([]);
    });

    test('writes a status and the failure issue only for staging', () => {
        const reportRun = workflow.jobs.report.steps.find(step => step.run?.includes('statuses/')).run;
        const publishGuard = reportRun.indexOf('"$PUBLISH" != "true"');
        expect(publishGuard).toBeGreaterThan(-1);
        expect(reportRun.indexOf('statuses/')).toBeGreaterThan(publishGuard);
        expect(reportRun.indexOf('gh issue')).toBeGreaterThan(publishGuard);

        const gateRun = workflow.jobs.gate.steps[0].run;
        expect(gateRun).toMatch(/if \[ "\$REF" != "staging" \]; then[\s\S]*publish=false/);
        expect(workflow.jobs.report.permissions).not.toHaveProperty('contents', 'write');
    });

    test('keeps one failure issue and one staleness reminder', () => {
        expect(workflow.env.FAILURE_LABEL).toBe('nightly-failure');
        expect(workflow.env.REMINDER_LABEL).toBe('release-reminder');
        const reportRun = workflow.jobs.report.steps.find(step => step.run?.includes('statuses/')).run;
        expect(reportRun).toContain('gh issue list --label "$FAILURE_LABEL" --state open --limit 1');
        const stalenessRun = workflow.jobs.staleness.steps.find(step => step.run?.includes('releases/latest')).run;
        expect(stalenessRun).toContain('gh issue list --label "$REMINDER_LABEL" --state open --limit 1');
    });

    test('keeps launcher flags off the unit-test step in checks', () => {
        // tests/server-supervisor.test.js asserts these are unset, so job-level env would fail every nightly.
        const checks = workflow.jobs.checks;
        const unitStep = checks.steps.find(step => step.name === 'Unit tests');

        expect(checks.env).not.toHaveProperty('SILLYBUNNY_LAUNCHER');
        expect(checks.env).not.toHaveProperty('SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH');
        expect(unitStep.env).toBeUndefined();
    });

    test('lets the result wait for every job except the on-request coverage jobs', () => {
        const waitedFor = Object.keys(workflow.jobs).filter(name => !OUTSIDE_RESULT.has(name));
        expect([...workflow.jobs.report.needs].sort()).toEqual([...waitedFor, 'gate'].sort());
    });

    test('lets only Firefox and the coverage report fail without failing the nightly', () => {
        const nonBlocking = Object.entries(workflow.jobs)
            .filter(([, job]) => job['continue-on-error'] !== undefined)
            .map(([name, job]) => [name, job['continue-on-error']]);
        expect(nonBlocking).toEqual([
            ['e2e-coverage-report', true],
            ['e2e-browsers', '${{ matrix.browser == \'firefox\' }}'],
        ]);
    });

    test('runs a missing test harness as a failure instead of skipping the job', () => {
        expect(source).not.toMatch(/outputs\.(ready|harness|coverage)/);
        expect(source).not.toContain('waiting for #1067');
    });

    test('runs client coverage only when a manual run asks for it', () => {
        expect(workflow.on.workflow_dispatch.inputs.coverage.default).toBe(false);
        for (const name of ['e2e-chromium-coverage', 'e2e-coverage-report']) {
            expect(workflow.jobs[name].if).toContain('github.event_name == \'workflow_dispatch\'');
            expect(workflow.jobs[name].if).toContain('inputs.coverage');
        }
        expect(workflow.jobs['e2e-chromium-coverage'].with.coverage).toBe(true);
        expect(workflow.jobs['e2e-chromium'].with.coverage).toBeUndefined();

        const download = workflow.jobs['e2e-coverage-report'].steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
        // A re-run of failed shards must still find the shards that passed on an earlier attempt.
        expect(download.with.pattern).not.toContain('run_attempt');
        expect(download.with.pattern).not.toContain('run_id');
        const upload = workflow.jobs['e2e-chromium-coverage'].with['artifact-prefix'];
        expect(download.with.pattern.startsWith(`${upload}-coverage-raw-shard-`)).toBe(true);
    });

    test('has as many matrix entries as the shard count that the run line divides by', () => {
        const browsers = workflow.jobs['e2e-browsers'];
        expect(browsers.strategy.matrix.shard).toHaveLength(Number(browsers.env.BROWSER_SHARDS));
        expect(browsers.steps.find(step => step.name === 'Run browser e2e shard').run).toContain('$BROWSER_SHARDS');

        const foundation = workflow.jobs['e2e-foundation'];
        expect(foundation.strategy.matrix.shard).toHaveLength(Number(foundation.env.FOUNDATION_SHARDS));
        expect(foundation.steps.find(step => step.name === 'Run foundation e2e shard').run).toContain('$FOUNDATION_SHARDS');
    });

    test('runs the frame-timing project of each browser alone on one worker, in shard 1 only', () => {
        const steps = workflow.jobs['e2e-browsers'].steps;
        const sharded = steps.find(step => step.name === 'Run browser e2e shard');
        const timing = steps.find(step => step.name === 'Run frame-timing specs');

        // The main project must leave the timing specs to the timing project, and select itself by name.
        expect(sharded.run).toContain('--project "$BROWSER"');
        expect(sharded.run).toContain('--shard=');
        // The npm script of a browser chains both projects, so extra arguments would reach its last command only.
        for (const step of [sharded, timing]) {
            expect(step.run).not.toContain('npm run');
            expect(step.run).toContain('playwright test --config "playwright.$BROWSER.config.js"');
            expect(step['working-directory']).toBe('tests');
        }
        expect(timing.run).toContain('--project "$BROWSER-timing"');
        expect(timing.run).toContain('--workers=1');
        expect(timing.run).not.toContain('--shard');
        // Both browsers get the step, and exactly one shard runs it, so the specs run once per browser.
        expect(timing.if).toContain('matrix.shard == 1');
        expect(timing.if).not.toContain('matrix.browser');
        // The run clears the result folder of the earlier one, so it needs its own.
        expect(timing.run).toContain('--output');
        expect(timing.env.PLAYWRIGHT_HTML_REPORT).toBeDefined();
        expect(timing.env.PLAYWRIGHT_JSON_OUTPUT_FILE).not.toBe(sharded.env.PLAYWRIGHT_JSON_OUTPUT_FILE);
    });

    test('keeps each shard job below the job limit for the step that runs it', () => {
        // The step limit sits below the job limit so Playwright can still write its reports.
        const browsers = workflow.jobs['e2e-browsers'];
        const run = browsers.steps.find(step => step.name === 'Run browser e2e shard').run;
        const stepLimit = Number(run.match(/timeout [^\n]*? (\d+)m /)[1]);
        expect(stepLimit).toBeLessThan(browsers['timeout-minutes']);
        expect(run).toContain('--signal=SIGINT');
    });

    test('keeps the browser shard job limit above the sum of its step limits with time for setup and uploads', () => {
        const browsers = workflow.jobs['e2e-browsers'];
        const limits = browsers.steps
            .filter(step => /^timeout /.test(step.run ?? ''))
            .map(step => {
                const match = step.run.match(/--kill-after=(\d+)m (\d+)m /);
                return Number(match[1]) + Number(match[2]);
            });
        expect(limits).toHaveLength(2);
        expect(limits.reduce((sum, limit) => sum + limit, 0)).toBeLessThanOrEqual(browsers['timeout-minutes'] - 10);
    });

    test('stops the foundation shard run below its job limit so the reports are written', () => {
        const foundation = workflow.jobs['e2e-foundation'];
        const run = foundation.steps.find(step => step.name === 'Run foundation e2e shard').run;
        const [, killAfter, limit] = run.match(/--kill-after=(\d+)m (\d+)m /);
        expect(run).toContain('--signal=SIGINT');
        expect(Number(killAfter) + Number(limit)).toBeLessThanOrEqual(foundation['timeout-minutes'] - 10);
    });

    test('keeps a cancelled run from recording a status or touching the failure issue', () => {
        const condition = workflow.jobs.report.if;
        expect(condition).toContain('!cancelled()');
        expect(condition).toContain('needs.gate.outputs.run');
        expect(condition).not.toContain('always()');
    });

    test('reads the most recent execution of every job, so legs that passed before a re-run stay counted', () => {
        const run = workflow.jobs.report.steps.find(step => step.run?.includes('statuses/')).run;
        expect(run).toMatch(/actions\/runs\/\$RUN_ID\/jobs\?filter=latest/);
        expect(run).toContain('--paginate');
        expect(run).not.toContain('/attempts/');
    });

    test('counts flaky lists of the result legs only, never those of the on-request coverage run', () => {
        const pattern = workflow.jobs.report.steps.find(step => step.uses?.startsWith('actions/download-artifact@')).with.pattern;
        const matcher = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

        const expand = (template, prefix) => template
            .replace(/\$\{\{\s*inputs\.artifact-prefix\s*\}\}/g, prefix)
            .replace(/\$\{\{\s*matrix\.browser\s*\}\}/g, 'webkit')
            .replace(/\$\{\{\s*matrix\.leg\s*\}\}/g, 'node-server')
            .replace(/\$\{\{[^}]*\}\}/g, '1');
        const flakyUploads = (wf, prefix) => Object.values(wf.jobs)
            .flatMap(job => job.steps ?? [])
            .filter(step => step.uses?.startsWith('actions/upload-artifact@') && step.with.name.includes('-flaky-'))
            .map(step => expand(step.with.name, prefix));

        const counted = [
            ...flakyUploads(workflow, ''),
            ...flakyUploads(shardsWorkflow, workflow.jobs['e2e-chromium'].with['artifact-prefix']),
        ];
        expect(counted.length).toBeGreaterThanOrEqual(4);
        expect(counted.filter(name => !matcher.test(name))).toEqual([]);

        const coveragePrefix = workflow.jobs['e2e-chromium-coverage'].with['artifact-prefix'];
        const notCounted = flakyUploads(shardsWorkflow, coveragePrefix);
        expect(notCounted.length).toBeGreaterThan(0);
        expect(notCounted.filter(name => matcher.test(name))).toEqual([]);
    });
});

describe('reusable Chromium shard workflow', () => {
    const job = shardsWorkflow.jobs.shard;
    const runStep = job.steps.find(step => step.name === 'Run Chromium e2e shard');

    test('uses managed servers on the runner instead of a server that runs already', () => {
        expect(shardsSource).not.toContain('SILLYBUNNY_TEST_BASE_URL');
        expect(runStep.env.SILLYBUNNY_TEST_SERVERS).not.toBe('0');
        expect(runStep.env.SILLYBUNNY_TEST_ISOLATE_ACCOUNTS).toBe('1');
    });

    test('collects coverage only when the caller asks for it', () => {
        expect(runStep.env.SB_DEV).toContain('inputs.coverage');
        expect(runStep.env.SILLYBUNNY_E2E_COVERAGE_DIR).toContain('inputs.coverage');
        expect(job.steps.find(step => step.name === 'Upload raw e2e client coverage shard').if).toContain('inputs.coverage');
        expect(shardsWorkflow.on.workflow_call.inputs.coverage.default).toBe(false);
    });

    test('checks out the ref that the caller passes and keeps credentials out of the checkout', () => {
        const checkout = findCheckoutStep(job);
        expect(checkout.with.ref).toBe('${{ inputs.ref }}');
        expect(checkout.with['persist-credentials']).toBe(false);
    });

    test('stops the test step at least ten minutes before the job limit and refuses a limit that disables that stop', () => {
        const reduction = Number(runStep.run.match(/STEP_LIMIT_MINUTES - (\d+)\)\)m/)[1]);
        expect(reduction).toBeGreaterThanOrEqual(10);
        expect(runStep.run).toContain('--signal=SIGINT');

        // A 0m timeout disables the limit, so the plan job must reject any job limit that makes the cap zero or less.
        const planRun = shardsWorkflow.jobs.plan.steps.find(step => step.id === 'plan').run;
        const floor = Number(planRun.match(/\$TIMEOUT_MINUTES" -le (\d+)/)[1]);
        expect(floor).toBeGreaterThanOrEqual(reduction);
        for (const call of ['e2e-chromium', 'e2e-chromium-coverage']) {
            expect(workflow.jobs[call].with['timeout-minutes']).toBeGreaterThan(floor);
        }
        expect(shardsWorkflow.jobs.plan.steps.find(step => step.id === 'plan').env.TIMEOUT_MINUTES).toBe('${{ inputs.timeout-minutes }}');
    });

    test('keeps the flaky report and the diagnostics running after a failed or cancelled test step', () => {
        expect(job.steps.find(step => step.name === 'Report flaky and failed tests').if).toBe('always()');
        expect(job.steps.find(step => step.name === 'Upload failure diagnostics').if).toBe('failure() || cancelled()');
    });
});
