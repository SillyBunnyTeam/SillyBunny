import { t } from '../i18n.js';
import { closeActionMenu } from '../sillybunny-action-menu.js';
import { closePicker } from './picker.js';
import { createSwitchRow, releaseRowIds } from './rows.js';
import { OVERLAY_SHEET_QUERY } from './breakpoints.js';
import { MODAL_ATTRIBUTE, releaseOverlayLayers } from './overlay-host.js';
import { bindHeaderLayout, bindKeyboardInset, bindSheetGestures, bindWindowHeightLock, layoutWithoutTransitions, createIconButton } from './dialog.js';
import { FOCUSABLE_SELECTOR, closeChain, coverSurface, findCoveredSurface, registerChainLevel, restoreChainFocus, unregisterChainLevel } from './page-chain.js';
import { shouldSkipAutoFocus } from './touch-focus.js';

// POPUP_TYPE values (popup.js), duplicated to avoid an import cycle.
const TYPE_TEXT = 1;
const TYPE_CONFIRM = 2;
const TYPE_INPUT = 3;
const TYPE_DISPLAY = 4;
const TYPE_CROP = 5;
const RESULT_CANCELLED = null;

const TIERS = new Set(['alert', 'dialog', 'window']);
const HEADING_SELECTOR = 'h2, h3, .popup-header';
const MEDIA_SELECTOR = 'img, svg, video, canvas, iframe, input, select, textarea, button';
/** The distance in pixels from which a pointer that moved counts as a swipe (as in `sheet-gestures.js`). */
const SWIPE_SLOP = 4;
/** The longest question that a confirm shows as its heading (characters). */
const QUESTION_MAX_LENGTH = 90;
let nextId = 0;

function isShown(node) {
    return node instanceof HTMLElement && node.style.display !== 'none' && !node.hidden;
}

function ensureId(node, prefix) {
    if (!node.id) node.id = `${prefix}-${++nextId}`;
    return node.id;
}

/** The first heading in `content`, when nothing visible comes before it. */
export function findLeadingHeading(content) {
    const candidate = content.querySelector(HEADING_SELECTOR);
    if (!candidate) return null;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && node !== candidate; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) return null;
        if (node.nodeType === Node.ELEMENT_NODE && !node.contains(candidate) && node.matches(MEDIA_SELECTOR)) return null;
    }
    return candidate;
}

/**
 * An Alert becomes a Dialog when its content holds more than
 * one boolean control or any other control besides the main input and custom inputs, when it is an
 * INPUT with more than three rows, or when its content is taller than half the viewport.
 */
export function shouldPromoteAlert(popup) {
    const { content, inputControls } = popup;
    const booleans = content.querySelectorAll('input[type="checkbox"]').length
        + (inputControls?.querySelectorAll('input[type="checkbox"]').length ?? 0);
    if (booleans > 1) return true;
    if (content.querySelector('select, textarea, input:not([type="checkbox"], [type="hidden"], [type="button"], [type="submit"]), button, .menu_button, [role="button"]')) return true;
    if (popup.type === TYPE_INPUT && Number(popup.mainInput?.rows) > 3) return true;
    return content.scrollHeight > window.innerHeight * 0.5;
}

/**
 * Tier for a popup, or null when it keeps its own frame (crop, transparent, image zoom).
 * @param {object} popup
 * @param {'alert'|'dialog'|'window'|null} [explicit]
 */
export function resolvePopupTier(popup, explicit = null) {
    // DISPLAY has no responses, so it needs the header's Close even with an explicit Alert tier.
    if (TIERS.has(explicit)) return explicit === 'alert' && popup.type === TYPE_DISPLAY ? 'dialog' : explicit;
    const { dlg, content } = popup;
    if (popup.type === TYPE_CROP) return null;
    if (dlg.matches('.transparent_dialogue_popup') || content.querySelector('.img_enlarged_container')) return null;
    if (dlg.classList.contains('large_dialogue_popup')) return 'window';
    if (dlg.matches('.wide_dialogue_popup, .wider_dialogue_popup')) return 'dialog';
    if (popup.type === TYPE_DISPLAY) return 'dialog';
    return shouldPromoteAlert(popup) ? 'dialog' : 'alert';
}

/**
 * Tier that a popup with its own frame takes under the overlay breakpoint, where it is a bottom sheet: a crop is a Dialog, with
 * Cancel and Crop in the header, and an enlarged picture is a Window (a viewer), with Close. Null for every other popup.
 * @param {object} popup
 * @returns {'dialog'|'window'|null}
 */
export function resolveOwnFrameSheetTier(popup) {
    if (popup.type === TYPE_CROP) return 'dialog';
    const { dlg, content } = popup;
    if (dlg.matches('.transparent_dialogue_popup') || content.querySelector('.img_enlarged_container')) return 'window';
    return null;
}

/** Turns custom-input checkboxes into switch rows that adopt the input (its id feeds inputResults). */
function convertCustomInputs(popup, grouped, cleanups) {
    const labels = [...popup.inputControls.querySelectorAll(':scope > label.checkbox_label')];
    if (!labels.length) return;
    const rows = labels.map(label => {
        const input = label.querySelector('input[type="checkbox"]');
        if (!input) return null;
        const caption = label.querySelector('span');
        const hint = [...label.querySelectorAll('[title]')].find(node => node !== input)?.getAttribute('title') ?? '';
        const result = createSwitchRow({ label: '', subtitle: hint || undefined, field: input.id, input });
        cleanups.push(() => result.destroy());
        if (caption) result.row.querySelector('.ds-row-label').replaceChildren(caption);
        label.replaceWith(result.row);
        return result.row;
    }).filter(Boolean);
    if (grouped && rows.length) {
        const group = document.createElement('div');
        group.className = 'ds-pref-group';
        rows[0].before(group);
        group.append(...rows);
    }
}

/**
 * An Alert's single boolean option (for example "Also delete the chat files") becomes a switch row in
 * the extra-child slot below the body, as AdwAlertDialog's extra child. The input is adopted, so
 * callers that read it by id keep working; its caption element moves with its i18n key.
 */
function adoptBooleanLabel(label, cleanups) {
    if (label.closest('form, .ds-row, .ds-pref-group, [role="row"], [data-sb-custom-form]')) return null;
    const inputs = label.querySelectorAll('input, select, textarea, button, a[href], [role="button"]');
    if (inputs.length !== 1 || !inputs[0].matches('input[type="checkbox"]') || inputs[0].parentElement !== label) return null;
    const [input] = inputs;
    const hint = label.getAttribute('title') ?? '';
    const caption = [...label.childNodes].filter(node => node !== input);
    const result = createSwitchRow({ label: '', subtitle: hint || undefined, field: input.id || 'popup-option', input });
    result.row.querySelector('.ds-row-label').replaceChildren(...caption);
    // Keep the label itself too: callers may bind input/change listeners to it rather than the input.
    label.classList.add(...result.row.classList);
    for (const attribute of result.row.attributes) {
        if (attribute.name !== 'class') label.setAttribute(attribute.name, attribute.value);
    }
    label.replaceChildren(...result.row.childNodes);
    cleanups.push(() => {
        result.destroy();
        // The factory row is empty now; the preserved label owns the adopted control IDs.
        releaseRowIds(label);
    });
    return label;
}

function adoptAlertOption(popup, cleanups) {
    const labels = popup.content.querySelectorAll('label.checkbox_label');
    if (labels.length !== 1) return;
    const row = adoptBooleanLabel(labels[0], cleanups);
    if (!row) return;
    const extra = document.createElement('div');
    extra.className = 'sb-dialog__extra';
    extra.append(row);
    popup.content.after(extra);
}

function layoutAlertResponses(controls, sheet) {
    layoutWithoutTransitions(controls, () => measureAlertResponses(controls, sheet));
}

function measureAlertResponses(controls, sheet) {
    controls.classList.remove('is-stacked');
    if (sheet) {
        controls.classList.add('is-stacked');
        return;
    }
    const buttons = [...controls.children].filter(isShown);
    if (buttons.length < 2) return;
    controls.classList.add('is-measuring');
    // `offsetWidth` is the layout width. `getBoundingClientRect()` includes the opening scale of the dialog.
    const widest = Math.max(0, ...buttons.map(button => button.offsetWidth));
    const style = getComputedStyle(controls);
    const gap = parseFloat(style.columnGap) || 0;
    const available = controls.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    controls.classList.remove('is-measuring');
    if (widest * buttons.length + gap * (buttons.length - 1) > available + 1) controls.classList.add('is-stacked');
}

function replaceDefaultNegativeLabel(popup, cancelButtonProvided) {
    if (popup.type !== TYPE_CONFIRM || cancelButtonProvided || !isShown(popup.cancelButton)) return;
    popup.cancelButton.textContent = t`Cancel`;
    popup.cancelButton.dataset.i18n = 'Cancel';
}

/**
 * @param {object} popup A Popup instance (popup.js).
 * @param {{ tier?: 'alert'|'dialog'|'window'|null, title?: string|null, size?: 'content'|'fill', allowEscapeClose?: boolean }} [options]
 * `opened()` ends with the popup's `onOpening` handler, in the task that shows the popup, so nothing the handler changes is
 * painted in its earlier state. Popup's `onOpen` waits for the opening animation instead.
 * @returns {{ opened: () => void, contentChanged: () => void, closing: () => void, dispose: () => void }}
 */
export function framePopup(popup, { tier = null, title = null, size = 'fill', allowEscapeClose = true, cancelButtonProvided = false } = {}) {
    const { dlg } = popup;
    const cleanups = [];
    let parentSurface = null;
    let level = null;
    let framed = false;
    let heightLock = null;
    let syncLayout = null;
    let syncResponseBar = null;
    let disposed = false;
    /** The completion that Popup is running now, so that a chain Close does not start a second one. */
    let completion = null;
    let resolveGone;
    const gone = new Promise(resolve => { resolveGone = resolve; });

    /** Logs a failure instead of throwing, because show() must still register the popup. */
    function guardOpening(step) {
        try {
            step();
        } catch (error) {
            console.error('A Popup onOpening step failed:', error);
        }
    }

    /** A style that the handler changes on an element with a CSS transition would fade in from the old style. */
    function endStartedTransitions() {
        for (const animation of dlg.getAnimations?.({ subtree: true }) ?? []) {
            if ('transitionProperty' in animation) animation.finish();
        }
    }

    /**
     * A confirm whose body is one short question and nothing else ("Delete the Chat File?") has no heading, so the question is
     * its heading. The text stays in `.popup-content`, now as an h2, and the Alert is named by it.
     */
    function promoteQuestion(content) {
        if (popup.type !== TYPE_CONFIRM || !content.childNodes.length) return null;
        if (![...content.childNodes].every(node => node.nodeType === Node.TEXT_NODE)) return null;
        const question = content.textContent.trim();
        if (question.length > QUESTION_MAX_LENGTH || !question.endsWith('?') || /[.!?]\s/.test(question)) return null;
        const heading = document.createElement('h2');
        heading.textContent = question;
        content.replaceChildren(heading);
        return heading;
    }

    function buildAlert() {
        const { body, content, buttonControls, closeButton } = popup;
        dlg.setAttribute('role', 'alertdialog');
        let heading = findLeadingHeading(content);
        let promoted = false;
        if (title) {
            heading = document.createElement('h2');
            heading.textContent = title;
            body.prepend(heading);
        } else if (!heading) {
            heading = promoteQuestion(content);
            promoted = heading !== null;
        }
        if (heading) {
            heading.classList.add('sb-dialog__heading');
            dlg.setAttribute('aria-labelledby', ensureId(heading, 'sb-popup-heading'));
        }
        // A promoted question is the whole body: describing the Alert by it as well would read it twice.
        if (!promoted) dlg.setAttribute('aria-describedby', ensureId(content, 'sb-popup-body'));
        adoptAlertOption(popup, cleanups);
        convertCustomInputs(popup, false, cleanups);
        // The default Cancel is ordered first by the sheet. A custom response that resolves to `null` is a cancel too and
        // is ordered ahead of any other response, so it takes the Cancel slot instead of sitting in the middle of the row.
        for (const cancelling of buttonControls.querySelectorAll(':scope > .popup-button-custom[data-result="null"]')) {
            cancelling.style.order = '-2';
        }
        body.after(buttonControls);
        closeButton.style.display = 'none';
    }

    function buildHeaderFrame() {
        const { content, buttonControls, okButton, cancelButton, closeButton } = popup;
        const header = document.createElement('header');
        header.className = 'sb-dialog__header';
        const titles = document.createElement('div');
        titles.className = 'sb-dialog__titles';
        header.append(titles);
        let heading = null;
        if (title) {
            heading = document.createElement('h2');
            heading.textContent = title;
        } else {
            heading = findLeadingHeading(content);
        }
        if (heading) {
            heading.classList.add('sb-dialog__title');
            titles.append(heading);
            dlg.setAttribute('aria-labelledby', ensureId(heading, 'sb-popup-title'));
        }
        convertCustomInputs(popup, true, cleanups);
        if (dlg.classList.contains('sb-dialog--dialog')) {
            for (const label of content.querySelectorAll('label.checkbox_label')) adoptBooleanLabel(label, cleanups);
        }

        // Keep Cancel and the affirmative action at opposite ends of the header.
        const extras = [...buttonControls.querySelectorAll(':scope > .popup-button-custom')];
        let bar = null;
        if (extras.length) {
            bar = document.createElement('div');
            bar.className = 'sb-dialog__bottom-bar';
            extras[0].before(bar);
            bar.append(...extras);
        }

        const responses = [okButton, cancelButton].filter(isShown);
        const okOnly = popup.type === TYPE_TEXT && responses.length === 1 && responses[0] === okButton && !extras.length;
        header.append(buttonControls, closeButton);
        if (popup.type === TYPE_DISPLAY || okOnly || (!responses.length && !extras.length) || dlg.classList.contains('swipe_picker_popup')) {
            closeButton.style.display = '';
            closeButton.classList.add('sb-dialog__close');
            closeButton.classList.replace('fa-circle-xmark', 'fa-xmark');
            if (okOnly) {
                // Return the OK result so existing callers keep their response contract.
                okButton.style.display = 'none';
                const forward = event => {
                    if (!(event.target instanceof Node) || !closeButton.contains(event.target)) return;
                    event.stopPropagation();
                    event.preventDefault();
                    okButton.click();
                };
                dlg.addEventListener('click', forward, true);
                cleanups.push(() => dlg.removeEventListener('click', forward, true));
            }
        } else {
            closeButton.style.display = 'none';
        }
        dlg.prepend(header);
        const contentScroller = dlg.querySelector('.popup-content');
        const syncHeaderShade = () => header.toggleAttribute('data-scrolled', contentScroller?.scrollTop > 0);
        contentScroller?.addEventListener('scroll', syncHeaderShade, { passive: true });
        cleanups.push(() => contentScroller?.removeEventListener('scroll', syncHeaderShade));
        cleanups.push(bindHeaderLayout(header));
        if (bar) {
            // The footer stays inside buttonControls for extension queries and custom autofocus.
            // Reserve its measured height so it never covers the body's scrolling content.
            const syncBar = () => dlg.style.setProperty('--sb-popup-response-height', `${bar.offsetHeight}px`);
            syncBar();
            syncResponseBar = syncBar;
            const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncBar);
            observer?.observe(bar);
            cleanups.push(() => observer?.disconnect());
        }
    }

    /**
     * Popup gives no hook before its own completion starts, so complete() is wrapped on this instance.
     * A veto handler that is still running must not run again when a page opened by that handler closes
     * the chain. The wrapper returns Popup's own promise and changes no result or timing.
     */
    function trackCompletion() {
        const complete = popup.complete;
        if (typeof complete !== 'function') return;
        // Not enumerable, so code that copies or logs a popup does not see a new own property.
        Object.defineProperty(popup, 'complete', {
            enumerable: false,
            configurable: true,
            writable: true,
            value: function trackedComplete(...args) {
                const run = Promise.resolve(complete.apply(this, args));
                completion = run;
                const clear = () => { if (completion === run) completion = null; };
                run.then(clear, clear);
                return run;
            },
        });
    }

    /** The completion that Popup runs now, as a close outcome, or null. */
    function pendingClose() {
        return completion ? completion.then(value => value !== undefined) : null;
    }

    /** Closes this level only, through Popup's own completion so its veto and result rules apply. */
    async function closeLevel() {
        if (disposed) return true;
        if (completion) return pendingClose();
        if (dlg.hasAttribute('closing')) {
            // Completing a leaving popup again would run its onClosing handler a second time.
            await gone;
            return true;
        }
        // complete() resolves undefined only when onClosing vetoed. Otherwise it resolves after disposal.
        return (await popup.complete(RESULT_CANCELLED)) !== undefined;
    }

    function addChainClose() {
        const close = createIconButton(t`Close`, 'xmark', 'sb-dialog__close sb-dialog__chain-close');
        close.addEventListener('click', () => void closeChain(level));
        dlg.querySelector(':scope > .sb-dialog__header').append(close);
    }

    function joinChain() {
        parentSurface = findCoveredSurface(dlg);
        level = registerChainLevel({ surface: dlg, close: closeLevel, covered: parentSurface, pending: pendingClose });
        cleanups.push(() => {
            // Pages that are still open over this popup close with their own cancel results. Each one
            // replaces the last result, so this popup's own result is put back when they are done.
            const util = popup.constructor?.util;
            const ownResult = util?.lastResult;
            const cascade = unregisterChainLevel(level);
            if (cascade && util) void cascade.then(() => { util.lastResult = ownResult; }, () => {});
        });
        trackCompletion();
        if (!parentSurface) return;
        dlg.classList.add('sb-dialog--page');
        const cover = coverSurface(parentSurface, dlg);
        level.onOrphan = cover.standalone;
        cleanups.push(cover.release);
        cleanups.push(() => restoreChainFocus(parentSurface));
        const back = popup.closeButton;
        if (back.style.display === 'none') return;
        // Immediate-apply pages have no responses. Their own button goes back to the parent, and a
        // second button closes the whole chain.
        back.classList.replace('fa-xmark', 'fa-arrow-left');
        back.title = t`Back`;
        back.setAttribute('aria-label', back.title);
        back.classList.add('sb-dialog__back');
        addChainClose();
    }

    function opened() {
        frameOpened();
        runOpening();
        if (framed) guardOpening(settleInitialFocus);
    }

    /**
     * A drag that starts on the handle or the header ends in a click on the dialog, because the sheet holds the pointer. A popup with
     * its own click handler (an enlarged picture closes on any click) must not take a swipe that sprang back for a press.
     */
    function ignoreClickAfterSwipe() {
        let swipe = null;
        const onDown = (event) => {
            const onGrip = event.target instanceof Element && Boolean(event.target.closest('.sb-dialog__handle, .sb-dialog__header'));
            swipe = onGrip && event.isPrimary ? { startY: event.clientY, moved: false } : null;
        };
        const onMove = (event) => {
            if (swipe && Math.abs(event.clientY - swipe.startY) > SWIPE_SLOP) swipe.moved = true;
        };
        const onClick = (event) => {
            const swiped = swipe?.moved;
            swipe = null;
            if (!swiped) return;
            event.stopImmediatePropagation();
            event.preventDefault();
        };
        dlg.addEventListener('pointerdown', onDown);
        dlg.addEventListener('pointermove', onMove);
        dlg.addEventListener('click', onClick, true);
        cleanups.push(() => {
            dlg.removeEventListener('pointerdown', onDown);
            dlg.removeEventListener('pointermove', onMove);
            dlg.removeEventListener('click', onClick, true);
        });
    }

    function frameOpened() {
        const query = window.matchMedia?.(OVERLAY_SHEET_QUERY) ?? { matches: false, addEventListener() {}, removeEventListener() {} };
        let resolved = resolvePopupTier(popup, tier);
        // The popups with their own frame stay floating cards above the overlay breakpoint and are sheets below it.
        const ownFrameSheet = !resolved && query.matches;
        if (ownFrameSheet) resolved = resolveOwnFrameSheetTier(popup);
        if (!resolved) return;
        framed = true;
        dlg.classList.add('sb-dialog', `sb-dialog--${resolved}`);
        const isDocument = dlg.matches('.sb-document, .sb-maximized-editor') || dlg.querySelector('.sb-document, .sb-maximized-editor');
        if (resolved === 'window') dlg.classList.remove('large_dialogue_popup');
        if (resolved === 'window' && ((size === 'fill' && !ownFrameSheet) || isDocument)) dlg.classList.add('sb-dialog--fill');
        if (resolved === 'window' && dlg.querySelector('.sb-maximized-editor')) dlg.classList.add('sb-dialog--maximized-editor');
        // SillyBunny: document windows (maximized editors, notes, inspectors, debugger output)
        // use a View body instead of a Window body.
        if (resolved === 'window' && isDocument) {
            dlg.classList.add('sb-dialog--view');
        }
        dlg.setAttribute(MODAL_ATTRIBUTE, '');
        replaceDefaultNegativeLabel(popup, cancelButtonProvided);
        if (resolved === 'alert') buildAlert();
        else buildHeaderFrame();
        const handle = document.createElement('div');
        handle.className = 'sb-dialog__handle';
        handle.setAttribute('aria-hidden', 'true');
        dlg.append(handle);
        if (ownFrameSheet) ignoreClickAfterSwipe();

        const isSheet = () => query.matches && !dlg.classList.contains('sb-dialog--page');
        const sync = () => {
            dlg.dataset.presentation = isSheet() ? 'sheet' : 'floating';
            if (resolved === 'alert') layoutAlertResponses(popup.buttonControls, isSheet());
            heightLock?.refresh();
        };
        if (resolved !== 'alert') joinChain();
        sync();
        syncLayout = sync;
        let backdropPress = null;
        const isBackdropEvent = event => {
            if (event.target !== dlg || dlg.dataset.presentation !== 'floating' || dlg.classList.contains('sb-dialog--page') || !allowEscapeClose) return false;
            const rect = dlg.getBoundingClientRect();
            return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
        };
        const onBackdropDown = event => {
            backdropPress = event.isPrimary && event.button === 0 && isBackdropEvent(event)
                ? { pointerId: event.pointerId, released: false } : null;
        };
        const onBackdropUp = event => {
            if (!backdropPress) return;
            if (event.pointerId !== backdropPress.pointerId || event.button !== 0 || !isBackdropEvent(event)) {
                backdropPress = null;
                return;
            }
            backdropPress.released = true;
        };
        const onBackdropCancel = () => { backdropPress = null; };
        const onBackdropClick = event => {
            const press = backdropPress;
            backdropPress = null;
            if (!press?.released || event.button !== 0 || !isBackdropEvent(event)) return;
            // Older WebKit emits MouseEvent clicks without a pointerId.
            if ('pointerId' in event && event.pointerId !== press.pointerId) return;
            // Reuse Popup's cancel listener so its result and onClosing veto remain authoritative.
            dlg.dispatchEvent(new Event('cancel', { cancelable: true }));
        };
        dlg.addEventListener('pointerdown', onBackdropDown);
        dlg.addEventListener('pointerup', onBackdropUp);
        dlg.addEventListener('pointercancel', onBackdropCancel);
        dlg.addEventListener('click', onBackdropClick);
        cleanups.push(() => {
            dlg.removeEventListener('pointerdown', onBackdropDown);
            dlg.removeEventListener('pointerup', onBackdropUp);
            dlg.removeEventListener('pointercancel', onBackdropCancel);
            dlg.removeEventListener('click', onBackdropClick);
        });
        query.addEventListener('change', sync);
        window.addEventListener('resize', sync, { passive: true });
        cleanups.push(() => {
            query.removeEventListener('change', sync);
            window.removeEventListener('resize', sync);
        });

        cleanups.push(bindSheetGestures({
            surface: dlg,
            targets: [dlg],
            startSelector: '.sb-dialog__handle, .sb-dialog__header, .sb-dialog__heading',
            // A page over a sheet keeps the sheet's grab handle, and a swipe goes back one level like Escape.
            isActive: () => isSheet() || dlg.hasAttribute('data-covers-sheet'),
            requestClose: offset => {
                if (!allowEscapeClose) return false;
                dlg.style.setProperty('--sb-dialog-drag-offset', `${offset}px`);
                // The page leaves downward after a swipe, but sideways after Back.
                dlg.toggleAttribute('data-sheet-dismiss', dlg.classList.contains('sb-dialog--page'));
                return Promise.resolve(popup.complete(RESULT_CANCELLED)).then(value => {
                    if (value !== undefined) return true;
                    dlg.style.removeProperty('--sb-dialog-drag-offset');
                    dlg.removeAttribute('data-sheet-dismiss');
                    return false;
                });
            },
        }));
        cleanups.push(bindKeyboardInset(dlg, { onInsetChange: () => heightLock?.refresh() }));
        // A page gets its minimum height from the covered surface instead of a measured height lock.
        if (resolved === 'window' && !parentSurface) {
            heightLock = bindWindowHeightLock(dlg, { isFill: () => dlg.classList.contains('sb-dialog--fill') });
            cleanups.push(() => heightLock?.destroy());
        }
        // Moving controls into the header/body can change the native autofocus target. Re-apply the
        // Popup contract after framing so destructive Alerts focus Cancel and INPUTs focus their field.
        popup.setAutoFocus?.();
    }

    /**
     * Puts the focus inside the dialog when it is not there. A window or a dialog hides the popup's default button, which the browser
     * cannot focus, and an `onOpening` handler can remove the control that took the focus, so it runs after the handler. The order is
     * the one in docs/DIALOGS.md: the first control of the body, Cancel, Close, the first control of the header, then the dialog itself.
     * A text entry is skipped on a touch device.
     */
    function settleInitialFocus() {
        const active = document.activeElement;
        if (active instanceof Node && active !== dlg && dlg.contains(active)) return;
        const shown = node => node instanceof HTMLElement && node.getClientRects().length > 0 && !node.closest('[hidden], [inert]');
        const firstShown = root => [...(root?.querySelectorAll(FOCUSABLE_SELECTOR) ?? [])].find(node => shown(node) && !shouldSkipAutoFocus(node));
        const target = [
            firstShown(dlg.querySelector('.popup-body')),
            popup.cancelButton,
            popup.closeButton,
            firstShown(dlg.querySelector('.sb-dialog__header')),
        ].find(node => shown(node) && !node.matches(':disabled, [aria-disabled="true"]'));
        if (target) {
            // Cancel and Close are divs that get their `tabindex` from the keyboard layer a moment later, and a div without one takes no focus.
            if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) target.tabIndex = 0;
            target.focus({ preventScroll: true });
        } else if (active !== dlg) {
            if (!dlg.hasAttribute('tabindex')) dlg.tabIndex = -1;
            dlg.focus({ preventScroll: true });
        }
    }

    /**
     * Runs after the frame is built and the default focus is set, so an adapter that moves a control or picks its own
     * field has the last word. It is the single exit of `opened()`, so a popup that keeps its own frame gets it too.
     */
    function runOpening() {
        const handler = popup.onOpening;
        if (!handler) return;
        guardOpening(() => handler(popup));
        guardOpening(contentChanged);
        guardOpening(endStartedTransitions);
    }

    /** Lays the frame out again after content changed, because the height lock and the header layout measured the content `opened()` found. */
    function contentChanged() {
        heightLock?.remeasure();
        syncResponseBar?.();
        syncLayout?.();
    }

    function closing() {
        if (!framed) return;
        if (dlg.querySelector('[data-sb-overlay-layer]')) {
            closeActionMenu({ animate: false });
            closePicker({ animate: false, restoreFocus: false });
        }
        releaseOverlayLayers(dlg);
    }

    function dispose() {
        for (const cleanup of cleanups.splice(0)) cleanup();
        disposed = true;
        resolveGone();
    }

    return { opened, contentChanged, closing, dispose };
}
