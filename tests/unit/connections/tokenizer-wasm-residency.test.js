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

const {
    ANDROID_MAX_ACTIVE_TOKENIZERS,
    ANDROID_TOKENIZER_IDLE_TTL_MS,
    clearTokenCountCache,
    DESKTOP_MAX_ACTIVE_TOKENIZERS,
    DESKTOP_TOKENIZER_IDLE_TTL_MS,
    disposeAllTokenizers,
    getSentencepiceTokenizer,
    getTiktokenTokenizer,
    getTokenizerResidencyStatus,
    getWebTokenizer,
    isLowMemoryTokenizerHost,
    router: tokenizersRouter,
    TokenizerResidencyManager,
    tokenizerResidencyManager,
} = await import('../../../src/endpoints/tokenizers.js');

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
    disposeAllTokenizers();
    clearTokenCountCache();
    globalThis.DATA_ROOT = originalDataRoot;
    process.chdir(originalWorkingDirectory);
});

describe('Tokenizer WASM Residency Manager', () => {
    const originalConfig = tokenizerResidencyManager.getConfig();

    afterEach(() => {
        disposeAllTokenizers();
        clearTokenCountCache();
        tokenizerResidencyManager.configure(originalConfig);
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    test('bounds active heavy instances by LRU and calls dispose on eviction', () => {
        const disposed = [];
        const manager = new TokenizerResidencyManager({ maxActive: 2, idleTtlMs: 0 });

        manager.touch('tok-a', () => disposed.push('tok-a'));
        manager.touch('tok-b', () => disposed.push('tok-b'));
        expect(manager.getActiveKeys()).toEqual(['tok-a', 'tok-b']);

        // Refresh tok-a so tok-b becomes least-recently-used.
        manager.touch('tok-a', () => disposed.push('tok-a'));
        manager.touch('tok-c', () => disposed.push('tok-c'));

        expect(disposed).toEqual(['tok-b']);
        expect(manager.getActiveKeys()).toEqual(['tok-a', 'tok-c']);
    });

    test('disposes idle instances via an unref-ed TTL timer', () => {
        jest.useFakeTimers();
        const unrefMock = jest.fn();
        const setTimeoutSpy = jest.fn((fn, ms) => {
            const handle = setTimeout(fn, ms);
            handle.unref = unrefMock;
            return handle;
        });
        const disposed = [];
        const manager = new TokenizerResidencyManager({
            maxActive: ANDROID_MAX_ACTIVE_TOKENIZERS,
            idleTtlMs: ANDROID_TOKENIZER_IDLE_TTL_MS,
            setTimeoutFn: setTimeoutSpy,
            clearTimeoutFn: clearTimeout,
        });

        manager.touch('sp:llama', () => disposed.push('sp:llama'));
        expect(unrefMock).toHaveBeenCalledTimes(1);
        expect(manager.size).toBe(1);

        jest.advanceTimersByTime(ANDROID_TOKENIZER_IDLE_TTL_MS - 1);
        expect(disposed).toEqual([]);

        jest.advanceTimersByTime(1);
        expect(disposed).toEqual(['sp:llama']);
        expect(manager.size).toBe(0);
    });

    test('detects Android/Termux low-memory hosts and applies expected defaults', () => {
        expect(isLowMemoryTokenizerHost({ TERMUX_VERSION: '0.118.0' })).toBe(true);
        expect(isLowMemoryTokenizerHost({ ANDROID_ROOT: '/system' })).toBe(true);
        expect(isLowMemoryTokenizerHost({ SILLYBUNNY_ANDROID_APP: '1' })).toBe(true);
        expect(ANDROID_MAX_ACTIVE_TOKENIZERS).toBe(1);
        expect(DESKTOP_MAX_ACTIVE_TOKENIZERS).toBe(2);
        expect(ANDROID_TOKENIZER_IDLE_TTL_MS).toBe(90_000);
        expect(DESKTOP_TOKENIZER_IDLE_TTL_MS).toBe(300_000);
    });

    test('evicts real Tiktoken WASM encoders with .free(), preserves JS count cache, and lazily reloads', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        tokenizerResidencyManager.configure({ maxActive: 1, idleTtlMs: 300_000 });

        const app = express();
        app.use(express.json());
        app.use('/api/tokenizers', tokenizersRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const gpt4 = getTiktokenTokenizer('gpt-4');
            const freeSpy = jest.spyOn(gpt4, 'free');
            expect(getTokenizerResidencyStatus().activeKeys).toEqual(['tiktoken:cl100k_base']);

            // Count via HTTP to populate the lightweight JS count cache.
            const firstCountRes = await openRawHttpRequest(`${baseUrl}/api/tokenizers/openai/count?model=gpt-4`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'user', content: 'Residency cache check phrase' }]),
            });
            const firstCount = JSON.parse(firstCountRes.body.toString('utf8')).token_count;
            expect(firstCount).toBeGreaterThan(0);
            expect(getTokenizerResidencyStatus().countCacheSize).toBeGreaterThan(0);

            // Loading a second model with maxActive=1 evicts gpt-4 and calls .free().
            getTiktokenTokenizer('gpt-4o');
            expect(freeSpy).toHaveBeenCalledTimes(1);
            expect(getTokenizerResidencyStatus().activeKeys).toEqual(['tiktoken:o200k_base']);

            // Evicting all WASM instances still preserves the lightweight JS count cache.
            disposeAllTokenizers();
            expect(getTokenizerResidencyStatus().activeCount).toBe(0);
            expect(getTokenizerResidencyStatus().countCacheSize).toBeGreaterThan(0);

            // Counting the already-cached phrase hits the JS cache without even reloading WASM!
            const cachedCountRes = await openRawHttpRequest(`${baseUrl}/api/tokenizers/openai/count?model=gpt-4`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'user', content: 'Residency cache check phrase' }]),
            });
            expect(JSON.parse(cachedCountRes.body.toString('utf8')).token_count).toBe(firstCount);
            expect(getTokenizerResidencyStatus().activeCount).toBe(0);

            // Next request for uncached text transparently reloads the WASM encoder.
            const reloaded = getTiktokenTokenizer('gpt-4');
            expect(reloaded).not.toBe(gpt4);
            expect(reloaded.encode('fresh reload').length).toBeGreaterThan(0);
            expect(getTokenizerResidencyStatus().activeKeys).toEqual(['tiktoken:cl100k_base']);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('keeps a digest and the count in the token count cache, never the text', async () => {
        const app = express();
        app.use(express.json());
        app.use('/api/tokenizers', tokenizersRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const countTokens = async (model, text) => {
            const response = await openRawHttpRequest(`${baseUrl}/api/tokenizers/openai/count?model=${model}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'user', content: text }]),
            });
            return JSON.parse(response.body.toString('utf8')).token_count;
        };

        const storedKeys = [];
        const originalSet = Map.prototype.set;
        const setSpy = jest.spyOn(Map.prototype, 'set').mockImplementation(function (key, value) {
            if (typeof key === 'string') {
                storedKeys.push(key);
            }
            return originalSet.call(this, key, value);
        });

        try {
            // One request per cached code path: Tiktoken values, the Claude web tokenizer and Sentencepiece.
            for (const model of ['gpt-4', 'claude', 'llama']) {
                const text = `private chat line for ${model} `.repeat(200);
                const sizeBefore = getTokenizerResidencyStatus().countCacheSize;

                const firstCount = await countTokens(model, text);
                expect(firstCount).toBeGreaterThan(0);
                expect(getTokenizerResidencyStatus().countCacheSize).toBeGreaterThan(sizeBefore);
                expect(storedKeys.filter(key => key.includes('private chat line'))).toEqual([]);

                const cacheKeys = storedKeys.filter(key => key.includes('\0'));
                expect(cacheKeys.length).toBeGreaterThan(0);
                for (const key of cacheKeys) {
                    expect(key.length).toBeLessThan(128);
                }

                disposeAllTokenizers();
                expect(await countTokens(model, text)).toBe(firstCount);
                expect(getTokenizerResidencyStatus().activeCount).toBe(0);
            }
        } finally {
            setSpy.mockRestore();
            await new Promise(resolve => server.close(resolve));
        }
    }, 60_000);

    test('disposes SentencePieceProcessor and ClaudeTokenizer WASM instances cleanly and reloads on demand', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        tokenizerResidencyManager.configure({ maxActive: 1, idleTtlMs: 300_000 });

        const claudeWrapper = getWebTokenizer('claude');
        const claudeFirst = await claudeWrapper.get();
        expect(claudeFirst).toBeTruthy();
        const claudeFreeSpy = jest.spyOn(claudeFirst.tokenizer, 'free');
        expect(getTokenizerResidencyStatus().activeKeys).toEqual(['web:claude']);

        const spWrapper = getSentencepiceTokenizer('llama');
        const spFirst = await spWrapper.get();
        expect(spFirst).toBeTruthy();
        expect(claudeFreeSpy).toHaveBeenCalledTimes(1);
        expect(getTokenizerResidencyStatus().activeKeys).toEqual(['sp:llama']);

        const deleteSpy = jest.spyOn(spFirst.processor, 'delete');
        disposeAllTokenizers();
        expect(deleteSpy).toHaveBeenCalledTimes(1);
        expect(spFirst.processor).toBeNull();
        expect(spFirst.sentencepiece).toBeNull();
        expect(getTokenizerResidencyStatus().activeCount).toBe(0);

        const claudeReloaded = await claudeWrapper.get();
        expect(claudeReloaded).not.toBe(claudeFirst);
        expect(claudeReloaded.encode('hello world').length).toBeGreaterThan(0);
    }, 30_000);

    // With one resident tokenizer every request for another tokenizer evicts and frees the instance
    // that the request before it loaded. A handler that waits for a later task between get() and its
    // last use would call a freed WASM object, which throws, and the handler turns the throw into an
    // empty answer and a console.error. The routes start from separate tasks, so only such a wait
    // lets the requests interleave.
    test('concurrent requests for different tokenizers never call an instance that another request evicted', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        tokenizerResidencyManager.configure({ maxActive: 1, idleTtlMs: 300_000 });

        const app = express();
        app.use(express.json());
        app.use('/api/tokenizers', tokenizersRouter);
        const server = await new Promise(resolve => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const encode = async name => {
            const response = await openRawHttpRequest(`${baseUrl}/api/tokenizers/${name}/encode`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: 'Residency interleaving check phrase for every tokenizer family' }),
            });
            return JSON.parse(response.body.toString('utf8'));
        };

        // Sentencepiece, web tokenizers (one of them the Claude wrapper) and Tiktoken.
        const names = ['llama', 'mistral', 'claude', 'llama3', 'gpt2'];

        try {
            const expectedCounts = {};
            for (const name of names) {
                const answer = await encode(name);
                expect(answer.count).toBeGreaterThan(0);
                expectedCounts[name] = answer.count;
            }

            const rounds = 4;
            const requested = Array.from({ length: rounds * names.length }, (_, index) => names[(index + Math.floor(index / names.length)) % names.length]);
            const answers = await Promise.all(requested.map(name => encode(name)));

            expect(answers.map((answer, index) => [requested[index], answer.count, answer.ids.length])).toEqual(
                requested.map(name => [name, expectedCounts[name], expectedCounts[name]]),
            );
            expect(errorSpy.mock.calls).toEqual([]);
            expect(getTokenizerResidencyStatus().activeCount).toBeLessThanOrEqual(1);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    }, 60_000);
});
