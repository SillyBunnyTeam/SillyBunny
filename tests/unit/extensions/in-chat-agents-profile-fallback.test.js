/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognised by this rule. */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const originalFetch = globalThis.fetch;
let store;
let runner;
let context;
let chat;
let chatMetadata;
let extensionSettings;
let extensionPrompts;
let eventSource;

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

/** Lets microtasks run until the check holds. It fails after a fixed number of turns, so a missing event cannot hang the test. */
async function untilTrue(check, turns = 100) {
    for (let turn = 0; turn < turns; turn++) {
        if (check()) return;
        await Promise.resolve();
    }
    throw new Error(`The condition did not hold within ${turns} turns`);
}

function loadAgents(...entries) {
    store.loadAgents(entries.map((entry, order) => ({
        name: entry.id,
        prompt: entry.id,
        enabled: true,
        phase: 'post',
        injection: { order },
        postProcess: { promptTransformEnabled: true },
        ...entry,
    })));
    return store.getAgents();
}

function addMessage() {
    const message = { mes: 'original', name: 'Assistant', is_user: false, is_system: false, extra: {} };
    chat.push(message);
    return message;
}

beforeEach(async () => {
    jest.resetModules();
    jest.useFakeTimers();
    chat = [];
    chatMetadata = {};
    extensionSettings = {};
    extensionPrompts = {};
    const handlers = new Map();
    eventSource = {
        on(event, handler) {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
        },
        async emit(event, ...args) {
            for (const handler of handlers.get(event) ?? []) {
                await handler(...args);
            }
        },
    };
    const eventTypes = Object.fromEntries([
        'GENERATION_STARTED', 'GENERATION_AFTER_COMMANDS', 'GENERATION_ENDED', 'GENERATION_STOPPED',
        'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'CHARACTER_MESSAGE_RENDERED', 'IMPERSONATE_READY',
        'GENERATE_AFTER_COMBINE_PROMPTS', 'CHAT_COMPLETION_PROMPT_READY', 'MAIN_GENERATION_OUTPUT_READY',
        'GENERATION_OUTPUT_BUFFERING_DECISION', 'CHAT_COMPLETION_SETTINGS_READY', 'CHAT_CHANGED',
    ].map(name => [name, name]));
    context = {
        groupId: null,
        chatId: 'chat-a',
        chatMetadata,
        mainApi: 'openai',
        generateRaw: jest.fn(async () => 'last-output'),
        saveChat: jest.fn(),
    };
    globalThis.fetch = jest.fn(async () => ({ ok: true }));
    globalThis.document = {
        body: { dataset: {} },
        querySelector: jest.fn(() => null),
        getElementById: jest.fn(() => null),
        addEventListener: jest.fn(),
    };
    globalThis.HTMLSelectElement = class {};
    globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
    globalThis.toastr = Object.fromEntries(['clear', 'error', 'info', 'success', 'warning'].map(name => [name, jest.fn()]));
    const jquery = { length: 0, each: jest.fn(), trigger: jest.fn() };
    jquery.filter = jquery.first = () => jquery;
    globalThis.$ = () => jquery;

    jest.unstable_mockModule('../../../public/script.js', () => ({
        chat,
        chat_metadata: chatMetadata,
        extension_prompts: extensionPrompts,
        extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
        extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1 },
        ensureSwipes: jest.fn(),
        setExtensionPrompt: (key, value) => { extensionPrompts[key] = { value }; },
        substituteParams: value => String(value ?? ''),
        substituteParamsExtended: value => String(value ?? ''),
        generateQuietPrompt: (...args) => context.generateRaw(...args),
        getCurrentChatId: () => context.chatId,
        getRequestHeaders: () => ({}),
        itemizedPrompts: [],
        normalizeContentText: value => String(value ?? ''),
        saveChatDebounced: jest.fn(),
        saveSettingsDebounced: jest.fn(),
        isReplyKeptByReload: jest.fn(() => false),
        setAgentGenerationContextProvider: jest.fn(),
        stopGeneration: jest.fn(),
        streamingProcessor: null,
        syncMesToSwipe: jest.fn(),
        updateMessageTokenAccounting: jest.fn(),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
        extension_settings: extensionSettings,
        getContext: () => context,
    }));
    jest.unstable_mockModule('../../../public/scripts/events.js', () => ({ eventSource, event_types: eventTypes }));
    jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ is_group_generating: false }));
    jest.unstable_mockModule('../../../public/scripts/server-generations.js', () => ({ describeOpenChat: () => ({ key: 'chat', name: 'Chat', chat: { chat: {}, file: 'Chat' } }) }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/entry-manager.js', () => ({
        onPathfinderWorldInfoUpdated: jest.fn(), onPathfinderWorldInfoRenamed: jest.fn(), onPathfinderWorldInfoDeleted: jest.fn(),
    }));
    jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
        uuidv4: () => 'test-uuid',
        regexFromString: value => {
            const match = value.match(/^\/(.*)\/([a-z]*)$/);
            return match ? new RegExp(match[1], match[2]) : new RegExp(value);
        },
    }));
    jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
    jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
        POPUP_RESULT: { CUSTOM2: 2 },
        POPUP_TYPE: { TEXT: 1 },
        callGenericPopup: jest.fn(async () => 2),
    }));
    jest.unstable_mockModule('../../../public/scripts/tool-calling.js', () => ({
        ToolManager: {
            RECURSE_LIMIT: 5,
            registerFunctionTool: jest.fn(),
            unregisterFunctionTool: jest.fn(),
        },
    }));
    jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({ getWorldInfoPrompt: jest.fn(async () => ({ worldInfoString: '' })) }));
    jest.unstable_mockModule('../../../public/scripts/reasoning.js', () => ({ removeReasoningFromString: value => value }));
    jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: {} }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({
        getConnectionProfileDisplayName: id => id,
        getConnectionProfileModelName: () => '',
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tool-action-registry.js', () => ({
        getToolAction: () => jest.fn(async () => 'tool result'),
        getToolFormatter: () => null,
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js', () => ({
        getSettings: () => ({ pipelinePrompts: {}, pipelines: {} }),
        replaceSettings: jest.fn(),
        setSettings: jest.fn(),
        deleteTree: jest.fn(),
        isPathfinderSelfWrite: () => false,
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/prompt-store.js', () => ({
        initializePromptStore: jest.fn(),
        setPromptStorePersistHook: jest.fn(),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/default-prompts.js', () => ({
        getDefaultPrompts: () => ({}),
        getDefaultPipelines: () => ({}),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
        getPathfinderToolDefinitions: jest.fn(() => []),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js', () => ({
        getContextualLorebooks: () => [],
        getForcedToolChoice: jest.fn(() => null),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-confirmation.js', () => ({
        shouldConfirmToolCall: () => true,
        confirmToolCall: jest.fn(async () => true),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/sidecar-retrieval.js', () => ({
        PATHFINDER_RETRIEVAL_PROMPT_KEYS: ['pathfinder_sidecar_retrieval'],
        runSidecarRetrieval: jest.fn(),
        injectPathfinderRetrieval: jest.fn(),
    }));
    jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/auto-summary.js', () => ({
        resetAutoSummaryCount: jest.fn(),
        shouldAutoSummarize: () => false,
    }));
    store = await import('../../../public/scripts/extensions/in-chat-agents/agent-store.js');
    runner = await import('../../../public/scripts/extensions/in-chat-agents/agent-runner.js');
    runner.initAgentRunner();
    store.setGlobalSettings({ promptTransformShowNotifications: false, postMainInterceptShowMessageFirst: false });
});

afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    delete globalThis.HTMLSelectElement;
    delete globalThis.requestAnimationFrame;
    delete globalThis.toastr;
    delete globalThis.$;
});

describe('requests that fall back to the selected Connection Manager profile', () => {
    let readResult;
    let source;

    beforeEach(async () => {
        extensionSettings.connectionManager = {
            selectedProfile: 'selected',
            profiles: [{ id: 'selected', name: 'Selected', mode: 'cc', api: 'openai', model: 'gpt-4o' }],
        };
        readResult = profile => ({ ...profile });
        source = {
            readNext: jest.fn(async profile => readResult({ ...profile })),
            isApplying: () => false,
            getApplySequence: () => 0,
            getMainApi: () => 'openai',
            resolveMainApi: api => api,
            saveSelected: jest.fn(),
            tables: { ccCommands: ['api', 'model'], tcCommands: ['api', 'model'], allowEmpty: [], resolveServiceTier: () => undefined },
        };
        const { setProfileDirtySource } = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-read.js');
        setProfileDirtySource(source);
    });

    test.each([
        ['a regular agent', {}],
        ['a Companion', { execution: 'companion' }],
    ])('%s without a profile of its own sends through the selected profile while it is clean', async (_label, fields) => {
        const [agent] = loadAgents({ id: 'plain', ...fields });
        const sendRequest = jest.fn(async () => ({ content: 'done' }));
        context.ConnectionManagerRequestService = { sendRequest };
        const response = await runner.requestPromptTransform(agent, [{ role: 'user', content: 'test' }], 100);
        expect(sendRequest.mock.calls[0][0]).toBe('selected');
        expect(response.profileId).toBe('selected');
        expect(context.generateRaw).not.toHaveBeenCalled();
    });

    test.each([
        ['a regular agent', {}],
        ['a Companion', { execution: 'companion' }],
    ])('%s without a profile of its own sends through the live connection while the selected profile has unsaved changes', async (_label, fields) => {
        const [agent] = loadAgents({ id: 'plain', ...fields });
        readResult = profile => ({ ...profile, model: 'gpt-5' });
        const sendRequest = jest.fn(async () => ({ content: 'done' }));
        context.ConnectionManagerRequestService = { sendRequest };
        await runner.requestPromptTransform(agent, [{ role: 'user', content: 'test' }], 100);
        expect(sendRequest).not.toHaveBeenCalled();
        expect(context.generateRaw).toHaveBeenCalledTimes(1);
        expect(context.generateRaw.mock.calls[0][0]).toMatchObject({ api: 'openai' });
    });

    test('a Companion card names the main model while the mark last showed for the selected profile, and the profile otherwise', async () => {
        const [agent] = loadAgents({ id: 'card', execution: 'companion', connectionProfile: '' });
        const companions = await import('../../../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const { recordProfileDirtyState } = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-read.js');
        const labelOf = () => {
            const message = addMessage();
            return companions.setCompanionResult(message, agent, { status: 'pending' })?.card?.profileLabel
                ?? companions.getCompanionResults(message).card.profileLabel;
        };
        // The display name of an unnamed profile is its id, which the label leaves out.
        expect(labelOf()).toBe('');
        recordProfileDirtyState(true, 'selected');
        expect(labelOf()).toBe('Main model');
        recordProfileDirtyState(false, 'selected');
        expect(labelOf()).toBe('');
        expect(source.readNext).not.toHaveBeenCalled();
    });

    describe('a Companion, its card label and its batch', () => {
        const dirtyRead = async profile => ({ ...profile, model: 'gpt-5' });

        test('a finished card is labelled from where its request went, not from the last state of the mark', async () => {
            const [agent] = loadAgents({ id: 'card', execution: 'companion' });
            const message = addMessage();
            const companions = await import('../../../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
            // The mark never showed, as when the Connections tab was hidden, but the read at the request finds the changes.
            source.readNext.mockImplementation(dirtyRead);
            context.ConnectionManagerRequestService = { sendRequest: jest.fn(async () => ({ content: 'note' })) };
            await companions.runCompanionAgentOnMessage(agent.id, 0);
            expect(context.generateRaw).toHaveBeenCalledTimes(1);
            expect(companions.getCompanionResults(message).card).toMatchObject({ status: 'done', profileId: '', profileLabel: 'Main model' });
        });

        async function runBatch(secondFields) {
            const agents = loadAgents(
                { id: 'first', execution: 'companion', companion: { batch: true, batchAgentIds: ['second'] } },
                { id: 'second', execution: 'companion', ...secondFields },
            );
            const message = addMessage();
            const companions = await import('../../../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
            const sendRequest = jest.fn(async () => ({ content: '<<<companion:first>>>one<<<end:first>>>\n<<<companion:second>>>two<<<end:second>>>' }));
            context.ConnectionManagerRequestService = { sendRequest };
            await companions.runCompanionStage({ messageIndex: 0, message, activeAgents: agents });
            return sendRequest;
        }

        test('two Companions that both fall back to the selected profile share one request', async () => {
            const sendRequest = await runBatch({});
            expect(sendRequest).toHaveBeenCalledTimes(1);
            expect(sendRequest.mock.calls[0][1][1].content).toContain('<<<companion:second>>>');
        });

        test('a Companion with the selected profile as its own never batches behind one that falls back to it', async () => {
            const sendRequest = await runBatch({ connectionProfile: 'selected' });
            expect(sendRequest).toHaveBeenCalledTimes(2);
            for (const [, messages] of sendRequest.mock.calls) {
                expect(messages[1].content).not.toContain('<<<companion:');
            }
        });
    });

    describe('Stop during the read that decides where a request goes', () => {
        const messages = [{ role: 'user', content: 'test' }];

        /** Makes the read wait, and gives a way to release it with a clean profile. */
        function holdRead() {
            const read = deferred();
            source.readNext.mockImplementation(() => read.promise);
            return { release: () => read.resolve({ ...extensionSettings.connectionManager.profiles[0] }) };
        }

        const readStarted = () => untilTrue(() => source.readNext.mock.calls.length > 0);

        test('requestPromptTransform sends no request', async () => {
            const [agent] = loadAgents({ id: 'plain' });
            const sendRequest = jest.fn(async () => ({ content: 'done' }));
            context.ConnectionManagerRequestService = { sendRequest };
            const read = holdRead();
            const running = runner.requestPromptTransform(agent, messages, 100).catch(error => error);
            await readStarted();
            runner.cancelAgentGeneration();
            read.release();
            await expect(running).resolves.toMatchObject({ name: 'AbortError' });
            expect(sendRequest).not.toHaveBeenCalled();
            expect(context.generateRaw).not.toHaveBeenCalled();
        });
    });

    describe('one read decides where a prompt transform or an interceptor goes', () => {
        const interceptFields = { phase: 'pre', preProcess: { mode: 'intercept', interceptTiming: 'pre-generation', applyMode: 'wrap' } };

        async function runIntercept(text = 'original') {
            await eventSource.emit('GENERATION_STARTED', 'normal', {}, false);
            const data = { prompt: text, text, chat: [{ role: 'user', content: text }] };
            await eventSource.emit('GENERATE_AFTER_COMBINE_PROMPTS', data);
            return data;
        }

        test('a prompt transform reads once, and the request goes where the result says', async () => {
            const [agent] = loadAgents({ id: 'plain' });
            const sendRequest = jest.fn(async () => ({ content: 'transformed' }));
            context.ConnectionManagerRequestService = { sendRequest };
            // The first read would send through the profile and a second one through the live connection, if there were a second.
            source.readNext
                .mockImplementationOnce(async profile => ({ ...profile }))
                .mockImplementation(async profile => ({ ...profile, model: 'gpt-5' }));
            const result = await runner.runSingleAgentPostPassesOnText(agent, 'original', 'normal');
            expect(source.readNext).toHaveBeenCalledTimes(1);
            expect(sendRequest.mock.calls[0][0]).toBe('selected');
            expect(context.generateRaw).not.toHaveBeenCalled();
            expect(result.text).toBe('transformed');
        });

        test('an interceptor reads once, and the request goes where the result says', async () => {
            loadAgents({ id: 'plain', ...interceptFields });
            const sendRequest = jest.fn(async () => ({ content: 'intercepted' }));
            context.ConnectionManagerRequestService = { sendRequest };
            source.readNext
                .mockImplementationOnce(async profile => ({ ...profile }))
                .mockImplementation(async profile => ({ ...profile, model: 'gpt-5' }));
            await runIntercept();
            expect(source.readNext).toHaveBeenCalledTimes(1);
            expect(sendRequest.mock.calls[0][0]).toBe('selected');
            expect(context.generateRaw).not.toHaveBeenCalled();
        });

        test('a skipped prompt transform reads nothing', async () => {
            const [agent] = loadAgents({ id: 'plain' });
            context.ConnectionManagerRequestService = { sendRequest: jest.fn(async () => ({ content: 'x' })) };
            await runner.runSingleAgentPostPassesOnText(agent, '   ', 'normal');
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('a Stop during the read of a prompt transform leaves the text alone and sends nothing', async () => {
            const [agent] = loadAgents({ id: 'plain' });
            const sendRequest = jest.fn(async () => ({ content: 'transformed' }));
            context.ConnectionManagerRequestService = { sendRequest };
            const read = deferred();
            source.readNext.mockImplementation(() => read.promise);
            const running = runner.runSingleAgentPostPassesOnText(agent, 'original', 'normal');
            await untilTrue(() => source.readNext.mock.calls.length > 0);
            runner.cancelAgentGeneration();
            read.resolve({ ...extensionSettings.connectionManager.profiles[0] });
            const result = await running;
            expect(result.text).toBe('original');
            expect(sendRequest).not.toHaveBeenCalled();
            expect(context.generateRaw).not.toHaveBeenCalled();
        });

        test('a Stop during the read of an interceptor leaves the context alone and sends nothing', async () => {
            loadAgents({ id: 'plain', ...interceptFields });
            const sendRequest = jest.fn(async () => ({ content: 'intercepted' }));
            context.ConnectionManagerRequestService = { sendRequest };
            await eventSource.emit('GENERATION_STARTED', 'normal', {}, false);
            const read = deferred();
            source.readNext.mockImplementation(() => read.promise);
            const data = { prompt: 'original', text: 'original', chat: [{ role: 'user', content: 'original' }] };
            const running = eventSource.emit('GENERATE_AFTER_COMBINE_PROMPTS', data);
            await untilTrue(() => source.readNext.mock.calls.length > 0);
            runner.cancelAgentGeneration();
            read.resolve({ ...extensionSettings.connectionManager.profiles[0] });
            await running;
            expect(data.prompt).toBe('original');
            expect(data.chat).toEqual([{ role: 'user', content: 'original' }]);
            expect(sendRequest).not.toHaveBeenCalled();
            expect(context.generateRaw).not.toHaveBeenCalled();
        });
    });

    test('an agent with a profile of its own keeps it while the selected profile has unsaved changes', async () => {
        const [agent] = loadAgents({ id: 'own', connectionProfile: 'own-profile' });
        readResult = profile => ({ ...profile, model: 'gpt-5' });
        const sendRequest = jest.fn(async () => ({ content: 'done' }));
        context.ConnectionManagerRequestService = { sendRequest };
        await runner.requestPromptTransform(agent, [{ role: 'user', content: 'test' }], 100);
        expect(sendRequest.mock.calls[0][0]).toBe('own-profile');
        expect(source.readNext).not.toHaveBeenCalled();
    });
});
