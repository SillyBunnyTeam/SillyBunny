/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({
    getParsedUA: () => ({ browser: { name: 'Safari' }, os: { name: 'iOS' }, platform: { type: 'mobile' } }),
    isMobile: () => true,
}));
await jest.unstable_mockModule('../../../public/scripts/mobile-shell-lifecycle/index.js', () => ({
    createMobileDocumentPanTouchStart: () => null,
    shouldBlockMobileDocumentPan: () => false,
}));
await jest.unstable_mockModule('../../../public/scripts/mobile-send-button.js', () => ({
    isIOSWebKitPlatform: () => true,
    isLegacyIOSWebKitPlatform: () => false,
}));

const { applyBrowserFixes } = await import('../../../public/scripts/browser-fixes.js');
const { resetDefaultViewportCoordinator, setHostKeyboardInset } = await import('../../../public/scripts/viewport-coordinator.js');

/** The mobile viewport workaround re-lays out the page by putting the root at `position: fixed` for one frame. */
describe('the mobile viewport re-layout workaround of browser-fixes.js', () => {
    let visualViewport;
    let frames;

    const rootPosition = () => document.documentElement.style.position;

    /** Runs the frame callbacks that are queued now; callbacks they queue wait for the next call. */
    function runFrame() {
        const due = frames.splice(0);
        for (const callback of due) callback(0);
    }

    function setHeights(height) {
        visualViewport.height = height;
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    }

    beforeEach(() => {
        frames = [];
        jest.spyOn(console, 'debug').mockImplementation(() => {});
        jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
        jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
        visualViewport = Object.assign(new EventTarget(), { width: 390, height: 800, offsetTop: 0, offsetLeft: 0, scale: 1 });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: visualViewport });
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
        document.body.replaceChildren();
        document.documentElement.style.position = '';
        applyBrowserFixes();
    });

    afterEach(() => {
        resetDefaultViewportCoordinator();
        jest.restoreAllMocks();
        delete window.visualViewport;
        document.body.replaceChildren();
        document.documentElement.style.position = '';
    });

    test.each([
        ['a visual viewport resize', () => visualViewport.dispatchEvent(new Event('resize'))],
        ['a visual viewport scroll', () => visualViewport.dispatchEvent(new Event('scroll'))],
        ['a window resize', () => window.dispatchEvent(new Event('resize'))],
    ])('%s that changes the height by 24px or more flips the root to fixed for one frame', (_name, fire) => {
        setHeights(700);
        fire();
        runFrame();
        expect(rootPosition()).toBe('fixed');
        runFrame();
        expect(rootPosition()).toBe('');
    });

    test('a height change under 24px leaves the root alone', () => {
        setHeights(790);
        visualViewport.dispatchEvent(new Event('resize'));
        runFrame();
        expect(rootPosition()).toBe('');
        runFrame();
        expect(rootPosition()).toBe('');
    });

    test('a resize does not touch the root while a text field has focus', () => {
        const field = document.createElement('textarea');
        document.body.append(field);
        field.focus();
        expect(document.activeElement).toBe(field);

        setHeights(500);
        visualViewport.dispatchEvent(new Event('resize'));
        runFrame();
        expect(rootPosition()).toBe('');
    });

    test('a rotation flips the root', () => {
        window.dispatchEvent(new Event('orientationchange'));
        runFrame();
        expect(rootPosition()).toBe('fixed');
        runFrame();
        expect(rootPosition()).toBe('');
    });

    test('a rotation flips the root while a text field has focus', () => {
        const field = document.createElement('textarea');
        document.body.append(field);
        field.focus();

        window.dispatchEvent(new Event('orientationchange'));
        runFrame();
        expect(rootPosition()).toBe('fixed');
        runFrame();
        expect(rootPosition()).toBe('');
    });

    test('one frame that carries a resize and a rotation flips the root once', () => {
        setHeights(390);
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('orientationchange'));
        runFrame();
        expect(rootPosition()).toBe('fixed');
        runFrame();
        expect(rootPosition()).toBe('');
        expect(frames).toHaveLength(0);
    });

    test('focusout and viewport reset do not dirty empty inline styles on html or body', () => {
        document.documentElement.removeAttribute('style');
        document.body.removeAttribute('style');
        const observer = new MutationObserver(() => {});
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        observer.observe(document.body, { attributes: true, attributeFilter: ['style'] });
        const button = document.createElement('button');
        document.body.append(button);

        button.focus();
        button.blur();
        window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset'));
        runFrame();

        expect(observer.takeRecords()).toHaveLength(0);
        observer.disconnect();
    });

    test('focusout clears a stranded visualViewport offset when document scroll is zero', () => {
        const scrollToSpy = jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
        const field = document.createElement('textarea');
        document.body.append(field);
        field.focus();

        visualViewport.height = 500;
        visualViewport.offsetTop = 180;
        field.blur();
        runFrame();
        expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    });

    test('restoreScroll viewport reset clears a stranded visualViewport offset when document scroll is zero', () => {
        const scrollToSpy = jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
        visualViewport.height = 500;
        visualViewport.offsetTop = 90;

        window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset', { detail: { restoreScroll: true } }));
        runFrame();
        expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    });

    test('host-ime inset updates do not flip the root to fixed while keeping the height baseline synced', () => {
        setHostKeyboardInset(300);
        runFrame();
        expect(rootPosition()).toBe('');

        // A small follow-up visualViewport resize at the same effective height should not trip a spurious fix.
        visualViewport.height = 500;
        visualViewport.dispatchEvent(new Event('resize'));
        runFrame();
        expect(rootPosition()).toBe('');
    });

    test('host-ime inset keeps the document anchor from undoing a caret reveal scroll beneath the keyboard', () => {
        const scrollToSpy = jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
        const field = document.createElement('textarea');
        field.getBoundingClientRect = () => ({ top: 420, bottom: 470, left: 0, right: 300, width: 300, height: 50 });
        document.body.append(field);
        field.focus();

        // Constant-size WebView (visualViewport.height stays 800), but Android reports a 320px IME inset -> visibleHeight = 480.
        // With scrollY = 120, resetting scroll would shift bottom to 590 (> 472), hiding the field behind the keyboard.
        Object.defineProperty(window, 'scrollY', { configurable: true, value: 120 });
        setHostKeyboardInset(320);
        runFrame();

        window.dispatchEvent(new Event('scroll'));
        runFrame();
        expect(scrollToSpy).not.toHaveBeenCalled();

        // Once the keyboard closes (host inset -> 0), the anchor resets normally.
        setHostKeyboardInset(0);
        runFrame();
        window.dispatchEvent(new Event('scroll'));
        runFrame();
        expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    });
});
