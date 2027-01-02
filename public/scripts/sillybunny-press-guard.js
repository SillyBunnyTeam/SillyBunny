/*
 * SillyBunny: a second press that was not meant for what it hits. The row of a stopped task goes, and the next Stop, a button of a
 * notification, the handle or the page below the panel comes under the pointer or the finger. A key does not aim, so it is not held back.
 */

/** How long a press at the same place is not one for what has come there, and how long Clear rests after something has moved it, in ms. */
export const REST = 500;
/** As far as a finger strays between the two presses of a double tap, in px. */
export const SAME_SPOT = 24;

/** @param {{ now?: () => number }} [options] */
export function createPressGuard({ now = () => performance.now() } = {}) {
    /** @type {{ control: Element, x: number, y: number, at: number }|null} */
    let pressed = null;
    let movedAt = -Infinity;

    const isGone = ({ control }) => !control.isConnected || /** @type {HTMLElement|null} */ (control.closest('.sb-running-task'))?.style.pointerEvents === 'none';
    /** The task that was stopped has gone, or goes, and that was a moment ago. */
    const isBusy = () => pressed !== null && isGone(pressed) && now() - Math.max(pressed.at, movedAt) < REST;

    return {
        isBusy,
        /** Something that a pointer can be over has come to another place. */
        moved() {
            movedAt = now();
        },
        isResting: () => now() - movedAt < REST,
        /** Remembers a press on a control of a task. The row presses the control of its card, without a pointer. @param {MouseEvent} event */
        press({ target, detail, clientX, clientY }) {
            if (detail === 0) return;
            const control = target instanceof Element ? target.closest('.sb-running-task__controls > button') : null;
            pressed = control && { control, x: clientX, y: clientY, at: now() };
        },
        /** @param {MouseEvent} event A click of a key has no place, and `detail` is 0. */
        isStray(event) {
            return isBusy() && (event.type !== 'click' || event.detail > 0)
                && !(event.target instanceof Node && pressed.control.contains(event.target))
                && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < SAME_SPOT;
        },
    };
}
