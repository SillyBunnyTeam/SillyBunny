/** @jest-environment jsdom */
import { parse } from '@adobe/css-tools';
import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { colourOf, contrastRatio, declaredValue, displayed, paint, parseStylesheet } from '../../support/helpers/css-colour.js';
import { APP_SHEETS, rootScopeOf } from '../../support/helpers/toast-theme-colours.js';

// Destructive buttons and the responses of an alert (docs/DESIGN.md: Buttons, Dialogs). The colours are computed from the
// stylesheet and each theme file, and the share that power-user.js sets for the label comes from `getDestructiveButtonShare()`,
// as on the page (`rootScopeOf()`).
const publicDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public');
const themesDirectory = path.resolve(publicDirectory, '..', 'default', 'content', 'themes');
const themes = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort()
    .map(file => JSON.parse(readFileSync(path.join(themesDirectory, file), 'utf8')));
const byName = themes.map(theme => [theme.name, theme]);

const TEXT_CONTRAST = 4.5;
/** The themes that fill destructive buttons with the solid red, because their surface takes the red out of the tint (docs/DESIGN.md: Buttons, Destructive). */
const SOLID_FILL = ['Lime'];
/** WCAG 2.2 SC 1.4.11, for the focus ring. */
const RING_CONTRAST = 3;
/** The pressed tint is a moment under the finger. A label that held 4.5:1 on it would be pink or brown, so this guards the lowest theme's value. */
const PRESSED_CONTRAST = 3.3;
/** The share of `--sb-input-placeholder` holds 4.5:1 on rows at rest, not on a fill, so this guards the lowest theme's value there. */
const SECONDARY_ON_FILL_CONTRAST = 3.7;

const ENABLED = ':not(.disabled):not(.is-disabled):not([disabled]):not([aria-disabled=\'true\'])';
const DESTRUCTIVE = '.menu_button:is(.red_button, .redWarningBG, .menu_button_danger, .is-destructive:is(.popup-button-ok, .popup-button-custom, .sb-dialog__response))';
const LEGACY = '#dialogue_popup_controls > #dialogue_popup_ok.is-destructive';
const declared = (selector, property) => declaredValue(APP_SHEETS, { selector, property });

/** Every surface that a destructive button stands on: those of a dialog, and the page, groups and nested rows with upstream's red buttons. */
function surfacesOf(root) {
    const colour = value => colourOf(value, root);
    const surfaces = Object.fromEntries(['--sb-layer-alert', '--sb-layer-window', '--sb-layer-headerbar', '--sb-sidebar-bg', '--sb-layer-view']
        .map(token => [token, displayed(colour(`var(${token})`))]));
    for (const layer of ['--sb-layer-view', '--sb-layer-window']) {
        surfaces[`card on ${layer}`] = paint(colour('var(--sb-card-fill)'), surfaces[layer]);
        surfaces[`nested row on ${layer}`] = paint(colour('var(--sb-nested-list-bg)'), surfaces[`card on ${layer}`]);
    }
    return surfaces;
}

function lowestTextContrast(theme, fill) {
    const root = rootScopeOf(theme);
    const ink = colourOf(declared(`${DESTRUCTIVE}${ENABLED}`, 'color'), root);
    return Math.min(...Object.values(surfacesOf(root)).map(surface => {
        const tint = paint(colourOf(fill, root), surface);
        return contrastRatio(paint(ink, tint), tint);
    }));
}

describe('the colours of a destructive button', () => {
    const states = [
        ['at rest', declared(`${DESTRUCTIVE}${ENABLED}`, 'background'), 0.15, TEXT_CONTRAST],
        ['hovered', declared(`${DESTRUCTIVE}${ENABLED}:hover`, 'background'), 0.2, TEXT_CONTRAST],
        ['pressed', declared(`${DESTRUCTIVE}${ENABLED}:active`, 'background'), 0.35, PRESSED_CONTRAST],
    ];

    test.each(states)('%s, the fill is libadwaita\'s share of Destructive Red', (_state, fill, share) => {
        for (const [name, rgb] of [['Libadwaita Dark', [255, 147, 140]], ['Libadwaita Light', [195, 0, 0]]]) {
            const colour = colourOf(fill, rootScopeOf(themes.find(theme => theme.name === name)));
            expect(colour.alpha).toBeCloseTo(share, 3);
            colour.rgb.forEach((channel, index) => expect(channel).toBeCloseTo(rgb[index], 0));
        }
    });

    test.each(byName)('%s: the label is readable on the tint, on every surface that such a button stands on', (_name, theme) => {
        for (const [state, fill, , minimum] of states) {
            const required = SOLID_FILL.includes(theme.name) ? TEXT_CONTRAST : minimum;
            expect({ state, enough: lowestTextContrast(theme, fill) >= required }).toEqual({ state, enough: true });
        }
    });

    test.each(byName.filter(([name]) => !SOLID_FILL.includes(name)))('%s: the focus ring is the red and keeps 3:1 against the tint and the surface', (_name, theme) => {
        const root = rootScopeOf(theme);
        const [, ringColour] = /^inset 0 0 0 2px (.+)$/.exec(root.get('--sb-destructive-button-focus-ring'));
        const ring = colourOf(ringColour, root);
        const lowest = Math.min(...Object.values(surfacesOf(root)).flatMap(surface => {
            const tint = paint(colourOf(states[0][1], root), surface);
            const drawn = paint(ring, tint);
            return [contrastRatio(drawn, tint), contrastRatio(drawn, surface)];
        }));
        expect(lowest).toBeGreaterThanOrEqual(RING_CONTRAST);
    });

    test('the themes with a solid fill, and no other, set the button themselves', () => {
        expect(themes.filter(theme => /--sb-destructive-button-/.test(theme.custom_css ?? '')).map(theme => theme.name)).toEqual(SOLID_FILL);
    });

    test.each(SOLID_FILL)('%s: the fill is the opaque red, mixed with 10%% of the ink on hover and 20%% when pressed, and the ring outside keeps 3:1', name => {
        const root = rootScopeOf(themes.find(theme => theme.name === name));
        const [red, ink] = ['var(--sb-color-danger)', 'var(--SmartThemeBodyColor)'].map(value => colourOf(value, root).rgb);

        for (const [[, fill], share] of states.map((state, index) => [state, [0, 0.1, 0.2][index]])) {
            const colour = colourOf(fill, root);
            expect(colour.alpha).toBe(1);
            colour.rgb.forEach((channel, index) => expect(channel).toBeCloseTo(red[index] * (1 - share) + ink[index] * share, 0));
        }
        expect(root.get('--sb-destructive-button-focus-ring')).toBe('none');
        const [, ringColour] = /^2px solid (.+)$/.exec(root.get('--sb-destructive-button-focus-outline'));
        expect(Math.min(...Object.values(surfacesOf(root)).map(surface => contrastRatio(paint(colourOf(ringColour, root), surface), surface)))).toBeGreaterThanOrEqual(RING_CONTRAST);
    });

    test('focus draws the ring inside, or an outline where a theme sets one, and never both', () => {
        for (const theme of themes) {
            const root = rootScopeOf(theme);
            const drawn = ['ring', 'outline'].filter(form => root.get(`--sb-destructive-button-focus-${form}`) !== 'none');
            expect([theme.name, drawn]).toEqual([theme.name, [SOLID_FILL.includes(theme.name) ? 'outline' : 'ring']]);
        }
        for (const selector of [`${DESTRUCTIVE}${ENABLED}:focus-visible`, `${LEGACY}:focus-visible`]) {
            expect(declared(selector, 'outline')).toBe('var(--sb-destructive-button-focus-outline)');
            expect(declared(selector, 'outline-offset')).toBe('1px');
            expect(declared(selector, 'box-shadow')).toBe('var(--sb-destructive-button-focus-ring)');
        }
    });

    test('the legacy popup, whose rules need two ids, takes the same tokens', () => {
        for (const [state, property] of [['', 'background'], [':hover', 'background'], [':active', 'background']]) {
            expect(declared(`${LEGACY}${state}`, property)).toBe(declared(`${DESTRUCTIVE}${ENABLED}${state}`, property));
        }
        expect(declared(LEGACY, 'color')).toBe(declared(`${DESTRUCTIVE}${ENABLED}`, 'color'));
    });
});

/** The style rules of a stylesheet at any depth, with their selectors one by one. */
function styleRulesOf(source) {
    const found = [];
    const visit = nodes => nodes.forEach(node => {
        if (node.type === 'rule') found.push(node);
        if (Array.isArray(node.rules)) visit(node.rules);
    });
    visit(parse(source).stylesheet.rules);
    return found;
}

describe('no destructive button has a solid fill', () => {
    /** A solid Destructive Red that is not a button: status dots of people, and the mark on an excluded tag filter. */
    const SOLID_MARKS = [
        '.ds-tag-filter .sb-tag-filter-menu-button.is-excluded::after',
        '.ds-tag-filter .tag.actionable.excluded::after',
        '.sb-action-menu-item[data-sb-status=\'dnd\']::after',
        '.sb-conversation-status-dot[data-status=\'dnd\']',
    ];

    test('only marks take the red itself as their background', () => {
        const directory = path.join(publicDirectory, 'css');
        const solid = readdirSync(directory).filter(file => file.endsWith('.css') && !file.endsWith('.min.css'))
            .flatMap(file => styleRulesOf(readFileSync(path.join(directory, file), 'utf8')))
            .filter(rule => (rule.declarations ?? []).some(({ property, value }) => /^background(-color)?$/.test(property) && /^var\(--sb-color-danger\)$/.test(value)))
            .flatMap(rule => rule.selectors);
        expect(solid.sort()).toEqual(SOLID_MARKS);
    });

    test('upstream\'s crimson fill reaches no button that takes the tint', () => {
        const crimson = styleRulesOf(readFileSync(path.join(publicDirectory, 'style.css'), 'utf8'))
            .filter(rule => (rule.declarations ?? []).some(({ property, value }) => property === 'background-color' && /^var\(--(crimson70a|crimson-hover|fullred)\)/.test(value)))
            .flatMap(rule => rule.selectors);
        expect([...new Set(crimson.map(selector => selector.replace(/:hover$/, '')))].sort()).toEqual([
            // SillyBunny's own sheets repaint these four: the legacy popup, the message selection bar and the message editor.
            '#dialogue_del_mes_ok',
            '#dialogue_popup_ok',
            '.mes_edit_cancel.menu_button',
            '.mes_reasoning_edit_cancel',
            '.redWarningBG:not(.menu_button)',
            '.red_button:not(.menu_button)',
        ]);
    });

    test.each(byName)('%s repaints none with its own CSS', (_name, theme) => {
        document.body.innerHTML = `
            <button class="menu_button popup-button-ok is-destructive"></button>
            <button class="menu_button popup-button-custom is-destructive"></button>
            <button class="menu_button sb-dialog__response is-destructive"></button>
            <button class="menu_button red_button"></button>
            <div class="menu_button fa-solid redWarningBG"></div>`;
        const buttons = [...document.body.children];
        const repainting = styleRulesOf(theme.custom_css ?? '')
            .filter(rule => rule.declarations.some(({ property, value }) => /^(color|background(-color)?)$/.test(property) && /!important/.test(value)))
            .flatMap(rule => rule.selectors)
            .filter(selector => buttons.some(button => button.matches(selector.replace(/:(hover|active|focus-visible|focus)\b/g, ''))));
        expect(repainting).toEqual([]);
    });
});

describe('the responses of an alert', () => {
    const FORMS = [
        '.sb-dialog--alert > .sb-dialog__responses > .sb-dialog__response',
        'dialog.popup.sb-dialog--alert > .popup-controls > .menu_button',
        '#dialogue_popup_holder > #dialogue_popup_controls > .menu_button',
    ];
    const shared = parseStylesheet(readFileSync(path.join(publicDirectory, 'css', 'sillybunny-theme.css'), 'utf8'));
    const short = new Set(['@media (max-height: 360px)']);

    test.each(FORMS)('%s has libadwaita\'s measures, and the smaller ones in a short view', selector => {
        const value = (property, conditions) => declaredValue([shared], { selector, property, conditions });
        expect(value('--sb-radius-button')).toBe('var(--sb-radius-card)');
        expect(value('--sb-response-padding-block')).toBe('calc(10px - 3px * var(--sb-density-t))');
        expect(value('--sb-response-padding-inline')).toBe('20px');
        expect(value('min-width')).toBe('calc(60px + 2 * var(--sb-response-padding-inline))');
        expect(value('min-height')).toBe('max(var(--sb-density-floor), calc(24px + 2 * var(--sb-response-padding-block)))');
        expect(value('--sb-response-padding-block', short)).toBe('calc(8px - 3px * var(--sb-density-t))');
        expect(value('--sb-response-padding-inline', short)).toBe('16px');
        expect(value('min-width', short)).toBe('0');
    });
});

describe('the fills of a menu row', () => {
    test('are 10% of the ink under the pointer or the keys, and 19% when pressed', () => {
        const root = rootScopeOf(themes.find(theme => theme.name === 'Libadwaita Dark'));
        expect(colourOf('var(--sb-menu-hover-bg)', root)).toMatchObject({ rgb: [255, 255, 255], alpha: expect.closeTo(0.1, 3) });
        expect(colourOf('var(--sb-menu-active-bg)', root)).toMatchObject({ rgb: [255, 255, 255], alpha: expect.closeTo(0.19, 3) });
    });

    test.each(byName)('%s: the secondary text of a row keeps its contrast on the 10%% fill', (name, theme) => {
        const root = rootScopeOf(theme);
        const fill = paint(colourOf('var(--sb-menu-hover-bg)', root), displayed(colourOf('var(--sb-layer-popover)', root)));
        const minimum = name.startsWith('Libadwaita') ? TEXT_CONTRAST : SECONDARY_ON_FILL_CONTRAST;
        expect(contrastRatio(paint(colourOf('var(--sb-input-placeholder)', root), fill), fill)).toBeGreaterThanOrEqual(minimum);
    });

    test('secondary text on a filled row takes the ink of secondary text, not the dimmer one', () => {
        for (const [file, selector] of [
            ['css/sillybunny-message-actions.css', '.sb-action-menu-detail'],
            ['css/sillybunny-switcher.css', '.sb-switcher__subtitle'],
            ['css/sillybunny-switcher.css', '.sb-switcher__count'],
            ['css/sillybunny-tabs.css', '.sb-search-show-all'],
        ]) {
            const colours = styleRulesOf(readFileSync(path.join(publicDirectory, file), 'utf8')).filter(rule => rule.selectors.includes(selector))
                .flatMap(rule => rule.declarations).filter(({ property }) => property === 'color' || property === 'opacity');
            expect({ selector, colours: colours.map(({ property, value }) => `${property}: ${value}`) }).toEqual({ selector, colours: ['color: var(--sb-input-placeholder)'] });
        }
    });

    // Each menu, picker and drop-down list, by the stylesheet that draws its rows. A press is not styled where an engine or a
    // library closes the list on the press.
    test.each([
        ['css/sillybunny-message-actions.css', ['.sb-action-menu-item:hover', '.sb-action-menu-item:focus-visible'], '.sb-action-menu-item:active'],
        ['css/sillybunny-editor-shell.css', ['.sb-picker__option:hover', '.sb-picker__option.is-active', '.sb-picker__option:focus-visible'], '.sb-picker__option:active'],
        ['css/sillybunny-editor-shell.css', [':is(.sb-wi-property-option, .sb-persona-property-option).is-active'], ':is(.sb-wi-property-option, .sb-persona-property-option):active'],
        ['css/sillybunny-switcher.css', ['.sb-switcher__row.is-active', '.sb-switcher__footer:hover'], '.sb-switcher__row:active'],
        ['css/sillybunny-tabs.css', ['.sb-search-result:hover', '.sb-search-result.is-active', '.sb-search-result:focus-visible'], '.sb-search-result:active'],
        ['css/sillybunny-tabs.css', ['.sb-mode-menu-item:hover', '.sb-mode-menu-item:focus-visible'], '.sb-mode-menu-item:active'],
        ['css/sillybunny-conversation.css', ['.sb-conversation-status-option:hover'], '.sb-conversation-status-option:active'],
        ['css/sillybunny-theme.css', ['.list-group.ctx-menu .list-group-item:hover'], '.list-group.ctx-menu .list-group-item:active'],
        ['css/sillybunny-theme.css', ['.select2-container--default .select2-results__option--highlighted[aria-selected]', '.ui-autocomplete .ui-menu-item:has(> .ui-state-active)'], null],
        ['scripts/extensions/stable-diffusion/style.css', ['#sd_dropdown .list-group-item:hover'], '#sd_dropdown .list-group-item:active'],
        ['scripts/extensions/input-history/style.css', ['.stih--history .stih--item:hover'], '.stih--history .stih--item:active'],
        ['scripts/extensions/sillybunny-chats-archive/style.css', ['.sbca-mention-option:hover', '.sbca-mention-option[aria-selected=\'true\']'], '.sbca-mention-option:active'],
    ])('%s: %j', (file, chosen, pressed) => {
        const rules = styleRulesOf(readFileSync(path.join(publicDirectory, file), 'utf8'));
        const fillOf = selector => rules.filter(rule => rule.selectors.map(text => text.replace(/\s+/g, ' ').replace(/"/g, '\'')).includes(selector))
            .flatMap(rule => rule.declarations).filter(({ property }) => /^background(-color)?$/.test(property ?? '')).at(-1)?.value;
        expect(chosen.map(fillOf)).toEqual(chosen.map(() => 'var(--sb-menu-hover-bg)'));
        expect(pressed && fillOf(pressed)).toBe(pressed && 'var(--sb-menu-active-bg)');
    });
});
