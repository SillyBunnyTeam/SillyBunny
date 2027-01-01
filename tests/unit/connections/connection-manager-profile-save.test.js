/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { fileURLToPath } from 'node:url';

import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';
import { importOpenAiModule } from '../../support/util/openai-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
// Capture the real OpenAI and shared.js modules before connection-manager tests mock them.
const { openai: realOpenAi } = await importOpenAiModule();

jest.resetModules();
await jest.unstable_mockModule(pub('script.js'), () => ({
    CONNECT_API_MAP: {},
    createModelIcon: jest.fn(),
    getRequestHeaders: jest.fn(() => ({})),
    substituteParams: v => v,
}));
await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({
    extension_settings: {},
    openThirdPartyExtensionMenu: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('scripts/openai.js'), () => ({
    isCustomConnectionTransition: jest.fn(() => false),
    chat_completion_sources: { CUSTOM: 'custom' },
    custom_endpoint_presets: [],
    oai_settings: {},
    proxies: [],
    ZAI_ENDPOINT: {},
    POLLINATIONS_ENDPOINT: {},
}));
await jest.unstable_mockModule(pub('scripts/preset-manager.js'), () => ({ getPresetManager: jest.fn() }));
await jest.unstable_mockModule(pub('scripts/secrets.js'), () => ({ SECRET_KEYS: {}, secret_state: {} }));
await jest.unstable_mockModule(pub('scripts/textgen-settings.js'), () => ({ textgen_types: {}, textgenerationwebui_settings: {} }));
await jest.unstable_mockModule(pub('scripts/tokenizers.js'), () => ({ getTokenCountAsync: jest.fn() }));
await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
    createThumbnail: jest.fn(),
    isTrueBoolean: v => v === true || v === 'true',
    isValidUrl: () => true,
}));
const realShared = await import('../../../public/scripts/extensions/shared.js');

async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

describe('connection manager profile save behaviour', () => {
    test('cancels debounced settings saves while applying profile commands and even on command error', async () => {
        const events = [];
        const profile = {
            id: 'p1',
            name: 'Custom Profile',
            mode: 'cc',
            api: 'openai',
            preset: 'Default',
            model: 'gpt-4o',
            exclude: [],
        };
        const { mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: {
                    selectedProfile: '',
                    profiles: [profile],
                    folders: [],
                    favorites: [],
                },
            },
            commands: {
                api: async (_args, value) => { events.push(`cmd:api:${value}`); return value; },
                preset: async (_args, value) => { events.push(`cmd:preset:${value}`); return value; },
                model: async () => {
                    events.push('cmd:model:throw');
                    throw new Error('Model switch failed');
                },
            },
            utils: {
                cancelDebounce: jest.fn((fn) => {
                    events.push(fn === mocks?.script?.saveSettingsDebounced ? 'cancelDebounce:saveSettingsDebounced' : 'cancelDebounce');
                }),
            },
        });
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const select = document.getElementById('connection_profiles');
            select.value = 'p1';
            select.dispatchEvent(new Event('change'));
            await settle();

            expect(mocks.utils.cancelDebounce).toHaveBeenCalledWith(mocks.script.saveSettingsDebounced);
            expect(events.filter(entry => entry.startsWith('cancelDebounce')).length).toBeGreaterThanOrEqual(6);
            expect(events.indexOf('cmd:model:throw')).toBeGreaterThan(-1);
            expect(events.slice(events.indexOf('cmd:model:throw') + 1)).toContain('cancelDebounce:saveSettingsDebounced');
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('a command that returns a plain value, as /proxy and /service-tier do, lets the profile finish loading', async () => {
        const profile = { id: 'p1', name: 'Plain Values', mode: 'cc', api: 'openai', preset: 'Default', model: 'gpt-4o', proxy: 'None', 'service-tier': 'auto', exclude: [] };
        const { eventSource, commandLog } = await importConnectionManagerModule({
            extension_settings: { connectionManager: { selectedProfile: '', profiles: [profile], folders: [], favorites: [] } },
            commands: { api: async (_args, value) => value, preset: async (_args, value) => value, model: async (_args, value) => value },
            syncCommands: { proxy: (_args, value) => value, 'service-tier': (_args, value) => value },
        });
        const loaded = [];
        eventSource.on('connection_profile_loaded', name => loaded.push(name));
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const select = document.getElementById('connection_profiles');
            select.value = 'p1';
            select.dispatchEvent(new Event('change'));
            await settle();

            expect(commandLog.map(entry => entry.command)).toContain('service-tier');
            expect(loaded).toEqual(['Plain Values']);
            expect(errorSpy).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ message: expect.stringMatching(/Could not apply profile setting/) }));
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('clears stale api-url, secret-id and custom-endpoint-profile when updating to a provider without values', async () => {
        const profile = {
            id: 'p1',
            name: 'Previously Custom',
            mode: 'cc',
            api: 'custom',
            'api-url': 'https://old.example/v1',
            'secret-id': 'old-secret',
            'custom-endpoint-profile': 'Old Preset',
            model: 'old-model',
            exclude: [],
        };
        const { state } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [profile],
                    folders: [],
                    favorites: [],
                },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: {
                api: 'openai',
                'api-url': '',
                'secret-id': '',
                'custom-endpoint-profile': '',
                model: 'gpt-4o',
            },
        });

        document.getElementById('update_connection_profile').click();
        await settle();

        const updated = state.extension_settings.connectionManager.profiles[0];
        expect(updated.api).toBe('openai');
        expect(updated.model).toBe('gpt-4o');
        expect(updated).not.toHaveProperty('api-url');
        expect(updated).not.toHaveProperty('secret-id');
        expect(updated).not.toHaveProperty('custom-endpoint-profile');
    });

    test('persists selected Custom endpoint profile secretId instead of active fallback secret when updating', async () => {
        const profile = {
            id: 'p1',
            name: 'Custom Preset Profile',
            mode: 'cc',
            api: 'custom',
            exclude: [],
        };
        const secretCommandSpy = jest.fn(async () => 'fallback-active-secret');
        const { state } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [profile],
                    folders: [],
                    favorites: [],
                },
            },
            oai_settings: { chat_completion_source: 'custom' },
            selected_custom_endpoint_preset: { name: 'My Endpoint', secretId: '  preset-secret-42  ' },
            commands: {
                'secret-id': secretCommandSpy,
            },
            // The first Update completes the profile, so the second one records #6101's atomic snapshot, whose key is the live Custom key.
            openai: {
                captureCurrentCustomConnection: jest.fn(() => ({
                    version: 1,
                    settings: { custom_url: 'https://custom.example/v1', custom_model: 'custom-model', custom_include_headers: '', custom_include_body: '', custom_exclude_body: '', custom_prompt_post_processing: '' },
                    provider: null,
                    models: { mode: 'discover', suggestions: [] },
                    auth: { mode: 'bearer', required: false },
                    credential: { mode: 'legacy-custom', id: 'fallback-active-secret' },
                })),
            },
            commandValues: {
                api: 'custom',
                'custom-endpoint-profile': 'My Endpoint',
                'api-url': 'https://custom.example/v1',
                model: 'custom-model',
            },
        });

        document.getElementById('update_connection_profile').click();
        await settle();

        expect(state.extension_settings.connectionManager.profiles[0]['secret-id']).toBe('preset-secret-42');
        expect(secretCommandSpy).not.toHaveBeenCalled();

        state.selected_custom_endpoint_preset.name = 'None';
        state.selected_custom_endpoint_preset.secretId = 'ignored';
        document.getElementById('update_connection_profile').click();
        await settle();

        expect(secretCommandSpy).toHaveBeenCalledTimes(1);
        expect(state.extension_settings.connectionManager.profiles[0]['secret-id']).toBe('fallback-active-secret');
    });

    test('records the active key for an address that is typed over the one of the selected endpoint profile', async () => {
        const { state } = await importConnectionManagerModule({
            extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [{ id: 'p1', name: 'Typed', mode: 'cc', api: 'custom', exclude: ['model'] }], folders: [], favorites: [] } },
            oai_settings: { chat_completion_source: 'custom' },
            selected_custom_endpoint_preset: { name: 'My Endpoint', secretId: 'key-of-the-endpoint' },
            commands: { 'secret-id': jest.fn(async () => 'active-key') },
            openai: { getEndpointSecretId: jest.fn(() => '') },
            commandValues: { api: 'custom', 'api-url': 'https://typed.example/v1' },
        });

        document.getElementById('update_connection_profile').click();
        await settle();

        expect(state.extension_settings.connectionManager.profiles[0]).toMatchObject({ 'api-url': 'https://typed.example/v1', 'secret-id': 'active-key' });
    });

    test('waits for the active server key before recording a profile', async () => {
        let release;
        let pending = true;
        const profile = { id: 'p1', name: 'Waiting', mode: 'cc', api: 'custom', exclude: [] };
        await importConnectionManagerModule({
            configureConnectionState: async () => {
                const connectionState = await import('../../../public/scripts/sillybunny-connection-state.js');
                connectionState.guardConnection({ prepare: () => pending ? new Promise(resolve => { release = resolve; }) : null, cancelRunning: jest.fn(), finish: jest.fn() });
            },
            extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] } },
            oai_settings: { chat_completion_source: 'custom' },
            commandValues: { api: 'custom', 'api-url': 'https://typed.example/v1', 'secret-id': 'active-key' },
        });

        document.getElementById('update_connection_profile').click();
        await settle();
        expect(profile['api-url']).toBeUndefined();

        pending = false;
        release();
        await settle();
        expect(profile['api-url']).toBe('https://typed.example/v1');
        expect(profile['secret-id']).toBe('active-key');
    });

    test('changes no server key for a read that only compares the profile, as it runs while the user types an address', async () => {
        const prepare = jest.fn(() => null);
        const { mocks } = await importConnectionManagerModule({
            configureConnectionState: async () => {
                const connectionState = await import('../../../public/scripts/sillybunny-connection-state.js');
                connectionState.guardConnection({ prepare, cancelRunning: jest.fn(), finish: jest.fn() });
            },
            extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [{ id: 'p1', name: 'Typing', mode: 'cc', api: 'custom', exclude: [] }], folders: [], favorites: [] } },
            oai_settings: { chat_completion_source: 'custom' },
            commandValues: { api: 'custom', 'api-url': 'https://half-typed.exam', 'secret-id': 'active-key' },
        });
        const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];
        const saved = { id: 'p1', name: 'Typing', mode: 'cc', api: 'custom', exclude: [] };
        prepare.mockClear();

        await expect(source.readNext(saved)).resolves.toMatchObject({ 'api-url': 'https://half-typed.exam' });
        await source.readNextInMode(saved, 'cc');

        expect(prepare).not.toHaveBeenCalled();

        // A copy that is applied later must hold the key of the address that it holds.
        await source.readNext(saved, { settleKey: true });
        expect(prepare).toHaveBeenCalledTimes(1);
    });

    test('records nothing when the server key could not be changed', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const profile = { id: 'p1', name: 'Waiting', mode: 'cc', api: 'custom', exclude: [] };
        const { mocks } = await importConnectionManagerModule({
            configureConnectionState: async () => {
                const connectionState = await import('../../../public/scripts/sillybunny-connection-state.js');
                connectionState.guardConnection({ prepare: () => Promise.reject(new Error('no answer')), cancelRunning: jest.fn(), finish: jest.fn() });
            },
            extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] } },
            oai_settings: { chat_completion_source: 'custom' },
            commandValues: { api: 'custom', 'api-url': 'https://typed.example/v1', 'secret-id': 'active-key' },
        });

        document.getElementById('update_connection_profile').click();
        await settle();

        expect(profile['api-url']).toBeUndefined();
        expect(profile['secret-id']).toBeUndefined();
        expect(mocks.toastr.error).toHaveBeenCalledTimes(1);
        expect(mocks.toastr.error).toHaveBeenCalledWith('This server\'s API key could not be selected', 'Your connection profile could not be saved', { escapeHtml: true });
    });

    test('binds Custom endpoint profile secret before custom-endpoint-profile, api-url and model, and syncs OpenAI preset selection', async () => {
        const callOrder = [];
        const profile = {
            id: 'p1',
            name: 'Custom Full',
            mode: 'cc',
            api: 'custom',
            'secret-id': 'sec-99',
            'custom-endpoint-profile': 'Endpoint A',
            'api-url': 'https://custom.example/v1',
            model: 'custom-model',
            'custom-include-body': 'temperature: 0.4',
            'custom-exclude-body': 'top_k',
            'custom-include-headers': 'X-Test: 1',
            exclude: [],
        };

        const { mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: {
                    selectedProfile: '',
                    profiles: [profile],
                    folders: [],
                    favorites: [],
                },
            },
            oai_settings: { chat_completion_source: 'custom' },
            openai: {
                syncCustomEndpointPresetSelectionBySecretId: jest.fn(secretId => {
                    callOrder.push(`sync:${secretId}`);
                }),
            },
            commands: {
                api: async (_a, v) => { callOrder.push(`api:${v}`); return v; },
                'secret-id': async (_a, v) => { callOrder.push(`secret-id:${v}`); return v; },
                'custom-endpoint-profile': async (_a, v) => { callOrder.push(`custom-endpoint-profile:${v}`); return v; },
                'api-url': async (_a, v) => { callOrder.push(`api-url:${v}`); return v; },
                model: async (_a, v) => { callOrder.push(`model:${v}`); return v; },
                'custom-include-body': async (_a, v) => { callOrder.push(`custom-include-body:${v}`); return v; },
                'custom-exclude-body': async (_a, v) => { callOrder.push(`custom-exclude-body:${v}`); return v; },
                'custom-include-headers': async (_a, v) => { callOrder.push(`custom-include-headers:${v}`); return v; },
            },
        });

        const select = document.getElementById('connection_profiles');
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();

        expect(mocks.openai.syncCustomEndpointPresetSelectionBySecretId).toHaveBeenCalledWith('sec-99');
        const secretIdx = callOrder.indexOf('secret-id:sec-99');
        const syncIdx = callOrder.indexOf('sync:sec-99');
        const epIdx = callOrder.indexOf('custom-endpoint-profile:Endpoint A');
        const urlIdx = callOrder.indexOf('api-url:https://custom.example/v1');
        const modelIdx = callOrder.indexOf('model:custom-model');
        const includeBodyIdx = callOrder.indexOf('custom-include-body:temperature: 0.4');
        const excludeBodyIdx = callOrder.indexOf('custom-exclude-body:top_k');
        const includeHeadersIdx = callOrder.indexOf('custom-include-headers:X-Test: 1');

        expect(secretIdx).toBeGreaterThan(-1);
        expect(syncIdx).toBeGreaterThan(secretIdx);
        expect(epIdx).toBeGreaterThan(syncIdx);
        expect(urlIdx).toBeGreaterThan(epIdx);
        expect(modelIdx).toBeGreaterThan(epIdx);
        expect(includeBodyIdx).toBeGreaterThan(epIdx);
        expect(excludeBodyIdx).toBeGreaterThan(epIdx);
        expect(includeHeadersIdx).toBeGreaterThan(epIdx);

        realOpenAi.custom_endpoint_presets.length = 0;
        const nonePreset = { name: 'None', secretId: '' };
        const matchedPreset = { name: 'Endpoint A', secretId: 'sec-99' };
        realOpenAi.custom_endpoint_presets.push(nonePreset, matchedPreset);

        realOpenAi.syncCustomEndpointPresetSelectionBySecretId('sec-99');
        expect(realOpenAi.selected_custom_endpoint_preset).toBe(matchedPreset);

        realOpenAi.syncCustomEndpointPresetSelectionBySecretId('unknown-secret');
        expect(realOpenAi.selected_custom_endpoint_preset).toBe(nonePreset);
    });

    test('records and applies empty values for Custom endpoint additional parameters and maps them in shared.js', async () => {
        const profile = {
            id: 'p1',
            name: 'Empty Params Profile',
            mode: 'cc',
            api: 'custom',
            'custom-include-body': 'old: 1',
            'custom-exclude-body': 'old',
            'custom-include-headers': 'X-Old: 1',
            exclude: [],
        };
        const appliedEmpty = [];
        const { state, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [profile],
                    folders: [],
                    favorites: [],
                },
            },
            // Update records the Custom YAML only while Custom (or KoboldCpp) is the live source, which /api reports here.
            oai_settings: { chat_completion_source: 'custom' },
            commandValues: {
                api: 'custom',
                'custom-include-body': '',
                'custom-exclude-body': '',
                'custom-include-headers': '',
            },
            commands: {
                'custom-include-body': async (args, val) => {
                    if (args?.force === 'true') appliedEmpty.push(['custom-include-body', val]);
                    return '';
                },
                'custom-exclude-body': async (args, val) => {
                    if (args?.force === 'true') appliedEmpty.push(['custom-exclude-body', val]);
                    return '';
                },
                'custom-include-headers': async (args, val) => {
                    if (args?.force === 'true') appliedEmpty.push(['custom-include-headers', val]);
                    return '';
                },
            },
        });

        const { fancyNames } = mocks.notice.initProfileChangeNotice.mock.calls[0][0];
        expect(fancyNames['custom-endpoint-profile']).toBe('Custom Endpoint Profile');
        expect(fancyNames['custom-include-body']).toBe('Custom Include Body Parameters');
        expect(fancyNames['custom-exclude-body']).toBe('Custom Exclude Body Parameters');
        expect(fancyNames['custom-include-headers']).toBe('Custom Include Request Headers');

        document.getElementById('update_connection_profile').click();
        await settle();

        const updated = state.extension_settings.connectionManager.profiles[0];
        expect(updated['custom-include-body']).toBe('');
        expect(updated['custom-exclude-body']).toBe('');
        expect(updated['custom-include-headers']).toBe('');

        document.getElementById('reload_connection_profile').click();
        await settle();
        expect(appliedEmpty).toEqual([
            ['custom-include-body', ''],
            ['custom-exclude-body', ''],
            ['custom-include-headers', ''],
        ]);

        const { overrides } = realShared.getChatCompletionProfileRequestOverrides({
            api: 'custom',
            'custom-include-body': 'foo: 1',
            'custom-exclude-body': '',
            'custom-include-headers': 'X-H: 2',
        }, {});
        expect(overrides).toMatchObject({
            custom_include_body: 'foo: 1',
            custom_exclude_body: '',
            custom_include_headers: 'X-H: 2',
        });
    });

    test('waits for a pending status check triggered by secret-id before applying model and aborts cleanly if superseded', async () => {
        const events = [];
        const profileA = {
            id: 'p-linkapi-a',
            name: 'LinkAPI A',
            mode: 'cc',
            api: 'linkapi',
            'secret-id': 'sec-a',
            model: 'model-a',
            exclude: [],
        };
        const profileB = {
            id: 'p-linkapi-b',
            name: 'LinkAPI B',
            mode: 'cc',
            api: 'linkapi',
            'secret-id': 'sec-b',
            model: 'model-b',
            exclude: [],
        };

        let setPending;
        await importConnectionManagerModule({
            configureConnectionState: async () => {
                const connectionState = await import('../../../public/scripts/sillybunny-connection-state.js');
                setPending = connectionState.setStatusCheckPending;
            },
            extension_settings: {
                connectionManager: {
                    selectedProfile: '',
                    profiles: [profileA, profileB],
                    folders: [],
                    favorites: [],
                },
            },
            oai_settings: { chat_completion_source: 'linkapi' },
            commands: {
                api: async (_a, v) => { events.push(`api:${v}`); return v; },
                'secret-id': async (_a, v) => {
                    events.push(`secret-id:${v}`);
                    setPending(true);
                    return v;
                },
                model: async (_a, v) => {
                    events.push(`model:${v}`);
                    return v;
                },
            },
        });

        try {
            const select = document.getElementById('connection_profiles');
            select.value = 'p-linkapi-a';
            select.dispatchEvent(new Event('change'));
            await settle();

            expect(events).toContain('secret-id:sec-a');
            expect(events).not.toContain('model:model-a');

            // Finishing the pending status check unblocks model application.
            events.push('status-finished');
            setPending(false);
            await settle();
            expect(events.indexOf('model:model-a')).toBeGreaterThan(events.indexOf('status-finished'));

            // Superseding while waiting aborts the old profile without applying its model.
            events.length = 0;
            select.value = 'p-linkapi-a';
            select.dispatchEvent(new Event('change'));
            await settle();
            expect(events).toContain('secret-id:sec-a');
            expect(events).not.toContain('model:model-a');

            select.value = 'p-linkapi-b';
            select.dispatchEvent(new Event('change'));
            await settle();
            setPending(false);
            await settle();

            expect(events).not.toContain('model:model-a');
            expect(events).toContain('model:model-b');
        } finally {
            setPending(false);
        }
    });

    test('defers unbound preset context capping until model applies and falls back when model fails', async () => {
        const order = [];
        const beginDeferUnboundPresetContextCap = jest.fn(() => order.push('begin'));
        const endDeferUnboundPresetContextCap = jest.fn(opts => order.push(`end:${opts?.applyFallbackCap ? 'fallback' : 'ok'}`));
        const okProfile = { id: 'p-ok', name: 'OK', mode: 'cc', api: 'openrouter', preset: 'Long', model: 'big-200k', exclude: [] };
        const failProfile = { id: 'p-fail', name: 'Fail', mode: 'cc', api: 'openrouter', preset: 'Long', model: 'missing', exclude: [] };

        await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: '', profiles: [okProfile, failProfile], folders: [], favorites: [] },
            },
            openai: { beginDeferUnboundPresetContextCap, endDeferUnboundPresetContextCap },
            commands: {
                api: async (_a, v) => { order.push(`api:${v}`); return v; },
                preset: async (_a, v) => { order.push(`preset:${v}`); return v; },
                model: async (_a, v) => { order.push(`model:${v}`); return v === 'missing' ? '' : v; },
            },
        });

        // #6101: each apply first reads the live API ('api:'), so a failed apply can switch back to it.
        const select = document.getElementById('connection_profiles');
        select.value = 'p-ok';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(order).toEqual(['api:', 'begin', 'api:openrouter', 'preset:Long', 'api:openrouter', 'model:big-200k', 'end:ok']);

        order.length = 0;
        select.value = 'p-fail';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(order).toEqual(['api:', 'begin', 'api:openrouter', 'preset:Long', 'api:openrouter', 'model:missing', 'end:fallback']);
    });

    test('releases unbound preset deferral synchronously on abort before a superseding profile runs', async () => {
        let depth = 0;
        const events = [];
        let resolveStalledApi;
        const beginDeferUnboundPresetContextCap = jest.fn(() => {
            depth += 1;
            events.push(`begin:${depth}`);
        });
        const endDeferUnboundPresetContextCap = jest.fn(opts => {
            depth = Math.max(0, depth - 1);
            events.push(`end:${depth}:${opts?.applyFallbackCap ? 'fallback' : 'ok'}`);
        });
        const stalledProfile = { id: 'p-stalled', name: 'Stalled', mode: 'cc', api: 'openrouter', preset: 'Long', model: 'big-200k', exclude: [] };
        const presetOnlyProfile = { id: 'p-preset-only', name: 'Preset Only', mode: 'cc', api: 'minimax', preset: 'Short', model: '', exclude: [] };
        const failingModelProfile = { id: 'p-fail-2', name: 'Fail 2', mode: 'cc', api: 'openrouter', preset: 'Long', model: 'missing', exclude: [] };

        await importConnectionManagerModule({
            extension_settings: {
                connectionManager: {
                    selectedProfile: '',
                    profiles: [stalledProfile, presetOnlyProfile, failingModelProfile],
                    folders: [],
                    favorites: [],
                },
            },
            openai: { beginDeferUnboundPresetContextCap, endDeferUnboundPresetContextCap },
            commands: {
                api: async (_a, v) => {
                    events.push(`api:${v}:depth=${depth}`);
                    if (v === 'openrouter' && !resolveStalledApi) {
                        await new Promise(resolve => { resolveStalledApi = resolve; });
                    }
                    return v;
                },
                preset: async (_a, v) => { events.push(`preset:${v}:depth=${depth}`); return v; },
                model: async (_a, v) => { events.push(`model:${v}:depth=${depth}`); return v === 'missing' ? '' : v; },
            },
        });

        const select = document.getElementById('connection_profiles');
        select.value = 'p-stalled';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(depth).toBe(1);

        // Superseding with a model-less profile releases the aborted profile's deferral synchronously before /preset runs.
        select.value = 'p-preset-only';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(events).toContain('end:0:ok');
        expect(events).toContain('preset:Short:depth=0');

        // Superseding again with a failing-model profile sees depth 0 on exit so its fallback cap applies, and settling the old stalled /api does not double-release.
        resolveStalledApi = undefined;
        events.length = 0;
        select.value = 'p-stalled';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(depth).toBe(1);

        select.value = 'p-fail-2';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(depth).toBe(0);
        expect(events).toContain('end:0:fallback');

        resolveStalledApi();
        await settle();
        expect(depth).toBe(0);
        expect(events.filter(e => e.startsWith('end:'))).toHaveLength(2);
    });

    test('a Custom profile from before Custom providers takes the URL and key of its endpoint profile when a Manual connection is active', async () => {
        const liveUrl = 'http://127.0.0.1:5000/v1';
        const endpointUrl = 'http://127.0.0.1:6000/v1';
        const profile = { id: 'legacy', name: 'Legacy', mode: 'cc', api: 'custom', 'secret-id': 'remote-id', 'custom-endpoint-profile': 'Remote', exclude: ['api-url'], 'api-url': liveUrl };
        const { mocks } = await importConnectionManagerModule({
            oai_settings: {
                chat_completion_source: 'custom',
                custom_url: liveUrl,
                custom_model: 'live-model',
                custom_include_headers: '',
                custom_include_body: '',
                custom_exclude_body: '',
                custom_prompt_post_processing: '',
                custom_provider_state: {
                    version: 1,
                    active: { provider: null, models: { mode: 'discover', suggestions: [] }, auth: { mode: 'bearer', required: false }, credential: { mode: 'legacy-custom', id: 'live-id' } },
                    manual: null,
                    drafts: {},
                },
            },
            extension_settings: { connectionManager: { selectedProfile: '', profiles: [profile], folders: [], favorites: [] } },
            commands: { api: async (_args, value) => value || 'custom' },
            openai: {
                beginCustomConnectionTransition: jest.fn(() => () => {}),
                custom_endpoint_presets: [
                    { name: 'None', url: '', key: '', model: '', secretId: '' },
                    { name: 'Remote', url: endpointUrl, key: '', model: 'remote-model', secretId: 'remote-id' },
                ],
            },
        });

        const select = document.getElementById('connection_profiles');
        select.value = 'legacy';
        select.dispatchEvent(new Event('change'));
        await settle();

        expect(mocks.openai.restoreCustomConnection).toHaveBeenCalledTimes(1);
        const restored = mocks.openai.restoreCustomConnection.mock.calls[0][0];
        expect(restored.settings).toMatchObject({ custom_url: endpointUrl, custom_model: 'remote-model' });
        expect(restored.credential).toEqual({ mode: 'legacy-custom', id: 'remote-id' });
    });
});
