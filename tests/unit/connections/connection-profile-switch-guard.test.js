/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { importTabsModule } from '../../support/util/tabs-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const TABLES = {
    ccCommands: ['api', 'model', 'proxy', 'stop-strings'],
    tcCommands: ['api', 'model'],
    allowEmpty: ['stop-strings'],
    resolveServiceTier: () => undefined,
};

// What CONNECT_API_MAP[api].selected gives.
const MAIN_APIS = { openai: 'openai', claude: 'openai', ooba: 'textgenerationwebui', koboldcpp: 'textgenerationwebui', kobold: 'kobold', horde: 'koboldhorde', novel: 'novel' };

let controller;
let settings;
let source;
let readResult;
let applying;
let sequence;
let ask;
let liveApi;
let ownModeResult;

const clean = profile => ({ ...profile });
const changed = profile => ({ ...profile, model: 'gpt-5' });

beforeEach(async () => {
    jest.resetModules();
    settings = {
        connectionManager: {
            selectedProfile: 'p1',
            profiles: [
                { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', 'stop-strings': '' },
                { id: 'p2', name: 'Two', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', 'stop-strings': '' },
            ],
        },
    };
    applying = false;
    sequence = 0;
    readResult = changed;
    ask = jest.fn(async () => 'cancel');
    liveApi = 'openai';
    ownModeResult = clean;
    source = {
        readNext: jest.fn(async profile => readResult({ ...profile })),
        readNextInMode: jest.fn(async profile => ownModeResult({ ...profile })),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => sequence),
        getMainApi: jest.fn(() => liveApi),
        resolveMainApi: jest.fn(api => MAIN_APIS[api]),
        saveSelected: jest.fn(async () => {}),
        tables: TABLES,
    };

    await jest.unstable_mockModule(pub('scripts/events.js'), () => ({
        eventSource: { on: jest.fn(), removeListener: jest.fn() },
        event_types: {},
    }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: ask }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (index < values.length ? values[index] : ''), ''),
    }));
    controller = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('confirmProfileSwitch', () => {
    describe('answers true without a dialog', () => {
        test('when no source is registered (the extension is off)', async () => {
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
        });

        test.each([
            ['the same profile', 'p1'],
            ['<None>', ''],
        ])('for %s, and nothing is read', async (_label, nextId) => {
            controller.registerProfileDirtySource(source);
            await expect(controller.confirmProfileSwitch(nextId)).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('while a profile apply is running, and nothing is read', async () => {
            controller.registerProfileDirtySource(source);
            applying = true;
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('with no selected profile', async () => {
            controller.registerProfileDirtySource(source);
            settings.connectionManager.selectedProfile = '';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
        });

        test('when the selected profile has no unsaved changes', async () => {
            controller.registerProfileDirtySource(source);
            readResult = clean;
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            expect(ask).not.toHaveBeenCalled();
        });

        test('when the read fails and the mark does not show for this profile, and warns in the console', async () => {
            controller.registerProfileDirtySource(source);
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            source.readNext.mockRejectedValue(new Error('read'));
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledTimes(1);
        });

        test('when another profile is selected while the read is in flight', async () => {
            controller.registerProfileDirtySource(source);
            source.readNext.mockImplementation(async profile => {
                settings.connectionManager.selectedProfile = 'p2';
                return changed(profile);
            });
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
        });

        test('when an apply starts while the read is in flight', async () => {
            controller.registerProfileDirtySource(source);
            source.readNext.mockImplementation(async profile => {
                sequence += 1;
                return changed(profile);
            });
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
        });
    });

    describe('after a backend change', () => {
        beforeEach(() => {
            controller.registerProfileDirtySource(source);
        });

        const profile = fields => {
            const [saved] = settings.connectionManager.profiles;
            for (const key of ['mode', 'api']) delete saved[key];
            Object.assign(saved, fields);
        };

        test.each([
            ['Text Completions', 'textgenerationwebui'],
            ['Other (Kobold Classic)', 'kobold'],
            ['Other (AI Horde)', 'koboldhorde'],
            ['Other (NovelAI)', 'novel'],
        ])('a Chat Completions profile with %s live and nothing edited outside the live API: no dialog, no full read, nothing saved', async (_label, mainApi) => {
            liveApi = mainApi;
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
            expect(source.readNext).not.toHaveBeenCalled();
            expect(source.saveSelected).not.toHaveBeenCalled();
        });

        test.each([
            ['Chat Completions', 'openai'],
            ['Other', 'kobold'],
        ])('a Text Completions profile with %s live and nothing edited outside the live API: no dialog', async (_label, mainApi) => {
            profile({ mode: 'tc', api: 'ooba' });
            liveApi = mainApi;
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('a Text Completions profile with Text Completions live asks', async () => {
            profile({ mode: 'tc', api: 'ooba' });
            liveApi = 'textgenerationwebui';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(ask).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['Kobold Classic', 'kobold', 'kobold'],
            ['AI Horde', 'horde', 'koboldhorde'],
            ['NovelAI', 'novel', 'novel'],
        ])('a %s profile (saved as Text Completion mode) asks only while Other is live', async (_label, api, mainApi) => {
            profile({ mode: 'tc', api });
            liveApi = 'textgenerationwebui';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();

            liveApi = mainApi;
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(ask).toHaveBeenCalledTimes(1);
        });

        test('a Chat Completions profile with Chat Completions live asks, whatever the source', async () => {
            profile({ mode: 'cc', api: 'claude' });
            liveApi = 'openai';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(ask).toHaveBeenCalledTimes(1);
        });

        test('a profile with neither mode nor api is a Text Completions profile', async () => {
            profile({});
            liveApi = 'openai';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(ask).not.toHaveBeenCalled();

            liveApi = 'textgenerationwebui';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(ask).toHaveBeenCalledTimes(1);
        });

        test('a profile with a mode but an api the map does not know falls back to its mode', async () => {
            profile({ mode: 'cc', api: 'gone' });
            liveApi = 'textgenerationwebui';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            liveApi = 'openai';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        });
    });

    describe('with unsaved changes', () => {
        beforeEach(() => {
            controller.registerProfileDirtySource(source);
        });

        test('Cancel keeps the profile and saves nothing', async () => {
            ask.mockResolvedValue('cancel');
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(ask).toHaveBeenCalledTimes(1);
            expect(source.saveSelected).not.toHaveBeenCalled();
        });

        test('Discard lets the switch go on and saves nothing', async () => {
            ask.mockResolvedValue('discard');
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
            expect(source.saveSelected).not.toHaveBeenCalled();
        });

        test('Save runs the Update first, then lets the switch go on', async () => {
            const order = [];
            ask.mockResolvedValue('save');
            source.saveSelected.mockImplementation(async () => { order.push('save'); });
            const result = await controller.confirmProfileSwitch('p2').then(value => { order.push('resolved'); return value; });
            expect(result).toBe(true);
            expect(order).toEqual(['save', 'resolved']);
            expect(source.saveSelected).toHaveBeenCalledTimes(1);
        });

        test('Save that throws keeps the profile and logs the error', async () => {
            const error = jest.spyOn(console, 'error').mockImplementation(() => {});
            const failure = new Error('update');
            ask.mockResolvedValue('save');
            source.saveSelected.mockRejectedValue(failure);
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(error).toHaveBeenCalledWith(expect.any(String), failure);
        });

        test('reads fresh at the pick, not from the debounced state', async () => {
            jest.useFakeTimers();
            try {
                readResult = clean;
                const states = [];
                const unsubscribe = controller.subscribeProfileDirtyState(state => states.push(state.dirty));
                await jest.advanceTimersByTimeAsync(0);
                expect(states).toEqual([false]);

                readResult = changed;
                // No debounce has run: a live change was made less than 500 ms ago.
                await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
                expect(ask).toHaveBeenCalledTimes(1);
                unsubscribe();
            } finally {
                jest.useRealTimers();
            }
        });

        test('a dirty state that is stale-true does not ask when the fresh read is clean', async () => {
            jest.useFakeTimers();
            try {
                readResult = changed;
                const unsubscribe = controller.subscribeProfileDirtyState(() => {});
                await jest.advanceTimersByTimeAsync(0);

                readResult = clean;
                await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
                expect(ask).not.toHaveBeenCalled();
                unsubscribe();
            } finally {
                jest.useRealTimers();
            }
        });

        describe.each([
            ['Save', 'save'],
            ['Discard', 'discard'],
        ])('%s, when the situation changes while the dialog is open', (_label, answer) => {
            test.each([
                ['another profile is selected', () => { settings.connectionManager.selectedProfile = 'p2'; }],
                ['an apply has started and finished', () => { sequence += 1; }],
                ['an apply is running', () => { applying = true; }],
            ])('%s: the answer is false and nothing is saved', async (_what, change) => {
                ask.mockImplementation(async () => {
                    change();
                    return answer;
                });
                await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
                expect(source.saveSelected).not.toHaveBeenCalled();
            });

            test('nothing changed: the answer holds', async () => {
                ask.mockResolvedValue(answer);
                await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
                expect(source.saveSelected).toHaveBeenCalledTimes(answer === 'save' ? 1 : 0);
            });
        });

        test('Save returns false without saving when the live Backend Type changes while the dialog is open', async () => {
            ask.mockImplementation(async () => {
                liveApi = 'textgenerationwebui';
                return 'save';
            });
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(source.saveSelected).not.toHaveBeenCalled();
        });

        test('Save returns false when saveSelected reports it was skipped', async () => {
            ask.mockResolvedValue('save');
            source.saveSelected.mockResolvedValueOnce(false);
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        });

        test('Save returns false when another switch takes over during saveSelected', async () => {
            ask.mockResolvedValue('save');
            source.saveSelected.mockImplementationOnce(async () => {
                sequence += 1;
                return true;
            });
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        });

        describe('when the fresh read fails', () => {
            beforeEach(() => {
                jest.spyOn(console, 'warn').mockImplementation(() => {});
                jest.useFakeTimers();
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            /** Subscribes, so that the controller holds a state for the selected profile, then makes every later read fail. */
            async function holdState(dirty) {
                readResult = dirty ? changed : clean;
                const unsubscribe = controller.subscribeProfileDirtyState(() => {});
                await jest.advanceTimersByTimeAsync(0);
                source.readNext.mockRejectedValue(new Error('read'));
                return unsubscribe;
            }

            test('a mark that shows for this profile counts: the user is asked', async () => {
                const unsubscribe = await holdState(true);
                await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
                expect(ask).toHaveBeenCalledTimes(1);
                unsubscribe();
            });

            test('a clean state lets the switch go on without a question', async () => {
                const unsubscribe = await holdState(false);
                await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
                expect(ask).not.toHaveBeenCalled();
                unsubscribe();
            });

            test('a dirty state of another profile does not count', async () => {
                const unsubscribe = await holdState(true);
                settings.connectionManager.selectedProfile = 'p2';
                settings.connectionManager.profiles.push({ id: 'p3', name: 'Three', mode: 'cc', api: 'openai' });
                await expect(controller.confirmProfileSwitch('p3')).resolves.toBe(true);
                expect(ask).not.toHaveBeenCalled();
                unsubscribe();
            });
        });

        test('is not held back by a connect button that is disabled', async () => {
            document.body.innerHTML = '<button class="api_button disabled"></button>';
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(ask).toHaveBeenCalledTimes(1);
            document.body.replaceChildren();
        });
    });
});

describe('Connections panel guard in the tabs module', () => {
    let loaded = null;

    afterEach(() => {
        loaded?.cleanup();
        loaded = null;
    });

    test('the panel gets the dirty-state subscription, the switch guard and the capture of unsaved edits from the Connection Manager module', async () => {
        const subscribeProfileDirtyState = jest.fn(() => () => {});
        const confirmProfileSwitch = jest.fn(async () => true);
        const captureProfileEdits = jest.fn(async () => {});
        let deps = null;
        loaded = await importTabsModule({
            mocks: {
                'scripts/extensions/connection-manager/profile-dirty-state.js': { subscribeProfileDirtyState, confirmProfileSwitch, captureProfileEdits },
                'scripts/sillybunny-connections-panel.js': base => ({
                    ...base,
                    createConnectionsPanel: jest.fn(options => {
                        deps = options;
                        return { column: document.createElement('div'), sync: jest.fn() };
                    }),
                }),
            },
        });

        expect(deps).not.toBeNull();
        deps.subscribeProfileDirtyState(() => {});
        expect(subscribeProfileDirtyState).toHaveBeenCalledTimes(1);
        await expect(deps.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(confirmProfileSwitch).toHaveBeenCalledWith('p2');
        await deps.captureProfileEdits('text');
        expect(captureProfileEdits).toHaveBeenCalledWith('text');
    });
});
