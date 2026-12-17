/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const flushMicrotasks = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
    }
};

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const OriginalMatchMedia = window.matchMedia;
const OriginalRAF = window.requestAnimationFrame;
const OriginalCancelRAF = window.cancelAnimationFrame;

let translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);
let loadStylesheetImpl = () => Promise.resolve({});

await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => translateTag(strings, ...values),
    translate: value => value,
}));

await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({
    loadStylesheetAsync: (...args) => loadStylesheetImpl(...args),
}));

function installBasicMatchMedia(matchesFn = () => false) {
    window.matchMedia = jest.fn(query => ({
        media: query,
        matches: matchesFn(query),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    }));
}

function installMutationObserverTracker() {
    const records = [];
    globalThis.MutationObserver = class TrackingMutationObserver extends OriginalMutationObserver {
        constructor(callback) {
            super(callback);
            this._record = { targets: [], disconnected: false };
            records.push(this._record);
        }

        observe(target, options) {
            this._record.targets.push(target);
            this._record.disconnected = false;
            return super.observe(target, options);
        }

        disconnect() {
            this._record.disconnected = true;
            return super.disconnect();
        }
    };
    return records;
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);
    loadStylesheetImpl = () => Promise.resolve({});
    document.body.replaceChildren();
    document.head.replaceChildren();
    document.body.className = '';
    globalThis.ResizeObserver = OriginalResizeObserver;
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
    globalThis.MutationObserver = OriginalMutationObserver;
    window.matchMedia = OriginalMatchMedia;
    window.requestAnimationFrame = OriginalRAF;
    window.cancelAnimationFrame = OriginalCancelRAF;
    delete window.toastr;
    delete globalThis.toastr;
});

describe('sillybunny-editor/adapters: secret-key-manager, data-bank, window-content, misc, and window-tools fixes', () => {
    test('secret-key-manager clears failed stylesheet cache so retries succeed, and toggle-closing action menu restores aria-expanded="false"', async () => {
        installBasicMatchMedia(() => false);
        const sheetSpy = jest.fn()
            .mockRejectedValueOnce(new Error('first failed'))
            .mockResolvedValue({});
        loadStylesheetImpl = sheetSpy;

        const {
            createSecretKeyManagerAdapter,
            loadSecretKeyManagerStyles,
            resetSecretKeyManagerStylesForTests,
        } = await import('../../../public/scripts/sillybunny-editor/adapters/secret-key-manager-dialog.js');
        const { closeActionMenu } = await import('../../../public/scripts/sillybunny-action-menu.js');

        resetSecretKeyManagerStylesForTests();
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        await loadSecretKeyManagerStyles();
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(sheetSpy).toHaveBeenCalledTimes(3);

        await loadSecretKeyManagerStyles();
        expect(sheetSpy).toHaveBeenCalledTimes(6);
        await loadSecretKeyManagerStyles();
        expect(sheetSpy).toHaveBeenCalledTimes(6);

        const root = document.createElement('div');
        root.innerHTML = `
            <div class="secretKeyManagerList"></div>
            <div class="secretKeyManagerListEmpty"></div>
            <button data-action="add-secret"><span>Add</span></button>`;
        const row = document.createElement('div');
        row.className = 'secretKeyManagerItem';
        row.innerHTML = `
            <div class="secretKeyManagerItemInfo">
                <div class="secretKeyManagerItemHeader"><strong>Key 1</strong></div>
                <div class="secretKeyManagerItemSubtitle"></div>
            </div>
            <div class="secretKeyManagerItemActions">
                <button data-action="rotate-secret" title="Select"></button>
                <button data-action="copy-secret" title="Copy"></button>
                <button data-action="rename-secret" title="Rename"></button>
                <button data-action="delete-secret" title="Delete"></button>
            </div>`;
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_openai', name: 'OpenAI' });
        adapter.decorateRow(row, { id: 'k1', label: 'Key 1', value: 'sk-1', active: false });
        root.querySelector('.secretKeyManagerList').append(row);
        document.body.append(root);

        const menuButton = row.querySelector('.sb-secret-row__menu');
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('true');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');
        closeActionMenu({ animate: false });
    });

    test('data-bank-dialog disposes the bindListFocus observer on destroy()', async () => {
        installBasicMatchMedia(() => false);
        const observerRecords = installMutationObserverTracker();

        const { frameDataBankManager } = await import('../../../public/scripts/sillybunny-editor/adapters/data-bank-dialog.js');

        const dlg = document.createElement('dialog');
        dlg.innerHTML = `
            <header class="sb-dialog__header"></header>
            <div class="popup-content"><div class="dataBankAttachments"></div></div>
            <input id="attachmentSearch" type="search">
            <select id="attachmentSort"><option>Date</option></select>
            <label class="attachmentsBulkEditButton"><i></i><span></span><input type="checkbox"></label>`;
        const closeButton = document.createElement('button');
        document.body.append(dlg);
        const managerRoot = dlg.querySelector('.dataBankAttachments');

        const frame = frameDataBankManager({ dlg, closeButton });
        const listFocusObservers = observerRecords.filter(rec => rec.targets.includes(managerRoot));
        expect(listFocusObservers.length).toBeGreaterThan(0);
        expect(listFocusObservers.every(rec => !rec.disconnected)).toBe(true);

        frame.destroy();
        expect(listFocusObservers.every(rec => rec.disconnected)).toBe(true);
    });

    test('window-content-dialogs starts observers only in onOpening, disconnects on close, and disposes both select rows', async () => {
        const observerRecords = installMutationObserverTracker();
        const adapters = await import('../../../public/scripts/sillybunny-editor/adapters/window-content-dialogs.js');
        const template = name => readFileSync(pub(`scripts/templates/${name}.html`), 'utf8');

        const snapWrap = document.createElement('div');
        snapWrap.innerHTML = template('snapshotsView');
        const snapRoot = snapWrap.firstElementChild;
        document.body.append(snapRoot);
        const snapOptions = adapters.snapshotsOptions(snapRoot);

        const beforeOpenSnap = document.createElement('div');
        beforeOpenSnap.className = 'snapshot';
        snapRoot.querySelector('.snapshotList').append(beforeOpenSnap);
        await flushMicrotasks();
        expect(beforeOpenSnap.classList.contains('ds-pref-group')).toBe(false);

        snapOptions.onOpening({ dlg: document.createElement('dialog') });
        expect(beforeOpenSnap.classList.contains('ds-pref-group')).toBe(true);

        const duringOpenSnap = document.createElement('div');
        duringOpenSnap.className = 'snapshot';
        snapRoot.querySelector('.snapshotList').append(duringOpenSnap);
        await flushMicrotasks();
        expect(duringOpenSnap.classList.contains('ds-pref-group')).toBe(true);

        snapOptions.onClose();
        const afterCloseSnap = document.createElement('div');
        afterCloseSnap.className = 'snapshot';
        snapRoot.querySelector('.snapshotList').append(afterCloseSnap);
        await flushMicrotasks();
        expect(afterCloseSnap.classList.contains('ds-pref-group')).toBe(false);

        const adminWrap = document.createElement('div');
        adminWrap.innerHTML = template('admin');
        const adminRoot = adminWrap.firstElementChild;
        document.body.append(adminRoot);
        const adminOptions = adapters.adminPanelOptions(adminRoot);
        const rowTemplate = adminRoot.querySelector('.userAccountTemplate > .userAccount');
        const preRow = rowTemplate.cloneNode(true);
        adminRoot.querySelector('.usersList').append(preRow);
        await flushMicrotasks();
        expect(preRow.dataset.sbAdminRowReady).toBeUndefined();

        adminOptions.onOpening({ dlg: document.createElement('dialog') });
        expect(preRow.dataset.sbAdminRowReady).toBe('true');

        adminOptions.onClose();
        const postRow = rowTemplate.cloneNode(true);
        adminRoot.querySelector('.usersList').append(postRow);
        await flushMicrotasks();
        expect(postRow.dataset.sbAdminRowReady).toBeUndefined();

        const epWrap = document.createElement('div');
        epWrap.innerHTML = template('customEndpointAdditionalParameters');
        const epRoot = epWrap.firstElementChild;
        document.body.append(epRoot);
        const presetSelect = epRoot.querySelector('#custom_reasoning_preset');
        const formatSelect = epRoot.querySelector('#custom_reasoning_param_format');
        const epOptions = adapters.customEndpointParametersOptions(epRoot);

        const selectObservers = observerRecords.filter(rec => rec.targets.includes(presetSelect) || rec.targets.includes(formatSelect));
        expect(selectObservers).toHaveLength(2);
        expect(selectObservers.every(rec => !rec.disconnected)).toBe(true);

        epOptions.onClose();
        expect(selectObservers.every(rec => rec.disconnected)).toBe(true);
        expect(epRoot.contains(presetSelect)).toBe(true);
        expect(epRoot.contains(formatSelect)).toBe(true);
    });

    test('misc-dialogs messageScreenshotOptions reads relocated data-sttt--title tooltips', async () => {
        const { messageScreenshotOptions } = await import('../../../public/scripts/sillybunny-editor/adapters/misc-dialogs.js');

        const dlg = document.createElement('div');
        dlg.innerHTML = `
            <div class="popup-content"></div>
            <div class="popup-inputs">
                <label class="text_label"><span>Start ID</span><input id="start" type="text" value="1" data-sttt--title="0-10"></label>
                <label class="text_label"><span>End ID</span><input id="end" type="text" value="2" data-sttt--title="1-10"></label>
            </div>`;
        document.body.append(dlg);

        const popup = { dlg, content: dlg.querySelector('.popup-content'), inputControls: dlg.querySelector('.popup-inputs') };
        const options = messageScreenshotOptions({ startId: 'start', endId: 'end' });
        options.onOpening(popup);

        const subtitles = [...popup.content.querySelectorAll('.ds-row-subtitle')].map(el => el.textContent);
        expect(subtitles).toEqual(['0-10', '1-10']);
        options.onClose(popup);
    });

    test('window-tools-dialogs skips disabled sampler checkboxes for Select All state and toggling', async () => {
        const { adaptSamplerSelectList } = await import('../../../public/scripts/sillybunny-editor/adapters/window-tools-dialogs.js');

        const root = document.createElement('div');
        root.innerHTML = Array.from({ length: 6 }, (_, i) => `
            <label class="sampler_view_list_item">
                <input id="s-${i}" type="checkbox" name="s-${i}" ${i === 0 ? 'disabled' : 'checked'}>
                <small class="sampler_name">Sampler ${i}</small>
            </label>`).join('');
        document.body.append(root);

        const adapter = adaptSamplerSelectList(root);
        const disabledInput = root.querySelector('#s-0');
        const enabledInputs = adapter.inputs.slice(1);

        expect(adapter.selectAll.checked).toBe(true);
        expect(adapter.selectAll.indeterminate).toBe(false);

        const disabledChanged = jest.fn();
        disabledInput.addEventListener('change', disabledChanged);

        adapter.selectAll.click();
        expect(enabledInputs.every(input => !input.checked)).toBe(true);
        expect(disabledInput.checked).toBe(false);
        expect(disabledChanged).not.toHaveBeenCalled();

        adapter.selectAll.click();
        expect(enabledInputs.every(input => input.checked)).toBe(true);
        expect(disabledInput.checked).toBe(false);
        expect(disabledChanged).not.toHaveBeenCalled();

        adapter.destroy();
    });
});
