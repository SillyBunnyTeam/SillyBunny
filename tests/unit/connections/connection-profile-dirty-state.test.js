/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const EVENT_NAMES = {
    ONLINE_STATUS_CHANGED: 'online_status_changed',
    CHATCOMPLETION_SOURCE_CHANGED: 'chatcompletion_source_changed',
    CHATCOMPLETION_MODEL_CHANGED: 'chatcompletion_model_changed',
    MAIN_API_CHANGED: 'main_api_changed',
    OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after',
    PRESET_CHANGED: 'preset_changed',
    SECRET_ROTATED: 'secret_rotated',
    CHAT_CHANGED: 'chat_id_changed',
    SETTINGS_UPDATED: 'settings_updated',
    CONNECTION_PROFILE_LOADED: 'connection_profile_loaded',
    CONNECTION_PROFILE_UPDATED: 'connection_profile_updated',
    CONNECTION_PROFILE_DELETED: 'connection_profile_deleted',
};

const TABLES = {
    ccCommands: ['api', 'model', 'proxy', 'stop-strings'],
    tcCommands: ['api', 'model'],
    allowEmpty: ['stop-strings'],
    resolveServiceTier: () => undefined,
};

let controller;
let listeners;
let settings;
let source;
let readResult;
let sequence;
let applying;

const clean = profile => ({ ...profile, mode: 'cc' });
const changed = profile => ({ ...profile, mode: 'cc', model: 'gpt-5' });

function emit(name, ...args) {
    for (const handler of [...(listeners.get(name) ?? [])]) {
        handler(...args);
    }
}

function listenerCount() {
    return [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
}

function savedProfile(overrides = {}) {
    return { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', 'stop-strings': '', ...overrides };
}

/** Advances the clock and lets the awaited read of a recompute finish. */
async function advance(ms) {
    await jest.advanceTimersByTimeAsync(ms);
}

beforeEach(async () => {
    jest.useFakeTimers();
    jest.resetModules();
    listeners = new Map();
    settings = { connectionManager: { selectedProfile: 'p1', profiles: [savedProfile()] } };
    sequence = 0;
    applying = false;
    readResult = clean;
    source = {
        readNext: jest.fn(async profile => readResult(profile)),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => sequence),
        tables: TABLES,
    };

    await jest.unstable_mockModule(pub('scripts/events.js'), () => ({
        eventSource: {
            on: (name, handler) => {
                if (!listeners.has(name)) listeners.set(name, new Set());
                listeners.get(name).add(handler);
            },
            removeListener: (name, handler) => { listeners.get(name)?.delete(handler); },
        },
        event_types: EVENT_NAMES,
    }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: jest.fn() }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (index < values.length ? values[index] : ''), ''),
    }));
    controller = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

/** Subscribes and records what the listener is told, with whether the change may animate. */
function track() {
    const states = [];
    const animates = [];
    const unsubscribe = controller.subscribeProfileDirtyState(state => {
        states.push(state.dirty);
        animates.push(state.animate);
    });
    return { states, animates, unsubscribe };
}

/** Subscribes, lets the read that starts at once finish, and forgets that call, so a test counts the reads after it. */
async function trackSettled() {
    const tracked = track();
    await advance(0);
    source.readNext.mockClear();
    return tracked;
}

describe('profile dirty state controller', () => {
    test('no source means never dirty, and nothing is read', async () => {
        const { states } = track();
        await advance(5000);
        expect(states).toEqual([false]);
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test('a subscriber is told the current state at once, without a fade', () => {
        controller.registerProfileDirtySource(source);
        const { states, animates } = track();
        expect(states).toEqual([false]);
        expect(animates).toEqual([false]);
    });

    describe('the first read of a subscription', () => {
        test('starts at once, not after the debounce', async () => {
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            expect(source.readNext).toHaveBeenCalledTimes(1);
            await advance(0);
            expect(states).toEqual([false, true]);
        });

        test('arrives without a fade, and a later change fades', async () => {
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { animates } = track();
            await advance(0);
            expect(animates).toEqual([false, false]);
            readResult = clean;
            emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED);
            await advance(500);
            expect(animates).toEqual([false, false, true]);
        });

        test('waits for the skip rules: no read while an apply runs, and the first result still has no fade', async () => {
            applying = true;
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states, animates } = track();
            await advance(0);
            expect(source.readNext).not.toHaveBeenCalled();
            applying = false;
            await advance(500);
            expect(states).toEqual([false, true]);
            expect(animates).toEqual([false, false]);
        });

        test('a clean first result tells nobody, so a dot that was hidden stays hidden', async () => {
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            expect(states).toEqual([false]);
        });
    });

    test('a source registered while a panel is subscribed starts a read', async () => {
        const { states } = track();
        readResult = changed;
        controller.registerProfileDirtySource(source);
        await advance(500);
        expect(states).toEqual([false, true]);
    });

    describe('debounce', () => {
        test.each([
            ['an event', () => emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED)],
            ['an input event anywhere in the document', () => document.body.dispatchEvent(new Event('input', { bubbles: true }))],
            ['a change event anywhere in the document', () => document.body.dispatchEvent(new Event('change', { bubbles: true }))],
        ])('%s restarts the 500 ms wait', async (_name, trigger) => {
            controller.registerProfileDirtySource(source);
            await trackSettled();
            trigger();
            await advance(400);
            trigger();
            await advance(400);
            expect(source.readNext).not.toHaveBeenCalled();
            await advance(100);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });

        test('a burst of events costs one read', async () => {
            controller.registerProfileDirtySource(source);
            await trackSettled();
            for (let i = 0; i < 20; i++) {
                emit(EVENT_NAMES.ONLINE_STATUS_CHANGED);
                await advance(100);
            }
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });

        test('input from a node that stops its propagation still restarts the wait, because the listener is in the capture phase', async () => {
            const field = document.createElement('input');
            field.addEventListener('input', event => event.stopPropagation());
            document.body.append(field);
            controller.registerProfileDirtySource(source);
            await trackSettled();
            field.dispatchEvent(new Event('input', { bubbles: true }));
            await advance(400);
            field.dispatchEvent(new Event('input', { bubbles: true }));
            await advance(400);
            expect(source.readNext).not.toHaveBeenCalled();
            await advance(100);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });

        test.each(Object.entries(EVENT_NAMES))('%s restarts the wait: no read at the old deadline, one at the new', async (_key, name) => {
            controller.registerProfileDirtySource(source);
            await trackSettled();
            emit(EVENT_NAMES.ONLINE_STATUS_CHANGED);
            await advance(300);
            emit(name);
            await advance(300);
            expect(source.readNext).not.toHaveBeenCalled();
            await advance(200);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });
    });

    describe('while a profile apply runs', () => {
        test('the read is skipped and the wait re-armed until the apply ends', async () => {
            controller.registerProfileDirtySource(source);
            const { states } = await trackSettled();
            applying = true;
            readResult = changed;
            emit(EVENT_NAMES.CONNECTION_PROFILE_LOADED);
            await advance(2600);
            expect(source.readNext).not.toHaveBeenCalled();
            expect(states).toEqual([false]);
            applying = false;
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            expect(states).toEqual([false, true]);
        });
    });

    describe('the state belongs to a profile', () => {
        function selectWhileApplying(id) {
            applying = true;
            settings.connectionManager.selectedProfile = id;
        }

        test('a dirty state turns clean at once when another profile is selected, with the apply still running', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            expect(states).toEqual([false, true]);

            selectWhileApplying('p2');
            emit(EVENT_NAMES.CONNECTION_PROFILE_LOADED);
            expect(states).toEqual([false, true, false]);
        });

        test('the same holds for the document change event of the picker', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);

            selectWhileApplying('p2');
            document.body.dispatchEvent(new Event('change', { bubbles: true }));
            expect(states).toEqual([false, true, false]);
        });

        test('a recompute that finds another selected profile, with no event before it, turns the state clean', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);

            emit(EVENT_NAMES.CHAT_CHANGED);
            selectWhileApplying('p2');
            await advance(500);
            expect(states).toEqual([false, true, false]);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });

        test('a recompute that starts for another selected profile turns the state clean before its read ends', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);

            emit(EVENT_NAMES.CHAT_CHANGED);
            settings.connectionManager.selectedProfile = 'p2';
            source.readNext = jest.fn(() => new Promise(() => {}));
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            expect(states).toEqual([false, true, false]);
        });

        test('no selected profile turns a dirty state clean at once', async () => {
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            settings.connectionManager.selectedProfile = '';
            emit(EVENT_NAMES.CONNECTION_PROFILE_LOADED);
            expect(states).toEqual([false, true, false]);
        });

        test('the same profile stays dirty through an event while its apply runs', async () => {
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            applying = true;
            emit(EVENT_NAMES.CONNECTION_PROFILE_UPDATED);
            expect(states).toEqual([false, true]);
        });

        test('the new profile is then computed as usual', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);

            selectWhileApplying('p2');
            emit(EVENT_NAMES.CONNECTION_PROFILE_LOADED);
            applying = false;
            await advance(500);
            expect(states).toEqual([false, true, false, true]);
        });
    });

    describe('stale results', () => {
        function deferRead() {
            let finish;
            source.readNext = jest.fn(profile => new Promise(resolve => { finish = () => resolve(changed(profile)); }));
            return () => finish();
        }

        test('a result is dropped when another profile was selected during the read', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            const finish = deferRead();
            controller.registerProfileDirtySource(source);
            const { states } = track();
            settings.connectionManager.selectedProfile = 'p2';
            finish();
            await advance(0);
            expect(states).toEqual([false]);
        });

        test('a result is dropped when the apply sequence moved during the read', async () => {
            const finish = deferRead();
            controller.registerProfileDirtySource(source);
            const { states } = track();
            sequence = 1;
            finish();
            await advance(0);
            expect(states).toEqual([false]);
        });

        test('a dropped result is followed by a new read, so the state ends up right', async () => {
            let calls = 0;
            source.readNext = jest.fn(async profile => {
                calls += 1;
                if (calls === 1) sequence += 1;
                return changed(profile);
            });
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            expect(states).toEqual([false]);
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(2);
            expect(states).toEqual([false, true]);
        });

        test('a result is dropped when an event restarted the wait during the read, and the next read replaces it', async () => {
            const finish = deferRead();
            controller.registerProfileDirtySource(source);
            const { states } = track();
            emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED);
            finish();
            await advance(0);
            expect(states).toEqual([false]);
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(2);
            finish();
            await advance(0);
            expect(states).toEqual([false, true]);
        });

        test('a result is dropped when the last subscriber left during the read', async () => {
            const finish = deferRead();
            controller.registerProfileDirtySource(source);
            const { states, unsubscribe } = track();
            unsubscribe();
            finish();
            await advance(0);
            expect(states).toEqual([false]);
        });
    });

    describe('a disabled connect button', () => {
        function addBusyButton() {
            const button = document.createElement('div');
            button.className = 'api_button disabled';
            document.body.append(button);
            return button;
        }

        test('defers the read for at most 3 s from when it was first seen, then reads anyway', async () => {
            addBusyButton();
            controller.registerProfileDirtySource(source);
            track();
            await advance(2500);
            expect(source.readNext).not.toHaveBeenCalled();
            await advance(1000);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });

        test('reads as soon as the button is enabled again', async () => {
            const button = addBusyButton();
            controller.registerProfileDirtySource(source);
            track();
            await advance(1000);
            button.classList.remove('disabled');
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
        });

        test('a button that comes and goes gets a fresh window each time it shows', async () => {
            const button = addBusyButton();
            controller.registerProfileDirtySource(source);
            track();
            await advance(1500);
            button.classList.remove('disabled');
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            button.classList.add('disabled');
            emit(EVENT_NAMES.ONLINE_STATUS_CHANGED);
            await advance(2500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            await advance(1000);
            expect(source.readNext).toHaveBeenCalledTimes(2);
        });

        test('a stuck button does not stall later reads', async () => {
            addBusyButton();
            controller.registerProfileDirtySource(source);
            track();
            await advance(3500);
            expect(source.readNext).toHaveBeenCalledTimes(1);
            emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED);
            await advance(500);
            expect(source.readNext).toHaveBeenCalledTimes(2);
        });
    });

    describe('subscribers', () => {
        test('nothing is bound and nothing is read without a subscriber, whatever happens in the document', async () => {
            controller.registerProfileDirtySource(source);
            emit(EVENT_NAMES.CHAT_CHANGED);
            document.body.dispatchEvent(new Event('input', { bubbles: true }));
            emit(EVENT_NAMES.SETTINGS_UPDATED);
            await advance(5000);
            expect(listenerCount()).toBe(0);
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('unsubscribing the last subscriber removes every listener and the pending read', async () => {
            const addSpy = jest.spyOn(document, 'addEventListener');
            const removeSpy = jest.spyOn(document, 'removeEventListener');
            controller.registerProfileDirtySource(source);
            const first = await trackSettled();
            const second = await trackSettled();
            expect(listenerCount()).toBeGreaterThan(0);
            emit(EVENT_NAMES.CHAT_CHANGED);
            first.unsubscribe();
            expect(listenerCount()).toBeGreaterThan(0);
            second.unsubscribe();
            expect(listenerCount()).toBe(0);
            for (const [type, handler, options] of addSpy.mock.calls) {
                expect(removeSpy).toHaveBeenCalledWith(type, handler, options);
            }
            expect(addSpy.mock.calls.map(call => call[0]).sort()).toEqual(['change', 'input']);
            await advance(5000);
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('after the last subscriber left, a document input causes no read', async () => {
            controller.registerProfileDirtySource(source);
            const { unsubscribe } = await trackSettled();
            unsubscribe();
            document.body.dispatchEvent(new Event('input', { bubbles: true }));
            emit(EVENT_NAMES.SETTINGS_UPDATED);
            await advance(5000);
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('a second unsubscribe does nothing', async () => {
            controller.registerProfileDirtySource(source);
            const first = await trackSettled();
            const second = await trackSettled();
            first.unsubscribe();
            first.unsubscribe();
            expect(listenerCount()).toBeGreaterThan(0);
            second.unsubscribe();
            expect(listenerCount()).toBe(0);
        });

        test('a new subscriber after teardown reads again at once, and is first told the state it had', async () => {
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const first = track();
            await advance(0);
            expect(first.states).toEqual([false, true]);
            first.unsubscribe();

            readResult = clean;
            const second = track();
            expect(second.states).toEqual([true]);
            expect(second.animates).toEqual([false]);
            await advance(0);
            expect(source.readNext).toHaveBeenCalledTimes(2);
            expect(second.states).toEqual([true, false]);
            expect(second.animates).toEqual([false, false]);
        });

        test('a profile selected while nobody was subscribed does not inherit the old state', async () => {
            settings.connectionManager.profiles.push(savedProfile({ id: 'p2', name: 'Two' }));
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const first = track();
            await advance(0);
            first.unsubscribe();

            settings.connectionManager.selectedProfile = 'p2';
            applying = true;
            const second = track();
            expect(second.states).toEqual([false]);
        });
    });

    describe('no profile', () => {
        test('no selected profile is clean, without a read', async () => {
            settings.connectionManager.selectedProfile = '';
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(500);
            expect(source.readNext).not.toHaveBeenCalled();
            expect(states).toEqual([false]);
        });

        test('a selected id with no saved profile is clean, without a read', async () => {
            settings.connectionManager.selectedProfile = 'gone';
            controller.registerProfileDirtySource(source);
            track();
            await advance(500);
            expect(source.readNext).not.toHaveBeenCalled();
        });
    });

    describe('a failing read', () => {
        test('keeps the last state, logs once, and does not throw out of the controller', async () => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            readResult = changed;
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            expect(states).toEqual([false, true]);

            source.readNext.mockRejectedValue(new Error('boom'));
            emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED);
            await advance(500);
            emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED);
            await advance(500);
            expect(states).toEqual([false, true]);
            expect(source.readNext).toHaveBeenCalledTimes(3);
            expect(warn).toHaveBeenCalledTimes(1);
        });

        test('a read that throws before it returns a promise is handled the same way', async () => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            source.readNext = jest.fn(() => { throw new Error('sync boom'); });
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(500);
            expect(states).toEqual([false]);
            expect(warn).toHaveBeenCalledTimes(1);
        });

        test('a later good read still updates the state', async () => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            source.readNext.mockRejectedValueOnce(new Error('boom'));
            controller.registerProfileDirtySource(source);
            const { states } = track();
            await advance(0);
            readResult = changed;
            emit(EVENT_NAMES.CHATCOMPLETION_MODEL_CHANGED);
            await advance(500);
            expect(states).toEqual([false, true]);
        });
    });

    test('a listener that throws does not stop the others or the controller', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        readResult = changed;
        controller.registerProfileDirtySource(source);
        controller.subscribeProfileDirtyState(() => { throw new Error('listener'); });
        const { states } = track();
        await advance(500);
        expect(states).toEqual([false, true]);
    });
});
