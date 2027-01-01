/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as yaml from 'yaml';
import { fileURLToPath } from 'node:url';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import * as requestErrors from '../../../public/scripts/sillybunny-request-errors.js';
import { SB_SHELLS } from '../../../public/scripts/sillybunny-settings-subpage-descriptors.js';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const LOGS_ROUTE = '/api/server-admin/logs';
const CONFIG_GET = '/api/server-admin/config/get';
const CONFIG_SAVE = '/api/server-admin/config/save';
const REFRESH_MS = 2500;

// The shell stores the id of the open tab as the descriptors register it, so the test takes the id from them.
const logsTabId = SB_SHELLS.right.customTabs.find(tab => tab.legacyIds?.includes('console-logs')).id;

const cleanups = [];

function jsonResponse(data, status = 200) {
    return { ok: status === 200, status, text: async () => JSON.stringify(data) };
}

async function mountConsoleLogs(respond) {
    const logRequests = [];
    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn(async (url, options) => {
        const body = JSON.parse(options?.body ?? '{}');
        if (url === LOGS_ROUTE) logRequests.push(body);
        const reply = respond?.(url, body);
        if (reply) return reply;
        if (url !== LOGS_ROUTE) return jsonResponse({});
        const id = logRequests.length;
        return jsonResponse({ entries: [{ id, timestamp: 1, stream: 'stdout', message: 'line' }], latestId: id });
    });
    globalThis.fetch = fetchMock;
    window.fetch = fetchMock;
    cleanups.push(() => {
        globalThis.fetch = originalFetch;
        window.fetch = originalFetch;
    });

    jest.resetModules();
    await jest.unstable_mockModule(pub('lib.js'), () => ({ yaml }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({ openAlert: jest.fn() }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-shell.js'), () => ({ loadListEditorStyles: jest.fn(async () => {}) }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/picker.js'), () => ({ closePicker: jest.fn(), isPickerOpen: () => false, openPicker: jest.fn() }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
    await jest.unstable_mockModule(pub('scripts/sillybunny-install-notice.js'), () => ({ isUpdateCheckOn: () => true, setUpdateCheckOn: jest.fn() }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-request-errors.js'), () => ({ ...requestErrors, markServerUpdate: jest.fn() }));

    const { createServerTools } = await import('../../../public/scripts/sillybunny-server-tools.js');
    let openTab = logsTabId;
    const tools = createServerTools({
        createElement(tag, { className = '', id = '', text = '', attrs = {} } = {}) {
            const element = document.createElement(tag);
            if (className) element.className = className;
            if (id) element.id = id;
            if (text) element.textContent = text;
            for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
            return element;
        },
        createShellPanel() {
            const panel = document.createElement('section');
            const scroller = document.createElement('div');
            panel.append(scroller);
            return { panel, scroller };
        },
        hasServerReturnedAfterRestart: () => true,
        getSillyTavernContext: () => ({ powerUserSettings: {} }),
        isShellOpen: () => true,
        isShellTabOpen: (shellKey, tabId) => shellKey === 'right' && tabId === openTab,
        setButtonDisabled: jest.fn(),
        setServerAdminMessage: (element, text) => { element.textContent = text; },
        setServerAdminPill: (element, text) => { element.textContent = text; },
        wait: async () => {},
        waitForAuthorizedRequestHeaders: async () => ({ 'Content-Type': 'application/json' }),
    });

    const logs = tools.buildConsoleLogsPanel();
    document.body.append(logs.panel);
    cleanups.push(() => logs.onDeactivate());
    return { logs, logRequests, openOtherTab: () => { openTab = 'server'; } };
}

afterEach(() => {
    while (cleanups.length) cleanups.pop()();
    jest.restoreAllMocks();
    jest.useRealTimers();
    document.body.replaceChildren();
});

describe('console logs polling', () => {
    test('asks for newer entries again while the Logs tab is open', async () => {
        jest.useFakeTimers();
        const { logs, logRequests } = await mountConsoleLogs();

        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        expect(logRequests).toEqual([{ limit: 260 }]);

        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(logRequests).toEqual([{ limit: 260 }, { limit: 260, afterId: 1 }]);

        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(logRequests).toHaveLength(3);
    });

    test('stops asking when another tab is open', async () => {
        jest.useFakeTimers();
        const { logs, logRequests, openOtherTab } = await mountConsoleLogs();

        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        openOtherTab();
        await jest.advanceTimersByTimeAsync(REFRESH_MS * 3);

        expect(logRequests).toHaveLength(2);
    });

    test('merges by id, replaces duplicates and keeps the newest 260 lines in order', async () => {
        jest.useFakeTimers();
        const entries = Array.from({ length: 260 }, (_, index) => ({ id: index + 1, message: `line ${index + 1}` }));
        const { logs } = await mountConsoleLogs((url, body) => {
            if (url !== LOGS_ROUTE) return;
            if (!body.afterId) return jsonResponse({ entries, latestId: 260 });
            return jsonResponse({ entries: [
                { id: 262, message: 'last' },
                { id: 260, message: 'revised' },
                { id: 261, message: 'next' },
            ], latestId: 262 });
        });
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(REFRESH_MS);

        const lines = logs.panel.querySelector('.sb-console-log-output').textContent.split('\n');
        expect(lines).toHaveLength(260);
        expect(lines[0]).toMatch(/STDOUT line 3$/);
        expect(lines.slice(-3)).toEqual(['revised', 'next', 'last'].map(message => expect.stringContaining(`STDOUT ${message}`)));
    });

    test('a truncated reply replaces the list and supplies the next cursor', async () => {
        jest.useFakeTimers();
        const { logs, logRequests } = await mountConsoleLogs((url, body) => {
            if (url === LOGS_ROUTE && body.afterId === 1) {
                return jsonResponse({ truncated: true, entries: [{ id: 42, message: 'replacement' }], latestId: 42 });
            }
        });
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(logs.panel.querySelector('.sb-console-log-output').textContent).toMatch(/^\[.*\] STDOUT replacement$/);
        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(logRequests[2]).toEqual({ limit: 260, afterId: 42 });
    });

    test('pause cancels the timer and resume polls immediately from the last id', async () => {
        jest.useFakeTimers();
        const { logs, logRequests } = await mountConsoleLogs();
        const pause = logs.panel.querySelector('[data-sb-editor-field="console-log-pause"]');
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        pause.click();
        await jest.advanceTimersByTimeAsync(REFRESH_MS * 2);
        expect(pause.textContent).toBe('Resume Live');
        expect(logRequests).toHaveLength(1);

        pause.click();
        await jest.advanceTimersByTimeAsync(0);
        expect(pause.textContent).toBe('Pause Live');
        expect(logRequests[1]).toEqual({ limit: 260, afterId: 1 });
        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(logRequests).toHaveLength(3);
    });

    test('deactivation cancels the scheduled request', async () => {
        jest.useFakeTimers();
        const { logs, logRequests } = await mountConsoleLogs();
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        logs.onDeactivate();
        await jest.advanceTimersByTimeAsync(REFRESH_MS * 2);
        expect(logRequests).toEqual([{ limit: 260 }]);
    });

    test('shows a failed poll and retries from the same cursor', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const polls = jest.fn().mockReturnValueOnce(jsonResponse({ error: 'Read failed' }, 500));
        const { logs, logRequests } = await mountConsoleLogs((url, body) => {
            if (url === LOGS_ROUTE && body.afterId) return polls();
        });
        const pill = logs.panel.querySelector('.sb-server-pill');
        const note = logs.panel.querySelector('.sb-console-log-note');
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(pill.textContent).toBe('Unavailable');
        expect(note.textContent).toBe('Read failed');

        await jest.advanceTimersByTimeAsync(REFRESH_MS);
        expect(logRequests[2]).toEqual({ limit: 260, afterId: 1 });
        expect(pill.textContent).toBe('Live');
        expect(note.textContent).toContain('Showing 2 of 2');
    });
});

describe('console logs verbosity', () => {
    test('saves against the fresh revision, blocks a second toggle and rolls back a late conflict', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const pending = Promise.withResolvers();
        const saves = [];
        let revision = 1;
        const { logs } = await mountConsoleLogs((url, body) => {
            if (url === CONFIG_GET) return jsonResponse({ content: `port: 800${revision}\nlogging:\n  minLogLevel: 1`, lastModifiedMs: revision });
            if (url === CONFIG_SAVE) {
                saves.push(body);
                return pending.promise;
            }
        });
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        const toggle = logs.panel.querySelector('.sb-console-log-verbose-action');
        const status = logs.panel.querySelector('.sb-console-log-state');
        revision = 2;
        toggle.click();
        await jest.advanceTimersByTimeAsync(0);
        expect(toggle.disabled).toBe(true);
        toggle.click();
        await jest.advanceTimersByTimeAsync(0);
        expect(saves).toEqual([{ content: 'port: 8002\nlogging:\n  minLogLevel: 0', expectedLastModifiedMs: 2, restart: false }]);

        pending.resolve(jsonResponse({ error: 'File changed' }, 409));
        await jest.advanceTimersByTimeAsync(0);
        expect(toggle.disabled).toBe(false);
        expect(toggle.checked).toBe(false);
        expect(status.textContent).toBe('File changed');
        expect(status.dataset.state).toBe('danger');
        expect(saves).toHaveLength(1);
    });

    test('a late conflict after reopening preserves the newer saved value and revision', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const earlier = Promise.withResolvers();
        const saves = [];
        const { logs } = await mountConsoleLogs((url, body) => {
            if (url === CONFIG_GET) {
                if (saves.length === 2) return jsonResponse({ content: saves[1].content });
                return jsonResponse({ content: 'logging:\n  minLogLevel: 1', lastModifiedMs: 7 + saves.length });
            }
            if (url === CONFIG_SAVE) {
                saves.push(body);
                return saves.length === 1 ? earlier.promise : jsonResponse({ lastModifiedMs: 9 });
            }
        });
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        const toggle = logs.panel.querySelector('.sb-console-log-verbose-action');
        toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await jest.advanceTimersByTimeAsync(0);
        expect(saves[0].expectedLastModifiedMs).toBe(7);

        logs.onDeactivate();
        logs.onActivate();
        await jest.advanceTimersByTimeAsync(0);
        expect(toggle.checked).toBe(false);
        toggle.click();
        await jest.advanceTimersByTimeAsync(0);
        expect(saves[1].expectedLastModifiedMs).toBe(8);
        expect(toggle.checked).toBe(true);

        earlier.resolve(jsonResponse({ error: 'File changed' }, 409));
        await jest.advanceTimersByTimeAsync(0);
        expect(toggle.checked).toBe(true);
        toggle.click();
        await jest.advanceTimersByTimeAsync(0);
        expect(saves[2]).toEqual({ content: 'logging:\n  minLogLevel: 1', expectedLastModifiedMs: 9, restart: false });
        expect(toggle.checked).toBe(false);
    });
});
