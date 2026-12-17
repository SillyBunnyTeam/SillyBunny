import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { collectFrontendAssetSnapshot } from '../../../scripts/check-frontend-budgets.js';
import { COMPOSED_SHEETS, composeStylesheets, partsDirectoryOf } from '../../../scripts/compose-stylesheets.js';
import { run } from '../../../scripts/stamp-css-cache-keys.js';
import { isExcludedFrontendPublicPath } from '../../../src/frontend-assets.js';

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const SHEET = COMPOSED_SHEETS[0];

let repoRoot;
let publicRoot;

function put(relativePath, text) {
    const target = path.join(publicRoot, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
}

function read(relativePath) {
    return fs.readFileSync(path.join(publicRoot, relativePath), 'utf8');
}

function putParts(parts) {
    for (const [name, text] of Object.entries(parts)) {
        put(`${partsDirectoryOf(SHEET)}/${name}`, text);
    }
}

beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-css-'));
    publicRoot = path.join(repoRoot, 'public');
    fs.mkdirSync(publicRoot);
});

afterEach(() => {
    fs.rmSync(repoRoot, { recursive: true, force: true });
});

describe('the sheets of this repository', () => {
    test('each composed sheet is the join of its parts', () => {
        const { problems, texts } = composeStylesheets(`${REPOSITORY}public`);

        // A scan that read no part would pass without checking anything.
        expect([...texts.keys()]).toEqual([...COMPOSED_SHEETS]);
        expect(problems.map(problem => problem.message).join('\n')).toBe('');
    });

    test('the build and the inputs hash leave the part folders out, because the page links the composed sheet', () => {
        for (const sheet of COMPOSED_SHEETS) {
            expect(isExcludedFrontendPublicPath(partsDirectoryOf(sheet))).toBe(true);
            expect(isExcludedFrontendPublicPath(`${partsDirectoryOf(sheet)}/010-x.css`)).toBe(true);
            expect(isExcludedFrontendPublicPath(sheet)).toBe(false);
        }
    });
});

describe('npm run stamp:css', () => {
    function silence(callback) {
        const originals = [console.log, console.error];
        console.log = console.error = () => {};
        try {
            return callback();
        } finally {
            [console.log, console.error] = originals;
        }
    }

    test('composes the sheet before it hashes it, so that a link carries the key of the composed text', () => {
        putParts({ '010-a.css': '.a {}\n' });
        put('index.html', `<link rel="stylesheet" href="${SHEET}">\n`);

        expect(silence(() => run([], repoRoot))).toBe(0);

        const key = /\?v=([0-9a-f]{10})/.exec(read('index.html'))?.[1];
        expect(key).toBeDefined();
        expect(silence(() => run(['--check'], repoRoot))).toBe(0);

        putParts({ '010-a.css': '.a { color: red; }\n' });
        expect(silence(() => run(['--check'], repoRoot))).toBe(1);
        expect(silence(() => run([], repoRoot))).toBe(0);
        expect(read('index.html')).not.toContain(key);
    });

    test('stops, and writes no key, when the sheet was edited by hand', () => {
        putParts({ '010-a.css': '.a {}\n' });
        put('index.html', `<link rel="stylesheet" href="${SHEET}">\n`);
        silence(() => run([], repoRoot));
        const stamped = read('index.html');
        put(SHEET, `${read(SHEET)}.extra {}\n`);

        expect(silence(() => run([], repoRoot))).toBe(1);
        expect(read('index.html')).toBe(stamped);
        expect(silence(() => run(['--check'], repoRoot))).toBe(1);
    });

    test('treats CSS inserted above the Body hash header as a hand edit and refuses to overwrite it', () => {
        putParts({ '010-a.css': '.a {}\n' });
        put('index.html', `<link rel="stylesheet" href="${SHEET}">\n`);
        silence(() => run([], repoRoot));
        const edited = `.top-edit {}\n${read(SHEET)}`;
        put(SHEET, edited);

        const result = composeStylesheets(publicRoot, { write: true });
        expect(result.problems.map(problem => problem.kind)).toEqual(['edited']);
        expect(result.written).toEqual([]);
        expect(read(SHEET)).toBe(edited);
    });

    test('writes no sheet when a later composed sheet was edited by hand', () => {
        const secondSheet = COMPOSED_SHEETS[1];
        putParts({ '010-a.css': '.a {}\n' });
        put(`${partsDirectoryOf(secondSheet)}/010-b.css`, '.b {}\n');
        silence(() => run([], repoRoot));
        const originalFirst = read(SHEET);

        putParts({ '010-a.css': '.a { color: red; }\n' });
        put(secondSheet, `${read(secondSheet)}.hand-edit {}\n`);

        const result = composeStylesheets(publicRoot, { write: true });
        expect(result.problems.map(problem => problem.kind)).toEqual(['edited']);
        expect(result.written).toEqual([]);
        expect(read(SHEET)).toBe(originalFirst);
    });
});

describe('the settings sheet', () => {
    const SETTINGS_SHEET = 'css/sillybunny-settings.css';
    const readRepository = relativePath => fs.readFileSync(`${REPOSITORY}${relativePath}`, 'utf8');
    const linkLines = readRepository('public/index.html').split('\n').filter(line => line.includes('<link'));

    test('index.html holds only a placeholder for it, in the place of the sheet in the cascade, after the tabs sheet', () => {
        const names = linkLines.map(line => /(?:data-sb-href|href)="([^"?]+)/.exec(line)?.[1]);
        const placeholder = linkLines[names.indexOf(SETTINGS_SHEET)];

        expect(COMPOSED_SHEETS).toContain(SETTINGS_SHEET);
        expect(placeholder).toBeDefined();
        expect(placeholder).toMatch(/^\s*<link data-sb-deferred-style data-sb-panel-style data-sb-href="/);
        expect(placeholder).not.toMatch(/\shref=|\srel=/);
        expect(names.indexOf(SETTINGS_SHEET)).toBe(names.indexOf('css/sillybunny-tabs.css') + 1);
    });

    test('is no blocking stylesheet, and the loader uses the URL of the placeholder', () => {
        const { blockingStylesheets } = collectFrontendAssetSnapshot(REPOSITORY);
        expect(blockingStylesheets.map(sheet => sheet.href.split('?')[0])).not.toContain(SETTINGS_SHEET);

        const placeholderUrl = /data-sb-href="([^"]*sillybunny-settings\.css\?v=[0-9a-f]{10})"/.exec(readRepository('public/index.html'))?.[1];
        expect(placeholderUrl).toBeDefined();
        expect(readRepository('public/scripts/sillybunny-tabs.js')).toContain(`href: '${placeholderUrl}'`);
    });

    test('the page holds its body while the sheet loads', () => {
        const tabs = readRepository('public/css/sillybunny-tabs.css');
        expect(tabs).toMatch(/#sb-settings-page\[aria-busy='true'\] \.sb-settings-body \{\s*opacity: 0;/);
    });
});
