/** @jest-environment jsdom */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';

import { getProfileDirtyCommands } from '../../../public/scripts/extensions/connection-manager/profile-change-model.js';
import { getInputOptionsFromSelect } from '../../../public/scripts/sillybunny-model-options.js';
import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';
import { loadDeclarations, readClientModule } from '../../support/util/load-declarations.js';

/**
 * The whole page, parsed once. V8's compilation cache keeps each module instance that a test imports, and the instance
 * keeps what its mocks reach, so a page that a test parses for itself would stay in memory too.
 */
const indexPage = new DOMParser().parseFromString(readFileSync(new URL('../../../public/index.html', import.meta.url), 'utf8'), 'text/html');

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
function loadModelReadContext({ fuse = class { search() { return []; } }, page = indexPage } = {}) {
    const live = { main_api: 'openai', oai_settings: {}, textgenerationwebui_settings: {} };
    const triggered = [];
    const context = vm.createContext({
        console,
        document: page,
        HTMLSelectElement: window.HTMLSelectElement,
        HTMLInputElement: window.HTMLInputElement,
        HTMLDataListElement: window.HTMLDataListElement,
        Option: window.Option,
        getInputOptionsFromSelect,
        Fuse: fuse,
        // The real one polls every 100 ms for up to the timeout it is given and, asked not to reject, resolves at the end; this one polls faster and gives up sooner.
        waitUntilCondition: async (condition) => {
            const deadline = Date.now() + 100;
            while (!condition() && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 5));
            }
        },
        $: element => ({ trigger: name => triggered.push({ id: element?.id, name }), val() {} }),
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
    return { context, live, page, triggered };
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

    test('the backends without a read are exactly the ones that have no model control', () => {
        const unread = backends.filter(backend => {
            setLiveBackend(live, backend);
            return vm.runInContext('getModelOptions(true)', context).options === null;
        }).map(backend => backend.key);

        expect(unread.sort()).toEqual([...NO_MODEL_CONTROL].sort());
    });

    const readBackends = backends.filter(backend => !NO_MODEL_CONTROL.has(backend.key));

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
            setLiveBackend(live, backend);
            const { control } = vm.runInContext('getModelOptions(true)', context);
            setControlValue(control, 'model-a');

            const mode = backend.mainApi === 'openai' ? 'cc' : 'tc';
            const saved = { id: 'p1', name: 'Probe', mode, api: 'x', model: 'model-a', exclude: [] };
            const { mocks } = await importConnectionManagerModule({
                main_api: backend.mainApi,
                extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [saved], folders: [], favorites: [] } },
                commands: { model: (args, value) => vm.runInContext('modelCallback', context)(args, value) },
            });
            const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];

            expect(getProfileDirtyCommands(saved, await source.readNext(saved), source.tables)).toEqual([]);

            setControlValue(control, 'model-b');

            expect(getProfileDirtyCommands(saved, await source.readNext(saved), source.tables)).toEqual(['model']);
        });
    });
});

/**
 * The backends whose model control was not read before: where the model comes from, and what a change of the control does.
 * Azure's select holds the model that the deployment reports. Gemini Interactions shows the Google form, so it has the input
 * of Google AI Studio. Both KoboldCpp forms have a select of the files that KoboldCpp can load, and a change of it reloads
 * KoboldCpp.
 */
const MODEL_BACKENDS = [
    { key: 'openai:azure_openai', mainApi: 'openai', source: 'azure_openai', id: 'azure_openai_model', event: 'change', exactOnly: false },
    { key: 'openai:gemini_interactions', mainApi: 'openai', source: 'gemini_interactions', id: 'makersuite_model_id', event: 'input', exactOnly: false },
    { key: 'openai:koboldcpp', mainApi: 'openai', source: 'koboldcpp', id: 'koboldcpp_chat_model', event: 'change', exactOnly: true },
    { key: 'textgenerationwebui:koboldcpp', mainApi: 'textgenerationwebui', type: 'koboldcpp', id: 'koboldcpp_model', event: 'change', exactOnly: true },
];

/** A Fuse that finds the first option for every search, as a fuzzy search that always has a guess. */
const FuseThatAlwaysGuesses = class {
    constructor(list) { this.list = list; }
    search() { return this.list.slice(0, 1).map(item => ({ item })); }
};

describe('/model for Azure OpenAI, Gemini Interactions and KoboldCpp', () => {
    // Copied before any test runs, because the tests of the shared page change its controls.
    const controls = [...indexPage.querySelectorAll(MODEL_BACKENDS.map(backend => `#${backend.id}`).join(','))].map(control => control.cloneNode(true));

    /** Loads a context whose page holds a fresh copy of these controls and nothing else. */
    function loadControlsContext(options) {
        const page = document.implementation.createHTMLDocument('');
        page.body.append(...controls.map(control => control.cloneNode(true)));
        return loadModelReadContext({ ...options, page });
    }

    /** Makes the backend live and gives its control the options and the value that the page would show. */
    function prepare(backend, { fuse } = {}) {
        const { context, live, page, triggered } = loadControlsContext({ fuse });
        setLiveBackend(live, backend);
        const control = page.getElementById(backend.id);
        if (control instanceof window.HTMLSelectElement) {
            control.replaceChildren(...['loaded.gguf', 'other.gguf', 'initial_model', 'unload_model'].map(name => new window.Option(name === 'unload_model' ? 'Unload model' : name, name)));
            control.value = 'loaded.gguf';
        } else {
            control.value = 'gemini-a';
        }
        return { control, triggered, run: (model = '') => vm.runInContext(`modelCallback({ quiet: "true" }, ${JSON.stringify(model)})`, context) };
    }

    test.each(MODEL_BACKENDS.map(backend => [backend.key, backend]))('%s: /model answers the value of its own control', (_key, backend) => {
        const { control, run } = prepare(backend);

        expect(run()).toBe(control.value);
        expect(control.value).not.toBe('');
    });

    test.each(MODEL_BACKENDS.map(backend => [backend.key, backend]))('%s: /model sets the control and tells the page once', (_key, backend) => {
        const { control, triggered, run } = prepare(backend);
        const target = control instanceof window.HTMLSelectElement ? 'other.gguf' : 'gemini-b';

        expect(run(target)).toBe(target);
        expect(control.value).toBe(target);
        expect(triggered).toEqual([{ id: backend.id, name: backend.event }]);
    });

    describe('a name that is not an option of the control', () => {
        const kobolds = MODEL_BACKENDS.filter(backend => backend.exactOnly);

        test.each(kobolds.map(backend => [backend.key, backend]))('%s: sets nothing, because a wrong guess would reload KoboldCpp', (_key, backend) => {
            const { control, triggered, run } = prepare(backend, { fuse: FuseThatAlwaysGuesses });

            for (const name of ['other', 'LOADED.GGUF', 'Unload model', 'unload', 'missing.gguf']) {
                expect(run(name)).toBe('');
            }

            expect(control.value).toBe('loaded.gguf');
            expect(triggered).toEqual([]);
        });

        test.each(kobolds.map(backend => [backend.key, backend]))('%s: the name of one option still sets it', (_key, backend) => {
            const { control, triggered, run } = prepare(backend, { fuse: FuseThatAlwaysGuesses });

            expect(run('other.gguf')).toBe('other.gguf');
            expect(control.value).toBe('other.gguf');
            expect(triggered).toEqual([{ id: backend.id, name: 'change' }]);
        });

        test.each(kobolds.map(backend => [backend.key, backend]))('%s: a name waits for the files of KoboldCpp, which its status check lists a moment later', async (_key, backend) => {
            const { control, triggered, run } = prepare(backend);
            control.replaceChildren(new window.Option('-- Connect to the API --', ''));
            const pending = run('other.gguf');

            expect(pending).toBeInstanceOf(Promise);
            expect(triggered).toEqual([]);

            control.replaceChildren(...['loaded.gguf', 'other.gguf'].map(name => new window.Option(name, name)));

            expect(await pending).toBe('other.gguf');
            expect(control.value).toBe('other.gguf');
            expect(triggered).toEqual([{ id: backend.id, name: 'change' }]);
        });

        test.each(kobolds.map(backend => [backend.key, backend]))('%s: a name still answers empty when the files never arrive', async (_key, backend) => {
            const { control, triggered, run } = prepare(backend);
            control.replaceChildren(new window.Option('-- Connect to the API --', ''));

            expect(await run('other.gguf')).toBe('');
            expect(triggered).toEqual([]);
        });

        test('Azure OpenAI keeps the fuzzy match of every other select', () => {
            const backend = MODEL_BACKENDS[0];
            const { control, run } = prepare(backend, { fuse: FuseThatAlwaysGuesses });

            expect(run('lo')).toBe('loaded.gguf');
            expect(control.value).toBe('loaded.gguf');
        });
    });

    describe('a connection profile', () => {
        /** @returns {Promise<{ source: any, commandLog: any[], readContext: any, control: any }>} */
        async function openProfile(backend, saved) {
            const { context: readContext, live, page } = loadControlsContext();
            setLiveBackend(live, backend);
            const control = page.getElementById(backend.id);
            setControlValue(control, 'model-a');
            const { mocks, commandLog } = await importConnectionManagerModule({
                main_api: backend.mainApi,
                extension_settings: { connectionManager: { selectedProfile: 'p1', profiles: [saved], folders: [], favorites: [] } },
                commands: { model: (args, value) => vm.runInContext('modelCallback', readContext)(args, value) },
            });
            const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];
            return { source, commandLog, control };
        }

        // The apply rejects an api that CONNECT_API_MAP does not name (#6101), so each profile names a real one.
        const profileOf = (backend, fields = {}) => ({ id: 'p1', name: 'Probe', mode: backend.mainApi === 'openai' ? 'cc' : 'tc', api: backend.mainApi === 'openai' ? 'openai' : 'ooba', exclude: [], ...fields });

        test.each(MODEL_BACKENDS.map(backend => [backend.key, backend]))('%s: Update records the model that the control holds', async (_key, backend) => {
            const saved = profileOf(backend);
            const { source } = await openProfile(backend, saved);

            expect((await source.readNext(saved)).model).toBe('model-a');
        });

        test.each(MODEL_BACKENDS.map(backend => [backend.key, backend]))('%s: a profile saved without a model is not marked, because a switch to it applies none', async (_key, backend) => {
            const saved = profileOf(backend);
            const { source, commandLog } = await openProfile(backend, saved);

            expect(getProfileDirtyCommands(saved, await source.readNext(saved), source.tables)).toEqual([]);

            commandLog.length = 0;
            await source.applyValues([saved], { newApply: false });

            expect(commandLog.some(entry => entry.command === 'model')).toBe(false);
            expect(commandLog.some(entry => entry.command === 'api')).toBe(true);
        });

        test.each(MODEL_BACKENDS.map(backend => [backend.key, backend]))('%s: a profile saved with a model applies it', async (_key, backend) => {
            const saved = profileOf(backend, { model: 'model-b' });
            const { source, commandLog, control } = await openProfile(backend, saved);
            if (control instanceof window.HTMLSelectElement) {
                setControlValue(control, 'model-b');
                control.value = 'model-a';
            }

            await source.applyValues([saved], { newApply: false });

            expect(commandLog.filter(entry => entry.command === 'model').map(entry => entry.argument)).toEqual(['model-b']);
            expect(control.value).toBe('model-b');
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
