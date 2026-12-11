import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, paint } from './helpers/css-colour.js';
import { rootScopeOf } from './helpers/toast-theme-colours.js';

// The shared focus ring (`--sb-focus-ring-color`, DESIGN.md Elevation, Focus Ring) on the surfaces that carry the rings of the
// keyboard audit's K-6 and K-11 fixes: the editors' header and dropdown buttons (the window layer and the raised control fill),
// the composer's buttons (the canvas, which the bottom bar takes), Home cards and rows (the card fill over the view), and the
// view itself. It is read from the stylesheet and the theme file, without a browser, and judged against the ring as it is.
// The ring colour is the maintainers' to change: when it moves, regenerate BELOW_THE_FLOOR from the failure message.
const themesDirectory = new URL('../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

/** WCAG 2.2 success criterion 1.4.11 asks 3:1 of the indicator of a focused control. */
const NON_TEXT_CONTRAST = 3;

/** The themes that DESIGN.md names the ring for: libadwaita's two styles. They must keep the floor on every surface. */
const REFERENCE_THEMES = ['Libadwaita Dark', 'Libadwaita Light'];

/**
 * The surfaces on which the ring of a bundled theme falls under 3:1 today, by theme. The test stays green and lists them: a pair
 * that reaches the floor makes its theme's test fail until it is taken out here, and a new failure fails until it is fixed or added.
 */
const BELOW_THE_FLOOR = {
    'Amber Dusk': ['canvas', 'card', 'raised control'],
    'Cappuccino': ['card'],
    'Cerulean': ['view', 'window layer', 'canvas', 'card', 'raised control'],
    'Everforest Dark': ['window layer', 'canvas', 'card', 'raised control'],
    'Everforest Light': ['view', 'canvas', 'card', 'raised control'],
    'Glacier': ['window layer', 'canvas', 'card', 'raised control'],
    'Gruvbox Dark': ['raised control'],
    'Lime': ['window layer', 'canvas', 'card', 'raised control'],
    'Magenta': ['view', 'window layer', 'canvas', 'card', 'raised control'],
    'Mint': ['window layer', 'canvas', 'card', 'raised control'],
    'Neon Yellow': ['view', 'window layer', 'canvas', 'card', 'raised control'],
    'Nord Light': ['view', 'window layer', 'canvas', 'card', 'raised control'],
    'Nord': ['canvas', 'raised control'],
    'Plum': ['window layer', 'canvas', 'card', 'raised control'],
    'Rose': ['view', 'window layer', 'canvas', 'card', 'raised control'],
    'Rosé Pine Dawn': ['canvas', 'raised control'],
    'Slate': ['raised control'],
    'Solarized Dark': ['view', 'window layer', 'canvas', 'card', 'raised control'],
    'Solarized Light': ['view', 'canvas', 'card', 'raised control'],
    'Sonokai Andromeda Light': ['canvas', 'raised control'],
    'Sonokai Andromeda': ['raised control'],
    'Sonokai Atlantis Light': ['view', 'canvas', 'card', 'raised control'],
    'Sonokai Atlantis': ['raised control'],
    'Sonokai Default Light': ['view', 'canvas', 'card', 'raised control'],
    'Sonokai Default': ['raised control'],
    'Sonokai Espresso Light': ['raised control'],
    'Sonokai Maia Light': ['view', 'canvas', 'card', 'raised control'],
    'Sonokai Shusia': ['raised control'],
    'Tokyo Night': ['canvas', 'card', 'raised control'],
};

/** The surfaces as the stylesheet paints them, each as an opaque colour. */
function surfacesOf(root) {
    const layer = name => colourOf(`var(${name})`, root);
    const view = layer('--sb-layer-view').rgb;
    const windowLayer = layer('--sb-layer-window').rgb;
    return {
        'view': view,
        'window layer': windowLayer,
        'canvas': layer('--sb-layer-canvas').rgb,
        'card': paint(layer('--sb-card-fill'), view),
        'raised control': paint(layer('--sb-raised-bg'), windowLayer),
    };
}

describe('the focus ring on the surfaces that draw it', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s', (name, theme) => {
        const root = rootScopeOf(theme);
        const ring = colourOf('var(--sb-focus-ring-color)', root);
        const below = Object.entries(surfacesOf(root))
            .filter(([, surface]) => contrastRatio(paint(ring, surface), surface) < NON_TEXT_CONTRAST)
            .map(([label]) => label);
        expect({ name, below }).toEqual({ name, below: BELOW_THE_FLOOR[name] ?? [] });
    });

    test('libadwaita\'s two styles keep the floor on every surface', () => {
        expect(REFERENCE_THEMES.filter(name => BELOW_THE_FLOOR[name])).toEqual([]);
        expect(themes.filter(theme => REFERENCE_THEMES.includes(theme.name))).toHaveLength(REFERENCE_THEMES.length);
    });

    test('every theme that BELOW_THE_FLOOR names is a bundled theme', () => {
        expect(Object.keys(BELOW_THE_FLOOR).filter(name => !themes.some(theme => theme.name === name))).toEqual([]);
    });
});
