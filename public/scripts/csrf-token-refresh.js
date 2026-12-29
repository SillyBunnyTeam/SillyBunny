import { importOrReport } from './deferred-module.js';
const INVALID_CSRF_TOKEN_TEXT = 'Invalid CSRF token';

/** The account that this page was loaded for, or null on a server that names none. Undefined until the first token. */
let pageAccount;

/**
 * Decides whether this page may use a token. The tabs of a browser share one session, so after another account signed in, its
 * token would let this page write its chats and settings into that account.
 * @param {{ handle?: string }} answer The answer of `/csrf-token`, which names the account that is signed in
 * @returns {boolean} False when that is not the account of the first answer
 */
export function isTokenForThisPage({ handle = null }) {
    if (pageAccount === undefined) {
        pageAccount = handle;
    }
    return handle === pageAccount;
}

/**
 * Checks whether a response is the server's stale-CSRF rejection.
 * @param {Response} response Fetch response to inspect
 * @returns {Promise<boolean>} True when the response is an invalid-CSRF 403.
 */
export async function isInvalidCsrfTokenResponse(response) {
    if (response?.status !== 403 || typeof response.clone !== 'function') {
        return false;
    }

    try {
        const text = await response.clone().text();
        return text.includes(INVALID_CSRF_TOKEN_TEXT);
    } catch {
        return false;
    }
}

/**
 * Fetches once, refreshes a stale CSRF token, then retries the request once.
 * @param {string|URL|Request} resource Fetch resource
 * @param {() => RequestInit|Promise<RequestInit>} buildInit Builds fresh request init for each attempt
 * @param {object} options Retry options
 * @param {() => Promise<unknown>} options.refreshCsrfToken Function that refreshes the CSRF token, or gives null when this page may not have one
 * @param {typeof fetch} [options.fetchFn=fetch] Fetch implementation
 * @returns {Promise<Response>} Fetch response
 */
export async function fetchWithCsrfRetry(resource, buildInit, { refreshCsrfToken, fetchFn = fetch } = {}) {
    const response = await fetchFn(resource, await buildInit());

    if (!await isInvalidCsrfTokenResponse(response) || typeof refreshCsrfToken !== 'function') {
        return response;
    }

    if (await refreshCsrfToken() === null) {
        return response;
    }
    return fetchFn(resource, await buildInit());
}

const canSendAgain = async token => (await importOrReport(import('./sillybunny-signed-out.js'), 'the sign-in check'))?.canSendAgain(token);

/**
 * Sends a save. When the server refuses it because of the account of this page, the save waits as on a slow connection until that
 * account has signed in again, and is then sent with the new token. Its caller sees neither the refusal nor the wait, so nothing
 * that the user changed meanwhile is lost. A refusal with another cause comes back.
 * @param {string} resource
 * @param {() => RequestInit|Promise<RequestInit>} buildInit Builds the request for each attempt, with `getRequestHeaders()`
 * @returns {Promise<Response>}
 */
export async function fetchSave(resource, buildInit) {
    for (;;) {
        const built = buildInit();
        // A request that is ready goes out in this tick, because a page that is closing gets no later one.
        const init = built instanceof Promise ? await built : built;
        const response = await fetch(resource, init);
        if (response.status !== 403 || !await canSendAgain(init.headers['X-CSRF-Token'])) {
            return response;
        }
    }
}
