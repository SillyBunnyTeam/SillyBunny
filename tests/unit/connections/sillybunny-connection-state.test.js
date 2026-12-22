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
