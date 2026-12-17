import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

import { readClientModule } from '../../support/util/load-declarations.js';

const tabsRoot = 'scripts/extensions/third-party/ChatCompletionTabs';
const stylesheet = readFileSync(new URL(`../../../public/${tabsRoot}/style.css`, import.meta.url), 'utf8');

/**
 * Reads a stylesheet into its rule tree, nested rules included: jsdom cannot parse CSS nesting, so the sheet cannot be
 * run through `getComputedStyle()` here.
 * @param {string} css Stylesheet text
 * @returns {{ selector: string, declarations: string, children: any[] }[]} The rules of the top level
 */
function readRules(css) {
    const root = { selector: '', declarations: '', children: [] };
    const stack = [root];
    let buffer = '';
    for (const character of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
        const current = stack.at(-1);
        if (character === '{') {
            const rule = { selector: buffer.trim().replace(/\s+/g, ' '), declarations: '', children: [] };
            current.children.push(rule);
            stack.push(rule);
            buffer = '';
        } else if (character === '}') {
            current.declarations += buffer;
            stack.pop();
            buffer = '';
        } else if (character === ';') {
            current.declarations += `${buffer};`;
            buffer = '';
        } else {
            buffer += character;
        }
    }
    return root.children;
}

/** Every rule of the tree with the selectors of the rules around it, outermost first. */
function* listRules(rules, scopes = []) {
    for (const rule of rules) {
        yield { rule, scopes };
        yield* listRules(rule.children, [...scopes, rule.selector]);
    }
}

describe('the tab styles of ChatCompletionTabs', () => {
    const rules = [...listRules(readRules(stylesheet))];
    const mount = rules.filter(({ rule }) => rule.selector.includes('#completion_prompt_manager'));

    /** The class that the tab manager puts on the container once its tabs exist. */
    const scopeClass = (() => {
        const { ast } = readClientModule(`${tabsRoot}/components/openai-tab-manager.js`);
        let name = null;
        const find = (node) => {
            if (!node || typeof node.type !== 'string') {
                return;
            }
            if (node.type === 'Property' && node.key.name === 'className' && node.value.type === 'Literal') {
                name = node.value.value;
            }
            Object.values(node).forEach(value => (Array.isArray(value) ? value : [value]).forEach(child => child && typeof child === 'object' && find(child)));
        };
        find(ast);
        return `${name}-active`;
    })();

    test('reads the class that the tab manager puts on its container', () => {
        expect(scopeClass).toBe('openai-tab-active');
    });

    test('the prompt manager header rules sit inside that class', () => {
        expect(mount.length).toBeGreaterThanOrEqual(2);
        expect(mount.filter(({ scopes }) => !scopes.includes(`.${scopeClass}`))).toEqual([]);
    });

    test('they take the top margin away only there: a header outside the tabs keeps its margin', () => {
        expect(mount.every(({ rule }) => /margin-top:\s*unset/.test(rule.declarations))).toBe(true);
        const selectors = mount.map(({ rule }) => rule.selector);
        expect(selectors).toEqual([
            '#completion_prompt_manager .completion_prompt_manager_header',
            '#completion_prompt_manager .completion_prompt_manager_header div',
        ]);
    });
});
