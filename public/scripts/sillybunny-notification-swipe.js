/*
 * SillyBunny: a finger or a pen swipes the card of an in-app notification away, as in GNOME's mobile Shell (js/ui/messageList.js of
 * gnome-shell-mobile at 821f91ed). Sideways it is Dismiss, on a banner and in the notification centre. Towards the edge at which it sits
 * a banner hides, and the list keeps its message. It loads with the first card.
 *
 * `touch-action` leaves the browser the moves that are not swipes. One press is followed at a time, by listeners that last as long as it
 * does. What moves the card is in sillybunny-toast-notification.js, because a card can leave for another reason while a finger has it.
 */

import { isTextEntryElement } from './sillybunny-editor/touch-focus.js';
import { MOTION_EASE_OUT_QUAD, MOTION_SLOW, play, stopMotion } from './sillybunny-motion.js';
import { REST, SAME_SPOT } from './sillybunny-press-guard.js';
import { findMessage, getNotificationPosition, notificationStore, timeIsOver } from './sillybunny-toast-motion.js';
import { MESSAGE, SWIPE_FADED_AT, drawSwipe, hasSelectedText, isSwiped, stopNotificationMotion, takeSwipe } from './sillybunny-toast-notification.js';
import { edgeOf } from './sillybunny-toast-placement.js';

/** How far a finger goes, in px, before its direction counts. Browsers take a shorter move for a tap. */
const DECIDED_AT = 8;
/** The time, in ms, over which the speed of the release is measured (Clutter's `EVENT_HISTORY_DURATION_MS`). */
const SPEED_TIME = 150;
/** The shortest way back takes this long, in ms. */
const MIN_BACK_TIME = 100;
/** When a release lets the card go: at `speed` px/ms, or past the `share` of its size at the lower speed, or once it is out of sight. */
const RELEASES = {
    x: { speed: 0.9, share: 0.5, speedPastShare: 0.5, outOfSight: SWIPE_FADED_AT },
    y: { speed: 0.55, share: 0.75, speedPastShare: 0.3, outOfSight: 1 },
};

/** @typedef {{ x: number, y: number, time: number }} Point */

/**
 * What a card allows.
 * @typedef {object} SwipedCard
 * @property {number} width
 * @property {number} height
 * @property {boolean} hasDismiss
 * @property {'top'|'bottom'} [edge] Where a banner sits. Unset for an entry of the list.
 */

/**
 * The decisions of one swipe. It knows points and times only. The direction is decided once: a move that is not a swipe stays none.
 * @param {Point} start
 * @param {(axis: 'x'|'y') => SwipedCard|null} readCard Runs once, when the direction is decided, so that a tap measures nothing. Null for a
 *     press that is not for the card.
 */
export function createSwipe(start, readCard) {
    let points = [start];
    /** @type {Point|null} Where the direction was decided. The card follows from there, so that it does not jump. */
    let origin = null;
    /** @type {import('./sillybunny-toast-notification.js').CardSwipe & { towards?: 1|-1 }|null} */
    let swipe = null;

    /** @param {Point} point */
    function decide(point) {
        const [across, along] = [Math.abs(point.x - start.x), Math.abs(point.y - start.y)];
        if (Math.hypot(across, along) < DECIDED_AT) {
            return;
        }
        origin = point;
        const axis = across > along ? 'x' : 'y';
        const card = readCard(axis);
        if (card && (axis === 'x' ? card.hasDismiss : card.edge)) {
            swipe = {
                axis,
                offset: 0,
                size: axis === 'x' ? card.width : card.height,
                direction: 1,
                ...(axis === 'y' && { towards: card.edge === 'bottom' ? 1 : -1 }),
            };
        }
    }

    /** @param {Point} point */
    function follow(point) {
        points = [...points, point].filter(({ time }) => time >= point.time - SPEED_TIME);
        if (!origin) {
            decide(point);
        }
        if (swipe) {
            const { axis, towards } = swipe;
            const moved = point[axis] - origin[axis];
            const offset = towards ? towards * Math.max(0, moved * towards) : moved;
            swipe = { ...swipe, offset, direction: towards ?? (Math.sign(offset || point.x - start.x) < 0 ? -1 : 1) };
        }
    }

    return {
        /**
         * @param {Point} point
         * @returns {import('./sillybunny-toast-notification.js').CardSwipe|null|undefined} Where the card is. Null when this press is no
         *     swipe, and undefined while that is not known.
         */
        move(point) {
            follow(point);
            return origin ? swipe : undefined;
        },
        /**
         * The finger leaves a card that it moves.
         * @param {Point} point
         * @returns {{ swipe: import('./sillybunny-toast-notification.js').CardSwipe, goes: boolean }}
         */
        release(point) {
            follow(point);
            const { axis, offset, size, direction } = swipe;
            const [first] = points;
            const { speed, share, speedPastShare, outOfSight } = RELEASES[axis];
            // The speed counts in the direction that the card goes, so a flick back to its place does not delete it.
            const released = (point[axis] - first[axis]) * direction / Math.max(1, point.time - first.time);
            const moved = Math.abs(offset) / size;
            // A finger that slips as it taps can be as fast as a flick.
            const isFlick = Math.abs(point[axis] - start[axis]) >= SAME_SPOT;
            return { swipe, goes: moved >= outOfSight || (isFlick && (released > speed || (moved > share && released > speedPastShare))) };
        },
    };
}

// The press

/** `hasStarted` once it is a swipe. @type {{ id: number, card: HTMLElement, gesture: ReturnType<typeof createSwipe>, abort: AbortController, hasStarted: boolean }|null} */
let press = null;
/** Where the last swipe ended, and whether something else can be there now. @type {{ x: number, y: number, at: number, isUncovered: boolean }|null} */
let ended = null;

/** @param {PointerEvent} event @returns {Point} */
const pointOf = ({ clientX, clientY, timeStamp }) => ({ x: clientX, y: clientY, time: timeStamp });
const dismissOf = card => /** @type {HTMLElement|null} */ (card.querySelector(':scope > .toast-close-button:not([hidden])'));

/** A block of code can scroll inside its card. @param {Element} target @param {HTMLElement} card @param {'x'|'y'} axis */
function scrollsInside(target, card, axis) {
    const [whole, shown, overflow] = axis === 'x' ? ['scrollWidth', 'clientWidth', 'overflowX'] : ['scrollHeight', 'clientHeight', 'overflowY'];
    for (let node = target; node && node !== card; node = node.parentElement) {
        if (node[whole] > node[shown] && ['auto', 'scroll'].includes(getComputedStyle(node)[overflow])) {
            return true;
        }
    }
    return false;
}

/** @param {HTMLElement} card @param {Element} target @param {'x'|'y'} axis @returns {SwipedCard|null} */
function readCard(card, target, axis) {
    const state = findMessage(card)?.state;
    // A finger that selects text moves over the card too.
    if ((state !== MESSAGE.SHOWN && state !== MESSAGE.LISTED) || hasSelectedText(card) || scrollsInside(target, card, axis)) {
        return null;
    }
    const edge = state === MESSAGE.SHOWN ? edgeOf(getNotificationPosition()) : undefined;
    return { edge, hasDismiss: dismissOf(card) !== null, width: card.offsetWidth, height: card.offsetHeight };
}

function forgetPress() {
    press?.abort.abort();
    press = null;
}

/** Puts a card back in its place. @param {HTMLElement} card @param {number} [duration] */
function putBack(card, duration = MOTION_SLOW) {
    const [from] = takeSwipe(card);
    play(card, [from, { transform: 'none', opacity: 1 }], {
        duration,
        easing: MOTION_EASE_OUT_QUAD,
        reducedKeyframes: [{ opacity: from.opacity }, { opacity: 1 }],
    });
}

/** A card that a finger has goes back, and the finger does not get it again. */
export function cancelSwipe() {
    if (!press?.hasStarted) {
        forgetPress();
    } else if (isSwiped(press.card)) {
        putBack(press.card);
    }
}

/** A drag in one of these moves its caret or its value. @param {Element} target */
const isField = target => isTextEntryElement(target.closest('input, textarea, [contenteditable]')) || target.matches('input[type="range"]');

/** @param {PointerEvent} event */
function onDown(event) {
    if (ended && !ended.isUncovered) {
        ended = null;
    }
    // With a second finger it is no swipe. The page may also not have heard how the last press ended.
    cancelSwipe();
    const { pointerType, pointerId: id } = event;
    const target = /** @type {Element} */ (event.target);
    const card = /** @type {HTMLElement|null} */ (target.closest?.('.sb-form-notification'));
    if (!card || pointerType === 'mouse' || !event.isPrimary || event.button > 0 || isField(target)) {
        return;
    }
    forgetPress();
    const abort = new AbortController();
    const options = { capture: true, signal: abort.signal };
    press = { id, card, gesture: createSwipe(pointOf(event), axis => readCard(card, target, axis)), abort, hasStarted: false };
    window.addEventListener('pointermove', onMove, options);
    window.addEventListener('pointerup', onUp, options);
    window.addEventListener('pointercancel', onCancel, options);
    window.addEventListener('lostpointercapture', onCancel, options);
    if (pointerType === 'pen') {
        window.addEventListener('mousedown', keepFromSelecting, options);
    }
}

/** Where a pen is a kind of mouse, its drag selects text or lifts a link. The second press of a double one still selects the word. @param {MouseEvent} event */
function keepFromSelecting(event) {
    if (event.detail === 1 && !hasSelectedText(press.card)) {
        event.preventDefault();
    }
}

/** @param {PointerEvent} event */
function onMove(event) {
    if (event.pointerId !== press.id) {
        return;
    }
    const { card, gesture } = press;
    if (press.hasStarted && !isSwiped(card)) {
        return;
    }
    const swipe = gesture.move(pointOf(event));
    if (swipe === null) {
        forgetPress();
    } else if (swipe) {
        if (!press.hasStarted) {
            press.hasStarted = true;
            stopMotion(card);
            stopNotificationMotion(card);
            // The part of the card under the finger can go while the caller writes a new text.
            card.setPointerCapture(event.pointerId);
        }
        drawSwipe(card, swipe);
    }
}

/** @param {PointerEvent} event */
function onUp(event) {
    if (event.pointerId !== press.id) {
        return;
    }
    const { card, gesture, hasStarted } = press;
    forgetPress();
    if (!hasStarted) {
        return;
    }
    const { clientX: x, clientY: y } = event;
    const { swipe, goes } = gesture.release(pointOf(event));
    // A finger that hides a banner can end on the bar beyond it, where nothing changes.
    const isOnCard = card.contains(document.elementFromPoint?.(x, y) ?? null);
    if (isSwiped(card)) {
        drawSwipe(card, swipe);
        if (goes && swipe.axis === 'x') {
            dismissOf(card)?.click();
        } else if (goes && notificationStore.has(card)) {
            // Any other message would be lost with its banner, because no list has it.
            timeIsOver(findMessage(card), { canReturn: false });
        }
    }
    // The motion with which a card leaves has taken it.
    const isGone = !isSwiped(card);
    ended = { x, y, at: performance.now(), isUncovered: isGone && isOnCard };
    if (!isGone) {
        putBack(card, Math.max(MIN_BACK_TIME, MOTION_SLOW * Math.abs(swipe.offset) / swipe.size));
    }
}

/** @param {PointerEvent} event */
function onCancel(event) {
    // The press moves from what is under the finger to the card when the swipe starts.
    const isPassedOn = event.type === 'lostpointercapture' && (!press.hasStarted || press.card.hasPointerCapture(event.pointerId));
    if (event.pointerId === press.id && !isPassedOn) {
        cancelSwipe();
        forgetPress();
    }
}

/**
 * Whether a press was not meant for what it hits: the release of a swipe can count as a click, and when the card under the finger has gone
 * the next one, a button or the page is there. A key does not aim.
 * @param {MouseEvent} event
 */
export function isAfterSwipe({ type, detail, clientX, clientY }) {
    return ended !== null && performance.now() - ended.at < REST && (type !== 'click' || detail > 0)
        && Math.hypot(clientX - ended.x, clientY - ended.y) < SAME_SPOT;
}

document.addEventListener('pointerdown', onDown, { capture: true, passive: true });
window.addEventListener('click', (event) => {
    if (isAfterSwipe(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
    }
}, true);
