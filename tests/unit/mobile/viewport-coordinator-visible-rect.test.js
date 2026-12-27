/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    createViewportCoordinator,
    getVisibleViewportRect,
    isKeyboardOpen,
    isTextEntryElement,
    isTextKeyboardOpen,
    readViewportSnapshot,
    resetDefaultViewportCoordinator,
    setHostKeyboardInset,
} from '../../../public/scripts/viewport-coordinator.js';

const LAYOUT = { innerWidth: 390, innerHeight: 844 };

function fakeViewport(overrides = {}) {
    return Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, offsetLeft: 0, scale: 1 }, overrides);
}

describe('getVisibleViewportRect', () => {
    test('with only the host inset, the keyboard shortens the rectangle from the bottom', () => {
        const rect = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: null, hostKeyboardInset: 300 });
        expect(rect).toMatchObject({ left: 0, top: 0, width: 390, height: 544, right: 390, bottom: 544, keyboardInset: 300, layoutHeight: 844 });
    });

    test('with only visualViewport, the rectangle is the visual viewport and the inset is what lies below it', () => {
        const rect = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: fakeViewport({ height: 544 }), hostKeyboardInset: 0 });
        expect(rect).toMatchObject({ left: 0, top: 0, width: 390, height: 544, bottom: 544, keyboardInset: 300 });
    });

    test('a pan moves the rectangle down and leaves the inset below it', () => {
        const rect = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: fakeViewport({ height: 500, offsetTop: 40, offsetLeft: 6 }), hostKeyboardInset: 0 });
        expect(rect).toMatchObject({ left: 6, top: 40, height: 500, bottom: 540, keyboardInset: 304 });
    });

    // Safari on iOS takes the pan off `innerHeight`; `clientHeight` of the root keeps the height of the layout viewport.
    test.each([
        [0, 310],
        [153, 157],
        [310, 0],
    ])('on iOS, a pan of %ipx keeps the layout height and leaves an inset of %ipx', (offsetTop, keyboardInset) => {
        const rect = getVisibleViewportRect({
            win: { innerWidth: 402, innerHeight: 714 - offsetTop },
            doc: { documentElement: { clientWidth: 402, clientHeight: 714 } },
            visualViewport: fakeViewport({ width: 402, height: 404, offsetTop }),
            hostKeyboardInset: 0,
        });
        expect(rect).toMatchObject({ top: offsetTop, height: 404, bottom: offsetTop + 404, layoutHeight: 714, keyboardInset });
        expect(isKeyboardOpen(rect)).toBe(true);
    });

    test('a pinch-zoom, which shortens `innerHeight` in WebKit, leaves nothing under a keyboard', () => {
        const rect = getVisibleViewportRect({
            win: { innerWidth: 201, innerHeight: 357 },
            doc: { documentElement: { clientWidth: 402, clientHeight: 714 } },
            visualViewport: fakeViewport({ width: 201, height: 357, scale: 2 }),
            hostKeyboardInset: 0,
        });
        expect(rect).toMatchObject({ height: 357, keyboardInset: 0 });
        expect(isKeyboardOpen(rect)).toBe(false);
    });

    test('a layout viewport that grew as the browser bars closed keeps its larger height', () => {
        const rect = getVisibleViewportRect({
            win: { innerWidth: 402, innerHeight: 778 },
            doc: { documentElement: { clientWidth: 402, clientHeight: 714 } },
            visualViewport: fakeViewport({ width: 402, height: 778 }),
            hostKeyboardInset: 0,
        });
        expect(rect).toMatchObject({ height: 778, layoutHeight: 778, keyboardInset: 0 });
    });

    test('passing a custom window without doc does not fall back to globalThis.document', () => {
        const original = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
        Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 900 });
        try {
            const rect = getVisibleViewportRect({
                win: { innerWidth: 402, innerHeight: 500 },
                visualViewport: fakeViewport({ width: 402, height: 500 }),
                hostKeyboardInset: 0,
            });
            expect(rect).toMatchObject({ height: 500, layoutHeight: 500, keyboardInset: 0 });
        } finally {
            if (original) {
                Object.defineProperty(document.documentElement, 'clientHeight', original);
            } else {
                delete document.documentElement.clientHeight;
            }
        }
    });

    test('with neither, the rectangle is the layout viewport', () => {
        const rect = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: null, hostKeyboardInset: 0 });
        expect(rect).toMatchObject({ left: 0, top: 0, width: 390, height: 844, right: 390, bottom: 844, keyboardInset: 0, scale: 1 });
    });

    test('a browser that reports the keyboard and a host that reports it too do not add up', () => {
        const rect = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: fakeViewport({ height: 544 }), hostKeyboardInset: 300 });
        expect(rect).toMatchObject({ height: 544, bottom: 544, keyboardInset: 300 });
    });

    test('values are clamped: no negative offsets or sizes, a host inset taller than the page, a huge inset', () => {
        const negative = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: fakeViewport({ offsetTop: -12, offsetLeft: -3 }), hostKeyboardInset: 0 });
        expect(negative).toMatchObject({ left: 0, top: 0 });

        const taller = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: null, hostKeyboardInset: 900 });
        expect(taller.height).toBe(0);
        expect(taller.bottom).toBe(0);

        const huge = getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: null, hostKeyboardInset: 99999 });
        expect(huge.keyboardInset).toBe(4096);
        expect(huge.height).toBe(0);
    });

    test('reads the host inset that setHostKeyboardInset stored', () => {
        try {
            setHostKeyboardInset(250, { doc: null });
            expect(getVisibleViewportRect({ win: LAYOUT, doc: null, visualViewport: null }).height).toBe(594);
        } finally {
            resetDefaultViewportCoordinator();
        }
    });
});

describe('isKeyboardOpen', () => {
    test.each([
        [{ layoutHeight: 844, height: 844, top: 0 }, false],
        [{ layoutHeight: 844, height: 780, top: 0 }, false],
        [{ layoutHeight: 844, height: 764, top: 0 }, false],
        [{ layoutHeight: 844, height: 763, top: 0 }, true],
        [{ layoutHeight: 844, height: 844, top: 3 }, true],
        [{ layoutHeight: 844, height: 844, top: 2 }, false],
    ])('%j is %s', (rect, expected) => {
        expect(isKeyboardOpen(rect)).toBe(expected);
    });

    test('defaults to the current rectangle', () => {
        try {
            setHostKeyboardInset(300, { doc: null });
            Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
            expect(isKeyboardOpen()).toBe(true);
            setHostKeyboardInset(0, { doc: null });
            expect(isKeyboardOpen()).toBe(false);
        } finally {
            resetDefaultViewportCoordinator();
        }
    });
});

describe('isTextEntryElement', () => {
    const make = (html) => {
        document.body.innerHTML = html;
        return document.body.firstElementChild;
    };

    test.each([
        ['<input>', true],
        ['<input type="search">', true],
        ['<input type="number">', true],
        ['<textarea></textarea>', true],
        ['<div contenteditable="true"></div>', true],
        ['<input type="checkbox">', false],
        ['<input type="range">', false],
        ['<input readonly>', false],
        ['<textarea disabled></textarea>', false],
        ['<select></select>', false],
        ['<button></button>', false],
    ])('%s is %s', (html, expected) => {
        const element = make(html);
        if (html.includes('contenteditable')) {
            // jsdom has no layout engine for isContentEditable.
            Object.defineProperty(element, 'isContentEditable', { value: true });
        }
        expect(isTextEntryElement(element)).toBe(expected);
    });

    test('null and plain objects are not text entry', () => {
        expect(isTextEntryElement(null)).toBe(false);
        expect(isTextEntryElement({})).toBe(false);
    });
});

describe('isTextKeyboardOpen', () => {
    const field = document.createElement('textarea');
    const button = document.createElement('button');
    const read = viewport => readViewportSnapshot({ win: LAYOUT, doc: null, visualViewport: fakeViewport(viewport) });

    afterEach(() => setHostKeyboardInset(0, { doc: null }));

    test.each([
        ['a field with a shorter viewport', { height: 500 }, field, true],
        ['a field with a panned viewport', { offsetTop: 40 }, field, true],
        ['a field with a full viewport', {}, field, false],
        ['a field with a viewport that a browser bar shortens', { height: 844 - 60 }, field, false],
        ['a field in a zoomed page', { height: 422, scale: 2 }, field, false],
        ['a button with a shorter viewport', { height: 500 }, button, false],
        ['no focus with a shorter viewport', { height: 500 }, null, false],
    ])('%s', (_label, viewport, focused, expected) => {
        expect(isTextKeyboardOpen(read(viewport), focused)).toBe(expected);
    });

    test('the Android host is believed at any height and without a field, because it reports only a keyboard', () => {
        setHostKeyboardInset(40, { doc: null });
        expect(isTextKeyboardOpen(read({}), null)).toBe(true);
    });
});

describe('--sb-keyboard-inset in a browser', () => {
    let visualViewport;
    let frames;
    let coordinator;
    let unsubscribe;
    const root = () => document.documentElement;
    const inset = () => root().style.getPropertyValue('--sb-keyboard-inset');

    function runFrames() {
        const due = frames.splice(0);
        for (const callback of due) callback(0);
    }

    function setKeyboard(height, offsetTop = 0) {
        Object.assign(visualViewport, { height, offsetTop });
        visualViewport.dispatchEvent(new Event('resize'));
        runFrames();
    }

    function focusField(tag = 'input') {
        const field = document.createElement(tag);
        document.body.append(field);
        field.focus();
        return field;
    }

    beforeEach(() => {
        frames = [];
        visualViewport = fakeViewport();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
        document.body.replaceChildren();
        root().style.removeProperty('--sb-keyboard-inset');
        coordinator = createViewportCoordinator({
            win: window,
            doc: document,
            visualViewport,
            requestAnimationFrameRef: callback => frames.push(callback),
            cancelAnimationFrameRef: () => {},
        });
        unsubscribe = coordinator.subscribe(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        unsubscribe();
        coordinator.dispose();
        resetDefaultViewportCoordinator();
        delete window[Symbol.for('sillybunny.androidHost')];
        root().style.removeProperty('--sb-keyboard-inset');
    });

    test('rises to the keyboard while a text field has focus and returns to zero when it is gone', () => {
        const field = focusField();
        setKeyboard(544);
        expect(inset()).toBe('300px');

        setKeyboard(844);
        expect(inset()).toBe('0px');

        setKeyboard(544);
        field.blur();
        expect(inset()).toBe('0px');
    });

    test('a field that takes focus after the keyboard moved lifts the sheets at once', () => {
        setKeyboard(544);
        expect(inset()).toBe('');
        focusField();
        expect(inset()).toBe('300px');
    });

    test('notifies subscribers when focus flips browser keyboard state, and stays quiet without a keyboard', () => {
        const received = [];
        const unsub = coordinator.subscribe((snapshot, meta) => received.push({ height: snapshot.height, types: [...meta.types] }));
        try {
            const plain = focusField();
            runFrames();
            expect(received).toEqual([]);
            plain.blur();
            runFrames();
            expect(received).toEqual([]);

            setKeyboard(544);
            received.length = 0;

            const field = focusField();
            runFrames();
            expect(received).toHaveLength(1);
            expect(received[0].types).toContain('focusin');

            received.length = 0;
            field.blur();
            runFrames();
            expect(received).toHaveLength(1);
            expect(received[0].types).toContain('focusout');
        } finally {
            unsub();
        }
    });

    test('notifies on blur when a coordinator starts with a browser keyboard and focused field already active', () => {
        unsubscribe();
        const field = focusField();
        visualViewport.height = 544;
        const received = [];
        unsubscribe = coordinator.subscribe((snapshot, meta) => received.push([...meta.types]));
        field.blur();
        runFrames();
        expect(received).toHaveLength(1);
        expect(received[0]).toContain('focusout');
    });

    test('moving focus from one field to another keeps the inset', () => {
        const first = focusField();
        setKeyboard(544);
        const second = focusField('textarea');
        expect(inset()).toBe('300px');
        first.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: second }));
        expect(inset()).toBe('300px');
    });

    test('a pinch-zoom without a text field never lifts a sheet', () => {
        Object.assign(visualViewport, { height: 422, width: 195, scale: 2 });
        visualViewport.dispatchEvent(new Event('resize'));
        runFrames();
        expect(inset()).toBe('');
    });

    test('a pinch-zoom with a text field focused does not lift a sheet either', () => {
        focusField();
        Object.assign(visualViewport, { height: 422, width: 195, scale: 2 });
        visualViewport.dispatchEvent(new Event('resize'));
        runFrames();
        expect(inset()).toBe('');
    });

    test('a button or checkbox with focus is not a keyboard', () => {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        document.body.append(checkbox);
        checkbox.focus();
        setKeyboard(544);
        expect(inset()).toBe('');
    });

    test('a browser bar that is shorter than a keyboard is not one', () => {
        focusField();
        setKeyboard(800);
        expect(inset()).toBe('');
    });

    test('a pan of the visual viewport lowers the inset, and the value is rounded', () => {
        focusField();
        setKeyboard(544.4, 40.2);
        expect(inset()).toBe('259px');
    });

    test('writes only when the value changes', () => {
        focusField();
        setKeyboard(544);
        const setProperty = jest.spyOn(root().style, 'setProperty');
        setKeyboard(544);
        visualViewport.dispatchEvent(new Event('scroll'));
        runFrames();
        expect(setProperty).not.toHaveBeenCalled();
        setKeyboard(500);
        expect(setProperty).toHaveBeenCalledTimes(1);
        expect(setProperty).toHaveBeenCalledWith('--sb-keyboard-inset', '344px');
    });

    test('writes nothing at all when no keyboard was ever shown', () => {
        const setProperty = jest.spyOn(root().style, 'setProperty');
        focusField();
        visualViewport.dispatchEvent(new Event('resize'));
        runFrames();
        expect(setProperty).not.toHaveBeenCalled();
    });

    test('the Android host stays the only source when its symbol is present', () => {
        Object.defineProperty(window, Symbol.for('sillybunny.androidHost'), { configurable: true, value: {} });
        focusField();
        setKeyboard(544);
        expect(inset()).toBe('');
    });

    test('the Android host stays the only source while its inset is above zero', () => {
        focusField();
        setHostKeyboardInset(200);
        expect(inset()).toBe('200px');
        setKeyboard(544);
        expect(inset()).toBe('200px');
    });

    test('stopping the coordinator removes a value it published', () => {
        focusField();
        setKeyboard(544);
        expect(inset()).toBe('300px');
        unsubscribe();
        expect(inset()).toBe('');
        unsubscribe = coordinator.subscribe(() => {});
    });
});
