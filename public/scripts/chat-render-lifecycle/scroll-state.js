import {
    CHAT_SCROLL_ACTION,
    CHAT_SCROLL_INTENT,
    resolveChatScrollAction,
} from './scroll-intent.js';

export {
    CHAT_SCROLL_ACTION,
    CHAT_SCROLL_INTENT,
} from './scroll-intent.js';

export const CHAT_SCROLL_STATE = Object.freeze({
    PINNED_BOTTOM: 'pinned-bottom',
    USER_READING: 'user-reading',
    STREAMING_FOLLOW: 'streaming-follow',
    ANCHORED_HISTORY: 'anchored-history',
});

const CHAT_SCROLL_STATES = new Set(Object.values(CHAT_SCROLL_STATE));

function normalizeScrollState(state) {
    return CHAT_SCROLL_STATES.has(state) ? state : CHAT_SCROLL_STATE.PINNED_BOTTOM;
}

function resolveNextScrollState({
    currentState,
    intent,
    action,
    autoScrollEnabled,
    isNearBottom,
    isManualScrollSuppressed,
}) {
    if (action.action === CHAT_SCROLL_ACTION.PIN_BOTTOM) {
        return intent === CHAT_SCROLL_INTENT.STREAM_PROGRESS
            ? CHAT_SCROLL_STATE.STREAMING_FOLLOW
            : CHAT_SCROLL_STATE.PINNED_BOTTOM;
    }

    if (action.action === CHAT_SCROLL_ACTION.FORCE_EDGE) {
        return action.edge === 'bottom'
            ? CHAT_SCROLL_STATE.PINNED_BOTTOM
            : CHAT_SCROLL_STATE.USER_READING;
    }

    if (action.action === CHAT_SCROLL_ACTION.PRESERVE_ANCHOR) {
        return CHAT_SCROLL_STATE.ANCHORED_HISTORY;
    }

    if (intent === CHAT_SCROLL_INTENT.MANUAL_SCROLL) {
        return CHAT_SCROLL_STATE.USER_READING;
    }

    if (!autoScrollEnabled || isManualScrollSuppressed || !isNearBottom) {
        switch (intent) {
            case CHAT_SCROLL_INTENT.TAIL_APPEND:
            case CHAT_SCROLL_INTENT.STREAM_PROGRESS:
            case CHAT_SCROLL_INTENT.REPLACE_MESSAGE:
            case CHAT_SCROLL_INTENT.MEDIA_RESIZE:
                return CHAT_SCROLL_STATE.USER_READING;
        }
    }

    return currentState;
}

/**
 * Resolves the chat viewport state transition and its existing scroll action.
 * @param {object} [options] Options.
 * @param {string} [options.state] Current chat scroll state.
 * @param {string} options.intent Render lifecycle intent.
 * @param {boolean} [options.autoScrollEnabled=true] User auto-scroll preference.
 * @param {boolean} [options.isNearBottom=false] Whether the viewport is already near bottom.
 * @param {boolean} [options.hasAnchor=false] Whether an anchor is available for restoration.
 * @param {boolean} [options.isManualScrollSuppressed=false] Whether user scroll/touch suppression is active.
 * @param {string} [options.edge='bottom'] Forced scroll edge for explicit jumps.
 * @returns {{state: string, action: {action: string, reason: string, edge?: string, force?: boolean}}}
 */
export function resolveChatScrollStateTransition({
    state,
    intent,
    autoScrollEnabled = true,
    isNearBottom = false,
    hasAnchor = false,
    isManualScrollSuppressed = false,
    edge = 'bottom',
} = {}) {
    const currentState = normalizeScrollState(state);
    const action = resolveChatScrollAction({
        intent,
        autoScrollEnabled,
        isNearBottom,
        hasAnchor,
        isManualScrollSuppressed,
        edge,
    });

    return {
        state: resolveNextScrollState({
            currentState,
            intent,
            action,
            autoScrollEnabled,
            isNearBottom,
            isManualScrollSuppressed,
        }),
        action,
    };
}

const MOBILE_CHAT_RENDER_MEDIA_QUERY = '(max-width: 1000px)';
const MOBILE_CHAT_RENDER_BATCH_SIZE = 8;
const CHAT_SCROLL_BOTTOM_THRESHOLD_PX = 24;

/**
 * Creates the chat scroll guard: the runtime that decides how the chat follows new text on mobile.
 * It lives in this file, not in a file of its own, because every new file of this folder is one more start-up request.
 * The caller passes accessors, not values. `script.js` creates the guard while the modules that import `script.js`
 * (`RossAscends-mods.js`, `power-user.js`) may still be evaluating, so a value read at creation time can be unset.
 * @param {object} options Options.
 * @param {() => HTMLElement|null|undefined} options.getChatElement Returns the `#chat` element.
 * @param {() => boolean} options.isMobile Tells whether the device is a phone or a tablet.
 * @returns {{
 *   isMobileLayout: () => boolean,
 *   isNearBottom: (threshold?: number) => boolean,
 *   renderBatchSize: (messageCount: number) => number,
 * }}
 */
export function createChatScrollGuard({ getChatElement, isMobile }) {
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

    return { isMobileLayout, isNearBottom, renderBatchSize };
}

const CHAT_SHELL_WHEEL_SURFACE_SELECTOR = '#sheld, #chat_wrapper, #form_sheld, #top-bar, #send_form';

// Same one-line clamp as `utils.js`, which imports `script.js` and so cannot be imported here.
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
