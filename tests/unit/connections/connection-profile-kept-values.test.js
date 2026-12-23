/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

// jsdom has no structuredClone, as in the Connection Manager harness.
if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const TABLES = {
    ccCommands: ['api', 'preset', 'api-url', 'model', 'service-tier', 'proxy', 'stop-strings', 'start-reply-with', 'reasoning-effort'],
    tcCommands: ['api', 'preset', 'api-url', 'model', 'service-tier', 'context', 'stop-strings', 'start-reply-with'],
    allowEmpty: ['stop-strings', 'start-reply-with'],
    resolveServiceTier: () => undefined,
};

const MAIN_APIS = { openai: 'openai', ooba: 'textgenerationwebui', kobold: 'kobold' };
const EVENTS = { UPDATED: 'updated', LOADED: 'loaded', DELETED: 'deleted' };

let kept;
let controller;
let settings;
let source;
let handlers;
let applying;
let sequence;
let liveApi;
let applied;
// What the full read (Update's) and the read in the profile's own mode give, per call.
let fullRead;
let ownModeRead;

const clean = profile => ({ ...profile });
const editedModel = profile => ({ ...profile, model: 'gpt-5' });

function emit(name, ...args) {
    for (const handler of handlers.get(name) ?? []) handler(...args);
}

function listenerCount() {
    return [...handlers.values()].reduce((total, list) => total + list.length, 0);
}

beforeEach(async () => {
    jest.resetModules();
    settings = {
        connectionManager: {
            selectedProfile: 'p1',
            profiles: [
                { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', 'reasoning-effort': 'low', 'start-reply-with': '', fav: false },
                { id: 'p2', name: 'Two', mode: 'cc', api: 'openai', model: 'm' },
                { id: 'p3', name: 'Three', mode: 'cc', api: 'openai', model: 'm3' },
            ],
        },
    };
    handlers = new Map();
    applying = false;
    sequence = 4;
    fullRead = clean;
    ownModeRead = clean;
    liveApi = 'openai';
    applied = [];
    source = {
        readNext: jest.fn(async profile => fullRead({ ...profile })),
        readNextInMode: jest.fn(async (profile, _mode) => ownModeRead({ ...profile })),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => sequence),
        getMainApi: jest.fn(() => liveApi),
        resolveMainApi: jest.fn(api => MAIN_APIS[api]),
        saveSelected: jest.fn(async () => {}),
        applyValues: jest.fn(async (values, options) => {
            applied.push({ values: structuredClone(values), options });
            return true;
        }),
        tables: TABLES,
    };

    await jest.unstable_mockModule(pub('scripts/events.js'), () => ({
        eventSource: {
            on: jest.fn((name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler])),
            removeListener: jest.fn((name, handler) => handlers.set(name, (handlers.get(name) ?? []).filter(known => known !== handler))),
        },
        event_types: {
            CONNECTION_PROFILE_UPDATED: EVENTS.UPDATED,
            CONNECTION_PROFILE_LOADED: EVENTS.LOADED,
            CONNECTION_PROFILE_DELETED: EVENTS.DELETED,
        },
    }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: jest.fn(async () => 'cancel') }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (index < values.length ? values[index] : ''), ''),
    }));
    controller = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
    kept = await import('../../../public/scripts/extensions/connection-manager/profile-kept-values.js');
    controller.registerProfileDirtySource(source);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('reading the unsaved values of the selected profile', () => {
    test('one read of the live settings, when the live Backend Type is the profile\'s', async () => {
        fullRead = editedModel;
        const values = await kept.readKeptValuesOfSelected();
        expect(values.profileId).toBe('p1');
        expect(values.name).toBe('One');
        expect(values.steps).toHaveLength(1);
        expect(values.steps[0].model).toBe('gpt-5');
        expect(source.readNext).toHaveBeenCalledTimes(1);
        // The values are applied later, so they need the key of the address that they hold.
        expect(source.readNext).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { settleKey: true });
        expect(source.readNextInMode).not.toHaveBeenCalled();
    });

    test('a clean profile has nothing to keep', async () => {
        await expect(kept.readKeptValuesOfSelected()).resolves.toBeNull();
    });

    test('nothing is kept while a profile apply runs, because the live settings are half written', async () => {
        fullRead = editedModel;
        applying = true;
        await expect(kept.readKeptValuesOfSelected()).resolves.toBeNull();
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test('nothing is kept when another apply started during the read', async () => {
        source.readNext.mockImplementation(async profile => {
            sequence += 1;
            return editedModel({ ...profile });
        });
        await expect(kept.readKeptValuesOfSelected()).resolves.toBeNull();
    });

    test('nothing is kept when the read fails', async () => {
        silenceConsole();
        source.readNext.mockRejectedValue(new Error('read'));
        await expect(kept.readKeptValuesOfSelected()).resolves.toBeNull();
    });

    describe('with another Backend Type live', () => {
        const carryEditsToText = async () => {
            fullRead = profile => ({ ...profile, model: 'gpt-5', 'reasoning-effort': 'high' });
            await controller.captureProfileEdits('text');
            liveApi = 'textgenerationwebui';
            // Text Completions is live: the full read gives the live backend's values, in the live mode.
            fullRead = profile => ({ id: profile.id, name: profile.name, mode: 'tc', api: 'ooba', model: 'live-tc', context: 'ChatML' });
            // The read in the profile's own mode gives the live backend's API-dependent values and the shared settings.
            ownModeRead = profile => ({ ...profile, model: 'live-tc', api: 'ooba', 'start-reply-with': 'Sure', 'reasoning-effort': 'high' });
        };

        test('two sets: the profile\'s own values first and the live ones last, so the live Backend Type ends where it was', async () => {
            await carryEditsToText();
            const values = await kept.readKeptValuesOfSelected();
            expect(values.steps).toHaveLength(2);
            const [own, live] = values.steps;
            expect(own.mode).toBe('cc');
            expect(live.mode).toBe('tc');
            expect(live.api).toBe('ooba');
        });

        test('the own values take the settings that follow the live API from the capture, and the others from the read now', async () => {
            await carryEditsToText();
            const [own] = (await kept.readKeptValuesOfSelected()).steps;
            // Captured before the hand change: the live backend no longer shows them.
            expect(own.model).toBe('gpt-5');
            expect(own.api).toBe('openai');
            // Edited since the hand change, in a setting that every backend reads from the same place.
            expect(own['start-reply-with']).toBe('Sure');
            // A shared setting is read now, so the value it has now is the one kept.
            expect(own['reasoning-effort']).toBe('high');
        });

        test('with no capture, a setting that follows the live API comes from the saved profile, which a switch applies', async () => {
            liveApi = 'textgenerationwebui';
            ownModeRead = profile => ({ ...profile, model: 'live-tc', api: 'ooba', 'start-reply-with': 'Sure' });
            fullRead = profile => ({ id: profile.id, mode: 'tc', api: 'ooba', model: 'live-tc' });
            const [own] = (await kept.readKeptValuesOfSelected()).steps;
            expect(own.model).toBe('gpt-4o');
            expect(own.api).toBe('openai');
            expect(own['start-reply-with']).toBe('Sure');
        });

        test('the carried edits go with the set, and applying the set carries them again for the selected profile', async () => {
            await carryEditsToText();
            const values = await kept.readKeptValuesOfSelected();
            expect(values.carried.ids).toEqual(expect.arrayContaining(['model']));
            sequence += 1;
            await kept.applyKeptValues(values);
            expect(controller.getCarriedProfileEdits('p1')).toEqual(values.carried);
        });

        test('they are not carried again for a profile that is no longer selected', async () => {
            await carryEditsToText();
            const values = await kept.readKeptValuesOfSelected();
            sequence += 1;
            settings.connectionManager.selectedProfile = 'p2';
            await kept.applyKeptValues(values);
            expect(controller.getCarriedProfileEdits('p1')).toBeNull();
        });

        test('a switch that counted its own apply before the read still finds the edits carried before it', async () => {
            await carryEditsToText();
            sequence += 1;
            const values = await kept.readKeptValuesOfSelected({ carriedSequence: sequence - 1 });
            expect(values.carried).not.toBeNull();
            expect((await kept.readKeptValuesOfSelected()).carried).toBeNull();
        });

        test('a single set carries nothing', async () => {
            liveApi = 'openai';
            fullRead = editedModel;
            expect((await kept.readKeptValuesOfSelected()).carried).toBeNull();
        });

        test('nothing is kept without carried edits and without edits in the settings that do not follow the live API', async () => {
            liveApi = 'textgenerationwebui';
            await expect(kept.readKeptValuesOfSelected()).resolves.toBeNull();
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('the saved profile is never changed by the merge', async () => {
            await carryEditsToText();
            const before = structuredClone(settings.connectionManager.profiles[0]);
            await kept.readKeptValuesOfSelected();
            expect(settings.connectionManager.profiles[0]).toEqual(before);
        });
    });
});

describe('applying the kept values again', () => {
    test('hands the sets to the apply in order, as an apply of its own by default', async () => {
        const values = { profileId: 'p1', name: 'One', steps: [{ a: 1 }, { b: 2 }] };
        await expect(kept.applyKeptValues(values)).resolves.toBe(true);
        expect(applied).toEqual([{ values: [{ a: 1 }, { b: 2 }], options: { newApply: true } }]);
    });

    test('inside a switch it shares the sequence of the switch', async () => {
        await kept.applyKeptValues({ profileId: 'p1', name: 'One', steps: [{}] }, { newApply: false });
        expect(applied[0].options).toEqual({ newApply: false });
    });
});

describe('a scripted round trip', () => {
    const keepA = async () => {
        fullRead = editedModel;
        await kept.keepValuesOnScriptedLeave('p1', 'p2');
    };

    test('leaving the profile with unsaved changes keeps its values', async () => {
        await keepA();
        expect(kept.getKeptValues().profileId).toBe('p1');
        expect(kept.getKeptValues().steps[0].model).toBe('gpt-5');
    });

    test('leaving a clean profile keeps nothing', async () => {
        await kept.keepValuesOnScriptedLeave('p1', 'p2');
        expect(kept.getKeptValues()).toBeNull();
    });

    test('leaving a clean profile keeps the set that is kept already', async () => {
        await keepA();
        const first = kept.getKeptValues();
        settings.connectionManager.selectedProfile = 'p2';
        fullRead = clean;
        await kept.keepValuesOnScriptedLeave('p2', 'p1');
        expect(kept.getKeptValues()).toBe(first);
    });

    test('leaving another profile with unsaved changes keeps its values instead, and only one set is kept', async () => {
        await keepA();
        settings.connectionManager.selectedProfile = 'p2';
        kept.noteUserSwitch();
        fullRead = profile => ({ ...profile, model: 'other' });
        await kept.keepValuesOnScriptedLeave('p2', 'p1');
        expect(kept.getKeptValues().profileId).toBe('p2');
    });

    test('a later switch that lands on the profile applies the values inside the switch, once, and uses the set up', async () => {
        await keepA();
        settings.connectionManager.selectedProfile = 'p1';
        const profile = settings.connectionManager.profiles[0];
        await expect(kept.restoreKeptValuesOnReturn(profile, 4, 'p2')).resolves.toBe(true);
        expect(applied).toHaveLength(1);
        expect(applied[0].options).toEqual({ newApply: false });
        expect(applied[0].values[0].model).toBe('gpt-5');
        expect(kept.getKeptValues()).toBeNull();
        await kept.restoreKeptValuesOnReturn(profile, 4);
        expect(applied).toHaveLength(1);
    });

    test('a switch that lands on another profile leaves the set where it is', async () => {
        await keepA();
        await expect(kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[1], 4)).resolves.toBe(true);
        expect(applied).toHaveLength(0);
        expect(kept.getKeptValues()).not.toBeNull();
    });

    test('it tells the switch to stop when another apply took over during the restore', async () => {
        await keepA();
        source.applyValues.mockImplementation(async () => {
            sequence += 1;
            return false;
        });
        await expect(kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4)).resolves.toBe(false);
    });

    test('a failed restore does not stop the switch', async () => {
        await keepA();
        source.applyValues.mockRejectedValue(new Error('apply'));
        silenceConsole();
        await expect(kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4)).resolves.toBe(true);
    });

    describe('only the profile the user selected is kept', () => {
        const select = id => { settings.connectionManager.selectedProfile = id; };

        test('a profile a script switched to is not kept when a script leaves it, even with unsaved changes', async () => {
            await keepA();
            select('p2');
            fullRead = profile => ({ ...profile, model: 'preset-applied' });
            await kept.keepValuesOnScriptedLeave('p2', 'p3');
            expect(kept.getKeptValues().profileId).toBe('p1');
            expect(kept.getKeptValues().steps[0].model).toBe('gpt-5');
        });

        test('a chain A, G, H, A keeps the set of A and restores it on the return', async () => {
            await keepA();
            select('p2');
            await kept.keepValuesOnScriptedLeave('p2', 'p3');
            select('p3');
            fullRead = profile => ({ ...profile, model: 'h-edited' });
            await kept.keepValuesOnScriptedLeave('p3', 'p1');
            select('p1');
            expect(kept.getKeptValues().profileId).toBe('p1');
            await kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4, 'p3');
            expect(applied).toHaveLength(1);
            expect(applied[0].values[0].model).toBe('gpt-5');
        });

        test('after the return the profile is the user\'s again, so a later scripted leave keeps it', async () => {
            await keepA();
            select('p2');
            await kept.keepValuesOnScriptedLeave('p2', 'p1');
            select('p1');
            await kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4, 'p2');
            fullRead = profile => ({ ...profile, model: 'second' });
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            expect(kept.getKeptValues().steps[0].model).toBe('second');
        });

        test('a user pick makes the profile the user\'s, and ends the set a script kept', async () => {
            await keepA();
            select('p2');
            kept.noteUserSwitch();
            expect(kept.getKeptValues()).toBeNull();
            fullRead = profile => ({ ...profile, model: 'mine' });
            await kept.keepValuesOnScriptedLeave('p2', 'p1');
            expect(kept.getKeptValues().profileId).toBe('p2');
        });

        test('the profile selected at startup is the user\'s', async () => {
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            expect(kept.getKeptValues().profileId).toBe('p1');
        });

        test('after a clean scripted round trip the profile is the user\'s again, so later edits are kept', async () => {
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            expect(kept.getKeptValues()).toBeNull();
            select('p2');
            await kept.keepValuesOnScriptedLeave('p2', 'p1');
            select('p1');
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            expect(kept.getKeptValues()?.profileId).toBe('p1');
            expect(kept.getKeptValues()?.steps[0].model).toBe('gpt-5');
        });

        test('after a clean scripted round trip through <None> the profile is the user\'s again', async () => {
            await kept.keepValuesOnScriptedLeave('p1', '');
            select('');
            await kept.keepValuesOnScriptedLeave('', 'p2');
            select('p2');
            await kept.keepValuesOnScriptedLeave('p2', 'p1');
            select('p1');
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            expect(kept.getKeptValues()?.profileId).toBe('p1');
        });

        test('if kept values are cleared before the script returns, returning still restores user ownership', async () => {
            await keepA();
            select('p2');
            kept.dropKeptValues();
            await kept.keepValuesOnScriptedLeave('p2', 'p1');
            select('p1');
            fullRead = profile => ({ ...profile, model: 'after-clear' });
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            expect(kept.getKeptValues()?.profileId).toBe('p1');
            expect(kept.getKeptValues()?.steps[0].model).toBe('after-clear');
        });

        test('a script-created profile during a scripted detour stays script-owned so leaving it keeps the user\'s profile', async () => {
            await keepA();
            select('p2');
            kept.noteScriptedProfileCreated('p3');
            select('p3');
            fullRead = profile => ({ ...profile, model: 'temp-edit' });
            await kept.keepValuesOnScriptedLeave('p3', 'p1');
            expect(kept.getKeptValues()?.profileId).toBe('p1');
            expect(kept.getKeptValues()?.steps[0].model).toBe('gpt-5');
            select('p1');
            await kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4, 'p3');
            expect(applied).toHaveLength(1);
            expect(applied[0].values[0].model).toBe('gpt-5');
        });

        test('a script-created profile outside any scripted detour becomes user-owned and drops earlier kept values', async () => {
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', 'p1');
            expect(kept.getKeptValues()?.profileId).toBe('p1');
            kept.noteScriptedProfileCreated('p3');
            expect(kept.getKeptValues()).toBeNull();
            select('p3');
            fullRead = profile => ({ ...profile, model: 'user-p3' });
            await kept.keepValuesOnScriptedLeave('p3', 'p2');
            expect(kept.getKeptValues()?.profileId).toBe('p3');
        });

        test('leaving a user-owned profile for a profile with stale kept values does not mark the target user-owned', async () => {
            await keepA();
            select('p3');
            fullRead = profile => ({ ...profile, model: 'edit-p3' });
            await kept.keepValuesOnScriptedLeave('p3', 'p1');
            expect(kept.getKeptValues()?.profileId).toBe('p3');
            select('p1');
            fullRead = profile => ({ ...profile, model: 'script-edit-p1' });
            await kept.keepValuesOnScriptedLeave('p1', 'p3');
            expect(kept.getKeptValues()?.profileId).toBe('p3');
            expect(kept.getKeptValues()?.steps[0].model).toBe('edit-p3');
        });

        test('deleting a script-selected or detour-origin profile prunes stale ownership so later /profile-create stays user-owned', async () => {
            await kept.keepValuesOnScriptedLeave('', 'p2');
            settings.connectionManager.profiles = settings.connectionManager.profiles.filter(p => p.id !== 'p2');
            select('');
            kept.noteScriptedProfileCreated('p3');
            select('p3');
            fullRead = profile => ({ ...profile, model: 'user-after-delete' });
            await kept.keepValuesOnScriptedLeave('p3', 'p1');
            expect(kept.getKeptValues()?.profileId).toBe('p3');
        });

        test('a superseded scripted leave does not leak ownership onto an overtaking scripted reload', async () => {
            let releaseFirst;
            source.readNext.mockImplementationOnce(() => new Promise(resolve => {
                releaseFirst = () => resolve(editedModel(settings.connectionManager.profiles[0]));
            }));
            const first = kept.keepValuesOnScriptedLeave('p1', 'p2');
            sequence += 1;
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', 'p1');
            releaseFirst();
            await first;

            kept.noteScriptedProfileCreated('p3');
            select('p3');
            fullRead = profile => ({ ...profile, model: 'clean-p3' });
            await kept.keepValuesOnScriptedLeave('p3', 'p2');
            expect(kept.getKeptValues()?.profileId).toBe('p3');
        });

        test('<None> is a landing that no profile owns, and leaving the user\'s profile for it keeps its values', async () => {
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', '');
            expect(kept.getKeptValues().profileId).toBe('p1');
        });
    });

    describe('a scripted switch to the profile that is already selected', () => {
        test('keeps its unsaved values, and the apply of the switch does not put them back by itself', async () => {
            fullRead = editedModel;
            await kept.keepValuesOnScriptedLeave('p1', 'p1');
            expect(kept.getKeptValues().steps[0].model).toBe('gpt-5');
            await expect(kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4, 'p1')).resolves.toBe(true);
            expect(applied).toHaveLength(0);
            expect(kept.getKeptValues()).not.toBeNull();
        });

        test('a clean profile keeps nothing', async () => {
            await kept.keepValuesOnScriptedLeave('p1', 'p1');
            expect(kept.getKeptValues()).toBeNull();
        });

        test('a profile a script switched to keeps nothing', async () => {
            fullRead = editedModel;
            settings.connectionManager.selectedProfile = 'p2';
            await kept.keepValuesOnScriptedLeave('p1', 'p2');
            kept.dropKeptValues();
            fullRead = profile => ({ ...profile, model: 'x' });
            await kept.keepValuesOnScriptedLeave('p2', 'p2');
            expect(kept.getKeptValues()).toBeNull();
        });
    });

    describe('a restore that is in progress', () => {
        test('is not ended by the user pick it makes, and the set is dropped when the restore ends', async () => {
            await keepA();
            const values = kept.getKeptValues();
            kept.beginRestoring(values);
            kept.noteUserSwitch();
            expect(kept.getKeptValues()).toBe(values);
            await expect(kept.restoreKeptValuesOnReturn(settings.connectionManager.profiles[0], 4, 'p2')).resolves.toBe(true);
            expect(applied).toHaveLength(0);
            expect(kept.getKeptValues()).toBe(values);
            kept.endRestoring(values);
            expect(kept.getKeptValues()).toBe(values);
            kept.noteUserSwitch();
            expect(kept.getKeptValues()).toBeNull();
        });
    });

    test('a rename keeps the set and its name follows it', async () => {
        await keepA();
        emit(EVENTS.UPDATED, { id: 'p1', name: 'One', model: 'gpt-4o' }, { id: 'p1', name: 'Uno', model: 'gpt-4o' });
        expect(kept.getKeptValues()).not.toBeNull();
        expect(kept.getKeptValues().name).toBe('Uno');
    });

    describe('the set is dropped', () => {
        test('by dropKeptValues, as a user pick or a Reload does', async () => {
            await keepA();
            kept.dropKeptValues();
            expect(kept.getKeptValues()).toBeNull();
        });

        test('when the profile is updated so that it applies something else (Update, the Edit dialog, Undo of an Update)', async () => {
            await keepA();
            emit(EVENTS.UPDATED, { id: 'p1', model: 'gpt-4o' }, { id: 'p1', model: 'gpt-5' });
            expect(kept.getKeptValues()).toBeNull();
        });

        test('but not by a favorite toggle, which touches the listing only', async () => {
            await keepA();
            emit(EVENTS.UPDATED, { id: 'p1', model: 'gpt-4o', fav: false }, { id: 'p1', model: 'gpt-4o', fav: true });
            expect(kept.getKeptValues()).not.toBeNull();
        });

        test('and not by an update of another profile', async () => {
            await keepA();
            emit(EVENTS.UPDATED, { id: 'p2', model: 'a' }, { id: 'p2', model: 'b' });
            expect(kept.getKeptValues()).not.toBeNull();
        });

        test('when the profile is deleted', async () => {
            await keepA();
            emit(EVENTS.DELETED, { id: 'p1' });
            expect(kept.getKeptValues()).toBeNull();
        });

        test('and its listeners go with the set', async () => {
            await keepA();
            expect(listenerCount()).toBe(2);
            kept.dropKeptValues();
            expect(listenerCount()).toBe(0);
        });
    });

    test('listeners hear each change of the set, with the new set or null', async () => {
        const listener = jest.fn();
        kept.subscribeKeptValues(listener);
        await keepA();
        expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ profileId: 'p1' }));
        kept.dropKeptValues();
        expect(listener).toHaveBeenLastCalledWith(null);
        kept.dropKeptValues();
        expect(listener).toHaveBeenCalledTimes(2);
    });
});

function silenceConsole() {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
}
