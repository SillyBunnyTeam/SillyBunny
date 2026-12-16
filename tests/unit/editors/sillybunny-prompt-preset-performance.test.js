/**
 * @jest-environment jsdom
 */
/* global globalThis */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

import { importOpenAiModule } from '../../support/util/openai-harness.js';

const jquerySource = fs.readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8');

function loadRealJQuery() {
    (0, eval)(jquerySource);
    window.$.fn.select2 = function () { return this; };
    window.$.fn.sortable = function () { return this; };
    globalThis.$ = window.$;
    globalThis.jQuery = window.jQuery;
}

// Run the real openai.js behavioral suite before later describes register unstable mocks for openai.js.
describe('Slice 1D: OpenAI preset save batching and settings hydration', () => {
    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        document.body.innerHTML = '';
        jest.restoreAllMocks();
    });

    test('hydrates settings without rescanning settingsToUpdate per key and batches preset switch saves', async () => {
        jest.useFakeTimers();
        loadRealJQuery();
        jest.resetModules();
        await jest.unstable_mockModule('../../../public/scripts/variables.js', () => ({
            deleteGlobalVariable: () => {},
            deleteLocalVariable: () => {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/prompt-token-counts.js', () => ({
            createCommentOnlyContentCheck: () => () => false,
            getPromptDisplayTokenCounts: () => new Map(),
            getPromptSourceTokenCounts: async () => new Map(),
            getRuntimePreparedPromptContent: () => '',
            mergePromptTokenCounts: () => new Map(),
        }));
        const { openai, mocks } = await importOpenAiModule({
            resetModules: false,
            mockPromptManager: false,
            script: {
                CLIENT_VERSION: 'SillyBunny:test',
                saveSettings: jest.fn(async () => true),
                saveSettingsDebounced: jest.fn(),
            },
        });
        const utilsMod = await import('../../../public/scripts/utils.js');

        document.body.innerHTML = `
            <div id="openai_settings">
                <select id="settings_preset_openai">
                    <option value="0" selected>PresetA</option>
                    <option value="1">PresetB</option>
                </select>
                <div id="range_block_openai">
                    <div class="range-block"><input id="temp_openai" type="range" value="1" /></div>
                    <div class="range-block"><input id="top_p_openai" type="range" value="1" /></div>
                    <div class="range-block"><input id="freq_pen_openai" type="range" value="0" /></div>
                    <div class="range-block"><input id="pres_pen_openai" type="range" value="0" /></div>
                    <div class="range-block"><input id="openai_max_context" type="range" max="128000" value="4096" /></div>
                </div>
                <input id="stream_toggle" type="checkbox" />
            </div>
        `;

        openai.initOpenAI();

        const realObjectValues = Object.values;
        let settingsMapScans = 0;
        const objectValuesSpy = jest.spyOn(Object, 'values').mockImplementation((obj) => {
            if (obj === openai.settingsToUpdate) {
                settingsMapScans += 1;
            }
            return realObjectValues(obj);
        });

        openai.loadOpenAISettings(
            {
                openai_setting_names: ['PresetA', 'PresetB'],
                openai_settings: [
                    JSON.stringify({ temperature: 1, top_p: 1, frequency_penalty: 0, presence_penalty: 0, stream_openai: false }),
                    JSON.stringify({ temperature: 0.7, top_p: 0.9, frequency_penalty: 0.2, presence_penalty: 0.1, stream_openai: true }),
                ],
            },
            {
                preset_settings_openai: 'PresetA',
                temp_openai: 1,
                top_p_openai: 1,
                freq_pen_openai: 0,
                pres_pen_openai: 0,
                stream_openai: false,
            },
        );
        objectValuesSpy.mockRestore();

        expect(settingsMapScans).toBeLessThanOrEqual(1);
        expect(document.getElementById('temp_openai').value).toBe('1');
        expect(document.getElementById('stream_toggle').checked).toBe(false);

        mocks.script.saveSettingsDebounced.mockClear();
        mocks.script.saveSettings.mockClear();
        utilsMod.cancelDebounce?.mockClear?.();

        const presetSelect = document.getElementById('settings_preset_openai');
        presetSelect.value = '1';
        window.$(presetSelect).trigger('change');
        await jest.advanceTimersByTimeAsync(250);

        expect(openai.oai_settings.temp_openai).toBe(0.7);
        expect(openai.oai_settings.top_p_openai).toBe(0.9);
        expect(openai.oai_settings.freq_pen_openai).toBe(0.2);
        expect(openai.oai_settings.pres_pen_openai).toBe(0.1);
        expect(openai.oai_settings.stream_openai).toBe(true);
        expect(mocks.script.saveSettingsDebounced).not.toHaveBeenCalled();
        expect(utilsMod.cancelDebounce).toHaveBeenCalledWith(mocks.script.saveSettingsDebounced);
        expect(mocks.script.saveSettings).toHaveBeenCalledTimes(1);

        window.$('#temp_openai').val('0.85').trigger('input');
        expect(mocks.script.saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });
});

describe('Slice 1D: preset autosave non-edit key filtering and baseline caching', () => {
    let eventHandlers;
    let docListeners;
    let addEventListenerSpy;
    let getChatCompletionPresetMock;
    let initializePresetAutosave;
    let originalFetch;

    beforeEach(async () => {
        jest.resetModules();
        jest.useFakeTimers();
        document.body.innerHTML = `
            <div data-sb-panel="editor">
                <textarea id="prompt_input"></textarea>
            </div>
        `;
        eventHandlers = new Map();
        docListeners = new Map();
        const originalAdd = document.addEventListener.bind(document);
        addEventListenerSpy = jest.spyOn(document, 'addEventListener').mockImplementation((type, handler, options) => {
            const list = docListeners.get(type) ?? [];
            list.push(handler);
            docListeners.set(type, list);
            return originalAdd(type, handler, options);
        });
        getChatCompletionPresetMock = jest.fn(() => ({ temperature: 1, prompts: [{ identifier: 'main', content: 'hello' }] }));
        global.$ = jest.fn(() => ({ on: jest.fn(), val: jest.fn(), prop: jest.fn(), attr: jest.fn() }));
        originalFetch = global.fetch;
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => [] }));

        jest.unstable_mockModule('../../../public/script.js', () => ({
            eventSource: {
                on: (type, handler) => {
                    const list = eventHandlers.get(type) ?? [];
                    list.push(handler);
                    eventHandlers.set(type, list);
                },
            },
            event_types: {
                OAI_PRESET_CHANGED_BEFORE: 'OAI_PRESET_CHANGED_BEFORE',
                CONNECTION_PROFILE_LOADED: 'CONNECTION_PROFILE_LOADED',
                PRESET_CHANGED: 'PRESET_CHANGED',
            },
            getRequestHeaders: () => ({}),
            main_api: 'openai',
            refreshCsrfToken: jest.fn(async () => {}),
            saveSettingsDebounced: jest.fn(),
        }));
        jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: s => String(s) }));
        jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
            getChatCompletionPreset: getChatCompletionPresetMock,
            oai_settings: { preset_settings_openai: 'MyCustomPreset' },
            openai_setting_names: { MyCustomPreset: 0 },
            openai_settings: [{ temperature: 1 }],
        }));
        jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
            power_user: { sb_preset_autosave: true, instruct: { enabled: false } },
        }));
        jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({
            getPresetManager: (kind) => ({
                getSelectedPreset: () => 'MyCustomPreset',
                getSelectedPresetName: () => (kind === 'openai' ? 'MyCustomPreset' : ''),
                getPresetSettings: () => ({}),
                isDefaultPreset: () => false,
                savePreset: jest.fn(async () => {}),
            }),
            refreshPresetDirtyGuards: jest.fn(),
        }));

        ({ initializePresetAutosave } = await import('../../../public/scripts/sillybunny-preset-autosave.js'));
        initializePresetAutosave();
        await Promise.resolve();
    });

    afterEach(() => {
        jest.useRealTimers();
        addEventListenerSpy.mockRestore();
        global.fetch = originalFetch;
        delete global.$;
    });

    function dispatchTrustedKey(target, key) {
        const fakeEvent = { type: 'keydown', key, isTrusted: true, target };
        for (const handler of docListeners.get('keydown') ?? []) {
            handler(fakeEvent);
        }
    }

    test('ignores navigation and modifier keys without reading preset payloads', () => {
        const textarea = document.getElementById('prompt_input');
        for (const key of ['Tab', 'Shift', 'Control', 'Alt', 'ArrowDown', 'Escape', 'F5']) {
            dispatchTrustedKey(textarea, key);
        }
        expect(getChatCompletionPresetMock).not.toHaveBeenCalled();
    });

    test('reuses cached preset baseline across flushes and clears it on preset switches', () => {
        const textarea = document.getElementById('prompt_input');

        dispatchTrustedKey(textarea, 'a');
        expect(getChatCompletionPresetMock).toHaveBeenCalledTimes(1);

        // Flush compares payload once and updates the cached baseline.
        jest.advanceTimersByTime(1100);
        expect(getChatCompletionPresetMock).toHaveBeenCalledTimes(2);

        // Next edit reuses cached baseline instead of serializing again on keydown.
        dispatchTrustedKey(textarea, 'b');
        expect(getChatCompletionPresetMock).toHaveBeenCalledTimes(2);

        // Preset switch invalidates cached baseline.
        for (const handler of eventHandlers.get('OAI_PRESET_CHANGED_BEFORE') ?? []) {
            handler({ presetNameBefore: 'MyCustomPreset' });
        }
        expect(getChatCompletionPresetMock).toHaveBeenCalledTimes(3);

        dispatchTrustedKey(textarea, 'c');
        expect(getChatCompletionPresetMock).toHaveBeenCalledTimes(4);
    });
});

describe('Slice 1D: PromptManager deferred hidden renders and owned-tab DOM skip', () => {
    let PromptManager;
    let renderTemplateAsyncMock;
    let sortableMock;
    let originalMatchMedia;

    beforeEach(async () => {
        jest.resetModules();
        originalMatchMedia = window.matchMedia;
        window.matchMedia = jest.fn(() => ({
            matches: false,
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        }));
        renderTemplateAsyncMock = jest.fn(async (name) => {
            if (name === 'promptManagerHeader') {
                return '<div id="completion_prompt_manager_drag_lock"></div><ul id="completion_prompt_manager_list"></ul><div class="completion_prompt_manager_footer_slot"></div>';
            }
            return '<div class="completion_prompt_manager_footer"><select id="completion_prompt_manager_footer_append_prompt"></select><button class="menu_button"></button><button class="caution"></button><button id="prompt-manager-import"></button><button id="prompt-manager-export"></button><button class="menu_button"></button></div>';
        });
        sortableMock = jest.fn();
        global.$ = jest.fn(() => ({
            sortable: sortableMock,
            on: jest.fn(),
            off: jest.fn(),
            val: jest.fn(),
            prop: jest.fn(),
            find: jest.fn(() => ({ length: 0 })),
        }));

        jest.unstable_mockModule('../../../public/lib.js', () => ({
            DOMPurify: { sanitize: s => s },
        }));
        jest.unstable_mockModule('../../../public/script.js', () => ({
            event_types: { CHAT_COMPLETION_PROMPT_READY: 'CHAT_COMPLETION_PROMPT_READY' },
            eventSource: { on: jest.fn(), emit: jest.fn() },
            is_send_press: false,
            main_api: 'openai',
            saveSettingsDebounced: jest.fn(),
            substituteParams: s => s,
        }));
        jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ is_group_generating: false }));
        jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
            getCurrentOpenAIPresetPromptOrder: () => [],
            Message: class {},
            TokenHandler: class {},
        }));
        jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
            power_user: { prompt_manager_drag_locked: false },
        }));
        jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            debounce: fn => fn,
            waitUntilCondition: async () => {},
            escapeHtml: s => String(s),
            uuidv4: () => 'uuid-1',
        }));
        jest.unstable_mockModule('../../../public/scripts/constants.js', () => ({
            debounce_timeout: { quick: 0, relaxed: 0 },
        }));
        jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({
            renderTemplateAsync: renderTemplateAsyncMock,
        }));
        jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
            Popup: class {},
            POPUP_RESULT: { AFFIRMATIVE: 1 },
        }));
        jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: s => String(s) }));
        jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ isMobile: () => false }));
        jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({
            accountStorage: { getItem: () => null, setItem: () => {} },
        }));
        jest.unstable_mockModule('../../../public/scripts/prompt-token-counts.js', () => ({
            createCommentOnlyContentCheck: () => () => false,
            getPromptDisplayTokenCounts: () => new Map(),
            getPromptSourceTokenCounts: async () => new Map(),
            getRuntimePreparedPromptContent: () => '',
            mergePromptTokenCounts: () => new Map(),
        }));
        jest.unstable_mockModule('../../../public/scripts/variables.js', () => ({
            deleteGlobalVariable: () => {},
            deleteLocalVariable: () => {},
        }));
        jest.unstable_mockModule('../../../public/scripts/in-chat-agent-inspection.js', () => ({
            RUNTIME_AGENTS_IDENTIFIER: 'runtimeAgents',
            resolveInChatAgentTokenUsage: () => 0,
        }));

        ({ PromptManager } = await import('../../../public/scripts/PromptManager.js'));
    });

    afterEach(() => {
        window.matchMedia = originalMatchMedia;
        delete document.documentElement.dataset.sbSettingsOpen;
        delete global.$;
    });

    test('defers dry-run renders while the prompt surface is hidden and flushes when editor activates', async () => {
        document.body.innerHTML = `
            <div id="sb-settings-page" hidden>
                <div class="sb-shell-panel" data-sb-panel="editor">
                    <div class="sb-prompt-owned">
                        <div id="completion_prompt_manager"></div>
                    </div>
                </div>
            </div>
        `;
        const pm = new PromptManager();
        pm.configuration = {
            prefix: 'completion_',
            promptOrder: { strategy: 'global' },
            sortableDelay: 30,
        };
        pm.serviceSettings = { prompts: [{ identifier: 'main', name: 'Main', content: 'hi' }], prompt_order: [] };
        pm.containerElement = document.getElementById('completion_prompt_manager');
        pm.activeCharacter = { id: 1 };
        pm.tryGenerate = jest.fn(async () => {});
        pm.populateSourcePromptTokenCounts = jest.fn(async () => {});
        pm.getDisplayTokenUsage = () => 0;
        pm.getInChatAgentTokenUsage = () => 0;
        pm.bindDrawerPersistence = jest.fn();
        pm.bindDragLockButton = jest.fn();
        pm.restorePopupToOrigin = jest.fn();

        pm.render(true);
        await Promise.resolve();
        await Promise.resolve();

        expect(pm.pendingDeferredRender).toEqual({ afterTryGenerate: true });
        expect(pm.tryGenerate).not.toHaveBeenCalled();

        // Opening Character Editor dispatches tabId: 'editor' under shellKey: 'characters' and must not flush PromptManager.
        document.dispatchEvent(new CustomEvent('sb:shell-tab-activated', { detail: { shellKey: 'characters', tabId: 'editor' } }));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(pm.pendingDeferredRender).toEqual({ afterTryGenerate: true });
        expect(pm.tryGenerate).not.toHaveBeenCalled();

        // Simulate openSettingsPage firing sb:shell-tab-activated before removing page.hidden.
        document.querySelector('.sb-shell-panel').classList.add('sb-shell-panel-active');
        document.dispatchEvent(new CustomEvent('sb:shell-tab-activated', { detail: { shellKey: 'left', tabId: 'editor' } }));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(pm.pendingDeferredRender).toBeNull();
        expect(pm.tryGenerate).toHaveBeenCalledTimes(1);
        expect(sortableMock).not.toHaveBeenCalled();
        expect(pm.listElement).not.toBeNull();
        expect(pm.listElement.children.length).toBe(0);

        // Second render on owned surface skips rebuilding header/footer templates.
        renderTemplateAsyncMock.mockClear();
        const secondResult = await pm.renderPromptManager(pm.renderRequestId);
        expect(secondResult).toBe(true);
        expect(renderTemplateAsyncMock).not.toHaveBeenCalled();

        // Owned tab skips hidden list items and sortable bindings.
        const listResult = await pm.renderPromptManagerListItems(pm.renderRequestId);
        expect(listResult).toBe(true);
        expect(pm.listElement.children.length).toBe(0);
        pm.makeDraggable();
        expect(sortableMock).not.toHaveBeenCalled();
    });

    test('reuses a single bound handler for injection position changes without leaking listeners across form loads', () => {
        document.body.innerHTML = `
            <input id="completion_prompt_manager_popup_entry_form_name" />
            <select id="completion_prompt_manager_popup_entry_form_role"><option value="system">System</option></select>
            <textarea id="completion_prompt_manager_popup_entry_form_prompt"></textarea>
            <select id="completion_prompt_manager_popup_entry_form_injection_position">
                <option value="0">Relative</option>
                <option value="1">Absolute</option>
            </select>
            <input id="completion_prompt_manager_popup_entry_form_injection_depth" />
            <input id="completion_prompt_manager_popup_entry_form_injection_order" />
            <select id="completion_prompt_manager_popup_entry_form_injection_trigger" multiple></select>
            <div id="completion_prompt_manager_depth_block"></div>
            <div id="completion_prompt_manager_order_block"></div>
            <input id="completion_prompt_manager_popup_entry_form_forbid_overrides" type="checkbox" />
            <div id="completion_prompt_manager_forbid_overrides_block"></div>
            <div id="completion_prompt_manager_popup_entry_source_block"><span id="completion_prompt_manager_popup_entry_source"></span></div>
            <button id="completion_prompt_manager_popup_entry_form_reset"></button>
            <button id="completion_prompt_manager_popup_entry_form_save"></button>
        `;
        const pm = new PromptManager();
        pm.configuration = { prefix: 'completion_' };
        const handlerSpy = jest.spyOn(pm, 'handleInjectionPositionChange');

        pm.loadPromptIntoEditForm({ identifier: 'p1', name: 'One', content: 'A', injection_position: 0 });
        pm.loadPromptIntoEditForm({ identifier: 'p2', name: 'Two', content: 'B', injection_position: 0 });
        pm.loadPromptIntoEditForm({ identifier: 'p3', name: 'Three', content: 'C', injection_position: 0 });

        const positionField = document.getElementById('completion_prompt_manager_popup_entry_form_injection_position');
        positionField.value = '1';
        positionField.dispatchEvent(new Event('change'));

        expect(handlerSpy).toHaveBeenCalledTimes(1);
        expect(document.getElementById('completion_prompt_manager_depth_block').hidden).toBe(false);
    });
});

describe('Slice 1D: prompt editor indexing and deferred flush', () => {
    let originalMatchMedia;
    let originalResizeObserver;

    afterEach(() => {
        window.matchMedia = originalMatchMedia;
        if (originalResizeObserver === undefined) {
            delete globalThis.ResizeObserver;
        } else {
            globalThis.ResizeObserver = originalResizeObserver;
        }
        document.body.innerHTML = '';
        delete global.$;
        delete window.SillyBunnyAssets;
        jest.restoreAllMocks();
    });

    test('indexes prompts, flushes deferred prompt manager renders, and avoids full-body JSON.stringify keys', async () => {
        jest.resetModules();
        originalMatchMedia = window.matchMedia;
        originalResizeObserver = globalThis.ResizeObserver;
        global.$ = { ajaxPrefilter: jest.fn() };
        window.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(async () => {}) };
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        window.matchMedia = jest.fn(() => ({
            matches: false,
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        }));
        const flushDeferredRender = jest.fn();
        const promptRecords = [
            { identifier: 'main', name: 'Main', role: 'system', content: 'LARGE_PROMPT_SENTINEL_CONTENT_1', system_prompt: true, marker: false, injection_position: 0, injection_depth: 4, injection_order: 100, injection_trigger: [], forbid_overrides: false },
            { identifier: 'custom', name: 'Custom', role: 'user', content: 'LARGE_PROMPT_SENTINEL_CONTENT_2', system_prompt: false, marker: false, injection_position: 0, injection_depth: 4, injection_order: 100, injection_trigger: [], forbid_overrides: false },
        ];
        const order = [
            { identifier: 'main', enabled: true },
            { identifier: 'custom', enabled: true },
        ];

        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
            t: (strings, ...values) => strings.reduce((text, part, idx) => text + part + (values[idx] ?? ''), ''),
            translate: (text, key) => key || text,
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            eventSource: { on: jest.fn() },
            event_types: { APP_READY: 'app_ready' },
            getRequestHeaders: () => ({}),
            main_api: 'openai',
        }));
        await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({
            promptManager: { serviceSettings: {}, flushDeferredRender },
        }));
        await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({
            getCurrentUserHandle: () => 'test-user',
        }));
        await jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({
            accountStorage: { getItem: () => null, setItem: () => {} },
        }));
        await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({
            getTokenCountAsync: jest.fn(async () => 12),
            getTokenizerModel: () => 'test-tokenizer',
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
            openActionMenu: jest.fn(),
            openPopover: jest.fn(),
            closeActionMenu: jest.fn(),
            isActionMenuOpen: () => false,
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
            blockUpstreamDrawerClose: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({
            openDialog: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
            POPUP_TYPE: { CONFIRM: 'confirm' },
            POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 },
            Popup: class {},
            fixToastrForDialogs: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({
            confirmVerb: jest.fn(),
            confirmDestructiveAction: jest.fn(async () => true),
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
            animateHeightFrom: jest.fn(),
            animateIn: jest.fn(),
            animateOut: (_node, _frames, finish) => finish(),
            play: jest.fn((_node, _frames, options) => options?.onEnd?.()),
            stopMotion: jest.fn(),
            prefersReducedMotion: () => true,
            MOTION_EASE_OUT_QUAD: 'linear',
            MOTION_EASE_OUT_CUBIC: 'linear',
            MOTION_FAST: 0,
            MOTION_SURFACE: 0,
            MOTION_SLOW: 0,
            MOTION_POPOVER_CLOSE: 0,
            SPRING_DIALOG: {},
            SPRING_NAVIGATION: {},
            SPRING_SHEET: {},
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-prompt-editor-model.js', () => ({
            createPromptEditorModel: () => ({
                permissions: () => ({ edit: true, rename: true, toggle: true, remove: true, delete: true, reset: false }),
                snapshot: () => ({
                    scope: 'global::Test',
                    prompts: promptRecords,
                    order,
                    character: null,
                    strategy: 'global',
                    counts: { main: 10, custom: 5, runtimeAgents: 7 },
                    tokens: { main: 10, custom: 5, runtimeAgents: 7 },
                    sources: {},
                    error: null,
                    runtime: { identifier: 'runtimeAgents', name: 'In-Chat Agents', marker: true, runtime: true },
                }),
                newDraft: () => ({}),
                save: jest.fn(),
                readUtility: () => '',
                canRestoreUtility: () => false,
                preview: draft => draft.content,
                inspect: () => [],
                sendToAgents: jest.fn(),
                resetDraft: draft => draft,
                remove: jest.fn(),
                delete: jest.fn(),
                reorder: jest.fn(),
            }),
            PROMPT_EDITOR_UTILITY_FIELDS: [],
        }));

        const realStringify = JSON.stringify;
        const stringifySpy = jest.spyOn(JSON, 'stringify');
        try {
            const { initializePromptEditor } = await import('../../../public/scripts/sillybunny-prompt-editor.js');
            const column = document.createElement('div');
            document.body.append(column);
            initializePromptEditor(column);
            await new Promise(resolve => setTimeout(resolve, 25));

            document.dispatchEvent(new CustomEvent('sb:shell-tab-activated', { detail: { shellKey: 'left', tabId: 'editor' } }));
            await new Promise(resolve => setTimeout(resolve, 25));

            expect(flushDeferredRender).toHaveBeenCalledWith({ force: true });
            expect(column.querySelector('[data-prompt-id="main"]')).not.toBeNull();
            expect(column.querySelector('[data-prompt-id="custom"]')).not.toBeNull();
            expect(column.querySelector('[data-prompt-id="runtimeAgents"]')?.textContent).toContain('7');

            const stringifyCalls = stringifySpy.mock.calls.slice();
            stringifySpy.mockRestore();
            const serializedPromptBodies = stringifyCalls.filter(([arg]) => {
                try {
                    return realStringify(arg)?.includes('LARGE_PROMPT_SENTINEL_CONTENT');
                } catch {
                    return false;
                }
            });
            expect(serializedPromptBodies).toHaveLength(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
