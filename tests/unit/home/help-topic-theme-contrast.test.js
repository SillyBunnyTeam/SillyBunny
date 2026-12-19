import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, createScope, declaredValue, displayed, paint, parseStylesheet, toHex } from '../../support/helpers/css-colour.js';
import { APP_SHEETS, TEXT_CONTRAST, rootScopeOf, toneOf } from '../../support/helpers/toast-theme-colours.js';

/*
 * The inks and surfaces of a Help topic body in every bundled theme, read from the rules that paint them. A topic body
 * puts the body ink on a note, on the steps or a table and on a key, and puts a link on each of them. The note, the table
 * and the keycap draw a tint over the window, so a theme whose window is close to its ink could lose the contrast that
 * the ink has on the window itself. The steps have no fill, so they stand on the window.
 */

const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const WINDOWS_SHEET = parseStylesheet(readFileSync(new URL('../../../public/css/sillybunny-windows.css', import.meta.url), 'utf8'));
const SHEETS = [...APP_SHEETS, WINDOWS_SHEET];

const TOPIC = '.sbHelpPage[data-sb-help-view=\'topic\']';
const NOTE = `${TOPIC} > .sbHelpNote`;
const NOTE_LIGHT = `:root[data-sb-surface-tone='light'] ${NOTE}`;
const TABLE = `${TOPIC} > .sbHelpTable`;
const KEY = `${TOPIC} kbd`;
const KEY_LOOK = 'kbd.sbKeys > kbd';
const KEY_IN_BOX = `${TOPIC} > :is(.sbHelpNote, .sbHelpTable) kbd`;
const LINK = 'a[href]:not([class], [role], [href^=\'#\'], [href^=\'javascript:\'])';

const declared = (selector, property) => declaredValue(SHEETS, { selector, property });

/**
 * Every pair that a topic body draws, with its ratio.
 * @param {object} theme A bundled theme file.
 * @returns {{ id: string, ratio: number, foreground: string, background: string }[]}
 */
function pairsOf(theme) {
    const root = rootScopeOf(theme);
    const scope = createScope(new Map(), root);
    const window = displayed(colourOf('var(--sb-layer-window)', scope));
    const pairs = [];
    const add = (id, ink, surface) => {
        const foreground = paint(ink, surface);
        pairs.push({ id, ratio: contrastRatio(foreground, surface), foreground: toHex(foreground), background: toHex(surface) });
    };
    const fillOf = (selector, property, under) => paint(colourOf(declared(selector, property), scope), under);

    const note = fillOf(toneOf(theme) === 'light' ? NOTE_LIGHT : NOTE, 'background', window);
    const table = fillOf(TABLE, 'background', window);
    const surfaces = [['the window', window], ['a note', note], ['the steps', window], ['a table', table]];

    const bodyInk = colourOf(declared(KEY_LOOK, 'color'), scope);
    const linkInk = colourOf(declared(LINK, 'color'), scope);
    const visitedInk = colourOf(declared(`${LINK}:visited`, 'color'), scope);
    for (const [name, surface] of surfaces) {
        add(`text on ${name}`, bodyInk, surface);
        add(`link on ${name}`, linkInk, surface);
        add(`visited link on ${name}`, visitedInk, surface);
        const filled = name === 'a note' || name === 'a table';
        const key = fillOf(filled ? KEY_IN_BOX : KEY_LOOK, 'background', surface);
        add(`key text on ${name}`, bodyInk, key);
    }
    return pairs;
}

/**
 * Cases that fail on the stylesheets as they are, by pair. The link is `--sb-accent` in every window of the app, so a
 * theme whose accent is borderline on its own window fails here for the cause that it fails in a toast or a row (see
 * `tests/unit/dialogs/toast-theme-contrast.test.js`); a value that fixes it is a deviation of DESIGN.md for the maintainers to decide.
 * A case that stops failing makes the test of its theme fail until the theme is taken out of its entry.
 */
const KNOWN_FAILURES = [
    {
        pair: ['link on a note', 'visited link on a note', 'link on a table', 'visited link on a table'],
        reason: [
            'The link is `--sb-accent`, the quote colour mixed 38% toward the body colour. The theme\'s own link on its window is 4.5:1 or a little',
            'more, and the tint of a note (the accent at 10%) or of a table card (the body colour at 8%, the card fill of libadwaita) lowers it to 4.24',
            'to 4.49:1. A link that holds 4.5:1 there needs a colour that the theme does not give it.',
        ].join(' '),
        themes: ['Solarized Dark'],
    },
];

const knownFailure = (theme, id) => KNOWN_FAILURES.some(entry => entry.pair.includes(id) && entry.themes.includes(theme.name));

describe('Help topic body contrast in the bundled themes', () => {
    test('covers every bundled theme', () => {
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
        expect(themes).toHaveLength(56);
    });

    test('reads the rules of the topic body', () => {
        expect(declared(KEY, 'display')).toBe('inline-block');
        const ids = pairsOf(themes[0]).map(pair => pair.id);
        expect(ids).toEqual(expect.arrayContaining([
            'text on a note', 'text on the steps', 'text on a table',
            'key text on the window', 'key text on a note', 'link on a note',
        ]));
    });

    test('a case that is listed as known still fails', () => {
        const fixed = KNOWN_FAILURES.flatMap(({ pair, themes: names }) => names.flatMap((name) => {
            const pairs = pairsOf(themes.find(theme => theme.name === name));
            return pair.filter(id => pairs.find(candidate => candidate.id === id).ratio >= TEXT_CONTRAST).map(id => `${name}: ${id}`);
        }));
        expect(fixed).toEqual([]);
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps the text of a topic body at 4.5:1', (_name, theme) => {
        const weak = pairsOf(theme)
            .filter(pair => pair.ratio < TEXT_CONTRAST && !knownFailure(theme, pair.id))
            .map(pair => `${pair.id}: ${pair.ratio.toFixed(2)}:1 (${pair.foreground} on ${pair.background})`);
        expect(weak).toEqual([]);
    });
});
