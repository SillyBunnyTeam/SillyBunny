import { describe, expect, jest, test } from '@jest/globals';

import { createBackSwipe } from '../../../public/scripts/sillybunny-editor/back-swipe.js';

const WIDTH = 390;

function track({ locks = true } = {}) {
    const calls = { onLock: jest.fn(() => locks), onMove: jest.fn(), onRelease: jest.fn() };
    return { calls, swipe: createBackSwipe({ getWidth: () => WIDTH, ...calls }) };
}

/** Moves a finger through [x, time] points at one height and lifts it at the last one. */
function release(points) {
    const { calls, swipe } = track();
    swipe.start(100, 300, 0);
    for (const [x, time] of points) swipe.move(x, 300, time);
    const [x, time] = points.at(-1);
    swipe.end(x, time);
    return calls.onRelease.mock.calls;
}

describe('the swipe back as points and times', () => {
    test('locks to the right after 16px, and the page starts to move from there', () => {
        const { calls, swipe } = track();
        swipe.start(100, 300, 0);
        swipe.move(115, 300, 20);
        expect(calls.onLock).not.toHaveBeenCalled();
        swipe.move(116, 300, 40);
        expect(calls.onMove).toHaveBeenLastCalledWith(0);
        swipe.move(190, 310, 60);
        expect(calls.onLock).toHaveBeenCalledTimes(1);
        expect(calls.onMove).toHaveBeenLastCalledWith(74);
        swipe.move(90, 310, 80);
        expect(calls.onMove).toHaveBeenLastCalledWith(0);
    });

    test.each([
        ['down', [[110, 340, 20]]],
        ['to the left', [[60, 300, 20]]],
        ['at half a right angle', [[130, 330, 20]]],
        ['after a rest, as in a long press', [[101, 300, 351], [160, 300, 370]]],
    ])('a finger that goes %s is not a swipe, whatever it does after that', (_, moves) => {
        const { calls, swipe } = track();
        swipe.start(100, 300, 0);
        for (const move of moves) swipe.move(...move);
        swipe.move(300, 300, 900);
        swipe.end(300, 920);
        swipe.cancel();
        expect(calls.onMove).not.toHaveBeenCalled();
        expect(calls.onRelease).not.toHaveBeenCalled();
    });

    test('a touch that belongs to something else is asked about once', () => {
        const { calls, swipe } = track({ locks: false });
        swipe.start(100, 300, 0);
        swipe.move(140, 300, 20);
        swipe.move(240, 300, 40);
        swipe.end(240, 60);
        expect(calls.onLock).toHaveBeenCalledTimes(1);
        expect(calls.onRelease).not.toHaveBeenCalled();
    });

    test('a cancelled swipe is released once and does not go back, however far it was', () => {
        const { calls, swipe } = track();
        swipe.start(100, 300, 0);
        swipe.move(380, 300, 20);
        swipe.cancel();
        swipe.cancel();
        swipe.end(390, 40);
        expect(calls.onRelease.mock.calls).toEqual([[false]]);
    });

    test.each([
        ['a long way, and at rest', [[180, 100], [250, 200], [250, 600]], true],
        ['a flick that a busy page gets as one move', [[170, 90]], true],
        ['a short way in one move, but slowly', [[170, 340]], false],
        ['a long way, but thrown back to the left', [[180, 100], [330, 200], [260, 240]], false],
        ['a short way, and slow', [[130, 100], [160, 300], [190, 600]], false],
        ['a short way, and quick', [[130, 30], [160, 50], [180, 65]], true],
        ['a short way, quick at first and then at rest', [[130, 30], [160, 50], [180, 65], [180, 400]], false],
        ['a twitch', [[120, 5], [130, 8]], false],
    ])('%s', (_, points, goesBack) => {
        expect(release(points)).toEqual([[goesBack]]);
    });
});
