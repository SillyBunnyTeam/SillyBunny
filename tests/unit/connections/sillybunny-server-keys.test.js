/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const CUSTOM = 'api_key_custom';
const KOBOLDCPP = 'api_key_koboldcpp';
const VLLM = 'api_key_vllm';
const URL_A = 'https://cloud.example/v1';
const URL_B = 'http://192.168.1.20:8000';
const URL_C = 'http://192.168.1.30:8000';

const app = { mainApi: 'textgenerationwebui', inTransition: false };
const oaiSettings = {};
const textgenSettings = {};
const secretState = {};
const endpointProfiles = [];
/** A module mock copies its exports once, so the selected endpoint profile keeps its object. */
const selectedEndpoint = {};
/** The key that requests name for the selected endpoint profile, an empty string at another address. */
const getEndpointSecretId = jest.fn();
const listeners = new Map();
/** The settings of the account, which outlive a reload of the page. */
const account = new Map();

const activate = (key, id) => secretState[key].forEach(entry => { entry.active = entry.id === id; });
const activeId = key => secretState[key]?.find(entry => entry.active)?.id;
const clearTypedSecret = jest.fn();
const hasTypedSecret = jest.fn();
const rotateSecret = jest.fn();
const writeSecret = jest.fn();
const notifyNoServerKey = jest.fn();
const click = jest.fn();

const pub = file => `../../../public/scripts/${file}`;
await jest.unstable_mockModule(pub('events.js'), () => ({
    event_types: { SECRET_ROTATED: 'secret_rotated', SECRET_WRITTEN: 'secret_written' },
    eventSource: { on: (name, listener) => listeners.set(name, listener) },
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({ settingsReady: true }));
await jest.unstable_mockModule(pub('extensions.js'), () => ({ getContext: () => ({ mainApi: app.mainApi }) }));
await jest.unstable_mockModule(pub('openai.js'), () => ({
    custom_endpoint_presets: endpointProfiles,
    getEndpointSecretId,
    isCustomConnectionTransition: () => app.inTransition,
    oai_settings: oaiSettings,
    selected_custom_endpoint_preset: selectedEndpoint,
}));
await jest.unstable_mockModule(pub('secrets.js'), () => ({
    SECRET_KEYS: { CUSTOM, KOBOLDCPP, VLLM, AZURE_OPENAI: 'api_key_azure_openai' },
    clearTypedSecret,
    hasTypedSecret,
    rotateSecret,
    secret_state: secretState,
    writeSecret,
}));
await jest.unstable_mockModule(pub('sillybunny-connection-notices.js'), () => ({ notifyNoServerKey }));
await jest.unstable_mockModule(pub('textgen-settings.js'), () => ({
    SERVER_INPUTS: { vllm: '#vllm', koboldcpp: '#koboldcpp', ollama: '#ollama' },
    textgen_types: { VLLM: 'vllm', KOBOLDCPP: 'koboldcpp', OLLAMA: 'ollama', OPENROUTER: 'openrouter' },
    textgenerationwebui_settings: textgenSettings,
}));
await jest.unstable_mockModule(pub('util/AccountStorage.js'), () => ({
    accountStorage: { getItem: name => account.get(name) ?? null, setItem: (name, value) => account.set(name, value) },
}));

let serverKeys;
let prepareConnection;

/** Loads the module as a start of the page does. What is only in memory is lost. */
async function reload() {
    jest.resetModules();
    serverKeys = await import('../../../public/scripts/sillybunny-server-keys.js');
    const state = await import('../../../public/scripts/sillybunny-connection-state.js');
    prepareConnection = state.prepareConnection;
    state.guardConnection({ prepare: () => serverKeys.settleServerKey(), cancelRunning: jest.fn(), finish: jest.fn() });
}

function useText(type, url) {
    app.mainApi = 'textgenerationwebui';
    textgenSettings.type = type;
    textgenSettings.server_urls = { ...textgenSettings.server_urls, [type]: url };
}

function useChat(source, settings) {
    app.mainApi = 'openai';
    Object.assign(oaiSettings, { chat_completion_source: source, ...settings });
}

/** Sets the vLLM server and gives its key, as each status check does. */
async function connectTo(url) {
    useText('vllm', url);
    await prepareConnection();
    return activeId(VLLM);
}

/** @returns {string[]} The server and the button of each notice so far */
const notices = () => notifyNoServerKey.mock.calls.map(([{ server, isDeleted, previousKey }]) => `${server}: ${isDeleted ? 'deleted' : 'new'}, ${previousKey ?? 'no button'}`);
const closeOf = index => notifyNoServerKey.mock.results[index].value;

beforeEach(async () => {
    for (const store of [oaiSettings, textgenSettings, secretState, selectedEndpoint]) {
        for (const key of Object.keys(store)) delete store[key];
    }
    for (const key of [CUSTOM, KOBOLDCPP, VLLM]) {
        secretState[key] = [{ id: 'ka', label: 'Cloud key', value: '*******aaa', active: true }, { id: 'kb', label: 'Home key', value: '*******bbb', active: false }];
    }
    endpointProfiles.length = 0;
    account.clear();
    app.inTransition = false;
    // As in the app, both wait for the answer of the server first, and for the listeners of their event last.
    rotateSecret.mockImplementation(async (key, id) => {
        await Promise.resolve();
        activate(key, id);
        await listeners.get('secret_rotated')(key);
    });
    writeSecret.mockImplementation(async (key, value, label) => {
        await Promise.resolve();
        const id = `empty-${secretState[key].length}`;
        secretState[key].push({ id, label, value: '*'.repeat(10) });
        activate(key, id);
        await listeners.get('secret_written')(key);
        return id;
    });
    notifyNoServerKey.mockImplementation(() => jest.fn());
    hasTypedSecret.mockReturnValue(false);
    getEndpointSecretId.mockReturnValue('');
    globalThis.$ = jest.fn(selector => ({ trigger: event => click(selector, event) }));
    await reload();
});

afterEach(() => {
    jest.clearAllMocks();
    delete globalThis.$;
});

describe('the key of a server that replaces another one', () => {
    test('is none for a new server, and its own again for a known one', async () => {
        expect(await connectTo(URL_A)).toBe('ka');

        expect(await connectTo(URL_B)).toBe('empty-2');
        expect(secretState[VLLM].map(({ id, label }) => `${id} ${label}`)).toEqual(['ka Cloud key', 'kb Home key', 'empty-2 No key']);
        expect(notices()).toEqual(['192.168.1.20:8000: new, Cloud key']);

        expect(await connectTo(URL_A)).toBe('ka');
        expect(closeOf(0)).toHaveBeenCalled();
        // The user was told about server B, so nothing is new there.
        expect(await connectTo(URL_B)).toBe('empty-2');
        expect(writeSecret).toHaveBeenCalledTimes(1);
        expect(notifyNoServerKey).toHaveBeenCalledTimes(1);
    });

    test('changes without a reconnect, which would drop a typed key', async () => {
        await connectTo(URL_A);
        await connectTo(URL_B);
        await connectTo(URL_A);

        expect(rotateSecret).toHaveBeenCalledWith(VLLM, 'ka', { reconnect: false });
        expect(clearTypedSecret).not.toHaveBeenCalled();
    });

    test('is one that the user chose for it, with no notice when it was typed or picked before the check', async () => {
        await connectTo(URL_A);
        activate(VLLM, 'kb');
        expect(await connectTo(URL_B)).toBe('kb');

        expect(await connectTo(URL_A)).toBe('ka');
        expect(await connectTo(URL_B)).toBe('kb');
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });

    test('can be the key of the other server, which then stays with both', async () => {
        await connectTo(URL_A);
        await connectTo(URL_B);

        await notifyNoServerKey.mock.calls[0][0].onUse();
        expect(click.mock.calls).toEqual([['#api_button_textgenerationwebui', 'click']]);
        // The click asks for a check, and the check for the key.
        expect(await connectTo(URL_B)).toBe('ka');

        expect(closeOf(0)).toHaveBeenCalled();
        expect(await connectTo(URL_A)).toBe('ka');
        expect(await connectTo(URL_B)).toBe('ka');
        expect(await connectTo(URL_C)).toBe('empty-2');
    });

    test('does not come from a notice that is on its way out after the next server change', async () => {
        await connectTo(URL_A);
        await connectTo(URL_B);
        await connectTo(URL_C);

        await notifyNoServerKey.mock.calls[0][0].onUse();

        expect(activeId(VLLM)).toBe('empty-2');
        expect(click).not.toHaveBeenCalled();
    });

    test('comes from the notice after a reload of the page too, for as long as the connection goes to that server without a key', async () => {
        await connectTo(URL_A);
        await connectTo(URL_B);
        const [[{ about, values }]] = notifyNoServerKey.mock.calls;
        expect([about, values]).toEqual([`server-key:${VLLM}`, { key: VLLM, url: URL_B, id: 'ka' }]);
        await reload();

        const { run, holds } = serverKeys.createServerKeyAction(values);
        await connectTo(URL_C);
        expect(holds()).toBe(false);
        await run();
        expect(activeId(VLLM)).toBe('empty-2');

        await connectTo(URL_B);
        expect(holds()).toBe(true);
        await run();
        expect(activeId(VLLM)).toBe('ka');
        expect(click.mock.calls).toEqual([['#api_button_textgenerationwebui', 'click']]);
        expect(holds()).toBe(false);
    });

    test('is none for another path of the same host, where another server can answer', async () => {
        await connectTo('https://gateway.example/openai/v1');

        expect(await connectTo('https://gateway.example/anthropic/v1')).toBe('empty-2');
        expect(await connectTo('https://gateway.example:8443/openai')).toBe('ka');
    });

    test.each([
        ['another port', 'http://192.168.1.20:8001'],
        ['/v1 at the end', 'http://192.168.1.20:8000/v1/'],
        ['https', 'https://192.168.1.20:8000'],
    ])('stays with %s', async (_case, url) => {
        await connectTo(URL_B);

        useText('vllm', url);
        expect(serverKeys.settleServerKey()).toBeNull();
        expect(activeId(VLLM)).toBe('ka');
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });

    test('stays when the user writes localhost for 127.0.0.1', async () => {
        await connectTo('http://localhost:8000');

        expect(await connectTo('http://127.0.0.1:8001')).toBe('ka');
    });

    test('is the one of its own address when another port of the host has another key', async () => {
        await connectTo('http://127.0.0.1:8000');
        activate(VLLM, 'kb');
        await connectTo('http://127.0.0.1:3000');

        expect(await connectTo('http://127.0.0.1:8000')).toBe('ka');
        expect(await connectTo('http://127.0.0.1:3000')).toBe('kb');
        expect(await connectTo('http://127.0.0.1:9000')).toBe('kb');
    });

    test('is none after a reload that comes before the user leaves the address field', async () => {
        await connectTo(URL_A);
        useText('vllm', URL_B);

        await reload();
        await prepareConnection();

        expect(activeId(VLLM)).toBe('empty-2');
        expect(notices()).toEqual(['192.168.1.20:8000: new, Cloud key']);
    });

    test('is the remembered one at a start with an active key that no server is known for', async () => {
        await connectTo(URL_A);
        // Another device used its own key with its own server, and the settings of this one came back.
        secretState[VLLM].push({ id: 'other', label: 'Other device', value: '*******ccc', active: false });
        activate(VLLM, 'other');
        await reload();

        expect(await connectTo(URL_A)).toBe('ka');
    });

    test('is one that was added just before the page closed, with no check in between', async () => {
        await connectTo(URL_A);
        secretState[VLLM].push({ id: 'added', label: 'Added key', value: '*******ddd', active: false });
        activate(VLLM, 'added');
        listeners.get('secret_written')(VLLM);
        await reload();

        expect(await connectTo(URL_A)).toBe('added');
    });

    test('is the active one on the first start, when nothing is remembered, and an empty one is told once', async () => {
        expect(await connectTo(URL_A)).toBe('ka');
        expect(notifyNoServerKey).not.toHaveBeenCalled();

        account.clear();
        secretState[VLLM].push({ id: 'empty', label: 'No key', value: '**********', active: false });
        activate(VLLM, 'empty');
        await reload();

        expect(await connectTo(URL_B)).toBe('empty');
        expect(await connectTo(URL_B)).toBe('empty');
        expect(notices()).toEqual(['192.168.1.20:8000: new, no button']);
    });

    test('shows no notice while a key is typed for it, and shows it when the typed key is not saved after all', async () => {
        await connectTo(URL_A);
        hasTypedSecret.mockReturnValue(true);
        expect(await connectTo(URL_B)).toBe('empty-2');
        expect(notifyNoServerKey).not.toHaveBeenCalled();

        hasTypedSecret.mockReturnValue(false);
        await connectTo(URL_B);
        expect(notices()).toEqual(['192.168.1.20:8000: new, Cloud key']);
    });

    test('is not taken for changed when it could not become active', async () => {
        await connectTo(URL_A);
        writeSecret.mockImplementation(async () => null);
        useText('vllm', URL_B);

        await expect(serverKeys.settleServerKey()).rejects.toThrow('did not become active');
        expect(notifyNoServerKey).not.toHaveBeenCalled();

        writeSecret.mockImplementation(async (key, _value, label) => {
            secretState[key].push({ id: 'late', label, value: '**********' });
            activate(key, 'late');
        });
        expect(await connectTo(URL_B)).toBe('late');
    });

    test('of KoboldCpp follows a switch between its two APIs', async () => {
        useChat('koboldcpp', { koboldcpp_url: URL_A });
        await prepareConnection();

        useText('koboldcpp', URL_B);
        await prepareConnection();
        expect(activeId(KOBOLDCPP)).toBe('empty-2');

        useChat('koboldcpp', {});
        await prepareConnection();
        expect(activeId(KOBOLDCPP)).toBe('ka');
    });

    test.each([
        ['a source with one server', () => useText('openrouter', undefined)],
        ['a source without stored keys', () => { useText('vllm', URL_B); secretState[VLLM] = null; }],
        ['an address that no request can use', () => useText('vllm', '192.168.1.20:8000')],
        ['a managed Custom connection, which names its key', () => useChat('custom', { custom_url: URL_B, custom_provider_state: { active: {} } })],
        ['a connection that a profile is restoring', () => { useChat('custom', { custom_url: URL_B }); app.inTransition = true; }],
    ])('is left alone for %s', async (_case, use) => {
        await connectTo(URL_A);
        useChat('custom', { custom_url: URL_A });
        await prepareConnection();
        use();

        expect(serverKeys.settleServerKey()).toBeNull();
        expect([activeId(CUSTOM), activeId(VLLM) ?? 'ka']).toEqual(['ka', 'ka']);
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });

    test('a check is started for the two APIs that have such servers only', () => {
        for (const mainApi of ['openai', 'textgenerationwebui', 'kobold', 'novel']) {
            app.mainApi = mainApi;
            serverKeys.startStatusCheck();
        }

        expect(click.mock.calls.map(([button]) => button)).toEqual(['#api_button_openai', '#api_button_textgenerationwebui']);
    });

    test('a pick in the key list closes the notice, also when no check follows', async () => {
        await connectTo(URL_A);
        await connectTo(URL_B);
        // The answer is not awaited, because the change of a key waits for the listeners of its event.
        expect(listeners.get('secret_rotated')(VLLM)).toBeUndefined();
        expect(closeOf(0)).not.toHaveBeenCalled();

        activate(VLLM, 'kb');
        listeners.get('secret_rotated')(VLLM);
        expect(closeOf(0)).toHaveBeenCalledTimes(1);
    });
});

describe('the key of a Custom server with an endpoint profile', () => {
    beforeEach(() => {
        const profiles = [{ name: 'Cloud', url: URL_A, secretId: 'ka' }, { name: 'Home', url: URL_B, secretId: 'kb' }];
        endpointProfiles.push({ name: 'None', url: '', secretId: '' }, ...profiles);
        getEndpointSecretId.mockImplementation(() => oaiSettings.custom_url === URL_A ? profiles[0].secretId : '');
        useChat('custom', { custom_url: URL_A });
    });

    async function typeUrl(url) {
        oaiSettings.custom_url = url;
        await prepareConnection();
        return activeId(CUSTOM);
    }

    test('is none when a new address is typed over the one of the profile, also as the first change ever', async () => {
        expect(await typeUrl(URL_C)).toBe('empty-2');
        expect(notices()).toEqual(['192.168.1.30:8000: new, Cloud key']);
    });

    test('is the active one on the first start, also when an endpoint profile has another key for the same server', async () => {
        getEndpointSecretId.mockReturnValue('');
        secretState[CUSTOM].push({ id: 'private', label: 'Private account', value: '*******eee', active: false });
        activate(CUSTOM, 'private');

        expect(await typeUrl(URL_A)).toBe('private');
    });

    test('is the one of the endpoint profile that has the typed address', async () => {
        expect(await typeUrl(URL_B)).toBe('kb');
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });

    test('is the one of the selected profile at its address, because a request that names no key gets the active one', async () => {
        // At a start, the address of the profile replaces another one that was typed over it, and the active key is for that one.
        activate(CUSTOM, 'kb');

        expect(await typeUrl(URL_A)).toBe('ka');
        expect(await typeUrl(URL_C)).toBe('empty-2');
        expect(await typeUrl(URL_A)).toBe('ka');
    });

    test('is the one that the selected profile names, also when its address was used with another key without the profile', async () => {
        const nameKey = getEndpointSecretId.getMockImplementation();
        getEndpointSecretId.mockImplementation(() => '');
        await typeUrl(URL_A);
        await rotateSecret(CUSTOM, 'kb');
        await typeUrl(URL_C);

        getEndpointSecretId.mockImplementation(nameKey);
        expect(await typeUrl(URL_A)).toBe('ka');
    });

    test('stays the one that the user picks at the address of the selected profile, and does not go to the next address', async () => {
        await typeUrl(URL_A);
        await rotateSecret(CUSTOM, 'kb');

        expect(await typeUrl(URL_A)).toBe('kb');
        await reload();
        expect(await typeUrl(URL_A)).toBe('kb');
        expect(await typeUrl(URL_C)).toBe('empty-2');
    });

    test('is none when the profile still names a key that was deleted while another server was in use, until the user chooses one', async () => {
        endpointProfiles[1].secretId = 'deleted';
        activate(CUSTOM, 'kb');

        expect(await typeUrl(URL_A)).toBe('empty-2');
        expect(notices()).toEqual(['cloud.example: deleted, no button']);
        expect(getEndpointSecretId()).toBe('');

        await rotateSecret(CUSTOM, 'ka');
        expect(await typeUrl(URL_A)).toBe('ka');
    });

    test('is the empty one after the user saves the new address without a key, and the notice stays', async () => {
        await typeUrl(URL_C);

        getEndpointSecretId.mockReturnValue('empty-2');
        expect(await typeUrl(URL_C)).toBe('empty-2');
        expect(closeOf(0)).not.toHaveBeenCalled();
        expect(notifyNoServerKey).toHaveBeenCalledTimes(1);
    });

    test('replaces the empty one that the selected profile names when the user chooses it, and closes the notice', async () => {
        await typeUrl(URL_C);
        Object.assign(selectedEndpoint, { name: 'Cloud', url: URL_C, secretId: 'empty-2' });
        getEndpointSecretId.mockImplementation(() => selectedEndpoint.secretId);

        await notifyNoServerKey.mock.calls[0][0].onUse();

        expect(selectedEndpoint.secretId).toBe('ka');
        expect(closeOf(0)).toHaveBeenCalledTimes(1);
        await reload();
        expect(await typeUrl(URL_C)).toBe('ka');
    });

    test('is not taken over by the selected profile that names a key of its own', async () => {
        await typeUrl(URL_A);
        Object.assign(selectedEndpoint, { name: 'Cloud', url: URL_A, secretId: 'ka' });
        await rotateSecret(CUSTOM, 'kb');

        expect(await typeUrl(URL_A)).toBe('kb');
        expect(selectedEndpoint.secretId).toBe('ka');
    });

    test('is none after it was deleted, until the user chooses one', async () => {
        await typeUrl(URL_A);

        await expect(serverKeys.replaceDeletedKey(CUSTOM, 'ka')).resolves.toBe('ka');
        expect(endpointProfiles[1].secretId).toBe('ka');
        secretState[CUSTOM].shift();
        serverKeys.finishDeletedKey(CUSTOM, 'ka');
        expect(activeId(CUSTOM)).toBe('empty-2');
        expect(notices()).toEqual(['cloud.example: deleted, no button']);
        // The profile names no key any more, so its requests take the one that is chosen now.
        expect(getEndpointSecretId()).toBe('');

        await rotateSecret(CUSTOM, 'kb');
        expect(await typeUrl(URL_A)).toBe('kb');
    });

    test('keeps the endpoint binding when its replacement key cannot become active', async () => {
        endpointProfiles[1].secretId = 'ka';
        writeSecret.mockImplementation(async () => null);

        await expect(serverKeys.replaceDeletedKey(CUSTOM, 'ka')).rejects.toThrow('did not become active');

        expect(endpointProfiles[1].secretId).toBe('ka');
    });

    test('keeps a deleted endpoint binding when its replacement key cannot become active', async () => {
        await typeUrl(URL_A);
        writeSecret.mockImplementation(async () => null);

        await expect(serverKeys.replaceDeletedKey(CUSTOM, 'ka')).rejects.toThrow('did not become active');

        expect(endpointProfiles[1].secretId).toBe('ka');
    });

    test('is the one that the user picked there when the one of the profile is deleted', async () => {
        await typeUrl(URL_A);
        await rotateSecret(CUSTOM, 'kb');

        await serverKeys.replaceDeletedKey(CUSTOM, 'ka');
        expect(endpointProfiles[1].secretId).toBe('ka');
        secretState[CUSTOM].shift();
        serverKeys.finishDeletedKey(CUSTOM, 'ka');

        expect(await typeUrl(URL_A)).toBe('kb');
        expect(getEndpointSecretId()).toBe('');
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });
});

describe('the delete of the active key', () => {
    test('makes no key active that was not used with the server, and says so', async () => {
        await connectTo(URL_A);

        await expect(serverKeys.replaceDeletedKey(VLLM, 'ka')).resolves.toBe('ka');
        serverKeys.finishDeletedKey(VLLM, 'ka');

        expect(activeId(VLLM)).toBe('empty-2');
        expect(notices()).toEqual(['cloud.example: deleted, no button']);
        // The check after the delete keeps the notice, and does not show another one.
        secretState[VLLM].shift();
        expect(serverKeys.settleServerKey()).toBeNull();
        expect(notifyNoServerKey).toHaveBeenCalledTimes(1);
        expect(closeOf(0)).not.toHaveBeenCalled();
    });

    test('does not bring the deleted key back when its server was not checked in this session', async () => {
        await connectTo(URL_A);
        await reload();

        await serverKeys.replaceDeletedKey(VLLM, 'ka');

        expect(activeId(VLLM)).toBe('empty-2');
    });

    test('brings back another key of the same server, and names the deleted one for a delete without an ID', async () => {
        await connectTo(URL_A);
        activate(VLLM, 'kb');
        await connectTo(URL_A);

        await expect(serverKeys.replaceDeletedKey(VLLM)).resolves.toBe('kb');

        expect(activeId(VLLM)).toBe('ka');
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });

    test('replaces an empty key that is deleted by another empty one', async () => {
        await connectTo(URL_A);
        await connectTo(URL_B);

        await serverKeys.replaceDeletedKey(VLLM, 'empty-2');

        expect(activeId(VLLM)).toBe('empty-3');
    });

    test('of a source that is not in use tells nothing until its server is used', async () => {
        await connectTo(URL_A);
        useChat('custom', { custom_url: URL_A });

        await serverKeys.replaceDeletedKey(VLLM, 'ka');
        secretState[VLLM].shift();
        expect(activeId(VLLM)).toBe('empty-2');
        expect(notifyNoServerKey).not.toHaveBeenCalled();

        await connectTo(URL_A);
        expect(notices()).toEqual(['cloud.example: new, no button']);
    });

    test('makes no key active when the source has no server, because the one that is typed next can be any', async () => {
        await connectTo(URL_B);
        activate(VLLM, 'kb');
        await connectTo(URL_A);
        useText('vllm', '');

        await serverKeys.replaceDeletedKey(VLLM, 'kb');
        secretState[VLLM].splice(1, 1);

        expect(activeId(VLLM)).toBe('empty-2');
        expect(notifyNoServerKey).not.toHaveBeenCalled();
        expect(await connectTo(URL_A)).toBe('empty-2');
        expect(await connectTo(URL_B)).toBe('ka');
    });

    test.each([
        ['another key is deleted', () => 'kb'],
        ['no other key is stored', () => { secretState[VLLM].pop(); return 'ka'; }],
    ])('is left to the server when %s', async (_case, prepare) => {
        await connectTo(URL_A);
        const id = prepare();

        await expect(serverKeys.replaceDeletedKey(VLLM, id)).resolves.toBe(id);
        expect(activeId(VLLM)).toBe('ka');
    });

    test('of the only key tells nothing when the source has no server, and does not fail', async () => {
        useText('vllm', '');
        secretState[VLLM] = null;

        expect(() => serverKeys.finishDeletedKey(VLLM, 'ka')).not.toThrow();
        expect(notifyNoServerKey).not.toHaveBeenCalled();
    });

    test('is stopped when no other key could be made active, because the server would send the next one', async () => {
        await connectTo(URL_A);
        writeSecret.mockImplementation(async () => null);

        await expect(serverKeys.replaceDeletedKey(VLLM, 'ka')).rejects.toThrow('did not become active');
    });
});
