/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const secretState = {};
const serverUrls = {};
const oaiSettings = {};
const selectedEndpoint = { name: 'Endpoint A' };
const rotateSecret = jest.fn();
const resolveSecretKey = jest.fn(() => 'api_key_vllm');
const restoreCustomEndpointPresetSelection = jest.fn();
const inputValues = new Map();

await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
    oai_settings: oaiSettings,
    restoreCustomEndpointPresetSelection,
    selected_custom_endpoint_preset: selectedEndpoint,
    settingsToUpdate: {
        custom_url: ['#custom_api_url_text', 'custom_url', false, true],
        koboldcpp_url: ['#koboldcpp_chat_url_text', 'koboldcpp_url', false, true],
    },
}));
await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    SECRET_KEYS: { CUSTOM: 'api_key_custom', KOBOLDCPP: 'api_key_koboldcpp', VLLM: 'api_key_vllm' },
    resolveSecretKey,
    rotateSecret,
    secret_state: secretState,
}));
await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
    SERVER_INPUTS: { vllm: '#vllm_api_url_text', ollama: '#ollama_api_url_text', koboldcpp: '#koboldcpp_api_url_text' },
    textgen_types: { VLLM: 'vllm', OLLAMA: 'ollama', KOBOLDCPP: 'koboldcpp' },
    textgenerationwebui_settings: { server_urls: serverUrls },
}));

const { captureProfileConnection } = await import('../../../public/scripts/extensions/connection-manager/profile-connection-rollback.js');

/**
 * @param {string} key Secret key
 * @param {string} id ID of the value to make active
 */
function activate(key, id) {
    secretState[key] = secretState[key].map(entry => ({ ...entry, active: entry.id === id }));
}

beforeEach(() => {
    for (const key of Object.keys(secretState)) delete secretState[key];
    for (const key of Object.keys(serverUrls)) delete serverUrls[key];
    secretState.api_key_custom = [{ id: 'ka', active: true }, { id: 'kb', active: false }];
    secretState.api_key_vllm = [{ id: 'va', active: true }, { id: 'vb', active: false }];
    secretState.api_key_openai = [{ id: 'oa', active: true }, { id: 'ob', active: false }];
    serverUrls.vllm = 'http://host-a/v1';
    for (const key of Object.keys(oaiSettings)) delete oaiSettings[key];
    Object.assign(oaiSettings, { custom_url: 'http://host-a/v1', koboldcpp_url: 'http://host-a:5001' });
    delete selectedEndpoint.secretId;
    inputValues.clear();
    globalThis.$ = jest.fn(selector => ({ val: value => inputValues.set(selector, value) }));
    rotateSecret.mockReset().mockImplementation(async (key, id) => activate(key, id));
    restoreCustomEndpointPresetSelection.mockClear();
});

afterEach(() => {
    jest.useRealTimers();
    delete globalThis.$;
});

describe('the connection that a profile apply rolls back to', () => {
    test('gets back the key that a profile command rotated, and the server URL of each Text Completion type', async () => {
        const connection = captureProfileConnection();
        connection.noteKeyCommand('custom-endpoint-profile', Promise.resolve('Endpoint B'));
        activate('api_key_custom', 'kb');
        serverUrls.vllm = 'http://host-b/v1';
        serverUrls.ollama = 'http://host-b:11434';

        expect(await connection.restoreKeys()).toBe(true);

        expect(rotateSecret).toHaveBeenCalledWith('api_key_custom', 'ka');
        expect(serverUrls).toEqual({ vllm: 'http://host-a/v1' });
        expect(inputValues).toEqual(new Map([['#vllm_api_url_text', 'http://host-a/v1'], ['#ollama_api_url_text', '']]));
    });

    test('waits for a key command that a superseded apply left running, then rotates its key back', async () => {
        let finish;
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', new Promise(resolve => finish = resolve));

        const restoring = connection.restoreKeys();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(rotateSecret).not.toHaveBeenCalled();

        activate('api_key_vllm', 'vb');
        finish('vb');

        expect(await restoring).toBe(true);
        expect(rotateSecret).toHaveBeenCalledWith('api_key_vllm', 'va');
    });

    test('reports a key that the server keeps changed', async () => {
        rotateSecret.mockImplementation(async () => {});
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', Promise.resolve('vb'));
        activate('api_key_vllm', 'vb');

        expect(await connection.restoreKeys()).toBe(false);
    });

    test('reports a key that had no active value before, as no request can make it inactive again', async () => {
        secretState.api_key_vllm = [{ id: 'vb', active: false }];
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', Promise.resolve('vb'));
        activate('api_key_vllm', 'vb');

        expect(await connection.restoreKeys()).toBe(false);
        expect(rotateSecret).not.toHaveBeenCalled();
    });

    test('reports the key of a command that does not end in time', async () => {
        jest.useFakeTimers();
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', new Promise(() => {}));

        const restoring = connection.restoreKeys();
        await jest.advanceTimersByTimeAsync(10_000);

        expect(await restoring).toBe(false);
        expect(rotateSecret).not.toHaveBeenCalled();
    });

    test('leaves a key alone that no profile command could change', async () => {
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', Promise.resolve('va'));
        activate('api_key_openai', 'ob');

        expect(await connection.restoreKeys()).toBe(true);
        expect(rotateSecret).not.toHaveBeenCalled();
    });

    // The mocked selection is fixed when the module loads, so the browser spec covers a selection that changed.
    test('leaves the Custom endpoint profile alone when it is still selected', () => {
        captureProfileConnection().restoreEndpoint();

        expect(restoreCustomEndpointPresetSelection).not.toHaveBeenCalled();
    });
});

describe('a rollback whose key stays changed', () => {
    async function failToRestore(key) {
        rotateSecret.mockImplementation(async () => {});
        resolveSecretKey.mockReturnValueOnce(key);
        secretState[key] = [{ id: 'xa', active: true }, { id: 'xb', active: false }];
        serverUrls.koboldcpp = 'http://host-a:5001';
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', Promise.resolve('xb'));
        activate(key, 'xb');
        expect(await connection.restoreKeys()).toBe(false);
        inputValues.clear();
        return connection;
    }

    test('clears the Custom URL when no endpoint profile names the key', async () => {
        (await failToRestore('api_key_custom')).clearUnpinnedUrls();

        expect(oaiSettings.custom_url).toBe('');
        expect(inputValues.get('#custom_api_url_text')).toBe('');
    });

    test('keeps the Custom URL when the selected endpoint profile names the key, as each request does', async () => {
        selectedEndpoint.secretId = 'xa';

        (await failToRestore('api_key_custom')).clearUnpinnedUrls();

        expect(oaiSettings.custom_url).toBe('http://host-a/v1');
        expect(inputValues.size).toBe(0);
    });

    test('clears the Chat Completion and the Text Completion URL of a KoboldCpp key', async () => {
        (await failToRestore('api_key_koboldcpp')).clearUnpinnedUrls();

        expect(oaiSettings.koboldcpp_url).toBe('');
        expect(serverUrls).toMatchObject({ koboldcpp: '', vllm: 'http://host-a/v1' });
        expect(oaiSettings.custom_url).toBe('http://host-a/v1');
    });

    test('clears nothing after a rollback whose keys came back', async () => {
        const connection = captureProfileConnection();
        connection.noteKeyCommand('secret-id', Promise.resolve('vb'));
        activate('api_key_vllm', 'vb');
        expect(await connection.restoreKeys()).toBe(true);
        inputValues.clear();

        connection.clearUnpinnedUrls();

        expect(serverUrls.vllm).toBe('http://host-a/v1');
        expect(inputValues.size).toBe(0);
    });
});
