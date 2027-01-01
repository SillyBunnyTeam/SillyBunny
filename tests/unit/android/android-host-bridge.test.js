import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
    ANDROID_HOST_SYMBOL,
    BACK_STATE_DIRTY_EVENT,
    INLINE_EDIT_BACK_DISMISS_SYMBOL,
    decodeShareFile,
    handleBackGesture,
    handleIncomingAndroidShare,
    hasBackTarget,
    initAndroidHostBridge,
    parseCssColorToRgb,
    resolveThemeBarState,
    resolveTopmostBackTarget,
} from '../../../public/scripts/sillybunny-android-bridge.js';
import {
    HOST_KEYBOARD_INSET_EVENT,
    createViewportCoordinator,
    getHostKeyboardInset,
    readViewportSnapshot,
    resetDefaultViewportCoordinator,
    setHostKeyboardInset,
    subscribeViewport,
} from '../../../public/scripts/viewport-coordinator.js';
import { keyboardInset as toastKeyboardInset } from '../../../public/scripts/sillybunny-toast-placement.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const shellBridgeSource = readFileSync(path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets', 'web', 'shell-bridge.js'), 'utf8');

function createStyleStore() {
    const props = new Map();
    return {
        getPropertyValue: name => props.get(name) ?? '',
        setProperty: (name, value) => props.set(name, String(value)),
        removeProperty: name => props.delete(name),
    };
}

function createFakeElement({
    tagName = 'DIV',
    id = '',
    classes = [],
    attrs = {},
    hidden = false,
    inert = false,
    connected = true,
    children = [],
    parent = null,
    onClick = null,
} = {}) {
    const classSet = new Set(classes);
    const attrMap = new Map(Object.entries(attrs));
    const listeners = new Map();
    const el = {
        tagName: tagName.toUpperCase(),
        id,
        hidden,
        inert,
        isConnected: connected,
        parentElement: parent,
        children: [...children],
        style: createStyleStore(),
        classList: {
            contains: name => classSet.has(name),
            add: name => classSet.add(name),
            remove: name => classSet.delete(name),
        },
        hasAttribute: name => attrMap.has(name) || (name === 'hidden' && el.hidden) || (name === 'inert' && el.inert),
        getAttribute: name => attrMap.get(name) ?? null,
        setAttribute: (name, val) => attrMap.set(name, String(val)),
        removeAttribute: name => attrMap.delete(name),
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent(event) {
            event.target = el;
            for (const fn of listeners.get(event.type) ?? []) {
                fn(event);
            }
            return !event.defaultPrevented;
        },
        click() {
            onClick?.(el);
        },
        closest(selector) {
            const parts = selector.split(',').map(s => s.trim());
            let cur = el;
            while (cur) {
                for (const part of parts) {
                    if (part === '[hidden]' && cur.hidden) return cur;
                    if (part === '[inert]' && cur.inert) return cur;
                    if (part === '[aria-hidden="true"]' && cur.getAttribute('aria-hidden') === 'true') return cur;
                    if (part.startsWith('.') && cur.classList.contains(part.slice(1))) return cur;
                }
                cur = cur.parentElement;
            }
            return null;
        },
        getClientRects: () => (el.hidden ? [] : [{ width: 100, height: 100 }]),
        querySelector: () => null,
        querySelectorAll: () => [],
    };
    for (const child of el.children) {
        child.parentElement = el;
    }
    return el;
}

class FakeEvent {
    constructor(type, init = {}) {
        this.type = type;
        this.cancelable = Boolean(init.cancelable);
        this.bubbles = Boolean(init.bubbles);
        this.persisted = Boolean(init.persisted);
        this.key = init.key;
        this.code = init.code;
        this.detail = init.detail;
        this.defaultPrevented = false;
    }
    preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
    }
}

function runBridgeScript({ isSubframe = false, uniqueDocs = false } = {}) {
    const posted = [];
    const windowListeners = new Map();
    const bridgeListeners = [];
    const style = createStyleStore();
    let docCall = 0;
    const bridge = {
        postMessage: msg => posted.push(JSON.parse(msg)),
        addEventListener: (type, fn) => {
            if (type === 'message') bridgeListeners.push(fn);
        },
    };
    const sandbox = {
        sillybunnyHost: bridge,
        document: { documentElement: { style } },
        crypto: {
            getRandomValues: arr => arr.fill(uniqueDocs ? (0xab + docCall++) & 0xff : 0xab),
        },
        Event: FakeEvent,
        CustomEvent: FakeEvent,
        addEventListener: (type, fn) => {
            if (!windowListeners.has(type)) windowListeners.set(type, []);
            windowListeners.get(type).push(fn);
        },
        dispatchEvent: (event) => {
            for (const fn of windowListeners.get(event.type) ?? []) fn(event);
        },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.top = isSubframe ? {} : sandbox;
    vm.runInNewContext(shellBridgeSource, sandbox);
    return {
        sandbox,
        bridge,
        posted,
        style,
        windowListeners,
        sendFromNative: obj => bridgeListeners.forEach(fn => fn({ data: JSON.stringify(obj) })),
    };
}

describe('Android WebView document-start shell-bridge.js', () => {

    test('deletes global bridge handle, exposes frozen symbol API, posts ready/bye, and dedups backState', () => {
        const { sandbox, posted, windowListeners } = runBridgeScript();
        expect('sillybunnyHost' in sandbox).toBe(false);
        const host = sandbox[ANDROID_HOST_SYMBOL];
        expect(host).toBeDefined();
        expect(Object.isFrozen(host)).toBe(true);
        expect(posted).toEqual([{ t: 'ready', doc: 'ab'.repeat(16) }]);

        host.reportBackState(true);
        host.reportBackState(true);
        host.reportBackState(false);
        expect(posted.slice(1)).toEqual([
            { t: 'backState', canDismiss: true, doc: 'ab'.repeat(16) },
            { t: 'backState', canDismiss: false, doc: 'ab'.repeat(16) },
        ]);

        for (const fn of windowListeners.get('pagehide') ?? []) fn(new FakeEvent('pagehide'));
        expect(posted.at(-1)).toEqual({ t: 'bye', doc: 'ab'.repeat(16) });
    });

    test('does nothing in subframes', () => {
        const { sandbox, posted } = runBridgeScript({ isSubframe: true });
        expect(sandbox[ANDROID_HOST_SYMBOL]).toBeUndefined();
        expect(posted).toEqual([]);
    });

    test('dispatches native back requests and applies clamped host IME insets', () => {
        const { sandbox, posted, style, windowListeners, sendFromNative } = runBridgeScript();
        const host = sandbox[ANDROID_HOST_SYMBOL];

        // Without handler, reports handled=false.
        sendFromNative({ t: 'back' });
        expect(posted.at(-1)).toEqual({ t: 'backResult', handled: false, doc: 'ab'.repeat(16) });

        // With handler returning true, reports handled=true.
        const onBack = jest.fn(() => true);
        host.onBack(onBack);
        sendFromNative({ t: 'back' });
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(posted.at(-1)).toEqual({ t: 'backResult', handled: true, doc: 'ab'.repeat(16) });

        // Native IME inset updates CSS var, listeners, and CustomEvent.
        const received = [];
        const events = [];
        windowListeners.set(HOST_KEYBOARD_INSET_EVENT, [e => events.push(e.detail.insetPx)]);
        host.onKeyboardInset(px => received.push(px));

        sendFromNative({ t: 'imeInset', px: 288.4 });
        expect(style.getPropertyValue('--sb-keyboard-inset')).toBe('288px');
        expect(host.getKeyboardInset()).toBe(288);
        expect(received).toEqual([288]);
        expect(events).toEqual([288]);

        // Clamps negative and extreme values.
        sendFromNative({ t: 'imeInset', px: -20 });
        expect(style.getPropertyValue('--sb-keyboard-inset')).toBe('0px');
        expect(host.getKeyboardInset()).toBe(0);
    });

    test('re-handshakes on persisted pageshow (BFCache restore) with a new doc id and replayed state', () => {
        const { sandbox, posted, style, windowListeners, sendFromNative } = runBridgeScript({ uniqueDocs: true });
        const host = sandbox[ANDROID_HOST_SYMBOL];
        const firstDoc = 'ab'.repeat(16);
        const restoredDoc = 'ac'.repeat(16);

        host.reportBackState(true);
        host.reportThemeBar(true, '#1e1e1e', { color: '#2e2e32', foreground: '#ffffff' });
        sendFromNative({ t: 'imeInset', px: 280 });
        expect(host.getKeyboardInset()).toBe(280);

        const beforeNonPersisted = posted.length;
        for (const fn of windowListeners.get('pageshow') ?? []) fn(new FakeEvent('pageshow', { persisted: false }));
        expect(posted).toHaveLength(beforeNonPersisted);

        for (const fn of windowListeners.get('pagehide') ?? []) fn(new FakeEvent('pagehide'));
        expect(posted.at(-1)).toEqual({ t: 'bye', doc: firstDoc });

        const afterBye = posted.length;
        for (const fn of windowListeners.get('pageshow') ?? []) fn(new FakeEvent('pageshow', { persisted: true }));

        expect(host.getKeyboardInset()).toBe(0);
        expect(style.getPropertyValue('--sb-keyboard-inset')).toBe('0px');
        expect(posted.slice(afterBye)).toEqual([
            { t: 'ready', doc: restoredDoc },
            { t: 'backState', canDismiss: true, doc: restoredDoc },
            {
                t: 'themeBar',
                dark: true,
                color: '#1e1e1e',
                header: { color: '#2e2e32', foreground: '#ffffff' },
                doc: restoredDoc,
            },
        ]);

        const onBack = jest.fn(() => true);
        host.onBack(onBack);
        sendFromNative({ t: 'back' });
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(posted.at(-1)).toEqual({ t: 'backResult', handled: true, doc: restoredDoc });

        host.triggerHaptic('tap');
        expect(posted.at(-1)).toEqual({ t: 'haptic', kind: 'tap', doc: restoredDoc });

        const shares = [];
        host.onShare(payload => shares.push(payload));
        sendFromNative({ t: 'share', kind: 'text', text: 'restored share' });
        expect(shares).toEqual([{ kind: 'text', text: 'restored share' }]);
    });
});

describe('Frontend Back-gesture stack (sillybunny-android-bridge.js)', () => {
    function makeMockDoc({
        dialogs = [],
        popups = [],
        universalSearch = null,
        sidePanels = [],
        floatingDrawers = [],
        settingsPage = null,
        settingsSubpages = [],
        settingsListEditors = [],
        settingsSearchRow = null,
        settingsSearchToggle = null,
        settingsBackBtn = null,
        settingsCloseBtn = null,
        pageListEditors = [],
        openChatSearch = null,
        chatSearchToggle = null,
        inlineEditors = [],
        settingsEditorBackBtn = null,
        conversationChatBackBtn = null,
    } = {}) {
        const docListeners = new Map();
        const byId = new Map();
        if (universalSearch) byId.set('sb-universal-search', universalSearch);
        if (settingsPage) byId.set('sb-settings-page', settingsPage);
        if (settingsSearchRow) byId.set('sb-settings-search-row', settingsSearchRow);
        if (settingsSearchToggle) byId.set('sb-settings-search-toggle', settingsSearchToggle);
        if (settingsBackBtn) byId.set('sb-settings-back', settingsBackBtn);
        if (settingsCloseBtn) byId.set('sb-settings-close', settingsCloseBtn);

        if (settingsPage) {
            settingsPage.querySelectorAll = selector => {
                if (selector.includes('sb-subpage--open')) return settingsSubpages;
                if (selector.includes('sb-list-editor')) return settingsListEditors;
                if (selector.includes('#sb_character_editor_back')) return settingsEditorBackBtn ? [settingsEditorBackBtn] : [];
                return [];
            };
        }

        const doc = {
            defaultView: {
                Event: FakeEvent,
                KeyboardEvent: FakeEvent,
                getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
            },
            body: createFakeElement({ tagName: 'BODY' }),
            documentElement: createFakeElement({ tagName: 'HTML' }),
            getElementById: id => byId.get(id) ?? null,
            querySelector: selector => {
                if (selector === '.sb-bottom-chat-search-open') return openChatSearch;
                if (selector === '.sb-bottom-chat-search-toggle') return chatSearchToggle;
                if (selector.includes('.sb-conversation-header-back')) return conversationChatBackBtn;
                return null;
            },
            querySelectorAll: selector => {
                if (selector.startsWith('dialog[open]')) return dialogs;
                if (selector.includes('.sb-picker-sheet')) return popups;
                if (selector.includes('.sb-side-panel')) return sidePanels;
                if (selector.includes('.drawer-content.openDrawer')) return floatingDrawers;
                if (selector.includes('.sb-list-editor')) return pageListEditors;
                if (selector.includes('#curEditTextarea')) return inlineEditors;
                return [];
            },
            addEventListener: (type, fn) => {
                if (!docListeners.has(type)) docListeners.set(type, []);
                docListeners.get(type).push(fn);
            },
            removeEventListener: () => {},
            dispatchEvent: event => {
                for (const fn of docListeners.get(event.type) ?? []) fn(event);
                return !event.defaultPrevented;
            },
        };
        return doc;
    }

    test('returns false when no overlay or subview is open', () => {
        const doc = makeMockDoc();
        expect(hasBackTarget(doc)).toBe(false);
        expect(handleBackGesture(doc)).toBe(false);
    });

    test('Back closes the real Settings search row before the Settings page', () => {
        const settingsPage = createFakeElement({ id: 'sb-settings-page' });
        const toggle = createFakeElement({ tagName: 'BUTTON', onClick: () => searchRow.classList.remove('is-expanded') });
        const searchRow = createFakeElement({ id: 'sb-settings-search-row', classes: ['is-expanded'] });
        const doc = makeMockDoc({ settingsPage, settingsSearchRow: searchRow, settingsSearchToggle: toggle });

        expect(hasBackTarget(doc)).toBe(true);
        expect(handleBackGesture(doc)).toBe(true);
        expect(searchRow.classList.contains('is-expanded')).toBe(false);
    });

    test('dismisses overlays in exact single-surface priority order', () => {
        const calls = [];
        const popup = createFakeElement({ classes: ['sb-picker-sheet'] });
        popup.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
                calls.push('popup');
                popup.hidden = true;
            }
        });

        const dialog = createFakeElement({ tagName: 'DIALOG', attrs: { open: '' } });
        dialog.querySelectorAll = selector => (selector.includes('.sb-picker-sheet') ? [popup] : []);
        dialog.addEventListener('cancel', e => {
            e.preventDefault();
            calls.push('dialog');
            dialog.removeAttribute('open');
            dialog.hidden = true;
        });

        const universalSearch = createFakeElement({ id: 'sb-universal-search', classes: ['is-open'] });
        const sidePanelClose = createFakeElement({
            tagName: 'BUTTON',
            classes: ['sb-side-panel__close'],
            onClick: () => {
                calls.push('side-panel');
                sidePanel.hidden = true;
            },
        });
        const sidePanel = createFakeElement({ classes: ['sb-side-panel'] });
        sidePanel.querySelector = s => (s === '.sb-side-panel__close' ? sidePanelClose : null);

        const subpageBack = createFakeElement({
            tagName: 'BUTTON',
            classes: ['sb-subpage-back'],
            onClick: () => {
                calls.push('settings-subpage');
                subpage.classList.remove('sb-subpage--open');
                subpage.hidden = true;
            },
        });
        const subpage = createFakeElement({ classes: ['sb-subpage', 'sb-subpage--open'] });
        subpage.querySelector = s => (s === '.sb-subpage-back' ? subpageBack : null);

        const settingsEditorBackBtn = createFakeElement({
            id: 'sb_character_editor_back',
            tagName: 'BUTTON',
            onClick: () => {
                calls.push('settings-character-editor');
                settingsEditorBackBtn.hidden = true;
            },
        });
        const conversationChatBackBtn = createFakeElement({
            tagName: 'BUTTON',
            classes: ['sb-conversation-header-back'],
            onClick: () => {
                calls.push('conversation-chat');
                conversationChatBackBtn.hidden = true;
            },
        });
        const settingsBackBtn = createFakeElement({
            id: 'sb-settings-back',
            tagName: 'BUTTON',
            onClick: () => {
                calls.push('settings-mobile-content');
                settingsPage.classList.remove('sb-settings-page--content');
                settingsBackBtn.hidden = true;
            },
        });
        const settingsCloseBtn = createFakeElement({
            id: 'sb-settings-close',
            tagName: 'BUTTON',
            onClick: () => {
                calls.push('settings-page');
                settingsPage.hidden = true;
            },
        });
        const settingsPage = createFakeElement({
            id: 'sb-settings-page',
            classes: ['sb-settings-page--content'],
        });

        const doc = makeMockDoc({
            dialogs: [dialog],
            popups: [popup],
            universalSearch,
            sidePanels: [sidePanel],
            settingsPage,
            settingsSubpages: [subpage],
            settingsEditorBackBtn,
            settingsBackBtn,
            settingsCloseBtn,
            conversationChatBackBtn,
        });
        doc.addEventListener('keydown', e => {
            if (e.key === 'Escape' && universalSearch.classList.contains('is-open')) {
                calls.push('universal-search');
                universalSearch.classList.remove('is-open');
                universalSearch.hidden = true;
            }
        });

        // Step through one Back swipe per layer:
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('popup-layer');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('dialog');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('universal-search');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('side-panel');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('settings-subpage');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('settings-character-editor');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('settings-mobile-content');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('settings-page');
        expect(handleBackGesture(doc)).toBe(true);

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('conversation-chat');
        expect(handleBackGesture(doc)).toBe(true);

        expect(hasBackTarget(doc)).toBe(false);
        expect(handleBackGesture(doc)).toBe(false);
        expect(calls).toEqual([
            'popup',
            'dialog',
            'universal-search',
            'side-panel',
            'settings-subpage',
            'settings-character-editor',
            'settings-mobile-content',
            'settings-page',
            'conversation-chat',
        ]);
    });

    test('initAndroidHostBridge binds host callbacks and syncs state on dirty events', () => {
        const reportedStates = [];
        let registeredBack = null;
        let registeredInset = null;
        const insetUpdates = [];
        const popup = createFakeElement({ classes: ['sb-action-sheet'], hidden: true });
        popup.addEventListener('keydown', e => {
            if (e.key === 'Escape') popup.hidden = true;
        });
        const doc = makeMockDoc({ popups: [popup] });
        const win = {};
        const fakeHost = {
            reportBackState: val => reportedStates.push(val),
            onBack: fn => {
                registeredBack = fn;
                return () => { registeredBack = null; };
            },
            getKeyboardInset: () => 240,
            onKeyboardInset: fn => {
                registeredInset = fn;
                return () => { registeredInset = null; };
            },
        };

        const controller = initAndroidHostBridge({
            win,
            doc,
            host: fakeHost,
            onKeyboardInset: px => insetUpdates.push(px),
        });

        expect(win.SillyBunnyShell).toBeDefined();
        expect(reportedStates).toEqual([false]);
        expect(insetUpdates).toEqual([240]);

        popup.hidden = false;
        doc.dispatchEvent(new FakeEvent(BACK_STATE_DIRTY_EVENT));
        expect(reportedStates.at(-1)).toBe(true);

        expect(registeredBack()).toBe(true);
        expect(popup.hidden).toBe(true);
        expect(reportedStates.at(-1)).toBe(false);

        registeredInset(300);
        expect(insetUpdates).toEqual([240, 300]);

        controller.dispose();
        expect(registeredBack).toBeNull();
        expect(registeredInset).toBeNull();
    });

    describe('the notice before Back minimises the app', () => {
        const NOTICE = 'Go back again to minimise SillyBunny';

        /** A toast as the page sees it: an element that is in the document, on its way out, or held back. */
        function createToastr(observers) {
            const toasts = [];
            const change = () => observers.forEach(callback => callback());
            const info = jest.fn((message, title, options) => {
                const element = createFakeElement({ classes: ['toast'] });
                element.style = { display: '' };
                element.isConnected = true;
                const toast = [element];
                toasts.push({
                    toast,
                    message,
                    options,
                    leaves() {
                        element.classList.add('sb-toast-leaving');
                        change();
                        element.isConnected = false;
                        change();
                    },
                    makesRoom() {
                        element.classList.add('sb-toast-leaving');
                        change();
                    },
                    comesBack() {
                        element.classList.remove('sb-toast-leaving');
                        change();
                    },
                });
                return toast;
            });
            return { toasts, toastr: { info, clear: jest.fn() } };
        }

        function bootNotice({ withToastr = true, popups = [] } = {}) {
            const reported = [];
            let observers = [];
            let back = null;
            const doc = makeMockDoc({ popups });
            const { toasts, toastr } = createToastr({ forEach: callback => observers.forEach(callback) });
            const win = {
                ...(withToastr ? { toastr } : {}),
                MutationObserver: class {
                    constructor(callback) { this.callback = callback; }
                    observe() { if (!observers.includes(this.callback)) observers.push(this.callback); }
                    disconnect() { observers = observers.filter(callback => callback !== this.callback); }
                },
            };
            const controller = initAndroidHostBridge({
                win,
                doc,
                host: {
                    reportBackState: state => reported.push(state),
                    onBack: callback => {
                        back = callback;
                        return () => {};
                    },
                },
                getMinimiseNotice: () => NOTICE,
            });
            return { controller, doc, win, toasts, reported, pressBack: () => back(), countWatchers: () => observers.length };
        }

        test('takes the first Back, leaves the next one to Android, and arms again when the toast has left', () => {
            const { controller, win, toasts, reported, pressBack, countWatchers } = bootNotice();
            const watchers = countWatchers();
            expect(reported.at(-1)).toBe(true);

            expect(pressBack()).toBe(true);
            expect(toasts).toHaveLength(1);
            expect(toasts[0].message).toBe(NOTICE);
            // It shows at once and leaves by itself.
            expect(toasts[0].options).toEqual({ priority: 'high' });
            expect(reported.at(-1)).toBe(false);

            // Android sent this one before the new state reached it.
            expect(pressBack()).toBe(false);
            expect(toasts).toHaveLength(1);

            // toastr tells nobody when other code clears a toast, so only the element says that it is gone.
            toasts[0].leaves();
            expect(reported.at(-1)).toBe(true);
            expect(countWatchers()).toBe(watchers);
            expect(pressBack()).toBe(true);
            expect(toasts).toHaveLength(2);
            expect(win.SillyBunnyShell.hasBackTarget()).toBe(false);
            controller.dispose();
            expect(countWatchers()).toBe(0);
        });

        test('a newer toast that takes its place arms it again, until it is back on screen', () => {
            const { controller, toasts, reported, pressBack } = bootNotice();
            pressBack();
            toasts[0].makesRoom();
            expect(reported.at(-1)).toBe(true);
            toasts[0].comesBack();
            expect(reported.at(-1)).toBe(false);
            controller.dispose();
        });

        test('a surface that opens while the notice shows takes the next Back', () => {
            const popup = createFakeElement({ classes: ['sb-action-sheet'], hidden: true });
            popup.addEventListener('keydown', event => {
                if (event.key === 'Escape') popup.hidden = true;
            });
            const { controller, doc, reported, pressBack } = bootNotice({ popups: [popup] });
            pressBack();
            popup.hidden = false;
            doc.dispatchEvent(new FakeEvent(BACK_STATE_DIRTY_EVENT));
            expect(reported.at(-1)).toBe(true);
            expect(pressBack()).toBe(true);
            expect(popup.hidden).toBe(true);
            expect(reported.at(-1)).toBe(false);
            controller.dispose();
        });

        test('goes when the app goes to the background, and its late end does not touch a newer notice', () => {
            const { controller, doc, win, toasts, reported, pressBack } = bootNotice();
            pressBack();
            doc.visibilityState = 'hidden';
            doc.dispatchEvent(new FakeEvent('visibilitychange'));
            expect(win.toastr.clear).toHaveBeenCalledWith(toasts[0].toast, { force: true });
            expect(reported.at(-1)).toBe(true);

            doc.visibilityState = 'visible';
            doc.dispatchEvent(new FakeEvent('visibilitychange'));
            expect(pressBack()).toBe(true);
            expect(toasts).toHaveLength(2);
            toasts[0].leaves();
            expect(reported.at(-1)).toBe(false);
            expect(pressBack()).toBe(false);
            controller.dispose();
        });

        test('leaves Back to Android when no toast can be shown', () => {
            const { controller, pressBack } = bootNotice({ withToastr: false });
            expect(pressBack()).toBe(false);
            controller.dispose();
        });
    });

    test('resolves and dismisses active inline message editors below dialogs and popups', () => {
        const calls = [];
        const customDismiss = jest.fn(() => {
            calls.push('inline-custom');
            editor.hidden = true;
        });
        const editor = createFakeElement({ id: 'curEditTextarea', tagName: 'TEXTAREA', classes: ['edit_textarea'] });
        editor[INLINE_EDIT_BACK_DISMISS_SYMBOL] = customDismiss;

        const confirmDialog = createFakeElement({ tagName: 'DIALOG', attrs: { open: '' } });
        confirmDialog.addEventListener('cancel', e => {
            e.preventDefault();
            calls.push('dialog');
            confirmDialog.removeAttribute('open');
            confirmDialog.hidden = true;
        });

        const doc = makeMockDoc({ dialogs: [confirmDialog], inlineEditors: [editor] });

        // Confirmation dialog takes priority over the underlying inline editor.
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('dialog');
        expect(handleBackGesture(doc)).toBe(true);

        // Next Back swipe delegates to the inline editor's registered dismiss handler.
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('inline-message-edit');
        expect(handleBackGesture(doc)).toBe(true);
        expect(customDismiss).toHaveBeenCalledTimes(1);
        expect(hasBackTarget(doc)).toBe(false);
        expect(calls).toEqual(['dialog', 'inline-custom']);

        // Fallback when no custom handler is attached clicks the nearest cancel button.
        let fallbackCanceled = false;
        const cancelBtn = createFakeElement({
            tagName: 'DIV',
            classes: ['mes_edit_cancel'],
            onClick: () => { fallbackCanceled = true; },
        });
        const mes = createFakeElement({ classes: ['mes'] });
        mes.querySelector = s => (s.includes('.mes_edit_cancel') ? cancelBtn : null);
        const fallbackEditor = createFakeElement({ id: 'curEditTextarea', tagName: 'TEXTAREA', classes: ['edit_textarea'], parent: mes });
        const fallbackDoc = makeMockDoc({ inlineEditors: [fallbackEditor] });
        expect(handleBackGesture(fallbackDoc)).toBe(true);
        expect(fallbackCanceled).toBe(true);
    });
});

describe('Host IME insets across ViewportCoordinator and Toast placement', () => {
    afterEach(() => {
        resetDefaultViewportCoordinator();
    });

    test('ViewportCoordinator folds host keyboard inset into height without double-counting visualViewport', () => {
        const fakeWin = { innerWidth: 412, innerHeight: 915, visualViewport: { width: 412, height: 915, offsetTop: 0, offsetLeft: 0, scale: 1 } };
        const fakeDoc = { documentElement: { clientWidth: 412, clientHeight: 915, style: createStyleStore() } };

        // Baseline: zero host inset keeps height = 915.
        expect(readViewportSnapshot({ win: fakeWin, doc: fakeDoc })).toMatchObject({ height: 915, keyboardInset: 0 });

        // Constant-size Android WebView: visualViewport stays 915 while host IME inset = 300.
        setHostKeyboardInset(300, { doc: fakeDoc });
        expect(getHostKeyboardInset()).toBe(300);
        expect(fakeDoc.documentElement.style.getPropertyValue('--sb-keyboard-inset')).toBe('300px');
        expect(readViewportSnapshot({ win: fakeWin, doc: fakeDoc })).toMatchObject({ height: 615, keyboardInset: 300 });

        // If Chromium ALSO shrunk visualViewport.height to 615, height stays 615 (zero double-counting).
        fakeWin.visualViewport.height = 615;
        expect(readViewportSnapshot({ win: fakeWin, doc: fakeDoc })).toMatchObject({ height: 615, keyboardInset: 300 });

        // Resetting host inset to 0 restores full height.
        fakeWin.visualViewport.height = 915;
        setHostKeyboardInset(0, { doc: fakeDoc });
        expect(readViewportSnapshot({ win: fakeWin, doc: fakeDoc })).toMatchObject({ height: 915, keyboardInset: 0 });
    });

    test('setHostKeyboardInset dispatches host-ime event to ViewportCoordinator subscribers', () => {
        const frames = [];
        const coordinator = createViewportCoordinator({
            win: { innerWidth: 400, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} },
            doc: { documentElement: { clientWidth: 400, clientHeight: 800 } },
            visualViewport: { width: 400, height: 800, offsetTop: 0, offsetLeft: 0, scale: 1, addEventListener: () => {}, removeEventListener: () => {} },
            requestAnimationFrameRef: cb => { frames.push(cb); return frames.length; },
            cancelAnimationFrameRef: () => {},
        });
        const received = [];
        coordinator.subscribe((snapshot, meta) => {
            received.push({ height: snapshot.height, keyboardInset: snapshot.keyboardInset, hasHostIme: meta.types.has('host-ime') });
        }, { sources: ['visualViewport'] });

        setHostKeyboardInset(250, { doc: { documentElement: { style: createStyleStore() } } });
        coordinator.notifyHostKeyboardInset(250);
        expect(frames).toHaveLength(1);
        frames[0](0);
        expect(received).toEqual([{ height: 550, keyboardInset: 250, hasHostIme: true }]);
        coordinator.dispose();
    });

    test('toast keyboardInset honors host keyboard inset even when visualViewport stays full height', () => {
        const fullViewport = { height: 915, offsetTop: 0 };
        expect(toastKeyboardInset(fullViewport, 915, 0)).toBe(0);
        expect(toastKeyboardInset(fullViewport, 915, 280)).toBe(280);
        // Never double-counts when visualViewport already shrank.
        expect(toastKeyboardInset({ height: 635, offsetTop: 0 }, 915, 280)).toBe(280);
        // Works with setHostKeyboardInset default parameter too.
        setHostKeyboardInset(310, { doc: { documentElement: { style: createStyleStore() } } });
        expect(toastKeyboardInset(fullViewport, 915)).toBe(310);
        expect(subscribeViewport).toBeDefined();
    });

    test('initAndroidHostBridge merges onto win.SillyBunnyShell without clobbering or freezing existing methods', () => {
        const openTab = jest.fn();
        const win = { SillyBunnyShell: { openTab } };
        const doc = {
            defaultView: {},
            body: createFakeElement({ tagName: 'BODY' }),
            documentElement: createFakeElement({ tagName: 'HTML' }),
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            removeEventListener: () => {},
        };

        const controller = initAndroidHostBridge({ win, doc, host: null });
        expect(win.SillyBunnyShell.openTab).toBe(openTab);
        expect(typeof win.SillyBunnyShell.hasBackTarget).toBe('function');
        expect(typeof win.SillyBunnyShell.handleBackGesture).toBe('function');
        expect(Object.isExtensible(win.SillyBunnyShell)).toBe(true);
        // Must still allow sillybunny-tabs.js to attach further methods later.
        win.SillyBunnyShell.openGlobalSearch = () => {};
        expect(typeof win.SillyBunnyShell.openGlobalSearch).toBe('function');
        controller.dispose();
    });
});

describe('ThemeBar color/luminance sync and haptic bridge', () => {
    test('parseCssColorToRgb parses hex, rgb, rgba and skips transparent or invalid values', () => {
        expect(parseCssColorToRgb('#1E1E1E')).toEqual({ r: 30, g: 30, b: 30, hex: '#1e1e1e' });
        expect(parseCssColorToRgb('#fff')).toEqual({ r: 255, g: 255, b: 255, hex: '#ffffff' });
        expect(parseCssColorToRgb('rgba(255, 247, 238, 1)')).toEqual({ r: 255, g: 247, b: 238, hex: '#fff7ee' });
        expect(parseCssColorToRgb('rgba(0, 0, 0, 0)')).toBeNull();
        expect(parseCssColorToRgb('transparent')).toBeNull();
        expect(parseCssColorToRgb('#11223300')).toBeNull();
        expect(parseCssColorToRgb('not-a-color')).toBeNull();
    });

    test('resolveThemeBarState classifies dark vs light SillyBunny themes accurately', () => {
        const makeThemeDoc = blurTint => ({
            documentElement: { style: { getPropertyValue: prop => (prop === '--SmartThemeBlurTintColor' ? blurTint : '') } },
            defaultView: {},
        });
        expect(resolveThemeBarState(makeThemeDoc('rgba(30, 30, 30, 1)'))).toEqual({ dark: true, color: '#1e1e1e' });
        expect(resolveThemeBarState(makeThemeDoc('#fafafa'))).toEqual({ dark: false, color: '#fafafa' });
        expect(resolveThemeBarState(makeThemeDoc('rgba(255, 247, 238, 1)'))).toEqual({ dark: false, color: '#fff7ee' });
    });

    test('resolveThemeBarState adds the header bar colours of #top-bar, including relative colours that compute to color(srgb)', () => {
        const topBar = { id: 'top-bar' };
        const doc = {
            documentElement: { style: { getPropertyValue: prop => (prop === '--SmartThemeBlurTintColor' ? '#fafafa' : '') } },
            getElementById: id => (id === 'top-bar' ? topBar : null),
            defaultView: {
                getComputedStyle: element => (element === topBar
                    ? { backgroundColor: 'color(srgb 1 1 1)', color: 'rgb(30, 30, 30)' }
                    : { getPropertyValue: () => '' }),
            },
        };
        expect(resolveThemeBarState(doc)).toEqual({ dark: false, color: '#fafafa', header: { color: '#ffffff', foreground: '#1e1e1e' } });
        expect(parseCssColorToRgb('color(srgb 0.18 0.18 0.196)')).toEqual({ r: 46, g: 46, b: 50, hex: '#2e2e32' });
        expect(parseCssColorToRgb('color(srgb 0 0 0 / 0)')).toBeNull();
    });

    test('shell-bridge.js deduplicates reportThemeBar and allowlists triggerHaptic', () => {
        const { sandbox, posted } = runBridgeScript();
        const api = sandbox[ANDROID_HOST_SYMBOL];
        api.reportThemeBar(false, '#FAFAFA');
        api.reportThemeBar(false, '#fafafa');
        api.reportThemeBar(true, '#1e1e1e');
        api.reportThemeBar(true, 'invalid');
        api.triggerHaptic('tap');
        api.triggerHaptic('confirm');
        api.triggerHaptic('not-valid');

        api.reportThemeBar(true, '#1e1e1e', { color: '#2E2E32', foreground: '#FFFFFF' });
        api.reportThemeBar(true, '#1e1e1e', { color: '#2e2e32', foreground: '#ffffff' });
        api.reportThemeBar(true, '#1e1e1e', { color: '#2e2e32', foreground: 'white' });

        expect(posted.filter(m => m.t === 'themeBar').map(({ dark, color, header }) => ({ dark, color, header }))).toEqual([
            { dark: false, color: '#fafafa', header: undefined },
            { dark: true, color: '#1e1e1e', header: undefined },
            { dark: true, color: '#1e1e1e', header: { color: '#2e2e32', foreground: '#ffffff' } },
            { dark: true, color: '#1e1e1e', header: undefined },
        ]);
        expect(posted.filter(m => m.t === 'haptic').map(m => m.kind)).toEqual(['tap', 'confirm']);
    });
});

describe('Android ACTION_SEND share target bridge', () => {
    test('shell-bridge.js answers each folder request once, and reports the progress of a copy', async () => {
        const { sandbox, bridge, posted, sendFromNative, windowListeners } = runBridgeScript();
        const { folders } = sandbox[ANDROID_HOST_SYMBOL];
        const doc = 'ab'.repeat(16);

        const picked = folders.pick();
        expect(posted.at(-1)).toEqual({ t: 'pickFolder', doc });
        sendFromNative({ t: 'folder', state: 'picked', name: 'SillyTavern/data/default-user' });
        expect(await picked).toMatchObject({ state: 'picked', name: 'SillyTavern/data/default-user' });

        const progress = jest.fn();
        const copied = folders.copy('account', progress);
        expect(posted.at(-1)).toEqual({ t: 'copyFolder', part: 'account', doc });
        sendFromNative({ t: 'folder', state: 'copying', done: 3, total: 40 });
        sendFromNative({ t: 'folder', state: 'copied', path: '/data/copy' });
        expect(await copied).toMatchObject({ state: 'copied', path: '/data/copy' });
        sendFromNative({ t: 'folder', state: 'copying', done: 4, total: 40 });
        expect(progress.mock.calls).toEqual([[3, 40]]);

        const abandoned = folders.copy('extensions');
        folders.release();
        expect(posted.at(-1)).toEqual({ t: 'releaseFolder', doc });
        expect(await abandoned).toMatchObject({ state: 'cancelled' });

        // The app drops the request of a page that is hidden for good, and the browser may show that page again.
        const hidden = folders.pick();
        for (const fn of windowListeners.get('pagehide') ?? []) fn(new FakeEvent('pagehide'));
        expect(await hidden).toMatchObject({ state: 'cancelled' });

        const throwingProgress = folders.copy('account', () => { throw new Error('boom'); });
        sendFromNative({ t: 'folder', state: 'copying', done: 1, total: 2 });
        sendFromNative({ t: 'folder', state: 'copied', path: '/data/copy2' });
        expect(await throwingProgress).toMatchObject({ state: 'copied', path: '/data/copy2' });

        bridge.postMessage = () => { throw new Error('detached'); };
        expect(await folders.pick()).toMatchObject({ state: 'cancelled' });
    });

    test('shell-bridge.js buffers share payloads before onShare, validates MIME, and still caps non-share control messages', () => {
        const { sandbox, sendFromNative } = runBridgeScript();
        const api = sandbox[ANDROID_HOST_SYMBOL];
        const received = [];

        // Oversized non-share control message is still dropped.
        sendFromNative({ t: 'imeInset', px: 200, pad: 'x'.repeat(2000) });
        expect(api.getKeyboardInset()).toBe(0);

        // Disallowed MIME type is dropped.
        sendFromNative({
            t: 'share',
            kind: 'file',
            fileName: 'photo.jpg',
            mimeType: 'image/jpeg',
            base64: 'AAAA',
        });

        // Valid share delivered before onShare is buffered and flushed on subscribe.
        sendFromNative({
            t: 'share',
            kind: 'file',
            fileName: 'alice.png',
            mimeType: 'image/png',
            base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
        });
        const unsubscribe = api.onShare(payload => received.push(payload));
        expect(received).toHaveLength(1);
        expect(received[0]).toEqual({
            kind: 'file',
            fileName: 'alice.png',
            mimeType: 'image/png',
            base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
        });

        // Subsequent text share delivers live; unsubscribed listener stops receiving.
        sendFromNative({ t: 'share', kind: 'text', text: 'Hello from share sheet' });
        expect(received).toHaveLength(2);
        expect(received[1]).toEqual({ kind: 'text', text: 'Hello from share sheet' });
        unsubscribe();
        sendFromNative({ t: 'share', kind: 'text', text: 'Ignored after unsub' });
        expect(received).toHaveLength(2);
    });

    test('decodeShareFile decodes valid PNG/JSON base64 into File and rejects malformed payloads', async () => {
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const file = decodeShareFile({
            kind: 'file',
            fileName: 'card.png',
            mimeType: 'image/png',
            base64: Buffer.from(pngBytes).toString('base64'),
        });
        expect(file).toBeInstanceOf(File);
        expect(file.name).toBe('card.png');
        expect(file.type).toBe('image/png');
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(pngBytes);

        expect(decodeShareFile({ kind: 'file', fileName: 'x.jpg', mimeType: 'image/jpeg', base64: 'AA==' })).toBeNull();
        expect(decodeShareFile({ kind: 'file', fileName: '', mimeType: 'image/png', base64: 'AA==' })).toBeNull();
    });

    test('handleIncomingAndroidShare always requires explicit confirmation before importing a file or inserting text', async () => {
        const imported = [];
        const haptics = [];
        const payload = {
            kind: 'file',
            fileName: 'alice.json',
            mimeType: 'application/json',
            base64: Buffer.from('{"name":"Alice"}', 'utf8').toString('base64'),
        };

        // User declines -> zero imports, zero haptics.
        const declined = await handleIncomingAndroidShare(payload, {
            confirmShare: async () => false,
            importSharedFile: async file => imported.push(file),
            triggerHaptic: kind => { haptics.push(kind); return true; },
        });
        expect(declined).toBe(false);
        expect(imported).toHaveLength(0);
        expect(haptics).toHaveLength(0);

        // User confirms -> imports File and triggers confirm haptic.
        const accepted = await handleIncomingAndroidShare(payload, {
            confirmShare: async ({ title, message }) => {
                expect(title).toBe('Import Shared File');
                expect(message).toContain('alice.json');
                return true;
            },
            importSharedFile: async file => imported.push(file),
            triggerHaptic: kind => { haptics.push(kind); return true; },
        });
        expect(accepted).toBe(true);
        expect(imported).toHaveLength(1);
        expect(imported[0].name).toBe('alice.json');
        expect(imported[0].type).toBe('application/json');
        expect(haptics).toEqual(['confirm']);

        // Shared text inserts into #send_textarea with input event only after confirmation.
        const dispatched = [];
        let focused = false;
        const textarea = {
            value: 'Existing draft',
            dispatchEvent: evt => dispatched.push(evt.type),
            focus: () => { focused = true; },
        };
        const doc = { getElementById: id => (id === 'send_textarea' ? textarea : null) };
        const win = { Event: FakeEvent };

        const textDeclined = await handleIncomingAndroidShare({ kind: 'text', text: 'Appended note' }, {
            win,
            doc,
            confirmShare: async () => false,
            triggerHaptic: kind => { haptics.push(kind); return true; },
        });
        expect(textDeclined).toBe(false);
        expect(textarea.value).toBe('Existing draft');

        const textAccepted = await handleIncomingAndroidShare({ kind: 'text', text: 'Appended note' }, {
            win,
            doc,
            confirmShare: async () => true,
            triggerHaptic: kind => { haptics.push(kind); return true; },
        });
        expect(textAccepted).toBe(true);
        expect(textarea.value).toBe('Existing draft\nAppended note');
        expect(dispatched).toEqual(['input']);
        expect(focused).toBe(true);
        expect(haptics).toEqual(['confirm', 'confirm']);
    });

    test('initAndroidHostBridge subscribes to host.onShare and cleans up on dispose', async () => {
        const shareListeners = [];
        const host = {
            reportBackState: jest.fn(),
            reportThemeBar: jest.fn(),
            triggerHaptic: jest.fn(),
            onBack: () => () => {},
            onKeyboardInset: () => () => {},
            onShare: fn => {
                shareListeners.push(fn);
                return () => {
                    const idx = shareListeners.indexOf(fn);
                    if (idx >= 0) shareListeners.splice(idx, 1);
                };
            },
        };
        const received = [];
        const doc = {
            defaultView: {},
            body: createFakeElement({ tagName: 'BODY' }),
            documentElement: createFakeElement({ tagName: 'HTML' }),
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        const controller = initAndroidHostBridge({
            win: {},
            doc,
            host,
            onShare: payload => received.push(payload),
        });
        expect(shareListeners).toHaveLength(1);
        shareListeners[0]({ kind: 'text', text: 'Hi' });
        expect(received).toEqual([{ kind: 'text', text: 'Hi' }]);
        controller.dispose();
        expect(shareListeners).toHaveLength(0);
    });
});
