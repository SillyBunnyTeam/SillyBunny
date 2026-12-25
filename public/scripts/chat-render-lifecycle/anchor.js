import { runSettledFrames } from './scheduler.js';

const DEFAULT_MESSAGE_SELECTOR = '.mes[mesid]';
const SAFE_ATTRIBUTE_VALUE_PATTERN = /^[A-Za-z0-9_-]+$/;

function canReadElementRect(element) {
    return Boolean(element && typeof element.getBoundingClientRect === 'function');
}

function isCollapsedBoxRect(rect) {
    return rect.top === 0 && rect.bottom === 0 && rect.width === 0 && rect.height === 0;
}

function getMessageElements(scrollElement, messageSelector = DEFAULT_MESSAGE_SELECTOR) {
    if (!scrollElement || typeof scrollElement.querySelectorAll !== 'function') {
        return [];
    }

    return Array.from(scrollElement.querySelectorAll(messageSelector));
}

function findFirstVisibleMessage(messages, scrollRect) {
    let low = 0;
    let high = messages.length - 1;
    let candidate = null;
    let sawCollapsedBox = false;

    while (low <= high) {
        const mid = (low + high) >>> 1;
        const message = messages[mid];
        if (!canReadElementRect(message)) {
            sawCollapsedBox = true;
            break;
        }
        const rect = message.getBoundingClientRect();
        if (isCollapsedBoxRect(rect)) {
            sawCollapsedBox = true;
            break;
        }
        if (rect.bottom > scrollRect.top) {
            candidate = { message, rect, index: mid };
            high = mid - 1;
        } else {
            low = mid + 1;
        }
    }

    if (!sawCollapsedBox) {
        if (candidate && candidate.rect.top < scrollRect.bottom) {
            return candidate;
        }
        return null;
    }

    // Fall back to a linear scan only when a hidden zero-box node breaks top-to-bottom ordering.
    for (const [index, message] of messages.entries()) {
        if (!canReadElementRect(message)) {
            continue;
        }
        const rect = message.getBoundingClientRect();
        if (rect.bottom > scrollRect.top && rect.top < scrollRect.bottom) {
            return { message, rect, index };
        }
    }

    return null;
}

/**
 * A message whose content `content-visibility: auto` skips is a box of remembered height and paints nothing. The plain
 * check separates it from a message that has no box at all, which fails both checks.
 */
function isContentSkipped(message) {
    const content = message.firstElementChild;
    return typeof content?.checkVisibility === 'function'
        && content.checkVisibility()
        && !content.checkVisibility({ contentVisibilityAuto: true });
}

/**
 * Moves past the skipped messages at the top of the viewport. Safari and Firefox render a skipped message only once it is
 * inside the viewport, and it then grows from its remembered height to its real one. Holding that message's own top
 * still compensates nothing, so the anchor is the first message that the reader could see.
 */
function findFirstPaintedMessage(messages, scrollRect, first) {
    for (let index = first.index; index < messages.length; index++) {
        const message = messages[index];
        if (!canReadElementRect(message)) {
            break;
        }
        const rect = index === first.index ? first.rect : message.getBoundingClientRect();
        if (isCollapsedBoxRect(rect) || rect.top >= scrollRect.bottom) {
            break;
        }
        if (!isContentSkipped(message)) {
            return { message, rect };
        }
    }

    return first;
}

/**
 * Captures the first visible message's viewport-relative offset before DOM mutation.
 * @param {Element} scrollElement Scroll container that owns message elements.
 * @param {object} [options] Options.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 * @returns {{messageId: string, offsetTop: number}|null}
 */
export function captureVisibleMessageAnchor(scrollElement, { messageSelector = DEFAULT_MESSAGE_SELECTOR, keyAttribute = 'mesid' } = {}) {
    if (!canReadElementRect(scrollElement)) {
        return null;
    }

    const scrollRect = scrollElement.getBoundingClientRect();
    const messages = getMessageElements(scrollElement, messageSelector);
    if (messages.length === 0) {
        return null;
    }

    const firstVisible = findFirstVisibleMessage(messages, scrollRect);
    const visible = firstVisible ? findFirstPaintedMessage(messages, scrollRect, firstVisible) : null;
    const anchorElement = visible?.message ?? null;

    if (!anchorElement || typeof anchorElement.getAttribute !== 'function') {
        return null;
    }

    const messageId = anchorElement.getAttribute(keyAttribute);

    if (!messageId) {
        return null;
    }

    return {
        messageId,
        offsetTop: visible.rect.top - scrollRect.top,
    };
}

/**
 * Restores a previously captured message anchor after DOM mutation.
 * @param {Element & {scrollTop: number}} scrollElement Scroll container that owns message elements.
 * @param {{messageId: string, offsetTop: number}|null} anchor Anchor captured before mutation.
 * @param {object} [options] Options.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 */
export function restoreVisibleMessageAnchor(scrollElement, anchor, { messageSelector = DEFAULT_MESSAGE_SELECTOR, keyAttribute = 'mesid' } = {}) {
    if (!canReadElementRect(scrollElement) || !anchor?.messageId || typeof scrollElement.scrollTop !== 'number') {
        return;
    }

    const keyString = String(anchor.messageId);
    let anchorElement = null;
    if (typeof scrollElement.querySelector === 'function' && SAFE_ATTRIBUTE_VALUE_PATTERN.test(keyString) && SAFE_ATTRIBUTE_VALUE_PATTERN.test(keyAttribute)) {
        anchorElement = scrollElement.querySelector(`${messageSelector}[${keyAttribute}="${keyString}"]`);
    }
    if (!anchorElement) {
        anchorElement = getMessageElements(scrollElement, messageSelector)
            .find(message => typeof message.getAttribute === 'function' && message.getAttribute(keyAttribute) === keyString);
    }

    if (!canReadElementRect(anchorElement)) {
        return;
    }

    const scrollRect = scrollElement.getBoundingClientRect();
    const nextOffsetTop = anchorElement.getBoundingClientRect().top - scrollRect.top;
    scrollElement.scrollTop += nextOffsetTop - anchor.offsetTop;
}

/**
 * Re-applies anchor restoration over multiple frames while late layout settles.
 * @param {Element & {scrollTop: number}} scrollElement Scroll container that owns message elements.
 * @param {{messageId: string, offsetTop: number}|null} anchor Anchor captured before mutation.
 * @param {object} [options] Options.
 * @param {number} [options.frames=8] Number of animation frames to settle over.
 * @param {(callback: FrameRequestCallback) => number|void} [options.requestAnimationFrameRef] Frame scheduler.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 */
export async function settleVisibleMessageAnchor(scrollElement, anchor, {
    frames = 8,
    requestAnimationFrameRef = globalThis.requestAnimationFrame,
    messageSelector = DEFAULT_MESSAGE_SELECTOR,
    keyAttribute = 'mesid',
} = {}) {
    if (!anchor || typeof requestAnimationFrameRef !== 'function') {
        return;
    }

    await runSettledFrames(() => restoreVisibleMessageAnchor(scrollElement, anchor, { messageSelector, keyAttribute }), {
        frames,
        requestAnimationFrameRef,
    });
}
