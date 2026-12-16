import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import process from 'node:process';

import { bootServerMainHarness } from '../../support/util/server-main-harness.js';

async function loadShutdownModule() {
    jest.resetModules();
    return import('../../../src/shutdown.js');
}

describe('graceful shutdown', () => {
    let exitSpy;
    let consoleErrorSpy;

    beforeEach(() => {
        jest.useFakeTimers();
        exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
        consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        exitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        jest.resetModules();
    });

    test('normalizes signal strings before exiting', async () => {
        const { normalizeExitCode } = await loadShutdownModule();

        expect(normalizeExitCode('SIGINT')).toBe(0);
        expect(normalizeExitCode('SIGTERM')).toBe(0);
        expect(normalizeExitCode('130')).toBe(130);
        expect(normalizeExitCode(1)).toBe(1);
    });

    test('passes a numeric exit code to registered shutdown handlers and timeout exits', async () => {
        const { registerGracefulShutdown, requestGracefulExit } = await loadShutdownModule();
        const shutdownFn = jest.fn();

        registerGracefulShutdown(shutdownFn);
        requestGracefulExit('SIGINT');

        expect(shutdownFn).toHaveBeenCalledWith(0);
        expect(exitSpy).not.toHaveBeenCalled();

        jest.runOnlyPendingTimers();

        expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('forcing exit with code 0'));
        expect(exitSpy).toHaveBeenCalledWith(0);
    });

    test('uses a numeric exit code when no shutdown handler is registered', async () => {
        const { requestGracefulExit } = await loadShutdownModule();

        requestGracefulExit('SIGTERM');

        expect(exitSpy).toHaveBeenCalledWith(0);
    });

    test.each(['SIGINT', 'SIGTERM'])('server-main %s listener exits with numeric 0 instead of the signal name', async (signal) => {
        jest.useRealTimers();
        const harness = await bootServerMainHarness();
        try {
            const listeners = harness.signalHandlers.get(signal) ?? [];
            expect(listeners.length).toBeGreaterThan(0);

            // Node passes the signal name as the first argument when invoking a signal listener.
            const listener = listeners[listeners.length - 1];
            await listener(signal);

            expect(exitSpy).toHaveBeenCalledWith(0);
        } finally {
            harness.cleanup();
        }
    });

    describe.each(['uncaughtException', 'unhandledRejection'])('server-main %s listener', (eventName) => {
        // The supervisor treats exit code 0 as a deliberate stop and does not relaunch the server.
        async function runListener(error) {
            jest.useRealTimers();
            const harness = await bootServerMainHarness();
            try {
                const listeners = harness.signalHandlers.get(eventName) ?? [];
                expect(listeners).toHaveLength(1);
                // The listener starts a force-exit timer; fake timers keep it from reaching the real process.
                jest.useFakeTimers();
                listeners[0](error);
                await jest.advanceTimersByTimeAsync(0);
            } finally {
                jest.clearAllTimers();
                jest.useRealTimers();
                harness.cleanup();
            }
        }

        test('exits with a non-zero code after a crash', async () => {
            await runListener(new Error('boom'));

            expect(exitSpy).toHaveBeenCalledTimes(1);
            const [exitCode] = exitSpy.mock.calls[0];
            expect(Number.isInteger(exitCode)).toBe(true);
            expect(exitCode).not.toBe(0);
        });

        test('keeps the server running after a stream that the client closed', async () => {
            await runListener(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));

            expect(exitSpy).not.toHaveBeenCalled();
        });
    });
});
