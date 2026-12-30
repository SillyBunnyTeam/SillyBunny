/*
 * The notification centre: GNOME Shell's message list (js/ui/calendar.js and js/ui/messageList.js at 51.2) under the title
 * of the top bar. It loads on the first open. An entry is the live card that `notificationStore` keeps, so its buttons and its
 * caller's handlers work; this module draws the panel around the cards, and gives each of them its time and its role.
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
import { createReturnToChat } from './sillybunny-open-chat.js';
import { blockUpstreamDrawerClose } from './sillybunny-sheet.js';
import { notificationStore as store } from './sillybunny-toast-motion.js';
import { flash } from './sillybunny-toast-notification.js';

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

/** The picture at the start of an entry, or null. @param {{ type: string }} entry @returns {HTMLElement|null} */
function pictureOf({ type }) {
    const glyph = STATUS_GLYPHS[type];
    return glyph ? element('i', `sb-notification-picture fa-solid ${glyph}`, { 'aria-hidden': 'true' }) : null;
}

const partOf = (card, name) => /** @type {HTMLElement|null} */ (card.querySelector(`:scope > ${name}`));

/**
 * @param {object} parts
 * @param {HTMLElement} parts.trigger The title, which opens and closes the centre.
 * @param {HTMLElement} parts.anchor The box of the title in the bar. The panel is centred under it, and a press on it is the trigger's.
 * @param {HTMLElement} parts.bar
 */
export function createNotificationCentre({ trigger, anchor, bar }) {
    /** @type {null | { returnFocusTo: HTMLElement|null }} */
    let open = null;
    /** The entry that Tab enters at. @type {HTMLElement|null} */
    let current = null;
    let revealFrame = 0;
    let revealTimer = 0;
    let lastArrivalAt = -Infinity;
    let lastPlacedAt = -Infinity;
    let isClearing = false;
    let nextId = 0;
    /** The time stamp of each card that this module has dressed. @type {WeakMap<HTMLElement, HTMLElement>} */
    const timeStamps = new WeakMap();
    const isPanelLayout = window.matchMedia(MENU_SHEET_QUERY);

    // The parts of the centre. Each is an element of its own that no other one looks for, so this place and the stylesheet alone arrange them.
    const { list, panel, workshop } = store;
    const returnToChat = createReturnToChat(() => close({ restoreFocus: true }));
    returnToChat.className = 'sb-notification-centre__chat';
    const empty = element('div', 'sb-notification-centre__empty', {}, [
        element('i', 'fa-solid fa-bell', { 'aria-hidden': 'true' }),
        element('span', '', {}, [t`No Notifications`]),
    ]);
    // A status page stands in the place of the entries while there are none.
    const entriesPart = element('div', 'sb-notification-centre__entries', {}, [list, empty]);
    const dndSwitch = /** @type {HTMLInputElement} */ (element('input', 'sb-switch', { type: 'checkbox', role: 'switch' }));
    const dndPart = element('label', 'sb-notification-centre__switch', {}, [element('span', '', {}, [t`Do Not Disturb`]), dndSwitch]);
    const clearButton = /** @type {HTMLButtonElement} */ (element('button', 'sb-notification-centre__clear', { type: 'button', 'aria-label': t`Clear All Notifications` }, [t`Clear`]));
    const handle = createSheetHandle();
    handle.classList.add('sb-notification-centre__handle');
    const sections = element('div', 'sb-notification-centre__sections', {}, [returnToChat, workshop, entriesPart]);
    const viewport = element('div', 'sb-notification-centre__view', {}, [sections]);
    /** What stays below the view. A swipe up on it pushes the panel away. */
    const base = element('div', 'sb-notification-centre__base', {}, [element('div', 'sb-notification-centre__footer', {}, [dndPart, clearButton]), handle]);
    // A card that comes into the list restyles every entry below it, so the cards of one frame wait here and come together.
    const arrivals = element('div', '', { hidden: '' });
    panel.className = 'sb-notification-centre';
    panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t`Notifications`);
    panel.append(viewport, base, arrivals);
    store.watchHolder(arrivals);
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', t`Notifications`);
    workshop.className = 'sb-notification-centre__work';
    workshop.setAttribute('role', 'list');
    workshop.setAttribute('aria-label', t`In Progress`);
    blockUpstreamDrawerClose(panel);

    // Entries

    /** Only the controls of the current entry are Tab stops, so the list is one stop however long it is. */
    function syncTabStops(card) {
        const tabIndex = card === current ? 0 : -1;
        card.tabIndex = tabIndex;
        for (const control of card.querySelectorAll(CONTROLS)) {
            control.setAttribute('tabindex', String(tabIndex));
        }
    }

    /** @param {HTMLElement|null} card */
    function setCurrent(card) {
        if (current === card) return;
        const previous = current;
        current = card;
        if (previous?.isConnected) syncTabStops(previous);
        if (card) syncTabStops(card);
    }

    /** The entries from the top, without the ones that are on their way out. */
    const cards = () => store.entries.map(({ entry }) => entry.element);

    /** A card is an item of its list, and named by its title. */
    function nameItem(card) {
        card.removeAttribute('aria-live');
        card.setAttribute('role', 'listitem');
        const [title, message] = [partOf(card, '.toast-title'), partOf(card, '.toast-message')];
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
            const dismiss = partOf(card, '.toast-close-button');
            if (dismiss) {
                dismiss.after(stamp);
            } else {
                card.prepend(stamp);
            }
            const picture = pictureOf(entry);
            if (picture) {
                card.prepend(picture);
                card.classList.add(PICTURED_CLASS);
            }
            nameItem(card);
            syncTabStops(card);
        }
        stamp.textContent = formatTimeSpan(time);
    }

    function reveal(record) {
        dress(record);
        record.entry.element.classList.remove(LATER_CLASS);
        record.seen = true;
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
        // Running work can stand outside the part that scrolls.
        const view = (viewport.contains(card) ? viewport : panel).getBoundingClientRect();
        return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
    }

    /**
     * An entry that goes gives the focus to the next one, or to the one before it, as Shell's `_removeMessage()` does.
     * @param {HTMLElement} card
     * @param {HTMLElement|null} next
     */
    function passFocusFrom(card, next) {
        const active = document.activeElement;
        // A card that its caller has removed took the focus with it, and nothing else in the open list leaves it on the page.
        const hadFocus = card.contains(active) || (!card.isConnected && current === card && (active === null || active === document.body));
        if (current === card) setCurrent(next);
        if (!hadFocus) return;
        if (workshop.contains(card)) {
            const control = /** @type {HTMLElement|null|undefined} */ (next?.querySelector(CONTROLS));
            (control ?? dndSwitch).focus({ preventScroll: !control });
        } else if (next) {
            focusEntry(next);
        } else {
            dndSwitch.focus({ preventScroll: true });
        }
    }

    /** What the store tells the open list. @type {import('./sillybunny-toast-notification.js').NotificationView} */
    const view = {
        arrive(record) {
            const card = record.entry.element;
            card.classList.add(LATER_CLASS);
            arrivals.append(card);
            lastArrivalAt = performance.now();
            if (current === null) setCurrent(card);
            scheduleReveal();
        },
        start: ({ entry }) => nameItem(entry.element),
        leave(card, remove, { animate, next }) {
            const isListed = !workshop.contains(card);
            passFocusFrom(card, next);
            const finish = () => {
                // The height is a layout of the whole list, and only the empty page starts from it.
                const height = store.entries.length === 0 ? panel.offsetHeight : 0;
                remove();
                syncEmpty({ from: height });
            };
            // The repeats of a burst take their entries away one by one, and each look at a place lays out the whole list.
            const isBurst = performance.now() - lastArrivalAt < BURST_PAUSE;
            if (!animate || isClearing || isBurst || prefersReducedMotion() || !isInView(card)) {
                finish();
                return;
            }
            card.style.pointerEvents = 'none';
            // The last entry keeps its place as it goes, so that the panel takes the height of the empty page in one move.
            const keyframes = placeKeyframes(card).map(({ transform, marginBlockEnd }) => (isListed && store.entries.length === 0 ? { transform } : { transform, marginBlockEnd }));
            card.animate(keyframes, { duration: MESSAGE_TIME, easing: MOTION_EASE_OUT_QUAD, fill: 'forwards' })
                .finished.catch(() => {}).then(finish);
        },
        close: () => close({ restoreFocus: true }),
    };

    /** Shell's `clear()`: a single entry scales away, and several slide out one after the other. */
    function clearAll() {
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
        empty.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
        if (!prefersReducedMotion()) {
            panel.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${panel.offsetHeight}px`, overflow: 'hidden' }], { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
        }
    }

    /** The mask is written on the view itself, because a custom property would restyle every entry at each step of a scroll. */
    function syncFade() {
        const { scrollTop, scrollHeight, clientHeight } = viewport;
        const [above, below] = [scrollTop, scrollHeight - clientHeight - scrollTop].map(hidden => Math.round(Math.max(0, Math.min(hidden, FADE_HEIGHT))));
        const mask = above || below ? `linear-gradient(to bottom, transparent, #000 ${above}px, #000 calc(100% - ${below}px), transparent)` : '';
        if (viewport.dataset.sbFade === mask) return;
        viewport.dataset.sbFade = mask;
        viewport.style.setProperty('-webkit-mask-image', mask);
        viewport.style.setProperty('mask-image', mask);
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
        syncBackGesture();
    }

    /** @param {{ keyboard?: boolean, returnFocusTo?: HTMLElement|null }} [options] `keyboard` puts the focus on the newest entry. */
    function show({ keyboard = false, returnFocusTo = null } = {}) {
        closeActionMenu({ animate: false });
        place();
        store.open(view);
        const opened = { returnFocusTo };
        open = opened;
        // The dot stood for these. When all of them are new, that tells nothing.
        const unseen = store.entries.filter(({ seen }) => !seen);
        const lit = unseen.length < store.entries.length ? unseen.slice(0, FIRST_ENTRIES) : [];
        store.entries.forEach((record, index) => {
            if (index < FIRST_ENTRIES) reveal(record);
            else record.entry.element.classList.add(LATER_CLASS);
        });
        store.works.forEach(({ element: card }) => nameItem(card));
        setCurrent(cards()[0] ?? null);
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
        // The first frame draws the panel. The focus restyles the page once more, so it has the second frame, and the other entries follow.
        requestAnimationFrame(() => requestAnimationFrame(() => {
            if (open !== opened) return;
            if (keyboard && current) focusEntry(current);
            else (keyboard ? dndSwitch : panel).focus({ preventScroll: true });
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
        stopRevealing();
        placeArrivals();
        store.close();
        markOpen(false);
        const keyframes = swipedBy > 0
            ? [{ translate: `0 ${-swipedBy}px`, opacity: 1 }, { translate: '0 -100%', opacity: 0 }]
            : [{ opacity: 1 }, { opacity: 0 }];
        animateOut(panel, keyframes, () => {
            // The next open starts at the top. Setting it there would lay the entries out in the task of the press.
            viewport.scrollTop = 0;
            panel.hidden = true;
        }, {
            enabled: animate,
            duration: MOTION_POPOVER_CLOSE,
        });
        panel.style.removeProperty('translate');
        if (restoreFocus && hadFocus && !shouldSkipAutoFocus(target)) target.focus({ preventScroll: true });
    }

    // Input

    new ResizeObserver(syncFade).observe(sections);
    viewport.addEventListener('scroll', syncFade, { passive: true });
    window.addEventListener('resize', () => {
        if (open) place();
    }, { passive: true });
    store.subscribe(() => { dndSwitch.checked = store.doNotDisturb; });
    dndSwitch.addEventListener('change', () => store.setDoNotDisturb(dndSwitch.checked));
    clearButton.addEventListener('click', clearAll);
    bindSheetGestures({
        surface: panel,
        targets: [base],
        edge: 'top',
        property: 'translate',
        isActive: () => open !== null && isPanelLayout.matches,
        requestClose: (offset) => {
            close({ swipedBy: offset });
            return true;
        },
    });

    // Chromium drops the next tap anywhere in the page for about a second after a flick on a surface with `touch-action: none`, but
    // not after a touch whose start was cancelled.
    base.addEventListener('touchstart', (event) => {
        if (isPanelLayout.matches && event.target instanceof Element && !event.target.closest('button, input, label')) event.preventDefault();
    }, { passive: false });

    const cardOf = node => /** @type {HTMLElement|undefined} */ ([...list.children].find(card => card.contains(node)));

    list.addEventListener('focusin', ({ target }) => {
        const card = cardOf(target);
        if (card) setCurrent(card);
    });

    function onEntryKey(event) {
        const target = /** @type {HTMLElement} */ (event.target);
        const card = cardOf(target);
        if (!card || target.matches('input, textarea, select, [contenteditable]')) return;
        const entries = cards();
        const index = entries.indexOf(card);
        const next = { ArrowDown: entries[index + 1], ArrowUp: entries[index - 1], Home: entries[0], End: entries.at(-1) }[event.key];
        if (next instanceof HTMLElement) {
            focusEntry(next);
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
        const stops = /** @type {HTMLElement[]} */ ([returnToChat, ...workshop.querySelectorAll(CONTROLS), current, ...(current?.querySelectorAll(CONTROLS) ?? []), dndSwitch, clearButton]
            .filter(node => node instanceof HTMLElement && !node.hidden && !node.matches(':disabled') && node.getClientRects().length > 0));
        const index = stops.indexOf(/** @type {HTMLElement} */ (document.activeElement));
        const step = event.shiftKey ? -1 : 1;
        event.preventDefault();
        stops[((index === -1 && event.shiftKey ? 0 : index) + step + stops.length) % stops.length].focus();
    }

    panel.addEventListener('keydown', (event) => {
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === 'Tab') onTab(event);
        else if (!event.shiftKey) onEntryKey(event);
    });
    window.addEventListener('keydown', (event) => {
        if (!open || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close({ restoreFocus: true });
    }, true);

    /** A toast is above the list and does not belong to the page behind it, so a press on one leaves the list open. */
    const isOutside = node => node instanceof Element && !panel.contains(node) && !anchor.contains(node) && !node.closest('#sb-toast-overlay');
    window.addEventListener('pointerdown', ({ target }) => {
        if (open && isOutside(target)) close();
    }, true);
    panel.addEventListener('focusout', ({ relatedTarget }) => {
        if (open && isOutside(relatedTarget)) close();
    });

    return {
        get isOpen() {
            return open !== null;
        },
        open: show,
        close,
    };
}
