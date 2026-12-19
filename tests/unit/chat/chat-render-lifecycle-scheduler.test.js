/* global globalThis */
import { afterEach, describe, expect, test } from '@jest/globals';

import {
    createFrameWriteScheduler,
    runSettledFrames,
    waitForNextFrame,
} from '../../../public/scripts/chat-render-lifecycle/scheduler.js';

function createFrameHarness() {
    let nextFrameId = 1;
    const frames = [];
    const cancelledFrameIds = [];

    return {
        frames,
        cancelledFrameIds,
        requestAnimationFrameRef: (callback) => {
            const frameId = nextFrameId++;
            frames.push({ frameId, callback });
            return frameId;
        },
        cancelAnimationFrameRef: frameId => cancelledFrameIds.push(frameId),
    };
}

describe('chat render lifecycle scheduler', () => {
    test('coalesces repeated frame write requests into the latest callback', () => {
        const harness = createFrameHarness();
        const scheduler = createFrameWriteScheduler(harness);
        const writes = [];

        scheduler.request(() => writes.push('first'));
        scheduler.request(() => writes.push('second'));
        scheduler.request(() => writes.push('third'));

        expect(harness.frames).toHaveLength(1);

        harness.frames[0].callback();

        expect(writes).toEqual(['third']);
    });

    test('cancels a queued frame write before it runs', () => {
        const harness = createFrameHarness();
        const scheduler = createFrameWriteScheduler(harness);
        const writes = [];

        scheduler.request(() => writes.push('first'));
        scheduler.cancel();
        harness.frames[0].callback();

        expect(writes).toEqual([]);
        expect(harness.cancelledFrameIds).toEqual([1]);
    });

    test('accepts a new frame write after the previous frame flushed', () => {
        const harness = createFrameHarness();
        const scheduler = createFrameWriteScheduler(harness);
        const writes = [];

        scheduler.request(() => writes.push('first'));
        harness.frames[0].callback();
        scheduler.request(() => writes.push('second'));
        harness.frames[1].callback();

        expect(writes).toEqual(['first', 'second']);
        expect(harness.frames.map(frame => frame.frameId)).toEqual([1, 2]);
    });

    test('runs settle work once per animation frame', async () => {
        const harness = createFrameHarness();
        const writes = [];
        const settling = runSettledFrames(() => writes.push(writes.length + 1), {
            frames: 3,
            requestAnimationFrameRef: harness.requestAnimationFrameRef,
        });

        expect(harness.frames).toHaveLength(1);
        harness.frames.shift().callback();
        await Promise.resolve();
        expect(writes).toEqual([1]);

        harness.frames.shift().callback();
        await Promise.resolve();
        expect(writes).toEqual([1, 2]);

        harness.frames.shift().callback();
        await settling;
        expect(writes).toEqual([1, 2, 3]);
    });
});

describe('waitForNextFrame', () => {
    const originalRequestAnimationFrame = globalThis.requestAnimationFrame;

    afterEach(() => {
        if (originalRequestAnimationFrame === undefined) {
            delete globalThis.requestAnimationFrame;
        } else {
            globalThis.requestAnimationFrame = originalRequestAnimationFrame;
        }
    });

    test('resolves with no value once the frame runs, and not before', async () => {
        const harness = createFrameHarness();
        globalThis.requestAnimationFrame = harness.requestAnimationFrameRef;
        let settled = false;
        const waiting = waitForNextFrame().then((value) => {
            settled = true;
            return value;
        });

        await Promise.resolve();
        expect(harness.frames).toHaveLength(1);
        expect(settled).toBe(false);

        harness.frames[0].callback(16);

        await expect(waiting).resolves.toBeUndefined();
        expect(settled).toBe(true);
    });

    test('asks for a new frame at every call, through the global installed at call time', async () => {
        const first = createFrameHarness();
        globalThis.requestAnimationFrame = first.requestAnimationFrameRef;
        const firstWait = waitForNextFrame();
        first.frames[0].callback();
        await firstWait;

        const second = createFrameHarness();
        globalThis.requestAnimationFrame = second.requestAnimationFrameRef;
        const secondWait = waitForNextFrame();

        expect(first.frames).toHaveLength(1);
        expect(second.frames).toHaveLength(1);

        second.frames[0].callback();
        await secondWait;
    });
});
