import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const { createManualRunQueue } = await import('../public/scripts/extensions/in-chat-agents/manual-run-queue.js');

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('in-chat agent manual run queue', () => {
    let settings;
    let busyElsewhere;
    let idleDelayMs;
    let executions;
    let events;
    let notices;
    let queue;

    // `execute` starts a run and leaves it open until the test settles `executions[n]`.
    function startQueue() {
        queue = createManualRunQueue({
            execute: jest.fn((agentId, target, cancelRevision) => {
                const execution = { agentId, target, cancelRevision, ...deferred() };
                executions.push(execution);
                events.push(`start:${agentId}`);
                return execution.promise;
            }),
            waitForIdle: jest.fn(() => (idleDelayMs > 0
                ? new Promise(resolve => setTimeout(resolve, idleDelayMs))
                : Promise.resolve())),
            isBusy: () => busyElsewhere || queue.isActive(),
            readRunSettings: jest.fn(() => ({ ...settings })),
            onChange: jest.fn(() => events.push(`change:${queue.isActive()}`)),
            notice: jest.fn(message => notices.push(message)),
        });
        return queue;
    }

    async function flush() {
        await jest.advanceTimersByTimeAsync(0);
    }

    beforeEach(() => {
        jest.useFakeTimers();
        settings = { parallel: false, cancelRevision: 0 };
        busyElsewhere = false;
        idleDelayMs = 0;
        executions = [];
        events = [];
        notices = [];
        startQueue();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('in sequential mode', () => {
        test('runs one at a time, in the order they were queued, and resolves each with its own result', async () => {
            const first = queue.enqueue('a', 'one');
            const second = queue.enqueue('b', 'two');
            await flush();

            expect(executions.map(run => run.agentId)).toEqual(['a']);

            executions[0].resolve('result-a');
            await expect(first).resolves.toBe('result-a');
            await flush();

            expect(executions.map(run => run.agentId)).toEqual(['a', 'b']);

            executions[1].resolve('result-b');
            await expect(second).resolves.toBe('result-b');
            await flush();

            expect(queue.isActive()).toBe(false);
            expect(queue.hasActiveRun()).toBe(false);
        });

        test('passes the agent, the target and the cancel revision that was read when the run was queued', async () => {
            settings.cancelRevision = 3;
            const first = queue.enqueue('a', { kind: 'composer' });
            settings.cancelRevision = 4;
            const second = queue.enqueue('b', 7);
            await flush();
            executions[0].resolve(null);
            await first;
            await flush();

            expect(executions[0]).toMatchObject({ agentId: 'a', target: { kind: 'composer' }, cancelRevision: 3 });
            expect(executions[1]).toMatchObject({ agentId: 'b', target: 7, cancelRevision: 4 });
            executions[1].resolve(null);
            await second;
        });

        test('reads the run settings once per request', async () => {
            const run = queue.enqueue('a', 0);
            queue.enqueue('b', 1);
            await flush();

            expect(queue.isActive()).toBe(true);
            executions[0].resolve(null);
            await run;

            const readRunSettings = jest.fn(() => ({ parallel: false, cancelRevision: 0 }));
            const counted = createManualRunQueue({
                execute: async () => null,
                waitForIdle: async () => {},
                isBusy: () => false,
                readRunSettings,
                onChange: () => {},
                notice: () => {},
            });
            await Promise.all([counted.enqueue('a', 0), counted.enqueue('b', 1), counted.enqueue('c', 2)]);

            expect(readRunSettings).toHaveBeenCalledTimes(3);
        });

        test('says "Queued agent run" only when something was already running', async () => {
            const first = queue.enqueue('a', 0);
            expect(notices).toEqual([]);

            const second = queue.enqueue('b', 1);
            expect(notices).toEqual(['Queued agent run']);

            await flush();
            executions[0].resolve(null);
            await first;
            await flush();
            executions[1].resolve(null);
            await second;

            busyElsewhere = true;
            const third = queue.enqueue('c', 2);
            expect(notices).toEqual(['Queued agent run', 'Queued agent run']);
            await flush();
            executions[2].resolve(null);
            await third;
        });

        test('waits for the idle signal before each run', async () => {
            idleDelayMs = 100;
            const first = queue.enqueue('a', 0);
            const second = queue.enqueue('b', 1);

            await jest.advanceTimersByTimeAsync(99);
            expect(executions).toHaveLength(0);

            await jest.advanceTimersByTimeAsync(1);
            expect(executions.map(run => run.agentId)).toEqual(['a']);

            executions[0].resolve(null);
            await first;
            await jest.advanceTimersByTimeAsync(99);
            expect(executions).toHaveLength(1);

            await jest.advanceTimersByTimeAsync(1);
            expect(executions.map(run => run.agentId)).toEqual(['a', 'b']);
            executions[1].resolve(null);
            await second;
        });

        test('reports each change of the active state in order, and ends inactive', async () => {
            const run = queue.enqueue('a', 0);
            await flush();
            executions[0].resolve('done');
            await run;
            await flush();

            expect(events).toEqual([
                'change:true',   // queued
                'change:true',   // drain loop started
                'change:true',   // run became active
                'start:a',
                'change:true',   // run finished, drain loop still open
                'change:false',  // drain loop closed
            ]);
        });

        test('a run that throws rejects only its own promise, and the queue goes on', async () => {
            const failing = queue.enqueue('a', 0);
            const following = queue.enqueue('b', 1);
            const failure = new Error('agent failed');
            await flush();

            executions[0].reject(failure);
            await expect(failing).rejects.toBe(failure);
            await flush();

            expect(executions.map(run => run.agentId)).toEqual(['a', 'b']);
            expect(queue.hasActiveRun()).toBe(true);

            executions[1].resolve('fine');
            await expect(following).resolves.toBe('fine');
            await flush();
            expect(queue.hasActiveRun()).toBe(false);
            expect(queue.isActive()).toBe(false);
        });

        test('cancel while the drain loop waits for idle drops every queued run and starts none', async () => {
            idleDelayMs = 100;
            const first = queue.enqueue('a', 0);
            const second = queue.enqueue('b', 1);
            await jest.advanceTimersByTimeAsync(50);

            expect(queue.cancel()).toBe(2);
            await expect(first).resolves.toBeNull();
            await expect(second).resolves.toBeNull();

            await jest.advanceTimersByTimeAsync(100);
            expect(executions).toHaveLength(0);
            expect(queue.isActive()).toBe(false);
        });

        test('cancel while a run is active lets that run finish and drops the queued ones', async () => {
            const first = queue.enqueue('a', 0);
            const second = queue.enqueue('b', 1);
            const third = queue.enqueue('c', 2);
            await flush();

            expect(queue.hasActiveRun()).toBe(true);
            expect(queue.cancel()).toBe(2);
            await expect(second).resolves.toBeNull();
            await expect(third).resolves.toBeNull();
            expect(queue.hasActiveRun()).toBe(true);

            executions[0].resolve('late result');
            await expect(first).resolves.toBe('late result');
            await flush();

            expect(executions).toHaveLength(1);
            expect(queue.hasActiveRun()).toBe(false);
            expect(queue.isActive()).toBe(false);
        });

        test('cancel with nothing queued returns 0, and the next request still runs', async () => {
            expect(queue.cancel()).toBe(0);

            const run = queue.enqueue('a', 0);
            await flush();

            expect(executions.map(item => item.agentId)).toEqual(['a']);
            executions[0].resolve('ok');
            await expect(run).resolves.toBe('ok');
        });

        test('a request after a cancel clears the cancel flag of the drain loop', async () => {
            idleDelayMs = 100;
            const dropped = queue.enqueue('a', 0);
            queue.cancel();
            await expect(dropped).resolves.toBeNull();
            await jest.advanceTimersByTimeAsync(100);
            expect(executions).toHaveLength(0);

            const kept = queue.enqueue('b', 1);
            await jest.advanceTimersByTimeAsync(100);

            expect(executions.map(run => run.agentId)).toEqual(['b']);
            executions[0].resolve('ok');
            await expect(kept).resolves.toBe('ok');
        });

        test('a request that arrives while a run is active joins the same drain loop', async () => {
            const first = queue.enqueue('a', 0);
            await flush();
            const second = queue.enqueue('b', 1);

            executions[0].resolve(null);
            await first;
            await flush();

            expect(executions.map(run => run.agentId)).toEqual(['a', 'b']);
            executions[1].resolve(null);
            await second;
            await flush();

            expect(events.filter(event => event === 'start:a' || event === 'start:b')).toEqual(['start:a', 'start:b']);
            expect(queue.isActive()).toBe(false);
        });
    });

    describe('in parallel mode', () => {
        beforeEach(() => {
            settings = { parallel: true, cancelRevision: 5 };
        });

        test('starts each run at once, with the cancel revision of the request', async () => {
            const first = queue.enqueue('a', 0);
            const second = queue.enqueue('b', 1);

            expect(executions.map(run => run.agentId)).toEqual(['a', 'b']);
            expect(executions.map(run => run.cancelRevision)).toEqual([5, 5]);
            expect(queue.isActive()).toBe(true);
            expect(queue.hasActiveRun()).toBe(false);

            executions[1].resolve('result-b');
            await expect(second).resolves.toBe('result-b');
            expect(queue.isActive()).toBe(true);

            executions[0].resolve('result-a');
            await expect(first).resolves.toBe('result-a');
            expect(queue.isActive()).toBe(false);
        });

        test('says "Running agent in parallel" only when something was already running', async () => {
            const first = queue.enqueue('a', 0);
            expect(notices).toEqual([]);

            const second = queue.enqueue('b', 1);
            expect(notices).toEqual(['Running agent in parallel']);

            executions[0].resolve(null);
            executions[1].resolve(null);
            await Promise.all([first, second]);
        });

        test('does not wait for the idle signal', async () => {
            idleDelayMs = 100;
            const run = queue.enqueue('a', 0);

            expect(executions).toHaveLength(1);
            executions[0].resolve(null);
            await run;
        });

        test('a run that throws rejects its own promise and frees its slot', async () => {
            const failing = queue.enqueue('a', 0);
            const other = queue.enqueue('b', 1);
            const failure = new Error('agent failed');

            executions[0].reject(failure);
            await expect(failing).rejects.toBe(failure);
            expect(queue.isActive()).toBe(true);

            executions[1].resolve('fine');
            await expect(other).resolves.toBe('fine');
            expect(queue.isActive()).toBe(false);
        });

        test('reports the start and the end of each run', async () => {
            const run = queue.enqueue('a', 0);
            executions[0].resolve(null);
            await run;

            expect(events).toEqual(['change:true', 'start:a', 'change:false']);
        });

        test('cancel drops nothing, because no run waits in a queue', async () => {
            const run = queue.enqueue('a', 0);

            expect(queue.cancel()).toBe(0);
            expect(queue.isActive()).toBe(true);

            executions[0].resolve('ok');
            await expect(run).resolves.toBe('ok');
        });

        test('a request after a cancel still runs in parallel mode', async () => {
            queue.cancel();
            const run = queue.enqueue('a', 0);

            expect(executions).toHaveLength(1);
            executions[0].resolve('ok');
            await expect(run).resolves.toBe('ok');
        });
    });

    test('the mode is read for each request, so a queued run and a parallel run can overlap', async () => {
        const queued = queue.enqueue('a', 0);
        await flush();
        settings = { parallel: true, cancelRevision: 0 };
        const parallel = queue.enqueue('b', 1);

        expect(executions.map(run => run.agentId)).toEqual(['a', 'b']);
        expect(notices).toEqual(['Running agent in parallel']);

        executions[0].resolve(null);
        executions[1].resolve(null);
        await Promise.all([queued, parallel]);
        await flush();
        expect(queue.isActive()).toBe(false);
    });
});
