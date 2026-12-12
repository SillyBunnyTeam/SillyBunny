/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    fireEvent,
    installScrollGeometry,
    makeChatMessage,
} from './util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const FRAME_MS = 16;
const VIEWPORT_SETTLE_MS = 180;
const KEYBOARD_PX = 340;
const MANUAL_SCROLL_MS = 1400;

/**
 * A phone chat with one message. `openKeyboard` shrinks the chat by the keyboard height and sends the `visualViewport`
 * scroll and resize events, the way a mobile browser does. `growMessage` delivers a resize entry for the message block.
 */
async function startKeyboardChat({ distanceFromBottom, rolloutEnabled }) {
    const runtime = await createChatScrollRuntime({ isMobile: true, rolloutEnabled, installVisualViewport: true, installObservers: true });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 - distanceFromBottom });
    jest.useFakeTimers();
    runtime.script.chat.push(makeChatMessage(0));
    runtime.script.addOneMessage(runtime.script.chat[0]);
    await jest.advanceTimersByTimeAsync(3000);
    geom.setScrollTop(1500 - distanceFromBottom);

    const block = document.querySelector('#chat .mes[mesid="0"] .mes_block');
    const observer = runtime.resizeInstances.find(instance => instance.observed.has(block));
    expect(Boolean(observer)).toBe(rolloutEnabled);

    const openKeyboard = async () => {
        geom.setClientHeight(500 - KEYBOARD_PX);
        for (const type of ['resize', 'scroll']) {
            for (const listener of [...runtime.visualViewportListeners[type]]) {
                listener({ type });
            }
        }
        await jest.advanceTimersByTimeAsync(FRAME_MS + VIEWPORT_SETTLE_MS + FRAME_MS);
    };
    let height = 100;
    const growMessage = async () => {
        height += 50;
        observer.trigger([{ target: block, contentRect: { height } }]);
        await jest.advanceTimersByTimeAsync(FRAME_MS * 3);
    };

    return { runtime, chatEl, geom, openKeyboard, growMessage };
}

describe('opening the keyboard on a phone, through script.js (decision R22)', () => {
    test.each([true, false])('the viewport events alone never move the chat (rollout=%s)', async (rolloutEnabled) => {
        const { geom, openKeyboard } = await startKeyboardChat({ distanceFromBottom: 0, rolloutEnabled });
        geom.writes.length = 0;

        await openKeyboard();

        expect(geom.writes).toEqual([]);
        expect(geom.getScrollTop()).toBe(1500);
    });

    test('with the view at the bottom, a message resize after the keyboard opens re-pins the view to the new bottom', async () => {
        const { geom, openKeyboard, growMessage } = await startKeyboardChat({ distanceFromBottom: 0, rolloutEnabled: true });
        geom.writes.length = 0;

        await openKeyboard();
        await growMessage();

        expect(geom.writes.length).toBeGreaterThan(0);
        expect(geom.getScrollTop()).toBe(geom.bottom());
    });

    test('with the view above the bottom, the keyboard and a resize of the message leave the view where it is', async () => {
        const { geom, openKeyboard, growMessage } = await startKeyboardChat({ distanceFromBottom: 400, rolloutEnabled: true });
        geom.writes.length = 0;

        await openKeyboard();
        await growMessage();

        expect(geom.writes).toEqual([]);
        expect(geom.getScrollTop()).toBe(1100);
    });

    test.each([true, false])('a reader who has just touched the chat keeps the place through the keyboard events (rollout=%s)', async (rolloutEnabled) => {
        const { runtime, chatEl, geom, openKeyboard } = await startKeyboardChat({ distanceFromBottom: 400, rolloutEnabled });
        geom.writes.length = 0;

        fireEvent(chatEl, 'touchstart');
        fireEvent(chatEl, 'touchend');
        // The keyboard opens 100 ms before the touch window ends and the probe comes after it, so only the viewport handler keeps the reader's place.
        await jest.advanceTimersByTimeAsync(MANUAL_SCROLL_MS - 100);
        await openKeyboard();
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toEqual([]);
    });
});
