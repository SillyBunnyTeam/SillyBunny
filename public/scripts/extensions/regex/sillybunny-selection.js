/**
 * Selection Mode of the regex scripts: one mode for the global, preset and scoped lists, started from the Select button, a secondary
 * click, a long press, the Menu key or Shift+F10 on a script. The Regex extension's own Bulk Edit stays in the page, hidden, as the
 * source of what the actions do: an action marks the hidden `.regex_bulk_checkbox` of each selected script and presses the matching
 * hidden `#bulk_*` button, so upstream's logic, confirmations and saves run. It loads the first time the extension is shown.
 */

import { t } from '../../i18n.js';
import { openActionMenu } from '../../sillybunny-action-menu.js';
import { createSelectionMode } from '../../sillybunny-editor/selection-mode.js';
import { getCurrentPresetAPI, getCurrentPresetName, getScriptsByType, saveScriptsByType, SCRIPT_TYPES } from './engine.js';

/** Sent when the three lists were drawn again, which replaces every row. */
const RENDERED_EVENT = 'sb:regex-scripts-rendered';
/** Sent when one list was saved; `detail.type` names it and `detail.scripts` is what was saved. */
const SAVED_EVENT = 'sb:regex-scripts-saved';
const ROW_SELECTOR = '.regex-script-label';
const BULK_CHECKBOX = '.regex_bulk_checkbox';

/** The lists in the order the page has them, with the hidden button that moves scripts into each. */
const LISTS = Object.freeze([
    { type: SCRIPT_TYPES.GLOBAL, list: '#saved_regex_scripts', move: '#bulk_regex_move_to_global' },
    { type: SCRIPT_TYPES.PRESET, list: '#saved_preset_scripts', move: '#bulk_regex_move_to_preset' },
    { type: SCRIPT_TYPES.SCOPED, list: '#saved_scoped_scripts', move: '#bulk_regex_move_to_scoped' },
]);

/** Whether an action did its work on a script, judged by the list that has it after the last save, if any. */
const REACHED = Object.freeze({
    enable: ({ script }) => Boolean(script) && !script.disabled,
    disable: ({ script }) => Boolean(script?.disabled),
    move: ({ type }, target) => type === target,
    export: () => false,
    delete: ({ script }) => !script,
});

const FAILURES = Object.freeze({
    enable: (failed, total) => t`${failed} of ${total} regex scripts could not be enabled`,
    disable: (failed, total) => t`${failed} of ${total} regex scripts could not be disabled`,
    move: (failed, total) => t`${failed} of ${total} regex scripts could not be moved`,
    export: (failed, total) => t`${failed} of ${total} regex scripts could not be exported`,
    delete: (failed, total) => t`${failed} of ${total} regex scripts could not be deleted`,
});

/** Names the character or the preset that the scripts of a list belong to now. The global list belongs to neither. */
function ownerOf(type) {
    const { characters, characterId } = globalThis.SillyTavern?.getContext?.() ?? {};
    if (type === SCRIPT_TYPES.SCOPED) return characters?.[characterId]?.avatar;
    return type === SCRIPT_TYPES.PRESET ? JSON.stringify([getCurrentPresetAPI(), getCurrentPresetName()]) : null;
}

/**
 * Follows the saves of one action. Upstream changes the lists first and saves them afterwards, so after a save that failed they hold
 * what was never saved.
 */
function followSaves() {
    const owners = new Map(LISTS.map(({ type }) => [type, ownerOf(type)]));
    const before = new Map(LISTS.map(({ type }) => [type, structuredClone(getScriptsByType(type))]));
    const saved = new Map(before);
    const noteSave = ({ detail }) => saved.set(detail.type, structuredClone(detail.scripts));
    window.addEventListener(SAVED_EVENT, noteSave);

    // A save that fails again has still put the list back in the page, which is all that this needs.
    const put = (type, scripts) => saveScriptsByType(scripts, type).catch(error => console.error('[SillyBunny] A regex script list was put back but not saved.', error));

    /** The script and the type of the list that has it, by the last save; an empty object when no list does. */
    function locate(id) {
        for (const { type } of LISTS) {
            const scripts = type === SCRIPT_TYPES.GLOBAL ? getScriptsByType(type) : saved.get(type);
            const script = scripts.find(candidate => candidate.id === id);
            if (script) return { type, script };
        }
        return {};
    }

    return {
        locate,
        stop: () => window.removeEventListener(SAVED_EVENT, noteSave),

        /**
         * Returns the lists to what was saved last. The lists of a character or preset that was opened meanwhile are left alone.
         * @param {boolean} isDelete A script in no list is gone on purpose. After a move, the list that should take it did not save it, so it goes back to its own.
         */
        async takeBack(isDelete) {
            const isOpen = type => ownerOf(type) === owners.get(type);
            if (isOpen(SCRIPT_TYPES.PRESET)) {
                // The preset's file still has the saved list, so only the copy in the settings changes: a write of the file would report the failure a second time.
                const preset = getScriptsByType(SCRIPT_TYPES.PRESET);
                preset.splice(0, preset.length, ...saved.get(SCRIPT_TYPES.PRESET));
            }
            const scoped = saved.get(SCRIPT_TYPES.SCOPED);
            if (isOpen(SCRIPT_TYPES.SCOPED) && JSON.stringify(getScriptsByType(SCRIPT_TYPES.SCOPED)) !== JSON.stringify(scoped)) {
                await put(SCRIPT_TYPES.SCOPED, scoped);
            }
            for (const { type } of isDelete ? [] : LISTS) {
                const places = before.get(type).map(script => ({ script, now: locate(script.id).type }));
                if (isOpen(type) && places.some(({ now }) => now === undefined)) {
                    await put(type, places.filter(({ now }) => now === undefined || now === type).map(({ script }) => script));
                }
            }
            // This also saves the settings, which hold the global list and the preset's copy.
            await put(SCRIPT_TYPES.GLOBAL, getScriptsByType(SCRIPT_TYPES.GLOBAL));
        },
    };
}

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
 * @param {() => Promise<void>} options.redraw Draws the three lists again.
 * @returns {{ enter: (source?: HTMLElement) => void, enterRange: (row: HTMLElement, anchor?: HTMLElement|null) => void, destroy: () => void }}
 */
export function createRegexSelection({ container, trigger, redraw }) {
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
     * warned that nothing applies, leaves the selection as it was. One that fails keeps the scripts that it did not reach selected.
     * @param {number} [target] The type of the list that a move goes to.
     */
    async function press(actionId, selector, target) {
        const button = container.querySelector(selector);
        if (!button || selection.isBusy) return;
        const keys = selection.selectedKeys;
        mirror(keys);
        let redrawn = false;
        let failed = [];
        const noteRedraw = () => { redrawn = true; };
        const saves = followSaves();
        window.addEventListener(RENDERED_EVENT, noteRedraw);
        selection.setBusy(true, actionId);
        try {
            await globalThis.jQuery(button).triggerHandler('click');
        } catch (error) {
            console.error('[SillyBunny] A regex script action failed.', error);
            await saves.takeBack(actionId === 'delete');
            await redraw();
            failed = keys.filter(id => !REACHED[actionId](saves.locate(id), target));
            if (failed.length) globalThis.toastr?.error(FAILURES[actionId](failed.length, keys.length));
        } finally {
            saves.stop();
            window.removeEventListener(RENDERED_EVENT, noteRedraw);
            selection.setBusy(false);
        }
        // The lists of a character or preset that was opened meanwhile do not have them.
        const left = failed.filter(id => rows().some(row => row.id === id));
        if (left.length) selection.select(left);
        if (left.length || !redrawn) return;
        selection.exit();
        if (document.activeElement === document.body || document.activeElement === container) trigger.focus({ preventScroll: true });
    }

    /** Opens the picker of the lists that the selected scripts can go to; the choice presses that list's hidden button. */
    function chooseDestination(moveButton) {
        const chosen = new Set(selection.selectedKeys);
        const types = new Set(rows().filter(row => chosen.has(row.id)).map(typeOf));
        const items = LISTS
            .filter(({ type }) => [...types].some(own => own !== type) && (type !== SCRIPT_TYPES.SCOPED || canMoveToScoped()))
            .map(({ type, move }) => {
                const source = container.querySelector(move);
                return {
                    label: source?.querySelector('small')?.textContent.trim() ?? '',
                    icon: source?.querySelector('i')?.className ?? '',
                    onSelect: () => void press('move', move, type),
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
