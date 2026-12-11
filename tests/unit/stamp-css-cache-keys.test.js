import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { formatProblem, run, stampCssCacheKeys } from '../../scripts/stamp-css-cache-keys.js';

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

function keyOfText(text) {
    return crypto.createHash('sha256').update(text).digest('hex').slice(0, 10);
}

function check() {
    return stampCssCacheKeys(publicRoot);
}

function stamp() {
    return stampCssCacheKeys(publicRoot, { write: true });
}

beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-css-'));
    publicRoot = path.join(repoRoot, 'public');
    fs.mkdirSync(publicRoot);
});

afterEach(() => {
    fs.rmSync(repoRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
});

describe('stampCssCacheKeys', () => {
    test('a key is the first 10 hex digits of the SHA-256 of the sheet', () => {
        put('css/a.css', 'a { color: red; }\n');
        put('index.html', '<link rel="stylesheet" href="css/a.css">\n');

        const { keys } = stamp();

        expect(read('index.html')).toBe(`<link rel="stylesheet" href="css/a.css?v=${keyOfText('a { color: red; }\n')}">\n`);
        expect(keys.get('css/a.css')).toBe(keyOfText('a { color: red; }\n'));
    });

    test('a missing key is reported with its line and a stale key is replaced', () => {
        put('css/a.css', 'a {}\n');
        put('css/b.css', 'b {}\n');
        put('index.html', '<head>\n<link href="css/a.css">\n<link href="css/b.css?v=old">\n</head>\n');

        const { problems } = check();

        expect(problems.map(({ line, kind, reference }) => ({ line, kind, reference }))).toEqual([
            { line: 2, kind: 'missing', reference: 'css/a.css' },
            { line: 3, kind: 'stale', reference: 'css/b.css?v=old' },
        ]);
        expect(problems.map(problem => formatProblem(problem, repoRoot))[0]).toMatch(/^public\/index\.html:2: css\/a\.css has no \?v= key \(needs [0-9a-f]{10}\)$/);
        expect(read('index.html')).toContain('css/b.css?v=old');

        stamp();

        expect(check().problems).toEqual([]);
        expect(read('index.html')).toContain(`css/b.css?v=${keyOfText('b {}\n')}`);
    });

    test('a write is idempotent and a sheet with a current key stays as it is', () => {
        put('css/a.css', 'a {}\n');
        put('index.html', '<link href="css/a.css">\n');
        stamp();
        const stamped = read('index.html');

        const second = stamp();

        expect(second).toMatchObject({ problems: [], stamped: 0, files: 0 });
        expect(read('index.html')).toBe(stamped);
    });

    test('every reference to one sheet gets the same key, in each form of the reference', () => {
        put('css/a.css', 'a {}\n');
        put('style.css', '@import url(css/a.css?v=1);\n@import "css/a.css";\n@import url(\'css/a.css\');\n');
        put('index.html', '<link href="css/a.css"><link data-sb-href=\'css/a.css?v=2\'>\n');
        put('scripts/one.js', 'const a = { href: \'css/a.css?v=3\' };\nload("/css/a.css");\n');
        put('scripts/deep/two.js', 'load(\'css/a.css\');\n');

        stamp();

        const key = keyOfText('a {}\n');
        expect(read('style.css')).toBe(`@import url(css/a.css?v=${key});\n@import "css/a.css?v=${key}";\n@import url('css/a.css?v=${key}');\n`);
        expect(read('index.html')).toBe(`<link href="css/a.css?v=${key}"><link data-sb-href='css/a.css?v=${key}'>\n`);
        expect(read('scripts/one.js')).toBe(`const a = { href: 'css/a.css?v=${key}' };\nload("/css/a.css?v=${key}");\n`);
        expect(read('scripts/deep/two.js')).toBe(`load('css/a.css?v=${key}');\n`);
    });

    test('a path is resolved from the page in a script, and from the file in an import', () => {
        put('css/x/shared.css', 'x {}\n');
        put('css/y/shared.css', 'y {}\n');
        put('css/y/entry.css', '@import url(./shared.css);\n');
        put('scripts/x.js', 'load(\'css/x/shared.css\');\nload(\'./../css/y/shared.css\');\n');

        stamp();

        expect(read('css/y/entry.css')).toBe(`@import url(./shared.css?v=${keyOfText('y {}\n')});\n`);
        expect(read('scripts/x.js')).toBe(`load('css/x/shared.css?v=${keyOfText('x {}\n')}');\nload('./../css/y/shared.css?v=${keyOfText('y {}\n')}');\n`);
    });

    test('a key on a script URL and a reference that is not a stylesheet load stay as they are', () => {
        put('css/a.css', 'a {}\n');
        const source = [
            'const loader = \'scripts/other.js?v=20261101a\';',
            'document.querySelector(\'link[href^="css/a.css"]\');',
            'fetchSheet(\'a.css\');',
            '// drawn by `css/a.css` and loaded from https://cdn.test/css/a.css',
            'load(\'https://cdn.test/css/a.css\');',
            '',
        ].join('\n');
        put('scripts/other.js', source);

        const result = stamp();

        expect(result).toMatchObject({ problems: [], references: 0, stamped: 0 });
        expect(read('scripts/other.js')).toBe(source);
    });

    test('css/user.css is never stamped, also when it does not exist', () => {
        put('index.html', '<link href="css/user.css">\n');

        expect(stamp()).toMatchObject({ problems: [], references: 0 });
        expect(read('index.html')).toBe('<link href="css/user.css">\n');
    });

    test('vendored folders are not scanned', () => {
        put('css/a.css', 'a {}\n');
        put('lib/vendor.js', 'load(\'css/a.css\');\n');
        put('scripts/extensions/third-party/x/index.js', 'load(\'css/a.css\');\n');

        expect(check()).toMatchObject({ problems: [], references: 0 });
    });

    test('an import carries its key into the key of the sheet that imports it, at any depth', () => {
        put('css/leaf.css', 'leaf { color: red; }\n');
        put('css/mid.css', '@import url(leaf.css);\nmid {}\n');
        put('style.css', '@import url(css/mid.css);\ntop {}\n');
        put('index.html', '<link href="style.css"><link href="css/mid.css"><link href="css/leaf.css">\n');
        stamp();
        const before = { style: read('style.css'), mid: read('css/mid.css'), html: read('index.html') };
        expect(check().problems).toEqual([]);

        put('css/leaf.css', 'leaf { color: blue; }\n');
        const { problems } = check();

        expect(problems.map(problem => formatProblem(problem, repoRoot))).toEqual([
            expect.stringMatching(/^public\/css\/mid\.css:1: leaf\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/index\.html:1: style\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/index\.html:1: css\/mid\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/index\.html:1: css\/leaf\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/style\.css:1: css\/mid\.css\?v=\w+ has a stale key/),
        ]);

        stamp();

        expect(check().problems).toEqual([]);
        expect(read('css/mid.css')).not.toBe(before.mid);
        expect(read('style.css')).not.toBe(before.style);
        expect(read('index.html')).not.toBe(before.html);
        // The key of each sheet is the hash of the bytes that are on disk after the write.
        const leafKey = keyOfText(read('css/leaf.css'));
        const midKey = keyOfText(read('css/mid.css'));
        expect(read('css/mid.css')).toContain(`leaf.css?v=${leafKey}`);
        expect(read('style.css')).toContain(`css/mid.css?v=${midKey}`);
        expect(read('index.html')).toContain(`style.css?v=${keyOfText(read('style.css'))}`);
    });

    test('an @import cycle is refused and names the sheets in the cycle', () => {
        put('css/a.css', '@import url(b.css);\n');
        put('css/b.css', '@import url(c.css);\n');
        put('css/c.css', '@import url(a.css);\n');
        put('index.html', '<link href="css/a.css">\n');

        expect(() => check()).toThrow('@import cycle: css/a.css -> css/b.css -> css/c.css -> css/a.css');
        expect(() => stamp()).toThrow('@import cycle');
        expect(read('index.html')).toBe('<link href="css/a.css">\n');
        expect(read('css/c.css')).toBe('@import url(a.css);\n');
    });

    test('a sheet that imports itself is a cycle', () => {
        put('css/self.css', '@import url(self.css);\n');

        expect(() => check()).toThrow('@import cycle: css/self.css -> css/self.css');
    });

    test('a reference to a sheet that does not exist is reported, and a write cannot repair it', () => {
        put('css/a.css', 'a {}\n');
        put('index.html', '<link href="css/a.css"><link href="css/gone.css?v=1">\n<link href="../outside.css">\n');
        put('style.css', '@import url(css/missing.css);\n');

        const { problems } = stamp();

        expect(problems.filter(problem => problem.kind === 'unknown').map(problem => formatProblem(problem, repoRoot)).sort()).toEqual([
            'public/index.html:1: css/gone.css?v=1 names no file under public/',
            'public/index.html:2: ../outside.css names no file under public/',
            'public/style.css:1: css/missing.css names no file under public/',
        ]);
        expect(check().problems.filter(problem => problem.kind === 'unknown')).toHaveLength(3);
        expect(read('index.html')).toContain('css/gone.css?v=1');
        expect(read('index.html')).toContain(`css/a.css?v=${keyOfText('a {}\n')}`);
    });

    test('a query other than ?v=<key> is reported and left alone', () => {
        put('css/a.css', 'a {}\n');
        put('index.html', '<link href="css/a.css?theme=dark">\n');

        const { problems } = stamp();

        expect(problems.map(problem => problem.kind)).toEqual(['unsupported']);
        expect(read('index.html')).toBe('<link href="css/a.css?theme=dark">\n');
    });
});

describe('run', () => {
    test('--check prints each stale reference with its file and line, changes nothing and fails', () => {
        put('css/a.css', 'a {}\n');
        put('index.html', '<head>\n<link href="css/a.css?v=old">\n</head>\n');
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});

        expect(run(['--check'], repoRoot)).toBe(1);

        expect(error.mock.calls.map(call => call[0])).toEqual([
            `public/index.html:2: css/a.css?v=old has a stale key (needs ${keyOfText('a {}\n')})`,
            '1 stylesheet reference(s) need attention. Run `npm run stamp:css` to write the keys.',
        ]);
        expect(log).not.toHaveBeenCalled();
        expect(read('index.html')).toContain('css/a.css?v=old');
    });

    test('a write fixes the references and exits 0, and --check then passes', () => {
        put('css/a.css', 'a {}\n');
        put('index.html', '<link href="css/a.css">\n');
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});

        expect(run([], repoRoot)).toBe(0);
        expect(run(['--check'], repoRoot)).toBe(0);

        expect(log.mock.calls.map(call => call[0])).toEqual([
            'Stamped 1 stylesheet reference(s) in 1 file(s).',
            'Stylesheet cache keys are current.',
        ]);
    });

    test('a write exits 1 when a reference names no file, and an @import cycle exits 1', () => {
        put('index.html', '<link href="css/gone.css">\n');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        expect(run([], repoRoot)).toBe(1);

        put('index.html', '<link href="css/a.css">\n');
        put('css/a.css', '@import url(a.css);\n');
        expect(run([], repoRoot)).toBe(1);
    });

    test('an unknown argument exits 2', () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});

        expect(run(['--fix'], repoRoot)).toBe(2);
    });
});
