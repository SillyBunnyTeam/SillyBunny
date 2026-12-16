import { t } from '../i18n.js';
import { haptic } from '../sillybunny-haptics.js';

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
 * @param {boolean} [options.range=false] Enables anchored Shift-click and Shift-Space/Enter ranges.
 * @param {boolean|(() => boolean)} [options.selectToEnd=false] Selects the activated row and every row after it, or clears when re-activating the active start. Evaluated on `enter()` and kept for that session.
 * @param {() => Iterable<string>} [options.getAllKeys] Keys across every filtered page for select-all.
 * @param {() => Iterable<string>} [options.getRangeKeys] Keys of every row the list shows, in display order, including rows that
 * are not mounted. Drives Shift ranges, `selectToEnd`, `decorate({ prune: true })`, and Select All when `getAllKeys` is omitted.
 * @param {HTMLElement} [options.header] Standalone header. Required unless `headerSlots` is given, which ignores it.
 * @param {{ header: HTMLElement, headerStart: HTMLElement, headerEnd: HTMLElement, titleNode: HTMLElement,
 * search?: { isOpen: boolean, query: string, open: () => void, close: () => void, setQuery: (value: string) => void },
 * closeButton?: HTMLElement }|null} [options.headerSlots] Real dialog header to reuse. Read on every entry, so the caller
 * may point it at another page between selections.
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
 * @returns {{ enter: (initialKey?: string, trigger?: HTMLElement) => void, exit: () => void, toggle: (key: string) => void,
 * select: (keys: Iterable<string>) => void, clear: () => void, selectAll: () => void,
 * menuItem: (row: HTMLElement) => { label: string, icon: string, onSelect: () => void }|null,
 * readonly isActive: boolean, readonly selectedKeys: string[], readonly count: number,
 * readonly cancelButton: HTMLElement|null, readonly selectAllButton: HTMLElement|null, readonly selectionTitle: HTMLElement|null,
 * decorate: (options?: { prune?: boolean }) => void, destroy: () => void }}
 */
export function createSelectionMode({
    root,
    list,
    rowSelector = '[data-sb-list-key]',
    keySourceSelector = '',
    getKey = row => row.dataset.sbListKey,
    range = false,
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
    const allKeys = () => (getAllKeys ? normalizeKeys(getAllKeys()) : rangeKeys());
    const areAllSelected = keys => keys.length > 0 && keys.every(key => key !== null && selected.has(key));
    const isSelectToEnd = () => (typeof selectToEnd === 'function' ? Boolean(selectToEnd()) : Boolean(selectToEnd));
    const selectedSnapshot = () => [...selected];

    function tailKeysFrom(key) {
        const normalized = normalizeKey(key);
        if (normalized === null) {
            return null;
        }
        const ordered = rangeKeys();
        const index = ordered.indexOf(normalized);
        if (index < 0) {
            return new Set([normalized]);
        }
        return new Set(ordered.slice(index).filter(item => item !== null));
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
        }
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
            searchOpen: Boolean(search?.isOpen),
            searchQuery: search?.query ?? '',
            focus: originalFocus instanceof HTMLElement ? originalFocus : null,
            managed: managed.map(node => ({ node, hidden: node.hidden })),
        };
        search?.close();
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
        for (const button of actionBar.querySelectorAll('.sb-selection-action')) {
            button.disabled = selected.size === 0;
        }
        applyDecorations();
    }

    function updateSelection(next) {
        const changed = next.size !== selected.size || [...next].some(key => !selected.has(key));
        selected = next;
        render();
        if (changed) {
            emitChange();
        }
    }

    function enter(initialKey = null, trigger = null) {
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
        const normalized = normalizeKey(initialKey);
        anchorKey = normalized;
        if (normalized !== null) {
            selected = activeSelectToEnd ? (tailKeysFrom(normalized) ?? new Set([normalized])) : new Set([normalized]);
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
        parts?.cancel.focus({ preventScroll: true });
    }

    function exit({ restoreFocus = true, notify = true } = {}) {
        if (!active) {
            return;
        }
        stopLongPress();
        suppressNextClick = false;
        const hadSelection = selected.size > 0;
        active = false;
        activeSelectToEnd = false;
        root.dataset.selectionMode = 'false';
        for (const row of rows()) {
            row.classList.remove('is-selection-selected');
            removeCheck(row);
        }
        if (standaloneHeader) standaloneHeader.hidden = true;
        actionBar.hidden = true;
        if (headerState) {
            const { slots, title: savedTitle, titleHidden, headerHidden, searchOpen, searchQuery, managed, focus } = headerState;
            parts?.cancel.remove();
            parts?.selectAll.remove();
            for (const { node, hidden } of managed) node.hidden = hidden;
            slots.titleNode.textContent = savedTitle;
            slots.titleNode.classList.remove('sb-dialog__selection-title');
            slots.titleNode.hidden = titleHidden;
            slots.header.hidden = headerHidden;
            slots.header.classList.remove('is-selection-mode');
            if (searchOpen) {
                slots.search?.open();
                slots.search?.setQuery(searchQuery);
            }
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
        updateSelection(new Set(normalizeKeys(keys)));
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
        const orderedKeys = range && extendRange ? rangeKeys() : [];
        const anchorIndex = anchorKey === null ? -1 : orderedKeys.indexOf(anchorKey);
        const targetIndex = key === null ? -1 : orderedKeys.indexOf(key);
        if (anchorIndex < 0 || targetIndex < 0) {
            toggle(key);
            if (range && key !== null) anchorKey = key;
            return;
        }
        const next = new Set(selected);
        const selectRange = selected.has(anchorKey);
        for (const rangeKey of orderedKeys.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1)) {
            if (rangeKey === null) continue;
            if (selectRange) next.add(rangeKey);
            else next.delete(rangeKey);
        }
        updateSelection(next);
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
        render();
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

    function handlePointerDown(event) {
        suppressNextClick = false;
        // A pointer press after the Menu key means that the next `contextmenu` event is the pointer's, so the key window is over.
        lastMenuKeyAt = -Infinity;
        if (event.pointerType === 'touch') {
            lastTouchAt = Date.now();
        }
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

    function handleClick(event) {
        if (!active) {
            return;
        }
        const row = rowFrom(event.target);
        if (!row) {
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

    function handleKeydown(event) {
        if (!active || event.isComposing) {
            return;
        }
        const row = rowFrom(event.target);
        const fromRow = row && (event.target === row
            || event.target.matches?.('.sb-selection-check')
            || (keySourceSelector && event.target.closest?.(keySourceSelector)));
        if (!fromRow || ![' ', 'Enter'].includes(event.key)
            || event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && !range)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        toggleRow(row, event.shiftKey);
    }

    // A touch long press can end with a `contextmenu` event, and a menu key press can be followed by one. Both have been answered already.
    const TOUCH_CONTEXTMENU_MS = 1500;
    const KEY_CONTEXTMENU_MS = 400;
    const TEXT_ENTRY_SELECTOR = 'textarea, select, [contenteditable=""], [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="color"])';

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

    function handleRootKeydown(event) {
        if (!active || event.isComposing || event.defaultPrevented) {
            return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
            const target = event.target;
            if (!(target instanceof Element) || target.closest('input:not(.sb-selection-check), textarea, select, [contenteditable="true"]')
                || ![list, standaloneHeader, headerState?.slots.header, actionBar].some(region => region?.contains(target))) return;
            event.preventDefault();
            event.stopPropagation();
            selectAll();
            return;
        }
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        exit();
    }

    list.addEventListener('pointerdown', handlePointerDown);
    list.addEventListener('click', handleClick, true);
    list.addEventListener('keydown', handleMenuKey, true);
    list.addEventListener('keydown', handleKeydown, true);
    list.addEventListener('contextmenu', handleContextMenu);
    root.addEventListener('keydown', handleRootKeydown, true);

    return {
        enter,
        exit,
        toggle,
        select,
        clear,
        selectAll,
        menuItem(row) {
            if (active || !canEnter()) return null;
            return { label: t`Select`, icon: 'fa-solid fa-check-double', onSelect: () => enter(keyFromRow(row), row) };
        },
        get isActive() { return active; },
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
            list.removeEventListener('keydown', handleKeydown, true);
            list.removeEventListener('contextmenu', handleContextMenu);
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
