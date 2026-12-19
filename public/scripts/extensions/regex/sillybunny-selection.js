/**
 * Selection Mode of the regex scripts: one mode for the global, preset and scoped lists, started from the Select button, a secondary
 * click, a long press, the Menu key or Shift+F10 on a script. The Regex extension's own Bulk Edit stays in the page, hidden, as the
 * source of what the actions do: an action marks the hidden `.regex_bulk_checkbox` of each selected script and presses the matching
 * hidden `#bulk_*` button, so upstream's logic, confirmations and saves run as they always did.
 * `armRegexSelection()` (`sillybunny-editor/adapters/utility-dialogs.js`) loads this module the first time the extension is shown.
 */

import { t } from '../../i18n.js';
import { openActionMenu } from '../../sillybunny-action-menu.js';
import { createSelectionMode } from '../../sillybunny-editor/selection-mode.js';

/** Sent by `loadRegexScripts()` when it has drawn the three lists again, which replaces every row. */
const RENDERED_EVENT = 'sb:regex-scripts-rendered';
const ROW_SELECTOR = '.regex-script-label';
const BULK_CHECKBOX = '.regex_bulk_checkbox';

/** The lists in the order the page has them, with the hidden button that moves scripts into each. */
const LISTS = Object.freeze([
    { type: 'global', list: '#saved_regex_scripts', move: '#bulk_regex_move_to_global' },
    { type: 'preset', list: '#saved_preset_scripts', move: '#bulk_regex_move_to_preset' },
    { type: 'scoped', list: '#saved_scoped_scripts', move: '#bulk_regex_move_to_scoped' },
]);

/**
 * A script can go to the Scoped list only while a character is open and no group is, which is what upstream's button checks.
 * @returns {boolean}
 */
function canMoveToScoped() {
    const context = globalThis.SillyTavern?.getContext?.();
    return context?.characterId !== undefined && !context?.groupId;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.container The extension's `.regex_settings` block, which holds the three lists and the hidden Bulk Edit controls.
 * @param {HTMLElement} options.trigger The Select button, which takes the focus back when a finished action ends the mode.
 * @returns {{ enter: (source?: HTMLElement) => void, enterRange: (row: HTMLElement, anchor?: HTMLElement|null) => void, destroy: () => void }}
 */
export function createRegexSelection({ container, trigger }) {
    const content = container.querySelector('.inline-drawer-content') ?? container;
    const header = document.createElement('div');
    header.className = 'sb-regex-selection-header';
    const actionBar = document.createElement('div');
    actionBar.className = 'sb-regex-selection-bar';
    content.prepend(header);
    content.append(actionBar);

    const rows = () => [...container.querySelectorAll(ROW_SELECTOR)];
    const typeOf = row => LISTS.find(({ list }) => row.closest(list))?.type;
    const bounds = container.closest('#sb-settings-page') ?? null;

    /** Upstream's bulk handlers read these checkboxes, so they mirror the selection. */
    function mirror(keys) {
        const chosen = new Set(keys);
        for (const row of rows()) {
            const checkbox = row.querySelector(BULK_CHECKBOX);
            if (checkbox instanceof HTMLInputElement) checkbox.checked = chosen.has(row.id);
        }
    }

    /**
     * Presses a hidden upstream button for the selection and waits for its handler, which asks, saves and draws the lists again.
     * A handler that drew them again has finished with the selection, so the mode ends; one that asked and was refused, or
     * warned that nothing applies, leaves the selection as it was.
     */
    async function press(actionId, selector) {
        const button = container.querySelector(selector);
        if (!button || selection.isBusy) return;
        mirror(selection.selectedKeys);
        let redrawn = false;
        const noteRedraw = () => { redrawn = true; };
        window.addEventListener(RENDERED_EVENT, noteRedraw);
        selection.setBusy(true, actionId);
        try {
            await globalThis.jQuery(button).triggerHandler('click');
        } catch (error) {
            console.error('[SillyBunny] A regex script action failed.', error);
        } finally {
            window.removeEventListener(RENDERED_EVENT, noteRedraw);
            selection.setBusy(false);
        }
        if (!redrawn) return;
        selection.exit();
        if (document.activeElement === document.body || document.activeElement === container) trigger.focus({ preventScroll: true });
    }

    /** Opens the picker of the lists that the selected scripts can go to; the choice presses that list's hidden button. */
    function chooseDestination(moveButton) {
        const chosen = new Set(selection.selectedKeys);
        const types = new Set(rows().filter(row => chosen.has(row.id)).map(typeOf));
        const items = LISTS
            .filter(({ type }) => [...types].some(own => own !== type) && (type !== 'scoped' || canMoveToScoped()))
            .map(({ move }) => {
                const source = container.querySelector(move);
                return {
                    label: source?.querySelector('small')?.textContent.trim() ?? '',
                    icon: source?.querySelector('i')?.className ?? '',
                    onSelect: () => void press('move', move),
                };
            });
        openActionMenu({ trigger: moveButton, title: t`Move`, sections: [{ items }], bounds });
    }

    const selection = createSelectionMode({
        root: container,
        list: container,
        rowSelector: ROW_SELECTOR,
        // A script has no focus stop of its own: the grip is the one stop of its list, so its keys act on the script.
        keySourceSelector: '.drag-handle',
        getKey: row => row.id,
        rowLabel: row => row.querySelector('.regex_script_name')?.textContent?.trim() ?? '',
        header,
        actionBar,
        canEnter: () => rows().length > 0,
        iconOnlyAtNarrow: true,
        actions: [
            { id: 'enable', label: t`Enable`, icon: 'fa-solid fa-toggle-on', onActivate: () => void press('enable', '#bulk_enable_regex') },
            { id: 'disable', label: t`Disable`, icon: 'fa-solid fa-toggle-off', onActivate: () => void press('disable', '#bulk_disable_regex') },
            { id: 'move', label: t`Move…`, icon: 'fa-solid fa-arrow-right-arrow-left', onActivate: () => chooseDestination(actionBar.querySelector('[data-action-id="move"]')) },
            { id: 'export', label: t`Export`, icon: 'fa-solid fa-file-export', onActivate: () => void press('export', '#bulk_export_regex') },
            { id: 'delete', label: t`Delete`, icon: 'fa-solid fa-trash', danger: true, onActivate: () => void press('delete', '#bulk_delete_regex') },
        ],
        onChange: mirror,
    });

    // Drawing the lists again replaces every row: the scripts that are still there keep their place in the selection.
    const onRendered = () => {
        selection.decorate({ prune: true });
        mirror(selection.selectedKeys);
    };
    window.addEventListener(RENDERED_EVENT, onRendered);

    return {
        enter: source => selection.enter(null, source),
        enterRange: (row, anchor = null) => selection.enterRange(row.id, anchor?.id ?? null, row),
        destroy() {
            window.removeEventListener(RENDERED_EVENT, onRendered);
            selection.destroy();
            mirror([]);
            header.remove();
            actionBar.remove();
        },
    };
}
