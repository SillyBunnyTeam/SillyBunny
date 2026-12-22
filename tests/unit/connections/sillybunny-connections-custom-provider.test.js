/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateHeightFrom: jest.fn(), animateIn: jest.fn(), animateOut: jest.fn(), play: jest.fn(), stopMotion: jest.fn(), MOTION_SLOW: 250,
    MOTION_FAST: 200, MOTION_POPOVER_CLOSE: 150, MOTION_EASE_OUT_CUBIC: 'ease', SPRING_SHEET: {},
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ positionPopover: jest.fn(() => '0px 0') }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({ blockUpstreamDrawerClose: jest.fn(), createSheetController: jest.fn() }));

const { applyConnectionsFormPass } = await import('../../../public/scripts/sillybunny-connections-form.js');
const { applyConnectionsGroups } = await import('../../../public/scripts/sillybunny-connections-groups.js');

const t = (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), '');

globalThis.CSS ??= { escape: value => String(value).replace(/([^\w-])/g, '\\$1') };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

const markup = new DOMParser().parseFromString(readFileSync(new URL('../../../public/index.html', import.meta.url), 'utf8'), 'text/html');
const gateValues = node => {
    const values = [];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.hasAttribute('data-source')) values.unshift(parent.getAttribute('data-source'));
    }
    return values;
};

let block;
let context;

// Both passes over upstream's Chat Completion block, as the panel runs them.
beforeAll(() => {
    block = document.importNode(markup.querySelector('#openai_api'), true);
    document.body.append(block);
    block.style.removeProperty('display');
    const body = document.createElement('div');
    body.className = 'sb-connections-provider-body';
    body.append(...block.children);
    block.append(body);
    context = {
        moveNode: (node, parent) => parent.append(node),
        snapshotAttributes: () => {},
        addLegacyClass: (node, className) => node.classList.add(className),
        controllers: [],
        generated: [],
        t,
    };
    applyConnectionsFormPass(block, context);
    applyConnectionsGroups(block, context);
});

afterAll(() => {
    for (const controller of context.controllers) controller.destroy?.();
    document.body.replaceChildren();
});

describe('the Custom provider setup in Connections', () => {
    test('the key is one entry row: the heading words are its title and the key button is its suffix', () => {
        const row = block.querySelector('[data-sb-editor-field="api_key_custom"]');
        const manager = block.querySelector('.manage-api-keys[data-key="api_key_custom"]');
        expect(row.querySelector('.ds-row-suffix').contains(manager)).toBe(true);
        const title = row.querySelector('.ds-row-label');
        expect(title.contains(document.getElementById('custom_key_title'))).toBe(true);
        expect(title.contains(document.getElementById('custom_key_optional'))).toBe(true);
        expect(block.querySelector('#custom_key_block > h4').classList).toContain('sb-connections-field-title');
    });

    test('the setup actions are button rows, and only Forget is destructive', () => {
        const rows = ['custom_provider_reset', 'custom_provider_detach', 'custom_provider_forget'].map(id => document.getElementById(id));
        expect(rows.every(row => row.classList.contains('ds-button-row') && !row.classList.contains('menu_button'))).toBe(true);
        expect(rows.map(row => row.classList.contains('is-destructive'))).toEqual([false, false, true]);
        expect(rows.map(row => row.querySelector(':scope > .ds-row-label')?.dataset.i18n)).toEqual(['Reset provider defaults', 'Use these settings manually', 'Forget saved setup']);
        expect(document.getElementById('custom_provider_modified').classList).toContain('ds-row-subtitle');
    });

    test('the provider card is a preferences group before the Connection group, inside its old source gates', () => {
        const card = document.getElementById('custom_provider_card');
        const header = card.querySelector(':scope > .ds-pref-group-header');
        const group = card.querySelector(':scope > .ds-pref-group');
        expect(header.querySelector('#custom_provider_name').classList).toContain('ds-pref-group-heading');
        expect(header.querySelector('#custom_provider_info').classList).toContain('ds-pref-group-subtitle');
        expect(group.getAttribute('role')).toBe('group');
        expect(group.getAttribute('aria-labelledby')).toBe('custom_provider_name');
        const origin = group.querySelector('.custom_provider_origin');
        expect(origin.classList).toContain('ds-row-property');
        expect(origin.querySelector('#custom_provider_owner').classList).toContain('ds-row-property__value');
        for (const id of ['custom_provider_documentation', 'custom_provider_support']) {
            const link = document.getElementById(id);
            expect(link.parentElement).toBe(group);
            expect(link.classList).toContain('ds-row--activatable');
            expect(link.classList).not.toContain('menu_button');
            expect(link.hasAttribute('role')).toBe(false);
            expect(link.querySelector('.fa-arrow-up-right-from-square')).not.toBeNull();
        }
        expect(group.contains(document.getElementById('custom_provider_extension_settings'))).toBe(true);

        expect(card.closest('[data-sb-connections-group]')).toBeNull();
        const connection = block.querySelector('[data-sb-connections-group="connection"]');
        expect(card.compareDocumentPosition(connection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(gateValues(card)).toEqual(gateValues(markup.getElementById('custom_provider_card')));
    });

    test('Additional Parameters and its summary end the Advanced group', () => {
        const parameters = document.getElementById('customize_additional_parameters');
        const advanced = block.querySelector('[data-sb-connections-group="advanced"]');
        expect(parameters.closest('[data-sb-connections-group]')).toBe(advanced);
        const units = [...advanced.querySelectorAll('.sb-connections-unit')];
        expect(units.at(-1).contains(parameters)).toBe(true);
        expect(units.at(-1).contains(document.getElementById('additional_parameters_summary'))).toBe(true);
    });
});
