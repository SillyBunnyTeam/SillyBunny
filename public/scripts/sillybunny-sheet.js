/*
 * Shared bottom-sheet frame: open/close motion over a scrim, focus trap, Escape, focus return,
 * and one open sheet at a time. Callers own the sheet's markup and styles.
 */

import { MOTION_FAST, SPRING_SHEET, animateIn, animateOut, stopMotion } from './sillybunny-motion.js';
import { avoidsAutoTextFocus, blurActiveTextEntry, resolveAutoFocusTarget, shouldSkipAutoFocus } from './sillybunny-editor/touch-focus.js';
import { haptic } from './sillybunny-haptics.js';

const FOCUSABLE_SELECTOR = 'button, select, input, textarea, [href], [tabindex]:not([tabindex="-1"])';

/** @type {ReturnType<typeof createSheetController>|null} */
let activeSheet = null;

// Upstream closes open drawers on html mousedown/touchstart (public/script.js); keep body-level
// layers out of that handler.
export function blockUpstreamDrawerClose(element) {
    for (const type of ['mousedown', 'touchstart']) {
        element.addEventListener(type, event => event.stopPropagation(), { passive: true });
    }
}

function isVisible(element) {
    return element instanceof HTMLElement && element.getClientRects().length > 0;
}

function isFocusOnBody() {
    const active = document.activeElement;
    return !active || active === document.body;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.sheet
 * @param {HTMLElement} options.backdrop
 * @param {() => HTMLElement|null} options.getInitialFocus - Focus target after opening.
 * @param {() => HTMLElement|null} [options.getReturnFocus] - Focus target after closing, when focus was inside or fell back to body.
 * @param {() => boolean} [options.canAnimateClose] - Return false when the sheet's styles no longer apply.
 * @param {(reason: 'escape'|'scrim'|'programmatic') => boolean|Promise<boolean>} [options.canClose]
 * @param {() => void} [options.onClose] - Runs when the close starts.
 * @param {() => void} [options.onHidden] - Runs once the sheet and the backdrop have finished leaving, at once without motion.
 *     A caller that builds a sheet for each opening removes it here.
 * @returns {{ isOpen: () => boolean, open: () => void,
 * close: (options?: { animate?: boolean, restoreFocus?: boolean, force?: boolean,
 * reason?: 'escape'|'scrim'|'programmatic' }) => boolean|Promise<boolean> }}
 */
export function createSheetController({ sheet, backdrop, getInitialFocus, getReturnFocus = () => null, canAnimateClose = () => true, canClose, onClose = () => {}, onHidden = () => {} }) {
    let closeRevision = 0;
    let closePending = false;
    const controller = {
        isOpen: () => !sheet.hidden,
        open,
        close,
    };

    function open() {
        if (controller.isOpen()) {
            return;
        }
        if (activeSheet && activeSheet !== controller) {
            activeSheet.close({ animate: false, restoreFocus: false, force: true });
        }
        closeRevision++;
        closePending = false;
        activeSheet = controller;
        stopMotion(sheet);
        stopMotion(backdrop);
        if (avoidsAutoTextFocus()) {
            blurActiveTextEntry();
        }
        sheet.hidden = false;
        backdrop.hidden = false;
        document.dispatchEvent(new Event('sb-host-back-state-dirty'));
        haptic('tap');
        // AdwBottomSheet: rises from the bottom edge over a fading scrim.
        animateIn(sheet, [{ transform: 'translateY(100%)' }, { transform: 'none' }], { ...SPRING_SHEET, styles: { 'will-change': 'transform' } });
        animateIn(backdrop, [{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_FAST, styles: { 'will-change': 'opacity' } });
        requestAnimationFrame(() => {
            // A caller that focused a field in the task of the tap (a one-field prompt) keeps that focus.
            if (sheet.contains(document.activeElement) && document.activeElement !== sheet) return;
            const target = resolveAutoFocusTarget(getInitialFocus(), sheet);
            if (target === sheet && !sheet.hasAttribute('tabindex')) {
                sheet.tabIndex = -1;
            }
            target?.focus({ preventScroll: true });
        });
    }

    function close({ animate = true, restoreFocus = true, force = false, reason = 'programmatic' } = {}) {
        if (!controller.isOpen()) return false;
        if (force) {
            closeRevision++;
            closePending = false;
            return finishClose({ animate, restoreFocus });
        }
        if (closePending) return false;
        if (!canClose) return finishClose({ animate, restoreFocus });

        const approved = canClose(reason);
        if (typeof approved?.then !== 'function') {
            return approved === false ? false : finishClose({ animate, restoreFocus });
        }

        const token = ++closeRevision;
        closePending = true;
        return Promise.resolve(approved).then(result => {
            if (token !== closeRevision || !controller.isOpen() || result === false) return false;
            return finishClose({ animate, restoreFocus });
        }).finally(() => {
            if (token === closeRevision) closePending = false;
        });
    }

    function finishClose({ animate, restoreFocus }) {
        if (activeSheet === controller) {
            activeSheet = null;
        }
        const activeElement = document.activeElement;
        const hadFocus = sheet.contains(activeElement) || activeElement === backdrop;
        const enabled = animate && canAnimateClose();
        // A swipe leaves its drag offset inline. The exit starts from there so the sheet does not jump back.
        // Read computed display and focus-return geometry before any DOM write so hiding the
        // sheet does not force synchronous layout passes on the backdrop and return target.
        const sheetFrom = sheet.style.transform || 'none';
        const backdropFrom = backdrop.style.opacity || '1';
        const sheetDisplay = enabled ? getComputedStyle(sheet).display : 'none';
        const backdropDisplay = enabled ? getComputedStyle(backdrop).display : 'none';
        // WebKit blurs the sheet to body on pointer down, before the click that closes it arrives,
        // so focus resting on body after the close counts as focus the sheet held.
        const returnTarget = restoreFocus && (hadFocus || isFocusOnBody()) ? getReturnFocus() : null;
        if (returnTarget?.isConnected && isVisible(returnTarget) && !shouldSkipAutoFocus(returnTarget)) {
            returnTarget.focus({ preventScroll: true });
        }
        sheet.style.removeProperty('transform');
        backdrop.style.removeProperty('opacity');
        // animateOut returns null when nothing animates, and `onEnd` only runs for a real motion, so a null result counts as a finished exit.
        let exitsLeft = 2;
        const exitDone = () => {
            if (--exitsLeft === 0) onHidden();
        };
        const exit = (element, keyframes, hide, display, willChange) => {
            const options = enabled
                ? { enabled, display, styles: { 'will-change': willChange }, onEnd: exitDone }
                : { enabled, onEnd: exitDone };
            if (!animateOut(element, keyframes, hide, options)) exitDone();
        };
        exit(sheet, [{ transform: sheetFrom }, { transform: 'translateY(100%)' }], () => {
            sheet.hidden = true;
            document.dispatchEvent(new Event('sb-host-back-state-dirty'));
        }, sheetDisplay, 'transform');
        exit(backdrop, [{ opacity: backdropFrom }, { opacity: 0 }], () => {
            backdrop.hidden = true;
        }, backdropDisplay, 'opacity');
        onClose();
        return true;
    }

    async function closeFromEvent(reason) {
        try {
            await close({ reason });
        } catch (error) {
            console.error('Sheet close failed', error);
        }
    }

    function handleKeydown(event) {
        if (event.key === 'Escape' && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            void closeFromEvent('escape');
            return;
        }
        if (event.key !== 'Tab') {
            return;
        }
        const focusable = [...sheet.querySelectorAll(FOCUSABLE_SELECTOR)]
            .filter(element => !(/** @type {HTMLButtonElement} */ (element).disabled) && isVisible(element));
        if (!focusable.length) {
            event.preventDefault();
            return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement;
        if (event.shiftKey && (current === first || !focusable.includes(/** @type {HTMLElement} */ (current)))) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && current === last) {
            event.preventDefault();
            first.focus();
        }
    }

    sheet.addEventListener('keydown', handleKeydown);
    // Keep modal sheet taps from bubbling into upstream's 100+ delegated document click selectors.
    sheet.addEventListener('click', event => event.stopPropagation());
    backdrop.addEventListener('click', event => {
        event.stopPropagation();
        void closeFromEvent('scrim');
    });
    blockUpstreamDrawerClose(backdrop);
    blockUpstreamDrawerClose(sheet);

    return controller;
}
