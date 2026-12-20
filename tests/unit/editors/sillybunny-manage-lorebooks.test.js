/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { TextEncoder } from 'node:util';

// jsdom does not define it, and the archive helper that the export reuses reads it at load.
globalThis.TextEncoder ??= TextEncoder;

const worldNames = [];
const worldInfoState = { name: null };
const deleteWorldInfo = jest.fn(async () => true);
const loadWorldInfo = jest.fn(async name => ({ entries: {}, name }));
const openWorldInfoEditor = jest.fn(async () => true);
const worldInfo = { charLore: [] };
const books = { users: {} };
await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({
    world_names: worldNames,
    world_info: worldInfo,
    METADATA_KEY: 'world_info',
    deleteWorldInfo,
    loadWorldInfo,
    openWorldInfoEditor,
    getWorldInfoEditorState: () => ({ name: worldInfoState.name }),
}));
const chatMetadata = {};
const saveSettingsDebounced = jest.fn();
const characters = [];
await jest.unstable_mockModule('../../../public/script.js', () => ({ characters, chat_metadata: chatMetadata, saveSettingsDebounced }));
const powerUser = { personas: {}, persona_descriptions: {} };
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: powerUser }));
const listeners = new Map();
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    event_types: { WORLDINFO_UPDATED: 'updated', WORLDINFO_RENAMED: 'renamed', WORLDINFO_DELETED: 'deleted' },
    eventSource: {
        on: jest.fn((type, handler) => { listeners.set(type, [...(listeners.get(type) ?? []), handler]); }),
        removeListener: jest.fn((type, handler) => { listeners.set(type, (listeners.get(type) ?? []).filter(item => item !== handler)); }),
    },
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));
const confirmActiveEditorLeave = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({ confirmActiveEditorLeave }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-world-info-editor.js', () => ({
    collectWorldInfoUsers: name => books.users[name] ?? [],
}));
const download = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ download }));
const getWorldInfoExportText = jest.fn(async data => `export of ${data.name}`);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-world-info-export.js', () => ({ getWorldInfoExportText }));

const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/lorebooks.js');

const action = (adapter, id) => adapter.actions.find(item => item.id === id);
const emit = type => (listeners.get(type) ?? []).forEach(handler => handler());

let adapter;

beforeEach(() => {
    jest.clearAllMocks();
    worldNames.splice(0, worldNames.length, 'Alpha', 'Beta', 'Gamma', 'Delta');
    worldInfoState.name = null;
    worldInfo.charLore = [];
    books.users = {};
    delete chatMetadata.world_info;
    powerUser.personas = {};
    powerUser.persona_descriptions = {};
    characters.length = 0;
    listeners.clear();
    document.body.replaceChildren();
    deleteWorldInfo.mockImplementation(async () => true);
    loadWorldInfo.mockImplementation(async name => ({ entries: {}, name }));
    openWorldInfoEditor.mockImplementation(async () => true);
    confirmActiveEditorLeave.mockImplementation(async () => true);
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    adapter = createAdapter('lorebooks');
});

describe('the lorebooks adapter', () => {
    test('is titled Worlds/Lorebooks and lists every book, marking the one open in the editor', async () => {
        worldInfoState.name = 'Beta';
        expect(adapter.id).toBe('lorebooks');
        expect(adapter.title()).toBe('Worlds/Lorebooks');
        expect(adapter.emptyTitle()).toBe('No Lorebooks');
        const items = await adapter.list();
        expect(items.map(item => item.label)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
        expect(items.map(item => item.key)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
        expect(items.filter(item => item.current).map(item => item.key)).toEqual(['Beta']);
        expect(items.every(item => item.selectable !== false)).toBe(true);
    });

    test('has Delete, which a row removes with, and Export, and no Rename', () => {
        expect(adapter.actions.map(item => item.id)).toEqual(['delete', 'export']);
        expect(action(adapter, 'delete').remove).toBe(true);
        expect(action(adapter, 'delete').danger).toBe(true);
        expect(action(adapter, 'export').remove).toBeFalsy();
        expect(adapter.rename).toBeUndefined();
    });

    test('redraws when a book is created, imported, renamed or deleted, and stops when unsubscribed', () => {
        const onChange = jest.fn();
        const unsubscribe = adapter.subscribe(onChange);
        for (const type of ['updated', 'renamed', 'deleted']) emit(type);
        expect(onChange).toHaveBeenCalledTimes(3);
        unsubscribe();
        for (const type of ['updated', 'renamed', 'deleted']) emit(type);
        expect(onChange).toHaveBeenCalledTimes(3);
    });

    test('redraws when the editor lists its books again, which is when a new book gets its name, and stops when unsubscribed', async () => {
        const select = document.createElement('select');
        select.id = 'world_editor_select';
        document.body.append(select);
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        const onChange = jest.fn();
        const unsubscribe = adapter.subscribe(onChange);
        select.append(new Option('Alpha', '0'), new Option('Epsilon', '1'));
        await flush();
        expect(onChange).toHaveBeenCalledTimes(1);
        unsubscribe();
        select.append(new Option('Zeta', '2'));
        await flush();
        expect(onChange).toHaveBeenCalledTimes(1);
    });

    describe('opening a book', () => {
        test('opens it in the editor after the leave guard', async () => {
            expect(await adapter.open({ key: 'Gamma' })).toBeUndefined();
            expect(confirmActiveEditorLeave).toHaveBeenCalledTimes(1);
            expect(openWorldInfoEditor).toHaveBeenCalledWith('Gamma');
        });

        test('declines when the user keeps the unsaved edits, so the window stays', async () => {
            confirmActiveEditorLeave.mockImplementation(async () => false);
            expect(await adapter.open({ key: 'Gamma' })).toBe(false);
            expect(openWorldInfoEditor).not.toHaveBeenCalled();
        });

        test('declines when the editor cannot show the book', async () => {
            openWorldInfoEditor.mockImplementation(async () => false);
            expect(await adapter.open({ key: 'Gamma' })).toBe(false);
        });

        test('does nothing for the book that is already open, and the window closes', async () => {
            worldInfoState.name = 'Gamma';
            expect(await adapter.open({ key: 'Gamma' })).toBeUndefined();
            expect(confirmActiveEditorLeave).not.toHaveBeenCalled();
            expect(openWorldInfoEditor).not.toHaveBeenCalled();
        });
    });

    describe('the header commands', () => {
        test('are New and Import World Info, the two commands of the book switcher', () => {
            expect(adapter.collectionCommands().map(item => item.label)).toEqual(['New', 'Import World Info']);
        });

        test('press the editor\'s own buttons, after the leave guard', async () => {
            document.body.innerHTML = '<div id="world_create_button"></div><div id="world_import_button"></div>';
            const create = jest.fn();
            const importBooks = jest.fn();
            document.getElementById('world_create_button').addEventListener('click', create);
            document.getElementById('world_import_button').addEventListener('click', importBooks);
            const [newItem, importItem] = adapter.collectionCommands();
            await newItem.onSelect();
            expect(create).toHaveBeenCalledTimes(1);
            await importItem.onSelect();
            expect(importBooks).toHaveBeenCalledTimes(1);
            expect(confirmActiveEditorLeave).toHaveBeenCalledTimes(2);
        });

        test('press nothing when the user keeps the unsaved edits', async () => {
            document.body.innerHTML = '<div id="world_create_button"></div>';
            const create = jest.fn();
            document.getElementById('world_create_button').addEventListener('click', create);
            confirmActiveEditorLeave.mockImplementation(async () => false);
            await adapter.collectionCommands()[0].onSelect();
            expect(create).not.toHaveBeenCalled();
        });
    });

    describe('Delete', () => {
        const del = () => action(adapter, 'delete');

        test('words the lorebook confirmation from the count: one, then several', () => {
            expect(del().confirm(1, ['Alpha'])).toEqual({ text: 'Delete this lorebook? This cannot be undone.', confirmLabel: 'Delete' });
            expect(del().confirm(3, ['Alpha', 'Beta', 'Gamma']).text).toBe('Delete 3 lorebooks? This cannot be undone.');
        });

        test('adds a counted sentence for one lorebook that a character links to', () => {
            books.users.Alpha = [{ value: 'character:a.png', relation: 'primary' }];
            expect(del().confirm(1, ['Alpha']).text).toBe('Delete this lorebook? This cannot be undone. It is linked to a character, persona or chat.');
        });

        test('counts the selected lorebooks that characters, personas or the open chat link to', () => {
            books.users.Alpha = [{ value: 'character:a.png' }];
            books.users.Beta = [{ value: 'persona:p.png' }];
            chatMetadata.world_info = 'Gamma';
            expect(del().confirm(4, ['Alpha', 'Beta', 'Gamma', 'Delta']).text)
                .toBe('Delete 4 lorebooks? This cannot be undone. 3 of them are linked to a character, persona or chat.');
            expect(del().confirm(2, ['Beta', 'Delta']).text)
                .toBe('Delete 2 lorebooks? This cannot be undone. 1 of them is linked to a character, persona or chat.');
        });

        test('adds no sentence when none of the selected lorebooks is linked, and never holds a name', () => {
            books.users.Delta = [{ value: 'character:d.png' }];
            const { text } = del().confirm(2, ['Alpha', 'Beta']);
            expect(text).toBe('Delete 2 lorebooks? This cannot be undone.');
            for (const name of ['Alpha', 'Beta']) expect(del().confirm(1, [name]).text).not.toContain(name);
        });

        test('deletes each book, and reports the ones the server refused', async () => {
            deleteWorldInfo.mockImplementation(async name => name !== 'Beta');
            const outcome = await del().run(['Alpha', 'Beta', 'Gamma']);
            expect(deleteWorldInfo.mock.calls.map(call => call[0])).toEqual(['Alpha', 'Beta', 'Gamma']);
            expect(outcome).toEqual({ done: ['Alpha', 'Gamma'], failed: ['Beta'] });
        });

        test('unlinks a deleted book from every character that held it as an extra, and saves once', async () => {
            worldInfo.charLore = [
                { name: 'a', extraBooks: ['Alpha', 'Beta'] },
                { name: 'b', extraBooks: ['Alpha'] },
                { name: 'c', extraBooks: ['Delta'] },
            ];
            await del().run(['Alpha', 'Gamma']);
            expect(worldInfo.charLore).toEqual([
                { name: 'a', extraBooks: ['Beta'] },
                { name: 'c', extraBooks: ['Delta'] },
            ]);
            expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
        });

        test('leaves the links of a book that was not deleted', async () => {
            worldInfo.charLore = [{ name: 'a', extraBooks: ['Beta'] }];
            deleteWorldInfo.mockImplementation(async () => false);
            const outcome = await del().run(['Beta']);
            expect(outcome.failed).toEqual(['Beta']);
            expect(worldInfo.charLore).toEqual([{ name: 'a', extraBooks: ['Beta'] }]);
            expect(saveSettingsDebounced).not.toHaveBeenCalled();
        });

        test('does not save settings when no character held a deleted book', async () => {
            worldInfo.charLore = [{ name: 'a', extraBooks: ['Delta'] }];
            await del().run(['Alpha']);
            expect(saveSettingsDebounced).not.toHaveBeenCalled();
        });

        test('fails a book whose deletion throws and goes on with the rest', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            deleteWorldInfo.mockImplementation(async name => { if (name === 'Alpha') throw new Error('offline'); return true; });
            expect(await del().run(['Alpha', 'Beta'])).toEqual({ done: ['Beta'], failed: ['Alpha'] });
        });

        test('asks the leave guard first when the open book is among those to delete, and cancels when refused', async () => {
            worldInfoState.name = 'Beta';
            expect(await del().choose(['Alpha', 'Beta'], {})).toBe(true);
            expect(confirmActiveEditorLeave).toHaveBeenCalledTimes(1);
            confirmActiveEditorLeave.mockImplementation(async () => false);
            expect(await del().choose(['Beta'], {})).toBeNull();
        });

        test('asks no guard when the open book is not among those to delete', async () => {
            worldInfoState.name = 'Delta';
            expect(await del().choose(['Alpha'], {})).toBe(true);
            expect(confirmActiveEditorLeave).not.toHaveBeenCalled();
        });
    });

    describe('Export', () => {
        const exporter = () => action(adapter, 'export');
        class FakeZip {
            constructor() { this.files = new Map(); FakeZip.last = this; }
            file(name, data) { this.files.set(name, data); }
            async generateAsync() { return new Uint8Array([80, 75]); }
        }

        beforeEach(() => { globalThis.JSZip = FakeZip; });

        test('has no alert: it destroys nothing', () => {
            expect(exporter().confirm).toBeUndefined();
        });

        test('one book downloads the file that the editor\'s own export gives', async () => {
            const outcome = await exporter().run(['Alpha']);
            expect(download).toHaveBeenCalledWith('export of Alpha', 'Alpha.json', 'application/json');
            expect(outcome).toEqual({ done: ['Alpha'], failed: [] });
        });

        test('several books download one ZIP of those files', async () => {
            const outcome = await exporter().run(['Alpha', 'Beta']);
            expect(download).toHaveBeenCalledTimes(1);
            const [blob, fileName, type] = download.mock.calls[0];
            expect(fileName).toBe('Lorebooks.zip');
            expect(type).toBe('application/zip');
            expect(blob).toBeInstanceOf(Blob);
            expect([...FakeZip.last.files]).toEqual([['Alpha.json', 'export of Alpha'], ['Beta.json', 'export of Beta']]);
            expect(outcome).toEqual({ done: ['Alpha', 'Beta'], failed: [] });
        });

        test('gives two books with names that differ only in case their own file names in the ZIP', async () => {
            await exporter().run(['Alpha', 'alpha']);
            expect([...FakeZip.last.files.keys()]).toEqual(['Alpha.json', 'alpha (2).json']);
        });

        test('a book that cannot be read fails and the others still export', async () => {
            loadWorldInfo.mockImplementation(async name => (name === 'Beta' ? null : { entries: {}, name }));
            const outcome = await exporter().run(['Alpha', 'Beta', 'Gamma']);
            expect(outcome).toEqual({ done: ['Alpha', 'Gamma'], failed: ['Beta'] });
            expect([...FakeZip.last.files.keys()]).toEqual(['Alpha.json', 'Gamma.json']);
        });

        test('fails every book when none can be read, and downloads nothing', async () => {
            loadWorldInfo.mockImplementation(async () => null);
            expect(await exporter().run(['Alpha', 'Beta'])).toEqual({ done: [], failed: ['Alpha', 'Beta'] });
            expect(download).not.toHaveBeenCalled();
        });
    });
});

describe('the failure sentences of the lorebooks actions', () => {
    test('say how many of how many lorebooks could not be deleted or exported', async () => {
        const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/lorebooks.js');
        const actions = Object.fromEntries(createAdapter('lorebooks').actions.map(action => [action.id, action]));
        expect(actions.delete.failure(2, 5)).toBe('2 of 5 lorebooks could not be deleted');
        expect(actions.export.failure(1, 3)).toBe('1 of 3 lorebooks could not be exported');
    });
});

