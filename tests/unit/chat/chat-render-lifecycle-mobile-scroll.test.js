/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    createGatedStream,
    fireEvent,
    installScrollGeometry,
    makeChatMessage,
    recordAnimationFrameRequests,
} from '../../support/util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const MANUAL_SCROLL_WINDOW_MS = 1400;
const BOTTOM_PIN_WINDOW_MS = 1500;
const SEND_SETTLE_MS = 200;
const STREAMING_PIN_INTERVAL_MS = 750;
const FRAME_MS = 16;

async function startMobileChat(distanceFromBottom, options = {}) {
    const runtime = await createChatScrollRuntime({ isMobile: true, ...options });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - distanceFromBottom });
    jest.useFakeTimers();
    return { runtime, chatEl, geom };
}

function appendTailMessage(runtime, index) {
    const message = makeChatMessage(index);
    runtime.script.chat.push(message);
    runtime.script.addOneMessage(message);
}

describe('mobile manual-scroll guard through script.js', () => {
    test('the bottom scroll is refused while a touch is active and for 1400 ms after the last touch event, then allowed', async () => {
        const { runtime, chatEl, geom } = await startMobileChat(400);

        fireEvent(chatEl, 'touchstart');
        await jest.advanceTimersByTimeAsync(100);
        fireEvent(chatEl, 'touchmove');
        await jest.advanceTimersByTimeAsync(5000);

        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(0);

        fireEvent(chatEl, 'touchend');
        await jest.advanceTimersByTimeAsync(MANUAL_SCROLL_WINDOW_MS - 1);
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(0);

        await jest.advanceTimersByTimeAsync(1);
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(1);
        expect(geom.getScrollTop()).toBe(geom.bottom());
    });

    test('a touch near the bottom blocks the bottom scroll while it lasts and releases it at touchend', async () => {
        const { runtime, chatEl, geom } = await startMobileChat(20);

        fireEvent(chatEl, 'touchstart');
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(0);

        fireEvent(chatEl, 'touchend');
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(1);
    });

    test.each([
        [25, 0],
        [24, 1],
    ])('after touchend a view %i px above the bottom is scrolled %i time(s) inside the window', async (distance, expectedWrites) => {
        const { runtime, chatEl, geom } = await startMobileChat(distance);

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(expectedWrites);
    });

    test.each([
        [MANUAL_SCROLL_WINDOW_MS - 1, 0],
        [MANUAL_SCROLL_WINDOW_MS, 1],
        [MANUAL_SCROLL_WINDOW_MS + 1, 1],
    ])('a tail append %i ms after touchend pins %i time(s) at once', async (elapsed, immediateWrites) => {
        const { runtime, chatEl, geom } = await startMobileChat(10);

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await jest.advanceTimersByTimeAsync(elapsed);
        appendTailMessage(runtime, 0);

        expect(geom.writes).toHaveLength(immediateWrites);

        // Inside the window the frame still scrolls a near-bottom view; the pin that follows a settled view does not wait for it.
        await jest.advanceTimersByTimeAsync(FRAME_MS);
        expect(geom.writes.length).toBeGreaterThan(0);
    });

    test('touchcancel releases an active touch into a fresh 1400 ms manual-scroll window', async () => {
        const { runtime, chatEl, geom } = await startMobileChat(400);

        fireEvent(chatEl, 'touchstart');
        await jest.advanceTimersByTimeAsync(5000);
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(0);

        fireEvent(chatEl, 'touchcancel');
        await jest.advanceTimersByTimeAsync(MANUAL_SCROLL_WINDOW_MS - 1);
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(0);

        await jest.advanceTimersByTimeAsync(1);
        runtime.script.scrollChatToBottom();
        expect(geom.writes).toHaveLength(1);
    });

    test.each([
        [MANUAL_SCROLL_WINDOW_MS - 1, 0],
        [MANUAL_SCROLL_WINDOW_MS, 1],
    ])('a wheel event on #chat suppresses bottom scrolling for 1400 ms: %i ms later writes %i time(s)', async (elapsed, expectedWrites) => {
        const { runtime, chatEl, geom } = await startMobileChat(400);

        fireEvent(chatEl, 'wheel');
        await jest.advanceTimersByTimeAsync(elapsed);
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(expectedWrites);
    });
});

describe('mobile bottom pin through script.js', () => {
    test('a tail append at the bottom writes at once, at the next frame, and again after 200 ms', async () => {
        const { runtime, geom } = await startMobileChat(0);
        const startedAt = Date.now();

        appendTailMessage(runtime, 0);
        expect(geom.writes).toHaveLength(1);

        await jest.advanceTimersByTimeAsync(FRAME_MS);
        expect(geom.writes).toHaveLength(2);

        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS - FRAME_MS - 1);
        expect(Date.now() - startedAt).toBe(SEND_SETTLE_MS - 1);
        expect(geom.writes).toHaveLength(2);

        await jest.advanceTimersByTimeAsync(1);
        expect(geom.writes).toHaveLength(3);
    });

    test('a touch that closes the pin window before 200 ms cancels the settle write', async () => {
        const { runtime, chatEl, geom } = await startMobileChat(0);

        appendTailMessage(runtime, 0);
        await jest.advanceTimersByTimeAsync(100);
        fireEvent(chatEl, 'touchstart');
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);

        expect(geom.writes).toHaveLength(2);
    });

    test.each([
        [BOTTOM_PIN_WINDOW_MS - 1, 1],
        [BOTTOM_PIN_WINDOW_MS, 0],
    ])('a tail append %i ms after a pin still pins a view the reader moved up silently: %i write(s) at once', async (elapsed, immediateWrites) => {
        const { runtime, geom } = await startMobileChat(0);

        appendTailMessage(runtime, 0);
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS + FRAME_MS);
        geom.setScrollTop(300);
        await jest.advanceTimersByTimeAsync(elapsed - SEND_SETTLE_MS - FRAME_MS);
        const writesBefore = geom.writes.length;

        appendTailMessage(runtime, 1);

        expect(geom.writes.length - writesBefore).toBe(immediateWrites);
        await jest.advanceTimersByTimeAsync(FRAME_MS);
        expect(geom.writes.length - writesBefore).toBe(immediateWrites === 1 ? 2 : 0);
    });
});

describe('mobile regenerate bottom pin through script.js', () => {
    test.each([
        [true, 1],
        [false, 0],
    ])('with regenerate=%s a view moved up inside the manual-scroll window is scrolled %i time(s) by a plain bottom scroll', async (regenerate, expectedWrites) => {
        const stream = createGatedStream();
        const { runtime, chatEl, geom } = await startMobileChat(0, { stream: true, sendOpenAIRequest: stream.sendOpenAIRequest });
        runtime.script.chat.push(makeChatMessage(0, { is_user: true, name: 'User' }), makeChatMessage(1));
        runtime.script.addOneMessage(runtime.script.chat[0]);
        runtime.script.addOneMessage(runtime.script.chat[1]);
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS + FRAME_MS);

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        await jest.advanceTimersByTimeAsync(100);
        const generation = regenerate ? runtime.script.Generate('regenerate') : null;
        await jest.advanceTimersByTimeAsync(50);

        geom.setScrollTop(300);
        const writesBefore = geom.writes.length;
        runtime.script.scrollChatToBottom();

        expect(geom.writes.length - writesBefore).toBe(expectedWrites);

        if (generation) {
            stream.finish();
            await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);
            await generation;
        }
    });
});

async function startMobileStream(options = {}) {
    const stream = createGatedStream();
    const started = await startMobileChat(0, { stream: true, sendOpenAIRequest: stream.sendOpenAIRequest, ...options });
    started.runtime.script.chat.push(makeChatMessage(0, { is_user: true, name: 'User' }));
    started.runtime.script.addOneMessage(started.runtime.script.chat[0]);
    await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS + FRAME_MS);

    const frameRequests = recordAnimationFrameRequests();
    const generation = started.runtime.script.Generate('normal');
    await jest.advanceTimersByTimeAsync(50);

    const smoothPins = () => started.geom.writes.filter(write => write.behavior === 'smooth');
    return { ...started, stream, generation, smoothPins, frameRequests };
}

describe('mobile streaming bottom pin through script.js', () => {
    test('the first tick pins at the next frame and a tick inside 750 ms is deferred by a timer that fires 750 ms after that pin', async () => {
        const { geom, stream, generation, smoothPins, frameRequests } = await startMobileStream();

        stream.push('Hello');
        await jest.advanceTimersByTimeAsync(FRAME_MS);
        expect(smoothPins()).toHaveLength(1);
        const firstPinAt = smoothPins()[0].at;
        const advanceToAfterFirstPin = (elapsed) => jest.advanceTimersByTimeAsync(firstPinAt + elapsed - Date.now());

        await advanceToAfterFirstPin(20);
        stream.push('Hello world');
        await advanceToAfterFirstPin(STREAMING_PIN_INTERVAL_MS - FRAME_MS);
        expect(smoothPins()).toHaveLength(1);

        // The throttle timer asks for the pin frame in its own callback, so the request time is the timer's firing time.
        await advanceToAfterFirstPin(STREAMING_PIN_INTERVAL_MS + FRAME_MS);
        expect(frameRequests).toContain(firstPinAt + STREAMING_PIN_INTERVAL_MS);
        expect(frameRequests).not.toContain(firstPinAt + STREAMING_PIN_INTERVAL_MS - 1);
        expect(frameRequests).not.toContain(firstPinAt + STREAMING_PIN_INTERVAL_MS + 1);
        expect(smoothPins()).toHaveLength(2);
        expect(geom.getScrollTop()).toBe(geom.bottom());

        stream.finish();
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);
        await generation;
    });

    test('a deferred pin does not fire after a reader touch', async () => {
        const { chatEl, stream, generation, smoothPins } = await startMobileStream();

        stream.push('Hello');
        await jest.advanceTimersByTimeAsync(FRAME_MS);
        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(100);
        expect(smoothPins()).toHaveLength(1);

        fireEvent(chatEl, 'touchstart');
        await jest.advanceTimersByTimeAsync(STREAMING_PIN_INTERVAL_MS * 3);

        expect(smoothPins()).toHaveLength(1);

        fireEvent(chatEl, 'touchend');
        stream.finish();
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);
        await generation;
    });

    test('the final tick drops the deferred pin and pins at the next frame without smooth scrolling', async () => {
        const { geom, stream, generation, smoothPins } = await startMobileStream();

        stream.push('Hello');
        await jest.advanceTimersByTimeAsync(FRAME_MS);
        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(100);
        expect(smoothPins()).toHaveLength(1);

        const finishedAt = Date.now();
        stream.finish();
        await jest.advanceTimersByTimeAsync(STREAMING_PIN_INTERVAL_MS * 2);
        await generation;

        expect(smoothPins()).toHaveLength(1);
        expect(geom.writesSince(finishedAt).length).toBeGreaterThan(0);
    });

    test('an Android user agent pins intermediate ticks without smooth scrolling', async () => {
        const userAgent = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36');
        const { geom, stream, generation, smoothPins } = await startMobileStream();

        const pushedAt = Date.now();
        stream.push('Hello');
        await jest.advanceTimersByTimeAsync(FRAME_MS);

        expect(userAgent).toHaveBeenCalled();
        expect(smoothPins()).toHaveLength(0);
        expect(geom.writesSince(pushedAt).filter(write => write.kind === 'set').length).toBeGreaterThan(0);

        stream.finish();
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);
        await generation;
    });
});
