/**
 * F6 and Shift+F6 move focus between the panes of the chat, as `GtkPaned::cycle-child-focus` does in a GNOME window.
 *
 * The order is the order on screen, from the start edge: in Conversation mode the conversation list, then the transcript, the
 * composer, the docked side panels that are open and the floating windows that are shown; in roleplay the transcript, the composer,
 * the open side panels and the floating windows. A pane that is not shown (the list in the one-page layout, a closed panel, a chat
 * with no message) is skipped. From a place that is in none of the panes (the top bar), F6 goes to the first pane and Shift+F6 to
 * the last.
 *
 * Loaded on the first press, because the key handler is a few lines in `sillybunny-message-actions.js` and a module of its own
 * at startup is one more request.
 */

import { transcriptCurrent } from './list-focus.js';
import { floatingPanelTarget, hasModalSurface } from './side-panel.js';

const PANEL_CONTENT_SELECTOR = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

// A page that slides away (the conversation list in the one-page layout) is laid out but `visibility: hidden`, and takes no focus.
const isShown = element => element instanceof HTMLElement && element.isConnected && !element.closest('[hidden], [inert]') && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';

/**
 * The message of a transcript that Tab enters, which is the one being edited while an edit is open.
 * @param {HTMLElement|null} container
 * @returns {HTMLElement|null}
 */
function currentMessageOf(container) {
    if (!isShown(container)) return null;
    const message = transcriptCurrent(container);
    return isShown(message) ? message : null;
}

function paneOf(root, target) {
    return isShown(root) ? { root, target: () => target() } : null;
}

/**
 * The panes of the layout that is on screen, in order.
 * @returns {{ root: HTMLElement, target: () => HTMLElement|null }[]}
 */
function getPanes() {
    const conversation = document.getElementById('sheld')?.dataset.sbConversationMode === 'on';
    const panes = [];
    if (conversation) {
        const list = document.getElementById('sb_conversation_list');
        panes.push(paneOf(list, () => list.querySelector('#sb_conversation_list_items [tabindex="0"]') ?? document.getElementById('sb_conversation_list_search')));
    }
    const transcript = document.getElementById(conversation ? 'sb_conversation_timeline' : 'chat');
    const message = currentMessageOf(transcript);
    if (message) panes.push({ root: transcript, target: () => message });
    const form = document.getElementById(conversation ? 'sb_conversation_form' : 'form_sheld');
    panes.push(paneOf(form, () => document.getElementById(conversation ? 'sb_conversation_input' : 'send_textarea')));
    for (const panel of document.querySelectorAll('.sb-side-panel')) {
        panes.push(paneOf(panel, () => [...panel.querySelectorAll(PANEL_CONTENT_SELECTOR)]
            .find(control => isShown(control) && !control.matches('.sb-side-panel__icon-button')) ?? panel.querySelector('.sb-side-panel__close')));
    }
    // A floating window (the gallery, a popout) is a pane while it is shown, after the side panels, in page order.
    for (const panel of document.querySelectorAll('#movingDivs > .draggable, #qr--popout')) {
        panes.push(paneOf(panel, () => floatingPanelTarget(panel)));
    }
    return panes.filter(Boolean);
}

/**
 * @param {{ backwards?: boolean }} [options]
 * @returns {boolean} Whether focus moved. It does not while a modal surface is shown.
 */
export function cyclePanes({ backwards = false } = {}) {
    // The window behind a dialog, a sheet that is modal or the settings page is not a place that focus may go to.
    if (hasModalSurface()) return false;
    const panes = getPanes();
    if (panes.length === 0) return false;
    const here = panes.findIndex(pane => pane.root.contains(document.activeElement));
    for (let step = 1; step <= panes.length; step++) {
        const index = here < 0 ? (backwards ? panes.length - step : step - 1) : (here + (backwards ? -step : step) + panes.length * 2) % panes.length;
        const target = panes[index].target();
        if (isShown(target)) {
            target.focus({ preventScroll: true });
            return true;
        }
    }
    return false;
}
