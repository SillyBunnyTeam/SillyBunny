/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';

// jsdom has no structuredClone, as in the Connection Manager harness.
if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const UPDATED = 'connection_profile_updated';
const DELETED = 'connection_profile_deleted';
const LOADED = 'connection_profile_loaded';

let undoModule;
let order;
let emitted;
let listeners;
let toasts;
let settings;
let saveSettings;
let fixToastrForDialogs;
let source;

function createEventSource() {
    listeners = new Map();
    return {
        on(name, handler) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(handler);
        },
        removeListener(name, handler) {
            listeners.get(name)?.delete(handler);
        },
        async emit(name, ...args) {
            emitted.push({ name, args });
            order.push(`emit:${name}`);
            for (const handler of [...(listeners.get(name) ?? [])]) {
                await handler(...args);
            }
        },
    };
}

function listenerCount() {
    return [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
}

async function loadModule() {
    jest.resetModules();
    order = [];
    emitted = [];
    toasts = [];
    settings = { connectionManager: { profiles: [], selectedProfile: '' } };
    saveSettings = jest.fn(async () => { order.push('save'); });
    fixToastrForDialogs = jest.fn();
    const eventSource = createEventSource();
    source = eventSource;

    globalThis.toastr = {
        success: jest.fn((message, title, options) => {
            const toast = { message, title, options, cleared: false };
            toasts.push(toast);
            return toast;
        }),
        clear: jest.fn(toast => { toast.cleared = true; order.push('clear'); }),
    };

    await jest.unstable_mockModule(pub('script.js'), () => ({
        eventSource,
        event_types: { CONNECTION_PROFILE_UPDATED: UPDATED, CONNECTION_PROFILE_DELETED: DELETED, CONNECTION_PROFILE_LOADED: LOADED },
        saveSettings,
    }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (values[index] ?? ''), ''),
    }));
    await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({ fixToastrForDialogs }));

    undoModule = await import('../../../public/scripts/extensions/connection-manager/profile-update-undo.js');
}

function makeProfile() {
    return { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', 'api-url': 'https://a.example/v1', exclude: ['tokenizer'] };
}

/** Puts a saved profile in the settings and runs the Update the way the handler does. */
function updateProfile(profile, changes) {
    settings.connectionManager.profiles.push(profile);
    const before = structuredClone(profile);
    for (const [key, value] of Object.entries(changes)) {
        if (value === undefined) delete profile[key];
        else profile[key] = value;
    }
    return before;
}

function undoButton(toast = toasts.at(-1)) {
    return toast.message.querySelector('button');
}

async function pressUndo(toast) {
    undoButton(toast).click();
    await new Promise(resolve => setTimeout(resolve, 0));
}

beforeEach(loadModule);

afterEach(() => {
    delete globalThis.toastr;
    jest.restoreAllMocks();
});

describe('restoreProfileRecord', () => {
    test('puts back changed keys, restores removed keys and deletes added keys on the same object', () => {
        const profile = { id: 'p1', model: 'new', added: 'x', exclude: ['a', 'b'] };
        const saved = { id: 'p1', model: 'old', removed: 'y', exclude: ['a'] };
        const sameObject = profile;

        undoModule.restoreProfileRecord(profile, saved);

        expect(profile).toBe(sameObject);
        expect(profile).toEqual(saved);
        expect(Object.keys(profile)).toEqual(Object.keys(saved));
        expect(profile).not.toHaveProperty('added');
    });

    test('keeps the id and clones the values it puts back', () => {
        const profile = { id: 'p1', exclude: ['x'] };
        const saved = { id: 'p1', exclude: ['a'] };

        undoModule.restoreProfileRecord(profile, saved);
        profile.exclude.push('late');

        expect(profile.id).toBe('p1');
        expect(saved.exclude).toEqual(['a']);
    });
});

describe('profileRecordsEqual', () => {
    test('ignores key order at every depth and respects array order', () => {
        expect(undoModule.profileRecordsEqual({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
        expect(undoModule.profileRecordsEqual({ list: [1, 2] }, { list: [2, 1] })).toBe(false);
    });

    test('tells apart a missing key, a changed value and a key with an undefined value', () => {
        expect(undoModule.profileRecordsEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
        expect(undoModule.profileRecordsEqual({ a: 1, b: 2 }, { a: 1 })).toBe(false);
        expect(undoModule.profileRecordsEqual({ a: 1 }, { a: 2 })).toBe(false);
        expect(undoModule.profileRecordsEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    });
});

describe('offerProfileUpdateUndo', () => {
    test('shows the success toast with an Undo button and no timeout of its own', () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });

        expect(globalThis.toastr.success).toHaveBeenCalledTimes(1);
        const toast = toasts[0];
        expect(toast.message.textContent).toContain('Connection profile updated');
        expect(undoButton().textContent).toBe('Undo');
        expect(undoButton().type).toBe('button');
        expect(toast.options.escapeHtml).toBe(false);
        expect(toast.options).not.toHaveProperty('timeOut');
    });

    test('Undo restores the record as it was and re-renders, saves and emits UPDATED in that order', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5', 'api-url': undefined, 'secret-id': 'sec-1' });
        const updatedSnapshot = structuredClone(profile);
        const onRestored = jest.fn(() => { order.push('rendered'); });

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        source.on(UPDATED, () => { order.push('later listener'); });
        order.length = 0;
        await pressUndo();

        expect(profile).toBe(settings.connectionManager.profiles[0]);
        expect(profile).toEqual(makeProfile());
        expect(JSON.stringify(profile)).toBe(JSON.stringify(makeProfile()));
        expect(order).toEqual(['rendered', 'save', `emit:${UPDATED}`, 'later listener', 'clear']);
        expect(emitted).toHaveLength(1);
        expect(emitted[0].args[0]).toEqual(updatedSnapshot);
        expect(emitted[0].args[1]).toBe(profile);
    });

    test('a re-render that throws still lets the restored record be saved and announced, and the error is logged', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        const failure = new Error('render failed');
        const onRestored = jest.fn(() => { throw failure; });

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        order.length = 0;
        await pressUndo();

        expect(profile).toEqual(makeProfile());
        expect(order).toEqual(['save', `emit:${UPDATED}`, 'clear']);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('SillyBunny'), failure);
    });

    test('a re-render that rejects is handled the same way', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn(async () => { throw new Error('later'); }) });
        order.length = 0;
        await pressUndo();

        expect(order).toEqual(['save', `emit:${UPDATED}`, 'clear']);
    });

    test('Undo never emits CONNECTION_PROFILE_LOADED', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });
        await pressUndo();

        expect(emitted.map(event => event.name)).toEqual([UPDATED]);
    });

    test('the button is disabled at the first press and a second press does nothing', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        const onRestored = jest.fn();

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        const button = undoButton();
        button.click();
        expect(button.disabled).toBe(true);
        button.click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(onRestored).toHaveBeenCalledTimes(1);
        expect(saveSettings).toHaveBeenCalledTimes(1);
        expect(emitted).toHaveLength(1);
    });

    test('Undo does not clear the toast twice when its own UPDATED reaches the listener', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });
        await pressUndo();

        expect(globalThis.toastr.clear).toHaveBeenCalledTimes(1);
        expect(listenerCount()).toBe(0);
    });

    test('Undo does nothing to the record and clears the toast when the profile is no longer saved', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        const onRestored = jest.fn();

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        settings.connectionManager.profiles.length = 0;
        const afterDelete = structuredClone(profile);
        await pressUndo();

        expect(profile).toEqual(afterDelete);
        expect(onRestored).not.toHaveBeenCalled();
        expect(saveSettings).not.toHaveBeenCalled();
        expect(emitted).toHaveLength(0);
        expect(toasts[0].cleared).toBe(true);
    });

    test('Undo does nothing when another object with the same id took the place of the profile', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        const onRestored = jest.fn();

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        settings.connectionManager.profiles[0] = structuredClone(profile);
        await pressUndo();

        expect(onRestored).not.toHaveBeenCalled();
        expect(emitted).toHaveLength(0);
        expect(toasts[0].cleared).toBe(true);
    });

    test('Undo does nothing when the record changed after the Update', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        const onRestored = jest.fn();

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        profile.model = 'edited-later';
        await pressUndo();

        expect(profile.model).toBe('edited-later');
        expect(onRestored).not.toHaveBeenCalled();
        expect(saveSettings).not.toHaveBeenCalled();
        expect(emitted).toHaveLength(0);
        expect(toasts[0].cleared).toBe(true);
    });

    test('a newer Update clears the toast of the earlier one', () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });

        const secondBefore = structuredClone(profile);
        profile.model = 'gpt-6';
        undoModule.offerProfileUpdateUndo({ profile, before: secondBefore, onRestored: jest.fn() });

        expect(toasts).toHaveLength(2);
        expect(toasts[0].cleared).toBe(true);
        expect(toasts[1].cleared).toBe(false);
        expect(listenerCount()).toBe(2);
    });

    test('an UPDATED for the same profile from another path clears the toast', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });

        await source.emit(UPDATED, structuredClone(profile), profile);

        expect(toasts[0].cleared).toBe(true);
        expect(listenerCount()).toBe(0);
    });

    test('an UPDATED or DELETED for another profile leaves the toast', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });
        const other = { id: 'p2', name: 'Two' };

        await source.emit(UPDATED, structuredClone(other), other);
        await source.emit(DELETED, other);

        expect(toasts[0].cleared).toBe(false);
    });

    test('a DELETED for the profile clears the toast', async () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });

        await source.emit(DELETED, profile);

        expect(toasts[0].cleared).toBe(true);
        expect(listenerCount()).toBe(0);
    });

    test('every listener is removed when the toast hides, and the toast container is fixed for dialogs', () => {
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        undoModule.offerProfileUpdateUndo({ profile, before, onRestored: jest.fn() });
        expect(listenerCount()).toBe(2);

        toasts[0].options.onHidden();

        expect(listenerCount()).toBe(0);
        expect(fixToastrForDialogs).toHaveBeenCalledTimes(1);
    });

    test('a failed saveSettings during Undo puts the updated record back in memory', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const profile = makeProfile();
        const before = updateProfile(profile, { model: 'gpt-5' });
        const onRestored = jest.fn();
        saveSettings.mockRejectedValueOnce(new Error('save failed'));

        undoModule.offerProfileUpdateUndo({ profile, before, onRestored });
        await pressUndo();

        expect(profile.model).toBe('gpt-5');
        expect(emitted).toHaveLength(0);
        expect(errorSpy).toHaveBeenCalled();
    });
});

async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe('profile update undo offer', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    test('Update offers Undo for the saved profile object with the record from before the Update', async () => {
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] };
        const { state, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: { api: 'openai', model: 'gpt-5' },
        });

        // Startup normalizes saved profiles (fav, folderId), so the record is read once the module is up.
        const recordBefore = structuredClone(profile);
        document.getElementById('update_connection_profile').click();
        await settle();

        const saved = state.extension_settings.connectionManager.profiles[0];
        expect(saved.model).toBe('gpt-5');
        expect(mocks.undo.offerProfileUpdateUndo).toHaveBeenCalledTimes(1);
        const [offer] = mocks.undo.offerProfileUpdateUndo.mock.calls[0];
        expect(offer.profile).toBe(saved);
        expect(offer.before).toEqual(recordBefore);
        expect(offer.before).not.toBe(saved);
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile updated', '', { timeOut: 1500 });
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile updated', expect.anything(), expect.anything());
    });

    test('the offer comes after the update events and its restore hook re-renders the details', async () => {
        const timeline = [];
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', exclude: [] };
        const { eventSource, event_types, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            undo: { offerProfileUpdateUndo: jest.fn(() => timeline.push('offer')) },
            commandValues: { api: 'openai' },
        });
        eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, () => { timeline.push('updated'); });
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, () => { timeline.push('loaded'); });

        document.getElementById('update_connection_profile').click();
        await settle();
        expect(timeline).toEqual(['updated', 'loaded', 'offer']);

        mocks.notice.refreshProfileSetsLine.mockClear();
        const [{ onRestored }] = mocks.undo.offerProfileUpdateUndo.mock.calls[0];
        await onRestored();
        expect(mocks.notice.refreshProfileSetsLine).toHaveBeenCalledTimes(1);
    });

    test('a failed saveSettings rolls the profile back in memory and offers no Undo toast', async () => {
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] };
        const { state, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: { api: 'openai', model: 'gpt-5' },
        });
        const recordBefore = structuredClone(profile);
        mocks.script.saveSettings.mockRejectedValueOnce(new Error('disk full'));
        const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];

        await expect(source.saveSelected()).rejects.toThrow('disk full');
        expect(state.extension_settings.connectionManager.profiles[0]).toEqual(recordBefore);
        expect(mocks.undo.offerProfileUpdateUndo).not.toHaveBeenCalled();
    });

    test('an overlapping saveSelected returns false while an Update is already running', async () => {
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] };
        let releaseSave;
        const { mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: { api: 'openai', model: 'gpt-5' },
        });
        mocks.script.saveSettings.mockImplementationOnce(() => new Promise(resolve => { releaseSave = resolve; }));
        const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];

        const first = source.saveSelected();
        await settle();
        await expect(source.saveSelected()).resolves.toBe(false);

        releaseSave();
        await expect(first).resolves.toBe(true);
        expect(mocks.undo.offerProfileUpdateUndo).toHaveBeenCalledTimes(1);
    });
});
