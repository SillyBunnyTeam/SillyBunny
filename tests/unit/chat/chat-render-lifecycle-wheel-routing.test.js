/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    fireEvent,
    installScrollGeometry,
    loadChatUnderFakeTimers,
    makeChatMessage,
} from '../../support/util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const FRAME_MS = 16;
const MANUAL_SCROLL_WINDOW_MS = 1400;
const VIEWPORT_SETTLE_MS = 180;
const VIEWPORT_SUPPRESS_MS = 500;
const LOAD_LOCK_MS = 2650;

function createWheel(init = {}) {
    return new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 0, deltaY: 60, deltaMode: 0, ...init });
}

async function startWheelChat({ scrollTop = 100, scrollHeight = 1200, clientHeight = 400 } = {}) {
    const runtime = await createChatScrollRuntime({ isMobile: false });
    const geom = installScrollGeometry(document.getElementById('chat'), { scrollHeight, clientHeight, scrollTop });
    return { runtime, geom };
}

function appendToChrome(chromeId, markup) {
    const host = document.getElementById(chromeId);
    host.insertAdjacentHTML('beforeend', markup);
    return host.lastElementChild;
}

describe('shell wheel routing through script.js', () => {
    test.each(['top-bar', 'form_sheld'])('a vertical wheel over #%s scrolls the chat, is clamped to the scroll range, and is prevented', async (chromeId) => {
        const { geom } = await startWheelChat({ scrollTop: 780 });
        const wheel = createWheel({ deltaY: 60 });

        document.getElementById(chromeId).dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
        expect(geom.getScrollTop()).toBe(800);
    });

    test('a wheel at the end of the scroll range is not routed, up or down', async () => {
        const { geom } = await startWheelChat({ scrollTop: 800 });
        const down = createWheel({ deltaY: 60 });
        document.getElementById('top-bar').dispatchEvent(down);
        expect(down.defaultPrevented).toBe(false);

        geom.setScrollTop(0);
        const up = createWheel({ deltaY: -60 });
        document.getElementById('top-bar').dispatchEvent(up);
        expect(up.defaultPrevented).toBe(false);
        expect(geom.getScrollTop()).toBe(0);
    });

    test.each([
        ['the ctrl key is held', { ctrlKey: true }],
        ['the meta key is held', { metaKey: true }],
        ['the wheel is as horizontal as it is vertical', { deltaX: 60, deltaY: 60 }],
        ['the wheel is more horizontal than vertical', { deltaX: 90, deltaY: 60 }],
    ])('a wheel over #top-bar is not routed when %s', async (_label, init) => {
        const { geom } = await startWheelChat();
        const wheel = createWheel(init);

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(geom.getScrollTop()).toBe(100);
    });

    test('a wheel that another capture listener already prevented is not routed', async () => {
        const { geom } = await startWheelChat();
        document.addEventListener('wheel', event => event.preventDefault(), { capture: true });
        const wheel = createWheel();

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(geom.getScrollTop()).toBe(100);
    });

    test.each([
        ['button', '<button></button>'],
        ['input', '<input>'],
        ['textarea', '<textarea></textarea>'],
        ['select', '<select></select>'],
        ['a', '<a href="#x">link</a>'],
        ['.popup', '<div class="popup"></div>'],
        ['dialog', '<dialog></dialog>'],
        ['.scrollableInner', '<div class="scrollableInner"></div>'],
        ['.inline-drawer-content', '<div class="inline-drawer-content"></div>'],
        ['.select2-container', '<div class="select2-container"></div>'],
        ['[contenteditable]', '<div contenteditable="true"></div>'],
        ['#left-nav-panel', '<div id="left-nav-panel"></div>'],
        ['#right-nav-panel', '<div id="right-nav-panel"></div>'],
    ])('a wheel over %s inside #top-bar is not routed', async (_selector, markup) => {
        const { geom } = await startWheelChat();
        const target = appendToChrome('top-bar', markup);
        const wheel = createWheel();

        target.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(geom.getScrollTop()).toBe(100);
    });

    test.each([
        ['auto', 600, 100, false],
        ['scroll', 600, 100, false],
        ['overlay', 600, 100, false],
        ['auto', 100, 100, true],
        ['visible', 600, 100, true],
    ])('a wheel over a child with overflow-y %s (scrollHeight %i, clientHeight %i) is routed: %s', async (overflowY, scrollHeight, clientHeight, routed) => {
        const { geom } = await startWheelChat();
        const scroller = appendToChrome('top-bar', `<div style="overflow-y: ${overflowY};"><span>text</span></div>`);
        Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight });
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => clientHeight });
        const wheel = createWheel();

        scroller.querySelector('span').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(routed);
        expect(geom.getScrollTop()).toBe(routed ? 160 : 100);
    });

    test.each(['top-bar', 'form_sheld'])('#%s being scrollable itself does not block the routing of a wheel over its children', async (chromeId) => {
        const { geom } = await startWheelChat();
        const chrome = document.getElementById(chromeId);
        chrome.style.overflowY = 'auto';
        Object.defineProperty(chrome, 'scrollHeight', { configurable: true, get: () => 600 });
        Object.defineProperty(chrome, 'clientHeight', { configurable: true, get: () => 100 });
        const child = appendToChrome(chromeId, '<span>text</span>');
        const wheel = createWheel();

        child.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
        expect(geom.getScrollTop()).toBe(160);
    });

    test('a wheel is not routed when the chat has no room to scroll', async () => {
        const { geom } = await startWheelChat({ scrollHeight: 400, clientHeight: 400, scrollTop: 0 });
        const wheel = createWheel();

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(geom.getScrollTop()).toBe(0);
    });

    test.each([
        { unit: 'pixels', init: { deltaMode: 0, deltaY: 60 }, expectedScrollTop: 160 },
        { unit: 'lines, 16 px each', init: { deltaMode: 1, deltaY: 5 }, expectedScrollTop: 180 },
        { unit: 'pages, one chat height each', init: { deltaMode: 2, deltaY: 1 }, expectedScrollTop: 500 },
    ])('a wheel in $unit moves the chat to scrollTop $expectedScrollTop', async ({ init, expectedScrollTop }) => {
        const { geom } = await startWheelChat();

        document.getElementById('top-bar').dispatchEvent(createWheel(init));

        expect(geom.getScrollTop()).toBe(expectedScrollTop);
    });

    test('a wheel over #sheld outside the two chrome bars is left alone', async () => {
        const { geom } = await startWheelChat();
        const wheel = createWheel();

        document.getElementById('sheld').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(geom.getScrollTop()).toBe(100);
    });

    test('a routed wheel clears the chat-load lock, so the settle timers stop pinning', async () => {
        const { geom, advanceToAfterLoad } = await loadChatUnderFakeTimers({ isMobile: false });
        await advanceToAfterLoad(FRAME_MS);
        geom.setScrollTop(100);

        const wheel = createWheel();
        document.getElementById('top-bar').dispatchEvent(wheel);
        expect(wheel.defaultPrevented).toBe(true);
        const writesAfterWheel = geom.writes.length;
        await advanceToAfterLoad(LOAD_LOCK_MS + 1000);

        expect(geom.writes).toHaveLength(writesAfterWheel);
    });
});

async function startViewportChat(options = {}) {
    const runtime = await createChatScrollRuntime({ isMobile: true, installVisualViewport: true, ...options });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1100 });
    jest.useFakeTimers();

    const fireViewport = (type) => {
        for (const listener of [...runtime.visualViewportListeners[type]]) {
            listener({ type });
        }
    };
    return { runtime, chatEl, geom, fireViewport };
}

describe('mobile viewport suppression through script.js', () => {
    // With the lifecycle on, ViewportCoordinator delivers the event on the next frame, and createMobileViewportObserver runs onViewportSettle 180 ms later. Both call the same handler, so the 500 ms hold lasts 180 ms plus 500 ms after that frame.
    test.each([
        { type: 'scroll', probeAfterFrame: VIEWPORT_SUPPRESS_MS, expectedWrites: 0 },
        { type: 'scroll', probeAfterFrame: VIEWPORT_SETTLE_MS + VIEWPORT_SUPPRESS_MS - 1, expectedWrites: 0 },
        { type: 'scroll', probeAfterFrame: VIEWPORT_SETTLE_MS + VIEWPORT_SUPPRESS_MS, expectedWrites: 1 },
        { type: 'resize', probeAfterFrame: VIEWPORT_SUPPRESS_MS, expectedWrites: 0 },
        { type: 'resize', probeAfterFrame: VIEWPORT_SETTLE_MS + VIEWPORT_SUPPRESS_MS - 1, expectedWrites: 0 },
        { type: 'resize', probeAfterFrame: VIEWPORT_SETTLE_MS + VIEWPORT_SUPPRESS_MS, expectedWrites: 1 },
    ])('lifecycle on: a viewport $type event holds suppression through the 180 ms settle plus 500 ms ($probeAfterFrame ms after frame writes $expectedWrites)', async ({ type, probeAfterFrame, expectedWrites }) => {
        const { runtime, chatEl, geom, fireViewport } = await startViewportChat({ rolloutEnabled: true });

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await jest.advanceTimersByTimeAsync(MANUAL_SCROLL_WINDOW_MS - 200);
        fireViewport(type);
        await jest.advanceTimersByTimeAsync(FRAME_MS);
        await jest.advanceTimersByTimeAsync(probeAfterFrame);
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(expectedWrites);
    });

    test.each([
        { type: 'scroll', probeAfter: VIEWPORT_SUPPRESS_MS - 1, expectedWrites: 0 },
        { type: 'scroll', probeAfter: VIEWPORT_SUPPRESS_MS, expectedWrites: 1 },
        { type: 'resize', probeAfter: VIEWPORT_SUPPRESS_MS - 1, expectedWrites: 0 },
        { type: 'resize', probeAfter: VIEWPORT_SUPPRESS_MS, expectedWrites: 1 },
    ])('lifecycle off: a viewport $type event holds suppression for 500 ms ($probeAfter ms later writes $expectedWrites)', async ({ type, probeAfter, expectedWrites }) => {
        const { runtime, chatEl, geom, fireViewport } = await startViewportChat({ rolloutEnabled: false });

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await jest.advanceTimersByTimeAsync(MANUAL_SCROLL_WINDOW_MS - 200);
        fireViewport(type);
        await jest.advanceTimersByTimeAsync(probeAfter);
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(expectedWrites);
    });

    test.each([true, false])('a viewport event after the suppression ended does not start a new one (rollout=%s)', async (rolloutEnabled) => {
        const { runtime, chatEl, geom, fireViewport } = await startViewportChat({ rolloutEnabled });

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await jest.advanceTimersByTimeAsync(MANUAL_SCROLL_WINDOW_MS + 1);
        fireViewport('scroll');
        fireViewport('resize');
        await jest.advanceTimersByTimeAsync(FRAME_MS + VIEWPORT_SETTLE_MS);
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(1);
    });

    test('clearChat resets the reader suppression when the lifecycle is on', async () => {
        const { runtime, chatEl, geom } = await startViewportChat({ rolloutEnabled: true });

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await runtime.script.clearChat();
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(1);
    });

    test('clearChat resets the reader suppression when the lifecycle is off', async () => {
        const { runtime, chatEl, geom } = await startViewportChat({ rolloutEnabled: false });

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await runtime.script.clearChat();
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(1);
    });

    const addedViewportListenerTypes = () => window.visualViewport.addEventListener.mock.calls.map(([type]) => type).sort();
    const viewportListenerTypesNotRemoved = () => {
        const removed = window.visualViewport.removeEventListener.mock.calls;
        return window.visualViewport.addEventListener.mock.calls
            .filter(([type, listener]) => !removed.some(([removedType, removedListener]) => removedType === type && removedListener === listener))
            .map(([type]) => type)
            .sort();
    };

    const pageHide = persisted => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));

    test.each([true, false])('rollout %s: a page that unloads removes the visualViewport listeners that it added', async (rolloutEnabled) => {
        await startViewportChat({ rolloutEnabled });

        pageHide(false);

        expect(addedViewportListenerTypes()).toEqual(['resize', 'scroll']);
        expect(viewportListenerTypesNotRemoved()).toEqual([]);
    });

    test.each([true, false])('rollout %s: a cancelled beforeunload keeps the viewport handling', async (rolloutEnabled) => {
        const { runtime } = await startViewportChat({ rolloutEnabled });

        runtime.$(window).trigger('beforeunload');

        expect(viewportListenerTypesNotRemoved()).toEqual(['resize', 'scroll']);
    });

    test.each([true, false])('rollout %s: a page that goes into the back/forward cache keeps the viewport handling', async (rolloutEnabled) => {
        await startViewportChat({ rolloutEnabled });

        pageHide(true);

        expect(viewportListenerTypesNotRemoved()).toEqual(['resize', 'scroll']);
    });
});

describe('render batch size through script.js', () => {
    test.each([
        { label: 'isMobile()', isMobile: true, narrowViewport: false, rolloutEnabled: true, firstBatch: 8 },
        { label: 'a narrow viewport', isMobile: false, narrowViewport: true, rolloutEnabled: true, firstBatch: 8 },
        { label: 'isMobile() with the lifecycle off', isMobile: true, narrowViewport: false, rolloutEnabled: false, firstBatch: 8 },
        { label: 'a wide desktop viewport', isMobile: false, narrowViewport: false, rolloutEnabled: true, firstBatch: 20 },
        { label: 'a wide desktop viewport with the lifecycle off', isMobile: false, narrowViewport: false, rolloutEnabled: false, firstBatch: 20 },
    ])('printMessages renders $firstBatch messages in its first batch on $label', async ({ isMobile, narrowViewport, rolloutEnabled, firstBatch }) => {
        const runtime = await createChatScrollRuntime({ isMobile, narrowViewport, rolloutEnabled, chatTruncation: 20, runReady: false });
        installScrollGeometry(document.getElementById('chat'), { scrollHeight: 2400, clientHeight: 400, scrollTop: 0 });
        jest.useFakeTimers();
        for (let i = 0; i < 20; i++) {
            runtime.script.chat.push(makeChatMessage(i));
        }

        const printing = runtime.script.printMessages();
        await jest.advanceTimersByTimeAsync(0);
        expect(document.querySelectorAll('#chat > .mes')).toHaveLength(firstBatch);

        await jest.advanceTimersByTimeAsync(FRAME_MS);
        expect(document.querySelectorAll('#chat > .mes')).toHaveLength(Math.min(firstBatch * 2, 20));

        await jest.advanceTimersByTimeAsync(FRAME_MS * 4);
        await printing;
        expect(document.querySelectorAll('#chat > .mes')).toHaveLength(20);
    });
});

describe('listener registration order through script.js', () => {
    test.each([true, false])('the init function binds the #chat and chrome listeners in this order with these options (rollout=%s)', async (rolloutEnabled) => {
        const recorded = [];

        await createChatScrollRuntime({ isMobile: true, rolloutEnabled, installVisualViewport: true, recordListeners: recorded });

        expect(recorded).toEqual([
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

    test.each([true, false])('the visualViewport listeners are bound for scroll and resize and are passive (rollout=%s)', async (rolloutEnabled) => {
        await createChatScrollRuntime({ isMobile: true, rolloutEnabled, installVisualViewport: true });

        const registrations = window.visualViewport.addEventListener.mock.calls;
        expect(registrations.map(([type]) => type).sort()).toEqual(['resize', 'scroll']);
        for (const [, , options] of registrations) {
            expect(options).toEqual({ passive: true });
        }
    });
});
