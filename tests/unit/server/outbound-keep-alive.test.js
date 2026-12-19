import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import {
    KEEP_ALIVE_IDLE_TIMEOUT_MS,
    KEEP_ALIVE_MAX_SOCKETS,
    KEEP_ALIVE_MSECS,
    attachAgentBaseQueueDrain,
    configureProxyAgentKeepAlive,
    getKeepAliveAgentOptions,
} from '../../../src/outbound-keep-alive.js';
import initPrivateRequestFilter from '../../../src/private-request-filter.js';
import initRequestProxy from '../../../src/request-proxy.js';

// Resolve agent-base and proxy-agent from the root package so tests use the server's versions rather than transitive copies in tests/node_modules.
const require = createRequire(new URL('../../../package.json', import.meta.url));
const { Agent: AgentBase } = require('agent-base');
const { ProxyAgent, proxies: proxyAgentFactories } = require('proxy-agent');

/** @type {Array<import('node:http').Server | import('node:net').Server>} */
const servers = [];
/** @type {Array<import('node:http').Agent>} */
const agents = [];
/** @type {Set<import('node:net').Socket>} */
const openSockets = new Set();

const originalHttpGlobalAgent = http.globalAgent;
const originalHttpsGlobalAgent = https.globalAgent;
const originalAllProxy = process.env.all_proxy;
const originalNoProxy = process.env.no_proxy;

afterEach(async () => {
    jest.restoreAllMocks();
    http.globalAgent = originalHttpGlobalAgent;
    https.globalAgent = originalHttpsGlobalAgent;
    if (originalAllProxy === undefined) {
        delete process.env.all_proxy;
    } else {
        process.env.all_proxy = originalAllProxy;
    }
    if (originalNoProxy === undefined) {
        delete process.env.no_proxy;
    } else {
        process.env.no_proxy = originalNoProxy;
    }

    for (const agent of agents.splice(0)) {
        agent.destroy();
    }
    for (const socket of openSockets) {
        socket.destroy();
    }
    openSockets.clear();

    await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
        if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
        }
        server.close(() => resolve());
    })));
});

function trackConnections(server) {
    const connections = {
        opened: 0,
        closed: 0,
        /** @type {Array<{ target: number, resolve: () => void }>} */
        closeWaiters: [],
        waitForClose(target, timeoutMs = 5000) {
            if (this.closed >= target) {
                return Promise.resolve();
            }
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    this.closeWaiters = this.closeWaiters.filter(w => w !== waiter);
                    reject(new Error(`Timed out waiting for ${target} closed connections (saw ${this.closed})`));
                }, timeoutMs);
                const waiter = {
                    target,
                    resolve: () => {
                        clearTimeout(timer);
                        resolve();
                    },
                };
                this.closeWaiters.push(waiter);
            });
        },
    };
    server.on('connection', socket => {
        openSockets.add(socket);
        connections.opened++;
        socket.on('close', () => {
            openSockets.delete(socket);
            connections.closed++;
            const ready = connections.closeWaiters.filter(w => connections.closed >= w.target);
            if (ready.length > 0) {
                connections.closeWaiters = connections.closeWaiters.filter(w => connections.closed < w.target);
                for (const waiter of ready) {
                    waiter.resolve();
                }
            }
        });
    });
    return connections;
}

async function listen(handler) {
    const server = http.createServer(handler);
    server.keepAliveTimeout = 60_000;
    const connections = trackConnections(server);
    servers.push(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    return { port: typeof addr === 'object' && addr ? addr.port : 0, connections };
}

function derLen(len) {
    if (len < 0x80) {
        return Buffer.from([len]);
    }
    const bytes = [];
    for (let n = len; n > 0; n >>= 8) {
        bytes.unshift(n & 0xff);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, ...parts) {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

function derInt(buf) {
    const padded = buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf;
    return derTag(0x02, padded);
}

function derOid(nums) {
    const out = [nums[0] * 40 + nums[1]];
    for (let i = 2; i < nums.length; i++) {
        let value = nums[i];
        const group = [value & 0x7f];
        while ((value >>= 7) > 0) {
            group.unshift((value & 0x7f) | 0x80);
        }
        out.push(...group);
    }
    return derTag(0x06, Buffer.from(out));
}

// Pure-JS self-signed cert avoids shelling out to openssl so the TLS proxy tests run identically on Windows and Linux.
function createSelfSignedCert() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const sha256WithRsa = derTag(0x30, derOid([1, 2, 840, 113549, 1, 1, 11]), Buffer.from([0x05, 0x00]));
    const name = derTag(0x30, derTag(0x31, derTag(0x30, derOid([2, 5, 4, 3]), derTag(0x13, Buffer.from('127.0.0.1')))));
    const validity = derTag(0x30, derTag(0x17, Buffer.from('240101000000Z')), derTag(0x17, Buffer.from('491231235959Z')));
    const tbs = derTag(0x30, derTag(0xa0, derInt(Buffer.from([2]))), derInt(Buffer.from([1])), sha256WithRsa, name, validity, name, spki);
    const sig = crypto.sign('sha256', tbs, privateKey);
    const certDer = derTag(0x30, tbs, sha256WithRsa, derTag(0x03, Buffer.concat([Buffer.from([0]), sig])));
    const cert = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
    return { cert, key };
}

async function listenHttps(handler) {
    const { cert, key } = createSelfSignedCert();
    const server = https.createServer({ cert, key }, handler);
    server.keepAliveTimeout = 60_000;
    const connections = trackConnections(server);
    servers.push(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    return { port: typeof addr === 'object' && addr ? addr.port : 0, connections };
}

async function listenHttpAndConnectProxy() {
    // Explicit http.Agent avoids Node.js instantiating new http.globalAgent.constructor() (ProxyAgent) on agent: false.
    const forwardAgent = new http.Agent({ keepAlive: false });
    agents.push(forwardAgent);
    const server = http.createServer((req, res) => {
        const targetUrl = req.url.startsWith('http://')
            ? new URL(req.url)
            : new URL(req.url, `http://${req.headers.host}`);
        const upstreamReq = http.request({
            host: targetUrl.hostname,
            port: targetUrl.port,
            path: targetUrl.pathname,
            method: req.method,
            headers: req.headers,
            agent: forwardAgent,
        }, upstreamRes => {
            res.writeHead(upstreamRes.statusCode || 200, upstreamRes.headers);
            upstreamRes.pipe(res);
        });
        upstreamReq.on('error', () => res.destroy());
        req.pipe(upstreamReq);
    });
    server.keepAliveTimeout = 60_000;
    const connections = trackConnections(server);
    let connectTunnels = 0;
    server.on('connect', (req, clientSocket, head) => {
        connectTunnels++;
        const [host, port] = req.url.split(':');
        const targetSocket = net.connect(Number(port), host, () => {
            clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length > 0) {
                targetSocket.write(head);
            }
            targetSocket.pipe(clientSocket);
            clientSocket.pipe(targetSocket);
        });
        openSockets.add(targetSocket);
        targetSocket.on('close', () => openSockets.delete(targetSocket));
        targetSocket.on('error', () => clientSocket.destroy());
        clientSocket.on('error', () => targetSocket.destroy());
    });
    servers.push(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    return {
        port: typeof addr === 'object' && addr ? addr.port : 0,
        connections,
        getConnectTunnels: () => connectTunnels,
    };
}

async function listenSocks5Proxy() {
    const server = net.createServer((client) => {
        openSockets.add(client);
        client.on('close', () => openSockets.delete(client));
        let stage = 0;
        let buffer = Buffer.alloc(0);
        const onData = (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            if (stage === 0) {
                if (buffer.length < 2) {
                    return;
                }
                const nMethods = buffer[1];
                if (buffer.length < 2 + nMethods) {
                    return;
                }
                buffer = buffer.subarray(2 + nMethods);
                stage = 1;
                client.write(Buffer.from([0x05, 0x00]));
            }
            if (stage === 1) {
                if (buffer.length < 4) {
                    return;
                }
                const atyp = buffer[3];
                let host = '';
                let portOffset = 0;
                if (atyp === 1) {
                    if (buffer.length < 10) {
                        return;
                    }
                    host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`;
                    portOffset = 8;
                } else if (atyp === 3) {
                    if (buffer.length < 5) {
                        return;
                    }
                    const hostLen = buffer[4];
                    if (buffer.length < 5 + hostLen + 2) {
                        return;
                    }
                    host = buffer.subarray(5, 5 + hostLen).toString('utf8');
                    portOffset = 5 + hostLen;
                } else {
                    client.destroy();
                    return;
                }
                const port = buffer.readUInt16BE(portOffset);
                const remainder = buffer.subarray(portOffset + 2);
                stage = 2;
                client.off('data', onData);
                const targetSocket = net.connect(port, host, () => {
                    client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                    if (remainder.length > 0) {
                        targetSocket.write(remainder);
                    }
                    client.pipe(targetSocket);
                    targetSocket.pipe(client);
                });
                openSockets.add(targetSocket);
                targetSocket.on('close', () => openSockets.delete(targetSocket));
                targetSocket.on('error', () => client.destroy());
                client.on('error', () => targetSocket.destroy());
            }
        };
        client.on('data', onData);
    });
    servers.push(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    return { port: typeof addr === 'object' && addr ? addr.port : 0 };
}

function get(agent, port, path, { host = '127.0.0.1', secure = false, requestTimeoutMs = 0, optionTimeoutMs = 0 } = {}) {
    return new Promise((resolve, reject) => {
        let timedOut = false;
        const transport = secure ? https : http;
        const req = transport.get({
            host,
            port,
            path,
            agent,
            ...(optionTimeoutMs > 0 ? { timeout: optionTimeoutMs } : {}),
            ...(secure ? { rejectUnauthorized: false } : {}),
        }, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => resolve({ body, timedOut }));
        });
        if (requestTimeoutMs > 0) {
            req.setTimeout(requestTimeoutMs);
        }
        req.on('timeout', () => { timedOut = true; });
        req.on('error', reject);
    });
}

describe('outbound keep-alive agent options', () => {
    test('keep-alive is on only when enabled, and maxSockets is uncapped when keep-alive is off', () => {
        const disabled = getKeepAliveAgentOptions(false);
        expect(disabled).toEqual({ keepAlive: false });

        const disabledAgent = new http.Agent({ ...disabled });
        agents.push(disabledAgent);
        expect(disabledAgent.keepAlive).toBe(false);
        expect(disabledAgent.maxSockets).toBe(Infinity);

        const enabled = getKeepAliveAgentOptions(true);
        expect(enabled).toEqual({
            keepAlive: true,
            keepAliveMsecs: KEEP_ALIVE_MSECS,
            maxSockets: KEEP_ALIVE_MAX_SOCKETS,
            timeout: KEEP_ALIVE_IDLE_TIMEOUT_MS,
        });

        const enabledAgent = new http.Agent({ ...enabled });
        agents.push(enabledAgent);
        expect(enabledAgent.keepAlive).toBe(true);
        expect(enabledAgent.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);
    });

    test('a pooled socket idles for less than the 5 s that Node.js and Apache servers allow', () => {
        const { timeout } = getKeepAliveAgentOptions(true);
        expect(timeout).toBe(KEEP_ALIVE_IDLE_TIMEOUT_MS);
        expect(timeout).toBeGreaterThan(0);
        expect(timeout).toBeLessThan(5000);
    });

    test('70 concurrent requests run concurrently when keep-alive is off and cap at 64 when keep-alive is on', async () => {
        const total = 70;
        const phaseState = [
            { active: 0, peak: 0 },
            { active: 0, peak: 0 },
        ];
        let phase = 0;
        let releaseThreshold = total;
        /** @type {Array<import('node:http').ServerResponse>} */
        const held = [];
        /** @type {ReturnType<typeof setTimeout> | null} */
        let releaseTimer = null;
        /** @type {(() => void) | null} */
        let onBatchHeld = null;

        const releaseHeld = () => {
            if (releaseTimer) {
                clearTimeout(releaseTimer);
                releaseTimer = null;
            }
            for (const res of held.splice(0)) {
                res.end('ok');
            }
        };

        const { port } = await listen((_req, res) => {
            const current = phaseState[phase];
            current.active++;
            if (current.active > current.peak) {
                current.peak = current.active;
            }
            res.on('close', () => { current.active--; });
            if (releaseThreshold === 0) {
                res.end('ok');
                return;
            }
            held.push(res);
            if (held.length === releaseThreshold) {
                if (onBatchHeld) {
                    const notify = onBatchHeld;
                    onBatchHeld = null;
                    notify();
                } else {
                    releaseHeld();
                }
            } else if (!releaseTimer) {
                releaseTimer = setTimeout(releaseHeld, 3000);
                releaseTimer.unref?.();
            }
        });

        try {
            const offAgent = new http.Agent({ ...getKeepAliveAgentOptions(false) });
            agents.push(offAgent);
            const offReplies = await Promise.all(Array.from({ length: total }, (_, i) => get(offAgent, port, `/${i}`)));
            expect(offReplies.every(r => r.body === 'ok')).toBe(true);
            expect(phaseState[0].peak).toBe(total);

            phase = 1;
            releaseThreshold = KEEP_ALIVE_MAX_SOCKETS;
            const capReached = new Promise(resolve => { onBatchHeld = resolve; });
            const onAgent = new http.Agent({ ...getKeepAliveAgentOptions(true) });
            agents.push(onAgent);

            const onPromise = Promise.all(Array.from({ length: total }, (_, i) => get(onAgent, port, `/${i}`)));
            await capReached;
            const queuedCount = Object.values(onAgent.requests).reduce((sum, list) => sum + (list ? list.length : 0), 0);
            expect(queuedCount).toBe(total - KEEP_ALIVE_MAX_SOCKETS);
            expect(phaseState[1].peak).toBe(KEEP_ALIVE_MAX_SOCKETS);

            releaseThreshold = 0;
            releaseHeld();
            const onReplies = await onPromise;
            expect(onReplies.every(r => r.body === 'ok')).toBe(true);
            expect(phaseState[1].peak).toBe(KEEP_ALIVE_MAX_SOCKETS);
        } finally {
            releaseThreshold = 0;
            releaseHeld();
        }
    });

    test('the client closes a free socket after the idle timeout and opens a new one for the next request', async () => {
        const { port, connections } = await listen((_req, res) => res.end('ok'));
        const agent = new http.Agent({ ...getKeepAliveAgentOptions(true, 150) });
        agents.push(agent);

        await get(agent, port, '/');
        await get(agent, port, '/');
        expect(connections.opened).toBe(1);

        await connections.waitForClose(1);
        expect(connections.closed).toBe(1);

        await get(agent, port, '/');
        expect(connections.opened).toBe(2);
    });

    test('a response that stays silent for longer than the idle timeout still arrives', async () => {
        const { port } = await listen((_req, res) => setTimeout(() => res.end('late'), 500));
        const agent = new http.Agent({ ...getKeepAliveAgentOptions(true, 150) });
        agents.push(agent);

        await expect(get(agent, port, '/')).resolves.toMatchObject({ body: 'late' });
    });
});

describe('proxied outbound keep-alive idle timeout', () => {
    function createConfiguredProxyAgent(proxyUrl, enableKeepAlive, idleTimeoutMs = 150) {
        const options = getKeepAliveAgentOptions(enableKeepAlive, idleTimeoutMs);
        delete options.timeout;
        const proxyAgent = new ProxyAgent({
            getProxyForUrl: () => proxyUrl,
            ...options,
        });
        configureProxyAgentKeepAlive(proxyAgent, enableKeepAlive, idleTimeoutMs);
        agents.push(proxyAgent);
        return proxyAgent;
    }

    test('HTTP proxy reuses pooled sockets, allows silent responses longer than the idle timeout, and closes idle sockets', async () => {
        const upstream = await listen((req, res) => {
            if (req.url === '/slow') {
                setTimeout(() => res.end('http-slow'), 350);
            } else {
                res.end('http-fast');
            }
        });
        const proxy = await listenHttpAndConnectProxy();
        const proxyAgent = createConfiguredProxyAgent(`http://127.0.0.1:${proxy.port}`, true, 150);

        const first = await get(proxyAgent, upstream.port, '/slow');
        expect(first).toEqual({ body: 'http-slow', timedOut: false });
        expect(proxy.connections.opened).toBe(1);

        const reused = await get(proxyAgent, upstream.port, '/slow');
        expect(reused).toEqual({ body: 'http-slow', timedOut: false });
        expect(proxy.connections.opened).toBe(1);

        await proxy.connections.waitForClose(1);
        expect(proxy.connections.closed).toBe(1);

        const afterIdle = await get(proxyAgent, upstream.port, '/fast');
        expect(afterIdle).toEqual({ body: 'http-fast', timedOut: false });
        expect(proxy.connections.opened).toBe(2);
    });

    test('every plain-http request on a reused HTTP proxy socket is sent with the absolute URL', async () => {
        const upstream = await listen((req, res) => res.end('upstream'));
        // A proxy that records the request target, since a forward proxy needs the absolute URL and not the path.
        const requestTargets = [];
        const proxy = await listen((req, res) => {
            requestTargets.push(req.url);
            res.end('proxied');
        });
        const proxyAgent = createConfiguredProxyAgent(`http://127.0.0.1:${proxy.port}`, true, 5000);

        for (let i = 0; i < 3; i++) {
            expect(await get(proxyAgent, upstream.port, '/a?b=1')).toEqual({ body: 'proxied', timedOut: false });
        }

        expect(proxy.connections.opened).toBe(1);
        expect(requestTargets).toEqual(Array(3).fill(`http://127.0.0.1:${upstream.port}/a?b=1`));
    });

    test('HTTPS CONNECT proxy closes idle pooled tunnels despite HttpsProxyAgent overwriting this.options', async () => {
        const upstream = await listenHttps((req, res) => {
            if (req.url === '/slow') {
                setTimeout(() => res.end('https-slow'), 350);
            } else {
                res.end('https-fast');
            }
        });
        const proxy = await listenHttpAndConnectProxy();
        const proxyAgent = createConfiguredProxyAgent(`http://127.0.0.1:${proxy.port}`, true, 150);

        const first = await get(proxyAgent, upstream.port, '/slow', { secure: true });
        expect(first).toEqual({ body: 'https-slow', timedOut: false });
        expect(proxy.getConnectTunnels()).toBe(1);

        const reused = await get(proxyAgent, upstream.port, '/slow', { secure: true });
        expect(reused).toEqual({ body: 'https-slow', timedOut: false });
        expect(proxy.getConnectTunnels()).toBe(1);

        await upstream.connections.waitForClose(1);
        expect(upstream.connections.closed).toBe(1);

        const afterIdle = await get(proxyAgent, upstream.port, '/fast', { secure: true });
        expect(afterIdle).toEqual({ body: 'https-fast', timedOut: false });
        expect(proxy.getConnectTunnels()).toBe(2);
    });

    test('SOCKS5 proxy keeps slow active requests alive and still closes idle pooled sockets', async () => {
        const upstream = await listen((req, res) => {
            if (req.url === '/slow') {
                setTimeout(() => res.end('socks-slow'), 350);
            } else {
                res.end('socks-fast');
            }
        });
        const socksProxy = await listenSocks5Proxy();
        const proxyAgent = createConfiguredProxyAgent(`socks5://127.0.0.1:${socksProxy.port}`, true, 150);

        const first = await get(proxyAgent, upstream.port, '/slow');
        expect(first).toEqual({ body: 'socks-slow', timedOut: false });
        expect(upstream.connections.opened).toBe(1);

        const reused = await get(proxyAgent, upstream.port, '/slow');
        expect(reused).toEqual({ body: 'socks-slow', timedOut: false });
        expect(upstream.connections.opened).toBe(1);

        await upstream.connections.waitForClose(1);
        expect(upstream.connections.closed).toBe(1);

        const afterIdle = await get(proxyAgent, upstream.port, '/fast');
        expect(afterIdle).toEqual({ body: 'socks-fast', timedOut: false });
        expect(upstream.connections.opened).toBe(2);
    });

    test('SOCKS5 proxy with HTTPS keeps slow active TLS responses alive and closes idle pooled sockets', async () => {
        const upstream = await listenHttps((req, res) => {
            if (req.url === '/slow') {
                setTimeout(() => res.end('socks-tls-slow'), 350);
            } else {
                res.end('socks-tls-fast');
            }
        });
        const socksProxy = await listenSocks5Proxy();
        const proxyAgent = createConfiguredProxyAgent(`socks5://127.0.0.1:${socksProxy.port}`, true, 150);

        const first = await get(proxyAgent, upstream.port, '/slow', { secure: true });
        expect(first).toEqual({ body: 'socks-tls-slow', timedOut: false });
        expect(upstream.connections.opened).toBe(1);

        const reused = await get(proxyAgent, upstream.port, '/slow', { secure: true });
        expect(reused).toEqual({ body: 'socks-tls-slow', timedOut: false });
        expect(upstream.connections.opened).toBe(1);

        await upstream.connections.waitForClose(1);
        expect(upstream.connections.closed).toBe(1);

        const afterIdle = await get(proxyAgent, upstream.port, '/fast', { secure: true });
        expect(afterIdle).toEqual({ body: 'socks-tls-fast', timedOut: false });
        expect(upstream.connections.opened).toBe(2);
    });

    test('reused proxied sockets honor per-request timeouts both shorter and longer than the idle timeout', async () => {
        const upstream = await listen((req, res) => {
            if (req.url === '/medium') {
                setTimeout(() => res.end('medium-ok'), 320);
            } else {
                res.end('fast-ok');
            }
        });
        const proxy = await listenHttpAndConnectProxy();
        const proxyAgent = createConfiguredProxyAgent(`http://127.0.0.1:${proxy.port}`, true, 200);

        expect(await get(proxyAgent, upstream.port, '/fast')).toEqual({ body: 'fast-ok', timedOut: false });
        expect(proxy.connections.opened).toBe(1);

        expect(await get(proxyAgent, upstream.port, '/medium', { requestTimeoutMs: 60 })).toEqual({ body: 'medium-ok', timedOut: true });
        expect(await get(proxyAgent, upstream.port, '/medium', { optionTimeoutMs: 60 })).toEqual({ body: 'medium-ok', timedOut: true });
        expect(await get(proxyAgent, upstream.port, '/medium', { requestTimeoutMs: 700 })).toEqual({ body: 'medium-ok', timedOut: false });
        expect(await get(proxyAgent, upstream.port, '/medium', { optionTimeoutMs: 700 })).toEqual({ body: 'medium-ok', timedOut: false });
        expect(await get(proxyAgent, upstream.port, '/medium')).toEqual({ body: 'medium-ok', timedOut: false });
        expect(proxy.connections.opened).toBe(1);
    });

    test('cold-cache 70-way concurrent burst through ProxyAgent shares one sub-agent and caps concurrency at 64', async () => {
        const total = 70;
        let active = 0;
        let peak = 0;
        let releaseThreshold = KEEP_ALIVE_MAX_SOCKETS;
        /** @type {Array<import('node:http').ServerResponse>} */
        const held = [];
        /** @type {ReturnType<typeof setTimeout> | null} */
        let releaseTimer = null;
        /** @type {(() => void) | null} */
        let onBatchHeld = null;

        const releaseHeld = () => {
            if (releaseTimer) {
                clearTimeout(releaseTimer);
                releaseTimer = null;
            }
            for (const res of held.splice(0)) {
                res.end('cold-ok');
            }
        };

        const upstream = await listen((_req, res) => {
            active++;
            if (active > peak) {
                peak = active;
            }
            res.on('close', () => { active--; });
            if (releaseThreshold === 0) {
                res.end('cold-ok');
                return;
            }
            held.push(res);
            if (held.length === releaseThreshold) {
                if (onBatchHeld) {
                    const notify = onBatchHeld;
                    onBatchHeld = null;
                    notify();
                }
            } else if (!releaseTimer) {
                releaseTimer = setTimeout(releaseHeld, 3000);
                releaseTimer.unref?.();
            }
        });
        const proxy = await listenHttpAndConnectProxy();
        const proxyAgent = createConfiguredProxyAgent(`http://127.0.0.1:${proxy.port}`, true, 150);

        try {
            const capReached = new Promise(resolve => { onBatchHeld = resolve; });
            const burstPromise = Promise.all(
                Array.from({ length: total }, (_, i) => get(proxyAgent, upstream.port, `/cold/${i}`)),
            );
            await capReached;

            expect(proxyAgent.cache.size).toBe(1);
            const [subAgent] = [...proxyAgent.cache.values()];
            expect(subAgent.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);
            const queuedCount = Object.values(subAgent.requests).reduce((sum, list) => sum + (list ? list.length : 0), 0);
            expect(queuedCount).toBe(total - KEEP_ALIVE_MAX_SOCKETS);
            expect(peak).toBe(KEEP_ALIVE_MAX_SOCKETS);

            releaseThreshold = 0;
            releaseHeld();
            const replies = await burstPromise;
            expect(replies.every(r => r.body === 'cold-ok' && r.timedOut === false)).toBe(true);
            expect(peak).toBe(KEEP_ALIVE_MAX_SOCKETS);
            expect(proxyAgent.cache.size).toBe(1);
        } finally {
            releaseThreshold = 0;
            releaseHeld();
        }
    });

    test('staggered cold-cache ProxyAgent sub-agent loads invoke setWithoutClobbering and keep active sockets alive when keep-alive is off or on', async () => {
        const proxy = await listenHttpAndConnectProxy();
        const originalHttpFactory = proxyAgentFactories.http[0];

        try {
            for (const enableKeepAlive of [false, true]) {
                /** @type {(() => void) | null} */
                let onFirstAtUpstream = null;
                /** @type {(() => void) | null} */
                let releaseFirstResponse = null;
                const firstAtUpstream = new Promise(resolve => { onFirstAtUpstream = resolve; });
                const firstCanFinish = new Promise(resolve => { releaseFirstResponse = resolve; });

                const upstream = await listen((req, res) => {
                    if (req.url === '/first') {
                        onFirstAtUpstream?.();
                        firstCanFinish.then(() => res.end('first-ok'));
                    } else {
                        res.end('second-ok');
                    }
                });

                let factoryCalls = 0;
                proxyAgentFactories.http[0] = async () => {
                    factoryCalls++;
                    if (factoryCalls === 2) {
                        await firstAtUpstream;
                    }
                    return originalHttpFactory();
                };

                const options = getKeepAliveAgentOptions(enableKeepAlive, 200);
                delete options.timeout;
                const proxyAgent = new ProxyAgent({
                    getProxyForUrl: () => `http://127.0.0.1:${proxy.port}`,
                    ...options,
                });
                configureProxyAgentKeepAlive(proxyAgent, enableKeepAlive, 200);
                agents.push(proxyAgent);

                const cacheSetSpy = jest.spyOn(proxyAgent.cache, 'set');
                /** @type {(() => void) | null} */
                let onSecondCacheSet = null;
                const secondCacheSet = new Promise(resolve => { onSecondCacheSet = resolve; });
                const wrappedCacheSet = proxyAgent.cache.set;
                proxyAgent.cache.set = function observeCacheSet(key, value, ...rest) {
                    const out = wrappedCacheSet.call(this, key, value, ...rest);
                    if (cacheSetSpy.mock.calls.length >= 2) {
                        onSecondCacheSet?.();
                    }
                    return out;
                };

                const req1 = get(proxyAgent, upstream.port, '/first');
                const req2 = get(proxyAgent, upstream.port, '/second');
                await secondCacheSet;
                releaseFirstResponse?.();

                const results = await Promise.all([req1, req2]);
                expect(results).toEqual([
                    { body: 'first-ok', timedOut: false },
                    { body: 'second-ok', timedOut: false },
                ]);
                expect(factoryCalls).toBe(2);
                expect(cacheSetSpy).toHaveBeenCalledTimes(2);
                expect(proxyAgent.cache.size).toBe(1);
            }
        } finally {
            proxyAgentFactories.http[0] = originalHttpFactory;
        }
    });

    test('queued HTTPS requests on PrivateRequestAgent stay over TLS after draining behind a failed connect', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});

        const httpsUpstream = await listenHttps((_req, res) => res.end('tls-secret-ok'));
        initPrivateRequestFilter({
            listen: false,
            enabled: true,
            privateAddressWhitelist: ['127.0.0.1'],
            logBlocked: false,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: true,
            requestProxyEnabled: false,
        });
        const privateAgent = /** @type {any} */ (http.globalAgent);
        agents.push(privateAgent);
        privateAgent.maxSockets = 1;

        let attempt = 0;
        const originalConnect = privateAgent.connect.bind(privateAgent);
        privateAgent.connect = async (req, opts) => {
            attempt++;
            if (attempt === 1) {
                throw new Error('simulated first TLS connect failure');
            }
            return originalConnect(req, opts);
        };

        // Omit protocol so agent-base relies on secureEndpoint capture rather than an explicit protocol field.
        const firstPromise = get(privateAgent, httpsUpstream.port, '/fail-first', { secure: true });
        const queuedPromise = get(privateAgent, httpsUpstream.port, '/tls-queued', { secure: true });

        await expect(firstPromise).rejects.toThrow('simulated first TLS connect failure');
        await expect(queuedPromise).resolves.toEqual({ body: 'tls-secret-ok', timedOut: false });
        expect(Object.keys(privateAgent.requests)).toEqual([]);
    });

    test('drainNextQueuedRequest does not double-dispatch a queued request already in flight from removeSocket', async () => {
        const upstream = await listen((req, res) => {
            if (req.url === '/r1') {
                // Force r1 socket to close on completion so http.Agent calls removeSocket() while r3 is queued.
                res.setHeader('Connection', 'close');
            }
            res.end(`reply:${req.url}`);
        });

        /** @type {(() => void) | null} */
        let releaseR2Failure = null;
        /** @type {(() => void) | null} */
        let releaseR3Connect = null;
        /** @type {(() => void) | null} */
        let onR3Started = null;
        const r2CanFail = new Promise(resolve => { releaseR2Failure = resolve; });
        const r3CanConnect = new Promise(resolve => { releaseR3Connect = resolve; });
        const r3Started = new Promise(resolve => { onR3Started = resolve; });

        const connectCounts = new Map();
        class RacingAgent extends AgentBase {
            async connect(req, opts) {
                connectCounts.set(req.path, (connectCounts.get(req.path) || 0) + 1);
                if (req.path === '/r2') {
                    await r2CanFail;
                    throw new Error('r2 connect failed');
                }
                if (req.path === '/r3') {
                    onR3Started?.();
                    await r3CanConnect;
                }
                return net.connect(Number(opts.port), opts.host);
            }
        }

        const agent = attachAgentBaseQueueDrain(new RacingAgent({ keepAlive: true, maxSockets: 2 }));
        agents.push(agent);

        const p1 = get(agent, upstream.port, '/r1');
        const p2 = get(agent, upstream.port, '/r2');
        const p3 = get(agent, upstream.port, '/r3');
        const p4 = get(agent, upstream.port, '/r4');

        await expect(p1).resolves.toEqual({ body: 'reply:/r1', timedOut: false });
        await r3Started;

        releaseR2Failure?.();
        await expect(p2).rejects.toThrow('r2 connect failed');
        await expect(p4).resolves.toEqual({ body: 'reply:/r4', timedOut: false });

        releaseR3Connect?.();
        await expect(p3).resolves.toEqual({ body: 'reply:/r3', timedOut: false });
        expect(connectCounts.get('/r3')).toBe(1);
        expect(connectCounts.get('/r4')).toBe(1);
        expect(Object.keys(agent.requests)).toEqual([]);
    });

    test('70 failing concurrent connects drain queued requests cleanly on both ProxyAgent and PrivateRequestAgent', async () => {
        const total = 70;

        // Bind and immediately close an ephemeral loopback socket so connects fail fast with ECONNREFUSED.
        const closedServer = net.createServer();
        await new Promise(resolve => closedServer.listen(0, '127.0.0.1', resolve));
        const closedAddr = closedServer.address();
        const closedPort = typeof closedAddr === 'object' && closedAddr ? closedAddr.port : 0;
        await new Promise(resolve => closedServer.close(() => resolve()));

        const proxyAgent = createConfiguredProxyAgent(`http://127.0.0.1:${closedPort}`, true, 150);
        const proxyResults = await Promise.allSettled(
            Array.from({ length: total }, (_, i) => get(proxyAgent, 80, `/fail/${i}`)),
        );
        expect(proxyResults.every(result => result.status === 'rejected')).toBe(true);
        const [cachedSubAgent] = [...proxyAgent.cache.values()];
        expect(Object.keys(cachedSubAgent.requests)).toEqual([]);

        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
        initPrivateRequestFilter({
            listen: false,
            enabled: true,
            privateAddressWhitelist: [],
            logBlocked: false,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: true,
            requestProxyEnabled: false,
        });
        const privateAgent = /** @type {any} */ (http.globalAgent);
        agents.push(privateAgent);
        expect(privateAgent.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);

        const privateResults = await Promise.allSettled(
            Array.from({ length: total }, (_, i) => get(privateAgent, 80, `/blocked/${i}`)),
        );
        expect(privateResults.every(result => result.status === 'rejected')).toBe(true);
        expect(Object.keys(privateAgent.requests)).toEqual([]);
    });

    test('initRequestProxy leaves maxSockets uncapped when keep-alive is off and integrates with PrivateRequestAgent bypass when on', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});

        initRequestProxy({
            enabled: true,
            url: 'http://127.0.0.1:9',
            bypass: [],
            enableKeepAlive: false,
            privateRequestFilterEnabled: false,
        });
        const disabledProxy = /** @type {any} */ (http.globalAgent);
        agents.push(disabledProxy);
        expect(disabledProxy.keepAlive).toBe(false);
        expect(disabledProxy.maxSockets).toBe(Infinity);
        expect(disabledProxy.connectOpts?.maxSockets).toBeUndefined();
        expect(disabledProxy.connectOpts?.timeout).toBeUndefined();

        const upstream = await listen((_req, res) => res.end('ok'));
        const proxy = await listenHttpAndConnectProxy();

        const directHttpAgent = new http.Agent({ ...getKeepAliveAgentOptions(true) });
        const directHttpsAgent = new https.Agent({ ...getKeepAliveAgentOptions(true) });
        const originalDirectKeepSocketAlive = directHttpAgent.keepSocketAlive;
        const originalDirectCreateSocket = directHttpAgent.createSocket;
        http.globalAgent = directHttpAgent;
        https.globalAgent = directHttpsAgent;
        agents.push(directHttpAgent, directHttpsAgent);

        initRequestProxy({
            enabled: true,
            url: `http://127.0.0.1:${proxy.port}`,
            bypass: ['localhost'],
            enableKeepAlive: true,
            privateRequestFilterEnabled: false,
        });
        const enabledProxy = /** @type {any} */ (http.globalAgent);
        agents.push(enabledProxy);
        expect(enabledProxy.keepAlive).toBe(true);
        expect(enabledProxy.maxSockets).toBe(Infinity);
        expect(enabledProxy.connectOpts?.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);
        expect(enabledProxy.connectOpts?.timeout).toBeUndefined();

        expect(await get(enabledProxy, upstream.port, '/fast')).toEqual({ body: 'ok', timedOut: false });
        expect(proxy.connections.opened).toBe(1);

        const bypassed = await get(enabledProxy, upstream.port, '/fast', { host: 'localhost' });
        expect(bypassed).toEqual({ body: 'ok', timedOut: false });
        expect(proxy.connections.opened).toBe(1);
        expect(directHttpAgent.keepSocketAlive).toBe(originalDirectKeepSocketAlive);
        expect(directHttpAgent.createSocket).toBe(originalDirectCreateSocket);

        initPrivateRequestFilter({
            listen: false,
            enabled: true,
            privateAddressWhitelist: [],
            logBlocked: false,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: true,
            requestProxyEnabled: true,
        });
        agents.push(http.globalAgent);
        initRequestProxy({
            enabled: true,
            url: `http://127.0.0.1:${proxy.port}`,
            bypass: ['localhost'],
            enableKeepAlive: true,
            privateRequestFilterEnabled: true,
        });
        const combinedProxy = /** @type {any} */ (http.globalAgent);
        agents.push(combinedProxy);

        await expect(get(combinedProxy, upstream.port, '/fast', { host: 'localhost' })).rejects.toThrow(/Blocked request to private IP address/);
        expect(await get(combinedProxy, upstream.port, '/fast')).toEqual({ body: 'ok', timedOut: false });
    });

    test('configureProxyAgentKeepAlive and attachAgentBaseQueueDrain are idempotent and guard invalid inputs', () => {
        const nativeAgent = new http.Agent({ keepAlive: true, maxSockets: KEEP_ALIVE_MAX_SOCKETS });
        agents.push(nativeAgent);
        const nativeCreateSocket = nativeAgent.createSocket;
        expect(attachAgentBaseQueueDrain(nativeAgent)).toBe(nativeAgent);
        expect(nativeAgent.createSocket).toBe(nativeCreateSocket);

        const proxyAgent = new ProxyAgent({ keepAlive: true, maxSockets: KEEP_ALIVE_MAX_SOCKETS });
        agents.push(proxyAgent);

        expect(configureProxyAgentKeepAlive(proxyAgent, false, 150)).toBe(proxyAgent);
        const wrappedConnect = proxyAgent.connect;
        const wrappedCacheSet = proxyAgent.cache.set;
        expect(proxyAgent.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);

        expect(configureProxyAgentKeepAlive(proxyAgent, true, 0)).toBe(proxyAgent);
        expect(proxyAgent.connect).toBe(wrappedConnect);
        expect(proxyAgent.cache.set).toBe(wrappedCacheSet);
        expect(proxyAgent.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);

        expect(configureProxyAgentKeepAlive(proxyAgent, true, Number.NaN)).toBe(proxyAgent);
        expect(proxyAgent.maxSockets).toBe(KEEP_ALIVE_MAX_SOCKETS);

        configureProxyAgentKeepAlive(proxyAgent, true, 150);
        expect(proxyAgent.connect).toBe(wrappedConnect);
        expect(proxyAgent.cache.set).toBe(wrappedCacheSet);
        expect(proxyAgent.maxSockets).toBe(Infinity);

        configureProxyAgentKeepAlive(proxyAgent, true, 150);
        expect(proxyAgent.connect).toBe(wrappedConnect);
        expect(proxyAgent.cache.set).toBe(wrappedCacheSet);
    });
});
