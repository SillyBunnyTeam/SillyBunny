/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { createChatScrollGuard } from '../../../public/scripts/chat-render-lifecycle/index.js';

const FRAME_MS = 16;
const MANUAL_SCROLL_MS = 1400;
const VIEWPORT_SUPPRESS_MS = 500;
const BOTTOM_PIN_MS = 1500;
const SEND_IMMUNITY_MS = 1500;
const SEND_SETTLE_MS = 200;
const STREAM_INTERVAL_MS = 750;
const TAP_GRACE_MS = 400;
const LOAD_SETTLE_DELAYS_MS = [80, 250, 400, 900, 1600, 2400];
const LOAD_LOCK_MS = 2650;
const START_TIME = 1_000_000;

let originalMatchMedia;
let originalRequestAnimationFrame;
let frameRequests;

beforeEach(() => {
    jest.useFakeTimers({ now: START_TIME });
    originalMatchMedia = window.matchMedia;
    window.matchMedia = () => ({ matches: false });
    originalRequestAnimationFrame = window.requestAnimationFrame;
    const fakeRequestAnimationFrame = window.requestAnimationFrame;
    frameRequests = [];
    window.requestAnimationFrame = (callback) => {
        frameRequests.push(Date.now());
        return fakeRequestAnimationFrame.call(window, callback);
    };
});

afterEach(() => {
    document.body.innerHTML = '';
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.matchMedia = originalMatchMedia;
    jest.restoreAllMocks();
    jest.useRealTimers();
});

/**
 * A guard over a stub chat element and recording sinks. `distanceFromBottom` is how far the view is above the end.
 */
function createHarness({ mobile = true, distanceFromBottom = 0, autoScroll = true, waifuMode = false, moveOnWrite = true, viewportLifecycle = false, attach = true } = {}) {
    const geometry = { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - distanceFromBottom };
    const chat = document.createElement('div');
    chat.id = 'chat';
    for (const property of ['scrollHeight', 'clientHeight', 'scrollTop']) {
        Object.defineProperty(chat, property, {
            configurable: true,
            get: () => geometry[property],
            set: (value) => { geometry[property] = value; },
        });
    }
    document.body.innerHTML = '';
    document.body.append(chat);
    const settings = { auto_scroll_chat_to_bottom: autoScroll, waifuMode };
    const bottomWrites = [];
    const framedRequests = [];
    const viewport = { lifecycle: viewportLifecycle };
    const layout = { mobile };
    const guardRef = { current: null };
    const onChatScroll = jest.fn();
    const guard = createChatScrollGuard({
        getChatElement: () => chat,
        isMobile: () => layout.mobile,
        getSettings: () => settings,
        scrollToBottom: (options) => {
            bottomWrites.push({ at: Date.now(), behavior: options?.behavior ?? 'auto' });
            if (moveOnWrite) {
                chat.scrollTop = chat.scrollHeight - chat.clientHeight;
            }
            guardRef.current?.recordBottomPin(chat.scrollTop);
        },
        scrollChatToBottom: (options) => {
            framedRequests.push({ at: Date.now(), options });
        },
        isViewportLifecycleEnabled: () => viewport.lifecycle,
        onChatScroll,
    });
    guardRef.current = guard;
    if (attach) {
        guard.attach();
    }
    const fire = (type) => chat.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
    const touch = {
        start: () => fire('touchstart'),
        move: () => fire('touchmove'),
        end: () => fire('touchend'),
        cancel: () => fire('touchcancel'),
        wheel: () => fire('wheel'),
        pointerUp: () => fire('pointerup'),
        scroll: () => fire('scroll'),
    };
    // A scroll event from far above the bottom locks the view unless an immunity window is open. Both probes leave the view where it was.
    const probeScroll = () => {
        const saved = chat.scrollTop;
        chat.scrollTop = 0;
        touch.scroll();
        chat.scrollTop = saved;
    };
    const lockView = () => {
        probeScroll();
        return guard.isViewLocked();
    };
    // The guard keeps the immunity expiry private, so probe the clock until the view locks.
    const immuneFor = (limit = 5000) => {
        let elapsed = 0;
        while (elapsed < limit) {
            probeScroll();
            if (guard.isViewLocked()) {
                return elapsed;
            }
            advance(1);
            elapsed += 1;
        }
        return elapsed;
    };

    return {
        guard,
        chat,
        settings,
        viewport,
        bottomWrites,
        framedRequests,
        moveView: (distance) => { chat.scrollTop = 1500 - distance; },
        onChatScroll,
        layout,
        touch,
        lockView,
        immuneFor,
    };
}

const advance = (ms) => jest.advanceTimersByTime(ms);

/** One chunk of a stream on a phone layout, followed from the start to the end of the chunk. */
const streamTick = (guard, { isFinal } = {}) => guard.streamProgress({ isImpersonate: false, reducesWork: false, isFinal })();

/** Milliseconds from now until `isActive` turns false, found by stepping the fake clock. */
const millisecondsWhile = (isActive, limit = 5000) => {
    let elapsed = 0;
    while (isActive() && elapsed < limit) {
        advance(1);
        elapsed += 1;
    }
    return elapsed;
};

describe('chat scroll guard: manual scroll on a mobile layout', () => {
    test('a touch suppresses auto scroll wherever the view is, until 1400 ms after the release', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });

        touch.start();
        advance(5000);
        expect(guard.isManualScrollActive()).toBe(true);
        expect(guard.isAutoScrollSuppressed()).toBe(true);

        touch.end();
        advance(MANUAL_SCROLL_MS - 1);
        expect(guard.isManualScrollActive()).toBe(true);
        expect(guard.isAutoScrollSuppressed()).toBe(true);

        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.isAutoScrollSuppressed()).toBe(false);
    });

    test.each([
        { distance: 24, suppressed: false },
        { distance: 25, suppressed: true },
    ])('after a release, a view $distance px above the bottom is suppressed: $suppressed', ({ distance, suppressed }) => {
        const { guard } = createHarness({ distanceFromBottom: distance });

        guard.inlineEditOpened();

        expect(guard.isAutoScrollSuppressed()).toBe(suppressed);
        expect(guard.isManualScrollActive()).toBe(true);
    });

    test('a second mark moves the end of the window to 1400 ms after itself', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        guard.inlineEditOpened();
        advance(1000);
        guard.inlineEditOpened();
        advance(MANUAL_SCROLL_MS - 1);

        expect(guard.isManualScrollActive()).toBe(true);
        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a touch move, a wheel and a touch start each open the 1400 ms window', () => {
        for (const gesture of ['start', 'move', 'wheel']) {
            const { guard, touch } = createHarness({ distanceFromBottom: 400 });
            touch[gesture]();
            if (gesture === 'start') {
                touch.end();
            }
            advance(MANUAL_SCROLL_MS - 1);
            expect(guard.isManualScrollActive()).toBe(true);
            advance(1);
            expect(guard.isManualScrollActive()).toBe(false);
        }
    });

    test('a mark closes the bottom pin window', () => {
        const { guard, moveView } = createHarness();
        guard.regenerateStarted();
        moveView(400);
        expect(guard.shouldFollowOnMobile()).toBe(true);

        guard.inlineEditOpened();

        expect(guard.isAutoScrollSuppressed()).toBe(true);
    });

    test('a mark closes the streaming pin that was queued', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);

        guard.inlineEditOpened();
        advance(2000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a mark ends the send immunity', () => {
        const { guard, moveView, immuneFor } = createHarness();
        guard.userSentMessage();
        moveView(400);

        guard.inlineEditOpened();
        advance(MANUAL_SCROLL_MS);

        expect(immuneFor()).toBe(0);
    });

    test('the inline edit counts as a manual scroll', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        guard.inlineEditOpened();

        expect(guard.isManualScrollActive()).toBe(true);
        advance(MANUAL_SCROLL_MS);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a desktop layout ignores marks', () => {
        const { guard, touch } = createHarness({ mobile: false, distanceFromBottom: 400 });

        touch.start();
        touch.end();
        guard.inlineEditOpened();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.isAutoScrollSuppressed()).toBe(false);
    });

    test('a touch that ends after the layout turned to desktop does not leave the touch flag set', () => {
        const { guard, touch, layout } = createHarness({ distanceFromBottom: 400 });
        touch.start();
        layout.mobile = false;

        touch.end();
        layout.mobile = true;
        advance(MANUAL_SCROLL_MS);

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a manual scroll that began on a mobile layout counts for nothing once the layout is desktop', () => {
        const { guard, touch, layout } = createHarness({ distanceFromBottom: 400 });
        touch.start();
        expect(guard.isManualScrollActive()).toBe(true);
        expect(guard.isAutoScrollSuppressed()).toBe(true);

        layout.mobile = false;

        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.isAutoScrollSuppressed()).toBe(false);
    });

    test('a touch release on a mobile layout opens the 1400 ms window', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });

        touch.end();

        expect(millisecondsWhile(() => guard.isManualScrollActive())).toBe(MANUAL_SCROLL_MS);
    });
});

/**
 * Replaces `window.visualViewport` with a stub that keeps its listeners, so that a test can fire viewport events.
 */
function installViewportStub() {
    const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const listeners = { scroll: new Set(), resize: new Set() };
    const visualViewport = {
        height: 700,
        offsetTop: 0,
        addEventListener: jest.fn((type, listener) => listeners[type]?.add(listener)),
        removeEventListener: jest.fn((type, listener) => listeners[type]?.delete(listener)),
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });

    return {
        listeners,
        visualViewport,
        count: () => listeners.resize.size + listeners.scroll.size,
        fire(type) {
            for (const listener of [...listeners[type]]) {
                listener({ type });
            }
        },
        restore() {
            if (original) {
                Object.defineProperty(window, 'visualViewport', original);
            } else {
                delete window.visualViewport;
            }
        },
    };
}

describe('chat scroll guard: viewport scroll handler and chat clear', () => {
    let viewportStub;

    beforeEach(() => {
        viewportStub = installViewportStub();
    });

    afterEach(() => {
        viewportStub.restore();
    });

    // With the lifecycle off, the handler is bound straight to the viewport events, so a test sees every call at once.
    const createHandlerHarness = (options) => createHarness({ distanceFromBottom: 400, viewportLifecycle: false, ...options });

    test('does nothing while no manual scroll is active', () => {
        const { guard } = createHandlerHarness();

        viewportStub.fire('resize');
        viewportStub.fire('scroll');

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('holds an active suppression for 500 ms from the event', () => {
        const { guard } = createHandlerHarness();
        guard.inlineEditOpened();
        advance(1300);

        viewportStub.fire('resize');

        expect(millisecondsWhile(() => guard.isManualScrollActive())).toBe(VIEWPORT_SUPPRESS_MS);
    });

    test('never shortens a suppression that has more than 500 ms left', () => {
        const { guard } = createHandlerHarness();
        guard.inlineEditOpened();
        advance(100);

        viewportStub.fire('scroll');

        expect(millisecondsWhile(() => guard.isManualScrollActive())).toBe(MANUAL_SCROLL_MS - 100);
    });

    test('does not start a new suppression after the old one ended', () => {
        const { guard } = createHandlerHarness();
        guard.inlineEditOpened();
        advance(MANUAL_SCROLL_MS);

        viewportStub.fire('resize');

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a chat clear ends a touch and the manual-scroll window', () => {
        const { guard, touch } = createHandlerHarness();
        touch.start();

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a chat clear closes the bottom pin window', () => {
        const { guard, moveView } = createHandlerHarness({ distanceFromBottom: 0 });
        expect(guard.regenerateStarted()).toBe(true);
        moveView(400);
        expect(guard.shouldFollowOnMobile()).toBe(true);

        guard.chatCleared();

        expect(guard.shouldFollowOnMobile()).toBe(false);
    });

    test('a chat clear cancels a queued frame pin before the next animation frame runs', () => {
        const { guard, bottomWrites } = createHandlerHarness({ distanceFromBottom: 0 });
        guard.followBottom({ immediate: false, waitForFrame: true, settle: false });

        guard.chatCleared();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
    });

    test('a chat clear drops the settle of a queued final streaming pin', () => {
        const { guard, bottomWrites } = createHandlerHarness({ distanceFromBottom: 0 });
        streamTick(guard, { isFinal: true });

        guard.chatCleared();
        advance(FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(0);

        streamTick(guard);
        advance(FRAME_MS);
        expect(bottomWrites.map(write => write.behavior)).toEqual(['smooth']);
        advance(SEND_SETTLE_MS * 2);
        expect(bottomWrites).toHaveLength(1);
    });
});

describe('chat scroll guard: bottom pin window and the follow decision', () => {
    /** The view is moved above the bottom, so only an open pin window makes the follow decision true. */
    const pinWindowFor = (guard, moveView) => {
        moveView(400);
        return millisecondsWhile(() => guard.shouldFollowOnMobile());
    };

    test('a regenerate opens a 1500 ms window when the view is near the bottom', () => {
        const { guard, moveView } = createHarness();

        expect(guard.regenerateStarted()).toBe(true);

        expect(pinWindowFor(guard, moveView)).toBe(BOTTOM_PIN_MS);
    });

    test('a regenerate opens no window when the view is above the bottom', () => {
        const { guard, moveView } = createHarness({ distanceFromBottom: 400 });

        expect(guard.regenerateStarted()).toBe(false);

        expect(pinWindowFor(guard, moveView)).toBe(0);
    });

    test('a regenerate opens no window on a desktop layout', () => {
        const { guard, moveView, layout } = createHarness({ mobile: false });

        expect(guard.regenerateStarted()).toBe(false);

        layout.mobile = true;
        expect(pinWindowFor(guard, moveView)).toBe(0);
    });

    test('a regenerate opens no window while a finger is down', () => {
        const { guard, touch } = createHarness();
        touch.start();

        expect(guard.regenerateStarted()).toBe(false);
    });

    test('a second window request moves the end of the window to 1500 ms after itself', () => {
        const { guard, moveView } = createHarness();
        guard.regenerateStarted();
        advance(100);

        guard.regenerateStarted();

        expect(pinWindowFor(guard, moveView)).toBe(BOTTOM_PIN_MS);
    });

    test('a shorter window request after a longer one keeps the longer one', () => {
        const { guard, moveView } = createHarness({ distanceFromBottom: 400, moveOnWrite: false });
        guard.chatLoaded();

        moveView(0);
        advance(100);
        expect(guard.regenerateStarted()).toBe(true);

        expect(pinWindowFor(guard, moveView)).toBe(LOAD_LOCK_MS + SEND_SETTLE_MS - 100);
    });

    test('an open window lifts the suppression of a manual scroll that has not ended', () => {
        const { guard, touch, moveView } = createHarness();
        touch.start();
        touch.end();
        advance(1000);
        expect(guard.regenerateStarted()).toBe(true);
        moveView(400);

        advance(MANUAL_SCROLL_MS - 1000 - 1);

        expect(guard.isManualScrollActive()).toBe(true);
        expect(guard.isAutoScrollSuppressed()).toBe(false);
    });

    test('the follow decision needs the setting, a mobile layout and no manual scroll', () => {
        const near = createHarness();
        expect(near.guard.shouldFollowOnMobile()).toBe(true);

        const off = createHarness({ autoScroll: false });
        expect(off.guard.shouldFollowOnMobile()).toBe(false);

        const desktop = createHarness({ mobile: false });
        expect(desktop.guard.shouldFollowOnMobile()).toBe(false);

        const manual = createHarness();
        manual.touch.start();
        expect(manual.guard.shouldFollowOnMobile()).toBe(false);
    });

    test('above the bottom, the follow decision is false without a window', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        expect(guard.shouldFollowOnMobile()).toBe(false);
    });
});

describe('chat scroll guard: following the bottom on mobile', () => {
    test('writes at once, at the next frame and again after 200 ms while the pin window is open', () => {
        const { guard, bottomWrites } = createHarness();

        guard.followBottom({ settle: true });
        expect(bottomWrites).toHaveLength(1);

        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(2);

        advance(SEND_SETTLE_MS - FRAME_MS - 1);
        expect(bottomWrites).toHaveLength(2);
        advance(1);
        expect(bottomWrites).toHaveLength(3);
        expect(bottomWrites[2].at).toBe(START_TIME + SEND_SETTLE_MS);
    });

    test('the 200 ms write is skipped when a touch closed the pin window first', () => {
        const { guard, bottomWrites, touch } = createHarness();
        guard.followBottom({ settle: true });
        advance(FRAME_MS);

        touch.start();
        advance(SEND_SETTLE_MS);

        expect(bottomWrites).toHaveLength(2);
    });

    test.each([
        ['chatCleared', ({ guard }) => guard.chatCleared()],
        ['touch', ({ touch }) => { touch.start(); touch.end(); }],
    ])('queued frame and settle writes are skipped after %s even when a new pin window opens', (_label, invalidate) => {
        const { guard, bottomWrites, touch } = createHarness();
        guard.followBottom({ immediate: false, waitForFrame: true, settle: true });

        invalidate({ guard, touch });
        expect(guard.regenerateStarted()).toBe(true);
        advance(FRAME_MS);
        advance(SEND_SETTLE_MS);

        expect(jest.getTimerCount()).toBe(0);
        expect(bottomWrites).toEqual([]);
    });

    test('queued frame and settle writes are skipped if the pin window already expired before they run', () => {
        const { guard, bottomWrites } = createHarness();
        guard.followBottom({ immediate: false, waitForFrame: true, settle: true });

        jest.setSystemTime(START_TIME + BOTTOM_PIN_MS + 1);
        advance(SEND_SETTLE_MS);

        expect(jest.getTimerCount()).toBe(0);
        expect(bottomWrites).toEqual([]);
    });

    test('the options choose the writes and pass the scroll behavior on', () => {
        const { guard, bottomWrites } = createHarness();

        guard.followBottom({ waitForFrame: false, immediate: false, behavior: 'smooth' });
        advance(1000);
        expect(bottomWrites).toHaveLength(0);

        guard.followBottom({ waitForFrame: false, behavior: 'smooth' });
        expect(bottomWrites).toEqual([{ at: START_TIME + 1000, behavior: 'smooth' }]);
    });

    test('opens a 1500 ms pin window', () => {
        const { guard, moveView } = createHarness({ distanceFromBottom: 400, moveOnWrite: false });

        guard.followBottom({ waitForFrame: false });

        moveView(400);
        expect(millisecondsWhile(() => guard.shouldFollowOnMobile())).toBe(BOTTOM_PIN_MS);
    });

    test('clears the scroll lock', () => {
        const { guard, lockView } = createHarness({ moveOnWrite: false });
        expect(lockView()).toBe(true);

        guard.followBottom({ waitForFrame: false });

        expect(guard.isViewLocked()).toBe(false);
    });

    test('ends a manual-scroll window', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        guard.inlineEditOpened();

        guard.followBottom({ waitForFrame: false });

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('grants 1500 ms of immunity against a lock from a scroll event', () => {
        const { guard, immuneFor } = createHarness({ moveOnWrite: false, distanceFromBottom: 400 });

        guard.followBottom({ waitForFrame: false });

        expect(immuneFor()).toBe(SEND_IMMUNITY_MS);
    });

    test('does nothing on a desktop layout', () => {
        const { guard, bottomWrites, layout, moveView } = createHarness({ mobile: false });

        guard.followBottom({ settle: true });
        advance(1000);

        expect(bottomWrites).toHaveLength(0);
        layout.mobile = true;
        moveView(400);
        expect(guard.shouldFollowOnMobile()).toBe(false);
    });
});

describe('chat scroll guard: streaming pin on mobile', () => {
    test('the first tick pins at the next frame, with smooth scrolling', () => {
        const { guard, bottomWrites } = createHarness();

        streamTick(guard);
        expect(frameRequests).toEqual([START_TIME]);
        expect(bottomWrites).toHaveLength(0);

        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(1);
        expect(bottomWrites[0].behavior).toBe('smooth');
    });

    test('a tick inside 750 ms waits for a timer that fires 750 ms after the last pin and then asks for a frame', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        const firstPinAt = bottomWrites[0].at;
        advance(20);
        frameRequests.length = 0;

        streamTick(guard);
        expect(frameRequests).toEqual([]);

        advance(firstPinAt + STREAM_INTERVAL_MS - Date.now() - 1);
        expect(frameRequests).toEqual([]);
        advance(1);
        expect(frameRequests).toEqual([firstPinAt + STREAM_INTERVAL_MS]);
        expect(bottomWrites).toHaveLength(1);

        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(2);
    });

    test.each([
        { elapsed: STREAM_INTERVAL_MS - 1, deferred: true },
        { elapsed: STREAM_INTERVAL_MS, deferred: false },
    ])('a tick $elapsed ms after the last pin is deferred: $deferred', ({ elapsed, deferred }) => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        const lastPinAt = bottomWrites[0].at;
        advance(elapsed - (Date.now() - lastPinAt));
        frameRequests.length = 0;

        streamTick(guard);

        expect(frameRequests).toHaveLength(deferred ? 0 : 1);

        advance(FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(2);
    });

    test('two deferred ticks queue one pin', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        streamTick(guard);
        streamTick(guard);

        advance(STREAM_INTERVAL_MS + FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(2);
    });

    test('the final tick drops the deferred pin, pins at the next frame with auto behavior and settles after 200 ms', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        streamTick(guard);
        bottomWrites.length = 0;

        streamTick(guard, { isFinal: true });
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
        advance(SEND_SETTLE_MS - 1);
        expect(bottomWrites).toHaveLength(1);
        advance(1);
        expect(bottomWrites).toHaveLength(2);

        advance(2000);
        expect(bottomWrites).toHaveLength(2);
    });

    test('a final tick keeps its settle when an intermediate tick follows in the same frame', () => {
        const { guard, bottomWrites } = createHarness();

        streamTick(guard, { isFinal: true });
        streamTick(guard);
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
        advance(SEND_SETTLE_MS);
        expect(bottomWrites).toHaveLength(2);
    });

    test('the settle of a final tick does not carry over to the next intermediate tick', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard, { isFinal: true });
        advance(FRAME_MS + SEND_SETTLE_MS);
        advance(2000);
        bottomWrites.length = 0;

        streamTick(guard);
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['smooth']);
        advance(SEND_SETTLE_MS * 2);
        expect(bottomWrites).toHaveLength(1);
    });

    test('a deferred tick can be deferred after a final tick dropped the earlier timer', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        streamTick(guard);
        streamTick(guard, { isFinal: true });
        advance(FRAME_MS * 2 + SEND_SETTLE_MS + 100);
        const writesBefore = bottomWrites.length;
        frameRequests.length = 0;

        streamTick(guard);
        expect(frameRequests).toEqual([]);
        advance(STREAM_INTERVAL_MS + FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(writesBefore + 1);
    });

    test('a deferred tick can be deferred again after its timer has fired', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        streamTick(guard);
        advance(STREAM_INTERVAL_MS + FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(2);
        frameRequests.length = 0;

        streamTick(guard);
        expect(frameRequests).toEqual([]);
        advance(STREAM_INTERVAL_MS + FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(3);
    });

    test('an intermediate tick that a final tick overtakes in the same frame is pinned once, with auto behavior', () => {
        const { guard, bottomWrites } = createHarness();

        streamTick(guard);
        streamTick(guard, { isFinal: true });
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
    });

    test('an Android user agent pins intermediate ticks without smooth scrolling', () => {
        jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36');
        const { guard, bottomWrites } = createHarness();

        streamTick(guard);
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
    });

    test('a touch cancels the pending pin', () => {
        const { guard, bottomWrites, touch } = createHarness();
        streamTick(guard);

        touch.start();
        advance(2000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a chat clear cancels a queued pin frame, which would otherwise write near the bottom', () => {
        const { guard, bottomWrites } = createHarness();
        streamTick(guard);

        guard.chatCleared();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a touch cancels the deferred timer', () => {
        const { guard, bottomWrites, touch } = createHarness();
        streamTick(guard);
        advance(FRAME_MS);
        streamTick(guard);

        touch.start();
        advance(2000);

        expect(bottomWrites).toHaveLength(1);
    });

    test('the frame drops the pin when the follow decision turned false in the meantime', () => {
        const { guard, bottomWrites, settings } = createHarness();
        streamTick(guard);

        settings.auto_scroll_chat_to_bottom = false;
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(0);
        settings.auto_scroll_chat_to_bottom = true;
        frameRequests.length = 0;
        streamTick(guard);
        expect(frameRequests).toEqual([Date.now()]);
        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(1);
    });

    test('never uses the stream pin on a desktop layout', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });

        streamTick(guard);
        streamTick(guard, { isFinal: true });
        advance(2000);

        expect(bottomWrites).toHaveLength(0);
        expect(frameRequests).toEqual([]);
    });
});

describe('chat scroll guard: chat load lock', () => {
    test('a load start clears the scroll lock', () => {
        const { guard, lockView } = createHarness({ mobile: false, moveOnWrite: false });
        expect(lockView()).toBe(true);

        guard.chatLoadStarted();

        expect(guard.isViewLocked()).toBe(false);
    });

    test('a scroll event keeps pinning until the lock ends at 2650 ms, and not after', () => {
        const { guard, bottomWrites, chat, touch } = createHarness({ mobile: false });
        guard.chatLoadStarted();

        for (const [elapsed, pinned] of [[LOAD_LOCK_MS - 1, true], [LOAD_LOCK_MS, false]]) {
            advance(elapsed - (Date.now() - START_TIME));
            chat.scrollHeight += 600;
            bottomWrites.length = 0;
            touch.scroll();
            expect(bottomWrites.length > 0).toBe(pinned);
        }
    });

    test('a started lock pins at once and a later start never shortens it', () => {
        const { guard, bottomWrites, chat, touch } = createHarness({ mobile: false });

        guard.chatLoadStarted();
        expect(bottomWrites).toHaveLength(1);

        advance(100);
        guard.chatLoadStarted({ durationMs: 10 });
        advance(LOAD_LOCK_MS - 100 - 1);
        chat.scrollHeight += 600;
        bottomWrites.length = 0;
        touch.scroll();
        expect(bottomWrites.length).toBeGreaterThan(0);
    });

    test('a later start with a longer duration extends the lock from itself', () => {
        const { guard, bottomWrites, chat, touch } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        advance(100);
        guard.chatLoadStarted({ durationMs: 5000 });

        advance(4999);
        chat.scrollHeight += 600;
        bottomWrites.length = 0;
        touch.scroll();
        expect(bottomWrites.length).toBeGreaterThan(0);

        advance(1);
        chat.scrollHeight += 600;
        bottomWrites.length = 0;
        touch.scroll();
        expect(bottomWrites).toHaveLength(0);
    });

    test('clearing the lock stops the queued settle frame and the later settle timers', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(LOAD_SETTLE_DELAYS_MS[0]);
        bottomWrites.length = 0;

        guard.clearLoadLock();
        advance(FRAME_MS * 2);
        advance(5000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('clearing the lock ends the immunity of the load', () => {
        const { guard, immuneFor } = createHarness({ mobile: false, moveOnWrite: false, distanceFromBottom: 400 });
        guard.chatLoadStarted();

        guard.clearLoadLock();

        expect(immuneFor()).toBe(0);
    });

    test('a frame queued by a cleared lock does not pin for the next lock', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(LOAD_SETTLE_DELAYS_MS[0]);
        guard.clearLoadLock();
        guard.chatLoadStarted({ durationMs: 5000 });
        bottomWrites.length = 0;

        advance(FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a scroll event with no lock leaves the view alone', () => {
        const { bottomWrites, chat, touch } = createHarness({ mobile: false });
        chat.scrollHeight += 600;

        touch.scroll();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a scroll event inside the lock pins a view that sits at or below the last pin, and clears the lock for a view above it', () => {
        const { guard, bottomWrites, chat, touch } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        bottomWrites.length = 0;
        chat.scrollHeight += 600;

        touch.scroll();
        expect(bottomWrites).toHaveLength(1);

        chat.scrollTop -= 700;
        bottomWrites.length = 0;
        touch.scroll();
        expect(bottomWrites).toHaveLength(0);

        chat.scrollHeight += 600;
        touch.scroll();
        advance(FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(0);
    });

    test('a scroll event that pins inside the lock clears the scroll lock', () => {
        const { guard, chat, settings, touch } = createHarness({ mobile: false, moveOnWrite: false });
        guard.chatLoadStarted();
        settings.waifuMode = true;
        touch.scroll();
        expect(guard.isViewLocked()).toBe(true);
        chat.scrollHeight += 600;

        touch.scroll();

        expect(guard.isViewLocked()).toBe(false);
    });

    test('a loaded chat forces a bottom scroll and pins at the frame', () => {
        const { guard, bottomWrites, framedRequests } = createHarness({ mobile: false, distanceFromBottom: 400 });

        guard.chatLoaded();

        expect(framedRequests).toEqual([{ at: START_TIME, options: { force: true } }]);
        expect(bottomWrites).toHaveLength(1);
        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(2);
    });

    test.each(LOAD_SETTLE_DELAYS_MS)('a loaded chat asks for a load pin frame exactly %i ms after the load', (delayMs) => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(FRAME_MS);
        frameRequests.length = 0;
        bottomWrites.length = 0;

        advance(delayMs - FRAME_MS - 1);
        expect(frameRequests.filter(at => at === START_TIME + delayMs - 1)).toEqual([]);
        advance(1);
        expect(frameRequests).toContain(START_TIME + delayMs);
        advance(FRAME_MS);
        expect(bottomWrites.length).toBeGreaterThan(0);
    });

    test('the settle timers are not cancelled and do nothing once the lock is gone', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(LOAD_LOCK_MS - 1);
        guard.clearLoadLock();
        bottomWrites.length = 0;

        advance(5000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('on a mobile layout a loaded chat clears the manual window and opens a pin window as long as the lock plus 200 ms', () => {
        const { guard, moveView } = createHarness({ distanceFromBottom: 400, moveOnWrite: false });
        guard.inlineEditOpened();

        guard.chatLoaded();

        expect(guard.isManualScrollActive()).toBe(false);
        moveView(400);
        expect(millisecondsWhile(() => guard.shouldFollowOnMobile())).toBe(LOAD_LOCK_MS + SEND_SETTLE_MS);
    });

    test('on a desktop layout a loaded chat opens no pin window', () => {
        const { guard, layout, moveView } = createHarness({ mobile: false });

        guard.chatLoaded();

        layout.mobile = true;
        moveView(400);
        expect(guard.shouldFollowOnMobile()).toBe(false);
    });
});

describe('chat scroll guard: send and growth', () => {
    test('on mobile a send clears the scroll lock and asks for a framed scroll', () => {
        const { guard, framedRequests, lockView } = createHarness({ moveOnWrite: false });
        expect(lockView()).toBe(true);

        guard.userSentMessage();

        expect(guard.isViewLocked()).toBe(false);
        expect(framedRequests).toEqual([{ at: START_TIME, options: { waitForFrame: true } }]);
    });

    test('on mobile a send grants 1500 ms of immunity', () => {
        const { guard, immuneFor } = createHarness({ moveOnWrite: false, distanceFromBottom: 400 });

        guard.userSentMessage();

        expect(immuneFor()).toBe(SEND_IMMUNITY_MS);
    });

    test('with settle, the mobile send scrolls again after 200 ms while the immunity lasts and clears a scroll lock that waifu mode set meanwhile', () => {
        const { guard, framedRequests, settings, touch } = createHarness();
        guard.userSentMessage({ settle: true });
        advance(100);
        settings.waifuMode = true;
        touch.scroll();
        expect(guard.isViewLocked()).toBe(true);
        advance(SEND_SETTLE_MS - 100 - 1);
        expect(framedRequests).toHaveLength(1);

        advance(1);

        expect(framedRequests).toHaveLength(2);
        expect(framedRequests[1]).toEqual({ at: START_TIME + SEND_SETTLE_MS, options: { waitForFrame: true } });
        expect(guard.isViewLocked()).toBe(false);
    });

    test('with settle, a touch before 200 ms cancels the second scroll on mobile', () => {
        const { guard, framedRequests, touch } = createHarness();
        guard.userSentMessage({ settle: true });

        touch.start();
        advance(SEND_SETTLE_MS);

        expect(framedRequests).toHaveLength(1);
    });

    test('without settle, a send scrolls once', () => {
        const { guard, framedRequests } = createHarness();

        guard.userSentMessage();
        advance(1000);

        expect(framedRequests).toHaveLength(1);
    });

    test('on a desktop layout a send leaves the scroll lock alone and scrolls again after 200 ms', () => {
        const { guard, framedRequests, lockView } = createHarness({ mobile: false, moveOnWrite: false });
        expect(lockView()).toBe(true);

        guard.userSentMessage({ settle: true });
        advance(SEND_SETTLE_MS);

        expect(framedRequests).toHaveLength(2);
        expect(guard.isViewLocked()).toBe(true);
    });

    test('on a desktop layout a send grants no immunity', () => {
        const { guard, immuneFor } = createHarness({ mobile: false, moveOnWrite: false, distanceFromBottom: 400 });

        guard.userSentMessage();

        expect(immuneFor()).toBe(0);
    });

    test('a growing message at the bottom clears the scroll lock and grants the mobile immunity', () => {
        const { guard, lockView, immuneFor } = createHarness({ moveOnWrite: false, distanceFromBottom: 400 });
        expect(lockView()).toBe(true);

        guard.messageGrowing();

        expect(guard.isViewLocked()).toBe(false);
        expect(immuneFor()).toBe(SEND_IMMUNITY_MS);
    });

    test('a growing message on a desktop layout changes nothing', () => {
        const { guard, lockView, immuneFor } = createHarness({ mobile: false, moveOnWrite: false, distanceFromBottom: 400 });
        expect(lockView()).toBe(true);

        guard.messageGrowing();

        expect(guard.isViewLocked()).toBe(true);
        expect(immuneFor()).toBe(0);
    });
});

describe('chat scroll guard: instances', () => {
    test('a lock on one guard does not lock the view of a second guard', () => {
        const { guard, chat, lockView } = createHarness({ mobile: false, moveOnWrite: false, distanceFromBottom: 400 });
        const second = createChatScrollGuard({ getChatElement: () => chat, isMobile: () => false });

        expect(lockView()).toBe(true);

        expect(second.isViewLocked()).toBe(false);
        expect(guard.isViewLocked()).toBe(true);
    });
});

describe('chat scroll guard: the follow decision of a stream chunk', () => {
    const chunk = (guard, options = {}) => guard.streamProgress({ isImpersonate: false, reducesWork: false, ...options });

    test('a chunk that starts at the bottom of a phone layout pins through the throttled stream pin and requests no plain scroll', () => {
        const { guard, bottomWrites, framedRequests } = createHarness();

        chunk(guard)();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(1);
        expect(framedRequests).toEqual([]);
    });

    test('a chunk whose own growth pushes the view more than 24 px away after the pin window falls back to the plain scroll with the hint true', () => {
        const { guard, bottomWrites, framedRequests, moveView } = createHarness();
        const followChunk = chunk(guard);
        moveView(25);

        followChunk();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([{ at: START_TIME, options: { waitForFrame: true, isNearBottom: true } }]);
    });

    test('a view that is 24 px away at the end still follows through the stream pin', () => {
        const { guard, bottomWrites, framedRequests, moveView } = createHarness();
        const followChunk = chunk(guard);
        moveView(24);

        followChunk();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(1);
        expect(framedRequests).toEqual([]);
    });

    test('the pin window keeps the stream pin when the chunk has pushed the view away', () => {
        const { guard, bottomWrites, framedRequests, moveView } = createHarness();
        guard.regenerateStarted();
        const followChunk = chunk(guard);
        moveView(400);
        advance(BOTTOM_PIN_MS - FRAME_MS * 2);

        followChunk();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(1);
        expect(framedRequests).toEqual([]);
    });

    test('a chunk that starts away from the bottom uses the plain scroll even when the view reaches the bottom before it ends', () => {
        const { guard, bottomWrites, framedRequests, moveView } = createHarness({ distanceFromBottom: 400 });
        const followChunk = chunk(guard);
        moveView(0);

        followChunk();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toHaveLength(1);
    });

    test('the hint of a plain scroll is undefined on an intermediate chunk, so the scroll reads it as true', () => {
        const { guard, framedRequests } = createHarness({ distanceFromBottom: 400 });

        chunk(guard)();

        expect(framedRequests).toHaveLength(1);
        expect(framedRequests[0].options.isNearBottom).toBeUndefined();
    });

    test.each([
        { isFinal: true, reducesWork: false, following: false, hint: false },
        { isFinal: true, reducesWork: true, following: false, hint: true },
        { isFinal: true, reducesWork: false, following: true, hint: true },
    ])('the final chunk on a phone layout passes the hint $hint (reduced work $reducesWork, following at the start $following)', ({ isFinal, reducesWork, following, hint }) => {
        const { guard, framedRequests, moveView } = createHarness({ distanceFromBottom: following ? 0 : 400 });
        const followChunk = chunk(guard, { isFinal, reducesWork });
        moveView(400);

        followChunk();

        expect(framedRequests).toHaveLength(1);
        expect(framedRequests[0].options.isNearBottom).toBe(hint);
    });

    test('the stream pin of a view that follows ignores the scroll lock', () => {
        const { guard, bottomWrites, framedRequests, lockView, moveView } = createHarness();
        guard.regenerateStarted();
        moveView(400);
        expect(lockView()).toBe(true);

        chunk(guard)();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(1);
        expect(framedRequests).toEqual([]);
    });

    test('a view that does not follow and is locked gets no plain scroll on a phone layout', () => {
        const { guard, bottomWrites, framedRequests, lockView } = createHarness({ distanceFromBottom: 400, moveOnWrite: false });
        expect(lockView()).toBe(true);

        chunk(guard)();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([]);
    });

    test('a manual scroll window stops the plain scroll of a chunk on a phone layout', () => {
        const { guard, bottomWrites, framedRequests, touch } = createHarness({ distanceFromBottom: 400 });
        touch.start();

        chunk(guard)();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([]);
    });

    test.each([
        { distance: 0, label: 'follows' },
        { distance: 400, label: 'does not follow' },
    ])('a touch that starts while a chunk is processed stops its plain scroll request when the view $label at the start', ({ distance }) => {
        const { guard, bottomWrites, framedRequests, touch, moveView } = createHarness({ distanceFromBottom: distance });
        const followChunk = chunk(guard);
        moveView(distance === 0 ? 400 : distance);
        touch.start();

        followChunk();
        advance(FRAME_MS * 2);

        expect(framedRequests).toEqual([]);
        expect(bottomWrites).toEqual([]);
    });

    test('an impersonation stream at the bottom of a phone layout scrolls the plain way and does not use the stream pin', () => {
        const { guard, bottomWrites, framedRequests } = createHarness();

        chunk(guard, { isImpersonate: true })();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([{ at: START_TIME, options: { waitForFrame: true, isNearBottom: true } }]);
    });

    test('the final chunk pins at the next frame, where an intermediate chunk inside 750 ms of the last pin waits', () => {
        const { guard, bottomWrites } = createHarness();
        chunk(guard)();
        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(1);

        advance(100);
        chunk(guard)();
        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(1);

        chunk(guard, { isFinal: true })();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(2);
    });

    test('an impersonation stream scrolls the plain way with the hint true, also inside a manual scroll window', () => {
        const { guard, bottomWrites, framedRequests, touch } = createHarness();
        touch.start();

        chunk(guard, { isImpersonate: true })();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([{ at: START_TIME, options: { waitForFrame: true, isNearBottom: true } }]);
    });

    test('on a platform that reduces streaming work, an intermediate chunk on a phone layout scrolls nothing and the final chunk follows', () => {
        const { guard, bottomWrites, framedRequests } = createHarness();

        chunk(guard, { reducesWork: true })();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([]);

        chunk(guard, { reducesWork: true, isFinal: true })();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(1);
    });

    test('on a desktop layout, a chunk scrolls the plain way with the hint true, also when the platform reduces streaming work', () => {
        const { guard, bottomWrites, framedRequests } = createHarness({ mobile: false, distanceFromBottom: 400 });

        chunk(guard, { reducesWork: true })();
        advance(FRAME_MS * 2);

        expect(bottomWrites).toEqual([]);
        expect(framedRequests).toEqual([{ at: START_TIME, options: { waitForFrame: true, isNearBottom: true } }]);
    });

    test('on a desktop layout, a locked view is not scrolled', () => {
        const { guard, framedRequests, lockView } = createHarness({ mobile: false, distanceFromBottom: 400, moveOnWrite: false });
        expect(lockView()).toBe(true);

        chunk(guard)();

        expect(framedRequests).toEqual([]);
    });
});

describe('chat scroll guard: stream start', () => {
    test('a stream start clears the scroll lock and grants 500 ms of immunity against a new lock', () => {
        const { guard, lockView, immuneFor } = createHarness({ mobile: false, moveOnWrite: false, distanceFromBottom: 400 });
        expect(lockView()).toBe(true);

        guard.streamStarted();

        expect(guard.isViewLocked()).toBe(false);
        expect(immuneFor()).toBe(500);
    });

    test('the immunity of a stream start replaces a longer one instead of keeping it', () => {
        const { guard, immuneFor } = createHarness({ moveOnWrite: false, distanceFromBottom: 400 });
        guard.userSentMessage();

        guard.streamStarted();

        expect(immuneFor()).toBe(500);
    });
});

describe('chat scroll guard: tap grace and the pin position', () => {
    test.each([
        { elapsed: TAP_GRACE_MS - 1, recent: true },
        { elapsed: TAP_GRACE_MS, recent: false },
    ])('a pointer up $elapsed ms ago is a recent tap: $recent', ({ elapsed, recent }) => {
        const { guard, touch } = createHarness();
        touch.pointerUp();

        advance(elapsed);

        expect(guard.isRecentTap()).toBe(recent);
    });

    test('no pointer up has happened yet', () => {
        const { guard } = createHarness();

        expect(guard.isRecentTap()).toBe(false);
    });

    test('the sink records the last pin position, which the scroll handler compares with the view', () => {
        const { guard, bottomWrites, chat, touch } = createHarness({ mobile: false, moveOnWrite: false });
        guard.chatLoadStarted();
        guard.recordBottomPin(1234);
        chat.scrollHeight += 600;
        bottomWrites.length = 0;

        chat.scrollTop = 1235;
        touch.scroll();
        expect(bottomWrites).toHaveLength(1);

        chat.scrollTop = 1233;
        bottomWrites.length = 0;
        touch.scroll();
        expect(bottomWrites).toHaveLength(0);
    });
});

describe('chat scroll guard: viewport lifecycle', () => {
    const SETTLE_MS = 180;
    let viewportStub;
    let guards;

    beforeEach(() => {
        guards = [];
        viewportStub = installViewportStub();
    });

    afterEach(() => {
        // The viewport coordinator is shared by every guard, so each test must release its subscription.
        for (const guard of guards) {
            guard.dispose();
        }
        viewportStub.restore();
    });

    const createViewportHarness = (options) => {
        const harness = createHarness({ distanceFromBottom: 400, viewportLifecycle: true, ...options });
        guards.push(harness.guard);
        return harness;
    };

    test('with the lifecycle on, a viewport event extends an active suppression at the next frame and again after the 180 ms settle', () => {
        const { guard } = createViewportHarness();
        guard.inlineEditOpened();
        advance(1300);

        viewportStub.fire('resize');

        const heldFor = millisecondsWhile(() => guard.isManualScrollActive());
        expect(heldFor).toBeGreaterThan(SETTLE_MS + VIEWPORT_SUPPRESS_MS);
        expect(heldFor).toBeLessThanOrEqual(FRAME_MS + SETTLE_MS + VIEWPORT_SUPPRESS_MS);
    });

    test('disposing the observer ends the extension and removes the listeners that the observer added', () => {
        const { guard } = createViewportHarness();
        expect(viewportStub.count()).toBeGreaterThan(0);
        guard.inlineEditOpened();
        advance(1300);

        guard.dispose();
        viewportStub.fire('resize');
        viewportStub.fire('scroll');

        expect(millisecondsWhile(() => guard.isManualScrollActive())).toBe(MANUAL_SCROLL_MS - 1300);
        expect(viewportStub.count()).toBe(0);
    });

    test('disposing before the attach, or twice, does nothing', () => {
        const { guard } = createViewportHarness({ attach: false });

        expect(() => {
            guard.dispose();
            guard.dispose();
        }).not.toThrow();
    });

    test('with the lifecycle off, the handler is bound straight to the viewport scroll and resize events as passive listeners', () => {
        createViewportHarness({ viewportLifecycle: false });

        expect(viewportStub.visualViewport.addEventListener.mock.calls).toEqual([
            ['scroll', expect.any(Function), { passive: true }],
            ['resize', expect.any(Function), { passive: true }],
        ]);
    });

    test('with the lifecycle on, a chat clear resets the reader state and the observer keeps extending a new suppression', () => {
        const { guard } = createViewportHarness();
        guard.inlineEditOpened();

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);

        guard.inlineEditOpened();
        advance(1300);
        viewportStub.fire('resize');
        const heldFor = millisecondsWhile(() => guard.isManualScrollActive());
        expect(heldFor).toBeGreaterThan(SETTLE_MS + VIEWPORT_SUPPRESS_MS);
    });

    test('with the lifecycle on, a chat clear before the attach only resets the reader state', () => {
        const { guard } = createViewportHarness({ attach: false });
        guard.inlineEditOpened();

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(viewportStub.count()).toBe(0);
    });

    test('with the lifecycle off, a chat clear resets the reader state and adds no viewport listener', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });
        guard.inlineEditOpened();
        viewportStub.visualViewport.addEventListener.mockClear();

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(viewportStub.visualViewport.addEventListener).not.toHaveBeenCalled();
    });

    test('with the lifecycle off, disposing removes the two listeners that the attach added', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });
        const added = viewportStub.visualViewport.addEventListener.mock.calls.map(([type, listener]) => [type, listener]);

        guard.dispose();

        expect(viewportStub.visualViewport.removeEventListener.mock.calls).toEqual(added);
        expect(viewportStub.count()).toBe(0);
    });

    test('disposing twice with the lifecycle off removes the listeners once', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });

        guard.dispose();
        guard.dispose();

        expect(viewportStub.visualViewport.removeEventListener).toHaveBeenCalledTimes(2);
    });

    test('a chat clear after the lifecycle was switched off adds no legacy listener', () => {
        const { guard, viewport } = createViewportHarness();
        viewport.lifecycle = false;
        viewportStub.visualViewport.addEventListener.mockClear();

        guard.chatCleared();

        expect(viewportStub.visualViewport.addEventListener).not.toHaveBeenCalled();
    });

    test('a chat clear after the observer was disposed does not start a new one', () => {
        const { guard } = createViewportHarness();
        guard.dispose();

        guard.chatCleared();

        expect(viewportStub.count()).toBe(0);
    });
});

describe('chat scroll guard: the attached listeners', () => {
    test('the #chat listeners are bound in a fixed order with their options', () => {
        const added = [];
        const chat = document.createElement('div');
        chat.id = 'chat';
        const topBar = document.createElement('div');
        topBar.id = 'top-bar';
        const formSheld = document.createElement('div');
        formSheld.id = 'form_sheld';
        document.body.append(chat, topBar, formSheld);
        for (const element of [chat, topBar, formSheld]) {
            const original = element.addEventListener.bind(element);
            element.addEventListener = (type, listener, options) => {
                added.push([element.id, type, options]);
                return original(type, listener, options);
            };
        }
        const documentWheelListeners = [];
        const docAddSpy = jest.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
            if (type === 'wheel') documentWheelListeners.push(options);
        });
        const guard = createChatScrollGuard({
            getChatElement: () => chat,
            isMobile: () => true,
            getSettings: () => ({ auto_scroll_chat_to_bottom: true }),
            scrollToBottom: () => {},
            scrollChatToBottom: () => {},
            isViewportLifecycleEnabled: () => false,
            onChatScroll: () => {},
        });

        guard.attach();
        guard.attach();
        docAddSpy.mockRestore();

        expect(documentWheelListeners).toEqual([]);
        expect(added).toEqual([
            ['chat', 'touchstart', { passive: true }],
            ['chat', 'touchmove', { passive: true }],
            ['chat', 'touchend', { passive: true }],
            ['chat', 'touchcancel', { passive: true }],
            ['chat', 'wheel', { passive: true }],
            ['chat', 'pointerdown', { passive: true, capture: true }],
            ['chat', 'pointerup', { passive: true, capture: true }],
            ['top-bar', 'wheel', { passive: false, capture: true }],
            ['form_sheld', 'wheel', { passive: false, capture: true }],
            ['chat', 'scroll', { passive: true }],
        ]);
    });

    test('a missing chrome element is skipped', () => {
        const chat = document.createElement('div');
        chat.id = 'chat';
        document.body.append(chat);
        const guard = createChatScrollGuard({
            getChatElement: () => chat,
            isMobile: () => true,
            getSettings: () => ({ auto_scroll_chat_to_bottom: true }),
            scrollToBottom: () => {},
            scrollChatToBottom: () => {},
            isViewportLifecycleEnabled: () => false,
            onChatScroll: () => {},
        });

        expect(() => guard.attach()).not.toThrow();
    });

    test('a press in the chat stops the queued load pin before it can move the button under the pointer', () => {
        const { guard, chat, bottomWrites } = createHarness({ mobile: false });
        const button = document.createElement('button');
        chat.append(button);
        guard.chatLoaded();
        bottomWrites.length = 0;

        button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        advance(LOAD_LOCK_MS);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a press outside the chat, as on the composer, keeps the chat-load pins', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        const composer = document.createElement('textarea');
        document.body.append(composer);
        guard.chatLoaded();
        bottomWrites.length = 0;

        composer.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        advance(LOAD_LOCK_MS);

        expect(bottomWrites.length).toBeGreaterThan(0);
    });

    test.each(['start', 'move', 'wheel'])('a touch %s ends the chat-load lock, so the settle pins stop', (gesture) => {
        const { guard, bottomWrites, touch } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(FRAME_MS);

        touch[gesture]();
        bottomWrites.length = 0;
        advance(5000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a touch end or cancel does not end the chat-load lock', () => {
        const { guard, bottomWrites, touch } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(FRAME_MS);

        touch.end();
        touch.cancel();
        bottomWrites.length = 0;
        advance(LOAD_SETTLE_DELAYS_MS[1] + FRAME_MS);

        expect(bottomWrites.length).toBeGreaterThan(0);
    });

    test.each(['end', 'cancel'])('a touch %s releases the touch', (release) => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });

        touch.start();
        touch[release]();
        advance(MANUAL_SCROLL_MS - 1);
        expect(guard.isManualScrollActive()).toBe(true);
        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a pointer up starts the tap window of 400 ms', () => {
        const { guard, touch } = createHarness();
        expect(guard.isRecentTap()).toBe(false);

        touch.pointerUp();
        advance(TAP_GRACE_MS - 1);
        expect(guard.isRecentTap()).toBe(true);
        advance(1);
        expect(guard.isRecentTap()).toBe(false);
    });

    test('a scroll event at the bottom inside the lock does not pin again', () => {
        const { guard, bottomWrites, touch } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        bottomWrites.length = 0;

        touch.scroll();

        expect(bottomWrites).toHaveLength(0);
    });

    test('a scroll event that pins inside the lock ends the handler, so it does not lock the view', () => {
        const { guard, chat, touch } = createHarness({ moveOnWrite: false });
        guard.chatLoadStarted();
        guard.inlineEditOpened();
        chat.scrollHeight += 600;

        touch.scroll();

        expect(guard.isViewLocked()).toBe(false);
    });

    test('waifu mode locks the view on every scroll event, also at the bottom with no immunity', () => {
        const { guard, touch } = createHarness({ mobile: false, waifuMode: true });

        touch.scroll();

        expect(guard.isViewLocked()).toBe(true);
    });

    test('a scroll event inside a manual-scroll window extends the window to 1400 ms after the event', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });
        touch.start();
        touch.end();
        advance(1000);

        touch.scroll();

        advance(MANUAL_SCROLL_MS - 1);
        expect(guard.isManualScrollActive()).toBe(true);
        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a scroll event after the manual-scroll window ended does not open a new one', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });
        touch.start();
        touch.end();
        advance(MANUAL_SCROLL_MS);

        touch.scroll();

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('every scroll event calls onChatScroll first', () => {
        const { bottomWrites, onChatScroll, guard, touch, chat } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        bottomWrites.length = 0;
        chat.scrollHeight += 600;
        let writesWhenCalled = null;
        onChatScroll.mockImplementation(() => {
            writesWhenCalled = bottomWrites.length;
        });

        touch.scroll();

        expect(onChatScroll).toHaveBeenCalledTimes(1);
        expect(writesWhenCalled).toBe(0);
        expect(bottomWrites).toHaveLength(1);
    });
});
