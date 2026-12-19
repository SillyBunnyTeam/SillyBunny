/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import {
    COARSE_POINTER_QUERY,
    avoidsAutoTextFocus,
    blurActiveTextEntry,
    createFieldFocusWatch,
    focusAutoTarget,
    focusForTyping,
    focusOnlyTextEntry,
    isCoarseTouchDevice,
    isTextEntryElement,
    resolveAutoFocusTarget,
    shouldSkipAutoFocus,
    showModalWithoutTextAutoFocus,
    stripTextAutofocus,
} from '../../../public/scripts/sillybunny-editor/touch-focus.js';
import { KEYBOARD_OPEN_MIN_HEIGHT_PX, resetDefaultViewportCoordinator, setHostKeyboardInset } from '../../../public/scripts/viewport-coordinator.js';

const LAYOUT_HEIGHT = 800;

function fakeWindow({ coarse = false, fine = !coarse, hover = !coarse, maxTouchPoints = coarse ? 5 : 0, visibleHeight = LAYOUT_HEIGHT, offsetTop = 0 } = {}) {
    const listeners = new Map();
    return {
        document,
        innerWidth: 400,
        innerHeight: LAYOUT_HEIGHT,
        visualViewport: { width: 400, height: visibleHeight, offsetTop, offsetLeft: 0, scale: 1 },
        navigator: { maxTouchPoints },
        matchMedia(query) {
            if (query === COARSE_POINTER_QUERY) return { matches: coarse };
            if (query === '(pointer: fine)') return { matches: fine };
            if (query === '(hover: hover)') return { matches: hover };
            return { matches: false };
        },
        addEventListener(type, handler) {
            const list = listeners.get(type) ?? [];
            list.push(handler);
            listeners.set(type, list);
        },
        emit(type, event) {
            for (const handler of listeners.get(type) ?? []) {
                handler(event);
            }
        },
    };
}

beforeEach(() => {
    document.body.replaceChildren();
});

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

describe('avoidsAutoTextFocus', () => {
    test('returns true for coarse primary pointers even when maxTouchPoints is 0', () => {
        expect(avoidsAutoTextFocus(fakeWindow({ coarse: true, fine: false, hover: false, maxTouchPoints: 0 }))).toBe(true);
    });

    test('returns false for fine-pointer devices including touch-screen laptops', () => {
        expect(avoidsAutoTextFocus(fakeWindow({ coarse: false, fine: true, hover: true, maxTouchPoints: 0 }))).toBe(false);
        expect(avoidsAutoTextFocus(fakeWindow({ coarse: false, fine: true, hover: true, maxTouchPoints: 10 }))).toBe(false);
    });

    test('returns true for touch-only environments without fine pointer or hover media matches', () => {
        expect(avoidsAutoTextFocus(fakeWindow({ coarse: false, fine: false, hover: false, maxTouchPoints: 5 }))).toBe(true);
    });

    test('returns false when window is unavailable', () => {
        expect(avoidsAutoTextFocus(null)).toBe(false);
        expect(isCoarseTouchDevice(null)).toBe(false);
    });

    test('unlocks auto-focus after a trusted physical key press on a touch device and reverts on touch', () => {
        const win = fakeWindow({ coarse: true });
        expect(isCoarseTouchDevice(win)).toBe(true);
        expect(avoidsAutoTextFocus(win)).toBe(true);

        win.emit('keydown', { isTrusted: true, isComposing: false, key: 'a', code: 'KeyA', keyCode: 65, target: document.body });
        expect(avoidsAutoTextFocus(win)).toBe(false);
        expect(isCoarseTouchDevice(win)).toBe(true);

        win.emit('pointerdown', { isTrusted: true, pointerType: 'mouse' });
        expect(avoidsAutoTextFocus(win)).toBe(false);
        win.emit('pointerdown', { isTrusted: true, pointerType: 'pen' });
        expect(avoidsAutoTextFocus(win)).toBe(false);
        win.emit('touchstart', { isTrusted: true, changedTouches: [{ touchType: 'stylus' }] });
        expect(avoidsAutoTextFocus(win)).toBe(false);

        win.emit('pointerdown', { isTrusted: true, pointerType: 'touch' });
        expect(avoidsAutoTextFocus(win)).toBe(true);
        expect(isCoarseTouchDevice(win)).toBe(true);

        win.emit('keydown', { isTrusted: true, isComposing: false, key: 'Tab', code: 'Tab', keyCode: 9, target: document.body });
        expect(avoidsAutoTextFocus(win)).toBe(false);
        win.emit('touchstart', { isTrusted: true, changedTouches: [{ touchType: 'direct' }] });
        expect(avoidsAutoTextFocus(win)).toBe(true);
    });

    test('ignores untrusted, IME, empty-code, hardware media, and soft-keyboard edit keys inside text inputs', () => {
        const win = fakeWindow({ coarse: true });
        const input = document.createElement('textarea');
        document.body.append(input);
        input.focus();
        expect(avoidsAutoTextFocus(win)).toBe(true);

        const ignoredEvents = [
            { isTrusted: false, isComposing: false, key: 'a', code: 'KeyA', keyCode: 65, target: document.body },
            { isTrusted: true, isComposing: true, key: 'a', code: 'KeyA', keyCode: 65, target: input },
            { isTrusted: true, isComposing: false, key: 'Process', code: 'KeyA', keyCode: 229, target: input },
            { isTrusted: true, isComposing: false, key: 'Unidentified', code: '', keyCode: 229, target: input },
            { isTrusted: true, isComposing: false, key: 'a', code: '', keyCode: 65, target: input },
            { isTrusted: true, isComposing: false, key: 'a', code: 'Unidentified', keyCode: 65, target: input },
            { isTrusted: true, isComposing: false, key: 'AudioVolumeUp', code: 'AudioVolumeUp', keyCode: 175, target: document.body },
            { isTrusted: true, isComposing: false, key: 'AudioVolumeUp', code: 'VolumeUp', keyCode: 175, target: document.body },
            { isTrusted: true, isComposing: false, key: 'GoBack', code: 'Escape', keyCode: 4, target: document.body },
            { isTrusted: true, isComposing: false, key: 'Enter', code: 'Enter', keyCode: 13, target: input },
            { isTrusted: true, isComposing: false, key: 'Backspace', code: 'Backspace', keyCode: 8, target: input },
            { isTrusted: true, isComposing: false, key: 'Delete', code: 'Delete', keyCode: 46, target: input },
        ];
        for (const event of ignoredEvents) {
            win.emit('keydown', event);
            expect(avoidsAutoTextFocus(win)).toBe(true);
        }

        const button = document.createElement('button');
        document.body.append(button);
        win.emit('keydown', { isTrusted: true, isComposing: false, key: 'Enter', code: 'Enter', keyCode: 13, target: button });
        expect(avoidsAutoTextFocus(win)).toBe(false);

        win.emit('pointerdown', { isTrusted: false, pointerType: 'touch' });
        win.emit('touchstart', { isTrusted: false });
        expect(avoidsAutoTextFocus(win)).toBe(false);
    });
});

describe('avoidsAutoTextFocus while an on-screen keyboard is open', () => {
    const typedKey = { isTrusted: true, isComposing: false, key: 'a', code: 'KeyA', keyCode: 65, target: document.body };

    afterEach(() => {
        resetDefaultViewportCoordinator();
    });

    // The first read attaches the key listeners to the window.
    function armedWindow(options) {
        const win = fakeWindow({ coarse: true, ...options });
        expect(avoidsAutoTextFocus(win)).toBe(true);
        return win;
    }

    test('a key with a real code does not unlock when the visible viewport is shortened by a keyboard', () => {
        const win = armedWindow({ visibleHeight: LAYOUT_HEIGHT - KEYBOARD_OPEN_MIN_HEIGHT_PX - 1 });
        win.emit('keydown', typedKey);
        expect(avoidsAutoTextFocus(win)).toBe(true);
    });

    test('a key with a real code does not unlock when the visible viewport is panned down', () => {
        const win = armedWindow({ offsetTop: 120 });
        win.emit('keydown', typedKey);
        expect(avoidsAutoTextFocus(win)).toBe(true);
    });

    test('the same key unlocks when the viewport shrinks by no more than a browser bar', () => {
        const win = armedWindow({ visibleHeight: LAYOUT_HEIGHT - KEYBOARD_OPEN_MIN_HEIGHT_PX });
        win.emit('keydown', typedKey);
        expect(avoidsAutoTextFocus(win)).toBe(false);
    });

    test('the same key unlocks when the viewport is full', () => {
        const win = armedWindow();
        win.emit('keydown', typedKey);
        expect(avoidsAutoTextFocus(win)).toBe(false);
    });

    test('a host keyboard inset from the Android app also blocks the unlock', () => {
        const win = armedWindow();
        setHostKeyboardInset(KEYBOARD_OPEN_MIN_HEIGHT_PX + 220, { doc: document });
        win.emit('keydown', typedKey);
        expect(avoidsAutoTextFocus(win)).toBe(true);

        setHostKeyboardInset(0, { doc: document });
        win.emit('keydown', typedKey);
        expect(avoidsAutoTextFocus(win)).toBe(false);
    });
});

describe('isTextEntryElement', () => {
    test.each(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number'])('treats <input type="%s"> as text entry', (type) => {
        const input = document.createElement('input');
        if (type) input.type = type;
        expect(isTextEntryElement(input)).toBe(true);
    });

    test.each(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])('does not treat <input type="%s"> as text entry', (type) => {
        const input = document.createElement('input');
        input.type = type;
        expect(isTextEntryElement(input)).toBe(false);
    });

    test('treats editable textareas and contenteditable elements as text entries, skipping disabled/readonly', () => {
        const textarea = document.createElement('textarea');
        expect(isTextEntryElement(textarea)).toBe(true);
        textarea.readOnly = true;
        expect(isTextEntryElement(textarea)).toBe(false);
        textarea.readOnly = false;
        textarea.disabled = true;
        expect(isTextEntryElement(textarea)).toBe(false);

        const editable = document.createElement('div');
        editable.setAttribute('contenteditable', 'true');
        expect(isTextEntryElement(editable)).toBe(true);
        editable.setAttribute('contenteditable', 'plaintext-only');
        expect(isTextEntryElement(editable)).toBe(true);
        editable.setAttribute('contenteditable', '');
        expect(isTextEntryElement(editable)).toBe(true);
        editable.setAttribute('contenteditable', 'false');
        expect(isTextEntryElement(editable)).toBe(false);

        const button = document.createElement('button');
        expect(isTextEntryElement(button)).toBe(false);
        expect(isTextEntryElement(null)).toBe(false);
    });
});

describe('resolveAutoFocusTarget and focusAutoTarget', () => {
    test('skips text inputs on coarse pointers and falls back to a non-text target', () => {
        const input = document.createElement('input');
        const button = document.createElement('button');
        document.body.append(input, button);

        const coarseWin = fakeWindow({ coarse: true });
        expect(shouldSkipAutoFocus(input, coarseWin)).toBe(true);
        expect(shouldSkipAutoFocus(button, coarseWin)).toBe(false);
        expect(resolveAutoFocusTarget(input, button, coarseWin)).toBe(button);
        expect(resolveAutoFocusTarget([input, button], null, coarseWin)).toBe(button);
        expect(resolveAutoFocusTarget(input, input, coarseWin)).toBeNull();

        const focused = focusAutoTarget(input, { fallback: button, win: coarseWin });
        expect(focused).toBe(button);
        expect(document.activeElement).toBe(button);
    });

    test('preserves preferred text entry focus on fine pointers', () => {
        const input = document.createElement('input');
        const button = document.createElement('button');
        document.body.append(input, button);

        const fineWin = fakeWindow({ coarse: false });
        expect(shouldSkipAutoFocus(input, fineWin)).toBe(false);
        const focused = focusAutoTarget(input, { fallback: button, win: fineWin });
        expect(focused).toBe(input);
        expect(document.activeElement).toBe(input);
    });
});

describe('stripTextAutofocus and showModalWithoutTextAutoFocus', () => {
    test('strips autofocus only from text entries on coarse pointers', () => {
        const root = document.createElement('div');
        const input = document.createElement('input');
        input.setAttribute('autofocus', '');
        const button = document.createElement('button');
        button.setAttribute('autofocus', '');
        root.append(input, button);

        stripTextAutofocus(root, fakeWindow({ coarse: false }));
        expect(input.hasAttribute('autofocus')).toBe(true);
        expect(button.hasAttribute('autofocus')).toBe(true);

        stripTextAutofocus(root, fakeWindow({ coarse: true }));
        expect(input.hasAttribute('autofocus')).toBe(false);
        expect(button.hasAttribute('autofocus')).toBe(true);
    });

    test('moves temporary autofocus away from hidden fallbacks onto the dialog itself during showModal()', () => {
        const dialog = document.createElement('dialog');
        const input = document.createElement('textarea');
        input.setAttribute('autofocus', '');
        const hiddenCancel = document.createElement('button');
        hiddenCancel.style.display = 'none';
        dialog.append(input, hiddenCancel);
        document.body.append(dialog);

        let autofocusNodeDuringShow = null;
        dialog.showModal = jest.fn(() => {
            autofocusNodeDuringShow = dialog.matches('[autofocus]') ? dialog : dialog.querySelector('[autofocus]');
            dialog.setAttribute('open', '');
        });

        showModalWithoutTextAutoFocus(dialog, { fallback: hiddenCancel, win: fakeWindow({ coarse: true }) });

        expect(dialog.showModal).toHaveBeenCalledTimes(1);
        expect(autofocusNodeDuringShow).toBe(dialog);
        expect(input.hasAttribute('autofocus')).toBe(false);
        expect(dialog.hasAttribute('autofocus')).toBe(false);
    });

    test('uses a visible non-text fallback during showModal() on coarse pointers and leaves fine pointers untouched', () => {
        const dialog = document.createElement('dialog');
        const input = document.createElement('input');
        input.setAttribute('autofocus', '');
        const closeButton = document.createElement('button');
        dialog.append(input, closeButton);
        document.body.append(dialog);

        let seenDuringFine = null;
        let seenDuringCoarse = null;
        dialog.showModal = jest.fn(() => {
            const target = dialog.matches('[autofocus]') ? dialog : dialog.querySelector('[autofocus]');
            if (seenDuringFine === null) seenDuringFine = target;
            else seenDuringCoarse = target;
        });

        showModalWithoutTextAutoFocus(dialog, { fallback: closeButton, win: fakeWindow({ coarse: false }) });
        showModalWithoutTextAutoFocus(dialog, { fallback: closeButton, win: fakeWindow({ coarse: true }) });

        expect(seenDuringFine).toBe(input);
        expect(seenDuringCoarse).toBe(closeButton);
        expect(closeButton.hasAttribute('autofocus')).toBe(false);
    });
});

describe('blurActiveTextEntry', () => {
    test('blurs focused text entries and ignores non-text controls or outside nodes', () => {
        const scope = document.createElement('div');
        const input = document.createElement('input');
        const button = document.createElement('button');
        const outside = document.createElement('textarea');
        scope.append(input, button);
        document.body.append(scope, outside);

        button.focus();
        expect(blurActiveTextEntry(document)).toBe(false);
        expect(document.activeElement).toBe(button);

        outside.focus();
        expect(blurActiveTextEntry(document, { onlyWithin: scope })).toBe(false);
        expect(document.activeElement).toBe(outside);

        input.focus();
        expect(blurActiveTextEntry(document, { onlyWithin: scope })).toBe(true);
        expect(document.activeElement).not.toBe(input);
    });
});

function withActivation(win, userActivation) {
    win.navigator.userActivation = userActivation;
    return win;
}

describe('focusForTyping', () => {
    test('focuses at once on a fine pointer, with or without user activation', () => {
        const input = document.createElement('input');
        document.body.append(input);

        expect(focusForTyping(input, { win: withActivation(fakeWindow(), { isActive: false }) })).toBe(true);
        expect(document.activeElement).toBe(input);
    });

    test('focuses on a touch device while the user activation is active', () => {
        const input = document.createElement('input');
        document.body.append(input);

        const focused = focusForTyping(input, { win: withActivation(fakeWindow({ coarse: true }), { isActive: true }) });

        expect(focused).toBe(true);
        expect(document.activeElement).toBe(input);
    });

    test('does not focus on a touch device when the user activation has expired', () => {
        const input = document.createElement('input');
        document.body.append(input);

        const focused = focusForTyping(input, { win: withActivation(fakeWindow({ coarse: true }), { isActive: false }) });

        expect(focused).toBe(false);
        expect(document.activeElement).not.toBe(input);
    });

    test('treats a touch device without the user activation API as an explicit request, because callers run in a tap handler', () => {
        const input = document.createElement('input');
        document.body.append(input);

        expect(focusForTyping(input, { win: fakeWindow({ coarse: true }) })).toBe(true);
        expect(document.activeElement).toBe(input);
    });

    test('passes preventScroll and tolerates a missing element', () => {
        const input = document.createElement('input');
        const focus = jest.spyOn(input, 'focus');

        focusForTyping(input, { win: fakeWindow() });
        focusForTyping(input, { win: fakeWindow(), preventScroll: false });

        expect(focus).toHaveBeenNthCalledWith(1, { preventScroll: true });
        expect(focus).toHaveBeenNthCalledWith(2, { preventScroll: false });
        expect(focusForTyping(null, { win: fakeWindow() })).toBe(false);
    });
});

describe('focusOnlyTextEntry', () => {
    const touchWin = () => withActivation(fakeWindow({ coarse: true }), { isActive: true });

    function dialogWith(...children) {
        const dialog = document.createElement('dialog');
        dialog.append(...children);
        document.body.append(dialog);
        return dialog;
    }

    test('focuses the input of a prompt that has no other text entry', () => {
        const input = document.createElement('textarea');
        const check = document.createElement('input');
        check.type = 'checkbox';
        const dialog = dialogWith(input, check);

        expect(focusOnlyTextEntry(dialog, input, { win: touchWin() })).toBe(true);
        expect(document.activeElement).toBe(input);
    });

    test('does nothing when the dialog has a second text entry', () => {
        const input = document.createElement('textarea');
        const other = document.createElement('input');
        const dialog = dialogWith(input, other);

        expect(focusOnlyTextEntry(dialog, input, { win: touchWin() })).toBe(false);
        expect(document.activeElement).not.toBe(input);
    });

    test('ignores text entries that are hidden', () => {
        const input = document.createElement('textarea');
        const hiddenWrap = document.createElement('div');
        hiddenWrap.style.display = 'none';
        const hiddenInput = document.createElement('input');
        hiddenWrap.append(hiddenInput);
        const dialog = dialogWith(input, hiddenWrap);

        expect(focusOnlyTextEntry(dialog, input, { win: touchWin() })).toBe(true);
    });

    test('leaves a fine pointer to the default focus of the dialog', () => {
        const input = document.createElement('textarea');
        const dialog = dialogWith(input);

        expect(focusOnlyTextEntry(dialog, input, { win: fakeWindow() })).toBe(false);
        expect(document.activeElement).not.toBe(input);
    });

    test('does nothing when the only text entry is not the given input', () => {
        const input = document.createElement('textarea');
        input.style.display = 'none';
        const other = document.createElement('input');
        const dialog = dialogWith(input, other);

        expect(focusOnlyTextEntry(dialog, input, { win: touchWin() })).toBe(false);
    });

    test('does nothing on a touch device without user activation', () => {
        const input = document.createElement('textarea');
        const dialog = dialogWith(input);

        expect(focusOnlyTextEntry(dialog, input, { win: withActivation(fakeWindow({ coarse: true }), { isActive: false }) })).toBe(false);
    });
});

describe('createFieldFocusWatch', () => {
    function watchWithEpoch() {
        const state = { epoch: 0 };
        return { state, focusedDuringEpoch: createFieldFocusWatch(document, () => state.epoch) };
    }

    test('reports a text entry that took the focus in the running epoch', () => {
        const { state, focusedDuringEpoch } = watchWithEpoch();
        const field = document.createElement('textarea');
        document.body.append(field);

        state.epoch = 1;
        field.focus();

        expect(focusedDuringEpoch()).toBe(true);
    });

    test('ignores a field that took the focus before the epoch began', () => {
        const { state, focusedDuringEpoch } = watchWithEpoch();
        const field = document.createElement('input');
        document.body.append(field);
        field.focus();

        state.epoch = 1;

        expect(focusedDuringEpoch()).toBe(false);
    });

    test('ignores a field that has lost the focus, and a control that is not a text entry', () => {
        const { state, focusedDuringEpoch } = watchWithEpoch();
        const field = document.createElement('input');
        const button = document.createElement('button');
        document.body.append(field, button);
        state.epoch = 1;

        field.focus();
        field.blur();
        expect(focusedDuringEpoch()).toBe(false);

        button.focus();
        expect(focusedDuringEpoch()).toBe(false);
    });
});
