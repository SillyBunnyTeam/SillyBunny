#!/usr/bin/env node

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectRun } from './check-frontend-budgets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, '..');

const KEY_LENGTH = 10;

// Vendored and third-party code keeps its own references.
const SKIPPED_DIRECTORIES = new Set(['lib', 'third-party', 'quick-image-gen', 'node_modules']);

// The user edits this file at run time, so no key can describe its bytes.
const UNSTAMPED_SHEETS = new Set(['css/user.css']);

// A quoted attribute selector such as `link[href^="css/x.css"]` matches a URL by prefix and names no sheet to load.
const NOT_AFTER_SELECTOR_OPERATOR = '(?<![\\^$*~|]=)';

// A sheet in a script string always has a directory part. A bare name such as `'fontawesome.min.css'` is an argument
// that no rule can resolve to a file.
const SHEET_PATH_IN_SCRIPT = '(?:\\.{0,2}\\/)?(?:[\\w.-]+\\/)+[\\w.-]+\\.css';
const SHEET_PATH_IN_HTML = '(?:\\.{0,2}\\/)?(?:[\\w.-]+\\/)*[\\w.-]+\\.css';

// Every pattern captures `quote`, `path` and an optional `query`, with the `d` flag so that the spans of `path` are known.
const REFERENCE_PATTERNS = Object.freeze({
    css: /@import\s*(?:url\(\s*)?(?<quote>["']?)(?<path>[^"'()\s?;]+\.css)(?<query>\?[^"'()\s;]*)?\k<quote>/gid,
    script: new RegExp(`${NOT_AFTER_SELECTOR_OPERATOR}(?<quote>["'])(?<path>${SHEET_PATH_IN_SCRIPT})(?<query>\\?[^"'\\s]*)?\\k<quote>`, 'gd'),
    html: new RegExp(`${NOT_AFTER_SELECTOR_OPERATOR}(?<quote>["'])(?<path>${SHEET_PATH_IN_HTML})(?<query>\\?[^"'\\s]*)?\\k<quote>`, 'gd'),
});

const FILE_KINDS = Object.freeze({
    '.css': 'css',
    '.html': 'html',
    '.js': 'script',
    '.mjs': 'script',
});

const KEY_QUERY = /^\?v=[\w.-]*$/;

/**
 * @typedef {object} Problem
 * @property {string} file Absolute path of the file that holds the reference.
 * @property {number} line 1-based line of the reference.
 * @property {'missing' | 'stale' | 'unknown' | 'unsupported'} kind `unknown` names no file; `unsupported` has a query
 *   other than `?v=<key>`. A key cannot repair these two.
 * @property {string} reference The reference as written, without its quotes.
 * @property {string} [expected] The key that the sheet needs.
 */

function toPosix(value) {
    return value.split(path.sep).join('/');
}

function listSourceFiles(directory) {
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (!SKIPPED_DIRECTORIES.has(entry.name)) {
                files.push(...listSourceFiles(path.join(directory, entry.name)));
            }
        } else if (FILE_KINDS[path.extname(entry.name)] && !entry.name.endsWith('.min.js')) {
            files.push(path.join(directory, entry.name));
        }
    }
    return files.sort();
}

/**
 * A script names a sheet from the page, which is `publicRoot`, unless the path starts with a dot.
 * @returns {string} The path of the sheet below `publicRoot`; it starts with `../` when the sheet is outside.
 */
function resolveSheetPath(publicRoot, filePath, kind, referencePath) {
    const fromPageRoot = referencePath.startsWith('/') || (kind === 'script' && !referencePath.startsWith('.'));
    return fromPageRoot
        ? path.posix.normalize(referencePath.replace(/^\/+/, ''))
        : path.posix.normalize(path.posix.join(toPosix(path.relative(publicRoot, path.dirname(filePath))), referencePath));
}

function isSheetFile(publicRoot, sheet) {
    if (sheet.startsWith('../')) {
        return false;
    }

    try {
        return fs.statSync(path.join(publicRoot, sheet)).isFile();
    } catch {
        return false;
    }
}

function readFile(publicRoot, filePath) {
    const kind = FILE_KINDS[path.extname(filePath)];
    const text = fs.readFileSync(filePath, 'utf8');
    const references = [];

    for (const match of text.matchAll(REFERENCE_PATTERNS[kind])) {
        const sheetPath = resolveSheetPath(publicRoot, filePath, kind, match.groups.path);
        if (UNSTAMPED_SHEETS.has(sheetPath)) {
            continue;
        }

        const sheet = isSheetFile(publicRoot, sheetPath) ? sheetPath : null;

        const pathEnd = match.indices.groups.path[1];
        references.push({
            line: text.slice(0, match.index).split('\n').length,
            text: match.groups.path + (match.groups.query ?? ''),
            sheet,
            query: match.groups.query,
            // The key is the only part of a reference that a stamp changes: it replaces the query, or goes in at its place.
            queryStart: pathEnd,
            queryEnd: match.indices.groups.query?.[1] ?? pathEnd,
        });
    }

    return { filePath, isSheet: kind === 'css', text, references };
}

function isStampable(reference) {
    return reference.sheet !== null && (reference.query === undefined || KEY_QUERY.test(reference.query));
}

/**
 * Checks or writes the `?v=<key>` of every reference to a stylesheet under `publicRoot`. The key of a sheet is the first
 * 10 hexadecimal digits of the SHA-256 of its bytes, so it changes exactly when the sheet changes. A sheet that `@import`s
 * other sheets holds their keys in its own bytes, so its key also changes when one of them changes. The keys of the
 * imports are computed first, and a check names a stale import and every sheet above it.
 *
 * It reads the references in `.html`, `.css`, `.js` and `.mjs` files below `publicRoot`, except in vendored folders, and
 * it leaves `css/user.css` alone.
 * @param {string} publicRoot
 * @param {{ write?: boolean }} [options] `write` rewrites the files; without it nothing changes.
 * @returns {{ problems: Problem[], references: number, stamped: number, files: number, keys: Map<string, string> }} The
 *   problems that were found before any write, the number of references that it read, the number of references that
 *   needed a key, the number of files that held them, and the key of each sheet that a reference names, by its path
 *   below `publicRoot`.
 * @throws {Error} When the `@import`s of the sheets form a cycle, because no key can then cover its own sheet.
 */
export function stampCssCacheKeys(publicRoot, { write = false } = {}) {
    const root = path.resolve(publicRoot);
    const filesByPath = new Map(listSourceFiles(root).map(filePath => [filePath, readFile(root, filePath)]));
    const keys = new Map();

    /** @param {string[]} trail The sheets whose import led here, to find a cycle. */
    function keyOf(sheet, trail) {
        if (keys.has(sheet)) {
            return keys.get(sheet);
        }

        if (trail.includes(sheet)) {
            throw new Error(`@import cycle: ${[...trail.slice(trail.indexOf(sheet)), sheet].join(' -> ')}`);
        }

        const sheetPath = path.join(root, ...sheet.split('/'));
        const file = filesByPath.get(sheetPath);
        const bytes = file?.references.length
            ? Buffer.from(stampedText(file, [...trail, sheet]), 'utf8')
            : fs.readFileSync(sheetPath);

        const key = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, KEY_LENGTH);
        keys.set(sheet, key);
        return key;
    }

    function stampedText(file, trail) {
        let text = file.text;
        for (const reference of file.references.filter(isStampable).reverse()) {
            text = text.slice(0, reference.queryStart) + `?v=${keyOf(reference.sheet, trail)}` + text.slice(reference.queryEnd);
        }
        return text;
    }

    const problems = [];
    let references = 0;
    let stamped = 0;
    let files = 0;

    for (const file of filesByPath.values()) {
        if (file.references.length === 0) {
            continue;
        }

        references += file.references.length;
        const trail = file.isSheet ? [toPosix(path.relative(root, file.filePath))] : [];
        const text = stampedText(file, trail);
        let needsKey = false;

        for (const reference of file.references) {
            const problem = { file: file.filePath, line: reference.line, reference: reference.text };
            if (reference.sheet === null) {
                problems.push({ ...problem, kind: 'unknown' });
            } else if (!isStampable(reference)) {
                problems.push({ ...problem, kind: 'unsupported' });
            } else {
                const expected = keys.get(reference.sheet);
                if (reference.query !== `?v=${expected}`) {
                    needsKey = true;
                    stamped++;
                    problems.push({ ...problem, kind: reference.query === undefined ? 'missing' : 'stale', expected });
                }
            }
        }

        if (needsKey) {
            files++;
            if (write) {
                fs.writeFileSync(file.filePath, text);
            }
        }
    }

    return { problems, references, stamped, files, keys };
}

/**
 * @param {Problem} problem
 * @param {string} baseDir Directory that the printed path is relative to.
 */
export function formatProblem(problem, baseDir) {
    const where = `${toPosix(path.relative(baseDir, problem.file))}:${problem.line}`;
    switch (problem.kind) {
        case 'missing': return `${where}: ${problem.reference} has no ?v= key (needs ${problem.expected})`;
        case 'stale': return `${where}: ${problem.reference} has a stale key (needs ${problem.expected})`;
        case 'unknown': return `${where}: ${problem.reference} names no file under public/`;
        default: return `${where}: ${problem.reference} has a query other than ?v=<key>`;
    }
}

/**
 * @param {string[]} args `--check` changes nothing and fails on a stale, missing or unknown reference.
 * @param {string} [repoRoot]
 * @returns {number} The process exit code.
 */
export function run(args = process.argv.slice(2), repoRoot = defaultRepoRoot) {
    const check = args.includes('--check');
    const unknownArgs = args.filter(arg => arg !== '--check');
    if (unknownArgs.length > 0) {
        console.error(`Unknown argument: ${unknownArgs.join(' ')}. The only option is --check.`);
        return 2;
    }

    let result;
    try {
        result = stampCssCacheKeys(path.join(repoRoot, 'public'), { write: !check });
    } catch (error) {
        console.error(error.message);
        return 1;
    }

    // After a write, only a reference that no key can repair is still wrong.
    const outstanding = check
        ? result.problems
        : result.problems.filter(problem => problem.kind === 'unknown' || problem.kind === 'unsupported');
    for (const problem of outstanding) {
        console.error(formatProblem(problem, repoRoot));
    }

    if (!check) {
        console.log(`Stamped ${result.stamped} stylesheet reference(s) in ${result.files} file(s).`);
    } else if (outstanding.length > 0) {
        console.error(`${outstanding.length} stylesheet reference(s) need attention. Run \`npm run stamp:css\` to write the keys.`);
    } else {
        console.log('Stylesheet cache keys are current.');
    }

    return outstanding.length > 0 ? 1 : 0;
}

if (isDirectRun(process.argv[1], fileURLToPath(import.meta.url))) {
    process.exitCode = run();
}
