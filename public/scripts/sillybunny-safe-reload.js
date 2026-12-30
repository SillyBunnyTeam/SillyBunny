import { flushPendingChatSavesForNavigation } from '../script.js';
import { giveUpHeldSaves } from './csrf-token-refresh.js';
import { askLeaveEditor } from './sillybunny-editor/leave-dialog.js';
import { confirmActiveEditorLeave } from './sillybunny-editor/navigation.js';
import { isWorkHeld, withdrawNotices } from './sillybunny-request-errors.js';

/**
 * Reloads the page the way a user leaves it: an editor with changes, a temporary chat and work that only this page holds ask first.
 * They ask in the app, because Safari on iOS and iPadOS shows no leave-site prompt.
 * @param {{ reload?: () => void }} [options]
 * @returns {Promise<boolean>} False when the user stays, or when the open chat could not be saved.
 */
export async function reloadSafely({ reload = () => window.location.reload() } = {}) {
    if (!await confirmActiveEditorLeave() || !await flushPendingChatSavesForNavigation({ asks: false })) {
        return false;
    }
    if (isWorkHeld()) {
        if (await askLeaveEditor({ save: false }) !== 'discard') {
            return false;
        }
        // The user has given it up, so the browser does not ask about it again.
        withdrawNotices(({ holdsWork }) => holdsWork);
        giveUpHeldSaves();
    }
    reload();
    return true;
}
