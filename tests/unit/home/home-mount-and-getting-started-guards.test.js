/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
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
let openDialogImpl = null;
let loadListEditorStylesImpl = () => Promise.resolve();
let listEditorCreateImpl = null;

await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => translateTag(strings, ...values),
    translate: value => value,
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({
    openDialog: (...args) => openDialogImpl(...args),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-shell.js'), () => ({
    loadListEditorStyles: (...args) => loadListEditorStylesImpl(...args),
    createListEditor: (...args) => listEditorCreateImpl(...args),
    isListEditorCollapsed: ({ viewportMobile, width, collapseAt }) => Boolean(viewportMobile || width < collapseAt),
}));

await jest.unstable_mockModule(pub('scripts/sillybunny-home/getting-started-boot.js'), () => ({}));
await jest.unstable_mockModule(pub('scripts/sillybunny-home/welcome-boot.js'), () => ({}));
await jest.unstable_mockModule(pub('scripts/sillybunny-home/assistants-view.js'), () => ({
    mountAssistants: jest.fn(),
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
    openDialogImpl = null;
    loadListEditorStylesImpl = () => Promise.resolve();
    listEditorCreateImpl = null;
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

        const { mountHome } = await import('../../../public/scripts/sillybunny-home/mount.js');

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

        const { openBundledExtrasWindow } = await import('../../../public/scripts/sillybunny-home/bundled-extras-window.js');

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

        const { createGettingStartedState, getGettingStartedSteps } = await import('../../../public/scripts/sillybunny-home/getting-started.js');
        const { openGettingStartedWindow } = await import('../../../public/scripts/sillybunny-home/getting-started-window.js');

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
        const { createGettingStartedState, getGettingStartedSteps } = await import('../../../public/scripts/sillybunny-home/getting-started.js');
        const { planCompletionToast, showCompletionToast } = await import('../../../public/scripts/sillybunny-home/getting-started-toast.js');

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
