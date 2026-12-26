/* eslint-disable playwright/no-standalone-expect */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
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

const {
    applyStatIncrements,
    router: statsRouter,
} = await import('../../../src/endpoints/stats.js');

const { invalidateWorldInfoSearchCache, resetSearchContextAccessor } = await import('../../../public/scripts/sillybunny-search-entities.js');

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

describe('per-turn charStats delta', () => {
    afterEach(() => {
        invalidateWorldInfoSearchCache();
        resetSearchContextAccessor();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    test('POST /api/stats/increment applies single and batched deltas while preserving /get and /update', async () => {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { profile: { handle: 'stats-delta-user' }, directories: {} };
            next();
        });
        app.use('/api/stats', statsRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            // Seed via /update (backwards compatibility).
            const updateRes = await openRawHttpRequest(`${baseUrl}/api/stats/update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    'Alice.png': {
                        total_gen_time: 1000,
                        user_word_count: 10,
                        non_user_word_count: 20,
                        user_msg_count: 1,
                        non_user_msg_count: 1,
                        total_swipe_count: 0,
                        date_first_chat: 1_700_000_000_000,
                        date_last_chat: 1_700_000_000_000,
                    },
                }),
            });
            expect(updateRes.statusCode).toBe(200);

            // Apply batched increment via /increment.
            const incRes = await openRawHttpRequest(`${baseUrl}/api/stats/increment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    increments: {
                        'Alice.png': {
                            total_gen_time: 500,
                            user_word_count: 4,
                            non_user_word_count: 12,
                            user_msg_count: 1,
                            non_user_msg_count: 1,
                            total_swipe_count: 2,
                            date_last_chat: 1_700_000_050_000,
                            date_first_chat: 1_700_000_050_000,
                        },
                        'Bob.png': {
                            user_msg_count: 1,
                            user_word_count: 7,
                            date_first_chat: 1_700_000_060_000,
                            date_last_chat: 1_700_000_060_000,
                        },
                    },
                }),
            });
            expect(incRes.statusCode).toBe(200);

            // Verify merged values via /get.
            const getRes = await openRawHttpRequest(`${baseUrl}/api/stats/get`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            const stats = JSON.parse(getRes.body.toString('utf8'));
            expect(stats['Alice.png']).toMatchObject({
                total_gen_time: 1500,
                user_word_count: 14,
                non_user_word_count: 32,
                user_msg_count: 2,
                non_user_msg_count: 2,
                total_swipe_count: 2,
                date_first_chat: 1_700_000_000_000,
                date_last_chat: 1_700_000_050_000,
            });
            expect(stats['Bob.png']).toMatchObject({
                user_msg_count: 1,
                user_word_count: 7,
                non_user_word_count: 0,
            });

            // Reject invalid / prototype-pollution payloads with 400.
            expect(applyStatIncrements('stats-delta-user', { avatar: '__proto__', delta: { user_msg_count: 1 } })).toBe(false);
            const badRes = await openRawHttpRequest(`${baseUrl}/api/stats/increment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            expect(badRes.statusCode).toBe(400);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('client stats.js batches multiple turns into one debounced POST /api/stats/increment', async () => {
        jest.useFakeTimers();
        const savedFetch = globalThis.fetch;
        const savedToastr = globalThis.toastr;
        const fetchCalls = [];
        globalThis.toastr = { error: jest.fn(), success: jest.fn() };
        globalThis.fetch = jest.fn(async (url, init) => {
            fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
            return { ok: true, status: 200, json: async () => ({}) };
        });

        await jest.unstable_mockModule('../../../public/lib.js', () => ({ moment: () => ({}) }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({ getRequestHeaders: () => ({}), characters: [], this_chid: '0' }));
        await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ humanizeGenTime: () => '' }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ callGenericPopup: jest.fn(), POPUP_TYPE: {} }));
        await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ registerDebugFunction: jest.fn() }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

        const statsClient = await import('../../../public/scripts/stats.js?perf-batch');
        statsClient.resetPendingStatIncrements();
        const chars = [{ name: 'Reisen', avatar: 'Reisen.png' }];

        try {
            await statsClient.statMesProcess({ is_user: true, mes: 'hello world' }, 'user', chars, '0', '');
            await statsClient.statMesProcess({ is_user: false, mes: 'one two three four' }, 'swipe', chars, '0', '');
            expect(fetchCalls).toHaveLength(0);
            expect(statsClient.getPendingStatIncrementsCount()).toBe(1);

            await jest.advanceTimersByTimeAsync(1500);
            expect(fetchCalls).toHaveLength(1);
            expect(fetchCalls[0].url).toBe('/api/stats/increment');
            expect(fetchCalls[0].body.increments['Reisen.png']).toMatchObject({
                user_msg_count: 1,
                user_word_count: 2,
                non_user_msg_count: 1,
                non_user_word_count: 4,
                total_swipe_count: 1,
            });
        } finally {
            statsClient.resetPendingStatIncrements();
            globalThis.fetch = savedFetch;
            globalThis.toastr = savedToastr;
        }
    });
});
