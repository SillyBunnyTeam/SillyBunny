import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');
const source = readWorkflow('nightly.yml');
const workflow = parse(source);
const shardsSource = readWorkflow('e2e-chromium-shards.yml');
const shardsWorkflow = parse(shardsSource);

const SELF_MODE = 'needs.gate.outputs.mode == \'self\'';
const STAGING_MODE = 'needs.gate.outputs.mode != \'self\'';
// These jobs report on request or on a schedule of their own, so the nightly result does not wait for them.
const OUTSIDE_RESULT = new Set(['gate', 'report', 'staleness', 'e2e-chromium-coverage', 'e2e-coverage-report']);

// The gate resolves the SHA, the report reads job results, and the staleness reminder reads staging on purpose.
const SKIPS_CHECKOUT = new Set(['gate', 'report', 'staleness']);

const isCheckout = step => step.uses?.startsWith('actions/checkout@');

/**
 * Runs the gate script in bash with a stub `gh` and returns the lines it wrote to a GITHUB_OUTPUT file.
 * The stub answers the two API calls that the gate may make.
 */
function runGate(env) {
    const gate = workflow.jobs.gate.steps[0];
    const stub = `gh() {
        case "$*" in
            *git/ref/heads/staging*) echo "$STUB_STAGING_SHA" ;;
            *commits/*/status*) echo "$STUB_STATE" ;;
            *) echo "unexpected gh call: $*" >&2; return 1 ;;
        esac
    }
    export -f gh
    bash -c "$GATE_SCRIPT"`;
    const directory = mkdtempSync(path.join(os.tmpdir(), 'nightly-gate-'));
    const outputFile = path.join(directory, 'output');
    const baseEnv = {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: outputFile,
        GATE_SCRIPT: gate.run,
        REPOSITORY: 'SillyBunnyTeam/SillyBunny',
        EVENT_NAME: 'schedule',
        DISPATCH_REF: 'refs/heads/release',
        DEFAULT_BRANCH: 'release',
        SELF_SHA: 'b'.repeat(40),
        TEST_DISPATCH_BRANCH: 'false',
        FORCE: 'false',
        NIGHTLY_STATUS_CONTEXT: 'nightly',
        STUB_STAGING_SHA: 'a'.repeat(40),
        STUB_STATE: '',
        ...env,
    };
    try {
        execFileSync('bash', ['-c', stub], { env: baseEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const written = readFileSync(outputFile, 'utf8');
        return { ok: true, outputs: Object.fromEntries(written.split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2))), stderr: '' };
    } catch (error) {
        return { ok: false, outputs: {}, stderr: String(error.stderr) };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

/** Every checkout step of every job of a workflow, with the job it belongs to. */
function allCheckouts(wf) {
    return Object.entries(wf.jobs).flatMap(([name, job]) => (job.steps ?? []).filter(isCheckout).map(step => ({ name, step })));
}

/** The name that the jobs API gives to each leg of a matrix job, from the job's own `name` template. */
function legNames(job, templateValues) {
    const keys = Object.keys(templateValues);
    const combinations = keys.reduce((rows, key) => rows.flatMap(row => templateValues[key].map(value => ({ ...row, [key]: value }))), [{}]);
    return combinations.map(values => job.name.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key) => String(values[key])));
}

/**
 * Runs the report script in bash with a stub `gh` that answers the jobs API with the given tab-separated lines, and
 * returns the state that the script wrote to its summary. `PUBLISH=false` ends the script before it writes a status.
 */
function runReport({ jobs, flaky = [] }) {
    const step = workflow.jobs.report.steps.find(candidate => candidate.run?.includes('statuses/'));
    const directory = mkdtempSync(path.join(os.tmpdir(), 'nightly-report-'));
    const summary = path.join(directory, 'summary.md');
    try {
        if (flaky.length > 0) {
            mkdirSync(path.join(directory, 'flaky', 'one'), { recursive: true });
            writeFileSync(path.join(directory, 'flaky', 'one', 'flaky-tests.txt'), `${flaky.join('\n')}\n`);
        }
        writeFileSync(path.join(directory, 'api-jobs.tsv'), jobs.map(([name, conclusion]) => `${name}\t${conclusion}`).join('\n'));
        writeFileSync(path.join(directory, 'run.sh'), step.run);
        const stub = `gh() {
            case "$*" in
                *actions/runs/*/jobs*) cat "$RUNNER_TEMP/api-jobs.tsv" ;;
                *) echo "unexpected gh call: $*" >&2; return 1 ;;
            esac
        }
        export -f gh
        bash "$RUNNER_TEMP/run.sh"`;
        execFileSync('bash', ['-c', stub], {
            env: {
                PATH: process.env.PATH,
                // A bash glob reads a backslash as an escape, so the step's glob under RUNNER_TEMP needs forward slashes on Windows.
                RUNNER_TEMP: directory.split(path.sep).join('/'),
                GITHUB_STEP_SUMMARY: summary,
                GH_REPO: 'SillyBunnyTeam/SillyBunny',
                SHA: 'a'.repeat(40),
                REF: 'staging',
                PUBLISH: 'false',
                RUN_ID: '1',
                RUN_URL: 'https://example.invalid/run/1',
                NIGHTLY_STATUS_CONTEXT: 'nightly',
                FAILURE_LABEL: 'nightly-failure',
            },
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const text = readFileSync(summary, 'utf8');
        return { state: /: \*\*(\w+)\*\*\./.exec(text)?.[1], text };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

/** A job list in which every leg that the nightly waits for passed. */
function allPassingJobs() {
    const matrixLegs = (job, values) => legNames(job, values).map(name => [name, 'success']);
    const browsers = workflow.jobs['e2e-browsers'];
    return [
        ['🌙 Lint, unit tests, budgets and runtime parity', 'success'],
        ...matrixLegs(workflow.jobs['e2e-smoke'], { leg: ['node-server', 'single-user'] }),
        ...Array.from({ length: workflow.jobs['e2e-chromium'].with.shards }, (_, index) => [`🌙 Chromium E2E / nightly-chromium shard ${index + 1}/12`, 'success']),
        ...matrixLegs(browsers, { browser: browsers.strategy.matrix.browser, shard: browsers.strategy.matrix.shard }),
        ...matrixLegs(workflow.jobs['e2e-foundation'], { shard: workflow.jobs['e2e-foundation'].strategy.matrix.shard }),
        ['android / Result', 'success'],
        ['🌙 Android unit tests / Android unit tests', 'success'],
    ];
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

    test('runs on a schedule and takes its test commit from the gate in every job', () => {
        expect(workflow.on.schedule).toHaveLength(1);

        const testing = Object.entries(workflow.jobs).filter(([name]) => !SKIPS_CHECKOUT.has(name));
        const direct = testing.filter(([, job]) => job.steps);
        const called = testing.filter(([, job]) => job.uses);
        expect(direct.length + called.length).toBe(testing.length);
        expect(called.map(([name]) => name).sort()).toEqual(['android', 'android-unit', 'e2e-chromium', 'e2e-chromium-coverage']);

        for (const [name, job] of direct) {
            const checkouts = job.steps.map((step, index) => ({ step, index })).filter(({ step }) => isCheckout(step));
            expect(checkouts).toHaveLength(2);
            const [self, staging] = checkouts.map(({ step }) => step);

            // The workflow's own commit: no ref, so a dispatch from a branch runs in that branch's cache scope.
            expect({ name, if: self.if }).toEqual({ name, if: SELF_MODE });
            // checks runs the unit suite, whose upstream-marker test needs the synced SillyTavern commit in the clone.
            expect({ name, with: self.with }).toEqual({ name, with: name === 'checks' ? { 'fetch-depth': 0, 'persist-credentials': false } : { 'persist-credentials': false } });

            expect({ name, if: staging.if }).toEqual({ name, if: STAGING_MODE });
            expect(staging.with).toEqual({ ref: 'refs/heads/staging', 'fetch-depth': 0, 'persist-credentials': false });

            const pin = job.steps[checkouts[1].index + 1];
            expect({ name, pin: pin.name }).toEqual({ name, pin: 'Pin checkout to resolved staging commit' });
            expect(pin.if).toBe(STAGING_MODE);
            expect(pin.env.TARGET_COMMIT).toBe('${{ needs.gate.outputs.sha }}');
            expect(pin.run).toContain('grep -Eq \'^[0-9a-f]{40}$\' <<< "$TARGET_COMMIT"');
            expect(pin.run.indexOf('git merge-base --is-ancestor "$TARGET_COMMIT" HEAD')).toBeGreaterThan(-1);
            expect(pin.run.indexOf('git checkout --quiet --detach "$TARGET_COMMIT"')).toBeGreaterThan(pin.run.indexOf('--is-ancestor'));

            // Nothing may run before the pin, or it would run on the tip of staging instead of the tested commit.
            const beforePin = job.steps.slice(0, checkouts[1].index);
            expect(beforePin.filter(step => step.run)).toEqual([]);
        }

        for (const [, job] of called) {
            expect(job.with['staging-sha']).toBe('${{ needs.gate.outputs.mode == \'staging\' && needs.gate.outputs.sha || \'\' }}');
            expect(job.with).not.toHaveProperty('ref');
        }
    });

    test('never lets an expression choose the ref of a checkout, in the nightly or the shard workflow', () => {
        const checkouts = [...allCheckouts(workflow), ...allCheckouts(shardsWorkflow)];
        expect(checkouts.length).toBeGreaterThanOrEqual(10);
        for (const { name, step } of checkouts) {
            expect({ name, ref: String(step.with?.ref ?? '') }).toEqual({ name, ref: expect.not.stringContaining('${{') });
            expect(step.with['persist-credentials']).toBe(false);
        }
        expect(source).not.toMatch(/^\s*ref:\s*\$\{\{/m);
        expect(shardsSource).not.toMatch(/^\s*ref:\s*\$\{\{/m);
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

    test('writes a status and the failure issue only when the gate says to publish', () => {
        const reportRun = workflow.jobs.report.steps.find(step => step.run?.includes('statuses/')).run;
        const publishGuard = reportRun.indexOf('"$PUBLISH" != "true"');
        expect(publishGuard).toBeGreaterThan(-1);
        expect(reportRun.indexOf('statuses/')).toBeGreaterThan(publishGuard);
        expect(reportRun.indexOf('gh issue')).toBeGreaterThan(publishGuard);
        expect(workflow.jobs.report.steps.find(step => step.run?.includes('statuses/')).env.PUBLISH).toBe('${{ needs.gate.outputs.publish }}');
        expect(workflow.jobs.report.permissions).not.toHaveProperty('contents', 'write');
    });

    test('offers a dispatch of the dispatched branch instead of a free-form ref', () => {
        const inputs = workflow.on.workflow_dispatch.inputs;
        expect(inputs).not.toHaveProperty('ref');
        expect(inputs['test-dispatch-branch'].type).toBe('boolean');
        expect(inputs['test-dispatch-branch'].default).toBe(false);
        expect(inputs['test-dispatch-branch'].description).toMatch(/no commit status/i);
        expect(source).not.toMatch(/inputs\.ref\b/);
    });

    describe('gate', () => {
        const staging = 'a'.repeat(40);
        const self = 'b'.repeat(40);

        test('resolves the tip of staging on a schedule and publishes', () => {
            const result = runGate({ EVENT_NAME: 'schedule' });
            expect(result.ok).toBe(true);
            expect(result.outputs).toMatchObject({ mode: 'staging', sha: staging, publish: 'true', run: 'true' });
        });

        test('ignores the flag outside a dispatch', () => {
            const result = runGate({ EVENT_NAME: 'schedule', TEST_DISPATCH_BRANCH: 'true', DISPATCH_REF: 'refs/heads/feature' });
            expect(result.outputs).toMatchObject({ mode: 'staging', sha: staging, publish: 'true' });
        });

        test('resolves staging on a dispatch without the flag, and skips a passed SHA unless forced', () => {
            const dispatch = { EVENT_NAME: 'workflow_dispatch', DISPATCH_REF: 'refs/heads/feature', STUB_STATE: 'success' };
            expect(runGate(dispatch).outputs).toMatchObject({ mode: 'staging', sha: staging, publish: 'true', run: 'false' });
            expect(runGate({ ...dispatch, FORCE: 'true' }).outputs).toMatchObject({ mode: 'staging', publish: 'true', run: 'true' });
            expect(runGate({ ...dispatch, STUB_STATE: 'failure' }).outputs).toMatchObject({ run: 'true' });
        });

        test('tests the dispatched commit without a status or issue when the flag is set on another branch', () => {
            const result = runGate({ EVENT_NAME: 'workflow_dispatch', TEST_DISPATCH_BRANCH: 'true', DISPATCH_REF: 'refs/heads/feature', STUB_STATE: 'success' });
            expect(result.ok).toBe(true);
            expect(result.outputs).toMatchObject({ mode: 'self', sha: self, publish: 'false', run: 'true' });
        });

        test('refuses the flag on the default branch', () => {
            const result = runGate({ EVENT_NAME: 'workflow_dispatch', TEST_DISPATCH_BRANCH: 'true', DISPATCH_REF: 'refs/heads/release' });
            expect(result.ok).toBe(false);
            expect(result.stderr).toContain('release');
        });

        test('refuses a SHA that is not 40 hex characters', () => {
            expect(runGate({ STUB_STAGING_SHA: 'main' }).ok).toBe(false);
            expect(runGate({ EVENT_NAME: 'workflow_dispatch', TEST_DISPATCH_BRANCH: 'true', DISPATCH_REF: 'refs/heads/feature', SELF_SHA: 'xyz' }).ok).toBe(false);
        });

        test('declares the mode output and publishes only in staging mode', () => {
            expect(workflow.jobs.gate.outputs.mode).toBe('${{ steps.resolve.outputs.mode }}');
            const run = workflow.jobs.gate.steps[0].run;
            const selfBlock = run.slice(run.indexOf('mode=self'), run.indexOf('mode=staging'));
            expect(selfBlock).toContain('publish=false');
            expect(selfBlock).not.toContain('publish=true');
        });
    });

    test('keeps one failure issue and one staleness reminder', () => {
        expect(workflow.env.FAILURE_LABEL).toBe('nightly-failure');
        expect(workflow.env.REMINDER_LABEL).toBe('release-reminder');
        const reportRun = workflow.jobs.report.steps.find(step => step.run?.includes('statuses/')).run;
        expect(reportRun).toContain('gh issue list --label "$FAILURE_LABEL" --state open --limit 1');
        const stalenessRun = workflow.jobs.staleness.steps.find(step => step.run?.includes('releases/latest')).run;
        expect(stalenessRun).toContain('gh issue list --label "$REMINDER_LABEL" --state open --limit 1');
    });

    test('reports the Android smoke with the other blocking legs', () => {
        const report = workflow.jobs.report;
        expect(report.needs).toContain('android');
        const reportRun = report.steps.find(step => step.run?.includes('statuses/')).run;
        expect(reportRun).toContain('check_group android \'android / Result\'');
    });

    test('keeps launcher flags off the unit-test step in checks', () => {
        // tests/unit/server/server-supervisor.test.js asserts these are unset, so job-level env would fail every nightly.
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

    test('lets only the coverage report fail without failing the nightly', () => {
        const nonBlocking = Object.entries(workflow.jobs)
            .filter(([, job]) => job['continue-on-error'] !== undefined)
            .map(([name, job]) => [name, job['continue-on-error']]);
        expect(nonBlocking).toEqual([['e2e-coverage-report', true]]);
    });

    describe('report', () => {
        test('passes when every leg of every group passed', () => {
            expect(runReport({ jobs: allPassingJobs() }).state).toBe('success');
        });

        test('reads the Firefox shards as blocking, like the WebKit shards', () => {
            const jobs = allPassingJobs();
            const index = jobs.findIndex(([name]) => name.includes('E2E firefox shard 7'));
            jobs[index][1] = 'failure';
            const result = runReport({ jobs });
            expect(result.state).toBe('failure');
            expect(result.text).toContain('firefox: 🌙 E2E firefox shard 7 (failure)');
            expect(result.text).not.toContain('does not affect the result');
        });

        test('fails for a failed shard of every other group, and for a group with no job', () => {
            for (const marker of ['E2E webkit shard 11', 'nightly-chromium shard 12/12', 'Foundation E2E', 'E2E smoke single-user', 'Android unit tests /', 'android / Result', 'Lint, unit tests']) {
                const jobs = allPassingJobs();
                jobs[jobs.findIndex(([name]) => name.includes(marker))][1] = 'failure';
                expect({ marker, state: runReport({ jobs }).state }).toEqual({ marker, state: 'failure' });
            }
            for (const group of ['E2E firefox ', 'Android unit tests']) {
                const jobs = allPassingJobs().filter(([name]) => !name.includes(group));
                const result = runReport({ jobs });
                expect({ group, state: result.state }).toEqual({ group, state: 'failure' });
                expect(result.text).toContain('no job ran');
            }
        });

        test('lists the flaky tests under the failure that they caused', () => {
            const jobs = allPassingJobs();
            jobs[jobs.findIndex(([name]) => name.includes('E2E webkit shard 3'))][1] = 'failure';
            const result = runReport({ jobs, flaky: ['x.e2e.js:1:1 › a flaky test [webkit]'] });
            expect(result.state).toBe('failure');
            expect(result.text).toContain('Flaky tests (passed only on retry, so their shards failed):');
            expect(result.text).toContain('a flaky test');
        });
    });

    test('fails a shard that holds a flaky test, in every leg that runs Playwright for the result', () => {
        for (const name of ['e2e-smoke', 'e2e-browsers', 'e2e-foundation']) {
            expect({ name, flaky: workflow.jobs[name].env.SILLYBUNNY_FAIL_ON_FLAKY_TESTS }).toEqual({ name, flaky: '1' });
        }
        expect(workflow.jobs['e2e-chromium'].with['fail-on-flaky']).toBe(true);
        // The coverage run only reports reach and never decides the result.
        expect(workflow.jobs['e2e-chromium-coverage'].with['fail-on-flaky']).toBeUndefined();
    });

    test('counts the Android unit tests as a blocking job of the result', () => {
        expect(workflow.jobs['android-unit'].uses).toBe('./.github/workflows/android-unit.yml');
        expect(workflow.jobs['android-unit'].if).toBe('needs.gate.outputs.run == \'true\'');
        expect(workflow.jobs.report.needs).toContain('android-unit');
        expect(workflow.jobs['android-unit'].permissions).toEqual({ contents: 'read' });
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

    test('fails a shard on a flaky test only when the caller asks for it', () => {
        expect(shardsWorkflow.on.workflow_call.inputs['fail-on-flaky']).toMatchObject({ type: 'boolean', default: false });
        expect(runStep.env.SILLYBUNNY_FAIL_ON_FLAKY_TESTS).toBe('${{ inputs.fail-on-flaky && \'1\' || \'\' }}');
    });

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

    test('tests the caller commit, or a pinned staging SHA when the caller passes one', () => {
        const inputs = shardsWorkflow.on.workflow_call.inputs;
        expect(inputs).not.toHaveProperty('ref');
        expect(inputs['staging-sha']).toMatchObject({ type: 'string', default: '' });

        const checkouts = job.steps.map((step, index) => ({ step, index })).filter(({ step }) => isCheckout(step));
        expect(checkouts).toHaveLength(2);
        const [caller, staging] = checkouts.map(({ step }) => step);

        expect(caller.if).toBe('inputs.staging-sha == \'\'');
        expect(caller.with).toEqual({ 'persist-credentials': false });
        expect(staging.if).toBe('inputs.staging-sha != \'\'');
        expect(staging.with).toEqual({ ref: 'refs/heads/staging', 'fetch-depth': 0, 'persist-credentials': false });

        const pin = job.steps[checkouts[1].index + 1];
        expect(pin.if).toBe('inputs.staging-sha != \'\'');
        expect(pin.env.TARGET_COMMIT).toBe('${{ inputs.staging-sha }}');
        expect(pin.run).toContain('grep -Eq \'^[0-9a-f]{40}$\' <<< "$TARGET_COMMIT"');
        expect(pin.run).toContain('git merge-base --is-ancestor "$TARGET_COMMIT" HEAD');
        expect(pin.run.indexOf('git checkout --quiet --detach "$TARGET_COMMIT"')).toBeGreaterThan(pin.run.indexOf('--is-ancestor'));
        expect(job.steps.slice(0, checkouts[1].index).filter(step => step.run)).toEqual([]);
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

    test('installs every engine that a default-config spec launches itself', () => {
        const install = job.steps.find(step => step.name === 'Install browsers').run.trim().split(/\s+/);
        expect(install.slice(0, 5)).toEqual(['npx', '--no-install', 'playwright', 'install', '--with-deps']);
        expect(install.slice(5).sort()).toEqual(['chromium', 'firefox', 'webkit']);
    });
});
