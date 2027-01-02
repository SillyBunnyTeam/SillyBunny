/*
 * SillyBunny in-app notification: what CSS cannot do for toastr's markup, and the store of the notifications that the
 * user has not dismissed.
 * The card is drawn by CSS (sillybunny-theme.css). This module lays out the buttons of the message without moving
 * them, decides what a click on the card does, and plays and times GNOME Shell's banner (messageTray.js). The store is
 * the start-up half of the notification centre: it keeps the live cards in a hidden element until the list is opened.
 */

import { BUTTON_SELECTOR, afterPress, childWithClass, messageOf, runForCaller, textOf } from './sillybunny-toast-form.js';
import { getTopmostDialog } from './sillybunny-editor/overlay-host.js';
import {
    MOTION_EASE_OUT_BACK,
    MOTION_EASE_OUT_QUAD,
    MOTION_NOTIFICATION,
    prefersReducedMotion,
} from './sillybunny-motion.js';
import { createNotificationStorage } from './sillybunny-notification-storage.js';

/** The row that holds a run of buttons of the message: CSS lays it out as the button row. */
export const ACTIONS_CLASS = 'sb-toast-actions';
/** A click on one of these is the control's own, and not a click on the card. */
const CONTROL_SELECTOR = `${BUTTON_SELECTOR}, a[href], input, select, textarea, label, summary, [contenteditable]`;

/** The part of a text that a line can only break inside of. A script that is written without spaces can break anywhere. */
const FIRST_WORD = /^[^\s\-\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]{1,80}-?/u;

/**
 * Tells the stylesheet the first word of a card, so that it can start below Dismiss and the time when it has no room beside them. A line
 * beside a float is never too narrow for `overflow-wrap`, which breaks the word there.
 * @param {HTMLElement} card
 */
export function markFirstWord(card) {
    const text = childWithClass(card, 'toast-title') ?? childWithClass(card, 'toast-message');
    if (!text) return;
    // `textContent` joins the last word of a line with the first one of the next, when each line is an element.
    const pieces = card.ownerDocument.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    while (pieces.nextNode() && isWhitespaceText(pieces.currentNode));
    const [word] = pieces.currentNode.nodeValue?.trimStart().match(FIRST_WORD) ?? [];
    if (word) text.dataset.sbFirstWord = word;
}

/** @param {Element} message @returns {Element[]} The buttons that are not inside another button, in document order. */
function outermostButtons(message) {
    return [...message.querySelectorAll(BUTTON_SELECTOR)].filter((button) => {
        const outer = button.parentElement?.closest(BUTTON_SELECTOR);
        return !outer || !message.contains(outer);
    });
}

function isWhitespaceText(node) {
    return node.nodeType === Node.TEXT_NODE && node.textContent.trim() === '';
}

/** The buttons that follow `first` with nothing but whitespace between them, and the whitespace between them. */
function runFrom(first) {
    const run = [first];
    let pending = [];
    for (let next = first.nextSibling; next; next = next.nextSibling) {
        if (isWhitespaceText(next)) {
            pending.push(next);
        } else if (next instanceof Element && next.matches(BUTTON_SELECTOR)) {
            run.push(...pending, next);
            pending = [];
        } else {
            break;
        }
    }
    return run;
}

/**
 * Puts each run of buttons of the message in a row of its own, in the place of the run. The row is inside the element
 * that held the buttons, so the buttons stay descendants of every ancestor that the caller gave them: handlers bound on
 * a button and handlers that an ancestor delegates keep working. Only a selector that needs the button to be a direct
 * child of its old parent no longer matches. It can run again after the caller changes the content.
 * @param {Element} message The `.toast-message` element.
 */
export function arrangeButtons(message) {
    for (const row of message.querySelectorAll(`.${ACTIONS_CLASS}`)) {
        if (!row.querySelector(BUTTON_SELECTOR)) {
            row.remove();
        }
    }
    for (const button of outermostButtons(message)) {
        if (button.parentElement?.classList.contains(ACTIONS_CLASS)) {
            continue;
        }
        const row = message.ownerDocument.createElement('div');
        row.className = ACTIONS_CLASS;
        button.before(row);
        row.append(...runFrom(button));
    }
}

/** @type {WeakMap<Element, MutationObserver>} */
const notificationButtonObservers = new WeakMap();

/**
 * Stops watching a notification for dynamic button changes.
 * @param {Element | null | undefined} element
 */
export function unwatchButtons(element) {
    if (!element) {
        return;
    }
    const observer = notificationButtonObservers.get(element);
    if (observer) {
        observer.disconnect();
        notificationButtonObservers.delete(element);
    }
}

/**
 * Arranges the buttons of a notification now and whenever a caller changes its content.
 * @param {HTMLElement} element The notification.
 * @param {() => void} [onChange] Hears of each change.
 * @returns {() => void} Stops observing the notification.
 */
export function watchButtons(element, onChange = () => {}) {
    unwatchButtons(element);
    const arrange = () => {
        const message = element.querySelector(':scope > .toast-message');
        if (message) {
            arrangeButtons(message);
        }
    };
    arrange();
    if (typeof MutationObserver !== 'function') {
        return () => {};
    }
    const observer = new MutationObserver(() => {
        if (!element.isConnected) {
            unwatchButtons(element);
            return;
        }
        arrange();
        // Moving the buttons into a row is a change too, and must not start the next round.
        observer.takeRecords();
        onChange();
    });
    observer.observe(element, { childList: true, subtree: true });
    notificationButtonObservers.set(element, observer);
    return () => unwatchButtons(element);
}

// The click

/** @param {Element} element */
export function hasSelectedText(element) {
    try {
        const selection = element.ownerDocument.defaultView?.getSelection?.();
        return Boolean(selection && !selection.isCollapsed && selection.toString().trim() !== ''
            && (element.contains(selection.anchorNode) || element.contains(selection.focusNode)));
    } catch {
        return false;
    }
}

/**
 * How long the card waits before a click on it acts, in ms. The first click of a double click, which selects a word, and of a
 * triple click, which selects a paragraph, is a click on the card too, and the card must not go with the word. A click that
 * a second click or a selection follows within this time does nothing; a double click that is slower than this still
 * dismisses the card.
 */
export const CARD_CLICK_DELAY = 250;

/**
 * Whether a click on the card does anything: the message's `onclick` runs and the notification goes, or its banner just
 * goes. A message with `tapToDismiss: false` and no `onclick` is not clickable, and neither is one without an action in
 * the notification centre, where a stray click would delete it.
 * @param {Record<string, any>} options The options object that toastr's closures read.
 * @param {boolean} listed
 */
function cardClickActs(options, listed) {
    return typeof options.onclick === 'function' || (options.tapToDismiss !== false && !listed);
}

/**
 * Shows on the card whether a click on it acts. The app's "Tap to close" hint is true for a banner only.
 * @param {HTMLElement} element
 * @param {Record<string, any>} options
 * @param {{ listed?: boolean }} [place]
 */
export function markClickable(element, options, { listed = false } = {}) {
    const acts = cardClickActs(options, listed);
    element.classList.toggle('interactable', acts);
    element.classList.toggle('toast-non-interactable', !acts);
    if (!acts || listed) {
        element.removeAttribute('title');
    }
}

/**
 * Replaces toastr's click handlers on the card. toastr binds them to the whole card, so a press on a button or a link
 * dismissed the notification as well. Here a click outside every control acts, as GNOME Shell activates a banner, after
 * `CARD_CLICK_DELAY`, so that a double click and a selection to copy the text do not count as a click. The action runs at
 * most once, and not on a card that is leaving.
 * @param {any} $toast
 * @param {{ options: Record<string, any>, dismiss: () => void, isLeaving: () => boolean, isListed: () => boolean }} parts
 */
function bindCardClick($toast, { options, dismiss, isLeaving, isListed }) {
    const element = $toast[0];
    $toast.off('click');
    markClickable(element, options);
    if (!cardClickActs(options, false)) {
        return;
    }
    let timer = 0;
    let acted = false;
    let lastClick = null;
    const act = () => {
        timer = 0;
        element.removeAttribute('data-sb-acting');
        if (acted || isLeaving() || !element.isConnected || hasSelectedText(element) || !cardClickActs(options, isListed())) {
            return;
        }
        acted = true;
        runForCaller(() => options.onclick?.(lastClick));
        dismiss();
    };
    $toast.on('click', (event) => {
        const control = event.target instanceof Element ? event.target.closest(CONTROL_SELECTOR) : null;
        if (control && element.contains(control)) {
            return;
        }
        clearTimeout(timer);
        timer = 0;
        const isLaterClickOfMany = (event.originalEvent?.detail ?? event.detail ?? 0) > 1;
        const willAct = !isLaterClickOfMany && !hasSelectedText(element) && !acted && cardClickActs(options, isListed());
        element.toggleAttribute('data-sb-acting', willAct);
        if (willAct) {
            lastClick = event;
            timer = setTimeout(act, CARD_CLICK_DELAY);
        }
    });
}

/**
 * Binds what a press on an in-app notification does. Its default action and its buttons end the message, as GNOME
 * Shell's do. An action shows something in the window, so the open list closes, also when the caller took the message away
 * itself, as a link that acts as a button does.
 * @param {any} $toast
 * @param {object} message
 * @param {Record<string, any>} message.options The options object that toastr's closures read.
 * @param {boolean} message.endsWithButton False for a message that its caller ends.
 * @param {() => boolean} message.isLeaving
 * @param {() => boolean} message.isListed The card is in the centre, and not on a banner.
 * @param {() => boolean} message.isKept The store still has the message.
 * @param {() => void} message.dismiss
 * @param {() => void} message.closeList
 */
export function bindPresses($toast, { options, endsWithButton, isLeaving, isListed, isKept, dismiss, closeList }) {
    let pressedInList = false;
    const closeListIfGone = () => {
        if (pressedInList && !isKept()) {
            closeList();
        }
    };
    bindCardClick($toast, {
        options,
        isLeaving,
        isListed,
        dismiss: () => {
            dismiss();
            closeListIfGone();
        },
    });
    $toast[0].addEventListener('click', ({ target }) => {
        pressedInList = isListed() && !(target instanceof Element && target.closest('.toast-close-button'));
    }, true);
    afterPress($toast[0], (button) => {
        if (button !== null && endsWithButton && (!isListed() || isKept())) {
            dismiss();
        }
        closeListIfGone();
    });
    loadSwipes();
}

let areSwipesLoaded = false;

/** A finger can swipe a card away, once there is one. */
function loadSwipes() {
    if (areSwipesLoaded) {
        return;
    }
    areSwipesLoaded = true;
    import('./sillybunny-notification-swipe.js').catch((error) => {
        areSwipesLoaded = false;
        console.warn('[SillyBunny] The swipes of notifications did not load:', error);
    });
}

// The time of a banner

/** How soon a banner follows a pointer that leaves it (Shell's `HIDE_TIMEOUT`). */
const LEFT_TIMEOUT = 200;
/** The same for a banner that appeared under a resting pointer, and once more for a pointer that stays near (`LONGER_HIDE_TIMEOUT`). */
const LONGER_LEFT_TIMEOUT = 600;
/** How near, in px (Shell's `MOUSE_LEFT_ACTOR_THRESHOLD`). */
const NEAR_DISTANCE = 20;
/** A shorter stay of the pointer is a pass on its way to the top bar, which lies right above the banner, and not a hover. */
const HOVER_MIN_STAY = 300;
/** How long a banner waits before it looks again whether the user has let go of it. */
const RECHECK_TIMEOUT = 1000;

/** Where the pointer was last. A tap also sends mouse events, so the kind of the last pointer tells a hover from a tap. */
const pointer = { type: '', x: NaN, y: NaN };

/** @param {Document} document */
export function trackPointer(document) {
    const note = ({ pointerType, clientX, clientY }) => Object.assign(pointer, { type: pointerType, x: clientX, y: clientY });
    // WebKit reports a pointer that enters a card as entered before it reports the move, and as over the card before both.
    for (const type of ['pointerover', 'pointermove', 'pointerdown']) {
        document.addEventListener(type, note, { capture: true, passive: true });
    }
}

/**
 * Times a banner as GNOME Shell does (messageTray.js), and a toast, in place of toastr's own timers, which know one delay after a
 * hover, stop for good when a field inside the card had the focus as the time ran out, and run on when a caller removes its card. The timer stands still while the
 * pointer is over the card, a finger is on it, or the focus or a text selection is inside. A pointer that only passes over
 * the card leaves it the time that it had left; once the pointer has stayed, every later exit follows Shell.
 *
 * A real hover sends jQuery's `mouseenter` and `mouseleave` with the browser's event. The app runs the same two handlers
 * by hand, without an event, for a finger and for the focus; the banner then stays for its whole time once more.
 * @param {any} $toast
 * @param {object} options
 * @param {number} options.timeOut
 * @param {number} [options.releaseTimeOut] The call's own time after a hover, in place of Shell's.
 * @param {boolean} [options.holdOnHover]
 * @param {() => boolean} [options.isKept] A finger is on it, or it has to stay for another reason.
 * @param {() => void} options.expire
 * @param {(duration: number|null, resumes?: boolean) => void} [options.onRun] The timer runs for this long, or stands still for
 *     null. `resumes` says that it goes on from where it stood.
 * @returns {{ releaseTimeOut: number|undefined, start: (duration?: number) => void, stop: () => void, canReturn: () => boolean }} `canReturn` is false for a banner whose time is
 *     over while the pointer has not moved since: the browser reports the pointer as entering again when the banner slides, and
 *     a banner that comes back for that would have no timer.
 */
export function createBannerTimer($toast, { timeOut, releaseTimeOut, holdOnHover = true, isKept = () => false, expire, onRun = () => {} }) {
    /** @type {HTMLElement} */
    const element = $toast[0];
    let timeout = 0;
    let endsAt = 0;
    /** The app and the browser report a hover for a card in the list too, which has no time. */
    let active = false;
    /** Where the pointer was when the banner showed, until the first hover. */
    let atShow = null;
    /** Where the pointer rested or last moved on a banner that appeared under it. */
    let resting = null;
    /** Where the pointer left the banner. */
    let left = null;
    let enteredAt = 0;
    let hasStayed = false;
    /** Where the pointer was when the time ran out. */
    let atEnd = null;

    const isAt = place => pointer.x === place.x && pointer.y === place.y;
    const canReturn = () => atEnd === null || !isAt(atEnd) || hasFocus();

    const hold = () => {
        clearTimeout(timeout);
        onRun(null);
    };
    const run = (duration, resumes = false) => {
        clearTimeout(timeout);
        timeout = window.setTimeout(end, duration);
        endsAt = performance.now() + duration;
        onRun(duration, resumes);
    };
    const hasFocus = () => element.contains(element.ownerDocument.activeElement);

    function end() {
        const near = left !== null && Math.abs(pointer.x - left.x) < NEAR_DISTANCE && Math.abs(pointer.y - left.y) < NEAR_DISTANCE;
        left = null;
        if (near) {
            run(LONGER_LEFT_TIMEOUT);
        } else if (resting && !isAt(resting)) {
            resting = { ...pointer };
            run(RECHECK_TIMEOUT);
        } else if (hasFocus() || isKept() || hasSelectedText(element)) {
            run(RECHECK_TIMEOUT);
        } else {
            atEnd = { x: pointer.x, y: pointer.y };
            expire();
        }
    }

    $toast.on('mouseenter', ({ originalEvent }) => {
        if (!active || (originalEvent && (pointer.type === 'touch' || !holdOnHover || !canReturn()))) {
            return;
        }
        atEnd = null;
        left = null;
        enteredAt = performance.now();
        const appearedUnder = originalEvent && atShow !== null && (isAt(atShow)
            || element.contains(element.ownerDocument.elementFromPoint?.(atShow.x, atShow.y) ?? null));
        atShow = null;
        if (appearedUnder) {
            // The browser reports a hover though the pointer has not moved, and such a banner still has to leave.
            resting = { ...pointer };
            return;
        }
        resting = null;
        hold();
    });
    $toast.on('mouseleave', ({ originalEvent }) => {
        if (!active || atEnd !== null || (originalEvent && (pointer.type === 'touch' || !holdOnHover))) {
            return;
        }
        if (originalEvent) {
            hasStayed ||= performance.now() - enteredAt >= HOVER_MIN_STAY;
        }
        if (originalEvent && !hasStayed) {
            // The time of a banner that appeared under the pointer has not stood still.
            if (!resting) run(Math.max(0, endsAt - enteredAt), true);
        } else if (timer.releaseTimeOut !== undefined) {
            run(timer.releaseTimeOut);
        } else if (originalEvent) {
            left = { x: pointer.x, y: pointer.y };
            run(resting ? LONGER_LEFT_TIMEOUT : LEFT_TIMEOUT);
        } else {
            run(timeOut);
        }
        resting = null;
    });

    const timer = {
        releaseTimeOut,
        start(duration = timeOut) {
            atShow = Number.isFinite(pointer.x) && pointer.type !== 'touch' ? { x: pointer.x, y: pointer.y } : null;
            left = null;
            resting = null;
            hasStayed = false;
            atEnd = null;
            active = true;
            run(duration);
        },
        stop() {
            active = false;
            hold();
        },
        canReturn,
    };
    return timer;
}

// The store

/**
 * Where a message is. It is in one of these places from its call to its end, and only the queue moves it
 * (sillybunny-toast-motion.js); everything else reads it.
 */
export const MESSAGE = Object.freeze({
    /** Made, and hidden until its turn comes. */
    WAITING: 'waiting',
    SHOWN: 'shown',
    /** Its leave animation plays, or the list plays its own; `goesTo` says where that ends. */
    LEAVING: 'leaving',
    /** Its card is in the list of the notification centre. */
    LISTED: 'listed',
    /** Its banner is over and its work goes on. Its card is in the centre too, apart from the list. */
    RUNNING: 'running',
    GONE: 'gone',
});

/** How many notifications the centre keeps. */
export const NOTIFICATION_LIMIT = 50;
const DO_NOT_DISTURB_KEY = 'sb-do-not-disturb';
/** How long, in ms, the changes of a burst wait for each other before the browser's storage gets them. */
const WRITE_DELAY = 100;
/** How long, in ms, after it said that it goes the page has to be there to count as one that stays: the user can decide to, and a download is no other page. */
const LEAVE_TIME = 10_000;
/** What a page that did not say so (Safari on iOS) reports in its last moment, in ms, comes from its end. */
const LAST_MOMENT = 1000;

/**
 * @typedef {object} Message One message, from its call to its end.
 * @property {any} $toast The jQuery element toastr returned.
 * @property {HTMLElement} element
 * @property {string} form
 * @property {string} state Where it is, one of `MESSAGE`.
 * @property {string} [goesTo] Where a message that leaves will be: `LISTED`, `RUNNING` or `GONE`.
 * @property {boolean} [canReturn] A pointer that comes over a message that leaves brings it back. Its time was over, and nobody took it away.
 * @property {boolean} [isUntold] Its caller took it away, and does not hear of its end.
 * @property {boolean} [isReplaced] A newer message took its place while the user held it, so it goes with its banner.
 * @property {Function} [endInToastr] toastr's own end of a message that it made without the wrapper.
 *
 * What follows is unset for such a message.
 * @property {Record<string, any>} options The options object that toastr's own closures read.
 * @property {Record<string, any>} [response] What toastr publishes about the message.
 * @property {string} type
 * @property {any} message What the caller passed as the text.
 * @property {string} [about] What the message is about, as its call says it.
 * @property {import('./sillybunny-toast-form.js').MessageSource|null} from Who or what it is about.
 * @property {string|null} words What it says. Null when it has something of its own, so that no other message is a repeat of it.
 * @property {() => { title: string, text: string }} texts What it says, as text.
 * @property {ReturnType<typeof import('./sillybunny-notification-storage.js').readKept>} kept What a load of the page needs beside the words, or false for a message that
 *     would mean nothing after it.
 * @property {boolean} hasCallbacks Its call has functions that hear of this message.
 * @property {boolean} high The toast asked to show at once.
 * @property {number} urgency The place of a notification that waits: critical, then `priority: 'high'`, then the rest.
 * @property {boolean} routine An info or success message that asks for nothing and leaves by itself.
 * @property {boolean} critical An error or a warning that the caller made stay with a timeOut of 0.
 * @property {number|undefined} raisedAt When it happened, for a message that the server kept until now. It goes into the list at
 *     that time and shows no banner.
 * @property {boolean} persistent The caller made it stay with a timeOut of 0.
 * @property {boolean} work It stands for work that runs, which only its caller ends.
 * @property {boolean} canDismiss Nobody knows whether its caller ends it, because an extension or a script of the user made it.
 * @property {() => void} [unwatchShare]
 * @property {boolean} [hasNoToast] It stands for work that raised no message (`addWork()`), so no call of toastr ends it.
 * @property {boolean} [isMedia] It plays, so it has no progress to show.
 * @property {boolean} [isSilent] The ring does not show it.
 * @property {boolean} [isAside] It shows at once and holds no place, so it does not keep the messages behind it waiting.
 * @property {boolean} [resumed] The toast was shown and pushed back by a high-priority toast.
 * @property {boolean} [bannered] It has been on screen.
 * @property {number} timeOut
 * @property {number|undefined} extendedTimeOut Of a notification: the call's own value only.
 * @property {number} [shownAt]
 * @property {boolean} [hurried] The toast leaves early, because another one waits.
 * @property {ReturnType<typeof createBannerTimer>} [timer] Unset for a message that stays until its caller ends it.
 * @property {() => void} dismiss Takes the message away for good, wherever it is.
 * @property {Function|undefined} onShown
 * @property {boolean} [isShownTold]
 * @property {boolean} [isEndTold]
 */

/**
 * @typedef {object} RaisedNotification What the store needs to know of a message.
 * @property {HTMLElement|null} element The live card. Null for an entry from before the last load of the page, until the list opens.
 * @property {string} state Where it is, one of `MESSAGE`.
 * @property {string} [goesTo] Where it is when it has left: in the list, or gone.
 * @property {import('./sillybunny-toast-form.js').MessageSource|null} [from] Who or what it is about.
 * @property {boolean} critical It stays until it is dismissed, and shows its banner under Do Not Disturb.
 * @property {boolean} routine It goes with its banner, and enters the list only when it had none.
 * @property {number} [raisedAt] When it happened, if that is not now.
 * @property {boolean} [bannered] Its banner has been on screen.
 * @property {boolean} [work] It stands for work that runs until its caller ends it.
 * @property {boolean} [isSilent] The ring at the title does not show it.
 * @property {boolean} [isAside] It shows at once and holds no place in the queue.
 * @property {() => void} dismiss Takes the message away for good, wherever it is.
 */

/**
 * @typedef {object} NotificationRecord
 * @property {RaisedNotification} entry
 * @property {number} time When it was raised or last repeated.
 * @property {boolean} [seen] The open list has drawn it.
 * @property {string} [key] Its key in the browser's storage.
 * @property {string} [stored] What the storage has of it.
 */

/**
 * @typedef {object} NotificationView The open list.
 * @property {(record: NotificationRecord) => void} arrive A card has come into the list.
 * @property {(element: HTMLElement, remove: () => void, options: { animate: boolean, next: HTMLElement|null }) => void} leave A card
 *     goes, or its caller has removed it already; `remove` takes it out of the page. The oldest entry of a full list goes without
 *     motion, because it is out of sight and the check would lay out the page for each message. `next` is the entry after it, or
 *     before it if it was the last.
 * @property {() => void} close
 */

/**
 * How far a piece of work is. Its caller writes a number from 0 to 1 into `data-sb-progress` of the card, at any time. A text such as
 * "13/40" or "33%" is read for a caller that cannot be changed.
 * @param {HTMLElement} element
 * @returns {number|null} Null when it does not say.
 */
export function readShare(element) {
    const { sbProgress } = element.dataset;
    if (sbProgress !== undefined) {
        const share = Number.parseFloat(sbProgress);
        return Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : null;
    }
    const text = element.querySelector('.toast-message')?.textContent ?? '';
    const [, done, all] = /(\d+)\s*\/\s*(\d+)/.exec(text) ?? /()(\d+)\s*%/.exec(text) ?? [];
    if (all === undefined) {
        return null;
    }
    const share = done ? Number(done) / Number(all) : Number(all) / 100;
    return share <= 1 ? share : null;
}

/** Tells when how far a piece of work is may have changed. @param {HTMLElement} element @param {() => void} changed @returns {() => void} Stops watching. */
export function watchShare(element, changed) {
    if (typeof MutationObserver !== 'function') {
        return () => {};
    }
    let last = readShare(element);
    const observer = new MutationObserver(() => {
        const share = readShare(element);
        if (share !== last) {
            last = share;
            changed();
        }
    });
    observer.observe(element, { attributes: true, attributeFilter: ['data-sb-progress'], childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
}

function readDoNotDisturb() {
    try {
        return localStorage.getItem(DO_NOT_DISTURB_KEY) === 'true';
    } catch {
        return false;
    }
}

/** The message is gone, or on its way out for good. */
const isOver = ({ state, goesTo }) => state === MESSAGE.GONE || (state === MESSAGE.LEAVING && goesTo === MESSAGE.GONE);
const isListed = ({ entry }) => entry.state === MESSAGE.LISTED;

/**
 * What a message says, for `repeats()`.
 * @typedef {object} Said
 * @property {string} [about] What the message is about, as its call says it with the option of that name: a string such as
 *     `chat:Maren.png/2026-12-29`.
 * @property {string|null} words `wordsOf()` the message as it was raised.
 * @property {boolean} critical
 * @property {boolean} [work] Two pieces of work are two, whatever they say.
 * @property {string} type
 * @property {() => { title: string, text: string }} texts What it says, as text.
 */

/** @param {any} about The option of a call. A caller can pass anything. @returns {string|undefined} */
export const aboutOf = about => (typeof about === 'string' && about.trim() !== '' ? about : undefined);

/**
 * The type, title and text of a message. Null when it has something of its own that they do not name: something to do, or a
 * function of its caller, who waits for this message and not for one like it.
 * @param {{ element: HTMLElement, type: string, options: Record<string, any>, hasCallbacks: boolean }} message
 * @returns {string|null}
 */
export function wordsOf({ element, type, options, hasCallbacks }) {
    const offers = [...element.querySelectorAll(`${CONTROL_SELECTOR}, a`)].some(control => !control.closest('.toast-close-button'));
    if (hasCallbacks || offers) {
        return null;
    }
    return [type, ...[childWithClass(element, options.titleClass ?? 'toast-title'), messageOf(element, options)].map(part => part?.innerHTML.trim())].join('\u0000');
}

/** What a message says, as text. @param {{ element: HTMLElement, options: Record<string, any> }} message */
export function textsOf({ element, options }) {
    const title = textOf(childWithClass(element, options.titleClass ?? 'toast-title')).replaceAll('\n', ' ');
    return { title, text: textOf(messageOf(element, options)) };
}

/**
 * Whether a message says again what an older one says. What the calls say that they are about decides: two states with the same
 * words are then two messages, and one state with new words is one. Without it the words decide, because the same failure again is
 * the same message, and an ordinary message is no repeat of a critical one.
 * @param {Said} newer
 * @param {Said & { state: string, goesTo?: string, isReplaced?: boolean, isFromBefore?: boolean, element: HTMLElement, options: Record<string, any>, hasCallbacks: boolean }} older
 */
export function repeats(newer, older) {
    if (isOver(older) || older.isReplaced || newer.work || older.work) {
        return false;
    }
    if (newer.about || older.about) {
        return newer.about === older.about;
    }
    if (newer.words === null || older.words === null || (older.critical && !newer.critical)) {
        return false;
    }
    if (older.isFromBefore) {
        // Its text is all that is left of it.
        const [again, before] = [newer, older].map(({ type, texts }) => [type, texts().title, texts().text].join('\u0000'));
        return again === before;
    }
    // A caller can change its card after the call, so one with the same words is read once more.
    return newer.words === older.words && wordsOf(older) === newer.words;
}

/**
 * What the browser's storage keeps of a message: what the list has of it, or will have when its banner is over.
 * @param {NotificationRecord} record
 * @returns {import('./sillybunny-notification-storage.js').KeptNotification|null} Null for a message that has no place there.
 */
function describe({ entry, time, seen }) {
    const { type, about, from, critical, work, isAside, isReplaced, isFromBefore, texts, kept } = /** @type {any} */ (entry);
    if (!kept || work || isAside || isReplaced || isOver(entry) || (entry.state !== MESSAGE.LISTED && entry.routine)) {
        return null;
    }
    const { title, text } = texts();
    // A caller can add a button to its card after the call.
    const hasOwn = (isFromBefore ? entry.words : wordsOf(/** @type {any} */ (entry))) === null;
    return title || text ? { type, title, text, time, ...kept, ...(seen && { seen }), ...(critical && { critical }), ...(hasOwn && { hasOwn }), ...(about && { about }), ...(from && { from }) } : null;
}

/**
 * The notifications that the user has not dismissed, newest first. The queue raises each message here and asks whether its banner
 * may show; once the banner is over, the card goes into the list. The browser's storage has a copy, for the next load of the page.
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {(notification: import('./sillybunny-notification-storage.js').KeptNotification) => RaisedNotification} [options.revive] Makes an entry of
 *     what the storage has, without a card.
 * @param {(entry: any) => void} [options.takeBanner] Ends a banner at once and puts its card into the list.
 * @param {(entry: any) => void} [options.retireBanner] Lets a banner go because Do Not Disturb is on now.
 * @param {() => void} [options.findLost] Looks for messages whose card a caller has removed.
 */
export function createNotificationStore({ limit = NOTIFICATION_LIMIT, revive, takeBanner = () => {}, retireBanner = () => {}, findLost = () => {} } = {}) {
    let storage = createNotificationStorage();
    /** @type {NotificationRecord[]} */
    let records = [];
    /** @type {Set<(change?: { hasLoaded?: boolean }) => void>} */
    const listeners = new Set();
    /** @type {NotificationView|null} */
    let view = null;
    let doNotDisturb = readDoNotDisturb();
    /**
     * The element of the centre and the list in it. Both are in the page from the start: a caller can remove its own card
     * from the list at any time, and an element that comes into the body later restyles the whole page.
     */
    let panel = null;
    let list = null;
    let workshop = null;
    let isTrimming = false;
    let hasUnloaded = false;
    let askedTurn = 0;
    let answeredTurn = 0;
    const cardObserver = typeof MutationObserver === 'function' ? new MutationObserver(() => findLost()) : null;

    /** The records whose copy in the storage can be out of date. @type {Set<NotificationRecord>} */
    const changed = new Set();
    let writeTimer = 0;
    /**
     * The page has said that it goes. Its requests fail because of that, so what it reports from now on is over with it, and the storage
     * stays as it is.
     */
    let isLeaving = false;
    let leaveTimer = 0;

    const find = element => records.find(record => record.entry.element === element);
    const listed = () => records.filter(isListed);
    const working = () => records.filter(({ entry }) => entry.work && !isOver(entry)).map(({ entry }) => entry);
    const announce = (change = undefined) => listeners.forEach(listener => listener(change));

    /** @param {NotificationRecord|undefined} record */
    function noteChange(record) {
        if (record && storage.isOpen) {
            changed.add(record);
            scheduleWrite();
        }
    }

    function scheduleWrite() {
        if (!isLeaving && changed.size > 0) {
            writeTimer ||= window.setTimeout(writeChanges, WRITE_DELAY);
        }
    }

    function writeChanges() {
        clearTimeout(writeTimer);
        writeTimer = 0;
        const current = new Set(records);
        changed.forEach(record => storage.save(record, current.has(record) ? describe(record) : null));
        changed.clear();
    }

    function leave() {
        writeChanges();
        isLeaving = true;
        clearTimeout(leaveTimer);
        leaveTimer = window.setTimeout(stay, LEAVE_TIME);
    }

    function stay() {
        clearTimeout(leaveTimer);
        isLeaving = false;
        scheduleWrite();
    }

    /** The page goes. The browser can bring it back as it was. */
    function hide() {
        if (!isLeaving) {
            writeChanges();
            records.filter(({ time }) => time > Date.now() - LAST_MOMENT).forEach((record) => {
                storage.save(record, null);
                changed.add(record);
            });
            isLeaving = true;
        }
    }

    /** @param {NotificationRecord} record @param {{ isLast?: boolean }} [options] `isLast` puts it after the ones of the same moment. */
    function addInOrder(record, { isLast = false } = {}) {
        const place = records.findIndex(({ time }) => time < record.time || (time === record.time && !isLast));
        records.splice(place === -1 ? records.length : place, 0, record);
    }

    function getList() {
        if (!list) {
            panel = document.createElement('div');
            panel.id = 'sb-notification-centre';
            panel.hidden = true;
            list = document.createElement('div');
            list.id = 'sb-notification-list';
            workshop = document.createElement('div');
            workshop.id = 'sb-running-work';
            workshop.hidden = true;
            panel.append(workshop, list);
            cardObserver?.observe(list, { childList: true });
            cardObserver?.observe(workshop, { childList: true });
        }
        if (!panel.isConnected) {
            document.body.append(panel);
        }
        return list;
    }

    /** @param {NotificationRecord} record */
    function placeInOrder(record) {
        const parent = getList();
        const next = records.slice(records.indexOf(record) + 1).find(other => other.entry.element?.parentElement === parent);
        parent.insertBefore(record.entry.element, next?.entry.element ?? null);
    }

    /** An entry has come into the list, and the oldest one goes if that is full. A critical one stays, and so does the last of the others. */
    function trim() {
        const entries = listed();
        const ordinary = entries.filter(({ entry }) => !entry.critical);
        if (entries.length > limit && ordinary.length > 1) {
            isTrimming = true;
            ordinary.at(-1).entry.dismiss();
            isTrimming = false;
        }
    }

    /** @param {HTMLElement} element @returns {HTMLElement|null} */
    function neighbourOf(element) {
        const index = records.findIndex(record => record.entry.element === element);
        const beside = records.slice(index + 1).find(isListed) ?? records.slice(0, Math.max(0, index)).findLast(isListed);
        return beside?.entry.element ?? null;
    }

    /** @param {boolean} value */
    function applyDoNotDisturb(value) {
        doNotDisturb = value;
        if (value) {
            records.filter(({ entry }) => !entry.critical && !entry.isAside && (entry.state === MESSAGE.WAITING || entry.state === MESSAGE.SHOWN))
                .reverse().forEach(({ entry }) => retireBanner(entry));
        }
        announce();
    }

    const store = {
        /** Puts the list into the page and follows Do Not Disturb of the browser's other tabs. */
        start() {
            getList();
            window.addEventListener('beforeunload', leave);
            window.addEventListener('pagehide', hide);
            window.addEventListener('pageshow', stay);
            window.addEventListener('storage', ({ key }) => {
                if (key === DO_NOT_DISTURB_KEY) {
                    applyDoNotDisturb(readDoNotDisturb());
                }
            });
        },
        /**
         * Finds the entries that this browser stored for the account under the same start of the server, and stores the new ones there from now
         * on. A server that was started again while the page is open changes nothing in the list.
         * @param {{ handle: string, created?: number, run: string }} page
         */
        follow(page) {
            const isFirst = !storage.isOpen;
            writeChanges();
            storage.open(page, records);
            if (!isFirst) {
                return;
            }
            records.forEach(noteChange);
            for (const { key, stored, notification } of storage.load(limit - listed().length)) {
                const entry = revive(notification);
                const record = { entry, key, stored, time: notification.time, seen: notification.seen };
                // Two tabs can have told the same, and this page can have told it again already.
                if (records.some(({ entry: newer }) => repeats(/** @type {any} */ (newer), /** @type {any} */ (entry)))) {
                    noteChange(record);
                } else {
                    addInOrder(record, { isLast: true });
                }
            }
            announce({ hasLoaded: true });
        },
        /** @param {RaisedNotification} entry */
        raise(entry) {
            const record = { entry, time: entry.raisedAt ?? Date.now() };
            addInOrder(record);
            noteChange(record);
            announce();
        },
        /** What the storage has to know of the entry has changed. @param {RaisedNotification} entry */
        noteChange: entry => noteChange(records.find(record => record.entry === entry)),
        /** The open list has drawn the entry. @param {NotificationRecord} record */
        see(record) {
            if (!record.seen) {
                record.seen = true;
                noteChange(record);
            }
        },
        /** The message was raised again while its banner shows or waits. */
        renew(element) {
            const record = find(element);
            if (record) {
                record.time = Date.now();
                records = [record, ...records.filter(other => other !== record)];
                noteChange(record);
            }
        },
        /** @param {RaisedNotification} entry */
        allowsBanner: entry => view === null && (!doNotDisturb || entry.critical),
        /** Puts a card whose message is `LISTED` now into the list, at its place in time, and one that is `RUNNING` with the other work. */
        enter(element) {
            const record = find(element);
            if (!record) {
                return;
            }
            if (record.entry.state === MESSAGE.RUNNING) {
                getList();
                workshop.append(element);
                announce();
                return;
            }
            if (view) {
                view.arrive(record);
            } else {
                placeInOrder(record);
            }
            trim();
            announce();
        },
        has(element) {
            const record = find(element);
            return record !== undefined && !isOver(record.entry);
        },
        isListed: element => listed().some(({ entry }) => entry.element === element),
        isRunning: element => working().some(entry => entry.element === element && entry.state === MESSAGE.RUNNING),
        /** Takes the card of an entry that is `LEAVING` out of the list, with the motion of the open list. */
        remove(element, remove) {
            if (view && element && element.parentElement !== workshop) {
                view.leave(element, remove, { animate: !isTrimming, next: neighbourOf(element) });
            } else {
                remove();
            }
        },
        /** The message is gone. @param {RaisedNotification} entry */
        forget(entry) {
            const record = records.find(other => other.entry === entry);
            if (record) {
                noteChange(record);
                records = records.filter(other => other !== record);
                announce();
            }
        },

        // What the title and the list use

        get list() {
            return getList();
        },
        /** The hidden element that holds the cards of running work. The centre draws a row from each. */
        get workshop() {
            getList();
            return workshop;
        },
        /** The messages that name who or what they are about, and whose card has no picture of it yet. */
        get unpictured() {
            return records.map(({ entry }) => entry).filter(({ element }) => element?.dataset.sbPicture === '');
        },
        /** The messages of running work, also while their banner shows. */
        get works() {
            return working();
        },
        /**
         * What the ring at the title shows.
         * @returns {{ count: number, share: number|null }} `share` is how far all of it is, from 0 to 1, or null when one does not say.
         */
        get running() {
            const shares = working().filter(({ isSilent }) => !isSilent).map(({ element }) => readShare(element));
            const isKnown = shares.length > 0 && !shares.includes(null);
            return { count: shares.length, share: isKnown ? shares.reduce((sum, share) => sum + share, 0) / shares.length : null };
        },
        /** The element of the centre, which holds nothing but the cards until the centre is opened. */
        get panel() {
            getList();
            return panel;
        },
        /** @returns {NotificationRecord[]} The entries of the list, newest first. */
        get entries() {
            return listed();
        },
        placeInOrder,
        /** Cards wait in this holder on their way into the list, and a caller can remove its own card there too. @param {HTMLElement} holder */
        watchHolder(holder) {
            cardObserver?.observe(holder, { childList: true });
        },
        /** What stands beside the title: Do Not Disturb, or whether the closed list has an entry that it has not drawn. */
        get indicator() {
            if (doNotDisturb) {
                return 'dnd';
            }
            return hasUnloaded || (view === null && records.some(record => isListed(record) && !record.seen)) ? 'unseen' : 'none';
        },
        /**
         * Hears whether the server has entries that the user has not seen, which load when the list opens. Call it before the request
         * that asks the server: an answer that a later one has overtaken changes nothing.
         * @returns {(value: boolean) => void}
         */
        expectUnloaded() {
            const turn = ++askedTurn;
            return (value) => {
                if (turn < answeredTurn) {
                    return;
                }
                answeredTurn = turn;
                hasUnloaded = value;
                announce();
            };
        },
        get doNotDisturb() {
            return doNotDisturb;
        },
        setDoNotDisturb(value) {
            try {
                localStorage.setItem(DO_NOT_DISTURB_KEY, String(value));
            } catch {
                // Without storage it holds until the page is reloaded.
            }
            applyDoNotDisturb(value);
        },
        /** Every banner on screen or waiting goes into the list, and no banner shows until `close()`. @param {NotificationView} openView */
        open(openView) {
            records.filter(record => !isListed(record) && record.entry.state !== MESSAGE.RUNNING && !isOver(record.entry)).reverse().forEach(({ entry }) => takeBanner(entry));
            view = openView;
            announce();
        },
        /** A routine message whose banner had shown goes now, as it would have gone with its banner. */
        close() {
            view = null;
            listed().filter(({ entry }) => entry.routine && entry.bannered).forEach(({ entry }) => entry.dismiss());
            announce();
        },
        /** An action of an entry shows something in the window, so the list gives way to it (GNOME Shell's `closeCalendar()`). */
        closeView: () => view?.close(),
        clear: () => listed().forEach(({ entry }) => entry.dismiss()),
        /**
         * @param {(change?: { hasLoaded?: boolean }) => void} listener Runs when the entries, the indicator or Do Not Disturb change. `hasLoaded` says that
         *     the entries from before the last load of the page have come.
         * @returns {() => void}
         */
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        reset() {
            clearTimeout(writeTimer);
            clearTimeout(leaveTimer);
            writeTimer = 0;
            isLeaving = false;
            changed.clear();
            storage = createNotificationStorage();
            records = [];
            view = null;
            hasUnloaded = false;
            doNotDisturb = readDoNotDisturb();
            list?.replaceChildren();
            workshop?.replaceChildren();
        },
        /** How far a piece of work is has changed. */
        announce,
    };
    return store;
}

// What assistive technology hears

/** Where a message is said, by how it asks to be heard. @type {Map<string, HTMLElement>} */
const voices = new Map();
/** The last message of a burst is said, this long after it, so that the ones before it cost nothing. */
const VOICE_PAUSE = 50;
/** A live region says what changes in it once it is in the page, so the words come a moment after it. */
const VOICE_DELAY = 100;
let speaking = 0;

/** An element that comes into the page or moves in it restyles all of the page, so a voice moves only between the page and a dialog. */
function placeVoice(kind) {
    const voice = voices.get(kind) ?? document.createElement('div');
    if (!voices.has(kind)) {
        voices.set(kind, voice);
        voice.className = 'sr-only';
        voice.setAttribute('aria-live', kind);
    }
    // A modal dialog silences everything outside it.
    const host = getTopmostDialog() ?? document.body;
    if (voice.parentElement !== host) {
        host.append(voice);
    }
    return voice;
}

/**
 * Says a message that shows no banner, because the list is open or Do Not Disturb is on. toastr has set on the card how a message of
 * its kind asks to be heard.
 * @param {HTMLElement} element
 */
export function announceMessage(element) {
    const kind = element.getAttribute('aria-live') ?? 'polite';
    clearTimeout(speaking);
    speaking = window.setTimeout(() => {
        const voice = placeVoice(kind);
        voice.replaceChildren();
        speaking = window.setTimeout(() => {
            const lines = ['toast-title', 'toast-message'].map(name => childWithClass(element, name)?.textContent.trim()).filter(Boolean);
            voice.replaceChildren(...lines.map((line) => {
                const paragraph = document.createElement('p');
                paragraph.textContent = line;
                return paragraph;
            }));
        }, VOICE_DELAY);
    }, VOICE_PAUSE);
}

// The motion

/** @type {WeakMap<HTMLElement, { animations: Animation[], cancel: () => void }>} */
const playing = new WeakMap();

/** Cancels the animations that this module runs on the element. */
export function stopNotificationMotion(element) {
    playing.get(element)?.cancel();
}

/**
 * Plays several animations of one element together, each with its own easing, as GNOME Shell animates opacity and
 * position with different curves. `onFinish` runs when all have finished, `onEnd` when they finish or are cancelled.
 * Without WAAPI or a connected element both run at once.
 * @param {HTMLElement} element
 * @param {{ keyframes: Keyframe[], easing: string, fill?: FillMode }[]} effects
 * @param {{ onFinish?: (() => void)|null, onEnd?: (() => void)|null }} [callbacks]
 */
function playTogether(element, effects, { onFinish = null, onEnd = null } = {}) {
    stopNotificationMotion(element);
    if (typeof element.animate !== 'function' || !element.isConnected) {
        onFinish?.();
        onEnd?.();
        return;
    }
    const animations = effects.map(({ keyframes, easing, fill }) => element.animate(keyframes, { duration: MOTION_NOTIFICATION, easing, fill }));
    let ended = false;
    const end = () => {
        if (!ended) {
            ended = true;
            playing.delete(element);
            onEnd?.();
        }
    };
    const record = {
        animations,
        cancel() {
            end();
            for (const animation of animations) {
                animation.cancel();
            }
        },
    };
    playing.set(element, record);
    for (const animation of animations) {
        // One that something else cancels takes the others with it: a fade that is over would leave the element invisible.
        animation.oncancel = () => playing.get(element) === record && record.cancel();
    }
    Promise.all(animations.map(animation => animation.finished)).then(() => {
        if (playing.get(element) !== record) {
            return;
        }
        // The end state is committed before the fill is dropped, in one task, so nothing flashes.
        onFinish?.();
        end();
        for (const animation of animations) {
            animation.cancel();
        }
    }).catch(() => {});
}

/** Sideways a card is out of sight at this share of its width (GNOME's mobile Shell). */
export const SWIPE_FADED_AT = 0.7;

/**
 * Where a finger has a card.
 * @typedef {object} CardSwipe
 * @property {'x'|'y'} axis
 * @property {number} offset How far the card is from its place, in px.
 * @property {number} size The width or the height of the card, which is how far it goes.
 * @property {1|-1} direction Where it goes from there.
 */

/** @type {WeakMap<Element, CardSwipe>} */
const swipes = new WeakMap();

/** @param {CardSwipe} swipe @param {number} offset @returns {{ transform: string, opacity: number }} */
function swipedTo({ axis, size }, offset) {
    return axis === 'x'
        ? { transform: `translateX(${offset}px)`, opacity: Math.max(0, 1 - Math.abs(offset) / (size * SWIPE_FADED_AT)) }
        : { transform: `translateY(${offset}px)`, opacity: 1 };
}

/** Puts a card where the finger has it. It stays there until `takeSwipe()`. @param {HTMLElement} card @param {CardSwipe} swipe */
export function drawSwipe(card, swipe) {
    if (!swipes.has(card)) {
        card.style.setProperty('will-change', 'transform, opacity');
    }
    swipes.set(card, swipe);
    for (const [property, value] of Object.entries(swipedTo(swipe, swipe.offset))) {
        card.style.setProperty(property, String(value));
    }
}

/** @param {Element} card */
export const isSwiped = card => swipes.has(card);

/**
 * Takes a card out of the hand of the finger, because it goes back, leaves or comes into the list.
 * @param {HTMLElement} card
 * @returns {{ transform: string, opacity: number }[]|null} From where to where the card moves when it leaves. Null for a card that no
 *     finger has moved.
 */
export function takeSwipe(card) {
    const swipe = swipes.get(card);
    if (!swipe) {
        return null;
    }
    swipes.delete(card);
    for (const property of ['transform', 'opacity', 'will-change']) {
        card.style.removeProperty(property);
    }
    const from = swipedTo(swipe, swipe.offset);
    return [from, prefersReducedMotion() ? { ...from, opacity: 0 } : swipedTo(swipe, swipe.direction * swipe.size)];
}

/**
 * Keeps the touch that swipes a card in this holder from scrolling. Safari can begin to scroll in the middle of a move sideways, and
 * Chromium drops the tap after a flick that the page has not cancelled. The `touchstart` stays, or no press and no scroll would come of it.
 * @param {HTMLElement} holder
 */
export function holdSwipedTouch(holder) {
    holder.addEventListener('touchmove', cancelSwipedTouch, { passive: false });
}

/** @param {TouchEvent} event */
function cancelSwipedTouch(event) {
    const card = event.target instanceof Element ? event.target.closest('.sb-form-notification') : null;
    if (card && isSwiped(card) && event.cancelable) {
        event.preventDefault();
    }
}

/**
 * How far the notification is from its place when it starts and ends: one height, beyond the edge it sits at.
 * `offsetHeight` is the layout height, which a scale that is running does not change.
 */
function slideOffset(element, edge) {
    const height = element.offsetHeight || element.getBoundingClientRect().height || 0;
    return edge === 'bottom' ? height : -height;
}

/**
 * GNOME Shell's banner comes in over 200ms: opacity with ease-out-quad, and, at the same time, a slide from one height
 * beyond its edge and a scale from 0.9 about its centre with ease-out-back. Under reduced motion it fades.
 * @param {HTMLElement} element
 * @param {'top'|'bottom'} edge
 * @param {{ complete?: (() => void)|null }} [callbacks]
 */
export function playNotificationEnter(element, edge, { complete = null } = {}) {
    const fade = { keyframes: [{ opacity: 0 }, { opacity: 1 }], easing: MOTION_EASE_OUT_QUAD };
    const effects = prefersReducedMotion()
        ? [fade]
        : [fade, { keyframes: [{ transform: `translateY(${slideOffset(element, edge)}px) scale(0.9)` }, { transform: 'none' }], easing: MOTION_EASE_OUT_BACK }];
    playTogether(element, effects, { onFinish: complete });
}

/**
 * It leaves over 200ms: opacity and a slide back by its own height, both with ease-out-back, and no scale. Under
 * reduced motion it fades. One that a finger has moved goes on from there.
 * @param {HTMLElement} element
 * @param {'top'|'bottom'} edge
 * @param {{ onFinish?: (() => void)|null, onEnd?: (() => void)|null }} callbacks
 */
export function playNotificationLeave(element, edge, { onFinish = null, onEnd = null } = {}) {
    const swiped = takeSwipe(element);
    if (swiped) {
        playTogether(element, [{ keyframes: swiped, easing: MOTION_EASE_OUT_QUAD, fill: 'forwards' }], { onFinish, onEnd });
        return;
    }
    const reduced = prefersReducedMotion();
    const effects = [{ keyframes: [{ opacity: 1 }, { opacity: 0 }], easing: reduced ? MOTION_EASE_OUT_QUAD : MOTION_EASE_OUT_BACK, fill: /** @type {FillMode} */ ('forwards') }];
    if (!reduced) {
        effects.push({ keyframes: [{ transform: 'none' }, { transform: `translateY(${slideOffset(element, edge)}px)` }], easing: MOTION_EASE_OUT_BACK, fill: 'forwards' });
    }
    playTogether(element, effects, { onFinish, onEnd });
}

/** How long a card is lit that came or changed where the user can see it. */
const FLASH_TIME = 900;

/** Lights a card once (`.sb-form-notification::after`). @param {HTMLElement} element */
export function flash(element) {
    if (typeof element.animate === 'function') {
        element.animate([{ opacity: 0.16 }, { opacity: 0 }], { duration: prefersReducedMotion() ? MOTION_NOTIFICATION : FLASH_TIME, easing: 'ease-in-out', pseudoElement: '::after' });
    }
}

/** The top of a child in layout px from the window: a transform that is running does not move it. */
function layoutTop(child, container) {
    return container.getBoundingClientRect().top + child.offsetTop;
}

/**
 * Runs a change that moves the other notifications of the stack (one comes, one goes) and slides each of them from its
 * old place to its new one over 200ms with ease-out-quad. Only position moves. The slide uses the `translate`
 * property, which adds to the `transform` of an enter or leave that may be running.
 * @param {HTMLElement} element The notification that comes or goes. It does not take part in the slide.
 * @param {() => void} change
 */
export function shiftOthersAround(element, change) {
    const container = element.parentElement;
    if (!container || prefersReducedMotion() || typeof element.animate !== 'function') {
        change();
        return;
    }
    const before = new Map([...container.children]
        .filter(child => child !== element && child instanceof HTMLElement && child.getClientRects().length > 0)
        .map(child => [child, layoutTop(/** @type {HTMLElement} */ (child), container)]));
    change();
    for (const [child, top] of before) {
        const delta = top - layoutTop(/** @type {HTMLElement} */ (child), container);
        if (child.isConnected && Math.abs(delta) >= 1) {
            child.animate([{ translate: `0 ${delta}px` }, { translate: '0 0' }], { duration: MOTION_NOTIFICATION, easing: MOTION_EASE_OUT_QUAD, composite: 'add' });
        }
    }
}
