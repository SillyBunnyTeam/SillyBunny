/** What the app aborts a request with when the user presses Stop, in the request itself or in `generateRaw()`. */
const STOP_REASONS = ['Clicked stop button', 'Cancelled by stop event'];

/**
 * Whether a request ended because the user stopped it or because its chat was left. A request that failed with a word such as
 * "aborted" in the text of its error did not, so use this where the user has to hear of a failure.
 */
export function isStopError(error) {
    return error?.name === 'AbortError' || STOP_REASONS.includes(String(error?.message ?? error ?? ''));
}

export function isAbortLikeError(error, signal = null) {
    return Boolean(
        signal?.aborted ||
        isStopError(error) ||
        /abort|cancel/i.test(String(error?.message ?? error ?? '')),
    );
}
