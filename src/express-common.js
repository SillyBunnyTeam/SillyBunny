import ipaddr from 'ipaddr.js';
import ipMatching from 'ip-matching';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { getConfigValue } from './util.js';

const noopMiddleware = (_req, _res, next) => next();
/** @deprecated Do not use. A global middleware is provided at the application level. */
export const jsonParser = noopMiddleware;
/** @deprecated Do not use. A global middleware is provided at the application level. */
export const urlencodedParser = noopMiddleware;

// SillyBunny: pre-compile CIDR whitelist matchers once per array snapshot instead of parsing on every request.
/**
 * @typedef {object} CompiledIpPatterns
 * @property {string[]} snapshot
 * @property {ReturnType<typeof ipMatching.getMatch>[]} matchers
 * @property {boolean} allowsIpv4Loopback
 * @property {boolean} allowsIpv6Loopback
 */

/** @type {WeakMap<string[], CompiledIpPatterns>} */
const compiledPatternsCache = new WeakMap();

function isSamePatternList(snapshot, patterns) {
    if (snapshot.length !== patterns.length) {
        return false;
    }
    for (let index = 0; index < snapshot.length; index++) {
        if (snapshot[index] !== patterns[index]) {
            return false;
        }
    }
    return true;
}

/**
 * Pre-compiles IP/CIDR whitelist patterns once per array snapshot and caches loopback booleans.
 * @param {string[]} patterns Valid IP/CIDR pattern strings
 * @returns {CompiledIpPatterns}
 */
export function compileIpPatterns(patterns) {
    if (!Array.isArray(patterns) || patterns.length === 0) {
        return {
            snapshot: [],
            matchers: [],
            allowsIpv4Loopback: false,
            allowsIpv6Loopback: false,
        };
    }

    const cached = compiledPatternsCache.get(patterns);
    if (cached && isSamePatternList(cached.snapshot, patterns)) {
        return cached;
    }

    const matchers = [];
    for (const pattern of patterns) {
        try {
            matchers.push(ipMatching.getMatch(pattern));
        } catch {
            // Invalid patterns are ignored so untrusted lookups never throw.
        }
    }

    const compiled = {
        snapshot: patterns.slice(),
        matchers,
        allowsIpv4Loopback: matchers.some(matcher => ipMatching.matches('127.0.0.1', matcher)),
        allowsIpv6Loopback: matchers.some(matcher => ipMatching.matches('::1', matcher)),
    };
    compiledPatternsCache.set(patterns, compiled);
    return compiled;
}

/**
 * Gets the IP address of the client from the request object.
 * @param {import('express').Request} req Request object
 * @returns {string} IP address of the client
 */
export function getIpFromRequest(req) {
    let clientIp = req.socket.remoteAddress;
    if (!clientIp) {
        return 'unknown';
    }
    // SillyBunny: fast-path loopback socket addresses before parsing with ipaddr.js.
    if (clientIp === '127.0.0.1' || clientIp === '::ffff:127.0.0.1') {
        return '127.0.0.1';
    }
    if (clientIp === '::1') {
        return '::1';
    }
    let ip = ipaddr.parse(clientIp);
    // Check if the IP address is IPv4-mapped IPv6 address
    if (ip.kind() === 'ipv6' && ip instanceof ipaddr.IPv6 && ip.isIPv4MappedAddress()) {
        const ipv4 = ip.toIPv4Address().toString();
        clientIp = ipv4;
    } else {
        clientIp = ip.toString();
    }
    return clientIp;
}

// SillyBunny: the strict matcher also serves the upstream forwarded-address API.
export { isIpInPatterns as ipMatchesAny };

/**
 * @typedef {object} ForwardedIpOptions
 * @property {boolean} xRealIp Read the X-Real-IP header
 * @property {boolean} cfConnectingIp Read the CF-Connecting-IP header
 * @property {boolean} xForwardedFor Read the X-Forwarded-For header
 * @property {boolean} requireTrustedProxy Only read the headers of a request that a trusted proxy sent
 * @property {string[]} trustedProxies IP patterns of the trusted proxies. A single '*' trusts everyone.
 * @property {boolean} [everyClient] Read every X-Forwarded-For entry that is not a trusted proxy, instead of one client address
 * SillyBunny: `everyClient` serves the IP whitelist, which rejects a request when one of the entries is not listed.
 */

/**
 * Checks if an address is one of the trusted proxies.
 * @param {string} ip IP address to check
 * @param {string[]} trustedProxies IP patterns of the trusted proxies
 * @returns {boolean} True if the address is a trusted proxy
 */
function isTrustedProxy(ip, trustedProxies) {
    // SillyBunny: isIpInPatterns() is the strict precompiled matcher that the ipMatchesAny name exports.
    return trustedProxies.includes('*') || isIpInPatterns(ip, trustedProxies);
}

/**
 * Reads the client IP address from the forwarding headers of a request.
 * @param {import('node:http').IncomingHttpHeaders} headers Request headers
 * @param {string} peerIp Address the request was received from
 * @param {ForwardedIpOptions} options Which headers to read, and from whom
 * @returns {string|undefined} The client IP address, if a header names one
 */
export function readForwardedIp(headers, peerIp, options) {
    // Anyone can send these headers. They only mean something when a known proxy has written them.
    if (options.requireTrustedProxy && !isTrustedProxy(peerIp, options.trustedProxies)) {
        return undefined;
    }

    // SillyBunny: a proxy may pass other client-supplied headers through unchanged.
    const addresses = new Set(readForwardedIps(headers, options).map(normalizeIpAddress));
    return addresses.size === 1 ? [...addresses][0] ?? undefined : undefined;
}

function normalizeIpAddress(address) {
    if (typeof address !== 'string') {
        return null;
    }
    // SillyBunny: fast-path canonical loopback strings before running ipaddr.js validation.
    if (address === '127.0.0.1' || address === '::ffff:127.0.0.1') {
        return '127.0.0.1';
    }
    if (address === '::1') {
        return '::1';
    }
    const text = address.trim();
    if (!ipaddr.IPv4.isValidFourPartDecimal(text) && !ipaddr.IPv6.isValid(text)) {
        return null;
    }
    const ip = ipaddr.process(text);
    return ip instanceof ipaddr.IPv6 ? new ipaddr.IPv6(ip.parts).toString() : ip.toString();
}

/**
 * Checks if an address matches any of the IP patterns.
 * @param {unknown} address Address text
 * @param {string[]} patterns Valid IP patterns, such as whitelist entries
 * @returns {boolean} True if the address matches a pattern, false for a value that is not an IP address
 */
export function isIpInPatterns(address, patterns) {
    // SillyBunny: match against pre-compiled CIDR entries and O(1) loopback flags.
    const compiled = compileIpPatterns(patterns);
    if (compiled.matchers.length === 0) {
        return false;
    }
    if (address === '127.0.0.1' || address === '::ffff:127.0.0.1') {
        return compiled.allowsIpv4Loopback;
    }
    if (address === '::1') {
        return compiled.allowsIpv6Loopback;
    }
    const ip = normalizeIpAddress(address);
    if (ip === null) {
        return false;
    }
    if (ip === '127.0.0.1') {
        return compiled.allowsIpv4Loopback;
    }
    if (ip === '::1') {
        return compiled.allowsIpv6Loopback;
    }
    return compiled.matchers.some(matcher => ipMatching.matches(ip, matcher));
}

// SillyBunny: the server cannot tell which forwarded header its proxy set and which one a client sent through it, so every enabled header counts.
/**
 * Lists the client addresses that the enabled forwarded headers name.
 * Each proxy adds the address it received the request from at the end of X-Forwarded-For, so the list is read from the right:
 * entries of trusted hops are skipped, and the first other entry is the client. When every entry is a trusted hop, the leftmost entry is the client.
 * @param {import('express').Request} req Express request object
 * @param {string[]} trustedProxies IP patterns of the hops whose X-Forwarded-For entries are believed
 * @returns {string[]} The addresses as the headers carry them, in the order X-Real-IP, CF-Connecting-IP, X-Forwarded-For
 */
export function getForwardedIps(req, trustedProxies, { readConfig = getConfigValue } = {}) {
    const headers = req?.headers;
    if (!headers) {
        return [];
    }
    const rawRealIp = headers['x-real-ip'];
    const rawCfConnectingIp = headers['cf-connecting-ip'];
    const rawForwardedFor = headers['x-forwarded-for'];
    // SillyBunny: short-circuit before reading config when no forwarded IP headers are present.
    if (!rawRealIp && !rawCfConnectingIp && !rawForwardedFor) {
        return [];
    }
    if (req.socket?.remoteAddress && !isTrustedProxy(getIpFromRequest(req), trustedProxies)) {
        return [];
    }

    return readForwardedIps(headers, {
        xRealIp: rawRealIp && readConfig('forwardedHeaders.xRealIp', true, 'boolean'),
        cfConnectingIp: rawCfConnectingIp && readConfig('forwardedHeaders.cfConnectingIp', false, 'boolean'),
        xForwardedFor: rawForwardedFor && readConfig('forwardedHeaders.xForwardedFor', true, 'boolean'),
        requireTrustedProxy: true,
        trustedProxies,
    });
}

function readForwardedIps(headers, options) {
    const forwardedIps = [];

    if (headers['x-real-ip'] && options.xRealIp) {
        forwardedIps.push(headers['x-real-ip'].toString());
    }

    if (headers['cf-connecting-ip'] && options.cfConnectingIp) {
        forwardedIps.push(headers['cf-connecting-ip'].toString());
    }

    if (headers['x-forwarded-for'] && options.xForwardedFor) {
        const ipList = headers['x-forwarded-for'].toString().split(',').map(ip => ip.trim()).filter(Boolean);
        // SillyBunny: a proxy that is not trusted can pass on any entry that a client wrote, so a check that rejects reads them all.
        const clients = options.everyClient ? ipList.filter(ip => !isTrustedProxy(ip, options.trustedProxies)) : [];
        if (clients.length > 0) {
            forwardedIps.push(...clients);
        } else {
            const clientIp = options.requireTrustedProxy
                ? ipList.findLast(ip => !isTrustedProxy(ip, options.trustedProxies)) ?? ipList[0]
                : ipList[0];
            forwardedIps.push(clientIp ?? '');
        }
    }

    return forwardedIps;
}

let trustedProxies = null;
/** @type {string[] | null} */
let trustedProxiesSource = null;

/**
 * Gets the IP patterns of the hops whose forwarded headers are believed.
 * @returns {string[]} The valid trusted proxy entries
 */
export function getTrustedProxies() {
    const configured = getConfigValue('forwardedHeaders.trustedProxies', ['127.0.0.1', '::1']);
    const entries = Array.isArray(configured) ? configured : [];
    // SillyBunny: environment overrides produce a fresh array for each lookup.
    if (trustedProxies === null
        || trustedProxiesSource === null
        || !isSamePatternList(trustedProxiesSource, entries)
    ) {
        trustedProxiesSource = entries.slice();
        trustedProxies = entries.includes('*')
            ? ['*']
            : filterValidIpPatterns(entries, (entry, message) => `Warning: Ignoring invalid forwardedHeaders.trustedProxies entry ${entry} - ${message}`);
        compileIpPatterns(trustedProxies);
    }
    return trustedProxies;
}

/**
 * Gets the forwarded header options from the config.
 * @param {Partial<ForwardedIpOptions>} [overrides] Values to use instead of the configured ones
 * @returns {ForwardedIpOptions} Options for reading the forwarding headers
 */
function getForwardedIpOptions(overrides = {}) {
    return {
        xRealIp: !!getConfigValue('forwardedHeaders.xRealIp', true, 'boolean'),
        cfConnectingIp: !!getConfigValue('forwardedHeaders.cfConnectingIp', false, 'boolean'),
        xForwardedFor: !!getConfigValue('forwardedHeaders.xForwardedFor', true, 'boolean'),
        requireTrustedProxy: !!getConfigValue('forwardedHeaders.requireTrustedProxy', true, 'boolean'),
        trustedProxies: getTrustedProxies(),
        ...overrides,
    };
}

// SillyBunny: getTrustedProxies() is above and exported. It reads the config on each call and compiles again only when the
// list changes, so that an environment override takes effect.

/** Peers that were already told about, so the hint below is printed once for each. */
const ignoredHeaderPeers = new Set();
const MAX_IGNORED_HEADER_HINTS = 50;

/**
 * Prints a hint when forwarding headers were sent by someone who is not a trusted proxy.
 * @param {import('express').Request} req Express request object
 * @param {string} peerIp Address the request was received from
 * @param {ForwardedIpOptions} options Options the headers were read with
 */
function hintAtIgnoredHeaders(req, peerIp, options) {
    if (ignoredHeaderPeers.has(peerIp) || ignoredHeaderPeers.size >= MAX_IGNORED_HEADER_HINTS) {
        return;
    }
    if (readForwardedIp(req.headers, peerIp, { ...options, requireTrustedProxy: false }) === undefined) {
        return;
    }
    ignoredHeaderPeers.add(peerIp);
    console.warn(`Ignored the forwarded client address in a request from ${peerIp}, which is not a trusted proxy. If this is your reverse proxy, add it to forwardedHeaders.trustedProxies in config.yaml.`);
}

/**
 * Get the client IP address from the request headers.
 * With `forwardedHeaders.requireTrustedProxy` enabled, the headers are only read if a trusted proxy sent the request.
 * @param {import('express').Request} req Express request object
 * @returns {string|undefined} The client IP address
 */
export function getRealOrForwardedIp(req) {
    const peerIp = getIpFromRequest(req);
    const options = getForwardedIpOptions();
    const forwardedIp = readForwardedIp(req.headers, peerIp, options);
    // SillyBunny: hint only for a sender that is not trusted. readForwardedIp() also gives undefined for a trusted proxy whose
    // claims disagree, and the hint would call that proxy untrusted.
    if (options.requireTrustedProxy && !isTrustedProxy(peerIp, options.trustedProxies)) {
        hintAtIgnoredHeaders(req, peerIp, options);
    }
    return forwardedIp;
}

/**
 * Get the address the request headers name as the client, no matter who sent the request.
 * This is a claim, not a fact. Only use it to reject a request, never to allow something.
 * @param {import('express').Request} req Express request object
 * @param {(address: string) => boolean} [matches] Select a claim to reject.
 * @returns {string|undefined} The claimed client IP address
 */
export function getClaimedForwardedIp(req, matches = () => true) {
    // SillyBunny: check all claims, even when they disagree or fail strict address parsing, from a trusted sender too,
    // because a proxy in front of the trusted one can be a whitelisted host that is not a trusted proxy.
    return readForwardedIps(req.headers, getForwardedIpOptions({ everyClient: true })).find(matches);
}

/**
 * Gets the IP address of the client, optionally including the real/forwarded IP from headers.
 * Most common use cases: key for rate limiter, logging, etc. where you want to have the real client IP if behind a reverse proxy.
 * @param {import('express').Request} request Request object
 * @param {boolean} includeHeaderIp Whether to include the real/forwarded IP from headers
 * @returns {string} IP address of the client
 */
export function getIpAddress(request, includeHeaderIp) {
    const socketIp = getIpFromRequest(request);
    // SillyBunny: a forwarded address counts only from a trusted hop and only when every enabled header names it, so the result is never a value that the client chooses.
    const forwardedIp = includeHeaderIp && getRealOrForwardedIp(request);
    return forwardedIp ? `${socketIp} (forwarded: ${forwardedIp})` : socketIp;
}

/**
 * Checks if the request is coming from a Firefox browser.
 * @param {import('express').Request} req Request object
 * @returns {boolean} True if the request is from Firefox, false otherwise.
 */
export function isFirefox(req) {
    const userAgent = req.headers['user-agent'] || '';
    return /firefox/i.test(userAgent);
}

/**
 * Filters and validates IP patterns.
 * @param {string[]} entries The list of IP patterns to validate
 * @param {(entry: string, message: string) => string} formatLog Function to format warnings for invalid entries
 * @returns {string[]} The list of valid IP patterns
 */
export function filterValidIpPatterns(entries, formatLog) {
    const validEntries = [];

    if (!Array.isArray(entries)) {
        return validEntries;
    }

    for (const entry of entries) {
        try {
            ipMatching.getMatch(entry);
            validEntries.push(entry);
        } catch (e) {
            if (typeof formatLog === 'function') {
                console.warn(formatLog(entry, e?.message || 'Unknown error'));
            }
        }
    }

    return validEntries;
}

/**
 * Sets the Retry-After header based on rate limit information.
 * @param {import('express').Response} response Express response object
 * @param {RateLimiterRes} rateLimit The rate limit information
 * @returns {import('express').Response} The response object
 */
export function retryAfter(response, rateLimit) {
    if (response.headersSent || !(rateLimit instanceof RateLimiterRes)) {
        return response;
    }
    const retryAfter = Math.ceil(rateLimit.msBeforeNext / 1000);
    response.set('Retry-After', retryAfter.toString());
    return response;
}
