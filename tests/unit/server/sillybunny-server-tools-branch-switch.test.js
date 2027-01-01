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

async function mountServerTools({ switchBranchResponse, respond, clearCache = false, updateCheckOn = true } = {}) {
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
        if (url === '/api/server-admin/install-type') return jsonResponse({ installType: 'git' });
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
    const updateCheck = { isUpdateCheckOn: () => updateCheckOn, setUpdateCheckOn: jest.fn() };
    await jest.unstable_mockModule(pub('scripts/sillybunny-install-notice.js'), () => updateCheck);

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
    return { branchSelect, toastr, setServerAdminMessage, mockFetch, openAlert, activate, click, quality, updateCheck };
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

        expect(toastr.warning).toHaveBeenCalledWith('They remain in git stash', 'Your local changes could not be restored', { timeOut: 10000 });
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
            stashRestored: false,
            stashId: '5f2c1a9',
            stashPopWarning: warningText,
        }, 500) });

        branchSelect.value = 'release';
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
        await flushAsync();

        expect(toastr.warning).toHaveBeenCalledWith('They remain in git stash as 5f2c1a9', 'Your local changes could not be restored', { timeOut: 10000 });
        expect(toastr.error).toHaveBeenCalledWith('checkout failed', 'SillyBunny could not switch to “release”', { escapeHtml: true });
        expect(setServerAdminMessage).toHaveBeenCalledWith(
            expect.anything(),
            `checkout failed\n${warningText}`,
            'danger',
        );
    });
});

describe('the notes on what the administrator left open', () => {
    const notes = () => [...document.querySelectorAll('.sb-server-risk')].map(row => [row.querySelector('.ds-row-label').textContent, row.querySelector('.ds-row-subtitle').textContent]);
    const risks = answer => url => (url === '/api/server-admin/security-risks' ? answer() : null);

    test('stand at the top of the page while the settings are so, and go with them', async () => {
        let state = { networkOpen: true, csrfDisabled: true, accountsWithoutPassword: 2 };
        const { activate } = await mountServerTools({ respond: risks(() => jsonResponse(state)) });
        expect(notes()).toEqual([
            ['Network protection is off', 'Anyone on the network can currently open SillyBunny!'],
            ['CSRF protection is off', 'Other websites can send requests to this server!'],
            ['2 accounts have no password', 'Anyone can sign into unprotected accounts without password authentication!'],
        ]);
        expect(document.querySelector('.sb-server-risk').previousElementSibling).toBeNull();

        activate('server');
        await flushAsync(40);
        expect(notes()).toHaveLength(3);
        state = { networkOpen: false, csrfDisabled: true, accountsWithoutPassword: 1 };
        activate('server');
        await flushAsync(40);
        expect(notes().map(([label]) => label)).toEqual(['CSRF protection is off', '1 account has no password']);
    });

    test('are not there for a server that is protected', async () => {
        await mountServerTools({ respond: risks(() => jsonResponse({ networkOpen: false, csrfDisabled: false, accountsWithoutPassword: 0 })) });
        expect(notes()).toEqual([]);
    });

    test('show also when the status of the repository cannot be read', async () => {
        await mountServerTools({ respond: (url) => {
            if (url === '/api/server-admin/status') return jsonResponse({ error: 'offline' }, 500);
            return risks(() => jsonResponse({ networkOpen: true, csrfDisabled: false, accountsWithoutPassword: 0 }))(url);
        } });
        expect(notes()).toHaveLength(1);
    });
});

describe('the switch of the daily update check', () => {
    const row = () => document.querySelector('[data-sb-editor-field="update-check"]');

    test.each([true, false])('shows the stored choice (%s) and stores a new one', async (updateCheckOn) => {
        const { updateCheck } = await mountServerTools({ updateCheckOn });
        const control = row().querySelector('input[role="switch"]');
        expect(row().querySelector('.ds-row-label').textContent).toBe('Check for updates daily');
        expect(row().querySelector('.ds-row-subtitle').textContent).toBe('Checks for new updates from SillyBunny’s GitHub once per day');
        expect([control.checked, row().hidden]).toEqual([updateCheckOn, false]);

        control.click();
        expect(updateCheck.setUpdateCheckOn).toHaveBeenCalledWith(!updateCheckOn);
    });

    test.each([['git', true], ['docker', false], ['unsupported', false]])('shows by how a %s copy was installed, also when the status cannot be read', async (installType, isShown) => {
        await mountServerTools({ respond: (url) => {
            if (url === '/api/server-admin/status') return jsonResponse({ error: 'offline' }, 500);
            return url === '/api/server-admin/install-type' ? jsonResponse({ installType }) : null;
        } });
        expect(row().hidden).toBe(!isShown);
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
        expect(toastr.error).toHaveBeenCalledWith('File changed', 'Your thumbnail settings could not be saved', { escapeHtml: true });
    });

    test('a config.yaml that cannot be read after the thumbnail settings were saved is no failed save, and the editor cannot write over them', async () => {
        const saves = [];
        let isOffline = false;
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { click, activate, toastr } = await mountServerTools({ respond(url, body) {
            if (url.endsWith('/thumbnail-settings/save')) {
                isOffline = true;
                return jsonResponse({ ...body, lastModifiedMs: 7 });
            }
            if (url.endsWith('/config/get') && isOffline) throw new TypeError('Failed to fetch');
            if (url.endsWith('/config/save')) saves.push(body);
        } });
        activate('server');
        await flushAsync(40);
        activate('thumbnails');
        await flushAsync(40);
        click('thumbnail-save');
        await flushAsync(40);
        expect(toastr.success).toHaveBeenCalledTimes(1);
        expect(toastr.error).not.toHaveBeenCalled();
        activate('server');
        await flushAsync(40);
        click('config-save');
        await flushAsync(40);
        expect(saves).toHaveLength(1);
        expect(saves[0].expectedLastModifiedMs).not.toBe(7);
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
