/** @jest-environment jsdom */

import { describe, expect, test } from '@jest/globals';
import { updateReasoningTokenDisplay } from '../../../public/scripts/reasoning-token-accounting.js';

function mountMessage({ reasoningState, hasContent } = {}) {
    document.body.innerHTML = `
        <div id="chat">
            <article class="mes" ${reasoningState ? `data-reasoning-state="${reasoningState}"` : ''}>
                <div class="mesAvatarWrapper">
                    <div class="avatar"></div>
                    <span class="tokenCounterDisplay">84t</span>
                </div>
                <details class="mes_reasoning_details" ${hasContent ? 'data-has-content="true"' : ''}>
                    <summary class="mes_reasoning_summary">
                        <div class="mes_reasoning_header">
                            <span class="mes_reasoning_header_title">Thought for 7 seconds</span>
                            <div class="mes_reasoning_arrow"></div>
                        </div>
                    </summary>
                    <div class="mes_reasoning"></div>
                </details>
            </article>
        </div>`;
    return document.querySelector('.mes');
}

describe('SillyBunny reasoning token display', () => {
    test.each([
        ['visible reasoning', { hasContent: true }],
        ['hidden reasoning', { reasoningState: 'hidden' }],
        ['no reasoning text', {}],
    ])('places the %s count in metadata with the brain above the centred number', (_label, state) => {
        const messageElement = mountMessage(state);

        updateReasoningTokenDisplay(messageElement, { extra: { reasoning_tokens: 12345 } });

        const count = messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count');
        expect(count).not.toBeNull();
        expect(count.getAttribute('aria-label')).toBe('12345 Thought Tokens');
        expect(count.getAttribute('title')).toBe('12345 Thought Tokens');
        expect(count.firstElementChild.className).toContain('fa-brain');
        expect(count.lastElementChild.textContent).toBe('12345t');
        expect(count.lastElementChild.getAttribute('aria-hidden')).toBe('true');
    });

    test('reads the shown swipe from the message, which a swipe refills from that swipe', () => {
        const messageElement = mountMessage({ hasContent: true });
        const visible = () => messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count .sb-reasoning-token-count__visible').textContent;
        // A chat saved before edits wrote both copies keeps an older count in swipe_info for the shown swipe.
        const message = {
            swipe_id: 1,
            extra: { reasoning_tokens: 12345 },
            swipe_info: [
                { extra: { reasoning_tokens: 500 } },
                { extra: { reasoning_tokens: 9000 } },
            ],
        };

        updateReasoningTokenDisplay(messageElement, message);
        expect(visible()).toBe('12345t');

        message.swipe_id = 0;
        message.extra = { ...message.swipe_info[0].extra };
        updateReasoningTokenDisplay(messageElement, message);
        expect(visible()).toBe('500t');
    });

    test('marks a count of six digits or more as long, also when a stream crosses it', () => {
        const messageElement = mountMessage({ hasContent: true });
        const count = () => messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count');

        updateReasoningTokenDisplay(messageElement, { extra: { reasoning_tokens: 99999 } });
        expect(count().classList.contains('sb-reasoning-token-count--long')).toBe(false);

        updateReasoningTokenDisplay(messageElement, { extra: { reasoning_tokens: 99999 } }, 128000);
        expect(count().classList.contains('sb-reasoning-token-count--long')).toBe(true);
    });

    test('updates the centred metadata count during streaming', () => {
        const messageElement = mountMessage({ hasContent: true, reasoningState: 'thinking' });
        const message = { extra: { reasoning_tokens: 500 } };

        updateReasoningTokenDisplay(messageElement, message);
        updateReasoningTokenDisplay(messageElement, message, 12345);
        const count = messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count');
        expect(count.getAttribute('aria-label')).toBe('12345 Thought Tokens');
        expect(count.getAttribute('title')).toBe('12345 Thought Tokens');
        expect(count.querySelector('.sb-reasoning-token-count__visible').textContent).toBe('12345t');
    });
});
