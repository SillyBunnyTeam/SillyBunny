/**
 * How long a pooled outbound socket may sit idle before this process closes it.
 * Node.js and Apache servers close an idle connection after 5 s by default. The client has to give up first, because
 * a request that reuses a socket just after the peer closed it fails with ECONNRESET, and a chat completion is not retried.
 */
export const KEEP_ALIVE_IDLE_TIMEOUT_MS = 4000;

/** TCP keep-alive probe initial delay in milliseconds for pooled outbound sockets. */
export const KEEP_ALIVE_MSECS = 15_000;

/** Maximum concurrent pooled sockets per origin when outbound keep-alive is enabled. */
export const KEEP_ALIVE_MAX_SOCKETS = 64;

/** @type {WeakSet<object>} */
const idleTimeoutWrappedAgents = new WeakSet();

/** @type {WeakSet<object>} */
const queueDrainWrappedAgents = new WeakSet();

/** @type {WeakSet<object>} */
const requestTargetRefreshedAgents = new WeakSet();

/** @type {WeakMap<object, { replacedAgents: WeakMap<object, object>, idleTimeoutMs: number, poolingEnabled: boolean }>} */
const proxyAgentConfigState = new WeakMap();

/**
 * Builds the options of an outbound HTTP or HTTPS agent that keeps sockets alive only when the user asked for it.
 * Leaves `maxSockets` uncapped and omits idle timers when keep-alive is off so non-pooled requests keep upstream concurrency.
 * @param {boolean} enableKeepAlive The `enableKeepAlive` setting, from the command line or `config.yaml`.
 * @param {number} [idleTimeoutMs] Idle time in milliseconds after which a free socket is closed by this process.
 * @returns {{ keepAlive: boolean, keepAliveMsecs?: number, maxSockets?: number, timeout?: number }} Agent options.
 */
export function getKeepAliveAgentOptions(enableKeepAlive, idleTimeoutMs = KEEP_ALIVE_IDLE_TIMEOUT_MS) {
    if (!enableKeepAlive) {
        return { keepAlive: false };
    }
    return {
        keepAlive: true,
        keepAliveMsecs: KEEP_ALIVE_MSECS,
        maxSockets: KEEP_ALIVE_MAX_SOCKETS,
        timeout: idleTimeoutMs,
    };
}

/**
 * Dispatches one queued request from `agent.requests` after a failed `agent-base` `connect()` freed a socket slot.
 * Leaves requests whose `createSocket()` is already in flight untouched so `removeSocket()` does not double-dispatch them.
 * @param {any} agent Agent-base instance.
 * @param {string | null} preferredName Pool key computed synchronously before the failed `createSocket()` ran.
 * @param {any} failedReq Request whose socket creation failed.
 * @param {WeakMap<object, any[]>} queuedRequestArgs Saved normalized `addRequest` argument lists keyed by request.
 * @param {WeakMap<object, number>} inFlightRequests Active `createSocket()` reference counts keyed by request.
 */
function drainNextQueuedRequest(agent, preferredName, failedReq, queuedRequestArgs, inFlightRequests) {
    const requests = agent.requests;
    if (!requests) {
        return;
    }

    const candidateKeys = [];
    if (preferredName && requests[preferredName]) {
        candidateKeys.push(preferredName);
    }
    for (const key of Object.keys(requests)) {
        if (key !== preferredName) {
            candidateKeys.push(key);
        }
    }

    for (const key of candidateKeys) {
        const queue = requests[key];
        if (!Array.isArray(queue) || queue.length === 0) {
            delete requests[key];
            continue;
        }

        // Scrub failed or dead entries first (removeSocket() peeks requests[name][0] without shifting it),
        // while keeping entries whose createSocket() is already in flight so removeSocket()'s free event still matches them.
        for (let i = 0; i < queue.length;) {
            const entry = queue[i];
            if (entry === failedReq || entry?.destroyed || entry?.errored || entry?.aborted || entry?.socket) {
                queue.splice(i, 1);
                continue;
            }
            i++;
        }
        if (queue.length === 0) {
            delete requests[key];
            continue;
        }

        for (let i = 0; i < queue.length; i++) {
            const candidate = queue[i];
            if ((inFlightRequests.get(candidate) || 0) > 0) {
                continue;
            }
            const savedArgs = candidate ? queuedRequestArgs.get(candidate) : undefined;
            if (!savedArgs) {
                continue;
            }

            const activeLen = agent.sockets?.[key]?.length || 0;
            const freeList = agent.freeSockets?.[key];
            const liveFreeLen = Array.isArray(freeList) ? freeList.filter(s => s && !s.destroyed).length : 0;
            const hasCapacity = liveFreeLen > 0
                || (activeLen + liveFreeLen < agent.maxSockets && agent.totalSocketCount < agent.maxTotalSockets);
            if (!hasCapacity) {
                break;
            }

            queue.splice(i, 1);
            if (queue.length === 0) {
                delete requests[key];
            }
            try {
                agent.addRequest(candidate, ...savedArgs);
                return;
            } catch (addErr) {
                // Report synchronous addRequest failures onto the request instead of throwing an unhandled rejection
                // out of agent-base's Promise callback, and keep draining the remaining queue.
                if (typeof candidate.onSocket === 'function') {
                    candidate.onSocket(null, addErr);
                }
                i--;
            }
        }
    }
}

/**
 * Wraps an `agent-base` agent so failed `connect()` calls drain queued requests in `this.requests`.
 * `agent-base` decrements its placeholder socket count on connect rejection without waking requests
 * queued behind a finite `maxSockets` cap, which otherwise leaves those requests hung indefinitely.
 * Captures `secureEndpoint` synchronously in `addRequest()` because replaying off the `node:https`
 * call stack causes `agent-base`'s stack-trace fallback to misclassify HTTPS requests as plaintext.
 * @param {any} agent Agent instance to guard.
 * @returns {any} The same agent instance.
 */
export function attachAgentBaseQueueDrain(agent) {
    if (!agent || queueDrainWrappedAgents.has(agent)) {
        return agent;
    }
    // Only agent-base subclasses expose decrementSockets(); native http.Agent already drains requests on connect errors.
    if (typeof agent.addRequest !== 'function' || typeof agent.createSocket !== 'function' || typeof agent.decrementSockets !== 'function') {
        return agent;
    }
    queueDrainWrappedAgents.add(agent);

    /** @type {WeakMap<object, any[]>} */
    const queuedRequestArgs = new WeakMap();
    /** @type {WeakMap<object, number>} */
    const inFlightRequests = new WeakMap();
    const originalAddRequest = agent.addRequest;
    const originalCreateSocket = agent.createSocket;

    agent.addRequest = function addRequestWithQueueTracking(req, ...args) {
        let normalizedArgs = args;
        if (typeof this.isSecureEndpoint === 'function') {
            if (typeof args[0] === 'string') {
                normalizedArgs = [{
                    host: args[0],
                    port: args[1],
                    localAddress: args[2],
                    secureEndpoint: this.isSecureEndpoint(),
                }];
            } else if (args[0] && typeof args[0] === 'object' && typeof args[0].secureEndpoint !== 'boolean') {
                normalizedArgs = [{ ...args[0], secureEndpoint: this.isSecureEndpoint(args[0]) }, ...args.slice(1)];
            }
        }
        if (req && typeof req === 'object') {
            queuedRequestArgs.set(req, normalizedArgs);
        }
        return originalAddRequest.call(this, req, ...normalizedArgs);
    };

    agent.createSocket = function createSocketWithErrorDrain(req, options, cb) {
        // Compute pool key synchronously while node:https is still on the stack if options omit secureEndpoint.
        const preferredName = typeof this.getName === 'function' && options ? this.getName(options) : null;
        let finished = false;
        const markFinished = () => {
            if (finished) {
                return;
            }
            finished = true;
            if (req && typeof req === 'object') {
                const remaining = (inFlightRequests.get(req) || 0) - 1;
                if (remaining > 0) {
                    inFlightRequests.set(req, remaining);
                } else {
                    inFlightRequests.delete(req);
                }
            }
        };

        if (req && typeof req === 'object') {
            inFlightRequests.set(req, (inFlightRequests.get(req) || 0) + 1);
        }

        const wrappedCb = (err, socket) => {
            markFinished();
            try {
                cb(err, socket);
            } finally {
                if (err) {
                    drainNextQueuedRequest(this, preferredName, req, queuedRequestArgs, inFlightRequests);
                }
            }
        };

        try {
            return originalCreateSocket.call(this, req, options, wrappedCb);
        } catch (err) {
            markFinished();
            throw err;
        }
    };

    return agent;
}

/**
 * Wraps a pooled agent so `idleTimeoutMs` applies only while a socket is idle in `freeSockets`.
 * Injecting `timeout` solely inside `keepSocketAlive()` works around HttpsProxyAgent overwriting `this.options`
 * and prevents SocksProxyAgent or `net.connect()` from turning the idle limit into an active-request timeout.
 * A reused socket keeps its timer while a request runs on it. The agent's `timeout` listener destroys only sockets in
 * `freeSockets`, so a slow response on a reused socket is not cut.
 * @param {any} agent Pooled agent instance.
 * @param {number} idleTimeoutMs Positive idle timeout in milliseconds.
 */
function attachIdleSocketTimeout(agent, idleTimeoutMs) {
    if (idleTimeoutWrappedAgents.has(agent)) {
        return;
    }
    if (typeof agent.keepSocketAlive !== 'function') {
        return;
    }
    idleTimeoutWrappedAgents.add(agent);

    const originalKeepSocketAlive = agent.keepSocketAlive;

    agent.keepSocketAlive = function keepSocketAliveWithIdleTimeout(socket) {
        const previousOptions = /** @type {any} */ (this.options);
        const hadTimeout = previousOptions != null && Object.hasOwn(previousOptions, 'timeout');
        const previousTimeout = hadTimeout ? previousOptions.timeout : undefined;
        if (!this.options) {
            this.options = {};
        }
        this.options.timeout = idleTimeoutMs;
        try {
            return originalKeepSocketAlive.call(this, socket);
        } finally {
            if (!previousOptions) {
                this.options = previousOptions;
            } else if (hadTimeout) {
                this.options.timeout = previousTimeout;
            } else {
                delete this.options.timeout;
            }
        }
    };
}

/**
 * Makes an `HttpProxyAgent` send the absolute URL on every request, also on a reused pooled socket.
 * `HttpProxyAgent.addRequest()` turns `req.path` into the absolute URL, but a request that was already ended has queued its
 * header text with the relative path. Only `HttpProxyAgent.connect()` rewrites that text, and a request that takes a free
 * pooled socket never reaches `connect()`, so the proxy would get a path where it needs the URL. This does the same rewrite
 * as `connect()`, with the same `ClientRequest` internals.
 * @param {any} agent A sub-agent that `ProxyAgent` returned.
 */
function attachProxyRequestTargetRefresh(agent) {
    if (typeof agent?.setRequestProps !== 'function' || typeof agent.addRequest !== 'function' || requestTargetRefreshedAgents.has(agent)) {
        return;
    }
    requestTargetRefreshedAgents.add(agent);

    const originalAddRequest = agent.addRequest;
    agent.addRequest = function addRequestWithAbsoluteTarget(req, ...args) {
        const result = originalAddRequest.call(this, req, ...args);
        if (req?.outputData?.length > 0 && String(req.path).includes('://') && typeof req._implicitHeader === 'function') {
            req._header = null;
            req._implicitHeader();
            const queued = req.outputData[0].data;
            req.outputData[0].data = req._header + queued.substring(queued.indexOf('\r\n\r\n') + 4);
        }
        return result;
    };
}

/**
 * Configures a ProxyAgent to deduplicate concurrent cold-cache sub-agent creation and, when keep-alive is enabled
 * with a positive finite `idleTimeoutMs`, to keep the outer router uncapped while sub-agents enforce `maxSockets`,
 * close idle sockets after `idleTimeoutMs`, and drain queued requests after failed connects.
 * @param {any} proxyAgent ProxyAgent instance created without a constructor `timeout` option.
 * @param {boolean} enableKeepAlive Whether outbound keep-alive is enabled.
 * @param {number} [idleTimeoutMs] Idle time in milliseconds after which a free proxied socket is closed.
 * @returns {any} The configured `proxyAgent`.
 */
export function configureProxyAgentKeepAlive(proxyAgent, enableKeepAlive, idleTimeoutMs = KEEP_ALIVE_IDLE_TIMEOUT_MS) {
    if (!proxyAgent || typeof proxyAgent.connect !== 'function') {
        return proxyAgent;
    }

    let state = proxyAgentConfigState.get(proxyAgent);
    if (!state) {
        const configState = {
            replacedAgents: new WeakMap(),
            idleTimeoutMs: 0,
            poolingEnabled: false,
        };
        state = configState;
        proxyAgentConfigState.set(proxyAgent, configState);

        // ProxyAgent.connect() checks this.cache before an async import and later overwrites the key;
        // lru-cache disposes the displaced agent on overwrite, which destroys active sockets and orphans duplicates.
        if (proxyAgent.cache && typeof proxyAgent.cache.set === 'function') {
            const originalCacheSet = proxyAgent.cache.set;
            proxyAgent.cache.set = function setWithoutClobbering(key, value, ...rest) {
                const existing = this.get(key);
                if (existing && existing !== value) {
                    configState.replacedAgents.set(value, existing);
                    if (typeof value?.destroy === 'function') {
                        value.destroy();
                    }
                    return this;
                }
                return originalCacheSet.call(this, key, value, ...rest);
            };
        }

        const originalConnect = proxyAgent.connect;
        proxyAgent.connect = async function connectWithProxyConfig(req, opts) {
            const rawResult = await originalConnect.call(this, req, opts);
            const result = (rawResult && configState.replacedAgents.get(rawResult)) || rawResult;
            if (configState.poolingEnabled && result) {
                if (!(result.options?.timeout > 0)) {
                    attachIdleSocketTimeout(result, configState.idleTimeoutMs);
                }
                attachAgentBaseQueueDrain(result);
                attachProxyRequestTargetRefresh(result);
            }
            return result;
        };
    }

    if (!enableKeepAlive || typeof idleTimeoutMs !== 'number' || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) {
        return proxyAgent;
    }
    if (!state.poolingEnabled) {
        state.poolingEnabled = true;
        state.idleTimeoutMs = idleTimeoutMs;
        // ProxyAgent delegates every connection to a sub-agent that enforces maxSockets; leaving a finite cap
        // on the outer agent-base router queues excess concurrent requests without draining them after delegation.
        proxyAgent.maxSockets = Infinity;
    }

    return proxyAgent;
}
