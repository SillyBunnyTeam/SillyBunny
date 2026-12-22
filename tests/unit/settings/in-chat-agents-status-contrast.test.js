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

/** The surfaces under a companion note's card: the View, and the bot message tint of the default Documents chat style. */
function noteSurfaces(root) {
    const view = displayed(colourOf('var(--sb-layer-view)', root));
    const card = colourOf('var(--sb-card-fill)', root);
    return [view, paint(colourOf('var(--SmartThemeBotMesBlurTintColor)', root), view)].map(message => paint(card, message));
}

/** Token pills sit on a panel row's card fill over the side panel body, which is the Window layer. */
function pillSurface(root) {
    return paint(colourOf('var(--sb-card-fill)', root), displayed(colourOf('var(--sb-layer-window)', root)));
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
        const status = (selector, backgroundSelector = selector) => ({
            color: colourOf(declared(selector, 'color'), scoped),
            background: colourOf(declared(backgroundSelector, 'background'), scoped),
            opacity: Number(declared(selector, 'opacity') ?? 1),
        });

        for (const surface of noteSurfaces(scoped)) {
            expect(contrastOf(status('.ica--companion-status'), surface)).toBeGreaterThanOrEqual(4.5);
            expect(contrastOf(status('.ica--companion-card--done .ica--companion-status'), surface)).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastOf(status('.ica--card-pill--tokens'), pillSurface(scoped))).toBeGreaterThanOrEqual(4.5);
        expect(declared('.ica--card-pill--tokens', 'opacity')).toBe('1');
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps the Done check at 3:1', (_name, theme) => {
        const root = rootScopeOf(theme);
        const scoped = createScope(new Map([['--sb-contrast-strong', computeSurfaceTone(theme.blur_tint_color).strong]]), root);
        const success = displayed(colourOf(declared('.ica--companion-card--done .ica--companion-status > i', 'color'), scoped));

        for (const surface of noteSurfaces(scoped)) {
            const doneStatus = paint(colourOf(declared('.ica--companion-card--done .ica--companion-status', 'background'), scoped), surface);
            expect(contrastRatio(success, doneStatus)).toBeGreaterThanOrEqual(3);
        }
    });
});
