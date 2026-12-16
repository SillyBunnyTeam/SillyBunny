/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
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
const TAP_GRACE_MS = 400;

async function startObservedChat() {
    const runtime = await createChatScrollRuntime({ isMobile: false, installObservers: true });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    jest.useFakeTimers();
    runtime.script.chat.push(makeChatMessage(0));
    runtime.script.addOneMessage(runtime.script.chat[0]);
    await jest.advanceTimersByTimeAsync(FRAME_MS * 4);

    const block = document.querySelector('#chat .mes[mesid="0"] .mes_block');
    const observer = runtime.resizeInstances.find(instance => instance.observed.has(block));
    expect(observer).toBeTruthy();

    let height = 100;
    const growBlock = async () => {
        height += 50;
        geom.writes.length = 0;
        observer.trigger([{ target: block, contentRect: { height } }]);
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);
        return geom.writes.length;
    };

    return { chatEl, growBlock };
}

describe('growth after a tap through script.js', () => {
    test('a message that grows at the bottom with no tap before it pins the view', async () => {
        const { growBlock } = await startObservedChat();

        expect(await growBlock()).toBeGreaterThan(0);
    });

    test.each([
        { sinceTap: TAP_GRACE_MS - 1, pinned: false },
        { sinceTap: TAP_GRACE_MS, pinned: true },
    ])('growth $sinceTap ms after a pointer up pins the view: $pinned', async ({ sinceTap, pinned }) => {
        const { chatEl, growBlock } = await startObservedChat();

        fireEvent(chatEl, 'pointerup');
        await jest.advanceTimersByTimeAsync(sinceTap);
        const writes = await growBlock();

        expect(writes > 0).toBe(pinned);
    });
});
