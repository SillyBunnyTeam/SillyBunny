/**
 * Mobile inline message editing lifecycle, viewport-aware framing, and Back dismissal.
 * Keeps inline editors (Roleplay message, Roleplay reasoning, Conversation edit) visible
 * above the virtual keyboard without fighting manual user scroll.
 */

import { BOTTOM_BAR_COMPACT_QUERY } from './sillybunny-editor/breakpoints.js';
import { avoidsAutoTextFocus } from './sillybunny-editor/touch-focus.js';
import { getViewportSnapshot, subscribeViewport } from './viewport-coordinator.js';

export const ROLEPLAY_EDIT_ATTR = 'data-sb-message-editing';
export const ROLEPLAY_DUAL_EDIT_ATTR = 'data-sb-message-editing-dual';
export const CONVERSATION_EDIT_ATTR = 'data-sb-conversation-editing';
export const BACK_STATE_DIRTY_EVENT = 'sb-host-back-state-dirty';
export const INLINE_EDIT_BACK_DISMISS_SYMBOL = Symbol.for('sillybunny.inlineEditBackDismiss');
export const MOBILE_EDIT_SETTLE_DELAYS_MS = Object.freeze([140, 320]);
export const MOBILE_EDIT_SCROLL_PADDING_PX = 8;

const PROGRAMMATIC_SCROLL_GRACE_MS = 120;
const TOUCH_MOMENTUM_WINDOW_MS = 250;

/** @type {Map<string, { dispose: () => void, mode: string, getTextarea: () => HTMLTextAreaElement|null }>} */
const activeSessions = new Map();

function dispatchBackStateDirty(doc) {
    const view = doc?.defaultView ?? globalThis;
    const EventCtor = view?.CustomEvent ?? view?.Event ?? globalThis.Event;
    if (typeof doc?.dispatchEvent === 'function' && typeof EventCtor === 'function') {
        doc.dispatchEvent(new EventCtor(BACK_STATE_DIRTY_EVENT));
    }
}

/**
 * Whether the mobile layout (phones and short landscape touch screens) is active.
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @param {Document|null|undefined} [doc]
 * @returns {boolean}
 */
export function isMobileEditViewport(win = globalThis.window, doc = globalThis.document) {
    if (doc?.documentElement?.dataset?.sbMobileUiMode === 'mobile') {
        return true;
    }
    return Boolean(win?.matchMedia?.(BOTTOM_BAR_COMPACT_QUERY)?.matches);
}

/**
 * Whether inline message editors should actively frame themselves above on-screen keyboards.
 * Applies to mobile viewports and touch-only tablets while leaving fine-pointer desktops untouched.
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @param {Document|null|undefined} [doc]
 * @returns {boolean}
 */
export function shouldFrameInlineMessageEditor(win = globalThis.window, doc = globalThis.document) {
    return isMobileEditViewport(win, doc) || avoidsAutoTextFocus(win);
}

/**
 * Scrolls a capped scrollable textarea to its end so the end-placed caret is immediately visible.
 * @param {HTMLTextAreaElement|null|undefined} textarea
 */
export function scrollTextareaToCaret(textarea) {
    if (!textarea || typeof textarea.scrollHeight !== 'number') {
        return;
    }
    textarea.scrollTop = textarea.scrollHeight;
}

/**
 * Computes the vertical scrollTop delta needed on `scroller` so the edited message header/actions
 * and textarea stay visible inside the scroller above any virtual keyboard.
 *
 * @param {object} params
 * @param {{ top: number, bottom: number, height?: number }} params.scrollerRect
 * @param {{ top: number, bottom: number, height?: number }|null} [params.headerRect]
 * @param {{ top: number, bottom: number, height?: number }} params.textareaRect
 * @param {number|null} [params.visibleViewportTop]
 * @param {number|null} [params.visibleViewportBottom]
 * @param {'above'|'below'} [params.controlsPosition='above']
 * @param {number} [params.paddingPx=MOBILE_EDIT_SCROLL_PADDING_PX]
 * @returns {number}
 */
export function computeInlineEditScrollDelta({
    scrollerRect,
    headerRect = null,
    textareaRect,
    visibleViewportTop = null,
    visibleViewportBottom = null,
    controlsPosition = 'above',
    paddingPx = MOBILE_EDIT_SCROLL_PADDING_PX,
}) {
    if (!scrollerRect || !textareaRect) {
        return 0;
    }

    const effectiveTop = Math.max(
        scrollerRect.top,
        Number.isFinite(visibleViewportTop) ? /** @type {number} */ (visibleViewportTop) : -Infinity,
    ) + paddingPx;
    const effectiveBottom = Math.min(
        scrollerRect.bottom,
        Number.isFinite(visibleViewportBottom) ? /** @type {number} */ (visibleViewportBottom) : Infinity,
    ) - paddingPx;
    const visibleHeight = effectiveBottom - effectiveTop;

    if (!(visibleHeight > 0)) {
        return 0;
    }

    const headerHeight = headerRect ? (headerRect.height ?? (headerRect.bottom - headerRect.top)) : 0;
    const hasHeader = Boolean(headerRect && headerHeight > 0);
    const textareaHeight = textareaRect.height ?? (textareaRect.bottom - textareaRect.top);
    const unitTop = hasHeader ? Math.min(headerRect.top, textareaRect.top) : textareaRect.top;
    const unitBottom = hasHeader ? Math.max(headerRect.bottom, textareaRect.bottom) : textareaRect.bottom;
    const unitHeight = unitBottom - unitTop;

    // Whole edit unit (controls + textarea) fits: bring it cleanly inside the visible band.
    if (unitHeight <= visibleHeight) {
        if (unitBottom > effectiveBottom) {
            return Math.round(unitBottom - effectiveBottom);
        }
        if (unitTop < effectiveTop) {
            return Math.round(unitTop - effectiveTop);
        }
        return 0;
    }

    // Overflow fallback (e.g. dual reasoning+message edit or ultra-short landscape keyboard).
    if (controlsPosition === 'below') {
        if (unitBottom > effectiveBottom) {
            return Math.round(unitBottom - effectiveBottom);
        }
        if (textareaRect.top < effectiveTop && unitBottom < effectiveBottom) {
            return Math.round(Math.max(textareaRect.top - effectiveTop, unitBottom - effectiveBottom));
        }
        return 0;
    }

    if (textareaHeight <= visibleHeight) {
        if (textareaRect.bottom > effectiveBottom) {
            return Math.round(textareaRect.bottom - effectiveBottom);
        }
        if (textareaRect.top < effectiveTop) {
            return Math.round(textareaRect.top - effectiveTop);
        }
        return 0;
    }

    if (textareaRect.bottom > effectiveBottom) {
        return Math.round(textareaRect.bottom - effectiveBottom);
    }
    if (textareaRect.top > effectiveTop) {
        return Math.round(textareaRect.top - effectiveTop);
    }
    return 0;
}

/**
 * Syncs `#sheld` inline-editing data attributes against the live DOM and notifies the Android
 * Back bridge when editor presence changes.
 * @param {Document|null|undefined} [doc]
 * @returns {{ roleplay: boolean, roleplayDual: boolean, conversation: boolean }}
 */
export function syncInlineMessageEditAttributes(doc = globalThis.document) {
    const empty = { roleplay: false, roleplayDual: false, conversation: false };
    if (!doc || typeof doc.querySelector !== 'function') {
        return empty;
    }

    const sheld = typeof doc.getElementById === 'function' ? doc.getElementById('sheld') : null;
    const roleplayMessageEditor = doc.querySelector('#chat #curEditTextarea, #chat .edit_textarea');
    const roleplayReasoningEditor = doc.querySelector('#chat .reasoning_edit_textarea');
    const roleplay = Boolean(roleplayMessageEditor || roleplayReasoningEditor);
    const roleplayDual = Boolean(
        roleplayMessageEditor
        && roleplayReasoningEditor
        && roleplayMessageEditor.closest?.('.mes') === roleplayReasoningEditor.closest?.('.mes'),
    );
    const conversation = Boolean(
        doc.querySelector('.sb-conversation-message.is-editing .sb-conversation-message-edit-textarea'),
    );

    if (sheld) {
        const setToggleAttr = (name, active) => {
            const had = sheld.getAttribute(name) === 'true';
            if (active === had) {
                return false;
            }
            if (active) {
                sheld.setAttribute(name, 'true');
            } else {
                sheld.removeAttribute(name);
            }
            return true;
        };

        const changed = [
            setToggleAttr(ROLEPLAY_EDIT_ATTR, roleplay),
            setToggleAttr(ROLEPLAY_DUAL_EDIT_ATTR, roleplayDual),
            setToggleAttr(CONVERSATION_EDIT_ATTR, conversation),
        ].some(Boolean);

        if (changed) {
            dispatchBackStateDirty(doc);
        }
    }

    return { roleplay, roleplayDual, conversation };
}

function attachBackDismissHandler(textarea, onDismiss, doc) {
    if (!textarea || typeof onDismiss !== 'function') {
        return;
    }

    let dismissInFlight = false;
    textarea[INLINE_EDIT_BACK_DISMISS_SYMBOL] = () => {
        if (dismissInFlight || !textarea.isConnected) {
            return;
        }
        dismissInFlight = true;
        Promise.resolve(onDismiss())
            .catch(error => {
                console.error('[SillyBunny] Inline message edit Back dismissal failed:', error);
            })
            .finally(() => {
                dismissInFlight = false;
                syncInlineMessageEditAttributes(doc);
                dispatchBackStateDirty(doc);
            });
    };
}

function canTextareaScrollInWheelDirection(textarea, deltaY) {
    if (!textarea || !Number.isFinite(deltaY) || deltaY === 0) {
        return false;
    }
    const maxScrollTop = textarea.scrollHeight - textarea.clientHeight;
    if (maxScrollTop <= 1) {
        return false;
    }
    return deltaY > 0 ? textarea.scrollTop < maxScrollTop - 1 : textarea.scrollTop > 1;
}

/**
 * Starts tracking and mobile-framing an active inline message editor.
 *
 * @param {object} options
 * @param {'roleplay'|'conversation'} [options.mode='roleplay']
 * @param {HTMLElement|null} options.scroller
 * @param {HTMLElement|null} options.messageElement
 * @param {HTMLElement|null} [options.headerElement]
 * @param {HTMLTextAreaElement|null} options.textarea
 * @param {'above'|'below'} [options.controlsPosition]
 * @param {(() => void|Promise<void>)|null} [options.onDismiss]
 * @param {Window|typeof globalThis} [options.win]
 * @param {Document|null} [options.doc]
 * @param {{ subscribe: Function, getSnapshot?: Function }|null} [options.viewportCoordinator]
 * @returns {{ frame: () => void, dispose: () => void }}
 */
export function beginInlineMessageEdit({
    mode = 'roleplay',
    scroller,
    messageElement,
    headerElement = null,
    textarea,
    controlsPosition = mode === 'conversation' ? 'below' : 'above',
    onDismiss = null,
    win = globalThis.window,
    doc = globalThis.document,
    viewportCoordinator = null,
} = {}) {
    if (!textarea) {
        return { frame: () => {}, dispose: () => {} };
    }

    attachBackDismissHandler(textarea, onDismiss, doc);
    syncInlineMessageEditAttributes(doc);

    const previous = activeSessions.get(mode);
    if (previous) {
        previous.dispose();
    }

    let disposed = false;
    let activeTextarea = textarea;
    let activeHeader = headerElement;
    let userScrolledAway = false;
    let userInteractedWithTextarea = false;
    let activeTouchOnScroller = false;
    let activeTouchMoved = false;
    let lastTouchDragEndAt = 0;
    let lastProgrammaticScrollAt = 0;
    let pendingFrameId = 0;
    /** @type {Array<ReturnType<typeof setTimeout>>} */
    const settleTimers = [];
    /** @type {Array<() => void>} */
    const cleanups = [];

    const readViewportBounds = () => {
        const snapshot = typeof viewportCoordinator?.getSnapshot === 'function'
            ? viewportCoordinator.getSnapshot()
            : getViewportSnapshot();
        if (!snapshot || !(snapshot.height > 0)) {
            return { visibleViewportTop: null, visibleViewportBottom: null };
        }
        return {
            visibleViewportTop: snapshot.offsetTop ?? 0,
            visibleViewportBottom: (snapshot.offsetTop ?? 0) + snapshot.height,
        };
    };

    const frame = () => {
        if (disposed || !scroller || !activeTextarea) {
            return;
        }
        if (!activeTextarea.isConnected) {
            cleanup();
            return;
        }
        if (!shouldFrameInlineMessageEditor(win, doc) || userScrolledAway) {
            return;
        }

        // Keep an untouched end-placed caret visible after the keyboard shrinks textarea max-height.
        if (
            !userInteractedWithTextarea
            && activeTextarea.selectionStart === activeTextarea.value.length
            && activeTextarea.selectionEnd === activeTextarea.value.length
        ) {
            scrollTextareaToCaret(activeTextarea);
        }

        const scrollerRect = scroller.getBoundingClientRect();
        const textareaRect = activeTextarea.getBoundingClientRect();
        if (!(scrollerRect.height > 0) || !(textareaRect.height > 0)) {
            return;
        }

        const headerRect = activeHeader?.isConnected ? activeHeader.getBoundingClientRect() : null;
        const { visibleViewportTop, visibleViewportBottom } = readViewportBounds();
        const delta = computeInlineEditScrollDelta({
            scrollerRect,
            headerRect,
            textareaRect,
            visibleViewportTop,
            visibleViewportBottom,
            controlsPosition,
        });

        if (Math.abs(delta) > 1) {
            const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const nextScrollTop = Math.min(maxScrollTop, Math.max(0, scroller.scrollTop + delta));
            if (Math.abs(nextScrollTop - scroller.scrollTop) > 0.5) {
                lastProgrammaticScrollAt = Date.now();
                scroller.scrollTop = nextScrollTop;
            }
        }
    };

    const scheduleFrame = () => {
        if (disposed || pendingFrameId) {
            return;
        }
        const raf = typeof win?.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
        if (!raf) {
            frame();
            return;
        }
        pendingFrameId = raf(() => {
            pendingFrameId = 0;
            frame();
        });
    };

    const cleanup = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        if (pendingFrameId && typeof win?.cancelAnimationFrame === 'function') {
            win.cancelAnimationFrame(pendingFrameId);
            pendingFrameId = 0;
        }
        for (const timer of settleTimers) {
            clearTimeout(timer);
        }
        settleTimers.length = 0;
        for (const fn of cleanups) {
            try {
                fn();
            } catch {
                // Best-effort teardown.
            }
        }
        cleanups.length = 0;
        if (activeSessions.get(mode)?.dispose === cleanup) {
            activeSessions.delete(mode);
        }
        syncInlineMessageEditAttributes(doc);
    };

    if (shouldFrameInlineMessageEditor(win, doc)) {
        scrollTextareaToCaret(activeTextarea);
    }

    // Track user-initiated scrolls so reading earlier context while editing never fights the user.
    if (scroller && typeof scroller.addEventListener === 'function') {
        const onTouchStart = () => {
            activeTouchOnScroller = true;
            activeTouchMoved = false;
        };
        const onTouchMove = () => {
            if (activeTouchOnScroller) {
                activeTouchMoved = true;
            }
        };
        const onTouchEnd = () => {
            if (activeTouchMoved) {
                lastTouchDragEndAt = Date.now();
            }
            activeTouchOnScroller = false;
            activeTouchMoved = false;
        };
        const onWheel = (event) => {
            const inActiveTextarea = activeTextarea && event.target instanceof Node && activeTextarea.contains(event.target);
            if (inActiveTextarea && canTextareaScrollInWheelDirection(activeTextarea, event.deltaY)) {
                return;
            }
            userScrolledAway = true;
        };
        const onScroll = () => {
            if (Date.now() - lastProgrammaticScrollAt <= PROGRAMMATIC_SCROLL_GRACE_MS) {
                return;
            }
            if ((activeTouchOnScroller && activeTouchMoved) || Date.now() - lastTouchDragEndAt < TOUCH_MOMENTUM_WINDOW_MS) {
                userScrolledAway = true;
            }
        };

        const passive = { passive: true };
        scroller.addEventListener('touchstart', onTouchStart, passive);
        scroller.addEventListener('touchmove', onTouchMove, passive);
        scroller.addEventListener('touchend', onTouchEnd, passive);
        scroller.addEventListener('touchcancel', onTouchEnd, passive);
        scroller.addEventListener('wheel', onWheel, passive);
        scroller.addEventListener('scroll', onScroll, passive);
        cleanups.push(() => {
            scroller.removeEventListener('touchstart', onTouchStart, passive);
            scroller.removeEventListener('touchmove', onTouchMove, passive);
            scroller.removeEventListener('touchend', onTouchEnd, passive);
            scroller.removeEventListener('touchcancel', onTouchEnd, passive);
            scroller.removeEventListener('wheel', onWheel, passive);
            scroller.removeEventListener('scroll', onScroll, passive);
        });
    }

    if (messageElement && typeof messageElement.addEventListener === 'function') {
        const onFocusIn = (event) => {
            const target = event.target;
            if (!(target instanceof HTMLTextAreaElement)) {
                return;
            }
            if (!target.matches('.edit_textarea, .reasoning_edit_textarea, .sb-conversation-message-edit-textarea')) {
                return;
            }
            activeTextarea = target;
            if (mode === 'roleplay') {
                activeHeader = target.classList.contains('reasoning_edit_textarea')
                    ? messageElement.querySelector('.mes_reasoning_summary')
                    : messageElement.querySelector('.ch_name');
            }
            userScrolledAway = false;
            frame();
            scheduleFrame();
        };
        const onPointerDown = (event) => {
            const target = event.target;
            if (target instanceof Node && activeTextarea?.contains(target)) {
                userInteractedWithTextarea = true;
                if (userScrolledAway) {
                    userScrolledAway = false;
                    scheduleFrame();
                }
            }
        };
        const onTextareaInteraction = (event) => {
            const target = event.target;
            if (target instanceof Node && activeTextarea?.contains(target)) {
                userInteractedWithTextarea = true;
            }
        };
        const passive = { passive: true };
        messageElement.addEventListener('focusin', onFocusIn);
        messageElement.addEventListener('pointerdown', onPointerDown, passive);
        messageElement.addEventListener('touchstart', onTextareaInteraction, passive);
        messageElement.addEventListener('wheel', onTextareaInteraction, passive);
        messageElement.addEventListener('input', onTextareaInteraction, passive);
        messageElement.addEventListener('keydown', onTextareaInteraction, passive);
        cleanups.push(() => {
            messageElement.removeEventListener('focusin', onFocusIn);
            messageElement.removeEventListener('pointerdown', onPointerDown, passive);
            messageElement.removeEventListener('touchstart', onTextareaInteraction, passive);
            messageElement.removeEventListener('wheel', onTextareaInteraction, passive);
            messageElement.removeEventListener('input', onTextareaInteraction, passive);
            messageElement.removeEventListener('keydown', onTextareaInteraction, passive);
        });
    }

    // Subscribe only while editing so idle and streaming paths carry zero listener overhead.
    const subscribe = typeof viewportCoordinator?.subscribe === 'function'
        ? viewportCoordinator.subscribe
        : subscribeViewport;
    const unsubscribeViewport = subscribe(() => {
        if (disposed) {
            return;
        }
        frame();
        // Follow up one frame later so CSS max-height reflow from --sb-shell-available-height settles.
        scheduleFrame();
    });
    if (typeof unsubscribeViewport === 'function') {
        cleanups.push(unsubscribeViewport);
    }

    // Active-only observer clears #sheld attributes if the editor is removed outside normal cancel/save.
    const ObserverCtor = win?.MutationObserver ?? globalThis.MutationObserver;
    const isDomNode = node => Boolean(node && typeof node === 'object' && node.nodeType === 1);
    if (typeof ObserverCtor === 'function' && (isDomNode(messageElement) || isDomNode(scroller))) {
        const observer = new ObserverCtor(() => {
            const state = syncInlineMessageEditAttributes(doc);
            const stillEditing = mode === 'conversation' ? state.conversation : state.roleplay;
            if (!stillEditing) {
                cleanup();
                return;
            }
            if (!activeTextarea.isConnected && mode === 'roleplay') {
                const remaining = doc?.querySelector?.('#chat #curEditTextarea, #chat .edit_textarea, #chat .reasoning_edit_textarea');
                if (remaining instanceof HTMLTextAreaElement) {
                    activeTextarea = remaining;
                    activeHeader = remaining.classList.contains('reasoning_edit_textarea')
                        ? remaining.closest('.mes')?.querySelector('.mes_reasoning_summary') ?? null
                        : remaining.closest('.mes')?.querySelector('.ch_name') ?? null;
                }
            }
        });
        if (isDomNode(messageElement)) {
            observer.observe(messageElement, { childList: true, subtree: true });
        }
        if (isDomNode(scroller) && scroller !== messageElement) {
            observer.observe(scroller, { childList: true });
        }
        cleanups.push(() => observer.disconnect());
    }

    const session = {
        mode,
        frame,
        dispose: cleanup,
        getTextarea: () => activeTextarea,
    };
    activeSessions.set(mode, session);

    if (shouldFrameInlineMessageEditor(win, doc)) {
        frame();
        scheduleFrame();
        const setTimeoutRef = typeof win?.setTimeout === 'function' ? win.setTimeout.bind(win) : setTimeout;
        for (const delay of MOBILE_EDIT_SETTLE_DELAYS_MS) {
            settleTimers.push(setTimeoutRef(() => frame(), delay));
        }
    }

    return { frame, dispose: cleanup };
}

/**
 * Reconciles inline edit state after an editor closes and disposes the active session if no
 * inline editors remain for that mode.
 * @param {'roleplay'|'conversation'} [mode='roleplay']
 * @param {Document|null|undefined} [doc]
 */
export function endInlineMessageEdit(mode = 'roleplay', doc = globalThis.document) {
    const state = syncInlineMessageEditAttributes(doc);
    const stillActive = mode === 'conversation' ? state.conversation : state.roleplay;
    if (!stillActive) {
        activeSessions.get(mode)?.dispose();
    }
}

/**
 * Disposes all tracked inline edit sessions (used in tests).
 */
export function resetInlineMessageEditSessions() {
    for (const session of [...activeSessions.values()]) {
        session.dispose();
    }
    activeSessions.clear();
}
