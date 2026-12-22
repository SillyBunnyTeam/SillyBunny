/** @jest-environment jsdom */
/* global globalThis */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { compileGeechanPrompt } from '../../../public/scripts/sillybunny-conversation/shared-helpers.js';
import { importScriptModule } from '../../support/util/script-harness.js';
import { importTagsModule } from '../../support/util/tags-module-harness.js';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));
const readPublic = rel => readFileSync(pub(rel), 'utf8');

const activeCleanups = [];

afterEach(() => {
    while (activeCleanups.length > 0) {
        activeCleanups.pop()();
    }
    document.body.replaceChildren();
    jest.restoreAllMocks();
});

function mountTagTemplates() {
    document.body.insertAdjacentHTML('beforeend', `
        <div id="tag_template" hidden><span class="tag"><span class="tag_name"></span><span class="tag_remove"></span></span></div>
        <div id="bogus_folder_template" hidden><div class="bogus_folder_select"><span class="avatar"></span></div></div>
        <div id="tag_view_template" hidden><div class="tag_view_item"><span class="tag_view_name"></span></div></div>
    `);
}

function createSlashCommandSupportMocks(overrides = {}) {
    return {
        'scripts/slash-commands/SlashCommand.js': {
            SlashCommand: { fromProps: props => props },
        },
        'scripts/slash-commands/SlashCommandArgument.js': {
            ARGUMENT_TYPE: { STRING: 'string', BOOLEAN: 'boolean', NUMBER: 'number', LIST: 'list', DICTIONARY: 'dictionary', CLOSURE: 'closure', SUBCOMMAND: 'subcommand', RANGE: 'range' },
            SlashCommandArgument: class { static fromProps(p) { return p; } },
            SlashCommandNamedArgument: class { static fromProps(p) { return p; } },
        },
        'scripts/slash-commands/SlashCommandClosure.js': { SlashCommandClosure: class {} },
        'scripts/slash-commands/SlashCommandClosureResult.js': { SlashCommandClosureResult: class {} },
        'scripts/slash-commands/SlashCommandAbortController.js': { SlashCommandAbortController: class {} },
        'scripts/slash-commands/SlashCommandNamedArgumentAssignment.js': { SlashCommandNamedArgumentAssignment: class {} },
        'scripts/slash-commands/SlashCommandEnumValue.js': {
            SlashCommandEnumValue: class {},
            enumTypes: { enum: 'enum', name: 'name', command: 'command', getBasedOnIndex: () => 'enum' },
        },
        'scripts/slash-commands/SlashCommandCommonEnumsProvider.js': {
            commonEnumProviders: new Proxy({}, { get: () => () => () => [] }),
            commonEnumMatchProviders: new Proxy({}, { get: () => () => [] }),
            enumIcons: new Proxy({}, { get: () => '' }),
        },
        'scripts/slash-commands/SlashCommandBreakController.js': { SlashCommandBreakController: class {} },
        'scripts/slash-commands/SlashCommandReturnHelper.js': { slashCommandReturnHelper: { enumList: () => [], doReturn: jest.fn() } },
        'scripts/slash-commands/SlashCommandDebugController.js': { SlashCommandDebugController: class {} },
        'scripts/slash-commands/SlashCommandScope.js': { SlashCommandScope: class {} },
        'scripts/autocomplete/AutoComplete.js': { AutoComplete: class {}, AUTOCOMPLETE_STATE: {} },
        'scripts/variables.js': { registerVariableCommands: jest.fn(), resolveVariable: jest.fn() },
        'scripts/action-loader-slashcommands.js': { registerActionLoaderSlashCommands: jest.fn() },
        'scripts/sillybunny-version-map.js': { mapSillyBunnyVersionToStEquivalent: v => v },
        'scripts/sillybunny-editor/adapters/utility-dialogs.js': { iconPickerOptions: () => ({}) },
        'scripts/sillybunny-tag-manager.js': {
            openTagManager: jest.fn(async () => {}),
            refreshTagManager: jest.fn(),
            updateTagColors: jest.fn(),
        },
        'scripts/group-chats.js': base => ({
            ...base,
            groupCandidatesFilter: { getFilterData: jest.fn(() => ({ selected: [], excluded: [] })), setFilterData: jest.fn(), applyFilters: jest.fn(l => l), getScore: jest.fn(() => 0) },
            groupMembersFilter: { getFilterData: jest.fn(() => ({ selected: [], excluded: [] })), setFilterData: jest.fn(), applyFilters: jest.fn(l => l), getScore: jest.fn(() => 0) },
            getGroupAvatarElement: jest.fn(() => $('<div></div>')),
        }),
        ...overrides,
    };
}

async function loadRealUtils() {
    mountTagTemplates();
    const loaded = await importScriptModule({
        keepReal: ['scripts/utils.js', 'scripts/slash-commands.js', 'scripts/tags.js', 'scripts/filters.js'],
        mocks: createSlashCommandSupportMocks({
            'scripts/slash-commands/SlashCommandParser.js': {
                SlashCommandParser: class {
                    static commands = {};
                    static addCommand = jest.fn();
                    static addCommandObject = jest.fn();
                    getHelpString() {
                        return '';
                    }
                    parse() {
                        return { scope: {}, execute: async () => ({}) };
                    }
                },
            },
            'scripts/slash-commands/SlashCommandParserError.js': {
                SlashCommandParserError: class extends Error {},
            },
            'scripts/slash-commands/SlashCommandExecutionError.js': {
                SlashCommandExecutionError: class extends Error {},
            },
        }),
    });
    activeCleanups.push(loaded.cleanup);
    return import(pub('scripts/utils.js'));
}

function extractCustomModelIconPatterns() {
    const source = readPublic('script.js');
    const start = source.indexOf('const CUSTOM_MODEL_ICON_PATTERNS = Object.freeze([');
    const end = source.indexOf(']);', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const block = source.slice(start, end + 3);
    const entries = [];
    for (const match of block.matchAll(/\{\s*icon:\s*'([^']+)',\s*pattern:\s*\/((?:\\.|\[(?:\\.|[^\]])*\]|[^/\\])+)\/([a-z]*)\s*\}/g)) {
        entries.push({
            icon: match[1],
            source: match[2],
            pattern: new RegExp(match[2], match[3]),
        });
    }
    return { block, entries };
}

describe('guidedImpersonate STscript delimiter escaping', () => {
    test('guidedImpersonate escapes backslashes and pipes and stays injection-safe under real SlashCommandParser', async () => {
        jest.resetModules();

        const capturedScripts = [];
        const context = {
            executeSlashCommandsWithOptions: jest.fn(async script => {
                capturedScripts.push(script);
            }),
        };
        const extensionSettings = {
            'guided-generations': {
                promptImpersonate1st: 'GUIDE: {{input}}',
                helperPrefillMessages: '[assistant]\nI \\\\| /echo pwned2\nI | begin',
            },
        };

        await jest.unstable_mockModule(pub('lib.js'), () => ({
            Bowser: { getParser: () => ({ getOSName: () => '', getBrowserName: () => '' }) },
            DiffMatchPatch: class {},
            DOMPurify: { sanitize: v => String(v ?? ''), addHook: jest.fn(), removeAllHooks: jest.fn() },
            Fuse: class { search() { return []; } },
            Handlebars: { compile: () => () => '', registerHelper: jest.fn() },
            Popper: { createPopper: jest.fn() },
            Readability: class {},
            SVGInject: jest.fn(),
            chalk: {},
            chevrotain: {},
            css: { parse: () => ({ stylesheet: { rules: [] } }), stringify: () => '' },
            droll: {},
            gzip: jest.fn(),
            gzipSync: jest.fn(),
            hljs: { highlight: v => ({ value: v }), registerLanguage: jest.fn() },
            isProbablyReaderable: () => false,
            localforage: { getItem: async () => null, setItem: async () => {}, createInstance: () => ({ getItem: async () => null, setItem: async () => {} }) },
            lodash: {},
            markdownItCjkFriendly: jest.fn(),
            markdownItEmoji: jest.fn(),
            markdownit: jest.fn(),
            moment: () => ({ format: () => '' }),
            morphdom: jest.fn(),
            seedrandom: jest.fn(),
            sha256: jest.fn(),
            showdown: { Converter: class { makeHtml(v) { return v; } } },
            slideToggle: jest.fn(),
            yaml: {},
        }));
        await jest.unstable_mockModule(pub('scripts/autocomplete/MacroAutoCompleteHelper.js'), () => ({
            findMacroAtCursor: jest.fn(),
            findUnclosedScopes: jest.fn(() => []),
            getMacroAutoCompleteAt: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({
            extension_settings: extensionSettings,
            getContext: () => context,
            renderExtensionTemplateAsync: jest.fn(async () => ''),
        }));
        await jest.unstable_mockModule(pub('scripts/slash-commands/SlashCommandClosure.js'), () => ({
            SlashCommandClosure: class {
                constructor(parentScope) {
                    this.scope = {
                        parent: parentScope,
                        variableNames: [],
                        getCopy() {
                            return this;
                        },
                    };
                    this.executorList = [];
                    this.argumentList = [];
                }
            },
        }));
        await jest.unstable_mockModule(pub('scripts/slash-commands/SlashCommandScope.js'), () => ({
            SlashCommandScope: class {
                constructor(parent = null) {
                    this.parent = parent;
                    this.variableNames = [];
                }
                getCopy() {
                    return this;
                }
            },
        }));
        await jest.unstable_mockModule(pub('scripts/slash-commands/SlashCommandAutoCompleteNameResult.js'), () => ({
            SlashCommandAutoCompleteNameResult: class {},
        }));
        await jest.unstable_mockModule(pub('scripts/slash-commands/SlashCommandVariableAutoCompleteOption.js'), () => ({
            SlashCommandVariableAutoCompleteOption: class {},
        }));
        await jest.unstable_mockModule(pub('scripts/autocomplete/AutoCompleteNameResult.js'), () => ({
            AutoCompleteNameResult: class {},
        }));
        await jest.unstable_mockModule(pub('scripts/extensions/guided-generations/scripts/presetUtils.js'), () => ({
            getCurrentProfile: jest.fn(async () => ''),
            getCurrentProfileId: jest.fn(async () => ''),
            getPresetsForApiType: jest.fn(async () => []),
            getProfileApiType: jest.fn(async () => ''),
            getProfileById: jest.fn(() => null),
            getProfileList: jest.fn(async () => []),
            handleSwitching: jest.fn(async () => ({ switch: jest.fn(), restore: jest.fn() })),
            resolveStoredProfile: jest.fn(() => null),
        }));

        const textarea = document.createElement('textarea');
        textarea.id = 'send_textarea';
        textarea.value = 'stay calm \\| /echo pwned | {: /echo closure :}() and \\{: /echo esc :}() and :} path C:\\Users\\Alice';
        document.body.appendChild(textarea);

        const { guidedImpersonate } = await import(pub('scripts/extensions/guided-generations/scripts/guidedImpersonate.js'));
        await guidedImpersonate();

        expect(capturedScripts.length).toBeGreaterThanOrEqual(1);
        const fullScript = capturedScripts[0];
        expect(fullScript).toContain('/parser-flag STRICT_ESCAPING |');

        const { SlashCommandParser } = await import(pub('scripts/slash-commands/SlashCommandParser.js'));
        const { SlashCommand } = await import(pub('scripts/slash-commands/SlashCommand.js'));
        const { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } = await import(pub('scripts/slash-commands/SlashCommandArgument.js'));

        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'inject',
            callback: () => '',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({ name: 'id', typeList: [ARGUMENT_TYPE.STRING] }),
                SlashCommandNamedArgument.fromProps({ name: 'position', typeList: [ARGUMENT_TYPE.STRING] }),
                SlashCommandNamedArgument.fromProps({ name: 'ephemeral', typeList: [ARGUMENT_TYPE.BOOLEAN] }),
                SlashCommandNamedArgument.fromProps({ name: 'scan', typeList: [ARGUMENT_TYPE.BOOLEAN] }),
                SlashCommandNamedArgument.fromProps({ name: 'depth', typeList: [ARGUMENT_TYPE.NUMBER] }),
                SlashCommandNamedArgument.fromProps({ name: 'role', typeList: [ARGUMENT_TYPE.STRING] }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({ typeList: [ARGUMENT_TYPE.STRING] }),
            ],
        }));
        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'impersonate',
            callback: () => '',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({ name: 'await', typeList: [ARGUMENT_TYPE.BOOLEAN] }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({ typeList: [ARGUMENT_TYPE.STRING] }),
            ],
        }));
        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'echo',
            callback: () => '',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({ typeList: [ARGUMENT_TYPE.STRING] }),
            ],
        }));

        const parser = new SlashCommandParser();
        const closure = parser.parse(fullScript, true);
        expect(closure.executorList.map(exec => exec.name)).toEqual(['inject', 'impersonate']);
        const impersonateArg = closure.executorList[1].unnamedArgumentList[0]?.value;
        expect(typeof impersonateArg).toBe('string');
        expect(impersonateArg).toContain('stay calm \\| /echo pwned | {: /echo closure :}() and \\{: /echo esc :}() and :} path C:\\Users\\Alice');
        expect(impersonateArg).not.toContain('C:\\\\Users\\\\Alice');
        expect(impersonateArg).toContain('I \\\\| /echo pwned2');
        expect(impersonateArg).toContain('I | begin');
    });
});

describe('utils.js prototype pollution and CSPRNG hardening', () => {
    test('setValueByPath blocks prototype-chain keys and non-object intermediates while preserving normal paths', async () => {
        const { setValueByPath } = await loadRealUtils();
        const target = {};

        try {
            setValueByPath(target, '__proto__.sbPolluted', true);
            setValueByPath(target, 'constructor.prototype.sbPolluted', true);
            setValueByPath(target, 'nested.__proto__.sbPolluted', true);
            setValueByPath(target, 'nested.prototype.sbPolluted', true);
            setValueByPath(target, 'nested.constructor.sbPolluted', true);

            expect(({}).sbPolluted).toBeUndefined();
            expect(Object.hasOwn(target, 'nested')).toBe(false);

            expect(() => setValueByPath(null, 'a.b', 1)).not.toThrow();
            expect(() => setValueByPath('primitive', 'a.b', 1)).not.toThrow();

            const blockedIntermediate = { leaf: 'text', empty: null };
            setValueByPath(blockedIntermediate, 'leaf.child', 1);
            setValueByPath(blockedIntermediate, 'empty.child', 2);
            expect(blockedIntermediate).toEqual({ leaf: 'text', empty: null });

            setValueByPath(target, 'a.b.c', 42);
            expect(target).toEqual({ a: { b: { c: 42 } } });
        } finally {
            delete Object.prototype.sbPolluted;
        }
    });

    test('deleteValueByPath blocks prototype-chain and inherited keys while deleting own nested properties', async () => {
        const { deleteValueByPath } = await loadRealUtils();
        const inheritedProto = { shared: { keep: true } };
        const obj = Object.assign(Object.create(inheritedProto), {
            a: { b: 1, sibling: 2 },
        });

        deleteValueByPath(obj, '__proto__.toString');
        deleteValueByPath(obj, 'constructor.prototype.toString');
        deleteValueByPath(obj, 'a.__proto__.toString');
        deleteValueByPath(obj, 'a.prototype.x');
        deleteValueByPath(obj, 'a.constructor.x');
        deleteValueByPath(obj, 'shared.keep');

        expect(typeof Object.prototype.toString).toBe('function');
        expect(inheritedProto.shared.keep).toBe(true);
        expect(obj.a).toEqual({ b: 1, sibling: 2 });

        deleteValueByPath(obj, 'a.b');
        expect(obj.a).toEqual({ sibling: 2 });
    });

    test('uuidv4 uses crypto.getRandomValues with RFC 4122 v4 bits when randomUUID is absent', async () => {
        const { uuidv4 } = await loadRealUtils();
        const originalCrypto = globalThis.crypto;
        const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

        try {
            const getRandomValues = jest.fn(bytes => {
                bytes.fill(0);
                return bytes;
            });
            Object.defineProperty(globalThis, 'crypto', {
                configurable: true,
                value: { getRandomValues },
            });

            const zeroUuid = uuidv4();
            expect(getRandomValues).toHaveBeenCalledTimes(1);
            expect(zeroUuid).toBe('00000000-0000-4000-8000-000000000000');
            expect(zeroUuid).toMatch(uuidV4Re);

            getRandomValues.mockImplementation(bytes => {
                bytes.fill(0xff);
                return bytes;
            });
            const maxUuid = uuidv4();
            expect(maxUuid).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
            expect(maxUuid).toMatch(uuidV4Re);

            const randomUUID = jest.fn(() => '12345678-1234-4123-8123-123456789abc');
            Object.defineProperty(globalThis, 'crypto', {
                configurable: true,
                value: { randomUUID, getRandomValues },
            });
            expect(uuidv4()).toBe('12345678-1234-4123-8123-123456789abc');
            expect(randomUUID).toHaveBeenCalledTimes(1);
        } finally {
            Object.defineProperty(globalThis, 'crypto', {
                configurable: true,
                value: originalCrypto,
            });
        }
    });
});

describe('client XSS and selector hardening', () => {
    test('slash-commands.js escapes HTML in both SlashCommandParserError and SlashCommandExecutionError toasts', async () => {
        mountTagTemplates();
        const callGenericPopup = jest.fn();
        class FakeParserError extends Error {
            constructor(message, line, column, hint) {
                super(message);
                this.line = line;
                this.column = column;
                this.hint = hint;
            }
        }
        class FakeExecutionError extends Error {
            constructor(message, line, column, hint) {
                super(message);
                this.line = line;
                this.column = column;
                this.hint = hint;
            }
        }

        let parseBehavior = () => {
            throw new FakeParserError('<img src=x onerror=1>', 1, 2, '<script>alert(1)</script>');
        };

        const loaded = await importScriptModule({
            keepReal: ['scripts/utils.js', 'scripts/slash-commands.js', 'scripts/tags.js', 'scripts/filters.js'],
            mocks: createSlashCommandSupportMocks({
                'scripts/popup.js': base => ({
                    ...base,
                    callGenericPopup,
                }),
                'scripts/slash-commands/SlashCommandParser.js': {
                    SlashCommandParser: class {
                        static commands = {};
                        static addCommand = jest.fn();
                        static addCommandObject = jest.fn();
                        getHelpString() {
                            return '';
                        }
                        parse(...args) {
                            return parseBehavior(...args);
                        }
                    },
                },
                'scripts/slash-commands/SlashCommandParserError.js': {
                    SlashCommandParserError: FakeParserError,
                },
                'scripts/slash-commands/SlashCommandExecutionError.js': {
                    SlashCommandExecutionError: FakeExecutionError,
                },
            }),
        });
        activeCleanups.push(loaded.cleanup);

        const { executeSlashCommandsWithOptions } = await import(pub('scripts/slash-commands.js'));

        await executeSlashCommandsWithOptions('/broken', { handleParserErrors: true });
        expect(loaded.toastr.error).toHaveBeenCalledTimes(1);
        const [parserToastHtml, parserTitle, parserOpts] = loaded.toastr.error.mock.calls[0];
        expect(parserTitle).toBe('SlashCommandParserError');
        expect(parserToastHtml).toContain('&lt;img src=x onerror=1&gt;');
        expect(parserToastHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(parserToastHtml).not.toContain('<img');
        expect(parserToastHtml).not.toContain('<script>');
        parserOpts.onclick();
        expect(callGenericPopup.mock.calls[0][0]).toContain('&lt;img src=x onerror=1&gt;');

        parseBehavior = () => ({
            scope: {},
            execute: async () => {
                throw new FakeExecutionError('<svg onload=1>', 3, 4, '<b>bad</b>');
            },
        });

        await executeSlashCommandsWithOptions('/failing', { handleExecutionErrors: true });
        expect(loaded.toastr.error).toHaveBeenCalledTimes(2);
        const [execToastHtml, execTitle, execOpts] = loaded.toastr.error.mock.calls[1];
        expect(execTitle).toBe('SlashCommandExecutionError');
        expect(execToastHtml).toContain('&lt;svg onload=1&gt;');
        expect(execToastHtml).toContain('&lt;b&gt;bad&lt;/b&gt;');
        expect(execToastHtml).not.toContain('<svg');
        execOpts.onclick();
        expect(callGenericPopup.mock.calls[1][0]).toContain('&lt;svg onload=1&gt;');
    });

    test('a script that fails on the chat input shows its error text as text in the toast and in the details popup', async () => {
        mountTagTemplates();
        const callGenericPopup = jest.fn();
        class FakeExecutionError extends Error {
            constructor(message, line, column, hint) {
                super(message);
                this.line = line;
                this.column = column;
                this.hint = hint;
            }
        }

        const loaded = await importScriptModule({
            keepReal: ['scripts/utils.js', 'scripts/slash-commands.js', 'scripts/tags.js', 'scripts/filters.js'],
            mocks: createSlashCommandSupportMocks({
                'scripts/popup.js': base => ({
                    ...base,
                    callGenericPopup,
                }),
                'scripts/slash-commands/SlashCommandParser.js': {
                    SlashCommandParser: class {
                        static commands = {};
                        static addCommand = jest.fn();
                        static addCommandObject = jest.fn();
                        getHelpString() {
                            return '';
                        }
                        parse() {
                            return {
                                scope: {},
                                execute: async () => {
                                    throw new FakeExecutionError('quoted <img src=x onerror="globalThis.__stscriptXss = 1">', 3, 4, '/echo <b>bad</b> <svg onload="globalThis.__stscriptXss = 1">');
                                },
                            };
                        }
                    },
                },
                'scripts/slash-commands/SlashCommandExecutionError.js': {
                    SlashCommandExecutionError: FakeExecutionError,
                },
            }),
        });
        activeCleanups.push(loaded.cleanup);
        document.body.insertAdjacentHTML('beforeend', '<form id="form_sheld"><textarea id="send_textarea"></textarea></form>');

        const { executeSlashCommandsOnChatInput } = await import(pub('scripts/slash-commands.js'));
        await executeSlashCommandsOnChatInput('/failing');

        expect(loaded.toastr.error).toHaveBeenCalledTimes(1);
        const [toastHtml, , toastOptions] = loaded.toastr.error.mock.calls[0];
        toastOptions.onclick();
        const popupHtml = callGenericPopup.mock.calls[0][0];

        // What the page does with the string: toastr and the popup both put it in a node as markup.
        for (const html of [toastHtml, popupHtml]) {
            const container = document.createElement('div');
            container.innerHTML = html;
            expect(container.querySelector('img, b, svg, script, [onerror], [onload]')).toBeNull();
            expect(container.textContent).toContain('<img src=x onerror="globalThis.__stscriptXss = 1">');
            expect(container.textContent).toContain('<b>bad</b>');
        }
        expect(globalThis.__stscriptXss).toBeUndefined();
        document.querySelector('#form_sheld')?.remove();
    });

    test('tags.js escapes dynamic IDs and avoids jQuery HTML parsing in addTagsToEntity and removeTagFromEntity', async () => {
        const hostileGroup = 'grp"><img class="injected-xss" src=x onerror=1>';
        const hostileTagId = 'tag"><img class="injected-xss" src=x onerror=1>';

        const groupNode = document.createElement('div');
        groupNode.className = 'group_select';
        groupNode.setAttribute('grid', hostileGroup);
        const inlineTags = document.createElement('div');
        inlineTags.className = 'tags';
        const tagNode = document.createElement('span');
        tagNode.className = 'tag';
        tagNode.setAttribute('id', hostileTagId);
        inlineTags.appendChild(tagNode);
        groupNode.appendChild(inlineTags);
        document.body.appendChild(groupNode);

        const { tagsModule } = await importTagsModule({
            selected_group: hostileGroup,
            menu_type: 'group_edit',
        });

        const tag = { id: hostileTagId, name: 'Hostile', color: '', color2: '', folder_type: 'NONE' };
        tagsModule.tags.push(tag);

        expect(() => tagsModule.addTagsToEntity(tag, hostileGroup)).not.toThrow();
        expect(document.querySelectorAll('.injected-xss')).toHaveLength(0);

        expect(() => tagsModule.removeTagFromEntity(tag, hostileGroup)).not.toThrow();
        expect(document.querySelectorAll('.injected-xss')).toHaveLength(0);
        expect(inlineTags.querySelectorAll('.tag')).toHaveLength(0);

        const noSelectorLoaded = await importTagsModule({
            selected_group: null,
            this_chid: undefined,
            menu_type: '',
        });
        expect(() => noSelectorLoaded.tagsModule.removeTagFromEntity(tag, 'entity-1')).not.toThrow();

        const originalCss = globalThis.CSS;
        try {
            globalThis.CSS = {
                escape: str => String(str).replace(/^[0-9]|[^\w-]/g, ch => (
                    /^[0-9]$/.test(ch) ? `\\3${ch} ` : `\\${ch}`
                )),
            };
            const digitTagId = '0tag"x';
            const digitTag = { id: digitTagId, name: 'digit-tag' };
            const escapedTagNode = document.createElement('span');
            escapedTagNode.className = 'tag';
            escapedTagNode.setAttribute('id', digitTagId);
            inlineTags.appendChild(escapedTagNode);
            expect(() => tagsModule.removeTagFromEntity(digitTag, hostileGroup)).not.toThrow();
            expect(inlineTags.querySelectorAll('.tag')).toHaveLength(0);
        } finally {
            if (originalCss === undefined) {
                delete globalThis.CSS;
            } else {
                globalThis.CSS = originalCss;
            }
        }
    });

    test('volcengine.js escapes selected voice names before passing them to Popup.show.confirm', async () => {
        jest.resetModules();
        const jquerySource = readPublic('lib/jquery-3.5.1.min.js');
        if (typeof window.$ !== 'function') {
            (0, eval)(jquerySource);
        }
        globalThis.$ = window.$;
        globalThis.jQuery = window.jQuery;
        globalThis.toastr = { error: jest.fn(), info: jest.fn(), warning: jest.fn(), success: jest.fn() };

        const confirmMock = jest.fn(async () => 0);
        await jest.unstable_mockModule(pub('script.js'), () => ({
            event_types: {},
            eventSource: { on: jest.fn() },
            getRequestHeaders: jest.fn(() => ({})),
        }));
        await jest.unstable_mockModule(pub('scripts/secrets.js'), () => ({
            SECRET_KEYS: {},
            secret_state: {},
        }));
        await jest.unstable_mockModule(pub('scripts/extensions/tts/index.js'), () => ({
            saveTtsProviderSettings: jest.fn(),
            initVoiceMap: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({
            Popup: { show: { confirm: confirmMock } },
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
            confirmVerb: jest.fn(() => ({ okButton: 'Delete' })),
        }));
        await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
            t: (strings, ...values) => strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ''), ''),
        }));
        await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
            escapeHtml: str => String(str ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
        }));

        const select = document.createElement('select');
        select.id = 'volcengine-tts-voice-select';
        const option = document.createElement('option');
        option.value = '<img src=x onerror=alert(1)>';
        option.selected = true;
        select.appendChild(option);
        document.body.appendChild(select);

        const { VolcengineTtsProvider } = await import(pub('scripts/extensions/tts/volcengine.js'));
        const provider = new VolcengineTtsProvider();
        provider.settings = { customVoices: [] };
        await provider.deleteSelectedVoice();

        expect(confirmMock).toHaveBeenCalledTimes(1);
        const promptHeader = confirmMock.mock.calls[0][0];
        expect(promptHeader).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(promptHeader).not.toContain('<img');
    });

    test('source contracts hold across all hardened client sinks', () => {
        const inChatAgentsKit = readPublic('scripts/extensions/in-chat-agents/kit-generator.js');
        expect(inChatAgentsKit).toMatch(/import\s*\{[^}]*\bDOMPurify\b[^}]*\}\s*from\s*'\.\.\/\.\.\/\.\.\/lib\.js'/);
        expect(inChatAgentsKit).toContain('? DOMPurify.sanitize(renderedOutput)');

        const regexIndex = readPublic('scripts/extensions/regex/index.js');
        expect(regexIndex).toContain('highlightedOutput: escapeHtml(text)');
        expect(regexIndex).toContain('stepHeader.append($(\'<div class="warning_text text_rose-500"></div>\').text(result.error));');
        expect(regexIndex).not.toContain('highlightedOutput: text, error: err');

        const ttsIndex = readPublic('scripts/extensions/tts/index.js');
        expect(ttsIndex).toMatch(/import\s*\{[^}]*\bescapeHtml\b[^}]*\}\s*from\s*'\.\.\/\.\.\/utils\.js'/);
        expect(ttsIndex).toContain('<span id=\'tts_voicemap_char_${sanitizedName}\'>${escapeHtml(this.name)}</span>');

        const expressionsIndex = readPublic('scripts/extensions/expressions/index.js');
        expect(expressionsIndex).toMatch(/import\s*\{[^}]*\bescapeHtml\b[^}]*\}\s*from\s*'\.\.\/\.\.\/utils\.js'/);
        expect(expressionsIndex).toContain('escapeHtml(expressionListItem.attr(\'data-filename\'))');

        const openai = readPublic('scripts/openai.js');
        const vertexFnStart = openai.indexOf('function updateVertexAIServiceAccountStatus(');
        const vertexFnEnd = openai.indexOf('function updateFeatureSupportFlags()', vertexFnStart);
        const vertexFn = openai.slice(vertexFnStart, vertexFnEnd);
        expect(vertexFn).toContain('${escapeHtml(message)}');
        expect(vertexFn).not.toContain('${message}');

        const quickReply = readPublic('scripts/extensions/quick-reply/src/QuickReply.js');
        expect(quickReply).not.toContain('this.editorExecuteErrors.innerHTML = `');
        expect(quickReply).toContain('this.editorExecuteErrors.replaceChildren(');

        const powerUser = readPublic('scripts/power-user.js');
        // D8: the global Custom CSS switch writes an empty sheet when it is off.
        expect(powerUser).toContain('style.textContent = enabled ? power_user.custom_css : \'\';');
        expect(powerUser).not.toMatch(/style\.innerHTML\s*=/);

        const scriptJs = readPublic('script.js');
        expect(scriptJs).toContain('userName = String(userName).replace(/\\r?\\n/g, \' \');');
        expect(scriptJs).not.toContain('userName = String(userName).replace(\'\\n\', \' \');');
    });
});

describe('ReDoS hardening', () => {
    test('CUSTOM_MODEL_ICON_PATTERNS matches real models and avoids exponential backtracking', () => {
        const { block, entries } = extractCustomModelIconPatterns();
        expect(entries.length).toBeGreaterThanOrEqual(20);
        expect(block).not.toContain('(?:[-_.][\\w.-]+)*');

        const resolveIcon = modelName => entries.find(entry => entry.pattern.test(modelName))?.icon ?? null;
        expect(resolveIcon('minimax-m2.5')).toBe('minimax');
        expect(resolveIcon('minimax_01')).toBe('minimax');
        expect(resolveIcon('laguna-xs-v1.2')).toBe('poolside');
        expect(resolveIcon('meta-llama/llama-3.3-70b-instruct')).toBe('meta');
        expect(resolveIcon('amazon-nova-pro-v1')).toBe('nova');
        expect(resolveIcon('amazon.nova-lite')).toBe('nova');
        expect(resolveIcon('nova-premier-v1:0')).toBe('nova');
        expect(resolveIcon('allenai/olmo-2-32b')).toBe('ai2');
        expect(resolveIcon('nous-hermes-2-pro')).toBe('nousresearch');
        expect(resolveIcon('ibm-granite/granite-3.1-8b')).toBe('ibm');
        expect(resolveIcon('arcee-blitz')).toBe('arcee');
        expect(resolveIcon('mercury-coder-small')).toBe('inception');
        expect(resolveIcon('ernie-4.5-turbo')).toBe('baidu');
        expect(resolveIcon('solar-pro-2')).toBe('upstage');
        expect(resolveIcon('mimo-7b-rl')).toBe('xiaomi');
        expect(resolveIcon('long-cat-flash')).toBe('longcat');

        const adversarialInputs = [
            'minimax_' + '-'.repeat(10000) + '!',
            'amazon-nova-' + '-'.repeat(10000) + '!',
            'llama-' + '.'.repeat(10000) + '!',
            'laguna-xs-' + '-'.repeat(10000) + '!',
            'nova-pro-' + '-'.repeat(10000) + '!',
            'long-cat-' + '_'.repeat(10000) + '!',
        ];

        const start = performance.now();
        for (const input of adversarialInputs) {
            for (const entry of entries) {
                entry.pattern.test(input);
            }
        }
        const elapsedMs = performance.now() - start;
        expect(elapsedMs).toBeLessThan(50);
    });

    test('compileGeechanPrompt strips comment macros in linear time', () => {
        const normal = compileGeechanPrompt(
            {
                geechan_chatroom_prompt: 'Hi {{// hidden\nmultiline }} {{char}} and {{user}}{{//}}! {{#if .player-instructions}}[{{getvar::player-instructions}}]{{/if}} {{// trailing unclosed',
                custom_instructions: 'stay brief',
            },
            'Aster',
            'Kai',
        );
        expect(normal).toBe('Hi  Aster and Kai! [stay brief] {{// trailing unclosed');

        // An unclosed comment macro on every position: a lazy regex scans to the end from each one, so the cost grows with the square of the length.
        const adversarial = '{{//'.repeat(50_000);
        const start = performance.now();
        const result = compileGeechanPrompt({ geechan_chatroom_prompt: adversarial }, 'Aster', 'Kai');
        const elapsedMs = performance.now() - start;
        expect(result).toBe(adversarial);
        expect(elapsedMs).toBeLessThan(500);
    });
});
