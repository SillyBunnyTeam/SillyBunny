/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));
const downloadJsonFiles = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-manage/export-files.js', () => ({ downloadJsonFiles }));

/** A set that serialises as upstream's does, and the list the extension keeps. */
const sets = [];
const makeSet = name => ({ name, toJSON() { return { version: 2, name, qrList: [] }; } });
await jest.unstable_mockModule('../../../public/scripts/extensions/quick-reply/src/QuickReplySet.js', () => ({
    QuickReplySet: {
        get list() { return sets; },
        get: name => sets.find(set => set.name === name),
    },
}));
const quickReplyApi = {
    listSets: jest.fn(() => sets.map(set => set.name)),
    deleteSet: jest.fn(async name => {
        const index = sets.findIndex(set => set.name === name);
        if (index === -1) throw new Error(`No quick reply set with name "${name}" found.`);
        sets.splice(index, 1);
    }),
};
await jest.unstable_mockModule('../../../public/scripts/extensions/quick-reply/index.js', () => ({ quickReplyApi }));

const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/quick-reply-sets.js');

const action = (adapter, id) => adapter.actions.find(item => item.id === id);

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
    sets.splice(0, sets.length, makeSet('Alpha'), makeSet('Beta'), makeSet('Gamma'));
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

function addEditorSelect(value) {
    const select = document.createElement('select');
    select.id = 'qr--set';
    for (const set of sets) select.append(new Option(set.name, set.name));
    select.value = value;
    document.body.append(select);
    return select;
}

describe('the Quick Reply sets adapter', () => {
    test('is titled Quick Reply Sets and offers Export and Delete', () => {
        const adapter = createAdapter('quick-reply-sets');
        expect(adapter.title()).toBe('Quick Reply Sets');
        expect(adapter.emptyTitle()).toBe('No Quick Reply Sets');
        expect(adapter.actions.map(item => item.id)).toEqual(['delete', 'export']);
        expect(action(adapter, 'delete')).toMatchObject({ danger: true, remove: true });
    });

    test('lists the sets with the one the editor shows as current', async () => {
        addEditorSelect('Beta');
        expect(await createAdapter('quick-reply-sets').list()).toEqual([
            { key: 'Alpha', label: 'Alpha', current: false },
            { key: 'Beta', label: 'Beta', current: true },
            { key: 'Gamma', label: 'Gamma', current: false },
        ]);
    });

    test('lists the sets when the editor is not on the page', async () => {
        const items = await createAdapter('quick-reply-sets').list();
        expect(items.map(item => item.key)).toEqual(['Alpha', 'Beta', 'Gamma']);
        expect(items.some(item => item.current)).toBe(false);
    });

    describe('open', () => {
        test('picks the set in the editor with input and change', async () => {
            const select = addEditorSelect('Alpha');
            const seen = [];
            for (const type of ['input', 'change']) select.addEventListener(type, () => seen.push(type));
            const result = await createAdapter('quick-reply-sets').open({ key: 'Gamma' });
            expect(select.value).toBe('Gamma');
            expect(seen).toEqual(['input', 'change']);
            expect(result).toBeUndefined();
        });

        test('does nothing for the set that the editor already shows', async () => {
            const select = addEditorSelect('Beta');
            const onChange = jest.fn();
            select.addEventListener('change', onChange);
            expect(await createAdapter('quick-reply-sets').open({ key: 'Beta' })).toBeUndefined();
            expect(onChange).not.toHaveBeenCalled();
        });

        test('declines for a set the editor does not hold, or when the editor is missing', async () => {
            expect(await createAdapter('quick-reply-sets').open({ key: 'Alpha' })).toBe(false);
            addEditorSelect('Alpha');
            expect(await createAdapter('quick-reply-sets').open({ key: 'Gone' })).toBe(false);
        });
    });

    describe('Delete', () => {
        const run = keys => action(createAdapter('quick-reply-sets'), 'delete').run(keys);

        test('words the alert with the counts only', () => {
            const { confirm } = action(createAdapter('quick-reply-sets'), 'delete');
            expect(confirm(1, ['Alpha'])).toEqual({ text: 'Delete this Quick Reply set? This cannot be undone.', confirmLabel: 'Delete' });
            expect(confirm(4, ['a', 'b', 'c', 'd']).text).toBe('Delete 4 Quick Reply sets? This cannot be undone.');
        });

        test('words the failure with the pattern of the other collections', () => {
            expect(action(createAdapter('quick-reply-sets'), 'delete').failure(1, 3)).toBe('1 of 3 Quick Reply sets could not be deleted');
        });

        test('deletes each set through the API, which unlinks it everywhere', async () => {
            const outcome = await run(['Alpha', 'Gamma']);
            expect(quickReplyApi.deleteSet.mock.calls.map(([name]) => name)).toEqual(['Alpha', 'Gamma']);
            expect(outcome).toEqual({ done: ['Alpha', 'Gamma'], failed: [] });
            expect(sets.map(set => set.name)).toEqual(['Beta']);
        });

        test('counts a set that is still listed afterwards as failed, since the API answers nothing when the server refuses', async () => {
            quickReplyApi.deleteSet.mockImplementationOnce(async () => {});
            const outcome = await run(['Alpha', 'Beta']);
            expect(outcome).toEqual({ done: ['Beta'], failed: ['Alpha'] });
        });

        test('counts a set that throws as failed and goes on with the rest', async () => {
            const outcome = await run(['Missing', 'Beta']);
            expect(outcome).toEqual({ done: ['Beta'], failed: ['Missing'] });
        });
    });

    describe('Export', () => {
        const exportAction = () => action(createAdapter('quick-reply-sets'), 'export');

        test('words the failure with the pattern of the other collections', () => {
            expect(exportAction().failure(1, 2)).toBe('1 of 2 Quick Reply sets could not be exported');
        });

        test('serialises each set as the editor\'s own Export does and hands the files over', async () => {
            const outcome = await exportAction().run(['Alpha', 'Beta']);
            expect(outcome).toEqual({ done: ['Alpha', 'Beta'], failed: [] });
            expect(downloadJsonFiles).toHaveBeenCalledTimes(1);
            const [files, options] = downloadJsonFiles.mock.calls[0];
            expect(files).toEqual([
                { name: 'Alpha', text: JSON.stringify(sets[0]) },
                { name: 'Beta', text: JSON.stringify(sets[1]) },
            ]);
            expect(options).toEqual({ fallback: 'Quick Reply Set', archiveName: 'Quick Reply Sets' });
        });

        test('fails a set that cannot be read and exports the others', async () => {
            const outcome = await exportAction().run(['Gone', 'Alpha']);
            expect(outcome).toEqual({ done: ['Alpha'], failed: ['Gone'] });
            expect(downloadJsonFiles.mock.calls[0][0].map(file => file.name)).toEqual(['Alpha']);
        });
    });
});
