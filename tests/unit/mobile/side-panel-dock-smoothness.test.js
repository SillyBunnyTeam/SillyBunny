import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readPublic = relPath => readFileSync(path.join(repoRoot, 'public', relPath), 'utf8');

// Seed minimal localStorage so i18n module load stays quiet in Node Jest.
if (!global.localStorage) {
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

// i18n.js creates its MutationObserver while the module loads, and Node has none.
if (!global.MutationObserver) {
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}
const mockPowerUser = {
    stscript: {
        autocomplete: {
            state: 1,
            showInAllMacroFields: false,
        },
    },
    experimental_macro_engine: false,
};

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: mockPowerUser,
    registerDebugFunction: jest.fn(),
    fuzzySearchCharacters: jest.fn(() => []),
    fuzzySearchGroups: jest.fn(() => []),
    loadMovingUIState: jest.fn(),
    playMessageSound: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    updateSecretDisplay: jest.fn(),
}));

const {
    resolveCssLengthPx,
    shouldIgnoreLayoutResizeEntries,
} = await import('../../../public/scripts/sillybunny-editor/side-panel.js');

const {
    createOffscreenMessageTracker,
    OFFSCREEN_MESSAGE_SIZED_CLASS,
} = await import('../../../public/scripts/chat-render-lifecycle/message-dom.js');

const originalGlobals = {
    document: global.document,
    window: global.window,
    HTMLElement: global.HTMLElement,
    Element: global.Element,
    MutationObserver: global.MutationObserver,
    localStorage: global.localStorage,
    fetch: global.fetch,
    scheduler: global.scheduler,
    $: global.$,
};

afterEach(() => {
    jest.clearAllMocks();
    mockPowerUser.stscript.autocomplete.state = 1;
    mockPowerUser.stscript.autocomplete.showInAllMacroFields = false;
    global.document = originalGlobals.document;
    global.window = originalGlobals.window;
    global.HTMLElement = originalGlobals.HTMLElement;
    global.Element = originalGlobals.Element;
    global.MutationObserver = originalGlobals.MutationObserver;
    global.localStorage = originalGlobals.localStorage;
    global.fetch = originalGlobals.fetch;
    global.scheduler = originalGlobals.scheduler;
    global.$ = originalGlobals.$;
});

describe('side-panel dock smoothness & offscreen content-visibility protection', () => {
    test('resolveCssLengthPx evaluates units, calc/min/max/clamp, and var() without DOM probe appends', () => {
        const customProps = new Map([
            ['--sheldWidth', 'min(62vw, 900px)'],
            ['--sb-gutter', '2rem'],
        ]);
        const metrics = {
            viewportWidth: 1440,
            viewportHeight: 900,
            rootFontSize: 16,
            readVar: name => customProps.get(name) ?? '',
        };

        expect(resolveCssLengthPx('480px', metrics)).toBe(480);
        expect(resolveCssLengthPx('50vw', metrics)).toBe(720);
        expect(resolveCssLengthPx('50%', metrics)).toBe(720);
        expect(resolveCssLengthPx('2.5rem', metrics)).toBe(40);
        expect(resolveCssLengthPx('calc(100vw - 4rem)', metrics)).toBe(1376);
        expect(resolveCssLengthPx('var(--sheldWidth)', metrics)).toBeCloseTo(892.8, 3);
        expect(resolveCssLengthPx('clamp(320px, var(--sb-gutter) + 400px, 600px)', metrics)).toBe(432);
        expect(resolveCssLengthPx('max(300px, min(50vw, 600px))', metrics)).toBe(600);

        const source = readPublic('scripts/sillybunny-editor/side-panel.js');
        expect(source).not.toMatch(/documentElement\.append\(/);
    });

    test('shouldIgnoreLayoutResizeEntries suppresses ResizeObserver ticks during dock transition and composer-only docked resizes', () => {
        const chatShell = {
            attributes: new Set(['data-sb-dock-moving']),
            hasAttribute(name) { return this.attributes.has(name); },
        };
        const composer = { id: 'form_sheld' };
        const bodyClasses = new Set(['sb-has-docked-panel']);
        const body = { classList: { contains: name => bodyClasses.has(name) } };

        // While #sheld[data-sb-dock-moving] is active, ignore #sheld RO ticks.
        expect(shouldIgnoreLayoutResizeEntries([{ target: chatShell }], { chatShell, body })).toBe(true);

        // Once settled, #sheld resize triggers layout, while #form_sheld-only resize is ignored in docked mode.
        chatShell.attributes.delete('data-sb-dock-moving');
        expect(shouldIgnoreLayoutResizeEntries([{ target: chatShell }], { chatShell, body })).toBe(false);
        expect(shouldIgnoreLayoutResizeEntries([{ target: composer }], { chatShell, body })).toBe(true);

        // In sheet mode, #form_sheld resize must NOT be ignored.
        bodyClasses.add('sb-has-side-panel-sheet');
        expect(shouldIgnoreLayoutResizeEntries([{ target: composer }], { chatShell, body })).toBe(false);
    });

    test('offscreen-messages pauses .sb-mes-sized invalidation during data-sb-dock-moving and flushes once after transitionend', () => {
        const listeners = new Map();
        const attrs = new Set();
        const transitionHost = {
            hasAttribute: name => attrs.has(name),
            addEventListener: (type, fn) => {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
            },
            removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
            dispatch(type, event) {
                for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
            },
        };

        let containerWidth = 800;
        const sizedClasses = new Set(['mes', OFFSCREEN_MESSAGE_SIZED_CLASS]);
        const msg = {
            classList: {
                add: c => sizedClasses.add(c),
                remove: c => sizedClasses.delete(c),
                contains: c => sizedClasses.has(c),
            },
            getBoundingClientRect: () => ({ height: 120 }),
        };
        const container = {
            get clientWidth() { return containerWidth; },
            getBoundingClientRect: () => ({ width: containerWidth }),
            querySelectorAll: () => [msg],
            closest: () => transitionHost,
        };

        const observers = [];
        class FakeRO {
            constructor(cb) { this.cb = cb; observers.push(this); }
            observe() {}
            unobserve() {}
            disconnect() {}
        }

        const scheduledTimers = [];
        const tracker = createOffscreenMessageTracker({
            container,
            transitionHost,
            ResizeObserverImpl: FakeRO,
            setTimeoutImpl: (fn, ms) => {
                const handle = { fn, ms, cleared: false };
                scheduledTimers.push(handle);
                return handle;
            },
            clearTimeoutImpl: handle => { if (handle) handle.cleared = true; },
            widthSettleMs: 120,
        });

        // Initial baseline container observation at 800px.
        observers[1].cb([{ target: container, contentRect: { width: 800 } }]);
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(true);

        // Container width changes mid-dock transition -> must NOT clear .sb-mes-sized yet.
        attrs.add('data-sb-dock-moving');
        containerWidth = 620;
        observers[1].cb([{ target: container, contentRect: { width: 700 } }]);
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(true);

        // Transition completes on width -> invalidation flushes ONCE at final settled width (620px).
        attrs.delete('data-sb-dock-moving');
        transitionHost.dispatch('transitionend', { target: transitionHost, propertyName: 'width' });
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(false);

        // Re-mark and trigger a dock transition that ends back at the same width (<1px delta) -> no redundant invalidation.
        sizedClasses.add(OFFSCREEN_MESSAGE_SIZED_CLASS);
        attrs.add('data-sb-dock-moving');
        containerWidth = 620.4;
        observers[1].cb([{ target: container, contentRect: { width: 620.4 } }]);
        attrs.delete('data-sb-dock-moving');
        transitionHost.dispatch('transitionend', { target: transitionHost, propertyName: 'width' });
        expect(sizedClasses.has(OFFSCREEN_MESSAGE_SIZED_CLASS)).toBe(true);

        tracker.dispose();
    });
});
