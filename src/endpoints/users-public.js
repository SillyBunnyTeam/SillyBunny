import crypto from 'node:crypto';

import storage from 'node-persist';
import express from 'express';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import { getIpAddress, retryAfter } from '../express-common.js';
import { color, Cache, getConfigValue } from '../util.js';
import { KEY_PREFIX, getUserAvatar, toKey, getPasswordHash, getPasswordSalt, timingSafeEqualStrings, withRateLimitLock } from '../users.js';
import { invalidateUserBearerSessions } from '../middleware/sessionAuth.js';
import { setSessionUser } from '../users.js';

const DISCREET_LOGIN = getConfigValue('enableDiscreetLogin', false, 'boolean');
const PREFER_REAL_IP_HEADER = getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const LOGIN_POINTS = getConfigValue('rateLimiting.accountsLoginMaxAttempts', 5, 'number');
const RECOVER_POINTS = getConfigValue('rateLimiting.accountsRecoverMaxAttempts', 5, 'number');
const MFA_CACHE = new Cache(5 * 60 * 1000);
// SillyBunny: run dummy scrypt work for missing or disabled accounts so login latency does not reveal valid handles.
const DUMMY_PASSWORD_SALT = getPasswordSalt();
/** @type {Map<string, Promise<void>>} */
const recoverLocks = new Map();

const generateRecoveryCode = () => Array.from({ length: 6 }, () => crypto.randomInt(0, 10)).join('');

export const router = express.Router();
const loginLimiter = new RateLimiterMemory({
    points: LOGIN_POINTS > 0 ? LOGIN_POINTS : Number.MAX_SAFE_INTEGER,
    duration: 60,
});
const recoverLimiter = new RateLimiterMemory({
    points: RECOVER_POINTS > 0 ? RECOVER_POINTS : Number.MAX_SAFE_INTEGER,
    duration: 300,
});

router.post('/list', async (_request, response) => {
    try {
        if (DISCREET_LOGIN) {
            return response.sendStatus(204);
        }

        /** @type {import('../users.js').User[]} */
        const users = await storage.values(x => x.key.startsWith(KEY_PREFIX));

        /** @type {Promise<import('../users.js').UserViewModel>[]} */
        const viewModelPromises = users
            .filter(x => x.enabled)
            .map(async user => {
                const avatar = await getUserAvatar(user.handle);
                return {
                    handle: user.handle,
                    name: user.name,
                    created: user.created,
                    avatar,
                    password: !!user.password,
                };
            });

        const viewModels = await Promise.all(viewModelPromises);
        viewModels.sort((x, y) => (x.created ?? 0) - (y.created ?? 0));
        return response.json(viewModels);
    } catch (error) {
        console.error('User list failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/login', async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, and getPasswordHash() throws on a value that is not a string.
        // A missing password counts as an empty one, so the answer does not show whether the account has a password.
        const password = request.body.password ?? '';
        if (typeof request.body.handle !== 'string' || !request.body.handle || typeof password !== 'string') {
            console.warn('Login failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
        await loginLimiter.consume(ip);

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            getPasswordHash(password, DUMMY_PASSWORD_SALT);
            console.error('Login failed: User', request.body.handle, 'not found');
            return response.status(403).json({ error: 'Incorrect credentials' });
        }

        if (!user.enabled) {
            getPasswordHash(password, DUMMY_PASSWORD_SALT);
            console.warn('Login failed: User', user.handle, 'is disabled');
            // SillyBunny: in discreet login mode, return the same error for disabled and unknown accounts so handle existence is not leaked.
            if (DISCREET_LOGIN) {
                return response.status(403).json({ error: 'Incorrect credentials' });
            }
            return response.status(403).json({ error: 'User is disabled' });
        }

        if (user.password && !timingSafeEqualStrings(user.password, getPasswordHash(password, user.salt))) {
            console.warn('Login failed: Incorrect password for', user.handle);
            return response.status(403).json({ error: 'Incorrect credentials' });
        }

        if (!request.session) {
            console.error('Session not available');
            return response.sendStatus(500);
        }

        // A successful login does not count as an attempt. Earlier failed attempts from this address still do.
        await loginLimiter.reward(ip, 1);
        setSessionUser(request.session, user);
        console.info('Login successful:', user.handle, 'from', ip, 'at', new Date().toLocaleString());
        return response.json({ handle: user.handle });
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error('Login failed: Rate limited from', getIpAddress(request, PREFER_REAL_IP_HEADER));
            return retryAfter(response, error).status(429).send({ error: 'Too many attempts. Try again later or recover your password.' });
        }

        console.error('Login failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/recover-step1', async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, so a handle must be a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle) {
            console.warn('Recover step 1 failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
        await recoverLimiter.consume(ip);

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Recover step 1 failed: User', request.body.handle, 'not found');
            // SillyBunny: in discreet login mode, answer 204 without generating a code so recovery cannot enumerate handles.
            if (DISCREET_LOGIN) {
                return response.sendStatus(204);
            }
            return response.status(404).json({ error: 'User not found' });
        }

        if (!user.enabled) {
            console.error('Recover step 1 failed: User', user.handle, 'is disabled');
            if (DISCREET_LOGIN) {
                return response.sendStatus(204);
            }
            return response.status(403).json({ error: 'User is disabled' });
        }

        const mfaCode = generateRecoveryCode();
        console.log();
        console.log(color.blue(`${user.name}, your password recovery code is: `) + color.magenta(mfaCode));
        console.log();
        MFA_CACHE.set(user.handle, { code: mfaCode, attemptsLeft: RECOVER_POINTS > 0 ? RECOVER_POINTS : Infinity });
        return response.sendStatus(204);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error('Recover step 1 failed: Rate limited from', getIpAddress(request, PREFER_REAL_IP_HEADER));
            return retryAfter(response, error).status(429).send({ error: 'Too many attempts. Try again later or contact your admin.' });
        }

        console.error('Recover step 1 failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/recover-step2', async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, and getPasswordHash() throws on a value that is not a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle || typeof request.body.code !== 'string' || !request.body.code || typeof (request.body.newPassword ?? '') !== 'string') {
            console.warn('Recover step 2 failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
        // SillyBunny: serialize per IP so concurrent bursts cannot all pass the limit check before a failure is counted, or reuse one code twice.
        const outcome = await withRateLimitLock(recoverLocks, ip, async () => {
            const rateLimit = await recoverLimiter.get(ip);

            // SillyBunny: lock out as soon as consumedPoints reaches points, as the reset limiter does, so the limit is the number of attempts that the config names.
            if (rateLimit !== null && rateLimit.consumedPoints >= recoverLimiter.points) {
                throw rateLimit;
            }

            // SillyBunny: count each failed attempt, and only a failed attempt, so a correct code spends no point.
            const fail = async (status, body) => {
                await recoverLimiter.consume(ip);
                return { status, body };
            };

            /** @type {import('../users.js').User} */
            const user = await storage.getItem(toKey(request.body.handle));

            if (!user) {
                console.error('Recover step 2 failed: User', request.body.handle, 'not found');
                if (DISCREET_LOGIN) {
                    return fail(403, { error: 'Incorrect code' });
                }
                return fail(404, { error: 'User not found' });
            }

            if (!user.enabled) {
                console.warn('Recover step 2 failed: User', user.handle, 'is disabled');
                if (DISCREET_LOGIN) {
                    return fail(403, { error: 'Incorrect code' });
                }
                return fail(403, { error: 'User is disabled' });
            }

            /** @type {{code: string, attemptsLeft: number}|undefined} */
            const recovery = MFA_CACHE.get(user.handle);
            if (!recovery || !timingSafeEqualStrings(request.body.code, recovery.code)) {
                if (recovery && --recovery.attemptsLeft <= 0) {
                    MFA_CACHE.remove(user.handle);
                    console.warn('Recover step 2 failed: Too many incorrect codes for', user.handle, '- the recovery code was discarded');
                }
                console.warn('Recover step 2 failed: Incorrect code');
                return fail(403, { error: 'Incorrect code' });
            }

            // SillyBunny: consume the recovery code synchronously before any await so concurrent cross-IP requests cannot reuse it.
            MFA_CACHE.remove(user.handle);

            user.sessionEpoch = (Number(user.sessionEpoch) || 0) + 1;
            if (request.body.newPassword) {
                const salt = getPasswordSalt();
                user.password = getPasswordHash(request.body.newPassword, salt);
                user.salt = salt;
                await storage.setItem(toKey(user.handle), user);
            } else {
                user.password = '';
                user.salt = '';
                await storage.setItem(toKey(user.handle), user);
            }

            // SillyBunny: cut off existing Bearer sessions immediately after password recovery rotates credentials.
            invalidateUserBearerSessions(user.handle);

            if (request.session && request.session.handle === user.handle) {
                setSessionUser(request.session, user);
            }

            await recoverLimiter.delete(ip);
            return { status: 204, body: null };
        });

        if (outcome.status === 204) {
            return response.sendStatus(204);
        }
        return response.status(outcome.status).json(outcome.body);
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            console.error('Recover step 2 failed: Rate limited from', getIpAddress(request, PREFER_REAL_IP_HEADER));
            return retryAfter(response, error).status(429).send({ error: 'Too many attempts. Try again later or contact your admin.' });
        }

        console.error('Recover step 2 failed:', error);
        return response.sendStatus(500);
    }
});
