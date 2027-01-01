import { StatedError } from './sillybunny-request-errors.js';

/** The attribute of the document element that says where the API connection stands. A stylesheet reads it, so no panel has to listen. */
export const CONNECTION_ATTRIBUTE = 'data-sb-connection';

const DEFAULT_IDLE_TIMEOUT_MS = 5000;

const CONNECTION_STATES = Object.freeze({
    connecting: 'connecting',
    offline: 'offline',
    online: 'online',
});

/**
 * `online_status` is `no_connection` from the start of every boot until the saved connection answers, so the status alone
 * cannot tell a user who is offline from one whose check has not finished.
 * @param {object} input
 * @param {string | undefined} input.status The `online_status` of the app, or `undefined` before the app has set one.
 * @param {boolean} input.pending Whether a status check is in flight.
 * @returns {string | null} One of {@link CONNECTION_STATES}, or `null` while nothing is known.
 */
export function getConnectionState({ status, pending }) {
    if (pending) {
        return CONNECTION_STATES.connecting;
    }
    if (status === undefined) {
        return null;
    }
    return status === 'no_connection' ? CONNECTION_STATES.offline : CONNECTION_STATES.online;
}

/**
 * @typedef {object} ConnectionGuard Makes a connection ready before each of its status checks
 * @property {() => Promise<boolean> | null} prepare Null when the connection is ready. Else whether it became ready.
 * @property {() => void} cancelRunning Cancels the check that runs, because it describes the connection before the change
 * @property {(ready: boolean) => void} finish Starts the check that is due, or ends its loading state when the connection is not ready
 */

/**
 * @param {() => HTMLElement} [getRoot] Read when a value is set, so this module needs no document when it loads.
 */
export function createConnectionReflection(getRoot = () => document.documentElement) {
    /** @type {string | undefined} */
    let status;
    let pending = false;
    /** @type {Set<{ cancelRunning: () => void }>} */
    const holds = new Set();
    let due = false;
    /** @type {Set<(finished: boolean) => void>} */
    const idleWaiters = new Set();
    /** @type {ConnectionGuard | null} */
    let guard = null;
    /** @type {Promise<boolean> | null} */
    let preparing = null;

    function notifyIdleWaiters() {
        if (pending || idleWaiters.size === 0) {
            return;
        }
        for (const resolve of [...idleWaiters]) {
            idleWaiters.delete(resolve);
            resolve(true);
        }
    }

    function reflect() {
        const root = getRoot();
        // A held check starts soon, so a held connection does not read as offline.
        const state = getConnectionState({ status, pending: pending || due });
        if (state === null) {
            if (root.hasAttribute(CONNECTION_ATTRIBUTE)) {
                root.removeAttribute(CONNECTION_ATTRIBUTE);
            }
        } else if (root.getAttribute(CONNECTION_ATTRIBUTE) !== state) {
            root.setAttribute(CONNECTION_ATTRIBUTE, state);
        }
    }

    const reflection = {
        /** @param {string | undefined} value The `online_status` of the app. Call it on every set, not only on a change. */
        setStatus(value) {
            status = value;
            reflect();
        },
        /** @param {boolean} value Whether a status check is in flight. */
        setPending(value) {
            pending = Boolean(value);
            reflect();
            notifyIdleWaiters();
        },
        /** @returns {boolean} Whether a status check is currently in flight. */
        isPending() {
            return pending;
        },
        /**
         * Holds back status checks until the returned function is called. A check that asks to start meanwhile becomes due.
         * @param {() => void} cancelRunning Cancels the check that runs. Called for each check that becomes due, because the running
         * one describes the old connection, and its follow-up requests would take the new server URL or key.
         * @returns {() => boolean} Ends the hold. `true` when no other hold is open and a check is due, which the caller then starts.
         */
        hold(cancelRunning) {
            const hold = { cancelRunning };
            holds.add(hold);
            return () => {
                holds.delete(hold);
                if (holds.size > 0 || !due) {
                    return false;
                }
                due = false;
                reflect();
                return true;
            };
        },
        /**
         * Asks to start a status check.
         * @returns {boolean} `true` while a hold is open: the check is due, and it must not start now.
         */
        defer() {
            reflection.prepare();
            if (holds.size === 0) {
                return false;
            }
            due = true;
            reflect();
            holds.forEach(hold => hold.cancelRunning());
            return true;
        },
        /** @returns {boolean} Whether a status check waits for the end of a hold. One that waits for the guard starts by itself. */
        isDue() {
            return due && !preparing;
        },
        /** @param {ConnectionGuard} value */
        setGuard(value) {
            guard = value;
        },
        /**
         * Lets the guard make the connection ready, and holds the status checks meanwhile. Each check asks for it. Call it when the server
         * changed and no check follows, and before a request that is no check. Nothing runs during another hold, because its owner sets the
         * server and the key together.
         * @returns {Promise<boolean> | null} Null when the connection is ready. Else whether it became ready.
         */
        prepare() {
            const task = holds.size === 0 ? guard?.prepare() : null;
            if (!task) {
                return preparing;
            }
            const release = reflection.hold(guard.cancelRunning);
            if (pending) {
                reflection.defer();
            }
            preparing = task.catch(error => {
                console.error('[SillyBunny] The connection is not checked, because it could not be made ready.', error);
                return false;
            }).then(ready => {
                preparing = null;
                if (release()) {
                    guard.finish(ready);
                }
                // The server can have changed again during the hold.
                return ready && (reflection.prepare() ?? true);
            });
            return preparing;
        },
        /** @returns {Promise<boolean> | null} The preparation that runs, null when none does. It starts none. */
        getPreparing() {
            return preparing;
        },
        /**
         * Resolves once no status check is in flight, when `signal` aborts, or after `timeoutMs`.
         * A `timeoutMs` that is not a finite positive number means the default, so a bad value never waits without a limit.
         * @param {{ timeoutMs?: number, signal?: AbortSignal | null }} [options]
         * @returns {Promise<boolean>} `true` when no check is in flight (now or once it ended), `false` when the wait timed out or was aborted.
         */
        waitForIdle({ timeoutMs = DEFAULT_IDLE_TIMEOUT_MS, signal = null } = {}) {
            if (!pending) {
                return Promise.resolve(true);
            }
            if (signal?.aborted) {
                return Promise.resolve(false);
            }
            const limitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_IDLE_TIMEOUT_MS;

            return new Promise(resolve => {
                let timer = null;
                const settle = (/** @type {boolean} */ finished) => {
                    idleWaiters.delete(settle);
                    if (timer !== null) {
                        clearTimeout(timer);
                        timer = null;
                    }
                    signal?.removeEventListener('abort', giveUp);
                    resolve(finished);
                };
                const giveUp = () => settle(false);

                idleWaiters.add(settle);
                signal?.addEventListener('abort', giveUp, { once: true });
                timer = setTimeout(giveUp, limitMs);
            });
        },
    };
    return reflection;
}

const reflection = createConnectionReflection();

export const setConnectionStatus = reflection.setStatus;
export const setStatusCheckPending = reflection.setPending;
export const isStatusCheckPending = reflection.isPending;
export const waitForPendingStatusCheck = reflection.waitForIdle;
// The server adds its active key to a status check when the check arrives. Code that changes the server URL and the active key in
// separate steps holds the checks, because a check between the steps sends the key of one server to the other.
export const holdStatusChecks = reflection.hold;
export const deferStatusCheck = reflection.defer;
export const isStatusCheckDue = reflection.isDue;
export const guardConnection = reflection.setGuard;
export const prepareConnection = reflection.prepare;

/**
 * Waits until the server of the connection has its own key. A request that is no status check calls it before it reads the server URL, because
 * SillyBunny's server adds the active key when the request arrives. Rejects when the change of the key failed.
 */
export async function waitForServerKey() {
    if (await prepareConnection() === false) {
        throw new StatedError('This server\'s API key could not be selected');
    }
}

/**
 * Waits for a change of the key that runs, and starts none. Code that only compares the connection calls it, because it also runs while the
 * user is still typing the address.
 */
export async function waitForKeyChange() {
    await reflection.getPreparing();
}
