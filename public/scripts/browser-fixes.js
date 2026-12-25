import { getParsedUA, isMobile } from './RossAscends-mods.js';
import { createMobileDocumentPanTouchStart, shouldBlockMobileDocumentPan } from './mobile-shell-lifecycle/index.js';
import { isIOSWebKitPlatform, isLegacyIOSWebKitPlatform } from './mobile-send-button.js';
import { getHostKeyboardInset, subscribeViewport } from './viewport-coordinator.js'; // SillyBunny: share a single rAF-batched viewport listener and Android host IME inset across shell modules.

const isFirefox = () => /firefox/i.test(navigator.userAgent);

function addMacOSPatch() {
    const userAgent = getParsedUA();

    if (userAgent?.os?.name === 'macOS') {
        document.body.classList.add('is-macos');
    }
}

function sanitizeInlineQuotationOnCopy() {
    // STRG+C, STRG+V on firefox leads to duplicate double quotes when inline quotation elements are copied.
    // To work around this, take the selection and transform <q> to <span> before calling toString().
    document.addEventListener('copy', function (event) {
        if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) {
            return;
        }

        const selection = window.getSelection();
        if (!selection.anchorNode?.parentElement.closest('.mes_text')) {
            return;
        }

        const range = selection.getRangeAt(0).cloneContents();
        const tempDOM = document.createDocumentFragment();

        /**
         * Process a node, transforming <q> elements to <span> elements and preserving children.
         * @param {Node} node Input node
         * @returns {Node} Processed node
         */
        function processNode(node) {
            if (node.nodeType === Node.ELEMENT_NODE && node.nodeName.toLowerCase() === 'q') {
                // Transform <q> to <span>, preserve children
                const span = document.createElement('span');

                [...node.childNodes].forEach(child => {
                    const processedChild = processNode(child);
                    span.appendChild(processedChild);
                });

                return span;
            } else {
                // Nested structures containing <q> elements are unlikely
                return node.cloneNode(true);
            }
        }

        [...range.childNodes].forEach(child => {
            const processedChild = processNode(child);
            tempDOM.appendChild(processedChild);
        });

        const newRange = document.createRange();
        newRange.selectNodeContents(tempDOM);

        event.preventDefault();
        event.clipboardData.setData('text/plain', newRange.toString());
    });
}

function addSafariPatch() {
    const userAgent = getParsedUA();
    console.debug('User Agent', userAgent);
    const isMobileSafari = /iPad|iPhone|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isDesktopSafari = userAgent?.browser?.name === 'Safari' && userAgent?.platform?.type === 'desktop';
    const isIOS = userAgent?.os?.name === 'iOS';
    const isMacOS = userAgent?.os?.name === 'macOS';

    if (isIOS || isMobileSafari || isDesktopSafari) {
        document.body.classList.add('safari');
    }

    if (isDesktopSafari && isMacOS) {
        document.body.classList.add('safari-macos');
    }
}

function addFirefoxPatch() {
    const userAgent = getParsedUA();
    const isDesktopFirefox = userAgent?.browser?.name === 'Firefox' && userAgent?.platform?.type === 'desktop';
    const isMacFirefox = isDesktopFirefox && userAgent?.os?.name === 'macOS';

    if (isDesktopFirefox) {
        document.body.classList.add('firefox-desktop');
    }

    if (isMacFirefox) {
        document.body.classList.add('firefox-macos');
    }
}

function addChromePatch() {
    const userAgent = getParsedUA();
    const isDesktopChrome = userAgent?.browser?.name === 'Chrome' && userAgent?.platform?.type === 'desktop';
    const isMacChrome = isDesktopChrome && userAgent?.os?.name === 'macOS';

    if (isMacChrome) {
        document.body.classList.add('chrome-macos');
    }
}

function isEditableFocusTarget(element) {
    return element instanceof HTMLInputElement
        || element instanceof HTMLTextAreaElement
        || (element instanceof HTMLElement && element.isContentEditable);
}

function addDocumentViewportAnchorPatch({ suspendWhileEditing = false } = {}) {
    let resetScheduled = false;

    // SillyBunny: the legacy shell inset keeps the caret visible, so old iOS
    // force-scroll can be anchored immediately instead of waiting for blur.
    const isComposerHeldAboveKeyboard = () => isLegacyIOSWebKitPlatform()
        && document.documentElement.classList.contains('sb-ios-composer-keyboard-inset-active');

    // SillyBunny: this anchor undoes the caret-reveal scroll a virtual keyboard
    // provokes, which only stays safe while the focused field remains visible
    // without it. Resetting a load-bearing scroll makes the browser reveal the
    // caret again, and the two fight for the whole edit. Keyboard thresholds
    // mirror MOBILE_IOS_KEYBOARD_MIN_HEIGHT_PX in sillybunny-tabs.js, which
    // cannot be imported here: it pulls in script.js, which imports this file.
    const wouldResetHideFocusedEditable = () => {
        const viewport = window.visualViewport;
        const activeElement = document.activeElement;
        const hostInset = getHostKeyboardInset();

        if ((!viewport && hostInset <= 0) || !(activeElement instanceof HTMLElement)) {
            return false;
        }

        // SillyBunny: account for native Android host IME insets when the WebView stays constant-size.
        const layoutHeight = window.innerHeight || 0;
        const visualTop = viewport?.offsetTop || 0;
        const baseHeight = viewport?.height || layoutHeight;
        const visibleHeight = hostInset > 0
            ? Math.min(baseHeight, Math.max(0, layoutHeight - hostInset - visualTop))
            : baseHeight;

        if (layoutHeight - visibleHeight <= 80 && visualTop <= 2) {
            return false;
        }

        // Resetting shifts client rects down by the removed scroll and leaves
        // [0, visibleHeight] visible. The margin stays under the clearance
        // syncMobileFocusedInputScroll parks fields at, so a field that machinery
        // already revealed reads as visible and the reset still runs.
        const scrollTop = Math.max(window.scrollY || 0, document.scrollingElement?.scrollTop || 0);
        return activeElement.getBoundingClientRect().bottom + scrollTop > visibleHeight - 8;
    };

    const shouldSuspendDocumentScrollReset = () => suspendWhileEditing
        && isEditableFocusTarget(document.activeElement)
        && !isComposerHeldAboveKeyboard()
        && wouldResetHideFocusedEditable();

    const resetDocumentScroll = () => {
        if (shouldSuspendDocumentScrollReset()) {
            return;
        }

        const scrollingElement = document.scrollingElement;
        const scrollLeft = Math.max(window.scrollX || 0, scrollingElement?.scrollLeft || 0);
        const scrollTop = Math.max(window.scrollY || 0, scrollingElement?.scrollTop || 0);
        // SillyBunny: visual-viewport pans under interactive-widget=resizes-visual leave
        // document scroll at 0; check visualViewport offsets too so blur/reset re-anchors.
        const visualOffsetLeft = Math.max(0, window.visualViewport?.offsetLeft || 0);
        const visualOffsetTop = Math.max(0, window.visualViewport?.offsetTop || 0);

        if (scrollLeft <= 0 && scrollTop <= 0 && visualOffsetLeft <= 0 && visualOffsetTop <= 0) {
            return;
        }

        if (scrollingElement instanceof Element && (scrollLeft > 0 || scrollTop > 0)) {
            scrollingElement.scrollLeft = 0;
            scrollingElement.scrollTop = 0;
        }

        window.scrollTo(0, 0);
    };

    const scheduleDocumentScrollReset = (event) => {
        if (resetScheduled || shouldSuspendDocumentScrollReset()) {
            return;
        }
        // SillyBunny: focusout only resumes a scroll reset after leaving an editable control;
        // non-editable focus changes (buttons, sheets, menus) cannot dismiss a virtual keyboard.
        if (event?.type === 'focusout' && !isEditableFocusTarget(event.target)) {
            return;
        }

        resetScheduled = true;
        requestAnimationFrame(() => {
            resetDocumentScroll();
            resetScheduled = false;
        });
    };

    resetDocumentScroll();
    window.addEventListener('scroll', scheduleDocumentScrollReset, { passive: true });

    if (suspendWhileEditing) {
        document.addEventListener('focusout', scheduleDocumentScrollReset, true);
    }
}

function applyBrowserFixes() {
    if (isFirefox()) {
        sanitizeInlineQuotationOnCopy();
    }

    const isMobileViewport = isMobile();
    const isIOSWebKit = isIOSWebKitPlatform();

    addDocumentViewportAnchorPatch({ suspendWhileEditing: true });

    if (isMobileViewport) {
        const viewport = window.visualViewport;
        const viewportResetSettleMs = 360;
        let viewportFixScheduled = false;
        let viewportResetScheduled = false;
        let lastViewportHeight = Math.round(viewport?.height || window.innerHeight || 0);
        let lastOffsetLeft = Math.round(viewport?.offsetLeft || 0);
        let lastScale = viewport?.scale || 1;
        let lastSendInteractionAt = 0;
        let lastSendFocusedAt = 0;
        let documentPanTouchStart = null;

        const updateViewportBaseline = () => {
            lastViewportHeight = Math.round(viewport?.height || window.innerHeight || 0);
            lastOffsetLeft = Math.round(viewport?.offsetLeft || 0);
            lastScale = viewport?.scale || 1;
        };

        // SillyBunny: only clear inline positioning properties that are actually set;
        // unconditional empty writes on <html> and <body> dirty the document style attribute
        // on every focusout and trigger full-document style recalculation.
        const clearInlineStyles = (style, properties) => {
            for (const property of properties) {
                if (style[property]) {
                    style[property] = '';
                }
            }
        };

        const resetTransientViewportPosition = ({ restoreScroll = false } = {}) => {
            clearInlineStyles(document.documentElement.style, ['position', 'top', 'left', 'right', 'bottom']);
            clearInlineStyles(document.body.style, ['position', 'top', 'left', 'right', 'bottom', 'transform']);

            // SillyBunny: include visualViewport offsets because resizes-visual pans leave scrollingElement at 0.
            if (
                restoreScroll
                && (
                    (document.scrollingElement?.scrollTop || 0) > 0
                    || (document.scrollingElement?.scrollLeft || 0) > 0
                    || (viewport?.offsetTop || 0) > 0
                    || (viewport?.offsetLeft || 0) > 0
                )
            ) {
                window.scrollTo(0, 0);
            }
        };

        const scheduleViewportReset = ({ restoreScroll = false } = {}) => {
            if (viewportResetScheduled) {
                return;
            }

            viewportResetScheduled = true;

            requestAnimationFrame(() => {
                resetTransientViewportPosition({ restoreScroll });
                updateViewportBaseline();

                window.setTimeout(() => {
                    resetTransientViewportPosition({ restoreScroll });
                    updateViewportBaseline();
                    viewportResetScheduled = false;
                }, viewportResetSettleMs);
            });
        };

        const handleMobileViewportReset = (event) => {
            scheduleViewportReset({ restoreScroll: Boolean(event?.detail?.restoreScroll) });
        };

        const blockDocumentPanFromShellGaps = (event) => {
            if (shouldBlockMobileDocumentPan(event, { touchStart: documentPanTouchStart })) {
                event.preventDefault();
            }
        };

        const captureDocumentPanStart = (event) => {
            documentPanTouchStart = createMobileDocumentPanTouchStart(event);
        };

        const clearDocumentPanStart = () => {
            documentPanTouchStart = null;
        };

        const applyPositionFix = ({ force = false } = {}) => {
            updateViewportBaseline();

            if (!force && viewportResetScheduled) {
                return;
            }

            // SillyBunny: do not force the viewport fix while the mobile shell is
            // actively editing an input; that can disrupt IME composition and text fixes.
            // Avoid force-pinning the root while Android IMEs are actively
            // editing text. That can break replacement/correction targets and
            // make accepted suggestions append at the end of the field instead.
            if (!force && isEditableFocusTarget(document.activeElement)) {
                return;
            }

            if (!force && isIOSWebKit && (Date.now() - lastSendInteractionAt < 500 || Date.now() - lastSendFocusedAt < 500)) {
                updateViewportBaseline();
                return;
            }

            if (viewportFixScheduled) {
                return;
            }

            viewportFixScheduled = true;
            console.debug('[Mobile] Device viewport change detected.');
            document.documentElement.style.position = 'fixed';
            requestAnimationFrame(() => {
                resetTransientViewportPosition();
                viewportFixScheduled = false;
            });
        };

        const fixFunkyPositioning = (snapshot = null) => {
            if (isFirefox() && isEditableFocusTarget(document.activeElement)) {
                return;
            }

            const currentViewportHeight = Math.round(snapshot?.height ?? viewport?.height ?? window.innerHeight ?? 0);
            const viewportDelta = Math.abs(currentViewportHeight - lastViewportHeight);
            const currentOffsetLeft = Math.round(snapshot?.offsetLeft ?? viewport?.offsetLeft ?? 0);
            const offsetLeftDelta = Math.abs(currentOffsetLeft - lastOffsetLeft);
            const currentScale = snapshot?.scale ?? viewport?.scale ?? 1;
            const scaleDelta = Math.abs(currentScale - lastScale);

            lastViewportHeight = currentViewportHeight;
            lastOffsetLeft = currentOffsetLeft;
            lastScale = currentScale;

            // SillyBunny: detect visual-viewport scale change from pinch-zoom
            // or double-tap-zoom (Firefox mobile ignores user-scalable=no and
            // touch-action). Reset scroll and transient position fixes so the
            // app re-anchors to the layout viewport.
            if (scaleDelta > 0.01) {
                scheduleViewportReset({ restoreScroll: true });
                return;
            }

            // SillyBunny: detect horizontal visual-viewport drift from pinch-zoom
            // panning (Android Firefox ignores user-scalable=no). Reset scroll and
            // transient position fixes so the app re-anchors to the layout viewport.
            if (offsetLeftDelta > 4) {
                scheduleViewportReset({ restoreScroll: true });
                return;
            }

            // Ignore tiny viewport twitches from the mobile browser chrome and
            // keyboard suggestion UI. Those do not need the layout workaround.
            if (viewportDelta < 24) {
                return;
            }

            applyPositionFix();
        };

        // SillyBunny: route resize/scroll/orientation events through ViewportCoordinator.
        subscribeViewport((snapshot, meta) => {
            if (meta?.types?.has('orientationchange')) {
                updateViewportBaseline();
                applyPositionFix({ force: true });
                return;
            }

            // SillyBunny: Android APK native IME animations keep the WebView constant-size and never need a root position: fixed flash.
            if (meta?.types?.has('host-ime')) {
                lastViewportHeight = Math.round(snapshot?.height ?? viewport?.height ?? window.innerHeight ?? 0);
                return;
            }

            fixFunkyPositioning(snapshot);
        });
        // The browser lays out the rotated viewport right after the event, so the root is pinned inside the event
        // itself, as it was before the ViewportCoordinator took the rotation. The coordinator's frame above applies the
        // same fix and schedules the release.
        window.addEventListener('orientationchange', () => {
            document.documentElement.style.position = 'fixed';
        });
        document.addEventListener('pointerdown', (event) => {
            if (event.target instanceof HTMLElement && event.target.closest('#send_but')) {
                lastSendInteractionAt = Date.now();
                updateViewportBaseline();
            }
        }, { passive: true, capture: true });
        const handleFocusIn = (event) => {
            updateViewportBaseline();
            if (event.target instanceof HTMLElement && event.target.closest('#send_textarea')) {
                lastSendFocusedAt = Date.now();
            }
        };

        document.addEventListener('focusin', handleFocusIn, true);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                updateViewportBaseline();
            }
        });
        document.addEventListener('focusout', scheduleViewportReset, true);
        document.addEventListener('click', (event) => {
            if (event.target instanceof HTMLElement && event.target.closest('#completion_prompt_manager_popup :is(.menu_button, .popup-button-close, [id$="_close_button"], [id$="_form_close"], [id$="_form_save"])')) {
                scheduleViewportReset();
            }
        }, true);
        document.addEventListener('transitionend', (event) => {
            if (event.target instanceof HTMLElement && event.target.id === 'completion_prompt_manager_popup') {
                scheduleViewportReset();
            }
        }, true);
        window.addEventListener('sb-mobile-viewport-reset', handleMobileViewportReset);

        // SillyBunny: Firefox mobile ignores touch-action CSS and user-scalable=no
        // in the viewport meta for pinch-zoom. Intercept multi-touch events at the
        // touch level and preventDefault to block the browser's zoom gesture before
        // it can change visualViewport.scale and drift the app layout.
        const blockMultiTouchZoom = (event) => {
            if (event.touches.length > 1) {
                event.preventDefault();
            }
        };
        document.addEventListener('touchstart', blockMultiTouchZoom, { passive: false });
        document.addEventListener('touchstart', captureDocumentPanStart, { passive: true, capture: true });
        document.addEventListener('touchmove', blockMultiTouchZoom, { passive: false });
        document.addEventListener('touchmove', blockDocumentPanFromShellGaps, { passive: false, capture: true });
        document.addEventListener('touchend', clearDocumentPanStart, { passive: true, capture: true });
        document.addEventListener('touchcancel', clearDocumentPanStart, { passive: true, capture: true });
    }

    addMacOSPatch();
    addSafariPatch();
    addFirefoxPatch();
    addChromePatch();
}

export { isFirefox, applyBrowserFixes };
