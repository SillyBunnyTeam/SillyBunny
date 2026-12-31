/*
 * The notification centre: GNOME Shell's date menu (js/ui/dateMenu.js, js/ui/calendar.js and js/ui/messageList.js at 51.2) under the title
 * of the top bar. It loads on the first open. An entry is the live card that `notificationStore` keeps, so its buttons and its
 * caller's handlers work; this module draws the panel around the cards, and gives each of them its time and its role. What is going on
 * now stands beside the entries, or below them in a narrow window (`createNotificationSide()`).
 */

import { t } from './i18n.js';
import { closeActionMenu } from './sillybunny-action-menu.js';
import { BACK_STATE_DIRTY_EVENT } from './sillybunny-android-bridge.js';
import { MENU_SHEET_QUERY } from './sillybunny-editor/breakpoints.js';
import { bindSheetGestures, createSheetHandle } from './sillybunny-editor/sheet-gestures.js';
import { shouldSkipAutoFocus } from './sillybunny-editor/touch-focus.js';
import {
    MOTION_EASE_OUT_CUBIC,
    MOTION_EASE_OUT_QUAD,
    MOTION_FAST,
    MOTION_POPOVER_CLOSE,
    animateIn,
    animateOut,
    prefersReducedMotion,
    stopMotion,
} from './sillybunny-motion.js';
import { drawKeptCard } from './sillybunny-notification-kept.js';
import { getExtensionName } from './sillybunny-notification-picture.js';
import { createNotificationSide } from './sillybunny-notification-side.js';
import { cancelSwipe, isAfterSwipe } from './sillybunny-notification-swipe.js';
import { createPressGuard } from './sillybunny-press-guard.js';
import { syncClassicScrollbars } from './sillybunny-settings-content.js';
import { blockUpstreamDrawerClose } from './sillybunny-sheet.js';
import { notificationStore as store } from './sillybunny-toast-motion.js';
import { flash, holdSwipedTouch, takeSwipe } from './sillybunny-toast-notification.js';

/** How long an entry takes to come or go. Shell's `MESSAGE_ANIMATION_TIME` is 100, at which an entry of this size reads as a cut. */
const MESSAGE_TIME = MOTION_FAST;
/** The gap between the top bar and the panel. */
const BAR_GAP = 6;
/** Shell's `-st-vfade-offset`: how high the fade is at an edge that hides more. */
const FADE_HEIGHT = 68;
/** More arrivals than this at once come without motion. */
const ANIMATED_ARRIVALS = 3;
/** How long, in ms, the messages of a burst wait for each other, so that they come into the list together and without motion. */
const BURST_PAUSE = 150;
/** The entries of the first frame, and how many follow in each frame after it, because the first layout of 50 is one long task. */
const FIRST_ENTRIES = 4;
const ENTRIES_PER_FRAME = 4;
const LATER_CLASS = 'sb-notification-later';
const PICTURED_CLASS = 'sb-notification-pictured';
/** The glyph of each status. A message of type info has none, as its banner has none. */
const STATUS_GLYPHS = { error: 'fa-circle-exclamation', warning: 'fa-triangle-exclamation', success: 'fa-circle-check' };
const CONTROLS = 'button, a[href], input, select, textarea, [role="button"], .menu_button, i.interactable';
/** From this width of the window there is room for two columns, whatever the device is. */
const COLUMNS_QUERY = '(min-width: 640px)';
/** What the list keeps while the cards below it are open: its first entry with the space around it, and no more than this. */
const ROOM_OF_LIST = 140;
const ROOM_AROUND_ENTRY = 18;
const OPEN_ATTRIBUTE = 'data-sb-notification-centre-open';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Shell's `formatTimeSpan()` (js/misc/dateUtils.js). */
function formatTimeSpan(time) {
    const span = Date.now() - time;
    const count = unit => Math.floor(span / unit);
    if (span < 5 * MINUTE) return t`Just now`;
    if (span < HOUR) return t`${count(MINUTE)} minutes ago`;
    if (span < DAY) return count(HOUR) === 1 ? t`1 hour ago` : t`${count(HOUR)} hours ago`;
    if (span < 2 * DAY) return t`Yesterday`;
    if (span < 15 * DAY) return t`${count(DAY)} days ago`;
    if (span < 8 * 7 * DAY) return t`${count(7 * DAY)} weeks ago`;
    if (span < 365 * DAY) return count(30 * DAY) === 1 ? t`1 month ago` : t`${count(30 * DAY)} months ago`;
    return count(365 * DAY) === 1 ? t`1 year ago` : t`${count(365 * DAY)} years ago`;
}

/**
 * @param {string} tag
 * @param {string} className
 * @param {Record<string, string>} [attributes]
 * @param {(Node|string)[]} [children]
 */
function element(tag, className, attributes = {}, children = []) {
    const node = document.createElement(tag);
    node.className = className;
    for (const [name, value] of Object.entries(attributes)) {
        node.setAttribute(name, value);
    }
    node.append(...children);
    return node;
}

/** The status at the start of an entry whose message does not say who or what it is about, or null. @param {{ type: string }} entry @returns {HTMLElement|null} */
function pictureOf({ type }) {
    const glyph = STATUS_GLYPHS[type];
    return glyph ? element('i', `sb-notification-picture fa-solid ${glyph}`, { 'aria-hidden': 'true' }) : null;
}

const partOfCard = (card, name) => /** @type {HTMLElement|null} */ (card.querySelector(`:scope > ${name}`));

/**
 * @param {object} parts
 * @param {HTMLElement} parts.trigger The title, which opens and closes the centre.
 * @param {HTMLElement} parts.anchor The box of the title in the bar. The panel is centred under it, and a press on it is the trigger's.
 * @param {HTMLElement} parts.bar
 */
export function createNotificationCentre({ trigger, anchor, bar }) {
    /** `hasFocus` once the focus has come into the panel. @type {null | { returnFocusTo: HTMLElement|null, hasFocus: boolean }} */
    let open = null;
    let revealFrame = 0;
    let revealTimer = 0;
    let lastArrivalAt = -Infinity;
    let lastPlacedAt = -Infinity;
    let isClearing = false;
    let nextId = 0;
    /** The time stamp of each card that this module has dressed. @type {WeakMap<HTMLElement, HTMLElement>} */
    const timeStamps = new WeakMap();
    const isPanelLayout = window.matchMedia(MENU_SHEET_QUERY);

    const { list, panel, workshop } = store;
    const viewport = element('div', 'sb-notification-centre__view', {}, [list]);
    const empty = element('div', 'sb-notification-centre__empty', {}, [
        element('i', 'fa-solid fa-bell', { 'aria-hidden': 'true' }),
        element('span', '', {}, [t`No Notifications`]),
    ]);
    const clearButton = /** @type {HTMLButtonElement} */ (element('button', 'sb-notification-centre__clear', { type: 'button', 'aria-label': t`Clear All Notifications` }, [t`Clear`]));
    const dndSwitch = /** @type {HTMLInputElement} */ (element('input', 'sb-switch', { type: 'checkbox', role: 'switch' }));
    const dndPart = element('label', 'sb-notification-centre__switch', {}, [element('span', '', {}, [t`Do Not Disturb`]), dndSwitch]);
    const guard = createPressGuard();
    const side = createNotificationSide({ store, close: how => close(how), motion: createSideMotion() });
    const handle = createSheetHandle();
    handle.classList.add('sb-notification-centre__handle');
    // Each foot is the end of its column. In a narrow window there is one, below everything.
    const listFoot = element('div', 'sb-notification-centre__foot', {}, [clearButton]);
    const sideFoot = element('div', 'sb-notification-centre__foot');
    const main = element('div', 'sb-notification-centre__main', {}, [viewport, empty]);
    const column = element('div', 'sb-notification-centre__column', {}, [side.element, sideFoot]);
    const content = element('div', 'sb-notification-centre__content', {}, [main, column]);
    // A card that comes into the list restyles every entry below it, so the cards of one frame wait here and come together.
    const arrivals = element('div', '', { hidden: '' });
    panel.className = 'sb-notification-centre';
    panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t`Notifications`);
    panel.append(content, handle, arrivals, workshop);
    // Not at each opening, because the measure lays out the page.
    syncClassicScrollbars(panel);
    store.watchHolder(arrivals);
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', t`Notifications`);
    blockUpstreamDrawerClose(panel);

    // The two arrangements

    const hasColumns = window.matchMedia(COLUMNS_QUERY);
    let isStacked = false;

    /** One set of parts, and this is the one place that says where they stand. The rest is the stylesheet's. */
    function arrange() {
        isStacked = !hasColumns.matches;
        const focused = document.activeElement;
        const hadFocus = panel.contains(focused);
        panel.dataset.place = isStacked ? 'stack' : 'columns';
        // The foot follows its part in the document too, so that Tab reaches Clear after the list, and Do Not Disturb after Clear.
        (isStacked ? listFoot : sideFoot).append(dndPart);
        (isStacked ? content : main).append(listFoot);
        if (hadFocus && focused !== document.activeElement) /** @type {HTMLElement} */ (focused).focus({ preventScroll: true });
        side.setStacked(isStacked);
    }

    // The keyboard: the entries are one stop for Tab, and what is going on now is the other. The arrow keys stay in a part.

    /** The item of each part that Tab enters at. @type {{ list: HTMLElement|null, side: HTMLElement|null }} */
    const current = { list: null, side: null };
    /** @param {Node} node @returns {'list'|'side'} */
    const partOf = node => (side.element.contains(node) ? 'side' : 'list');
    /** The entries from the top, without the ones that are on their way out. */
    const cards = () => store.entries.map(({ entry }) => entry.element);
    const itemsOf = part => (part === 'list' ? cards() : side.items);

    /** Only the controls of the current item of a part are Tab stops, so the list is one stop however long it is. */
    function syncTabStops(item) {
        const tabIndex = item === current[partOf(item)] ? 0 : -1;
        // The card of the chat is no stop of its own, because its buttons say everything.
        if (item !== side.chat) item.tabIndex = tabIndex;
        for (const control of item.querySelectorAll(CONTROLS)) {
            control.setAttribute('tabindex', String(tabIndex));
        }
    }

    /** @param {'list'|'side'} part @param {HTMLElement|null} item */
    function setCurrent(part, item) {
        if (current[part] === item) return;
        const previous = current[part];
        current[part] = item;
        if (previous?.isConnected) syncTabStops(previous);
        if (item) syncTabStops(item);
    }

    /** The chat and the rows come and go, and their buttons with them. */
    function syncSideStops() {
        const { items } = side;
        if (!items.includes(current.side)) setCurrent('side', items[0] ?? null);
        items.forEach(syncTabStops);
    }

    /** @param {HTMLElement} item */
    function focusItem(item) {
        if (partOf(item) === 'list') focusEntry(item);
        else if (item === side.chat) /** @type {HTMLElement} */ ([...item.querySelectorAll('button')].find(button => !button.hidden))?.focus();
        else item.focus();
    }

    // Entries

    /** A card is an item of its list, and named by its title. */
    function nameItem(card) {
        card.removeAttribute('aria-live');
        card.setAttribute('role', 'listitem');
        const [title, message] = [partOfCard(card, '.toast-title'), partOfCard(card, '.toast-message')];
        for (const part of [title, message]) {
            if (part && !part.id) part.id = `sb-notification-part-${nextId += 1}`;
        }
        const name = title ?? message;
        if (name) card.setAttribute('aria-labelledby', name.id);
        if (title && message) card.setAttribute('aria-describedby', message.id);
    }

    /** Gives a card what an entry has and a banner has not: its time, its role and its name. */
    function dress({ entry, time }) {
        const { element: card } = entry;
        let stamp = timeStamps.get(card);
        if (!stamp) {
            stamp = element('span', 'sb-notification-time');
            timeStamps.set(card, stamp);
            const dismiss = partOfCard(card, '.toast-close-button');
            if (dismiss) {
                dismiss.after(stamp);
            } else {
                card.prepend(stamp);
            }
            const picture = card.dataset.sbPicture === undefined ? pictureOf(entry) : null;
            if (picture) {
                card.prepend(picture);
                card.classList.add(PICTURED_CLASS);
            }
            nameItem(card);
            syncTabStops(card);
        }
        // One icon stands for every extension of the user, so its name stands beside the time, unless the title has it.
        const extension = getExtensionName(entry.from);
        const isNamed = partOfCard(card, '.toast-title')?.textContent.toLowerCase().includes(extension.toLowerCase());
        stamp.textContent = [isNamed ? '' : extension, formatTimeSpan(time)].filter(Boolean).join(' · ');
    }

    /** Draws the cards of the entries from before the last load of the page, the oldest first, because each one looks for the place of the next one. */
    function drawKept() {
        for (const record of store.entries.filter(({ entry }) => !entry.element).reverse()) {
            drawKeptCard(record.entry);
            store.placeInOrder(record);
        }
    }

    function reveal(record) {
        dress(record);
        record.entry.element.classList.remove(LATER_CLASS);
        store.see(record);
    }

    /** An entry can wait for its frame, or for its place in the list, and the focus needs it drawn. @param {HTMLElement} card */
    function focusEntry(card) {
        if (arrivals.contains(card)) placeArrivals();
        const record = store.entries.find(({ entry }) => entry.element === card);
        if (record) reveal(record);
        card.focus();
    }

    function placeArrivals() {
        const arrived = new Set(arrivals.children);
        store.entries.filter(({ entry }) => arrived.has(entry.element)).forEach(store.placeInOrder);
        return arrived;
    }

    /** Draws the entries that wait, a few in each frame, newest first. */
    function revealLater() {
        revealFrame = 0;
        const arrived = placeArrivals();
        const isFirst = performance.now() - lastPlacedAt > 2 * BURST_PAUSE;
        if (arrived.size > 0) lastPlacedAt = performance.now();
        const later = store.entries.filter(({ entry }) => entry.element.classList.contains(LATER_CLASS));
        const revealed = later.slice(0, ENTRIES_PER_FRAME);
        revealed.forEach(reveal);
        syncEmpty();
        if (arrived.size > 0 && arrived.size <= ANIMATED_ARRIVALS && isFirst) {
            for (const card of revealed.map(({ entry }) => entry.element).filter(revealedCard => arrived.has(revealedCard) && isInView(revealedCard))) {
                flash(card);
                if (!prefersReducedMotion()) card.animate(placeKeyframes(card).reverse(), { duration: MESSAGE_TIME, easing: MOTION_EASE_OUT_QUAD });
            }
        }
        if (later.length > revealed.length) scheduleReveal();
    }

    /** Every frame that draws entries lays out the whole list, so a burst gets one such frame in each pause. */
    function scheduleReveal() {
        if (revealFrame || revealTimer) return;
        if (performance.now() - Math.min(lastArrivalAt, lastPlacedAt) < BURST_PAUSE) {
            revealTimer = window.setTimeout(() => {
                revealTimer = 0;
                revealFrame = requestAnimationFrame(revealLater);
            }, BURST_PAUSE);
        } else {
            revealFrame = requestAnimationFrame(revealLater);
        }
    }

    function stopRevealing() {
        cancelAnimationFrame(revealFrame);
        clearTimeout(revealTimer);
        revealFrame = 0;
        revealTimer = 0;
    }

    // The motion of an entry: it scales from or to nothing, and its place in the list with it (Shell's ScaleLayout)

    function placeKeyframes(card) {
        const gap = Number.parseFloat(getComputedStyle(card.parentElement).rowGap) || 0;
        return [{ transform: 'scale(1)', marginBlockEnd: '0px' }, { transform: 'scale(0)', marginBlockEnd: `${-card.offsetHeight - gap}px` }];
    }

    function isInView(card) {
        const box = card.getBoundingClientRect();
        const view = (viewport.contains(card) ? viewport : side.element).getBoundingClientRect();
        return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
    }

    /**
     * An entry that goes gives the focus to the next one, or to the one before it, as Shell's `_removeMessage()` does.
     * @param {HTMLElement} card
     * @param {HTMLElement|null} next
     */
    function passFocusFrom(card, next) {
        const part = partOf(card);
        const active = document.activeElement;
        // A card that its caller has removed took the focus with it, and nothing else in the open list leaves it on the page.
        const hadFocus = card.contains(active) || (!card.isConnected && current.list === card && (active === null || active === document.body));
        if (current[part] === card) setCurrent(part, next);
        if (!hadFocus) return;
        if (next) focusItem(next);
        else dndSwitch.focus({ preventScroll: true });
    }

    /** Rows fold into their heading, the heading stops being a button, and the card of the chat goes, each with the focus in it. */
    function keepFocus() {
        const active = document.activeElement;
        const isLost = active === null || active === document.body || (side.element.contains(active) && active.closest('[hidden]') !== null);
        if (!open?.hasFocus || !isLost) return;
        if (side.head.localName === 'button') side.head.focus({ preventScroll: true });
        else if (current.side) focusItem(current.side);
        else dndSwitch.focus({ preventScroll: true });
    }

    /** What the cards of the running work and of the open chat do as they change. */
    function createSideMotion() {
        const easing = MOTION_EASE_OUT_QUAD;
        const isStill = () => open === null || prefersReducedMotion();
        /** A row opens and closes in height, because it has its neighbours above and below. */
        const rowKeyframes = row => [{ height: `${row.offsetHeight}px`, opacity: 1, overflow: 'hidden' }, { height: '0px', minHeight: '0px', paddingBlock: '0px', opacity: 0, overflow: 'hidden' }];

        /** All that stands below the list moves as one, from the height that it had. */
        function ease(from) {
            const part = isStacked ? side.element : side.work;
            const to = part.offsetHeight;
            if (isStill() || Math.abs(to - from) < 2) return null;
            return part.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: MESSAGE_TIME, easing });
        }

        return {
            height: () => (open === null ? 0 : (isStacked ? side.element : side.work).offsetHeight),
            changed() {
                syncSideStops();
                // The first layout of the panel belongs to its first frame, whose sizes `sizes` reads.
                if (open === null) return;
                keepFocus();
                syncRoom();
                syncFade();
            },
            /** @param {HTMLElement[]} rows @param {number} from */
            arrive(rows, from) {
                // The first row takes the place of "No Tasks", so the card moves and not the row.
                if (isStacked || rows.length === 0 || rows.length === side.count || isStill()) {
                    ease(from);
                } else {
                    rows.filter(isInView).forEach(row => row.animate(rowKeyframes(row).reverse(), { duration: MESSAGE_TIME, easing }));
                }
            },
            leave(rows, from, remove) {
                const staying = side.items.filter(item => !rows.includes(item));
                for (const row of rows) {
                    const items = side.items;
                    const index = items.indexOf(row);
                    passFocusFrom(row, items.slice(index + 1).find(item => staying.includes(item)) ?? items.slice(0, Math.max(0, index)).findLast(item => staying.includes(item)) ?? null);
                    row.style.pointerEvents = 'none';
                }
                const end = () => {
                    const before = this.height();
                    remove();
                    guard.moved();
                    this.changed();
                    return before;
                };
                const isLast = side.count === 0;
                // Below the list, the last one takes the whole part with it.
                const closing = isLast && isStacked && side.chat.hidden ? [side.element] : rows.filter(isInView);
                if (isStill() || closing.length === 0 || (isLast && closing[0] !== side.element)) {
                    end();
                    ease(from);
                    return;
                }
                guard.moved();
                isRowGoing = true;
                const motions = closing.map(part => part.animate(rowKeyframes(part), { duration: MESSAGE_TIME, easing, fill: 'forwards' }));
                Promise.allSettled(motions.map(({ finished }) => finished)).then(() => {
                    isRowGoing = false;
                    const before = end();
                    motions.forEach(motion => motion.cancel());
                    // The rows that stay can fold into the heading.
                    if (!isLast) ease(before);
                });
            },
            fold(from, rows) {
                guard.moved();
                // The heading comes to the top, or a low window shows the card of the chat and half a row.
                if (!rows && side.element.scrollHeight > side.element.clientHeight) side.element.scrollTop = side.work.offsetTop - 6;
                const motion = ease(from);
                if (!rows || !motion) return;
                // The rows stay in the card until it has closed over them.
                rows.hidden = false;
                motion.finished.catch(() => {}).then(() => { rows.hidden = side.head.getAttribute('aria-expanded') === 'false'; });
            },
        };
    }

    /** While a row closes, the room below the list stays as it was. */
    let isRowGoing = false;

    /** The cards below the list take its room down to its first entry, which stays whole. Then they scroll. */
    function syncRoom() {
        if (isRowGoing || open === null) return;
        const [first] = cards();
        const height = isStacked && first && !side.work.hidden ? `${Math.round(roomOfList(first))}px` : '';
        if (main.style.minHeight !== height) main.style.minHeight = height;
    }

    function roomOfList(first) {
        const least = Math.min(list.offsetHeight, first.offsetHeight + ROOM_AROUND_ENTRY, ROOM_OF_LIST);
        const left = Number.parseFloat(getComputedStyle(panel).maxHeight) - listFoot.offsetHeight - handle.offsetHeight - least;
        const { element: part, rows } = side;
        // As if the rows were open to their whole height, also while they open.
        const whole = part.scrollHeight - rows.offsetHeight + rows.scrollHeight;
        if (whole <= left || rows.hidden) return least;
        // The edge goes through a row and not between two, or the last one in view reads as the last one.
        const top = part.getBoundingClientRect().top - part.scrollTop;
        const edges = [...rows.children].map(row => row.getBoundingClientRect())
            .filter(box => left >= box.top - top + box.height * 0.2)
            .map(box => Math.min(left, box.top - top + box.height * 0.8));
        return edges.length > 0 ? least + left - Math.max(...edges) : least;
    }

    /** What the store tells the open list. @type {import('./sillybunny-toast-notification.js').NotificationView} */
    const view = {
        arrive(record) {
            const card = record.entry.element;
            card.classList.add(LATER_CLASS);
            arrivals.append(card);
            lastArrivalAt = performance.now();
            if (current.list === null) setCurrent('list', card);
            scheduleReveal();
        },
        leave(card, remove, { animate, next }) {
            passFocusFrom(card, next);
            const swiped = takeSwipe(card);
            const isStill = prefersReducedMotion();
            const finish = () => {
                // The height is a layout of the whole list, and only the empty page starts from it.
                const height = store.entries.length === 0 ? panel.offsetHeight : 0;
                remove();
                syncEmpty({ from: height });
            };
            // The repeats of a burst take their entries away one by one, and each look at a place lays out the whole list.
            const isBurst = performance.now() - lastArrivalAt < BURST_PAUSE;
            if (!animate || isClearing || (!swiped && (isBurst || isStill)) || !isInView(card)) {
                finish();
                return;
            }
            card.style.pointerEvents = 'none';
            // The last entry keeps its place as it goes, so that the panel takes the height of the empty page in one move.
            const keepsPlace = store.entries.length === 0 || isStill;
            const keyframes = placeKeyframes(card).map(({ transform, marginBlockEnd }, index) => ({ ...(swiped ? swiped[index] : { transform }), ...(!keepsPlace && { marginBlockEnd }) }));
            card.animate(keyframes, { duration: MESSAGE_TIME, easing: MOTION_EASE_OUT_QUAD, fill: 'forwards' })
                .finished.catch(() => {}).then(() => {
                    if (keepsPlace) {
                        finish();
                        return;
                    }
                    // To take a card out of a long list restyles every entry, so the frame that draws the closed gap comes before that.
                    card.style.display = 'none';
                    window.setTimeout(finish);
                });
        },
        close: () => close({ restoreFocus: true }),
    };

    /** Shell's `clear()`: a single entry scales away, and several slide out one after the other. */
    function clearAll({ detail }) {
        // The end of a task moves Clear, also under a pointer that is about to press. The keyboard does not aim.
        if (detail > 0 && guard.isResting()) return;
        const drawn = cards().filter(card => !card.classList.contains(LATER_CLASS));
        dndSwitch.focus({ preventScroll: true });
        if (drawn.length < 2) {
            store.clear();
            return;
        }
        // A message that comes while they slide out was not there when the user pressed Clear.
        const cleared = store.entries;
        const clearNow = () => {
            isClearing = true;
            cleared.forEach(({ entry }) => entry.dismiss());
            isClearing = false;
        };
        if (prefersReducedMotion()) {
            clearNow();
            return;
        }
        clearButton.disabled = true;
        const delay = MESSAGE_TIME / Math.max(drawn.length, 5);
        const distance = getComputedStyle(panel).direction === 'rtl' ? -list.offsetWidth : list.offsetWidth;
        const slides = drawn.filter(isInView).map((card, index) => card.animate(
            [{ transform: 'none', opacity: 1 }, { transform: `translateX(${distance}px)`, opacity: 0 }],
            { duration: MESSAGE_TIME, delay: index * delay, easing: MOTION_EASE_OUT_QUAD, fill: 'forwards' },
        ));
        Promise.allSettled(slides.map(slide => slide.finished)).then(clearNow);
    }

    // The panel

    /** @param {{ from?: number }} [change] The height of the panel before the change, when the user sees it. */
    function syncEmpty({ from = 0 } = {}) {
        // The page comes once the last entry is out of sight.
        const isEmpty = store.entries.length === 0 && ![...list.children].some(card => card.style.pointerEvents === 'none');
        const isNew = isEmpty && !panel.hasAttribute('data-empty');
        panel.toggleAttribute('data-empty', isEmpty);
        clearButton.hidden = isEmpty;
        clearButton.disabled = isEmpty;
        if (!isNew || from === 0) return;
        syncRoom();
        empty.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
        if (!prefersReducedMotion()) {
            panel.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${panel.offsetHeight}px`, overflow: 'hidden' }], { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
        }
    }

    /**
     * The mask is written on the part that scrolls, because a custom property would restyle every entry at each step of a scroll. A low part
     * has a lower fade, or its one card would be lost in it.
     */
    function syncFade() {
        for (const part of [viewport, side.element]) {
            const { scrollTop, scrollHeight, clientHeight } = part;
            const height = Math.min(FADE_HEIGHT, clientHeight / 6);
            const [above, below] = [scrollTop, scrollHeight - clientHeight - scrollTop].map(hidden => Math.round(Math.max(0, Math.min(hidden, height))));
            const mask = above || below ? `linear-gradient(to bottom, transparent, #000 ${above}px, #000 calc(100% - ${below}px), transparent)` : '';
            if ((part.dataset.sbFade ?? '') === mask) continue;
            part.dataset.sbFade = mask;
            part.style.setProperty('-webkit-mask-image', mask);
            part.style.setProperty('mask-image', mask);
        }
    }

    /** The stylesheet centres the panel, because a read of its width here would lay out the first entries twice. */
    function place() {
        const title = anchor.getBoundingClientRect();
        const { bottom } = bar.getBoundingClientRect();
        panel.style.setProperty('--sb-notification-centre-top', `${Math.round(bottom + BAR_GAP)}px`);
        panel.style.setProperty('--sb-notification-centre-middle', `${title.left + title.width / 2}px`);
    }

    /** Back closes the panel, and the bridge of that gesture has to look for open layers again. */
    const syncBackGesture = () => document.dispatchEvent(new Event(BACK_STATE_DIRTY_EVENT));

    function markOpen(isOpen) {
        trigger.setAttribute('aria-expanded', String(isOpen));
        document.documentElement.toggleAttribute(OPEN_ATTRIBUTE, isOpen);
    }

    /** @param {{ keyboard?: boolean, returnFocusTo?: HTMLElement|null }} [options] `keyboard` puts the focus on the newest entry. */
    function show({ keyboard = false, returnFocusTo = null } = {}) {
        closeActionMenu({ animate: false });
        place();
        drawKept();
        store.open(view);
        // The dot stood for these. When all of them are new, that tells nothing.
        const unseen = store.entries.filter(({ seen }) => !seen);
        const lit = unseen.length < store.entries.length ? unseen.slice(0, FIRST_ENTRIES) : [];
        side.start();
        const opened = { returnFocusTo, hasFocus: false };
        open = opened;
        // The rows of running work are a part of the first frame.
        const first = Math.max(1, FIRST_ENTRIES - side.count);
        store.entries.forEach((record, index) => {
            if (index < first) reveal(record);
            else record.entry.element.classList.add(LATER_CLASS);
        });
        setCurrent('list', cards()[0] ?? null);
        dndSwitch.checked = store.doNotDisturb;
        stopMotion(panel);
        panel.hidden = false;
        syncEmpty();
        markOpen(true);
        animateIn(panel, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], {
            duration: MOTION_FAST,
            easing: MOTION_EASE_OUT_CUBIC,
            // The bridge takes a layer at opacity 0 for a closed one, and this layer starts there.
            onFinish: syncBackGesture,
        });
        // The first frame draws the panel. The bridge reads its layout and the focus restyles the page, so they have the second frame, and
        // the other entries follow.
        requestAnimationFrame(() => requestAnimationFrame(() => {
            if (open !== opened) return;
            syncBackGesture();
            const item = keyboard ? current.list ?? current.side : null;
            if (item) focusItem(item);
            else (keyboard ? dndSwitch : panel).focus({ preventScroll: true });
            opened.hasFocus = true;
            lit.forEach(({ entry }) => flash(entry.element));
            scheduleReveal();
        }));
    }

    /** @param {{ restoreFocus?: boolean, animate?: boolean, swipedBy?: number }} [options] `swipedBy` is how far a swipe has moved the panel, in px. */
    function close({ restoreFocus = false, animate = true, swipedBy = 0 } = {}) {
        if (!open) return;
        const { returnFocusTo } = open;
        // The menu that held the focus closed as the list opened.
        const target = returnFocusTo?.isConnected && returnFocusTo.getClientRects().length > 0 ? returnFocusTo : trigger;
        const hadFocus = panel.contains(document.activeElement);
        open = null;
        cancelSwipe();
        stopRevealing();
        placeArrivals();
        side.stop();
        store.close();
        markOpen(false);
        syncBackGesture();
        const keyframes = swipedBy > 0
            ? [{ translate: `0 ${-swipedBy}px`, opacity: 1 }, { translate: '0 -100%', opacity: 0 }]
            : [{ opacity: 1 }, { opacity: 0 }];
        animateOut(panel, keyframes, () => {
            // The next open starts at the top. Setting it there would lay the entries out in the task of the press.
            viewport.scrollTop = 0;
            side.element.scrollTop = 0;
            panel.hidden = true;
        }, {
            enabled: animate,
            duration: MOTION_POPOVER_CLOSE,
        });
        panel.style.removeProperty('translate');
        if (restoreFocus && hadFocus && !shouldSkipAutoFocus(target)) target.focus({ preventScroll: true });
    }

    // Input

    const sizes = new ResizeObserver(() => {
        syncRoom();
        syncFade();
    });
    for (const part of [list, viewport, side.element, side.work]) sizes.observe(part);
    for (const part of [viewport, side.element]) part.addEventListener('scroll', syncFade, { passive: true });
    holdSwipedTouch(list);
    hasColumns.addEventListener('change', arrange);
    arrange();
    window.addEventListener('resize', () => {
        if (open) place();
    }, { passive: true });
    store.subscribe(() => { dndSwitch.checked = store.doNotDisturb; });
    dndSwitch.addEventListener('change', () => store.setDoNotDisturb(dndSwitch.checked));
    clearButton.addEventListener('click', clearAll);
    bindSheetGestures({
        surface: panel,
        targets: [listFoot, sideFoot, handle],
        edge: 'top',
        property: 'translate',
        isActive: () => open !== null && isPanelLayout.matches && !guard.isBusy(),
        requestClose: (offset) => {
            close({ swipedBy: offset });
            return true;
        },
    });

    // Chromium drops the next tap anywhere in the page for about a second after a flick on a surface with `touch-action: none`, but
    // not after a touch whose start was cancelled.
    for (const part of [listFoot, sideFoot, handle]) {
        part.addEventListener('touchstart', (event) => {
            if (isPanelLayout.matches && event.target instanceof Element && !event.target.closest('button, input, label')) event.preventDefault();
        }, { passive: false });
    }

    const itemOf = node => /** @type {HTMLElement|undefined} */ ([...list.children, ...side.items].find(item => item.contains(node)));

    content.addEventListener('focusin', ({ target }) => {
        const item = itemOf(target);
        if (item) setCurrent(partOf(item), item);
    });

    function onItemKey(event) {
        const target = /** @type {HTMLElement} */ (event.target);
        const card = itemOf(target);
        if (!card || target.matches('input, textarea, select, [contenteditable]')) return;
        const items = itemsOf(partOf(card));
        const index = items.indexOf(card);
        const next = { ArrowDown: items[index + 1], ArrowUp: items[index - 1], Home: items[0], End: items.at(-1) }[event.key];
        if (next instanceof HTMLElement) {
            focusItem(next);
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
            store.entries.find(({ entry }) => entry.element === card)?.entry.dismiss();
        } else if ((event.key === 'Enter' || event.key === ' ') && target === card) {
            card.click();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    }

    /** Tab stays in the panel, as in every popover of the app. */
    function onTab(event) {
        const stops = /** @type {HTMLElement[]} */ ([...content.querySelectorAll(`${CONTROLS}, [tabindex="0"]`)])
            .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length > 0);
        const index = stops.indexOf(/** @type {HTMLElement} */ (document.activeElement));
        const step = event.shiftKey ? -1 : 1;
        event.preventDefault();
        stops[((index === -1 && event.shiftKey ? 0 : index) + step + stops.length) % stops.length].focus();
    }

    panel.addEventListener('keydown', (event) => {
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === 'Tab') onTab(event);
        else if (!event.shiftKey) onItemKey(event);
    });
    window.addEventListener('keydown', (event) => {
        if (!open || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close({ restoreFocus: true });
    }, true);

    /** A toast is above the list and does not belong to the page behind it, so a press on one leaves the list open. */
    const isOutside = node => node instanceof Element && !panel.contains(node) && !anchor.contains(node) && !node.closest('#sb-toast-overlay');
    window.addEventListener('pointerdown', (event) => {
        if (open && isOutside(event.target) && !guard.isStray(event) && !isAfterSwipe(event)) close();
    }, true);
    window.addEventListener('click', (event) => {
        if (!open) return;
        if (guard.isStray(event)) {
            event.preventDefault();
            event.stopPropagation();
        } else {
            guard.press(event);
        }
    }, true);
    panel.addEventListener('focusout', ({ relatedTarget }) => {
        if (open && isOutside(relatedTarget)) close();
    });

    // While the panel is hidden, and not in the task that opens it.
    drawKept();

    return {
        get isOpen() {
            return open !== null;
        },
        open: show,
        close,
    };
}
