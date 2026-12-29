/** @jest-environment jsdom */
/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { importOpenAiModule } from '../../support/util/openai-harness.js';
import { importScriptModule } from '../../support/util/script-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
const jquerySource = readFileSync(path.join(repoRoot, 'public', 'lib', 'jquery-3.5.1.min.js'), 'utf8');
const settle = async () => {
    for (let index = 0; index < 5; index++) await Promise.resolve();
};

(0, eval)(jquerySource);
$.fn.select2 = function () { return this; };
$.fn.sortable = function () { return this; };

// Mount top-level click targets (#save_proxy, #save_custom_endpoint) before importing openai.js because it binds them at module evaluation time.
function createProxyAndCustomDom() {
    document.body.innerHTML = `
        <select id="chat_completion_source">
            <option value="openai">OpenAI</option>
            <option value="claude">Claude</option>
            <option value="makersuite">AI Studio</option>
            <option value="custom">Custom</option>
        </select>
        <select id="settings_preset_openai">
            <option value="0">Default</option>
            <option value="1">StoryPreset</option>
        </select>
        <select id="openai_proxy_preset"></select>
        <input id="openai_reverse_proxy_name" type="text" value="" />
        <input id="openai_reverse_proxy" type="text" value="" />
        <input id="openai_proxy_access_key" type="text" value="" />
        <select id="openai_proxy_source">
            <option value="">None (Don't switch)</option>
            <option value="openai">OpenAI</option>
            <option value="claude">Claude</option>
            <option value="makersuite">AI Studio</option>
        </select>
        <button id="save_proxy" type="button"></button>
        <select id="custom_endpoint_preset"></select>
        <input id="custom_endpoint_preset_name" type="text" value="" />
        <input id="custom_api_url_text" type="text" value="" />
        <input id="api_key_custom" type="text" value="" />
        <input id="custom_model_id" type="text" value="" />
        <select id="model_custom_select" class="model_custom_select"></select>
        <textarea id="custom_include_body"></textarea>
        <textarea id="custom_exclude_body"></textarea>
        <textarea id="custom_include_headers"></textarea>
        <button id="save_custom_endpoint" type="button"></button>
        <button id="api_button_openai" type="button"></button>
    `;
}

function resetDomValues() {
    $('#chat_completion_source').val('openai');
    $('#settings_preset_openai').val('0');
    $('#openai_proxy_preset').empty();
    $('#openai_reverse_proxy_name').val('');
    $('#openai_reverse_proxy').val('');
    $('#openai_proxy_access_key').val('');
    $('#openai_proxy_source').val('');
    $('#custom_endpoint_preset').empty();
    $('#custom_endpoint_preset_name').val('');
    $('#custom_api_url_text').val('');
    $('#api_key_custom').val('').removeAttr('placeholder');
    $('#custom_model_id').val('');
    $('#model_custom_select').empty();
    $('#custom_include_body').val('');
    $('#custom_exclude_body').val('');
    $('#custom_include_headers').val('');
}

// Run before importOpenAiModule mocks public/script.js so both real script.js and real openai.js execute together.
describe('script.js Custom endpoint profile settings', () => {
    test('loads OpenAI settings before awaiting Custom endpoint profiles and persists sanitized profiles on save', async () => {
        const previousGlobals = {
            $: globalThis.$,
            jQuery: globalThis.jQuery,
            window$: window.$,
            windowJQuery: window.jQuery,
            toastr: globalThis.toastr,
            windowToastr: window.toastr,
            bodyHtml: document.body.innerHTML,
        };

        const loadedSettingsPayload = {
            _version: 1,
            username: 'Tester',
            oai_settings: {
                chat_completion_source: 'custom',
                custom_url: 'https://stale.example/v1',
                custom_model: 'stale-model',
                custom_include_body: 'live_override: true',
            },
            custom_endpoint_presets: [
                {
                    name: 'Bound',
                    url: 'https://bound.example/v1',
                    model: 'm1',
                    key: '',
                    secretId: 'sec-1',
                    custom_include_body: 'profile_default: true',
                },
            ],
            selected_custom_endpoint_preset: {
                name: 'Bound',
            },
        };

        let savedPayload = null;
        const fetchMock = jest.fn(async (url, init) => {
            if (url === '/api/settings/get') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        settings: JSON.stringify(loadedSettingsPayload),
                        openai_settings: [JSON.stringify({ temp_openai: 1 })],
                        openai_setting_names: ['Default'],
                        enable_accounts: false,
                        enable_extensions: false,
                    }),
                };
            }
            if (url === '/api/settings/save') {
                savedPayload = JSON.parse(init.body);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ version: (savedPayload._version ?? 1) + 1 }),
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({}),
                text: async () => '',
            };
        });

        let loaded = null;
        try {
            createProxyAndCustomDom();
            loaded = await importScriptModule({
                dom: null,
                keepReal: ['scripts/openai.js'],
                fetch: fetchMock,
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
                    'scripts/sillybunny-connection-notices.js': base => ({
                        ...base,
                        flagMissingKey: jest.fn(),
                    }),
                    'scripts/sillybunny-koboldcpp-models.js': {
                        countStatusLoadingStart: jest.fn(),
                        initKoboldCppModels: jest.fn(),
                        getKoboldCppChatState: jest.fn(() => null),
                        refreshKoboldCppModels: jest.fn(async () => {}),
                    },
                    'scripts/sillybunny-request-errors.js': base => ({
                        ...base,
                        raiseNotice: jest.fn(),
                        withdrawNotice: jest.fn(),
                        createFailedResponseError: jest.fn(async () => new Error('Request failed')),
                        getFailureStatus: jest.fn(() => 500),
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
                        toDetails: jest.fn(v => v),
                        detailsToText: jest.fn(() => ''),
                        renderDetails: jest.fn(() => document.createElement('div')),
                        icon: jest.fn(),
                        link: jest.fn(),
                        badge: jest.fn(),
                        createDetailsMapper: jest.fn(() => jest.fn()),
                    },
                    'scripts/sillybunny-model-details.js': {
                        describeAimlapiModel: jest.fn(),
                        describeChutesModel: jest.fn(),
                        describeElectronHubModel: jest.fn(),
                        describeHordeModel: jest.fn(),
                        describeMancerModel: jest.fn(),
                        describeOpenRouterModel: jest.fn(),
                        describeTogetherModel: jest.fn(),
                        plainText: value => String(value ?? ''),
                    },
                },
            });

            const liveOpenAi = await import('../../../public/scripts/openai.js');
            let snapshotAtSettingsLoadedAfter = null;
            loaded.eventSource.on(loaded.script.event_types.SETTINGS_LOADED_AFTER, () => {
                snapshotAtSettingsLoadedAfter = {
                    selectedName: liveOpenAi.selected_custom_endpoint_preset?.name ?? null,
                    customUrl: liveOpenAi.oai_settings.custom_url,
                    customModel: liveOpenAi.oai_settings.custom_model,
                    customIncludeBody: liveOpenAi.oai_settings.custom_include_body,
                    presetCount: liveOpenAi.custom_endpoint_presets.length,
                };
            });

            await loaded.script.getSettings();

            expect(snapshotAtSettingsLoadedAfter).toEqual({
                selectedName: 'Bound',
                customUrl: 'https://bound.example/v1',
                customModel: 'm1',
                customIncludeBody: 'live_override: true',
                presetCount: 2,
            });

            liveOpenAi.selected_custom_endpoint_preset.key = 'should-be-stripped';
            liveOpenAi.custom_endpoint_presets.push({
                name: 'Legacy',
                url: 'https://legacy.example/v1',
                model: 'm2',
                key: 'inline-legacy-key',
            });

            const saved = await loaded.script.saveSettings(0, { returnResult: true });
            expect(saved).toBe(true);
            expect(savedPayload).not.toBeNull();
            expect(savedPayload.custom_endpoint_presets.find(p => p.name === 'Bound')).toMatchObject({
                name: 'Bound',
                url: 'https://bound.example/v1',
                model: 'm1',
                secretId: 'sec-1',
                key: '',
            });
            expect(savedPayload.custom_endpoint_presets.find(p => p.name === 'Legacy')).toMatchObject({
                name: 'Legacy',
                url: 'https://legacy.example/v1',
                model: 'm2',
                key: 'inline-legacy-key',
            });
            expect(savedPayload.selected_custom_endpoint_preset).toMatchObject({
                name: 'Bound',
                url: 'https://bound.example/v1',
                model: 'm1',
                secretId: 'sec-1',
                key: '',
            });
        } finally {
            loaded?.cleanup();
            globalThis.$ = previousGlobals.$;
            globalThis.jQuery = previousGlobals.jQuery;
            window.$ = previousGlobals.window$;
            window.jQuery = previousGlobals.windowJQuery;
            globalThis.toastr = previousGlobals.toastr;
            window.toastr = previousGlobals.windowToastr;
            document.body.innerHTML = previousGlobals.bodyHtml;
        }
    });
});

describe('OpenAI proxy and Custom endpoint preset behaviour', () => {
    let openai;
    let mocks;
    let initialDefaults;
    let originalFetch;

    beforeAll(async () => {
        createProxyAndCustomDom();
        ({ openai, mocks } = await importOpenAiModule({ resetModules: true }));
        initialDefaults = structuredClone(openai.oai_settings);
        openai.initOpenAI();
    });

    beforeEach(async () => {
        originalFetch = globalThis.fetch;
        globalThis.fetch = jest.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ data: [{ id: 'fetched-model' }] }),
        }));
        Object.assign(openai.oai_settings, structuredClone(initialDefaults));
        Object.keys(mocks.secrets.secret_state).forEach(key => delete mocks.secrets.secret_state[key]);
        mocks.secrets.writeSecret.mockReset().mockResolvedValue('written-secret-id');
        mocks.secrets.rotateSecret.mockReset().mockResolvedValue('rotated-secret-id');
        mocks.script.saveSettings.mockReset().mockResolvedValue(true);
        mocks.script.saveSettingsDebounced.mockReset();
        mocks.script.setOnlineStatus.mockReset();
        mocks.script.resultCheckStatus.mockReset();
        mocks.script.startStatusLoading.mockReset();
        mocks.fetchResumable.mockReset();
        global.toastr.success.mockReset();
        global.toastr.warning.mockReset();
        global.toastr.error.mockReset();
        resetDomValues();
        await openai.loadCustomEndpointPresets({ custom_endpoint_presets: [], selected_custom_endpoint_preset: null });
        openai.loadProxyPresets({ proxies: [{ name: 'None', url: '', password: '', source: '' }], selected_proxy: { name: 'None', url: '', password: '', source: '' } });
    });

    afterEach(async () => {
        globalThis.fetch = originalFetch;
        await Promise.resolve();
    });

    afterAll(async () => {
        document.body.innerHTML = '';
        await Promise.resolve();
    });

    test('shows explicit reverse proxy and Custom endpoint selectors in index.html', () => {
        expect(indexHtml).toContain('id="openai_proxy_source"');
        expect(indexHtml).toContain('None (Don\'t switch)');
        expect(indexHtml).toContain('value="makersuite"');
        expect(indexHtml).toContain('id="custom_endpoint_preset"');
        expect(indexHtml).toContain('id="save_custom_endpoint"');
        expect(indexHtml).toContain('id="delete_custom_endpoint"');
        expect(indexHtml).toContain('id="custom_endpoint_preset_name"');
        expect(indexHtml).toMatch(/<span data-i18n="Saved Custom OpenAI-compatible URLs, API keys, model IDs, and Additional Parameters">\s*Saved Custom OpenAI-compatible URLs, API keys, model IDs, and Additional Parameters\s*<\/span>/);
    });

    test('saves reverse proxy presets with their selected backend binding and renders clean source indicators', () => {
        $('#openai_reverse_proxy_name').val('Gemini Proxy');
        $('#openai_reverse_proxy').val('https://proxy.example/gemini');
        $('#openai_proxy_access_key').val('secret-pw');
        $('#openai_proxy_source').val(openai.chat_completion_sources.MAKERSUITE);

        $('#save_proxy').trigger('click');

        const saved = openai.proxies.find(preset => preset.name === 'Gemini Proxy');
        expect(saved).toMatchObject({
            name: 'Gemini Proxy',
            url: 'https://proxy.example/gemini',
            password: 'secret-pw',
            source: openai.chat_completion_sources.MAKERSUITE,
        });
        const option = document.querySelector('#openai_proxy_preset option[value="Gemini Proxy"]');
        expect(option?.innerText || option?.textContent).toBe('Gemini Proxy [AI Studio]');
    });

    test('applies proxy credentials before switching Chat Completion source and keeps two-way source sync without redundant reconnects', () => {
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.OPENAI;
        openai.loadProxyPresets({
            proxies: [
                { name: 'None', url: '', password: '', source: '' },
                { name: 'Claude Proxy', url: 'https://claude.proxy/v1', password: 'cpw', source: 'claude' },
            ],
            selected_proxy: { name: 'None', url: '', password: '', source: '' },
        });

        const credentialsDuringSourceChange = [];
        const spyHandler = () => {
            credentialsDuringSourceChange.push({
                url: openai.oai_settings.reverse_proxy,
                password: openai.oai_settings.proxy_password,
            });
        };
        $('#chat_completion_source').on('change.testSpy', spyHandler);

        try {
            $('#openai_proxy_preset').val('Claude Proxy').trigger('change');
            expect(credentialsDuringSourceChange[0]).toEqual({ url: 'https://claude.proxy/v1', password: 'cpw' });
            expect(openai.oai_settings.chat_completion_source).toBe(openai.chat_completion_sources.CLAUDE);
            expect(mocks.script.resultCheckStatus).toHaveBeenCalled();
        } finally {
            $('#chat_completion_source').off('change.testSpy');
        }

        openai.oai_settings.reverse_proxy = '';
        openai.oai_settings.proxy_password = '';
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.OPENAI;
        openai.loadProxyPresets({
            proxies: [
                { name: 'None', url: '', password: '', source: '' },
                { name: 'Claude Proxy', url: 'https://claude.proxy/v1', password: 'cpw', source: 'claude' },
            ],
            selected_proxy: { name: 'None', url: '', password: '', source: '' },
        });
        mocks.script.resultCheckStatus.mockClear();

        const proxyAtReconnect = [];
        mocks.script.resultCheckStatus.mockImplementation(() => {
            proxyAtReconnect.push(openai.oai_settings.reverse_proxy);
        });

        $('#chat_completion_source').val(openai.chat_completion_sources.CLAUDE).trigger('change');
        expect(proxyAtReconnect).toEqual(['https://claude.proxy/v1']);
        expect(openai.selected_proxy.name).toBe('Claude Proxy');
    });

    test('loads selected proxy preset credentials silently without overriding the saved backend or triggering a reconnect', () => {
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.OPENAI;

        openai.loadProxyPresets({
            proxies: [
                { name: 'None', url: '', password: '', source: '' },
                { name: 'Bound Claude', url: 'https://bound.example/v1', password: 'pw', source: 'claude' },
            ],
            selected_proxy: { name: 'Bound Claude', url: 'https://bound.example/v1', password: 'pw', source: 'claude' },
        });

        expect(openai.oai_settings.reverse_proxy).toBe('https://bound.example/v1');
        expect(openai.oai_settings.proxy_password).toBe('pw');
        expect(openai.oai_settings.chat_completion_source).toBe(openai.chat_completion_sources.OPENAI);
        expect(mocks.script.resultCheckStatus).not.toHaveBeenCalled();
    });

    test('preserves the selected settings preset when switching Chat Completion sources', () => {
        openai.loadOpenAISettings(
            {
                openai_settings: [JSON.stringify({ temp_openai: 1 }), JSON.stringify({ temp_openai: 0.7 })],
                openai_setting_names: ['Default', 'StoryPreset'],
            },
            { ...openai.oai_settings, preset_settings_openai: 'StoryPreset', chat_completion_source: 'openai' },
        );
        $('#settings_preset_openai').val('1');

        $('#chat_completion_source').val(openai.chat_completion_sources.CLAUDE).trigger('change');

        expect(openai.oai_settings.preset_settings_openai).toBe('StoryPreset');
        expect($('#settings_preset_openai').val()).toBe('1');
    });

    test('saves Custom endpoint profiles with URL, key, model, and secret id while allowing keyless profiles and rejecting empty names', async () => {
        $('#custom_endpoint_preset_name').val('');
        $('#save_custom_endpoint').trigger('click');
        await settle();
        expect(mocks.secrets.writeSecret).not.toHaveBeenCalled();
        expect(global.toastr.error).toHaveBeenCalled();

        $('#custom_endpoint_preset_name').val('Local Ollama');
        $('#custom_api_url_text').val('http://127.0.0.1:11434/v1');
        $('#api_key_custom').val('');
        $('#custom_model_id').val('llama3');
        mocks.secrets.writeSecret.mockResolvedValueOnce('empty-secret-id');

        $('#save_custom_endpoint').trigger('click');
        await settle();

        expect(mocks.secrets.writeSecret).toHaveBeenCalledWith(
            mocks.secrets.SECRET_KEYS.CUSTOM,
            '',
            undefined,
            { allowEmpty: true },
        );
        const saved = openai.custom_endpoint_presets.find(p => p.name === 'Local Ollama');
        expect(saved).toMatchObject({
            name: 'Local Ollama',
            url: 'http://127.0.0.1:11434/v1',
            model: 'llama3',
            secretId: 'empty-secret-id',
        });
        expect($('#api_key_custom').val()).toBe('');
        expect($('#api_key_custom').attr('placeholder')).toBe('(saved secret)');
    });

    test('does not throw when a new endpoint profile has no URL', async () => {
        $('#custom_endpoint_preset_name').val('Blank endpoint');
        $('#custom_api_url_text').val('');
        $('#api_key_custom').val('');
        mocks.secrets.writeSecret.mockResolvedValueOnce('empty-secret-id');

        $('#save_custom_endpoint').trigger('click');
        await settle();

        expect(global.toastr.error).not.toHaveBeenCalled();
        expect(openai.custom_endpoint_presets.find(p => p.name === 'Blank endpoint')).toMatchObject({ url: '', secretId: 'empty-secret-id' });
    });

    test('activates Custom endpoint secrets by rotation (skipping already-active secrets) and applies values before reconnecting', async () => {
        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [
                { name: 'Profile A', url: 'https://a.example/v1', model: 'model-a', key: '', secretId: 'sec-a' },
                { name: 'Profile B', url: 'https://b.example/v1', model: 'model-b', key: '', secretId: 'sec-b' },
            ],
            selected_custom_endpoint_preset: { name: 'Profile A', url: 'https://a.example/v1', model: 'model-a', key: '', secretId: 'sec-a' },
        });
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.CUSTOM;

        const events = [];
        mocks.secrets.rotateSecret.mockImplementation(async (key, id) => {
            events.push(`rotate:${id}`);
            return id;
        });
        mocks.script.resultCheckStatus.mockImplementation(() => {
            events.push(`reconnect:${openai.oai_settings.custom_url}:${openai.oai_settings.custom_model}`);
        });

        $('#custom_endpoint_preset').val('Profile B').trigger('change');
        await settle();

        expect(events[0]).toBe('rotate:sec-b');
        expect(events[1]).toBe('reconnect:https://b.example/v1:model-b');
        expect(mocks.secrets.writeSecret).not.toHaveBeenCalled();

        mocks.secrets.rotateSecret.mockClear();
        mocks.secrets.secret_state[mocks.secrets.SECRET_KEYS.CUSTOM] = [{ id: 'sec-a', active: true }];
        $('#custom_endpoint_preset').val('Profile A').trigger('change');
        await settle();

        expect(mocks.secrets.rotateSecret).not.toHaveBeenCalled();
    });

    test('sends selected Custom endpoint secret_id with both chat completion requests and status checks', async () => {
        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [
                { name: 'MyCustom', url: 'https://my.custom/v1', model: 'm-1', key: '', secretId: 'custom-sec-99' },
            ],
            selected_custom_endpoint_preset: { name: 'MyCustom', url: 'https://my.custom/v1', model: 'm-1', key: '', secretId: 'custom-sec-99' },
        });
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.CUSTOM;
        openai.oai_settings.custom_url = 'https://my.custom/v1';
        openai.oai_settings.custom_include_headers = 'X-Test: 1';
        openai.oai_settings.stream_openai = false;

        await openai.getStatusOpen();
        expect(globalThis.fetch).toHaveBeenCalledWith(
            '/api/backends/chat-completions/status',
            expect.objectContaining({ method: 'POST' }),
        );
        const statusBody = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
        expect(statusBody).toMatchObject({
            chat_completion_source: 'custom',
            custom_url: 'https://my.custom/v1',
            custom_include_headers: 'X-Test: 1',
            secret_id: 'custom-sec-99',
        });

        mocks.fetchResumable.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({ choices: [{ message: { content: 'hi' } }] }),
        });
        await openai.sendOpenAIRequest('normal', [{ role: 'user', content: 'hi' }], new AbortController().signal);
        const generateBody = JSON.parse(mocks.fetchResumable.mock.calls[0][1].body);
        expect(generateBody.secret_id).toBe('custom-sec-99');
    });

    test('keeps the key of the selected endpoint profile from an address that is typed over the one of the profile', async () => {
        const profile = { name: 'MyCustom', url: 'https://my.custom/v1', model: 'm-1', key: '', secretId: 'own' };
        await openai.loadCustomEndpointPresets({ custom_endpoint_presets: [profile], selected_custom_endpoint_preset: profile });
        Object.assign(openai.oai_settings, { chat_completion_source: openai.chat_completion_sources.CUSTOM, stream_openai: false });
        mocks.secrets.secret_state[mocks.secrets.SECRET_KEYS.CUSTOM] = [{ id: 'own', active: false }, { id: 'typed', active: true }];
        $('#custom_api_url_text').val('https://other.example/v1').trigger('input');

        await openai.getStatusOpen();
        expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).not.toHaveProperty('secret_id');
        mocks.fetchResumable.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'hi' } }] }) });
        await openai.sendOpenAIRequest('normal', [{ role: 'user', content: 'hi' }], new AbortController().signal);
        expect(JSON.parse(mocks.fetchResumable.mock.calls[0][1].body)).not.toHaveProperty('secret_id');
        expect(openai.captureCurrentCustomConnection()).toMatchObject({ settings: { custom_url: 'https://other.example/v1' }, credential: { id: 'typed' } });

        // Connect saves a typed key for the typed address, and the profile keeps its own.
        $('#api_key_custom').val('a key for the other server');
        $('#api_button_openai').trigger('click');
        await settle();
        expect(mocks.secrets.writeSecret).toHaveBeenCalledTimes(1);
        const saved = openai.custom_endpoint_presets.find(item => item.name === 'MyCustom');
        expect(saved.secretId).toBe('own');

        // When the change of the key failed, the key of the old server is still active, so Save stops.
        const { prepareConnection } = await import('../../../public/scripts/sillybunny-connection-state.js');
        prepareConnection.mockReturnValueOnce(Promise.resolve(false));
        $('#api_key_custom').val('');
        $('#custom_endpoint_preset_name').val('MyCustom');
        $('#save_custom_endpoint').trigger('click');
        await settle();
        expect(saved).toMatchObject({ url: 'https://my.custom/v1', secretId: 'own' });

        // Save gives the profile the new address with the key that is active for it.
        $('#save_custom_endpoint').trigger('click');
        await settle();
        expect(saved).toMatchObject({ url: 'https://other.example/v1', secretId: 'typed' });
    });

    test('preserves legacy Custom endpoint settings and skips load-time apply when None or no profile is saved, and shares array identity when loaded', async () => {
        openai.oai_settings.custom_url = 'https://legacy.example/v1';
        openai.oai_settings.custom_model = 'legacy-model';
        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [{ name: 'Saved', url: 'https://saved.example/v1', model: 'saved-model', secretId: 's1' }],
            selected_custom_endpoint_preset: null,
        });
        expect(openai.oai_settings.custom_url).toBe('https://legacy.example/v1');
        expect(openai.oai_settings.custom_model).toBe('legacy-model');
        expect($('#custom_endpoint_preset_name').val()).toBe('');

        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [{ name: 'Saved', url: 'https://saved.example/v1', model: 'saved-model', secretId: 's1' }],
            selected_custom_endpoint_preset: { name: 'None' },
        });
        expect(openai.oai_settings.custom_url).toBe('https://legacy.example/v1');
        expect(openai.oai_settings.custom_model).toBe('legacy-model');

        openai.oai_settings.custom_include_body = 'live_override: true';
        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [
                { name: 'Saved', url: 'https://saved.example/v1', model: 'saved-model', secretId: 's1', custom_include_body: 'profile_default: true' },
            ],
            selected_custom_endpoint_preset: { name: 'Saved' },
        });
        const arrayEntry = openai.custom_endpoint_presets.find(p => p.name === 'Saved');
        expect(openai.selected_custom_endpoint_preset).toBe(arrayEntry);
        expect(openai.oai_settings.custom_url).toBe('https://saved.example/v1');
        expect(openai.oai_settings.custom_include_body).toBe('live_override: true');
        expect(mocks.secrets.writeSecret).not.toHaveBeenCalled();
        expect(mocks.secrets.rotateSecret).not.toHaveBeenCalled();
        expect(mocks.script.resultCheckStatus).not.toHaveBeenCalled();
    });

    test('exposes /custom-endpoint-profile with exact-name lookup and stores additional parameters verbatim via slash commands', async () => {
        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [
                { name: 'Alpha', url: 'https://alpha.example/v1', model: 'alpha-m', key: '', secretId: 'sec-alpha', custom_include_body: 'a: 1' },
                { name: 'Alpha-2', url: 'https://alpha2.example/v1', model: 'alpha2-m', key: '', secretId: 'sec-alpha2' },
            ],
            selected_custom_endpoint_preset: null,
        });
        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.CUSTOM;

        const profileCommand = mocks.registeredCommands.get('custom-endpoint-profile');
        expect(profileCommand).toBeDefined();
        await profileCommand.callback({}, 'Alph');
        expect(openai.oai_settings.custom_url).not.toBe('https://alpha.example/v1');

        await profileCommand.callback({}, 'Alpha');
        expect(openai.oai_settings.custom_url).toBe('https://alpha.example/v1');
        expect(openai.oai_settings.custom_model).toBe('alpha-m');
        expect(openai.oai_settings.custom_include_body).toBe('a: 1');
        expect($('#custom_endpoint_preset').val()).toBe('Alpha');

        for (const [cmdName, settingKey] of [
            ['custom-include-body', 'custom_include_body'],
            ['custom-exclude-body', 'custom_exclude_body'],
            ['custom-include-headers', 'custom_include_headers'],
        ]) {
            const cmd = mocks.registeredCommands.get(cmdName);
            expect(cmd).toBeDefined();
            const rawValue = '  indented: true  \n';
            cmd.callback({}, rawValue);
            expect(openai.oai_settings[settingKey]).toBe(rawValue);
        }
    });
});
