/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { describe, expect, test } from '@jest/globals';
import { TITLE_SELECTOR, TOOLTIP_SELECTOR, getActionLabel, getI18nFallbackLabel, getTitleAttributeText, getTooltipText } from '../../../public/scripts/sillybunny-editor/tooltip-text.js';

function element(html) {
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    return template.content.firstElementChild;
}

describe('tooltip-text', () => {
    test('getTooltipText prefers title, then data-sttt--title, then data-tooltip', () => {
        expect(getTooltipText(null)).toBe('');
        expect(getTooltipText(element('<button title="  Native  " data-sttt--title="Relocated" data-tooltip="Custom"></button>'))).toBe('Native');
        expect(getTooltipText(element('<button data-sttt--title="  Relocated  " data-tooltip="Custom"></button>'))).toBe('Relocated');
        expect(getTooltipText(element('<button data-tooltip="  Custom  "></button>'))).toBe('Custom');
        expect(getTooltipText(element('<button></button>'))).toBe('');
    });

    test('getI18nFallbackLabel prefers [title] keys and strips [attr] prefixes', () => {
        expect(getI18nFallbackLabel(null)).toBe('');
        expect(getI18nFallbackLabel(element('<button data-i18n="[title]Switch branch"></button>'))).toBe('Switch branch');
        expect(getI18nFallbackLabel(element('<button data-i18n="[aria-label]Delete;[title]Delete extension"></button>'))).toBe('Delete extension');
        expect(getI18nFallbackLabel(element('<button data-i18n="[aria-label]Move"></button>'))).toBe('Move');
        expect(getI18nFallbackLabel(element('<button data-i18n="Reinstall"></button>'))).toBe('Reinstall');
        expect(getI18nFallbackLabel(element('<button data-i18n="[title]"></button>'))).toBe('');
        expect(getI18nFallbackLabel(element('<button data-i18n="[aria-label]Remove; [title]Remove reaction"></button>'))).toBe('Remove reaction');
    });

    test('getActionLabel takes the first non-empty tooltip line before aria-label, cleaned data-i18n and fallback', () => {
        expect(getActionLabel(null, 'Fallback')).toBe('Fallback');
        expect(getActionLabel(element('<button data-sttt--title="\nRemove Quick Reply\n---\nShift+Click"></button>'))).toBe('Remove Quick Reply');
        expect(getActionLabel(element('<button aria-label="  Sync  " data-i18n="[title]Ignored"></button>'))).toBe('Sync');
        expect(getActionLabel(element('<button data-i18n="[title]Switch branch"></button>'))).toBe('Switch branch');
        expect(getActionLabel(element('<button></button>'), 'Extension Action')).toBe('Extension Action');
    });

    test('getTitleAttributeText and TITLE_SELECTOR read title and its relocated copy, never data-tooltip', () => {
        expect(getTitleAttributeText(element('<button title=" Native " data-tooltip="Custom"></button>'))).toBe('Native');
        expect(getTitleAttributeText(element('<button data-sttt--title=" Relocated "></button>'))).toBe('Relocated');
        expect(getTitleAttributeText(element('<button data-tooltip="Custom"></button>'))).toBe('');
        const container = element('<div><i title="A"></i><i data-sttt--title="B"></i><i data-tooltip="C"></i></div>');
        expect(container.querySelectorAll(TITLE_SELECTOR)).toHaveLength(2);
    });

    test('TOOLTIP_SELECTOR matches native and relocated tooltip attributes', () => {
        const container = element('<div><i title="A"></i><i data-sttt--title="B"></i><i data-tooltip="C"></i><i></i></div>');
        expect(container.querySelectorAll(TOOLTIP_SELECTOR)).toHaveLength(3);
    });
});
