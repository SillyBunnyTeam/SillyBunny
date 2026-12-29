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
 * makes the element; its time, and its end with `onHidden` and the published response, are this module's.
 *
 * The time of an in-app notification follows one rule. Its banner leaves after 4 seconds and the notification centre
 * keeps the message (`notificationStore`). A `timeOut` of 0 in the call turns that off: an error or a warning is then
 * critical and stays until it is dismissed, and an info message is running work: its banner leaves as any other, and the
 * centre keeps its card, apart from the list, until its caller ends it. Any other message with that time stays on screen.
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
    dismissButtonHtml,
    isCritical,
    isHiddenByClass,
    isHighPriority,
    isRoutine,
    isWork,
    makeInertToTaps,
    markButtons,
    measureOnOneLine,
    readCaller,
    runForCaller,
    timingOf,
    unwatchToastButtons,
    watchToastButtons,
} from './sillybunny-toast-form.js';
import {
    MESSAGE,
    aboutOf,
    announceMessage,
    bindPresses,
    createBannerTimer,
    createNotificationStore,
    flash,
    markClickable,
    playNotificationEnter,
    playNotificationLeave,
    repeats,
    shiftOthersAround,
    stopNotificationMotion,
    trackPointer,
    unwatchButtons,
    watchButtons,
    watchShare,
    wordsOf,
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
const { WAITING, SHOWN, LEAVING, LISTED, RUNNING, GONE } = MESSAGE;
/** The id that toastr gives its container. In-app notifications stay in it, because readers and styles look there. */
const NOTIFICATION_CONTAINER_ID = 'toast-container';
/**
 * toastr builds the selector of a container as `'#' + containerId`, so this id makes `$container` hold both containers.
 * toastr checks that one object for being empty after each removal, and `preventDuplicates` forgets the last message
 * then, so it has to be empty only when no toast is left in either container.
 */
const BOTH_CONTAINERS_ID = `${NOTIFICATION_CONTAINER_ID}, #${TOAST_OVERLAY_ID}`;
/** The functions of a call that hear of its message. */
const CALLBACKS = ['onclick', 'onShown', 'onHidden', 'onCloseClick'];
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
 * @property {string|null} words What it says. Null when it has something of its own, so that no other message is a repeat of it.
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
 * @property {string} [source] What keeps it, for work that has no toast (`addWork()`).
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

/** @typedef {import('./sillybunny-toast-notification.js').Said & { hasCallbacks: boolean, canDismiss: boolean }} Said */

/**
 * @typedef {object} FormQueue
 * @property {string} form
 * @property {Message[]} line The messages of the form that are not over and not in the list: the ones that wait, in the order they
 *     show, among the ones that show or leave.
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

/** The messages that hold a place. @param {FormQueue} queue */
const placesIn = queue => queue.line.filter(({ isAside }) => !isAside);
/** @param {FormQueue} queue @param {string} state */
const inState = (queue, state) => placesIn(queue).filter(entry => entry.state === state);
/** A toast takes the place of the one that fades out (libadwaita), and a banner comes once the one before it has gone (GNOME Shell). */
const isOccupied = queue => placesIn(queue).some(({ state }) => state === SHOWN || (state === LEAVING && queue.form === NOTIFICATION_FORM));
/** @returns {Message[]} */
const listedMessages = () => notificationStore.entries.map(({ entry }) => /** @type {any} */ (entry));
/** @returns {Message[]} */
const works = () => /** @type {any[]} */ (notificationStore.works);
/** @returns {Message[]} The work that a call of toastr stands for. */
const toastWorks = () => works().filter(({ source }) => source === undefined);

/** The in-app notifications that the user has not dismissed. The title of the top bar and the notification centre read it. */
export const notificationStore = createNotificationStore({
    takeBanner: moveToCentre,
    retireBanner(entry) {
        if (entry.state === WAITING) {
            moveToCentre(entry);
        } else if (!isHeld(entry.element)) {
            timeIsOver(entry);
        }
    },
    findLost: findLostMessages,
});

let queueEnabled = true;
/** What `createToast()` learns of the message that toastr makes for it. @type {{ $toast?: any, response?: Record<string, any> }|null} */
let capture = null;
/** `toastr.clear()` runs: toastr hides messages because a caller asks for it. */
let isClearing = false;
let userListener = null;
let toastrApi = null;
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
    if (capture) {
        capture.$toast = this;
    }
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
    if (state === LISTED || state === RUNNING || state === GONE) {
        const queue = queues[entry.form];
        queue.line = queue.line.filter(other => other !== entry);
    }
}

/**
 * Shows a message that was made held. toastr's closures read the options object, whose timeouts stay 0, because its hover
 * handlers would start a second timer.
 * @param {Message} entry
 */
function show(entry) {
    const { element } = entry;
    setState(entry, SHOWN);
    entry.shownAt = Date.now();
    entry.hurried = false;
    entry.bannered = true;
    settleOnScreen(element);
    pinLeavingSiblings(element);
    enter(element, () => tellShown(entry));
    entry.timer?.start();
}

/**
 * Puts a shown toast back at the head of its queue, because a high-priority toast takes its place.
 * @param {FormQueue} queue
 * @param {Message} entry
 */
function pushBack(queue, entry) {
    const { element } = entry;
    entry.timer?.stop();
    setState(entry, WAITING);
    entry.resumed = true;
    queue.line = [entry, ...queue.line.filter(other => other !== entry)];
    pin(element);
    playLeave(element, () => {
        element.style.display = 'none';
        element.classList.remove(TOAST_LEAVING_CLASS);
    });
}

/** The time of a message is over: its banner goes, and the notification centre keeps the message unless it is routine. */
function timeIsOver(entry) {
    const isKept = notificationStore.has(entry.element) && !entry.routine;
    leave(entry, { goesTo: isKept ? placeOf(entry) : GONE, canReturn: true });
}

/** Where a message is in the centre. @param {Message} entry */
const placeOf = ({ work }) => (work ? RUNNING : LISTED);

/**
 * Takes a message away for good, wherever it is: the user dismissed it, its action is done, its caller withdrew it, or its
 * time is over and nothing keeps it. Only the banner of running work goes when the user dismisses it.
 * @param {Message|undefined} entry
 * @param {object} [how]
 * @param {boolean} [how.byCaller] As in toastr, a caller that takes away a message that never leaves by itself does not hear of its end.
 * @param {boolean} [how.isDone] Its button has done what it is for.
 * @param {boolean} [how.canReturn] Its time was over.
 * @param {Function} [how.endInToastr]
 */
function takeAway(entry, { byCaller = false, isDone = false, canReturn = false, endInToastr } = {}) {
    if (!entry || entry.state === GONE) {
        return;
    }
    if (!entry.response) {
        entry.endInToastr ??= endInToastr;
    }
    const goesTo = entry.work && !byCaller && !isDone && entry.goesTo !== GONE ? RUNNING : GONE;
    if (entry.state === LEAVING) {
        entry.isUntold ||= byCaller && entry.goesTo === RUNNING;
        entry.goesTo = goesTo;
        entry.canReturn &&= canReturn;
        return;
    }
    entry.isUntold = byCaller && entry.persistent;
    if (entry.state === WAITING) {
        end(entry);
    } else if (entry.state === LISTED || entry.state === RUNNING) {
        setState(entry, LEAVING);
        entry.goesTo = GONE;
        entry.canReturn = false;
        notificationStore.remove(entry.element, () => end(entry));
    } else {
        leave(entry, { goesTo, canReturn });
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
    if (!canReturn) {
        entry.timer?.stop();
    }
    // The next toast shows in the place of this one while this one fades, so this one is taken out of the flow first. The
    // notifications behind a leaving one close the gap while it goes; a toast is only taken out when another waits.
    if (entry.form === NOTIFICATION_FORM || inState(queue, WAITING).length > 0) {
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
    if (entry.goesTo === GONE) {
        end(entry);
    } else {
        moveToCentre(entry);
    }
}

/**
 * Ends the banner of a notification or of running work, or takes it out of the queue, and puts its card into the centre.
 * @param {Message} entry
 */
function moveToCentre(entry) {
    const { element } = entry;
    if (entry.isReplaced) {
        end(entry);
        return;
    }
    entry.timer?.stop();
    setState(entry, placeOf(entry));
    settleOnScreen(element);
    element.style.removeProperty('display');
    markClickable(element, entry.options, { listed: true });
    if (entry.work && !entry.canDismiss) {
        // An X beside the work would read as its Stop. The app ends its own work on every path.
        element.querySelector('.toast-close-button')?.toggleAttribute('hidden', true);
    }
    tellShown(entry);
    if (!entry.critical && !entry.work) {
        tellEnd(entry);
    }
    // A full list can drop the entry as it comes in.
    notificationStore.enter(element);
    scheduleNext(queues[entry.form]);
}

/** The message is over: its card goes, and its caller hears of it. */
function end(entry) {
    const { element } = entry;
    setState(entry, GONE);
    entry.timer?.stop();
    unwatchToastButtons(element);
    unwatchButtons(element);
    entry.unwatchShare?.();
    notificationStore.forget(element);
    if (entry.response) {
        entry.$toast.remove();
        // Its way in can be cut short, and its caller hears of that first.
        if (entry.bannered) {
            tellShown(entry);
        }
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
    const lost = [...new Set([...allQueues.flatMap(queue => queue.line), ...listedMessages(), ...works()])]
        .filter(({ element }) => !element.isConnected && !notificationStore.panel.contains(element));
    for (const entry of lost) {
        if (entry.state === LISTED || entry.state === RUNNING) {
            takeAway(entry, { byCaller: true });
        } else {
            entry.isUntold ||= entry.persistent && (entry.state !== LEAVING || entry.goesTo === RUNNING);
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

const hasFocus = element => Boolean(element?.contains(element.ownerDocument.activeElement));

function isHeld(element) {
    return element.matches(':hover') || element === pressed?.[0] || hasFocus(element);
}

/**
 * A routine toast leaves early while another toast waits, and has its own time again when none does. One that the user
 * hovers, presses or has the focus in keeps its place, and has the new time once they let go of it.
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
    entry.timer.releaseTimeOut = time(entry.extendedTimeOut);
    if (!isHeld(entry.element)) {
        entry.timer.start(Math.max(0, time(entry.timeOut) - (Date.now() - entry.shownAt)));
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
 * The same message is on screen or waits already, so the repeat only keeps it for another timeout, unless that would hold back
 * a message that waits. One that is hovered or has focus inside holds itself, and its timer starts again when it is let go.
 */
function keepRepeat(entry) {
    if (entry.state === SHOWN && !isHeld(entry.element) && inState(queues[entry.form], WAITING).length === 0) {
        entry.shownAt = Date.now();
        entry.hurried = false;
        entry.timer?.start();
    }
    if (entry.state === SHOWN && entry.form === NOTIFICATION_FORM) {
        flash(entry.element);
    }
    notificationStore.renew(entry.element);
    return entry.$toast;
}

/** Keeps the waiting toasts to a number that a user can read through: the oldest routine one goes first. */
function trimWaiting(queue) {
    const waiting = inState(queue, WAITING);
    waiting.filter(entry => !entry.resumed && entry.routine)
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
    dropReplaced();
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

// The wrapper

/** @see BOTH_CONTAINERS_ID */
function pointToastrAtBothContainers() {
    if (typeof toastrApi?.getContainer === 'function') {
        toastrApi.getContainer({ containerId: BOTH_CONTAINERS_ID }, false);
    }
}

/**
 * Calls toastr's own function and returns the element with what toastr publishes about it, which has the options that its closures
 * read. A wrapper of an extension around toastr can answer with something else than the element, and can raise a message itself.
 * @returns {{ $toast: any, response?: Record<string, any> }}
 */
function createToast(original, args) {
    const outer = capture;
    const own = capture = {};
    try {
        const answer = original(...args);
        return { $toast: answer, ...own };
    } finally {
        capture = outer;
    }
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
 * @param {any} message
 * @param {Said} said
 * @param {Record<string, any>} effective
 * @param {Record<string, any>|undefined} optionsOverride
 * @param {boolean} high
 * @param {{ $toast: any, response?: Record<string, any> }} created
 * @returns {Message}
 */
function toastEntry(type, message, said, effective, optionsOverride, high, { $toast, response }) {
    const element = $toast[0];
    const { options } = response;
    const { critical, work } = said;
    // The message is made held, and a hover runs this one from now on.
    options.showMethod = TOAST_SHOW_METHOD;
    const form = placeToast(element, type, effective, options, critical);
    const persistent = timingOf(form, optionsOverride, effective).persistent;
    // The banner of running work has the time that any other has.
    const { timeOut, extendedTimeOut } = work ? timingOf(form, {}, toastrApi.options) : timingOf(form, optionsOverride, effective);
    /** @type {Message} */
    const entry = {
        $toast,
        element,
        options,
        response,
        type,
        form,
        message,
        ...said,
        state: WAITING,
        high,
        urgency: critical ? 2 : Number(effective.priority === 'high'),
        raisedAt: effective.raisedAt,
        // A caller can add a button to its card after the call.
        get routine() {
            return isRoutine(type, element, effective);
        },
        persistent,
        // A dialog lies over the title, and so over the way to the card of running work, which keeps its banner there.
        isAside: isHiddenByClass(element) || (work ? getTopmostDialog() !== null : persistent && !critical),
        timeOut,
        extendedTimeOut,
        onShown: effective.onShown,
        dismiss: () => takeAway(entry),
    };
    messages.set(element, entry);
    if (!persistent || work) {
        entry.timer = createBannerTimer($toast, {
            timeOut,
            releaseTimeOut: extendedTimeOut,
            holdOnHover: options.closeOnHover !== false,
            isKept: () => element === pressed?.[0] || (entry.isAside && work && getTopmostDialog() !== null),
            expire: () => timeIsOver(entry),
            // A bar on running work would say how far the work is.
            onRun: work ? undefined : createProgressBar(element, options),
        });
    }
    if (form === TOAST_FORM) {
        makeInertToTaps($toast, { staysAfterAction: effective.tapToDismiss === false || (work && !entry.canDismiss), dismiss: () => takeAway(entry, { isDone: true }) });
        watchToastButtons(element);
    } else {
        bindPresses($toast, {
            options,
            // `tapToDismiss: false` marks a message whose buttons work in place, as GNOME Shell's `resident` does.
            endsWithButton: options.tapToDismiss !== false && (!persistent || critical),
            isLeaving: () => entry.state === LEAVING || entry.state === GONE,
            isListed: () => entry.state === LISTED || entry.state === RUNNING,
            isKept: () => work || notificationStore.has(element),
            // A click action does not end the work.
            dismiss: () => entry.state !== RUNNING && entry.dismiss(),
            closeList: notificationStore.closeView,
        });
        watchButtons(element);
    }
    if (work) {
        entry.unwatchShare = watchShare(element, notificationStore.announce);
    }
    return entry;
}

/**
 * Puts the card of work that has no toast into the centre.
 * @param {HTMLElement} element @param {string} source
 */
export function addWork(element, source) {
    const entry = /** @type {any} */ ({
        $toast: jQuery(element), element, source, type: 'info', form: NOTIFICATION_FORM, state: WAITING, options: {}, response: {}, work: true, isUntold: true, isSilent: true,
    });
    notificationStore.raise(entry);
    moveToCentre(entry);
    return {
        /** @param {{ hasRing: boolean }} state */
        update({ hasRing }) {
            if (entry.isSilent !== hasRing) return;
            entry.isSilent = !hasRing;
            notificationStore.announce();
        },
        end: () => takeAway(entry),
    };
}

/** Shows the message now, or lets it wait for its turn in the queue of its form. @param {Message} entry */
function present(entry) {
    // Any other message that a class hides or that its caller made to stay does not enter the notification centre.
    if (entry.form === NOTIFICATION_FORM ? entry.work || !entry.isAside : entry.work) {
        notificationStore.raise(entry);
    }
    if (entry.isAside) {
        queues[entry.form].line.push(entry);
        if (entry.form === NOTIFICATION_FORM) {
            placeBanner(entry.element);
        }
        show(entry);
        return;
    }
    if ((entry.work || entry.form === NOTIFICATION_FORM) && !notificationStore.allowsBanner(entry)) {
        // What the server kept is not news.
        if (entry.raisedAt === undefined) {
            announceMessage(entry.element);
        }
        moveToCentre(entry);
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
 * Raises a notification: it shows its banner, waits for it, or goes straight into the list. As in GNOME Shell, two banners wait behind the one on screen, and a critical message
 * always gets its turn.
 * @param {Message} entry
 */
function presentNotification(entry) {
    const queue = queues[NOTIFICATION_FORM];
    if (entry.raisedAt !== undefined || (!entry.critical && placesIn(queue).length >= MAX_BANNERS_IN_QUEUE)) {
        moveToCentre(entry);
        return;
    }
    placeBanner(entry.element);
    insertWaiting(queue, entry);
    if (!isOccupied(queue) && inState(queue, WAITING)[0] === entry) {
        show(entry);
    }
}

/** A newer message takes the place of this one. The user is about to use a card that they hold, so it goes once they let go of it. @param {Message} older */
function replace(older) {
    if (older.state !== SHOWN || !isHeld(older.element)) {
        older.dismiss();
        return;
    }
    older.isReplaced = true;
    older.$toast.on('mouseleave focusout', () => setTimeout(dropReplaced));
}

/** Takes the replaced cards away that the user has let go of. A card that moves with its container loses the focus without an event. */
function dropReplaced() {
    allQueues.flatMap(queue => inState(queue, SHOWN)).filter(({ isReplaced, element }) => isReplaced && !isHeld(element)).forEach(({ dismiss }) => dismiss());
}

function wrapNotifier(toastr, type) {
    if (typeof toastr[type] !== 'function') {
        return;
    }
    const original = toastr[type].bind(toastr);
    toastr[type] = function (message, title, optionsOverride) {
        // The two settings own the containers, and the app draws the close button and the motion, so a call or a global write of
        // these options is not obeyed.
        const about = aboutOf(optionsOverride?.about);
        const effective = { ...toastr.options, ...optionsOverride };
        const { onCloseClick } = effective;
        const forced = {
            ...optionsOverride,
            containerId: NOTIFICATION_CONTAINER_ID,
            target: 'body',
            positionClass: notificationPosition,
            closeButton: true,
            closeHtml: dismissButtonHtml(translateLabel),
            closeClass: 'toast-close-button',
            hideMethod: TOAST_HIDE_METHOD,
            closeMethod: TOAST_CLOSE_METHOD,
            onCloseClick(event) {
                runForCaller(() => onCloseClick?.call(this, event));
            },
        };
        if (!queueEnabled) {
            return showUnqueued(original, message, title, forced);
        }

        findLostMessages();
        const critical = isCritical(type, optionsOverride);
        // toastr remembers one message for this option, until it has emptied its containers itself, which it never does here.
        if (effective.preventDuplicates && !about && [...allQueues.flatMap(({ line }) => line), ...toastWorks()]
            .some(other => other.message === message && other.state !== LEAVING && (other.critical || !critical))) {
            return undefined;
        }

        // Every message is made held: its form, and so its queue and its timing, is known only from the element.
        const created = createToast(original, [message, title, {
            ...forced,
            showMethod: TOAST_HOLD_METHOD,
            preventDuplicates: false,
            timeOut: 0,
            extendedTimeOut: 0,
            onShown: () => {},
        }]);
        const { $toast, response } = created;
        if (!$toast) {
            return $toast;
        }
        if (!response) {
            return recoverUncaptured(original, created, message, title, forced);
        }

        const [element] = $toast;
        const work = isWork(type, optionsOverride) && !isHiddenByClass(element);
        const high = !work && isHighPriority(message, effective);
        const hasCallbacks = CALLBACKS.some(name => typeof optionsOverride?.[name] === 'function');
        const canDismiss = work && (Boolean(optionsOverride.canDismiss) || readCaller(new Error().stack) !== null);
        const said = { about, critical, work, canDismiss, hasCallbacks, words: wordsOf({ element, type, options: response.options, hasCallbacks }) };
        const repeated = [...allQueues.flatMap(placesIn), ...listedMessages()].filter(older => repeats(said, older));
        // A repeat that brings nothing new keeps the older message. A node can be the caller's own, which it goes on to change.
        const same = said.words !== null && typeof message === 'string' && !high && Number(effective.timeOut) > 0
            && repeated.find(older => !older.persistent && (older.state === SHOWN || older.state === WAITING) && wordsOf(older) === said.words);
        if (same) {
            $toast.remove();
            return keepRepeat(same);
        }
        runForCaller(() => userListener?.(response));
        if (!element.isConnected) {
            // The listener of toastr.subscribe() has removed it.
            return $toast;
        }

        const entry = toastEntry(type, message, said, effective, optionsOverride, high, created);
        const notifications = document.getElementById(NOTIFICATION_CONTAINER_ID);
        if (notifications) {
            watchContainer(notifications);
        }
        if (!entry.isAside) {
            repeated.forEach(replace);
        }
        present(entry);
        return $toast;
    };
}

/**
 * toastr's `clear()` and `remove()` act on the one container that it looked up last. Both containers are one for them
 * now, so a call without a toast reaches every message, and a call with a toast acts on that toast wherever it is. For a toast that
 * has the focus toastr falls back to every message. Running work ends wherever its card is, because nothing else would end it.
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
        toastr[command] = function (...args) {
            const [$toast, how] = args;
            const ended = toastWorks().filter(({ element }) => !$toast || element === getToastElement($toast));
            ended.forEach(entry => takeAway(entry, { byCaller: true }));
            if ($toast && ended.length > 0) {
                return;
            }
            if ($toast && hasFocus(getToastElement($toast)) && !(command === 'clear' && how?.force)) {
                return;
            }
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
 * for every message that it holds, so it listens first and passes every event on to the listener that the app
 * sets. This has to run before the app calls toastr.subscribe.
 */
function hookSubscribe(toastr) {
    if (typeof toastr.subscribe !== 'function') {
        return;
    }
    const subscribe = toastr.subscribe.bind(toastr);
    subscribe((args) => {
        if (capture) {
            // The wrapper passes it on, once it is known that the message is not a repeat.
            capture.response = args;
        } else {
            runForCaller(() => userListener?.(args));
        }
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
 * Puts the queues around toastr. This happens as the module loads, because a message of the start-up, such as the one that the app
 * could not start, has to go through them too.
 */
function takeOver(jQuery, toastr) {
    if (toastrApi || !jQuery?.fn || !toastr) {
        return;
    }
    toastrApi = toastr;
    jQuery.fn[TOAST_SHOW_METHOD] = sbToastIn;
    jQuery.fn[TOAST_HIDE_METHOD] = sbToastOut;
    jQuery.fn[TOAST_CLOSE_METHOD] = sbToastClose;
    jQuery.fn[TOAST_HOLD_METHOD] = sbToastHold;
    hookSubscribe(toastr);
    wrapContainerCommands(toastr);
    for (const type of NOTIFIER_TYPES) {
        wrapNotifier(toastr, type);
    }

    // script.js assigns a fresh toastr.options, so catch reassignment.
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

if (typeof globalThis.toastr?.subscribe === 'function') {
    takeOver(globalThis.jQuery, globalThis.toastr);
}

/**
 * Starts what a message needs of the page: where it stands, the pointer and the finger on it, and the list.
 * @param {object} [dependencies]
 * @param {any} [dependencies.jQuery]
 * @param {any} [dependencies.toastr]
 * @param {(element: HTMLElement) => { width: number, em: number }} [dependencies.measure] Replaces the browser's measure
 * of a toast on one line, for a test that has no layout.
 * @param {(text: string) => string} [dependencies.translate] The app's translation of a UI string.
 */
export function initializeToastMotion({ jQuery = globalThis.jQuery, toastr = globalThis.toastr, measure, translate } = {}) {
    takeOver(jQuery, toastr);
    if (initialized || !toastrApi) {
        return;
    }
    initialized = true;
    measureOverride = measure ?? null;
    translateLabel = translate ?? translateLabel;
    startToastPlacement();
    holdWhilePressed(jQuery, globalThis.document);
    if (globalThis.document?.addEventListener) {
        trackPointer(document);
        notificationStore.start();
    }
    watchDialogs();
}
