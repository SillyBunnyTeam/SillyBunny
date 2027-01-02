import './server-log-buffer.js';

// native node modules
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import dns from 'node:dns';
import process from 'node:process';
import http from 'node:http';
import https from 'node:https';

import cors from 'cors';
import { csrfSync } from 'csrf-sync';
import express from 'express';
import cookieSession from 'cookie-session';
import responseTime from 'response-time';
import helmet from 'helmet';

// local library imports
import './fetch-patch.js';
import { APP_NAME, isBunRuntime } from './runtime.js';
import { getKeepAliveAgentOptions } from './outbound-keep-alive.js';
import { serverDirectory } from './server-directory.js';
import { getServerBootId } from './server-boot-marker.js';
import { getInstallType, INSTALL_TYPE } from './install-type.js';

import { serverEvents, EVENT_NAMES } from './server-events.js';
import { getLoadedServerPlugins, loadPlugins } from './plugin-loader.js';
import { registerGracefulShutdown } from './shutdown.js';
import { closeListeningServers } from './server-listen.js';
import { notifyServerStartup } from './server-plugin-update-ipc.js';
import { SERVER_CRASH_EXIT_CODE, SUPERVISED_ENV, SUPERVISOR_FORCE_KILL_TIMEOUT_MS, SUPERVISOR_SHUTDOWN_MESSAGE } from './server-supervisor.js';
import {
    initUserStorage,
    getCookieSecret,
    getCookieSessionName,
    ensurePublicDirectoriesExist,
    getUserDirectoriesList,
    migrateSystemPrompts,
    migrateUserData,
    requireLoginMiddleware,
    setUserDataMiddleware,
    shouldRedirectToLogin,
    cleanUploads,
    getSessionCookieAge,
    getSessionCookieExpires,
    verifySecuritySettings,
    loginPageMiddleware,
    migratePublicOverrides,
} from './users.js';
import { getIpFromRequest, getTrustedProxies, isIpInPatterns } from './express-common.js';

import getWebpackServeMiddleware from './middleware/webpack-serve.js';
// SillyBunny: expose FRONTEND_DIST_ROOT and applyFrontendAssetHeaders so compressed static LRU sits ahead of express.static.
// readRewrittenFrontendHtml serves the RAM-cached rewritten index.html, and isRawFrontendRequested lets a browser without import map support ask for the plain page.
import {
    FRONTEND_ASSET_PREFIX,
    FRONTEND_DIST_ROOT,
    applyFrontendAssetHeaders,
    clearFrontendManifestCache,
    isRawFrontendRequested,
    readRewrittenFrontendHtml,
} from './frontend-assets.js';
import { getFrontendAssetMiddleware, setPublicAssetHeaders, shouldServeFrontendAssets } from './middleware/frontend-assets.js';
// SillyBunny: dynamic compression with loopback bypass plus bounded static compressed LRU.
import getResponseCompressionMiddleware, { createCompressedStaticMiddleware, getDefaultStaticCompressionCache } from './middleware/response-compression.js';
// SillyBunny: opt-in Android localhost authentication, separate from account sessions.
import createLaunchTokenMiddleware, { LAUNCH_COOKIE_NAME } from './middleware/launchToken.js';
import basicAuthMiddleware from './middleware/basicAuth.js';
import requireHttpsMiddleware from './middleware/requireHttps.js';
import { isSessionAuthEnabled, registerSessionAuthRoutes } from './middleware/sessionAuth.js';
import getWhitelistMiddleware from './middleware/whitelist.js';
import accessLoggerMiddleware, { getAccessLogPath, migrateAccessLog } from './middleware/accessLogWriter.js';
import multerMonkeyPatch, { getUploadMiddleware, removeUploadWhenDone } from './middleware/multerMonkeyPatch.js';
import initRequestProxy from './request-proxy.js';
import initPrivateRequestFilter from './private-request-filter.js';
import { getDockerPrivateRanges } from './docker-networks.js';
import cacheBuster from './middleware/cacheBuster.js';
import restartCacheClear from './middleware/restartCacheClear.js';
import corsProxyMiddleware from './middleware/corsProxy.js';
import hostWhitelistMiddleware from './middleware/hostWhitelist.js';
// SillyBunny: a page learns from its own requests that its session ended and that the server has notifications for it.
import { addUnseenNotifications, markSignedOut } from './middleware/sillybunny-page-headers.js';
import userCssMiddleware from './middleware/userCss.js';
import { createUploadStorage } from './middleware/uploadStorage.js';
import {
    getVersion,
    color,
    removeColorFormatting,
    getSeparator,
    safeReadFileSync,
    recoverFileWritesInDirectorySync,
    setupLogLevel,
    setWindowTitle,
    getConfigValue,
} from './util.js';
// SillyBunny: flush Node's V8 bytecode compile cache via the lightweight shared helper.
import { flushNodeCompileCache } from './node-compile-cache.js';
import { isBenignStreamAbort } from './stream-disconnect-guard.js';
import { answerWithErrorMessage, forwardAsyncRouteErrors, handleRouteError } from './route-errors.js';
import { UPLOADS_DIRECTORY } from './constants.js';

// Routers
import { router as usersPublicRouter } from './endpoints/users-public.js';
import { init as statsInit, onExit as statsOnExit } from './endpoints/stats.js';
import { checkForNewContent, PRESET_CONTENT_TYPES } from './endpoints/content-manager.js';
import { init as settingsInit } from './endpoints/settings.js';
import { ServerStartup, setupPrivateEndpoints } from './server-startup.js';
// SillyBunny: characters.js exports the SQLite character index in place of upstream's diskCache.
import { characterIndex } from './endpoints/characters.js';
// SillyBunny: the conversation list index keeps a database file open, as the character index does.
import { conversationIndex } from './conversation-index.js';
import { migrateFlatSecrets } from './endpoints/secrets.js';
import { migrateGroupChatsMetadataFormat } from './endpoints/groups.js';

// Unrestrict console logs display limit
util.inspect.defaultOptions.maxArrayLength = null;
util.inspect.defaultOptions.maxStringLength = null;
util.inspect.defaultOptions.depth = 4;

/** @type {import('./users.js').UserDirectoryList[]} */
let startupDirectories = [];

/** @type {import('./command-line.js').CommandLineArguments} */
const cliArgs = globalThis.COMMAND_LINE_ARGS;

if (!cliArgs.enableIPv6 && !cliArgs.enableIPv4) {
    console.error('error: You can\'t disable all internet protocols: at least IPv6 or IPv4 must be enabled.');
    process.exit(1);
}

// Set keep-alive preference for all HTTP/HTTPS requests.
// SillyBunny: cap pooled sockets and close idle ones before peer servers close them, only when keep-alive is enabled so non-pooled requests stay uncapped.
http.globalAgent = new http.Agent({ ...getKeepAliveAgentOptions(cliArgs.enableKeepAlive) });
https.globalAgent = new https.Agent({ ...getKeepAliveAgentOptions(cliArgs.enableKeepAlive) });

// SillyBunny: send a rejected promise from an async handler to the error handlers, because Express 4 ignores it and leaves the request unanswered.
forwardAsyncRouteErrors();
const app = express();
app.use(helmet({
    contentSecurityPolicy: false,
}));
// SillyBunny: reject other local apps before parsing bodies, logging, authentication or static files.
const launchTokenMiddleware = createLaunchTokenMiddleware();
if (launchTokenMiddleware) {
    app.use(launchTokenMiddleware);
    // SillyBunny: the gate holds its own copy. Git, npm and plugin child processes inherit process.env and have no use for the token.
    delete process.env.SILLYBUNNY_LAUNCH_TOKEN;
}
app.use(getResponseCompressionMiddleware());
app.use(responseTime());

const MEMORY_TRIM_LOG_LIMIT = 200;

if (launchTokenMiddleware) {
    // SillyBunny: Android memory-pressure trim hint, protected by launchTokenMiddleware above.
    app.post('/__sillybunny/trim', (request, response) => {
        if (request.headers.origin) {
            return response.sendStatus(403);
        }

        try {
            flushNodeCompileCache();
            const logBuffer = globalThis.__sillyBunnyServerLogBuffer;
            if (Array.isArray(logBuffer?.entries) && logBuffer.entries.length > MEMORY_TRIM_LOG_LIMIT) {
                logBuffer.entries.splice(0, logBuffer.entries.length - MEMORY_TRIM_LOG_LIMIT);
            }
            serverEvents.emit('memory_trim');
            if (typeof globalThis.gc === 'function') {
                globalThis.gc();
            }
        } catch {
            // Trim is best-effort and must never disrupt active requests.
        }

        response.set('Cache-Control', 'no-store');
        return response.sendStatus(204);
    });

    // SillyBunny: drop in-memory static/HTML caches when Android signals memory pressure.
    serverEvents.on('memory_trim', () => {
        getDefaultStaticCompressionCache().clear();
        clearFrontendManifestCache();
    });
}

app.use(express.json({ limit: '500mb' }));
app.use(express.urlencoded({ extended: true, limit: '500mb' }));

// CORS Settings //
const corsEnabled = getConfigValue('cors.enabled', true, 'boolean');
if (corsEnabled) {
    const corsOrigin = getConfigValue('cors.origin', []);
    const corsOriginList = Array.isArray(corsOrigin) ? corsOrigin : [corsOrigin];
    if (corsOriginList.includes('null')) {
        console.warn(color.yellow('Warning: cors.origin contains "null". This allows any sandboxed or opaque-origin page to read responses. Remove it from config.yaml unless you need it.'));
    }
    const corsMethods = getConfigValue('cors.methods', ['OPTIONS']);
    const corsAllowedHeaders = getConfigValue('cors.allowedHeaders', []);
    const corsExposedHeaders = getConfigValue('cors.exposedHeaders', []);
    const corsCredentials = getConfigValue('cors.credentials', false, 'boolean');
    const corsMaxAge = getConfigValue('cors.maxAge', null, 'number');

    /** @type {cors.CorsOptions} */
    const corsOptions = {
        origin: corsOrigin,
        methods: corsMethods,
        credentials: corsCredentials,
    };
    if (Array.isArray(corsAllowedHeaders) && corsAllowedHeaders.length > 0) {
        corsOptions.allowedHeaders = corsAllowedHeaders;
    }
    if (Array.isArray(corsExposedHeaders) && corsExposedHeaders.length > 0) {
        corsOptions.exposedHeaders = corsExposedHeaders;
    }
    if (corsMaxAge !== null && Number.isInteger(corsMaxAge)) {
        corsOptions.maxAge = corsMaxAge;
    }
    app.use(cors(corsOptions));
}

// HTTPS enforcement (applies to all connections when enabled)
app.use(requireHttpsMiddleware);

// SillyBunny: a client logs in to a session without basic auth credentials, so the session routes come before basic auth.
// They also come before the whitelist middleware, so they run the IP and host whitelist checks themselves.
if (isSessionAuthEnabled()) {
    await registerSessionAuthRoutes(app, { whitelistMode: cliArgs.whitelistMode });
}

const MAX_CLEAR_COOKIE_NAMES = 64;
const MAX_CLEAR_SET_COOKIE_HEADERS = 128;
const COOKIE_NAME_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function parseCookieHeaderNames(cookieHeader) {
    /** @type {Set<string>} */
    const names = new Set();
    for (const part of String(cookieHeader || '').split(';')) {
        const name = part.trim().split('=')[0]?.trim();
        if (!name || !COOKIE_NAME_TOKEN_RE.test(name)) {
            continue;
        }
        names.add(name);
        if (names.size >= MAX_CLEAR_COOKIE_NAMES) {
            break;
        }
    }
    return [...names];
}

function getServerCookieClearDomains(hostname) {
    const cleanHostname = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');

    if (!cleanHostname || cleanHostname === 'localhost' || cleanHostname.includes(':') || /^[\d.]+$/.test(cleanHostname)) {
        return [''];
    }

    const parts = cleanHostname.split('.').filter(Boolean);
    if (parts.length < 2) {
        return [''];
    }

    const domains = new Set(['']);
    for (let index = 0; index < parts.length - 1; index++) {
        const domain = parts.slice(index).join('.');
        domains.add(domain);
        domains.add(`.${domain}`);
    }

    return [...domains];
}

function isSecureCookieRequest(request) {
    if (request.secure || request.protocol === 'https' || Boolean(request.socket?.encrypted)) {
        return true;
    }
    if (!isIpInPatterns(getIpFromRequest(request), getTrustedProxies())) {
        return false;
    }
    const forwardedProto = request.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    return forwardedProto === 'https';
}

/**
 * Adds the Secure attribute to session Set-Cookie headers when TLS is terminated by a trusted proxy.
 * @param {import('express').Response} response Response object
 * @param {Set<string>} sessionCookieNames Cookie names owned by cookieSession
 */
function ensureSecureSessionCookies(response, sessionCookieNames) {
    const existing = response.getHeader('Set-Cookie');
    if (!existing) {
        return;
    }
    const headers = Array.isArray(existing) ? existing.map(String) : [String(existing)];
    let changed = false;
    const updated = headers.map((header) => {
        const equalsIndex = header.indexOf('=');
        if (equalsIndex <= 0) {
            return header;
        }
        const cookieName = header.slice(0, equalsIndex).trim();
        if (!sessionCookieNames.has(cookieName) || /;\s*secure\b/i.test(header)) {
            return header;
        }
        changed = true;
        return `${header}; secure`;
    });
    if (changed) {
        response.setHeader('Set-Cookie', updated);
    }
}

const sessionCookieName = getCookieSessionName();
const sessionCookieNames = new Set([sessionCookieName, `${sessionCookieName}.sig`]);
// SillyBunny: add Secure to session cookies behind trusted HTTPS proxies without setting trust proxy globally.
app.use((req, res, next) => {
    if (!cliArgs.ssl && !req.secure && isSecureCookieRequest(req)) {
        const originalWriteHead = res.writeHead;
        res.writeHead = /** @type {typeof res.writeHead} */ (function writeHeadWithSecureSessionCookies(...args) {
            ensureSecureSessionCookies(res, sessionCookieNames);
            return Reflect.apply(originalWriteHead, this, args);
        });
    }
    next();
});

app.use(cookieSession({
    name: sessionCookieName,
    sameSite: 'lax',
    httpOnly: true,
    // SillyBunny: enforce Secure when SSL is enabled while keeping plain HTTP working on localhost and Android WebView.
    secure: cliArgs.ssl ? true : undefined,
    maxAge: isBunRuntime() ? undefined : getSessionCookieAge(),
    secret: getCookieSecret(globalThis.DATA_ROOT),
}));

if (isBunRuntime()) {
    // SillyBunny: read sessionTimeout once at startup instead of re-querying config on every Bun request.
    const sessionTimeoutSeconds = getConfigValue('sessionTimeout', -1, 'number');
    app.use((req, _res, next) => {
        // Bun 1.3.11 overflows large millisecond cookie ages via Date.now(),
        // so we provide a concrete expiry date on each request instead.
        req.sessionOptions.expires = getSessionCookieExpires(sessionTimeoutSeconds);
        delete req.sessionOptions.maxAge;
        next();
    });
}

if (cliArgs.listen && cliArgs.basicAuthMode) {
    app.use(basicAuthMiddleware);
}

if (cliArgs.whitelistMode) {
    const whitelistMiddleware = await getWhitelistMiddleware();
    app.use(whitelistMiddleware);
}

app.use(hostWhitelistMiddleware);

if (cliArgs.listen) {
    app.use(accessLoggerMiddleware());
}

app.use(setUserDataMiddleware);
// SillyBunny: before the CSRF check, because a session that ended loses its token and is refused there.
app.use(markSignedOut);

// CSRF Protection //
// SillyBunny: a CSRF token must not be cached by the browser or a proxy, and it follows the cookie of the user.
function applyCsrfTokenHeaders(res) {
    res.set({
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Vary': 'Cookie',
    });
}

if (!cliArgs.disableCsrf) {
    const csrfSyncProtection = csrfSync({
        getTokenFromState: (req) => {
            if (!req.session) {
                console.error('(CSRF error) getTokenFromState: Session object not initialized');
                return;
            }
            return req.session.csrfToken;
        },
        getTokenFromRequest: (req) => {
            return req.headers['x-csrf-token']?.toString();
        },
        storeTokenInState: (req, token) => {
            if (!req.session) {
                console.error('(CSRF error) storeTokenInState: Session object not initialized');
                return;
            }
            req.session.csrfToken = token;
        },
        size: 32,
    });

    app.get('/csrf-token', (req, res) => {
        applyCsrfTokenHeaders(res);
        res.json({
            'token': csrfSyncProtection.generateToken(req),
            'handle': req.user?.profile.handle, // SillyBunny: a page takes a new token only for the account that it was loaded for.
            'created': req.session?.handle ? req.user?.profile.created : undefined, // SillyBunny: with accounts off, this is the time of the server's start.
        });
    });

    // Customize the error message
    csrfSyncProtection.invalidCsrfTokenError.message = color.red('Invalid CSRF token. Please refresh the page and try again.');
    csrfSyncProtection.invalidCsrfTokenError.stack = undefined;
    // SillyBunny: the 403 carries this message, because the client refreshes its token and retries only when the answer names the invalid CSRF token.
    answerWithErrorMessage(csrfSyncProtection.invalidCsrfTokenError);

    app.use(csrfSyncProtection.csrfSynchronisedProtection);
} else {
    console.warn('\nCSRF protection is disabled. This will make your server vulnerable to CSRF attacks.\n');
    app.get('/csrf-token', (req, res) => {
        applyCsrfTokenHeaders(res);
        res.json({
            'token': 'disabled',
            'handle': req.user?.profile.handle, // SillyBunny: as above.
        });
    });
}

// SillyBunny: expire HttpOnly cookie-session data only after CSRF validation and for an authenticated user.
app.post('/api/cookies/clear', (request, response) => {
    if (!request.user) {
        return response.sendStatus(403);
    }

    const sessionName = getCookieSessionName();
    const cookieNames = new Set([
        sessionName,
        `${sessionName}.sig`,
        'session',
        'session.sig',
        ...parseCookieHeaderNames(request.headers.cookie),
    ]);
    // SillyBunny: clearing the launch cookie would lock the Android browser out of the server.
    if (launchTokenMiddleware) {
        cookieNames.delete(LAUNCH_COOKIE_NAME);
    }
    const domains = getServerCookieClearDomains(request.hostname);
    // SillyBunny: expire cookies at root path only and cap Set-Cookie count so hostile headers cannot overflow response header limits.
    const paths = ['/'];
    const secure = isSecureCookieRequest(request);
    let expirationAttempts = 0;

    if (request.session) {
        request.sessionOptions.overwrite = false;
        request.session.handle = null;
        request.session.csrfToken = null;
        request.session = null;
    }

    clearCookiesLoop: for (const name of cookieNames) {
        for (const cookiePath of paths) {
            for (const domain of domains) {
                if (expirationAttempts >= MAX_CLEAR_SET_COOKIE_HEADERS) {
                    break clearCookiesLoop;
                }
                const options = {
                    path: cookiePath,
                    sameSite: 'lax',
                    httpOnly: true,
                    expires: new Date(0),
                };

                if (secure) {
                    options.secure = true;
                }

                if (domain) {
                    options.domain = domain;
                }

                try {
                    response.cookie(name, '', options);
                    expirationAttempts++;
                } catch (error) {
                    // SillyBunny: use a static format string so cookie names with percent sequences are logged literally.
                    console.warn('Failed to queue cookie expiration for %s', name, error);
                }
            }
        }
    }

    return response.json({
        success: true,
        clearedCookieNames: cookieNames.size,
        expirationAttempts,
    });
});

// Static files
// SillyBunny: cache negative frontend manifest checks with a false sentinel so missing dist/frontend/asset-manifest.json does not stat on every request.
/** @type {boolean | null} */
let cachedShouldServeFrontendAssets = null;
function isFrontendAssetServingActive() {
    if (cachedShouldServeFrontendAssets === null) {
        cachedShouldServeFrontendAssets = Boolean(shouldServeFrontendAssets());
    }
    return cachedShouldServeFrontendAssets;
}

// Host index page
app.get('/', restartCacheClear, cacheBuster.middleware, (request, response) => {
    if (shouldRedirectToLogin(request)) {
        const query = request.url.split('?')[1];
        const redirectUrl = query ? `/login?${query}` : '/login';
        return response.redirect(redirectUrl);
    }

    // SillyBunny: return RAM-cached rewritten index.html (with importmap and hashed asset URLs) when active.
    // An unreadable file falls through to sendFile() below, which answers with the usual error status.
    // A browser without import map support asks for the plain page with a query flag.
    if (!isRawFrontendRequested(request) && isFrontendAssetServingActive()) {
        const indexPath = path.join(serverDirectory, 'public', 'index.html');
        const indexHtml = readRewrittenFrontendHtml(indexPath);
        if (indexHtml !== null) {
            response.type('html');
            response.set('Cache-Control', 'no-cache');
            return response.send(indexHtml);
        }
    }

    response.set('Cache-Control', 'no-cache');
    return response.sendFile('index.html', { root: path.join(serverDirectory, 'public') });
});

// Callback endpoint for OAuth PKCE flows (e.g. OpenRouter)
app.get('/callback/:source?', (request, response) => {
    const source = request.params.source;
    const query = request.url.split('?')[1];
    const searchParams = new URLSearchParams();
    source && searchParams.set('source', source);
    query && searchParams.set('query', query);
    const path = `/?${searchParams.toString()}`;
    return response.redirect(307, path);
});

// Host login page
app.get('/login', loginPageMiddleware);

// Host frontend assets
const webpackMiddleware = getWebpackServeMiddleware();
const frontendAssetMiddleware = getFrontendAssetMiddleware();
// SillyBunny: serve pre-compressed hashed /frontend-assets/ and dist/frontend/ fallbacks from the bounded LRU ahead of express.static.
// The /frontend-assets/ cache asks the immutable route what it may serve, so a hashed file that fails the route's integrity check is not
// answered from the cache either. The dist/frontend/ fallback sends no immutable header and its route checks no hash, so it has no such claim.
const compressedFrontendImmutableMiddleware = createCompressedStaticMiddleware(FRONTEND_DIST_ROOT, {
    setHeaders: applyFrontendAssetHeaders,
    canServe: frontendAssetMiddleware.canServeImmutable,
});
const compressedFrontendPublicMiddleware = createCompressedStaticMiddleware(FRONTEND_DIST_ROOT, {
    setHeaders: setPublicAssetHeaders,
});
app.use(FRONTEND_ASSET_PREFIX, compressedFrontendImmutableMiddleware, frontendAssetMiddleware.immutableAssets);
app.use(webpackMiddleware);
app.use(userCssMiddleware);
app.use((request, response, next) => {
    if (!isFrontendAssetServingActive()) {
        return next();
    }

    return compressedFrontendPublicMiddleware(request, response, (err) => {
        if (err) {
            return next(err);
        }
        return frontendAssetMiddleware.publicAssets(request, response, next);
    });
});
const publicDirectory = path.join(serverDirectory, 'public');
// SillyBunny: serve pre-compressed public static assets from the bounded LRU before express.static.
app.use(createCompressedStaticMiddleware(publicDirectory, { setHeaders: setPublicAssetHeaders }));
app.use(express.static(publicDirectory, { setHeaders: setPublicAssetHeaders }));

// Public API
app.use('/api/users', usersPublicRouter);

// Everything below this line requires authentication
app.use(requireLoginMiddleware);
// SillyBunny: the ping also carries the number of server notifications that the account has not seen.
app.post('/api/ping', addUnseenNotifications, (request, response) => {
    if (request.query.extend && request.session) {
        request.session.touch = Date.now();
    }

    response.sendStatus(204);
});

if (cliArgs.enableCorsProxy) {
    app.use('/proxy/:url(*)', corsProxyMiddleware);
} else {
    app.use('/proxy/:url(*)', async (_, res) => {
        const message = 'CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.';
        console.log(message);
        res.status(404).send(message);
    });
}

// File uploads
const uploadsPath = path.join(cliArgs.dataRoot, UPLOADS_DIRECTORY);
// SillyBunny: avoid Bun's recursive mkdir bug on ReadOnly Windows directories.
const uploadStorage = createUploadStorage(uploadsPath);
app.use(getUploadMiddleware(uploadsPath, uploadStorage));
app.use(multerMonkeyPatch);
app.use(removeUploadWhenDone);

app.get('/version', async function (_, response) {
    const data = await getVersion();
    response.send({
        ...data,
        serverBootId: getServerBootId(),
    });
});

setupPrivateEndpoints(app);

/**
 * Tasks that need to be run before the server starts listening.
 * @returns {Promise<void>}
 */
async function preSetupTasks() {
    const version = await getVersion();

    // Print formatted header
    console.log();
    console.log(`${APP_NAME} v${version.pkgVersion}`);
    if (version.gitBranch && version.commitDate) {
        const date = new Date(version.commitDate);
        const localDate = date.toLocaleString('en-US', { timeZoneName: 'short' });
        console.log(`Running '${version.gitBranch}' (${version.gitRevision}) - ${localDate}`);
        if (!version.isLatest && ['staging', 'release'].includes(version.gitBranch)) {
            console.log('INFO: Currently not on the latest commit.');
            console.log(`      Run 'git pull --ff-only' to update from the tracked upstream for '${version.gitBranch}'. If you have merge conflicts, resolve them before updating.`);
        }
    }
    if (getInstallType() === INSTALL_TYPE.UNSUPPORTED) {
        console.warn(color.yellow('WARNING: This copy of SillyBunny is not a Git checkout or Docker container, so it cannot update.'));
        console.warn(color.yellow('         Reinstall with the installer to keep getting updates: https://github.com/SillyBunnyTeam/SillyBunny/releases/latest'));
    }
    console.log();

    startupDirectories = await getUserDirectoriesList();
    for (const directories of startupDirectories) {
        recoverFileWritesInDirectorySync(directories.characters);
    }
    await migrateGroupChatsMetadataFormat(startupDirectories);
    await migratePublicOverrides();
    await checkForNewContent(startupDirectories, PRESET_CONTENT_TYPES);
    migrateFlatSecrets(startupDirectories);
    cleanUploads();
    migrateAccessLog();

    await settingsInit();
    await statsInit();

    const pluginsDirectory = path.join(serverDirectory, 'plugins');
    const cleanupPlugins = await loadPlugins(app, pluginsDirectory);
    const consoleTitle = process.title;

    let isExiting = false;
    const exitProcess = async (exitCode = 0) => {
        if (isExiting) return;
        isExiting = true;
        // Release the listen ports first. An in-app restart relaunches
        // immediately, and process teardown alone can leave the port
        // encumbered long enough for the next boot to fail on EADDRINUSE.
        await closeListeningServers();
        await statsOnExit();
        if (typeof cleanupPlugins === 'function') {
            await cleanupPlugins();
        }
        // SillyBunny: close the index database file, where upstream stopped the disk cache sync timer.
        characterIndex.close();
        // SillyBunny: close the conversation index database file the same way.
        conversationIndex.close();
        // SillyBunny: persist Node's bytecode compile cache before exit.
        flushNodeCompileCache();
        setWindowTitle(consoleTitle);
        process.exit(exitCode);
    };

    registerGracefulShutdown(exitProcess);

    // Set up event listeners for a graceful shutdown
    // SillyBunny: signal handlers pass signal names, but process.exit needs numeric codes in Bun.
    process.on('SIGINT', () => exitProcess(0));
    process.on('SIGTERM', () => exitProcess(0));
    process.on('SIGHUP', () => exitProcess(0));
    if (process.platform === 'win32') {
        process.on('SIGBREAK', () => exitProcess(0));
    }
    if (process.env[SUPERVISED_ENV] === '1') {
        const exitAfterSupervisorDisconnect = () => {
            const forceExitTimer = setTimeout(() => process.exit(1), SUPERVISOR_FORCE_KILL_TIMEOUT_MS);
            forceExitTimer.unref?.();
            return exitProcess(0);
        };

        if (process.connected === false) {
            await exitAfterSupervisorDisconnect();
        } else {
            process.on('message', (message) => {
                if (message === SUPERVISOR_SHUTDOWN_MESSAGE) {
                    exitProcess(0);
                }
            });
            process.on('disconnect', exitAfterSupervisorDisconnect);
        }
    }
    // SillyBunny: a crash exits with a non-zero code, because the supervisor treats code 0 as a stop and does not relaunch.
    // The timer ends the process when a cleanup step fails or does not finish.
    const exitAfterCrash = () => {
        setTimeout(() => process.exit(SERVER_CRASH_EXIT_CODE), SUPERVISOR_FORCE_KILL_TIMEOUT_MS);
        return exitProcess(SERVER_CRASH_EXIT_CODE);
    };
    process.on('uncaughtException', (err) => {
        // SillyBunny: ignore expected stream disconnects from cancelled generations.
        if (isBenignStreamAbort(err)) {
            console.warn('Ignored streaming disconnect error:', err?.message ?? err);
            return;
        }

        console.error('Uncaught exception:', err);
        exitAfterCrash();
    });
    process.on('unhandledRejection', (reason) => {
        // SillyBunny: ignore expected stream disconnects from cancelled generations.
        if (isBenignStreamAbort(reason)) {
            console.warn('Ignored streaming disconnect rejection:', reason?.message ?? reason);
            return;
        }

        console.error('Unhandled rejection:', reason);
        exitAfterCrash();
    });

    // Add private request filter.
    const requestFilterOptions = {
        listen: cliArgs.listen,
        userAccounts: !!getConfigValue('enableUserAccounts', false, 'boolean'),
        mode: getConfigValue('privateAddressWhitelist.mode', 'auto'),
        privateAddressWhitelist: getConfigValue('privateAddressWhitelist.allowedRanges', ['127.0.0.0/8', '::1/128']),
        dockerRanges: await getDockerPrivateRanges(),
        logBlocked: !!getConfigValue('privateAddressWhitelist.log.blockedRequests', true, 'boolean'),
        logAllowed: !!getConfigValue('privateAddressWhitelist.log.allowedRequests', false, 'boolean'),
        allowUnresolvedHosts: !!getConfigValue('privateAddressWhitelist.allowUnresolvedHosts', false, 'boolean'),
        enableKeepAlive: cliArgs.enableKeepAlive,
        requestProxyEnabled: !!cliArgs.requestProxyEnabled,
    };
    const privateRequestFilterEnabled = initPrivateRequestFilter(requestFilterOptions);

    // Add request proxy.
    initRequestProxy({
        enabled: cliArgs.requestProxyEnabled,
        url: cliArgs.requestProxyUrl,
        bypass: cliArgs.requestProxyBypass,
        enableKeepAlive: cliArgs.enableKeepAlive,
        privateRequestFilterEnabled,
    });

    // Wait for frontend libs to compile
    await webpackMiddleware.runWebpackCompiler();
}

async function runDeferredStartupTasks() {
    if (startupDirectories.length === 0) {
        return;
    }

    try {
        await characterIndex.prune(startupDirectories);
    } catch (error) {
        console.error('Deferred startup maintenance failed.', error);
    }
}

/**
 * Tasks that need to be run after the server starts listening.
 * @param {import('./server-startup.js').ServerStartupResult} result The result of the server startup
 * @returns {Promise<void>}
 */
async function postSetupTasks(result) {
    const browserLaunchHostname = await cliArgs.getBrowserLaunchHostname(result);
    const browserLaunchUrl = cliArgs.getBrowserLaunchUrl(browserLaunchHostname);
    const browserLaunchApp = String(getConfigValue('browserLaunch.browser', 'default') ?? '');
    const skipBrowserAutoLaunch = process.env.SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH === '1';

    if (cliArgs.browserLaunchEnabled) {
        if (skipBrowserAutoLaunch) {
            console.log('Skipping browser auto-launch after restart to keep the existing session attached.');
        } else {
            try {
                // Load the browser launcher only when auto-open is enabled.
                const openModule = await import('open');
                const { default: open, apps } = openModule;

                const getBrowsers = () => {
                    const isAndroid = process.platform === 'android';
                    if (isAndroid) {
                        return {};
                    }
                    return {
                        'firefox': apps.firefox,
                        'chrome': apps.chrome,
                        'edge': apps.edge,
                        'brave': apps.brave,
                    };
                };

                const validBrowsers = getBrowsers();
                const appName = validBrowsers[browserLaunchApp.trim().toLowerCase()];
                const openOptions = appName ? { app: { name: appName } } : {};

                console.log(`Launching in a browser: ${browserLaunchApp}...`);
                await open(browserLaunchUrl.toString(), openOptions);
            } catch (error) {
                console.error('Failed to launch the browser. Open the URL manually.', error);
            }
        }
    }

    if (cliArgs.heartbeatInterval > 0) {
        // Convert seconds to milliseconds for the timer
        const intervalMs = cliArgs.heartbeatInterval * 1000;
        const heartbeatPath = path.join(globalThis.DATA_ROOT, 'heartbeat.json');

        console.log(`Heartbeat enabled. Updating ${color.green(heartbeatPath)} every ${cliArgs.heartbeatInterval} seconds`);

        const writeHeartbeat = () => {
            try {
                fs.writeFileSync(heartbeatPath, JSON.stringify({ timestamp: Date.now() }));
            } catch (err) {
                console.error(`Failed to write heartbeat file at ${color.green(heartbeatPath)}:`, err.message);
            }
        };

        // Write immediately
        writeHeartbeat();

        // Loop using the converted milliseconds
        setInterval(writeHeartbeat, intervalMs).unref();
    }

    setWindowTitle(`${APP_NAME} WebServer`);

    let logListen = `${APP_NAME} is listening on`;

    if (result.useIPv6 && !result.v6Failed) {
        logListen += color.green(
            ' IPv6: ' + cliArgs.getIPv6ListenUrl().host,
        );
    }

    if (result.useIPv4 && !result.v4Failed) {
        logListen += color.green(
            ' IPv4: ' + cliArgs.getIPv4ListenUrl().host,
        );
    }

    const goToLog = `Go to: ${color.blue(browserLaunchUrl)} to open ${APP_NAME}`;
    const plainGoToLog = removeColorFormatting(goToLog);

    console.log(logListen);
    if (cliArgs.listen) {
        console.log();
        console.log('To limit connections to internal localhost only ([::1] or 127.0.0.1), change the setting in config.yaml to "listen: false".');
        console.log('Check the "access.log" file in the data directory to inspect incoming connections:', color.green(getAccessLogPath()));
    }
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');
    console.log(goToLog);
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');

    setupLogLevel();
    serverEvents.emit(EVENT_NAMES.SERVER_STARTED, { url: browserLaunchUrl });
    notifyServerStartup(getLoadedServerPlugins());
    void runDeferredStartupTasks();
}

/**
 * Registers a not-found error response if a not-found error page exists, and the response for failed requests.
 * Should only be called after all other middlewares have been registered.
 */
function apply404Middleware() {
    const notFoundWebpage = safeReadFileSync(path.join(serverDirectory, 'public/error/url-not-found.html')) ?? '';
    app.use((req, res) => {
        res.status(404).send(notFoundWebpage);
    });
}

/**
 * Sets the DNS resolution order based on the command line arguments.
 */
function setDnsResolutionOrder() {
    try {
        if (cliArgs.dnsPreferIPv6) {
            dns.setDefaultResultOrder('ipv6first');
            console.log('Preferring IPv6 for DNS resolution');
        } else {
            dns.setDefaultResultOrder('ipv4first');
            console.log('Preferring IPv4 for DNS resolution');
        }
    } catch (error) {
        console.warn('Failed to set DNS resolution order. Possibly unsupported in this runtime.');
    }
}

function applyHttpServerTimeouts(server) {
    if (!server || typeof server !== 'object') {
        return;
    }
    // SillyBunny: keep headersTimeout above keepAliveTimeout so browser and WebView sockets stay pooled past Node's 5s default.
    if ('headersTimeout' in server) {
        server.headersTimeout = 66_000;
    }
    if ('keepAliveTimeout' in server) {
        server.keepAliveTimeout = 65_000;
    }
}

async function startServerWithHygiene() {
    const originalCreateHttpServer = http.createServer;
    const originalCreateHttpsServer = https.createServer;

    http.createServer = function (...args) {
        const server = originalCreateHttpServer.apply(this, args);
        if (args.includes(app)) {
            applyHttpServerTimeouts(server);
        }
        return server;
    };
    https.createServer = function (...args) {
        const server = originalCreateHttpsServer.apply(this, args);
        if (args.includes(app)) {
            applyHttpServerTimeouts(server);
        }
        return server;
    };

    try {
        const result = await new ServerStartup(app, cliArgs).start();
        // SillyBunny: persist V8 bytecode cache right after listen because Android stops backgrounded servers with SIGKILL.
        flushNodeCompileCache();
        return result;
    } finally {
        http.createServer = originalCreateHttpServer;
        https.createServer = originalCreateHttpsServer;
    }
}

// User storage module needs to be initialized before starting the server
initUserStorage(globalThis.DATA_ROOT)
    .then(setDnsResolutionOrder)
    .then(ensurePublicDirectoriesExist)
    .then(migrateUserData)
    .then(migrateSystemPrompts)
    .then(verifySecuritySettings)
    .then(preSetupTasks)
    .then(apply404Middleware)
    // SillyBunny: the last handler answers a failed route, plugin routes included, without error details.
    .then(() => app.use(handleRouteError))
    .then(startServerWithHygiene)
    .then(postSetupTasks)
    .catch((error) => {
        console.error('A critical error has occurred while starting the server:', error);
        process.exit(1);
    });
