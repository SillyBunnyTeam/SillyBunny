export const GENERATION_LIFECYCLE_STATE = Object.freeze({
    IDLE: 'idle',
    STARTING: 'starting',
    PREPARING: 'preparing',
    GENERATING: 'generating',
    POST_PROCESSING: 'post_processing',
});

/**
 * Runs at most one pending message refresh per message index. A request for an index that already waits
 * replaces the earlier timer so multiple edits to one message in the same tick trigger one refresh.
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
    /** @type {Map<number, { timeoutId: ReturnType<typeof setTimeout>, expectedMessage: object, deferBackup: boolean, skipReloadFallback: boolean }>} */
    const pending = new Map();

    function schedule(messageIndex, expectedMessage, { deferBackup = false, skipReloadFallback = false } = {}) {
        const existingRefresh = pending.get(messageIndex);
        if (existingRefresh) {
            clearTimeout(existingRefresh.timeoutId);
        }

        const isSameTarget = existingRefresh?.expectedMessage === expectedMessage;
        // Preserve full-fallback refresh when a bookkeeping-only refresh replaces it on the same tick.
        const mergedSkipReloadFallback = isSameTarget
            ? (existingRefresh.skipReloadFallback && skipReloadFallback)
            : skipReloadFallback;
        const mergedDeferBackup = isSameTarget
            ? (existingRefresh.deferBackup && deferBackup)
            : deferBackup;

        const timeoutId = setTimeout(async () => {
            pending.delete(messageIndex);

            const liveMessage = getMessage(messageIndex);
            if (!liveMessage || liveMessage !== expectedMessage) {
                return;
            }

            try {
                await refresh(messageIndex, liveMessage, { deferBackup: mergedDeferBackup, skipReloadFallback: mergedSkipReloadFallback });
            } catch (error) {
                console.warn('[InChatAgents] Deferred message refresh failed:', error);
            }
        }, 0);

        pending.set(messageIndex, {
            timeoutId,
            expectedMessage,
            deferBackup: mergedDeferBackup,
            skipReloadFallback: mergedSkipReloadFallback,
        });
    }

    function cancelAll() {
        for (const { timeoutId } of pending.values()) {
            clearTimeout(timeoutId);
        }
        pending.clear();
    }

    return { schedule, cancelAll };
}

/**
 * Owns single-run generation state, recovery timers, cancellation revisions, and sticky toasts.
 *
 * @param {object} [deps]
 * @param {() => string} [deps.getCurrentChatId]
 * @param {number} [deps.bodyGeneratingFlagGraceMs]
 * @param {number} [deps.latestAssistantFallbackWindowMs]
 * @param {() => boolean} [deps.isManualQueueActive]
 * @param {(toast: unknown, options?: object) => void} [deps.dismissToast]
 * @param {() => void} [deps.dismissDomPromptTransformToasts]
 */
export function createGenerationLifecycle({
    getCurrentChatId = () => '',
    bodyGeneratingFlagGraceMs = 1500,
    latestAssistantFallbackWindowMs = 30000,
    isManualQueueActive = () => false,
    dismissToast = () => {},
    dismissDomPromptTransformToasts = () => {},
} = {}) {
    let state = GENERATION_LIFECYCLE_STATE.IDLE;
    let runId = 0;
    let cancelRevision = 0;
    let currentMainGenerationType = 'normal';
    let generationStartChatId = '';
    let generationStartChatLength = 0;
    let generationStartLastAssistantIndex = -1;
    let generationStartLastAssistantMessage = null;
    let generationStartLastAssistantRevision = '';
    let generationStartedAt = 0;
    let lastMainGenerationEndedAt = 0;
    let stopRequested = false;
    let stoppedRunId = -1;
    let invalidatedByChatChange = false;
    let swipeNavigationPending = false;
    let pendingGenerationSnapshot = null;
    let pendingPreGenerationInterceptRuns = [];
    let activatedLore = null;

    let internalPromptTransformDepth = 0;
    const promptTransformIdleResolvers = new Set();

    let toolSyncDuringGeneration = false;
    let pendingToolSync = false;
    let toolRecursionDepth = 0;

    const deferredPostProcessingQueue = new Map();
    const processedPostProcessingRunsByIndex = new Map();
    const postProcessingInFlightKeys = new Set();
    const stoppedStreamingMessageIndexes = new Set();

    const activeAgentRequestAbortControllers = new Set();
    const activePathfinderRetrievalAbortControllers = new Set();
    const activeToolApprovals = new Map();
    let pathfinderRetrievalRun = null;

    const activePromptTransformToasts = new Set();
    let activePathfinderRetrievalToast = null;
    let activeInitialGenerationToast = null;

    let deferredPostProcessingTimeout = null;
    let latestAssistantFallbackTimeout = null;
    let latestAssistantFallbackDeadline = 0;
    let postGenerationRecoveryTimeout = null;
    let missedGenerationEndRecoveryTimeout = null;

    const activityListeners = new Set();

    function isRunActive() {
        return state === GENERATION_LIFECYCLE_STATE.STARTING
            || state === GENERATION_LIFECYCLE_STATE.PREPARING
            || state === GENERATION_LIFECYCLE_STATE.GENERATING;
    }

    function isPromptTransformOrRetrievalActive() {
        return internalPromptTransformDepth > 0 || activePathfinderRetrievalAbortControllers.size > 0;
    }

    function isActive() {
        return isPromptTransformOrRetrievalActive() || Boolean(isManualQueueActive());
    }

    function notifyActivityChanged() {
        const active = isActive();
        for (const listener of activityListeners) {
            try {
                listener(active);
            } catch (error) {
                console.warn('[InChatAgents] Agent generation state listener failed:', error);
            }
        }
    }

    function onActivityChanged(listener) {
        if (typeof listener !== 'function') {
            return () => {};
        }
        activityListeners.add(listener);
        return () => activityListeners.delete(listener);
    }

    function getContext() {
        return {
            chatId: getCurrentChatId(),
            runId,
            cancelRevision,
        };
    }

    function isContextCurrent(generationContext, currentChatId = getCurrentChatId()) {
        if (!generationContext) {
            return true;
        }
        return generationContext.runId === runId
            && generationContext.chatId === currentChatId
            && generationContext.cancelRevision === cancelRevision;
    }

    function isChatStale(currentChatId = getCurrentChatId()) {
        return Boolean(generationStartChatId && generationStartChatId !== currentChatId);
    }

    function isBodyGenerationFlagBlocking(isBodyGenerating, now = Date.now()) {
        if (!isBodyGenerating) {
            return false;
        }
        if (isRunActive()) {
            return true;
        }
        if (!lastMainGenerationEndedAt) {
            return false;
        }
        return now - lastMainGenerationEndedAt < bodyGeneratingFlagGraceMs;
    }

    function isMainGenerationStillActive(isBodyGenerating, now = Date.now()) {
        return Boolean(isRunActive() || isBodyGenerationFlagBlocking(isBodyGenerating, now));
    }

    function clearDeferredFlushTimer() {
        if (!deferredPostProcessingTimeout) {
            return;
        }
        clearTimeout(deferredPostProcessingTimeout);
        deferredPostProcessingTimeout = null;
    }

    function clearDeferredPostProcessing(messageIndex = null) {
        if (messageIndex !== null && messageIndex !== undefined) {
            const numericMessageIndex = Number(messageIndex);
            if (Number.isInteger(numericMessageIndex)) {
                deferredPostProcessingQueue.delete(numericMessageIndex);
            }
        } else {
            deferredPostProcessingQueue.clear();
        }

        if (deferredPostProcessingQueue.size === 0) {
            clearDeferredFlushTimer();
        }
    }

    function scheduleDeferredFlush(delayMs, callback) {
        clearDeferredFlushTimer();
        deferredPostProcessingTimeout = setTimeout(() => {
            deferredPostProcessingTimeout = null;
            Promise.resolve()
                .then(callback)
                .catch(error => console.warn('[InChatAgents] Deferred post-processing flush failed:', error));
        }, delayMs);
    }

    function clearLatestAssistantFallbackTimer() {
        if (!latestAssistantFallbackTimeout) {
            return;
        }
        clearTimeout(latestAssistantFallbackTimeout);
        latestAssistantFallbackTimeout = null;
    }

    function clearLatestAssistantFallback() {
        clearLatestAssistantFallbackTimer();
        latestAssistantFallbackDeadline = 0;
    }

    function resetLatestAssistantFallbackDeadline(now = Date.now()) {
        latestAssistantFallbackDeadline = now + latestAssistantFallbackWindowMs;
    }

    function isWithinLatestAssistantFallbackWindow(now = Date.now()) {
        return now < latestAssistantFallbackDeadline;
    }

    function scheduleLatestAssistantFallback(delayMs, callback, { now = Date.now() } = {}) {
        clearLatestAssistantFallbackTimer();
        if (!latestAssistantFallbackDeadline) {
            latestAssistantFallbackDeadline = now + latestAssistantFallbackWindowMs;
        }
        latestAssistantFallbackTimeout = setTimeout(() => {
            latestAssistantFallbackTimeout = null;
            callback();
        }, delayMs);
    }

    function clearPostGenerationRecovery() {
        if (!postGenerationRecoveryTimeout) {
            return;
        }
        clearTimeout(postGenerationRecoveryTimeout);
        postGenerationRecoveryTimeout = null;
    }

    function schedulePostGenerationRecovery(delayMs, callback) {
        clearPostGenerationRecovery();
        postGenerationRecoveryTimeout = setTimeout(() => {
            postGenerationRecoveryTimeout = null;
            callback();
        }, delayMs);
    }

    function clearMissedGenerationEndRecovery() {
        if (!missedGenerationEndRecoveryTimeout) {
            return;
        }
        clearTimeout(missedGenerationEndRecoveryTimeout);
        missedGenerationEndRecoveryTimeout = null;
    }

    function scheduleMissedGenerationEndRecovery(delayMs, callback) {
        clearMissedGenerationEndRecovery();
        missedGenerationEndRecoveryTimeout = setTimeout(() => {
            missedGenerationEndRecoveryTimeout = null;
            callback();
        }, delayMs);
    }

    function clearAllRecoveryTimers() {
        clearDeferredFlushTimer();
        clearLatestAssistantFallback();
        clearPostGenerationRecovery();
        clearMissedGenerationEndRecovery();
    }

    function showInitialGenerationToast(createToast) {
        if (activeInitialGenerationToast) {
            return activeInitialGenerationToast;
        }
        activeInitialGenerationToast = createToast();
        return activeInitialGenerationToast;
    }

    function clearInitialGenerationToast() {
        if (!activeInitialGenerationToast) {
            return;
        }
        const toast = activeInitialGenerationToast;
        activeInitialGenerationToast = null;
        dismissToast(toast);
    }

    function showPathfinderRetrievalToast(createToast) {
        if (activePathfinderRetrievalToast) {
            return activePathfinderRetrievalToast;
        }
        activePathfinderRetrievalToast = createToast();
        return activePathfinderRetrievalToast;
    }

    function clearPathfinderRetrievalToast() {
        if (!activePathfinderRetrievalToast) {
            return;
        }
        const toast = activePathfinderRetrievalToast;
        activePathfinderRetrievalToast = null;
        dismissToast(toast);
    }

    function trackPromptTransformToast(toast) {
        if (toast) {
            activePromptTransformToasts.add(toast);
        }
        return toast;
    }

    function clearPromptTransformToast(toast) {
        if (!toast) {
            return;
        }
        activePromptTransformToasts.delete(toast);
        dismissToast(toast, { force: true });
    }

    function clearAllPromptTransformToasts() {
        for (const toast of activePromptTransformToasts) {
            dismissToast(toast, { force: true });
        }
        activePromptTransformToasts.clear();
        dismissDomPromptTransformToasts();
    }

    function trackAgentRequestController(controller) {
        activeAgentRequestAbortControllers.add(controller);
    }

    function untrackAgentRequestController(controller) {
        activeAgentRequestAbortControllers.delete(controller);
    }

    function abortAgentRequests(reason = 'Agent generation cancelled.') {
        const error = reason instanceof Error ? reason : new Error(String(reason));
        const controllers = [...activeAgentRequestAbortControllers];
        activeAgentRequestAbortControllers.clear();
        for (const controller of controllers) {
            controller.abort(error);
        }
    }

    function trackPathfinderRetrievalController(controller) {
        activePathfinderRetrievalAbortControllers.add(controller);
        notifyActivityChanged();
    }

    function untrackPathfinderRetrievalController(controller) {
        activePathfinderRetrievalAbortControllers.delete(controller);
        notifyActivityChanged();
        resolvePromptTransformIdleWaitersIfIdle();
    }

    function abortPathfinderRetrieval(reason = 'Pathfinder retrieval cancelled.', { silent = false } = {}) {
        const error = reason instanceof Error ? reason : new Error(String(reason));
        const activeRun = pathfinderRetrievalRun;
        const controllers = [...activePathfinderRetrievalAbortControllers];
        pathfinderRetrievalRun = null;
        activePathfinderRetrievalAbortControllers.clear();

        // Clear the sticky retrieval toast alongside aborting the run so callers cannot orphan it.
        clearPathfinderRetrievalToast();

        activeRun?.controller?.abort(error);
        for (const controller of controllers) {
            controller.abort(error);
        }
        resolvePromptTransformIdleWaitersIfIdle();
        if (!silent) {
            notifyActivityChanged();
        }
    }

    function trackToolApproval(controller, isCurrent) {
        activeToolApprovals.set(controller, isCurrent);
    }

    function untrackToolApproval(controller) {
        activeToolApprovals.delete(controller);
    }

    function invalidateToolApprovals(force = false) {
        for (const [controller, isCurrent] of activeToolApprovals) {
            if (force || !isCurrent()) {
                controller.abort();
            }
        }
    }

    function enterPromptTransform() {
        internalPromptTransformDepth++;
        notifyActivityChanged();
    }

    function resolvePromptTransformIdleWaiters() {
        const resolvers = [...promptTransformIdleResolvers];
        promptTransformIdleResolvers.clear();
        for (const resolve of resolvers) {
            resolve();
        }
    }

    function resolvePromptTransformIdleWaitersIfIdle() {
        if (isPromptTransformOrRetrievalActive()) {
            return;
        }
        resolvePromptTransformIdleWaiters();
    }

    function leavePromptTransform(onBecameIdle) {
        const wasPositive = internalPromptTransformDepth > 0;
        internalPromptTransformDepth = Math.max(0, internalPromptTransformDepth - 1);
        notifyActivityChanged();
        if (wasPositive && internalPromptTransformDepth === 0) {
            resolvePromptTransformIdleWaitersIfIdle();
            onBecameIdle?.();
        }
    }

    function waitForPromptTransformIdle() {
        if (!isPromptTransformOrRetrievalActive()) {
            return Promise.resolve();
        }
        return new Promise(resolve => promptTransformIdleResolvers.add(resolve));
    }

    function releaseToolSync() {
        toolSyncDuringGeneration = false;
        const shouldSync = pendingToolSync;
        pendingToolSync = false;
        return shouldSync;
    }

    function takePreGenerationInterceptRuns() {
        const runs = pendingPreGenerationInterceptRuns;
        pendingPreGenerationInterceptRuns = [];
        return runs;
    }

    function pushPreGenerationInterceptRuns(runs) {
        if (Array.isArray(runs) && runs.length > 0) {
            pendingPreGenerationInterceptRuns.push(...runs);
        }
    }

    function beginRun({
        generationType,
        chatId,
        activationSnapshot,
        chatLength,
        lastAssistantIndex,
        lastAssistantMessage,
        lastAssistantRevision,
        isRecursiveToolPass = false,
        now = Date.now(),
    }) {
        if (pathfinderRetrievalRun || activePathfinderRetrievalAbortControllers.size > 0) {
            abortPathfinderRetrieval();
        }

        state = GENERATION_LIFECYCLE_STATE.STARTING;
        currentMainGenerationType = generationType;
        generationStartChatId = chatId;
        invalidatedByChatChange = false;
        toolSyncDuringGeneration = true;
        stopRequested = false;
        swipeNavigationPending = false;
        generationStartedAt = now;
        lastMainGenerationEndedAt = 0;
        runId++;
        activatedLore = null;
        invalidateToolApprovals();
        stoppedRunId = -1;
        stoppedStreamingMessageIndexes.clear();
        // Retain deferred entries for the same chat so consecutive group speakers still post-process.
        for (const [messageIndex, entry] of deferredPostProcessingQueue) {
            if (entry?.activationSnapshot?.chatId !== chatId) {
                deferredPostProcessingQueue.delete(messageIndex);
            }
        }
        clearAllRecoveryTimers();
        clearAllPromptTransformToasts();
        clearInitialGenerationToast();
        pendingPreGenerationInterceptRuns = [];
        pendingGenerationSnapshot = activationSnapshot;
        generationStartChatLength = chatLength;
        generationStartLastAssistantIndex = lastAssistantIndex;
        generationStartLastAssistantMessage = lastAssistantMessage;
        generationStartLastAssistantRevision = lastAssistantRevision;
        processedPostProcessingRunsByIndex.clear();
        toolRecursionDepth = isRecursiveToolPass ? toolRecursionDepth + 1 : 0;

        return getContext();
    }

    function markPreparing() {
        if (state === GENERATION_LIFECYCLE_STATE.STARTING) {
            state = GENERATION_LIFECYCLE_STATE.PREPARING;
        }
    }

    function markGenerating() {
        if (state === GENERATION_LIFECYCLE_STATE.STARTING || state === GENERATION_LIFECYCLE_STATE.PREPARING) {
            state = GENERATION_LIFECYCLE_STATE.GENERATING;
        }
    }

    function endRun({ generationContext, currentChatId = getCurrentChatId(), now = Date.now() } = {}) {
        if (!isContextCurrent(generationContext, currentChatId)) {
            return { accepted: false, outcome: 'stale-context' };
        }
        if (internalPromptTransformDepth > 0 && activePathfinderRetrievalAbortControllers.size === 0) {
            return { accepted: false, outcome: 'internal-transform' };
        }

        clearInitialGenerationToast();
        invalidateToolApprovals(true);
        abortPathfinderRetrieval();

        if (stoppedRunId === runId) {
            state = GENERATION_LIFECYCLE_STATE.IDLE;
            lastMainGenerationEndedAt = now;
            clearAllRecoveryTimers();
            clearDeferredPostProcessing();
            clearAllPromptTransformToasts();
            return { accepted: true, outcome: 'stopped' };
        }

        if (invalidatedByChatChange || isChatStale(currentChatId)) {
            state = GENERATION_LIFECYCLE_STATE.IDLE;
            stopRequested = false;
            return { accepted: true, outcome: 'chat-changed' };
        }

        state = GENERATION_LIFECYCLE_STATE.POST_PROCESSING;
        lastMainGenerationEndedAt = now;
        stopRequested = false;
        clearMissedGenerationEndRecovery();
        clearAllPromptTransformToasts();
        return { accepted: true, outcome: 'post-processing' };
    }

    function recoverMissedEnd({ now = Date.now() } = {}) {
        state = GENERATION_LIFECYCLE_STATE.POST_PROCESSING;
        lastMainGenerationEndedAt = now - bodyGeneratingFlagGraceMs;
        stopRequested = false;
        clearMissedGenerationEndRecovery();
        clearInitialGenerationToast();
    }

    function completePostProcessingIfIdle() {
        if (
            isRunActive()
            || internalPromptTransformDepth > 0
            || postProcessingInFlightKeys.size > 0
            || deferredPostProcessingQueue.size > 0
            || stopRequested
            || invalidatedByChatChange
        ) {
            return false;
        }

        state = GENERATION_LIFECYCLE_STATE.IDLE;
        pendingGenerationSnapshot = null;
        clearAllRecoveryTimers();
        return true;
    }

    function terminateForStop({
        generationContext,
        currentChatId = getCurrentChatId(),
        stoppedMessageIndex = NaN,
        now = Date.now(),
    } = {}) {
        if (!isContextCurrent(generationContext, currentChatId)) {
            return false;
        }

        stopRequested = true;
        cancelRevision++;
        stoppedRunId = runId;
        if (Number.isInteger(stoppedMessageIndex) && stoppedMessageIndex >= 0) {
            stoppedStreamingMessageIndexes.add(stoppedMessageIndex);
        }
        state = GENERATION_LIFECYCLE_STATE.IDLE;
        lastMainGenerationEndedAt = now;
        pendingGenerationSnapshot = null;
        pendingPreGenerationInterceptRuns = [];
        clearDeferredPostProcessing();
        invalidateToolApprovals();
        abortAgentRequests();
        abortPathfinderRetrieval('Pathfinder retrieval cancelled because generation stopped.', { silent: true });
        clearAllRecoveryTimers();
        clearAllPromptTransformToasts();
        clearInitialGenerationToast();
        notifyActivityChanged();
        return true;
    }

    function terminateForCancel({ now = Date.now() } = {}) {
        const wasActive = isActive();
        cancelRevision++;
        stopRequested = true;
        stoppedRunId = runId;
        if (isRunActive()) {
            lastMainGenerationEndedAt = now;
        }
        state = GENERATION_LIFECYCLE_STATE.IDLE;
        pendingGenerationSnapshot = null;
        pendingPreGenerationInterceptRuns = [];
        clearDeferredPostProcessing();
        invalidateToolApprovals();
        abortAgentRequests('Agent generation cancelled by user.');
        abortPathfinderRetrieval('Pathfinder retrieval cancelled by user.', { silent: true });
        clearAllRecoveryTimers();
        clearAllPromptTransformToasts();
        clearInitialGenerationToast();
        notifyActivityChanged();
        return { wasActive };
    }

    function terminateForChatChange(currentChatId = getCurrentChatId()) {
        if (isRunActive() || isActive() || pendingGenerationSnapshot || deferredPostProcessingQueue.size > 0) {
            invalidatedByChatChange = true;
        }

        state = GENERATION_LIFECYCLE_STATE.IDLE;
        cancelRevision++;
        stopRequested = false;
        swipeNavigationPending = false;
        generationStartChatId = currentChatId;
        generationStartChatLength = 0;
        generationStartLastAssistantIndex = -1;
        generationStartLastAssistantMessage = null;
        generationStartLastAssistantRevision = '';
        pendingGenerationSnapshot = null;
        pendingPreGenerationInterceptRuns = [];
        activatedLore = null;
        stoppedStreamingMessageIndexes.clear();
        processedPostProcessingRunsByIndex.clear();
        clearDeferredPostProcessing();
        invalidateToolApprovals();
        abortAgentRequests();
        abortPathfinderRetrieval('Pathfinder retrieval cancelled.', { silent: true });
        clearAllRecoveryTimers();
        clearInitialGenerationToast();
        clearAllPromptTransformToasts();
        notifyActivityChanged();
    }

    function dispose() {
        internalPromptTransformDepth = 0;
        invalidateToolApprovals(true);
        terminateForChatChange('');
        resolvePromptTransformIdleWaiters();
        postProcessingInFlightKeys.clear();
        activeToolApprovals.clear();
        toolSyncDuringGeneration = false;
        pendingToolSync = false;
        toolRecursionDepth = 0;
        generationStartedAt = 0;
        lastMainGenerationEndedAt = 0;
        stoppedRunId = -1;
        invalidatedByChatChange = false;
        currentMainGenerationType = 'normal';
        state = GENERATION_LIFECYCLE_STATE.IDLE;
        activityListeners.clear();
    }

    function recordProcessedPostProcessingIndexRun(messageIndex, runKey, indexRunKey, maxHistory) {
        const numericMessageIndex = Number(messageIndex);
        if (!Number.isInteger(numericMessageIndex)) {
            return;
        }
        const indexRuns = (processedPostProcessingRunsByIndex.get(numericMessageIndex) ?? [])
            .filter(value => value !== runKey && value !== indexRunKey);
        indexRuns.push(runKey);
        if (indexRunKey) {
            indexRuns.push(indexRunKey);
        }
        processedPostProcessingRunsByIndex.set(numericMessageIndex, indexRuns.slice(-maxHistory));
    }

    return {
        getState: () => state,
        isRunActive,
        isPromptTransformOrRetrievalActive,
        isActive,
        onActivityChanged,
        notifyActivityChanged,
        getContext,
        isContextCurrent,
        getRunId: () => runId,
        getCancelRevision: () => cancelRevision,
        isStopRequested: () => stopRequested,
        clearStopIfIdle: () => {
            if (!isRunActive()) {
                stopRequested = false;
            }
        },
        isInvalidatedByChatChange: () => invalidatedByChatChange,
        getCurrentMainGenerationType: () => currentMainGenerationType,
        getGenerationStartChatLength: () => generationStartChatLength,
        getGenerationStartLastAssistantIndex: () => generationStartLastAssistantIndex,
        getGenerationStartLastAssistantMessage: () => generationStartLastAssistantMessage,
        getGenerationStartLastAssistantRevision: () => generationStartLastAssistantRevision,
        getGenerationStartedAt: () => generationStartedAt,
        isChatStale,
        isBodyGenerationFlagBlocking,
        isMainGenerationStillActive,

        getPendingGenerationSnapshot: () => pendingGenerationSnapshot,
        setPendingGenerationSnapshot: snapshot => { pendingGenerationSnapshot = snapshot; },
        getActivatedLore: () => activatedLore,
        setActivatedLore: entry => { activatedLore = entry; },
        isSwipeNavigationPending: () => swipeNavigationPending,
        setSwipeNavigationPending: pending => { swipeNavigationPending = Boolean(pending); },
        pushPreGenerationInterceptRuns,
        takePreGenerationInterceptRuns,

        setDeferredPostProcessing: (messageIndex, entry) => { deferredPostProcessingQueue.set(messageIndex, entry); },
        deleteDeferredPostProcessing: messageIndex => { deferredPostProcessingQueue.delete(messageIndex); },
        hasDeferredPostProcessing: messageIndex => deferredPostProcessingQueue.has(messageIndex),
        getDeferredPostProcessingEntries: () => [...deferredPostProcessingQueue.values()],
        getDeferredPostProcessingSize: () => deferredPostProcessingQueue.size,
        clearDeferredPostProcessing,

        getProcessedPostProcessingIndexRuns: messageIndex => processedPostProcessingRunsByIndex.get(messageIndex) ?? null,
        recordProcessedPostProcessingIndexRun,

        isPostProcessingInFlight: key => postProcessingInFlightKeys.has(key),
        addPostProcessingInFlight: key => { postProcessingInFlightKeys.add(key); },
        deletePostProcessingInFlight: key => { postProcessingInFlightKeys.delete(key); },

        isStreamingMessageMarkedStopped: messageIndex => stoppedStreamingMessageIndexes.has(messageIndex),
        markStreamingMessageStopped: messageIndex => { stoppedStreamingMessageIndexes.add(messageIndex); },

        getInternalPromptTransformDepth: () => internalPromptTransformDepth,
        enterPromptTransform,
        leavePromptTransform,
        waitForPromptTransformIdle,

        isToolSyncDeferred: () => toolSyncDuringGeneration,
        setPendingToolSync: value => { pendingToolSync = Boolean(value); },
        releaseToolSync,
        getToolRecursionDepth: () => toolRecursionDepth,
        resetToolRecursionDepth: () => { toolRecursionDepth = 0; },

        trackAgentRequestController,
        untrackAgentRequestController,

        getPathfinderRetrievalRun: () => pathfinderRetrievalRun,
        setPathfinderRetrievalRun: run => { pathfinderRetrievalRun = run; },
        trackPathfinderRetrievalController,
        untrackPathfinderRetrievalController,
        abortPathfinderRetrieval,

        trackToolApproval,
        untrackToolApproval,
        invalidateToolApprovals,

        showInitialGenerationToast,
        clearInitialGenerationToast,
        showPathfinderRetrievalToast,
        clearPathfinderRetrievalToast,
        trackPromptTransformToast,
        clearPromptTransformToast,

        scheduleDeferredFlush,
        scheduleLatestAssistantFallback,
        clearLatestAssistantFallback,
        clearLatestAssistantFallbackTimer,
        resetLatestAssistantFallbackDeadline,
        isWithinLatestAssistantFallbackWindow,
        schedulePostGenerationRecovery,
        clearPostGenerationRecovery,
        scheduleMissedGenerationEndRecovery,

        beginRun,
        markPreparing,
        markGenerating,
        endRun,
        recoverMissedEnd,
        completePostProcessingIfIdle,
        terminateForStop,
        terminateForCancel,
        terminateForChatChange,
        dispose,
    };
}

/**
 * The agents that run or wait for their turn. Cancel on the card of one of them ends them all, so its label follows this number.
 * @param {() => void} onChange
 */
export function createAgentLine(onChange) {
    /** Each pass, by the ids of its agents that have not ended. @type {Set<Set<string>>} */
    const passes = new Set();

    /**
     * Names the agents of a pass before the first one runs.
     * @param {{ id: string }[]} agents
     * @returns {() => void} Ends the pass, also when some of its agents never ran.
     */
    function expect(agents) {
        const pass = new Set(agents.map(({ id }) => id));
        passes.add(pass);
        onChange();
        return () => {
            passes.delete(pass);
            onChange();
        };
    }

    /**
     * @param {{ id: string }} agent One that no pass expects stands for itself.
     * @returns {() => void} Ends its run.
     */
    function start({ id }) {
        const pass = [...passes].find(ids => ids.has(id));
        if (!pass) {
            const self = new Set([Symbol(id)]);
            passes.add(self);
            onChange();
            return () => {
                passes.delete(self);
                onChange();
            };
        }
        return () => {
            pass.delete(id);
            onChange();
        };
    }

    return {
        expect,
        start,
        get size() {
            return [...passes].reduce((sum, { size }) => sum + size, 0);
        },
    };
}
