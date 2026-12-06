// Undo for the Connection Manager's Update action: the toast that confirms an Update carries an Undo button that puts
// the saved profile record back as it was. The restore and the comparison are pure; the toast wiring follows below.

import { event_types, eventSource, saveSettings } from '../../../script.js';
import { extension_settings } from '../../extensions.js';
import { t } from '../../i18n.js';
import { fixToastrForDialogs } from '../../popup.js';

/** @typedef {Record<string, any>} ProfileRecord */

const UPDATED_TEXT = 'Connection profile updated';

/** @type {{ dismiss: () => void } | null} */
let activeOffer = null;

/**
 * Puts a saved record back into a profile object. The object and its id stay the same; every key of `saved` is set to
 * a clone of its saved value, in the saved key order, and every other key is deleted.
 * @param {ProfileRecord} profile Profile object to restore in place
 * @param {ProfileRecord} saved Record to restore
 */
export function restoreProfileRecord(profile, saved) {
    for (const key of Object.keys(profile)) {
        delete profile[key];
    }
    for (const [key, value] of Object.entries(saved)) {
        profile[key] = structuredClone(value);
    }
}

/**
 * Compares two JSON-like values. Object keys may come in any order; array items may not. A key with an undefined value
 * is not the same as a missing key.
 * @param {unknown} left First value
 * @param {unknown} right Second value
 * @returns {boolean} True when both hold the same data
 */
export function profileRecordsEqual(left, right) {
    if (Object.is(left, right)) {
        return true;
    }
    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
        return false;
    }
    if (Array.isArray(left) !== Array.isArray(right)) {
        return false;
    }
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
        && leftKeys.every(key => Object.hasOwn(right, key) && profileRecordsEqual(left[key], right[key]));
}

/**
 * Builds the toast message: the text and the Undo button.
 * @param {string} text The message
 * @param {() => void} onUndo Called when the button is pressed
 * @returns {{ message: HTMLElement, button: HTMLButtonElement }} Message node and its button
 */
function buildMessage(text, onUndo) {
    const message = document.createElement('div');
    message.textContent = text;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button';
    button.textContent = t`Undo`;
    button.addEventListener('click', event => {
        event.stopPropagation();
        onUndo();
    });
    message.append(button);
    return { message, button };
}

/**
 * Shows a success toast with an Undo button, in the form of the Update toast: the text, then one button that acts once, and the
 * default toast timing, because a fixed timeout would hide the button too soon to press.
 * @param {object} options Options
 * @param {string} options.text The message
 * @param {() => void} options.onUndo Called when the button is pressed
 * @param {() => void} options.onHidden Called when the toast has left the screen
 * @returns {{ toast: JQuery<HTMLElement> | null, button: HTMLButtonElement }} The toast and its button
 */
export function showUndoToast({ text, onUndo, onHidden }) {
    const { message, button } = buildMessage(text, onUndo);
    const toast = toastr.success(message, '', {
        escapeHtml: false,
        onHidden: () => {
            onHidden();
            // A per-toast onHidden replaces the global one, which keeps the toast container alive inside open dialogs.
            fixToastrForDialogs();
        },
    });
    return { toast, button };
}

/**
 * Shows the "Connection profile updated" toast with an Undo button. Undo puts `before` back into the saved profile
 * when the profile is still saved and still holds what the Update wrote, and emits `CONNECTION_PROFILE_UPDATED` only,
 * because `CONNECTION_PROFILE_LOADED` says that a profile was applied to the live settings and Undo applies nothing.
 * The toast goes when anything else changes or deletes the profile, so its button never acts on a record it did not
 * write.
 * @param {object} options Options
 * @param {ProfileRecord} options.profile The saved profile object that the Update changed in place
 * @param {ProfileRecord} options.before The record as it was before the Update
 * @param {() => unknown} [options.onRestored] Called after the record is restored, to re-render what shows it
 */
export function offerProfileUpdateUndo({ profile, before, onRestored }) {
    activeOffer?.dismiss();

    const saved = structuredClone(before);
    const after = structuredClone(profile);
    const profileId = profile.id;
    // Undo emits UPDATED itself. The toast must stay until that emit has reached every listener, so it ignores its own.
    let restoring = false;
    let spent = false;
    let finished = false;
    let toast = null;
    /** @type {HTMLButtonElement | null} */
    let button = null;

    const isSameProfile = (/** @type {ProfileRecord | undefined} */ record) => record?.id === profileId;
    const onProfileUpdated = (/** @type {ProfileRecord | undefined} */ oldProfile, /** @type {ProfileRecord | undefined} */ newProfile) => {
        if (!restoring && (isSameProfile(newProfile) || isSameProfile(oldProfile))) {
            dismiss();
        }
    };
    const onProfileDeleted = (/** @type {ProfileRecord | undefined} */ deleted) => {
        if (isSameProfile(deleted)) {
            dismiss();
        }
    };

    function finish() {
        finished = true;
        eventSource.removeListener(event_types.CONNECTION_PROFILE_UPDATED, onProfileUpdated);
        eventSource.removeListener(event_types.CONNECTION_PROFILE_DELETED, onProfileDeleted);
        if (activeOffer === offer) {
            activeOffer = null;
        }
    }

    function dismiss() {
        if (finished) {
            return;
        }
        finish();
        if (toast) {
            toastr.clear(toast, { force: true });
        }
    }

    const offer = { dismiss };

    function isUndoable() {
        return extension_settings.connectionManager?.profiles?.includes(profile) === true && profileRecordsEqual(profile, after);
    }

    async function undo() {
        if (spent) {
            return;
        }
        spent = true;
        if (button) {
            button.disabled = true;
        }
        if (!isUndoable()) {
            dismiss();
            return;
        }
        restoring = true;
        try {
            const updated = structuredClone(profile);
            restoreProfileRecord(profile, saved);
            // The record is restored in memory by now, so a failed re-render must not keep it from being saved and announced.
            try {
                await onRestored?.();
            } catch (error) {
                console.error('[SillyBunny] Could not refresh the profile details after Undo', error);
            }
            try {
                await saveSettings();
            } catch (error) {
                restoreProfileRecord(profile, after);
                try {
                    await onRestored?.();
                } catch {
                    // Best-effort UI rollback after failed save.
                }
                throw error;
            }
            await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, updated, profile);
        } finally {
            restoring = false;
            dismiss();
        }
    }

    eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, onProfileUpdated);
    eventSource.on(event_types.CONNECTION_PROFILE_DELETED, onProfileDeleted);
    activeOffer = offer;
    ({ toast, button } = showUndoToast({
        text: UPDATED_TEXT,
        onUndo: () => {
            undo().catch(error => console.error('[SillyBunny] Could not undo the profile update', error));
        },
        onHidden: finish,
    }));
}
