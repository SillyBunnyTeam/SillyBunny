import path from 'node:path';
import fs from 'node:fs';
import process from 'node:process';
import dns from 'node:dns';
import isDocker from 'is-docker';

import { compileIpPatterns, filterValidIpPatterns, getForwardedIps, getIpFromRequest, isIpInPatterns } from '../express-common.js';
import { color, getConfigValue, safeReadFileSync } from '../util.js';

// SillyBunny: escape untrusted IP/header details directly so the 403 page does not eagerly load Handlebars.
const HTML_ESCAPE_MAP = Object.freeze({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    '\'': '&#x27;',
    '`': '&#x60;',
    '=': '&#x3D;',
});

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"'`=]/g, ch => HTML_ESCAPE_MAP[ch]);
}

function renderForbiddenWebpage(template, ipDetails) {
    if (!template) {
        return '';
    }
    return template.replace(/\{\{\s*ipDetails\s*\}\}/g, () => escapeHtml(ipDetails));
}

const whitelistPath = path.join(process.cwd(), './whitelist.txt');
const enableForwardedWhitelist = !!getConfigValue('enableForwardedWhitelist', false, 'boolean');
const whitelistDockerHosts = !!getConfigValue('whitelistDockerHosts', true, 'boolean');
/** @type {string[]} */
let whitelist = getConfigValue('whitelist', []);

if (fs.existsSync(whitelistPath)) {
    console.warn(color.yellow('whitelist.txt is deprecated and will be removed in a future release.'));
    console.warn(color.yellow('Please migrate its contents to the whitelist field in config.yaml. See the documentation for more details.'));
    try {
        let whitelistTxt = fs.readFileSync(whitelistPath, 'utf-8');
        whitelist = whitelistTxt.split('\n').filter(ip => ip).map(ip => ip.trim());
    } catch (e) {
        // Ignore errors that may occur when reading the whitelist (e.g. permissions)
    }
}

whitelist = filterValidIpPatterns(whitelist, (entry, message) => `${color.red('Warning')}: Ignoring invalid whitelist entry ${color.yellow(entry)} - ${message}`);

// SillyBunny: upstream names this function addDockerHostsToWhitelist(). Here that name runs it once per process, so a second middleware does not add the same addresses again.
/**
 * Resolves the IP addresses of Docker hostnames and adds them to the whitelist.
 * @returns {Promise<void>} Promise that resolves when the Docker hostnames are resolved
 */
async function resolveDockerHosts() {
    if (!whitelistDockerHosts || !isDocker()) {
        return;
    }

    const whitelistHosts = ['host.docker.internal', 'gateway.docker.internal'];

    for (const entry of whitelistHosts) {
        try {
            const result = await dns.promises.lookup(entry);
            console.info(`Resolved whitelist hostname ${color.green(entry)} to IPv${result.family} address ${color.green(result.address)}`);
            whitelist.push(result.address);
        } catch (e) {
            console.warn(`Failed to resolve whitelist hostname ${color.red(entry)}: ${e.message}`);
        }
    }
}

/** @type {Promise<void> | null} */
let dockerHostsResolved = null;

// SillyBunny: the server and the session login routes each build the middleware, and the shared whitelist must get each address once.
function addDockerHostsToWhitelist() {
    dockerHostsResolved ??= resolveDockerHosts();
    return dockerHostsResolved;
}

/**
 * Checks if an IP address matches any entry in the whitelist.
 * @param {string[]} whitelistEntries - The list of whitelisted IPs/CIDRs
 * @param {string} ip - The IP address to check
 * @returns {boolean} True if the IP matches any whitelist entry
 */
function isIPInWhitelist(whitelistEntries, ip) {
    // SillyBunny: a value that is not an IP address is unlisted instead of an error.
    return isIpInPatterns(ip, whitelistEntries);
}

/**
 * Returns a middleware function that checks if the client IP is in the whitelist.
 * @returns {Promise<import('express').RequestHandler>} Promise that resolves to the middleware function
 */
export default async function getWhitelistMiddleware() {
    const forbiddenTemplate = safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'forbidden-by-whitelist.html')) ?? '';

    const noLogPaths = [
        '/favicon.ico',
    ];

    await addDockerHostsToWhitelist();
    // SillyBunny: pre-compile whitelist CIDR patterns once at middleware creation.
    compileIpPatterns(whitelist);

    return function (req, res, next) {
        const clientIp = getIpFromRequest(req);
        // SillyBunny: every forwarded client address must be listed, because the server cannot tell which forwarded header its proxy set.
        const forwardedIps = enableForwardedWhitelist ? getForwardedIps(req, whitelist) : [];
        const unlistedForwardedIp = forwardedIps.find(ip => !isIPInWhitelist(whitelist, ip));
        const forwardedIp = unlistedForwardedIp ?? forwardedIps[0];
        const userAgent = req.headers['user-agent'];

        if (!isIPInWhitelist(whitelist, clientIp)
            || unlistedForwardedIp !== undefined
        ) {
            // Log the connection attempt with real IP address
            const ipDetails = forwardedIp
                ? `${clientIp} (forwarded from ${forwardedIp})`
                : clientIp;

            if (!noLogPaths.includes(req.path)) {
                console.warn(
                    color.red(
                        `Blocked connection from ${ipDetails}; User Agent: ${userAgent}\n\tTo allow this connection, add its IP address to the whitelist or disable whitelist mode by editing config.yaml in the root directory of your SillyTavern installation.\n`,
                    ),
                );
            }

            return res.status(403).send(renderForbiddenWebpage(forbiddenTemplate, ipDetails));
        }
        next();
    };
}
