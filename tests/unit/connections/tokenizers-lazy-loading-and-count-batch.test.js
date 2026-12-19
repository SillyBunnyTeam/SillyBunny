/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import '../../../src/fetch-patch.js';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
const defaultDataRoot = path.join(repoRoot, 'data');

const environment = {
    SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true',
    SILLYTAVERN_PERFORMANCE_MEMORYCACHECAPACITY: '100mb',
    SILLYTAVERN_GIT_BACKEND: 'auto',
    SILLYTAVERN_EXTENSIONS_ENABLED: 'true',
};
const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
Object.assign(process.env, environment);
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = defaultDataRoot;
const {
    router: tokenizersRouter,
    getTiktokenTokenizer,
    getSentencepiceTokenizer,
    getWebTokenizer,
} = await import('../../../src/endpoints/tokenizers.js');

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.chdir(originalWorkingDirectory);
});

describe('hot APIs: tokenizers lazy loading, coalescing, encoding cache, LRU, and count-batch', () => {
    let server;
    let baseUrl;

    beforeAll(async () => {
        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use('/api/tokenizers', tokenizersRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
    });

    async function post(route, body) {
        const res = await fetch(`${baseUrl}/api/tokenizers${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        return {
            status: res.status,
            body: await res.json(),
        };
    }

    test('importing tokenizers.js does not eagerly load tiktoken, web-tokenizers, sentencepiece-js, or anthropic tokenizer', () => {
        const tokenizersUrl = pathToFileURL(path.join(repoRoot, 'src', 'endpoints', 'tokenizers.js')).href;
        const utilUrl = pathToFileURL(path.join(repoRoot, 'src', 'util.js')).href;
        const configPath = path.join(repoRoot, 'default', 'config.yaml');
        const script = [
            'import { createRequire } from "node:module";',
            `const { setConfigFilePath } = await import(${JSON.stringify(utilUrl)});`,
            `setConfigFilePath(${JSON.stringify(configPath)});`,
            `await import(${JSON.stringify(tokenizersUrl)});`,
            'const req = createRequire(import.meta.url);',
            'const loaded = Object.keys(req.cache).filter(k => /tiktoken|web-tokenizers|sentencepiece-js|@anthropic-ai[\\\\/]tokenizer/.test(k));',
            'console.log(JSON.stringify({ loaded }));',
        ].join('\n');

        const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
            cwd: repoRoot,
            encoding: 'utf8',
        });
        const parsed = JSON.parse(stdout.trim());
        expect(parsed.loaded).toEqual([]);
    });

    test('keys Tiktoken tokenizer cache by canonical encoding rather than model name', () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});

        const o1 = getTiktokenTokenizer('o1');
        const gpt4o = getTiktokenTokenizer('gpt-4o');
        const gpt4 = getTiktokenTokenizer('gpt-4');
        const gpt35 = getTiktokenTokenizer('gpt-3.5-turbo');

        expect(o1).toBe(gpt4o);
        expect(gpt4).toBe(gpt35);
        expect(o1).not.toBe(gpt4);
    });

    test('coalesces concurrent SentencePieceTokenizer.get() and WebTokenizer.get() calls via #loadPromise', async () => {
        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        const readFileSpy = jest.spyOn(fs.promises, 'readFile');

        const spTokenizer = getSentencepiceTokenizer('llama');
        const spResults = await Promise.all([spTokenizer.get(), spTokenizer.get(), spTokenizer.get()]);
        expect(spResults[0]).toBeTruthy();
        expect(spResults[1]).toBe(spResults[0]);
        expect(spResults[2]).toBe(spResults[0]);
        const llamaInstantiations = infoSpy.mock.calls.filter(
            args => args[0] === 'Instantiated the tokenizer for' && args[1] === 'llama',
        );
        expect(llamaInstantiations.length).toBe(1);

        const webTokenizer = getWebTokenizer('llama3');
        const webResults = await Promise.all([webTokenizer.get(), webTokenizer.get(), webTokenizer.get()]);
        expect(webResults[0]).toBeTruthy();
        expect(webResults[1]).toBe(webResults[0]);
        expect(webResults[2]).toBe(webResults[0]);
        const llama3Reads = readFileSpy.mock.calls.filter(args => String(args[0]).includes('llama3.json'));
        expect(llama3Reads.length).toBe(1);
    }, 30_000);

    test('validates POST /api/tokenizers/count-batch inputs and enforces caps', async () => {
        expect((await post('/count-batch', [])).status).toBe(400);
        expect((await post('/count-batch', { model: 'gpt-4o', texts: 'not-an-array' })).status).toBe(400);
        expect((await post('/count-batch', { model: 123, texts: ['ok'] })).status).toBe(400);
        expect((await post('/count-batch', { model: 'gpt-4o', texts: ['ok', 42] })).status).toBe(400);
        expect((await post('/count-batch', { model: 'gpt-4o', texts: new Array(501).fill('a') })).status).toBe(400);
        expect((await post('/count-batch', { model: 'gpt-4o', texts: ['x'.repeat(500_001)] })).status).toBe(400);

        const empty = await post('/count-batch', { model: 'gpt-4o', texts: [] });
        expect(empty).toEqual({ status: 200, body: { counts: [] } });
    });

    test('POST /api/tokenizers/count-batch shares LRU cache across models with the same encoding and deduplicates in-flight duplicates', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {});

        const o200kTokenizer = getTiktokenTokenizer('gpt-4o');
        const encodeSpy = jest.spyOn(o200kTokenizer, 'encode');

        const uniqueA = 'perf-lru-alpha-sentence-12345';
        const uniqueB = 'perf-lru-beta-sentence-67890';

        // Duplicate entries in one batch + concurrent request for the same text should only encode each unique text once.
        const [batchOne, batchConcurrent] = await Promise.all([
            post('/count-batch', { model: 'gpt-4o', texts: [uniqueA, uniqueB, uniqueA] }),
            post('/count-batch', { model: 'o1', texts: [uniqueA, uniqueB] }),
        ]);

        expect(batchOne.status).toBe(200);
        expect(batchConcurrent.status).toBe(200);
        expect(batchOne.body.counts.length).toBe(3);
        expect(batchOne.body.counts[0]).toBe(batchOne.body.counts[2]);
        expect(batchConcurrent.body.counts).toEqual([batchOne.body.counts[0], batchOne.body.counts[1]]);
        expect(encodeSpy).toHaveBeenCalledTimes(2);

        // Subsequent call under a different model name sharing o200k_base hits LRU with 0 encode calls.
        encodeSpy.mockClear();
        const cachedHit = await post('/count-batch', { model: 'gpt-5', texts: [uniqueB, uniqueA] });
        expect(cachedHit.status).toBe(200);
        expect(cachedHit.body.counts).toEqual([batchOne.body.counts[1], batchOne.body.counts[0]]);
        expect(encodeSpy).not.toHaveBeenCalled();
    });

    test('preserves exact encode/chunks output on hot-loop Tiktoken and single-pass SentencePiece endpoints', async () => {
        const sample = 'Hello SillyBunny! Line 1.\nLine 2 with emojis 🐰 and symbols [INST].';

        const gpt2Res = await post('/gpt2/encode', { text: sample });
        expect(gpt2Res.status).toBe(200);
        const gpt2Tokenizer = getTiktokenTokenizer('gpt2');
        const expectedIds = Array.from(gpt2Tokenizer.encode(sample));
        const decoder = new TextDecoder();
        const expectedChunks = expectedIds.map(id => decoder.decode(gpt2Tokenizer.decode(new Uint32Array([id]))));
        expect(gpt2Res.body.ids).toEqual(expectedIds);
        expect(gpt2Res.body.count).toBe(expectedIds.length);
        expect(gpt2Res.body.chunks).toEqual(expectedChunks);

        const gpt2Decoded = await post('/gpt2/decode', { ids: gpt2Res.body.ids });
        expect(gpt2Decoded.status).toBe(200);
        expect(gpt2Decoded.body.text).toBe(sample);

        const llamaRes = await post('/llama/encode', { text: sample });
        expect(llamaRes.status).toBe(200);
        const llamaInstance = await getSentencepiceTokenizer('llama').get();
        expect(llamaRes.body.ids).toEqual(llamaInstance.encodeIds(sample));
        expect(llamaRes.body.chunks).toEqual(llamaInstance.encodePieces(sample));
        expect(llamaRes.body.count).toBe(llamaRes.body.ids.length);

        const batchSp = await post('/count-batch', { model: 'llama', texts: [sample, 'short'] });
        expect(batchSp.status).toBe(200);
        expect(batchSp.body.counts[0]).toBe(llamaRes.body.count);
        expect(batchSp.body.counts[1]).toBe(llamaInstance.encodeIds('short').length);
    }, 30_000);

    test('POST /api/tokenizers/count-batch isolates disallowed Tiktoken special tokens to per-entry fallback and normalizes model case', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const o200k = getTiktokenTokenizer('gpt-4o');
        const normalA = 'The quick brown fox jumps over the lazy dog.';
        const special = 'prefix <|endoftext|> suffix';
        const normalB = 'Another completely ordinary sentence with exact token count!';

        const res = await post('/count-batch', {
            model: 'gpt-4o',
            texts: [normalA, special, normalB],
        });
        expect(res.status).toBe(200);
        expect(res.body.counts[0]).toBe(o200k.encode(normalA).length);
        expect(res.body.counts[1]).toBe(Math.ceil(Buffer.byteLength(special, 'utf8') / 3.35));
        expect(res.body.counts[2]).toBe(o200k.encode(normalB).length);

        const gpt2 = getTiktokenTokenizer('gpt2');
        const upperGpt2 = await post('/count-batch', { model: 'GPT2', texts: [normalA] });
        expect(upperGpt2.status).toBe(200);
        expect(upperGpt2.body.counts).toEqual([gpt2.encode(normalA).length]);
    });

    describe('answers that a count is an estimate', () => {
        const guesstimateOf = text => Math.ceil(Buffer.byteLength(text, 'utf8') / 3.35);
        const messages = [
            { role: 'user', content: 'A first ordinary message.' },
            { role: 'assistant', content: 'A second ordinary message.' },
        ];

        beforeEach(() => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            jest.spyOn(console, 'error').mockImplementation(() => {});
        });

        test('count-batch names the entry that fell back to an estimate, and leaves exact answers as they were', async () => {
            const o200k = getTiktokenTokenizer('gpt-4o');
            const exact = ['The quick brown fox jumps over the lazy dog.', 'Another ordinary sentence.'];
            const special = 'prefix <|endoftext|> suffix';

            const mixed = await post('/count-batch', { model: 'gpt-4o', texts: [exact[0], special, exact[1]] });
            expect(mixed.status).toBe(200);
            expect(mixed.body.counts).toEqual([o200k.encode(exact[0]).length, guesstimateOf(special), o200k.encode(exact[1]).length]);
            expect(mixed.body.estimated).toEqual([false, true, false]);

            const allExact = await post('/count-batch', { model: 'gpt-4o', texts: exact });
            expect(allExact.body).toEqual({ counts: exact.map(text => o200k.encode(text).length) });
        });

        test('count-batch names every entry when the tokenizer cannot be loaded', async () => {
            jest.spyOn(getSentencepiceTokenizer('llama'), 'get').mockResolvedValue(null);

            const unavailable = await post('/count-batch', { model: 'llama', texts: ['alpha beta', 'gamma'] });
            expect(unavailable.body).toEqual({
                counts: [guesstimateOf('alpha beta'), guesstimateOf('gamma')],
                estimated: [true, true],
            });
        });

        test('count-batch names every entry when counting the batch fails', async () => {
            jest.spyOn(getWebTokenizer('llama3'), 'get').mockRejectedValue(new Error('boom'));

            const failed = await post('/count-batch', { model: 'llama3', texts: ['alpha beta', 'gamma'] });
            expect(failed.body).toEqual({
                counts: [guesstimateOf('alpha beta'), guesstimateOf('gamma')],
                estimated: [true, true],
            });
        });

        test('per_message leaves an exact answer as it was', async () => {
            const o200k = getTiktokenTokenizer('gpt-4o');
            const result = await post('/openai/count?model=gpt-4o&per_message=1', messages);
            expect(result.status).toBe(200);
            expect(Object.keys(result.body)).toEqual(['token_counts']);
            expect(result.body.token_counts).toHaveLength(2);
            for (const count of result.body.token_counts) {
                expect(count).toBeGreaterThan(o200k.encode('A first ordinary message.').length);
            }
        });

        test('per_message names the message that Tiktoken could not count in full', async () => {
            const result = await post('/openai/count?model=gpt-4o&per_message=1', [
                messages[0],
                { role: 'user', content: 'prefix <|endoftext|> suffix' },
            ]);
            expect(result.status).toBe(200);
            expect(result.body.estimated).toEqual([false, true]);
        });

        test('per_message names every message when the tokenizer cannot be loaded', async () => {
            jest.spyOn(getWebTokenizer('llama3'), 'get').mockResolvedValue(null);

            const result = await post('/openai/count?model=llama3&per_message=1', messages);
            expect(result.body).toEqual({
                token_counts: messages.map(message => guesstimateOf(JSON.stringify(message))),
                estimated: [true, true],
            });
        });

        test('per_message names every message when a Sentencepiece tokenizer cannot be loaded', async () => {
            jest.spyOn(getSentencepiceTokenizer('llama'), 'get').mockResolvedValue(null);

            const result = await post('/openai/count?model=llama&per_message=1', messages);
            expect(result.status).toBe(200);
            expect(result.body.token_counts).toHaveLength(2);
            expect(result.body.estimated).toEqual([true, true]);
        });

        test('the total count of /openai/count keeps its answer when exact and marks fallback estimates', async () => {
            const exact = await post('/openai/count?model=gpt-4o', messages);
            expect(Object.keys(exact.body)).toEqual(['token_count']);

            const special = await post('/openai/count?model=gpt-4o', [{ role: 'user', content: 'prefix <|endoftext|> suffix' }]);
            expect(special.status).toBe(200);
            expect(special.body.estimated).toBe(true);
            expect(typeof special.body.token_count).toBe('number');

            const spSpy = jest.spyOn(getSentencepiceTokenizer('llama'), 'get').mockResolvedValue(null);
            try {
                const unavailableSp = await post('/openai/count?model=llama', [messages[0]]);
                expect(unavailableSp.status).toBe(200);
                expect(unavailableSp.body.estimated).toBe(true);
            } finally {
                spSpy.mockRestore();
            }

            const webSpy = jest.spyOn(getWebTokenizer('llama3'), 'get').mockResolvedValue(null);
            try {
                const unavailableWeb = await post('/openai/count?model=llama3', [messages[0]]);
                expect(unavailableWeb.status).toBe(200);
                expect(unavailableWeb.body).toEqual({
                    token_count: guesstimateOf(JSON.stringify([messages[0]])),
                    estimated: true,
                });
            } finally {
                webSpy.mockRestore();
            }
        });

        test('/encode endpoints omit estimated when exact and set estimated: true on unavailable or failed encodes', async () => {
            const exactLlama = await post('/llama/encode', { text: 'ordinary sentence' });
            expect(exactLlama.status).toBe(200);
            expect(exactLlama.body.count).toBeGreaterThan(0);
            expect(exactLlama.body.estimated).toBeUndefined();

            const spSpy = jest.spyOn(getSentencepiceTokenizer('llama'), 'get').mockResolvedValue(null);
            try {
                const unavailableSp = await post('/llama/encode', { text: 'ordinary sentence' });
                expect(unavailableSp.status).toBe(200);
                expect(unavailableSp.body).toMatchObject({
                    ids: [],
                    count: guesstimateOf('ordinary sentence'),
                    estimated: true,
                });
            } finally {
                spSpy.mockRestore();
            }

            const spThrowSpy = jest.spyOn(getSentencepiceTokenizer('llama'), 'encodeWithChunks').mockImplementation(() => {
                throw new Error('encode boom');
            });
            try {
                const failedSp = await post('/llama/encode', { text: 'ordinary sentence' });
                expect(failedSp.status).toBe(200);
                expect(failedSp.body).toEqual({
                    ids: [],
                    count: 0,
                    chunks: [],
                    estimated: true,
                });
            } finally {
                spThrowSpy.mockRestore();
            }

            const webSpy = jest.spyOn(getWebTokenizer('llama3'), 'get').mockResolvedValue(null);
            try {
                const unavailableWeb = await post('/llama3/encode', { text: 'ordinary sentence' });
                expect(unavailableWeb.status).toBe(200);
                expect(unavailableWeb.body).toEqual({
                    ids: [],
                    count: 0,
                    chunks: [],
                    estimated: true,
                });
            } finally {
                webSpy.mockRestore();
            }

            const specialGpt2 = await post('/gpt2/encode', { text: 'prefix <|endoftext|> suffix' });
            expect(specialGpt2.status).toBe(200);
            expect(specialGpt2.body).toEqual({
                ids: [],
                count: 0,
                chunks: [],
                estimated: true,
            });

            const specialOpenai = await post('/openai/encode?model=gpt-4o', { text: 'prefix <|endoftext|> suffix' });
            expect(specialOpenai.status).toBe(200);
            expect(specialOpenai.body).toEqual({
                ids: [],
                count: 0,
                chunks: [],
                estimated: true,
            });
        });
    });
});
