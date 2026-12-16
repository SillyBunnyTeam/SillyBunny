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

const FRAME_MS = 16;
const SETTLE_MS = 200;

describe('a new stream resumes the follow, through script.js', () => {
    test('a view that the reader locked before the stream starts is followed again once the stream is running', async () => {
        const stream = createGatedStream();
        const runtime = await createChatScrollRuntime({ isMobile: false, stream: true, sendOpenAIRequest: stream.sendOpenAIRequest });
        const chatEl = document.getElementById('chat');
        const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
        jest.useFakeTimers();
        runtime.script.chat.push(makeChatMessage(0, { is_user: true, name: 'User' }));
        runtime.script.addOneMessage(runtime.script.chat[0]);
        await jest.advanceTimersByTimeAsync(SETTLE_MS + FRAME_MS);

        geom.setScrollTop(300);
        fireEvent(chatEl, 'scroll');

        const generation = runtime.script.Generate('normal');
        await jest.advanceTimersByTimeAsync(50);
        stream.push('Hello');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
        geom.setScrollTop(300);
        geom.writes.length = 0;

        stream.push('Hello world');
        await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

        expect(geom.writes.length).toBeGreaterThan(0);

        stream.finish();
        await jest.advanceTimersByTimeAsync(SETTLE_MS * 2);
        await generation;
    });
});
