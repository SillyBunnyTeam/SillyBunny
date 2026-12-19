import { Buffer } from 'node:buffer';
import process from 'node:process';

const SUBDOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const DEFAULT_PATH_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;
const UNSAFE_PATH_SEGMENT_CHARS = /[/?#\\@%\u0000-\u001f\u007f]/;
const UNSAFE_MULTI_SEGMENT_CHARS = /[?#\\%\u0000-\u001f\u007f]/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Error thrown when a caller-supplied provider parameter fails URL or path validation.
 */
export class InvalidProviderParameterError extends Error {
    /**
     * @param {string} message Client-safe validation error message
     */
    constructor(message) {
        super(message);
        this.name = 'InvalidProviderParameterError';
        this.statusCode = 400;
    }
}

/**
 * Checks whether a value is a single DNS subdomain label (1 to 63 ASCII letters, digits, or internal hyphens).
 * @param {unknown} value Candidate subdomain label
 * @returns {value is string} True when safe to interpolate as a single hostname label
 */
export function isSafeSubdomainLabel(value) {
    return typeof value === 'string' && SUBDOMAIN_LABEL_PATTERN.test(value);
}

/**
 * Checks whether a Google Cloud Vertex AI region is `'global'` or a valid DNS label.
 * @param {unknown} value Candidate Vertex AI region
 * @returns {value is string} True when safe to place in a Vertex AI hostname and location segment
 */
export function isSafeVertexRegion(value) {
    return value === 'global' || isSafeSubdomainLabel(value);
}

/**
 * Checks whether a value is a single URL path segment matching an allowlist pattern without dot-segments.
 * @param {unknown} value Candidate path segment
 * @param {RegExp} [pattern] Allowed character pattern for the segment
 * @returns {value is string} True when safe to place in a single URL path segment
 */
export function isSafePathSegment(value, pattern = DEFAULT_PATH_SEGMENT_PATTERN) {
    return typeof value === 'string'
        && value.length > 0
        && value !== '.'
        && value !== '..'
        && pattern.test(value);
}

/**
 * Validates a single URL path segment and returns its percent-encoded form.
 * Rejects dot-segments, separators, authority/query/fragment delimiters, percent escapes, and control characters.
 * @param {unknown} value Candidate path segment
 * @returns {string|null} Encoded path segment, or null when invalid
 */
export function encodeSafePathSegment(value) {
    if (typeof value !== 'string' || value.length === 0 || value === '.' || value === '..') {
        return null;
    }
    if (UNSAFE_PATH_SEGMENT_CHARS.test(value)) {
        return null;
    }
    return encodeURIComponent(value);
}

/**
 * Validates a slash-separated relative URL path and returns its normalized encoded form.
 * Rejects empty segments, dot-segments, query/fragment/backslash/percent/control characters, and out-of-range segment counts.
 * @param {unknown} value Candidate multi-segment path
 * @param {object} [options]
 * @param {number} [options.minSegments=1] Minimum number of slash-separated segments
 * @param {number} [options.maxSegments=4] Maximum number of slash-separated segments
 * @param {RegExp} [options.segmentPattern] Pattern each segment must match
 * @param {boolean} [options.allowAtPrefix=false] Allows a literal `@` prefix on the first segment (such as `@cf/org/model`)
 * @returns {string|null} Normalized path joined by `/`, or null when invalid
 */
export function normalizeSafeMultiSegmentPath(value, {
    minSegments = 1,
    maxSegments = 4,
    segmentPattern = DEFAULT_PATH_SEGMENT_PATTERN,
    allowAtPrefix = false,
} = {}) {
    if (typeof value !== 'string' || value.length === 0 || UNSAFE_MULTI_SEGMENT_CHARS.test(value)) {
        return null;
    }
    const segments = value.split('/');
    if (segments.length < minSegments || segments.length > maxSegments) {
        return null;
    }

    const normalized = [];
    for (let index = 0; index < segments.length; index++) {
        const segment = segments[index];
        if (!segment || segment === '.' || segment === '..') {
            return null;
        }
        if (allowAtPrefix && index === 0 && segment.startsWith('@')) {
            const tail = segment.slice(1);
            if (!tail || tail === '.' || tail === '..' || !segmentPattern.test(tail)) {
                return null;
            }
            normalized.push(`@${encodeURIComponent(tail)}`);
            continue;
        }
        if (!segmentPattern.test(segment)) {
            return null;
        }
        normalized.push(encodeURIComponent(segment));
    }

    return normalized.join('/');
}

/**
 * Checks whether a hostname equals a domain or is a subdomain of it, ignoring trailing dots and case.
 * @param {unknown} host Candidate hostname
 * @param {string} domain Base domain to match against
 * @returns {boolean} True when host matches domain or a subdomain of domain
 */
export function isHostMatchingDomain(host, domain) {
    if (typeof host !== 'string' || typeof domain !== 'string') {
        return false;
    }
    const normalizedHost = host.toLowerCase().replace(/\.+$/, '');
    const normalizedDomain = domain.toLowerCase().replace(/\.+$/, '');
    if (!normalizedHost || !normalizedDomain) {
        return false;
    }
    return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

/**
 * Checks that a job URL from a provider's answer is HTTPS without credentials on the provider's own domain.
 * A request to such a URL carries the API key, so a URL on another host must get no request at all.
 * @param {unknown} value Candidate URL from the provider's answer
 * @param {string} domain The provider's domain; its subdomains match too
 * @returns {boolean} True when the key may be sent to the URL
 */
export function isProviderJobUrl(value, domain) {
    try {
        const url = new URL(String(value));
        return url.protocol === 'https:' && !url.username && !url.password && isHostMatchingDomain(url.hostname, domain);
    } catch {
        return false;
    }
}

/**
 * Ensures an outbound HTTP(S) target URL has an HTTP(S) scheme, no embedded credentials, and passes any caller callback.
 * @param {URL} urlObj Parsed URL
 * @param {((url: URL) => boolean | void | Promise<boolean | void>) | null} validateUrl Optional caller validation callback
 */
async function assertAllowedUntrustedUrl(urlObj, validateUrl) {
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
        throw new Error(`Unsupported protocol: ${urlObj.protocol}`);
    }
    if (urlObj.username !== '' || urlObj.password !== '') {
        throw new Error('URLs with embedded credentials are not allowed');
    }
    if (typeof validateUrl === 'function') {
        const result = await validateUrl(urlObj);
        if (result === false) {
            throw new Error('URL failed validation');
        }
    }
}

/**
 * Normalizes headers for `requestWithNodeHttp`, forcing `Accept-Encoding: identity` because `node:http` does not auto-decompress responses.
 * @param {Record<string, string>} headers Caller headers
 * @returns {Record<string, string>} Headers safe for `requestWithNodeHttp`
 */
function buildNodeHttpHeaders(headers) {
    /** @type {Record<string, string>} */
    const normalized = {};
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === 'accept-encoding') {
            continue;
        }
        normalized[key] = value;
    }
    normalized['Accept-Encoding'] = 'identity';
    return normalized;
}

/**
 * Wraps a raw `requestWithNodeHttp` response (or minimal test double) so callers can rely on `.url`, `.text()`, and `.arrayBuffer()` across Node and Bun.
 * @param {any} response Raw response returned by `node-fetch` or `requestWithNodeHttp`
 * @param {string} finalUrl Resolved URL after any redirects
 * @returns {any} Response-compatible object
 */
function normalizeUntrustedResponse(response, finalUrl) {
    if (typeof response?.text === 'function' && typeof response?.arrayBuffer === 'function' && typeof response?.url === 'string') {
        return response;
    }

    /** @type {Promise<Buffer>|null} */
    let bodyPromise = null;
    const readBuffer = () => {
        if (!bodyPromise) {
            bodyPromise = (async () => {
                const chunks = [];
                if (response?.body && typeof response.body[Symbol.asyncIterator] === 'function') {
                    for await (const chunk of response.body) {
                        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                    }
                }
                return Buffer.concat(chunks);
            })();
        }
        return bodyPromise;
    };

    return {
        ok: Boolean(response?.ok),
        status: response?.status ?? 0,
        statusText: response?.statusText ?? '',
        url: typeof response?.url === 'string' ? response.url : finalUrl,
        headers: response?.headers,
        body: response?.body ?? null,
        text: typeof response?.text === 'function'
            ? () => response.text()
            : async () => (await readBuffer()).toString('utf8'),
        arrayBuffer: typeof response?.arrayBuffer === 'function'
            ? () => response.arrayBuffer()
            : async () => {
                const buffer = await readBuffer();
                return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
            },
    };
}

/**
 * Destroys or cancels an unread HTTP response body stream so its underlying socket does not linger.
 * @param {any} response Fetch or `node:http` response object
 */
export function discardUntrustedResponseBody(response) {
    if (!response?.body) {
        return;
    }
    if (typeof response.body.destroy === 'function') {
        response.body.destroy();
    } else if (typeof response.body.cancel === 'function') {
        void Promise.resolve(response.body.cancel()).catch(() => {});
    }
}

/** @type {Promise<{ fetch: typeof import('node-fetch').default, requestWithNodeHttp: typeof import('./external-media-import.js').requestWithNodeHttp, getUntrustedRequestAgent: typeof import('./private-request-filter.js').getUntrustedRequestAgent }>|null} */
let untrustedTransportPromise = null;

// Load transport modules lazily so pure URL validators do not pull server config or util modules at import time.
// external-media-import.js statically imports node-fetch and private-request-filter.js.
// Share one sequential load in dependency order so overlapping dynamic imports do not fail in Jest's VM module linker.
function loadUntrustedTransport() {
    untrustedTransportPromise ??= (async () => {
        const { default: fetch } = await import('node-fetch');
        const { getUntrustedRequestAgent } = await import('./private-request-filter.js');
        const { requestWithNodeHttp } = await import('./external-media-import.js');
        return { fetch, requestWithNodeHttp, getUntrustedRequestAgent };
    })().catch((error) => {
        untrustedTransportPromise = null;
        throw error;
    });
    return untrustedTransportPromise;
}

/**
 * Fetches an untrusted HTTP(S) URL with SSRF protection on both Node.js and Bun, manually checking every redirect hop.
 * Uses `requestWithNodeHttp` under Bun because Bun aliases `node-fetch` to its built-in `fetch`, which ignores `options.agent`.
 * @param {string|URL} initialUrl Target HTTP(S) URL
 * @param {object} [options]
 * @param {Record<string, string>} [options.headers={}] Request headers
 * @param {number} [options.maxRedirects=5] Maximum number of redirect hops to follow
 * @param {number} [options.timeoutMs=30000] Timeout in milliseconds for connect, redirect hops, and response headers
 * @param {((url: URL) => boolean | void | Promise<boolean | void>) | null} [options.validateUrl=null] Optional validator invoked on the initial URL and every redirect hop
 * @param {Function | null} [options.requestImpl=null] Optional request transport override for tests
 * @param {boolean} [options.allowPrivateAddresses=false] Skip the strict agent so a private or loopback target connects. Only for a target that the operator has whitelisted, which `validateUrl` must enforce on every hop.
 * @returns {Promise<{ok: boolean, status: number, statusText: string, url: string, headers: {get: (name: string) => string|null}, body: any, text: () => Promise<string>, arrayBuffer: () => Promise<ArrayBuffer>}>}
 */
export async function fetchUntrustedUrl(initialUrl, {
    headers = {},
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    validateUrl = null,
    requestImpl = null,
    allowPrivateAddresses = false,
} = {}) {
    if (typeof initialUrl !== 'string' && !(initialUrl instanceof URL)) {
        throw new Error('Invalid URL');
    }

    let currentUrl = new URL(initialUrl.toString());
    await assertAllowedUntrustedUrl(currentUrl, validateUrl);

    const {
        fetch,
        requestWithNodeHttp,
        getUntrustedRequestAgent,
    } = await loadUntrustedTransport();

    // Bun aliases `node-fetch` to its built-in `fetch()`, which ignores `options.agent`, so Bun routes through `node:http`/`node:https`.
    const useNodeHttp = !requestImpl && typeof process.versions?.bun === 'string';
    const performRequest = requestImpl ?? (useNodeHttp ? requestWithNodeHttp : fetch);
    const requestHeaders = performRequest === requestWithNodeHttp ? buildNodeHttpHeaders(headers) : headers;

    const controller = new AbortController();
    const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs)
        : null;
    timer?.unref?.();

    try {
        for (let redirectCount = 0; ; redirectCount++) {
            const response = await performRequest(currentUrl.toString(), {
                headers: requestHeaders,
                agent: allowPrivateAddresses ? undefined : getUntrustedRequestAgent(),
                redirect: 'manual',
                signal: controller.signal,
            });

            if (REDIRECT_STATUSES.has(response?.status)) {
                const location = response.headers?.get?.('location');
                discardUntrustedResponseBody(response);
                if (!location) {
                    throw new Error('Redirect response missing Location header');
                }
                if (redirectCount >= maxRedirects) {
                    throw new Error(`Too many redirects (exceeded ${maxRedirects})`);
                }
                const nextUrl = new URL(location, currentUrl);
                await assertAllowedUntrustedUrl(nextUrl, validateUrl);
                currentUrl = nextUrl;
                continue;
            }

            return normalizeUntrustedResponse(response, currentUrl.toString());
        }
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}
