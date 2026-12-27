import { extension_settings } from '../extensions.js';
import { t } from '../i18n.js';
import { createEntryRow, createSwitchRow } from '../sillybunny-editor/rows.js';
import { createSelectRow } from '../sillybunny-editor/select-row.js';
import { SB_USER_SETTINGS_CONTAINER_IDS } from '../sillybunny-settings-content.js';
import { createSplashCharacterRow } from '../sillybunny-splash-setting.js';
import { accountStorage } from '../util/AccountStorage.js';
import { saveSettingsDebounced } from '../../script.js';

export function createInterfaceSettingsUiController({
    createElement,
    getAppearanceModule,
    getSplashPreferences,
    getMessageStyleSelect,
    getCurrentMessageStyle,
    getPreferencesSnapshot,
    constants,
    formatSurfaceTransparency,
    formatTopbarScale,
    normalizeTopbarLabelPart,
    getShortcutTarget,
    safeSetItem,
    updateShortcutButton,
    setSurfaceTransparency,
    setBottomBarScale,
    setDesktopButtonScale,
    setMobileButtonScale,
    setTopbarLabelPart,
    setTopbarCustomText,
    setCompactMode,
    setPullToReload,
    setBottomChatBarVisible,
    setTopbarIconsOnly,
    setContentClamp,
    syncContentClampInput,
    isCharactersPinStored,
}) {
    function createThemeSliderGroup({ title, valueId, inputId, value, min, max, step, ariaLabel, caption, onInput, className = '' }) {
        const sliderGroup = createElement('div', { className: `ds-row ds-row-slider ${className}`.trim() });
        const sliderHeader = createElement('div', { className: 'ds-row-text' });
        const sliderTitle = createElement('label', { className: 'ds-row-label', text: title, attrs: { for: inputId } });
        const sliderValue = createElement('span', { id: valueId, className: 'sb-theme-slider-value' });
        const suffix = createElement('div', { className: 'ds-row-suffix' });
        const sliderInput = createElement('input', {
            id: inputId,
            className: 'sb-theme-slider-input',
            attrs: {
                type: 'range',
                min: String(min),
                max: String(max),
                step: String(step),
                value: String(value),
                'aria-label': ariaLabel,
            },
        });
        const sliderCaption = createElement('p', {
            className: 'ds-row-subtitle',
            text: caption,
        });

        const numberInput = createElement('input', {
            className: 'text_pole',
            attrs: { type: 'number', min: String(min), max: String(max), step: String(step), value: String(value), 'aria-label': ariaLabel, 'data-sb-theme-slider-counter': inputId },
        });
        sliderHeader.append(sliderTitle, sliderCaption);
        sliderValue.hidden = true;
        suffix.append(sliderInput, numberInput, sliderValue);
        sliderGroup.append(sliderHeader, suffix);
        sliderInput.addEventListener('input', () => {
            numberInput.value = sliderInput.value;
            onInput(sliderInput.value);
        });
        numberInput.addEventListener('change', () => {
            if (sliderInput.disabled || !numberInput.value || !numberInput.validity.valid) {
                numberInput.value = sliderInput.value;
                return;
            }
            sliderInput.value = numberInput.value;
            numberInput.value = sliderInput.value;
            onInput(sliderInput.value);
        });
        numberInput.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            numberInput.dispatchEvent(new Event('change'));
        });

        return sliderGroup;
    }

    /** One part of the top bar label, as a switch: any mix of parts can be on, at every width. */
    function createTopbarLabelPartRow(part) {
        const input = createElement('input', {
            id: `sb-topbar-label-desktop-${part.id}`,
            attrs: {
                type: 'checkbox',
                'data-sb-topbar-label-part': part.id,
            },
        });
        return createSwitchRow({
            label: part.label,
            subtitle: part.description,
            field: `topbar-label-${part.id}`,
            input,
            onChange: isChecked => setTopbarLabelPart(part.id, isChecked),
        });
    }

    function createShortcutSettingsGroup() {
        const rows = [];

        for (const side of constants.shortcutSlots) {
            const select = createElement('select', { id: `sb-shortcut-${side}-select` });
            const currentTarget = getShortcutTarget(side);
            for (const target of constants.shortcutTargets) {
                const option = createElement('option', {
                    attrs: { value: target.value },
                });
                option.textContent = target.label;
                option.selected = target.value === currentTarget;
                select.appendChild(option);
            }

            select.addEventListener('change', () => {
                const key = constants.shortcutStorageKeys[side];
                if (key) {
                    safeSetItem(key, select.value);
                }
                updateShortcutButton(side);
            });

            const shortcutRow = createSelectRow({
                select,
                label: constants.shortcutLabels[side] || side,
                field: `shortcut-${side}`,
                searchLabel: t`Search`,
                emptyText: t`No Results`,
            });
            rows.push(shortcutRow);
        }

        const group = getAppearanceModule().createAppearanceGroup({
            id: 'quick-access-shortcuts',
            elementId: 'sb-quick-access-shortcuts-drawer',
            title: 'Quick Access Shortcuts',
            description: 'Assign a shell tab or universal search to each shortcut button in the top bar. Choose None to hide a button.',
        });
        group.append(...rows);
        // Every Quick Access button carries `sb-desktop-setting`, so the phone bar has none and the group is offered on the desktop page only.
        group.section.classList.add('sb-desktop-setting');
        return group.section;
    }

    /**
     * One switch row of the Interface page. The input keeps the id and the data attribute that the sync code and the specs read.
     * @param {object} options
     * @param {string} options.id
     * @param {string} options.label
     * @param {string} options.subtitle
     * @param {string} options.field
     * @param {string} [options.dataAttribute] Name of a data attribute that is set on the input.
     * @param {string} [options.dataValue]
     * @param {(checked: boolean) => void} options.onChange
     */
    function createInterfaceSwitchRow({ id, label, subtitle, field, dataAttribute, dataValue = '', onChange }) {
        const { row, control } = createSwitchRow({ label, subtitle, field, id, onChange });
        if (dataAttribute) {
            control.setAttribute(dataAttribute, dataValue);
        }
        return row;
    }

    /**
     * A boxed list of the Interface page, with the id that the page's section order names. The order puts it under its heading.
     * @param {string} id
     * @param {HTMLElement[]} rows
     */
    function createInterfaceGroupBody(id, rows) {
        const body = createElement('div', { id, className: 'ds-pref-group sb-settings-category-body' });
        body.append(...rows);
        return body;
    }

    // One switch for the one stored value: `sb-compact-mode` is read and written by `setCompactMode` on every device, so the
    // switch belongs to the page and not to the Desktop or the Mobile group.
    function createCompactModeRow() {
        return createInterfaceSwitchRow({
            id: 'sb-compact-mode-input',
            label: 'Compact Mode',
            subtitle: 'Reduce spacing, controls, and mobile composer height for denser screens',
            field: 'compact-mode',
            dataAttribute: 'data-sb-compact-mode-input',
            onChange: checked => setCompactMode(checked),
        });
    }

    // One switch for the one stored value, `sb-pull-to-reload`, in the Mobile group that the phone layout shows.
    function createPullToReloadRow() {
        return createInterfaceSwitchRow({
            id: 'sb-pull-to-reload-input',
            label: t`Pull to Reload`,
            subtitle: t`Enables pull from top to reload functionality on mobile devices`,
            field: 'pull-to-reload',
            dataAttribute: 'data-sb-pull-to-reload-input',
            onChange: checked => setPullToReload(checked),
        });
    }

    // One switch for the one stored value: `sb-bottom-chat-bar-visible` is read and written by `setBottomChatBarVisible` on every
    // device. The id keeps its `desktop` segment because specs and the settings inventory name it.
    function createBottomChatBarRow() {
        return createInterfaceSwitchRow({
            id: 'sb-desktop-bottom-bar-visible-input',
            label: 'Show Bottom Chat Bar',
            subtitle: 'Display the bottom bar with the chat switcher, persona picker, and chat actions',
            field: 'bottom-bar-visible-desktop',
            dataAttribute: 'data-sb-bottom-bar-visible-input',
            dataValue: 'desktop',
            onChange: checked => setBottomChatBarVisible(checked),
        });
    }

    function isGuidedGenerationsBarVisible() {
        return Boolean(extension_settings['guided-generations']?.showActionButtonContainer);
    }

    function setGuidedGenerationsBarVisible(shouldShow) {
        const nextVisible = Boolean(shouldShow);
        extension_settings['guided-generations'] ??= {};
        extension_settings['guided-generations'].showActionButtonContainer = nextVisible;
        saveSettingsDebounced();
        document.dispatchEvent(new CustomEvent('sb:guided-generations-settings-changed'));
    }

    // One switch for the one stored value, `extension_settings['guided-generations'].showActionButtonContainer`.
    function createGuidedGenerationsBarRow() {
        return createInterfaceSwitchRow({
            id: 'sb-desktop-gg-bar-visible-input',
            label: 'Show Guided Generations Bar',
            subtitle: t`Displays Input History and Guided Generations action buttons in the chat composer`,
            field: 'gg-bar-visible-desktop',
            dataAttribute: 'data-sb-gg-bar-visible-input',
            dataValue: 'desktop',
            onChange: checked => setGuidedGenerationsBarVisible(checked),
        });
    }

    // SillyBunny: desktop only. The phone bar never shows labels, so it has no switch for them.
    function createTopbarIconsOnlyRow() {
        return createInterfaceSwitchRow({
            id: 'sb-desktop-topbar-icons-only-input',
            label: 'Icons Only Top Bar',
            subtitle: 'Show only icons in the desktop top bar',
            field: 'topbar-icons-only',
            onChange: checked => setTopbarIconsOnly('desktop', checked),
        });
    }

    function setCharactersPin(enabled) {
        const pin = document.getElementById('rm_button_panel_pin');
        // The pin's own click handler stores NavLockOn and sets the classes that upstream reads.
        if (pin instanceof HTMLInputElement && pin.checked !== enabled) {
            pin.click();
        }
        if (isCharactersPinStored() !== enabled) {
            accountStorage.setItem('NavLockOn', String(enabled));
        }
    }

    // SillyBunny: upstream's pin of the Characters page, as a switch. The page stays open after a chat is picked above the phone layout; the stored value is left alone at 768px and below, where it has no effect.
    function createCharactersPinRow() {
        return createInterfaceSwitchRow({
            id: 'sb-desktop-pin-characters-input',
            label: t`Keep Characters Open`,
            subtitle: t`The Characters page stays open after you pick a chat`,
            field: 'pin-characters',
            onChange: checked => setCharactersPin(checked),
        });
    }

    // SillyBunny: desktop only, as the group it sits in. The columns and the Window ceiling exist on the desktop layout only, so the phone page has no switch for them.
    function createContentClampRow() {
        return createInterfaceSwitchRow({
            id: 'sb-desktop-content-clamp-input',
            label: t`Limit Content Width`,
            subtitle: t`Clamps the contents of Settings to a specific viewport for wide monitors`,
            field: 'content-clamp',
            onChange: checked => setContentClamp(checked),
        });
    }

    /**
     * The Top Bar Label group and the Custom Text group under it. Both show at every width and read one stored list of parts
     * and one stored text.
     * @returns {HTMLElement[]}
     */
    function createTopbarLabelSettingsGroups() {
        const appearanceModule = getAppearanceModule();
        const labelGroup = appearanceModule.createAppearanceGroup({
            id: 'topbar-label',
            elementId: 'sb-topbar-label-drawer',
            title: 'Top Bar Label',
            description: 'Choose what the center label shows',
        });
        labelGroup.append(...constants.topbarLabelParts.map(part => createTopbarLabelPartRow(part)));

        const customTextInput = createElement('input', {
            id: 'sb-topbar-custom-text-input',
            className: 'sb-topbar-custom-text-input',
            attrs: {
                type: 'text',
                maxlength: String(constants.topbarLabelCustomTextMaxLength),
                placeholder: 'SillyBunny',
                'aria-label': 'Top Bar Custom Text',
            },
        });
        const customTextRow = createEntryRow({
            label: 'Custom Text Value',
            field: 'topbar-custom-text',
            input: customTextInput,
            floating: true,
            onInput: value => setTopbarCustomText(value),
        });
        const customTextGroup = appearanceModule.createAppearanceGroup({
            id: 'topbar-custom-text',
            title: 'Custom Text',
            description: 'This only appears in the top bar when the Custom Text switch is enabled above',
        });
        customTextGroup.append(customTextRow);
        customTextGroup.group.dataset.sbEnabledBy = '#sb-topbar-label-desktop-custom';

        return [labelGroup.section, customTextGroup.section];
    }

    /**
     * Zen Sliders and Mad Lab Mode exclude each other, so one three-way row stands in their place. Their upstream inputs stay,
     * hidden, as the transport the row writes through.
     */
    function presentSliderModeRow() {
        const zen = document.getElementById('enableZenSliders');
        const lab = document.getElementById('enableLabMode');
        if (!(zen instanceof HTMLInputElement && lab instanceof HTMLInputElement) || document.getElementById('sb-slider-mode')) return;
        const labels = [zen, lab].map(input => input.closest('.checkbox_label')).filter(label => label instanceof HTMLElement);
        if (labels.length !== 2) return;
        const interfaceRoot = document.getElementById(SB_USER_SETTINGS_CONTAINER_IDS.interface);
        if (!(interfaceRoot instanceof HTMLElement)) return;
        interfaceRoot.append(getAppearanceModule().createSliderModeRow({ zen, lab }));
        for (const label of labels) {
            // `[hidden]` alone loses to the `display` of the flex classes these labels carry, so the order pass's own marker hides them too.
            label.hidden = true;
            label.dataset.sbEmptiedByOrder = 'true';
        }
    }

    function injectThemePicker() {
        presentSliderModeRow();
        if (document.getElementById('sb-theme-card')) {
            updateThemePickerUi();
            return;
        }

        const themeBlock = document.getElementById('UI-presets-block');
        if (!(themeBlock instanceof HTMLElement)) {
            return;
        }

        const prefs = getPreferencesSnapshot();
        const card = createElement('div', { id: 'sb-theme-card', className: 'sb-theme-card' });
        const surfaceSliderGroup = createThemeSliderGroup({
            title: 'Background Visibility',
            valueId: 'sb-surface-transparency-value',
            inputId: 'sb-surface-transparency-input',
            value: prefs.surfaceTransparency,
            min: constants.surfaceTransparency.min,
            max: constants.surfaceTransparency.max,
            step: constants.surfaceTransparency.step,
            ariaLabel: 'Background Visibility',
            caption: 'Higher values make the home and chat surfaces more transparent so your selected background picture shows through',
            onInput: nextValue => setSurfaceTransparency(nextValue),
        });
        const bottomBarSliderGroup = createThemeSliderGroup({
            title: 'Bottom Bar Size',
            valueId: 'sb-bottom-bar-scale-value',
            inputId: 'sb-bottom-bar-scale-input',
            value: prefs.bottomBarScale,
            min: constants.topbarScale.min,
            max: constants.topbarScale.max,
            step: constants.topbarScale.step,
            ariaLabel: 'Bottom Bar Size',
            caption: 'Resize the bottom chat bar, send form, and action buttons without editing CSS',
            onInput: nextValue => setBottomBarScale(nextValue),
        });
        const desktopButtonSliderGroup = createThemeSliderGroup({
            title: 'Desktop Button Size',
            valueId: 'sb-desktop-button-scale-value',
            inputId: 'sb-desktop-button-scale-input',
            value: prefs.desktopButtonScale,
            min: constants.topbarScale.min,
            max: constants.topbarScale.max,
            step: constants.topbarScale.step,
            ariaLabel: 'Desktop Button Size',
            caption: 'Increase or decrease the desktop top bar and shell navigation buttons without changing mobile controls',
            onInput: nextValue => setDesktopButtonScale(nextValue),
        });
        const mobileButtonSliderGroup = createThemeSliderGroup({
            title: 'Mobile Button Size',
            valueId: 'sb-mobile-button-scale-value',
            inputId: 'sb-mobile-button-scale-input',
            value: prefs.mobileButtonScale,
            min: constants.topbarScale.min,
            max: constants.topbarScale.max,
            step: constants.topbarScale.step,
            ariaLabel: 'Mobile Button Size',
            caption: 'Increase or decrease the mobile nav and mobile chat tool buttons without changing desktop controls',
            onInput: nextValue => setMobileButtonScale(nextValue),
        });
        const topbarLabelSettingsGroups = createTopbarLabelSettingsGroups();
        const splashCharacterRow = createSplashCharacterRow(getSplashPreferences());
        const shortcutSettingsGroup = createShortcutSettingsGroup();

        // The boxed lists mounted into Interface and Bars & Panels. Each carries the id that its page's section order
        // names, so the order pass places it under its heading. Background Visibility starts in Interface and moves into Backgrounds & Effects.
        const interfaceBody = createInterfaceGroupBody('sb-interface-settings-body', [splashCharacterRow.row, createCompactModeRow(), surfaceSliderGroup]);
        const desktopBody = createInterfaceGroupBody('sb-desktop-settings-outlet', [
            createTopbarIconsOnlyRow(),
            desktopButtonSliderGroup,
            createCharactersPinRow(),
            createContentClampRow(),
        ]);
        const mobileBody = createInterfaceGroupBody('sb-mobile-settings-outlet', [mobileButtonSliderGroup, createPullToReloadRow()]);
        const bottomBarBody = createInterfaceGroupBody('sb-bottom-bar-settings', [
            bottomBarSliderGroup,
            createBottomChatBarRow(),
            createGuidedGenerationsBarRow(),
        ]);

        getMessageStyleSelect()?.addEventListener('change', updateThemePickerUi);
        document.addEventListener('sb:chat-style-updated', updateThemePickerUi);
        document.addEventListener('sb:guided-generations-settings-changed', updateThemePickerUi);
        // The rows of the page use the shared button, status and insensitive-row rules of the deferred editor sheet.
        void import('../sillybunny-editor/list-shell.js').then(({ loadListEditorStyles }) => loadListEditorStyles()).catch(error => console.warn('Failed to load the editor styles for the Interface page.', error));

        const bars = document.getElementById(SB_USER_SETTINGS_CONTAINER_IDS.bars);
        if (bars instanceof HTMLElement) {
            bars.append(...topbarLabelSettingsGroups, shortcutSettingsGroup, bottomBarBody);
        }
        themeBlock.append(card);
        const interfaceRoot = document.getElementById(SB_USER_SETTINGS_CONTAINER_IDS.interface);
        if (interfaceRoot instanceof HTMLElement) {
            interfaceRoot.prepend(interfaceBody, desktopBody, mobileBody);
        }
        updateThemePickerUi();
    }

    function updateThemePickerUi() {
        if (!document.getElementById('sb-theme-card')) return;

        const prefs = getPreferencesSnapshot();
        const sliderInput = document.getElementById('sb-surface-transparency-input');
        const sliderValue = document.getElementById('sb-surface-transparency-value');
        const bottomBarScaleInput = document.getElementById('sb-bottom-bar-scale-input');
        const bottomBarScaleValue = document.getElementById('sb-bottom-bar-scale-value');
        const desktopButtonScaleInput = document.getElementById('sb-desktop-button-scale-input');
        const desktopButtonScaleValue = document.getElementById('sb-desktop-button-scale-value');
        const mobileButtonScaleInput = document.getElementById('sb-mobile-button-scale-input');
        const mobileButtonScaleValue = document.getElementById('sb-mobile-button-scale-value');
        const customTextInputs = document.querySelectorAll('.sb-topbar-custom-text-input');

        if (sliderInput instanceof HTMLInputElement) {
            sliderInput.min = String(constants.surfaceTransparency.min);
            sliderInput.max = String(constants.surfaceTransparency.max);
            sliderInput.step = String(constants.surfaceTransparency.step);
            sliderInput.value = String(prefs.surfaceTransparency);
        }

        if (sliderValue instanceof HTMLElement) {
            sliderValue.textContent = formatSurfaceTransparency(prefs.surfaceTransparency);
        }

        if (bottomBarScaleInput instanceof HTMLInputElement) {
            bottomBarScaleInput.value = String(prefs.bottomBarScale);
        }

        if (bottomBarScaleValue instanceof HTMLElement) {
            bottomBarScaleValue.textContent = formatTopbarScale(prefs.bottomBarScale);
        }

        if (desktopButtonScaleInput instanceof HTMLInputElement) {
            desktopButtonScaleInput.value = String(prefs.desktopButtonScale);
        }

        if (desktopButtonScaleValue instanceof HTMLElement) {
            desktopButtonScaleValue.textContent = formatTopbarScale(prefs.desktopButtonScale);
        }

        if (mobileButtonScaleInput instanceof HTMLInputElement) {
            mobileButtonScaleInput.value = String(prefs.mobileButtonScale);
        }

        if (mobileButtonScaleValue instanceof HTMLElement) {
            mobileButtonScaleValue.textContent = formatTopbarScale(prefs.mobileButtonScale);
        }

        for (const input of document.querySelectorAll('[data-sb-topbar-label-part]')) {
            if (!(input instanceof HTMLInputElement)) {
                continue;
            }

            input.checked = prefs.topbarLabelDesktopParts.includes(normalizeTopbarLabelPart(input.getAttribute('data-sb-topbar-label-part')));
        }

        for (const customTextInput of customTextInputs) {
            if (customTextInput instanceof HTMLInputElement && customTextInput.value !== prefs.topbarLabelCustomText) {
                customTextInput.value = prefs.topbarLabelCustomText;
            }
        }

        for (const input of document.querySelectorAll('[data-sb-compact-mode-input]')) {
            if (!(input instanceof HTMLInputElement)) {
                continue;
            }

            input.checked = prefs.compactMode;
        }

        for (const input of document.querySelectorAll('[data-sb-pull-to-reload-input]')) {
            input.checked = prefs.pullToReload;
        }

        for (const input of document.querySelectorAll('[data-sb-bottom-bar-visible-input]')) {
            if (!(input instanceof HTMLInputElement)) {
                continue;
            }

            input.checked = prefs.bottomChatBarVisible;
        }

        const guidedGenerationsBarVisible = isGuidedGenerationsBarVisible();
        for (const input of document.querySelectorAll('[data-sb-gg-bar-visible-input]')) {
            if (!(input instanceof HTMLInputElement)) {
                continue;
            }

            input.checked = guidedGenerationsBarVisible;
        }

        const topbarIconsOnlyInput = document.getElementById('sb-desktop-topbar-icons-only-input');

        if (topbarIconsOnlyInput instanceof HTMLInputElement) {
            topbarIconsOnlyInput.checked = prefs.topbarIconsOnlyDesktop;
        }

        syncContentClampInput();

        const charactersPinInput = document.getElementById('sb-desktop-pin-characters-input');

        if (charactersPinInput instanceof HTMLInputElement) {
            // NavLockOn is the stored value; the hidden pin checkbox follows it, as it does at startup on a desktop browser.
            charactersPinInput.checked = isCharactersPinStored();
            const pin = document.getElementById('rm_button_panel_pin');
            if (pin instanceof HTMLInputElement && pin.checked !== charactersPinInput.checked) {
                pin.checked = charactersPinInput.checked;
            }
        }

        for (const counter of document.querySelectorAll('[data-sb-theme-slider-counter]')) {
            if (!(counter instanceof HTMLInputElement)) continue;
            const rangeId = counter.dataset.sbThemeSliderCounter;
            if (!rangeId) continue;
            const range = document.getElementById(rangeId);
            if (range instanceof HTMLInputElement) {
                counter.value = range.value;
                counter.disabled = range.disabled;
            }
        }
        for (const button of document.querySelectorAll('[data-sb-message-style]')) {
            const isActive = button.getAttribute('data-sb-message-style') === getCurrentMessageStyle();
            button.classList.toggle('is-selected', isActive);
            button.setAttribute('aria-pressed', String(isActive));
        }
    }

    return {
        injectThemePicker,
        updateThemePickerUi,
    };
}
