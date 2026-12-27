/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    MOBILE_VIEWPORT_KEYBOARD_SETTLE_MS,
    createMobileShellLifecycle,
    isKeyboardOnlyViewportChange,
    resolveMobileViewportKeyboardSyncPlan,
    resolveMobileViewportSyncPlan,
    subscribeMobileViewportSyncWithKeyboardPath,
} from '../../../public/scripts/mobile-shell-lifecycle/index.js';
import { createViewportCoordinator } from '../../../public/scripts/viewport-coordinator.js';
import { importTabsModule } from '../../support/util/tabs-harness.js';

const SETTLE = MOBILE_VIEWPORT_KEYBOARD_SETTLE_MS;

describe('isKeyboardOnlyViewportChange', () => {
    const still = { layoutWidthChanged: false, layoutHeightChanged: false };

    test.each([
        ['host IME frames', new Set(['visualViewport']), still, true],
        ['a visual viewport resize or pan', new Set(['visualViewport']), still, true],
        ['a focus transition that flips browser keyboard state', new Set(['focus']), still, true],
        ['a focus transition paired with a visual viewport event', new Set(['visualViewport', 'focus']), still, true],
        ['a focus transition paired with a window resize', new Set(['focus', 'window']), still, false],
        ['a window resize', new Set(['window']), still, false],
        ['a window resize that came with a visual viewport one', new Set(['visualViewport', 'window']), still, false],
        ['a forced sync', new Set(['sync']), still, false],
        ['the first read', new Set(['immediate']), still, false],
        ['a width change (rotation)', new Set(['visualViewport']), { ...still, layoutWidthChanged: true }, false],
        ['a layout height change', new Set(['visualViewport']), { ...still, layoutHeightChanged: true }, false],
        ['no sources', new Set(), still, false],
    ])('%s', (_label, sources, deltas, expected) => {
        expect(isKeyboardOnlyViewportChange({ sources, deltas })).toBe(expected);
    });

    test('missing metadata takes the full plan', () => {
        expect(isKeyboardOnlyViewportChange(undefined)).toBe(false);
        expect(isKeyboardOnlyViewportChange({ sources: new Set(['visualViewport']) })).toBe(false);
    });
});

describe('the sync plans', () => {
    test('the keyboard plan is the shell bounds alone, and the full plan still contains every step', () => {
        const lifecycle = createMobileShellLifecycle();
        const step = lifecycle.viewportSync.step;
        expect(resolveMobileViewportKeyboardSyncPlan().steps).toEqual([step.SYNC_SHELL_VIEWPORT_BOUNDS]);
        expect(lifecycle.viewportSync.resolveKeyboardSyncPlan).toBe(resolveMobileViewportKeyboardSyncPlan);
        expect(resolveMobileViewportSyncPlan().steps).toEqual(Object.values(step));
    });
});

describe('a burst of keyboard frames through the coordinator', () => {
    let frames;
    let visualViewport;
    let win;
    let coordinator;

    const runFrame = () => {
        const due = frames.splice(0);
        for (const callback of due) callback(0);
    };

    function createTarget(properties) {
        return Object.assign(new EventTarget(), properties);
    }

    beforeEach(() => {
        jest.useFakeTimers();
        frames = [];
        visualViewport = createTarget({ width: 390, height: 844, offsetTop: 0, offsetLeft: 0, scale: 1 });
        win = createTarget({ innerWidth: 390, innerHeight: 844, visualViewport });
        coordinator = createViewportCoordinator({
            win,
            doc: null,
            visualViewport,
            requestAnimationFrameRef: callback => frames.push(callback),
            cancelAnimationFrameRef: () => {},
        });
    });

    afterEach(() => {
        coordinator.dispose();
        jest.useRealTimers();
    });

    function subscribe() {
        const syncFull = jest.fn();
        const syncKeyboard = jest.fn();
        const onFrame = jest.fn();
        const teardown = subscribeMobileViewportSyncWithKeyboardPath({ syncFull, syncKeyboard, onFrame }, { coordinator });
        // The first frame has nothing to compare with, so it takes the full plan.
        coordinator.notifyHostKeyboardInset(0);
        runFrame();
        jest.advanceTimersByTime(SETTLE);
        syncFull.mockClear();
        syncKeyboard.mockClear();
        onFrame.mockClear();
        return { syncFull, syncKeyboard, onFrame, teardown };
    }

    test('the first frame runs the full plan', () => {
        const syncFull = jest.fn();
        const syncKeyboard = jest.fn();
        const teardown = subscribeMobileViewportSyncWithKeyboardPath({ syncFull, syncKeyboard }, { coordinator });
        coordinator.notifyHostKeyboardInset(0);
        runFrame();
        expect(syncFull).toHaveBeenCalledTimes(1);
        expect(syncKeyboard).not.toHaveBeenCalled();
        teardown();
    });

    test('20 host IME frames run the keyboard plan 20 times and the full plan once, after the last one', () => {
        const { syncFull, syncKeyboard, onFrame, teardown } = subscribe();

        for (let index = 1; index <= 20; index++) {
            coordinator.notifyHostKeyboardInset(index * 15);
            runFrame();
            jest.advanceTimersByTime(16);
        }

        expect(syncKeyboard).toHaveBeenCalledTimes(20);
        expect(onFrame).toHaveBeenCalledTimes(20);
        expect(syncFull).not.toHaveBeenCalled();

        jest.advanceTimersByTime(SETTLE - 17);
        expect(syncFull).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(syncFull).toHaveBeenCalledTimes(1);
        expect(syncFull).toHaveBeenCalledWith(syncKeyboard.mock.calls.at(-1)[0]);

        jest.advanceTimersByTime(SETTLE * 4);
        expect(syncFull).toHaveBeenCalledTimes(1);
        teardown();
    });

    test('keyboard frames of the visual viewport in a browser take the same path', () => {
        const { syncFull, syncKeyboard, teardown } = subscribe();
        for (const height of [800, 700, 600, 544]) {
            visualViewport.height = height;
            visualViewport.dispatchEvent(new Event('resize'));
            runFrame();
        }
        expect(syncKeyboard).toHaveBeenCalledTimes(4);
        expect(syncFull).not.toHaveBeenCalled();
        jest.advanceTimersByTime(SETTLE);
        expect(syncFull).toHaveBeenCalledTimes(1);
        teardown();
    });

    test('a window resize in the middle of the burst runs the full plan at once and drops the pending settle', () => {
        const { syncFull, syncKeyboard, teardown } = subscribe();
        coordinator.notifyHostKeyboardInset(100);
        runFrame();
        expect(syncKeyboard).toHaveBeenCalledTimes(1);

        win.dispatchEvent(new Event('resize'));
        runFrame();
        expect(syncFull).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(SETTLE * 2);
        expect(syncFull).toHaveBeenCalledTimes(1);
        teardown();
    });

    test('a rotation that arrives as visual viewport events takes the full plan', () => {
        const { syncFull, syncKeyboard, teardown } = subscribe();
        win.innerWidth = 844;
        win.innerHeight = 390;
        Object.assign(visualViewport, { width: 844, height: 390 });
        visualViewport.dispatchEvent(new Event('resize'));
        runFrame();
        expect(syncFull).toHaveBeenCalledTimes(1);
        expect(syncKeyboard).not.toHaveBeenCalled();
        teardown();
    });

    test('teardown cancels the pending full plan and stops the frames', () => {
        const { syncFull, syncKeyboard, teardown } = subscribe();
        coordinator.notifyHostKeyboardInset(100);
        runFrame();
        expect(syncKeyboard).toHaveBeenCalledTimes(1);

        teardown();
        jest.advanceTimersByTime(SETTLE * 3);
        expect(syncFull).not.toHaveBeenCalled();

        coordinator.notifyHostKeyboardInset(200);
        runFrame();
        expect(syncKeyboard).toHaveBeenCalledTimes(1);
    });
});

describe('a burst of keyboard frames in the real shell', () => {
    let loaded = null;
    let frames = [];
    let originalRaf;
    let originalCancelRaf;

    const root = () => document.documentElement;
    const variables = () => ['--sb-shell-viewport-height', '--sb-shell-measured-top-offset', '--sb-shell-available-height', '--sb-shell-viewport-top']
        .map(name => root().style.getPropertyValue(name));
    const runFrames = () => {
        while (frames.length) frames.shift()(0);
    };

    beforeEach(() => {
        jest.useFakeTimers();
        originalRaf = window.requestAnimationFrame;
        originalCancelRaf = window.cancelAnimationFrame;
        frames = [];
    });

    afterEach(() => {
        window.requestAnimationFrame = originalRaf;
        window.cancelAnimationFrame = originalCancelRaf;
        loaded?.cleanup();
        loaded = null;
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    async function mountShell() {
        loaded = await importTabsModule({ mobile: true, width: 390, height: 844 });
        window.requestAnimationFrame = callback => frames.push(callback);
        window.cancelAnimationFrame = () => {};
        const coordinator = await import('../../../public/scripts/viewport-coordinator.js');
        // The first coordinator frame takes the full plan; move past it.
        loaded.visualViewport.dispatchEvent(new Event('resize'));
        runFrames();
        jest.advanceTimersByTime(SETTLE);
        return coordinator;
    }

    test('20 frames measure the top bar once at most, and the settled state equals a full sync of the same viewport', async () => {
        const { setHostKeyboardInset } = await mountShell();
        root().style.setProperty('--sb-topbar-layout-offset', '52px');
        window.dispatchEvent(new Event('resize'));
        runFrames();
        expect(root().style.getPropertyValue('--sb-shell-measured-top-offset')).toBe('52px');

        const measured = jest.spyOn(window, 'getComputedStyle');
        const rootReads = () => measured.mock.calls.filter(([element]) => element === root()).length;
        measured.mockClear();

        const heights = [];
        for (let index = 1; index <= 20; index++) {
            setHostKeyboardInset(index * 15);
            runFrames();
            heights.push(root().style.getPropertyValue('--sb-shell-viewport-height'));
            jest.advanceTimersByTime(16);
        }

        expect(heights).toEqual(Array.from({ length: 20 }, (_, index) => `${844 - (index + 1) * 15}px`));
        // The measurement of the top bar reads the root's computed style; keyboard frames reuse the cached offset.
        expect(rootReads()).toBe(0);

        jest.advanceTimersByTime(SETTLE);
        expect(rootReads()).toBe(1);

        const settled = variables();
        const settledState = [settled, document.body.className, root().className];
        expect(settled).toEqual(['544px', '52px', '492px', '0px']);

        measured.mockClear();
        window.dispatchEvent(new Event('resize'));
        runFrames();
        expect(rootReads()).toBe(1);
        expect([variables(), document.body.className, root().className]).toEqual(settledState);
    });

    test('a keyboard frame follows a size change of the top bar once the observer has cleared the offset', async () => {
        const { setHostKeyboardInset } = await mountShell();
        root().style.setProperty('--sb-topbar-layout-offset', '52px');
        window.dispatchEvent(new Event('resize'));
        runFrames();

        root().style.setProperty('--sb-topbar-layout-offset', '60px');
        setHostKeyboardInset(100);
        runFrames();
        expect(root().style.getPropertyValue('--sb-shell-measured-top-offset')).toBe('52px');

        loaded.triggerResizeObservers(element => element.id === 'top-bar');
        setHostKeyboardInset(120);
        runFrames();
        expect(root().style.getPropertyValue('--sb-shell-measured-top-offset')).toBe('60px');
        expect(root().style.getPropertyValue('--sb-shell-viewport-height')).toBe('724px');
    });

    test('a sync with no snapshot sees the host keyboard, as a tab switch does', async () => {
        loaded = await importTabsModule({
            mobile: true,
            width: 390,
            height: 844,
            mocks: { 'scripts/mobile-send-button.js': { isIOSWebKitPlatform: () => true, isLegacyIOSWebKitPlatform: () => false } },
        });
        window.requestAnimationFrame = callback => frames.push(callback);
        window.cancelAnimationFrame = () => {};
        const { setHostKeyboardInset } = await import('../../../public/scripts/viewport-coordinator.js');

        setHostKeyboardInset(300);
        // Hold the coordinator's own frame back: only a sync that reads the viewport itself can see the inset now.
        frames.splice(0);
        expect(root().style.getPropertyValue('--sb-shell-viewport-height')).not.toBe('544px');

        const input = document.createElement('input');
        document.body.append(input);
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        runFrames();
        expect(root().style.getPropertyValue('--sb-shell-viewport-height')).toBe('544px');
    });
});
