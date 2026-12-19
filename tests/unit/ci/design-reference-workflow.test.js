import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const workflow = parse(readFileSync(path.join(repoRoot, '.github', 'workflows', 'design-reference.yml'), 'utf8'));
const job = workflow.jobs.check;
const gateStep = job.steps.find(step => step.id === 'gate');
const compareStep = job.steps.find(step => step.name?.startsWith('Compare the recorded reference'));
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describe('design reference workflow', () => {
    test('runs when staging changes its version, or by hand', () => {
        expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
        expect(workflow.on.push).toEqual({ branches: ['staging'], paths: ['package.json'] });
    });

    test('grants issue writes to the job only', () => {
        expect(workflow.permissions).toEqual({ contents: 'read' });
        expect(job.permissions).toEqual({ contents: 'read', issues: 'write' });
    });

    test('compares the reference only when the gate said so', () => {
        const gated = job.steps.filter(step => step.if === 'steps.gate.outputs.run == \'true\'');
        expect(gated).toContain(compareStep);
        expect(job.steps.indexOf(gateStep)).toBeLessThan(job.steps.indexOf(gated[0]));
        expect(compareStep.env.VERSION).toBe('${{ steps.gate.outputs.version }}');
    });

    test('keeps expressions out of its shell scripts', () => {
        for (const step of job.steps.filter(candidate => candidate.run)) {
            expect(step.run).not.toContain('${{');
        }
    });
});

describePosix('design-reference.yml step scripts (POSIX)', () => {
    let temp;
    beforeAll(() => {
        temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'design-reference-workflow-')));
    });
    afterAll(() => {
        rmSync(temp, { recursive: true, force: true });
    });

    let counter = 0;

    /** A project folder with a package.json, stub commands first on PATH, and the files the runner would give the step. */
    function setUp({ version, stubs }) {
        const directory = path.join(temp, `case-${counter++}`);
        const bin = path.join(directory, 'bin');
        mkdirSync(bin, { recursive: true });
        mkdirSync(path.join(directory, 'scripts'), { recursive: true });
        mkdirSync(path.join(directory, 'runner'), { recursive: true });
        writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ version }));
        for (const [name, body] of Object.entries(stubs)) {
            writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`);
            chmodSync(path.join(bin, name), 0o755);
        }
        return directory;
    }

    function runStep(step, directory, env) {
        const result = spawnSync('bash', ['-e', '-c', step.run], {
            cwd: directory,
            encoding: 'utf8',
            env: {
                PATH: `${path.join(directory, 'bin')}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
                HOME: directory,
                RUNNER_TEMP: path.join(directory, 'runner'),
                GITHUB_OUTPUT: path.join(directory, 'output'),
                GITHUB_STEP_SUMMARY: path.join(directory, 'summary'),
                ...env,
            },
        });
        return result;
    }

    function readOutputs(directory) {
        try {
            return Object.fromEntries(readFileSync(path.join(directory, 'output'), 'utf8').split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)));
        } catch {
            return null;
        }
    }

    describe('the gate', () => {
        const OLD = '"version":"1.9.0"';
        // `git show FETCH_HEAD:package.json` answers with the previous package.json.
        const git = (fetchStatus, previous) => `case "$1" in fetch) exit ${fetchStatus} ;; show) echo '{${previous}}' ;; *) exit 99 ;; esac`;

        function gate({ event = 'push', version, before = 'a'.repeat(40), fetchStatus = 0, previous = OLD }) {
            const directory = setUp({ version, stubs: { git: git(fetchStatus, previous) } });
            const result = runStep(gateStep, directory, { EVENT: event, BEFORE: before });
            return { result, outputs: readOutputs(directory) };
        }

        test('always runs for a manual dispatch', () => {
            const { result, outputs } = gate({ event: 'workflow_dispatch', version: '2.0.1' });
            expect(result.status).toBe(0);
            expect(outputs).toEqual({ run: 'true', version: '2.0.1' });
        });

        test('runs when staging moved to a new minor -dev version', () => {
            const { outputs } = gate({ version: '2.1.0-dev' });
            expect(outputs).toEqual({ run: 'true', version: '2.1.0-dev' });
        });

        test('does not run again for the same -dev version', () => {
            const { outputs } = gate({ version: '1.9.0-dev', previous: '"version":"1.9.0-dev"' });
            expect(outputs).toEqual({ run: 'false', version: '1.9.0-dev' });
        });

        test.each([
            ['a patch -dev version', '2.1.1-dev'],
            ['a release candidate', '2.1.0-rc.1'],
            ['a stable release', '2.1.0'],
        ])('does not run for %s', (title, version) => {
            const { result, outputs } = gate({ version });
            expect(result.status).toBe(0);
            expect(outputs).toEqual({ run: 'false', version });
        });

        test.each([
            ['the first push has no earlier commit', { before: '0'.repeat(40) }],
            ['the earlier commit cannot be fetched', { fetchStatus: 1 }],
        ])('runs when %s, because the version cannot have been compared', (title, options) => {
            const { result, outputs } = gate({ version: '2.1.0-dev', ...options });
            expect(result.status).toBe(0);
            expect(outputs).toEqual({ run: 'true', version: '2.1.0-dev' });
        });
    });

    describe('the comparison', () => {
        /** Runs the step with a stub `gh` that records its calls, and a check script that exits with `status`. */
        function compare({ status, issue = '' }) {
            const directory = setUp({
                version: '2.1.0-dev',
                stubs: {
                    gh: [
                        'echo "gh $*" >> "$HOME/calls"',
                        'if [ "$1 $2" = "issue list" ]; then echo "$STUB_ISSUE"; fi',
                    ].join('\n'),
                },
            });
            writeFileSync(path.join(directory, 'scripts', 'check-design-reference.js'), `console.log('reference body'); process.exitCode = ${status};\n`);
            const result = runStep(compareStep, directory, { STUB_ISSUE: String(issue), REFERENCE_LABEL: workflow.env.REFERENCE_LABEL, VERSION: '2.1.0-dev', GH_TOKEN: 'x', GH_REPO: 'a/b' });
            let calls = [];
            try {
                calls = readFileSync(path.join(directory, 'calls'), 'utf8').split('\n').filter(Boolean);
            } catch { /* gh was not called */ }
            const summary = readFileSync(path.join(directory, 'summary'), 'utf8');
            return { result, calls, summary };
        }

        const callsTo = (calls, verb) => calls.filter(call => call.startsWith(`gh issue ${verb} `));

        test('lists the open issue of the label, and shows the comparison in the job summary', () => {
            const { calls, summary } = compare({ status: 0 });
            expect(calls).toContain('gh issue list --label design-reference --state open --limit 1 --json number --jq .[0].number // ""');
            expect(summary).toContain('## Design reference for 2.1.0-dev');
            expect(summary).toContain('reference body');
        });

        test('closes the open issue when the reference is current', () => {
            const { result, calls } = compare({ status: 0, issue: 17 });
            expect(result.status).toBe(0);
            expect(callsTo(calls, 'close')).toEqual(['gh issue close 17 --comment The recorded reference is current as of 2.1.0-dev.']);
            expect(callsTo(calls, 'create')).toEqual([]);
        });

        test('opens nothing when the reference is current and no issue is open', () => {
            const { result, calls } = compare({ status: 0 });
            expect(result.status).toBe(0);
            expect(calls.filter(call => /^gh issue (close|edit|create) /.test(call))).toEqual([]);
        });

        test('updates the open issue when the reference moved', () => {
            const { result, calls } = compare({ status: 1, issue: 17 });
            expect(result.status).toBe(0);
            expect(callsTo(calls, 'edit')).toHaveLength(1);
            expect(callsTo(calls, 'edit')[0]).toMatch(/^gh issue edit 17 --title Design reference has moved: review it for 2\.1\.0-dev --body-file \S+reference\.md$/);
            expect(callsTo(calls, 'create')).toEqual([]);
        });

        test('opens one issue when the reference moved and none is open', () => {
            const { result, calls } = compare({ status: 1 });
            expect(result.status).toBe(0);
            expect(callsTo(calls, 'create')).toHaveLength(1);
            expect(callsTo(calls, 'create')[0]).toMatch(/^gh issue create --label design-reference --title Design reference has moved: review it for 2\.1\.0-dev --body-file \S+reference\.md$/);
            expect(callsTo(calls, 'edit')).toEqual([]);
        });

        test('fails, and touches no issue, when the reference cannot be compared', () => {
            const { result, calls } = compare({ status: 2, issue: 17 });
            expect(result.status).toBe(1);
            expect(result.stdout).toContain('::error::The design reference could not be compared');
            expect(calls.filter(call => /^gh issue (close|edit|create) /.test(call))).toEqual([]);
        });
    });
});
