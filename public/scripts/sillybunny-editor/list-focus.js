/**
 * Keyboard focus for a long list of rows, as GTK's `GTK_LIST_TAB_ITEM` (libadwaita's `AdwSidebar`).
 *
 * - One Tab stop per list: the current row has `tabindex="0"`, the other rows and every control inside them `-1`. Tab enters
 *   the list on its current row, passes through that row's own controls, and leaves the list.
 * - Up and Down move focus to the previous or next row, Home and End to the first and last, Page Up and Page Down by a page.
 *   In a flow layout (a grid of cards) Left and Right move between cards and Up and Down by a line of cards.
 * - Hidden, `inert` and `aria-disabled` rows are skipped. A current row that stops being navigable gives its stop to the
 *   first row that is.
 * - A trailing stop (the Show More button) follows the last row for Down. Pressing it from the keyboard moves focus to the
 *   first row that the press added.
 *
 * Shift with Up, Down, Home, End, Page Up or Page Down moves focus the same way, so that selection mode can extend a range on the
 * move. Alt with an arrow key is left to the caller's reordering, and a row's own keys (Enter, Space, F2) are not handled here.
 *
 * `bindRovingFocus` below gives the same one-Tab-stop behaviour to a short group of controls (a tab list, a filter group). It
 * lives in this module because both load at startup and each module is a startup request.
 */

const CONTROL_SELECTOR = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable=""], [contenteditable="true"], [tabindex]';
const GROWTH_WINDOW_MS = 5000;
const SAME_LINE_TOLERANCE_PX = 2;

/** Shift with these keys moves focus as the key alone does. A list with selection mode reads the move as a range (`selection-mode.js`). */
const SHIFT_MOVE_KEYS = Object.freeze(['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

const originalTabindex = new WeakMap();

function isRendered(element) {
    if (element.closest('[hidden], [inert]')) return false;
    // A document with no layout at all (a DOM that unit tests build) has no boxes to ask, so only the attributes decide.
    return element.getClientRects().length > 0 || element.ownerDocument.documentElement.getClientRects().length === 0;
}

function defaultIsSelected(row) {
    return row.getAttribute('aria-current') === 'true' || row.classList.contains('is-selected');
}

function setTabindex(element, value) {
    if (element.getAttribute('tabindex') !== value) element.setAttribute('tabindex', value);
}

/** The scroll box that bounds a page of rows: the nearest vertical scroller, else the viewport. */
function pageHeightOf(element) {
    for (let node = element.parentElement; node; node = node.parentElement) {
        const { overflowY } = getComputedStyle(node);
        if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node.clientHeight;
    }
    return window.innerHeight;
}

/**
 * @param {HTMLElement} container The element that holds the rows (rows may be nested in groups inside it).
 * @param {object} options
 * @param {string} options.rowSelector Selects the rows inside `container`.
 * @param {string} [options.keySourceSelector] Row descendants (a drag grip) whose arrow keys move focus like the row's own.
 * @param {() => HTMLElement[]} [options.trailingStops] Controls after the last row, reached by Down from it, such as Show More.
 * @param {boolean} [options.singleTabStop] False keeps every row in the Tab order and only adds the arrow keys; for a short list.
 * @param {(row: HTMLElement) => boolean} [options.isSelected] The selected row holds the Tab stop until focus has been in the list.
 * @param {(row: HTMLElement) => boolean} [options.isSkipped] A row that the page keeps laid out but has filtered out (the icon picker marks them `hidden`); arrow keys and the Tab stop pass it by.
 * @returns {{ sync: () => void, focusRow: (row: HTMLElement) => void, destroy: () => void }}
 */
export function bindListFocus(container, { rowSelector, keySourceSelector = '', trailingStops = () => [], singleTabStop = true, isSelected = defaultIsSelected, isSkipped = null }) {
    let current = null;
    let currentKey = null;
    let hasHadFocus = false;
    let growth = null;
    let knownRows = new Set();
    let destroyed = false;

    const allRows = () => [...container.querySelectorAll(rowSelector)].filter(row => row instanceof HTMLElement);
    const isNavigable = row => row.isConnected && row.getAttribute('aria-disabled') !== 'true' && !isSkipped?.(row) && isRendered(row);
    const visibleTrailing = () => trailingStops().filter(stop => stop instanceof HTMLElement && !stop.disabled && isRendered(stop));
    const rowOf = target => {
        const row = target instanceof Element ? target.closest(rowSelector) : null;
        return row instanceof HTMLElement && container.contains(row) ? row : null;
    };
    const controlsOf = row => [...row.querySelectorAll(CONTROL_SELECTOR)];
    const ownsTabstop = row => row.hasAttribute('tabindex');

    /** A row that is not focusable itself (it only holds controls) is entered at its first control. */
    function primaryOf(row) {
        if (ownsTabstop(row) || row.matches(CONTROL_SELECTOR)) return row;
        return controlsOf(row).find(control => control.getAttribute('tabindex') !== '-1' || originalTabindex.has(control)) ?? row;
    }

    function settleRow(row, isCurrent) {
        if (ownsTabstop(row)) setTabindex(row, isCurrent ? '0' : '-1');
        for (const control of controlsOf(row)) {
            if (control === row) continue;
            if (isCurrent) {
                if (!originalTabindex.has(control)) continue;
                const original = originalTabindex.get(control);
                originalTabindex.delete(control);
                if (original === null) control.removeAttribute('tabindex');
                else control.setAttribute('tabindex', original);
            } else if (!originalTabindex.has(control) && control.getAttribute('tabindex') !== '-1') {
                originalTabindex.set(control, control.getAttribute('tabindex'));
                control.setAttribute('tabindex', '-1');
            }
        }
    }

    function chooseCurrent(rows) {
        if (current && rows.includes(current) && isNavigable(current)) return current;
        const remembered = currentKey === null ? null : rows.find(row => row.dataset.sbListKey === currentKey);
        if (remembered && isNavigable(remembered)) return remembered;
        const selected = hasHadFocus ? null : rows.find(row => isSelected(row) && isNavigable(row));
        if (selected) return selected;
        // A list that is not laid out yet has no navigable row; the first row holds the stop until it is.
        return rows.find(isNavigable) ?? rows[0] ?? null;
    }

    function sync() {
        if (destroyed) return;
        const rows = allRows();
        current = chooseCurrent(rows);
        knownRows = new Set(rows);
        if (singleTabStop) for (const row of rows) settleRow(row, row === current);
        observer.takeRecords();
    }

    function remember(row) {
        current = row;
        currentKey = row.dataset.sbListKey ?? null;
        hasHadFocus = true;
        sync();
    }

    function focusRow(row) {
        row.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        remember(row);
        primaryOf(row).focus({ preventScroll: true });
    }

    function onFocusin(event) {
        const row = rowOf(event.target);
        if (!row) return;
        growth = null;
        const from = event.relatedTarget;
        const arrivedBackwards = from instanceof Node && !container.contains(from)
            && Boolean(container.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING);
        const hadStop = hasHadFocus || allRows().some(isSelected);
        if (arrivedBackwards && !hadStop && event.target.matches(':focus-visible')) {
            // Shift+Tab into a list with no remembered or selected row enters on the last row, as GTK does. It lands on the
            // last control of the Tab-stop row first, because that control comes last in the page order.
            const last = allRows().reverse().find(isNavigable);
            if (last && last !== row) {
                focusRow(last);
                return;
            }
        }
        if (row !== current) remember(row);
        else hasHadFocus = true;
    }

    function neighbours(rows, index) {
        const rect = rows[index].getBoundingClientRect();
        const sameLine = other => other && Math.abs(other.getBoundingClientRect().top - rect.top) <= SAME_LINE_TOLERANCE_PX;
        return { rect, flow: sameLine(rows[index + 1]) || sameLine(rows[index - 1]) };
    }

    function lineTarget(rows, index, direction) {
        const from = rows[index].getBoundingClientRect();
        const centre = from.left + from.width / 2;
        let cursor = index + direction;
        while (rows[cursor]) {
            const rect = rows[cursor].getBoundingClientRect();
            if (direction > 0 ? rect.top >= from.bottom - SAME_LINE_TOLERANCE_PX : rect.bottom <= from.top + SAME_LINE_TOLERANCE_PX) break;
            cursor += direction;
        }
        const first = rows[cursor];
        if (!first) return null;
        const lineTop = first.getBoundingClientRect().top;
        let best = first;
        let bestDistance = Infinity;
        for (let candidate = cursor; rows[candidate]; candidate += direction) {
            const rect = rows[candidate].getBoundingClientRect();
            if (Math.abs(rect.top - lineTop) > SAME_LINE_TOLERANCE_PX) break;
            const distance = Math.abs(rect.left + rect.width / 2 - centre);
            if (distance < bestDistance) {
                best = rows[candidate];
                bestDistance = distance;
            }
        }
        return best;
    }

    function pageTarget(rows, index, direction) {
        const from = rows[index].getBoundingClientRect();
        const reach = Math.max(pageHeightOf(rows[index]) - from.height, from.height);
        let target = index;
        for (let cursor = index + direction; rows[cursor]; cursor += direction) {
            if (Math.abs(rows[cursor].getBoundingClientRect().top - from.top) > reach) break;
            target = cursor;
        }
        if (target === index && rows[index + direction]) target = index + direction;
        return rows[target];
    }

    function moveTarget(key, row) {
        const rows = allRows().filter(isNavigable);
        const index = rows.indexOf(row);
        if (index < 0) return undefined;
        const { flow } = neighbours(rows, index);
        if (key === 'Home') return rows[0];
        if (key === 'End') return rows.at(-1);
        if (key === 'PageUp' || key === 'PageDown') return pageTarget(rows, index, key === 'PageUp' ? -1 : 1);
        if (key === 'ArrowLeft' || key === 'ArrowRight') return flow ? rows[index + (key === 'ArrowLeft' ? -1 : 1)] ?? null : undefined;
        const direction = key === 'ArrowUp' ? -1 : 1;
        if (flow) {
            const target = lineTarget(rows, index, direction);
            if (target || direction < 0) return target;
        } else if (rows[index + direction]) {
            return rows[index + direction];
        }
        return direction > 0 ? visibleTrailing()[0] ?? null : null;
    }

    function onKeydown(event) {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && !SHIFT_MOVE_KEYS.includes(event.key))) return;
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
        const row = rowOf(event.target);
        if (!row) return;
        const fromRow = event.target === primaryOf(row) || (keySourceSelector && event.target.closest(keySourceSelector));
        if (!fromRow) return;
        const target = moveTarget(event.key, row);
        if (target === undefined) return;
        event.preventDefault();
        if (!target || target === row) return;
        if (target.matches(rowSelector)) focusRow(target);
        else target.focus();
    }

    function onTrailingKeydown(event) {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && !SHIFT_MOVE_KEYS.includes(event.key))) return;
        if (event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
        const last = allRows().reverse().find(isNavigable);
        if (!last) return;
        event.preventDefault();
        focusRow(last);
    }

    function onTrailingClick(event) {
        // A click with no pointer behind it (detail 0) comes from Enter or Space on the focused button.
        if (event.detail !== 0) return;
        // The rows of the last pass, because the press may have added rows before this listener runs.
        growth = { rows: knownRows, until: Date.now() + GROWTH_WINDOW_MS };
    }

    function focusGrowth() {
        if (!growth) return;
        if (Date.now() > growth.until) {
            growth = null;
            return;
        }
        const { rows } = growth;
        const added = allRows().find(row => !rows.has(row) && isNavigable(row));
        if (!added) return;
        growth = null;
        focusRow(added);
    }

    const bound = new Set();
    function bindTrailing() {
        for (const stop of trailingStops()) {
            if (!(stop instanceof HTMLElement) || bound.has(stop)) continue;
            bound.add(stop);
            stop.addEventListener('keydown', onTrailingKeydown);
            stop.addEventListener('click', onTrailingClick);
        }
    }

    const observer = new MutationObserver(() => {
        bindTrailing();
        sync();
        focusGrowth();
    });
    observer.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: isSkipped ? ['hidden', 'inert', 'aria-disabled', 'aria-current', 'tabindex', 'class'] : ['hidden', 'inert', 'aria-disabled', 'aria-current', 'tabindex'],
    });
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        if (!current || !isNavigable(current)) sync();
    }) : null;
    resizeObserver?.observe(container);
    container.addEventListener('keydown', onKeydown);
    container.addEventListener('focusin', onFocusin);
    bindTrailing();
    sync();

    return {
        sync,
        focusRow,
        destroy() {
            destroyed = true;
            observer.disconnect();
            resizeObserver?.disconnect();
            container.removeEventListener('keydown', onKeydown);
            container.removeEventListener('focusin', onFocusin);
            // A list can outlive its binding (the message rows while selection mode ends), so the controls get their own tabindex back.
            for (const row of allRows()) {
                for (const control of controlsOf(row)) {
                    if (!originalTabindex.has(control)) continue;
                    const original = originalTabindex.get(control);
                    originalTabindex.delete(control);
                    if (original === null) control.removeAttribute('tabindex');
                    else control.setAttribute('tabindex', original);
                }
            }
            for (const stop of bound) {
                stop.removeEventListener('keydown', onTrailingKeydown);
                stop.removeEventListener('click', onTrailingClick);
            }
            bound.clear();
        },
    };
}

const NEXT_KEYS = Object.freeze({ horizontal: 'ArrowRight', vertical: 'ArrowDown' });
const PREVIOUS_KEYS = Object.freeze({ horizontal: 'ArrowLeft', vertical: 'ArrowUp' });

/**
 * Gives a group of related controls one Tab stop. The current item has `tabindex="0"` and the others `-1`; the arrow keys of the
 * group's axis, Home and End move focus between the items and wrap at the ends. Moving only focuses unless `onMove` selects.
 *
 * An item that the page hides (`hidden`, or `display: none` on the item itself) is skipped. The stops follow the group on their
 * own: a MutationObserver re-reads the items when they are added, hidden or selected.
 *
 * @param {HTMLElement} container The element that holds the items.
 * @param {object} options
 * @param {string} options.itemSelector Selects the items inside `container`.
 * @param {'horizontal'|'vertical'} [options.orientation] The axis of the arrow keys.
 * @param {(item: HTMLElement) => boolean} [options.isSelected] Whether an item is the selected one. It holds the Tab stop when focus is elsewhere.
 * @param {(item: HTMLElement) => void} [options.onMove] Runs after focus moved with a key; a group that selects on arrow keys selects here.
 * @returns {{ sync: () => void, destroy: () => void }}
 */
export function bindRovingFocus(container, { itemSelector, orientation = 'horizontal', isSelected = () => false, onMove = null }) {
    const items = (checkComputed = true) => [...container.querySelectorAll(itemSelector)].filter(item => item instanceof HTMLElement
        && !item.hidden
        && item.style.display !== 'none'
        && !item.classList.contains('displayNone')
        && !item.classList.contains('is-hidden')
        && (!checkComputed || getComputedStyle(item).display !== 'none'));

    function setCurrent(current) {
        for (const item of container.querySelectorAll(itemSelector)) {
            const value = item === current ? '0' : '-1';
            if (item.getAttribute('tabindex') !== value) item.setAttribute('tabindex', value);
        }
    }

    function sync(checkComputed = true) {
        const available = items(checkComputed);
        const focused = available.find(item => item === document.activeElement);
        setCurrent(focused ?? available.find(isSelected) ?? available[0] ?? null);
    }

    let computedFrame = 0;
    function onMutation(records) {
        // Update tabindex synchronously without forcing a full-document style flush via getComputedStyle
        // mid-mutation (e.g. during settings shell switches). If a class changed on an item, reconcile
        // against computed display on the next frame once styles are settled.
        sync(false);
        if (!computedFrame && typeof requestAnimationFrame === 'function'
            && records.some(record => record.type === 'attributes' && record.attributeName === 'class')) {
            computedFrame = requestAnimationFrame(() => {
                computedFrame = 0;
                if (container.isConnected && !container.closest('[hidden]')) sync(true);
            });
        }
    }

    function onKeydown(event) {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const from = event.target instanceof Element ? event.target.closest(itemSelector) : null;
        if (!from || !container.contains(from)) return;
        const available = items(true);
        const index = available.indexOf(from);
        if (index < 0) return;
        let target = null;
        if (event.key === NEXT_KEYS[orientation]) target = available[(index + 1) % available.length];
        else if (event.key === PREVIOUS_KEYS[orientation]) target = available[(index - 1 + available.length) % available.length];
        else if (event.key === 'Home') target = available[0];
        else if (event.key === 'End') target = available.at(-1);
        if (!target) return;
        event.preventDefault();
        setCurrent(target);
        target.focus({ preventScroll: false });
        if (target !== from) onMove?.(target);
    }

    function onFocusin(event) {
        const item = event.target instanceof Element ? event.target.closest(itemSelector) : null;
        if (item && container.contains(item)) setCurrent(item);
    }

    container.addEventListener('keydown', onKeydown);
    container.addEventListener('focusin', onFocusin);
    const observer = new MutationObserver(onMutation);
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-selected', 'aria-pressed'] });
    sync(false);

    return {
        sync: () => sync(true),
        destroy() {
            if (computedFrame) cancelAnimationFrame(computedFrame);
            computedFrame = 0;
            observer.disconnect();
            container.removeEventListener('keydown', onKeydown);
            container.removeEventListener('focusin', onFocusin);
        },
    };
}

/*
 * Chat transcripts: one Tab stop for the whole message list.
 *
 * `bindListFocus` re-reads every row on each mutation of its subtree, which a streaming chat of hundreds of messages would
 * pay on every token, and its entry rule (the first row) fits a list that starts at the top. A transcript is anchored at its
 * end and is rewritten while it is read, so it has its own binder with the same keys and the same one-stop rule
 * (`DESIGN.md`, Chat Transcript). It watches added nodes and `tabindex` changes only.
 */

const TRANSCRIPT_SCROLL_STEP_PX = 72;
const TRANSCRIPT_PAGE_FRACTION = 0.9;
const TRANSCRIPT_MOVE_KEYS = ['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
const SHOW_MORE_QUIET_MS = 150;
const SHOW_MORE_WAIT_MS = 5000;
const TRANSCRIPT_ID_PREFIX = 'sb-transcript-';

/** The binder of each transcript, so that the pane keys ask it for the current message. */
const transcriptBinders = new WeakMap();
/** Ids come from a counter, so that a message that is deleted or added never takes the id of another. */
let transcriptIdSeq = 0;

/**
 * The message that Tab enters in a transcript: the one being edited, else the current one.
 * @param {HTMLElement|null} container
 * @returns {HTMLElement|null}
 */
export function transcriptCurrent(container) {
    return container ? (transcriptBinders.get(container)?.current() ?? null) : null;
}

const isShown = element => element.isConnected && isRendered(element);
/** Read through the page's global, so that the transcript does not import the side panel module at startup. */
const escapeIsTaken = () => globalThis.SillyBunnySidePanels?.hasEscapeSurface?.() === true;
/** A key that makes text: a character other than Space, or the start of an input method's composition (keyCode 229). */
const isTypingKey = event => event.keyCode === 229 || (event.key.length === 1 && event.key !== ' ');
const typesText = element => element instanceof HTMLElement && (element.isContentEditable || element.matches('textarea, input:not([type="radio"], [type="checkbox"], [type="button"], [type="submit"]), select'));

/** The nearest ancestor that scrolls vertically, else the document. */
function scrollerOfTranscript(container) {
    for (let node = container; node; node = node.parentElement) {
        const { overflowY } = getComputedStyle(node);
        if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
    }
    return document.scrollingElement;
}

/**
 * Makes a transcript one Tab stop, the current message, and gives it the keys of a feed.
 *
 * - Tab enters on the message that last had focus while it is on screen, else on the newest message on screen.
 * - Tab walks that message's own controls (links, the reasoning disclosure, its action buttons) and then leaves. The controls
 *   of every other message are not Tab stops. A message that is being edited keeps all its controls as Tab stops.
 * - Up and Down move between messages, Home and End to the first and last, Page Up and Page Down by a page. A message that is
 *   taller than the view scrolls first. At the first and last message the Show More buttons follow.
 * - Enter edits. Left and Right open and close reasoning. Esc on a control inside a message returns to the message. A
 *   printable key moves to the composer. The Menu key and Shift+F10 belong to the message menu of the caller.
 * - The container is a feed and each message an article with a position, a size, a name and a description.
 *
 * @param {HTMLElement} container The element whose children are the messages.
 * @param {object} options
 * @param {string} options.itemSelector Selects a message. A message must be a direct child of `container`.
 * @param {(item: HTMLElement) => boolean} options.isEditing Whether the message has its editor open.
 * @param {(item: HTMLElement) => HTMLElement|null} options.editControl The control that Enter presses, or null when the message cannot be edited. It may be one that the layout hides, as a phone hides the toolbar of Conversation.
 * @param {(item: HTMLElement) => HTMLElement|null} [options.reasoning] The `details` of the message's reasoning.
 * @param {(item: HTMLElement) => HTMLElement|null} options.nameOf The element that names the message.
 * @param {(item: HTMLElement) => HTMLElement|null} options.textOf The element that holds the message text.
 * @param {(item: HTMLElement, index: number) => number} options.position The 1-based place of a message in the whole chat; `index` counts the messages of the list, not the lines between them.
 * @param {() => number} options.total The number of messages in the whole chat, or 0 when the list holds them all.
 * @param {() => HTMLElement|null} options.composer The field that a printable key goes to.
 * @param {string} options.label The accessible name of the transcript.
 * @param {string} [options.role] The role of the container; a container that has a role keeps it when this is left out.
 * @param {() => { older: HTMLElement|null, newer: HTMLElement|null }} [options.edgeButtons] The Show More buttons of a transcript that loads in windows.
 * @returns {{ destroy: () => void, sync: () => void, current: () => HTMLElement|null }}
 */
export function bindTranscriptFocus(container, {
    itemSelector, isEditing, editControl, reasoning = () => null, nameOf, textOf, position, total, composer, label, role, edgeButtons = () => ({ older: null, newer: null }),
}) {
    const stash = new WeakMap();
    const owns = item => item instanceof HTMLElement && item.parentElement === container;
    const itemOf = target => {
        const item = target instanceof Element ? target.closest(itemSelector) : null;
        return owns(item) ? item : null;
    };
    const inSelectionMode = () => document.getElementById('sheld')?.dataset.selectionMode === 'true';

    /** The messages in order. Read again only after a message was added or removed. */
    let cache = null;
    const allItems = () => (cache ??= [...container.querySelectorAll(':scope > *')].filter(child => child.matches(itemSelector)));
    const shownAround = (all, from, direction) => {
        for (let index = from; index >= 0 && index < all.length; index += direction) {
            if (isShown(all[index])) return all[index];
        }
        return null;
    };

    let current = null;
    let lastFocused = null;
    let lastIndex = 0;
    let editingItem = null;
    let showMorePress = null;
    let labelFrame = 0;
    let viewportFrame = 0;
    let resettle = false;
    // Whether the last input was a key: a script that moves focus back to a message shows its ring after a key and not after a tap.
    let keyMode = false;
    let editByKey = false;
    // Whether focus is inside the transcript, so that a message that goes away hands focus on only when it held it.
    let focusInside = false;

    /* ---------- Tab order ---------- */

    function setTab(control, value) {
        if (!stash.has(control)) stash.set(control, control.getAttribute('tabindex'));
        if (control.getAttribute('tabindex') !== value) control.setAttribute('tabindex', value);
    }

    function restoreTab(control) {
        if (!stash.has(control)) return;
        const original = stash.get(control);
        stash.delete(control);
        if (original === null) control.removeAttribute('tabindex');
        else control.setAttribute('tabindex', original);
    }

    const holdsStops = item => item === current || isEditing(item);

    /** The controls of a message are Tab stops while it is the current message or is being edited, and not otherwise. */
    function settleItem(item) {
        const open = holdsStops(item);
        for (const control of item.querySelectorAll(CONTROL_SELECTOR)) {
            if (open) restoreTab(control);
            else if (control.getAttribute('tabindex') !== '-1') setTab(control, '-1');
        }
        item.setAttribute('tabindex', item === current && !isEditing(item) ? '0' : '-1');
    }

    function setCurrent(item) {
        if (current === item) return;
        const previous = current;
        current = item;
        if (previous?.isConnected) settleItem(previous);
        if (current) settleItem(current);
    }

    /* ---------- The current message ---------- */

    function viewportEdges() {
        const scroller = scrollerOfTranscript(container);
        const rect = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
        return { top: Math.max(rect.top, 0), bottom: Math.min(rect.bottom, window.innerHeight) };
    }

    /** The index of the last message that begins above the bottom edge: messages are in order, so a bisection finds it. */
    function lastIndexAbove(all, edge) {
        let low = 0;
        let high = all.length - 1;
        let found = -1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            if (all[middle].getBoundingClientRect().top < edge) {
                found = middle;
                low = middle + 1;
            } else {
                high = middle - 1;
            }
        }
        return found;
    }

    /** The message that Tab enters: the one last focused while it is on screen, else the newest one on screen. */
    function chooseCurrent() {
        const all = allItems();
        if (!all.length) return null;
        const { top, bottom } = viewportEdges();
        const onScreen = item => {
            const rect = item.getBoundingClientRect();
            return rect.bottom > top && rect.top < bottom;
        };
        if (lastFocused && lastFocused.isConnected && onScreen(lastFocused)) return lastFocused;
        const floor = lastIndexAbove(all, top) - 1;
        for (let index = lastIndexAbove(all, bottom); index >= 0 && index > floor; index--) {
            if (isShown(all[index]) && onScreen(all[index])) return all[index];
        }
        return shownAround(all, all.length - 1, -1);
    }

    function syncCurrent() {
        viewportFrame = 0;
        if (inSelectionMode() || container.contains(document.activeElement)) return;
        setCurrent(chooseCurrent());
    }

    const scheduleViewportSync = () => {
        if (!viewportFrame) viewportFrame = requestAnimationFrame(syncCurrent);
    };

    /* ---------- Roles and names ---------- */

    function labelAll() {
        labelFrame = 0;
        if (inSelectionMode()) return;
        const all = allItems();
        const names = all.map(nameOf);
        const size = total() || names.filter(Boolean).length;
        if (role && container.getAttribute('role') !== role) container.setAttribute('role', role);
        if (!container.hasAttribute('aria-label')) container.setAttribute('aria-label', label);
        // Firefox makes a box that scrolls a Tab stop of its own, which would stand before the current message.
        if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
        let messageIndex = 0;
        all.forEach((item, index) => {
            const name = names[index];
            const text = textOf(item);
            // A line between messages ("You pinned a message.") has no sender: it is a group named by its own text, not a message, and it has no place.
            const isMessage = Boolean(name);
            const values = isMessage ? { role: 'article', 'aria-posinset': String(position(item, messageIndex++)), 'aria-setsize': String(size) } : { role: 'group' };
            for (const [attribute, value] of Object.entries(values)) {
                if (item.getAttribute(attribute) !== value) item.setAttribute(attribute, value);
            }
            const namer = name ?? text;
            if (namer) {
                ensureId(namer, 'name');
                if (item.getAttribute('aria-labelledby') !== namer.id) item.setAttribute('aria-labelledby', namer.id);
            }
            if (isMessage && text) {
                ensureId(text, 'text');
                if (item.getAttribute('aria-describedby') !== text.id) item.setAttribute('aria-describedby', text.id);
            }
            if (resettle || !item.hasAttribute('tabindex')) settleItem(item);
        });
        resettle = false;
        if (!current || !current.isConnected || !all.includes(current)) setCurrent(chooseCurrent());
        // Messages that arrive after the first pass (a chat that draws over several frames) change which one is the newest on screen,
        // and a chat that fits the view sends no scroll event to say so.
        else syncCurrent();
    }

    /** An element that has no id, or that shares one of ours with a copy of itself, gets a new one. */
    function ensureId(element, kind) {
        if (element.id && !(element.id.startsWith(TRANSCRIPT_ID_PREFIX) && document.getElementById(element.id) !== element)) return;
        element.id = `${TRANSCRIPT_ID_PREFIX}${kind}-${++transcriptIdSeq}`;
    }

    const scheduleLabel = () => {
        if (!labelFrame) labelFrame = requestAnimationFrame(labelAll);
    };

    /* ---------- Moving ---------- */

    function focusItem(item, direction) {
        setCurrent(item);
        item.focus({ preventScroll: true });
        const { top, bottom } = viewportEdges();
        const tall = item.getBoundingClientRect().height > bottom - top;
        item.scrollIntoView({ block: tall ? (direction < 0 ? 'end' : 'start') : 'nearest', behavior: 'instant' });
    }

    /** A message taller than the view is read by scrolling, as a page is; focus moves on once its edge is in view. */
    function scrollFirst(item, key) {
        const { top, bottom } = viewportEdges();
        const rect = item.getBoundingClientRect();
        if (rect.height <= bottom - top) return false;
        const scroller = scrollerOfTranscript(container);
        const page = key === 'PageUp' || key === 'PageDown';
        if (key === 'ArrowDown' || key === 'PageDown') {
            if (rect.bottom <= bottom + 2) return false;
            scroller.scrollTop += page ? (bottom - top) * TRANSCRIPT_PAGE_FRACTION : TRANSCRIPT_SCROLL_STEP_PX;
            return true;
        }
        if (rect.top >= top - 2) return false;
        scroller.scrollTop -= page ? (bottom - top) * TRANSCRIPT_PAGE_FRACTION : TRANSCRIPT_SCROLL_STEP_PX;
        return true;
    }

    function pageTarget(all, index, direction) {
        const { top, bottom } = viewportEdges();
        const from = all[index].getBoundingClientRect();
        const reach = Math.max(bottom - top - from.height, 1);
        let target = index;
        for (let cursor = index + direction; all[cursor]; cursor += direction) {
            if (Math.abs(all[cursor].getBoundingClientRect().top - from.top) > reach) break;
            if (isShown(all[cursor])) target = cursor;
        }
        return target === index ? shownAround(all, index + direction, direction) : all[target];
    }

    /** The Show More buttons are bare elements that no key reaches, so the transcript gives them focus and a press. */
    function edgeButton(which) {
        const button = edgeButtons()[which];
        if (!button || !isShown(button)) return null;
        if (!button.hasAttribute('tabindex')) button.setAttribute('tabindex', '-1');
        return button;
    }

    function pressShowMore(button, which) {
        if (which === 'older') {
            showMorePress = { first: shownAround(allItems(), 0, 1), until: Date.now() + SHOW_MORE_WAIT_MS, timer: 0 };
        }
        // The two buttons answer mouseup and touchend only (script.js), so a key presses them the way a click's release does.
        button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
    }

    /**
     * Older messages arrive in batches, so focus moves once the list has been quiet for a moment: to the message above the old first one.
     * The load marks the button busy until its last batch is in, and a slow frame can leave the list quiet between two batches, so a
     * quiet list with a busy button is not the end of the load.
     */
    function focusAfterShowMore() {
        if (!showMorePress) return;
        if (Date.now() > showMorePress.until) {
            showMorePress = null;
            return;
        }
        clearTimeout(showMorePress.timer);
        showMorePress.timer = setTimeout(() => {
            const press = showMorePress;
            if (!press) return;
            if (edgeButtons().older?.getAttribute('aria-busy') === 'true' && Date.now() <= press.until) {
                focusAfterShowMore();
                return;
            }
            showMorePress = null;
            const all = allItems();
            const index = all.indexOf(press.first);
            if (index > 0) focusItem(shownAround(all, index - 1, -1) ?? all[index - 1], -1);
        }, SHOW_MORE_QUIET_MS);
    }

    function onEdgeKeydown(event, which) {
        const target = event.target;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            pressShowMore(target, which);
            return;
        }
        const all = allItems();
        if (which === 'older' && event.key === 'ArrowDown') {
            const first = shownAround(all, 0, 1);
            if (first) {
                event.preventDefault();
                focusItem(first, 1);
            }
        } else if (which === 'newer' && event.key === 'ArrowUp') {
            const last = shownAround(all, all.length - 1, -1);
            if (last) {
                event.preventDefault();
                focusItem(last, -1);
            }
        }
    }

    function moveFrom(item, key) {
        const all = allItems();
        const index = all.indexOf(item);
        if (index < 0) return;
        if (key !== 'Home' && key !== 'End' && scrollFirst(item, key)) return;
        let next = null;
        let direction = 1;
        if (key === 'Home') {
            next = shownAround(all, 0, 1);
            direction = -1;
        } else if (key === 'End') {
            next = shownAround(all, all.length - 1, -1);
        } else if (key === 'PageUp') {
            next = pageTarget(all, index, -1);
            direction = -1;
        } else if (key === 'PageDown') {
            next = pageTarget(all, index, 1);
        } else if (key === 'ArrowUp') {
            next = shownAround(all, index - 1, -1);
            direction = -1;
        } else {
            next = shownAround(all, index + 1, 1);
        }
        if (next && next !== item) {
            focusItem(next, direction);
        } else if (key === 'ArrowUp' || key === 'PageUp') {
            edgeButton('older')?.focus();
        } else if (key === 'ArrowDown' || key === 'PageDown') {
            edgeButton('newer')?.focus();
        }
    }

    function onKeydown(event) {
        if (inSelectionMode() || event.defaultPrevented || event.isComposing) return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const { older, newer } = edgeButtons();
        if (target === older || target === newer) {
            onEdgeKeydown(event, target === older ? 'older' : 'newer');
            return;
        }
        const item = itemOf(target);
        if (!item) return;

        if (target !== item) {
            // Up one level: from a control inside a message to the message. A floating window or a side panel takes no focus when
            // it opens, so while one is shown Escape is its close key first, and this rule would hide the key from the closer.
            if (event.key === 'Escape' && !typesText(target) && !event.altKey && !event.ctrlKey && !isEditing(item) && !escapeIsTaken()) {
                event.preventDefault();
                item.focus({ preventScroll: true });
            }
            return;
        }
        // Shift belongs to the move keys and to Enter, where it means something else; a capital letter or a "?" is a printable key.
        if (event.altKey || event.ctrlKey || event.metaKey || event.getModifierState?.('AltGraph')) return;

        if (!event.shiftKey && TRANSCRIPT_MOVE_KEYS.includes(event.key)) {
            event.preventDefault();
            moveFrom(item, event.key);
        } else if (!event.shiftKey && event.key === 'Enter') {
            const edit = editControl(item);
            if (edit) {
                event.preventDefault();
                edit.click();
            }
        } else if (!event.shiftKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
            // Upstream swipes the last message on these keys when no field has focus, and a swipe past the last one generates a
            // reply. With a message focused they open and close its reasoning, so the swipe handler must not also run.
            event.stopPropagation();
            const details = reasoning(item);
            if (details && isShown(details)) {
                event.preventDefault();
                // Right opens in left-to-right text and closes in right-to-left text, where it points back.
                const rightToLeft = getComputedStyle(item).direction === 'rtl';
                details.open = (event.key === 'ArrowRight') !== rightToLeft;
            }
        } else if (isTypingKey(event)) {
            const field = composer();
            if (field && isShown(field)) field.focus();
        }
    }

    function onFocusin(event) {
        focusInside = true;
        const item = itemOf(event.target);
        if (!item || inSelectionMode()) return;
        setCurrent(item);
        lastFocused = item;
        lastIndex = allItems().indexOf(item);
        if (isEditing(item)) {
            if (editingItem !== item) editByKey = keyMode;
            editingItem = item;
            settleItem(item);
        }
    }

    function onFocusout(event) {
        const to = event.relatedTarget;
        if (to instanceof Node) {
            if (!container.contains(to)) focusInside = false;
            return;
        }
        // Nothing takes the focus: a blur, a click on the page, or the focused message leaving. A message that left is not connected a moment later.
        const from = event.target;
        setTimeout(() => {
            if (from instanceof Node && from.isConnected && !container.contains(document.activeElement)) focusInside = false;
        });
    }

    /** A message that is removed while it holds the focus hands it to the message that takes its place, and a message that is only moved gets it back. */
    function recoverFocus(removed, index, heldFocus) {
        requestAnimationFrame(() => {
            const active = document.activeElement;
            if (!heldFocus || inSelectionMode() || (active && active !== document.body)) return;
            if (removed.isConnected) {
                if (owns(removed)) removed.focus({ preventScroll: true });
                return;
            }
            const all = allItems();
            if (all.length) focusItem(shownAround(all, Math.min(Math.max(index, 0), all.length - 1), -1) ?? all[0], 1);
        });
    }

    /** A message that leaves edit mode takes its Tab stops back, and the focus that the removed text field left on the page. */
    function checkEdit() {
        if (!editingItem || isEditing(editingItem)) return;
        const done = editingItem;
        const byKey = editByKey;
        editingItem = null;
        if (!done.isConnected) return;
        settleItem(done);
        // After a tap the page keeps the focus where the tap left it: a script that focuses the message shows the ring in Safari.
        if (!byKey) return;
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const active = document.activeElement;
            if (done.isConnected && (!active || active === document.body)) {
                setCurrent(done);
                done.focus({ preventScroll: true });
            }
        }));
    }

    const observer = new MutationObserver((records) => {
        let structural = false;
        for (const record of records) {
            if (record.type === 'attributes') {
                const control = record.target;
                // keyboard.js gives a control tabindex="0" when it is made; a message that holds no stops takes it back at once.
                if (control instanceof HTMLElement && control.getAttribute('tabindex') === '0') {
                    const item = itemOf(control);
                    if (item && control !== item && !holdsStops(item)) setTab(control, '-1');
                }
                continue;
            }
            if (record.target === container) structural = true;
            for (const node of record.removedNodes) {
                if (record.target === container && node === lastFocused) {
                    const place = allItems().indexOf(node);
                    recoverFocus(node, place >= 0 ? place : lastIndex, focusInside);
                }
            }
            for (const node of record.addedNodes) {
                if (!(node instanceof Element)) continue;
                const item = itemOf(node);
                if (node === item) {
                    structural = true;
                } else if (item && !holdsStops(item)) {
                    if (node.matches(CONTROL_SELECTOR)) setTab(node, '-1');
                    for (const control of node.querySelectorAll(CONTROL_SELECTOR)) setTab(control, '-1');
                }
            }
        }
        if (structural) {
            cache = null;
            scheduleLabel();
            focusAfterShowMore();
        }
        checkEdit();
    });
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['tabindex'] });

    const onScroll = (event) => {
        if (!container.isConnected) {
            destroy();
            return;
        }
        if (event.target === document || (event.target instanceof Node && event.target.contains(container))) scheduleViewportSync();
    };
    // A scroll event does not bubble, and the box that scrolls is known only once the chat has content, so the capture phase listens.
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', scheduleViewportSync, { passive: true });
    container.addEventListener('keydown', onKeydown);
    container.addEventListener('focusin', onFocusin);
    container.addEventListener('focusout', onFocusout);
    const onKeyInput = () => { keyMode = true; };
    const onPointerInput = () => { keyMode = false; };
    document.addEventListener('keydown', onKeyInput, { capture: true, passive: true });
    document.addEventListener('pointerdown', onPointerInput, { capture: true, passive: true });

    // Selection mode binds the rows itself while it is on (message-selection.js) and gives them back when it ends.
    const sheld = document.getElementById('sheld');
    const selectionObserver = sheld ? new MutationObserver(() => {
        // The mode leaves its own tabindex on the rows, so every message takes its Tab stops again.
        if (!inSelectionMode()) {
            resettle = true;
            scheduleLabel();
        }
    }) : null;
    selectionObserver?.observe(sheld, { attributes: true, attributeFilter: ['data-selection-mode'] });

    labelAll();

    function destroy() {
        observer.disconnect();
        selectionObserver?.disconnect();
        document.removeEventListener('scroll', onScroll, { capture: true });
        window.removeEventListener('resize', scheduleViewportSync);
        container.removeEventListener('keydown', onKeydown);
        container.removeEventListener('focusin', onFocusin);
        container.removeEventListener('focusout', onFocusout);
        document.removeEventListener('keydown', onKeyInput, { capture: true });
        document.removeEventListener('pointerdown', onPointerInput, { capture: true });
        transcriptBinders.delete(container);
        for (const item of allItems()) {
            for (const control of item.querySelectorAll(CONTROL_SELECTOR)) restoreTab(control);
            item.removeAttribute('tabindex');
        }
    }

    const binder = { sync: scheduleLabel, current: () => (editingItem?.isConnected ? editingItem : current), destroy };
    transcriptBinders.set(container, binder);
    return binder;
}
