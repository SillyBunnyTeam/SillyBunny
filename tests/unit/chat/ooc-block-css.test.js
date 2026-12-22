/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { parse } from '@adobe/css-tools';
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { renderOocBlock } from '../../../public/scripts/ooc-blocks.js';

const part = readFileSync(new URL('../../../public/css/sillybunny-theme/150-bubbles-and-reasoning.css', import.meta.url), 'utf8');
const oocRules = parse(part).stylesheet.rules.filter(rule => rule.type === 'rule' && rule.selectors.some(selector => selector.includes('ooc_')));

/**
 * The OOC block inside a message, with its classes as they reach the page: a rendered message goes through the message sanitizer,
 * which prefixes every class with `custom-` (public/scripts/chats.js, the `uponSanitizeAttribute` hook); the phone's streaming
 * preview adds the block after its sanitizer pass, so it keeps the bare classes.
 */
function mountBlock({ sanitised }) {
    const html = renderOocBlock('A note to the player.').replace(/class="([^"]+)"/g, (_, name) => `class="${sanitised ? `custom-${name}` : name}"`);
    document.body.innerHTML = `<div id="chat"><div class="mes"><div class="mes_text">${html}</div></div></div>`;
    const block = document.querySelector('details');
    block.open = true;
    return block;
}

// A pseudo-element and a state that needs the user (focus) are left out, so the selector is matched against the element itself.
const restingSelector = selector => selector.replace(/::[a-z-]+$/, '').replace(/:focus-visible$/, '');

describe('OOC block rules', () => {
    test('cover the block, its summary and its content', () => {
        const selectors = oocRules.flatMap(rule => rule.selectors).join('\n');
        expect(selectors).toMatch(/\) > summary$/m);
        expect(selectors).toMatch(/> summary::after$/m);
        expect(selectors).toMatch(/ooc_content/);
    });

    for (const sanitised of [true, false]) {
        test(`reach the block of a ${sanitised ? 'rendered message' : 'streaming preview'}`, () => {
            const block = mountBlock({ sanitised });
            const parts = [block, block.querySelector('summary'), block.querySelector('details > div')];
            for (const rule of oocRules) {
                for (const selector of rule.selectors) {
                    expect({ selector, matched: parts.some(node => node.matches(restingSelector(selector))) }).toEqual({ selector, matched: true });
                }
            }
        });
    }

    test('draw the expander chevron after the label: dimmed at rest, Accent while open, 3px from the label', () => {
        const declarations = selectorEnd => Object.fromEntries(oocRules.find(rule => rule.selectors.some(selector => selector.endsWith(selectorEnd))).declarations
            .filter(declaration => declaration.type === 'declaration').map(({ property, value }) => [property, value]));
        const rest = declarations(') > summary::after');
        expect(rest).toMatchObject({ 'color': 'var(--sb-muted-fg)', 'margin-inline-start': '3px', 'transform': 'rotate(45deg)' });
        expect(rest.transition).toContain('var(--sb-transition-fast)');
        expect(declarations('[open] > summary::after')).toMatchObject({ 'color': 'var(--sb-accent)', 'transform': 'rotate(225deg)' });
        expect(declarations(') > summary::-webkit-details-marker')).toMatchObject({ display: 'none' });
        expect(declarations(') > summary')).toMatchObject({ 'display': 'flex', 'align-items': 'center', 'list-style': 'none' });
    });
});
