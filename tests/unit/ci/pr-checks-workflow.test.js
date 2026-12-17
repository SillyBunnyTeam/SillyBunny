import { describe, expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';

import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';

const workflow = parse(fs.readFileSync(new URL('../../../.github/workflows/pr-checks.yml', import.meta.url), 'utf8'));
const shardsWorkflow = parse(fs.readFileSync(new URL('../../../.github/workflows/e2e-chromium-shards.yml', import.meta.url), 'utf8'));
const runCommands = job => workflow.jobs[job].steps.map(step => step.run ?? '').join('\n');

/** What the pull request API answers for a ready pull request into staging: the draft state and the base, separated by a tab. */
const READY_INTO_STAGING = 'false\tstaging';

/**
 * Runs the scope script of the Chromium E2E jobs in bash, in a throwaway repository with one base commit and one head
 * commit that changes the given files. The stub `gh` answers the pull request API, and the stub `git fetch` accepts the
 * base that the repository already has.
 */
function runScope({ changed, api = READY_INTO_STAGING, flakySwitch = 'false' }) {
    const step = workflow.jobs['e2e-scope'].steps.find(candidate => candidate.id === 'scope');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-scope-'));
    const git = (...args) => execFileSync('git', args, { cwd: directory, env: isolatedGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
        git('init', '-q');
        fs.writeFileSync(path.join(directory, 'README.md'), 'base\n');
        git('add', '-A');
        git('commit', '-q', '-m', 'base');
        const base = git('rev-parse', 'HEAD');
        for (const file of changed) {
            fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
            fs.writeFileSync(path.join(directory, file), 'changed\n');
        }
        git('add', '-A');
        git('commit', '-q', '--allow-empty', '-m', 'head');
        const outputFile = path.join(directory, '..', `${path.basename(directory)}.out`);
        const script = `gh() {
            if [ "$STUB_API" = fail ]; then return 1; fi
            printf '%s\\n' "$STUB_API"
        }
        git() { if [ "$1" = fetch ]; then return 0; fi; command git "$@"; }
        bash_script() { ${step.run}
        }
        bash_script`;
        execFileSync('bash', ['-c', script], {
            cwd: directory,
            env: isolatedGitEnv({
                GITHUB_OUTPUT: outputFile,
                STUB_API: api,
                GH_TOKEN: 'x',
                REPO: 'SillyBunnyTeam/SillyBunny',
                PR_NUMBER: '1',
                BASE_REPOSITORY: 'SillyBunnyTeam/SillyBunny',
                BASE_SHA: base,
                PR_FAIL_ON_FLAKY_TESTS: flakySwitch,
            }),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const written = fs.readFileSync(outputFile, 'utf8');
        fs.rmSync(outputFile, { force: true });
        return Object.fromEntries(written.split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)));
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

/** Runs the gate script of the Chromium E2E check in bash and returns its exit status. */
function runGate(env) {
    const step = workflow.jobs['run-chromium-e2e'].steps[0];
    try {
        execFileSync('bash', ['-c', step.run], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return 0;
    } catch (error) {
        return error.status;
    }
}

/** The arms of the `case "$file"` of a job's scope script, without the blank spacing. */
function caseArms(run) {
    const body = /case "\$file" in([\s\S]*?)esac/.exec(run)[1];
    return body.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}

describe('pull request checks workflow', () => {
    test('lints the tests package inside the required ESLint job', () => {
        expect(workflow.jobs['run-eslint'].name).toBe('✅ Check ESLint on PR');
        const installStep = workflow.jobs['run-eslint'].steps.find(step => step.name === 'Install test dependencies');
        expect(installStep.env).toEqual({ NPM_CONFIG_USERCONFIG: '${{ github.workspace }}/.npmrc' });
        const commands = runCommands('run-eslint');
        expect(commands).toContain('npm ci --ignore-scripts --prefix tests');
        expect(commands).toContain('npm run lint --prefix tests');
    });

    test('runs the server typecheck ratchet under Node 24', () => {
        const job = workflow.jobs['server-typecheck'];
        expect(job.name).toBe('✅ Check Server Types');
        expect(job.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version']).toBe(24);
        const commands = runCommands('server-typecheck');
        expect(commands).toContain('npm ci --ignore-scripts');
        expect(commands).toContain('npm run check:server-types');
    });

    test('checks agent template versions against the merge ref inside the required unit test job', () => {
        expect(workflow.jobs['run-tests'].name).toBe('✅ Run Unit Tests on PR');
        const installStep = workflow.jobs['run-tests'].steps.find(step => step.name === 'Install test dependencies');
        expect(installStep.env).toEqual({ NPM_CONFIG_USERCONFIG: '${{ github.workspace }}/.npmrc' });
        const steps = workflow.jobs['run-tests'].steps;
        const fetchStep = steps.find(candidate => candidate.name === 'Fetch the pull request merge ref');
        expect(fetchStep.run).toContain('"+refs/pull/$PR_NUMBER/merge:refs/remotes/pr/merge"');
        expect(fetchStep.env.BASE_REPOSITORY).toBe('${{ github.repository }}');
        const step = steps.find(candidate => candidate.name === 'Check agent template versions');
        expect(step.run).toContain('node scripts/bump-agent-template-versions.js --check --base \'refs/remotes/pr/merge^1\' --head refs/remotes/pr/merge');
        expect(steps.indexOf(fetchStep)).toBeLessThan(steps.indexOf(step));
    });

    test('reports the template check, the coverage guard and the unit tests independently of each other', () => {
        const steps = workflow.jobs['run-tests'].steps;
        const byName = name => steps.find(candidate => candidate.name === name);
        const templateStep = byName('Check agent template versions');
        const guardStep = byName('Guard unit coverage baseline against lowering');
        const unitStep = steps.find(step => (step.run ?? '').includes('npm run test:unit:coverage'));
        const installStep = byName('Install test dependencies');
        for (const step of [templateStep, guardStep, unitStep]) {
            expect(step.if).toContain('!cancelled()');
        }
        expect(installStep.if).toBeUndefined();
        expect(unitStep.if).toContain(`steps.${installStep.id}.outcome == 'success'`);
        expect(steps.indexOf(installStep)).toBeLessThan(steps.indexOf(unitStep));
    });

    test('runs the coverage ratchet only after the unit run succeeded', () => {
        const steps = workflow.jobs['run-tests'].steps;
        const unitStep = steps.find(step => (step.run ?? '').includes('npm run test:unit:coverage'));
        const ratchetStep = steps.find(step => (step.run ?? '').includes('node scripts/check-unit-coverage.js') && !(step.run ?? '').includes('--base-ref'));
        expect(unitStep.id).toBeTruthy();
        expect(ratchetStep.if).toContain('!cancelled()');
        expect(ratchetStep.if).toContain(`steps.${unitStep.id}.outcome == 'success'`);
        expect(steps.indexOf(unitStep)).toBeLessThan(steps.indexOf(ratchetStep));
    });

    test('guards the unit coverage baseline against lowering unless the drop label is set at run time', () => {
        const job = workflow.jobs['run-tests'];
        const guardStep = job.steps.find(candidate => candidate.name === 'Guard unit coverage baseline against lowering');
        expect(guardStep.if).toContain('!cancelled()');
        expect(guardStep.run).toContain('node scripts/check-unit-coverage.js --base-ref');
        expect(guardStep.run).toContain('coverage-baseline-drop');
        expect(guardStep.run).toContain('add the coverage-baseline-drop label');
        expect(guardStep.run).toContain('Re-run failed jobs');
    });

    test('reads the pull request labels through the API instead of the event payload or a label trigger', () => {
        const job = workflow.jobs['run-tests'];
        const guardStep = job.steps.find(candidate => candidate.name === 'Guard unit coverage baseline against lowering');
        expect(workflow.on.pull_request.types).not.toEqual(expect.arrayContaining(['labeled']));
        expect(workflow.on.pull_request.types).not.toEqual(expect.arrayContaining(['unlabeled']));
        expect(JSON.stringify(job)).not.toContain('pull_request.labels');
        expect(guardStep.run).toMatch(/gh api .*issues\/\$PR_NUMBER\/labels/);
        expect(guardStep.env.GH_TOKEN).toBe('${{ github.token }}');
        expect(guardStep.env.REPO).toBe('${{ github.repository }}');
        expect(guardStep.env.PR_NUMBER).toBe('${{ github.event.pull_request.number }}');
        expect(job.permissions).toEqual({ contents: 'read', issues: 'read' });
    });

    test('pins the unit test runner image and Node version', () => {
        const job = workflow.jobs['run-tests'];
        expect(job['runs-on']).toMatch(/^ubuntu-\d+\.\d+$/);
        const nodeVersion = job.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version'];
        expect(String(nodeVersion)).toMatch(/^24\.\d+\.\d+$/);
    });

    test('runs the full runtime parity suite under both Bun and Node.js and keeps required check names', () => {
        const bunJob = workflow.jobs['run-bun-checks'];
        expect(bunJob.name).toBe('✅ Check Bun Runtime');
        expect(bunJob['timeout-minutes']).toBe(10);
        expect(bunJob.steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@')).with['bun-version']).toBe('1.4.5');

        const bunParityStep = bunJob.steps.find(step => step.name === 'Run Bun runtime parity checks');
        expect(bunParityStep.run).toBe('bun tests/runtime-parity.js --runtime bun --log-file "$RUNNER_TEMP/bun-parity-server.log"');

        const bunUploadStep = bunJob.steps.find(step => step.name === 'Upload Bun server log on failure');
        expect(bunUploadStep.if).toBe('failure() || cancelled()');
        expect(bunUploadStep.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
        expect(bunUploadStep.with.path).toBe('${{ runner.temp }}/bun-parity-server*.log');

        const nodeJob = workflow.jobs['run-node-checks'];
        expect(nodeJob.name).toBe('✅ Check Node Runtime');
        expect(nodeJob['timeout-minutes']).toBe(10);
        expect(nodeJob.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version']).toBe(24);

        const nodeParityStep = nodeJob.steps.find(step => step.name === 'Run Node runtime parity checks');
        expect(nodeParityStep.run).toBe('node tests/runtime-parity.js --runtime node --log-file "$RUNNER_TEMP/node-parity-server.log"');

        const nodeUploadStep = nodeJob.steps.find(step => step.name === 'Upload Node server log on failure');
        expect(nodeUploadStep.if).toBe('failure() || cancelled()');
        expect(nodeUploadStep.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
        expect(nodeUploadStep.with.path).toBe('${{ runner.temp }}/node-parity-server*.log');
    });

    test('runs the character index tests under Bun after the Bun install', () => {
        const commands = workflow.jobs['run-bun-checks'].steps.map(step => step.run ?? '');
        const installIndex = commands.findIndex(command => command.startsWith('bun install'));
        const testIndex = commands.indexOf('bun test ./tests/unit/data/character-index.test.js');
        expect(installIndex).toBeGreaterThanOrEqual(0);
        expect(testIndex).toBeGreaterThan(installIndex);
    });

    test('runs the shared SQLite cache tests under Bun after the Bun install', () => {
        const commands = workflow.jobs['run-bun-checks'].steps.map(step => step.run ?? '');
        const installIndex = commands.findIndex(command => command.startsWith('bun install'));
        const testIndex = commands.indexOf('bun test ./tests/unit/data/sqlite-cache.test.js');
        expect(installIndex).toBeGreaterThanOrEqual(0);
        expect(testIndex).toBeGreaterThan(installIndex);
    });

    test('runs the conversation index tests under Bun after the Bun install', () => {
        const commands = workflow.jobs['run-bun-checks'].steps.map(step => step.run ?? '');
        const installIndex = commands.findIndex(command => command.startsWith('bun install'));
        const testIndex = commands.indexOf('bun test ./tests/unit/conversation/conversation-index.test.js');
        expect(installIndex).toBeGreaterThanOrEqual(0);
        expect(testIndex).toBeGreaterThan(installIndex);
    });

    test('runs the unit suite on Windows with Node 24 and ignore-scripts installs', () => {
        const job = workflow.jobs['run-tests-windows'];
        expect(job.name).toBe('✅ Run Unit Tests on Windows');
        expect(job['runs-on']).toBe('windows-latest');
        expect(job.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version']).toBe(24);
        const installStep = job.steps.find(step => step.name === 'Install test dependencies');
        expect(installStep.env).toEqual({ NPM_CONFIG_USERCONFIG: '${{ github.workspace }}/.npmrc' });
        const commands = runCommands('run-tests-windows');
        expect(commands).toContain('npm ci --ignore-scripts');
        expect(commands).toContain('npm ci --ignore-scripts --prefix tests');
        expect(commands).toContain('npm run test:unit --prefix tests');
        expect(commands).toContain('--testTimeout=');
        expect(job['timeout-minutes']).toBeGreaterThan(20);
    });

    test.each(['run-tests', 'run-tests-windows'])('%s checks out the whole history, which the unit test of the SillyBunny markers diffs against', (name) => {
        const checkout = workflow.jobs[name].steps.find(step => step.uses?.startsWith('actions/checkout@'));

        expect(checkout.with['fetch-depth']).toBe(0);
    });

    test('runs the Chromium E2E smoke suite within the fifteen-minute PR timeout', () => {
        const job = workflow.jobs['run-e2e-smoke'];
        expect(job.name).toBe('✅ Run E2E Smoke on PR');
        expect(job['runs-on']).toBe('ubuntu-24.04');
        expect(job['timeout-minutes']).toBe(15);
        expect(job.env).toEqual({
            CI: 'true',
            PLAYWRIGHT_HTML_OPEN: 'never',
        });
        expect(job.env).not.toHaveProperty('SILLYBUNNY_TEST_BASE_URL');
        expect(job.steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version']).toBe(24);
        expect(job.steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@')).with['bun-version']).toBe('1.4.5');
        const installStep = job.steps.find(step => step.name === 'Install test dependencies');
        expect(installStep.env).toEqual({ NPM_CONFIG_USERCONFIG: '${{ github.workspace }}/.npmrc' });

        const commands = runCommands('run-e2e-smoke');
        expect(commands).toContain('npm ci --ignore-scripts');
        expect(commands).toContain('npm ci --ignore-scripts --prefix tests');
        expect(commands).toContain('npx --no-install playwright install --with-deps chromium');
        expect(commands).toContain('npm run init');

        const smokeStep = job.steps.find(step => step.name === 'Run Chromium E2E smoke suite');
        expect(smokeStep.env).toMatchObject({
            SILLYBUNNY_LAUNCHER: '1',
            SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH: '1',
            SILLYBUNNY_TEST_SERVER_RUNTIME: 'bun',
            SILLYBUNNY_TEST_SERVERS: '1',
            SILLYBUNNY_TEST_ISOLATE_ACCOUNTS: '1',
            SILLYBUNNY_TEST_SERVER_LOG: '${{ runner.temp }}/sillybunny-server.log',
        });
        expect(smokeStep.run).toContain('npm run test:e2e:smoke --prefix tests');
        expect(smokeStep.run).not.toContain('bun server.js');
        expect(smokeStep.run).not.toContain('e2e-servers-prime.js');

        const logStep = job.steps.find(step => step.name === 'Print server log on failure');
        const uploadStep = job.steps.find(step => step.name === 'Upload failure diagnostics');
        expect(logStep.if).toBe('failure() || cancelled()');
        expect(uploadStep.if).toBe('failure() || cancelled()');
    });

    test('reports flaky smoke tests from a JSON report even when the suite fails', () => {
        const job = workflow.jobs['run-e2e-smoke'];
        const smokeStep = job.steps.find(step => step.name === 'Run Chromium E2E smoke suite');
        const reportStep = job.steps.find(step => (step.run ?? '').includes('scripts/report-playwright-flaky.js'));
        expect(smokeStep.run).toMatch(/--reporter=\S*json/);
        expect(smokeStep.env.PLAYWRIGHT_JSON_OUTPUT_FILE).toBe('${{ runner.temp }}/playwright-report.json');
        expect(reportStep.if).toContain('always()');
        expect(reportStep.run).toContain('$RUNNER_TEMP/playwright-report.json');
        expect(job.steps.indexOf(reportStep)).toBeGreaterThan(job.steps.indexOf(smokeStep));
    });

    test('skips only the smoke steps, never the job, for changes that cannot affect the app', () => {
        const job = workflow.jobs['run-e2e-smoke'];
        expect(job.if).toBe('always()');
        const scopeStep = job.steps.find(step => step.id === 'scope');
        expect(scopeStep.env.BASE_SHA).toBe('${{ github.event.pull_request.base.sha }}');
        expect(scopeStep.run).toContain('git diff --name-only');
        expect(scopeStep.uses).toBeUndefined();
        for (const name of ['Setup Node.js', 'Setup Bun', 'Install root dependencies', 'Install Chromium', 'Initialize server state', 'Run Chromium E2E smoke suite']) {
            expect(job.steps.find(step => step.name === name).if).toContain('steps.scope.outputs.run');
        }
    });

    test('keeps every required check behind no path filter or skippable job condition', () => {
        expect(workflow.on.pull_request.paths).toBeUndefined();
        expect(workflow.on.pull_request['paths-ignore']).toBeUndefined();
        const required = {
            'block-default-user-state': '✅ Block tracked default-user state',
            'run-eslint': '✅ Check ESLint on PR',
            'run-tests': '✅ Run Unit Tests on PR',
            'frontend-budgets': '✅ Check Frontend Assets',
            'run-bun-checks': '✅ Check Bun Runtime',
        };
        for (const [id, name] of Object.entries(required)) {
            expect(workflow.jobs[id].name).toBe(name);
            expect(workflow.jobs[id].if).toBe('always()');
        }
    });

    test('moves Art Derive into its own path-filtered workflow with the same check name', () => {
        expect(workflow.jobs['run-art-tests']).toBeUndefined();
        const artWorkflow = parse(fs.readFileSync(new URL('../../../.github/workflows/art-derive.yml', import.meta.url), 'utf8'));
        expect(artWorkflow.jobs['run-art-tests'].name).toBe('✅ Check Art Derive');
        expect(artWorkflow.permissions).toEqual({ contents: 'read' });
        expect(artWorkflow.on.pull_request.paths).toEqual(expect.arrayContaining([
            'scripts/art/**',
            'assets-src/art/**',
            '.github/workflows/art-derive.yml',
        ]));
        expect(artWorkflow.concurrency.group).toContain('github.event.pull_request.number');
    });

    test('checks out without persisted credentials and passes no event data straight into run lines', () => {
        const steps = ['pr-checks.yml', 'art-derive.yml'].flatMap(file => {
            const parsed = parse(fs.readFileSync(new URL(`../../../.github/workflows/${file}`, import.meta.url), 'utf8'));
            return Object.values(parsed.jobs).flatMap(job => job.steps ?? []);
        });
        const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkouts.length).toBeGreaterThan(0);
        expect(checkouts.filter(step => step.with['persist-credentials'] !== false)).toEqual([]);
        expect(steps.filter(step => /\$\{\{\s*github\.event\./.test(step.run ?? ''))).toEqual([]);
    });

    describe('full Chromium suite', () => {
        test('starts again when a draft is marked ready for review, and keeps the opened, pushed and reopened events', () => {
            expect(workflow.on.pull_request.types).toEqual(['opened', 'synchronize', 'reopened', 'ready_for_review']);
        });

        test('calls the shard workflow with the nightly\'s shard count and limits, under its own artifact prefix', () => {
            const job = workflow.jobs['e2e-chromium'];
            expect(job.uses).toBe('./.github/workflows/e2e-chromium-shards.yml');
            expect(job.needs).toBe('e2e-scope');
            expect(job.if).toBe('needs.e2e-scope.outputs.run == \'true\'');
            expect(job.with).toMatchObject({ shards: 12, 'timeout-minutes': 60, 'artifact-prefix': 'pr-chromium' });
            expect(job.with).not.toHaveProperty('staging-sha');
            expect(job.permissions).toEqual({ contents: 'read' });
            // The nightly names its artifacts `nightly-chromium`, which its report counts, and this prefix stays out of that pattern.
            expect(job.with['artifact-prefix']).not.toMatch(/^nightly-/);
        });

        test('passes only inputs that the shard workflow declares', () => {
            const declared = Object.keys(shardsWorkflow.on.workflow_call.inputs);
            expect(Object.keys(workflow.jobs['e2e-chromium'].with).filter(name => !declared.includes(name))).toEqual([]);
        });

        test('reports one check, whatever the shard count, and fails it for anything but success when the suite applies', () => {
            const gate = workflow.jobs['run-chromium-e2e'];
            expect(gate.name).toBe('✅ Run Chromium E2E on PR');
            expect(gate.if).toBe('always()');
            expect(gate.needs).toEqual(['e2e-scope', 'e2e-chromium']);
            const base = { SCOPE_RESULT: 'success', RUN_SUITE: 'true', SHARDS_RESULT: 'success' };
            expect(runGate(base)).toBe(0);
            expect(runGate({ ...base, SHARDS_RESULT: 'failure' })).toBe(1);
            expect(runGate({ ...base, SHARDS_RESULT: 'cancelled' })).toBe(1);
            // A skipped shard job counts as a pass in GitHub's own logic, and here it must not when the suite applies.
            expect(runGate({ ...base, SHARDS_RESULT: 'skipped' })).toBe(1);
            expect(runGate({ ...base, SCOPE_RESULT: 'failure', RUN_SUITE: '' })).toBe(1);
            expect(runGate({ SCOPE_RESULT: 'success', RUN_SUITE: 'false', SHARDS_RESULT: 'skipped' })).toBe(0);
        });

        test('keeps its job names, and the gate and the scope job report on every pull request', () => {
            expect(workflow.jobs['e2e-scope'].name).toBe('✅ Detect changes for Chromium E2E on PR');
            expect(workflow.jobs['e2e-chromium'].name).toBe('✅ Chromium E2E shards on PR');
            expect(workflow.jobs['e2e-scope'].if).toBeUndefined();
        });

        describe('scope', () => {
            test('runs the suite for a ready pull request into staging that changes the app or its end-to-end tests', () => {
                for (const changed of [['src/server-main.js'], ['public/scripts/sillybunny-tabs.js'], ['tests/some.e2e.js'], ['docs/a.md', 'package.json'], ['.github/workflows/pr-checks.yml']]) {
                    expect({ changed, run: runScope({ changed }).run }).toEqual({ changed, run: 'true' });
                }
            });

            test('skips the suite for documentation, Android, issue templates and unit tests alone', () => {
                for (const changed of [['docs/a.md'], ['README.md'], ['android/app/build.gradle.kts'], ['.github/ISSUE_TEMPLATE/bug.yml'], ['tests/unit/some.test.js']]) {
                    expect({ changed, run: runScope({ changed }).run }).toEqual({ changed, run: 'false' });
                }
            });

            test('keeps drafts on the smoke suite, and leaves a pull request into release to release-e2e.yml', () => {
                expect(runScope({ changed: ['src/a.js'], api: 'true\tstaging' }).run).toBe('false');
                expect(runScope({ changed: ['src/a.js'], api: 'false\trelease' }).run).toBe('false');
                expect(runScope({ changed: ['src/a.js'], api: 'true\trelease' }).run).toBe('false');
            });

            test('treats a pull request API that cannot be read as a ready pull request into staging', () => {
                expect(runScope({ changed: ['src/a.js'], api: 'fail' }).run).toBe('true');
                expect(runScope({ changed: ['docs/a.md'], api: 'fail' }).run).toBe('false');
            });

            test('uses the same file rule as the smoke job', () => {
                const smoke = caseArms(workflow.jobs['run-e2e-smoke'].steps.find(step => step.id === 'scope').run);
                const full = caseArms(workflow.jobs['e2e-scope'].steps.find(step => step.id === 'scope').run);
                expect(smoke.length).toBeGreaterThan(1);
                expect(full).toEqual(smoke);
            });

            test('reads the draft state and the base at run time, because a re-run replays the event payload', () => {
                const step = workflow.jobs['e2e-scope'].steps.find(candidate => candidate.id === 'scope');
                expect(step.run).toContain('gh api "repos/$REPO/pulls/$PR_NUMBER"');
                expect(JSON.stringify(workflow.jobs['e2e-scope'])).not.toContain('pull_request.draft');
                expect(workflow.jobs['e2e-scope'].permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
            });
        });

        describe('flaky tests', () => {
            test('are allowed on a pull request by default, with one switch in this file that both Playwright runs follow', () => {
                expect(workflow.env.PR_FAIL_ON_FLAKY_TESTS).toBe('false');
                const smoke = workflow.jobs['run-e2e-smoke'].steps.find(step => step.name === 'Run Chromium E2E smoke suite');
                expect(smoke.env.SILLYBUNNY_FAIL_ON_FLAKY_TESTS).toBe('${{ env.PR_FAIL_ON_FLAKY_TESTS == \'true\' && \'1\' || \'\' }}');
                expect(workflow.jobs['e2e-chromium'].with['fail-on-flaky']).toBe('${{ needs.e2e-scope.outputs.fail-on-flaky == \'true\' }}');
                expect(workflow.jobs['e2e-scope'].outputs['fail-on-flaky']).toBe('${{ steps.scope.outputs.fail-on-flaky }}');
                expect(Object.keys(workflow.env)).toEqual(['PR_FAIL_ON_FLAKY_TESTS']);
            });

            test('reach the shard job as the switch says', () => {
                expect(runScope({ changed: ['src/a.js'], flakySwitch: 'false' })['fail-on-flaky']).toBe('false');
                expect(runScope({ changed: ['src/a.js'], flakySwitch: 'true' })['fail-on-flaky']).toBe('true');
            });
        });
    });

    test('pins every action to a full commit SHA', () => {
        const uses = Object.values(workflow.jobs).flatMap(job => [job.uses, ...(job.steps ?? []).map(step => step.uses)]).filter(reference => reference && !reference.startsWith('./'));
        expect(uses.length).toBeGreaterThan(0);
        for (const reference of uses) {
            expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        }
    });
});
