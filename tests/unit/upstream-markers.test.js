import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import {
    BASELINE_PATH,
    UPSTREAM_RECORD_PATH,
    WRITE_SWITCH,
    buildBaseline,
    compareToBaseline,
    formatBaseline,
    formatProblems,
    hasCommit,
    isMarkerLine,
    listBlocks,
    listChangedFiles,
    parseBlocks,
    readBaseline,
    readUpstreamCommit,
    shrinkBaseline,
} from '../helpers/upstream-markers.js';
import { dropAmbientGitVariables, isolatedGitEnv } from '../util/isolated-git-env.js';

// Every changed block of a file that SillyTavern has carries a `SillyBunny:` comment. The blocks that lacked one when the
// check was made are listed in tests/fixtures/upstream-marker-baseline.json, and that list only shrinks. The files are
// compared with the SillyTavern commit that tests/fixtures/source-size-ceilings.json records, which a sync moves.
//
// After a sync, or after a decision that a reviewer has seen, rebuild the baseline from `tests/`:
//   WRITE_UPSTREAM_MARKER_BASELINE=1 npm run test:unit -- upstream-markers
// To only drop the entries that a marker or an edit made stale (what a failure of this test asks for):
//   WRITE_UPSTREAM_MARKER_BASELINE=shrink npm run test:unit -- upstream-markers
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A unified diff of one file, as `git diff -U3` prints it. */
const diffOf = (file, ...hunks) => `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n${hunks.join('\n')}\n`;

describe('what counts as a marker', () => {
    test.each([
        ['// SillyBunny: keep the reply in place'],
        ['    /* SillyBunny: keep the reply in place */'],
        [' * SillyBunny: continues a block comment'],
        ['/** SillyBunny: opens a doc comment'],
        ['<!-- SillyBunny: markup -->'],
        ['# SillyBunny: a workflow, a script or a Dockerfile'],
        ['    uses: x # SillyBunny: after a value'],
        ['REM SillyBunny: a batch file'],
        [':: SillyBunny: a batch file'],
        ['// SillyBunny divergence: the older spelling'],
    ])('%s', (line) => {
        expect(isMarkerLine(line)).toBe(true);
    });

    test.each([
        ['toast.info(\'SillyBunny: saved\');'],
        ['const label = `SillyBunny: ${name}`;'],
        ['// sillybunny: lower case is a custom property prefix'],
        ['// SillyBunny keeps the reply in place'],
    ])('%s', (line) => {
        expect(isMarkerLine(line)).toBe(false);
    });
});

describe('the blocks of a diff', () => {
    const marked = diffOf('public/a.js', '@@ -10,3 +10,4 @@ function a() {\n   one();\n+    // SillyBunny: why\n+    two();\n   three();\n   four();');

    test('a hunk with a marker among its added lines is marked, with the line of its first change', () => {
        expect(parseBlocks(marked)).toEqual([{ file: 'public/a.js', line: 11, key: expect.stringMatching(/^[0-9a-f]{12}$/), marked: true, excerpt: '// SillyBunny: why' }]);
    });

    test('a hunk without a marker is unmarked, and a deletion has one too', () => {
        const diff = diffOf('src/b.js', '@@ -5,4 +5,3 @@\n a\n-removed();\n b\n c', '@@ -20,3 +19,4 @@\n x\n+added();\n y\n z');

        expect(parseBlocks(diff)).toEqual([
            expect.objectContaining({ file: 'src/b.js', line: 6, marked: false, excerpt: '- removed();' }),
            expect.objectContaining({ file: 'src/b.js', line: 20, marked: false, excerpt: 'added();' }),
        ]);
    });

    test('a marker that is only in a removed line, or only in a context line, does not mark the hunk', () => {
        const diff = diffOf('src/b.js', '@@ -5,4 +5,4 @@\n // SillyBunny: in a context line\n-old();\n+new();\n b\n c');

        expect(parseBlocks(diff).map(block => block.marked)).toEqual([false]);
    });

    test('the key follows the text of the change, not its place, and two equal blocks get two keys', () => {
        const hunk = '@@ -1,2 +1,2 @@\n-a();\n+b();\n c';
        const [first] = parseBlocks(diffOf('src/b.js', hunk));
        const moved = parseBlocks(diffOf('src/b.js', '@@ -40,2 +44,2 @@\n-a();\n+b();\n c'));
        const twice = parseBlocks(diffOf('src/b.js', hunk, '@@ -9,2 +9,2 @@\n-a();\n+b();\n c'));

        expect(moved[0].key).toBe(first.key);
        expect(moved[0].line).toBe(44);
        expect(twice.map(block => block.key)).toEqual([first.key, `${first.key}~2`]);
    });

    test('a line break of a checkout with CRLF does not change the key', () => {
        const lf = parseBlocks(diffOf('src/b.js', '@@ -1,2 +1,2 @@\n-a();\n+b();\n c'));
        const crlf = parseBlocks(diffOf('src/b.js', '@@ -1,2 +1,2 @@\r\n-a();\r\n+b();\r\n c').replace(/\n/g, '\r\n'));

        expect(crlf.map(block => block.key)).toEqual(lf.map(block => block.key));
    });

    test('an added line that looks like a file header does not start a file', () => {
        const diff = diffOf('src/b.js', '@@ -1,1 +1,2 @@\n a\n++++ b/other.js');

        expect(parseBlocks(diff).map(block => block.file)).toEqual(['src/b.js']);
    });
});

describe('the comparison with the baseline', () => {
    const block = (file, key, extra = {}) => ({ file, line: 7, key, marked: false, excerpt: `change ${key}`, ...extra });
    const baseline = { upstreamCommit: 'abc', exempt: { '**/*.json': 'data' }, unmarked: { 'src/b.js': { aaa: 'change aaa', bbb: 'change bbb' }, 'public/a.js': { ccc: 'change ccc' } } };

    test('a block that is listed passes, and so does a block that is marked', () => {
        const comparison = compareToBaseline([block('src/b.js', 'aaa'), block('src/b.js', 'new', { marked: true })], baseline);

        expect(comparison.added).toEqual([]);
    });

    test('a new unmarked block names its file and line and says what to write', () => {
        const problems = formatProblems(compareToBaseline([block('src/b.js', 'fresh')], baseline)).filter(text => text.startsWith('src/b.js:7 '));

        expect(problems).toEqual([expect.stringMatching(/^src\/b\.js:7 changes SillyTavern's file and has no "SillyBunny:" comment: "change fresh"\. .*begins "SillyBunny: " and says why .*docs\/UPSTREAM-TOUCH-LEDGER\.md\.$/)]);
    });

    test('a listed block that the file does not have any more is stale and says how to remove it', () => {
        const comparison = compareToBaseline([block('src/b.js', 'aaa-marked', { marked: true }), block('src/b.js', 'bbb')], baseline);

        expect(comparison.stale).toEqual([
            { file: 'src/b.js', key: 'aaa', excerpt: 'change aaa' },
            { file: 'public/a.js', key: 'ccc', excerpt: 'change ccc' },
        ]);
        expect(formatProblems(comparison)[0]).toMatch(/^src\/b\.js is listed in tests\/fixtures\/upstream-marker-baseline\.json with the block "change aaa" \(aaa\), and the file has no such block any more: it was marked, changed or removed\. Remove the entry: run `WRITE_UPSTREAM_MARKER_BASELINE=shrink npm run test:unit -- upstream-markers` from tests\/, which only removes entries\.$/);
    });

    test('shrinking removes the entries that are marked or gone and adds none', () => {
        const blocks = [block('src/b.js', 'aaa', { marked: true }), block('src/b.js', 'bbb'), block('src/b.js', 'unlisted')];
        const shrunk = shrinkBaseline(blocks, baseline);

        expect(shrunk).toEqual({ ...baseline, unmarked: { 'src/b.js': { bbb: 'change bbb' } } });
    });

    test('building the baseline lists the unmarked blocks in the order of the file, and the same tree gives the same text', () => {
        const blocks = [block('src/z.js', 'k2'), block('src/z.js', 'k1'), block('src/z.js', 'k3', { marked: true }), block('public/a.js', 'k4')];
        const record = { upstreamCommit: 'abc', exempt: baseline.exempt };

        expect(Object.keys(buildBaseline(blocks, record).unmarked)).toEqual(['public/a.js', 'src/z.js']);
        expect(Object.keys(buildBaseline(blocks, record).unmarked['src/z.js'])).toEqual(['k2', 'k1']);
        expect(formatBaseline(buildBaseline(blocks, record))).toBe(formatBaseline(buildBaseline([...blocks], record)));
    });
});

describe('a repository with a SillyTavern commit and changes of SillyBunny', () => {
    const UPSTREAM_FILES = {
        'public/scripts/chat.js': ['a', 'b', 'c'].map(name => `function ${name}() {\n    ${name}1();\n${'    // Unchanged filler.\n'.repeat(12)}    ${name}2();\n}\n`).join('\n'),
        'src/endpoints/chats.js': 'export function load() {\n    return 1;\n}\n',
        '.github/workflows/checks.yml': 'name: Checks\non: push\njobs:\n  unit:\n    runs-on: ubuntu-latest\n',
        'public/locales/en.json': '{\n    "a": "A"\n}\n',
        'public/lib/vendored.js': 'var v = 1;\n',
    };
    const EXEMPT = ['**/*.json', 'public/lib/**'];

    let root;
    let commit;
    let restoreEnv;
    const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: isolatedGitEnv(), encoding: 'utf8' }).trim();
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
    };
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const reset = () => git('checkout', '--', '.');
    const problemsOf = (baseline = { unmarked: {} }) => formatProblems(compareToBaseline(listBlocks(root, commit, EXEMPT), baseline));

    beforeAll(() => {
        restoreEnv = dropAmbientGitVariables();
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-markers-')));
        git('init', '--quiet');
        git('config', 'core.autocrlf', 'false');
        for (const [file, text] of Object.entries(UPSTREAM_FILES)) {
            write(file, text);
        }
        git('add', '.');
        git('commit', '--quiet', '-m', 'upstream');
        commit = git('rev-parse', 'HEAD');
    });

    afterEach(() => {
        git('rm', '--quiet', '--cached', '--ignore-unmatch', 'public/scripts/sillybunny-new.js');
        fs.rmSync(path.join(root, 'public/scripts/sillybunny-new.js'), { force: true });
        git('checkout', '--', '.');
    });

    afterAll(() => {
        restoreEnv();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('an unchanged tree has no blocks', () => {
        expect(listBlocks(root, commit, EXEMPT)).toEqual([]);
    });

    test('an unmarked change in a file of public/, one of src/ and one of a workflow each fail, with the file and the line', () => {
        write('public/scripts/chat.js', read('public/scripts/chat.js').replace('b2();', 'b2();\n    extra();'));
        write('src/endpoints/chats.js', read('src/endpoints/chats.js').replace('return 1;', 'return 2;'));
        write('.github/workflows/checks.yml', read('.github/workflows/checks.yml').replace('ubuntu-latest', 'ubuntu-24.04'));

        expect(problemsOf()).toEqual([
            expect.stringMatching(/^\.github\/workflows\/checks\.yml:5 changes SillyTavern's file and has no "SillyBunny:" comment: "runs-on: ubuntu-24\.04"\./),
            expect.stringMatching(/^public\/scripts\/chat\.js:33 changes SillyTavern's file and has no "SillyBunny:" comment: "extra\(\);"\./),
            expect.stringMatching(/^src\/endpoints\/chats\.js:2 changes SillyTavern's file and has no "SillyBunny:" comment: "return 2;"\./),
        ]);
        reset();
    });

    test('a marker in the same hunk passes, and so does one with six unchanged lines between it and the change, but not seven', () => {
        const filler = '    // Unchanged filler.\n';
        const markedAfter = count => read('public/scripts/chat.js').replace(filler.repeat(count), `${filler.repeat(count)}    // SillyBunny: why\n`).replace('    a2();', '    extra();\n    a2();');

        write('public/scripts/chat.js', read('public/scripts/chat.js').replace('a1();', 'a1();\n    // SillyBunny: why\n    extra();'));
        expect(problemsOf()).toEqual([]);
        reset();

        write('public/scripts/chat.js', markedAfter(6));
        expect(problemsOf()).toEqual([]);
        reset();

        write('public/scripts/chat.js', markedAfter(5));
        expect(problemsOf()).toEqual([expect.stringMatching(/^public\/scripts\/chat\.js:\d+ changes SillyTavern's file/)]);
    });

    test('a marker in a hunk that is further away does not cover another hunk', () => {
        write('public/scripts/chat.js', read('public/scripts/chat.js').replace('a1();', 'a1();\n    // SillyBunny: why\n    extra();').replace('b2();', 'b2();\n    extra();'));

        expect(problemsOf()).toEqual([expect.stringMatching(/^public\/scripts\/chat\.js:\d+ changes SillyTavern's file/)]);
    });

    test('a marker at the top of the file does not cover a change that is further down', () => {
        write('public/scripts/chat.js', `// SillyBunny: this file differs\n${read('public/scripts/chat.js').replace('c2();', 'c2();\n    extra();')}`);

        expect(problemsOf()).toHaveLength(1);
        reset();
    });

    test('a change of whitespace, of blank lines or of the line endings alone is not a block', () => {
        write('public/scripts/chat.js', read('public/scripts/chat.js').replace(/\n/g, '\r\n'));
        expect(listBlocks(root, commit, EXEMPT)).toEqual([]);
        reset();

        write('public/scripts/chat.js', read('public/scripts/chat.js').replace('    a1();', '        a1();\n\n'));
        expect(listBlocks(root, commit, EXEMPT)).toEqual([]);
        reset();
    });

    test('a checkout with CRLF and autocrlf on does not differ in every line', () => {
        git('config', 'core.autocrlf', 'true');
        write('public/scripts/chat.js', read('public/scripts/chat.js').replace(/\n/g, '\r\n'));
        const blocks = listBlocks(root, commit, EXEMPT);
        git('config', 'core.autocrlf', 'false');
        reset();

        expect(blocks).toEqual([]);
    });

    test('a file that the exemptions name, a file that SillyBunny added and one that it deleted are not compared', () => {
        write('public/locales/en.json', '{\n    "a": "B"\n}\n');
        write('public/lib/vendored.js', 'var v = 2;\n');
        write('public/scripts/sillybunny-new.js', 'export const own = 1;\n');
        git('add', 'public/scripts/sillybunny-new.js');
        fs.rmSync(path.join(root, 'src/endpoints/chats.js'));

        expect(listBlocks(root, commit, EXEMPT)).toEqual([]);
        expect(listChangedFiles(root, commit).sort()).toEqual(['public/lib/vendored.js', 'public/locales/en.json']);
        git('rm', '--quiet', '--cached', 'public/scripts/sillybunny-new.js');
        fs.rmSync(path.join(root, 'public/scripts/sillybunny-new.js'));
        reset();
    });

    test('a marker planted on a listed block makes its entry stale, and the shrunk baseline passes', () => {
        write('src/endpoints/chats.js', read('src/endpoints/chats.js').replace('return 1;', 'return 2;'));
        const baseline = buildBaseline(listBlocks(root, commit, EXEMPT), { upstreamCommit: commit, exempt: {} });
        expect(problemsOf(baseline)).toEqual([]);

        write('src/endpoints/chats.js', read('src/endpoints/chats.js').replace('return 2;', '// SillyBunny: why\n    return 2;'));
        const problems = problemsOf(baseline);
        const shrunk = shrinkBaseline(listBlocks(root, commit, EXEMPT), baseline);
        reset();

        expect(problems).toEqual([expect.stringMatching(/^src\/endpoints\/chats\.js is listed in .* and the file has no such block any more: it was marked, changed or removed\./)]);
        expect(shrunk.unmarked).toEqual({});
    });

    test('the clone that lacks the commit is told so by hasCommit', () => {
        expect(hasCommit(root, commit)).toBe(true);
        expect(hasCommit(root, '0'.repeat(40))).toBe(false);
    });
});

describe('the changes of SillyBunny to the files of SillyTavern in this repository', () => {
    const upstreamCommit = readUpstreamCommit(repoRoot);

    test('the clone has the SillyTavern commit that the last sync merged', () => {
        const problems = hasCommit(repoRoot, upstreamCommit) ? [] : [`This clone has no SillyTavern commit ${upstreamCommit} (the commit that ${UPSTREAM_RECORD_PATH} records), so the check of the "SillyBunny:" markers cannot compare any file. A shallow clone is the usual cause: run \`git fetch --no-tags --unshallow\`, or set \`fetch-depth: 0\` on the checkout step of the CI job that runs the unit tests. This test does not skip, because a skipped check passes every pull request.`];

        expect(problems).toEqual([]);
    });

    if (!hasCommit(repoRoot, upstreamCommit)) {
        return;
    }

    const baseline = readBaseline(repoRoot);
    const blocks = listBlocks(repoRoot, upstreamCommit, Object.keys(baseline.exempt));

    if (process.env[WRITE_SWITCH]) {
        test(`${WRITE_SWITCH} writes the baseline`, () => {
            const next = process.env[WRITE_SWITCH] === 'shrink' ? shrinkBaseline(blocks, baseline) : buildBaseline(blocks, { upstreamCommit, exempt: baseline.exempt });
            fs.writeFileSync(path.join(repoRoot, BASELINE_PATH), formatBaseline(next));

            expect(fs.existsSync(path.join(repoRoot, BASELINE_PATH))).toBe(true);
        });
        return;
    }

    test(`${BASELINE_PATH} was made for the SillyTavern commit that ${UPSTREAM_RECORD_PATH} records`, () => {
        const problems = baseline.upstreamCommit === upstreamCommit ? [] : [`${BASELINE_PATH} was made for ${baseline.upstreamCommit}, and ${UPSTREAM_RECORD_PATH} records ${upstreamCommit}. A SillyTavern sync moves the record, so rebuild the baseline in the same pull request: \`${WRITE_SWITCH}=1 npm run test:unit -- upstream-markers\` from tests/. Use it only after a sync or after a decision that a reviewer has seen, because it accepts every unmarked block that the tree has.`];

        expect(problems).toEqual([]);
    });

    test('every exemption has a reason and names a file that differs from SillyTavern\'s', () => {
        const files = listChangedFiles(repoRoot, upstreamCommit);
        const globToRegExp = glob => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*\*\//g, '\0').replace(/\*\*/g, '\x01').replace(/\*/g, '[^/]*')
            .replace(/\0/g, '(?:.*/)?').replace(/\x01/g, '.*')}$`);

        expect(Object.entries(baseline.exempt).filter(([, reason]) => typeof reason !== 'string' || reason.trim() === '')).toEqual([]);
        expect(Object.keys(baseline.exempt).filter(pattern => !files.some(file => globToRegExp(pattern).test(file)))).toEqual([]);
    });

    test('every file in the baseline still differs from the copy of SillyTavern', () => {
        const files = new Set(blocks.map(block => block.file));

        expect(Object.keys(baseline.unmarked).filter(file => !files.has(file))).toEqual([]);
    });

    test('every changed block of a file of SillyTavern carries a "SillyBunny:" comment, or is in the baseline, and nothing in the baseline is out of date', () => {
        const problems = formatProblems(compareToBaseline(blocks, baseline));

        expect(problems).toEqual([]);
    });
});
