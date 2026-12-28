import { fetchWithCsrfRetry } from '../csrf-token-refresh.js';
import { eventSource, event_types } from '../events.js';
import { t } from '../i18n.js';
import { pickImportFolder, picksImportFolder, typedImportFolder } from '../sillybunny-android-folders.js';
import { openAlert } from '../sillybunny-editor/dialog.js';
import { setIconBusy } from '../sillybunny-editor/status-page.js';
import { focusAutoTarget } from '../sillybunny-editor/touch-focus.js';
import { isAdmin } from '../user.js';
import { refreshCsrfToken } from '../../script.js';

function getExtensionSyncStatusTone(status) {
    if (status === 'failed') {
        return 'danger';
    }

    if (status === 'warning') {
        return 'warn';
    }

    return 'good';
}

function getExtensionSyncStatusLabel(status) {
    if (status === 'failed') {
        return 'Failed';
    }

    if (status === 'warning') {
        return 'Needs Attention';
    }

    return 'Ready';
}

function getExtensionSyncCheckSummary(result) {
    const checks = [];
    const manifestFound = result?.checks?.manifestFound === true;
    const manifestValid = result?.checks?.manifestValid === true;
    const jsEntry = typeof result?.checks?.jsEntry === 'string' ? result.checks.jsEntry.trim() : '';
    const jsEntryExists = result?.checks?.jsEntryExists === true;
    const gitMetadataSkipped = result?.checks?.gitMetadataSkipped === true;

    checks.push(!manifestFound
        ? 'manifest missing'
        : manifestValid
            ? 'manifest OK'
            : 'manifest invalid');
    checks.push(jsEntry
        ? jsEntryExists
            ? `JS entry: ${jsEntry}`
            : `JS missing: ${jsEntry}`
        : 'no JS entry');

    if (gitMetadataSkipped) {
        checks.push('git metadata skipped');
    }

    return checks.join(' · ');
}

export function createImporterUiController({
    createElement,
    setButtonDisabled,
    setServerAdminPill,
    setServerAdminMessage,
    wait,
    waitForAuthorizedRequestHeaders,
}) {
    const state = {
        refs: null,
        busy: false,
        report: null,
    };

    function getRefs() {
        return state.refs;
    }

    function updateSillyTavernImportInteractivity() {
        const refs = getRefs();

        if (!refs) {
            return;
        }

        setButtonDisabled(refs.folderButton, state.busy);
        setButtonDisabled(refs.syncButton, state.busy);
        setButtonDisabled(refs.zipButton, state.busy);

        if (refs.pathInput instanceof HTMLInputElement) {
            refs.pathInput.disabled = state.busy;
        }
    }

    /**
     * Shows the folder import pane only to admins, because the server refuses the folder import and the extension sync to other users.
     * With accounts off, isAdmin() is true.
     */
    function updateFolderImportVisibility() {
        // .ds-row sets display: flex, which the hidden attribute does not override.
        for (const row of getRefs()?.folderRows ?? []) {
            if (row instanceof HTMLElement) {
                row.style.display = isAdmin() ? '' : 'none';
            }
        }
    }

    function setSillyTavernImportBusy(isBusy) {
        state.busy = Boolean(isBusy);
        updateSillyTavernImportInteractivity();
    }

    /**
     * Marks the card busy and shows the shared spinner in place of the icon of the control that started the action. A
     * folder or ZIP import that went through reloads the page, so it stays busy until the reload.
     * @param {HTMLElement | undefined} control
     * @param {boolean} busy
     */
    function setActionBusy(control, busy) {
        setSillyTavernImportBusy(busy);
        setIconBusy(control?.querySelector('i'), busy);
    }

    function renderSillyTavernExtensionSyncReport(reportData = null) {
        const refs = getRefs();
        const report = refs?.report;
        const summary = refs?.reportSummary;
        const help = refs?.reportHelp;
        const list = refs?.reportList;

        state.report = reportData;

        if (!(report instanceof HTMLElement) || !(summary instanceof HTMLElement) || !(help instanceof HTMLElement) || !(list instanceof HTMLElement)) {
            return;
        }

        if (!reportData || !Array.isArray(reportData.results) || reportData.results.length === 0) {
            report.hidden = true;
            summary.textContent = '';
            help.textContent = '';
            list.replaceChildren();
            return;
        }

        const results = reportData.results;
        const readyCount = Number(reportData.readyCount ?? 0) || 0;
        const warningCount = Number(reportData.warningCount ?? 0) || 0;
        const failedCount = Number(reportData.failedCount ?? 0) || 0;
        const syncedCount = readyCount + warningCount;
        const needsAttention = warningCount + failedCount > 0;
        const gitMetadataSkippedCount = Number(reportData.gitMetadataSkippedCount ?? 0)
            || results.filter(result => result?.checks?.gitMetadataSkipped === true).length;

        summary.textContent = reportData.message
            || `Synced ${syncedCount} of ${results.length} third-party extensions.`;
        help.textContent = needsAttention
            ? `If an extension still misbehaves after a reload, contact purachina with the extension name and the report below.${gitMetadataSkippedCount > 0 ? ` Git metadata was skipped on ${gitMetadataSkippedCount} extension${gitMetadataSkippedCount === 1 ? '' : 's'} to avoid permission issues, so built-in update tooling may need a reinstall later.` : ''}`
            : gitMetadataSkippedCount > 0
                ? `Reload when you are ready to activate the synced extensions. Git metadata was skipped on ${gitMetadataSkippedCount} extension${gitMetadataSkippedCount === 1 ? '' : 's'} to avoid permission issues, so built-in update tooling may need a reinstall later.`
                : 'Reload when you are ready to activate the synced extensions.';

        const items = results.map(result => {
            const card = createElement('article', { className: `sb-import-report-item is-${result?.status || 'warning'}` });
            const header = createElement('div', { className: 'sb-import-report-item-header' });
            const titleGroup = createElement('div', { className: 'sb-import-report-item-title' });
            const title = createElement('strong', { text: result?.displayName || result?.name || 'Unknown Extension' });
            const metaParts = [];

            if (result?.version) {
                metaParts.push(`v${result.version}`);
            }

            if (result?.author) {
                metaParts.push(result.author);
            }

            const meta = createElement('small', {
                className: 'sb-import-report-item-meta',
                text: metaParts.join(' • '),
            });
            const pill = createElement('span', { className: 'sb-server-pill' });

            setServerAdminPill(pill, getExtensionSyncStatusLabel(result?.status), getExtensionSyncStatusTone(result?.status));
            titleGroup.append(title);

            if (metaParts.length > 0) {
                titleGroup.append(meta);
            }

            header.append(titleGroup, pill);

            const body = createElement('div', { className: 'sb-import-report-item-body' });
            const copiedFiles = Number(result?.copiedFiles ?? 0) || 0;
            const statusLine = createElement('p', {
                className: 'sb-import-report-item-copy',
                text: result?.status === 'failed'
                    ? (result?.error || 'This extension could not be synced.')
                    : `Copied ${copiedFiles} file${copiedFiles === 1 ? '' : 's'} into ${result?.name || 'extension'}.`,
            });
            const checksLine = createElement('p', {
                className: 'sb-import-report-item-checks',
                text: getExtensionSyncCheckSummary(result),
            });

            body.append(statusLine, checksLine);

            if (Array.isArray(result?.warnings) && result.warnings.length > 0) {
                const warningList = createElement('ul', { className: 'sb-import-report-warnings' });

                for (const warning of result.warnings) {
                    warningList.appendChild(createElement('li', { text: warning }));
                }

                body.appendChild(warningList);
            }

            card.append(header, body);
            return card;
        });

        list.replaceChildren(...items);
        report.hidden = false;
    }

    function logSillyTavernExtensionSyncReport(reportData) {
        if (!reportData || !Array.isArray(reportData.results)) {
            return;
        }

        console.groupCollapsed(`[SillyBunny] Third-party extension sync report (${reportData.results.length})`);
        console.table(reportData.results.map(result => ({
            name: result?.name || '',
            displayName: result?.displayName || '',
            status: result?.status || '',
            copiedFiles: Number(result?.copiedFiles ?? 0) || 0,
            manifestFound: result?.checks?.manifestFound === true,
            manifestValid: result?.checks?.manifestValid === true,
            jsEntry: result?.checks?.jsEntry || '',
            jsEntryExists: result?.checks?.jsEntryExists === true,
            gitMetadataSkipped: result?.checks?.gitMetadataSkipped === true,
            warningCount: Array.isArray(result?.warnings) ? result.warnings.length : 0,
            error: result?.error || '',
        })));
        console.groupEnd();
    }

    async function requestUserPrivateAction(endpoint, { body = {}, useFormData = false } = {}) {
        const buildRequest = async () => {
            const requestHeaders = await waitForAuthorizedRequestHeaders();
            const headers = useFormData
                ? (() => {
                    const multipartHeaders = { ...requestHeaders };
                    delete multipartHeaders['Content-Type'];
                    delete multipartHeaders['content-type'];
                    return multipartHeaders;
                })()
                : requestHeaders;

            return {
                method: 'POST',
                headers,
                body: useFormData ? body : JSON.stringify(body),
            };
        };

        const response = await fetchWithCsrfRetry(endpoint, buildRequest, { refreshCsrfToken });

        const text = await response.text();
        let data = null;

        try {
            data = text ? JSON.parse(text) : {};
        } catch {
            data = { message: text };
        }

        if (!response.ok) {
            throw new Error(data?.error || data?.message || text || `Request failed with status ${response.status}.`);
        }

        return data;
    }

    /**
     * Shows a toast and status message on picker/input errors before returning null.
     * @param {object} options
     * @param {'account' | 'extensions'} options.part
     * @param {string} options.title Title of the toasts
     * @param {string} options.emptyNote What the card says when no path is typed
     * @returns {Promise<import('../sillybunny-android-folders.js').ImportFolder | null>} Null when there is none to import
     */
    async function chooseImportFolder({ part, title, emptyNote }) {
        const refs = getRefs();

        if (!picksImportFolder()) {
            const sourcePath = refs.pathInput.value.trim();
            if (sourcePath) {
                return typedImportFolder(sourcePath);
            }
            setServerAdminMessage(refs.note, emptyNote, 'warn');
            toastr.warning('Paste a SillyTavern folder path first', title);
            focusAutoTarget(refs.pathInput);
            return null;
        }

        try {
            return await pickImportFolder(part);
        } catch (error) {
            setServerAdminMessage(refs.note, error.message, 'danger');
            toastr.error(error.message, title);
            return null;
        }
    }

    function rewriteSourcePath(text, sourcePath, displayName) {
        if (typeof text !== 'string' || !sourcePath || sourcePath === displayName) return text;
        return text.replaceAll(sourcePath, () => displayName);
    }

    /**
     * Sends a folder to an import route. The Android app first copies a picked folder to where the server can read it.
     * The reply then names the folder of the user, not that copy.
     */
    async function requestFolderAction(endpoint, folder, runningNote) {
        const refs = getRefs();
        const sourcePath = await folder.open((done, total) => {
            setServerAdminMessage(refs.note, `Copying files… ${done.toLocaleString()} of ${total.toLocaleString()}. Keep SillyBunny open until it finishes.`);
        });
        if (runningNote) {
            setServerAdminMessage(refs.note, runningNote);
        }
        let result;
        try {
            result = await requestUserPrivateAction(endpoint, { body: { sourcePath } });
        } catch (error) {
            if (error instanceof Error && sourcePath && sourcePath !== folder.name && error.message.includes(sourcePath)) {
                throw new Error(rewriteSourcePath(error.message, sourcePath, folder.name));
            }
            throw error;
        }
        if (!result || sourcePath === folder.name) return result;
        return {
            ...result,
            ...(result.message ? { message: rewriteSourcePath(result.message, sourcePath, folder.name) } : {}),
            ...(Array.isArray(result.results)
                ? {
                    results: result.results.map(item => ({
                        ...item,
                        ...(item?.error ? { error: rewriteSourcePath(item.error, sourcePath, folder.name) } : {}),
                        ...(Array.isArray(item?.warnings)
                            ? { warnings: item.warnings.map(warning => rewriteSourcePath(warning, sourcePath, folder.name)) }
                            : {}),
                    })),
                }
                : {}),
        };
    }

    async function handleSillyTavernFolderImport() {
        const refs = getRefs();

        if (!refs || state.busy) {
            return;
        }

        // Keep the card busy across folder picking and confirmation so another action cannot replace the pending Android folder job.
        setSillyTavernImportBusy(true);
        let folder = null;
        let running = false;
        try {
            folder = await chooseImportFolder({
                part: 'account',
                title: 'Import SillyTavern',
                emptyNote: 'Paste the path to your SillyTavern folder or user data folder first.',
            });
            if (!folder) {
                return;
            }

            const response = await openAlert({
                heading: 'Import data from this folder into the current SillyBunny account?',
                body: `${folder.name}\n\nFiles with the same name will be replaced, and the page will reload when the import finishes.`,
                responses: [
                    { id: 'cancel', label: t`Cancel` },
                    { id: 'import', label: 'Import', appearance: 'destructive' },
                ],
            });
            if (response !== 'import') {
                return;
            }

            running = true;
            const runningNote = 'Importing folder data… A large library can take several minutes. Keep SillyBunny open until the page reloads.';
            setActionBusy(refs.folderButton, true);
            renderSillyTavernExtensionSyncReport(null);
            setServerAdminMessage(refs.note, runningNote);

            const result = await requestFolderAction('/api/users/import-sillytavern/folder', folder, runningNote);
            // Release the Android staging copy before reload triggers pagehide/abandon.
            folder.close();

            setServerAdminMessage(refs.note, result?.message || 'Folder import finished. Reloading…', 'good');
            toastr.success(result?.message || 'Folder import finished. Reloading…', 'Import SillyTavern');
            await wait(700);
            location.reload();
        } catch (error) {
            console.error('Failed to import SillyTavern folder.', error);
            setServerAdminMessage(refs.note, error.message || 'Failed to import from that folder path.', 'danger');
            toastr.error(error.message || 'Failed to import from that folder path', 'Import SillyTavern');
            setActionBusy(refs.folderButton, false);
        } finally {
            folder?.close();
            if (!running) {
                setSillyTavernImportBusy(false);
            }
        }
    }

    async function handleSillyTavernExtensionSync() {
        const refs = getRefs();

        if (!refs || state.busy) {
            return;
        }

        // Keep the card busy across folder picking and confirmation so another action cannot replace the pending Android folder job.
        setSillyTavernImportBusy(true);
        let folder = null;
        let running = false;
        try {
            folder = await chooseImportFolder({
                part: 'extensions',
                title: 'Sync Extensions',
                emptyNote: 'Paste the path to your existing SillyTavern folder before syncing extensions.',
            });
            if (!folder) {
                return;
            }

            const response = await openAlert({
                heading: 'Sync third-party extensions from this SillyTavern folder into the current SillyBunny account?',
                body: `${folder.name}\n\nMatching extension folders will be replaced. SillyBunny will show a detailed report instead of reloading immediately.`,
                responses: [
                    { id: 'cancel', label: t`Cancel` },
                    { id: 'sync', label: t`Sync`, appearance: 'destructive' },
                ],
            });
            if (response !== 'sync') {
                return;
            }

            running = true;
            const runningNote = 'Syncing third-party extensions… SillyBunny will validate each one and show a report when it finishes.';
            setActionBusy(refs.syncButton, true);
            renderSillyTavernExtensionSyncReport(null);
            setServerAdminMessage(refs.note, runningNote);

            const result = await requestFolderAction('/api/users/import-sillytavern/extensions', folder, runningNote);
            const warningCount = Number(result?.warningCount ?? 0) || 0;
            const failedCount = Number(result?.failedCount ?? 0) || 0;
            const needsAttention = warningCount + failedCount > 0;
            const gitMetadataSkippedCount = Number(result?.gitMetadataSkippedCount ?? 0) || 0;
            const message = needsAttention
                ? `${result?.message || 'Extension sync finished with warnings.'} If something still looks broken after a reload, contact purachina with the report below.`
                : `${result?.message || 'Extension sync finished.'} Reload when you are ready to activate the synced extensions.${gitMetadataSkippedCount > 0 ? ` Git metadata was skipped on ${gitMetadataSkippedCount} extension${gitMetadataSkippedCount === 1 ? '' : 's'} to avoid permission issues, so built-in update tooling may need a reinstall later.` : ''}`;
            const tone = failedCount > 0 ? 'danger' : warningCount > 0 ? 'warn' : 'good';

            renderSillyTavernExtensionSyncReport(result);
            logSillyTavernExtensionSyncReport(result);
            setServerAdminMessage(refs.note, message, tone);

            if (failedCount > 0) {
                toastr.error(result?.message || 'Some extensions could not be synced', 'Sync Extensions');
            } else if (warningCount > 0) {
                toastr.warning(result?.message || 'Extension sync finished with warnings', 'Sync Extensions');
            } else {
                toastr.success(result?.message || 'Extension sync finished', 'Sync Extensions');
            }
        } catch (error) {
            console.error('Failed to sync SillyTavern third-party extensions.', error);
            setServerAdminMessage(refs.note, error.message || 'Failed to sync third-party extensions from that folder.', 'danger');
            toastr.error(error.message || 'Failed to sync third-party extensions from that folder', 'Sync Extensions');
        } finally {
            folder?.close();
            if (running) {
                setActionBusy(refs.syncButton, false);
            } else {
                setSillyTavernImportBusy(false);
            }
        }
    }

    async function handleSillyTavernZipImport(file) {
        const refs = getRefs();

        if (!(file instanceof File) || state.busy || !refs) {
            return;
        }

        const response = await openAlert({
            heading: 'Import this SillyTavern backup ZIP into the current SillyBunny account?',
            body: `${file.name}\n\nFiles with the same name will be replaced, and the page will reload when the import finishes.`,
            responses: [
                { id: 'cancel', label: t`Cancel` },
                { id: 'import', label: 'Import', appearance: 'destructive' },
            ],
        });
        if (response !== 'import') {
            if (refs.zipFileInput instanceof HTMLInputElement) {
                refs.zipFileInput.value = '';
            }

            return;
        }

        const formData = new FormData();
        formData.append('avatar', file, file.name);

        setActionBusy(refs.zipButton, true);
        renderSillyTavernExtensionSyncReport(null);
        setServerAdminMessage(refs.note, 'Importing backup ZIP… A large library can take several minutes. Keep SillyBunny open until the page reloads.');

        try {
            const result = await requestUserPrivateAction('/api/users/import-sillytavern/zip', {
                body: formData,
                useFormData: true,
            });

            setServerAdminMessage(refs.note, result?.message || 'Backup ZIP imported. Reloading…', 'good');
            toastr.success(result?.message || 'Backup ZIP imported. Reloading…', 'Import SillyTavern');
            await wait(700);
            location.reload();
        } catch (error) {
            console.error('Failed to import SillyTavern backup ZIP.', error);
            setServerAdminMessage(refs.note, error.message || 'Failed to import that backup ZIP.', 'danger');
            toastr.error(error.message || 'Failed to import that backup ZIP', 'Import SillyTavern');
            setActionBusy(refs.zipButton, false);
        } finally {
            if (refs.zipFileInput instanceof HTMLInputElement) {
                refs.zipFileInput.value = '';
            }
        }
    }

    function injectSillyTavernImportCard(host, { buildImportGroup }) {
        // Import & Restore lives on the Data & Security tab. It is injected only when that panel is built:
        // before then the settings container is detached, and an earlier call would paint the group into
        // another tab.
        if (!(host instanceof HTMLElement) || host.querySelector('#sb-import-card')) {
            return;
        }

        const built = buildImportGroup({ picksFolder: picksImportFolder() });
        const placeholder = host.querySelector('#SillyTavernImportSection');
        if (placeholder) {
            placeholder.replaceWith(built.section);
        } else {
            host.prepend(built.section);
        }

        const { folderButton, syncButton, pathInput, zipButton, zipFileInput, zipFileName } = built;
        state.refs = {
            card: built.card,
            folderPane: built.folderPane,
            folderRows: built.folderRows,
            pathInput,
            folderButton,
            syncButton,
            zipButton,
            zipFileInput,
            zipFileName,
            note: built.note,
            report: built.report,
            reportSummary: built.reportSummary,
            reportHelp: built.reportHelp,
            reportList: built.reportList,
        };

        folderButton.addEventListener('click', handleSillyTavernFolderImport);
        syncButton.addEventListener('click', handleSillyTavernExtensionSync);
        pathInput?.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                void handleSillyTavernFolderImport();
            }
        });

        zipButton.addEventListener('click', () => zipFileInput.click());
        zipFileInput.addEventListener('change', () => {
            const [file] = Array.from(zipFileInput.files ?? []);
            zipFileName.textContent = file?.name || 'No ZIP selected yet';

            if (file) {
                void handleSillyTavernZipImport(file);
            }
        });

        updateSillyTavernImportInteractivity();
        updateFolderImportVisibility();
        // isAdmin() is true until the client knows that accounts are on, and then false until /api/users/me answers.
        // getSettings() does both before it emits SETTINGS_LOADED, so a card built after that event already sees the final value.
        eventSource.on(event_types.SETTINGS_LOADED, updateFolderImportVisibility);
    }

    return {
        updateSillyTavernImportInteractivity,
        updateFolderImportVisibility,
        setSillyTavernImportBusy,
        renderSillyTavernExtensionSyncReport,
        logSillyTavernExtensionSyncReport,
        injectSillyTavernImportCard,
    };
}
