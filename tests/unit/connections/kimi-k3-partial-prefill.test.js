/** @jest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as walk from 'acorn-walk';

import { buildChatCompletionPreset } from '../../../public/scripts/openai-preset-utils.js';
import { readClientModule } from '../../support/util/load-declarations.js';
import { importScriptModule } from '../../support/util/script-harness.js';

const indexHtml = fs.readFileSync(fileURLToPath(new URL('../../../public/index.html', import.meta.url)), 'utf8');

let savedSettingsVersion = 0;

const mockFetch = jest.fn(async (url) => {
    if (url === '/api/settings/get') {
        return { ok: true, status: 200, json: async () => ({ result: 'file not find' }) };
    }
    return { ok: true, status: 200, json: async () => ({ result: 'ok', version: ++savedSettingsVersion }) };
});

const loaded = await importScriptModule({
    keepReal: ['scripts/openai.js'],
    fetch: mockFetch,
    mocks: {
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
        'scripts/sillybunny-model-details.js': {
            describeOpenRouterModel: jest.fn(() => ''),
            describeAimlapiModel: jest.fn(() => ''),
            describeElectronHubModel: jest.fn(() => ''),
            describeChutesModel: jest.fn(() => ''),
            getNanoGptModelTemplate: jest.fn(() => ''),
        },
        'scripts/sillybunny-request-errors.js': base => ({
            ...base,
            raiseNotice: jest.fn(),
            withdrawNotice: jest.fn(),
            createFailedResponseError: jest.fn(async () => new Error('Request failed')),
            getFailureStatus: jest.fn(() => 500),
            getRequestErrorNotice: jest.fn(() => null),
        }),
        'scripts/slash-commands/SlashCommandParser.js': {
            SlashCommandParser: { addCommandObject: jest.fn() },
        },
        'scripts/slash-commands/SlashCommand.js': {
            SlashCommand: { fromProps: jest.fn(props => props) },
        },
        'scripts/slash-commands/SlashCommandArgument.js': {
            ARGUMENT_TYPE: { STRING: 'string', NUMBER: 'number', BOOLEAN: 'boolean', LIST: 'list', DICTIONARY: 'dictionary' },
            SlashCommandArgument: { fromProps: jest.fn(props => props) },
            SlashCommandNamedArgument: { fromProps: jest.fn(props => props) },
        },
        'scripts/slash-commands/SlashCommandEnumValue.js': {
            enumTypes: {},
            SlashCommandEnumValue: class SlashCommandEnumValue {},
        },
        'scripts/sillybunny-editor/option-details.js': {
            registerOptionDetails: jest.fn(),
            hasOptionDetails: jest.fn(() => false),
        },
        'scripts/sillybunny-connection-notices.js': base => ({
            ...base,
            flagMissingKey: jest.fn(),
            showConnectionNotice: jest.fn(),
        }),
        'scripts/sillybunny-koboldcpp-models.js': {
            countStatusLoadingStart: jest.fn(),
            initKoboldCppModels: jest.fn(),
            getKoboldCppChatState: jest.fn(() => null),
            refreshKoboldCppModels: jest.fn(async () => {}),
        },
    },
});
const { script } = loaded;
if (window.$.expr?.pseudos && !window.$.expr.pseudos.is) {
    // jQuery 3.5.1 falls back to Sizzle when jsdom rejects `:has(...)`; Sizzle lacks CSS `:is(...)`.
    window.$.expr.pseudos.is = window.$.expr.createPseudo(
        selector => elem => window.$(elem).is(selector),
    );
}
const openai = await import('../../../public/scripts/openai.js');
const powerUser = await import('../../../public/scripts/power-user.js');
const initialDefaults = structuredClone(openai.oai_settings);
await script.getSettings();

function selectMainApi(api) {
    let select = document.getElementById('main_api');
    if (!select) {
        select = document.createElement('select');
        select.id = 'main_api';
        select.innerHTML = '<option value="openai">openai</option><option value="kobold">kobold</option>';
        document.body.append(select);
    }
    select.value = api;
    script.changeMainAPI();
}

afterAll(() => {
    loaded.cleanup();
});

describe('Kimi K3 partial prefill field', () => {
    beforeEach(() => {
        Object.assign(openai.oai_settings, structuredClone(initialDefaults));
        powerUser.power_user.user_prompt_bias = '';
        powerUser.power_user.show_user_prompt_bias = false;
        mockFetch.mockClear();
        document.body.innerHTML = '';
        selectMainApi('openai');
    });

    afterEach(async () => {
        script.saveSettingsDebounced.cancel?.();
        jest.useRealTimers();
        document.body.innerHTML = '';
        await Promise.resolve();
    });

    test('is registered in the preset setting map as a plain, non-connection value', () => {
        expect(openai.settingsToUpdate.kimi_partial_prefill).toEqual([
            '#openai_kimi_partial_prefill',
            'kimi_partial_prefill',
            false,
            false,
        ]);
    });

    test('defaults to empty so no existing install starts sending a prefill', () => {
        expect(initialDefaults.kimi_partial_prefill).toBe('');
    });

    test('writes back to settings on input, schedules settings persistence, and survives the settings drawer rebuild', async () => {
        jest.useFakeTimers();
        document.body.innerHTML = `
            <div id="openai_settings">
                <div id="range_block_openai">
                    <div class="range-block" data-source="custom,moonshot,nanogpt,openrouter">
                        <input id="openai_kimi_partial_prefill" type="text" value="" />
                    </div>
                </div>
            </div>
        `;

        openai.initOpenAI();

        const field = document.getElementById('openai_kimi_partial_prefill');
        expect(field).not.toBeNull();
        expect(field.closest('.inline-drawer-content')).not.toBeNull();

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            $(field).val('Understood.').trigger('input');
            expect(openai.oai_settings.kimi_partial_prefill).toBe('Understood.');

            await jest.runOnlyPendingTimersAsync();
            const saveCalls = mockFetch.mock.calls.filter(([url]) => url === '/api/settings/save');
            expect(saveCalls).toHaveLength(1);
            expect(JSON.parse(saveCalls[0][1].body).oai_settings.kimi_partial_prefill).toBe('Understood.');
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('round-trips through a preset save using the real settingsToUpdate map', () => {
        const settings = { ...openai.oai_settings, kimi_partial_prefill: 'Understood.' };

        expect(buildChatCompletionPreset(settings, openai.settingsToUpdate).kimi_partial_prefill).toBe('Understood.');
        expect(buildChatCompletionPreset(settings, openai.settingsToUpdate, { includeConnection: false, includeSampling: false }).kimi_partial_prefill)
            .toBe('Understood.');
    });

    test('the field is gated to the four K3-capable sources', () => {
        const doc = new DOMParser().parseFromString(indexHtml, 'text/html');
        const field = doc.getElementById('openai_kimi_partial_prefill');
        expect(field).not.toBeNull();
        expect(field.closest('.range-block')?.getAttribute('data-source')).toBe('custom,moonshot,nanogpt,openrouter');
    });
});

describe('effective prompt bias', () => {
    beforeEach(() => {
        Object.assign(openai.oai_settings, structuredClone(initialDefaults));
        powerUser.power_user.user_prompt_bias = 'Global bias';
        powerUser.power_user.show_user_prompt_bias = false;
        selectMainApi('openai');
    });

    test('only diverges from the global value in chat completion mode on a K3 model', () => {
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.MOONSHOT;
        openai.oai_settings.moonshot_model = 'kimi-k3';
        openai.oai_settings.kimi_partial_prefill = 'K3 prefill';
        expect(openai.getEffectivePromptBias()).toBe('K3 prefill');

        openai.oai_settings.kimi_partial_prefill = '';
        expect(openai.getEffectivePromptBias()).toBe('Global bias');

        openai.oai_settings.kimi_partial_prefill = 'K3 prefill';
        openai.oai_settings.moonshot_model = 'kimi-k2.5';
        expect(openai.getEffectivePromptBias()).toBe('Global bias');

        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.OPENAI;
        openai.oai_settings.openai_model = 'kimi-k3';
        expect(openai.getEffectivePromptBias()).toBe('Global bias');
    });

    test('drives getBiasStrings, cleanUpMessage, and messageFormatting through getEffectivePromptBias', () => {
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.MOONSHOT;
        openai.oai_settings.moonshot_model = 'kimi-k3';
        openai.oai_settings.kimi_partial_prefill = 'K3 prefill ';

        const k3Bias = script.getBiasStrings('', 'normal');
        expect(k3Bias.promptBias).toBe('K3 prefill ');
        expect(k3Bias.isUserPromptBias).toBe(true);

        const k3Cleaned = script.cleanUpMessage({
            getMessage: 'reply body',
            isImpersonate: false,
            isContinue: false,
            stoppingStrings: [],
        });
        expect(k3Cleaned).toBe('K3 prefill reply body');

        const k3Formatted = script.messageFormatting('K3 prefill reply body', 'Assistant', false, false, 0);
        expect(k3Formatted).toContain('reply body');
        expect(k3Formatted).not.toContain('K3 prefill');

        openai.oai_settings.moonshot_model = 'kimi-k2.5';
        const globalBias = script.getBiasStrings('', 'normal');
        expect(globalBias.promptBias).toBe('Global bias');
        expect(globalBias.isUserPromptBias).toBe(true);

        const globalCleaned = script.cleanUpMessage({
            getMessage: ' reply body',
            isImpersonate: false,
            isContinue: false,
            stoppingStrings: [],
        });
        expect(globalCleaned).toBe('Global bias reply body');
    });

    test('is the single source for every prefill consumer in script.js with no direct user_prompt_bias reads', () => {
        const { ast } = readClientModule('script.js');
        const effectiveBiasCallers = new Set();
        let effectiveBiasCallCount = 0;
        const directPowerUserBiasReads = [];

        walk.ancestor(ast, {
            CallExpression(node, ancestors) {
                if (node.callee?.type === 'Identifier' && node.callee.name === 'getEffectivePromptBias') {
                    effectiveBiasCallCount += 1;
                    const enclosingFn = [...ancestors].reverse().find(n => n.type === 'FunctionDeclaration' && n.id?.name);
                    if (enclosingFn) {
                        effectiveBiasCallers.add(enclosingFn.id.name);
                    }
                }
            },
            MemberExpression(node) {
                if (!node.computed
                    && node.object?.type === 'Identifier'
                    && node.object.name === 'power_user'
                    && node.property?.type === 'Identifier'
                    && node.property.name === 'user_prompt_bias') {
                    directPowerUserBiasReads.push(node.start);
                }
            },
        });

        expect(effectiveBiasCallCount).toBe(4);
        expect(effectiveBiasCallers).toEqual(new Set([
            'prepareMessageDisplayText',
            'getStreamingBlockFormatSignature',
            'getBiasStrings',
            'cleanUpMessage',
        ]));
        expect(directPowerUserBiasReads).toEqual([]);
    });
});
