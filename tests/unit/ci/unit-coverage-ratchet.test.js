import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
    DEFAULT_TOLERANCE,
    DROP_LABEL,
    MIN_GATED_FOLDER_LINES,
    UPDATE_COMMAND,
    aggregateCoverageSummary,
    buildBaseline,
    buildRefreshCommand,
    compareCodeUnits,
    compareToBaseline,
    computePercent,
    defaultBaselinePath,
    findBaselineDrops,
    findOwningFolder,
    folderForFile,
    formatConsoleReport,
    formatGuardReport,
    formatMarkdownSummary,
    formatUsage,
    guardBaseline,
    isEntryPoint,
    normalizeCoverageFilePath,
    parseArguments,
    selectGatedFolders,
    serializeBaseline,
    validateBaseline,
} from '../../../scripts/check-unit-coverage.js';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const scriptPath = path.join(repoRoot, 'scripts', 'check-unit-coverage.js');
const sampleRoot = path.resolve(os.tmpdir(), 'sb-cov-root');

function metric(covered, total) {
    return {
        covered,
        total,
        skipped: 0,
        pct: computePercent(covered, total),
    };
}

function fileEntry(coveredLines, totalLines) {
    const m = metric(coveredLines, totalLines);
    return { lines: m, statements: m, functions: m, branches: m };
}

/** Builds a coverage-summary payload from `[relativePath, covered, total]` rows. */
function summaryOf(rows, root = sampleRoot) {
    const summary = { total: fileEntry(0, 0) };
    for (const [relativePath, covered, total] of rows) {
        summary[path.join(root, ...relativePath.split('/'))] = fileEntry(covered, total);
    }
    return summary;
}

function aggregateRows(rows, root = sampleRoot) {
    return aggregateCoverageSummary(summaryOf(rows, root), { repoRoot: root });
}

function baselineOf(folders, tolerance = DEFAULT_TOLERANCE) {
    return { version: 2, metric: 'lines', tolerance, folders };
}

function runScript(args, options = {}) {
    return spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8', ...options });
}

function withTempDirectory(callback) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-unit-cov-'));
    try {
        return callback(directory);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

describe('unit coverage path normalization and folder grouping', () => {
    test('normalizes POSIX, Windows, case-variant and relative file paths under repoRoot', () => {
        expect(normalizeCoverageFilePath('/workspace/app/src/util.js', '/workspace/app')).toBe('src/util.js');
        expect(normalizeCoverageFilePath('C:\\Repo\\src\\endpoints\\chats.js', 'c:\\repo')).toBe('src/endpoints/chats.js');
        expect(normalizeCoverageFilePath('./public/scripts/openai.js', '/workspace/app')).toBe('public/scripts/openai.js');
        expect(normalizeCoverageFilePath('src\\middleware\\requireHttps.js', '/workspace/app')).toBe('src/middleware/requireHttps.js');
        expect(normalizeCoverageFilePath('/other/repo/src/util.js', '/workspace/app')).toBeNull();
        expect(normalizeCoverageFilePath('../outside/secret.js', '/workspace/app')).toBeNull();
        expect(normalizeCoverageFilePath('', '/workspace/app')).toBeNull();
    });

    test.each([
        ['src/util.js', 'src/'],
        ['src/endpoints/chats.js', 'src/endpoints/'],
        ['src/endpoints/backends/chat-completions.js', 'src/endpoints/backends/'],
        ['src/middleware/requireHttps.js', 'src/middleware/'],
        ['src/vectors/embedding.js', 'src/vectors/'],
        ['public/script.js', 'public/'],
        ['public/scripts/openai.js', 'public/scripts/'],
        ['public/scripts/sillybunny-editor/adapters/side-panels.js', 'public/scripts/sillybunny-editor/'],
        ['public/scripts/extensions/extensions.js', 'public/scripts/extensions/'],
        ['public/scripts/extensions/in-chat-agents/ui/agent-editor.js', 'public/scripts/extensions/in-chat-agents/'],
        ['scripts/check-unit-coverage.js', 'scripts/'],
        ['scripts/lib/helper.js', 'scripts/'],
    ])('maps %s to folder bucket %s', (file, expected) => {
        expect(folderForFile(file)).toBe(expected);
    });
});

describe('unit coverage gating and aggregation', () => {
    const rows = [
        ['src/a.js', 1000, 1500],
        ['src/small/x.js', 100, 200],
        ['src/endpoints/e.js', 1000, 2000],
        ['src/endpoints/backends/b.js', 30, 60],
        ['scripts/t.js', 500, 1000],
    ];

    test('keeps disjoint per-folder buckets with their per-file line counts', () => {
        const aggregated = aggregateRows(rows);
        expect(Object.keys(aggregated.folders)).toEqual([
            'scripts/',
            'src/',
            'src/endpoints/',
            'src/endpoints/backends/',
            'src/small/',
        ]);
        expect(aggregated.folders['src/'].lines).toMatchObject({ covered: 1000, total: 1500 });
        expect(aggregated.folders['src/small/'].fileLines).toEqual([{ file: 'src/small/x.js', covered: 100, total: 200 }]);
    });

    test('gates folders from the size threshold and folds smaller ones into the nearest gated ancestor', () => {
        const aggregated = aggregateRows(rows);
        expect([...selectGatedFolders(aggregated)].sort(compareCodeUnits)).toEqual(['scripts/', 'src/', 'src/endpoints/']);
        expect(MIN_GATED_FOLDER_LINES).toBe(1000);

        const baseline = buildBaseline(aggregated);
        expect(baseline.tolerance).toBe(DEFAULT_TOLERANCE);
        expect(baseline.folders).toEqual({
            'scripts/': { covered: 500, total: 1000 },
            'src/': { covered: 1100, total: 1700 },
            'src/endpoints/': { covered: 1030, total: 2060 },
        });
    });

    test('finds the owning folder of a nested folder and ignores unrelated ones', () => {
        const gated = new Set(['src/', 'src/endpoints/']);
        expect(findOwningFolder('src/endpoints/backends/', gated)).toBe('src/endpoints/');
        expect(findOwningFolder('src/git/', gated)).toBe('src/');
        expect(findOwningFolder('scripts/', gated)).toBeNull();
    });

    test('promotes a small root folder with no gated ancestor so its lines stay gated', () => {
        const aggregated = aggregateRows([['src/a.js', 1, 2000], ['tools/x.js', 5, 10]]);
        expect([...selectGatedFolders(aggregated)].sort(compareCodeUnits)).toEqual(['src/', 'tools/']);
    });

    test('a drop inside a small folder is measured against its parent folder', () => {
        const baseline = buildBaseline(aggregateRows(rows));
        const lowered = aggregateRows(rows.map(row => (row[0] === 'src/small/x.js' ? ['src/small/x.js', 0, 200] : row)));
        const comparison = compareToBaseline(lowered, baseline, { tolerance: 0 });
        expect(comparison.drops.map(item => item.folder)).toEqual(['src/']);
        expect(comparison.rows.map(row => row.folder)).not.toContain('src/small/');
    });

    test('sorts folder keys by UTF-16 code units instead of locale order', () => {
        const aggregated = aggregateRows([['src/alpha/a.js', 1000, 2000], ['src/Beta/b.js', 1000, 2000]]);
        expect(Object.keys(aggregated.folders)).toEqual(['src/Beta/', 'src/alpha/']);
        expect(Object.keys(buildBaseline(aggregated).folders)).toEqual(['src/Beta/', 'src/alpha/']);
        expect(['a', 'B'].sort(compareCodeUnits)).toEqual(['B', 'a']);
    });

    test('serializes one folder per line in sorted order', () => {
        const text = serializeBaseline(buildBaseline(aggregateRows(rows)));
        expect(text.endsWith('}\n')).toBe(true);
        expect(JSON.parse(text)).toEqual(buildBaseline(aggregateRows(rows)));
        const folderLines = text.split('\n').filter(line => line.includes('"covered"'));
        expect(folderLines).toEqual([
            '        "scripts/": { "covered": 500, "total": 1000 },',
            '        "src/": { "covered": 1100, "total": 1700 },',
            '        "src/endpoints/": { "covered": 1030, "total": 2060 }',
        ]);
    });
});

describe('unit coverage ratchet comparison', () => {
    const baseline = baselineOf({ 'src/': { covered: 5000, total: 10000 } });
    const compareWith = (covered, total = 10000, extra = []) => compareToBaseline(
        aggregateRows([['src/a.js', covered, total], ...extra]),
        baseline,
    );

    test('passes at exactly the tolerance and fails one line below it', () => {
        const atBoundary = compareWith(4975);
        expect(atBoundary.ok).toBe(true);
        expect(atBoundary.rows[0]).toMatchObject({ folder: 'src/', baseline: 50, current: 49.75, delta: -0.25, status: 'OK' });

        const below = compareWith(4974);
        expect(below.ok).toBe(false);
        expect(below.drops.map(item => item.folder)).toEqual(['src/']);
    });

    test('compares exact line counts so a different total does not hide a drop', () => {
        expect(compareWith(4976, 10002).ok).toBe(true);
        expect(compareWith(4975, 10002).ok).toBe(false);
    });

    test('an explicit tolerance overrides the stored one', () => {
        expect(compareToBaseline(aggregateRows([['src/a.js', 4900, 10000]]), baseline, { tolerance: 1 }).ok).toBe(true);
        expect(compareToBaseline(aggregateRows([['src/a.js', 4975, 10000]]), baseline, { tolerance: 0 }).ok).toBe(false);
    });

    test('passes when a folder improves and suggests refreshing it from the CI artifact', () => {
        const comparison = compareWith(6000);
        expect(comparison.ok).toBe(true);
        expect(comparison.improvements).toHaveLength(1);
        expect(comparison.improvements[0]).toMatchObject({ folder: 'src/', baseline: 50, current: 60, delta: 10, status: 'UP' });
        expect(formatConsoleReport(comparison)).toContain(`${UPDATE_COMMAND} --only src/`);
        expect(formatMarkdownSummary(comparison)).toContain(`${UPDATE_COMMAND} --only src/`);
    });

    test('fails when a baseline folder is missing from the coverage report', () => {
        const comparison = compareToBaseline(aggregateRows([['scripts/t.js', 500, 1000]]), baseline);
        expect(comparison.ok).toBe(false);
        expect(comparison.missing).toHaveLength(1);
        expect(comparison.missing[0]).toMatchObject({ folder: 'src/', status: 'MISSING' });
        const report = formatConsoleReport(comparison);
        expect(report).toContain('[MISSING] src/');
        expect(report).toContain('--allow-drop');
    });

    test('a new large folder is held to the floor of its nearest tracked parent', () => {
        const added = ['src/fresh/f.js', 1500, 2000];
        const passing = compareWith(5000, 10000, [added]);
        expect(passing.ok).toBe(true);
        expect(passing.added).toHaveLength(1);
        expect(passing.added[0]).toMatchObject({ folder: 'src/fresh/', current: 75, floorFolder: 'src/', status: 'NEW' });
        const hint = formatConsoleReport(passing);
        expect(hint).toContain('src/fresh/');
        expect(hint).toContain(`${UPDATE_COMMAND} --only src/fresh/`);
        expect(formatMarkdownSummary(passing)).toContain('| `src/fresh/` | 1500 / 2000 | - | 75.00% | - | NEW |');

        const failing = compareWith(5000, 10000, [['src/fresh/f.js', 100, 2000]]);
        expect(failing.ok).toBe(false);
        expect(failing.drops.map(item => item.folder)).toContain('src/fresh/');
        expect(failing.drops.find(item => item.folder === 'src/fresh/')).toMatchObject({ floorFolder: 'src/', baseline: 50, current: 5 });
        expect(formatConsoleReport(failing)).toContain('new folder, held to the floor of src/');
    });

    test('a new large folder with no tracked parent passes and is reported as NEW', () => {
        const comparison = compareToBaseline(
            aggregateRows([['src/a.js', 5000, 10000], ['tools/x.js', 1, 2000]]),
            baseline,
        );
        expect(comparison.ok).toBe(true);
        expect(comparison.added.map(item => item.folder)).toEqual(['tools/']);
    });

    test('the drop message names the folder, the files with the most uncovered lines and the exact refresh command', () => {
        const files = Array.from({ length: 12 }, (_, index) => [`src/file-${String(index).padStart(2, '0')}.js`, 800 - index * 10, 1000]);
        const comparison = compareToBaseline(aggregateRows(files), baselineOf({ 'src/': { covered: 9000, total: 12000 } }));
        expect(comparison.ok).toBe(false);

        const report = formatConsoleReport(comparison);
        expect(report).toContain('[DROP] src/:');
        const listed = report.split('\n').filter(line => /^ {4}src\/file-\d+\.js:/.test(line));
        expect(listed).toHaveLength(10);
        expect(listed[0]).toContain('src/file-11.js: 310 of 1000 lines uncovered');
        expect(report).not.toContain('src/file-00.js');
        expect(report).toContain(`${UPDATE_COMMAND} --allow-drop --only src/`);
        expect(report).toContain(DROP_LABEL);

        const markdown = formatMarkdownSummary(comparison);
        expect(markdown).toContain('**Coverage ratchet failed:**');
        expect(markdown).toContain('`src/file-11.js`');
        expect(markdown).toContain(`${UPDATE_COMMAND} --allow-drop --only src/`);
        expect(markdown).toContain(DROP_LABEL);
    });

    test('builds refresh commands with repeatable --only flags', () => {
        expect(buildRefreshCommand(['src/', 'scripts/'], { allowDrop: true })).toBe(`${UPDATE_COMMAND} --allow-drop --only src/ --only scripts/`);
        expect(buildRefreshCommand()).toBe(UPDATE_COMMAND);
    });
});

describe('unit coverage baseline building and validation', () => {
    const previous = baselineOf({
        'scripts/': { covered: 500, total: 1000 },
        'src/': { covered: 5000, total: 10000 },
    }, 0.5);

    test('--only rewrites just the named folders and leaves every other floor as it was', () => {
        const aggregated = aggregateRows([['src/a.js', 6000, 10000], ['scripts/t.js', 100, 1000]]);
        const next = buildBaseline(aggregated, { tolerance: previous.tolerance, previous, only: ['src'] });
        expect(next.folders).toEqual({
            'scripts/': { covered: 500, total: 1000 },
            'src/': { covered: 6000, total: 10000 },
        });
        expect(next.tolerance).toBe(0.5);
    });

    test('--only refuses a small folder and points at the folder that gates it', () => {
        const aggregated = aggregateRows([['src/a.js', 6000, 10000], ['src/tiny/t.js', 1, 10]]);
        expect(() => buildBaseline(aggregated, { previous, only: ['src/tiny/'] })).toThrow('use --only src/');
        expect(() => buildBaseline(aggregated, { only: ['src/'] })).toThrow('existing baseline');
    });

    test('a full refresh keeps tracked folders even when they shrink below the size threshold', () => {
        const tracked = baselineOf({
            'src/': { covered: 5000, total: 10000 },
            'src/endpoints/': { covered: 1000, total: 2000 },
        });
        const aggregated = aggregateRows([['src/a.js', 5000, 10000], ['src/endpoints/e.js', 60, 100]]);
        expect(buildBaseline(aggregated, { previous: tracked }).folders['src/endpoints/']).toEqual({ covered: 60, total: 100 });
        expect(buildBaseline(aggregated).folders).toEqual({ 'src/': { covered: 5060, total: 10100 } });
    });

    test('detects lowered and removed floors by exact line fractions', () => {
        const lowered = baselineOf({ 'scripts/': { covered: 499, total: 1000 } });
        expect(findBaselineDrops(previous, lowered)).toEqual([
            { folder: 'scripts/', before: 50, after: 49.9, missing: false },
            { folder: 'src/', before: 50, after: null, missing: true },
        ]);
        expect(findBaselineDrops(previous, baselineOf({
            'scripts/': { covered: 501, total: 1002 },
            'src/': { covered: 1, total: 1 },
        }))).toEqual([]);
    });

    test('rejects malformed baselines', () => {
        expect(() => validateBaseline(baselineOf({ 'src/': 50 }))).toThrow('Invalid unit coverage baseline');
        expect(() => validateBaseline({ ...previous, version: 1 })).toThrow('Invalid unit coverage baseline');
        expect(() => validateBaseline({ ...previous, metric: 'branches' })).toThrow('Invalid unit coverage baseline');
        expect(() => validateBaseline({ ...previous, tolerance: -1 })).toThrow('Invalid unit coverage baseline');
        expect(() => validateBaseline(baselineOf({ src: { covered: 1, total: 2 } }))).toThrow('Invalid unit coverage baseline');
        expect(() => validateBaseline(baselineOf({ 'src/': { covered: 3, total: 2 } }))).toThrow('Invalid unit coverage baseline');
        expect(() => validateBaseline(baselineOf({ 'src/': { covered: 1.5, total: 2 } }))).toThrow('Invalid unit coverage baseline');
    });
});

describe('unit coverage baseline guard', () => {
    const base = baselineOf({
        'scripts/': { covered: 500, total: 1000 },
        'src/': { covered: 5000, total: 10000 },
    });

    test('passes for an unchanged or raised baseline and for added folders', () => {
        const candidate = baselineOf({
            'scripts/': { covered: 600, total: 1000 },
            'src/': { covered: 5000, total: 10000 },
            'src/new/': { covered: 1, total: 2000 },
        });
        expect(guardBaseline(base, candidate)).toEqual({ ok: true, skipped: null, problems: [] });
        expect(guardBaseline(base, base).ok).toBe(true);
    });

    test('fails for a lowered floor, a removed folder and a raised tolerance', () => {
        const candidate = baselineOf({ 'src/': { covered: 4999, total: 10000 } }, 0.5);
        const result = guardBaseline(base, candidate);
        expect(result.ok).toBe(false);
        expect(result.problems).toEqual([
            { type: 'tolerance', before: 0.25, after: 0.5 },
            { type: 'removed', folder: 'scripts/', before: 50, after: null },
            { type: 'lowered', folder: 'src/', before: 50, after: 49.99 },
        ]);
        const report = formatGuardReport(result);
        expect(report).toContain('[LOWERED] src/');
        expect(report).toContain('[REMOVED] scripts/');
        expect(report).toContain('[TOLERANCE]');
        expect(report).toContain(DROP_LABEL);
    });

    test('a lowered tolerance is allowed', () => {
        expect(guardBaseline(base, { ...base, tolerance: 0.1 }).ok).toBe(true);
    });

    test('skips with a note when the base has no baseline, an old percent format or invalid content', () => {
        const legacy = { version: 1, metric: 'lines', tolerance: 0, folders: { 'src/': 80 } };
        for (const unusable of [null, undefined, legacy, { version: 7 }]) {
            const result = guardBaseline(unusable, base);
            expect(result.ok).toBe(true);
            expect(result.skipped).toEqual(expect.any(String));
            expect(formatGuardReport(result)).toContain('skipped');
        }
    });

    test('an invalid candidate baseline is an error', () => {
        expect(() => guardBaseline(base, { version: 1 })).toThrow('Invalid unit coverage baseline');
    });
});

describe('unit coverage CLI', () => {
    test('parses flags and rejects unknown or incomplete ones', () => {
        const parsed = parseArguments([
            '--report', 'cov.json', '--baseline', 'base.json', '--tolerance', '0.25', '--update-baseline',
            '--allow-drop', '--markdown', '--only', 'src', '--only', 'public/scripts/',
        ]);
        expect(parsed).toMatchObject({
            help: false,
            updateBaseline: true,
            allowDrop: true,
            markdown: true,
            tolerance: 0.25,
            only: ['src/', 'public/scripts/'],
        });
        expect(parsed.report).toBe(path.resolve('cov.json'));
        expect(parseArguments(['--base-ref', 'origin/staging']).baseRef).toBe('origin/staging');
        expect(parseArguments(['--guard-baseline', 'base.json']).guardBaseline).toBe(path.resolve('base.json'));
        expect(parseArguments(['--help']).help).toBe(true);
        expect(parseArguments(['-h']).help).toBe(true);

        expect(() => parseArguments(['--bogus'])).toThrow('Unknown argument');
        expect(() => parseArguments(['--report'])).toThrow('Missing value');
        expect(() => parseArguments(['--tolerance', '150'])).toThrow('Invalid value for --tolerance');
        expect(() => parseArguments(['--only', 'src/'])).toThrow('--only needs --update-baseline');
        expect(() => parseArguments(['--base-ref', '-evil'])).toThrow('Invalid value for --base-ref');
        expect(() => parseArguments(['--guard-baseline', 'a.json', '--base-ref', 'main'])).toThrow('not both');
    });

    test('--help exits 0 and lists every flag, and isEntryPoint matches canonical paths', () => {
        const helpRun = runScript(['--help']);
        expect(helpRun.status).toBe(0);
        for (const flag of ['--report', '--baseline', '--root', '--tolerance', '--update-baseline', '--only', '--allow-drop', '--guard-baseline', '--base-ref', '--summary-file', '--json', '--markdown']) {
            expect(helpRun.stdout).toContain(flag);
            expect(formatUsage()).toContain(flag);
        }

        const moduleUrl = new URL('../../../scripts/check-unit-coverage.js', import.meta.url).href;
        expect(isEntryPoint(scriptPath, moduleUrl)).toBe(true);
        expect(isEntryPoint('', moduleUrl)).toBe(false);
        expect(isEntryPoint(path.join(repoRoot, 'scripts', 'other.js'), moduleUrl)).toBe(false);
    });

    test('compares, reports drops, appends GITHUB_STEP_SUMMARY and refreshes with the safety rules', () => {
        withTempDirectory((tmpRoot) => {
            const reportFile = path.join(tmpRoot, 'coverage-summary.json');
            const baselineFile = path.join(tmpRoot, 'baseline.json');
            const stepSummaryFile = path.join(tmpRoot, 'step-summary.md');
            const common = ['--root', tmpRoot, '--report', reportFile, '--baseline', baselineFile];
            const writeSummary = (srcCovered, scriptsCovered) => {
                fs.writeFileSync(reportFile, JSON.stringify(summaryOf([
                    ['src/core.js', srcCovered, 2000],
                    ['scripts/check.js', scriptsCovered, 2000],
                ], tmpRoot)), 'utf8');
            };

            writeSummary(1600, 1200);
            const init = runScript([...common, '--update-baseline']);
            expect(init.status).toBe(0);
            const written = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
            expect(written.tolerance).toBe(DEFAULT_TOLERANCE);
            expect(written.folders).toEqual({
                'scripts/': { covered: 1200, total: 2000 },
                'src/': { covered: 1600, total: 2000 },
            });

            const pass = runScript(common, { env: { ...process.env, GITHUB_STEP_SUMMARY: stepSummaryFile } });
            expect(pass.status).toBe(0);
            expect(fs.readFileSync(stepSummaryFile, 'utf8')).toContain('| `src/` | 1600 / 2000 | 80.00% | 80.00% | 0.00% | OK |');

            writeSummary(1594, 1200);
            const drop = runScript(common);
            expect(drop.status).toBe(1);
            expect(drop.stdout).toContain('[DROP] src/');
            expect(drop.stdout).toContain('src/core.js: 406 of 2000 lines uncovered');
            expect(drop.stdout).toContain('--allow-drop --only src/');

            const refused = runScript([...common, '--update-baseline']);
            expect(refused.status).toBe(1);
            expect(refused.stderr).toContain('--allow-drop');
            expect(JSON.parse(fs.readFileSync(baselineFile, 'utf8')).folders['src/']).toEqual({ covered: 1600, total: 2000 });

            writeSummary(1900, 1100);
            const only = runScript([...common, '--update-baseline', '--only', 'src/']);
            expect(only.status).toBe(0);
            const afterOnly = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
            expect(afterOnly.folders).toEqual({
                'scripts/': { covered: 1200, total: 2000 },
                'src/': { covered: 1900, total: 2000 },
            });

            const refusedLower = runScript([...common, '--update-baseline', '--only', 'scripts/']);
            expect(refusedLower.status).toBe(1);
            const allowedLower = runScript([...common, '--update-baseline', '--only', 'scripts/', '--allow-drop']);
            expect(allowedLower.status).toBe(0);
            expect(JSON.parse(fs.readFileSync(baselineFile, 'utf8')).folders['scripts/']).toEqual({ covered: 1100, total: 2000 });
        });
    });

    test('a refresh keeps the committed tolerance unless --tolerance is passed', () => {
        withTempDirectory((tmpRoot) => {
            const reportFile = path.join(tmpRoot, 'coverage-summary.json');
            const baselineFile = path.join(tmpRoot, 'baseline.json');
            const common = ['--root', tmpRoot, '--report', reportFile, '--baseline', baselineFile, '--update-baseline'];
            fs.writeFileSync(reportFile, JSON.stringify(summaryOf([['src/core.js', 1600, 2000]], tmpRoot)), 'utf8');
            fs.writeFileSync(baselineFile, serializeBaseline(baselineOf({ 'src/': { covered: 1500, total: 2000 } }, 0.4)), 'utf8');

            expect(runScript(common).status).toBe(0);
            expect(JSON.parse(fs.readFileSync(baselineFile, 'utf8')).tolerance).toBe(0.4);

            expect(runScript([...common, '--tolerance', '0.1']).status).toBe(0);
            expect(JSON.parse(fs.readFileSync(baselineFile, 'utf8')).tolerance).toBe(0.1);
        });
    });

    test('a refresh over an old-format baseline writes the new format with the default tolerance', () => {
        withTempDirectory((tmpRoot) => {
            const reportFile = path.join(tmpRoot, 'coverage-summary.json');
            const baselineFile = path.join(tmpRoot, 'baseline.json');
            fs.writeFileSync(reportFile, JSON.stringify(summaryOf([['src/core.js', 10, 2000]], tmpRoot)), 'utf8');
            fs.writeFileSync(baselineFile, JSON.stringify({ version: 1, metric: 'lines', tolerance: 0, folders: { 'src/': 80 } }), 'utf8');

            const compareOld = runScript(['--root', tmpRoot, '--report', reportFile, '--baseline', baselineFile]);
            expect(compareOld.status).toBe(1);
            expect(compareOld.stderr).toContain('legacy percent format');

            expect(runScript(['--root', tmpRoot, '--report', reportFile, '--baseline', baselineFile, '--update-baseline']).status).toBe(0);
            expect(JSON.parse(fs.readFileSync(baselineFile, 'utf8'))).toEqual(baselineOf({ 'src/': { covered: 10, total: 2000 } }));
        });
    });

    test('--guard-baseline compares two baseline files without a coverage report', () => {
        withTempDirectory((tmpRoot) => {
            const baseFile = path.join(tmpRoot, 'base.json');
            const candidateFile = path.join(tmpRoot, 'candidate.json');
            const base = baselineOf({ 'src/': { covered: 1600, total: 2000 } });
            const guard = () => runScript(['--root', tmpRoot, '--baseline', candidateFile, '--guard-baseline', baseFile]);
            fs.writeFileSync(baseFile, JSON.stringify(base), 'utf8');

            fs.writeFileSync(candidateFile, JSON.stringify(baselineOf({ 'src/': { covered: 1700, total: 2000 } })), 'utf8');
            expect(guard().status).toBe(0);

            fs.writeFileSync(candidateFile, JSON.stringify(baselineOf({ 'src/': { covered: 1599, total: 2000 } })), 'utf8');
            const lowered = guard();
            expect(lowered.status).toBe(1);
            expect(lowered.stderr).toContain('[LOWERED] src/');
            expect(lowered.stderr).toContain(DROP_LABEL);

            fs.writeFileSync(candidateFile, JSON.stringify(baselineOf({ 'scripts/': { covered: 1, total: 2 } })), 'utf8');
            expect(guard().stderr).toContain('[REMOVED] src/');

            fs.writeFileSync(candidateFile, JSON.stringify(baselineOf({ 'src/': { covered: 1600, total: 2000 } }, 1)), 'utf8');
            expect(guard().stderr).toContain('[TOLERANCE]');

            fs.writeFileSync(baseFile, JSON.stringify({ version: 1, metric: 'lines', tolerance: 0, folders: { 'src/': 99 } }), 'utf8');
            const oldBase = guard();
            expect(oldBase.status).toBe(0);
            expect(oldBase.stdout).toContain('skipped');
        });
    });

    test('--base-ref reads the base baseline with git and skips when the base has none', () => {
        withTempDirectory((tmpRoot) => {
            const git = (...args) => spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: tmpRoot, encoding: 'utf8', env: isolatedGitEnv() });
            const baselineRelative = path.join('scripts', 'unit-coverage-baseline.json');
            const baselineFile = path.join(tmpRoot, baselineRelative);
            fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
            expect(git('init', '-q', '-b', 'main').status).toBe(0);
            fs.writeFileSync(path.join(tmpRoot, 'README'), 'empty', 'utf8');
            git('add', 'README');
            expect(git('commit', '-q', '-m', 'init').status).toBe(0);
            git('branch', 'before-baseline');

            fs.writeFileSync(baselineFile, serializeBaseline(baselineOf({ 'src/': { covered: 1600, total: 2000 } })), 'utf8');
            git('add', baselineRelative);
            expect(git('commit', '-q', '-m', 'baseline').status).toBe(0);

            const guard = ref => runScript(['--root', tmpRoot, '--base-ref', ref], { env: isolatedGitEnv() });
            expect(guard('HEAD').status).toBe(0);
            expect(guard('before-baseline').stdout).toContain('skipped');
            expect(guard('missing-ref').status).toBe(1);

            fs.writeFileSync(baselineFile, serializeBaseline(baselineOf({ 'src/': { covered: 1500, total: 2000 } })), 'utf8');
            const lowered = guard('HEAD');
            expect(lowered.status).toBe(1);
            expect(lowered.stderr).toContain('[LOWERED] src/');
        });
    });
});

describe('committed unit coverage baseline contract', () => {
    test('is valid, tracks only gated folders and uses the default tolerance', () => {
        const baseline = validateBaseline(JSON.parse(fs.readFileSync(defaultBaselinePath, 'utf8')));
        expect(baseline.tolerance).toBe(DEFAULT_TOLERANCE);
        expect(baseline.folders).toHaveProperty('src/');
        expect(baseline.folders).toHaveProperty('src/endpoints/');
        expect(baseline.folders).toHaveProperty('public/scripts/');
        expect(baseline.folders).toHaveProperty('scripts/');
        for (const [folder, counts] of Object.entries(baseline.folders)) {
            expect({ folder, gated: counts.total >= MIN_GATED_FOLDER_LINES }).toEqual({ folder, gated: true });
        }
    });

    test('is sorted and written one folder per line', () => {
        const text = fs.readFileSync(defaultBaselinePath, 'utf8');
        expect(text).toBe(serializeBaseline(JSON.parse(text)));
    });

    test('pr-checks workflow generates unit coverage, enforces the ratchet, and uploads the summary', () => {
        const workflow = parse(fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'pr-checks.yml'), 'utf8'));
        const steps = workflow.jobs['run-tests'].steps;
        const testIndex = steps.findIndex(step => (step.run ?? '').includes('npm run test:unit:coverage --prefix tests'));
        const ratchetIndex = steps.findIndex(step => step.name === 'Check unit test coverage ratchet' && (step.run ?? '').includes('node scripts/check-unit-coverage.js'));
        const uploadStep = steps.find(step => step.name === 'Upload unit coverage summary');

        expect(testIndex).toBeGreaterThanOrEqual(0);
        expect(ratchetIndex).toBeGreaterThan(testIndex);
        expect(uploadStep).toBeDefined();
        expect(uploadStep.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
        expect(uploadStep.with.path).toContain('coverage/unit/coverage-summary.json');
    });
});
