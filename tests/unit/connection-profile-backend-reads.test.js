/** @jest-environment jsdom */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';

import { getProfileDirtyCommands } from '../../public/scripts/extensions/connection-manager/profile-change-model.js';
import { getInputOptionsFromSelect } from '../../public/scripts/sillybunny-model-options.js';
import { importConnectionManagerModule } from '../util/connection-manager-harness.js';
import { loadDeclarations, readClientModule } from '../util/load-declarations.js';

const indexHtml = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');

/**
 * Backends whose own form holds a model control that `/model` does not read, so a profile for them records no model and
 * Update never marks a model change. Each one is listed on purpose: the test fails when `/model` starts to read one, so
 * the entry has to leave this list then.
 */
const MODEL_CONTROL_NOT_READ = {
    'openai:azure_openai': 'azure_openai_model',
    'openai:gemini_interactions': 'makersuite_model_id',
    'openai:koboldcpp': 'koboldcpp_chat_model',
    'textgenerationwebui:koboldcpp': 'koboldcpp_model',
};

/** Chat Completion sources that show the form of another source (`$('[data-source]').each()` in `public/scripts/openai.js`). */
const SHOWS_FORM_OF = { openai_responses: 'openai', gemini_interactions: 'makersuite' };

/** @returns {string[]} The names that the form around a model control is shown for */
function listFormNames(control, mainApi) {
    const attribute = mainApi === 'openai' ? 'data-source' : 'data-tg-type';
    return control.closest(`[${attribute}]`)?.getAttribute(attribute)?.split(',').map(name => name.trim()) ?? [];
}

/** Backends that have no model control in their form at all. */
const NO_MODEL_CONTROL = new Set(['kobold', 'textgenerationwebui:huggingface']);

/** Text Completion types that have no server URL field because the host is fixed. */
const FIXED_HOST_TYPES = new Set(['togetherai', 'infermaticai', 'dreamgen', 'openrouter', 'mancer', 'featherless']);

/** Runs the real declarations of the slash command module, the enums and the table of `/model` in a vm context. */
function loadModelReadContext() {
    const live = { main_api: 'openai', oai_settings: {}, textgenerationwebui_settings: {} };
    const page = new DOMParser().parseFromString(indexHtml, 'text/html');
    const context = vm.createContext({
        console,
        document: page,
        HTMLSelectElement: window.HTMLSelectElement,
        HTMLInputElement: window.HTMLInputElement,
        HTMLDataListElement: window.HTMLDataListElement,
        Option: window.Option,
        getInputOptionsFromSelect,
        Fuse: class { search() { return []; } },
        $: () => ({ trigger() {}, val() {} }),
        toastr: { info: jest.fn(), warning: jest.fn(), error: jest.fn(), success: jest.fn() },
        t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
        isTrueBoolean: value => ['on', 'true', '1'].includes(value?.trim()?.toLowerCase()),
        onlyUnique: (value, index, array) => array.indexOf(value) === index,
    });
    Object.defineProperty(context, 'main_api', { get: () => live.main_api });
    Object.defineProperty(context, 'oai_settings', { get: () => live.oai_settings });
    Object.defineProperty(context, 'textgenerationwebui_settings', { get: () => live.textgenerationwebui_settings });
    loadDeclarations(context, 'scripts/openai.js', ['chat_completion_sources']);
    loadDeclarations(context, 'scripts/textgen-settings.js', ['textgen_types', 'SERVER_INPUTS']);
    loadDeclarations(context, 'scripts/slash-commands.js', ['CONNECT_API_MAP', 'UNIQUE_APIS', 'setupConnectAPIMap', 'getModelOptions', 'modelCallback']);
    vm.runInContext('setupConnectAPIMap()', context);
    return { context, live, page };
}

/** @returns {{ source: string, ast: any }} the table that `getModelOptions()` searches */
function readModelSelectMap(context) {
    const { source, ast } = readClientModule('scripts/slash-commands.js');
    const fn = ast.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'getModelOptions');
    const declaration = fn.body.body.find(node => node.type === 'VariableDeclaration' && node.declarations[0].id.name === 'modelSelectMap');
    return vm.runInContext(source.slice(declaration.declarations[0].init.start, declaration.declarations[0].init.end), context);
}

/** Every backend the profile code can be asked to read, named from the enums and the API map. */
function listBackends(context) {
    const cc = Object.values(vm.runInContext('chat_completion_sources', context));
    const tc = Object.values(vm.runInContext('textgen_types', context));
    const apiMap = vm.runInContext('CONNECT_API_MAP', context);
    const other = [...new Set(Object.values(apiMap).map(entry => entry.selected))]
        .filter(selected => !['openai', 'textgenerationwebui'].includes(selected));
    return [
        ...cc.map(source => ({ key: `openai:${source}`, mainApi: 'openai', source })),
        ...tc.map(type => ({ key: `textgenerationwebui:${type}`, mainApi: 'textgenerationwebui', type })),
        ...other.map(mainApi => ({ key: mainApi, mainApi })),
    ];
}

function setLiveBackend(live, backend) {
    live.main_api = backend.mainApi;
    live.oai_settings = { chat_completion_source: backend.source };
    live.textgenerationwebui_settings = { type: backend.type };
}

/** Puts a value into a model control the way the page does: a select gets an option for it, an input gets its value. */
function setControlValue(control, value) {
    if (control instanceof window.HTMLSelectElement) {
        control.append(new window.Option(value, value));
    }
    control.value = value;
}

describe('the model of a connection profile is read for every backend', () => {
    const { context, live, page } = loadModelReadContext();
    const backends = listBackends(context);
    const modelSelectMap = readModelSelectMap(context);

    test('the table is built from the code: it holds Chat Completion sources, Text Completion types and the other backends', () => {
        expect(backends.length).toBeGreaterThan(40);
        expect(backends.map(backend => backend.key)).toEqual(expect.arrayContaining(['openai:openai', 'textgenerationwebui:ooba', 'novel', 'kobold']));
    });

    test('the backends without a read are exactly the reviewed ones', () => {
        const unread = backends.filter(backend => {
            setLiveBackend(live, backend);
            return vm.runInContext('getModelOptions(true)', context).options === null;
        }).map(backend => backend.key);

        expect(unread.sort()).toEqual([...Object.keys(MODEL_CONTROL_NOT_READ), ...NO_MODEL_CONTROL].sort());
    });

    test('a backend listed as having a control that /model does not read really has that control, in its own form', () => {
        for (const [key, controlId] of Object.entries(MODEL_CONTROL_NOT_READ)) {
            const control = page.getElementById(controlId);
            const [mainApi, name] = key.split(':');
            expect(listFormNames(control, mainApi)).toContain(SHOWS_FORM_OF[name] ?? name);
            expect(modelSelectMap.some(entry => entry.id === controlId && key.endsWith(`:${entry.type}`))).toBe(false);
        }
    });

    const readBackends = backends.filter(backend => !Object.hasOwn(MODEL_CONTROL_NOT_READ, backend.key) && !NO_MODEL_CONTROL.has(backend.key));

    /** Gives every control of the table a value of its own, makes the backend live, and returns the control that /model read. */
    function readModelControl(backend) {
        for (const entry of modelSelectMap) {
            setControlValue(page.getElementById(entry.id), `marker-of-${entry.id}`);
        }
        setLiveBackend(live, backend);
        const read = vm.runInContext('modelCallback({ quiet: "true" }, "")', context);
        return { read, control: page.getElementById(read.replace('marker-of-', '')) };
    }

    test.each(readBackends.map(backend => [backend.key, backend]))('%s: /model reads a model control', (_key, backend) => {
        expect(readModelControl(backend).read).toMatch(/^marker-of-/);
    });

    const formBackends = readBackends.filter(backend => ['openai', 'textgenerationwebui'].includes(backend.mainApi));

    test.each(formBackends.map(backend => [backend.key, backend]))('%s: the control that /model reads sits in the form that backend shows', (_key, backend) => {
        const { control } = readModelControl(backend);

        expect(listFormNames(control, backend.mainApi)).toContain(SHOWS_FORM_OF[backend.source] ?? backend.source ?? backend.type);
    });

    describe('the mark of unsaved changes follows the model that the backend reads', () => {
        test.each(readBackends.map(backend => [backend.key, backend]))('%s: no mark after the model is applied, a mark after it changes', async (_key, backend) => {
            const { context: readContext, live: readLive } = loadModelReadContext();
            setLiveBackend(readLive, backend);
            const { control } = vm.runInContext('getModelOptions(true)', readContext);
            setControlValue(control, 'model-a');

            const mode = backend.mainApi === 'openai' ? 'cc' : 'tc';
            const saved = { id: 'p1', name: 'Probe', mode, api: 'x', model: 'model-a', exclude: [] };
            const { mocks } = await importConnectionManagerModule({
                main_api: backend.mainApi,
                extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [saved], folders: [], favorites: [] } },
                commands: { model: (args, value) => vm.runInContext('modelCallback', readContext)(args, value) },
            });
            const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];

            expect(getProfileDirtyCommands(saved, await source.readNext(saved), source.tables)).toEqual([]);

            setControlValue(control, 'model-b');

            expect(getProfileDirtyCommands(saved, await source.readNext(saved), source.tables)).toEqual(['model']);
        });
    });
});

describe('the server URL of a Text Completion profile is read for every type', () => {
    const { context, page } = loadModelReadContext();
    const types = Object.values(vm.runInContext('textgen_types', context));
    const serverInputs = vm.runInContext('SERVER_INPUTS', context);

    test.each(types.filter(type => Object.hasOwn(serverInputs, type)).map(type => [type]))('%s: its server URL field is in the page', (type) => {
        expect(page.querySelector(serverInputs[type])).not.toBeNull();
    });

    test.each(types.filter(type => !Object.hasOwn(serverInputs, type)).map(type => [type]))('%s: has no server URL field, so its host is a listed fixed one', (type) => {
        expect(FIXED_HOST_TYPES.has(type)).toBe(true);
    });

    test('a fixed-host type has no server URL field', () => {
        for (const type of FIXED_HOST_TYPES) {
            expect(Object.hasOwn(serverInputs, type)).toBe(false);
        }
    });
});
