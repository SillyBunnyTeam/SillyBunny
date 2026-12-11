import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const BASELINE_PATH = 'tests/fixtures/upstream-marker-baseline.json';

/** The record of the SillyTavern commit that the last sync merged. A sync moves it, so the check has one source for it. */
export const UPSTREAM_RECORD_PATH = 'tests/fixtures/source-size-ceilings.json';

/** Lines of unchanged text around a change. Git's own default, so that a block is the hunk that a reviewer sees. */
const CONTEXT_LINES = 3;

/**
 * A comment in any syntax of the repository's files (`//`, a block comment, `#`, `<!--`, `REM`, `::`) that starts with
 * the marker. A marker in a string or in code does not count. "SillyBunny divergence:" is the older spelling of 95 reviewed markers.
 */
const MARKER = /(?:\/\/|\/\*|<!--|#|\bREM\b|::|^\s*\*)\s*(?:\*\s*)?SillyBunny(?: divergence(?: from upstream)?)?:/;

const EXCERPT_LENGTH = 70;
const KEY_LENGTH = 12;

/**
 * One changed block of a file: the lines that SillyBunny removed from or added to the upstream file, as git groups
 * them into one hunk with three lines of context. Changes up to six lines apart are one block.
 * @typedef {{ file: string, line: number, key: string, marked: boolean, excerpt: string }} Block
 */

export const isMarkerLine = (/** @type {string} */ line) => MARKER.test(line);

const clean = (/** @type {string} */ line) => line.replace(/\r$/, '');

/**
 * Reads the output of `git diff -U3` and returns its blocks.
 * @param {string} diff
 * @returns {Block[]}
 */
export function parseBlocks(diff) {
    /** @type {Block[]} */
    const blocks = [];
    const seen = new Map();
    let file = '';
    let oldLeft = 0;
    let newLeft = 0;
    let removed = /** @type {string[]} */ ([]);
    let added = /** @type {string[]} */ ([]);
    let line = 0;
    let newLine = 0;

    const finish = () => {
        if (removed.length === 0 && added.length === 0) {
            return;
        }
        // Sorted, because git slides a change over equal neighbouring lines (and another git version may slide it
        // differently): the lines of a block stay the same, and their order does not.
        const hash = createHash('sha1').update(JSON.stringify([removed.map(text => text.trim()).sort(), added.map(text => text.trim()).sort()])).digest('hex').slice(0, KEY_LENGTH);
        const identity = `${file}\0${hash}`;
        const count = (seen.get(identity) ?? 0) + 1;
        seen.set(identity, count);
        const first = added.find(text => text.trim() !== '');
        const excerpt = first === undefined ? `- ${(removed.find(text => text.trim() !== '') ?? '').trim()}` : first.trim();
        blocks.push({ file, line, key: count === 1 ? hash : `${hash}~${count}`, marked: added.some(isMarkerLine), excerpt: excerpt.slice(0, EXCERPT_LENGTH) });
        removed = [];
        added = [];
    };

    for (const raw of diff.split('\n')) {
        const text = clean(raw);
        if (oldLeft <= 0 && newLeft <= 0) {
            if (text.startsWith('+++ b/')) {
                file = text.slice('+++ b/'.length);
                continue;
            }
            const header = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
            if (header) {
                oldLeft = header[1] === undefined ? 1 : Number(header[1]);
                newLeft = header[3] === undefined ? 1 : Number(header[3]);
                newLine = Number(header[2]);
            }
            continue;
        }
        const sign = text[0];
        if (sign === '\\') {
            continue;
        }
        if (sign === '+' || sign === '-') {
            if (removed.length === 0 && added.length === 0) {
                line = newLine;
            }
            (sign === '+' ? added : removed).push(text.slice(1));
        }
        if (sign !== '+') {
            oldLeft--;
        }
        if (sign !== '-') {
            newLeft--;
            newLine++;
        }
        if (oldLeft <= 0 && newLeft <= 0) {
            finish();
        }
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
 * The blocks of every file that the working tree changed from SillyTavern's copy at `commit`. Git compares the working
 * tree with the commit after its line-ending conversion, so a Windows checkout does not differ in every line, and a
 * change of whitespace or of blank lines alone is not a block. A file that SillyBunny deleted or added is not compared.
 * @param {string} repoRoot
 * @param {string} commit
 * @param {string[]} exemptPatterns Glob patterns of the files that are not compared.
 * @returns {Block[]}
 */
export function listBlocks(repoRoot, commit, exemptPatterns) {
    const diff = execFileSync('git', [
        '-C', repoRoot, '-c', 'core.quotepath=off', 'diff', `-U${CONTEXT_LINES}`, '--ignore-all-space', '--ignore-blank-lines', '--diff-algorithm=histogram', '--no-indent-heuristic',
        '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--diff-filter=M', '--src-prefix=a/', '--dst-prefix=b/', commit,
        '--', '.', ...exemptPatterns.map(pattern => `:(exclude,glob)${pattern}`),
    ], { encoding: 'utf8', maxBuffer: 1 << 29 });
    return parseBlocks(diff);
}

/** @param {string} repoRoot @param {string} commit @returns {string[]} The files that differ from the commit, before the exemptions. */
export function listChangedFiles(repoRoot, commit) {
    return execFileSync('git', ['-C', repoRoot, '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '--diff-filter=M', commit], { encoding: 'utf8', maxBuffer: 1 << 26 })
        .split('\n').map(clean).filter(Boolean);
}

/**
 * @typedef {{ upstreamCommit: string, exempt: Record<string, string>, unmarked: Record<string, Record<string, string>> }} Baseline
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
 * @param {{ upstreamCommit: string, exempt: Record<string, string> }} record
 * @returns {Baseline}
 */
export function buildBaseline(blocks, { upstreamCommit, exempt }) {
    return { upstreamCommit, exempt, unmarked: unmarkedByFile(blocks) };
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
