/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const readPublic = rel => readFileSync(new URL(`../../public/${rel}`, import.meta.url), 'utf8');

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`Missing function ${name}`);
    let brace = source.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error(`Unclosed function ${name}`);
}

const originalMatchMedia = window.matchMedia;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalDollar = globalThis.$;

afterEach(() => {
    jest.restoreAllMocks();
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    if (originalDollar === undefined) {
        delete globalThis.$;
    } else {
        globalThis.$ = originalDollar;
    }
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('style');
});

describe('TTS Extras endpoint listeners (Silero & XTTS)', () => {
    async function loadProvider(file, exportName, initialModules = []) {
        jest.resetModules();
        const listeners = new Map();
        const eventSource = {
            on: jest.fn((event, fn) => {
                if (!listeners.has(event)) listeners.set(event, []);
                listeners.get(event).push(fn);
            }),
            removeListener: jest.fn((event, fn) => {
                const list = listeners.get(event);
                if (!list) return;
                const idx = list.indexOf(fn);
                if (idx >= 0) list.splice(idx, 1);
            }),
            emit(event, ...args) {
                for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
            },
        };
        const activeModules = [...initialModules];
        await jest.unstable_mockModule('../../public/scripts/extensions.js', () => ({
            doExtrasFetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => [], text: async () => '' })),
            getApiUrl: () => 'http://127.0.0.1:5100',
            modules: activeModules,
        }));
        await jest.unstable_mockModule('../../public/scripts/events.js', () => ({
            eventSource,
            event_types: { EXTRAS_CONNECTED: 'extras_connected' },
        }));
        await jest.unstable_mockModule('../../public/scripts/extensions/tts/index.js', () => ({
            saveTtsProviderSettings: jest.fn(),
        }));

        const values = new Map();
        globalThis.$ = jest.fn(selector => ({
            val(next) {
                if (arguments.length === 0) return values.get(selector) ?? '';
                values.set(selector, next);
                return this;
            },
            prop: jest.fn(() => this),
            text: jest.fn(() => this),
            on: jest.fn(() => this),
            is: jest.fn(() => false),
        }));

        const mod = await import(`../../public/scripts/extensions/tts/${file}`);
        return { Provider: mod[exportName], eventSource, listeners, values };
    }

    test.each([
        ['silerotts.js', 'SileroTtsProvider', '#silero_tts_endpoint', 'silero-tts'],
        ['xtts.js', 'XTTSTtsProvider', '#xtts_tts_endpoint', 'xtts-tts'],
    ])('%s listens for EXTRAS_CONNECTED without setInterval and cleans up repeated loadSettings listeners', async (file, exportName, inputSelector, moduleName) => {
        const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
        const { Provider, eventSource, listeners, values } = await loadProvider(file, exportName, []);
        const provider = new Provider();

        await provider.loadSettings({});
        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(listeners.get('extras_connected')).toHaveLength(1);

        await provider.loadSettings({});
        expect(listeners.get('extras_connected')).toHaveLength(1);

        eventSource.emit('extras_connected', ['caption']);
        expect(listeners.get('extras_connected')).toHaveLength(1);
        expect(values.get(inputSelector)).not.toBe('http://127.0.0.1:5100/api/tts');

        eventSource.emit('extras_connected', [moduleName]);
        expect(provider.settings.provider_endpoint).toBe('http://127.0.0.1:5100/api/tts');
        expect(values.get(inputSelector)).toBe('http://127.0.0.1:5100/api/tts');
        expect(listeners.get('extras_connected')).toHaveLength(0);
    });

    test.each([
        ['silerotts.js', 'SileroTtsProvider'],
        ['xtts.js', 'XTTSTtsProvider'],
    ])('%s detaches EXTRAS_CONNECTED on dispose(), replacement instances, and failed checkReady()', async (file, exportName) => {
        const { Provider, listeners } = await loadProvider(file, exportName, []);

        const first = new Provider();
        await first.loadSettings({});
        expect(listeners.get('extras_connected')).toHaveLength(1);

        const second = new Provider();
        await second.loadSettings({});
        expect(listeners.get('extras_connected')).toHaveLength(1);

        const failing = new Provider();
        failing.checkReady = jest.fn(async () => {
            throw new Error('offline');
        });
        await expect(failing.loadSettings({})).rejects.toThrow('offline');
        expect(listeners.get('extras_connected')).toHaveLength(1);

        second.dispose();
        expect(listeners.get('extras_connected')).toHaveLength(0);
    });

    test.each([
        ['silerotts.js', 'SileroTtsProvider', '#silero_tts_endpoint'],
        ['xtts.js', 'XTTSTtsProvider', '#xtts_tts_endpoint'],
    ])('%s applies the Extras endpoint immediately when tts module is already connected', async (file, exportName, inputSelector) => {
        const { Provider, listeners, values } = await loadProvider(file, exportName, ['tts']);
        const provider = new Provider();

        await provider.loadSettings({});
        expect(provider.settings.provider_endpoint).toBe('http://127.0.0.1:5100/api/tts');
        expect(values.get(inputSelector)).toBe('http://127.0.0.1:5100/api/tts');
        expect(listeners.get('extras_connected') ?? []).toHaveLength(0);
    });
});

describe('extensions.js wand menu watcher', () => {
    function buildWandWatcherHarness() {
        const source = readPublic('scripts/extensions.js');
        const helperCode = [
            'let extensionsMenuObserver = null;',
            'let extensionsMenuBodyObserver = null;',
            'let extensionsMenuHeadObserver = null;',
            'let extensionsMenuSyncPending = false;',
            extractFunction(source, 'disconnectExtensionsMenuAuxObservers'),
            extractFunction(source, 'disconnectExtensionsMenuObservers'),
            extractFunction(source, 'syncExtensionsMenuAuxObservers'),
            extractFunction(source, 'showHideExtensionsMenu'),
            extractFunction(source, 'scheduleExtensionsMenuSync'),
            extractFunction(source, 'watchExtensionsMenu'),
            '({ watchExtensionsMenu, getObserverCount: () => [extensionsMenuObserver, extensionsMenuBodyObserver, extensionsMenuHeadObserver].filter(Boolean).length })',
        ].join('\n');

        let buttonVisible = null;
        const fakeDollar = (arg) => {
            if (arg === '#extensionsMenu') {
                return {
                    children() {
                        const kids = [...(document.getElementById('extensionsMenu')?.children ?? [])];
                        return {
                            filter(predicate) {
                                return kids.filter((child, idx) => predicate(idx, child));
                            },
                        };
                    },
                };
            }
            if (arg === '#extensionsMenuButton') {
                return {
                    toggle(state) {
                        buttonVisible = Boolean(state);
                    },
                };
            }
            return {
                css(prop) {
                    if (prop === 'display') {
                        return getComputedStyle(arg).display;
                    }
                    return '';
                },
            };
        };

        const sandbox = {
            document,
            MutationObserver,
            requestAnimationFrame: cb => cb(),
            queueMicrotask,
            $: fakeDollar,
        };
        const api = vm.runInNewContext(helperCode, sandbox);
        return { ...api, getButtonVisible: () => buttonVisible };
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

        const harness = buildWandWatcherHarness();
        harness.watchExtensionsMenu();

        expect(harness.getButtonVisible()).toBe(false);
        expect(harness.getObserverCount()).toBe(3);

        document.body.classList.add('groupSpeakerControlsHidden');
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(harness.getButtonVisible()).toBe(true);
        expect(harness.getObserverCount()).toBe(0);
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

        const harness = buildWandWatcherHarness();
        harness.watchExtensionsMenu();
        expect(harness.getButtonVisible()).toBe(false);

        item.setAttribute('data-ready', 'true');
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(harness.getButtonVisible()).toBe(true);
        expect(harness.getObserverCount()).toBe(0);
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
                return { display: sheetApplied ? 'block' : 'none' };
            }
            return originalGetComputedStyle(el);
        });

        const deferredLink = document.createElement('link');
        deferredLink.setAttribute('rel', 'preload');
        deferredLink.setAttribute('as', 'style');
        document.head.append(deferredLink);

        const harness = buildWandWatcherHarness();
        harness.watchExtensionsMenu();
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
    });
});

describe('side-panel.js custom-style invalidation and lazy probe fallback', () => {
    test('invalidates cached root metrics on #custom-style edits and falls back to a contain:strict probe on document.body for unsupported units', async () => {
        jest.resetModules();
        await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({ t: parts => parts.join(''), translate: value => value }));
        await jest.unstable_mockModule('../../public/scripts/sillybunny-action-menu.js', () => ({
            closeActionMenu: jest.fn(),
            isActionMenuOpen: () => false,
            openActionMenu: jest.fn(),
        }));
        await jest.unstable_mockModule('../../public/scripts/sillybunny-editor/dialog.js', () => ({
            bindHeaderLayout: () => () => {},
        }));
        await jest.unstable_mockModule('../../public/scripts/sillybunny-editor/sheet-gestures.js', () => ({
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

        const { registerSidePanel, openSidePanel, closeSidePanel, unregisterSidePanel } = await import('../../public/scripts/sillybunny-editor/side-panel.js');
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

describe('message-menu.js hover clearance and replaced-node cleanup', () => {
    test('ignores touch pointerover, re-measures Shift/Escape/expandMessageActions/resize, and clears has-open-menu on replaced nodes', async () => {
        jest.resetModules();
        let lastOpenArgs = null;
        await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
            translate: value => value,
        }));
        await jest.unstable_mockModule('../../public/scripts/sillybunny-action-menu.js', () => ({
            openActionMenu: jest.fn((args) => { lastOpenArgs = args; }),
        }));

        window.matchMedia = jest.fn(() => ({ matches: false }));
        const rafQueue = [];
        window.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
        const flushRaf = () => {
            while (rafQueue.length) rafQueue.shift()();
        };

        const {
            initializeConversationMessageMenu,
            registerMessageMenuReactions,
        } = await import('../../public/scripts/sillybunny-conversation/message-menu.js');

        const syncToolbarReactions = jest.fn();
        registerMessageMenuReactions({
            buildMenuReactions: () => [],
            syncToolbarReactions,
            bindReactionChips: jest.fn(),
        });

        const timeline = document.createElement('div');
        timeline.id = 'sb_conversation_timeline';
        document.body.append(timeline);

        const makeItem = (id, barLeft) => {
            const item = document.createElement('article');
            item.className = 'sb-conversation-message';
            item.dataset.messageId = id;
            item.dataset.showHeader = 'true';
            const meta = document.createElement('div');
            meta.className = 'sb-conversation-message-meta';
            const name = document.createElement('span');
            name.className = 'sb-conversation-message-name';
            name.textContent = 'Aster';
            name.getBoundingClientRect = () => ({ left: 10, right: 120, width: 110 });
            meta.append(name);
            const actions = document.createElement('div');
            actions.className = 'sb-conversation-message-actions';
            actions.getBoundingClientRect = () => ({ left: barLeft.current, right: 300, width: 300 - barLeft.current });
            const menuBtn = document.createElement('button');
            menuBtn.className = 'sb-conversation-message-menu';
            menuBtn.setAttribute('data-sb-conversation-menu', '');
            actions.append(menuBtn);
            item.append(meta, actions);
            return { item, menuBtn };
        };

        const barLeft = { current: 200 };
        const { item: msg1, menuBtn } = makeItem('m1', barLeft);
        timeline.append(msg1);

        initializeConversationMessageMenu();

        const touchOver = Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'touch' });
        msg1.dispatchEvent(touchOver);
        expect(syncToolbarReactions).not.toHaveBeenCalled();

        const shiftOver = Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'mouse', shiftKey: true });
        msg1.dispatchEvent(shiftOver);
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(false);
        barLeft.current = 100;
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(true);

        barLeft.current = 200;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(false);

        msg1.setAttribute('data-sb-actions-expanded', '');
        barLeft.current = 90;
        document.body.classList.add('expandMessageActions');
        await new Promise(resolve => setTimeout(resolve, 0));
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(true);

        msg1.removeAttribute('data-sb-actions-expanded');
        msg1.removeAttribute('data-sb-meta-covered');
        menuBtn.click();
        expect(msg1.classList.contains('has-open-menu')).toBe(true);
        barLeft.current = 95;
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('resize'));
        expect(rafQueue).toHaveLength(1);
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(true);

        const { item: msg1Replacement } = makeItem('m1', { current: 200 });
        msg1Replacement.classList.add('has-open-menu');
        msg1.replaceWith(msg1Replacement);

        lastOpenArgs.onClose();
        expect(msg1.classList.contains('has-open-menu')).toBe(false);
        expect(msg1Replacement.classList.contains('has-open-menu')).toBe(false);
        expect(msg1Replacement.hasAttribute('data-sb-meta-covered')).toBe(false);
    });
});
