import fetch from 'node-fetch';
import { forwardFetchResponse } from '../util.js';
// SillyBunny: unmap IPv4-mapped IPv6 addresses so [::ffff:127.0.0.1] cannot bypass the circular-request loopback check.
import { unmapIpv4Address } from '../private-address-forms.js';

// SillyBunny: normalize origin host, port, and loopback aliases so scheme casing, default ports, or localhost aliases cannot bypass the circular-request check.
function normalizePort(urlObj) {
    if (urlObj.port) {
        return urlObj.port;
    }
    return urlObj.protocol === 'https:' ? '443' : '80';
}

function normalizeHostname(hostname) {
    const stripped = hostname.toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
    return unmapIpv4Address(stripped) || stripped;
}

function isLoopbackHost(hostname) {
    return hostname === 'localhost'
        || hostname.endsWith('.localhost')
        || hostname === '::1'
        || hostname === '0:0:0:0:0:0:0:1'
        || /^127(?:\.\d{1,3}){3}$/.test(hostname)
        || hostname === '0.0.0.0'
        || hostname === '::';
}

/** Headers that belong to the connection to SillyTavern, or that identify the user to it. */
const HEADERS_TO_REMOVE = [
    'x-csrf-token', 'host', 'referer', 'origin', 'cookie', 'proxy-authorization',
    'x-forwarded-for', 'x-forwarded-protocol', 'x-forwarded-proto',
    'x-forwarded-host', 'x-real-ip', 'sec-fetch-mode',
    'sec-fetch-site', 'sec-fetch-dest',
    // Added by a reverse proxy that signs users in
    'remote-user', 'remote-groups', 'remote-name', 'remote-email',
];
const REMOVED_HEADER_PREFIXES = ['x-authentik-'];

/**
 * Removes the headers that may not leave SillyTavern.
 * @param {Record<string, string | string[]>} headers Headers of the incoming request, changed in place
 */
export function removePrivateHeaders(headers) {
    for (const name of Object.keys(headers)) {
        if (HEADERS_TO_REMOVE.includes(name) || REMOVED_HEADER_PREFIXES.some(prefix => name.startsWith(prefix))) {
            delete headers[name];
        }
    }

    // The browser adds the basic auth credentials of SillyTavern, or of a proxy in front of it, to every request
    if (/^basic\s/i.test(String(headers.authorization ?? ''))) {
        delete headers.authorization;
    }
}

/**
 * Middleware to proxy requests to a different domain
 * @param {import('express').Request} req Express request object
 * @param {import('express').Response} res Express response object
 */
export default async function corsProxyMiddleware(req, res) {
    const url = req.params.url; // get the url from the request path

    // SillyBunny: parse and enforce HTTP(S) before comparing normalized target and server origins.
    let targetUrl;
    try {
        targetUrl = new URL(url);
    } catch {
        return res.status(400).send('Invalid proxy URL');
    }

    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
        return res.status(400).send('Invalid proxy URL protocol');
    }

    // Disallow circular requests
    const hostHeader = req.get('host');
    if (hostHeader) {
        try {
            const serverUrl = new URL(`${req.protocol}://${hostHeader}`);
            const targetHost = normalizeHostname(targetUrl.hostname);
            const serverHost = normalizeHostname(serverUrl.hostname);
            const sameHost = targetHost === serverHost || (isLoopbackHost(targetHost) && isLoopbackHost(serverHost));
            if (sameHost && normalizePort(targetUrl) === normalizePort(serverUrl)) {
                return res.status(400).send('Circular requests are not allowed');
            }
        } catch {
            return res.status(400).send('Invalid request host');
        }
    }

    try {
        const headers = JSON.parse(JSON.stringify(req.headers));
        removePrivateHeaders(headers);

        // Force a set of encodings that node-fetch/undici can transparently decompress.
        // Some origins (e.g. Cloudflare-fronted sites) will respond with zstd when a browser's
        // full Accept-Encoding list is forwarded as-is; undici does not decode zstd, so the raw
        // compressed bytes would otherwise be piped straight through to the client as garbage.
        headers['accept-encoding'] = 'gzip, deflate, br';

        const bodyMethods = ['POST', 'PUT', 'PATCH'];

        const response = await fetch(targetUrl.toString(), {
            method: req.method,
            headers: headers,
            body: bodyMethods.includes(req.method) ? JSON.stringify(req.body) : undefined,
        });

        // Copy over relevant response params to the proxy response
        await forwardFetchResponse(response, res);
    } catch (error) {
        console.error('Error in CORS proxy middleware:', error);
        if (!res.headersSent) {
            return res.sendStatus(500);
        }
        return res.end();
    }
}
