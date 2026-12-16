import { Readable } from 'node:stream';
import { describe, expect, jest, test } from '@jest/globals';

import { downloadProviderImage, ProviderImageDownloadError } from '../../../src/provider-image-download.js';
import { requestWithNodeHttp } from '../../../src/external-media-import.js';
import { getUntrustedRequestAgent } from '../../../src/private-request-filter.js';

/**
 * Builds a response of the shape that the helper reads.
 * @param {number} status HTTP status
 * @param {Buffer|AsyncIterable<Buffer>} body Body
 * @param {Record<string, string>} [headers] Response headers
 * @returns {object} Response
 */
function makeResponse(status, body = Buffer.alloc(0), headers = {}) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (/** @type {string} */ name) => headers[name.toLowerCase()] ?? null },
        body: Buffer.isBuffer(body) ? Readable.from([body]) : body,
    };
}

/**
 * Downloads an address and returns the error it rejects with.
 * @param {Promise<unknown>} promise Download
 * @returns {Promise<any>} The error
 */
async function rejection(promise) {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error('The download did not reject');
}

describe('downloadProviderImage', () => {
    test('returns the body of an HTTPS address and sends no credentials', async () => {
        const request = jest.fn(async () => makeResponse(200, Buffer.from([1, 2, 3])));

        const bytes = await downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request });

        expect([...bytes]).toEqual([1, 2, 3]);
        const [url, options] = request.mock.calls[0];
        expect(url).toBe('https://cdn.example.com/a.png');
        expect(options.agent).toBe(getUntrustedRequestAgent());
        expect(options.redirect).toBe('manual');
        expect(Object.keys(options.headers).map(name => name.toLowerCase())).toEqual(['accept-encoding']);
    });

    test.each([
        'http://cdn.example.com/a.png',
        'ftp://cdn.example.com/a.png',
        'file:///etc/passwd',
        'data:image/png;base64,AAAA',
        'https://user:pass@cdn.example.com/a.png',
        'not a url',
        '',
    ])('refuses %j before it makes a request', async (address) => {
        const request = jest.fn();

        const error = await rejection(downloadProviderImage(address, { requestImpl: request }));

        expect(error).toBeInstanceOf(ProviderImageDownloadError);
        expect(error.message).toBe('returned an invalid image URL');
        expect(request).not.toHaveBeenCalled();
    });

    test('follows an HTTPS redirect with the same options on every hop', async () => {
        const request = jest.fn()
            .mockResolvedValueOnce(makeResponse(302, Buffer.alloc(0), { location: '/moved/b.png' }))
            .mockResolvedValueOnce(makeResponse(307, Buffer.alloc(0), { location: 'https://img.example.net/c.png' }))
            .mockResolvedValueOnce(makeResponse(200, Buffer.from([9])));

        const bytes = await downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request });

        expect([...bytes]).toEqual([9]);
        expect(request.mock.calls.map(call => call[0])).toEqual([
            'https://cdn.example.com/a.png',
            'https://cdn.example.com/moved/b.png',
            'https://img.example.net/c.png',
        ]);
        for (const [, options] of request.mock.calls) {
            expect(options.agent).toBe(getUntrustedRequestAgent());
            expect(options.redirect).toBe('manual');
        }
    });

    test.each([
        'http://cdn.example.com/b.png',
        'http://127.0.0.1:8000/internal.png',
        'file:///etc/passwd',
        'https://user:pass@cdn.example.com/b.png',
    ])('refuses a redirect to %s and does not request it', async (location) => {
        const request = jest.fn()
            .mockResolvedValueOnce(makeResponse(302, Buffer.alloc(0), { location }));

        const error = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request }));

        expect(error).toBeInstanceOf(ProviderImageDownloadError);
        expect(error.message).toBe('returned an invalid image URL');
        expect(request).toHaveBeenCalledTimes(1);
    });

    test('stops after three redirects and when a redirect has no location', async () => {
        const loop = jest.fn(async () => makeResponse(302, Buffer.alloc(0), { location: 'https://cdn.example.com/again.png' }));
        const loopError = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: loop }));
        expect(loopError.message).toBe('image download failed (too many redirects)');
        expect(loop).toHaveBeenCalledTimes(4);

        const bare = jest.fn(async () => makeResponse(302));
        const bareError = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: bare }));
        expect(bareError.message).toBe('image download failed (too many redirects)');
    });

    test('reports the status of an error answer and not its text', async () => {
        const request = jest.fn(async () => makeResponse(403, Buffer.from('<script>alert(1)</script>')));

        const error = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request }));

        expect(error.message).toBe('image download failed (HTTP 403)');
    });

    test('refuses a body that declares more than the limit without reading it', async () => {
        const body = Readable.from((async function* () {
            throw new Error('The body must not be read');
        })());
        const request = jest.fn(async () => makeResponse(200, body, { 'content-length': '2048' }));

        const error = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request, maxBytes: 1024 }));

        expect(error.message).toBe('image download failed (image is too large)');
    });

    test('stops reading a body that grows past the limit', async () => {
        let produced = 0;
        const body = Readable.from((async function* () {
            while (true) {
                produced += 512;
                yield Buffer.alloc(512);
            }
        })());
        const request = jest.fn(async () => makeResponse(200, body));

        const error = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request, maxBytes: 1024 }));

        expect(error.message).toBe('image download failed (image is too large)');
        expect(produced).toBeLessThan(1024 * 16);
        body.destroy();
    });

    test('accepts a body of exactly the limit', async () => {
        const request = jest.fn(async () => makeResponse(200, Buffer.alloc(1024)));

        const bytes = await downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request, maxBytes: 1024 });

        expect(bytes.length).toBe(1024);
    });

    test('gives up when the host does not answer in time', async () => {
        const request = jest.fn((_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        }));

        const error = await rejection(downloadProviderImage('https://cdn.example.com/a.png', { requestImpl: request, timeoutMs: 20 }));

        expect(error).toBeInstanceOf(ProviderImageDownloadError);
        expect(error.message).toBe('image download timed out');
    });

    test('does not send the address or the error text of a failed request to the client', async () => {
        const request = jest.fn(async () => {
            throw new Error('request to https://cdn.example.com/a.png?token=secret-token failed, reason: ECONNRESET');
        });

        const error = await rejection(downloadProviderImage('https://cdn.example.com/a.png?token=secret-token', { requestImpl: request }));

        expect(error.message).toBe('image download failed');
        expect(error.message).not.toContain('secret-token');
    });

    describe('with the strict agent', () => {
        test.each([
            ['node:https', requestWithNodeHttp],
            ['the runtime default', undefined],
        ])('refuses a loopback address through %s', async (_name, requestImpl) => {
            const error = await rejection(downloadProviderImage('https://127.0.0.1:9/image.png', { requestImpl, timeoutMs: 3000 }));

            expect(error).toBeInstanceOf(ProviderImageDownloadError);
            expect(error.message).toBe('image download failed');
            expect(String(error.cause?.message)).toMatch(/Blocked request to private IP address|private IP address/);
        });
    });
});
