import { describe, expect, test } from '@jest/globals';

import { readClientModule } from '../../support/util/load-declarations.js';

/** Calls every node of the syntax tree with the node and the chain of blocks that hold it, innermost last. */
function walk(node, visit, blocks = []) {
    if (!node || typeof node.type !== 'string') {
        return;
    }
    visit(node, blocks);
    const inner = node.type === 'BlockStatement' || node.type === 'Program' ? [...blocks, node] : blocks;
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child === 'object') {
                walk(child, visit, inner);
            }
        }
    }
}

const isCallOf = (node, name) => node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === name;

describe('Generate() counts the last message before it asks for an auto-continue', () => {
    const { ast } = readClientModule('script.js');
    const triggerCalls = [];
    const countCalls = [];
    walk(ast, (node, blocks) => {
        if (isCallOf(node, 'triggerAutoContinue')) {
            triggerCalls.push({ node, blocks });
        }
        if (isCallOf(node, 'countLastMessageForAutoContinue')) {
            countCalls.push(node);
        }
    });

    /** The name that a `const name = await countLastMessageForAutoContinue(...)` declares in one of the blocks. */
    const countedNames = blocks => blocks.flatMap(block => block.body ?? [])
        .filter(statement => statement.type === 'VariableDeclaration')
        .flatMap(statement => statement.declarations)
        .filter(declaration => declaration.init?.type === 'AwaitExpression' && isCallOf(declaration.init.argument, 'countLastMessageForAutoContinue'))
        .map(declaration => declaration.id.name);

    test('finds the call sites it is meant to check', () => {
        expect(triggerCalls.length).toBeGreaterThanOrEqual(3);
    });

    test('every call of triggerAutoContinue() passes the token count that the async helper gave', () => {
        const withoutCount = triggerCalls.filter(({ node, blocks }) => {
            const [, , , count] = node.arguments;
            return count?.type !== 'Identifier' || !countedNames(blocks).includes(count.name);
        });

        expect(withoutCount.map(({ node }) => node.loc ?? node.start)).toEqual([]);
    });

    test('every count that the async helper gives reaches a triggerAutoContinue() call', () => {
        const passed = new Set(triggerCalls.map(({ node }) => node.arguments[3]?.name));
        const counted = [];
        walk(ast, (node) => {
            if (node.type === 'VariableDeclarator' && node.init?.type === 'AwaitExpression' && isCallOf(node.init.argument, 'countLastMessageForAutoContinue')) {
                counted.push(node.id.name);
            }
        });

        expect(counted.length).toBe(countCalls.length);
        expect(counted.filter(name => !passed.has(name))).toEqual([]);
    });
});
