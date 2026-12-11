import { afterAll, describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, paint } from './helpers/css-colour.js';
import { rootScopeOf } from './helpers/toast-theme-colours.js';

// The shared focus ring (`--sb-focus-ring-color`, DESIGN.md Elevation, Focus Ring) on the surfaces that carry the rings of the
// keyboard audit's K-6 and K-11 fixes: the editors' header and dropdown buttons (the window layer and the raised control fill),
// the composer's buttons (the canvas, which the bottom bar takes), Home cards and rows (what they paint, `--sb-home-tint`, over the view),
// and the view itself. It is read from the stylesheet and the theme file, without a browser, and judged against the ring as it is.
// The ring colour is the maintainers' to change: when it moves, run `PRINT_RING_PAIRS=1 npm run test:unit -- focus-ring-surface-contrast`
// from `tests/`; it prints the current BELOW_THE_FLOOR to paste in, and judges nothing.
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
    'Amber Dusk': ['canvas', 'Home card', 'raised control'],
    'Cappuccino': ['Home card'],
    'Cerulean': ['view', 'window layer', 'canvas', 'Home card', 'raised control'],
    'Everforest Dark': ['window layer', 'canvas', 'Home card', 'raised control'],
    'Everforest Light': ['view', 'canvas', 'Home card', 'raised control'],
    'Glacier': ['window layer', 'canvas', 'Home card', 'raised control'],
    'Gruvbox Dark': ['raised control'],
    'Gruvbox Light': ['Home card'],
    'Lime': ['window layer', 'canvas', 'Home card', 'raised control'],
    'Magenta': ['view', 'window layer', 'canvas', 'Home card', 'raised control'],
    'Mint': ['window layer', 'canvas', 'Home card', 'raised control'],
    'Neon Yellow': ['view', 'window layer', 'canvas', 'Home card', 'raised control'],
    'Nord Light': ['view', 'window layer', 'canvas', 'Home card', 'raised control'],
    'Nord': ['canvas', 'raised control'],
    'Plum': ['window layer', 'canvas', 'Home card', 'raised control'],
    'Rose': ['view', 'window layer', 'canvas', 'Home card', 'raised control'],
    'Rosé Pine Dawn': ['canvas', 'Home card', 'raised control'],
    'Slate': ['raised control'],
    'Solarized Dark': ['view', 'window layer', 'canvas', 'Home card', 'raised control'],
    'Solarized Light': ['view', 'canvas', 'Home card', 'raised control'],
    'Sonokai Andromeda Light': ['canvas', 'Home card', 'raised control'],
    'Sonokai Andromeda': ['raised control'],
    'Sonokai Atlantis Light': ['view', 'canvas', 'Home card', 'raised control'],
    'Sonokai Atlantis': ['raised control'],
    'Sonokai Default Light': ['view', 'canvas', 'Home card', 'raised control'],
    'Sonokai Default': ['raised control'],
    'Sonokai Espresso Light': ['Home card', 'raised control'],
    'Sonokai Maia Light': ['view', 'canvas', 'Home card', 'raised control'],
    'Sonokai Shusia': ['raised control'],
    'Tokyo Night Day': ['Home card'],
    'Tokyo Night': ['canvas', 'Home card', 'raised control'],
};

/** What a Home card and a recent chat paint: `--sb-home-tint` of `.sbHomeLayout`. */
const HOME_TINT = 'color-mix(in srgb, var(--SmartThemeBodyColor) 8%, transparent)';

/** The surfaces as the stylesheet paints them, each as an opaque colour. */
function surfacesOf(root) {
    const layer = name => colourOf(`var(${name})`, root);
    const view = layer('--sb-layer-view').rgb;
    const windowLayer = layer('--sb-layer-window').rgb;
    return {
        'view': view,
        'window layer': windowLayer,
        'canvas': layer('--sb-layer-canvas').rgb,
        // The Home layout declares its own tint (`.sbHomeLayout` in `sillybunny-home.css`), the body colour at 8%, in both tones: it is not
        // `--sb-card-fill`, which is the view itself in the light tone.
        'Home card': paint(colourOf(HOME_TINT, root), view),
        'raised control': paint(layer('--sb-raised-bg'), windowLayer),
    };
}

const PRINT = Boolean(process.env.PRINT_RING_PAIRS);
const current = {};
afterAll(() => {
    if (PRINT) {
        // eslint-disable-next-line no-console -- The point of the switch is the printed list.
        console.log(`const BELOW_THE_FLOOR = {\n${Object.entries(current).map(([name, labels]) => `    ${JSON.stringify(name).replace(/"/g, '\'')}: [${labels.map(label => `'${label}'`).join(', ')}],`).join('\n')}\n};`);
    }
});

describe('the focus ring on the surfaces that draw it', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s', (name, theme) => {
        const root = rootScopeOf(theme);
        const ring = colourOf('var(--sb-focus-ring-color)', root);
        const below = Object.entries(surfacesOf(root))
            .filter(([, surface]) => contrastRatio(paint(ring, surface), surface) < NON_TEXT_CONTRAST)
            .map(([label]) => label);
        if (PRINT) {
            if (below.length) current[name] = below;
            return;
        }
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
