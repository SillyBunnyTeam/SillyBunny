import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { declarationsOf, declaredValue, parseStylesheet } from '../../support/helpers/css-colour.js';

// The YAML text areas of Additional Parameters are standalone fields, so they draw the field ring themselves: the focus border
// and a 1px band inside it (DESIGN.md Text Fields, Focus). Several bundled themes set `textarea:focus { box-shadow: … !important }`
// for a glow. That declaration replaces a band drawn as an inset box-shadow, so the band is an outline, which no theme sets.
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themes = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort()
    .map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));
const SHEETS = [parseStylesheet(readFileSync(new URL('../../../public/css/sillybunny-theme.css', import.meta.url), 'utf8'))];

const FOCUSED_FIELD = 'dialog.popup.sb-dialog .ds-row--stacked.sb-window-stacked-textarea textarea:focus:not([disabled]):not([readonly])';
const declared = property => declaredValue(SHEETS, { selector: FOCUSED_FIELD, property });

/** The declarations of a theme's custom CSS whose selector focuses a text area. */
const textAreaFocusRules = theme => declarationsOf([parseStylesheet(theme.custom_css ?? '')])
    .filter(({ selectors }) => selectors.some(selector => /(^|[\s,>+~])textarea(\.[\w-]+)*:focus/.test(selector)));

describe('the focus ring of the Additional Parameters text areas', () => {
    test('draws its inner band as an outline inside the focus border', () => {
        expect({ outline: declared('outline'), offset: declared('outline-offset'), shadow: declared('box-shadow') })
            .toEqual({ outline: '1px solid var(--sb-entry-focus-border)', offset: '-2px', shadow: 'none' });
    });

    test('keeps its band in the themes that replace the focus shadow of a text area', () => {
        const glowing = themes.filter(theme => textAreaFocusRules(theme).some(({ name }) => name === 'box-shadow')).map(theme => theme.name);
        const outlining = themes.filter(theme => textAreaFocusRules(theme).some(({ name }) => name.startsWith('outline'))).map(theme => theme.name);

        expect(glowing).toEqual(expect.arrayContaining(['Hacker-Terminal-Light', 'Verdant Light']));
        expect(outlining).toEqual([]);
    });
});
