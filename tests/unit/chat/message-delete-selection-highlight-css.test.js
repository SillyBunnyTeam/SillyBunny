import { describe, expect, test } from '@jest/globals';
import { parse } from '@adobe/css-tools';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, displayed, paint } from '../../support/helpers/css-colour.js';
import { STYLE_SURFACES, messageSurfaces } from '../../support/helpers/theme-message-contrast.js';
import { rootScopeOf, toneOf } from '../../support/helpers/toast-theme-colours.js';

const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const NON_TEXT_CONTRAST = 3;

const themeSheet = parse(readFileSync(new URL('../../../public/css/sillybunny-theme.css', import.meta.url), 'utf8'));
const chatSheet = parse(readFileSync(new URL('../../../public/css/sillybunny-chat-styles.css', import.meta.url), 'utf8'));
const conversationSheet = parse(readFileSync(new URL('../../../public/css/sillybunny-conversation.css', import.meta.url), 'utf8'));
const paperSheet = parse(readFileSync(new URL('../../../public/css/sillybunny-paper-theme.css', import.meta.url), 'utf8'));

function lastDeclaredValue(sheet, selector, property, media = null) {
    const values = [];
    const visit = (rules, currentMedia) => {
        for (const item of rules) {
            if (item.type === 'rule' && currentMedia === media && item.selectors.includes(selector)) {
                for (const declaration of item.declarations) {
                    if (declaration.property === property) {
                        values.push(declaration.value);
                    }
                }
            }
            if (item.rules) {
                visit(item.rules, item.media ?? currentMedia);
            }
        }
    };
    visit(sheet.stylesheet.rules, null);
    return values.at(-1);
}

function deleteRingPairs(theme) {
    const root = rootScopeOf(theme);
    const ring = colourOf('var(--sb-color-danger)', root);
    const accent = colourOf('var(--sb-accent)', root);
    const tint = colourOf('var(--sb-delete-selected-bg)', root);
    const ratio = (fg, bg) => contrastRatio(paint(fg, bg), bg);
    const pairs = [];
    for (const style of Object.keys(STYLE_SURFACES)) {
        messageSurfaces(theme, style, null).forEach((surface, index) => {
            const base = surface.map(Math.round);
            const tinted = paint(tint, base).map(Math.round);
            const role = index === 0 ? 'character' : 'user';
            pairs.push([`delete ring on ${style} (${role})`, ratio(ring, base)]);
            pairs.push([`focus band on tinted ${style} (${role})`, ratio(accent, tinted)]);
        });
    }
    const view = displayed(colourOf('var(--sb-layer-view)', root));
    const tintedView = paint(tint, view).map(Math.round);
    pairs.push(['delete ring on conversation view', ratio(ring, view)]);
    pairs.push(['focus band on tinted conversation view', ratio(accent, tintedView)]);
    return pairs;
}

describe('message delete-selection highlight contrast and CSS contracts', () => {
    test('covers every bundled theme in both dark and light tones', () => {
        expect(themes.length).toBeGreaterThan(0);
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
        expect(new Set(themes.map(toneOf))).toEqual(new Set(['dark', 'light']));
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s keeps the destructive delete-selection ring at 3:1 across all 8 chat styles and Conversation view', (_name, theme) => {
        const below = deleteRingPairs(theme).filter(([, value]) => value < NON_TEXT_CONTRAST);
        expect(below).toEqual([]);
    });

    test('declares the shared delete-selection tokens in :root of sillybunny-theme.css', () => {
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-bg')).toBe('color-mix(in srgb, var(--sb-color-danger) 18%, transparent)');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-hover-bg')).toBe('color-mix(in srgb, var(--sb-color-danger) 24%, transparent)');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-ring')).toBe('inset 0 0 0 2px var(--sb-color-danger)');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-focus-ring')).toBe('inset 0 0 0 2px var(--sb-color-danger), inset 0 0 0 3px var(--sb-layer-view), inset 0 0 0 5px var(--sb-accent)');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-bot-bg')).toBe('color-mix(in srgb, var(--sb-color-danger) 18%, var(--SmartThemeBotMesBlurTintColor))');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-user-bg')).toBe('color-mix(in srgb, var(--sb-color-danger) 18%, var(--SmartThemeUserMesBlurTintColor))');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-bot-hover-bg')).toBe('color-mix(in srgb, var(--sb-color-danger) 24%, var(--SmartThemeBotMesBlurTintColor))');
        expect(lastDeclaredValue(themeSheet, ':root', '--sb-delete-selected-user-hover-bg')).toBe('color-mix(in srgb, var(--sb-color-danger) 24%, var(--SmartThemeUserMesBlurTintColor))');
    });

    test('wires Roleplay and Conversation delete-selection rings, inset double focus rings, forced-colors CanvasText outlines, and reduced motion', () => {
        const rpRing = '#sheld[data-selection-mode=\'true\'] #chat > .mes.is-selection-selected::after';
        const rpFocusAfter = '#sheld[data-selection-mode=\'true\'] #chat > .mes.is-selection-selected:focus-visible::after';
        const rpSelected = '#sheld[data-selection-mode=\'true\'] #chat > .mes.is-selection-selected';
        const rpFocus = '#sheld[data-selection-mode=\'true\'] #chat > .mes.is-selection-selected:focus-visible';

        expect(lastDeclaredValue(chatSheet, rpRing, 'box-shadow')).toBe('var(--sb-delete-selected-ring)');
        expect(lastDeclaredValue(chatSheet, rpFocusAfter, 'box-shadow')).toBe('var(--sb-delete-selected-focus-ring)');
        expect(lastDeclaredValue(chatSheet, rpSelected, 'outline', '(forced-colors: active)')).toBe('2px solid CanvasText');
        expect(lastDeclaredValue(chatSheet, rpSelected, 'outline-offset', '(forced-colors: active)')).toBe('-2px');
        expect(lastDeclaredValue(chatSheet, rpFocus, 'outline', '(forced-colors: active)')).toBeUndefined();
        expect(lastDeclaredValue(chatSheet, 'body.reduced-motion #sheld[data-selection-mode=\'true\'] #chat > .mes', 'transition')).toBe('none');
        expect(lastDeclaredValue(chatSheet, 'body.ripplestyle #sheld:not([data-selection-mode=\'true\']) #chat .mes', 'padding')).toBe('0 !important');
        expect(lastDeclaredValue(chatSheet, 'body.documentstyle #sheld[data-selection-mode=\'true\'] #chat > .mes:not(.smallSysMes, .is-selection-selected):hover', 'background-color', '(hover: hover)')).toBe('color-mix(in srgb, var(--SmartThemeBodyColor) 5%, var(--SmartThemeBotMesBlurTintColor))');
        expect(lastDeclaredValue(chatSheet, 'body.documentstyle #sheld[data-selection-mode=\'true\'] #chat > .mes[is_user=\'true\']:not(.smallSysMes, .is-selection-selected):hover', 'background-color', '(hover: hover)')).toBe('color-mix(in srgb, var(--SmartThemeBodyColor) 5%, var(--SmartThemeUserMesBlurTintColor))');
        expect(lastDeclaredValue(chatSheet, 'body.documentstyle #sheld[data-selection-mode=\'true\'] #chat > .mes:not(.smallSysMes, .is-selection-selected):hover .mes_block', 'background', '(hover: hover)')).toBe('transparent');
        expect(lastDeclaredValue(chatSheet, 'body:is(.echostyle, .whisperstyle, .hushstyle, .ripplestyle, .tidestyle) #chat .mes.smallSysMes:not(.is-selection-selected, :focus-visible)::after', 'display')).toBe('none !important');

        const convRing = '#sheld[data-sb-conversation-mode=\'on\'][data-selection-mode=\'true\'] .sb-conversation-message.is-selection-selected::after';
        const convFocusAfter = '#sheld[data-sb-conversation-mode=\'on\'][data-selection-mode=\'true\'] .sb-conversation-message.is-selection-selected:focus-visible::after';
        const convSelected = '#sheld[data-sb-conversation-mode=\'on\'][data-selection-mode=\'true\'] .sb-conversation-message.is-selection-selected';
        const convFocus = '#sheld[data-sb-conversation-mode=\'on\'][data-selection-mode=\'true\'] .sb-conversation-message.is-selection-selected:focus-visible';
        const convReduced = 'body.reduced-motion #sheld[data-sb-conversation-mode=\'on\'][data-selection-mode=\'true\'] .sb-conversation-message';

        expect(lastDeclaredValue(conversationSheet, convSelected, 'background')).toBe('var(--sb-delete-selected-bg)');
        expect(lastDeclaredValue(conversationSheet, convRing, 'box-shadow')).toBe('var(--sb-delete-selected-ring)');
        expect(lastDeclaredValue(conversationSheet, convFocus, 'box-shadow')).toBe('none');
        expect(lastDeclaredValue(conversationSheet, convFocusAfter, 'box-shadow')).toBe('var(--sb-delete-selected-focus-ring)');
        expect(lastDeclaredValue(conversationSheet, convSelected, 'outline', '(forced-colors: active)')).toBe('2px solid CanvasText');
        expect(lastDeclaredValue(conversationSheet, convSelected, 'outline-offset', '(forced-colors: active)')).toBe('-2px');
        expect(lastDeclaredValue(conversationSheet, convFocus, 'outline', '(forced-colors: active)')).toBeUndefined();
        expect(lastDeclaredValue(conversationSheet, convReduced, 'transition')).toBe('none');
    });

    test('scopes mobile Bubbles padding and background overrides outside selection mode so the 44px gutter and delete tint survive', () => {
        expect(lastDeclaredValue(paperSheet, 'body.bubblechat .mes', 'padding')).toBeUndefined();
        expect(lastDeclaredValue(paperSheet, 'body.bubblechat .mes:not(:where(#sheld[data-selection-mode=\'true\'] .mes))', 'padding')).toBe('6px 8px !important');
        expect(lastDeclaredValue(paperSheet, 'body.bubblechat .mes[is_user=\'true\']:not(:where(#sheld[data-selection-mode=\'true\'] .mes))', 'background-color')).toBe('var(--SmartThemeUserMesBlurTintColor) !important');
        expect(lastDeclaredValue(paperSheet, 'body.bubblechat .mes[is_user=\'false\']:not(:where(#sheld[data-selection-mode=\'true\'] .mes))', 'background-color')).toBe('var(--SmartThemeBotMesBlurTintColor) !important');
    });
});
