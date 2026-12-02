/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { getProfileDirtyCommands } from '../../public/scripts/extensions/connection-manager/profile-change-model.js';
import { importConnectionManagerModule } from '../util/connection-manager-harness.js';

async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

function makeProfile() {
    return { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', exclude: [] };
}

async function load(overrides = {}) {
    const profile = makeProfile();
    const result = await importConnectionManagerModule({
        extension_settings: {
            connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
        },
        oai_settings: { chat_completion_source: 'openai' },
        commandValues: { api: 'openai', model: 'gpt-5', proxy: 'None' },
        ...overrides,
    });
    expect(result.mocks.dirtyState.registerProfileDirtySource).toHaveBeenCalledTimes(1);
    const [source] = result.mocks.dirtyState.registerProfileDirtySource.mock.calls[0];
    return { ...result, source };
}

describe('profile dirty state wiring', () => {
    test('the Connection Manager registers its source once, with the tables the Update handler reads by', async () => {
        const { source } = await load();
        expect(source.tables.ccCommands).toEqual(expect.arrayContaining(['api', 'model', 'proxy', 'stop-strings']));
        expect(source.tables.tcCommands).toEqual(expect.arrayContaining(['sysprompt', 'sysprompt-state', 'instruct']));
        expect(source.tables.allowEmpty).toContain('stop-strings');
        expect(typeof source.tables.resolveServiceTier).toBe('function');
        expect(typeof source.readNext).toBe('function');
        expect(source.isApplying()).toBe(false);
        expect(typeof source.getApplySequence()).toBe('number');
    });

    test('readNext gives a clone that carries what a real Update would write, and leaves the saved record alone', async () => {
        const { source, state } = await load();
        const saved = state.extension_settings.connectionManager.profiles[0];
        const recordBefore = structuredClone(saved);

        const next = await source.readNext(saved);

        expect(next).not.toBe(saved);
        expect(next.model).toBe('gpt-5');
        expect(saved).toEqual(recordBefore);
        expect(getProfileDirtyCommands(saved, next, source.tables)).toEqual(['model']);
    });

    test('the clone read and a real Update click write the same applied values', async () => {
        const { source, state } = await load();
        const saved = state.extension_settings.connectionManager.profiles[0];
        const next = await source.readNext(saved);

        document.getElementById('update_connection_profile').click();
        await settle();

        const updated = state.extension_settings.connectionManager.profiles[0];
        expect(getProfileDirtyCommands(updated, next, source.tables)).toEqual([]);
        expect(next).toEqual(updated);
    });

    test('after an Update the same read is clean', async () => {
        const { source, state } = await load();
        document.getElementById('update_connection_profile').click();
        await settle();
        const updated = state.extension_settings.connectionManager.profiles[0];

        const next = await source.readNext(updated);
        expect(getProfileDirtyCommands(updated, next, source.tables)).toEqual([]);
    });

    test('isApplying is true while a profile apply runs and getApplySequence counts it', async () => {
        let applyingDuringApply = null;
        let lendedSource = null;
        const { source } = await load({
            commands: {
                model: async (_args, value) => {
                    applyingDuringApply = lendedSource.isApplying();
                    return value;
                },
            },
        });
        lendedSource = source;
        const sequenceBefore = source.getApplySequence();

        const profiles = document.getElementById('connection_profiles');
        profiles.value = 'p1';
        profiles.dispatchEvent(new Event('change'));
        await settle();

        expect(applyingDuringApply).toBe(true);
        expect(source.getApplySequence()).toBe(sequenceBefore + 1);
        expect(source.isApplying()).toBe(false);
    });
});
