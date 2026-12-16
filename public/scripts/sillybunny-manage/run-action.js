import { t } from '../i18n.js';
import { confirmDestructiveAction } from '../sillybunny-delete-confirm.js';

/**
 * Runs one action of a collection adapter on the items that a host holds selected or has named: the choice, one alert that states
 * the count, the run, and one toast for the items that failed. The host owns the DOM: it passes `setBusy`, which locks its list for
 * the run, and `afterRun`, which draws the new state while the lock is still on.
 *
 * Nothing here knows a host. A window, a Library page and a row's remove button all call it the same way.
 *
 * @param {object} options
 * @param {{ id: string, label: string, confirm?: (count: number, keys: string[]) => { text: string, confirmLabel: string },
 *   choose?: (keys: string[], context: { trigger: HTMLElement|null, bounds: Element|null }) => Promise<unknown>,
 *   run: (keys: string[], choice?: unknown) => Promise<{ done: string[], failed: string[] }> }} options.action
 * @param {string[]} options.keys
 * @param {HTMLElement|null} [options.trigger] The control the action came from, which a choice opens its picker from.
 * @param {Element|null} [options.bounds] The surface that holds the list, for the picker of a choice.
 * @param {(busy: boolean) => void} [options.setBusy] Called with true before `run` and with false after `afterRun`.
 * @param {(outcome: { done: string[], failed: string[] }) => (void|Promise<void>)} [options.afterRun]
 * @returns {Promise<{ done: string[], failed: string[] }|null>} Null when the user cancelled the choice or the alert.
 */
export async function runAction({ action, keys, trigger = null, bounds = null, setBusy = () => {}, afterRun = null }) {
    if (!keys.length) return null;
    let choice;
    if (action.choose) {
        choice = await action.choose(keys, { trigger, bounds });
        if (choice === null) return null;
    }
    if (action.confirm && !await confirmDestructiveAction(action.confirm(keys.length, keys))) return null;

    setBusy(true);
    try {
        const outcome = await perform(action, keys, choice);
        if (outcome.failed.length) {
            // TODO(copy): the wording of the toast that says how many items an action could not finish.
            globalThis.toastr?.error(t`${action.label}: ${outcome.failed.length} of ${keys.length} failed`);
        }
        await afterRun?.(outcome);
        return outcome;
    } finally {
        setBusy(false);
    }
}

/** What the adapter reports, held to the keys that were asked for. A run that throws fails every item, so none stay unaccounted for. */
async function perform(action, keys, choice) {
    const asked = new Set(keys);
    try {
        const result = await action.run(keys, choice);
        return {
            done: (result?.done ?? []).filter(key => asked.has(key)),
            failed: (result?.failed ?? []).filter(key => asked.has(key)),
        };
    } catch (error) {
        console.error(`The ${action.id} action failed`, error);
        return { done: [], failed: [...keys] };
    }
}
