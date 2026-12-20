import { t } from '../i18n.js';
import { haptic } from '../sillybunny-haptics.js';
import { isApplePlatform } from '../sillybunny-platform.js';

/** The keys that move focus by rows, or by cards in a grid, which Shift turns into a range (GTK list and grid views). */
const EXTEND_KEYS = Object.freeze(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const TEXT_ENTRY_SELECTOR = 'textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="color"])';
/** A control inside a row that keeps its own clicks. The list of `OWN_CONTROL_SELECTOR` in rows.js, which pulls in the row factories that a selection list does not need. */
const ROW_CONTROL_SELECTOR = 'button, a, input, select, textarea, [role="button"], .menu_button, .right_menu_button';

function createIcon(icon) {
    if (icon instanceof Element) {
        const clone = /** @type {Element} */ (icon.cloneNode(true));
        clone.removeAttribute('id');
        clone.setAttribute('aria-hidden', 'true');
        return clone;
    }
    const element = document.createElement('i');
    element.className = icon || 'fa-solid fa-puzzle-piece';
    element.setAttribute('aria-hidden', 'true');
    return element;
}

function normalizeKey(key) {
    return key === null || key === undefined ? null : String(key);
}

function requireSlots(slots) {
    const { header, headerStart, headerEnd, titleNode } = slots;
    if (![header, headerStart, headerEnd, titleNode].every(node => node instanceof HTMLElement)) {
        throw new TypeError('createSelectionMode headerSlots needs header, headerStart, headerEnd, and titleNode elements');
    }
    return { ...slots };
}

function normalizeKeys(keys) {
    if (keys === null || keys === undefined) {
        return [];
    }
    const values = typeof keys === 'string' ? [keys] : [...keys];
    return values.map(normalizeKey).filter(key => key !== null);
}

/**
 * Whether a control can take the focus: it is in the page, has boxes and is not hidden by its own style or its ancestors'.
 * Conversation Mode picks the control that selection mode gives the focus back to with the same check.
 * @param {unknown} element
 * @returns {boolean}
 */
export function isVisibleFocusTarget(element) {
    if (!(element instanceof HTMLElement) || !element.isConnected || element.hasAttribute('data-sb-menu-only')) {
        return false;
    }
    // The boxes are read first because WebKit answers `getComputedStyle` from the old style while a stylesheet of the head is still
    // loading, so a control that was shown a moment ago would still read `display: none`. Reading the boxes updates the style.
    if (document.body?.getClientRects?.().length > 0 && element.getClientRects().length === 0) {
        return false;
    }
    for (let node = element; node instanceof HTMLElement; node = node.parentElement) {
        if (node.hidden) {
            return false;
        }
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') {
            return false;
        }
    }
    return true;
}

/**
 * The control a row's menu opens from: the row's ⋮ button while it is shown, otherwise the row itself (a list that sits beside an open
 * detail pane hides the button), so that the menu has a visible trigger to anchor to and to give the focus back to.
 * @param {HTMLElement} row
 * @param {string} selector
 * @returns {HTMLElement}
 */
function rowMenuTrigger(row, selector) {
    const button = [...row.querySelectorAll(selector)].find(candidate => candidate instanceof HTMLElement && candidate.getClientRects().length > 0);
    return button ?? row;
}

/**
 * Adds GNOME-style selection mode affordances and interactions to a keyed list.
 * @param {object} options
 * @param {HTMLElement} options.root
 * @param {HTMLElement} options.list
 * @param {string} [options.rowSelector='[data-sb-list-key]']
 * @param {string} [options.keySourceSelector=''] Row descendants (e.g. drag grips) whose Space/Enter toggle the row.
 * @param {(row: HTMLElement) => string} [options.rowLabel] Accessible name used for each row's checkbox.
 * @param {(row: HTMLElement) => string} [options.getKey]
 * @param {boolean} [options.entryGestures=true] Whether a modifier click or key outside the mode starts it: Ctrl+click (Command+click on Apple
 * systems), Shift+click, Ctrl+Space, Ctrl+A and Shift with a move key. A list whose rows hold text that people select, or where Shift
 * means something else, turns it off and starts the mode from its own menu items. Inside the mode the modifiers always work.
 * @param {boolean} [options.entryShiftClick=true] Whether Shift+click is one of those gestures. A list whose items give Shift+click
 * a meaning of their own turns it off and keeps the others, the range with Shift and a move key included.
 * @param {(key: string) => boolean} [options.isSelectable] Whether an item can be selected (GTK `GtkListItem:selectable`). An item that
 * cannot gets an insensitive check, and a click, a range, Select All and the keys pass over it.
 * @param {(key: string) => string} [options.unselectableReason] The words that say why an item cannot be selected, such as "Open chat".
 * They name its insensitive check, which is the mark that says why.
 * @param {boolean|(() => boolean)} [options.selectToEnd=false] Selects the activated row and every row after it, or clears when re-activating the active start. Evaluated on `enter()` and kept for that session.
 * @param {() => Iterable<string>} [options.getAllKeys] Keys across every filtered page for select-all.
 * @param {() => Iterable<string>} [options.getRangeKeys] Keys of every row the list shows, in display order, including rows that
 * are not mounted. Drives Shift ranges, `selectToEnd`, `decorate({ prune: true })`, and Select All when `getAllKeys` is omitted.
 * @param {HTMLElement} [options.header] Standalone header. Required unless `headerSlots` is given, which ignores it.
 * @param {{ header: HTMLElement, headerStart: HTMLElement, headerEnd: HTMLElement, titleNode: HTMLElement,
 * search?: { query: string, suspend: () => void, resume: () => void, setQuery: (value: string) => void },
 * closeButton?: HTMLElement }|null} [options.headerSlots] Real dialog header to reuse. Read on every entry, so the caller
 * may point it at another page between selections. The `search` handle is the one of `createListSearch()`: its field hides for the
 * mode and its query stays in force, so a list that draws itself again meanwhile calls `decorate({ prune: true })`.
 * @param {HTMLElement} options.actionBar
 * @param {{ id: string, label: string, icon?: string|Element, danger?: boolean, onActivate: (keys: string[]) => void }[]|((context: { selectToEnd: boolean }) => { id: string, label: string, icon?: string|Element, danger?: boolean, onActivate: (keys: string[]) => void }[])} [options.actions=[]] Evaluated on `enter()` when given as a function.
 * @param {(count: number) => string} [options.title]
 * @param {string} [options.selectAllLabel] Defaults to the existing Select All label.
 * @param {() => boolean} [options.canEnter] Whether gestures or enter() may start selection.
 * @param {string} [options.rowMenuSelector='[aria-haspopup="menu"]'] The ⋮ button of a row, which its menu opens from while it is shown.
 * @param {(row: HTMLElement, how: { point: { x: number, y: number }|null, keyboard: boolean, trigger: HTMLElement, trackTrigger: boolean }) => void} [options.openRowMenu]
 * Opens the menu of a row (the one behind its ⋮ button). The secondary click, the Menu key and Shift+F10 on a row call it and never start
 * selection: selection starts from a long press, from the check box, and from the Select item of that menu (`menuItem()`). `how` is
 * what the action menu takes for the way it was asked: `trigger` is the row's ⋮ button while it is shown and else the row, and
 * `trackTrigger` is false for the row, which is no control to mark as expanded.
 * A list whose rows have no menu leaves it out, and the same three gestures start selection with that row (DESIGN.md, Selection Mode).
 * @param {(keys: string[]) => void|null} [options.onChange=null]
 * @param {() => void|null} [options.onExit=null]
 * @returns {{ enter: (initialKey?: string, trigger?: HTMLElement) => void, enterRange: (key: string, anchor?: string|null, trigger?: HTMLElement) => void, exit: () => void, toggle: (key: string) => void,
 * select: (keys: Iterable<string>) => void, clear: () => void, selectAll: () => void,
 * setBusy: (busy: boolean, actionId?: string|null) => void,
 * menuItem: (row: HTMLElement) => { label: string, icon: string, onSelect: () => void }|null,
 * readonly isActive: boolean, readonly isBusy: boolean, readonly selectedKeys: string[], readonly count: number,
 * readonly cancelButton: HTMLElement|null, readonly selectAllButton: HTMLElement|null, readonly selectionTitle: HTMLElement|null,
 * decorate: (options?: { prune?: boolean }) => void, destroy: () => void }}
 */
export function createSelectionMode({
    root,
    list,
    rowSelector = '[data-sb-list-key]',
    keySourceSelector = '',
    getKey = row => row.dataset.sbListKey,
    entryGestures = true,
    entryShiftClick = true,
    isSelectable = null,
    unselectableReason = null,
    selectToEnd = false,
    getAllKeys,
    getRangeKeys,
    rowLabel = row => row.getAttribute('aria-label') || row.querySelector('.ds-row-label, .sb-prompt-row-name')?.textContent?.trim() || '',
    header,
    actionBar,
    actions = [],
    title = count => t`${count} selected`,
    selectAllLabel = t`Select All`,
    canEnter = () => true,
    openRowMenu = null,
    rowMenuSelector = '[aria-haspopup="menu"]',
    onChange = null,
    onExit = null,
    headerSlots = null,
    iconOnlyAtNarrow = false,
}) {
    if (!(root instanceof HTMLElement) || !(list instanceof HTMLElement) || !(actionBar instanceof HTMLElement)
        || (!headerSlots && !(header instanceof HTMLElement))) {
        throw new TypeError('createSelectionMode requires root, list, and actionBar elements, plus header or headerSlots');
    }

    // Only a standalone header is owned by the mode. Slotted headers belong to the dialog frame and stay visible.
    const standaloneHeader = headerSlots ? null : header;
    let active = false;
    let activeSelectToEnd = false;
    let selected = new Set();
    let anchorKey = null;
    let focusReturn = null;
    let longPressTimer = 0;
    let longPressState = null;
    let lastTouchAt = -Infinity;
    let lastMenuKeyAt = -Infinity;
    let suppressNextClick = false;
    let headerState = null;
    let parts = null;
    let busy = false;
    let busyActionId = null;
    let busyFocus = null;
    // Set by a Shift+move key and read by the focus event that the move causes, in the same task.
    let pendingExtend = null;
    // The row that had focus when a press with a modifier began, because the press itself moves focus to the clicked row.
    let pressAnchorKey = null;
    root.dataset.selectionMode = 'false';
    if (standaloneHeader) {
        standaloneHeader.classList.add('sb-selection-header-host');
        standaloneHeader.hidden = true;
    }
    actionBar.hidden = true;
    actionBar.classList.add('sb-selection-action-bar');
    actionBar.classList.toggle('sb-selection-action-bar--icon-only-narrow', iconOnlyAtNarrow);
    actionBar.setAttribute('role', 'toolbar');
    actionBar.setAttribute('aria-label', t`Selection Actions`);

    const rowFrom = target => {
        if (!(target instanceof Element)) {
            return null;
        }
        const row = target.closest(rowSelector);
        return row instanceof HTMLElement && list.contains(row) ? row : null;
    };
    const keyFromRow = row => normalizeKey(getKey(row));
    const rows = () => [...list.querySelectorAll(rowSelector)].filter(row => row instanceof HTMLElement);
    // A Shift range covers what the user sees between two rows. getAllKeys follows the data, which can list rows that are
    // filtered out, in a collapsed folder or in another order than the display.
    const rangeKeys = () => getRangeKeys ? normalizeKeys(getRangeKeys()) : rows().map(keyFromRow);
    const canSelect = key => key !== null && (!isSelectable || isSelectable(key));
    const allKeys = () => (getAllKeys ? normalizeKeys(getAllKeys()) : rangeKeys()).filter(canSelect);
    const areAllSelected = keys => keys.length > 0 && keys.every(key => key !== null && selected.has(key));
    const isSelectToEnd = () => (typeof selectToEnd === 'function' ? Boolean(selectToEnd()) : Boolean(selectToEnd));
    const selectedSnapshot = () => [...selected];
    const toggleModifier = event => (isApplePlatform() ? event.metaKey : event.ctrlKey);
    // Control with a click is the secondary click on Apple systems, and the browser sends `contextmenu` for it.
    const isSecondaryClick = event => isApplePlatform() && event.ctrlKey && !event.metaKey;

    function tailKeysFrom(key) {
        const normalized = normalizeKey(key);
        if (normalized === null) {
            return null;
        }
        const ordered = rangeKeys();
        const index = ordered.indexOf(normalized);
        if (index < 0) {
            return new Set([normalized].filter(canSelect));
        }
        return new Set(ordered.slice(index).filter(canSelect));
    }

    /** The keys from `from` to `to` in display order, both included, that can be selected; null when either is not listed. */
    function keysBetween(from, to) {
        const ordered = rangeKeys();
        const fromIndex = ordered.indexOf(from);
        const toIndex = ordered.indexOf(to);
        if (fromIndex < 0 || toIndex < 0) {
            return null;
        }
        return ordered.slice(Math.min(fromIndex, toIndex), Math.max(fromIndex, toIndex) + 1).filter(canSelect);
    }

    function emitChange() {
        onChange?.(selectedSnapshot());
    }

    function removeCheck(row) {
        for (const check of row.querySelectorAll(':scope > .sb-selection-check')) {
            check.remove();
        }
    }

    function applyDecorations() {
        for (const row of rows()) {
            const key = keyFromRow(row);
            if (key === null) {
                continue;
            }
            let check = row.querySelector(':scope > .sb-selection-check');
            if (!check) {
                // The checkbox carries the selection semantics: generic list rows cannot take aria-selected.
                // It stays out of the tab order because the focused row already toggles with Space/Enter.
                check = document.createElement('input');
                check.type = 'checkbox';
                check.className = 'sb-selection-check';
                check.tabIndex = -1;
            }
            const name = rowLabel(row);
            if (name) check.setAttribute('aria-label', t`Select ${name}`);
            if (row.firstElementChild !== check) {
                row.prepend(check);
            }
            const isSelected = selected.has(key);
            row.classList.toggle('is-selection-selected', isSelected);
            check.checked = isSelected;
            markSelectable(row, check, key);
        }
    }

    /** An item that cannot be selected keeps its row for the keys, and its check says so: insensitive, with the reason as its description. */
    function markSelectable(row, check, key) {
        const unselectable = !canSelect(key);
        const reason = unselectable ? unselectableReason?.(key) ?? '' : '';
        check.disabled = unselectable;
        if (unselectable) check.setAttribute('aria-disabled', 'true');
        else check.removeAttribute('aria-disabled');
        if (reason) {
            check.title = reason;
            check.setAttribute('aria-description', reason);
        } else {
            check.removeAttribute('title');
            check.removeAttribute('aria-description');
        }
        if (unselectable) row.dataset.sbUnselectable = 'true';
        else delete row.dataset.sbUnselectable;
    }

    function toggleSelectAll() {
        const keys = allKeys();
        if (!areAllSelected(keys)) {
            selectAll();
            return;
        }
        const pageKeys = new Set(keys);
        updateSelection(new Set([...selected].filter(key => !pageKeys.has(key))));
    }

    function renderSlottedHeader(slots) {
        const { headerStart, headerEnd, titleNode, search, header: slotHeader } = slots;
        const managed = [...headerStart.children, ...headerEnd.children].filter(node => node !== slots.closeButton);
        const originalFocus = document.activeElement;
        headerState = {
            slots,
            title: titleNode.textContent,
            titleHidden: titleNode.hidden,
            headerHidden: slotHeader.hidden,
            searchQuery: search?.query ?? '',
            focus: originalFocus instanceof HTMLElement ? originalFocus : null,
            managed: managed.map(node => ({ node, hidden: node.hidden })),
        };
        search?.suspend();
        for (const node of managed) node.hidden = true;
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'menu_button sb-selection-cancel sb-dialog__selection-cancel';
        cancel.textContent = t`Cancel`;
        cancel.addEventListener('click', exit);
        const selectAllButton = document.createElement('button');
        selectAllButton.type = 'button';
        selectAllButton.className = 'menu_button sb-selection-select-all sb-dialog__selection-select-all';
        selectAllButton.textContent = selectAllLabel;
        selectAllButton.addEventListener('click', toggleSelectAll);
        parts = { cancel, selectAll: selectAllButton, title: titleNode };
        headerStart.append(cancel);
        headerEnd.prepend(selectAllButton);
        titleNode.classList.add('sb-dialog__selection-title');
        titleNode.textContent = title(selected.size);
        slotHeader.classList.add('is-selection-mode');
    }

    function renderStandaloneHeader() {
        const row = document.createElement('div');
        row.className = 'sb-selection-header';

        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'sb-editor-action sb-editor-action--secondary sb-selection-cancel';
        cancel.textContent = t`Cancel`;
        cancel.addEventListener('click', exit);

        const heading = document.createElement('h2');
        heading.className = 'sb-selection-title';
        heading.setAttribute('aria-live', 'polite');
        heading.textContent = title(selected.size);

        const selectAllButton = document.createElement('button');
        selectAllButton.type = 'button';
        selectAllButton.className = 'sb-editor-action sb-editor-action--secondary sb-selection-select-all';
        selectAllButton.textContent = selectAllLabel;
        selectAllButton.addEventListener('click', toggleSelectAll);
        row.append(cancel, heading, selectAllButton);
        standaloneHeader.replaceChildren(row);
        standaloneHeader.hidden = false;
        parts = { cancel, selectAll: selectAllButton, title: heading };
    }

    function renderActionBar() {
        actionBar.replaceChildren();
        const resolvedActions = typeof actions === 'function' ? actions({ selectToEnd: activeSelectToEnd }) : actions;
        for (const action of resolvedActions) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button sb-selection-action';
            button.dataset.actionId = action.id;
            button.classList.toggle('is-danger', Boolean(action.danger));
            button.disabled = selected.size === 0;
            // An action shows its label. Only a bar that goes icon-only under the overlay breakpoint carries the
            // icon, which the stylesheet shows there and hides above it, so the two never show together.
            if (iconOnlyAtNarrow) {
                const icon = createIcon(action.icon);
                icon.classList.add('sb-selection-action__icon');
                button.append(icon);
            }
            button.setAttribute('aria-label', action.label);
            button.title = action.label;
            const label = document.createElement('span');
            label.textContent = action.label;
            button.append(label);
            button.addEventListener('click', event => {
                event.preventDefault();
                action.onActivate?.(selectedSnapshot());
            });
            actionBar.append(button);
        }
        actionBar.hidden = false;
    }

    function render() {
        // Closing the dialog search while the header is built can re-render the list before the header parts exist.
        if (!active || !parts) {
            return;
        }
        parts.title.textContent = title(selected.size);
        parts.selectAll.setAttribute('aria-pressed', String(areAllSelected(allKeys())));
        parts.selectAll.disabled = busy;
        parts.cancel.disabled = busy;
        for (const button of actionBar.querySelectorAll('.sb-selection-action')) {
            button.disabled = busy || selected.size === 0;
        }
        applyDecorations();
    }

    function updateSelection(next) {
        const allowed = isSelectable ? new Set([...next].filter(canSelect)) : next;
        const changed = allowed.size !== selected.size || [...allowed].some(key => !selected.has(key));
        selected = allowed;
        render();
        if (changed) {
            emitChange();
        }
    }

    /**
     * Starts the mode. `keys` is what it starts with and `anchor` the item that a later range runs from; with neither, `initialKey`
     * is both (or, in a select-to-end list, the start of the tail). `keepFocus` leaves the focus on the row for a key that
     * started the mode, so that the next key goes on from there; a pointer or a menu moves it to Cancel.
     */
    function start({ initialKey = null, keys = null, anchor = null, trigger = null, keepFocus = false }) {
        if (active || !canEnter()) {
            return;
        }
        const slots = headerSlots ? requireSlots(headerSlots) : null;
        stopLongPress();
        const focusedRow = rowFrom(document.activeElement);
        focusReturn = trigger ?? focusedRow ?? (root.contains(document.activeElement) ? document.activeElement : list);
        active = true;
        activeSelectToEnd = isSelectToEnd();
        root.dataset.selectionMode = 'true';
        const normalized = normalizeKey(anchor ?? initialKey);
        anchorKey = canSelect(normalized) ? normalized : null;
        if (keys && !activeSelectToEnd) {
            selected = new Set(keys.filter(canSelect));
        } else if (normalized !== null) {
            selected = activeSelectToEnd ? (tailKeysFrom(normalized) ?? new Set([normalized].filter(canSelect))) : new Set([normalized].filter(canSelect));
        } else {
            selected = new Set();
        }
        try {
            if (slots) renderSlottedHeader(slots);
            else renderStandaloneHeader();
            renderActionBar();
            render();
            emitChange();
        } catch (error) {
            // A half-built header must not leave the mode active with nothing to cancel it.
            exit({ restoreFocus: false, notify: false });
            throw error;
        }
        // A change handler may have left selection mode already.
        if (!keepFocus) parts?.cancel.focus({ preventScroll: true });
    }

    function enter(initialKey = null, trigger = null) {
        start({ initialKey, trigger });
    }

    function enterRange(key, anchor = null, trigger = null) {
        const target = normalizeKey(key);
        const origin = normalizeKey(anchor);
        if (active || !canEnter() || !canSelect(target)) return;
        const keys = origin === null ? [target] : keysBetween(origin, target) ?? [target];
        start({ keys, anchor: origin !== null && keys.includes(origin) ? origin : target, trigger });
    }

    function exit({ restoreFocus = true, notify = true } = {}) {
        if (!active) {
            return;
        }
        stopLongPress();
        suppressNextClick = false;
        pendingExtend = null;
        if (busy) applyBusy(false);
        busyFocus = null;
        const hadSelection = selected.size > 0;
        active = false;
        activeSelectToEnd = false;
        root.dataset.selectionMode = 'false';
        for (const row of rows()) {
            row.classList.remove('is-selection-selected');
            row.removeAttribute('data-sb-unselectable');
            removeCheck(row);
        }
        if (standaloneHeader) standaloneHeader.hidden = true;
        actionBar.hidden = true;
        if (headerState) {
            const { slots, title: savedTitle, titleHidden, headerHidden, searchQuery, managed, focus } = headerState;
            parts?.cancel.remove();
            parts?.selectAll.remove();
            for (const { node, hidden } of managed) node.hidden = hidden;
            slots.titleNode.textContent = savedTitle;
            slots.titleNode.classList.remove('sb-dialog__selection-title');
            slots.titleNode.hidden = titleHidden;
            slots.header.hidden = headerHidden;
            slots.header.classList.remove('is-selection-mode');
            slots.search?.resume();
            // A list that was drawn again during the mode can have dropped the query.
            if (searchQuery && !slots.search.query) slots.search.setQuery(searchQuery);
            const focusTarget = isVisibleFocusTarget(focus) ? focus : isVisibleFocusTarget(focusReturn) ? focusReturn : list;
            headerState = null;
            if (restoreFocus && focusTarget instanceof HTMLElement && focusTarget.isConnected) {
                if (focusTarget === list && !list.hasAttribute('tabindex')) {
                    list.tabIndex = -1;
                }
                focusTarget.focus({ preventScroll: true });
            }
        } else standaloneHeader?.replaceChildren();
        parts = null;
        actionBar.replaceChildren();
        selected = new Set();
        anchorKey = null;
        if (hadSelection) {
            emitChange();
        }
        if (notify) onExit?.();
        const target = isVisibleFocusTarget(focusReturn) ? focusReturn : list;
        if (target === list && !list.hasAttribute('tabindex')) {
            list.tabIndex = -1;
        }
        if (standaloneHeader && restoreFocus) target?.focus?.({ preventScroll: true });
        focusReturn = null;
    }

    function toggle(key) {
        if (!active) {
            return;
        }
        const normalized = normalizeKey(key);
        if (normalized === null) {
            return;
        }
        const next = new Set(selected);
        if (next.has(normalized)) {
            next.delete(normalized);
        } else {
            next.add(normalized);
        }
        updateSelection(next);
    }

    function select(keys) {
        if (!active) {
            return;
        }
        // The user cannot see or change a search while the mode holds it, so the items that it hides stay out.
        const shown = headerState?.slots.search?.query ? new Set(allKeys()) : null;
        updateSelection(new Set(normalizeKeys(keys).filter(key => !shown || shown.has(key))));
    }

    function clear() {
        anchorKey = null;
        if (!active || selected.size === 0) {
            return;
        }
        updateSelection(new Set());
    }

    function selectAll() {
        if (!active) {
            return;
        }
        updateSelection(new Set([...selected, ...allKeys().filter(key => key !== null)]));
    }

    /** Applies the range from the anchor to `key`: it takes the state of the anchor and leaves every other item as it is. */
    function applyRange(key) {
        const keys = anchorKey === null ? null : keysBetween(anchorKey, key);
        if (!keys) {
            return false;
        }
        const next = new Set(selected);
        for (const rangeKey of keys) {
            if (selected.has(anchorKey)) next.add(rangeKey);
            else next.delete(rangeKey);
        }
        updateSelection(next);
        return true;
    }

    function toggleRow(row, extendRange) {
        const key = keyFromRow(row);
        if (activeSelectToEnd) {
            const tail = tailKeysFrom(key);
            if (!tail) {
                return;
            }
            const isSameTail = tail.size === selected.size && [...tail].every(item => selected.has(item));
            if (isSameTail) {
                anchorKey = null;
                updateSelection(new Set());
            } else {
                anchorKey = key;
                updateSelection(tail);
            }
            return;
        }
        if (!canSelect(key)) {
            return;
        }
        if (extendRange && applyRange(key)) {
            return;
        }
        toggle(key);
        anchorKey = key;
    }

    function decorate({ prune = false } = {}) {
        if (!active) {
            return;
        }
        if (prune) {
            const present = new Set(rangeKeys().filter(key => key !== null));
            const next = new Set([...selected].filter(key => present.has(key)));
            updateSelection(next);
            return;
        }
        if (isSelectable && [...selected].some(key => !canSelect(key))) {
            updateSelection(selected);
            return;
        }
        render();
    }

    /** Selects what a move key with Shift took in: from the item where focus started to the one that has it now. */
    function extendTo(startKey, key) {
        if (anchorKey === null) {
            anchorKey = canSelect(startKey) ? startKey : null;
            if (anchorKey !== null) updateSelection(new Set([...selected, anchorKey]));
        }
        if (!applyRange(key) && canSelect(key)) {
            toggle(key);
        }
    }

    function setBusy(value, actionId = null) {
        const next = Boolean(value) && active;
        if (next === busy) {
            return;
        }
        const returnFocus = busyFocus;
        if (next) {
            const focused = document.activeElement;
            const takesFocus = [actionBar, parts?.cancel, parts?.selectAll].some(control => control?.contains(focused));
            busyFocus = focused instanceof HTMLElement && takesFocus ? focused : null;
        }
        applyBusy(next, actionId);
        if (!next && returnFocus?.isConnected) {
            returnFocus.focus({ preventScroll: true });
        }
        if (!next) busyFocus = null;
    }

    /** The insensitive look and the markers of a running action: the bar is inert, the list busy, Cancel and Select All off, and the action's button has the spinner. */
    function applyBusy(next, actionId = null) {
        busy = next;
        busyActionId = next ? actionId : null;
        actionBar.inert = next;
        if (next) list.setAttribute('aria-busy', 'true');
        else list.removeAttribute('aria-busy');
        for (const spinner of actionBar.querySelectorAll('.sb-selection-action__spinner')) spinner.remove();
        if (next && busyActionId !== null) {
            const button = [...actionBar.querySelectorAll('.sb-selection-action')].find(candidate => candidate.dataset.actionId === busyActionId);
            if (button) {
                // The shared spinner (`createSpinner()` in status-page.js), built here so that this module has no import to mock. It shows after the delay of Progress.
                const spinner = document.createElement('span');
                spinner.className = 'sb-spinner sb-spinner--delayed sb-selection-action__spinner';
                spinner.setAttribute('role', 'progressbar');
                spinner.setAttribute('aria-busy', 'true');
                spinner.setAttribute('aria-label', button.getAttribute('aria-label') ?? '');
                button.prepend(spinner);
            }
        }
        if (parts) render();
    }

    function stopLongPress() {
        clearTimeout(longPressTimer);
        longPressTimer = 0;
        longPressState = null;
        window.removeEventListener('pointermove', handleLongPressMove, true);
        window.removeEventListener('pointerup', stopLongPress, true);
        window.removeEventListener('pointercancel', stopLongPress, true);
    }

    function handleLongPressMove(event) {
        if (!longPressState || event.pointerId !== longPressState.pointerId) {
            return;
        }
        const distance = Math.hypot(event.clientX - longPressState.x, event.clientY - longPressState.y);
        if (distance > 8) {
            stopLongPress();
        }
    }

    /**
     * The row that a Shift+click outside the mode ranges from: the row that has focus, else the one that holds the list's Tab stop,
     * else the one that is open, else none.
     */
    function outsideAnchorKey() {
        const focused = rowFrom(document.activeElement);
        const anchorRow = focused
            ?? rows().find(row => row.getAttribute('tabindex') === '0' || row.querySelector('[tabindex="0"]'))
            ?? rows().find(row => row.getAttribute('aria-current') === 'true' || row.classList.contains('is-selected'));
        return anchorRow ? keyFromRow(anchorRow) : null;
    }

    function handlePointerDown(event) {
        suppressNextClick = false;
        // A pointer press after the Menu key means that the next `contextmenu` event is the pointer's, so the key window is over.
        lastMenuKeyAt = -Infinity;
        if (event.pointerType === 'touch') {
            lastTouchAt = Date.now();
        }
        // The press moves focus to the clicked row before its click, so a Shift+click remembers where focus was.
        pressAnchorKey = !active && entryGestures && event.shiftKey ? outsideAnchorKey() : null;
        if (active || event.pointerType !== 'touch' || !canEnter()) {
            return;
        }
        const row = rowFrom(event.target);
        // A control with a long press of its own (`data-sb-own-long-press`) keeps the press, so that one finger does not do both.
        if (!row || event.target.closest('[data-sb-own-long-press]')) {
            return;
        }
        stopLongPress();
        longPressState = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, row };
        longPressTimer = setTimeout(() => {
            const pending = longPressState;
            stopLongPress();
            if (!pending || !pending.row.isConnected) {
                return;
            }
            suppressNextClick = true;
            enter(keyFromRow(pending.row), pending.row);
            haptic('longPress');
        }, 500);
        window.addEventListener('pointermove', handleLongPressMove, true);
        window.addEventListener('pointerup', stopLongPress, true);
        window.addEventListener('pointercancel', stopLongPress, true);
    }

    /** Whether a click on `target` belongs to a link or a control of the row, which keeps it for a modifier click. */
    function isOwnControlClick(target, row) {
        if (!(target instanceof Element)) {
            return false;
        }
        if (target.closest('a[href]')) {
            return true;
        }
        const control = target.closest(ROW_CONTROL_SELECTOR);
        if (control === null || control === row || !row.contains(control) || control.matches('.sb-selection-check')) {
            return false;
        }
        // A key source stands for its row, as a picture cell does, so a press on it is a press on the item.
        return !(keySourceSelector && control.matches(keySourceSelector));
    }

    /** Ctrl+click and Shift+click outside the mode start it with the row, or with the range from the anchor, and the row does not open. */
    function handleEntryClick(event) {
        const row = rowFrom(event.target);
        if (!entryGestures || !row || event.altKey || event.button !== 0 || !canEnter() || isSecondaryClick(event)) {
            return;
        }
        const range = event.shiftKey;
        if ((range ? !entryShiftClick : !toggleModifier(event)) || isOwnControlClick(event.target, row)) {
            return;
        }
        const key = keyFromRow(row);
        const anchor = range ? pressAnchorKey ?? outsideAnchorKey() : key;
        pressAnchorKey = null;
        const keys = range && anchor !== null ? keysBetween(anchor, key) ?? [key] : [key];
        // The click is taken even when none of its items can be selected, because the row would open from it.
        event.preventDefault();
        event.stopPropagation();
        if (!keys.some(canSelect)) {
            return;
        }
        start({ keys, anchor: range && keys.includes(anchor) ? anchor : key, trigger: row });
    }

    function handleClick(event) {
        if (!active) {
            handleEntryClick(event);
            return;
        }
        const row = rowFrom(event.target);
        if (!row) {
            return;
        }
        if (isSecondaryClick(event)) {
            // Firefox on macOS sends a click after a prevented contextmenu, and the row would open from it.
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        const isModified = event.ctrlKey || event.metaKey || event.shiftKey;
        if (isModified && event.target instanceof Element && event.target.closest('a[href]')) {
            return;
        }
        if (busy) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        // Checkbox activation precedes click dispatch; cancelling it would undo the new check state.
        const check = event.target instanceof HTMLInputElement && event.target.matches('.sb-selection-check') ? event.target : null;
        if (!check) {
            event.preventDefault();
        }
        event.stopPropagation();
        if (suppressNextClick) {
            suppressNextClick = false;
            if (check) {
                check.checked = selected.has(keyFromRow(row));
            }
            return;
        }
        toggleRow(row, event.shiftKey);
    }

    /** The row that a key event from a row, its check or its key source is about; null for a key from a field or another control. */
    function keyRowOf(event) {
        const row = rowFrom(event.target);
        const fromRow = row && (event.target === row
            || event.target.matches?.('.sb-selection-check')
            || (keySourceSelector && event.target.closest?.(keySourceSelector)));
        return fromRow ? row : null;
    }

    function handleKeydown(event) {
        if (event.isComposing || event.altKey) {
            return;
        }
        const row = keyRowOf(event);
        if (!row) {
            return;
        }
        if (!active) {
            handleEntryKey(event, row);
            return;
        }
        if (EXTEND_KEYS.includes(event.key) && event.shiftKey && !event.ctrlKey && !event.metaKey) {
            if (busy) return;
            pendingExtend = { startKey: keyFromRow(row), outside: false };
            setTimeout(() => { pendingExtend = null; }, 0);
            return;
        }
        // Shift+Space and Shift+Return take no range: they toggle as the key alone does. Ctrl+Space toggles too, except on Apple systems.
        const ctrlSpace = event.ctrlKey && event.key === ' ' && !isApplePlatform();
        if (![' ', 'Enter'].includes(event.key) || event.metaKey || (event.ctrlKey && !ctrlSpace)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!busy) toggleRow(row, false);
    }

    /** Ctrl+Space and Shift with a move key start the mode from a row, as GTK list views do. */
    function handleEntryKey(event, row) {
        if (!entryGestures || event.metaKey || !canEnter()) {
            return;
        }
        const key = keyFromRow(row);
        if (event.key === ' ' && event.ctrlKey && !event.shiftKey && !isApplePlatform()) {
            event.preventDefault();
            event.stopPropagation();
            if (canSelect(key)) start({ keys: [key], anchor: key, trigger: row, keepFocus: true });
        } else if (EXTEND_KEYS.includes(event.key) && event.shiftKey && !event.ctrlKey) {
            pendingExtend = { startKey: key, outside: true };
            setTimeout(() => { pendingExtend = null; }, 0);
        }
    }

    /** The focus move that a Shift+move key caused selects the range from where focus started to where it went. */
    function handleFocusin(event) {
        const pending = pendingExtend;
        const row = rowFrom(event.target);
        if (!pending || !row) {
            return;
        }
        const key = keyFromRow(row);
        if (key === null || key === pending.startKey) {
            return;
        }
        pendingExtend = null;
        if (pending.outside) {
            const keys = keysBetween(pending.startKey, key) ?? [key];
            start({ keys, anchor: pending.startKey, trigger: row, keepFocus: true });
        } else if (active) {
            extendTo(pending.startKey, key);
        }
    }

    // A touch long press can end with a `contextmenu` event, and a menu key press can be followed by one. Both have been answered already.
    const TOUCH_CONTEXTMENU_MS = 1500;
    const KEY_CONTEXTMENU_MS = 400;

    function openMenuOf(row, point, keyboard) {
        const trigger = rowMenuTrigger(row, rowMenuSelector);
        openRowMenu(row, { point, keyboard, trigger, trackTrigger: trigger !== row });
    }

    /** Whether this `contextmenu` event comes from the touch press that was already answered. A mouse event never does. */
    function endsTouchPress(event, now) {
        // Chromium and Firefox name the device. Where an engine does not, the time since the last touch stands in.
        if (typeof event.pointerType === 'string' && event.pointerType !== '') {
            return event.pointerType !== 'mouse' && now - lastTouchAt < TOUCH_CONTEXTMENU_MS;
        }
        return now - lastTouchAt < TOUCH_CONTEXTMENU_MS;
    }

    function handleContextMenu(event) {
        const row = rowFrom(event.target);
        // A field in the row keeps its own menu (paste, spelling) until the mode is active, where a row is a toggle.
        if (!row || (!active && (event.target.matches?.(TEXT_ENTRY_SELECTOR) || (!openRowMenu && !canEnter())))) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const now = Date.now();
        if (active || endsTouchPress(event, now) || now - lastMenuKeyAt < KEY_CONTEXTMENU_MS) {
            return;
        }
        // A list with no menu on its rows starts selection with this row, which is what its secondary click does.
        if (openRowMenu) openMenuOf(row, { x: event.clientX, y: event.clientY }, false);
        else enter(keyFromRow(row), row);
    }

    function handleMenuKey(event) {
        const isMenuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
        if (active || !isMenuKey || event.isComposing || event.defaultPrevented
            || event.ctrlKey || event.altKey || event.metaKey) {
            return;
        }
        const row = rowFrom(event.target);
        if (!row || event.target.matches?.(TEXT_ENTRY_SELECTOR) || (!openRowMenu && !canEnter())) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        lastMenuKeyAt = Date.now();
        if (openRowMenu) openMenuOf(row, null, true);
        else enter(keyFromRow(row), row);
    }

    /**
     * Ctrl+A (Command+A on Apple systems) selects every item and Shift+Ctrl+A clears the selection and keeps the mode. Outside the
     * mode Ctrl+A on a row starts it with every item, and Shift+Ctrl+A is left to the page. A text field keeps both for its text.
     */
    function handleSelectAllKey(event) {
        const target = event.target;
        if (!(target instanceof Element) || target.closest(TEXT_ENTRY_SELECTOR)) {
            return;
        }
        if (active) {
            if (![list, standaloneHeader, headerState?.slots.header, actionBar].some(region => region?.contains(target))) return;
            event.preventDefault();
            event.stopPropagation();
            if (busy) return;
            if (event.shiftKey) clear();
            else selectAll();
            return;
        }
        const row = keyRowOf(event);
        if (event.shiftKey || !entryGestures || !row) {
            return;
        }
        const keys = allKeys();
        if (!keys.length || !canEnter()) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        start({ keys, trigger: row, keepFocus: true });
    }

    function handleRootKeydown(event) {
        if (event.isComposing || event.defaultPrevented) {
            return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
            handleSelectAllKey(event);
            return;
        }
        if (!active || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (!busy) exit();
    }

    list.addEventListener('pointerdown', handlePointerDown);
    list.addEventListener('click', handleClick, true);
    list.addEventListener('keydown', handleMenuKey, true);
    list.addEventListener('focusin', handleFocusin);
    list.addEventListener('contextmenu', handleContextMenu);
    // On the root, because a box between it and the list can move the focus itself and stop the key, as a windowed list does.
    root.addEventListener('keydown', handleKeydown, true);
    root.addEventListener('keydown', handleRootKeydown, true);

    return {
        enter,
        enterRange,
        exit,
        toggle,
        select,
        clear,
        selectAll,
        setBusy,
        menuItem(row) {
            if (active || !canEnter()) return null;
            return { label: t`Select`, icon: 'fa-solid fa-check-double', onSelect: () => enter(keyFromRow(row), row) };
        },
        get isActive() { return active; },
        get isBusy() { return busy; },
        get selectedKeys() { return selectedSnapshot(); },
        get count() { return selected.size; },
        get cancelButton() { return parts?.cancel ?? null; },
        get selectAllButton() { return parts?.selectAll ?? null; },
        get selectionTitle() { return parts?.title ?? null; },
        decorate,
        destroy() {
            anchorKey = null;
            stopLongPress();
            list.removeEventListener('pointerdown', handlePointerDown);
            list.removeEventListener('click', handleClick, true);
            list.removeEventListener('keydown', handleMenuKey, true);
            list.removeEventListener('focusin', handleFocusin);
            list.removeEventListener('contextmenu', handleContextMenu);
            root.removeEventListener('keydown', handleKeydown, true);
            root.removeEventListener('keydown', handleRootKeydown, true);
            if (active) exit({ restoreFocus: false, notify: false });
            if (standaloneHeader) {
                standaloneHeader.hidden = true;
                standaloneHeader.replaceChildren();
            }
            actionBar.hidden = true;
            actionBar.replaceChildren();
            actionBar.classList.remove('sb-selection-action-bar');
            actionBar.classList.remove('sb-selection-action-bar--icon-only-narrow');
            actionBar.removeAttribute('role');
            actionBar.removeAttribute('aria-label');
            selected = new Set();
        },
    };
}
