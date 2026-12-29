/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

import { declarationsOf, parseStylesheet } from '../../support/helpers/css-colour.js';

await import('../../../public/lib/jquery-3.5.1.min.js');
const $ = window.jQuery;

const sanitizeMock = jest.fn(value => String(value ?? '').replace(/<script[\s\S]*?<\/script>/gi, ''));
const generateQuietPromptMock = jest.fn(async () => '');
const resolveConnectionProfileForRequestMock = jest.fn(async value => value ?? '');
const getGlobalSettingsMock = jest.fn(() => ({ helperPrefillMessages: '' }));
const getConnectionManagerRequestServiceMock = jest.fn(() => null);
const prepareRefinePromptDialogMock = jest.fn();
const popupShowResults = [];
const popupCalls = [];

let kitGenerator;
let warnSpy;

beforeAll(async () => {
    jest.resetModules();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await jest.unstable_mockModule('../../../public/lib.js', () => ({
        DOMPurify: {
            sanitize: sanitizeMock,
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
                return popupShowResults.length > 0 ? popupShowResults.shift() : 'cancelled';
            }
        },
        POPUP_TYPE: { CONFIRM: 'confirm', TEXT: 'text' },
        POPUP_RESULT: { AFFIRMATIVE: 'affirmative', CANCELLED: 'cancelled' },
    }));

    await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
        escapeHtml: value => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;'),
        escapeRegex: value => String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    }));

    await jest.unstable_mockModule('../../../public/script.js', () => ({
        generateQuietPrompt: generateQuietPromptMock,
        normalizeContentText: value => String(value ?? ''),
        substituteParams: value => String(value ?? ''),
    }));

    await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
        DEFAULT_AGENT_MAX_TOKENS: 8192,
        MAX_AGENT_MAX_TOKENS: 64000,
        getCompanionConfig: ({ companion = {} } = {}) => ({
            trigger: companion.trigger ?? 'manual',
            displayMode: companion.displayMode ?? 'card',
            format: companion.format ?? 'markdown',
            contextMessages: companion.contextMessages ?? 10,
            includeHistory: companion.includeHistory ?? true,
            historyDepth: companion.historyDepth ?? 2,
            feedback: companion.feedback ?? { enabled: false, depth: 1 },
            batch: companion.batch ?? false,
            maxTokens: companion.maxTokens ?? 64000,
        }),
        getGlobalSettings: getGlobalSettingsMock,
        resolveConnectionProfileForRequest: resolveConnectionProfileForRequestMock,
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/regex-scripts.js', () => ({
        AGENT_REGEX_PLACEMENT: {
            AI_OUTPUT: 2,
        },
        AGENT_REGEX_SUBSTITUTE: {
            NONE: 0,
        },
        normalizeRegexScript: script => ({
            scriptName: '',
            findRegex: '',
            replaceString: '',
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            runOnEdit: true,
            substituteRegex: 0,
            minDepth: null,
            maxDepth: null,
            ...script,
        }),
        applyRegexScriptList: (text, scripts) => {
            let output = text;
            for (const script of scripts) {
                if (script.findRegex === '/THROW/') {
                    throw new Error('broken regex');
                }
                const match = /^\/([\s\S]*)\/([a-z]*)$/.exec(String(script.findRegex ?? ''));
                if (!match) continue;
                const regex = new RegExp(match[1], match[2]);
                output = output.replace(regex, script.replaceString ?? '');
            }
            return output;
        },
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/llm-utils.js', () => ({
        buildFallbackPromptText: messages => messages.map(m => `${m.role}: ${m.content}`).join('\n'),
        extractProfileResponseText: response => (typeof response === 'string' ? response : String(response?.content ?? '')),
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions/helper-prefill.js', () => ({
        appendHelperPrefillMessages: (messages, prefill) => (prefill ? [...messages, { role: 'assistant', content: prefill }] : messages),
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({
        getConnectionManagerRequestService: getConnectionManagerRequestServiceMock,
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/ui/dialog-adapters.js', () => ({
        prepareRefinePromptDialog: prepareRefinePromptDialogMock,
    }));

    kitGenerator = await import('../../../public/scripts/extensions/in-chat-agents/kit-generator.js');
});

beforeEach(() => {
    globalThis.$ = $;
    globalThis.toastr = {
        info: jest.fn(),
        warning: jest.fn(),
        error: jest.fn(),
        success: jest.fn(),
        clear: jest.fn(),
    };
    sanitizeMock.mockClear();
    generateQuietPromptMock.mockReset();
    resolveConnectionProfileForRequestMock.mockReset().mockImplementation(async value => value ?? '');
    getGlobalSettingsMock.mockReset().mockReturnValue({ helperPrefillMessages: '' });
    getConnectionManagerRequestServiceMock.mockReset().mockReturnValue(null);
    prepareRefinePromptDialogMock.mockReset();
    popupShowResults.length = 0;
    popupCalls.length = 0;
});

afterAll(() => {
    delete globalThis.$;
    delete globalThis.toastr;
    warnSpy?.mockRestore();
});

describe('in-chat-agents kit-generator', () => {
    test('parseTrackerFormat parses opening tag, header fields, body lines, and closing tag', () => {
        const parsed = kitGenerator.parseTrackerFormat('[QUEST|Active|High]\nObjective: Find the key\n[/QUEST]');
        expect(parsed).toMatchObject({
            openLine: '[QUEST|Active|High]',
            closeLine: '[/QUEST]',
            tagToken: 'QUEST',
            closeTag: 'QUEST',
            baseTag: 'QUEST',
            headerFields: ['Active', 'High'],
            bodyLines: ['Objective: Find the key'],
        });

        expect(kitGenerator.parseTrackerFormat('')).toBeNull();
        expect(kitGenerator.parseTrackerFormat('No bracket tag here')).toBeNull();
    });

    test('buildTrackerFallbackKit creates a working local scaffold and strips agent_ prefix from extractVariable', () => {
        const kit = kitGenerator.buildTrackerFallbackKit({
            agentName: 'Quest Log',
            description: 'Tracks quests',
            formatText: '[AGENT_QUEST|Title]\nNotes: Details\n[/AGENT_QUEST]',
            rulesText: 'Only update on progress',
        });

        expect(kit).toMatchObject({
            name: 'Quest Log',
            description: 'Tracks quests',
            phase: 'pre',
            usedFallback: true,
            postProcess: {
                enabled: true,
                type: 'extract',
                extractVariable: 'quest_data',
            },
        });
        expect(kit.prompt).toContain('### Quest Log');
        expect(kit.prompt).toContain('- Only update on progress');
        expect(kit.regexScripts).toHaveLength(1);
        expect(kitGenerator.buildTrackerFallbackKit({ formatText: 'plain text' })).toBeNull();
    });

    test('extractJsonObject unwraps fenced and prose-embedded JSON', () => {
        expect(kitGenerator.extractJsonObject('```json\n{"a":1}\n```')).toBe('{"a":1}');
        expect(kitGenerator.extractJsonObject('Here you go: {"b":2} done.')).toBe('{"b":2}');
        expect(kitGenerator.extractJsonObject('   ')).toBe('');
    });

    test('normalizeTrackerKitResponse merges AI fields and falls back on invalid values', () => {
        const fallback = kitGenerator.buildTrackerFallbackKit({
            formatText: '[MOOD|Happy]\nReason: Tea\n[/MOOD]',
        });
        const normalized = kitGenerator.normalizeTrackerKitResponse({
            name: 'Mood Card',
            phase: 'invalid-phase',
            postProcess: { extractVariable: 'agent_mood_state' },
            regexScripts: [{ scriptName: 'Card', findRegex: '/\\[MOOD\\]/g', replaceString: '<b>ok</b>' }],
        }, fallback);

        expect(normalized.name).toBe('Mood Card');
        expect(normalized.phase).toBe('pre');
        expect(normalized.postProcess.extractVariable).toBe('mood_state');
        expect(normalized.regexScripts[0].scriptName).toBe('Card');
        expect(normalized.usedFallback).toBe(false);
    });

    test('buildTrackerPreviewPopupContent sanitizes rendered HTML via DOMPurify and preserves extra instructions', () => {
        const kit = {
            prompt: 'Emit [STATUS|OK]',
            usedFallback: true,
            postProcess: { extractVariable: 'status_data', extractPattern: '\\[STATUS\\|[^\\]]+\\]' },
            regexScripts: [{
                scriptName: 'Status Card',
                findRegex: '/\\[STATUS\\|([^\\]]+)\\]/g',
                replaceString: '<div class="card">$1<script>alert(1)</script></div>',
            }],
        };

        const content = kitGenerator.buildTrackerPreviewPopupContent(kit, '[STATUS|Ready]', 'Make it warmer');
        expect(sanitizeMock).toHaveBeenCalledTimes(1);
        expect(content.find('.ica--tracker-preview-status').text()).toBe('Rendered from sample');
        expect(content.find('.ica--tracker-preview-frame').html()).toContain('<div class="card">Ready</div>');
        expect(content.find('.ica--tracker-preview-frame').html()).not.toContain('<script>');
        expect(content.find('#ica--tracker-builder-extra-instructions').val()).toBe('Make it warmer');
        expect(content.text()).toContain('Fallback scaffold used.');

        const errorKit = {
            ...kit,
            usedFallback: false,
            regexScripts: [{ scriptName: 'Broken', findRegex: '/THROW/', replaceString: '' }],
        };
        const errorContent = kitGenerator.buildTrackerPreviewPopupContent(errorKit, '[STATUS|Ready]');
        expect(errorContent.text()).toContain('Preview failed: broken regex');
    });

    test('buildCompanionFallbackKit and normalizeCompanionKitResponse merge defaults cleanly', () => {
        const fallback = kitGenerator.buildCompanionFallbackKit({
            agentName: '',
            description: '',
            currentPrompt: '',
            goalText: 'Track clues',
        });
        expect(fallback.name).toBe('Companion Agent');
        expect(fallback.prompt).toContain('Goal: Track clues');
        expect(fallback.usedFallback).toBe(true);

        const normalized = kitGenerator.normalizeCompanionKitResponse({
            name: 'Clue Watcher',
            companion: { trigger: 'auto', displayMode: 'panel' },
        }, fallback);
        expect(normalized.name).toBe('Clue Watcher');
        expect(normalized.companion.trigger).toBe('auto');
        expect(normalized.companion.displayMode).toBe('panel');
        expect(normalized.usedFallback).toBe(false);
    });

    test('refineLLMCall routes through quiet prompt without profile and falls back on CMRS primary failure', async () => {
        getGlobalSettingsMock.mockReturnValue({ helperPrefillMessages: 'Ready.' });
        generateQuietPromptMock.mockResolvedValueOnce('quiet-reply');
        const quietResult = await kitGenerator.refineLLMCall('sys', 'usr', '');
        expect(quietResult).toBe('quiet-reply');
        expect(generateQuietPromptMock).toHaveBeenCalledWith({
            quietPrompt: 'system: sys\nuser: usr\nassistant: Ready.',
            skipWIAN: true,
        });

        const sendRequest = jest.fn()
            .mockRejectedValueOnce(new Error('chat format rejected'))
            .mockResolvedValueOnce({ content: 'fallback-cmrs-reply' });
        const constructPrompt = jest.fn(() => 'constructed prompt');
        getConnectionManagerRequestServiceMock.mockReturnValue({ sendRequest, constructPrompt });
        resolveConnectionProfileForRequestMock.mockResolvedValueOnce('profile-1');

        const profileResult = await kitGenerator.refineLLMCall('sys', 'usr', 'profile-1');
        expect(profileResult).toBe('fallback-cmrs-reply');
        expect(sendRequest).toHaveBeenCalledTimes(2);
        expect(constructPrompt).toHaveBeenCalledTimes(1);
    });

    test('generateCompanionKitWithAI and generateTrackerKitWithAI parse AI JSON and fall back on malformed responses', async () => {
        generateQuietPromptMock.mockResolvedValueOnce('```json\n{"name":"AI Note","prompt":"Watch carefully","companion":{"trigger":"auto"}}\n```');
        const companionKit = await kitGenerator.generateCompanionKitWithAI({
            agentName: '',
            description: '',
            currentPrompt: '',
            goalText: 'Track tone',
        });
        expect(companionKit.name).toBe('AI Note');
        expect(companionKit.usedFallback).toBe(false);

        generateQuietPromptMock.mockResolvedValueOnce('not valid json');
        const fallbackCompanion = await kitGenerator.generateCompanionKitWithAI({
            agentName: 'Local Note',
            goalText: 'Track tone',
        });
        expect(fallbackCompanion.name).toBe('Local Note');
        expect(fallbackCompanion.usedFallback).toBe(true);

        await expect(kitGenerator.generateTrackerKitWithAI({ formatText: 'no tag' }))
            .rejects.toThrow('Tracker format example is missing a valid opening tag.');

        generateQuietPromptMock.mockResolvedValueOnce('{"name":"AI Tracker","phase":"post"}');
        const trackerKit = await kitGenerator.generateTrackerKitWithAI({
            formatText: '[HP|10/10]\n[/HP]',
        });
        expect(trackerKit.name).toBe('AI Tracker');
        expect(trackerKit.phase).toBe('post');
        expect(trackerKit.usedFallback).toBe(false);
    });

    test('refinePromptWithAI handles empty prompts, cancellation, and accepted diff confirmation', async () => {
        expect(await kitGenerator.refinePromptWithAI('   ', 'custom', 'post')).toBeNull();
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Write a prompt first before refining');

        expect(await kitGenerator.refinePromptWithAI('Valid prompt', 'custom', 'post', '', () => false)).toBeNull();

        popupShowResults.push('affirmative', 'affirmative');
        generateQuietPromptMock.mockResolvedValueOnce('  Sharper prompt  ');
        globalThis.toastr.info.mockReturnValue('progress');

        const accepted = await kitGenerator.refinePromptWithAI('Original prompt', 'custom', 'post');
        expect(prepareRefinePromptDialogMock).toHaveBeenCalledTimes(1);
        expect(accepted).toBe('Sharper prompt');
        // Without an argument, clear() would also take away a critical message that is on screen.
        expect(globalThis.toastr.clear.mock.calls).toEqual([['progress']]);
        expect(popupCalls).toHaveLength(2);
        const comparison = popupCalls[1].content;
        expect(comparison.hasClass('ica--prompt-preview--compare')).toBe(true);
        expect(comparison.find('pre').toArray().map(box => [box.getAttribute('role'), box.getAttribute('aria-label'), box.getAttribute('tabindex'), box.textContent])).toEqual([
            ['region', 'Original', '0', 'Original prompt'],
            ['region', 'Refined', '0', 'Sharper prompt'],
        ]);
    });

    test('refinePromptWithAI takes away its own progress message only, also when the request fails', async () => {
        popupShowResults.push('affirmative');
        globalThis.toastr.info.mockReturnValue('progress');
        generateQuietPromptMock.mockRejectedValueOnce(new Error('offline'));
        expect(await kitGenerator.refinePromptWithAI('Original prompt', 'custom', 'post')).toBeNull();
        expect(globalThis.toastr.clear.mock.calls).toEqual([['progress']]);
    });

    test('each box of the Refine comparison scrolls within a bounded height', () => {
        const sheet = parseStylesheet(readFileSync(new URL('../../../public/scripts/extensions/in-chat-agents/style.css', import.meta.url), 'utf8'));
        const rule = declarationsOf([sheet]).filter(item => item.path.length === 0 && item.selectors.includes('.ica--prompt-preview--compare pre'));

        expect(rule.filter(item => item.name === 'max-height').map(item => item.value)).toEqual(['min(40vh, 320px)', 'min(40dvh, 320px)']);
        expect(rule.find(item => item.name === 'overflow-y')?.value).toBe('auto');
    });
});
