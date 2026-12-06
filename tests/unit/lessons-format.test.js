import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lessonsRoot = path.join(repoRoot, 'docs', 'lessons');
const indexPath = path.join(repoRoot, 'docs', 'LESSONS.md');

const FILE_WORD_BUDGET = 2000;
const ENTRY_WORD_BUDGET = 110;
const RULE_AND_WHY_WORD_BUDGET = 70;
const GUARD_TEST_LIMIT = 3;
const INDEX_WORD_BUDGET = 3000;

const TRIGGER_LABEL = '**Read this when you change:**';
const REPOSITORY_PATH = /`((?:tests|public|src|scripts|docs|android|default|\.github)\/[^`\s]+)`/g;
const HISTORY = [
    { name: 'a pull request number', pattern: /(?<![\w&])#\d{2,5}\b/ },
    { name: 'a commit hash', pattern: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{9,40}\b/ },
    { name: 'a date', pattern: /\b20\d\d-\d\d-\d\d\b/ },
];

const countWords = text => text.split(/\s+/).filter(Boolean).length;

function readLessonFiles() {
    return fs.readdirSync(lessonsRoot)
        .filter(name => name.endsWith('.md'))
        .sort()
        .map(name => ({ name, text: fs.readFileSync(path.join(lessonsRoot, name), 'utf8') }));
}

/** Splits a lesson file into its head (title and trigger line) and its entries. */
function parseLessonFile(text) {
    const [head, ...sections] = text.split(/^## /m);
    const entries = sections.map((section) => {
        const [title, ...rest] = section.split('\n');
        const body = rest.join('\n');
        const fields = body.match(/^\n- \*\*Rule:\*\* (?<rule>[\s\S]*?)\n- \*\*Why:\*\* (?<why>[\s\S]*?)\n- \*\*Guard:\*\* (?<guard>[\s\S]*?)\s*$/);
        return { title: title.trim(), words: countWords(section), fields: fields?.groups ?? null };
    });
    return { head, entries };
}

/** A path with `*` names files by pattern; any other path must be a file or a folder. */
function pathExists(repositoryPath) {
    if (!repositoryPath.includes('*')) {
        return fs.existsSync(path.join(repoRoot, repositoryPath));
    }
    const fixed = repositoryPath.slice(0, repositoryPath.indexOf('*'));
    const folder = fixed.endsWith('/') ? fixed : path.dirname(fixed);
    const pattern = new RegExp(`^${repositoryPath
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\/?/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\u0000/g, '.*')}$`);
    const start = path.join(repoRoot, folder);
    if (!fs.existsSync(start)) {
        return false;
    }
    const pending = [start];
    while (pending.length > 0) {
        const current = pending.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            if (entry.name === 'node_modules') {
                continue;
            }
            const full = path.join(current, entry.name);
            if (pattern.test(path.relative(repoRoot, full).split(path.sep).join('/'))) {
                return true;
            }
            if (entry.isDirectory()) {
                pending.push(full);
            }
        }
    }
    return false;
}

const namedPaths = text => [...text.matchAll(REPOSITORY_PATH)].map(match => match[1]);

describe('the lesson files in docs/lessons', () => {
    const files = readLessonFiles();

    test('there is at least one lesson file, and every file is Markdown with a lower-case hyphenated name', () => {
        expect(files.length).toBeGreaterThan(0);
        expect(fs.readdirSync(lessonsRoot).filter(name => !/^[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(name))).toEqual([]);
    });

    test('every file starts with a title and the paths that send a reader to it', () => {
        const problems = files.filter(({ text }) => {
            const { head } = parseLessonFile(text);
            return !/^# \S/.test(head) || !head.includes(TRIGGER_LABEL) || namedPaths(head.slice(head.indexOf(TRIGGER_LABEL))).length === 0;
        }).map(({ name }) => name);

        expect(problems).toEqual([]);
    });

    test('every entry has a Rule, a Why and a Guard, in that order and nothing else', () => {
        const problems = files.flatMap(({ name, text }) => parseLessonFile(text).entries
            .filter(entry => !entry.fields)
            .map(entry => `${name}: ${entry.title}`));

        expect(problems).toEqual([]);
    });

    test('a file, an entry and its Rule with its Why stay inside their word budgets', () => {
        const problems = files.flatMap(({ name, text }) => {
            const { entries } = parseLessonFile(text);
            const found = [];
            if (countWords(text) > FILE_WORD_BUDGET) {
                found.push(`${name}: ${countWords(text)} words in the file`);
            }
            if (entries.length === 0) {
                found.push(`${name}: no entry`);
            }
            for (const entry of entries) {
                if (entry.words > ENTRY_WORD_BUDGET) {
                    found.push(`${name}: ${entry.title}: ${entry.words} words in the entry`);
                }
                const ruleAndWhy = entry.fields ? countWords(`${entry.fields.rule} ${entry.fields.why}`) : 0;
                if (ruleAndWhy > RULE_AND_WHY_WORD_BUDGET) {
                    found.push(`${name}: ${entry.title}: ${ruleAndWhy} words in Rule and Why`);
                }
            }
            return found;
        });

        expect(problems).toEqual([]);
    });

    test('a Guard names a test, says what a test does not cover, or says why nothing guards the rule', () => {
        const problems = files.flatMap(({ name, text }) => parseLessonFile(text).entries
            .filter(entry => entry.fields)
            .filter(({ fields }) => {
                const guard = fields.guard.trim();
                const tests = namedPaths(guard).filter(named => named.startsWith('tests/') || /\/test[s-]?\b|\.test\.|Test\.kt$/.test(named));
                if (/^none:\s*\S/.test(guard)) {
                    return false;
                }
                if (tests.length > GUARD_TEST_LIMIT || /`[^`\s]+:\d+(?:-\d+)?`/.test(guard)) {
                    return true;
                }
                return namedPaths(guard).length === 0;
            })
            .map(entry => `${name}: ${entry.title}`));

        expect(problems).toEqual([]);
    });

    test('every file, folder and test that a lesson names exists', () => {
        const problems = files.flatMap(({ name, text }) => [...new Set(namedPaths(text))]
            .filter(named => !pathExists(named))
            .map(named => `${name}: ${named}`));

        expect(problems).toEqual([]);
    });

    test('a Rule and a Why hold no pull request number, commit hash or date', () => {
        const problems = files.flatMap(({ name, text }) => parseLessonFile(text).entries
            .filter(entry => entry.fields)
            .flatMap((entry) => {
                const prose = `${entry.fields.rule} ${entry.fields.why}`.replace(/`[^`]*`/g, '');
                return HISTORY.filter(({ pattern }) => pattern.test(prose)).map(({ name: kind }) => `${name}: ${entry.title}: ${kind}`);
            }));

        expect(problems).toEqual([]);
    });

    test('no two entries of the whole set share a title', () => {
        const seen = new Map();
        const problems = [];
        for (const { name, text } of files) {
            for (const { title } of parseLessonFile(text).entries) {
                const key = title.toLowerCase();
                if (seen.has(key)) {
                    problems.push(`${title}: ${seen.get(key)} and ${name}`);
                }
                seen.set(key, name);
            }
        }

        expect(problems).toEqual([]);
    });
});

describe('the index docs/LESSONS.md', () => {
    const index = fs.readFileSync(indexPath, 'utf8');
    const linked = [...index.matchAll(/\]\(lessons\/([^)#\s]+)\)/g)].map(match => match[1]);

    test('it links to every lesson file and to no file that does not exist', () => {
        const names = readLessonFiles().map(({ name }) => name);

        expect(names.filter(name => !linked.includes(name))).toEqual([]);
        expect([...new Set(linked)].filter(name => !names.includes(name))).toEqual([]);
    });

    test('it stays an index: no entry of its own, and inside its word budget', () => {
        expect(index).not.toMatch(/^- \*\*Rule:\*\* (?!<)/m);
        expect(countWords(index)).toBeLessThanOrEqual(INDEX_WORD_BUDGET);
    });

    test('every path that it gives as a reason to read a file exists', () => {
        const table = index.slice(index.indexOf('## Find the Lessons for Your Change'));
        const problems = [...new Set(namedPaths(table))].filter(named => !named.startsWith('docs/lessons/') && !pathExists(named));

        expect(problems).toEqual([]);
    });
});
