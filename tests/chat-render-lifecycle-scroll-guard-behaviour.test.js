/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { createChatScrollGuard } from '../public/scripts/chat-render-lifecycle/index.js';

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
    // `attach` finds the chat by its id, so each harness replaces the one before it.
    document.body.innerHTML = '';
    document.body.append(chat);
    const settings = { auto_scroll_chat_to_bottom: autoScroll, waifuMode };
    const bottomWrites = [];
    const framedRequests = [];
    const viewport = { lifecycle: viewportLifecycle };
    const guardRef = { current: null };
    const onChatScroll = jest.fn();
    const guard = createChatScrollGuard({
        getChatElement: () => chat,
        isMobile: () => mobile,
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

    return {
        guard,
        chat,
        settings,
        viewport,
        bottomWrites,
        framedRequests,
        moveView: (distance) => { chat.scrollTop = 1500 - distance; },
        onChatScroll,
        touch: {
            start: () => fire('touchstart'),
            move: () => fire('touchmove'),
            end: () => fire('touchend'),
            cancel: () => fire('touchcancel'),
            wheel: () => fire('wheel'),
            pointerUp: () => fire('pointerup'),
            scroll: () => fire('scroll'),
        },
    };
}

const advance = (ms) => jest.advanceTimersByTime(ms);

describe('chat scroll guard: manual scroll on a mobile layout', () => {
    test('a touch suppresses auto scroll wherever the view is, until 1400 ms after the release', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });

        touch.start();
        advance(5000);
        expect(guard.isManualScrollActive()).toBe(true);
        expect(guard.isAutoScrollSuppressed()).toBe(true);

        touch.end();
        expect(guard.state.mobileChatTouchScrolling).toBe(false);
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

    test('a mark closes the bottom pin window, the streaming pin and the send immunity', () => {
        const { guard } = createHarness();
        guard.regenerateStarted();
        guard.state.scrollLockImmunityUntil = START_TIME + 5000;
        guard.streamTick();
        expect(guard.state.mobileStreamingBottomPinFrame).not.toBe(0);

        guard.inlineEditOpened();

        expect(guard.state.mobileChatBottomPinUntil).toBe(0);
        expect(guard.state.scrollLockImmunityUntil).toBe(0);
        expect(guard.state.mobileStreamingBottomPinFrame).toBe(0);
        expect(guard.state.mobileStreamingBottomPinTimer).toBe(0);
    });

    test('the inline edit counts as a manual scroll', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        guard.inlineEditOpened();

        expect(guard.isManualScrollActive()).toBe(true);
        advance(MANUAL_SCROLL_MS);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a desktop layout ignores marks, and a release only clears the touch flag', () => {
        const { guard, touch } = createHarness({ mobile: false, distanceFromBottom: 400 });
        guard.state.mobileChatTouchScrolling = true;

        touch.start();
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.isAutoScrollSuppressed()).toBe(false);

        touch.end();
        expect(guard.state.mobileChatTouchScrolling).toBe(false);
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
    });

    test('a touch release on a mobile layout opens the 1400 ms window', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });
        guard.state.mobileChatTouchScrolling = true;

        touch.end();

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + MANUAL_SCROLL_MS);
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
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
    });

    test('holds an active suppression for 500 ms from the event', () => {
        const { guard } = createHandlerHarness();
        guard.inlineEditOpened();
        advance(1300);

        viewportStub.fire('resize');

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + 1300 + VIEWPORT_SUPPRESS_MS);
        advance(VIEWPORT_SUPPRESS_MS - 1);
        expect(guard.isManualScrollActive()).toBe(true);
        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('never shortens a suppression that has more than 500 ms left', () => {
        const { guard } = createHandlerHarness();
        guard.inlineEditOpened();
        advance(100);

        viewportStub.fire('scroll');

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + MANUAL_SCROLL_MS);
    });

    test('does not start a new suppression after the old one ended', () => {
        const { guard } = createHandlerHarness();
        guard.inlineEditOpened();
        advance(MANUAL_SCROLL_MS);

        viewportStub.fire('resize');

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a chat clear clears the touch, the window, the pin window and the streaming pin', () => {
        const { guard, touch } = createHandlerHarness({ distanceFromBottom: 0 });
        touch.start();
        guard.state.mobileChatBottomPinUntil = START_TIME + 1000;
        guard.state.mobileStreamingBottomPinSettle = true;

        guard.chatCleared();

        expect(guard.state.mobileChatTouchScrolling).toBe(false);
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
        expect(guard.state.mobileChatBottomPinUntil).toBe(0);
        expect(guard.state.mobileStreamingBottomPinSettle).toBe(false);
    });
});

describe('chat scroll guard: bottom pin window and the follow decision', () => {
    test('a regenerate opens a 1500 ms window when the view is near the bottom', () => {
        const { guard } = createHarness();

        expect(guard.regenerateStarted()).toBe(true);

        expect(guard.state.mobileChatBottomPinUntil).toBe(START_TIME + BOTTOM_PIN_MS);
    });

    test('a regenerate opens no window when the view is above the bottom, or on a desktop layout', () => {
        const far = createHarness({ distanceFromBottom: 400 });
        const desktop = createHarness({ mobile: false });

        expect(far.guard.regenerateStarted()).toBe(false);
        expect(desktop.guard.regenerateStarted()).toBe(false);

        expect(far.guard.state.mobileChatBottomPinUntil).toBe(0);
        expect(desktop.guard.state.mobileChatBottomPinUntil).toBe(0);
    });

    test('a regenerate opens no window while a finger is down', () => {
        const { guard } = createHarness();
        guard.state.mobileChatTouchScrolling = true;

        expect(guard.regenerateStarted()).toBe(false);
    });

    test('a second window request never shortens the first', () => {
        const { guard } = createHarness();
        guard.regenerateStarted();
        advance(100);

        guard.regenerateStarted();

        expect(guard.state.mobileChatBottomPinUntil).toBe(START_TIME + 100 + BOTTOM_PIN_MS);
    });

    test('a shorter window request after a longer one keeps the longer one', () => {
        const { guard, moveView } = createHarness({ distanceFromBottom: 400, moveOnWrite: false });
        guard.chatLoaded();
        expect(guard.state.mobileChatBottomPinUntil).toBe(START_TIME + LOAD_LOCK_MS + SEND_SETTLE_MS);

        moveView(0);
        advance(100);
        expect(guard.regenerateStarted()).toBe(true);

        expect(guard.state.mobileChatBottomPinUntil).toBe(START_TIME + LOAD_LOCK_MS + SEND_SETTLE_MS);
    });

    test('an open window lifts the suppression, and the window ends at exactly 1500 ms', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });
        touch.start();
        expect(guard.isAutoScrollSuppressed()).toBe(true);

        guard.state.mobileChatBottomPinUntil = START_TIME + BOTTOM_PIN_MS;
        expect(guard.isAutoScrollSuppressed()).toBe(false);
        advance(BOTTOM_PIN_MS - 1);
        expect(guard.isAutoScrollSuppressed()).toBe(false);
        advance(1);
        expect(guard.isAutoScrollSuppressed()).toBe(true);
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

    test('the follow decision holds above the bottom only inside the pin window', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        expect(guard.shouldFollowOnMobile()).toBe(false);

        guard.state.mobileChatBottomPinUntil = START_TIME + BOTTOM_PIN_MS;
        expect(guard.shouldFollowOnMobile()).toBe(true);
        advance(BOTTOM_PIN_MS);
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

    test('the 200 ms write needs the pin window to be open after that moment, not at it', () => {
        const { guard, bottomWrites } = createHarness();
        guard.followBottom({ settle: true });
        advance(FRAME_MS);

        guard.state.mobileChatBottomPinUntil = START_TIME + SEND_SETTLE_MS;
        advance(SEND_SETTLE_MS);

        expect(bottomWrites).toHaveLength(2);
    });

    test('the 200 ms write is skipped when a touch closed the pin window first', () => {
        const { guard, bottomWrites, touch } = createHarness();
        guard.followBottom({ settle: true });
        advance(FRAME_MS);

        touch.start();
        advance(SEND_SETTLE_MS);

        expect(bottomWrites).toHaveLength(2);
    });

    test('the options choose the writes and pass the scroll behavior on', () => {
        const { guard, bottomWrites } = createHarness();

        guard.followBottom({ waitForFrame: false, immediate: false, behavior: 'smooth' });
        advance(1000);
        expect(bottomWrites).toHaveLength(0);

        guard.followBottom({ waitForFrame: false, behavior: 'smooth' });
        expect(bottomWrites).toEqual([{ at: START_TIME + 1000, behavior: 'smooth' }]);
    });

    test('opens the pin window, clears the lock and the manual window, and grants 1500 ms of immunity', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        guard.state.scrollLock = true;
        guard.state.mobileChatManualScrollSuppressedUntil = START_TIME + 5000;
        guard.state.scrollLockImmunityUntil = START_TIME + 9000;

        guard.followBottom({ waitForFrame: false });

        expect(guard.state.mobileChatBottomPinUntil).toBe(START_TIME + BOTTOM_PIN_MS);
        expect(guard.state.scrollLock).toBe(false);
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
        expect(guard.state.scrollLockImmunityUntil).toBe(START_TIME + 9000);

        const second = createHarness();
        second.guard.followBottom({ waitForFrame: false });
        expect(second.guard.state.scrollLockImmunityUntil).toBe(START_TIME + SEND_IMMUNITY_MS);
    });

    test('does nothing on a desktop layout', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });

        guard.followBottom({ settle: true });
        advance(1000);

        expect(bottomWrites).toHaveLength(0);
        expect(guard.state.mobileChatBottomPinUntil).toBe(0);
    });
});

describe('chat scroll guard: streaming pin on mobile', () => {
    test('the first tick pins at the next frame, with smooth scrolling', () => {
        const { guard, bottomWrites } = createHarness();

        expect(guard.streamTick()).toBe(true);
        expect(bottomWrites).toHaveLength(0);

        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(1);
        expect(bottomWrites[0].behavior).toBe('smooth');
        expect(guard.state.lastMobileStreamingBottomPinAt).toBe(bottomWrites[0].at);
    });

    test('a tick inside 750 ms waits for a timer that fires 750 ms after the last pin and then asks for a frame', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();
        advance(FRAME_MS);
        const firstPinAt = bottomWrites[0].at;
        advance(20);
        frameRequests.length = 0;

        expect(guard.streamTick()).toBe(false);
        expect(guard.state.mobileStreamingBottomPinTimer).not.toBe(0);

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
        guard.streamTick();
        advance(FRAME_MS);
        advance(elapsed - (Date.now() - guard.state.lastMobileStreamingBottomPinAt));

        expect(guard.streamTick()).toBe(!deferred);

        expect(guard.state.mobileStreamingBottomPinTimer !== 0).toBe(deferred);
        advance(FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(2);
    });

    test('a second deferred tick does not queue a second timer', () => {
        const { guard } = createHarness();
        guard.streamTick();
        advance(FRAME_MS);
        guard.streamTick();
        const timer = guard.state.mobileStreamingBottomPinTimer;

        guard.streamTick();

        expect(guard.state.mobileStreamingBottomPinTimer).toBe(timer);
    });

    test('the final tick drops the deferred pin, pins at the next frame with auto behavior and settles after 200 ms', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();
        advance(FRAME_MS);
        guard.streamTick();
        expect(guard.state.mobileStreamingBottomPinTimer).not.toBe(0);
        bottomWrites.length = 0;

        guard.streamTick({ isFinal: true });
        expect(guard.state.mobileStreamingBottomPinTimer).toBe(0);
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

        guard.streamTick({ isFinal: true });
        guard.streamTick();
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
        advance(SEND_SETTLE_MS);
        expect(bottomWrites).toHaveLength(2);
    });

    test('the settle of a final tick does not carry over to the next intermediate tick', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick({ isFinal: true });
        advance(FRAME_MS + SEND_SETTLE_MS);
        advance(2000);
        bottomWrites.length = 0;

        guard.streamTick();
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['smooth']);
        advance(SEND_SETTLE_MS * 2);
        expect(bottomWrites).toHaveLength(1);
    });

    test('a deferred tick can be deferred again after its timer has fired', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();
        advance(FRAME_MS);
        guard.streamTick();
        advance(STREAM_INTERVAL_MS + FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(2);

        expect(guard.streamTick()).toBe(false);
        advance(STREAM_INTERVAL_MS + FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(3);
    });

    test('an intermediate tick that a final tick overtakes in the same frame is pinned once, with auto behavior', () => {
        const { guard, bottomWrites } = createHarness();

        guard.streamTick();
        guard.streamTick({ isFinal: true });
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
    });

    test('an Android user agent pins intermediate ticks without smooth scrolling', () => {
        jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36');
        const { guard, bottomWrites } = createHarness();

        guard.streamTick();
        advance(FRAME_MS);

        expect(bottomWrites.map(write => write.behavior)).toEqual(['auto']);
    });

    test('a touch cancels the pending pin', () => {
        const { guard, bottomWrites, touch } = createHarness();
        guard.streamTick();

        touch.start();
        advance(2000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a viewport reset cancels a queued pin frame, which would otherwise write near the bottom', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();
        expect(guard.state.mobileStreamingBottomPinFrame).not.toBe(0);

        guard.chatCleared();
        advance(FRAME_MS * 2);

        expect(guard.state.mobileStreamingBottomPinFrame).toBe(0);
        expect(bottomWrites).toHaveLength(0);
    });

    test('a touch cancels the deferred timer', () => {
        const { guard, bottomWrites, touch } = createHarness();
        guard.streamTick();
        advance(FRAME_MS);
        guard.streamTick();

        touch.start();
        advance(2000);

        expect(bottomWrites).toHaveLength(1);
    });

    test('the frame drops the pin when the follow decision turned false in the meantime', () => {
        const { guard, bottomWrites, settings } = createHarness();
        guard.streamTick();

        settings.auto_scroll_chat_to_bottom = false;
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(0);
        expect(guard.state.lastMobileStreamingBottomPinAt).toBe(0);
    });

    test('does nothing on a desktop layout', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });

        expect(guard.streamTick()).toBe(false);
        expect(guard.streamTick({ isFinal: true })).toBe(false);
        advance(2000);

        expect(bottomWrites).toHaveLength(0);
        expect(frameRequests).toEqual([]);
    });
});

describe('chat scroll guard: chat load lock', () => {
    test('the lock lasts 2650 ms and clears the scroll lock', () => {
        const { guard } = createHarness({ mobile: false });
        guard.state.scrollLock = true;

        guard.chatLoadStarted();

        expect(guard.state.scrollLock).toBe(false);
        expect(guard.state.chatLoadBottomLockUntil).toBe(START_TIME + LOAD_LOCK_MS);
        expect(guard.state.scrollLockImmunityUntil).toBe(START_TIME + LOAD_LOCK_MS);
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
        const { guard, bottomWrites } = createHarness({ mobile: false });

        guard.chatLoadStarted();
        expect(bottomWrites).toHaveLength(1);

        advance(100);
        guard.chatLoadStarted({ durationMs: 10 });
        expect(guard.state.chatLoadBottomLockUntil).toBe(START_TIME + LOAD_LOCK_MS);

        guard.chatLoadStarted({ durationMs: 5000 });
        expect(guard.state.chatLoadBottomLockUntil).toBe(START_TIME + 100 + 5000);
    });

    test('a lock start keeps a longer immunity that is already set', () => {
        const { guard } = createHarness({ mobile: false });
        guard.state.scrollLockImmunityUntil = START_TIME + 9000;

        guard.chatLoadStarted();

        expect(guard.state.scrollLockImmunityUntil).toBe(START_TIME + 9000);
    });

    test('clearing the lock ends it, drops the immunity and cancels the queued frame', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(FRAME_MS);
        advance(LOAD_SETTLE_DELAYS_MS[0] - FRAME_MS);
        expect(guard.state.chatLoadBottomPinFrame).not.toBe(0);
        bottomWrites.length = 0;

        guard.clearLoadLock();

        expect(guard.state.scrollLockImmunityUntil).toBe(0);
        expect(guard.state.chatLoadBottomPinFrame).toBe(0);
        advance(FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(0);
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

    test('a scroll event that pins clears the scroll lock', () => {
        const { guard, chat, touch } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        chat.scrollHeight += 600;
        guard.state.scrollLock = true;

        touch.scroll();

        expect(guard.state.scrollLock).toBe(false);
    });

    test('a frame that runs after the lock ended does not write', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoaded();
        advance(LOAD_SETTLE_DELAYS_MS[0]);
        bottomWrites.length = 0;

        guard.state.chatLoadBottomLockUntil = Date.now();
        advance(FRAME_MS);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a loaded chat forces a bottom scroll, locks for 2650 ms and pins at the frame', () => {
        const { guard, bottomWrites, framedRequests } = createHarness({ mobile: false, distanceFromBottom: 400 });

        guard.chatLoaded();

        expect(framedRequests).toEqual([{ at: START_TIME, options: { force: true } }]);
        expect(guard.state.chatLoadBottomLockUntil).toBe(START_TIME + LOAD_LOCK_MS);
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
        const { guard } = createHarness({ distanceFromBottom: 400, moveOnWrite: false });
        guard.state.mobileChatManualScrollSuppressedUntil = START_TIME + 5000;

        guard.chatLoaded();

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
        expect(guard.state.mobileChatBottomPinUntil).toBe(START_TIME + LOAD_LOCK_MS + SEND_SETTLE_MS);
    });

    test('on a desktop layout a loaded chat opens no pin window', () => {
        const { guard } = createHarness({ mobile: false });

        guard.chatLoaded();

        expect(guard.state.mobileChatBottomPinUntil).toBe(0);
    });
});

describe('chat scroll guard: send and growth', () => {
    test('on mobile a send clears the scroll lock, grants 1500 ms of immunity and asks for a framed scroll', () => {
        const { guard, framedRequests } = createHarness();
        guard.state.scrollLock = true;

        guard.userSentMessage();

        expect(guard.state.scrollLock).toBe(false);
        expect(guard.state.scrollLockImmunityUntil).toBe(START_TIME + SEND_IMMUNITY_MS);
        expect(framedRequests).toEqual([{ at: START_TIME, options: { waitForFrame: true } }]);
    });

    test('a send does not shorten the immunity', () => {
        const { guard } = createHarness();
        guard.state.scrollLockImmunityUntil = START_TIME + 9000;

        guard.userSentMessage();

        expect(guard.state.scrollLockImmunityUntil).toBe(START_TIME + 9000);
    });

    test('with settle, the mobile send scrolls again after 200 ms while the immunity lasts', () => {
        const { guard, framedRequests } = createHarness();
        guard.userSentMessage({ settle: true });

        advance(SEND_SETTLE_MS - 1);
        expect(framedRequests).toHaveLength(1);
        guard.state.scrollLock = true;
        advance(1);

        expect(framedRequests).toHaveLength(2);
        expect(framedRequests[1]).toEqual({ at: START_TIME + SEND_SETTLE_MS, options: { waitForFrame: true } });
        expect(guard.state.scrollLock).toBe(false);
    });

    test('with settle, the mobile second scroll needs the immunity to last past that moment, not to end at it', () => {
        const { guard, framedRequests } = createHarness();
        guard.userSentMessage({ settle: true });

        guard.state.scrollLockImmunityUntil = START_TIME + SEND_SETTLE_MS;
        advance(SEND_SETTLE_MS);

        expect(framedRequests).toHaveLength(1);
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

    test('on a desktop layout a send leaves the flags alone and scrolls again after 200 ms', () => {
        const { guard, framedRequests } = createHarness({ mobile: false });
        guard.state.scrollLock = true;

        guard.userSentMessage({ settle: true });

        expect(guard.state.scrollLock).toBe(true);
        expect(guard.state.scrollLockImmunityUntil).toBe(0);
        advance(SEND_SETTLE_MS);
        expect(framedRequests).toHaveLength(2);
        expect(guard.state.scrollLock).toBe(true);
    });

    test('a growing message at the bottom grants the mobile immunity and clears the scroll lock', () => {
        const { guard } = createHarness();
        guard.state.scrollLock = true;
        guard.state.scrollLockImmunityUntil = START_TIME + 100;

        guard.messageGrowing();

        expect(guard.state.scrollLock).toBe(false);
        expect(guard.state.scrollLockImmunityUntil).toBe(START_TIME + SEND_IMMUNITY_MS);
    });

    test('a growing message on a desktop layout changes nothing', () => {
        const { guard } = createHarness({ mobile: false });
        guard.state.scrollLock = true;

        guard.messageGrowing();

        expect(guard.state.scrollLock).toBe(true);
        expect(guard.state.scrollLockImmunityUntil).toBe(0);
    });
});

describe('chat scroll guard: tap grace and the pin position', () => {
    test.each([
        { elapsed: TAP_GRACE_MS - 1, recent: true },
        { elapsed: TAP_GRACE_MS, recent: false },
    ])('a pointer up $elapsed ms ago is a recent tap: $recent', ({ elapsed, recent }) => {
        const { guard } = createHarness();
        guard.state.lastChatPointerUpAt = Date.now();

        advance(elapsed);

        expect(guard.isRecentTap()).toBe(recent);
    });

    test('no pointer up has happened yet', () => {
        const { guard } = createHarness();

        expect(guard.isRecentTap()).toBe(false);
    });

    test('the sink records the last pin position', () => {
        const { guard } = createHarness();

        guard.recordBottomPin(1234);

        expect(guard.state.chatLastBottomPinScrollTop).toBe(1234);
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

    /** Milliseconds from now until `isActive` turns false, found by stepping the fake clock. */
    const millisecondsWhile = (isActive, limit = 5000) => {
        let elapsed = 0;
        while (isActive() && elapsed < limit) {
            advance(1);
            elapsed += 1;
        }
        return elapsed;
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

    test('with the lifecycle on, the event does nothing before the next frame', () => {
        const { guard } = createViewportHarness();
        guard.inlineEditOpened();
        advance(1300);

        viewportStub.fire('scroll');

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + MANUAL_SCROLL_MS);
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
        guard.state.mobileChatBottomPinUntil = START_TIME + 5000;

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.state.mobileChatBottomPinUntil).toBe(0);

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
        guard.state.mobileChatBottomPinUntil = START_TIME + 5000;
        viewportStub.visualViewport.addEventListener.mockClear();

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.state.mobileChatBottomPinUntil).toBe(0);
        expect(viewportStub.visualViewport.addEventListener).not.toHaveBeenCalled();
    });

    test('with the lifecycle off, disposing removes the two listeners that the attach added', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });
        const added = viewportStub.visualViewport.addEventListener.mock.calls.map(call => [...call]);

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

        expect(added).toEqual([
            ['chat', 'touchstart', { passive: true }],
            ['chat', 'touchmove', { passive: true }],
            ['chat', 'touchend', { passive: true }],
            ['chat', 'touchcancel', { passive: true }],
            ['chat', 'wheel', { passive: true }],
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

    test('a touch end and a touch cancel each release the touch', () => {
        const { guard, touch } = createHarness({ distanceFromBottom: 400 });

        touch.start();
        touch.cancel();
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

        expect(guard.state.scrollLock).toBe(false);
    });

    test('waifu mode locks the view on every scroll event, also at the bottom with no immunity', () => {
        const { guard, touch } = createHarness({ mobile: false, waifuMode: true });

        touch.scroll();

        expect(guard.state.scrollLock).toBe(true);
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
