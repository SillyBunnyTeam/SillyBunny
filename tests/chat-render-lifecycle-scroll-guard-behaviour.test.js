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
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.matchMedia = originalMatchMedia;
    jest.restoreAllMocks();
    jest.useRealTimers();
});

/**
 * A guard over a stub chat element and recording sinks. `distanceFromBottom` is how far the view is above the end.
 */
function createHarness({ mobile = true, distanceFromBottom = 0, autoScroll = true, moveOnWrite = true, viewportLifecycle = true } = {}) {
    const chat = { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - distanceFromBottom };
    const settings = { auto_scroll_chat_to_bottom: autoScroll };
    const bottomWrites = [];
    const framedRequests = [];
    const viewport = { lifecycle: viewportLifecycle };
    const guard = createChatScrollGuard({
        getChatElement: () => chat,
        isMobile: () => mobile,
        getSettings: () => settings,
        scrollToBottom: (options) => {
            bottomWrites.push({ at: Date.now(), behavior: options?.behavior ?? 'auto' });
            if (moveOnWrite) {
                chat.scrollTop = chat.scrollHeight - chat.clientHeight;
            }
        },
        scrollChatToBottom: (options) => {
            framedRequests.push({ at: Date.now(), options });
        },
        isViewportLifecycleEnabled: () => viewport.lifecycle,
    });

    return {
        guard,
        chat,
        settings,
        viewport,
        bottomWrites,
        framedRequests,
        moveView: (distance) => { chat.scrollTop = 1500 - distance; },
    };
}

const advance = (ms) => jest.advanceTimersByTime(ms);

describe('chat scroll guard: manual scroll on a mobile layout', () => {
    test('a touch suppresses auto scroll wherever the view is, until 1400 ms after the release', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        guard.markManualScroll({ touchActive: true });
        advance(5000);
        expect(guard.isManualScrollActive()).toBe(true);
        expect(guard.isAutoScrollSuppressed()).toBe(true);

        guard.releaseTouchScroll();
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

        guard.markManualScroll();

        expect(guard.isAutoScrollSuppressed()).toBe(suppressed);
        expect(guard.isManualScrollActive()).toBe(true);
    });

    test('a second mark does not shorten the window', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        guard.markManualScroll();
        advance(1000);
        guard.markManualScroll({ suppressMs: 100 });
        advance(MANUAL_SCROLL_MS - 1000 - 1);

        expect(guard.isManualScrollActive()).toBe(true);
        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('a mark closes the bottom pin window, the streaming pin and the send immunity', () => {
        const { guard } = createHarness();
        guard.regenerateStarted();
        guard.state.scrollLockImmunityUntil = START_TIME + 5000;
        guard.streamTick();
        expect(guard.state.mobileStreamingBottomPinFrame).not.toBe(0);

        guard.markManualScroll();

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
        const { guard } = createHarness({ mobile: false, distanceFromBottom: 400 });
        guard.state.mobileChatTouchScrolling = true;

        guard.markManualScroll({ touchActive: true });
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.isAutoScrollSuppressed()).toBe(false);

        guard.releaseTouchScroll();
        expect(guard.state.mobileChatTouchScrolling).toBe(false);
        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
    });

    test('a touch release on a mobile layout opens the 1400 ms window', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        guard.state.mobileChatTouchScrolling = true;

        guard.releaseTouchScroll();

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + MANUAL_SCROLL_MS);
    });
});

describe('chat scroll guard: viewport scroll handler and reset', () => {
    test('does nothing while no manual scroll is active', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });

        guard.getViewportScrollHandler()();

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(0);
    });

    test('holds an active suppression for 500 ms from the event', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        const onViewportChange = guard.getViewportScrollHandler();
        guard.markManualScroll();
        advance(1300);

        onViewportChange();

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + 1300 + VIEWPORT_SUPPRESS_MS);
        advance(VIEWPORT_SUPPRESS_MS - 1);
        expect(guard.isManualScrollActive()).toBe(true);
        advance(1);
        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('does not start a new suppression after the old one ended', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        const onViewportChange = guard.getViewportScrollHandler();
        guard.markManualScroll();
        advance(MANUAL_SCROLL_MS);

        onViewportChange();

        expect(guard.isManualScrollActive()).toBe(false);
    });

    test('keeps the touch active and marks the window while a finger is down', () => {
        const { guard } = createHarness({ distanceFromBottom: 400 });
        guard.state.mobileChatTouchScrolling = true;

        guard.getViewportScrollHandler()();

        expect(guard.state.mobileChatManualScrollSuppressedUntil).toBe(START_TIME + VIEWPORT_SUPPRESS_MS);
    });

    test('the reset clears the touch, the window, the pin window and the streaming pin', () => {
        const { guard } = createHarness();
        guard.markManualScroll({ touchActive: true });
        guard.state.mobileChatBottomPinUntil = START_TIME + 1000;
        guard.state.mobileStreamingBottomPinSettle = true;

        guard.resetViewportScrollState();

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
        const { guard } = createHarness({ distanceFromBottom: 400 });
        guard.markManualScroll({ suppressMs: 5000 });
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
        manual.guard.markManualScroll({ touchActive: true });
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
        const { guard, bottomWrites } = createHarness();
        guard.followBottom({ settle: true });
        advance(FRAME_MS);

        guard.markManualScroll({ touchActive: true });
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
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();

        guard.markManualScroll({ touchActive: true });
        advance(2000);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a viewport reset cancels a queued pin frame, which would otherwise write near the bottom', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();
        expect(guard.state.mobileStreamingBottomPinFrame).not.toBe(0);

        guard.resetViewportScrollState();
        advance(FRAME_MS * 2);

        expect(guard.state.mobileStreamingBottomPinFrame).toBe(0);
        expect(bottomWrites).toHaveLength(0);
    });

    test('a touch cancels the deferred timer', () => {
        const { guard, bottomWrites } = createHarness();
        guard.streamTick();
        advance(FRAME_MS);
        guard.streamTick();

        guard.markManualScroll({ touchActive: true });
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
        advance(LOAD_LOCK_MS - 1);
        expect(guard.isLoadLockActive()).toBe(true);
        advance(1);
        expect(guard.isLoadLockActive()).toBe(false);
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
        guard.chatLoadStarted();
        bottomWrites.length = 0;
        guard.pinLoadToBottom({ waitForFrame: true });
        expect(guard.state.chatLoadBottomPinFrame).not.toBe(0);

        guard.clearLoadLock();

        expect(guard.isLoadLockActive()).toBe(false);
        expect(guard.state.scrollLockImmunityUntil).toBe(0);
        expect(guard.state.chatLoadBottomPinFrame).toBe(0);
        advance(FRAME_MS * 2);
        expect(bottomWrites).toHaveLength(0);
    });

    test('a frame queued by a cleared lock does not pin for the next lock', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        guard.pinLoadToBottom({ waitForFrame: true });
        guard.clearLoadLock();
        guard.chatLoadStarted({ durationMs: 5000 });
        bottomWrites.length = 0;

        advance(FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a load pin without a lock does nothing and reports it', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });

        expect(guard.pinLoadToBottom()).toBe(false);
        expect(guard.pinLoadToBottom({ waitForFrame: true })).toBe(false);
        advance(FRAME_MS * 2);

        expect(bottomWrites).toHaveLength(0);
    });

    test('a load pin inside the lock clears the scroll lock and writes, at once or at the frame', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoadStarted();
        bottomWrites.length = 0;
        guard.state.scrollLock = true;

        expect(guard.pinLoadToBottom()).toBe(true);
        expect(bottomWrites).toHaveLength(1);
        expect(guard.state.scrollLock).toBe(false);

        guard.pinLoadToBottom({ waitForFrame: true });
        guard.pinLoadToBottom({ waitForFrame: true });
        advance(FRAME_MS);
        expect(bottomWrites).toHaveLength(2);
    });

    test('a frame that runs after the lock ended does not write', () => {
        const { guard, bottomWrites } = createHarness({ mobile: false });
        guard.chatLoadStarted({ durationMs: 10 });
        bottomWrites.length = 0;

        guard.pinLoadToBottom({ waitForFrame: true });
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
        const { guard, framedRequests } = createHarness();
        guard.userSentMessage({ settle: true });

        guard.markManualScroll({ touchActive: true });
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
    let listeners;
    let visualViewport;
    let originalVisualViewport;
    let guards;

    beforeEach(() => {
        originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
        guards = [];
        listeners = { scroll: new Set(), resize: new Set() };
        visualViewport = {
            height: 700,
            offsetTop: 0,
            addEventListener: jest.fn((type, listener) => listeners[type]?.add(listener)),
            removeEventListener: jest.fn((type, listener) => listeners[type]?.delete(listener)),
        };
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
    });

    afterEach(() => {
        // The viewport coordinator is shared by every guard, so each test must release its subscription.
        for (const guard of guards) {
            guard.dispose();
        }
        if (originalVisualViewport) {
            Object.defineProperty(window, 'visualViewport', originalVisualViewport);
        } else {
            delete window.visualViewport;
        }
    });

    const createViewportHarness = (options) => {
        const harness = createHarness(options);
        guards.push(harness.guard);
        return harness;
    };

    const fireViewport = (type) => {
        for (const listener of [...listeners[type]]) {
            listener({ type });
        }
    };

    test('with the lifecycle on, a viewport event calls the handler at the next frame and again after the 180 ms settle', () => {
        const { guard } = createViewportHarness();
        const handler = jest.fn();
        guard.setupViewportObserver(handler);

        fireViewport('resize');
        expect(handler).not.toHaveBeenCalled();
        advance(FRAME_MS);
        expect(handler).toHaveBeenCalledTimes(1);

        advance(SETTLE_MS - 1);
        expect(handler).toHaveBeenCalledTimes(1);
        advance(1);
        expect(handler).toHaveBeenCalledTimes(2);
    });

    test('disposing the observer stops the handler and removes the listeners that the observer added', () => {
        const { guard } = createViewportHarness();
        const handler = jest.fn();
        guard.setupViewportObserver(handler);
        expect(listeners.resize.size + listeners.scroll.size).toBeGreaterThan(0);

        guard.dispose();
        fireViewport('resize');
        fireViewport('scroll');
        advance(FRAME_MS + SETTLE_MS);

        expect(handler).not.toHaveBeenCalled();
        expect(listeners.resize.size + listeners.scroll.size).toBe(0);
    });

    test('disposing before any setup, or twice, does nothing', () => {
        const { guard } = createViewportHarness();

        expect(() => {
            guard.dispose();
            guard.dispose();
        }).not.toThrow();
    });

    test('a second setup replaces the first observer', () => {
        const { guard } = createViewportHarness();
        const first = jest.fn();
        const second = jest.fn();
        guard.setupViewportObserver(first);
        guard.setupViewportObserver(second);

        fireViewport('scroll');
        advance(FRAME_MS + SETTLE_MS);

        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledTimes(2);
    });

    test('with the lifecycle off, the handler is bound straight to the viewport scroll and resize events as passive listeners', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });
        const handler = jest.fn();

        guard.setupViewportObserver(handler);

        expect(visualViewport.addEventListener.mock.calls).toEqual([
            ['scroll', handler, { passive: true }],
            ['resize', handler, { passive: true }],
        ]);
        fireViewport('resize');
        expect(handler).toHaveBeenCalledTimes(1);
    });

    test('with the lifecycle on, a chat clear resets the reader state and keeps the observer with the guard handler', () => {
        const { guard } = createViewportHarness({ distanceFromBottom: 400 });
        const handler = jest.fn();
        guard.setupViewportObserver(handler);
        guard.inlineEditOpened();
        guard.state.mobileChatBottomPinUntil = START_TIME + 5000;

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.state.mobileChatBottomPinUntil).toBe(0);

        fireViewport('resize');
        advance(FRAME_MS + SETTLE_MS);
        expect(handler).not.toHaveBeenCalled();
        expect(guard.isManualScrollActive()).toBe(false);

        guard.inlineEditOpened();
        advance(1300);
        const firedAt = Date.now();
        fireViewport('resize');
        advance(FRAME_MS);
        const heldUntil = guard.state.mobileChatManualScrollSuppressedUntil;
        expect(heldUntil).toBeGreaterThan(firedAt + VIEWPORT_SUPPRESS_MS);
        expect(heldUntil).toBeLessThanOrEqual(firedAt + FRAME_MS + VIEWPORT_SUPPRESS_MS);
    });

    test('with the lifecycle off, a chat clear resets the reader state and adds no viewport listener', () => {
        const { guard } = createViewportHarness({ distanceFromBottom: 400, viewportLifecycle: false });
        guard.inlineEditOpened();
        guard.state.mobileChatBottomPinUntil = START_TIME + 5000;

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(guard.state.mobileChatBottomPinUntil).toBe(0);
        expect(visualViewport.addEventListener).not.toHaveBeenCalled();
    });

    test('with the lifecycle off, disposing removes the two listeners that the setup added', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });
        const handler = jest.fn();
        guard.setupViewportObserver(handler);

        guard.dispose();

        expect(visualViewport.removeEventListener.mock.calls).toEqual([
            ['scroll', handler, { passive: true }],
            ['resize', handler, { passive: true }],
        ]);
        fireViewport('resize');
        expect(handler).not.toHaveBeenCalled();
    });

    test('disposing twice with the lifecycle off removes the listeners once', () => {
        const { guard } = createViewportHarness({ viewportLifecycle: false });
        guard.setupViewportObserver(jest.fn());

        guard.dispose();
        guard.dispose();

        expect(visualViewport.removeEventListener).toHaveBeenCalledTimes(2);
    });

    test('a chat clear after the lifecycle was switched off adds no legacy listener', () => {
        const { guard, viewport } = createViewportHarness();
        guard.setupViewportObserver(jest.fn());
        viewport.lifecycle = false;
        visualViewport.addEventListener.mockClear();

        guard.chatCleared();

        expect(visualViewport.addEventListener).not.toHaveBeenCalled();
    });

    test('a chat clear after the observer was disposed does not start a new one', () => {
        const { guard } = createViewportHarness();
        guard.setupViewportObserver(jest.fn());
        guard.dispose();

        guard.chatCleared();

        expect(listeners.resize.size + listeners.scroll.size).toBe(0);
    });

    test('with the lifecycle on, a chat clear before any setup only resets the reader state', () => {
        const { guard } = createViewportHarness({ distanceFromBottom: 400 });
        guard.inlineEditOpened();

        guard.chatCleared();

        expect(guard.isManualScrollActive()).toBe(false);
        expect(listeners.resize.size + listeners.scroll.size).toBe(0);
    });
});
