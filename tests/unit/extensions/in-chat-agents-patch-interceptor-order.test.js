/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('In-Chat Agents patch interceptors run in sequence', () => {
    let restoreGlobals = () => {};

    afterEach(() => {
        restoreGlobals();
    });

    async function loadAgentRunner() {
        jest.resetModules();
        const listeners = new Map();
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
        };
        const eventSource = {
            on: jest.fn((name, fn) => {
                if (!listeners.has(name)) listeners.set(name, []);
                listeners.get(name).push(fn);
            }),
            emit: jest.fn(async (name, ...args) => {
                for (const fn of listeners.get(name) ?? []) {
                    await fn(...args);
                }
            }),
        };

        let enabledAgents = [];
        // The default value of the setting that governs append agents: it must not change how patch interceptors run.
        const globalSettings = { appendAgentsExecutionMode: 'parallel' };
        let respond = async () => '';
        const generateQuietPrompt = jest.fn(async ({ quietPrompt }) => respond(quietPrompt));

        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat: [],
            chat_metadata: {},
            ensureSwipes: jest.fn(),
            extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
            extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
            extension_prompts: {},
            setExtensionPrompt: jest.fn(),
            setAgentGenerationContextProvider: jest.fn(),
            substituteParams: jest.fn(v => String(v ?? '')),
            substituteParamsExtended: jest.fn(v => String(v ?? '')),
            generateQuietPrompt,
            getCurrentChatId: jest.fn(() => 'chat-parallel'),
            itemizedPrompts: [],
            normalizeContentText: jest.fn(v => String(v ?? '')),
            saveChatDebounced: jest.fn(),
            stopGeneration: jest.fn(() => false),
            streamingProcessor: null,
            syncMesToSwipe: jest.fn(),
            updateMessageTokenAccounting: jest.fn(async () => ({})),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
            getContext: jest.fn(() => ({ chat: [] })),
        }));
        await jest.unstable_mockModule('../../../public/scripts/server-generations.js', () => ({ describeOpenChat: () => ({ key: 'chat', name: 'Chat', chat: { chat: {}, file: 'Chat' } }) }));
        await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
            eventSource,
            event_types: eventTypes,
        }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
        await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ is_group_generating: false }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
            POPUP_RESULT: {},
            POPUP_TYPE: {},
            callGenericPopup: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/tool-calling.js', () => ({
            ToolManager: {
                RECURSE_LIMIT: 5,
                registerFunctionTool: jest.fn(),
                unregisterFunctionTool: jest.fn(),
            },
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
            areAgentsGloballyEnabled: () => true,
            getAgentById: id => enabledAgents.find(a => a.id === id) ?? null,
            getAgents: () => enabledAgents,
            getAgentRegexScripts: () => [],
            getEnabledAgents: () => enabledAgents,
            getEnabledToolAgents: () => [],
            getGlobalSettings: () => globalSettings,
            getPromptTransformMode: () => 'rewrite',
            isCompanionAgent: () => false,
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
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            regexFromString: jest.fn(),
            uuidv4: () => 'uuid-1',
        }));
        await jest.unstable_mockModule('../../../public/scripts/chat-backup-sequence.js', () => ({
            resetChatBackupSequence: jest.fn(),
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
            buildRegexScriptRefsForAgent: () => [],
            cacheAgentRegexScripts: jest.fn(),
            migrateLegacyRegexSnapshotsInMessages: () => 0,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/regex-scripts.js', () => ({
            AGENT_REGEX_PLACEMENT: {},
            applyRegexScriptList: value => value,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js', () => ({
            COMPANION_RESULTS_EXTRA_KEY: 'inChatAgentCompanionResults',
            collectRecentCompanionResultEntries: () => [],
            getCompanionReferenceIds: () => [],
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tracker-state.js', () => ({
            getTrackerMetadataKey: () => '',
            getTrackerRepairPayload: () => ({ payload: '' }),
            inspectTrackerState: () => ({ status: 'valid' }),
            mergeTrackerRepairPayload: () => ({ changed: false, text: '' }),
            TRACKER_REPAIR_INSTRUCTION: '',
        }));

        const prevDocument = globalThis.document;
        const prevWindow = globalThis.window;
        const prevJquery = globalThis.$;
        const createJqueryMock = () => ({
            length: 0,
            filter: jest.fn(() => createJqueryMock()),
            find: jest.fn(() => createJqueryMock()),
            each: jest.fn(() => createJqueryMock()),
            text: jest.fn(() => ''),
            remove: jest.fn(() => createJqueryMock()),
            on: jest.fn(() => createJqueryMock()),
            off: jest.fn(() => createJqueryMock()),
            trim: jest.fn(() => ''),
        });
        globalThis.$ = jest.fn(() => createJqueryMock());
        globalThis.document = {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            visibilityState: 'visible',
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
        };
        globalThis.window = {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        };

        const { initAgentRunner } = await import('../../../public/scripts/extensions/in-chat-agents/agent-runner.js');
        initAgentRunner();

        restoreGlobals = () => {
            for (const [key, previous] of [['document', prevDocument], ['window', prevWindow], ['$', prevJquery]]) {
                if (previous === undefined) {
                    delete globalThis[key];
                } else {
                    globalThis[key] = previous;
                }
            }
        };

        return {
            eventSource,
            eventTypes,
            generateQuietPrompt,
            setAgents: agents => { enabledAgents = agents; },
            setResponder: fn => { respond = fn; },
            setSettings: update => { Object.assign(globalSettings, update); },
        };
    }

    const patchAgent = (id, order, tag, prompt, timing = 'pre-generation') => ({
        id,
        name: id,
        phase: 'pre',
        prompt,
        injection: { order, role: 0 },
        preProcess: { mode: 'intercept', interceptTiming: timing, applyMode: 'patch', patchStartTag: `<${tag}>`, patchEndTag: `</${tag}>` },
        conditions: {},
    });

    /** Answers each patch agent once its gate opens, and records what the second one was shown. */
    function createGatedResponder() {
        const gateFirst = deferred();
        const gateSecond = deferred();
        const started = [];
        const prompts = {};
        const respond = async (quietPrompt) => {
            if (quietPrompt.includes('First patch prompt')) {
                started.push('first');
                prompts.first = quietPrompt;
                await gateFirst.promise;
                return 'first patch note';
            }
            if (quietPrompt.includes('Second patch prompt')) {
                started.push('second');
                prompts.second = quietPrompt;
                await gateSecond.promise;
                return 'second patch note';
            }
            return '';
        };
        return { respond, gateFirst, gateSecond, started, prompts };
    }

    const nextTick = () => new Promise(resolve => setImmediate(resolve));

    test('the second patch agent waits for the first and sees its patch in the chat context', async () => {
        const runner = await loadAgentRunner();
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        // The list is out of order on purpose: the injection order decides who runs first.
        runner.setAgents([
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
            patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
        const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);

        await nextTick();
        expect(started).toEqual(['first']);

        gateFirst.resolve();
        await nextTick();
        expect(started).toEqual(['first', 'second']);
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.first).not.toContain('first patch note');
        expect(prompts.second).toContain('first patch note');
        expect(eventData.chat).toEqual([
            { role: 'user', content: 'Base prompt' },
            { role: 'system', content: '<p1>\nfirst patch note\n</p1>' },
            { role: 'system', content: '<p2>\nsecond patch note\n</p2>' },
        ]);
    });

    test('the second patch agent sees the first patch in a text prompt', async () => {
        const runner = await loadAgentRunner();
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        runner.setAgents([
            patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const textData = { prompt: 'Original text', dryRun: false };
        const pendingRun = runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);

        await nextTick();
        expect(started).toEqual(['first']);
        gateFirst.resolve();
        await nextTick();
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.second).toContain('first patch note');
        expect(textData.prompt.indexOf('first patch note')).toBeGreaterThan(-1);
        expect(textData.prompt.indexOf('first patch note')).toBeLessThan(textData.prompt.indexOf('second patch note'));
    });

    test('post-main patch agents run in sequence too, and the second sees the first patch in the generated text', async () => {
        const runner = await loadAgentRunner();
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        runner.setAgents([
            patchAgent('patch-first', 10, 'p1', 'First patch prompt', 'post-main-generation'),
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt', 'post-main-generation'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const data = { text: 'Generated reply' };
        const pendingRun = runner.eventSource.emit(runner.eventTypes.MAIN_GENERATION_OUTPUT_READY, data);

        await nextTick();
        expect(started).toEqual(['first']);
        gateFirst.resolve();
        await nextTick();
        expect(started).toEqual(['first', 'second']);
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.second).toContain('first patch note');
        expect(data.text.indexOf('first patch note')).toBeGreaterThan(-1);
        expect(data.text.indexOf('first patch note')).toBeLessThan(data.text.indexOf('second patch note'));
    });

    test('replace interceptors still run in sequence, and the second sees the rewritten text', async () => {
        const runner = await loadAgentRunner();
        const started = [];
        runner.setResponder(async quietPrompt => {
            if (quietPrompt.includes('Replace pass one')) {
                started.push('replace-1');
                return 'replaced-step-1';
            }
            if (quietPrompt.includes('Replace pass two')) {
                started.push('replace-2');
                return `saw:${quietPrompt.includes('replaced-step-1')}`;
            }
            return '';
        });
        const replaceAgent = (id, order, prompt) => ({
            id, name: id, phase: 'pre', prompt, injection: { order, role: 0 }, preProcess: { mode: 'intercept', applyMode: 'replace' }, conditions: {},
        });
        runner.setAgents([replaceAgent('rep-1', 10, 'Replace pass one'), replaceAgent('rep-2', 20, 'Replace pass two')]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const textData = { prompt: 'Original text', dryRun: false };
        await runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);

        expect(started).toEqual(['replace-1', 'replace-2']);
        expect(textData.prompt).toBe('saw:true');
    });

    // Runs microtasks only, so a test never waits on a timer to see that a request has started.
    const settle = async () => {
        for (let i = 0; i < 50; i++) await Promise.resolve();
    };

    test.each([
        ['missing', {}],
        ['null', { patchAgentsExecutionMode: null }],
        ['unknown', { patchAgentsExecutionMode: 'legacy' }],
        ['sequential', { patchAgentsExecutionMode: 'sequential' }],
    ])('the %s setting runs the second patch agent after the first', async (_, settings) => {
        const runner = await loadAgentRunner();
        runner.setSettings(settings);
        const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
        runner.setResponder(respond);
        runner.setAgents([
            patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
            patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
        ]);

        await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
        const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false });
        await settle();
        expect(started).toEqual(['first']);

        gateFirst.resolve();
        await settle();
        expect(started).toEqual(['first', 'second']);
        gateSecond.resolve();
        await pendingRun;

        expect(prompts.second).toContain('first patch note');
    });

    describe('with Patch Agents Execution set to Parallel', () => {
        async function loadParallelRunner() {
            const runner = await loadAgentRunner();
            runner.setSettings({ patchAgentsExecutionMode: 'parallel' });
            return runner;
        }

        test('two independent patch agents overlap, each is shown the original chat, and the patches are applied in list order', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
            runner.setResponder(respond);
            // The list is out of order on purpose: the injection order decides the order of the patches.
            runner.setAgents([
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);
            await settle();

            // Both requests are in flight while both gates are closed.
            expect(started).toEqual(['first', 'second']);

            // The second agent answers first, and nothing is applied until the first one has answered too.
            gateSecond.resolve();
            await settle();
            expect(eventData.chat).toEqual([{ role: 'user', content: 'Base prompt' }]);
            gateFirst.resolve();
            await pendingRun;

            expect(prompts.first).not.toContain('second patch note');
            expect(prompts.second).not.toContain('first patch note');
            expect(eventData.chat).toEqual([
                { role: 'user', content: 'Base prompt' },
                { role: 'system', content: '<p1>\nfirst patch note\n</p1>' },
                { role: 'system', content: '<p2>\nsecond patch note\n</p2>' },
            ]);
        });

        test('two independent patch agents overlap in a text prompt, and the patches are appended in list order', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
            runner.setResponder(respond);
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const textData = { prompt: 'Original text', dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);
            await settle();
            expect(started).toEqual(['first', 'second']);

            gateSecond.resolve();
            gateFirst.resolve();
            await pendingRun;

            expect(prompts.second).not.toContain('first patch note');
            expect(textData.prompt).toBe('Original text\n\n<p1>\nfirst patch note\n</p1>\n\n<p2>\nsecond patch note\n</p2>');
        });

        test('an interceptor that is not a patch ends the batch, and later agents see its result', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started } = createGatedResponder();
            runner.setResponder(async quietPrompt => {
                if (quietPrompt.includes('Replace pass')) {
                    started.push('replace');
                    return `rewritten:${quietPrompt.includes('first patch note')}:${quietPrompt.includes('second patch note')}`;
                }
                if (quietPrompt.includes('Third patch prompt')) {
                    started.push('third');
                    return `third patch note:${quietPrompt.includes('rewritten')}`;
                }
                return respond(quietPrompt);
            });
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
                { id: 'rep', name: 'rep', phase: 'pre', prompt: 'Replace pass', injection: { order: 30, role: 0 }, preProcess: { mode: 'intercept', applyMode: 'replace' }, conditions: {} },
                patchAgent('patch-third', 40, 'p3', 'Third patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const textData = { prompt: 'Original text', dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.GENERATE_AFTER_COMBINE_PROMPTS, textData);
            await settle();
            expect(started).toEqual(['first', 'second']);

            gateFirst.resolve();
            gateSecond.resolve();
            await pendingRun;

            expect(started).toEqual(['first', 'second', 'replace', 'third']);
            expect(textData.prompt).toBe('rewritten:true:true\n\n<p3>\nthird patch note:true\n</p3>');
        });

        test('one failing agent leaves its patch out and does not stop the others', async () => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const runner = await loadParallelRunner();
            const { gateFirst, started } = createGatedResponder();
            runner.setResponder(async quietPrompt => {
                if (quietPrompt.includes('Second patch prompt')) {
                    started.push('second');
                    throw new Error('provider refused');
                }
                if (quietPrompt.includes('Third patch prompt')) {
                    started.push('third');
                    return 'third patch note';
                }
                started.push('first');
                await gateFirst.promise;
                return 'first patch note';
            });
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
                patchAgent('patch-third', 30, 'p3', 'Third patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);
            await settle();
            // The failure of the second agent does not wait for the first one.
            expect(started).toEqual(['first', 'second', 'third']);

            gateFirst.resolve();
            await pendingRun;

            expect(eventData.chat).toEqual([
                { role: 'user', content: 'Base prompt' },
                { role: 'system', content: '<p1>\nfirst patch note\n</p1>' },
                { role: 'system', content: '<p3>\nthird patch note\n</p3>' },
            ]);
            expect(warn.mock.calls.some(([message]) => String(message).includes('"patch-second" failed'))).toBe(true);
        });

        test('a stop while the batch is in flight applies none of its patches', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started } = createGatedResponder();
            runner.setResponder(respond);
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const eventData = { chat: [{ role: 'user', content: 'Base prompt' }], dryRun: false };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.CHAT_COMPLETION_PROMPT_READY, eventData);
            await settle();
            expect(started).toEqual(['first', 'second']);

            // The first agent has answered when the stop arrives, and the second answers after it.
            gateFirst.resolve();
            await settle();
            await runner.eventSource.emit(runner.eventTypes.GENERATION_STOPPED);
            gateSecond.resolve();
            await pendingRun;

            expect(eventData.chat).toEqual([{ role: 'user', content: 'Base prompt' }]);
            expect(started).toEqual(['first', 'second']);
        });

        test('post-main patch agents still run in sequence', async () => {
            const runner = await loadParallelRunner();
            const { respond, gateFirst, gateSecond, started, prompts } = createGatedResponder();
            runner.setResponder(respond);
            runner.setAgents([
                patchAgent('patch-first', 10, 'p1', 'First patch prompt', 'post-main-generation'),
                patchAgent('patch-second', 20, 'p2', 'Second patch prompt', 'post-main-generation'),
            ]);

            await runner.eventSource.emit(runner.eventTypes.GENERATION_STARTED, 'normal', {}, false);
            const data = { text: 'Generated reply' };
            const pendingRun = runner.eventSource.emit(runner.eventTypes.MAIN_GENERATION_OUTPUT_READY, data);
            await settle();
            expect(started).toEqual(['first']);
            gateFirst.resolve();
            await settle();
            gateSecond.resolve();
            await pendingRun;

            expect(prompts.second).toContain('first patch note');
        });
    });
});
