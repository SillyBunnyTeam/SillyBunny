export const OFFSCREEN_MESSAGE_SIZED_CLASS = 'sb-mes-sized';
export const OFFSCREEN_MESSAGE_WIDTH_SETTLE_MS = 250;

function assertOffscreenMessageTrackerOptions({
    container,
    ResizeObserverImpl,
    setTimeoutRef,
    clearTimeoutRef,
}) {
    if (!container || typeof container.querySelectorAll !== 'function') {
        throw new TypeError('createOffscreenMessageTracker requires a container element.');
    }

    if (typeof ResizeObserverImpl !== 'function') {
        throw new TypeError('createOffscreenMessageTracker requires ResizeObserverImpl to be a constructor.');
    }

    if (typeof setTimeoutRef !== 'function') {
        throw new TypeError('createOffscreenMessageTracker requires setTimeoutRef to be a function.');
    }

    if (typeof clearTimeoutRef !== 'function') {
        throw new TypeError('createOffscreenMessageTracker requires clearTimeoutRef to be a function.');
    }
}

/**
 * Marks chat messages once the browser has laid them out, so CSS can let off-screen history skip
 * rendering while `contain-intrinsic-size: auto` holds each skipped message at its real height.
 * A container width change clears every mark until the width settles, so messages lay out again
 * at the new width instead of keeping heights remembered at the old one.
 * @param {object} options Options.
 * @param {Element} options.container Scroll container that owns the message elements.
 * @param {ResizeObserver} [options.ResizeObserverImpl=globalThis.ResizeObserver] ResizeObserver constructor.
 * @param {string} [options.sizedClass=OFFSCREEN_MESSAGE_SIZED_CLASS] Class added to laid-out messages.
 * @param {string} [options.messageSelector=':scope > .mes'] Selector for tracked messages inside the container.
 * @param {number} [options.widthSettleMs=OFFSCREEN_MESSAGE_WIDTH_SETTLE_MS] Quiet time after a width change before marking again.
 * @param {(callback: () => void, delay: number) => number|object} [options.setTimeoutRef=globalThis.setTimeout] Timer function.
 * @param {(handle: number|object) => void} [options.clearTimeoutRef=globalThis.clearTimeout] Timer clear function.
 * @returns {{track: (message: Element) => boolean, untrack: (message: Element) => void, dispose: () => void}}
 */
export function createOffscreenMessageTracker({
    container,
    ResizeObserverImpl = globalThis.ResizeObserver,
    sizedClass = OFFSCREEN_MESSAGE_SIZED_CLASS,
    messageSelector = ':scope > .mes',
    widthSettleMs = OFFSCREEN_MESSAGE_WIDTH_SETTLE_MS,
    setTimeoutRef = globalThis.setTimeout,
    clearTimeoutRef = globalThis.clearTimeout,
    transitionHost = typeof container?.closest === 'function' ? container.closest('#sheld') : null,
} = {}) {
    assertOffscreenMessageTrackerOptions({
        container,
        ResizeObserverImpl,
        setTimeoutRef,
        clearTimeoutRef,
    });

    let containerWidth = null;
    let settleTimer = null;
    let transitionFallbackTimer = null;
    let pendingTransitionWidth = null;
    let transitionEndBound = false;
    let isDisposed = false;

    const isDockTransitioning = () => Boolean(transitionHost?.hasAttribute?.('data-sb-dock-moving'));

    const messageObserver = new ResizeObserverImpl(entries => {
        // Marks wait for the width to settle; rearm() observes the messages again afterwards.
        if (settleTimer !== null) {
            return;
        }

        for (const entry of entries) {
            const message = entry.target;

            // Zero height means no layout yet (for example a hidden chat), so there is no real height to remember.
            if (!message?.isConnected || !(Number(entry.contentRect?.height) > 0)) {
                continue;
            }

            message.classList.add(sizedClass);
            messageObserver.unobserve(message);
        }
    });

    const rearm = () => {
        settleTimer = null;

        if (isDisposed) {
            return;
        }

        for (const message of container.querySelectorAll(messageSelector)) {
            if (message.classList.contains(sizedClass)) {
                continue;
            }

            // A fresh observation reports the message again once it has its new-width layout.
            messageObserver.unobserve(message);
            messageObserver.observe(message);
        }
    };

    const clearMarksUntilWidthSettles = () => {
        for (const message of container.querySelectorAll(messageSelector)) {
            if (message.classList.contains(sizedClass)) {
                message.classList.remove(sizedClass);
            }
        }

        if (settleTimer !== null) {
            clearTimeoutRef(settleTimer);
        }

        settleTimer = setTimeoutRef(rearm, widthSettleMs);
    };

    const detachDockTransitionListeners = () => {
        if (transitionFallbackTimer !== null) {
            clearTimeoutRef(transitionFallbackTimer);
            transitionFallbackTimer = null;
        }

        if (transitionEndBound && transitionHost?.removeEventListener) {
            transitionHost.removeEventListener('transitionend', onDockTransitionEnd);
            transitionEndBound = false;
        }
    };

    const flushDockTransition = (overrideWidth = null) => {
        detachDockTransitionListeners();

        if (isDisposed) {
            pendingTransitionWidth = null;
            return;
        }

        const measuredWidth = Number(overrideWidth ?? pendingTransitionWidth);
        pendingTransitionWidth = null;

        if (!(measuredWidth > 0)) {
            return;
        }

        if (containerWidth !== null && Math.abs(measuredWidth - containerWidth) >= 1) {
            clearMarksUntilWidthSettles();
        }

        containerWidth = measuredWidth;
    };

    function onDockTransitionEnd(event) {
        if (event?.target && transitionHost && event.target !== transitionHost) {
            return;
        }
        if (event?.propertyName && event.propertyName !== 'width' && event.propertyName !== 'transform') {
            return;
        }
        const rectWidth = Number(container.getBoundingClientRect?.().width);
        flushDockTransition(rectWidth > 0 ? rectWidth : pendingTransitionWidth);
    }

    const pauseUntilDockTransitionEnds = (width) => {
        pendingTransitionWidth = width;

        if (!transitionEndBound && transitionHost?.addEventListener) {
            transitionHost.addEventListener('transitionend', onDockTransitionEnd);
            transitionEndBound = true;
        }

        if (transitionFallbackTimer !== null) {
            clearTimeoutRef(transitionFallbackTimer);
        }

        // Guard against interrupted or cancelled transitions that never emit transitionend.
        transitionFallbackTimer = setTimeoutRef(() => {
            transitionFallbackTimer = null;
            if (!isDockTransitioning()) {
                const rectWidth = Number(container.getBoundingClientRect?.().width);
                flushDockTransition(rectWidth > 0 ? rectWidth : pendingTransitionWidth);
            } else {
                flushDockTransition(pendingTransitionWidth);
            }
        }, Math.max(widthSettleMs, 350));
    };

    const containerObserver = new ResizeObserverImpl(entries => {
        const width = Number(entries.at(-1)?.contentRect?.width);

        // A hidden chat keeps its marks: remembered heights still fit if it shows again at the same width.
        if (isDisposed || !(width > 0)) {
            return;
        }

        // During a side-panel dock transition, preserve content-visibility marks across intermediate animation frames
        // and invalidate once at transitionend so the full chat history does not reflow every frame.
        if (isDockTransitioning()) {
            if (containerWidth === null) {
                containerWidth = width;
            } else {
                pauseUntilDockTransitionEnds(width);
            }
            return;
        }

        if (pendingTransitionWidth !== null || transitionEndBound) {
            flushDockTransition(width);
            return;
        }

        if (containerWidth !== null && Math.abs(width - containerWidth) >= 1) {
            clearMarksUntilWidthSettles();
        }

        containerWidth = width;
    });

    containerObserver.observe(container);

    const track = (message) => {
        if (isDisposed || !message?.classList || message.classList.contains(sizedClass)) {
            return false;
        }

        messageObserver.observe(message);
        return true;
    };

    const untrack = (message) => {
        if (message) {
            messageObserver.unobserve(message);
        }
    };

    const dispose = () => {
        isDisposed = true;
        pendingTransitionWidth = null;
        detachDockTransitionListeners();

        if (settleTimer !== null) {
            clearTimeoutRef(settleTimer);
            settleTimer = null;
        }

        messageObserver.disconnect();
        containerObserver.disconnect();
    };

    return {
        track,
        untrack,
        dispose,
    };
}

function isAbsoluteAvatarUrl(path) {
    return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(String(path ?? ''));
}

function ensureAvatarPath(path) {
    const normalizedPath = String(path ?? '').trim();
    if (!normalizedPath || isAbsoluteAvatarUrl(normalizedPath)) {
        return normalizedPath;
    }

    return normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
}

/**
 * Copies the avatar of each chat message into CSS variables and `data-avatar*` attributes on the message, so the chat
 * styles can draw the avatar from the message itself. A mutation observer on the chat container keeps new and changed
 * avatars in step, and a `sb:chat-style-updated` event refreshes every message.
 * @param {object} options Options.
 * @param {typeof import('../../script.js').parseAvatarSource} options.parseAvatarSource Splits an avatar url into its kind, file and original url.
 * @param {typeof import('../../script.js').getThumbnailUrl} options.getThumbnailUrl Builds the thumbnail url of an avatar or persona file.
 * @param {Document} [options.documentRef=globalThis.document] Document that holds the messages and gets the style event.
 * @param {() => Element|null} [options.getContainer] Returns the chat container. It can be missing while the page boots.
 * @param {() => string} [options.getOrigin] Returns the origin that is cut from the front of an avatar url.
 * @param {typeof MutationObserver} [options.MutationObserverImpl=globalThis.MutationObserver] MutationObserver constructor.
 * @param {(callback: () => void, delay: number) => number|object} [options.setTimeoutRef=globalThis.setTimeout] Timer function.
 * @param {(handle: number|object) => void} [options.clearTimeoutRef=globalThis.clearTimeout] Timer clear function.
 * @param {number} [options.retryDelayMs=150] Wait before `start()` looks for a missing chat container again.
 * @returns {{update: (root?: Element|Document) => void, start: () => void, dispose: () => void}}
 */
export function createMessageAvatarSync({
    parseAvatarSource,
    getThumbnailUrl,
    documentRef = globalThis.document,
    getContainer = () => documentRef?.getElementById('chat'),
    getOrigin = () => globalThis.location?.origin ?? '',
    MutationObserverImpl = globalThis.MutationObserver,
    setTimeoutRef = globalThis.setTimeout,
    clearTimeoutRef = globalThis.clearTimeout,
    retryDelayMs = 150,
}) {
    const sourceCache = new WeakMap();
    let observer = null;
    let debounceTimer = null;
    let retryTimer = null;
    let styleListenerAttached = false;
    const onChatStyleUpdated = () => scheduleUpdate(0);

    function stripAvatarOrigin(url) {
        const normalizedUrl = String(url ?? '').trim();
        if (!normalizedUrl) {
            return '';
        }

        const origin = getOrigin();
        return normalizedUrl.startsWith(origin)
            ? normalizedUrl.slice(origin.length)
            : normalizedUrl;
    }

    function getChatAvatarSources(rawSrc) {
        const source = ensureAvatarPath(stripAvatarOrigin(rawSrc));
        const avatarInfo = parseAvatarSource(source);
        if (!avatarInfo) {
            return { display: '', thumb: '', original: '' };
        }

        const { type, file, original } = avatarInfo;
        const isThumbnail = Object.prototype.hasOwnProperty.call(avatarInfo, 'preset');
        const thumb = type === 'avatar' || type === 'persona'
            ? (isThumbnail ? source : getThumbnailUrl(type, file))
            : ensureAvatarPath(file);

        return {
            display: source || thumb,
            thumb: stripAvatarOrigin(thumb),
            original: stripAvatarOrigin(ensureAvatarPath(original)),
        };
    }

    function formatAvatarCssUrl(url) {
        const normalizedUrl = stripAvatarOrigin(url);
        return normalizedUrl ? `url(${JSON.stringify(normalizedUrl)})` : '';
    }

    /**
     * Writes the avatar variables of one message, or of every message under a container.
     * @param {Element|Document} [root] Message, container or document to update.
     */
    function update(root = documentRef) {
        const messages = root instanceof HTMLElement && root.matches('.mes')
            ? [root]
            : Array.from(root?.querySelectorAll?.('.mes') ?? []);

        for (const message of messages) {
            if (!(message instanceof HTMLElement)) {
                continue;
            }

            const avatarImg = message.querySelector('.avatar img');
            if (!(avatarImg instanceof HTMLImageElement)) {
                continue;
            }

            const src = avatarImg.getAttribute('src') || avatarImg.getAttribute('data-src') || avatarImg.currentSrc;
            const thumbnailSrc = avatarImg.getAttribute('data-thumbnail-src');
            const originalSrc = avatarImg.getAttribute('data-original-src');
            const cachedSources = sourceCache.get(message);
            if (cachedSources?.src === src
                && cachedSources.thumbnailSrc === thumbnailSrc
                && cachedSources.originalSrc === originalSrc) {
                continue;
            }
            sourceCache.set(message, { src, thumbnailSrc, originalSrc });

            const srcSources = getChatAvatarSources(src);
            const thumbnailSources = getChatAvatarSources(thumbnailSrc);
            const originalSources = getChatAvatarSources(originalSrc);
            const displayUrl = srcSources.display || thumbnailSources.display || originalSources.display;
            const thumbUrl = thumbnailSources.display || srcSources.thumb || displayUrl;
            const originalUrl = originalSources.display || srcSources.original || thumbnailSources.original || displayUrl;

            if (!displayUrl && !thumbUrl && !originalUrl) {
                continue;
            }

            message.dataset.avatarThumb = thumbUrl;
            message.dataset.avatarOriginal = originalUrl;
            message.dataset.avatar = displayUrl;
            message.style.setProperty('--sb-message-avatar', formatAvatarCssUrl(displayUrl));
            message.style.setProperty('--mes-avatar-thumb-url', formatAvatarCssUrl(thumbUrl));
            message.style.setProperty('--mes-avatar-original-url', formatAvatarCssUrl(originalUrl));
            message.style.setProperty('--mes-avatar-url', formatAvatarCssUrl(displayUrl));
        }
    }

    function scheduleUpdate(delay = 80) {
        if (debounceTimer !== null) {
            clearTimeoutRef(debounceTimer);
            debounceTimer = null;
        }
        debounceTimer = setTimeoutRef(() => {
            debounceTimer = null;
            update();
        }, delay);
    }

    function start() {
        update();

        if (observer !== null) {
            return;
        }

        const chatContainer = getContainer();
        if (!(chatContainer instanceof HTMLElement)) {
            if (retryTimer === null) {
                retryTimer = setTimeoutRef(() => {
                    retryTimer = null;
                    start();
                }, retryDelayMs);
            }
            return;
        }

        if (retryTimer !== null) {
            clearTimeoutRef(retryTimer);
            retryTimer = null;
        }

        observer = new MutationObserverImpl(records => {
            for (const record of records) {
                if (record.type === 'attributes') {
                    if (record.target instanceof Element && record.target.closest('.avatar')) {
                        scheduleUpdate();
                        return;
                    }
                    continue;
                }
                if (record.target === chatContainer) {
                    scheduleUpdate();
                    return;
                }
                for (const node of record.addedNodes) {
                    if (node instanceof Element && (node.classList.contains('mes') || node.classList.contains('avatar') || node.closest('.avatar') || node.querySelector?.('.avatar'))) {
                        scheduleUpdate();
                        return;
                    }
                }
            }
        });
        observer.observe(chatContainer, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src', 'data-src', 'data-thumbnail-src', 'data-original-src'],
        });

        if (!styleListenerAttached && typeof documentRef?.addEventListener === 'function') {
            documentRef.addEventListener('sb:chat-style-updated', onChatStyleUpdated);
            styleListenerAttached = true;
        }
    }

    function dispose() {
        observer?.disconnect();
        observer = null;
        if (debounceTimer !== null) {
            clearTimeoutRef(debounceTimer);
            debounceTimer = null;
        }
        if (retryTimer !== null) {
            clearTimeoutRef(retryTimer);
            retryTimer = null;
        }
        if (styleListenerAttached) {
            documentRef?.removeEventListener?.('sb:chat-style-updated', onChatStyleUpdated);
            styleListenerAttached = false;
        }
    }

    return { update, start, dispose };
}
