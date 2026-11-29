/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import {
    COARSE_POINTER_QUERY,
    avoidsAutoTextFocus,
    blurActiveTextEntry,
    focusAutoTarget,
    isTextEntryElement,
    resolveAutoFocusTarget,
    shouldSkipAutoFocus,
    showModalWithoutTextAutoFocus,
    stripTextAutofocus,
} from '../../public/scripts/sillybunny-editor/touch-focus.js';

function fakeWindow({ coarse = false, fine = !coarse, hover = !coarse, maxTouchPoints = coarse ? 5 : 0 } = {}) {
    return {
        navigator: { maxTouchPoints },
        matchMedia(query) {
            if (query === COARSE_POINTER_QUERY) return { matches: coarse };
            if (query === '(pointer: fine)') return { matches: fine };
            if (query === '(hover: hover)') return { matches: hover };
            return { matches: false };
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
