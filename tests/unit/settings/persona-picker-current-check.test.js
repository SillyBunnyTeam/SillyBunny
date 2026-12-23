/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
    translate: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({
    getPersonaActiveAppendixIds: () => [],
    getPersonaAppendixList: () => [],
    setPersonaAppendicesActive: jest.fn(),
    usePersona: jest.fn(),
}));
const { createPersonaPickerController } = await import('../../../public/scripts/sillybunny-tabs/persona-picker.js');

/** The shell's element builder, as `sillybunny-tabs.js` passes it to the picker. */
function createElement(tagName, { id = '', className = '', text = '', html = '', attrs = {} } = {}) {
    const element = document.createElement(tagName);
    if (id) element.id = id;
    if (className) element.className = className;
    if (text) element.textContent = text;
    if (html) element.innerHTML = html;
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    return element;
}

function openPicker(currentAvatarId) {
    document.body.innerHTML = '<button id="sb-persona-bubble" type="button">Persona</button>';
    const context = { powerUserSettings: { personas: {}, persona_descriptions: { 'b.png': { title: 'A second line' } } }, chatMetadata: {} };
    const personas = { 'a.png': 'Alice', 'b.png': 'Bob' };
    const picker = createPersonaPickerController({ createElement, getSelection: () => ({ context, personas, currentAvatarId }), updateBubble: jest.fn() });
    picker.toggle();
    const options = [...document.querySelectorAll('#sb-persona-picker .sb-persona-option')];
    return Object.fromEntries(options.map(option => [option.querySelector('.sb-persona-option-name').textContent, option]));
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('persona picker', () => {
    test('marks the current persona with the check of the shared picker, after both of its lines', () => {
        const { Alice, Bob } = openPicker('b.png');
        expect(Alice.querySelector('.sb-persona-option-check')).toBeNull();
        const check = Bob.querySelector('.sb-persona-option-check');
        expect(check.className).toBe('fa-solid fa-check sb-persona-option-check');
        expect(Bob.lastElementChild).toBe(check);
        expect(Bob.querySelector('.sb-persona-option-description').textContent).toBe('A second line');
    });

    test('leaves the selected state to the option, so the check is not read out', () => {
        const { Alice, Bob } = openPicker('b.png');
        expect(Bob.getAttribute('role')).toBe('option');
        expect(Bob.getAttribute('aria-selected')).toBe('true');
        expect(Alice.getAttribute('aria-selected')).toBe('false');
        expect(Bob.querySelector('.sb-persona-option-check').getAttribute('aria-hidden')).toBe('true');
    });

    test('moves the check with the current persona', () => {
        const { Alice, Bob } = openPicker('a.png');
        expect(Alice.querySelector('.sb-persona-option-check')).not.toBeNull();
        expect(Bob.querySelector('.sb-persona-option-check')).toBeNull();
    });
});
