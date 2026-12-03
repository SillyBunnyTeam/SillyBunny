// Holds the source that the Connection Manager lends and answers whether pressing Update would change a setting the selected
// profile applies. The mark, the switch guard and the helpers that fall back to the selected profile all read it here.
// It imports no dialog or event code, so other extensions can import it without loading a popup.

import { extension_settings } from '../../extensions.js';
import { getProfileDirtyCommands } from './profile-change-model.js';

/** @typedef {import('./profile-change-model.js').ProfileDirtyTables} ProfileDirtyTables */

/**
 * @typedef {object} ProfileDirtySource What the Connection Manager lends.
 * @property {(profile: object) => Promise<object>} readNext Gives the profile as Update would write it, on a clone.
 * @property {() => boolean} isApplying Whether a profile apply is running.
 * @property {() => number} getApplySequence Counts the applies started, so a result read across one can be dropped.
 * @property {() => string} getMainApi The live `main_api`.
 * @property {(api: string) => string | undefined} resolveMainApi The `main_api` that a profile's `api` name selects.
 * @property {() => Promise<void>} saveSelected Runs the Update action on the selected profile, as the Update button does.
 * @property {ProfileDirtyTables} tables Command tables and the service tier resolver.
 */

/** @type {ProfileDirtySource | null} */
let source = null;
// The state belongs to one profile: a state kept for another profile would stay on screen while a new one is applied.
/** @type {{ dirty: boolean, profileId: string | null }} */
let state = { dirty: false, profileId: null };

/**
 * @param {ProfileDirtySource | null} next The source
 */
export function setProfileDirtySource(next) {
    source = next;
}

/** @returns {ProfileDirtySource | null} The source, or null while the Connection Manager has not lent one */
export function getProfileDirtySource() {
    return source;
}

/** @returns {{ dirty: boolean, profileId: string | null }} The last state recorded, and the profile it was for */
export function getProfileDirtyState() {
    return state;
}

/**
 * @param {boolean} dirty Whether Update would change the profile
 * @param {string | null} profileId The profile the state is for
 */
export function recordProfileDirtyState(dirty, profileId) {
    state = { dirty, profileId };
}

/**
 * @returns {{ id: string, mode?: string } | null} The saved profile that is selected
 */
export function getSelectedProfile() {
    const manager = extension_settings.connectionManager;
    const id = manager?.selectedProfile;
    return id ? manager.profiles?.find(/** @param {{ id: string }} profile */ profile => profile.id === id) ?? null : null;
}

/** @returns {string | null} The id of the selected profile, if it has a saved record */
export function getSelectedProfileId() {
    return getSelectedProfile()?.id ?? null;
}

/**
 * The last state of the mark for the selected profile, without a read. It is as old as the last state recorded, which is
 * kept while no subscriber listens, so it serves labels and keys that cannot wait for a read.
 * @returns {boolean} Whether the mark last showed for the selected profile
 */
export function isSelectedProfileDirtyLast() {
    const id = getSelectedProfileId();
    return source !== null && id !== null && state.dirty && state.profileId === id;
}

/**
 * Whether pressing Update now would change a setting the selected profile applies, read at this moment: the state of the
 * mark is up to the debounce old. It is false when there is nothing to compare: no source, no selected profile, or an
 * apply that runs (the live settings are half written then, so the saved profile counts), and when another switch took over
 * during the read (the selection or the apply sequence changed). A read that fails gives the last state of the mark for the
 * same profile.
 * @returns {Promise<boolean>}
 */
export async function isSelectedProfileDirtyNow() {
    const profile = getSelectedProfile();
    if (!source || !profile || source.isApplying()) {
        return false;
    }
    const sequence = source.getApplySequence();
    try {
        const next = await source.readNext(profile);
        if (getSelectedProfileId() !== profile.id || source.getApplySequence() !== sequence) {
            return false;
        }
        return getProfileDirtyCommands(profile, next, source.tables).length > 0;
    } catch (error) {
        console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        return state.dirty && state.profileId === profile.id;
    }
}
