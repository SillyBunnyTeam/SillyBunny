/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';
import v8 from 'node:v8';

import * as realConstants from '../../public/scripts/constants.js';
import { event_types } from '../../public/scripts/events.js';
import { importExtensionsModule } from '../util/extensions-module-harness.js';
import { importWorldInfoModule } from '../util/world-info-module-harness.js';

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

const pub = relative => fileURLToPath(new URL(`../../public/${relative}`, import.meta.url));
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

// Keep extensions-manager-dialog.js first so it runs with its real module before extensions.js tests mock it.
describe('extensions-manager-dialog.js Wave 4 fixes', () => {
    test('toggle-closing a header action menu leaves aria-expanded false and failed stylesheet load retries on next call', async () => {
        jest.resetModules();
        window.matchMedia = jest.fn(() => ({
            matches: false,
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        }));
        window.requestAnimationFrame = cb => { cb(); return 1; };

        const loadStylesheetAsync = jest.fn()
            .mockRejectedValueOnce(new Error('network blip'))
            .mockResolvedValueOnce(undefined);

        await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({ loadStylesheetAsync }));
        await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
            t: s => (Array.isArray(s) ? s.join('') : String(s ?? '')),
            translate: v => String(v ?? ''),
        }));

        const { adaptExtensionsManager, loadExtensionsManagerStyles } = await import('../../public/scripts/sillybunny-editor/adapters/extensions-manager-dialog.js');

        await expect(loadExtensionsManagerStyles()).rejects.toThrow('network blip');
        await expect(loadExtensionsManagerStyles()).resolves.toBeUndefined();
        expect(loadStylesheetAsync).toHaveBeenCalledTimes(2);
        await expect(loadExtensionsManagerStyles()).resolves.toBeUndefined();
        expect(loadStylesheetAsync).toHaveBeenCalledTimes(2);

        const dialog = document.createElement('div');
        dialog.className = 'sb-dialog';
        const header = document.createElement('div');
        header.className = 'sb-dialog__header';
        const root = document.createElement('div');
        root.innerHTML = `
            <div class="marginBot10"><h3>Built-in:</h3><div class="extension_block"></div></div>
            <div class="marginBot10"><div><h3>Installed:</h3><div class="third_party_toolbar"></div></div><div class="extension_block"></div></div>
        `;
        dialog.append(header, root);
        document.body.append(dialog);

        const mkBtn = text => {
            const btn = document.createElement('button');
            btn.textContent = text;
            return btn;
        };
        const hooks = adaptExtensionsManager(root, {
            updateAllButton: mkBtn('Update all'),
            updateEnabledOnlyButton: mkBtn('Update enabled'),
            sortOrderButton: mkBtn('Sort'),
            sortByName: true,
            toggleAllExtensionsButton: mkBtn('Toggle all'),
            restoreBulkToggledExtensionsButton: mkBtn('Restore'),
        });
        hooks.onOpening({ dlg: dialog });

        const menuButton = header.querySelector('button[aria-label="Menu"]');
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('true');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');
    });
});

// Run extensions.js tests before world-info.js tests because importWorldInfoModule mocks public/scripts/extensions.js.
describe('extensions.js Wave 4 fixes', () => {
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

        const ext = await import('../../public/scripts/extensions.js');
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

    test('initExtensions does not flash an empty wand button and syncs visibility in both directions without watching document.head', async () => {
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

        const ext = await import('../../public/scripts/extensions.js');
        await ext.initExtensions();

        const button = document.getElementById('extensionsMenuButton');
        const menu = document.getElementById('extensionsMenu');
        expect(button.style.display).toBe('none');
        expect(observeSpy).not.toHaveBeenCalledWith(document.head, expect.anything());
        expect(observeSpy).toHaveBeenCalledWith(menu, expect.objectContaining({
            childList: true,
            attributes: true,
            attributeFilter: ['style', 'class', 'hidden'],
        }));

        const item = document.createElement('div');
        item.textContent = 'Tool';
        menu.append(item);
        await flushTick();
        expect(button.style.display).not.toBe('none');

        item.remove();
        await flushTick();
        expect(button.style.display).toBe('none');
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

        const ext = await import('../../public/scripts/extensions.js');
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

// Run world-info.js tests last because importWorldInfoModule mocks public/scripts/extensions.js.
describe('world-info.js Wave 4 fixes', () => {
    beforeEach(async () => {
        await jest.unstable_mockModule(pub('scripts/constants.js'), () => ({ ...realConstants }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
            confirmVerb: (label, opts = {}) => ({ okButton: label, ...(opts.destructive ? { defaultResult: 0 } : {}) }),
        }));
    });

    test('importEmbeddedWorldInfoBatch ignores shallow cards without data and caps filename sanitization concurrency', async () => {
        const shallowCharacters = [
            { type: 'character', id: 0, item: { name: 'ShallowNoData' } },
            { type: 'character', id: 1, item: { name: 'NoBook', data: {} } },
        ];
        for (let i = 2; i < 17; i++) {
            shallowCharacters.push({
                type: 'character',
                id: i,
                item: {
                    name: `Char ${i}`,
                    data: { character_book: { name: `Book ${i}`, entries: [] } },
                },
            });
        }

        let inFlight = 0;
        let maxInFlight = 0;
        const sanitizeCalls = [];
        const { worldInfo, mocks } = await importWorldInfoModule();
        mocks.script.getEntitiesList.mockReturnValue(shallowCharacters);
        mocks.utils.getSanitizedFilename.mockImplementation(async (name) => {
            sanitizeCalls.push(name);
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, 10));
            inFlight--;
            return name;
        });
        mocks.popup.callGenericPopup.mockResolvedValueOnce(0);
        worldInfo.setWorldInfoSettings({}, { world_names: [] });

        await worldInfo.importEmbeddedWorldInfoBatch();

        expect(sanitizeCalls).toHaveLength(15);
        expect(sanitizeCalls).not.toContain('ShallowNoData\'s Lorebook');
        expect(sanitizeCalls).not.toContain('NoBook\'s Lorebook');
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(5);
    });

    test('setWorldInfoSettings creates safe Option nodes and delete confirmation escapes malicious lorebook names', async () => {
        document.body.innerHTML = `
            <div id="WorldInfo">
                <select id="world_info" multiple></select>
                <select id="world_editor_select"><option value="">None</option></select>
                <select id="world_info_sort_order"><option value="0" data-field="uid" data-order="asc" selected>UID</option></select>
                <input id="world_info_search" value="" />
                <button id="world_popup_delete"></button>
                <div id="world_info_pagination"></div>
                <div id="world_popup_entries_list"></div>
            </div>
        `;
        const hostileName = '</option><img src=x onerror=alert(1)>';
        const { mocks, $ } = await importWorldInfoModule({
            books: { [hostileName]: { entries: {} } },
            skipWorldInfo: true,
        });
        mocks.utils.escapeHtml = realEscapeHtml;
        const worldInfo = await import('../../public/scripts/world-info.js');

        worldInfo.setWorldInfoSettings({ world_info: { globalSelect: [hostileName] } }, { world_names: [hostileName] });

        expect(document.querySelector('img')).toBeNull();
        expect(document.querySelector('#world_info option').textContent).toBe(hostileName);
        expect(document.querySelector('#world_info option').selected).toBe(true);
        expect(document.querySelectorAll('#world_editor_select option')[1].textContent).toBe(hostileName);

        mocks.popup.Popup.show.confirm.mockResolvedValueOnce(0);
        await worldInfo.showWorldEditor(hostileName);
        $('#world_popup_delete').trigger('click');
        await flushMicrotasks(10);

        expect(mocks.popup.Popup.show.confirm).toHaveBeenCalledWith(
            expect.stringContaining('&lt;/option&gt;&lt;img src=x onerror=alert(1)&gt;'),
            'This action is irreversible!',
            expect.anything(),
        );
        expect(mocks.popup.Popup.show.confirm.mock.calls[0][0]).not.toContain('<img');
    });

    test('WorldInfoTimedEffects leaves live chat_metadata untouched on dry-run and Conversation scanTarget passes', async () => {
        const books = {
            'Aster Book': {
                entries: {
                    1: { uid: 1, key: ['moon'], sticky: 3, content: 'Sticky lore.', position: 0, order: 100 },
                },
            },
        };
        const { worldInfo, state } = await importWorldInfoModule({
            books,
            chat_metadata: { existingKey: 'keep' },
        });
        worldInfo.setWorldInfoSettings({}, { world_names: ['Aster Book'] });

        await worldInfo.checkWorldInfo(['Aster: moon'], 4000, true);
        expect(Object.hasOwn(state.chat_metadata, 'timedWorldInfo')).toBe(false);

        state.chat_metadata.timedWorldInfo = { sticky: { bad: null, existing: { hash: 1, start: 0, end: 10, protected: false } }, cooldown: {} };
        const beforeDryRun = structuredClone(state.chat_metadata.timedWorldInfo);
        await worldInfo.checkWorldInfo(['Aster: moon'], 4000, true);
        expect(state.chat_metadata.timedWorldInfo).toEqual(beforeDryRun);

        await worldInfo.checkWorldInfo(['User: moon'], 4000, false, undefined, { characterId: 0, chatWorld: '', personaWorld: '', userName: 'User' });
        expect(state.chat_metadata.timedWorldInfo).toEqual(beforeDryRun);
    });

    test('onWorldInfoChange guards invalid indices, CHAT_CHANGED skips wasted getSortedEntries, and checkWorldInfo skips tokenization when 0 entries match', async () => {
        document.body.innerHTML = `
            <select id="world_info" multiple></select>
            <button class="chat_lorebook_button"></button>
        `;
        const fetchMock = jest.fn(async (url, init) => {
            if (url === '/api/worldinfo/get') {
                const { name } = JSON.parse(init.body);
                return { ok: true, json: async () => ({ entries: { 0: { uid: 0, key: ['dragon'], content: 'Fire', position: 0, order: 100 } }, name }) };
            }
            return { ok: true, json: async () => ({ world_names: ['ValidBook'] }) };
        });

        const { worldInfo, mocks, $ } = await importWorldInfoModule({
            fetch: fetchMock,
            chat_metadata: { world_info: 'ValidBook' },
        });
        worldInfo.setWorldInfoSettings({ world_info: { globalSelect: ['ValidBook'] } }, { world_names: ['ValidBook'] });
        $('#world_info').append(new Option('StaleIndex', '99', false, true), new Option('Empty', '', false, true));

        expect(() => worldInfo.onWorldInfoChange('__notSlashCommand__')).not.toThrow();
        expect(worldInfo.selected_world_info).toEqual(['ValidBook']);
        expect(document.querySelector('#world_info option[value="99"]').selected).toBe(false);
        expect(mocks.toastr.error).toHaveBeenCalledWith(expect.stringContaining('99'));

        fetchMock.mockClear();
        mocks.eventSource.emit.mockClear();
        await mocks.eventSource.emit(event_types.CHAT_CHANGED);
        expect(document.querySelector('.chat_lorebook_button').classList.contains('world_set')).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();

        mocks.getTokenCountAsync.mockClear();
        const res = await worldInfo.checkWorldInfo(['Quiet message with no trigger'], 4000, true);
        expect(res.allActivatedEntries.size).toBe(0);
        expect(mocks.getTokenCountAsync).not.toHaveBeenCalled();
    });

    test('openWorldInfoEditor settles false immediately when loadWorldInfo fails instead of waiting 5s', async () => {
        jest.useFakeTimers();
        document.body.innerHTML = '<div id="WorldInfo"><select id="world_editor_select"><option value="">None</option></select><div id="world_popup_entries_list"></div></div>';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        globalThis.SillyBunnyShell = { openTab: jest.fn(async () => true) };

        const controller = {
            ready: Promise.resolve(),
            renderRevision: 0,
            whenBookShown: jest.fn((_name, { isCurrent }) => new Promise(resolve => {
                const timer = setInterval(() => {
                    if (!isCurrent()) {
                        clearInterval(timer);
                        resolve(false);
                    }
                }, 50);
            })),
        };

        let loadMode = 'null';
        const fetchMock = jest.fn(async (url) => {
            if (url === '/api/worldinfo/get') {
                if (loadMode === 'throw') throw new Error('network down');
                return { ok: false, status: 500, json: async () => null };
            }
            return { ok: true, json: async () => ({ world_names: ['BrokenBook'] }) };
        });

        const { worldInfo } = await importWorldInfoModule({
            fetch: fetchMock,
            worldInfoEditorMock: { mountWorldInfoEditor: jest.fn(() => controller) },
        });
        worldInfo.setWorldInfoSettings({}, { world_names: ['BrokenBook'] });
        worldInfo.initWorldInfo();

        const firstOpen = worldInfo.openWorldInfoEditor('BrokenBook');
        await flushMicrotasks(25);
        await expect(firstOpen).resolves.toBe(false);

        loadMode = 'throw';
        const secondOpen = worldInfo.openWorldInfoEditor('BrokenBook');
        await flushMicrotasks(25);
        await expect(secondOpen).resolves.toBe(false);
        expect(errorSpy).toHaveBeenCalled();
    });

    test('pendingWorldInfoSaves flushes via keepalive on pagehide/beforeunload, settles failed saves cleanly, and handles concurrent lifecycle blocks', async () => {
        jest.useFakeTimers();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        document.body.innerHTML = '<div id="WorldInfo"><select id="world_info" multiple></select><select id="world_editor_select"><option value="">None</option></select></div>';

        const editCalls = [];
        let failNextEdit = false;
        let holdDelete = null;
        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/worldinfo/get') {
                return { ok: true, json: async () => ({ entries: { 0: { uid: 0, content: 'Initial' } } }) };
            }
            if (url === '/api/worldinfo/edit') {
                editCalls.push({ init, body: JSON.parse(init.body) });
                if (failNextEdit) {
                    failNextEdit = false;
                    return { ok: false, status: 500, statusText: 'Err' };
                }
                return { ok: true, json: async () => ({ name: JSON.parse(init.body).name }) };
            }
            if (url === '/api/worldinfo/delete') {
                if (holdDelete) await holdDelete.promise;
                return { ok: true, json: async () => ({}) };
            }
            if (url === '/api/settings/get') {
                return { ok: true, json: async () => ({ world_names: ['Lore'] }) };
            }
            return { ok: true, json: async () => ({}) };
        });

        const { worldInfo, mocks } = await importWorldInfoModule({ fetch: fetchMock });
        worldInfo.setWorldInfoSettings({}, { world_names: ['Lore'] });

        const loaded = await worldInfo.loadWorldInfo('Lore');
        loaded.entries[0].content = 'Unsaved before reload';
        await worldInfo.saveWorldInfo('Lore', loaded, false);
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('beforeunload'));
        await flushMicrotasks(10);

        expect(editCalls).toHaveLength(1);
        expect(editCalls[0].init.keepalive).toBe(true);
        expect(editCalls[0].body.data.entries[0].content).toBe('Unsaved before reload');

        editCalls.length = 0;
        const bigBook = await worldInfo.loadWorldInfo('Lore');
        bigBook.entries[0].content = 'x'.repeat(70 * 1024);
        await worldInfo.saveWorldInfo('Lore', bigBook, false);
        window.dispatchEvent(new Event('pagehide'));
        await flushMicrotasks(10);
        expect(editCalls).toHaveLength(1);
        expect(editCalls[0].init.keepalive).toBeUndefined();

        editCalls.length = 0;
        await worldInfo.saveWorldInfo('LoreA', { entries: { 0: { uid: 0, content: 'a'.repeat(40 * 1024) } } }, false);
        await worldInfo.saveWorldInfo('LoreB', { entries: { 0: { uid: 0, content: 'b'.repeat(40 * 1024) } } }, false);
        window.dispatchEvent(new Event('pagehide'));
        await flushMicrotasks(10);
        expect(editCalls).toHaveLength(2);
        expect(editCalls[0].init.keepalive).toBe(true);
        expect(editCalls[1].init.keepalive).toBeUndefined();

        const loaded2 = await worldInfo.loadWorldInfo('Lore');
        loaded2.entries[0].content = 'Fail flush';
        failNextEdit = true;
        await worldInfo.saveWorldInfo('Lore', loaded2, false);
        holdDelete = deferred();
        const delOne = worldInfo.deleteWorldInfo('Lore');
        await flushMicrotasks(15);
        const delTwo = await worldInfo.deleteWorldInfo('Lore');
        expect(delTwo).toBe(false);
        expect(mocks.toastr.warning).toHaveBeenCalledWith('Another operation is already in progress for this World Info');

        holdDelete.resolve();
        await expect(delOne).resolves.toBe(true);
        expect(errorSpy).toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
    });

    test('reloadEditor drops stale blur deferrals after switching books and preserves active search on same-book reload', async () => {
        jest.useFakeTimers();
        document.body.innerHTML = `
            <div id="WorldInfo">
                <select id="world_info" multiple></select>
                <select id="world_editor_select"><option value="">None</option></select>
                <select id="world_info_sort_order"><option value="0" data-field="uid" data-order="asc" selected>UID</option></select>
                <input id="world_info_search" value="" />
                <input id="draft_field" value="abc" />
                <div id="world_info_pagination"></div>
                <div id="world_popup_entries_list"></div>
            </div>
        `;
        const books = {
            BookA: { entries: { 0: { uid: 0, comment: 'Dragon', content: 'Fire' } } },
            BookB: { entries: { 0: { uid: 0, comment: 'Castle', content: 'Stone' } } },
        };
        const { worldInfo, $ } = await importWorldInfoModule({ books });
        worldInfo.setWorldInfoSettings({}, { world_names: ['BookA', 'BookB'] });
        worldInfo.initWorldInfo();
        await worldInfo.setWorldInfoEditorAdapter({ render: jest.fn() });

        $('#world_editor_select').val('0').trigger('change');
        await flushMicrotasks(20);
        expect(worldInfo.getWorldInfoEditorState().name).toBe('BookA');

        $('#world_info_search').val('Dragon');
        worldInfo.worldInfoFilter.setFilterData('worldInfoSearch', 'Dragon', true);
        worldInfo.reloadEditor('BookA');
        await flushMicrotasks(20);
        expect($('#world_info_search').val()).toBe('Dragon');

        const draftInput = document.getElementById('draft_field');
        draftInput.focus();
        worldInfo.reloadEditor('BookA', true);
        $('#world_editor_select').val('1').trigger('change');
        await flushMicrotasks(20);
        expect(worldInfo.getWorldInfoEditorState().name).toBe('BookB');
        expect($('#world_info_search').val()).toBe('');

        draftInput.blur();
        jest.advanceTimersByTime(50);
        await flushMicrotasks(20);
        expect(worldInfo.getWorldInfoEditorState().name).toBe('BookB');
    });

    test('scroll listener uses passive: true and skips legacy autocomplete DOM queries when rebuilt editor adapter is active', async () => {
        document.body.innerHTML = `
            <div id="WorldInfo">
                <div id="world_popup_entries_list">
                    <div class="world_entry"><input name="group" /></div>
                </div>
            </div>
        `;
        const worldInfoEl = document.getElementById('WorldInfo');
        const listEl = document.getElementById('world_popup_entries_list');
        const wiAddSpy = jest.spyOn(worldInfoEl, 'addEventListener');
        const listAddSpy = jest.spyOn(listEl, 'addEventListener');

        const { worldInfo, $ } = await importWorldInfoModule();
        const autocompleteSpy = jest.fn(() => undefined);
        $.fn.autocomplete = autocompleteSpy;

        worldInfo.setWorldInfoSettings({}, { world_names: [] });
        worldInfo.initWorldInfo();

        expect(wiAddSpy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });
        expect(listAddSpy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });

        worldInfoEl.dispatchEvent(new Event('scroll'));
        expect(autocompleteSpy).toHaveBeenCalled();

        autocompleteSpy.mockClear();
        await worldInfo.setWorldInfoEditorAdapter({ render: jest.fn() });
        worldInfoEl.dispatchEvent(new Event('scroll'));
        listEl.dispatchEvent(new Event('scroll'));
        expect(autocompleteSpy).not.toHaveBeenCalled();
    });

    test('worldInfoCacheVersions bumps monotonic tokens and rejects stale delayed reads after many book updates', async () => {
        const delayedGet = deferred();
        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/worldinfo/get') {
                const { name } = JSON.parse(init.body);
                if (name === 'TargetBook') {
                    await delayedGet.promise;
                    return { ok: true, json: async () => ({ entries: { 0: { uid: 0, content: 'Stale' } } }) };
                }
                return { ok: true, json: async () => ({ entries: {} }) };
            }
            if (url === '/api/worldinfo/edit') {
                return { ok: true, json: async () => ({ name: JSON.parse(init.body).name }) };
            }
            if (url === '/api/worldinfo/delete') {
                return { ok: true, json: async () => ({}) };
            }
            if (url === '/api/settings/get') {
                return { ok: true, json: async () => ({ world_names: ['TargetBook'] }) };
            }
            return { ok: true, json: async () => ({}) };
        });

        const { worldInfo } = await importWorldInfoModule({ fetch: fetchMock });
        worldInfo.setWorldInfoSettings({}, { world_names: ['TargetBook'] });

        for (let i = 0; i < 520; i++) {
            await worldInfo.saveWorldInfo(`TransientBook_${i}`, { entries: {} }, true);
        }

        const staleLoad = worldInfo.loadWorldInfo('TargetBook');
        await flushMicrotasks(10);
        await worldInfo.deleteWorldInfo('TargetBook');
        delayedGet.resolve();

        await expect(staleLoad).resolves.toBeNull();
        expect(worldInfo.worldInfoCache.has('TargetBook')).toBe(false);
    });
});
