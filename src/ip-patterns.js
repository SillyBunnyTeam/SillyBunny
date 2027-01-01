import ipaddr from 'ipaddr.js';
import ipMatching from 'ip-matching';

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

export function isSamePatternList(snapshot, patterns) {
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

export function normalizeIpAddress(address) {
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
