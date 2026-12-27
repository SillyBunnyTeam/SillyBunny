/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom tests use synchronous DOM assertions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateHeightFrom: jest.fn(),
    animateIn: jest.fn(),
    animateOut: jest.fn((_element, _frames, hide) => hide()),
    play: jest.fn(),
    stopMotion: jest.fn(),
    MOTION_FAST: 200,
    MOTION_SLOW: 250,
    MOTION_POPOVER_CLOSE: 150,
    MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
    SPRING_SHEET: {},
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    MOBILE_QUERY: '(max-width: 768px)',
    positionPopover: jest.fn(() => '0px 0'),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(),
    createSheetController: jest.fn(),
}));

const { splitUserSettingsContent, SB_USER_SETTINGS_CONTAINER_IDS } = await import('../../../public/scripts/sillybunny-settings-content.js');
const { normalizeSettingsPresentation } = await import('../../../public/scripts/sillybunny-settings-presentation.js');
const { closePicker } = await import('../../../public/scripts/sillybunny-editor/picker.js');

const jquerySource = readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8');
const indexHtml = readFileSync(new URL('../../../public/index.html', import.meta.url), 'utf8');

/** The Customize pages as the markup writes them, after the section order and the presentation pass. */
function presentCustomizePages() {
    const page = new DOMParser().parseFromString(indexHtml, 'text/html');
    const block = document.adoptNode(page.getElementById('user-settings-block'));
    const content = document.createElement('div');
    content.append(...block.childNodes);
    const split = splitUserSettingsContent(content);
    const pages = {};
    for (const tab of Object.keys(SB_USER_SETTINGS_CONTAINER_IDS)) {
        document.body.append(split[tab]);
        normalizeSettingsPresentation(split[tab], { name: tab });
        pages[tab] = split[tab];
    }
    return pages;
}

/**
 * Controls that a page keeps outside a group of its `rows` lists on purpose: another presenter owns the block that holds
 * them (the background sliders and the theme toggles of the Appearance page).
 * A control that you add to a page and that is not in a `rows` list stays where upstream put it, so it fails here until
 * you list it in `rows` (`public/scripts/sillybunny-settings-content.js`) or, for a block that another presenter owns, here.
 */
const OWNED_BY_ANOTHER_PRESENTER = {
    appearance: [
        '#background_blur', '#background_blur_counter', '#background_opacity', '#background_opacity_counter',
        '#enableZenSliders', '#enableLabMode', '#bogus_folders', '#customCSSEnabled',
    ],
    interface: [],
    messages: [],
    backgrounds: [],
    bars: [],
    replies: [],
    'chat-style': [],
    'characters-prompts': [],
};

/** Rows of a group that have a title and no subtitle on purpose. */
const ROWS_WITHOUT_SUBTITLE = ['#debug_menu'];

describe('every control of a Customize page is in a group that the page lists', () => {
    let previousCSS;
    beforeAll(() => {
        previousCSS = globalThis.CSS;
        globalThis.CSS = { ...previousCSS, escape: value => String(value) };
    });
    afterAll(() => {
        globalThis.CSS = previousCSS;
    });
    beforeEach(() => {
        document.body.replaceChildren();
        new Function(jquerySource).call(window);
        Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: jest.fn(() => ({ matches: false })) });
    });
    afterEach(() => {
        closePicker({ animate: false });
        delete globalThis.jQuery;
        delete globalThis.$;
        document.body.replaceChildren();
    });

    const controlsOf = container => [...container.querySelectorAll('input, select, textarea')].filter(control => control.id && control.type !== 'hidden');

    test.each(Object.keys(SB_USER_SETTINGS_CONTAINER_IDS))('%s: a control outside a group is named in the list of controls that another presenter owns', tab => {
        const container = presentCustomizePages()[tab];
        const outside = controlsOf(container).filter(control => !control.closest('.sb-settings-category-body')).map(control => `#${control.id}`);
        const unlisted = outside.filter(selector => !OWNED_BY_ANOTHER_PRESENTER[tab].includes(selector));
        expect(unlisted.map(selector => `${selector} has no \`rows\` entry in sillybunny-settings-content.js`)).toEqual([]);
        // The list names only controls that are still outside a group, so it cannot outlive a regrouping.
        expect(OWNED_BY_ANOTHER_PRESENTER[tab].filter(selector => !outside.includes(selector))).toEqual([]);
    });

    test('every row of a group has a subtitle, but the listed ones', () => {
        const pages = presentCustomizePages();
        const without = Object.values(pages).flatMap(container => [...container.querySelectorAll('.sb-settings-category-body .ds-row')]
            .filter(row => !row.querySelector('.ds-row-subtitle'))
            .map(row => `#${row.querySelector('[id]')?.id ?? row.id}`));
        expect(without.filter(selector => !ROWS_WITHOUT_SUBTITLE.includes(selector))).toEqual([]);
        expect(ROWS_WITHOUT_SUBTITLE.filter(selector => !without.includes(selector))).toEqual([]);
    });
});
