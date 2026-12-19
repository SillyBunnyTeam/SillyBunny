/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for the login art. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    HIDDEN_QUERY,
    COLUMN_QUERY,
    LIGHT_QUERY,
    MIN_BANNER_UNIT,
    chooseLoginArt,
    mountLoginArt,
    planLoginScale,
} from '../../../public/scripts/sillybunny-login-art.js';

const publicRoot = fileURLToPath(new URL('../../../public/', import.meta.url));

const COLUMN = { width: 272, height: 384 };
const BANNER = { width: 352, height: 212 };

/**
 * A matchMedia that answers the three login queries from `state` and lets a test flip one and notify the listeners.
 * Any other query (the screen-scale watch of the pixel module) never matches and never fires.
 */
function installMatchMedia(state) {
    const listeners = new Map();
    const answer = query => {
        if (query === LIGHT_QUERY) return state.light;
        if (query === COLUMN_QUERY) return state.column;
        if (query === HIDDEN_QUERY) return state.hidden;
        return false;
    };
    window.matchMedia = jest.fn(query => {
        const set = listeners.get(query) ?? new Set();
        listeners.set(query, set);
        return {
            get matches() {
                return answer(query);
            },
            media: query,
            addEventListener: (_type, handler) => set.add(handler),
            removeEventListener: (_type, handler) => set.delete(handler),
        };
    });
    return {
        flip(key, value) {
            state[key] = value;
            const query = { light: LIGHT_QUERY, column: COLUMN_QUERY, hidden: HIDDEN_QUERY }[key];
            for (const handler of listeners.get(query) ?? []) handler({ matches: value });
        },
        fire(query) {
            for (const handler of listeners.get(query) ?? []) handler({ matches: false });
        },
        listenerCount(query) {
            return listeners.get(query)?.size ?? 0;
        },
    };
}

function makeSlot({ width, height }) {
    const slot = document.createElement('div');
    slot.id = 'loginArt';
    slot.className = 'sbHomeArt';
    slot.dataset.sbArtPlaceholder = 'login-both';
    slot.setAttribute('aria-hidden', 'true');
    slot.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 });
    document.body.append(slot);
    return slot;
}

beforeEach(() => {
    window.devicePixelRatio = 1;
});

afterEach(() => {
    document.body.replaceChildren();
    delete window.matchMedia;
    delete window.ResizeObserver;
    jest.restoreAllMocks();
});

describe('chooseLoginArt', () => {
    test.each([
        [{ day: true, column: true }, 'login-column-day'],
        [{ day: false, column: true }, 'login-column-night'],
        [{ day: true, column: false }, 'login-banner-day'],
        [{ day: false, column: false }, 'login-banner-night'],
    ])('%j shows %s', (input, id) => {
        expect(chooseLoginArt(input)).toBe(id);
    });
});

describe('planLoginScale in the column', () => {
    const plan = ({ ratio, slot = { width: 272, height: 384 } }) =>
        planLoginScale({ layout: 'column', art: COLUMN, scale: { step: Math.max(1, Math.round(ratio)), ratio }, slot });

    test.each([
        [1, 1],
        [2, 2],
        [3, 3],
        [4, 4],
    ])('a screen of %s draws the canvas at %s device pixels per art pixel, which is 1 CSS pixel', (ratio, step) => {
        expect(plan({ ratio })).toEqual({ step, ratio });
    });

    test.each([
        [1.25, 1],
        [1.5, 1],
        [1.75, 1],
        [2.25, 2],
        [2.5, 2],
        [2.625, 2],
        [3.5, 3],
    ])('a screen of %s steps down by whole device pixels to the largest step whose canvas fits the slot: %s', (ratio, step) => {
        expect(plan({ ratio })).toEqual({ step, ratio });
    });

    test('a slot that is shorter than the canvas steps down on its height, not only on its width', () => {
        expect(plan({ ratio: 2, slot: { width: 272, height: 300 } })).toEqual({ step: 1, ratio: 2 });
    });

    test('where even one device pixel per art pixel is too large the canvas shrinks by a fraction, the one smooth case', () => {
        const scale = plan({ ratio: 1, slot: { width: 238, height: 336 } });
        expect(scale.step).toBe(1);
        expect(scale.ratio).toBeCloseTo(384 / 336, 10);
    });

    test('the width can be the limit that shrinks it', () => {
        const scale = plan({ ratio: 1, slot: { width: 136, height: 384 } });
        expect(scale.step).toBe(1);
        expect(scale.ratio).toBeCloseTo(2, 10);
    });
});

describe('planLoginScale in the banner', () => {
    const plan = ratio => planLoginScale({
        layout: 'banner',
        art: BANNER,
        scale: { step: Math.max(1, Math.round(ratio)), ratio },
        slot: { width: 240, height: 168 },
    });

    test('keeps the fixed step of the screen, which the slot crops and does not shrink', () => {
        expect(plan(1)).toEqual({ step: 1, ratio: 1 });
        expect(plan(2)).toEqual({ step: 2, ratio: 2 });
        expect(plan(3)).toEqual({ step: 3, ratio: 3 });
        expect(plan(2.625)).toEqual({ step: 3, ratio: 2.625 });
    });

    test('never draws an art pixel below 0.8 CSS pixels, so the picture still fills the slot height', () => {
        expect(MIN_BANNER_UNIT).toBe(0.8);
        expect(plan(1.25)).toEqual({ step: 1, ratio: 1.25 });
        expect(plan(1.4)).toEqual({ step: 2, ratio: 1.4 });
        expect(plan(1.45)).toEqual({ step: 2, ratio: 1.45 });
    });

    test('a zoomed-out page keeps one device pixel per art pixel', () => {
        expect(plan(0.5)).toEqual({ step: 1, ratio: 0.5 });
    });
});

describe('mountLoginArt', () => {
    test('puts the picture for the tone and the layout in the slot, and keeps the slot hidden from assistive technology', () => {
        installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);

        mountLoginArt(slot);

        const figure = slot.querySelector('.sbArtFigure');
        expect(figure.dataset.sbArtPlaceholder).toBe('login-column-day');
        expect(figure.querySelector('img').getAttribute('src')).toMatch(/^\/img\/sillybunny\/login-column-day@native\.webp\?v=\d+[a-z]$/);
        expect(figure.querySelector('img').getAttribute('alt')).toBe('');
        expect(slot.getAttribute('aria-hidden')).toBe('true');
        expect(slot.dataset.sbArtPlaceholder).toBe('login-both');
    });

    test.each([
        [{ light: false, column: true }, 'login-column-night'],
        [{ light: true, column: false }, 'login-banner-day'],
        [{ light: false, column: false }, 'login-banner-night'],
    ])('%j shows %s', (state, id) => {
        installMatchMedia({ ...state, hidden: false });
        const slot = makeSlot(state.column ? COLUMN : { width: 310, height: 168 });

        mountLoginArt(slot);

        expect(slot.querySelector('.sbArtFigure').dataset.sbArtPlaceholder).toBe(id);
    });

    test('sizes the figure in CSS pixels from the screen scale', () => {
        window.devicePixelRatio = 2;
        installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);

        mountLoginArt(slot);

        const figure = slot.querySelector('.sbArtFigure');
        expect(figure.style.width).toBe('272px');
        expect(figure.style.height).toBe('384px');
        expect(slot.dataset.sbArtFit).toBe('fixed');
    });

    test('marks a stepped-down canvas and a shrunk canvas, so the stylesheet can draw the second one smooth', () => {
        window.devicePixelRatio = 1.5;
        installMatchMedia({ light: true, column: true, hidden: false });
        const stepped = makeSlot(COLUMN);
        mountLoginArt(stepped);
        expect(stepped.dataset.sbArtFit).toBe('step');

        window.devicePixelRatio = 1;
        const shrunk = makeSlot({ width: 238, height: 336 });
        mountLoginArt(shrunk);
        expect(shrunk.dataset.sbArtFit).toBe('smooth');
    });

    test('builds nothing and requests nothing while the slot is hidden', () => {
        installMatchMedia({ light: true, column: false, hidden: true });
        const slot = makeSlot({ width: 310, height: 100 });

        mountLoginArt(slot);

        expect(slot.querySelector('.sbArtFigure')).toBeNull();
        expect(slot.querySelector('img')).toBeNull();
    });

    test('builds nothing while the slot has no display box', () => {
        installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);
        slot.style.display = 'none';

        mountLoginArt(slot);

        expect(slot.querySelector('img')).toBeNull();
    });

    test('follows the colour scheme, the layout and the hidden state without a reload', () => {
        const media = installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);
        mountLoginArt(slot);
        const idOf = () => slot.querySelector('.sbArtFigure')?.dataset.sbArtPlaceholder ?? null;
        expect(idOf()).toBe('login-column-day');

        media.flip('light', false);
        expect(idOf()).toBe('login-column-night');
        expect(slot.querySelectorAll('.sbArtFigure')).toHaveLength(1);

        media.flip('column', false);
        expect(idOf()).toBe('login-banner-night');

        media.flip('hidden', true);
        expect(idOf()).toBeNull();

        media.flip('hidden', false);
        expect(idOf()).toBe('login-banner-night');
    });

    test('does not build the picture again when nothing that picks it has changed', () => {
        const media = installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);
        mountLoginArt(slot);
        const first = slot.querySelector('.sbArtFigure');

        media.flip('hidden', false);

        expect(slot.querySelector('.sbArtFigure')).toBe(first);
    });

    test('sizes again when the slot is resized', () => {
        installMatchMedia({ light: true, column: true, hidden: false });
        let notify = () => {};
        window.ResizeObserver = class {
            constructor(callback) {
                notify = callback;
            }
            observe() {}
            disconnect() {}
        };
        const slot = makeSlot(COLUMN);
        mountLoginArt(slot);
        expect(slot.querySelector('.sbArtFigure').style.width).toBe('272px');

        slot.getBoundingClientRect = () => ({ width: 200, height: 384 });
        notify();

        expect(parseFloat(slot.querySelector('.sbArtFigure').style.width)).toBeCloseTo(200, 6);
        expect(slot.dataset.sbArtFit).toBe('smooth');
    });

    test('sizes again when the screen scale changes, as it does with browser zoom', () => {
        window.devicePixelRatio = 2;
        const media = installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);
        mountLoginArt(slot);
        expect(slot.dataset.sbArtFit).toBe('fixed');

        window.devicePixelRatio = 1.5;
        media.fire('(resolution: 2dppx)');

        expect(slot.dataset.sbArtFit).toBe('step');
        expect(parseFloat(slot.querySelector('.sbArtFigure').style.width)).toBeCloseTo(181.33, 1);
    });

    test('builds the picture again when something emptied the slot', () => {
        const media = installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);
        mountLoginArt(slot);

        slot.replaceChildren();
        media.flip('hidden', false);

        expect(slot.querySelector('.sbArtFigure').dataset.sbArtPlaceholder).toBe('login-column-day');
        expect(slot.dataset.sbArtFit).toBe('fixed');
    });

    describe('a picture that does not load', () => {
        const failToLoad = slot => slot.querySelector('.sbArtFigure img').dispatchEvent(new Event('error'));

        test('leaves the slot with no picture at all, so no engine draws a broken-image icon', () => {
            installMatchMedia({ light: true, column: true, hidden: false });
            const slot = makeSlot(COLUMN);
            mountLoginArt(slot);

            failToLoad(slot);

            expect(slot.querySelector('.sbArtFigure')).toBeNull();
            expect(slot.querySelector('img')).toBeNull();
            expect(slot.dataset.sbArtFit).toBeUndefined();
        });

        test('ignores a late error of a picture that has been replaced, which must not clear the picture that replaced it', () => {
            const media = installMatchMedia({ light: true, column: true, hidden: false });
            const slot = makeSlot(COLUMN);
            mountLoginArt(slot);
            const first = slot.querySelector('.sbArtFigure img');

            slot.replaceChildren();
            media.flip('hidden', false);
            const second = slot.querySelector('.sbArtFigure img');
            expect(second).not.toBe(first);
            first.dispatchEvent(new Event('error'));

            expect(slot.querySelector('.sbArtFigure img')).toBe(second);
            second.dispatchEvent(new Event('error'));
            expect(slot.querySelector('img')).toBeNull();
        });

        test('asks again when the browser comes back online, because the picture may have been lost to the network', () => {
            installMatchMedia({ light: true, column: true, hidden: false });
            const slot = makeSlot(COLUMN);
            mountLoginArt(slot);
            failToLoad(slot);
            expect(slot.querySelector('img')).toBeNull();

            window.dispatchEvent(new Event('online'));

            expect(slot.querySelector('.sbArtFigure').dataset.sbArtPlaceholder).toBe('login-column-day');
        });

        test('stops listening for the browser to come back online when it is disposed', () => {
            installMatchMedia({ light: true, column: true, hidden: false });
            const slot = makeSlot(COLUMN);
            const dispose = mountLoginArt(slot);
            failToLoad(slot);
            dispose();

            window.dispatchEvent(new Event('online'));

            expect(slot.querySelector('img')).toBeNull();
        });

        test('does not ask for the same picture again on every later change, but tries the other tone and then this one again', () => {
            const media = installMatchMedia({ light: true, column: true, hidden: false });
            const slot = makeSlot(COLUMN);
            mountLoginArt(slot);
            failToLoad(slot);

            media.flip('hidden', false);
            expect(slot.querySelector('img')).toBeNull();

            media.flip('light', false);
            expect(slot.querySelector('.sbArtFigure').dataset.sbArtPlaceholder).toBe('login-column-night');

            media.flip('light', true);
            expect(slot.querySelector('.sbArtFigure').dataset.sbArtPlaceholder).toBe('login-column-day');
        });
    });

    describe('a failure inside the module', () => {
        test('does not build and request the picture again on every later event when drawing keeps throwing', () => {
            const media = installMatchMedia({ light: true, column: true, hidden: false });
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const created = jest.spyOn(document, 'createElement');
            const slot = makeSlot(COLUMN);
            slot.getBoundingClientRect = () => { throw new Error('no layout'); };
            mountLoginArt(slot);
            const images = () => created.mock.calls.filter(([tag]) => tag === 'img').length;
            expect(images()).toBe(1);

            media.flip('hidden', false);
            media.flip('column', true);
            media.flip('hidden', false);

            // One picture was built at the start, and no later event built another.
            expect(images()).toBe(1);
        });

        test('warns once however many draws fail', () => {
            const media = installMatchMedia({ light: true, column: true, hidden: false });
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const slot = makeSlot(COLUMN);
            slot.getBoundingClientRect = () => { throw new Error('no layout'); };
            mountLoginArt(slot);

            media.flip('light', false);
            media.flip('column', false);
            media.flip('light', true);

            expect(warn).toHaveBeenCalledTimes(1);
        });

        test('removes the listeners that it attached when a later part of the start fails', () => {
            const media = installMatchMedia({ light: true, column: true, hidden: false });
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            window.ResizeObserver = class {
                constructor() {
                    throw new Error('no observer');
                }
            };
            const slot = makeSlot(COLUMN);

            expect(() => mountLoginArt(slot)).not.toThrow();

            for (const query of [LIGHT_QUERY, COLUMN_QUERY, HIDDEN_QUERY]) {
                expect(media.listenerCount(query)).toBe(0);
            }
            expect(warn).toHaveBeenCalled();
        });

        test('is caught and leaves the slot empty when drawing the picture throws', () => {
            installMatchMedia({ light: true, column: true, hidden: false });
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const slot = makeSlot(COLUMN);
            slot.getBoundingClientRect = () => { throw new Error('no layout'); };

            expect(() => mountLoginArt(slot)).not.toThrow();

            expect(slot.querySelector('.sbArtFigure')).toBeNull();
            expect(warn).toHaveBeenCalledTimes(1);
        });

        test('is caught when the browser has no listener API on a media query list', () => {
            window.matchMedia = jest.fn(() => ({ matches: false }));
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const slot = makeSlot(COLUMN);

            let dispose;
            expect(() => { dispose = mountLoginArt(slot); }).not.toThrow();

            expect(dispose).toBeInstanceOf(Function);
            expect(() => dispose()).not.toThrow();
            expect(warn).toHaveBeenCalled();
        });
    });

    test('stops listening and removes the picture when it is disposed', () => {
        const media = installMatchMedia({ light: true, column: true, hidden: false });
        const slot = makeSlot(COLUMN);

        const dispose = mountLoginArt(slot);
        expect(media.listenerCount(LIGHT_QUERY)).toBe(1);
        dispose();

        expect(media.listenerCount(LIGHT_QUERY)).toBe(0);
        expect(media.listenerCount(COLUMN_QUERY)).toBe(0);
        expect(media.listenerCount(HIDDEN_QUERY)).toBe(0);
        expect(slot.querySelector('.sbArtFigure')).toBeNull();
    });

    test('does nothing for a page that has no slot', () => {
        installMatchMedia({ light: true, column: true, hidden: false });
        expect(mountLoginArt(null)()).toBeUndefined();
    });
});

describe('the wiring of the login page', () => {
    const css = readFileSync(path.join(publicRoot, 'css', 'login.css'), 'utf8');
    const html = readFileSync(path.join(publicRoot, 'login.html'), 'utf8');
    const script = readFileSync(path.join(publicRoot, 'scripts', 'login.js'), 'utf8');

    test('asks the same media queries as login.css, so the picture and the layout cannot disagree', () => {
        expect(css).toContain(`@media ${COLUMN_QUERY}`);
        expect(css).toContain(`@media ${HIDDEN_QUERY}`);
        expect(css).toContain(`@media ${LIGHT_QUERY}`);
    });

    test('login.js starts the art with one marked line, and login.html keeps the slot it mounts into', () => {
        expect(script).toMatch(/\/\/ SillyBunny: [^\n]*\nimport\('\.\/sillybunny-login-art\.js'\)/);
        expect(script).toContain('mountLoginArt(document.getElementById(\'loginArt\'))');
        // A static import would put the art on the path of the form.
        expect(script).not.toMatch(/^import .*sillybunny-login-art/m);
        expect(html).toContain('id="loginArt"');
    });

    test('draws a shrunk canvas smooth and the sky behind it, and drops the sky under forced colours', () => {
        expect(css).toMatch(/#loginArt\[data-sb-art-fit='smooth'\] \.sbPixelArt\s*\{[^}]*image-rendering:\s*auto/);
        expect(css).toMatch(/--sb-login-sky-top:/);
        expect(css).toMatch(/--sb-login-sky-bottom:/);
        expect(css).toMatch(/@media \(forced-colors: active\)[\s\S]*#loginArt\s*\{\s*background:\s*none/);
    });

    test('the slot size does not depend on the picture it holds', () => {
        expect(css).toMatch(/body\.login #loginArt\s*\{[^}]*contain:\s*size/);
    });
});
