/**
 * @jest-environment jsdom
 */
/* global globalThis */

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';

const mockEventSource = new EventEmitter();
const mockIsAdmin = jest.fn(() => true);
const mockFetchWithCsrfRetry = jest.fn();
const mockRefreshCsrfToken = jest.fn(async () => {});
const mockOpenAlert = jest.fn();
const mockFocusAutoTarget = jest.fn();

await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    eventSource: mockEventSource,
    event_types: { SETTINGS_LOADED: 'settings_loaded' },
}));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({
    isAdmin: mockIsAdmin,
}));
await jest.unstable_mockModule('../../../public/scripts/csrf-token-refresh.js', () => ({
    fetchWithCsrfRetry: mockFetchWithCsrfRetry,
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    refreshCsrfToken: mockRefreshCsrfToken,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({
    openAlert: mockOpenAlert,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/touch-focus.js', () => ({
    focusAutoTarget: mockFocusAutoTarget,
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ''), ''),
}));

const { createImporterUiController } = await import('../../../public/scripts/sillybunny-tabs/importer-ui.js');

function createElement(tag, { className = '', text = '' } = {}) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
}

function buildImportCardFixture() {
    const section = document.createElement('section');
    const card = document.createElement('div');
    card.id = 'sb-import-card';
    const folderPane = document.createElement('div');
    const folderRow = document.createElement('div');
    const pathInput = document.createElement('input');
    const folderButton = document.createElement('button');
    const syncButton = document.createElement('button');
    const zipButton = document.createElement('button');
    const zipFileInput = document.createElement('input');
    zipFileInput.type = 'file';
    const zipFileName = document.createElement('span');
    const note = document.createElement('p');
    const report = document.createElement('div');
    report.hidden = true;
    const reportSummary = document.createElement('p');
    const reportHelp = document.createElement('p');
    const reportList = document.createElement('div');

    report.append(reportSummary, reportHelp, reportList);
    folderRow.append(pathInput, folderButton, syncButton);
    folderPane.append(folderRow);
    card.append(folderPane, zipButton, zipFileInput, zipFileName, note, report);
    section.append(card);

    return {
        section,
        card,
        folderPane,
        folderRows: [folderRow],
        pathInput,
        folderButton,
        syncButton,
        zipButton,
        zipFileInput,
        zipFileName,
        note,
        report,
        reportSummary,
        reportHelp,
        reportList,
    };
}

function createHarness() {
    const setServerAdminPill = jest.fn((el, label, tone) => {
        el.textContent = label;
        el.dataset.tone = tone;
    });
    const setServerAdminMessage = jest.fn((el, message, tone = 'neutral') => {
        el.textContent = String(message ?? '').trim();
        el.dataset.tone = tone;
        el.hidden = !el.textContent;
    });
    const setButtonDisabled = jest.fn((button, disabled) => {
        if (button) button.disabled = Boolean(disabled);
    });
    const wait = jest.fn(async () => {});
    const waitForAuthorizedRequestHeaders = jest.fn(async () => ({
        'Content-Type': 'application/json',
        'X-CSRF-Token': 'csrf-1',
    }));

    const controller = createImporterUiController({
        createElement,
        setButtonDisabled,
        setServerAdminPill,
        setServerAdminMessage,
        wait,
        waitForAuthorizedRequestHeaders,
    });

    const host = document.createElement('div');
    const placeholder = document.createElement('div');
    placeholder.id = 'SillyTavernImportSection';
    host.append(placeholder);
    document.body.append(host);

    const built = buildImportCardFixture();
    controller.injectSillyTavernImportCard(host, { buildImportGroup: () => built });

    return {
        controller,
        host,
        built,
        setServerAdminPill,
        setServerAdminMessage,
        setButtonDisabled,
        wait,
        waitForAuthorizedRequestHeaders,
    };
}

async function flushTicks(count = 6) {
    for (let i = 0; i < count; i++) {
        await Promise.resolve();
    }
}

describe('sillybunny-tabs/importer-ui', () => {
    let origToastr;

    beforeEach(() => {
        document.body.innerHTML = '';
        mockEventSource.removeAllListeners();
        mockIsAdmin.mockReset().mockReturnValue(true);
        mockFetchWithCsrfRetry.mockReset();
        mockRefreshCsrfToken.mockClear();
        mockOpenAlert.mockReset();
        mockFocusAutoTarget.mockReset();
        origToastr = globalThis.toastr;
        globalThis.toastr = {
            warning: jest.fn(),
            success: jest.fn(),
            error: jest.fn(),
        };
    });

    afterEach(() => {
        globalThis.toastr = origToastr;
        jest.restoreAllMocks();
    });

    test('injects once, hides folder rows for non-admins, and updates on SETTINGS_LOADED', () => {
        mockIsAdmin.mockReturnValue(false);
        const { controller, host, built } = createHarness();

        expect(host.querySelector('#sb-import-card')).toBe(built.card);
        expect(built.folderRows[0].style.display).toBe('none');

        const secondBuild = jest.fn();
        controller.injectSillyTavernImportCard(host, { buildImportGroup: secondBuild });
        expect(secondBuild).not.toHaveBeenCalled();

        mockIsAdmin.mockReturnValue(true);
        mockEventSource.emit('settings_loaded');
        expect(built.folderRows[0].style.display).toBe('');
    });

    test('warns and focuses the path input when folder import or extension sync runs with an empty path', async () => {
        const { built, setServerAdminMessage } = createHarness();

        built.folderButton.click();
        await flushTicks();
        expect(mockOpenAlert).not.toHaveBeenCalled();
        expect(mockFocusAutoTarget).toHaveBeenCalledWith(built.pathInput);
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Paste a SillyTavern folder path first', 'Import SillyTavern');
        expect(setServerAdminMessage).toHaveBeenLastCalledWith(
            built.note,
            'Paste the path to your SillyTavern folder or user data folder first.',
            'warn',
        );

        built.syncButton.click();
        await flushTicks();
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Paste a SillyTavern folder path first', 'Sync Extensions');
    });

    test('runs folder import on Enter confirmation and surfaces server errors without leaving busy state stuck', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const { built } = createHarness();

        built.pathInput.value = '  /srv/st-old  ';
        mockOpenAlert.mockResolvedValueOnce('import');
        mockFetchWithCsrfRetry.mockImplementationOnce(async (endpoint, buildInit) => {
            const init = await buildInit();
            expect(endpoint).toBe('/api/users/import-sillytavern/folder');
            expect(init.method).toBe('POST');
            expect(JSON.parse(init.body)).toEqual({ sourcePath: '/srv/st-old' });
            return { ok: false, status: 400, text: async () => JSON.stringify({ error: 'Folder not found' }) };
        });

        built.pathInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await flushTicks();

        expect(consoleError).toHaveBeenCalled();
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Folder not found', 'Import SillyTavern');
        expect(built.note.dataset.tone).toBe('danger');
        expect(built.folderButton.disabled).toBe(false);
        expect(built.pathInput.disabled).toBe(false);
    });

    test('renders extension sync reports for ready, warning, failed, and git-skipped items', async () => {
        const groupCollapsed = jest.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
        const table = jest.spyOn(console, 'table').mockImplementation(() => {});
        const groupEnd = jest.spyOn(console, 'groupEnd').mockImplementation(() => {});
        const { built } = createHarness();

        built.pathInput.value = '/srv/st-old';
        mockOpenAlert.mockResolvedValueOnce('sync');
        mockFetchWithCsrfRetry.mockResolvedValueOnce({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
                message: 'Synced with issues',
                readyCount: 1,
                warningCount: 1,
                failedCount: 1,
                gitMetadataSkippedCount: 1,
                results: [
                    {
                        name: 'ext-ok',
                        displayName: 'Alpha Ext',
                        version: '1.2.0',
                        author: 'Alice',
                        status: 'ready',
                        copiedFiles: 4,
                        checks: { manifestFound: true, manifestValid: true, jsEntry: 'index.js', jsEntryExists: true },
                    },
                    {
                        name: 'ext-warn',
                        status: 'warning',
                        copiedFiles: 1,
                        warnings: ['Manifest missing optional icon'],
                        checks: { manifestFound: true, manifestValid: false, jsEntry: 'main.js', jsEntryExists: false, gitMetadataSkipped: true },
                    },
                    {
                        name: 'ext-fail',
                        status: 'failed',
                        error: 'Permission denied',
                        checks: { manifestFound: false },
                    },
                ],
            }),
        });

        built.syncButton.click();
        await flushTicks();

        expect(built.report.hidden).toBe(false);
        expect(built.reportSummary.textContent).toBe('Synced with issues');
        expect(built.reportHelp.textContent).toContain('Git metadata was skipped on 1 extension');
        expect(built.reportList.children).toHaveLength(3);
        expect(built.reportList.textContent).toContain('Alpha Ext');
        expect(built.reportList.textContent).toContain('v1.2.0 • Alice');
        expect(built.reportList.textContent).toContain('manifest OK · JS entry: index.js');
        expect(built.reportList.textContent).toContain('manifest invalid · JS missing: main.js · git metadata skipped');
        expect(built.reportList.textContent).toContain('Manifest missing optional icon');
        expect(built.reportList.textContent).toContain('Permission denied');
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Synced with issues', 'Sync Extensions');
        expect(groupCollapsed).toHaveBeenCalledTimes(1);
        expect(table).toHaveBeenCalledTimes(1);
        expect(groupEnd).toHaveBeenCalledTimes(1);
    });

    test('uploads backup ZIP as FormData without Content-Type header and clears file input on cancel or failure', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const { built } = createHarness();
        const zipFile = new File(['zip'], 'backup.zip', { type: 'application/zip' });

        Object.defineProperty(built.zipFileInput, 'files', {
            configurable: true,
            value: [zipFile],
        });

        mockOpenAlert.mockResolvedValueOnce('cancel');
        built.zipFileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await flushTicks();
        expect(built.zipFileName.textContent).toBe('backup.zip');
        expect(mockFetchWithCsrfRetry).not.toHaveBeenCalled();

        mockOpenAlert.mockResolvedValueOnce('import');
        mockFetchWithCsrfRetry.mockImplementationOnce(async (endpoint, buildInit) => {
            const init = await buildInit();
            expect(endpoint).toBe('/api/users/import-sillytavern/zip');
            expect(init.headers['Content-Type']).toBeUndefined();
            expect(init.headers['X-CSRF-Token']).toBe('csrf-1');
            expect(init.body).toBeInstanceOf(FormData);
            return { ok: false, status: 500, text: async () => 'Zip corrupt' };
        });

        built.zipFileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await flushTicks();
        expect(consoleError).toHaveBeenCalled();
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Zip corrupt', 'Import SillyTavern');
        expect(built.zipButton.disabled).toBe(false);
    });
});
