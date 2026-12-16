import { describe, expect, jest, test } from '@jest/globals';
import { createGenerationLifecycle } from '../../../public/scripts/extensions/in-chat-agents/generation-lifecycle.js';
import { createManualRunQueue } from '../../../public/scripts/extensions/in-chat-agents/manual-run-queue.js';

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

describe('createManualRunQueue', () => {
    test('drains sequential runs one by one and notifies when queueing behind active work', async () => {
        const order = [];
        const firstGate = deferred();
        const secondGate = deferred();
        const notices = [];
        const changes = [];

        const queue = createManualRunQueue({
            execute: async (agentId, target, cancelRevision) => {
                order.push({ agentId, target, cancelRevision });
                return agentId === 'a' ? await firstGate.promise : await secondGate.promise;
            },
            waitForIdle: async () => {},
            isPromptTransformOrRetrievalActive: () => false,
            onChange: () => changes.push(queue.isActive()),
            notice: message => notices.push(message),
        });

        const firstPromise = queue.enqueue('a', 0, { parallel: false, cancelRevision: 1 });
        const secondPromise = queue.enqueue('b', 1, { parallel: false, cancelRevision: 1 });

        await Promise.resolve();
        expect(order).toEqual([{ agentId: 'a', target: 0, cancelRevision: 1 }]);
        expect(notices).toEqual(['Queued agent run']);
        expect(queue.isActive()).toBe(true);
        expect(queue.hasActiveRun()).toBe(true);

        firstGate.resolve('res-a');
        expect(await firstPromise).toBe('res-a');

        await Promise.resolve();
        expect(order).toEqual([
            { agentId: 'a', target: 0, cancelRevision: 1 },
            { agentId: 'b', target: 1, cancelRevision: 1 },
        ]);

        secondGate.resolve('res-b');
        expect(await secondPromise).toBe('res-b');
        expect(queue.isActive()).toBe(false);
        expect(queue.hasActiveRun()).toBe(false);
        expect(changes[changes.length - 1]).toBe(false);
    });

    test('runs parallel requests immediately and drops queued sequential runs on cancel', async () => {
        const firstGate = deferred();
        const secondGate = deferred();
        const notices = [];
        const execute = jest.fn(async agentId => (agentId === 'p1' ? await firstGate.promise : await secondGate.promise));

        const queue = createManualRunQueue({
            execute,
            waitForIdle: async () => {},
            isPromptTransformOrRetrievalActive: () => false,
            onChange: () => {},
            notice: message => notices.push(message),
        });

        const p1 = queue.enqueue('p1', 0, { parallel: true, cancelRevision: 2 });
        const p2 = queue.enqueue('p2', 0, { parallel: true, cancelRevision: 2 });
        expect(execute).toHaveBeenCalledTimes(2);
        expect(notices).toEqual(['Running agent in parallel']);
        expect(queue.isActive()).toBe(true);

        firstGate.resolve('ok1');
        secondGate.resolve('ok2');
        expect(await Promise.all([p1, p2])).toEqual(['ok1', 'ok2']);
        expect(queue.isActive()).toBe(false);

        const seqGate = deferred();
        execute.mockReset().mockImplementation(async () => await seqGate.promise);
        const s1 = queue.enqueue('s1', 0, { parallel: false, cancelRevision: 3 });
        const s2 = queue.enqueue('s2', 1, { parallel: false, cancelRevision: 3 });
        const s3 = queue.enqueue('s3', 2, { parallel: false, cancelRevision: 3 });
        await Promise.resolve();

        expect(queue.cancel()).toBe(2);
        expect(await s2).toBeNull();
        expect(await s3).toBeNull();

        seqGate.resolve('done-s1');
        expect(await s1).toBe('done-s1');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(queue.isActive()).toBe(false);
    });

    test('waits for prompt-transform idle before draining and drops queued runs cancelled during waitForIdle', async () => {
        const idleGate = deferred();
        const execute = jest.fn(async () => 'ran');
        const queue = createManualRunQueue({
            execute,
            waitForIdle: () => idleGate.promise,
            isPromptTransformOrRetrievalActive: () => true,
            onChange: () => {},
            notice: () => {},
        });

        const queued = queue.enqueue('a1', 0, { parallel: false, cancelRevision: 1 });
        await Promise.resolve();
        expect(execute).not.toHaveBeenCalled();

        expect(queue.cancel()).toBe(1);
        idleGate.resolve();
        expect(await queued).toBeNull();
        expect(execute).not.toHaveBeenCalled();
        expect(queue.isActive()).toBe(false);
    });

    test('suspends sequential runs during Pathfinder retrieval without spinning and executes once retrieval ends', async () => {
        const lifecycle = createGenerationLifecycle({ getCurrentChatId: () => 'chat-a' });
        const retrievalController = new AbortController();
        lifecycle.trackPathfinderRetrievalController(retrievalController);

        const execute = jest.fn(async agentId => `ran-${agentId}`);
        const queue = createManualRunQueue({
            execute,
            waitForIdle: lifecycle.waitForPromptTransformIdle,
            isPromptTransformOrRetrievalActive: lifecycle.isPromptTransformOrRetrievalActive,
            onChange: () => {},
            notice: () => {},
        });

        const queued = queue.enqueue('a1', 0, { parallel: false, cancelRevision: 1 });
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(execute).not.toHaveBeenCalled();

        lifecycle.untrackPathfinderRetrievalController(retrievalController);
        expect(await queued).toBe('ran-a1');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(queue.isActive()).toBe(false);
    });

    test('runs a newly enqueued sequential task after cancel while an in-flight run is still finishing', async () => {
        const firstGate = deferred();
        const secondGate = deferred();
        const order = [];
        const queue = createManualRunQueue({
            execute: async agentId => {
                order.push(agentId);
                return agentId === 'first' ? await firstGate.promise : await secondGate.promise;
            },
            waitForIdle: async () => {},
            isPromptTransformOrRetrievalActive: () => false,
            onChange: () => {},
            notice: () => {},
        });

        const first = queue.enqueue('first', 0, { parallel: false, cancelRevision: 1 });
        const dropped = queue.enqueue('dropped', 0, { parallel: false, cancelRevision: 1 });
        await Promise.resolve();
        expect(order).toEqual(['first']);

        expect(queue.cancel()).toBe(1);
        expect(await dropped).toBeNull();

        const next = queue.enqueue('next', 0, { parallel: false, cancelRevision: 2 });
        firstGate.resolve('done-first');
        expect(await first).toBe('done-first');

        await Promise.resolve();
        expect(order).toEqual(['first', 'next']);
        secondGate.resolve('done-next');
        expect(await next).toBe('done-next');
        expect(queue.isActive()).toBe(false);
    });
});
