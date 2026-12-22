import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, declaredValue, displayed, paintUnrounded, parseStylesheet } from '../../support/helpers/css-colour.js';
import { APP_SHEETS, rootScopeOf } from '../../support/helpers/toast-theme-colours.js';

const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));
const MINIMUM_CONTRAST = 3;
const tabs = parseStylesheet(readFileSync(new URL('../../../public/css/sillybunny-tabs.css', import.meta.url), 'utf8'));
const indicator = property => declaredValue([tabs], { selector: '.ds-row-entry__caps-lock', property });
const opacity = Number(indicator('opacity'));
const colour = indicator('color');
const card = declaredValue([tabs], { selector: '.ds-pref-group', property: 'background' });
const field = declaredValue(APP_SHEETS, { selector: 'input.text_pole', property: 'background-color' });
const surfaces = {
    'Connections': declaredValue([tabs], { selector: '.sb-shell-panel-scroller', property: 'background' }),
    'Add Secret': declaredValue(APP_SHEETS, { selector: 'dialog.popup.sb-dialog--dialog', property: 'background' }),
};

// Chromium premultiplies the card's 8-bit channels before it blends the fill with the opaque layer underneath.
// Rounding only the final sum shifts the dark card by a channel and can change the contrast by more than 0.1.
function cardPixels(fill, layer) {
    const alpha = Math.round(fill.alpha * 255);
    return fill.rgb.map((channel, index) => Math.round(channel * alpha / 255) + Math.floor(layer[index] * (256 - alpha) / 256));
}

function indicatorContrast(root, layer, strength) {
    const row = cardPixels(colourOf(card, root), displayed(colourOf(layer, root)));
    const surface = cardPixels(colourOf(field, root), row);
    const ink = colourOf(colour, root);
    const foreground = paintUnrounded({ ...ink, alpha: ink.alpha * strength }, surface);
    return contrastRatio(foreground, surface);
}

describe('bundled theme Caps Lock indicator contrast', () => {
    test('covers every bundled theme', () => {
        expect(themes.length).toBeGreaterThan(0);
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
    });

    describe.each(Object.entries(surfaces))('%s', (_surface, layer) => {
        test.each(themes.map(theme => [theme.name, theme]))('%s gives the indicator at least 3:1 contrast', (_name, theme) => {
            expect(indicatorContrast(rootScopeOf(theme), layer, opacity)).toBeGreaterThanOrEqual(MINIMUM_CONTRAST);
        });

        test('libadwaita’s 30% opacity falls below the non-text contrast minimum', () => {
            expect(themes.some(theme => indicatorContrast(rootScopeOf(theme), layer, 0.3) < MINIMUM_CONTRAST)).toBe(true);
        });
    });
});
