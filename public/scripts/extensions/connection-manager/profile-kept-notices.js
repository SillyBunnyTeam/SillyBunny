// What the user sees of kept connection profile values: the Undo in the Reload toast, and the Restore notification that a
// script's profile switch leaves behind when nothing brings the profile back.

import { isGenerating } from '../../../script.js';
import { event_types, eventSource } from '../../events.js';
import { t } from '../../i18n.js';
import { fixToastrForDialogs } from '../../popup.js';
import {
    describeAppliedContent,
    getProfileDirtySource,
    getSelectedProfileId,
} from './profile-dirty-read.js';
import { confirmProfileSwitch } from './profile-dirty-state.js';
import {
    applyKeptValues,
    dropKeptValues,
    getKeptValues,
    readKeptValuesOfSelected,
    subscribeKeptValues,
} from './profile-kept-values.js';
import { showUndoToast } from './profile-update-undo.js';

/** @typedef {import('./profile-kept-values.js').KeptValues} KeptValues */

const RELOADED_TEXT = 'Connection profile reloaded';

/**
 * How long nothing may happen before the Restore notification shows. A script that switches profiles around one generation
 * (Guided Generations) waits for the switch, which can wait up to 2 s for the connection (`/profile await=true`), then starts
 * the generation, and switches back as soon as the generation ends. The wait restarts at every apply and every generation
 * event and holds while one runs, so it has to cover only the gap from the end of the switch to the start of the generation.
 * 5 s is that 2 s plus time for the generation to start, so a switch that comes back never shows the notification.
 */
export const RESTORE_QUIET_MS = 5000;

/** @type {{ dismiss: () => void } | null} */
let reloadOffer = null;

/**
 * Prepares a Reload of the selected profile: ends the offer of an earlier Reload and the values a script kept, and reads the
 * unsaved values of the profile before the Reload applies it. Call it before the Reload starts its apply.
 * @returns {Promise<KeptValues | null>} The unsaved values, or null when the profile is clean (the Reload then keeps its own toast)
 */
export async function prepareProfileReload() {
    reloadOffer?.dismiss();
    dropKeptValues();
    return readKeptValuesOfSelected();
}

/**
 * Shows "Connection profile reloaded" with Undo, which applies the values the Reload overwrote. Undo acts once, and only while
 * the same profile is still selected, no apply has started since and none runs; otherwise it does nothing and the toast goes.
 * The toast also goes when a newer switch, Reload or Update of the profile, an Undo of an Update or its deletion happens.
 * Call it after the Reload has applied the profile and emitted `CONNECTION_PROFILE_LOADED`.
 * @param {{ id: string }} profile The reloaded profile
 * @param {KeptValues | null} values What the Reload overwrote, from `prepareProfileReload()`
 * @returns {boolean} False when there is nothing to undo, so the caller shows its own toast
 */
export function offerProfileReloadUndo(profile, values) {
    const source = getProfileDirtySource();
    if (!values || values.profileId !== profile.id || !source) {
        return false;
    }
    reloadOffer?.dismiss();
    const sequence = source.getApplySequence();
    let spent = false;
    let finished = false;
    /** @type {JQuery<HTMLElement> | null} */
    let toast = null;
    /** @type {HTMLButtonElement | null} */
    let button = null;

    const onLoaded = () => dismiss();
    const onUpdated = (/** @type {{ id?: string } | undefined} */ before, /** @type {{ id?: string } | undefined} */ after) => {
        if ((after?.id ?? before?.id) === profile.id && describeAppliedContent(before) !== describeAppliedContent(after)) {
            dismiss();
        }
    };
    const onDeleted = (/** @type {{ id?: string } | undefined} */ deleted) => {
        if (deleted?.id === profile.id) {
            dismiss();
        }
    };

    function finish() {
        finished = true;
        eventSource.removeListener(event_types.CONNECTION_PROFILE_LOADED, onLoaded);
        eventSource.removeListener(event_types.CONNECTION_PROFILE_UPDATED, onUpdated);
        eventSource.removeListener(event_types.CONNECTION_PROFILE_DELETED, onDeleted);
        if (reloadOffer === offer) {
            reloadOffer = null;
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

    async function undo() {
        if (spent) {
            return;
        }
        spent = true;
        if (button) {
            button.disabled = true;
        }
        const stillThere = getSelectedProfileId() === profile.id && source?.getApplySequence() === sequence && !source.isApplying();
        try {
            if (stillThere) {
                await applyKeptValues(values, { newApply: true });
            }
        } finally {
            dismiss();
        }
    }

    eventSource.on(event_types.CONNECTION_PROFILE_LOADED, onLoaded);
    eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, onUpdated);
    eventSource.on(event_types.CONNECTION_PROFILE_DELETED, onDeleted);
    reloadOffer = offer;
    ({ toast, button } = showUndoToast({
        text: RELOADED_TEXT,
        onUndo: () => {
            undo().catch(error => console.error('[SillyBunny] Could not undo the profile reload', error));
        },
        onHidden: finish,
    }));
    return true;
}

/** @type {JQuery<HTMLElement> | null} */
let notification = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let quietTimer = null;
/** @type {(() => void) | null} */
let unbindActivity = null;
let watching = false;

function dismissNotification() {
    const shown = notification;
    notification = null;
    if (shown) {
        toastr.clear(shown, { force: true });
    }
}

/**
 * Selects the kept profile as the user would pick it in the Profile row, then applies its values again. The switch question
 * of the profile then selected comes first, so a Cancel there leaves everything as it is.
 * @param {KeptValues} values The kept set
 * @returns {Promise<boolean>} False when the user cancelled the question or the profile could not be selected
 */
async function restoreProfile(values) {
    const select = /** @type {HTMLSelectElement | null} */ (document.getElementById('connection_profiles'));
    const source = getProfileDirtySource();
    if (!select || !source || !Array.from(select.options).some(option => option.value === values.profileId)) {
        return false;
    }
    if (getSelectedProfileId() !== values.profileId && !(await confirmProfileSwitch(values.profileId))) {
        return false;
    }
    if (getKeptValues() !== values) {
        return false;
    }
    // The pick below is a user pick, which drops the kept set, so the set is taken first.
    dropKeptValues();
    if (getSelectedProfileId() !== values.profileId) {
        const loaded = new Promise(resolve => eventSource.once(event_types.CONNECTION_PROFILE_LOADED, resolve));
        select.value = values.profileId;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await loaded;
    }
    if (getSelectedProfileId() === values.profileId && !source.isApplying()) {
        await applyKeptValues(values, { newApply: true });
    }
    return true;
}

/**
 * @param {KeptValues} values The kept set
 */
function showNotification(values) {
    const body = document.createElement('div');
    body.textContent = t`A script switched profiles and replaced your unsaved changes`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button';
    button.textContent = t`Restore`;
    button.addEventListener('click', event => {
        event.stopPropagation();
        button.disabled = true;
        restoreProfile(values)
            .catch(error => console.error('[SillyBunny] Could not restore the connection profile values', error))
            .finally(() => {
                button.disabled = false;
            });
    });
    const message = document.createElement('div');
    message.append(body, button);
    // The name is the profile's own text, so it is set as text and never read as markup.
    const title = document.createElement('span');
    title.textContent = values.name;

    notification = toastr.info(message, title, {
        timeOut: 0,
        extendedTimeOut: 0,
        escapeHtml: false,
        onHidden: () => {
            notification = null;
            // A per-toast onHidden replaces the global one, which keeps the toast container alive inside open dialogs.
            fixToastrForDialogs();
        },
    });
}

function armQuietTimer() {
    if (quietTimer !== null) {
        clearTimeout(quietTimer);
    }
    quietTimer = setTimeout(() => {
        quietTimer = null;
        const values = getKeptValues();
        if (!values || notification) {
            return;
        }
        if (isGenerating() || getProfileDirtySource()?.isApplying()) {
            armQuietTimer();
            return;
        }
        if (getSelectedProfileId() === values.profileId) {
            return;
        }
        showNotification(values);
    }, RESTORE_QUIET_MS);
}

/**
 * @param {KeptValues | null} values The kept set, or null once it is dropped or used
 */
function onKeptChange(values) {
    unbindActivity?.();
    unbindActivity = null;
    if (quietTimer !== null) {
        clearTimeout(quietTimer);
        quietTimer = null;
    }
    dismissNotification();
    if (!values) {
        return;
    }
    const names = [
        event_types.CONNECTION_PROFILE_LOADED,
        event_types.GENERATION_STARTED,
        event_types.GENERATION_ENDED,
        event_types.GENERATION_STOPPED,
        event_types.ONLINE_STATUS_CHANGED,
    ].filter(Boolean);
    for (const name of names) {
        eventSource.on(name, armQuietTimer);
    }
    unbindActivity = () => {
        for (const name of names) {
            eventSource.removeListener(name, armQuietTimer);
        }
    };
    armQuietTimer();
}

/**
 * Starts showing the Restore notification for the values a script keeps. Called once by the Connection Manager.
 */
export function watchKeptValues() {
    if (watching) {
        return;
    }
    watching = true;
    subscribeKeptValues(onKeptChange);
}
