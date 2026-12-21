import { afterAll, describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, displayed, paint } from '../../support/helpers/css-colour.js';
import { rootScopeOf } from '../../support/helpers/toast-theme-colours.js';

// The connection status that a TTS provider writes as the value of its status row (VoxSherpa's), in the theme's success and error
// colours (`250-extension-provider-groups.css`), on a group of the settings page: the card fill over the page's canvas. It is
// read from the stylesheet and the theme file, without a browser. The status is text, so it needs 4.5:1; the words carry the state
// and the colour only repeats it. When the status colours move, run `PRINT_STATUS_PAIRS=1 npm run test:unit -- provider-status-contrast`
// from `tests/`; it prints the current BELOW_THE_FLOOR to paste in, and judges nothing.
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const TEXT_CONTRAST = 4.5;

/** The themes that DESIGN.md takes the status colours from: libadwaita's two styles. They must keep the floor. */
const REFERENCE_THEMES = ['Libadwaita Dark', 'Libadwaita Light'];

/**
 * The states whose colour falls under 4.5:1 on a group today, by theme. The test stays green and lists them: a state that reaches
 * the floor makes its theme's test fail until it is taken out here, and a new failure fails until it is fixed or added.
 *
 * Each is libadwaita's standalone status colour (DESIGN.md Colours, Secondary), which these themes do not set, on the theme's own
 * card fill. A colour that holds 4.5:1 on these fills is not the theme's status colour, so the choice is the maintainers'.
 */
const BELOW_THE_FLOOR = {
    'Catppuccin Latte': ['success'],
    'Everforest Dark': ['error'],
    'Gruvbox Light': ['success'],
    'Lime': ['success', 'error'],
    'Mint': ['error'],
    'Nord Light': ['success'],
    'Solarized Light': ['success'],
    'Sonokai Andromeda Light': ['success'],
    'Sonokai Atlantis Light': ['success'],
    'Sonokai Default Light': ['success'],
    'Sonokai Espresso Light': ['success'],
    'Sonokai Espresso': ['error'],
    'Sonokai Maia Light': ['success'],
    'Sonokai Shusia Light': ['success'],
    'Tokyo Night Day': ['success', 'error'],
};

const STATES = Object.freeze({ success: '--sb-color-success', error: '--sb-color-danger' });

const PRINT = Boolean(process.env.PRINT_STATUS_PAIRS);
const current = {};
afterAll(() => {
    if (PRINT) {
        // eslint-disable-next-line no-console -- The point of the switch is the printed list.
        console.log(`const BELOW_THE_FLOOR = {\n${Object.entries(current).map(([name, states]) => `    ${JSON.stringify(name).replace(/"/g, '\'')}: [${states.map(state => `'${state}'`).join(', ')}],`).join('\n')}\n};`);
    }
});

describe('a provider\'s connection status on a settings group', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s', (name, theme) => {
        const root = rootScopeOf(theme);
        const canvas = displayed(colourOf('var(--sb-layer-canvas)', root));
        const group = paint(colourOf('var(--sb-card-fill)', root), canvas);
        const below = Object.entries(STATES)
            .filter(([, token]) => contrastRatio(paint(colourOf(`var(${token})`, root), group), group) < TEXT_CONTRAST)
            .map(([state]) => state);
        if (PRINT) {
            if (below.length) current[name] = below;
            return;
        }
        expect({ name, below }).toEqual({ name, below: BELOW_THE_FLOOR[name] ?? [] });
    });

    test('libadwaita\'s two styles keep the floor', () => {
        expect(REFERENCE_THEMES.filter(name => BELOW_THE_FLOOR[name])).toEqual([]);
        expect(themes.filter(theme => REFERENCE_THEMES.includes(theme.name))).toHaveLength(REFERENCE_THEMES.length);
    });

    test('every theme that BELOW_THE_FLOOR names is a bundled theme', () => {
        expect(Object.keys(BELOW_THE_FLOOR).filter(name => !themes.some(theme => theme.name === name))).toEqual([]);
    });
});
