import { jest } from '@jest/globals';

export function createOpenAiScriptPeers() {
    return {
        'scripts/group-chats.js': base => ({
            ...base,
            getGroupNames: jest.fn(() => []),
        }),
        'scripts/PromptManager.js': base => ({
            ...base,
            chatCompletionDefaultPrompts: { prompts: [] },
            INJECTION_POSITION: { RELATIVE: 0, ABSOLUTE: 1 },
            Prompt: class Prompt {
                constructor(data = {}) { Object.assign(this, data); }
            },
            PromptManager: class PromptManager {
                init() {}
                setChatCompletion() {}
                preparePrompt(prompt) { return prompt; }
                log() {}
                render() {}
                getPromptCollection() { return { collection: [] }; }
                getPromptOrderForCharacter() { return []; }
                getPromptById() { return null; }
                isPromptDisabledForActiveCharacter() { return false; }
            },
            promptManagerDefaultPromptOrders: [],
        }),
        'scripts/secrets.js': base => ({
            ...base,
            SECRET_KEYS: { CUSTOM: 'api_key_custom', OPENAI: 'api_key_openai' },
            secret_state: {},
            rotateSecret: jest.fn(async () => 'sec-1'),
            writeSecret: jest.fn(async () => 'sec-1'),
        }),
        'scripts/sse-stream.js': {
            default: class EventSourceStream {},
            getEventSourceStream: jest.fn(),
        },
        'scripts/utils.js': base => ({
            ...base,
            getAudioDurationFromDataURL: jest.fn(async () => 0),
            getFileText: jest.fn(async () => ''),
            getImageSizeFromDataURL: jest.fn(async () => ({ width: 0, height: 0 })),
            getSortableDelay: jest.fn(() => 0),
            getVideoDurationFromDataURL: jest.fn(async () => 0),
            isUuid: jest.fn(() => false),
            parseJsonFile: jest.fn(async () => ({})),
            stringFormat: (str, ...args) => String(str).replace(/\{(\d+)\}/g, (_m, i) => args[i] ?? ''),
            textValueMatcher: jest.fn(() => true),
        }),
        'scripts/tokenizers.js': base => ({
            ...base,
            countChatCompletionPayloadTokensOpenAIAsync: jest.fn(async () => 0),
            countTokensOpenAIAsync: jest.fn(async () => 0),
            getTokenizerModel: jest.fn(() => 'gpt-4o'),
            primeOpenAITokenCache: jest.fn(),
        }),
        'scripts/textgen-models.js': base => ({
            ...base,
            setOpenRouterProviders: jest.fn(),
            syncNanoGptProvidersForModel: jest.fn(),
            syncOpenRouterProvidersForModel: jest.fn(),
            updateNanoGptProvidersWarning: jest.fn(),
            updateOpenRouterProvidersWarning: jest.fn(),
        }),
        'scripts/sillybunny-editor/adapters/window-content-dialogs.js': base => ({
            ...base,
            customEndpointParametersOptions: jest.fn(() => ({})),
        }),
    };
}
