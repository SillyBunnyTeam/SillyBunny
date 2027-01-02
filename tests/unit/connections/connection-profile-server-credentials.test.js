/** @jest-environment jsdom */
/* global globalThis, toastr */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const CUSTOM = 'api_key_custom';
const KOBOLDCPP = 'api_key_koboldcpp';
const VLLM = 'api_key_vllm';
const URL_A = 'http://host-a:5000/v1';
const URL_B = 'http://host-b:5000/v1';
const URL_C = 'http://host-c:5000/v1';

const app = { mainApi: 'textgenerationwebui' };
const oaiSettings = {};
const textgenSettings = {};
const secretState = {};
const endpointProfiles = [{ name: 'None', url: '', secretId: '' }, { name: 'Endpoint A', url: URL_A, secretId: 'ka' }, { name: 'Endpoint B', url: URL_B, secretId: 'kb' }];
// A module mock copies its exports once, so the selection keeps its object and takes the fields of another endpoint profile.
const selectedEndpoint = {};
const listeners = new Map();
const stored = new Map();

const activate = (key, id) => secretState[key].forEach(entry => { entry.active = entry.id === id; });
const clearTypedSecret = jest.fn();
const readSecretState = jest.fn(async () => {});
const rotateSecret = jest.fn();
const writeSecret = jest.fn();
const selectEndpoint = name => Object.assign(selectedEndpoint, endpointProfiles.find(item => item.name === name));

await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    event_types: { CONNECTION_PROFILE_UPDATED: 'connection_profile_updated', SECRET_ROTATED: 'secret_rotated', SECRET_WRITTEN: 'secret_written' },
    eventSource: { on: (name, listener) => listeners.set(name, listener) },
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({ settingsReady: true }));
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: {}, getContext: () => ({ mainApi: app.mainApi }) }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
    custom_endpoint_presets: endpointProfiles,
    getEndpointSecretId: () => selectedEndpoint.url === oaiSettings.custom_url ? selectedEndpoint.secretId : '',
    isCustomConnectionTransition: () => false,
    oai_settings: oaiSettings,
    restoreCustomEndpointPresetSelection: preset => selectEndpoint(preset.name),
    selected_custom_endpoint_preset: selectedEndpoint,
}));
await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    SECRET_KEYS: { CUSTOM, KOBOLDCPP, VLLM },
    clearTypedSecret,
    hasTypedSecret: () => false,
    readSecretState,
    rotateSecret,
    secret_state: secretState,
    writeSecret,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-connection-notices.js', () => ({ notifyNoServerKey: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({
    accountStorage: { getItem: name => stored.get(name) ?? null, setItem: (name, value) => stored.set(name, value) },
}));
await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
    SERVER_INPUTS: { vllm: '#vllm', koboldcpp: '#koboldcpp', ollama: '#ollama' },
    textgen_types: { VLLM: 'vllm', KOBOLDCPP: 'koboldcpp', OLLAMA: 'ollama', OPENROUTER: 'openrouter' },
    textgenerationwebui_settings: textgenSettings,
}));

const { confirmServerKey } = await import('../../../public/scripts/sillybunny-server-keys.js');
const { followProfileCredentials, getRequestConnection } = await import('../../../public/scripts/extensions/connection-manager/profile-server-credentials.js');

function useText(type, serverUrls) {
    app.mainApi = 'textgenerationwebui';
    Object.assign(textgenSettings, { type, server_urls: serverUrls });
}

function useChat(source, settings) {
    app.mainApi = 'openai';
    Object.assign(oaiSettings, { chat_completion_source: source, ...settings });
}

const activeId = key => secretState[key]?.find(entry => entry.active)?.id;
const noticeText = () => toastr.warning.mock.calls.map(([message, title]) => `${title.textContent}: ${[...message.children].map(line => line.textContent).join(' | ')}`);

beforeEach(() => {
    for (const store of [oaiSettings, textgenSettings, secretState]) {
        for (const key of Object.keys(store)) delete store[key];
    }
    for (const key of [CUSTOM, KOBOLDCPP, VLLM]) {
        secretState[key] = [{ id: 'ka', label: 'Key A', value: '*******aaa', active: true }, { id: 'kb', label: 'Key B', value: '*******bbb', active: false }];
    }
    selectEndpoint('None');
    stored.clear();
    rotateSecret.mockImplementation(async (key, id) => activate(key, id));
    writeSecret.mockImplementation(async (key, value, label) => {
        secretState[key].push({ id: 'empty', label, value: '*'.repeat(10) });
        activate(key, 'empty');
        return 'empty';
    });
    let shown = 0;
    globalThis.toastr = { warning: jest.fn(() => ({ shown: ++shown })), clear: jest.fn() };
});

afterEach(() => {
    jest.clearAllMocks();
    delete globalThis.toastr;
});

describe('the key of a profile that brings another server', () => {
    const profile = { id: 'pb', name: 'Server B', 'api-url': URL_B };

    /** Switches to a profile that records a vLLM server and no key. */
    async function switchTo(url) {
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = url;
        const old = { id: url, name: url, 'api-url': url };
        await credentials.dropKey(old);
        credentials.notify(old);
    }

    test('is an empty one when the profile has none, and the stored keys stay', async () => {
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;

        await credentials.dropKey(profile);
        credentials.notify(profile);

        expect(writeSecret).toHaveBeenCalledWith(VLLM, '', 'No key', { allowEmpty: true });
        expect(secretState[VLLM].map(entry => [entry.id, entry.active])).toEqual([['ka', false], ['kb', false], ['empty', true]]);
        expect(clearTypedSecret).toHaveBeenCalledWith(VLLM);
        expect(noticeText()).toEqual(['Connection profile “Server B” is incomplete: It has no API key. Choose one and press Update']);
    });

    test('is the same empty one on the next switch', async () => {
        secretState[VLLM].push({ id: 'empty', label: 'No key', value: '**********', active: false });
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;

        await credentials.dropKey(profile);

        expect(rotateSecret).toHaveBeenCalledWith(VLLM, 'empty', { reconnect: true });
        expect(writeSecret).not.toHaveBeenCalled();
    });

    test('is the one that its server was used with last, also when no status check came before the first switch', async () => {
        useText('vllm', { vllm: URL_A });
        await switchTo(URL_B);
        expect(activeId(VLLM)).toBe('empty');
        toastr.warning.mockClear();

        await switchTo(URL_A);
        expect(activeId(VLLM)).toBe('ka');
        expect(toastr.warning).not.toHaveBeenCalled();

        // The user chooses a key for server B, and does not record it in the profile.
        await switchTo(URL_B);
        activate(VLLM, 'kb');
        confirmServerKey();
        await switchTo(URL_A);
        await switchTo(URL_B);
        expect(activeId(VLLM)).toBe('kb');
    });

    test('is an empty one for another port of the same host, where another server can answer', async () => {
        useText('vllm', { vllm: URL_A });
        await switchTo('http://host-a:6000/v1');

        expect(activeId(VLLM)).toBe('empty');
    });

    test('is not a real key that has the label of the empty one', async () => {
        secretState[VLLM].push({ id: 'real', label: 'No key', value: '*******xyz', active: false });
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;

        await credentials.dropKey(profile);

        expect(activeId(VLLM)).toBe('empty');
    });

    test('is its own when a command made it active, and the user is told when that key was deleted', async () => {
        useText('vllm', { vllm: URL_A });
        const own = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;
        activate(VLLM, 'kb');
        own.noteResult('secret-id', 'kb');
        expect(own.dropKey({ ...profile, 'secret-id': 'kb' })).toBeNull();

        useText('vllm', { vllm: URL_A });
        const deleted = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;
        deleted.noteResult('secret-id', '');
        await deleted.dropKey({ ...profile, 'secret-id': 'gone' });
        deleted.notify({ ...profile, 'secret-id': 'gone' });

        expect(activeId(VLLM)).toBe('empty');
        expect(noticeText()).toEqual(['Connection profile “Server B” is incomplete: Its API key was deleted. Choose another one and press Update']);
    });

    test('fails the switch when its key did not become active, unless the key state was old', async () => {
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;
        credentials.noteResult('secret-id', 'kb');

        await expect(credentials.dropKey({ ...profile, 'secret-id': 'kb' })).rejects.toThrow('secret-id');

        readSecretState.mockImplementationOnce(async () => activate(VLLM, 'kb'));
        await expect(credentials.dropKey({ ...profile, 'secret-id': 'kb' })).resolves.toBeUndefined();
    });

    test('fails the switch when no empty key could be made active', async () => {
        writeSecret.mockImplementation(async () => null);
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;

        await expect(credentials.dropKey(profile)).rejects.toThrow('secret-id');
    });

    test.each([
        ['has the same address', { 'api-url': 'http://host-a:5000/' }, 'http://host-a:5000/'],
        ['leaves the key out on purpose', { exclude: ['secret-id'] }, URL_B],
    ])('stays the active one when the profile %s', (_case, fields, url) => {
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = url;

        expect(credentials.dropKey({ ...profile, ...fields })).toBeNull();
        credentials.notify(profile);

        expect(activeId(VLLM)).toBe('ka');
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('needs no empty key when none is stored, and a key that is only typed goes', () => {
        secretState[VLLM] = null;
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;

        expect(credentials.dropKey(profile)).toBeNull();

        credentials.notify(profile);

        expect(clearTypedSecret).toHaveBeenCalledWith(VLLM);
        expect(writeSecret).not.toHaveBeenCalled();
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('that was deleted is reported also when no other key is stored', () => {
        secretState[VLLM] = null;
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;
        const named = { ...profile, 'secret-id': 'gone' };

        expect(credentials.dropKey(named)).toBeNull();
        credentials.notify(named);

        expect(noticeText()).toEqual(['Connection profile “Server B” is incomplete: Its API key was deleted. Choose another one and press Update']);
        expect(writeSecret).not.toHaveBeenCalled();
    });

    test('of KoboldCpp belongs to the API in use, and to no server when the two APIs differ and neither is in use', async () => {
        const kobold = { ...profile, api: 'koboldcpp-chat' };
        useChat('koboldcpp', { koboldcpp_url: URL_B });
        useText('koboldcpp', { koboldcpp: URL_A });
        const fromText = followProfileCredentials();
        useChat('koboldcpp', { koboldcpp_url: URL_B });
        await fromText.dropKey(kobold);
        expect(activeId(KOBOLDCPP)).toBe('empty');

        activate(KOBOLDCPP, 'ka');
        useText('koboldcpp', { koboldcpp: URL_A });
        const sameServer = followProfileCredentials();
        useChat('koboldcpp', { koboldcpp_url: URL_A });
        expect(sameServer.dropKey({ ...kobold, 'api-url': URL_A })).toBeNull();

        useChat('openrouter', { koboldcpp_url: URL_B });
        const fromOther = followProfileCredentials();
        useChat('koboldcpp', { koboldcpp_url: URL_B });
        await fromOther.dropKey(kobold);
        expect(activeId(KOBOLDCPP)).toBe('empty');

        activate(KOBOLDCPP, 'ka');
        textgenSettings.server_urls.koboldcpp = '';
        useChat('openrouter', {});
        const onlyKnown = followProfileCredentials();
        useChat('koboldcpp', { koboldcpp_url: URL_B });
        expect(onlyKnown.dropKey(kobold)).toBeNull();
    });

    test('of Custom goes with the endpoint profile that names it, and comes from the endpoint profile that the profile selects', async () => {
        selectEndpoint('Endpoint A');
        useChat('custom', { custom_url: URL_A });
        const old = followProfileCredentials();
        oaiSettings.custom_url = URL_B;
        await old.dropKey(profile);
        expect(selectedEndpoint.name).toBe('None');
        expect(activeId(CUSTOM)).toBe('empty');

        useChat('custom', { custom_url: URL_A });
        const named = followProfileCredentials();
        oaiSettings.custom_url = URL_B;
        selectEndpoint('Endpoint B');
        named.noteResult('custom-endpoint-profile', 'Endpoint B');
        expect(named.dropKey(profile)).toBeNull();

        // The profile was saved after another address was typed over the one of its endpoint profile.
        selectEndpoint('None');
        activate(CUSTOM, 'ka');
        useChat('custom', { custom_url: URL_A });
        const typedOver = followProfileCredentials();
        selectEndpoint('Endpoint B');
        activate(CUSTOM, 'kb');
        typedOver.noteResult('custom-endpoint-profile', 'Endpoint B');
        oaiSettings.custom_url = URL_C;
        await typedOver.dropKey(profile);
        expect(activeId(CUSTOM)).toBe('empty');

        // The key of the endpoint profile was deleted, so the active one is still the one of the old server.
        selectEndpoint('None');
        activate(CUSTOM, 'ka');
        useChat('custom', { custom_url: URL_A });
        const deletedKey = followProfileCredentials();
        Object.assign(selectedEndpoint, { name: 'Endpoint B', url: URL_B, secretId: 'gone' });
        deletedKey.noteResult('custom-endpoint-profile', 'Endpoint B');
        oaiSettings.custom_url = URL_B;
        await deletedKey.dropKey(profile);
        expect(activeId(CUSTOM)).toBe('empty');
    });

    test('is left to a managed Custom connection, which names its key in each request', () => {
        useChat('custom', { custom_url: URL_A, custom_provider_state: { active: { provider: null } } });
        const credentials = followProfileCredentials();
        oaiSettings.custom_url = URL_B;

        expect(credentials.dropKey(profile)).toBeNull();
        expect(activeId(CUSTOM)).toBe('ka');
    });
});

describe('the Additional Parameters that a profile does not record', () => {
    const profile = { id: 'pb', name: 'Server B', 'secret-id': 'kb' };
    const HEADERS = 'custom-include-headers';
    const headersOf = letter => `X-Token: ${letter}`;
    const PARAMETERS_OF_A = { [HEADERS]: headersOf('a'), 'custom-include-body': '', 'custom-exclude-body': '- seed' };

    /**
     * Runs the commands of a switch from server A, whose headers are `headersOf('a')`, and gives the value that replaces the headers.
     * @param {object} change Chat Completion settings that the commands set
     * @param {{ preset?: object, fields?: object, act?: (credentials: object) => void }} [options] Preset and more fields of the profile, and what else the commands do
     */
    function replacedHeaders(change, { preset = {}, fields = {}, act = () => {} } = {}) {
        const credentials = followProfileCredentials();
        Object.assign(oaiSettings, change);
        act(credentials);
        const value = credentials.replaceParameter({ ...profile, ...fields }, HEADERS, preset);
        credentials.notify(profile);
        return value;
    }

    beforeEach(() => {
        useChat('custom', { custom_url: URL_A, custom_include_headers: headersOf('a'), custom_include_body: '', custom_exclude_body: '- seed' });
    });

    test('are empty for another server, and the user is told', () => {
        const credentials = followProfileCredentials();
        oaiSettings.custom_url = URL_B;

        expect([HEADERS, 'custom-include-body', 'custom-exclude-body', 'model'].map(command => credentials.replaceParameter(profile, command, {}))).toEqual(['', undefined, '', undefined]);

        credentials.notify(profile);
        expect(noticeText()).toEqual(['Connection profile “Server B” is incomplete: The previous server’s Additional Parameters were not sent. Set them and press Update']);
    });

    test('are the ones that the server was used with last after a switch back, also when an unbound preset stores empty ones', () => {
        expect(replacedHeaders({ custom_url: URL_B })).toBe('');
        Object.assign(oaiSettings, { custom_include_headers: '', custom_exclude_body: '' });
        toastr.warning.mockClear();

        for (const preset of [{}, { custom_include_headers: '' }]) {
            const credentials = followProfileCredentials();
            oaiSettings.custom_url = URL_A;
            expect(Object.keys(PARAMETERS_OF_A).map(command => credentials.replaceParameter(profile, command, preset))).toEqual([headersOf('a'), undefined, '- seed']);
            credentials.notify(profile);
            oaiSettings.custom_url = URL_B;
        }
        expect(toastr.warning).not.toHaveBeenCalled();

        // A bound preset replaces the live value, so an empty one is its own.
        oaiSettings.bind_preset_to_connection = true;
        expect(replacedHeaders({ custom_url: URL_A }, { preset: { custom_include_headers: '' } })).toBeUndefined();
    });

    test('stay empty for a server whose Additional Parameters the user emptied', () => {
        replacedHeaders({ custom_url: URL_B, custom_include_headers: '', custom_exclude_body: '' });
        replacedHeaders({ custom_url: URL_A });
        replacedHeaders({ custom_url: URL_B });

        expect(replacedHeaders({ custom_url: URL_A })).toBeUndefined();
    });

    test('stay for the same server', () => {
        expect(replacedHeaders({ custom_url: 'http://host-a:5000' })).toBeUndefined();
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('are the ones of its preset only when the preset was saved with the same server, or with none', () => {
        const applied = { custom_url: URL_B, custom_include_headers: headersOf('p') };
        const presetOf = url => ({ custom_url: url, custom_include_headers: headersOf('p') });

        expect(replacedHeaders(applied, { preset: presetOf(URL_B) })).toBeUndefined();
        useChat('custom', { custom_url: URL_A, custom_include_headers: headersOf('a') });
        expect(replacedHeaders(applied, { preset: presetOf('') })).toBeUndefined();
        useChat('custom', { custom_url: URL_A, custom_include_headers: headersOf('a') });
        expect(replacedHeaders(applied, { preset: presetOf('http://host-c:5000/v1') })).toBe('');
    });

    test('of the same server come back when a preset of another server replaced them', () => {
        const preset = { custom_url: URL_B, custom_include_headers: headersOf('p') };

        expect(replacedHeaders({ custom_include_headers: headersOf('p') }, { preset })).toBe(headersOf('a'));
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('are not the ones of its preset when the preset is not bound to the connection', () => {
        expect(replacedHeaders({ custom_url: URL_B }, { preset: { custom_url: URL_B, custom_include_headers: headersOf('p') } })).toBe('');
    });

    test('are the ones of the endpoint profile that it selects by name or by key, when that one stores them', () => {
        const byName = credentials => { selectEndpoint('Endpoint B'); credentials.noteResult('custom-endpoint-profile', 'Endpoint B'); };
        const byKey = credentials => { selectEndpoint('Endpoint B'); credentials.noteResult('secret-id', 'kb'); };
        const stored = { custom_url: URL_B, custom_include_headers: headersOf('b') };

        for (const act of [byName, byKey]) {
            selectEndpoint('None');
            useChat('custom', { custom_url: URL_A, custom_include_headers: headersOf('a') });
            endpointProfiles[2].custom_include_headers = headersOf('b');
            expect(replacedHeaders(stored, { act })).toBeUndefined();

            // An endpoint profile that stores none leaves the live ones.
            selectEndpoint('None');
            useChat('custom', { custom_url: URL_A, custom_include_headers: headersOf('a') });
            delete endpointProfiles[2].custom_include_headers;
            delete selectedEndpoint.custom_include_headers;
            expect(replacedHeaders({ custom_url: URL_B }, { act })).toBe('');
        }
    });

    test('are empty for the server of the endpoint profile that stays selected, because the live ones are for another server', () => {
        Object.assign(selectedEndpoint, { name: 'Endpoint B', url: URL_B, custom_include_headers: headersOf('a') });

        expect(replacedHeaders({ custom_url: URL_B })).toBe('');
        for (const field of ['url', 'custom_include_headers']) delete selectedEndpoint[field];
    });

    test('of an old profile that a managed connection resolves follow the same rule, and only the ones of the previous server are reported', () => {
        const resolve = (url, headers) => ({ settings: { custom_url: url, custom_include_headers: headers, custom_include_body: '', custom_exclude_body: '' } });
        const replaced = (resolved, preset) => {
            const credentials = followProfileCredentials();
            credentials.replaceResolvedParameters(resolved, profile, preset);
            credentials.notify(profile);
            return resolved.settings.custom_include_headers;
        };
        const presetOfC = { custom_url: 'http://host-c:5000/v1', custom_include_headers: headersOf('c') };
        oaiSettings.custom_provider_state = { active: { provider: null } };

        expect(replaced(resolve(URL_A, headersOf('c')), presetOfC)).toBe(headersOf('a'));
        oaiSettings.custom_include_headers = '';
        expect(replaced(resolve(URL_A, headersOf('c')), presetOfC)).toBe('');
        expect(toastr.warning).not.toHaveBeenCalled();

        oaiSettings.custom_include_headers = headersOf('a');
        expect(replaced(resolve(URL_B, headersOf('a')), {})).toBe('');
        expect(noticeText()).toHaveLength(1);

        Object.assign(oaiSettings, { custom_url: URL_B, custom_include_headers: '' });
        expect(replaced(resolve(URL_A, ''), {})).toBe(headersOf('a'));
        expect(noticeText()).toHaveLength(1);
    });

    test('go with no notice when the profile records them in one value, which a later command sets', () => {
        expect(replacedHeaders({ custom_url: URL_B }, { fields: { 'additional-parameters': '{"include_headers":"X-Token: b"}' } })).toBe('');
        expect(toastr.warning).not.toHaveBeenCalled();
    });
});

describe('the notice', () => {
    async function switchWithoutKey(profile) {
        useText('vllm', { vllm: URL_A });
        const credentials = followProfileCredentials();
        textgenSettings.server_urls.vllm = URL_B;
        await credentials.dropKey(profile);
        credentials.notify(profile);
    }

    test('shows the name of the profile as text', async () => {
        await switchWithoutKey({ id: 'pb', name: '<img src=x>' });

        const [, title, options] = toastr.warning.mock.calls[0];
        expect(title.childElementCount).toBe(0);
        expect(options).not.toHaveProperty('timeOut');
    });

    test('goes with an Update that records the choice, and not with a new name', async () => {
        const profile = { id: 'pb', name: 'Server B', 'api-url': URL_B };
        const updated = listeners.get('connection_profile_updated');
        await switchWithoutKey(profile);
        toastr.clear.mockClear();

        profile.name = 'New name';
        updated({}, profile);
        expect(toastr.clear).not.toHaveBeenCalled();
        profile['secret-id'] = 'empty';
        updated({}, profile);
        expect(toastr.clear).toHaveBeenCalledTimes(1);
    });

    test('from before a load of the page goes for the same reasons', async () => {
        const { followNotificationStore } = await import('../../../public/scripts/sillybunny-request-errors.js');
        /** An entry that the page found at its start. */
        const find = (id) => {
            const entry = { isFromBefore: true, about: `profile-credentials:${id}`, state: 'listed', texts: () => ({ title: id, text: '' }), kept: {}, dismiss: jest.fn(() => { entry.state = 'gone'; }) };
            return entry;
        };
        const entries = ['pa', 'pb', 'pc'].map(id => ({ entry: find(id) }));
        followNotificationStore({ has: () => true, subscribe: () => {}, entries });
        const states = () => entries.map(({ entry }) => entry.state);
        const updated = listeners.get('connection_profile_updated');
        const before = { id: 'pa', name: 'Server A', 'api-url': URL_A };

        updated(before, { ...before, name: 'New name' });
        expect(states()).toEqual(['listed', 'listed', 'listed']);
        updated(before, { ...before, 'secret-id': 'ka' });
        expect(states()).toEqual(['gone', 'listed', 'listed']);
        followProfileCredentials().notify({ id: 'pb', name: 'Server B' });
        expect(states()).toEqual(['gone', 'listed', 'gone']);
    });

    test('goes when another profile is applied, and stays when the same one is applied again or another apply fails', async () => {
        const profile = { id: 'pb', name: 'Server B', 'api-url': URL_B };
        await switchWithoutKey(profile);
        const { value: shown } = toastr.warning.mock.results[0];
        toastr.clear.mockClear();

        followProfileCredentials().notify(profile);
        followProfileCredentials();
        expect(toastr.clear).not.toHaveBeenCalled();

        followProfileCredentials().notify({ id: 'pa', name: 'Server A' });
        expect(toastr.clear).toHaveBeenCalledWith(shown, { force: true });
    });

    test('of a request without a switch gives way to the one of a switch to the same profile, and stays when another profile is switched to', async () => {
        const profile = { id: 'agent', name: 'Agent server', 'api-url': URL_B };
        useText('vllm', { vllm: URL_A });
        getRequestConnection(profile, { selected: 'textgenerationwebui', type: 'vllm' });
        const { value: requestNotice } = toastr.warning.mock.results[0];

        await switchWithoutKey({ id: 'other', name: 'Other', 'api-url': URL_B });
        expect(toastr.clear).not.toHaveBeenCalledWith(requestNotice, expect.anything());

        activate(VLLM, 'ka');
        await switchWithoutKey(profile);
        expect(toastr.clear).toHaveBeenCalledWith(requestNotice, { force: true });
    });
});

describe('a request that uses a profile without a switch to it', () => {
    const VLLM_API = { selected: 'textgenerationwebui', type: 'vllm' };
    const KOBOLD_API = { selected: 'openai', source: 'koboldcpp' };
    const CUSTOM_API = { selected: 'openai', source: 'custom' };
    const NOTICE = 'A request was sent without an API key. Switch to the profile, choose a key and press Update';

    beforeEach(() => {
        useText('vllm', { vllm: URL_A });
    });

    test('names a key that is not stored when the profile has none for another server, and says so once', () => {
        const profile = { id: 'once', name: 'Server B', 'api-url': URL_B };

        expect(getRequestConnection(profile, VLLM_API)).toEqual({ url: URL_B, secretId: 'no-key', model: undefined, parameters: {} });
        expect(getRequestConnection(profile, VLLM_API).secretId).toBe('no-key');

        expect(secretState[VLLM].some(entry => entry.id === 'no-key')).toBe(false);
        expect(noticeText()).toEqual([`Connection profile “Server B” is incomplete: ${NOTICE}`]);
        expect(activeId(VLLM)).toBe('ka');
    });

    test('goes with the key and the headers that its server was used with last, while another server is in use', () => {
        useChat('koboldcpp', { koboldcpp_url: URL_A, koboldcpp_include_headers: 'X-Token: a' });
        followProfileCredentials();
        useChat('koboldcpp', { koboldcpp_url: URL_B, koboldcpp_include_headers: '' });
        activate(KOBOLDCPP, 'kb');

        expect(getRequestConnection({ id: 'back', name: 'Server A', 'api-url': URL_A }, KOBOLD_API)).toEqual({
            url: URL_A, secretId: 'ka', model: undefined, parameters: { custom_include_headers: 'X-Token: a', custom_include_body: '', custom_exclude_body: '' },
        });
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('names its own key that was deleted, for which the server sends none, and says so', () => {
        expect(getRequestConnection({ id: 'gone', name: 'Server B', 'secret-id': 'gone', 'api-url': URL_B }, VLLM_API).secretId).toBe('gone');
        expect(noticeText()).toEqual([`Connection profile “Server B” is incomplete: ${NOTICE}`]);
    });

    test.each([
        ['its own key', { 'secret-id': 'kb', 'api-url': URL_B }, VLLM_API, 'kb'],
        // The ID goes along, so that a switch while the request is built does not change the key.
        ['the active key for the server in use', { 'api-url': 'http://host-a:5000' }, VLLM_API, 'ka'],
        ['the active key when the profile leaves the key out on purpose', { exclude: ['secret-id'], 'api-url': URL_B }, VLLM_API, 'ka'],
        ['no key ID for a source with one server', {}, { selected: 'openai', source: 'openrouter' }, undefined],
        ['the key of the endpoint profile that it names', { 'custom-endpoint-profile': 'Endpoint B', 'api-url': URL_B }, CUSTOM_API, 'kb'],
    ])('gets %s', (_case, fields, api, secretId) => {
        expect(getRequestConnection({ id: 'p', name: 'P', ...fields }, api).secretId).toBe(secretId);
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('goes with the key, the model and the headers of the endpoint profile to its server when the profile names it and records no URL', () => {
        useChat('custom', { custom_url: URL_A, custom_include_headers: 'X-Token: a' });
        Object.assign(endpointProfiles[2], { model: 'model-b', custom_include_headers: 'X-Token: b' });
        const profile = { id: 'named', name: 'Named', 'custom-endpoint-profile': 'Endpoint B', 'secret-id': 'ka' };

        expect(getRequestConnection(profile, CUSTOM_API)).toEqual({ url: URL_B, secretId: 'kb', model: 'model-b', parameters: { custom_include_body: '', custom_exclude_body: '' } });

        secretState[CUSTOM].splice(1, 1);
        getRequestConnection(profile, CUSTOM_API);
        getRequestConnection(profile, CUSTOM_API);
        expect(noticeText()).toEqual([`Connection profile “Named” is incomplete: ${NOTICE}`]);
        for (const field of ['model', 'custom_include_headers']) delete endpointProfiles[2][field];
    });

    test('gets no key of the endpoint profile that it names when it records another address', () => {
        useChat('custom', { custom_url: URL_A });

        expect(getRequestConnection({ id: 'typed-over', name: 'Typed', 'custom-endpoint-profile': 'Endpoint B', 'api-url': URL_C }, CUSTOM_API)).toMatchObject({ url: URL_C, secretId: 'no-key' });
        expect(noticeText()).toEqual([`Connection profile “Typed” is incomplete: ${NOTICE}`]);
    });

    test('goes to the server of the caller, of the profile, of its bound preset or in use, in this order, and gets the key for that one', () => {
        useChat('custom', { custom_url: URL_A, bind_preset_to_connection: true });
        const preset = { custom_url: URL_B };

        expect(getRequestConnection({ id: 'caller', 'api-url': URL_A }, CUSTOM_API, { url: URL_B, preset })).toMatchObject({ url: URL_B, secretId: 'no-key' });
        expect(getRequestConnection({ id: 'profile', 'api-url': URL_A }, CUSTOM_API, { preset })).toMatchObject({ url: URL_A, secretId: 'ka' });
        expect(getRequestConnection({ id: 'preset' }, CUSTOM_API, { preset })).toMatchObject({ url: URL_B, secretId: 'no-key' });
        expect(getRequestConnection({ id: 'live' }, CUSTOM_API)).toMatchObject({ url: URL_A, secretId: 'ka' });
        oaiSettings.bind_preset_to_connection = false;
        expect(getRequestConnection({ id: 'unbound' }, CUSTOM_API, { preset })).toMatchObject({ url: URL_A, secretId: 'ka' });
    });

    test('takes no headers and body parameters of another server along, neither the live ones nor the ones of its preset', () => {
        useChat('koboldcpp', { koboldcpp_url: URL_A, koboldcpp_include_headers: 'X-Token: a' });
        const profile = { id: 'k', 'secret-id': 'kb', 'api-url': URL_B, 'custom-exclude-body': '- seed', exclude: ['custom-include-body'] };
        const presetOf = url => ({ koboldcpp_url: url, koboldcpp_include_headers: 'X-Token: p' });
        const parameters = (fields, preset) => getRequestConnection({ ...profile, ...fields }, KOBOLD_API, { preset }).parameters;

        expect(parameters({}, null)).toEqual({ custom_include_headers: '' });
        expect(parameters({}, presetOf(URL_B))).toEqual({});
        expect(parameters({}, presetOf(''))).toEqual({});
        expect(parameters({}, presetOf(URL_A))).toEqual({ custom_include_headers: '' });
        expect(parameters({ 'api-url': URL_A }, null)).toEqual({});
        expect(parameters({ 'api-url': URL_A }, presetOf(URL_B))).toEqual({ custom_include_headers: 'X-Token: a' });
    });
});
