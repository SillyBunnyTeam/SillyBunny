import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    GENERATION_LIFECYCLE_STATE,
    createGenerationLifecycle,
    createMessageRefreshScheduler,
} from '../../../public/scripts/extensions/in-chat-agents/generation-lifecycle.js';

afterEach(() => {
    jest.useRealTimers();
});

describe('createMessageRefreshScheduler', () => {
    test('coalesces same-index refreshes and preserves full-fallback over bookkeeping-only requests', async () => {
        jest.useFakeTimers();
        const message = { mes: 'Hello' };
        const refresh = jest.fn(async () => {});
        const scheduler = createMessageRefreshScheduler({
            getMessage: index => (index === 0 ? message : undefined),
            refresh,
        });

        scheduler.schedule(0, message, { deferBackup: true, skipReloadFallback: false });
        scheduler.schedule(0, message, { deferBackup: false, skipReloadFallback: true });

        await jest.runAllTimersAsync();

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith(0, message, { deferBackup: false, skipReloadFallback: false });
    });

    test('skips refresh when the message reference changed or cancelAll ran', async () => {
        jest.useFakeTimers();
        let currentMessage = { mes: 'First' };
        const refresh = jest.fn(async () => {});
        const scheduler = createMessageRefreshScheduler({
            getMessage: () => currentMessage,
            refresh,
        });

        const firstMessage = currentMessage;
        scheduler.schedule(0, firstMessage);
        currentMessage = { mes: 'Replaced' };
        await jest.runAllTimersAsync();
        expect(refresh).not.toHaveBeenCalled();

        scheduler.schedule(0, currentMessage);
        scheduler.cancelAll();
        await jest.runAllTimersAsync();
        expect(refresh).not.toHaveBeenCalled();
    });
});

describe('createGenerationLifecycle', () => {
    test('transitions cleanly across IDLE -> STARTING -> PREPARING -> GENERATING -> POST_PROCESSING -> IDLE', () => {
        let chatId = 'chat-a';
        const dismissedToasts = [];
        const dismissDomToasts = jest.fn();
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => chatId,
            bodyGeneratingFlagGraceMs: 1500,
            dismissToast: toast => dismissedToasts.push(toast),
            dismissDomPromptTransformToasts: dismissDomToasts,
        });

        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.isRunActive()).toBe(false);

        const ctx = lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: ['a1'], chatId: 'chat-a' },
            chatLength: 2,
            lastAssistantIndex: 1,
            lastAssistantMessage: { mes: 'prev' },
            lastAssistantRevision: 'rev-1',
            now: 1000,
        });

        expect(ctx).toEqual({ chatId: 'chat-a', runId: 1, cancelRevision: 0 });
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.STARTING);
        expect(lifecycle.isRunActive()).toBe(true);
        expect(lifecycle.isToolSyncDeferred()).toBe(true);

        lifecycle.markPreparing();
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.PREPARING);
        lifecycle.markGenerating();
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.GENERATING);

        expect(lifecycle.endRun({ generationContext: { ...ctx, runId: 999 }, currentChatId: 'chat-a', now: 2000 }))
            .toEqual({ accepted: false, outcome: 'stale-context' });

        expect(lifecycle.endRun({ generationContext: ctx, currentChatId: 'chat-a', now: 2000 }))
            .toEqual({ accepted: true, outcome: 'post-processing' });
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.POST_PROCESSING);
        expect(lifecycle.isRunActive()).toBe(false);
        expect(lifecycle.isBodyGenerationFlagBlocking(true, 2500)).toBe(true);
        expect(lifecycle.isBodyGenerationFlagBlocking(true, 4000)).toBe(false);

        expect(lifecycle.completePostProcessingIfIdle()).toBe(true);
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.getPendingGenerationSnapshot()).toBeNull();
        expect(dismissDomToasts).toHaveBeenCalled();

        chatId = 'chat-b';
        expect(lifecycle.isChatStale()).toBe(true);
    });

    test('beginRun keeps same-chat deferred items for group turns, prunes other-chat items, and abortPathfinderRetrieval clears its sticky toast', () => {
        jest.useFakeTimers();
        const dismissedToasts = [];
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => 'chat-a',
            dismissToast: toast => dismissedToasts.push(toast),
        });

        lifecycle.setDeferredPostProcessing(0, { messageIndex: 0, activationSnapshot: { chatId: 'chat-a' } });
        lifecycle.setDeferredPostProcessing(1, { messageIndex: 1, activationSnapshot: { chatId: 'chat-old' } });
        const deferredCb = jest.fn();
        lifecycle.scheduleDeferredFlush(10, deferredCb);

        const retrievalToast = { id: 'pf-toast' };
        const retrievalController = new AbortController();
        lifecycle.setPathfinderRetrievalRun({ controller: retrievalController });
        lifecycle.trackPathfinderRetrievalController(retrievalController);
        lifecycle.showPathfinderRetrievalToast(() => retrievalToast);

        lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: [], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: 0,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });

        expect(lifecycle.getDeferredPostProcessingSize()).toBe(1);
        expect(lifecycle.hasDeferredPostProcessing(0)).toBe(true);
        expect(lifecycle.hasDeferredPostProcessing(1)).toBe(false);
        expect(retrievalController.signal.aborted).toBe(true);
        expect(lifecycle.getPathfinderRetrievalRun()).toBeNull();
        expect(dismissedToasts).toContain(retrievalToast);

        jest.runAllTimers();
        expect(deferredCb).not.toHaveBeenCalled();
    });

    test('terminateForChatChange clears sticky toasts, swipe flag, intercept runs, stopped indexes, and timers', () => {
        jest.useFakeTimers();
        const dismissedToasts = [];
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => 'chat-a',
            dismissToast: toast => dismissedToasts.push(toast),
        });

        lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: ['a1'], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: -1,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });

        const initToast = { id: 'init' };
        const pfToast = { id: 'pf' };
        const reqController = new AbortController();
        lifecycle.showInitialGenerationToast(() => initToast);
        lifecycle.showPathfinderRetrievalToast(() => pfToast);
        lifecycle.trackAgentRequestController(reqController);
        lifecycle.setSwipeNavigationPending(true);
        lifecycle.markStreamingMessageStopped(3);
        lifecycle.pushPreGenerationInterceptRuns([{ agentId: 'pre-1' }]);
        const timerCb = jest.fn();
        lifecycle.schedulePostGenerationRecovery(50, timerCb);

        lifecycle.terminateForChatChange('chat-b');

        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.isInvalidatedByChatChange()).toBe(true);
        expect(lifecycle.isSwipeNavigationPending()).toBe(false);
        expect(lifecycle.isStreamingMessageMarkedStopped(3)).toBe(false);
        expect(lifecycle.takePreGenerationInterceptRuns()).toEqual([]);
        expect(reqController.signal.aborted).toBe(true);
        expect(dismissedToasts).toEqual(expect.arrayContaining([initToast, pfToast]));

        jest.runAllTimers();
        expect(timerCb).not.toHaveBeenCalled();
    });

    test('terminateForStop, terminateForCancel, prompt-transform idle waiters, and dispose work atomically', async () => {
        const listenerStates = [];
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => 'chat-a',
        });
        lifecycle.onActivityChanged(active => listenerStates.push(active));

        const ctx = lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: [], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: 0,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });

        expect(lifecycle.terminateForStop({ generationContext: { ...ctx, runId: 99 }, currentChatId: 'chat-a' })).toBe(false);
        expect(lifecycle.terminateForStop({ generationContext: ctx, currentChatId: 'chat-a', stoppedMessageIndex: 2 })).toBe(true);
        expect(lifecycle.isStopRequested()).toBe(true);
        expect(lifecycle.isStreamingMessageMarkedStopped(2)).toBe(true);

        lifecycle.enterPromptTransform();
        expect(lifecycle.isActive()).toBe(true);
        let idleResolved = false;
        const idlePromise = lifecycle.waitForPromptTransformIdle().then(() => { idleResolved = true; });
        const onIdle = jest.fn();
        lifecycle.leavePromptTransform(onIdle);
        await idlePromise;
        expect(idleResolved).toBe(true);
        expect(onIdle).toHaveBeenCalledTimes(1);

        lifecycle.enterPromptTransform();
        const cancelResult = lifecycle.terminateForCancel();
        expect(cancelResult).toEqual({ wasActive: true });
        expect(lifecycle.getCancelRevision()).toBe(2);

        let disposeIdleResolved = false;
        const disposeWait = lifecycle.waitForPromptTransformIdle().then(() => { disposeIdleResolved = true; });
        lifecycle.dispose();
        await disposeWait;
        expect(disposeIdleResolved).toBe(true);
        expect(lifecycle.getInternalPromptTransformDepth()).toBe(0);
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(listenerStates[listenerStates.length - 1]).toBe(false);

        const lateIdleCallback = jest.fn();
        lifecycle.leavePromptTransform(lateIdleCallback);
        expect(lateIdleCallback).not.toHaveBeenCalled();
    });

    test('terminateForCancel resets GENERATING and POST_PROCESSING to IDLE and clears timers after request aborts', () => {
        jest.useFakeTimers();
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => 'chat-a',
        });

        const ctx = lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: ['a1'], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: 0,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });
        lifecycle.markGenerating();
        lifecycle.pushPreGenerationInterceptRuns([{ agentId: 'pre-1' }]);

        const orphanedCb = jest.fn();
        const controller = new AbortController();
        lifecycle.trackAgentRequestController(controller);
        lifecycle.enterPromptTransform();
        controller.signal.addEventListener('abort', () => {
            lifecycle.leavePromptTransform(() => lifecycle.scheduleDeferredFlush(0, orphanedCb));
        }, { once: true });

        lifecycle.terminateForCancel();

        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.isRunActive()).toBe(false);
        expect(lifecycle.getPendingGenerationSnapshot()).toBeNull();
        expect(lifecycle.takePreGenerationInterceptRuns()).toEqual([]);
        expect(lifecycle.endRun({ generationContext: ctx, currentChatId: 'chat-a' }))
            .toEqual({ accepted: false, outcome: 'stale-context' });

        jest.runAllTimers();
        expect(orphanedCb).not.toHaveBeenCalled();

        const ctx2 = lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: ['a1'], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: 0,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });
        lifecycle.endRun({ generationContext: ctx2, currentChatId: 'chat-a' });
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.POST_PROCESSING);

        lifecycle.terminateForCancel();
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.getPendingGenerationSnapshot()).toBeNull();
    });

    test('re-entrant endRun during abortAgentRequests does not reopen POST_PROCESSING or clear stopRequested', () => {
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => 'chat-a',
        });

        const armReentrantAbort = () => {
            const controller = new AbortController();
            lifecycle.trackAgentRequestController(controller);
            lifecycle.enterPromptTransform();
            controller.signal.addEventListener('abort', () => {
                lifecycle.leavePromptTransform();
                lifecycle.endRun({ currentChatId: 'chat-a' });
            }, { once: true });
        };

        const ctx1 = lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: ['a1'], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: 0,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });
        lifecycle.endRun({ generationContext: ctx1, currentChatId: 'chat-a' });
        armReentrantAbort();
        lifecycle.terminateForCancel();
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.isStopRequested()).toBe(true);
        expect(lifecycle.getPendingGenerationSnapshot()).toBeNull();

        const ctx2 = lifecycle.beginRun({
            generationType: 'normal',
            chatId: 'chat-a',
            activationSnapshot: { generationType: 'normal', activeAgentIds: ['a1'], chatId: 'chat-a' },
            chatLength: 1,
            lastAssistantIndex: 0,
            lastAssistantMessage: null,
            lastAssistantRevision: '',
        });
        armReentrantAbort();
        expect(lifecycle.terminateForStop({ generationContext: ctx2, currentChatId: 'chat-a' })).toBe(true);
        expect(lifecycle.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(lifecycle.isStopRequested()).toBe(true);
        expect(lifecycle.getPendingGenerationSnapshot()).toBeNull();

        const fresh = createGenerationLifecycle({ getCurrentChatId: () => 'chat-a' });
        const freshController = new AbortController();
        fresh.trackAgentRequestController(freshController);
        fresh.enterPromptTransform();
        freshController.signal.addEventListener('abort', () => {
            fresh.leavePromptTransform();
            fresh.endRun({ currentChatId: 'chat-a' });
        }, { once: true });
        fresh.terminateForChatChange('chat-b');
        expect(fresh.getState()).toBe(GENERATION_LIFECYCLE_STATE.IDLE);
        expect(fresh.isInvalidatedByChatChange()).toBe(true);
    });

    test('waitForPromptTransformIdle waits for active Pathfinder retrieval controllers to untrack or abort', async () => {
        const lifecycle = createGenerationLifecycle({
            getCurrentChatId: () => 'chat-a',
        });

        const controllerA = new AbortController();
        lifecycle.trackPathfinderRetrievalController(controllerA);
        expect(lifecycle.getInternalPromptTransformDepth()).toBe(0);
        expect(lifecycle.isPromptTransformOrRetrievalActive()).toBe(true);

        let resolvedOnUntrack = false;
        const waitUntrack = lifecycle.waitForPromptTransformIdle().then(() => { resolvedOnUntrack = true; });
        await Promise.resolve();
        expect(resolvedOnUntrack).toBe(false);

        lifecycle.untrackPathfinderRetrievalController(controllerA);
        await waitUntrack;
        expect(resolvedOnUntrack).toBe(true);

        const controllerB = new AbortController();
        lifecycle.trackPathfinderRetrievalController(controllerB);
        let resolvedOnAbort = false;
        const waitAbort = lifecycle.waitForPromptTransformIdle().then(() => { resolvedOnAbort = true; });
        await Promise.resolve();
        expect(resolvedOnAbort).toBe(false);

        lifecycle.abortPathfinderRetrieval('cancelled');
        await waitAbort;
        expect(resolvedOnAbort).toBe(true);
    });

    test('createMessageRefreshScheduler merges deferBackup on same target and isolates different targets at same index', async () => {
        jest.useFakeTimers();
        const msgA = { mes: 'chat-a' };
        const msgB = { mes: 'chat-b' };
        let liveMsg = msgA;
        const refresh = jest.fn(async () => {});
        const scheduler = createMessageRefreshScheduler({
            getMessage: () => liveMsg,
            refresh,
        });

        scheduler.schedule(0, msgA, { deferBackup: false, skipReloadFallback: false });
        scheduler.schedule(0, msgA, { deferBackup: true, skipReloadFallback: true });
        jest.runAllTimers();
        await Promise.resolve();
        expect(refresh).toHaveBeenCalledWith(0, msgA, { deferBackup: false, skipReloadFallback: false });

        refresh.mockClear();
        scheduler.schedule(0, msgA, { deferBackup: false, skipReloadFallback: false });
        liveMsg = msgB;
        scheduler.schedule(0, msgB, { deferBackup: true, skipReloadFallback: true });
        jest.runAllTimers();
        await Promise.resolve();
        expect(refresh).toHaveBeenCalledWith(0, msgB, { deferBackup: true, skipReloadFallback: true });
    });
});
