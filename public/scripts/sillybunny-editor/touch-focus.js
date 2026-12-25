/**
 * Shared touch focus policy: on coarse-pointer devices (phones, tablets, Android WebView),
 * programmatic focus on a text entry opens the on-screen keyboard and resizes the viewport.
 * Keep text input manual on touch devices while preserving keyboard-first focus on fine pointers.
 * Navigation (opening a page, tab, panel, editor or picker) never focuses a text entry on touch;
 * a tap that asks to type (a Search button, a one-field prompt) uses `focusForTyping`.
 */

import { getVisibleViewportRect, isKeyboardOpen } from '../viewport-coordinator.js';

export const COARSE_POINTER_QUERY = '(pointer: coarse)';

const NON_TEXT_INPUT_TYPES = new Set([
    'button',
    'checkbox',
    'color',
    'file',
    'hidden',
    'image',
    'radio',
    'range',
    'reset',
    'submit',
]);

// Android soft keyboards can emit non-empty codes for edit keys inside focused text fields.
const SOFT_KEYBOARD_EDIT_CODES = new Set([
    'Enter',
    'NumpadEnter',
    'Backspace',
    'Delete',
]);

// Hardware media, volume, and browser-navigation keys are not physical typing keyboards.
const NON_KEYBOARD_HARDWARE_CODE_PATTERN = /^(AudioVolume|Volume(?:Up|Down|Mute)|Media|Browser|Launch|Brightness|Power|Sleep|WakeUp|Eject|GoBack|Zoom)/;

/** @type {WeakMap<object, { physicalKeyboardActive: boolean }>} */
const windowKeyboardState = new WeakMap();

/**
 * Whether the device has a coarse primary pointer or is touch-only, regardless of recent keyboard input.
 * Use this for touch-hardware affordances; use `avoidsAutoTextFocus` for auto-focus suppression.
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @returns {boolean}
 */
export function isCoarseTouchDevice(win = globalThis.window) {
    if (!win) return false;
    const match = typeof win.matchMedia === 'function'
        ? query => win.matchMedia(query)?.matches === true
        : () => false;
    if (match(COARSE_POINTER_QUERY)) return true;
    const maxTouchPoints = Number(win.navigator?.maxTouchPoints ?? 0);
    return maxTouchPoints > 0 && !match('(hover: hover)') && !match('(pointer: fine)');
}

// An empty `event.code` marks the iOS on-screen keyboard, but nothing guarantees that every soft keyboard (Gboard,
// Samsung Keyboard, the Android WebView) leaves `code` empty. A key counts as physical only while no soft keyboard
// shortens or pans the visible viewport. A pinch-zoomed page shortens it too, which keeps auto-focus locked.
function isOnScreenKeyboardOpen(win) {
    return isKeyboardOpen(getVisibleViewportRect({ win, doc: win?.document ?? null }));
}

function isPhysicalKeyboardKeydown(event, win) {
    if (!event || event.isTrusted !== true) return false;
    if (event.isComposing === true || event.key === 'Process' || event.key === 'Unidentified' || event.keyCode === 229) {
        return false;
    }
    if (typeof event.key === 'string' && NON_KEYBOARD_HARDWARE_CODE_PATTERN.test(event.key)) {
        return false;
    }
    const code = typeof event.code === 'string' ? event.code.trim() : '';
    if (!code || code === 'Unidentified' || NON_KEYBOARD_HARDWARE_CODE_PATTERN.test(code)) {
        return false;
    }
    if (SOFT_KEYBOARD_EDIT_CODES.has(code)) {
        const target = event.composedPath?.()[0] ?? event.target ?? win?.document?.activeElement;
        if (isTextEntryElement(target)) {
            return false;
        }
    }
    return !isOnScreenKeyboardOpen(win);
}

function isDirectTouchStart(event) {
    const touches = event?.changedTouches;
    if (!touches || touches.length === 0) return true;
    return Array.from(touches).some(touch => touch?.touchType !== 'stylus');
}

function getOrAttachKeyboardState(win) {
    if (!win || typeof win !== 'object') return null;
    const existing = windowKeyboardState.get(win);
    if (existing) return existing;
    const state = { physicalKeyboardActive: false };
    windowKeyboardState.set(win, state);
    if (typeof win.addEventListener === 'function') {
        win.addEventListener('keydown', (event) => {
            if (!state.physicalKeyboardActive && isPhysicalKeyboardKeydown(event, win)) {
                state.physicalKeyboardActive = true;
            }
        }, true);
        win.addEventListener('pointerdown', (event) => {
            if (event?.isTrusted === true && event.pointerType === 'touch') {
                state.physicalKeyboardActive = false;
            }
        }, { capture: true, passive: true });
        win.addEventListener('touchstart', (event) => {
            if (event?.isTrusted === true && isDirectTouchStart(event)) {
                state.physicalKeyboardActive = false;
            }
        }, { capture: true, passive: true });
    }
    return state;
}

if (typeof globalThis.window === 'object' && globalThis.window) {
    getOrAttachKeyboardState(globalThis.window);
}

/**
 * Whether programmatic focus on a text entry should be skipped to avoid opening a virtual keyboard.
 * Unlocks after a trusted non-IME physical key press on tablets with keyboards, and reverts on touch.
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @returns {boolean}
 */
export function avoidsAutoTextFocus(win = globalThis.window) {
    if (!isCoarseTouchDevice(win)) return false;
    const state = getOrAttachKeyboardState(win);
    return state?.physicalKeyboardActive !== true;
}

/**
 * Whether focusing `element` opens an on-screen text keyboard on a touch device.
 * @param {unknown} element
 * @returns {boolean}
 */
export function isTextEntryElement(element) {
    if (!element || typeof element !== 'object' || /** @type {Node} */ (element).nodeType !== 1) return false;
    const node = /** @type {HTMLElement} */ (element);
    const tag = String(node.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') {
        return !node.hasAttribute?.('disabled') && !node.hasAttribute?.('readonly');
    }
    if (tag === 'INPUT') {
        if (node.hasAttribute?.('disabled') || node.hasAttribute?.('readonly')) return false;
        const type = (node.getAttribute?.('type') || 'text').trim().toLowerCase();
        return !NON_TEXT_INPUT_TYPES.has(type);
    }
    if (node.isContentEditable) return true;
    const contentEditable = node.getAttribute?.('contenteditable') ?? null;
    if (contentEditable === null) return false;
    const normalized = contentEditable.trim().toLowerCase();
    return normalized === '' || normalized === 'true' || normalized === 'plaintext-only';
}

/**
 * Whether automatic focus on `element` must be skipped on the current pointer type.
 * @param {unknown} element
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @returns {boolean}
 */
export function shouldSkipAutoFocus(element, win = globalThis.window) {
    return avoidsAutoTextFocus(win) && isTextEntryElement(element);
}

/**
 * Picks the first usable focus target from `preferred` (or a list of candidates), skipping text
 * entries on coarse-pointer devices and falling back to `fallback` when it is non-text.
 * @param {HTMLElement|null|undefined|(HTMLElement|null|undefined)[]} preferred
 * @param {HTMLElement|null|undefined} [fallback]
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @returns {HTMLElement|null}
 */
export function resolveAutoFocusTarget(preferred, fallback = null, win = globalThis.window) {
    const candidates = Array.isArray(preferred) ? preferred : [preferred];
    for (const candidate of candidates) {
        if (candidate && typeof candidate.focus === 'function' && !shouldSkipAutoFocus(candidate, win)) {
            return candidate;
        }
    }
    if (fallback && typeof fallback.focus === 'function' && !shouldSkipAutoFocus(fallback, win)) {
        return fallback;
    }
    return null;
}

/**
 * Focuses `preferred` (or `fallback` when `preferred` is a text entry on a touch device).
 * @param {HTMLElement|null|undefined|(HTMLElement|null|undefined)[]} preferred
 * @param {{ fallback?: HTMLElement|null, preventScroll?: boolean, win?: Window|typeof globalThis }} [options]
 * @returns {HTMLElement|null}
 */
export function focusAutoTarget(preferred, { fallback = null, preventScroll = true, win = globalThis.window } = {}) {
    const target = resolveAutoFocusTarget(preferred, fallback, win);
    if (!target) return null;
    target.focus({ preventScroll });
    return target;
}

/**
 * Whether the current task runs inside a user gesture that may open the on-screen keyboard.
 * Without `navigator.userActivation` (Safari before 16.4, Firefox before 120, WebViews before Chromium 72)
 * the answer is true: the only callers are tap handlers of controls that mean "type here", and a refusal
 * would make the user tap the field a second time on every browser that lacks the API.
 * @param {Window|typeof globalThis|null|undefined} [win]
 * @returns {boolean}
 */
function hasActiveUserActivation(win = globalThis.window) {
    const activation = win?.navigator?.userActivation;
    return activation ? activation.isActive === true : true;
}

/**
 * Focuses a text entry because the user asked to type, for example by tapping a Search button or by opening a
 * prompt that holds one field. A fine pointer always focuses. A touch device focuses only inside a user
 * activation, so a timer or a promise that fires long after the tap does not open the keyboard.
 *
 * iOS opens the keyboard only for a `focus()` that runs synchronously inside the gesture's event handler. On a
 * touch device the caller must call this in the tap handler itself, not after `requestAnimationFrame`, a timeout
 * or an `await`; a later call still focuses the field, but the user then has to tap it to get the keyboard.
 * @param {HTMLElement|null|undefined} element
 * @param {{ preventScroll?: boolean, win?: Window|typeof globalThis }} [options]
 * @returns {boolean} Whether the element was focused.
 */
export function focusForTyping(element, { preventScroll = true, win = globalThis.window } = {}) {
    if (!element || typeof element.focus !== 'function') return false;
    if (avoidsAutoTextFocus(win) && !hasActiveUserActivation(win)) return false;
    element.focus({ preventScroll });
    return true;
}

function isShownWithin(node, root) {
    for (let current = node; current && current !== root; current = current.parentElement) {
        if (current.hidden || current.style?.display === 'none') return false;
    }
    return true;
}

/**
 * Focuses `input` for typing on a touch device when it is the only visible text entry in `root`, which is
 * how a prompt such as Rename or Save As looks. A fine pointer returns false because the dialog's own default
 * focus has already run there. Call it synchronously from the code that opens the dialog.
 * @param {HTMLElement|null|undefined} root
 * @param {HTMLElement|null|undefined} input
 * @param {{ preventScroll?: boolean, win?: Window|typeof globalThis }} [options]
 * @returns {boolean} Whether the input was focused.
 */
export function focusOnlyTextEntry(root, input, { preventScroll = true, win = globalThis.window } = {}) {
    if (!root || !input || !avoidsAutoTextFocus(win)) return false;
    const entries = [...root.querySelectorAll('input, textarea, [contenteditable]')]
        .filter(node => isTextEntryElement(node) && isShownWithin(node, root));
    if (entries.length !== 1 || entries[0] !== input) return false;
    return focusForTyping(input, { preventScroll, win });
}

/**
 * Removes `autofocus` from text entries inside `root` on touch devices so native modal opening
 * never opens the soft keyboard before JavaScript sets focus.
 * @param {Element|null|undefined} root
 * @param {Window|typeof globalThis|null|undefined} [win]
 */
export function stripTextAutofocus(root, win = globalThis.window) {
    if (!root || !avoidsAutoTextFocus(win)) return;
    if (root.hasAttribute?.('autofocus') && isTextEntryElement(root)) {
        root.removeAttribute('autofocus');
    }
    for (const node of root.querySelectorAll?.('[autofocus]') ?? []) {
        if (isTextEntryElement(node)) {
            node.removeAttribute('autofocus');
        }
    }
}

function isUsableModalFallback(node, dialog) {
    if (!node || !dialog.contains(node) || isTextEntryElement(node)) return false;
    if (node === dialog) return true;
    if (node.hasAttribute?.('disabled') || node.getAttribute?.('aria-hidden') === 'true') return false;
    if (!isShownWithin(node, dialog)) return false;
    const tag = String(node.tagName || '').toUpperCase();
    const nativelyFocusable = tag === 'BUTTON' || tag === 'SELECT' || tag === 'SUMMARY'
        || (tag === 'A' && node.hasAttribute('href'))
        || (tag === 'INPUT' && node.getAttribute('type')?.toLowerCase() !== 'hidden');
    return nativelyFocusable || node.hasAttribute('tabindex');
}

/**
 * Calls `dialog.showModal()` without letting the browser's dialog focusing steps focus a text
 * entry on a touch device.
 * @param {HTMLDialogElement} dialog
 * @param {{ fallback?: HTMLElement|null, win?: Window|typeof globalThis }} [options]
 */
export function showModalWithoutTextAutoFocus(dialog, { fallback = null, win = globalThis.window } = {}) {
    if (!avoidsAutoTextFocus(win)) {
        dialog.showModal();
        return;
    }
    stripTextAutofocus(dialog, win);
    const existingAutoFocus = dialog.querySelector?.('[autofocus]') ?? null;
    if (isUsableModalFallback(existingAutoFocus, dialog)) {
        dialog.showModal();
        return;
    }
    const placeholder = isUsableModalFallback(fallback, dialog) ? fallback : dialog;
    const hadAutofocus = placeholder.hasAttribute('autofocus');
    const addedTabIndex = placeholder === dialog && !dialog.hasAttribute('tabindex');
    if (addedTabIndex) dialog.tabIndex = -1;
    if (!hadAutofocus) placeholder.setAttribute('autofocus', '');
    try {
        dialog.showModal();
    } finally {
        if (!hadAutofocus) placeholder.removeAttribute('autofocus');
        if (addedTabIndex && dialog.ownerDocument?.activeElement !== dialog) {
            dialog.removeAttribute('tabindex');
        }
    }
}

/**
 * Blurs the currently focused text entry so an open virtual keyboard dismisses during a view
 * or tab transition.
 * @param {Document|null|undefined} [doc]
 * @param {{ onlyWithin?: Node|null }} [options]
 * @returns {boolean}
 */
export function blurActiveTextEntry(doc = globalThis.document, { onlyWithin = null } = {}) {
    const active = doc?.activeElement;
    if (!active || !isTextEntryElement(active) || typeof /** @type {HTMLElement} */ (active).blur !== 'function') {
        return false;
    }
    if (onlyWithin && !onlyWithin.contains(active)) {
        return false;
    }
    /** @type {HTMLElement} */ (active).blur();
    return true;
}

/**
 * Tells whether a text entry took the focus after the current epoch began, and still holds it. An epoch is a span of
 * work that ends in a focus move of its own, such as a chat load: the move leaves a field alone that the user chose
 * during the span, and keeps moving the focus off whatever the work itself left focused.
 * @param {Document} doc
 * @param {() => number} getEpoch Returns the number of the epoch that is running.
 * @returns {() => boolean}
 */
export function createFieldFocusWatch(doc, getEpoch) {
    /** @type {{ field: EventTarget|null, epoch: number }|null} */
    let latest = null;
    doc.addEventListener('focusin', event => {
        latest = isTextEntryElement(event.target) ? { field: event.target, epoch: getEpoch() } : null;
    }, true);
    return () => latest !== null && latest.epoch === getEpoch() && doc.activeElement === latest.field;
}
