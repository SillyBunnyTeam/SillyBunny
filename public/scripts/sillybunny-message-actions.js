/*
 * SillyBunny message actions.
 * Row: a coarse pointer shows Edit + menu button; a fine pointer shows Copy + Edit + menu button. The menu button
 * (upstream's .extraMesButtonsHint) opens a labelled menu built from the message's own buttons,
 * which stay in the DOM so upstream and extension handlers keep working; menu rows forward to them.
 * Fine pointer: Shift over a message, or the Expand Message Actions setting, shows every action inline.
 * Touch and pen: press and hold any message action to see its label.
 */

import { eventSource, event_types } from './events.js';
import { translate } from './i18n.js';
import { closeActionMenu, getActionMenuTrigger, isActionMenuOpen, openActionMenu } from './sillybunny-action-menu.js';
import { bindTranscriptFocus } from './sillybunny-editor/list-focus.js';
import { animateIn, MOTION_FAST, MOTION_EASE_OUT_QUAD, stopMotion } from './sillybunny-motion.js';

/** The set of actions in a row follows the pointer, never the width (DESIGN.md, Chat Transcript). */
const COARSE_POINTER_QUERY = '(pointer: coarse)';
const HINT_SELECTOR = '#chat .mes .mes_buttons > .extraMesButtonsHint';
const EDIT_MORE_SELECTOR = '#chat .mes .mes_edit_buttons > .sb-mes-edit-more';
const PRESSABLE_SELECTOR = '#chat .mes :is(.mes_buttons .mes_button, .mes_edit_buttons .menu_button)';
const REVEAL_HOST_SELECTOR = '#chat > .mes, .sb-conversation-message';
const EXPANDED_ATTRIBUTE = 'data-sb-actions-expanded';
const PROBE_ATTRIBUTE = 'data-sb-actions-probe';
const WRAPPED_ATTRIBUTE = 'data-sb-wrapped';
const DIVIDER_CLASS = 'sb-actions-divider';
const ROW_CONTROL_SELECTOR = `.extraMesButtons, .mes_edit, .extraMesButtonsHint, .${DIVIDER_CLASS}`;
const VIEWPORT_MARGIN = 8;
const LONG_PRESS_MS = 450;
const PRESS_MOVE_TOLERANCE = 10;
const TOOLTIP_HIDE_DELAY = 1500;
const CLICK_SUPPRESS_WINDOW = 400;
/** Windows Chromium sends a contextmenu event after the keydown of the Menu key; it must not open the menu a second time. */
const KEY_CONTEXTMENU_WINDOW_MS = 400;
/** Elements that the browser's own menu has commands for (Open Link, Save Image, Copy Video Address, Cut and Paste). */
const BROWSER_MENU_SELECTOR = 'a[href], img, video, audio, canvas, input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const MESSAGE_CONTROL_SELECTOR = [
    'button', 'summary', '[role="button"]', '.interactable', '.menu_button', '.right_menu_button', '.mes_button',
    '.swipe_left', '.swipe_right', '.swipes-counter', '.mes_reasoning_header', '.mes_reasoning_actions', '.code-copy',
    '.avatar', '.mes_media_container',
].join(', ');

/*
 * Menu sections, in order. Unknown buttons (extensions) fall into OTHER_SECTION, Delete is last.
 * The template keeps .extraMesButtons in the same order so the expanded row matches.
 */
const ROW_SECTIONS = [
    ['mes_delete_add_swipe', 'mes_swipe_picker', 'mes_narrate', 'mes_translate', 'sd_message_gen', 'qig-message-generate'],
    ['mes_copy', 'mes_screenshot'],
    ['mes_create_branch', 'mes_create_bookmark', 'mes_bookmark', 'mes_hide', 'mes_unhide'],
    ['mes_prompt', 'mes_view_agent_changes', 'mes_fix_trackers', 'mes_run_companions', 'mes_run_card_scripts', 'mes_embed', 'mes_media_gallery', 'mes_media_list'],
    [],
    ['mes_delete'],
];
const OTHER_SECTION = 4;
/** The section of Copy and Screenshot. */
const AVATAR_SECTION = 1;
/** The expanded row ends with Copy, Edit, and the menu button after a divider. */
const TRAILING_SECTION = ROW_SECTIONS.length;
const TRAILING_CLASSES = ['mes_copy', 'mes_edit', 'extraMesButtonsHint'];
const EDIT_SECTIONS = [['mes_edit_copy', 'mes_edit_add_reasoning'], ['mes_edit_up', 'mes_edit_down'], ['mes_edit_delete']];
const DANGER_CLASSES = new Set(['mes_delete', 'mes_edit_delete']);
// Upstream binds these on pointerup instead of click (script.js, itemized-prompts.js).
const POINTERUP_CLASSES = ['mes_copy', 'mes_prompt'];

let initialized = false;
let coarseQuery = null;
let press = null;
let suppressClick = false;
let suppressClickTimer = 0;
let tooltip = null;
let tooltipFor = null;
let tooltipHideTimer = 0;
let hoverHost = null;
/** @type {{ x: number, y: number } | null} */
let lastMousePoint = null;
/**
 * The last pointer press, read in the capture phase before the browser handles it. Browsers change the selection
 * after the press (Chromium clears it outside the selection, Safari on a Mac selects the word under the pointer),
 * so the contextmenu event cannot tell the user's selection from the browser's.
 * @type {{ pointerType: string, selection: { anchorNode: Node|null, anchorOffset: number, focusNode: Node|null, focusOffset: number } | null } | null}
 */
let lastPointerDown = null;
let keyContextMenuUntil = 0;
/** @type {{ host: HTMLElement, source: 'pointer'|'focus' } | null} */
let reveal = null;
let layoutFrame = 0;
const pendingLayout = new Set();

function isCoarsePointer() {
    return coarseQuery?.matches === true;
}

function isSettingExpanded() {
    return document.body.classList.contains('expandMessageActions');
}

function asElement(target) {
    return target instanceof Element ? target : null;
}

function isTypingTarget(element) {
    return element instanceof HTMLElement
        && (element.isContentEditable || element.matches('textarea, input:not([type="radio"], [type="checkbox"], [type="button"], [type="submit"]), select'));
}

function getRow(mes) {
    return mes?.querySelector(':scope .ch_name > .mes_buttons') ?? null;
}

function sectionOf(element) {
    const index = ROW_SECTIONS.findIndex(classes => classes.some(name => element.classList.contains(name)));
    return index < 0 ? OTHER_SECTION : index;
}

function getActionLabel(element) {
    // data-sttt--title: the SillyTavern-Tooltips extension moves `title` there.
    const label = element.getAttribute('title')
        || element.getAttribute('data-sttt--title')
        || element.getAttribute('data-tooltip')
        || element.getAttribute('aria-label')
        || '';
    return label.split('\n')[0].trim();
}

function getActionIcon(element) {
    const classes = [...element.classList].filter(name => name === 'fa' || name.startsWith('fa-'));
    if (classes.length) {
        return classes.join(' ');
    }
    return element.querySelector(':scope > :is(i, svg, img)') ?? 'fa-solid fa-puzzle-piece';
}

function isAvailable(element) {
    return element instanceof HTMLElement
        && !element.classList.contains('displayNone')
        && getComputedStyle(element).display !== 'none'
        && Boolean(getActionLabel(element));
}

/** Reads availability with the row's layout hiding switched off, so only real conditions apply. */
function probeAvailable(mes, elements) {
    mes.setAttribute(PROBE_ATTRIBUTE, '');
    try {
        return elements.filter(isAvailable);
    } finally {
        mes.removeAttribute(PROBE_ATTRIBUTE);
    }
}

function forwardActivation(element, event) {
    if (!element.isConnected) {
        return;
    }
    const init = {
        bubbles: true,
        cancelable: true,
        view: window,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
    };
    const known = sectionOf(element) !== OTHER_SECTION || [...EDIT_SECTIONS.flat()].some(name => element.classList.contains(name));
    const usesPointerUp = POINTERUP_CLASSES.some(name => element.classList.contains(name));
    // Unknown extension buttons get the same pair a real tap produces.
    if (usesPointerUp || !known) {
        element.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerType: 'mouse', isPrimary: true }));
    }
    if (!usesPointerUp) {
        element.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 }));
    }
}

function toMenuItem(element) {
    const title = element.getAttribute('title') || element.getAttribute('data-sttt--title') || element.getAttribute('data-tooltip') || '';
    const lines = title.split('\n').map(line => line.trim());
    const item = {
        label: getActionLabel(element),
        icon: getActionIcon(element),
        title,
        danger: [...DANGER_CLASSES].some(name => element.classList.contains(name)),
        disabled: element.classList.contains('disabled'),
        onSelect: event => forwardActivation(element, event),
    };
    // updateBookmarkDisplay() writes "Checkpoint\n<chat name>\n\n<tooltip>".
    if (element.classList.contains('mes_bookmark') && lines[1]) {
        item.detail = lines[1];
    }
    return item;
}

function getMessageSubtitle(mes) {
    const name = mes.querySelector('.ch_name .name_text')?.textContent?.trim() ?? '';
    const id = mes.getAttribute('mesid');
    return [name, id !== null ? `#${id}` : ''].filter(Boolean).join(' · ');
}

function buildRowSections(mes) {
    const row = getRow(mes);
    if (!row) {
        return [];
    }
    const extras = row.querySelector(':scope > .extraMesButtons');
    const candidates = [
        ...(extras ? [...extras.children] : []),
        ...[...row.children].filter(child => !child.matches(ROW_CONTROL_SELECTOR)),
    ].filter(element => !element.classList.contains(DIVIDER_CLASS));
    const sections = ROW_SECTIONS.map(() => []);
    for (const element of probeAvailable(mes, candidates)) {
        sections[sectionOf(element)].push(toMenuItem(element));
    }
    return sections.map(items => ({ items }));
}

/**
 * View Avatar goes with Copy and Screenshot, the items that take something out of the message to look at or keep. The avatar is
 * not a Tab stop (a long chat would hold one per message), so this item is the keyboard route to the zoomed picture that a
 * click on the avatar opens; it presses that avatar, so both routes run the same handler.
 */
function addAvatarItem(mes, sections) {
    const avatar = mes.querySelector(':scope .avatar');
    const items = sections[AVATAR_SECTION]?.items;
    if (!items || !(avatar instanceof HTMLElement) || !avatar.querySelector('img[src]') || avatar.getClientRects().length === 0) {
        return;
    }
    const label = translate('View Avatar');
    items.push({ label, icon: 'fa-solid fa-image-portrait', title: label, danger: false, disabled: false, onSelect: () => avatar.click() });
}

function buildEditSections(mes) {
    const extra = mes.querySelector(':scope .mes_edit_buttons > .sb-mes-edit-extra');
    if (!extra) {
        return [];
    }
    return EDIT_SECTIONS.map(classes => ({
        items: classes
            .map(name => extra.querySelector(`:scope > .${name}`))
            // The theme hides disabled Move up/down in the row; the menu lists them disabled.
            .filter(element => isAvailable(element) || (element?.classList.contains('disabled') && /mes_edit_(up|down)/.test(element.className)))
            .map(toMenuItem),
    }));
}

function openMessageMenu(trigger, { point = null, keyboard = false } = {}) {
    const mes = trigger.closest('#chat > .mes');
    // Selection mode turns the per-message actions off; a keyboard route must not bring one back.
    if (!(mes instanceof HTMLElement) || document.getElementById('sheld')?.dataset.selectionMode === 'true') {
        return;
    }
    const editing = trigger.classList.contains('sb-mes-edit-more') || Boolean(mes.querySelector('#curEditTextarea'));
    hideTooltip();
    mes.classList.add('sb-message-actions-open');
    // The row's buttons are not Tab stops of a message, so the menu that a key opens lists every action, Edit and the swipes included.
    const sections = editing ? buildEditSections(mes) : buildRowSections(mes);
    if (!editing) {
        addAvatarItem(mes, sections);
    }
    if (keyboard && !editing) {
        sections.unshift(...buildKeyboardOnlySections(mes));
    }
    openActionMenu({
        trigger,
        // From the message, focus goes back to the message; from its own button it goes back to the button.
        returnFocusTo: keyboard && document.activeElement === mes ? mes : null,
        sections,
        subtitle: getMessageSubtitle(mes),
        point,
        keyboard,
        bounds: document.getElementById('chat'),
        onClose: () => {
            mes.classList.remove('sb-message-actions-open');
            requestAnimationFrame(collapseRevealIfLeft);
        },
    });
}

/** What the row shows as buttons and the menu leaves out: Edit, and the two swipe arrows of a message that has swipes. */
function buildKeyboardOnlySections(mes) {
    const items = [];
    const edit = mes.querySelector(':scope .ch_name > .mes_buttons > .mes_edit');
    if (edit && probeAvailable(mes, [edit]).length > 0) {
        items.push(toMenuItem(edit));
    }
    const swipes = [
        ['.swipe_left', translate('Previous Swipe'), 'fa-solid fa-chevron-left'],
        ['.swipe_right', translate('Next Swipe'), 'fa-solid fa-chevron-right'],
    ];
    for (const [selector, label, icon] of swipes) {
        const arrow = mes.querySelector(selector);
        if (arrow instanceof HTMLElement && getComputedStyle(arrow).display !== 'none' && getComputedStyle(arrow).visibility !== 'hidden') {
            items.push({ label, icon, title: label, danger: false, disabled: false, onSelect: event => forwardActivation(arrow, event) });
        }
    }
    return items.length ? [{ items }] : [];
}

function getMenuTrigger(mes) {
    const editing = Boolean(mes.querySelector('#curEditTextarea'));
    return mes.querySelector(editing ? ':scope .mes_edit_buttons > .sb-mes-edit-more' : ':scope .ch_name > .mes_buttons > .extraMesButtonsHint');
}

/* ---------- Expanded row (desktop) ---------- */

function isRowExpanded(mes) {
    return !isCoarsePointer() && (isSettingExpanded() || mes.hasAttribute(EXPANDED_ATTRIBUTE));
}

function createDivider() {
    const divider = document.createElement('span');
    divider.className = DIVIDER_CLASS;
    divider.setAttribute('aria-hidden', 'true');
    return divider;
}

/** Keeps known actions in section order; extensions append theirs at the end of .extraMesButtons. */
function normalizeExtrasOrder(extras) {
    const children = [...extras.children].filter(child => !child.classList.contains(DIVIDER_CLASS));
    const rank = element => {
        const section = sectionOf(element);
        const position = ROW_SECTIONS[section].findIndex(name => element.classList.contains(name));
        return section * 100 + (position < 0 ? 99 : position);
    };
    const sorted = children
        .map((element, index) => ({ element, index, rank: rank(element) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index);
    if (sorted.some((entry, index) => entry.element !== children[index])) {
        extras.append(...sorted.map(entry => entry.element));
    }
}

/** Places dividers between non-empty sections and hides them once the row wraps. */
function layoutExpandedRows(messages) {
    // Separate DOM writes and geometry reads across the whole batch to avoid per-row reflows. Read which actions show
    // before the dividers are removed: a layout without them can put the actions beside the name and make the message
    // shorter. At the bottom of #chat the browser then lowers scrollTop, and it stays lower when the dividers come back.
    const entries = [];
    for (const mes of messages) {
        if (!mes.isConnected) {
            continue;
        }
        const row = getRow(mes);
        if (!row || !isRowExpanded(mes)) {
            continue;
        }
        const extras = row.querySelector(':scope > .extraMesButtons');
        const shown = new Set([...(extras ? [...extras.children] : []), ...row.children]
            .filter(element => element instanceof HTMLElement && !element.classList.contains(DIVIDER_CLASS) && element.getClientRects().length > 0));
        entries.push({ row, extras, shown, items: [] });
    }
    if (!entries.length) {
        return;
    }

    for (const entry of entries) {
        const { row, extras, shown } = entry;
        row.querySelectorAll(`.${DIVIDER_CLASS}`).forEach(divider => divider.remove());
        if (extras) {
            normalizeExtrasOrder(extras);
        }
        entry.items = [
            ...(extras ? [...extras.children] : []),
            ...[...row.children].filter(child => child !== extras),
        ].filter(element => shown.has(element));
    }

    for (const { row, items } of entries) {
        let previousSection = -1;
        for (const element of items) {
            const section = TRAILING_CLASSES.some(name => element.classList.contains(name)) ? TRAILING_SECTION : sectionOf(element);
            if (previousSection >= 0 && section !== previousSection) {
                element.before(createDivider());
            }
            previousSection = section;
        }
        row.removeAttribute(WRAPPED_ATTRIBUTE);
    }

    const wrappedRows = [];
    for (const { row, items } of entries) {
        const first = items[0];
        const last = items.at(-1);
        if (first && last && first !== last && Math.abs(last.getBoundingClientRect().top - first.getBoundingClientRect().top) > 2) {
            wrappedRows.push(row);
        }
    }

    for (const row of wrappedRows) {
        row.setAttribute(WRAPPED_ATTRIBUTE, '');
    }
}

function layoutExpandedRow(mes) {
    layoutExpandedRows([mes]);
}

function scheduleLayout(mes) {
    if (!(mes instanceof HTMLElement)) {
        return;
    }
    pendingLayout.add(mes);
    if (layoutFrame) {
        return;
    }
    layoutFrame = requestAnimationFrame(() => {
        layoutFrame = 0;
        const batch = [...pendingLayout];
        pendingLayout.clear();
        layoutExpandedRows(batch);
    });
}

function scheduleLayoutForAll() {
    if (isCoarsePointer()) {
        return;
    }
    const chat = document.getElementById('chat');
    if (isSettingExpanded()) {
        chat?.querySelectorAll(':scope > .mes').forEach(scheduleLayout);
    } else if (reveal?.host.matches('#chat > .mes')) {
        scheduleLayout(reveal.host);
    }
}

function scheduleLayoutForMessage(messageId) {
    if (isCoarsePointer()) {
        return;
    }
    const mes = document.querySelector(`#chat > .mes[mesid="${messageId}"]`);
    if (mes && isRowExpanded(/** @type {HTMLElement} */ (mes))) {
        scheduleLayout(mes);
    }
}

/* ---------- Shift reveal (desktop, Roleplay and Conversation) ---------- */

function setReveal(next) {
    if (reveal?.host === next?.host) {
        if (next) {
            reveal = next;
        }
        return;
    }
    reveal?.host.removeAttribute(EXPANDED_ATTRIBUTE);
    reveal = next;
    if (!next) {
        return;
    }
    next.host.setAttribute(EXPANDED_ATTRIBUTE, '');
    if (next.host.matches('#chat > .mes')) {
        layoutExpandedRow(next.host);
    }
}

function isEditingHost(host) {
    return Boolean(host.querySelector('#curEditTextarea')) || host.classList.contains('is-editing');
}

function collapseRevealIfLeft() {
    if (!reveal || isActionMenuOpen()) {
        return;
    }
    if (!reveal.host.isConnected) {
        reveal = null;
        return;
    }
    if (reveal.source === 'pointer' ? hoverHost !== reveal.host : !reveal.host.contains(document.activeElement)) {
        setReveal(null);
    }
}

function handleRevealKeydown(event) {
    if (event.key === 'Escape') {
        if (reveal && !isActionMenuOpen()) {
            setReveal(null);
        }
        return;
    }
    const isShift = event.key === 'Shift' || event.code === 'ShiftLeft' || event.code === 'ShiftRight';
    if (!isShift || event.repeat) {
        return;
    }
    const pointerHost = getHostUnderMouse();
    const focusHost = asElement(document.activeElement)?.closest(REVEAL_HOST_SELECTOR) ?? null;
    revealHost(pointerHost ?? focusHost, pointerHost ? 'pointer' : 'focus');
}

/** Hit-tests the last mouse position instead of trusting pointerover/leave bookkeeping, which Firefox can drop. */
function getHostUnderMouse() {
    if (!lastMousePoint) {
        return hoverHost;
    }
    const hit = document.elementFromPoint(lastMousePoint.x, lastMousePoint.y);
    const host = hit?.closest(REVEAL_HOST_SELECTOR) ?? null;
    if (host instanceof HTMLElement) {
        hoverHost = host;
        return host;
    }
    return null;
}

function revealHost(host, source) {
    if (!(host instanceof HTMLElement) || isEditingHost(host) || reveal?.host === host) {
        return;
    }
    if (isCoarsePointer() || isSettingExpanded() || isActionMenuOpen()) {
        return;
    }
    if (isTypingTarget(document.activeElement) || document.querySelector('dialog[open]')) {
        return;
    }
    setReveal({ host, source });
}

function handlePointerOver(event) {
    if (event.pointerType && event.pointerType !== 'mouse') {
        return;
    }
    // Before the native or extension tooltip reads the title.
    prepareTrigger(event.target);
    const host = asElement(event.target)?.closest(REVEAL_HOST_SELECTOR) ?? null;
    if (host === hoverHost) {
        return;
    }
    hoverHost = /** @type {HTMLElement|null} */ (host);
    // Hover-reveal on desktop: refresh dividers once per entered message in setting mode.
    if (host && isSettingExpanded() && host.matches('#chat > .mes')) {
        scheduleLayout(host);
    }
    if (reveal?.source === 'pointer' && reveal.host !== host && getActionMenuTrigger()?.closest(REVEAL_HOST_SELECTOR) !== reveal.host) {
        setReveal(null);
    }
    // Shift already held when the pointer arrives; also covers setups where the Shift keydown never reaches the page.
    if (event.shiftKey) {
        revealHost(host, 'pointer');
    }
}

function handlePointerLeaveDocument() {
    hoverHost = null;
    collapseRevealIfLeft();
}

function handleFocusOut() {
    if (reveal?.source === 'focus') {
        requestAnimationFrame(collapseRevealIfLeft);
    }
}

/* ---------- Hint tooltip ---------- */

function syncHintTitle(hint) {
    const label = translate('Message Actions');
    const title = isCoarsePointer() || isSettingExpanded() ? label : `${label}\n${translate('Hold shift to expand.')}`;
    const attribute = hint.hasAttribute('data-sttt--title') ? 'data-sttt--title' : 'title';
    if (hint.getAttribute(attribute) !== title) {
        hint.setAttribute(attribute, title);
    }
    if (!hint.hasAttribute('aria-haspopup')) {
        hint.setAttribute('role', 'button');
        hint.setAttribute('aria-label', label);
        hint.setAttribute('aria-haspopup', 'menu');
        hint.setAttribute('aria-expanded', 'false');
    }
}

function prepareTrigger(target) {
    const trigger = asElement(target)?.closest(`${HINT_SELECTOR}, ${EDIT_MORE_SELECTOR}`);
    if (!trigger) {
        return;
    }
    if (trigger.classList.contains('extraMesButtonsHint')) {
        syncHintTitle(trigger);
    } else if (!trigger.hasAttribute('aria-haspopup')) {
        trigger.setAttribute('role', 'button');
        trigger.setAttribute('aria-haspopup', 'menu');
        trigger.setAttribute('aria-expanded', 'false');
    }
}

/* ---------- Press-and-hold labels (touch and pen) ---------- */

function ensureTooltip() {
    if (tooltip?.isConnected) {
        return tooltip;
    }
    tooltip = document.createElement('div');
    tooltip.id = 'sb-press-tooltip';
    tooltip.className = 'sb-press-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.hidden = true;
    document.body.append(tooltip);
    return tooltip;
}

/** The device's safe-area inset on one side, which CSS declares as `--sb-safe-area-<side>`. */
function safeAreaInset(side) {
    return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--sb-safe-area-${side}`)) || 0;
}

function showTooltip(target, label) {
    const element = ensureTooltip();
    clearTimeout(tooltipHideTimer);
    element.textContent = label;
    element.hidden = false;
    const targetRect = target.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    let top = targetRect.top - rect.height - 8;
    if (top < VIEWPORT_MARGIN) {
        top = targetRect.bottom + 8;
    }
    const left = Math.min(
        Math.max(targetRect.left + targetRect.width / 2 - rect.width / 2, Math.max(VIEWPORT_MARGIN, safeAreaInset('left'))),
        window.innerWidth - rect.width - Math.max(VIEWPORT_MARGIN, safeAreaInset('right')),
    );
    element.style.top = `${Math.round(top)}px`;
    element.style.left = `${Math.round(left)}px`;
    tooltipFor?.removeAttribute('aria-describedby');
    target.setAttribute('aria-describedby', element.id);
    tooltipFor = target;
    animateIn(element, [
        { opacity: 0, transform: 'scale(0.96)' },
        { opacity: 1, transform: 'none' },
    ], { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
}

function hideTooltip() {
    clearTimeout(tooltipHideTimer);
    if (!tooltip || tooltip.hidden) {
        return;
    }
    stopMotion(tooltip);
    tooltip.hidden = true;
    tooltipFor?.removeAttribute('aria-describedby');
    tooltipFor = null;
}

function cancelPress() {
    if (press) {
        clearTimeout(press.timer);
    }
    press = null;
}

function startPress(event) {
    cancelPress();
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') {
        return;
    }
    const target = asElement(event.target)?.closest(PRESSABLE_SELECTOR);
    const label = target ? getActionLabel(target) : '';
    if (!target || !label) {
        return;
    }
    const current = { id: event.pointerId, x: event.clientX, y: event.clientY, fired: false, timer: 0 };
    current.timer = window.setTimeout(() => {
        current.fired = true;
        showTooltip(target, label);
    }, LONG_PRESS_MS);
    press = current;
}

function handlePointerMove(event) {
    if (press && event.pointerId === press.id && Math.hypot(event.clientX - press.x, event.clientY - press.y) > PRESS_MOVE_TOLERANCE) {
        cancelPress();
    }
    if (event.pointerType === 'mouse') {
        lastMousePoint = { x: event.clientX, y: event.clientY };
        // W3C Pointer Events emits pointermove with button 2 and buttons bit 2 set instead of a second pointerdown during a chorded right-click.
        if (event.button === 2 && (event.buttons & 2) !== 0) {
            lastPointerDown = { pointerType: 'mouse', selection: snapshotSelection() };
            keyContextMenuUntil = 0;
        }
        if (event.shiftKey) {
            revealHost(getHostUnderMouse(), 'pointer');
        }
    }
}

function handlePointerEnd(event) {
    if (!press || event.pointerId !== press.id) {
        return;
    }
    const fired = press.fired;
    cancelPress();
    if (!fired) {
        return;
    }
    tooltipHideTimer = window.setTimeout(hideTooltip, TOOLTIP_HIDE_DELAY);
    suppressClick = true;
    clearTimeout(suppressClickTimer);
    // Some engines skip the click after a long press; don't let the flag eat a later click.
    suppressClickTimer = window.setTimeout(() => {
        suppressClick = false;
    }, CLICK_SUPPRESS_WINDOW);
}

/* ---------- Event wiring ---------- */

function snapshotSelection() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
        return null;
    }
    return {
        anchorNode: selection.anchorNode,
        anchorOffset: selection.anchorOffset,
        focusNode: selection.focusNode,
        focusOffset: selection.focusOffset,
    };
}

function rememberPointerDown(event) {
    const pointerType = event.pointerType ?? '';
    keyContextMenuUntil = 0;
    // Plain primary or auxiliary mouse clicks do not open a context menu, so clear stale press state before later non-pointer contextmenu events.
    if (pointerType === 'mouse' && event.button !== 2 && !(event.button === 0 && event.ctrlKey)) {
        lastPointerDown = null;
        return;
    }
    lastPointerDown = { pointerType, selection: snapshotSelection() };
}

function handlePointerDownCapture(event) {
    rememberPointerDown(event);
    hideTooltip();
    prepareTrigger(event.target);
    startPress(event);
}

function handleClickCapture(event) {
    const target = asElement(event.target);
    if (!target) {
        return;
    }
    if (suppressClick) {
        suppressClick = false;
        if (target.closest(PRESSABLE_SELECTOR)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
    }

    const trigger = target.closest(`${HINT_SELECTOR}, ${EDIT_MORE_SELECTOR}`);
    if (trigger instanceof HTMLElement) {
        // Replaces upstream's inline expansion of .extraMesButtons (script.js).
        event.preventDefault();
        event.stopImmediatePropagation();
        prepareTrigger(trigger);
        openMessageMenu(trigger, { keyboard: event.detail === 0 });
        return;
    }

    // Hide/include, checkpoint, and similar toggles change which actions the row shows.
    const mes = target.closest('#chat > .mes');
    if (mes instanceof HTMLElement && isRowExpanded(mes) && target.closest('.mes_buttons')) {
        window.setTimeout(() => scheduleLayout(mes), 0);
    }
}

/** Some browsers omit pointerType on contextmenu, so pointerdown establishes a mouse press and event.pointerType can only veto it. */
function isMouseSecondaryClick(event, down) {
    return down?.pointerType === 'mouse' && (!event.pointerType || event.pointerType === 'mouse');
}

function selectionReaches(selection, element) {
    return Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index)).some(range => range.intersectsNode(element));
}

function isSelectionUnchanged(selection, selectionAtPress) {
    return Boolean(selectionAtPress)
        && selection.anchorNode === selectionAtPress.anchorNode
        && selection.anchorOffset === selectionAtPress.anchorOffset
        && selection.focusNode === selectionAtPress.focusNode
        && selection.focusOffset === selectionAtPress.focusOffset;
}

function hasUnchangedUserSelection(mes, selectionAtPress) {
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed && isSelectionUnchanged(selection, selectionAtPress) && selectionReaches(selection, mes));
}

function dropBrowserSelection(mes, selectionAtPress) {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && !isSelectionUnchanged(selection, selectionAtPress) && selectionReaches(selection, mes)) {
        selection.removeAllRanges();
    }
}

function isPlainContent(target, mes, selectionAtPress) {
    return !isTypingTarget(target)
        && !target.closest(BROWSER_MENU_SELECTOR)
        && !target.closest(MESSAGE_CONTROL_SELECTOR)
        && !hasUnchangedUserSelection(mes, selectionAtPress);
}

/** The name row accepts any pointer; the message body requires a mouse so touch and pen long-press keep text selection, and yields while selection mode is active. */
function opensMessageMenu(event, target, mes, down) {
    if (target.closest('.ch_name')) {
        return !isTypingTarget(target);
    }
    return isMouseSecondaryClick(event, down)
        && document.getElementById('sheld')?.dataset.selectionMode !== 'true'
        && isPlainContent(target, mes, down.selection);
}

function handleContextMenu(event) {
    const down = lastPointerDown;
    lastPointerDown = null;
    if (event.defaultPrevented) {
        return;
    }
    const target = asElement(event.target);
    if (!target) {
        return;
    }
    if (!down && performance.now() < keyContextMenuUntil) {
        keyContextMenuUntil = 0;
        event.preventDefault();
        return;
    }
    if (target.closest(PRESSABLE_SELECTOR) && (isCoarsePointer() || press)) {
        event.preventDefault();
        return;
    }
    if (isCoarsePointer() || event.shiftKey) {
        return;
    }
    const mes = target.closest('#chat > .mes');
    if (!(mes instanceof HTMLElement) || !opensMessageMenu(event, target, mes, down)) {
        return;
    }
    const trigger = getMenuTrigger(mes);
    if (!(trigger instanceof HTMLElement)) {
        return;
    }
    event.preventDefault();
    if (down) {
        dropBrowserSelection(mes, down.selection);
    }
    prepareTrigger(trigger);
    openMessageMenu(trigger, { point: { x: event.clientX, y: event.clientY } });
}

function handleMenuKey(event) {
    // A contextmenu event after a key is the key's, not a click's.
    lastPointerDown = null;
    const isMenuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (!isMenuKey || isTypingTarget(document.activeElement)) {
        return;
    }
    const mes = asElement(document.activeElement)?.closest('#chat > .mes');
    const trigger = mes instanceof HTMLElement ? getMenuTrigger(mes) : null;
    if (!(trigger instanceof HTMLElement)) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    prepareTrigger(trigger);
    openMessageMenu(trigger, { keyboard: true });
    keyContextMenuUntil = performance.now() + KEY_CONTEXTMENU_WINDOW_MS;
}

/**
 * F6 and Shift+F6 cycle the panes of the chat (`pane-focus.js`, loaded on the first press, which keeps the key from a window that
 * is modal). The key is taken in every case, so that the browser does not move focus to its address bar. A key with another
 * modifier is the browser's, and a menu that is open keeps it.
 */
let paneFocus = null;

function handlePaneKey(event) {
    if (event.key !== 'F6' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) {
        return;
    }
    event.preventDefault();
    if (event.repeat || isActionMenuOpen()) {
        return;
    }
    // Once the module is loaded the focus moves in the key event itself. A promise would run it later, after a dialog that opened or
    // closed in between, or after the next key.
    if (paneFocus) {
        paneFocus.cyclePanes({ backwards: event.shiftKey });
        return;
    }
    import('./sillybunny-editor/pane-focus.js')
        .then((module) => {
            paneFocus = module;
            module.cyclePanes({ backwards: event.shiftKey });
        })
        .catch(error => console.warn('The pane keys could not load.', error));
}

function handleLayoutChange() {
    hideTooltip();
    setReveal(null);
    scheduleLayoutForAll();
}

function observeChat(chat) {
    new MutationObserver(records => {
        if (reveal && !reveal.host.isConnected) {
            reveal = null;
        }
        if (!isSettingExpanded() || isCoarsePointer()) {
            return;
        }
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof HTMLElement && node.classList.contains('mes')) {
                    scheduleLayout(node);
                }
            }
        }
    }).observe(chat, { childList: true });

    // The titles and the layout depend only on this body class, and other scripts toggle many body classes.
    let wasExpanded = isSettingExpanded();
    new MutationObserver(() => {
        const expanded = isSettingExpanded();
        if (expanded === wasExpanded) {
            return;
        }
        wasExpanded = expanded;
        document.querySelectorAll(HINT_SELECTOR).forEach(hint => hint.hasAttribute('aria-haspopup') && syncHintTitle(hint));
        scheduleLayoutForAll();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

export function initializeMessageActions() {
    if (initialized) {
        return;
    }
    const chat = document.getElementById('chat');
    if (!chat) {
        return;
    }
    initialized = true;
    // The row's actions follow the pointer; the menu surface follows the overlay rule in sillybunny-action-menu.js.
    coarseQuery = window.matchMedia(COARSE_POINTER_QUERY);
    coarseQuery.addEventListener('change', handleLayoutChange);

    window.addEventListener('pointerdown', handlePointerDownCapture, true);
    window.addEventListener('pointermove', handlePointerMove, { capture: true, passive: true });
    window.addEventListener('pointerup', handlePointerEnd, true);
    window.addEventListener('pointercancel', handlePointerEnd, true);
    window.addEventListener('click', handleClickCapture, true);
    window.addEventListener('keydown', handleMenuKey, true);
    document.addEventListener('keydown', handleRevealKeydown);
    document.addEventListener('keydown', handlePaneKey);
    document.addEventListener('pointerover', handlePointerOver, { passive: true });
    document.documentElement.addEventListener('pointerleave', handlePointerLeaveDocument);
    document.addEventListener('focusin', event => prepareTrigger(event.target));
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('resize', () => scheduleLayoutForAll(), { passive: true });
    observeChat(chat);
    bindTranscriptFocus(chat, {
        itemSelector: '.mes',
        isEditing: mes => mes.contains(document.getElementById('curEditTextarea')),
        editControl: (mes) => {
            const edit = mes.querySelector(':scope .ch_name > .mes_buttons > .mes_edit');
            return edit && probeAvailable(mes, [edit]).length > 0 ? edit : null;
        },
        reasoning: mes => mes.querySelector(':scope details.mes_reasoning_details'),
        nameOf: mes => mes.querySelector('.ch_name .name_text'),
        textOf: mes => mes.querySelector('.mes_text'),
        position: mes => Number(mes.getAttribute('mesid')) + 1,
        total: () => window.SillyTavern?.getContext?.().chat?.length ?? 0,
        composer: () => document.getElementById('send_textarea'),
        label: translate('Chat Transcript'),
        role: 'feed',
        edgeButtons: () => ({ older: document.getElementById('show_more_messages'), newer: document.getElementById('show_newer_messages') }),
    });

    const closeImmediately = () => closeActionMenu({ animate: false });
    // Dry runs (prompt/token previews) and auxiliary jobs also emit GENERATION_STARTED.
    eventSource.on(event_types.GENERATION_STARTED, (_type, options, dryRun) => {
        if (!dryRun && !options?.isAuxiliaryGeneration) {
            closeImmediately();
        }
    });
    eventSource.on(event_types.CHAT_CHANGED, () => {
        closeImmediately();
        setReveal(null);
        scheduleLayoutForAll();
    });
    for (const type of [event_types.CHARACTER_MESSAGE_RENDERED, event_types.USER_MESSAGE_RENDERED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_SWIPED, event_types.MESSAGE_EDITED]) {
        eventSource.on(type, messageId => scheduleLayoutForMessage(messageId));
    }
    eventSource.on(event_types.GENERATION_ENDED, () => scheduleLayoutForAll());
    scheduleLayoutForAll();
}
