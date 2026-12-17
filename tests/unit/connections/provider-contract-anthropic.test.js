import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import {
    SAMPLE_PNG_BUFFER,
    createFakeUpstreamServer,
    createLoopbackNetworkGuard,
    htmlErrorReply,
    initContractConfig,
    jsonReply,
    startContractApp,
} from '../../support/util/lower-risk-contract-harness.js';

const { default: actualNodeFetch } = await import('node-fetch');

let fakeServer = null;
let app = null;

const networkGuard = createLoopbackNetworkGuard({
    getFakeServer: () => fakeServer,
    getAllowedPorts: () => [app?.port],
    actualNodeFetch,
});

await jest.unstable_mockModule('node-fetch', () => ({
    default: networkGuard.guardedNodeFetch,
}));

const contractConfig = await initContractConfig('sillybunny-anthropic-cfg-');

const { router: anthropicRouter } = await import('../../../src/endpoints/anthropic.js');
const { SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');

const CAPTION_ROUTE = '/api/anthropic/caption-image';
const CLAUDE_TEST_KEY = 'test-claude-caption-key';
const SAMPLE_PNG_BASE64 = SAMPLE_PNG_BUFFER.toString('base64');
const SAMPLE_JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

describe('Anthropic endpoint contract (/api/anthropic/caption-image)', () => {
    beforeAll(async () => {
        fakeServer = await createFakeUpstreamServer();
        app = await startContractApp({
            routes: [['/api/anthropic', anthropicRouter]],
            tempPrefix: 'sillybunny-anthropic-contract-',
            secrets: { [SECRET_KEYS.CLAUDE]: CLAUDE_TEST_KEY },
            skipConfigInit: true,
        });
    });

    beforeEach(() => {
        fakeServer.reset();
        networkGuard.setBlockExternal(false);
        app.resetUser({ [SECRET_KEYS.CLAUDE]: CLAUDE_TEST_KEY });
        for (const method of ['debug', 'warn', 'error']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        networkGuard.restore();
        await app?.close();
        await fakeServer?.close();
        contractConfig.cleanup();
    });

    test.each([
        ['image/png', SAMPLE_PNG_BASE64],
        ['image/jpeg', SAMPLE_JPEG_BASE64],
    ])('sends direct Anthropic request for %s data URI and returns extracted caption', async (mimeType, base64Data) => {
        fakeServer.enqueue(jsonReply({
            id: 'msg-caption-1',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: `Caption for ${mimeType}` }],
        }));

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this image concisely.',
            image: `data:${mimeType};base64,${base64Data}`,
        });

        expect(res.status).toBe(200);
        expect(res.json).toEqual({ caption: `Caption for ${mimeType}` });
        expect(fakeServer.requests).toHaveLength(1);

        const [req] = fakeServer.requests;
        expect(req.method).toBe('POST');
        expect(req.originalUrl).toBe('https://api.anthropic.com/v1/messages');
        expect(req.headers['content-type']).toBe('application/json');
        expect(req.headers['anthropic-version']).toBe('2023-06-01');
        expect(req.headers['x-api-key']).toBe(CLAUDE_TEST_KEY);
        expect(req.json).toEqual({
            model: 'claude-3-5-sonnet-20241022',
            max_tokens: 4096,
            messages: [{
                role: 'user',
                content: [
                    {
                        type: 'image',
                        source: {
                            type: 'base64',
                            media_type: mimeType,
                            data: base64Data,
                        },
                    },
                    {
                        type: 'text',
                        text: 'Describe this image concisely.',
                    },
                ],
            }],
        });
    });

    test('uses reverse_proxy URL and proxy_password instead of stored Claude secret', async () => {
        app.clearSecrets();
        fakeServer.enqueue(jsonReply({
            content: [{ type: 'text', text: 'Caption via reverse proxy' }],
        }));

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-haiku-20241022',
            prompt: 'Caption this',
            image: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
            reverse_proxy: 'https://anthropic-proxy.example/custom/v1',
            proxy_password: 'proxy-override-secret',
        });

        expect(res.status).toBe(200);
        expect(res.json).toEqual({ caption: 'Caption via reverse proxy' });
        expect(fakeServer.requests).toHaveLength(1);
        expect(fakeServer.requests[0].originalUrl).toBe('https://anthropic-proxy.example/custom/v1/messages');
        expect(fakeServer.requests[0].headers['anthropic-version']).toBe('2023-06-01');
        expect(fakeServer.requests[0].headers['x-api-key']).toBe('proxy-override-secret');
    });

    test.each([
        [401, { type: 'error', error: { type: 'authentication_error', message: 'Invalid API key' } }],
        [429, { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limit exceeded' } }],
        [500, { type: 'error', error: { type: 'api_error', message: 'Internal upstream error' } }],
    ])('propagates upstream HTTP %i status with { error: true }', async (status, payload) => {
        fakeServer.enqueue(jsonReply(payload, status));

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this',
            image: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        });

        expect(res.status).toBe(status === 401 ? 400 : status);
        expect(res.headers.get('x-upstream-status')).toBe(status === 401 ? '401' : null);
        expect(res.json).toEqual({ error: true });
        expect(fakeServer.requests).toHaveLength(1);
    });

    test.each([
        ['empty text string', { content: [{ type: 'text', text: '' }] }],
        ['missing text field', { content: [{ type: 'text' }] }],
    ])('returns 500 No caption found when upstream returns %s', async (_label, payload) => {
        fakeServer.enqueue(jsonReply(payload, 200));

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this',
            image: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        });

        expect(res.status).toBe(500);
        expect(res.text).toBe('No caption found');
    });

    test.each([
        ['is missing', undefined],
        ['is a number', 42],
        ['is an object', { url: 'data:image/png;base64,AAAA' }],
    ])('returns 400 without calling upstream when the image %s', async (_label, image) => {
        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this',
            image,
        });

        expect(res.status).toBe(400);
        expect(fakeServer.requests).toHaveLength(0);
    });

    test.each([
        ['an empty content array', { content: [] }],
        ['no content field', {}],
    ])('returns 500 No caption found when upstream returns %s', async (_label, payload) => {
        fakeServer.enqueue(jsonReply(payload, 200));

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this',
            image: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        });

        expect(res.status).toBe(500);
        expect(res.text).toBe('No caption found');
    });

    test('returns 500 Internal server error on malformed non-JSON 200 body', async () => {
        fakeServer.enqueue(htmlErrorReply(200, '<html>not json</html>'));

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this',
            image: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        });

        expect(res.status).toBe(500);
        expect(res.text).toBe('Internal server error');
    });

    test('returns 500 Internal server error when upstream connection fails', async () => {
        fakeServer.enqueue((_recorded, _rawReq, rawRes) => {
            rawRes.destroy();
        });

        const res = await app.postJson(CAPTION_ROUTE, {
            model: 'claude-3-5-sonnet-20241022',
            prompt: 'Describe this',
            image: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        });

        expect(res.status).toBe(500);
        expect(res.text).toBe('Internal server error');
        expect(fakeServer.requests).toHaveLength(1);
    });
});
