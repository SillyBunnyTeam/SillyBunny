/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const state = { settings: null };
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
    extension_settings: { get connectionManager() { return state.settings; } },
}));
const saveSettings = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/script.js', () => ({ saveSettings }));
const emit = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    event_types: { CONNECTION_PROFILE_DELETED: 'connection_profile_deleted', CONNECTION_PROFILE_UPDATED: 'connection_profile_updated' },
    eventSource: { emit },
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));
const moveProfileToFolder = jest.fn((id, folderId) => {
    const profile = state.settings.profiles.find(item => item.id === id);
    if (!profile) return false;
    if (profile.folderId === folderId) return false;
    profile.folderId = folderId;
    return true;
});
await jest.unstable_mockModule('../../../public/scripts/extensions/connection-manager/index.js', () => ({ moveProfileToFolder }));
const confirmProfileSwitch = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js', () => ({ confirmProfileSwitch }));
const picker = { options: null };
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({
    openPicker: jest.fn(options => { picker.options = options; return { close() {} }; }),
}));

const { createAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/connection-profiles.js');

const action = (adapter, id) => adapter.actions.find(item => item.id === id);

function seed({ selected = null } = {}) {
    state.settings = {
        selectedProfile: selected,
        folders: [{ id: 'f-b', name: 'Beta' }, { id: 'f-a', name: 'Alpha' }],
        profiles: [
            { id: 'p3', name: 'Charlie', folderId: null },
            { id: 'p1', name: 'alpha one', folderId: 'f-a' },
            { id: 'p2', name: 'Bravo', folderId: null },
        ],
    };
}

/** The native select that the connection manager keeps, which the adapter writes a pick through. */
function addSelect(value = '') {
    const select = document.createElement('select');
    select.id = 'connection_profiles';
    for (const [optionValue, text] of [['', '<None>'], ['p1', 'alpha one'], ['p2', 'Bravo'], ['p3', 'Charlie']]) {
        select.append(new Option(text, optionValue));
    }
    select.value = value;
    document.body.append(select);
    return select;
}

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
    seed();
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the connection profiles adapter', () => {
    test('is titled Connection Profiles and offers Move to Folder and Delete', () => {
        const adapter = createAdapter('connection-profiles');
        expect(adapter.title()).toBe('Connection Profiles');
        expect(adapter.emptyTitle()).toBe('No Profiles');
        expect(adapter.actions.map(item => item.id)).toEqual(['move', 'delete']);
        expect(action(adapter, 'delete')).toMatchObject({ danger: true, remove: true });
        expect(action(adapter, 'move').danger).toBeUndefined();
    });

    test('lists the profiles by name with the selected one current and the folder as the subtitle', async () => {
        seed({ selected: 'p2' });
        const items = await createAdapter('connection-profiles').list();
        expect(items).toEqual([
            { key: 'p1', label: 'alpha one', subtitle: 'Alpha', current: false },
            { key: 'p2', label: 'Bravo', subtitle: undefined, current: true },
            { key: 'p3', label: 'Charlie', subtitle: undefined, current: false },
        ]);
    });

    test('lists nothing when the settings hold no profiles', async () => {
        state.settings = {};
        expect(await createAdapter('connection-profiles').list()).toEqual([]);
    });

    describe('open', () => {
        test('writes the pick into the select with input and change once the switch guard agrees', async () => {
            const select = addSelect('p1');
            const seen = [];
            for (const type of ['input', 'change']) select.addEventListener(type, () => seen.push(type));
            const result = await createAdapter('connection-profiles').open({ key: 'p2' });
            expect(confirmProfileSwitch).toHaveBeenCalledWith('p2');
            expect(select.value).toBe('p2');
            expect(seen).toEqual(['input', 'change']);
            expect(result).toBeUndefined();
        });

        test('does nothing for the profile that is already selected', async () => {
            const select = addSelect('p2');
            const onChange = jest.fn();
            select.addEventListener('change', onChange);
            expect(await createAdapter('connection-profiles').open({ key: 'p2' })).toBeUndefined();
            expect(confirmProfileSwitch).not.toHaveBeenCalled();
            expect(onChange).not.toHaveBeenCalled();
        });

        test('declines when the guard refuses, so the window stays and the select keeps its value', async () => {
            const select = addSelect('p1');
            confirmProfileSwitch.mockResolvedValueOnce(false);
            expect(await createAdapter('connection-profiles').open({ key: 'p2' })).toBe(false);
            expect(select.value).toBe('p1');
        });

        test('declines for a profile the select does not hold', async () => {
            addSelect('p1');
            expect(await createAdapter('connection-profiles').open({ key: 'gone' })).toBe(false);
            expect(confirmProfileSwitch).not.toHaveBeenCalled();
        });
    });

    describe('Delete', () => {
        const run = keys => action(createAdapter('connection-profiles'), 'delete').run(keys);

        test('words the alert with the counts only', () => {
            const { confirm } = action(createAdapter('connection-profiles'), 'delete');
            expect(confirm(1, ['p1'])).toEqual({ text: 'Delete this profile? This cannot be undone.', confirmLabel: 'Delete' });
            expect(confirm(3, ['p1', 'p2', 'p3']).text).toBe('Delete 3 profiles? This cannot be undone.');
        });

        test('words the failure with the pattern of the other collections', () => {
            expect(action(createAdapter('connection-profiles'), 'delete').failure(2, 5)).toBe('2 of 5 profiles could not be deleted');
        });

        test('filters the profiles, saves once, emits one event per profile and announces the change', async () => {
            const changed = jest.fn();
            document.addEventListener('sb:connection-profiles-changed', changed);
            const outcome = await run(['p1', 'p3']);
            document.removeEventListener('sb:connection-profiles-changed', changed);
            expect(outcome).toEqual({ done: ['p1', 'p3'], failed: [] });
            expect(state.settings.profiles.map(profile => profile.id)).toEqual(['p2']);
            expect(saveSettings).toHaveBeenCalledTimes(1);
            expect(emit.mock.calls.map(([name, profile]) => [name, profile.id])).toEqual([
                ['connection_profile_deleted', 'p3'],
                ['connection_profile_deleted', 'p1'],
            ]);
            expect(changed).toHaveBeenCalledTimes(1);
            expect(changed.mock.calls[0][0].detail).toEqual({ clearedSelected: false });
        });

        test('clears the selected profile when it is among those deleted', async () => {
            seed({ selected: 'p2' });
            const changed = jest.fn();
            document.addEventListener('sb:connection-profiles-changed', changed);
            await run(['p2']);
            document.removeEventListener('sb:connection-profiles-changed', changed);
            expect(state.settings.selectedProfile).toBeNull();
            expect(changed.mock.calls[0][0].detail).toEqual({ clearedSelected: true });
        });

        test('keeps the selected profile when another one is deleted', async () => {
            seed({ selected: 'p2' });
            await run(['p1']);
            expect(state.settings.selectedProfile).toBe('p2');
        });

        test('counts a profile that is already gone as failed and still announces the rest', async () => {
            const changed = jest.fn();
            document.addEventListener('sb:connection-profiles-changed', changed);
            const outcome = await run(['p1', 'gone']);
            document.removeEventListener('sb:connection-profiles-changed', changed);
            expect(outcome).toEqual({ done: ['p1'], failed: ['gone'] });
            expect(changed).toHaveBeenCalledTimes(1);
        });

        test('saves and announces nothing when no profile was deleted', async () => {
            const changed = jest.fn();
            document.addEventListener('sb:connection-profiles-changed', changed);
            const outcome = await run(['gone']);
            document.removeEventListener('sb:connection-profiles-changed', changed);
            expect(outcome).toEqual({ done: [], failed: ['gone'] });
            expect(saveSettings).not.toHaveBeenCalled();
            expect(changed).not.toHaveBeenCalled();
        });
    });

    describe('Move to Folder', () => {
        const move = () => action(createAdapter('connection-profiles'), 'move');

        test('has no alert, since a move can be undone by another move', () => {
            expect(move().confirm).toBeUndefined();
            expect(move().failure(2, 5)).toBe('2 of 5 profiles could not be moved');
        });

        test('offers the root and the folders by name, and answers the pick as a folder', async () => {
            const trigger = document.createElement('button');
            document.body.append(trigger);
            const bounds = document.createElement('div');
            const choice = move().choose(['p1'], { trigger, bounds });
            expect(picker.options.trigger).toBe(trigger);
            expect(picker.options.bounds).toBe(bounds);
            expect(picker.options.title).toBe('Move to Folder');
            expect(picker.options.items.map(item => item.label)).toEqual(['Root (No Folder)', 'Alpha', 'Beta']);
            picker.options.onSelect(picker.options.items[2].value);
            expect(await choice).toEqual({ folderId: 'f-b' });
        });

        test('answers the root as no folder', async () => {
            const trigger = document.createElement('button');
            const choice = move().choose(['p1'], { trigger, bounds: null });
            picker.options.onSelect(picker.options.items[0].value);
            expect(await choice).toEqual({ folderId: null });
        });

        test('answers null when the picker closes without a pick, which cancels the action', async () => {
            const trigger = document.createElement('button');
            const choice = move().choose(['p1'], { trigger, bounds: null });
            picker.options.onClose();
            expect(await choice).toBeNull();
        });

        test('moves each profile through moveProfileToFolder, saves once and emits one update each', async () => {
            const changed = jest.fn();
            document.addEventListener('sb:connection-profiles-changed', changed);
            const outcome = await move().run(['p2', 'p3'], { folderId: 'f-b' });
            document.removeEventListener('sb:connection-profiles-changed', changed);
            expect(outcome).toEqual({ done: ['p2', 'p3'], failed: [] });
            expect(moveProfileToFolder).toHaveBeenCalledWith('p2', 'f-b');
            expect(moveProfileToFolder).toHaveBeenCalledWith('p3', 'f-b');
            expect(state.settings.profiles.filter(profile => profile.folderId === 'f-b').map(profile => profile.id)).toEqual(['p3', 'p2']);
            expect(saveSettings).toHaveBeenCalledTimes(1);
            expect(emit.mock.calls.filter(([name]) => name === 'connection_profile_updated')).toHaveLength(2);
            expect(changed).toHaveBeenCalledTimes(1);
        });

        test('takes a profile that is already in the folder as done, without an event', async () => {
            const outcome = await move().run(['p1'], { folderId: 'f-a' });
            expect(outcome).toEqual({ done: ['p1'], failed: [] });
            expect(emit).not.toHaveBeenCalled();
        });

        test('counts a profile that is gone as failed', async () => {
            const outcome = await move().run(['gone', 'p2'], { folderId: 'f-a' });
            expect(outcome).toEqual({ done: ['p2'], failed: ['gone'] });
        });
    });
});
