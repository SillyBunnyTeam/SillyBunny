import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';
import { createI18nMock } from './i18n-mock.js';

/*
 * Loads the `index.js` of a bundled extension that comes from SillyTavern in jsdom and runs its `init()`. What every such
 * extension needs is replaced here: jQuery's page, toastr, the events, the slash commands, `script.js` and `extensions.js`.
 * A test adds the exports that its extension reads beyond those, and the other modules that it imports.
 */

const pub = path => fileURLToPath(new URL(`../../../public/${path}`, import.meta.url));
const jquerySource = readFileSync(pub('lib/jquery-3.5.1.min.js'), 'utf8');

const EVENT_TYPES = new Proxy({}, { get: (_, name) => String(name) });

function createEvents() {
    const listeners = new Map();
    const on = (event, listener) => void listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    return {
        on,
        makeFirst: on,
        makeLast: on,
        emit: jest.fn(async (event, ...args) => {
            for (const listener of listeners.get(event) ?? []) await listener(...args);
        }),
    };
}

/**
 * @param {string} name Folder of the extension in `public/scripts/extensions/`
 * @param {object} options
 * @param {string} [options.html] The page that the extension finds
 * @param {Record<string, any>} [options.settings] `extension_settings`
 * @param {Record<string, any>} [options.context] What `getContext()` returns; the test may change it while the extension works
 * @param {Record<string, any>} [options.script] More exports of `script.js`
 * @param {Record<string, any>} [options.extensions] More exports of `extensions.js`
 * @param {Record<string, any>} [options.modules] Exports of other modules, by their path in `public/`
 */
export async function loadUpstreamExtension(name, { html = '', settings = {}, context = {}, script = {}, extensions = {}, modules = {} }) {
    jest.resetModules();
    if (typeof window.jQuery !== 'function') (0, eval)(jquerySource);
    global.$ = global.jQuery = window.jQuery;
    // A delegated listener of an extension that an earlier test loaded would answer the clicks of this test too.
    $(document).off();
    document.body.innerHTML = html;
    global.toastr = { info: jest.fn(() => $()), success: jest.fn(), warning: jest.fn(), error: jest.fn(), clear: jest.fn() };

    const events = createEvents();
    const commands = new Map();
    const props = value => value;
    const defaults = {
        'script.js': {
            eventSource: events,
            event_types: EVENT_TYPES,
            getRequestHeaders: () => ({}),
            saveSettingsDebounced: jest.fn(),
            substituteParams: text => text,
            ...script,
        },
        'scripts/extensions.js': {
            extension_settings: settings,
            getContext: () => context,
            modules: [],
            renderExtensionTemplateAsync: async () => '',
            ...extensions,
        },
        'scripts/i18n.js': createI18nMock(),
        'scripts/server-generations.js': { describeOpenChat: () => ({ key: 'chat', name: 'Chat', chat: { chat: {}, file: 'Chat' } }) },
        'scripts/sillybunny-home/shell-targets.js': { openExtensionSettings: jest.fn() },
        'scripts/sillybunny-request-errors.js': { raiseNotice: jest.fn(), showRunningWork: jest.fn(), withdrawNotice: jest.fn(), withRunningWork: async (_key, _work, task) => task() },
        'scripts/slash-commands/SlashCommand.js': { SlashCommand: { fromProps: props } },
        'scripts/slash-commands/SlashCommandArgument.js': {
            ARGUMENT_TYPE: {},
            SlashCommandArgument: class { static fromProps = props; },
            SlashCommandNamedArgument: class { static fromProps = props; },
        },
        'scripts/slash-commands/SlashCommandCommonEnumsProvider.js': { commonEnumProviders: new Proxy({}, { get: () => () => () => [] }), enumIcons: {} },
        'scripts/slash-commands/SlashCommandEnumValue.js': { SlashCommandEnumValue: class {}, enumTypes: {} },
        'scripts/slash-commands/SlashCommandParser.js': { SlashCommandParser: { addCommandObject: command => commands.set(command.name, command.callback), commands: {} } },
        ...modules,
    };
    for (const [path, exports] of Object.entries(defaults)) {
        await jest.unstable_mockModule(pub(path), () => exports);
    }

    const module = await import(pub(`scripts/extensions/${name}/index.js`));
    await module.init();
    return { module, commands, events, context, settings, toastr: global.toastr };
}

/**
 * Returns when `check` no longer throws. A click handler gives a test no promise to wait for.
 * @param {() => void} check
 */
export async function settled(check) {
    for (let turn = 0; turn < 100; turn++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        try {
            return check();
        } catch {
            // The handler still works. The last check, below, reports what is missing.
        }
    }
    check();
}

/**
 * A promise that a test ends, for an answer that it holds back.
 * @template T
 * @returns {{ promise: Promise<T>, resolve: (value?: T) => void }}
 */
export function createDeferred() {
    let resolve;
    const promise = new Promise(settle => { resolve = settle; });
    return { promise, resolve };
}
