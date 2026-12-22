/** @jest-environment jsdom */

import { describe, expect, test } from '@jest/globals';
import { updateReasoningTokenDisplay } from '../../../public/scripts/sillybunny-reasoning-tokens.js';

function mountMessage({ reasoningState, hasContent, showHiddenReasoning = false } = {}) {
    document.body.innerHTML = `
        <div id="chat" ${showHiddenReasoning ? 'data-show-hidden-reasoning="true"' : ''}>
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
        expect(count.firstElementChild.className).toContain('fa-brain');
        expect(count.lastElementChild.textContent).toBe('12345t');
        expect(count.lastElementChild.getAttribute('aria-hidden')).toBe('true');
        expect(messageElement.querySelector('.mes_reasoning_header .sb-reasoning-header-count')).toBeNull();
    });

    test('uses the active swipe count and changes it when the swipe changes', () => {
        const messageElement = mountMessage({ hasContent: true });
        const message = {
            swipe_id: 1,
            extra: { reasoning_tokens: 500 },
            swipe_info: [
                { extra: { reasoning_tokens: 500 } },
                { extra: { reasoning_tokens: 12345 } },
            ],
        };

        updateReasoningTokenDisplay(messageElement, message);
        expect(messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count .sb-reasoning-token-count__visible').textContent).toBe('12345t');

        message.swipe_id = 0;
        updateReasoningTokenDisplay(messageElement, message);
        expect(messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count .sb-reasoning-token-count__visible').textContent).toBe('500t');
    });

    test('updates the centred metadata count during streaming', () => {
        const messageElement = mountMessage({ hasContent: true, reasoningState: 'thinking' });
        const message = { extra: { reasoning_tokens: 500 } };

        updateReasoningTokenDisplay(messageElement, message, 12345);
        const count = messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count');
        expect(count.getAttribute('aria-label')).toBe('12345 Thought Tokens');
        expect(count.querySelector('.sb-reasoning-token-count__visible').textContent).toBe('12345t');
    });
});
