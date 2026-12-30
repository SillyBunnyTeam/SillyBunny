/** The finger travel that decides the direction, as libadwaita's swipe tracker. The page starts to move from there. */
const LOCK_PX = 16;
/** The share of the page's width past which a release goes back. */
const DISTANCE_RATIO = 0.3;
/** A quicker release goes back after a short way. */
const FLICK_PX_PER_MS = 0.5;
const FLICK_MIN_PX = 24;
/** The time over which the speed at the release is measured. */
const SPEED_WINDOW_MS = 100;
/** A finger that rests this long before it moves belongs to a long press or to the start of a row drag. */
const MAX_REST_MS = 350;

/**
 * The swipe back as points and times, with no DOM. A touch that is not a swipe to the right ends here and stays ended.
 * @param {object} options
 * @param {() => number} options.getWidth The width of the page.
 * @param {() => boolean} options.onLock The finger went to the right. False when the touch belongs to something else.
 * @param {(dx: number) => void} options.onMove
 * @param {(goesBack: boolean) => void} options.onRelease Also runs when a locked swipe is cancelled, which never goes back.
 */
export function createBackSwipe({ getWidth, onLock, onMove, onRelease }) {
    /** @type {{ x: number, y: number, time: number, locked: boolean, dx: number, samples: { x: number, time: number }[] } | null} */
    let touch = null;

    function isFarOrQuick({ dx, samples: [first] }, x, time) {
        const speed = (x - first.x) / Math.max(1, time - first.time);
        // A finger that is thrown back to the left has changed its mind.
        if (dx > getWidth() * DISTANCE_RATIO) return speed > -FLICK_PX_PER_MS;
        return dx > FLICK_MIN_PX && speed > FLICK_PX_PER_MS;
    }

    return {
        start(x, y, time) {
            // A busy page gets a whole flick as one move, so the speed counts from where the finger landed.
            touch = { x, y, time, locked: false, dx: 0, samples: [{ x, time }] };
        },
        move(x, y, time) {
            if (!touch) return;
            const right = x - touch.x;
            const down = y - touch.y;
            if (!touch.locked) {
                if (Math.hypot(right, down) < LOCK_PX) return;
                if (time - touch.time > MAX_REST_MS || right <= Math.abs(down) || !onLock()) {
                    touch = null;
                    return;
                }
                touch.locked = true;
            }
            touch.samples.push({ x, time });
            while (touch.samples.length > 2 && time - touch.samples[0].time > SPEED_WINDOW_MS) touch.samples.shift();
            touch.dx = Math.max(0, right - LOCK_PX);
            onMove(touch.dx);
        },
        end(x, time) {
            const ended = touch;
            touch = null;
            if (ended?.locked) onRelease(isFarOrQuick(ended, x, time));
        },
        cancel() {
            const ended = touch;
            touch = null;
            if (ended?.locked) onRelease(false);
        },
    };
}
