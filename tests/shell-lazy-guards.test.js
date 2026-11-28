/** @jest-environment jsdom */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createLoadGate } from '../public/scripts/deferred-module.js';

const tabsSource = readFileSync(new URL('../public/scripts/sillybunny-tabs.js', import.meta.url), 'utf8');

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
        { name: 'handleMassDeleteChats', method: 'handleMassDeleteChats', args: [], button: 'massDeleteButton' },
    ];

    /** The shell's own wrappers against a stubbed loader and the repository's real gate. */
    function compile(load) {
        const toastr = { error: jest.fn() };
        const errors = [];
        const buttons = { autoNameButton: document.createElement('button'), massDeleteButton: document.createElement('button') };
        const loadChatActionsSearchController = jest.fn(load);
        const names = ['reportLazyModuleFailure', 'loadControllerOrReport', 'setButtonDisabled', ...GATE_NAMES, ...ACTIONS.map(action => action.name)];
        const sandbox = {
            toastr,
            console: { error: (...args) => errors.push(args) },
            String,
            Boolean,
            HTMLElement,
            sbReportedLazyFailures: new WeakSet(),
            chatActionGate: createLoadGate(),
            loadChatActionsSearchController,
            getChatUiContext: () => ({ hasChat: true, canBrowseChats: true }),
            getBottomChatBarState: () => buttons,
        };
        const functions = vm.runInNewContext(`${names.map(extractFunction).join('\n')}\n({ ${names.join(', ')} })`, sandbox);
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
