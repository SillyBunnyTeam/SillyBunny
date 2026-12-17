/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { createShellWheelRouter } from '../../../public/scripts/chat-render-lifecycle/scroll-state.js';

const SHELL_MARKUP = `
    <div id="top-bar"></div>
    <div id="sheld">
        <div id="chat_wrapper">
            <div id="chat"><div class="mes"><span class="mes_text">hello</span></div></div>
        </div>
        <div id="form_sheld">
            <div id="send_form"></div>
        </div>
    </div>
    <div id="outside"></div>
`;

let scroll;
let routed;
let routerListener = null;

function installScrollGeometry(element, { scrollHeight, clientHeight, scrollTop }) {
    const state = { scrollHeight, clientHeight, scrollTop };
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => state.scrollHeight });
    Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => state.clientHeight });
    Object.defineProperty(element, 'scrollTop', {
        configurable: true,
        get: () => state.scrollTop,
        set: (value) => { state.scrollTop = value; },
    });
    return state;
}

function createWheel(init = {}) {
    return new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 0, deltaY: 60, deltaMode: 0, ...init });
}

function detachRouter() {
    if (routerListener) {
        document.removeEventListener('wheel', routerListener, { capture: true });
        routerListener = null;
    }
}

/**
 * Builds the shell and a router that listens on the document, so that one listener sees every shell surface and the
 * page outside them. A test that calls this again replaces the shell and the router.
 */
function start({ scrollTop = 100, scrollHeight = 1200, clientHeight = 400, getChatElement, markup = SHELL_MARKUP } = {}) {
    detachRouter();
    document.body.innerHTML = markup;
    scroll = installScrollGeometry(document.getElementById('chat'), { scrollHeight, clientHeight, scrollTop });
    routed = [];
    routerListener = createShellWheelRouter({
        getChatElement: getChatElement ?? (() => document.getElementById('chat')),
        onRouted: () => routed.push(scroll.scrollTop),
    });
    document.addEventListener('wheel', routerListener, { passive: false, capture: true });
}

function append(hostId, markup) {
    const host = document.getElementById(hostId);
    host.insertAdjacentHTML('beforeend', markup);
    return host.lastElementChild;
}

afterEach(() => {
    detachRouter();
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

describe('shell wheel router: what it routes', () => {
    test.each(['sheld', 'chat_wrapper', 'form_sheld', 'top-bar', 'send_form'])('a vertical wheel over #%s scrolls the chat, calls onRouted once and is prevented', (surfaceId) => {
        start();
        const wheel = createWheel({ deltaY: 60 });

        document.getElementById(surfaceId).dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
        expect(scroll.scrollTop).toBe(160);
        expect(routed).toHaveLength(1);
    });

    test.each(['sheld', 'chat_wrapper', 'form_sheld', 'top-bar', 'send_form'])('#%s is a surface of its own, not only a child of another surface', (surfaceId) => {
        start({ markup: `<div id="${surfaceId}"><span id="lone-target">text</span></div><div id="chat"></div>` });
        const wheel = createWheel();

        document.getElementById('lone-target').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
    });

    test('onRouted runs before the chat scrolls', () => {
        start();

        document.getElementById('top-bar').dispatchEvent(createWheel({ deltaY: 60 }));

        expect(routed).toEqual([100]);
    });

    test.each([
        { start: 780, deltaY: 60, expectedScrollTop: 800 },
        { start: 20, deltaY: -60, expectedScrollTop: 0 },
    ])('a wheel from scrollTop $start by $deltaY ends at $expectedScrollTop, inside the scroll range', ({ start: scrollTop, deltaY, expectedScrollTop }) => {
        start({ scrollTop });

        document.getElementById('top-bar').dispatchEvent(createWheel({ deltaY }));

        expect(scroll.scrollTop).toBe(expectedScrollTop);
    });

    test('a move of exactly one pixel is routed', () => {
        start();
        const wheel = createWheel({ deltaY: 1 });

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
        expect(scroll.scrollTop).toBe(101);
    });

    test.each([
        { unit: 'pixels', init: { deltaMode: 0, deltaY: 60 }, expectedScrollTop: 160 },
        { unit: 'lines, 16 px each', init: { deltaMode: 1, deltaY: 5 }, expectedScrollTop: 180 },
        { unit: 'pages, one chat height each', init: { deltaMode: 2, deltaY: 1 }, expectedScrollTop: 500 },
    ])('a wheel in $unit moves the chat to scrollTop $expectedScrollTop', ({ init, expectedScrollTop }) => {
        start();

        document.getElementById('top-bar').dispatchEvent(createWheel(init));

        expect(scroll.scrollTop).toBe(expectedScrollTop);
    });

    test('a child of the chrome with no scrollable ancestor up to the surface is routed', () => {
        start();
        const child = append('top-bar', '<div><span>text</span></div>').querySelector('span');
        const wheel = createWheel();

        child.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
    });
});

describe('shell wheel router: what it leaves alone', () => {
    test('a wheel outside every shell surface', () => {
        start();
        const wheel = createWheel();

        document.getElementById('outside').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
        expect(scroll.scrollTop).toBe(100);
    });

    test('a wheel over the chat itself or a message in it', () => {
        start();
        const overChat = createWheel();
        document.getElementById('chat').dispatchEvent(overChat);
        const overMessage = createWheel();
        document.querySelector('#chat .mes_text').dispatchEvent(overMessage);

        expect(overChat.defaultPrevented).toBe(false);
        expect(overMessage.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
        expect(scroll.scrollTop).toBe(100);
    });

    test.each([
        ['the ctrl key is held', { ctrlKey: true }],
        ['the meta key is held', { metaKey: true }],
        ['the wheel is as horizontal as it is vertical', { deltaX: 60, deltaY: 60 }],
        ['the wheel is more horizontal than vertical', { deltaX: 90, deltaY: 60 }],
        ['the wheel has no vertical part', { deltaX: 0, deltaY: 0 }],
    ])('a wheel over #top-bar when %s', (_label, init) => {
        start();
        const wheel = createWheel(init);

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
        expect(scroll.scrollTop).toBe(100);
    });

    test('a wheel that an earlier listener already prevented', () => {
        start();
        const earlier = event => event.preventDefault();
        window.addEventListener('wheel', earlier, { capture: true });

        document.getElementById('top-bar').dispatchEvent(createWheel());
        window.removeEventListener('wheel', earlier, { capture: true });

        expect(routed).toEqual([]);
        expect(scroll.scrollTop).toBe(100);
    });

    test.each([
        ['button', '<button></button>'],
        ['input', '<input>'],
        ['textarea', '<textarea></textarea>'],
        ['select', '<select></select>'],
        ['a', '<a href="#x">link</a>'],
        ['.popup', '<div class="popup"></div>'],
        ['dialog', '<dialog></dialog>'],
        ['.scrollableInner', '<div class="scrollableInner"></div>'],
        ['.inline-drawer-content', '<div class="inline-drawer-content"></div>'],
        ['.select2-container', '<div class="select2-container"></div>'],
        ['[contenteditable]', '<div contenteditable="true"></div>'],
        ['#left-nav-panel', '<div id="left-nav-panel"></div>'],
        ['#right-nav-panel', '<div id="right-nav-panel"></div>'],
    ])('a wheel over %s inside #top-bar', (_selector, markup) => {
        start();
        const target = append('top-bar', markup);
        const wheel = createWheel();

        target.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
        expect(scroll.scrollTop).toBe(100);
    });

    test('a wheel over a child of an interactive element', () => {
        start();
        const target = append('top-bar', '<button><span>label</span></button>').querySelector('span');
        const wheel = createWheel();

        target.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
    });

    test('a wheel when the chat has no room to scroll', () => {
        start({ scrollHeight: 400, clientHeight: 400, scrollTop: 0 });
        const wheel = createWheel();

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
    });

    test.each([
        ['down at the end of the range', { scrollTop: 800 }, { deltaY: 60 }],
        ['up at the start of the range', { scrollTop: 0 }, { deltaY: -60 }],
        ['a move of less than one pixel', { scrollTop: 100 }, { deltaY: 0.5 }],
    ])('a wheel that would not move the chat: %s', (_label, geometry, init) => {
        start(geometry);
        const wheel = createWheel(init);

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
        expect(scroll.scrollTop).toBe(geometry.scrollTop);
    });

    test('a wheel when the chat element is missing', () => {
        start({ getChatElement: () => null });
        const wheel = createWheel();

        document.getElementById('top-bar').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
    });

    test('a wheel whose target is not an element', () => {
        start();
        const wheel = createWheel();

        document.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(false);
        expect(routed).toEqual([]);
    });
});

describe('shell wheel router: scrollable children of the chrome', () => {
    test.each([
        ['auto', 600, 100, false],
        ['scroll', 600, 100, false],
        ['overlay', 600, 100, false],
        ['auto', 100, 100, true],
        ['auto', 101, 100, true],
        ['auto', 102, 100, false],
        ['visible', 600, 100, true],
        ['hidden', 600, 100, true],
    ])('a wheel over a child with overflow-y %s (scrollHeight %i, clientHeight %i) is routed: %s', (overflowY, scrollHeight, clientHeight, isRouted) => {
        start();
        const scroller = append('top-bar', `<div style="overflow-y: ${overflowY};"><span>text</span></div>`);
        installScrollGeometry(scroller, { scrollHeight, clientHeight, scrollTop: 0 });
        const wheel = createWheel();

        scroller.querySelector('span').dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(isRouted);
        expect(scroll.scrollTop).toBe(isRouted ? 160 : 100);
    });

    test.each(['top-bar', 'form_sheld'])('#%s being scrollable itself does not block a wheel over it or over its children', (surfaceId) => {
        start();
        const surface = document.getElementById(surfaceId);
        surface.style.overflowY = 'auto';
        installScrollGeometry(surface, { scrollHeight: 600, clientHeight: 100, scrollTop: 0 });
        const child = append(surfaceId, '<span>text</span>');
        const overChild = createWheel();
        const overSurface = createWheel();

        child.dispatchEvent(overChild);
        surface.dispatchEvent(overSurface);

        expect(overChild.defaultPrevented).toBe(true);
        expect(overSurface.defaultPrevented).toBe(true);
    });
});

describe('shell wheel router: dependencies', () => {
    test('the chat element is read at every event', () => {
        const getChatElement = jest.fn(() => document.getElementById('chat'));
        start({ getChatElement });
        getChatElement.mockClear();

        document.getElementById('top-bar').dispatchEvent(createWheel());
        document.getElementById('top-bar').dispatchEvent(createWheel());

        expect(getChatElement.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    test('creating the router reads nothing and registers nothing', () => {
        const getChatElement = jest.fn();
        const onRouted = jest.fn();
        const addListener = jest.spyOn(document, 'addEventListener');

        createShellWheelRouter({ getChatElement, onRouted });

        expect(getChatElement).not.toHaveBeenCalled();
        expect(onRouted).not.toHaveBeenCalled();
        expect(addListener).not.toHaveBeenCalled();
    });
});
