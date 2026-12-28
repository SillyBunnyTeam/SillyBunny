/** @jest-environment jsdom */
import { describe, test, expect, jest, beforeEach, afterEach } from '@jest/globals';

describe('Guided Generations settings migration', () => {
    let extensionSettings;
    let saveSettingsDebounced;
    let trackedListeners;
    let trackedObservers;
    let trackedFrames;
    let originalMutationObserver;
    let docAddSpy;
    let winAddSpy;
    let rafSpy;

    beforeEach(async () => {
        jest.resetModules();

        extensionSettings = {};
        saveSettingsDebounced = jest.fn();
        trackedListeners = [];
        trackedObservers = [];
        trackedFrames = [];
        const realDocAdd = document.addEventListener.bind(document);
        const realWinAdd = window.addEventListener.bind(window);
        const realRaf = window.requestAnimationFrame.bind(window);
        docAddSpy = jest.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
            trackedListeners.push([document, type, listener, options]);
            return realDocAdd(type, listener, options);
        });
        winAddSpy = jest.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
            trackedListeners.push([window, type, listener, options]);
            return realWinAdd(type, listener, options);
        });
        rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
            const id = realRaf(callback);
            trackedFrames.push(id);
            return id;
        });
        originalMutationObserver = window.MutationObserver;
        window.MutationObserver = class TrackedMutationObserver extends originalMutationObserver {
            constructor(callback) {
                super(callback);
                trackedObservers.push(this);
            }
        };

        await jest.unstable_mockModule('../../../public/script.js', () => ({
            saveSettingsDebounced,
            eventSource: { on: jest.fn() },
            event_types: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
            extensionNames: [],
            extension_settings: extensionSettings,
            renderExtensionTemplateAsync: jest.fn(async () => ''),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/shared.js', () => ({
            extensionName: 'guided-generations',
            flushActiveGuides: jest.fn(async () => []),
            getActiveGuides: jest.fn(() => []),
            getPresetsForApiType: jest.fn(async () => []),
            getProfileApiType: jest.fn(async () => ''),
            getProfileList: jest.fn(async () => []),
            resolveStoredProfile: jest.fn(() => null),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/guidedCorrection.js', () => ({
            guidedCorrection: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/guidedImpersonate.js', () => ({
            guidedImpersonate: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/guidedResponse.js', () => ({
            guidedResponse: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/guidedSwipe.js', () => ({
            guidedSwipe: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/legacyForkWarning.js', () => ({
            markOldExtensionWarningDismissed: jest.fn(),
            shouldWarnOldExtensionDeprecated: jest.fn(() => false),
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/guided-generations/scripts/simpleSend.js', () => ({
            simpleSend: jest.fn(),
        }));
    });

    afterEach(() => {
        for (const observer of trackedObservers) {
            observer.disconnect();
        }
        trackedObservers = [];
        if (originalMutationObserver) {
            window.MutationObserver = originalMutationObserver;
        }
        for (const id of trackedFrames) {
            window.cancelAnimationFrame(id);
        }
        trackedFrames = [];
        rafSpy?.mockRestore();
        docAddSpy?.mockRestore();
        winAddSpy?.mockRestore();
        for (const [target, type, listener, options] of trackedListeners) {
            target.removeEventListener(type, listener, options);
        }
        trackedListeners = [];
        document.body.replaceChildren();
    });

    test('removes legacy GGSystemPrompt values migrated into native settings', async () => {
        extensionSettings['GuidedGenerations-Extension'] = {
            promptGuidedResponse: 'GGSystemPrompt',
            promptGuidedSwipe: 'GGSytemPrompt',
            promptGuidedCorrection: 'custom correction: {{input}}',
            promptImpersonate1st: 'GGSytemPrompt',
            presetImpersonate1st: 'GGSytemPrompt',
        };

        const { defaultSettings, loadSettings } = await import('../../../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations']).toMatchObject({
            _migrated: true,
            promptGuidedResponse: defaultSettings.promptGuidedResponse,
            promptGuidedSwipe: defaultSettings.promptGuidedSwipe,
            promptGuidedCorrection: 'custom correction: {{input}}',
            promptImpersonate1st: defaultSettings.promptImpersonate1st,
            presetImpersonate1st: '',
        });
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('cleans stale legacy preset references after the migration marker already exists', async () => {
        extensionSettings['guided-generations'] = {
            _migrated: true,
            promptGuidedResponse: 'keep this custom prompt: {{input}}',
            presetImpersonate1st: 'GGSystemPrompt',
            presetGuidedSwipe: 'GGSytemPrompt',
        };

        const { loadSettings } = await import('../../../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].promptGuidedResponse).toBe('keep this custom prompt: {{input}}');
        expect(extensionSettings['guided-generations'].presetImpersonate1st).toBe('');
        expect(extensionSettings['guided-generations'].presetGuidedSwipe).toBeUndefined();
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('keeps valid custom presets and prompts unchanged', async () => {
        extensionSettings['guided-generations'] = {
            promptGuidedResponse: 'use my custom guide: {{input}}',
            presetImpersonate1st: 'My Custom Preset',
        };

        const { loadSettings } = await import('../../../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].promptGuidedResponse).toBe('use my custom guide: {{input}}');
        expect(extensionSettings['guided-generations'].presetImpersonate1st).toBe('My Custom Preset');
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('adds an empty helper prefill setting by default without forcing a save', async () => {
        const { loadSettings } = await import('../../../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].helperPrefillMessages).toBe('');
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test.each([
        ['a new install', undefined, undefined, false],
        ['a stored visible bar', { showActionButtonContainer: true }, undefined, true],
        ['a stored hidden bar', { showActionButtonContainer: false }, undefined, false],
        ['settings with a null bar preference', { showActionButtonContainer: null }, undefined, true],
        ['settings with an undefined bar preference', { showActionButtonContainer: undefined }, undefined, true],
        ['settings from a version without the preference', { integrateQrBar: true }, undefined, true],
        ['a migrated fork from a version without the preference', { _migrated: true }, {}, true],
        ['the fork without a preference', undefined, {}, true],
        ['the fork with a hidden bar', undefined, { showActionButtonContainer: false }, false],
        ['a native preference and stale fork settings', { showActionButtonContainer: false }, { showActionButtonContainer: true }, false],
    ])('sets the action bar for %s', async (_, stored, fork, expected) => {
        if (stored) extensionSettings['guided-generations'] = stored;
        if (fork) extensionSettings['GuidedGenerations-Extension'] = fork;

        const { defaultSettings, loadSettings } = await import('../../../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].showActionButtonContainer).toBe(expected);
        expect(defaultSettings.showActionButtonContainer).toBe(false);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(fork && !stored?._migrated ? 1 : 0);
    });

    test('starting hidden keeps integrated Quick Replies visible and respects disabling integration', async () => {
        document.body.innerHTML = '<div id="send_form"><div id="qr--bar"><button class="qr--button"></button></div><div id="nonQRFormItems"></div></div>';
        const sendForm = document.getElementById('send_form');
        const qrBar = document.getElementById('qr--bar');
        extensionSettings['guided-generations'] = {
            showActionButtonContainer: false,
            integrateQrBar: true,
        };

        try {
            const { loadSettings, updateExtensionButtons } = await import('../../../public/scripts/extensions/guided-generations/index.js');
            loadSettings();
            updateExtensionButtons();

            const container = document.getElementById('gg-action-button-container');
            expect(container.hidden).toBe(false);
            expect(document.getElementById('qr--bar')).toBe(qrBar);
            expect(container.contains(qrBar)).toBe(true);

            extensionSettings['guided-generations'].integrateQrBar = false;
            updateExtensionButtons();

            expect(container.hidden).toBe(true);
            expect(qrBar.parentElement).toBe(sendForm);
        } finally {
            document.body.replaceChildren();
        }
    });

    test('init wires the Chat Actions toggle, syncs label and icon, and persists visibility changes', async () => {
        document.body.innerHTML = [
            '<div id="extensions_settings"></div>',
            '<div id="send_form"><div id="nonQRFormItems"></div></div>',
            '<a id="option_toggle_guided_generations" class="displayNone"><i class="fa-lg fa-solid fa-eye"></i><span></span></a>',
        ].join('');
        const receivedSettingsEvents = [];
        document.addEventListener('sb:guided-generations-settings-changed', () => {
            receivedSettingsEvents.push(extensionSettings['guided-generations']?.showActionButtonContainer);
        });

        const { init } = await import('../../../public/scripts/extensions/guided-generations/index.js');
        await init();

        const toggle = document.getElementById('option_toggle_guided_generations');
        const icon = toggle.querySelector('i');
        const label = toggle.querySelector('span');
        const container = document.getElementById('gg-action-button-container');

        expect(receivedSettingsEvents).toEqual([false]);
        expect(toggle.classList.contains('displayNone')).toBe(false);
        expect(icon.className).toBe('fa-lg fa-solid fa-eye');
        expect(label.dataset.i18n).toBe('Show Guided Generations');
        expect(label.textContent).toBe('Show Guided Generations');
        expect(container.hidden).toBe(true);
        expect(container.classList.contains('gg-actions-hidden')).toBe(true);
        expect(container.querySelector('.gg-regular-buttons-container')).toBeNull();

        toggle.click();

        expect(extensionSettings['guided-generations'].showActionButtonContainer).toBe(true);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
        expect(icon.className).toBe('fa-lg fa-solid fa-eye-slash');
        expect(label.dataset.i18n).toBe('Hide Guided Generations');
        expect(label.textContent).toBe('Hide Guided Generations');
        expect(container.hidden).toBe(false);
        expect(container.classList.contains('gg-actions-hidden')).toBe(false);
        expect(container.querySelector('.gg-regular-buttons-container')).not.toBeNull();
        expect(document.getElementById('gg_flush_guides_button')).not.toBeNull();

        toggle.click();

        expect(receivedSettingsEvents).toEqual([false, true, false]);
        expect(extensionSettings['guided-generations'].showActionButtonContainer).toBe(false);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(2);
        expect(icon.className).toBe('fa-lg fa-solid fa-eye');
        expect(label.dataset.i18n).toBe('Show Guided Generations');
        expect(label.textContent).toBe('Show Guided Generations');
        expect(container.hidden).toBe(true);
        expect(container.classList.contains('gg-actions-hidden')).toBe(true);
        expect(container.querySelector('.gg-regular-buttons-container')).toBeNull();
    });

    test('observer re-integrates recreated Quick Replies and hides the row when buttons clear', async () => {
        document.body.innerHTML = '<div id="extensions_settings"></div><div id="send_form"><div id="nonQRFormItems"></div></div>';
        const sendForm = document.getElementById('send_form');

        const { init } = await import('../../../public/scripts/extensions/guided-generations/index.js');
        await init();

        const container = document.getElementById('gg-action-button-container');
        expect(container.hidden).toBe(true);

        const qrBar = document.createElement('div');
        qrBar.id = 'qr--bar';
        const qrButton = document.createElement('button');
        qrButton.className = 'qr--button';
        qrBar.append(qrButton);
        sendForm.append(qrBar);

        await Promise.resolve();

        expect(container.querySelector('#gg-qr-container')?.contains(qrBar)).toBe(true);
        expect(container.hidden).toBe(false);

        qrButton.remove();
        await Promise.resolve();

        expect(container.hidden).toBe(true);
    });

    test('visible bar with all action toggles off stays hidden unless an integrated sibling is visible', async () => {
        document.body.innerHTML = '<div id="send_form"><div id="nonQRFormItems"></div></div>';
        extensionSettings['guided-generations'] = {
            showActionButtonContainer: true,
            showFlushGuidesButton: false,
            showSimpleSendButton: false,
            showImpersonate1stPerson: false,
            showGuidedResponse: false,
            showGuidedSwipe: false,
            showGuidedCorrection: false,
        };

        const { loadSettings, updateExtensionButtons } = await import('../../../public/scripts/extensions/guided-generations/index.js');
        loadSettings();
        updateExtensionButtons();

        const container = document.getElementById('gg-action-button-container');
        expect(container.querySelector('.gg-regular-buttons-container')).toBeNull();
        expect(container.hidden).toBe(true);

        const historyButtons = document.createElement('div');
        historyButtons.className = 'stih--buttons';
        container.append(historyButtons);
        updateExtensionButtons();
        expect(container.hidden).toBe(false);

        extensionSettings['guided-generations'].showActionButtonContainer = false;
        updateExtensionButtons();
        expect(container.hidden).toBe(true);

        extensionSettings['guided-generations'].showActionButtonContainer = true;
        historyButtons.classList.add('stih--hidden');
        updateExtensionButtons();
        expect(container.hidden).toBe(true);
    });
});
