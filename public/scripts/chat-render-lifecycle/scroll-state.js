import { getMobileStreamingBottomPinBehavior } from '../mobile-streaming.js';
import { createMobileViewportObserver } from './mobile-viewport.js';

const MOBILE_CHAT_RENDER_MEDIA_QUERY = '(max-width: 1000px)';
const MOBILE_CHAT_RENDER_BATCH_SIZE = 8;
const CHAT_SCROLL_BOTTOM_THRESHOLD_PX = 24;
const MOBILE_SEND_SCROLL_IMMUNITY_MS = 1500;
const MOBILE_SEND_SCROLL_SETTLE_MS = 200;
const MOBILE_CHAT_LOAD_SCROLL_SETTLE_MS = 400;
const MOBILE_CHAT_MANUAL_SCROLL_SUPPRESS_MS = 1400;
const MOBILE_CHAT_VIEWPORT_SCROLL_SUPPRESS_MS = 500;
const MOBILE_CHAT_BOTTOM_PIN_MS = 1500;
const MOBILE_STREAMING_SCROLL_MIN_INTERVAL_MS = 750;
const CHAT_TAP_RESIZE_GRACE_MS = 400;
const CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS = 250;
const CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS = Object.freeze([80, 250, MOBILE_CHAT_LOAD_SCROLL_SETTLE_MS, 900, 1600, 2400]);

/**
 * Creates the chat scroll guard: the runtime that decides how the chat follows new text on mobile.
 * The accessors are read at call time, not at creation, because the chat element and the device check can be unset
 * when the guard is created.
 * @param {object} options Options.
 * @param {() => HTMLElement|null|undefined} options.getChatElement Returns the `#chat` element.
 * @param {() => boolean} options.isMobile Tells whether the device is a phone or a tablet.
 * @param {() => {auto_scroll_chat_to_bottom: boolean}} options.getSettings Returns the user settings.
 * @param {(options?: {behavior?: string}) => void} options.scrollToBottom Writes the bottom scroll.
 * @param {(options?: {waitForFrame?: boolean, force?: boolean, isNearBottom?: boolean}) => void} options.scrollChatToBottom Requests a framed or forced bottom scroll.
 * @param {() => boolean} options.isViewportLifecycleEnabled Tells whether the viewport observer of the render lifecycle is on.
 */
export function createChatScrollGuard({ getChatElement, isMobile, getSettings, scrollToBottom, scrollChatToBottom, isViewportLifecycleEnabled }) {
    // Public until the code that still reads the flags moves in.
    const state = {
        scrollLock: false,
        scrollLockImmunityUntil: 0,
        mobileChatTouchScrolling: false,
        mobileChatManualScrollSuppressedUntil: 0,
        mobileChatBottomPinUntil: 0,
        mobileStreamingBottomPinFrame: 0,
        mobileStreamingBottomPinTimer: /** @type {any} */ (0),
        mobileStreamingBottomPinSettle: false,
        mobileStreamingBottomPinSmooth: false,
        lastMobileStreamingBottomPinAt: 0,
        chatLoadBottomLockUntil: 0,
        chatLoadBottomPinFrame: 0,
        chatLastBottomPinScrollTop: 0,
        lastChatPointerUpAt: 0,
    };

    function isMobileLayout() {
        const isNarrowViewport = window.matchMedia?.(MOBILE_CHAT_RENDER_MEDIA_QUERY)?.matches;
        return Boolean(isNarrowViewport || isMobile());
    }

    function isNearBottom(threshold = CHAT_SCROLL_BOTTOM_THRESHOLD_PX) {
        const element = getChatElement();

        if (!element) {
            return true;
        }

        return Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= threshold;
    }

    function renderBatchSize(messageCount) {
        if (!isMobileLayout()) {
            return messageCount;
        }

        return Math.min(MOBILE_CHAT_RENDER_BATCH_SIZE, messageCount);
    }

    function isChatLoadBottomLockActive() {
        return Date.now() < state.chatLoadBottomLockUntil;
    }

    function clearChatLoadBottomLock() {
        state.chatLoadBottomLockUntil = 0;
        // leaving the load lock means user intent took over; do not let the scroll handler immediately re-arm autoscroll.
        state.scrollLockImmunityUntil = 0;

        if (state.chatLoadBottomPinFrame) {
            cancelAnimationFrame(state.chatLoadBottomPinFrame);
            state.chatLoadBottomPinFrame = 0;
        }
    }

    function pinChatLoadToBottom({ waitForFrame = false } = {}) {
        if (!isChatLoadBottomLockActive()) {
            return false;
        }

        const pin = () => {
            if (!isChatLoadBottomLockActive()) {
                return;
            }

            state.scrollLock = false;
            scrollToBottom();
        };

        if (waitForFrame) {
            if (!state.chatLoadBottomPinFrame) {
                state.chatLoadBottomPinFrame = requestAnimationFrame(() => {
                    state.chatLoadBottomPinFrame = 0;
                    pin();
                });
            }

            return true;
        }

        pin();
        return true;
    }

    function beginChatLoadBottomLock({ durationMs = Math.max(...CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS) + CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS } = {}) {
        state.chatLoadBottomLockUntil = Math.max(state.chatLoadBottomLockUntil, Date.now() + durationMs);
        state.scrollLock = false;
        state.scrollLockImmunityUntil = Math.max(state.scrollLockImmunityUntil, state.chatLoadBottomLockUntil);
        pinChatLoadToBottom();
    }

    function markMobileChatManualScroll({ touchActive = false, suppressMs = MOBILE_CHAT_MANUAL_SCROLL_SUPPRESS_MS } = {}) {
        if (!isMobileLayout()) {
            return;
        }

        state.mobileChatBottomPinUntil = 0;
        clearMobileStreamingBottomPin();

        if (touchActive) {
            state.mobileChatTouchScrolling = true;
        }

        state.mobileChatManualScrollSuppressedUntil = Math.max(state.mobileChatManualScrollSuppressedUntil, Date.now() + suppressMs);
        state.scrollLockImmunityUntil = 0;
    }

    function releaseMobileChatTouchScroll() {
        if (!isMobileLayout()) {
            state.mobileChatTouchScrolling = false;
            return;
        }

        state.mobileChatTouchScrolling = false;
        markMobileChatManualScroll();
    }

    function isMobileChatManualScrollSuppressionActive() {
        return isMobileLayout() && (state.mobileChatTouchScrolling || Date.now() < state.mobileChatManualScrollSuppressedUntil);
    }

    function shouldSuppressMobileChatAutoScroll() {
        if (!isMobileLayout()) {
            return false;
        }

        if (Date.now() < state.mobileChatBottomPinUntil) {
            return false;
        }

        if (state.mobileChatTouchScrolling) {
            return true;
        }

        return Date.now() < state.mobileChatManualScrollSuppressedUntil && !isNearBottom();
    }

    function requestMobileChatBottomPin({ requireNearBottom = true, durationMs = MOBILE_CHAT_BOTTOM_PIN_MS } = {}) {
        if (!isMobileLayout() || state.mobileChatTouchScrolling) {
            return false;
        }

        if (requireNearBottom && !isNearBottom()) {
            return false;
        }

        state.mobileChatBottomPinUntil = Math.max(state.mobileChatBottomPinUntil, Date.now() + durationMs);
        return true;
    }

    function shouldPinMobileChatToBottom() {
        if (!getSettings().auto_scroll_chat_to_bottom || !isMobileLayout() || isMobileChatManualScrollSuppressionActive()) {
            return false;
        }

        return Date.now() < state.mobileChatBottomPinUntil || isNearBottom();
    }

    function pinMobileChatToBottom({ waitForFrame = true, settle = false, immediate = true, behavior = 'auto' } = {}) {
        if (!isMobileLayout()) {
            return;
        }

        state.mobileChatManualScrollSuppressedUntil = 0;
        requestMobileChatBottomPin({ requireNearBottom: false });
        state.scrollLock = false;
        state.scrollLockImmunityUntil = Math.max(state.scrollLockImmunityUntil, Date.now() + MOBILE_SEND_SCROLL_IMMUNITY_MS);

        const pin = () => {
            scrollToBottom({ behavior });
        };

        if (immediate) {
            pin();
        }

        if (waitForFrame) {
            requestAnimationFrame(pin);
        }

        if (settle) {
            setTimeout(() => {
                if (Date.now() < state.mobileChatBottomPinUntil) {
                    pin();
                }
            }, MOBILE_SEND_SCROLL_SETTLE_MS);
        }
    }

    function clearMobileStreamingBottomPinTimer() {
        if (state.mobileStreamingBottomPinTimer) {
            clearTimeout(state.mobileStreamingBottomPinTimer);
            state.mobileStreamingBottomPinTimer = 0;
        }
    }

    function clearMobileStreamingBottomPin() {
        clearMobileStreamingBottomPinTimer();

        if (state.mobileStreamingBottomPinFrame) {
            cancelAnimationFrame(state.mobileStreamingBottomPinFrame);
            state.mobileStreamingBottomPinFrame = 0;
        }

        state.mobileStreamingBottomPinSettle = false;
        state.mobileStreamingBottomPinSmooth = false;
    }

    function requestMobileStreamingBottomPinFrame({ isFinal = false } = {}) {
        state.mobileStreamingBottomPinSettle = state.mobileStreamingBottomPinSettle || isFinal;
        state.mobileStreamingBottomPinSmooth = state.mobileStreamingBottomPinSmooth || !isFinal;

        if (state.mobileStreamingBottomPinFrame) {
            return;
        }

        state.mobileStreamingBottomPinFrame = requestAnimationFrame(() => {
            state.mobileStreamingBottomPinFrame = 0;
            const shouldSettle = state.mobileStreamingBottomPinSettle;
            const behavior = getMobileStreamingBottomPinBehavior({
                isFinal: shouldSettle,
                allowSmooth: state.mobileStreamingBottomPinSmooth,
            });
            state.mobileStreamingBottomPinSettle = false;
            state.mobileStreamingBottomPinSmooth = false;

            if (!shouldPinMobileChatToBottom()) {
                return;
            }

            state.lastMobileStreamingBottomPinAt = Date.now();
            pinMobileChatToBottom({
                waitForFrame: false,
                settle: shouldSettle,
                behavior,
            });
        });
    }

    function scheduleMobileStreamingBottomPin({ isFinal = false } = {}) {
        if (!isMobileLayout()) {
            return false;
        }

        if (isFinal) {
            clearMobileStreamingBottomPinTimer();
            requestMobileStreamingBottomPinFrame({ isFinal: true });
            return true;
        }

        const now = Date.now();
        const elapsed = now - state.lastMobileStreamingBottomPinAt;

        if (elapsed >= MOBILE_STREAMING_SCROLL_MIN_INTERVAL_MS) {
            requestMobileStreamingBottomPinFrame();
            return true;
        }

        if (!state.mobileStreamingBottomPinTimer) {
            state.mobileStreamingBottomPinTimer = setTimeout(() => {
                state.mobileStreamingBottomPinTimer = 0;
                requestMobileStreamingBottomPinFrame();
            }, MOBILE_STREAMING_SCROLL_MIN_INTERVAL_MS - elapsed);
        }

        return false;
    }

    function resetMobileViewportScrollState() {
        state.mobileChatTouchScrolling = false;
        state.mobileChatManualScrollSuppressedUntil = 0;
        state.mobileChatBottomPinUntil = 0;
        clearMobileStreamingBottomPin();
    }

    function getMobileViewportScrollHandler() {
        return () => {
            if (state.mobileChatTouchScrolling || Date.now() < state.mobileChatManualScrollSuppressedUntil) {
                markMobileChatManualScroll({ suppressMs: MOBILE_CHAT_VIEWPORT_SCROLL_SUPPRESS_MS });
            }
        };
    }

    let viewportObserver = null;
    let legacyViewportHandler = null;

    function disposeMobileChatViewportObserver() {
        viewportObserver?.dispose();
        viewportObserver = null;

        if (legacyViewportHandler) {
            window.visualViewport?.removeEventListener('scroll', legacyViewportHandler, { passive: true });
            window.visualViewport?.removeEventListener('resize', legacyViewportHandler, { passive: true });
            legacyViewportHandler = null;
        }
    }

    function resetMobileChatViewportLifecycle() {
        resetMobileViewportScrollState();

        if (isViewportLifecycleEnabled() && viewportObserver) {
            setupMobileChatViewportObserver(getMobileViewportScrollHandler());
        }
    }

    function setupMobileChatViewportObserver(onViewportChange) {
        if (!isViewportLifecycleEnabled()) {
            window.visualViewport?.addEventListener('scroll', onViewportChange, { passive: true });
            window.visualViewport?.addEventListener('resize', onViewportChange, { passive: true });
            legacyViewportHandler = onViewportChange;
            return;
        }

        disposeMobileChatViewportObserver();
        viewportObserver = createMobileViewportObserver({
            onViewportChange,
            onViewportSettle: onViewportChange,
        });
        viewportObserver.start();
    }

    // ponytail: pointerup only — a touch scroll ends in pointercancel, so scrolling never arms the window.
    function isRecentChatTap() {
        return Date.now() - state.lastChatPointerUpAt < CHAT_TAP_RESIZE_GRACE_MS;
    }

    function scrollLoadedChatToBottom() {
        // previous-chat taps can leave the mobile manual-scroll guard active.
        const latestSettleDelay = Math.max(...CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS);
        const bottomLockDurationMs = latestSettleDelay + CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS;
        beginChatLoadBottomLock({ durationMs: bottomLockDurationMs });
        state.scrollLock = false;
        state.scrollLockImmunityUntil = Math.max(state.scrollLockImmunityUntil, state.chatLoadBottomLockUntil);

        if (isMobileLayout()) {
            state.mobileChatManualScrollSuppressedUntil = 0;
            requestMobileChatBottomPin({ requireNearBottom: false, durationMs: bottomLockDurationMs + MOBILE_SEND_SCROLL_SETTLE_MS });
        }

        scrollChatToBottom({ force: true });
        // queue load pins through the lock, because a forced scroll queued for the next frame still runs after the lock ends.
        pinChatLoadToBottom({ waitForFrame: true });

        for (const delayMs of CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS) {
            setTimeout(() => {
                pinChatLoadToBottom({ waitForFrame: true });
            }, delayMs);
        }
    }

    function keepSendScrollAnchored({ settle = false } = {}) {
        const shouldApplyMobileScrollGuards = isMobileLayout();

        if (shouldApplyMobileScrollGuards) {
            state.scrollLock = false;
            state.scrollLockImmunityUntil = Math.max(state.scrollLockImmunityUntil, Date.now() + MOBILE_SEND_SCROLL_IMMUNITY_MS);
        }

        scrollChatToBottom({ waitForFrame: true });

        if (!settle) {
            return;
        }

        setTimeout(() => {
            if (shouldApplyMobileScrollGuards && Date.now() >= state.scrollLockImmunityUntil) {
                return;
            }

            if (shouldApplyMobileScrollGuards) {
                state.scrollLock = false;
            }

            scrollChatToBottom({ waitForFrame: true });
        }, MOBILE_SEND_SCROLL_SETTLE_MS);
    }

    function messageGrowing() {
        if (isMobileLayout()) {
            state.scrollLock = false;
            state.scrollLockImmunityUntil = Math.max(state.scrollLockImmunityUntil, Date.now() + MOBILE_SEND_SCROLL_IMMUNITY_MS);
        }
    }

    function recordBottomPin(scrollTop) {
        state.chatLastBottomPinScrollTop = scrollTop;
    }

    return {
        state,
        isMobileLayout,
        isNearBottom,
        renderBatchSize,
        chatLoadStarted: beginChatLoadBottomLock,
        chatLoaded: scrollLoadedChatToBottom,
        isLoadLockActive: isChatLoadBottomLockActive,
        clearLoadLock: clearChatLoadBottomLock,
        pinLoadToBottom: pinChatLoadToBottom,
        isRecentTap: isRecentChatTap,
        inlineEditOpened: () => markMobileChatManualScroll(),
        markManualScroll: markMobileChatManualScroll,
        releaseTouchScroll: releaseMobileChatTouchScroll,
        isManualScrollActive: isMobileChatManualScrollSuppressionActive,
        isAutoScrollSuppressed: shouldSuppressMobileChatAutoScroll,
        regenerateStarted: () => requestMobileChatBottomPin(),
        shouldFollowOnMobile: shouldPinMobileChatToBottom,
        followBottom: pinMobileChatToBottom,
        streamTick: scheduleMobileStreamingBottomPin,
        userSentMessage: keepSendScrollAnchored,
        messageGrowing,
        getViewportScrollHandler: getMobileViewportScrollHandler,
        resetViewportScrollState: resetMobileViewportScrollState,
        recordBottomPin,
        chatCleared: resetMobileChatViewportLifecycle,
        dispose: disposeMobileChatViewportObserver,
        setupViewportObserver: setupMobileChatViewportObserver,
    };
}

const CHAT_SHELL_WHEEL_SURFACE_SELECTOR = '#sheld, #chat_wrapper, #form_sheld, #top-bar, #send_form';

// Local copy of the shared one-line clamp: importing the shared helper would create an import cycle.
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function isVerticallyScrollableElement(element) {
    if (!(element instanceof HTMLElement)) {
        return false;
    }

    const style = getComputedStyle(element);
    const canScrollY = style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay';

    return canScrollY && element.scrollHeight - element.clientHeight > 1;
}

function getChatShellWheelBoundary(target) {
    if (!(target instanceof Element)) {
        return null;
    }

    return target.closest(CHAT_SHELL_WHEEL_SURFACE_SELECTOR);
}

function isInteractiveShellWheelTarget(target) {
    if (!(target instanceof Element)) {
        return false;
    }

    return Boolean(target.closest([
        '#left-nav-panel',
        '#right-nav-panel',
        '.popup',
        'dialog',
        '.scrollableInner',
        '.inline-drawer-content',
        '.select2-container',
        'input',
        'textarea',
        'select',
        'button',
        'a',
        '[contenteditable="true"]',
    ].join(',')));
}

function getWheelDeltaYPixels(event, scrollElement) {
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        return event.deltaY * scrollElement.clientHeight;
    }

    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        return event.deltaY * 16;
    }

    return event.deltaY;
}

/**
 * Creates the wheel listener that scrolls the chat when the wheel turns over the shell chrome around it.
 * The listener must be non-passive, because it prevents the default scroll of a routed event.
 * @param {object} options Options.
 * @param {() => HTMLElement|null|undefined} options.getChatElement Returns the `#chat` element.
 * @param {() => void} options.onRouted Runs once for each routed wheel event, before the chat scrolls.
 * @returns {(event: WheelEvent) => void}
 */
export function createShellWheelRouter({ getChatElement, onRouted }) {
    function hasScrollableWheelTarget(target, boundaryElement) {
        if (!(target instanceof Element)) {
            return false;
        }

        const chatNode = getChatElement();

        for (let element = target; element && element !== boundaryElement; element = element.parentElement) {
            if (element === chatNode || isVerticallyScrollableElement(element)) {
                return true;
            }
        }

        return false;
    }

    return function routeShellWheelToChat(event) {
        const chatNode = getChatElement();

        if (!(chatNode instanceof HTMLElement) || event.defaultPrevented || event.ctrlKey || event.metaKey) {
            return;
        }

        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
            return;
        }

        if (event.target instanceof Node && chatNode.contains(event.target)) {
            return;
        }

        const shellBoundary = getChatShellWheelBoundary(event.target);
        if (!shellBoundary) {
            return;
        }

        if (isInteractiveShellWheelTarget(event.target)) {
            return;
        }

        if (hasScrollableWheelTarget(event.target, shellBoundary)) {
            return;
        }

        const maxScrollTop = Math.max(0, chatNode.scrollHeight - chatNode.clientHeight);
        if (maxScrollTop <= 0) {
            return;
        }

        const currentScrollTop = chatNode.scrollTop;
        const nextScrollTop = clamp(currentScrollTop + getWheelDeltaYPixels(event, chatNode), 0, maxScrollTop);

        if (Math.abs(nextScrollTop - currentScrollTop) < 1) {
            return;
        }

        onRouted();
        chatNode.scrollTop = nextScrollTop;
        event.preventDefault();
    };
}
