/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
// Space activates a keyboard interactable the way Enter does, on key release as a native button does, and leaves
// alone everything that a browser already handles with Space: a native control, a text field and a handler of the app.
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

globalThis.CSS = { supports: () => false };
const { initKeyboard } = await import('../../../public/scripts/keyboard.js');

beforeAll(() => {
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    initKeyboard();
});

afterAll(() => {
    jest.restoreAllMocks();
});

beforeEach(() => {
    document.body.innerHTML = '';
});

/**
 * Presses and releases Space on `#target`, as a browser sends it.
 * @returns {{ clicks: number, keydown: KeyboardEvent, keyup: KeyboardEvent }}
 */
function pressSpace(html, { selector = '#target', release = true, ...init } = {}) {
    document.body.innerHTML = html;
    const target = document.querySelector(selector);
    const click = jest.spyOn(target, 'click').mockImplementation(() => {});
    const keydown = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, ...init });
    const keyup = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(keydown);
    const clicksAfterDown = click.mock.calls.length;
    if (release) target.dispatchEvent(keyup);
    return { clicks: click.mock.calls.length, clicksAfterDown, keydown, keyup };
}

describe('Space on a keyboard interactable', () => {
    test.each([
        ['a div', '<div id="target" class="interactable" tabindex="0">Run</div>'],
        ['a menu button div', '<div id="target" class="menu_button" tabindex="0">Run</div>'],
        ['an anchor without href', '<a id="target" class="interactable" tabindex="0">Run</a>'],
    ])('clicks %s once, on release, and keeps the page from scrolling', (_name, html) => {
        const { clicks, clicksAfterDown, keydown } = pressSpace(html);
        expect({ clicks, clicksAfterDown, scrollPrevented: keydown.defaultPrevented }).toEqual({ clicks: 1, clicksAfterDown: 0, scrollPrevented: true });
    });

    test('clicks the interactable that holds the focused element', () => {
        const { clicks } = pressSpace('<div class="interactable" tabindex="0"><span id="target" tabindex="0">Run</span></div>', { selector: 'div.interactable' });
        expect(clicks).toBe(1);
    });

    test('clicks once for a held key, which repeats keydown', () => {
        document.body.innerHTML = '<div id="target" class="interactable" tabindex="0">Run</div>';
        const target = document.querySelector('#target');
        const click = jest.spyOn(target, 'click').mockImplementation(() => {});
        for (const repeat of [false, true, true]) {
            target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, repeat }));
        }
        target.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
        expect(click).toHaveBeenCalledTimes(1);
    });

    test('does nothing when the key is released somewhere else', () => {
        document.body.innerHTML = '<div id="target" class="interactable" tabindex="0">Run</div><div id="other" tabindex="0"></div>';
        const target = document.querySelector('#target');
        const click = jest.spyOn(target, 'click').mockImplementation(() => {});
        target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        document.querySelector('#other').dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
        expect(click).not.toHaveBeenCalled();
    });

    test.each([['shiftKey'], ['ctrlKey'], ['altKey'], ['metaKey']])('ignores Space with %s', (modifier) => {
        const { clicks, keydown } = pressSpace('<div id="target" class="interactable" tabindex="0">Run</div>', { [modifier]: true });
        expect({ clicks, scrollPrevented: keydown.defaultPrevented }).toEqual({ clicks: 0, scrollPrevented: false });
    });

    test('does not click a disabled interactable', () => {
        expect(pressSpace('<div id="target" class="interactable disabled" tabindex="0">Run</div>').clicks).toBe(0);
    });

    test('leaves a key that a handler of the app took', () => {
        document.body.innerHTML = '<div id="target" class="interactable" tabindex="0">Run</div>';
        const target = document.querySelector('#target');
        target.addEventListener('keydown', event => event.preventDefault());
        const click = jest.spyOn(target, 'click').mockImplementation(() => {});
        target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        target.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
        expect(click).not.toHaveBeenCalled();
    });
});

describe('Space where the browser already handles it', () => {
    test.each([
        ['a button', '<button id="target" class="menu_button" type="button">Run</button>'],
        ['a summary', '<details><summary id="target" class="interactable">Run</summary></details>'],
        ['an anchor with href', '<a id="target" class="interactable" href="#next">Run</a>'],
        ['a checkbox', '<input id="target" class="interactable" type="checkbox">'],
        ['a radio', '<input id="target" class="interactable" type="radio">'],
        ['a text field', '<input id="target" class="interactable" type="text">'],
        ['a textarea', '<textarea id="target" class="interactable"></textarea>'],
        ['a select', '<select id="target" class="interactable"><option>One</option></select>'],
        ['a contenteditable', '<div id="target" class="interactable" contenteditable="true" tabindex="0">Run</div>'],
        ['a plaintext-only contenteditable', '<div id="target" class="interactable" contenteditable="plaintext-only" tabindex="0">Run</div>'],
        ['an element inside a contenteditable', '<div contenteditable="true"><span id="target" class="interactable" tabindex="0">Run</span></div>'],
    ])('makes no synthetic click on %s, and lets the key type or scroll', (_name, html) => {
        const { clicks, keydown } = pressSpace(html);
        expect({ clicks, prevented: keydown.defaultPrevented }).toEqual({ clicks: 0, prevented: false });
    });

    test('a native button gets no synthetic click, so the click of the browser is the only one', () => {
        document.body.innerHTML = '<button id="target" class="menu_button" type="button">Run</button>';
        const target = document.querySelector('#target');
        const handler = jest.fn();
        target.addEventListener('click', handler);
        // A browser clicks a button on Space release; jsdom does not, so a click here could only come from the layer.
        target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        target.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
        expect(handler).not.toHaveBeenCalled();
    });

    test('ignores an element that is not a keyboard interactable', () => {
        const { clicks, keydown } = pressSpace('<div id="target" tabindex="0">Run</div>');
        expect({ clicks, prevented: keydown.defaultPrevented }).toEqual({ clicks: 0, prevented: false });
    });
});
