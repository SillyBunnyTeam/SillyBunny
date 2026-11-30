#!/usr/bin/env node

// Local runs and CI runs cover slightly different lines (skipped suites, Bun-dependent tests,
// symlink suites on Windows), so floors are compared with a tolerance and refreshed from the CI artifact.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareCodeUnits, isEntryPoint } from './ratchet-common.js';

export { compareCodeUnits, isEntryPoint };

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(scriptDirectory, '..');

export const BASELINE_VERSION = 2;
const LEGACY_BASELINE_VERSION = 1;
export const DEFAULT_TOLERANCE = 0.25;
// A folder below this size is too noisy to gate alone, so its lines count towards the nearest gated ancestor.
export const MIN_GATED_FOLDER_LINES = 1000;
export const DROP_LABEL = 'coverage-baseline-drop';

export const defaultReportPath = path.join(defaultRepoRoot, 'coverage', 'unit', 'coverage-summary.json');
export const defaultBaselinePath = path.join(scriptDirectory, 'unit-coverage-baseline.json');
const baselineRepoPath = 'scripts/unit-coverage-baseline.json';
const SCRIPT_COMMAND = 'node scripts/check-unit-coverage.js';
const REPORT_PLACEHOLDER = '<path to coverage-summary.json from the CI coverage artifact>';
const TOP_FILE_COUNT = 10;
export const UPDATE_COMMAND = `${SCRIPT_COMMAND} --update-baseline --report ${REPORT_PLACEHOLDER}`;

function toleranceToBasisPoints(tolerance) {
    // Floor after a tiny epsilon so exact two-decimal floats (such as 0.29 * 100) keep their bps while sub-bps values never round up.
    return Math.floor(tolerance * 100 + 1e-9);
}

function toPosix(value) {
    return String(value).replace(/\\/g, '/');
}

export function roundPercent(value) {
    return Math.round(value * 100) / 100;
}

export function computePercent(covered, total) {
    if (!Number.isFinite(total) || total <= 0) {
        return 100;
    }
    return roundPercent((covered / total) * 100);
}

/**
 * Resolves a Jest coverage-summary file key to a POSIX path relative to `repoRoot`.
 * Returns `null` when the path lies outside `repoRoot` or escapes it.
 */
export function normalizeCoverageFilePath(rawPath, repoRoot = defaultRepoRoot) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
        return null;
    }

    const posixRaw = path.posix.normalize(toPosix(rawPath.trim()));
    const trimmedRoot = String(repoRoot).trim();
    const isExplicitRoot = trimmedRoot.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmedRoot);
    const posixRoot = path.posix.normalize(toPosix(isExplicitRoot ? trimmedRoot : path.resolve(trimmedRoot))).replace(/\/+$/, '');
    const isAbsolute = posixRaw.startsWith('/') || /^[a-zA-Z]:\//.test(posixRaw);

    let relative;
    if (isAbsolute) {
        if (posixRaw.startsWith(`${posixRoot}/`)) {
            relative = posixRaw.slice(posixRoot.length + 1);
        } else if (/^[a-zA-Z]:\//.test(posixRaw) && posixRaw.toLowerCase().startsWith(`${posixRoot.toLowerCase()}/`)) {
            // Windows drive-letter casing can differ between Jest and path.resolve().
            relative = posixRaw.slice(posixRoot.length + 1);
        } else {
            return null;
        }
    } else {
        relative = posixRaw.replace(/^\.\//, '');
    }

    const cleaned = path.posix.normalize(relative).replace(/^\/+/, '');
    if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.startsWith('../')) {
        return null;
    }

    return cleaned;
}

export function folderForFile(relativePath) {
    const normalized = toPosix(relativePath).replace(/^\.\//, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length < 2) {
        return null;
    }

    if (parts[0] === 'src') {
        if (parts.length === 2) {
            return 'src/';
        }
        if (parts[1] === 'endpoints' && parts[2] === 'backends' && parts.length >= 4) {
            return 'src/endpoints/backends/';
        }
        return `src/${parts[1]}/`;
    }

    if (parts[0] === 'scripts') {
        return 'scripts/';
    }

    if (parts[0] === 'public') {
        if (parts.length === 2) {
            return 'public/';
        }
        if (parts[1] === 'scripts') {
            if (parts.length === 3) {
                return 'public/scripts/';
            }
            if (parts[2] === 'extensions') {
                if (parts.length === 4) {
                    return 'public/scripts/extensions/';
                }
                return `public/scripts/extensions/${parts[3]}/`;
            }
            return `public/scripts/${parts[2]}/`;
        }
        return `public/${parts[1]}/`;
    }

    return `${parts.slice(0, -1).join('/')}/`;
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function createEmptyBucket() {
    return {
        files: 0,
        coveredFiles: 0,
        lines: { covered: 0, total: 0, pct: 100 },
        statements: { covered: 0, total: 0, pct: 100 },
        functions: { covered: 0, total: 0, pct: 100 },
        branches: { covered: 0, total: 0, pct: 100 },
    };
}

function addMetric(target, source) {
    const covered = Number(source?.covered ?? 0);
    const total = Number(source?.total ?? 0);
    if (Number.isFinite(covered) && covered > 0) {
        target.covered += covered;
    }
    if (Number.isFinite(total) && total > 0) {
        target.total += total;
    }
}

function finalizeBucket(bucket) {
    for (const metric of ['lines', 'statements', 'functions', 'branches']) {
        bucket[metric].pct = computePercent(bucket[metric].covered, bucket[metric].total);
    }
    return bucket;
}

/**
 * Sums a Jest coverage summary into disjoint per-folder buckets (every file belongs to exactly one bucket).
 * Each bucket keeps its per-file line counts so a failing folder can name the files behind the drop.
 */
export function aggregateCoverageSummary(summary, { repoRoot = defaultRepoRoot } = {}) {
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
        throw new Error('Invalid Jest coverage-summary.json payload');
    }

    const buckets = new Map();
    const total = createEmptyBucket();

    for (const [fileKey, entry] of Object.entries(summary)) {
        if (fileKey === 'total' || !entry || typeof entry !== 'object') {
            continue;
        }
        const relativePath = normalizeCoverageFilePath(fileKey, repoRoot);
        if (!relativePath) {
            continue;
        }
        const folder = folderForFile(relativePath);
        if (!folder) {
            continue;
        }

        const bucket = buckets.get(folder) ?? { ...createEmptyBucket(), fileLines: [] };
        bucket.files += 1;
        total.files += 1;
        if (Number(entry.lines?.covered ?? 0) > 0) {
            bucket.coveredFiles += 1;
            total.coveredFiles += 1;
        }
        bucket.fileLines.push({
            file: relativePath,
            covered: Math.max(0, Number(entry.lines?.covered ?? 0)),
            total: Math.max(0, Number(entry.lines?.total ?? 0)),
        });

        for (const metric of ['lines', 'statements', 'functions', 'branches']) {
            addMetric(bucket[metric], entry[metric]);
            addMetric(total[metric], entry[metric]);
        }

        buckets.set(folder, bucket);
    }

    const folders = {};
    for (const folder of [...buckets.keys()].sort(compareCodeUnits)) {
        folders[folder] = finalizeBucket(buckets.get(folder));
    }

    return {
        version: BASELINE_VERSION,
        folders,
        total: finalizeBucket(total),
    };
}

function parentFolder(folder) {
    const parts = folder.split('/').filter(Boolean);
    parts.pop();
    return parts.length > 0 ? `${parts.join('/')}/` : null;
}

/** Returns the folder itself or its nearest ancestor that is in `gated`, or `null` when none is. */
export function findOwningFolder(folder, gated) {
    for (let candidate = folder; candidate; candidate = parentFolder(candidate)) {
        if (gated.has(candidate)) {
            return candidate;
        }
    }
    return null;
}

/**
 * Chooses which folders carry their own floor: the given folders, every bucket of at least
 * MIN_GATED_FOLDER_LINES lines, and any small bucket without a gated ancestor (so no line goes ungated).
 */
export function selectGatedFolders(aggregated, existing = []) {
    const gated = new Set(existing);
    const folders = Object.keys(aggregated.folders).sort(compareCodeUnits);
    for (const folder of folders) {
        if (aggregated.folders[folder].lines.total >= MIN_GATED_FOLDER_LINES) {
            gated.add(folder);
        }
    }
    // Sorted order visits an ancestor before its descendants, so only a real root gets promoted.
    for (const folder of folders) {
        if (!findOwningFolder(folder, gated)) {
            gated.add(folder);
        }
    }
    return gated;
}

/** Sums every bucket into the gated folder that owns it. A gated folder's figure includes its ungated descendants. */
function groupBuckets(aggregated, gated) {
    const groups = new Map();
    for (const [folder, bucket] of Object.entries(aggregated.folders)) {
        const owner = findOwningFolder(folder, gated);
        if (!owner) {
            continue;
        }
        const group = groups.get(owner) ?? { files: 0, coveredFiles: 0, covered: 0, total: 0, fileLines: [] };
        group.files += bucket.files;
        group.coveredFiles += bucket.coveredFiles;
        group.covered += bucket.lines.covered;
        group.total += bucket.lines.total;
        group.fileLines.push(...bucket.fileLines);
        groups.set(owner, group);
    }
    return groups;
}

function topUncoveredFiles(fileLines, limit = TOP_FILE_COUNT) {
    return fileLines
        .map(item => ({ file: item.file, uncovered: Math.max(0, item.total - item.covered), total: item.total }))
        .filter(item => item.uncovered > 0)
        .sort((left, right) => (right.uncovered - left.uncovered) || compareCodeUnits(left.file, right.file))
        .slice(0, limit);
}

function normalizeFraction(covered, total) {
    return total > 0 ? { covered, total } : { covered: 1, total: 1 };
}

// Cross-multiplied integers keep the comparison exact. Both sides are scaled by 10000 so the tolerance stays in basis points.
function isBelowFloor(current, floor, toleranceBps) {
    const left = normalizeFraction(current.covered, current.total);
    const right = normalizeFraction(floor.covered, floor.total);
    return left.covered * right.total * 10000 + toleranceBps * left.total * right.total < right.covered * left.total * 10000;
}

function isLowerThan(current, floor) {
    const left = normalizeFraction(current.covered, current.total);
    const right = normalizeFraction(floor.covered, floor.total);
    return left.covered * right.total < right.covered * left.total;
}

function percentOf(counts) {
    return computePercent(counts.covered, counts.total);
}

function isCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

export function validateBaseline(baseline) {
    const valid = Boolean(
        isPlainObject(baseline)
        && baseline.version === BASELINE_VERSION
        && baseline.metric === 'lines'
        && typeof baseline.tolerance === 'number'
        && Number.isFinite(baseline.tolerance)
        && baseline.tolerance >= 0
        && baseline.tolerance <= 100
        && isPlainObject(baseline.folders)
        && Object.entries(baseline.folders).every(([folder, counts]) => (
            folder.endsWith('/')
            && isPlainObject(counts)
            && isCount(counts.covered)
            && isCount(counts.total)
            && counts.covered <= counts.total
        )),
    );

    if (!valid) {
        throw new Error('Invalid unit coverage baseline');
    }

    return baseline;
}

export function normalizeFolderName(value) {
    const normalized = toPosix(String(value).trim()).replace(/^\.\//, '');
    if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
        throw new Error(`Invalid folder: ${value}`);
    }
    return normalized.endsWith('/') ? normalized : `${normalized}/`;
}

/**
 * Builds a baseline from a coverage report.
 * `previous` keeps already tracked folders tracked. `only` limits the rewrite to the named folders and leaves every other floor as it was.
 */
export function buildBaseline(aggregated, { tolerance = DEFAULT_TOLERANCE, previous = null, only = null } = {}) {
    const previousFolders = previous ? Object.keys(previous.folders) : [];
    const folders = {};

    if (only && only.length > 0) {
        if (!previous) {
            throw new Error('--only needs an existing baseline to update.');
        }
        const selected = selectGatedFolders(aggregated, previousFolders);
        const targets = only.map(normalizeFolderName);
        for (const target of targets) {
            if (!selected.has(target) && !Object.hasOwn(previous.folders, target)) {
                const owner = findOwningFolder(target, selected);
                const hint = owner ? ` Its lines are gated as part of ${owner}; use --only ${owner}.` : '';
                throw new Error(`${target} is not a gated folder (fewer than ${MIN_GATED_FOLDER_LINES} lines or absent from the report).${hint}`);
            }
        }
        const keys = new Set([...previousFolders, ...targets.filter(target => selected.has(target))]);
        const groups = groupBuckets(aggregated, keys);
        Object.assign(folders, previous.folders);
        for (const target of targets) {
            const group = groups.get(target);
            if (group) {
                folders[target] = { covered: group.covered, total: group.total };
            } else {
                delete folders[target];
            }
        }
    } else {
        const keys = selectGatedFolders(aggregated, previousFolders);
        const groups = groupBuckets(aggregated, keys);
        for (const [folder, group] of groups) {
            folders[folder] = { covered: group.covered, total: group.total };
        }
    }

    const sorted = {};
    for (const folder of Object.keys(folders).sort(compareCodeUnits)) {
        sorted[folder] = folders[folder];
    }

    return {
        version: BASELINE_VERSION,
        metric: 'lines',
        tolerance,
        folders: sorted,
    };
}

/** Writes one folder per line so a baseline refresh stays a readable diff. */
export function serializeBaseline(baseline) {
    const rows = Object.keys(baseline.folders).sort(compareCodeUnits).map((folder) => {
        const { covered, total } = baseline.folders[folder];
        return `        ${JSON.stringify(folder)}: { "covered": ${covered}, "total": ${total} }`;
    });
    const folderBlock = rows.length > 0 ? `{\n${rows.join(',\n')}\n    }` : '{}';
    return `{\n    "version": ${baseline.version},\n    "metric": ${JSON.stringify(baseline.metric)},\n    "tolerance": ${JSON.stringify(baseline.tolerance)},\n    "folders": ${folderBlock}\n}\n`;
}

function exactPercentDifference(current, floor) {
    const left = normalizeFraction(current.covered, current.total);
    const right = normalizeFraction(floor.covered, floor.total);
    return (left.covered / left.total - right.covered / right.total) * 100;
}

function makeRow(folder, group, floor, status, extra = {}) {
    const current = group ? { covered: group.covered, total: group.total } : null;
    const currentPct = current ? percentOf(current) : null;
    const floorPct = floor ? percentOf(floor) : null;
    return {
        folder,
        files: group?.files ?? 0,
        coveredFiles: group?.coveredFiles ?? 0,
        coveredLines: current?.covered ?? 0,
        totalLines: current?.total ?? 0,
        baseline: floorPct,
        baselineLines: floor ? { covered: floor.covered, total: floor.total } : null,
        current: currentPct,
        delta: current && floor ? roundPercent(exactPercentDifference(current, floor)) + 0 : null,
        status,
        ...extra,
    };
}

export function compareToBaseline(aggregated, baseline, { tolerance } = {}) {
    validateBaseline(baseline);
    const effectiveTolerance = tolerance === undefined ? baseline.tolerance : tolerance;
    if (!Number.isFinite(effectiveTolerance) || effectiveTolerance < 0 || effectiveTolerance > 100) {
        throw new Error(`Invalid coverage tolerance: ${effectiveTolerance}`);
    }
    const toleranceBps = toleranceToBasisPoints(effectiveTolerance);

    const baselineFolders = Object.keys(baseline.folders);
    const gatedGroups = groupBuckets(aggregated, new Set(baselineFolders));
    const selected = selectGatedFolders(aggregated, baselineFolders);
    const newFolders = [...selected].filter(folder => !Object.hasOwn(baseline.folders, folder));
    const newGroups = groupBuckets(aggregated, selected);

    const rows = [];
    const drops = [];
    const improvements = [];
    const missing = [];
    const added = [];

    for (const folder of [...baselineFolders, ...newFolders].sort(compareCodeUnits)) {
        if (Object.hasOwn(baseline.folders, folder)) {
            const floor = baseline.folders[folder];
            const group = gatedGroups.get(folder);
            if (!group) {
                const row = makeRow(folder, null, floor, 'MISSING');
                rows.push(row);
                missing.push(row);
                continue;
            }

            const current = { covered: group.covered, total: group.total };
            let status = 'OK';
            if (isBelowFloor(current, floor, toleranceBps)) {
                status = 'DROP';
            } else if (isLowerThan(floor, current)) {
                status = 'UP';
            }
            const row = makeRow(folder, group, floor, status);
            if (status === 'DROP') {
                row.topFiles = topUncoveredFiles(group.fileLines);
                drops.push(row);
            } else if (status === 'UP') {
                improvements.push(row);
            }
            rows.push(row);
            continue;
        }

        const group = newGroups.get(folder);
        const parent = findOwningFolder(parentFolder(folder) ?? '', new Set(baselineFolders));
        if (!parent) {
            const row = makeRow(folder, group, null, 'NEW');
            rows.push(row);
            added.push(row);
            continue;
        }

        const parentFloor = baseline.folders[parent];
        const current = { covered: group.covered, total: group.total };
        if (isBelowFloor(current, parentFloor, toleranceBps)) {
            const row = makeRow(folder, group, parentFloor, 'DROP', { floorFolder: parent, topFiles: topUncoveredFiles(group.fileLines) });
            rows.push(row);
            drops.push(row);
        } else {
            const row = makeRow(folder, group, null, 'NEW', { floorFolder: parent, floor: percentOf(parentFloor) });
            rows.push(row);
            added.push(row);
        }
    }

    return {
        ok: drops.length === 0 && missing.length === 0,
        tolerance: effectiveTolerance,
        rows,
        drops,
        improvements,
        missing,
        added,
        total: aggregated.total,
    };
}

/** Lists the folders whose floor `next` removes or lowers compared with `previous` (both must be valid current-format baselines). */
export function findBaselineDrops(previous, next) {
    validateBaseline(previous);
    validateBaseline(next);
    const regressions = [];

    for (const [folder, before] of Object.entries(previous.folders)) {
        if (!Object.hasOwn(next.folders, folder)) {
            regressions.push({ folder, before: percentOf(before), after: null, missing: true });
            continue;
        }
        const after = next.folders[folder];
        if (isLowerThan(after, before)) {
            regressions.push({ folder, before: percentOf(before), after: percentOf(after), missing: false });
        }
    }

    return regressions;
}

/**
 * Compares a candidate baseline with the base branch's baseline without any coverage run.
 * Floors that cannot be compared (no base file, legacy percent format, invalid base) are skipped with a note.
 */
export function guardBaseline(base, candidate) {
    validateBaseline(candidate);

    if (base === null || base === undefined) {
        return { ok: true, skipped: 'The base branch has no unit coverage baseline.', problems: [] };
    }
    if (isPlainObject(base) && base.version === LEGACY_BASELINE_VERSION) {
        return { ok: true, skipped: 'The base branch baseline uses the legacy percent format, so its floors are not comparable.', problems: [] };
    }
    try {
        validateBaseline(base);
    } catch {
        return { ok: true, skipped: 'The base branch baseline is not a valid unit coverage baseline.', problems: [] };
    }

    const problems = [];
    if (candidate.tolerance > base.tolerance) {
        problems.push({ type: 'tolerance', before: base.tolerance, after: candidate.tolerance });
    }
    for (const item of findBaselineDrops(base, candidate)) {
        problems.push({ type: item.missing ? 'removed' : 'lowered', folder: item.folder, before: item.before, after: item.after });
    }

    return { ok: problems.length === 0, skipped: null, problems };
}

export function formatGuardReport(result) {
    if (result.skipped) {
        return `Baseline guard skipped: ${result.skipped}`;
    }
    if (result.ok) {
        return 'Baseline guard passed: no floor was lowered or removed and the tolerance did not rise.';
    }
    const lines = ['Baseline guard failed:'];
    for (const problem of result.problems) {
        if (problem.type === 'tolerance') {
            lines.push(`[TOLERANCE] raised from ${problem.before} to ${problem.after} percentage points`);
        } else if (problem.type === 'removed') {
            lines.push(`[REMOVED] ${problem.folder}: ${formatPct(problem.before)} floor removed`);
        } else {
            lines.push(`[LOWERED] ${problem.folder}: ${formatPct(problem.before)} -> ${formatPct(problem.after)}`);
        }
    }
    lines.push(`Lowering the baseline on purpose needs the \`${DROP_LABEL}\` label on the pull request.`);
    return lines.join('\n');
}

function formatPct(value) {
    return value === null ? '-' : `${value.toFixed(2)}%`;
}

function formatDelta(value) {
    if (value === null) {
        return '-';
    }
    const sign = value > 0 ? '+' : '';
    return `${sign}${value.toFixed(2)}%`;
}

function onlyArguments(folders) {
    return folders.map(folder => ` --only ${folder}`).join('');
}

export function buildRefreshCommand(folders = [], { allowDrop = false } = {}) {
    return `${UPDATE_COMMAND}${allowDrop ? ' --allow-drop' : ''}${onlyArguments(folders)}`;
}

function describeDrop(item, tolerance) {
    const scope = item.floorFolder ? ` (new folder, held to the floor of ${item.floorFolder})` : '';
    return `${item.folder}${scope}: ${formatPct(item.current)} < ${formatPct(item.baseline)} floor, ${formatDelta(item.delta)} with ${tolerance} pt tolerance (${item.coveredLines}/${item.totalLines} lines)`;
}

function dropGuidance(comparison) {
    const folders = [...comparison.drops, ...comparison.missing].map(item => item.folder);
    return [
        'If the drop is intended:',
        '  1. Download coverage-summary.json from the coverage artifact of this CI run.',
        `  2. Run: ${buildRefreshCommand(folders, { allowDrop: true })}`,
        `  3. Commit ${baselineRepoPath} and add the \`${DROP_LABEL}\` label to the pull request.`,
    ];
}

function addedGuidance(comparison) {
    const folders = comparison.added.map(item => item.folder);
    return `New folder(s) not in the baseline: ${folders.join(', ')}. Track them with: ${buildRefreshCommand(folders)}`;
}

export function formatConsoleReport(comparison) {
    const folderWidth = Math.max('Folder'.length, ...comparison.rows.map(row => row.folder.length), 'Total'.length);
    const lines = [
        `${'Folder'.padEnd(folderWidth)}  ${'Lines'.padStart(15)}  ${'Baseline'.padStart(8)}  ${'Current'.padStart(8)}  ${'Delta'.padStart(8)}  Status`,
        `${'-'.repeat(folderWidth)}  ${'-'.repeat(15)}  ${'-'.repeat(8)}  ${'-'.repeat(8)}  ${'-'.repeat(8)}  ------`,
    ];

    for (const row of comparison.rows) {
        const lineCounts = row.status === 'MISSING' ? '-' : `${row.coveredLines}/${row.totalLines}`;
        lines.push(
            `${row.folder.padEnd(folderWidth)}  ${lineCounts.padStart(15)}  ${formatPct(row.baseline).padStart(8)}  ${formatPct(row.current).padStart(8)}  ${formatDelta(row.delta).padStart(8)}  ${row.status}`,
        );
    }

    const totalCounts = `${comparison.total.lines.covered}/${comparison.total.lines.total}`;
    lines.push(
        `${'-'.repeat(folderWidth)}  ${'-'.repeat(15)}  ${'-'.repeat(8)}  ${'-'.repeat(8)}  ${'-'.repeat(8)}  ------`,
        `${'Total'.padEnd(folderWidth)}  ${totalCounts.padStart(15)}  ${'-'.padStart(8)}  ${formatPct(comparison.total.lines.pct).padStart(8)}  ${'-'.padStart(8)}  ${comparison.ok ? 'PASS' : 'FAIL'}`,
        '',
        `Tolerance: ${comparison.tolerance} percentage points per folder. Folders under ${MIN_GATED_FOLDER_LINES} lines count towards their nearest tracked parent folder.`,
    );

    if (comparison.drops.length > 0 || comparison.missing.length > 0) {
        lines.push('');
        for (const item of comparison.drops) {
            lines.push(`[DROP] ${describeDrop(item, comparison.tolerance)}`);
            if (item.topFiles.length > 0) {
                lines.push('  Files with the most uncovered lines in this folder:');
                for (const file of item.topFiles) {
                    lines.push(`    ${file.file}: ${file.uncovered} of ${file.total} lines uncovered`);
                }
            }
        }
        for (const item of comparison.missing) {
            lines.push(`[MISSING] ${item.folder}: tracked in baseline (${formatPct(item.baseline)}) but absent from coverage report`);
        }
        lines.push('');
        lines.push(...dropGuidance(comparison));
    } else if (comparison.improvements.length > 0) {
        lines.push('');
        lines.push(`Coverage passed (${comparison.improvements.length} folder(s) improved, ${comparison.added.length} new folder(s)). Raise the baseline deliberately with: ${buildRefreshCommand(comparison.improvements.map(item => item.folder))}`);
    } else if (comparison.added.length === 0) {
        lines.push('');
        lines.push('Unit coverage matches the baseline across all folders.');
    }

    if (comparison.added.length > 0) {
        lines.push('');
        lines.push(addedGuidance(comparison));
    }

    return lines.join('\n');
}

export function formatMarkdownSummary(comparison) {
    const lines = [
        '### Unit Test Coverage (Per-Folder Ratchet)',
        '',
        '| Folder | Lines | Baseline | Current | Delta | Status |',
        '|---|---:|---:|---:|---:|---|',
    ];

    for (const row of comparison.rows) {
        const lineCounts = row.status === 'MISSING' ? '-' : `${row.coveredLines} / ${row.totalLines}`;
        lines.push(`| \`${row.folder}\` | ${lineCounts} | ${formatPct(row.baseline)} | ${formatPct(row.current)} | ${formatDelta(row.delta)} | ${row.status} |`);
    }

    lines.push(
        `| **Total** | **${comparison.total.lines.covered} / ${comparison.total.lines.total}** | - | **${formatPct(comparison.total.lines.pct)}** | - | **${comparison.ok ? 'PASS' : 'FAIL'}** |`,
        '',
        `Tolerance: ${comparison.tolerance} percentage points per folder.`,
        '',
    );

    if (!comparison.ok) {
        lines.push('**Coverage ratchet failed:**');
        for (const item of comparison.drops) {
            lines.push(`- \`${describeDrop(item, comparison.tolerance)}\``);
            for (const file of item.topFiles) {
                lines.push(`  - \`${file.file}\`: ${file.uncovered} of ${file.total} lines uncovered`);
            }
        }
        for (const item of comparison.missing) {
            lines.push(`- \`${item.folder}\` is in the baseline (${formatPct(item.baseline)}) but missing from the coverage report.`);
        }
        lines.push('', ...dropGuidance(comparison).map(line => line.replace(/^ {2}(\d\.)/, '$1')));
    } else if (comparison.improvements.length > 0) {
        lines.push(`Coverage ratchet passed (${comparison.improvements.length} folder(s) improved, ${comparison.added.length} new folder(s)). To raise the baseline on purpose, run \`${buildRefreshCommand(comparison.improvements.map(item => item.folder))}\`.`);
    } else {
        lines.push('Coverage ratchet passed (all folders match the baseline).');
    }

    if (comparison.added.length > 0) {
        lines.push('', addedGuidance(comparison));
    }

    return lines.join('\n');
}

export function formatUsage() {
    return `Usage: node scripts/check-unit-coverage.js [options]

Compares per-folder Jest V8 unit-test line coverage against ${baselineRepoPath}.
Folders under ${MIN_GATED_FOLDER_LINES} lines are gated as part of their nearest tracked parent folder.

Options:
  --report <path>          Path to Jest coverage-summary.json (also the CI artifact for a refresh).
  --baseline <path>        Path to the unit coverage baseline JSON.
  --root <path>            Repository root used to normalize coverage paths.
  --tolerance <pct>        Allowed drop below a floor in percentage points (0 to 100).
                           Overrides the baseline's tolerance for this run. On refresh it replaces it.
  --update-baseline        Write the current per-folder line counts as the new baseline.
  --only <folder>          With --update-baseline: rewrite only this folder. Repeatable.
  --allow-drop             Permit lowering or removing floors with --update-baseline.
  --guard-baseline <path>  Compare the baseline with the base branch's baseline JSON. No coverage run.
  --base-ref <git-ref>     Like --guard-baseline, but read the base baseline with git show.
  --summary-file <path>    Append the Markdown summary to this file.
  --json                   Print comparison output as JSON.
  --markdown               Print comparison output as Markdown.
  -h, --help               Show this help.`;
}

export function parseArguments(argumentsList) {
    const options = {
        help: false,
        json: false,
        markdown: false,
        updateBaseline: false,
        allowDrop: false,
        only: [],
    };
    const pathOptions = {
        '--report': 'report',
        '--baseline': 'baseline',
        '--root': 'root',
        '--summary-file': 'summaryFile',
        '--guard-baseline': 'guardBaseline',
    };
    const readValue = (argument, index) => {
        const value = argumentsList[index];
        if (!value || value.startsWith('--')) {
            throw new Error(`Missing value for ${argument}`);
        }
        return value;
    };

    for (let index = 0; index < argumentsList.length; index++) {
        const argument = argumentsList[index];
        if (argument === '-h' || argument === '--help') {
            options.help = true;
            return options;
        } else if (argument === '--json') {
            options.json = true;
        } else if (argument === '--markdown') {
            options.markdown = true;
        } else if (argument === '--update-baseline') {
            options.updateBaseline = true;
        } else if (argument === '--allow-drop') {
            options.allowDrop = true;
        } else if (Object.hasOwn(pathOptions, argument)) {
            options[pathOptions[argument]] = path.resolve(readValue(argument, ++index));
        } else if (argument === '--only') {
            options.only.push(normalizeFolderName(readValue(argument, ++index)));
        } else if (argument === '--base-ref') {
            const value = readValue(argument, ++index);
            if (value.startsWith('-')) {
                throw new Error(`Invalid value for --base-ref: ${value}`);
            }
            options.baseRef = value;
        } else if (argument === '--tolerance') {
            const value = readValue(argument, ++index);
            const parsed = Number(value);
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
                throw new Error(`Invalid value for --tolerance: ${value}`);
            }
            options.tolerance = parsed;
        } else {
            throw new Error(`Unknown argument: ${argument}`);
        }
    }

    if (options.guardBaseline && options.baseRef) {
        throw new Error('Use either --guard-baseline or --base-ref, not both.');
    }
    if (options.only.length > 0 && !options.updateBaseline) {
        throw new Error('--only needs --update-baseline.');
    }

    return options;
}

function appendStepSummary(summaryPath, markdown) {
    if (!summaryPath) {
        return;
    }
    fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
    fs.appendFileSync(summaryPath, `${markdown}\n\n`, 'utf8');
}

function readJson(filePath) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readBaseBaseline(options, repoRoot) {
    if (options.guardBaseline) {
        if (!fs.existsSync(options.guardBaseline)) {
            throw new Error(`Base baseline not found at ${options.guardBaseline}.`);
        }
        return readJson(options.guardBaseline);
    }

    const git = (gitArguments) => spawnSync('git', gitArguments, { cwd: repoRoot, encoding: 'utf8' });
    const reference = `${options.baseRef}^{commit}`;
    if (git(['rev-parse', '--verify', '--quiet', reference]).status !== 0) {
        throw new Error(`Base ref ${options.baseRef} was not found. Fetch it before running the guard.`);
    }
    const spec = `${options.baseRef}:${baselineRepoPath}`;
    if (git(['cat-file', '-e', spec]).status !== 0) {
        return null;
    }
    const shown = git(['show', spec]);
    if (shown.status !== 0) {
        throw new Error(`git show ${spec} failed: ${shown.stderr.trim()}`);
    }
    return JSON.parse(shown.stdout);
}

function runGuard(options, repoRoot, baselinePath) {
    if (!fs.existsSync(baselinePath)) {
        throw new Error(`Unit coverage baseline not found at ${baselinePath}.`);
    }
    const result = guardBaseline(readBaseBaseline(options, repoRoot), readJson(baselinePath));
    const report = formatGuardReport(result);
    if (result.ok) {
        console.log(report);
    } else {
        console.error(report);
        process.exitCode = 1;
    }
}

function readPreviousBaseline(baselinePath) {
    if (!fs.existsSync(baselinePath)) {
        return { previous: null, legacy: false };
    }
    const raw = readJson(baselinePath);
    if (isPlainObject(raw) && raw.version === LEGACY_BASELINE_VERSION) {
        return { previous: null, legacy: true };
    }
    return { previous: validateBaseline(raw), legacy: false };
}

function runUpdate(options, aggregated, repoRoot, baselinePath) {
    const { previous, legacy } = readPreviousBaseline(baselinePath);
    const tolerance = options.tolerance ?? previous?.tolerance ?? DEFAULT_TOLERANCE;
    const nextBaseline = buildBaseline(aggregated, { tolerance, previous, only: options.only });

    if (!options.allowDrop && previous) {
        const regressions = findBaselineDrops(previous, nextBaseline);
        if (regressions.length > 0) {
            for (const item of regressions) {
                if (item.missing) {
                    console.error(`[MISSING] ${item.folder}: ${formatPct(item.before)} -> removed`);
                } else {
                    console.error(`[DROP] ${item.folder}: ${formatPct(item.before)} -> ${formatPct(item.after)}`);
                }
            }
            console.error(`Baseline was not written. Fix the coverage drop, or pass --allow-drop and add the \`${DROP_LABEL}\` label when lowering the floor on purpose.`);
            process.exitCode = 1;
            return;
        }
    }

    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, serializeBaseline(nextBaseline), 'utf8');
    console.log(`Wrote ${toPosix(path.relative(repoRoot, baselinePath))} (${Object.keys(nextBaseline.folders).length} folders, tolerance ${tolerance} pt, total ${aggregated.total.lines.pct.toFixed(2)}%).`);
    if (legacy) {
        console.log('The previous baseline used the legacy percent format, so no floor comparison was made.');
    }
    if (previous) {
        for (const folder of Object.keys(nextBaseline.folders).filter(name => !Object.hasOwn(previous.folders, name))) {
            const parent = findOwningFolder(parentFolder(folder) ?? '', new Set(Object.keys(previous.folders)));
            if (parent) {
                console.log(`${folder} is tracked now, so its lines no longer count towards ${parent}. Refresh it too with --only ${parent}.`);
            }
        }
    }
}

function runCli() {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) {
        console.log(formatUsage());
        return;
    }
    const repoRoot = options.root ?? defaultRepoRoot;
    const reportPath = options.report ?? (options.root ? path.join(repoRoot, 'coverage', 'unit', 'coverage-summary.json') : defaultReportPath);
    const baselinePath = options.baseline ?? (options.root ? path.join(repoRoot, 'scripts', 'unit-coverage-baseline.json') : defaultBaselinePath);

    if (options.guardBaseline || options.baseRef) {
        runGuard(options, repoRoot, baselinePath);
        return;
    }

    if (!fs.existsSync(reportPath)) {
        throw new Error(`Coverage summary not found at ${reportPath}. Run unit tests with --coverage --coverageProvider=v8 --coverageReporters=json-summary first.`);
    }

    const summary = readJson(reportPath);
    const aggregated = aggregateCoverageSummary(summary, { repoRoot });
    if (Object.keys(aggregated.folders).length === 0) {
        throw new Error(`No source files under ${repoRoot} were found in ${reportPath}.`);
    }

    if (options.updateBaseline) {
        runUpdate(options, aggregated, repoRoot, baselinePath);
        return;
    }

    if (!fs.existsSync(baselinePath)) {
        throw new Error(`Unit coverage baseline not found at ${baselinePath}. Create it with: ${UPDATE_COMMAND}`);
    }

    const rawBaseline = readJson(baselinePath);
    if (isPlainObject(rawBaseline) && rawBaseline.version === LEGACY_BASELINE_VERSION) {
        throw new Error(`The baseline at ${baselinePath} uses the legacy percent format. Regenerate it with: ${UPDATE_COMMAND}`);
    }
    const comparison = compareToBaseline(aggregated, rawBaseline, { tolerance: options.tolerance });

    if (options.json) {
        console.log(JSON.stringify(comparison, null, 4));
    } else if (options.markdown) {
        console.log(formatMarkdownSummary(comparison));
    } else {
        console.log(formatConsoleReport(comparison));
    }

    const summaryTarget = options.summaryFile ?? process.env.GITHUB_STEP_SUMMARY;
    if (summaryTarget) {
        appendStepSummary(summaryTarget, formatMarkdownSummary(comparison));
    }

    if (!comparison.ok) {
        process.exitCode = 1;
    }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
    try {
        runCli();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
