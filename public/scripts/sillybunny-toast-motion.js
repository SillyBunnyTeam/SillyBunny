/*
 * SillyBunny toast motion and queues (AdwToast, AdwToastOverlay).
 * Upstream toastr animates with jQuery fadeIn/fadeOut (script.js toastr.options). Instead of editing
 * that file, this registers jQuery methods that use the shared WAAPI helpers and points toastr at
 * them, re-applying the names whenever upstream reassigns toastr.options.
 *
 * The wrapper of toastr.info/success/warning/error makes every toast hidden and held, so the jQuery element that
 * the caller receives is always real, and decides its form on that element (sillybunny-toast-form.js). A toast moves
 * into #sb-toast-overlay, an in-app notification stays in toastr's own #toast-container. Each form has a queue of its
 * own that shows one message at a time. A message that waits stays hidden, with no hide timer, until it is its turn. A
 * message that a caller made to stay until its work ends (timeOut 0) is never held back, because it would hold every
 * later message behind it for as long as it stays.
 *
 * Each message has one record, whose `state` says where it is (`MESSAGE`). The functions under "The life of a message" are
 * the only ones that change it, and what the queues, the list and toastr's callbacks need to know is read from it. toastr
 * makes the element and runs the timer of a toast; the end of a message, with `onHidden` and the published response, is
 * this module's.
 *
 * The time of an in-app notification follows one rule. Its banner leaves after 4 seconds and the notification centre
 * keeps the message (`notificationStore`). A `timeOut` of 0 in the call turns that off: an error or a warning is then
 * critical and stays until it is dismissed, and an info or success message is progress, which its caller ends and the
 * centre never keeps.
 *
 * A toast moves as libadwaita's AdwToastOverlay moves it: in, it slides out of the edge it sits at (that edge clips it,
 * see the overlay's clip-path), with no fade; out, it fades and scales to 0.95. An in-app notification moves as GNOME
 * Shell's banner does (sillybunny-toast-notification.js). Under reduced motion both fade.
 */

import { MOTION_EASE, MOTION_EASE_OUT_CUBIC, MOTION_SURFACE, play, stopMotion } from './sillybunny-motion.js';
import { getTopmostDialog } from './sillybunny-editor/overlay-host.js';
import {
    NOTIFICATION_FORM,
    NOTIFICATION_FORM_CLASS,
    TOAST_FORM,
    TOAST_FORM_CLASS,
    TOAST_MEASURE_CLASS,
    TOAST_OVERLAY_ID,
    classifyToast,
    createProgressBar,
    duplicateKey,
    hasAction,
    isCritical,
    isHiddenByClass,
    isHighPriority,
    isRoutine,
    makeInertToTaps,
    markButtons,
    measureOnOneLine,
    runForCaller,
    timingOf,
    unwatchToastButtons,
    watchToastButtons,
} from './sillybunny-toast-form.js';
import {
    MESSAGE,
    bindPresses,
    createBannerTimer,
    createNotificationStore,
    markClickable,
    playNotificationEnter,
    playNotificationLeave,
    shiftOthersAround,
    stopNotificationMotion,
    trackPointer,
    unwatchButtons,
    watchButtons,
} from './sillybunny-toast-notification.js';
import { edgeOf, observeToastPlacement, scheduleToastPlacement, startToastPlacement, updateToastPlacement } from './sillybunny-toast-placement.js';

const TOAST_SHOW_METHOD = 'sbToastIn';
const TOAST_HIDE_METHOD = 'sbToastOut';
/** toastr closes a message with this method when the user presses Dismiss, and hides it with the other one when its time is over. */
const TOAST_CLOSE_METHOD = 'sbToastClose';
const TOAST_LEAVING_CLASS = 'sb-toast-leaving';

const TOAST_HOLD_METHOD = 'sbToastHold';
/** libadwaita's REPLACE_DURATION: how long a toast takes to show while another one is still leaving. */
const TOAST_REPLACE_DURATION = 500;
/** Waiting toasts above this number drop the oldest info or success one. Errors and warnings are never dropped. */
const TOAST_MAX_WAITING = 6;
/** How long a routine toast shows while another toast waits, so that the steps of one job do not show long after it. */
const TOAST_HURRIED_TIMEOUT = 1000;
/** GNOME Shell's `MAX_NOTIFICATIONS_IN_QUEUE`: the banner on screen and the ones that wait. */
const MAX_BANNERS_IN_QUEUE = 3;

const NOTIFIER_TYPES = ['info', 'success', 'warning', 'error'];
const { WAITING, SHOWN, LEAVING, LISTED, GONE } = MESSAGE;
/** The id that toastr gives its container. In-app notifications stay in it, because readers and styles look there. */
const NOTIFICATION_CONTAINER_ID = 'toast-container';
/**
 * toastr builds the selector of a container as `'#' + containerId`, so this id makes `$container` hold both containers.
 * toastr checks that one object for being empty after each removal, and `preventDuplicates` forgets the last message
 * then, so it has to be empty only when no toast is left in either container.
 */
const BOTH_CONTAINERS_ID = `${NOTIFICATION_CONTAINER_ID}, #${TOAST_OVERLAY_ID}`;
const DISMISS_LABEL = 'Dismiss';
const POSITION_CLASSES = [
    'toast-top-left',
    'toast-top-center',
    'toast-top-right',
    'toast-bottom-left',
    'toast-bottom-center',
    'toast-bottom-right',
];

let initialized = false;

/**
 * @typedef {object} Message One message, from its call to its end.
 * @property {any} $toast The jQuery element toastr returned.
 * @property {HTMLElement} element
 * @property {string} form
 * @property {string} state Where it is, one of `MESSAGE`.
 * @property {string} [goesTo] Where a message that leaves will be: `LISTED` or `GONE`.
 * @property {boolean} [canReturn] A pointer that comes over a message that leaves brings it back. Its time was over, and nobody took it away.
 * @property {boolean} [isUntold] Its caller took it away, and does not hear of its end.
 * @property {boolean} [isReplaced] A newer message took its place while the user held it, so it goes with its banner.
 * @property {Function} [endInToastr] toastr's own end of a message that it made without the wrapper.
 *
 * What follows is unset for such a message.
 * @property {Record<string, any>} options The options object that toastr's own closures read.
 * @property {Record<string, any>} [response] What toastr publishes about the message.
 * @property {string} type
 * @property {string|null} key Same type, title and message, for collapsing repeats. Null when a repeat is not a duplicate.
 * @property {boolean} high The toast asked to show at once.
 * @property {number} urgency The place of a notification that waits: critical, then `priority: 'high'`, then the rest.
 * @property {boolean} routine An info or success message that asks for nothing and leaves by itself.
 * @property {boolean} critical An error or a warning that the caller made stay with a timeOut of 0.
 * @property {number|undefined} raisedAt When it happened, for a message that the server kept until now. It goes into the list at
 *     that time and shows no banner.
 * @property {boolean} persistent The caller made it stay with a timeOut of 0. Unless it is critical, it shows at once and is not in a queue.
 * @property {boolean} [resumed] The toast was shown and pushed back by a high-priority toast.
 * @property {boolean} [bannered] It has been on screen.
 * @property {number} timeOut
 * @property {number|undefined} extendedTimeOut Of a notification: the call's own value only.
 * @property {number} [shownAt]
 * @property {boolean} [hurried] The toast leaves early, because another one waits.
 * @property {{ start: () => void, stop: () => void, canReturn: () => boolean }} [timer] The timer of a banner. A toast keeps toastr's.
 * @property {number} [ownTimer] The hide timer of a toast that toastr gave no hover handlers.
 * @property {() => void} dismiss Takes the message away for good, wherever it is.
 * @property {Function|undefined} onShown
 * @property {boolean} [isShownTold]
 * @property {boolean} [isEndTold]
 * @property {(duration: number|null) => void} drawProgress
 * @property {boolean} [progressBound] True once the hover handlers of the progress bar are bound.
 * @property {boolean} [startingTimer] True while startHideTimer runs the hover handler of toastr.
 */

/**
 * @typedef {object} FormQueue
 * @property {string} form
 * @property {Message[]} line The messages that hold a place: the ones that wait, in the order they show, among the ones that
 *     show or leave.
 * @property {boolean} promotionScheduled
 */

/** @type {WeakMap<HTMLElement, Message>} */
const messages = new WeakMap();

/** @returns {FormQueue} */
function createQueue(form) {
    return { form, line: [], promotionScheduled: false };
}

const queues = {
    [TOAST_FORM]: createQueue(TOAST_FORM),
    [NOTIFICATION_FORM]: createQueue(NOTIFICATION_FORM),
};
const allQueues = Object.values(queues);

/** @param {FormQueue} queue @param {string} state */
const inState = (queue, state) => queue.line.filter(entry => entry.state === state);
/** A toast takes the place of the one that fades out (libadwaita), and a banner comes once the one before it has gone (GNOME Shell). */
const isOccupied = queue => queue.line.some(({ state }) => state === SHOWN || (state === LEAVING && queue.form === NOTIFICATION_FORM));

/** The in-app notifications that the user has not dismissed. The title of the top bar and the notification centre read it. */
export const notificationStore = createNotificationStore({
    takeBanner: moveToList,
    retireBanner(entry) {
        if (entry.state === WAITING) {
            moveToList(entry);
        } else if (!isHeld(entry.element)) {
            timeIsOver(entry);
        }
    },
    findLost: findLostMessages,
});

let queueEnabled = true;
/** What toastr published last about a message that it made. */
let capturedResponse = null;
/** `toastr.clear()` runs: toastr hides messages because a caller asks for it. */
let isClearing = false;
let userListener = null;
let subscribeHooked = false;
let toastrApi = null;
let jQueryApi = null;
/** The toast that a finger is on. */
let pressed = null;
let measureOverride = null;
let translateLabel = text => text;
let toastPosition = 'toast-bottom-center';
let notificationPosition = 'toast-top-center';
let uncapturedLogged = false;
/**
 * The two containers as last seen. A dialog that is removed takes the containers that it holds out of the document,
 * and these references find them again, so that no message is lost with the dialog.
 * @type {{ overlay: HTMLElement|null, notifications: HTMLElement|null }}
 */
const seen = { overlay: null, notifications: null };

function getToastElement(collection) {
    const element = collection?.[0];
    return element instanceof HTMLElement ? element : null;
}

/**
 * The record of a message. toastr can make one without the wrapper, which sits in #toast-container and which toastr ends itself.
 * @returns {Message|undefined}
 */
function messageOf($toast) {
    const element = getToastElement($toast);
    let entry = messages.get(element);
    if (!entry && element) {
        const form = isToastForm(element) ? TOAST_FORM : NOTIFICATION_FORM;
        entry = /** @type {Message} */ ({ $toast, element, form, state: SHOWN });
        messages.set(element, entry);
    }
    return entry;
}

/** @returns {'top'|'bottom'} The edge that the toast's container sits at. */
function edgeOfToast(element) {
    const container = element.parentElement;
    return edgeOf(container?.className ?? '');
}

/**
 * A toast starts fully beyond the edge it sits at: libadwaita offsets it by the height of its widget, which includes
 * the margins, and the edge clips it. The margin box is read from the computed style because the margins differ at
 * the edge and elsewhere.
 */
function toastEnterOffset(element) {
    const { marginTop, marginBottom } = getComputedStyle(element);
    const height = (element.getBoundingClientRect().height || 0) + (parseFloat(marginTop) || 0) + (parseFloat(marginBottom) || 0);
    return `${edgeOfToast(element) === 'bottom' ? height : -height}px`;
}

function isToastForm(element) {
    return element.classList.contains(TOAST_FORM_CLASS);
}

const FADE_IN = [{ opacity: 0 }, { opacity: 1 }];
const FADE_OUT = [{ opacity: 1 }, { opacity: 0 }];

function isLeavingOnScreen(element) {
    return element.classList.contains(TOAST_LEAVING_CLASS);
}

/** @param {HTMLElement} element @param {() => void} complete Runs when it has come in, and not when its way in is cut short. */
function enter(element, complete) {
    if (!isToastForm(element)) {
        // The notifications that are on screen make room for the one that comes, and slide to their new places.
        shiftOthersAround(element, () => element.style.removeProperty('display'));
        playNotificationEnter(element, edgeOfToast(element), { complete });
        return;
    }
    const replaces = [...(element.parentElement?.children ?? [])].some(other => other !== element && isLeavingOnScreen(other));
    element.style.removeProperty('display');
    if (!notificationStore.panel.hidden) {
        // Whether the toast would lie over the open list is known only now that it has a width, and it slides in at its place.
        updateToastPlacement();
    }
    play(element, [{ transform: `translateY(${toastEnterOffset(element)})` }, { transform: 'none' }], {
        duration: replaces ? TOAST_REPLACE_DURATION : MOTION_SURFACE,
        easing: MOTION_EASE,
        reducedKeyframes: FADE_IN,
        onFinish: complete,
    });
}

/**
 * The leave animation of a toast, and of one that a high-priority toast pushes back: a fade and a scale to 0.95. An
 * in-app notification leaves as GNOME Shell's banner does.
 * @param {HTMLElement} element
 * @param {() => void} hasLeft Runs when the animation ends, also when something cancels it, and can run twice.
 */
function playLeave(element, hasLeft) {
    element.classList.add(TOAST_LEAVING_CLASS);
    if (!isToastForm(element)) {
        playNotificationLeave(element, edgeOfToast(element), { onFinish: hasLeft, onEnd: hasLeft });
        return;
    }
    play(element, [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'scale(0.95)' },
    ], {
        duration: MOTION_SURFACE,
        easing: MOTION_EASE_OUT_CUBIC,
        fill: 'forwards',
        reducedKeyframes: FADE_OUT,
        onFinish: hasLeft,
        onEnd: hasLeft,
    });
}

/** Stops what the message plays and puts it back into the flow. */
function settleOnScreen(element) {
    stopMotion(element);
    stopNotificationMotion(element);
    element.classList.remove(TOAST_LEAVING_CLASS);
    unpin(element);
}

// What toastr runs

/** toastr calls this as `$toast[showMethod]({ duration, easing, complete })` for a message it made without the wrapper, and on hover. */
function sbToastIn({ complete } = {}) {
    const entry = messageOf(this);
    if (entry?.state === LEAVING) {
        bringBack(entry);
    } else if (entry?.state === SHOWN && entry.element.style.display === 'none') {
        enter(entry.element, () => complete?.call(entry.element));
    } else {
        complete?.call(entry?.element);
    }
    return this;
}

/** The method of a message that is made held: toastr has hidden the element and the queue shows it later. */
function sbToastHold() {
    return this;
}

/** toastr calls this as `$toast[hideMethod]({ duration, easing, complete })` when the time of a toast is over, and from `clear()`. */
function sbToastOut({ complete } = {}) {
    takeAway(messageOf(this), { byCaller: isClearing, canReturn: !isClearing, endInToastr: complete });
    return this;
}

/** toastr calls this when the user presses Dismiss. */
function sbToastClose({ complete } = {}) {
    takeAway(messageOf(this), { endInToastr: complete });
    return this;
}

// The life of a message

/** @param {Message} entry @param {string} state */
function setState(entry, state) {
    entry.state = state;
    if (state === LISTED || state === GONE) {
        const queue = queues[entry.form];
        queue.line = queue.line.filter(other => other !== entry);
    }
}

/**
 * Shows a message that was made held. toastr's closures read the options object, so a toast gets the real values again. The
 * timeouts of a notification stay 0 in that object, because toastr's hover handlers would start a second timer.
 * @param {Message} entry
 */
function show(entry) {
    const { options, element } = entry;
    setState(entry, SHOWN);
    entry.shownAt = Date.now();
    entry.hurried = false;
    entry.bannered = true;
    if (entry.form === TOAST_FORM) {
        options.timeOut = entry.timeOut;
        options.extendedTimeOut = entry.extendedTimeOut;
    }
    settleOnScreen(element);
    pinLeavingSiblings(element);
    enter(element, () => tellShown(entry));
    runTimer(entry);
}

/**
 * Puts a shown toast back at the head of its queue, because a high-priority toast takes its place.
 * @param {FormQueue} queue
 * @param {Message} entry
 */
function pushBack(queue, entry) {
    const { element, options } = entry;
    stopHideTimer(entry);
    // A pointer that leaves the toast as it goes would start the timer again.
    options.timeOut = 0;
    options.extendedTimeOut = 0;
    setState(entry, WAITING);
    entry.resumed = true;
    queue.line = [entry, ...queue.line.filter(other => other !== entry)];
    pin(element);
    playLeave(element, () => {
        element.style.display = 'none';
        element.classList.remove(TOAST_LEAVING_CLASS);
    });
}

/**
 * The time of a message is over: its banner goes, and the notification centre keeps the message unless it is routine. A timer
 * can run out after the message has left the screen for another reason.
 */
function timeIsOver(entry) {
    if (entry.state === SHOWN) {
        const isKept = notificationStore.has(entry.element) && !entry.routine;
        leave(entry, { goesTo: isKept ? LISTED : GONE, canReturn: true });
    }
}

/**
 * Takes a message away for good, wherever it is: the user dismissed it, its action is done, its caller withdrew it, or its
 * time is over and nothing keeps it.
 * @param {Message|undefined} entry
 * @param {object} [how]
 * @param {boolean} [how.byCaller] As in toastr, a caller that takes away a message that never leaves by itself does not hear of its end.
 * @param {boolean} [how.canReturn] Its time was over.
 * @param {Function} [how.endInToastr]
 */
function takeAway(entry, { byCaller = false, canReturn = false, endInToastr } = {}) {
    if (!entry || entry.state === GONE) {
        return;
    }
    if (!entry.response) {
        entry.endInToastr ??= endInToastr;
    }
    if (entry.state === LEAVING) {
        entry.goesTo = GONE;
        entry.canReturn &&= canReturn;
        return;
    }
    entry.isUntold = byCaller && entry.persistent;
    if (entry.state === WAITING) {
        end(entry);
    } else if (entry.state === LISTED) {
        setState(entry, LEAVING);
        entry.goesTo = GONE;
        entry.canReturn = false;
        notificationStore.remove(entry.element, () => end(entry));
    } else {
        leave(entry, { goesTo: GONE, canReturn });
    }
}

/**
 * Plays the leave animation of a message on screen.
 * @param {Message} entry
 * @param {{ goesTo: string, canReturn: boolean }} where
 */
function leave(entry, { goesTo, canReturn }) {
    const { element } = entry;
    const queue = queues[entry.form];
    setState(entry, LEAVING);
    entry.goesTo = goesTo;
    entry.canReturn = canReturn;
    // Its way in can be cut short, and its caller has seen it by then.
    tellShown(entry);
    // The next toast shows in the place of this one while this one fades, so this one is taken out of the flow first. The
    // notifications behind a leaving one close the gap while it goes; a toast is only taken out when another waits.
    if (entry.form === NOTIFICATION_FORM || (queue.line.includes(entry) && inState(queue, WAITING).length > 0)) {
        shiftOthersAround(element, () => pin(element));
    }
    playLeave(element, () => hasLeft(entry));
    scheduleNext(queue);
}

/** Hovering a message while it leaves keeps it, like toastr's stop(true, true) + fadeIn. */
function bringBack(entry) {
    const { element } = entry;
    if (!entry.canReturn || (element !== pressed?.[0] && entry.timer?.canReturn() === false)) {
        return;
    }
    setState(entry, SHOWN);
    // The notifications that closed the gap move back.
    shiftOthersAround(element, () => settleOnScreen(element));
}

/** The leave animation is over. */
function hasLeft(entry) {
    if (entry.state !== LEAVING) {
        return;
    }
    if (entry.goesTo === LISTED) {
        moveToList(entry);
    } else {
        end(entry);
    }
}

/**
 * Ends the banner of a notification, or takes it out of the queue, and puts its card into the list.
 * @param {Message} entry
 */
function moveToList(entry) {
    const { element } = entry;
    if (entry.isReplaced) {
        end(entry);
        return;
    }
    entry.timer?.stop();
    setState(entry, LISTED);
    settleOnScreen(element);
    element.style.removeProperty('display');
    markClickable(element, entry.options, { listed: true });
    tellShown(entry);
    if (!entry.critical) {
        tellEnd(entry);
    }
    // A full list can drop the entry as it comes in.
    notificationStore.enter(element);
    letToastrForget(entry);
    scheduleNext(queues[NOTIFICATION_FORM]);
}

/** The message is over: its card goes, and its caller hears of it. */
function end(entry) {
    const { element } = entry;
    setState(entry, GONE);
    unwatchToastButtons(element);
    unwatchButtons(element);
    notificationStore.forget(element);
    if (entry.response) {
        entry.$toast.remove();
        letToastrForget(entry);
        tellEnd(entry);
    } else {
        // toastr's removeToast() skips an element that is still :visible.
        element.style.display = 'none';
        pointToastrAtBothContainers();
        runForCaller(() => entry.endInToastr?.call(element));
    }
    paceToasts();
    scheduleNext(queues[entry.form]);
}

/** A caller can remove its own card from the page, wherever it is. A message in a container that left with its dialog is not lost. */
function findLostMessages() {
    adoptOrphans();
    const listed = notificationStore.entries.map(({ entry }) => /** @type {Message} */ (entry));
    const lost = [...allQueues.flatMap(queue => queue.line), ...listed]
        .filter(({ element }) => !element.isConnected && !notificationStore.panel.contains(element));
    for (const entry of lost) {
        if (entry.state === LISTED) {
            takeAway(entry, { byCaller: true });
        } else {
            entry.isUntold ||= entry.persistent && entry.state !== LEAVING;
            end(entry);
        }
    }
}

// What a caller hears of its message. Each runs after the current task, so that a caller has the element that its call returned,
// and nothing that it does falls into the middle of a change of state.

/** @param {Message} entry */
function tellShown(entry) {
    if (!entry.isShownTold) {
        entry.isShownTold = true;
        queueMicrotask(() => runForCaller(() => entry.onShown?.call(entry.element)));
    }
}

/**
 * `onHidden` tells a caller that its message is off the screen, and a caller can wait for it, as `/echo awaitDismissal`
 * does. It runs once, when the banner is over or when a message that has none goes into the list. A critical message is
 * not over until it is dismissed.
 * @param {Message} entry
 */
function tellEnd(entry) {
    const { options, response } = entry;
    if (entry.isEndTold || entry.isUntold || !response) {
        return;
    }
    entry.isEndTold = true;
    queueMicrotask(() => {
        runForCaller(() => options.onHidden?.());
        response.state = 'hidden';
        response.endTime = new Date();
        runForCaller(() => userListener?.(response));
    });
}

// The queues

const PINNED_PROPERTIES = ['position', 'top', 'bottom', 'left', 'width', 'margin'];

/**
 * Takes a leaving toast out of the flow at the place it has, so the toast that replaces it does not move it. A
 * notification at a bottom position keeps its distance from the bottom of its container, which is anchored there and
 * changes height when this one leaves the flow.
 */
function pin(element) {
    const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = element;
    const container = element.parentElement;
    const fromBottom = !isToastForm(element) && container !== null && edgeOfToast(element) === 'bottom';
    Object.assign(element.style, {
        position: 'absolute',
        left: `${offsetLeft}px`,
        width: `${offsetWidth}px`,
        margin: '0',
        ...(fromBottom ? { bottom: `${container.clientHeight - offsetTop - offsetHeight}px` } : { top: `${offsetTop}px` }),
    });
}

/**
 * A toast that shows takes the place of the toast that leaves, as in libadwaita, where both are at the edge. A leaving
 * toast that is still in the flow would hold that place and push the new one away, and the new one would jump when the
 * leaving one is removed, so every unpinned leaving sibling is pinned before the new toast shows.
 * @param {HTMLElement} element The toast that is about to show.
 */
function pinLeavingSiblings(element) {
    for (const sibling of element.parentElement?.children ?? []) {
        if (sibling !== element && isLeavingOnScreen(sibling) && sibling.style.position !== 'absolute') {
            pin(sibling);
        }
    }
}

function unpin(element) {
    for (const property of PINNED_PROPERTIES) {
        element.style.removeProperty(property);
    }
}

function isHeld(element) {
    return element.matches(':hover') || element === pressed?.[0] || element.contains(element.ownerDocument.activeElement);
}

/**
 * Starts the hide timer of a toast that was created without one. toastr starts it only while it shows the toast, and
 * keeps no handle to it outside its closures, so this runs the handler of a pointer that leaves the toast with the
 * timeout as the extended timeout.
 * @param {Message} entry
 * @param {number} [timeOut]
 */
function startHideTimer(entry, timeOut = entry.timeOut) {
    const { options, $toast } = entry;
    if (!(entry.timeOut > 0)) {
        return;
    }
    if (options.closeOnHover === false) {
        // Without hover handlers there is nothing to run, so the timer is the module's own.
        entry.ownTimer = window.setTimeout(() => takeAway(entry), timeOut);
        return;
    }
    const extended = options.extendedTimeOut;
    options.extendedTimeOut = timeOut;
    // The progress bar listens to the same event, and it starts over the full timeout once this has run.
    entry.startingTimer = true;
    $toast.triggerHandler('mouseleave');
    entry.startingTimer = false;
    options.extendedTimeOut = extended;
}

/** Stops the hide timer of a toast. toastr's stops in its handler of a pointer that enters the toast. @param {Message} entry */
function stopHideTimer(entry) {
    clearTimeout(entry.ownTimer);
    entry.$toast.triggerHandler('mouseenter');
}

/**
 * Runs the progress bar of a toast down over its timeout. It stops while the toast is held, and runs down over the
 * extended timeout after that.
 * @param {Message} entry
 */
function runProgressBar(entry) {
    const { options, $toast } = entry;
    if (!options.progressBar || !(entry.timeOut > 0)) {
        return;
    }
    if (!entry.progressBound) {
        entry.progressBound = true;
        $toast.on('mouseenter', () => entry.drawProgress(null));
        $toast.on('mouseleave', () => {
            if (!entry.startingTimer && entry.extendedTimeOut > 0) {
                entry.drawProgress(entry.extendedTimeOut);
            }
        });
    }
    entry.drawProgress(entry.timeOut);
}

/** Starts the time of a message, or starts it over. @param {Message} entry */
function runTimer(entry) {
    if (entry.form === NOTIFICATION_FORM) {
        entry.timer?.start();
        return;
    }
    startHideTimer(entry);
    runProgressBar(entry);
}

/**
 * A routine toast leaves early while another toast waits, and has its own time again when none does. One that the user
 * hovers, presses or has the focus in keeps its place, and toastr reads the new time once they let go of it.
 */
function paceToasts() {
    const queue = queues[TOAST_FORM];
    const [entry] = inState(queue, SHOWN);
    const hurried = inState(queue, WAITING).length > 0;
    if (!entry?.routine || entry.high || entry.hurried === hurried) {
        return;
    }
    entry.hurried = hurried;
    const time = full => (hurried ? Math.min(TOAST_HURRIED_TIMEOUT, full) : full);
    entry.options.extendedTimeOut = time(entry.extendedTimeOut);
    if (!isHeld(entry.element)) {
        stopHideTimer(entry);
        startHideTimer(entry, Math.max(0, time(entry.timeOut) - (Date.now() - entry.shownAt)));
    }
}

/** @param {FormQueue} queue */
function showNext(queue) {
    queue.promotionScheduled = false;
    findLostMessages();
    const [next] = inState(queue, WAITING);
    if (next && !isOccupied(queue)) {
        show(next);
    }
    paceToasts();
}

/**
 * Shows the next toast after the current task. `toastr.clear()` hides every toast in one loop, and a toast that was
 * promoted inside that loop would show for a moment and be cleared again.
 * @param {FormQueue} queue
 */
function scheduleNext(queue) {
    if (queue.promotionScheduled) {
        return;
    }
    queue.promotionScheduled = true;
    queueMicrotask(() => showNext(queue));
}

/**
 * @returns {Message|undefined} The message with this key that is shown or waits, in either form. One whose caller gave it a button
 *     after the call is not the same any more.
 */
function findDuplicate(key) {
    return allQueues.flatMap(queue => queue.line)
        .find(other => other.key === key && other.state !== LEAVING && !hasAction(other.element, other.options));
}

/**
 * The same message is on screen or waits already, so the repeat only keeps it for another timeout. A toast that is
 * hovered or has focus inside holds itself, and toastr starts its timer again when it is let go.
 */
function keepRepeat(entry) {
    if (entry.state === SHOWN && entry.timeOut > 0 && !isHeld(entry.element)) {
        if (entry.form === TOAST_FORM) {
            stopHideTimer(entry);
        }
        entry.shownAt = Date.now();
        entry.hurried = false;
        runTimer(entry);
        paceToasts();
    }
    notificationStore.renew(entry.element);
    return entry.$toast;
}

/** Keeps the waiting toasts to a number that a user can read through: the oldest info or success one goes first. */
function trimWaiting(queue) {
    const waiting = inState(queue, WAITING);
    waiting.filter(entry => !entry.resumed && (entry.type === 'info' || entry.type === 'success'))
        .slice(0, Math.max(0, waiting.length - TOAST_MAX_WAITING)).forEach(end);
}

/** An error goes ahead of the toasts that are not errors, so a long queue of notices does not hide it. Notifications wait by urgency. */
function insertWaiting(queue, entry) {
    const goesBefore = entry.form === NOTIFICATION_FORM
        ? other => other.urgency < entry.urgency
        : other => entry.type === 'error' && !other.resumed && other.type !== 'error';
    const index = queue.line.findIndex(other => other.state === WAITING && goesBefore(other));
    queue.line.splice(index === -1 ? queue.line.length : index, 0, entry);
}

/**
 * toastr remembers the last message of `preventDuplicates` until it has taken the last message out of its containers
 * itself, and here it takes none out. Without this a repeat would be refused although the message is over.
 * @param {Message} entry
 */
function letToastrForget({ options }) {
    if (options.preventDuplicates) {
        forgetLastMessage();
    }
}

// The two containers

function getOverlay() {
    return document.getElementById(TOAST_OVERLAY_ID);
}

/** A container that was removed together with an ancestor, such as its dialog. One that was removed itself has no parent. */
function isOrphaned(container) {
    return container !== null && !container.isConnected && container.parentElement !== null;
}

/** Puts a container that left the document inside a removed dialog back, or merges its messages into the live one. */
function adoptOrphans() {
    for (const [key, id] of [['overlay', TOAST_OVERLAY_ID], ['notifications', NOTIFICATION_CONTAINER_ID]]) {
        const orphan = seen[key];
        if (!isOrphaned(orphan)) {
            continue;
        }
        const live = document.getElementById(id);
        if (live) {
            live.append(...orphan.children);
        } else {
            (getTopmostDialog() ?? document.body).append(orphan);
        }
        seen[key] = live ?? orphan;
    }
}

/**
 * Both containers are children of `host`. The messages show above a modal dialog only when they are inside it.
 * @param {HTMLElement} host
 * @returns {boolean} Whether one of them was somewhere else.
 */
function moveContainersInto(host) {
    const notifications = document.getElementById(NOTIFICATION_CONTAINER_ID);
    const elsewhere = [getOverlay(), notifications].filter(container => container !== null && container.parentElement !== host);
    host.append(...elsewhere);
    seen.notifications = notifications ?? seen.notifications;
    return elsewhere.length > 0;
}

/** The hidden clone that the form measure lays out is not a toast. */
function holdsToasts(container) {
    return [...container.children].some(child => !child.classList.contains(TOAST_MEASURE_CLASS));
}

function setPositionClass(container, positionClass) {
    container.classList.remove(...POSITION_CLASSES);
    container.classList.add(positionClass);
}

let containerObserver = null;

/** Watches a container for toasts that leave without the queue knowing, such as a caller that removes its own toast. */
function watchContainer(container) {
    if (typeof MutationObserver !== 'function') {
        return;
    }
    containerObserver ??= new MutationObserver(settleContainers);
    containerObserver.observe(container, { childList: true });
}

function removeOverlayIfEmpty() {
    const overlay = getOverlay();
    if (overlay && !holdsToasts(overlay)) {
        overlay.remove();
    }
}

/** toastr removes its container when it is empty, but the toast that moved out of it did not go through toastr. */
function removeEmptyNotificationContainer() {
    const container = document.getElementById(NOTIFICATION_CONTAINER_ID);
    // A dialog keeps the empty container alive, so the next notification shows inside the dialog and not behind it.
    if (container && !container.hasChildNodes() && getTopmostDialog() === null) {
        container.remove();
    }
}

function settleContainers() {
    findLostMessages();
    removeOverlayIfEmpty();
    removeEmptyNotificationContainer();
    scheduleToastPlacement();
}

/** The overlay is made when the first toast needs it, and it is in the top open modal dialog or else in the body. */
function ensureOverlay() {
    let overlay = getOverlay();
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = TOAST_OVERLAY_ID;
        overlay.classList.add(toastPosition);
        watchContainer(overlay);
        seen.overlay = overlay;
    }
    const host = getTopmostDialog() ?? document.body;
    if (overlay.parentElement !== host) {
        host.append(overlay);
    }
    // The overlay is in its host now, so its place in the window is written before the first frame that it is drawn in: the inset above a sheet, and the insets of a dialog that is its containing block.
    updateToastPlacement();
    observeToastPlacement();
    return overlay;
}

/**
 * Decides the form of a toast that toastr has made and puts it in the container of that form. The overlay exists
 * while the width is measured, so that the measure gets the toast's own CSS.
 * @param {HTMLElement} element
 * @param {string} type
 * @param {Record<string, any>} effective
 * @param {Record<string, any>} options The options object of the toast, with toastr's defaults.
 * @param {boolean} critical
 * @returns {string} The form.
 */
function placeToast(element, type, effective, options, critical) {
    // toastr made its container in the body if there was none, and a modal dialog hides everything outside it.
    moveContainersInto(getTopmostDialog() ?? document.body);
    const measure = (toast) => {
        ensureOverlay();
        return (measureOverride ?? measureOnOneLine)(toast);
    };
    const { form } = classifyToast(element, effective, { type, critical, measure });
    if (form === TOAST_FORM) {
        element.classList.add(TOAST_FORM_CLASS);
        markButtons(element);
        const overlay = ensureOverlay();
        if (options.newestOnTop) {
            overlay.prepend(element);
        } else {
            overlay.append(element);
        }
        removeEmptyNotificationContainer();
    } else {
        element.classList.add(NOTIFICATION_FORM_CLASS);
        // The newest notification is nearest the edge: first in the document, which a bottom position draws last.
        if (element.parentElement && element.parentElement.firstElementChild !== element) {
            element.parentElement.prepend(element);
        }
        removeOverlayIfEmpty();
    }
    return form;
}

/**
 * Places a notification that gets a banner before it shows. The overlay that measured it was at the position of the
 * notifications, and is gone now, so the inset that it left them is stale. Where the first one makes the container it is
 * placed at once, so that the strip does not glide to its place under the toasts. A message without a banner skips this,
 * because it lays the page out and hit-tests it.
 * @param {HTMLElement} element
 */
function placeBanner(element) {
    const first = [...(element.parentElement?.children ?? [])].every(child => child === element || child.style.display === 'none');
    updateToastPlacement({ jump: first });
}

// The close button

/**
 * Every message has a close button (DESIGN: Toasts, Parts). toastr builds it from `closeHtml` and binds its click, which
 * also runs `onCloseClick`, so the button is made by toastr and only its markup is ours. The label is libadwaita's.
 * @returns {string}
 */
function dismissButtonHtml() {
    const label = translateLabel(DISMISS_LABEL);
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.dataset.i18n = `[title]${DISMISS_LABEL};[aria-label]${DISMISS_LABEL}`;
    const glyph = document.createElement('i');
    glyph.className = 'fa-solid fa-xmark';
    glyph.setAttribute('aria-hidden', 'true');
    button.append(glyph);
    return button.outerHTML;
}

// The wrapper

/** @see BOTH_CONTAINERS_ID */
function pointToastrAtBothContainers() {
    if (typeof toastrApi?.getContainer === 'function') {
        toastrApi.getContainer({ containerId: BOTH_CONTAINERS_ID }, false);
    }
}

/** toastr forgets the last message of `preventDuplicates` as it removes something and finds its containers empty. */
function forgetLastMessage() {
    pointToastrAtBothContainers();
    removeInToastr?.(jQueryApi(document.createElement('div')));
}

/** Calls toastr's own function and returns the element with what toastr publishes about it, which has the options that its closures read. */
function createToast(original, args) {
    capturedResponse = null;
    const $toast = original(...args);
    const response = capturedResponse;
    capturedResponse = null;
    return { $toast, response };
}

/** Calls toastr directly, with no queue. The message is an in-app notification, because that form shows every part of a message. */
function showUnqueued(original, message, title, forcedOptions) {
    const $toast = original(message, title, forcedOptions);
    const element = getToastElement($toast);
    if (element) {
        element.classList.add(NOTIFICATION_FORM_CLASS);
        watchButtons(element);
    }
    return $toast;
}

/**
 * toastr did not hand its options over, so nothing can start the hide timer of a toast that was made held. The held
 * toast is taken away and the message is made again without the queue, which switches off for every later call.
 */
function recoverUncaptured(original, created, message, title, forcedOptions) {
    queueEnabled = false;
    if (!uncapturedLogged) {
        uncapturedLogged = true;
        console.warn('SillyBunny: toastr did not hand over the options of a toast, so toasts are shown without a queue.');
    }
    toastrApi.remove(created.$toast);
    return showUnqueued(original, message, title, { ...forcedOptions, preventDuplicates: false });
}

/**
 * @param {string} type
 * @param {string|null} key
 * @param {Record<string, any>} effective
 * @param {Record<string, any>|undefined} optionsOverride
 * @param {boolean} high
 * @param {{ $toast: any, response: Record<string, any> }} created
 * @returns {Message}
 */
function toastEntry(type, key, effective, optionsOverride, high, { $toast, response }) {
    const element = $toast[0];
    const { options } = response;
    // The message is made held, and a hover runs this one from now on.
    options.showMethod = TOAST_SHOW_METHOD;
    const critical = isCritical(type, optionsOverride);
    const form = placeToast(element, type, effective, options, critical);
    const { timeOut, extendedTimeOut, persistent } = timingOf(form, optionsOverride, effective);
    /** @type {Message} */
    const entry = {
        $toast,
        element,
        options,
        response,
        type,
        form,
        key,
        state: WAITING,
        high,
        urgency: critical ? 2 : Number(effective.priority === 'high'),
        routine: isRoutine(type, element, effective),
        critical,
        raisedAt: effective.raisedAt,
        persistent,
        timeOut,
        extendedTimeOut,
        onShown: effective.onShown,
        drawProgress: createProgressBar(element, options),
        dismiss: () => takeAway(entry),
    };
    messages.set(element, entry);
    if (form === TOAST_FORM) {
        makeInertToTaps($toast, { staysAfterAction: effective.tapToDismiss === false, dismiss: entry.dismiss });
        watchToastButtons(element);
    } else {
        bindPresses($toast, {
            options,
            // `tapToDismiss: false` marks a message whose buttons work in place, as GNOME Shell's `resident` does.
            endsWithButton: options.tapToDismiss !== false && (!persistent || critical),
            isLeaving: () => entry.state === LEAVING || entry.state === GONE,
            isListed: () => entry.state === LISTED,
            isKept: () => notificationStore.has(element),
            dismiss: entry.dismiss,
            closeList: notificationStore.closeView,
        });
        watchButtons(element);
        if (!persistent) {
            entry.timer = createBannerTimer($toast, {
                timeOut,
                releaseTimeOut: extendedTimeOut,
                holdOnHover: options.closeOnHover !== false,
                expire: () => timeIsOver(entry),
                onRun: entry.drawProgress,
            });
        }
    }
    return entry;
}

/** Shows the message now, or lets it wait for its turn in the queue of its form. */
function present(entry) {
    // A message that a class hides, or that a caller made to stay until its work ends, shows at once and takes no place,
    // so it does not hold back the messages behind it. Neither enters the notification centre.
    if (isHiddenByClass(entry.element) || (entry.persistent && !entry.critical)) {
        if (entry.form === NOTIFICATION_FORM) {
            placeBanner(entry.element);
        }
        show(entry);
        return;
    }

    if (entry.form === NOTIFICATION_FORM) {
        presentNotification(entry);
        return;
    }

    const queue = queues[TOAST_FORM];
    const shown = inState(queue, SHOWN);
    if (entry.high || (shown.length === 0 && inState(queue, WAITING).length === 0)) {
        shown.reverse().forEach(other => pushBack(queue, other));
        queue.line.push(entry);
        show(entry);
        return;
    }

    insertWaiting(queue, entry);
    trimWaiting(queue);
    if (shown.length === 0) {
        scheduleNext(queue);
    }
    paceToasts();
}

/**
 * Raises a notification: it takes the place of the older ones that it repeats, and shows its banner, waits for it, or
 * goes straight into the list. As in GNOME Shell, two banners wait behind the one on screen, and a critical message
 * always gets its turn.
 * @param {Message} entry
 */
function presentNotification(entry) {
    const queue = queues[NOTIFICATION_FORM];
    notificationStore.raise(entry);
    for (const older of notificationStore.repeatsOf(entry)) {
        // The user is about to use a card that they hold.
        if (older.state === SHOWN && isHeld(older.element)) {
            older.isReplaced = true;
        } else {
            older.dismiss();
        }
    }

    if (entry.raisedAt !== undefined || !notificationStore.allowsBanner(entry) || (!entry.critical && queue.line.length >= MAX_BANNERS_IN_QUEUE)) {
        moveToList(entry);
        return;
    }
    placeBanner(entry.element);
    insertWaiting(queue, entry);
    if (!isOccupied(queue) && inState(queue, WAITING)[0] === entry) {
        show(entry);
    }
}

function wrapNotifier(toastr, type) {
    if (typeof toastr[type] !== 'function') {
        return;
    }
    const original = toastr[type].bind(toastr);
    toastr[type] = function (message, title, optionsOverride) {
        // The two settings own the containers, and the app draws the close button and the motion, so a call or a global write of
        // these options is not obeyed.
        const { onCloseClick } = { ...toastr.options, ...optionsOverride };
        const forced = {
            ...optionsOverride,
            containerId: NOTIFICATION_CONTAINER_ID,
            target: 'body',
            positionClass: notificationPosition,
            closeButton: true,
            closeHtml: dismissButtonHtml(),
            closeClass: 'toast-close-button',
            hideMethod: TOAST_HIDE_METHOD,
            closeMethod: TOAST_CLOSE_METHOD,
            onCloseClick: event => runForCaller(() => onCloseClick?.(event)),
            // toastr would refuse a message about another thing that has the same words.
            ...(optionsOverride?.about && { preventDuplicates: false }),
        };
        if (!queueEnabled) {
            return showUnqueued(original, message, title, forced);
        }

        const effective = { ...toastr.options, ...optionsOverride };
        findLostMessages();
        const high = isHighPriority(message, effective);
        const key = duplicateKey(type, title, message, effective, high);
        const repeat = key === null ? undefined : findDuplicate(key);
        if (repeat) {
            return keepRepeat(repeat);
        }

        // Every message is made held: its form, and so its queue and its timing, is known only from the element.
        const created = createToast(original, [message, title, {
            ...forced,
            showMethod: TOAST_HOLD_METHOD,
            timeOut: 0,
            extendedTimeOut: 0,
            onShown: () => {},
        }]);
        if (!created.$toast) {
            return created.$toast;
        }
        if (!created.response) {
            return recoverUncaptured(original, created, message, title, forced);
        }

        if (!created.$toast[0].isConnected) {
            // The listener of toastr.subscribe() has removed it.
            return created.$toast;
        }

        const entry = toastEntry(type, key, effective, optionsOverride, high, created);
        const notifications = document.getElementById(NOTIFICATION_CONTAINER_ID);
        if (notifications) {
            watchContainer(notifications);
        }
        present(entry);
        return created.$toast;
    };
}

/** toastr's own `remove()`. */
let removeInToastr = null;

/**
 * toastr's `clear()` and `remove()` act on the one container that it looked up last. Both containers are one for them
 * now, so a call without a toast reaches every message, and a call with a toast acts on that toast wherever it is.
 */
function wrapContainerCommands(toastr) {
    if (typeof toastr.getContainer !== 'function') {
        return;
    }
    for (const command of ['clear', 'remove']) {
        if (typeof toastr[command] !== 'function') {
            continue;
        }
        const original = toastr[command].bind(toastr);
        if (command === 'remove') {
            removeInToastr = original;
        }
        toastr[command] = function (...args) {
            pointToastrAtBothContainers();
            isClearing = command === 'clear';
            try {
                original(...args);
            } finally {
                isClearing = false;
            }
            settleContainers();
        };
    }
}

/**
 * toastr hands the options object of a toast to its listener, and nothing else reaches it. The queue needs that object
 * to start the hide timer of a toast later, so it listens first and passes every event on to the listener that the app
 * sets. This has to run before the app calls toastr.subscribe.
 */
function hookSubscribe(toastr) {
    if (subscribeHooked || typeof toastr?.subscribe !== 'function') {
        return;
    }
    subscribeHooked = true;
    const subscribe = toastr.subscribe.bind(toastr);
    subscribe((args) => {
        if (args.state === 'visible') {
            capturedResponse = args;
        }
        runForCaller(() => userListener?.(args));
    });
    toastr.subscribe = (listener) => {
        userListener = listener;
    };
}

/** The shown toast and the waiting ones, in the order they show. */
export function getToastQueue() {
    const { shown, waiting } = elementsIn(queues[TOAST_FORM]);
    return { current: shown[0] ?? null, waiting };
}

/** The in-app notifications on screen, in the order they were shown, and the ones that wait. */
export function getNotificationQueue() {
    return elementsIn(queues[NOTIFICATION_FORM]);
}

/** @param {FormQueue} queue */
function elementsIn(queue) {
    findLostMessages();
    const [shown, waiting] = [SHOWN, WAITING].map(state => inState(queue, state).map(entry => entry.element));
    return { shown, waiting };
}

export function resetToastQueue() {
    notificationStore.reset();
    for (const queue of allQueues) {
        for (const entry of queue.line) {
            entry.state = GONE;
            clearTimeout(entry.ownTimer);
            entry.timer?.stop();
            unwatchToastButtons(entry.element);
            unwatchButtons(entry.element);
        }
        queue.line = [];
        queue.promotionScheduled = false;
    }
    seen.overlay = null;
    seen.notifications = null;
    queueEnabled = true;
}

/**
 * Sets where toasts show, and moves the overlay if it exists.
 * @param {string} positionClass One of toastr's six position classes.
 * @returns {boolean} False when the class is not one of them.
 */
export function setToastPosition(positionClass) {
    if (!POSITION_CLASSES.includes(positionClass)) {
        return false;
    }
    toastPosition = positionClass;
    const overlay = getOverlay();
    if (overlay) {
        setPositionClass(overlay, positionClass);
    }
    scheduleToastPlacement();
    return true;
}

/**
 * Sets where in-app notifications show, and moves toastr's container if it exists.
 * @param {string} positionClass One of toastr's six position classes.
 * @returns {boolean} False when the class is not one of them.
 */
export function setNotificationPosition(positionClass) {
    if (!POSITION_CLASSES.includes(positionClass)) {
        return false;
    }
    notificationPosition = positionClass;
    const container = document.getElementById(NOTIFICATION_CONTAINER_ID);
    if (container) {
        setPositionClass(container, positionClass);
    }
    scheduleToastPlacement();
    return true;
}

export function getNotificationPosition() {
    return notificationPosition;
}

/**
 * Puts both containers in the top open modal dialog, or in the body when none is open, and drops the ones that are empty
 * when no dialog is open. A message then shows above a modal dialog and not behind it, and it is not lost when the dialog
 * is removed. It runs whenever a dialog opens or closes, whoever owns the dialog, and before a message is made.
 */
export function placeToastContainers() {
    adoptOrphans();
    const dialog = getTopmostDialog();
    const overlay = getOverlay();
    const notifications = document.getElementById(NOTIFICATION_CONTAINER_ID);
    if (!overlay && !notifications) {
        return;
    }
    const hasMoved = moveContainersInto(dialog ?? document.body);
    if (!dialog) {
        removeOverlayIfEmpty();
        removeEmptyNotificationContainer();
    }
    const liveOverlay = getOverlay();
    const liveNotifications = document.getElementById(NOTIFICATION_CONTAINER_ID);
    const hasVisibleMessages = Boolean(
        (liveOverlay && holdsToasts(liveOverlay))
        || (liveNotifications && holdsToasts(liveNotifications)),
    );
    // Avoid synchronous style resolution and hit-test placement passes when no toast is on screen.
    if (!hasVisibleMessages) {
        return;
    }
    // The app asks at the end of each message, and a container that has stayed where it was can wait for the next frame.
    if (!hasMoved) {
        scheduleToastPlacement();
        return;
    }
    // A container that moved to another parent has no computed style until it is resolved, so it would have nothing to ease
    // from: the place that the dialog gives it is reached by a glide only if the old one is resolved first.
    for (const container of [liveOverlay, liveNotifications]) {
        if (container) {
            void getComputedStyle(container).bottom;
        }
    }
    updateToastPlacement({ glide: true });
    observeToastPlacement();
}

/**
 * A dialog opens, starts to close or closes by a change of `open` or `closing`, whoever owns it, and a modal dialog hides
 * everything outside it. The observer only sees these two attributes, so it is cheap on a document of this size.
 */
function watchDialogs() {
    if (typeof MutationObserver !== 'function' || !globalThis.document?.body) {
        return;
    }
    new MutationObserver(() => placeToastContainers())
        .observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open', 'closing'] });
}

if (globalThis.toastr) {
    hookSubscribe(globalThis.toastr);
}

function applyMotionOptions(options) {
    if (options && typeof options === 'object') {
        options.showMethod = TOAST_SHOW_METHOD;
        options.hideMethod = TOAST_HIDE_METHOD;
        options.showDuration = MOTION_SURFACE;
        options.hideDuration = MOTION_SURFACE;
    }
    return options;
}

/**
 * A finger on a toast holds it like a pointer over it does. Touch sends no hover while the finger is down (the
 * compatibility mouse events come after the release), so the press runs toastr's own hover handlers. A mouse
 * already holds the toast by hovering it.
 */
function holdWhilePressed(jQuery, document) {
    if (!document?.addEventListener) {
        return;
    }
    const release = () => {
        const released = pressed;
        pressed = null;
        released?.triggerHandler('mouseleave');
    };
    document.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'mouse' || !(event.target instanceof Element)) {
            return;
        }
        const element = event.target.closest(`#${NOTIFICATION_CONTAINER_ID} > *, #${TOAST_OVERLAY_ID} > *`);
        if (!element || element.classList.contains(TOAST_MEASURE_CLASS)) {
            return;
        }
        release();
        pressed = jQuery(element);
        pressed.triggerHandler('mouseenter');
    }, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
}

/**
 * @param {object} [dependencies]
 * @param {any} [dependencies.jQuery]
 * @param {any} [dependencies.toastr]
 * @param {(element: HTMLElement) => { width: number, em: number }} [dependencies.measure] Replaces the browser's measure
 * of a toast on one line, for a test that has no layout.
 * @param {(text: string) => string} [dependencies.translate] The app's translation of a UI string.
 */
export function initializeToastMotion({ jQuery = globalThis.jQuery, toastr = globalThis.toastr, measure, translate } = {}) {
    if (initialized || !jQuery?.fn || !toastr) {
        return;
    }
    initialized = true;
    toastrApi = toastr;
    jQueryApi = jQuery;
    measureOverride = measure ?? null;
    translateLabel = translate ?? translateLabel;
    startToastPlacement();
    jQuery.fn[TOAST_SHOW_METHOD] = sbToastIn;
    jQuery.fn[TOAST_HIDE_METHOD] = sbToastOut;
    jQuery.fn[TOAST_CLOSE_METHOD] = sbToastClose;
    jQuery.fn[TOAST_HOLD_METHOD] = sbToastHold;
    hookSubscribe(toastr);
    holdWhilePressed(jQuery, globalThis.document);
    if (globalThis.document?.addEventListener) {
        trackPointer(document);
        notificationStore.start();
    }
    watchDialogs();
    wrapContainerCommands(toastr);
    for (const type of NOTIFIER_TYPES) {
        wrapNotifier(toastr, type);
    }

    // script.js assigns a fresh toastr.options after an awaited page load, so catch reassignment.
    let options = applyMotionOptions(toastr.options ?? {});
    Object.defineProperty(toastr, 'options', {
        configurable: true,
        enumerable: true,
        get: () => options,
        set: value => {
            options = applyMotionOptions(value);
        },
    });
}
