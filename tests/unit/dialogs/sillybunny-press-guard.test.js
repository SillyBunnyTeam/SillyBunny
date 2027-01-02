/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, test } from '@jest/globals';
import { createPressGuard } from '../../../public/scripts/sillybunny-press-guard.js';

// The row of a stopped task goes, and something else comes under the finger. A second press there was not meant for it.
describe('a second press after Stop', () => {
    let time;
    let guard;
    let stop;
    let other;
    const press = (target, { type = 'click', x = 100, y = 100, detail = type === 'click' ? 1 : 0 } = {}) => ({ type, target, detail, clientX: x, clientY: y });
    const at = (ms) => { time = ms; };

    beforeEach(() => {
        time = 1000;
        document.body.innerHTML = '<div class="sb-running-task"><div class="sb-running-task__controls"><button id="stop"><b>Stop</b></button></div></div><button id="other">Discard</button>';
        [stop, other] = ['stop', 'other'].map(id => document.getElementById(id));
        guard = createPressGuard({ now: () => time });
        guard.press(press(stop.firstElementChild));
    });

    test('is not forgotten because the row presses the control of its card', () => {
        guard.press(press(other, { detail: 0 }));
        goes();
        expect(guard.isStray(press(other))).toBe(true);
    });

    const goes = () => { stop.closest('.sb-running-task').style.pointerEvents = 'none'; };

    test('does not count on what has come there, as a click, a press outside and the start of a swipe', () => {
        at(1200);
        goes();
        expect(['click', 'pointerdown'].map(type => guard.isStray(press(other, { type })))).toEqual([true, true]);
        expect(guard.isBusy()).toBe(true);
        stop.closest('.sb-running-task').remove();
        guard.moved();
        at(1690);
        expect(guard.isStray(press(other))).toBe(true);
        at(1700);
        expect(guard.isStray(press(other))).toBe(false);
    });

    test.each([
        ['somewhere else', () => press(other, { x: 100, y: 125 })],
        ['on the same Stop', () => press(stop)],
        ['of a key, which has no place', () => press(other, { detail: 0 })],
    ])('counts %s', (_name, second) => {
        at(1200);
        goes();
        expect(guard.isStray(second())).toBe(false);
    });

    test('counts while the task still runs, and after another press', () => {
        at(1100);
        expect(guard.isStray(press(other))).toBe(false);
        guard.press(press(other));
        goes();
        expect(guard.isStray(press(other))).toBe(false);
    });

    test('is not needed for Clear to rest: any task that ends moves it', () => {
        expect(guard.isResting()).toBe(false);
        guard.moved();
        expect(guard.isResting()).toBe(true);
        at(1500);
        expect(guard.isResting()).toBe(false);
    });
});
