/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { importConnectionManagerModule } from '../util/connection-manager-harness.js';

const pub = relative => fileURLToPath(new URL(`../../public/${relative}`, import.meta.url));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const flushMicrotasks = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
    }
};

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const OriginalMatchMedia = window.matchMedia;
const OriginalRAF = window.requestAnimationFrame;
const OriginalCancelRAF = window.cancelAnimationFrame;

let translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);
let loadStylesheetImpl = () => Promise.resolve({});
let renderTemplateImpl = () => Promise.resolve('<p>Default body.</p>');
let openDialogImpl = null;
let loadListEditorStylesImpl = () => Promise.resolve();
let listEditorCreateImpl = null;
let openHelpTargetImpl = jest.fn();
let rememberHelpReturnImpl = jest.fn();
let takeHelpReturnImpl = () => null;
let focusFirstHomeTileImpl = jest.fn();

await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => translateTag(strings, ...values),
    translate: value => value,
}));

await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({
    loadStylesheetAsync: (...args) => loadStylesheetImpl(...args),
}));

await jest.unstable_mockModule(pub('scripts/templates.js'), () => ({
    renderTemplateAsync: (...args) => renderTemplateImpl(...args),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({
    openDialog: (...args) => openDialogImpl(...args),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-shell.js'), () => ({
    loadListEditorStyles: (...args) => loadListEditorStylesImpl(...args),
    createListEditor: (...args) => listEditorCreateImpl(...args),
    isListEditorCollapsed: ({ viewportMobile, width, collapseAt }) => Boolean(viewportMobile || width < collapseAt),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-window-styles.js'), () => ({
    ensureWindowStyles: jest.fn(() => Promise.resolve()),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-settings-content.js'), () => ({
    syncClassicScrollbars: jest.fn(),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-home/getting-started-boot.js'), () => ({}));
await jest.unstable_mockModule(pub('scripts/sillybunny-home/welcome-boot.js'), () => ({}));
await jest.unstable_mockModule(pub('scripts/sillybunny-home/assistants-view.js'), () => ({
    mountAssistants: jest.fn(),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-help/help-targets.js'), () => ({
    HELP_TARGETS: [],
    isHelpTarget: () => true,
    getTargetPageName: target => String(target),
    openHelpTarget: (...args) => openHelpTargetImpl(...args),
    rememberHelpReturn: (...args) => rememberHelpReturnImpl(...args),
    takeHelpReturn: (...args) => takeHelpReturnImpl(...args),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-home/windows.js'), () => ({
    focusFirstHomeTile: (...args) => focusFirstHomeTileImpl(...args),
    openFromHomeTile: jest.fn(),
    showWelcome: jest.fn(),
    openKeyboardShortcuts: jest.fn(),
    openHelp: jest.fn(),
    openAbout: jest.fn(),
    openGettingStarted: jest.fn(),
    openBundledExtras: jest.fn(),
    openAssistantPicker: jest.fn(),
}));

function installBasicMatchMedia(matchesFn = () => false) {
    window.matchMedia = jest.fn(query => ({
        media: query,
        matches: matchesFn(query),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    }));
}

function installMutationObserverTracker() {
    const records = [];
    globalThis.MutationObserver = class TrackingMutationObserver extends OriginalMutationObserver {
        constructor(callback) {
            super(callback);
            this._record = { targets: [], disconnected: false };
            records.push(this._record);
        }

        observe(target, options) {
            this._record.targets.push(target);
            this._record.disconnected = false;
            return super.observe(target, options);
        }

        disconnect() {
            this._record.disconnected = true;
            return super.disconnect();
        }
    };
    return records;
}

function makeFakeDialog() {
    let resolveClosed;
    const closed = new Promise(resolve => { resolveClosed = resolve; });
    const page = document.createElement('section');
    const body = document.createElement('div');
    page.append(body);
    const pagesNode = document.createElement('div');
    pagesNode.append(page);
    document.body.append(pagesNode);
    const pushed = [];
    const dialog = {
        isOpen: true,
        surface: document.createElement('div'),
        body,
        page,
        closed,
        search: { report: jest.fn() },
        setSubtitle: jest.fn(),
        close: jest.fn(() => {
            dialog.isOpen = false;
            return Promise.resolve(true);
        }),
        finishClose: (result = { response: 'close' }) => {
            dialog.isOpen = false;
            resolveClosed(result);
        },
        push: jest.fn(({ title, content }) => {
            const pushedBody = document.createElement('div');
            content(pushedBody);
            pagesNode.append(pushedBody);
            let resolvePageClosed;
            const pageClosed = new Promise(resolve => { resolvePageClosed = resolve; });
            const handle = {
                title,
                body: pushedBody,
                closed: pageClosed,
                setTitle: jest.fn(next => { handle.title = next; }),
                forceClose: jest.fn(() => {
                    pushedBody.remove();
                    resolvePageClosed();
                }),
                closePage: () => {
                    pushedBody.remove();
                    resolvePageClosed();
                },
            };
            pushed.push(handle);
            return handle;
        }),
        pushed,
        pagesNode,
    };
    return dialog;
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);
    loadStylesheetImpl = () => Promise.resolve({});
    renderTemplateImpl = () => Promise.resolve('<p>Default body.</p>');
    openDialogImpl = null;
    loadListEditorStylesImpl = () => Promise.resolve();
    listEditorCreateImpl = null;
    openHelpTargetImpl = jest.fn();
    rememberHelpReturnImpl = jest.fn();
    takeHelpReturnImpl = () => null;
    focusFirstHomeTileImpl = jest.fn();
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

describe('sillybunny-home: art-layout and art-player cleanup', () => {
    test('disconnecting <sb-art-panel> stops IntersectionObservers, cancels pending frames, clears host dataset, is idempotent, and reconnects cleanly', async () => {
        installBasicMatchMedia();

        const intersectionObservers = [];
        globalThis.IntersectionObserver = class {
            constructor(cb) {
                this.callback = cb;
                this.disconnected = false;
                intersectionObservers.push(this);
            }
            observe() {}
            disconnect() { this.disconnected = true; }
        };
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };

        let nextFrameId = 1;
        const queuedFrames = new Map();
        const cancelledFrameIds = [];
        window.requestAnimationFrame = jest.fn(cb => {
            const id = nextFrameId++;
            queuedFrames.set(id, cb);
            return id;
        });
        window.cancelAnimationFrame = jest.fn(id => {
            cancelledFrameIds.push(id);
            queuedFrames.delete(id);
        });

        const { createArtPanel } = await import('../../public/scripts/sillybunny-home/art-layout.js');

        window.innerHeight = 2000;
        const host = document.createElement('div');
        Object.defineProperty(host, 'clientWidth', { configurable: true, value: 1200 });
        const { panel, setArts } = createArtPanel(['welcome-both']);
        expect(intersectionObservers).toHaveLength(0);

        host.append(panel);
        document.body.append(host);
        expect(intersectionObservers).toHaveLength(1);
        expect(intersectionObservers[0].disconnected).toBe(false);

        expect(host.dataset.sbArtMode).toBe('panel');
        expect(host.classList.contains('sbArtHost')).toBe(true);
        expect(host.style.getPropertyValue('--sb-art-w')).not.toBe('');

        window.dispatchEvent(new Event('resize'));
        expect(queuedFrames.size).toBeGreaterThanOrEqual(2);

        panel.remove();

        expect(intersectionObservers[0].disconnected).toBe(true);
        expect(queuedFrames.size).toBe(0);
        expect(cancelledFrameIds.length).toBeGreaterThanOrEqual(2);
        expect(host.dataset.sbArtMode).toBeUndefined();
        expect(host.classList.contains('sbArtHost')).toBe(false);
        expect(host.style.getPropertyValue('--sb-art-w')).toBe('');

        expect(() => panel.disconnectedCallback()).not.toThrow();

        setArts(['welcome-persona-tewi']);
        expect(intersectionObservers).toHaveLength(1);

        host.append(panel);
        expect(intersectionObservers).toHaveLength(2);
        expect(intersectionObservers[1].disconnected).toBe(false);
        expect(host.dataset.sbArtMode).toBe('panel');
        panel.remove();
        expect(intersectionObservers[1].disconnected).toBe(true);
    });

    test('startArtMotion stopped while scene is loading does not decode or install layer nodes', async () => {
        installBasicMatchMedia();

        let observerCallback;
        globalThis.IntersectionObserver = class {
            constructor(cb) { observerCallback = cb; }
            observe() {}
            disconnect() {}
        };
        const decodeSpy = jest.fn(() => Promise.resolve());
        window.HTMLImageElement.prototype.decode = decodeSpy;

        const { parseBreathScene } = await import('../../public/scripts/sillybunny-home/art-motion.js');
        const { startArtMotion } = await import('../../public/scripts/sillybunny-home/art-player.js');
        const { createPixelFigure, sizePixelFigure } = await import('../../public/scripts/sillybunny-home/pixel-art.js');

        const scene = parseBreathScene({
            scene: 'fixture',
            grid: { width: 100, height: 120 },
            rhythm: { cycleSeconds: 3.5, breathsPerCycle: 2 },
            poses: ['c', 'b'],
            backdrop: 'backdrop.webp',
            layers: [{ id: 'a', z: 1, left: 0, top: 0, width: 20, height: 40, waist: 20, images: { c: { base: 'c.webp' }, b: { base: 'b.webp' } } }],
        });

        let resolveScene;
        const figure = createPixelFigure('hero-duo');
        sizePixelFigure(figure, { step: 2, ratio: 2 });
        document.body.append(figure);

        const player = startArtMotion(figure, {
            loadScene: () => new Promise(resolve => { resolveScene = resolve; }),
            urlOf: file => `/img/${file}`,
        });

        observerCallback([{ isIntersecting: true }]);
        player.stop();
        resolveScene(scene);
        await flushMicrotasks();

        expect(decodeSpy).not.toHaveBeenCalled();
        expect(figure.querySelectorAll('img[data-sb-art-layer]')).toHaveLength(0);
    });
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

        const viewport = await import('../../public/scripts/viewport-coordinator.js');
        viewport.resetDefaultViewportCoordinator();
        const { createGreetingArt } = await import('../../public/scripts/sillybunny-home/greeting-art.js');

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

describe('sillybunny-home: mount, bundled-extras, getting-started window & toast guards', () => {
    test('mountHome disconnects the filtered empty state MutationObserver when the panel leaves #chat', async () => {
        installBasicMatchMedia();
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        const observerRecords = installMutationObserverTracker();
        const loadStylesSpy = jest.fn(() => Promise.resolve());
        loadListEditorStylesImpl = loadStylesSpy;

        const { mountHome } = await import('../../public/scripts/sillybunny-home/mount.js');

        const chat = document.createElement('div');
        chat.id = 'chat';
        document.body.append(chat);

        const panel = document.createElement('div');
        panel.className = 'welcomePanel';
        panel.innerHTML = '<div data-recent-chat-empty-state="filtered" class="displayNone"></div>';
        mountHome(panel, {
            version: '1.0.0',
            getDisplayMode: () => 'full',
            setDisplayMode: jest.fn(),
            openRecentChatsSettings: jest.fn(),
            assistants: {
                getCards: () => [],
                actions: {},
                getThumbnailUrl: () => '',
                getPickerEntries: () => [],
                setPointer: jest.fn(),
            },
        });
        chat.append(panel);

        const filtered = panel.querySelector('[data-recent-chat-empty-state="filtered"]');
        const filteredObservers = observerRecords.filter(record => record.targets.includes(filtered));
        expect(filteredObservers.length).toBeGreaterThanOrEqual(1);
        expect(filteredObservers.every(record => record.disconnected === false)).toBe(true);

        panel.remove();
        await settle();

        expect(filteredObservers.every(record => record.disconnected === true)).toBe(true);
        filtered.classList.remove('displayNone');
        await settle();

        expect(loadStylesSpy).not.toHaveBeenCalled();
    });

    test('bundled-extras preserves focus across action updates, respects user focus moves, and guards duplicate UI Themes closes', async () => {
        installBasicMatchMedia();
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        const dialog = makeFakeDialog();
        openDialogImpl = ({ content }) => {
            content(dialog.body);
            return dialog;
        };

        const { openBundledExtrasWindow } = await import('../../public/scripts/sillybunny-home/bundled-extras-window.js');

        const statusById = { 'deep-swipe': 'not-installed', 'time-machine': 'installed' };
        let resolveRun;
        const actions = {
            getState: item => ({
                status: statusById[item.id],
                actions: statusById[item.id] === 'not-installed' ? ['install'] : ['enable', 'remove'],
            }),
            run: jest.fn(item => new Promise(resolve => {
                resolveRun = () => {
                    statusById[item.id] = 'installed';
                    resolve();
                };
            })),
        };
        const openTarget = jest.fn();
        await openBundledExtrasWindow({
            openTarget,
            items: [
                { id: 'deep-swipe', name: 'Deep Swipe', group: 'first-party-extensions', kind: 'extension', url: 'https://example.test/a' },
                { id: 'time-machine', name: 'Time Machine', group: 'first-party-extensions', kind: 'extension', url: 'https://example.test/b' },
            ],
            actions,
        });

        const rowA = dialog.body.querySelector('[data-sb-editor-field="bundled-extra-deep-swipe"]');
        const rowB = dialog.body.querySelector('[data-sb-editor-field="bundled-extra-time-machine"]');
        const installBtn = rowA.querySelector('button[data-sb-action="install"]');
        installBtn.focus();
        expect(document.activeElement).toBe(installBtn);

        installBtn.click();
        document.body.focus();
        resolveRun();
        await flushMicrotasks();

        const nextFocus = rowA.querySelector('button[data-sb-action="enable"]');
        expect(document.activeElement).toBe(nextFocus);

        const rowABtn = rowA.querySelector('button[data-sb-action="enable"]');
        const rowBBtn = rowB.querySelector('button[data-sb-action="enable"]');
        rowABtn.focus();
        rowABtn.click();
        rowBBtn.focus();
        resolveRun();
        await flushMicrotasks();
        expect(document.activeElement).toBe(rowBBtn);

        const uiThemesRow = dialog.body.querySelector('[data-sb-editor-field="bundled-extras-ui-themes"]');
        uiThemesRow.click();
        uiThemesRow.click();
        dialog.finishClose();
        await flushMicrotasks();

        expect(dialog.close).toHaveBeenCalledTimes(1);
        expect(openTarget).toHaveBeenCalledTimes(1);
        expect(openTarget).toHaveBeenCalledWith('ui-theme');
    });

    test('getting-started-window guards duplicate Show Me, Learn More, and Hide closes', async () => {
        installBasicMatchMedia();
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        const dialog = makeFakeDialog();
        openDialogImpl = ({ content }) => {
            content(dialog.body);
            return dialog;
        };

        const { createGettingStartedState, getGettingStartedSteps } = await import('../../public/scripts/sillybunny-home/getting-started.js');
        const { openGettingStartedWindow } = await import('../../public/scripts/sillybunny-home/getting-started-window.js');

        const state = createGettingStartedState(getGettingStartedSteps().map(step => step.id));
        const openTarget = jest.fn();
        const openHelpTopic = jest.fn();

        await openGettingStartedWindow({ state, openTarget, openHelpTopic });

        const buttons = [...dialog.body.querySelectorAll('button')];
        const showMeBtn = buttons.find(btn => btn.textContent === 'Show Me');
        const learnMoreBtn = buttons.find(btn => btn.textContent === 'Learn More');
        showMeBtn.click();
        showMeBtn.click();
        learnMoreBtn.click();

        dialog.finishClose();
        await flushMicrotasks();

        expect(dialog.close).toHaveBeenCalledTimes(1);
        expect(openTarget).toHaveBeenCalledTimes(1);
        expect(openHelpTopic).not.toHaveBeenCalled();
    });

    test('getting-started-toast catches rejected click actions without unhandled rejections', async () => {
        const { createGettingStartedState, getGettingStartedSteps } = await import('../../public/scripts/sillybunny-home/getting-started.js');
        const { planCompletionToast, showCompletionToast } = await import('../../public/scripts/sillybunny-home/getting-started-toast.js');

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const steps = getGettingStartedSteps();
        const state = createGettingStartedState(steps.map(step => step.id));
        state.markDone('connect');
        const plan = planCompletionToast({ steps, state, finishedId: 'connect' });

        let toastMessage;
        const toast = {
            success: jest.fn(msg => { toastMessage = msg; return 'toast-ref'; }),
            clear: jest.fn(),
        };
        const failure = new Error('boom');
        showCompletionToast(plan, {
            toast,
            closeWindow: () => Promise.reject(failure),
            openTarget: jest.fn(),
        });

        toastMessage.querySelector('button').click();
        await settle();

        expect(toast.clear).toHaveBeenCalledWith('toast-ref', { force: true });
        expect(errorSpy).toHaveBeenCalledWith('Getting Started toast action failed.', failure);
    });
});

describe('sillybunny-help: help-window, move-runner, and help-views fixes', () => {
    test('move-runner catches rejected page loads without calling move', async () => {
        const { createMoveRunner } = await import('../../public/scripts/sillybunny-help/move-runner.js');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const failure = new Error('load failed');
        const move = jest.fn();
        const run = createMoveRunner({ isOpen: () => true, load: () => Promise.reject(failure) });

        run('topic', move);
        await settle();

        expect(move).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith('Help move failed while loading the page.', failure);
    });

    test('help-views deduplicates concurrent fetches and clears failed entries so retries work', async () => {
        let rejectFirst;
        let callCount = 0;
        const templateSpy = jest.fn(() => {
            callCount++;
            if (callCount === 1) {
                return new Promise((_resolve, reject) => { rejectFirst = reject; });
            }
            return Promise.resolve('<p>Recovered</p>');
        });
        renderTemplateImpl = templateSpy;

        const { getHelpSections } = await import('../../public/scripts/sillybunny-help/topics.js');
        const { loadViewBody, topicView } = await import('../../public/scripts/sillybunny-help/help-views.js');

        const section = getHelpSections().find(entry => entry.id === 'models-and-connections');
        const topic = section.topics.find(entry => entry.id === 'connect-to-a-model');
        const view = topicView(section, topic);
        const bodies = new Map();

        const first = loadViewBody(view, bodies);
        const second = loadViewBody(view, bodies);
        expect(first).toBe(second);
        expect(templateSpy).toHaveBeenCalledTimes(1);

        rejectFirst(new Error('network error'));
        await expect(first).rejects.toThrow('network error');

        await loadViewBody(view, bodies);
        expect(templateSpy).toHaveBeenCalledTimes(2);
        expect(bodies.get(topic.id)).toBe('<p>Recovered</p>');
    });

    test('help-window opens directly to a desktop topic without overlapping INDEX_VIEW, deduplicates openPage, and guards goUpTo on empty pages', async () => {
        installBasicMatchMedia(() => false);
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        renderTemplateImpl = () => Promise.resolve('<p>Topic paragraph.</p>');

        const dialog = makeFakeDialog();
        Object.defineProperty(dialog.pagesNode, 'clientWidth', { configurable: true, value: 900 });
        openDialogImpl = () => dialog;

        const selectItemCalls = [];
        listEditorCreateImpl = ({ container, renderList, renderDetail, getKey }) => {
            const sidebar = document.createElement('div');
            const detail = document.createElement('div');
            container.append(sidebar, detail);
            const editor = {
                sidebar,
                detail,
                isOpen: false,
                selectedKey: null,
                layout: jest.fn(),
                cancelNavigation: jest.fn(),
                refresh: jest.fn(() => renderList(sidebar)),
                deselectNow: jest.fn(() => { editor.isOpen = false; editor.selectedKey = null; }),
                destroy: jest.fn(),
                selectItem: jest.fn(async (entry) => {
                    selectItemCalls.push(getKey(entry));
                    editor.isOpen = true;
                    editor.selectedKey = getKey(entry);
                    renderDetail(detail);
                }),
            };
            renderList(sidebar);
            return editor;
        };

        const { openHelpWindow } = await import('../../public/scripts/sillybunny-help/help-window.js');
        await openHelpWindow({ topicId: 'connect-to-a-model' });
        await flushMicrotasks();

        expect(selectItemCalls).toEqual(['models-and-connections']);

        const openPageBtn = dialog.body.querySelector('.sbHelpOpenPage button');
        openPageBtn.click();
        openPageBtn.click();
        dialog.finishClose();
        await flushMicrotasks();

        expect(dialog.close).toHaveBeenCalledTimes(1);
        expect(rememberHelpReturnImpl).toHaveBeenCalledTimes(1);
        expect(openHelpTargetImpl).toHaveBeenCalledTimes(1);

        const mobileDialog = makeFakeDialog();
        Object.defineProperty(mobileDialog.pagesNode, 'clientWidth', { configurable: true, value: 360 });
        openDialogImpl = () => mobileDialog;
        await openHelpWindow({ topicId: 'connect-to-a-model' });
        await flushMicrotasks();

        expect(mobileDialog.pushed).toHaveLength(2);
        const topicTrailLink = mobileDialog.pushed[1].body.querySelector('.sbHelpTrailLink');
        mobileDialog.pushed[1].closePage();
        mobileDialog.pushed[0].closePage();
        await flushMicrotasks();

        expect(() => topicTrailLink.click()).not.toThrow();
        expect(mobileDialog.pushed).toHaveLength(3);
    });
});

describe('sillybunny-editor/adapters: secret-key-manager, data-bank, window-content, misc, and window-tools fixes', () => {
    test('secret-key-manager clears failed stylesheet cache so retries succeed, and toggle-closing action menu restores aria-expanded="false"', async () => {
        installBasicMatchMedia(() => false);
        const sheetSpy = jest.fn()
            .mockRejectedValueOnce(new Error('first failed'))
            .mockResolvedValue({});
        loadStylesheetImpl = sheetSpy;

        const {
            createSecretKeyManagerAdapter,
            loadSecretKeyManagerStyles,
            resetSecretKeyManagerStylesForTests,
        } = await import('../../public/scripts/sillybunny-editor/adapters/secret-key-manager-dialog.js');
        const { closeActionMenu } = await import('../../public/scripts/sillybunny-action-menu.js');

        resetSecretKeyManagerStylesForTests();
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        await loadSecretKeyManagerStyles();
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(sheetSpy).toHaveBeenCalledTimes(3);

        await loadSecretKeyManagerStyles();
        expect(sheetSpy).toHaveBeenCalledTimes(6);
        await loadSecretKeyManagerStyles();
        expect(sheetSpy).toHaveBeenCalledTimes(6);

        const root = document.createElement('div');
        root.innerHTML = `
            <div class="secretKeyManagerList"></div>
            <div class="secretKeyManagerListEmpty"></div>
            <button data-action="add-secret"><span>Add</span></button>`;
        const row = document.createElement('div');
        row.className = 'secretKeyManagerItem';
        row.innerHTML = `
            <div class="secretKeyManagerItemInfo">
                <div class="secretKeyManagerItemHeader"><strong>Key 1</strong></div>
                <div class="secretKeyManagerItemSubtitle"></div>
            </div>
            <div class="secretKeyManagerItemActions">
                <button data-action="rotate-secret" title="Select"></button>
                <button data-action="copy-secret" title="Copy"></button>
                <button data-action="rename-secret" title="Rename"></button>
                <button data-action="delete-secret" title="Delete"></button>
            </div>`;
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_openai', name: 'OpenAI' });
        adapter.decorateRow(row, { id: 'k1', label: 'Key 1', value: 'sk-1', active: false });
        root.querySelector('.secretKeyManagerList').append(row);
        document.body.append(root);

        const menuButton = row.querySelector('.sb-secret-row__menu');
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('true');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');
        closeActionMenu({ animate: false });
    });

    test('data-bank-dialog disposes the bindListFocus observer on destroy()', async () => {
        installBasicMatchMedia(() => false);
        const observerRecords = installMutationObserverTracker();

        const { frameDataBankManager } = await import('../../public/scripts/sillybunny-editor/adapters/data-bank-dialog.js');

        const dlg = document.createElement('dialog');
        dlg.innerHTML = `
            <header class="sb-dialog__header"></header>
            <div class="popup-content"><div class="dataBankAttachments"></div></div>
            <input id="attachmentSearch" type="search">
            <select id="attachmentSort"><option>Date</option></select>
            <label class="attachmentsBulkEditButton"><i></i><span></span><input type="checkbox"></label>`;
        const closeButton = document.createElement('button');
        document.body.append(dlg);
        const managerRoot = dlg.querySelector('.dataBankAttachments');

        const frame = frameDataBankManager({ dlg, closeButton });
        const listFocusObservers = observerRecords.filter(rec => rec.targets.includes(managerRoot));
        expect(listFocusObservers.length).toBeGreaterThan(0);
        expect(listFocusObservers.every(rec => !rec.disconnected)).toBe(true);

        frame.destroy();
        expect(listFocusObservers.every(rec => rec.disconnected)).toBe(true);
    });

    test('window-content-dialogs starts observers only in onOpening, disconnects on close, and disposes both select rows', async () => {
        const observerRecords = installMutationObserverTracker();
        const adapters = await import('../../public/scripts/sillybunny-editor/adapters/window-content-dialogs.js');
        const template = name => readFileSync(pub(`scripts/templates/${name}.html`), 'utf8');

        const snapWrap = document.createElement('div');
        snapWrap.innerHTML = template('snapshotsView');
        const snapRoot = snapWrap.firstElementChild;
        document.body.append(snapRoot);
        const snapOptions = adapters.snapshotsOptions(snapRoot);

        const beforeOpenSnap = document.createElement('div');
        beforeOpenSnap.className = 'snapshot';
        snapRoot.querySelector('.snapshotList').append(beforeOpenSnap);
        await flushMicrotasks();
        expect(beforeOpenSnap.classList.contains('ds-pref-group')).toBe(false);

        snapOptions.onOpening({ dlg: document.createElement('dialog') });
        expect(beforeOpenSnap.classList.contains('ds-pref-group')).toBe(true);

        const duringOpenSnap = document.createElement('div');
        duringOpenSnap.className = 'snapshot';
        snapRoot.querySelector('.snapshotList').append(duringOpenSnap);
        await flushMicrotasks();
        expect(duringOpenSnap.classList.contains('ds-pref-group')).toBe(true);

        snapOptions.onClose();
        const afterCloseSnap = document.createElement('div');
        afterCloseSnap.className = 'snapshot';
        snapRoot.querySelector('.snapshotList').append(afterCloseSnap);
        await flushMicrotasks();
        expect(afterCloseSnap.classList.contains('ds-pref-group')).toBe(false);

        const adminWrap = document.createElement('div');
        adminWrap.innerHTML = template('admin');
        const adminRoot = adminWrap.firstElementChild;
        document.body.append(adminRoot);
        const adminOptions = adapters.adminPanelOptions(adminRoot);
        const rowTemplate = adminRoot.querySelector('.userAccountTemplate > .userAccount');
        const preRow = rowTemplate.cloneNode(true);
        adminRoot.querySelector('.usersList').append(preRow);
        await flushMicrotasks();
        expect(preRow.dataset.sbAdminRowReady).toBeUndefined();

        adminOptions.onOpening({ dlg: document.createElement('dialog') });
        expect(preRow.dataset.sbAdminRowReady).toBe('true');

        adminOptions.onClose();
        const postRow = rowTemplate.cloneNode(true);
        adminRoot.querySelector('.usersList').append(postRow);
        await flushMicrotasks();
        expect(postRow.dataset.sbAdminRowReady).toBeUndefined();

        const epWrap = document.createElement('div');
        epWrap.innerHTML = template('customEndpointAdditionalParameters');
        const epRoot = epWrap.firstElementChild;
        document.body.append(epRoot);
        const presetSelect = epRoot.querySelector('#custom_reasoning_preset');
        const formatSelect = epRoot.querySelector('#custom_reasoning_param_format');
        const epOptions = adapters.customEndpointParametersOptions(epRoot);

        const selectObservers = observerRecords.filter(rec => rec.targets.includes(presetSelect) || rec.targets.includes(formatSelect));
        expect(selectObservers).toHaveLength(2);
        expect(selectObservers.every(rec => !rec.disconnected)).toBe(true);

        epOptions.onClose();
        expect(selectObservers.every(rec => rec.disconnected)).toBe(true);
        expect(epRoot.contains(presetSelect)).toBe(true);
        expect(epRoot.contains(formatSelect)).toBe(true);
    });

    test('misc-dialogs messageScreenshotOptions reads relocated data-sttt--title tooltips', async () => {
        const { messageScreenshotOptions } = await import('../../public/scripts/sillybunny-editor/adapters/misc-dialogs.js');

        const dlg = document.createElement('div');
        dlg.innerHTML = `
            <div class="popup-content"></div>
            <div class="popup-inputs">
                <label class="text_label"><span>Start ID</span><input id="start" type="text" value="1" data-sttt--title="0-10"></label>
                <label class="text_label"><span>End ID</span><input id="end" type="text" value="2" data-sttt--title="1-10"></label>
            </div>`;
        document.body.append(dlg);

        const popup = { dlg, content: dlg.querySelector('.popup-content'), inputControls: dlg.querySelector('.popup-inputs') };
        const options = messageScreenshotOptions({ startId: 'start', endId: 'end' });
        options.onOpening(popup);

        const subtitles = [...popup.content.querySelectorAll('.ds-row-subtitle')].map(el => el.textContent);
        expect(subtitles).toEqual(['0-10', '1-10']);
        options.onClose(popup);
    });

    test('window-tools-dialogs skips disabled sampler checkboxes for Select All state and toggling', async () => {
        const { adaptSamplerSelectList } = await import('../../public/scripts/sillybunny-editor/adapters/window-tools-dialogs.js');

        const root = document.createElement('div');
        root.innerHTML = Array.from({ length: 6 }, (_, i) => `
            <label class="sampler_view_list_item">
                <input id="s-${i}" type="checkbox" name="s-${i}" ${i === 0 ? 'disabled' : 'checked'}>
                <small class="sampler_name">Sampler ${i}</small>
            </label>`).join('');
        document.body.append(root);

        const adapter = adaptSamplerSelectList(root);
        const disabledInput = root.querySelector('#s-0');
        const enabledInputs = adapter.inputs.slice(1);

        expect(adapter.selectAll.checked).toBe(true);
        expect(adapter.selectAll.indeterminate).toBe(false);

        const disabledChanged = jest.fn();
        disabledInput.addEventListener('change', disabledChanged);

        adapter.selectAll.click();
        expect(enabledInputs.every(input => !input.checked)).toBe(true);
        expect(disabledInput.checked).toBe(false);
        expect(disabledChanged).not.toHaveBeenCalled();

        adapter.selectAll.click();
        expect(enabledInputs.every(input => input.checked)).toBe(true);
        expect(disabledInput.checked).toBe(false);
        expect(disabledChanged).not.toHaveBeenCalled();

        adapter.destroy();
    });
});

describe('connection-manager: sillybunny-dialogs and profile-dirty-state fixes', () => {
    test('sillybunny-dialogs disposes folderRow observer on close while keeping select in root, and reads relocated folder delete tooltip', async () => {
        const observerRecords = installMutationObserverTracker();
        const { adaptProfileFolders, profileDialogOptions } = await import('../../public/scripts/extensions/connection-manager/sillybunny-dialogs.js');

        const editRoot = document.createElement('div');
        editRoot.innerHTML = '<h3>Folder:</h3><select id="profile_folder_select"><option value="f1" selected>Work</option></select><h3 data-i18n="Included settings:">Included settings:</h3><label class="checkbox_label"><input type="checkbox" value="api" checked><span>API</span></label><h3 data-i18n="Profile name:">Profile name:</h3>';
        document.body.append(editRoot);
        const select = editRoot.querySelector('#profile_folder_select');
        const options = profileDialogOptions(editRoot, { edit: true });

        const selectObservers = observerRecords.filter(rec => rec.targets.includes(select));
        expect(selectObservers).toHaveLength(1);
        expect(selectObservers[0].disconnected).toBe(false);

        options.onClose();
        expect(selectObservers[0].disconnected).toBe(true);
        expect(editRoot.contains(select)).toBe(true);
        expect(select.value).toBe('f1');

        const folderRoot = document.createElement('div');
        folderRoot.innerHTML = `
            <div class="folder-item" data-folder-id="f1">
                <input class="folder-name-input" value="Work">
                <span class="folder-profile-count">(1)</span>
                <i class="folder-delete-btn" data-sttt--title="Delete Folder"></i>
            </div>
            <input id="new_profile_folder_name">
            <button id="add_new_folder">Add</button>
            <small>Note</small>`;
        document.body.append(folderRoot);
        adaptProfileFolders(folderRoot);
        expect(folderRoot.querySelector('.folder-delete-btn').getAttribute('aria-label')).toBe('Delete Folder');
    });

    test('profile-dirty-state preserves carriedEdits when an unrelated profile is deleted', async () => {
        jest.resetModules();
        const handlers = new Map();
        const settings = {
            connectionManager: {
                selectedProfile: 'p1',
                profiles: [
                    { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o' },
                    { id: 'p2', name: 'Two', mode: 'tc', api: 'ooba', model: 'm' },
                ],
            },
        };
        let liveApi = 'openai';
        await jest.unstable_mockModule(pub('scripts/events.js'), () => ({
            eventSource: {
                on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
                removeListener: (name, fn) => handlers.set(name, (handlers.get(name) ?? []).filter(x => x !== fn)),
            },
            event_types: {
                CONNECTION_PROFILE_UPDATED: 'updated',
                CONNECTION_PROFILE_LOADED: 'loaded',
                CONNECTION_PROFILE_DELETED: 'deleted',
            },
        }));
        await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: jest.fn() }));

        const dirty = await import('../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
        dirty.registerProfileDirtySource({
            readNext: async profile => ({ ...profile, model: 'gpt-5' }),
            readNextInMode: async profile => ({ ...profile }),
            isApplying: () => false,
            getApplySequence: () => 1,
            getMainApi: () => liveApi,
            resolveMainApi: api => (api === 'openai' ? 'openai' : 'textgenerationwebui'),
            saveSelected: async () => true,
            tables: { ccCommands: ['api', 'model'], tcCommands: ['api', 'model'], allowEmpty: [], resolveServiceTier: () => undefined },
        });

        await dirty.captureProfileEdits('text');
        liveApi = 'textgenerationwebui';
        expect(dirty.getCarriedProfileEdits('p1')).not.toBeNull();

        for (const fn of handlers.get('deleted') ?? []) fn({ id: 'p2' });
        expect(dirty.getCarriedProfileEdits('p1')).not.toBeNull();

        for (const fn of handlers.get('deleted') ?? []) fn({ id: 'p1' });
        expect(dirty.getCarriedProfileEdits('p1')).toBeNull();
    });
});

describe('connection-manager/index.js: profile races, fallback signal, and escapeHtml', () => {
    const makeProfile = (id, name, model = 'gpt-4o') => ({
        id,
        name,
        mode: 'cc',
        api: 'openai',
        model,
        exclude: [],
    });

    test('/profile <None> awaits keepValuesOnScriptedLeave and CONNECTION_PROFILE_LOADED before resolving for chained commands', async () => {
        let releaseKeep;
        const keepGate = new Promise(resolve => { releaseKeep = resolve; });
        const timeline = [];

        const { addedCommands, eventSource, event_types, state } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha'), makeProfile('p2', 'Beta', 'gpt-5')],
                    folders: [],
                    favorites: [],
                },
            },
            notice: {
                takeProfileSwitchStart: jest.fn(() => ({ origin: 'scripted', notify: false, previousProfileId: state.extension_settings.connectionManager.selectedProfile })),
            },
            keptValues: {
                keepValuesOnScriptedLeave: jest.fn(async (prev, target) => {
                    timeline.push(`keep-start:${prev}->${target}`);
                    if (target === '') {
                        await keepGate;
                    }
                    timeline.push(`keep-end:${prev}->${target}`);
                }),
            },
        });
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => timeline.push(`loaded:${name}`));

        let noneResolved = false;
        const nonePromise = addedCommands.get('profile').callback({ await: 'true' }, '<None>').then(res => {
            noneResolved = true;
            timeline.push(`returned:${res}`);
            return res;
        });

        await flushMicrotasks();
        expect(noneResolved).toBe(false);

        releaseKeep();
        await expect(nonePromise).resolves.toBe('<None>');
        expect(state.extension_settings.connectionManager.selectedProfile).toBe('');
        expect(timeline).toEqual([
            'keep-start:p1->',
            'keep-end:p1->',
            'loaded:<None>',
            'returned:<None>',
        ]);

        await expect(addedCommands.get('profile').callback({ await: 'true', timeout: '0' }, 'Beta')).resolves.toBe('Beta');
        expect(state.extension_settings.connectionManager.selectedProfile).toBe('p2');
    });

    test('superseded reloadButton skips saveSettings, CONNECTION_PROFILE_LOADED, and Reload/Undo toasts', async () => {
        let releaseReloadModel;
        let modelCall = 0;
        const { eventSource, event_types, mocks } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha', 'm1'), makeProfile('p2', 'Beta', 'm2')],
                    folders: [],
                    favorites: [],
                },
            },
            commands: {
                model: async (_args, value) => {
                    modelCall++;
                    if (modelCall === 1) {
                        await new Promise(resolve => { releaseReloadModel = resolve; });
                    }
                    return value;
                },
            },
        });
        const loaded = [];
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => loaded.push(name));
        mocks.script.saveSettings.mockClear();

        document.getElementById('reload_connection_profile').click();
        await settle();

        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        await settle();

        releaseReloadModel();
        await settle();

        expect(loaded).toEqual(['Beta']);
        expect(mocks.keptNotices.offerProfileReloadUndo).not.toHaveBeenCalled();
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile reloaded', '', expect.anything());
        expect(mocks.script.saveSettings).toHaveBeenCalledTimes(1);

        loaded.length = 0;
        let releaseSaveSettings;
        mocks.script.saveSettings.mockImplementationOnce(() => new Promise(resolve => { releaseSaveSettings = resolve; }));
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();

        select.value = '';
        select.dispatchEvent(new Event('change'));
        await settle();

        releaseSaveSettings();
        await settle();
        expect(loaded).toEqual(['<None>']);
    });

    test('deleteButton emits LOADED(NONE) only when confirmed and the active profile was cleared', async () => {
        const { eventSource, event_types, mocks, state } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha'), makeProfile('p2', 'Beta')],
                    folders: [],
                    favorites: [],
                },
            },
        });
        const loaded = [];
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => loaded.push(name));

        mocks.Popup.show.confirm.mockResolvedValueOnce(0);
        document.getElementById('delete_connection_profile').click();
        await settle();
        expect(loaded).toEqual([]);
        expect(state.extension_settings.connectionManager.profiles).toHaveLength(2);

        mocks.Popup.show.confirm.mockResolvedValueOnce(1);
        document.getElementById('delete_connection_profile').click();
        await settle();
        expect(state.extension_settings.connectionManager.selectedProfile).toBeNull();
        expect(loaded).toEqual(['<None>']);
    });

    test('a profiles-changed announcement redraws the drop-down and emits LOADED(NONE) only when the active profile was cleared', async () => {
        const { eventSource, event_types, state } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha'), makeProfile('p2', 'Beta')],
                    folders: [],
                    favorites: [],
                },
            },
        });
        const loaded = [];
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => loaded.push(name));
        const settings = state.extension_settings.connectionManager;
        const values = () => [...document.getElementById('connection_profiles').options].map(option => option.value);
        expect(values()).toEqual(['', 'p1', 'p2']);

        // What the Manage window leaves behind after it deletes the profile that is not in use.
        settings.profiles = settings.profiles.filter(profile => profile.id !== 'p2');
        document.dispatchEvent(new CustomEvent('sb:connection-profiles-changed', { detail: { clearedSelected: false } }));
        await settle();
        expect(values()).toEqual(['', 'p1']);
        expect(loaded).toEqual([]);

        // And after it deletes the profile in use.
        settings.profiles = [];
        settings.selectedProfile = null;
        document.dispatchEvent(new CustomEvent('sb:connection-profiles-changed', { detail: { clearedSelected: true } }));
        await settle();
        expect(values()).toEqual(['']);
        expect(loaded).toEqual(['<None>']);
    });

    test('/profile-genstream fallback forwards abort signal and onStop handler', async () => {
        const displayShows = [];
        const displayMarkStopped = jest.fn();
        const sendCalls = [];
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        class SpyStreamingDisplay {
            show(opts) { displayShows.push(opts); }
            hide() {}
            updateReasoning() {}
            updateContent() {}
            complete() {}
            markStopped(opts) { displayMarkStopped(opts); }
        }

        const sendRequest = jest.fn((_id, _msgs, _max, opts) => {
            sendCalls.push(opts);
            if (opts.stream) {
                return Promise.reject(new Error('stream unsupported'));
            }
            return Promise.resolve({ content: 'Fallback answer', reasoning: '' });
        });

        const { addedCommands, mocks } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'O\'Brien & "Friends" <1>')],
                    folders: [],
                    favorites: [],
                },
            },
            StreamingDisplay: SpyStreamingDisplay,
            shared: {
                ConnectionManagerRequestService: {
                    sendRequest,
                    getProfileIcon: jest.fn(() => 'fa-server'),
                },
                getProfileServiceTier: jest.fn(() => ''),
            },
        });

        const result = await addedCommands.get('profile-genstream').callback({ stop: 'true' }, 'Hello');
        expect(result).toBe('Fallback answer');
        expect(warnSpy).toHaveBeenCalled();
        expect(sendCalls).toHaveLength(2);
        expect(sendCalls[0].stream).toBe(true);
        expect(sendCalls[0].signal).toBeInstanceOf(AbortSignal);
        expect(sendCalls[1].stream).toBe(false);
        expect(sendCalls[1].signal).toBe(sendCalls[0].signal);
        expect(displayShows).toHaveLength(2);
        expect(typeof displayShows[0].onStop).toBe('function');
        expect(displayShows[1].onStop).toBe(displayShows[0].onStop);

        sendRequest.mockImplementationOnce(() => Promise.reject(new Error('stream unsupported')));
        sendRequest.mockImplementationOnce((_id, _msgs, _max, opts) => new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => reject(new Error('Aborted')));
            void displayShows.at(-1).onStop();
        }));
        const stoppedResult = await addedCommands.get('profile-genstream').callback({ stop: 'true' }, 'Hello again');
        expect(stoppedResult).toBe('');
        expect(displayMarkStopped).toHaveBeenCalledTimes(1);
        expect(mocks.toastr.error).not.toHaveBeenCalled();
    });
});
