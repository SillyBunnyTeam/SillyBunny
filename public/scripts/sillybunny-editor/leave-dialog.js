// SillyBunny: the one unsaved-changes dialog every explicit-save editor asks before it is left.
// Cancel · Discard (Destructive Red, `.sb-editor-discard`) · Save (the suggested response). The theme orders
// `.popup-button-cancel` first and `.popup-button-ok` last, and the custom Discard button sits between them.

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
    /** @type {HTMLElement} */
    let message;
    if (detail) {
        // An Alert shows a centred heading over its body, as AdwAlertDialog does; the leading h3 is the heading Popup keeps in place.
        const heading = document.createElement('h3');
        heading.textContent = t`You have unsaved changes`;
        const body = document.createElement('p');
        body.className = 'sb-editor-leave-detail';
        body.textContent = detail;
        message = document.createElement('div');
        message.append(heading, body);
    } else {
        message = document.createElement('p');
        message.textContent = t`You have unsaved changes`;
    }
    const popup = new Popup(message, POPUP_TYPE.CONFIRM, '', {
        okButton: save ? t`Save` : false,
        cancelButton: t`Cancel`,
        customButtons: [{ text: t`Discard`, result: LEAVE_DISCARD_RESULT, classes: ['sb-editor-discard'] }],
        defaultResult: save ? POPUP_RESULT.AFFIRMATIVE : POPUP_RESULT.NEGATIVE,
    });
    const result = await popup.show();
    if (save && result === POPUP_RESULT.AFFIRMATIVE) return 'save';
    if (result === LEAVE_DISCARD_RESULT) return 'discard';
    return 'cancel';
}
