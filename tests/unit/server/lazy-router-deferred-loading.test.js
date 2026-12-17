/* eslint-disable playwright/no-standalone-expect */
/* global globalThis */
import { afterAll, afterEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const { createLazyRouter } = await import('../../../src/server-startup.js');

function openRawHttpRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 0 } = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const req = http.request({
            hostname: parsed.hostname,
            port: parsed.port,
            path: `${parsed.pathname}${parsed.search}`,
            method,
            headers,
        }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve({
                statusCode: response.statusCode,
                headers: response.headers,
                body: Buffer.concat(chunks),
            }));
            response.on('error', reject);
        });
        req.on('error', reject);
        if (timeoutMs > 0) {
            req.setTimeout(timeoutMs, () => req.destroy(new Error(`No answer within ${timeoutMs} ms`)));
        }
        if (body !== null) {
            req.write(body);
        }
        req.end();
    });
}

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('createLazyRouter', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('createLazyRouter defers module loading until the first request', async () => {
        const routerLoader = jest.fn(async () => {
            const router = express.Router();
            router.get('/ping', (_req, res) => res.json({ pong: true }));
            return { router };
        });
        const app = express();
        app.use('/lazy', createLazyRouter(routerLoader));
        expect(routerLoader).not.toHaveBeenCalled();

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        try {
            const first = await openRawHttpRequest(`http://127.0.0.1:${server.address().port}/lazy/ping`);
            const second = await openRawHttpRequest(`http://127.0.0.1:${server.address().port}/lazy/ping`);
            expect(first.statusCode).toBe(200);
            expect(JSON.parse(first.body.toString('utf8'))).toEqual({ pong: true });
            expect(second.statusCode).toBe(200);
            expect(routerLoader).toHaveBeenCalledTimes(1);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('createLazyRouter answers through next(error) when the cold router throws synchronously or fails to load', async () => {
        const unhandledRejections = [];
        const recordRejection = reason => unhandledRejections.push(reason);
        process.on('unhandledRejection', recordRejection);

        const app = express();
        const throwingLoader = jest.fn(async () => ({
            router: () => {
                throw new Error('router threw on dispatch');
            },
        }));
        const failingLoader = jest.fn(async () => {
            throw new Error('router failed to load');
        });
        app.use('/throws', createLazyRouter(throwingLoader));
        app.use('/fails', createLazyRouter(failingLoader));
        app.use((error, _req, res, _next) => {
            res.status(500).json({ message: error.message });
        });

        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const thrown = await openRawHttpRequest(`${baseUrl}/throws/any`, { timeoutMs: 3000 });
            expect(thrown.statusCode).toBe(500);
            expect(JSON.parse(thrown.body.toString('utf8'))).toEqual({ message: 'router threw on dispatch' });

            const failed = await openRawHttpRequest(`${baseUrl}/fails/any`, { timeoutMs: 3000 });
            expect(failed.statusCode).toBe(500);
            expect(JSON.parse(failed.body.toString('utf8'))).toEqual({ message: 'router failed to load' });

            expect(unhandledRejections).toEqual([]);
        } finally {
            process.off('unhandledRejection', recordRejection);
            await new Promise(resolve => server.close(resolve));
        }
    });
});
