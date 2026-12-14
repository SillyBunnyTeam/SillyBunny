import crypto from 'node:crypto';
import storage from 'node-persist';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';

import { color, getConfigValue } from '../util.js';
import { getAllUserHandles, toKey, getPasswordHash, getAccountVersion, timingSafeEqualStrings } from '../users.js';
import { getIpAddress, retryAfter } from '../express-common.js';
import getWhitelistMiddleware from './whitelist.js';
import hostWhitelistMiddleware from './hostWhitelist.js';

const SESSION_DURATION_MS = getConfigValue('sessionAuth.durationMinutes', 480, 'number') * 60 * 1000;
const SESSION_AUTH_ENABLED = getConfigValue('sessionAuth.enabled', false, 'boolean');
const PREFER_REAL_IP_HEADER = !!getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const LOGIN_ATTEMPTS = getConfigValue('rateLimiting.basicAuthMaxAttempts', 5, 'number');
// SillyBunny: bound active in-memory Bearer tokens and prune expired entries so repeated logins cannot exhaust memory.
const MAX_ACTIVE_SESSIONS = 1000;
const SESSION_PRUNE_INTERVAL = 64;
let createsSincePrune = 0;

/** @type {Map<string, {username: string, expires: number, accountVersion: string | null}>} */
const sessions = new Map();

const loginLimiter = new RateLimiterMemory({
    points: LOGIN_ATTEMPTS > 0 ? LOGIN_ATTEMPTS : Number.MAX_SAFE_INTEGER,
    duration: 60,
});

/**
 * @param {number} [now] Current timestamp in milliseconds
 */
function pruneExpiredSessions(now = Date.now()) {
    for (const [token, session] of sessions) {
        if (now > session.expires) {
            sessions.delete(token);
        }
    }
}

/**
 * Creates a new session for the given username.
 * @param {string} username
 * @param {string | null} [accountVersion=null] Account version bound to per-user Bearer sessions
 * @returns {string} Session token
 */
export function createSession(username, accountVersion = null) {
    const now = Date.now();
    createsSincePrune += 1;
    if (sessions.size >= MAX_ACTIVE_SESSIONS || createsSincePrune >= SESSION_PRUNE_INTERVAL) {
        pruneExpiredSessions(now);
        createsSincePrune = 0;
    }
    // SillyBunny: evict oldest sessions when full so the in-memory token table stays bounded.
    while (sessions.size >= MAX_ACTIVE_SESSIONS) {
        const oldestToken = sessions.keys().next().value;
        if (oldestToken === undefined) {
            break;
        }
        sessions.delete(oldestToken);
    }

    const token = crypto.randomBytes(48).toString('base64url');
    sessions.set(token, {
        username,
        expires: now + SESSION_DURATION_MS,
        accountVersion,
    });
    return token;
}

/**
 * Validates a session token and returns the session if valid.
 * @param {string} token
 * @returns {{username: string, expires: number}|null}
 */
export function validateSession(token) {
    const session = sessions.get(token);
    if (!session) {
        return null;
    }
    if (Date.now() > session.expires) {
        sessions.delete(token);
        return null;
    }
    return {
        username: session.username,
        expires: session.expires,
    };
}

// SillyBunny: re-check per-user account existence, enabled state, and password version on Bearer token use.
/**
 * Validates a Bearer session token against expiry and, in per-user mode, active account state.
 * @param {string} token Session token
 * @returns {Promise<{username: string, expires: number}|null>}
 */
export async function validateActiveSession(token) {
    const session = sessions.get(token);
    if (!session) {
        return null;
    }
    if (Date.now() > session.expires) {
        sessions.delete(token);
        return null;
    }

    if (usesAccountPasswords()) {
        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(session.username));
        if (!user || !user.enabled) {
            sessions.delete(token);
            return null;
        }
        if (session.accountVersion !== null && !timingSafeEqualStrings(session.accountVersion, getAccountVersion(user))) {
            sessions.delete(token);
            return null;
        }
    }

    return {
        username: session.username,
        expires: session.expires,
    };
}

/**
 * Destroys a session by token.
 * @param {string} token
 */
export function destroySession(token) {
    sessions.delete(token);
}

// SillyBunny: revoke all Bearer tokens for an account on password change, recovery, disable, or delete.
/**
 * Revokes every active Bearer session belonging to the given user handle.
 * @param {string} handle Account handle
 * @returns {number} Number of revoked sessions
 */
export function invalidateUserBearerSessions(handle) {
    if (typeof handle !== 'string' || !handle) {
        return 0;
    }

    let removed = 0;
    for (const [token, session] of sessions) {
        if (session.username === handle) {
            sessions.delete(token);
            removed += 1;
        }
    }
    return removed;
}

export function invalidateAllBearerSessions() {
    sessions.clear();
}

/**
 * Checks if session auth is enabled.
 * @returns {boolean}
 */
export function isSessionAuthEnabled() {
    return SESSION_AUTH_ENABLED;
}

/**
 * Checks if session logins use the account passwords instead of basicAuthUser.
 * @returns {boolean}
 */
function usesAccountPasswords() {
    return getConfigValue('perUserBasicAuth', false, 'boolean') && getConfigValue('enableUserAccounts', false, 'boolean');
}

/**
 * Reads the single-user credentials from basicAuthUser.
 * @returns {{username: unknown, password: unknown}|null} The configured values, or null when either one is not set or empty
 */
function getConfiguredCredentials() {
    const username = getConfigValue('basicAuthUser.username');
    const password = getConfigValue('basicAuthUser.password');
    return username && password ? { username, password } : null;
}

/**
 * Checks credentials from a request against basicAuthUser in constant time.
 * Both sides are hashed first, because timingSafeEqual needs inputs of the same length.
 * @param {string} username Username from the request
 * @param {string} password Password from the request
 * @returns {boolean} False when a configured value is empty or not a string
 */
function matchesConfiguredUser(username, password) {
    const configured = getConfiguredCredentials();
    if (!configured || typeof configured.username !== 'string' || typeof configured.password !== 'string') {
        return false;
    }

    const usernameMatches = timingSafeEqualStrings(username, configured.username);
    const passwordMatches = timingSafeEqualStrings(password, configured.password);
    return usernameMatches && passwordMatches;
}

/**
 * Checks credentials and returns the matching account version when per-user accounts are active.
 * @param {string} username
 * @param {string} password
 * @returns {Promise<{valid: boolean, accountVersion: string | null}>}
 */
async function authenticateCredentials(username, password) {
    if (typeof username !== 'string' || typeof password !== 'string') {
        return { valid: false, accountVersion: null };
    }

    if (!usesAccountPasswords()) {
        return { valid: matchesConfiguredUser(username, password), accountVersion: null };
    }

    const userHandles = await getAllUserHandles();
    for (const userHandle of userHandles) {
        if (username === userHandle) {
            const user = await storage.getItem(toKey(userHandle));
            // SillyBunny: compare password hashes in constant time and bind sessions to the current account version.
            if (user && user.enabled && user.password && timingSafeEqualStrings(user.password, getPasswordHash(password, user.salt))) {
                return { valid: true, accountVersion: getAccountVersion(user) };
            }
        }
    }
    return { valid: false, accountVersion: null };
}

/**
 * Validates credentials against configured users.
 * Supports both single-user basic auth and per-user accounts.
 * @param {string} username
 * @param {string} password
 * @returns {Promise<boolean>}
 */
export async function validateCredentials(username, password) {
    const result = await authenticateCredentials(username, password);
    return result.valid;
}

/**
 * Answers a session login with a new session token.
 * @param {import('express').Request} request Request
 * @param {import('express').Response} response Response
 */
async function handleLogin(request, response) {
    try {
        const { username, password } = request.body || {};
        if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
            return response.status(400).json({ error: 'Username and password are required.' });
        }

        const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
        await loginLimiter.consume(ip);

        const auth = await authenticateCredentials(username, password);
        if (!auth.valid) {
            return response.status(401).json({ error: 'Invalid credentials.' });
        }

        await loginLimiter.delete(ip);
        const token = createSession(username, auth.accountVersion);
        return response.json({ token });
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error('Session login failed: Rate limited from', getIpAddress(request, PREFER_REAL_IP_HEADER));
            return retryAfter(response, error).status(429).json({ error: 'Too many attempts. Try again later or contact your admin.' });
        }

        console.error('Session login failed:', error);
        return response.sendStatus(500);
    }
}

/**
 * Ends the session whose token the request carries.
 * @param {import('express').Request} request Request
 * @param {import('express').Response} response Response
 */
function handleLogout(request, response) {
    const authHeader = request.headers.authorization;
    if (authHeader) {
        const [scheme, token] = authHeader.split(' ');
        if (scheme === 'Bearer' && token) {
            destroySession(token);
        }
    }
    return response.json({ success: true });
}

/**
 * Registers the session login and logout routes behind the IP and host whitelist checks.
 * @param {import('express').Express|import('express').Router} app App or router that receives the routes
 * @param {object} options Options
 * @param {boolean} options.whitelistMode Whether the IP whitelist is on
 * @returns {Promise<void>}
 */
export async function registerSessionAuthRoutes(app, { whitelistMode }) {
    if (!usesAccountPasswords() && !getConfiguredCredentials()) {
        console.warn(color.yellow('Session auth is enabled, but basicAuthUser.username or basicAuthUser.password is not set or empty. Session logins are refused until both are set.'));
    }

    const guards = whitelistMode
        ? [await getWhitelistMiddleware(), hostWhitelistMiddleware]
        : [hostWhitelistMiddleware];

    app.post('/api/auth/login', ...guards, handleLogin);
    app.post('/api/auth/logout', ...guards, handleLogout);
}
