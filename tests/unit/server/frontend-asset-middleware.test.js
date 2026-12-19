import { afterEach, describe, expect, jest, test } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clearFrontendManifestCache, computeFrontendInputsHash, FRONTEND_MANIFEST_FILE, FRONTEND_MANIFEST_VERSION, loadFrontendManifest } from '../../../src/frontend-assets.js';
import { getFrontendAssetMiddleware, setPublicAssetHeaders } from '../../../src/middleware/frontend-assets.js';

function getHeadersFor(requestPath) {
    const headers = new Map();

    setPublicAssetHeaders({
        setHeader: (name, value) => headers.set(name, value),
    }, requestPath);

    return headers;
}

function getCacheControlFor(requestPath) {
    return getHeadersFor(requestPath).get('Cache-Control');
}

describe('frontend asset fallback headers', () => {
    test('keeps html, json, and maps revalidating', () => {
        expect(getCacheControlFor('/index.html')).toBe('no-cache');
        expect(getCacheControlFor('/login.html')).toBe('no-cache');
        expect(getCacheControlFor('/manifest.json')).toBe('no-cache');
        expect(getCacheControlFor('/script.js.map')).toBe('no-cache');
    });

    test('revalidates public JavaScript modules for every browser', () => {
        expect(getCacheControlFor('/script.js')).toBe('no-cache');
        expect(getCacheControlFor('/scripts/chat-render-lifecycle/render-window.js')).toBe('no-cache');
        expect(getCacheControlFor('/scripts/bootstrap.mjs')).toBe('no-cache');
    });

    test('revalidates unversioned stylesheets alongside their scripts', () => {
        expect(getCacheControlFor('/style.css')).toBe('no-cache');
        expect(getCacheControlFor('/scripts/extensions/in-chat-agents/style.css')).toBe('no-cache');
    });

    test('keeps static non-code fallback assets short-lived', () => {
        expect(getCacheControlFor('/img/sillybunny/logo-64.png')).toBe('public, max-age=3600');
    });

});

describe('canServeImmutable defense-in-depth', () => {
    const tempDirs = [];

    function makeTempDist() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-frontend-assets-'));
        tempDirs.push(dir);
        return dir;
    }

    function writeHashedAsset(distDir, stem, content, { damaged = false } = {}) {
        const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
        const filePath = path.join(distDir, `${stem}-${hash}.js`);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, damaged ? `${content}\n// tampered\n` : content, 'utf8');
        return filePath;
    }

    afterEach(() => {
        jest.restoreAllMocks();
        clearFrontendManifestCache();
        while (tempDirs.length > 0) {
            fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
        }
    });

    test('refuses Windows NTFS alias segments and containment escapes', () => {
        const distDir = makeTempDist();
        const intactPath = writeHashedAsset(distDir, 'app', 'export const ok = 1;\n');
        const damagedPath = writeHashedAsset(distDir, 'sub/bad', 'export const ok = 1;\n', { damaged: true });
        const { canServeImmutable } = getFrontendAssetMiddleware({ distRoot: distDir });

        expect(canServeImmutable(intactPath)).toBe(true);
        expect(canServeImmutable(damagedPath)).toBe(false);
        expect(canServeImmutable(`${intactPath}.`)).toBe(false);
        expect(canServeImmutable(`${intactPath} `)).toBe(false);
        expect(canServeImmutable(`${intactPath}\\`)).toBe(false);
        expect(canServeImmutable(`${intactPath}/`)).toBe(false);
        expect(canServeImmutable(`${intactPath}\0`)).toBe(false);
        expect(canServeImmutable(`${intactPath}::$DATA`)).toBe(false);
        expect(canServeImmutable(`${damagedPath}::$DATA`)).toBe(false);
        expect(canServeImmutable(path.join(distDir, 'sub.', path.basename(damagedPath)))).toBe(false);
        expect(canServeImmutable(path.join(distDir, 'sub::$INDEX_ALLOCATION', path.basename(damagedPath)))).toBe(false);
        expect(canServeImmutable(path.join(distDir, '..', 'outside.js'))).toBe(false);
        expect(canServeImmutable(distDir)).toBe(false);
        expect(canServeImmutable('')).toBe(false);
    });

    test('verifies canonical hashed targets reached through an unhashed filesystem alias (e.g. 8.3 short name)', () => {
        const distDir = makeTempDist();
        const intactPath = writeHashedAsset(distDir, 'intact', 'export const ok = 1;\n');
        const damagedPath = writeHashedAsset(distDir, 'broken', 'export const ok = 1;\n', { damaged: true });
        const plainPath = path.join(distDir, 'plain.js');
        fs.writeFileSync(plainPath, 'export const plain = true;\n', 'utf8');
        const { canServeImmutable } = getFrontendAssetMiddleware({ distRoot: distDir });

        const intactAlias = path.join(distDir, 'INTACT~1.JS');
        const damagedAlias = path.join(distDir, 'BROKEN~1.JS');
        const missingUnhashed = path.join(distDir, 'scripts', 'utils.js');

        const realNative = fs.realpathSync.native;
        jest.spyOn(fs.realpathSync, 'native').mockImplementation((targetPath) => {
            if (targetPath === intactAlias) {
                return intactPath;
            }
            if (targetPath === damagedAlias) {
                return damagedPath;
            }
            return realNative(targetPath);
        });

        expect(canServeImmutable(intactAlias)).toBe(true);
        expect(canServeImmutable(damagedAlias)).toBe(false);
        expect(canServeImmutable(plainPath)).toBe(true);
        expect(canServeImmutable(missingUnhashed)).toBe(true);
    });

    test('does not distrust the manifest when a directory carries a hashed asset name', () => {
        const distDir = makeTempDist();
        const intactPath = writeHashedAsset(distDir, 'app', 'export const ok = 1;\n');
        const intactRel = path.basename(intactPath);
        const dirName = 'fake-0123456789ab.js';
        fs.mkdirSync(path.join(distDir, dirName), { recursive: true });
        fs.writeFileSync(path.join(distDir, FRONTEND_MANIFEST_FILE), JSON.stringify({
            version: FRONTEND_MANIFEST_VERSION,
            inputsHash: computeFrontendInputsHash(),
            assets: {
                'app.js': { output: intactRel },
            },
        }), 'utf8');

        expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();
        const { immutableAssets } = getFrontendAssetMiddleware({ distRoot: distDir });
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const next = jest.fn();

        immutableAssets({ path: `/${dirName}`, url: `/${dirName}` }, {}, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(warn).not.toHaveBeenCalled();
        expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();
    });
});
