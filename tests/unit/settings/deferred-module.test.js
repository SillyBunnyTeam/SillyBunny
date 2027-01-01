import { describe, expect, jest, test } from '@jest/globals';
import { createDeferredModule, createLazyController, createLoadGate, importOrReport } from '../../../public/scripts/deferred-module.js';

describe('on-demand module imports', () => {
    test('imports only on demand and shares the successful module and in-flight request', async () => {
        const module = {};
        const importModule = jest.fn().mockResolvedValue(module);
        const load = createDeferredModule(new URL('https://example.test/panel.js?v=1'), importModule);
        expect(importModule).not.toHaveBeenCalled();
        const first = load();
        expect(load()).toBe(first);
        await expect(first).resolves.toBe(module);
        await expect(load()).resolves.toBe(module);
        expect(importModule).toHaveBeenCalledTimes(1);
        expect(importModule).toHaveBeenCalledWith('https://example.test/panel.js?v=1');
    });

    test('bypasses a failed module URL only on the next explicit request', async () => {
        const module = {};
        const importModule = jest.fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(module);
        const load = createDeferredModule(new URL('https://example.test/panel.js?v=1'), importModule);
        const first = load();
        expect(load()).toBe(first);
        await expect(first).rejects.toThrow('offline');
        expect(importModule).toHaveBeenCalledTimes(1);
        await expect(load()).resolves.toBe(module);
        await expect(load()).resolves.toBe(module);
        expect(importModule).toHaveBeenCalledTimes(2);
        expect(importModule).toHaveBeenLastCalledWith('https://example.test/panel.js?v=1&sb-retry=1');
    });

    test('each explicit failed retry uses a new URL', async () => {
        const importModule = jest.fn().mockRejectedValue(new Error('offline'));
        const load = createDeferredModule(new URL('https://example.test/panel.js'), importModule);
        await expect(load()).rejects.toThrow('offline');
        await expect(load()).rejects.toThrow('offline');
        await expect(load()).rejects.toThrow('offline');
        expect(importModule.mock.calls.map(([specifier]) => specifier)).toEqual([
            'https://example.test/panel.js',
            'https://example.test/panel.js?sb-retry=1',
            'https://example.test/panel.js?sb-retry=2',
        ]);
    });
});

describe('lazy controllers', () => {
    const url = new URL('https://example.test/controller.js?v=1');

    test('builds nothing until it is asked, then once, and shares the in-flight request', async () => {
        const module = { make: jest.fn(() => ({ id: 'controller' })) };
        const importModule = jest.fn().mockResolvedValue(module);
        const create = jest.fn(loaded => loaded.make());
        const lazy = createLazyController(url, create, importModule);

        expect(lazy.current).toBeNull();
        expect(importModule).not.toHaveBeenCalled();

        const first = lazy.load();
        expect(lazy.load()).toBe(first);
        const controller = await first;
        expect(controller).toEqual({ id: 'controller' });
        expect(lazy.current).toBe(controller);
        await expect(lazy.load()).resolves.toBe(controller);
        expect(importModule).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledTimes(1);
    });

    test('retries a failed import on a new URL, as the module loader does', async () => {
        const importModule = jest.fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce({ make: () => 'controller' });
        const lazy = createLazyController(url, loaded => loaded.make(), importModule);

        await expect(lazy.load()).rejects.toThrow('offline');
        expect(lazy.current).toBeNull();
        await expect(lazy.load()).resolves.toBe('controller');
        expect(importModule.mock.calls.map(([specifier]) => specifier)).toEqual([
            'https://example.test/controller.js?v=1',
            'https://example.test/controller.js?v=1&sb-retry=1',
        ]);
        expect(lazy.current).toBe('controller');
    });

    test('builds again after the builder threw, from the module that already loaded', async () => {
        const importModule = jest.fn().mockResolvedValue({});
        const create = jest.fn()
            .mockImplementationOnce(() => { throw new Error('bad dependencies'); })
            .mockImplementationOnce(() => 'controller');
        const lazy = createLazyController(url, create, importModule);

        await expect(lazy.load()).rejects.toThrow('bad dependencies');
        expect(lazy.current).toBeNull();
        await expect(lazy.load()).resolves.toBe('controller');
        expect(importModule).toHaveBeenCalledTimes(1);
    });
});

describe('the gate of actions that wait for a lazy module', () => {
    const deferred = () => {
        let resolve;
        let reject;
        const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
        return { promise, resolve, reject };
    };

    test('two activations while the module loads run the action once, after the module has arrived', async () => {
        const gate = createLoadGate();
        const module = deferred();
        const load = jest.fn(() => module.promise);
        const action = jest.fn(async () => 'done');

        const first = gate('rename', load, action);
        const second = gate('rename', load, action);
        expect(load).toHaveBeenCalledTimes(1);
        expect(action).not.toHaveBeenCalled();

        module.resolve({ id: 'module' });
        await expect(first).resolves.toBe('done');
        await expect(second).resolves.toBeUndefined();
        expect(action).toHaveBeenCalledTimes(1);
        expect(action).toHaveBeenCalledWith({ id: 'module' }, undefined);
    });

    test('the argument of the latest activation is the one that runs, and it still runs once', async () => {
        const gate = createLoadGate();
        const module = deferred();
        const action = jest.fn();

        const calls = [
            gate('open', () => module.promise, action, { arg: 'chat A' }),
            gate('open', () => module.promise, action, { arg: 'chat B' }),
            gate('open', () => module.promise, action, { arg: 'chat B' }),
        ];
        module.resolve({});
        await Promise.all(calls);

        expect(action).toHaveBeenCalledTimes(1);
        expect(action.mock.calls[0][1]).toBe('chat B');
    });

    test('actions with different keys do not wait for each other', async () => {
        const gate = createLoadGate();
        const module = deferred();
        const rename = jest.fn();
        const remove = jest.fn();

        const calls = [gate('rename', () => module.promise, rename), gate('delete', () => module.promise, remove)];
        module.resolve({});
        await Promise.all(calls);

        expect(rename).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledTimes(1);
    });

    test('the key is free again once the action has run', async () => {
        const gate = createLoadGate();
        const action = jest.fn();

        await gate('rename', async () => ({}), action);
        await gate('rename', async () => ({}), action);

        expect(action).toHaveBeenCalledTimes(2);
    });

    test('the action runs outside the gate, so an activation after the load is not dropped', async () => {
        const gate = createLoadGate();
        const running = deferred();
        const action = jest.fn(() => running.promise);

        const first = gate('rename', async () => ({}), action);
        await Promise.resolve();
        await Promise.resolve();
        expect(action).toHaveBeenCalledTimes(1);
        const second = gate('rename', async () => ({}), action);
        running.resolve();
        await Promise.all([first, second]);

        expect(action).toHaveBeenCalledTimes(2);
    });

    test('a load that failed and was reported skips the action, and the key is free for the next try', async () => {
        const gate = createLoadGate();
        const action = jest.fn();
        const load = jest.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ id: 'module' });

        await expect(gate('rename', load, action)).resolves.toBeUndefined();
        expect(action).not.toHaveBeenCalled();
        await gate('rename', load, action);

        expect(load).toHaveBeenCalledTimes(2);
        expect(action).toHaveBeenCalledTimes(1);
    });

    test('a load that rejects reaches the first caller only, and the key is free for the next try', async () => {
        const gate = createLoadGate();
        const module = deferred();
        const action = jest.fn();
        const load = jest.fn().mockReturnValueOnce(module.promise).mockResolvedValueOnce({});

        const first = gate('delete', load, action);
        const second = gate('delete', load, action);
        module.reject(new Error('offline'));

        await expect(first).rejects.toThrow('offline');
        await expect(second).resolves.toBeUndefined();
        await gate('delete', load, action);
        expect(action).toHaveBeenCalledTimes(1);
    });

    describe('a control that shows the action as running', () => {
        test('is marked in the activation, before the module has loaded, and restored after the action', async () => {
            const gate = createLoadGate();
            const module = deferred();
            const restore = jest.fn();
            const hold = jest.fn(() => restore);

            const run = gate('auto-name', () => module.promise, async () => 'named', { hold });
            expect(hold).toHaveBeenCalledTimes(1);
            expect(restore).not.toHaveBeenCalled();
            module.resolve({});
            await run;

            expect(restore).toHaveBeenCalledTimes(1);
        });

        test('is marked once however often it is activated, and a dropped activation does not restore it early', async () => {
            const gate = createLoadGate();
            const module = deferred();
            const restore = jest.fn();
            const hold = jest.fn(() => restore);

            const first = gate('auto-name', () => module.promise, jest.fn(), { hold });
            await gate('auto-name', () => module.promise, jest.fn(), { hold });
            expect(hold).toHaveBeenCalledTimes(1);
            expect(restore).not.toHaveBeenCalled();
            module.resolve({});
            await first;

            expect(restore).toHaveBeenCalledTimes(1);
        });

        test('is restored when the load fails and when the action throws', async () => {
            const gate = createLoadGate();
            const restore = jest.fn();
            const hold = () => restore;

            await gate('mass-delete', async () => undefined, jest.fn(), { hold });
            expect(restore).toHaveBeenCalledTimes(1);
            await expect(gate('mass-delete', () => Promise.reject(new Error('offline')), jest.fn(), { hold })).rejects.toThrow('offline');
            expect(restore).toHaveBeenCalledTimes(2);
            await expect(gate('mass-delete', async () => ({}), () => { throw new Error('action failed'); }, { hold })).rejects.toThrow('action failed');
            expect(restore).toHaveBeenCalledTimes(3);
        });

        test('may have nothing to mark', async () => {
            const gate = createLoadGate();
            const action = jest.fn();

            await gate('auto-name', async () => ({}), action, { hold: () => undefined });

            expect(action).toHaveBeenCalledTimes(1);
        });
    });
});

describe('a dialog import that fails to load is reported', () => {
    function withToastr(run) {
        const toastr = { error: jest.fn() };
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        global.toastr = toastr;
        return Promise.resolve(run({ toastr, consoleError })).finally(() => {
            delete global.toastr;
            consoleError.mockRestore();
        });
    }

    test('gives the module when the import succeeds and shows nothing', () => withToastr(async ({ toastr, consoleError }) => {
        const module = { dialogOptions: () => ({}) };
        await expect(importOrReport(Promise.resolve(module), 'the dialog')).resolves.toBe(module);
        expect(toastr.error).not.toHaveBeenCalled();
        expect(consoleError).not.toHaveBeenCalled();
    }));

    test('logs the failure, shows one toast without duplicates, and gives undefined', () => withToastr(async ({ toastr, consoleError }) => {
        const error = new Error('Failed to fetch dynamically imported module: /scripts/dialog.js');
        await expect(importOrReport(Promise.reject(error), 'the dialog')).resolves.toBeUndefined();
        expect(consoleError).toHaveBeenCalledWith('[SillyBunny] Could not load the dialog:', error);
        expect(toastr.error).toHaveBeenCalledTimes(1);
        expect(toastr.error).toHaveBeenCalledWith('Check the server connection, then reload the page', 'A part of SillyBunny could not be loaded', { preventDuplicates: true });
    }));

    test('two callers that share one failed import report it once', () => withToastr(async ({ toastr }) => {
        const failed = Promise.reject(new Error('offline'));
        await Promise.all([importOrReport(failed, 'first'), importOrReport(failed, 'second')]);
        expect(toastr.error).toHaveBeenCalledTimes(1);
    }));

    test('a caller that waits beside a template stops on undefined', () => withToastr(async ({ toastr }) => {
        const [markup, adapter] = await Promise.all([
            Promise.resolve('<div></div>'),
            importOrReport(Promise.reject(new Error('offline')), 'the dialog'),
        ]);
        expect(markup).toBe('<div></div>');
        expect(adapter).toBeUndefined();
        expect(toastr.error).toHaveBeenCalledTimes(1);
    }));
});
