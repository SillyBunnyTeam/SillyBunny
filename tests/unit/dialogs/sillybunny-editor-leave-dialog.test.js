/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const popupShow = jest.fn();
const PopupCtor = jest.fn().mockImplementation(function () {
    this.show = popupShow;
});

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (index < values.length ? values[index] : ''), ''),
}));
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    POPUP_TYPE: { CONFIRM: 'confirm' },
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
    Popup: PopupCtor,
}));

const { askLeaveEditor, LEAVE_DISCARD_RESULT } = await import('../../../public/scripts/sillybunny-editor/leave-dialog.js');

describe('askLeaveEditor', () => {
    beforeEach(() => {
        popupShow.mockReset();
        PopupCtor.mockClear();
    });

    test('offers Cancel, Discard and Save, with Save as the default and Discard in the destructive class', async () => {
        popupShow.mockResolvedValue(0);
        await askLeaveEditor();
        const [content, type, , options] = PopupCtor.mock.calls[0];
        expect(content.textContent).toBe('You have unsaved changes');
        expect(type).toBe('confirm');
        expect(options.okButton).toBe('Save');
        expect(options.cancelButton).toBe('Cancel');
        expect(options.defaultResult).toBe(1);
        expect(options.customButtons).toEqual([{ text: 'Discard', result: LEAVE_DISCARD_RESULT, classes: ['sb-editor-discard'] }]);
    });

    test.each([
        [1, 'save'],
        [LEAVE_DISCARD_RESULT, 'discard'],
        [0, 'cancel'],
        [null, 'cancel'],
        [undefined, 'cancel'],
    ])('maps popup result %p to %s', async (result, expected) => {
        popupShow.mockResolvedValue(result);
        await expect(askLeaveEditor()).resolves.toBe(expected);
    });

    test('Escape ends the popup with CANCELLED, and that answers cancel although Save is the default', async () => {
        popupShow.mockResolvedValue(null);
        await expect(askLeaveEditor()).resolves.toBe('cancel');
        const [, , , options] = PopupCtor.mock.calls[0];
        expect(options.defaultResult).toBe(1);
    });

    test('the full form without a detail is one paragraph', async () => {
        popupShow.mockResolvedValue(0);
        await askLeaveEditor();
        const [content, , , options] = PopupCtor.mock.calls[0];
        expect(content.tagName).toBe('P');
        expect(options).not.toHaveProperty('title');
    });

    describe('without Save', () => {
        test('offers Cancel and Discard only, with Cancel as the default response', async () => {
            popupShow.mockResolvedValue(0);
            await askLeaveEditor({ save: false });
            const [content, type, , options] = PopupCtor.mock.calls[0];
            expect(content.textContent).toBe('You have unsaved changes');
            expect(type).toBe('confirm');
            expect(options.okButton).toBe(false);
            expect(options.cancelButton).toBe('Cancel');
            expect(options.defaultResult).toBe(0);
            expect(options.customButtons).toEqual([{ text: 'Discard', result: LEAVE_DISCARD_RESULT, classes: ['sb-editor-discard'] }]);
        });

        test.each([
            [LEAVE_DISCARD_RESULT, 'discard'],
            [0, 'cancel'],
            [null, 'cancel'],
            [undefined, 'cancel'],
            [1, 'cancel'],
        ])('maps popup result %p to %s, and never answers save', async (result, expected) => {
            popupShow.mockResolvedValue(result);
            await expect(askLeaveEditor({ save: false })).resolves.toBe(expected);
        });

        test('gives the message to the popup as its title and shows only the detail as the content, so it is read once', async () => {
            popupShow.mockResolvedValue(0);
            await askLeaveEditor({ save: false, detail: 'How to save them' });
            const [content, , , options] = PopupCtor.mock.calls[0];
            expect(options.title).toBe('You have unsaved changes');
            expect(content.tagName).toBe('P');
            expect(content.textContent).toBe('How to save them');
            expect(content.classList.contains('sb-editor-leave-detail')).toBe(true);
            expect(content.querySelector('[data-sb-copy-placeholder]')).toBeNull();
        });

        test('writes the detail as text, never as markup', async () => {
            popupShow.mockResolvedValue(0);
            await askLeaveEditor({ save: false, detail: '<b>bold</b>' });
            const [content] = PopupCtor.mock.calls[0];
            expect(content.querySelector('b')).toBeNull();
            expect(content.textContent).toBe('<b>bold</b>');
        });

        test('shows no second line without a detail', async () => {
            popupShow.mockResolvedValue(0);
            await askLeaveEditor({ save: false });
            const [content] = PopupCtor.mock.calls[0];
            expect(content.tagName).toBe('P');
            expect(content.textContent).toBe('You have unsaved changes');
        });
    });
});
