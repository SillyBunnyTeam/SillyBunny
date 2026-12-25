/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';
import v8 from 'node:v8';

import * as realConstants from '../../../public/scripts/constants.js';
import { importExtensionsModule } from '../../support/util/extensions-module-harness.js';

if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}
if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = TextEncoder;
}
if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS = {
        ...(globalThis.CSS ?? {}),
        escape: value => String(value).replace(/([^\w-])/g, '\\$1'),
    };
}

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const cachedJQuerySource = readFileSync(pub('lib/jquery-3.5.1.min.js'), 'utf8');

const realEscapeHtml = value => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const realSetValueByPath = (obj, path, value) => {
    const keys = String(path).split('.');
    let cursor = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        if (!cursor[keys[i]] || typeof cursor[keys[i]] !== 'object') {
            cursor[keys[i]] = {};
        }
        cursor = cursor[keys[i]];
    }
    cursor[keys.at(-1)] = value;
};

const realDeleteValueByPath = (obj, path) => {
    const keys = String(path).split('.');
    let cursor = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        if (!cursor?.[keys[i]]) return;
        cursor = cursor[keys[i]];
    }
    if (cursor) delete cursor[keys.at(-1)];
};

function ensureJQuery() {
    if (!window.jQuery) {
        (0, eval)(cachedJQuerySource);
    }
    const $ = window.jQuery;
    if ($.fx) $.fx.off = true;
    globalThis.$ = $;
    globalThis.jQuery = $;
    window.$ = $;
    return $;
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 20) {
    for (let index = 0; index < turns; index++) {
        await Promise.resolve();
    }
}

async function flushTick() {
    await new Promise(resolve => setTimeout(resolve, 0));
    await flushMicrotasks(20);
}

beforeEach(() => {
    Object.defineProperty(globalThis.navigator, 'connection', { value: {}, configurable: true });
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    window.jQuery?.(document).off();
    delete globalThis.__sbBootPrefetch;
    delete globalThis.SillyBunnyShell;
    document.body.replaceChildren();
    document.head.replaceChildren();
});

// Run extensions.js tests before world-info.js tests because importWorldInfoModule mocks public/scripts/extensions.js.
describe('extensions.js fixes', () => {
    test('addExtensionScript removes failed script tags so retries reload, resolves pre-existing scripts, and deduplicates concurrent loads', async () => {
        document.body.innerHTML = '<div id="extensions_details"></div>';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const fetchMock = jest.fn(async (url) => {
            const text = String(url);
            if (text.includes('/api/extensions/discover')) {
                return {
                    ok: true,
                    json: async () => [{
                        name: 'flaky-ext',
                        type: 'system',
                        manifest: { display_name: 'Flaky Ext', loading_order: 1, js: 'index.js' },
                    }],
                };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });

        let attempt = 0;
        let releaseSecond = null;
        const appendedScripts = [];
        const originalAppend = document.body.appendChild.bind(document.body);
        jest.spyOn(document.body, 'appendChild').mockImplementation((node) => {
            const appended = originalAppend(node);
            if (node?.tagName === 'SCRIPT') {
                appendedScripts.push(node);
                attempt++;
                if (attempt === 1) {
                    queueMicrotask(() => node.onerror?.(new Event('error')));
                } else if (attempt === 2) {
                    releaseSecond = () => node.onload?.();
                }
            }
            return appended;
        });

        const { extensions } = await importExtensionsModule({ fetch: fetchMock });

        await extensions.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] },
        }, false, false);
        expect(appendedScripts).toHaveLength(1);
        expect(document.getElementById('flaky-ext-js')).toBeNull();
        expect(document.getElementById('extensions_details').classList.contains('warning')).toBe(true);

        const retryOne = extensions.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] },
        }, false, false);
        const retryTwo = extensions.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] },
        }, false, false);
        await flushMicrotasks(15);
        expect(appendedScripts).toHaveLength(2);
        expect(typeof releaseSecond).toBe('function');

        releaseSecond();
        await Promise.all([retryOne, retryTwo]);
        const loadedScript = document.getElementById('flaky-ext-js');
        expect(loadedScript).not.toBeNull();
        expect(loadedScript.dataset.sbLoaded).toBe('true');

        await extensions.disableExtension('flaky-ext', false);
        await extensions.enableExtension('flaky-ext', false);
        await extensions.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] },
        }, false, false);
        expect(appendedScripts).toHaveLength(2);
        expect(errorSpy).toHaveBeenCalled();
    });

    test('onReinstallClick resolves third-party manifest, strips leading slash on delete, validates protocol, escapes popup HTML, and surfaces install failures', async () => {
        document.body.innerHTML = '<div id="leftSendForm"></div><div id="extensions_details"></div>';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const reloadMock = jest.fn();
        Object.defineProperty(window, 'location', { value: { reload: reloadMock }, configurable: true });

        let installOk = true;
        const deletePayloads = [];
        const installPayloads = [];
        const fetchMock = jest.fn(async (url, init = {}) => {
            const text = String(url);
            if (text.includes('/api/extensions/discover')) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            name: 'third-party/my-ext',
                            type: 'local',
                            manifest: { display_name: 'My Ext', loading_order: 1, homepage: 'https://github.com/SillyBunnyTeam/my-ext' },
                        },
                        {
                            name: 'third-party/evil-proto',
                            type: 'local',
                            manifest: { display_name: 'Evil Proto', loading_order: 2, homepage: 'javascript:alert(1)' },
                        },
                        {
                            name: 'third-party/xss<img src=x>',
                            type: 'local',
                            manifest: { display_name: 'XSS Ext', loading_order: 3, homepage: 'https://github.com/SillyBunnyTeam/xss?q=<b>1</b>' },
                        },
                    ],
                };
            }
            if (text === '/api/extensions/delete') {
                deletePayloads.push(JSON.parse(init.body));
                return { ok: true, text: async () => '' };
            }
            if (text === '/api/extensions/install') {
                installPayloads.push(JSON.parse(init.body));
                if (!installOk) {
                    return { ok: false, status: 500, statusText: 'Install Boom', text: async () => 'Install Boom' };
                }
                return { ok: true, json: async () => ({ display_name: 'My Ext', author: 'SillyBunnyTeam', version: '1.0.0', extensionPath: 'third-party/my-ext', folderName: 'my-ext' }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });

        const { extensions, $, mocks } = await importExtensionsModule({
            fetch: fetchMock,
            utils: { escapeHtml: realEscapeHtml },
        });
        await extensions.initExtensions();
        await extensions.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] },
        }, false, false);

        const wrapper = $('<div class="extensions_info"><div class="extension_block"><button class="btn_reinstall"></button></div></div>');
        wrapper.find('.btn_reinstall').attr('data-name', '/my-ext');
        $(document.body).append(wrapper);
        wrapper.find('.btn_reinstall').trigger('click');
        await flushMicrotasks(25);

        expect(deletePayloads).toEqual([{ extensionName: 'my-ext', global: false }]);
        expect(installPayloads).toEqual([{ url: 'https://github.com/SillyBunnyTeam/my-ext', global: false, branch: '' }]);
        expect(mocks.toastr.success).toHaveBeenCalledWith(expect.stringContaining('reinstalled successfully'));

        deletePayloads.length = 0;
        mocks.callGenericPopup.mockClear();
        mocks.toastr.error.mockClear();
        const evilBtn = $('<button class="btn_reinstall"></button>').attr('data-name', '/evil-proto');
        wrapper.find('.extension_block').append(evilBtn);
        evilBtn.trigger('click');
        await flushMicrotasks(15);

        expect(mocks.callGenericPopup).not.toHaveBeenCalled();
        expect(deletePayloads).toEqual([]);
        expect(mocks.toastr.error).toHaveBeenCalledWith(expect.stringContaining('Cannot find repository URL'));

        mocks.callGenericPopup.mockResolvedValueOnce(0);
        const xssBtn = $('<button class="btn_reinstall"></button>').attr('data-name', '/xss<img src=x>');
        wrapper.find('.extension_block').append(xssBtn);
        xssBtn.trigger('click');
        await flushMicrotasks(15);

        const popupHtml = mocks.callGenericPopup.mock.calls[0][0];
        expect(popupHtml).not.toContain('<img');
        expect(popupHtml).toContain('&lt;img src=x&gt;');

        installOk = false;
        mocks.toastr.success.mockClear();
        mocks.toastr.error.mockClear();
        reloadMock.mockClear();
        wrapper.find('.btn_reinstall').first().trigger('click');
        await flushMicrotasks(25);

        expect(mocks.toastr.success).not.toHaveBeenCalledWith(expect.stringContaining('reinstalled successfully'));
        expect(mocks.toastr.error).toHaveBeenCalledWith(expect.stringContaining('Failed to reinstall'), 'Reinstall failed');
        expect(reloadMock).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalled();
    });

    test('discoverExtensions falls back when prefetch json() throws and preserves disabledExtensions when discovery fails', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        globalThis.__sbBootPrefetch = {
            extensionsDiscover: Promise.resolve({
                ok: true,
                bodyUsed: false,
                json: async () => { throw new SyntaxError('Unexpected end of JSON'); },
            }),
        };
        const fallbackFetch = jest.fn(async (url) => {
            if (String(url) === '/api/extensions/discover?manifests=1') {
                return {
                    ok: true,
                    json: async () => [{ name: 'recovered', type: 'system', manifest: { display_name: 'Recovered', loading_order: 1 } }],
                };
            }
            return { ok: false, status: 500 };
        });

        const first = await importExtensionsModule({ fetch: fallbackFetch });
        await first.extensions.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: ['recovered'] },
        }, false, false);

        expect(fallbackFetch).toHaveBeenCalledWith('/api/extensions/discover?manifests=1');
        expect(first.extensions.findExtension('recovered')).toEqual({ name: 'recovered', enabled: false });

        const failingFetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
        const second = await importExtensionsModule({ fetch: failingFetch });
        await second.extensions.loadExtensionSettings({
            extension_settings: {
                lockedExtensionsUnlockApplied: false,
                disabledExtensions: ['third-party/keep-me', 'vectors'],
            },
        }, false, false);

        expect(second.extensions.extension_settings.disabledExtensions).toEqual(['third-party/keep-me', 'vectors']);
        expect(second.extensions.extension_settings.lockedExtensionsUnlockApplied).toBe(false);
        expect(second.mocks.script.saveSettingsDebounced).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalledWith(expect.any(TypeError));
    });

    test('showExtensionsDetails resets waitingForSave in finally and does not reload when saveSettings resolves false on close', async () => {
        document.body.innerHTML = '<div id="leftSendForm"></div><button id="extensions_details"></button>';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const popupInstances = [];

        const fetchMock = jest.fn(async (url) => {
            if (String(url).includes('/api/extensions/discover')) {
                return {
                    ok: true,
                    json: async () => [
                        { name: 'sample', type: 'system', manifest: { display_name: 'Sample', loading_order: 1 } },
                        { name: 'third-party/bulk-ext', type: 'local', manifest: { display_name: 'Bulk Ext', loading_order: 2 } },
                    ],
                };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });

        let shouldFailSave = true;
        // The real saveSettings catches its own errors and resolves false when `returnResult` is set.
        const saveSettings = jest.fn(async () => !shouldFailSave);
        const reloadMock = jest.fn();
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { ...window.location, reload: reloadMock },
        });

        jest.resetModules();
        const $ = ensureJQuery();
        const toastr = { clear: jest.fn(), error: jest.fn(), info: jest.fn(() => 'toast-1'), success: jest.fn(), warning: jest.fn() };
        globalThis.toastr = toastr;
        window.toastr = toastr;
        globalThis.fetch = fetchMock;

        const showDeferred = deferred();
        class CapturingPopup {
            static util = { popups: [] };
            static show = { confirm: jest.fn(async () => true) };
            constructor(content, _type, _input, options = {}) {
                this.content = content?.get?.(0) ?? document.createElement('div');
                this.dlg = document.createElement('dialog');
                this.options = options;
                this.inputResults = new Map();
                popupInstances.push(this);
            }
            async show() {
                return showDeferred.promise;
            }
        }

        await jest.unstable_mockModule(pub('lib.js'), () => ({ DOMPurify: { sanitize: v => String(v ?? '') }, Popper: { createPopper: () => ({ update: () => {} }) } }));
        await jest.unstable_mockModule(pub('script.js'), () => ({
            CLIENT_VERSION: 'SillyBunny:v1.9.0-dev',
            animation_duration: 0,
            eventSource: { on: jest.fn(), emit: jest.fn(async () => {}) },
            event_types: { EXTENSIONS_FIRST_LOAD: 'first', EXTRAS_CONNECTED: 'extras', EXTENSION_SETTINGS_LOADED: 'loaded', EXTENSION_DISABLED: 'disabled' },
            getChatGeneration: () => 0,
            getRequestHeaders: () => ({}),
            saveSettings,
            saveSettingsDebounced: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({
            POPUP_RESULT: { AFFIRMATIVE: 1 },
            POPUP_TYPE: { CONFIRM: 'confirm', INPUT: 'input', TEXT: 'text' },
            Popup: CapturingPopup,
            callGenericPopup: jest.fn(async () => 1),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({ confirmVerb: () => ({}) }));
        await jest.unstable_mockModule(pub('scripts/templates.js'), () => ({ renderTemplate: () => '', renderTemplateAsync: async () => '' }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/adapters/misc-dialogs.js'), () => ({ installExtensionOptions: () => ({}), switchBranchOptions: () => ({}) }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/status-page.js'), () => ({ setIconBusy: jest.fn(), spinnerMarkup: () => '' }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/adapters/extensions-manager-dialog.js'), () => ({
            adaptExtensionsManager: jest.fn((_root, controls) => {
                if (controls?.toggleAllExtensionsButton) {
                    document.body.append(controls.toggleAllExtensionsButton);
                }
                return {};
            }),
            loadExtensionsManagerStyles: jest.fn(async () => {}),
        }));
        await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
            delay: async () => {},
            deleteValueByPath: realDeleteValueByPath,
            equalsIgnoreCaseAndAccents: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
            escapeHtml: realEscapeHtml,
            sanitizeSelector: v => String(v ?? '').replace(/[^a-z0-9_-]/gi, '_'),
            setValueByPath: realSetValueByPath,
            versionCompare: () => true,
        }));
        await jest.unstable_mockModule(pub('scripts/user.js'), () => ({ isAdmin: () => false }));
        await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
            addLocaleData: jest.fn(),
            getCurrentLocale: () => 'en',
            t: (s, ...v) => Array.isArray(s) ? s.reduce((a, p, i) => a + p + (v[i] ?? ''), '') : String(s ?? ''),
        }));
        await jest.unstable_mockModule(pub('scripts/constants.js'), () => ({ ...realConstants, debounce_timeout: { relaxed: 1 } }));
        await jest.unstable_mockModule(pub('scripts/util/AccountStorage.js'), () => ({ accountStorage: { getItem: () => null, setItem: jest.fn() } }));
        await jest.unstable_mockModule(pub('scripts/util/SimpleMutex.js'), () => ({ SimpleMutex: class SimpleMutex {} }));
        await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({ loadStylesheetAsync: async () => {}, prefetchAsset: jest.fn() }));

        const ext = await import('../../../public/scripts/extensions.js');
        await ext.initExtensions();
        await ext.loadExtensionSettings({ extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] } }, false, false);

        shouldFailSave = false;
        await ext.disableExtension('sample', false);
        shouldFailSave = true;

        $('#extensions_details').trigger('click');
        await flushTick();
        expect(popupInstances).toHaveLength(1);

        const bulkToggleButton = document.querySelector('[title="Bulk toggle third-party extensions."]');
        expect(bulkToggleButton).not.toBeNull();
        bulkToggleButton.click();
        const onClosing = popupInstances[0].options.onClosing;
        expect(await onClosing()).toBe(true);
        expect(toastr.clear).toHaveBeenCalledWith('toast-1');
        expect(toastr.error).toHaveBeenCalledWith('Could not save extension settings. See console for details');

        showDeferred.resolve(null);
        await flushMicrotasks(15);
        expect(reloadMock).not.toHaveBeenCalled();

        const failedSaveCalls = saveSettings.mock.calls.length;
        expect(saveSettings).toHaveBeenLastCalledWith(0, { returnResult: true });

        shouldFailSave = false;
        expect(await onClosing()).toBe(true);
        expect(saveSettings.mock.calls.length).toBe(failedSaveCalls + 1);
        expect(errorSpy).not.toHaveBeenCalled();
    });

    test('initExtensions does not flash an empty wand button and shows it once a visible item appears', async () => {
        document.body.innerHTML = '<div id="leftSendForm"></div>';
        const observeSpy = jest.spyOn(MutationObserver.prototype, 'observe');
        const wandButtonHtml = readFileSync(pub('scripts/templates/wandButton.html'), 'utf8');
        const emptyWandMenuHtml = '<div id="extensionsMenu" style="display: none;"></div>';
        const renderTemplateAsync = jest.fn(async (name) => (name === 'wandButton' ? wandButtonHtml : name === 'wandMenu' ? emptyWandMenuHtml : ''));

        jest.resetModules();
        ensureJQuery();
        globalThis.toastr = { clear: jest.fn(), error: jest.fn(), info: jest.fn(), success: jest.fn(), warning: jest.fn() };
        window.toastr = globalThis.toastr;
        window.requestAnimationFrame = cb => { cb(); return 1; };

        await jest.unstable_mockModule(pub('lib.js'), () => ({ DOMPurify: { sanitize: v => String(v ?? '') }, Popper: { createPopper: () => ({ update: () => {} }) } }));
        await jest.unstable_mockModule(pub('script.js'), () => ({
            CLIENT_VERSION: 'SillyBunny:v1.9.0-dev',
            animation_duration: 0,
            eventSource: { on: jest.fn(), emit: jest.fn(async () => {}) },
            event_types: { APP_READY: 'app_ready' },
            getChatGeneration: () => 0,
            getRequestHeaders: () => ({}),
            saveSettings: jest.fn(async () => {}),
            saveSettingsDebounced: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({ POPUP_RESULT: { AFFIRMATIVE: 1 }, POPUP_TYPE: { CONFIRM: 2 }, Popup: class Popup {}, callGenericPopup: jest.fn() }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({ confirmVerb: () => ({}) }));
        await jest.unstable_mockModule(pub('scripts/templates.js'), () => ({ renderTemplate: () => '', renderTemplateAsync }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/adapters/misc-dialogs.js'), () => ({ installExtensionOptions: () => ({}), switchBranchOptions: () => ({}) }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/status-page.js'), () => ({ setIconBusy: jest.fn(), spinnerMarkup: () => '' }));
        await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
            delay: async () => {},
            deleteValueByPath: realDeleteValueByPath,
            equalsIgnoreCaseAndAccents: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
            escapeHtml: realEscapeHtml,
            sanitizeSelector: v => String(v ?? ''),
            setValueByPath: realSetValueByPath,
            versionCompare: () => true,
        }));
        await jest.unstable_mockModule(pub('scripts/user.js'), () => ({ isAdmin: () => false }));
        await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({ addLocaleData: jest.fn(), getCurrentLocale: () => 'en', t: s => (Array.isArray(s) ? s.join('') : String(s ?? '')) }));
        await jest.unstable_mockModule(pub('scripts/constants.js'), () => ({ ...realConstants, debounce_timeout: { relaxed: 1 } }));
        await jest.unstable_mockModule(pub('scripts/util/AccountStorage.js'), () => ({ accountStorage: { getItem: () => null, setItem: jest.fn() } }));
        await jest.unstable_mockModule(pub('scripts/util/SimpleMutex.js'), () => ({ SimpleMutex: class SimpleMutex {} }));
        await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({ loadStylesheetAsync: async () => {}, prefetchAsset: jest.fn() }));

        const ext = await import('../../../public/scripts/extensions.js');
        await ext.initExtensions();

        const button = document.getElementById('extensionsMenuButton');
        const menu = document.getElementById('extensionsMenu');
        expect(button.style.display).toBe('none');
        expect(observeSpy).toHaveBeenCalledWith(menu, expect.objectContaining({
            childList: true,
            attributes: true,
        }));

        const item = document.createElement('div');
        item.textContent = 'Tool';
        menu.append(item);
        await flushTick();
        expect(button.style.display).not.toBe('none');
    });

    test('escapes extension names in HTML/popups, escapes CSS selectors for special names, clears move spinner in finally, and guards version checks', async () => {
        document.body.innerHTML = '<div id="leftSendForm"></div><button id="extensions_details"></button>';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const trickyExt = 'third-party/ext"quote]123<img src=x>';
        const trickyExternalId = '/ext"quote]123<img src=x>';

        let versionResponseMode = '500';
        const fetchMock = jest.fn(async (url) => {
            const text = String(url);
            if (text.includes('/api/extensions/discover')) {
                return {
                    ok: true,
                    json: async () => [{
                        name: trickyExt,
                        type: 'local',
                        manifest: {
                            display_name: 'Tricky <img src=x onerror=1>',
                            version: '1.0<b>2</b>',
                            loading_order: 1,
                            auto_update: true,
                            homepage: 'https://github.com/SillyBunnyTeam/tricky',
                        },
                    }],
                };
            }
            if (text === '/api/extensions/version') {
                if (versionResponseMode === '500') {
                    return { ok: false, status: 500, json: async () => ({}) };
                }
                if (versionResponseMode === 'empty') {
                    return { ok: true, json: async () => ({}) };
                }
                return {
                    ok: true,
                    json: async () => ({
                        isUpToDate: false,
                        currentBranchName: 'main',
                        currentCommitHash: 'abcdef123456',
                        remoteUrl: 'https://github.com/SillyBunnyTeam/tricky',
                    }),
                };
            }
            if (text === '/api/extensions/move') {
                throw new Error('move network error');
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });

        jest.resetModules();
        const setIconBusy = jest.fn();
        const popupInstances = [];
        const $ = ensureJQuery();
        const toastr = { clear: jest.fn(), error: jest.fn(), info: jest.fn(), success: jest.fn(), warning: jest.fn() };
        globalThis.toastr = toastr;
        window.toastr = toastr;
        globalThis.fetch = fetchMock;

        const popupShowConfirm = jest.fn(async () => true);
        class PopupSpy {
            static util = { popups: [] };
            static show = { confirm: popupShowConfirm };
            constructor(content, _type, _input, options = {}) {
                this.content = content?.get?.(0) ?? document.createElement('div');
                this.dlg = document.createElement('dialog');
                this.options = options;
                popupInstances.push(this);
                document.body.append(this.content);
            }
            async show() { return null; }
        }

        await jest.unstable_mockModule(pub('lib.js'), () => ({ DOMPurify: { sanitize: v => String(v ?? '') }, Popper: { createPopper: () => ({ update: () => {} }) } }));
        await jest.unstable_mockModule(pub('script.js'), () => ({
            CLIENT_VERSION: 'SillyBunny:v1.9.0-dev',
            animation_duration: 0,
            eventSource: { on: jest.fn(), emit: jest.fn(async () => {}) },
            event_types: { EXTENSIONS_FIRST_LOAD: 'first', EXTRAS_CONNECTED: 'extras', EXTENSION_SETTINGS_LOADED: 'loaded' },
            getChatGeneration: () => 0,
            getRequestHeaders: () => ({}),
            saveSettings: jest.fn(async () => {}),
            saveSettingsDebounced: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({ POPUP_RESULT: { AFFIRMATIVE: 1 }, POPUP_TYPE: { CONFIRM: 2, TEXT: 1 }, Popup: PopupSpy, callGenericPopup: jest.fn() }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({ confirmVerb: () => ({}) }));
        await jest.unstable_mockModule(pub('scripts/templates.js'), () => ({ renderTemplate: () => '', renderTemplateAsync: async () => '' }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/adapters/misc-dialogs.js'), () => ({ installExtensionOptions: () => ({}), switchBranchOptions: () => ({}) }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/status-page.js'), () => ({ setIconBusy, spinnerMarkup: () => '' }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/adapters/extensions-manager-dialog.js'), () => ({
            adaptExtensionsManager: jest.fn((_root, controls) => {
                document.body.append(controls.toggleAllExtensionsButton, controls.restoreBulkToggledExtensionsButton);
                return {};
            }),
            loadExtensionsManagerStyles: jest.fn(async () => {}),
        }));
        await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
            delay: async () => {},
            deleteValueByPath: realDeleteValueByPath,
            equalsIgnoreCaseAndAccents: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
            escapeHtml: realEscapeHtml,
            sanitizeSelector: v => String(v ?? '').replace(/[^a-z0-9_-]/gi, '_'),
            setValueByPath: realSetValueByPath,
            versionCompare: () => true,
        }));
        await jest.unstable_mockModule(pub('scripts/user.js'), () => ({ isAdmin: () => true }));
        await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
            addLocaleData: jest.fn(),
            getCurrentLocale: () => 'en',
            t: (s, ...v) => Array.isArray(s) ? s.reduce((a, p, i) => a + p + (v[i] ?? ''), '') : String(s ?? ''),
        }));
        await jest.unstable_mockModule(pub('scripts/constants.js'), () => ({ ...realConstants, debounce_timeout: { relaxed: 1 } }));
        await jest.unstable_mockModule(pub('scripts/util/AccountStorage.js'), () => ({ accountStorage: { getItem: () => null, setItem: jest.fn() } }));
        await jest.unstable_mockModule(pub('scripts/util/SimpleMutex.js'), () => ({ SimpleMutex: class SimpleMutex {} }));
        await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({ loadStylesheetAsync: async () => {}, prefetchAsset: jest.fn() }));

        const ext = await import('../../../public/scripts/extensions.js');
        await ext.initExtensions();
        await ext.loadExtensionSettings({
            extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [], notifyUpdates: true },
        }, false, false);

        jest.useFakeTimers();
        ext.doDailyExtensionUpdatesCheck();
        jest.runOnlyPendingTimers();
        await flushMicrotasks(20);
        expect(toastr.info).not.toHaveBeenCalled();

        versionResponseMode = 'empty';
        ext.doDailyExtensionUpdatesCheck();
        jest.runOnlyPendingTimers();
        await flushMicrotasks(20);
        expect(toastr.info).not.toHaveBeenCalled();
        jest.useRealTimers();

        versionResponseMode = 'outdated';
        $('#extensions_details').trigger('click');
        await flushTick();

        const content = popupInstances[0].content;
        expect(content.querySelector('img')).toBeNull();
        expect(content.querySelector('.extension_name').textContent).toBe('Tricky <img src=x onerror=1>');
        const block = content.querySelector('.extension_block');
        expect(block.getAttribute('data-name')).toBe(trickyExternalId);
        expect(block.querySelector('.btn_update').classList.contains('displayNone')).toBe(false);
        expect(block.querySelector('.extension_version').textContent).toContain('(main-abcdef1)');

        const toggleInput = block.querySelector('.extension_toggle input');
        expect(toggleInput.checked).toBe(true);
        document.querySelector('[title="Bulk toggle third-party extensions."]').click();
        expect(toggleInput.checked).toBe(false);
        document.querySelector('.fa-arrow-right-rotate').click();
        expect(toggleInput.checked).toBe(true);

        const moveBtn = block.querySelector('.btn_move');
        const moveIcon = moveBtn.querySelector('i');
        $(moveBtn).trigger('click');
        await flushMicrotasks(25);

        expect(popupShowConfirm).toHaveBeenCalledWith(
            'Move extension',
            expect.stringContaining('&lt;img src=x&gt;'),
            expect.anything(),
        );
        expect(setIconBusy).toHaveBeenNthCalledWith(1, moveIcon, true);
        expect(setIconBusy).toHaveBeenLastCalledWith(moveIcon, false);
        expect(moveBtn.disabled).toBe(false);
        expect(errorSpy).toHaveBeenCalled();
    });

    test('dedupe keeps distinct drawers sharing a wrapper class, catches debounced metadata save rejections, and tolerates corrupt json_data', async () => {
        document.body.innerHTML = `
            <div id="extensions_settings">
                <div class="shared-wrapper"><input id="ext_a_enabled" name="ext_a"></div>
                <div class="shared-wrapper"><input id="ext_b_enabled" name="ext_b"></div>
                <div class="shared-wrapper"></div>
                <div class="shared-wrapper"></div>
                <div class="shared-wrapper"><input id="ext_a_enabled" name="ext_a"></div>
            </div>
        `;
        window.requestAnimationFrame = cb => { cb(); return 1; };
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const fetchMock = jest.fn(async (url) => {
            if (String(url).includes('/api/extensions/discover')) {
                return { ok: true, json: async () => [] };
            }
            if (String(url) === '/api/characters/merge-attributes') {
                return { ok: true, json: async () => ({ updated: ['broken.png'], skipped: [], failed: [] }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        });

        const { extensions } = await importExtensionsModule({
            fetch: fetchMock,
            utils: {
                setValueByPath: realSetValueByPath,
                deleteValueByPath: realDeleteValueByPath,
                escapeHtml: realEscapeHtml,
            },
        });
        await extensions.loadExtensionSettings({ extension_settings: { lockedExtensionsUnlockApplied: true, disabledExtensions: [] } }, false, false);

        const remaining = [...document.querySelectorAll('#extensions_settings > .shared-wrapper')];
        expect(remaining).toHaveLength(4);
        expect(document.querySelectorAll('#ext_a_enabled')).toHaveLength(1);
        expect(document.querySelectorAll('#ext_b_enabled')).toHaveLength(1);

        jest.useFakeTimers();
        const saveMetadata = jest.fn(async () => { throw new Error('metadata boom'); });
        const character = { avatar: 'broken.png', data: { extensions: {} }, json_data: '{not valid json' };
        extensions.setExtensionContextGetter(() => ({
            groupId: null,
            characterId: 0,
            chatId: 'chat-1',
            characters: [character],
            saveMetadata,
        }));

        extensions.saveMetadataDebounced();
        jest.runOnlyPendingTimers();
        await flushMicrotasks(15);
        expect(saveMetadata).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith('Failed to save metadata:', expect.any(Error));
        jest.useRealTimers();

        await expect(extensions.writeExtensionField(0, 'myPlugin', { ok: true }, { throwOnError: true })).resolves.toBe(true);
        expect(character.data.extensions.myPlugin).toEqual({ ok: true });
        expect(character.json_data).toBe('{not valid json');

        const bulkResult = await extensions.writeExtensionFieldBulk(['broken.png'], 'bulkKey', 42);
        expect(bulkResult.updated).toEqual(['broken.png']);
        expect(character.data.extensions.bulkKey).toBe(42);
        expect(warnSpy).toHaveBeenCalled();
    });
});
