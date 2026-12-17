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
let renderTemplateImpl = () => Promise.resolve('<p>Default body.</p>');
let openDialogImpl = null;
let loadListEditorStylesImpl = () => Promise.resolve();
let listEditorCreateImpl = null;
let openHelpTargetImpl = jest.fn();
let rememberHelpReturnImpl = jest.fn();
let takeHelpReturnImpl = () => null;

await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => translateTag(strings, ...values),
    translate: value => value,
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

await jest.unstable_mockModule(pub('scripts/sillybunny-help/help-targets.js'), () => ({
    HELP_TARGETS: [],
    isHelpTarget: () => true,
    getTargetPageName: target => String(target),
    openHelpTarget: (...args) => openHelpTargetImpl(...args),
    rememberHelpReturn: (...args) => rememberHelpReturnImpl(...args),
    takeHelpReturn: (...args) => takeHelpReturnImpl(...args),
}));

function installBasicMatchMedia(matchesFn = () => false) {
    window.matchMedia = jest.fn(query => ({
        media: query,
        matches: matchesFn(query),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    }));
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
    renderTemplateImpl = () => Promise.resolve('<p>Default body.</p>');
    openDialogImpl = null;
    loadListEditorStylesImpl = () => Promise.resolve();
    listEditorCreateImpl = null;
    openHelpTargetImpl = jest.fn();
    rememberHelpReturnImpl = jest.fn();
    takeHelpReturnImpl = () => null;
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

describe('sillybunny-help: help-window, move-runner, and help-views fixes', () => {
    test('move-runner catches rejected page loads without calling move', async () => {
        const { createMoveRunner } = await import('../../../public/scripts/sillybunny-help/move-runner.js');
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

        const { getHelpSections } = await import('../../../public/scripts/sillybunny-help/topics.js');
        const { loadViewBody, topicView } = await import('../../../public/scripts/sillybunny-help/help-views.js');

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

        const { openHelpWindow } = await import('../../../public/scripts/sillybunny-help/help-window.js');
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
