import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseJs } from 'acorn';
import * as walk from 'acorn-walk';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('outbound keep-alive setting', () => {
    test('outbound keep-alive follows cliArgs.enableKeepAlive in server-main.js on every runtime', () => {
        const serverMainAst = parseJs(readRepoFile('src/server-main.js'), { ecmaVersion: 'latest', sourceType: 'module' });
        const isMember = (node, objectName, propName) => node?.type === 'MemberExpression'
            && !node.computed
            && node.object?.type === 'Identifier'
            && node.object.name === objectName
            && node.property?.type === 'Identifier'
            && node.property.name === propName;
        const isKeepAliveOptionsCall = node => node?.type === 'CallExpression'
            && node.callee?.type === 'Identifier'
            && node.callee.name === 'getKeepAliveAgentOptions'
            && isMember(node.arguments[0], 'cliArgs', 'enableKeepAlive');

        const configuredAgents = new Set();
        let hasEnableKeepAliveOption = false;
        let hasProcessArgvRead = false;

        walk.simple(serverMainAst, {
            AssignmentExpression(node) {
                for (const protocol of ['http', 'https']) {
                    if (isMember(node.left, protocol, 'globalAgent')
                        && node.right?.type === 'NewExpression'
                        && isMember(node.right.callee, protocol, 'Agent')
                        && node.right.arguments[0]?.type === 'ObjectExpression'
                        && node.right.arguments[0].properties.some(prop => prop.type === 'SpreadElement' && isKeepAliveOptionsCall(prop.argument))) {
                        configuredAgents.add(protocol);
                    }
                }
            },
            Property(node) {
                if (!node.computed
                    && node.key?.type === 'Identifier'
                    && node.key.name === 'enableKeepAlive'
                    && isMember(node.value, 'cliArgs', 'enableKeepAlive')) {
                    hasEnableKeepAliveOption = true;
                }
            },
            MemberExpression(node) {
                if (isMember(node, 'process', 'argv')) {
                    hasProcessArgvRead = true;
                }
            },
        });

        expect(configuredAgents).toEqual(new Set(['http', 'https']));
        expect(hasEnableKeepAliveOption).toBe(true);
        expect(hasProcessArgvRead).toBe(false);
    });
});
