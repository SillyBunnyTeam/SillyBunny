import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { computeSurfaceTone } from '../../../public/scripts/sillybunny-theme-css.js';
import { colourOf, contrastRatio, displayed, paint, parseStylesheet, createScope } from '../../support/helpers/css-colour.js';
import { rootScopeOf, toneOf } from '../../support/helpers/toast-theme-colours.js';

const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));
const extensionSheet = parseStylesheet(readFileSync(new URL('../../../public/scripts/extensions/in-chat-agents/style.css', import.meta.url), 'utf8'));

function declared(selector, property) {
    const rule = extensionSheet.find(item => item.type === 'rule' && item.selector === selector);
    return rule?.items.findLast(item => item.type === 'declaration' && item.name === property)?.value;
}

function companionSurface(root) {
    return displayed(colourOf('var(--sb-layer-view)', root));
}

function contrastOf({ color, background, opacity }, surface) {
    const elementBackground = paint(background, surface);
    const text = paint(color, elementBackground);
    return contrastRatio(
        paint({ rgb: text, alpha: opacity }, surface),
        paint({ rgb: elementBackground, alpha: opacity }, surface),
    );
}

describe('in-chat agent status contrast', () => {
    test('covers every bundled theme in both tones', () => {
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
        expect(new Set(themes.map(toneOf))).toEqual(new Set(['dark', 'light']));
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps status text and token pills at 4.5:1', (_name, theme) => {
        const root = rootScopeOf(theme);
        const scoped = createScope(new Map([['--sb-contrast-strong', computeSurfaceTone(theme.blur_tint_color).strong]]), root);
        const surface = companionSurface(scoped);
        const status = (selector, backgroundSelector = selector) => ({
            color: colourOf(declared(selector, 'color'), scoped),
            background: colourOf(declared(backgroundSelector, 'background'), scoped),
            opacity: Number(declared(selector, 'opacity') ?? 1),
        });

        expect(contrastOf(status('.ica--companion-status'), surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastOf(status('.ica--companion-card--done .ica--companion-status'), surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastOf(status('.ica--card-pill--tokens'), surface)).toBeGreaterThanOrEqual(4.5);
        expect(declared('.ica--card-pill--tokens', 'opacity')).toBe('1');
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps the Done check at 3:1', (_name, theme) => {
        const root = rootScopeOf(theme);
        const scoped = createScope(new Map([['--sb-contrast-strong', computeSurfaceTone(theme.blur_tint_color).strong]]), root);
        const surface = companionSurface(scoped);
        const doneStatus = paint(colourOf(declared('.ica--companion-card--done .ica--companion-status', 'background'), scoped), surface);
        const success = displayed(colourOf(declared('.ica--companion-card--done .ica--companion-status > i', 'color'), scoped));

        expect(contrastRatio(success, doneStatus)).toBeGreaterThanOrEqual(3);
    });
});
