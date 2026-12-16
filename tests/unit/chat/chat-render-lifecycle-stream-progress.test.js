/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    createGatedStream,
    fireEvent,
    installScrollGeometry,
    makeChatMessage,
} from '../../support/util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const BOTTOM_PIN_WINDOW_MS = 1500;
const SEND_SETTLE_MS = 200;
const FRAME_MS = 16;
const GROWTH_PX = 400;

/**
 * A phone chat that streams a reply. The first chunk creates the message. `growBeforeScroll` makes the next chunk
 * grow the chat while `onProgressStreaming` runs: `setFirstSwipe` is the last call before it scrolls, so the scroll
 * decision sees the grown chat, the way it sees a chunk that has just been rendered.
 */
async function startStream({ rolloutEnabled, reduceWork = false }) {
    const stream = createGatedStream();
    const runtime = await createChatScrollRuntime({ isMobile: true, rolloutEnabled, stream: true, sendOpenAIRequest: stream.sendOpenAIRequest });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    if (reduceWork) {
        // The platform check reads the user agent and the setting, which is the same input that the app has on a phone.
        jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Mobile');
        runtime.state.power_user.android_reduce_streaming_work = true;
    }
    jest.useFakeTimers();
    runtime.script.chat.push(makeChatMessage(0, { is_user: true, name: 'User' }));
    runtime.script.addOneMessage(runtime.script.chat[0]);
    await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS + FRAME_MS);

    const generation = runtime.script.Generate('normal');
    await jest.advanceTimersByTimeAsync(50);
    stream.push('Hello');
    await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

    let height = 2000;
    const growBeforeScroll = ({ onGrow = () => {}, growth = GROWTH_PX } = {}) => {
        const processor = runtime.script.streamingProcessor;
        const setFirstSwipe = processor.setFirstSwipe.bind(processor);
        processor.setFirstSwipe = (...args) => {
            setFirstSwipe(...args);
            height += growth;
            geom.setScrollHeight(height);
            onGrow();
        };
    };
    const finish = async () => {
        stream.finish();
        await jest.advanceTimersByTimeAsync(SEND_SETTLE_MS * 2);
        await generation;
    };

    return { runtime, chatEl, geom, stream, growBeforeScroll, finish };
}

describe.each([true, false])('a stream chunk that grows the chat, through script.js (rollout=%s)', (rolloutEnabled) => {
    test('a chunk that pushes the view more than 24 px from the bottom after the pin window keeps following', async () => {
        const { geom, stream, growBeforeScroll, finish } = await startStream({ rolloutEnabled });
        await jest.advanceTimersByTimeAsync(BOTTOM_PIN_WINDOW_MS + FRAME_MS);
        geom.setScrollTop(geom.bottom());
        growBeforeScroll();
        geom.writes.length = 0;

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.getScrollTop()).toBe(geom.bottom());

        await finish();
    });

    test('the final chunk after the pin window keeps following a view that its own growth pushed away', async () => {
        const { geom, stream, growBeforeScroll, finish } = await startStream({ rolloutEnabled });
        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);
        await jest.advanceTimersByTimeAsync(BOTTOM_PIN_WINDOW_MS + FRAME_MS);
        geom.setScrollTop(geom.bottom());
        growBeforeScroll();
        geom.writes.length = 0;

        await finish();

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.getScrollTop()).toBe(geom.bottom());
    });

    test('a chunk that starts while the view is away from the bottom uses the plain scroll, also when the view reaches the bottom meanwhile', async () => {
        const { geom, stream, growBeforeScroll, finish } = await startStream({ rolloutEnabled });
        await jest.advanceTimersByTimeAsync(BOTTOM_PIN_WINDOW_MS + FRAME_MS);
        geom.setScrollTop(geom.bottom() - GROWTH_PX);
        growBeforeScroll({ growth: 0, onGrow: () => geom.setScrollTop(geom.bottom()) });
        geom.writes.length = 0;

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.writes.filter(write => write.behavior === 'smooth')).toEqual([]);

        await finish();
    });

    test('a touch that starts while the chunk is processed stops the follow', async () => {
        const { chatEl, geom, stream, growBeforeScroll, finish } = await startStream({ rolloutEnabled });
        await jest.advanceTimersByTimeAsync(BOTTOM_PIN_WINDOW_MS + FRAME_MS);
        geom.setScrollTop(geom.bottom());
        growBeforeScroll({ onGrow: () => fireEvent(chatEl, 'touchstart') });
        geom.writes.length = 0;

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);

        expect(geom.writes).toEqual([]);

        fireEvent(chatEl, 'touchend');
        await finish();
    });
});

describe.each([true, false])('a stream on a platform that reduces streaming work, through script.js (rollout=%s)', (rolloutEnabled) => {
    test('an intermediate chunk on a phone layout writes no scroll, and the final chunk follows even after off-bottom growth', async () => {
        const { geom, stream, finish } = await startStream({ rolloutEnabled, reduceWork: true });
        await jest.advanceTimersByTimeAsync(BOTTOM_PIN_WINDOW_MS + FRAME_MS * 4);
        geom.setScrollTop(geom.bottom());
        geom.writes.length = 0;

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);

        expect(geom.writes).toEqual([]);

        // Reduced-work intermediate chunks skip setFirstSwipe, and jsdom does not lay out DOM growth. Raise scrollHeight here so finish() starts off-bottom.
        geom.setScrollHeight(2000 + GROWTH_PX);
        expect(geom.bottom() - geom.getScrollTop()).toBe(GROWTH_PX);

        await finish();

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.getScrollTop()).toBe(geom.bottom());
    });
});
