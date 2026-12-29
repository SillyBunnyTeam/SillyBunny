import { loadListEditorStyles } from './sillybunny-editor/list-shell.js';
import { createButtonRow, createRow, createSwitchRow } from './sillybunny-editor/rows.js';

const SB_CONSOLE_LOG_LIMIT = 260;
const SB_CONSOLE_LOG_REFRESH_MS = 2500;
const SB_CONSOLE_LOG_STICKY_THRESHOLD = 28;

export function createConsoleLogs({ createElement, createShellPanel, isShellTabOpen, requestServerAdmin, setServerAdminMessage, setServerAdminPill }) {
    const state = {
        /** @type {{ statusPill: HTMLElement, refreshRow: { setDisabled: (disabled: boolean) => void }, pauseLabel: HTMLElement, statusNote: HTMLElement, output: HTMLElement, verboseLoggingStatus: HTMLElement, verboseLoggingActionButton: HTMLInputElement } | null} */
        refs: null,
        entries: [],
        latestId: 0,
        captureStartedAt: 0,
        totalBuffered: 0,
        refreshTimer: 0,
        busy: false,
        paused: false,
        lastUpdatedAt: 0,
        lastError: '',
        configBusy: false,
        configLoaded: false,
        configPath: '',
        configLastModifiedMs: 0,
        verboseLoggingEnabled: false,
    };

    function isConsoleLogsTabActive() {
        return isShellTabOpen('right', 'logs');
    }

    function formatConsoleLogTime(timestamp) {
        const date = new Date(Number(timestamp));
        if (Number.isNaN(date.getTime())) {
            return '00:00:00';
        }

        return date.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        });
    }

    function formatConsoleLogDateTime(timestamp) {
        const date = new Date(Number(timestamp));
        if (Number.isNaN(date.getTime())) {
            return 'Unknown';
        }

        return date.toLocaleString([], {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        });
    }

    function formatConsoleLogEntry(entry) {
        const stream = String(entry?.stream ?? 'stdout').toUpperCase().padEnd(6);
        const message = String(entry?.message ?? '');
        return `[${formatConsoleLogTime(entry?.timestamp)}] ${stream} ${message}`;
    }

    function isScrolledNearBottom(element, threshold = SB_CONSOLE_LOG_STICKY_THRESHOLD) {
        if (!(element instanceof HTMLElement)) {
            return true;
        }

        return (element.scrollHeight - element.scrollTop - element.clientHeight) <= threshold;
    }

    function updateConsoleLogsInteractivity() {
        const refs = state.refs;

        if (!refs) {
            return;
        }

        refs.pauseLabel.textContent = state.paused ? 'Resume Live' : 'Pause Live';
        refs.refreshRow.setDisabled(state.busy);
        refs.verboseLoggingActionButton.disabled = state.busy || state.configBusy || !state.configLoaded;
    }

    function setConsoleLogsVerboseLoggingUI(value) {
        const refs = state.refs;
        const enabled = Number(value) === 0;

        state.verboseLoggingEnabled = enabled;

        if (refs?.verboseLoggingStatus instanceof HTMLElement) {
            refs.verboseLoggingStatus.textContent = enabled
                ? 'Verbose logging is enabled.'
                : 'Standard logging is enabled';
            refs.verboseLoggingStatus.dataset.state = enabled ? 'warn' : 'neutral';
        }

        if (refs?.verboseLoggingActionButton instanceof HTMLInputElement) {
            refs.verboseLoggingActionButton.checked = enabled;
        }

        updateConsoleLogsInteractivity();
    }

    function getLoggingConfigTextFromYaml(content) {
        if (typeof content !== 'string' || !content.trim()) {
            return 1;
        }

        const match = content.match(/^\s*minLogLevel:\s*(\d+)\s*$/m);
        return match ? Number(match[1]) : 1;
    }

    function replaceLoggingMinLogLevel(content, nextLevel) {
        const desiredLevel = Number(nextLevel) === 0 ? 0 : 1;
        const minLogLevelPattern = /^(\s*minLogLevel:\s*)(\d+)\s*$/m;

        if (minLogLevelPattern.test(content)) {
            return content.replace(minLogLevelPattern, `$1${desiredLevel}`);
        }

        const loggingHeaderPattern = /^(logging:\s*\n)(?:\s*#.*\n)*?/m;
        if (loggingHeaderPattern.test(content)) {
            return content.replace(loggingHeaderPattern, (match) => `${match}  minLogLevel: ${desiredLevel}\n`);
        }

        return `${content.trimEnd()}\n\nlogging:\n  minLogLevel: ${desiredLevel}\n`;
    }

    async function refreshConsoleLogsConfig() {
        const refs = state.refs;

        if (!refs) {
            return;
        }

        state.configBusy = true;
        updateConsoleLogsInteractivity();

        try {
            const data = await requestServerAdmin('/api/server-admin/config/get');
            const content = String(data?.content ?? '');
            const enabled = getLoggingConfigTextFromYaml(content) === 0;

            state.configLoaded = true;
            state.configPath = String(data?.path ?? '');
            state.configLastModifiedMs = Number(data?.lastModifiedMs ?? 0) || 0;
            setConsoleLogsVerboseLoggingUI(enabled ? 0 : 1);
        } catch (error) {
            state.configLoaded = false;
            state.verboseLoggingEnabled = false;
            if (refs?.verboseLoggingStatus instanceof HTMLElement) {
                refs.verboseLoggingStatus.textContent = error?.message || 'Failed to load config.yaml.';
                refs.verboseLoggingStatus.dataset.state = 'danger';
            }
            console.error('Failed to load logging config for Console Logs.', error);
        } finally {
            state.configBusy = false;
            updateConsoleLogsInteractivity();
        }
    }

    async function toggleConsoleLogsVerboseLogging() {
        const refs = state.refs;

        if (!refs || !state.configLoaded || state.configBusy || state.busy) {
            return;
        }

        state.configBusy = true;
        updateConsoleLogsInteractivity();

        try {
            const data = await requestServerAdmin('/api/server-admin/config/get');
            const content = String(data?.content ?? '');
            const nextEnabled = !state.verboseLoggingEnabled;
            const nextContent = replaceLoggingMinLogLevel(content, nextEnabled ? 0 : 1);
            const result = await requestServerAdmin('/api/server-admin/config/save', {
                content: nextContent,
                expectedLastModifiedMs: Number(data?.lastModifiedMs ?? 0) || state.configLastModifiedMs,
                restart: false,
            });

            state.configPath = String(result?.path ?? state.configPath);
            state.configLastModifiedMs = Number(result?.lastModifiedMs ?? 0) || state.configLastModifiedMs;
            setConsoleLogsVerboseLoggingUI(nextEnabled ? 0 : 1);
            if (refs.verboseLoggingStatus instanceof HTMLElement) {
                refs.verboseLoggingStatus.textContent = result?.message || 'Logging config saved.';
                refs.verboseLoggingStatus.dataset.state = 'saved';
            }
            globalThis.toastr?.success?.('Logging config saved. Restart SillyBunny to apply it.', 'Console logs');
        } catch (error) {
            setConsoleLogsVerboseLoggingUI(state.verboseLoggingEnabled ? 0 : 1);
            console.error('Failed to save logging config for Console Logs.', error);
            if (refs?.verboseLoggingStatus instanceof HTMLElement) {
                refs.verboseLoggingStatus.textContent = error?.message || 'Failed to save logging config.';
                refs.verboseLoggingStatus.dataset.state = 'danger';
            }
            globalThis.toastr?.error?.(error?.message || 'Failed to save logging config', 'Console logs');
        } finally {
            state.configBusy = false;
            updateConsoleLogsInteractivity();
        }
    }

    function renderConsoleLogsStatus() {
        const refs = state.refs;

        if (!refs) {
            return;
        }

        if (state.lastError) {
            setServerAdminPill(refs.statusPill, 'Unavailable', 'danger');
            setServerAdminMessage(refs.statusNote, state.lastError, 'danger');
            return;
        }

        const linesShown = state.entries.length;
        const totalBuffered = state.totalBuffered || linesShown;
        const noteParts = [`Showing ${linesShown} of ${totalBuffered} recent console line${totalBuffered === 1 ? '' : 's'}`];

        if (state.captureStartedAt) {
            noteParts.push(`Capture started ${formatConsoleLogDateTime(state.captureStartedAt)}`);
        }

        if (state.lastUpdatedAt) {
            noteParts.push(`Last updated ${formatConsoleLogTime(state.lastUpdatedAt)}`);
        }

        noteParts.push(state.paused
            ? 'Live polling is paused'
            : `Refreshes every ${(SB_CONSOLE_LOG_REFRESH_MS / 1000).toFixed(1).replace(/\.0$/, '')} seconds while this tab is open`);

        setServerAdminPill(refs.statusPill, state.busy ? 'Loading…' : state.paused ? 'Paused' : 'Live', state.paused ? 'warn' : 'good');
        // The parts carry no period of their own, so the note is one text whose sentences are joined here and not several captions.
        setServerAdminMessage(refs.statusNote, `${noteParts.join('. ')}.`, state.paused ? 'warn' : 'neutral');
    }

    function renderConsoleLogsOutput({ preserveScroll = true } = {}) {
        const refs = state.refs;
        const output = refs?.output;

        if (!(output instanceof HTMLElement)) {
            return;
        }

        const shouldStickToBottom = !preserveScroll || isScrolledNearBottom(output);
        output.textContent = state.entries.length
            ? state.entries.map(formatConsoleLogEntry).join('\n')
            : 'No console output has been captured yet for this server process.';
        output.classList.toggle('is-empty', state.entries.length === 0);

        if (shouldStickToBottom) {
            output.scrollTop = output.scrollHeight;
        }

        renderConsoleLogsStatus();
    }

    function scheduleConsoleLogsRefresh(delay = SB_CONSOLE_LOG_REFRESH_MS) {
        window.clearTimeout(state.refreshTimer);
        state.refreshTimer = 0;

        if (state.paused || !isConsoleLogsTabActive()) {
            return;
        }

        state.refreshTimer = window.setTimeout(() => {
            void refreshConsoleLogs();
        }, delay);
    }

    async function refreshConsoleLogs({ forceFull = false } = {}) {
        const refs = state.refs;

        if (!refs) {
            return;
        }

        window.clearTimeout(state.refreshTimer);
        state.refreshTimer = 0;

        if (state.busy) {
            scheduleConsoleLogsRefresh();
            return;
        }

        state.busy = true;
        updateConsoleLogsInteractivity();
        renderConsoleLogsStatus();

        const requestBody = {
            limit: SB_CONSOLE_LOG_LIMIT,
        };

        if (!forceFull && state.latestId > 0) {
            requestBody.afterId = state.latestId;
        }

        try {
            const data = await requestServerAdmin('/api/server-admin/logs', requestBody);
            const nextEntries = Array.isArray(data?.entries)
                ? data.entries.map(entry => ({
                    id: Number(entry?.id ?? 0) || 0,
                    timestamp: Number(entry?.timestamp ?? 0) || 0,
                    stream: String(entry?.stream ?? 'stdout'),
                    message: String(entry?.message ?? ''),
                })).filter(entry => entry.id > 0)
                : [];

            if (forceFull || !requestBody.afterId || data?.truncated) {
                state.entries = nextEntries.slice(-SB_CONSOLE_LOG_LIMIT);
            } else if (nextEntries.length > 0) {
                const mergedEntries = new Map(state.entries.map(entry => [entry.id, entry]));

                for (const entry of nextEntries) {
                    mergedEntries.set(entry.id, entry);
                }

                state.entries = Array.from(mergedEntries.values())
                    .sort((left, right) => left.id - right.id)
                    .slice(-SB_CONSOLE_LOG_LIMIT);
            }

            state.latestId = Number(data?.latestId ?? state.latestId) || state.latestId;
            state.captureStartedAt = Number(data?.captureStartedAt ?? state.captureStartedAt) || state.captureStartedAt;
            state.totalBuffered = Number(data?.totalBuffered ?? state.totalBuffered) || state.totalBuffered;
            state.lastUpdatedAt = Date.now();
            state.lastError = '';
            renderConsoleLogsOutput();
        } catch (error) {
            console.error('Failed to refresh console logs panel.', error);
            state.lastError = error.message || 'Failed to read console logs.';
            renderConsoleLogsStatus();
        } finally {
            state.busy = false;
            updateConsoleLogsInteractivity();
            renderConsoleLogsStatus();
            scheduleConsoleLogsRefresh();
        }
    }

    function toggleConsoleLogsPolling() {
        state.paused = !state.paused;

        if (state.paused) {
            window.clearTimeout(state.refreshTimer);
            state.refreshTimer = 0;
        }

        updateConsoleLogsInteractivity();
        renderConsoleLogsStatus();

        if (!state.paused) {
            void refreshConsoleLogs({ forceFull: state.latestId === 0 });
        }
    }

    function createServerToolsHeading(title, description) {
        const header = createElement('div', { className: 'sb-settings-flat-header sb-settings-category-header' });
        const heading = createElement('div', { className: 'flex-container flexFlowColumn sb-settings-category-heading' });
        heading.append(
            createElement('h3', { className: 'ds-pref-group-heading sb-settings-category-title', text: title }),
            createElement('small', { text: description }),
        );
        header.append(heading);
        return header;
    }

    function createServerToolsGroup(title, description, className) {
        const section = createElement('section', { className: 'sb-settings-flat-section sb-settings-category', attrs: { 'data-sb-presentation': 'manual' } });
        const header = createServerToolsHeading(title, description);
        const body = createElement('div', { className: `ds-pref-group sb-settings-category-body ${className}` });
        section.append(header, body);
        return { section, header, body };
    }

    function buildConsoleLogsPanel() {
        const { panel, scroller } = createShellPanel({
            id: 'console-logs',
        });

        const column = createElement('div', { className: 'sb-shell-column sb-console-log-column' });
        const { section: card, body: cardBody } = createServerToolsGroup('Console Logs', 'Watch the recent terminal output from the running SillyBunny process here, without keeping a terminal window open on the side. This mirrors the current process output captured from stdout and stderr. Only logs from the current SillyBunny session are available here.', 'sb-console-log-card');
        const statusPill = createElement('span', { className: 'sb-server-pill', text: 'Loading…' });
        const statusNote = createElement('small', { className: 'ds-row-subtitle sb-console-log-note' });
        const { row: header } = createRow({ label: '', field: 'console-log-status' });
        header.querySelector('.ds-row-label')?.append(statusPill);
        header.querySelector('.ds-row-text')?.append(statusNote);
        const refreshRow = createButtonRow({
            label: 'Refresh Now',
            field: 'console-log-refresh',
            onActivate: () => {
                void refreshConsoleLogs({ forceFull: state.latestId === 0 });
            },
        });
        const pauseRow = createButtonRow({ label: 'Pause Live', field: 'console-log-pause', onActivate: toggleConsoleLogsPolling });
        const pauseLabel = pauseRow.row.querySelector('.ds-row-label');

        const outputFrame = createElement('div', { className: 'sb-console-log-frame' });
        const output = createElement('pre', { className: 'sb-server-output sb-console-log-output', attrs: { tabindex: '0' } });
        const verboseLoggingActionButton = createElement('input', {
            className: 'sb-console-log-verbose-action',
            attrs: { type: 'checkbox', 'aria-label': 'Verbose Debug Logging' },
        });
        const { row: verboseLoggingRow } = createSwitchRow({
            label: 'Verbose Debug Logging',
            subtitle: 'Enable full debugging console output for advanced troubleshooting. Changes are saved to config.yaml and apply after a restart.',
            field: 'console-log-verbose',
            input: verboseLoggingActionButton,
        });
        const verboseLoggingStatus = createElement('small', { className: 'ds-row-subtitle sb-console-log-state', text: 'Loading…' });
        verboseLoggingRow.querySelector('.ds-row-text')?.append(verboseLoggingStatus);

        outputFrame.append(output);
        cardBody.append(header, outputFrame, refreshRow.row, pauseRow.row, verboseLoggingRow);
        column.append(card);
        scroller.appendChild(column);
        void loadListEditorStyles();

        state.refs = {
            statusPill,
            refreshRow,
            pauseLabel,
            statusNote,
            output,
            verboseLoggingStatus,
            verboseLoggingActionButton,
        };

        verboseLoggingActionButton.addEventListener('change', () => {
            void toggleConsoleLogsVerboseLogging();
        });
        verboseLoggingActionButton.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (!event.repeat && !verboseLoggingActionButton.disabled) verboseLoggingActionButton.click();
        });

        renderConsoleLogsOutput({ preserveScroll: false });
        updateConsoleLogsInteractivity();

        return {
            id: 'console-logs',
            panel,
            button: null,
            searchRoot: column,
            onActivate: () => {
                void refreshConsoleLogsConfig();
                void refreshConsoleLogs({ forceFull: state.latestId === 0 });
                scheduleConsoleLogsRefresh(0);
            },
            onDeactivate: () => {
                window.clearTimeout(state.refreshTimer);
                state.refreshTimer = 0;
            },
        };
    }

    return buildConsoleLogsPanel;
}
