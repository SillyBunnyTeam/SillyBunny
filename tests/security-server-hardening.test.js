import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import {
    createFakeUpstreamServer,
    createLoopbackNetworkGuard,
    initContractConfig,
    streamChunksReply,
    textReply,
} from './util/lower-risk-contract-harness.js';

const { default: actualNodeFetch } = await import('node-fetch');

let fakeServer = null;
let server = null;
let serverPort = null;

const networkGuard = createLoopbackNetworkGuard({
    getFakeServer: () => fakeServer,
    getAllowedPorts: () => [serverPort],
    actualNodeFetch,
});

await jest.unstable_mockModule('node-fetch', () => ({
    default: networkGuard.guardedNodeFetch,
}));

const contractConfig = await initContractConfig('sillybunny-sec-hardening-cfg-');

const { setAdditionalHeadersByType } = await import('../src/additional-headers.js');
const { convertClaudePrompt } = await import('../src/prompt-converters.js');
const { OPENROUTER_HEADERS } = await import('../src/constants.js');
const { router: tokenizersRouter } = await import('../src/endpoints/tokenizers.js');
const { router: extensionsRouter } = await import('../src/endpoints/extensions.js');
const { router: volcengineRouter } = await import('../src/endpoints/volcengine.js');
const { router: vectorsRouter } = await import('../src/endpoints/vectors.js');
const {
    assignImagesToFolder,
    createFolder,
    readMetadataIndex,
    unassignImagesFromFolder,
} = await import('../src/endpoints/image-metadata.js');
const { router: avatarsRouter } = await import('../src/endpoints/avatars.js');
const { router: imagesRouter } = await import('../src/endpoints/images.js');
const { router: statsRouter } = await import('../src/endpoints/stats.js');
const { SECRETS_FILE, SECRET_KEYS, clearSecretsCache } = await import('../src/endpoints/secrets.js');

const ISOLATED_GIT_ENV = (() => {
    const env = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_INDEX_FILE;
    env.GIT_CONFIG_GLOBAL = '/dev/null';
    env.GIT_CONFIG_SYSTEM = '/dev/null';
    return env;
})();

function createTempUserDirs() {
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sillybunny-sec-hardening-'));
    const directories = {
        root,
        avatars: path.join(root, 'User Avatars'),
        backgrounds: path.join(root, 'backgrounds'),
        characters: path.join(root, 'characters'),
        chats: path.join(root, 'chats'),
        extensions: path.join(root, 'extensions'),
        userImages: path.join(root, 'user', 'images'),
        vectors: path.join(root, 'vectors'),
    };
    for (const dir of Object.values(directories)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return directories;
}

function seedSecrets(directories, secretMap) {
    const secretsFile = path.join(directories.root, SECRETS_FILE);
    const stored = {};
    for (const [key, value] of Object.entries(secretMap)) {
        stored[key] = [{
            id: crypto.randomUUID(),
            value,
            label: 'Unlabeled',
            active: true,
        }];
    }
    fs.writeFileSync(secretsFile, JSON.stringify(stored, null, 4), 'utf8');
    clearSecretsCache();
}

describe('server security hardening regressions', () => {
    let baseUrl;
    let directories;
    let overrideOriginalUrl = null;
    const tempRoots = [];

    beforeAll(async () => {
        fakeServer = await createFakeUpstreamServer();
        directories = createTempUserDirs();
        tempRoots.push(directories.root);

        const app = express();
        app.use((_req, res, next) => {
            res.setHeader('Connection', 'close');
            next();
        });
        app.use(express.json({ limit: '10mb', strict: false }));
        app.use((req, _res, next) => {
            req.user = {
                profile: { handle: 'security-test-user', admin: true },
                directories,
            };
            if (overrideOriginalUrl !== null) {
                req.originalUrl = overrideOriginalUrl;
            }
            next();
        });
        app.use('/api/tokenizers', tokenizersRouter);
        app.use('/api/extensions', extensionsRouter);
        app.use('/api/volcengine', volcengineRouter);
        app.use('/api/vector', vectorsRouter);
        app.use('/api/avatars', avatarsRouter);
        app.use('/api/images', imagesRouter);
        app.use('/api/stats', statsRouter);

        server = await new Promise((resolve, reject) => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
            listener.once('error', reject);
        });
        serverPort = server.address().port;
        baseUrl = `http://127.0.0.1:${serverPort}`;
    });

    beforeEach(() => {
        jest.restoreAllMocks();
        fakeServer.reset();
        overrideOriginalUrl = null;
        directories = createTempUserDirs();
        tempRoots.push(directories.root);
        seedSecrets(directories, {
            [SECRET_KEYS.VOLCENGINE_APP_ID]: 'test-volc-app-id',
            [SECRET_KEYS.VOLCENGINE_ACCESS_KEY]: 'test-volc-access-key',
        });
    });

    afterAll(async () => {
        networkGuard.restore();
        server?.closeAllConnections?.();
        if (server) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        await fakeServer?.close();
        for (const root of tempRoots) {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
        }
        contractConfig.cleanup();
    });

    describe('additional-headers prototype lookup guard', () => {
        test.each([
            'constructor',
            'toString',
            '__proto__',
            'valueOf',
            null,
            123,
            {},
        ])('ignores %p without leaking user directories or throwing', (maliciousType) => {
            const requestHeaders = { 'Content-Type': 'application/json' };

            expect(() => setAdditionalHeadersByType(requestHeaders, maliciousType, null, directories)).not.toThrow();
            expect(requestHeaders).toEqual({ 'Content-Type': 'application/json' });
            expect(requestHeaders.root).toBeUndefined();
            expect(requestHeaders.characters).toBeUndefined();
        });

        test('still resolves own-property header getters for valid API types', () => {
            const requestHeaders = {};
            setAdditionalHeadersByType(requestHeaders, 'openrouter', null, directories);
            expect(requestHeaders).toEqual(expect.objectContaining(OPENROUTER_HEADERS));
        });
    });

    describe('convertClaudePrompt non-array guard', () => {
        test.each([
            'not-an-array',
            null,
            undefined,
            42,
            { length: 5 },
        ])('returns an empty string cleanly for %p', (badInput) => {
            expect(convertClaudePrompt(badInput, false, '', false, false, '', false)).toBe('');
        });
    });

    describe('tokenizer decode and count input validation', () => {
        const invalidDecodePayloads = [
            ['string length DoS', { ids: '500000000' }],
            ['array-like length DoS', { ids: { length: 500000000 } }],
            ['numeric length DoS', { ids: 500000000 }],
            ['string array element', { ids: ['1'] }],
            ['float array element', { ids: [1.5] }],
            ['null ids', { ids: null }],
        ];

        const decodeRoutes = [
            '/api/tokenizers/gpt2/decode',
            '/api/tokenizers/claude/decode',
            '/api/tokenizers/llama/decode',
            '/api/tokenizers/openai/decode?model=gpt-4o',
        ];

        test.each(decodeRoutes)('%s rejects malformed ids payloads with HTTP 400 without allocating', async (route) => {
            for (const [, payload] of invalidDecodePayloads) {
                const res = await fetch(`${baseUrl}${route}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                await res.text();
                expect(res.status).toBe(400);
            }
        });

        test('POST /api/tokenizers/openai/count rejects non-array bodies with HTTP 400', async () => {
            for (const payload of [{ role: 'user', content: 'hi' }, 'not-an-array', 123]) {
                const res = await fetch(`${baseUrl}/api/tokenizers/openai/count?model=claude`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                await res.text();
                expect(res.status).toBe(400);
            }
        });
    });

    describe('plain-text error responses against reflected HTML XSS', () => {
        test('POST /api/extensions/switch validates branch type and returns text/plain on 404', async () => {
            const badBranchRes = await fetch(`${baseUrl}/api/extensions/switch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'sample-ext', branch: ['main'] }),
            });
            await badBranchRes.text();
            expect(badBranchRes.status).toBe(400);

            const missingDirRes = await fetch(`${baseUrl}/api/extensions/switch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'missing-ext', branch: 'main' }),
            });
            const missingDirText = await missingDirRes.text();
            expect(missingDirRes.status).toBe(404);
            expect(missingDirRes.headers.get('content-type')).toMatch(/^text\/plain\b/i);
            expect(missingDirText).toContain('Directory does not exist');

            const repoDir = path.join(directories.extensions, 'sample-ext');
            fs.mkdirSync(repoDir, { recursive: true });
            execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, env: ISOLATED_GIT_ENV, stdio: 'pipe' });

            jest.spyOn(console, 'error').mockImplementation(() => {});
            const missingBranchRes = await fetch(`${baseUrl}/api/extensions/switch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'sample-ext', branch: '<script>alert(1)</script>' }),
            });
            const missingBranchText = await missingBranchRes.text();
            expect(missingBranchRes.status).toBe(404);
            expect(missingBranchRes.headers.get('content-type')).toMatch(/^text\/plain\b/i);
            expect(missingBranchText).toContain('<script>alert(1)</script>');
        });

        test('POST /api/extensions/sync returns text/plain on 500 errors', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            const realExistsSync = fs.existsSync.bind(fs);
            jest.spyOn(fs, 'existsSync').mockImplementation((target) => {
                if (String(target).includes('quick-image-gen') && String(target).endsWith('manifest.json')) {
                    return true;
                }
                return realExistsSync(target);
            });
            const realReadFileSync = fs.readFileSync.bind(fs);
            jest.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) => {
                if (String(target).includes('quick-image-gen') && String(target).endsWith('manifest.json')) {
                    throw Object.assign(new Error('sync failed'), { stderr: '<script>alert(1)</script>' });
                }
                return realReadFileSync(target, ...rest);
            });

            const res = await fetch(`${baseUrl}/api/extensions/sync`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ extensionName: 'quick-image-gen' }),
            });
            const text = await res.text();
            expect(res.status).toBe(500);
            expect(res.headers.get('content-type')).toMatch(/^text\/plain\b/i);
            expect(text).toBe('<script>alert(1)</script>');
        });

        test('POST /api/volcengine/generate-voice returns text/plain on 500 stream and HTTP errors', async () => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            jest.spyOn(console, 'error').mockImplementation(() => {});

            fakeServer.enqueue(
                streamChunksReply([`${JSON.stringify({ code: 3001, message: '<img src=x onerror=alert(1)>' })}\n`]),
                textReply('upstream error', 502),
            );

            const streamErrRes = await fetch(`${baseUrl}/api/volcengine/generate-voice`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ resource_id: 'r', text: 'Hi', voice_speaker: 's' }),
            });
            const streamErrText = await streamErrRes.text();
            expect(streamErrRes.status).toBe(500);
            expect(streamErrRes.headers.get('content-type')).toMatch(/^text\/plain\b/i);
            expect(streamErrText).toContain('<img src=x onerror=alert(1)>');

            const httpErrRes = await fetch(`${baseUrl}/api/volcengine/generate-voice`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ resource_id: 'r', text: 'Hi', voice_speaker: 's' }),
            });
            await httpErrRes.text();
            expect(httpErrRes.status).toBe(500);
            expect(httpErrRes.headers.get('content-type')).toMatch(/^text\/plain\b/i);
        });
    });

    describe('vectors redirect allowlist', () => {
        test('redirects corrupted indexes to a static allowlisted route and ignores req.originalUrl', async () => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const indexDir = path.join(directories.vectors, 'openai', 'corrupt-col', 'text-embedding-3-small');
            fs.mkdirSync(indexDir, { recursive: true });
            fs.writeFileSync(path.join(indexDir, 'index.json'), '{not-valid-json');

            overrideOriginalUrl = '//evil.example/api/vector/list';
            const res = await fetch(`${baseUrl}/api/vector/list`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    collectionId: 'corrupt-col',
                    source: 'openai',
                    model: 'text-embedding-3-small',
                }),
                redirect: 'manual',
            });
            await res.text();

            expect(res.status).toBe(307);
            expect(res.headers.get('location')).toBe('/api/vector/list?regenerated=true');
        });

        test('returns 500 instead of redirecting when req.path is not in the allowlist', async () => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            jest.spyOn(console, 'error').mockImplementation(() => {});
            const indexDir = path.join(directories.vectors, 'openai', 'corrupt-slash', 'text-embedding-3-small');
            fs.mkdirSync(indexDir, { recursive: true });
            fs.writeFileSync(path.join(indexDir, 'index.json'), '{not-valid-json');

            const res = await fetch(`${baseUrl}/api/vector/list/`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    collectionId: 'corrupt-slash',
                    source: 'openai',
                    model: 'text-embedding-3-small',
                }),
                redirect: 'manual',
            });
            await res.text();

            expect(res.status).toBe(500);
            expect(res.headers.get('location')).toBeNull();
        });

        test('returns 400 when workers_ai_account_id is a path-traversal segment', async () => {
            const res = await fetch(`${baseUrl}/api/vector/query`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    collectionId: 'col-1',
                    searchText: 'hello',
                    source: 'workers_ai',
                    workers_ai_account_id: '..',
                }),
            });
            await res.text();

            expect(res.status).toBe(400);
        });
    });

    describe('image-metadata own-property guards', () => {
        test('assignImagesToFolder and unassignImagesFromFolder ignore non-strings and prototype keys', async () => {
            const folder = await createFolder(directories.root, 'Favorites');
            const bgFile = path.join(directories.backgrounds, 'scene.png');
            fs.writeFileSync(bgFile, 'png-bytes');

            await assignImagesToFolder(directories.root, folder.id, [
                /** @type {any} */ (123),
                /** @type {any} */ (null),
                'backgrounds/scene.png',
            ]);

            await expect(assignImagesToFolder(directories.root, folder.id, ['__proto__'])).rejects.toThrow(/Invalid background path/);
            await expect(assignImagesToFolder(directories.root, folder.id, ['constructor'])).rejects.toThrow(/Invalid background path/);

            const afterAssign = await readMetadataIndex(directories.root);
            expect(afterAssign.images['backgrounds/scene.png']?.folderIds).toEqual([folder.id]);
            expect(Object.prototype.folderIds).toBeUndefined();

            await expect(unassignImagesFromFolder(directories.root, folder.id, [
                /** @type {any} */ (42),
                '__proto__',
                'constructor',
                'toString',
                'backgrounds/scene.png',
            ])).resolves.toBeUndefined();

            const afterUnassign = await readMetadataIndex(directories.root);
            expect(afterUnassign.images['backgrounds/scene.png']?.folderIds).toEqual([]);
            expect(Object.prototype.folderIds).toBeUndefined();
        });
    });

    describe('explicit application/json responses', () => {
        test('avatars, images, and stats endpoints send application/json', async () => {
            const avatarsRes = await fetch(`${baseUrl}/api/avatars/get`, { method: 'POST' });
            expect(avatarsRes.status).toBe(200);
            expect(avatarsRes.headers.get('content-type')).toMatch(/^application\/json\b/i);
            expect(await avatarsRes.json()).toEqual([]);

            const imagesListRes = await fetch(`${baseUrl}/api/images/list`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ folder: 'gallery' }),
            });
            expect(imagesListRes.status).toBe(200);
            expect(imagesListRes.headers.get('content-type')).toMatch(/^application\/json\b/i);
            expect(await imagesListRes.json()).toEqual([]);

            const imagesFoldersRes = await fetch(`${baseUrl}/api/images/folders`, { method: 'POST' });
            expect(imagesFoldersRes.status).toBe(200);
            expect(imagesFoldersRes.headers.get('content-type')).toMatch(/^application\/json\b/i);
            expect(await imagesFoldersRes.json()).toEqual(['gallery']);

            const statsRes = await fetch(`${baseUrl}/api/stats/get`, { method: 'POST' });
            expect(statsRes.status).toBe(200);
            expect(statsRes.headers.get('content-type')).toMatch(/^application\/json\b/i);
            expect(await statsRes.json()).toEqual({});
        });
    });
});
