/**
 * Shared list-row helpers for List→Editor sidebars (boxed-list rows).
 *
 * - reconcileRows: keyed DOM reconciliation; rows are rebuilt only when their signature changes.
 * - bindListKeyboard: delegated click/keyboard handling (open, rename, move, arrow navigation).
 * - bindSortable: idempotent jQuery UI sortable wrapper that can be disabled while filtering.
 *
 * Consumers own row markup. Every row must carry `data-sb-list-key` (set by reconcileRows).
 */

import { bindListFocus } from './list-focus.js';

const rowEntries = new WeakMap();
const sortables = new WeakMap();

const MOVE_DIRECTIONS = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity };
const DEFAULT_ROW_SELECTOR = '[data-sb-list-key]';
const DEFAULT_IGNORE = 'button, input, select, textarea, a, [role="switch"], [role="button"]';

/**
 * Returns the entry a reconciled row was last rendered from.
 * @param {Element|null} row
 * @returns {unknown}
 */
export function rowEntry(row) {
    return row ? rowEntries.get(row) : undefined;
}

/**
 * Keyed reconciliation of `entries` into `container`.
 *
 * Rows are reused while `signature(entry)` is unchanged and replaced when it differs. `update`
 * runs on every row each pass for cheap state (selection, switch state, counts). Rows are
 * reordered with the minimum number of moves and removed when their key disappears.
 *
 * @template T
 * @param {object} options
 * @param {HTMLElement} options.container
 * @param {Map<string, { row: HTMLElement, signature: string }>} options.cache Per-container row cache.
 * @param {T[]} options.entries
 * @param {(entry: T) => string|number} options.key
 * @param {(entry: T) => string} [options.signature] Defaults to JSON of the entry.
 * @param {(entry: T) => HTMLElement} options.create
 * @param {(row: HTMLElement, entry: T) => void} [options.update]
 * @returns {Set<string>} Keys rendered in this pass.
 */
export function reconcileRows({ container, cache, entries, key, signature = entry => JSON.stringify(entry), create, update = null }) {
    const keys = new Set();
    let cursor = container.firstElementChild;
    for (const entry of entries) {
        const id = String(key(entry));
        keys.add(id);
        const nextSignature = signature(entry);
        let cached = cache.get(id);
        if (!cached || cached.signature !== nextSignature) {
            const row = create(entry);
            row.dataset.sbListKey = id;
            if (cached) {
                if (cursor === cached.row) cursor = cached.row.nextElementSibling;
                cached.row.replaceWith(row);
            }
            cached = { row, signature: nextSignature };
            cache.set(id, cached);
        }
        const row = cached.row;
        rowEntries.set(row, entry);
        update?.(row, entry);
        if (row === cursor) cursor = cursor.nextElementSibling;
        else if (row.nextElementSibling !== cursor || row.parentElement !== container) container.insertBefore(row, cursor);
    }
    for (const [id, cached] of cache) {
        if (keys.has(id)) continue;
        cached.row.remove();
        cache.delete(id);
    }
    return keys;
}

/**
 * Delegated row interactions on a list container, following GTK list conventions.
 *
 * - Click on a row (not on a nested control) or Enter/Space on a focused row → `onOpen`.
 * - F2 → `onRename`. Alt+ArrowUp/Down → `onMove(row, -1|1)`; Alt+Home/End → `onMove(row, -Infinity|Infinity)`, which the
 *   list reads as "to the first" or "to the last place" of the whole list, not only of the rows on the page.
 * - The list is one Tab stop, and the arrow keys, Home, End, Page Up and Page Down move focus between rows
 *   (`list-focus.js`; `navigate: false` disables both).
 *
 * Callbacks return `false` to decline (the event is then left alone).
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {string} [options.rowSelector]
 * @param {string} [options.ignoreSelector] Click targets that never open the row.
 * @param {string} [options.keySourceSelector] Descendants (besides the row itself) whose keys act on the row, e.g. a drag grip.
 * @param {(row: HTMLElement, event: Event) => unknown} [options.onOpen]
 * @param {(row: HTMLElement, event: Event) => unknown} [options.onRename]
 * @param {(row: HTMLElement, direction: -1|1|typeof Infinity|typeof -Infinity, event: Event) => unknown} [options.onMove]
 * @param {boolean} [options.navigate=true]
 * @param {() => HTMLElement[]} [options.trailingStops] Controls after the last row that Down reaches, such as Show More.
 * @param {boolean} [options.singleTabStop=true] False leaves every row in the Tab order, for a short list inside an editor.
 * @returns {() => void} Unbind.
 */
export function bindListKeyboard(container, {
    rowSelector = DEFAULT_ROW_SELECTOR,
    ignoreSelector = DEFAULT_IGNORE,
    keySourceSelector = '',
    onOpen = null,
    onRename = null,
    onMove = null,
    navigate = true,
    trailingStops = undefined,
    singleTabStop = true,
} = {}) {
    const rowFrom = target => target instanceof Element ? target.closest(rowSelector) : null;
    const focus = navigate ? bindListFocus(container, { rowSelector, keySourceSelector, trailingStops, singleTabStop }) : null;

    const onClick = event => {
        const row = rowFrom(event.target);
        if (!row || !container.contains(row) || !onOpen) return;
        const control = event.target.closest(ignoreSelector);
        if (control && control !== row && row.contains(control)) return;
        if (keySourceSelector && event.target.closest(keySourceSelector)) return;
        void onOpen(row, event);
    };

    const onKeydown = event => {
        if (event.isComposing) return;
        const row = rowFrom(event.target);
        if (!row || !container.contains(row)) return;
        const fromRow = event.target === row || (keySourceSelector && event.target.closest(keySourceSelector));
        if (!fromRow) return;
        const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
        if ((event.key === 'Enter' || event.key === ' ') && plain && onOpen) {
            if (onOpen(row, event) === false) return;
            event.preventDefault();
            return;
        }
        if (event.key === 'F2' && plain && onRename) {
            if (onRename(row, event) === false) return;
            event.preventDefault();
            return;
        }
        if (event.altKey && !event.ctrlKey && !event.metaKey && onMove && Object.hasOwn(MOVE_DIRECTIONS, event.key)) {
            if (onMove(row, MOVE_DIRECTIONS[event.key], event) === false) return;
            event.preventDefault();
            event.stopPropagation();
            return;
        }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('keydown', onKeydown);
    return () => {
        focus?.destroy();
        container.removeEventListener('click', onClick);
        container.removeEventListener('keydown', onKeydown);
    };
}

/**
 * Swallows the click that follows the mouseup of the drag that is running, so that a drop only reorders.
 *
 * The browser sends that click to the nearest common ancestor of the grip and the release point, which is the dragged row
 * whenever the release is on its text, and the row then opens. jQuery UI only suppresses the click when both events hit the same
 * element. Call it when the drag starts: the `stop` event of a sortable can come after the click, because `revert` waits for an
 * animation. The click follows the release in the same task, so the listener goes at the next macrotask. A drag that ends
 * without a release (touch cancel, a lost pointer) arms nothing, so it cannot swallow the click of a later gesture.
 *
 * @param {HTMLElement} box The list whose rows the drag moves.
 */
export function swallowDragEndClick(box) {
    const swallow = event => {
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    const ends = ['mouseup', 'touchend'];
    const aborts = ['touchcancel', 'pointercancel', 'pointerdown'];
    const disarm = () => {
        for (const type of [...ends, ...aborts]) window.removeEventListener(type, onEvent, true);
    };
    const onEvent = event => {
        disarm();
        if (!ends.includes(event.type)) return;
        box.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => box.removeEventListener('click', swallow, { capture: true }), 0);
    };
    for (const type of [...ends, ...aborts]) window.addEventListener(type, onEvent, true);
}

/**
 * Binds jQuery UI sortable once per box and returns a controller.
 * Requires `$.fn.sortable`; returns null when it is unavailable.
 * A drop only reorders: the click that ends the drag opens no row (`swallowDragEndClick`).
 *
 * @param {HTMLElement} box
 * @param {object} options
 * @param {string} options.handle
 * @param {string} options.items
 * @param {boolean} [options.disabled]
 * @param {() => boolean} [options.touch] Adds a short delay on touch layouts so scrolling still works.
 * @param {(event: unknown, ui: unknown) => void} [options.start]
 * @param {(event: unknown, ui: unknown) => void} options.update
 * @param {() => void} [options.stop]
 * @returns {{ setDisabled: (disabled: boolean) => void, destroy: () => void }|null}
 */
export function bindSortable(box, { handle, items, disabled = false, touch = null, start = null, update, stop = null }) {
    const existing = sortables.get(box);
    if (existing) {
        existing.setDisabled(disabled);
        return existing;
    }
    const jq = globalThis.$;
    if (!jq?.fn?.sortable) return null;
    jq(box).sortable({
        handle,
        items,
        axis: 'y',
        delay: touch?.() ? 30 : 0,
        distance: 4,
        cancel: 'input,textarea,button,select,option',
        disabled,
        start: (event, ui) => {
            swallowDragEndClick(box);
            start?.(event, ui);
        },
        update,
        stop: () => stop?.(),
    });
    let current = disabled;
    const controller = {
        // Sortable refreshes items and positions on drag start; toggling only on change avoids a forced layout.
        setDisabled(next) {
            if (current === Boolean(next)) return;
            current = Boolean(next);
            jq(box).sortable('option', 'disabled', current);
        },
        destroy() {
            sortables.delete(box);
            if (box.classList.contains('ui-sortable')) jq(box).sortable('destroy');
        },
    };
    sortables.set(box, controller);
    return controller;
}

const ROW_COUNTS = Object.freeze([25, 50, 100, 250]);
const DEFAULT_ROW_COUNT = 50;

/**
 * How many rows a list shows at first, and how many Show More adds. The saved sizes belong to SillyTavern's pagers, which
 * also offer 5 and 10: those read as the smallest choice here, because no pager is left that could raise them.
 * @param {string|null|undefined} saved The value in the account storage.
 * @returns {number}
 */
export function readListRowCount(saved) {
    const count = Number(saved);
    if (!Number.isInteger(count) || count < 1) return DEFAULT_ROW_COUNT;
    return Math.max(ROW_COUNTS[0], count);
}

/**
 * The menu items that choose how many rows a list shows. A saved size from SillyTavern that is not among them stays selectable.
 * @param {number} current
 * @param {(count: number) => void} onChoose
 * @returns {import('../sillybunny-action-menu.js').ActionMenuItem[]}
 */
export function createRowCountItems(current, onChoose) {
    return [...new Set([...ROW_COUNTS, current])].sort((left, right) => left - right).map(count => ({
        label: String(count), icon: 'fa-solid fa-list-ol', kind: 'radio', checked: count === current, onSelect: () => onChoose(count),
    }));
}

/**
 * Clears WebKit's stale `content-visibility: auto` layout state when a rows container switches between flex list and grid.
 * @param {HTMLElement} container
 */
export function resetRowContainment(container) {
    if (!container?.isConnected) return;
    const rows = [...container.children].filter(child => child instanceof HTMLElement);
    if (!rows.length) return;
    for (const row of rows) row.style.setProperty('content-visibility', 'visible');
    void container.offsetHeight;
    for (const row of rows) row.style.removeProperty('content-visibility');
}
