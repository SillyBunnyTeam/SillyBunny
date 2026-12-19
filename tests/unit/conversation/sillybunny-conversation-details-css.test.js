import { parse } from '@adobe/css-tools';
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The selectors of every style rule of a sheet at any depth: inside at-rules and inside another style rule. */
function collectSelectors(nodes, found = []) {
    for (const node of nodes) {
        if (node.type === 'rule') {
            found.push(...node.selectors);
            collectSelectors(node.declarations.filter(item => item.type !== 'declaration' && item.type !== 'comment'), found);
        } else if (Array.isArray(node.rules)) {
            collectSelectors(node.rules, found);
        }
    }
    return found;
}

const selectorsOf = css => collectSelectors(parse(css).stylesheet.rules);
const detailsSheet = readFileSync(fileURLToPath(new URL('../../../public/css/sillybunny-conversation-details.css', import.meta.url)), 'utf8');

describe('the hover check of a Media cell', () => {
    // Tab cannot reach the check, so a keyboard user would be offered a control that they cannot press.
    test('shows on :hover only: no selector that names the check or its cell asks for :focus-within', () => {
        const selectors = selectorsOf(detailsSheet);
        expect(selectors.filter(selector => selector.includes('.sb-details-media-check'))).toContain('.sb-details-media-item:hover > .sb-details-media-check');
        expect(selectors.filter(selector => /\.sb-details-media-(check|item)\b/.test(selector) && selector.includes(':focus-within'))).toEqual([]);
    });

    test('the scan reads a selector inside an at-rule and inside another rule', () => {
        expect(selectorsOf('@media (hover: hover) { .a { .b:focus-within { x: y } } }')).toEqual(['.a', '.b:focus-within']);
    });
});
