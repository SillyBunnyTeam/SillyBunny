/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const utilsPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'scripts', 'utils.js');

/** `utils.js` pulls in browser-only dependencies, so the two functions under test are cut out of its source. */
function loadRunAfterAnimation() {
    const source = readFileSync(utilsPath, 'utf8');
    const start = source.indexOf('export function hasAnimation(');
    const end = source.indexOf('\n}\n', source.indexOf('export function runAfterAnimation(')) + 3;
    const snippet = source.slice(start, end).replaceAll('export function', 'function');
    return new Function(`${snippet}\nreturn runAfterAnimation;`)();
}

const runAfterAnimation = loadRunAfterAnimation();

/** jsdom does not compute `animation-name`, so the control reports whatever the test sets. */
function stubAnimationName(name) {
    return jest.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ 'animation-name': name }));
}

/** @returns {{ control: HTMLElement, child: HTMLElement }} */
function buildControl() {
    document.body.innerHTML = '<dialog id="control"><div id="child"></div></dialog>';
    return { control: document.getElementById('control'), child: document.getElementById('child') };
}

const animationEnd = () => new Event('animationend', { bubbles: true });

describe('runAfterAnimation', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        document.body.innerHTML = '';
    });

    test('runs the callback at once when the control has no animation', () => {
        stubAnimationName('none');
        const { control } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(control);
    });

    test('runs the callback when the control\'s own animation ends', async () => {
        stubAnimationName('pop-in');
        const { control } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);
        control.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(0);

        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('ignores an animationend that bubbles up from a descendant', async () => {
        stubAnimationName('pop-in');
        const { control, child } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);
        child.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(100);

        expect(callback).not.toHaveBeenCalled();
    });

    test('still runs on the control\'s own animationend after a descendant\'s ended first', async () => {
        stubAnimationName('pop-in');
        const { control, child } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);
        child.dispatchEvent(animationEnd());
        control.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(0);

        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('runs once at the timeout when only a descendant\'s animation ended', async () => {
        stubAnimationName('pop-in');
        const { control, child } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback, 300);
        child.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(299);
        expect(callback).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(1);
        expect(callback).toHaveBeenCalledTimes(1);

        control.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(0);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('stops listening once the callback ran at the timeout', async () => {
        stubAnimationName('pop-in');
        const { control } = buildControl();
        const addSpy = jest.spyOn(control, 'addEventListener');
        const removeSpy = jest.spyOn(control, 'removeEventListener');

        runAfterAnimation(control, jest.fn(), 100);
        await jest.advanceTimersByTimeAsync(100);

        const [, handler] = addSpy.mock.calls.find(([type]) => type === 'animationend');
        expect(removeSpy).toHaveBeenCalledWith('animationend', handler);
    });
});
