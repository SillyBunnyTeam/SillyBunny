import { createHash } from 'node:crypto';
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
    blocksOfFile,
    buildBaseline,
    compareToBaseline,
    formatBaseline,
    formatProblems,
    hasCommit,
    isMarkerLine,
    listBlocks,
    listChangedFiles,
    readBaseline,
    readUpstreamCommit,
    shrinkBaseline,
} from '../../support/helpers/upstream-markers.js';
import { dropAmbientGitVariables, isolatedGitEnv } from '../../support/util/isolated-git-env.js';

// Every changed block of a file that SillyTavern has carries a `SillyBunny:` comment. The blocks that lacked one when the
// check was made are listed in tests/support/fixtures/upstream-marker-baseline.json, and that list only shrinks. The files are
// compared with the SillyTavern commit that tests/support/fixtures/source-size-ceilings.json records, which a sync moves. A file
// that SillyBunny moved to another path is listed under `movedFrom` in the same file, with its path at that commit.
//
// After a sync, or after a decision that a reviewer has seen, rebuild the baseline from `tests/`:
//   WRITE_UPSTREAM_MARKER_BASELINE=1 npm run test:unit -- upstream-markers
// To only drop the entries that a marker or an edit made stale (what a failure of this test asks for):
//   WRITE_UPSTREAM_MARKER_BASELINE=shrink npm run test:unit -- upstream-markers
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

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

describe('the blocks of a file', () => {
    /** The text of a file of these lines. */
    const text = (...lines) => `${lines.join('\n')}\n`;
    const filler = count => Array.from({ length: count }, (_, index) => `keep${index}();`);
    const upstream = text('one();', ...filler(8), 'two();');

    test('a block with a marker among its added lines is marked, with the line of its first change', () => {
        const ours = text('one();', '// SillyBunny: why', 'added();', ...filler(8), 'two();');

        expect(blocksOfFile('public/a.js', upstream, ours)).toEqual([{ file: 'public/a.js', line: 2, key: expect.stringMatching(/^[0-9a-f]{12}$/), marked: true, excerpt: '// SillyBunny: why' }]);
    });

    test('a block without a marker is unmarked, and a deletion is one too', () => {
        const ours = text('one();', ...filler(8).slice(1), 'two();', 'added();');

        expect(blocksOfFile('src/b.js', upstream, ours)).toEqual([
            expect.objectContaining({ file: 'src/b.js', line: 2, marked: false, excerpt: '- keep0();' }),
            expect.objectContaining({ file: 'src/b.js', line: 10, marked: false, excerpt: 'added();' }),
        ]);
    });

    test('a marker that is only in a removed line, or only in an unchanged line, does not mark the block', () => {
        const before = text('// SillyBunny: in an unchanged line', 'old();', '// SillyBunny: in a removed line');
        const ours = text('// SillyBunny: in an unchanged line', 'new();');

        expect(blocksOfFile('src/b.js', before, ours).map(block => block.marked)).toEqual([false]);
    });

    test('changes six unchanged lines apart are one block, and seven apart are two', () => {
        const apart = count => blocksOfFile('src/b.js', text('a();', ...filler(count), 'b();'), text('a2();', ...filler(count), 'b2();'));

        expect(apart(6)).toHaveLength(1);
        expect(apart(7)).toHaveLength(2);
    });

    test('the key follows the text of the change, not its place or the order of its lines, and two equal blocks get two keys', () => {
        const [first] = blocksOfFile('src/b.js', text('a();', 'c();'), text('b();', 'd();', 'c();'));
        const [moved] = blocksOfFile('src/b.js', text('x();', ...filler(20), 'a();', 'c();'), text('x();', ...filler(20), 'd();', 'b();', 'c();'));
        const twice = blocksOfFile('src/b.js', text('a();', ...filler(20), 'a();'), text('b();', ...filler(20), 'b();'));

        expect(moved.key).toBe(first.key);
        expect(moved.line).toBeGreaterThan(first.line);
        expect(twice.map(block => block.key)).toEqual([twice[0].key, `${twice[0].key}~2`]);
    });

    test('a line break of a checkout with CRLF, whitespace inside a line and blank lines do not change the blocks', () => {
        const ours = text('one();', 'added();', ...filler(8), 'two();');
        const plain = blocksOfFile('src/b.js', upstream, ours);

        expect(blocksOfFile('src/b.js', upstream, ours.replace(/\n/g, '\r\n'))).toEqual(plain);
        expect(blocksOfFile('src/b.js', upstream, text('', 'one();', '', 'added();', ...filler(8), '', 'two();'))).toEqual(plain.map(block => ({ ...block, line: 4 })));
        expect(blocksOfFile('src/b.js', upstream, upstream.replace('one();', '    one( );\t'))).toEqual([]);
        expect(blocksOfFile('src/b.js', upstream, `\n${upstream}\n\n`)).toEqual([]);
    });

    // Git 2.53 and git 2.56 aligned this closing brace in two ways with the same options, and the two ways gave two keys.
    test('a closing brace that a new return statement could stand before or after is one block with the added lines only', () => {
        const before = text('        } else {', '            warn(name);', '        }', '    }', '}');
        const ours = text('        } else {', '            warn(name);', '            return false;', '        }', '', '        return true;', '    }', '}');
        const expectedKey = createHash('sha1').update(JSON.stringify([[], ['return false;', 'return true;']])).digest('hex').slice(0, 12);

        expect(blocksOfFile('public/a.js', before, ours)).toEqual([{ file: 'public/a.js', line: 3, key: expectedKey, marked: false, excerpt: 'return false;' }]);
    });

    test('lines that repeat do not move a change: a block that moves its text elsewhere keeps its key', () => {
        const before = text('function f() {', '    return 1;', '}', 'function g() {', '    return 2;', '}');
        const ours = text('function f() {', '    return 1;', '}', 'function g() {', '    log();', '    return 2;', '}');

        expect(blocksOfFile('src/b.js', before, ours)).toEqual([expect.objectContaining({ line: 5, excerpt: 'log();' })]);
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
        expect(formatProblems(comparison)[0]).toMatch(/^src\/b\.js is listed in tests\/support\/fixtures\/upstream-marker-baseline\.json with the block "change aaa" \(aaa\), and the file has no such block any more: it was marked, changed or removed\. Remove the entry: run `WRITE_UPSTREAM_MARKER_BASELINE=shrink npm run test:unit -- upstream-markers` from tests\/, which only removes entries\.$/);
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

    test('the blocks do not depend on the diff settings of the repository or of the git version', () => {
        write('public/scripts/chat.js', read('public/scripts/chat.js').replace('b2();', 'b2();\n    extra();'));
        const blocks = listBlocks(root, commit, EXEMPT);
        git('config', 'diff.algorithm', 'minimal');
        git('config', 'diff.indentHeuristic', 'true');
        git('config', 'diff.context', '9');
        git('config', 'diff.ignoreBlankLines', 'false');
        const changed = listBlocks(root, commit, EXEMPT);
        git('config', '--unset', 'diff.algorithm');
        git('config', '--unset', 'diff.indentHeuristic');
        git('config', '--unset', 'diff.context');
        git('config', '--unset', 'diff.ignoreBlankLines');
        reset();

        expect(blocks).toHaveLength(1);
        expect(changed).toEqual(blocks);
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

    test('a file that SillyBunny moved is compared with its copy at the old path when movedFrom names it, and its blocks carry the new path', () => {
        git('mv', 'public/scripts/chat.js', 'public/scripts/chat-moved.js');
        write('public/scripts/chat-moved.js', read('public/scripts/chat-moved.js').replace('b2();', 'b2();\n    extra();'));
        const unlisted = listBlocks(root, commit, EXEMPT);
        const listed = listBlocks(root, commit, EXEMPT, { 'public/scripts/chat-moved.js': 'public/scripts/chat.js' });
        git('mv', 'public/scripts/chat-moved.js', 'public/scripts/chat.js');
        reset();

        expect(unlisted).toEqual([]);
        expect(listed).toEqual([expect.objectContaining({ file: 'public/scripts/chat-moved.js', marked: false, excerpt: 'extra();' })]);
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
    const blocks = listBlocks(repoRoot, upstreamCommit, Object.keys(baseline.exempt), baseline.movedFrom);

    if (process.env[WRITE_SWITCH]) {
        test(`${WRITE_SWITCH} writes the baseline`, () => {
            const next = process.env[WRITE_SWITCH] === 'shrink' ? shrinkBaseline(blocks, baseline) : buildBaseline(blocks, { upstreamCommit, exempt: baseline.exempt, movedFrom: baseline.movedFrom });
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
