/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest unit tests for bottom chat bar and composer rail controllers. */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const openActionMenuMock = jest.fn();
const initAndroidHostBridgeMock = jest.fn();
const getPersonaActiveAppendixIdsMock = jest.fn(() => []);
const getPersonaAppendixListMock = jest.fn(() => []);
const avoidsAutoTextFocusMock = jest.fn(() => false);
const focusForTypingMock = jest.fn(() => false);

let createComposerControlPlacementController;
let createBottomChatBarController;

beforeAll(async () => {
    await jest.unstable_mockModule(pub('scripts/sillybunny-android-bridge.js'), () => ({
        initAndroidHostBridge: initAndroidHostBridgeMock,
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-action-menu.js'), () => ({
        openActionMenu: openActionMenuMock,
    }));
    await jest.unstable_mockModule(pub('scripts/personas.js'), () => ({
        getPersonaActiveAppendixIds: getPersonaActiveAppendixIdsMock,
        getPersonaAppendixList: getPersonaAppendixListMock,
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/touch-focus.js'), () => ({
        avoidsAutoTextFocus: avoidsAutoTextFocusMock,
        focusForTyping: focusForTypingMock,
    }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, idx) => out + part + (values[idx] ?? ''), ''),
        translate: value => String(value ?? ''),
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({
        openDialog: jest.fn(),
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-home-state.js'), () => ({
        HOME_STATE_CHANGED_EVENT: 'sb:home-state-changed',
        isHomeActive: () => false,
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-motion.js'), () => ({
        MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.22, 1, 0.36, 1)',
        MOTION_EASE_OUT_QUAD: 'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
        MOTION_FAST: 150,
        MOTION_SLOW: 280,
        animateIn: jest.fn(),
        originFrom: jest.fn(() => '50% 50%'),
        play: jest.fn(),
        stopMotion: jest.fn(),
    }));

    ({
        createComposerControlPlacementController,
        createBottomChatBarController,
    } = await import('../../../public/scripts/sillybunny-mobile-bottom-bar.js'));
});

function createElement(tagName, { id = '', className = '', text = '', html = '', attrs = {} } = {}) {
    const el = document.createElement(tagName);
    if (id) el.id = id;
    if (className) el.className = className;
    if (text) el.textContent = text;
    if (html) el.innerHTML = html;
    for (const [key, value] of Object.entries(attrs)) {
        if (value !== undefined && value !== null) {
            el.setAttribute(key, String(value));
        }
    }
    return el;
}

describe('createComposerControlPlacementController', () => {
    let originalRaf;

    beforeEach(() => {
        document.body.innerHTML = '';
        originalRaf = window.requestAnimationFrame;
        window.requestAnimationFrame = cb => {
            cb();
            return 1;
        };
    });

    afterEach(() => {
        window.requestAnimationFrame = originalRaf;
    });

    test('orders native buttons and relocates third-party right-rail buttons on mobile only', () => {
        document.body.innerHTML = `
            <div id="leftSendForm">
                <button id="extensionsMenuButton" type="button"></button>
                <button id="options_button" type="button"></button>
            </div>
            <div id="rightSendForm">
                <button id="send_but" type="button"></button>
                <button id="qig-input-btn" type="button"></button>
                <button id="third-party-ext-btn" type="button"></button>
            </div>
        `;
        let mobile = true;
        const controller = createComposerControlPlacementController({
            isMobileViewport: () => mobile,
        });

        controller.place();

        const leftIds = [...document.getElementById('leftSendForm').children].map(el => el.id);
        const rightIds = [...document.getElementById('rightSendForm').children].map(el => el.id);
        expect(leftIds).toEqual(['options_button', 'extensionsMenuButton', 'third-party-ext-btn']);
        expect(rightIds).toEqual(['qig-input-btn', 'send_but']);
        expect(document.getElementById('third-party-ext-btn').getAttribute('data-sb-composer-adopted')).toBe('right');

        mobile = false;
        controller.place();
        expect([...document.getElementById('leftSendForm').children].map(el => el.id)).toEqual(['options_button', 'extensionsMenuButton']);
        expect([...document.getElementById('rightSendForm').children].map(el => el.id)).toEqual(['qig-input-btn', 'send_but', 'third-party-ext-btn']);
        expect(document.getElementById('third-party-ext-btn').hasAttribute('data-sb-composer-adopted')).toBe(false);

        controller.dispose();
    });

    test('bind() watches #rightSendForm for late third-party buttons', async () => {
        document.body.innerHTML = `
            <div id="leftSendForm"><button id="options_button" type="button"></button><button id="extensionsMenuButton" type="button"></button></div>
            <div id="rightSendForm"><button id="send_but" type="button"></button></div>
        `;
        const controller = createComposerControlPlacementController({
            isMobileViewport: () => true,
        });

        controller.bind();
        const lateButton = document.createElement('button');
        lateButton.id = 'late-third-party-btn';
        document.getElementById('rightSendForm').appendChild(lateButton);
        await Promise.resolve();

        expect(lateButton.parentElement.id).toBe('leftSendForm');
        expect(lateButton.getAttribute('data-sb-composer-adopted')).toBe('right');
        controller.dispose();
    });
});

describe('createBottomChatBarController', () => {
    let originalRaf;
    let originalResizeObserver;
    let originalMutationObserver;
    let originalGetComputedStyle;
    let activeControllers;

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="sb-bottom-chat-bar"></div>
            <button id="option_toggle_bottom_bar" type="button"><i></i><span></span></button>
            <input type="checkbox" data-sb-bottom-bar-visible-input>
        `;
        document.documentElement.removeAttribute('data-sb-mobile-ui-mode');
        document.documentElement.style.cssText = '';
        activeControllers = [];
        openActionMenuMock.mockClear();
        getPersonaActiveAppendixIdsMock.mockReturnValue([]);
        getPersonaAppendixListMock.mockReturnValue([]);
        avoidsAutoTextFocusMock.mockReturnValue(false);
        focusForTypingMock.mockReturnValue(false);
        originalRaf = window.requestAnimationFrame;
        originalResizeObserver = global.ResizeObserver;
        originalMutationObserver = global.MutationObserver;
        originalGetComputedStyle = window.getComputedStyle;
    });

    afterEach(() => {
        for (const controller of activeControllers) {
            controller.dispose();
        }
        jest.useRealTimers();
        window.requestAnimationFrame = originalRaf;
        global.ResizeObserver = originalResizeObserver;
        global.MutationObserver = originalMutationObserver;
        window.getComputedStyle = originalGetComputedStyle;
    });

    function createController(overrides = {}) {
        const handleSelectChats = overrides.handleSelectChats ?? jest.fn();
        const scaleState = overrides.scaleState ?? { bottomBarScale: 100, desktopButtonScale: 100, compactMode: false };
        const chatContext = overrides.chatContext ?? {
            context: {},
            chatId: 'chat-1',
            group: null,
            character: { avatar: 'alice.png', name: 'Alice' },
            hasChat: true,
            canBrowseChats: true,
        };
        const controller = createBottomChatBarController({
            createElement,
            debounceAction: fn => fn,
            isMobileViewport: () => false,
            safeSetItem: jest.fn(),
            storageKeys: {
                bottomChatSecondaryOpen: 'sb-bottom-chat-secondary-open',
                bottomChatBarVisible: 'sb-bottom-chat-bar-visible',
            },
            initialSecondaryOpen: true,
            initialVisible: true,
            getFitScaleState: () => scaleState,
            getChatSearchQuery: () => '',
            setChatSearchQuery: jest.fn(),
            setButtonDisabled: (button, disabled) => {
                if (button instanceof HTMLElement) {
                    button.toggleAttribute('disabled', Boolean(disabled));
                    button.classList.toggle('is-disabled', Boolean(disabled));
                }
            },
            setButtonPressed: (button, pressed) => {
                if (button instanceof HTMLElement) {
                    button.classList.toggle('is-active', Boolean(pressed));
                    button.setAttribute('aria-pressed', String(Boolean(pressed)));
                }
            },
            getSillyTavernContext: () => ({
                powerUserSettings: { personas: { 'hero.png': 'Hero' } },
                userAvatar: 'hero.png',
                name1: 'You',
                getThumbnailUrl: (type, file) => `/thumb/${type}/${file}`,
                eventSource: { on: jest.fn() },
                eventTypes: { APP_READY: 'app_ready', CHAT_CHANGED: 'chat_changed' },
            }),
            getChatUiContext: () => chatContext,
            loadChatFilesForContext: jest.fn(async () => ({ ok: true, files: [] })),
            isChatFilesCacheStale: () => false,
            invalidateChatFilesCache: jest.fn(),
            bindChatFilesCacheInvalidation: jest.fn(),
            handleChatListWindowReturn: jest.fn(),
            describeChatName: name => name,
            formatChatSelectorLabel: name => name,
            openChatById: jest.fn(async () => {}),
            scrollCurrentChatToTop: jest.fn(),
            scrollCurrentChatToBottom: jest.fn(),
            handleChatManagerClick: jest.fn(),
            handleNewChat: jest.fn(),
            handleSelectChats,
            handleAutoNameChat: jest.fn(async () => {}),
            handleRenameChat: jest.fn(async () => {}),
            handleDeleteChat: jest.fn(async () => {}),
            togglePersonaPicker: jest.fn(),
            dismissPersonaPicker: jest.fn(),
            cancelPendingPersonaPickerLoad: jest.fn(),
            refreshPersonaPicker: jest.fn(),
            ...overrides,
        });
        activeControllers.push(controller);
        return controller;
    }

    test('observes only data-sb-mobile-ui-mode, caches thresholds across warm resizes, and invalidates on every cache-key input', () => {
        const observedFilters = [];
        const resizeObservers = [];
        global.ResizeObserver = class FakeResizeObserver {
            constructor(callback) {
                this.callback = callback;
                this.targets = new Set();
                resizeObservers.push(this);
            }
            observe(target) {
                this.targets.add(target);
            }
            disconnect() {}
        };
        global.MutationObserver = class FakeMutationObserver {
            observe(_target, options) {
                observedFilters.push(options.attributeFilter);
            }
            disconnect() {}
        };
        window.requestAnimationFrame = cb => {
            cb();
            return 0;
        };

        const scaleState = { bottomBarScale: 100, desktopButtonScale: 100, compactMode: false };
        const controller = createController({ scaleState });
        const bar = document.getElementById('sb-bottom-chat-bar');

        let barWidth = 430;
        let scrollWidthReads = 0;
        let rectReads = 0;
        let styleReads = 0;
        let buttonWidth = 30;

        Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => barWidth });
        Object.defineProperty(bar, 'scrollWidth', {
            configurable: true,
            get: () => {
                scrollWidthReads += 1;
                return 999;
            },
        });

        window.getComputedStyle = el => {
            styleReads += 1;
            if (el === bar) {
                return { columnGap: '4px', paddingInlineStart: '8px', paddingInlineEnd: '8px' };
            }
            if (el.classList?.contains('sb-bottom-chat-nav-actions')) {
                return { columnGap: '2px', paddingInlineEnd: '4px', borderInlineEndWidth: '1px' };
            }
            if (el.id === 'sb-bottom-chat-search-field') {
                return { minWidth: '140px' };
            }
            return { minWidth: '160px' };
        };

        controller.build();
        const barState = controller.getState();
        barState.personaBubble.getBoundingClientRect = () => {
            rectReads += 1;
            return { width: 32 };
        };
        const foldableButtons = [...document.querySelectorAll('.sb-bottom-chat-nav-actions > .sb-bottom-chat-btn, .sb-bottom-chat-management-actions > .sb-bottom-chat-btn')];
        for (const button of foldableButtons) {
            button.getBoundingClientRect = () => {
                rectReads += 1;
                return { width: buttonWidth };
            };
            Object.defineProperty(button, 'offsetWidth', { configurable: true, get: () => buttonWidth });
        }

        barState.widthCache = null;
        rectReads = 0;
        styleReads = 0;
        scrollWidthReads = 0;
        controller.fit();

        expect(observedFilters).toEqual([['data-sb-mobile-ui-mode']]);
        expect(scrollWidthReads).toBe(0);
        expect(bar.classList.contains('sb-bottom-chat-search-folded')).toBe(true);
        expect(barState.overflowButton.hidden).toBe(false);
        const keptOnNarrow = foldableButtons.filter(b => !b.hidden).length;
        expect(keptOnNarrow).toBeGreaterThan(0);
        expect(keptOnNarrow).toBeLessThan(foldableButtons.length);

        const readsAfterCold = rectReads + styleReads;
        expect(readsAfterCold).toBeGreaterThan(0);

        barWidth = 900;
        controller.fit();
        expect(rectReads + styleReads).toBe(readsAfterCold);
        expect(bar.classList.contains('sb-bottom-chat-search-folded')).toBe(false);
        expect(barState.overflowButton.hidden).toBe(true);
        expect(foldableButtons.every(b => !b.hidden)).toBe(true);

        barWidth = 430;
        controller.fit();
        expect(rectReads + styleReads).toBe(readsAfterCold);
        expect(foldableButtons.filter(b => !b.hidden).length).toBe(keptOnNarrow);

        const expectRemeasureAfter = mutate => {
            const before = rectReads + styleReads;
            mutate();
            controller.fit();
            expect(rectReads + styleReads).toBeGreaterThan(before);
        };
        expectRemeasureAfter(() => document.documentElement.style.setProperty('--fontScale', '1.4'));
        expectRemeasureAfter(() => document.documentElement.style.setProperty('--mainFontSize', '18px'));
        expectRemeasureAfter(() => { scaleState.bottomBarScale = 120; });
        expectRemeasureAfter(() => { scaleState.desktopButtonScale = 110; });
        expectRemeasureAfter(() => { scaleState.compactMode = true; });
        expectRemeasureAfter(() => { barState.searchOpen = true; });
        expectRemeasureAfter(() => {
            const extraButton = document.createElement('button');
            extraButton.type = 'button';
            extraButton.className = 'sb-bottom-chat-btn';
            extraButton.getBoundingClientRect = () => {
                rectReads += 1;
                return { width: buttonWidth, height: 32 };
            };
            bar.querySelector('.sb-bottom-chat-management-actions').append(extraButton);
        });
        bar.querySelector('.sb-bottom-chat-management-actions').lastElementChild.remove();

        const buttonObserver = resizeObservers.find(obs => foldableButtons.every(b => obs.targets.has(b)));
        expect(buttonObserver).toBeDefined();
        const entriesFor = buttons => buttons.map(button => ({
            target: button,
            borderBoxSize: [{ inlineSize: button.hidden ? 0 : buttonWidth }],
        }));

        barState.searchOpen = false;
        controller.fit();
        const visibleBeforeWiden = foldableButtons.filter(b => !b.hidden).length;
        const scheduleFitSpy = jest.fn();
        barState.scheduleFit = scheduleFitSpy;

        buttonObserver.callback(entriesFor(foldableButtons));
        buttonObserver.callback(entriesFor(foldableButtons));
        expect(barState.widthCache).not.toBeNull();
        expect(scheduleFitSpy).not.toHaveBeenCalled();

        buttonWidth = 44;
        buttonObserver.callback(entriesFor(foldableButtons.filter(b => !b.hidden)));
        expect(barState.widthCache).toBeNull();
        expect(scheduleFitSpy).toHaveBeenCalledTimes(1);

        controller.fit();
        expect(foldableButtons.filter(b => !b.hidden).length).toBeLessThan(visibleBeforeWiden);
    });

    test('writeOptions skips unchanged writes and refreshSelect does not retry on valid empty list', async () => {
        jest.useFakeTimers();
        const loadChatFilesForContext = jest.fn(async () => ({ ok: true, files: [] }));
        const controller = createController({ loadChatFilesForContext });
        controller.build();

        const select = controller.getState().chatSelect;
        controller.writeOptions(select, [{ value: 'a', label: 'Chat A', selected: true }]);
        const firstOption = select.options[0];
        controller.writeOptions(select, [{ value: 'a', label: 'Chat A', selected: true }]);
        expect(select.options[0]).toBe(firstOption);

        loadChatFilesForContext.mockClear();
        window.clearTimeout(controller.getState().refreshTimer);
        controller.getState().refreshTimer = 0;
        await controller.refreshSelect();
        expect(loadChatFilesForContext).toHaveBeenCalledTimes(1);
        expect(controller.getState().refreshAttempts).toBe(0);
        expect(controller.getState().refreshTimer).toBe(0);

        loadChatFilesForContext.mockResolvedValueOnce({ ok: false, files: [] });
        await controller.refreshSelect();
        expect(controller.getState().refreshAttempts).toBe(1);
        expect(controller.getState().refreshTimer).not.toBe(0);
    });

    test('the button that selects chats opens Chat History in Selection Mode, named Select Chats, with no Mass Delete Chats', () => {
        const handleSelectChats = jest.fn();
        const controller = createController({ handleSelectChats });
        controller.build();
        const state = controller.getState();

        expect(state.selectChatsButton.getAttribute('title')).toBe('Select Chats');
        expect(state.selectChatsButton.getAttribute('aria-label')).toBe('Select Chats');
        expect(document.querySelector('[title="Mass Delete Chats"]')).toBeNull();
        state.selectChatsButton.click();
        expect(handleSelectChats).toHaveBeenCalledTimes(1);
    });

    test('setVisible, search/secondary state, persona bubble appendices, and overflow menu work end-to-end', () => {
        const safeSetItem = jest.fn();
        const dismissPersonaPicker = jest.fn();
        getPersonaActiveAppendixIdsMock.mockReturnValue(['note-1']);
        getPersonaAppendixListMock.mockReturnValue([
            { id: 'note-1', name: 'Lore' },
            { id: 'note-2', name: 'Unused' },
        ]);

        const controller = createController({ safeSetItem, dismissPersonaPicker });
        controller.build();

        const bar = document.getElementById('sb-bottom-chat-bar');
        const checkbox = document.querySelector('[data-sb-bottom-bar-visible-input]');
        const toggleLabel = document.querySelector('#option_toggle_bottom_bar span');
        const state = controller.getState();

        expect(state.personaBubble.getAttribute('title')).toBe('Persona: Hero + Lore');
        expect(state.personaBubble.style.backgroundImage).toContain('/thumb/persona/hero.png');

        controller.setVisible(false);
        expect(bar.classList.contains('displayNone')).toBe(true);
        expect(checkbox.checked).toBe(false);
        expect(toggleLabel.textContent).toBe('Show Bottom Bar');
        expect(dismissPersonaPicker).toHaveBeenCalledTimes(1);
        expect(safeSetItem).toHaveBeenCalledWith('sb-bottom-chat-bar-visible', 'false');

        controller.setSecondaryOpen(false);
        expect(bar.classList.contains('sb-bottom-chat-secondary-collapsed')).toBe(true);
        expect(state.searchOpen).toBe(false);

        controller.setSearchOpen(true);
        expect(state.secondaryOpen).toBe(true);
        expect(bar.classList.contains('sb-bottom-chat-search-open')).toBe(true);
        expect(state.searchToggleButton.getAttribute('aria-pressed')).toBe('true');

        const allButtons = [...document.querySelectorAll('.sb-bottom-chat-nav-actions > .sb-bottom-chat-btn, .sb-bottom-chat-management-actions > .sb-bottom-chat-btn')];
        const deleteBtn = allButtons.at(-1);
        deleteBtn.hidden = true;
        state.overflowButton.hidden = false;
        state.overflowButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));

        expect(openActionMenuMock).toHaveBeenCalledTimes(1);
        const menuConfig = openActionMenuMock.mock.calls[0][0];
        expect(menuConfig.keyboard).toBe(true);
        expect(menuConfig.sections[0].items).toHaveLength(1);
        expect(menuConfig.sections[0].items[0].danger).toBe(true);
    });

    test('dispose detaches window, document, eventSource, and toggle listeners and cancels queued rAFs', () => {
        const listeners = new Map();
        const eventSource = {
            on: jest.fn((event, fn) => {
                const set = listeners.get(event) ?? new Set();
                set.add(fn);
                listeners.set(event, set);
            }),
            removeListener: jest.fn((event, fn) => {
                listeners.get(event)?.delete(fn);
            }),
            emit(event) {
                for (const fn of [...(listeners.get(event) ?? [])]) fn();
            },
        };
        const invalidateChatFilesCache = jest.fn();
        const cancelPendingPersonaPickerLoad = jest.fn();
        const refreshPersonaPicker = jest.fn();
        const safeSetItem = jest.fn();
        const controller = createController({
            invalidateChatFilesCache,
            cancelPendingPersonaPickerLoad,
            refreshPersonaPicker,
            safeSetItem,
            getSillyTavernContext: () => ({
                powerUserSettings: { personas: { 'hero.png': 'Hero' } },
                userAvatar: 'hero.png',
                name1: 'You',
                getThumbnailUrl: (type, file) => `/thumb/${type}/${file}`,
                eventSource,
                eventTypes: { APP_READY: 'app_ready', CHAT_CHANGED: 'chat_changed', PERSONA_CHANGED: 'persona_changed' },
            }),
        });
        controller.build();
        controller.getState().widthCache = { key: 'cached' };
        window.clearTimeout(controller.getState().refreshTimer);
        controller.getState().refreshTimer = 0;

        window.dispatchEvent(new CustomEvent('sb:chat-list-mutated'));
        expect(invalidateChatFilesCache).toHaveBeenCalledTimes(1);

        const toggleOption = document.getElementById('option_toggle_bottom_bar');
        expect(toggleOption.dataset.sbBound).toBe('true');

        controller.dispose();
        expect(controller.getState().windowBindingsAttached).toBe(false);
        expect(controller.getState().outsideClickBound).toBe(false);
        expect(controller.getState().boundEventSource).toBeNull();
        expect(controller.getState().scheduleFit).toBeNull();
        expect(controller.getState().widthCache).toBeNull();
        expect(toggleOption.dataset.sbBound).toBeUndefined();

        refreshPersonaPicker.mockClear();
        safeSetItem.mockClear();
        window.dispatchEvent(new CustomEvent('sb:chat-list-mutated'));
        eventSource.emit('chat_changed');
        eventSource.emit('persona_changed');
        toggleOption.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(invalidateChatFilesCache).toHaveBeenCalledTimes(1);
        expect(controller.getState().refreshTimer).toBe(0);
        expect(refreshPersonaPicker).not.toHaveBeenCalled();
        expect(safeSetItem).not.toHaveBeenCalled();

        const secondSafeSetItem = jest.fn();
        const second = createController({ safeSetItem: secondSafeSetItem });
        second.build();
        toggleOption.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(secondSafeSetItem).toHaveBeenCalledWith('sb-bottom-chat-bar-visible', 'false');
        second.dispose();

        const cancelSpy = jest.spyOn(window, 'cancelAnimationFrame');
        const originalRaf = window.requestAnimationFrame;
        let queuedCallback = null;
        window.requestAnimationFrame = cb => {
            queuedCallback = cb;
            return 42;
        };
        try {
            const placement = createComposerControlPlacementController({ isMobileViewport: () => false });
            placement.queue();
            placement.dispose();
            expect(cancelSpy).toHaveBeenCalledWith(42);
            expect(queuedCallback).toBeInstanceOf(Function);
        } finally {
            cancelSpy.mockRestore();
            window.requestAnimationFrame = originalRaf;
        }
    });

    test('coalesced persona bubble rAF preserves refreshPersonaPicker across window resize and in-flight refreshSelect respects dispose', async () => {
        const listeners = new Map();
        const eventSource = {
            on: jest.fn((event, fn) => {
                const set = listeners.get(event) ?? new Set();
                set.add(fn);
                listeners.set(event, set);
            }),
            removeListener: jest.fn((event, fn) => {
                listeners.get(event)?.delete(fn);
            }),
            emit(event) {
                for (const fn of [...(listeners.get(event) ?? [])]) fn();
            },
        };
        const refreshPersonaPicker = jest.fn();
        const rafCallbacks = new Map();
        let nextFrameId = 1;
        window.requestAnimationFrame = cb => {
            const id = nextFrameId++;
            rafCallbacks.set(id, cb);
            return id;
        };
        const cancelSpy = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
            rafCallbacks.delete(id);
        });
        try {
            let resolveLoad;
            const loadChatFilesForContext = jest.fn(() => new Promise(resolve => { resolveLoad = resolve; }));
            const controller = createController({
                refreshPersonaPicker,
                loadChatFilesForContext,
                getSillyTavernContext: () => ({
                    powerUserSettings: { personas: { 'hero.png': 'Hero' } },
                    userAvatar: 'hero.png',
                    name1: 'You',
                    getThumbnailUrl: (type, file) => `/thumb/${type}/${file}`,
                    eventSource,
                    eventTypes: { APP_READY: 'app_ready', CHAT_CHANGED: 'chat_changed', PERSONA_CHANGED: 'persona_changed' },
                }),
            });
            controller.build();
            rafCallbacks.clear();
            refreshPersonaPicker.mockClear();

            eventSource.emit('persona_changed');
            window.dispatchEvent(new Event('resize'));
            for (const cb of [...rafCallbacks.values()]) cb();
            expect(refreshPersonaPicker).toHaveBeenCalledTimes(1);

            const pendingRefresh = controller.refreshSelect();
            const initialOptionValues = [...controller.getState().chatSelect.options].map(option => option.value);
            controller.dispose();
            resolveLoad({ ok: false, files: [] });
            await pendingRefresh;

            expect(controller.getState().refreshTimer).toBe(0);
            expect(controller.getState().refreshAttempts).toBe(0);
            expect([...controller.getState().chatSelect.options].map(option => option.value)).toEqual(initialOptionValues);
        } finally {
            cancelSpy.mockRestore();
        }
    });
});
