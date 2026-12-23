/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for a pure rule and its attribute writes. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    CONNECTION_ATTRIBUTE,
    createConnectionReflection,
    getConnectionState,
    isStatusCheckPending,
    setConnectionStatus,
    setStatusCheckPending,
    waitForPendingStatusCheck,
} from '../../../public/scripts/sillybunny-connection-state.js';

describe('getConnectionState', () => {
    test.each([
        ['an offline status with no check pending', { status: 'no_connection', pending: false }, 'offline'],
        ['a check in flight over an offline status', { status: 'no_connection', pending: true }, 'connecting'],
        ['a check in flight over a connected status', { status: 'Valid', pending: true }, 'connecting'],
        ['a check in flight before any status', { status: undefined, pending: true }, 'connecting'],
        ['a model name as the status', { status: 'gpt-stub', pending: false }, 'online'],
        ['a saved key that is not tested', { status: 'Key saved; press "Test Message" to verify.', pending: false }, 'online'],
        ['a bypassed status check', { status: 'Status check bypassed', pending: false }, 'online'],
        ['an empty string, which is not the offline status', { status: '', pending: false }, 'online'],
        ['no status yet and no check', { status: undefined, pending: false }, null],
    ])('%s is %s', (_label, input, expected) => {
        expect(getConnectionState(input)).toBe(expected);
    });
});

describe('the connection reflection', () => {
    const attributeOf = root => root.getAttribute(CONNECTION_ATTRIBUTE);

    test('writes nothing until a hook has run', () => {
        const root = document.createElement('div');
        createConnectionReflection(() => root);

        expect(root.hasAttribute(CONNECTION_ATTRIBUTE)).toBe(false);
    });

    test('a check that is pending before any status leaves the attribute at connecting, and none that ends with no status removes it', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);

        reflection.setPending(true);
        expect(attributeOf(root)).toBe('connecting');

        reflection.setPending(false);
        expect(root.hasAttribute(CONNECTION_ATTRIBUTE)).toBe(false);
    });

    test('a user with no key settles to offline at once', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);

        reflection.setStatus('no_connection');

        expect(attributeOf(root)).toBe('offline');
    });

    test('a failed first check goes connecting, then offline, though the status never changed', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);
        const seen = [];

        reflection.setStatus('no_connection');
        seen.push(attributeOf(root));
        reflection.setPending(true);
        seen.push(attributeOf(root));
        reflection.setStatus('no_connection');
        seen.push(attributeOf(root));
        reflection.setPending(false);
        seen.push(attributeOf(root));

        expect(seen).toEqual(['offline', 'connecting', 'connecting', 'offline']);
    });

    test('a check that succeeds goes connecting, then online', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);

        reflection.setStatus('no_connection');
        reflection.setPending(true);
        reflection.setStatus('Valid');
        expect(attributeOf(root)).toBe('connecting');
        reflection.setPending(false);

        expect(attributeOf(root)).toBe('online');
    });

    test('going offline again after being online shows offline', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);

        reflection.setStatus('Valid');
        reflection.setStatus('no_connection');

        expect(attributeOf(root)).toBe('offline');
    });

    test('a hook that changes nothing does not write the attribute again', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);
        reflection.setStatus('no_connection');
        const write = jest.spyOn(root, 'setAttribute');
        const remove = jest.spyOn(root, 'removeAttribute');

        reflection.setStatus('no_connection');
        reflection.setPending(false);

        expect(write).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    test('reads the root when a hook runs, so it needs no document at import', () => {
        const getRoot = jest.fn(() => document.createElement('div'));

        const reflection = createConnectionReflection(getRoot);
        expect(getRoot).not.toHaveBeenCalled();

        reflection.setStatus('no_connection');
        expect(getRoot).toHaveBeenCalled();
    });

    test('waitForIdle resolves true when idle and true when the pending check ends', async () => {
        const reflection = createConnectionReflection(() => document.createElement('div'));

        expect(reflection.isPending()).toBe(false);
        await expect(reflection.waitForIdle({ timeoutMs: 500 })).resolves.toBe(true);

        reflection.setPending(true);
        expect(reflection.isPending()).toBe(true);
        let settled = false;
        const waiting = reflection.waitForIdle({ timeoutMs: 5000 }).then(result => {
            settled = true;
            return result;
        });
        await Promise.resolve();
        expect(settled).toBe(false);

        reflection.setPending(false);
        await expect(waiting).resolves.toBe(true);
        expect(reflection.isPending()).toBe(false);
    });

    test('waitForIdle resolves false when the signal aborts, before or during the wait', async () => {
        const reflection = createConnectionReflection(() => document.createElement('div'));
        reflection.setPending(true);

        const controller = new AbortController();
        const abortedWait = reflection.waitForIdle({ timeoutMs: 5000, signal: controller.signal });
        controller.abort();
        await expect(abortedWait).resolves.toBe(false);

        await expect(reflection.waitForIdle({ timeoutMs: 5000, signal: controller.signal })).resolves.toBe(false);
        reflection.setPending(false);
    });

    test('waitForIdle resolves false when the timeout passes first', async () => {
        jest.useFakeTimers();
        try {
            const reflection = createConnectionReflection(() => document.createElement('div'));
            reflection.setPending(true);

            const waiting = reflection.waitForIdle({ timeoutMs: 100 });
            await jest.advanceTimersByTimeAsync(100);

            await expect(waiting).resolves.toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });

    test.each([
        ['NaN', Number.NaN],
        ['zero', 0],
        ['a negative number', -1],
        ['Infinity', Number.POSITIVE_INFINITY],
        ['a string', '100'],
    ])('waitForIdle with %s as the timeout uses the default limit instead of waiting forever', async (_label, timeoutMs) => {
        jest.useFakeTimers();
        try {
            const reflection = createConnectionReflection(() => document.createElement('div'));
            reflection.setPending(true);

            const waiting = reflection.waitForIdle({ timeoutMs });
            await jest.advanceTimersByTimeAsync(4999);
            let settled = false;
            void waiting.then(() => {
                settled = true;
            });
            await Promise.resolve();
            expect(settled).toBe(false);

            await jest.advanceTimersByTimeAsync(1);
            await expect(waiting).resolves.toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });

    test('a finished wait leaves no timer behind', async () => {
        jest.useFakeTimers();
        try {
            const reflection = createConnectionReflection(() => document.createElement('div'));
            reflection.setPending(true);
            const waiting = reflection.waitForIdle({ timeoutMs: 5000 });
            reflection.setPending(false);
            await expect(waiting).resolves.toBe(true);

            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe('held status checks', () => {
    const attributeOf = root => root.getAttribute(CONNECTION_ATTRIBUTE);

    test('a check that asks to start during a hold waits, reads as connecting, and is due once at the end', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);
        reflection.setStatus('no_connection');

        const release = reflection.hold(() => {});
        expect(reflection.isDue()).toBe(false);
        expect(attributeOf(root)).toBe('offline');

        expect(reflection.defer()).toBe(true);
        expect(reflection.defer()).toBe(true);
        // The app ends the loading state of an older check while the new one waits.
        reflection.setPending(false);
        expect(reflection.isDue()).toBe(true);
        expect(attributeOf(root)).toBe('connecting');

        expect(release()).toBe(true);
        expect(reflection.isDue()).toBe(false);
        expect(attributeOf(root)).toBe('offline');
        expect(release()).toBe(false);
    });

    test('a check starts at once with no hold open, and a hold that no check met has none due', () => {
        const reflection = createConnectionReflection(() => document.createElement('div'));

        expect(reflection.defer()).toBe(false);
        expect(reflection.isDue()).toBe(false);

        const release = reflection.hold(() => {});
        expect(release()).toBe(false);
        expect(reflection.defer()).toBe(false);
    });

    test('a check that becomes due cancels the one that runs, and still reads as connecting', () => {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);
        const states = [];
        // As in the app, the cancel reports that there is no connection.
        const cancelRunning = jest.fn(() => {
            reflection.setStatus('no_connection');
            states.push(attributeOf(root));
        });

        const release = reflection.hold(cancelRunning);
        expect(cancelRunning).not.toHaveBeenCalled();
        reflection.defer();
        reflection.defer();
        expect(states).toEqual(['connecting', 'connecting']);

        release();
        reflection.defer();
        expect(cancelRunning).toHaveBeenCalledTimes(2);
    });

    test('a check waits for the last of several holds', () => {
        const reflection = createConnectionReflection(() => document.createElement('div'));
        const releaseFirst = reflection.hold(() => {});
        const releaseSecond = reflection.hold(() => {});
        reflection.defer();

        expect(releaseFirst()).toBe(false);
        expect(releaseFirst()).toBe(false);
        expect(reflection.defer()).toBe(true);
        expect(releaseSecond()).toBe(true);
        expect(reflection.defer()).toBe(false);
    });
});

describe('a guarded connection', () => {
    /** A guard whose connection needs one step to become ready. `end` ends the step. */
    function createGuarded() {
        const root = document.createElement('div');
        const reflection = createConnectionReflection(() => root);
        const steps = [];
        const guard = {
            needed: true,
            prepare: jest.fn(() => {
                if (!guard.needed) return null;
                guard.needed = false;
                return new Promise((resolve, reject) => steps.push({ resolve, reject }));
            }),
            cancelRunning: jest.fn(),
            finish: jest.fn(),
        };
        reflection.setGuard(guard);
        const end = async (how = 'resolve', value = true) => {
            steps.shift()[how](value);
            await new Promise(resolve => setTimeout(resolve, 0));
        };
        return { reflection, guard, end, state: () => root.getAttribute(CONNECTION_ATTRIBUTE) };
    }

    test('is made ready before a check, which then starts by itself', async () => {
        const { reflection, guard, end, state } = createGuarded();
        reflection.setStatus('no_connection');

        expect(reflection.defer()).toBe(true);
        expect(state()).toBe('connecting');
        // A command that waits for the connection still waits, because the check needs nobody to start it.
        expect(reflection.isDue()).toBe(false);
        expect(guard.finish).not.toHaveBeenCalled();

        await end();
        expect(guard.finish.mock.calls).toEqual([[true]]);
        expect(reflection.defer()).toBe(false);
    });

    test('is not checked when it did not become ready', async () => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        const { reflection, guard, end } = createGuarded();

        reflection.defer();
        await end('resolve', false);
        guard.needed = true;
        reflection.defer();
        const ready = reflection.prepare();
        await end('reject', new Error('no answer'));

        await expect(ready).resolves.toBe(false);
        expect(guard.finish.mock.calls).toEqual([[false], [false]]);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(reflection.defer()).toBe(false);
        errors.mockRestore();
    });

    test('starts no check for a change alone, but replaces a running one', async () => {
        const { reflection, guard, end } = createGuarded();

        const ready = reflection.prepare();
        expect(guard.cancelRunning).not.toHaveBeenCalled();
        await end();
        await expect(ready).resolves.toBe(true);
        expect(guard.finish).not.toHaveBeenCalled();

        guard.needed = true;
        reflection.setPending(true);
        reflection.prepare();
        expect(guard.cancelRunning).toHaveBeenCalledTimes(1);
        await end();
        expect(guard.finish.mock.calls).toEqual([[true]]);
    });

    test('is made ready again when it changed meanwhile, and a request waits for the last change', async () => {
        const { reflection, guard, end } = createGuarded();
        const waited = jest.fn();

        const first = reflection.prepare();
        first.then(waited);
        guard.needed = true;
        expect(reflection.prepare()).toBe(first);
        expect(guard.prepare).toHaveBeenCalledTimes(1);

        await end();
        expect(guard.prepare).toHaveBeenCalledTimes(2);
        expect(waited).not.toHaveBeenCalled();
        await end();
        expect(waited).toHaveBeenCalledWith(true);
        expect(reflection.prepare()).toBeNull();
    });

    test('is not made ready by code that only waits for a change that runs', async () => {
        const { reflection, guard, end } = createGuarded();

        expect(reflection.getPreparing()).toBeNull();
        expect(guard.prepare).not.toHaveBeenCalled();

        const change = reflection.prepare();
        expect(reflection.getPreparing()).toBe(change);
        await end();
        expect(reflection.getPreparing()).toBeNull();
    });

    test('is left to the owner of an open hold', () => {
        const { reflection, guard } = createGuarded();
        const release = reflection.hold(() => {});

        expect(reflection.prepare()).toBeNull();
        reflection.defer();
        expect(reflection.isDue()).toBe(true);
        expect(guard.prepare).not.toHaveBeenCalled();
        expect(release()).toBe(true);
    });
});

describe('the app-wide hooks', () => {
    afterEach(() => {
        setStatusCheckPending(false);
        setConnectionStatus(undefined);
    });

    test('write the attribute on the document element', () => {
        setConnectionStatus('no_connection');
        expect(document.documentElement.getAttribute(CONNECTION_ATTRIBUTE)).toBe('offline');

        setStatusCheckPending(true);
        expect(document.documentElement.getAttribute(CONNECTION_ATTRIBUTE)).toBe('connecting');
    });

    test('are the only thing the module adds: no listener is added to the document or the window', () => {
        const onDocument = jest.spyOn(document, 'addEventListener');
        const onWindow = jest.spyOn(window, 'addEventListener');

        setConnectionStatus('Valid');
        setStatusCheckPending(true);
        expect(isStatusCheckPending()).toBe(true);
        const idle = waitForPendingStatusCheck({ timeoutMs: 1000 });
        setStatusCheckPending(false);
        expect(isStatusCheckPending()).toBe(false);
        void idle;

        expect(onDocument).not.toHaveBeenCalled();
        expect(onWindow).not.toHaveBeenCalled();
    });
});
