import { afterAll, describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, displayed, paint } from '../../support/helpers/css-colour.js';
import { rootScopeOf } from '../../support/helpers/toast-theme-colours.js';

// The connection status that a TTS provider writes as the value of its status row (VoxSherpa's) on a group of the settings page:
// the card fill over the page's canvas (`250-extension-provider-groups.css`). The words are in the text colour and need 4.5:1; a
// success or error state adds a status glyph in the theme's success or error colour, an icon, which needs 3:1 (DESIGN.md Layout,
// Icons; WCAG 2.2 SC 1.4.11). It is read from the stylesheet and the theme file, without a browser. When the colours move, run
// `PRINT_STATUS_PAIRS=1 npm run test:unit -- provider-status-contrast` from `tests/`; it prints the current BELOW_THE_FLOOR to
// paste in, and judges nothing.
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const TEXT_CONTRAST = 4.5;
const ICON_CONTRAST = 3;

/** The themes that DESIGN.md takes the status colours from: libadwaita's two styles. They must keep the floor. */
const REFERENCE_THEMES = ['Libadwaita Dark', 'Libadwaita Light'];

/**
 * The parts that fall under their floor on a group today, by theme. The test stays green and lists them: a part that reaches the
 * floor makes its theme's test fail until it is taken out here, and a new failure fails until it is fixed or added.
 *
 * Solarized Dark: the text is the theme's own text colour on its own card fill (4.48:1), the colour of every row title on the page.
 * A text colour that holds 4.5:1 there is not the theme's, so the choice is the maintainers'.
 */
const BELOW_THE_FLOOR = {
    'Solarized Dark': ['text'],
};

/** Each part of the status: its colour and its floor. */
const PARTS = Object.freeze({
    'text': ['var(--sb-shell-text)', TEXT_CONTRAST],
    'success icon': ['var(--sb-color-success)', ICON_CONTRAST],
    'error icon': ['var(--sb-color-danger)', ICON_CONTRAST],
});

const PRINT = Boolean(process.env.PRINT_STATUS_PAIRS);
const current = {};
afterAll(() => {
    if (PRINT) {
        // eslint-disable-next-line no-console -- The point of the switch is the printed list.
        console.log(`const BELOW_THE_FLOOR = {\n${Object.entries(current).map(([name, parts]) => `    ${JSON.stringify(name).replace(/"/g, '\'')}: [${parts.map(part => `'${part}'`).join(', ')}],`).join('\n')}\n};`);
    }
});

describe('a provider\'s connection status on a settings group', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s', (name, theme) => {
        const root = rootScopeOf(theme);
        const canvas = displayed(colourOf('var(--sb-layer-canvas)', root));
        const group = paint(colourOf('var(--sb-card-fill)', root), canvas);
        const below = Object.entries(PARTS)
            .filter(([, [colour, floor]]) => contrastRatio(paint(colourOf(colour, root), group), group) < floor)
            .map(([part]) => part);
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
