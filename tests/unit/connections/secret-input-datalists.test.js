/** @jest-environment jsdom */
/* global globalThis */
import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../../public/lib.js', () => ({ DOMPurify: {}, moment: () => ({ format: () => '' }), sha256: { array: () => [] } }));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    event_types: {},
    eventSource: { emit: jest.fn(async () => {}) },
    getRequestHeaders: () => ({}),
    saveSettings: jest.fn(async () => {}),
    saveSettingsDebounced: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ''}`, ''),
    translate: text => text,
}));
await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ chat_completion_sources: {}, bindCustomCredential: jest.fn(), oai_settings: {} }));
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ callGenericPopup: jest.fn(), Popup: {}, POPUP_RESULT: {}, POPUP_TYPE: {} }));
const replaceDeletedKey = jest.fn();
const finishDeletedKey = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-connection-notices.js', () => ({ finishDeletedKey, replaceDeletedKey, watchServerKeys: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommand.js', () => ({ SlashCommand: {} }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandArgument.js', () => ({ ARGUMENT_TYPE: {}, SlashCommandArgument: {}, SlashCommandNamedArgument: {} }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', () => ({ enumIcons: {} }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandEnumValue.js', () => ({ enumTypes: {}, SlashCommandEnumValue: {} }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandExecutor.js', () => ({ SlashCommandExecutor: {} }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandParser.js', () => ({ SlashCommandParser: {} }));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandScope.js', () => ({ SlashCommandScope: {} }));
await jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({ renderTemplateAsync: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({ textgen_types: {} }));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'default-user' }));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ copyText: jest.fn(), escapeHtml: value => String(value), isTrueBoolean: jest.fn(), uuidv4: jest.fn() }));

const { deleteSecret, hasTypedSecret, readSecretState, rotateSecret, writeSecret } = await import('../../../public/scripts/secrets.js');

// The keys whose only fields are the key rows of Image Generation sources and TTS providers.
const EXTENSION_ONLY_KEYS = ['api_key_stability', 'api_key_bfl', 'api_key_falai', 'api_key_custom_openai_sd', 'api_key_comfy_runpod', 'api_key_fish_audio', 'api_key_azure_tts', 'api_key_elevenlabs', 'api_key_custom_openai_tts', 'volcengine_app_id', 'volcengine_access_key'];
const nativeFetch = globalThis.fetch;

beforeAll(() => {
    new Function(readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8')).call(window);
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ api_key_stability: [{ id: 'qa', value: 'sk-***', label: 'QA', active: true }] }) }));
});

afterAll(() => {
    globalThis.fetch = nativeFetch;
});

test('a secret read warns for a missing Connections field and not for a key row that is not built, and lists the stored keys of a built row', async () => {
    document.body.innerHTML = '<input id="sd_stability_api_key">';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await readSecretState();
    const missing = warn.mock.calls.map(([message]) => String(message).replace('No input elements found for key: ', ''));
    expect(missing).toContain('api_key_openai');
    expect(missing.filter(key => EXTENSION_ONLY_KEYS.includes(key))).toEqual([]);
    const field = document.getElementById('sd_stability_api_key');
    expect(field.getAttribute('list')).toBe('api_key_stability_datalist');
    expect(document.querySelector('#api_key_stability_datalist option')?.value).toBe('qa');
    warn.mockRestore();
});

test('choosing another stored key drops a key that is typed and not saved before the reconnect can save it', async () => {
    document.body.innerHTML = '<select id="main_api"></select><input id="api_key_custom" value="typed for the old server"><input id="api_key_openai" value="typed">';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const typedAtReconnect = [];
    $('#main_api').on('change', () => typedAtReconnect.push(document.getElementById('api_key_custom').value));

    await rotateSecret('api_key_custom', 'kb');

    expect(typedAtReconnect).toEqual(['']);
    expect(document.getElementById('api_key_openai').value).toBe('typed');
    warn.mockRestore();
});

test('a server change that brings its key starts no reconnect and keeps a key that is typed for the new server', async () => {
    document.body.innerHTML = '<select id="main_api"></select><input id="api_key_custom" value="typed for the new server">';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const reconnect = jest.fn();
    $('#main_api').on('change', reconnect);

    await rotateSecret('api_key_custom', 'kb', { reconnect: false });
    await writeSecret('api_key_custom', '', 'No key', { allowEmpty: true });

    expect(hasTypedSecret('api_key_custom')).toBe(true);
    expect(reconnect).not.toHaveBeenCalled();
    warn.mockRestore();
});

test('a delete waits until the active key is replaced, and does not happen when it could not be', async () => {
    document.body.innerHTML = '<select id="main_api"></select>';
    for (const method of ['warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
    const deletes = () => globalThis.fetch.mock.calls.filter(([url]) => url === '/api/secrets/delete').map(([, options]) => JSON.parse(options.body));

    replaceDeletedKey.mockResolvedValueOnce('active');
    finishDeletedKey.mockClear();
    await deleteSecret('api_key_custom');
    expect(deletes()).toEqual([{ key: 'api_key_custom', id: 'active' }]);
    expect(finishDeletedKey).toHaveBeenCalledWith('api_key_custom', 'active');

    replaceDeletedKey.mockRejectedValueOnce(new Error('no answer'));
    finishDeletedKey.mockClear();
    await deleteSecret('api_key_custom', 'active');
    expect(deletes()).toHaveLength(1);
    expect(finishDeletedKey).not.toHaveBeenCalled();
    jest.restoreAllMocks();
});

test('a delete that the server rejects leaves the endpoint profile binding and the connection alone', async () => {
    document.body.innerHTML = '<select id="main_api"></select>';
    for (const method of ['warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
    const changes = [];
    $('#main_api').on('change', () => changes.push('change'));
    globalThis.fetch.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    replaceDeletedKey.mockResolvedValueOnce('active');
    finishDeletedKey.mockClear();

    await deleteSecret('api_key_custom');

    expect(finishDeletedKey).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
    jest.restoreAllMocks();
});
