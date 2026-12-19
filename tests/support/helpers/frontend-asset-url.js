import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PUBLIC_ROOT_URL = new URL('../../../public/', import.meta.url);
const FRONTEND_ASSETS_PREFIX = '/frontend-assets/';
const HASHED_FRONTEND_ASSET_RE = /^\/frontend-assets\/(.+)-[0-9a-f]{12}(\.[^./]+)?$/;

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toPathname(urlOrPathname) {
    const raw = String(urlOrPathname ?? '');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
        return new URL(raw).pathname;
    }
    return raw.split(/[?#]/)[0];
}

function toPublicPath(publicPath) {
    const clean = toPathname(publicPath).replace(/^\/+/, '');
    return `/${clean}`;
}

/**
 * Strips the `/frontend-assets/` prefix and optional 12-hex content hash from a built or relative-fallback
 * asset path so specs compare raw `public/` and built `dist/frontend/` URLs under one logical path.
 * @param {string} urlOrPathname Full URL or pathname.
 * @returns {string}
 */
export function normalizeAssetPathname(urlOrPathname) {
    const pathname = toPathname(urlOrPathname);
    const match = HASHED_FRONTEND_ASSET_RE.exec(pathname);
    if (match) {
        return `/${match[1]}${match[2] ?? ''}`;
    }
    return pathname.startsWith(FRONTEND_ASSETS_PREFIX) ? pathname.slice(FRONTEND_ASSETS_PREFIX.length - 1) : pathname;
}

/**
 * Returns true when `urlOrPathname` refers to `publicPath` either directly or under `/frontend-assets/`.
 * @param {string} urlOrPathname Full URL or pathname.
 * @param {string} publicPath Logical path under `public/`, with or without leading `/`.
 * @returns {boolean}
 */
export function matchesAssetPath(urlOrPathname, publicPath) {
    return normalizeAssetPathname(urlOrPathname) === toPublicPath(publicPath);
}

/**
 * Builds a Playwright route / URL matcher that matches the raw `public/` URL, its hashed
 * `/frontend-assets/<name>-<12hex>.<ext>` counterpart, and unhashed `/frontend-assets/<name>.<ext>`
 * fallback requests (such as deferred-module `?sb-retry=N` retries resolved against `import.meta.url`).
 * @param {string} publicPath Logical path under `public/`, with or without leading `/`.
 * @returns {RegExp}
 */
export function assetRouteRegex(publicPath) {
    const normalized = toPublicPath(publicPath).slice(1);
    const slashIndex = normalized.lastIndexOf('/');
    const rawDotIndex = normalized.lastIndexOf('.');
    const dotIndex = rawDotIndex > slashIndex ? rawDotIndex : -1;
    const stem = dotIndex === -1 ? normalized : normalized.slice(0, dotIndex);
    const ext = dotIndex === -1 ? '' : normalized.slice(dotIndex);
    const escapedStem = escapeRegex(stem);
    const escapedExt = escapeRegex(ext);
    return new RegExp(`^(?:[a-zA-Z][a-zA-Z0-9+.-]*://[^/]+)?/(?:${escapedStem}${escapedExt}|frontend-assets/${escapedStem}(?:-[0-9a-f]{12})?${escapedExt})(?:\\?|$)`);
}

/**
 * Reads an unminified asset directly from `public/` for route handlers that inject test-only exports
 * or rewrite internal tables that Terser mangles in built `dist/frontend/` output.
 * @param {string} publicPath Logical path under `public/`, with or without leading `/`.
 * @returns {string}
 */
export function readRawPublicAsset(publicPath) {
    const rel = toPublicPath(publicPath).slice(1);
    return readFileSync(fileURLToPath(new URL(rel, PUBLIC_ROOT_URL)), 'utf8');
}
