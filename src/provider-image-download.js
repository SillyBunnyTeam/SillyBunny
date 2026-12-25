import fetch from 'node-fetch';

import { discardResponseBody, readResponseBufferBounded, requestWithNodeHttp } from './external-media-import.js';
import { getUntrustedRequestAgent } from './private-request-filter.js';

const MAX_PROVIDER_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * Error whose message is safe to send to the client: it holds no address, no header and no text from the remote host.
 */
export class ProviderImageDownloadError extends Error {
    /**
     * @param {string} message Message for the client
     * @param {unknown} [cause] The error that caused this one, for the server log
     * @param {number} [status] HTTP status of the host's answer, when the host answered with an error
     */
    constructor(message, cause, status) {
        super(message, { cause });
        this.name = 'ProviderImageDownloadError';
        this.status = status;
    }
}

/**
 * Parses an image address and accepts HTTPS without credentials only.
 * @param {string|URL} value Address to parse
 * @returns {URL} Parsed address
 */
function parseHttpsUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new ProviderImageDownloadError('returned an invalid image URL');
    }
    if (url.protocol !== 'https:' || url.username || url.password) {
        throw new ProviderImageDownloadError('returned an invalid image URL');
    }
    return url;
}

/**
 * Names the cause of a failed request in words that hold no data from the remote host.
 * @param {any} error Error that the request or the body read threw
 * @returns {string} Message for the client
 */
function describeFailure(error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        return 'image download timed out';
    }
    if (/maximum size/.test(String(error?.message))) {
        return 'image download failed (image is too large)';
    }
    return 'image download failed';
}

/**
 * Downloads an image from the HTTPS address that an image provider's answer names.
 * The address is remote data, so a redirect hop gets the same checks as the first request: HTTPS without credentials,
 * the agent from `getUntrustedRequestAgent()` that refuses private addresses, and a limit on time and size.
 * @param {string} imageUrl Address from the provider's answer
 * @param {object} [options]
 * @param {number} [options.maxBytes] Largest body that is read
 * @param {number} [options.timeoutMs] Time limit of the whole download, redirects included
 * @param {Function} [options.requestImpl] Request function, for tests; the default is chosen by runtime
 * @returns {Promise<Buffer>} Image bytes
 * @throws {ProviderImageDownloadError} When the address is not HTTPS, the host answers with an error status, redirects too often or sends more than `maxBytes`, or the request fails
 */
export async function downloadProviderImage(imageUrl, { maxBytes = MAX_PROVIDER_IMAGE_BYTES, timeoutMs = DOWNLOAD_TIMEOUT_MS, requestImpl } = {}) {
    // Bun aliases `node-fetch` to its built-in `fetch()`, which ignores `agent`, so Bun requests go through node:https.
    const performRequest = requestImpl ?? (typeof process.versions?.bun === 'string' ? requestWithNodeHttp : fetch);
    const signal = AbortSignal.timeout(timeoutMs);
    let currentUrl = parseHttpsUrl(imageUrl);

    try {
        for (let redirectCount = 0; ; redirectCount++) {
            const response = await performRequest(currentUrl.toString(), {
                headers: { 'Accept-Encoding': 'identity' },
                agent: getUntrustedRequestAgent(),
                compress: false,
                redirect: 'manual',
                signal,
            });

            if (response.status >= 300 && response.status < 400) {
                const location = response.headers?.get?.('location');
                discardResponseBody(response);
                if (!location || redirectCount >= MAX_REDIRECTS) {
                    throw new ProviderImageDownloadError('image download failed (too many redirects)');
                }
                currentUrl = parseHttpsUrl(new URL(location, currentUrl));
                continue;
            }

            if (!response.ok) {
                discardResponseBody(response);
                throw new ProviderImageDownloadError(`image download failed (HTTP ${response.status})`, undefined, response.status);
            }

            return await readResponseBufferBounded(response, maxBytes);
        }
    } catch (error) {
        if (error instanceof ProviderImageDownloadError) {
            throw error;
        }
        throw new ProviderImageDownloadError(describeFailure(error), error);
    }
}
