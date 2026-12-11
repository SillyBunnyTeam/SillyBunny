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
