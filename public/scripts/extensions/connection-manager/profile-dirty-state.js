// Decides when to recompute whether pressing Update would change a setting the selected connection profile applies.
// It computes only while a subscriber exists. The source gives the profile as Update would write it, on a clone, so a
// read saves nothing. The same source answers the switch guard, which asks before a pick discards those changes.

import { event_types, eventSource } from '../../events.js';
import { extension_settings } from '../../extensions.js';
import { askLeaveEditor } from '../../sillybunny-editor/leave-dialog.js';
import { getProfileDirtyCommands } from './profile-change-model.js';

/** @typedef {import('./profile-change-model.js').ProfileDirtyTables} ProfileDirtyTables */

/**
 * @typedef {object} ProfileDirtySource What the Connection Manager lends the controller.
 * @property {(profile: object) => Promise<object>} readNext Gives the profile as Update would write it, on a clone.
 * @property {() => boolean} isApplying Whether a profile apply is running.
 * @property {() => number} getApplySequence Counts the applies started, so a result read across one can be dropped.
 * @property {() => 'cc' | 'tc'} getLiveMode The mode a profile saved now would get: `cc` for Chat Completion, else `tc`.
 * @property {() => Promise<void>} saveSelected Runs the Update action on the selected profile, as the Update button does.
 * @property {ProfileDirtyTables} tables Command tables and the service tier resolver.
 */

/**
 * @typedef {object} ProfileDirtyState What a listener is told.
 * @property {boolean} dirty Whether Update would change the selected profile.
 * @property {boolean} animate False for the state a subscriber starts with and for the first result of its subscription,
 * so a state that was already true is shown without a transition.
 */

const DEBOUNCE_MS = 500;
// A connect button can stay disabled for good while a confirmation popup waits for an answer, so the wait is bounded.
const BUSY_DEFER_MS = 3000;
const BUSY_SELECTOR = '.api_button.disabled';

/** @type {ProfileDirtySource | null} */
let source = null;
/** @type {Set<(state: ProfileDirtyState) => void>} */
const subscribers = new Set();
// The state belongs to one profile: a state kept for another profile would stay on screen while a new one is applied.
/** @type {{ dirty: boolean, profileId: string | null }} */
let state = { dirty: false, profileId: null };
/** @type {ReturnType<typeof setTimeout> | null} */
let timer = null;
// Counts the restarts of the wait, so a read that started before the latest one is dropped: a newer read follows it.
let generation = 0;
/** @type {number | null} */
let busySince = null;
let readFailureLogged = false;
let firstResultPending = false;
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
 * Subscribes to the state. The listener is called at once with the current state and then on every change. The first
 * subscriber binds the listeners and starts a read at once, unless the skip rules defer it. The last one to leave
 * removes the listeners. The state is kept, so a subscriber that comes back starts from what it last saw.
 * @param {(state: ProfileDirtyState) => void} listener Listener
 * @returns {() => void} Unsubscribe
 */
export function subscribeProfileDirtyState(listener) {
    const first = subscribers.size === 0;
    dropStateOfOtherProfile();
    subscribers.add(listener);
    if (first) {
        bind();
        firstResultPending = true;
    }
    notify(listener, false);
    if (first) {
        void recompute();
    }
    return () => {
        if (subscribers.delete(listener) && subscribers.size === 0) {
            teardown();
        }
    };
}

/**
 * @param {(state: ProfileDirtyState) => void} listener Listener
 * @param {boolean} animate Whether the change may transition
 */
function notify(listener, animate) {
    try {
        listener({ dirty: state.dirty, animate });
    } catch (error) {
        console.warn('[SillyBunny] A profile dirty state listener failed', error);
    }
}

/**
 * @param {boolean} dirty Whether Update would change the profile
 * @param {string | null} profileId The profile the state is for
 * @param {boolean} animate Whether the change may transition
 */
function publish(dirty, profileId, animate) {
    const changed = state.dirty !== dirty;
    state = { dirty, profileId };
    if (changed) {
        for (const listener of [...subscribers]) {
            notify(listener, animate);
        }
    }
}

/** @returns {string | null} The id of the selected profile, if it has a saved record */
function getSelectedProfileId() {
    return getSelectedProfile()?.id ?? null;
}

/** Turns the state clean when it was computed for a profile other than the selected one. */
function dropStateOfOtherProfile() {
    const selectedId = getSelectedProfileId();
    if (state.profileId !== selectedId) {
        publish(false, selectedId, true);
    }
}

/** Restarts the trailing wait, and with it any read that is still in flight. */
function arm() {
    dropStateOfOtherProfile();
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
    dropStateOfOtherProfile();
    const profile = getSelectedProfile();
    if (!profile) {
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
        if (getSelectedProfileId() !== profile.id || source.getApplySequence() !== sequence) {
            arm();
            return;
        }
        const animate = !firstResultPending;
        firstResultPending = false;
        publish(getProfileDirtyCommands(profile, next, source.tables).length > 0, profile.id, animate);
    } catch (error) {
        if (!readFailureLogged) {
            readFailureLogged = true;
            console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        }
    }
}

/**
 * Asks whether a switch from the selected profile to another saved one may go on. It asks only when the selected profile
 * has unsaved changes, by the rule of the mark, read now: the mark's state is up to the debounce old, and a pick can come
 * right after an edit. A read that finds the selection or the apply sequence changed lets the switch go on, because
 * another switch took over. A read that fails falls back to the last state of the mark for this profile.
 * The dialog can stay open while a script switches profiles (`/profile`), so after it closes the answer holds only if
 * the same profile is still selected and no apply started or runs. Otherwise the answer is false and nothing is saved,
 * because Update would write the live settings into the wrong profile.
 * Save runs Update on the selected profile first. If that fails the answer is false, so the user stays with the changes.
 * @param {string} nextId The id the user picked; empty for `<None>`, which keeps the live settings and so never asks
 * @returns {Promise<boolean>} Whether to go on with the switch
 */
export async function confirmProfileSwitch(nextId) {
    const profile = getSelectedProfile();
    if (!source || !nextId || !profile || nextId === profile.id || source.isApplying()) {
        return true;
    }
    // After a backend change the profile differs through its mode. Save, the default answer, would then run Update in the
    // other mode, which converts the profile and deletes its settings of the first mode, so the switch goes on unasked.
    if (source.getLiveMode() !== (profile.mode ?? 'tc')) {
        return true;
    }
    const sequence = source.getApplySequence();
    const isSettled = () => getSelectedProfileId() === profile.id && source.getApplySequence() === sequence && !source.isApplying();
    let dirty;
    try {
        const next = await source.readNext(profile);
        if (getSelectedProfileId() !== profile.id || source.getApplySequence() !== sequence) {
            return true;
        }
        dirty = getProfileDirtyCommands(profile, next, source.tables).length > 0;
    } catch (error) {
        console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        dirty = state.dirty && state.profileId === profile.id;
    }
    if (!dirty) {
        return true;
    }
    const answer = await askLeaveEditor();
    if (answer === 'cancel' || !isSettled()) {
        return false;
    }
    if (answer === 'discard') {
        return true;
    }
    try {
        await source.saveSelected();
        return true;
    } catch (error) {
        console.error('[SillyBunny] Could not update the connection profile before switching', error);
        return false;
    }
}
