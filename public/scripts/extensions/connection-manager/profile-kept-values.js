// Keeps the unsaved values of a connection profile across something that is about to overwrite them: a Reload, or a
// script's profile switch away from it and back. A kept set is the live values of the settings the profile applies, read
// just before the overwrite, and one way to apply them again: the profile apply, run on those values with the profile
// still selected. Nothing here is saved to disk.

import { event_types, eventSource } from '../../events.js';
import { extension_settings } from '../../extensions.js';
import { LIVE_API_COMMANDS, getBackendTypeOfMainApi, getProfileBackendType, getProfileCommandList } from './profile-change-model.js';
import { carryProfileEditsAgain, getCarriedProfileEdits } from './profile-dirty-state.js';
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
 * @property {{ ids: string[], values: object } | null} carried The edits the profile carried from its own Backend Type when the
 * set was read. Applying the set puts them back live, so they are carried again from then on.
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
 * @param {(next: KeptValues | null) => void} listener
 * @returns {() => void}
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
        const onUpdated = (/** @type {{ id?: string, name?: string } | undefined} */ before, /** @type {{ id?: string, name?: string } | undefined} */ after) => {
            if ((after?.id ?? before?.id) !== next.profileId) {
                return;
            }
            if (describeAppliedContent(before) !== describeAppliedContent(after)) {
                dropKeptValues();
            } else if (after?.name) {
                next.name = after.name;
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

// The profile a script switched to while it stays selected, and the user-owned profile the script left. Tracking the user's
// profile separately from `kept` lets a clean scripted round trip restore user ownership when the script returns.
/** @type {string | null} */
let scriptedProfileId = null;
/** @type {string | null} */
let userProfileId = null;
/** @type {KeptValues | null} */
let restoringValues = null;

function hasSavedProfile(id) {
    return Boolean(id) && Boolean(extension_settings?.connectionManager?.profiles?.some(profile => profile.id === id));
}

function pruneDeletedOwnership() {
    if (scriptedProfileId && !hasSavedProfile(scriptedProfileId)) {
        scriptedProfileId = null;
    }
    if (userProfileId && !hasSavedProfile(userProfileId)) {
        userProfileId = null;
    }
}

/**
 * A user switch (a pick in the Profile row, creating a profile, a Reload, or the pick of a Restore): the profile it selects
 * is the user's, and the set a script kept ends, unless the pick belongs to the restore of that very set.
 */
export function noteUserSwitch() {
    scriptedProfileId = null;
    userProfileId = null;
    if (kept !== restoringValues) {
        dropKeptValues();
    }
}

/**
 * Notes a profile created and selected by `/profile-create`. While a scripted detour is active, the created profile is
 * script-owned so leaving it keeps the user's original profile; otherwise it becomes the user's selected profile.
 * @param {string} profileId
 */
export function noteScriptedProfileCreated(profileId) {
    pruneDeletedOwnership();
    if (scriptedProfileId !== null || userProfileId !== null) {
        scriptedProfileId = profileId || null;
        return;
    }
    noteUserSwitch();
}

/**
 * Marks a set as the one a restore is applying, so the user pick that selects its profile does not end it. The restore
 * drops the set itself once its values are applied.
 * @param {KeptValues} values The set
 */
export function beginRestoring(values) {
    restoringValues = values;
}

/** @param {KeptValues} values */
export function endRestoring(values) {
    if (restoringValues === values) {
        restoringValues = null;
    }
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
 * @param {{ carriedSequence?: number }} [options] `carriedSequence`: the apply sequence the carried edits were captured in, for a
 * switch that has counted its own apply already
 * @returns {Promise<KeptValues | null>} The values, or null when the profile is clean, nothing can be compared, an apply
 * runs (the live settings are half written then), another switch took over during the read, or the read failed
 */
export async function readKeptValuesOfSelected({ carriedSequence = undefined } = {}) {
    const source = getProfileDirtySource();
    const profile = getSelectedProfile();
    if (!source || !profile || source.isApplying()) {
        return null;
    }
    const sequence = source.getApplySequence();
    try {
        /** @type {object[]} */
        let steps;
        /** @type {KeptValues['carried']} */
        let carried = null;
        if (getBackendTypeOfMainApi(source.getMainApi()) === getProfileBackendType(profile, source.resolveMainApi)) {
            const found = await readSelectedProfileChangesNow();
            if (!found?.ids.length) {
                return null;
            }
            steps = [found.next];
        } else {
            carried = getCarriedProfileEdits(profile.id, carriedSequence);
            const own = await readSelectedProfileEditsOutsideLiveApiNow();
            if (!own || (!carried && own.ids.length === 0)) {
                return null;
            }
            const live = await source.readNext(profile, { settleKey: true });
            steps = [mergeOwnModeValues(profile, carried?.values, own.next, source.tables), live];
        }
        if (getSelectedProfileId() !== profile.id || source.getApplySequence() !== sequence) {
            return null;
        }
        return { profileId: profile.id, name: profile.name, steps, carried };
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
    const done = source ? await source.applyValues(values.steps, { newApply }) : false;
    // The edits are live again, on the profile's own Backend Type, but the live Backend Type is the other one: the profile has
    // them to lose again, which only the capture can tell.
    if (done && values.carried && getSelectedProfileId() === values.profileId) {
        carryProfileEditsAgain(values.profileId, values.carried);
    }
    return done;
}

/**
 * Captures unsaved values of a user-selected profile before a scripted switch overwrites them.
 * Call while the leaving profile is still selected.
 * @param {string | null} previousId
 * @param {string} targetId Empty for `<None>`
 * @param {number} [carriedSequence] Apply sequence before the switch incremented it
 * @returns {Promise<void>}
 */
export async function keepValuesOnScriptedLeave(previousId, targetId, carriedSequence = undefined) {
    pruneDeletedOwnership();
    const leavingScriptedProfile = Boolean(previousId) && scriptedProfileId === previousId;
    const updateOwnership = () => {
        if (previousId !== targetId) {
            if (!leavingScriptedProfile && previousId) {
                userProfileId = previousId;
            }
            if (targetId && targetId === userProfileId) {
                scriptedProfileId = null;
                userProfileId = null;
            } else {
                scriptedProfileId = targetId || null;
            }
        }
    };
    if (!previousId || leavingScriptedProfile) {
        updateOwnership();
        return;
    }
    const source = getProfileDirtySource();
    const sequence = source?.getApplySequence();
    const selectedAtStart = getSelectedProfileId();
    const values = await readKeptValuesOfSelected({ carriedSequence });
    if (source && (source.getApplySequence() !== sequence || getSelectedProfileId() !== selectedAtStart)) {
        return;
    }
    updateOwnership();
    if (values && values.profileId === previousId) {
        setKept(values);
    }
}

/**
 * Re-applies kept values inside a scripted return before `CONNECTION_PROFILE_LOADED` so `/profile await=true` resumes after restore.
 * Skips scripted reloads (`previousId === profile.id`) and user-triggered restores so the notification owns them.
 * Returns false only when another apply superseded this switch.
 * @param {{ id: string }} profile
 * @param {number} applySequence
 * @param {string | null} previousId
 * @returns {Promise<boolean>}
 */
export async function restoreKeptValuesOnReturn(profile, applySequence, previousId) {
    const source = getProfileDirtySource();
    if (!kept || kept === restoringValues || kept.profileId !== profile.id || !source || previousId === profile.id) {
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
