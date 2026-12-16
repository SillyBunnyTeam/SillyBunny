import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { CACHED_SHEET_PREFIXES, formatProblem, run, stampCssCacheKeys } from '../../../scripts/stamp-css-cache-keys.js';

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

    test('a key on a script URL and a value in an attribute selector or a comment name no sheet to load', () => {
        put('css/a.css', 'a {}\n');
        const source = [
            'const loader = \'scripts/other.js?v=20261101a\';',
            'document.querySelector(\'link[href^="css/a.css"]\');',
            'document.querySelector(\'link[href^= "css/a.css"]\');',
            'document.querySelector(\'link[ href *= "css/a.css" ]\');',
            'document.querySelector(\'link[href="css/a.css"]\');',
            'document.querySelector("link[href=\'css/a.css\']");',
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
        put('css/top.css', '@import url(mid.css);\ntop {}\n');
        put('index.html', '<link href="css/top.css"><link href="css/mid.css"><link href="css/leaf.css">\n');
        stamp();
        const before = { top: read('css/top.css'), mid: read('css/mid.css'), html: read('index.html') };
        expect(check().problems).toEqual([]);

        put('css/leaf.css', 'leaf { color: blue; }\n');
        const { problems } = check();

        expect(problems.map(problem => formatProblem(problem, repoRoot))).toEqual([
            expect.stringMatching(/^public\/css\/mid\.css:1: leaf\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/css\/top\.css:1: mid\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/index\.html:1: css\/top\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/index\.html:1: css\/mid\.css\?v=\w+ has a stale key/),
            expect.stringMatching(/^public\/index\.html:1: css\/leaf\.css\?v=\w+ has a stale key/),
        ]);

        stamp();

        expect(check().problems).toEqual([]);
        expect(read('css/mid.css')).not.toBe(before.mid);
        expect(read('css/top.css')).not.toBe(before.top);
        expect(read('index.html')).not.toBe(before.html);
        expect(read('css/mid.css')).toContain(`leaf.css?v=${keyOfText(read('css/leaf.css'))}`);
        expect(read('css/top.css')).toContain(`mid.css?v=${keyOfText(read('css/mid.css'))}`);
        expect(read('index.html')).toContain(`css/top.css?v=${keyOfText(read('css/top.css'))}`);
    });

    test('only a sheet that a cache holds gets a key, and a key on any other sheet is removed', () => {
        put('css/a.css', 'a {}\n');
        put('lib/v.css', 'v {}\n');
        put('webfonts/F/stylesheet.css', 'f {}\n');
        put('img/p.css', 'p {}\n');
        put('style.css', 'root {}\n');
        put('scripts/extensions/x/style.css', 'x {}\n');
        put('index.html', '<link href="css/a.css"><link href="lib/v.css"><link href="webfonts/F/stylesheet.css"><link href="img/p.css"><link href="style.css?v=old"><link href="scripts/extensions/x/style.css">\n');

        const { problems } = check();

        expect(problems.map(problem => `${problem.kind} ${problem.reference}`)).toEqual([
            'missing css/a.css',
            'missing lib/v.css',
            'missing webfonts/F/stylesheet.css',
            'missing img/p.css',
            'unneeded style.css?v=old',
        ]);
        expect(formatProblem(problems.at(-1), repoRoot)).toBe('public/index.html:1: style.css?v=old has a key, but no cache holds that sheet');

        stamp();

        expect(read('index.html')).toBe([
            `<link href="css/a.css?v=${keyOfText('a {}\n')}">`,
            `<link href="lib/v.css?v=${keyOfText('v {}\n')}">`,
            `<link href="webfonts/F/stylesheet.css?v=${keyOfText('f {}\n')}">`,
            `<link href="img/p.css?v=${keyOfText('p {}\n')}">`,
            '<link href="style.css">',
            '<link href="scripts/extensions/x/style.css">',
        ].join('') + '\n');
        expect(check().problems).toEqual([]);
    });

    test('a sheet that no cache holds loses the key of its import, and keeps its own cached imports keyed', () => {
        put('css/a.css', 'a {}\n');
        put('scripts/extensions/x/local.css', 'l {}\n');
        put('scripts/extensions/x/style.css', '@import "local.css?v=old";\n@import "/css/a.css";\n');

        stamp();

        expect(read('scripts/extensions/x/style.css')).toBe(`@import "local.css";\n@import "/css/a.css?v=${keyOfText('a {}\n')}";\n`);
    });

    test('another query on a sheet that no cache holds is left alone', () => {
        put('scripts/x.css', 'x {}\n');
        put('index.html', '<link href="scripts/x.css?theme=dark">\n');

        expect(stamp()).toMatchObject({ problems: [], stamped: 0 });
    });

    test('a sheet with CRLF line ends gets the key of the same sheet with LF line ends', () => {
        put('css/lf.css', 'a {\n    color: red;\n}\n');
        put('css/crlf.css', 'a {\r\n    color: red;\r\n}\r\n');
        put('css/top-lf.css', '@import url(lf.css);\ntop {}\n');
        put('css/top-crlf.css', '@import url(lf.css);\r\ntop {}\r\n');
        put('index.html', '<link href="css/lf.css"><link href="css/crlf.css"><link href="css/top-lf.css"><link href="css/top-crlf.css">\n');

        const { keys } = stamp();

        expect(keys.get('css/crlf.css')).toBe(keys.get('css/lf.css'));
        expect(keys.get('css/top-crlf.css')).toBe(keys.get('css/top-lf.css'));
        expect(read('css/crlf.css')).toContain('\r\n');
    });

    test('an @import inside a CSS comment is no reference, and the line numbers stay right', () => {
        put('css/a.css', 'a {}\n');
        put('css/top.css', '/* @import url(css/gone.css);\n   @import "css/a.css"; */\n@import url(a.css);\n/* @import url(a.css); */\n');

        const { problems } = check();

        expect(problems.map(problem => `${problem.line} ${problem.kind} ${problem.reference}`)).toEqual(['3 missing a.css']);
        stamp();
        expect(read('css/top.css')).toBe(`/* @import url(css/gone.css);\n   @import "css/a.css"; */\n@import url(a.css?v=${keyOfText('a {}\n')});\n/* @import url(a.css); */\n`);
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

    test('leaves earlier files untouched on disk when a later sheet has an @import cycle', () => {
        put('css/ok.css', '.ok {}\n');
        put('css/a.css', '@import url(b.css);\n');
        put('css/b.css', '@import url(a.css);\n');
        put('a-first.html', '<link href="css/ok.css">\n');

        expect(() => stamp()).toThrow(/@import cycle/);
        expect(read('a-first.html')).toBe('<link href="css/ok.css">\n');
    });

    test('skips composed part directories during reference scanning', () => {
        put('css/sillybunny-theme/010-part.css', '@import url(nonexistent.css);\n');
        put('css/ok.css', '.ok {}\n');
        put('index.html', `<link href="css/ok.css?v=${keyOfText('.ok {}\n')}">\n`);

        expect(check().problems).toEqual([]);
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

describe('CACHED_SHEET_PREFIXES', () => {
    test('is the list of paths that public/sw.js serves stale-while-revalidate', () => {
        const worker = fs.readFileSync(fileURLToPath(new URL('../../../public/sw.js', import.meta.url)), 'utf8');
        const list = /SB_STALE_WHILE_REVALIDATE_PREFIXES\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/.exec(worker)?.[1] ?? '';
        const prefixes = [...list.matchAll(/'\/([^']+\/)'/g)].map(match => match[1]);

        expect(prefixes.length).toBeGreaterThan(0);
        expect([...CACHED_SHEET_PREFIXES].sort()).toEqual(prefixes.sort());
    });
});
