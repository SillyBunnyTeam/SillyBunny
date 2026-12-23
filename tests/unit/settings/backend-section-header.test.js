/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { describe, expect, jest, test } from '@jest/globals';

// A translation that marks its output, so the test sees which strings went through it.
const translated = text => `«${text}»`;
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => translated(String.raw({ raw: strings }, ...values)),
    translate: translated,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu: jest.fn(),
    closeActionMenu: jest.fn(),
    isActionMenuOpen: jest.fn(() => false),
}));
const { createBackendRow, setBackendRowValue } = await import('../../../public/scripts/sillybunny-tabs/backend-row.js');

const NOTE = 'Some backends ignore samplers they do not support';

function build(options) {
    const onActivate = jest.fn();
    const group = createBackendRow({ onActivate, ...options });
    document.body.replaceChildren(group);
    return { group, row: group.querySelector('.ds-row'), onActivate };
}

describe('Backend row', () => {
    test('is a button in an untitled group that shows the translated label, the note and the backend', () => {
        const { group, row } = build({ title: 'Chat Completions', note: NOTE });
        expect(group.matches('.ds-pref-group.sb-backend-section-header')).toBe(true);
        expect(group.getAttribute('role')).toBe('group');
        expect(group.getAttribute('aria-label')).toBe('«Backend»');
        expect(group.children).toHaveLength(1);
        expect(row.tagName).toBe('BUTTON');
        expect(row.type).toBe('button');
        expect(row.matches('.ds-row--activatable.sb-backend-context-row')).toBe(true);
        expect(row.dataset.sbEditorField).toBe('backend');
        expect(row.querySelector('.ds-row-label').textContent).toBe('«Backend»');
        const subtitle = row.querySelector('.ds-row-subtitle');
        expect(subtitle.textContent).toBe(`«${NOTE}»`);
        expect(row.getAttribute('aria-describedby')).toBe(subtitle.id);
        expect(row.querySelector('.ds-row-suffix > .sb-backend-section-value').textContent).toBe('Chat Completions');
    });

    test('ends with the chevron after the value, and takes its name from its label and value', () => {
        const { row } = build({ title: 'Text Completions' });
        expect([...row.children].map(child => child.className)).toEqual(['ds-row-text', 'ds-row-suffix', 'fa-solid fa-chevron-right ds-row__chevron']);
        expect(row.querySelector('.ds-row__chevron').getAttribute('aria-hidden')).toBe('true');
        expect(row.hasAttribute('aria-label')).toBe(false);
        expect(row.hasAttribute('aria-labelledby')).toBe(false);
        expect(row.textContent).toBe('«Backend»Text Completions');
        expect(row.querySelector('.ds-row-subtitle')).toBeNull();
    });

    test('opens what the page asks for when it is pressed', () => {
        const { row, onActivate } = build({ title: 'NovelAI' });
        row.click();
        expect(onActivate).toHaveBeenCalledTimes(1);
    });

    test('takes the attributes that its page finds it by', () => {
        const { row } = build({ attrs: { 'data-sb-prompting-mode': '' } });
        expect(row.hasAttribute('data-sb-prompting-mode')).toBe(true);
    });

    test('shows a new backend in the content that names it, and leaves an unchanged row alone', () => {
        const { row } = build({ attrs: { 'data-sb-prompting-mode': '' } });
        const value = row.querySelector('.sb-backend-section-value');
        expect(value.textContent).toBe('');

        setBackendRowValue(row, 'Kobold/Horde');
        expect(value.textContent).toBe('Kobold/Horde');
        expect(row.textContent).toBe('«Backend»Kobold/Horde');

        const text = value.firstChild;
        setBackendRowValue(row, 'Kobold/Horde');
        expect(value.firstChild).toBe(text);

        setBackendRowValue(row, 'NovelAI');
        expect(row.textContent).toBe('«Backend»NovelAI');
        expect(row.hasAttribute('aria-label')).toBe(false);
    });
});
