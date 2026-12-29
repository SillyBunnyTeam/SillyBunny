/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const originalMatchMedia = window.matchMedia;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalMutationObserver = globalThis.MutationObserver;
const originalDollar = globalThis.$;

afterEach(() => {
    jest.restoreAllMocks();
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.MutationObserver = originalMutationObserver;
    if (originalDollar === undefined) {
        delete globalThis.$;
    } else {
        globalThis.$ = originalDollar;
    }
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('style');
    document.body.className = '';
});

describe('side-panel.js custom-style invalidation and lazy probe fallback', () => {
    test('invalidates cached root metrics on #custom-style edits and falls back to a contain:strict probe on document.body for unsupported units', async () => {
        jest.resetModules();
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
            closeActionMenu: jest.fn(),
            isActionMenuOpen: () => false,
            openActionMenu: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({
            bindHeaderLayout: () => () => {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/sheet-gestures.js', () => ({
            bindSheetGestures: () => () => {},
            createSheetHandle: () => document.createElement('div'),
        }));

        window.matchMedia = jest.fn(() => ({ matches: false }));
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
        window.requestAnimationFrame = cb => setTimeout(cb, 0);

        document.body.innerHTML = `
            <div id="top-bar"></div>
            <div id="sheld"><div id="chat"></div><div id="form_sheld"></div></div>
            <div id="movingDivs"></div>
            <div id="panel-host"><div id="my-panel"></div></div>
        `;
        const customStyle = document.createElement('style');
        customStyle.id = 'custom-style';
        customStyle.textContent = ':root { --sheldWidth: 700px; }';
        document.head.append(customStyle);

        const originalGetComputedStyle = window.getComputedStyle.bind(window);
        let sheldVar = '700px';
        let probeWidth = '';
        jest.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
            if (el === document.documentElement) {
                return {
                    fontSize: '16px',
                    getPropertyValue: (name) => {
                        if (name === '--sheldWidth') return sheldVar;
                        if (name === '--sb-safe-area-left') return 'env(safe-area-inset-left, 0px)';
                        return '';
                    },
                };
            }
            if (el.parentElement === document.body && el.dataset.sbLengthProbe === '1' && el.style.contain === 'strict') {
                if (el.style.width === '60ch') return { width: '540px' };
                if (probeWidth === 'calc(700px - env(safe-area-inset-top, 0px))') return { width: '652px' };
                if (probeWidth === 'calc(700px - var(--sb-safe-area-left, 0px))') return { width: '640px' };
                return { width: '0px' };
            }
            return originalGetComputedStyle(el);
        });

        const deferredHeadLink = document.createElement('link');
        deferredHeadLink.setAttribute('rel', 'preload');
        deferredHeadLink.setAttribute('as', 'style');
        document.head.append(deferredHeadLink);

        const { registerSidePanel, openSidePanel, closeSidePanel, unregisterSidePanel } = await import('../../../public/scripts/sillybunny-editor/side-panel.js');
        const panelEl = document.getElementById('my-panel');
        registerSidePanel({ id: 'test-side', element: panelEl, title: 'Test', defaultSide: 'left' });

        await openSidePanel('test-side');
        expect(document.documentElement.style.getPropertyValue('--sb-chat-width')).toBe('700px');

        sheldVar = '60ch';
        customStyle.textContent = ':root { --sheldWidth: 60ch !important; }';
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(document.documentElement.style.getPropertyValue('--sb-chat-width')).toBe('540px');
        expect(document.getElementById('movingDivs').querySelector('[data-sb-length-probe="1"]')).toBeNull();
        const probe = document.body.querySelector(':scope > [data-sb-length-probe="1"]');
        expect(probe?.style.contain).toBe('strict');
        expect(probe?.style.fontSize).toBe('1rem');

        // JSDOM drops env() on style.width; mirror browser acceptance so this verifies env() reaches the probe instead of substituting 0px.
        Object.defineProperty(probe.style, 'width', {
            configurable: true,
            get: () => probeWidth,
            set: value => { probeWidth = String(value); },
        });
        deferredHeadLink.setAttribute('rel', 'stylesheet');
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(document.documentElement.style.getPropertyValue('--sb-chat-width')).toBe('540px');

        sheldVar = 'calc(700px - env(safe-area-inset-top, 0px))';
        deferredHeadLink.dispatchEvent(new Event('load'));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(document.documentElement.style.getPropertyValue('--sb-chat-width')).toBe('652px');

        sheldVar = 'calc(700px - var(--sb-safe-area-left, 0px))';
        customStyle.textContent = ':root { --sheldWidth: calc(700px - var(--sb-safe-area-left, 0px)) !important; }';
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(document.documentElement.style.getPropertyValue('--sb-chat-width')).toBe('640px');

        closeSidePanel('test-side');
        expect(document.body.querySelector('[data-sb-length-probe="1"]')).toBeNull();
        unregisterSidePanel('test-side');
    });
});
