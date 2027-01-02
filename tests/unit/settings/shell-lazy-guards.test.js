/** @jest-environment jsdom */
import { describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createLoadGate } from '../../../public/scripts/deferred-module.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

const tabsSource = readFileSync(new URL('../../../public/scripts/sillybunny-tabs.js', import.meta.url), 'utf8');

function extractFunction(name) {
    const match = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(tabsSource);
    expect(match).not.toBeNull();
    const bodyStart = tabsSource.indexOf('{', tabsSource.indexOf(')', match.index + match[0].length - 1));
    let depth = 0;
    let end = bodyStart;
    for (; end < tabsSource.length; end++) {
        if (tabsSource[end] === '{') depth++;
        else if (tabsSource[end] === '}' && --depth === 0) break;
    }
    return tabsSource.slice(match.index, end + 1);
}

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};

describe('a chat action that waits for the chat sidebar module runs once however often it is activated', () => {
    const GATE_NAMES = ['runChatAction', 'holdChatButton'];
    const ACTIONS = [
        { name: 'handleRenameChat', method: 'handleRenameChat', args: [] },
        { name: 'handleDeleteChat', method: 'handleDeleteChat', args: [] },
        { name: 'openChatById', method: 'openChatById', args: ['chat A'] },
        { name: 'handleAutoNameChat', method: 'handleAutoNameChat', args: [], button: 'autoNameButton' },
    ];

    /** The shell's own wrappers against a stubbed loader and the repository's real gate. */
    function compile(load) {
        const toastr = { error: jest.fn() };
        const errors = [];
        const buttons = { autoNameButton: document.createElement('button') };
        const loadChatActionsSearchController = jest.fn(load);
        const names = ['loadControllerOrReport', 'setButtonDisabled', ...GATE_NAMES, ...ACTIONS.map(action => action.name)];
        const sandbox = vm.createContext({
            toastr,
            console: { error: (...args) => errors.push(args) },
            t: strings => strings[0],
            String,
            Boolean,
            HTMLElement,
            chatActionGate: createLoadGate(),
            loadChatActionsSearchController,
            getChatUiContext: () => ({ hasChat: true, canBrowseChats: true }),
            getBottomChatBarState: () => buttons,
        });
        loadDeclarations(sandbox, 'scripts/deferred-module.js', ['reportedImportFailures', 'reportImportFailure']);
        const functions = vm.runInContext(`${names.map(extractFunction).join('\n')}\n({ ${names.join(', ')} })`, sandbox);
        return { ...functions, toastr, buttons, loadChatActionsSearchController };
    }

    const controllerOf = method => ({ [method]: jest.fn(async () => 'done') });

    describe.each(ACTIONS)('$name', ({ name, method, args }) => {
        test('two activations while the module promise is pending make exactly one call once it has resolved', async () => {
            const module = deferred();
            const shell = compile(() => module.promise);
            const controller = controllerOf(method);

            const first = shell[name](...args);
            const second = shell[name](...args);
            expect(controller[method]).not.toHaveBeenCalled();
            module.resolve(controller);
            await Promise.all([first, second]);

            expect(controller[method]).toHaveBeenCalledTimes(1);
            expect(shell.loadChatActionsSearchController).toHaveBeenCalledTimes(1);
        });

        test('the guard is released after a rejected load, which is reported once, and the next activation runs', async () => {
            const failing = deferred();
            const controller = controllerOf(method);
            const shell = compile(async () => controller);
            shell.loadChatActionsSearchController.mockReturnValueOnce(failing.promise);

            const first = shell[name](...args);
            const second = shell[name](...args);
            failing.reject(new Error('Failed to fetch dynamically imported module'));
            await Promise.all([first, second]);

            expect(controller[method]).not.toHaveBeenCalled();
            expect(shell.toastr.error).toHaveBeenCalledTimes(1);

            await shell[name](...args);
            expect(controller[method]).toHaveBeenCalledTimes(1);
        });

        test('the guard is released after a successful run, so a later activation runs again', async () => {
            const controller = controllerOf(method);
            const shell = compile(async () => controller);

            await shell[name](...args);
            await shell[name](...args);

            expect(controller[method]).toHaveBeenCalledTimes(2);
        });
    });

    describe.each(ACTIONS.filter(action => action.button))('$name keeps its button marked for the whole action', ({ name, method, button }) => {
        test('a second activation while the module loads neither runs the action nor restores the button early', async () => {
            const module = deferred();
            const shell = compile(() => module.promise);
            const running = deferred();
            const controller = { [method]: jest.fn(() => running.promise) };
            const control = shell.buttons[button];

            const first = shell[name]();
            expect(control.disabled).toBe(true);
            await shell[name]();
            expect(control.disabled).toBe(true);
            expect(control.classList.contains('is-busy')).toBe(true);

            module.resolve(controller);
            await Promise.resolve();
            await Promise.resolve();
            expect(controller[method]).toHaveBeenCalledTimes(1);
            expect(control.disabled).toBe(true);
            running.resolve('done');
            await first;

            expect(control.disabled).toBe(false);
            expect(control.classList.contains('is-busy')).toBe(false);
        });

        test('a load that fails restores the button, with a second activation dropped meanwhile', async () => {
            const failing = deferred();
            const shell = compile(() => failing.promise);
            const control = shell.buttons[button];

            const first = shell[name]();
            const second = shell[name]();
            expect(control.disabled).toBe(true);
            failing.reject(new Error('Failed to fetch dynamically imported module'));
            await Promise.all([first, second]);

            expect(control.disabled).toBe(false);
            expect(control.classList.contains('is-busy')).toBe(false);
            expect(shell.toastr.error).toHaveBeenCalledTimes(1);
        });
        test('a button that held the focus takes it again when the action ends and the page has none, as after a dialog that the action opened', async () => {
            const running = deferred();
            const shell = compile(async () => ({ [method]: jest.fn(() => running.promise) }));
            const control = shell.buttons[button];
            document.body.append(control);
            control.focus();
            const focus = jest.spyOn(control, 'focus');

            const run = shell[name]();
            // A disabled button gives up the focus, and the dialog that the action opened returned it to the page body.
            const active = jest.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
            running.resolve('done');
            await run;
            active.mockRestore();

            expect(focus).toHaveBeenCalledTimes(1);
            control.remove();
        });

        test('a button that did not hold the focus does not take it', async () => {
            const shell = compile(async () => controllerOf(method));
            const control = shell.buttons[button];
            document.body.append(control);
            const focus = jest.spyOn(control, 'focus');

            await shell[name]();

            expect(focus).not.toHaveBeenCalled();
            control.remove();
        });
    });

    describe('opening a chat', () => {
        test('a second activation on the same chat is ignored, and the chat opens once', async () => {
            const module = deferred();
            const shell = compile(() => module.promise);
            const controller = controllerOf('openChatById');

            const calls = [shell.openChatById('chat A'), shell.openChatById('chat A')];
            module.resolve(controller);
            await Promise.all(calls);

            expect(controller.openChatById.mock.calls).toEqual([['chat A']]);
        });

        test('another chat chosen while the module loads replaces the first, and only the last choice opens, once', async () => {
            const module = deferred();
            const shell = compile(() => module.promise);
            const controller = controllerOf('openChatById');

            const calls = [shell.openChatById('chat A'), shell.openChatById('chat B'), shell.openChatById('chat C')];
            module.resolve(controller);
            await Promise.all(calls);

            expect(controller.openChatById.mock.calls).toEqual([['chat C']]);
        });

        test('once the module is loaded a chat chosen while another is still opening is not held back', async () => {
            const controller = { openChatById: jest.fn(() => new Promise(() => {})) };
            const shell = compile(async () => controller);

            void shell.openChatById('chat A');
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
            void shell.openChatById('chat B');
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();

            expect(controller.openChatById.mock.calls.map(([id]) => id)).toEqual(['chat A', 'chat B']);
        });
    });
});

describe('the Presets page waits for the Sampling page without leaving an unhandled rejection', () => {
    const flush = async () => {
        for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    };

    function compile(samplingTab) {
        const toastr = { error: jest.fn() };
        const errors = [];
        const updatePromptingPanel = jest.fn();
        const names = ['logHeldPageFailure', 'updatePromptingAfterSampling'];
        const sandbox = {
            toastr,
            console: { error: (...args) => errors.push(args) },
            updatePromptingPanel,
            getShellState: () => ({ tabs: new Map([['sampling', samplingTab]]) }),
        };
        const functions = vm.runInNewContext(`${names.map(extractFunction).join('\n')}\n({ ${names.join(', ')} })`, sandbox);
        return { ...functions, toastr, errors, updatePromptingPanel };
    }

    test('brings the Presets page up to date once the Sampling page has built', async () => {
        const shell = compile({ ensureReady: () => Promise.resolve() });
        const panel = {};

        shell.updatePromptingAfterSampling(panel);
        await flush();

        expect(shell.updatePromptingPanel.mock.calls).toEqual([[panel]]);
        expect(shell.errors).toHaveLength(0);
    });

    test('a Sampling import that is rejected for real, with the Presets page opening, raises no unhandledrejection', () => {
        // Jest answers an unhandled rejection by failing the test, and its `process` cannot listen for one, so a child process listens.
        const script = `
            import vm from 'node:vm';
            const input = JSON.parse(await new Promise(resolve => {
                let text = '';
                process.stdin.on('data', chunk => { text += chunk; }).on('end', () => resolve(text));
            }));
            const { createDeferredPanel } = await import(input.deferredPanelUrl);
            let unhandled = 0;
            process.on('unhandledRejection', () => { unhandled++; });
            const logged = [];
            const toasts = [];
            let updates = 0;
            const element = () => ({ setAttribute() {}, removeAttribute() {}, replaceChildren() {} });
            const tabs = new Map();
            const sandbox = {
                console: { error: (...args) => logged.push(args.map(String).join(' ')) },
                String,
                toastr: { error: message => toasts.push(message) },
                createDeferredPanel,
                createShellPanel: () => ({ panel: element(), scroller: element() }),
                createStatusPage: () => ({ element: {} }),
                t: strings => strings[0],
                getShellState: () => ({ tabs }),
                updatePromptingPanel() { updates++; },
            };
            const shell = vm.runInNewContext(input.sources + '\\n({ createOnDemandShellPanel, updatePromptingAfterSampling })', sandbox);
            tabs.set('sampling', shell.createOnDemandShellPanel('left', { id: 'sampling' }, async () => {
                throw new Error('Failed to fetch dynamically imported module: sampling-panel.js');
            }));
            shell.updatePromptingAfterSampling({});
            await new Promise(resolve => setTimeout(resolve, 100));
            process.stdout.write(JSON.stringify({ unhandled, logged, toasts, updates }));
        `;
        const sources = ['logHeldPageFailure', 'createOnDemandShellPanel', 'updatePromptingAfterSampling'].map(extractFunction).join('\n');
        const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
            input: JSON.stringify({ sources, deferredPanelUrl: new URL('../../../public/scripts/deferred-panel.js', import.meta.url).href }),
            encoding: 'utf8',
            timeout: 30_000,
        });

        expect(result.stderr).toBe('');
        const { unhandled, logged, toasts, updates } = JSON.parse(result.stdout);
        expect(unhandled).toBe(0);
        // The Sampling page logs its own failure and shows its error page; this chain adds one line and no toast.
        expect(logged.filter(line => line.includes('Sampling page'))).toHaveLength(1);
        expect(toasts).toHaveLength(0);
        expect(updates).toBe(0);
    });
});

describe('a settings search that follows the open page does not reject when that page cannot load', () => {
    function compile(shellKey, tab, { pending = null } = {}) {
        const errors = [];
        const names = ['logHeldPageFailure', 'whenSettingsTabReady'];
        const sandbox = {
            Promise,
            settingsStylesheetPending: pending !== null,
            settingsStylesheetLoad: pending,
            window: { requestAnimationFrame: callback => callback() },
            console: { error: (...args) => errors.push(args) },
            sbSettingsState: { activeShell: shellKey },
            characterPanelRevealPromise: null,
            characterListViewPromise: null,
            getShellState: () => ({ tabs: new Map([['editor', tab]]) }),
        };
        const functions = vm.runInNewContext(`${names.map(extractFunction).join('\n')}\n({ ${names.join(', ')} })`, sandbox);
        return { ...functions, errors };
    }

    test('a page whose lazy module failed shows its own error page, so the search only logs it and goes on', async () => {
        const shell = compile('left', { ensureReady: () => Promise.reject(new Error('Failed to fetch dynamically imported module')) });

        await expect(shell.whenSettingsTabReady('editor')).resolves.toBeUndefined();

        expect(shell.errors).toHaveLength(1);
        expect(shell.errors[0][0]).toContain('editor page');
    });

    test('a search waits for the settings sheet to apply before it asks the page to be ready, and goes on when the load has failed', async () => {
        let applied;
        const ensureReady = jest.fn(() => Promise.resolve());
        const shell = compile('left', { ensureReady }, { pending: new Promise(resolve => { applied = resolve; }) });

        const ready = shell.whenSettingsTabReady('editor');
        await Promise.resolve();
        expect(ensureReady).not.toHaveBeenCalled();

        applied();
        await ready;
        expect(ensureReady).toHaveBeenCalledTimes(1);
    });

    test('a page that builds, and a page with nothing to build, log nothing', async () => {
        const built = compile('left', { ensureReady: jest.fn(() => Promise.resolve()) });
        await built.whenSettingsTabReady('editor');
        expect(built.errors).toHaveLength(0);

        const plain = compile('left', {});
        await plain.whenSettingsTabReady('editor');
        expect(plain.errors).toHaveLength(0);
    });

    test('filterSettingsSidebarTabs reports search module load failures and returns false instead of rejecting', async () => {
        const errors = [];
        const toasts = [];
        const toastr = { error: (...args) => toasts.push(args) };
        const names = ['loadControllerOrReport', 'filterSettingsSidebarTabs'];
        const sandbox = vm.createContext({
            Promise,
            WeakSet,
            console: { error: (...args) => errors.push(args) },
            t: strings => strings[0],
            toastr,
            globalThis: { toastr },
            sbSettingsSidebarFilterRequest: 0,
            sbSettingsState: { open: true, activeShell: 'left' },
            settingsSidebarSearch: null,
            normalizeText: value => String(value ?? '').trim().toLowerCase(),
            loadSettingsSearchModule: () => Promise.reject(new Error('search chunk offline')),
            createSettingsSearchAdapter: () => ({}),
        });
        loadDeclarations(sandbox, 'scripts/deferred-module.js', ['reportedImportFailures', 'reportImportFailure']);
        const functions = vm.runInContext(`${names.map(extractFunction).join('\n')}\n({ ${names.join(', ')} })`, sandbox);

        await expect(functions.filterSettingsSidebarTabs('sampler')).resolves.toBe(false);
        expect(errors).toHaveLength(1);
        expect(errors[0][0]).toContain('Settings Search');
        expect(toasts).toHaveLength(1);

        sandbox.sbSettingsState.open = false;
        await expect(functions.filterSettingsSidebarTabs('sampler')).resolves.toBe(false);
        expect(errors).toHaveLength(1);
    });
});

describe('handleSelectChats', () => {
    function compile(context) {
        const trigger = jest.fn();
        const jQuery = jest.fn(() => ({ trigger }));
        const sandbox = { window: { jQuery }, getChatUiContext: () => context };
        const { handleSelectChats } = vm.runInNewContext(`${extractFunction('handleSelectChats')}\n({ handleSelectChats })`, sandbox);
        return { handleSelectChats, jQuery, trigger };
    }

    test('asks the Chat Actions item that opens Chat History to start Selection Mode', () => {
        const { handleSelectChats, jQuery, trigger } = compile({ canBrowseChats: true });
        handleSelectChats();
        expect(jQuery).toHaveBeenCalledWith('#option_select_chat');
        expect(trigger).toHaveBeenCalledWith('click', { selectChats: true });
    });

    test('does nothing while no chats can be browsed', () => {
        const { handleSelectChats, jQuery } = compile({ canBrowseChats: false });
        handleSelectChats();
        expect(jQuery).not.toHaveBeenCalled();
    });
});
