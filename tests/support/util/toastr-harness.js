import { afterEach, beforeAll, beforeEach, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const libRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public', 'lib');

/**
 * Runs the app's toast queue on the real jQuery and the real toastr in jsdom, so that a test meets toastr's own timers
 * and closures. The file that uses it needs `@jest-environment jsdom`. It registers its own Jest hooks: the clock is a
 * fake one, an animation ends only when a test calls `finishAnimations()`, and every message is gone after each test.
 */
export function useToastrHarness() {
    let hasColumns = false;
    const widthListeners = new Set();
    const harness = {
        /** @type {any} */
        toastr: null,
        /** @type {typeof import('../../../public/scripts/sillybunny-toast-motion.js')} */
        toastQueue: null,
        /** @type {typeof import('../../../public/scripts/sillybunny-toast-form.js')} */
        toastForm: null,
        reducedMotion: false,
        /** @type {{ element: HTMLElement, keyframes: Keyframe[], duration: number, done: boolean, paused?: boolean, finish: () => void }[]} */
        animations: [],
        /** What the width rule reads, because jsdom has no layout. */
        measured: { width: 0, em: 16 },
        /** On screen: a card in the notification centre is in the page too. */
        shown: $toast => $toast[0].isConnected && $toast[0].closest('#sb-toast-overlay, #toast-container') !== null && $toast[0].style.display !== 'none',
        leavingOrGone: $toast => !$toast[0].isConnected || $toast[0].classList.contains('sb-toast-leaving'),
        inOverlay: $toast => $toast.closest('#sb-toast-overlay').length === 1,
        inNotifications: $toast => $toast.closest('#toast-container').length === 1,
        /** The window has room for two columns, or not. */
        setColumns(value) {
            if (value === hasColumns) return;
            hasColumns = value;
            widthListeners.forEach(listener => listener());
        },
        async flush() {
            for (let turn = 0; turn < 4; turn += 1) {
                await Promise.resolve();
            }
        },
        async advance(ms) {
            jest.advanceTimersByTime(ms);
            await harness.flush();
        },
        /**
         * Another load of the page: what the browser's storage has is all that is left of the messages.
         * @param {{ handle: string, created?: number, run: string }} page
         * @param {{ isKilled?: boolean, isSudden?: boolean }} [how] The page got no chance to write as it went, or did not say that it goes, as in
         *     Safari on iOS.
         */
        load(page, { isKilled = false, isSudden = false } = {}) {
            if (!isKilled && !isSudden) window.dispatchEvent(new Event('beforeunload'));
            if (!isKilled) window.dispatchEvent(new Event('pagehide'));
            harness.toastQueue.resetToastQueue();
            document.querySelectorAll('#toast-container, #sb-toast-overlay').forEach(node => node.remove());
            harness.toastQueue.notificationStore.follow(page);
        },
        async finishAnimations() {
            harness.animations.filter(animation => !animation.done).forEach(animation => animation.finish());
            await harness.flush();
        },
    };

    beforeAll(async () => {
        // jsdom has no layout, so jQuery's :visible is always false, and toastr's removeToast() would remove a toast that
        // is on screen. In a browser it skips such a toast. A connected element that is not hidden has a box here.
        HTMLElement.prototype.getClientRects = function getClientRects() {
            const drawn = this.isConnected && this.style.display !== 'none' && this.closest('[hidden]') === null;
            return drawn ? [{ width: 100, height: 20 }] : [];
        };
        window.matchMedia = query => ({
            get matches() {
                return query.includes('min-width') ? hasColumns : harness.reducedMotion;
            },
            addEventListener: (_type, listener) => widthListeners.add(listener),
            removeEventListener: (_type, listener) => widthListeners.delete(listener),
        });
        HTMLElement.prototype.animate = function (keyframes, options) {
            let resolve;
            let reject;
            const finished = new Promise((done, failed) => {
                resolve = done;
                reject = failed;
            });
            finished.catch(() => {});
            const animation = {
                element: this,
                keyframes,
                duration: options.duration,
                easing: options.easing,
                composite: options.composite,
                fill: options.fill,
                startedAt: performance.now(),
                cancelled: false,
                done: false,
                finished,
                finish() {
                    animation.done = true;
                    resolve();
                },
                cancel() {
                    if (!animation.done) {
                        reject(new Error('AbortError'));
                    }
                    animation.done = true;
                    animation.cancelled = true;
                },
                pause() {
                    animation.paused = true;
                },
                play() {
                    animation.paused = false;
                },
            };
            harness.animations.push(animation);
            return animation;
        };
        window.eval(readFileSync(path.join(libRoot, 'jquery-3.5.1.min.js'), 'utf8'));
        window.eval(readFileSync(path.join(libRoot, 'toastr.min.js'), 'utf8'));
        harness.toastr = window.toastr;
        harness.toastQueue = await import('../../../public/scripts/sillybunny-toast-motion.js');
        harness.toastForm = await import('../../../public/scripts/sillybunny-toast-form.js');
        harness.toastQueue.initializeToastMotion({ jQuery: window.jQuery, toastr: harness.toastr, measure: () => harness.measured });
        harness.toastr.options = {
            positionClass: 'toast-top-center',
            showDuration: 300,
            hideDuration: 300,
            timeOut: 5000,
            extendedTimeOut: 5000,
            escapeHtml: true,
        };
    });

    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
        harness.reducedMotion = false;
        harness.animations = [];
        harness.measured = { width: 0, em: 16 };
    });

    afterEach(async () => {
        harness.toastr.clear(undefined, { force: true });
        await harness.flush();
        harness.toastr.remove();
        jest.clearAllTimers();
        jest.useRealTimers();
        localStorage.clear();
        harness.toastQueue.resetToastQueue();
        document.body.innerHTML = '';
    });

    return harness;
}
