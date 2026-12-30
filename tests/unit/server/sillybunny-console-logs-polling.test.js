/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as yaml from 'yaml';
import { fileURLToPath } from 'node:url';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { SB_SHELLS } from '../../../public/scripts/sillybunny-settings-subpage-descriptors.js';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const LOGS_ROUTE = '/api/server-admin/logs';
const REFRESH_MS = 2500;

// The shell stores the id of the open tab as the descriptors register it, so the test takes the id from them.
const logsTabId = SB_SHELLS.right.customTabs.find(tab => tab.legacyIds?.includes('console-logs')).id;

const cleanups = [];

async function mountConsoleLogs() {
    const logRequests = [];
    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn(async (url, options) => {
        const body = JSON.parse(options?.body ?? '{}');
        const data = url === LOGS_ROUTE
            ? { entries: [{ id: logRequests.push(body), timestamp: 1, stream: 'stdout', message: 'line' }], latestId: logRequests.length }
            : {};
        return { ok: true, status: 200, text: async () => JSON.stringify(data) };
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
    await jest.unstable_mockModule(pub('scripts/sillybunny-request-errors.js'), () => ({ markServerUpdate: jest.fn() }));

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
        setServerAdminMessage: jest.fn(),
        setServerAdminPill: jest.fn(),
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
});
