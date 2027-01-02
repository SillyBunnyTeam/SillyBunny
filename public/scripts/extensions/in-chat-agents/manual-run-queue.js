/**
 * Coordinates manual agent runs in FIFO sequential mode or immediate parallel mode.
 *
 * @template TTarget
 * @template TResult
 * @param {object} deps
 * @param {(agentId: string, target: TTarget, cancelRevision: number) => Promise<TResult>} deps.execute
 * @param {() => Promise<void>} deps.waitForIdle Resolves when no prompt transform or retrieval is active so sequential runs do not overlap them.
 * @param {() => boolean} deps.isPromptTransformOrRetrievalActive
 * @param {() => void} deps.onChange
 * @param {(message: string) => void} deps.notice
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

                if (isPromptTransformOrRetrievalActive()) {
                    continue;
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
     * Resolves with `null` when a cancel drops a queued run.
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
        if (queuedCount > 0) {
            onChange();
        }
        return queuedCount;
    }

    function hasActiveRun() {
        return Boolean(activeRun);
    }

    return {
        enqueue,
        cancel,
        isActive,
        hasActiveRun,
        /** How many runs have not begun. */
        get waiting() {
            return queue.length;
        },
    };
}
