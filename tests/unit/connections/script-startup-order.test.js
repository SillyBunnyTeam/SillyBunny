import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { describe, expect, test } from '@jest/globals';

const scriptSource = readFileSync(new URL('../../../public/script.js', import.meta.url), 'utf8');

function hasTopLevelAwait(source) {
    const program = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    let found = false;

    function visit(node) {
        if (!node || typeof node !== 'object' || found) return;
        if (node.type === 'AwaitExpression') {
            found = true;
            return;
        }
        if (['ArrowFunctionExpression', 'FunctionDeclaration', 'FunctionExpression'].includes(node.type)) return;

        for (const value of Object.values(node)) {
            if (Array.isArray(value)) {
                value.forEach(visit);
            } else {
                visit(value);
            }
        }
    }

    program.body.forEach(visit);
    return found;
}

describe('script.js startup ordering', () => {
    test('does not suspend module evaluation and starts from DOMContentLoaded', () => {
        const readyHandlerStart = scriptSource.indexOf('jQuery(async function () {');
        const readyHandler = scriptSource.slice(readyHandlerStart);

        expect(hasTopLevelAwait(scriptSource)).toBe(false);
        expect(readyHandler).toContain('await waitForDomContentLoaded();');
        expect(readyHandler).not.toContain('await waitForPageLoad();');
        expect(scriptSource).not.toContain('function waitForPageLoad()');
    });
});
