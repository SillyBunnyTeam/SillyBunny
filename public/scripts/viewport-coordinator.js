/**
 * Unified single-read / single-write requestAnimationFrame viewport coordinator.
 *
 * Coalesces `window.visualViewport` (`resize`, `scroll`) and `window` (`resize`,
 * `orientationchange`) notifications into at most one frame callback, tracks
 * geometry deltas against a >= 1px threshold without writing unused CSS custom
 * properties, and fans out the measured snapshot to registered subscribers.
 */

export const VIEWPORT_DELTA_THRESHOLD_PX = 1;
export const VIEWPORT_CSS_DELTA_THRESHOLD_PX = VIEWPORT_DELTA_THRESHOLD_PX;
export const HOST_KEYBOARD_INSET_EVENT = 'sb:host-keyboard-inset';

export const KEYBOARD_OPEN_MIN_HEIGHT_PX = 80;
const KEYBOARD_OPEN_PAN_EPSILON_PX = 2;

const PASSIVE_EVENT_OPTIONS = Object.freeze({ passive: true });
const FOCUS_EVENT_OPTIONS = Object.freeze({ passive: true, capture: true });
const MAX_HOST_KEYBOARD_INSET_PX = 4096;
const KEYBOARD_INSET_PROPERTY = '--sb-keyboard-inset';
const PINCH_ZOOM_SCALE_EPSILON = 0.01;
const ANDROID_HOST_API = Symbol.for('sillybunny.androidHost');
const TEXT_ENTRY_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

let hostKeyboardInsetPx = 0;

/**
 * Returns the latest host-supplied keyboard overlap inset in CSS pixels (used on Android APK
 * WebView where the WebView surface stays constant-size while the IME animates).
 * @returns {number}
 */
export function getHostKeyboardInset() {
    return hostKeyboardInsetPx;
}

function isEventTargetLike(target) {
    return Boolean(
        target
        && typeof target.addEventListener === 'function'
        && typeof target.removeEventListener === 'function',
    );
}

function toFiniteNumber(value, fallback = 0) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
}

/**
 * Performs the single read phase for viewport geometry.
 *
 * @param {object} [options]
 * @param {Window|object|null} [options.win]
 * @param {Document|object|null} [options.doc]
 * @param {VisualViewport|object|null} [options.visualViewport]
 * @returns {{
 *   layoutWidth: number,
 *   layoutHeight: number,
 *   width: number,
 *   height: number,
 *   offsetTop: number,
 *   offsetLeft: number,
 *   scale: number,
 *   keyboardInset: number,
 * }}
 */
export function readViewportSnapshot({
    win = globalThis.window ?? globalThis,
    doc = undefined,
    visualViewport = undefined,
    hostKeyboardInset = undefined,
} = {}) {
    const resolvedDoc = doc !== undefined
        ? doc
        : ((win === (globalThis.window ?? globalThis) ? globalThis.document : win?.document) ?? null);
    const vv = visualViewport !== undefined ? visualViewport : (win?.visualViewport ?? null);
    const docEl = resolvedDoc?.documentElement ?? null;

    const layoutWidth = Math.max(0, toFiniteNumber(win?.innerWidth, 0) || toFiniteNumber(docEl?.clientWidth, 0));
    const innerHeight = toFiniteNumber(win?.innerHeight, 0);
    const clientHeight = toFiniteNumber(docEl?.clientHeight, 0);

    const rawVisualWidth = toFiniteNumber(vv?.width, 0);
    const rawVisualHeight = toFiniteNumber(vv?.height, 0);
    const width = rawVisualWidth > 0 ? rawVisualWidth : layoutWidth;
    const offsetTop = toFiniteNumber(vv?.offsetTop, 0);
    const offsetLeft = toFiniteNumber(vv?.offsetLeft, 0);
    const rawScale = toFiniteNumber(vv?.scale, 1);
    const scale = rawScale > 0 ? rawScale : 1;
    const isPinchZoomed = Math.abs(scale - 1) > PINCH_ZOOM_SCALE_EPSILON;
    // Safari on iOS takes the distance that it pans the page above the keyboard off `innerHeight`. The root's `clientHeight`
    // stays, but it is too short while the browser bars are closed, so the layout viewport has the larger of the two.
    // WebKit shortens `innerHeight` for a pinch-zoom too. Keep `innerHeight` when zoomed, because a zoom must not look like a keyboard.
    const layoutHeight = Math.max(0, isPinchZoomed ? innerHeight || clientHeight : Math.max(innerHeight, clientHeight));
    const baseHeight = rawVisualHeight > 0 ? rawVisualHeight : layoutHeight;
    const resolvedHostInset = hostKeyboardInset !== undefined
        ? Math.max(0, Math.min(MAX_HOST_KEYBOARD_INSET_PX, Math.round(toFiniteNumber(hostKeyboardInset, 0))))
        : hostKeyboardInsetPx;
    const height = resolvedHostInset > 0
        ? Math.min(baseHeight, Math.max(0, layoutHeight - resolvedHostInset - offsetTop))
        : baseHeight;
    const keyboardInset = Math.max(0, layoutHeight - height - offsetTop, resolvedHostInset);

    return {
        layoutWidth,
        layoutHeight,
        width,
        height,
        offsetTop,
        offsetLeft,
        scale,
        keyboardInset,
    };
}

/**
 * The part of the layout viewport that the keyboard does not cover, read fresh from the same source as
 * `readViewportSnapshot()`. In a browser the numbers are those of `visualViewport`; in the Android app, whose
 * WebView never resizes for the keyboard, the host inset shortens `height` instead. `keyboardInset` is the height
 * below `bottom`, which also includes the area under a pinch-zoomed visual viewport, so a caller that must tell a
 * keyboard from a zoom checks `scale` or focus as well.
 *
 * @param {Parameters<typeof readViewportSnapshot>[0]} [options]
 * @returns {{
 *   left: number, top: number, width: number, height: number, right: number, bottom: number,
 *   layoutWidth: number, layoutHeight: number, scale: number, keyboardInset: number,
 * }}
 */
export function getVisibleViewportRect(options = {}) {
    const snapshot = readViewportSnapshot(options);
    const left = Math.max(0, snapshot.offsetLeft);
    const top = Math.max(0, snapshot.offsetTop);
    const width = Math.max(0, snapshot.width);
    const height = Math.max(0, snapshot.height);

    return {
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        layoutWidth: snapshot.layoutWidth,
        layoutHeight: snapshot.layoutHeight,
        scale: snapshot.scale,
        keyboardInset: snapshot.keyboardInset,
    };
}

/**
 * Whether the visible rectangle is much shorter than the layout viewport, or panned down, which is what an
 * on-screen keyboard does. Shorter than `KEYBOARD_OPEN_MIN_HEIGHT_PX` is a browser bar, not a keyboard.
 *
 * @param {{ layoutHeight: number, height: number, top: number }} [rect]
 * @returns {boolean}
 */
export function isKeyboardOpen(rect = getVisibleViewportRect()) {
    return Math.max(0, rect.layoutHeight - rect.height) > KEYBOARD_OPEN_MIN_HEIGHT_PX
        || rect.top > KEYBOARD_OPEN_PAN_EPSILON_PX;
}

/**
 * Whether `element` is a control that raises a text keyboard.
 * @param {Element|null|undefined} element
 * @returns {boolean}
 */
export function isTextEntryElement(element) {
    if (!element || typeof element.tagName !== 'string') {
        return false;
    }
    if (element.isContentEditable) {
        return true;
    }
    if (element.disabled || element.readOnly) {
        return false;
    }
    if (element.tagName === 'TEXTAREA') {
        return true;
    }
    return element.tagName === 'INPUT' && TEXT_ENTRY_INPUT_TYPES.has(String(element.type ?? '').toLowerCase());
}

/**
 * Whether a keyboard covers part of the page: the Android host reports one, or a browser shrank or panned the visible
 * rectangle while a text field has focus. A pinch-zoom shrinks the rectangle as well, so a zoomed page does not count.
 * @param {ReturnType<typeof readViewportSnapshot>} [snapshot]
 * @param {Element|null} [focusedElement]
 * @returns {boolean}
 */
export function isTextKeyboardOpen(snapshot = readViewportSnapshot(), focusedElement = globalThis.document?.activeElement ?? null) {
    return hostKeyboardInsetPx > 0 || (
        isTextEntryElement(focusedElement)
        && Math.abs(snapshot.scale - 1) <= PINCH_ZOOM_SCALE_EPSILON
        && isKeyboardOpen({
            layoutHeight: snapshot.layoutHeight,
            height: snapshot.height,
            top: Math.max(0, snapshot.offsetTop),
        })
    );
}

/**
 * Creates a standalone ViewportCoordinator instance.
 *
 * @param {object} [options]
 * @param {Window|object|null} [options.win=globalThis.window ?? globalThis]
 * @param {Document|object|null} [options.doc=globalThis.document ?? null]
 * @param {VisualViewport|object|null} [options.visualViewport]
 * @param {(cb: FrameRequestCallback) => number} [options.requestAnimationFrameRef]
 * @param {(id: number) => void} [options.cancelAnimationFrameRef]
 * @param {number} [options.deltaThresholdPx=VIEWPORT_CSS_DELTA_THRESHOLD_PX]
 */
export function createViewportCoordinator({
    win = globalThis.window ?? globalThis,
    doc = globalThis.document ?? null,
    visualViewport = undefined,
    requestAnimationFrameRef = undefined,
    cancelAnimationFrameRef = undefined,
    deltaThresholdPx = VIEWPORT_CSS_DELTA_THRESHOLD_PX,
} = {}) {
    const resolveVisualViewport = () => (visualViewport !== undefined ? visualViewport : (win?.visualViewport ?? null));
    const scheduleFrame = (callback) => {
        if (typeof requestAnimationFrameRef === 'function') {
            return requestAnimationFrameRef(callback);
        }
        if (typeof win?.requestAnimationFrame === 'function') {
            return win.requestAnimationFrame(callback);
        }
        if (typeof globalThis.requestAnimationFrame === 'function') {
            return globalThis.requestAnimationFrame(callback);
        }
        return globalThis.setTimeout(() => callback(Date.now()), 0);
    };
    const cancelFrame = (handle) => {
        if (handle === null || handle === undefined) {
            return;
        }
        if (typeof cancelAnimationFrameRef === 'function') {
            cancelAnimationFrameRef(handle);
            return;
        }
        if (typeof win?.cancelAnimationFrame === 'function') {
            win.cancelAnimationFrame(handle);
            return;
        }
        if (typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(handle);
            return;
        }
        globalThis.clearTimeout(handle);
    };

    const threshold = Math.max(0, toFiniteNumber(deltaThresholdPx, VIEWPORT_CSS_DELTA_THRESHOLD_PX));
    /** @type {Set<{ callback: Function, sources: Set<string>|null }>} */
    const subscribers = new Set();

    let attached = false;
    let attachedVisualViewport = null;
    let rafHandle = null;
    let lastEvent = null;
    let pendingEvents = [];
    let pendingSources = new Set();
    let pendingTypes = new Set();
    let lastSnapshot = null;
    let lastCommittedHeight = null;
    let lastCommittedKeyboardInset = null;
    let lastCommittedOffsetTop = null;
    let lastCommittedLayoutWidth = null;
    let lastCommittedLayoutHeight = null;
    let publishedBrowserInset = false;
    let lastBrowserTextKeyboardOpen = false;

    const computeGeometryDeltas = (snapshot) => {
        const heightChanged = lastCommittedHeight === null || Math.abs(snapshot.height - lastCommittedHeight) >= threshold;
        const keyboardInsetChanged = lastCommittedKeyboardInset === null || Math.abs(snapshot.keyboardInset - lastCommittedKeyboardInset) >= threshold;
        const offsetTopChanged = lastCommittedOffsetTop === null || Math.abs(snapshot.offsetTop - lastCommittedOffsetTop) >= threshold;
        const layoutWidthChanged = lastCommittedLayoutWidth === null || Math.abs(snapshot.layoutWidth - lastCommittedLayoutWidth) >= threshold;
        const layoutHeightChanged = lastCommittedLayoutHeight === null || Math.abs(snapshot.layoutHeight - lastCommittedLayoutHeight) >= threshold;

        if (heightChanged) lastCommittedHeight = snapshot.height;
        if (keyboardInsetChanged) lastCommittedKeyboardInset = snapshot.keyboardInset;
        if (offsetTopChanged) lastCommittedOffsetTop = snapshot.offsetTop;
        if (layoutWidthChanged) lastCommittedLayoutWidth = snapshot.layoutWidth;
        if (layoutHeightChanged) lastCommittedLayoutHeight = snapshot.layoutHeight;

        return {
            heightChanged,
            keyboardInsetChanged,
            offsetTopChanged,
            layoutWidthChanged,
            layoutHeightChanged,
            anyChanged: heightChanged || keyboardInsetChanged || offsetTopChanged || layoutWidthChanged || layoutHeightChanged,
        };
    };

    const isBrowserTextKeyboardOpen = (snapshot, focusedElement = doc?.activeElement ?? null) => (
        hostKeyboardInsetPx === 0
        && !(win && Reflect.has(Object(win), ANDROID_HOST_API))
        && isTextKeyboardOpen(snapshot, focusedElement)
    );

    /**
     * Mirrors the keyboard that a browser reports through `visualViewport` onto `--sb-keyboard-inset`, so sheets
     * that are fixed to the bottom of the layout viewport rise above it. The Android host writes the same property
     * itself (`setHostKeyboardInset`), so the host stays the only source whenever it is present.
     * Only a focused text control counts: a pinch-zoom shrinks `visualViewport` as well and must not lift a sheet.
     */
    const publishBrowserKeyboardInset = (snapshot, focusedElement = doc?.activeElement ?? null) => {
        const root = doc?.documentElement ?? null;
        if (!root?.style || hostKeyboardInsetPx > 0 || (win && Reflect.has(Object(win), ANDROID_HOST_API))) {
            return;
        }

        const inset = isTextKeyboardOpen(snapshot, focusedElement) ? Math.round(snapshot.keyboardInset) : 0;
        const value = `${inset}px`;
        const current = root.style.getPropertyValue(KEYBOARD_INSET_PROPERTY) || '0px';
        if (current === value) {
            return;
        }

        root.style.setProperty(KEYBOARD_INSET_PROPERTY, value);
        publishedBrowserInset = inset > 0;
    };

    const handleFocusChange = (event) => {
        const focused = event.type === 'focusout' ? (event.relatedTarget ?? null) : (event.target ?? null);
        const snapshot = readViewportSnapshot({
            win,
            doc,
            visualViewport: attachedVisualViewport ?? resolveVisualViewport(),
        });
        const nextTextKeyboardOpen = isBrowserTextKeyboardOpen(snapshot, focused);
        publishBrowserKeyboardInset(snapshot, focused);
        // Subscribers that read isTextKeyboardOpen() depend on focus state as well as visualViewport events.
        if (nextTextKeyboardOpen !== lastBrowserTextKeyboardOpen) {
            lastBrowserTextKeyboardOpen = nextTextKeyboardOpen;
            enqueueEvent('focus', event.type, event);
        }
    };

    const notifySubscribers = (snapshot, meta) => {
        if (subscribers.size === 0) {
            return;
        }

        for (const entry of Array.from(subscribers)) {
            if (entry.sources && meta.sources.size > 0) {
                let matched = false;
                for (const source of meta.sources) {
                    if (entry.sources.has(source)) {
                        matched = true;
                        break;
                    }
                }
                if (!matched) {
                    continue;
                }
            }

            try {
                entry.callback(snapshot, meta);
            } catch (error) {
                console.error('[ViewportCoordinator] Subscriber error:', error);
            }
        }
    };

    const runFrame = ({ forceEvent = null, forceSource = null, forceType = null } = {}) => {
        rafHandle = null;

        const events = pendingEvents;
        const sources = pendingSources;
        const types = pendingTypes;
        const event = forceEvent ?? lastEvent;

        if (forceSource) {
            sources.add(forceSource);
        }
        if (forceType) {
            types.add(forceType);
        }

        pendingEvents = [];
        pendingSources = new Set();
        pendingTypes = new Set();
        lastEvent = null;

        // Single read phase before any subscriber writes.
        const snapshot = readViewportSnapshot({
            win,
            doc,
            visualViewport: attachedVisualViewport ?? resolveVisualViewport(),
        });
        lastSnapshot = snapshot;
        publishBrowserKeyboardInset(snapshot);
        lastBrowserTextKeyboardOpen = isBrowserTextKeyboardOpen(snapshot);

        // Track >= 1px geometry deltas without writing unused root CSS properties.
        const deltas = computeGeometryDeltas(snapshot);

        const meta = {
            event,
            events,
            sources,
            types,
            deltas,
        };

        notifySubscribers(snapshot, meta);
        return snapshot;
    };

    const enqueueEvent = (source, type, event) => {
        const normalizedEvent = event ?? { type };
        lastEvent = normalizedEvent;
        pendingEvents.push(normalizedEvent);
        pendingSources.add(source);
        pendingTypes.add(type);
        pendingTypes.add(`${source}:${type}`);

        if (rafHandle !== null) {
            return;
        }

        rafHandle = scheduleFrame(() => {
            runFrame();
        });
    };

    const handleVisualViewportResize = (event) => enqueueEvent('visualViewport', 'resize', event);
    const handleVisualViewportScroll = (event) => enqueueEvent('visualViewport', 'scroll', event);
    const handleWindowResize = (event) => enqueueEvent('window', 'resize', event);
    const handleOrientationChange = (event) => enqueueEvent('window', 'orientationchange', event);

    const start = () => {
        if (attached) {
            return false;
        }

        const vv = resolveVisualViewport();
        let attachedAny = false;

        if (isEventTargetLike(vv)) {
            vv.addEventListener('resize', handleVisualViewportResize, PASSIVE_EVENT_OPTIONS);
            vv.addEventListener('scroll', handleVisualViewportScroll, PASSIVE_EVENT_OPTIONS);
            attachedVisualViewport = vv;
            attachedAny = true;
        }

        if (isEventTargetLike(win)) {
            win.addEventListener('resize', handleWindowResize, PASSIVE_EVENT_OPTIONS);
            win.addEventListener('orientationchange', handleOrientationChange, PASSIVE_EVENT_OPTIONS);
            attachedAny = true;
        }

        if (isEventTargetLike(doc)) {
            doc.addEventListener('focusin', handleFocusChange, FOCUS_EVENT_OPTIONS);
            doc.addEventListener('focusout', handleFocusChange, FOCUS_EVENT_OPTIONS);
        }

        attached = attachedAny;
        if (attached) {
            lastBrowserTextKeyboardOpen = isBrowserTextKeyboardOpen(readViewportSnapshot({
                win,
                doc,
                visualViewport: attachedVisualViewport ?? resolveVisualViewport(),
            }));
        }
        return attached;
    };

    const stopListeners = () => {
        if (rafHandle !== null) {
            cancelFrame(rafHandle);
            rafHandle = null;
        }

        pendingEvents = [];
        pendingSources = new Set();
        pendingTypes = new Set();
        lastEvent = null;

        if (!attached) {
            return;
        }

        if (isEventTargetLike(attachedVisualViewport)) {
            attachedVisualViewport.removeEventListener('resize', handleVisualViewportResize, PASSIVE_EVENT_OPTIONS);
            attachedVisualViewport.removeEventListener('scroll', handleVisualViewportScroll, PASSIVE_EVENT_OPTIONS);
        }

        if (isEventTargetLike(win)) {
            win.removeEventListener('resize', handleWindowResize, PASSIVE_EVENT_OPTIONS);
            win.removeEventListener('orientationchange', handleOrientationChange, PASSIVE_EVENT_OPTIONS);
        }

        if (isEventTargetLike(doc)) {
            doc.removeEventListener('focusin', handleFocusChange, FOCUS_EVENT_OPTIONS);
            doc.removeEventListener('focusout', handleFocusChange, FOCUS_EVENT_OPTIONS);
        }

        if (publishedBrowserInset) {
            publishedBrowserInset = false;
            doc?.documentElement?.style?.removeProperty(KEYBOARD_INSET_PROPERTY);
        }
        lastBrowserTextKeyboardOpen = false;

        attachedVisualViewport = null;
        attached = false;
    };

    const subscribe = (callback, options = {}) => {
        if (typeof callback !== 'function') {
            throw new TypeError('subscribeViewport requires a callback function.');
        }

        const sources = Array.isArray(options?.sources) && options.sources.length > 0
            ? new Set(options.sources)
            : null;
        const entry = { callback, sources };
        subscribers.add(entry);

        if (!attached) {
            start();
        }

        if (options?.immediate) {
            const snapshot = readViewportSnapshot({
                win,
                doc,
                visualViewport: attachedVisualViewport ?? resolveVisualViewport(),
            });
            lastSnapshot = snapshot;
            const deltas = computeGeometryDeltas(snapshot);
            try {
                callback(snapshot, {
                    event: { type: 'immediate' },
                    events: [],
                    sources: new Set(['immediate']),
                    types: new Set(['immediate']),
                    deltas,
                });
            } catch (error) {
                console.error('[ViewportCoordinator] Subscriber error:', error);
            }
        }

        let disposed = false;
        return () => {
            if (disposed) {
                return;
            }
            disposed = true;
            subscribers.delete(entry);
            if (subscribers.size === 0) {
                stopListeners();
            }
        };
    };

    const syncNow = () => {
        if (rafHandle !== null) {
            cancelFrame(rafHandle);
            rafHandle = null;
        }
        return runFrame({ forceSource: 'sync', forceType: 'sync' });
    };

    const dispose = () => {
        subscribers.clear();
        stopListeners();
        lastSnapshot = null;
        lastCommittedHeight = null;
        lastCommittedKeyboardInset = null;
        lastCommittedOffsetTop = null;
        lastCommittedLayoutWidth = null;
        lastCommittedLayoutHeight = null;
    };

    const getSnapshot = () => lastSnapshot ?? readViewportSnapshot({
        win,
        doc,
        visualViewport: attachedVisualViewport ?? resolveVisualViewport(),
    });

    const notifyHostKeyboardInset = (insetPx) => {
        enqueueEvent('visualViewport', 'host-ime', { type: 'host-ime', insetPx });
    };

    return {
        start,
        dispose,
        subscribe,
        syncNow,
        notifyHostKeyboardInset,
        getSnapshot,
        isAttached: () => attached,
        hasPendingFrame: () => rafHandle !== null,
        getSubscriberCount: () => subscribers.size,
    };
}

let defaultCoordinator = null;

/**
 * Updates the host-supplied keyboard inset (in CSS px), mirrors it onto `--sb-keyboard-inset`,
 * and schedules one coalesced `ViewportCoordinator` frame for all viewport subscribers.
 * @param {number} insetPx
 * @param {{ doc?: Document|null }} [options]
 * @returns {number}
 */
export function setHostKeyboardInset(insetPx, { doc = globalThis.document ?? null } = {}) {
    const clamped = Math.max(0, Math.min(MAX_HOST_KEYBOARD_INSET_PX, Math.round(toFiniteNumber(insetPx, 0))));
    const root = doc?.documentElement ?? null;
    if (root?.style) {
        const value = `${clamped}px`;
        if (root.style.getPropertyValue(KEYBOARD_INSET_PROPERTY) !== value) {
            root.style.setProperty(KEYBOARD_INSET_PROPERTY, value);
        }
    }
    if (clamped === hostKeyboardInsetPx) {
        return clamped;
    }
    hostKeyboardInsetPx = clamped;
    defaultCoordinator?.notifyHostKeyboardInset(clamped);
    return clamped;
}

/**
 * Returns the shared application ViewportCoordinator singleton.
 */
export function getViewportCoordinator() {
    if (!defaultCoordinator) {
        defaultCoordinator = createViewportCoordinator();
    }
    return defaultCoordinator;
}

/**
 * Registers a subscriber with the shared ViewportCoordinator.
 *
 * @param {(snapshot: ReturnType<typeof readViewportSnapshot>, meta: object) => void} callback
 * @param {object} [options]
 * @returns {() => void} Unsubscribe / teardown function.
 */
export function subscribeViewport(callback, options = {}) {
    return getViewportCoordinator().subscribe(callback, options);
}

/**
 * Returns the latest viewport snapshot from the shared ViewportCoordinator.
 */
export function getViewportSnapshot() {
    return getViewportCoordinator().getSnapshot();
}

/**
 * Disposes and clears the shared default ViewportCoordinator (useful for tests).
 */
export function resetDefaultViewportCoordinator() {
    defaultCoordinator?.dispose();
    defaultCoordinator = null;
    hostKeyboardInsetPx = 0;
}
