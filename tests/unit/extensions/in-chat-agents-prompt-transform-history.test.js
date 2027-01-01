/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

await import('../../../public/lib/jquery-3.5.1.min.js');
const $ = window.jQuery;

const mockChat = [];
const getPreGenerationInterceptHistoryForMessageMock = jest.fn(() => []);
const getPromptTransformHistoryForMessageMock = jest.fn(() => []);
const undoPromptTransformMock = jest.fn(async () => true);
const redoPromptTransformMock = jest.fn(async () => true);
const popupCalls = [];

let historyUi;
let warnSpy;

beforeAll(async () => {
    jest.resetModules();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await jest.unstable_mockModule('../../../public/lib.js', () => ({
        DiffMatchPatch: class DiffMatchPatch {
            diff_main(beforeText, afterText) {
                if (beforeText === afterText) return [[0, beforeText]];
                return [[-1, beforeText], [1, afterText]];
            }

            diff_cleanupSemantic() {}
        },
    }));

    await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
        Popup: class Popup {
            constructor(content, type, inputValue, options) {
                this.content = content;
                this.type = type;
                this.inputValue = inputValue;
                this.options = options;
                popupCalls.push(this);
            }

            async show() {
                return 'affirmative';
            }
        },
        POPUP_TYPE: { TEXT: 'text' },
    }));

    await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
        escapeHtml: value => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;'),
    }));

    await jest.unstable_mockModule('../../../public/script.js', () => ({
        chat: mockChat,
    }));

    await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/agent-runner.js', () => ({
        getPreGenerationInterceptHistoryForMessage: getPreGenerationInterceptHistoryForMessageMock,
        getPromptTransformHistoryForMessage: getPromptTransformHistoryForMessageMock,
        undoPromptTransform: undoPromptTransformMock,
        redoPromptTransform: redoPromptTransformMock,
    }));

    historyUi = await import('../../../public/scripts/extensions/in-chat-agents/prompt-transform-history-ui.js');
});

beforeEach(() => {
    globalThis.$ = $;
    globalThis.toastr = {
        info: jest.fn(),
        warning: jest.fn(),
        success: jest.fn(),
        error: jest.fn(),
    };
    mockChat.length = 0;
    popupCalls.length = 0;
    getPreGenerationInterceptHistoryForMessageMock.mockReset().mockReturnValue([]);
    getPromptTransformHistoryForMessageMock.mockReset().mockReturnValue([]);
    undoPromptTransformMock.mockReset().mockResolvedValue(true);
    redoPromptTransformMock.mockReset().mockResolvedValue(true);
});

afterAll(() => {
    delete globalThis.$;
    delete globalThis.toastr;
    warnSpy?.mockRestore();
});

describe('in-chat-agents prompt-transform-history-ui', () => {
    test('summarizeChatInterceptChange detects removed, modified, added, and shape errors', () => {
        const before = JSON.stringify([
            { role: 'system', content: 'Drop me' },
            { role: 'user', content: 'Old text' },
        ]);
        const after = JSON.stringify([
            { role: 'assistant', content: 'Injected' },
            { role: 'user', content: 'New text' },
        ]);

        const summary = historyUi.summarizeChatInterceptChange(before, after);
        expect(summary.ok).toBe(true);
        expect(summary.changes.map(c => c.changeKind)).toEqual(['modified', 'modified']);

        const removalSummary = historyUi.summarizeChatInterceptChange(
            JSON.stringify([{ role: 'user', content: 'Keep' }, { role: 'system', content: 'Gone' }]),
            JSON.stringify([{ role: 'user', content: 'Keep' }]),
        );
        expect(removalSummary).toEqual({
            ok: true,
            changes: [expect.objectContaining({ changeKind: 'removed', role: 'system', beforeContent: 'Gone' })],
        });

        const additionSummary = historyUi.summarizeChatInterceptChange(
            JSON.stringify([{ role: 'user', content: 'Keep' }]),
            JSON.stringify([{ role: 'user', content: 'Keep' }, { role: 'system', content: 'Added note' }]),
        );
        expect(additionSummary).toEqual({
            ok: true,
            changes: [expect.objectContaining({ changeKind: 'added', role: 'system', afterContent: 'Added note' })],
        });

        expect(historyUi.summarizeChatInterceptChange('{}', '[]')).toEqual({ ok: false, reason: 'shape-error' });
        expect(historyUi.summarizeChatInterceptChange('[{"role":"user"}]', '[]')).toEqual({ ok: false, reason: 'shape-error' });
    });

    test('openPromptTransformHistoryPopup ignores invalid indexes and notifies when history is empty', async () => {
        await historyUi.openPromptTransformHistoryPopup(0);
        expect(popupCalls).toHaveLength(0);

        mockChat.push({ mes: 'Hello' });
        await historyUi.openPromptTransformHistoryPopup(0);
        expect(globalThis.toastr.info).toHaveBeenCalledWith('No agent document history available');
        expect(popupCalls).toHaveLength(0);
    });

    test('openPromptTransformHistoryPopup renders intercepts, post-gen transforms, and wires undo/redo buttons', async () => {
        mockChat.push({ mes: 'Transformed reply' });
        getPreGenerationInterceptHistoryForMessageMock.mockReturnValue([
            {
                agentName: '<Guard>',
                applyMode: 'patch',
                timing: 'post-main-generation',
                contextFormat: 'chat',
                status: 'changed',
                changed: true,
                beforeText: JSON.stringify([{ role: 'user', content: 'Before' }]),
                afterText: JSON.stringify([{ role: 'user', content: 'After' }]),
                outputText: 'raw output',
            },
            {
                agentName: 'Fallback Agent',
                applyMode: 'wrap',
                contextFormat: 'chat',
                status: 'error',
                error: 'bad json',
                beforeText: 'not-json',
                afterText: 'still-not-json',
                outputText: 'error output',
            },
        ]);
        getPromptTransformHistoryForMessageMock.mockReturnValue([
            {
                agentName: 'Polisher',
                mode: 'replace',
                order: 1,
                modelLabel: 'TestModel',
                beforeText: 'Draft',
                afterText: 'Transformed reply',
            },
        ]);

        await historyUi.openPromptTransformHistoryPopup(0);
        expect(popupCalls).toHaveLength(1);
        const content = popupCalls[0].content;

        expect(content.text()).toContain('Generation Intercepts');
        expect(content.text()).toContain('Post-Generation Changes');
        expect(content.text()).toContain('post-main patch');
        expect(content.text()).toContain('Could not summarize chat messages; showing raw diff.');
        expect(content.html()).toContain('&lt;Guard&gt;');

        undoPromptTransformMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        redoPromptTransformMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        content.find('.ica-undo-btn').trigger('click');
        await Promise.resolve();
        expect(undoPromptTransformMock).toHaveBeenCalledWith(0);
        expect(globalThis.toastr.success).toHaveBeenCalledWith('Transform undone');

        content.find('.ica-undo-btn').trigger('click');
        await Promise.resolve();
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Could not undo transform');

        content.find('.ica-redo-btn').trigger('click');
        await Promise.resolve();
        expect(redoPromptTransformMock).toHaveBeenCalledWith(0);
        expect(globalThis.toastr.success).toHaveBeenCalledWith('Transform redone');

        content.find('.ica-redo-btn').trigger('click');
        await Promise.resolve();
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Could not redo transform');
    });

    test('openPromptTransformHistoryPopup ignores overlapping undo/redo clicks while an action is pending', async () => {
        mockChat.push({ mes: 'Transformed reply' });
        getPromptTransformHistoryForMessageMock.mockReturnValue([
            {
                agentName: 'Polisher',
                mode: 'replace',
                order: 1,
                beforeText: 'Draft',
                afterText: 'Transformed reply',
            },
        ]);

        let resolveUndo;
        undoPromptTransformMock.mockImplementation(() => new Promise(resolve => { resolveUndo = resolve; }));

        await historyUi.openPromptTransformHistoryPopup(0);
        const content = popupCalls[0].content;
        const undoBtn = content.find('.ica-undo-btn');
        const redoBtn = content.find('.ica-redo-btn');

        undoBtn.trigger('click');
        expect(undoBtn.prop('disabled')).toBe(true);
        expect(redoBtn.prop('disabled')).toBe(true);

        undoBtn.trigger('click');
        redoBtn.trigger('click');
        expect(undoPromptTransformMock).toHaveBeenCalledTimes(1);
        expect(redoPromptTransformMock).not.toHaveBeenCalled();

        resolveUndo(true);
        await Promise.resolve();
        await Promise.resolve();

        expect(undoBtn.prop('disabled')).toBe(false);
        expect(redoBtn.prop('disabled')).toBe(false);
        expect(globalThis.toastr.success).toHaveBeenCalledWith('Transform undone');
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        undoPromptTransformMock.mockRejectedValueOnce(new Error('token sync failed'));
        undoBtn.trigger('click');
        await Promise.resolve();
        await Promise.resolve();
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Please check your browser’s console for details', 'The agent’s changes could not be undone', { escapeHtml: true });
        expect(undoBtn.prop('disabled')).toBe(false);
        expect(redoBtn.prop('disabled')).toBe(false);
        errorSpy.mockRestore();
    });
});
