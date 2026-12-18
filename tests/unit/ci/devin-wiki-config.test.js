import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const wikiConfigPath = path.join(repoRoot, '.devin', 'wiki.json');

const MAX_PAGES = 30;
const MAX_NOTES = 100;
const MAX_NOTE_CHARACTERS = 10000;

const BACKTICKED = /`([^`\n]+)`/g;
const FILE_EXTENSION = /\.[A-Za-z0-9]+$/;
// Patterns, URLs and API routes such as `/api/chats/save` are not repository paths.
const NOT_A_PATH = /[<>*]|^\/|:\/\//;

const isText = value => typeof value === 'string' && value.trim() !== '';
const firstWords = text => `"${String(text).split(/\s+/).filter(Boolean).slice(0, 6).join(' ')}"`;

const looksLikePath = token => !NOT_A_PATH.test(token) && (token.includes('/') || FILE_EXTENSION.test(token));

/** DeepWiki rejects a file that breaks its documented format (https://docs.devin.ai/work-with-devin/deepwiki) and gives no error output, so every rule of that format is checked here. */
function findWikiConfigProblems(config, pathExists) {
    const problems = [];
    let noteCount = 0;

    const checkPaths = (text, where) => {
        const named = [...text.matchAll(BACKTICKED)].map(match => match[1]).filter(looksLikePath);
        for (const token of new Set(named)) {
            if (token.split('/').includes('..')) {
                problems.push(`${where}: the path \`${token}\` leaves the repository`);
            } else if (!pathExists(token)) {
                problems.push(`${where}: the path \`${token}\` does not exist in the repository`);
            }
        }
    };

    const checkNotes = (notes, owner, listName) => {
        if (!Array.isArray(notes)) {
            problems.push(`${owner}${listName} must be an array, not ${JSON.stringify(notes)}`);
            return;
        }
        notes.forEach((entry, index) => {
            noteCount++;
            const content = entry?.content;
            const where = `${owner}${listName}[${index}]${isText(content) ? ` (${firstWords(content)})` : ''}`;
            if (!isText(content)) {
                problems.push(`${where}: content must be a non-empty string, not ${JSON.stringify(content)}`);
            } else {
                if (content.length > MAX_NOTE_CHARACTERS) {
                    problems.push(`${where}: content has ${content.length} characters, the limit is ${MAX_NOTE_CHARACTERS}`);
                }
                checkPaths(content, where);
            }
            if (entry?.author !== undefined && typeof entry.author !== 'string') {
                problems.push(`${where}: author must be a string, not ${JSON.stringify(entry.author)}`);
            }
        });
    };

    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        return ['the file must hold one JSON object'];
    }
    if (!Array.isArray(config.pages) || config.pages.length === 0) {
        problems.push(`pages must be an array with at least one page, not ${JSON.stringify(config.pages)}`);
    } else if (config.pages.length > MAX_PAGES) {
        problems.push(`there are ${config.pages.length} pages, the limit is ${MAX_PAGES}`);
    }
    if (!Array.isArray(config.repo_notes)) {
        problems.push(`repo_notes must be an array (it may be empty), not ${JSON.stringify(config.repo_notes)}`);
    } else {
        checkNotes(config.repo_notes, '', 'repo_notes');
    }

    const pages = Array.isArray(config.pages) ? config.pages : [];
    const titles = new Set(pages.filter(item => isText(item?.title)).map(item => item.title));
    const parentOf = new Map();
    const seenTitles = new Set();
    pages.forEach((item, index) => {
        const label = isText(item?.title) ? `"${item.title}"` : `pages[${index}]`;
        if (!isText(item?.title)) {
            problems.push(`${label}: title must be a non-empty string, not ${JSON.stringify(item?.title)}`);
        } else if (seenTitles.has(item.title)) {
            problems.push(`${label}: the title is used by more than one page`);
        }
        seenTitles.add(item?.title);
        if (!isText(item?.purpose)) {
            problems.push(`${label}: purpose must be a non-empty string, not ${JSON.stringify(item?.purpose)}`);
        } else {
            checkPaths(item.purpose, `${label} purpose`);
        }
        if (item?.parent !== undefined && item.parent !== null) {
            if (item.parent === item.title) {
                problems.push(`${label}: the page is its own parent`);
            } else if (typeof item.parent !== 'string' || !titles.has(item.parent)) {
                problems.push(`${label}: parent ${JSON.stringify(item.parent)} is not the title of another page`);
            } else if (isText(item.title)) {
                parentOf.set(item.title, item.parent);
            }
        }
        if (item?.page_notes !== undefined) {
            checkNotes(item.page_notes, `${label} `, 'page_notes');
        }
    });

    const inReportedCycle = new Set();
    for (const start of parentOf.keys()) {
        const walked = [];
        let current = start;
        while (current !== undefined && !walked.includes(current)) {
            walked.push(current);
            current = parentOf.get(current);
        }
        if (current === undefined) {
            continue;
        }
        const cycle = walked.slice(walked.indexOf(current));
        if (!cycle.some(title => inReportedCycle.has(title))) {
            cycle.forEach(title => inReportedCycle.add(title));
            problems.push(`the parents of ${cycle.map(title => `"${title}"`).join(' and ')} form a cycle, so none of them is a top-level page`);
        }
    }

    if (noteCount > MAX_NOTES) {
        problems.push(`there are ${noteCount} notes in total, the limit is ${MAX_NOTES}`);
    }
    return problems;
}

const note = (content = 'A note.') => ({ content });
const page = (title, extra = {}) => ({ title, purpose: `Explains ${title}.`, ...extra });
const configWith = (overrides = {}) => ({ repo_notes: [], pages: [page('Overview')], ...overrides });
const everythingExists = () => true;
const check = (config, pathExists = everythingExists) => findWikiConfigProblems(config, pathExists);

describe('.devin/wiki.json', () => {
    test('the file exists, parses as JSON and follows the DeepWiki rules', () => {
        expect(fs.existsSync(wikiConfigPath)).toBe(true);
        const config = JSON.parse(fs.readFileSync(wikiConfigPath, 'utf8'));

        const problems = findWikiConfigProblems(config, named => fs.existsSync(path.join(repoRoot, named)));

        expect(problems).toEqual([]);
    });
});

describe('the DeepWiki config checks', () => {
    test('a valid config has no problems, and accepts a null parent and a token that is not a path', () => {
        const config = configWith({
            repo_notes: [{ content: 'Read `SillyBunny:` markers and the `engines` field.', author: 'Maintainers' }],
            pages: [
                page('Overview', { parent: null }),
                page('Server', { parent: 'Overview', page_notes: [note('See `src/` and `package.json`.')] }),
            ],
        });

        expect(check(config)).toEqual([]);
    });

    test('a config without pages is a problem', () => {
        expect(check({ repo_notes: [] })).toEqual([expect.stringContaining('pages')]);
    });

    test('a config with an empty pages list is a problem', () => {
        expect(check(configWith({ pages: [] }))).toEqual([expect.stringContaining('pages')]);
    });

    test('a config without repo_notes is a problem', () => {
        expect(check({ pages: [page('Overview')] })).toEqual([expect.stringContaining('repo_notes')]);
    });

    test('31 pages are a problem, 30 are not', () => {
        const titles = Array.from({ length: 31 }, (_, index) => `Page ${index}`);

        expect(check(configWith({ pages: titles.slice(0, 30).map(title => page(title)) }))).toEqual([]);
        expect(check(configWith({ pages: titles.map(title => page(title)) }))).toEqual([expect.stringContaining('31 pages')]);
    });

    test('an empty title is a problem and names the page by its position', () => {
        const problems = check(configWith({ pages: [page('Overview'), { title: '  ', purpose: 'Text.' }] }));

        expect(problems).toEqual([expect.stringContaining('pages[1]')]);
    });

    test('a duplicate title is a problem and names the title', () => {
        const problems = check(configWith({ pages: [page('Overview'), page('Server'), page('Server')] }));

        expect(problems).toEqual([expect.stringContaining('"Server"')]);
    });

    test('a missing or empty purpose is a problem and names the page', () => {
        const problems = check(configWith({ pages: [page('Overview'), { title: 'Server' }, { title: 'Client', purpose: '' }] }));

        expect(problems).toEqual([expect.stringContaining('"Server"'), expect.stringContaining('"Client"')]);
    });

    test('a parent that is not a page title is a problem and names the page and the parent', () => {
        const problems = check(configWith({ pages: [page('Overview'), page('Server', { parent: 'Backend' })] }));

        expect(problems).toEqual([expect.stringMatching(/"Server".*"Backend"/)]);
    });

    test('a parent that is not a string is a problem', () => {
        const problems = check(configWith({ pages: [page('Overview'), page('Server', { parent: 7 })] }));

        expect(problems).toEqual([expect.stringContaining('"Server"')]);
    });

    test('a page that is its own parent is a problem', () => {
        const problems = check(configWith({ pages: [page('Overview'), page('Server', { parent: 'Server' })] }));

        expect(problems).toEqual([expect.stringMatching(/"Server".*own parent/)]);
    });

    test('a parent cycle of two pages is a problem and is reported once', () => {
        const problems = check(configWith({ pages: [page('Overview'), page('A', { parent: 'B' }), page('B', { parent: 'A' })] }));

        expect(problems).toEqual([expect.stringMatching(/"A" and "B" form a cycle/)]);
    });

    test('a note of 10,001 characters is a problem, one of 10,000 is not, and the message names the note', () => {
        const edge = configWith({ repo_notes: [note('x'.repeat(MAX_NOTE_CHARACTERS))] });
        const over = configWith({ pages: [page('Overview', { page_notes: [note(`Long start ${'x'.repeat(MAX_NOTE_CHARACTERS)}`)] })] });

        expect(check(edge)).toEqual([]);
        expect(check(over)).toEqual([expect.stringMatching(/"Overview".*page_notes\[0\].*Long start.*10011/)]);
    });

    test('a note without content is a problem and names the note', () => {
        const problems = check(configWith({ repo_notes: [note('Fine.'), { author: 'Me' }] }));

        expect(problems).toEqual([expect.stringContaining('repo_notes[1]')]);
    });

    test('101 notes in total are a problem, and repo notes and page notes count together', () => {
        const repoNotes = Array.from({ length: 50 }, () => note());
        const pageNotes = Array.from({ length: 51 }, () => note());
        const atLimit = configWith({ repo_notes: repoNotes, pages: [page('Overview', { page_notes: pageNotes.slice(0, 50) })] });
        const overLimit = configWith({ repo_notes: repoNotes, pages: [page('Overview', { page_notes: pageNotes })] });

        expect(check(atLimit)).toEqual([]);
        expect(check(overLimit)).toEqual([expect.stringContaining('101 notes')]);
    });

    test('an author that is not a string is a problem and names the note', () => {
        const problems = check(configWith({ repo_notes: [{ content: 'Some words here.', author: 42 }] }));

        expect(problems).toEqual([expect.stringMatching(/repo_notes\[0\].*Some words here.*42/)]);
    });

    test('a path in backticks that does not exist is a problem and names the page and the path', () => {
        const missing = new Set(['src/gone.js', 'default/content/Some Name.json']);
        const config = configWith({
            repo_notes: [note('Look at `src/gone.js` and `src/`.')],
            pages: [page('Overview', { purpose: 'Covers `default/content/Some Name.json` and `package.json`.' })],
        });

        const problems = check(config, named => !missing.has(named));

        expect(problems).toEqual([
            expect.stringMatching(/repo_notes\[0\].*src\/gone\.js/),
            expect.stringMatching(/"Overview".*purpose.*default\/content\/Some Name\.json/),
        ]);
    });

    test('a token is a path when it holds a slash or ends in an extension, and a pattern is never a path', () => {
        const asked = [];
        const config = configWith({
            repo_notes: [note('`server.js` `src/` `SillyBunny:` `engines` `src/<name>.js` `public/**` `a > b/c` `/api/chats/save` `https://example.com/a.js`')],
        });

        check(config, (named) => {
            asked.push(named);
            return true;
        });

        expect(asked).toEqual(['server.js', 'src/']);
    });

    test('a path with a .. segment is a problem, even when the file exists', () => {
        const problems = check(configWith({ pages: [page('Overview', { purpose: 'Covers `../outside/file.js`.' })] }));

        expect(problems).toEqual([expect.stringMatching(/"Overview".*\.\.\/outside\/file\.js.*leaves the repository/)]);
    });
});
