/**
 * @jest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const WIDTH = 400;
const HEIGHT = 100;

const harness = useToastrHarness();
const { advance, finishAnimations, flush, shown } = harness;

let createSwipe;
let swipes;
let toastr;
let store;
let hasCapture = true;

beforeAll(async () => {
    swipes = await import('../../../public/scripts/sillybunny-notification-swipe.js');
    ({ createSwipe } = swipes);
    // jsdom has no layout and no capture of a pointer. A card that is not drawn has no size, as in a browser.
    const sizeOf = size => ({ get() { return this.getClientRects().length > 0 ? size : 0; } });
    Object.defineProperties(HTMLElement.prototype, { offsetWidth: sizeOf(WIDTH), offsetHeight: sizeOf(HEIGHT), setPointerCapture: { value() {} }, hasPointerCapture: { value: () => hasCapture } });
});

beforeEach(() => {
    toastr = harness.toastr;
    store = harness.toastQueue.notificationStore;
});

describe('what a finger decides', () => {
    const card = { width: WIDTH, height: HEIGHT, hasDismiss: true, edge: 'top' };

    /** A finger that goes through these places, [x, y, time], and leaves at the last one. */
    function follow(places, allowed = card) {
        const [start, ...points] = places.map(([x, y, time]) => ({ x, y, time }));
        const gesture = createSwipe(start, () => allowed);
        const moves = points.map(point => gesture.move(point));
        return { moves, last: moves.at(-1), goes: moves.at(-1) ? gesture.release(points.at(-1)).goes : null };
    }

    /** A straight way of `distance` px at `speed` px/ms, with a point in each frame. */
    function straight(axis, distance, speed) {
        const time = Math.abs(distance / speed);
        const count = Math.max(2, Math.ceil(time / 16));
        return Array.from({ length: count + 1 }, (_, index) => {
            const way = distance * index / count;
            return [...(axis === 'x' ? [way, 0] : [0, way]), time * index / count];
        });
    }

    test('the direction is decided once, after a small distance', () => {
        const { moves } = follow([[0, 0, 0], [4, 4, 16], [9, 2, 32], [30, 90, 48], [60, 200, 64]]);
        // It can still be a tap.
        expect(moves[0]).toBeUndefined();
        expect(moves.slice(1).map(({ axis, offset }) => [axis, offset])).toEqual([['x', 0], ['x', 21], ['x', 51]]);
    });

    test.each([
        ['up in the list is a scroll', [[0, 0, 0], [6, -9, 16], [200, -9, 32]], { edge: undefined }],
        ['as much up as aside in the list is a scroll', [[0, 0, 0], [9, 9, 16], [200, 9, 32]], { edge: undefined }],
        ['aside on a card without Dismiss', [[0, 0, 0], [20, 0, 16], [200, 0, 32]], { hasDismiss: false }],
    ])('%s, for as long as the finger is there', (_name, places, change) => {
        expect(follow(places, { ...card, ...change }).moves).toEqual([null, null]);
    });

    test('a card that went meanwhile is not swiped', () => {
        expect(follow([[0, 0, 0], [20, 0, 16]], null).last).toBeNull();
    });

    test('a tap asks nothing of the card', () => {
        const readCard = jest.fn(() => card);
        const gesture = createSwipe({ x: 0, y: 0, time: 0 }, readCard);
        gesture.move({ x: 5, y: 5, time: 16 });
        expect(readCard).not.toHaveBeenCalled();
        [20, 40, 60].forEach(x => gesture.move({ x, y: 0, time: 16 + x }));
        expect(readCard).toHaveBeenCalledTimes(1);
    });

    // GNOME's mobile Shell: 0.9 px/ms, or 0.5 past half of the width, or out of sight at 70% of it.
    test.each([
        ['faster than 0.9 px/ms', 100, 0.95, true],
        ['slower than that', 100, 0.85, false],
        ['past half of the width at more than 0.5 px/ms', 220, 0.55, true],
        ['past half of the width, and slower', 220, 0.45, false],
        ['short of half of the width at that speed', 190, 0.55, false],
        ['out of sight, however slowly', 300, 0.1, true],
        ['a fast slip of a tap', 20, 2, false],
    ])('aside, %s', (_name, distance, speed, goes) => {
        for (const direction of [1, -1]) {
            const { last, goes: went } = follow(straight('x', distance * direction, speed));
            expect(went).toBe(goes);
            expect(last.direction).toBe(direction);
        }
    });

    // 0.55 px/ms, or 0.3 past 75% of the height, or out of the window.
    test.each([
        ['faster than 0.55 px/ms', 40, 0.6, true],
        ['slower than that', 40, 0.5, false],
        ['past 75% of the height at more than 0.3 px/ms', 92, 0.35, true],
        ['past 75% of the height, and slower', 92, 0.25, false],
        ['out of the window, however slowly', 112, 0.05, true],
    ])('to the edge, %s', (_name, distance, speed, goes) => {
        for (const [edge, direction] of [['top', -1], ['bottom', 1]]) {
            const { last, goes: went } = follow(straight('y', distance * direction, speed), { ...card, edge });
            expect(went).toBe(goes);
            expect(last).toMatchObject({ axis: 'y', direction, size: HEIGHT });
        }
    });

    test('a banner never moves away from its edge, and a flick in that direction does not hide it', () => {
        for (const [edge, away] of [['top', 1], ['bottom', -1]]) {
            const { last, goes } = follow(straight('y', 90 * away, 2), { ...card, edge });
            expect(Math.abs(last.offset)).toBe(0);
            expect(goes).toBe(false);
        }
    });

    test('the speed is that of the release: a finger that comes to rest, or that flicks the card back, keeps it', () => {
        const fast = straight('x', 150, 1.5);
        const [, , end] = fast.at(-1);
        expect(follow(fast).goes).toBe(true);
        expect(follow([...fast, [150, 0, end + 200]]).goes).toBe(false);
        expect(follow([...fast, [100, 0, end + 20], [40, 0, end + 40]]).goes).toBe(false);
    });
});

/** A finger or a pen on a card, by its own clock. */
function hand(target, { pointerType = 'touch', id = 1 } = {}) {
    let time = 0;
    const send = (type, x, y, node = target, more = {}) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: type === 'click' ? 1 : 0 });
        for (const [name, value] of Object.entries({ pointerType, pointerId: id, isPrimary: id === 1, timeStamp: time, ...more })) Object.defineProperty(event, name, { value });
        node.dispatchEvent(event);
        return event;
    };
    return {
        send,
        /** `pace` is the time between two of the four moves. */
        move(dx, dy, { pace = 16 } = {}) {
            send('pointerdown', 200, 200);
            for (let step = 1; step <= 4; step += 1) {
                time += pace;
                send('pointermove', 200 + dx * step / 4, 200 + dy * step / 4);
            }
            return this;
        },
        up(dx, dy) {
            send('pointerup', 200 + dx, 200 + dy);
            return send('click', 200 + dx, 200 + dy);
        },
        swipe(dx, dy, options) {
            return this.move(dx, dy, options).up(dx, dy);
        },
    };
}

const stays = { timeOut: 0, extendedTimeOut: 0 };
const styleOf = card => ['transform', 'opacity', 'will-change'].map(name => card.style.getPropertyValue(name)).join('');
const isListed = $toast => store.isListed($toast[0]);
const isGone = $toast => !$toast[0].isConnected;
const AWAY = [200, 0];
const UP = [0, -80];

describe('what a swipe does to a message', () => {
    const KINDS = {
        'an ordinary one': { make: options => toastr.error('It failed.', 'Failed', options), aside: isGone, up: isListed },
        'a critical one': { make: options => toastr.error('It failed.', 'Failed', { ...stays, ...options }), aside: isGone, up: isListed },
        'running work': { make: options => toastr.info('Step one', 'Working', { ...stays, ...options }), aside: $toast => store.isRunning($toast[0]), up: $toast => store.isRunning($toast[0]) },
        'one that waits for an answer': { make: options => toastr.info('Restore it?', 'Draft', { ...stays, stays: true, ...options }), aside: isGone, up: shown },
        // A click action would make it news.
        'a routine one': { make: () => toastr.success('<div>One</div><div>Two</div>', 'Imported', { escapeHtml: false }), aside: isGone, up: isGone },
    };

    test.each(Object.entries(KINDS))('%s: aside, and to its edge', async (_name, { make, aside, up }) => {
        for (const [way, holds] of [[AWAY, aside], [AWAY.map(value => -value), aside], [UP, up]]) {
            const onclick = jest.fn();
            const $toast = make({ onclick });
            await finishAnimations();
            expect(shown($toast)).toBe(true);
            hand($toast[0]).swipe(...way);
            await finishAnimations();
            await advance(300);
            expect({ way, holds: holds($toast), style: styleOf($toast[0]) }).toEqual({ way, holds: true, style: '' });
            expect(onclick).not.toHaveBeenCalled();
            toastr.clear($toast, { force: true });
            store.clear();
            await finishAnimations();
            await advance(600);
        }
    });

    test('aside is Dismiss, so its caller hears the same, and to its edge the message is unseen in the list', async () => {
        const heard = [];
        const options = name => ({ onCloseClick: () => heard.push(`${name} dismissed`), onHidden: () => heard.push(`${name} hidden`) });
        const first = toastr.error('It failed.', 'First', options('first'));
        await finishAnimations();
        hand(first[0]).swipe(...AWAY);
        await finishAnimations();
        expect(heard).toEqual(['first dismissed', 'first hidden']);
        expect(store.entries).toHaveLength(0);

        const second = toastr.error('It failed.', 'Second', options('second'));
        await finishAnimations();
        hand(second[0]).swipe(...UP);
        await finishAnimations();
        expect(heard.slice(2)).toEqual(['second hidden']);
        expect(store.entries.map(({ seen }) => Boolean(seen))).toEqual([false]);
        expect(store.indicator).toBe('unseen');
    });

    test('a banner at the bottom hides downwards', async () => {
        harness.toastQueue.setNotificationPosition('toast-bottom-center');
        try {
            const $toast = toastr.error('It failed.', 'Failed');
            await finishAnimations();
            hand($toast[0]).swipe(0, -80);
            await finishAnimations();
            await advance(600);
            expect(shown($toast)).toBe(true);
            hand($toast[0]).swipe(0, 80);
            await finishAnimations();
            expect(isListed($toast)).toBe(true);
        } finally {
            harness.toastQueue.setNotificationPosition('toast-top-center');
        }
    });

    test('a toast and a mouse swipe nothing, and a pen does', async () => {
        harness.measured = { width: 100, em: 16 };
        const toast = toastr.success('Saved');
        await finishAnimations();
        hand(toast[0]).swipe(...AWAY);
        expect(shown(toast)).toBe(true);

        const $toast = toastr.error('It failed.', 'Failed');
        await finishAnimations();
        hand($toast[0], { pointerType: 'mouse' }).move(...AWAY);
        expect(styleOf($toast[0])).toBe('');
        hand($toast[0], { pointerType: 'pen' }).swipe(...AWAY);
        await finishAnimations();
        expect(isGone($toast)).toBe(true);
    });

    test('the first press of a pen that is a kind of mouse selects no text, and the second one does', async () => {
        const $toast = toastr.error('It failed.', 'Failed');
        await finishAnimations();
        const isHeldBack = (pointerType, detail) => {
            const device = hand($toast[0], { pointerType });
            device.send('pointerdown', 200, 200);
            const { defaultPrevented } = device.send('mousedown', 200, 200, $toast[0], { detail });
            device.send('pointerup', 200, 200);
            return defaultPrevented;
        };
        expect(isHeldBack('pen', 1)).toBe(true);
        expect(isHeldBack('pen', 2)).toBe(false);
        expect(isHeldBack('mouse', 1)).toBe(false);
        // A press that lets go of a selection has to reach the browser.
        window.getSelection().selectAllChildren($toast.find('.toast-title')[0]);
        expect(isHeldBack('pen', 1)).toBe(false);
        window.getSelection().removeAllRanges();
    });

    test('a finger that selects text or moves the caret of a field takes no card with it', async () => {
        const $toast = toastr.info('<div>Restore it?</div><input type="text"><button type="button">Yes</button>', 'Draft', { ...stays, stays: true, escapeHtml: false });
        await finishAnimations();
        hand($toast.find('input')[0]).move(...AWAY);
        expect(styleOf($toast[0])).toBe('');
        window.getSelection().selectAllChildren($toast.find('.toast-title')[0]);
        hand($toast[0]).move(...AWAY);
        expect(styleOf($toast[0])).toBe('');
        window.getSelection().removeAllRanges();
        hand($toast.find('button')[0]).move(...AWAY);
        expect(styleOf($toast[0])).not.toBe('');
    });
});

describe('a card in the hand of a finger', () => {
    let $toast;

    beforeEach(async () => {
        $toast = toastr.error('It failed.', 'Failed');
        await finishAnimations();
    });

    afterEach(() => {
        hasCapture = true;
    });

    test('follows it, and fades aside until it is out of sight at 70% of its width', () => {
        const finger = hand($toast[0]);
        finger.send('pointerdown', 200, 200);
        const places = [10, 80, 150, 290].map((far) => {
            finger.send('pointermove', 200 + far, 200);
            return [$toast[0].style.getPropertyValue('transform'), Number(Number($toast[0].style.getPropertyValue('opacity')).toFixed(2))];
        });
        expect(places).toEqual([['translateX(0px)', 1], ['translateX(70px)', 0.75], ['translateX(140px)', 0.5], ['translateX(280px)', 0]]);
    });

    test('does not time out, and a second finger, a lost pointer and the system put it back', async () => {
        for (const end of ['pointerdown', 'pointercancel', 'lostpointercapture']) {
            const finger = hand($toast[0]).move(...AWAY);
            await advance(20_000);
            expect(styleOf($toast[0])).not.toBe('');
            hasCapture = false;
            if (end === 'pointerdown') hand($toast[0], { id: 2 }).send(end, 100, 100);
            else finger.send(end, 0, 0);
            expect(styleOf($toast[0])).toBe('');
            const back = harness.animations.at(-1);
            expect([back.keyframes[0].transform, back.keyframes[1].transform, back.duration]).toEqual(['translateX(150px)', 'none', 250]);
            finger.send('pointermove', 500, 200);
            finger.send('pointerup', 500, 200);
            // The finger does not get it again.
            expect(styleOf($toast[0])).toBe('');
            hasCapture = true;
            await finishAnimations();
            expect(shown($toast)).toBe(true);
            await advance(600);
        }
    });

    test('goes on from where it is when its caller withdraws it, and is gone', async () => {
        const finger = hand($toast[0]).move(...AWAY);
        toastr.clear($toast);
        const { keyframes, duration } = harness.animations.at(-1);
        expect([keyframes.map(({ transform }) => transform), keyframes.at(-1).opacity, duration]).toEqual([['translateX(150px)', `translateX(${WIDTH}px)`], 0, 200]);
        finger.send('pointermove', 420, 200);
        expect(styleOf($toast[0])).toBe('');
        await finishAnimations();
        finger.up(220, 0);
        expect(isGone($toast)).toBe(true);
    });

    test('is in its place when the list takes it', async () => {
        const finger = hand($toast[0]).move(...AWAY);
        store.open({ arrive: record => store.placeInOrder(record), leave: (_element, remove) => remove(), close() {} });
        finger.send('pointermove', 420, 200);
        finger.up(220, 0);
        await finishAnimations();
        expect(isListed($toast)).toBe(true);
        expect(styleOf($toast[0])).toBe('');
        store.close();
    });

    test('stays with the finger while its caller changes its text', async () => {
        const text = $toast.find('.toast-message')[0];
        const finger = hand(text);
        finger.send('pointerdown', 200, 200);
        finger.send('pointermove', 230, 200);
        $toast.find('.toast-message').text('It failed again.');
        finger.send('pointermove', 260, 200, $toast[0]);
        expect($toast[0].style.getPropertyValue('transform')).toBe('translateX(30px)');
        finger.send('pointercancel', 260, 200, $toast[0]);
    });

    test('follows it under reduced motion too, and then fades where it is', async () => {
        harness.reducedMotion = true;
        hand($toast[0]).swipe(...AWAY);
        const { keyframes } = harness.animations.at(-1);
        expect(keyframes.map(({ transform }) => transform)).toEqual(['translateX(150px)', 'translateX(150px)']);
        expect(keyframes.at(-1).opacity).toBe(0);
        await finishAnimations();
        expect(isGone($toast)).toBe(true);
    });
});

describe('the press after a swipe', () => {
    /** What the browser finds under the finger as it leaves the card. */
    let under;

    beforeEach(() => {
        document.elementFromPoint = () => under;
    });

    afterEach(() => {
        delete document.elementFromPoint;
    });

    test('its own click, and one that hits what came under the finger, count for nothing for half a second', async () => {
        const next = document.createElement('button');
        const pressed = jest.fn();
        next.addEventListener('click', pressed);
        document.body.append(next);
        const $toast = toastr.error('It failed.', 'Failed');
        await finishAnimations();
        [under] = $toast;
        hand($toast[0]).swipe(...AWAY);
        const press = (x, y, detail = 1) => next.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail }));
        press(410, 205);
        expect(pressed).not.toHaveBeenCalled();
        // Somewhere else, and with a key.
        press(300, 205);
        press(410, 205, 0);
        expect(pressed).toHaveBeenCalledTimes(2);
        await advance(500);
        press(410, 205);
        expect(pressed).toHaveBeenCalledTimes(3);
    });

    test('a finger that hid a banner and ends beyond it presses what is there', async () => {
        const title = document.createElement('button');
        const pressed = jest.fn();
        title.addEventListener('click', pressed);
        document.body.append(title);
        const $toast = toastr.error('It failed.', 'Failed');
        await finishAnimations();
        under = title;
        const finger = hand($toast[0]);
        finger.swipe(...UP);
        const press = () => finger.send('click', 200, 120, title);
        press();
        expect(pressed).not.toHaveBeenCalled();
        finger.send('pointerdown', 200, 120, title);
        press();
        expect(pressed).toHaveBeenCalledTimes(1);
    });

    test('a card that went back takes the next press', async () => {
        const onclick = jest.fn();
        const $toast = toastr.error('It failed.', 'Failed', { onclick });
        await finishAnimations();
        const finger = hand($toast[0]);
        finger.swipe(40, 0, { pace: 100 });
        await advance(260);
        expect(onclick).not.toHaveBeenCalled();
        finger.send('pointerdown', 240, 200);
        finger.send('pointerup', 240, 200);
        finger.send('click', 240, 200);
        await advance(260);
        await flush();
        expect(onclick).toHaveBeenCalledTimes(1);
    });
});
