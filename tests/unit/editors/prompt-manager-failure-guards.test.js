/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import { EventEmitter } from '../../../public/lib/eventemitter.js';
import { event_types } from '../../../public/scripts/events.js';

const resolvePublic = relativePath => fileURLToPath(new URL(`../../../public/${relativePath}`, import.meta.url));
const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;

// jsdom has neither of these, and PromptManager reads them while it is constructed and while it imports a prompt order.
if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}
window.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
});

function ensureJQueryForPromptManager() {
    if (typeof globalThis.$ !== 'function' || !globalThis.$.fn) {
        const jquerySource = readFileSync(resolvePublic('lib/jquery-3.5.1.min.js'), 'utf8');
        (0, eval)(jquerySource);
    }
    if (globalThis.$.fx) {
        globalThis.$.fx.off = true;
    }
    globalThis.$.fn.select2 = function () { return this; };
}

async function flushMicrotasks(count = 10) {
    for (let i = 0; i < count; i++) {
        await Promise.resolve();
    }
}

async function flushTimersAndMicrotasks() {
    for (let i = 0; i < 4; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.innerHTML = '';
    globalThis.ResizeObserver = OriginalResizeObserver;
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
    if (typeof window !== 'undefined' && window.jQuery) {
        window.jQuery(document).off();
    }
    if (globalThis.CSS) {
        globalThis.CSS.supports = () => true;
    }
    if (typeof window !== 'undefined') {
        window.matchMedia = () => ({
            matches: false,
            addEventListener: () => {},
            removeEventListener: () => {},
        });
    }
});

describe('PromptManager.js fixes', () => {
    async function loadPromptManagerRuntime({ waitImpl, sourceTokenCountsImpl, renderTemplateImpl } = {}) {
        jest.resetModules();
        ensureJQueryForPromptManager();

        const eventSource = new EventEmitter();
        const waitUntilConditionMock = jest.fn(waitImpl ?? (async () => true));
        const getPromptSourceTokenCountsMock = jest.fn(sourceTokenCountsImpl ?? (async (prompts) => Object.fromEntries(prompts.map(p => [p.identifier, 12]))));
        const renderTemplateMock = jest.fn(renderTemplateImpl ?? (async (name, data) => {
            if (name === 'promptManagerHeader') {
                return `<div class="pm-header"></div><ul id="${data.prefix}prompt_manager_list"></ul><div class="${data.prefix}prompt_manager_footer_slot"></div>`;
            }
            if (name === 'promptManagerFooter') {
                return `<div class="${data.prefix}prompt_manager_footer"><select id="${data.prefix}prompt_manager_footer_append_prompt">${data.promptsHtml}</select><button class="menu_button"></button><button class="menu_button"></button><button class="caution"></button><button id="prompt-manager-import"></button><button id="prompt-manager-export"></button><button class="menu_button"></button></div>`;
            }
            if (name === 'promptManagerListHeader') {
                return '<li class="pm-list-header"></li>';
            }
            return '';
        }));

        class FakeMessage {}
        class FakeTokenHandler {
            getCounts() { return {}; }
            getTotal() { return 0; }
            resetCounts() {}
            async countUntrackedAsync() { return 0; }
        }
        const popupMock = {
            Popup: { show: { confirm: jest.fn(async () => 1) } },
            POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
        };
        const storage = new Map();

        await jest.unstable_mockModule(resolvePublic('lib.js'), () => ({
            DOMPurify: { sanitize: value => String(value ?? '') },
        }));
        await jest.unstable_mockModule(resolvePublic('script.js'), () => ({
            event_types,
            eventSource,
            is_send_press: false,
            main_api: 'openai',
            saveSettingsDebounced: jest.fn(),
            substituteParams: text => String(text ?? ''),
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/group-chats.js'), () => ({
            is_group_generating: false,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/openai.js'), () => ({
            getCurrentOpenAIPresetPromptOrder: () => [],
            Message: FakeMessage,
            TokenHandler: FakeTokenHandler,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/power-user.js'), () => ({
            power_user: { prompt_manager_drag_locked: false },
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/utils.js'), () => ({
            debounce: fn => fn,
            waitUntilCondition: waitUntilConditionMock,
            escapeHtml: str => String(str ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            uuidv4: () => 'uuid-test',
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/constants.js'), () => ({
            debounce_timeout: { relaxed: 0, quick: 0 },
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/templates.js'), () => ({
            renderTemplateAsync: renderTemplateMock,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/popup.js'), () => popupMock);
        await jest.unstable_mockModule(resolvePublic('scripts/i18n.js'), () => ({
            t: (strings, ...values) => (Array.isArray(strings)
                ? strings.reduce((out, part, idx) => out + part + (values[idx] ?? ''), '')
                : String(strings ?? '')),
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/RossAscends-mods.js'), () => ({
            isMobile: () => false,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/util/AccountStorage.js'), () => ({
            accountStorage: {
                getItem: key => (storage.has(key) ? storage.get(key) : null),
                setItem: (key, value) => storage.set(key, String(value)),
            },
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/prompt-token-counts.js'), () => ({
            createCommentOnlyContentCheck: () => () => false,
            getPromptDisplayTokenCounts: () => ({}),
            getPromptSourceTokenCounts: getPromptSourceTokenCountsMock,
            getRuntimePreparedPromptContent: () => null,
            mergePromptTokenCounts: (source, runtime) => ({ ...source, ...runtime }),
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/variables.js'), () => ({
            deleteGlobalVariable: jest.fn(),
            deleteLocalVariable: jest.fn(),
        }));

        const { PromptManager } = await import('../../../public/scripts/PromptManager.js');
        return {
            PromptManager,
            mocks: { popup: popupMock },
            waitUntilConditionMock,
            getPromptSourceTokenCountsMock,
            renderTemplateMock,
        };
    }

    function mountPromptManagerDom() {
        document.body.innerHTML = `
            <input id="openai_max_context" type="number" value="4096" />
            <input id="openai_max_tokens" type="number" value="256" />
            <textarea id="main_prompt_quick_edit_textarea"></textarea>
            <textarea id="nsfw_prompt_quick_edit_textarea"></textarea>
            <textarea id="jailbreak_prompt_quick_edit_textarea"></textarea>
            <div id="quick-edit-container"></div>
            <div class="sb-shell-panel sb-shell-panel-active">
                <div class="sb-shell-panel-scroller">
                    <div id="completion_prompt_manager">
                        <ul id="completion_prompt_manager_list"></ul>
                    </div>
                </div>
            </div>
            <div class="sb-shell-scroller">
                <div id="completion_prompt_manager_popup" style="display:none">
                    <div id="completion_prompt_manager_popup_tabs"></div>
                    <div id="completion_prompt_manager_popup_edit">
                        <input id="completion_prompt_manager_popup_entry_form_name" value="" />
                        <select id="completion_prompt_manager_popup_entry_form_role"><option value="system">system</option></select>
                        <textarea id="completion_prompt_manager_popup_entry_form_prompt">Prompt text</textarea>
                        <div id="completion_prompt_manager_depth_block"><input id="completion_prompt_manager_popup_entry_form_injection_depth" value="4" /></div>
                        <div id="completion_prompt_manager_order_block"><input id="completion_prompt_manager_popup_entry_form_injection_order" value="100" /></div>
                        <select id="completion_prompt_manager_popup_entry_form_injection_position"><option value="0">0</option></select>
                        <div id="completion_prompt_manager_forbid_overrides_block"><input id="completion_prompt_manager_popup_entry_form_forbid_overrides" type="checkbox" /></div>
                        <select id="completion_prompt_manager_popup_entry_form_injection_trigger"></select>
                        <div id="completion_prompt_manager_popup_entry_source_block"><span id="completion_prompt_manager_popup_entry_source"></span></div>
                        <button id="completion_prompt_manager_popup_entry_form_save" type="button"></button>
                        <button id="completion_prompt_manager_popup_entry_form_reset" type="button"></button>
                        <button id="completion_prompt_manager_popup_entry_form_close" type="button"></button>
                    </div>
                    <div id="completion_prompt_manager_popup_inspect">
                        <div id="completion_prompt_manager_popup_entry_form_inspect_list"></div>
                        <button id="completion_prompt_manager_popup_inspect_close_button" type="button"></button>
                    </div>
                    <div id="completion_prompt_manager_popup_preview">
                        <button id="completion_prompt_manager_popup_preview_close_button" type="button"></button>
                    </div>
                    <button id="completion_prompt_manager_popup_close_button" type="button"></button>
                </div>
            </div>
        `;
        document.querySelector('.sb-shell-panel-scroller').scrollTo = jest.fn();
    }

    function createManager(PromptManager, { strategy = 'global', prompts, promptOrder } = {}) {
        const manager = new PromptManager();
        manager.init({
            prefix: 'completion_',
            containerIdentifier: 'completion_prompt_manager',
            listIdentifier: 'completion_prompt_manager_list',
            promptOrder: { strategy, dummyId: 100001 },
            warningTokenThreshold: 1500,
            dangerTokenThreshold: 500,
            defaultPrompts: {},
            version: 1,
        }, {
            prompts: prompts ?? [
                { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Hello', system_prompt: true, marker: false },
                { identifier: 'custom-1', name: 'Custom 1', role: 'system', content: 'Body 1', system_prompt: false, marker: false },
                { identifier: 'custom-2', name: 'Custom 2', role: 'system', content: 'Body 2', system_prompt: false, marker: false },
            ],
            prompt_order: promptOrder ?? [
                {
                    character_id: 100001,
                    order: [
                        { identifier: 'main', enabled: true },
                        { identifier: 'custom-1', enabled: true },
                        { identifier: 'custom-2', enabled: true },
                    ],
                },
            ],
            openai_max_context: 4096,
            openai_max_tokens: 256,
        });
        manager.activeCharacter = { id: 100001, name: 'TestChar' };
        manager.tokenHandler = {
            getCounts: () => ({}),
            getTotal: () => 0,
            resetCounts: () => {},
            countUntrackedAsync: async () => 12,
        };
        manager.saveServiceSettings = jest.fn(async () => {});
        manager.tryGenerate = jest.fn(async () => {});
        manager.updatePromptPreview = jest.fn();
        return manager;
    }

    test('createQuickEdit, loadMessagesIntoInspectForm, and renderPromptManager prevent stored XSS', async () => {
        const { PromptManager } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        const hostileId = '"><img src=x onerror=alert(1) data-xss="id">';
        const hostileContent = '</textarea><img src=x onerror=alert(1) data-xss="content">';
        const manager = createManager(PromptManager, {
            prompts: [
                { identifier: 'main', name: 'Main', role: 'system', content: 'safe', system_prompt: true, marker: false },
                { identifier: 'nsfw', name: 'NSFW', role: 'system', content: '', system_prompt: true, marker: false },
                { identifier: 'jailbreak', name: 'JB', role: 'system', content: '', system_prompt: true, marker: false },
                { identifier: 'quick-xss', name: 'Quick', role: 'system', content: hostileContent, system_prompt: false, marker: false },
                { identifier: hostileId, name: 'Hostile', role: 'system', content: 'safe', system_prompt: false, marker: false },
            ],
        });

        manager.createQuickEdit('quick-xss', '<img src=x onerror=alert(1) data-xss="title">');
        const quickContainer = document.getElementById('quick-edit-container');
        expect(quickContainer.querySelector('[data-xss]')).toBeNull();
        expect(quickContainer.querySelector('img')).toBeNull();
        expect(quickContainer.querySelector('textarea').value).toBe(hostileContent);

        manager.loadMessagesIntoInspectForm({
            getCollection: () => [{
                displayName: '<b>Title</b>',
                role: '<img src=x onerror=alert(1) data-xss="role">',
                content: '<script>alert(1)</script>',
                getTokens: () => 42,
            }],
        });
        const inspectList = document.getElementById('completion_prompt_manager_popup_entry_form_inspect_list');
        expect(inspectList.querySelector('img')).toBeNull();
        expect(inspectList.querySelector('script')).toBeNull();
        expect(inspectList.querySelector('span').textContent).toContain('Role: <img src=x onerror=alert(1) data-xss="role">');

        await manager.renderPromptManager(manager.renderRequestId);
        const footerSelect = document.getElementById('completion_prompt_manager_footer_append_prompt');
        expect(document.getElementById('completion_prompt_manager').querySelector('img')).toBeNull();
        expect(Array.from(footerSelect.querySelectorAll('option')).map(o => o.value)).toContain(hostileId);
    });

    test('import truncates trailing prompt_order entries when importing a shorter order', async () => {
        const { PromptManager } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        globalThis.toastr = { warning: jest.fn(), success: jest.fn() };
        const manager = createManager(PromptManager, {
            promptOrder: [{
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'custom-1', enabled: true },
                    { identifier: 'custom-2', enabled: true },
                    { identifier: 'trailing-a', enabled: true },
                    { identifier: 'trailing-b', enabled: false },
                ],
            }],
        });
        const originalRef = manager.getPromptOrderForCharacter({ id: 100001 });

        manager.import({
            version: 1,
            type: 'global',
            data: {
                prompts: [{ identifier: 'imported', name: 'Imported', role: 'system', content: 'New', system_prompt: false, marker: false }],
                prompt_order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'imported', enabled: true },
                ],
            },
        });

        expect(manager.getPromptOrderForCharacter({ id: 100001 })).toBe(originalRef);
        expect(originalRef).toEqual([
            { identifier: 'main', enabled: true },
            { identifier: 'imported', enabled: true },
        ]);

        const charManager = createManager(PromptManager, {
            strategy: 'character',
            promptOrder: [{
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'custom-1', enabled: true },
                    { identifier: 'trailing-c', enabled: false },
                ],
            }],
        });
        charManager.import({
            version: 1,
            type: 'character',
            data: {
                prompts: [],
                prompt_order: [{ identifier: 'main', enabled: true }],
            },
        });
        expect(charManager.getPromptOrderForCharacter(charManager.activeCharacter)).toEqual([
            { identifier: 'main', enabled: true },
        ]);
    });

    test('showPopup cancels 240ms focus and 250ms mobile scroll timers on hidePopup and area switches', async () => {
        jest.useFakeTimers();
        const { PromptManager } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        window.matchMedia = query => ({
            matches: query === '(max-width: 768px)',
            addEventListener: () => {},
            removeEventListener: () => {},
        });
        const resetEvents = [];
        const onReset = () => resetEvents.push(true);
        window.addEventListener('sb-mobile-viewport-reset', onReset);

        try {
            const manager = createManager(PromptManager);
            manager.isDesktopSplitLayout = () => false;

            const textarea = document.getElementById('completion_prompt_manager_popup_entry_form_prompt');
            const previewClose = document.getElementById('completion_prompt_manager_popup_preview_close_button');

            manager.showPopup('edit');
            manager.hidePopup();
            resetEvents.length = 0;
            document.body.focus();
            jest.advanceTimersByTime(300);

            expect(document.activeElement).not.toBe(textarea);
            expect(resetEvents).toHaveLength(0);

            manager.showPopup('edit');
            manager.showPopup('preview');
            jest.advanceTimersByTime(240);
            expect(document.activeElement).toBe(previewClose);
            expect(document.activeElement).not.toBe(textarea);
        } finally {
            window.removeEventListener('sb-mobile-viewport-reset', onReset);
        }
    });

    test('render coalesces overlapping waitUntilCondition pollers, re-checks hidden surface after wait, and catches tryGenerate rejections', async () => {
        const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        let resolveWait;
        const { PromptManager, waitUntilConditionMock } = await loadPromptManagerRuntime({
            waitImpl: () => new Promise(resolve => { resolveWait = resolve; }),
        });
        mountPromptManagerDom();
        const manager = createManager(PromptManager);

        manager.render(true);
        manager.render(true);
        manager.render(true);
        expect(waitUntilConditionMock).toHaveBeenCalledTimes(1);

        document.querySelector('.sb-shell-panel').classList.remove('sb-shell-panel-active');
        resolveWait(true);
        await flushTimersAndMicrotasks();

        expect(manager.tryGenerate).not.toHaveBeenCalled();
        expect(manager.pendingDeferredRender).toEqual({ afterTryGenerate: true });

        document.querySelector('.sb-shell-panel').classList.add('sb-shell-panel-active');
        const unhandled = [];
        const onUnhandled = reason => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            waitUntilConditionMock.mockImplementation(async () => true);
            manager.tryGenerate = jest.fn(async () => { throw new Error('dry-run failed'); });
            const renderPmSpy = jest.spyOn(manager, 'renderPromptManager');

            manager.flushDeferredRender({ force: false });
            await flushTimersAndMicrotasks();

            expect(manager.tryGenerate).toHaveBeenCalledTimes(1);
            expect(renderPmSpy).toHaveBeenCalledTimes(1);
            expect(consoleErrorSpy).toHaveBeenCalled();
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });

    test('populateSourcePromptTokenCounts passes normal generationType and discards stale async writes', async () => {
        const deferreds = [];
        const { PromptManager, getPromptSourceTokenCountsMock } = await loadPromptManagerRuntime({
            sourceTokenCountsImpl: (prompts) => new Promise(resolve => {
                deferreds.push({ prompts, resolve });
            }),
        });
        mountPromptManagerDom();
        const manager = createManager(PromptManager, {
            prompts: [
                { identifier: 'normal-scoped', name: 'Normal Scoped', role: 'system', content: 'Normal text', injection_trigger: ['normal'], system_prompt: false, marker: false },
                { identifier: 'impersonate-only', name: 'Impersonate Only', role: 'system', content: 'Imp text', injection_trigger: ['impersonate'], system_prompt: false, marker: false },
            ],
            promptOrder: [{
                character_id: 100001,
                order: [
                    { identifier: 'normal-scoped', enabled: true },
                    { identifier: 'impersonate-only', enabled: true },
                ],
            }],
        });

        manager.renderRequestId = 1;
        const slowFirstPass = manager.populateSourcePromptTokenCounts(1);
        expect(getPromptSourceTokenCountsMock).toHaveBeenCalledTimes(1);
        expect(deferreds[0].prompts.map(p => p.identifier)).toEqual(['normal-scoped']);

        manager.renderRequestId = 2;
        const fastSecondPass = manager.populateSourcePromptTokenCounts(2);
        deferreds[1].resolve({ 'normal-scoped': 99 });
        await fastSecondPass;
        expect(manager.sourcePromptTokenCounts).toEqual({ 'normal-scoped': 99 });
        expect(manager.sourcePromptTokenUsage).toBe(99);

        deferreds[0].resolve({ 'normal-scoped': 1 });
        await slowFirstPass;
        expect(manager.sourcePromptTokenCounts).toEqual({ 'normal-scoped': 99 });
        expect(manager.sourcePromptTokenUsage).toBe(99);
    });

    test('handleDeletePrompt captures selection before dialog, awaits confirmation, getPromptIndexById returns null when missing, handleToggle guards null, and sortable destroys before re-init', async () => {
        const { PromptManager, mocks } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        const manager = createManager(PromptManager);

        expect(manager.getPromptIndexById('main')).toBe(0);
        expect(manager.getPromptIndexById('does-not-exist')).toBeNull();

        const runtimeRow = document.createElement('li');
        runtimeRow.className = 'completion_prompt_manager_prompt';
        runtimeRow.dataset.pmIdentifier = 'missing-entry';
        const toggleButton = document.createElement('span');
        runtimeRow.append(toggleButton);
        document.body.append(runtimeRow);
        expect(() => manager.handleToggle({ target: toggleButton, preventDefault: () => {}, stopPropagation: () => {} })).not.toThrow();

        const sortableCalls = [];
        globalThis.$.fn.sortable = function (arg) {
            sortableCalls.push(arg);
            if (arg === 'destroy') {
                this.removeData('ui-sortable').removeClass('ui-sortable');
            } else if (typeof arg === 'object') {
                this.data('ui-sortable', { active: true }).addClass('ui-sortable');
            }
            return this;
        };
        await manager.renderPromptManager(manager.renderRequestId);
        manager.makeDraggable();
        expect(sortableCalls.map(arg => (typeof arg === 'object' ? 'init' : arg))).toEqual(['init', 'enable']);

        sortableCalls.length = 0;
        manager.makeDraggable();
        expect(sortableCalls.map(arg => (typeof arg === 'object' ? 'init' : arg))).toEqual(['destroy', 'init', 'enable']);

        sortableCalls.length = 0;
        await manager.renderPromptManager(manager.renderRequestId);
        expect(sortableCalls).toEqual(['destroy']);

        const select = document.getElementById('completion_prompt_manager_footer_append_prompt');
        select.value = 'custom-1';
        let resolveConfirm;
        mocks.popup.Popup.show.confirm.mockImplementationOnce(() => new Promise(resolve => { resolveConfirm = resolve; }));

        let deleteResolved = false;
        const deleting = manager.handleDeletePrompt().then(result => {
            deleteResolved = true;
            return result;
        });
        await flushMicrotasks();
        expect(deleteResolved).toBe(false);

        select.value = 'custom-2';
        resolveConfirm(1);
        await expect(deleting).resolves.toBe(true);
        expect(manager.getPromptById('custom-1')).toBeNull();
        expect(manager.getPromptById('custom-2')).not.toBeNull();
    });
});
