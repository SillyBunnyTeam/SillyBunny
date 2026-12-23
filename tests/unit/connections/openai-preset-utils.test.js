import { describe, expect, test } from '@jest/globals';
import {
    buildChatCompletionPreset,
    buildChatCompletionPresetForSave,
    buildChatCompletionSamplingProfileKey,
    buildChatCompletionSamplingSettingsSnapshot,
    buildCustomEndpointPresetForSave,
    buildReverseProxyPresetForSave,
    ensureModelFavoritesStore,
    fillMissingCustomEndpointParameters,
    findCustomEndpointPresetByName,
    getChatCompletionSamplingProfileLookupKeys,
    getChatCompletionSamplingSettingsKeys,
    getCustomEndpointFavoritesKey,
    getServerWithoutPort,
    isSameServer,
    getCustomEndpointProfileRequestOverrides,
    getModelFavoritesForSource,
    normalizeCustomEndpointPreset,
    normalizeReverseProxyPreset,
    pickCustomEndpointParameters,
    removeCustomEndpointPreset,
    resolveCustomEndpointSelectionBySecretId,
    resolveNamedCustomEndpointProfile,
    resolveSavedCustomEndpointSelection,
    setModelFavoritesForSource,
    shouldIncludeConnectionFieldsInPreset,
    shouldIncludeSamplingFieldsInPreset,
    upsertCustomEndpointPreset,
} from '../../../public/scripts/openai-preset-utils.js';

const settingsMap = {
    chat_completion_source: ['#chat_completion_source', 'chat_completion_source', false, true],
    temperature: ['#temp_openai', 'temp_openai', false, false],
    openai_model: ['#model_openai_select', 'openai_model', false, true],
    assistant_prefill: ['#claude_assistant_prefill', 'assistant_prefill', false, false],
    custom_url: ['#custom_api_url_text', 'custom_url', false, true],
    prompts: ['', 'prompts', false, false],
};

const settingsMapWithSampling = {
    chat_completion_source: ['#chat_completion_source', 'chat_completion_source', false, true, false],
    temperature: ['#temp_openai', 'temp_openai', false, false, true],
    frequency_penalty: ['#freq_pen_openai', 'freq_pen_openai', false, false, true],
    openai_model: ['#model_openai_select', 'openai_model', false, true, false],
    assistant_prefill: ['#claude_assistant_prefill', 'assistant_prefill', false, false, false],
    custom_url: ['#custom_api_url_text', 'custom_url', false, true, false],
    prompts: ['', 'prompts', false, false, false],
};

const settings = {
    chat_completion_source: 'custom',
    temp_openai: 0.72,
    freq_pen_openai: 0.1,
    openai_model: 'mimo-model',
    assistant_prefill: '',
    custom_url: 'http://127.0.0.1:8080/v1',
    prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
};

describe('Chat Completion preset utilities', () => {
    test('preserves legacy preset behavior by including connection fields by default', () => {
        expect(buildChatCompletionPreset(settings, settingsMap)).toEqual({
            chat_completion_source: 'custom',
            temperature: 0.72,
            openai_model: 'mimo-model',
            assistant_prefill: '',
            custom_url: 'http://127.0.0.1:8080/v1',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('can build a generation preset without provider/model connection fields', () => {
        expect(buildChatCompletionPreset(settings, settingsMap, { includeConnection: false })).toEqual({
            temperature: 0.72,
            assistant_prefill: '',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('keeps explicit empty generation values when excluding connection fields', () => {
        const preset = buildChatCompletionPreset(settings, settingsMap, { includeConnection: false });

        expect(Object.hasOwn(preset, 'assistant_prefill')).toBe(true);
        expect(preset.assistant_prefill).toBe('');
    });

    test('excludes connection fields for normal preset saves', () => {
        const includeConnection = shouldIncludeConnectionFieldsInPreset({
            ...settings,
            bind_preset_to_connection: false,
        });

        expect(buildChatCompletionPreset(settings, settingsMap, { includeConnection })).toEqual({
            temperature: 0.72,
            assistant_prefill: '',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('includes connection fields for explicitly linked preset saves', () => {
        const includeConnection = shouldIncludeConnectionFieldsInPreset({
            ...settings,
            bind_preset_to_connection: true,
        });

        expect(buildChatCompletionPreset(settings, settingsMap, { includeConnection })).toEqual({
            chat_completion_source: 'custom',
            temperature: 0.72,
            openai_model: 'mimo-model',
            assistant_prefill: '',
            custom_url: 'http://127.0.0.1:8080/v1',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('builds preset manager save snapshots from the current link mode', () => {
        expect(buildChatCompletionPresetForSave({
            ...settings,
            bind_preset_to_connection: false,
        }, settingsMap)).toEqual({
            temperature: 0.72,
            assistant_prefill: '',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });

        expect(buildChatCompletionPresetForSave({
            ...settings,
            bind_preset_to_connection: true,
        }, settingsMap)).toEqual({
            chat_completion_source: 'custom',
            temperature: 0.72,
            openai_model: 'mimo-model',
            assistant_prefill: '',
            custom_url: 'http://127.0.0.1:8080/v1',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('normalizes legacy reverse proxy presets without source bindings', () => {
        expect(normalizeReverseProxyPreset({
            name: 'Legacy proxy',
            url: 'https://proxy.example/v1',
            password: 'secret',
        }, { supportedSources: ['makersuite'] })).toEqual({
            name: 'Legacy proxy',
            url: 'https://proxy.example/v1',
            password: 'secret',
            source: '',
        });
    });

    test('saves supported reverse proxy source bindings', () => {
        expect(buildReverseProxyPresetForSave({
            name: 'Gemini proxy',
            url: 'https://proxy.example/google',
            password: 'secret',
            source: 'makersuite',
        }, { supportedSources: ['openai', 'makersuite'] })).toEqual({
            name: 'Gemini proxy',
            url: 'https://proxy.example/google',
            password: 'secret',
            source: 'makersuite',
        });
    });

    test('ignores unsupported reverse proxy source bindings', () => {
        expect(buildReverseProxyPresetForSave({
            name: 'Unsupported proxy',
            url: 'https://proxy.example/v1',
            password: '',
            source: 'custom',
        }, { supportedSources: ['openai', 'makersuite'] })).toEqual({
            name: 'Unsupported proxy',
            url: 'https://proxy.example/v1',
            password: '',
            source: '',
        });
    });

    test('does not source-bind the None reverse proxy preset', () => {
        expect(buildReverseProxyPresetForSave({
            name: 'None',
            url: '',
            password: '',
            source: 'makersuite',
        }, { supportedSources: ['makersuite'] })).toEqual({
            name: 'None',
            url: '',
            password: '',
            source: '',
        });
    });

    test('normalizes legacy Custom endpoint profiles without keys or models', () => {
        expect(normalizeCustomEndpointPreset({
            name: 'Local proxy',
            url: 'http://127.0.0.1:1234/v1',
        })).toEqual({
            name: 'Local proxy',
            url: 'http://127.0.0.1:1234/v1',
            key: '',
            model: '',
            secretId: '',
        });
    });

    test('normalizes Custom endpoint profile secret ids', () => {
        expect(normalizeCustomEndpointPreset({
            name: 'Bound proxy',
            url: 'https://proxy.example/v1',
            secretId: 'secret-1',
        })).toEqual({
            name: 'Bound proxy',
            url: 'https://proxy.example/v1',
            key: '',
            model: '',
            secretId: 'secret-1',
        });

        expect(normalizeCustomEndpointPreset({
            name: 'Imported proxy',
            'secret-id': 'secret-2',
        }).secretId).toBe('secret-2');

        expect(normalizeCustomEndpointPreset({
            name: 'Request-shaped proxy',
            secret_id: 'secret-3',
        }).secretId).toBe('secret-3');
    });

    test('saves Custom endpoint profiles with URL, key, and model', () => {
        expect(buildCustomEndpointPresetForSave({
            name: 'Story proxy',
            url: 'https://proxy.example/v1',
            key: 'sk-story',
            model: 'gpt-4o',
        })).toEqual({
            name: 'Story proxy',
            url: 'https://proxy.example/v1',
            key: 'sk-story',
            model: 'gpt-4o',
            secretId: '',
        });
    });

    test('strips Custom endpoint plaintext keys when a secret id is bound', () => {
        expect(buildCustomEndpointPresetForSave({
            name: 'Story proxy',
            url: 'https://proxy.example/v1',
            key: 'sk-story',
            model: 'gpt-4o',
            secretId: 'secret-story',
        })).toEqual({
            name: 'Story proxy',
            url: 'https://proxy.example/v1',
            // Plaintext key is not persisted when the profile is bound to a saved secret
            key: '',
            model: 'gpt-4o',
            secretId: 'secret-story',
        });
    });

    test('keeps the plaintext key only while no secret id is bound', () => {
        expect(buildCustomEndpointPresetForSave({
            name: 'Unbound proxy',
            url: 'https://proxy.example/v1',
            key: 'sk-unbound',
            model: 'gpt-4o',
        }).key).toBe('sk-unbound');
    });

    test('clears Custom endpoint profile fields for None', () => {
        expect(buildCustomEndpointPresetForSave({
            name: 'None',
            url: 'https://proxy.example/v1',
            key: 'sk-story',
            model: 'gpt-4o',
            custom_include_body: 'top_k: 20',
        })).toEqual({
            name: 'None',
            url: '',
            key: '',
            model: '',
            secretId: '',
            custom_include_body: '',
            custom_exclude_body: '',
            custom_include_headers: '',
        });
    });

    test('saves Custom endpoint profiles with their Additional Parameters verbatim, empty values included', () => {
        expect(buildCustomEndpointPresetForSave({
            name: 'Story proxy',
            url: 'https://proxy.example/v1',
            model: 'gpt-4o',
            secretId: 'secret-story',
            custom_include_body: '  top_k: 20\n  min_p: 0.05\n',
            custom_exclude_body: '',
            custom_include_headers: 'X-Title: Story',
        })).toEqual({
            name: 'Story proxy',
            url: 'https://proxy.example/v1',
            key: '',
            model: 'gpt-4o',
            secretId: 'secret-story',
            custom_include_body: '  top_k: 20\n  min_p: 0.05\n',
            custom_exclude_body: '',
            custom_include_headers: 'X-Title: Story',
        });
    });

    test('gives a Custom endpoint profile only the Additional Parameters it holds', () => {
        expect(normalizeCustomEndpointPreset({ name: 'Partial', custom_include_body: 'top_k: 20', custom_exclude_body: null })).toEqual({
            name: 'Partial',
            url: '',
            key: '',
            model: '',
            secretId: '',
            custom_include_body: 'top_k: 20',
        });
    });

    test('fills the Additional Parameters that one profile lacks with the live ones, and leaves None and stored values alone', () => {
        const settings = { custom_include_body: '  top_k: 20\n', custom_exclude_body: '- seed', custom_include_headers: 'X-Title: Story' };
        const none = normalizeCustomEndpointPreset({ name: 'None' });
        const legacy = normalizeCustomEndpointPreset({ name: 'Legacy', url: 'https://legacy.example/v1' });
        const partial = normalizeCustomEndpointPreset({ name: 'Partial', custom_include_body: 'min_p: 0.1' });
        const stored = normalizeCustomEndpointPreset({ name: 'Stored', custom_include_body: '', custom_exclude_body: '', custom_include_headers: '' });

        expect(fillMissingCustomEndpointParameters(legacy, settings)).toBe(true);
        expect(fillMissingCustomEndpointParameters(partial, settings)).toBe(true);
        expect(fillMissingCustomEndpointParameters(stored, settings)).toBe(false);
        expect(fillMissingCustomEndpointParameters(none, settings)).toBe(false);

        expect(legacy).toMatchObject(settings);
        expect(partial).toMatchObject({ custom_include_body: 'min_p: 0.1', custom_exclude_body: '- seed', custom_include_headers: 'X-Title: Story' });
        expect(stored).toMatchObject({ custom_include_body: '', custom_exclude_body: '', custom_include_headers: '' });
        expect(none).toMatchObject({ custom_include_body: '', custom_exclude_body: '', custom_include_headers: '' });
        expect(fillMissingCustomEndpointParameters(legacy, { ...settings, custom_include_body: 'changed: 1' })).toBe(false);
        expect(legacy.custom_include_body).toBe('  top_k: 20\n');
    });

    test('fills nothing when there is no profile or the live settings hold none of the parameters', () => {
        const legacy = normalizeCustomEndpointPreset({ name: 'Legacy' });

        expect(fillMissingCustomEndpointParameters(null, { custom_include_body: 'top_k: 20' })).toBe(false);
        expect(fillMissingCustomEndpointParameters(undefined, { custom_include_body: 'top_k: 20' })).toBe(false);
        expect(fillMissingCustomEndpointParameters(legacy, {})).toBe(false);
        expect(legacy).toEqual({ name: 'Legacy', url: '', key: '', model: '', secretId: '' });
    });

    describe('request overrides from the Custom endpoint profile of a connection profile', () => {
        const endpointProfiles = [
            normalizeCustomEndpointPreset({ name: 'None' }),
            normalizeCustomEndpointPreset({ name: 'Local', custom_include_body: '  top_k: 20\n', custom_exclude_body: '', custom_include_headers: 'X-Title: Story' }),
            normalizeCustomEndpointPreset({ name: 'Legacy', url: 'http://127.0.0.1:5001/v1' }),
        ];
        const connectionProfile = { api: 'custom', 'custom-endpoint-profile': 'Local' };
        const overridesFor = (profile, { overridePayload = {}, isCustomSource = true, profiles = endpointProfiles } = {}) =>
            getCustomEndpointProfileRequestOverrides({ profile, endpointProfiles: profiles, overridePayload, isCustomSource });

        test('gives a connection profile that records none the values its endpoint profile stores, empty ones included', () => {
            expect(overridesFor(connectionProfile)).toEqual({
                custom_include_body: '  top_k: 20\n',
                custom_exclude_body: '',
                custom_include_headers: 'X-Title: Story',
            });
        });

        test('leaves a value that the connection profile records and a value that the caller passes to them', () => {
            const profile = { ...connectionProfile, 'custom-include-body': 'min_p: 0.1' };

            expect(overridesFor(profile, { overridePayload: { custom_include_headers: 'X-Caller: 1' } })).toEqual({ custom_exclude_body: '' });
            expect(overridesFor({ ...connectionProfile, 'custom-include-body': '' })).not.toHaveProperty('custom_include_body');
        });

        test('gives empty values for None, as applying the profile clears them', () => {
            expect(overridesFor({ ...connectionProfile, 'custom-endpoint-profile': 'None' })).toEqual({
                custom_include_body: '',
                custom_exclude_body: '',
                custom_include_headers: '',
            });
        });

        test.each([
            ['a name that no endpoint profile has', { ...connectionProfile, 'custom-endpoint-profile': 'Deleted' }],
            ['an endpoint profile that stores none', { ...connectionProfile, 'custom-endpoint-profile': 'Legacy' }],
            ['no name', { api: 'custom' }],
            ['no connection profile', undefined],
        ])('gives nothing for %s', (_, profile) => {
            expect(overridesFor(profile)).toEqual({});
        });

        test('gives nothing when the connection profile is not of the Custom source, or there are no endpoint profiles', () => {
            expect(overridesFor(connectionProfile, { isCustomSource: false })).toEqual({});
            expect(overridesFor(connectionProfile, { profiles: null })).toEqual({});
            expect(overridesFor(connectionProfile, { profiles: [] })).toEqual({});
        });

        test('changes neither the connection profile, the endpoint profiles nor the caller payload', () => {
            const profile = { ...connectionProfile };
            const overridePayload = { custom_include_headers: 'X-Caller: 1' };
            const before = structuredClone({ profile, endpointProfiles, overridePayload });

            overridesFor(profile, { overridePayload });

            expect({ profile, endpointProfiles, overridePayload }).toEqual(before);
        });
    });

    test('picks only the Additional Parameters from live settings or a profile', () => {
        expect(pickCustomEndpointParameters({
            custom_url: 'https://proxy.example/v1',
            custom_include_body: 'top_k: 20',
            custom_exclude_body: '- frequency_penalty',
            custom_include_headers: '',
        })).toEqual({
            custom_include_body: 'top_k: 20',
            custom_exclude_body: '- frequency_penalty',
            custom_include_headers: '',
        });
        expect(pickCustomEndpointParameters(null)).toEqual({});
        expect(pickCustomEndpointParameters({ name: 'Legacy', url: 'https://legacy.example/v1' })).toEqual({});
    });

    test('can build a preset without sampling fields', () => {
        expect(buildChatCompletionPreset(settings, settingsMapWithSampling, { includeSampling: false })).toEqual({
            chat_completion_source: 'custom',
            openai_model: 'mimo-model',
            assistant_prefill: '',
            custom_url: 'http://127.0.0.1:8080/v1',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('can build a preset without both connection and sampling fields', () => {
        expect(buildChatCompletionPreset(settings, settingsMapWithSampling, { includeConnection: false, includeSampling: false })).toEqual({
            assistant_prefill: '',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });

    test('lists sampling settings keys using live setting names', () => {
        expect(getChatCompletionSamplingSettingsKeys(settingsMapWithSampling)).toEqual([
            'temp_openai',
            'freq_pen_openai',
        ]);
    });

    test('builds model sampling snapshots from sampling flags', () => {
        expect(buildChatCompletionSamplingSettingsSnapshot(settings, settingsMapWithSampling)).toEqual({
            temp_openai: 0.72,
            freq_pen_openai: 0.1,
        });
    });

    test('returns empty sampling keys for maps without sampling flags', () => {
        expect(getChatCompletionSamplingSettingsKeys(settingsMap)).toEqual([]);
        expect(buildChatCompletionSamplingSettingsSnapshot(settings, settingsMap)).toEqual({});
    });

    test('includes sampling fields by default when bind_preset_to_sampling is not set', () => {
        expect(shouldIncludeSamplingFieldsInPreset({})).toBe(true);
        expect(shouldIncludeSamplingFieldsInPreset({ bind_preset_to_sampling: undefined })).toBe(true);
        expect(shouldIncludeSamplingFieldsInPreset({ bind_preset_to_sampling: true })).toBe(true);
    });

    test('excludes sampling fields when bind_preset_to_sampling is false', () => {
        expect(shouldIncludeSamplingFieldsInPreset({ bind_preset_to_sampling: false })).toBe(false);
    });

    test('builds preset manager save snapshots respecting sampling binding', () => {
        expect(buildChatCompletionPresetForSave({
            ...settings,
            bind_preset_to_connection: false,
            bind_preset_to_sampling: false,
        }, settingsMapWithSampling)).toEqual({
            assistant_prefill: '',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });

        expect(buildChatCompletionPresetForSave({
            ...settings,
            bind_preset_to_connection: false,
            bind_preset_to_sampling: true,
        }, settingsMapWithSampling)).toEqual({
            temperature: 0.72,
            frequency_penalty: 0.1,
            assistant_prefill: '',
            prompts: [{ identifier: 'main', content: 'Prompt after edit' }],
        });
    });
});

describe('Chat Completion sampling profile keys', () => {
    test('builds canonical keys for native OpenAI models', () => {
        expect(buildChatCompletionSamplingProfileKey('openai', 'gpt-4o')).toBe('openai:gpt-4o');
        expect(buildChatCompletionSamplingProfileKey('openai', 'gpt-4-turbo')).toBe('openai:gpt-4-turbo');
        expect(buildChatCompletionSamplingProfileKey('openai', 'o1-preview')).toBe('openai:o1-preview');
        expect(buildChatCompletionSamplingProfileKey('openai_responses', 'gpt-4o')).toBe('openai:gpt-4o');
        expect(buildChatCompletionSamplingProfileKey('azure_openai', 'gpt-4')).toBe('openai:gpt-4');
    });

    test('shares canonical keys for OpenAI Custom models', () => {
        expect(buildChatCompletionSamplingProfileKey('custom', 'openai/gpt-4o')).toBe('openai:gpt-4o');
        expect(buildChatCompletionSamplingProfileKey('custom', 'models/openai/gpt-4-turbo')).toBe('openai:gpt-4-turbo');
        expect(buildChatCompletionSamplingProfileKey('custom', 'chatgpt-4o-latest')).toBe('openai:gpt-4o');
        expect(buildChatCompletionSamplingProfileKey('custom', 'o1-preview-2024-08-01')).toBe('openai:o1-preview');
    });

    test('normalizes model separators and case in canonical keys', () => {
        expect(buildChatCompletionSamplingProfileKey('openai', 'GPT-4O')).toBe('openai:gpt-4o');
        expect(buildChatCompletionSamplingProfileKey('custom', 'openai\\gpt-4')).toBe('openai:gpt-4');
        expect(buildChatCompletionSamplingProfileKey('custom', 'openai:gpt-4-turbo')).toBe('openai:gpt-4-turbo');
    });

    test('isolates unknown custom models with normalized keys', () => {
        expect(buildChatCompletionSamplingProfileKey('custom', 'my-local-model')).toBe('custom:my-local-model');
        expect(buildChatCompletionSamplingProfileKey('custom', 'llama-3.1')).toBe('custom:llama-3.1');
        expect(buildChatCompletionSamplingProfileKey('custom', 'MyLocalModel')).toBe('custom:mylocalmodel');
    });

    test('includes legacy exact key in lookup keys', () => {
        const keys = getChatCompletionSamplingProfileLookupKeys('openai', 'gpt-4o');
        expect(keys).toContain('openai:gpt-4o');
        expect(keys[0]).toBe('openai:gpt-4o');
    });

    test('includes legacy key for OpenAI Custom models', () => {
        const keys = getChatCompletionSamplingProfileLookupKeys('custom', 'openai/gpt-4o');
        expect(keys[0]).toBe('openai:gpt-4o');
        expect(keys).toContain('custom:openai/gpt-4o');
    });

    test('deduplicates canonical and legacy keys when identical', () => {
        const keys = getChatCompletionSamplingProfileLookupKeys('custom', 'my-model');
        expect(keys).toEqual(['custom:my-model']);
    });

    test('returns null for missing source or model', () => {
        expect(buildChatCompletionSamplingProfileKey('', 'gpt-4o')).toBeNull();
        expect(buildChatCompletionSamplingProfileKey('openai', '')).toBeNull();
        expect(buildChatCompletionSamplingProfileKey(null, 'gpt-4o')).toBeNull();
        expect(buildChatCompletionSamplingProfileKey('openai', null)).toBeNull();
    });

    test('returns empty array for missing source or model', () => {
        expect(getChatCompletionSamplingProfileLookupKeys('', 'gpt-4o')).toEqual([]);
        expect(getChatCompletionSamplingProfileLookupKeys('openai', '')).toEqual([]);
    });
});

describe('Custom endpoint favorites keys', () => {
    test('passes through non-Custom sources', () => {
        expect(getCustomEndpointFavoritesKey('claude', 'https://proxy.example/v1')).toBe('claude');
        expect(getCustomEndpointFavoritesKey('openai', '')).toBe('openai');
    });

    test('scopes Custom favorites by endpoint URL', () => {
        expect(getCustomEndpointFavoritesKey('custom', 'https://proxy.example/v1')).toBe('custom::https://proxy.example/v1');
    });

    test('normalizes Custom endpoint URL whitespace and trailing slashes', () => {
        expect(getCustomEndpointFavoritesKey('custom', '  https://proxy.example/v1///  ')).toBe('custom::https://proxy.example/v1');
    });

    test('keeps legacy Custom key for empty endpoint URLs', () => {
        expect(getCustomEndpointFavoritesKey('custom', '')).toBe('custom');
        expect(getCustomEndpointFavoritesKey('custom', '  ///  ')).toBe('custom');
    });
});

describe('Server addresses', () => {
    test.each([
        ['http://localhost:8000', 'http://127.0.0.1:8000/', true],
        [' https://Host.example/v1/ ', 'https://host.example', true],
        ['http://127.0.0.1:8000', 'http://127.0.0.1:8001', false],
        ['https://host.example/a/v1', 'https://host.example/b/v1', false],
        ['not a url', 'not a url ', true],
    ])('%s and %s are one address: %s', (a, b, expected) => {
        expect(isSameServer(a, b)).toBe(expected);
    });

    test.each([
        ['http://localhost:8000/v1', '127.0.0.1/'],
        ['https://Host.example', 'host.example/'],
        ['https://gateway.example:8443/openai/v1/', 'gateway.example/openai'],
        ['https://gateway.example/v1?tenant=a', 'gateway.example/?tenant=a'],
        ['host.example:8000', ''],
        ['ftp://host.example', ''],
        ['', ''],
    ])('%s without its port is "%s"', (url, expected) => {
        expect(getServerWithoutPort(url)).toBe(expected);
    });
});

describe('Custom endpoint profile state changes', () => {
    const profile = (name, extra = {}) => normalizeCustomEndpointPreset({ name, url: `https://${name}.example/v1`, model: `${name}-model`, ...extra });
    const withNone = (...profiles) => [normalizeCustomEndpointPreset({ name: 'None' }), ...profiles];

    describe('the saved selection', () => {
        test('is no profile when nothing was saved', () => {
            const presets = withNone(profile('Alpha'));

            expect(resolveSavedCustomEndpointSelection(presets, undefined)).toBeNull();
            expect(resolveSavedCustomEndpointSelection(presets, null)).toBeNull();
            expect(presets).toHaveLength(2);
        });

        test('is the entry of the array with the saved name, not the saved copy', () => {
            const presets = withNone(profile('Alpha'), profile('Beta'));
            const saved = { ...profile('Beta'), url: 'https://stale.example/v1' };

            const selected = resolveSavedCustomEndpointSelection(presets, saved);

            expect(selected).toBe(presets[2]);
            expect(selected.url).toBe('https://Beta.example/v1');
            expect(presets).toHaveLength(3);
        });

        test('is a normalised stand-in that joins the array when no entry has the saved name', () => {
            const presets = withNone(profile('Alpha'));
            const saved = { name: 'Gamma', url: 'https://gamma.example/v1', key: 'k', model: 'm', custom_include_body: 'a: 1' };

            const selected = resolveSavedCustomEndpointSelection(presets, saved);

            expect(selected).toEqual(normalizeCustomEndpointPreset(saved));
            expect(selected).not.toBe(saved);
            expect(presets).toHaveLength(3);
            expect(presets[2]).toBe(selected);
        });
    });

    describe('saving a profile', () => {
        test('updates the entry with the same name in place and keeps its identity', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }));
            const existing = presets[1];
            const incoming = normalizeCustomEndpointPreset({ name: 'Alpha', url: 'https://new.example/v1', key: 'typed', model: 'new-model' });

            const result = upsertCustomEndpointPreset(presets, incoming, {});

            expect(result.preset).toBe(existing);
            expect(result.created).toBe(false);
            expect(presets).toHaveLength(2);
            expect(existing).toMatchObject({ url: 'https://new.example/v1', key: 'typed', model: 'new-model' });
        });

        test('keeps the secret id of the entry when the incoming profile has none, and takes a new one', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }));

            upsertCustomEndpointPreset(presets, profile('Alpha'), {});
            expect(presets[1].secretId).toBe('sec-a');

            upsertCustomEndpointPreset(presets, profile('Alpha', { secretId: 'sec-b' }), {});
            expect(presets[1].secretId).toBe('sec-b');
        });

        test('writes the Additional Parameters it is given and leaves the stored ones when it gets none', () => {
            const presets = withNone(profile('Alpha', { custom_include_body: 'stored: 1' }));

            upsertCustomEndpointPreset(presets, profile('Alpha'), {});
            expect(presets[1].custom_include_body).toBe('stored: 1');

            upsertCustomEndpointPreset(presets, profile('Alpha'), { custom_include_body: 'applied: 2' });
            expect(presets[1].custom_include_body).toBe('applied: 2');
        });

        test('adds a profile with a new name as the incoming object itself and applies given parameters', () => {
            const presets = withNone(profile('Alpha'));
            const incoming = profile('Beta');

            const result = upsertCustomEndpointPreset(presets, incoming, { custom_include_body: 'new: 1' });

            expect(result.preset).toBe(incoming);
            expect(result.created).toBe(true);
            expect(presets[2]).toBe(incoming);
            expect(incoming.custom_include_body).toBe('new: 1');
        });
    });

    describe('the selection by secret id', () => {
        test('changes nothing for an empty id', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }));

            expect(resolveCustomEndpointSelectionBySecretId(presets, presets[1], '')).toBeNull();
            expect(resolveCustomEndpointSelectionBySecretId(presets, presets[1], '   ')).toBeNull();
            expect(resolveCustomEndpointSelectionBySecretId(presets, presets[1], undefined)).toBeNull();
        });

        test('selects the first entry that holds the id, by identity, and names its key', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }), profile('Beta', { secretId: 'sec-a' }));

            const result = resolveCustomEndpointSelectionBySecretId(presets, null, ' sec-a ');

            expect(result.preset).toBe(presets[1]);
            expect(result.key).toBe(presets[1].key);
        });

        test('asks for the Additional Parameters only when the selection changes', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }), profile('Beta', { secretId: 'sec-b' }));

            expect(resolveCustomEndpointSelectionBySecretId(presets, presets[2], 'sec-a').applyParameters).toBe(true);
            expect(resolveCustomEndpointSelectionBySecretId(presets, presets[1], 'sec-a').applyParameters).toBe(false);
        });

        test('never selects None by id', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }));
            presets[0].secretId = 'sec-none';

            expect(resolveCustomEndpointSelectionBySecretId(presets, null, 'sec-none')).toBeNull();
        });

        test('falls back to the None entry, with an empty key, when the selected profile holds another id', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }));

            const result = resolveCustomEndpointSelectionBySecretId(presets, presets[1], 'sec-unknown');

            expect(result.preset).toBe(presets[0]);
            expect(result.key).toBe('');
            expect(result.applyParameters).toBe(true);
        });

        test('builds a None profile when the array has none', () => {
            const presets = [profile('Alpha', { secretId: 'sec-a' })];

            const result = resolveCustomEndpointSelectionBySecretId(presets, presets[0], 'sec-unknown');

            expect(result.preset).toEqual(normalizeCustomEndpointPreset({ name: 'None' }));
            expect(presets).toHaveLength(1);
        });

        test('changes nothing when no entry holds the id and the selected profile has no other id', () => {
            const presets = withNone(profile('Alpha', { secretId: 'sec-a' }), profile('Keyless'));

            expect(resolveCustomEndpointSelectionBySecretId(presets, presets[2], 'sec-unknown')).toBeNull();
            expect(resolveCustomEndpointSelectionBySecretId(presets, null, 'sec-unknown')).toBeNull();
        });
    });

    describe('removing a profile', () => {
        test('finds nothing to remove for an unknown name and leaves the array alone', () => {
            const presets = withNone(profile('Alpha'));

            expect(removeCustomEndpointPreset(presets, 'Missing')).toBeNull();
            expect(presets).toHaveLength(2);
        });

        test('selects the entry before the removed one, by identity', () => {
            const presets = withNone(profile('Alpha'), profile('Beta'), profile('Gamma'));
            const [none, alpha, , gamma] = presets;

            const result = removeCustomEndpointPreset(presets, 'Beta');

            expect(result.next).toBe(alpha);
            expect(presets).toEqual([none, alpha, gamma]);
        });

        test('selects the entry that takes the first place when the first one goes', () => {
            const presets = [profile('Alpha'), profile('Beta')];

            const result = removeCustomEndpointPreset(presets, 'Alpha');

            expect(result.next).toBe(presets[0]);
            expect(result.next.name).toBe('Beta');
        });

        test('selects a None profile when the last entry goes', () => {
            const presets = [profile('Alpha')];

            const result = removeCustomEndpointPreset(presets, 'Alpha');

            expect(presets).toEqual([]);
            expect(result.next).toEqual(normalizeCustomEndpointPreset({ name: 'None' }));
        });
    });

    describe('the lookup by name', () => {
        test('matches the exact name only', () => {
            const presets = withNone(profile('Production'));

            expect(findCustomEndpointPresetByName(presets, 'Production')).toBe(presets[1]);
            expect(findCustomEndpointPresetByName(presets, 'Prod')).toBeUndefined();
            expect(findCustomEndpointPresetByName(presets, 'production')).toBeUndefined();
        });

        test('reads "none" in any case as the None profile', () => {
            const presets = withNone(profile('Production'));

            expect(findCustomEndpointPresetByName(presets, 'none')).toBe(presets[0]);
            expect(findCustomEndpointPresetByName(presets, 'NONE')).toBe(presets[0]);
        });

        test('finds no None profile when the array lacks one', () => {
            expect(findCustomEndpointPresetByName([profile('Production')], 'none')).toBeUndefined();
        });
    });

    describe('a connection profile that names an endpoint profile and records no URL', () => {
        const beta = () => profile('Beta', { secretId: 'sec-b', custom_include_body: 'top_k: 20', custom_exclude_body: 'stop', custom_include_headers: 'X-Team: beta' });
        const legacy = (extra = {}) => ({ id: 'p', mode: 'cc', api: 'custom', 'secret-id': 'sec-stale', 'custom-endpoint-profile': 'Beta', ...extra });

        test('takes the URL, the key, the model and the Additional Parameters of the endpoint profile', () => {
            const { profile: resolved, unbound } = resolveNamedCustomEndpointProfile(legacy(), withNone(beta()));

            expect(unbound).toBe(false);
            expect(resolved).toMatchObject({
                'api-url': 'https://Beta.example/v1',
                'secret-id': 'sec-b',
                model: 'Beta-model',
                'custom-include-body': 'top_k: 20',
                'custom-exclude-body': 'stop',
                'custom-include-headers': 'X-Team: beta',
            });
        });

        test('takes them over the values it excludes, as applying the endpoint profile set them', () => {
            const excluded = legacy({ 'api-url': 'https://live.example/v1', model: 'own-model', exclude: ['api-url', 'secret-id', 'model', 'custom-include-headers'] });

            const { profile: resolved } = resolveNamedCustomEndpointProfile(excluded, withNone(beta()));

            expect(resolved).toMatchObject({ 'api-url': 'https://Beta.example/v1', 'secret-id': 'sec-b', model: 'Beta-model', 'custom-include-headers': 'X-Team: beta' });
            expect(resolved.exclude).toEqual([]);
            expect(excluded.exclude).toEqual(['api-url', 'secret-id', 'model', 'custom-include-headers']);
        });

        test('keeps the model and the Additional Parameters that it records itself', () => {
            const own = legacy({ model: 'own-model', 'custom-include-body': 'own: 1' });

            const { profile: resolved } = resolveNamedCustomEndpointProfile(own, withNone(beta()));

            expect(resolved).toMatchObject({ 'api-url': 'https://Beta.example/v1', model: 'own-model', 'custom-include-body': 'own: 1', 'custom-exclude-body': 'stop' });
        });

        test('leaves the key unbound when the endpoint profile is gone or stores no key', () => {
            const original = legacy();
            expect(resolveNamedCustomEndpointProfile(original, withNone())).toEqual({ profile: original, unbound: true });

            const keyless = resolveNamedCustomEndpointProfile(legacy(), withNone(profile('Beta')));
            expect(keyless.unbound).toBe(true);
            expect(keyless.profile['api-url']).toBe('https://Beta.example/v1');
        });

        test('leaves a profile with its own URL, without an endpoint profile, with None or with the endpoint profile excluded as it is', () => {
            const unchanged = [
                legacy({ 'api-url': 'https://own.example/v1' }),
                legacy({ 'api-url': 'https://own.example/v1', 'custom-endpoint-profile': 'Deleted' }),
                legacy({ 'custom-endpoint-profile': undefined }),
                legacy({ 'custom-endpoint-profile': 'None' }),
                legacy({ exclude: ['custom-endpoint-profile'] }),
            ];

            for (const original of unchanged) {
                expect(resolveNamedCustomEndpointProfile(original, withNone(beta()))).toEqual({ profile: original, unbound: false });
            }
        });
    });
});

describe('Model favourites store', () => {
    describe('ensureModelFavoritesStore', () => {
        test('creates an empty store on settings that have none or a store of the wrong kind', () => {
            for (const stored of [undefined, null, [], 'text', 3]) {
                const settings = { model_favorites: stored };

                const store = ensureModelFavoritesStore(settings);

                expect(store).toEqual({});
                expect(settings.model_favorites).toBe(store);
            }
        });

        test('returns the store that settings hold, not a copy', () => {
            const settings = { model_favorites: { openai: ['gpt-x'] } };

            expect(ensureModelFavoritesStore(settings)).toBe(settings.model_favorites);
            expect(settings.model_favorites).toEqual({ openai: ['gpt-x'] });
        });
    });

    describe('getModelFavoritesForSource', () => {
        const urlKey = getCustomEndpointFavoritesKey('custom', 'https://alpha.example/v1');

        test('returns the bucket of a source, cleaned of blanks, non-strings and repeats, and stores the cleaned list', () => {
            const settings = { model_favorites: { openai: ['b', '  a  ', 'b', '', 7, null, ' '] } };

            const favorites = getModelFavoritesForSource(settings, 'openai');

            expect(favorites).toEqual(['b', 'a']);
            expect(settings.model_favorites.openai).toBe(favorites);
        });

        test('returns an empty bucket for a source that has none, or whose bucket is not a list', () => {
            const settings = { model_favorites: { openai: 'not-a-list' } };

            expect(getModelFavoritesForSource(settings, 'openai')).toEqual([]);
            expect(getModelFavoritesForSource(settings, 'claude')).toEqual([]);
            expect(Object.keys(settings.model_favorites).sort()).toEqual(['claude', 'openai']);
        });

        test('copies the legacy custom bucket into the bucket of the endpoint URL, and leaves the legacy one in place', () => {
            const legacy = ['zeta', '  alpha  ', 'zeta'];
            const settings = { custom_url: 'https://alpha.example/v1', model_favorites: { custom: legacy } };

            const favorites = getModelFavoritesForSource(settings, 'custom');

            expect(favorites).toEqual(['zeta', 'alpha']);
            expect(settings.model_favorites[urlKey]).toBe(favorites);
            expect(favorites).not.toBe(legacy);
            expect(settings.model_favorites.custom).toBe(legacy);
        });

        test('does not copy the legacy bucket over a bucket that the URL already has', () => {
            const settings = { custom_url: 'https://alpha.example/v1', model_favorites: { custom: ['legacy'], [urlKey]: ['own'] } };

            expect(getModelFavoritesForSource(settings, 'custom')).toEqual(['own']);
        });

        test('starts the bucket of a new URL empty when there is no legacy bucket', () => {
            const settings = { custom_url: 'https://alpha.example/v1', model_favorites: {} };

            expect(getModelFavoritesForSource(settings, 'custom')).toEqual([]);
            expect(settings.model_favorites[urlKey]).toEqual([]);
        });

        test('keeps the bucket of a Custom source with no URL under the source name', () => {
            const settings = { custom_url: '  ', model_favorites: { custom: ['a'] } };

            expect(getModelFavoritesForSource(settings, 'custom')).toEqual(['a']);
            expect(Object.keys(settings.model_favorites)).toEqual(['custom']);
        });

        test('keeps the buckets of other URLs apart', () => {
            const otherKey = getCustomEndpointFavoritesKey('custom', 'https://beta.example/v1');
            const settings = { custom_url: 'https://beta.example/v1', model_favorites: { [urlKey]: ['alpha-only'], [otherKey]: ['beta-only'] } };

            expect(getModelFavoritesForSource(settings, 'custom')).toEqual(['beta-only']);
        });
    });

    describe('setModelFavoritesForSource', () => {
        test('stores the cleaned list under the bucket of the source', () => {
            const settings = { model_favorites: {} };

            setModelFavoritesForSource(settings, 'openai', ['b', ' a ', 'b', '', 4]);

            expect(settings.model_favorites).toEqual({ openai: ['b', 'a'] });
        });

        test('stores the favourites of a Custom source under the endpoint URL', () => {
            const settings = { custom_url: 'https://alpha.example/v1', model_favorites: {} };

            setModelFavoritesForSource(settings, 'custom', ['m']);

            expect(settings.model_favorites).toEqual({ [getCustomEndpointFavoritesKey('custom', 'https://alpha.example/v1')]: ['m'] });
        });

        test('stores an empty list for a value that is not a list, and builds the store when settings have none', () => {
            const settings = {};

            setModelFavoritesForSource(settings, 'openai', 'not-a-list');

            expect(settings.model_favorites).toEqual({ openai: [] });
        });
    });
});
