import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixturePath = 'tests/support/fixtures/source-size-ceilings.json';
const fixture = JSON.parse(fs.readFileSync(path.join(repoRoot, fixturePath), 'utf8'));

/**
 * A ceiling is the length of its file plus this much room, so that ordinary growth passes and only a file that grows by
 * a tenth asks for a decision. With an exact ceiling about one pull request in five raised one, and a reviewer stops
 * reading an edit that common.
 */
const ROOM_PERCENT = 10;

/** A ceiling more than this much above the one that the file's length gives is stale: the file has shrunk. */
const STALE_PERCENT = 5;

/** Integer arithmetic, because `2000 * 1.1` is 2200.0000000000005 and would round up to 2201. */
const ceilingFor = lines => Math.ceil(lines * (100 + ROOM_PERCENT) / 100);
const isStale = (ceiling, lines) => ceiling * 100 > ceilingFor(lines) * (100 + STALE_PERCENT);

const kindOf = file => (file.endsWith('.css') ? 'stylesheet' : 'script');
const isSource = file => /\.(?:js|css)$/.test(file);

/** The number of lines of a file; a last line without a line feed counts. */
function countLines(file) {
    const text = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

function listFiles(directory, { recursive }) {
    const absolute = path.join(repoRoot, directory);
    if (!fs.existsSync(absolute)) {
        return [];
    }
    return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
        const relative = `${directory}/${entry.name}`;
        if (entry.isDirectory()) {
            return recursive && entry.name !== 'node_modules' ? listFiles(relative, { recursive }) : [];
        }
        return [relative];
    });
}

const isExcluded = (file, excluded) => Object.keys(excluded).some(entry => (entry.endsWith('/') ? file.startsWith(entry) : file === entry));

/**
 * SillyBunny's own scripts and stylesheets: the `sillybunny-*` files of `public/scripts` and `public/css`, the folders
 * `public/scripts/sillybunny-*`, the bundled in-chat agents, and every module of `src/` that the fixture does not name
 * as one of SillyTavern's. A new module of `src/` is in scope from the start.
 */
function listScope() {
    const own = [
        ...listFiles('public/scripts', { recursive: false }).filter(file => path.posix.basename(file).startsWith('sillybunny-')),
        ...fs.readdirSync(path.join(repoRoot, 'public/scripts'), { withFileTypes: true })
            .filter(entry => entry.isDirectory() && entry.name.startsWith('sillybunny-'))
            .flatMap(entry => listFiles(`public/scripts/${entry.name}`, { recursive: true })),
        ...listFiles('public/scripts/extensions/in-chat-agents', { recursive: true }),
        ...listFiles('public/css', { recursive: false }).filter(file => path.posix.basename(file).startsWith('sillybunny-')),
        ...listFiles('src', { recursive: true }).filter(file => !fixture.upstreamServerModules.includes(file)),
    ];
    return [...new Set(own)]
        .filter(file => isSource(file) && !isExcluded(file, fixture.excluded))
        .sort();
}

/**
 * @param {Record<string, number>} lengths The length of each file in scope, in lines.
 * @param {{ thresholds: Record<string, number>, ceilings: Record<string, number> }} listing
 * @returns {string[]} One message for each thing that is wrong, each with what to do about it.
 */
function findProblems(lengths, { thresholds, ceilings }) {
    const problems = [];
    for (const [file, lines] of Object.entries(lengths)) {
        const threshold = thresholds[kindOf(file)];
        const ceiling = ceilings[file];
        if (ceiling === undefined) {
            if (lines > threshold) {
                const upstream = file.startsWith('src/') ? ` If SillyTavern has this file, add it to "upstreamServerModules" in ${fixturePath} instead (a sync brings such files).` : '';
                problems.push(`${file} has ${lines} lines and is over the ${threshold} lines that a ${kindOf(file)} may have. Split the file. If it must stay as it is, add "${file}": ${ceilingFor(lines)} (its length plus ${ROOM_PERCENT}%) to "ceilings" in ${fixturePath}, in this PR, where a reviewer sees it.${upstream}`);
            }
        } else if (lines > ceiling) {
            problems.push(`${file} has ${lines} lines and is over its ceiling of ${ceiling}. Split the file. If it must grow, raise its ceiling to ${ceilingFor(lines)} (its length plus ${ROOM_PERCENT}%) in ${fixturePath}, in this PR, where a reviewer sees it.`);
        } else if (isStale(ceiling, lines)) {
            problems.push(`${file} has ${lines} lines, so its ceiling of ${ceiling} leaves more than ${ROOM_PERCENT}% room. Lower the ceiling to ${ceilingFor(lines)} in ${fixturePath}${lines <= threshold ? ', or remove the entry, because the file is under the threshold' : ''}.`);
        }
    }
    for (const file of Object.keys(ceilings)) {
        if (!(file in lengths)) {
            problems.push(`${file} has a ceiling in ${fixturePath} and is not a source file in scope any more. Remove the entry.`);
        }
    }
    return problems;
}

/** @returns {string[]} A message for each entry of `upstreamServerModules` that names a file that is not there. */
function findMissingUpstreamModules(entries, exists) {
    return entries
        .filter(file => !exists(file))
        .map(file => `${file} is in "upstreamServerModules" in ${fixturePath} and is not a file any more. Remove the entry.`);
}

describe('the rules of the source size ratchet', () => {
    const thresholds = { script: 1500, stylesheet: 2500 };

    test('an unlisted file over its threshold is a problem, and a listed or small one is not', () => {
        const problems = findProblems({ 'a.js': 1501, 'b.js': 1500, 'c.css': 2501, 'd.css': 2500 }, { thresholds, ceilings: {} });

        expect(problems).toHaveLength(2);
        expect(problems[0]).toMatch(/^a\.js has 1501 lines and is over the 1500 lines that a script may have\. Split the file\. If it must stay as it is, add "a\.js": 1652 \(its length plus 10%\)/);
        expect(problems[1]).toMatch(/^c\.css has 2501 lines and is over the 2500 lines that a stylesheet may have\./);
    });

    test('a listed file over its ceiling is a problem, and one at its ceiling is not', () => {
        const problems = findProblems({ 'a.js': 1801, 'b.js': 1800 }, { thresholds, ceilings: { 'a.js': 1800, 'b.js': 1800 } });

        expect(problems).toEqual([expect.stringMatching(/^a\.js has 1801 lines and is over its ceiling of 1800\. Split the file\. If it must grow, raise its ceiling to 1982 \(its length plus 10%\) in tests\/support\/fixtures\/source-size-ceilings\.json, in this PR/)]);
    });

    test('a ceiling gives its file 10% room, and a file that grows within it passes', () => {
        expect(ceilingFor(2000)).toBe(2200);
        expect(ceilingFor(1801)).toBe(1982);
        expect(findProblems({ 'a.js': 2200 }, { thresholds, ceilings: { 'a.js': 2200 } })).toEqual([]);
    });

    test('a ceiling more than 5% above the length plus its room is stale, and 5% is not', () => {
        const problems = findProblems({ 'a.js': 2000, 'b.js': 2000 }, { thresholds, ceilings: { 'a.js': 2311, 'b.js': 2310 } });

        expect(problems).toEqual([expect.stringMatching(/^a\.js has 2000 lines, so its ceiling of 2311 leaves more than 10% room\. Lower the ceiling to 2200 in /)]);
    });

    test('a ceiling for a file that is under its threshold says that the entry may go', () => {
        const problems = findProblems({ 'a.js': 1200 }, { thresholds, ceilings: { 'a.js': 1800 } });

        expect(problems).toEqual([expect.stringContaining('or remove the entry, because the file is under the threshold')]);
    });

    test('an unlisted module of src/ over the threshold says that an upstream file goes into the upstream list', () => {
        const problems = findProblems({ 'src/new.js': 1501, 'src/small.js': 20 }, { thresholds, ceilings: {} });

        expect(problems).toEqual([expect.stringMatching(/^src\/new\.js has 1501 lines .* add it to "upstreamServerModules" in tests\/support\/fixtures\/source-size-ceilings\.json instead/)]);
    });

    test('a name in the upstream list that is not a file is a problem', () => {
        const problems = findMissingUpstreamModules(['src/here.js', 'src/gone.js'], file => file === 'src/here.js');

        expect(problems).toEqual([expect.stringMatching(/^src\/gone\.js is in "upstreamServerModules" .* Remove the entry\.$/)]);
    });

    test('a ceiling for a file that is not in scope is a problem', () => {
        const problems = findProblems({}, { thresholds, ceilings: { 'gone.js': 1800 } });

        expect(problems).toEqual([expect.stringMatching(/^gone\.js has a ceiling in .* Remove the entry\.$/)]);
    });
});

describe('the source size ratchet of SillyBunny\'s own scripts and stylesheets', () => {
    const scope = listScope();
    const lengths = Object.fromEntries(scope.map(file => [file, countLines(file)]));

    test('the fixture has a threshold for scripts and for stylesheets, and a whole number of lines for each ceiling', () => {
        expect(Object.keys(fixture.thresholds).sort()).toEqual(['script', 'stylesheet']);
        for (const value of [...Object.values(fixture.thresholds), ...Object.values(fixture.ceilings)]) {
            expect(Number.isInteger(value) && value > 0).toBe(true);
        }
    });

    test('the fixture records the SillyTavern commit that the upstream list was taken from', () => {
        expect(fixture.upstream).toEqual({ repository: 'SillyTavern/SillyTavern', branch: 'release', commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    });

    test('the scope holds the scripts and the stylesheets that the ratchet is for', () => {
        expect(scope).toEqual(expect.arrayContaining([
            'public/scripts/sillybunny-tabs.js',
            'public/scripts/sillybunny-editor/dialog.js',
            'public/scripts/extensions/in-chat-agents/agent-runner.js',
            'public/css/sillybunny-theme.css',
            'src/conversation-store.js',
        ]));
        expect(scope.filter(file => !/^(?:public\/(?:scripts|css)|src)\//.test(file))).toEqual([]);
    });

    test('every file that the fixture leaves out, and every upstream module that it names, is there', () => {
        const exists = file => fs.existsSync(path.join(repoRoot, file));

        expect(findMissingUpstreamModules(fixture.upstreamServerModules, exists)).toEqual([]);
        expect(Object.keys(fixture.excluded).filter(entry => !exists(entry))).toEqual([]);
        expect(Object.entries(fixture.excluded).filter(([, reason]) => typeof reason !== 'string' || reason.trim() === '')).toEqual([]);
    });

    test('the upstream modules are source files of src/ and are listed once, in order', () => {
        expect(fixture.upstreamServerModules.filter(file => !/^src\/.+\.js$/.test(file))).toEqual([]);
        expect(fixture.upstreamServerModules).toEqual([...new Set(fixture.upstreamServerModules)].sort());
    });

    test('no file is over its threshold, or over its ceiling, or has a ceiling that is stale', () => {
        expect(findProblems(lengths, fixture)).toEqual([]);
    });
});
