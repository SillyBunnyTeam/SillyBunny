/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const confirmDestructiveAction = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));

const { runAction } = await import('../../../public/scripts/sillybunny-manage/run-action.js');

const events = [];

function action(overrides = {}) {
    return {
        id: 'delete',
        label: 'Delete',
        confirm: count => ({ text: `Delete ${count}?`, confirmLabel: 'Delete' }),
        failure: (failed, total) => `${failed} of ${total} things could not be deleted`,
        run: jest.fn(async keys => ({ done: [...keys], failed: [] })),
        ...overrides,
    };
}

beforeEach(() => {
    events.length = 0;
    confirmDestructiveAction.mockReset();
    confirmDestructiveAction.mockImplementation(async () => true);
    globalThis.toastr = { error: jest.fn() };
});

describe('runAction', () => {
    test('asks with the count that the action words, and never with an item name', async () => {
        const confirm = jest.fn(count => ({ text: `Delete ${count}?`, confirmLabel: 'Delete' }));
        await runAction({ action: action({ confirm }), keys: ['secret-name', 'other-name'] });
        expect(confirm).toHaveBeenCalledWith(2, ['secret-name', 'other-name']);
        expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete 2?', confirmLabel: 'Delete' });
    });

    test('runs nothing when the alert is refused', async () => {
        confirmDestructiveAction.mockImplementation(async () => false);
        const delete_ = action();
        const outcome = await runAction({ action: delete_, keys: ['a'], setBusy: busy => events.push(['busy', busy]) });
        expect(outcome).toBeNull();
        expect(delete_.run).not.toHaveBeenCalled();
        expect(events).toEqual([]);
    });

    test('an action without confirm runs at once', async () => {
        const run = jest.fn(async keys => ({ done: keys, failed: [] }));
        const outcome = await runAction({ action: action({ confirm: undefined, run }), keys: ['a', 'b'] });
        expect(confirmDestructiveAction).not.toHaveBeenCalled();
        expect(outcome).toEqual({ done: ['a', 'b'], failed: [] });
    });

    test('the choice goes to run, and a cancelled choice ends the action before the alert', async () => {
        const run = jest.fn(async keys => ({ done: keys, failed: [] }));
        const choose = jest.fn(async () => 'zip');
        await runAction({ action: action({ choose, run }), keys: ['a'], trigger: document.body });
        expect(choose).toHaveBeenCalledWith(['a'], expect.objectContaining({ trigger: document.body }));
        expect(run).toHaveBeenCalledWith(['a'], 'zip');

        run.mockClear();
        confirmDestructiveAction.mockClear();
        const none = await runAction({ action: action({ choose: async () => null, run }), keys: ['a'] });
        expect(none).toBeNull();
        expect(run).not.toHaveBeenCalled();
        expect(confirmDestructiveAction).not.toHaveBeenCalled();
    });

    test('the host is busy from the start of run to the end of afterRun, and not while the alert is open', async () => {
        confirmDestructiveAction.mockImplementation(async () => { events.push('alert'); return true; });
        await runAction({
            action: action({ run: async keys => { events.push('run'); return { done: keys, failed: [] }; } }),
            keys: ['a'],
            setBusy: busy => events.push(busy ? 'busy' : 'idle'),
            afterRun: async () => { events.push('after'); },
        });
        expect(events).toEqual(['alert', 'busy', 'run', 'after', 'idle']);
    });

    test('the host is idle again when run throws, and every item counts as failed with one toast', async () => {
        const outcome = await runAction({
            action: action({ run: async () => { throw new Error('disk gone'); } }),
            keys: ['a', 'b'],
            setBusy: busy => events.push(busy ? 'busy' : 'idle'),
        });
        expect(events).toEqual(['busy', 'idle']);
        expect(outcome).toEqual({ done: [], failed: ['a', 'b'] });
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        expect(globalThis.toastr.error.mock.calls[0][0]).toBe('2 of 2 things could not be deleted');
    });

    test('a partial failure keeps what succeeded and toasts the count once', async () => {
        const outcome = await runAction({
            action: action({ run: async () => ({ done: ['a'], failed: ['b', 'c'] }) }),
            keys: ['a', 'b', 'c'],
        });
        expect(outcome).toEqual({ done: ['a'], failed: ['b', 'c'] });
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        expect(globalThis.toastr.error.mock.calls[0][0]).toBe('2 of 3 things could not be deleted');
    });

    test('a key that run reports and that nobody asked for is dropped', async () => {
        const outcome = await runAction({
            action: action({ run: async () => ({ done: ['a', 'stranger'], failed: ['ghost'] }) }),
            keys: ['a'],
        });
        expect(outcome).toEqual({ done: ['a'], failed: [] });
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('makes no toast when everything succeeded, and ends with afterRun even then', async () => {
        const afterRun = jest.fn();
        await runAction({ action: action(), keys: ['a'], afterRun });
        expect(afterRun).toHaveBeenCalledWith({ done: ['a'], failed: [] });
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('does nothing for no keys', async () => {
        const delete_ = action();
        expect(await runAction({ action: delete_, keys: [] })).toBeNull();
        expect(confirmDestructiveAction).not.toHaveBeenCalled();
        expect(delete_.run).not.toHaveBeenCalled();
    });
});
