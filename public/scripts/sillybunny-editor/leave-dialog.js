// SillyBunny: shared unsaved-changes confirmation dialog used by explicit-save editors and profile switching.
// Offers Cancel, Discard (Destructive Red, `.sb-editor-discard`), and optionally Save (default when `save` is true;
// Cancel is default when `save` is false). The theme orders `.popup-button-cancel` first and `.popup-button-ok` last.

import { Popup, POPUP_TYPE, POPUP_RESULT } from '../popup.js';
import { t } from '../i18n.js';

export const LEAVE_DISCARD_RESULT = 2;

/**
 * Asks what to do with unsaved changes. Save is the default response: it gets the first focus and Return activates it,
 * as in libadwaita's own save-changes dialog, because saving is neither destructive nor irreversible. Escape and a click
 * outside end the popup with `CANCELLED`, whatever the default is, so they keep the user in place.
 * With `save: false` the dialog has Cancel and Discard only, for a caller that cannot save the changes where the user is.
 * Discard is then the only way on and it is destructive, so Cancel has the first focus and Return answers Cancel, as
 * DESIGN.md asks for a dialog whose affirmative response is destructive.
 * @param {{ save?: boolean, detail?: string }} [options] `save`: whether to offer Save (default true). `detail`: a second
 * line under the message, for the caller to say how the changes can be saved.
 * @returns {Promise<'save'|'discard'|'cancel'>}
 */
export async function askLeaveEditor({ save = true, detail = '' } = {}) {
    const message = document.createElement('p');
    // An Alert shows a centred heading over its body, as AdwAlertDialog does. The heading is the popup's title, so it is read once and
    // the description holds only the body.
    const title = detail ? t`You have unsaved changes` : null;
    if (detail) {
        message.className = 'sb-editor-leave-detail';
        message.textContent = detail;
    } else {
        message.textContent = t`You have unsaved changes`;
    }
    const popup = new Popup(message, POPUP_TYPE.CONFIRM, '', {
        ...(title ? { title } : {}),
        okButton: save ? t`Save` : false,
        cancelButton: t`Cancel`,
        customButtons: [{ text: t`Discard`, result: LEAVE_DISCARD_RESULT, classes: ['sb-editor-discard', 'is-destructive'] }],
        defaultResult: save ? POPUP_RESULT.AFFIRMATIVE : POPUP_RESULT.NEGATIVE,
    });
    const result = await popup.show();
    if (save && result === POPUP_RESULT.AFFIRMATIVE) return 'save';
    if (result === LEAVE_DISCARD_RESULT) return 'discard';
    return 'cancel';
}
