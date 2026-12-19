/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (values[index] ?? ''), ''),
    translate: value => value,
}));

const { closeActionMenu, openActionMenu } = await import('../../../public/scripts/sillybunny-action-menu.js');

const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥'];
const GAP = 4;
const MIN_CELL = 40;

/** The width of a row of `cells` cells at the least width of a cell, with the gaps between them. */
const widthOf = cells => cells * MIN_CELL + (cells - 1) * GAP;

/** Opens a menu whose reaction row has the given width and display, which jsdom cannot lay out by itself. */
function openWithRow(width, { toggles = EMOJI.length, display = 'grid' } = {}) {
    const realComputedStyle = window.getComputedStyle.bind(window);
    jest.spyOn(window, 'getComputedStyle').mockImplementation((element, ...rest) => (
        element.classList?.contains('sb-action-menu-reactions')
            ? { display, paddingInlineStart: '0px', paddingInlineEnd: '0px' }
            : realComputedStyle(element, ...rest)
    ));
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);

    const trigger = document.createElement('button');
    document.body.append(trigger);
    openActionMenu({
        trigger,
        sections: [{
            reactions: [
                ...EMOJI.slice(0, toggles).map(text => ({ text, label: text, pressed: false, onSelect: jest.fn() })),
                { icon: 'fa-solid fa-face-smile-plus', label: 'More Reactions', onSelect: jest.fn() },
            ],
        }],
    });
    const group = document.querySelector('.sb-action-menu-reactions');
    return {
        toggles: [...group.querySelectorAll('[role="menuitemcheckbox"]')].map(button => button.textContent),
        command: group.querySelector('[role="menuitem"]'),
    };
}

describe('a reaction row in a grid', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() }));
        globalThis.requestAnimationFrame ??= callback => setTimeout(callback, 0);
    });

    afterEach(() => {
        closeActionMenu({ animate: false, restoreFocus: false });
        jest.restoreAllMocks();
    });

    test('drops the last emoji when the row is a little too narrow for its cell', () => {
        expect(openWithRow(widthOf(EMOJI.length + 1) - 5).toggles).toEqual(EMOJI.slice(0, EMOJI.length - 1));
    });

    test('keeps every emoji when all of them fit at the least width of a cell', () => {
        expect(openWithRow(widthOf(EMOJI.length + 1)).toggles).toEqual(EMOJI);
    });

    test.each([3, 4, 5])('keeps only the %s emoji that fit in a narrow row, from the start of the row, and keeps the command', (fit) => {
        const { toggles, command } = openWithRow(widthOf(fit + 1));

        expect(toggles).toEqual(EMOJI.slice(0, fit));
        expect(command?.getAttribute('aria-label')).toBe('More Reactions');
    });

    test('is left alone when the row is not a grid, because a row that wraps or scrolls needs no fitting', () => {
        expect(openWithRow(widthOf(2), { display: 'flex' }).toggles).toEqual(EMOJI);
    });

    test('keeps the command when not even one emoji fits', () => {
        const { toggles, command } = openWithRow(widthOf(1));

        expect(toggles).toEqual([]);
        expect(command).not.toBeNull();
    });
});
