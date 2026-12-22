import { describe, expect, test } from '@jest/globals';

import { getNonSystemMessageDepth } from '../../../public/scripts/chat-render-lifecycle/message-depth.js';

function upstreamNonSystemMessageDepth(messages, messageId) {
    if (!Array.isArray(messages) || !Number.isInteger(messageId) || messageId < 0 || messageId >= messages.length) {
        return undefined;
    }

    return messages.slice(messageId + 1).filter(message => !message?.is_system).length;
}

describe('chat render lifecycle message depth', () => {
    test('matches the legacy non-system message depth behavior', () => {
        const messages = [
            { is_system: false },
            { is_system: true },
            { is_system: false },
            { is_system: false },
            { is_system: true },
            { is_system: false },
        ];

        for (let messageId = -1; messageId <= messages.length; messageId++) {
            expect(getNonSystemMessageDepth(messages, messageId)).toBe(upstreamNonSystemMessageDepth(messages, messageId));
        }
    });

    test('returns the number of non-system messages after the target', () => {
        expect(getNonSystemMessageDepth([
            { is_system: false },
            { is_system: false },
            { is_system: true },
            { is_system: false },
        ], 0)).toBe(2);
    });

    test('counts visible messages after system targets and rejects invalid targets', () => {
        const messages = [
            { is_system: false },
            { is_system: true },
            { is_system: false },
        ];

        expect(getNonSystemMessageDepth(messages, 1)).toBe(1);
        expect(getNonSystemMessageDepth(messages, -1)).toBeUndefined();
        expect(getNonSystemMessageDepth(messages, 3)).toBeUndefined();
        expect(getNonSystemMessageDepth(messages, 1.5)).toBeUndefined();
        expect(getNonSystemMessageDepth(null, 0)).toBeUndefined();
    });
});
