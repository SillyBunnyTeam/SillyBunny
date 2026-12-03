// Holds the source that the Connection Manager lends, the last state recorded for the selected profile, and the read that
// tells whether pressing Update would change a setting the selected profile applies.
// It imports no dialog or event code, so a module that only needs the answer can import it without loading a popup.

import { extension_settings } from '../../extensions.js';
import { getProfileDirtyCommands, getProfileEditsOutsideLiveApi } from './profile-change-model.js';

/** @typedef {import('./profile-change-model.js').ProfileDirtyTables} ProfileDirtyTables */

/**
 * @typedef {object} ProfileDirtySource What the Connection Manager lends.
 * @property {(profile: object) => Promise<object>} readNext Gives the profile as Update would write it, on a clone.
 * @property {(profile: object, mode: string) => Promise<object>} readNextInMode Gives the profile read in the given mode
 * whatever backend is live, on a clone, with the mode left as it is.
 * @property {() => boolean} isApplying Whether a profile apply is running.
 * @property {() => number} getApplySequence Counts the applies started, so a result read across one can be dropped.
 * @property {() => string} getMainApi The live `main_api`.
 * @property {(api: string) => string | undefined} resolveMainApi The `main_api` that a profile's `api` name selects.
 * @property {() => Promise<void>} saveSelected Runs the Update action on the selected profile, as the Update button does.
 * @property {(profiles: object[], options: { newApply: boolean }) => Promise<boolean>} applyValues Applies profile objects one
 * after the other with the profile apply, keeping the selection as it is. With `newApply` it counts as an apply of its own
 * (a new apply sequence, and the settings are saved afterwards); without it, it runs inside the switch that called it.
 * The answer is false when another apply took over or one failed.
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
 * Reads the selected profile and lists where the read differs from it. A result is dropped when there is nothing to compare
 * (no source, no selected profile, or an apply that runs: the live settings are half written then, so the saved profile
 * counts) and when another switch took over during the read (the selection or the apply sequence changed).
 * @param {(current: ProfileDirtySource, profile: object) => Promise<object>} read Reads the profile from the live settings
 * @param {(profile: object, next: object, tables: ProfileDirtyTables) => string[]} list Lists the differing command ids
 * @returns {Promise<string[] | null>} The ids, or null when the result is dropped. A failed read throws.
 */
async function listChanges(read, list) {
    const found = await readChanges(read, list);
    return found === null ? null : found.ids;
}

/**
 * The read of `listChanges()`, with the profile as it was read next to the ids.
 * @param {(current: ProfileDirtySource, profile: object) => Promise<object>} read Reads the profile from the live settings
 * @param {(profile: object, next: object, tables: ProfileDirtyTables) => string[]} list Lists the differing command ids
 * @returns {Promise<{ ids: string[], next: object } | null>} Null when the result is dropped. A failed read throws.
 */
async function readChanges(read, list) {
    const current = source;
    const profile = getSelectedProfile();
    if (!current || !profile || current.isApplying()) {
        return null;
    }
    const sequence = current.getApplySequence();
    const next = await read(current, profile);
    if (getSelectedProfileId() !== profile.id || current.getApplySequence() !== sequence) {
        return null;
    }
    return { ids: list(profile, next, current.tables), next };
}

/**
 * Whether pressing Update now would change a setting the selected profile applies, read at this moment: the state of the
 * mark is up to the debounce old. It is false when there is nothing to compare, and when another switch took over during
 * the read. A read that fails gives the last state of the mark for the same profile.
 * @returns {Promise<boolean>}
 */
export async function isSelectedProfileDirtyNow() {
    const profileId = getSelectedProfileId();
    try {
        const changes = await listChanges((current, profile) => current.readNext(profile), getProfileDirtyCommands);
        return changes !== null && changes.length > 0;
    } catch (error) {
        console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        return state.dirty && state.profileId === profileId;
    }
}

/**
 * Reads the selected profile as Update would write it, with what pressing Update would change in it, at this moment. The
 * profile read is a clone that holds the live values of the settings the profile applies, so applying it puts them back.
 * @returns {Promise<{ ids: string[], next: object } | null>} Null when there is nothing to compare, another switch took
 * over during the read, or the read failed
 */
export async function readSelectedProfileChangesNow() {
    try {
        return await readChanges((current, profile) => current.readNext(profile), getProfileDirtyCommands);
    } catch (error) {
        console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        return null;
    }
}

/**
 * Lists the changes to the selected profile in settings that do not depend on the live API, read at this moment in the
 * profile's own mode. It serves a profile whose Backend Type is not the live one, where the full read would show the live
 * backend in place of the profile's own.
 * @returns {Promise<string[] | null>} The ids, or null when there is nothing to compare, another switch took over during the
 * read, or the read failed
 */
export async function listSelectedProfileEditsOutsideLiveApiNow() {
    return (await readSelectedProfileEditsOutsideLiveApiNow())?.ids ?? null;
}

/**
 * The read of `listSelectedProfileEditsOutsideLiveApiNow()`, with the profile as it was read in its own mode.
 * @returns {Promise<{ ids: string[], next: object } | null>} Null when there is nothing to compare, another switch took over
 * during the read, or the read failed
 */
export async function readSelectedProfileEditsOutsideLiveApiNow() {
    try {
        return await readChanges(
            (current, profile) => current.readNextInMode(profile, profile.mode === 'cc' ? 'cc' : 'tc'),
            getProfileEditsOutsideLiveApi,
        );
    } catch (error) {
        console.warn('[SillyBunny] Could not compare the selected connection profile with the live settings', error);
        return null;
    }
}

/** The keys of a profile record that belong to its listing and never to what it applies: a rename or a move changes none of the live settings. */
const LISTING_KEYS = new Set(['fav', 'folderId', 'name']);

/**
 * @param {object} record Profile record
 * @returns {string} The record as text, without the listing keys and in key order, so two records that apply the same
 * settings give the same text
 */
export function describeAppliedContent(record) {
    const entries = Object.entries(record ?? {}).filter(([key]) => !LISTING_KEYS.has(key));
    return JSON.stringify(entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}
