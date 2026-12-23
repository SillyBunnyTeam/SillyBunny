export const GENERATION_LIFECYCLE_UI_STATE = Object.freeze({
    IDLE: 'idle',
    GENERATING: 'generating',
});

export const GENERATION_LIFECYCLE_ABORT_REASON = 'Clicked stop button';

const HELD_SEND_CHECK_MS = 20;
// A press must not go out long after it was made.
const HELD_SEND_LIMIT_MS = 60_000;

const OUTPUT_INTERCEPT_EXCLUDED_TYPES = new Set(['quiet', 'impersonate', 'first_message']);

function normalizeGenerationType(type) {
    const normalizedType = String(type ?? '').trim();
    return normalizedType || null;
}

/**
 * Resolves generation UI lock state for send controls.
 * @param {object} options Options.
 * @param {boolean} [options.isGenerating=false] Whether generation controls should lock.
 * @param {boolean} [options.markBodyGenerating=isGenerating] Whether to mark the document as actively generating.
 * @returns {{state: string, shouldShowStopButton: boolean, shouldHideSwipeButtons: boolean, bodyGeneratingValue: string|null}}
 */
export function resolveGenerationUiLockState({
    isGenerating = false,
    markBodyGenerating = isGenerating,
} = {}) {
    if (!isGenerating) {
        return {
            state: GENERATION_LIFECYCLE_UI_STATE.IDLE,
            shouldShowStopButton: false,
            shouldHideSwipeButtons: false,
            bodyGeneratingValue: null,
        };
    }

    return {
        state: GENERATION_LIFECYCLE_UI_STATE.GENERATING,
        shouldShowStopButton: true,
        shouldHideSwipeButtons: true,
        bodyGeneratingValue: markBodyGenerating ? 'true' : null,
    };
}

/**
 * Resolves whether a generation unblock request may clear UI state.
 * @param {object} options Options.
 * @param {string|null} [options.type=null] Generation type being unblocked.
 * @param {boolean} [options.hasStreamingProcessor=false] Whether a stream exists.
 * @param {boolean} [options.isStreamingFinished=false] Whether that stream is finished.
 * @param {boolean} [options.forceUnblock=false] Whether to bypass stream-wait guards.
 * @returns {{shouldUnblock: boolean, shouldActivateSendButtons: boolean, shouldResetProgress: boolean, shouldFlushEphemeralState: boolean}}
 */
export function resolveGenerationUnblockState({
    type = null,
    hasStreamingProcessor = false,
    isStreamingFinished = false,
    forceUnblock = false,
} = {}) {
    const generationType = normalizeGenerationType(type);
    const shouldWaitForQuietStream = !forceUnblock
        && generationType === 'quiet'
        && Boolean(hasStreamingProcessor)
        && !isStreamingFinished;

    if (shouldWaitForQuietStream) {
        return {
            shouldUnblock: false,
            shouldActivateSendButtons: false,
            shouldResetProgress: false,
            shouldFlushEphemeralState: false,
        };
    }

    return {
        shouldUnblock: true,
        shouldActivateSendButtons: true,
        shouldResetProgress: true,
        shouldFlushEphemeralState: true,
    };
}

/**
 * Resolves how a stop-generation request should interact with active request state.
 * @param {object} options Options.
 * @param {boolean} [options.isSendPressed=false] Whether normal generation is active.
 * @param {boolean} [options.isGroupGenerating=false] Whether group generation is active.
 * @param {boolean} [options.hasStreamingProcessor=false] Whether streaming is active.
 * @param {string|null} [options.streamingType=null] Current streaming generation type.
 * @returns {{shouldStop: boolean, shouldStopStreaming: boolean, shouldAbortRequest: boolean, shouldEmitStopped: boolean, shouldClearStreamingProcessor: boolean, unblockType: string|null, abortReason: string}}
 */
export function resolveStopGenerationState({
    isSendPressed = false,
    isGroupGenerating = false,
    hasStreamingProcessor = false,
    streamingType = null,
} = {}) {
    const shouldAbortRequest = Boolean(isSendPressed || isGroupGenerating || hasStreamingProcessor);
    const shouldStopStreaming = Boolean(hasStreamingProcessor);
    const shouldStop = shouldAbortRequest || shouldStopStreaming;

    return {
        shouldStop,
        shouldStopStreaming,
        shouldAbortRequest,
        shouldEmitStopped: shouldStop,
        shouldClearStreamingProcessor: shouldStop,
        unblockType: shouldStop ? normalizeGenerationType(streamingType) : null,
        abortReason: GENERATION_LIFECYCLE_ABORT_REASON,
    };
}

/**
 * Resolves whether main generation output must be buffered before display/storage.
 * @param {object} options Options.
 * @param {string|null} [options.type=null] Generation type.
 * @param {boolean} [options.isStreaming=false] Whether the main model response is streaming.
 * @param {boolean} [options.hasPostMainInterceptors=false] Whether any post-main intercept agents are active.
 * @returns {{canInterceptMainOutput: boolean, shouldBuffer: boolean}}
 */
export function resolveGenerationOutputBufferState({
    type = null,
    isStreaming = false,
    hasPostMainInterceptors = false,
} = {}) {
    const generationType = normalizeGenerationType(type);
    const canInterceptMainOutput = !OUTPUT_INTERCEPT_EXCLUDED_TYPES.has(generationType);

    return {
        canInterceptMainOutput,
        shouldBuffer: Boolean(canInterceptMainOutput && isStreaming && hasPostMainInterceptors),
    };
}

/**
 * Keeps a press on Send that comes when Send shows again but the app has not ended the last swipe or group round.
 * @param {object} deps Dependencies.
 * @param {() => boolean} deps.isReplying Whether a reply is being written.
 * @param {() => string} deps.getDraft Reads what the press would send, as text that can be compared.
 * @param {() => (() => boolean)} deps.watchChat Starts a watch that tells whether another chat has started to load since.
 * @returns {{ waitUntil: (isReady: () => boolean) => Promise<boolean>, drop: () => void }} `waitUntil` resolves to whether the
 *   press may go out: not when an earlier press waits, a new reply starts, the draft or the chat changes, or a minute passes.
 *   `drop` gives up the press that waits.
 */
export function createHeldSend({ isReplying, getDraft, watchChat }) {
    let heldPress = null;

    async function waitUntil(isReady) {
        if (heldPress || isReplying()) {
            return false;
        }

        const press = { draft: getDraft(), isChatOutdated: watchChat(), deadline: Date.now() + HELD_SEND_LIMIT_MS };
        heldPress = press;
        const isValid = () => heldPress === press && !isReplying() && !press.isChatOutdated() && getDraft() === press.draft && Date.now() < press.deadline;

        while (isValid() && !isReady()) {
            await new Promise(resolve => setTimeout(resolve, HELD_SEND_CHECK_MS));
        }

        const mayGoOut = isValid();
        if (heldPress === press) {
            heldPress = null;
        }
        return mayGoOut;
    }

    return { waitUntil, drop: () => { heldPress = null; } };
}

/**
 * Creates the compatibility-facing generation lifecycle seam.
 * Runtime call sites should depend on this shape instead of individual helpers.
 * @returns {object}
 */
export function createGenerationLifecycle() {
    return {
        ui: {
            state: GENERATION_LIFECYCLE_UI_STATE,
            resolveLockState: resolveGenerationUiLockState,
            resolveUnblockState: resolveGenerationUnblockState,
        },
        stop: {
            abortReason: GENERATION_LIFECYCLE_ABORT_REASON,
            resolveState: resolveStopGenerationState,
        },
        output: {
            resolveBufferState: resolveGenerationOutputBufferState,
        },
    };
}
