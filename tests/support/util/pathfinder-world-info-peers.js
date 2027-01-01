import { jest } from '@jest/globals';

export function createWorldInfoPeerMocks() {
    return {
        'scripts/sillybunny-editor/banner.js': {
            createBanner: jest.fn(() => ({
                element: document.createElement('div'),
                setTitle: jest.fn(),
                show: jest.fn(),
                hide: jest.fn(),
            })),
        },
        'scripts/sillybunny-world-info-editor.js': {
            initWorldInfoEditor: jest.fn(),
            openWorldInfoEntryEditor: jest.fn(),
            closeWorldInfoEntryEditor: jest.fn(),
            refreshWorldInfoEditorList: jest.fn(),
            isWorldInfoEditorOpen: jest.fn(() => false),
            syncWorldInfoEntryEditorSelection: jest.fn(),
        },
        'scripts/slash-commands/SlashCommandParser.js': {
            SlashCommandParser: {
                addCommandObject: jest.fn(),
                addCommand: jest.fn(),
                commands: {},
            },
        },
        'scripts/slash-commands/SlashCommand.js': { SlashCommand: { fromProps: p => p } },
        'scripts/slash-commands/SlashCommandArgument.js': {
            ARGUMENT_TYPE: { STRING: 'string', BOOLEAN: 'boolean', NUMBER: 'number', LIST: 'list', DICTIONARY: 'dictionary', CLOSURE: 'closure', SUBCOMMAND: 'subcommand', RANGE: 'range' },
            SlashCommandArgument: class { static fromProps(p) { return p; } },
            SlashCommandNamedArgument: class { static fromProps(p) { return p; } },
        },
        'scripts/slash-commands/SlashCommandEnumValue.js': {
            SlashCommandEnumValue: class {},
            enumTypes: { enum: 'enum', name: 'name', command: 'command' },
        },
        'scripts/slash-commands/SlashCommandCommonEnumsProvider.js': {
            commonEnumProviders: new Proxy({}, { get: () => () => () => [] }),
            enumIcons: new Proxy({}, { get: (_t, prop) => (prop === 'getDataTypeIcon' ? () => '' : '') }),
        },
        'scripts/slash-commands/SlashCommandClosure.js': { SlashCommandClosure: class {} },
        'scripts/sillybunny-version-map.js': { mapSillyBunnyVersionToStEquivalent: value => value },
        'scripts/sillybunny-editor/adapters/utility-dialogs.js': { iconPickerOptions: () => ({}) },
    };
}
