import fs from 'node:fs';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import {
    createLoopbackNetworkGuard,
    initContractConfig,
    startContractApp,
} from '../../support/util/lower-risk-contract-harness.js';

const { default: actualNodeFetch } = await import('node-fetch');

let app = null;

const networkGuard = createLoopbackNetworkGuard({
    getFakeServer: () => null,
    getAllowedPorts: () => [app?.port],
    actualNodeFetch,
});
networkGuard.setBlockExternal(true);

const nodeFetchSpy = jest.fn((...args) => networkGuard.guardedNodeFetch(...args));
const getPipelineMock = jest.fn();

await jest.unstable_mockModule('node-fetch', () => ({
    default: nodeFetchSpy,
}));

await jest.unstable_mockModule('../../../src/transformers.js', () => ({
    getPipeline: getPipelineMock,
    default: {
        getPipeline: getPipelineMock,
    },
}));

const contractConfig = await initContractConfig('sillybunny-vectors-transformers-cfg-');

const { getTransformersVector, getTransformersBatchVector } = await import('../../../src/vectors/embedding.js');
const { router: vectorsRouter } = await import('../../../src/endpoints/vectors.js');

afterAll(() => {
    networkGuard.restore();
    contractConfig.cleanup();
});

const DETERMINISTIC_EMBEDDINGS = new Map([
    ['dragon lore and fire breathing', [1, 0, 0, 0]],
    ['dragon scales and ancient wings', [Math.SQRT1_2, Math.SQRT1_2, 0, 0]],
    ['ocean tides and coral reefs', [0, 0, 1, 0]],
    ['fire breathing dragon', [1, 0, 0, 0]],
]);

function createDeterministicPipe(overrides = new Map()) {
    return jest.fn(async (text, _options) => {
        const vector = overrides.get(text) ?? DETERMINISTIC_EMBEDDINGS.get(text) ?? [0, 0, 0, 1];
        return { data: new Float32Array(vector) };
    });
}

describe('Transformers vector embedding unit contracts', () => {
    beforeEach(() => {
        getPipelineMock.mockReset();
        nodeFetchSpy.mockClear();
    });

    describe('getTransformersVector', () => {
        test('loads the feature-extraction pipeline, invokes mean-pooled normalized extraction, and returns a plain number array', async () => {
            const rawTensor = new Float32Array([0.25, -0.5, 0.75, 1.0]);
            const pipeMock = jest.fn(async () => ({ data: rawTensor }));
            getPipelineMock.mockResolvedValue(pipeMock);

            const vector = await getTransformersVector('embed this passage');

            expect(getPipelineMock).toHaveBeenCalledTimes(1);
            expect(getPipelineMock).toHaveBeenCalledWith('feature-extraction');
            expect(pipeMock).toHaveBeenCalledTimes(1);
            expect(pipeMock).toHaveBeenCalledWith('embed this passage', { pooling: 'mean', normalize: true });
            expect(Array.isArray(vector)).toBe(true);
            expect(vector instanceof Float32Array).toBe(false);
            expect(vector).toEqual(Array.from(rawTensor));
            expect(nodeFetchSpy).not.toHaveBeenCalled();
        });

        test('propagates pipeline loading failures', async () => {
            getPipelineMock.mockRejectedValue(new Error('model load failed'));

            await expect(getTransformersVector('hello')).rejects.toThrow('model load failed');
            expect(getPipelineMock).toHaveBeenCalledWith('feature-extraction');
        });

        test('propagates pipeline execution failures', async () => {
            const pipeMock = jest.fn(async () => {
                throw new Error('onnx execution failed');
            });
            getPipelineMock.mockResolvedValue(pipeMock);

            await expect(getTransformersVector('hello')).rejects.toThrow('onnx execution failed');
            expect(pipeMock).toHaveBeenCalledWith('hello', { pooling: 'mean', normalize: true });
        });
    });

    describe('getTransformersBatchVector', () => {
        test('embeds multiple texts in order and returns plain number arrays', async () => {
            const callOrder = [];
            const vectorsByText = new Map([
                ['first', [1, 0, 0]],
                ['second', [0, 1, 0]],
                ['third', [0, 0, 1]],
            ]);
            const pipeMock = jest.fn(async (text) => {
                callOrder.push(text);
                return { data: new Float32Array(vectorsByText.get(text)) };
            });
            getPipelineMock.mockResolvedValue(pipeMock);

            const vectors = await getTransformersBatchVector(['first', 'second', 'third']);

            expect(callOrder).toEqual(['first', 'second', 'third']);
            expect(vectors).toEqual([
                [1, 0, 0],
                [0, 1, 0],
                [0, 0, 1],
            ]);
            for (const vector of vectors) {
                expect(Array.isArray(vector)).toBe(true);
                expect(vector instanceof Float32Array).toBe(false);
            }
            expect(pipeMock).toHaveBeenCalledTimes(3);
            expect(pipeMock).toHaveBeenNthCalledWith(1, 'first', { pooling: 'mean', normalize: true });
            expect(pipeMock).toHaveBeenNthCalledWith(2, 'second', { pooling: 'mean', normalize: true });
            expect(pipeMock).toHaveBeenNthCalledWith(3, 'third', { pooling: 'mean', normalize: true });
        });

        test('returns an empty array without invoking getPipeline when given an empty list', async () => {
            const vectors = await getTransformersBatchVector([]);

            expect(vectors).toEqual([]);
            expect(getPipelineMock).not.toHaveBeenCalled();
        });

        test('propagates mid-batch errors without swallowing them', async () => {
            const pipeMock = jest.fn(async (text) => {
                if (text === 'bad-chunk') {
                    throw new Error('bad chunk tensor error');
                }
                return { data: new Float32Array([1, 0]) };
            });
            getPipelineMock.mockResolvedValue(pipeMock);

            await expect(getTransformersBatchVector(['ok-chunk', 'bad-chunk', 'never-reached']))
                .rejects.toThrow('bad chunk tensor error');
            expect(pipeMock).toHaveBeenCalledTimes(2);
            expect(pipeMock.mock.calls.map(([text]) => text)).toEqual(['ok-chunk', 'bad-chunk']);
        });
    });
});

describe('Vectors endpoint round-trip with transformers source', () => {
    beforeAll(async () => {
        app = await startContractApp({
            routes: [['/api/vector', vectorsRouter]],
            tempPrefix: 'sillybunny-vectors-transformers-',
            skipConfigInit: true,
        });
    });

    beforeEach(() => {
        getPipelineMock.mockReset();
        nodeFetchSpy.mockClear();
        app.resetUser();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        await app?.close();
    });

    test('runs insert, list, ranked similarity query, threshold filtering, and delete against real Vectra with zero outbound HTTP calls', async () => {
        const pipeMock = createDeterministicPipe();
        getPipelineMock.mockResolvedValue(pipeMock);

        const collectionId = 'transformers-roundtrip';
        const insertRes = await app.postJson('/api/vector/insert', {
            collectionId,
            source: 'transformers',
            items: [
                { hash: 101, text: 'dragon lore and fire breathing', index: 0 },
                { hash: 102, text: 'dragon scales and ancient wings', index: 1 },
                { hash: 103, text: 'ocean tides and coral reefs', index: 2 },
            ],
        });
        expect(insertRes.status).toBe(200);
        expect(getPipelineMock).toHaveBeenCalledWith('feature-extraction');
        expect(pipeMock.mock.calls).toEqual([
            ['dragon lore and fire breathing', { pooling: 'mean', normalize: true }],
            ['dragon scales and ancient wings', { pooling: 'mean', normalize: true }],
            ['ocean tides and coral reefs', { pooling: 'mean', normalize: true }],
        ]);

        const collectionRoot = path.join(app.directories.vectors, 'transformers', collectionId);
        expect(fs.existsSync(collectionRoot)).toBe(true);

        const listRes = await app.postJson('/api/vector/list', {
            collectionId,
            source: 'transformers',
        });
        expect(listRes.status).toBe(200);
        expect(listRes.json).toHaveLength(3);
        expect(new Set(listRes.json)).toEqual(new Set([101, 102, 103]));

        const mediumThresholdQuery = await app.postJson('/api/vector/query', {
            collectionId,
            source: 'transformers',
            searchText: 'fire breathing dragon',
            topK: 3,
            threshold: 0.5,
        });
        expect(mediumThresholdQuery.status).toBe(200);
        expect(mediumThresholdQuery.json.hashes.slice(0, 2)).toEqual([101, 102]);
        expect(mediumThresholdQuery.json.metadata).toEqual([
            { hash: 101, text: 'dragon lore and fire breathing', index: 0 },
            { hash: 102, text: 'dragon scales and ancient wings', index: 1 },
        ]);

        const strictThresholdQuery = await app.postJson('/api/vector/query', {
            collectionId,
            source: 'transformers',
            searchText: 'fire breathing dragon',
            topK: 3,
            threshold: 0.9,
        });
        expect(strictThresholdQuery.status).toBe(200);
        expect(strictThresholdQuery.json.metadata).toEqual([
            { hash: 101, text: 'dragon lore and fire breathing', index: 0 },
        ]);

        const deleteRes = await app.postJson('/api/vector/delete', {
            collectionId,
            source: 'transformers',
            hashes: [101],
        });
        expect(deleteRes.status).toBe(200);

        const listAfterDelete = await app.postJson('/api/vector/list', {
            collectionId,
            source: 'transformers',
        });
        expect(listAfterDelete.status).toBe(200);
        expect(listAfterDelete.json).toHaveLength(2);
        expect(listAfterDelete.json).not.toContain(101);
        expect(new Set(listAfterDelete.json)).toEqual(new Set([102, 103]));

        const queryAfterDelete = await app.postJson('/api/vector/query', {
            collectionId,
            source: 'transformers',
            searchText: 'fire breathing dragon',
            topK: 3,
            threshold: 0.5,
        });
        expect(queryAfterDelete.status).toBe(200);
        expect(queryAfterDelete.json.metadata).toEqual([
            { hash: 102, text: 'dragon scales and ancient wings', index: 1 },
        ]);
        expect(nodeFetchSpy).not.toHaveBeenCalled();
    });

    test('batches inserts above ten items across getTransformersBatchVector calls', async () => {
        const overrides = new Map();
        const items = Array.from({ length: 12 }, (_, index) => {
            const text = `batch-doc-${index}`;
            overrides.set(text, [index === 11 ? 1 : 0, index === 11 ? 0 : 1, 0, 0]);
            return { hash: 500 + index, text, index };
        });
        overrides.set('find-last-doc', [1, 0, 0, 0]);

        const pipeMock = createDeterministicPipe(overrides);
        getPipelineMock.mockResolvedValue(pipeMock);

        const insertRes = await app.postJson('/api/vector/insert', {
            collectionId: 'transformers-batched',
            source: 'transformers',
            items,
        });
        expect(insertRes.status).toBe(200);
        expect(pipeMock).toHaveBeenCalledTimes(12);
        expect(pipeMock.mock.calls.map(([text]) => text)).toEqual(items.map(item => item.text));

        const listRes = await app.postJson('/api/vector/list', {
            collectionId: 'transformers-batched',
            source: 'transformers',
        });
        expect(listRes.status).toBe(200);
        expect(listRes.json).toHaveLength(12);

        const queryRes = await app.postJson('/api/vector/query', {
            collectionId: 'transformers-batched',
            source: 'transformers',
            searchText: 'find-last-doc',
            topK: 1,
            threshold: 0.9,
        });
        expect(queryRes.status).toBe(200);
        expect(queryRes.json.metadata).toEqual([{ hash: 511, text: 'batch-doc-11', index: 11 }]);
        expect(nodeFetchSpy).not.toHaveBeenCalled();
    });

    test('falls back to transformers when source is an empty string', async () => {
        const pipeMock = createDeterministicPipe();
        getPipelineMock.mockResolvedValue(pipeMock);

        const insertRes = await app.postJson('/api/vector/insert', {
            collectionId: 'default-source-fallback',
            source: '',
            items: [{ hash: 701, text: 'dragon lore and fire breathing', index: 0 }],
        });
        expect(insertRes.status).toBe(200);

        const queryRes = await app.postJson('/api/vector/query', {
            collectionId: 'default-source-fallback',
            source: '',
            searchText: 'fire breathing dragon',
            topK: 1,
            threshold: 0.9,
        });
        expect(queryRes.status).toBe(200);
        expect(queryRes.json.metadata).toEqual([{ hash: 701, text: 'dragon lore and fire breathing', index: 0 }]);
        expect(fs.existsSync(path.join(app.directories.vectors, 'transformers', 'default-source-fallback'))).toBe(true);
        expect(nodeFetchSpy).not.toHaveBeenCalled();
    });

    test('returns 500 on insert when getPipeline rejects', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        getPipelineMock.mockRejectedValue(new Error('pipeline download disabled'));

        const res = await app.postJson('/api/vector/insert', {
            collectionId: 'transformers-load-error',
            source: 'transformers',
            items: [{ hash: 901, text: 'dragon lore and fire breathing', index: 0 }],
        });

        expect(res.status).toBe(500);
        expect(nodeFetchSpy).not.toHaveBeenCalled();
    });

    test('returns 500 on query when pipeline execution throws', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const basePipe = createDeterministicPipe();
        const failingOnQueryPipe = jest.fn(async (text, options) => {
            if (text === 'trigger-failure') {
                throw new Error('pipeline inference crash');
            }
            return basePipe(text, options);
        });
        getPipelineMock.mockResolvedValue(failingOnQueryPipe);

        const insertRes = await app.postJson('/api/vector/insert', {
            collectionId: 'transformers-query-error',
            source: 'transformers',
            items: [{ hash: 902, text: 'dragon lore and fire breathing', index: 0 }],
        });
        expect(insertRes.status).toBe(200);

        const queryRes = await app.postJson('/api/vector/query', {
            collectionId: 'transformers-query-error',
            source: 'transformers',
            searchText: 'trigger-failure',
            topK: 1,
            threshold: 0.5,
        });

        expect(queryRes.status).toBe(500);
        expect(nodeFetchSpy).not.toHaveBeenCalled();
    });
});
