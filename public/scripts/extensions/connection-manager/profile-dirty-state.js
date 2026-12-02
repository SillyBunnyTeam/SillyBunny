// Tracks whether pressing Update would change a setting the selected connection profile applies, for the unsaved-changes
// mark on the Connections panel. The comparison is pure (`getProfileDirtyCommands` in profile-change-model.js); this
// module decides when to run it. It runs only while the panel is subscribed, and it reads through the Update handler's
// own code on a clone, so the read adds no side effect of its own.

import { event_types, eventSource } from '../../events.js';
import { extension_settings } from '../../extensions.js';
import { getProfileDirtyCommands } from './profile-change-model.js';

/** @typedef {import('./profile-change-model.js').ProfileDirtyTables} ProfileDirtyTables */

/**
 * @typedef {object} ProfileDirtySource What the Connection Manager lends the controller.
 * @property {(profile: object) => Promise<object>} readNext Gives the profile as Update would write it, on a clone.
 * @property {() => boolean} isApplying Whether a profile apply is running.
 * @property {() => number} getApplySequence Counts the applies started, so a result read across one can be dropped.
 * @property {ProfileDirtyTables} tables Command tables and the service tier resolver.
 */

/** @typedef {{ dirty: boolean }} ProfileDirtyState */

const DEBOUNCE_MS = 500;
// The connect buttons can stay disabled for good behind the proxy confirmation popup, so the wait for them is bounded.
const BUSY_DEFER_MS = 3000;
const BUSY_SELECTOR = '.api_button.disabled';

/** @type {ProfileDirtySource | null} */
let source = null;
/** @type {Set<(state: ProfileDirtyState) => void>} */
const subscribers = new Set();
/** @type {ProfileDirtyState} */
let state = { dirty: false };
/** @type {ReturnType<typeof setTimeout> | null} */
let timer = null;
// Counts the restarts of the wait, so a read that started before the latest one is dropped: a newer read follows it.
let generation = 0;
/** @type {number | null} */
let busySince = null;
let readFailureLogged = false;
/** @type {(() => void) | null} */
let unbind = null;

/**
 * Gives the controller its source. Called once by the Connection Manager when it starts.
 * @param {ProfileDirtySource} next The source
 */
export function registerProfileDirtySource(next) {
    source = next;
    if (subscribers.size > 0) {
        arm();
    }
}

/**
 * Subscribes to the state. The listener is called at once with the current state and then on every change. The
 * controller binds its listeners with the first subscriber and removes them with the last.
 * @param {(state: ProfileDirtyState) => void} listener Listener
 * @returns {() => void} Unsubscribe
 */
export function subscribeProfileDirtyState(listener) {
    subscribers.add(listener);
    if (subscribers.size === 1) {
        bind();
        arm();
    }
    notify(listener);
    return () => {
        if (subscribers.delete(listener) && subscribers.size === 0) {
            teardown();
        }
    };
}

/**
 * @param {(state: ProfileDirtyState) => void} listener Listener
 */
function notify(listener) {
    try {
        listener(state);
    } catch (error) {
        console.warn('[SillyBunny] A profile dirty state listener failed', error);
    }
}

/**
 * @param {boolean} dirty Whether Update would change the profile
 */
function publish(dirty) {
    if (state.dirty === dirty) {
        return;
    }
    state = { dirty };
    for (const listener of [...subscribers]) {
        notify(listener);
    }
}

/** Restarts the trailing wait, and with it any read that is still in flight. */
function arm() {
    generation += 1;
    if (timer !== null) {
        clearTimeout(timer);
    }
    timer = setTimeout(() => {
        timer = null;
        void recompute();
    }, DEBOUNCE_MS);
}

function bind() {
    // SETTINGS_UPDATED catches writes by slash commands and extensions that fire no DOM event.
    const names = [
        event_types.ONLINE_STATUS_CHANGED,
        event_types.CHATCOMPLETION_SOURCE_CHANGED,
        event_types.CHATCOMPLETION_MODEL_CHANGED,
        event_types.MAIN_API_CHANGED,
        event_types.OAI_PRESET_CHANGED_AFTER,
        event_types.PRESET_CHANGED,
        event_types.SECRET_ROTATED,
        event_types.CHAT_CHANGED,
        event_types.SETTINGS_UPDATED,
        event_types.CONNECTION_PROFILE_LOADED,
        event_types.CONNECTION_PROFILE_UPDATED,
        event_types.CONNECTION_PROFILE_DELETED,
    ].filter(Boolean);
    const onEvent = () => arm();
    for (const name of names) {
        eventSource.on(name, onEvent);
    }
    // The capture phase sees the edit even when a control stops the event's propagation.
    const options = { capture: true };
    document.addEventListener('input', onEvent, options);
    document.addEventListener('change', onEvent, options);
    unbind = () => {
        for (const name of names) {
            eventSource.removeListener(name, onEvent);
        }
        document.removeEventListener('input', onEvent, options);
        document.removeEventListener('change', onEvent, options);
    };
}

function teardown() {
    unbind?.();
    unbind = null;
    if (timer !== null) {
        clearTimeout(timer);
        timer = null;
    }
    generation += 1;
    busySince = null;
    readFailureLogged = false;
    state = { dirty: false };
}

/**
 * @returns {{ id: string } | null} The saved profile that is selected
 */
function getSelectedProfile() {
    const manager = extension_settings.connectionManager;
    const id = manager?.selectedProfile;
    return id ? manager.profiles?.find(/** @param {{ id: string }} profile */ profile => profile.id === id) ?? null : null;
}

/**
 * Whether the read has to wait: a profile apply is running (never read then, the live settings are half written), or a
 * connect button is disabled (a connection is settling), for at most `BUSY_DEFER_MS` after it was first seen.
 * @returns {boolean} True to skip this read and try again later
 */
function shouldDefer() {
    if (source?.isApplying()) {
        return true;
    }
    if (document.querySelector(BUSY_SELECTOR) === null) {
        busySince = null;
        return false;
    }
    busySince ??= Date.now();
    return Date.now() - busySince < BUSY_DEFER_MS;
}

async function recompute() {
    if (!source || subscribers.size === 0) {
        return;
    }
    const token = generation;
    const profile = getSelectedProfile();
    if (!profile) {
        publish(false);
        return;
    }
    if (shouldDefer()) {
        arm();
        return;
    }
    const sequence = source.getApplySequence();
    try {
        const next = await source.readNext(profile);
        if (token !== generation) {
            return;
        }
        if (getSelectedProfile()?.id !== profile.id || source.getApplySequence() !== sequence) {
            arm();
            return;
        }
        publish(getProfileDirtyCommands(profile, next, source.tables).length > 0);
    } catch (error) {
        if (!readFailureLogged) {
            readFailureLogged = true;
            console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        }
    }
}
