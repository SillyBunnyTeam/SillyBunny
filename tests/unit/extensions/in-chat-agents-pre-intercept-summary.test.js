/* eslint-disable playwright/no-duplicate-hooks */
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';

let summarizeChatInterceptChange;
let warnSpy;

beforeAll(async () => {
    jest.resetModules();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await jest.unstable_mockModule('../../../public/lib.js', () => ({
        DiffMatchPatch: class DiffMatchPatch {
            diff_main(beforeText, afterText) {
                return [[0, beforeText], [1, afterText]];
            }

            diff_cleanupSemantic() {}
        },
    }));

    await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
        Popup: class Popup {
            async show() {
                return null;
            }
        },
        POPUP_TYPE: { CONFIRM: 'confirm', TEXT: 'text' },
    }));

    await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
        escapeHtml: jest.fn(value => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;')),
    }));

    await jest.unstable_mockModule('../../../public/script.js', () => ({
        chat: [],
    }));

    await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
        t: jest.fn(strings => strings.join('')),
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/agent-runner.js', () => ({
        getPreGenerationInterceptHistoryForMessage: jest.fn(() => []),
        getPromptTransformHistoryForMessage: jest.fn(() => []),
        undoPromptTransform: jest.fn(async () => false),
        redoPromptTransform: jest.fn(async () => false),
    }));

    ({ summarizeChatInterceptChange } = await import('../../../public/scripts/extensions/in-chat-agents/prompt-transform-history-ui.js'));
});

afterAll(() => {
    warnSpy?.mockRestore();
});

describe('summarizeChatInterceptChange', () => {
    test('reports a wrapped system message as an added change', () => {
        const before = JSON.stringify([{ role: 'user', content: 'Original prompt' }], null, 2);
        const after = JSON.stringify([
            { role: 'user', content: 'Original prompt' },
            { role: 'system', content: 'Follow the extra instruction.' },
        ], null, 2);

        const result = summarizeChatInterceptChange(before, after);

        expect(result).toEqual({
            ok: true,
            changes: [expect.objectContaining({
                changeKind: 'added',
                role: 'system',
                beforeIndex: null,
                afterIndex: 1,
                afterContent: 'Follow the extra instruction.',
            })],
        });
    });

    test('reports an in-place replacement as a modified change', () => {
        const before = JSON.stringify([
            { role: 'system', content: 'Keep tone warm.' },
            { role: 'user', content: 'Original prompt' },
        ], null, 2);
        const after = JSON.stringify([
            { role: 'system', content: 'Keep tone warm.' },
            { role: 'user', content: 'Rewritten prompt' },
        ], null, 2);

        const result = summarizeChatInterceptChange(before, after);

        expect(result).toEqual({
            ok: true,
            changes: [expect.objectContaining({
                changeKind: 'modified',
                role: 'user',
                beforeIndex: 1,
                afterIndex: 1,
                beforeContent: 'Original prompt',
                afterContent: 'Rewritten prompt',
            })],
        });
    });

    test('reports malformed JSON as a parse error', () => {
        expect(summarizeChatInterceptChange('{not-json', '[]')).toEqual({
            ok: false,
            reason: 'parse-error',
        });
    });
});
