import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const { lazyRouter, setupPrivateEndpoints } = await import('../../../src/server-startup.js');

// Routers mounted through lazyRouter, in mount order.
const LAZY_MOUNTS = [
    ['/api/novelai', 'novelai'],
    ['/api/chats/archive', 'chat-archive'],
    ['/api/sd', 'stable-diffusion'],
    ['/api/horde', 'horde'],
    ['/api/vector', 'vectors'],
    ['/api/translate', 'translate'],
    ['/api/extra/classify', 'classify'],
    ['/api/extra/caption', 'caption'],
    ['/api/search', 'search'],
    ['/api/backends/text-completions', 'backends/text-completions'],
    ['/api/openrouter', 'openrouter'],
    ['/api/nanogpt', 'nanogpt'],
    ['/api/backends/kobold', 'backends/kobold'],
    ['/api/speech', 'speech'],
    ['/api/provider-request', 'provider-request'],
    ['/api/azure', 'azure'],
    ['/api/volcengine', 'volcengine'],
    ['/api/minimax', 'minimax'],
    ['/api/data-maid', 'data-maid'],
    ['/api/sillybunny-conversation', 'sillybunny-conversation'],
    ['/api/sillybunny/themes', 'sillybunny-bundled-themes'],
    ['/api/sillybunny/managed-content', 'sillybunny-managed-content'],
    ['/api/sillybunny/notifications', 'sillybunny-notifications'],
];

describe('lazyRouter', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl = '';
    const order = [];
    let loads = 0;
    let failNextLoad = false;
    /** @type {(value?: unknown) => void} */
    let releaseLoad = () => { };
    /** @type {(value?: unknown) => void} */
    let signalLoaderEntered = () => { };
    /** @type {Promise<unknown>} */
    let loaderEntered = Promise.resolve();

    function armLoaderBarrier() {
        loaderEntered = new Promise(resolve => {
            signalLoaderEntered = resolve;
        });
    }

    beforeAll(async () => {
        const app = express();
        app.use((req, _res, next) => {
            order.push(`before:${req.path}`);
            next();
        });
        app.use('/lazy', lazyRouter(async () => {
            loads++;
            const gate = new Promise(resolve => { releaseLoad = resolve; });
            signalLoaderEntered();
            await gate;
            if (failNextLoad) {
                failNextLoad = false;
                throw new Error('load failed');
            }
            const router = express.Router();
            router.get('/hello', (req, res) => res.json({ baseUrl: req.baseUrl, url: req.url }));
            return { router };
        }));
        app.use('/lazy', (req, res) => {
            order.push(`after:${req.path}`);
            res.json({ fallthrough: true });
        });
        app.use((error, _req, res, _next) => {
            res.status(500).json({ error: error.message });
        });
        await new Promise((resolve) => {
            server = app.listen(0, '127.0.0.1', () => resolve(undefined));
        });
        const address = server.address();
        baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    });

    afterAll(async () => {
        releaseLoad();
        server?.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    });

    test('does not load until the first request, retries a failed load, then coalesces concurrent loads', async () => {
        expect(loads).toBe(0);

        failNextLoad = true;
        armLoaderBarrier();
        const failed = fetch(`${baseUrl}/lazy/hello`);
        await loaderEntered;
        releaseLoad();
        const failedResponse = await failed;
        expect(failedResponse.status).toBe(500);
        expect(await failedResponse.json()).toEqual({ error: 'load failed' });
        expect(loads).toBe(1);

        armLoaderBarrier();
        const concurrent = [fetch(`${baseUrl}/lazy/hello`), fetch(`${baseUrl}/lazy/hello`), fetch(`${baseUrl}/lazy/hello`)];
        await loaderEntered;
        releaseLoad();
        const bodies = await Promise.all((await Promise.all(concurrent)).map(response => response.json()));
        expect(loads).toBe(2);
        for (const body of bodies) {
            expect(body).toEqual({ baseUrl: '/lazy', url: '/hello' });
        }
    });

    test('keeps the mount position: earlier middleware runs first and unmatched paths fall through', async () => {
        order.length = 0;
        const response = await fetch(`${baseUrl}/lazy/missing`);
        expect(await response.json()).toEqual({ fallthrough: true });
        expect(order).toEqual(['before:/lazy/missing', 'after:/missing']);
        expect(loads).toBe(2);
    });

    test('validates module.router export, retries after invalid export, and forwards cold-path sync throws to next', async () => {
        let attempt = 0;
        const app = express();
        app.use('/invalid-then-valid', lazyRouter(async () => {
            attempt++;
            if (attempt === 1) {
                return /** @type {any} */ ({});
            }
            const router = express.Router();
            router.get('/ok', (_req, res) => res.json({ ok: true, attempt }));
            return { router };
        }));
        app.use('/sync-throw', lazyRouter(async () => ({
            router: /** @type {any} */ (() => {
                throw new Error('cold sync boom');
            }),
        })));
        app.use((error, _req, res, _next) => {
            res.status(500).json({ error: error.message });
        });

        let edgeServer;
        await new Promise(resolve => {
            edgeServer = app.listen(0, '127.0.0.1', resolve);
        });
        const edgeUrl = `http://127.0.0.1:${edgeServer.address().port}`;
        try {
            const first = await fetch(`${edgeUrl}/invalid-then-valid/ok`);
            expect(first.status).toBe(500);
            expect(await first.json()).toEqual({ error: 'Lazy router module did not export a router function' });

            const second = await fetch(`${edgeUrl}/invalid-then-valid/ok`);
            expect(second.status).toBe(200);
            expect(await second.json()).toEqual({ ok: true, attempt: 2 });

            const syncThrowRes = await fetch(`${edgeUrl}/sync-throw/any`);
            expect(syncThrowRes.status).toBe(500);
            expect(await syncThrowRes.json()).toEqual({ error: 'cold sync boom' });
        } finally {
            edgeServer.closeAllConnections?.();
            await new Promise(resolve => edgeServer.close(resolve));
        }
    });
});

describe('lazyRouter import failure', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl = '';
    let loads = 0;
    let failure = null;
    /** @type {Promise<unknown>} */
    let gate = Promise.resolve();
    let arrivals = 0;
    let arrivalTarget = 0;
    /** @type {(value?: unknown) => void} */
    let signalAllArrived = () => { };

    beforeAll(async () => {
        const app = express();
        app.use('/api/broken', (_req, _res, next) => {
            // next() runs the lazy router synchronously, so a counted request has already reached the load by the time the barrier opens.
            next();
            if (++arrivals === arrivalTarget) {
                signalAllArrived();
            }
        });
        app.use('/api/broken', lazyRouter(async () => {
            loads++;
            await gate;
            if (failure) {
                throw failure;
            }
            const router = express.Router();
            router.get('/ok', (_req, res) => res.json({ ok: true }));
            return { router };
        }));
        app.use((error, _req, res, _next) => {
            res.status(500).json({ error: error.message });
        });
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        server?.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    });

    test('logs a failed import once with the mount path, answers every waiting request with a 500, and retries on the next request', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        failure = new Error('Cannot find package "vectra"');

        // Hold the import until all three requests wait for it, so that they share one load.
        let releaseImport = () => { };
        gate = new Promise(resolve => {
            releaseImport = () => resolve(undefined);
        });
        arrivals = 0;
        arrivalTarget = 3;
        const allArrived = new Promise(resolve => {
            signalAllArrived = resolve;
        });
        const pendingResponses = [1, 2, 3].map(() => fetch(`${baseUrl}/api/broken/ok`));
        await allArrived;
        arrivalTarget = 0;
        releaseImport();
        const concurrent = await Promise.all(pendingResponses);
        gate = Promise.resolve();
        for (const response of concurrent) {
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({ error: 'Cannot find package "vectra"' });
        }
        expect(loads).toBe(1);
        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(String(errorSpy.mock.calls[0][0])).toContain('/api/broken');
        expect(errorSpy.mock.calls[0]).toContain(failure);

        const again = await fetch(`${baseUrl}/api/broken/ok`);
        expect(again.status).toBe(500);
        expect(loads).toBe(2);
        expect(errorSpy).toHaveBeenCalledTimes(2);

        failure = null;
        const recovered = await fetch(`${baseUrl}/api/broken/ok`);
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toEqual({ ok: true });
        expect(loads).toBe(3);
        expect(errorSpy).toHaveBeenCalledTimes(2);

        await fetch(`${baseUrl}/api/broken/ok`);
        expect(loads).toBe(3);
    });
});

describe('setupPrivateEndpoints', () => {
    /** @type {Array<[string|Function, Function?]>} */
    const mounts = [];

    beforeAll(() => {
        const app = /** @type {any} */ ({
            use: (...args) => {
                mounts.push(args);
            },
        });
        setupPrivateEndpoints(app);
    });

    test('mounts the optional integration routers lazily at their original paths', () => {
        const lazy = mounts.filter(([, handler]) => typeof handler === 'function' && handler.name === 'lazyRouterHandler').map(([mountPath]) => mountPath);
        expect(lazy).toEqual(LAZY_MOUNTS.map(([mountPath]) => mountPath));
    });

    test('keeps the full mount order', () => {
        const paths = mounts.map(([mountPath]) => typeof mountPath === 'string' ? mountPath : '<middleware>');
        expect(paths).toEqual([
            '/', '/api/resumable-generations', '<middleware>', '/api/users', '/api/users', '/api/moving-ui', '/api/images',
            '/api/quick-replies', '/api/avatars', '/api/themes', '/api/openai', '/api/google', '/api/anthropic',
            '/api/tokenizers', '/api/presets', '/api/secrets', '/thumbnail', '/api/novelai', '/api/extensions',
            '/api/assets', '/api/files', '/api/characters', '/api/chats/archive', '/api/chats', '/api/groups',
            '/api/worldinfo', '/api/stats', '/api/backgrounds', '/api/sprites', '/api/content', '/api/settings',
            '/api/sd', '/api/horde', '/api/vector', '/api/translate', '/api/extra/classify', '/api/extra/caption',
            '/api/search', '/api/backends/text-completions', '/api/openrouter', '/api/nanogpt', '/api/backends/kobold',
            '/api/backends/chat-completions', '/api/speech', '/api/provider-request', '/api/azure', '/api/volcengine', '/api/minimax',
            '/api/data-maid', '/api/backups', '/api/image-metadata', '/api/server-admin', '/api/in-chat-agents',
            '/api/sillybunny-conversation', '/api/sillybunny/themes',
            '/api/sillybunny/managed-content', '/api/sillybunny/notifications',
        ]);
    });

    test.each(LAZY_MOUNTS)('%s loads its router on first use', async (mountPath) => {
        const [, handler] = mounts.find(([candidate]) => candidate === mountPath);
        const next = jest.fn();
        const req = /** @type {any} */ ({ method: 'GET', url: '/__sillybunny_unmatched__', originalUrl: `${mountPath}/__sillybunny_unmatched__`, headers: {} });
        const res = /** @type {any} */ ({});
        await new Promise((resolve) => {
            next.mockImplementation(resolve);
            handler(req, res, next);
        });
        expect(next).toHaveBeenCalledTimes(1);
        expect(next.mock.calls[0][0]).toBeUndefined();
    }, 30_000);
});
