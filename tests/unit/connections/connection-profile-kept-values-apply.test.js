/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';

async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

const makeProfile = (id = 'p1', model = 'gpt-4o') => ({ id, name: `Profile ${id}`, mode: 'cc', api: 'openai', model, exclude: [] });

async function load(overrides = {}) {
    const timeline = overrides.timeline ?? [];
    const result = await importConnectionManagerModule({
        extension_settings: {
            connectionManager: { selectedProfile: 'p1', profiles: [makeProfile('p1'), makeProfile('p2', 'm2')], folders: [], favorites: [] },
        },
        oai_settings: { chat_completion_source: 'openai' },
        commands: {
            api: async (_args, value) => { timeline.push(`apply:api:${value}`); return value || 'openai'; },
            model: async (_args, value) => { timeline.push(`apply:model:${value}`); return value || 'live'; },
        },
        ...overrides,
    });
    const [source] = result.mocks.dirtyState.registerProfileDirtySource.mock.calls[0];
    return { ...result, source, timeline };
}

describe('applyValues, the apply the kept values use', () => {
    test('applies each profile object in order with the profile apply, and saves once at the end of an apply of its own', async () => {
        const { source, timeline, mocks } = await load();
        mocks.script.saveSettings.mockClear();
        const ok = await source.applyValues([makeProfile('p1', 'first'), makeProfile('p1', 'second')], { newApply: true });
        expect(ok).toBe(true);
        expect(timeline.filter(entry => entry.startsWith('apply:model'))).toEqual(['apply:model:first', 'apply:model:second']);
        expect(mocks.script.saveSettings).toHaveBeenCalledTimes(1);
    });

    test('an apply of its own is a new apply sequence, so Undo and a stale read can tell it from before', async () => {
        const { source } = await load();
        const before = source.getApplySequence();
        await source.applyValues([makeProfile()], { newApply: true });
        expect(source.getApplySequence()).toBe(before + 1);
    });

    test('inside a switch it keeps the sequence of the switch and leaves the save to the switch', async () => {
        const { source, mocks } = await load();
        mocks.script.saveSettings.mockClear();
        const before = source.getApplySequence();
        await expect(source.applyValues([makeProfile()], { newApply: false })).resolves.toBe(true);
        expect(source.getApplySequence()).toBe(before);
        expect(mocks.script.saveSettings).not.toHaveBeenCalled();
    });

    test('keeps the selected profile as it is', async () => {
        const { source, state } = await load();
        await source.applyValues([makeProfile('p1', 'kept')], { newApply: true });
        expect(state.extension_settings.connectionManager.selectedProfile).toBe('p1');
    });

    test('is false when another apply started during it, and stops there', async () => {
        const timeline = [];
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const { source } = await load({
            timeline,
            commands: {
                model: async (_args, value) => { timeline.push(`apply:model:${value}`); await gate; return value; },
            },
        });
        const running = source.applyValues([makeProfile('p1', 'first'), makeProfile('p1', 'second')], { newApply: true });
        await settle();
        document.getElementById('reload_connection_profile').click();
        await settle();
        release();
        await expect(running).resolves.toBe(false);
        expect(timeline).not.toContain('apply:model:second');
    });
});

describe('a profile switch and the kept values', () => {
    const scripted = previousProfileId => ({ origin: 'scripted', notify: false, previousProfileId });
    const user = previousProfileId => ({ origin: 'user', notify: true, previousProfileId });

    test('a scripted switch counts its apply sequence first, as upstream does, then keeps the values of the profile it leaves before the apply starts', async () => {
        const timeline = [];
        let lent;
        const keepValuesOnScriptedLeave = jest.fn(async (previousId, targetId, sequenceBefore) => {
            timeline.push(`keep:${previousId}->${targetId}:${sequenceBefore}:${lent.getApplySequence()}`);
        });
        const { source } = await load({
            timeline,
            notice: { takeProfileSwitchStart: jest.fn(() => scripted('p1')) },
            keptValues: { keepValuesOnScriptedLeave },
        });
        lent = source;
        const sequenceBefore = source.getApplySequence();
        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        expect(source.getApplySequence()).toBe(sequenceBefore + 1);
        await settle();
        expect(timeline[0]).toBe(`keep:p1->p2:${sequenceBefore}:${sequenceBefore + 1}`);
        expect(timeline.indexOf('apply:api:openai')).toBeGreaterThan(0);
        expect(source.getApplySequence()).toBe(sequenceBefore + 1);
    });

    test('an older scripted switch that finds a newer one started during its keep ends there, and the newer one applies', async () => {
        const timeline = [];
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        let calls = 0;
        const keepValuesOnScriptedLeave = jest.fn(async () => {
            calls += 1;
            if (calls === 1) {
                await gate;
            }
        });
        const { source } = await load({
            timeline,
            notice: { takeProfileSwitchStart: jest.fn(() => scripted('p1')) },
            keptValues: { keepValuesOnScriptedLeave },
            commands: {
                model: async (_args, value) => { timeline.push(`apply:model:${value}`); return value; },
            },
        });
        const sequenceBefore = source.getApplySequence();
        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        release();
        await settle();
        expect(source.getApplySequence()).toBe(sequenceBefore + 2);
        expect(timeline.filter(entry => entry.startsWith('apply:model'))).toEqual(['apply:model:gpt-4o']);
        expect(document.getElementById('connection_profiles').value).toBe('p1');
    });

    test('a scripted switch ends when an out-of-band selection change happens during its keep read', async () => {
        const timeline = [];
        const loaded = await load({
            timeline,
            notice: { takeProfileSwitchStart: jest.fn(() => scripted('p1')) },
            keptValues: {
                keepValuesOnScriptedLeave: jest.fn(async () => {
                    loaded.state.extension_settings.connectionManager.selectedProfile = 'p3';
                }),
            },
        });
        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(timeline.filter(entry => entry.startsWith('apply:'))).toEqual([]);
        expect(loaded.state.extension_settings.connectionManager.selectedProfile).toBe('p3');
    });

    test('a user pick is noted as the user\'s, and keeps nothing', async () => {
        const { mocks } = await load({ notice: { takeProfileSwitchStart: jest.fn(() => user('p1')) } });
        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(mocks.keptValues.noteUserSwitch).toHaveBeenCalledTimes(1);
        expect(mocks.keptValues.keepValuesOnScriptedLeave).not.toHaveBeenCalled();
    });

    test('a scripted switch is not a user pick', async () => {
        const { mocks } = await load({ notice: { takeProfileSwitchStart: jest.fn(() => scripted('p1')) } });
        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(mocks.keptValues.noteUserSwitch).not.toHaveBeenCalled();
    });

    test('a script\'s switch to <None> is marked scripted, so it keeps the values of the profile it leaves', async () => {
        const { addedCommands, mocks } = await load();
        await addedCommands.get('profile').callback({ await: 'false' }, '<None>');
        expect(mocks.notice.markScriptedProfileSwitch).toHaveBeenCalledTimes(1);
    });

    test('the values are applied again after the profile and before CONNECTION_PROFILE_LOADED', async () => {
        const timeline = [];
        const { eventSource, event_types } = await load({
            timeline,
            notice: { takeProfileSwitchStart: jest.fn(() => scripted('p2')) },
            keptValues: { restoreKeptValuesOnReturn: jest.fn(async profile => { timeline.push(`restore:${profile.id}`); return true; }) },
        });
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => { timeline.push(`loaded:${name}`); });
        const select = document.getElementById('connection_profiles');
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();
        const restore = timeline.indexOf('restore:p1');
        expect(restore).toBeGreaterThan(timeline.lastIndexOf('apply:model:gpt-4o'));
        expect(timeline.indexOf('loaded:Profile p1')).toBeGreaterThan(restore);
    });

    test('the restore gets the profile and the sequence of its own switch', async () => {
        const restoreKeptValuesOnReturn = jest.fn(async () => true);
        const { source, state } = await load({
            notice: { takeProfileSwitchStart: jest.fn(() => scripted('p2')) },
            keptValues: { restoreKeptValuesOnReturn },
        });
        const sequenceBefore = source.getApplySequence();
        const select = document.getElementById('connection_profiles');
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(restoreKeptValuesOnReturn).toHaveBeenCalledWith(state.extension_settings.connectionManager.profiles[0], sequenceBefore + 1, 'p2');
    });

    test('a user switch does not run scripted restore on return', async () => {
        const restoreKeptValuesOnReturn = jest.fn(async () => true);
        await load({
            notice: { takeProfileSwitchStart: jest.fn(() => user('p2')) },
            keptValues: { restoreKeptValuesOnReturn },
        });
        const select = document.getElementById('connection_profiles');
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(restoreKeptValuesOnReturn).not.toHaveBeenCalled();
    });

    test('a restore that finds another apply took over ends the switch without LOADED', async () => {
        const { eventSource, event_types } = await load({
            notice: { takeProfileSwitchStart: jest.fn(() => scripted('p2')) },
            keptValues: { restoreKeptValuesOnReturn: jest.fn(async () => false) },
        });
        const loaded = jest.fn();
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, loaded);
        const select = document.getElementById('connection_profiles');
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(loaded).not.toHaveBeenCalled();
    });
});

describe('Reload and the kept values', () => {
    const reload = async () => {
        document.getElementById('reload_connection_profile').click();
        await settle();
    };

    test('reads the unsaved values before the Reload applies the profile, and before the sequence counts it', async () => {
        const timeline = [];
        let sequenceAtPrepare = null;
        let lent;
        const { source, mocks } = await load({
            timeline,
            keptNotices: {
                prepareProfileReload: jest.fn(async () => { timeline.push('prepare'); sequenceAtPrepare = lent.getApplySequence(); return null; }),
            },
        });
        lent = source;
        const sequenceBefore = source.getApplySequence();
        await reload();
        expect(timeline[0]).toBe('prepare');
        expect(sequenceAtPrepare).toBe(sequenceBefore);
        expect(mocks.keptNotices.offerProfileReloadUndo).toHaveBeenCalledTimes(1);
    });

    test('a Reload ends when another switch took the selection over while the values were read', async () => {
        const timeline = [];
        const { state, mocks } = await load({
            timeline,
            keptNotices: {
                prepareProfileReload: jest.fn(async () => {
                    state.extension_settings.connectionManager.selectedProfile = 'p2';
                    return null;
                }),
            },
        });
        await reload();
        expect(timeline.filter(entry => entry.startsWith('apply:'))).toEqual([]);
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile reloaded', '', expect.anything());
    });

    test('a Reload ends when another apply started while the values were read', async () => {
        const timeline = [];
        let lent;
        const { source, mocks } = await load({
            timeline,
            keptNotices: {
                prepareProfileReload: jest.fn(async () => {
                    lent.applyValues([], { newApply: true });
                    return null;
                }),
            },
        });
        lent = source;
        await reload();
        expect(timeline.filter(entry => entry.startsWith('apply:'))).toEqual([]);
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile reloaded', '', expect.anything());
    });

    test('a clean Reload keeps upstream\'s toast exactly as it is', async () => {
        const { mocks } = await load();
        await reload();
        expect(mocks.toastr.success).toHaveBeenCalledWith('Connection profile reloaded', '', { timeOut: 1500 });
    });

    test('a Reload that overwrote unsaved values offers Undo with them, after LOADED, and shows no other toast', async () => {
        const timeline = [];
        const values = { profileId: 'p1', name: 'Profile p1', steps: [{ id: 'p1' }] };
        const { mocks, eventSource, event_types } = await load({
            keptNotices: {
                prepareProfileReload: jest.fn(async () => values),
                offerProfileReloadUndo: jest.fn(() => { timeline.push('offer'); return true; }),
            },
        });
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, () => { timeline.push('loaded'); });
        await reload();
        expect(timeline).toEqual(['loaded', 'offer']);
        expect(mocks.keptNotices.offerProfileReloadUndo).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), values);
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile reloaded', '', expect.anything());
    });
    test('a committed Reload commits reload state, and an aborted Reload does not', async () => {
        const { mocks } = await load();
        await reload();
        expect(mocks.keptNotices.commitProfileReload).toHaveBeenCalledTimes(1);

        const aborted = await load({
            keptNotices: {
                prepareProfileReload: jest.fn(async () => {
                    aborted.state.extension_settings.connectionManager.selectedProfile = 'p2';
                    return null;
                }),
            },
        });
        await reload();
        expect(aborted.mocks.keptNotices.commitProfileReload).not.toHaveBeenCalled();
    });

    test('creating a profile via the UI button notes a user switch', async () => {
        const { mocks } = await load({ onPopup: async () => 'Created UI' });
        document.getElementById('create_connection_profile').click();
        await settle();
        expect(mocks.keptValues.noteUserSwitch).toHaveBeenCalledTimes(1);
    });

    test('/profile-create notifies noteScriptedProfileCreated with the created profile id', async () => {
        const { addedCommands, mocks, state } = await load();
        await addedCommands.get('profile-create').callback({}, 'Created Script');
        const created = state.extension_settings.connectionManager.profiles.find(p => p.name === 'Created Script');
        expect(created).toBeDefined();
        expect(mocks.keptValues.noteScriptedProfileCreated).toHaveBeenCalledWith(created.id);
    });
});

test('the Connection Manager starts the Restore notification once, with its source', async () => {
    const { mocks } = await load();
    expect(mocks.keptNotices.watchKeptValues).toHaveBeenCalledTimes(1);
});
