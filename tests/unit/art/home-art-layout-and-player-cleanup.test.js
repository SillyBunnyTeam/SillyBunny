/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
const flushMicrotasks = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
    }
};

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const OriginalMatchMedia = window.matchMedia;
const OriginalRAF = window.requestAnimationFrame;
const OriginalCancelRAF = window.cancelAnimationFrame;

function installBasicMatchMedia(matchesFn = () => false) {
    window.matchMedia = jest.fn(query => ({
        media: query,
        matches: matchesFn(query),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    }));
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    document.body.replaceChildren();
    document.head.replaceChildren();
    document.body.className = '';
    globalThis.ResizeObserver = OriginalResizeObserver;
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
    globalThis.MutationObserver = OriginalMutationObserver;
    window.matchMedia = OriginalMatchMedia;
    window.requestAnimationFrame = OriginalRAF;
    window.cancelAnimationFrame = OriginalCancelRAF;
    delete window.toastr;
    delete globalThis.toastr;
});

describe('sillybunny-home: art-layout and art-player cleanup', () => {
    test('disconnecting <sb-art-panel> stops IntersectionObservers, cancels pending frames, clears host dataset, is idempotent, and reconnects cleanly', async () => {
        installBasicMatchMedia();

        const intersectionObservers = [];
        globalThis.IntersectionObserver = class {
            constructor(cb) {
                this.callback = cb;
                this.disconnected = false;
                intersectionObservers.push(this);
            }
            observe() {}
            disconnect() { this.disconnected = true; }
        };
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };

        let nextFrameId = 1;
        const queuedFrames = new Map();
        const cancelledFrameIds = [];
        window.requestAnimationFrame = jest.fn(cb => {
            const id = nextFrameId++;
            queuedFrames.set(id, cb);
            return id;
        });
        window.cancelAnimationFrame = jest.fn(id => {
            cancelledFrameIds.push(id);
            queuedFrames.delete(id);
        });

        const { createArtPanel } = await import('../../../public/scripts/sillybunny-home/art-layout.js');

        window.innerHeight = 2000;
        const host = document.createElement('div');
        Object.defineProperty(host, 'clientWidth', { configurable: true, value: 1200 });
        const { panel, setArts } = createArtPanel(['welcome-both']);
        expect(intersectionObservers).toHaveLength(0);

        host.append(panel);
        document.body.append(host);
        expect(intersectionObservers).toHaveLength(1);
        expect(intersectionObservers[0].disconnected).toBe(false);

        expect(host.dataset.sbArtMode).toBe('panel');
        expect(host.classList.contains('sbArtHost')).toBe(true);
        expect(host.style.getPropertyValue('--sb-art-w')).not.toBe('');

        window.dispatchEvent(new Event('resize'));
        expect(queuedFrames.size).toBeGreaterThanOrEqual(2);

        panel.remove();

        expect(intersectionObservers[0].disconnected).toBe(true);
        expect(queuedFrames.size).toBe(0);
        expect(cancelledFrameIds.length).toBeGreaterThanOrEqual(2);
        expect(host.dataset.sbArtMode).toBeUndefined();
        expect(host.classList.contains('sbArtHost')).toBe(false);
        expect(host.style.getPropertyValue('--sb-art-w')).toBe('');

        expect(() => panel.disconnectedCallback()).not.toThrow();

        setArts(['welcome-persona-tewi']);
        expect(intersectionObservers).toHaveLength(1);

        host.append(panel);
        expect(intersectionObservers).toHaveLength(2);
        expect(intersectionObservers[1].disconnected).toBe(false);
        expect(host.dataset.sbArtMode).toBe('panel');
        panel.remove();
        expect(intersectionObservers[1].disconnected).toBe(true);
    });

    test('startArtMotion stopped while scene is loading does not decode or install layer nodes', async () => {
        installBasicMatchMedia();

        let observerCallback;
        globalThis.IntersectionObserver = class {
            constructor(cb) { observerCallback = cb; }
            observe() {}
            disconnect() {}
        };
        const decodeSpy = jest.fn(() => Promise.resolve());
        window.HTMLImageElement.prototype.decode = decodeSpy;

        const { parseBreathScene } = await import('../../../public/scripts/sillybunny-home/art-motion.js');
        const { startArtMotion } = await import('../../../public/scripts/sillybunny-home/art-player.js');
        const { createPixelFigure, sizePixelFigure } = await import('../../../public/scripts/sillybunny-home/pixel-art.js');

        const scene = parseBreathScene({
            scene: 'fixture',
            grid: { width: 100, height: 120 },
            rhythm: { cycleSeconds: 3.5, breathsPerCycle: 2 },
            poses: ['c', 'b'],
            backdrop: 'backdrop.webp',
            layers: [{ id: 'a', z: 1, left: 0, top: 0, width: 20, height: 40, waist: 20, images: { c: { base: 'c.webp' }, b: { base: 'b.webp' } } }],
        });

        let resolveScene;
        const figure = createPixelFigure('hero-duo');
        sizePixelFigure(figure, { step: 2, ratio: 2 });
        document.body.append(figure);

        const player = startArtMotion(figure, {
            loadScene: () => new Promise(resolve => { resolveScene = resolve; }),
            urlOf: file => `/img/${file}`,
        });

        observerCallback([{ isIntersecting: true }]);
        player.stop();
        resolveScene(scene);
        await flushMicrotasks();

        expect(decodeSpy).not.toHaveBeenCalled();
        expect(figure.querySelectorAll('img[data-sb-art-layer]')).toHaveLength(0);
    });
});
