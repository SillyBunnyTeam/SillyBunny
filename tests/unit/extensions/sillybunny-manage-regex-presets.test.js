/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

const extension_settings = { regex_presets: [] };
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings }));
const saveSettingsDebounced = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({ saveSettingsDebounced }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));

const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/regex-presets.js');

const preset = (id, name, isSelected = false) => ({ id, name, isSelected, global: [], scoped: [], preset: [] });
const deleteAction = adapter => adapter.actions.find(item => item.id === 'delete');

beforeEach(() => {
    jest.clearAllMocks();
    extension_settings.regex_presets = [preset('a', 'Alpha', true), preset('b', 'Beta'), preset('c', 'Gamma'), preset('d', 'Delta')];
});

describe('the regex presets adapter', () => {
    test('is titled by the heading of the block it opens from, and names its empty state', () => {
        const adapter = createAdapter('regex-presets');
        expect(adapter.id).toBe('regex-presets');
        expect(adapter.title()).toBe('Regex Presets');
        expect(adapter.emptyTitle()).toBe('No Regex Presets');
    });

    test('has Delete only, which a row removes with, and no header menu', () => {
        const adapter = createAdapter('regex-presets');
        expect(adapter.actions.map(item => item.id)).toEqual(['delete']);
        expect(deleteAction(adapter)).toMatchObject({ danger: true, remove: true });
        expect(adapter.collectionCommands).toBeUndefined();
    });

    test('lists the saved presets by id, marks the selected one as current and makes every one selectable', async () => {
        const items = await createAdapter('regex-presets').list();
        expect(items).toEqual([
            { key: 'a', label: 'Alpha', current: true },
            { key: 'b', label: 'Beta', current: false },
            { key: 'c', label: 'Gamma', current: false },
            { key: 'd', label: 'Delta', current: false },
        ]);
    });

    test('lists nothing when the settings hold no presets', async () => {
        extension_settings.regex_presets = [];
        expect(await createAdapter('regex-presets').list()).toEqual([]);
    });

    describe('Delete', () => {
        test('asks once, in the counted wording, and says which count of regex presets failed', () => {
            const action = deleteAction(createAdapter('regex-presets'));
            expect(action.confirm(1)).toEqual({ text: 'Delete this regex preset? This cannot be undone.', confirmLabel: 'Delete' });
            expect(action.confirm(3)).toEqual({ text: 'Delete 3 regex presets? This cannot be undone.', confirmLabel: 'Delete' });
            expect(action.failure(2, 5)).toBe('2 of 5 regex presets could not be deleted');
        });

        test('never names a preset in its alert', () => {
            const text = deleteAction(createAdapter('regex-presets')).confirm(2, ['a', 'b']).text;
            expect(text).not.toMatch(/Alpha|Beta/);
        });

        test('splices the presets from the settings, saves once, and tells the page', async () => {
            const heard = jest.fn();
            window.addEventListener('sb:regex-presets-changed', heard);
            const outcome = await deleteAction(createAdapter('regex-presets')).run(['b', 'c']);
            window.removeEventListener('sb:regex-presets-changed', heard);
            expect(outcome).toEqual({ done: ['b', 'c'], failed: [] });
            expect(extension_settings.regex_presets.map(item => item.id)).toEqual(['a', 'd']);
            expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
            expect(heard).toHaveBeenCalledTimes(1);
        });

        test('keeps the selected preset selected when it survives, although it is not the first', async () => {
            extension_settings.regex_presets[0].isSelected = false;
            extension_settings.regex_presets[1].isSelected = true;
            await deleteAction(createAdapter('regex-presets')).run(['c', 'd']);
            expect(extension_settings.regex_presets.map(item => [item.id, item.isSelected])).toEqual([['a', false], ['b', true]]);
        });

        test('selects the first preset when the selected one is deleted, as the single Delete does', async () => {
            extension_settings.regex_presets[2].isSelected = true;
            extension_settings.regex_presets[0].isSelected = false;
            await deleteAction(createAdapter('regex-presets')).run(['c']);
            expect(extension_settings.regex_presets.map(item => [item.id, item.isSelected])).toEqual([['a', true], ['b', false], ['d', false]]);
        });

        test('leaves nothing selected when the last preset goes', async () => {
            const outcome = await deleteAction(createAdapter('regex-presets')).run(['a', 'b', 'c', 'd']);
            expect(outcome.done).toHaveLength(4);
            expect(extension_settings.regex_presets).toEqual([]);
        });

        test('counts an id that no preset has as failed, and saves and announces nothing when none was deleted', async () => {
            const heard = jest.fn();
            window.addEventListener('sb:regex-presets-changed', heard);
            const outcome = await deleteAction(createAdapter('regex-presets')).run(['missing']);
            window.removeEventListener('sb:regex-presets-changed', heard);
            expect(outcome).toEqual({ done: [], failed: ['missing'] });
            expect(saveSettingsDebounced).not.toHaveBeenCalled();
            expect(heard).not.toHaveBeenCalled();
            expect(extension_settings.regex_presets).toHaveLength(4);
        });

        test('deletes the ones it has and reports the rest as failed', async () => {
            const outcome = await deleteAction(createAdapter('regex-presets')).run(['b', 'missing']);
            expect(outcome).toEqual({ done: ['b'], failed: ['missing'] });
        });
    });

    describe('open', () => {
        test('chooses the preset through the select of the block, as the drop-down does, and does nothing for the one that is chosen', async () => {
            const select = document.createElement('select');
            select.id = 'regex_presets';
            for (const item of extension_settings.regex_presets) select.append(new Option(item.name, item.id, item.isSelected, item.isSelected));
            document.body.replaceChildren(select);
            const changed = jest.fn();
            select.addEventListener('change', changed);
            const adapter = createAdapter('regex-presets');

            await adapter.open({ key: 'a', label: 'Alpha', current: true });
            expect(changed).not.toHaveBeenCalled();

            await adapter.open({ key: 'c', label: 'Gamma' });
            expect(select.value).toBe('c');
            expect(changed).toHaveBeenCalledTimes(1);
        });

        test('declines a preset that the select no longer has', async () => {
            document.body.replaceChildren(Object.assign(document.createElement('select'), { id: 'regex_presets' }));
            expect(await createAdapter('regex-presets').open({ key: 'zzz', label: 'Zzz' })).toBe(false);
        });
    });

    describe('subscribe', () => {
        test('follows the event that a delete sends, and stops when it is called off', () => {
            const adapter = createAdapter('regex-presets');
            const onChange = jest.fn();
            const stop = adapter.subscribe(onChange);
            window.dispatchEvent(new CustomEvent('sb:regex-presets-changed'));
            expect(onChange).toHaveBeenCalledTimes(1);
            stop();
            window.dispatchEvent(new CustomEvent('sb:regex-presets-changed'));
            expect(onChange).toHaveBeenCalledTimes(1);
        });
    });
});

describe('the wiring of the regex presets', () => {
    const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

    test('the registry maps regex-presets to the adapter module', () => {
        expect(read('public/scripts/sillybunny-manage/adapters/index.js')).toMatch(/'regex-presets':\s*\(\)\s*=>\s*import\('\.\/regex-presets\.js'\)/);
    });

    test('the select of the block carries the Manage marks, with a label that the page translates, under a SillyBunny marker', () => {
        const html = read('public/scripts/extensions/regex/dropdown.html');
        const select = html.match(/<select id="regex_presets"[^>]*>/)?.[0] ?? '';
        expect(select).toContain('data-sb-manage="regex-presets"');
        expect(select).toContain('data-sb-manage-label="Manage Regex Presets"');
        expect(select).toMatch(/data-i18n="[^"]*\[data-sb-manage-label\]Manage Regex Presets/);
        const lines = html.split('\n');
        const at = lines.findIndex(line => line.includes('id="regex_presets"'));
        expect(lines.slice(Math.max(0, at - 3), at).join('\n')).toContain('SillyBunny:');
    });

    test('init() listens for the change that a delete announces, under a SillyBunny marker', () => {
        const lines = read('public/scripts/extensions/regex/index.js').split('\n');
        const at = lines.findIndex(line => line.includes('\'sb:regex-presets-changed\''));
        expect(at).toBeGreaterThan(0);
        expect(lines.slice(Math.max(0, at - 3), at + 1).join('\n')).toContain('SillyBunny:');
    });
});
