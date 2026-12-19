/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom tests use synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    MOBILE_QUERY: '(max-width: 768px)',
    positionPopover: jest.fn(() => '0px 0'),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(),
    createSheetController: jest.fn(),
}));

const { composeSettingsPanel, normalizeBackendSettingsRows, normalizeSettingsPresentation } = await import('../../../public/scripts/sillybunny-settings-presentation.js');
const { closePicker } = await import('../../../public/scripts/sillybunny-editor/picker.js');

beforeEach(() => {
    document.body.replaceChildren();
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: jest.fn(() => ({ matches: false })) });
});

afterEach(() => {
    closePicker({ animate: false });
    document.body.replaceChildren();
});

function mount(html) {
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    return container;
}

const subtitleOf = (container, selector) => container.querySelector(selector).closest('.ds-row').querySelector('.ds-row-subtitle');

describe('a row with no written caption', () => {
    const markup = `
        <label class="checkbox_label" for="plain"><input id="plain" type="checkbox"><span>Plain switch</span></label>
        <label class="checkbox_label" for="tipped" title="Does the tipped thing"><input id="tipped" type="checkbox"><span>Tipped switch</span></label>
        <div class="flex-container"><label for="mode">Mode</label><select id="mode"><option>a</option></select></div>
        <div class="flex-container" title="Picks the size"><label for="size">Size</label><input id="size" type="number"></div>`;

    test('shows no caption and no copy placeholder', () => {
        const container = mount(markup);
        normalizeBackendSettingsRows(container);

        expect(subtitleOf(container, '#plain')).toBeNull();
        expect(subtitleOf(container, '#mode')).toBeNull();
        expect(container.querySelector('[data-sb-copy-placeholder]')).toBeNull();
        expect(container.textContent).not.toContain('lorum ipsum');
    });

    test('keeps the caption that a tooltip writes', () => {
        const container = mount(markup);
        normalizeBackendSettingsRows(container);

        expect(subtitleOf(container, '#tipped').textContent).toBe('Does the tipped thing');
        expect(subtitleOf(container, '#size').textContent).toBe('Picks the size');
    });

    test('shows the caption that the row already has', () => {
        const container = mount('<div class="flex-container"><label class="checkbox_label" for="own"><input id="own" type="checkbox"><span>Own</span><small class="toggle-description">Written by hand</small></label></div>');
        normalizeBackendSettingsRows(container);

        expect(container.querySelector('.ds-row-subtitle').textContent).toBe('Written by hand');
    });
});

describe('a section heading with no written description', () => {
    const section = (tooltip = '') => `<div class="sb-settings-flat-section"><h4${tooltip ? ` title="${tooltip}"` : ''}><span>Group</span></h4><label class="checkbox_label" for="row"><input id="row" type="checkbox"><span>Row</span></label></div>`;

    test.each([
        ['Backend', 'prompting'],
        ['Customize', 'interface'],
    ])('on a %s tab has no description line and no copy placeholder', (_kind, tabName) => {
        const container = mount(section());
        normalizeSettingsPresentation(container, { name: tabName });

        expect(container.querySelector('.sb-settings-category-header .sb-settings-category-title').textContent).toBe('Group');
        expect(container.querySelector('.sb-settings-category-heading > small, .sb-settings-category-header small')).toBeNull();
        expect(container.querySelector('[data-sb-copy-placeholder]')).toBeNull();
        expect(container.textContent).not.toContain('lorum ipsum');
    });

    test('on a Customize tab takes the description from the tooltip of the heading', () => {
        const container = mount(section('What the group holds'));
        normalizeSettingsPresentation(container, { name: 'interface' });

        expect(container.querySelector('.sb-settings-category-heading > small').textContent).toBe('What the group holds');
    });

    test('reports only the boxed rows', () => {
        const container = mount(section());
        expect(normalizeSettingsPresentation(container, { name: 'interface' })).toEqual({ pills: 1 });
    });

    test('composeSettingsPanel flattens drawers, memoizes unchanged panels, and re-runs on new drawers or force', () => {
        const panel = mount(`
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header"><b>Alpha</b></div>
                <div class="inline-drawer-content">
                    <label class="checkbox_label"><input type="checkbox"><span>Toggle</span></label>
                </div>
            </div>
        `);

        expect(composeSettingsPanel(panel, 'interface')).toBe(true);
        expect(panel.querySelector('.inline-drawer')).toBeNull();
        expect(panel.querySelector('.ds-row-switch')).not.toBeNull();

        expect(composeSettingsPanel(panel, 'interface')).toBe(false);
        expect(composeSettingsPanel(panel, 'interface', { force: true })).toBe(true);

        const lateDrawer = document.createElement('div');
        lateDrawer.className = 'inline-drawer';
        lateDrawer.innerHTML = '<div class="inline-drawer-toggle inline-drawer-header"><b>Late</b></div><div class="inline-drawer-content"><label class="checkbox_label"><input type="checkbox"><span>Late Toggle</span></label></div>';
        panel.append(lateDrawer);

        expect(composeSettingsPanel(panel, 'interface', { applyOrder: false })).toBe(true);
        expect(panel.querySelector('.inline-drawer')).toBeNull();
        expect(composeSettingsPanel(panel, 'interface', { applyOrder: false })).toBe(false);
        expect(composeSettingsPanel(panel, 'interface')).toBe(true);
        expect(composeSettingsPanel(panel, 'interface')).toBe(false);
    });
});
