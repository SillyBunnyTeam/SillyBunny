/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    createGatedStream,
    installScrollGeometry,
    makeChatMessage,
} from '../../support/util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const SETTLE_MS = 200;
const FRAME_MS = 16;

async function startDesktopStream(distanceFromBottom) {
    const stream = createGatedStream();
    const runtime = await createChatScrollRuntime({ isMobile: false, stream: true, sendOpenAIRequest: stream.sendOpenAIRequest });
    const geom = installScrollGeometry(document.getElementById('chat'), { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - distanceFromBottom });
    jest.useFakeTimers();
    runtime.script.chat.push(makeChatMessage(0, { is_user: true, name: 'User' }));
    runtime.script.addOneMessage(runtime.script.chat[0]);
    await jest.advanceTimersByTimeAsync(SETTLE_MS + FRAME_MS);

    const generation = runtime.script.Generate('normal');
    await jest.advanceTimersByTimeAsync(50);
    geom.writes.length = 0;
    return { geom, stream, generation };
}

describe('desktop streaming follow through script.js', () => {
    test.each([0, 400])('a streaming tick scrolls the chat to the bottom on a desktop layout with the view %i px above it', async (distanceFromBottom) => {
        const { geom, stream, generation } = await startDesktopStream(distanceFromBottom);

        // The first chunk creates the message and scrolls through the stream-start route. The later tick is the one
        // that goes through `onProgressStreaming`.
        stream.push('Hello');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
        geom.setScrollTop(1500 - distanceFromBottom);
        geom.writes.length = 0;

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.getScrollTop()).toBe(geom.bottom());

        stream.finish();
        await jest.advanceTimersByTimeAsync(SETTLE_MS * 2);
        await generation;
    });

    test('the final streaming tick scrolls the chat to the bottom on a desktop layout with the view above it', async () => {
        const { geom, stream, generation } = await startDesktopStream(400);

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 4);
        geom.setScrollTop(1100);
        geom.writes.length = 0;

        stream.finish();
        await jest.advanceTimersByTimeAsync(SETTLE_MS * 2);
        await generation;

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.getScrollTop()).toBe(geom.bottom());
    });
});
