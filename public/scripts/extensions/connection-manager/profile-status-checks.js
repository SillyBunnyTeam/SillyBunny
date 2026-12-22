import { cancelStatusCheck, main_api, resultCheckStatus } from '../../../script.js';
import { deferStatusCheck, holdStatusChecks } from '../../sillybunny-connection-state.js';

// The commands of a profile set the server URL, the active key and the request headers one after the other, and most of them start a
// status check. The server adds its active key when a check arrives, so a check between two of these commands sends the credentials
// of one server to the other.

/** The Connect button of each API whose status check sends the active key to a server that a profile can set. */
const CONNECT_BUTTONS = Object.freeze({
    openai: '#api_button_openai',
    textgenerationwebui: '#api_button_textgenerationwebui',
});

/** Holds back the status checks of a profile apply until its connection is complete. Release the hold on every path. */
export function holdProfileStatusChecks() {
    const openHold = () => holdStatusChecks(() => cancelStatusCheck('Canceled because a connection Profile sets another connection'));
    let endHold = openHold();

    const checks = {
        /** Makes a check due before a command that sets the server URL or the key, because some of these commands ask for none. */
        replaceCheck() {
            if (CONNECT_BUTTONS[main_api]) deferStatusCheck();
        },

        /** Holds the checks for a rollback, which can start before or after `connect()`, and cancels the check of the profile's server. */
        hold() {
            endHold ??= openHold();
            checks.replaceCheck();
        },

        /**
         * Ends the hold without a check. A canceled check leaves its loading state on, so a caller that starts no check ends that state.
         * @returns {boolean} Whether a check is due
         */
        release() {
            const due = endHold?.() ?? false;
            endHold = null;
            return due;
        },

        /** Ends the hold when the connection is complete, and starts one check if one is due. */
        connect() {
            if (checks.release()) checks.start();
        },

        /** Checks the live connection with its Connect button, which starts no check for a source that has no key. */
        start() {
            const button = CONNECT_BUTTONS[main_api];
            if (!button) return;
            cancelStatusCheck('Canceled because a connection Profile set another connection');
            resultCheckStatus();
            $(button).trigger('click');
        },
    };
    return checks;
}
