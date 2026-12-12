const MOBILE_CHAT_RENDER_MEDIA_QUERY = '(max-width: 1000px)';
const MOBILE_CHAT_RENDER_BATCH_SIZE = 8;
const CHAT_SCROLL_BOTTOM_THRESHOLD_PX = 24;

/**
 * Creates the chat scroll guard: the runtime that decides how the chat follows new text on mobile.
 * The accessors are read at call time, not at creation, because the chat element and the device check can be unset
 * when the guard is created.
 * @param {object} options Options.
 * @param {() => HTMLElement|null|undefined} options.getChatElement Returns the `#chat` element.
 * @param {() => boolean} options.isMobile Tells whether the device is a phone or a tablet.
 * @returns {{
 *   state: Record<string, number|boolean>,
 *   isMobileLayout: () => boolean,
 *   isNearBottom: (threshold?: number) => boolean,
 *   renderBatchSize: (messageCount: number) => number,
 * }}
 */
export function createChatScrollGuard({ getChatElement, isMobile }) {
    // Public until the code that still reads the flags moves in.
    const state = {
        scrollLock: false,
        scrollLockImmunityUntil: 0,
        mobileChatTouchScrolling: false,
        mobileChatManualScrollSuppressedUntil: 0,
        mobileChatBottomPinUntil: 0,
        mobileStreamingBottomPinFrame: 0,
        mobileStreamingBottomPinTimer: 0,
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

    return { state, isMobileLayout, isNearBottom, renderBatchSize };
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
