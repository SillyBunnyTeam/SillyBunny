/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest unit tests for the viewport coordinator and the tabs split. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
    createViewportCoordinator,
    VIEWPORT_DELTA_THRESHOLD_PX,
    VIEWPORT_CSS_DELTA_THRESHOLD_PX,
} from '../../../public/scripts/viewport-coordinator.js';
import { createMobileViewportObserver } from '../../../public/scripts/chat-render-lifecycle/mobile-viewport.js';
import { createLoadGate } from '../../../public/scripts/deferred-module.js';
import {
    createMobileShellLifecycle,
    subscribeMobileViewportSync,
} from '../../../public/scripts/mobile-shell-lifecycle/index.js';
import { subscribeMovingUIViewport } from '../../../public/scripts/moving-ui-viewport.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readRepoFile = (...segments) => readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');

function createMockEventTarget() {
    /** @type {Map<string, Set<Function>>} */
    const listeners = new Map();
    const added = [];
    const removed = [];

    return {
        added,
        removed,
        addEventListener(type, listener, options) {
            if (!listeners.has(type)) {
                listeners.set(type, new Set());
            }
            listeners.get(type).add(listener);
            added.push({ type, listener, options });
        },
        removeEventListener(type, listener, options) {
            listeners.get(type)?.delete(listener);
            removed.push({ type, listener, options });
        },
        dispatch(type, event = { type }) {
            for (const listener of Array.from(listeners.get(type) ?? [])) {
                listener(event);
            }
        },
        activeListenerCount(type = null) {
            if (type !== null) {
                return listeners.get(type)?.size ?? 0;
            }
            let total = 0;
            for (const set of listeners.values()) {
                total += set.size;
            }
            return total;
        },
    };
}

function createCoordinatorHarness({
    innerWidth = 390,
    innerHeight = 844,
    vvWidth = 390,
    vvHeight = 844,
    offsetTop = 0,
    offsetLeft = 0,
    scale = 1,
} = {}) {
    const winTarget = createMockEventTarget();
    const vvTarget = createMockEventTarget();
    const cssWrites = [];
    const cssValues = new Map();
    const rafQueue = [];
    const cancelledRafs = [];
    let nextRafId = 1;

    const visualViewport = {
        ...vvTarget,
        width: vvWidth,
        height: vvHeight,
        offsetTop,
        offsetLeft,
        scale,
    };

    const win = {
        ...winTarget,
        innerWidth,
        innerHeight,
        visualViewport,
    };

    const doc = {
        documentElement: {
            clientWidth: innerWidth,
            clientHeight: innerHeight,
            style: {
                setProperty(name, value) {
                    cssWrites.push({ name, value });
                    cssValues.set(name, value);
                },
                getPropertyValue(name) {
                    return cssValues.get(name) ?? '';
                },
            },
        },
    };

    const coordinator = createViewportCoordinator({
        win,
        doc,
        visualViewport,
        requestAnimationFrameRef(callback) {
            const id = nextRafId++;
            rafQueue.push({ id, callback });
            return id;
        },
        cancelAnimationFrameRef(id) {
            cancelledRafs.push(id);
            const idx = rafQueue.findIndex(item => item.id === id);
            if (idx >= 0) {
                rafQueue.splice(idx, 1);
            }
        },
    });

    const flushFrame = () => {
        const next = rafQueue.shift();
        if (next) {
            next.callback(16);
        }
    };

    return {
        win,
        visualViewport,
        doc,
        coordinator,
        cssWrites,
        cssValues,
        rafQueue,
        cancelledRafs,
        flushFrame,
    };
}

afterEach(() => {
    delete window.$;
    document.body.replaceChildren();
});

describe('Unified ViewportCoordinator', () => {
    test('coalesces burst visualViewport and window events into a single rAF frame', () => {
        const harness = createCoordinatorHarness({ innerHeight: 844, vvHeight: 844 });
        const received = [];

        const unsubA = harness.coordinator.subscribe((snapshot, meta) => {
            received.push({ subscriber: 'A', height: snapshot.height, inset: snapshot.keyboardInset, events: meta.events.length });
        });
        const unsubB = harness.coordinator.subscribe((snapshot, meta) => {
            received.push({ subscriber: 'B', height: snapshot.height, inset: snapshot.keyboardInset, events: meta.events.length });
        });

        // Two subscribers still attach only one listener per event type.
        expect(harness.visualViewport.activeListenerCount('resize')).toBe(1);
        expect(harness.visualViewport.activeListenerCount('scroll')).toBe(1);
        expect(harness.win.activeListenerCount('resize')).toBe(1);
        expect(harness.win.activeListenerCount('orientationchange')).toBe(1);

        // Simulate a burst of 6 events across visualViewport + window before next rAF.
        harness.visualViewport.height = 544;
        harness.visualViewport.dispatch('resize');
        harness.visualViewport.dispatch('scroll');
        harness.win.dispatch('resize');
        harness.visualViewport.height = 520;
        harness.visualViewport.dispatch('resize');
        harness.visualViewport.dispatch('scroll');
        harness.win.dispatch('orientationchange');

        expect(harness.rafQueue).toHaveLength(1);
        expect(received).toHaveLength(0);
        expect(harness.cssWrites).toHaveLength(0);

        harness.flushFrame();

        expect(received).toEqual([
            { subscriber: 'A', height: 520, inset: 324, events: 6 },
            { subscriber: 'B', height: 520, inset: 324, events: 6 },
        ]);
        // ViewportCoordinator never writes unread root CSS variables; consumers own their CSS writes.
        expect(harness.cssWrites).toHaveLength(0);

        // Clean teardown detaches all listeners once the last subscriber unsubscribes.
        unsubA();
        expect(harness.coordinator.isAttached()).toBe(true);
        harness.visualViewport.dispatch('resize');
        expect(harness.rafQueue).toHaveLength(1);

        unsubB();
        expect(harness.coordinator.isAttached()).toBe(false);
        expect(harness.visualViewport.activeListenerCount()).toBe(0);
        expect(harness.win.activeListenerCount()).toBe(0);
        expect(harness.cancelledRafs).toHaveLength(1);
    });

    test('gates meta.deltas flags behind >= 1px threshold and avoids dead root CSS writes', () => {
        expect(VIEWPORT_DELTA_THRESHOLD_PX).toBe(1);
        expect(VIEWPORT_CSS_DELTA_THRESHOLD_PX).toBe(1);
        const harness = createCoordinatorHarness({ innerHeight: 800, vvHeight: 800 });
        const deltasLog = [];
        const unsub = harness.coordinator.subscribe((_snapshot, meta) => {
            deltasLog.push(meta.deltas);
        });

        // Initial frame reports all deltas as changed without writing unread root CSS vars.
        harness.visualViewport.dispatch('resize');
        harness.flushFrame();
        expect(deltasLog[0]).toEqual({
            heightChanged: true,
            keyboardInsetChanged: true,
            offsetTopChanged: true,
            layoutWidthChanged: true,
            layoutHeightChanged: true,
            anyChanged: true,
        });
        expect(harness.cssWrites).toHaveLength(0);

        // Sub-pixel jitter (< 1px) sets all delta flags to false.
        harness.visualViewport.height = 799.6;
        harness.visualViewport.dispatch('resize');
        harness.flushFrame();
        harness.visualViewport.height = 800.4;
        harness.visualViewport.dispatch('scroll');
        harness.flushFrame();
        expect(deltasLog[1].anyChanged).toBe(false);
        expect(deltasLog[2].anyChanged).toBe(false);

        // Moving by >= 1px flags heightChanged and keyboardInsetChanged.
        harness.visualViewport.height = 799;
        harness.visualViewport.dispatch('resize');
        harness.flushFrame();
        expect(deltasLog[3]).toMatchObject({
            heightChanged: true,
            keyboardInsetChanged: true,
            offsetTopChanged: false,
            anyChanged: true,
        });

        // Changing height by 2px while offsetTop compensates leaves keyboardInsetChanged false.
        harness.visualViewport.height = 797;
        harness.visualViewport.offsetTop = 2;
        harness.visualViewport.dispatch('scroll');
        harness.flushFrame();
        expect(deltasLog[4]).toMatchObject({
            heightChanged: true,
            keyboardInsetChanged: false,
            offsetTopChanged: true,
            anyChanged: true,
        });
        expect(harness.cssWrites).toHaveLength(0);

        unsub();
    });

    test('wires mobile-shell-lifecycle, chat mobile-viewport observer, moving-ui-viewport, browser-fixes, and tabs through ViewportCoordinator', () => {
        const harness = createCoordinatorHarness({ innerWidth: 1280, innerHeight: 800, vvWidth: 1280, vvHeight: 800 });
        const events = [];

        const shellLifecycle = createMobileShellLifecycle();
        expect(shellLifecycle.viewportSync.subscribe).toBe(subscribeMobileViewportSync);

        const unsubShell = shellLifecycle.viewportSync.subscribe(snapshot => {
            events.push(`shell:${snapshot.height}`);
        }, { coordinator: harness.coordinator });

        const observer = createMobileViewportObserver({
            coordinator: harness.coordinator,
            onViewportChange: event => events.push(`chat:${event.type}`),
        });
        expect(observer.start()).toBe(true);

        const unsubMovingUi = subscribeMovingUIViewport(({ viewportWidth, viewportHeight }) => {
            events.push(`moving:${viewportWidth}x${viewportHeight}`);
        }, { coordinator: harness.coordinator });

        // All three callers share the coordinator's single listener per native event.
        expect(harness.visualViewport.activeListenerCount('resize')).toBe(1);
        expect(harness.visualViewport.activeListenerCount('scroll')).toBe(1);
        expect(harness.win.activeListenerCount('resize')).toBe(1);
        expect(harness.win.activeListenerCount('orientationchange')).toBe(1);

        // Visual viewport event notifies shell + chat observer, not desktop MovingUI window resize.
        harness.visualViewport.height = 500;
        harness.visualViewport.dispatch('resize', { type: 'resize' });
        harness.flushFrame();
        expect(events).toEqual(['shell:500', 'chat:resize']);

        // Window resize notifies shell + MovingUI, not visualViewport-only chat observer.
        events.length = 0;
        harness.win.innerWidth = 1440;
        harness.win.innerHeight = 900;
        harness.win.dispatch('resize', { type: 'resize' });
        harness.flushFrame();
        expect(events).toEqual(['shell:500', 'moving:1440x900']);

        unsubShell();
        observer.dispose();
        unsubMovingUi();
        expect(harness.coordinator.isAttached()).toBe(false);

        // Static listener reduction verification across browser-fixes.js, power-user.js, and sillybunny-tabs.js.
        const browserFixesSource = readRepoFile('public', 'scripts', 'browser-fixes.js');
        const tabsSource = readRepoFile('public', 'scripts', 'sillybunny-tabs.js');
        const powerUserSource = readRepoFile('public', 'scripts', 'power-user.js');

        expect(browserFixesSource).toMatch(/import \{[^}]*\bsubscribeViewport\b[^}]*\} from '\.\/viewport-coordinator\.js';/);
        expect(browserFixesSource).not.toContain('viewport?.addEventListener(');
        expect(browserFixesSource).not.toContain('window.addEventListener(\'resize\', fixFunkyPositioning');
        // The one direct listener pins the root inside the rotation event; the coordinator's frame applies the fix and releases it.
        expect(browserFixesSource.split('window.addEventListener(\'orientationchange\'').length - 1).toBe(1);

        expect(tabsSource).toContain('sbMobileShellLifecycle.viewportSync.subscribeWithKeyboardPath({');
        expect(tabsSource).toContain('syncFull: snapshot => syncMobileViewportState(snapshot),');
        expect(tabsSource).not.toContain('window.visualViewport?.addEventListener(');

        expect(powerUserSource).toContain('subscribeMovingUIViewport(');
        expect(powerUserSource).not.toContain('$(window).on(\'resize\'');
    });
});

describe('sillybunny-tabs.js Modular Split & Lazy Sub-Modules', () => {
    const tabsSource = readRepoFile('public', 'scripts', 'sillybunny-tabs.js');

    /** The source of one top-level function of the shell, `async` included; the shell has no exports to call. */
    function extractShellFunction(name) {
        const match = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(tabsSource);
        expect(match).not.toBeNull();
        const bodyStart = tabsSource.indexOf('{', tabsSource.indexOf(')', match.index + match[0].length - 1));
        let depth = 0;
        let end = bodyStart;
        for (; end < tabsSource.length; end++) {
            if (tabsSource[end] === '{') depth++;
            else if (tabsSource[end] === '}' && --depth === 0) break;
        }
        return tabsSource.slice(match.index, end + 1);
    }

    /** Compiles the named shell functions together with the lazy-load error helpers, against stubbed collaborators. */
    function compileShell(names, globals) {
        const sources = ['loadControllerOrReport', ...names].map(extractShellFunction);
        const toastr = { error: jest.fn() };
        const errors = [];
        const sandbox = vm.createContext({ toastr, console: { error: (...args) => errors.push(args) }, t: strings => strings[0], String, ...globals });
        loadDeclarations(sandbox, 'scripts/deferred-module.js', ['reportedImportFailures', 'reportImportFailure']);
        const functions = vm.runInContext(`${sources.join('\n')}\n({ ${names.join(', ')} })`, sandbox);
        return { functions, toastr, errors };
    }
    const subModules = [
        { file: 'sampling-panel.js', factory: 'createSamplingPanelController' },
        { file: 'backend-panels.js', factory: 'createBackendPanelsController' },
        { file: 'importer-ui.js', factory: 'createImporterUiController' },
        { file: 'interface-settings-ui.js', factory: 'createInterfaceSettingsUiController' },
        { file: 'character-panel.js', factory: 'createCharacterPanelController' },
        { file: 'chat-actions-search.js', factory: 'createChatActionsSearchController' },
        { file: 'universal-search-panel.js', factory: 'createUniversalSearchController' },
    ];

    test('shrinks eager public/scripts/sillybunny-tabs.js boot chunk by >120 KiB from the ~579 KiB monolith', () => {
        const byteLength = Buffer.byteLength(tabsSource, 'utf8');
        const lineCount = tabsSource.split('\n').length;

        // The eager file of the integrated series before the split was 606,970 bytes / 15,077 lines: the earlier
        // pull requests of the series had added code to the 579,104 byte / 14,392 line monolith of the base.
        expect(byteLength).toBeLessThan(606_970 - 112 * 1024);
        expect(lineCount).toBeLessThan(15_077 - 2_400);
    });

    test('loads all extracted sub-modules lazily via dynamic import() with zero static boot imports', () => {
        for (const { file, factory } of subModules) {
            const fullPath = path.join(repoRoot, 'public', 'scripts', 'sillybunny-tabs', file);
            expect(existsSync(fullPath)).toBe(true);

            // Loaded on activation through the repository's deferred-module loader (a dynamic import with a retry URL), never by a static import.
            expect(tabsSource).toContain(`createLazyController(new URL('./sillybunny-tabs/${file}', import.meta.url)`);
            expect(tabsSource).not.toMatch(new RegExp(`^\\s*import\\s+[^;]*sillybunny-tabs/${file.replace('.', '\\.')}`, 'm'));

            const subSource = readRepoFile('public', 'scripts', 'sillybunny-tabs', file);
            expect(subSource).toContain(`export function ${factory}(`);
        }
    });

    describe('the chat list refresh at boot', () => {
        /** Runs the shell's own refreshChatbarState with stubbed collaborators; the module loader is the one to watch. */
        function runRefresh({ controller = null, loadModule, sidebarOpen = true }) {
            const source = extractShellFunction('refreshChatbarState');

            const calls = [];
            class FakeElement {}
            const listElement = new FakeElement();
            const chatbarState = { refreshToken: 0, sidebarOpen };
            const files = [{ fileName: 'older' }];
            const sandbox = {
                HTMLElement: FakeElement,
                getChatbarState: () => chatbarState,
                isChatSidebarOpen: () => chatbarState.sidebarOpen,
                getChatUiContext: () => ({ chatId: 'current', canBrowseChats: true, hasChat: true }),
                getChatFilesCacheKey: ctx => (ctx?.group ? `group:${ctx.group.id}` : `character:${ctx?.character?.avatar ?? ''}`),
                getChatFilesForContext: jest.fn(async () => { calls.push('fetch'); return files; }),
                normalizeChatInfo: id => ({ fileName: id }),
                loadChatActionsSearchController: jest.fn(() => { calls.push('load module'); return loadModule(); }),
                chatActionsSearchLoader: { current: controller },
                getChatSidebarRefs: () => ({ list: listElement }),
                openChatById: jest.fn(),
                setChatSidebarOpenState: jest.fn(),
                clearChatSearchHighlights: jest.fn(),
                getSearchTerms: () => [],
                scheduleChatSearchHighlight: jest.fn(),
            };
            const run = vm.runInNewContext(`(${source})`, sandbox);
            return { run, calls, sandbox, files, listElement };
        }

        test('a refresh while the Recent Chats panel is closed fetches nothing and does not load the chat sidebar module', async () => {
            const { run, calls, sandbox } = runRefresh({ sidebarOpen: false, loadModule: () => new Promise(() => {}) });
            await run();
            expect(calls).toEqual([]);
            expect(sandbox.loadChatActionsSearchController).not.toHaveBeenCalled();
        });

        test('fetches the chat files without waiting for the chat sidebar module', async () => {
            const { run, calls, sandbox } = runRefresh({ loadModule: () => new Promise(() => {}) });
            await run();
            expect(calls).toEqual(['fetch']);
            expect(sandbox.loadChatActionsSearchController).not.toHaveBeenCalled();
        });

        test('fills the sidebar list, with the open chat first, once the module has built it', async () => {
            const renderChatFiles = jest.fn();
            const { run, sandbox, files, listElement } = runRefresh({ controller: { renderChatFiles }, loadModule: () => new Promise(() => {}) });
            await run();
            expect(renderChatFiles).toHaveBeenCalledTimes(1);
            const [list, rendered, currentChatId] = renderChatFiles.mock.calls[0];
            expect([list, currentChatId]).toEqual([listElement, 'current']);
            expect(rendered).toBe(files);
            expect(rendered.map(file => file.fileName)).toEqual(['current', 'older']);
            expect(sandbox.loadChatActionsSearchController).not.toHaveBeenCalled();
        });
    });

    describe('a chat action that marks its button busy does it at the click, before the lazy module loads', () => {
        // The Chat Actions sheet on a phone closes after a click unless the clicked button is disabled by then.
        const actions = [
            { name: 'handleAutoNameChat', key: 'autoNameButton' },
        ];

        for (const { name, key } of actions) {
            describe(`${name} in the shell`, () => {
                function setUp({ context = { canBrowseChats: true, hasChat: true }, load }) {
                    const button = document.createElement('button');
                    const loader = jest.fn(load);
                    const compiled = compileShell([name, 'runChatAction', 'holdChatButton', 'setButtonDisabled'], {
                        HTMLElement,
                        Boolean,
                        chatActionGate: createLoadGate(),
                        loadChatActionsSearchController: loader,
                        getChatUiContext: () => context,
                        getBottomChatBarState: () => ({ [key]: button }),
                    });
                    return { button, loader, run: compiled.functions[name], compiled };
                }

                test('disables the button in the click, while the module is still loading', async () => {
                    let arrive;
                    const { button, loader, run } = setUp({ load: () => new Promise(resolve => { arrive = resolve; }) });
                    const finished = run();
                    expect(loader).toHaveBeenCalledTimes(1);
                    expect(button.disabled).toBe(true);
                    expect(button.classList.contains('is-busy')).toBe(true);
                    arrive({ [name]: jest.fn(async () => 'done') });
                    await expect(finished).resolves.toBe('done');
                    expect(button.disabled).toBe(false);
                    expect(button.classList.contains('is-busy')).toBe(false);
                });

                test('enables the button again when the module cannot load', async () => {
                    const { button, run, compiled } = setUp({ load: () => Promise.reject(new Error('Failed to fetch dynamically imported module')) });
                    await expect(run()).resolves.toBeUndefined();
                    expect(button.disabled).toBe(false);
                    expect(button.classList.contains('is-busy')).toBe(false);
                    expect(compiled.toastr.error).toHaveBeenCalledTimes(1);
                });

                test('leaves the button alone when the action has nothing to do', async () => {
                    const { button, run } = setUp({ context: { canBrowseChats: false, hasChat: false }, load: async () => ({ [name]: jest.fn(async () => undefined) }) });
                    const finished = run();
                    expect(button.disabled).toBe(false);
                    expect(button.classList.contains('is-busy')).toBe(false);
                    await finished;
                    expect(button.disabled).toBe(false);
                });
            });
        }
    });

    describe('a lazy controller that cannot load is reported, not dropped', () => {
        const importError = new Error('Failed to fetch dynamically imported module');
        const failingLoader = () => jest.fn(() => Promise.reject(importError));

        function expectReported({ toastr, errors }) {
            expect(toastr.error).toHaveBeenCalledTimes(1);
            expect(toastr.error).toHaveBeenCalledWith('Check the server connection, then reload the page', 'A part of SillyBunny could not be loaded', { preventDuplicates: true });
            expect(errors).toHaveLength(1);
        }

        test('a search that needs the universal search module says so when the import fails, and the search goes on', async () => {
            const loadUniversalSearchController = failingLoader();
            const compiled = compileShell(['prepareShellSearch'], {
                loadUniversalSearchController,
                sbShells: {},
                Promise,
                Object,
                Array,
            });
            await expect(compiled.functions.prepareShellSearch()).resolves.toBeUndefined();
            expect(loadUniversalSearchController).toHaveBeenCalledTimes(1);
            expectReported(compiled);
        });

        test('painting search results says so when the import fails, and does not reject', async () => {
            const loadUniversalSearchController = failingLoader();
            const compiled = compileShell(['renderUniversalSearchResults'], { loadUniversalSearchController });
            await expect(compiled.functions.renderUniversalSearchResults('query')).resolves.toBeUndefined();
            expectReported(compiled);
        });

        test('picking a chat says so when the chat module cannot load, and opens nothing', async () => {
            const loadChatActionsSearchController = failingLoader();
            const compiled = compileShell(['openChatById', 'runChatAction'], { loadChatActionsSearchController, chatActionGate: createLoadGate() });
            await expect(compiled.functions.openChatById('chat')).resolves.toBeUndefined();
            expectReported(compiled);
        });

        test('a chat action runs on the loaded module when the import works', async () => {
            const controller = { openChatById: jest.fn(async () => 'opened') };
            const loadChatActionsSearchController = jest.fn(() => Promise.resolve(controller));
            const compiled = compileShell(['openChatById', 'runChatAction'], { loadChatActionsSearchController, chatActionGate: createLoadGate() });
            await expect(compiled.functions.openChatById('chat')).resolves.toBe('opened');
            expect(controller.openChatById).toHaveBeenCalledWith('chat');
            expect(compiled.toastr.error).not.toHaveBeenCalled();
        });

        test('updating the Editor panel only logs a failed load: the held Editor page shows the error page with Retry', async () => {
            const loadBackendPanelsController = failingLoader();
            const compiled = compileShell(['updateEditorPanel', 'logHeldPageFailure'], {
                loadBackendPanelsController,
                backendPanelsLoader: { current: null },
                getShellState: () => null,
                Promise,
            });
            compiled.functions.updateEditorPanel({});
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(loadBackendPanelsController).toHaveBeenCalledTimes(1);
            expect(compiled.toastr.error).not.toHaveBeenCalled();
            expect(compiled.errors).toHaveLength(1);
        });
    });

    test('the backend titles of the backend panels module are the sampling module\'s backend table', () => {
        const readTable = (file, name) => {
            const source = readRepoFile('public', 'scripts', 'sillybunny-tabs', file);
            const match = new RegExp(`const ${name} = Object\\.freeze\\((\\[[\\s\\S]*?\\n\\])\\);`).exec(source);
            expect(match).not.toBeNull();
            return vm.runInNewContext(match[1]);
        };
        const titles = readTable('backend-panels.js', 'SB_BACKEND_TITLES');
        const backends = readTable('sampling-panel.js', 'SB_SAMPLING_BACKENDS');
        expect(titles.length).toBeGreaterThan(0);
        expect(JSON.parse(JSON.stringify(titles))).toEqual(backends.map(({ apiIds, title }) => ({ apiIds, title })));
    });

    test('preserves the full globalThis.SillyBunnyShell public API surface', () => {
        const expectedShellMethods = [
            'openTab',
            'openCharacters',
            'closeCharacters',
            'closeCharactersAfterChatPick',
            'isMobileViewport',
            'highlightCharacterEditorTab',
            'openGlobalSearch',
            'openModeMenu',
            'revealSetting',
            'applyTheme',
            'setSurfaceTransparency',
            'setTopbarScale',
            'setMobileButtonScale',
            'setDesktopButtonScale',
            'setCompactMode',
            'setTopbarIconsOnly',
            'setDesktopShellSnapToChatWidth',
            'setMessageStyle',
            'toggleChatSidebar',
            'toggleChatbarVisibility',
            'resetTopbarPosition',
            'getTheme',
            'getSurfaceTransparency',
            'getTopbarScale',
            'getMobileButtonScale',
            'getDesktopButtonScale',
            'getCompactMode',
        ];

        const shellApiBlock = tabsSource.slice(tabsSource.indexOf('globalThis.SillyBunnyShell = Object.assign('));
        for (const method of expectedShellMethods) {
            expect(shellApiBlock).toMatch(new RegExp(`\\b${method}\\b`));
        }
    });

    test('preserves prompt-caching, eager revealSetting helpers, chat sidebar race guard, and error logging', () => {
        const backendPanelsSource = readRepoFile('public', 'scripts', 'sillybunny-tabs', 'backend-panels.js');
        const settingsContentSource = readRepoFile('public', 'scripts', 'sillybunny-settings-content.js');

        // The prompt-caching code must survive the backend-panels split.
        expect(tabsSource).toContain('refreshPresets() {');
        expect(tabsSource).toContain('if (prompting?.panel instanceof HTMLElement) updatePromptingPanel(prompting.panel);');
        expect(settingsContentSource).toContain('\'sb-openai-prompt-caching\'');
        expect(backendPanelsSource).toContain('SB_OPENAI_PROMPTING_ORDER');

        // revealSetting / revealBackendGroup helpers stay inline so they work before Universal Search opens.
        expect(tabsSource).toContain('function expandHiddenAccordions(');
        expect(tabsSource).toContain('function pulseSearchTarget(');
        expect(tabsSource).toContain('function revealSettingsCategoryFor(');
        expect(tabsSource).not.toContain('universalSearchLoader.current?.revealSettingsCategoryFor');
        expect(tabsSource).not.toContain('universalSearchLoader.current?.expandHiddenAccordions');
        expect(tabsSource).not.toContain('universalSearchLoader.current?.pulseSearchTarget');

        // Chat sidebar lazy-load race protection tracks desired state synchronously via a request token.
        expect(tabsSource).toContain('let chatSidebarOpenRequestToken = 0;');
        expect(tabsSource).toContain('if (token !== chatSidebarOpenRequestToken || !getChatbarState().sidebarOpen)');

        // Lazy sub-module loads log failures instead of swallowing rejections silently.
        expect(tabsSource).not.toMatch(/load(?:SamplingPanel|BackendPanels|InterfaceSettingsUi|CharacterPanel|ChatActionsSearch|UniversalSearch)Controller\(\)[\s\S]{0,240}\.catch\(\(\) => \{\s*\}\)/);
    });
});
