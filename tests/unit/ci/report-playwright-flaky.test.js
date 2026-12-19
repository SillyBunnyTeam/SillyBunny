import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectOutcomes, formatMarkdown, parseReport } from '../../../scripts/report-playwright-flaky.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const scriptPath = path.join(repoRoot, 'scripts', 'report-playwright-flaky.js');

function makeTest(status, projectName = '') {
    return { projectName, status, results: [] };
}

function makeSpec(title, file, line, ...tests) {
    return { title, file, line, column: 1, ok: tests.every(test => test.status !== 'unexpected'), tests };
}

function makeReport(suites, errors = []) {
    return { config: {}, suites, errors, stats: {} };
}

const sampleReport = makeReport([
    {
        title: 'alpha.e2e.js',
        file: 'alpha.e2e.js',
        specs: [
            makeSpec('passes', 'alpha.e2e.js', 3, makeTest('expected')),
            makeSpec('passes only on retry', 'alpha.e2e.js', 9, makeTest('flaky')),
        ],
        suites: [
            {
                title: 'nested group',
                file: 'alpha.e2e.js',
                specs: [
                    makeSpec('fails twice', 'alpha.e2e.js', 20, makeTest('unexpected')),
                    makeSpec('is skipped', 'alpha.e2e.js', 30, makeTest('skipped')),
                ],
                suites: [
                    {
                        title: 'deeper group',
                        file: 'alpha.e2e.js',
                        specs: [makeSpec('flaky in a deep group', 'alpha.e2e.js', 41, makeTest('flaky', 'webkit'))],
                    },
                ],
            },
        ],
    },
    {
        title: 'beta.e2e.js',
        file: 'beta.e2e.js',
        specs: [makeSpec('another flake', 'beta.e2e.js', 5, makeTest('flaky'))],
    },
]);

describe('collectOutcomes', () => {
    test('lists flaky and failed tests with their describe path, file, line and project', () => {
        const outcomes = collectOutcomes(sampleReport);

        expect(outcomes.flaky.map(entry => entry.name)).toEqual([
            'alpha.e2e.js:9 › passes only on retry',
            'alpha.e2e.js:41 › nested group › deeper group › flaky in a deep group [webkit]',
            'beta.e2e.js:5 › another flake',
        ]);
        expect(outcomes.failed.map(entry => entry.name)).toEqual([
            'alpha.e2e.js:20 › nested group › fails twice',
        ]);
    });

    test('leaves a describe without a title out of a name', () => {
        const report = makeReport([
            {
                title: 'delta.e2e.js',
                file: 'delta.e2e.js',
                suites: [{ title: '', file: 'delta.e2e.js', suites: [{ title: 'group', specs: [makeSpec('flakes', 'delta.e2e.js', 7, makeTest('flaky', 'webkit'))] }] }],
            },
        ]);

        expect(collectOutcomes(report).flaky.map(entry => entry.name)).toEqual(['delta.e2e.js:7 › group › flakes [webkit]']);
    });

    test('counts a spec once per project that ran it', () => {
        const report = makeReport([
            {
                title: 'gamma.e2e.js',
                file: 'gamma.e2e.js',
                specs: [makeSpec('runs in two projects', 'gamma.e2e.js', 2, makeTest('flaky', 'sequential'), makeTest('flaky', 'parallel'))],
            },
        ]);

        expect(collectOutcomes(report).flaky.map(entry => entry.name)).toEqual([
            'gamma.e2e.js:2 › runs in two projects [sequential]',
            'gamma.e2e.js:2 › runs in two projects [parallel]',
        ]);
    });

    test('keeps the first line of each error that happens outside any test', () => {
        const report = makeReport([], [{ message: 'globalSetup failed\n    at setup (file.js:1:1)' }]);

        expect(collectOutcomes(report).errors).toEqual(['globalSetup failed']);
    });

    test('returns empty lists for a report without suites', () => {
        expect(collectOutcomes({})).toEqual({ flaky: [], failed: [], errors: [] });
    });
});

describe('parseReport', () => {
    test('explains a missing report file', () => {
        const missing = path.join(os.tmpdir(), 'report-playwright-flaky-missing', 'report.json');

        expect(parseReport(missing)).toEqual({ report: null, problem: expect.stringContaining('was not written') });
    });

    test('explains an empty report file and a file that is not JSON', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'report-playwright-flaky-'));
        try {
            const empty = path.join(directory, 'empty.json');
            fs.writeFileSync(empty, '');
            const broken = path.join(directory, 'broken.json');
            fs.writeFileSync(broken, '{"suites": [');

            expect(parseReport(empty).problem).toContain('is empty');
            expect(parseReport(broken).problem).toContain('not valid JSON');
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('formatMarkdown', () => {
    test('puts the label in the heading and lists each group', () => {
        const markdown = formatMarkdown(collectOutcomes(sampleReport), 'Chromium shard 3/10');

        expect(markdown).toContain('### Chromium shard 3/10');
        expect(markdown).toContain('Flaky (3)');
        expect(markdown).toContain('Failed (1)');
        expect(markdown).toContain('- `alpha.e2e.js:9 › passes only on retry`');
    });
});

describe('report-playwright-flaky CLI', () => {
    function run(reportContent, { env = {}, args = [] } = {}) {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'report-playwright-flaky-'));
        const reportPath = path.join(directory, 'report.json');
        const summaryPath = path.join(directory, 'summary.md');
        const outputPath = path.join(directory, 'output.txt');
        const listPath = path.join(directory, 'list.txt');
        if (reportContent !== null) {
            fs.writeFileSync(reportPath, reportContent);
        }
        const childEnv = { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath, ...env };
        delete childEnv.GITHUB_STEP_SUMMARY;
        delete childEnv.GITHUB_OUTPUT;
        for (const [name, value] of Object.entries(env)) {
            childEnv[name] = value.replace('$DIR', directory);
        }
        const result = spawnSync(process.execPath, [scriptPath, '--list-out', listPath, ...args], { encoding: 'utf8', env: childEnv });
        const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
        const files = { summary: read(summaryPath), output: read(outputPath), list: read(listPath) };
        fs.rmSync(directory, { recursive: true, force: true });
        return { result, ...files };
    }

    test('writes the step summary, the step outputs and the list file, and exits 0 although tests failed', () => {
        const { result, summary, output, list } = run(JSON.stringify(sampleReport), {
            env: { GITHUB_STEP_SUMMARY: '$DIR/summary.md', GITHUB_OUTPUT: '$DIR/output.txt' },
            args: ['--label', 'Chromium shard 3/10'],
        });

        expect(result.status).toBe(0);
        expect(summary).toContain('### Chromium shard 3/10');
        expect(output).toContain('flaky_count=3\n');
        expect(output).toContain('failed_count=1\n');
        expect(output).toMatch(/flaky_list<<(\w+)\n.*alpha\.e2e\.js:9 › passes only on retry\n/s);
        expect(list).toBe([
            'alpha.e2e.js:9 › passes only on retry',
            'alpha.e2e.js:41 › nested group › deeper group › flaky in a deep group [webkit]',
            'beta.e2e.js:5 › another flake',
            '',
        ].join('\n'));
        expect(result.stdout).not.toContain('### Chromium');
    });

    test('prints the Markdown to stdout when no step summary file is set', () => {
        const { result } = run(JSON.stringify(sampleReport), { args: ['--label', 'WebKit shard 1/4'] });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('### WebKit shard 1/4');
    });

    test('writes no summary and an empty list for a clean report', () => {
        const clean = makeReport([{ title: 'a.e2e.js', file: 'a.e2e.js', specs: [makeSpec('ok', 'a.e2e.js', 1, makeTest('expected'))] }]);
        const { result, summary, output, list } = run(JSON.stringify(clean), {
            env: { GITHUB_STEP_SUMMARY: '$DIR/summary.md', GITHUB_OUTPUT: '$DIR/output.txt' },
        });

        expect(result.status).toBe(0);
        expect(summary).toBeNull();
        expect(output).toContain('flaky_count=0\n');
        expect(list).toBe('');
    });

    test('tolerates a missing report file with a clear message and exit code 0', () => {
        const { result, summary, output } = run(null, {
            env: { GITHUB_STEP_SUMMARY: '$DIR/summary.md', GITHUB_OUTPUT: '$DIR/output.txt' },
        });

        expect(result.status).toBe(0);
        expect(result.stdout + result.stderr).toContain('was not written');
        expect(summary).toContain('was not written');
        expect(output).toContain('flaky_count=0\n');
    });

    test('tolerates an empty report file', () => {
        const { result } = run('');

        expect(result.status).toBe(0);
        expect(result.stdout + result.stderr).toContain('is empty');
    });
});
