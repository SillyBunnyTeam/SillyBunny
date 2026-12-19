import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
const setAdditionalHeadersByTypeMock = jest.fn();

jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../../../src/additional-headers.js', () => ({
    setAdditionalHeadersByType: setAdditionalHeadersByTypeMock,
}));

const { getLlamaCppBatchVector, getLlamaCppVector } = await import('../../../src/vectors/llamacpp-vectors.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..');

describe('llama.cpp vector model ID support (ST #6171)', () => {
    const fakeDirs = { root: '/tmp/user-dirs' };

    beforeEach(() => {
        fetchMock.mockReset();
        setAdditionalHeadersByTypeMock.mockReset();
    });

    test('omits model from the JSON payload when model is empty and trims trailing /v1', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: [
                    { index: 1, embedding: [0.3, 0.4] },
                    { index: 0, embedding: [0.1, 0.2] },
                ],
            }),
        });

        const vectors = await getLlamaCppBatchVector(['alpha', 'beta'], 'http://127.0.0.1:8080/v1', '', fakeDirs);

        expect(vectors).toEqual([[0.1, 0.2], [0.3, 0.4]]);
        expect(setAdditionalHeadersByTypeMock).toHaveBeenCalledWith(expect.any(Object), 'llamacpp', 'http://127.0.0.1:8080/v1', fakeDirs);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [url, options] = fetchMock.mock.calls[0];
        expect(String(url)).toBe('http://127.0.0.1:8080/v1/embeddings');
        const parsedBody = JSON.parse(options.body);
        expect(parsedBody).toEqual({ input: ['alpha', 'beta'] });
        expect(Object.hasOwn(parsedBody, 'model')).toBe(false);
    });

    test('includes model in the JSON payload when provided', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: [{ index: 0, embedding: [0.5, 0.6] }],
            }),
        });

        const vectors = await getLlamaCppBatchVector(['hello'], 'http://127.0.0.1:8080', 'nomic-embed-text-v1.5', fakeDirs);

        expect(vectors).toEqual([[0.5, 0.6]]);
        const [, options] = fetchMock.mock.calls[0];
        expect(JSON.parse(options.body)).toEqual({
            input: ['hello'],
            model: 'nomic-embed-text-v1.5',
        });
    });

    test('getLlamaCppVector forwards model and directories to the batch function', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: [{ index: 0, embedding: [0.9, 0.8, 0.7] }],
            }),
        });

        const vector = await getLlamaCppVector('single chunk', 'http://127.0.0.1:8080', 'bge-m3', fakeDirs);

        expect(vector).toEqual([0.9, 0.8, 0.7]);
        expect(setAdditionalHeadersByTypeMock).toHaveBeenCalledWith(expect.any(Object), 'llamacpp', 'http://127.0.0.1:8080', fakeDirs);
        const [, options] = fetchMock.mock.calls[0];
        expect(JSON.parse(options.body)).toEqual({
            input: ['single chunk'],
            model: 'bge-m3',
        });
    });

    test('wires llamacpp_model into the client extension and the settings template', () => {
        const clientSource = fs.readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'vectors', 'index.js'), 'utf8');
        const templateSource = fs.readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'vectors', 'settings.html'), 'utf8');

        expect(clientSource).toContain('llamacpp_model: \'\',');
        expect(clientSource).toContain('body.model = extension_settings.vectors.llamacpp_model;');
        expect(clientSource).toContain('$(\'#vectors_llamacpp_model\').val(settings.llamacpp_model)');

        expect(templateSource).toContain('id="vectors_llamacpp_model"');
        expect(templateSource).toContain('for="vectors_llamacpp_model"');
    });
});

describe('llama.cpp model ID through the vector routes', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    let tempDir;
    let vectorsDir;
    const collectionDir = () => path.join(vectorsDir, 'llamacpp', 'chat_1');

    beforeAll(async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-llamacpp-vectors-'));
        vectorsDir = path.join(tempDir, 'vectors');
        fs.mkdirSync(vectorsDir);

        const { setConfigFilePath } = await import('../../../src/util.js');
        setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
        const { default: express } = await import('express');
        const { router } = await import('../../../src/endpoints/vectors.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: { vectors: vectorsDir } };
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    beforeEach(() => {
        fetchMock.mockReset();
        fetchMock.mockImplementation(async () => ({
            ok: true,
            json: async () => ({ data: [{ index: 0, embedding: [1, 0] }] }),
        }));
        fs.rmSync(path.join(vectorsDir, 'llamacpp'), { recursive: true, force: true });
    });

    /**
     * Posts to a vector route.
     * @param {string} route Route path
     * @param {object} body Request body
     * @returns {Promise<Response>} Route response
     */
    function post(route, body) {
        return fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ collectionId: 'chat_1', source: 'llamacpp', apiUrl: 'http://127.0.0.1:8080', ...body }),
        });
    }

    const items = [{ hash: 11, text: 'alpha', index: 0 }];

    test.each([
        ['no model field', {}],
        ['an empty model', { model: '' }],
    ])('with %s the request body and the index folder stay as they were before the setting', async (_name, extra) => {
        expect((await post('/insert', { items, ...extra })).status).toBe(200);

        expect(fetchMock.mock.calls[0][1].body).toBe('{"input":["alpha"]}');
        expect(fs.readdirSync(collectionDir())).toEqual(['index.json']);
    });

    test('a model ID goes to the server and gets its own index folder', async () => {
        expect((await post('/insert', { items, model: 'nomic-embed-text-v1.5' })).status).toBe(200);

        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ input: ['alpha'], model: 'nomic-embed-text-v1.5' });
        expect(fs.readdirSync(collectionDir())).toEqual(['nomic-embed-text-v1.5']);
        expect(fs.existsSync(path.join(collectionDir(), 'nomic-embed-text-v1.5', 'index.json'))).toBe(true);
    });

    test('insert, list, query and delete read the same index for one model, and the blank index is separate', async () => {
        await post('/insert', { items, model: 'bge-m3' });

        const listed = await (await post('/list', { model: 'bge-m3' })).json();
        const listedBlank = await (await post('/list', {})).json();
        const queried = await (await post('/query', { model: 'bge-m3', searchText: 'alpha' })).json();

        expect(listed).toEqual([11]);
        expect(listedBlank).toEqual([]);
        expect(queried.hashes).toEqual([11]);
        expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body)).toEqual({ input: ['alpha'], model: 'bge-m3' });

        expect((await post('/delete', { model: 'bge-m3', hashes: [11] })).status).toBe(200);
        expect(await (await post('/list', { model: 'bge-m3' })).json()).toEqual([]);
    });

    test('purging a collection removes the folders of every model of it', async () => {
        await post('/insert', { items });
        await post('/insert', { items, model: 'bge-m3' });

        expect((await post('/purge', {})).status).toBe(200);

        expect(fs.existsSync(collectionDir())).toBe(false);
    });

    test.each([
        ['a path with separators', '../../outside'],
        ['a parent folder name', '..'],
        ['an absolute path', path.join(os.tmpdir(), 'outside')],
        ['a list', ['a', '..']],
        ['an object', { a: 1 }],
        ['a number', 7],
    ])('a model that is %s is turned into text and stays inside the collection folder', async (_name, model) => {
        expect((await post('/insert', { items, model })).status).toBe(200);

        const created = [];
        const walk = (/** @type {string} */ directory) => {
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
                created.push(path.relative(tempDir, path.join(directory, entry.name)));
                if (entry.isDirectory()) walk(path.join(directory, entry.name));
            }
        };
        walk(tempDir);

        const collectionPath = path.join('vectors', 'llamacpp', 'chat_1');
        const outside = created.filter(entry => !['vectors', path.join('vectors', 'llamacpp')].includes(entry) && !entry.startsWith(collectionPath));
        expect(outside).toEqual([]);
        expect(fs.existsSync(path.join(os.tmpdir(), 'outside'))).toBe(false);
        expect(typeof JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('string');
    });
});
