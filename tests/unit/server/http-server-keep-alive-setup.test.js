import http from 'node:http';
import { afterEach, describe, expect, test } from '@jest/globals';
import express from 'express';

// The values of `applyHttpServerTimeouts` in src/server-main.js. This file must not import the setup module, which would apply the patch by itself.
const PRODUCTION_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const PRODUCTION_HEADERS_TIMEOUT_MS = 66_000;

/** @type {import('node:http').Server[]} */
const servers = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
    })));
});

function listen(server) {
    servers.push(server);
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/`)));
}

function blockEventLoop(ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        // Busy wait on purpose: the test needs synchronous work that no timer can interrupt.
    }
}

describe('in-process test servers keep pooled sockets open', () => {
    test('a server started with the normal path gets the production keep-alive timeouts', async () => {
        const server = http.createServer((req, res) => res.end('ok'));
        await listen(server);

        expect(server.keepAliveTimeout).toBe(PRODUCTION_KEEP_ALIVE_TIMEOUT_MS);
        expect(server.headersTimeout).toBe(PRODUCTION_HEADERS_TIMEOUT_MS);
        expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
    });

    test('a server that chose its own keep-alive timeout keeps it', async () => {
        const server = http.createServer((req, res) => res.end('ok'));
        server.keepAliveTimeout = 1_234;
        server.headersTimeout = 5_678;
        await listen(server);

        expect(server.keepAliveTimeout).toBe(1_234);
        expect(server.headersTimeout).toBe(5_678);
    });

    test('close() returns soon after a request that was still running when it was called', async () => {
        let received;
        const requestReceived = new Promise(resolve => {
            received = resolve;
        });
        const server = http.createServer((req, res) => {
            received();
            setTimeout(() => res.end('slow'), 50);
        });
        const url = await listen(server);

        const reply = fetch(url).then(response => response.text());
        // close() resets a connection that the server has not accepted yet, so wait for the handler, not for a fixed time.
        await requestReceived;
        const closed = new Promise(resolve => server.close(resolve));

        expect(await reply).toBe('slow');
        await closed;
        servers.pop();
    }, 10_000);

    test('a fetch after more than 5 s of blocked event loop reuses the pooled socket without a reset', async () => {
        const rawServer = http.createServer((req, res) => {
            req.resume();
            req.on('end', () => res.end('raw'));
        });
        const rawUrl = await listen(rawServer);
        const app = express();
        app.post('/', (req, res) => res.send('express'));
        const expressServer = app.listen(0, '127.0.0.1');
        servers.push(expressServer);
        await new Promise(resolve => expressServer.once('listening', resolve));
        const expressUrl = `http://127.0.0.1:${expressServer.address().port}/`;

        const post = async url => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).text();
        // The first two requests leave the sockets idle in the client pool.
        expect(await post(rawUrl)).toBe('raw');
        expect(await post(expressUrl)).toBe('express');

        blockEventLoop(6_500);

        expect(await post(rawUrl)).toBe('raw');
        expect(await post(expressUrl)).toBe('express');
    }, 30_000);
});
