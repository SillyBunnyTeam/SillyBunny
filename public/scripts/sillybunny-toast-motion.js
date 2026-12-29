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
    BUTTON_SELECTOR,
    NOTIFICATION_FORM,
    NOTIFICATION_FORM_CLASS,
    TOAST_FORM,
    TOAST_FORM_CLASS,
    TOAST_MEASURE_CLASS,
    TOAST_OVERLAY_ID,
    classifyToast,
    isRoutine,
    markButtons,
    measureOnOneLine,
    unwatchToastButtons,
    watchToastButtons,
} from './sillybunny-toast-form.js';
import {
    NOTIFICATION_TIMEOUT,
    bindCardClick,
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
const DEFAULT_TIME_OUT = 5000;
const DEFAULT_EXTENDED_TIME_OUT = 1000;
const WAITING = 'waiting';
const SHOWN = 'shown';
const LISTED = 'listed';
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

const leaving = new WeakSet();
/**
 * Messages that the user or the caller made go: Dismiss, a click on the card, or a call of `clear()`. A pointer that is
 * over such a message when it starts to leave must not bring it back, which a hover over a leaving message does when a
 * timeout is what ends it. The pointer is still over it after the press that dismissed it, and the browser reports the
 * pointer as entering again when the page moves the message's container (a dialog that opens) or blocks frames.
 */
const dismissed = new WeakSet();
let initialized = false;

/**
 * @typedef {object} QueuedToast
 * @property {any} $toast The jQuery element toastr returned.
 * @property {HTMLElement} element
 * @property {Record<string, any>} options The options object that toastr's own closures read.
 * @property {string} type
 * @property {string} form
 * @property {string|null} key Same type, title and message, for collapsing repeats. Null when a repeat is not a duplicate.
 * @property {string} state
 * @property {boolean} high The toast asked to show at once.
 * @property {number} urgency The place of a notification that waits: critical, then `priority: 'high'`, then the rest.
 * @property {boolean} routine An info or success message that asks for nothing and leaves by itself.
 * @property {boolean} critical An error or a warning that the caller made stay with a timeOut of 0.
 * @property {boolean} persistent The caller made it stay with a timeOut of 0. Unless it is critical, it shows at once and is not in a queue.
 * @property {boolean} resumed True once the toast was shown and pushed back by a high-priority toast.
 * @property {string} showMethod
 * @property {number} timeOut
 * @property {number|undefined} extendedTimeOut Of a notification: the call's own value only.
 * @property {number} [shownAt]
 * @property {boolean} [hurried] The toast leaves early, because another one waits.
 * @property {{ start: () => void, stop: () => void }} [timer] The timer of a banner. A toast keeps toastr's.
 * @property {boolean} [expired] The banner leaves because its time is over, and not because someone took the message away.
 * @property {() => void} dismiss Takes the message away for good, wherever it is.
 * @property {Function|undefined} onShown
 * @property {Animation|undefined} [progress] The running animation of the progress bar.
 * @property {boolean} [progressBound] True once the hover handlers of the progress bar are bound.
 * @property {boolean} [startingTimer] True while startHideTimer runs the hover handler of toastr.
 */

/**
 * @typedef {object} FormQueue
 * @property {string} form
 * @property {QueuedToast[]} shown The message on screen, if there is one.
 * @property {QueuedToast[]} waiting In the order they show.
 * @property {number} hiding How many messages of this form play their leave animation.
 * @property {boolean} promotionScheduled
 */

/** @type {WeakMap<HTMLElement, QueuedToast>} */
const queued = new WeakMap();

/** @returns {FormQueue} */
function createQueue(form) {
    return { form, shown: [], waiting: [], hiding: 0, promotionScheduled: false };
}

const queues = {
    [TOAST_FORM]: createQueue(TOAST_FORM),
    [NOTIFICATION_FORM]: createQueue(NOTIFICATION_FORM),
};
const allQueues = Object.values(queues);

/** A toast takes the place of the one that fades out (libadwaita), and a banner comes once the one before it has gone (GNOME Shell). */
const isOccupied = queue => queue.shown.length > 0 || (queue.form === NOTIFICATION_FORM && queue.hiding > 0);

/** The in-app notifications that the user has not dismissed. The title of the top bar and the notification centre read it. */
export const notificationStore = createNotificationStore({ takeBanner: moveToList });

let queueEnabled = true;
let capturedOptions = null;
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

function isHidden(element) {
    return element.style.display === 'none';
}

/** A toast without a form marker is one that toastr made without this wrapper, which sits in #toast-container. */
function queueOf(element) {
    return element.classList.contains(TOAST_FORM_CLASS) ? queues[TOAST_FORM] : queues[NOTIFICATION_FORM];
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

function showDuration(element) {
    return queueOf(element).hiding > 0 ? TOAST_REPLACE_DURATION : MOTION_SURFACE;
}

function enter(element, complete) {
    if (!isToastForm(element)) {
        // The notifications that are on screen make room for the one that comes, and slide to their new places.
        shiftOthersAround(element, () => element.style.removeProperty('display'));
        playNotificationEnter(element, edgeOfToast(element), { complete: () => complete?.call(element) });
        return;
    }
    element.style.removeProperty('display');
    play(element, [{ transform: `translateY(${toastEnterOffset(element)})` }, { transform: 'none' }], {
        duration: showDuration(element),
        easing: MOTION_EASE,
        reducedKeyframes: FADE_IN,
        onFinish: () => complete?.call(element),
    });
}

/**
 * The leave animation of a toast, and of one that a high-priority toast pushes back: a fade and a scale to 0.95. An
 * in-app notification leaves as GNOME Shell's banner does.
 */
function playLeave(element, { onFinish, onEnd }) {
    if (!isToastForm(element)) {
        playNotificationLeave(element, edgeOfToast(element), { onFinish, onEnd });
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
        onFinish,
        onEnd,
    });
}

/** A toast that a pointer saved while it left is on screen again, so it takes a place in its queue if one is free. */
function keepShown(entry) {
    const queue = entry && queues[entry.form];
    if (entry) {
        entry.expired = false;
    }
    if (queue && !queue.shown.includes(entry) && queue.shown.length === 0) {
        queue.shown.push(entry);
    }
}

/** toastr calls this as `$toast[showMethod]({ duration, easing, complete })`, and again on hover. */
function sbToastIn({ complete } = {}) {
    const element = getToastElement(this);
    if (!element) {
        complete?.();
        return this;
    }

    if (leaving.has(element) && dismissed.has(element)) {
        return this;
    }
    if (leaving.has(element)) {
        // Hovering a toast while it leaves keeps it, like toastr's stop(true, true) + fadeIn.
        leaving.delete(element);
        stopMotion(element);
        stopNotificationMotion(element);
        element.classList.remove(TOAST_LEAVING_CLASS);
        // The notifications that closed the gap move back.
        shiftOthersAround(element, () => unpin(element));
        keepShown(queued.get(element));
        complete?.call(element);
        return this;
    }
    if (!isHidden(element)) {
        complete?.call(element);
        return this;
    }

    enter(element, complete);
    return this;
}

/** The method of a toast that waits: toastr has hidden the element and the queue shows it later. */
function sbToastHold() {
    return this;
}

function disconnectToastObservers(element) {
    unwatchToastButtons(element);
    unwatchButtons(element);
}

function leave(element, { pinned = false, complete = null } = {}) {
    const queue = queueOf(element);
    leaving.add(element);
    element.classList.add(TOAST_LEAVING_CLASS);
    if (pinned) {
        // The notifications behind a leaving one close the gap while it goes.
        shiftOthersAround(element, () => pin(element));
    }
    queue.hiding += 1;
    playLeave(element, {
        onFinish: () => {
            leaving.delete(element);
            disconnectToastObservers(element);
            // toastr's removeToast() skips elements that are still :visible.
            element.style.display = 'none';
            pointToastrAtBothContainers();
            complete?.call(element);
        },
        onEnd: () => {
            queue.hiding -= 1;
            scheduleNext(queue);
        },
    });
}

/** toastr calls this as `$toast[hideMethod]({ duration, easing, complete })` and removes the toast in `complete`. */
function sbToastOut({ complete } = {}) {
    const element = getToastElement(this);
    if (!element) {
        complete?.();
        return this;
    }
    if (leaving.has(element)) {
        // A banner that goes into the list can still be dismissed on its way.
        notificationStore.forget(element);
        return this;
    }

    const entry = queued.get(element);
    const queue = entry ? queues[entry.form] : null;
    if (entry?.state === LISTED) {
        removeFromList(element, complete);
        return this;
    }
    // A banner that timed out goes into the list, and toastr's `complete`, which removes the card, does not run.
    if (!entry?.expired || entry.routine) {
        entry?.timer?.stop();
        notificationStore.forget(element);
    }
    if (entry?.state === WAITING) {
        // A toast that never showed has nothing to animate. toastr removes it in `complete`.
        queue.waiting = queue.waiting.filter(other => other !== entry);
        disconnectToastObservers(element);
        element.style.display = 'none';
        pointToastrAtBothContainers();
        complete?.call(element);
        paceToasts();
        return this;
    }

    const wasShown = queue !== null && queue.shown.includes(entry);
    if (wasShown) {
        queue.shown = queue.shown.filter(other => other !== entry);
    }
    // The next toast shows in the place of this one while this one fades, so this one is taken out of the flow first.
    // A notification is always pinned, so the ones behind it close the gap while it goes; a toast only when another waits.
    leave(element, {
        pinned: !isToastForm(element) || (wasShown && queue.waiting.length > 0),
        complete: () => (notificationStore.has(element) ? moveToList(entry) : complete?.call(element)),
    });
    if (wasShown) {
        scheduleNext(queue);
    }
    return this;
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
        if (sibling !== element && leaving.has(sibling) && sibling.style.position !== 'absolute') {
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

function pruneDetached() {
    // A message in a container that left the document with its dialog is not gone yet.
    adoptOrphans();
    for (const queue of allQueues) {
        queue.waiting = queue.waiting.filter(entry => {
            if (!entry.element.isConnected) {
                disconnectToastObservers(entry.element);
                entry.timer?.stop();
                notificationStore.forget(entry.element);
                return false;
            }
            return true;
        });
        queue.shown = queue.shown.filter(entry => {
            if (!entry.element.isConnected) {
                disconnectToastObservers(entry.element);
                entry.timer?.stop();
                notificationStore.forget(entry.element);
                return false;
            }
            return true;
        });
    }
}

/**
 * Starts the hide timer of a toast that was created without one. toastr starts it only while it shows the toast, and
 * keeps no handle to it outside its closures, so this runs the handler of a pointer that leaves the toast with the
 * timeout as the extended timeout.
 * @param {QueuedToast} entry
 * @param {number} [timeOut]
 */
function startHideTimer(entry, timeOut = entry.timeOut) {
    const { options, $toast } = entry;
    if (!(entry.timeOut > 0)) {
        return;
    }
    if (options.closeOnHover === false) {
        // Without hover handlers there is nothing to run, so the timer is the module's own.
        setTimeout(() => toastrApi.clear($toast), timeOut);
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

/** Runs the progress bar of a message down over `duration`, or stops it where it is when that is null. */
function drawProgress(entry, duration) {
    const { options, element } = entry;
    if (!options.progressBar) {
        return;
    }
    if (duration === null) {
        entry.progress?.pause();
        return;
    }
    const progressClass = options.progressClass ?? 'toast-progress';
    const bar = [...element.children].find(child => child.classList.contains(progressClass));
    if (typeof bar?.animate === 'function') {
        entry.progress?.cancel();
        entry.progress = bar.animate([{ width: '100%' }, { width: '0%' }], { duration, easing: 'linear', fill: 'forwards' });
    }
}

/**
 * toastr runs the progress bar only while it shows a toast that has a timeout, and every toast is made held, so the
 * bar runs here: down over the timeout, stopped while the toast is held, and down over the extended timeout after it.
 * @param {QueuedToast} entry
 */
function runProgressBar(entry) {
    const { options, $toast } = entry;
    if (!options.progressBar || !(entry.timeOut > 0)) {
        return;
    }
    if (!entry.progressBound) {
        entry.progressBound = true;
        $toast.on('mouseenter', () => drawProgress(entry, null));
        $toast.on('mouseleave', () => {
            if (!entry.startingTimer && entry.extendedTimeOut > 0) {
                drawProgress(entry, entry.extendedTimeOut);
            }
        });
    }
    drawProgress(entry, entry.timeOut);
}

/**
 * Shows a toast that was made held. toastr's closures read the options object, so it gets the real values again. The
 * timeouts of a notification stay 0 in that object, because toastr's hover handlers would start a second timer.
 * @param {QueuedToast} entry
 */
function show(entry) {
    const { options, $toast, element } = entry;
    options.showMethod = entry.showMethod;
    if (entry.form === TOAST_FORM) {
        options.timeOut = entry.timeOut;
        options.extendedTimeOut = entry.extendedTimeOut;
    }
    entry.shownAt = Date.now();
    entry.hurried = false;
    entry.expired = false;
    leaving.delete(element);
    stopMotion(element);
    stopNotificationMotion(element);
    element.classList.remove(TOAST_LEAVING_CLASS);
    unpin(element);
    pinLeavingSiblings(element);
    // A toast that was pushed back by a high-priority toast already ran onShown.
    $toast[entry.showMethod]({ complete: entry.resumed ? undefined : entry.onShown });
    runTimer(entry);
}

/** Starts the time of a message, or starts it over. @param {QueuedToast} entry */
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
    const [entry] = queue.shown;
    const hurried = queue.waiting.length > 0;
    if (!entry?.routine || entry.high || entry.hurried === hurried) {
        return;
    }
    entry.hurried = hurried;
    const time = full => (hurried ? Math.min(TOAST_HURRIED_TIMEOUT, full) : full);
    entry.options.extendedTimeOut = time(entry.extendedTimeOut);
    if (!isHeld(entry.element)) {
        entry.$toast.triggerHandler('mouseenter');
        startHideTimer(entry, Math.max(0, time(entry.timeOut) - (Date.now() - entry.shownAt)));
    }
}

/**
 * @param {FormQueue} queue
 * @param {QueuedToast} entry
 */
function activate(queue, entry) {
    queue.shown.push(entry);
    entry.state = SHOWN;
    notificationStore.bannerShown(entry.element);
    show(entry);
}

/** @param {FormQueue} queue */
function showNext(queue) {
    queue.promotionScheduled = false;
    pruneDetached();
    if (!isOccupied(queue) && queue.waiting.length > 0) {
        activate(queue, queue.waiting.shift());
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
 * Puts a shown toast back at the head of its queue and stops its hide timer.
 * @param {FormQueue} queue
 * @param {QueuedToast} entry
 */
function pushBack(queue, entry) {
    queue.shown = queue.shown.filter(other => other !== entry);
    // The handler of a pointer that enters the toast clears its hide timer.
    entry.$toast.triggerHandler('mouseenter');
    entry.state = WAITING;
    entry.resumed = true;
    queue.waiting.unshift(entry);
    const { element } = entry;
    leaving.add(element);
    element.classList.add(TOAST_LEAVING_CLASS);
    pin(element);
    queue.hiding += 1;
    playLeave(element, {
        onFinish: () => {
            leaving.delete(element);
            element.style.display = 'none';
        },
        onEnd: () => {
            queue.hiding -= 1;
        },
    });
}

/**
 * A toast with a button, such as an Undo, or one that asks for it with `priority: 'high'`. The buttons of this app's
 * toasts are in the markup of a message that is not escaped, as a string, a jQuery object or a node.
 */
function isHighPriority(message, options) {
    if (options.priority === 'high') {
        return true;
    }
    const buttons = 'button, [role="button"]';
    const root = message?.jquery ? message[0] : message;
    if (typeof root === 'string') {
        return options.escapeHtml === false && /<button[\s>]|role=["']button["']/i.test(root);
    }
    return root instanceof Element && (root.matches(buttons) || root.querySelector(buttons) !== null);
}

function duplicateKey(type, title, message, options, high) {
    // With preventDuplicates, toastr answers a repeat itself, and a caller may read that answer. A toast that never
    // times out is a state that a caller updates, and two of them are not one.
    if (high || typeof message !== 'string' || options.onclick || options.onShown || options.preventDuplicates || !(Number(options.timeOut) > 0)) {
        return null;
    }
    return `${type}\u0000${title ?? ''}\u0000${message}`;
}

/** @returns {{ queue: FormQueue, entry: QueuedToast }|null} The message with this key that is shown or waits, in either form. */
function findDuplicate(key) {
    for (const queue of allQueues) {
        const entry = [...queue.shown, ...queue.waiting].find(other => other.key === key);
        if (entry) {
            return { queue, entry };
        }
    }
    return null;
}

/**
 * The same message is on screen or waits already, so the repeat only keeps it for another timeout. A toast that is
 * hovered or has focus inside holds itself, and toastr starts its timer again when it is let go.
 */
function keepRepeat({ queue, entry }) {
    if (queue.shown.includes(entry) && entry.timeOut > 0 && !isHeld(entry.element)) {
        if (entry.form === TOAST_FORM) {
            entry.$toast.triggerHandler('mouseenter');
        }
        entry.shownAt = Date.now();
        entry.hurried = false;
        runTimer(entry);
        paceToasts();
    }
    notificationStore.renew(entry.element);
    return entry.$toast;
}

function dropWaiting(queue, entry) {
    queue.waiting = queue.waiting.filter(other => other !== entry);
    disconnectToastObservers(entry.element);
    toastrApi.remove(entry.$toast);
    entry.options.onHidden?.();
}

/** Keeps the waiting toasts to a number that a user can read through: the oldest info or success one goes first. */
function trimWaiting(queue) {
    while (queue.waiting.length > TOAST_MAX_WAITING) {
        const oldest = queue.waiting.find(entry => !entry.resumed && (entry.type === 'info' || entry.type === 'success'));
        if (!oldest) {
            return;
        }
        dropWaiting(queue, oldest);
    }
}

/** An error goes ahead of the toasts that are not errors, so a long queue of notices does not hide it. Notifications wait by urgency. */
function insertWaiting(queue, entry) {
    const goesBefore = entry.form === NOTIFICATION_FORM
        ? other => other.urgency < entry.urgency
        : other => entry.type === 'error' && !other.resumed && other.type !== 'error';
    const index = queue.waiting.findIndex(goesBefore);
    queue.waiting.splice(index === -1 ? queue.waiting.length : index, 0, entry);
}

// The list of the notification centre

/**
 * Ends the banner of a notification, or takes it out of the queue, and puts its card into the list.
 * @param {QueuedToast} entry
 */
function moveToList(entry) {
    const { element } = entry;
    const queue = queues[NOTIFICATION_FORM];
    entry.timer?.stop();
    entry.progress?.cancel();
    queue.shown = queue.shown.filter(other => other !== entry);
    queue.waiting = queue.waiting.filter(other => other !== entry);
    entry.state = LISTED;
    leaving.delete(element);
    stopMotion(element);
    stopNotificationMotion(element);
    element.classList.remove(TOAST_LEAVING_CLASS);
    unpin(element);
    element.style.removeProperty('display');
    markClickable(element, entry.options, { listed: true });
    // The leave animation ends this observer, and a caller can still change the buttons of an entry.
    watchButtons(element);
    notificationStore.enter(element);
    if (!entry.critical) {
        queueMicrotask(() => endForCaller(entry));
    }
    letToastrForget();
    scheduleNext(queue);
}

/**
 * `onHidden` tells a caller that its message is off the screen, and a caller can wait for it, as `/echo awaitDismissal`
 * does. It runs once, when the banner is over or when a message that has none goes into the list. A critical message is
 * not over until it is dismissed.
 * @param {QueuedToast} entry
 */
function endForCaller({ options }) {
    const { onHidden } = options;
    options.onHidden = undefined;
    onHidden?.();
}

/** @param {HTMLElement} element @param {(() => void)|undefined} complete toastr's own end of a message, which removes a hidden element. */
function removeFromList(element, complete) {
    notificationStore.forget(element);
    notificationStore.remove(element, () => {
        disconnectToastObservers(element);
        element.style.display = 'none';
        pointToastrAtBothContainers();
        complete?.call(element);
        element.remove();
    });
}

/**
 * toastr forgets the last message of `preventDuplicates` only when it takes the last message out of its containers
 * itself, and a card that goes into the list does not go through it. Without this a repeat would be refused although
 * its banner is gone.
 */
function letToastrForget() {
    toastrApi.remove(jQueryApi(document.createElement('div')));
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

/** Both containers are children of `host`. The messages show above a modal dialog only when they are inside it. */
function moveContainersInto(host) {
    const notifications = document.getElementById(NOTIFICATION_CONTAINER_ID);
    for (const container of [getOverlay(), notifications]) {
        if (container && container.parentElement !== host) {
            host.append(container);
        }
    }
    seen.notifications = notifications ?? seen.notifications;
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
    pruneDetached();
    for (const queue of allQueues) {
        if (queue.waiting.length > 0) {
            scheduleNext(queue);
        }
    }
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
 * @returns {string} The form.
 */
function placeToast(element, type, effective, options) {
    // toastr made its container in the body if there was none, and a modal dialog hides everything outside it.
    moveContainersInto(getTopmostDialog() ?? document.body);
    const measure = (toast) => {
        ensureOverlay();
        return (measureOverride ?? measureOnOneLine)(toast);
    };
    const { form } = classifyToast(element, effective, { type, measure });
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

/**
 * A class can hide a toast, as WI-Bulk-Mover's `toastClass = 'displayNone'` does to silence every toast during a bulk
 * move. A toast made held has an inline `display: none`, so the inline value is taken off while the class is read.
 */
function isHiddenByClass(element) {
    const inline = element.style.getPropertyValue('display');
    const priority = element.style.getPropertyPriority('display');
    element.style.removeProperty('display');
    try {
        return getComputedStyle(element).display === 'none';
    } finally {
        if (inline) {
            element.style.setProperty('display', inline, priority);
        }
    }
}

// Timing

function hasOwnValue(options, name) {
    return options != null && options[name] !== undefined;
}

/**
 * A toast keeps the timing of the call. A banner leaves after `NOTIFICATION_TIMEOUT` whatever its kind is, and follows a
 * pointer that leaves it as GNOME Shell's does. A time that the call sets itself replaces these, and a global
 * `toastr.options.timeOut` is not the call's own.
 * @returns {{ timeOut: number, extendedTimeOut: number|undefined, persistent: boolean }}
 */
function timingOf(form, optionsOverride, effective) {
    if (form === TOAST_FORM) {
        const timeOut = Number(effective.timeOut ?? DEFAULT_TIME_OUT);
        return { timeOut, extendedTimeOut: Number(effective.extendedTimeOut ?? DEFAULT_EXTENDED_TIME_OUT), persistent: !(timeOut > 0) };
    }
    const timeOut = hasOwnValue(optionsOverride, 'timeOut') ? Number(optionsOverride.timeOut) : NOTIFICATION_TIMEOUT;
    const extendedTimeOut = hasOwnValue(optionsOverride, 'extendedTimeOut') ? Number(optionsOverride.extendedTimeOut) : undefined;
    return { timeOut, extendedTimeOut, persistent: !(timeOut > 0) };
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

/**
 * Hides a toast through toastr's own `hideToast`, which is the function that the close button runs: it clears the hide
 * timer and runs `onHidden` and the `hidden` publish when the toast has left, and `override` hides a toast that has
 * focus inside. The call's `onCloseClick` is set aside while the handler runs, because the toast was not closed by a
 * click on Dismiss.
 * @param {any} $toast
 * @param {Record<string, any>} options The options object that toastr's closures read.
 */
function hideThroughToastr($toast, options) {
    const close = $toast.children('.toast-close-button');
    if (close.length === 0) {
        toastrApi.clear($toast, { force: true });
        return;
    }
    const { onCloseClick } = options;
    options.onCloseClick = undefined;
    try {
        close.triggerHandler('click');
    } finally {
        options.onCloseClick = onCloseClick;
    }
}

/** Takes a message away for good, because the user or its own action is done with it. */
function dismissThroughToastr($toast, options) {
    dismissed.add($toast[0]);
    hideThroughToastr($toast, options);
}

/**
 * Runs `after` once a press on a button of the message is over, so that the handler of the caller runs first, on a button
 * that is still enabled. The capture phase sees the click whether or not that handler stops it.
 * @param {HTMLElement} element
 * @param {(button: Element|null) => void} after Gets null for a press that is not on a button of the message.
 */
function afterPress(element, after) {
    element.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest(BUTTON_SELECTOR) : null;
        const isMessageButton = button !== null && element.querySelector('.toast-message')?.contains(button);
        setTimeout(() => after(isMessageButton ? button : null), 0);
    }, true);
}

/**
 * Tapping a toast does nothing: its button and its close button are the only ways to act on it. toastr binds the tap
 * to dismiss when it creates the toast, before the form is known, and the app's listener adds the "Tap to close" hint
 * after that, so both are taken off once the toast is known to be a toast. The close button is the last part of a toast,
 * and toastr puts it first.
 *
 * A press on the button of a toast dismisses it, as libadwaita's `action_clicked_cb` does: the button runs its action
 * once, is disabled, and the toast goes. A toast that a caller made with `tapToDismiss: false` keeps its button and stays.
 * @param {any} $toast
 * @param {boolean} dismissesAfterAction
 * @param {Record<string, any>} options The options object that toastr's closures read.
 */
function makeInertToTaps($toast, dismissesAfterAction, options) {
    const element = $toast[0];
    $toast.off('click');
    element.classList.remove('interactable');
    element.removeAttribute('title');
    const close = [...element.children].find(child => child.classList.contains('toast-close-button'));
    if (close) {
        element.append(close);
    }
    if (dismissesAfterAction) {
        afterPress(element, (button) => {
            if (!button) {
                return;
            }
            button.setAttribute('aria-disabled', 'true');
            if (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) {
                button.disabled = true;
            }
            dismissThroughToastr($toast, options);
        });
    }
}

/**
 * Binds what a press on an in-app notification does. Its default action and its buttons end the message, as GNOME
 * Shell's do, except on a progress message, which its caller ends, and on one that the caller made with
 * `tapToDismiss: false`. An action shows something in the window, so the open list closes, also when the caller took the
 * message away itself, as a link that acts as a button does.
 * @param {QueuedToast} entry
 */
function bindActions(entry) {
    const { $toast, element, options } = entry;
    let pressedInList = false;
    const closeListIfGone = () => {
        if (pressedInList && !notificationStore.has(element)) {
            notificationStore.closeView();
        }
    };
    bindCardClick($toast, {
        options,
        isLeaving: () => leaving.has(element),
        isListed: () => entry.state === LISTED,
        dismiss: () => {
            entry.dismiss();
            closeListIfGone();
        },
    });
    element.addEventListener('click', ({ target }) => {
        pressedInList = entry.state === LISTED && !(target instanceof Element && target.closest('.toast-close-button'));
    }, true);
    afterPress(element, (button) => {
        const endsMessage = button !== null && options.tapToDismiss !== false && (!entry.persistent || entry.critical);
        if (endsMessage && (entry.state !== LISTED || notificationStore.has(element))) {
            entry.dismiss();
        }
        closeListIfGone();
    });
}

// The wrapper

/** @see BOTH_CONTAINERS_ID */
function pointToastrAtBothContainers() {
    if (typeof toastrApi?.getContainer === 'function') {
        toastrApi.getContainer({ containerId: BOTH_CONTAINERS_ID }, false);
    }
}

/** Calls toastr's own function and returns the element with the options object that toastr's closures read. */
function createToast(original, args) {
    capturedOptions = null;
    const $toast = original(...args);
    const options = capturedOptions;
    capturedOptions = null;
    return { $toast, options };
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
 * @param {{ $toast: any, options: Record<string, any> }} created
 * @returns {QueuedToast}
 */
function toastEntry(type, key, effective, optionsOverride, high, { $toast, options }) {
    const element = $toast[0];
    const form = placeToast(element, type, effective, options);
    const { timeOut, extendedTimeOut, persistent } = timingOf(form, optionsOverride, effective);
    const critical = form === NOTIFICATION_FORM && persistent && (type === 'error' || type === 'warning');
    /** @type {QueuedToast} */
    const entry = {
        $toast,
        element,
        options,
        type,
        form,
        key,
        state: SHOWN,
        high,
        urgency: critical ? 2 : Number(effective.priority === 'high'),
        routine: isRoutine(type, element, effective),
        critical,
        persistent,
        resumed: false,
        showMethod: effective.showMethod ?? TOAST_SHOW_METHOD,
        timeOut,
        extendedTimeOut,
        onShown: effective.onShown,
        dismiss: () => dismissThroughToastr($toast, options),
    };
    if (form === TOAST_FORM) {
        makeInertToTaps($toast, effective.tapToDismiss !== false, options);
        watchToastButtons(element);
    } else {
        bindActions(entry);
        watchButtons(element);
        if (!persistent) {
            entry.timer = createBannerTimer($toast, {
                timeOut,
                releaseTimeOut: extendedTimeOut,
                holdOnHover: options.closeOnHover !== false,
                expire: () => {
                    entry.expired = true;
                    hideThroughToastr($toast, options);
                },
                onRun: duration => drawProgress(entry, duration),
            });
        }
    }
    // toastr binds the close button itself, so this notes the press before it runs.
    element.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.closest('.toast-close-button')) {
            dismissed.add(element);
        }
    }, true);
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

    queued.set(entry.element, entry);
    if (entry.form === NOTIFICATION_FORM) {
        presentNotification(entry);
        return;
    }

    const queue = queues[TOAST_FORM];
    if (entry.high || (queue.shown.length === 0 && queue.waiting.length === 0)) {
        if (queue.shown.length > 0) {
            pushBack(queue, queue.shown[0]);
        }
        activate(queue, entry);
        return;
    }

    entry.state = WAITING;
    insertWaiting(queue, entry);
    trimWaiting(queue);
    if (queue.shown.length === 0) {
        scheduleNext(queue);
    }
    paceToasts();
}

/**
 * Raises a notification: it takes the place of an older one with the same words, and shows its banner, waits for it, or
 * goes straight into the list. As in GNOME Shell, two banners wait behind the one on screen, and a critical message
 * always gets its turn.
 * @param {QueuedToast} entry
 */
function presentNotification(entry) {
    const queue = queues[NOTIFICATION_FORM];
    notificationStore.raise(entry);
    const older = notificationStore.repeatOf(entry);
    // The user is about to use a card that they hold.
    if (older && (older.state !== SHOWN || !isHeld(older.element))) {
        older.dismiss();
    }

    const inQueue = queue.shown.length + queue.waiting.length + queue.hiding;
    if (!notificationStore.allowsBanner(entry) || (!entry.critical && inQueue >= MAX_BANNERS_IN_QUEUE)) {
        moveToList(entry);
        return;
    }
    placeBanner(entry.element);
    if (!isOccupied(queue) && queue.waiting.length === 0) {
        activate(queue, entry);
        return;
    }
    entry.state = WAITING;
    insertWaiting(queue, entry);
}

function wrapNotifier(toastr, type) {
    if (typeof toastr[type] !== 'function') {
        return;
    }
    const original = toastr[type].bind(toastr);
    toastr[type] = function (message, title, optionsOverride) {
        // The two settings own the containers, so a call or a global write of these options is not obeyed.
        const forced = {
            ...optionsOverride,
            containerId: NOTIFICATION_CONTAINER_ID,
            target: 'body',
            positionClass: notificationPosition,
            closeButton: true,
            closeHtml: dismissButtonHtml(),
        };
        if (!queueEnabled) {
            return showUnqueued(original, message, title, forced);
        }

        const effective = { ...toastr.options, ...optionsOverride };
        pruneDetached();
        const high = isHighPriority(message, effective);
        const key = duplicateKey(type, title, message, effective, high);
        const repeat = key === null ? null : findDuplicate(key);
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
        if (!created.options) {
            return recoverUncaptured(original, created, message, title, forced);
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

/**
 * Notes the messages that a call of `clear()` hides, as toastr decides it: the toast that is named, or every toast of both
 * containers, except one that has focus inside, which `clear()` leaves on screen unless `force` is set.
 * @param {any} toastElement The jQuery element that was named, if any.
 * @param {{ force?: boolean }|undefined} clearOptions
 */
function markCleared(toastElement, clearOptions) {
    const named = getToastElement(toastElement);
    const containers = [document.getElementById(NOTIFICATION_CONTAINER_ID), getOverlay()];
    const hidden = named ? [named] : containers.flatMap(container => [...(container?.children ?? [])]);
    for (const element of hidden) {
        if (clearOptions?.force === true || !element.matches(':focus-within')) {
            dismissed.add(element);
        }
    }
}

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
        toastr[command] = function (toastElement, ...rest) {
            pointToastrAtBothContainers();
            if (command === 'clear') {
                markCleared(toastElement, rest[0]);
            }
            original(toastElement, ...rest);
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
            capturedOptions = args.options;
        }
        userListener?.(args);
    });
    toastr.subscribe = (listener) => {
        userListener = listener;
    };
}

/** The shown toast and the waiting ones, in the order they show. */
export function getToastQueue() {
    pruneDetached();
    const { shown, waiting } = queues[TOAST_FORM];
    return { current: shown[0]?.element ?? null, waiting: waiting.map(entry => entry.element) };
}

/** The in-app notifications on screen, in the order they were shown, and the ones that wait. */
export function getNotificationQueue() {
    pruneDetached();
    const { shown, waiting } = queues[NOTIFICATION_FORM];
    return { shown: shown.map(entry => entry.element), waiting: waiting.map(entry => entry.element) };
}

export function resetToastQueue() {
    notificationStore.reset();
    for (const queue of allQueues) {
        for (const entry of [...queue.shown, ...queue.waiting]) {
            entry.timer?.stop();
            disconnectToastObservers(entry.element);
        }
        queue.shown = [];
        queue.waiting = [];
        queue.hiding = 0;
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
    moveContainersInto(dialog ?? document.body);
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
