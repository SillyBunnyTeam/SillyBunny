import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
const readSecretMock = jest.fn();
const mockUntrustedAgent = { isUntrustedAgent: true };
const SECRET_NAMES = {
    TOGETHERAI: 'api_key_togetherai',
    BFL: 'api_key_bfl',
    FALAI: 'api_key_falai',
    AIMLAPI: 'api_key_aimlapi',
    ZAI: 'api_key_zai',
    CUSTOM_OPENAI_SD: 'api_key_custom_openai_sd',
};
const API_KEY = 'provider-secret-key';
const actualUtil = await import('../../../src/util.js');

jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../../../src/endpoints/secrets.js', () => ({
    readSecret: readSecretMock,
    SECRET_KEYS: SECRET_NAMES,
}));
jest.unstable_mockModule('../../../src/private-request-filter.js', () => ({
    getUntrustedRequestAgent: jest.fn(() => mockUntrustedAgent),
}));
// The real module reads config.yaml at import, and these tests set no config path.
jest.unstable_mockModule('../../../src/nanogpt-host.js', () => ({
    NANOGPT_HOST: 'https://nano-gpt.com',
}));
// Polling and retry sleeps would take minutes in a real run.
jest.unstable_mockModule('../../../src/util.js', () => ({
    ...actualUtil,
    delay: () => Promise.resolve(),
}));

/**
 * Builds a provider answer that carries a JSON body.
 * @param {any} body Body
 * @param {object} [overrides] Fields that replace the defaults
 * @returns {object} Response
 */
function jsonResponse(body, overrides = {}) {
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), ...overrides };
}

/**
 * Builds a response of the shape that the download helper reads.
 * @param {Buffer} bytes Body
 * @param {object} [overrides] Fields that replace the defaults
 * @returns {object} Response
 */
function imageResponse(bytes, overrides = {}) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: Readable.from([bytes]),
        ...overrides,
    };
}

describe('Image URLs that a provider returns are downloaded through the image download helper', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;

    beforeAll(async () => {
        const { default: express } = await import('express');
        const { router } = await import('../../../src/endpoints/stable-diffusion.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: { root: '/tmp/test-user' } };
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
    });

    beforeEach(() => {
        fetchMock.mockReset();
        readSecretMock.mockReset();
        readSecretMock.mockImplementation(() => API_KEY);
    });

    /**
     * Posts to a route of the image router.
     * @param {string} route Route
     * @param {object} body Request body
     * @returns {Promise<Response>} Route response
     */
    function post(route, body) {
        return fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    /**
     * Asserts that a call fetched the image URL through the strict agent, with manual redirects and no credential.
     * @param {any[]} call One entry of `fetchMock.mock.calls`
     * @param {string} expectedUrl Address of the image
     */
    function expectStrictDownload(call, expectedUrl) {
        const [downloadUrl, downloadOptions] = call;
        expect(String(downloadUrl)).toBe(expectedUrl);
        expect(downloadOptions.agent).toBe(mockUntrustedAgent);
        expect(downloadOptions.redirect).toBe('manual');
        expect(downloadOptions.signal).toBeInstanceOf(AbortSignal);
        const headers = JSON.stringify(downloadOptions.headers ?? {});
        expect(headers).not.toContain(API_KEY);
        expect(headers.toLowerCase()).not.toContain('authorization');
        expect(headers.toLowerCase()).not.toContain('x-key');
    }

    /**
     * One entry per provider: how to reach the point where the provider has named an image URL.
     */
    const providers = [
        {
            name: 'TogetherAI',
            route: '/together/generate',
            body: { prompt: 'a rabbit' },
            enqueueAnswer: (/** @type {string} */ url) => {
                fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ url }] }));
            },
            expectedFormat: { format: 'jpg' },
        },
        {
            name: 'BFL',
            route: '/bfl/generate',
            body: { prompt: 'a rabbit', model: 'flux-dev', width: 512, height: 512 },
            enqueueAnswer: (/** @type {string} */ url) => {
                fetchMock
                    .mockResolvedValueOnce(jsonResponse({ id: 'job-1', polling_url: 'https://api.bfl.ai/v1/get_result?id=job-1' }))
                    .mockResolvedValueOnce(jsonResponse({ status: 'Ready', result: { sample: url } }));
            },
            expectedFormat: {},
        },
        {
            name: 'fal.ai',
            route: '/falai/generate',
            body: { prompt: 'a rabbit', model: 'flux/schnell', width: 512, height: 512 },
            enqueueAnswer: (/** @type {string} */ url) => {
                fetchMock
                    .mockResolvedValueOnce(jsonResponse({ status_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1/status' }))
                    .mockResolvedValueOnce(jsonResponse({ status: 'COMPLETED', response_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1' }))
                    .mockResolvedValueOnce(jsonResponse({ images: [{ url }] }));
            },
            expectedFormat: {},
        },
        {
            name: 'AI/ML API',
            route: '/aimlapi/generate-image',
            body: { prompt: 'a rabbit', model: 'flux/schnell' },
            enqueueAnswer: (/** @type {string} */ url) => {
                fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ url }] }));
            },
            expectedFormat: { format: 'png' },
        },
    ];

    describe.each(providers)('$name', ({ route, body, enqueueAnswer, expectedFormat }) => {
        test('downloads the returned image through the strict agent without any API key', async () => {
            enqueueAnswer('https://cdn.example.com/generated/out.png');
            fetchMock.mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

            const response = await post(route, body);
            const json = /** @type {any} */ (await response.json());

            expect(response.status).toBe(200);
            expect(json.image ?? json.data).toBe('BwgJ');
            expect(json).toMatchObject(expectedFormat);
            const lastCall = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
            expectStrictDownload(lastCall, 'https://cdn.example.com/generated/out.png');
        });

        test('refuses a returned URL that is not HTTPS without requesting it', async () => {
            enqueueAnswer('http://127.0.0.1:8000/internal.png');

            const response = await post(route, body);

            expect(response.status).toBe(500);
            expect(response.headers.get('content-type')).toContain('text/plain');
            const requested = fetchMock.mock.calls.map(call => String(call[0]));
            expect(requested.filter(url => url.includes('127.0.0.1:8000'))).toEqual([]);
        });
    });

    // Custom keeps plain HTTP links, as upstream does, so it does not use the image download helper.
    describe('Custom OpenAI-compatible', () => {
        const customBody = { url: 'http://127.0.0.1:5001/v1', prompt: 'a rabbit', model: 'image-model' };
        const bytes = Buffer.from([7, 8, 9]);

        /**
         * Builds an image answer that a plain arrayBuffer() read could take too.
         * @param {object} [overrides] Fields that replace the defaults
         * @returns {object} Response
         */
        function customImageResponse(overrides = {}) {
            return imageResponse(bytes, { arrayBuffer: async () => Uint8Array.from(bytes).buffer, ...overrides });
        }

        test('downloads an image link to another host through the strict agent without the API key', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'http://cdn.example.com/out.png' }] }))
                .mockResolvedValueOnce(customImageResponse());

            const response = await post('/custom-openai/generate', customBody);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ format: 'png', data: 'BwgJ' });
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${API_KEY}`);
            expectStrictDownload(fetchMock.mock.calls[1], 'http://cdn.example.com/out.png');
        });

        test('refuses an image from another host that is larger than 25 MiB', async () => {
            const contentLength = String(25 * 1024 * 1024 + 1);
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.example.com/out.png' }] }))
                .mockResolvedValueOnce(customImageResponse({ headers: { get: (/** @type {string} */ name) => name.toLowerCase() === 'content-length' ? contentLength : null } }));
            const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

            try {
                const response = await post('/custom-openai/generate', customBody);
                expect(response.status).toBe(500);
            } finally {
                consoleError.mockRestore();
            }
        });
    });

    describe('job URLs that a provider returns receive the API key only on the provider host', () => {
        const falBody = { prompt: 'a rabbit', model: 'flux/schnell', width: 512, height: 512 };
        const bflBody = { prompt: 'a rabbit', model: 'flux-dev', width: 512, height: 512 };

        /**
         * Lists the requests that went to a host.
         * @param {string} host Host name
         * @returns {string[]} Requested URLs
         */
        function requestsTo(host) {
            return fetchMock.mock.calls.map(call => String(call[0])).filter(url => new URL(url).hostname === host);
        }

        test.each([
            'https://attacker.example/status',
            'http://queue.fal.run/fal-ai/flux/requests/job-1/status',
            'https://queue.fal.run.attacker.example/status',
            'https://user:pass@queue.fal.run/fal-ai/flux/requests/job-1/status',
            'https://127.0.0.1/status',
        ])('fal.ai does not poll the status URL %s', async (statusUrl) => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ status_url: statusUrl }));

            const response = await post('/falai/generate', falBody);

            expect(response.status).toBe(500);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        test('fal.ai does not fetch a response URL on another host', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ status_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1/status' }))
                .mockResolvedValueOnce(jsonResponse({ status: 'COMPLETED', response_url: 'https://attacker.example/result' }));

            const response = await post('/falai/generate', falBody);

            expect(response.status).toBe(500);
            expect(requestsTo('attacker.example')).toEqual([]);
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });

        test('fal.ai sends the key to its own queue host', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ status_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1/status' }))
                .mockResolvedValueOnce(jsonResponse({ status: 'IN_QUEUE' }))
                .mockResolvedValueOnce(jsonResponse({ status: 'COMPLETED', response_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1' }))
                .mockResolvedValueOnce(jsonResponse({ images: [{ url: 'https://cdn.example.com/out.png' }] }))
                .mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

            const response = await post('/falai/generate', falBody);

            expect(response.status).toBe(200);
            expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(`Key ${API_KEY}`);
            expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe(`Key ${API_KEY}`);
        });

        test.each([
            'https://attacker.example/v1/get_result?id=job-1',
            'http://api.bfl.ai/v1/get_result?id=job-1',
            'https://api.bfl.ai.attacker.example/v1/get_result?id=job-1',
            'https://notbfl.ai/v1/get_result?id=job-1',
            'https://user:pass@api.bfl.ai/v1/get_result?id=job-1',
        ])('BFL does not poll the polling URL %s', async (pollingUrl) => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'job-1', polling_url: pollingUrl }));

            const response = await post('/bfl/generate', bflBody);

            expect(response.status).toBe(500);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        test.each(['api.bfl.ai', 'api.eu.bfl.ai', 'api.us.bfl.ai'])('BFL sends the key to the polling URL on %s', async (host) => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ id: 'job-1', polling_url: `https://${host}/v1/get_result?id=job-1` }))
                .mockResolvedValueOnce(jsonResponse({ status: 'Ready', result: { sample: 'https://cdn.example.com/out.png' } }))
                .mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

            const response = await post('/bfl/generate', bflBody);

            expect(response.status).toBe(200);
            expect(String(fetchMock.mock.calls[1][0])).toBe(`https://${host}/v1/get_result?id=job-1`);
            expect(fetchMock.mock.calls[1][1].headers['x-key']).toBe(API_KEY);
        });
    });

    describe('fal.ai error answer', () => {
        test('does not forward the details of a network error to the client', async () => {
            const networkError = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:443'), { code: 'ECONNREFUSED', address: '10.0.0.5', port: 443 });
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ status_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1/status' }))
                .mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: networkError }));

            const response = await post('/falai/generate', { prompt: 'a rabbit', model: 'flux/schnell', width: 512, height: 512 });
            const text = await response.text();

            expect(response.status).toBe(500);
            expect(text).not.toContain('10.0.0.5');
            expect(text).not.toContain('ECONNREFUSED');
        });

        test('still forwards the status object of a failed job', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ status_url: 'https://queue.fal.run/fal-ai/flux/requests/job-1/status' }))
                .mockResolvedValueOnce(jsonResponse({ status: 'FAILED', error: 'bad prompt' }));

            const response = await post('/falai/generate', { prompt: 'a rabbit', model: 'flux/schnell', width: 512, height: 512 });

            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({ status: 'FAILED', error: 'bad prompt' });
        });
    });

    describe('Z.AI video', () => {
        const videoBody = { prompt: 'a rabbit', model: 'cogvideox-3', quality: 'speed', size: '1280x720' };

        /**
         * Queues the generation answer and a finished job that names a video URL.
         * @param {string} url Video URL
         */
        function enqueueVideoJob(url) {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ id: 'job-1' }))
                .mockResolvedValueOnce(jsonResponse({ task_status: 'SUCCESS', video_result: [{ url }] }));
        }

        test('downloads the returned video through the strict agent without any API key', async () => {
            enqueueVideoJob('https://cdn.z.ai/out/video.mp4');
            fetchMock.mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

            const response = await post('/zai/generate-video', videoBody);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ format: 'mp4', video: 'BwgJ' });
            expectStrictDownload(fetchMock.mock.calls[2], 'https://cdn.z.ai/out/video.mp4');
        });

        test('refuses a returned video URL that is not HTTPS without requesting it', async () => {
            enqueueVideoJob('http://127.0.0.1:8000/internal.mp4');

            const response = await post('/zai/generate-video', videoBody);

            expect(response.status).toBe(500);
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });

        test('does not send the text of a failed download to the client', async () => {
            enqueueVideoJob('https://cdn.z.ai/out/video.mp4');
            fetchMock.mockResolvedValueOnce({
                ...imageResponse(Buffer.alloc(0)),
                ok: false,
                status: 403,
                text: async () => 'secret text from the remote host',
            });

            const response = await post('/zai/generate-video', videoBody);

            expect(response.status).toBe(500);
            expect(await response.text()).not.toContain('secret text');
        });

        test('accepts a video larger than the image limit', async () => {
            enqueueVideoJob('https://cdn.z.ai/out/video.mp4');
            const size = 26 * 1024 * 1024;
            fetchMock.mockResolvedValueOnce(imageResponse(Buffer.alloc(size, 1)));

            const response = await post('/zai/generate-video', videoBody);
            const json = /** @type {any} */ (await response.json());

            expect(response.status).toBe(200);
            expect(Buffer.from(json.video, 'base64')).toHaveLength(size);
        });
    });

    describe('Z.AI', () => {
        const zaiBody = { prompt: 'a rabbit', model: 'cogview-4', quality: 'standard', size: '1024x1024' };

        test('downloads the returned image through the strict agent without any API key', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.z.ai/out/image.webp' }] }))
                .mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

            const response = await post('/zai/generate', zaiBody);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ image: 'BwgJ', format: 'webp' });
            expectStrictDownload(fetchMock.mock.calls[1], 'https://cdn.z.ai/out/image.webp');
        });

        test('retries a 404 of the image URL and then succeeds', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.z.ai/out/late.png' }] }))
                .mockResolvedValueOnce(imageResponse(Buffer.alloc(0), { ok: false, status: 404 }))
                .mockResolvedValueOnce(imageResponse(Buffer.alloc(0), { ok: false, status: 404 }))
                .mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

            const response = await post('/zai/generate', zaiBody);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ image: 'BwgJ', format: 'png' });
            expect(fetchMock).toHaveBeenCalledTimes(4);
            expectStrictDownload(fetchMock.mock.calls[3], 'https://cdn.z.ai/out/late.png');
        });

        test('answers 500 without retrying when the image URL fails with another status', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.z.ai/out/denied.png' }] }))
                .mockResolvedValueOnce(imageResponse(Buffer.alloc(0), { ok: false, status: 403 }));

            const response = await post('/zai/generate', zaiBody);

            expect(response.status).toBe(500);
            expect(response.headers.get('content-type')).toContain('text/plain');
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });
    });
});
