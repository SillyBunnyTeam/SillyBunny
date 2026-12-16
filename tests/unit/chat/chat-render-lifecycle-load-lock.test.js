/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    createGatedStream,
    fireEvent,
    installScrollGeometry,
    loadChatUnderFakeTimers,
    makeChatMessage,
    recordAnimationFrameRequests,
} from '../../support/util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const FRAME_MS = 16;
const LOAD_SETTLE_DELAYS_MS = [80, 250, 400, 900, 1600, 2400];
const LOAD_LOCK_MS = 2650;
const LOAD_PIN_WINDOW_MS = 2850;
const STREAM_START_IMMUNITY_MS = 500;
const SEND_SETTLE_MS = 200;

describe('chat-load bottom lock through script.js', () => {
    test.each([
        ['mobile', true],
        ['desktop', false],
    ])('%s: the load pins again at each of the six settle delays, each timer fires on its delay and its frame writes', async (_label, isMobile) => {
        const { geom, loadedAt, advanceToAfterLoad } = await loadChatUnderFakeTimers({ isMobile });
        const frameRequests = recordAnimationFrameRequests();

        const writesAtLoad = geom.writes.length;
        await advanceToAfterLoad(FRAME_MS);
        let expectedWrites = writesAtLoad + 1;
        expect(geom.writes).toHaveLength(expectedWrites);

        for (const delayMs of LOAD_SETTLE_DELAYS_MS) {
            await advanceToAfterLoad(delayMs - 1);
            expect(geom.writes).toHaveLength(expectedWrites);

            await advanceToAfterLoad(delayMs + FRAME_MS);
            expectedWrites += 1;
            expect(geom.writes).toHaveLength(expectedWrites);
        }

        // A settle timer asks for its pin frame in its own callback, so the request time is the timer's firing time.
        for (const delayMs of LOAD_SETTLE_DELAYS_MS) {
            expect(frameRequests).toContain(loadedAt + delayMs);
        }

        await advanceToAfterLoad(LOAD_LOCK_MS + 1000);
        expect(geom.writes).toHaveLength(expectedWrites);
    });

    test.each([
        [LOAD_LOCK_MS - 1, 1],
        [LOAD_LOCK_MS, 0],
    ])('content growth %i ms after the load is re-pinned by the scroll handler: %i write(s)', async (elapsed, expectedWrites) => {
        const { geom, chatEl, advanceToAfterLoad } = await loadChatUnderFakeTimers();

        await advanceToAfterLoad(elapsed);
        const writesBefore = geom.writes.length;
        geom.setScrollHeight(2800);
        fireEvent(chatEl, 'scroll');

        expect(geom.writes.length - writesBefore).toBe(expectedWrites);
    });

    test('a scroll event from above the last pin clears the lock, so the later settle timers write nothing', async () => {
        const { geom, chatEl, advanceToAfterLoad } = await loadChatUnderFakeTimers();

        await advanceToAfterLoad(FRAME_MS);
        geom.setScrollTop(100);
        fireEvent(chatEl, 'scroll');
        const writesBefore = geom.writes.length;
        await advanceToAfterLoad(LOAD_LOCK_MS + 1000);

        expect(geom.writes).toHaveLength(writesBefore);
        expect(geom.getScrollTop()).toBe(100);
    });

    test.each(['touchstart', 'wheel'])('a %s on the chat clears the lock, so the later settle timers write nothing', async (eventType) => {
        const { geom, chatEl, advanceToAfterLoad } = await loadChatUnderFakeTimers();

        await advanceToAfterLoad(FRAME_MS);
        fireEvent(chatEl, eventType);
        const writesBefore = geom.writes.length;
        await advanceToAfterLoad(LOAD_LOCK_MS + 1000);

        expect(geom.writes).toHaveLength(writesBefore);
    });

    test('clearChat clears the lock, so the settle timers that are still queued write nothing', async () => {
        const { runtime, geom, advanceToAfterLoad } = await loadChatUnderFakeTimers();

        await advanceToAfterLoad(FRAME_MS);
        await runtime.script.clearChat();
        const writesBefore = geom.writes.length;
        await advanceToAfterLoad(LOAD_LOCK_MS + 1000);

        expect(geom.writes).toHaveLength(writesBefore);
    });

    test.each([
        [LOAD_PIN_WINDOW_MS - 1, 1],
        [LOAD_PIN_WINDOW_MS, 0],
    ])('mobile: a tail append %i ms after the load pins a view the reader moved up silently: %i write(s) at once', async (elapsed, immediateWrites) => {
        const { runtime, geom, advanceToAfterLoad } = await loadChatUnderFakeTimers({ isMobile: true });

        await advanceToAfterLoad(LOAD_LOCK_MS + 100);
        geom.setScrollTop(300);
        await advanceToAfterLoad(elapsed);
        const writesBefore = geom.writes.length;

        const message = makeChatMessage(10);
        runtime.script.chat.push(message);
        runtime.script.addOneMessage(message);

        expect(geom.writes.length - writesBefore).toBe(immediateWrites);
    });
});

async function startDesktopStream(options = {}) {
    const stream = createGatedStream();
    const runtime = await createChatScrollRuntime({ isMobile: false, stream: true, sendOpenAIRequest: stream.sendOpenAIRequest, ...options });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    jest.useFakeTimers();

    runtime.script.chat.push(makeChatMessage(0, { is_user: true, name: 'User' }));
    runtime.script.addOneMessage(runtime.script.chat[0]);
    await jest.advanceTimersByTimeAsync(FRAME_MS);

    const frameRequests = recordAnimationFrameRequests();
    const generation = runtime.script.Generate('normal');
    await jest.advanceTimersByTimeAsync(50);
    // onStartStreaming starts scroll-lock immunity through chatScroll.streamStarted() and then queues the final startup frame request.
    const streamStartedAt = frameRequests.at(-1);
    expect(streamStartedAt).toBeDefined();

    const advanceToAfterStreamStart = (elapsed) => jest.advanceTimersByTimeAsync(streamStartedAt + elapsed - Date.now());
    const tick = async (text) => {
        const writesBefore = geom.writes.length;
        stream.push(text);
        await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
        return geom.writes.length - writesBefore;
    };
    const finish = async () => {
        stream.finish();
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);
        await generation;
    };

    return { runtime, chatEl, geom, advanceToAfterStreamStart, tick, finish };
}

describe('scroll lock through the scroll handler and streaming ticks', () => {
    test.each([true, false])('scrolling up after the stream-start immunity locks the view, and scrolling back within 24 px resumes the follow (rollout=%s)', async (rolloutEnabled) => {
        const { chatEl, geom, advanceToAfterStreamStart, tick, finish } = await startDesktopStream({ rolloutEnabled });

        await advanceToAfterStreamStart(STREAM_START_IMMUNITY_MS + 200);
        expect(await tick('one')).toBeGreaterThan(0);

        geom.setScrollTop(300);
        fireEvent(chatEl, 'scroll');
        expect(await tick('one two')).toBe(0);

        geom.setScrollTop(geom.bottom() - 25);
        fireEvent(chatEl, 'scroll');
        expect(await tick('one two three')).toBe(0);

        geom.setScrollTop(geom.bottom() - 24);
        fireEvent(chatEl, 'scroll');
        expect(await tick('one two three four')).toBeGreaterThan(0);

        await finish();
    });

    test.each([
        { elapsed: STREAM_START_IMMUNITY_MS - 1, expectedLocked: false },
        { elapsed: STREAM_START_IMMUNITY_MS, expectedLocked: true },
    ])('a scroll event $elapsed ms after the stream starts locks follow: $expectedLocked', async ({ elapsed, expectedLocked }) => {
        const { chatEl, geom, advanceToAfterStreamStart, tick, finish } = await startDesktopStream();

        await advanceToAfterStreamStart(elapsed);
        geom.setScrollTop(300);
        fireEvent(chatEl, 'scroll');
        const writes = await tick('one');
        expect(writes === 0).toBe(expectedLocked);

        await finish();
    });

    test('waifu mode locks the view on every scroll event, even inside the immunity window and at the bottom', async () => {
        const { chatEl, tick, finish } = await startDesktopStream({ waifuMode: true });

        fireEvent(chatEl, 'scroll');
        expect(await tick('one')).toBe(0);

        await finish();
    });
});

describe('send scroll anchor through sendMessageAsUser', () => {
    test.each([
        { label: 'without a touch', touch: false, settleWrites: 1 },
        { label: 'with a touch before 200 ms', touch: true, settleWrites: 0 },
    ])('mobile $label: the settle scroll after 200 ms writes $settleWrites time(s)', async ({ touch, settleWrites }) => {
        const runtime = await createChatScrollRuntime({ isMobile: true });
        const chatEl = document.getElementById('chat');
        const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
        jest.useFakeTimers();

        const frameRequests = recordAnimationFrameRequests();
        const sentAt = Date.now();
        await runtime.script.sendMessageAsUser('Hello', '');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
        if (touch) {
            fireEvent(chatEl, 'touchstart');
            fireEvent(chatEl, 'touchend');
        }
        const writesBefore = geom.writes.length;

        await jest.advanceTimersByTimeAsync(sentAt + SEND_SETTLE_MS - 1 - Date.now());
        expect(geom.writes).toHaveLength(writesBefore);

        await jest.advanceTimersByTimeAsync(FRAME_MS + 1);
        expect(geom.writes.length - writesBefore).toBe(settleWrites);
        expect(frameRequests.includes(sentAt + SEND_SETTLE_MS)).toBe(!touch);
        expect(frameRequests).not.toContain(sentAt + SEND_SETTLE_MS - 1);
    });
});
