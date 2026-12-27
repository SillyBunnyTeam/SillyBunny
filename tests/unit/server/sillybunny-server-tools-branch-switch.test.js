/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as yaml from 'yaml';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const strings = (parts, ...values) => parts.reduce((out, part, idx) => out + part + (values[idx] ?? ''), '');

const activeCleanups = [];

async function flushAsync(turns = 10) {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
}

function jsonResponse(data, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(data),
        json: async () => data,
    };
}

async function mountServerTools({ switchBranchResponse, respond, clearCache = false } = {}) {
    const openAlert = jest.fn().mockResolvedValue('switch');
    const setServerAdminMessage = jest.fn();
    const origFetch = globalThis.fetch;
    const mockFetch = jest.fn(async (url, options) => {
        const reply = respond?.(url, JSON.parse(options?.body ?? '{}'));
        if (reply) return reply;
        if (url === '/api/server-admin/status') {
            return jsonResponse({
                runtime: 'Node.js',
                configPath: 'config.yaml',
                installType: 'git',
                version: { pkgVersion: '1.0.0', gitBranch: 'staging' },
                repository: {
                    canUpdate: true,
                    supported: true,
                    isRepo: true,
                    branch: 'staging',
                    displayBranch: 'staging',
                    hasLocalChanges: true,
                    changedFiles: [{ path: 'config.yaml' }],
                },
            });
        }
        if (url === '/api/server-admin/update') return jsonResponse({ updated: true });
        if (url === '/api/server-admin/branches') {
            return jsonResponse({ branches: ['staging', 'release'] });
        }
        if (url === '/api/server-admin/config/get') {
            return jsonResponse({ path: 'config.yaml', content: 'port: 8000\n', lastModifiedMs: 1 });
        }
        if (url === '/api/server-admin/config/thumbnail-settings/get') {
            return jsonResponse({
                settings: { enabled: true, format: 'png', quality: 100, dimensions: { bg: [240, 135], avatar: [864, 1280], persona: [864, 1280] } },
                mobileSettings: { enabled: true, format: 'jpg', quality: 82, dimensions: { bg: [240, 135], avatar: [320, 480], persona: [320, 480] } },
                lastModifiedMs: 1,
            });
        }
        if (url === '/api/server-admin/switch-branch') {
            return switchBranchResponse();
        }
        return jsonResponse({});
    });
    globalThis.fetch = mockFetch;
    window.fetch = mockFetch;
    activeCleanups.push(() => {
        globalThis.fetch = origFetch;
        window.fetch = origFetch;
    });

    const toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn() };
    window.toastr = toastr;
    globalThis.toastr = toastr;
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    activeCleanups.push(() => consoleError.mockRestore());

    jest.resetModules();
    await jest.unstable_mockModule(pub('lib.js'), () => ({
        yaml,
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({ openAlert }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-shell.js'), () => ({ loadListEditorStyles: jest.fn(async () => {}) }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/picker.js'), () => ({ closePicker: jest.fn(), isPickerOpen: () => false, openPicker: jest.fn() }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({ t: strings, translate: text => text }));

    const { createServerTools } = await import('../../../public/scripts/sillybunny-server-tools.js');
    const tools = createServerTools({
        createElement(tag, { className = '', id = '', text = '', attrs = {} } = {}) {
            const el = document.createElement(tag);
            if (className) el.className = className;
            if (id) el.id = id;
            if (text) el.textContent = text;
            for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
            return el;
        },
        createShellPanel({ id }) {
            const panel = document.createElement('section');
            panel.id = `sb-panel-${id}`;
            const scroller = document.createElement('div');
            panel.appendChild(scroller);
            return { panel, scroller };
        },
        hasServerReturnedAfterRestart: () => true,
        getSillyTavernContext: () => ({ powerUserSettings: { auto_clear_cache_on_update: clearCache } }),
        isShellOpen: () => true,
        isShellTabOpen: (_shell, tab) => current === tab,
        setButtonDisabled(btn, disabled) {
            if (btn instanceof HTMLButtonElement) {
                btn.disabled = Boolean(disabled);
            } else {
                btn?.setDisabled?.(Boolean(disabled));
            }
        },
        setServerAdminMessage,
        setServerAdminPill: jest.fn(),
        wait: async () => {},
        waitForAuthorizedRequestHeaders: async () => ({ 'Content-Type': 'application/json' }),
    });

    let current = 'server';
    const serverPanel = tools.buildServerAdminPanel();
    document.body.appendChild(serverPanel.panel);
    serverPanel.onActivate();
    await flushAsync(40);

    const branchSelect = serverPanel.panel.querySelector('#sb-branch-select');
    const thumbnails = tools.buildServerAdminPanel('thumbnails');
    const host = document.createElement('section');
    host.replaceChildren(...thumbnails.panel.childNodes);
    document.body.append(host);
    const activate = tab => {
        current = tab;
        if (tab === 'server') serverPanel.onActivate();
        if (tab === 'thumbnails') thumbnails.onActivate();
    };
    const click = field => document.querySelector(`[data-sb-editor-field="${field}"]`).click();
    const quality = document.querySelector('.ds-row[data-sb-editor-field="thumbnail-quality"] input');
    return { branchSelect, toastr, setServerAdminMessage, mockFetch, openAlert, activate, click, quality };
}

afterEach(() => {
    while (activeCleanups.length) {
        activeCleanups.pop()();
    }
    document.body.innerHTML = '';
    delete window.toastr;
    delete globalThis.toastr;
    jest.restoreAllMocks();
});

describe('Server Tools switch-branch stashPopWarning UI', () => {
    test('displays stashPopWarning in toast and inline update note on 202 response', async () => {
        const warningText = 'Auto-stashed changes could not be restored after switching branch: stash conflict. Your changes remain in git stash.';
        const { branchSelect, toastr, setServerAdminMessage } = await mountServerTools({ switchBranchResponse: () => jsonResponse({
            ok: true,
            branch: 'release',
            stashed: true,
            stashRestored: false,
            stashPopWarning: warningText,
            restarting: true,
            message: 'Switched to branch "release". Restarting SillyBunny now.',
        }, 202) });

        branchSelect.value = 'release';
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
        await flushAsync();

        expect(toastr.warning).toHaveBeenCalledWith(warningText, 'Stash warning', { timeOut: 10000 });
        expect(setServerAdminMessage).toHaveBeenCalledWith(
            expect.anything(),
            `Switched to branch "release". Restarting SillyBunny now.\n${warningText}`,
            'warn',
        );
    });

    test('displays auto-stash warning in toast and inline update note on 500 error response', async () => {
        const warningText = 'Auto-stashed changes could not be restored after switching branch failed: stash conflict. Your changes remain in git stash.';
        const { branchSelect, toastr, setServerAdminMessage } = await mountServerTools({ switchBranchResponse: () => jsonResponse({
            error: 'checkout failed',
            stashed: true,
            stashPopWarning: warningText,
        }, 500) });

        branchSelect.value = 'release';
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
        await flushAsync();

        expect(toastr.warning).toHaveBeenCalledWith(warningText, 'Auto-stash warning', { timeOut: 10000 });
        expect(toastr.error).toHaveBeenCalledWith('checkout failed', 'Branch switch');
        expect(setServerAdminMessage).toHaveBeenCalledWith(
            expect.anything(),
            `checkout failed\n${warningText}`,
            'danger',
        );
    });
});

describe('Server and Thumbnails share config.yaml', () => {
    test.each([true, false])('Update & Restart respects the stored cache choice (%s) before Data opens', async clearCache => {
        const { click, mockFetch } = await mountServerTools({ clearCache });
        const clear = jest.fn();
        window.SillyBunnyClearFrontendCache = clear;
        activeCleanups.push(() => delete window.SillyBunnyClearFrontendCache);
        expect(document.getElementById('auto_clear_cache_on_update')).toBeNull();
        click('update-restart');
        await flushAsync(40);
        expect(mockFetch).toHaveBeenCalledWith('/version', expect.anything());
        expect(clear).toHaveBeenCalledTimes(Number(clearCache));
    });

    test.each(['config-save', 'auto-stash'])('%s advances the thumbnail revision without losing staged inputs or masking a conflict', async field => {
        const saves = [];
        let revision = 1;
        const { click, activate, quality, toastr } = await mountServerTools({ respond(url, body) {
            if (url.endsWith('/config/save')) return jsonResponse({ lastModifiedMs: ++revision });
            if (url.endsWith('/thumbnail-settings/get') && revision > 1) {
                return jsonResponse({ lastModifiedMs: revision, settings: { enabled: true, quality: 100 }, mobileSettings: { enabled: true, quality: 72 } });
            }
            if (url.endsWith('/thumbnail-settings/save')) {
                saves.push(body);
                if (body.expectedLastModifiedMs !== revision) return jsonResponse({ error: 'File changed' }, 409);
                return jsonResponse({ ...body, lastModifiedMs: ++revision });
            }
        } });
        activate('thumbnails');
        quality.value = '58';
        activate('server');
        await flushAsync(40);
        if (field === 'auto-stash') document.getElementById('auto_stash_before_pull').click();
        else click(field);
        await flushAsync(40);
        activate('thumbnails');
        click('thumbnail-save');
        await flushAsync(40);
        expect(saves[0]).toMatchObject({ expectedLastModifiedMs: 2, settings: { quality: 58 }, mobileSettings: { quality: 72 } });
        expect(toastr.error).not.toHaveBeenCalled();
        revision++;
        click('thumbnail-save');
        await flushAsync(40);
        expect(toastr.error).toHaveBeenCalledWith('File changed', 'Thumbnails');
    });

    test('Reload File keeps unsaved thumbnail edits', async () => {
        const { click, activate, quality } = await mountServerTools();
        activate('thumbnails');
        quality.value = '55';
        activate('server');
        await flushAsync(40);
        click('config-reload');
        await flushAsync(40);
        expect(quality.value).toBe('55');
    });

    test.each([['thumbnail-save', true], ['thumbnail-clear', true], ['thumbnail-clear', false]])('opening Server during %s defers its status request while still open (%s)', async (field, stay) => {
        let finish;
        const pending = new Promise(resolve => { finish = resolve; });
        const { activate, click, openAlert, mockFetch } = await mountServerTools({ respond: url => {
            if (url.endsWith('/thumbnail-settings/save') || url.endsWith('/clear-cache')) return pending;
        } });
        const count = () => mockFetch.mock.calls.filter(([url]) => url.endsWith('/status')).length;
        openAlert.mockResolvedValue('clear');
        activate('thumbnails');
        click(field);
        await flushAsync(40);
        activate('server');
        await flushAsync(40);
        expect(count()).toBe(1);
        if (!stay) activate('thumbnails');
        finish(jsonResponse({ lastModifiedMs: 2 }));
        await flushAsync(60);
        expect(count()).toBe(stay ? 2 : 1);
    });
});
