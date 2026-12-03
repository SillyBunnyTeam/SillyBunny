/** The attribute of the document element that says where the API connection stands. A stylesheet reads it, so no panel has to listen. */
export const CONNECTION_ATTRIBUTE = 'data-sb-connection';

const DEFAULT_IDLE_TIMEOUT_MS = 5000;

export const CONNECTION_STATES = Object.freeze({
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
 * @param {() => HTMLElement} [getRoot] Read when a value is set, so this module needs no document when it loads.
 */
export function createConnectionReflection(getRoot = () => document.documentElement) {
    /** @type {string | undefined} */
    let status;
    let pending = false;
    /** @type {Set<(finished: boolean) => void>} */
    const idleWaiters = new Set();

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
        const state = getConnectionState({ status, pending });
        if (state === null) {
            if (root.hasAttribute(CONNECTION_ATTRIBUTE)) {
                root.removeAttribute(CONNECTION_ATTRIBUTE);
            }
        } else if (root.getAttribute(CONNECTION_ATTRIBUTE) !== state) {
            root.setAttribute(CONNECTION_ATTRIBUTE, state);
        }
    }

    return {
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
}

const reflection = createConnectionReflection();

export const setConnectionStatus = reflection.setStatus;
export const setStatusCheckPending = reflection.setPending;
export const isStatusCheckPending = reflection.isPending;
export const waitForPendingStatusCheck = reflection.waitForIdle;
