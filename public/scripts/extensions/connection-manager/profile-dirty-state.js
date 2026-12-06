// Decides when to recompute whether pressing Update would change a setting the selected connection profile applies.
// It computes only while a subscriber exists. The source gives the profile as Update would write it, on a clone, so a
// read saves nothing. The same source answers the switch guard, which asks before a pick discards those changes.

import { event_types, eventSource } from '../../events.js';
import { t } from '../../i18n.js';
import { askLeaveEditor } from '../../sillybunny-editor/leave-dialog.js';
import { getBackendTypeOfMainApi, getProfileBackendType, getProfileDirtyCommands } from './profile-change-model.js';
import {
    getProfileDirtySource,
    getProfileDirtyState,
    getSelectedProfile,
    getSelectedProfileId,
    describeAppliedContent,
    isSelectedProfileDirtyNow,
    readSelectedProfileChangesNow,
    listSelectedProfileEditsOutsideLiveApiNow,
    recordProfileDirtyState,
    setProfileDirtySource,
} from './profile-dirty-read.js';

/** @typedef {import('./profile-dirty-read.js').ProfileDirtySource} ProfileDirtySource */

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

/** @type {Set<(state: ProfileDirtyState) => void>} */
const subscribers = new Set();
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
    setProfileDirtySource(next);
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
        listener({ dirty: getProfileDirtyState().dirty, animate });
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
    const changed = getProfileDirtyState().dirty !== dirty;
    recordProfileDirtyState(dirty, profileId);
    if (changed) {
        for (const listener of [...subscribers]) {
            notify(listener, animate);
        }
    }
}

/** Turns the state clean when it was computed for a profile other than the selected one. */
function dropStateOfOtherProfile() {
    const selectedId = getSelectedProfileId();
    if (getProfileDirtyState().profileId !== selectedId) {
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
 * Whether the read has to wait: a profile apply is running (never read then, the live settings are half written), or a
 * connect button is disabled (a connection is settling), for at most `BUSY_DEFER_MS` after it was first seen.
 * @returns {boolean} True to skip this read and try again later
 */
function shouldDefer() {
    if (getProfileDirtySource()?.isApplying()) {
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
    const source = getProfileDirtySource();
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
 * The edits a profile had on its own Backend Type when the user changed the Backend Type by hand. They are live no more,
 * because each backend keeps its own settings, but the profile still has them to lose. They count for one profile and one
 * apply sequence, so a switch, a Reload or a script's `/profile` ends them. `values` is the profile as it was read then, with
 * the live values of the settings that the other Backend Type no longer shows, so that applying it brings them back.
 * @type {{ profileId: string, sequence: number, ids: string[], values: object } | null}
 */
let carriedEdits = null;
/** @type {(() => void) | null} */
let unbindCarriedEvents = null;
let captureToken = 0;

/**
 * Keeps or drops the carried edits. The events that end them are listened to only while some are kept: the profile is
 * updated (Update, the Edit dialog or Undo), applied or deleted. A change that only touches the listing (the favorite
 * toggle) does not end them.
 * @param {{ profileId: string, sequence: number, ids: string[], values: object } | null} next The edits to keep, or null to drop them
 */
function setCarriedEdits(next) {
    captureToken += 1;
    carriedEdits = next;
    if (next === null) {
        unbindCarriedEvents?.();
        unbindCarriedEvents = null;
        return;
    }
    if (unbindCarriedEvents) {
        return;
    }
    const onUpdated = (/** @type {{ id?: string } | undefined} */ before, /** @type {{ id?: string } | undefined} */ after) => {
        if (carriedEdits && (after?.id ?? before?.id) === carriedEdits.profileId && describeAppliedContent(before) !== describeAppliedContent(after)) {
            setCarriedEdits(null);
        }
    };
    const onEnded = () => setCarriedEdits(null);
    // A profile applied inside the apply sequence the edits belong to (carried again after a restore) is the same profile.
    const onLoaded = () => {
        if (carriedEdits && carriedEdits.sequence !== getProfileDirtySource()?.getApplySequence()) {
            setCarriedEdits(null);
        }
    };
    const bindings = /** @type {[string | undefined, (...args: any[]) => void][]} */ ([
        [event_types.CONNECTION_PROFILE_UPDATED, onUpdated],
        [event_types.CONNECTION_PROFILE_LOADED, onLoaded],
        [event_types.CONNECTION_PROFILE_DELETED, onEnded],
    ]).filter(([name]) => name);
    for (const [name, handler] of bindings) {
        eventSource.on(/** @type {string} */ (name), handler);
    }
    unbindCarriedEvents = () => {
        for (const [name, handler] of bindings) {
            eventSource.removeListener(/** @type {string} */ (name), handler);
        }
    };
}

/**
 * @param {string} profileId The selected profile
 * @param {number | undefined} [sequence] The apply sequence the edits have to belong to, when it is not the current one
 * @returns {boolean} Whether the profile carries edits from its own Backend Type that still hold
 */
function hasCarriedEdits(profileId, sequence = undefined) {
    const source = getProfileDirtySource();
    if (carriedEdits && (carriedEdits.profileId !== profileId || !source || carriedEdits.sequence !== (sequence ?? source.getApplySequence()))) {
        setCarriedEdits(null);
    }
    return carriedEdits !== null;
}

/**
 * @param {string} profileId The selected profile
 * @param {number} [sequence] The apply sequence the edits were captured in, when it is not the current one: a switch that
 * counted its own apply before it reads them passes the sequence from before it
 * @returns {{ ids: string[], values: object } | null} The edits the profile carried from its own Backend Type and the profile
 * as it was read when they were captured, or null when it carries none
 */
export function getCarriedProfileEdits(profileId, sequence = undefined) {
    return hasCarriedEdits(profileId, sequence) && carriedEdits ? { ids: carriedEdits.ids, values: carriedEdits.values } : null;
}

/**
 * Carries edits again for the selected profile, in the current apply sequence: the values of a profile were applied again
 * (an Undo of a Reload, a Restore) and the live Backend Type is not the profile's, so its edits are live no more.
 * @param {string} profileId The profile the edits belong to
 * @param {{ ids: string[], values: object }} edits What `getCarriedProfileEdits()` gave
 */
export function carryProfileEditsAgain(profileId, edits) {
    const source = getProfileDirtySource();
    if (source && getSelectedProfileId() === profileId) {
        setCarriedEdits({ profileId, sequence: source.getApplySequence(), ids: edits.ids, values: edits.values });
    }
}

/**
 * Keeps the unsaved edits of the selected profile before the user changes the Backend Type by hand, so a later pick of
 * another profile can still tell them from nothing: with another Backend Type live, a read of the profile no longer shows
 * them. The panel awaits this before it applies the change.
 * With the live Backend Type the profile's own, it reads the live settings now and keeps the dirty ids, or drops an
 * earlier capture when the profile is clean. With another Backend Type live already, the earlier capture stays, because
 * the live settings no longer hold the edits. A change back to the profile's own Backend Type drops it, because the edits
 * are live again.
 * @param {string} targetBackend The Backend Type the user changes to: `chat`, `text` or `other`
 * @returns {Promise<void>}
 */
export async function captureProfileEdits(targetBackend) {
    const source = getProfileDirtySource();
    const profile = getSelectedProfile();
    if (!source || !profile) {
        return;
    }
    const ownBackend = getProfileBackendType(profile, source.resolveMainApi);
    if (targetBackend === ownBackend) {
        setCarriedEdits(null);
        return;
    }
    if (getBackendTypeOfMainApi(source.getMainApi()) !== ownBackend) {
        return;
    }
    const sequence = source.getApplySequence();
    const token = ++captureToken;
    const found = await readSelectedProfileChangesNow();
    if (token !== captureToken || found === null || getSelectedProfileId() !== profile.id || source.getApplySequence() !== sequence) {
        return;
    }
    setCarriedEdits(found.ids.length > 0 ? { profileId: profile.id, sequence, ids: found.ids, values: found.next } : null);
}

const BACKEND_TYPE_NAMES = {
    chat: () => t`Chat Completions`,
    text: () => t`Text Completions`,
    other: () => t`Other`,
};

/**
 * Asks whether a switch from the selected profile to another saved one may go on. It asks only when the selected profile
 * has unsaved changes, by the rule of the mark, read now: the mark's state is up to the debounce old, and a pick can come
 * right after an edit. A read that finds the selection or the apply sequence changed lets the switch go on, because
 * another switch took over. A read that fails falls back to the last state of the mark for this profile.
 * The dialog can stay open while a script switches profiles (`/profile`), so after it closes the answer holds only if
 * the same profile is still selected and no apply started or runs. Otherwise the answer is false and nothing is saved,
 * because Update would write the live settings into the wrong profile.
 * Save runs Update on the selected profile first. If that fails the answer is false, so the user stays with the changes.
 * While the live Backend Type is not the profile's, the dialog has no Save (see `confirmSwitchAwayFromOwnBackend`).
 * @param {string} nextId The id the user picked; empty for `<None>`, which keeps the live settings and so never asks
 * @returns {Promise<boolean>} Whether to go on with the switch
 */
export async function confirmProfileSwitch(nextId) {
    const source = getProfileDirtySource();
    const profile = getSelectedProfile();
    if (!source || !nextId || !profile || nextId === profile.id || source.isApplying()) {
        return true;
    }
    const sequence = source.getApplySequence();
    const isSettled = () => getSelectedProfileId() === profile.id && source.getApplySequence() === sequence && !source.isApplying();
    const ownBackend = getProfileBackendType(profile, source.resolveMainApi);
    // After a Backend Type change the profile differs from the live settings through its mode. Save, the default answer, would
    // run Update in the live mode, which converts the profile and deletes its settings of the other mode. Other (Kobold Classic,
    // AI Horde, NovelAI) is Text Completion mode too, so Save from there would rewrite a Text Completions profile as one of those.
    // The user can lose edits all the same, so the dialog has no Save then: it asks Cancel or Discard.
    if (getBackendTypeOfMainApi(source.getMainApi()) !== ownBackend) {
        return confirmSwitchAwayFromOwnBackend(profile, ownBackend, isSettled);
    }
    setCarriedEdits(null);
    if (!(await isSelectedProfileDirtyNow())) {
        return true;
    }
    const answer = await askLeaveEditor();
    if (answer === 'cancel' || !isSettled()) {
        return false;
    }
    if (answer === 'discard') {
        return true;
    }
    if (getBackendTypeOfMainApi(source.getMainApi()) !== ownBackend) {
        return false;
    }
    try {
        await source.saveSelected();
        return true;
    } catch (error) {
        console.error('[SillyBunny] Could not update the connection profile before switching', error);
        return false;
    }
}

/**
 * The guard for a profile whose Backend Type is not the live one. The profile has edits to lose when it carries some from
 * its own Backend Type, or when settings that do not depend on the live API differ now. The form of the dialog has Cancel
 * and Discard only, because Save would run Update on the other Backend Type, and its second line says how to save.
 * @param {{ id: string }} profile The selected profile
 * @param {'chat' | 'text' | 'other'} ownBackend The Backend Type of the profile
 * @param {() => boolean} isSettled Whether the selection and the apply sequence are still those of the pick
 * @returns {Promise<boolean>} Whether to go on with the switch
 */
async function confirmSwitchAwayFromOwnBackend(profile, ownBackend, isSettled) {
    if (!hasCarriedEdits(profile.id)) {
        const edits = await listSelectedProfileEditsOutsideLiveApiNow();
        // A read that failed or went stale says nothing about the edits, so the dialog asks, unless another switch took the
        // selection over meanwhile. A clean read is the only answer that lets the switch go on.
        if (edits === null ? getSelectedProfileId() !== profile.id : edits.length === 0) {
            return true;
        }
    }
    const answer = await askLeaveEditor({
        save: false,
        detail: t`Switch Backend Type back to ${BACKEND_TYPE_NAMES[ownBackend]()} to save them`,
    });
    return answer === 'discard' && isSettled();
}
