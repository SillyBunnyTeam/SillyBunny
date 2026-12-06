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
    isSelectedProfileDirtyNow,
} from './profile-dirty-read.js';
import { confirmProfileSwitch } from './profile-dirty-state.js';
import {
    applyKeptValues,
    beginRestoring,
    dropKeptValues,
    endRestoring,
    getKeptValues,
    readKeptValuesOfSelected,
    subscribeKeptValues,
} from './profile-kept-values.js';
import { showUndoToast } from './profile-update-undo.js';

/** @typedef {import('./profile-kept-values.js').KeptValues} KeptValues */

const RELOADED_TEXT = 'Connection profile reloaded';

/**
 * How long nothing may happen before the Restore notification shows. The wait restarts at every profile apply and generation
 * event and holds while a generation or an apply runs, so a script that switches away and back around one generation gets its
 * values back before the wait ends. What the wait has to cover is the gap between the end of the switch away, where the
 * connection can still be coming up for up to a couple of seconds, and the start of the generation, which can take a moment
 * to begin. 5 s is that gap with a margin.
 */
export const RESTORE_QUIET_MS = 5000;

/**
 * After a preset change the backend reconnects, and a script that waits for the connection can wait 10 s without any event.
 * The notification does not show until that wait could have ended, plus the quiet time.
 */
export const PRESET_HOLD_MS = 12000;

/** How long a Restore waits for the switch it started to end, because a switch that fails sends no event. */
export const RESTORE_SWITCH_TIMEOUT_MS = 60000;
// A switch that ends without an event leaves no apply running; a short grace lets the apply start first.
const SWITCH_START_GRACE_MS = 1500;
const SWITCH_POLL_MS = 200;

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
        const isStillThere = () => !finished && getSelectedProfileId() === profile.id && source?.getApplySequence() === sequence && !source.isApplying();
        try {
            // Settings changed by hand since the Reload are unsaved changes of their own, and applying the old values would overwrite them.
            if (isStillThere() && !(await isSelectedProfileDirtyNow()) && isStillThere()) {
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
// A notification shows once for a set, so Dismiss is final for it while the values stay kept.
/** @type {WeakSet<KeptValues>} */
const notifiedSets = new WeakSet();
// Only one non-auxiliary generation runs at a time (`activeGenerationRun` in script.js); a group dispatch, tool-call
// follow-up, or slash-command generation supersedes the outer run without emitting an end event for it.
/** @type {object | null} */
let activeGeneration = null;
let presetHoldUntil = 0;
/** @type {ReturnType<typeof setTimeout> | null} */
let quietTimer = null;
let watching = false;

function dismissNotification() {
    const shown = notification;
    notification = null;
    if (shown) {
        toastr.clear(shown, { force: true });
    }
}

/**
 * Writes the picker as a user pick of the Profile row does, and waits for the switch it starts to end.
 * @param {HTMLSelectElement} select The profile picker
 * @param {import('./profile-dirty-read.js').ProfileDirtySource} source The Connection Manager's source
 * @param {string} profileId The profile to select
 * @returns {Promise<boolean>} True when the profile was applied. False when another apply took over, the switch failed or it
 * did not end within `RESTORE_SWITCH_TIMEOUT_MS`.
 */
function pickProfileAsUser(select, source, profileId) {
    return new Promise(resolve => {
        let loaded = false;
        const onLoaded = () => {
            loaded = true;
        };
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, onLoaded);
        select.value = profileId;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
        // A pick counts its apply before it first waits, so this is the sequence of the switch the pick started.
        const sequence = source.getApplySequence();
        const startedAt = Date.now();
        const poll = setInterval(() => {
            const elapsed = Date.now() - startedAt;
            const overtaken = source.getApplySequence() !== sequence;
            const failed = !source.isApplying() && elapsed > SWITCH_START_GRACE_MS;
            if (!loaded && !overtaken && !failed && elapsed < RESTORE_SWITCH_TIMEOUT_MS) {
                return;
            }
            clearInterval(poll);
            eventSource.removeListener(event_types.CONNECTION_PROFILE_LOADED, onLoaded);
            resolve(loaded && !overtaken && getSelectedProfileId() === profileId);
        }, SWITCH_POLL_MS);
    });
}

/**
 * Selects the kept profile as the user would pick it in the Profile row, then applies its values again. The switch question
 * of the profile then selected comes first, so a Cancel there leaves everything as it is. The set is dropped only once its
 * values are applied, so a switch that fails or is taken over leaves it kept and the notification on screen.
 * @param {KeptValues} values The kept set
 * @returns {Promise<boolean>} False when the user cancelled the question, the profile could not be selected or the values could not be applied
 */
async function restoreProfile(values) {
    const select = /** @type {HTMLSelectElement | null} */ (document.getElementById('connection_profiles'));
    const source = getProfileDirtySource();
    if (!select || !source || !Array.from(select.options).some(option => option.value === values.profileId)) {
        return false;
    }
    const needsPick = getSelectedProfileId() !== values.profileId;
    if (needsPick && !(await confirmProfileSwitch(values.profileId))) {
        return false;
    }
    if (getKeptValues() !== values) {
        return false;
    }
    // The pick below is a user pick, which ends the set a script kept, unless it is told that this restore owns the set.
    beginRestoring(values);
    try {
        if (needsPick && !(await pickProfileAsUser(select, source, values.profileId))) {
            return false;
        }
        if (getSelectedProfileId() !== values.profileId || source.isApplying() || !(await applyKeptValues(values, { newApply: true }))) {
            return false;
        }
        dropKeptValues();
        return true;
    } finally {
        endRestoring(values);
    }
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

    const shown = toastr.info(message, title, {
        timeOut: 0,
        extendedTimeOut: 0,
        escapeHtml: false,
        onHidden: () => {
            if (notification === shown) {
                notification = null;
            }
            // A per-toast onHidden replaces the global one, which keeps the toast container alive inside open dialogs.
            fixToastrForDialogs();
        },
    });
    notification = shown;
}

function isBusy() {
    return activeGeneration !== null || isGenerating() || Date.now() < presetHoldUntil || Boolean(getProfileDirtySource()?.isApplying());
}

function armQuietTimer() {
    if (quietTimer !== null) {
        clearTimeout(quietTimer);
    }
    if (!getKeptValues()) {
        quietTimer = null;
        return;
    }
    quietTimer = setTimeout(() => {
        quietTimer = null;
        const values = getKeptValues();
        if (!values || notification || notifiedSets.has(values)) {
            return;
        }
        if (isBusy()) {
            armQuietTimer();
            return;
        }
        notifiedSets.add(values);
        showNotification(values);
    }, RESTORE_QUIET_MS);
}

/**
 * @param {unknown} type Generation type
 * @param {{ signal?: AbortSignal, isAuxiliaryGeneration?: boolean } | undefined} params What the generation was started with
 * @param {boolean} [dryRun] Whether it only builds the prompt
 */
function onGenerationStarted(type, params, dryRun) {
    if (dryRun || params?.isAuxiliaryGeneration || params?.signal?.aborted) {
        return;
    }
    const token = params?.signal ?? {};
    activeGeneration = token;
    // A generation that is aborted (a chat change, say) sends no end event, so the abort ends it too.
    params?.signal?.addEventListener('abort', () => {
        if (activeGeneration === token) {
            activeGeneration = null;
        }
        armQuietTimer();
    }, { once: true });
    armQuietTimer();
}

function onGenerationEnded() {
    activeGeneration = null;
    armQuietTimer();
}

function onPresetChanged() {
    presetHoldUntil = Date.now() + PRESET_HOLD_MS;
    armQuietTimer();
}

/**
 * @param {KeptValues | null} values The kept set, or null once it is dropped or used
 */
function onKeptChange(values) {
    if (quietTimer !== null) {
        clearTimeout(quietTimer);
        quietTimer = null;
    }
    dismissNotification();
    if (values) {
        armQuietTimer();
    }
}

/**
 * Starts showing the Restore notification for the values a script keeps. Called once by the Connection Manager.
 */
export function watchKeptValues() {
    if (watching) {
        return;
    }
    watching = true;
    const bindings = /** @type {[string | undefined, (...args: any[]) => void][]} */ ([
        [event_types.CONNECTION_PROFILE_LOADED, armQuietTimer],
        [event_types.ONLINE_STATUS_CHANGED, armQuietTimer],
        [event_types.GENERATION_STARTED, onGenerationStarted],
        [event_types.GENERATION_ENDED, onGenerationEnded],
        [event_types.GENERATION_STOPPED, onGenerationEnded],
        [event_types.GROUP_WRAPPER_FINISHED, onGenerationEnded],
        [event_types.PRESET_CHANGED, onPresetChanged],
        [event_types.OAI_PRESET_CHANGED_AFTER, onPresetChanged],
    ]);
    for (const [name, handler] of bindings) {
        if (name) {
            eventSource.on(name, handler);
        }
    }
    subscribeKeptValues(onKeptChange);
}
