/*
 * Labelled message menu shared by Roleplay and Conversation message actions.
 * Desktop: a popover anchored to its trigger (or a pointer position).
 * In the mobile layout (MENU_SHEET_QUERY: max-width 768px or max-height 360px): a bottom sheet built on sillybunny-sheet.js.
 * Callers pass sections of rows; each row's onSelect runs after the menu has closed.
 */

import { translate } from './i18n.js';
import { MOTION_EASE_OUT_CUBIC, MOTION_FAST, MOTION_POPOVER_CLOSE, animateIn, animateOut, stopMotion } from './sillybunny-motion.js';
import { blockUpstreamDrawerClose, createSheetController } from './sillybunny-sheet.js';
import { MENU_LAYER_CLOSED_EVENT, hostOverlayLayer, isChildLayerOf } from './sillybunny-editor/overlay-host.js';
import { MENU_SHEET_QUERY } from './sillybunny-editor/breakpoints.js';
import { bindSheetSwipeClose, createSheetHandle, FOCUSABLE_SELECTOR, getMenuKeyTarget, ownsMenuKey } from './sillybunny-editor/sheet-gestures.js';
import { HOST_KEYBOARD_INSET_EVENT, getVisibleViewportRect } from './viewport-coordinator.js';
import { avoidsAutoTextFocus, focusAutoTarget, focusOnlyTextEntry, resolveAutoFocusTarget, shouldSkipAutoFocus } from './sillybunny-editor/touch-focus.js';

const POPOVER_GAP = 6;
const POPOVER_MARGIN = 8;
const POPOVER_MIN_HEIGHT = 120;
const SHEET_TITLE_ID = 'sb-action-sheet-title';
const MENU_ID = 'sb-action-menu';
const MIN_REACTION_CELL = 40;
const REACTION_GAP = 4;
const ITEM_SELECTOR = '[role^="menuitem"]:not([aria-disabled="true"])';

/**
 * @typedef {object} ActionMenuItem
 * @property {string} label
 * @property {string|Element} [icon] - Font Awesome classes, or an element to clone.
 * @property {string} [detail] - Secondary text after the label.
 * @property {string} [title] - Tooltip for the row.
 * @property {boolean} [danger]
 * @property {boolean} [disabled]
 * @property {'radio'|'check'} [kind] - Stateful indicator; checked-only items default to radio.
 * @property {boolean} [checked]
 * @property {Record<string, string>} [data] - Written to the item's `dataset`, for example a marker that tests or tools read.
 * @property {(event: MouseEvent) => void} onSelect
 */

/**
 * @typedef {object} ActionMenuReaction
 * @property {string} text - The emoji. Empty for a button that draws an icon.
 * @property {string} [label] - The accessible name; an emoji needs one, because its glyph is read as a name only by some screen readers.
 * @property {string} [icon] - Font Awesome classes, for a button with no text, such as More Reactions.
 * @property {boolean} [pressed] - Whether the reaction is chosen. A button without it is a command, not a toggle.
 * @property {(event: MouseEvent) => void} onSelect
 */

/** @typedef {({ items: ActionMenuItem[] } | { reactions: ActionMenuReaction[] }) & { title?: string }} ActionMenuSection */

let mobileQuery = null;
let open = null;
let initialized = false;

function isMobileLayout() {
    mobileQuery ??= window.matchMedia(MENU_SHEET_QUERY);
    return mobileQuery.matches;
}

function createIcon(icon) {
    if (icon instanceof Element) {
        const clone = /** @type {Element} */ (icon.cloneNode(true));
        clone.setAttribute('aria-hidden', 'true');
        clone.removeAttribute('id');
        return clone;
    }
    const element = document.createElement('i');
    element.className = icon || 'fa-solid fa-puzzle-piece';
    element.setAttribute('aria-hidden', 'true');
    return element;
}

function createStateIndicator(kind, checked) {
    const indicator = document.createElement('span');
    indicator.className = `sb-action-menu-indicator sb-action-menu-indicator--${kind}`;
    indicator.dataset.kind = kind;
    indicator.classList.toggle('is-checked', checked);
    indicator.setAttribute('aria-hidden', 'true');
    if (kind === 'radio' && checked) {
        const dot = document.createElement('span');
        dot.className = 'sb-action-menu-indicator-dot';
        indicator.append(dot);
    }
    if (kind === 'check' && checked) {
        const check = document.createElement('i');
        check.className = 'sb-action-menu-indicator-check fa-solid fa-check';
        check.setAttribute('aria-hidden', 'true');
        indicator.append(check);
    }
    return indicator;
}

function createSeparator() {
    const separator = document.createElement('div');
    separator.className = 'sb-action-menu-separator';
    separator.setAttribute('role', 'separator');
    return separator;
}

/** @param {ActionMenuSection[]} sections */
function buildMenu(sections, label) {
    const menu = document.createElement('div');
    menu.className = 'sb-action-menu';
    menu.id = MENU_ID;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', label);

    const populated = sections.filter(section => ('reactions' in section ? section.reactions : section.items).length);
    populated.forEach((section, index) => {
        if (index > 0) {
            menu.append(createSeparator());
        }
        let container = menu;
        if (section.title) {
            container = document.createElement('div');
            container.setAttribute('role', 'group');
            const heading = document.createElement('h3');
            // A `role="menu"` may own only items, groups and separators, so a heading in a group fails aria-required-children;
            // the group is named through aria-labelledby, which reads the text whatever the role.
            heading.setAttribute('role', 'presentation');
            heading.className = 'sb-action-menu-section-title';
            heading.id = `${MENU_ID}-section-${index}`;
            heading.textContent = section.title;
            container.setAttribute('aria-labelledby', heading.id);
            container.append(heading);
            menu.append(container);
        }
        if ('reactions' in section) {
            const group = document.createElement('div');
            group.className = 'sb-action-menu-reactions';
            group.setAttribute('role', 'group');
            for (const reaction of section.reactions) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'sb-action-menu-reaction';
                const isToggle = typeof reaction.pressed === 'boolean';
                button.setAttribute('role', isToggle ? 'menuitemcheckbox' : 'menuitem');
                if (isToggle) {
                    button.setAttribute('aria-checked', String(reaction.pressed));
                }
                if (reaction.label) {
                    button.setAttribute('aria-label', reaction.label);
                    button.title = reaction.label;
                }
                if (reaction.icon) {
                    button.append(createIcon(reaction.icon));
                } else {
                    button.textContent = reaction.text;
                }
                button.addEventListener('click', event => activate(event, reaction.onSelect));
                group.append(button);
            }
            container.append(group);
            return;
        }
        for (const item of section.items) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'sb-action-menu-item';
            button.classList.toggle('is-danger', Boolean(item.danger));
            const kind = item.kind === 'check' || item.kind === 'radio'
                ? item.kind
                : typeof item.checked === 'boolean' ? 'radio' : null;
            const checked = Boolean(item.checked);
            button.setAttribute('role', kind === 'check' ? 'menuitemcheckbox' : kind === 'radio' ? 'menuitemradio' : 'menuitem');
            if (kind) button.setAttribute('aria-checked', String(checked));
            if (item.title && item.title !== item.label) {
                button.title = item.title;
            }
            if (item.disabled) {
                button.setAttribute('aria-disabled', 'true');
            }
            if (item.data) {
                Object.assign(button.dataset, item.data);
            }
            const text = document.createElement('span');
            text.className = 'sb-action-menu-label';
            text.textContent = item.label;
            const leading = kind ? createStateIndicator(kind, checked)
                : item.icon ? createIcon(item.icon) : document.createElement('span');
            if (!kind && !item.icon) leading.classList.add('sb-action-menu-leading');
            leading.setAttribute('aria-hidden', 'true');
            button.append(leading, text);
            if (item.detail) {
                const detail = document.createElement('span');
                detail.className = 'sb-action-menu-detail';
                detail.textContent = item.detail;
                button.append(detail);
            }
            button.addEventListener('click', event => {
                if (!item.disabled) {
                    activate(event, item.onSelect);
                }
            });
            container.append(button);
        }
    });
    menu.addEventListener('keydown', handleMenuKeydown);
    return menu;
}

/**
 * A reaction row in a grid keeps to one row at any width by shrinking its cells, down to 40px. Below that the emoji that
 * would not fit leave the row, from the end, and a button that is a command (More Reactions) stays. Called when the menu
 * is in the document and shown, so that the width is known.
 */
function fitReactionRows(menu) {
    for (const group of menu.querySelectorAll('.sb-action-menu-reactions')) {
        const style = getComputedStyle(group);
        if (style.display !== 'grid') {
            continue;
        }
        const width = group.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
        const capacity = Math.floor((width + REACTION_GAP) / (MIN_REACTION_CELL + REACTION_GAP));
        const toggles = [...group.children].filter(button => button.getAttribute('role') === 'menuitemcheckbox');
        for (let surplus = group.children.length - capacity; surplus > 0 && toggles.length; surplus--) {
            toggles.pop().remove();
        }
    }
}

function activate(event, onSelect) {
    event.preventDefault();
    event.stopPropagation();
    // Close first so focus returns to the trigger before the action moves it (popups, editors).
    closeActionMenu({ restoreFocus: true });
    onSelect(event);
}

function getItems() {
    return open?.menu ? Array.from(/** @type {NodeListOf<HTMLElement>} */ (open.menu.querySelectorAll(ITEM_SELECTOR))) : [];
}

function handleMenuKeydown(event) {
    const items = getItems();
    if (!items.length) {
        return;
    }
    const current = /** @type {HTMLElement} */ (document.activeElement);
    const index = items.indexOf(current);
    const inReactions = current?.classList.contains('sb-action-menu-reaction');
    let next = -1;
    switch (event.key) {
        case 'ArrowDown':
        case 'ArrowUp': {
            // The reaction row is one stop for vertical movement; Left and Right move inside it.
            const stops = items.filter(item => !item.classList.contains('sb-action-menu-reaction') || !item.previousElementSibling);
            const stop = inReactions ? /** @type {HTMLElement} */ (current.parentElement.firstElementChild) : current;
            next = items.indexOf(getMenuKeyTarget(event.key, stops, stop));
            break;
        }
        case 'ArrowLeft':
        case 'ArrowRight':
            if (!inReactions) {
                return;
            }
            next = index + (event.key === 'ArrowRight' ? 1 : -1);
            if (!items[next]?.classList.contains('sb-action-menu-reaction')) {
                return;
            }
            break;
        case 'Home':
        case 'End':
            next = items.indexOf(getMenuKeyTarget(event.key, items, current));
            break;
        default:
            return;
    }
    event.preventDefault();
    // Arrow keys would otherwise swipe the message underneath.
    event.stopPropagation();
    if (!items[next]) {
        return;
    }
    items[next].focus({ preventScroll: true });
    revealItem(items[next], { first: next === 0, last: next === items.length - 1 });
}

/**
 * The scroll offset that brings a row into view with the least movement.
 * All values share one coordinate space: the row and view edges are viewport positions.
 */
export function getRevealScrollTop({ scrollTop, viewTop, viewBottom, itemTop, itemBottom }) {
    // Whole pixels, so a fractional row edge cannot stay a fraction outside the view.
    if (itemTop < viewTop) {
        return scrollTop - Math.ceil(viewTop - itemTop);
    }
    if (itemBottom > viewBottom) {
        return scrollTop + Math.ceil(itemBottom - viewBottom);
    }
    return scrollTop;
}

/**
 * Focus uses preventScroll so the browser does not scroll the page behind a fixed layer, which means
 * a menu that scrolls (a popover capped to a short window, or a sheet body) must reveal the row itself.
 * The first and last rows scroll to the edge so the padding and a section title stay in view.
 */
function revealItem(item, { first, last }) {
    const scroller = item.closest('.sb-action-popover, .sb-action-sheet-body');
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight) {
        return;
    }
    if (first || last) {
        scroller.scrollTop = first ? 0 : scroller.scrollHeight;
        return;
    }
    const viewTop = scroller.getBoundingClientRect().top + scroller.clientTop;
    const itemRect = item.getBoundingClientRect();
    scroller.scrollTop = getRevealScrollTop({
        scrollTop: scroller.scrollTop,
        viewTop,
        viewBottom: viewTop + scroller.clientHeight,
        itemTop: itemRect.top,
        itemBottom: itemRect.bottom,
    });
}

/**
 * Builds the sheet for one opening. It leaves the DOM when its exit ends, so a closed menu keeps no
 * hidden `role="menu"` with the shared id and no state a caller wrote on the frame.
 */
function createSheet() {
    const backdrop = document.createElement('button');
    backdrop.type = 'button';
    backdrop.className = 'sb-action-sheet-backdrop';
    backdrop.tabIndex = -1;
    backdrop.hidden = true;
    backdrop.setAttribute('aria-label', translate('Close'));

    const element = document.createElement('div');
    element.className = 'sb-action-sheet';
    element.hidden = true;
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-modal', 'true');
    element.setAttribute('aria-labelledby', SHEET_TITLE_ID);
    element.tabIndex = -1;

    const header = document.createElement('div');
    header.className = 'sb-action-sheet-header';
    const heading = document.createElement('div');
    heading.className = 'sb-action-sheet-heading';
    const title = document.createElement('h2');
    title.id = SHEET_TITLE_ID;
    title.className = 'sb-action-sheet-title';
    const subtitle = document.createElement('div');
    subtitle.className = 'sb-action-sheet-subtitle';
    heading.append(title, subtitle);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'sb-action-sheet-close';
    close.title = translate('Close');
    close.setAttribute('aria-label', translate('Close'));
    close.append(createIcon('fa-solid fa-xmark'));
    close.addEventListener('click', () => closeActionMenu({ restoreFocus: true }));
    header.append(heading, close);

    const body = document.createElement('div');
    body.className = 'sb-action-sheet-body';
    element.append(createSheetHandle(), header, body);
    document.body.append(backdrop, element);

    const controller = createSheetController({
        sheet: element,
        backdrop,
        getInitialFocus: () => resolveAutoFocusTarget(open?.initialFocus?.(), null) ?? (open?.keyboard ? getItems()[0] : null) ?? element,
        getReturnFocus: () => (open?.returnFocusTo?.isConnected ? open.returnFocusTo : open?.trigger?.isConnected ? open.trigger : null),
        canAnimateClose: () => isMobileLayout(),
        onClose: () => finishClose(),
        onHidden: () => {
            backdrop.remove();
            element.remove();
        },
    });
    bindSheetSwipeClose({ sheet: element, backdrop, headerSelector: '.sb-action-sheet-header', close: () => closeActionMenu({ restoreFocus: true }) });
    return { element, backdrop, title, subtitle, body, controller };
}

/**
 * The part of the layout viewport that the user can see. The visual viewport is smaller while the page is
 * zoomed in or an on-screen keyboard is open, and a fixed popover is placed in layout viewport coordinates.
 * Its rectangle already lies inside the layout viewport, so it is not clipped by `innerWidth` and `innerHeight`:
 * WebKit reports those as the visual size while zoomed, and clipping would collapse a panned viewport to nothing.
 * The coordinator supplies the rectangle so that the Android app, whose WebView never shrinks for the keyboard, agrees with browsers.
 */
function getVisibleViewport() {
    const { left, top, right, bottom } = getVisibleViewportRect();
    return { left, top, right, bottom };
}

/** True when the popover's left edge lines up with the trigger's left edge instead of its right edge. */
function isLeftAligned({ alignment, point, trigger, anchor, bounds }) {
    if (alignment === 'start' || alignment === 'end') {
        const rtl = getComputedStyle(trigger).direction === 'rtl';
        return (alignment === 'start') !== rtl;
    }
    return point ? true : (anchor.left + anchor.right) / 2 < (bounds.left + bounds.right) / 2;
}

/**
 * Places the popover beside its anchor, trailing-aligned to the trigger, inside `bounds` and the visible viewport.
 * Triggers in the start half of the bounds (mirrored rows) align to their start edge instead.
 * Exported for other body-mounted popovers (the shared editor picker) so placement stays identical.
 * @param {'auto'|'start'|'end'|'center'} [alignment='auto'] Explicit inline alignment: `start` for wide picker triggers, `end` for a
 *     small menu button at the end of a row or card that sits inside much wider bounds, `center` for a wide text such as a title.
 * @returns {string} transform-origin for the opening animation.
 */
export function positionPopover(popover, trigger, point, boundsElement, alignment = 'auto') {
    const boundsRect = boundsElement?.getBoundingClientRect();
    const view = getVisibleViewport();
    const bounds = boundsRect && boundsRect.width > 0
        ? {
            left: Math.max(boundsRect.left, view.left),
            right: Math.min(boundsRect.right, view.right),
            top: Math.max(boundsRect.top, view.top),
            bottom: Math.min(boundsRect.bottom, view.bottom),
        }
        : view;
    const anchor = point
        ? { left: point.x, right: point.x, top: point.y, bottom: point.y }
        : trigger.getBoundingClientRect();

    popover.style.maxBlockSize = '';
    const natural = popover.scrollHeight + 2;
    const below = bounds.bottom - anchor.bottom - POPOVER_GAP - POPOVER_MARGIN;
    const above = anchor.top - bounds.top - POPOVER_GAP - POPOVER_MARGIN;
    const placeAbove = natural > below && above > below;
    // The minimum keeps a menu usable beside a trigger at the edge of the bounds, but never exceeds the bounds themselves.
    const boundsRoom = Math.max(0, bounds.bottom - bounds.top - 2 * POPOVER_MARGIN);
    const available = Math.min(Math.max(POPOVER_MIN_HEIGHT, placeAbove ? above : below), boundsRoom);
    popover.style.maxBlockSize = `${Math.floor(available)}px`;
    const height = Math.min(natural, available);
    const width = popover.offsetWidth;

    const leftAligned = isLeftAligned({ alignment, point, trigger, anchor, bounds });
    let left = leftAligned ? anchor.left : anchor.right - width;
    if (alignment === 'center') {
        left = (anchor.left + anchor.right - width) / 2;
    }
    if (point && left + width > bounds.right - POPOVER_MARGIN) {
        left = anchor.left - width;
    }
    const minLeft = bounds.left + POPOVER_MARGIN;
    const maxLeft = bounds.right - POPOVER_MARGIN - width;
    left = maxLeft < minLeft
        ? Math.max(bounds.left, Math.min(left, bounds.right - width))
        : Math.min(Math.max(left, minLeft), maxLeft);
    // When the minimum height does not fit beside the trigger, the menu slides over it rather than leave the bounds.
    const minTop = bounds.top + POPOVER_MARGIN;
    const maxTop = bounds.bottom - POPOVER_MARGIN - height;
    const top = Math.min(Math.max(placeAbove ? anchor.top - POPOVER_GAP - height : anchor.bottom + POPOVER_GAP, minTop), Math.max(minTop, maxTop));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    const originX = Math.round((anchor.left + anchor.right) / 2 - left);
    return `${originX}px ${placeAbove ? '100%' : '0'}`;
}

/** @type {{ stop: () => void }|null} */
let visualViewportWatch = null;

/**
 * An on-screen keyboard or a pan moves the visual viewport without a window resize or a document scroll
 * (iOS, and Chrome with the keyboard in resizes-visual mode), so an open popover places itself again, once per frame.
 */
function watchVisualViewport() {
    const visual = window.visualViewport;
    if (!visual || visualViewportWatch) {
        return;
    }
    let pending = false;
    let frameId = 0;
    const reposition = () => {
        pending = false;
        const state = open;
        if (state?.kind !== 'popover' || (!state.point && !state.trigger?.isConnected)) {
            return;
        }
        positionPopover(state.popover, state.trigger, state.point ?? null, state.bounds, state.alignment);
    };
    const schedule = () => {
        if (!pending) {
            pending = true;
            frameId = requestAnimationFrame(reposition);
        }
    };
    visual.addEventListener('resize', schedule, { passive: true });
    visual.addEventListener('scroll', schedule, { passive: true });
    // The Android app's WebView never resizes the visual viewport for the keyboard; the host reports it instead.
    window.addEventListener(HOST_KEYBOARD_INSET_EVENT, schedule, { passive: true });
    visualViewportWatch = {
        stop() {
            visual.removeEventListener('resize', schedule);
            visual.removeEventListener('scroll', schedule);
            window.removeEventListener(HOST_KEYBOARD_INSET_EVENT, schedule);
            if (pending) {
                cancelAnimationFrame(frameId);
            }
        },
    };
}

function setTriggerExpanded(trigger, expanded, controlsId = MENU_ID) {
    if (!trigger) {
        return;
    }
    trigger.setAttribute('aria-expanded', String(expanded));
    if (expanded && controlsId) {
        trigger.setAttribute('aria-controls', controlsId);
    } else {
        trigger.removeAttribute('aria-controls');
    }
}

function finishClose() {
    const state = open;
    if (!state) {
        return;
    }
    open = null;
    visualViewportWatch?.stop();
    visualViewportWatch = null;
    if (state.trackTrigger !== false) {
        setTriggerExpanded(state.trigger, false);
    }
    const root = state.kind === 'popover' ? state.popover : state.frame.element;
    if (root.id) {
        // A picker that was opened from inside this surface goes with it.
        document.dispatchEvent(new CustomEvent(MENU_LAYER_CLOSED_EVENT, { detail: root.id }));
    }
    if (state.frame) {
        releaseSheetIds(state);
    }
    state.onClose?.();
}

/**
 * A sheet stays in the DOM while it animates out, and the next menu may open in that time (a row that
 * opens a nested menu does). The leaving sheet gives up the ids the next one uses, so `aria-controls`
 * and `aria-labelledby` never resolve to the sheet that is on its way out.
 */
function releaseSheetIds({ frame, menu }) {
    frame.title.removeAttribute('id');
    frame.element.removeAttribute('aria-labelledby');
    menu?.removeAttribute('id');
}

/**
 * Opens the menu, or closes it when it is already open for the same trigger.
 * @param {object} options
 * @param {HTMLElement} options.trigger
 * @param {ActionMenuSection[]} options.sections
 * @param {string} [options.title]
 * @param {string} [options.subtitle]
 * @param {{ x: number, y: number }|null} [options.point] - Desktop: open at this pointer position.
 * @param {boolean} [options.keyboard] - Focus the first row instead of the surface.
 * @param {Element|null} [options.bounds] - Desktop popover stays inside this element.
 * @param {boolean} [options.forcePopover=false] - Use an anchored popover even on mobile.
 * @param {'auto'|'start'|'end'} [options.alignment='auto'] - Popover inline alignment; see `positionPopover`.
 * @param {() => void} [options.onClose]
 * @param {boolean} [options.trackTrigger=true] - False leaves `aria-expanded` and `aria-controls` of the trigger alone, for a trigger
 * whose own `aria-expanded` says something else, such as the heading of a section that opens and closes.
 * @param {HTMLElement|null} [options.returnFocusTo] - Where focus goes when the menu closes, when that is not the trigger. A menu that the
 * Menu key opened on a message returns to the message, whose own buttons are not Tab stops.
 */
export function openActionMenu({ trigger, sections, title = translate('Message Actions'), subtitle = '', point = null, keyboard = false, bounds = null, forcePopover = false, alignment = 'auto', onClose = null, trackTrigger = true, returnFocusTo = null }) {
    if (trigger && !trigger.isConnected) {
        return;
    }
    initialize();
    if (open?.trigger === trigger && !point) {
        closeActionMenu({ restoreFocus: true });
        return;
    }
    closeActionMenu({ animate: false, restoreFocus: false });

    const menu = buildMenu(sections, title);
    if (!menu.querySelector('[role^="menuitem"]')) {
        return;
    }

    if (isMobileLayout() && !forcePopover) {
        const frame = createSheet();
        frame.title.textContent = title;
        frame.subtitle.textContent = subtitle;
        frame.subtitle.hidden = !subtitle;
        // A single-section menu with the sheet's own title needs no duplicate heading or group label.
        const headings = menu.querySelectorAll('.sb-action-menu-section-title');
        if (!menu.querySelector('[role="separator"]') && headings.length === 1 && headings[0].textContent === title) {
            headings[0].hidden = true;
            headings[0].parentElement?.removeAttribute('aria-labelledby');
        }
        frame.body.replaceChildren(menu);
        hostOverlayLayer(frame.backdrop, frame.element);
        frame.element.addEventListener('keydown', handleFrameKeydown);
        open = { kind: 'sheet', frame, trigger, menu, keyboard, onClose, trackTrigger, returnFocusTo };
        if (trackTrigger) {
            setTriggerExpanded(trigger, true);
        }
        frame.controller.open();
        fitReactionRows(menu);
        return;
    }

    const popover = document.createElement('div');
    popover.className = 'sb-action-popover';
    popover.tabIndex = -1;
    popover.append(menu);
    popover.addEventListener('keydown', handlePopoverKeydown);
    popover.addEventListener('focusout', handlePopoverFocusOut);
    blockUpstreamDrawerClose(popover);
    hostOverlayLayer(popover);
    fitReactionRows(menu);
    const origin = positionPopover(popover, trigger, point, bounds, alignment);
    open = { kind: 'popover', trigger, menu, popover, keyboard, onClose, point, bounds, alignment, trackTrigger, returnFocusTo };
    watchVisualViewport();
    if (trackTrigger) {
        setTriggerExpanded(trigger, true);
    }
    // Popovers open with a 200ms fade and a scale from 0.96 to 1, so they grow out of the trigger.
    animateIn(popover, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], {
        duration: MOTION_FAST,
        easing: MOTION_EASE_OUT_CUBIC,
        styles: { 'transform-origin': origin },
    });
    requestAnimationFrame(() => {
        if (open?.popover === popover && !popover.contains(document.activeElement)) {
            ((keyboard ? getItems()[0] : null) ?? popover)?.focus({ preventScroll: true });
        }
    });
}

/**
 * Opens a popover or, in the mobile layout, a sheet around `content`.
 * @param {object} options
 * @param {boolean} [options.arrowKeys=false] - Up, Down, Home and End walk the controls of the content in document order: Down and
 *     Up wrap, Home and End go to the first and the last. For a short list of related controls (a pick-several list, a small form),
 *     as DESIGN.md asks: "arrow keys move around a group of related controls" (Keyboard). It is a list walk, not a spatial one, and
 *     Tab keeps its own order. A field keeps the keys that it uses itself (`ownsMenuKey()`).
 * @param {'auto'|'start'|'end'|'center'} [options.alignment='auto'] - Popover inline alignment; see `positionPopover`.
 * @param {HTMLElement|null} [options.returnFocusTo] - As in `openActionMenu()`, for a popover that a keyboard shortcut opens.
 * @returns {{ close: () => void, reposition: () => void, readonly isOpen: boolean }} `reposition` places the popover again after its
 *     content has changed its height; a sheet needs none.
 */
export function openPopover({ trigger, content, title = '', titleLabel = null, titleInput = null, bounds = null, initialFocus = null, onClose = null, trackTrigger = true, arrowKeys = false, alignment = 'auto', returnFocusTo = null }) {
    if (!(trigger instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        throw new TypeError('openPopover requires a trigger and content element');
    }
    initialize();
    if (open?.trigger === trigger && open.custom) {
        closeActionMenu({ restoreFocus: true });
        return { close: () => closeActionMenu({ restoreFocus: true }), reposition() {}, get isOpen() { return false; } };
    }
    closeActionMenu({ animate: false, restoreFocus: false });
    let resolvedInitialFocus = false;
    let cachedInitialFocus = null;
    const getInitialFocus = typeof initialFocus === 'function'
        ? () => {
            if (!resolvedInitialFocus) {
                resolvedInitialFocus = true;
                cachedInitialFocus = initialFocus();
            }
            return cachedInitialFocus;
        }
        : null;
    if (isMobileLayout()) {
        const frame = createSheet();
        if (titleLabel && titleInput) {
            titleLabel.hidden = true;
            titleInput.setAttribute('aria-labelledby', SHEET_TITLE_ID);
        }
        frame.title.textContent = title;
        frame.title.hidden = !title;
        frame.subtitle.hidden = true;
        frame.body.replaceChildren(content);
        hostOverlayLayer(frame.backdrop, frame.element);
        if (arrowKeys) frame.element.addEventListener('keydown', handleControlsKeydown);
        open = { kind: 'sheet', frame, trigger, keyboard: false, custom: true, initialFocus: getInitialFocus, onClose, trackTrigger, arrowKeys, returnFocusTo };
        if (trackTrigger) {
            setTriggerExpanded(trigger, true, null);
        }
        frame.controller.open();
        // A prompt of one field, opened by a tap, takes the focus in the tap's own task: iOS opens the keyboard for no later focus.
        if (getInitialFocus && avoidsAutoTextFocus()) {
            focusOnlyTextEntry(content, getInitialFocus());
        }
        return { close: () => closeActionMenu({ restoreFocus: true }), reposition() {}, get isOpen() { return open?.frame === frame; } };
    }

    const popover = document.createElement('div');
    popover.className = 'sb-action-popover sb-custom-popover';
    popover.tabIndex = -1;
    popover.setAttribute('role', 'dialog');
    if (title) popover.setAttribute('aria-label', title);
    if (titleLabel && titleInput) {
        titleLabel.hidden = false;
        titleLabel.id ||= 'sb-custom-popover-title';
        titleInput.setAttribute('aria-labelledby', titleLabel.id);
    }
    popover.append(content);
    popover.addEventListener('keydown', handlePopoverKeydown);
    popover.addEventListener('focusout', handlePopoverFocusOut);
    blockUpstreamDrawerClose(popover);
    hostOverlayLayer(popover);
    const origin = positionPopover(popover, trigger, null, bounds, alignment);
    open = { kind: 'popover', trigger, popover, keyboard: false, custom: true, initialFocus: getInitialFocus, onClose, bounds, alignment, trackTrigger, arrowKeys, returnFocusTo };
    watchVisualViewport();
    if (trackTrigger) {
        setTriggerExpanded(trigger, true, null);
    }
    animateIn(popover, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], {
        duration: MOTION_FAST,
        easing: MOTION_EASE_OUT_CUBIC,
        styles: { 'transform-origin': origin },
    });
    if (getInitialFocus && avoidsAutoTextFocus()) {
        focusOnlyTextEntry(content, getInitialFocus());
    }
    requestAnimationFrame(() => {
        // Preserve synchronous one-field prompt focus so focusAutoTarget does not fall back to the popover on touch.
        if (open?.popover === popover && !popover.contains(document.activeElement)) {
            focusAutoTarget(getInitialFocus?.(), { fallback: popover });
        }
    });
    return {
        close: () => closeActionMenu({ restoreFocus: true }),
        reposition() {
            if (open?.popover === popover) positionPopover(popover, trigger, null, bounds, alignment);
        },
        get isOpen() { return open?.popover === popover; },
    };
}

export function closeActionMenu({ animate = true, restoreFocus = false } = {}) {
    const state = open;
    if (!state) {
        return;
    }
    if (state.kind === 'sheet') {
        state.frame.controller.close({ animate, restoreFocus });
        return;
    }
    const { popover } = state;
    const trigger = state.returnFocusTo?.isConnected ? state.returnFocusTo : state.trigger;
    const hadFocus = popover.contains(document.activeElement);
    finishClose();
    stopMotion(popover);
    const motion = animateOut(popover, [{ opacity: 1 }, { opacity: 0 }], () => {
        popover.hidden = true;
    }, { enabled: animate, duration: MOTION_POPOVER_CLOSE, onEnd: () => popover.remove() });
    if (!motion) {
        popover.remove();
    }
    if (restoreFocus && hadFocus && trigger?.isConnected && !shouldSkipAutoFocus(trigger)) {
        trigger.focus({ preventScroll: true });
    }
}

export function isActionMenuOpen(trigger = null) {
    return Boolean(open) && (!trigger || open.trigger === trigger);
}

/** The element the open menu belongs to, for callers that keep a row expanded while it is open. */
export function getActionMenuTrigger() {
    return open?.trigger ?? null;
}

function handlePopoverKeydown(event) {
    if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        closeActionMenu({ restoreFocus: true });
        return;
    }
    if (event.key === 'Tab') {
        if (open?.custom) {
            const stops = getTabStops(open.popover);
            if (!stops.length) return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.shiftKey ? -1 : 1;
            let index = stops.indexOf(document.activeElement);
            if (index < 0 && event.shiftKey) index = 0;
            // A control that a stylesheet hides, such as the clear button of an empty search field, takes no focus: the next one does.
            for (let tries = 0; tries < stops.length; tries++) {
                index = (index + step + stops.length) % stops.length;
                stops[index].focus({ preventScroll: true });
                if (document.activeElement === stops[index]) return;
            }
            return;
        }
        // Menus close when focus moves on, as GTK popover menus do.
        closeActionMenu({ restoreFocus: true });
        event.preventDefault();
        return;
    }
    handleFrameKeydown(event);
    handleControlsKeydown(event);
}

/** The controls of a custom popover or sheet that a key can reach, in document order. */
function getControls(root) {
    return [...root.querySelectorAll(FOCUSABLE_SELECTOR)].filter(node => !node.hidden && node.getAttribute('aria-hidden') !== 'true');
}

/** The controls that Tab stops at. A radio group is one stop, at its chosen radio, and the arrow keys move inside it. */
function getTabStops(root) {
    const controls = getControls(root);
    const isRadio = node => node instanceof HTMLInputElement && node.type === 'radio';
    const chosen = new Set(controls.filter(node => isRadio(node) && node.checked).map(node => node.name));
    return controls.filter(node => !isRadio(node) || node.checked || !chosen.has(node.name));
}

/** Up, Down, Home and End between the controls of a custom surface that opted in with `arrowKeys`. */
function handleControlsKeydown(event) {
    if (!open?.arrowKeys || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || ownsMenuKey(event.target, event.key)) {
        return;
    }
    const root = open.kind === 'popover' ? open.popover : open.frame.body;
    const target = getMenuKeyTarget(event.key, getControls(root).filter(node => node.getClientRects().length > 0), document.activeElement);
    if (!target) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    target.focus({ preventScroll: true });
}

/**
 * A menu that a pointer opened keeps the focus on its frame, and the close button of a sheet is outside the menu: the keys that
 * move between rows enter the menu from there. A key that is pressed inside the menu already reached its own handler.
 */
function handleFrameKeydown(event) {
    if (open?.menu && event.target instanceof Node && !open.menu.contains(event.target)) {
        handleMenuKeydown(event);
    }
}

/**
 * True for a layer that a picker opened from inside the open menu surface (it carries that surface's id): the surface stays open
 * under it, and a press, a scroll or the focus in the layer is not one outside the surface.
 */
function isChildLayerOfOpen(node) {
    return Boolean(open) && isChildLayerOf(open.kind === 'popover' ? open.popover : open.frame.element, node);
}

function handlePopoverFocusOut(event) {
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (open?.kind === 'popover' && next && !open.popover.contains(next) && next !== open.trigger && !isChildLayerOfOpen(next)) {
        closeActionMenu();
    }
}

function handlePointerDownCapture(event) {
    if (open?.kind !== 'popover') {
        return;
    }
    const target = event.target instanceof Node ? event.target : null;
    if (target && (open.popover.contains(target) || open.trigger?.contains(target) || isChildLayerOfOpen(target))) {
        return;
    }
    closeActionMenu();
}

/**
 * Safari does not focus a button that is pressed: it moves the focus to the nearest focusable ancestor, which the focus-out
 * rule reads as a move out of the popover and closes it. The click that follows then opens it again. Cancelling the press
 * keeps the focus where it is, and the click of the trigger closes the popover.
 */
function handleMouseDownCapture(event) {
    const target = event.target instanceof Node ? event.target : null;
    if (open?.kind === 'popover' && !open.point && target && open.trigger?.contains(target)) {
        event.preventDefault();
    }
}

function handleScrollIntent(event) {
    if (open?.kind !== 'popover') {
        return;
    }
    if (event.type === 'keydown' && !['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) {
        return;
    }
    const target = event.target instanceof Node ? event.target : null;
    if (target && (open.popover.contains(target) || isChildLayerOfOpen(target))) {
        return;
    }
    closeActionMenu();
}

/**
 * The menu's own key handlers sit on the menu, so a menu that is open while the focus is elsewhere (something moved it) would
 * ignore Escape. Escape then closes it and gives the focus back to its trigger.
 */
function handleEscapeFromOutside(event) {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !open) {
        return;
    }
    const root = open.kind === 'popover' ? open.popover : open.frame.element;
    if (event.target instanceof Node && (root.contains(event.target) || isChildLayerOfOpen(event.target))) {
        return;
    }
    const trigger = open.returnFocusTo?.isConnected ? open.returnFocusTo : open.trigger;
    event.preventDefault();
    event.stopPropagation();
    closeActionMenu({ restoreFocus: true });
    if (trigger?.isConnected && !shouldSkipAutoFocus(trigger)) {
        trigger.focus({ preventScroll: true });
    }
}

function handleLayoutChange() {
    closeActionMenu({ animate: false });
}

function initialize() {
    if (initialized) {
        return;
    }
    initialized = true;
    mobileQuery ??= window.matchMedia(MENU_SHEET_QUERY);
    mobileQuery.addEventListener('change', handleLayoutChange);
    window.addEventListener('pointerdown', handlePointerDownCapture, true);
    window.addEventListener('mousedown', handleMouseDownCapture, true);
    window.addEventListener('wheel', handleScrollIntent, { capture: true, passive: true });
    window.addEventListener('touchmove', handleScrollIntent, { capture: true, passive: true });
    window.addEventListener('keydown', handleScrollIntent, { capture: true, passive: true });
    window.addEventListener('keydown', handleEscapeFromOutside, true);
    window.addEventListener('resize', handleLayoutChange, { passive: true });
    // Layout-driven scrolls (streaming, scroll anchoring) keep the popover pinned to its trigger.
    document.addEventListener('scroll', event => {
        if (open?.kind === 'popover' && !(event.target instanceof Node && open.popover.contains(event.target))) {
            if (!open.trigger?.isConnected) {
                closeActionMenu({ animate: false });
            } else if (!open.point) {
                positionPopover(open.popover, open.trigger, null, open.bounds, open.alignment);
            }
        }
    }, { capture: true, passive: true });
}
