import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import diffSequencesModule from 'diff-sequences';

export const BASELINE_PATH = 'tests/support/fixtures/upstream-marker-baseline.json';

/** The record of the SillyTavern commit that the last sync merged. A sync moves it, so the check has one source for it. */
export const UPSTREAM_RECORD_PATH = 'tests/support/fixtures/source-size-ceilings.json';

/** Lines of unchanged text around a change, as in git's default hunk: changes up to twice this many unchanged lines apart are one block. */
const CONTEXT_LINES = 3;

/**
 * A comment in any syntax of the repository's files (`//`, a block comment, `#`, `<!--`, `REM`, `::`) that starts with
 * the marker. A marker in a string or in code does not count. "SillyBunny divergence:" is the older spelling of 95 reviewed markers.
 */
const MARKER = /(?:\/\/|\/\*|<!--|#|\bREM\b|::|^\s*\*)\s*(?:\*\s*)?SillyBunny(?: divergence(?: from upstream)?)?:/;

/** The package is CommonJS, and a native ES module import gets its `module.exports` as the default. */
const diffSequences = diffSequencesModule.default ?? diffSequencesModule;

const EXCERPT_LENGTH = 70;
const KEY_LENGTH = 12;

/**
 * One changed block of a file: the lines that SillyBunny removed from or added to the upstream file, with the changes that
 * are up to six unchanged lines apart (git's hunk with three lines of context) taken as one.
 * @typedef {{ file: string, line: number, key: string, marked: boolean, excerpt: string }} Block
 */

const clean = (/** @type {string} */ line) => line.replace(/\r$/, '');

export const isMarkerLine = (/** @type {string} */ line) => MARKER.test(line);

const isBlank = (/** @type {string} */ line) => /^[ \t\v\f]*$/.test(line);

/** Git's `--ignore-all-space`: two lines that differ in whitespace alone are the same line. */
const withoutSpace = (/** @type {string} */ line) => line.replace(/[ \t\v\f]+/g, '');

/** The lines of a text without their line break, with the number of each, and without the blank ones, which no change counts. */
const textLines = (/** @type {string} */ text) => text.split('\n')
    .map((raw, index) => ({ text: raw.replace(/\r$/, ''), number: index + 1 }))
    .filter(line => !isBlank(line.text))
    .map(line => ({ ...line, bare: withoutSpace(line.text) }));

/**
 * The lines that two sequences have in common, as runs of `[start in a, start in b, length]` in order: patience diff.
 * Lines that occur once on each side anchor the alignment (the longest run of them that keeps their order), and the text
 * between two anchors is aligned the same way again. Where no line is unique (a run of equal braces or filler), Myers'
 * algorithm from `diff-sequences` aligns the text. It is close to the alignment of git's `patience` and `histogram`, and
 * does not change with the git version.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {[number, number, number][]}
 */
function commonRuns(a, b) {
    /** @type {[number, number, number][]} */
    const runs = [];
    const add = (/** @type {number} */ i, /** @type {number} */ j, /** @type {number} */ length) => {
        const last = runs.at(-1);
        if (last && last[0] + last[2] === i && last[1] + last[2] === j) {
            last[2] += length;
        } else if (length > 0) {
            runs.push([i, j, length]);
        }
    };

    const align = (/** @type {number} */ aLow, /** @type {number} */ aHigh, /** @type {number} */ bLow, /** @type {number} */ bHigh) => {
        let head = 0;
        while (aLow + head < aHigh && bLow + head < bHigh && a[aLow + head] === b[bLow + head]) {
            head++;
        }
        add(aLow, bLow, head);
        aLow += head;
        bLow += head;
        let tail = 0;
        while (aHigh - tail > aLow && bHigh - tail > bLow && a[aHigh - 1 - tail] === b[bHigh - 1 - tail]) {
            tail++;
        }
        anchor(aLow, aHigh - tail, bLow, bHigh - tail);
        add(aHigh - tail, bHigh - tail, tail);
    };

    const anchor = (/** @type {number} */ aLow, /** @type {number} */ aHigh, /** @type {number} */ bLow, /** @type {number} */ bHigh) => {
        if (aLow === aHigh || bLow === bHigh) {
            return;
        }
        /** @type {Map<string, { aCount: number, bCount: number, aAt: number, bAt: number }>} */
        const seen = new Map();
        for (let i = aLow; i < aHigh; i++) {
            const entry = seen.get(a[i]) ?? { aCount: 0, bCount: 0, aAt: i, bAt: -1 };
            entry.aCount++;
            seen.set(a[i], entry);
        }
        for (let j = bLow; j < bHigh; j++) {
            const entry = seen.get(b[j]);
            if (entry) {
                entry.bCount++;
                entry.bAt = j;
            }
        }
        const pairs = [...seen.values()].filter(entry => entry.aCount === 1 && entry.bCount === 1).sort((x, y) => x.aAt - y.aAt);
        if (pairs.length === 0) {
            diffSequences(aHigh - aLow, bHigh - bLow, (i, j) => a[aLow + i] === b[bLow + j], (length, i, j) => add(aLow + i, bLow + j, length));
            return;
        }
        // The longest increasing run of `bAt` among the pairs, by patience sorting.
        /** @type {number[]} */
        const tops = [];
        const previous = new Array(pairs.length).fill(-1);
        pairs.forEach((pair, index) => {
            let low = 0;
            let high = tops.length;
            while (low < high) {
                const middle = (low + high) >> 1;
                if (pairs[tops[middle]].bAt < pair.bAt) {
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }
            previous[index] = low > 0 ? tops[low - 1] : -1;
            tops[low] = index;
        });
        /** @type {typeof pairs} */
        const anchors = [];
        for (let index = tops.at(-1) ?? -1; index !== -1; index = previous[index]) {
            anchors.unshift(pairs[index]);
        }
        let aAt = aLow;
        let bAt = bLow;
        for (const pair of anchors) {
            align(aAt, pair.aAt, bAt, pair.bAt);
            add(pair.aAt, pair.bAt, 1);
            aAt = pair.aAt + 1;
            bAt = pair.bAt + 1;
        }
        align(aAt, aHigh, bAt, bHigh);
    };

    align(0, a.length, 0, b.length);
    return runs;
}

/**
 * The blocks of one file, from the text of SillyTavern's copy and the text of ours. The lines are aligned by `commonRuns`
 * and not by git, because the output of git's diff for the same two texts differs between git versions (histogram aligned
 * a closing brace another way between 2.53 and 2.56), so a block got another key on a runner with another git.
 * Whitespace inside a line and blank lines do not count, so a change of either alone is no block.
 * @param {string} file
 * @param {string} upstreamText
 * @param {string} ourText
 * @returns {Block[]}
 */
export function blocksOfFile(file, upstreamText, ourText) {
    const before = textLines(upstreamText);
    const after = textLines(ourText);
    /** @type {{ removed: typeof before, added: typeof after, afterIndex: number, unchangedAfter: number }[]} */
    const changes = [];
    let beforeAt = 0;
    let afterAt = 0;
    for (const [beforeStart, afterStart, length] of [...commonRuns(before.map(line => line.bare), after.map(line => line.bare)), [before.length, after.length, 0]]) {
        if (beforeStart > beforeAt || afterStart > afterAt) {
            changes.push({ removed: before.slice(beforeAt, beforeStart), added: after.slice(afterAt, afterStart), afterIndex: afterAt, unchangedAfter: length });
        } else if (changes.length > 0) {
            changes[changes.length - 1].unchangedAfter += length;
        }
        beforeAt = beforeStart + length;
        afterAt = afterStart + length;
    }

    /** @type {Block[]} */
    const blocks = [];
    const seen = new Map();
    for (let from = 0; from < changes.length;) {
        let to = from;
        while (to + 1 < changes.length && changes[to].unchangedAfter <= 2 * CONTEXT_LINES) {
            to++;
        }
        const group = changes.slice(from, to + 1);
        from = to + 1;
        const removed = group.flatMap(change => change.removed);
        const added = group.flatMap(change => change.added);
        // Sorted, so that the key follows the text of the change and not the order of its lines.
        const hash = createHash('sha1').update(JSON.stringify([removed.map(line => line.text.trim()).sort(), added.map(line => line.text.trim()).sort()])).digest('hex').slice(0, KEY_LENGTH);
        const identity = `${file}\0${hash}`;
        const count = (seen.get(identity) ?? 0) + 1;
        seen.set(identity, count);
        const first = added[0];
        const excerpt = first === undefined ? `- ${removed[0].text.trim()}` : first.text.trim();
        // A block that only removes lines is placed at the line of ours that follows the removal.
        const line = first?.number ?? after[group[0].afterIndex]?.number ?? (after.at(-1)?.number ?? 0) + 1;
        blocks.push({ file, line, key: count === 1 ? hash : `${hash}~${count}`, marked: added.some(item => isMarkerLine(item.text)), excerpt: excerpt.slice(0, EXCERPT_LENGTH) });
    }
    return blocks;
}

/** @param {string} repoRoot @param {string} commit */
export function hasCommit(repoRoot, commit) {
    try {
        execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${commit}^{commit}`], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

/**
 * The contents of files at a commit, from one `git cat-file --batch`.
 * @param {string} repoRoot
 * @param {string} commit
 * @param {string[]} files
 * @returns {string[]}
 */
function readFilesAt(repoRoot, commit, files) {
    const output = execFileSync('git', ['-C', repoRoot, 'cat-file', '--batch'], { input: files.map(file => `${commit}:${file}\n`).join(''), maxBuffer: 1 << 30 });
    let at = 0;
    return files.map((file) => {
        const end = output.indexOf('\n', at);
        const [, type, size] = output.toString('latin1', at, end).split(' ');
        if (type !== 'blob') {
            throw new Error(`${commit}:${file} is not a file of the SillyTavern commit`);
        }
        at = end + 1 + Number(size) + 1;
        return output.toString('utf8', end + 1, at - 1);
    });
}

/**
 * The blocks of every file that the working tree changed from SillyTavern's copy at `commit`. Git lists the files, and
 * `blocksOfFile` finds the blocks, so that the keys do not depend on the git version. Git compares the working tree with
 * the commit after its line-ending conversion, so a Windows checkout does not differ in every line, and a change of
 * whitespace or of blank lines alone is not a block. A file that SillyBunny deleted or added is not compared. A file that
 * SillyBunny moved is compared when `movedFrom` names it, with its copy at the old path; its blocks carry the new path.
 * The table is explicit because git's rename detection loses a file that SillyBunny changed in more than half of its lines.
 * @param {string} repoRoot
 * @param {string} commit
 * @param {string[]} exemptPatterns Glob patterns of the files that are not compared.
 * @param {Record<string, string>} [movedFrom] The path in the tree of each moved file, with its path at `commit`.
 * @returns {Block[]}
 */
export function listBlocks(repoRoot, commit, exemptPatterns, movedFrom = {}) {
    const modified = execFileSync('git', [
        '-C', repoRoot, '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--diff-filter=M', commit,
        '--', '.', ...exemptPatterns.map(pattern => `:(exclude,glob)${pattern}`),
    ], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').map(clean).filter(Boolean);
    const files = [...modified.map(file => [file, file]), ...Object.entries(movedFrom)];
    const upstreamTexts = readFilesAt(repoRoot, commit, files.map(([, upstreamFile]) => upstreamFile));
    return files.flatMap(([file], index) => {
        const ourText = fs.readFileSync(path.join(repoRoot, file), 'utf8');
        return upstreamTexts[index].includes('\0') || ourText.includes('\0') ? [] : blocksOfFile(file, upstreamTexts[index], ourText);
    });
}

/** @param {string} repoRoot @param {string} commit @returns {string[]} The files that differ from the commit, before the exemptions. */
export function listChangedFiles(repoRoot, commit) {
    return execFileSync('git', ['-C', repoRoot, '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--diff-filter=M', commit], { encoding: 'utf8', maxBuffer: 1 << 26 })
        .split('\n').map(clean).filter(Boolean);
}

/**
 * @typedef {{ upstreamCommit: string, exempt: Record<string, string>, movedFrom: Record<string, string>, unmarked: Record<string, Record<string, string>> }} Baseline
 */

/** @param {string} repoRoot @returns {Baseline} */
export function readBaseline(repoRoot) {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, BASELINE_PATH), 'utf8'));
}

/** @param {string} repoRoot @returns {string} */
export function readUpstreamCommit(repoRoot) {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, UPSTREAM_RECORD_PATH), 'utf8')).upstream.commit;
}

/** @param {Block[]} blocks @returns {Record<string, Record<string, string>>} The unmarked blocks, by file and key, in the order of the file. */
function unmarkedByFile(blocks) {
    /** @type {Record<string, Record<string, string>>} */
    const byFile = {};
    for (const block of blocks.filter(item => !item.marked)) {
        (byFile[block.file] ??= {})[block.key] = block.excerpt;
    }
    return Object.fromEntries(Object.entries(byFile).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The baseline for the tree as it is.
 * @param {Block[]} blocks
 * @param {{ upstreamCommit: string, exempt: Record<string, string>, movedFrom: Record<string, string> }} record
 * @returns {Baseline}
 */
export function buildBaseline(blocks, { upstreamCommit, exempt, movedFrom }) {
    return { upstreamCommit, exempt, movedFrom, unmarked: unmarkedByFile(blocks) };
}

/**
 * The baseline without the entries that are marked or gone. It never adds an entry.
 * @param {Block[]} blocks
 * @param {Baseline} baseline
 * @returns {Baseline}
 */
export function shrinkBaseline(blocks, baseline) {
    const current = unmarkedByFile(blocks);
    const unmarked = Object.fromEntries(Object.entries(baseline.unmarked)
        .map(([file, entries]) => [file, Object.fromEntries(Object.entries(entries).filter(([key]) => key in (current[file] ?? {})))])
        .filter(([, entries]) => Object.keys(entries).length > 0));
    return { ...baseline, unmarked };
}

/**
 * A listed block is stale when no unmarked block of its file has its key any more: its lines changed, a marker was added
 * to it (which changes its lines), or it is gone. The key covers a marker, so a marked block never has a listed key.
 * @param {Block[]} blocks
 * @param {Baseline} baseline
 * @returns {{ added: Block[], stale: { file: string, key: string, excerpt: string }[] }}
 */
export function compareToBaseline(blocks, baseline) {
    const added = blocks.filter(block => !block.marked && !(block.key in (baseline.unmarked[block.file] ?? {})));
    const current = unmarkedByFile(blocks);
    const stale = Object.entries(baseline.unmarked).flatMap(([file, entries]) => Object.entries(entries)
        .filter(([key]) => !(key in (current[file] ?? {})))
        .map(([key, excerpt]) => ({ file, key, excerpt })));
    return { added, stale };
}

/** The name of the switch that rewrites the baseline. */
export const WRITE_SWITCH = 'WRITE_UPSTREAM_MARKER_BASELINE';

/**
 * @param {ReturnType<typeof compareToBaseline>} comparison
 * @returns {string[]} One message for each thing that is wrong, each with what to do about it.
 */
export function formatProblems({ added, stale }) {
    return [
        ...added.map(block => `${block.file}:${block.line} changes SillyTavern's file and has no "SillyBunny:" comment: "${block.excerpt}". Put a comment on a line of this change, or just above it, in the comment syntax of the file, that begins "SillyBunny: " and says why SillyBunny differs from upstream here. Then add or update the entry of the file in docs/UPSTREAM-TOUCH-LEDGER.md.`),
        ...stale.map(entry => `${entry.file} is listed in ${BASELINE_PATH} with the block "${entry.excerpt}" (${entry.key}), and the file has no such block any more: it was marked, changed or removed. Remove the entry: run \`${WRITE_SWITCH}=shrink npm run test:unit -- upstream-markers\` from tests/, which only removes entries.`),
    ];
}

/** @param {Baseline} baseline @returns {string} */
export const formatBaseline = baseline => `${JSON.stringify(baseline, null, 4)}\n`;
