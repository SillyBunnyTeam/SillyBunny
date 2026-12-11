/**
 * Runs at most one pending message refresh per message index. A request for an index that already waits
 * replaces the earlier timer, so many edits to one message in the same tick cause one refresh.
 *
 * @param {object} deps
 * @param {(messageIndex: number) => object | undefined} deps.getMessage Reads the live chat message when the timer fires.
 * @param {(messageIndex: number, message: object, options: { deferBackup: boolean, skipReloadFallback: boolean }) => Promise<void>} deps.refresh
 * @returns {{
 *   schedule: (messageIndex: number, expectedMessage: object, options?: { deferBackup?: boolean, skipReloadFallback?: boolean }) => void,
 *   cancelAll: () => void,
 * }}
 */
export function createMessageRefreshScheduler({ getMessage, refresh }) {
    /** @type {Map<number, { timeoutId: ReturnType<typeof setTimeout>, skipReloadFallback: boolean }>} */
    const pending = new Map();

    function schedule(messageIndex, expectedMessage, { deferBackup = false, skipReloadFallback = false } = {}) {
        const existingRefresh = pending.get(messageIndex);
        if (existingRefresh) {
            clearTimeout(existingRefresh.timeoutId);
        }

        // When a pending refresh for the same message is replaced, a full-fallback request must never be
        // downgraded to a bookkeeping-only one, or a genuine text mutation could miss its refresh.
        const mergedSkipReloadFallback = existingRefresh
            ? (existingRefresh.skipReloadFallback && skipReloadFallback)
            : skipReloadFallback;

        const timeoutId = setTimeout(async () => {
            pending.delete(messageIndex);

            const liveMessage = getMessage(messageIndex);
            if (!liveMessage || liveMessage !== expectedMessage) {
                return;
            }

            await refresh(messageIndex, liveMessage, { deferBackup, skipReloadFallback: mergedSkipReloadFallback });
        }, 0);

        pending.set(messageIndex, { timeoutId, skipReloadFallback: mergedSkipReloadFallback });
    }

    function cancelAll() {
        for (const { timeoutId } of pending.values()) {
            clearTimeout(timeoutId);
        }
        pending.clear();
    }

    return { schedule, cancelAll };
}
