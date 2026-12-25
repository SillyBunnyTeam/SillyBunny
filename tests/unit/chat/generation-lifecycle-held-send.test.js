import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { createHeldSend } from '../../../public/scripts/generation-lifecycle/index.js';

describe('a press on Send that waits for the end of the last reply', () => {
    /** The state of the app that the press depends on. */
    let app;
    let heldSend;

    beforeEach(() => {
        jest.useFakeTimers();
        app = { isReady: false, isReplying: false, draft: 'Hello', chatLoads: 0 };
        heldSend = createHeldSend({
            isReplying: () => app.isReplying,
            getDraft: () => app.draft,
            watchChat: () => {
                const loads = app.chatLoads;
                return () => app.chatLoads !== loads;
            },
        });
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    /** Presses Send, and keeps the answer: undefined while the press waits. */
    function press() {
        const result = { answer: undefined };
        heldSend.waitUntil(() => app.isReady).then((answer) => { result.answer = answer; });
        return result;
    }

    const pass = ms => jest.advanceTimersByTimeAsync(ms);

    test('goes out when the app is ready, and not before', async () => {
        const first = press();
        await pass(5000);
        expect(first.answer).toBeUndefined();

        app.isReady = true;
        await pass(50);
        expect(first.answer).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('goes out once: a second press is ignored while the first one waits', async () => {
        const first = press();
        const second = press();
        await pass(0);
        expect(second.answer).toBe(false);

        app.isReady = true;
        await pass(50);
        expect(first.answer).toBe(true);
    });

    test('is ignored at once while a reply is being written', async () => {
        app.isReplying = true;
        const first = press();
        await pass(0);
        expect(first.answer).toBe(false);
    });

    test.each([
        ['a new reply starts', () => { app.isReplying = true; }],
        ['the text changes', () => { app.draft = 'Hello there'; }],
        ['another chat starts to load', () => { app.chatLoads++; }],
        ['it is dropped', () => { heldSend.drop(); }],
    ])('does not go out when %s, even if the app is ready right after', async (_, change) => {
        const first = press();
        await pass(100);
        change();
        app.isReady = true;
        await pass(50);
        expect(first.answer).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('is given up after a minute, so that it does not go out long after the press', async () => {
        const first = press();
        await pass(61_000);
        expect(first.answer).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('a dropped press leaves room for the next one', async () => {
        const dropped = press();
        heldSend.drop();
        const next = press();
        await pass(50);
        expect(dropped.answer).toBe(false);
        expect(next.answer).toBeUndefined();

        app.isReady = true;
        await pass(50);
        expect(next.answer).toBe(true);
    });
});
