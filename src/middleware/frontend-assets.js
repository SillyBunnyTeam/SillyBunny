import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

import {
    FRONTEND_DIST_ROOT,
    HASHED_FRONTEND_ASSET_RE,
    applyFrontendAssetHeaders,
    distrustFrontendManifest,
    getFrontendAssetsEnabled,
    isHashedAssetIntact,
    loadFrontendManifest,
} from '../frontend-assets.js';
import { serverDirectory } from '../server-directory.js';
import { hasUnsafeStaticPathSegment, resolveStaticRequest } from './response-compression.js';

export function setPublicAssetHeaders(res, requestPath) {
    if (/\.(?:m?js|css)$/i.test(requestPath)) {
        // SillyBunny: revalidate unversioned JS modules and stylesheets to avoid stale mixed
        // frontend graphs. Extension CSS pairs with always-revalidated JS, so an hour-stale
        // stylesheet leaves new UI unstyled or invisible.
        res.setHeader('Cache-Control', 'no-cache');
        return;
    }

    if (/\.(?:html?|json|map)$/i.test(requestPath)) {
        res.setHeader('Cache-Control', 'no-cache');
        return;
    }

    res.setHeader('Cache-Control', 'public, max-age=3600');
}

const isHashedName = filePath => HASHED_FRONTEND_ASSET_RE.test(path.basename(filePath));

function resolveCanonicalPath(filePath) {
    try {
        const realpath = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
        return realpath(filePath);
    } catch {
        return null;
    }
}

export function getFrontendAssetMiddleware({ distRoot = FRONTEND_DIST_ROOT } = {}) {
    const resolvedDistRoot = path.resolve(distRoot);
    const distImmutable = express.static(distRoot, {
        fallthrough: true,
        setHeaders: applyFrontendAssetHeaders,
    });
    const publicRelativeFallback = express.static(path.join(serverDirectory, 'public'), {
        fallthrough: true,
        setHeaders: setPublicAssetHeaders,
    });

    // A file with a hash in its name is sent with a one-year immutable cache header, so its bytes must match that hash.
    // A file without a hash carries no such claim, unless its canonical filesystem name (e.g. via a Windows 8.3 alias
    // or symlink) is hashed. The route and a cache in front of it both ask this, so they cannot disagree about a file.
    const canServeImmutable = (filePath, stat) => {
        if (typeof filePath !== 'string' || !filePath || filePath.includes('\0') || /[\\/]$/.test(filePath)) {
            return false;
        }
        const resolvedFilePath = path.resolve(filePath);
        const relative = path.relative(resolvedDistRoot, resolvedFilePath);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            return false;
        }
        if (hasUnsafeStaticPathSegment(relative)) {
            return false;
        }
        if (isHashedName(resolvedFilePath)) {
            return isHashedAssetIntact(resolvedFilePath, stat);
        }

        const canonicalPath = resolveCanonicalPath(resolvedFilePath);
        if (canonicalPath !== null && isHashedName(canonicalPath)) {
            return isHashedAssetIntact(canonicalPath, stat);
        }

        return true;
    };

    return {
        immutableAssets: (req, res, next) => {
            // The file that a request names is decided once, from the decoded path, by the steps that `send` takes. The
            // raw path is no basis for any decision: `big-<hash>%2ejs` and `big-<hash>.js/.` name the same file as
            // `big-<hash>.js` but do not end in a hashed name.
            const requested = resolveStaticRequest(distRoot, req.path);
            if (requested.type === 'refused') {
                return next();
            }

            const filePath = requested.type === 'file' ? requested.filePath : null;
            if (filePath !== null && !canServeImmutable(filePath)) {
                // A damaged hashed file is not served, and the manifest is distrusted so that the next GET / serves raw public/.
                let isRegularFile = false;
                try {
                    isRegularFile = fs.statSync(filePath).isFile();
                } catch {
                    isRegularFile = false;
                }
                if (isRegularFile) {
                    console.warn(`Frontend asset ${path.basename(filePath)} does not match the hash in its name; not serving it, and falling back to raw public/ assets.`);
                    distrustFrontendManifest({ distRoot });
                }
                return next();
            }

            // Both senders below get the URL of the file that was checked, spelled in the one canonical way, so that
            // neither can resolve the request to another file. The next handler gets the URL that arrived.
            const arrivedUrl = req.url;
            if (filePath !== null) {
                req.url = `/${path.relative(resolvedDistRoot, filePath).split(path.sep).map(encodeURIComponent).join('/')}`;
            }
            const finish = error => {
                req.url = arrivedUrl;
                return next(error);
            };

            return distImmutable(req, res, (err) => {
                if (err) {
                    return finish(err);
                }

                // Never fall back to public/ for missing fingerprinted asset URLs.
                if (filePath !== null && isHashedName(filePath)) {
                    return finish();
                }

                // Allow unhashed relative lookups resolved against import.meta.url (e.g. manifest.json,
                // worker scripts) to fall back to public/ without duplicating raw files into dist/frontend/.
                return publicRelativeFallback(req, res, finish);
            });
        },
        // For a cache that sits in front of `immutableAssets`: a cache hit never reaches the route, so the cache must
        // refuse the files that the route refuses.
        canServeImmutable,
        publicAssets: express.static(distRoot, {
            fallthrough: true,
            setHeaders: setPublicAssetHeaders,
        }),
    };
}

export function shouldServeFrontendAssets(manifestPaths = {}) {
    return getFrontendAssetsEnabled() && Boolean(loadFrontendManifest(manifestPaths));
}
