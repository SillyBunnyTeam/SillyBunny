import { describe, expect, test } from '@jest/globals';
import { parse } from '@adobe/css-tools';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, displayed, paint } from '../../support/helpers/css-colour.js';
import { rootScopeOf, toneOf } from '../../support/helpers/toast-theme-colours.js';

// The emoji chooser on every bundled theme, read from the stylesheet and the theme files without a browser, as
// sillybunny-conversation-theme-contrast.test.js reads the list. The chooser sits on two layers: the popover of a desktop
// (`--sb-layer-popover`) and the bottom sheet of a phone (`--sb-layer-drawer`). Text keeps 4.5:1; an icon and a ring keep 3:1
// (WCAG 1.4.11). The emoji themselves are colour glyphs and have no ratio.
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const TEXT_CONTRAST = 4.5;
const NON_TEXT_CONTRAST = 3;

const LAYERS = [['popover', '--sb-layer-popover'], ['sheet', '--sb-layer-drawer']];

/** The pairs of a theme: [name, ratio, floor]. */
function pairsOf(theme) {
    const root = rootScopeOf(theme);
    const token = name => colourOf(`var(${name})`, root);
    const ink = token('--SmartThemeBodyColor');
    const secondary = token('--sb-input-placeholder');
    const accent = token('--sb-accent');
    const ratio = (colour, surface) => contrastRatio(paint(colour, surface), surface);
    const pairs = [];
    for (const [layerName, layerToken] of LAYERS) {
        const layer = displayed(token(layerToken));
        const entry = paint(token('--sb-input-bg'), layer);
        const current = paint(token('--sb-flat-selected-bg'), layer);
        pairs.push(
            [`heading and message on the ${layerName}`, ratio(ink, layer), TEXT_CONTRAST],
            [`search text on the ${layerName}`, ratio(ink, entry), TEXT_CONTRAST],
            [`search placeholder on the ${layerName}`, ratio(secondary, entry), TEXT_CONTRAST],
            [`section button on the ${layerName}`, ratio(secondary, layer), NON_TEXT_CONTRAST],
            [`current section button on the ${layerName}`, ratio(ink, current), NON_TEXT_CONTRAST],
            [`picked ring on the ${layerName}`, ratio(accent, layer), NON_TEXT_CONTRAST],
        );
    }
    return pairs;
}

const failingOf = theme => pairsOf(theme).filter(([, value, floor]) => value < floor).map(([name]) => name);

const chooserCss = parse(readFileSync(new URL('../../../public/css/sillybunny-emoji-chooser.css', import.meta.url), 'utf8'));
const colourOfRule = (selector, property = 'color') => {
    const rules = chooserCss.stylesheet.rules.filter(item => item.type === 'rule' && item.selectors.includes(selector));
    return rules.flatMap(rule => rule.declarations).filter(declaration => declaration.property === property).at(-1)?.value;
};

describe('the emoji chooser on every bundled theme', () => {
    test('covers every bundled theme, in both tones', () => {
        expect(themes.length).toBeGreaterThan(0);
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
        expect(new Set(themes.map(toneOf))).toEqual(new Set(['dark', 'light']));
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps the text at 4.5:1 and the icons and rings at 3:1', (_name, theme) => {
        expect(failingOf(theme)).toEqual([]);
    });

    test('reads the same pairs for every theme', () => {
        const names = themes.map(theme => pairsOf(theme).map(([name]) => name).join('|'));

        expect(new Set(names).size).toBe(1);
    });

    test('is a measure of the colours that the stylesheet gives each part', () => {
        expect(colourOfRule('.sb-emoji-heading')).toBe('var(--SmartThemeBodyColor)');
        expect(colourOfRule('.sb-emoji-empty')).toBe('var(--SmartThemeBodyColor)');
        expect(colourOfRule('.sb-emoji-search-entry')).toBe('var(--SmartThemeBodyColor)');
        expect(colourOfRule('.sb-emoji-category')).toBe('var(--sb-input-placeholder)');
        expect(colourOfRule('.sb-emoji-category[aria-current=\'true\']')).toBe('var(--SmartThemeBodyColor)');
        expect(colourOfRule('.sb-emoji-chooser', '--sb-emoji-picked-ring')).toBe('inset 0 0 0 1px var(--sb-accent)');
        // The entry has the tint that the pair is measured on.
        expect(colourOfRule('.sb-emoji-search-entry', 'background')).toBe('var(--sb-input-bg)');
    });

    test('measures a weak body colour as weak', () => {
        const weak = { ...themes.find(theme => theme.name === 'Libadwaita Dark'), main_text_color: 'rgba(110, 110, 110, 1)' };

        expect(failingOf(weak)).toContain('heading and message on the popover');
    });
});
