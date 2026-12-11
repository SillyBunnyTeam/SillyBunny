/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const { createMessageRefreshScheduler } = await import('../public/scripts/extensions/in-chat-agents/message-refresh-scheduler.js');

describe('in-chat agent message refresh scheduler', () => {
    let chat;
    let refresh;
    let scheduler;

    beforeEach(() => {
        jest.useFakeTimers();
        chat = [{ mes: 'first' }, { mes: 'second' }, { mes: 'third' }];
        refresh = jest.fn(async () => {});
        scheduler = createMessageRefreshScheduler({ getMessage: index => chat[index], refresh });
    });

    afterEach(() => {
        scheduler.cancelAll();
        jest.useRealTimers();
    });

    test('refreshes after a zero-delay timer, not synchronously', async () => {
        scheduler.schedule(1, chat[1]);

        expect(refresh).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith(1, chat[1], { deferBackup: false, skipReloadFallback: false });
        expect(jest.getTimerCount()).toBe(0);
    });

    test('passes the options of the request to the refresh', async () => {
        scheduler.schedule(0, chat[0], { deferBackup: true, skipReloadFallback: true });

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledWith(0, chat[0], { deferBackup: true, skipReloadFallback: true });
    });

    test('coalesces requests for one message into one refresh that uses the latest deferBackup', async () => {
        scheduler.schedule(1, chat[1], { deferBackup: true });
        scheduler.schedule(1, chat[1], { deferBackup: false });
        scheduler.schedule(1, chat[1], { deferBackup: true });

        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith(1, chat[1], { deferBackup: true, skipReloadFallback: false });
    });

    test.each([
        { first: true, second: true, merged: true },
        { first: true, second: false, merged: false },
        { first: false, second: true, merged: false },
        { first: false, second: false, merged: false },
    ])('merges skipReloadFallback $first then $second into $merged', async ({ first, second, merged }) => {
        scheduler.schedule(2, chat[2], { skipReloadFallback: first });
        scheduler.schedule(2, chat[2], { skipReloadFallback: second });

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh.mock.calls[0][2].skipReloadFallback).toBe(merged);
    });

    test('keeps a full-reload request once any request of the burst asked for it', async () => {
        scheduler.schedule(0, chat[0], { skipReloadFallback: true });
        scheduler.schedule(0, chat[0], { skipReloadFallback: false });
        scheduler.schedule(0, chat[0], { skipReloadFallback: true });

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh.mock.calls[0][2].skipReloadFallback).toBe(false);
    });

    test('refreshes different messages separately, in the order they were scheduled', async () => {
        scheduler.schedule(2, chat[2]);
        scheduler.schedule(0, chat[0]);
        scheduler.schedule(1, chat[1]);

        expect(jest.getTimerCount()).toBe(3);

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh.mock.calls.map(([index]) => index)).toEqual([2, 0, 1]);
    });

    test('a replaced request does not leave its earlier timer behind', async () => {
        scheduler.schedule(0, chat[0]);
        scheduler.schedule(0, chat[0]);
        scheduler.schedule(0, chat[0]);

        expect(jest.getTimerCount()).toBe(1);
    });

    test('skips the refresh when the message at the index is not the one that was scheduled', async () => {
        const replacement = { mes: 'replaced' };
        scheduler.schedule(1, chat[1]);
        chat[1] = replacement;

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).not.toHaveBeenCalled();
    });

    test('skips the refresh when the message is gone', async () => {
        scheduler.schedule(2, chat[2]);
        chat.length = 1;

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).not.toHaveBeenCalled();
    });

    test('reads the live message when the timer fires, so the refresh gets the current object', async () => {
        const message = chat[1];
        scheduler.schedule(1, message);
        message.mes = 'edited after the request';

        await jest.advanceTimersByTimeAsync(0);

        expect(refresh.mock.calls[0][1]).toBe(message);
        expect(refresh.mock.calls[0][1].mes).toBe('edited after the request');
    });

    test('cancelAll stops every pending refresh', async () => {
        scheduler.schedule(0, chat[0]);
        scheduler.schedule(1, chat[1]);

        scheduler.cancelAll();

        expect(jest.getTimerCount()).toBe(0);
        await jest.advanceTimersByTimeAsync(10);
        expect(refresh).not.toHaveBeenCalled();
    });

    test('cancelAll forgets the merge state, so a later request starts fresh', async () => {
        scheduler.schedule(0, chat[0], { skipReloadFallback: false });
        scheduler.cancelAll();

        scheduler.schedule(0, chat[0], { skipReloadFallback: true });
        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh.mock.calls[0][2].skipReloadFallback).toBe(true);
    });

    test('a request made after the timer fired starts a new refresh with fresh options', async () => {
        scheduler.schedule(0, chat[0], { skipReloadFallback: false });
        await jest.advanceTimersByTimeAsync(0);

        scheduler.schedule(0, chat[0], { skipReloadFallback: true });
        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledTimes(2);
        expect(refresh.mock.calls[1][2].skipReloadFallback).toBe(true);
    });

    test('a request made from inside a refresh is kept for the next tick', async () => {
        refresh.mockImplementationOnce(async () => {
            scheduler.schedule(0, chat[0], { deferBackup: true });
        });

        scheduler.schedule(0, chat[0]);
        await jest.advanceTimersByTimeAsync(0);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(1);

        expect(refresh).toHaveBeenCalledTimes(2);
        expect(refresh.mock.calls[1][2].deferBackup).toBe(true);
    });

    test('a refresh that rejects is not caught, and later requests still run', async () => {
        const failure = new Error('refresh failed');
        const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
        refresh.mockRejectedValueOnce(failure);

        try {
            scheduler.schedule(0, chat[0]);
            const [timerCallback] = setTimeoutSpy.mock.calls[0];
            scheduler.cancelAll();

            // The scheduler adds no catch of its own: the timer callback rejects as the refresh did.
            scheduler.schedule(0, chat[0]);
            const [liveCallback] = setTimeoutSpy.mock.calls[1];
            scheduler.cancelAll();
            await expect(timerCallback()).rejects.toBe(failure);
            await expect(liveCallback()).resolves.toBeUndefined();
            expect(refresh).toHaveBeenCalledTimes(2);

            scheduler.schedule(0, chat[0]);
            await jest.advanceTimersByTimeAsync(0);
            expect(refresh).toHaveBeenCalledTimes(3);
        } finally {
            setTimeoutSpy.mockRestore();
        }
    });
});
