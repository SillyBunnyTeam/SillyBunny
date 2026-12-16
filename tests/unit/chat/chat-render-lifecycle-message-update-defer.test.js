/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    installScrollGeometry,
    makeChatMessage,
} from '../../support/util/chat-scroll-runtime.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const MOBILE_UPDATE_DELAY_MS = 24;
const FRAME_MS = 16;
const SETTLE_MS = 200;

async function startChatWithOneMessage({ isMobile }) {
    const runtime = await createChatScrollRuntime({ isMobile });
    const geom = installScrollGeometry(document.getElementById('chat'));
    jest.useFakeTimers();
    const message = makeChatMessage(0, { mes: 'Initial text' });
    runtime.script.chat.push(message);
    runtime.script.addOneMessage(message);
    message.mes = 'Updated text';
    return { runtime, message, geom };
}

const readMessageText = () => document.querySelector('#chat .mes[mesid="0"] .mes_text').textContent;

describe('message block updates are deferred on a mobile layout unless a send is in progress, through script.js', () => {
    test('mobile: the update waits for the queue timer and the next frame', async () => {
        const { runtime, message } = await startChatWithOneMessage({ isMobile: true });

        const settled = runtime.script.updateMessageBlock(0, message);
        expect(readMessageText()).toContain('Initial text');

        await jest.advanceTimersByTimeAsync(MOBILE_UPDATE_DELAY_MS - 1);
        expect(readMessageText()).toContain('Initial text');

        await jest.advanceTimersByTimeAsync(1 + 16);
        await settled;
        expect(readMessageText()).toContain('Updated text');
    });

    test('mobile: a deferred update at the bottom pins after the repaint and again 200 ms later', async () => {
        const { runtime, message, geom } = await startChatWithOneMessage({ isMobile: true });
        await jest.advanceTimersByTimeAsync(SETTLE_MS * 2);
        geom.writes.length = 0;

        const settled = runtime.script.updateMessageBlock(0, message);
        await jest.advanceTimersByTimeAsync(MOBILE_UPDATE_DELAY_MS + FRAME_MS * 2);
        await settled;
        const writesAfterRepaint = geom.writes.length;
        expect(writesAfterRepaint).toBeGreaterThan(0);

        await jest.advanceTimersByTimeAsync(SETTLE_MS);
        expect(geom.writes.length).toBeGreaterThan(writesAfterRepaint);
    });

    test('mobile: while a send is in progress the update is applied at once', async () => {
        const { runtime, message } = await startChatWithOneMessage({ isMobile: true });
        runtime.script.setSendButtonState(true);

        await runtime.script.updateMessageBlock(0, message);

        expect(readMessageText()).toContain('Updated text');
    });

    test('desktop: the update is applied at once', async () => {
        const { runtime, message } = await startChatWithOneMessage({ isMobile: false });

        await runtime.script.updateMessageBlock(0, message);

        expect(readMessageText()).toContain('Updated text');
    });
});
