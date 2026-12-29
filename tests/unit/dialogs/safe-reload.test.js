/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const leaveEditor = jest.fn(async () => true);
const flushSaves = jest.fn(async () => true);
const ask = jest.fn();
/** Lets a save that the server refused go on, or not. */
let signIn;
const canSendAgain = jest.fn(() => new Promise((resolve) => { signIn = resolve; }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-signed-out.js', () => ({ canSendAgain }));
await jest.unstable_mockModule('../../../public/script.js', () => ({ flushPendingChatSavesForNavigation: flushSaves }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({ confirmActiveEditorLeave: leaveEditor }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/leave-dialog.js', () => ({ askLeaveEditor: ask }));
const { reloadSafely } = await import('../../../public/scripts/sillybunny-safe-reload.js');
const { isWorkHeld, raiseNotice, withdrawNotices } = await import('../../../public/scripts/sillybunny-request-errors.js');
const { fetchSave } = await import('../../../public/scripts/csrf-token-refresh.js');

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

    test('asks about a save that waits for a sign-in, until it has gone out or the user has given it up', async () => {
        const save = () => fetchSave('/api/worldinfo/edit', () => ({ method: 'POST', headers: {}, body: '{}' }));
        globalThis.fetch = jest.fn().mockResolvedValueOnce({ status: 403 }).mockResolvedValueOnce({ status: 200 }).mockResolvedValue({ status: 403 });
        const waiting = save();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(isWorkHeld()).toBe(true);
        ask.mockResolvedValueOnce('cancel');
        await expect(reloadSafely({ reload })).resolves.toBe(false);

        signIn(true);
        await waiting;
        expect(isWorkHeld()).toBe(false);

        void save();
        await new Promise(resolve => setTimeout(resolve, 0));
        ask.mockResolvedValueOnce('discard');
        await expect(reloadSafely({ reload })).resolves.toBe(true);
        expect(isWorkHeld()).toBe(false);
        expect(ask).toHaveBeenCalledTimes(2);
    });

    test('asks nothing about an account that was signed out while everything is saved', async () => {
        raiseNotice('signed-out', { type: 'warning', title: 'Your account was signed out', text: '', critical: true, holdsWork: false });
        await expect(reloadSafely({ reload })).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });
});
