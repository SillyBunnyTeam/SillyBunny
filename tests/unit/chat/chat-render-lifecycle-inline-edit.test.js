/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    installScrollGeometry,
    makeChatMessage,
} from '../../support/util/chat-scroll-runtime.js';
import { event_types } from '../../../public/scripts/events.js';

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    cleanupChatScrollRuntime();
});

const MANUAL_SCROLL_WINDOW_MS = 1400;

async function startEditedChat({ isMobile }) {
    const runtime = await createChatScrollRuntime({ isMobile });
    const geom = installScrollGeometry(document.getElementById('chat'), { scrollHeight: 2000, clientHeight: 500, scrollTop: 300 });
    jest.useFakeTimers();
    runtime.script.chat.push(makeChatMessage(0));
    runtime.script.addOneMessage(runtime.script.chat[0]);
    await runtime.script.messageEdit(0);
    geom.writes.length = 0;
    return { runtime, geom };
}

describe('inline message edit as a reader takeover through script.js', () => {
    test.each([
        { elapsed: MANUAL_SCROLL_WINDOW_MS - 1, expectedWrites: 0 },
        { elapsed: MANUAL_SCROLL_WINDOW_MS, expectedWrites: 1 },
        { elapsed: MANUAL_SCROLL_WINDOW_MS + 1, expectedWrites: 1 },
    ])('mobile: a bottom scroll $elapsed ms after the editor opens writes $expectedWrites time(s)', async ({ elapsed, expectedWrites }) => {
        const { runtime, geom } = await startEditedChat({ isMobile: true });

        await jest.advanceTimersByTimeAsync(elapsed);
        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(expectedWrites);
    });

    test('Done closes the editor without saving when its textarea is gone', async () => {
        const runtime = await createChatScrollRuntime({ isMobile: false });
        runtime.script.chat.push(makeChatMessage(0));
        runtime.script.addOneMessage(runtime.script.chat[0]);
        await runtime.script.messageEdit(0);
        const message = document.querySelector('#chat .mes[mesid="0"]');
        const doneButton = document.createElement('div');
        doneButton.className = 'mes_edit_done';
        message.querySelector('.mes_block').append(doneButton);
        message.querySelector('.edit_textarea').remove();
        const edited = jest.fn();
        const updated = jest.fn();
        runtime.eventSource.on(event_types.MESSAGE_EDITED, edited);
        runtime.eventSource.on(event_types.MESSAGE_UPDATED, updated);

        doneButton.click();
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(edited).not.toHaveBeenCalled();
        expect(updated).toHaveBeenCalledWith(0);
        expect(message.querySelector('.mes_text').textContent).toContain('Message 0');
        expect(runtime.script.chat[0].mes).toBe('Message 0');
    });

    test('desktop: opening the editor does not hold back the bottom scroll', async () => {
        const { runtime, geom } = await startEditedChat({ isMobile: false });

        runtime.script.scrollChatToBottom();

        expect(geom.writes).toHaveLength(1);
    });
});
