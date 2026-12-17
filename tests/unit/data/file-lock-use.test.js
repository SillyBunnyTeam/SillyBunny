import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'acorn';
import { describe, expect, test } from '@jest/globals';

const sourceRoot = fileURLToPath(new URL('../../../src', import.meta.url));

// The lock of a stored file is taken through src/file-lock.js: it keys the lock on the path of each file, holds the
// wait budget, and queues the callers of one process. A module that talks to proper-lockfile on its own, or that
// writes its own wait loop or its own queue, loses one of the three. This test reads the source because the property
// is about how modules are written. A lock made another way, such as a lock file made with an exclusive open, is not
// found.
const LOCK_MODULE = 'file-lock.js';
// Modules that read ELOCKED without a wait loop of their own: the lock call fails at once, and the module answers the caller.
const OWN_LOCKED_CODE_USE = new Map([
    ['server-plugin-manager.js', 'takes the lock of the plugin updates with a wait of 0 and answers 409 on ELOCKED'],
    ['chat-recovery.js', 'takes the lock of the active chat with no wait, and answers a locked chat as locked instead of as missing'],
    ['conversation-store.js', 'reads a chat that another holder has locked as busy, and leaves the wait to the caller'],
]);
// Modules that queue the callers of one key with a chain of promises. Neither locks a file through file-lock.js. A new queue of
// this kind that guards a stored file belongs in file-lock.js, or is added here with the reason.
const OWN_QUEUE_USE = new Map([
    [path.join('endpoints', 'chat-archive.js'), 'queues the creation of in-memory archive inventories; no file is locked'],
    ['external-media-manifest.js', 'queues the writes of one manifest in this process only, so two processes on one data folder can still lose an entry'],
    ['users.js', 'queues the attempts of one client address (`withRateLimitLock()`), so a burst cannot pass the limit check before a failure is counted; no file is locked'],
]);
// Modules that take a lock through file-lock.js. A new store is a JSON file in the user root made with createSidecarJsonStore();
// a module that needs the lock for another file is added here with the reason.
const LOCK_MODULE_USERS = new Map([
    ['chat-file-lock.js', 'locks chat files and the folders of conversations'],
    ['chat-recovery.js', 'takes the lock of the active chat without making its folder, so that recovery cannot bring a deleted folder back'],
    ['conversation-migration.js', 'locks the file that marks a migration as done, and gives up at once when another process holds it'],
    ['conversation-store.js', 'takes the lock of a chat without making its folder, and reads a chat that another holder has locked as busy'],
    [path.join('endpoints', 'characters.js'), 'locks the card files that a request writes, renames or deletes, in the order of their paths'],
    ['sidecar-json-store.js', 'the store of a JSON file in the user root'],
    [path.join('endpoints', 'image-metadata.js'), 'the metadata index keeps its own async reader and writer, so that a large index does not block the event loop'],
    ['server-plugin-manager.js', 'locks the folder of the plugin updates, not a stored file, and gives up at once when another process holds it'],
]);

function listSourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return listSourceFiles(entryPath);
        }
        return entry.name.endsWith('.js') ? [entryPath] : [];
    });
}

const childNodes = node => Object.values(node).flatMap(value => (Array.isArray(value) ? value : [value]).filter(item => item && typeof item.type === 'string'));

function* walk(node) {
    yield node;
    for (const child of childNodes(node)) {
        yield* walk(child);
    }
}

const isString = (node, value) => node?.type === 'Literal' && node.value === value;
// `error?.code` is a ChainExpression around the member.
const unwrapChain = node => (node?.type === 'ChainExpression' ? node.expression : node);
const isMember = (node, property) => unwrapChain(node)?.type === 'MemberExpression' && !unwrapChain(node).computed && unwrapChain(node).property.name === property;

/**
 * Finds the ways in which a module takes part in locking.
 * @param {string} source
 * @returns {{ importsLockfile: boolean, importsLockModule: boolean, comparesLockedCode: boolean, queuesByPromiseChain: boolean }}
 */
function readLockUse(source) {
    const found = { importsLockfile: false, importsLockModule: false, comparesLockedCode: false, queuesByPromiseChain: false };
    for (const node of walk(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }))) {
        const specifier = node.type === 'ImportDeclaration' || node.type === 'ImportExpression' ? node.source : node.type === 'CallExpression' ? node.arguments[0] : null;
        found.importsLockfile ||= isString(specifier, 'proper-lockfile');
        found.importsLockModule ||= (node.type === 'ImportDeclaration' || node.type === 'ImportExpression')
            && typeof specifier?.value === 'string' && path.posix.basename(specifier.value) === LOCK_MODULE;
        // `error.code === 'ELOCKED'` is how a wait loop knows that another holder has the lock.
        found.comparesLockedCode ||= node.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(node.operator)
            && ((isString(node.left, 'ELOCKED') && isMember(node.right, 'code')) || (isString(node.right, 'ELOCKED') && isMember(node.left, 'code')));
        // `queues.get(key) ?? Promise.resolve()` starts a chain of promises per key, which is how a queue of callers is written.
        found.queuesByPromiseChain ||= node.type === 'LogicalExpression' && ['??', '||'].includes(node.operator)
            && unwrapChain(node.left)?.type === 'CallExpression' && isMember(unwrapChain(node.left).callee, 'get')
            && node.right.type === 'CallExpression' && isMember(node.right.callee, 'resolve') && node.right.callee.object.name === 'Promise';
    }
    return found;
}

const modules = listSourceFiles(sourceRoot).map(file => ({ name: path.relative(sourceRoot, file), use: readLockUse(fs.readFileSync(file, 'utf8')) }));

describe('how a module takes a lock on a file', () => {
    test('only file-lock.js uses proper-lockfile', () => {
        const direct = modules.filter(({ use }) => use.importsLockfile).map(({ name }) => name).sort();

        expect(direct).toEqual([LOCK_MODULE]);
    });

    test('no module has its own wait loop or its own queue of callers', () => {
        const own = modules.filter(({ name, use }) => name !== LOCK_MODULE
            && ((use.comparesLockedCode && !OWN_LOCKED_CODE_USE.has(name)) || (use.queuesByPromiseChain && !OWN_QUEUE_USE.has(name))));

        expect(own.map(({ name, use }) => `${name}: ${use.comparesLockedCode ? 'tests for ELOCKED' : 'chains promises per key'}`)).toEqual([]);
    });

    test('a module that takes a lock through file-lock.js is on the list of the stores that lock', () => {
        const users = modules.filter(({ use }) => use.importsLockModule).map(({ name }) => name).sort();

        expect(users).toEqual([...LOCK_MODULE_USERS.keys()].sort());
    });

    test('every module that is excused from these rules still has what it is excused for', () => {
        const byName = new Map(modules.map(({ name, use }) => [name, use]));

        for (const name of OWN_LOCKED_CODE_USE.keys()) {
            expect({ name, comparesLockedCode: byName.get(name)?.comparesLockedCode }).toEqual({ name, comparesLockedCode: true });
        }
        for (const name of LOCK_MODULE_USERS.keys()) {
            expect({ name, importsLockModule: byName.get(name)?.importsLockModule }).toEqual({ name, importsLockModule: true });
        }
        for (const name of OWN_QUEUE_USE.keys()) {
            expect({ name, queuesByPromiseChain: byName.get(name)?.queuesByPromiseChain }).toEqual({ name, queuesByPromiseChain: true });
        }
    });

    test('the scan sees each way of locking in file-lock.js, and none in a module that stays out of it', () => {
        expect(byName(LOCK_MODULE)).toEqual({ importsLockfile: true, importsLockModule: false, comparesLockedCode: true, queuesByPromiseChain: true });
        expect(readLockUse('import lockfile from "proper-lockfile";')).toMatchObject({ importsLockfile: true });
        expect(readLockUse('const lockfile = createRequire(import.meta.url)("proper-lockfile");')).toMatchObject({ importsLockfile: true });
        expect(readLockUse('const lockfile = await import("proper-lockfile");')).toMatchObject({ importsLockfile: true });
        expect(readLockUse('if (error.code === "ELOCKED") retry();')).toMatchObject({ comparesLockedCode: true });
        expect(readLockUse('if ("ELOCKED" !== error?.code) throw error;')).toMatchObject({ comparesLockedCode: true });
        expect(readLockUse('const tail = (queues.get(key) ?? Promise.resolve()).then(run);')).toMatchObject({ queuesByPromiseChain: true });
        expect(readLockUse('import { lockFileAsync } from "../file-lock.js";')).toMatchObject({ importsLockModule: true });
        expect(readLockUse('throw Object.assign(new Error("busy"), { code: "ELOCKED" }); const next = cache.get(key) ?? 0; await Promise.resolve();'))
            .toEqual({ importsLockfile: false, importsLockModule: false, comparesLockedCode: false, queuesByPromiseChain: false });
    });

    function byName(name) {
        return modules.find(module => module.name === name).use;
    }
});
