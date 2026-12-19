/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    BACK_STATE_DIRTY_EVENT,
    CONVERSATION_EDIT_ATTR,
    INLINE_EDIT_BACK_DISMISS_SYMBOL,
    ROLEPLAY_DUAL_EDIT_ATTR,
    ROLEPLAY_EDIT_ATTR,
    beginInlineMessageEdit,
    computeInlineEditScrollDelta,
    endInlineMessageEdit,
    isMobileEditViewport,
    resetInlineMessageEditSessions,
    scrollTextareaToCaret,
    shouldFrameInlineMessageEditor,
    syncInlineMessageEditAttributes,
} from '../../../public/scripts/sillybunny-mobile-message-edit.js';

function createFakeViewportCoordinator(initialSnapshot = { width: 390, height: 844, offsetTop: 0, offsetLeft: 0 }) {
    let snapshot = { ...initialSnapshot };
    const listeners = new Set();
    return {
        getSnapshot: () => snapshot,
        subscribe: (cb) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
        },
        emit(nextSnapshot) {
            snapshot = { ...snapshot, ...nextSnapshot };
            for (const cb of [...listeners]) {
                cb(snapshot, { sources: new Set(['visualViewport']) });
            }
        },
        subscriberCount: () => listeners.size,
    };
}

function setMatchMedia(matchesMap) {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: query => ({ matches: Boolean(matchesMap[query]) }),
    });
}

beforeEach(() => {
    document.body.replaceChildren();
    delete document.documentElement.dataset.sbMobileUiMode;
    setMatchMedia({});
});

afterEach(() => {
    resetInlineMessageEditSessions();
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.replaceChildren();
    delete document.documentElement.dataset.sbMobileUiMode;
});

describe('computeInlineEditScrollDelta', () => {
    test('scrolls down when header and textarea sit below the visible chat bottom', () => {
        const delta = computeInlineEditScrollDelta({
            scrollerRect: { top: 53, bottom: 503, height: 450 },
            headerRect: { top: 581, bottom: 630, height: 49 },
            textareaRect: { top: 632, bottom: 700, height: 68 },
            visibleViewportTop: 0,
            visibleViewportBottom: 504,
            controlsPosition: 'above',
            paddingPx: 8,
        });

        expect(delta).toBe(205);
    });

    test('scrolls up when header is clipped above the chat top', () => {
        const delta = computeInlineEditScrollDelta({
            scrollerRect: { top: 53, bottom: 503, height: 450 },
            headerRect: { top: 10, bottom: 59, height: 49 },
            textareaRect: { top: 61, bottom: 260, height: 199 },
            visibleViewportTop: 0,
            visibleViewportBottom: 504,
            controlsPosition: 'above',
            paddingPx: 8,
        });

        expect(delta).toBe(-51);
    });

    test('returns 0 when both header and textarea are already fully visible', () => {
        const delta = computeInlineEditScrollDelta({
            scrollerRect: { top: 53, bottom: 503, height: 450 },
            headerRect: { top: 96, bottom: 145, height: 49 },
            textareaRect: { top: 147, bottom: 480, height: 333 },
            visibleViewportTop: 0,
            visibleViewportBottom: 504,
            controlsPosition: 'above',
            paddingPx: 8,
        });

        expect(delta).toBe(0);
    });

    test('clamps against visualViewport bottom on wide touch viewports where the scroller extends behind the keyboard', () => {
        const delta = computeInlineEditScrollDelta({
            scrollerRect: { top: 56, bottom: 900, height: 844 },
            headerRect: { top: 520, bottom: 568, height: 48 },
            textareaRect: { top: 570, bottom: 660, height: 90 },
            visibleViewportTop: 0,
            visibleViewportBottom: 540,
            controlsPosition: 'above',
            paddingPx: 8,
        });

        expect(delta).toBe(128);
    });

    test('frames Conversation buttons below textarea when the edit unit overflows', () => {
        const delta = computeInlineEditScrollDelta({
            scrollerRect: { top: 109, bottom: 503, height: 394 },
            headerRect: { top: 560, bottom: 604, height: 44 },
            textareaRect: { top: 150, bottom: 552, height: 402 },
            visibleViewportTop: 0,
            visibleViewportBottom: 504,
            controlsPosition: 'below',
            paddingPx: 8,
        });

        expect(delta).toBe(109);
    });
});

describe('viewport detection and #sheld editing attributes', () => {
    test('detects mobile viewports via data-sb-mobile-ui-mode and coarse touch pointers', () => {
        expect(isMobileEditViewport(window, document)).toBe(false);
        expect(shouldFrameInlineMessageEditor(window, document)).toBe(false);

        document.documentElement.dataset.sbMobileUiMode = 'mobile';
        expect(isMobileEditViewport(window, document)).toBe(true);
        expect(shouldFrameInlineMessageEditor(window, document)).toBe(true);

        delete document.documentElement.dataset.sbMobileUiMode;
        setMatchMedia({ '(pointer: coarse)': true });
        expect(isMobileEditViewport(window, document)).toBe(false);
        expect(shouldFrameInlineMessageEditor(window, document)).toBe(true);
    });

    test('syncInlineMessageEditAttributes toggles Roleplay, dual, and Conversation attrs and emits dirty event on change', () => {
        const sheld = document.createElement('div');
        sheld.id = 'sheld';
        const chat = document.createElement('div');
        chat.id = 'chat';
        const mes = document.createElement('div');
        mes.className = 'mes';
        chat.append(mes);
        sheld.append(chat);
        document.body.append(sheld);

        const dirtyEvents = [];
        document.addEventListener(BACK_STATE_DIRTY_EVENT, () => dirtyEvents.push(true));

        expect(syncInlineMessageEditAttributes(document)).toEqual({ roleplay: false, roleplayDual: false, conversation: false });
        expect(dirtyEvents).toHaveLength(0);

        const editTa = document.createElement('textarea');
        editTa.id = 'curEditTextarea';
        editTa.className = 'edit_textarea';
        mes.append(editTa);

        expect(syncInlineMessageEditAttributes(document)).toEqual({ roleplay: true, roleplayDual: false, conversation: false });
        expect(sheld.getAttribute(ROLEPLAY_EDIT_ATTR)).toBe('true');
        expect(sheld.hasAttribute(ROLEPLAY_DUAL_EDIT_ATTR)).toBe(false);
        expect(dirtyEvents).toHaveLength(1);

        // No duplicate event when state is unchanged.
        syncInlineMessageEditAttributes(document);
        expect(dirtyEvents).toHaveLength(1);

        const reasoningTa = document.createElement('textarea');
        reasoningTa.className = 'reasoning_edit_textarea';
        mes.append(reasoningTa);
        expect(syncInlineMessageEditAttributes(document)).toEqual({ roleplay: true, roleplayDual: true, conversation: false });
        expect(sheld.getAttribute(ROLEPLAY_DUAL_EDIT_ATTR)).toBe('true');
        expect(dirtyEvents).toHaveLength(2);

        editTa.remove();
        reasoningTa.remove();
        expect(syncInlineMessageEditAttributes(document)).toEqual({ roleplay: false, roleplayDual: false, conversation: false });
        expect(sheld.hasAttribute(ROLEPLAY_EDIT_ATTR)).toBe(false);
        expect(sheld.hasAttribute(ROLEPLAY_DUAL_EDIT_ATTR)).toBe(false);
        expect(dirtyEvents).toHaveLength(3);

        const convMsg = document.createElement('div');
        convMsg.className = 'sb-conversation-message is-editing';
        const convTa = document.createElement('textarea');
        convTa.className = 'sb-conversation-message-edit-textarea';
        convMsg.append(convTa);
        sheld.append(convMsg);
        expect(syncInlineMessageEditAttributes(document)).toEqual({ roleplay: false, roleplayDual: false, conversation: true });
        expect(sheld.getAttribute(CONVERSATION_EDIT_ATTR)).toBe('true');
    });
});

describe('beginInlineMessageEdit and endInlineMessageEdit', () => {
    function mountRoleplayEditor({ initialScrollTop = 500, scrollerHeight = 450, headerTop = 580, textareaHeight = 80 } = {}) {
        const sheld = document.createElement('div');
        sheld.id = 'sheld';
        const chat = document.createElement('div');
        chat.id = 'chat';
        const mes = document.createElement('div');
        mes.className = 'mes';
        const header = document.createElement('div');
        header.className = 'ch_name';
        const textarea = document.createElement('textarea');
        textarea.id = 'curEditTextarea';
        textarea.className = 'edit_textarea';
        textarea.value = 'Line 1\nLine 2\nLine 3';
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        mes.append(header, textarea);
        chat.append(mes);
        sheld.append(chat);
        document.body.append(sheld);

        let scrollTop = initialScrollTop;
        let currentScrollerHeight = scrollerHeight;
        let currentTextareaHeight = textareaHeight;
        let textareaScrollHeight = 600;
        let textareaScrollTop = 0;

        Object.defineProperties(chat, {
            scrollTop: {
                configurable: true,
                get: () => scrollTop,
                set: (value) => { scrollTop = value; },
            },
            scrollHeight: { configurable: true, get: () => 2400 },
            clientHeight: { configurable: true, get: () => currentScrollerHeight },
        });
        Object.defineProperties(textarea, {
            scrollHeight: { configurable: true, get: () => textareaScrollHeight },
            scrollTop: {
                configurable: true,
                get: () => textareaScrollTop,
                set: (value) => { textareaScrollTop = value; },
            },
        });

        chat.getBoundingClientRect = () => ({
            top: 53,
            bottom: 53 + currentScrollerHeight,
            height: currentScrollerHeight,
            left: 0,
            right: 390,
            width: 390,
        });
        header.getBoundingClientRect = () => {
            const top = headerTop - (scrollTop - initialScrollTop);
            return { top, bottom: top + 49, height: 49, left: 60, right: 370, width: 310 };
        };
        textarea.getBoundingClientRect = () => {
            const top = headerTop + 51 - (scrollTop - initialScrollTop);
            return { top, bottom: top + currentTextareaHeight, height: currentTextareaHeight, left: 60, right: 350, width: 290 };
        };

        return {
            sheld,
            chat,
            mes,
            header,
            textarea,
            getScrollTop: () => scrollTop,
            setScrollTop: (value) => { scrollTop = value; },
            setKeyboardHeights: ({ scrollerHeight: nextScrollerHeight, textareaHeight: nextTextareaHeight }) => {
                if (nextScrollerHeight !== undefined) currentScrollerHeight = nextScrollerHeight;
                if (nextTextareaHeight !== undefined) currentTextareaHeight = nextTextareaHeight;
            },
            setTextareaScrollHeight: (value) => { textareaScrollHeight = value; },
            getTextareaScrollTop: () => textareaScrollTop,
        };
    }

    test('frames editor on mobile open, re-frames on keyboard viewport shrink, keeps end caret visible, and cleans up on end', () => {
        jest.useFakeTimers();
        document.documentElement.dataset.sbMobileUiMode = 'mobile';
        const coordinator = createFakeViewportCoordinator({ width: 390, height: 844, offsetTop: 0 });
        const env = mountRoleplayEditor({ initialScrollTop: 500, scrollerHeight: 790, headerTop: 620, textareaHeight: 100 });

        beginInlineMessageEdit({
            mode: 'roleplay',
            scroller: env.chat,
            messageElement: env.mes,
            headerElement: env.header,
            textarea: env.textarea,
            viewportCoordinator: coordinator,
        });

        expect(env.sheld.getAttribute(ROLEPLAY_EDIT_ATTR)).toBe('true');
        expect(coordinator.subscriberCount()).toBe(1);
        expect(env.getTextareaScrollTop()).toBe(600);
        // Before keyboard opens, header (620) + textarea (671..771) already fit inside 53..843.
        expect(env.getScrollTop()).toBe(500);

        // Simulate mobile keyboard opening (340px -> visible height 504px, chat height 450px).
        env.setKeyboardHeights({ scrollerHeight: 450, textareaHeight: 100 });
        env.setTextareaScrollHeight(640);
        coordinator.emit({ height: 504 });

        // Unit bottom was 771, effective bottom is 503 - 8 = 495 => scrolled down by 276.
        expect(env.getScrollTop()).toBe(776);
        expect(env.header.getBoundingClientRect().top).toBeGreaterThanOrEqual(53);
        expect(env.textarea.getBoundingClientRect().bottom).toBeLessThanOrEqual(503);
        // Untouched textarea re-scrolled to keep end caret visible after max-height shrink.
        expect(env.getTextareaScrollTop()).toBe(640);

        // Close editor -> cleans up attributes and viewport subscription.
        env.textarea.remove();
        endInlineMessageEdit('roleplay', document);
        expect(env.sheld.hasAttribute(ROLEPLAY_EDIT_ATTR)).toBe(false);
        expect(coordinator.subscriberCount()).toBe(0);
    });

    test('respects manual touch-drag scroll on #chat and resumes framing when tapping back into textarea', () => {
        jest.useFakeTimers();
        document.documentElement.dataset.sbMobileUiMode = 'mobile';
        const coordinator = createFakeViewportCoordinator({ width: 390, height: 504, offsetTop: 0 });
        const env = mountRoleplayEditor({ initialScrollTop: 500, scrollerHeight: 450, headerTop: 580, textareaHeight: 80 });

        beginInlineMessageEdit({
            mode: 'roleplay',
            scroller: env.chat,
            messageElement: env.mes,
            headerElement: env.header,
            textarea: env.textarea,
            viewportCoordinator: coordinator,
        });

        const framedScrollTop = env.getScrollTop();
        expect(framedScrollTop).toBeGreaterThan(500);

        // Wait past programmatic scroll grace, then user manually touch-drags #chat up to read context.
        jest.advanceTimersByTime(200);
        env.chat.dispatchEvent(new Event('touchstart'));
        env.chat.dispatchEvent(new Event('touchmove'));
        env.setScrollTop(120);
        env.chat.dispatchEvent(new Event('scroll'));
        env.chat.dispatchEvent(new Event('touchend'));

        // Subsequent viewport settle events must NOT yank the user back.
        coordinator.emit({ height: 500 });
        jest.advanceTimersByTime(400);
        expect(env.getScrollTop()).toBe(120);

        // Tapping back into the textarea re-enables framing.
        env.textarea.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        jest.advanceTimersByTime(50);
        expect(env.getScrollTop()).toBeGreaterThan(500);
    });

    test('leaves desktop fine-pointer scroll position untouched while wiring Back dismiss guard', async () => {
        const coordinator = createFakeViewportCoordinator({ width: 1440, height: 900, offsetTop: 0 });
        const env = mountRoleplayEditor({ initialScrollTop: 500, scrollerHeight: 450, headerTop: 580, textareaHeight: 80 });

        let resolveDismiss;
        const onDismiss = jest.fn(() => new Promise(resolve => { resolveDismiss = resolve; }));

        beginInlineMessageEdit({
            mode: 'roleplay',
            scroller: env.chat,
            messageElement: env.mes,
            headerElement: env.header,
            textarea: env.textarea,
            onDismiss,
            viewportCoordinator: coordinator,
        });

        expect(env.getScrollTop()).toBe(500);
        expect(typeof env.textarea[INLINE_EDIT_BACK_DISMISS_SYMBOL]).toBe('function');

        // Concurrent Back swipes do not double-trigger onDismiss while confirmation is in flight.
        env.textarea[INLINE_EDIT_BACK_DISMISS_SYMBOL]();
        env.textarea[INLINE_EDIT_BACK_DISMISS_SYMBOL]();
        expect(onDismiss).toHaveBeenCalledTimes(1);

        resolveDismiss();
        await Promise.resolve();
    });

    test('scrollTextareaToCaret sets scrollTop to scrollHeight safely', () => {
        const mock = { scrollTop: 0, scrollHeight: 420 };
        scrollTextareaToCaret(mock);
        expect(mock.scrollTop).toBe(420);
        expect(() => scrollTextareaToCaret(null)).not.toThrow();
    });
});
