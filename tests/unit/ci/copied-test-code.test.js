import { expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKIP = new Set(['node_modules', 'test-results', 'playwright-report', 'blob-report', 'coverage', 'fixtures', 'frontend', 'vendor', 'third-party']);
const WINDOW = 30;
// Lower this ceiling when shared helpers replace copies.
const MAX_COPIED_LINES = 760;

function testFiles(root, prefix = '') {
    return fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(entry => {
        const file = prefix + entry.name;
        if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : testFiles(root, `${file}/`);
        return entry.isFile() && /\.[cm]?js$/.test(file) && !file.endsWith('.min.js') ? [file] : [];
    });
}

function findWindows(root) {
    const files = testFiles(root).sort();
    const readLines = file => fs.readFileSync(path.join(root, file), 'utf8').split('\n').map(line => line.trim());

    // A line in only one file breaks every window that contains it. Avoid storing those windows.
    const repeated = new Map();
    for (const file of files) {
        for (const line of new Set(readLines(file))) {
            repeated.set(line, repeated.has(line));
        }
    }

    const windows = new Map();
    for (const file of files) {
        const run = [];
        for (const [index, text] of readLines(file).entries()) {
            if (!text) continue;
            if (!repeated.get(text)) {
                run.length = 0;
                continue;
            }
            run.push({ text, number: index + 1 });
            if (run.length < WINDOW) continue;
            const key = run.map(line => line.text).join('\n');
            if (!windows.has(key)) windows.set(key, []);
            windows.get(key).push({ file, numbers: run.map(line => line.number) });
            run.shift();
        }
    }
    return windows;
}

function checkCopies(root, ceiling) {
    const covered = new Set();
    const examples = new Set();
    const range = ({ file, numbers }) => `tests/${file}:${numbers[0]}-${numbers.at(-1)}`;
    for (const copies of findWindows(root).values()) {
        const first = copies[0];
        const other = copies.find(copy => copy.file !== first.file);
        if (!other) continue;
        for (const copy of copies) {
            if (!covered.has(`${copy.file}:${copy.numbers[0]}`)) {
                const pair = copy.file === first.file ? [copy, other] : [first, copy];
                examples.add(pair.map(range).join(' and '));
            }
            for (const number of copy.numbers) covered.add(`${copy.file}:${number}`);
        }
    }
    if (covered.size > ceiling) {
        throw new Error(`Found ${covered.size} copied test lines (ceiling ${ceiling}). Move shared code into tests/support/ instead of copying it.\n`
            + `Matching ${WINDOW}-line windows:\n${[...examples].join('\n')}`);
    }
    return covered.size;
}

test('a copy in another file counts each non-blank line once, even in overlapping windows', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-test-copies-'));
    try {
        const lines = Array.from({ length: 31 }, (_, i) => `call(${i});`);
        fs.writeFileSync(path.join(root, 'a.js'), lines.join('\n'));
        const copy = path.join(root, 'b.js');
        fs.writeFileSync(copy, `\n    ${lines.join('\n\n    ')}`);
        expect(() => checkCopies(root, 61)).toThrow(/62 copied test lines[\s\S]*tests\/support\/[\s\S]*tests\/a\.js:1-30 and tests\/b\.js:2-60/);
        fs.unlinkSync(copy);
        expect(checkCopies(root, 0)).toBe(0);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('a repeat in one file, a shorter copy and a fixture do not count', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-test-copies-'));
    try {
        const lines = Array.from({ length: 30 }, (_, i) => `call(${i});`);
        fs.writeFileSync(path.join(root, 'a.js'), [...lines, ...lines].join('\n'));
        fs.writeFileSync(path.join(root, 'b.js'), lines.slice(1).join('\n'));
        fs.writeFileSync(path.join(root, 'c.js'), lines[0]);
        fs.mkdirSync(path.join(root, 'fixtures'));
        fs.writeFileSync(path.join(root, 'fixtures', 'generated.js'), lines.join('\n'));
        expect(checkCopies(root, 0)).toBe(0);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('copied test code stays within the ceiling', () => {
    expect(checkCopies(TESTS_ROOT, MAX_COPIED_LINES)).toBeLessThanOrEqual(MAX_COPIED_LINES);
});
