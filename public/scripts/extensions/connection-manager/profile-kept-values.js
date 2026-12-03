// Keeps the unsaved values of a connection profile across something that is about to overwrite them: a Reload, or a
// script's `/profile` that switches to another profile and back (Guided Generations does this around one generation).
// A kept set is the live values of the settings the profile applies, read just before the overwrite, and one way to apply
// them again: the profile apply, run on those values with the profile still selected. Nothing here is saved to disk.

import { event_types, eventSource } from '../../events.js';
import { LIVE_API_COMMANDS, getBackendTypeOfMainApi, getProfileBackendType, getProfileCommandList } from './profile-change-model.js';
import { getCarriedProfileEdits } from './profile-dirty-state.js';
import {
    describeAppliedContent,
    getProfileDirtySource,
    getSelectedProfile,
    getSelectedProfileId,
    readSelectedProfileChangesNow,
    readSelectedProfileEditsOutsideLiveApiNow,
} from './profile-dirty-read.js';

/**
 * @typedef {object} KeptValues
 * @property {string} profileId The profile whose unsaved values these are
 * @property {string} name The profile's name when the values were read
 * @property {object[]} steps Profile objects to apply in order. Two when the profile's Backend Type was not the live one:
 * its own values first, then the live ones, so that the live Backend Type ends where it was.
 */

/** @type {KeptValues | null} */
let kept = null;
/** @type {Set<(next: KeptValues | null) => void>} */
const listeners = new Set();
/** @type {(() => void) | null} */
let unbindEnds = null;

/** @returns {KeptValues | null} The kept set a script left behind, if any. There is one at a time. */
export function getKeptValues() {
    return kept;
}

/**
 * @param {(next: KeptValues | null) => void} listener Called with the new set, or null, each time the kept set changes
 * @returns {() => void} Unsubscribe
 */
export function subscribeKeptValues(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * Sets the kept set. While one is kept, an update of its profile that changes what it applies, or its deletion, drops it:
 * the values were unsaved changes to a record that is gone or has changed since.
 * @param {KeptValues | null} next The set to keep, or null to drop it
 */
function setKept(next) {
    if (kept === next) {
        return;
    }
    kept = next;
    unbindEnds?.();
    unbindEnds = null;
    if (next) {
        const onUpdated = (/** @type {{ id?: string } | undefined} */ before, /** @type {{ id?: string } | undefined} */ after) => {
            if ((after?.id ?? before?.id) === next.profileId && describeAppliedContent(before) !== describeAppliedContent(after)) {
                dropKeptValues();
            }
        };
        const onDeleted = (/** @type {{ id?: string } | undefined} */ deleted) => {
            if (deleted?.id === next.profileId) {
                dropKeptValues();
            }
        };
        eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, onUpdated);
        eventSource.on(event_types.CONNECTION_PROFILE_DELETED, onDeleted);
        unbindEnds = () => {
            eventSource.removeListener(event_types.CONNECTION_PROFILE_UPDATED, onUpdated);
            eventSource.removeListener(event_types.CONNECTION_PROFILE_DELETED, onDeleted);
        };
    }
    for (const listener of [...listeners]) {
        try {
            listener(next);
        } catch (error) {
            console.warn('[SillyBunny] A kept values listener failed', error);
        }
    }
}

/** Drops the kept set: a user pick, a Reload, an Update or the deletion of its profile ends what a script kept. */
export function dropKeptValues() {
    setKept(null);
}

/**
 * The profile's own-Backend-Type values for the apply that goes first while another Backend Type is live. The settings that
 * follow the live API come from the capture made before the Backend Type changed by hand (or from the saved profile when
 * nothing was captured, which is what a switch to it applies), because a read now would describe the live backend. The
 * settings that do not depend on the live API come from the read now, so edits made since the change count.
 * @param {object} profile The saved profile
 * @param {object | undefined} captured The profile as it was read before the Backend Type changed, if edits were carried
 * @param {object} ownRead The profile read now in its own mode
 * @param {import('./profile-change-model.js').ProfileDirtyTables} tables Command tables
 * @returns {object} The profile object to apply first
 */
function mergeOwnModeValues(profile, captured, ownRead, tables) {
    const merged = structuredClone(captured ?? profile);
    for (const id of getProfileCommandList(profile, tables)) {
        if (LIVE_API_COMMANDS.includes(id)) {
            continue;
        }
        if (Object.hasOwn(ownRead, id)) {
            merged[id] = structuredClone(ownRead[id]);
        } else {
            delete merged[id];
        }
    }
    return merged;
}

/**
 * Reads the selected profile's unsaved values, at this moment, before something overwrites them. A profile is unsaved when
 * the mark's rule says so; while another Backend Type is live, when it carries edits from its own Backend Type or has edits
 * in settings that do not depend on the live API (the rule of the Cancel/Discard form).
 * @returns {Promise<KeptValues | null>} The values, or null when the profile is clean, nothing can be compared, an apply
 * runs (the live settings are half written then), another switch took over during the read, or the read failed
 */
export async function readKeptValuesOfSelected() {
    const source = getProfileDirtySource();
    const profile = getSelectedProfile();
    if (!source || !profile || source.isApplying()) {
        return null;
    }
    const sequence = source.getApplySequence();
    try {
        /** @type {object[]} */
        let steps;
        if (getBackendTypeOfMainApi(source.getMainApi()) === getProfileBackendType(profile, source.resolveMainApi)) {
            const found = await readSelectedProfileChangesNow();
            if (!found?.ids.length) {
                return null;
            }
            steps = [found.next];
        } else {
            const carried = getCarriedProfileEdits(profile.id);
            const own = await readSelectedProfileEditsOutsideLiveApiNow();
            if (!own || (!carried && own.ids.length === 0)) {
                return null;
            }
            const live = await source.readNext(profile);
            steps = [mergeOwnModeValues(profile, carried?.values, own.next, source.tables), live];
        }
        if (getSelectedProfileId() !== profile.id || source.getApplySequence() !== sequence) {
            return null;
        }
        return { profileId: profile.id, name: profile.name, steps };
    } catch (error) {
        console.warn('[SillyBunny] Could not keep the unsaved values of the selected connection profile', error);
        return null;
    }
}

/**
 * Applies a kept set again, with the profile apply, so the live settings are what they were when the set was read.
 * @param {KeptValues} values The set to apply
 * @param {{ newApply?: boolean }} [options] `newApply`: run it as an apply of its own (a new apply sequence, then save the
 * settings). Without it the apply belongs to the switch that calls it.
 * @returns {Promise<boolean>} Whether it ran to the end
 */
export async function applyKeptValues(values, { newApply = true } = {}) {
    const source = getProfileDirtySource();
    return source ? source.applyValues(values.steps, { newApply }) : false;
}

/**
 * A scripted switch to another profile is about to start: keeps the unsaved values of the profile it leaves, before the
 * new profile's apply writes over them. A profile with no unsaved values leaves the set that is kept as it is, and a set of
 * another profile is replaced by this one. Call it before the switch starts an apply, while the profile is still selected.
 * @param {string | null} previousId The profile selected before the switch
 * @param {string} targetId The profile the switch selects
 * @returns {Promise<void>}
 */
export async function keepValuesOnScriptedLeave(previousId, targetId) {
    if (!previousId || previousId === targetId) {
        return;
    }
    const values = await readKeptValuesOfSelected();
    if (values && values.profileId === previousId) {
        setKept(values);
    }
}

/**
 * The profile of a scripted switch has been applied: when its unsaved values are kept, applies them again now, inside the
 * switch, so `CONNECTION_PROFILE_LOADED` and a script that waits for it come after the restore. The set is used up.
 * @param {{ id: string }} profile The profile the switch applied
 * @param {number} applySequence The apply sequence of the switch
 * @returns {Promise<boolean>} False when another apply took over during the restore, so the switch has to stop
 */
export async function restoreKeptValuesOnReturn(profile, applySequence) {
    const source = getProfileDirtySource();
    if (!kept || kept.profileId !== profile.id || !source) {
        return true;
    }
    const taken = kept;
    dropKeptValues();
    try {
        await applyKeptValues(taken, { newApply: false });
    } catch (error) {
        console.error('[SillyBunny] Could not apply the kept values of the connection profile', error);
    }
    return source.getApplySequence() === applySequence;
}
