import { describe, expect, test } from '@jest/globals';
import { parse } from '@adobe/css-tools';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, displayed, paint } from '../../support/helpers/css-colour.js';
import { STYLE_SURFACES, messageSurfaces } from '../../support/helpers/theme-message-contrast.js';
import { rootScopeOf, toneOf } from '../../support/helpers/toast-theme-colours.js';

// The focus ring of a message on every bundled theme, read from the stylesheets and the theme files without a browser. A focused
// roleplay message draws a 2px inset ring in solid Accent at the edge of its own surface, in each of the eight chat
// styles; a focused Conversation message draws the same ring round its bubble. The ring is a shape that WCAG 1.4.11 asks 3:1 of,
// against the surface that it is drawn on. The surfaces are those of `theme-message-contrast.js`, with no picture under the chat.
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const NON_TEXT_CONTRAST = 3;

/**
 * The pairs that fall short of 3:1. None does: a message draws its ring in solid Accent. A pair that must fall short goes here with its
 * theme; the test fails for a theme that is listed and holds, and for one that fails and is not listed.
 */
const BELOW_THE_FLOOR = {};

/**
 * The pairs that fall short of 3:1 with the shared ring (`--sb-focus-ring-color`, Accent at 80%) in place of solid Accent: the own
 * bubble of Solarized Dark, at 2.53:1. That one pair is why a message keeps its own ring (DESIGN.md, Chat Transcript). When the
 * shared ring changes, this list is what to review: if it empties, a message can take the shared ring and `--sb-transcript-focus-ring`
 * can go.
 */
const SHARED_RING_BELOW_THE_FLOOR = { 'Solarized Dark': ['ring on a own bubble'] };

const chatStyles = readFileSync(new URL('../../../public/css/sillybunny-chat-styles.css', import.meta.url), 'utf8');
const conversationSheet = parse(readFileSync(new URL('../../../public/css/sillybunny-conversation.css', import.meta.url), 'utf8'));
const chatSheet = parse(chatStyles);
const themeSheet = parse(readFileSync(new URL('../../../public/css/sillybunny-theme.css', import.meta.url), 'utf8'));

/** The last value that a rule of a stylesheet gives a property, for a rule whose selector list holds `selector`. */
function declaredIn(sheet, selector, property) {
    const rules = sheet.stylesheet.rules.filter(item => item.type === 'rule' && item.selectors.includes(selector));
    return rules.flatMap(rule => rule.declarations).filter(declaration => declaration.property === property).at(-1)?.value;
}

const MESSAGE_RULE = '#chat > .mes:focus-visible';
const MESSAGE_RING_RULE = `${MESSAGE_RULE}::after`;
const BUBBLE_RING_RULE = '.sb-conversation-message:focus-visible .sb-conversation-message-bubble';

/** The pairs of a theme: [name, ratio], for the ring that `ringToken` names. */
function pairsOf(theme, ringToken = '--sb-accent') {
    const root = rootScopeOf(theme);
    const ring = colourOf(`var(${ringToken})`, root);
    const ratio = (surface) => contrastRatio(paint(ring, surface), surface);
    const pairs = [];
    for (const style of Object.keys(STYLE_SURFACES)) {
        messageSurfaces(theme, style, null).forEach((surface, index) => {
            pairs.push([`ring on a ${style} message (${index === 0 ? 'character' : 'user'})`, ratio(surface.map(channel => Math.round(channel)))]);
        });
    }
    const view = displayed(colourOf('var(--sb-layer-view)', root));
    for (const [speaker, token] of [['own', '--sb-conv-bubble-own-bg'], ['other', '--sb-conv-bubble-other-bg']]) {
        const bubble = declaredIn(conversationSheet, '.sb-conversation-timeline', token);
        pairs.push([`ring on a ${speaker} bubble`, ratio(paint(colourOf(bubble, root), view))]);
    }
    return pairs;
}

const failingOf = (theme, ringToken) => pairsOf(theme, ringToken).filter(([, value]) => value < NON_TEXT_CONTRAST).map(([name]) => name);
const knownFor = themeName => Object.entries(BELOW_THE_FLOOR).filter(([, names]) => names.includes(themeName)).map(([pair]) => pair);

describe('the focus ring of a message on every bundled theme', () => {
    test('covers every bundled theme, in both tones', () => {
        expect(themes.length).toBeGreaterThan(0);
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
        expect(new Set(themes.map(toneOf))).toEqual(new Set(['dark', 'light']));
    });

    test('lists a known gap only for a theme that has the bundled file', () => {
        const names = new Set(themes.map(theme => theme.name));
        for (const listed of Object.values(BELOW_THE_FLOOR).flat()) {
            expect(names.has(listed)).toBe(true);
        }
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps the ring of a message at 3:1, but for the gaps that are listed', (_name, theme) => {
        const failing = failingOf(theme);
        const known = knownFor(theme.name);

        expect({
            belowAndNotListed: failing.filter(pair => !known.includes(pair)),
            listedAndNowHolding: known.filter(pair => !failing.includes(pair)),
        }).toEqual({ belowAndNotListed: [], listedAndNowHolding: [] });
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s: the shared ring falls under 3:1 on a message only where SHARED_RING_BELOW_THE_FLOOR says', (name, theme) => {
        expect({ name, below: failingOf(theme, '--sb-focus-ring-color') }).toEqual({ name, below: SHARED_RING_BELOW_THE_FLOOR[name] ?? [] });
    });

    test('reads the same pairs for every theme', () => {
        const names = themes.map(theme => pairsOf(theme).map(([name]) => name).join('|'));

        expect(new Set(names).size).toBe(1);
    });

    test('is a measure of the rings that the stylesheets draw', () => {
        // A roleplay message takes a solid Accent ring, with a transparent outline so that forced colours repaint it.
        expect(declaredIn(chatSheet, MESSAGE_RING_RULE, 'box-shadow')).toBe('var(--sb-transcript-focus-ring)');
        expect(declaredIn(themeSheet, ':root', '--sb-transcript-focus-ring')).toBe('inset 0 0 0 2px var(--sb-accent)');
        expect(declaredIn(chatSheet, MESSAGE_RULE, 'outline')).toBe('2px solid transparent');
        // A Conversation message draws it round the bubble and none round its wider row.
        expect(declaredIn(conversationSheet, BUBBLE_RING_RULE, 'box-shadow')).toBe('var(--sb-transcript-focus-ring)');
        expect(declaredIn(conversationSheet, '.sb-conversation-message:focus-visible', 'box-shadow')).toBe('none');
        expect(declaredIn(conversationSheet, '.sb-conversation-message:focus-visible', 'outline')).toBe('2px solid transparent');
    });

    test('measures a ratio between 1 and 21 for every pair', () => {
        for (const theme of themes) {
            for (const [name, value] of pairsOf(theme)) {
                expect([theme.name, name, value >= 1 && value <= 21]).toEqual([theme.name, name, true]);
            }
        }
    });
});
