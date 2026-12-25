/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';

// jsdom does not define it, and the archive helper that the adapter's export reuses reads it at load.
globalThis.TextEncoder ??= TextEncoder;
(0, eval)(readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8'));
globalThis.$ = globalThis.window.jQuery;

const scripts = '../../../public/scripts';
const mock = (file, exports) => jest.unstable_mockModule(`${scripts}/${file}`, () => exports);
const t = (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), '');

/** The presets as the app holds them: two kinds that map a name to an index, and two that look a preset up in a list of names. */
const memory = { kobold: [], koboldNames: {}, openai: [], openaiNames: {}, textgen: [], textgenNames: [], instruct: [] };
const oaiSettings = { preset_settings_openai: '' };
const emit = jest.fn(async () => {});
const events = { eventSource: { on: jest.fn(), once: jest.fn(), removeListener: jest.fn(), emit }, event_types: { PRESET_DELETED: 'preset_deleted', PRESET_CHANGED: 'preset_changed' } };
const confirm = jest.fn(async () => true);

await jest.unstable_mockModule('../../../public/lib.js', () => ({ Fuse: class {}, lodash: { isEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b) } }));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    ...events, amount_gen: 100, characters: [], getRequestHeaders: () => ({}), koboldai_setting_names: memory.koboldNames, koboldai_settings: memory.kobold,
    main_api: 'kobold', max_context: 4096, nai_settings: {}, novelai_setting_names: {}, novelai_settings: [], online_status: 'connected',
    saveSettings: jest.fn(async () => {}), saveSettingsDebounced: jest.fn(), this_chid: undefined,
}));
await mock('events.js', events);
await mock('group-chats.js', { groups: [], selected_group: null });
await mock('i18n.js', { t, translate: text => text });
await mock('instruct-mode.js', { instruct_presets: memory.instruct });
await mock('kai-settings.js', { kai_settings: {} });
await mock('nai-settings.js', { convertNovelPreset: preset => preset });
await mock('openai.js', {
    getChatCompletionPreset: () => ({}), getPresetApplicationPromise: () => Promise.resolve(), isCustomConnectionTransition: () => false, oai_settings: oaiSettings,
    openai_setting_names: memory.openaiNames, openai_settings: memory.openai,
});
await mock('popup.js', { POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 }, POPUP_TYPE: { CONFIRM: 2 }, Popup: { show: { confirm } } });
await mock('sillybunny-delete-confirm.js', { confirmVerb: () => ({}) });
await mock('power-user.js', { context_presets: [], getContextSettings: () => ({}), power_user: { instruct: {} } });
await mock('reasoning.js', { reasoning_templates: [] });
await mock('sysprompt.js', { checkForSystemPromptInInstructTemplate: jest.fn(), system_prompts: [] });
await mock('templates.js', { renderTemplateAsync: jest.fn() });
await mock('textgen-settings.js', {
    getTextCompletionPresetSettings: () => ({}), textgenerationwebui_settings: {},
    textgenerationwebui_preset_names: memory.textgenNames, textgenerationwebui_presets: memory.textgen,
});
await mock('utils.js', {
    download: jest.fn(), ensurePlainObject: value => value ?? {}, equalsIgnoreCaseAndAccents: (a, b) => a.toLowerCase() === b.toLowerCase(),
    getSanitizedFilename: async name => name, parseJsonFile: jest.fn(), waitUntilCondition: jest.fn(async () => {}),
});
await mock('slash-commands/SlashCommand.js', { SlashCommand: { fromProps: props => props } });
await mock('slash-commands/SlashCommandArgument.js', { ARGUMENT_TYPE: {}, SlashCommandArgument: { fromProps: props => props } });
await mock('slash-commands/SlashCommandCommonEnumsProvider.js', { enumIcons: {} });
await mock('slash-commands/SlashCommandEnumValue.js', { SlashCommandEnumValue: class {}, enumTypes: {} });
await mock('slash-commands/SlashCommandParser.js', { SlashCommandParser: { addCommandObject: jest.fn() } });

document.body.innerHTML = ['kobold', 'openai', 'textgenerationwebui', 'instruct']
    .map(id => `<select data-preset-manager-for="${id}"></select><button data-preset-manager-delete="${id}"></button>`).join('');
const { getPresetManager, initPresetManager } = await import('../../../public/scripts/preset-manager.js');
const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/presets.js');
await initPresetManager();

const NAMES = ['First', 'Two  spaces', 'Middle', 'Last'];
const KINDS = ['textgenerationwebui', 'instruct', 'kobold', 'openai'];
const selectOf = id => document.querySelector(`select[data-preset-manager-for="${id}"]`);
const optionNames = id => [...selectOf(id).options].map(option => option.textContent);
const chosen = id => selectOf(id).selectedOptions[0]?.textContent;
const valuesInMemory = id => Object.fromEntries(NAMES.map(name => [name, getPresetManager(id).getCompletionPresetByName(name)?.temp]));
const settle = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };

/** The names whose files the server holds, and those that it refuses to delete. It answers 404 for any other name, as the route does. */
let files;
let refused;
let requests;

/** Puts the presets of a kind in memory and in its select, each with its place in the list as its temperature. */
function seed(id, inUse = 'First') {
    const select = selectOf(id);
    select.replaceChildren();
    const named = NAMES.map((name, index) => ({ name, temp: index }));
    if (id === 'instruct') memory.instruct.splice(0, Infinity, ...named);
    if (id === 'textgenerationwebui') {
        memory.textgen.splice(0, Infinity, ...named);
        memory.textgenNames.splice(0, Infinity, ...NAMES);
    }
    for (const [kind, list, names] of [['kobold', memory.kobold, memory.koboldNames], ['openai', memory.openai, memory.openaiNames]]) {
        if (kind !== id) continue;
        list.splice(0, Infinity, ...named);
        for (const name of Object.keys(names)) delete names[name];
        NAMES.forEach((name, index) => { names[name] = index; });
    }
    NAMES.forEach((name, index) => {
        const option = document.createElement('option');
        option.value = getPresetManager(id).isKeyedApi() ? name : String(index);
        option.textContent = name;
        option.selected = name === inUse;
        select.append(option);
    });
}

const deleteAction = id => createAdapter(id).actions.find(action => action.id === 'delete');

beforeEach(() => {
    jest.clearAllMocks();
    files = new Set(NAMES);
    refused = new Set();
    requests = [];
    globalThis.toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn() };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.fetch = jest.fn(async (_url, { body }) => {
        const { name, apiId } = JSON.parse(body);
        requests.push(`${apiId}:${name}`);
        return { ok: !refused.has(name) && files.delete(name) };
    });
});

describe.each(KINDS)('deleting %s presets', id => {
    test('a name with two spaces in a row goes, and every other preset keeps its own values', async () => {
        seed(id);
        const [, item] = await createAdapter(id).list();
        const outcome = await deleteAction(id).run([item.key]);
        expect(requests).toEqual([`${id}:Two  spaces`]);
        expect(outcome).toEqual({ done: ['Two  spaces'], failed: [] });
        expect(valuesInMemory(id)).toEqual({ First: 0, 'Two  spaces': undefined, Middle: 2, Last: 3 });
        expect(optionNames(id)).toEqual(['First', 'Middle', 'Last']);
    });

    test('a name that the list does not hold asks the server nothing and changes nothing', async () => {
        seed(id);
        expect(await getPresetManager(id).deletePreset('Missing')).toBe(false);
        expect(requests).toEqual([]);
        expect(valuesInMemory(id)).toEqual({ First: 0, 'Two  spaces': 1, Middle: 2, Last: 3 });
        expect(optionNames(id)).toEqual(NAMES);
    });

    test('a refused preset keeps its option, its values and its place as the preset in use, and the others go', async () => {
        seed(id, 'Middle');
        refused.add('Middle');
        const changed = jest.fn();
        selectOf(id).addEventListener('change', changed);
        const outcome = await deleteAction(id).run(['Middle', 'Last']);
        selectOf(id).removeEventListener('change', changed);
        expect(outcome).toEqual({ done: ['Last'], failed: ['Middle'] });
        expect(optionNames(id)).toEqual(['First', 'Two  spaces', 'Middle']);
        expect(chosen(id)).toBe('Middle');
        expect(changed).not.toHaveBeenCalled();
        expect(valuesInMemory(id).Middle).toBe(2);
        expect((await createAdapter(id).list()).find(item => item.key === 'Middle')).toMatchObject({ current: true });
    });

    test('the preset in use hands its place to the first preset that is left, with one change event', async () => {
        seed(id, 'Middle');
        const changed = jest.fn();
        selectOf(id).addEventListener('change', changed);
        await deleteAction(id).run(['Middle', 'Last']);
        selectOf(id).removeEventListener('change', changed);
        expect(chosen(id)).toBe('First');
        expect(changed).toHaveBeenCalledTimes(1);
    });

    test('a choice that moved while the server answered stays', async () => {
        seed(id, 'Middle');
        let answer;
        globalThis.fetch.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        const deletion = getPresetManager(id).deletePreset();
        selectOf(id).options[3].selected = true;
        answer({ ok: true });
        expect(await deletion).toBe(true);
        expect(optionNames(id)).toEqual(['First', 'Two  spaces', 'Last']);
        expect(chosen(id)).toBe('Last');
    });
});

describe('the single Delete', () => {
    test.each(['textgenerationwebui', 'kobold'])('of %s keeps a preset that the server refuses, and says so', async id => {
        seed(id, 'Middle');
        refused.add('Middle');
        document.querySelector(`[data-preset-manager-delete="${id}"]`).click();
        await settle();
        expect(requests).toEqual([`${id}:Middle`]);
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Preset was not deleted from server');
        expect(optionNames(id)).toEqual(NAMES);
        expect(chosen(id)).toBe('Middle');
        expect(emit).not.toHaveBeenCalledWith('preset_deleted', expect.anything());
    });

    test('moves on from the deleted preset and announces it', async () => {
        seed('textgenerationwebui', 'Middle');
        document.querySelector('[data-preset-manager-delete="textgenerationwebui"]').click();
        await settle();
        expect(chosen('textgenerationwebui')).toBe('First');
        expect(emit).toHaveBeenCalledWith('preset_deleted', { apiId: 'textgenerationwebui', name: 'Middle' });
    });
});

test('a rename takes the old preset out of the list and keeps the new one in use', async () => {
    seed('textgenerationwebui', 'Middle');
    globalThis.fetch.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ name: 'Renamed' }) }));
    await getPresetManager('textgenerationwebui').renamePreset('Renamed');
    expect(requests).toEqual(['textgenerationwebui:Middle']);
    expect(optionNames('textgenerationwebui')).toEqual(['First', 'Two  spaces', 'Last', 'Renamed']);
    expect(chosen('textgenerationwebui')).toBe('Renamed');
});

describe('the name of the Chat Completion preset in use', () => {
    test('is cleared when no preset is left, as the single Delete does', async () => {
        seed('openai');
        oaiSettings.preset_settings_openai = 'First';
        await deleteAction('openai').run([...NAMES]);
        expect(optionNames('openai')).toEqual([]);
        expect(oaiSettings.preset_settings_openai).toBeNull();
    });

    test('is left to the change handler while a preset remains', async () => {
        seed('openai');
        oaiSettings.preset_settings_openai = 'First';
        await deleteAction('openai').run(['Last']);
        expect(oaiSettings.preset_settings_openai).toBe('First');
    });
});
