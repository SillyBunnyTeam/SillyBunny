/*
 * Bottom chat bar, compact mobile chat sheet, and composer rail placement.
 * On narrow screens one chip row sits above the composer and opens a dialog sheet for the chat
 * picker and actions, while third-party right-rail composer buttons move into the scrolling left
 * rail. Driven by sillybunny-tabs.js.
 */

import { t, translate } from './i18n.js';
import { MOTION_EASE_OUT_CUBIC, MOTION_EASE_OUT_QUAD, MOTION_FAST, MOTION_SLOW, animateIn, originFrom, play, stopMotion } from './sillybunny-motion.js';
import { openDialog } from './sillybunny-editor/dialog.js';
import { HOME_STATE_CHANGED_EVENT, isHomeActive } from './sillybunny-home-state.js';
import { initAndroidHostBridge } from './sillybunny-android-bridge.js';
import { openActionMenu } from './sillybunny-action-menu.js';
import { avoidsAutoTextFocus, focusForTyping } from './sillybunny-editor/touch-focus.js';
import { getPersonaActiveAppendixIds, getPersonaAppendixList } from './personas.js';

const SHEET_ID = 'sb-bottom-chat-sheet';
const SHEET_TITLE_ID = 'sb-bottom-chat-sheet-title';
const GG_CONTAINER_ID = 'gg-action-button-container';
const TRAY_SELECTOR = `#send_form > #${GG_CONTAINER_ID}, #send_form > .stih--buttons.stih--standalone`;

const state = {
    initialized: false,
    mobile: false,
    active: false,
    bar: null,
    select: null,
    chip: null,
    chipLabel: null,
    trayToggle: null,
    searchClose: null,
    sheet: null,
    sheetTitle: null,
    sheetCloseButton: null,
    sheetSelectSlot: null,
    sheetActions: null,
    dialogFrame: null,
    moved: [],
    selectObserver: null,
    barObserver: null,
    trayObserver: null,
    trayFrame: 0,
    trayOpen: false,
    barHeight: Number.NaN,
    barResizeObserver: null,
    searchOpen: false,
};

function captureOriginalPlacement(element) {
    return { parent: element.parentElement, nextSibling: element.nextSibling };
}

function restoreOriginalPlacement(element, placement) {
    if (!placement?.parent?.isConnected) {
        return;
    }
    const nextSibling = placement.nextSibling?.parentNode === placement.parent
        ? placement.nextSibling
        : null;
    placement.parent.insertBefore(element, nextSibling);
}

function createIcon(iconClass) {
    const icon = document.createElement('i');
    icon.className = iconClass;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

function createBarButton(className, iconClass, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `sb-bottom-chat-btn ${className}`;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.append(createIcon(iconClass));
    return button;
}

function isVisible(element) {
    return element instanceof HTMLElement && element.getClientRects().length > 0;
}

function isSheetOpen() {
    return Boolean(state.dialogFrame?.isOpen);
}

function openSheet() {
    if (!state.active || isSheetOpen()) {
        return;
    }
    state.chip.setAttribute('aria-expanded', 'true');
    const dialog = openDialog({
        tier: 'dialog',
        title: state.sheetTitle.textContent,
        content: body => body.append(state.sheetSelectSlot, state.sheetActions),
        className: 'sb-bottom-chat-sheet',
        initialFocus: () => state.sheetTitle,
    });
    dialog.adoptTitle(state.sheetTitle);
    state.sheetCloseButton.classList.add('sb-dialog__icon-button');
    dialog.header.querySelector('.sb-dialog__close')?.remove();
    dialog.header.querySelector('.sb-dialog__header-end')?.append(state.sheetCloseButton);
    // The frame focused its own Close, which the line above removed, and the title was not in the page yet when `initialFocus` asked for it.
    state.sheetTitle.focus({ preventScroll: true });
    dialog.surface.id = SHEET_ID;
    state.sheet = dialog.surface;
    state.dialogFrame = dialog;
    dialog.closed.then(() => {
        if (state.dialogFrame !== dialog) return;
        state.dialogFrame = null;
        state.sheet = null;
        state.chip?.setAttribute('aria-expanded', 'false');
    });
}

function closeSheet({ animate = true } = {}) {
    if (animate) state.dialogFrame?.close('close');
    else state.dialogFrame?.forceClose();
    state.chip?.setAttribute('aria-expanded', 'false');
}

function ensureSheet() {
    if (state.sheet) {
        return;
    }

    const header = document.createElement('div');
    header.className = 'sb-bottom-chat-sheet-header';
    const title = document.createElement('h2');
    title.id = SHEET_TITLE_ID;
    title.className = 'sb-bottom-chat-sheet-title';
    title.tabIndex = -1;
    title.textContent = translate('Chat Actions');
    const closeButton = createBarButton('sb-bottom-chat-sheet-close', 'fa-solid fa-xmark', translate('Close Chat Actions'));
    closeButton.addEventListener('click', () => closeSheet());
    header.append(title, closeButton);

    const selectSlot = document.createElement('div');
    selectSlot.className = 'sb-bottom-chat-sheet-select';
    const actions = document.createElement('div');
    actions.className = 'sb-bottom-chat-sheet-actions';

    // Bubble-phase listeners run after the moved controls' own handlers.
    actions.addEventListener('click', event => {
        const button = event.target instanceof Element ? event.target.closest('button') : null;
        if (button && !button.disabled) {
            closeSheet();
        }
    });
    selectSlot.addEventListener('change', () => closeSheet());

    Object.assign(state, { sheetTitle: title, sheetCloseButton: closeButton, sheetSelectSlot: selectSlot, sheetActions: actions });
}

function syncChipLabel() {
    if (!state.chipLabel) {
        return;
    }
    const text = state.select?.selectedOptions?.[0]?.textContent?.trim() || translate('No chat selected');
    if (state.chipLabel.textContent !== text) {
        const hadLabel = Boolean(state.chipLabel.textContent);
        state.chipLabel.textContent = text;
        if (hadLabel && state.active) {
            animateIn(state.chipLabel, [
                { opacity: 0, transform: 'translateY(4px)' },
                { opacity: 1, transform: 'none' },
            ], { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
        }
    }
}

function ensureBarControls(bar) {
    if (!state.chip) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'sb-bottom-chat-chip';
        chip.setAttribute('aria-haspopup', 'dialog');
        chip.setAttribute('aria-expanded', 'false');
        chip.setAttribute('aria-controls', SHEET_ID);
        const label = document.createElement('span');
        label.className = 'sb-bottom-chat-chip-label';
        chip.append(createIcon('fa-solid fa-comments'), label, createIcon('fa-solid fa-chevron-up'));
        chip.addEventListener('click', event => {
            event.stopPropagation();
            if (isSheetOpen()) closeSheet();
            else openSheet();
        });

        const trayToggle = createBarButton('sb-bottom-chat-tray-toggle', 'fa-solid fa-puzzle-piece', translate('Extension Actions'));
        trayToggle.hidden = true;
        trayToggle.setAttribute('aria-expanded', 'false');
        trayToggle.addEventListener('click', () => setTrayOpen(!state.trayOpen));

        const searchClose = createBarButton('sb-bottom-chat-search-close', 'fa-solid fa-xmark', translate('Close Chat Search'));
        searchClose.addEventListener('click', () => {
            document.querySelector('#sb-bottom-chat-sheet .sb-bottom-chat-search-toggle, #sb-bottom-chat-bar .sb-bottom-chat-search-toggle')?.click();
            state.chip.focus({ preventScroll: true });
        });

        Object.assign(state, { chip, chipLabel: label, trayToggle, searchClose });
    }

    const persona = bar.querySelector(':scope > #sb-persona-bubble');
    if (state.chip.parentElement !== bar) {
        if (persona) {
            persona.after(state.chip);
        } else {
            bar.prepend(state.chip);
        }
    }
    if (state.trayToggle.parentElement !== bar) {
        bar.append(state.trayToggle);
    }
    if (state.searchClose.parentElement !== bar) {
        bar.append(state.searchClose);
    }
}

function moveIntoSheet(element, parent) {
    state.moved.push({ element, placement: captureOriginalPlacement(element) });
    parent.append(element);
}

function restoreMoved() {
    for (const { element, placement } of state.moved.reverse()) {
        restoreOriginalPlacement(element, placement);
    }
    state.moved = [];
}

function attach() {
    const bar = document.getElementById('sb-bottom-chat-bar');
    const select = bar?.querySelector(':scope > #sb-bottom-chat-select');
    const navCluster = bar?.querySelector(':scope > .sb-bottom-chat-nav-actions');
    const managementCluster = bar?.querySelector('.sb-bottom-chat-management-actions');
    if (!bar || !select || !navCluster || !managementCluster) {
        return false;
    }

    ensureSheet();
    ensureBarControls(bar);
    state.bar = bar;
    state.select = select;
    moveIntoSheet(select, state.sheetSelectSlot);
    moveIntoSheet(navCluster, state.sheetActions);
    moveIntoSheet(managementCluster, state.sheetActions);

    state.selectObserver?.disconnect();
    state.selectObserver = new MutationObserver(syncChipLabel);
    state.selectObserver.observe(select, { childList: true, subtree: true, characterData: true });
    select.addEventListener('change', syncChipLabel);
    syncChipLabel();
    return true;
}

function detach() {
    closeSheet({ animate: false });
    state.selectObserver?.disconnect();
    state.selectObserver = null;
    state.select?.removeEventListener('change', syncChipLabel);
    restoreMoved();
    state.chip?.remove();
    state.trayToggle?.remove();
    state.searchClose?.remove();
    state.select = null;
}

// createBottomChatBarController().build() rebuilds with replaceChildren(); the controls parked in the sheet are
// then stale, so drop them and adopt the new ones.
function handleBarMutation() {
    if (state.mobile && !state.active) {
        state.active = attach();
    } else if (state.active && state.chip && state.chip.parentElement !== state.bar) {
        closeSheet({ animate: false });
        state.selectObserver?.disconnect();
        state.moved = [];
        state.sheetSelectSlot.replaceChildren();
        state.sheetActions.replaceChildren();
        state.active = attach();
    }
    syncSearchMotion();
    syncBarShown();
}

function syncBarShown() {
    const shown = state.active && Boolean(state.bar) && !state.bar.classList.contains('displayNone') && !isHomeActive();
    document.documentElement.toggleAttribute('data-sb-mobile-chat-bar-shown', shown);
    if (!shown) {
        closeSheet();
    }
    scheduleTraySync();
}

function trayHasContent(element) {
    if (element.id === GG_CONTAINER_ID) {
        return !element.hidden && Boolean(element.querySelector('.gg-action-button, .stih--buttons:not(.stih--hidden), #qr--bar'));
    }
    return !element.classList.contains('stih--hidden');
}

const TRAY_OPEN_FRAME = { opacity: 1, transform: 'none' };
const TRAY_COLLAPSED = { opacity: 0, transform: 'translateY(8px) scale(0.94)' };

// The tray unfolds out of its toggle on the compositor (opacity + transform anchored on the button)
// so opening and closing the extension tray causes zero per-frame layouts.
function setTrayOpen(open) {
    const wasOpen = state.trayOpen;
    state.trayOpen = Boolean(open);
    const trayElements = [...document.querySelectorAll(TRAY_SELECTOR)];
    if (!state.trayOpen && trayElements.some(element => element.contains(document.activeElement)) && isVisible(state.trayToggle)) {
        state.trayToggle.focus({ preventScroll: true });
    }
    trayElements.forEach(stopMotion);

    const animate = state.mobile && isVisible(state.trayToggle) && wasOpen !== state.trayOpen;
    const closing = animate && !state.trayOpen
        ? trayElements.filter(isVisible).map(element => ({
            element,
            display: getComputedStyle(element).display,
            origin: originFrom(state.trayToggle, element),
        }))
        : [];

    document.documentElement.toggleAttribute('data-sb-mobile-tray-open', state.trayOpen);
    state.trayToggle?.setAttribute('aria-expanded', String(state.trayOpen));

    if (!animate) {
        return;
    }
    if (state.trayOpen) {
        const opening = trayElements.filter(isVisible).map(element => ({
            element,
            origin: originFrom(state.trayToggle, element),
        }));
        for (const { element, origin } of opening) {
            play(element, [TRAY_COLLAPSED, TRAY_OPEN_FRAME], {
                duration: MOTION_SLOW,
                easing: MOTION_EASE_OUT_CUBIC,
                styles: { 'transform-origin': origin, 'will-change': 'transform, opacity' },
            });
        }
        return;
    }
    for (const { element, display, origin } of closing) {
        play(element, [TRAY_OPEN_FRAME, TRAY_COLLAPSED], {
            duration: MOTION_FAST,
            easing: MOTION_EASE_OUT_CUBIC,
            fill: 'forwards',
            inert: true,
            styles: { display, 'transform-origin': origin, 'pointer-events': 'none', 'will-change': 'transform, opacity' },
        });
    }
}

function syncSearchMotion() {
    const open = Boolean(state.active && state.bar?.classList.contains('sb-bottom-chat-search-open'));
    if (open === state.searchOpen) {
        return;
    }
    state.searchOpen = open;
    if (!state.mobile) {
        return;
    }
    if (open) {
        const field = state.bar.querySelector(':scope > .sb-bottom-chat-search-field');
        for (const element of [field, state.searchClose].filter(isVisible)) {
            animateIn(element, [
                { opacity: 0, transform: 'translateY(-6px)' },
                { opacity: 1, transform: 'none' },
            ], { duration: MOTION_SLOW, styles: { 'will-change': 'transform, opacity' } });
        }
    }
}

function syncTray() {
    state.trayFrame = 0;
    if (!state.trayToggle) {
        return;
    }
    const trayElements = [...document.querySelectorAll(TRAY_SELECTOR)];
    const hasContent = state.active && trayElements.some(trayHasContent);
    const nextHidden = !hasContent;
    if (state.trayToggle.hidden !== nextHidden) {
        state.trayToggle.hidden = nextHidden;
    }
    if (document.getElementById(GG_CONTAINER_ID)) {
        state.trayToggle.setAttribute('aria-controls', GG_CONTAINER_ID);
    } else {
        state.trayToggle.removeAttribute('aria-controls');
    }
    if (!hasContent && state.trayOpen) {
        setTrayOpen(false);
    }
}

function scheduleTraySync() {
    if (!state.trayFrame) {
        state.trayFrame = requestAnimationFrame(syncTray);
    }
}

export function initializeMobileBottomBar() {
    if (state.initialized) {
        return;
    }
    state.initialized = true;
    initAndroidHostBridge();
    document.addEventListener(HOME_STATE_CHANGED_EVENT, syncBarShown);

    const bar = document.getElementById('sb-bottom-chat-bar');
    if (bar) {
        state.bar = bar;
        state.barObserver = new MutationObserver(handleBarMutation);
        state.barObserver.observe(bar, { childList: true, attributes: true, attributeFilter: ['class'] });
        if (typeof ResizeObserver === 'function') {
            state.barResizeObserver = new ResizeObserver(() => {
                state.barHeight = bar.getBoundingClientRect().height;
            });
            state.barResizeObserver.observe(bar);
        }
    }

    const sendForm = document.getElementById('send_form');
    if (sendForm) {
        state.trayObserver = new MutationObserver(scheduleTraySync);
        state.trayObserver.observe(sendForm, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    }
}

export function syncMobileBottomBar(isMobile) {
    if (!state.initialized) {
        return;
    }
    state.mobile = isMobile;
    if (isMobile && !state.active) {
        state.active = attach();
    } else if (!isMobile && state.active) {
        detach();
        state.active = false;
        setTrayOpen(false);
    }
    syncBarShown();
}

function moveElementBefore(element, parent, referenceNode) {
    if (!(element instanceof HTMLElement) || !(parent instanceof HTMLElement)) {
        return;
    }

    if (referenceNode instanceof Node) {
        if (element.parentElement === parent && element.nextElementSibling === referenceNode) {
            return;
        }

        parent.insertBefore(element, referenceNode);
        return;
    }

    if (element.parentElement === parent && element.nextSibling === null) {
        return;
    }

    parent.appendChild(element);
}

function moveElementToStart(element, parent) {
    if (!(element instanceof HTMLElement) || !(parent instanceof HTMLElement)) {
        return;
    }

    if (element.parentElement === parent && element.previousElementSibling === null) {
        return;
    }

    parent.insertBefore(element, parent.firstChild);
}

function moveElementAfter(element, referenceElement, parent) {
    if (!(element instanceof HTMLElement)
        || !(referenceElement instanceof HTMLElement)
        || !(parent instanceof HTMLElement)) {
        return;
    }

    if (element.parentElement === parent && element.previousElementSibling === referenceElement) {
        return;
    }

    parent.insertBefore(element, referenceElement.nextSibling);
}

/*
 * Everything upstream (plus the bundled palette button) ships in #rightSendForm. The phone
 * composer sizes that rail for exactly two buttons, so anything else there is third-party.
 */
const SB_COMPOSER_NATIVE_RIGHT_RAIL_IDS = Object.freeze([
    'stscript_continue',
    'stscript_pause',
    'stscript_stop',
    'mes_stop',
    'mes_impersonate',
    'mes_continue',
    'sb_prose_polisher_but',
    'send_but',
    'qig-input-btn',
]);

const SB_COMPOSER_ADOPTED_ATTRIBUTE = 'data-sb-composer-adopted';

export function createComposerControlPlacementController({ isMobileViewport }) {
    let observer = null;
    let syncQueued = false;
    let rafId = 0;

    /**
     * Relocates third-party composer buttons between the rails. The right rail is a fixed two-button
     * grid column with no overflow, so extension buttons there used to be hidden outright on phones;
     * the left rail already scrolls, so it can hold any number of them. Desktop keeps them where the
     * extension put them.
     */
    function placeComposerExtensionButtons(leftForm, rightForm) {
        const mobile = isMobileViewport();

        if (mobile) {
            for (const child of Array.from(rightForm.children)) {
                if (!(child instanceof HTMLElement) || SB_COMPOSER_NATIVE_RIGHT_RAIL_IDS.includes(child.id)) {
                    continue;
                }

                child.setAttribute(SB_COMPOSER_ADOPTED_ATTRIBUTE, 'right');
                leftForm.appendChild(child);
            }

            return;
        }

        for (const child of Array.from(leftForm.querySelectorAll(`:scope > [${SB_COMPOSER_ADOPTED_ATTRIBUTE}='right']`))) {
            child.removeAttribute(SB_COMPOSER_ADOPTED_ATTRIBUTE);
            rightForm.appendChild(child);
        }
    }

    function place() {
        const leftForm = document.getElementById('leftSendForm');
        const rightForm = document.getElementById('rightSendForm');

        if (!(leftForm instanceof HTMLElement) || !(rightForm instanceof HTMLElement)) {
            return;
        }

        const paletteButton = document.getElementById('qig-input-btn');
        const optionsButton = document.getElementById('options_button');
        const wandButton = document.getElementById('extensionsMenuButton');
        const sendButton = document.getElementById('send_but');

        moveElementToStart(optionsButton, leftForm);

        if (optionsButton instanceof HTMLElement && optionsButton.parentElement === leftForm) {
            moveElementAfter(wandButton, optionsButton, leftForm);
        } else {
            moveElementToStart(wandButton, leftForm);
        }

        moveElementBefore(paletteButton, rightForm, sendButton);
        placeComposerExtensionButtons(leftForm, rightForm);
    }

    function queue() {
        if (syncQueued) {
            return;
        }

        syncQueued = true;
        rafId = window.requestAnimationFrame(() => {
            rafId = 0;
            syncQueued = false;
            place();
        });
    }

    function bind() {
        const leftForm = document.getElementById('leftSendForm');
        const rightForm = document.getElementById('rightSendForm');

        if (!(leftForm instanceof HTMLElement) || !(rightForm instanceof HTMLElement)) {
            return;
        }

        if (!(observer instanceof MutationObserver)) {
            observer = new MutationObserver(() => queue());
        }

        observer.disconnect();
        observer.observe(leftForm, { childList: true });
        observer.observe(rightForm, { childList: true });
        queue();
    }

    function dispose() {
        if (rafId && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(rafId);
        }
        rafId = 0;
        observer?.disconnect();
        observer = null;
        syncQueued = false;
    }

    return {
        place,
        queue,
        bind,
        dispose,
    };
}

// The entries are written only when they differ from what the picker holds, so a refresh that finds the same chats changes
// nothing in the page.
function writeBottomChatOptions(select, entries) {
    const unchanged = select.options.length === entries.length && entries.every((entry, index) => {
        const option = select.options[index];
        return option.value === entry.value && option.textContent === entry.label && option.selected === entry.selected;
    });
    if (unchanged) {
        return;
    }

    select.replaceChildren(...entries.map(entry => {
        const option = document.createElement('option');
        option.value = entry.value;
        option.textContent = entry.label;
        option.selected = entry.selected;
        return option;
    }));
}

function setBottomChatButtonIcon(button, iconClass) {
    if (!(button instanceof HTMLElement)) {
        return;
    }

    const icon = button.querySelector('i');
    if (icon instanceof HTMLElement) {
        icon.className = `fa-solid ${iconClass}`;
    }
}

function getBottomChatOverflowLabel() {
    return t`Chat Actions`;
}

function getBottomChatFoldableButtons() {
    // DOM order is the order the hand learns, and the last button leaves first. The clusters are looked up in the whole
    // document because the phone layout moves them into the chat sheet.
    return [...document.querySelectorAll('.sb-bottom-chat-nav-actions > .sb-bottom-chat-btn, .sb-bottom-chat-management-actions > .sb-bottom-chat-btn')];
}

export function createBottomChatBarController(deps) {
    const {
        createElement,
        debounceAction,
        isMobileViewport,
        safeSetItem,
        storageKeys,
        initialSecondaryOpen = true,
        initialVisible = true,
        getFitScaleState,
        getChatSearchQuery,
        setChatSearchQuery,
        setButtonDisabled,
        setButtonPressed,
        getSillyTavernContext,
        getChatUiContext,
        loadChatFilesForContext,
        isChatFilesCacheStale,
        invalidateChatFilesCache,
        bindChatFilesCacheInvalidation,
        handleChatListWindowReturn,
        describeChatName,
        formatChatSelectorLabel,
        openChatById,
        scrollCurrentChatToTop,
        scrollCurrentChatToBottom,
        handleChatManagerClick,
        handleNewChat,
        handleMassDeleteChats,
        handleAutoNameChat,
        handleRenameChat,
        handleDeleteChat,
        togglePersonaPicker,
        dismissPersonaPicker,
        cancelPendingPersonaPickerLoad,
        refreshPersonaPicker,
    } = deps;

    const barState = {
        chatSelect: null,
        personaBubble: null,
        searchField: null,
        searchInput: null,
        searchStatus: null,
        searchToggleButton: null,
        collapseToggleButton: null,
        secondaryRow: null,
        scrollTopButton: null,
        scrollBottomButton: null,
        managerButton: null,
        massDeleteButton: null,
        autoNameButton: null,
        hideButton: null,
        overflowButton: null,
        secondaryOpen: Boolean(initialSecondaryOpen),
        visible: Boolean(initialVisible),
        searchOpen: false,
        bindingRetryTimer: 0,
        boundEventSource: null,
        eventSourceSubscriptions: [],
        boundToggleOption: null,
        windowBindingsAttached: false,
        outsideClickBound: false,
        listenerAbort: null,
        fitObserver: null,
        modeObserver: null,
        fitFrame: 0,
        personaBubbleFrame: 0,
        personaPickerRefreshPending: false,
        searchFocusFrame: 0,
        disposed: false,
        lifecycleGen: 0,
        widthCache: null,
        buttonObserver: null,
        scheduleFit: null,
        refreshTimer: 0,
        refreshStale: false,
        refreshAttempts: 0,
        initialPersonaBubbleTimer: 0,
    };

    function createBottomChatButton({ icon, title, className = '' }, onClick) {
        const button = createElement('button', {
            className: `sb-bottom-chat-btn ${className}`.trim(),
            attrs: {
                type: 'button',
                title,
                'aria-label': title,
            },
        });

        button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
        button.addEventListener('click', debounceAction(onClick));

        return button;
    }

    function createBottomChatSearchField() {
        const field = createElement('label', {
            id: 'sb-bottom-chat-search-field',
            className: 'sb-bottom-chat-search-field',
            attrs: {
                title: 'Search all messages in this chat, including hidden messages',
            },
        });
        const icon = createElement('i', {
            className: 'fa-solid fa-magnifying-glass',
            attrs: {
                'aria-hidden': 'true',
            },
        });
        const input = createElement('input', {
            id: 'sb-bottom-chat-search',
            className: 'text_pole',
            attrs: {
                type: 'search',
                placeholder: 'Search chat…',
                'aria-label': 'Search All Messages in This Chat',
                autocomplete: 'off',
                spellcheck: 'false',
            },
        });
        const status = createElement('small', { className: 'sb-chatbar-search-status sb-bottom-chat-search-status' });

        input.value = getChatSearchQuery();
        status.hidden = true;
        field.append(icon, input, status);
        input.addEventListener('input', () => setChatSearchQuery(input.value, { source: input }));

        return { field, input, status };
    }

    function syncSecondaryState() {
        const container = document.getElementById('sb-bottom-chat-bar');
        const isOpen = Boolean(barState.secondaryOpen);
        const isHiddenOnMobile = !isOpen && isMobileViewport();

        container?.classList.toggle('sb-bottom-chat-secondary-collapsed', !isOpen);

        if (barState.secondaryRow instanceof HTMLElement) {
            barState.secondaryRow.hidden = isHiddenOnMobile;
        }

        const button = barState.collapseToggleButton;
        if (button instanceof HTMLElement) {
            const title = isOpen ? 'Hide Chat Actions' : 'Show Chat Actions';

            button.title = title;
            button.setAttribute('aria-label', title);
            button.setAttribute('aria-expanded', String(isOpen));
            setBottomChatButtonIcon(button, isOpen ? 'fa-chevron-up' : 'fa-chevron-down');
        }
    }

    function syncSearchState({ focusInput = false } = {}) {
        const container = document.getElementById('sb-bottom-chat-bar');
        const isOpen = Boolean(barState.searchOpen);
        const isMobileHidden = !isOpen && isMobileViewport();

        container?.classList.toggle('sb-bottom-chat-search-open', isOpen);
        barState.scheduleFit?.();

        if (barState.searchField instanceof HTMLElement) {
            barState.searchField.hidden = isMobileHidden;
        }

        if (barState.searchInput instanceof HTMLElement) {
            if (isMobileHidden) {
                barState.searchInput.setAttribute('tabindex', '-1');
            } else {
                barState.searchInput.removeAttribute('tabindex');
            }
        }

        const button = barState.searchToggleButton;
        if (button instanceof HTMLElement) {
            const title = isOpen ? 'Hide Chat Search' : 'Search Chat';

            button.title = title;
            button.setAttribute('aria-label', title);
            setButtonPressed(button, isOpen);
        }

        if (barState.searchFocusFrame && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(barState.searchFocusFrame);
            barState.searchFocusFrame = 0;
        }

        if (focusInput && isOpen && barState.searchInput instanceof HTMLInputElement) {
            const chatSearchInput = barState.searchInput;
            if (avoidsAutoTextFocus()) {
                // iOS opens the keyboard only for a focus inside the tap handler.
                if (focusForTyping(chatSearchInput)) chatSearchInput.select();
            } else {
                barState.searchFocusFrame = window.requestAnimationFrame(() => {
                    barState.searchFocusFrame = 0;
                    if (barState.disposed || !barState.searchOpen) return;
                    chatSearchInput.focus({ preventScroll: true });
                    chatSearchInput.select();
                });
            }
        }
    }

    function setSecondaryOpen(open, { focusSearch = false } = {}) {
        const searchInput = barState.searchInput;

        barState.secondaryOpen = Boolean(open);
        safeSetItem(storageKeys.bottomChatSecondaryOpen, String(barState.secondaryOpen));
        if (!barState.secondaryOpen) {
            barState.searchOpen = false;
            if (searchInput instanceof HTMLElement && searchInput === document.activeElement) {
                searchInput.blur();
            }
        } else if (focusSearch) {
            barState.searchOpen = true;
        }

        syncSecondaryState();
        syncSearchState({ focusInput: focusSearch });
    }

    function setSearchOpen(open, { focusInput = false } = {}) {
        const searchInput = barState.searchInput;

        barState.searchOpen = Boolean(open);
        if (barState.searchOpen && !barState.secondaryOpen) {
            barState.secondaryOpen = true;
        } else if (!barState.searchOpen && searchInput instanceof HTMLElement && searchInput === document.activeElement) {
            searchInput.blur();
        }

        syncSecondaryState();
        syncSearchState({ focusInput });
    }

    function invalidateFitCache() {
        barState.widthCache = null;
        barState.scheduleFit?.();
    }

    function measureThresholds(bar, buttons, overflow, cacheKey) {
        bar.classList.remove('sb-bottom-chat-search-folded');
        for (const button of buttons) {
            button.hidden = false;
        }
        overflow.hidden = true;

        const barStyle = getComputedStyle(bar);
        const barGap = Number.parseFloat(barStyle.columnGap) || 0;
        const barPad = (Number.parseFloat(barStyle.paddingInlineStart) || 0)
            + (Number.parseFloat(barStyle.paddingInlineEnd) || 0);
        const personaW = barState.personaBubble?.getBoundingClientRect().width || 0;
        const selectMinW = barState.chatSelect instanceof HTMLElement
            ? (Number.parseFloat(getComputedStyle(barState.chatSelect).minWidth) || 160)
            : 160;
        const searchMinW = barState.searchField instanceof HTMLElement
            ? (Number.parseFloat(getComputedStyle(barState.searchField).minWidth) || 140)
            : 140;
        const navCluster = bar.querySelector('.sb-bottom-chat-nav-actions');
        const navCount = navCluster ? navCluster.querySelectorAll(':scope > .sb-bottom-chat-btn').length : 0;
        const navStyle = navCluster ? getComputedStyle(navCluster) : null;
        const clusterGap = navStyle ? (Number.parseFloat(navStyle.columnGap) || 0) : 0;
        const navRule = navStyle
            ? ((Number.parseFloat(navStyle.paddingInlineEnd) || 0) + (Number.parseFloat(navStyle.borderInlineEndWidth) || 0))
            : 0;
        const sampleBtn = buttons.find(button => !button.classList.contains('sb-bottom-chat-search-toggle'));
        const defaultBtnW = sampleBtn?.getBoundingClientRect().width || sampleBtn?.offsetWidth || 28;
        const buttonWidths = buttons.map(button => (
            button.classList.contains('sb-bottom-chat-search-toggle')
                ? defaultBtnW
                : (button.getBoundingClientRect().width || button.offsetWidth || defaultBtnW)
        ));
        const searchToggleIdx = buttons.findIndex(button => button.classList.contains('sb-bottom-chat-search-toggle'));
        const overflowW = defaultBtnW;

        const widthFor = (folded, keep) => {
            const items = [];
            if (personaW > 0) items.push(personaW);
            if (!folded) {
                items.push(selectMinW, searchMinW);
            } else {
                items.push(barState.searchOpen ? searchMinW : selectMinW);
            }
            const navKept = Math.min(keep, navCount);
            if (navKept > 0) {
                let navW = (navKept - 1) * clusterGap + (folded ? 0 : navRule);
                for (let i = 0; i < navKept; i += 1) navW += buttonWidths[i];
                items.push(navW);
            }
            let mgmtCount = 0;
            let mgmtW = 0;
            for (let i = navCount; i < keep; i += 1) {
                if (!folded && i === searchToggleIdx) continue;
                mgmtW += buttonWidths[i];
                mgmtCount += 1;
            }
            if (mgmtCount > 1) mgmtW += (mgmtCount - 1) * clusterGap;
            items.push(mgmtW);
            if (keep < buttons.length) items.push(overflowW);
            return Math.ceil(barPad + items.reduce((sum, width) => sum + width, 0) + Math.max(0, items.length - 1) * barGap);
        };

        const cache = {
            key: cacheKey,
            unfolded: widthFor(false, buttons.length),
            folded: Array.from({ length: buttons.length + 1 }, (_, keep) => widthFor(true, keep)),
        };
        barState.widthCache = cache;
        return cache;
    }

    // The cache key holds the settings that script knows about. A theme, a custom CSS rule or a font scale can change the width
    // of a button without any of them, so the buttons report their own width changes. A button that folds reports no size, and
    // the size it has when it comes back is the one it had, so neither counts as a change.
    function observeButtons(buttons) {
        if (typeof ResizeObserver !== 'function') {
            return;
        }

        if (!barState.buttonObserver) {
            const lastWidths = new WeakMap();
            barState.buttonObserver = new ResizeObserver(entries => {
                let widthChanged = false;
                for (const entry of entries) {
                    const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.offsetWidth;
                    if (!(width > 0)) {
                        continue;
                    }
                    const previous = lastWidths.get(entry.target);
                    lastWidths.set(entry.target, width);
                    if (previous !== undefined && previous !== width) {
                        widthChanged = true;
                    }
                }
                if (widthChanged) {
                    invalidateFitCache();
                }
            });
        }

        for (const button of buttons) {
            barState.buttonObserver.observe(button);
        }
    }

    // SillyBunny: the bottom bar keeps one row (DESIGN.md, Header Bars and Toolbars). CSS shrinks the picker to its floor; this
    // decides the next two steps from what overflows: first the search field folds into its icon, then the trailing buttons
    // move into the overflow menu one at a time. Thresholds are measured in one read pass per scale and reused across resizes.
    function fit() {
        const bar = document.getElementById('sb-bottom-chat-bar');
        const overflow = barState.overflowButton;
        if (!(bar instanceof HTMLElement) || !(overflow instanceof HTMLElement)) {
            return;
        }

        const buttons = getBottomChatFoldableButtons();
        let searchFolded = false;
        let keep = buttons.length;
        const apply = () => {
            bar.classList.toggle('sb-bottom-chat-search-folded', searchFolded);
            buttons.forEach((button, index) => {
                const nextHidden = index >= keep;
                if (button.hidden !== nextHidden) button.hidden = nextHidden;
            });
            const nextOverflowHidden = keep >= buttons.length;
            if (overflow.hidden !== nextOverflowHidden) overflow.hidden = nextOverflowHidden;
        };

        if (document.documentElement.dataset.sbMobileUiMode === 'mobile') {
            apply();
            return;
        }

        const clientWidth = bar.clientWidth;
        if (clientWidth <= 0) {
            return;
        }

        observeButtons(buttons);

        const { bottomBarScale, desktopButtonScale, compactMode } = getFitScaleState();
        const rootInlineStyle = document.documentElement.style;
        const fontScale = rootInlineStyle?.getPropertyValue?.('--fontScale')?.trim() ?? '';
        const mainFontSize = rootInlineStyle?.getPropertyValue?.('--mainFontSize')?.trim() ?? '';
        const cacheKey = `${bottomBarScale}:${desktopButtonScale}:${compactMode}:${Boolean(barState.searchOpen)}:${buttons.length}:${fontScale}:${mainFontSize}`;
        const cache = barState.widthCache?.key === cacheKey
            ? barState.widthCache
            : measureThresholds(bar, buttons, overflow, cacheKey);

        if (clientWidth < cache.unfolded) {
            searchFolded = true;
            while (keep > 0 && cache.folded[keep] > clientWidth) {
                keep -= 1;
            }
        }
        apply();
    }

    function observeFit(bar) {
        if (barState.fitObserver || barState.modeObserver) {
            return;
        }

        const schedule = () => {
            if (barState.fitFrame) {
                return;
            }
            barState.fitFrame = window.requestAnimationFrame(() => {
                barState.fitFrame = 0;
                fit();
            });
        };
        barState.scheduleFit = schedule;
        if (typeof ResizeObserver === 'function') {
            barState.fitObserver = new ResizeObserver(schedule);
            barState.fitObserver.observe(bar);
        }
        if (typeof MutationObserver === 'function') {
            barState.modeObserver = new MutationObserver(schedule);
            barState.modeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-mobile-ui-mode'] });
        }
        schedule();
    }

    function openOverflowMenu(trigger, keyboard) {
        const items = getBottomChatFoldableButtons().filter(button => button.hidden).map(button => ({
            label: button.getAttribute('aria-label') || button.title,
            icon: button.querySelector('i')?.className ?? '',
            disabled: button.disabled || button.classList.contains('is-disabled'),
            danger: Boolean(button.querySelector('.fa-trash')),
            onSelect: () => button.click(),
        }));
        openActionMenu({ trigger, title: getBottomChatOverflowLabel(), keyboard, alignment: 'end', sections: [{ items }] });
    }

    function scheduleRefresh(delay = 0, { refreshStale = false } = {}) {
        if (barState.disposed) {
            return;
        }
        barState.refreshStale = Boolean(barState.refreshStale || refreshStale);
        window.clearTimeout(barState.refreshTimer || 0);
        barState.refreshTimer = window.setTimeout(() => {
            barState.refreshTimer = 0;
            if (barState.disposed) return;
            const shouldRefreshStale = Boolean(barState.refreshStale);
            barState.refreshStale = false;
            void refreshSelect({ refreshStale: shouldRefreshStale });
        }, delay);
    }

    async function refreshSelect({ refreshStale = false } = {}) {
        if (barState.disposed) {
            return;
        }
        const chatSelect = barState.chatSelect;
        if (!(chatSelect instanceof HTMLSelectElement)) {
            return;
        }

        const chatContext = getChatUiContext();

        setButtonDisabled(barState.searchInput, !chatContext.hasChat);
        setButtonDisabled(barState.searchToggleButton, !chatContext.hasChat);
        setButtonDisabled(barState.scrollTopButton, !chatContext.hasChat);
        setButtonDisabled(barState.scrollBottomButton, !chatContext.hasChat);
        setButtonDisabled(barState.managerButton, !chatContext.canBrowseChats);
        setButtonDisabled(barState.massDeleteButton, !chatContext.canBrowseChats);
        setButtonDisabled(barState.autoNameButton, !chatContext.hasChat);

        if (!chatContext.context) {
            return;
        }

        const currentChatName = chatContext.chatId;
        const current = { value: '', label: describeChatName(currentChatName) || 'No chat selected', selected: true };

        // The picker shows the current chat at once, before its list arrives, unless it already shows it.
        const showsCurrentChat = [...chatSelect.selectedOptions].some(option => (currentChatName !== '' && option.value === currentChatName)
            || (option.value === '' && option.textContent === current.label));
        if (!chatContext.canBrowseChats || !showsCurrentChat) {
            writeBottomChatOptions(chatSelect, [current]);
        }

        if (!chatContext.canBrowseChats) {
            barState.refreshAttempts = 0;
            return;
        }

        if (!barState.visible && !isMobileViewport()) {
            return;
        }

        const lifecycleGen = barState.lifecycleGen;
        try {
            const result = await loadChatFilesForContext(chatContext, { refreshStale });
            if (barState.disposed || lifecycleGen !== barState.lifecycleGen) {
                return;
            }
            if (!result.ok) {
                const attempts = Number(barState.refreshAttempts ?? 0);
                if (attempts < 30) {
                    barState.refreshAttempts = attempts + 1;
                    scheduleRefresh(250 + Math.random() * 50);
                }
                return;
            }

            const chats = result.files;
            const entries = chats.filter(chat => chat.fileName).map(chat => ({
                value: chat.fileName,
                label: formatChatSelectorLabel(chat.fileName, chat.tokenEstimate),
                selected: chat.fileName === currentChatName,
            }));

            if (!chats.some(chat => chat.fileName === currentChatName)) {
                entries.unshift(current);
            }

            writeBottomChatOptions(chatSelect, entries);
            barState.refreshAttempts = 0;
        } catch {
            if (barState.disposed || lifecycleGen !== barState.lifecycleGen) {
                return;
            }
            const attempts = Number(barState.refreshAttempts ?? 0);
            if (attempts < 30) {
                barState.refreshAttempts = attempts + 1;
                scheduleRefresh(250 + Math.random() * 50);
            }
        }
    }

    function getCurrentPersonaSelection(context = getSillyTavernContext()) {
        const personas = context?.powerUserSettings?.personas ?? {};
        const currentAvatarId = String(context?.userAvatar ?? '').trim();
        const currentName = personas[currentAvatarId] || context?.name1 || 'You';

        return {
            context,
            personas,
            currentAvatarId,
            currentName,
        };
    }

    function updatePersonaBubble(bubble) {
        if (!(bubble instanceof HTMLElement)) {
            bubble = document.getElementById('sb-persona-bubble');
        }
        if (!bubble) {
            return;
        }

        const { context, currentAvatarId, currentName } = getCurrentPersonaSelection();
        const avatarUrl = currentAvatarId
            ? (context?.getThumbnailUrl?.('persona', currentAvatarId) || `/User Avatars/${currentAvatarId}`)
            : '';

        if (avatarUrl) {
            bubble.style.backgroundImage = `url("${avatarUrl}")`;
        } else {
            bubble.style.backgroundImage = 'none';
        }
        const activeNoteIds = new Set(getPersonaActiveAppendixIds(currentAvatarId));
        const activeNoteNames = getPersonaAppendixList(currentAvatarId).filter(note => activeNoteIds.has(note.id)).map(note => note.name);
        bubble.setAttribute('title', `Persona: ${[currentName, ...activeNoteNames].join(' + ')}`);
    }

    function restoreVisible(visible) {
        barState.visible = Boolean(visible);
    }

    function setVisible(shouldShow, { persist = true } = {}) {
        const nextVisible = Boolean(shouldShow);
        barState.visible = nextVisible;

        const container = document.getElementById('sb-bottom-chat-bar');
        if (container instanceof HTMLElement) {
            container.classList.toggle('displayNone', !nextVisible);
        }

        if (!nextVisible) {
            dismissPersonaPicker();
        }

        if (persist) {
            safeSetItem(storageKeys.bottomChatBarVisible, String(nextVisible));
        }

        for (const input of document.querySelectorAll('[data-sb-bottom-bar-visible-input]')) {
            if (input instanceof HTMLInputElement) {
                input.checked = nextVisible;
            }
        }

        const optionIcon = document.querySelector('#option_toggle_bottom_bar i');
        const optionSpan = document.querySelector('#option_toggle_bottom_bar span');
        if (optionIcon instanceof HTMLElement) {
            optionIcon.className = `fa-lg fa-solid ${nextVisible ? 'fa-eye-slash' : 'fa-eye'}`;
        }
        if (optionSpan instanceof HTMLElement) {
            optionSpan.textContent = nextVisible ? 'Hide Bottom Bar' : 'Show Bottom Bar';
            optionSpan.setAttribute('data-i18n', nextVisible ? 'Hide Bottom Bar' : 'Show Bottom Bar');
        }

        if (nextVisible) {
            scheduleRefresh(0);
        }
    }

    function toggleVisible() {
        setVisible(!barState.visible);
    }

    function scheduleBindingRetry(delay = 240) {
        if (barState.disposed) {
            return;
        }
        window.clearTimeout(barState.bindingRetryTimer);
        barState.bindingRetryTimer = window.setTimeout(() => {
            barState.bindingRetryTimer = 0;
            if (barState.disposed) return;
            bindEvents();
        }, delay);
    }

    function unbindEventSource() {
        for (const [eventName, handler] of barState.eventSourceSubscriptions) {
            if (typeof barState.boundEventSource?.removeListener === 'function') {
                barState.boundEventSource.removeListener(eventName, handler);
            } else if (typeof barState.boundEventSource?.off === 'function') {
                barState.boundEventSource.off(eventName, handler);
            }
        }
        barState.eventSourceSubscriptions = [];
        barState.boundEventSource = null;
    }

    function getListenerSignal() {
        if (!barState.listenerAbort) {
            barState.listenerAbort = new AbortController();
        }
        return barState.listenerAbort.signal;
    }

    function schedulePersonaBubbleUpdate(bubble = barState.personaBubble, { refreshPicker = false } = {}) {
        if (barState.disposed) {
            return;
        }
        if (refreshPicker) {
            barState.personaPickerRefreshPending = true;
        }
        if (barState.personaBubbleFrame && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(barState.personaBubbleFrame);
        }
        barState.personaBubbleFrame = window.requestAnimationFrame(() => {
            barState.personaBubbleFrame = 0;
            if (barState.disposed) return;
            const shouldRefreshPicker = barState.personaPickerRefreshPending;
            barState.personaPickerRefreshPending = false;
            updatePersonaBubble(barState.personaBubble ?? bubble);
            if (shouldRefreshPicker) {
                refreshPersonaPicker();
            }
        });
    }

    function bindWindowEvents() {
        if (barState.windowBindingsAttached) {
            return;
        }

        // A resize changes the layout of the bar and not the chats it lists, so it does not load the list again.
        const syncWithWindow = () => {
            syncSecondaryState();
            syncSearchState();
            schedulePersonaBubbleUpdate(barState.personaBubble);
        };
        const refreshWithContext = () => {
            syncWithWindow();
            handleChatListWindowReturn();
            if (barState.boundEventSource) {
                scheduleRefresh(0);
            } else {
                bindEvents();
            }
        };

        const signal = getListenerSignal();
        window.addEventListener('pageshow', refreshWithContext, { passive: true, signal });
        window.addEventListener('focus', refreshWithContext, { passive: true, signal });
        window.addEventListener('resize', syncWithWindow, { passive: true, signal });
        window.addEventListener('sb:chat-list-mutated', () => {
            invalidateChatFilesCache();
            scheduleRefresh(0);
        }, { signal });
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                refreshWithContext();
            }
        }, { signal });

        barState.windowBindingsAttached = true;
    }

    function bindEvents() {
        const personaBubble = barState.personaBubble;
        const context = getSillyTavernContext();
        const eventSource = context?.eventSource;
        const eventTypes = context?.eventTypes ?? context?.event_types;

        const toggleOption = document.getElementById('option_toggle_bottom_bar');
        if (toggleOption instanceof HTMLElement && !toggleOption.dataset.sbBound) {
            toggleOption.addEventListener('click', (event) => {
                event.preventDefault();
                toggleVisible();
            }, { signal: getListenerSignal() });
            toggleOption.dataset.sbBound = 'true';
            barState.boundToggleOption = toggleOption;
        }

        bindWindowEvents();

        if (!eventSource || !eventTypes) {
            scheduleRefresh(0);
            schedulePersonaBubbleUpdate(personaBubble);
            scheduleBindingRetry();
            return;
        }

        window.clearTimeout(barState.bindingRetryTimer);

        if (barState.boundEventSource === eventSource) {
            scheduleRefresh(0);
            schedulePersonaBubbleUpdate(personaBubble);
            return;
        }

        if (barState.boundEventSource) {
            unbindEventSource();
        }

        bindChatFilesCacheInvalidation(eventSource, eventTypes);

        const refresh = () => scheduleRefresh(0);
        const refreshPersona = () => {
            schedulePersonaBubbleUpdate(barState.personaBubble, { refreshPicker: true });
        };
        const events = [
            eventTypes.APP_READY,
            eventTypes.CHAT_CHANGED,
            eventTypes.CHAT_LOADED,
            eventTypes.CHAT_CREATED,
            eventTypes.CHAT_RENAMED,
            eventTypes.GROUP_CHAT_CREATED,
            eventTypes.CHAT_DELETED,
            eventTypes.GROUP_CHAT_DELETED,
        ].filter(Boolean);
        const personaEvents = [
            eventTypes.PERSONA_CHANGED,
            eventTypes.PERSONA_UPDATED,
            eventTypes.APP_READY,
            eventTypes.CHAT_CHANGED,
            eventTypes.CHAT_LOADED,
            eventTypes.SETTINGS_UPDATED,
        ].filter(Boolean);

        for (const eventName of new Set(events)) {
            eventSource.on(eventName, refresh);
            barState.eventSourceSubscriptions.push([eventName, refresh]);
        }

        for (const eventName of new Set(personaEvents)) {
            eventSource.on(eventName, refreshPersona);
            barState.eventSourceSubscriptions.push([eventName, refreshPersona]);
        }

        barState.boundEventSource = eventSource;
        scheduleRefresh(0);
        refreshPersona();
    }

    function build() {
        const container = document.getElementById('sb-bottom-chat-bar');
        if (!(container instanceof HTMLElement)) {
            return;
        }

        barState.disposed = false;
        barState.lifecycleGen += 1;
        container.replaceChildren();

        const personaBubble = createElement('button', {
            id: 'sb-persona-bubble',
            attrs: { type: 'button', title: 'Switch Persona' },
        });
        personaBubble.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePersonaPicker();
        });
        updatePersonaBubble(personaBubble);

        const chatSelect = createElement('select', {
            id: 'sb-bottom-chat-select',
            attrs: { title: 'Switch Chat' },
        });
        chatSelect.addEventListener('change', () => {
            void openChatById(chatSelect.value);
        });
        const refreshStaleChatSelect = () => {
            if (isChatFilesCacheStale()) {
                scheduleRefresh(0, { refreshStale: true });
            }
        };
        chatSelect.addEventListener('pointerdown', refreshStaleChatSelect, { passive: true });
        chatSelect.addEventListener('focus', refreshStaleChatSelect, { passive: true });

        const collapseToggleBtn = createBottomChatButton({ icon: 'fa-chevron-up', title: 'Hide Chat Actions', className: 'sb-bottom-chat-collapse-toggle' }, () => {
            setSecondaryOpen(!barState.secondaryOpen);
        });
        collapseToggleBtn.setAttribute('aria-controls', 'sb-bottom-chat-secondary-row');
        collapseToggleBtn.setAttribute('aria-expanded', 'true');

        const search = createBottomChatSearchField();
        const searchToggleBtn = createBottomChatButton({ icon: 'fa-magnifying-glass', title: 'Search Chat', className: 'sb-bottom-chat-search-toggle' }, () => {
            const shouldOpen = !barState.searchOpen;
            setSearchOpen(shouldOpen, { focusInput: shouldOpen });
        });
        searchToggleBtn.setAttribute('aria-controls', 'sb-bottom-chat-search-field');
        const navCluster = createElement('div', { className: 'sb-bottom-chat-nav-actions' });
        const managementCluster = createElement('div', { className: 'sb-bottom-chat-management-actions' });
        const secondaryRow = createElement('div', {
            id: 'sb-bottom-chat-secondary-row',
            className: 'sb-bottom-chat-secondary-row',
            attrs: {
                'aria-label': 'Chat Actions',
            },
        });

        const topBtn = createBottomChatButton({ icon: 'fa-arrow-up', title: 'Go to Top of Chat' }, scrollCurrentChatToTop);
        const bottomBtn = createBottomChatButton({ icon: 'fa-arrow-down', title: 'Go to Bottom of Chat' }, scrollCurrentChatToBottom);
        const chatManagerBtn = createBottomChatButton({ icon: 'fa-address-book', title: 'View chat files' }, handleChatManagerClick);
        const newBtn = createBottomChatButton({ icon: 'fa-plus', title: 'New Chat' }, handleNewChat);
        const massDeleteBtn = createBottomChatButton({ icon: 'fa-list-check', title: 'Mass Delete Chats' }, () => { void handleMassDeleteChats(); });
        const autoNameBtn = createBottomChatButton({ icon: 'fa-wand-magic-sparkles', title: 'Ask the LLM to name this chat' }, () => { void handleAutoNameChat(); });
        const renameBtn = createBottomChatButton({ icon: 'fa-pencil', title: 'Rename Chat' }, () => { void handleRenameChat(); });
        const hideBtn = createBottomChatButton({ icon: 'fa-eye-slash', title: 'Hide Bottom Chat Bar' }, () => {
            setVisible(false);
        });
        const deleteBtn = createBottomChatButton({ icon: 'fa-trash', title: 'Delete chat' }, () => { void handleDeleteChat(); });

        navCluster.append(topBtn, bottomBtn);
        managementCluster.append(chatManagerBtn, newBtn, massDeleteBtn, autoNameBtn, renameBtn, searchToggleBtn, hideBtn, deleteBtn);
        secondaryRow.append(managementCluster);
        const overflowBtn = createBottomChatButton({ icon: 'fa-ellipsis-vertical', title: getBottomChatOverflowLabel(), className: 'sb-bottom-chat-overflow' }, () => {});
        overflowBtn.hidden = true;
        overflowBtn.setAttribute('aria-haspopup', 'menu');
        // A click with no detail comes from the keyboard, which the menu needs to know to take focus.
        overflowBtn.addEventListener('click', event => openOverflowMenu(overflowBtn, event.detail === 0));
        container.append(personaBubble, chatSelect, search.field, navCluster, collapseToggleBtn, secondaryRow, overflowBtn);

        Object.assign(barState, {
            chatSelect,
            personaBubble,
            searchField: search.field,
            searchInput: search.input,
            searchStatus: search.status,
            searchToggleButton: searchToggleBtn,
            collapseToggleButton: collapseToggleBtn,
            secondaryRow,
            scrollTopButton: topBtn,
            scrollBottomButton: bottomBtn,
            managerButton: chatManagerBtn,
            massDeleteButton: massDeleteBtn,
            autoNameButton: autoNameBtn,
            hideButton: hideBtn,
            overflowButton: overflowBtn,
        });
        observeFit(container);
        syncSecondaryState();
        syncSearchState();
        setVisible(barState.visible, { persist: false });

        // Defer initial persona bubble update in case user_avatar isn't ready yet
        window.clearTimeout(barState.initialPersonaBubbleTimer);
        barState.initialPersonaBubbleTimer = window.setTimeout(() => updatePersonaBubble(personaBubble), 100);

        if (!barState.outsideClickBound) {
            document.addEventListener('click', (e) => {
                // Only a click of the user dismisses the menu: the app clicks the message box itself a moment after a chat loads.
                if (!e.isTrusted) {
                    return;
                }
                const bubble = barState.personaBubble;
                const clickedBubble = bubble instanceof HTMLElement && (e.target === bubble || bubble.contains(e.target));
                if (clickedBubble) {
                    return;
                }
                const picker = document.getElementById('sb-persona-picker');
                if (picker) {
                    if (!picker.contains(e.target)) {
                        dismissPersonaPicker();
                    }
                    return;
                }
                // Cancel an in-flight lazy picker load when the user clicks outside before it mounts.
                cancelPendingPersonaPickerLoad();
            // Capture phase: the chat chip and other controls stop their clicks from bubbling to the document.
            }, { capture: true, signal: getListenerSignal() });
            barState.outsideClickBound = true;
        }

        bindEvents();
        scheduleRefresh(0);
    }

    function dispose() {
        barState.disposed = true;
        barState.lifecycleGen += 1;
        window.clearTimeout(barState.refreshTimer);
        window.clearTimeout(barState.bindingRetryTimer);
        window.clearTimeout(barState.initialPersonaBubbleTimer);
        if (barState.fitFrame && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(barState.fitFrame);
        }
        if (barState.personaBubbleFrame && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(barState.personaBubbleFrame);
        }
        if (barState.searchFocusFrame && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(barState.searchFocusFrame);
        }
        unbindEventSource();
        if (barState.boundToggleOption instanceof HTMLElement) {
            delete barState.boundToggleOption.dataset.sbBound;
        }
        barState.boundToggleOption = null;
        barState.listenerAbort?.abort();
        barState.listenerAbort = null;
        barState.windowBindingsAttached = false;
        barState.outsideClickBound = false;
        barState.scheduleFit = null;
        barState.widthCache = null;
        barState.fitObserver?.disconnect();
        barState.modeObserver?.disconnect();
        barState.buttonObserver?.disconnect();
        barState.fitObserver = null;
        barState.modeObserver = null;
        barState.buttonObserver = null;
        barState.fitFrame = 0;
        barState.personaBubbleFrame = 0;
        barState.personaPickerRefreshPending = false;
        barState.searchFocusFrame = 0;
        barState.refreshTimer = 0;
        barState.refreshStale = false;
        barState.refreshAttempts = 0;
        barState.bindingRetryTimer = 0;
        barState.initialPersonaBubbleTimer = 0;
    }

    return {
        getState: () => barState,
        build,
        fit,
        observeFit,
        invalidateFitCache,
        scheduleRefresh,
        refreshSelect,
        writeOptions: writeBottomChatOptions,
        setVisible,
        toggleVisible,
        restoreVisible,
        setSecondaryOpen,
        setSearchOpen,
        syncSecondaryState,
        syncSearchState,
        updatePersonaBubble,
        getCurrentPersonaSelection,
        dispose,
    };
}
