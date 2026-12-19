/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { importExtensionsModule } from '../../support/util/extensions-module-harness.js';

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

describe('extensions.js wand menu watcher', () => {
    async function mountRealWandWatcher() {
        const activeObservers = new Set();
        class TrackingMutationObserver extends originalMutationObserver {
            observe(target, options) {
                activeObservers.add(this);
                return super.observe(target, options);
            }
            disconnect() {
                activeObservers.delete(this);
                return super.disconnect();
            }
        }
        globalThis.MutationObserver = TrackingMutationObserver;
        window.requestAnimationFrame = cb => { cb(0); return 1; };

        const button = document.createElement('div');
        button.id = 'extensionsMenuButton';
        document.body.append(button);

        await importExtensionsModule();
        await new Promise(resolve => setTimeout(resolve, 0));

        return {
            getButtonVisible: () => button.style.display !== 'none',
            getObserverCount: () => activeObservers.size,
            disconnectAll: () => {
                for (const observer of [...activeObservers]) {
                    observer.disconnect();
                }
            },
        };
    }

    test('reveals #extensionsMenuButton when body class shows a hidden child and disconnects all observers', async () => {
        const style = document.createElement('style');
        style.textContent = `
            #extensionsMenu > #wand_group_speaker_controls { display: none; }
            body.groupSpeakerControlsHidden #extensionsMenu > #wand_group_speaker_controls { display: flex; }
        `;
        document.head.append(style);
        const menu = document.createElement('div');
        menu.id = 'extensionsMenu';
        const item = document.createElement('div');
        item.id = 'wand_group_speaker_controls';
        menu.append(item);
        document.body.append(menu);

        const harness = await mountRealWandWatcher();
        try {
            expect(harness.getButtonVisible()).toBe(false);
            expect(harness.getObserverCount()).toBe(3);

            document.body.classList.add('groupSpeakerControlsHidden');
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(harness.getButtonVisible()).toBe(true);
            expect(harness.getObserverCount()).toBe(0);
        } finally {
            harness.disconnectAll();
        }
    });

    test('reveals #extensionsMenuButton on data-* attribute changes', async () => {
        const style = document.createElement('style');
        style.textContent = `
            #extensionsMenu > .ext-item { display: none; }
            #extensionsMenu > .ext-item[data-ready="true"] { display: block; }
        `;
        document.head.append(style);
        const menu = document.createElement('div');
        menu.id = 'extensionsMenu';
        const item = document.createElement('div');
        item.className = 'ext-item';
        menu.append(item);
        document.body.append(menu);

        const harness = await mountRealWandWatcher();
        try {
            expect(harness.getButtonVisible()).toBe(false);

            item.setAttribute('data-ready', 'true');
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(harness.getButtonVisible()).toBe(true);
            expect(harness.getObserverCount()).toBe(0);
        } finally {
            harness.disconnectAll();
        }
    });

    test('reveals #extensionsMenuButton when a late head stylesheet loads after activation', async () => {
        const menu = document.createElement('div');
        menu.id = 'extensionsMenu';
        const item = document.createElement('div');
        item.className = 'late-item';
        menu.append(item);
        document.body.append(menu);

        let sheetApplied = false;
        const originalGetComputedStyle = window.getComputedStyle.bind(window);
        jest.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
            if (el === item) {
                return { display: sheetApplied ? 'block' : 'none', getPropertyValue: prop => (prop === 'display' ? (sheetApplied ? 'block' : 'none') : '') };
            }
            return originalGetComputedStyle(el);
        });

        const deferredLink = document.createElement('link');
        deferredLink.setAttribute('rel', 'preload');
        deferredLink.setAttribute('as', 'style');
        document.head.append(deferredLink);

        const harness = await mountRealWandWatcher();
        try {
            expect(harness.getButtonVisible()).toBe(false);
            expect(harness.getObserverCount()).toBe(3);

            deferredLink.setAttribute('rel', 'stylesheet');
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(harness.getButtonVisible()).toBe(false);

            sheetApplied = true;
            deferredLink.dispatchEvent(new Event('load'));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(harness.getButtonVisible()).toBe(true);
            expect(harness.getObserverCount()).toBe(0);
        } finally {
            harness.disconnectAll();
        }
    });
});
