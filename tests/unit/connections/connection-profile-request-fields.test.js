import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const mockOpenAiSettings = {};
const mockProxies = [];
const mockEndpointProfiles = [];

await jest.unstable_mockModule('../../../public/script.js', () => ({
    CONNECT_API_MAP: {
        'koboldcpp-chat': { selected: 'openai', source: 'koboldcpp' },
        nanogpt: { selected: 'openai', source: 'nanogpt' },
        openrouter: { selected: 'openai', source: 'openrouter' },
        'openrouter-text': { selected: 'textgenerationwebui', type: 'openrouter' },
        openai: { selected: 'openai', source: 'openai' },
        pollinations: { selected: 'openai', source: 'pollinations' },
        custom: { selected: 'openai', source: 'custom' },
    },
    createModelIcon: jest.fn(),
    getRequestHeaders: jest.fn(() => ({})),
    substituteParams: value => value,
}));

await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
    extension_settings: {
        caption: {},
    },
    getContext: jest.fn(() => ({ mainApi: 'openai' })),
    openThirdPartyExtensionMenu: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ''}`, ''),
}));

await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
    chat_completion_sources: { CUSTOM: 'custom' },
    custom_endpoint_presets: mockEndpointProfiles,
    getEndpointSecretId: () => '',
    isCustomConnectionTransition: () => false,
    oai_settings: mockOpenAiSettings,
    proxies: mockProxies,
    restoreCustomEndpointPresetSelection: jest.fn(),
    selected_custom_endpoint_preset: null,
    ZAI_ENDPOINT: {
        COMMON: 'common',
    },
    POLLINATIONS_ENDPOINT: {
        AUTHENTICATED: 'authenticated',
        ANONYMOUS: 'anonymous',
    },
}));

const mockPresets = new Map();

await jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({
    getPresetManager: jest.fn(() => ({
        getCompletionPresetByName: (name) => mockPresets.get(name),
    })),
}));

await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    SECRET_KEYS: { CUSTOM: 'api_key_custom', KOBOLDCPP: 'api_key_koboldcpp' },
    clearTypedSecret: jest.fn(),
    hasTypedSecret: jest.fn(),
    readSecretState: jest.fn(),
    rotateSecret: jest.fn(),
    secret_state: {},
    writeSecret: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-connection-notices.js', () => ({ notifyNoServerKey: jest.fn() }));

await jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: () => null, setItem: jest.fn() } }));

await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
    SERVER_INPUTS: {},
    textgen_types: {},
    textgenerationwebui_settings: {},
}));

await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({
    getTokenCountAsync: jest.fn(async () => 0),
}));

await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    createThumbnail: jest.fn(async value => value),
    isTrueBoolean: value => ['on', 'true', '1'].includes(String(value ?? '').trim().toLowerCase()),
    isValidUrl: jest.fn(() => true),
}));

const { createModelIcon } = await import('../../../public/script.js');
const {
    ConnectionManagerRequestService,
    getChatCompletionProfileRequestOverrides,
    getChatCompletionProfileReverseProxy,
    getProfileServiceTier,
} = await import('../../../public/scripts/extensions/shared.js');

const mappedRequestFieldNames = [
    'include_reasoning',
    'reasoning_effort',
    'verbosity',
    'enable_web_search',
    'request_images',
    'request_image_resolution',
    'request_image_aspect_ratio',
    'custom_reasoning_preset',
    'custom_reasoning_param_format',
    'custom_reasoning_param_name',
    'custom_reasoning_enabled_value',
    'custom_reasoning_disabled_value',
    'custom_include_body',
    'custom_exclude_body',
    'custom_include_headers',
];

function createReasoningProfile(overrides = {}) {
    return {
        id: 'profile-reasoning',
        mode: 'cc',
        name: 'Reasoning Profile',
        api: 'openai',
        model: 'gpt-5.2',
        'request-reasoning': 'true',
        'reasoning-effort': 'high',
        'verbosity': 'low',
        'enable-web-search': '1',
        'request-images': 'off',
        'request-image-resolution': '2K',
        'request-image-aspect-ratio': '16:9',
        'custom-reasoning-preset': 'custom',
        'custom-reasoning-param-format': 'thinking_object',
        'custom-reasoning-param-name': 'thinking',
        'custom-reasoning-enabled-value': 'enabled',
        'custom-reasoning-disabled-value': 'disabled',
        'custom-include-body': '  top_k: 20\n  min_p: 0.05',
        'custom-exclude-body': '- frequency_penalty',
        'custom-include-headers': '',
        ...overrides,
    };
}

beforeEach(() => {
    for (const key of Object.keys(mockOpenAiSettings)) {
        delete mockOpenAiSettings[key];
    }
    mockProxies.splice(0, mockProxies.length);
    mockEndpointProfiles.splice(0, mockEndpointProfiles.length);
});

test('service tiers stay scoped to the profile or its bound preset, including explicit Default', () => {
    mockOpenAiSettings.nanogpt_service_tier = 'priority';
    mockPresets.set('tier-preset', { nanogpt_service_tier: 'flex', openrouter_service_tier: 'priority' });
    expect(getProfileServiceTier({ api: 'nanogpt' })).toBe('');
    expect(getProfileServiceTier({ api: 'nanogpt', preset: 'tier-preset' })).toBe('flex');
    expect(getProfileServiceTier({ api: 'openrouter', preset: 'tier-preset' })).toBe('priority');
    expect(getProfileServiceTier({ api: 'nanogpt', preset: 'tier-preset', 'service-tier': 'default' })).toBe('');
    expect(getProfileServiceTier({ api: 'openrouter-text', 'service-tier': 'flex' })).toBe('flex');
    expect(getProfileServiceTier({ api: 'openai', 'service-tier': 'priority' })).toBeUndefined();
    expect(getProfileServiceTier({ api: 'nanogpt', exclude: ['service-tier'] })).toBeUndefined();
});

describe('Connection Profile chat-completion request field mapping', () => {
    test('leaves existing profiles without reasoning request keys unchanged', () => {
        const legacyProfile = {
            id: 'profile-legacy',
            mode: 'cc',
            name: 'Legacy Profile',
            api: 'openai',
            model: 'gpt-4o-mini',
            preset: 'Default',
        };

        const result = getChatCompletionProfileRequestOverrides(legacyProfile, {});

        expect(result).toEqual({
            overrides: {},
            profileFieldNames: [],
        });
        expect(legacyProfile).toEqual({
            id: 'profile-legacy',
            mode: 'cc',
            name: 'Legacy Profile',
            api: 'openai',
            model: 'gpt-4o-mini',
            preset: 'Default',
        });
    });

    test('maps reasoning, web search, image, and custom reasoning profile keys to request fields', () => {
        const result = getChatCompletionProfileRequestOverrides(createReasoningProfile(), {});

        expect(result).toEqual({
            overrides: {
                include_reasoning: true,
                reasoning_effort: 'high',
                verbosity: 'low',
                enable_web_search: true,
                request_images: false,
                request_image_resolution: '2K',
                request_image_aspect_ratio: '16:9',
                custom_reasoning_preset: 'custom',
                custom_reasoning_param_format: 'thinking_object',
                custom_reasoning_param_name: 'thinking',
                custom_reasoning_enabled_value: 'enabled',
                custom_reasoning_disabled_value: 'disabled',
                custom_include_body: '  top_k: 20\n  min_p: 0.05',
                custom_exclude_body: '- frequency_penalty',
                custom_include_headers: '',
            },
            profileFieldNames: mappedRequestFieldNames,
        });
    });

    test('lets explicit caller overrides beat profile values', () => {
        const overridePayload = {
            include_reasoning: false,
            reasoning_effort: 'low',
            enable_web_search: false,
            request_image_resolution: '1K',
            custom_reasoning_param_name: 'caller_reasoning',
        };

        const result = getChatCompletionProfileRequestOverrides(createReasoningProfile(), overridePayload);

        expect(result.overrides).toEqual({
            verbosity: 'low',
            request_images: false,
            request_image_aspect_ratio: '16:9',
            custom_reasoning_preset: 'custom',
            custom_reasoning_param_format: 'thinking_object',
            custom_reasoning_enabled_value: 'enabled',
            custom_reasoning_disabled_value: 'disabled',
            custom_include_body: '  top_k: 20\n  min_p: 0.05',
            custom_exclude_body: '- frequency_penalty',
            custom_include_headers: '',
        });
        expect(result.profileFieldNames).toEqual(mappedRequestFieldNames.filter(field => !Object.hasOwn(overridePayload, field)));
        expect({ ...result.overrides, ...overridePayload }).toEqual(expect.objectContaining(overridePayload));
    });
});

describe('Connection Profile reverse proxy request mapping', () => {
    test('uses the saved profile proxy preset before fallbacks', () => {
        mockOpenAiSettings.reverse_proxy = 'https://active.example/v1';
        mockOpenAiSettings.proxy_password = 'active-secret';
        mockProxies.push(
            { name: 'Profile proxy', url: 'https://profile.example/v1', password: 'profile-secret', source: 'openai' },
            { name: 'Source proxy', url: 'https://source.example/v1', password: 'source-secret', source: 'makersuite' },
        );

        expect(getChatCompletionProfileReverseProxy({ proxy: 'Profile proxy' }, 'makersuite')).toEqual({
            reverse_proxy: 'https://profile.example/v1',
            proxy_password: 'profile-secret',
        });
    });

    test('honors an explicit profile proxy selection of None without fallbacks', () => {
        mockOpenAiSettings.reverse_proxy = 'https://active.example/v1';
        mockOpenAiSettings.proxy_password = 'active-secret';
        mockProxies.push(
            { name: 'None', url: '', password: '', source: '' },
            { name: 'Gemini proxy', url: 'https://proxy.example/google', password: '', source: 'makersuite' },
        );

        expect(getChatCompletionProfileReverseProxy({ proxy: 'None' }, 'makersuite')).toEqual({});
        expect(getChatCompletionProfileReverseProxy({ proxy: 'Deleted proxy' }, 'makersuite')).toEqual({});
    });

    test('falls back to a backend-bound proxy preset when the profile has no proxy key', () => {
        mockProxies.push(
            { name: 'None', url: '', password: '', source: '' },
            { name: 'Gemini proxy', url: 'https://proxy.example/google', password: '', source: 'makersuite' },
        );

        expect(getChatCompletionProfileReverseProxy({}, 'makersuite')).toEqual({
            reverse_proxy: 'https://proxy.example/google',
            proxy_password: '',
        });
    });

    test('falls back to the active reverse proxy only when the profile has no proxy key', () => {
        mockOpenAiSettings.reverse_proxy = 'https://manual.example/v1';
        mockOpenAiSettings.proxy_password = 'manual-secret';
        mockProxies.push({ name: 'None', url: '', password: '', source: '' });

        expect(getChatCompletionProfileReverseProxy({}, 'openai')).toEqual({
            reverse_proxy: 'https://manual.example/v1',
            proxy_password: 'manual-secret',
        });
        expect(getChatCompletionProfileReverseProxy({ proxy: 'None' }, 'openai')).toEqual({});
    });

    test('omits reverse proxy fields when no usable proxy is available', () => {
        mockProxies.push({ name: 'None', url: '', password: '', source: '' });

        expect(getChatCompletionProfileReverseProxy({ proxy: 'None' }, 'openai')).toEqual({});
        expect(getChatCompletionProfileReverseProxy({}, 'openai')).toEqual({});
    });
});

describe('reasoning settings from the profile preset', () => {
    beforeEach(() => {
        mockPresets.clear();
        mockPresets.set('Thinking Preset', { reasoning_effort: 'high', verbosity: 'low', temperature: 0.9, stop: ['\\n\\n'] });
    });

    test('a profile that captured no reasoning settings inherits the ones its preset carries', () => {
        const profile = { id: 'profile-preset', mode: 'cc', name: 'Preset Profile', api: 'openai', model: 'gpt-5.2', preset: 'Thinking Preset' };

        const { overrides, profileFieldNames } = getChatCompletionProfileRequestOverrides(profile, {});

        expect(overrides.reasoning_effort).toBe('high');
        expect(overrides.verbosity).toBe('low');
        expect(profileFieldNames).toEqual(expect.arrayContaining(['reasoning_effort', 'verbosity']));
    });

    test('settings the preset does not own are never taken from it', () => {
        const profile = { id: 'profile-preset', mode: 'cc', name: 'Preset Profile', api: 'openai', model: 'gpt-5.2', preset: 'Thinking Preset' };

        const { overrides } = getChatCompletionProfileRequestOverrides(profile, {});

        expect(overrides.temperature).toBeUndefined();
        expect(overrides.stop).toBeUndefined();
    });

    test('a setting stated on the profile wins over the preset', () => {
        const profile = { id: 'profile-preset', mode: 'cc', name: 'Preset Profile', api: 'openai', model: 'gpt-5.2', preset: 'Thinking Preset', 'reasoning-effort': 'min' };

        const { overrides } = getChatCompletionProfileRequestOverrides(profile, {});

        expect(overrides.reasoning_effort).toBe('min');
        expect(overrides.verbosity).toBe('low');
    });

    test('a value the caller is already sending is left alone', () => {
        const profile = { id: 'profile-preset', mode: 'cc', name: 'Preset Profile', api: 'openai', model: 'gpt-5.2', preset: 'Thinking Preset' };

        const { overrides, profileFieldNames } = getChatCompletionProfileRequestOverrides(profile, { reasoning_effort: 'medium' });

        expect(overrides.reasoning_effort).toBeUndefined();
        expect(profileFieldNames).not.toContain('reasoning_effort');
    });

    test('an empty preset value, a missing preset and a profile without one send nothing extra', () => {
        mockPresets.set('Empty Preset', { reasoning_effort: '', verbosity: undefined });
        const base = { id: 'profile-preset', mode: 'cc', name: 'Preset Profile', api: 'openai', model: 'gpt-5.2' };

        expect(getChatCompletionProfileRequestOverrides({ ...base, preset: 'Empty Preset' }, {}).overrides).toEqual({});
        expect(getChatCompletionProfileRequestOverrides({ ...base, preset: 'Missing Preset' }, {}).overrides).toEqual({});
        expect(getChatCompletionProfileRequestOverrides(base, {}).overrides).toEqual({});
    });
});

describe('Additional Parameters from the Custom endpoint profile', () => {
    const base = { id: 'profile-custom', mode: 'cc', name: 'Custom Profile', api: 'custom', model: 'local-model', 'custom-endpoint-profile': 'Local' };

    beforeEach(() => {
        mockEndpointProfiles.push(
            { name: 'None', url: '', key: '', model: '', secretId: '' },
            { name: 'Local', url: 'http://127.0.0.1:5000/v1', model: 'local-model', secretId: 'local-id', custom_include_body: '  top_k: 20\n', custom_exclude_body: '', custom_include_headers: 'X-Title: Story' },
            { name: 'Legacy', url: 'http://127.0.0.1:5001/v1', model: 'legacy-model', secretId: 'legacy-id' },
        );
    });

    test('a profile that records none uses the ones its endpoint profile stores', () => {
        const { overrides, profileFieldNames } = getChatCompletionProfileRequestOverrides(base, {});

        expect(overrides).toEqual({ custom_include_body: '  top_k: 20\n', custom_exclude_body: '', custom_include_headers: 'X-Title: Story' });
        expect(profileFieldNames).toEqual(['custom_include_body', 'custom_exclude_body', 'custom_include_headers']);
    });

    test('a value on the profile and a value the caller sends win over the endpoint profile', () => {
        const profile = { ...base, 'custom-include-body': 'min_p: 0.1' };

        const { overrides, profileFieldNames } = getChatCompletionProfileRequestOverrides(profile, { custom_include_headers: 'X-Caller: 1' });

        expect(overrides).toEqual({ custom_include_body: 'min_p: 0.1', custom_exclude_body: '' });
        expect(profileFieldNames).not.toContain('custom_include_headers');
    });

    test('None sends empty values, as applying the profile clears them', () => {
        const { overrides } = getChatCompletionProfileRequestOverrides({ ...base, 'custom-endpoint-profile': 'None' }, {});

        expect(overrides).toEqual({ custom_include_body: '', custom_exclude_body: '', custom_include_headers: '' });
    });

    test('a missing endpoint profile and one that stores none send nothing extra', () => {
        for (const name of ['Deleted', 'Legacy', undefined]) {
            expect(getChatCompletionProfileRequestOverrides({ ...base, 'custom-endpoint-profile': name }, {}).overrides).toEqual({});
        }
    });

    test.each(['openai', 'nanogpt', 'openrouter-text', 'not-an-api'])('a profile of the %s API that holds a stale endpoint profile name sends nothing extra', api => {
        const { overrides, profileFieldNames } = getChatCompletionProfileRequestOverrides({ ...base, api }, {});

        expect(overrides).toEqual({});
        expect(profileFieldNames).toEqual([]);
    });
});

describe('a Custom profile from before Custom providers, sent while a Manual connection is active', () => {
    const LIVE_URL = 'http://127.0.0.1:5000/v1';
    const ENDPOINT_URL = 'http://127.0.0.1:6000/v1';

    async function sendWith(profile, { liveHeaders = '' } = {}) {
        Object.assign(mockOpenAiSettings, {
            chat_completion_source: 'custom',
            custom_url: LIVE_URL,
            custom_model: 'live-model',
            custom_include_headers: liveHeaders,
            custom_include_body: '',
            custom_exclude_body: '',
            custom_prompt_post_processing: '',
            custom_provider_state: {
                version: 1,
                active: { provider: null, models: { mode: 'discover', suggestions: [] }, auth: { mode: 'bearer', required: false }, credential: { mode: 'legacy-custom', id: 'live-id' } },
                manual: null,
                drafts: {},
            },
        });
        mockEndpointProfiles.push(
            { name: 'None', url: '', key: '', model: '', secretId: '' },
            { name: 'Remote', url: ENDPOINT_URL, key: '', model: 'remote-model', secretId: 'remote-id' },
        );
        const processRequest = jest.fn(async payload => payload);
        const originalContext = global.SillyTavern;
        global.SillyTavern = {
            getContext: () => ({
                extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [profile] } },
                ChatCompletionService: { processRequest },
                CONNECT_API_MAP: { custom: { selected: 'openai', source: 'custom' } },
            }),
        };
        try {
            await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100);
        } finally {
            global.SillyTavern = originalContext;
        }
        return processRequest.mock.calls[0][1].customConnection;
    }

    test('takes the URL and the key of the endpoint profile that it names when it records no URL', async () => {
        const connection = await sendWith({ id: 'legacy', mode: 'cc', api: 'custom', 'secret-id': 'remote-id', 'custom-endpoint-profile': 'Remote', exclude: ['api-url'], 'api-url': LIVE_URL });

        expect(connection.settings.custom_url).toBe(ENDPOINT_URL);
        expect(connection.credential).toEqual({ mode: 'legacy-custom', id: 'remote-id' });
    });

    test('pairs no stored key with the live URL when the endpoint profile is gone', async () => {
        const connection = await sendWith({ id: 'legacy', mode: 'cc', api: 'custom', 'secret-id': 'remote-id', 'custom-endpoint-profile': 'Deleted' });

        expect(connection.settings.custom_url).toBe(LIVE_URL);
        expect(connection.credential).toEqual({ mode: 'unbound' });
    });

    test.each([
        ['none to another server', ENDPOINT_URL, {}, ''],
        ['the live ones to the live server', LIVE_URL, {}, 'X-Token: live'],
        ['the ones of its preset to the server of the preset', ENDPOINT_URL, { preset: 'Endpoint headers' }, 'X-Token: preset'],
        ['none to another server than the one of its preset', ENDPOINT_URL, { preset: 'Other headers' }, ''],
        ['the live ones to the live server, with a preset of another server', LIVE_URL, { preset: 'Other headers' }, 'X-Token: live'],
    ])('a profile that never recorded headers sends %s', async (_case, url, fields, headers) => {
        mockPresets.set('Endpoint headers', { custom_url: ENDPOINT_URL, custom_include_headers: 'X-Token: preset' });
        mockPresets.set('Other headers', { custom_url: 'http://127.0.0.1:7000/v1', custom_include_headers: 'X-Token: preset' });

        const connection = await sendWith({ id: 'legacy', mode: 'cc', api: 'custom', 'secret-id': 'remote-id', 'api-url': url, ...fields }, { liveHeaders: 'X-Token: live' });

        expect(connection.settings).toMatchObject({ custom_url: url, custom_include_headers: headers });
    });
});

test('Pollinations profiles pass only their endpoint and honor a caller endpoint override', async () => {
    const profile = { id: 'pollinations-profile', mode: 'cc', api: 'pollinations', model: 'test-model', 'api-url': 'anonymous' };
    const processRequest = jest.fn(async payload => payload);
    const originalContext = global.SillyTavern;
    global.SillyTavern = {
        getContext: () => ({
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [profile] } },
            ChatCompletionService: { processRequest },
            CONNECT_API_MAP: { pollinations: { selected: 'openai', source: 'pollinations' } },
        }),
    };

    try {
        const result = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100);
        expect(result.pollinations_endpoint).toBe('anonymous');
        expect(result).not.toHaveProperty('custom_url');
        expect(result).not.toHaveProperty('vertexai_region');
        expect(result).not.toHaveProperty('minimax_endpoint');
        const overridden = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100, {}, { pollinations_endpoint: 'authenticated' });
        expect(overridden.pollinations_endpoint).toBe('authenticated');
        expect(profile['api-url']).toBe('anonymous');
    } finally {
        global.SillyTavern = originalContext;
    }
});

test('LinkAPI profiles pass their region endpoint and honor a caller endpoint override', async () => {
    const profile = { id: 'linkapi-profile', mode: 'cc', api: 'linkapi', model: '[SP]claude-sonnet-4-5', 'api-url': 'us', 'secret-id': 'linkapi-sec-2' };
    const processRequest = jest.fn(async payload => payload);
    const originalContext = global.SillyTavern;
    global.SillyTavern = {
        getContext: () => ({
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [profile] } },
            ChatCompletionService: { processRequest },
            CONNECT_API_MAP: { linkapi: { selected: 'openai', source: 'linkapi' } },
        }),
    };

    try {
        const result = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100);
        expect(result.chat_completion_source).toBe('linkapi');
        expect(result.model).toBe('[SP]claude-sonnet-4-5');
        expect(result.secret_id).toBe('linkapi-sec-2');
        expect(result.linkapi_endpoint).toBe('us');
        expect(result).not.toHaveProperty('custom_url');
        const overridden = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100, {}, { linkapi_endpoint: 'hk' });
        expect(overridden.linkapi_endpoint).toBe('hk');
        expect(profile['api-url']).toBe('us');
    } finally {
        global.SillyTavern = originalContext;
    }
});

test('a request through a profile for the server in use waits until the active key is the one of that server', async () => {
    const { guardConnection } = await import('../../../public/scripts/sillybunny-connection-state.js');
    const { secret_state } = await import('../../../public/scripts/secrets.js');
    const url = 'http://127.0.0.1:5001';
    const profile = { id: 'live', mode: 'cc', api: 'koboldcpp-chat', model: '', 'api-url': url };
    Object.assign(mockOpenAiSettings, { chat_completion_source: 'koboldcpp', koboldcpp_url: url });
    const [old, own] = secret_state.api_key_koboldcpp = [{ id: 'old', value: '***', active: true }, { id: 'own', value: '***', active: false }];
    const originalContext = global.SillyTavern;
    global.SillyTavern = {
        getContext: () => ({
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [profile] } },
            ChatCompletionService: { processRequest: async payload => payload },
            CONNECT_API_MAP: { 'koboldcpp-chat': { selected: 'openai', source: 'koboldcpp' } },
        }),
    };
    guardConnection({
        prepare: () => own.active ? null : new Promise(resolve => setTimeout(() => {
            [old.active, own.active] = [false, true];
            resolve(true);
        }, 0)),
        cancelRunning: jest.fn(),
        finish: jest.fn(),
    });

    try {
        const result = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100);
        expect(result).toMatchObject({ koboldcpp_url: url, secret_id: 'own' });
    } finally {
        global.SillyTavern = originalContext;
        guardConnection(null);
        delete secret_state.api_key_koboldcpp;
    }
});

test('KoboldCpp Chat Completion profiles send their URL and honor a caller URL override', async () => {
    const profile = { id: 'koboldcpp-profile', mode: 'cc', api: 'koboldcpp-chat', model: '', 'api-url': 'http://127.0.0.1:5001' };
    const processRequest = jest.fn(async payload => payload);
    const originalContext = global.SillyTavern;
    global.SillyTavern = {
        getContext: () => ({
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [profile] } },
            ChatCompletionService: { processRequest },
            CONNECT_API_MAP: { 'koboldcpp-chat': { selected: 'openai', source: 'koboldcpp' } },
        }),
    };

    try {
        const result = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100);
        expect(result.chat_completion_source).toBe('koboldcpp');
        expect(result.koboldcpp_url).toBe('http://127.0.0.1:5001');
        expect(result).not.toHaveProperty('custom_url');
        const overridden = await ConnectionManagerRequestService.sendRequest(profile.id, 'Hello', 100, {}, { koboldcpp_url: 'http://127.0.0.1:5002' });
        expect(overridden.koboldcpp_url).toBe('http://127.0.0.1:5002');
        expect(profile['api-url']).toBe('http://127.0.0.1:5001');
    } finally {
        global.SillyTavern = originalContext;
    }
});

test.each([
    ['koboldcpp-chat', 'koboldcpp'],
    ['openrouter-text', 'openrouter'],
    ['nanogpt', 'nanogpt'],
    ['unmapped-api', 'unmapped-api'],
])('a %s profile shows the %s icon', (api, icon) => {
    const profile = { id: `${api}-profile`, mode: 'cc', api, model: 'test-model' };
    const originalContext = global.SillyTavern;
    global.SillyTavern = {
        getContext: () => ({
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: [profile] } },
        }),
    };
    createModelIcon.mockClear();

    try {
        ConnectionManagerRequestService.getProfileIcon(profile.id);
        expect(createModelIcon).toHaveBeenCalledWith(icon, 'test-model');
    } finally {
        global.SillyTavern = originalContext;
    }
});
