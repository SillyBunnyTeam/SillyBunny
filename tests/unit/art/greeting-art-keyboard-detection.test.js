/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const OriginalMatchMedia = window.matchMedia;
const OriginalRAF = window.requestAnimationFrame;
const OriginalCancelRAF = window.cancelAnimationFrame;

let translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);

await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => translateTag(strings, ...values),
    translate: value => value,
}));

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
    translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);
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

describe('sillybunny-home: greeting-art viewport keyboard detection and localization', () => {
    test('detects WebView host inset, visualViewport shrink, and layout-viewport typing keyboard while resetting on width change and ignoring pinch-zoom without typing', async () => {
        installBasicMatchMedia(query => query === '(pointer: coarse)');
        translateTag = (strings, ...values) => `L10N:${String.raw({ raw: strings }, ...values)}`;

        const resizeCallbacks = [];
        globalThis.ResizeObserver = class {
            constructor(cb) { resizeCallbacks.push(cb); }
            observe() {}
            disconnect() {}
        };
        const pendingFrames = [];
        window.requestAnimationFrame = cb => {
            pendingFrames.push(cb);
            return pendingFrames.length;
        };
        window.cancelAnimationFrame = () => {};
        const flushFrames = () => {
            while (pendingFrames.length > 0) {
                pendingFrames.shift()(0);
            }
        };

        const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
        const vvListeners = new Map();
        const visualViewport = {
            width: 390,
            height: 844,
            offsetTop: 0,
            offsetLeft: 0,
            scale: 1,
            addEventListener(type, fn) {
                if (!vvListeners.has(type)) vvListeners.set(type, new Set());
                vvListeners.get(type).add(fn);
            },
            removeEventListener(type, fn) {
                vvListeners.get(type)?.delete(fn);
            },
            dispatch(type) {
                for (const fn of vvListeners.get(type) ?? []) fn({ type });
            },
        };
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });

        const viewport = await import('../../../public/scripts/viewport-coordinator.js');
        viewport.resetDefaultViewportCoordinator();
        const { createGreetingArt } = await import('../../../public/scripts/sillybunny-home/greeting-art.js');

        let layoutWidth = 390;
        let layoutHeight = 844;
        let chatWidth = 390;
        let chatHeight = 680;
        Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => layoutHeight });
        Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => layoutWidth });
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });

        document.head.innerHTML = '<style>.sbGreetingArt { padding-left: 0px; }</style>';
        document.body.innerHTML = `
            <div id="sheld">
                <div id="chat">
                    <div class="mes" mesid="0"><div class="mes_block"><div class="ch_name">Reisen</div><div class="mes_text">Hello</div></div></div>
                </div>
                <form id="form_sheld"><textarea id="send_textarea"></textarea></form>
            </div>`;
        const chatElement = document.getElementById('chat');
        const textarea = document.getElementById('send_textarea');
        Object.defineProperties(chatElement, {
            offsetWidth: { configurable: true, get: () => chatWidth },
            clientHeight: { configurable: true, get: () => chatHeight },
            scrollHeight: { configurable: true, get: () => chatHeight },
        });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
            configurable: true,
            get() { return this.classList.contains('sbGreetingArt') ? 360 : 0; },
        });

        const controller = createGreetingArt({
            chatElement,
            readChat: () => ({
                avatar: 'default_AssistantReisen.png',
                message: { is_user: false, is_system: false },
                messageCount: 1,
                inGroup: false,
                inConversation: false,
            }),
            openViewer: jest.fn(),
            win: window,
        });

        try {
            controller.start();

            const button = chatElement.querySelector('.sbGreetingArt button');
            const image = chatElement.querySelector('.sbGreetingArt img');
            expect(button.getAttribute('aria-label')).toBe('L10N:Enlarge Picture');
            expect(viewport.getViewportCoordinator().getSubscriberCount()).toBe(1);

            const initialWidth = image.style.width;
            expect(Number.parseFloat(initialWidth)).toBeGreaterThan(0);

            textarea.focus();
            viewport.setHostKeyboardInset(300, { doc: document });
            flushFrames();
            chatHeight = 380;
            resizeCallbacks.forEach(cb => cb());
            expect(image.style.width).toBe(initialWidth);

            viewport.setHostKeyboardInset(0, { doc: document });
            chatHeight = 680;
            flushFrames();

            visualViewport.height = 544;
            visualViewport.dispatch('resize');
            flushFrames();
            chatHeight = 380;
            resizeCallbacks.forEach(cb => cb());
            expect(image.style.width).toBe(initialWidth);

            visualViewport.height = 844;
            chatHeight = 680;
            visualViewport.dispatch('resize');
            flushFrames();

            layoutHeight = 544;
            visualViewport.height = 544;
            chatHeight = 380;
            window.dispatchEvent(new Event('resize'));
            flushFrames();
            resizeCallbacks.forEach(cb => cb());
            expect(image.style.width).toBe(initialWidth);

            layoutHeight = 844;
            visualViewport.height = 844;
            chatHeight = 680;
            window.dispatchEvent(new Event('resize'));
            flushFrames();

            layoutWidth = 844;
            visualViewport.width = 844;
            layoutHeight = 390;
            visualViewport.height = 390;
            chatWidth = 844;
            chatHeight = 200;
            window.dispatchEvent(new Event('resize'));
            flushFrames();
            expect(Number.parseFloat(image.style.width)).toBeLessThan(Number.parseFloat(initialWidth));

            textarea.blur();
            layoutWidth = 390;
            visualViewport.width = 390;
            layoutHeight = 844;
            visualViewport.height = 844;
            chatWidth = 390;
            chatHeight = 680;
            window.dispatchEvent(new Event('resize'));
            flushFrames();
            expect(image.style.width).toBe(initialWidth);

            visualViewport.scale = 2;
            visualViewport.width = 195;
            visualViewport.height = 422;
            chatHeight = 200;
            visualViewport.dispatch('resize');
            flushFrames();
            expect(Number.parseFloat(image.style.width)).toBeLessThan(Number.parseFloat(initialWidth));

            controller.stop();
            expect(viewport.getViewportCoordinator().getSubscriberCount()).toBe(0);
        } finally {
            controller.stop();
            delete HTMLElement.prototype.clientWidth;
            if (originalVisualViewport) {
                Object.defineProperty(window, 'visualViewport', originalVisualViewport);
            } else {
                delete window.visualViewport;
            }
            viewport.resetDefaultViewportCoordinator();
        }
    });
});
