import { animateIn, MOTION_FAST } from './sillybunny-motion.js';
import { blockUpstreamDrawerClose } from './sillybunny-sheet.js';
import { MENU_SHEET_QUERY } from './sillybunny-editor/breakpoints.js';
import { hostOverlayLayer, linkChildLayer } from './sillybunny-editor/overlay-host.js';
import { openDialog } from './sillybunny-editor/dialog.js';
import { getVisibleViewportRect, subscribeViewport } from './viewport-coordinator.js';

const PICKER_SELECTOR = 'toolcool-color-picker';
/** Sent on the picker element when its menu has closed, whoever closed it. */
export const COLOR_PICKER_CLOSED_EVENT = 'sb-color-picker-closed';
const MENU_ID = 'sb-color-picker-menu';
const COLOR_PICKER_STYLESHEET = Object.freeze({
    href: 'css/sillybunny-color-picker.css?v=011ddeeb28',
    id: 'deferred-color-picker-css',
});
const MARGIN = 12;
const GAP = 8;
/** Steps of the plane's keys, in percent: an arrow moves one, Shift with an arrow and Page Up and Page Down move ten. */
const PLANE_STEP = 1;
const PLANE_PAGE = 10;
let initialization;
let active = null;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/** Six-digit edits retain the existing opacity; explicit alpha in hex takes precedence. */
export function parsePickerHex(value, alpha) {
    let hex = value.trim().replace(/^#/, '');
    if (!/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) return null;
    if (hex.length <= 4) hex = [...hex].map(character => character.repeat(2)).join('');
    const channels = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
    const opacity = hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : alpha;
    return `rgba(${channels.join(', ')}, ${opacity})`;
}

export function positionColorMenu(anchor, size, viewport) {
    const minLeft = viewport.left + MARGIN;
    const minTop = viewport.top + MARGIN;
    const below = viewport.bottom - anchor.bottom - GAP - MARGIN;
    const above = anchor.top - viewport.top - GAP - MARGIN;
    const upwards = size.height > below && above > below;
    return {
        left: clamp(anchor.right - size.width, minLeft, Math.max(minLeft, viewport.right - MARGIN - size.width)),
        top: clamp(upwards ? anchor.top - GAP - size.height : anchor.bottom + GAP,
            minTop, Math.max(minTop, viewport.bottom - MARGIN - size.height)),
    };
}

function viewportBounds() {
    const { left, top, right, bottom } = getVisibleViewportRect();
    return { left, top, right, bottom };
}

function node(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

function pickerLabel(picker) {
    const labels = picker.getAttribute('aria-labelledby')?.split(/\s+/)
        .map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ');
    return labels || picker.getAttribute('aria-label')
        || picker.closest('.ds-row, .sb-accent-picker-row')?.querySelector('.ds-row-label, label, span')?.textContent?.trim()
        || picker.shadowRoot?.querySelector('.button')?.title || 'Select Color';
}

function range(label, className, min, max, step) {
    const input = node('input', className);
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute('aria-label', label);
    input.setAttribute('data-i18n', `[aria-label]${label}`);
    return input;
}

function buildMenu(picker, button) {
    const menu = node('div', 'sb-color-picker-menu');
    menu.id = MENU_ID;
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-labelledby', `${MENU_ID}-title`);
    const header = node('div', 'sb-color-picker-header');
    const title = node('h2', 'sb-color-picker-title', pickerLabel(picker));
    title.id = `${MENU_ID}-title`;
    const close = node('button', 'sb-color-picker-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.setAttribute('data-i18n', '[aria-label]Close');
    close.addEventListener('click', () => closeColorMenu());
    header.append(title, close);

    const body = node('div', 'sb-color-picker-body');
    const plane = node('div', 'sb-color-picker-plane');
    const cursor = node('span', 'sb-color-picker-cursor');
    cursor.setAttribute('aria-hidden', 'true');
    const saturation = range('Saturation', 'sb-color-picker-axis', 0, 100, 1);
    const brightness = range('Brightness', 'sb-color-picker-axis', 0, 100, 1);
    plane.append(cursor, saturation, brightness);
    const hue = range('Hue', 'sb-color-picker-hue', 0, 360, 1);
    const alpha = range('Opacity', 'sb-color-picker-alpha', 0, 1, 0.01);
    for (const [label, control] of [['Hue', hue], ['Opacity', alpha]]) {
        const row = node('label', 'sb-color-picker-bar');
        const text = node('span', '', label);
        text.setAttribute('data-i18n', label);
        row.append(text, control);
        body.append(row);
    }
    body.prepend(plane);

    const preview = node('div', 'sb-color-picker-preview');
    const swatch = node('span', 'sb-color-picker-current');
    swatch.setAttribute('aria-hidden', 'true');
    const value = node('output', 'sb-color-picker-preview-value');
    preview.append(swatch, value);
    body.append(preview);

    const fields = node('div', 'sb-color-picker-fields');
    const inputs = {};
    for (const [key, label] of [['hex', 'Hex'], ['r', 'R'], ['g', 'G'], ['b', 'B'], ['a', 'A']]) {
        const field = node('label', 'sb-color-picker-field');
        field.dataset.colorField = key;
        const input = node('input', '');
        input.dataset.colorField = key;
        input.type = key === 'hex' ? 'text' : 'number';
        if (key === 'hex') {
            input.spellcheck = false;
            input.autocomplete = 'off';
            input.maxLength = 9;
        } else {
            input.min = '0';
            input.max = key === 'a' ? '1' : '255';
            input.step = key === 'a' ? 'any' : '1';
            input.inputMode = key === 'a' ? 'decimal' : 'numeric';
        }
        field.append(node('span', '', label), input);
        fields.append(field);
        inputs[key] = input;
    }
    body.append(fields);
    menu.append(header, body);
    blockUpstreamDrawerClose(menu);
    return {
        picker, button, menu, title, body, plane, cursor, saturation, brightness, hue, alpha,
        value, inputs, hsv: picker.color.toHsv(), writing: false, dialog: null,
        hexPending: false, hexAlpha: picker.color.toRgb().a, finalizeHex: null, unlink: null,
    };
}

function render(state) {
    const rgb = state.picker.color.toRgb();
    const hsv = state.hsv;
    state.menu.style.setProperty('--sb-picker-hue', String(hsv.h));
    state.menu.style.setProperty('--sb-picker-rgb', `${rgb.r} ${rgb.g} ${rgb.b}`);
    state.menu.style.setProperty('--sb-picker-color', state.picker.rgba);
    state.cursor.style.left = `${hsv.s * 100}%`;
    state.cursor.style.top = `${(1 - hsv.v) * 100}%`;
    state.saturation.value = String(hsv.s * 100);
    state.brightness.value = String(hsv.v * 100);
    state.hue.value = String(hsv.h);
    state.alpha.value = String(rgb.a);
    state.alpha.setAttribute('aria-valuetext', `${Math.round(rgb.a * 100)}%`);
    // Either axis moves both values, so each reads both: a key that changes the other axis still changes what is read.
    const planeValue = `${state.saturation.getAttribute('aria-label')} ${Math.round(hsv.s * 100)}%, ${state.brightness.getAttribute('aria-label')} ${Math.round(hsv.v * 100)}%`;
    state.saturation.setAttribute('aria-valuetext', planeValue);
    state.brightness.setAttribute('aria-valuetext', planeValue);
    state.value.textContent = state.picker.rgba;
    const values = { hex: state.picker.hex, r: rgb.r, g: rgb.g, b: rgb.b, a: rgb.a };
    for (const [key, input] of Object.entries(state.inputs)) {
        if (document.activeElement !== input) input.value = String(values[key]);
    }
}

function commit(state, color, hsv = null) {
    // The vendor setter emits every supported format, including RGB for Quick Reply consumers.
    state.writing = true;
    try {
        state.picker.color = color;
    } finally {
        state.writing = false;
    }
    // Preserve a selected hue at zero saturation/brightness, where an RGB round trip loses it.
    state.hsv = hsv ?? state.picker.color.toHsv();
    render(state);
}

function commitHsv(state, patch) {
    const hsv = { ...state.hsv, ...patch };
    commit(state, `hsva(${hsv.h}, ${hsv.s * 100}%, ${hsv.v * 100}%, ${hsv.a})`, hsv);
}

/**
 * The plane shows one point, so its keys move that point in both directions from either axis input, as GtkColorPlane
 * does: Left and Right set the saturation and Up and Down the brightness. Shift is the larger step because the HIG keeps
 * Alt for access keys; Page Up and Page Down move the brightness by a page, and Home and End take the saturation to its ends.
 * A touch screen reader still adjusts each input on its own, which does not send these keys.
 */
function bindPlaneKeys(state) {
    state.plane.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        const step = event.shiftKey ? PLANE_PAGE : PLANE_STEP;
        const target = {
            ArrowLeft: ['saturation', -step], ArrowRight: ['saturation', step],
            ArrowDown: ['brightness', -step], ArrowUp: ['brightness', step],
            PageDown: ['brightness', -PLANE_PAGE], PageUp: ['brightness', PLANE_PAGE],
            Home: ['saturation', -100], End: ['saturation', 100],
        }[event.key];
        if (!target) return;
        event.preventDefault();
        const [axis, delta] = target;
        const value = clamp(Number(state[axis].value) + delta, 0, 100);
        if (value !== Number(state[axis].value)) {
            commitHsv(state, axis === 'saturation' ? { s: value / 100 } : { v: value / 100 });
        }
    });
}

function bindControls(state) {
    state.hue.addEventListener('input', () => commitHsv(state, { h: Number(state.hue.value) }));
    state.alpha.addEventListener('input', () => commitHsv(state, { a: Number(state.alpha.value) }));
    state.saturation.addEventListener('input', () => commitHsv(state, { s: Number(state.saturation.value) / 100 }));
    state.brightness.addEventListener('input', () => commitHsv(state, { v: Number(state.brightness.value) / 100 }));
    bindPlaneKeys(state);
    for (const [key, input] of Object.entries(state.inputs)) {
        if (key === 'hex') {
            input.addEventListener('focus', () => { state.hexAlpha = state.picker.color.toRgb().a; });
        }
        const applyInput = (finalize = false) => {
            const rgb = state.picker.color.toRgb();
            const color = key === 'hex' ? parsePickerHex(input.value, state.hexAlpha) : null;
            const number = Number(input.value);
            const valid = key === 'hex' ? color !== null
                : input.value.trim() !== '' && Number.isFinite(number) && input.validity.valid;
            input.setAttribute('aria-invalid', String(!valid));
            if (!valid) return;
            if (key === 'hex') {
                // Short hex is ambiguous while typing a six/eight-digit value; accept it on commit.
                const length = input.value.trim().replace(/^#/, '').length;
                if (!finalize && length <= 4) return;
                state.hexPending = false;
                commit(state, color);
                return;
            }
            rgb[key] = number;
            commit(state, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${rgb.a})`);
        };
        if (key === 'hex') {
            state.finalizeHex = () => {
                if (state.hexPending) applyInput(true);
                state.hexPending = false;
                state.hexAlpha = state.picker.color.toRgb().a;
            };
        }
        input.addEventListener('input', () => {
            if (key === 'hex') state.hexPending = true;
            applyInput();
        });
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            if (key === 'hex') state.finalizeHex();
            else applyInput(true);
        });
        input.addEventListener('blur', () => {
            if (key === 'hex' && active === state) state.finalizeHex();
            input.removeAttribute('aria-invalid');
            render(state);
        });
    }

    let pointerId = null;
    const updatePlane = event => {
        const rect = state.plane.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        commitHsv(state, {
            s: clamp((event.clientX - rect.left) / rect.width, 0, 1),
            v: 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1),
        });
    };
    state.plane.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        pointerId = event.pointerId;
        state.plane.setPointerCapture(pointerId);
        state.saturation.focus({ preventScroll: true });
        updatePlane(event);
    });
    state.plane.addEventListener('pointermove', event => {
        if (event.pointerId === pointerId) updatePlane(event);
    });
    state.plane.addEventListener('lostpointercapture', () => { pointerId = null; });
    state.plane.addEventListener('pointerup', event => {
        if (event.pointerId !== pointerId) return;
        state.plane.releasePointerCapture(pointerId);
        pointerId = null;
    });
    state.menu.addEventListener('keydown', event => {
        if (state.dialog) return;
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        closeColorMenu({ commitPending: false });
    });
    state.menu.addEventListener('focusout', event => {
        if (state.menu.contains(event.relatedTarget) || event.relatedTarget === state.picker) return;
        queueMicrotask(() => {
            if (active !== state || state.dialog) return;
            if (!state.menu.contains(document.activeElement) && document.activeElement !== state.picker) {
                closeColorMenu({ restoreFocus: false });
            }
        });
    });
    state.menu.addEventListener('focusin', () => revealFocusedControl(state));
}

function revealFocusedControl(state) {
    requestAnimationFrame(() => {
        const focused = document.activeElement;
        if (active !== state || !state.body.contains(focused)) return;
        const bounds = state.body.getBoundingClientRect();
        const rect = focused.getBoundingClientRect();
        if (rect.top < bounds.top) state.body.scrollTop -= bounds.top - rect.top + GAP;
        else if (rect.bottom > bounds.bottom) state.body.scrollTop += rect.bottom - bounds.bottom + GAP;
    });
}

function syncPlacement() {
    if (!active) return;
    const state = active;
    // A sheet or pushed-page dialog is not anchored to the trigger button, and pushing onto a sheet hides the
    // underlying page (emptying the trigger's client rects), so only popover mode requires a laid-out button.
    if (!state.picker.isConnected || (!state.dialog && !state.button.getClientRects().length)
        || Boolean(state.dialog) !== window.matchMedia(MENU_SHEET_QUERY).matches) {
        closeColorMenu();
        return;
    }
    const bounds = viewportBounds();
    if (state.dialog) {
        revealFocusedControl(state);
        return;
    }
    const height = Math.max(0, bounds.bottom - bounds.top - MARGIN * 2);
    state.menu.style.maxBlockSize = `${height}px`;
    state.menu.style.maxInlineSize = `${Math.max(0, bounds.right - bounds.left - MARGIN * 2)}px`;
    const rect = state.menu.getBoundingClientRect();
    const position = positionColorMenu(state.button.getBoundingClientRect(), rect, bounds);
    state.menu.style.left = `${Math.round(position.left)}px`;
    state.menu.style.top = `${Math.round(position.top)}px`;
    revealFocusedControl(state);
}

/** What has the focus when the picker opens: the hex field, where a keyboard starts typing. With a finger the field raises the keyboard of the device over the plane that the finger came to drag, so the plane has it. */
function firstControl(state) {
    return window.matchMedia('(pointer: coarse)').matches ? state.saturation : state.inputs.hex;
}

let stylesheetPromise = null;
let stylesheetLoaded = false;

function ensureColorPickerStylesheet() {
    const loader = globalThis.SillyBunnyAssets?.loadStylesheetAsync;
    if (typeof loader !== 'function') {
        stylesheetLoaded = true;
        return Promise.resolve();
    }
    stylesheetPromise ??= Promise.resolve(loader(COLOR_PICKER_STYLESHEET.href, { id: COLOR_PICKER_STYLESHEET.id }))
        .then(() => {
            stylesheetLoaded = true;
        })
        .catch(() => {
            stylesheetPromise = null;
        });
    return stylesheetPromise;
}

function openColorMenu(picker, button) {
    if (active?.picker === picker) {
        closeColorMenu();
        return;
    }
    const stylesheetReady = ensureColorPickerStylesheet();
    closeColorMenu({ restoreFocus: false });
    picker.opened = false;
    const state = buildMenu(picker, button);
    const onPickerChange = () => {
        if (active !== state || state.writing) return;
        if (!state.hexPending) {
            state.inputs.hex.value = picker.hex;
            state.hexAlpha = picker.color.toRgb().a;
        }
        state.hsv = picker.color.toHsv();
        render(state);
    };
    picker.addEventListener('change', onPickerChange);
    state.unbindPickerChange = () => picker.removeEventListener('change', onPickerChange);
    active = state;
    state.stopWatchingRemoval = watchPickerRemoval(state);
    bindControls(state);
    render(state);
    button.setAttribute('aria-expanded', 'true');
    let presentPopover = null;
    if (window.matchMedia(MENU_SHEET_QUERY).matches) {
        const header = state.menu.querySelector('.sb-color-picker-header');
        const closeButton = state.menu.querySelector('.sb-color-picker-close');
        state.menu.removeAttribute('role');
        state.menu.removeAttribute('aria-labelledby');
        const dialog = openDialog({
            tier: 'dialog',
            title: state.title.textContent,
            content: state.menu,
            className: 'sb-color-picker-dialog',
            sheetQuery: MENU_SHEET_QUERY,
            initialFocus: () => firstControl(state),
        });
        state.title.classList.add('sb-dialog__title');
        dialog.header.querySelector('.sb-dialog__title')?.replaceWith(state.title);
        dialog.root.setAttribute('aria-labelledby', state.title.id);
        header?.remove();
        closeButton?.classList.add('sb-dialog__icon-button');
        dialog.header.querySelector('.sb-dialog__close')?.remove();
        dialog.header.querySelector('.sb-dialog__header-end')?.append(closeButton);
        state.dialog = dialog;
        dialog.closed.then(() => {
            if (active === state) closeColorMenu({ commitPending: false, restoreFocus: false });
        });
        if (!stylesheetLoaded) {
            void stylesheetReady.then(() => {
                if (active === state) syncPlacement();
            });
        }
    } else {
        // Popover's top layer escapes clipped cards. WebKit 16.4 falls back inside any open modal.
        hostOverlayLayer(state.menu);
        if (typeof state.menu.showPopover === 'function') {
            state.menu.setAttribute('popover', 'manual');
            state.menu.showPopover();
        }
        presentPopover = () => {
            if (active !== state) return;
            state.menu.style.visibility = '';
            syncPlacement();
            animateIn(state.menu, [{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_FAST });
            firstControl(state).focus({ preventScroll: true });
        };
    }
    const surface = state.dialog?.root ?? state.menu;
    surface.addEventListener('sb-overlay-host-closing', () => {
        if (active === state) closeColorMenu({ commitPending: false, restoreFocus: false });
    });
    // Opened from a popover or a sheet (the colour of a folder), the picker sits outside it in the page, and a press or a
    // field in the picker would be a press outside the surface under it. It is a child layer of that surface, and goes with it.
    state.unlink = linkChildLayer(surface, picker, () => {
        if (active === state) closeColorMenu({ restoreFocus: false });
    });
    if (presentPopover) {
        if (stylesheetLoaded) {
            presentPopover();
        } else {
            state.menu.style.visibility = 'hidden';
            void stylesheetReady.then(presentPopover);
        }
    }
}

function closeColorMenu({ restoreFocus = true, commitPending = true } = {}) {
    const state = active;
    if (!state) return;
    if (commitPending) state.finalizeHex();
    active = null;
    state.unlink?.();
    state.unbindPickerChange?.();
    state.stopWatchingRemoval?.();
    state.button.setAttribute('aria-expanded', 'false');
    if (state.dialog) state.dialog.close('close');
    else state.menu.remove();
    if (restoreFocus && state.button.isConnected && state.button.getClientRects().length) {
        state.button.focus({ preventScroll: true });
    }
    // A surface that exists only to hold the picker (the popover of a folder's colour) closes with it.
    state.picker.dispatchEvent(new CustomEvent(COLOR_PICKER_CLOSED_EVENT));
}

function enhancePicker(picker) {
    if (!(picker instanceof Element) || picker.closest('#chat')) return null;
    const button = picker.shadowRoot?.querySelector('.button') ?? null;
    if (!button) return null;
    if (active?.picker === picker && active.button !== button) {
        active.button = button;
        active.hsv = picker.color.toHsv();
        render(active);
        syncPlacement();
    }
    button.setAttribute('aria-label', pickerLabel(picker));
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', String(active?.picker === picker));
    if (!picker.shadowRoot.querySelector('[data-sb-color-picker-style]')) {
        const style = document.createElement('style');
        style.dataset.sbColorPickerStyle = '';
        style.textContent = `
            .button { position: relative; width: 52px !important; height: 40px !important;
                padding: 6px !important; border: 0; border-radius: var(--sb-radius-control, 9px);
                background: var(--sb-raised-bg); touch-action: manipulation; }
            .button::before { content: ''; position: absolute; inset: 6px; border-radius: 4px;
                background: repeating-conic-gradient(var(--sb-layer-window) 0% 25%,
                    var(--sb-layer-popover) 0% 50%) 0 / 8px 8px; }
            .button-color { position: relative; border: 1px solid var(--sb-shell-border); border-radius: 4px; }
            .button:focus-visible { outline: none; box-shadow: var(--sb-focus-ring-inset); }
            .button:active, .button[aria-expanded='true'] { background: var(--sb-raised-active-bg); }
            @media (hover: hover) { .button:hover { background: var(--sb-raised-hover-bg); } }
            @media (pointer: coarse) { .button { height: 44px !important; } }
        `;
        picker.shadowRoot.append(style);
    }
    return button;
}

function findEligiblePicker(target) {
    if (!(target instanceof Element)) return null;
    const picker = target.closest(PICKER_SELECTOR);
    if (!picker || picker.closest('#chat')) return null;
    return picker;
}

/**
 * The vendor element builds its shadow DOM in connectedCallback and assigns its colour there, which dispatches a
 * non-bubbling `change` on the picker. A capture listener on the document sees that event for every picker that
 * connects, wherever it is added, so no observer has to watch the page. The shadow DOM is complete once the
 * callback has returned, which is why the work waits for a microtask. A moved picker connects again and gets a
 * new shadow DOM, so it is enhanced again.
 */
function handlePickerConnected(event) {
    const picker = event.target;
    if (!(picker instanceof Element) || !picker.matches(PICKER_SELECTOR)) return;
    queueMicrotask(() => {
        if (picker.isConnected && !picker.shadowRoot?.querySelector('[data-sb-color-picker-style]')) enhancePicker(picker);
    });
}

/**
 * The vendor element has no disconnect signal. An owner that rebuilds its list replaces the picker under an open menu,
 * so the menu closes when the picker or one of its ancestors leaves the document. Only the ancestors are observed, and
 * only while the menu is open.
 */
function watchPickerRemoval(state) {
    const observer = new MutationObserver(() => {
        if (active === state && !state.picker.isConnected) closeColorMenu({ restoreFocus: false, commitPending: false });
    });
    for (let ancestor = state.picker.parentNode; ancestor; ancestor = ancestor.parentNode) {
        observer.observe(ancestor, { childList: true });
    }
    return () => observer.disconnect();
}

function handleDelegatedPickerActivation(event) {
    const picker = findEligiblePicker(event.target);
    if (!picker) return;
    if (!event.composedPath().some(element => element instanceof Element && element.matches('.button'))) return;
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const button = enhancePicker(picker);
    if (button) openColorMenu(picker, button);
}

function handleDelegatedPickerPrepare(event) {
    const picker = findEligiblePicker(event.target);
    if (!picker) return;
    enhancePicker(picker);
    void ensureColorPickerStylesheet();
}

export function initializeColorPickers() {
    initialization ??= customElements.whenDefined(PICKER_SELECTOR).then(() => {
        document.addEventListener('change', handlePickerConnected, { capture: true, passive: true });
        for (const picker of document.querySelectorAll(PICKER_SELECTOR)) {
            enhancePicker(picker);
        }
        document.addEventListener('click', handleDelegatedPickerActivation, true);
        document.addEventListener('keydown', handleDelegatedPickerActivation, true);
        document.addEventListener('focusin', handleDelegatedPickerPrepare, { capture: true, passive: true });
        document.addEventListener('pointerover', handleDelegatedPickerPrepare, { capture: true, passive: true });
        document.addEventListener('pointerdown', event => {
            handleDelegatedPickerPrepare(event);
            if (!active || active.dialog) return;
            const path = event.composedPath();
            if (!path.includes(active.menu) && !path.includes(active.picker)) closeColorMenu({ restoreFocus: false });
        }, { capture: true, passive: true });
        document.addEventListener('scroll', event => {
            if (active && !active.dialog && !active.menu.contains(event.target)) closeColorMenu({ restoreFocus: false });
        }, { capture: true, passive: true });
        window.addEventListener('resize', syncPlacement, { passive: true });
        // The coordinator also reports the Android host's keyboard, which never resizes `visualViewport` in the app.
        subscribeViewport(() => syncPlacement(), { sources: ['visualViewport'] });
    });
    return initialization;
}
