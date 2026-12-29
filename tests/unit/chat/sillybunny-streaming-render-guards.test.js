/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const jquerySource = readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8');

function ensureJQuery() {
    if (typeof window.$ !== 'function') {
        (0, eval)(jquerySource);
    }
    globalThis.$ = window.$;
    globalThis.jQuery = window.jQuery;
}

afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('streaming, reasoning and scroll render guards', () => {
    test('segmentTextInElement caches one Intl.Segmenter per granularity and uses textContent', async () => {
        let constructed = 0;
        const OriginalSegmenter = globalThis.Intl.Segmenter;
        class CountingSegmenter {
            constructor(_locale, options) {
                constructed += 1;
                this.granularity = options?.granularity ?? 'word';
            }
            segment(text) {
                return text.split(/(\s+)/).filter(Boolean).map(segment => ({ segment }));
            }
        }
        globalThis.Intl.Segmenter = CountingSegmenter;
        try {
            jest.resetModules();
            jest.unstable_mockModule('../../../public/lib.js', () => ({ morphdom: jest.fn() }));
            const { segmentTextInElement } = await import('../../../public/scripts/util/stream-fadein.js');
            const first = document.createElement('div');
            const second = document.createElement('div');
            segmentTextInElement(first, '<p>Hello world</p>');
            segmentTextInElement(second, '<p>Second tick</p>');

            expect(constructed).toBe(1);
            expect(first.querySelectorAll('.text_segment').length).toBeGreaterThan(1);
            expect(second.textContent).toBe('Second tick');
        } finally {
            globalThis.Intl.Segmenter = OriginalSegmenter;
        }
    });

    test('reasoning.js guards plain-message init, deduplicates regex passes, and skips unchanged completed DOM morphs', async () => {
        ensureJQuery();
        jest.resetModules();

        const chat = [
            { name: 'Aster', mes: 'Plain reply', extra: {} },
            { name: 'Aster', mes: 'Thoughtful reply', extra: { reasoning: 'Step 1', reasoning_duration: 1200 } },
        ];
        const messageFormatting = jest.fn(text => `<p>${text}</p>`);
        const getRegexedString = jest.fn(text => text.replace('raw', 'clean'));
        const morphdomMock = jest.fn((el, next) => {
            el.innerHTML = typeof next === 'string' ? next : next.innerHTML;
        });

        await jest.unstable_mockModule('../../../public/lib.js', () => ({
            moment: () => ({ format: () => '' }),
            morphdom: morphdomMock,
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat,
            closeMessageEditor: jest.fn(),
            event_types: {},
            eventSource: { on: jest.fn(), emit: jest.fn() },
            main_api: 'openai',
            messageFormatting,
            saveChatConditional: jest.fn(),
            saveChatDebounced: jest.fn(),
            saveSettingsDebounced: jest.fn(),
            substituteParams: s => s,
            syncMesToSwipe: jest.fn(),
            updateMessageBlock: jest.fn(),
            updateMessageTokenAccounting: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/regex/engine.js', () => ({
            getRegexedString,
            regex_placement: { REASONING: 5 },
        }));
        await jest.unstable_mockModule('../../../public/scripts/server-generations.js', () => ({ describeOpenChat: () => ({ key: 'chat', name: 'Chat', chat: { chat: {}, file: 'Chat' } }) }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
            getCurrentLocale: () => 'en',
            t: (strings, ...values) => strings.reduce((out, part, i) => out + part + (values[i] ?? ''), ''),
            translate: s => String(s),
        }));
        await jest.unstable_mockModule('../../../public/scripts/macros/macro-system.js', () => ({
            macros: { register: jest.fn() },
            MacroCategory: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
            chat_completion_sources: {},
            getChatCompletionModel: () => '',
            oai_settings: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
            Popup: class {},
            POPUP_RESULT: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
            performFuzzySearch: jest.fn(),
            power_user: {
                reasoning: { auto_parse: false, auto_expand: true, show_hidden: false, add_to_prompts: false, max_additions: 0 },
                stream_fade_in: false,
                ios_webkit_disable_stream_fade_in: false,
                android_disable_stream_fade_in: false,
                ios_webkit_conservative_streaming: false,
                android_conservative_streaming: false,
            },
        }));
        await jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({
            getPresetManager: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/mobile-streaming.js', () => ({
            getStreamingReasoningRenderInterval: () => 0,
            shouldReduceStreamingDomWork: () => false,
            shouldRenderLiveReasoningContent: () => true,
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-mobile-message-edit.js', () => ({
            beginInlineMessageEdit: jest.fn(),
            endInlineMessageEdit: jest.fn(),
            shouldFrameInlineMessageEditor: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommand.js', () => ({
            SlashCommand: { fromProps: props => props },
        }));
        await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandArgument.js', () => ({
            ARGUMENT_TYPE: {},
            SlashCommandArgument: class {},
            SlashCommandNamedArgument: class {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', () => ({
            commonEnumProviders: {},
            enumIcons: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandEnumValue.js', () => ({
            enumTypes: {},
            SlashCommandEnumValue: class {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandParser.js', () => ({
            SlashCommandParser: { addCommandObject: jest.fn() },
        }));
        await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
            textgen_types: {},
            textgenerationwebui_settings: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            copyText: jest.fn(),
            escapeRegex: s => s,
            isFalseBoolean: () => false,
            isTrueBoolean: () => false,
            setDatasetProperty: (el, key, value) => {
                if (!el) return;
                if (value == null) {
                    delete el.dataset[key];
                } else {
                    el.dataset[key] = String(value);
                }
            },
            stringToRange: jest.fn(),
            trimSpaces: s => String(s ?? '').trim(),
        }));

        const { ReasoningHandler, ReasoningState, updateReasoningUI } = await import('../../../public/scripts/reasoning.js');

        document.body.innerHTML = `
            <div id="chat">
                <div class="mes" mesid="0">
                    <details class="mes_reasoning_details" data-state="done" data-has-content="true" open>
                        <summary class="mes_reasoning_header"><span class="mes_reasoning_header_title"></span></summary>
                        <div class="mes_reasoning"></div>
                    </details>
                    <button class="mes_edit_add_reasoning"></button>
                </div>
                <div class="mes" mesid="1">
                    <details class="mes_reasoning_details" open>
                        <summary class="mes_reasoning_header"><span class="mes_reasoning_header_title"></span></summary>
                        <div class="mes_reasoning"></div>
                    </details>
                    <button class="mes_edit_add_reasoning"></button>
                </div>
            </div>
        `;

        updateReasoningUI(0);
        const plainDetails = document.querySelector('#chat [mesid="0"] .mes_reasoning_details');
        expect(plainDetails.dataset.state).toBe(ReasoningState.None);
        expect(plainDetails.dataset.hasContent).toBeUndefined();
        expect(messageFormatting).not.toHaveBeenCalled();

        const plainMes = document.querySelector('#chat [mesid="0"]');
        plainMes.classList.add('reasoning');
        updateReasoningUI(0);
        expect(plainMes.classList.contains('reasoning')).toBe(false);

        const handler = new ReasoningHandler();
        getRegexedString.mockClear();
        handler.updateReasoning(1, 'raw thought', { persist: true });
        handler.updateReasoning(1, 'raw thought', { persist: true });
        handler.updateReasoning(1, 'clean thought', { persist: true });
        expect(getRegexedString).toHaveBeenCalledTimes(1);
        expect(handler.reasoning).toBe('clean thought');

        handler.updateReasoning(1, 'raw second thought', { persist: true });
        expect(getRegexedString).toHaveBeenCalledTimes(2);
        expect(handler.reasoning).toBe('clean second thought');

        messageFormatting.mockClear();
        morphdomMock.mockClear();
        handler.state = ReasoningState.Thinking;
        handler.updateDom(1);
        expect(messageFormatting).toHaveBeenCalledTimes(1);
        expect(morphdomMock).toHaveBeenCalledTimes(1);

        handler.state = ReasoningState.Done;
        handler.updateDom(1);
        expect(messageFormatting).toHaveBeenCalledTimes(2);
        expect(morphdomMock).toHaveBeenCalledTimes(2);

        handler.updateDom(1);
        handler.updateDom(1);
        expect(messageFormatting).toHaveBeenCalledTimes(2);
        expect(morphdomMock).toHaveBeenCalledTimes(2);
    });

    test('in-chat agents capture stream regex snapshots once per stream and render mounted companion rows only', async () => {
        ensureJQuery();
        jest.resetModules();

        const listeners = new Map();
        const eventSource = {
            on: jest.fn((event, fn) => {
                if (!listeners.has(event)) listeners.set(event, []);
                listeners.get(event).push(fn);
            }),
            emit: jest.fn(async (event, ...args) => {
                for (const fn of [...(listeners.get(event) ?? [])]) {
                    await fn(...args);
                }
            }),
            removeListener: jest.fn(),
        };
        const eventTypes = {
            GENERATION_STARTED: 'generation_started',
            GENERATION_ENDED: 'generation_ended',
            GENERATION_STOPPED: 'generation_stopped',
            GENERATION_AFTER_COMMANDS: 'generation_after_commands',
            GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts',
            CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
            GENERATION_OUTPUT_BUFFERING_DECISION: 'generation_output_buffering_decision',
            MAIN_GENERATION_OUTPUT_READY: 'main_generation_output_ready',
            MESSAGE_RECEIVED: 'message_received',
            MESSAGE_SWIPED: 'message_swiped',
            MESSAGE_EDITED: 'message_edited',
            MESSAGE_DELETED: 'message_deleted',
            CHAT_CHANGED: 'chat_changed',
            WORLDINFO_UPDATED: 'worldinfo_updated',
            WORLDINFO_RENAMED: 'worldinfo_renamed',
            WORLDINFO_DELETED: 'worldinfo_deleted',
            STREAM_TOKEN_RECEIVED: 'stream_token_received',
            CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
        };

        const chat = Array.from({ length: 10 }, (_, idx) => ({
            name: 'Aster',
            is_user: false,
            mes: `Message ${idx}`,
            extra: {
                inChatAgentCompanionResults: {
                    'comp-1': { status: 'done', content: `Note ${idx}` },
                },
            },
        }));
        let activeStreamingProcessor = { messageId: 0, type: 'normal' };
        const buildRegexScriptRefsForAgent = jest.fn(() => [{ id: 'rx-1' }]);
        const cacheAgentRegexScripts = jest.fn();
        const getCompanionResults = jest.fn(msg => msg?.extra?.inChatAgentCompanionResults ?? {});
        const companionAgent = { id: 'comp-1', name: 'Notes', execution: 'companion', category: 'companion', prompt: 'Track notes', enabled: true, conditions: {} };
        const regexAgent = { id: 'rx-agent', name: 'Formatter', phase: 'post', enabled: true, conditions: {}, regexScripts: [{ id: 'rx-1', findRegex: 'a', replaceString: 'b' }] };

        await jest.unstable_mockModule('../../../public/lib.js', () => ({
            DOMPurify: { sanitize: html => String(html) },
            showdown: { Converter: class { makeHtml(text) { return `<p>${text}</p>`; } } },
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat,
            chat_metadata: {},
            ensureSwipes: jest.fn(),
            extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
            extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
            extension_prompts: {},
            setExtensionPrompt: jest.fn(),
            setAgentGenerationContextProvider: jest.fn(),
            substituteParams: jest.fn(v => String(v ?? '')),
            substituteParamsExtended: jest.fn(v => String(v ?? '')),
            generateQuietPrompt: jest.fn(async () => ''),
            getCurrentChatId: jest.fn(() => 'chat-stream'),
            itemizedPrompts: [],
            normalizeContentText: jest.fn(v => String(v ?? '')),
            saveChatDebounced: jest.fn(),
            stopGeneration: jest.fn(() => false),
            get streamingProcessor() { return activeStreamingProcessor; },
            syncMesToSwipe: jest.fn(),
            updateMessageTokenAccounting: jest.fn(async () => ({})),
        }));
        await jest.unstable_mockModule('../../../public/scripts/chats.js', () => ({
            encodeStyleTags: s => s,
            decodeStyleTags: s => s,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
            getContext: jest.fn(() => ({ chat })),
        }));
        await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
            eventSource,
            event_types: eventTypes,
        }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
        await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
            is_group_generating: false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
            POPUP_RESULT: { AFFIRMATIVE: 1 },
            POPUP_TYPE: { CONFIRM: 1 },
            Popup: class {},
            callGenericPopup: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/tool-calling.js', () => ({
            ToolManager: { RECURSE_LIMIT: 5, registerFunctionTool: jest.fn(), unregisterFunctionTool: jest.fn() },
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            escapeHtml: s => String(s ?? ''),
            regexFromString: jest.fn(),
            uuidv4: () => 'uuid-1',
        }));
        await jest.unstable_mockModule('../../../public/scripts/chat-backup-sequence.js', () => ({
            resetChatBackupSequence: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
            areAgentsGloballyEnabled: () => true,
            getAgentById: id => [regexAgent, companionAgent].find(a => a.id === id) ?? null,
            getAgents: () => [regexAgent, companionAgent],
            getAgentRegexScripts: agent => agent?.regexScripts ?? [],
            getCompanionConfig: () => ({ displayMode: 'card' }),
            getEnabledAgents: () => [regexAgent, companionAgent],
            getEnabledToolAgents: () => [],
            getGlobalSettings: () => ({}),
            getPromptTransformMode: () => 'rewrite',
            isCompanionAgent: agent => agent?.execution === 'companion',
            isTrackerFixAgent: () => false,
            isPathfinderSubmoduleEnabled: () => false,
            saveAgent: jest.fn(),
            isToolAgent: () => false,
            normalizePreProcessMaxTokens: () => 512,
            normalizePromptTransformMaxTokens: () => 512,
            resolveCompanionConnectionProfile: () => '',
            describeCompanionConnectionProfile: () => ({ id: '', fromSelectedProfile: false }),
            resolveConnectionProfile: () => '',
            resolveCompanionConnectionProfileForRequest: async () => '',
            resolveConnectionProfileForRequest: async () => '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/llm-utils.js', () => ({
            buildFallbackPromptText: () => '',
            extractProfileResponseText: () => '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({
            getConnectionProfileDisplayName: () => '',
            getConnectionProfileModelName: () => '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/helper-prefill.js', () => ({
            appendHelperPrefillMessages: msgs => ({ promptMessages: msgs, allowAssistantPrefillTail: false }),
            parseHelperPrefillMessages: () => [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tool-action-registry.js', () => ({
            getToolAction: () => null,
            getToolFormatter: () => null,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js', () => ({
            getSettings: () => ({}),
            replaceSettings: jest.fn(),
            isPathfinderSelfWrite: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/entry-manager.js', () => ({
            onPathfinderWorldInfoUpdated: jest.fn(),
            onPathfinderWorldInfoRenamed: jest.fn(),
            onPathfinderWorldInfoDeleted: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/prompt-store.js', () => ({
            initializePromptStore: jest.fn(),
            setPromptStorePersistHook: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/default-prompts.js', () => ({
            getDefaultPrompts: () => ({}),
            getDefaultPipelines: () => ({}),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
            getPathfinderToolDefinitions: () => [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js', () => ({
            getContextualLorebooks: () => [],
            getForcedToolChoice: () => null,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-confirmation.js', () => ({
            confirmToolCall: jest.fn(async () => true),
            shouldConfirmToolCall: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/sidecar-retrieval.js', () => ({
            injectPathfinderRetrieval: jest.fn(),
            PATHFINDER_RETRIEVAL_PROMPT_KEYS: [],
            runSidecarRetrieval: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/auto-summary.js', () => ({
            resetAutoSummaryCount: jest.fn(),
            shouldAutoSummarize: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js', () => ({
            buildRegexScriptRefsForAgent,
            cacheAgentRegexScripts,
            migrateLegacyRegexSnapshotsInMessages: () => 0,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/regex-scripts.js', () => ({
            AGENT_REGEX_PLACEMENT: { AI_OUTPUT: 2 },
            applyRegexScriptList: value => value,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tracker-state.js', () => ({
            getTrackerMetadataKey: () => '',
            getTrackerRepairPayload: () => ({ payload: '' }),
            inspectTrackerState: () => ({ status: 'valid' }),
            mergeTrackerRepairPayload: () => ({ changed: false, text: '' }),
            TRACKER_REPAIR_INSTRUCTION: '',
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/companion/companion-runner.js', () => ({
            COMPANION_RESULTS_UPDATED_EVENT: 'companion_results_updated',
            deleteCompanionResult: jest.fn(),
            getCompanionResults,
            runCompanionAgentOnMessage: jest.fn(async () => ({})),
            runCompanionsOnMessage: jest.fn(async () => ({})),
            updateCompanionResult: jest.fn(),
        }));

        const { initAgentRunner } = await import('../../../public/scripts/extensions/in-chat-agents/agent-runner.js');
        const { initCompanionCardUi } = await import('../../../public/scripts/extensions/in-chat-agents/companion/companion-ui.js');
        initAgentRunner();
        initCompanionCardUi();

        await eventSource.emit(eventTypes.STREAM_TOKEN_RECEIVED, 'chunk 1');
        await eventSource.emit(eventTypes.STREAM_TOKEN_RECEIVED, 'chunk 2');
        await eventSource.emit(eventTypes.STREAM_TOKEN_RECEIVED, 'chunk 3');
        expect(buildRegexScriptRefsForAgent).toHaveBeenCalledTimes(1);

        activeStreamingProcessor.messageId = 1;
        await eventSource.emit(eventTypes.STREAM_TOKEN_RECEIVED, 'chunk 1');
        await eventSource.emit(eventTypes.STREAM_TOKEN_RECEIVED, 'chunk 2');
        expect(buildRegexScriptRefsForAgent).toHaveBeenCalledTimes(2);

        document.body.innerHTML = `
            <div id="chat">
                <div class="mes" mesid="2"><div class="mes_block"><div class="mes_text"></div></div></div>
                <div class="mes" mesid="8"><div class="mes_block"><div class="mes_text"></div></div></div>
            </div>
        `;
        getCompanionResults.mockClear();
        await eventSource.emit(eventTypes.CHAT_CHANGED);
        expect(getCompanionResults).toHaveBeenCalledTimes(2);
        expect(getCompanionResults).toHaveBeenNthCalledWith(1, chat[2]);
        expect(getCompanionResults).toHaveBeenNthCalledWith(2, chat[8]);
    });
});
