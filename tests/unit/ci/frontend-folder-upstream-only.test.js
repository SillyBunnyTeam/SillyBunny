import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixturePath = 'tests/support/fixtures/upstream-frontend-files.json';
const fixture = JSON.parse(fs.readFileSync(path.join(testsDirectory, 'support/fixtures/upstream-frontend-files.json'), 'utf8'));

/**
 * tests/frontend/ is SillyTavern's folder. A sync brings and changes its files, so a SillyBunny spec in it is one more
 * file that the next sync can overwrite or conflict with. The list names the files that SillyTavern has at the commit.
 *
 * @param {string[]} present The files of tests/frontend/.
 * @param {{ upstream: { commit: string }, files: string[] }} listing
 * @returns {string[]} One message for each thing that is wrong, each with what to do about it.
 */
function findProblems(present, { upstream, files }) {
    const problems = [];
    for (const file of present) {
        if (!files.includes(file)) {
            const kind = file.endsWith('.e2e.js') ? 'tests/e2e/<area>/' : 'tests/support/helpers/';
            problems.push(`tests/frontend/${file} is not a file of SillyTavern at ${upstream.commit.slice(0, 9)}. Put a SillyBunny file in ${kind}. If SillyTavern has this file, an upstream sync adds it to "files" and sets "upstream.commit" in ${fixturePath}.`);
        }
    }
    for (const file of files) {
        if (!present.includes(file)) {
            problems.push(`${file} is in "files" in ${fixturePath} and is not in tests/frontend/. If a sync removed it, remove the entry.`);
        }
    }
    return problems;
}

describe('the rules of the upstream-only folder tests/frontend/', () => {
    const listing = { upstream: { commit: '0123456789abcdef0123456789abcdef01234567' }, files: ['Macro.e2e.js', 'utils.js'] };

    test('the files of the list are all there is, and the folder passes', () => {
        expect(findProblems(['utils.js', 'Macro.e2e.js'], listing)).toEqual([]);
    });

    test('a spec that SillyTavern does not have is a problem, and says that it goes to tests/e2e/<area>/', () => {
        expect(findProblems(['Macro.e2e.js', 'utils.js', 'Ours.e2e.js'], listing)).toEqual([
            expect.stringMatching(/^tests\/frontend\/Ours\.e2e\.js is not a file of SillyTavern at 012345678\. Put a SillyBunny file in tests\/e2e\/<area>\/\./),
        ]);
    });

    test('a helper that SillyTavern does not have is a problem, and says that it goes to tests/support/helpers/', () => {
        expect(findProblems(['Macro.e2e.js', 'utils.js', 'shared.js'], listing)).toEqual([
            expect.stringMatching(/^tests\/frontend\/shared\.js is not a file of SillyTavern .* Put a SillyBunny file in tests\/support\/helpers\/\./),
        ]);
    });

    test('an entry for a file that is not in the folder is a problem', () => {
        expect(findProblems(['utils.js'], listing)).toEqual([expect.stringMatching(/^Macro\.e2e\.js is in "files" in tests\/support\/fixtures\/upstream-frontend-files\.json and is not in tests\/frontend\/\./)]);
    });
});

describe('the upstream-only folder tests/frontend/', () => {
    test('the list records the SillyTavern commit that it was taken from', () => {
        expect(fixture.upstream).toEqual({ repository: 'SillyTavern/SillyTavern', branch: 'release', commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    });

    test('the list names each file once, in order, without a folder', () => {
        expect(fixture.files).toEqual([...new Set(fixture.files)].sort());
        expect(fixture.files.filter(file => file.includes('/'))).toEqual([]);
    });

    test('tests/frontend/ holds the files of SillyTavern and no other', () => {
        const present = fs.readdirSync(path.join(testsDirectory, 'frontend'), { withFileTypes: true }).map(entry => (entry.isDirectory() ? `${entry.name}/` : entry.name));

        expect(findProblems(present, fixture)).toEqual([]);
    });
});
