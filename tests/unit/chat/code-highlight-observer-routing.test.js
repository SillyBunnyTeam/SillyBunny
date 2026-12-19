/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';

afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('hljs dual IntersectionObserver routing (#chat vs viewport/dialogs vs detached)', () => {
    function buildHljsHarness() {
        const observers = [];
        class FakeIntersectionObserver {
            constructor(callback, options = {}) {
                this.callback = callback;
                this.options = options;
                this.observed = new Set();
                this.disconnected = false;
                observers.push(this);
            }
            observe(el) {
                this.observed.add(el);
            }
            unobserve(el) {
                this.observed.delete(el);
            }
            disconnect() {
                this.disconnected = true;
                this.observed.clear();
            }
            triggerIntersect(el) {
                this.callback([{ isIntersecting: true, target: el }], this);
            }
        }

        const rafQueue = [];
        const highlighted = [];
        const context = vm.createContext({
            window,
            document,
            HTMLElement,
            Map,
            Array,
            Set,
            Object,
            IntersectionObserver: FakeIntersectionObserver,
            requestAnimationFrame: cb => { rafQueue.push(cb); return rafQueue.length; },
            hljs: {
                highlightElement: jest.fn(el => highlighted.push(el)),
                highlightAuto: jest.fn(raw => ({ value: raw, language: 'js' })),
                getLanguage: () => true,
            },
        });
        loadDeclarations(context, 'script.js', [
            'HLJS_AUTO_LANGUAGE_CANDIDATES',
            'HLJS_LARGE_UNLABELED_BLOCK_CHARS',
            'cachedHljsAutoSubset',
            'chatCodeBlockHighlightObserver',
            'chatCodeBlockHighlightRoot',
            'viewportCodeBlockHighlightObserver',
            'pendingCodeBlockHighlights',
            'codeBlockPrintListenerAttached',
            'getHljsAutoLanguageSubset',
            'highlightCodeElementNow',
            'pruneDisconnectedCodeBlockHighlights',
            'flushPendingCodeBlockHighlights',
            'createCodeBlockHighlightObserver',
            'getCodeBlockHighlightObserver',
            'observeConnectedCodeBlock',
            'scheduleCodeElementHighlight',
        ]);
        const scheduleCodeElementHighlight = vm.runInContext('scheduleCodeElementHighlight', context);
        const flushPendingCodeBlockHighlights = vm.runInContext('flushPendingCodeBlockHighlights', context);
        const pruneDisconnectedCodeBlockHighlights = vm.runInContext('pruneDisconnectedCodeBlockHighlights', context);
        const pendingCodeBlockHighlights = vm.runInContext('pendingCodeBlockHighlights', context);
        const flushRaf = () => {
            while (rafQueue.length) rafQueue.shift()();
        };
        return {
            observers,
            highlighted,
            rafQueue,
            pendingCodeBlockHighlights,
            scheduleCodeElementHighlight,
            flushPendingCodeBlockHighlights,
            pruneDisconnectedCodeBlockHighlights,
            flushRaf,
        };
    }

    test('uses root: #chat for #chat nodes, root: null for <dialog> nodes, defers detached nodes to rAF, and recreates #chat observer on #chat replacement', () => {
        const chat1 = document.createElement('div');
        chat1.id = 'chat';
        const dialog = document.createElement('dialog');
        document.body.append(chat1, dialog);

        const harness = buildHljsHarness();

        const chatCode = document.createElement('code');
        harness.scheduleCodeElementHighlight(chatCode);
        expect(harness.observers).toHaveLength(0);
        chat1.append(chatCode);
        harness.flushRaf();

        expect(harness.observers).toHaveLength(1);
        expect(harness.observers[0].options.root).toBe(chat1);
        expect(harness.observers[0].observed.has(chatCode)).toBe(true);
        harness.observers[0].triggerIntersect(chatCode);
        expect(harness.highlighted).toContain(chatCode);

        const dialogCode = document.createElement('code');
        dialog.append(dialogCode);
        harness.scheduleCodeElementHighlight(dialogCode);

        expect(harness.observers).toHaveLength(2);
        expect(harness.observers[1].options.root).toBeUndefined();
        expect(harness.observers[1].observed.has(dialogCode)).toBe(true);
        harness.observers[1].triggerIntersect(dialogCode);
        expect(harness.highlighted).toContain(dialogCode);

        const detachedCode = document.createElement('code');
        harness.scheduleCodeElementHighlight(detachedCode);
        harness.flushRaf();
        expect(harness.highlighted).toContain(detachedCode);

        const chat2 = document.createElement('div');
        chat2.id = 'chat';
        chat1.replaceWith(chat2);
        const chat2Code = document.createElement('code');
        chat2.append(chat2Code);
        harness.scheduleCodeElementHighlight(chat2Code);

        expect(harness.observers[0].disconnected).toBe(true);
        expect(harness.observers).toHaveLength(3);
        expect(harness.observers[2].options.root).toBe(chat2);
        expect(harness.observers[2].observed.has(chat2Code)).toBe(true);
    });

    test('prunes disconnected offscreen code blocks across chat clears, deduplicates detached rescheduling, and preserves pending rAF blocks across beforeprint', () => {
        const chatRoot = document.createElement('div');
        chatRoot.id = 'chat';
        document.body.append(chatRoot);

        const harness = buildHljsHarness();

        const offscreenCode = document.createElement('code');
        chatRoot.append(offscreenCode);
        harness.scheduleCodeElementHighlight(offscreenCode);
        expect(harness.pendingCodeBlockHighlights.has(offscreenCode)).toBe(true);
        expect(harness.observers[0].observed.has(offscreenCode)).toBe(true);

        chatRoot.replaceChildren();
        harness.pruneDisconnectedCodeBlockHighlights();
        expect(harness.pendingCodeBlockHighlights.has(offscreenCode)).toBe(false);
        expect(harness.observers[0].observed.has(offscreenCode)).toBe(false);

        const movingCode = document.createElement('code');
        chatRoot.append(movingCode);
        harness.scheduleCodeElementHighlight(movingCode);
        expect(harness.observers[0].observed.has(movingCode)).toBe(true);
        movingCode.remove();
        harness.scheduleCodeElementHighlight(movingCode);
        harness.scheduleCodeElementHighlight(movingCode);
        expect(harness.observers[0].observed.has(movingCode)).toBe(false);
        expect(harness.rafQueue).toHaveLength(1);

        harness.flushPendingCodeBlockHighlights();
        expect(harness.pendingCodeBlockHighlights.has(movingCode)).toBe(true);

        chatRoot.append(movingCode);
        harness.flushRaf();
        expect(harness.observers[0].observed.has(movingCode)).toBe(true);
        harness.observers[0].triggerIntersect(movingCode);
        expect(harness.highlighted).toContain(movingCode);
    });
});
