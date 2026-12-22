import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

import { declarationsOf, parseStylesheet } from '../../support/helpers/css-colour.js';

const sheet = parseStylesheet(readFileSync(new URL('../../../public/css/streaming-display.css', import.meta.url), 'utf8'));
const declarations = declarationsOf([sheet]);

/** The last value of a property in a rule of the selector outside every at-rule. */
function valueOf(selector, property) {
    return declarations.findLast(item => item.path.length === 0 && item.selectors.includes(selector) && item.name === property)?.value;
}

describe('streaming display panel surface', () => {
    test('the panel is an opaque Popover layer with the overlay radius and the Popover Shadow', () => {
        expect(valueOf('.streaming-display', 'background')).toBe('var(--sb-layer-popover)');
        expect(valueOf('.streaming-display', 'border-radius')).toBe('var(--sb-radius-overlay)');
        expect(valueOf('.streaming-display', 'box-shadow')).toBe('var(--sb-shadow-popover)');
    });

    test.each([
        ['.streaming-display-led', 'var(--color-warning)'],
        ['.streaming-display-complete .streaming-display-led', 'var(--color-success)'],
        ['.streaming-display-stopped .streaming-display-led', 'var(--color-danger)'],
    ])('the light of %s takes %s and no glow', (selector, colour) => {
        expect(valueOf(selector, 'background')).toBe(colour);
        expect(declarations.filter(item => item.selectors.includes(selector) && item.name === 'box-shadow')).toEqual([]);
    });

    test('a button fills on hover only with a hover pointer, and fills when pressed', () => {
        const hovers = declarations.filter(item => item.selectors.some(selector => selector.startsWith('.streaming-display-btn') && selector.includes(':hover')));

        expect(hovers.length).toBeGreaterThan(0);
        for (const hover of hovers) expect(hover.path.join(' ')).toMatch(/\(hover: hover\)/);
        expect(valueOf('.streaming-display-btn', 'background')).toBe('transparent');
        expect(valueOf('.streaming-display-btn:active', 'background-color')).toBe('var(--sb-flat-active-bg)');
    });
});
