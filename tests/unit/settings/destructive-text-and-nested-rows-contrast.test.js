import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, createScope, declaredValue, displayed, paint, parseStylesheet } from '../../support/helpers/css-colour.js';
import { rootScopeOf } from '../../support/helpers/toast-theme-colours.js';
import { computeSurfaceTone, getDestructiveTextShare } from '../../../public/scripts/sillybunny-theme-css.js';

// Destructive text on a row's own fill, the nested rows of an expander row, the arrow of an open one and the restriction badge in a
// sampler's open row, in every bundled theme. The fills are read from
// `sillybunny-theme.css` and the theme file: a group's card fill on the View, the Window and the Popover, and inside an expander
// row the nested shade (libadwaita's `list.nested`), a boxed list in it and the nested shade again. The share that power-user.js
// sets for the destructive ink comes from `getDestructiveTextShare()`, as on the page (`rootScopeOf()`).
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themes = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort()
    .map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));
const TABS = [parseStylesheet(readFileSync(new URL('../../../public/css/sillybunny-tabs.css', import.meta.url), 'utf8'))];
const SETTINGS = [parseStylesheet(readFileSync(new URL('../../../public/css/sillybunny-settings.css', import.meta.url), 'utf8'))];
const ENTITY_LIST = [parseStylesheet(readFileSync(new URL('../../../public/css/sillybunny-entity-list.css', import.meta.url), 'utf8'))];

/** The rule that gives each kind of expander its Accent arrow while it is open, with the sheet that holds it. */
const OPEN_ARROWS = [
    ['expander row', TABS, '.ds-row-expander.is-open:not(.is-insensitive) .ds-row-expander__arrow'],
    ['Connections drawer', SETTINGS, '#sb-settings-page .sb-connections-panel .sb-connections-expander:not(.is-insensitive) > .inline-drawer-toggle .inline-drawer-icon.up'],
    ['folder row', ENTITY_LIST, '.sb-folder-row[aria-expanded=\'true\']:not(.is-insensitive) .ds-entity-row__chevron'],
];

const TEXT_CONTRAST = 4.5;
/** WCAG 2.2 SC 1.4.11, for a glyph that shows a state: the arrow of an open expander row. */
const GRAPHIC_CONTRAST = 3;

/**
 * The themes whose Destructive Red needs a mix toward white or black, with the share. Every other theme keeps libadwaita's red
 * unchanged. A theme that moves fails here until its share is written down, so a change of the guard shows its reach.
 */
const DESTRUCTIVE_SHARES = {
    'Gruvbox Light': '4%',
    'Lime': '34%',
    'Mint': '4%',
    'Tokyo Night Day': '7%',
};

function fillsOf(theme) {
    const root = rootScopeOf(theme);
    const colour = value => colourOf(value, root);
    const card = colour('var(--sb-card-fill)');
    const shade = colour('var(--sb-nested-list-bg)');
    const stack = base => {
        const row = paint(card, base);
        const nested = paint(shade, row);
        return { row, nested, 'nested list': paint(shade, paint(card, nested)) };
    };
    const layers = { view: 'var(--sb-layer-view)', window: 'var(--sb-layer-window)' };
    const fills = { popover: displayed(colour('var(--sb-layer-popover)')) };
    for (const [layer, value] of Object.entries(layers)) {
        for (const [part, fill] of Object.entries(stack(displayed(colour(value))))) fills[`${layer} ${part}`] = fill;
    }
    return { root, fills };
}

const below = (ink, fills, minimum = TEXT_CONTRAST) => Object.entries(fills)
    .map(([name, fill]) => [name, contrastRatio(paint(ink, fill), fill)])
    .filter(([, ratio]) => ratio < minimum)
    .map(([name, ratio]) => `${name} ${ratio.toFixed(2)}`);

describe('Destructive Red as text on a row', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s keeps 4.5:1 on every row fill', (_name, theme) => {
        const { root, fills } = fillsOf(theme);
        expect(below(colourOf('var(--sb-color-danger-text)', root), fills)).toEqual([]);
    });

    test('mixes the red only in the themes where libadwaita\'s red falls under 4.5:1', () => {
        const shares = Object.fromEntries(themes
            .map(theme => [theme.name, getDestructiveTextShare(theme.main_text_color, theme.blur_tint_color, theme.chat_tint_color)])
            .filter(([, share]) => share !== '0%'));
        expect(shares).toEqual(DESTRUCTIVE_SHARES);
    });
});

describe('the nested rows of an expander row', () => {
    test('take half of libadwaita\'s card shade on both tones', () => {
        const dark = rootScopeOf(themes.find(theme => theme.name === 'Libadwaita Dark'));
        const light = rootScopeOf(themes.find(theme => theme.name === 'Libadwaita Light'));
        expect(colourOf('var(--sb-nested-list-bg)', dark)).toMatchObject({ rgb: [0, 0, 6], alpha: expect.closeTo(0.18, 3) });
        expect(colourOf('var(--sb-nested-list-bg)', light)).toMatchObject({ rgb: [0, 0, 6], alpha: expect.closeTo(0.035, 3) });
        expect(declaredValue(TABS, { selector: '.ds-row-expander-content', property: 'background' })).toBe('var(--sb-nested-list-bg)');
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps body text at 4.5:1 there wherever a row of the group does', (_name, theme) => {
        const { root, fills } = fillsOf(theme);
        const ink = colourOf('var(--SmartThemeBodyColor)', root);
        const failing = below(ink, fills);
        // A theme whose body ink already falls under 4.5:1 on a plain row (Solarized Dark) is the theme's own case.
        const rowsHold = !failing.some(name => name.split(' ')[1] === 'row');
        expect(rowsHold ? failing : []).toEqual([]);
    });
});

describe('the arrow of an open expander row', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s keeps it at 3:1 on every row fill', (_name, theme) => {
        const { root, fills } = fillsOf(theme);
        // The Characters list shows its folder rows on the sidebar, in a boxed list.
        const sidebar = displayed(colourOf('var(--sb-sidebar-bg)', root));
        const all = { ...fills, sidebar, 'sidebar row': paint(colourOf('var(--sb-card-fill)', root), sidebar) };
        const failing = OPEN_ARROWS.flatMap(([name, sheets, selector]) => below(colourOf(declaredValue(sheets, { selector, property: 'color' }), root), all, GRAPHIC_CONTRAST)
            .map(fill => `${name}: ${fill}`));
        expect(failing).toEqual([]);
    });

    test('an open Connections drawer shows its Accent without the upstream brightness filter', () => {
        expect(declaredValue(SETTINGS, { selector: OPEN_ARROWS[1][2], property: 'filter' })).toBe('none');
    });
});

describe('the provider restriction badge of a sampler', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s keeps its text at 4.5:1 on its tint in the open sampler row', (_name, theme) => {
        const { root, fills } = fillsOf(theme);
        // power-user.js sets the strong contrast ink on the root element from the theme's blur tint.
        const page = createScope(new Map([['--sb-contrast-strong', computeSurfaceTone(theme.blur_tint_color).strong]]), root);
        const badge = '#sb-settings-page .sb-sampling-panel .sb-capability-forbidden-badge';
        const chip = paint(colourOf(declaredValue(SETTINGS, { selector: badge, property: 'background' }), page), fills['view nested']);
        const ink = colourOf(declaredValue(SETTINGS, { selector: badge, property: 'color' }), page);
        expect(contrastRatio(paint(ink, chip), chip)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    });
});
