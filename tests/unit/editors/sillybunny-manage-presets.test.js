/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';

// jsdom does not define it, and the archive helper that the export reuses reads it at load.
globalThis.TextEncoder ??= TextEncoder;
(0, eval)(readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8'));
globalThis.$ = globalThis.window.jQuery;

const managers = new Map();
await jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({ getPresetManager: id => managers.get(id) ?? null }));
const saveSettingsDebounced = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({ saveSettingsDebounced }));
const emit = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    event_types: { PRESET_DELETED: 'preset_deleted' },
    eventSource: { emit },
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
}));
const download = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ download }));

const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/presets.js');

const IDS = ['openai', 'textgenerationwebui', 'kobold', 'novel', 'sysprompt', 'instruct', 'context', 'reasoning'];
const TEMPLATE_IDS = ['instruct', 'context', 'reasoning'];
const action = (adapter, id) => adapter.actions.find(item => item.id === id);

/** A preset manager over a real select, which is all that the adapter reads. `values` maps a name to its option value. */
function addManager(apiId, { names = ['Alpha', 'Beta', 'Gamma', 'Delta'], selected = names[0], values = {} } = {}) {
    const select = document.createElement('select');
    for (const name of names) {
        const option = new Option(name, values[name] ?? name);
        option.selected = name === selected;
        select.append(option);
    }
    document.body.append(select);
    const stored = new Map(names.map(name => [name, { name, stored: true }]));
    const manager = {
        apiId,
        select: $(select),
        getSelectedPresetName: () => select.selectedOptions[0]?.text ?? '',
        getCompletionPresetByName: jest.fn(name => stored.get(name)),
        getPresetSettings: jest.fn(name => ({ name, live: true })),
        deletePreset: jest.fn(async () => true),
        element: select,
        stored,
    };
    managers.set(apiId, manager);
    return manager;
}

beforeEach(() => {
    jest.clearAllMocks();
    managers.clear();
    document.body.replaceChildren();
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the presets adapter', () => {
    test.each([
        ['openai', 'Chat Completion Presets'],
        ['textgenerationwebui', 'Text Completion Presets'],
        ['kobold', 'Kobold Presets'],
        ['novel', 'NovelAI Presets'],
        ['sysprompt', 'System Prompt'],
        ['instruct', 'Instruct Template'],
        ['context', 'Context Template'],
        ['reasoning', 'Reasoning Template'],
    ])('%s reuses the heading of its settings as the window title: %s', (id, title) => {
        const adapter = createAdapter(id);
        expect(adapter.id).toBe(id);
        expect(adapter.title()).toBe(title);
    });

    test('names the empty state by what the kind holds', () => {
        expect(createAdapter('kobold').emptyTitle()).toBe('No Presets');
        expect(createAdapter('instruct').emptyTitle()).toBe('No Templates');
    });

    test.each(IDS.filter(id => id !== 'openai'))('%s has Delete, which a row removes with, and Export, and no header menu', id => {
        const adapter = createAdapter(id);
        expect(adapter.actions.map(item => item.id)).toEqual(['delete', 'export']);
        expect(action(adapter, 'delete')).toMatchObject({ danger: true, remove: true });
        expect(adapter.collectionCommands).toBeUndefined();
    });

    test('Chat Completion presets have Delete only, because their export asks about proxy and secret fields', () => {
        expect(createAdapter('openai').actions.map(item => item.id)).toEqual(['delete']);
    });

    describe('the failure sentences', () => {
        test('say how many of how many presets of a backend kind could not be deleted or exported', () => {
            const actions = Object.fromEntries(createAdapter('kobold').actions.map(item => [item.id, item]));
            expect(actions.delete.failure(2, 5)).toBe('2 of 5 presets could not be deleted');
            expect(actions.export.failure(1, 3)).toBe('1 of 3 presets could not be exported');
        });

        test('say how many of how many templates of a template kind could not be deleted or exported', () => {
            const actions = Object.fromEntries(createAdapter('instruct').actions.map(item => [item.id, item]));
            expect(actions.delete.failure(2, 5)).toBe('2 of 5 templates could not be deleted');
            expect(actions.export.failure(1, 3)).toBe('1 of 3 templates could not be exported');
        });

        test('are there for Delete of a Chat Completion preset, which has no Export', () => {
            const [remove] = createAdapter('openai').actions;
            expect(remove.failure(1, 4)).toBe('1 of 4 presets could not be deleted');
        });
    });

    describe('the list', () => {
        test('holds every option of the preset select, in its order, and marks the selected one as current', async () => {
            addManager('kobold', { selected: 'Gamma' });
            const items = await createAdapter('kobold').list();
            expect(items.map(item => item.key)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
            expect(items.map(item => item.label)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
            expect(items.filter(item => item.current).map(item => item.key)).toEqual(['Gamma']);
            expect(items.every(item => item.selectable !== false)).toBe(true);
        });

        test('keeps the built-in gui option out of every action, with the reason on the row', async () => {
            addManager('kobold', { names: ['GUI KoboldAI Settings', 'Mine'], values: { 'GUI KoboldAI Settings': 'gui', Mine: '0' } });
            const [gui, mine] = await createAdapter('kobold').list();
            expect(gui).toMatchObject({ key: 'GUI KoboldAI Settings', selectable: false, badge: 'Built-in' });
            expect(mine.selectable).not.toBe(false);
            expect(mine.badge).toBeUndefined();
        });

        test('keeps the exact name of a preset, with two spaces in a row', async () => {
            addManager('novel', { names: ['A  B', 'A B'] });
            expect((await createAdapter('novel').list()).map(item => item.key)).toEqual(['A  B', 'A B']);
        });

        test('counts a name that two options share once', async () => {
            addManager('novel', { names: ['Same', 'Same', 'Other'] });
            expect((await createAdapter('novel').list()).map(item => item.key)).toEqual(['Same', 'Other']);
        });

        test('is empty for a kind that has no preset manager', async () => {
            expect(await createAdapter('openai').list()).toEqual([]);
        });
    });

    describe('subscribe', () => {
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));

        test('redraws when a preset is added, removed or chosen, and stops when unsubscribed', async () => {
            const { element } = addManager('textgenerationwebui');
            const onChange = jest.fn();
            const unsubscribe = createAdapter('textgenerationwebui').subscribe(onChange);
            element.append(new Option('Epsilon', 'Epsilon'));
            await flush();
            expect(onChange).toHaveBeenCalledTimes(1);
            element.options[1].remove();
            await flush();
            expect(onChange).toHaveBeenCalledTimes(2);
            element.dispatchEvent(new Event('change', { bubbles: true }));
            expect(onChange).toHaveBeenCalledTimes(3);
            unsubscribe();
            element.append(new Option('Zeta', 'Zeta'));
            element.dispatchEvent(new Event('change', { bubbles: true }));
            await flush();
            expect(onChange).toHaveBeenCalledTimes(3);
        });

        test('redraws when a preset is renamed in place', async () => {
            const { element } = addManager('textgenerationwebui');
            const onChange = jest.fn();
            createAdapter('textgenerationwebui').subscribe(onChange);
            element.options[2].textContent = 'Renamed';
            await flush();
            expect(onChange).toHaveBeenCalled();
        });
    });

    describe('opening a preset', () => {
        test('chooses it as the drop-down does: the select takes the value, with an input and a change event', async () => {
            const { element } = addManager('openai', { values: { Alpha: '0', Beta: '1', Gamma: '2', Delta: '3' } });
            const seen = [];
            element.addEventListener('input', () => seen.push(['input', element.value]));
            element.addEventListener('change', () => seen.push(['change', element.value]));
            expect(await createAdapter('openai').open({ key: 'Gamma' })).toBeUndefined();
            expect(seen).toEqual([['input', '2'], ['change', '2']]);
        });

        test('does nothing for the preset that is already chosen, and the window closes', async () => {
            const { element } = addManager('openai', { selected: 'Beta' });
            const listener = jest.fn();
            element.addEventListener('change', listener);
            expect(await createAdapter('openai').open({ key: 'Beta' })).toBeUndefined();
            expect(listener).not.toHaveBeenCalled();
        });

        test('keeps the window open when the unsaved-changes guard put the old choice back', async () => {
            const { element } = addManager('openai');
            element.addEventListener('change', () => { element.value = 'Alpha'; });
            expect(await createAdapter('openai').open({ key: 'Gamma' })).toBe(false);
        });

        test('finds a preset by its exact name, with two spaces in a row', async () => {
            const { element } = addManager('openai', { names: ['Alpha', 'A B', 'A  B'] });
            expect(await createAdapter('openai').open({ key: 'A  B' })).toBeUndefined();
            expect(element.selectedIndex).toBe(2);
        });

        test('declines a preset that is no longer in the select', async () => {
            addManager('openai');
            expect(await createAdapter('openai').open({ key: 'Gone' })).toBe(false);
        });
    });

    describe('Delete', () => {
        const del = id => action(createAdapter(id), 'delete');

        test.each(['openai', 'textgenerationwebui', 'kobold', 'novel', 'sysprompt'])('%s words the confirmation with the noun preset', id => {
            expect(del(id).confirm(1, ['Alpha'])).toEqual({ text: 'Delete this preset? This cannot be undone.', confirmLabel: 'Delete' });
            expect(del(id).confirm(3, ['Alpha', 'Beta', 'Gamma']).text).toBe('Delete 3 presets? This cannot be undone.');
        });

        test.each(TEMPLATE_IDS)('%s words the confirmation with the noun template', id => {
            expect(del(id).confirm(1, ['Alpha']).text).toBe('Delete this template? This cannot be undone.');
            expect(del(id).confirm(2, ['Alpha', 'Beta']).text).toBe('Delete 2 templates? This cannot be undone.');
        });

        test('never holds a name', () => {
            expect(del('kobold').confirm(2, ['Secret', 'Other']).text).not.toMatch(/Secret|Other/);
        });

        test('deletes through the manager, announces each deletion, and saves the settings once', async () => {
            const manager = addManager('kobold');
            const outcome = await del('kobold').run(['Beta', 'Gamma']);
            expect(manager.deletePreset.mock.calls).toEqual([['Beta'], ['Gamma']]);
            expect(outcome).toEqual({ done: ['Beta', 'Gamma'], failed: [] });
            expect(emit.mock.calls).toEqual([
                ['preset_deleted', { apiId: 'kobold', name: 'Beta' }],
                ['preset_deleted', { apiId: 'kobold', name: 'Gamma' }],
            ]);
            expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
        });

        test('reports the presets that the server refused, and announces only the deleted ones', async () => {
            const manager = addManager('novel');
            manager.deletePreset.mockImplementation(async name => name !== 'Beta');
            const outcome = await del('novel').run(['Alpha', 'Beta']);
            expect(outcome).toEqual({ done: ['Alpha'], failed: ['Beta'] });
            expect(emit.mock.calls.map(call => call[1].name)).toEqual(['Alpha']);
        });

        test('saves nothing when nothing was deleted', async () => {
            const manager = addManager('novel');
            manager.deletePreset.mockImplementation(async () => false);
            expect(await del('novel').run(['Alpha'])).toEqual({ done: [], failed: ['Alpha'] });
            expect(saveSettingsDebounced).not.toHaveBeenCalled();
            expect(emit).not.toHaveBeenCalled();
        });

        test('a delete that throws fails that preset, and the next one still goes', async () => {
            const manager = addManager('novel');
            manager.deletePreset.mockImplementationOnce(async () => { throw new Error('offline'); });
            expect(await del('novel').run(['Alpha', 'Beta'])).toEqual({ done: ['Beta'], failed: ['Alpha'] });
        });

        test('fails every preset when the manager is gone', async () => {
            expect(await del('novel').run(['Alpha', 'Beta'])).toEqual({ done: [], failed: ['Alpha', 'Beta'] });
        });
    });

    describe('Export', () => {
        const exporter = id => action(createAdapter(id), 'export');
        class FakeZip {
            constructor() { this.files = new Map(); FakeZip.last = this; }
            file(name, data) { this.files.set(name, data); }
            async generateAsync() { return new Uint8Array([80, 75]); }
        }

        beforeEach(() => { globalThis.JSZip = FakeZip; });

        test('has no alert: it destroys nothing', () => {
            expect(exporter('kobold').confirm).toBeUndefined();
        });

        test('one preset downloads the file of the single export: its stored settings, indented by four', async () => {
            addManager('kobold');
            const outcome = await exporter('kobold').run(['Beta']);
            expect(download).toHaveBeenCalledWith(JSON.stringify({ name: 'Beta', stored: true }, null, 4), 'Beta.json', 'application/json');
            expect(outcome).toEqual({ done: ['Beta'], failed: [] });
        });

        test('the chosen preset exports its live settings, as the single export does, so unsaved edits are kept', async () => {
            const manager = addManager('kobold', { selected: 'Alpha' });
            await exporter('kobold').run(['Alpha']);
            expect(manager.getPresetSettings).toHaveBeenCalledWith('Alpha');
            expect(JSON.parse(download.mock.calls[0][0])).toEqual({ name: 'Alpha', live: true });
        });

        test('several presets download one ZIP of those files, named for the window', async () => {
            addManager('instruct');
            const outcome = await exporter('instruct').run(['Beta', 'Gamma']);
            expect(download).toHaveBeenCalledTimes(1);
            const [blob, fileName, type] = download.mock.calls[0];
            expect(fileName).toBe('Instruct Template.zip');
            expect(type).toBe('application/zip');
            expect(blob).toBeInstanceOf(Blob);
            expect([...FakeZip.last.files.keys()]).toEqual(['Beta.json', 'Gamma.json']);
            expect(outcome).toEqual({ done: ['Beta', 'Gamma'], failed: [] });
        });

        test('a preset that cannot be read fails and the others still export', async () => {
            const manager = addManager('textgenerationwebui');
            manager.stored.delete('Beta');
            const outcome = await exporter('textgenerationwebui').run(['Beta', 'Gamma', 'Delta']);
            expect(outcome).toEqual({ done: ['Gamma', 'Delta'], failed: ['Beta'] });
            expect([...FakeZip.last.files.keys()]).toEqual(['Gamma.json', 'Delta.json']);
        });

        test('fails every preset when none can be read, and downloads nothing', async () => {
            expect(await exporter('textgenerationwebui').run(['Alpha', 'Beta'])).toEqual({ done: [], failed: ['Alpha', 'Beta'] });
            expect(download).not.toHaveBeenCalled();
        });
    });
});
