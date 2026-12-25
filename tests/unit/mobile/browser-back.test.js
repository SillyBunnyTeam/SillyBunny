import { describe, expect, jest, test } from '@jest/globals';

import {
    ANDROID_HOST_SYMBOL,
    BACK_STATE_DIRTY_EVENT,
    initAndroidHostBridge,
    resolveTopmostBackTarget,
} from '../../../public/scripts/sillybunny-android-bridge.js';
import { BACK_SENTINEL_KEY, createBrowserBackHost } from '../../../public/scripts/sillybunny-browser-back.js';

class FakeEvent {
    constructor(type, init = {}) {
        this.type = type;
        this.cancelable = Boolean(init.cancelable);
        this.key = init.key;
        this.ctrlKey = Boolean(init.ctrlKey);
        this.persisted = Boolean(init.persisted);
        this.defaultPrevented = false;
        this.target = init.target ?? null;
    }
    preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
    }
}

function createListenerStore() {
    const listeners = new Map();
    return {
        add(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        remove(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        emit(event) {
            for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
        },
        count(type) {
            return listeners.get(type)?.size ?? 0;
        },
    };
}

/** A history whose `back()` completes when the test says so, like the real one. */
function createFakeHistory(initialState = null) {
    const entries = [{ state: initialState }];
    const queued = [];
    let index = 0;
    return {
        get state() {
            return entries[index].state;
        },
        get length() {
            return entries.length;
        },
        get index() {
            return index;
        },
        pushState: jest.fn((state) => {
            entries.splice(index + 1);
            entries.push({ state });
            index += 1;
        }),
        back: jest.fn(() => {
            queued.push(-1);
        }),
        queued,
        move(delta) {
            index += delta;
        },
    };
}

function createFakeWindow({ coarse = true, closeWatcher = false, history = createFakeHistory() } = {}) {
    const store = createListenerStore();
    const frames = [];
    const timers = [];
    const watchers = [];

    class FakeCloseWatcher {
        constructor() {
            this.active = true;
            this.listeners = createListenerStore();
            this.destroy = jest.fn(() => {
                this.active = false;
            });
            watchers.push(this);
        }
        addEventListener(type, fn) {
            this.listeners.add(type, fn);
        }
        requestClose() {
            if (!this.active) return;
            this.active = false;
            this.listeners.emit(new FakeEvent('close'));
        }
    }

    const win = {
        matchMedia: query => ({ matches: coarse && query === '(pointer: coarse)' }),
        navigator: { maxTouchPoints: coarse ? 5 : 0 },
        history,
        addEventListener: store.add,
        removeEventListener: store.remove,
        requestAnimationFrame: fn => frames.push(fn),
        cancelAnimationFrame: () => {},
        setTimeout: fn => timers.push(fn),
        clearTimeout: () => {},
        KeyboardEvent: FakeEvent,
        Event: FakeEvent,
    };
    if (closeWatcher) {
        win.CloseWatcher = FakeCloseWatcher;
    }

    return {
        win,
        history,
        watchers,
        activeWatchers: () => watchers.filter(watcher => watcher.active),
        flushFrames() {
            const pending = frames.splice(0);
            for (const fn of pending) fn(0);
        },
        runTimers() {
            const pending = timers.splice(0);
            for (const fn of pending) fn();
        },
        /** Completes every `history.back()` that the page asked for. */
        completeHistoryBacks() {
            let done = 0;
            while (history.queued.length) {
                history.queued.shift();
                traverse(-1);
                done += 1;
            }
            return done;
        },
        /** The user presses Back or swipes back. */
        userBack() {
            traverse(-1);
        },
        userForward() {
            traverse(1);
        },
        emit: event => store.emit(event),
        listenerCount: type => store.count(type),
    };

    function traverse(delta) {
        const target = history.index + delta;
        if (target < 0 || target >= history.length) return;
        history.move(delta);
        store.emit(new FakeEvent('popstate'));
    }
}

function createFakeDialog({ open = true } = {}) {
    const attrs = new Set(open ? ['open'] : []);
    return {
        isConnected: true,
        hasAttribute: name => attrs.has(name),
        close() {
            attrs.delete('open');
        },
    };
}

function createDialogDoc(dialogs = []) {
    const store = createListenerStore();
    return {
        querySelectorAll: () => dialogs,
        addEventListener: (type, fn) => store.add(type, fn),
        removeEventListener: (type, fn) => store.remove(type, fn),
        emit: event => store.emit(event),
        listenerCount: type => store.count(type),
    };
}

function createHostPair({ closeWatcher, coarse = true, history = createFakeHistory(), dialogs = [] } = {}) {
    const env = createFakeWindow({ coarse, closeWatcher, history });
    const doc = createDialogDoc(dialogs);
    const requestSync = jest.fn();
    const host = createBrowserBackHost({ win: env.win, doc, requestSync });
    return { env, doc, host, requestSync };
}

describe('browser Back, CloseWatcher mechanism', () => {
    test('arms nothing at the root and exactly one watcher while a layer is open', () => {
        const { env, host } = createHostPair({ closeWatcher: true });

        host.reportBackState(false);
        expect(env.watchers).toHaveLength(0);

        host.reportBackState(true);
        host.reportBackState(true);
        host.reportBackState(true);
        expect(env.watchers).toHaveLength(1);
        expect(env.activeWatchers()).toHaveLength(1);

        host.reportBackState(false);
        expect(env.activeWatchers()).toHaveLength(0);
        expect(env.watchers[0].destroy).toHaveBeenCalledTimes(1);
    });

    test('one Back calls the handler once, and the next sync arms a new watcher only while a layer remains', () => {
        const { env, host } = createHostPair({ closeWatcher: true });
        const layers = ['settings', 'subpage'];
        const handler = jest.fn(() => {
            layers.pop();
            host.reportBackState(layers.length > 0);
        });
        host.onBack(handler);

        host.reportBackState(true);
        env.watchers[0].requestClose();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(env.activeWatchers()).toHaveLength(1);

        env.activeWatchers()[0].requestClose();
        expect(handler).toHaveBeenCalledTimes(2);
        expect(env.activeWatchers()).toHaveLength(0);
        expect(env.watchers).toHaveLength(2);
    });

    test('does nothing on a fine pointer, even where CloseWatcher exists', () => {
        const { env, host } = createHostPair({ closeWatcher: true, coarse: false });
        expect(host).toBeNull();
        expect(env.watchers).toHaveLength(0);
    });

    test('replaces the watcher when a modal dialog has opened since it was armed, and keeps it otherwise', () => {
        const dialogs = [];
        const { env, host } = createHostPair({ closeWatcher: true, dialogs });
        host.reportBackState(true);
        const first = env.watchers[0];

        host.reportBackState(true);
        expect(env.watchers).toHaveLength(1);

        dialogs.push(createFakeDialog());
        host.reportBackState(true);
        expect(first.destroy).toHaveBeenCalledTimes(1);
        expect(env.watchers).toHaveLength(2);
        expect(env.activeWatchers()).toEqual([env.watchers[1]]);

        host.reportBackState(true);
        expect(env.watchers).toHaveLength(2);
    });

    test('leaves the handler alone when Back has closed a dialog natively, and asks for a new sync', () => {
        const dialog = createFakeDialog();
        const { env, host, requestSync } = createHostPair({ closeWatcher: true, dialogs: [dialog] });
        const handler = jest.fn();
        host.onBack(handler);
        host.reportBackState(true);

        dialog.close();
        env.watchers[0].requestClose();

        expect(handler).not.toHaveBeenCalled();
        expect(requestSync).toHaveBeenCalledTimes(1);
        expect(env.activeWatchers()).toHaveLength(0);
        host.reportBackState(true);
        expect(env.activeWatchers()).toHaveLength(1);
    });

    test('an Escape keydown takes the watcher away so that Escape works as without one, and arms it again after the task', () => {
        const { env, doc, host, requestSync } = createHostPair({ closeWatcher: true });
        const handler = jest.fn();
        host.onBack(handler);
        requestSync.mockImplementation(() => host.reportBackState(true));
        host.reportBackState(true);
        const first = env.watchers[0];

        doc.emit(new FakeEvent('keydown', { key: 'Escape' }));
        expect(first.destroy).toHaveBeenCalledTimes(1);
        expect(env.activeWatchers()).toHaveLength(0);

        // A sync inside the task of the keydown must not arm it again, or the key press would reach it.
        host.reportBackState(true);
        expect(env.activeWatchers()).toHaveLength(0);

        env.runTimers();
        expect(requestSync).toHaveBeenCalledTimes(1);
        expect(env.activeWatchers()).toHaveLength(1);
        env.activeWatchers()[0].requestClose();
        expect(handler).toHaveBeenCalledTimes(1);
    });

    test('a key other than Escape leaves the watcher alone', () => {
        const { env, doc, host } = createHostPair({ closeWatcher: true });
        host.reportBackState(true);
        doc.emit(new FakeEvent('keydown', { key: 'Enter' }));
        expect(env.activeWatchers()).toHaveLength(1);
        expect(env.watchers).toHaveLength(1);
    });

    test('survives a constructor that throws and removes its listener on dispose', () => {
        const { env, doc, host } = createHostPair({ closeWatcher: true });
        expect(doc.listenerCount('keydown')).toBe(1);
        env.win.CloseWatcher = function ThrowingWatcher() {
            throw new Error('InvalidStateError');
        };
        expect(() => host.reportBackState(true)).not.toThrow();

        host.dispose();
        expect(doc.listenerCount('keydown')).toBe(0);
    });
});

describe('browser Back, history sentinel mechanism', () => {
    test('pushes no entry at the root and exactly one while layers are open', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        host.reportBackState(false);
        expect(env.history.length).toBe(1);

        host.reportBackState(true);
        host.reportBackState(true);
        host.reportBackState(true);
        expect(env.history.length).toBe(2);
        expect(env.history.state).toEqual({ [BACK_SENTINEL_KEY]: true });
        expect(env.history.pushState).toHaveBeenCalledTimes(1);
    });

    test('keeps the existing state object when it pushes the sentinel', () => {
        const history = createFakeHistory({ page: 'home' });
        const { host } = createHostPair({ closeWatcher: false, history });
        host.reportBackState(true);
        expect(history.state).toEqual({ page: 'home', [BACK_SENTINEL_KEY]: true });
    });

    test('a user Back runs the handler once and pushes the sentinel again on the next frame only while a layer remains', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        let layers = 2;
        const handler = jest.fn(() => {
            layers -= 1;
            host.reportBackState(layers > 0);
        });
        host.onBack(handler);
        host.reportBackState(true);

        env.userBack();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(env.history.length).toBe(2);
        expect(env.history.index).toBe(0);
        expect(env.history.pushState).toHaveBeenCalledTimes(1);

        env.flushFrames();
        expect(env.history.pushState).toHaveBeenCalledTimes(2);
        expect(env.history.index).toBe(1);

        env.userBack();
        expect(handler).toHaveBeenCalledTimes(2);
        env.flushFrames();
        expect(env.history.pushState).toHaveBeenCalledTimes(2);
        expect(env.history.index).toBe(0);
        expect(env.history.back).not.toHaveBeenCalled();
    });

    test('removes the sentinel with history.back() when the layer closes another way, and ignores that popstate', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        const handler = jest.fn();
        host.onBack(handler);
        host.reportBackState(true);

        host.reportBackState(false);
        expect(env.history.back).toHaveBeenCalledTimes(1);

        expect(env.completeHistoryBacks()).toBe(1);
        expect(handler).not.toHaveBeenCalled();
        expect(env.history.index).toBe(0);

        host.reportBackState(true);
        expect(env.history.index).toBe(1);
        env.userBack();
        expect(handler).toHaveBeenCalledTimes(1);
    });

    test('a layer that opens again before the removal finished gets one sentinel, never two', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        host.reportBackState(true);
        host.reportBackState(false);
        host.reportBackState(true);
        expect(env.history.back).toHaveBeenCalledTimes(1);
        expect(env.history.pushState).toHaveBeenCalledTimes(1);

        env.completeHistoryBacks();
        expect(env.history.pushState).toHaveBeenCalledTimes(2);
        expect(env.history.length).toBe(2);
        expect(env.history.index).toBe(1);
        expect(env.history.state[BACK_SENTINEL_KEY]).toBe(true);
    });

    test('a reload that keeps the sentinel pushes no second one, and removes it when no layer is open', () => {
        const history = createFakeHistory();
        history.pushState({ [BACK_SENTINEL_KEY]: true }, '');
        history.pushState.mockClear();

        const open = createHostPair({ closeWatcher: false, history });
        open.host.reportBackState(true);
        expect(history.pushState).not.toHaveBeenCalled();
        expect(history.length).toBe(2);

        const closed = createHostPair({ closeWatcher: false, history });
        closed.host.reportBackState(false);
        expect(history.back).toHaveBeenCalledTimes(1);
    });

    test('a page restored from the back-forward cache pushes the sentinel that its layer needs', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        host.reportBackState(true);
        env.history.move(-1);
        expect(env.history.state).toBeNull();

        env.emit(new FakeEvent('pageshow', { persisted: false }));
        expect(env.history.pushState).toHaveBeenCalledTimes(1);

        env.emit(new FakeEvent('pageshow', { persisted: true }));
        expect(env.history.pushState).toHaveBeenCalledTimes(2);
        expect(env.history.index).toBe(1);
    });

    test('Forward onto a sentinel with no layer open pops it again', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        const handler = jest.fn();
        host.onBack(handler);
        host.reportBackState(true);
        host.reportBackState(false);
        env.completeHistoryBacks();

        env.userForward();
        expect(handler).not.toHaveBeenCalled();
        expect(env.history.back).toHaveBeenCalledTimes(2);
    });

    test('frees the ignore flag when no popstate follows history.back()', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        const handler = jest.fn();
        host.onBack(handler);
        host.reportBackState(true);
        host.reportBackState(false);

        env.runTimers();
        host.reportBackState(true);
        expect(env.history.pushState).toHaveBeenCalledTimes(1);
        expect(env.history.length).toBe(2);
    });

    test('survives a pushState that throws', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        env.history.pushState.mockImplementation(() => {
            throw new Error('SecurityError');
        });
        expect(() => host.reportBackState(true)).not.toThrow();
    });

    test('uses no sentinel on a fine pointer, and no mechanism without history or CloseWatcher', () => {
        const fine = createHostPair({ closeWatcher: false, coarse: false });
        expect(fine.host).toBeNull();

        const env = createFakeWindow({ closeWatcher: false });
        delete env.win.history;
        expect(createBrowserBackHost({ win: env.win, doc: createDialogDoc(), requestSync: () => {} })).toBeNull();
    });

    test('dispose removes its listeners', () => {
        const { env, host } = createHostPair({ closeWatcher: false });
        expect(env.listenerCount('popstate')).toBe(1);
        host.dispose();
        expect(env.listenerCount('popstate')).toBe(0);
        expect(env.listenerCount('pageshow')).toBe(0);
    });
});

function createFakeElement({
    tagName = 'DIV',
    id = '',
    classes = [],
    attrs = {},
    hidden = false,
    parent = null,
    rect = { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
    onClick = null,
    opacity = '1',
} = {}) {
    const classSet = new Set(classes);
    const attrMap = new Map(Object.entries(attrs));
    const listeners = createListenerStore();
    const children = [];
    const el = {
        nodeType: 1,
        tagName,
        id,
        hidden,
        inert: false,
        isContentEditable: false,
        isConnected: true,
        parentElement: parent,
        opacity,
        classList: {
            contains: name => classSet.has(name),
            add: name => classSet.add(name),
            remove: name => classSet.delete(name),
        },
        hasAttribute: name => attrMap.has(name),
        getAttribute: name => attrMap.get(name) ?? null,
        removeAttribute: name => attrMap.delete(name),
        addEventListener: listeners.add,
        dispatchEvent(event) {
            event.target = el;
            listeners.emit(event);
            return !event.defaultPrevented;
        },
        click() {
            onClick?.(el);
        },
        closest(selector) {
            const parts = selector.split(',').map(part => part.trim());
            for (let current = el; current; current = current.parentElement) {
                for (const part of parts) {
                    if (part === '[hidden]' && current.hidden) return current;
                    if (part === '[inert]' && current.inert) return current;
                }
            }
            return null;
        },
        contains: other => {
            for (let current = other; current; current = current.parentElement) {
                if (current === el) return true;
            }
            return false;
        },
        getClientRects: () => (el.hidden ? [] : [rect]),
        getBoundingClientRect: () => rect,
        querySelector: () => null,
        querySelectorAll: () => [],
        children,
    };
    return el;
}

function withChildren(parent, byClass) {
    parent.querySelector = selector => {
        for (const [name, child] of Object.entries(byClass)) {
            if (selector.split(',').some(part => part.trim() === name)) return child;
        }
        return null;
    };
    for (const child of Object.values(byClass)) child.parentElement = parent;
    return parent;
}

function createBackDoc({
    popups = [],
    dialogs = [],
    floatingWindows = [],
    universalSearch = null,
    sidePanels = [],
    floatingDrawers = [],
    hitTarget,
} = {}) {
    const store = createListenerStore();
    const counters = { scans: 0 };
    const byId = new Map();
    if (universalSearch) byId.set('sb-universal-search', universalSearch);
    const doc = {
        defaultView: {
            Event: FakeEvent,
            KeyboardEvent: FakeEvent,
            innerWidth: 400,
            innerHeight: 800,
            getComputedStyle: element => ({ display: 'block', visibility: 'visible', opacity: element.opacity ?? '1' }),
        },
        body: createFakeElement({ tagName: 'BODY' }),
        documentElement: createFakeElement({ tagName: 'HTML' }),
        getElementById: id => byId.get(id) ?? null,
        querySelector: () => null,
        querySelectorAll: selector => {
            counters.scans += 1;
            if (selector.startsWith('dialog[open]')) return dialogs;
            if (selector.includes('.sb-picker-sheet')) return popups;
            if (selector.includes('.draggable')) return floatingWindows;
            if (selector.includes('.sb-side-panel')) return sidePanels;
            if (selector.includes('.drawer-content.openDrawer')) return floatingDrawers;
            return [];
        },
        addEventListener: (type, fn) => store.add(type, fn),
        removeEventListener: (type, fn) => store.remove(type, fn),
        emit: event => store.emit(event),
        listenerCount: type => store.count(type),
        counters,
        byId,
    };
    if (hitTarget) doc.elementFromPoint = hitTarget;
    return doc;
}

function createFloatingWindow({ classes = ['draggable'], closeSelector = '.dragClose', onClose, opacity = '1' } = {}) {
    const closeControl = createFakeElement({ classes: ['dragClose'], onClick: onClose });
    const windowElement = withChildren(createFakeElement({ classes, opacity }), { [closeSelector]: closeControl });
    // The close control query in the bridge is one selector list.
    windowElement.querySelector = selector => (selector.includes('.dragClose') ? closeControl : null);
    return { windowElement, closeControl };
}

async function settleDynamicImport() {
    await import('../../../public/scripts/sillybunny-browser-back.js');
    for (let i = 0; i < 5; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
    }
}

describe('Back state wiring in initAndroidHostBridge', () => {
    function boot({ coarse = true, closeWatcher = true, host = null, doc = createBackDoc() } = {}) {
        const env = createFakeWindow({ coarse, closeWatcher, history: createFakeHistory() });
        const observers = [];
        env.win.MutationObserver = class FakeObserver {
            constructor(callback) {
                this.callback = callback;
                this.target = null;
                this.config = null;
                observers.push(this);
            }
            observe(target, config) {
                this.target = target;
                this.config = config;
            }
            disconnect() {}
        };
        doc.defaultView = { ...doc.defaultView, ...env.win };
        const controller = initAndroidHostBridge({ win: env.win, doc, host });
        return { env, doc, controller, observers };
    }

    test('a touch browser with CloseWatcher arms one watcher while a layer is open and none at the root', async () => {
        const popup = createFakeElement({ classes: ['sb-picker-sheet'] });
        popup.addEventListener('keydown', event => {
            if (event.key === 'Escape') popup.hidden = true;
        });
        popup.hidden = true;
        const doc = createBackDoc({ popups: [popup] });
        const { env, controller } = boot({ doc });
        await settleDynamicImport();

        expect(env.watchers).toHaveLength(0);

        popup.hidden = false;
        doc.emit(new FakeEvent(BACK_STATE_DIRTY_EVENT));
        expect(env.activeWatchers()).toHaveLength(1);

        env.activeWatchers()[0].requestClose();
        expect(popup.hidden).toBe(true);
        expect(env.activeWatchers()).toHaveLength(0);
        controller.dispose();
    });

    test('a touch browser without CloseWatcher pushes the sentinel for an open layer and one Back closes one layer', async () => {
        const first = createFakeElement({ classes: ['sb-picker-sheet'] });
        const second = createFakeElement({ classes: ['sb-picker-sheet'] });
        for (const popup of [first, second]) {
            popup.addEventListener('keydown', event => {
                if (event.key === 'Escape') popup.hidden = true;
            });
        }
        const doc = createBackDoc({ popups: [first, second] });
        const { env, controller } = boot({ closeWatcher: false, doc });
        await settleDynamicImport();

        expect(env.history.length).toBe(2);
        expect(env.history.state[BACK_SENTINEL_KEY]).toBe(true);

        env.userBack();
        expect(second.hidden).toBe(true);
        expect(first.hidden).toBe(false);
        env.flushFrames();
        expect(env.history.index).toBe(1);

        env.userBack();
        expect(first.hidden).toBe(true);
        env.flushFrames();
        expect(env.history.index).toBe(0);
        expect(env.history.length).toBe(2);
        expect(env.history.back).not.toHaveBeenCalled();
        controller.dispose();
    });

    test('a fine pointer installs no listener, observer or mechanism', async () => {
        const doc = createBackDoc();
        const { env, observers, controller } = boot({ coarse: false, doc });
        await settleDynamicImport();

        expect(observers).toHaveLength(0);
        expect(doc.listenerCount('click')).toBe(0);
        expect(env.listenerCount('popstate')).toBe(0);
        expect(env.watchers).toHaveLength(0);
        controller.dispose();
    });

    test('a native host keeps the browser mechanism out', async () => {
        const popup = createFakeElement({ classes: ['sb-picker-sheet'] });
        const doc = createBackDoc({ popups: [popup] });
        const reported = [];
        const host = { reportBackState: value => reported.push(value), onBack: () => () => {} };
        const { env, controller } = boot({ host, doc });
        await settleDynamicImport();

        expect(reported).toEqual([true]);
        expect(env.watchers).toHaveLength(0);
        expect(env.history.pushState).not.toHaveBeenCalled();
        expect(env.listenerCount('popstate')).toBe(0);
        controller.dispose();
    });

    test('a native host found on the window under the symbol also keeps it out', async () => {
        const env = createFakeWindow({ closeWatcher: true });
        const reported = [];
        env.win[ANDROID_HOST_SYMBOL] = { reportBackState: value => reported.push(value) };
        const doc = createBackDoc({ popups: [createFakeElement({ classes: ['sb-picker-sheet'] })] });
        const controller = initAndroidHostBridge({ win: env.win, doc });
        await settleDynamicImport();
        expect(env.watchers).toHaveLength(0);
        expect(reported).toEqual([true]);
        controller.dispose();
    });

    test('dispose before the module loads installs nothing', async () => {
        const doc = createBackDoc({ popups: [createFakeElement({ classes: ['sb-picker-sheet'] })] });
        const { env, controller } = boot({ doc });
        controller.dispose();
        await settleDynamicImport();
        expect(env.watchers).toHaveLength(0);
        expect(doc.listenerCount('click')).toBe(0);
    });

    test('the explicit dirty event syncs at once, and the other signals wait for the next frame', async () => {
        const popup = createFakeElement({ classes: ['sb-picker-sheet'], hidden: true });
        const doc = createBackDoc({ popups: [popup] });
        const reported = [];
        const host = { reportBackState: value => reported.push(value), onBack: () => () => {} };
        const { env, controller } = boot({ host, doc });
        expect(reported).toEqual([false]);

        popup.hidden = false;
        doc.emit(new FakeEvent('click'));
        expect(reported).toEqual([false]);
        env.flushFrames();
        expect(reported).toEqual([false, true]);

        popup.hidden = true;
        doc.emit(new FakeEvent(BACK_STATE_DIRTY_EVENT));
        expect(reported.at(-1)).toBe(false);
        expect(reported).toHaveLength(3);
        controller.dispose();
    });

    describe('keydown filter', () => {
        const textarea = () => createFakeElement({ tagName: 'TEXTAREA' });

        function bootWithScanCounter() {
            const doc = createBackDoc();
            const host = { reportBackState: () => {}, onBack: () => () => {} };
            const context = boot({ host, doc });
            doc.counters.scans = 0;
            return { ...context, doc };
        }

        test('typing in a text field never scans', () => {
            const { env, doc, controller } = bootWithScanCounter();
            for (const key of ['a', 'Z', ' ', 'Backspace', 'ArrowLeft', '/', '{']) {
                doc.emit(new FakeEvent('keydown', { key, target: textarea() }));
            }
            env.flushFrames();
            expect(doc.counters.scans).toBe(0);
            controller.dispose();
        });

        test.each([
            ['Escape', {}],
            ['Enter', {}],
            ['Tab', {}],
            ['ArrowUp', {}],
            ['F9', {}],
            ['f', { ctrlKey: true }],
        ])('%s in a text field still scans', (key, extra) => {
            const { env, doc, controller } = bootWithScanCounter();
            doc.emit(new FakeEvent('keydown', { key, target: textarea(), ...extra }));
            env.flushFrames();
            expect(doc.counters.scans).toBeGreaterThan(0);
            controller.dispose();
        });

        test('a key outside a text field scans', () => {
            const { env, doc, controller } = bootWithScanCounter();
            doc.emit(new FakeEvent('keydown', { key: 'a', target: createFakeElement({ tagName: 'BUTTON' }) }));
            env.flushFrames();
            expect(doc.counters.scans).toBeGreaterThan(0);
            controller.dispose();
        });
    });

    describe('observers', () => {
        function bootWithObservers() {
            const holder = createFakeElement({ id: 'top-settings-holder' });
            const movingDivs = createFakeElement({ id: 'movingDivs' });
            const doc = createBackDoc();
            doc.byId.set('top-settings-holder', holder);
            doc.byId.set('movingDivs', movingDivs);
            const host = { reportBackState: () => {}, onBack: () => () => {} };
            const context = boot({ host, doc });
            doc.counters.scans = 0;
            return { ...context, holder, movingDivs };
        }

        test('#movingDivs is watched for added and removed windows', () => {
            const { observers, movingDivs, controller } = bootWithObservers();
            const watcher = observers.find(observer => observer.target === movingDivs);
            expect(watcher?.config).toEqual({ childList: true });
            controller.dispose();
        });

        test('the drawer observer scans only when a drawer class that decides the open state changes', () => {
            const { env, observers, holder, doc, controller } = bootWithObservers();
            const observer = observers.find(candidate => candidate.target === holder);
            expect(observer.config).toMatchObject({ attributes: true, attributeFilter: ['class'], attributeOldValue: true, subtree: true });

            const drawer = createFakeElement({ classes: ['drawer-content', 'openDrawer'] });
            const icon = createFakeElement({ classes: ['drawer-icon', 'interactable'] });

            observer.callback([{ target: icon, oldValue: 'drawer-icon' }]);
            observer.callback([{ target: drawer, oldValue: 'drawer-content openDrawer' }]);
            env.flushFrames();
            expect(doc.counters.scans).toBe(0);

            observer.callback([{ target: drawer, oldValue: 'drawer-content' }]);
            env.flushFrames();
            expect(doc.counters.scans).toBeGreaterThan(0);
            controller.dispose();
        });

        test('closing a drawer is noticed', () => {
            const { env, observers, holder, doc, controller } = bootWithObservers();
            const observer = observers.find(candidate => candidate.target === holder);
            const drawer = createFakeElement({ classes: ['drawer-content'] });
            observer.callback([{ target: drawer, oldValue: 'drawer-content openDrawer' }]);
            env.flushFrames();
            expect(doc.counters.scans).toBeGreaterThan(0);
            controller.dispose();
        });
    });
});

describe('floating windows in the Back order', () => {
    test('a visible window with a close control is a target, and Back clicks the control', () => {
        const closed = jest.fn();
        const { windowElement } = createFloatingWindow({ onClose: closed });
        const doc = createBackDoc({ floatingWindows: [windowElement] });

        const target = resolveTopmostBackTarget(doc);
        expect(target?.kind).toBe('floating-window');
        expect(target.element).toBe(windowElement);
        expect(target.dismiss()).toBe(true);
        expect(closed).toHaveBeenCalledTimes(1);
    });

    test('a window with no close control is not a target', () => {
        const windowElement = createFakeElement({ classes: ['draggable'] });
        const doc = createBackDoc({ floatingWindows: [windowElement] });
        expect(resolveTopmostBackTarget(doc)).toBeNull();
    });

    test('a window that fades in from opacity 0 counts', () => {
        const { windowElement } = createFloatingWindow({ opacity: '0' });
        const doc = createBackDoc({ floatingWindows: [windowElement] });
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('floating-window');
    });

    test('a hidden window is not a target', () => {
        const { windowElement } = createFloatingWindow();
        windowElement.hidden = true;
        const doc = createBackDoc({ floatingWindows: [windowElement] });
        expect(resolveTopmostBackTarget(doc)).toBeNull();
    });

    test('the selector leaves out the Quick Reply popout and anything that is not a direct child of body or #movingDivs', () => {
        const calls = [];
        const doc = createBackDoc();
        const original = doc.querySelectorAll;
        doc.querySelectorAll = selector => {
            calls.push(selector);
            return original(selector);
        };
        resolveTopmostBackTarget(doc);
        const selector = calls.find(candidate => candidate.includes('.draggable'));
        expect(selector).toBe('body > .draggable:not(.qr--popout), #movingDivs > .draggable:not(.qr--popout)');
    });

    test('a window with the group member close control is a target', () => {
        const closeControl = createFakeElement({ id: 'groupMemberListPopoutClose', onClick: jest.fn() });
        const windowElement = createFakeElement({ classes: ['draggable'] });
        windowElement.querySelector = selector => (selector.includes('#groupMemberListPopoutClose') ? closeControl : null);
        const doc = createBackDoc({ floatingWindows: [windowElement] });
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('floating-window');
    });

    test('the order is popup layer, dialog, floating window, then Universal Search, side panel and drawer', () => {
        const order = [];
        const { windowElement } = createFloatingWindow({ onClose: () => {
            order.push('window');
            windowElement.hidden = true;
        } });
        const popup = createFakeElement({ classes: ['sb-picker-sheet'] });
        popup.addEventListener('keydown', () => {
            order.push('popup');
            popup.hidden = true;
        });
        const dialog = createFakeElement({ tagName: 'DIALOG', attrs: { open: '' } });
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            order.push('dialog');
            dialog.hidden = true;
        });
        const universalSearch = createFakeElement({ id: 'sb-universal-search', classes: ['is-open'] });
        const sidePanel = createFakeElement({ classes: ['sb-side-panel'] });
        const drawer = createFakeElement({ classes: ['drawer-content', 'openDrawer'] });
        const doc = createBackDoc({
            popups: [popup],
            dialogs: [dialog],
            floatingWindows: [windowElement],
            universalSearch,
            sidePanels: [sidePanel],
            floatingDrawers: [drawer],
        });

        const kinds = [];
        for (let i = 0; i < 3; i += 1) {
            const target = resolveTopmostBackTarget(doc);
            kinds.push(target.kind);
            target.dismiss();
        }
        expect(kinds).toEqual(['popup-layer', 'dialog', 'floating-window']);
        expect(order).toEqual(['popup', 'dialog', 'window']);
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('universal-search');
        universalSearch.classList.remove('is-open');
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('side-panel');
        sidePanel.hidden = true;
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('floating-drawer');
    });

    test('a window that a page covers gives way to the page, and comes back when the page closes', () => {
        const { windowElement } = createFloatingWindow();
        const cover = createFakeElement({ classes: ['sb-side-panel'] });
        let hit = cover;
        const doc = createBackDoc({
            floatingWindows: [windowElement],
            sidePanels: [cover],
            hitTarget: () => hit,
        });

        expect(resolveTopmostBackTarget(doc)?.kind).toBe('side-panel');

        cover.hidden = true;
        hit = windowElement;
        expect(resolveTopmostBackTarget(doc)?.kind).toBe('floating-window');
    });

    test('the topmost of two windows is the one that answers the hit test', () => {
        const lower = createFloatingWindow().windowElement;
        const upper = createFloatingWindow().windowElement;
        const doc = createBackDoc({
            floatingWindows: [upper, lower],
            hitTarget: () => upper,
        });
        expect(resolveTopmostBackTarget(doc)?.element).toBe(upper);
    });
});
