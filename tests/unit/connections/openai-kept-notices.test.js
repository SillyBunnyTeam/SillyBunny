/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const openShellTarget = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-home/shell-targets.js', () => ({ openShellTarget }));
const { raiseNotice, withdrawNotice } = await import('../../../public/scripts/sillybunny-request-errors.js');
const { reportReplacedModel, reportSavedPreset, reportUnsavedPreset } = await import('../../../public/scripts/sillybunny-model-options.js');

const { t } = createI18nMock();
let toastr;

beforeEach(() => {
    toastr = globalThis.toastr = createToastrRecorder();
});

describe('a prompt that is too long', () => {
    const PROMPTS = 'error | Prompts exceed the context size | Raise the context size or turn off some prompts';
    const AGENTS = tokens => `error | Agents exceed prompt length | Your reply was not requested, because the prompt has ${tokens} tokens and the limit is 100`;

    /** `prepareOpenAIMessages()` with prompts that do not fit, or agents that add too many tokens. */
    function loadPrepare() {
        class TokenBudgetExceededError extends Error {}
        class ChatCompletion {
            setTokenBudget() {}
            log() {}
            async buildRuntimeAgentMessages() {}
            getChat() { return []; }
        }
        const state = { fits: true, agentTokens: 0 };
        const context = vm.createContext({
            console, document: {}, Promise, raiseNotice, t, toastr, withdrawNotice,
            ChatCompletion, TokenBudgetExceededError, InvalidCharacterNameError: class extends Error {},
            promptManager: { activeCharacter: {}, serviceSettings: {}, tokenHandler: {}, setChatCompletion() {}, render() {} },
            power_user: {}, oai_settings: { preset_settings_openai: 'Preset A' }, openai_messages_count: 0,
            eventSource: { emit: async () => {} }, event_types: {},
            preparePromptsForChatCompletion: async () => [],
            populateChatCompletion: async () => {
                if (!state.fits) {
                    throw new TokenBudgetExceededError();
                }
            },
            shouldCheckPostInterceptChatBudget: () => true,
            checkPostInterceptChatBudget: async () => ({ promptTokens: state.agentTokens, promptTokenBudget: 100, exceeded: state.agentTokens > 100 }),
            countChatCompletionPayloadTokensOpenAIAsync: async () => 0,
        });
        loadDeclarations(context, 'scripts/openai.js', ['prepareOpenAIMessages']);
        return { state, choose: (preset) => { context.oai_settings.preset_settings_openai = preset; }, prepare: (dryRun, type) => context.prepareOpenAIMessages({ type }, dryRun).catch(() => null) };
    }

    test('says so once when a reply is asked for, not for a token count, and goes when the prompts fit', async () => {
        const { state, prepare } = loadPrepare();
        state.fits = false;
        await prepare(true);
        expect(toastr.live).toEqual([]);

        await prepare(false);
        await prepare(false);
        expect(toastr.lines()).toEqual([PROMPTS]);

        state.fits = true;
        await prepare(true);
        expect(toastr.lines()).toEqual([PROMPTS]);
        await prepare(false);
        expect(toastr.live).toEqual([]);
    });

    test('is about its preset, and a background request neither raises nor ends the message', async () => {
        const { choose, state, prepare } = loadPrepare();
        state.fits = false;
        await prepare(false, 'quiet');
        expect(toastr.live).toEqual([]);
        await prepare(false);

        state.fits = true;
        await prepare(false, 'quiet');
        choose('Preset B');
        await prepare(false);
        expect(toastr.lines()).toEqual([PROMPTS]);
        choose('Preset A');
        await prepare(false);
        expect(toastr.live).toEqual([]);
    });

    test('says that no reply was requested when agents made it too long, in one entry with the newest numbers', async () => {
        const { state, prepare } = loadPrepare();
        state.agentTokens = 120;
        await prepare(true);
        expect(toastr.live).toEqual([]);

        await prepare(false);
        state.agentTokens = 130;
        await prepare(false);
        expect(toastr.lines()).toEqual([AGENTS(130)]);

        state.agentTokens = 90;
        await prepare(false);
        expect(toastr.live).toEqual([]);
    });
});

describe('a Chat Completion preset that is not saved', () => {
    const UNSAVED = 'error | Your preset could not be saved | Check the server connection, then save “Story” again';

    test.each([
        ['the server refuses', async () => ({ ok: false })],
        ['gets no answer', async () => { throw new TypeError('Failed to fetch'); }],
    ])('is named in one message when %s, which goes with the next save', async (name, fail) => {
        const fetch = jest.fn(fail);
        const context = vm.createContext({
            $: () => ({ append() { return this; }, prop() { return this; }, trigger() { return this; } }),
            document, event_types: {}, fetchSave: async (resource, buildInit) => fetch(resource, buildInit()), reportSavedPreset, reportUnsavedPreset, t,
            eventSource: { emit: async () => {} },
            getChatCompletionPreset: () => ({}),
            getRequestHeaders: () => ({}),
            openai_setting_names: {}, openai_settings: [], oai_settings: {},
        });
        loadDeclarations(context, 'scripts/openai.js', ['saveOpenAIPreset']);
        const save = () => context.saveOpenAIPreset('Story', {}).catch(() => null);

        await save();
        await save();
        expect(toastr.lines()).toEqual([UNSAVED]);

        fetch.mockResolvedValue({ ok: true, json: async () => ({ name: 'Story' }) });
        await save();
        expect(toastr.live).toEqual([]);
    });
});

describe('a model that the provider no longer lists', () => {
    const change = overrides => ({ source: 'xai', previous: 'grok-old', builtIn: 'grok-default', current: 'grok-new', ...overrides });

    beforeEach(() => {
        document.body.innerHTML = '<div id="connection_profile_spinner" class="hidden"></div><select id="chat_completion_source"><option>OpenAI</option><option selected>xAI (Grok)</option></select>';
    });

    test('names the old and the new one once, and opens Connections', () => {
        reportReplacedModel(change());
        reportReplacedModel(change({ previous: 'grok-new', current: 'grok-newer' }));
        expect(toastr.lines()).toEqual(['warning | Your model was changed to “grok-newer” | xAI (Grok) no longer lists “grok-new”']);

        toastr.live[0].options.onclick();
        expect(openShellTarget).toHaveBeenCalledWith('connections');
    });

    test.each([
        ['the model stayed', { current: 'grok-old' }],
        ['nobody had chosen the old one', { previous: 'grok-default' }],
        ['there was none before', { previous: '' }],
        ['the list is empty', { current: '' }],
        ['the Azure deployment decides', { source: 'azure_openai' }],
    ])('says nothing when %s', (name, overrides) => {
        reportReplacedModel(change(overrides));
        expect(toastr.live).toEqual([]);
    });

    test('says nothing while a profile is applied, which selects its own model afterwards', () => {
        document.getElementById('connection_profile_spinner').classList.remove('hidden');
        reportReplacedModel(change());
        expect(toastr.live).toEqual([]);
    });
});
