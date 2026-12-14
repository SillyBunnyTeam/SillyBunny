/**
 * Starts manual agent runs requested by the user. In sequential mode runs wait in a FIFO queue
 * drained one at a time. In parallel mode each run starts immediately and increments a live counter.
 *
 * @template TTarget
 * @template TResult
 * @param {object} deps
 * @param {(agentId: string, target: TTarget, cancelRevision: number) => Promise<TResult>} deps.execute Runs one agent on one target.
 * @param {() => Promise<void>} deps.waitForIdle Resolves when no prompt transform is running.
 * @param {() => boolean} deps.isPromptTransformOrRetrievalActive True while a prompt transform or Pathfinder retrieval is active.
 * @param {() => void} deps.onChange Called each time the active state of the queue may have changed.
 * @param {(message: string) => void} deps.notice Displays a status notice to the user.
 */
export function createManualRunQueue({ execute, waitForIdle, isPromptTransformOrRetrievalActive, onChange, notice }) {
    /** @type {Array<{ agentId: string, target: TTarget, cancelRevision: number, resolve: (result: TResult | null) => void, reject: (error: unknown) => void }>} */
    const queue = [];
    let processing = false;
    let cancelRequested = false;
    let activeRun = null;
    let parallelCount = 0;

    function clearQueue() {
        const queuedRuns = queue.splice(0);
        for (const queuedRun of queuedRuns) {
            queuedRun.resolve(null);
        }
        return queuedRuns.length;
    }

    async function drain() {
        if (processing) {
            return;
        }

        processing = true;
        onChange();

        try {
            while (queue.length > 0) {
                if (cancelRequested) {
                    break;
                }

                await waitForIdle();

                if (cancelRequested) {
                    break;
                }

                const queuedRun = queue.shift();
                if (!queuedRun) {
                    continue;
                }

                activeRun = queuedRun;
                onChange();

                try {
                    const result = await execute(queuedRun.agentId, queuedRun.target, queuedRun.cancelRevision);
                    queuedRun.resolve(result);
                } catch (error) {
                    queuedRun.reject(error);
                } finally {
                    activeRun = null;
                    onChange();
                }
            }
        } finally {
            clearQueue();
            cancelRequested = false;
            processing = false;
            activeRun = null;
            onChange();
        }
    }

    function isActive() {
        return processing || queue.length > 0 || parallelCount > 0;
    }

    /**
     * Starts a run or queues it in sequential mode. Resolves with `null` when a cancel drops a queued run.
     * @param {string} agentId
     * @param {TTarget} target
     * @param {{ parallel: boolean, cancelRevision: number }} runSettings
     * @returns {Promise<TResult | null>}
     */
    function enqueue(agentId, target, { parallel, cancelRevision }) {
        const wasAlreadyActive = isPromptTransformOrRetrievalActive() || isActive();
        cancelRequested = false;

        if (parallel) {
            if (wasAlreadyActive) {
                notice('Running agent in parallel');
            }

            parallelCount++;
            onChange();

            return (async () => {
                try {
                    return await execute(agentId, target, cancelRevision);
                } finally {
                    parallelCount = Math.max(0, parallelCount - 1);
                    onChange();
                }
            })();
        }

        return new Promise((resolve, reject) => {
            queue.push({
                agentId,
                target,
                cancelRevision,
                resolve,
                reject,
            });

            if (wasAlreadyActive) {
                notice('Queued agent run');
            }

            onChange();
            void drain();
        });
    }

    /**
     * Drops every queued run (each resolves with `null`) and stops draining after any in-flight run completes.
     * @returns {number} Count of dropped queued runs.
     */
    function cancel() {
        const queuedCount = clearQueue();
        cancelRequested = true;
        return queuedCount;
    }

    function hasActiveRun() {
        return Boolean(activeRun);
    }

    return { enqueue, cancel, isActive, hasActiveRun };
}
