/**
 * @jest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const mockExtensionSettings = {};
const mockSaveSettingsDebounced = jest.fn();
const mockAccountStorage = new Map();
const mockLoadListEditorStyles = jest.fn(async () => {});

await jest.unstable_mockModule('../../public/scripts/extensions.js', () => ({
    extension_settings: mockExtensionSettings,
}));
await jest.unstable_mockModule('../../public/script.js', () => ({
    saveSettingsDebounced: mockSaveSettingsDebounced,
}));
await jest.unstable_mockModule('../../public/scripts/util/AccountStorage.js', () => ({
    accountStorage: {
        getItem: key => mockAccountStorage.get(key) ?? null,
        setItem: (key, value) => mockAccountStorage.set(key, String(value)),
    },
}));
await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ''), ''),
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-splash-setting.js', () => ({
    createSplashCharacterRow: jest.fn(() => {
        const row = document.createElement('div');
        row.id = 'sb-splash-character-row';
        return { row };
    }),
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-editor/rows.js', () => ({
    createEntryRow: jest.fn(({ input, onInput }) => {
        const row = document.createElement('div');
        input.addEventListener('input', () => onInput?.(input.value));
        row.append(input);
        return row;
    }),
    createSwitchRow: jest.fn(({ id, input: providedInput, onChange }) => {
        const row = document.createElement('div');
        const control = providedInput ?? document.createElement('input');
        control.type = 'checkbox';
        if (id) control.id = id;
        control.addEventListener('change', () => onChange?.(control.checked));
        row.append(control);
        return { row, control };
    }),
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-editor/select-row.js', () => ({
    createSelectRow: jest.fn(({ select }) => {
        const row = document.createElement('div');
        row.append(select);
        return row;
    }),
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-editor/list-shell.js', () => ({
    loadListEditorStyles: mockLoadListEditorStyles,
}));

const { createInterfaceSettingsUiController } = await import('../../public/scripts/sillybunny-tabs/interface-settings-ui.js');
const { SB_USER_SETTINGS_CONTAINER_IDS } = await import('../../public/scripts/sillybunny-settings-content.js');

function createElement(tag, { id = '', className = '', text = '', attrs = {} } = {}) {
    const el = document.createElement(tag);
    if (id) el.id = id;
    if (className) el.className = className;
    if (text) el.textContent = text;
    for (const [key, value] of Object.entries(attrs)) {
        el.setAttribute(key, value);
    }
    return el;
}

function createHarness() {
    const prefs = {
        surfaceTransparency: 20,
        bottomBarScale: 100,
        desktopButtonScale: 105,
        mobileButtonScale: 95,
        topbarLabelDesktopParts: ['character', 'custom'],
        topbarLabelCustomText: 'Hello',
        compactMode: true,
        pullToReload: false,
        bottomChatBarVisible: true,
        topbarIconsOnlyDesktop: false,
    };

    const messageStyleSelect = document.createElement('select');
    let currentMessageStyle = 'default';

    const appearanceModule = {
        createAppearanceGroup: ({ id, elementId }) => {
            const section = document.createElement('section');
            if (elementId) section.id = elementId;
            section.dataset.sbCategory = id;
            const group = document.createElement('div');
            section.append(group);
            return {
                section,
                group,
                append: (...nodes) => group.append(...nodes.map(node => (node instanceof Node ? node : node.row))),
            };
        },
        createSliderModeRow: () => {
            const row = document.createElement('div');
            row.id = 'sb-slider-mode';
            return row;
        },
    };

    const callbacks = {
        safeSetItem: jest.fn(),
        updateShortcutButton: jest.fn(),
        setSurfaceTransparency: jest.fn(v => { prefs.surfaceTransparency = Number(v); }),
        setBottomBarScale: jest.fn(v => { prefs.bottomBarScale = Number(v); }),
        setDesktopButtonScale: jest.fn(v => { prefs.desktopButtonScale = Number(v); }),
        setMobileButtonScale: jest.fn(v => { prefs.mobileButtonScale = Number(v); }),
        setTopbarLabelPart: jest.fn(),
        setTopbarCustomText: jest.fn(v => { prefs.topbarLabelCustomText = v; }),
        setCompactMode: jest.fn(v => { prefs.compactMode = v; }),
        setPullToReload: jest.fn(v => { prefs.pullToReload = v; }),
        setBottomChatBarVisible: jest.fn(v => { prefs.bottomChatBarVisible = v; }),
        setTopbarIconsOnly: jest.fn((_scope, v) => { prefs.topbarIconsOnlyDesktop = v; }),
        setContentClamp: jest.fn(),
        syncContentClampInput: jest.fn(),
    };

    const controller = createInterfaceSettingsUiController({
        createElement,
        getAppearanceModule: () => appearanceModule,
        getSplashPreferences: () => ({}),
        getMessageStyleSelect: () => messageStyleSelect,
        getCurrentMessageStyle: () => currentMessageStyle,
        getPreferencesSnapshot: () => ({ ...prefs }),
        constants: {
            surfaceTransparency: { min: 0, max: 100, step: 5 },
            topbarScale: { min: 80, max: 130, step: 5 },
            topbarLabelParts: [
                { id: 'character', label: 'Character', description: 'Show name' },
                { id: 'custom', label: 'Custom', description: 'Show custom text' },
            ],
            topbarLabelCustomTextMaxLength: 40,
            shortcutSlots: ['left'],
            shortcutTargets: [
                { value: 'none', label: 'None' },
                { value: 'search', label: 'Search' },
            ],
            shortcutLabels: { left: 'Left Slot' },
            shortcutStorageKeys: { left: 'sb-shortcut-left' },
        },
        formatSurfaceTransparency: v => `${v}%`,
        formatTopbarScale: v => `${v}%`,
        normalizeTopbarLabelPart: v => String(v ?? ''),
        getShortcutTarget: () => 'none',
        isCharactersPinStored: () => mockAccountStorage.get('NavLockOn') === 'true',
        ...callbacks,
    });

    document.body.innerHTML = `
        <div id="UI-presets-block">
            <label class="checkbox_label"><input id="enableZenSliders" type="checkbox"></label>
            <label class="checkbox_label"><input id="enableLabMode" type="checkbox"></label>
        </div>
        <div id="${SB_USER_SETTINGS_CONTAINER_IDS.interface}"></div>
        <input id="rm_button_panel_pin" type="checkbox">
        <button data-sb-message-style="default"></button>
        <button data-sb-message-style="bubbles"></button>
    `;

    return {
        controller,
        prefs,
        callbacks,
        messageStyleSelect,
        setCurrentMessageStyle: value => { currentMessageStyle = value; },
    };
}

describe('sillybunny-tabs/interface-settings-ui', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        for (const key of Object.keys(mockExtensionSettings)) delete mockExtensionSettings[key];
        mockSaveSettingsDebounced.mockClear();
        mockAccountStorage.clear();
        mockLoadListEditorStyles.mockClear();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('injects theme card, retires upstream slider checkboxes, and syncs all controls', () => {
        const { controller, prefs, callbacks, setCurrentMessageStyle } = createHarness();

        controller.injectThemePicker();

        expect(document.getElementById('sb-theme-card')).not.toBeNull();
        expect(document.getElementById('sb-slider-mode')).not.toBeNull();
        expect(document.getElementById('enableZenSliders').closest('.checkbox_label').hidden).toBe(true);
        expect(document.getElementById('enableLabMode').closest('.checkbox_label').dataset.sbEmptiedByOrder).toBe('true');

        expect(document.getElementById('sb-surface-transparency-input').value).toBe('20');
        expect(document.getElementById('sb-surface-transparency-value').textContent).toBe('20%');
        expect(document.getElementById('sb-bottom-bar-scale-value').textContent).toBe('100%');
        expect(document.getElementById('sb-desktop-button-scale-value').textContent).toBe('105%');
        expect(document.getElementById('sb-mobile-button-scale-value').textContent).toBe('95%');
        expect(document.getElementById('sb-compact-mode-input').checked).toBe(true);
        expect(document.getElementById('sb-pull-to-reload-input').checked).toBe(false);
        expect(document.getElementById('sb-desktop-bottom-bar-visible-input').checked).toBe(true);
        expect(document.getElementById('sb-desktop-gg-bar-visible-input').checked).toBe(true);
        expect(document.getElementById('sb-topbar-custom-text-input').value).toBe('Hello');
        expect(callbacks.syncContentClampInput).toHaveBeenCalled();

        // Re-injection refreshes values without duplicating the theme card.
        prefs.compactMode = false;
        setCurrentMessageStyle('bubbles');
        controller.injectThemePicker();
        expect(document.querySelectorAll('#sb-theme-card')).toHaveLength(1);
        expect(document.getElementById('sb-compact-mode-input').checked).toBe(false);
        expect(document.querySelector('[data-sb-message-style="bubbles"]').getAttribute('aria-pressed')).toBe('true');
        expect(document.querySelector('[data-sb-message-style="default"]').getAttribute('aria-pressed')).toBe('false');
    });

    test('wires slider range/number inputs, shortcuts, switches, guided generations, and characters pin', () => {
        const { controller, callbacks } = createHarness();
        const ggEvents = [];
        const onGg = () => ggEvents.push(true);
        document.addEventListener('sb:guided-generations-settings-changed', onGg);

        try {
            controller.injectThemePicker();

            const range = document.getElementById('sb-surface-transparency-input');
            const counter = document.querySelector('[data-sb-theme-slider-counter="sb-surface-transparency-input"]');
            range.value = '45';
            range.dispatchEvent(new Event('input'));
            expect(counter.value).toBe('45');
            expect(callbacks.setSurfaceTransparency).toHaveBeenCalledWith('45');

            counter.value = '60';
            counter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            expect(range.value).toBe('60');
            expect(callbacks.setSurfaceTransparency).toHaveBeenLastCalledWith('60');

            // Invalid counter resets back to the range value.
            counter.value = '';
            counter.dispatchEvent(new Event('change'));
            expect(counter.value).toBe('60');

            const shortcutSelect = document.getElementById('sb-shortcut-left-select');
            shortcutSelect.value = 'search';
            shortcutSelect.dispatchEvent(new Event('change'));
            expect(callbacks.safeSetItem).toHaveBeenCalledWith('sb-shortcut-left', 'search');
            expect(callbacks.updateShortcutButton).toHaveBeenCalledWith('left');

            const ggSwitch = document.getElementById('sb-desktop-gg-bar-visible-input');
            ggSwitch.checked = false;
            ggSwitch.dispatchEvent(new Event('change'));
            expect(mockExtensionSettings['guided-generations'].showActionButtonContainer).toBe(false);
            expect(mockSaveSettingsDebounced).toHaveBeenCalledTimes(1);
            expect(ggEvents).toHaveLength(1);

            const pinSwitch = document.getElementById('sb-desktop-pin-characters-input');
            const upstreamPin = document.getElementById('rm_button_panel_pin');
            pinSwitch.checked = true;
            pinSwitch.dispatchEvent(new Event('change'));
            expect(upstreamPin.checked).toBe(true);
            expect(mockAccountStorage.get('NavLockOn')).toBe('true');

            const customText = document.getElementById('sb-topbar-custom-text-input');
            customText.value = 'World';
            customText.dispatchEvent(new Event('input'));
            expect(callbacks.setTopbarCustomText).toHaveBeenCalledWith('World');
        } finally {
            document.removeEventListener('sb:guided-generations-settings-changed', onGg);
        }
    });
});
