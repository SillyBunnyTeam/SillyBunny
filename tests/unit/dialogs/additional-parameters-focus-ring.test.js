import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { declarationsOf, declaredValue, parseStylesheet } from '../../support/helpers/css-colour.js';

const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themes = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort()
    .map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));
const sheets = [
    'css/sillybunny-theme.css', 'css/sillybunny-tabs.css', 'css/sillybunny-character-list.css',
    'css/sillybunny-color-picker.css', 'scripts/extensions/in-chat-agents/style.css',
].map(path => parseStylesheet(readFileSync(new URL(`../../../public/${path}`, import.meta.url), 'utf8')));

const fields = ':is(textarea, input:not([type]), input:is([type=\'text\'], [type=\'search\'], [type=\'number\'], [type=\'password\'], [type=\'email\'], [type=\'url\'], [type=\'tel\']), select)';

const focusRules = (theme, tag) => declarationsOf([parseStylesheet(theme.custom_css ?? '')])
    .filter(({ selectors }) => selectors.some(selector => new RegExp(`(^|[\\s,>+~])${tag}(\\.[\\w-]+)*:focus`).test(selector)));

describe('the standalone field ring shared by the Additional Parameters text areas', () => {
    test.each([
        '.text_pole:focus', 'textarea.text_pole:focus', 'input.text_pole:focus', 'select.text_pole:focus',
        'select:where(:not([multiple]):not([size]):not(.select2-hidden-accessible)):focus',
        `${fields}:focus:not([disabled]):not([readonly])`, `${fields}:focus-visible`,
        '.sb-color-picker-field input:focus', '.sb-search-entry:focus-within', '.sb-character-list__search-entry:focus-within',
        '.ica--tpanel :is(.ica--chatonly-input, .ica--plot-objective-input):focus',
    ])('%s draws the inner band as an outline inside the focus border', selector => {
        const declared = property => declaredValue(sheets, { selector, property });
        expect({ outline: declared('outline'), offset: declared('outline-offset'), shadow: declared('box-shadow') })
            .toEqual({ outline: 'var(--sb-entry-focus-ring)', offset: '-2px', shadow: 'none' });
    });

    test.each(['input', 'textarea'])('keeps its band in themes that replace the focus shadow of a %s', tag => {
        const glowing = themes.filter(theme => focusRules(theme, tag).some(({ name }) => name === 'box-shadow')).map(theme => theme.name);
        const outlining = themes.filter(theme => focusRules(theme, tag).some(({ name }) => name.startsWith('outline'))).map(theme => theme.name);

        expect(glowing).toEqual(expect.arrayContaining(['Black Orange', 'Hacker-Terminal', 'Hacker-Terminal-Light', 'Verdant', 'Verdant Light']));
        expect(outlining).toEqual([]);
    });
});
