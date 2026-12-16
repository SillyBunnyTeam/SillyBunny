/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { getProfileDirtyCommands } from '../../../public/scripts/extensions/connection-manager/profile-change-model.js';
import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';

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
        expect(typeof source.readNextInMode).toBe('function');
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

    describe('readNextInMode, the read in the profile\'s own mode', () => {
        test('reads the commands of the given mode on a clone, and leaves the saved record and its mode alone', async () => {
            const { source, state } = await load({ commandValues: { api: 'openai', model: 'gpt-5', proxy: 'None', 'reasoning-effort': 'high' } });
            const saved = state.extension_settings.connectionManager.profiles[0];
            saved['reasoning-effort'] = 'low';
            const recordBefore = structuredClone(saved);

            const next = await source.readNextInMode(saved, 'cc');

            expect(next).not.toBe(saved);
            expect(saved).toEqual(recordBefore);
            expect(next.mode).toBe('cc');
            expect(next['reasoning-effort']).toBe('high');
            expect(getProfileDirtyCommands(saved, next, source.tables)).toEqual(['model', 'reasoning-effort']);
        });

        test('reads the Text Completion commands for a Chat Completion profile when asked for tc, and drops the keys of cc', async () => {
            const { source, state } = await load({ commandValues: { api: 'ooba', model: 'm', context: 'ChatML' } });
            const saved = { ...state.extension_settings.connectionManager.profiles[0], proxy: 'None', 'reasoning-effort': 'low' };

            const next = await source.readNextInMode(saved, 'tc');

            expect(next.context).toBe('ChatML');
            expect(next).not.toHaveProperty('proxy');
            expect(next).not.toHaveProperty('reasoning-effort');
        });

        test('runs the same commands as the full read, with the same arguments, whatever the live mode', async () => {
            const calls = [];
            const record = name => async (args, value) => {
                calls.push([name, args.quiet, value]);
                return '';
            };
            const { source, state } = await load({ commands: { model: record('model'), 'reasoning-effort': record('reasoning-effort') } });
            const saved = state.extension_settings.connectionManager.profiles[0];

            await source.readNextInMode(saved, 'cc');

            expect(calls).toEqual([['model', 'true', ''], ['reasoning-effort', 'true', '']]);
        });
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

    describe('saveSelected, the Update the switch guard runs for Save', () => {
        /** Clicks Update, or calls the lent function, and records what each change of state looked like. */
        async function runUpdate(run) {
            const { source, state, eventSource, event_types, mocks } = await load();
            const timeline = [];
            eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, () => { timeline.push('updated'); });
            eventSource.on(event_types.CONNECTION_PROFILE_LOADED, () => { timeline.push('loaded'); });
            const recordBefore = structuredClone(state.extension_settings.connectionManager.profiles[0]);
            await run(source);
            await settle();
            const saved = state.extension_settings.connectionManager.profiles[0];
            return { saved, recordBefore, timeline, offers: mocks.undo.offerProfileUpdateUndo.mock.calls };
        }

        test('is the code the Update button runs: one record change, UPDATED then LOADED, and the Undo offer', async () => {
            const viaButton = await runUpdate(async () => { document.getElementById('update_connection_profile').click(); });
            document.body.replaceChildren();
            const viaSource = await runUpdate(source => source.saveSelected());

            for (const result of [viaButton, viaSource]) {
                expect(result.saved.model).toBe('gpt-5');
                expect(result.timeline).toEqual(['updated', 'loaded']);
                expect(result.offers).toHaveLength(1);
                expect(result.offers[0][0].profile).toBe(result.saved);
                expect(result.offers[0][0].before).toEqual(result.recordBefore);
            }
            expect(viaSource.saved).toEqual(viaButton.saved);
        });

        test('its promise covers the whole Update, the Undo offer included', async () => {
            const { source, mocks } = await load();
            await source.saveSelected();
            expect(mocks.undo.offerProfileUpdateUndo).toHaveBeenCalledTimes(1);
        });

        test('the button still does nothing while Update is disabled, and the lent function does not look at the button', async () => {
            const { source, mocks } = await load();
            const button = document.getElementById('update_connection_profile');
            button.classList.add('disabled');
            button.click();
            await settle();
            expect(mocks.undo.offerProfileUpdateUndo).not.toHaveBeenCalled();
            await source.saveSelected();
            expect(mocks.undo.offerProfileUpdateUndo).toHaveBeenCalledTimes(1);
        });
    });

    test.each(['openai', 'textgenerationwebui', 'kobold', 'koboldhorde', 'novel'])('getMainApi gives the live backend while it is %s', async mainApi => {
        const { source } = await load({ main_api: mainApi });
        expect(source.getMainApi()).toBe(mainApi);
    });

    test('resolveMainApi gives the backend that CONNECT_API_MAP names for a profile api', async () => {
        const { source } = await load({ script: { CONNECT_API_MAP: { claude: { selected: 'openai' }, ooba: { selected: 'textgenerationwebui' }, horde: { selected: 'koboldhorde' } } } });
        expect(source.resolveMainApi('claude')).toBe('openai');
        expect(source.resolveMainApi('ooba')).toBe('textgenerationwebui');
        expect(source.resolveMainApi('horde')).toBe('koboldhorde');
        expect(source.resolveMainApi('gone')).toBeUndefined();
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
