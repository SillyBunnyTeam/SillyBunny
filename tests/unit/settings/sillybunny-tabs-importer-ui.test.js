/**
 * @jest-environment jsdom
 */
/* global globalThis */

import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import * as csrfTokenRefresh from '../../../public/scripts/csrf-token-refresh.js';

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
    ...csrfTokenRefresh,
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
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const { createImporterUiController } = await import('../../../public/scripts/sillybunny-tabs/importer-ui.js');

function createElement(tag, { className = '', text = '' } = {}) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
}

/** A button with a glyph and a label, as the import card draws its folder and sync rows and its ZIP button. */
function createIconButton(icon, label) {
    const button = document.createElement('button');
    const glyph = document.createElement('i');
    glyph.className = `fa-solid fa-${icon}`;
    glyph.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = label;
    button.append(glyph, text);
    return button;
}

function buildImportCardFixture({ picksFolder = false } = {}) {
    const section = document.createElement('section');
    const card = document.createElement('div');
    card.id = 'sb-import-card';
    const folderPane = document.createElement('div');
    const folderRow = document.createElement('div');
    const pathInput = document.createElement('input');
    const folderButton = createIconButton('folder-open', 'Import Folder');
    const syncButton = createIconButton('puzzle-piece', 'Sync Extensions');
    const zipButton = createIconButton('file-zipper', 'Import Backup ZIP');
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
    folderRow.append(...(picksFolder ? [] : [pathInput]), folderButton, syncButton);
    folderPane.append(folderRow);
    card.append(folderPane, zipButton, zipFileInput, zipFileName, note, report);
    section.append(card);

    return {
        section,
        card,
        folderPane,
        folderRows: [folderRow],
        pathInput: picksFolder ? null : pathInput,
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

    let built;
    controller.injectSillyTavernImportCard(host, { buildImportGroup: options => (built = buildImportCardFixture(options)) });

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

async function flushTicks(count = 20) {
    for (let i = 0; i < count; i++) {
        await Promise.resolve();
    }
}

function holdRequest() {
    let answer;
    const response = new Promise((resolve) => { answer = resolve; });
    mockFetchWithCsrfRetry.mockImplementationOnce(() => response);
    return {
        fail: (status, body) => answer({ ok: false, status, text: async () => body }),
        succeed: data => answer({ ok: true, status: 200, text: async () => JSON.stringify(data) }),
    };
}

const spinnerOf = control => control.querySelector('.sb-spinner[data-sb-icon-spinner]');
const glyphOf = control => control.querySelector('i');

const FOLDER_NOTE = 'Importing folder data… A large library can take several minutes. Keep SillyBunny open until the page reloads.';
const ZIP_NOTE = 'Importing backup ZIP… A large library can take several minutes. Keep SillyBunny open until the page reloads.';
const SYNC_NOTE = 'Syncing third-party extensions… SillyBunny will validate each one and show a report when it finishes.';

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
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Paste the path to your SillyTavern folder first');
        expect(setServerAdminMessage).toHaveBeenLastCalledWith(
            built.note,
            'Paste the path to your SillyTavern folder or user data folder first.',
            'warn',
        );

        built.syncButton.click();
        await flushTicks();
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(2);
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
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Folder not found', 'Your SillyTavern data could not be imported', { escapeHtml: true });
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
        expect(globalThis.toastr.error).toHaveBeenCalledWith('2 synced, 1 failed. Check the sync report, then reload the page', 'Some extensions could not be synced');
        expect(groupCollapsed).toHaveBeenCalledTimes(1);
        expect(table).toHaveBeenCalledTimes(1);
        expect(groupEnd).toHaveBeenCalledTimes(1);
    });

    describe('in the Android app, which picks a folder', () => {
        const hostKey = Symbol.for('sillybunny.androidHost');
        let folders;

        beforeEach(() => {
            folders = {
                pick: jest.fn(async () => ({ state: 'picked', name: 'SillyTavern/data/default-user' })),
                copy: jest.fn(async (_part, onProgress) => {
                    onProgress(1200, 3400);
                    return { state: 'copied', path: '/data/copy' };
                }),
                release: jest.fn(),
            };
            globalThis[hostKey] = { folders };
        });

        afterEach(() => {
            delete globalThis[hostKey];
        });

        test('asks with the name of the folder, copies it after the confirmation, and imports the copy', async () => {
            const { built, setServerAdminMessage } = createHarness();
            expect(built.pathInput).toBeNull();
            mockOpenAlert.mockImplementationOnce(async ({ body }) => {
                expect(body).toContain('SillyTavern/data/default-user');
                expect(folders.copy).not.toHaveBeenCalled();
                return 'import';
            });
            let sent;
            mockFetchWithCsrfRetry.mockImplementationOnce(async (_endpoint, buildInit) => {
                sent = JSON.parse((await buildInit()).body);
                return { ok: false, status: 400, text: async () => JSON.stringify({ message: 'Nothing importable.' }) };
            });
            jest.spyOn(console, 'error').mockImplementation(() => {});

            built.folderButton.click();
            await flushTicks();

            expect(folders.copy).toHaveBeenCalledWith('account', expect.any(Function));
            expect(setServerAdminMessage).toHaveBeenCalledWith(built.note, `Copying files… ${(1200).toLocaleString()} of ${(3400).toLocaleString()}. Keep SillyBunny open until it finishes.`);
            expect(setServerAdminMessage).toHaveBeenCalledWith(built.note, FOLDER_NOTE);
            expect(sent).toEqual({ sourcePath: '/data/copy' });
            expect(folders.release).toHaveBeenCalledTimes(1);
            expect(built.folderButton.disabled).toBe(false);
        });

        test('releases the Android staging copy before wait and reload on successful folder import', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            const { built, wait } = createHarness();
            mockOpenAlert.mockResolvedValueOnce('import');
            mockFetchWithCsrfRetry.mockResolvedValueOnce({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ message: 'Imported 2 data sections from /data/copy.' }),
            });

            built.folderButton.click();
            await flushTicks(12);

            expect(folders.release).toHaveBeenCalledTimes(1);
            expect(wait).toHaveBeenCalledWith(700);
            expect(folders.release.mock.invocationCallOrder[0]).toBeLessThan(wait.mock.invocationCallOrder[0]);
        });

        test('syncs the extensions, and names the folder of the user in the report and warnings', async () => {
            const { built } = createHarness();
            mockOpenAlert.mockResolvedValueOnce('sync');
            const held = holdRequest();
            held.succeed({
                message: 'Synced 1 of 1 from /data/copy.',
                warningCount: 1,
                results: [{ name: 'tool', status: 'warning', warnings: ['Skipped link under /data/copy/extensions/tool'] }],
            });
            for (const method of ['groupCollapsed', 'table', 'groupEnd']) jest.spyOn(console, method).mockImplementation(() => {});

            built.syncButton.click();
            await flushTicks();

            expect(folders.copy).toHaveBeenCalledWith('extensions', expect.any(Function));
            expect(built.reportSummary.textContent).toBe('Synced 1 of 1 from SillyTavern/data/default-user.');
            expect(built.reportList.textContent).toContain('SillyTavern/data/default-user/extensions/tool');
            expect(built.reportList.textContent).not.toContain('/data/copy');
            expect(folders.release).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['a dismissed picker says nothing', { state: 'cancelled' }, null],
            ['a folder with no account is refused before the confirmation', { state: 'failed', reason: 'notFound' }, 'No SillyTavern user data was found there. Point to the app folder, its data folder, or a specific user folder.'],
            ['a reason that this version does not know still gets a message', { state: 'failed', reason: 'later' }, 'Failed to import that SillyTavern folder.'],
        ])('%s', async (_label, answer, message) => {
            const { built } = createHarness();
            folders.pick.mockResolvedValueOnce(answer);

            built.folderButton.click();
            await flushTicks();

            expect(mockOpenAlert).not.toHaveBeenCalled();
            expect(globalThis.toastr.error.mock.calls).toEqual(message ? [[message, 'The SillyTavern folder could not be opened', { escapeHtml: true }]] : []);
            expect(built.folderButton.disabled).toBe(false);
        });

        test('a declined confirmation gives the folder back and copies nothing', async () => {
            const { built } = createHarness();
            mockOpenAlert.mockResolvedValueOnce('cancel');

            built.folderButton.click();
            await flushTicks();

            expect(folders.copy).not.toHaveBeenCalled();
            expect(folders.release).toHaveBeenCalledTimes(1);
        });

        test('an older app without the picker keeps the path field', async () => {
            globalThis[hostKey] = {};
            const { built } = createHarness();

            built.folderButton.click();
            await flushTicks();

            expect(mockFocusAutoTarget).toHaveBeenCalledWith(built.pathInput);
        });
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
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Zip corrupt', 'Your backup ZIP could not be imported', { escapeHtml: true });
        expect(built.zipButton.disabled).toBe(false);
    });

    test('a folder import shows the spinner in place of the icon of Import Folder while it runs, and gives the icon back after a failure', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { built } = createHarness();
        built.pathInput.value = '/srv/st-old';
        mockOpenAlert.mockResolvedValueOnce('import');
        const request = holdRequest();

        built.folderButton.click();
        await flushTicks();

        expect(spinnerOf(built.folderButton)).not.toBeNull();
        expect(glyphOf(built.folderButton).style.display).toBe('none');
        expect(built.folderButton.disabled).toBe(true);
        expect(built.note.textContent).toBe(FOLDER_NOTE);
        expect(spinnerOf(built.syncButton)).toBeNull();
        expect(spinnerOf(built.zipButton)).toBeNull();

        request.fail(400, JSON.stringify({ error: 'Folder not found' }));
        await flushTicks(12);

        expect(built.note.dataset.tone).toBe('danger');
        expect(spinnerOf(built.folderButton)).toBeNull();
        expect(glyphOf(built.folderButton).style.display).toBe('');
        expect(built.folderButton.disabled).toBe(false);
    });

    test('a folder import that went through keeps the spinner, and the card insensitive, until the page reloads', async () => {
        // jsdom cannot reload, and reports that on the console.
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { built, wait } = createHarness();
        built.pathInput.value = '/srv/st-old';
        mockOpenAlert.mockResolvedValueOnce('import');
        mockFetchWithCsrfRetry.mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify({ message: 'Imported 3 data sections.' }) });

        built.folderButton.click();
        await flushTicks(12);

        expect(wait).toHaveBeenCalledWith(700);
        expect(spinnerOf(built.folderButton)).not.toBeNull();
        expect(built.folderButton.disabled).toBe(true);
        expect(built.zipButton.disabled).toBe(true);
    });

    test('an extension sync shows the spinner in place of the icon of Sync Extensions while it runs, and gives the icon back with its report', async () => {
        jest.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
        jest.spyOn(console, 'table').mockImplementation(() => {});
        jest.spyOn(console, 'groupEnd').mockImplementation(() => {});
        const { built } = createHarness();
        built.pathInput.value = '/srv/st-old';
        mockOpenAlert.mockResolvedValueOnce('sync');
        const request = holdRequest();

        built.syncButton.click();
        await flushTicks();

        expect(spinnerOf(built.syncButton)).not.toBeNull();
        expect(glyphOf(built.syncButton).style.display).toBe('none');
        expect(built.syncButton.disabled).toBe(true);
        expect(built.note.textContent).toBe(SYNC_NOTE);
        expect(spinnerOf(built.folderButton)).toBeNull();

        request.succeed({ readyCount: 1, results: [{ name: 'ext-ok', status: 'ready', copiedFiles: 2, checks: { manifestFound: true, manifestValid: true } }] });
        await flushTicks(12);

        expect(built.report.hidden).toBe(false);
        expect(spinnerOf(built.syncButton)).toBeNull();
        expect(glyphOf(built.syncButton).style.display).toBe('');
        expect(built.syncButton.disabled).toBe(false);
    });

    test('a backup ZIP import shows the spinner in place of the icon of its button while it runs, and gives the icon back after a failure', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { built } = createHarness();
        Object.defineProperty(built.zipFileInput, 'files', {
            configurable: true,
            value: [new File(['zip'], 'backup.zip', { type: 'application/zip' })],
        });
        mockOpenAlert.mockResolvedValueOnce('import');
        const request = holdRequest();

        built.zipFileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await flushTicks();

        expect(spinnerOf(built.zipButton)).not.toBeNull();
        expect(glyphOf(built.zipButton).style.display).toBe('none');
        expect(built.zipButton.disabled).toBe(true);
        expect(built.note.textContent).toBe(ZIP_NOTE);

        request.fail(500, 'Zip corrupt');
        await flushTicks(12);

        expect(spinnerOf(built.zipButton)).toBeNull();
        expect(glyphOf(built.zipButton).style.display).toBe('');
        expect(built.zipButton.disabled).toBe(false);
    });
});
