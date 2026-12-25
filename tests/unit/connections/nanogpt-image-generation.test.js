import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
const readSecretMock = jest.fn();
const mockUntrustedAgent = { isUntrustedAgent: true };

jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../../../src/endpoints/secrets.js', () => ({
    readSecret: readSecretMock,
    SECRET_KEYS: {
        NANOGPT: 'api_key_nanogpt',
    },
}));
jest.unstable_mockModule('../../../src/private-request-filter.js', () => ({
    getUntrustedRequestAgent: jest.fn(() => mockUntrustedAgent),
}));
// The real module reads config.yaml at import, and these tests set no config path.
jest.unstable_mockModule('../../../src/nanogpt-host.js', () => ({
    NANOGPT_HOST: 'https://nano-gpt.com',
}));

describe('NanoGPT generation', () => {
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
        readSecretMock.mockImplementation((_dirs, key) => key === 'api_key_nanogpt' ? 'nanogpt-secret-key' : null);
    });

    /**
     * Posts a generation request to the NanoGPT route.
     * @param {string} prompt Prompt text
     * @returns {Promise<Response>} Route response
     */
    function generate(prompt) {
        return fetch(`${baseUrl}/nanogpt/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt }),
        });
    }

    /**
     * Builds a response of the shape that the download helper reads.
     * @param {Buffer} bytes Body
     * @param {object} [overrides] Fields that replace the defaults
     * @returns {object} Response
     */
    function imageResponse(bytes, overrides = {}) {
        const { Readable } = jest.requireActual('node:stream');
        return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            body: Readable.from([bytes]),
            ...overrides,
        };
    }

    test('returns inline b64_json without making a second request', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ data: [{ b64_json: 'aW5saW5lLWltYWdl' }] }),
        });

        const response = await generate('a rabbit');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ image: 'aW5saW5lLWltYWdl' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test('downloads an HTTPS image URL through the untrusted request agent without the API key', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ data: [{ url: 'https://cdn.example.com/generated/large.png' }] }),
            })
            .mockResolvedValueOnce(imageResponse(Buffer.from([7, 8, 9])));

        const response = await generate('a large painting');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ image: 'BwgJ' });
        expect(fetchMock).toHaveBeenCalledTimes(2);

        const [downloadUrl, downloadOptions] = fetchMock.mock.calls[1];
        expect(downloadUrl).toBe('https://cdn.example.com/generated/large.png');
        expect(downloadOptions.agent).toBe(mockUntrustedAgent);
        expect(downloadOptions.signal).toBeInstanceOf(AbortSignal);
        expect(downloadOptions.redirect).toBe('manual');
        expect(JSON.stringify(downloadOptions.headers ?? {}).toLowerCase()).not.toContain('api-key');
        expect(JSON.stringify(downloadOptions.headers ?? {})).not.toContain('nanogpt-secret-key');
    });

    test('rejects non-HTTPS and malformed image URLs without a second request', async () => {
        for (const badUrl of ['http://127.0.0.1:8000/internal.png', 'not-a-valid-url', 'file:///etc/passwd', 'https://user:pass@cdn.example.com/a.png']) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValueOnce({
                ok: true,
                json: async () => ({ data: [{ url: badUrl }] }),
            });

            const response = await generate('ssrf test');

            expect(response.status).toBe(500);
            expect(await response.text()).toBe('NanoGPT returned an invalid image URL.');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        }
    });

    test('reports the HTTP status when the image download fails, without the host text or the URL', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ data: [{ url: 'https://cdn.example.com/expired.png?token=secret-token' }] }),
            })
            .mockResolvedValueOnce(imageResponse(Buffer.from('<script>alert(1)</script>'), { ok: false, status: 403 }));

        const response = await generate('expired link');
        const text = await response.text();

        expect(response.status).toBe(500);
        expect(text).toBe('NanoGPT image download failed (HTTP 403).');
        expect(text).not.toContain('secret-token');
    });

    test('does not send the URL of a failed download to the client', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ data: [{ url: 'https://cdn.example.com/a.png?token=secret-token' }] }),
            })
            .mockRejectedValueOnce(new Error('request to https://cdn.example.com/a.png?token=secret-token failed, reason: ECONNRESET'));

        const response = await generate('network failure');
        const text = await response.text();

        expect(response.status).toBe(500);
        expect(text).toBe('NanoGPT image download failed.');
    });

    test('forwards upstream NanoGPT error text on non-OK responses', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 402,
            text: async () => '{"error":"Insufficient balance"}',
        });

        const response = await generate('balance error');

        expect(response.status).toBe(500);
        expect(await response.text()).toBe('{"error":"Insufficient balance"}');
    });
});
