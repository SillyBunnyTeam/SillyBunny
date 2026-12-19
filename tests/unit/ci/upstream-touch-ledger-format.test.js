import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ledgerPath = path.join(repoRoot, 'docs', 'UPSTREAM-TOUCH-LEDGER.md');
const longCellsPath = path.join(repoRoot, 'tests', 'support', 'fixtures', 'upstream-touch-ledger-long-cells.json');

const FIELDS = ['File', 'Area', 'Divergence reason', 'Target seam', 'Adapter shape', 'Protecting tests', 'Validation', 'Rollback path', 'Last reviewed', 'Owner'];
const WORD_LIMITS = {
    'Area': 15,
    'Divergence reason': 50,
    'Target seam': 40,
    'Adapter shape': 100,
    'Protecting tests': 80,
    'Validation': 30,
    'Rollback path': 50,
    'Last reviewed': 12,
};
const ADAPTER_SHAPE_FREE_FILES = 5;
const ADAPTER_SHAPE_WORDS_PER_EXTRA_FILE = 20;
const PROTECTING_TEST_LIMIT = 10;
const PATH_FIELDS = ['File', 'Target seam', 'Protecting tests'];
const REPOSITORY_PATH = /`((?:tests|public|src|scripts|docs|android|default|\.github)\/[A-Za-z0-9_.\-/]+\.[A-Za-z0-9]+)`/g;
const REMOVED_FILE_TAG = /\[(?:deleted|removed)\]/i;

const isMarkedRemovedInClause = (value, named) => value
    .split(';')
    .some(clause => clause.includes(`\`${named}\``) && REMOVED_FILE_TAG.test(clause));

const countWords = text => text.split(/\s+/).filter(Boolean).length;
const namedPaths = text => [...text.matchAll(REPOSITORY_PATH)].map(match => match[1]);

/** Cuts a table row at its unescaped bars, so a `\|` inside code stays in its cell. */
function splitRow(line) {
    return line.split(/(?<!\\)\|/).slice(1, -1).map(cell => cell.trim());
}

function readEntries() {
    const text = fs.readFileSync(ledgerPath, 'utf8');
    const active = text.slice(text.indexOf('\n## Active Entries\n'), text.indexOf('\n## Review Checklist\n'));
    return active.split(/^### /m).slice(1).map((section) => {
        const [heading, ...lines] = section.split('\n');
        const rows = lines.filter(line => line.startsWith('|')).map(splitRow).filter(cells => !['Field', '---'].includes(cells[0]));
        return { heading: heading.trim(), rows, lines };
    });
}

function wordLimit(field, cells) {
    if (field !== 'Adapter shape') {
        return WORD_LIMITS[field];
    }
    const upstreamFiles = new Set(namedPaths(cells.File ?? '')).size;
    return WORD_LIMITS[field] + Math.max(0, upstreamFiles - ADAPTER_SHAPE_FREE_FILES) * ADAPTER_SHAPE_WORDS_PER_EXTRA_FILE;
}

describe('the entries of docs/UPSTREAM-TOUCH-LEDGER.md', () => {
    const entries = readEntries();
    const longCells = JSON.parse(fs.readFileSync(longCellsPath, 'utf8'));

    test('there are entries, and no two share a heading', () => {
        const headings = entries.map(entry => entry.heading);

        expect(entries.length).toBeGreaterThan(0);
        expect(headings.filter((heading, index) => headings.indexOf(heading) !== index)).toEqual([]);
    });

    test('every entry is one table with the ten fields in the order of the template, two cells to a row', () => {
        const problems = entries
            .filter(entry => entry.rows.some(cells => cells.length !== 2) || JSON.stringify(entry.rows.map(cells => cells[0])) !== JSON.stringify(FIELDS))
            .map(entry => entry.heading);

        expect(problems).toEqual([]);
    });

    test('every cell is filled: none is empty and none holds a placeholder', () => {
        const problems = entries.flatMap(entry => entry.rows
            .filter(([, value]) => value === '' || /TODO\(copy\)/.test(value))
            .map(([field]) => `${entry.heading}: ${field}`));

        expect(problems).toEqual([]);
    });

    test('no line of an entry stands outside its table, so no cell is broken over two lines', () => {
        const problems = entries
            .filter(entry => entry.lines.some(line => line.trim() !== '' && !line.startsWith('|')))
            .map(entry => entry.heading);

        expect(problems).toEqual([]);
    });

    test('every file, seam and test that an entry names exists, or the entry says that the file was deleted', () => {
        const problems = entries.flatMap(entry => entry.rows
            .filter(([field]) => PATH_FIELDS.includes(field))
            .flatMap(([field, value]) => [...new Set(namedPaths(value))]
                .filter(named => !fs.existsSync(path.join(repoRoot, named)) && !(field === 'File' && isMarkedRemovedInClause(value, named)))
                .map(named => `${entry.heading}: ${field}: ${named}`)));

        expect(problems).toEqual([]);
    });

    test('Protecting tests names at most ten tests', () => {
        const problems = entries
            .filter((entry) => {
                const value = entry.rows.find(([field]) => field === 'Protecting tests')?.[1] ?? '';
                // A helper that a test uses is named beside the test and is not a test itself.
                return new Set(namedPaths(value).filter(named => !/^tests\/(?:support\/)?(?:helpers|util)\//.test(named))).size > PROTECTING_TEST_LIMIT;
            })
            .map(entry => entry.heading);

        expect(problems).toEqual([]);
    });

    test('a cell stays inside its word limit, and a cell that is listed as long does not grow', () => {
        const problems = [];
        const stillLong = new Set();
        for (const entry of entries) {
            const cells = Object.fromEntries(entry.rows);
            for (const field of Object.keys(WORD_LIMITS)) {
                const words = countWords(cells[field] ?? '');
                if (words <= wordLimit(field, cells)) {
                    continue;
                }
                const listed = longCells.find(cell => cell.heading === entry.heading && cell.field === field);
                if (!listed) {
                    problems.push(`${entry.heading}: ${field}: ${words} words, the limit is ${wordLimit(field, cells)}`);
                } else if (words > listed.words) {
                    problems.push(`${entry.heading}: ${field}: ${words} words, it was ${listed.words}`);
                } else {
                    stillLong.add(listed);
                }
            }
        }
        // A listed cell that is now inside its limit must leave the list, so the list only shrinks.
        const stale = longCells.filter(cell => !stillLong.has(cell)).map(cell => `${cell.heading}: ${cell.field}`);

        expect(problems).toEqual([]);
        expect(stale).toEqual([]);
    });

    test('Validation and Last reviewed hold one state, not a history', () => {
        const DATE = /\b20\d\d-\d\d-\d\d\b/g;
        const problems = entries.flatMap(entry => entry.rows
            .filter(([field]) => field === 'Validation' || field === 'Last reviewed')
            .filter(([, value]) => new Set(value.match(DATE) ?? []).size > 1)
            .map(([field]) => `${entry.heading}: ${field}`));

        expect(problems).toEqual([]);
    });
});
