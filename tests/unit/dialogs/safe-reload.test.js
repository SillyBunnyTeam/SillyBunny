/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const leaveEditor = jest.fn(async () => true);
const flushSaves = jest.fn(async () => true);
const ask = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({ flushPendingChatSavesForNavigation: flushSaves }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({ confirmActiveEditorLeave: leaveEditor }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/leave-dialog.js', () => ({ askLeaveEditor: ask }));
const { reloadSafely } = await import('../../../public/scripts/sillybunny-safe-reload.js');
const { isWorkHeld, raiseNotice, withdrawNotices } = await import('../../../public/scripts/sillybunny-request-errors.js');

describe('a reload that a message offers', () => {
    const reload = jest.fn();

    beforeEach(() => {
        globalThis.toastr = createToastrRecorder();
        withdrawNotices(() => true);
        jest.clearAllMocks();
    });

    test('asks nothing when nothing would be lost', async () => {
        raiseNotice('ordinary', { type: 'error', title: 'Backup', text: 'failed' });
        await expect(reloadSafely({ reload })).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['stays in an editor', () => leaveEditor.mockResolvedValueOnce(false)],
        ['stays in a temporary chat, or the chat could not be saved', () => flushSaves.mockResolvedValueOnce(false)],
    ])('does not happen when the user %s', async (name, stay) => {
        stay();
        await expect(reloadSafely({ reload })).resolves.toBe(false);
        expect(reload).not.toHaveBeenCalled();
    });

    test('asks about work that only a notification still holds, and keeps it when the user stays', async () => {
        raiseNotice('chat', { type: 'error', title: 'Your chat could not be saved', text: '', critical: true });
        ask.mockResolvedValueOnce('cancel');
        await expect(reloadSafely({ reload })).resolves.toBe(false);
        expect(reload).not.toHaveBeenCalled();
        expect(isWorkHeld()).toBe(true);

        ask.mockResolvedValueOnce('discard');
        await expect(reloadSafely({ reload })).resolves.toBe(true);
        expect(ask).toHaveBeenLastCalledWith({ save: false });
        expect(isWorkHeld()).toBe(false);
    });
});
