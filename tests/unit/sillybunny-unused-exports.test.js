import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Exclude this file from callers because EXCEPTIONS names every allowed export.
const thisFile = path.relative(repoRoot, fileURLToPath(import.meta.url)).split(path.sep).join('/');

const CALLER_ROOTS = ['public', 'src', 'scripts', 'tests', 'plugins', 'default'];
const CALLER_EXTENSIONS = /\.(?:js|mjs|cjs|ts|html)$/;
// The page calls the hooks that an extension manifest names as module[name], so a manifest is a caller.
const EXTENSION_MANIFEST = /^public\/scripts\/extensions\/[^/]+\/manifest\.json$/;
// The Android fixtures import server modules. The folder holds build output that is large or absent, so it is read for `.mjs` files only.
const ANDROID_ROOT = 'android';
const ANDROID_CALLER_EXTENSIONS = /\.mjs$/;
const SKIPPED_FOLDERS = new Set([
    'node_modules',
    '.git',
    'dist',
    'build',
    '.gradle',
    'coverage',
    'playwright-report',
    'test-results',
    'out',
    'node-out',
    'bun-out',
    'npm-out',
    'cache',
]);

// Vendored code is neither a SillyBunny module nor a caller of one. Bundled copies of third-party extensions belong here:
// a change in them adds to the difference that the next vendoring must carry.
const VENDORED_FOLDERS = [
    'public/lib/',
    'public/scripts/extensions/sillybunny-debugger/lib/',
    'public/scripts/extensions/guided-generations/',
    'public/scripts/extensions/input-history/',
];
// Keep Quick Image Gen and third-party extensions as callers because they can import SillyBunny helpers, while excluding them from unused-export checks.
const NOT_MODULE_FOLDERS = [...VENDORED_FOLDERS, 'public/scripts/extensions/quick-image-gen/', 'public/scripts/extensions/third-party/'];

// Restrict unused-export checks to SillyBunny-prefixed modules and in-chat-agents so upstream SillyTavern files are not flagged.
const MODULE_ROOTS = ['public/scripts/', 'src/'];
const MODULE_NAME = /(?:^|\/)sillybunny-[^/]*/;
const IN_CHAT_AGENTS_FOLDER = 'public/scripts/extensions/in-chat-agents/';

/** @type {Array<{ file: string, name: string, reason: string }>} */
const EXCEPTIONS = [
    { file: `${IN_CHAT_AGENTS_FOLDER}pathfinder/tree-store.js`, name: 'getTrackerUids', reason: 'Reader of the tracker UID map that sync fills; deleting the readers makes the map write-only, which needs its own change.' },
    { file: `${IN_CHAT_AGENTS_FOLDER}pathfinder/tree-store.js`, name: 'isTrackerUid', reason: 'Reader of the tracker UID map that sync fills; deleting the readers makes the map write-only, which needs its own change.' },
    { file: `${IN_CHAT_AGENTS_FOLDER}pathfinder/tree-store.js`, name: 'setTrackerUid', reason: 'Writer of the tracker UID map that sync fills; deleting it with its readers needs its own change.' },
];

const EXPORT_DECLARATION = /^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([\w$]+)/gm;
const EXPORT_LIST = /^export\s*\{([^}]+)\}/gm;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const LIST_PART = /^[\w$]+(?:\s+as\s+[\w$]+)?$/;
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;

function startsWithAny(relativePath, folders) {
    return folders.some(folder => relativePath.startsWith(folder));
}

function isSillyBunnyModule(relativePath) {
    if (!/\.(?:js|mjs)$/.test(relativePath) || startsWithAny(relativePath, NOT_MODULE_FOLDERS)) {
        return false;
    }
    if (!MODULE_ROOTS.some(root => relativePath.startsWith(root))) {
        return false;
    }
    return MODULE_NAME.test(relativePath) || relativePath.startsWith(IN_CHAT_AGENTS_FOLDER);
}

function listFiles(folder, isCaller, found) {
    if (!fs.existsSync(path.join(repoRoot, folder))) {
        return found;
    }
    for (const entry of fs.readdirSync(path.join(repoRoot, folder), { withFileTypes: true })) {
        if (SKIPPED_FOLDERS.has(entry.name) || entry.isSymbolicLink()) {
            continue;
        }
        const relativePath = `${folder}/${entry.name}`;
        if (entry.isDirectory()) {
            listFiles(relativePath, isCaller, found);
        } else if (isCaller(relativePath) && !startsWithAny(relativePath, VENDORED_FOLDERS) && relativePath !== thisFile) {
            found.push(relativePath);
        }
    }
    return found;
}

function exportedNames(text) {
    const names = new Set();
    for (const match of text.matchAll(EXPORT_DECLARATION)) {
        names.add(match[1]);
    }
    for (const match of text.matchAll(EXPORT_LIST)) {
        for (const part of match[1].replace(COMMENT, '').split(',')) {
            const trimmed = part.trim();
            if (LIST_PART.test(trimmed)) {
                names.add(trimmed.split(/\s+as\s+/).pop());
            }
        }
    }
    return names;
}

function listRootFiles(isCaller) {
    const found = [];
    for (const entry of fs.readdirSync(repoRoot, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) {
            continue;
        }
        if (isCaller(entry.name) && entry.name !== thisFile) {
            found.push(entry.name);
        }
    }
    return found;
}

function scanRepository() {
    const filesByIdentifier = new Map();
    const exportsByModule = new Map();
    const isSource = relativePath => CALLER_EXTENSIONS.test(relativePath) || EXTENSION_MANIFEST.test(relativePath);
    const callerFiles = [
        ...listRootFiles(relativePath => CALLER_EXTENSIONS.test(relativePath)),
        ...CALLER_ROOTS.flatMap(root => listFiles(root, isSource, [])),
        ...listFiles(ANDROID_ROOT, relativePath => ANDROID_CALLER_EXTENSIONS.test(relativePath), []),
    ];
    for (const relativePath of callerFiles) {
        const text = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
        for (const identifier of new Set(text.match(IDENTIFIER))) {
            const files = filesByIdentifier.get(identifier);
            if (files) {
                files.add(relativePath);
            } else {
                filesByIdentifier.set(identifier, new Set([relativePath]));
            }
        }
        if (isSillyBunnyModule(relativePath)) {
            exportsByModule.set(relativePath, exportedNames(text));
        }
    }
    return { filesByIdentifier, exportsByModule };
}

function hasOtherFile(filesByIdentifier, name, file) {
    const files = filesByIdentifier.get(name);
    return Boolean(files) && (files.size > 1 || !files.has(file));
}

const { filesByIdentifier, exportsByModule } = scanRepository();
const isException = (file, name) => EXCEPTIONS.some(entry => entry.file === file && entry.name === name);

describe('exports of SillyBunny modules', () => {
    test('every exported name has a caller in another file', () => {
        const unused = [];
        for (const [file, names] of exportsByModule) {
            for (const name of names) {
                if (!hasOtherFile(filesByIdentifier, name, file) && !isException(file, name)) {
                    unused.push(`${file} exports \`${name}\`, and no other file mentions it. Remove \`export\`, or delete the code when nothing in the file uses it.`);
                }
            }
        }
        expect(unused).toEqual([]);
    });

    test('every exception is still needed', () => {
        const stale = EXCEPTIONS
            .filter(({ file, name }) => !exportsByModule.get(file)?.has(name) || hasOtherFile(filesByIdentifier, name, file))
            .map(({ file, name }) => `${file} \`${name}\` is no longer an unused export. Remove its entry from EXCEPTIONS.`);
        expect(stale).toEqual([]);
    });

    test('every exception names a reason', () => {
        expect(EXCEPTIONS.filter(({ reason }) => !reason?.trim())).toEqual([]);
    });

    test('the parser reads an export list with comments, a rename and a trailing comma', () => {
        const text = [
            'export {',
            '    alpha, // why alpha stays',
            '    /* a block',
            '       comment, with a comma */ beta as gamma,',
            '    delta,',
            '};',
            'export const epsilon = 1;',
        ].join('\n');

        expect([...exportedNames(text)].sort()).toEqual(['alpha', 'delta', 'epsilon', 'gamma']);
    });

    test('the scan finds the modules in scope and root entrypoints while skipping report folders', () => {
        expect(exportsByModule.has('src/sillybunny-managed-content.js')).toBe(true);
        expect(exportsByModule.has(`${IN_CHAT_AGENTS_FOLDER}agent-store.js`)).toBe(true);
        expect(exportsByModule.has('public/scripts/extensions/quick-image-gen/index.js')).toBe(false);
        expect(filesByIdentifier.get('enableNodeCompileCache')?.has('server.js')).toBe(true);
        for (const folder of ['coverage', 'playwright-report', 'test-results']) {
            expect(SKIPPED_FOLDERS.has(folder)).toBe(true);
        }
    });
});
