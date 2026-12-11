function isPanelStyle(style) {
    return style.dataset?.sbPanelStyle !== undefined
        || Boolean(style.hasAttribute?.('data-sb-panel-style'))
        || (typeof style.getAttribute === 'function' && style.getAttribute('data-sb-panel-style') !== null);
}

/**
 * @param {object} [options]
 * @param {boolean} [options.includePanels=false] Panel sheets wait for their panel, which loads them through
 * `loadStylesheetAsync()`. A caller that asks for every sheet through the page functions below gets those too.
 */
function activateDeferredStyles({ includePanels = false } = {}) {
    const styles = document.querySelectorAll('link[data-sb-deferred-style]');

    for (const style of styles) {
        if ((!includePanels && isPanelStyle(style)) || style.dataset.sbStyleActivated === 'true') {
            continue;
        }

        const deferredHref = style.getAttribute?.('data-sb-href') ?? style.dataset?.sbHref;
        const currentHref = style.getAttribute?.('href') || style.href;
        if (!currentHref && deferredHref) {
            if (style.setAttribute) {
                style.setAttribute('href', deferredHref);
            } else {
                style.href = deferredHref;
            }
        }
        if (!(style.getAttribute?.('href') || style.href)) {
            continue;
        }

        // SillyBunny: retain settled state for consumers that subscribe after idle activation
        style.dataset.sbStyleState = 'loading';
        style.addEventListener('load', () => {
            style.dataset.sbStyleState = 'loaded';
            style.dataset.loaded = 'true';
        }, { once: true });
        style.addEventListener('error', () => {
            style.dataset.sbStyleState = 'error';
            style.dataset.loaded = 'false';
        }, { once: true });
        style.dataset.sbStyleActivated = 'true';
        // SillyBunny: media is set before rel, because the first request starts at the rel change and a later media change restarts it in WebKit.
        style.media = style.getAttribute?.('data-sb-media') || style.dataset?.sbMedia || style.getAttribute?.('media') || style.media || 'all';
        style.rel = 'stylesheet';
    }
}

function activateAllDeferredStyles() {
    activateDeferredStyles({ includePanels: true });
}

function scheduleIdleWork(callback) {
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(callback, { timeout: 2500 });
        return;
    }

    if (typeof window.setTimeout === 'function') {
        window.setTimeout(callback, 1200);
    }
}

let postReadyActivationScheduled = false;
let fallbackTimer = null;

function clearFallbackTimer() {
    if (fallbackTimer !== null && typeof window.clearTimeout === 'function') {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
    }
}

function schedulePostAppReadyActivation() {
    if (postReadyActivationScheduled) {
        return;
    }

    postReadyActivationScheduled = true;
    clearFallbackTimer();
    scheduleIdleWork(() => activateDeferredStyles());
}

/**
 * The marks that start the idle activation. `sb-app-ready` ends a normal start. A first run holds startup on the
 * Welcome dialog until the persona has a name, and a start that fails never reaches `sb-app-ready`, so the Welcome
 * dialog (`sb-welcome-shown`, made where it opens) and the timer below start the activation as well.
 */
const ACTIVATION_MARKS = Object.freeze(['sb-app-ready', 'sb-welcome-shown']);
/** Initial wait after `load` before activating deferred sheets when neither readiness mark has arrived. */
const ACTIVATION_FALLBACK_AFTER_LOAD_MS = 10_000;
/** Extra grace wait when `#preloader` is still active at the initial fallback, capped below E2E idle waits. */
const ACTIVATION_PRELOADER_GRACE_MS = 5_000;

function hasActivationMark() {
    return ACTIVATION_MARKS.some(name => globalThis.performance?.getEntriesByName?.(name)?.length);
}

function isBootPreloaderStillActive() {
    if (typeof document.getElementById !== 'function') {
        return false;
    }
    const preloader = document.getElementById('preloader');
    if (!preloader) {
        return false;
    }
    if (preloader.hidden || preloader.style?.display === 'none') {
        return false;
    }
    return true;
}

function activateAfterLoadTimeout() {
    const onInitialFallback = () => {
        fallbackTimer = null;
        if (postReadyActivationScheduled) {
            return;
        }
        if (isBootPreloaderStillActive() && typeof window.setTimeout === 'function') {
            fallbackTimer = window.setTimeout(() => {
                fallbackTimer = null;
                schedulePostAppReadyActivation();
            }, ACTIVATION_PRELOADER_GRACE_MS);
            return;
        }
        schedulePostAppReadyActivation();
    };

    const arm = () => {
        if (postReadyActivationScheduled || typeof window.setTimeout !== 'function') {
            return;
        }
        fallbackTimer = window.setTimeout(onInitialFallback, ACTIVATION_FALLBACK_AFTER_LOAD_MS);
    };

    if (document.readyState === 'complete') {
        arm();
    } else if (typeof window.addEventListener === 'function') {
        window.addEventListener('load', arm, { once: true, passive: true });
    }
}

// An activated sheet delays the window `load` event and the service worker registration that follows it. Wait for the
// earliest of `sb-app-ready`, the Welcome dialog, and a fallback timer that starts at `load` (extending once if
// `#preloader` is still visible on a slow link) before scheduling idle activation, so slow sheets never compete with
// startup APIs and are never left unloaded when boot stalls. A caller that needs a sheet earlier activates it through
// the two functions below.
function waitForAppReadyThenActivate() {
    if (hasActivationMark()) {
        schedulePostAppReadyActivation();
        return;
    }

    if (typeof globalThis.PerformanceObserver === 'function'
        && Array.isArray(globalThis.PerformanceObserver.supportedEntryTypes)
        && globalThis.PerformanceObserver.supportedEntryTypes.includes('mark')) {
        try {
            const observer = new globalThis.PerformanceObserver((list) => {
                if (list.getEntries().some(entry => ACTIVATION_MARKS.includes(entry.name))) {
                    observer.disconnect();
                    schedulePostAppReadyActivation();
                }
            });
            observer.observe({ type: 'mark', buffered: true });
            if (hasActivationMark()) {
                observer.disconnect();
                schedulePostAppReadyActivation();
                return;
            }
            activateAfterLoadTimeout();
            return;
        } catch {
            // Fall through to context readiness check when mark observation is unavailable.
        }
    }

    const bindContextReady = () => {
        const eventSource = window.SillyTavern?.getContext?.()?.eventSource;
        if (eventSource && typeof eventSource.on === 'function') {
            eventSource.on('app_ready', schedulePostAppReadyActivation);
            return true;
        }
        return false;
    };

    const onWindowLoaded = () => {
        if (!bindContextReady()) {
            schedulePostAppReadyActivation();
        }
    };

    if (!bindContextReady()) {
        if (document.readyState === 'complete') {
            onWindowLoaded();
        } else if (typeof window.addEventListener === 'function') {
            window.addEventListener('load', onWindowLoaded, { once: true, passive: true });
        }
    }
}

window.SillyBunnyLoadStylesheet = activateAllDeferredStyles;
window.SillyBunnyLoadWideFontFallbacks = activateAllDeferredStyles;

waitForAppReadyThenActivate();
