import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The areas of tests/unit/ and tests/e2e/. A new area is an edit of this list, made in the pull request that needs it. */
const AREAS = ['android', 'art', 'chat', 'ci', 'connections', 'conversation', 'data', 'dialogs', 'editors', 'extensions', 'home', 'lists', 'mobile', 'server', 'settings'];

/** The folders of tests/ that hold no test of their own kind and that tests/unit/ or tests/e2e/ replace. */
const OLD_FOLDERS = { helpers: 'support/helpers', util: 'support/util', fixtures: 'support/fixtures' };

/** Folders that a test run or an install writes; they are not in git and are not part of the layout. */
const GENERATED_FOLDERS = new Set(['node_modules', 'test-results', 'playwright-report', 'blob-report', 'coverage']);

/** The files that stay in the root of tests/ because a tool finds them there. */
const ROOT_FILE = /^(?:playwright(?:\.[a-z]+)?\.config\.js|jest\.config\.json|e2e-[a-z-]+\.js|package(?:-lock)?\.json|jsconfig\.json|\.eslintrc\.cjs|\.npmrc|eslint-support-guards\.cjs|runtime-parity\.js|capture-screenshots\.js)$/;

/** Folders whose own layout is not this test's business. */
const OPEN_FOLDERS = new Set(['audit', 'foundation', 'frontend', 'android-smoke']);

const isArea = name => AREAS.includes(name);

/**
 * @param {string[]} files Paths below tests/, with `/` as the separator.
 * @returns {string[]} One message for each file that is not where the layout puts it, each with where it goes.
 */
function findLayoutProblems(files) {
    const problems = [];
    for (const file of files) {
        const parts = file.split('/');
        const name = parts.at(-1);
        const isUnit = name.endsWith('.test.js');
        const isSpec = name.endsWith('.e2e.js');
        const [top, area] = parts;

        if (parts.length === 1) {
            if (isUnit) {
                problems.push(`${file}: a unit test in the root of tests/. Put it in tests/unit/<area>/ (areas: ${AREAS.join(', ')}).`);
            } else if (isSpec) {
                problems.push(`${file}: a spec in the root of tests/. Put it in tests/e2e/<area>/ (areas: ${AREAS.join(', ')}).`);
            } else if (!ROOT_FILE.test(name)) {
                problems.push(`${file}: a file in the root of tests/ that no tool needs there. Support code goes to tests/support/, and a config or entry point that a tool finds in the root is added to ROOT_FILE in tests/unit/ci/test-layout.test.js.`);
            }
            continue;
        }
        if (top in OLD_FOLDERS) {
            problems.push(`${file}: tests/${top}/ is gone. Put the file in tests/${OLD_FOLDERS[top]}/.`);
            continue;
        }
        if (isUnit && top !== 'unit') {
            problems.push(`${file}: a unit test outside tests/unit/. Put it in tests/unit/<area>/.`);
            continue;
        }
        if (isSpec && !['e2e', 'audit', 'foundation', 'frontend'].includes(top)) {
            problems.push(`${file}: a spec outside tests/e2e/. Put it in tests/e2e/<area>/.`);
            continue;
        }
        if (top === 'unit' || top === 'e2e') {
            const kindName = top === 'unit' ? '.test.js' : '.e2e.js';
            if (!isArea(area) || parts.length < 3) {
                problems.push(`${file}: tests/${top}/ holds one folder for each area and nothing else. Put the file in tests/${top}/<area>/ (areas: ${AREAS.join(', ')}).`);
            } else if (parts.length === 4 && parts[2] === '__snapshots__' && top === 'unit' && name.endsWith('.test.js.snap')) {
                continue;
            } else if (parts.length !== 3) {
                problems.push(`${file}: tests/${top}/<area>/ has no folders of its own. Put the file directly in tests/${top}/${area}/.`);
            } else if (!name.endsWith(kindName)) {
                problems.push(`${file}: tests/${top}/ holds ${kindName} files only. Put support code in tests/support/.`);
            }
            continue;
        }
        if (top === 'support') {
            const ok = parts.length === 2 ? name.endsWith('.js') : ['app', 'helpers', 'util', 'fixtures'].includes(area);
            if (!ok) {
                problems.push(`${file}: tests/support/ holds app/, helpers/, util/ and fixtures/, and modules of its own. Put the file in one of them.`);
            }
            continue;
        }
        if (!OPEN_FOLDERS.has(top)) {
            problems.push(`${file}: tests/${top}/ is not a folder of the layout. The folders are unit/, e2e/, support/, audit/, foundation/, frontend/ and android-smoke/.`);
        }
    }
    return problems;
}

function listFiles(directory, prefix = '') {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            return GENERATED_FOLDERS.has(entry.name) ? [] : listFiles(path.join(directory, entry.name), relative);
        }
        return [relative];
    });
}

describe('the rules of the layout of tests/', () => {
    test('a unit test, a spec, a helper or a stray file in the root of tests/ is a problem, and a config that a tool finds there is not', () => {
        const problems = findLayoutProblems(['old.test.js', 'old.e2e.js', 'stray.js', 'playwright.config.js', 'playwright.webkit.config.js', 'e2e-servers.js', 'package.json']);

        expect(problems).toEqual([
            expect.stringMatching(/^old\.test\.js: a unit test in the root of tests\/\. Put it in tests\/unit\/<area>\//),
            expect.stringMatching(/^old\.e2e\.js: a spec in the root of tests\/\. Put it in tests\/e2e\/<area>\//),
            expect.stringMatching(/^stray\.js: a file in the root of tests\/ that no tool needs there\./),
        ]);
    });

    test('a unit test or a spec stands in the folder of an area, one level down, and nowhere else', () => {
        const problems = findLayoutProblems([
            'unit/chat/a.test.js',
            'unit/chat/__snapshots__/a.test.js.snap',
            'e2e/dialogs/b.e2e.js',
            'unit/a.test.js',
            'unit/nonsense/a.test.js',
            'unit/chat/deeper/a.test.js',
            'e2e/b.e2e.js',
            'e2e/dialogs/helper.js',
            'unit/chat/helper.js',
            'unit/chat/c.e2e.js',
            'e2e/chat/__snapshots__/a.test.js.snap',
        ]);

        expect(problems.map(problem => problem.split(':')[0])).toEqual([
            'unit/a.test.js', 'unit/nonsense/a.test.js', 'unit/chat/deeper/a.test.js', 'e2e/b.e2e.js', 'e2e/dialogs/helper.js', 'unit/chat/helper.js', 'unit/chat/c.e2e.js', 'e2e/chat/__snapshots__/a.test.js.snap',
        ]);
    });

    test('a unit test outside tests/unit/ and a spec outside the folders of specs are problems', () => {
        const problems = findLayoutProblems(['support/helpers/x.test.js', 'android-smoke/x.test.js', 'support/helpers/y.e2e.js', 'audit/z.e2e.js', 'foundation/z.e2e.js', 'frontend/z.e2e.js']);

        expect(problems).toEqual([
            expect.stringMatching(/^support\/helpers\/x\.test\.js: a unit test outside tests\/unit\//),
            expect.stringMatching(/^android-smoke\/x\.test\.js: a unit test outside tests\/unit\//),
            expect.stringMatching(/^support\/helpers\/y\.e2e\.js: a spec outside tests\/e2e\//),
        ]);
    });

    test('the old folders helpers, util and fixtures say where they went', () => {
        const problems = findLayoutProblems(['helpers/a.js', 'util/b.js', 'fixtures/c.json', 'helpers/surfaces/d.js']);

        expect(problems).toEqual([
            'helpers/a.js: tests/helpers/ is gone. Put the file in tests/support/helpers/.',
            'util/b.js: tests/util/ is gone. Put the file in tests/support/util/.',
            'fixtures/c.json: tests/fixtures/ is gone. Put the file in tests/support/fixtures/.',
            'helpers/surfaces/d.js: tests/helpers/ is gone. Put the file in tests/support/helpers/.',
        ]);
    });

    test('tests/support/ holds its four folders and modules of its own, and a folder that is not in the layout is a problem', () => {
        const problems = findLayoutProblems(['support/engines.js', 'support/app/boot.js', 'support/helpers/a/b.js', 'support/other/x.js', 'support/readme.md', 'misc/x.js', 'audit/a.js', 'android-smoke/b.js']);

        expect(problems.map(problem => problem.split(':')[0])).toEqual(['support/other/x.js', 'support/readme.md', 'misc/x.js']);
    });
});

describe('the layout of tests/', () => {
    test('every file stands where the layout puts it', () => {
        expect(findLayoutProblems(listFiles(testsDirectory))).toEqual([]);
    });
});
