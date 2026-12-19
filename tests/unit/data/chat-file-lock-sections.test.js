import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'acorn';
import { describe, expect, test } from '@jest/globals';

const sourceRoot = fileURLToPath(new URL('../../../src', import.meta.url));

// The synchronous chat file lock is a lock on a file, and a server runs other requests while a function waits. A
// function that holds the lock across an await lets a second request of the same process reach the same lock while
// the first still has it, and that one then fails with ELOCKED. So the section from the acquire to the release has no
// await. This test reads the source because the property is about how callers are written.
const ACQUIRERS = new Set(['acquireChatFileLock', 'acquireChatFileLocks', 'acquireRecoveryStateLock']);
// Functions that hand the lock to their caller. The caller is checked as an acquirer through ACQUIRERS.
const HANDS_LOCK_TO_CALLER = new Set(['acquireRecoveryStateLock']);
const LOCK_MODULES = new Set(['chat-file-lock.js', 'file-lock.js']);

function listSourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return listSourceFiles(entryPath);
        }
        return entry.name.endsWith('.js') && !LOCK_MODULES.has(entry.name) ? [entryPath] : [];
    });
}

const isFunction = node => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node?.type);
const childNodes = node => Object.values(node).flatMap(value => (Array.isArray(value) ? value : [value]).filter(item => item && typeof item.type === 'string'));

/** Every node below `node`, without entering a nested function, which runs at another time. */
function* walk(node, { enterFunctions = false } = {}) {
    yield node;
    for (const child of childNodes(node)) {
        if (enterFunctions || !isFunction(child)) {
            yield* walk(child, { enterFunctions });
        }
    }
}

const callsAcquirer = node => node.type === 'CallExpression' && node.callee.type === 'Identifier' && ACQUIRERS.has(node.callee.name);
const callsNamed = (node, name) => node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === name;

function analyze(file) {
    const source = fs.readFileSync(file, 'utf8');
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    const problems = [];
    const handled = new Set();
    const lineOf = node => node.loc.start.line;

    /** @param {object} node @param {string[]} functionNames Names of the enclosing functions, innermost last */
    function visit(node, functionNames) {
        const names = isFunction(node) ? [...functionNames, node.id?.name ?? ''] : functionNames;
        if (node.type === 'BlockStatement') {
            node.body.forEach((statement, index) => {
                for (const declaration of statement.type === 'VariableDeclaration' ? statement.declarations : []) {
                    if (!declaration.init || !callsAcquirer(declaration.init) || declaration.id.type !== 'Identifier') {
                        continue;
                    }
                    handled.add(declaration.init);
                    const release = declaration.id.name;
                    const rest = node.body.slice(index + 1);
                    const releaseIndex = rest.findIndex(item => [...walk(item)].some(inner => callsNamed(inner, release)));
                    if (releaseIndex === -1) {
                        problems.push(`${path.relative(sourceRoot, file)}:${lineOf(declaration)} ${release} is never released in the block that takes it`);
                        continue;
                    }
                    for (const item of rest.slice(0, releaseIndex + 1)) {
                        for (const inner of walk(item)) {
                            if (inner.type === 'AwaitExpression' || (inner.type === 'ForOfStatement' && inner.await)) {
                                problems.push(`${path.relative(sourceRoot, file)}:${lineOf(inner)} await while ${release} is held`);
                            }
                        }
                    }
                }
            });
        }
        for (const child of childNodes(node)) {
            visit(child, names);
        }
        if (callsAcquirer(node) && !handled.has(node) && !HANDS_LOCK_TO_CALLER.has(functionNames.at(-1))) {
            problems.push(`${path.relative(sourceRoot, file)}:${lineOf(node)} ${node.callee.name}() is not taken as "const release = ..."`);
        }
    }
    visit(ast, []);
    return { problems, uses: handled.size };
}

describe('code that holds a chat file lock', () => {
    const results = listSourceFiles(sourceRoot).map(file => analyze(file));

    test('finds the places that take the lock', () => {
        expect(results.reduce((total, result) => total + result.uses, 0)).toBeGreaterThan(10);
    });

    test('has no await between taking the lock and releasing it', () => {
        expect(results.flatMap(result => result.problems)).toEqual([]);
    });
});
