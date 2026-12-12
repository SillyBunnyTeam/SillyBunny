/* global globalThis */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { createChatScrollGuard } from '../public/scripts/chat-render-lifecycle/index.js';

const NARROW_QUERY = '(max-width: 1000px)';

let previousWindow;

function installWindow({ matchMedia } = {}) {
    globalThis.window = matchMedia ? { matchMedia } : {};
}

function matchMediaFor(matches, queries = []) {
    return (query) => {
        queries.push(query);
        return { matches: query === NARROW_QUERY && matches };
    };
}

function createGuard({ chat = null, mobile = false } = {}) {
    const state = { chat, mobile, chatReads: 0, mobileReads: 0 };
    const guard = createChatScrollGuard({
        getChatElement: () => {
            state.chatReads += 1;
            return state.chat;
        },
        isMobile: () => {
            state.mobileReads += 1;
            return state.mobile;
        },
    });

    return { guard, state };
}

function geometry({ scrollHeight, clientHeight, scrollTop }) {
    return { scrollHeight, clientHeight, scrollTop };
}

beforeEach(() => {
    previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
});

afterEach(() => {
    if (previousWindow) {
        Object.defineProperty(globalThis, 'window', previousWindow);
    } else {
        delete globalThis.window;
    }
});

describe('chat scroll guard: mobile layout probe', () => {
    test('a viewport that matches the narrow query is a mobile layout on a desktop device', () => {
        const queries = [];
        installWindow({ matchMedia: matchMediaFor(true, queries) });
        const { guard } = createGuard({ mobile: false });

        expect(guard.isMobileLayout()).toBe(true);
        expect(queries).toEqual([NARROW_QUERY]);
    });

    test('a mobile device is a mobile layout on a wide viewport', () => {
        installWindow({ matchMedia: matchMediaFor(false) });
        const { guard } = createGuard({ mobile: true });

        expect(guard.isMobileLayout()).toBe(true);
    });

    test('a wide viewport on a desktop device is not a mobile layout', () => {
        installWindow({ matchMedia: matchMediaFor(false) });
        const { guard } = createGuard({ mobile: false });

        expect(guard.isMobileLayout()).toBe(false);
    });

    test('a window without matchMedia falls back to the device check', () => {
        installWindow();
        const desktop = createGuard({ mobile: false });
        const phone = createGuard({ mobile: true });

        expect(desktop.guard.isMobileLayout()).toBe(false);
        expect(phone.guard.isMobileLayout()).toBe(true);
    });

    test('a matchMedia that returns null falls back to the device check', () => {
        installWindow({ matchMedia: () => null });
        const desktop = createGuard({ mobile: false });
        const phone = createGuard({ mobile: true });

        expect(desktop.guard.isMobileLayout()).toBe(false);
        expect(phone.guard.isMobileLayout()).toBe(true);
    });

    test('the answer is always a boolean', () => {
        installWindow({ matchMedia: () => ({ matches: 1 }) });
        const { guard } = createGuard({ mobile: false });

        expect(guard.isMobileLayout()).toBe(true);
    });

    test('the viewport and the device are read at every call, not when the guard is created', () => {
        installWindow({ matchMedia: matchMediaFor(false) });
        const { guard, state } = createGuard({ mobile: false });

        expect(guard.isMobileLayout()).toBe(false);

        state.mobile = true;
        expect(guard.isMobileLayout()).toBe(true);

        state.mobile = false;
        installWindow({ matchMedia: matchMediaFor(true) });
        expect(guard.isMobileLayout()).toBe(true);
    });

    test('creating the guard reads neither the window, the device nor the chat element', () => {
        delete globalThis.window;
        const { state } = createGuard({ mobile: true });

        expect(state.mobileReads).toBe(0);
        expect(state.chatReads).toBe(0);
    });
});

describe('chat scroll guard: near-bottom check', () => {
    test('a missing chat element counts as near the bottom', () => {
        const { guard } = createGuard({ chat: null });

        expect(guard.isNearBottom()).toBe(true);
        expect(guard.isNearBottom(0)).toBe(true);
    });

    test('the view is near the bottom up to 24 px above it, and not at 25 px', () => {
        const { guard, state } = createGuard();

        state.chat = geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
        expect(guard.isNearBottom()).toBe(true);

        state.chat = geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1476 });
        expect(guard.isNearBottom()).toBe(true);

        state.chat = geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1475 });
        expect(guard.isNearBottom()).toBe(false);
    });

    test('a view 24 px past the bottom, as iOS rubber-banding gives, is still near it', () => {
        const { guard } = createGuard({ chat: geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1524 }) });

        expect(guard.isNearBottom()).toBe(true);
    });

    test('a threshold argument replaces the 24 px default', () => {
        const { guard } = createGuard({ chat: geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1400 }) });

        expect(guard.isNearBottom()).toBe(false);
        expect(guard.isNearBottom(100)).toBe(true);
        expect(guard.isNearBottom(99)).toBe(false);
    });

    test('the chat element is read at every call', () => {
        const { guard, state } = createGuard();

        state.chat = geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 0 });
        expect(guard.isNearBottom()).toBe(false);

        state.chat = geometry({ scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
        expect(guard.isNearBottom()).toBe(true);
        expect(state.chatReads).toBe(2);
    });
});

describe('chat scroll guard: render batch size', () => {
    test('a mobile layout renders at most 8 messages in a batch', () => {
        installWindow({ matchMedia: matchMediaFor(true) });
        const { guard } = createGuard({ mobile: false });

        expect(guard.renderBatchSize(100)).toBe(8);
        expect(guard.renderBatchSize(8)).toBe(8);
        expect(guard.renderBatchSize(7)).toBe(7);
        expect(guard.renderBatchSize(0)).toBe(0);
    });

    test('a mobile device on a wide viewport also renders in batches of 8', () => {
        installWindow({ matchMedia: matchMediaFor(false) });
        const { guard } = createGuard({ mobile: true });

        expect(guard.renderBatchSize(100)).toBe(8);
    });

    test('a desktop layout renders every message in one batch', () => {
        installWindow({ matchMedia: matchMediaFor(false) });
        const { guard } = createGuard({ mobile: false });

        expect(guard.renderBatchSize(100)).toBe(100);
        expect(guard.renderBatchSize(0)).toBe(0);
    });
});

describe('chat scroll guard: scroll flags', () => {
    test('the flags start at their idle values', () => {
        const { guard } = createGuard();

        expect(guard.state).toEqual({
            scrollLock: false,
            scrollLockImmunityUntil: 0,
            mobileChatTouchScrolling: false,
            mobileChatManualScrollSuppressedUntil: 0,
            mobileChatBottomPinUntil: 0,
            mobileStreamingBottomPinFrame: 0,
            mobileStreamingBottomPinTimer: 0,
            mobileStreamingBottomPinSettle: false,
            mobileStreamingBottomPinSmooth: false,
            lastMobileStreamingBottomPinAt: 0,
            chatLoadBottomLockUntil: 0,
            chatLoadBottomPinFrame: 0,
            chatLastBottomPinScrollTop: 0,
            lastChatPointerUpAt: 0,
        });
    });

    test('each guard owns its own flags', () => {
        const first = createGuard().guard;
        const second = createGuard().guard;

        first.state.scrollLock = true;

        expect(second.state.scrollLock).toBe(false);
    });
});
