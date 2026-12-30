import { importOrReport } from './deferred-module.js';
const INVALID_CSRF_TOKEN_TEXT = 'Invalid CSRF token';

/** The account that this page was loaded for. Its handle is null on a server that names none. Undefined until the first token. */
let pageAccount;

/**
 * Decides whether this page may use a token. The tabs of a browser share one session, so the answer can be about another
 * account, and a page writes only to the account that it was loaded for.
 * @param {{ handle?: string, created?: number }} answer The answer of `/csrf-token`, which names the account that is signed in. A new
 *     account can have the handle of a deleted one, and only the time tells them apart.
 * @returns {boolean} False when that is not the account of the first answer
 */
export function isTokenForThisPage({ handle = null, created }) {
    if (!pageAccount) {
        pageAccount = { handle, created };
        tellServerRun();
    }
    return handle === pageAccount.handle && (created ?? pageAccount.created) === (pageAccount.created ?? created);
}

/** The handle of the account that this page was loaded for, or an empty text. */
export const getPageHandle = () => pageAccount?.handle ?? '';

/** The start of the server that answers this page, which each start of a server names anew. */
let serverRun = '';
/** @type {(page: { handle: string, created?: number, run: string }) => void} */
let followRun = () => {};

function tellServerRun() {
    if (serverRun && pageAccount?.handle) {
        followRun({ ...pageAccount, run: serverRun });
    }
}

/** @param {typeof followRun} follow Runs once the account of this page and the start of the server are known, and when the server was started again. */
export function followServerRun(follow) {
    followRun = follow;
    tellServerRun();
}

/** @param {string|null|undefined} run What an answer says of the start of the server */
export function noteServerRun(run) {
    if (run && run !== serverRun) {
        serverRun = run;
        tellServerRun();
    }
}

const SIGN_IN_CHANNEL = 'sillybunny-sign-in';

/** Tells the other tabs of this browser that an account has signed in. */
export function announceSignIn() {
    const channel = new BroadcastChannel(SIGN_IN_CHANNEL);
    channel.postMessage(null);
    channel.close();
}

/**
 * @param {() => void} onSignIn Runs for each sign-in in another tab
 * @returns {() => void} Stops listening
 */
export function followSignIns(onSignIn) {
    const channel = new BroadcastChannel(SIGN_IN_CHANNEL);
    channel.addEventListener('message', onSignIn);
    return () => channel.close();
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

/** What this page holds because the server refuses it until the account signs in again. @type {Set<unknown>} */
const heldSaves = new Set();
export const holdSave = what => void heldSaves.add(what);
export const releaseSave = what => void heldSaves.delete(what);
export const hasHeldSaves = () => heldSaves.size > 0;
/** The user has given them up. */
export const giveUpHeldSaves = () => heldSaves.clear();

/**
 * Whether the server refused a request because of the account of this page: nobody is signed in, or the token is not the one of the
 * session. A refusal of what the request holds has neither mark.
 * @param {Response} response
 * @returns {Promise<boolean>}
 */
export async function isAccountRefusal(response) {
    return response?.status === 403 && (Boolean(response.headers?.get?.('X-Signed-Out')) || await isInvalidCsrfTokenResponse(response));
}

/** The token that a request had. A request that was compressed has a `Headers` object. @param {RequestInit} [request] */
const getSentToken = request => (request ? new Headers(request.headers).get('X-CSRF-Token') ?? undefined : undefined);

/** The saves that have no answer yet, the oldest first. @type {object[]} */
const openSaves = [];
/** @type {(() => void)[]} */
const onSaveOver = [];

function endSave(save) {
    openSaves.splice(openSaves.indexOf(save), 1);
    releaseSave(save);
    onSaveOver.splice(0).forEach(resolve => resolve());
}

/** Waits for as long as an older save is such a one. A new save waits for one that is held, and a repeated one for each. */
async function waitForOlder(save, blocks) {
    while (openSaves.slice(0, openSaves.indexOf(save)).some(blocks)) {
        await new Promise(resolve => onSaveOver.push(resolve));
    }
}

/** How often a save goes out again at once with a new token. A server that refuses those too will not take the next one. */
const MAX_RENEWALS = 3;

/**
 * Sends a save. When the server refuses it because of the account of this page, the save waits as on a slow connection until that
 * account has signed in again, and is then sent with the new token. Its caller sees neither the refusal nor the wait, so nothing
 * that the user changed meanwhile is lost. A refusal with another cause comes back. Two saves can be of the same thing, so one that
 * waited goes out after the older ones have arrived, and before the newer ones.
 * @param {string} resource
 * @param {() => RequestInit|Promise<RequestInit>} buildInit Builds the request for each attempt, with `getRequestHeaders()`
 * @param {{ isRead?: boolean }} [options] A read waits too, but leaving the page loses nothing with it.
 * @returns {Promise<Response>}
 */
export async function fetchSave(resource, buildInit, { isRead = false } = {}) {
    const save = {};
    const isHeld = other => heldSaves.has(other);
    if (!isRead) {
        openSaves.push(save);
        if (openSaves.some(isHeld)) {
            holdSave(save);
            await waitForOlder(save, isHeld);
        }
    }
    try {
        for (let renewals = 0; ;) {
            const built = buildInit();
            // A request that is ready goes out in this tick, because a page that is closing gets no later one.
            const init = built instanceof Promise ? await built : built;
            const response = await fetch(resource, init);
            if (response.status !== 403) {
                return response;
            }
            if (!isRead) holdSave(save);
            const signedOut = await importOrReport(import('./sillybunny-signed-out.js'), 'the sign-in check');
            const outcome = await signedOut?.canSendAgain(getSentToken(init));
            if (!outcome || (outcome === 'renewed' && ++renewals > MAX_RENEWALS)) {
                return response;
            }
            if (!isRead) await waitForOlder(save, () => true);
        }
    } finally {
        if (!isRead) endSave(save);
    }
}
