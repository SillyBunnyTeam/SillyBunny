/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

// jsdom has no structuredClone, as in the Connection Manager harness.
if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const TABLES = {
    ccCommands: ['api', 'preset', 'model', 'start-reply-with'],
    tcCommands: ['api', 'preset', 'model', 'context'],
    allowEmpty: ['start-reply-with'],
    resolveServiceTier: () => undefined,
};
const EVENTS = {
    UPDATED: 'updated',
    LOADED: 'loaded',
    DELETED: 'deleted',
    GENERATION_STARTED: 'generation_started',
    GENERATION_ENDED: 'generation_ended',
    GENERATION_STOPPED: 'generation_stopped',
    GROUP_WRAPPER_FINISHED: 'group_wrapper_finished',
    ONLINE_STATUS_CHANGED: 'online_status_changed',
    PRESET_CHANGED: 'preset_changed',
    OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after',
};
const BODY = 'A script switched to another connection profile';

let notices;
let keptValues;
let controller;
let settings;
let source;
let handlers;
let applying;
let sequence;
let generating;
let applied;
let fullRead;
let toasts;
let fixToastrForDialogs;
let ask;
let pickOutcome;
let select;

const clean = profile => ({ ...profile });
const editedModel = profile => ({ ...profile, model: 'gpt-5' });

async function emit(name, ...args) {
    for (const handler of [...(handlers.get(name) ?? [])]) await handler(...args);
}

function makeToast(kind, message, title, options) {
    const toast = { kind, message, title, options, element: document.createElement('div'), cleared: false };
    toast.element.append(message);
    toasts.push(toast);
    return toast.element;
}

const lastToast = () => toasts[toasts.length - 1];
const toastOf = element => toasts.find(toast => toast.element === element);

beforeEach(async () => {
    jest.resetModules();
    jest.useFakeTimers();
    settings = {
        connectionManager: {
            selectedProfile: 'p1',
            profiles: [
                { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', 'start-reply-with': '' },
                { id: 'p2', name: 'Two <b>', mode: 'cc', api: 'openai', model: 'm' },
            ],
        },
    };
    handlers = new Map();
    applying = false;
    sequence = 4;
    generating = false;
    fullRead = clean;
    toasts = [];
    applied = [];
    ask = jest.fn(async () => 'cancel');
    pickOutcome = 'applied';
    document.body.innerHTML = '<select id="connection_profiles"><option value="">None</option><option value="p1">One</option><option value="p2">Two</option></select>';
    select = document.getElementById('connection_profiles');
    select.value = 'p1';
    select.addEventListener('change', async () => {
        keptValues.noteUserSwitch();
        sequence += 1;
        if (pickOutcome === 'applied') {
            settings.connectionManager.selectedProfile = select.value;
            await emit(EVENTS.LOADED, 'name');
        } else if (pickOutcome === 'overtaken') {
            // Another switch counts its apply while this one is still running.
            applying = true;
            setTimeout(() => { sequence += 1; }, 300);
        }
    });
    source = {
        readNext: jest.fn(async profile => fullRead({ ...profile })),
        readNextInMode: jest.fn(async profile => clean({ ...profile })),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => sequence),
        getMainApi: jest.fn(() => 'openai'),
        resolveMainApi: jest.fn(() => 'openai'),
        saveSelected: jest.fn(async () => {}),
        applyValues: jest.fn(async (values, options) => {
            applied.push({ values: structuredClone(values), options });
            if (options.newApply) sequence += 1;
            return true;
        }),
        tables: TABLES,
    };
    globalThis.toastr = {
        success: jest.fn((message, title, options) => makeToast('success', message, title, options)),
        info: jest.fn((message, title, options) => makeToast('info', message, title, options)),
        clear: jest.fn(element => {
            const toast = toastOf(element);
            if (toast) {
                toast.cleared = true;
                toast.options.onHidden?.();
            }
        }),
    };

    const eventSource = {
        on: jest.fn((name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler])),
        once: jest.fn((name, handler) => {
            const once = (...args) => {
                handlers.set(name, (handlers.get(name) ?? []).filter(known => known !== once));
                return handler(...args);
            };
            handlers.set(name, [...(handlers.get(name) ?? []), once]);
        }),
        removeListener: jest.fn((name, handler) => handlers.set(name, (handlers.get(name) ?? []).filter(known => known !== handler))),
        emit: jest.fn(),
    };
    const eventTypes = {
        CONNECTION_PROFILE_UPDATED: EVENTS.UPDATED,
        CONNECTION_PROFILE_LOADED: EVENTS.LOADED,
        CONNECTION_PROFILE_DELETED: EVENTS.DELETED,
        GENERATION_STARTED: EVENTS.GENERATION_STARTED,
        GENERATION_ENDED: EVENTS.GENERATION_ENDED,
        GENERATION_STOPPED: EVENTS.GENERATION_STOPPED,
        GROUP_WRAPPER_FINISHED: EVENTS.GROUP_WRAPPER_FINISHED,
        ONLINE_STATUS_CHANGED: EVENTS.ONLINE_STATUS_CHANGED,
        PRESET_CHANGED: EVENTS.PRESET_CHANGED,
        OAI_PRESET_CHANGED_AFTER: EVENTS.OAI_PRESET_CHANGED_AFTER,
    };
    await jest.unstable_mockModule(pub('scripts/events.js'), () => ({ eventSource, event_types: eventTypes }));
    await jest.unstable_mockModule(pub('script.js'), () => ({
        eventSource,
        event_types: eventTypes,
        saveSettings: jest.fn(async () => {}),
        isGenerating: () => generating,
    }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    fixToastrForDialogs = jest.fn();
    await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({ fixToastrForDialogs }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: ask }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
    controller = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
    keptValues = await import('../../../public/scripts/extensions/connection-manager/profile-kept-values.js');
    notices = await import('../../../public/scripts/extensions/connection-manager/profile-kept-notices.js');
    controller.registerProfileDirtySource(source);
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete globalThis.toastr;
});

const profileOne = () => settings.connectionManager.profiles[0];

describe('the Reload toast', () => {
    test('prepareProfileReload reads the unsaved values of the selected profile, and nothing for a clean one', async () => {
        await expect(notices.prepareProfileReload()).resolves.toBeNull();
        fullRead = editedModel;
        const values = await notices.prepareProfileReload();
        expect(values.steps[0].model).toBe('gpt-5');
    });

    test('a clean Reload offers no Undo, so the caller keeps upstream\'s toast', () => {
        expect(notices.offerProfileReloadUndo(profileOne(), null)).toBe(false);
        expect(toasts).toHaveLength(0);
    });

    test('with unsaved values it shows "Connection profile reloaded" and an Undo button, with the default toast timing', async () => {
        fullRead = editedModel;
        const values = await notices.prepareProfileReload();
        expect(notices.offerProfileReloadUndo(profileOne(), values)).toBe(true);
        const toast = lastToast();
        expect(toast.kind).toBe('success');
        expect(toast.message.firstChild.textContent).toBe('Connection profile reloaded');
        expect(toast.message.querySelector('button').textContent).toBe('Undo');
        expect(toast.options.escapeHtml).toBe(false);
        expect(toast.options).not.toHaveProperty('timeOut');
    });

    test('Undo applies the kept values once, as an apply of its own, and the toast goes', async () => {
        fullRead = editedModel;
        const values = await notices.prepareProfileReload();
        notices.offerProfileReloadUndo(profileOne(), values);
        fullRead = clean;
        const button = lastToast().message.querySelector('button');
        button.click();
        button.click();
        await jest.advanceTimersByTimeAsync(0);
        expect(applied).toHaveLength(1);
        expect(applied[0].options).toEqual({ newApply: true });
        expect(applied[0].values[0].model).toBe('gpt-5');
        expect(button.disabled).toBe(true);
        expect(lastToast().cleared).toBe(true);
    });

    test.each([
        ['another apply started since', () => { sequence += 1; }],
        ['another profile is selected', () => { settings.connectionManager.selectedProfile = 'p2'; }],
        ['an apply is running', () => { applying = true; }],
    ])('Undo does nothing when %s, and the toast goes', async (_name, change) => {
        fullRead = editedModel;
        const values = await notices.prepareProfileReload();
        notices.offerProfileReloadUndo(profileOne(), values);
        fullRead = clean;
        change();
        lastToast().message.querySelector('button').click();
        await jest.advanceTimersByTimeAsync(0);
        expect(applied).toHaveLength(0);
        expect(lastToast().cleared).toBe(true);
    });

    test('Undo does nothing when the live settings are no longer what the Reload left, and the toast goes', async () => {
        fullRead = editedModel;
        const values = await notices.prepareProfileReload();
        notices.offerProfileReloadUndo(profileOne(), values);
        // The user edited the profile's settings by hand after the Reload: the fresh read shows it unsaved again.
        fullRead = profile => ({ ...profile, model: 'typed-after-reload' });
        lastToast().message.querySelector('button').click();
        await jest.advanceTimersByTimeAsync(0);
        expect(applied).toHaveLength(0);
        expect(lastToast().cleared).toBe(true);
    });

    test('Undo does nothing when another switch starts during the dirty check', async () => {
        fullRead = editedModel;
        const values = await notices.prepareProfileReload();
        notices.offerProfileReloadUndo(profileOne(), values);
        let releaseRead;
        source.readNext.mockImplementationOnce(() => new Promise(resolve => {
            releaseRead = () => resolve(clean(profileOne()));
        }));
        lastToast().message.querySelector('button').click();
        await jest.advanceTimersByTimeAsync(0);
        sequence += 1;
        settings.connectionManager.selectedProfile = 'p2';
        releaseRead();
        await jest.advanceTimersByTimeAsync(0);
        expect(applied).toHaveLength(0);
        expect(lastToast().cleared).toBe(true);
    });

    test('a rename of the profile keeps the toast and its Undo', async () => {
        fullRead = editedModel;
        notices.offerProfileReloadUndo(profileOne(), await notices.prepareProfileReload());
        const toast = lastToast();
        await emit(EVENTS.UPDATED, { id: 'p1', name: 'One', model: 'a' }, { id: 'p1', name: 'Uno', model: 'a' });
        expect(toast.cleared).toBe(false);
    });

    describe('the toast goes', () => {
        const offer = async () => {
            fullRead = editedModel;
            notices.offerProfileReloadUndo(profileOne(), await notices.prepareProfileReload());
            return lastToast();
        };

        test('on a newer switch or Reload, which both emit CONNECTION_PROFILE_LOADED', async () => {
            const toast = await offer();
            await emit(EVENTS.LOADED, 'Two');
            expect(toast.cleared).toBe(true);
        });

        test('on an Update or an Undo of an Update of the profile, which change what it applies', async () => {
            const toast = await offer();
            await emit(EVENTS.UPDATED, { id: 'p1', model: 'a' }, { id: 'p1', model: 'b' });
            expect(toast.cleared).toBe(true);
        });

        test('on the deletion of the profile', async () => {
            const toast = await offer();
            await emit(EVENTS.DELETED, { id: 'p1' });
            expect(toast.cleared).toBe(true);
        });

        test('not on a favorite toggle or on an update of another profile', async () => {
            const toast = await offer();
            await emit(EVENTS.UPDATED, { id: 'p1', model: 'a', fav: false }, { id: 'p1', model: 'a', fav: true });
            await emit(EVENTS.UPDATED, { id: 'p2', model: 'a' }, { id: 'p2', model: 'b' });
            await emit(EVENTS.DELETED, { id: 'p2' });
            expect(toast.cleared).toBe(false);
        });

        test('when the next Reload commits, and its listeners go with it (not during prepare alone)', async () => {
            const toast = await offer();
            await notices.prepareProfileReload();
            expect(toast.cleared).toBe(false);
            notices.commitProfileReload();
            expect(toast.cleared).toBe(true);
            expect([...handlers.values()].flat()).toHaveLength(0);
        });
    });

    test('a committed Reload ends the values a script kept, while prepareProfileReload leaves them intact if Reload aborts', async () => {
        fullRead = editedModel;
        await keptValues.keepValuesOnScriptedLeave('p1', 'p2');
        expect(keptValues.getKeptValues()).not.toBeNull();
        await notices.prepareProfileReload();
        expect(keptValues.getKeptValues()).not.toBeNull();
        notices.commitProfileReload();
        expect(keptValues.getKeptValues()).toBeNull();
    });
});

describe('the Restore notification', () => {
    const leaveWithUnsavedValues = async () => {
        notices.watchKeptValues();
        fullRead = editedModel;
        await keptValues.keepValuesOnScriptedLeave('p1', 'p2');
        settings.connectionManager.selectedProfile = 'p2';
        select.value = 'p2';
        sequence += 1;
        await emit(EVENTS.LOADED, 'Two <b>');
    };
    const generationStarted = (signal = new AbortController().signal) => emit(EVENTS.GENERATION_STARTED, 'quiet', { signal }, false);

    test('shows after the quiet time, names the profile as text, and carries the body text and a Restore button', async () => {
        await leaveWithUnsavedValues();
        expect(toasts).toHaveLength(0);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        expect(toasts).toHaveLength(1);
        const toast = lastToast();
        expect(toast.kind).toBe('info');
        expect(toast.title.textContent).toBe('Your changes to “One” were replaced');
        expect(toast.message.textContent).toContain(BODY);
        expect(toast.message.querySelector('button').textContent).toBe('Restore');
        expect(toast.message.querySelector('[data-sb-copy-placeholder]')).toBeNull();
        expect(toast.options.timeOut).toBe(0);
        expect(toast.options.extendedTimeOut).toBe(0);
        expect(toast.options.escapeHtml).toBe(false);
    });

    test('a toast that goes keeps the toast container alive inside open dialogs, because its own onHidden replaces the global one', async () => {
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        expect(fixToastrForDialogs).not.toHaveBeenCalled();

        lastToast().options.onHidden();

        expect(fixToastrForDialogs).toHaveBeenCalledTimes(1);
    });

    test('the profile\'s name is never read as markup', async () => {
        settings.connectionManager.profiles[0].name = '<img src=x onerror=alert(1)>';
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        expect(lastToast().title.querySelector('img')).toBeNull();
        expect(lastToast().title.textContent).toBe('Your changes to “<img src=x onerror=alert(1)>” were replaced');
    });

    test('never shows while a script switches back inside the quiet time', async () => {
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS - 1000);
        settings.connectionManager.selectedProfile = 'p1';
        await keptValues.restoreKeptValuesOnReturn(profileOne(), 4);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
        expect(toasts).toHaveLength(0);
    });

    test('waits while a generation runs, however long it takes, and counts the quiet time from its end', async () => {
        await leaveWithUnsavedValues();
        generating = true;
        await emit(EVENTS.GENERATION_STARTED);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 5);
        expect(toasts).toHaveLength(0);
        generating = false;
        await emit(EVENTS.GENERATION_ENDED);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS - 100);
        expect(toasts).toHaveLength(0);
        await jest.advanceTimersByTimeAsync(200);
        expect(toasts).toHaveLength(1);
    });

    describe('while a generation is in flight (counted from its start to its end)', () => {
        test('waits through the interceptor phase, when `isGenerating()` is still false, and counts the quiet time from the end', async () => {
            await leaveWithUnsavedValues();
            await generationStarted();
            expect(generating).toBe(false);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 4);
            expect(toasts).toHaveLength(0);
            await emit(EVENTS.GENERATION_ENDED);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS - 100);
            expect(toasts).toHaveLength(0);
            await jest.advanceTimersByTimeAsync(200);
            expect(toasts).toHaveLength(1);
        });

        test('shows during the same wait when the generation is not counted, so the wait is what holds it back', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            expect(toasts).toHaveLength(1);
        });

        test('a stop ends it too', async () => {
            await leaveWithUnsavedValues();
            await generationStarted();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            await emit(EVENTS.GENERATION_STOPPED);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS + 100);
            expect(toasts).toHaveLength(1);
        });

        test('a dry run and an auxiliary generation are not counted', async () => {
            await leaveWithUnsavedValues();
            await emit(EVENTS.GENERATION_STARTED, 'normal', { signal: new AbortController().signal }, true);
            await emit(EVENTS.GENERATION_STARTED, 'quiet', { signal: new AbortController().signal, isAuxiliaryGeneration: true }, false);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            expect(toasts).toHaveLength(1);
        });

        test('a generation that was aborted without an end event is not counted for ever', async () => {
            await leaveWithUnsavedValues();
            const controller = new AbortController();
            await generationStarted(controller.signal);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            expect(toasts).toHaveLength(0);
            controller.abort();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            expect(toasts).toHaveLength(1);
        });

        test('overlapping starts from group chat, tool calls, or slash-command generations clear on one end event', async () => {
            await leaveWithUnsavedValues();
            await generationStarted(new AbortController().signal);
            await generationStarted(new AbortController().signal);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            expect(toasts).toHaveLength(0);
            await emit(EVENTS.GENERATION_ENDED);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS + 100);
            expect(toasts).toHaveLength(1);
        });

        test('an already-aborted signal is not counted as an active generation', async () => {
            await leaveWithUnsavedValues();
            const controller = new AbortController();
            controller.abort();
            await generationStarted(controller.signal);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS + 100);
            expect(toasts).toHaveLength(1);
        });

        test('GROUP_WRAPPER_FINISHED clears an active generation when a group turn ends', async () => {
            await leaveWithUnsavedValues();
            await generationStarted(new AbortController().signal);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
            expect(toasts).toHaveLength(0);
            await emit(EVENTS.GROUP_WRAPPER_FINISHED);
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS + 100);
            expect(toasts).toHaveLength(1);
        });
    });

    test('a fading older notification onHidden does not clear a newer notification reference', async () => {
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        const firstToast = lastToast();
        // A newer scripted switch replaces the kept set; simulate delayed fadeOut of the first toast.
        fullRead = profile => ({ ...profile, model: 'gpt-6' });
        keptValues.noteUserSwitch();
        settings.connectionManager.selectedProfile = 'p1';
        await keptValues.keepValuesOnScriptedLeave('p1', 'p2');
        settings.connectionManager.selectedProfile = 'p2';
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        const secondToast = lastToast();
        expect(secondToast).not.toBe(firstToast);
        firstToast.options.onHidden();
        keptValues.dropKeptValues();
        expect(secondToast.cleared).toBe(true);
    });

    test('a preset change holds it back too, because the backend reconnects and nothing tells when it is done', async () => {
        await leaveWithUnsavedValues();
        await emit(EVENTS.PRESET_CHANGED);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS + 1000);
        expect(toasts).toHaveLength(0);
        await jest.advanceTimersByTimeAsync(notices.PRESET_HOLD_MS + notices.RESTORE_QUIET_MS);
        expect(toasts).toHaveLength(1);
    });

    test('shows once for a set: Dismiss does not bring it back, and the values stay kept for a scripted return', async () => {
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        const toast = lastToast();
        toast.options.onHidden();
        await emit(EVENTS.LOADED, 'Two');
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 3);
        expect(toasts).toHaveLength(1);
        expect(keptValues.getKeptValues()).not.toBeNull();
    });

    test('shows for a profile that is selected, when a script switched to it while its values were unsaved (a scripted Reload)', async () => {
        notices.watchKeptValues();
        fullRead = editedModel;
        await keptValues.keepValuesOnScriptedLeave('p1', 'p1');
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        expect(toasts).toHaveLength(1);
        expect(lastToast().title.textContent).toBe('Your changes to “One” were replaced');
    });

    test.each([
        ['an apply runs', () => { applying = true; }],
    ])('waits while %s', async (_name, start) => {
        await leaveWithUnsavedValues();
        start();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 3);
        expect(toasts).toHaveLength(0);
        applying = false;
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        expect(toasts).toHaveLength(1);
    });

    test('a profile apply, a generation end or a stop and a connection change each restart the quiet time', async () => {
        await leaveWithUnsavedValues();
        for (const name of [EVENTS.LOADED, EVENTS.GENERATION_ENDED, EVENTS.GENERATION_STOPPED, EVENTS.ONLINE_STATUS_CHANGED]) {
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS - 500);
            await emit(name);
        }
        expect(toasts).toHaveLength(0);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        expect(toasts).toHaveLength(1);
    });

    test('does not show when the kept values are gone by the time the quiet time ends', async () => {
        await leaveWithUnsavedValues();
        keptValues.dropKeptValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
        expect(toasts).toHaveLength(0);
    });

    test('goes when the values are dropped or used, and the quiet time ends with them', async () => {
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        const toast = lastToast();
        keptValues.dropKeptValues();
        expect(toast.cleared).toBe(true);
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS * 2);
        expect(toasts).toHaveLength(1);
    });

    test('goes when the profile comes back by a scripted switch', async () => {
        await leaveWithUnsavedValues();
        await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
        const toast = lastToast();
        settings.connectionManager.selectedProfile = 'p1';
        await keptValues.restoreKeptValuesOnReturn(profileOne(), 4);
        expect(toast.cleared).toBe(true);
    });

    describe('Restore', () => {
        const press = async () => {
            lastToast().message.querySelector('button').click();
            await jest.advanceTimersByTimeAsync(500);
        };

        test('selects the profile as a user pick, then applies the kept values again, as an apply of its own', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            ask.mockResolvedValue('discard');
            await press();
            expect(select.value).toBe('p1');
            expect(settings.connectionManager.selectedProfile).toBe('p1');
            expect(applied).toHaveLength(1);
            expect(applied[0].options).toEqual({ newApply: true });
            expect(applied[0].values[0].model).toBe('gpt-5');
            expect(keptValues.getKeptValues()).toBeNull();
            expect(lastToast().cleared).toBe(true);
        });

        test('asks the switch question of the profile then selected first, and does nothing when the user cancels it', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            await press();
            expect(ask).toHaveBeenCalledTimes(1);
            expect(settings.connectionManager.selectedProfile).toBe('p2');
            expect(applied).toHaveLength(0);
            expect(keptValues.getKeptValues()).not.toBeNull();
            expect(lastToast().cleared).toBe(false);
            expect(lastToast().message.querySelector('button').disabled).toBe(false);
        });

        test('keeps the set until its values are applied: the pick of a user does not end it, and an aborted switch leaves it kept', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            ask.mockResolvedValue('discard');
            pickOutcome = 'overtaken';
            lastToast().message.querySelector('button').click();
            await jest.advanceTimersByTimeAsync(1000);
            expect(applied).toHaveLength(0);
            expect(keptValues.getKeptValues()).not.toBeNull();
            expect(lastToast().cleared).toBe(false);
            expect(lastToast().message.querySelector('button').disabled).toBe(false);
        });

        test('does not hang on a switch that fails without an event: it gives up after a time-out and leaves the set kept', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            ask.mockResolvedValue('discard');
            pickOutcome = 'silent';
            lastToast().message.querySelector('button').click();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_SWITCH_TIMEOUT_MS + 1000);
            expect(applied).toHaveLength(0);
            expect(keptValues.getKeptValues()).not.toBeNull();
            expect(lastToast().message.querySelector('button').disabled).toBe(false);
        });

        test('with the profile selected already (a scripted Reload) it applies the values again and keeps the selection', async () => {
            notices.watchKeptValues();
            fullRead = editedModel;
            await keptValues.keepValuesOnScriptedLeave('p1', 'p1');
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            lastToast().message.querySelector('button').click();
            await jest.advanceTimersByTimeAsync(0);
            expect(ask).not.toHaveBeenCalled();
            expect(applied).toHaveLength(1);
            expect(settings.connectionManager.selectedProfile).toBe('p1');
            expect(keptValues.getKeptValues()).toBeNull();
        });

        test('does not apply the values over a profile another switch selected meanwhile', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            ask.mockResolvedValue('discard');
            const loaded = select.dispatchEvent.bind(select);
            select.dispatchEvent = event => {
                const result = loaded(event);
                if (event.type === 'change') {
                    settings.connectionManager.selectedProfile = 'p2';
                }
                return result;
            };
            await press();
            expect(applied).toHaveLength(0);
        });

        test('does not apply stale values if the kept set is cleared while the switch is in flight', async () => {
            await leaveWithUnsavedValues();
            await jest.advanceTimersByTimeAsync(notices.RESTORE_QUIET_MS);
            ask.mockResolvedValue('discard');
            const dispatch = select.dispatchEvent.bind(select);
            select.dispatchEvent = event => {
                const result = dispatch(event);
                if (event.type === 'change') {
                    keptValues.dropKeptValues();
                }
                return result;
            };
            await press();
            expect(applied).toHaveLength(0);
        });
    });
});
