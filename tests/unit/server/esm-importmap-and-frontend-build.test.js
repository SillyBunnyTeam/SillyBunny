import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fullHljs from 'highlight.js';
import fullMoment from 'moment';

import {
    createDeterministicTarGz,
    flattenCssFile,
    minifyCss,
} from '../../../scripts/build-frontend-assets.js';
import {
    FRONTEND_ASSET_PREFIX,
    FRONTEND_DIST_ROOT,
    FRONTEND_INPUTS_STAMP_FILE,
    FRONTEND_MANIFEST_FILE,
    FRONTEND_MANIFEST_VERSION,
    applyFrontendAssetHeaders,
    clearFrontendManifestCache,
    computeFrontendInputsHash,
    computeFrontendStatStamp,
    getFrontendAssetsEnabled,
    getFrontendHtmlCacheStats,
    isExcludedFrontendPublicPath,
    isManifestFresh,
    isRawFrontendRequested,
    loadFrontendManifest,
    readRewrittenFrontendHtml,
    rewriteFrontendHtml,
    writeFrontendInputsStamp,
} from '../../../src/frontend-assets.js';
import { getFrontendAssetMiddleware, setPublicAssetHeaders, shouldServeFrontendAssets } from '../../../src/middleware/frontend-assets.js';
import { createCompressedStaticMiddleware, createStaticCompressionCache, resolveStaticRequest } from '../../../src/middleware/response-compression.js';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const publicRoot = path.join(repoRoot, 'public');
const indexHtmlPath = path.join(publicRoot, 'index.html');
const buildScriptPath = path.join(repoRoot, 'scripts', 'build-frontend-assets.js');
const releaseWorkflowPath = path.join(repoRoot, '.github', 'workflows', 'release.yml');
const webpackConfigPath = path.join(repoRoot, 'webpack.config.js');

const ORIGIN = 'http://127.0.0.1:8000';

/**
 * Spec-exact W3C / HTML Standard import map resolver (imports + scopes) for testing runtime module identity.
 * @param {string} specifier Raw import specifier
 * @param {string} referrerUrl Full referring module URL
 * @param {{ imports?: Record<string, string>, scopes?: Record<string, Record<string, string>> }} importMap Parsed import map
 * @returns {string} Resolved URL
 */
function resolveWithImportMap(specifier, referrerUrl, importMap) {
    const asUrl = new URL(specifier, referrerUrl).href;

    const normalizedScopes = Object.entries(importMap.scopes ?? {})
        .map(([scopePrefix, scopeMap]) => [new URL(scopePrefix, `${ORIGIN}/`).href, scopeMap])
        .sort((a, b) => b[0].length - a[0].length);

    for (const [scopePrefix, scopeMap] of normalizedScopes) {
        if (referrerUrl === scopePrefix || (scopePrefix.endsWith('/') && referrerUrl.startsWith(scopePrefix))) {
            for (const [rawKey, rawTarget] of Object.entries(scopeMap)) {
                const resolvedKey = new URL(rawKey, `${ORIGIN}/`).href;
                if (resolvedKey === asUrl) {
                    return new URL(rawTarget, `${ORIGIN}/`).href;
                }
            }
        }
    }

    for (const [rawKey, rawTarget] of Object.entries(importMap.imports ?? {})) {
        const resolvedKey = new URL(rawKey, `${ORIGIN}/`).href;
        if (resolvedKey === asUrl) {
            return new URL(rawTarget, `${ORIGIN}/`).href;
        }
    }

    return asUrl;
}

function collectPublicJsModules(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        const relPosix = path.relative(publicRoot, fullPath).split(path.sep).join('/');
        if (isExcludedFrontendPublicPath(relPosix)) {
            continue;
        }
        if (entry.isDirectory()) {
            collectPublicJsModules(fullPath, out);
        } else if (entry.isFile() && /\.(?:js|mjs)$/i.test(entry.name)) {
            out.push(relPosix);
        }
    }
    return out;
}

function collectStaticReachableModules(entryRelPaths) {
    const visited = new Set();
    const queue = [...entryRelPaths];

    while (queue.length > 0) {
        const current = queue.shift();
        if (!current || visited.has(current)) {
            continue;
        }
        const fullPath = path.join(publicRoot, current);
        if (!fs.existsSync(fullPath)) {
            continue;
        }
        visited.add(current);
        const source = fs.readFileSync(fullPath, 'utf8');
        const re = /(?:(?:^|[;\n])\s*(?:import|export)\s+(?:[^;'"()]*?\s+from\s*)?|\bimport\s*\(\s*|new\s+URL\(\s*)['"]([^'"]+)['"]/g;
        const currentDir = path.posix.dirname(current);
        for (const match of source.matchAll(re)) {
            const spec = match[1];
            if (!spec || (!spec.startsWith('.') && !spec.startsWith('/'))) {
                continue;
            }
            const clean = spec.split(/[?#]/)[0];
            if (!/\.(?:js|mjs)$/i.test(clean)) {
                continue;
            }
            const resolved = clean.startsWith('/')
                ? path.posix.normalize(clean).replace(/^\/+/, '')
                : path.posix.normalize(currentDir === '.' ? clean : path.posix.join(currentDir, clean)).replace(/^\/+/, '');
            if (!resolved.startsWith('..') && !isExcludedFrontendPublicPath(resolved) && resolved !== 'sw.js') {
                queue.push(resolved);
            }
        }
    }

    return visited;
}

/**
 * Describes the repository's own dist/frontend (the one a developer's server serves), without reading beyond its manifest and stamp.
 * @returns {string}
 */
function snapshotRepositoryDist() {
    const files = {};
    for (const name of [FRONTEND_MANIFEST_FILE, FRONTEND_INPUTS_STAMP_FILE]) {
        const filePath = path.join(FRONTEND_DIST_ROOT, name);
        files[name] = fs.existsSync(filePath)
            ? `${fs.statSync(filePath).mtimeMs}:${fs.readFileSync(filePath, 'utf8').length}`
            : null;
    }
    return JSON.stringify({ exists: fs.existsSync(FRONTEND_DIST_ROOT), files });
}

function parseTarEntryNames(tarBuffer) {
    const entries = [];
    let offset = 0;
    let pendingPaxPath = null;

    while (offset + 512 <= tarBuffer.length) {
        const header = tarBuffer.subarray(offset, offset + 512);
        if (header.every(byte => byte === 0)) {
            break;
        }

        const magic = header.subarray(257, 262).toString('ascii');
        expect(magic).toBe('ustar');

        const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
        const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
        const typeflag = header.subarray(156, 157).toString('ascii');
        const sizeOctal = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
        const size = parseInt(sizeOctal || '0', 8);

        const dataStart = offset + 512;
        const data = tarBuffer.subarray(dataStart, dataStart + size);

        if (typeflag === 'x') {
            const paxText = data.toString('utf8');
            const pathMatch = paxText.match(/ path=([^\n]+)\n/);
            pendingPaxPath = pathMatch ? pathMatch[1] : null;
        } else {
            const fullName = pendingPaxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
            pendingPaxPath = null;
            entries.push({ name: fullName, size });
        }

        const paddedSize = Math.ceil(size / 512) * 512;
        offset = dataStart + paddedSize;
    }

    return entries;
}

describe('extension-safe ESM importmap, flattened CSS, and frontend asset build', () => {
    let tmpWorkDir;
    let tmpDistDir;
    let tmpTarballPath;
    let manifest;

    let previousSbDev;
    let fixtureCounter = 0;
    let repositoryDistBefore;

    beforeAll(() => {
        repositoryDistBefore = snapshotRepositoryDist();
        tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-frontend-build-test-'));
        tmpDistDir = path.join(tmpWorkDir, 'dist', 'frontend');
        tmpTarballPath = path.join(tmpWorkDir, 'sillybunny-frontend-assets.tar.gz');

        const tmpConfigPath = path.join(tmpWorkDir, 'config.yaml');
        fs.writeFileSync(tmpConfigPath, 'performance:\n  frontendBuild:\n    enabled: true\n    immutableMaxAge: 31536000\n', 'utf8');
        setConfigFilePath(tmpConfigPath);

        // Run the real CLI builder in a child process so Webpack/Terser memory does not linger in Jest --runInBand.
        execFileSync(process.execPath, [buildScriptPath, '--dist', tmpDistDir, '--tarball', tmpTarballPath], {
            cwd: repoRoot,
            stdio: 'pipe',
            timeout: 165000,
        });
        manifest = JSON.parse(fs.readFileSync(path.join(tmpDistDir, 'asset-manifest.json'), 'utf8'));
    }, 180000);

    afterAll(() => {
        setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
        if (tmpWorkDir && fs.existsSync(tmpWorkDir)) {
            fs.rmSync(tmpWorkDir, { recursive: true, force: true });
        }
    });

    afterEach(() => {
        if (previousSbDev === undefined) {
            delete process.env.SB_DEV;
        } else {
            process.env.SB_DEV = previousSbDev;
        }
        previousSbDev = undefined;
        clearFrontendManifestCache();
    });

    function setSbDev(value) {
        previousSbDev ??= process.env.SB_DEV;
        if (value === undefined) {
            delete process.env.SB_DEV;
        } else {
            process.env.SB_DEV = value;
        }
    }

    /**
     * Creates a throwaway dist directory next to the built one, so no case reads or writes the repository's own dist/frontend.
     * @param {object} customManifest Manifest to write
     * @param {Record<string, string>} [files] Extra files (relative path to text) to write beside it
     * @returns {string} The dist directory
     */
    function createDistFixture(customManifest, files = {}) {
        fixtureCounter += 1;
        const distDir = path.join(tmpWorkDir, `dist-fixture-${fixtureCounter}`);
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, 'asset-manifest.json'), JSON.stringify(customManifest), 'utf8');
        for (const [relativePath, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(distDir, relativePath)), { recursive: true });
            fs.writeFileSync(path.join(distDir, relativePath), content, 'utf8');
        }
        return distDir;
    }

    test('(a) importmap covers 100% of /lib.js, /script.js, public/scripts/**, and every reachable module', () => {
        expect(manifest.version).toBe(FRONTEND_MANIFEST_VERSION);
        expect(typeof manifest.inputsHash).toBe('string');
        expect(manifest.inputsHash).toHaveLength(64);
        expect(manifest.inputsHash).toBe(computeFrontendInputsHash({ repoRoot, publicRoot }));

        const imports = manifest.importMap?.imports ?? {};
        const scoped = manifest.importMap?.scopes?.[FRONTEND_ASSET_PREFIX] ?? {};

        expect(imports['/lib.js']).toMatch(/^\/frontend-assets\/lib-[a-f0-9]{12}\.js$/);
        expect(imports['/script.js']).toMatch(/^\/frontend-assets\/script-[a-f0-9]{12}\.js$/);
        expect(imports['/sw.js']).toBeUndefined();

        const allScriptsModules = collectPublicJsModules(path.join(publicRoot, 'scripts'));
        const reachableFromScript = collectStaticReachableModules(['script.js', ...allScriptsModules]);
        const expectedModules = new Set(['lib.js', 'script.js', ...allScriptsModules, ...reachableFromScript]);

        const missingFromImports = [];
        const missingFromScope = [];
        const missingOnDisk = [];

        for (const relPosix of expectedModules) {
            const importTarget = imports[`/${relPosix}`];
            const scopeTarget = scoped[`${FRONTEND_ASSET_PREFIX}${relPosix}`];
            if (!importTarget) {
                missingFromImports.push(relPosix);
                continue;
            }
            if (scopeTarget !== importTarget) {
                missingFromScope.push(relPosix);
            }
            const outputRel = importTarget.slice(FRONTEND_ASSET_PREFIX.length);
            if (!fs.existsSync(path.join(tmpDistDir, outputRel))) {
                missingOnDisk.push(outputRel);
            }
        }

        expect(missingFromImports).toEqual([]);
        expect(missingFromScope).toEqual([]);
        expect(missingOnDisk).toEqual([]);
        expect(Object.keys(imports).length).toBeGreaterThan(600);
    });

    test('(b) rewriteFrontendHtml injects strictly ONE <script type="importmap"> before the first modulepreload/module and caches in RAM', () => {
        setSbDev(undefined);
        const rawHtml = fs.readFileSync(indexHtmlPath, 'utf8');
        const rewritten = rewriteFrontendHtml(rawHtml, { enabled: true, distRoot: tmpDistDir });

        const importMapTags = [...rewritten.matchAll(/<script\b[^>]*\btype="importmap"[^>]*>([\s\S]*?)<\/script>/gi)];
        expect(importMapTags).toHaveLength(1);

        const parsedImportMap = JSON.parse(importMapTags[0][1]);
        expect(parsedImportMap.imports['/script.js']).toBe(manifest.importMap.imports['/script.js']);
        expect(parsedImportMap.imports['/lib.js']).toBe(manifest.importMap.imports['/lib.js']);

        const headOpenIndex = rewritten.search(/<head\b[^>]*>/i);
        const baseTagIndex = rewritten.search(/<base\b[^>]*>/i);
        const metaCharsetMatch = /<meta\b[^>]*\bcharset\s*=\s*["']utf-8["'][^>]*>/i.exec(rewritten);
        const criticalStyleIndex = rewritten.search(/<style\b[^>]*>/i);
        const stylePreloadIndex = rewritten.search(/<link\b[^>]*\brel="preload"[^>]*\bas="style"[^>]*>/i);
        const importMapIndex = rewritten.search(/<script\b[^>]*\btype="importmap"[^>]*>/i);
        const firstModulePreloadIndex = rewritten.search(/<link\b[^>]*\brel="modulepreload"[^>]*>/i);
        const firstModuleScriptIndex = rewritten.search(/<script\b[^>]*\btype="module"[^>]*>/i);

        expect(metaCharsetMatch).not.toBeNull();
        const metaCharsetEndBytes = Buffer.byteLength(
            rewritten.slice(0, metaCharsetMatch.index + metaCharsetMatch[0].length),
            'utf8',
        );
        // HTML5 charset prescan requires <meta charset="utf-8"> to finish within the first 1,024 bytes.
        expect(metaCharsetEndBytes).toBeLessThan(1024);

        expect(importMapIndex).toBeGreaterThan(headOpenIndex);
        expect(importMapIndex).toBeGreaterThan(baseTagIndex);
        expect(importMapIndex).toBeGreaterThan(metaCharsetMatch.index);
        expect(importMapIndex).toBeGreaterThan(criticalStyleIndex);
        expect(importMapIndex).toBeGreaterThan(stylePreloadIndex);
        expect(importMapIndex).toBeLessThan(firstModulePreloadIndex);
        expect(importMapIndex).toBeLessThan(firstModuleScriptIndex);

        expect(rewritten).toContain(`<link rel="modulepreload" href="${manifest.importMap.imports['/script.js']}">`);
        expect(rewritten).toContain(`<script type="module" src="${manifest.importMap.imports['/script.js']}"></script>`);
        expect(rewritten).toContain(`href="${FRONTEND_ASSET_PREFIX}${manifest.assets['style.css'].output}"`);
        expect(rewritten).toContain(`href="${FRONTEND_ASSET_PREFIX}${manifest.assets['css/solid.min.css'].output}"`);
        expect(rewritten).toContain('href="css/user.css"');
        expect(rewritten).not.toContain('/frontend-assets/css/user');

        // Attribute rewriting must not interpolate $ replacement patterns or choke on nested quotes.
        const specialContent = 'body{color:red}';
        const specialHash = crypto.createHash('sha256').update(specialContent).digest('hex').slice(0, 12);
        const specialOutput = `style-$&$1-${specialHash}.css`;
        const specialDist = createDistFixture({
            ...manifest,
            assets: {
                'style.css': { hash: specialHash, output: specialOutput, bytes: specialContent.length },
            },
        }, { [specialOutput]: specialContent });
        const specialHtml = '<head><base href="/"><meta charset="utf-8"><link rel="stylesheet" href="style.css?v=a\'b"></head>';
        const rewrittenSpecial = rewriteFrontendHtml(specialHtml, { enabled: true, distRoot: specialDist });
        expect(rewrittenSpecial).toContain(`href="/frontend-assets/${specialOutput}"`);

        // The standard manifest must hit the RAM cache for index.html.
        clearFrontendManifestCache();
        const cachedFirst = rewriteFrontendHtml(rawHtml, { enabled: true, distRoot: tmpDistDir });
        const statsBefore = getFrontendHtmlCacheStats();
        const rewrittenAgain = rewriteFrontendHtml(rawHtml, { enabled: true, distRoot: tmpDistDir });
        const statsAfter = getFrontendHtmlCacheStats();

        expect(cachedFirst).toBe(rewritten);
        expect(rewrittenAgain).toBe(rewritten);
        expect(statsAfter.hits).toBe(statsBefore.hits + 1);
        expect(statsAfter.misses).toBe(statsBefore.misses);
    });

    test('(c) live ESM singleton identity holds when a mock 3rd-party extension imports ../../../../script.js and ../../../extensions.js', async () => {
        const scriptHashedUrl = new URL(manifest.importMap.imports['/script.js'], `${ORIGIN}/`).href;
        const extensionsHashedUrl = new URL(manifest.importMap.imports['/scripts/extensions.js'], `${ORIGIN}/`).href;
        const tabsHashedUrl = new URL(manifest.importMap.imports['/scripts/sillybunny-tabs.js'], `${ORIGIN}/`).href;
        const serverToolsHashedUrl = new URL(manifest.importMap.imports['/scripts/sillybunny-server-tools.js'], `${ORIGIN}/`).href;
        const thirdPartyExtUrl = `${ORIGIN}/scripts/extensions/third-party/mock-ext/index.js`;

        // Verify exact spec URL resolution for core modules, import.meta.url deferred loads, and 3rd-party extensions.
        expect(resolveWithImportMap('../../../../script.js', thirdPartyExtUrl, manifest.importMap)).toBe(scriptHashedUrl);
        expect(resolveWithImportMap('../../../extensions.js', thirdPartyExtUrl, manifest.importMap)).toBe(extensionsHashedUrl);
        expect(resolveWithImportMap('../script.js', extensionsHashedUrl, manifest.importMap)).toBe(scriptHashedUrl);
        expect(resolveWithImportMap('../script.js', tabsHashedUrl, manifest.importMap)).toBe(scriptHashedUrl);
        expect(resolveWithImportMap(new URL('./sillybunny-server-tools.js', tabsHashedUrl).href, tabsHashedUrl, manifest.importMap)).toBe(serverToolsHashedUrl);

        // Execute real ES modules in vm.SourceTextModule linked strictly via manifest.importMap.
        const evalCounts = new Map();
        const context = vm.createContext({
            recordEval: (id) => evalCounts.set(id, (evalCounts.get(id) ?? 0) + 1),
        });

        const virtualSources = new Map([
            [scriptHashedUrl, `
                recordEval('script.js');
                export let chat = ['boot'];
                export let this_chid = 0;
                export function pushMessage(msg) { chat.push(msg); }
                export function setCharacter(id) { this_chid = id; }
            `],
            [extensionsHashedUrl, `
                recordEval('extensions.js');
                import { chat, setCharacter } from '../script.js';
                export const extension_settings = { loadedByCore: true };
                export function getCoreChat() { return chat; }
                export function selectCoreChar(id) { setCharacter(id); }
            `],
            [thirdPartyExtUrl, `
                recordEval('mock-ext');
                import { chat, this_chid, pushMessage } from '../../../../script.js';
                import { extension_settings, getCoreChat, selectCoreChar } from '../../../extensions.js';
                pushMessage('from-3p-ext');
                extension_settings.fromThirdParty = true;
                selectCoreChar(7);
                export const observed = {
                    chatRef: chat,
                    coreChatRef: getCoreChat(),
                    liveChid: () => this_chid,
                    settingsRef: extension_settings,
                };
            `],
        ]);

        const moduleRegistry = new Map();
        async function loadModule(url) {
            if (moduleRegistry.has(url)) {
                return moduleRegistry.get(url);
            }
            const source = virtualSources.get(url);
            if (!source) {
                throw new Error(`Unexpected unmapped module URL: ${url}`);
            }
            const mod = new vm.SourceTextModule(source, { identifier: url, context });
            moduleRegistry.set(url, mod);
            await mod.link(async (specifier, referencingModule) => {
                const resolved = resolveWithImportMap(specifier, referencingModule.identifier, manifest.importMap);
                return loadModule(resolved);
            });
            await mod.evaluate();
            return mod;
        }

        const coreScript = await loadModule(scriptHashedUrl);
        const coreExtensions = await loadModule(extensionsHashedUrl);
        const thirdPartyExt = await loadModule(thirdPartyExtUrl);

        expect(evalCounts.get('script.js')).toBe(1);
        expect(evalCounts.get('extensions.js')).toBe(1);
        expect(evalCounts.get('mock-ext')).toBe(1);

        expect(thirdPartyExt.namespace.observed.chatRef).toBe(coreScript.namespace.chat);
        expect(thirdPartyExt.namespace.observed.coreChatRef).toBe(coreScript.namespace.chat);
        expect(thirdPartyExt.namespace.observed.settingsRef).toBe(coreExtensions.namespace.extension_settings);
        expect(coreScript.namespace.chat).toEqual(['boot', 'from-3p-ext']);
        expect(coreExtensions.namespace.extension_settings.fromThirdParty).toBe(true);
        expect(thirdPartyExt.namespace.observed.liveChid()).toBe(7);
        expect(coreScript.namespace.this_chid).toBe(7);
    });

    test('(d) falls back to raw public/ on inputsHash mismatch or SB_DEV=1', () => {
        const sampleHtml = fs.readFileSync(indexHtmlPath, 'utf8');

        // 1. Stale inputsHash mismatch must reject manifest and return raw HTML untouched.
        const staleDist = createDistFixture({
            ...manifest,
            inputsHash: '0'.repeat(64),
        });

        expect(loadFrontendManifest({ distRoot: staleDist })).toBeNull();
        expect(shouldServeFrontendAssets({ distRoot: staleDist })).toBe(false);
        expect(rewriteFrontendHtml(sampleHtml, { enabled: true, distRoot: staleDist })).toBe(sampleHtml);

        // 2. Fresh manifest enables frontend serving; SB_DEV=1 overrides it back to raw public/.
        setSbDev(undefined);
        expect(loadFrontendManifest({ distRoot: tmpDistDir })).not.toBeNull();
        expect(shouldServeFrontendAssets({ distRoot: tmpDistDir })).toBe(true);

        setSbDev('1');
        expect(shouldServeFrontendAssets({ distRoot: tmpDistDir })).toBe(false);
        expect(rewriteFrontendHtml(sampleHtml, { enabled: true, distRoot: tmpDistDir })).toBe(sampleHtml);

        // 3. computeFrontendInputsHash ignores .DS_Store/Thumbs.db, normalizes CRLF across tracked text files,
        // and invalidates when package.json or scripts/build-frontend-assets.js changes.
        const hashFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-hash-fixture-'));
        try {
            const fixturePublic = path.join(hashFixture, 'public');
            fs.mkdirSync(path.join(fixturePublic, 'nested'), { recursive: true });
            fs.mkdirSync(path.join(hashFixture, 'scripts'), { recursive: true });
            fs.writeFileSync(path.join(hashFixture, 'webpack.config.js'), 'export default {};\n', 'utf8');
            fs.writeFileSync(path.join(hashFixture, 'package.json'), '{"version":"1.0.0"}\n', 'utf8');
            fs.writeFileSync(path.join(hashFixture, 'scripts', 'build-frontend-assets.js'), '// builder v1\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'global.d.ts'), 'declare const x: number;\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'style.less'), '.a { color: red; }\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'fix.patch'), '--- a\n+++ b\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'tool.LICENSE'), 'MIT\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'nested', 'LICENSE'), 'Apache-2.0\n', 'utf8');

            const lfHash = computeFrontendInputsHash({ repoRoot: hashFixture, publicRoot: fixturePublic });

            // Adding OS junk files must not change inputsHash.
            fs.writeFileSync(path.join(fixturePublic, '.DS_Store'), 'junk', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'nested', 'Thumbs.db'), 'junk', 'utf8');
            expect(computeFrontendInputsHash({ repoRoot: hashFixture, publicRoot: fixturePublic })).toBe(lfHash);

            // Converting tracked text files (.ts, .less, .patch, .license, LICENSE) to CRLF must keep the same hash.
            fs.writeFileSync(path.join(fixturePublic, 'global.d.ts'), 'declare const x: number;\r\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'style.less'), '.a { color: red; }\r\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'fix.patch'), '--- a\r\n+++ b\r\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'tool.LICENSE'), 'MIT\r\n', 'utf8');
            fs.writeFileSync(path.join(fixturePublic, 'nested', 'LICENSE'), 'Apache-2.0\r\n', 'utf8');
            expect(computeFrontendInputsHash({ repoRoot: hashFixture, publicRoot: fixturePublic })).toBe(lfHash);

            // Editing package.json or scripts/build-frontend-assets.js must invalidate inputsHash.
            fs.writeFileSync(path.join(hashFixture, 'package.json'), '{"version":"1.0.1"}\n', 'utf8');
            const afterPkgHash = computeFrontendInputsHash({ repoRoot: hashFixture, publicRoot: fixturePublic });
            expect(afterPkgHash).not.toBe(lfHash);

            fs.writeFileSync(path.join(hashFixture, 'scripts', 'build-frontend-assets.js'), '// builder v2\n', 'utf8');
            const afterBuilderHash = computeFrontendInputsHash({ repoRoot: hashFixture, publicRoot: fixturePublic });
            expect(afterBuilderHash).not.toBe(afterPkgHash);
        } finally {
            fs.rmSync(hashFixture, { recursive: true, force: true });
        }
    });

    test('(e) flattened style.css has 0 local @imports, valid rewritten url(...)s, font-display: swap in bundled CSS, preserves @media & calc(), and excludes /css/user.css', () => {
        const styleBundle = manifest.cssBundles['style.css'];
        expect(styleBundle).toBeDefined();
        expect(styleBundle.inlinedImports.length).toBeGreaterThanOrEqual(19);
        expect(styleBundle.inlinedImports).toContain('css/popup.css');
        expect(styleBundle.inlinedImports).toContain('lib/dialog-polyfill.css');
        expect(styleBundle.inlinedImports).toContain('css/popup-safari-fix.css');
        expect(styleBundle.inlinedImports).not.toContain('css/user.css');

        const flattenedStyleCss = fs.readFileSync(path.join(tmpDistDir, styleBundle.output), 'utf8');
        expect(flattenedStyleCss).not.toMatch(/@import\b/i);
        expect(flattenedStyleCss).not.toContain('user.css');
        expect(flattenedStyleCss).toContain('.poly_dialog');
        expect(flattenedStyleCss).toContain('calc(var(--topBarIconSize) + var(--topBarBlockPadding))');

        const urlMatches = [...flattenedStyleCss.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi)]
            .map(match => match[1] ?? match[2] ?? match[3] ?? '');
        expect(urlMatches.length).toBeGreaterThan(0);

        for (const url of urlMatches) {
            if (url.startsWith('data:') || /^https?:/i.test(url)) {
                continue;
            }
            expect(url.startsWith(FRONTEND_ASSET_PREFIX)).toBe(true);
            const distFile = path.join(tmpDistDir, url.slice(FRONTEND_ASSET_PREFIX.length).split('#')[0]);
            expect(fs.existsSync(distFile)).toBe(true);
        }

        // Bundled icon font sheets must rewrite font-display: block -> swap and reference hashed woff2 assets.
        for (const iconSheet of ['css/solid.min.css', 'css/brands.min.css']) {
            const builtCss = fs.readFileSync(path.join(tmpDistDir, manifest.assets[iconSheet].output), 'utf8');
            expect(builtCss).not.toMatch(/font-display\s*:\s*block\b/i);
            expect(builtCss).toMatch(/font-display\s*:\s*swap\b/i);
            expect(builtCss).toContain(`${FRONTEND_ASSET_PREFIX}webfonts/`);
        }

        // minifyCss must never strip descendant-combinator whitespace before : / :: or corrupt space-only custom props.
        expect(minifyCss('.last_swipe :is(.swipes-counter, .swipe_right) { display: none; }'))
            .toBe('.last_swipe :is(.swipes-counter,.swipe_right){display:none}');
        expect(minifyCss('.mes_text :where(p, li) { color: red; }'))
            .toBe('.mes_text :where(p,li){color:red}');
        expect(minifyCss('.foo ::before { content: ""; }'))
            .toBe('.foo ::before{content:""}');
        expect(minifyCss(':root { --x: ; --y: 1px; }'))
            .toBe(':root{--x: ;--y:1px}');

        // Verify 0 corrupted descendant pseudo-selectors across every built CSS asset in dist/frontend/.
        expect(flattenedStyleCss).toContain('.last_swipe :is(.swipes-counter,.swipe_right)');
        expect(flattenedStyleCss).toContain('.mes_text :where(p,li,blockquote,q,span)');
        const descendantPseudoRe = /([a-zA-Z0-9_\])*])\s+(::?(?:is|where|not|has|hover|focus|focus-visible|focus-within|active|checked|disabled|enabled|first-child|last-child|nth-child|nth-of-type|empty|root|before|after|placeholder|selection|backdrop|scope|-webkit-|-moz-))/gi;
        const corruptedCssFiles = [];
        for (const [sourcePath, entry] of Object.entries(manifest.assets)) {
            if (!sourcePath.endsWith('.css')) {
                continue;
            }
            const rawFlattened = flattenCssFile(sourcePath, { publicRoot, assets: manifest.assets }).css;
            const builtCss = fs.readFileSync(path.join(tmpDistDir, entry.output), 'utf8');
            const sourceCount = [...rawFlattened.matchAll(descendantPseudoRe)].length;
            const builtCount = [...builtCss.matchAll(descendantPseudoRe)].length;
            if (builtCount < sourceCount) {
                corruptedCssFiles.push(`${sourcePath} (expected >=${sourceCount}, got ${builtCount})`);
            }
        }
        expect(corruptedCssFiles).toEqual([]);

        // Synthetic @charset + @media + nested relative url() + hoisted /css/user.css exclusion check.
        const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-css-fixture-'));
        try {
            fs.mkdirSync(path.join(fixtureRoot, 'nested'), { recursive: true });
            fs.writeFileSync(path.join(fixtureRoot, 'nested', 'mobile.css'), '.m :is(.a, .b) { background: url("../img/pic.png"); font-display: block; }\n', 'utf8');
            fs.writeFileSync(
                path.join(fixtureRoot, 'entry.css'),
                '@charset "UTF-8";\n@import url("./nested/mobile.css") screen and (max-width: 768px);\n@import url("/css/user.css");\n.x { width: calc(10px + 20px); }\n',
                'utf8',
            );

            const flattened = flattenCssFile('entry.css', {
                publicRoot: fixtureRoot,
                assets: { 'img/pic.png': { output: 'img/pic-abcdef123456.png' } },
            });
            const minified = minifyCss(flattened.css);

            expect(flattened.inlinedImports).toEqual(['nested/mobile.css']);
            expect(minified).toContain('@media screen and (max-width:768px){.m :is(.a,.b){background:url("/frontend-assets/img/pic-abcdef123456.png");font-display:swap}}');
            expect(minified).toContain('@import url("/css/user.css");');
            // Un-inlined @import must be hoisted after @charset and BEFORE any @media or style rules to remain valid CSS.
            const charsetIdx = minified.indexOf('@charset "UTF-8";');
            const userImportIdx = minified.indexOf('@import url("/css/user.css");');
            const mediaIdx = minified.indexOf('@media screen');
            expect(charsetIdx).toBe(0);
            expect(userImportIdx).toBeGreaterThan(charsetIdx);
            expect(userImportIdx).toBeLessThan(mediaIdx);
            expect(minified).toContain('calc(10px + 20px)');
        } finally {
            fs.rmSync(fixtureRoot, { recursive: true, force: true });
        }
    });

    test('(f) built lib.js keeps the full highlight.js languages and moment locales, and preserves all exports & shims', async () => {
        const libEntry = manifest.assets['lib.js'];
        expect(libEntry).toBeDefined();

        const webpackSource = fs.readFileSync(webpackConfigPath, 'utf8');
        // A cache signature from the base or from the slim-bundle build must not come back, or that cached bundle would be reused.
        for (const retiredSignature of ['chevrotain-esm-alias-v1', 'bun-no-minify-v1', 'slim-hljs-moment-ui-locales-v3', 'bun-premin-vendors-v3']) {
            expect(webpackSource).not.toContain(retiredSignature);
        }

        const builtLibPath = path.join(tmpDistDir, libEntry.output);
        const builtLibSource = fs.readFileSync(builtLibPath, 'utf8');

        // The Node build is minified by Webpack whichever minimizer package the config names: a minified bundle has very long lines.
        expect(builtLibSource.length / builtLibSource.split('\n').length).toBeGreaterThan(10000);

        const mockWindow = {
            document: {
                createElement: () => ({ href: '', setAttribute() {}, appendChild() {} }),
                getElementsByTagName: () => [null],
                documentElement: {},
            },
            navigator: { userAgent: 'Mozilla/5.0' },
            location: { href: `${ORIGIN}/`, origin: ORIGIN, protocol: 'http:' },
            console,
            setTimeout,
            clearTimeout,
            TextEncoder,
            TextDecoder,
            URL,
            URLSearchParams,
        };
        mockWindow.window = mockWindow;
        mockWindow.self = mockWindow;
        mockWindow.globalThis = mockWindow;

        const libContext = vm.createContext(mockWindow);
        const libVmModule = new vm.SourceTextModule(builtLibSource, {
            identifier: `${ORIGIN}${FRONTEND_ASSET_PREFIX}${libEntry.output}`,
            context: libContext,
        });
        await libVmModule.link(() => {
            throw new Error('Compiled lib.js must be self-contained with zero external module imports.');
        });
        await libVmModule.evaluate();
        const libModule = libVmModule.namespace;

        const nonNamespaceExportNames = [
            'lodash', 'Fuse', 'DOMPurify', 'hljs', 'localforage', 'Handlebars',
            'css', 'Bowser', 'DiffMatchPatch', 'Readability', 'isProbablyReaderable',
            'SVGInject', 'showdown', 'markdownit', 'markdownItEmoji', 'markdownItCjkFriendly',
            'moment', 'seedrandom', 'droll', 'morphdom', 'slideToggle',
            'chalk', 'yaml', 'gzipSync', 'gzip', 'sha256',
        ];
        const namespaceExportNames = ['Popper', 'chevrotain'];
        const expectSameNamespace = (actual, expected) => {
            const actualKeys = Object.keys(actual).sort();
            const expectedKeys = Object.keys(expected).sort();
            expect(actualKeys.length).toBeGreaterThan(0);
            expect(actualKeys).toEqual(expectedKeys);
            for (const key of expectedKeys) {
                expect(actual[key]).toBe(expected[key]);
            }
        };

        for (const name of nonNamespaceExportNames) {
            expect(libModule[name]).toBeDefined();
            expect(libModule.default[name]).toBe(libModule[name]);
        }
        for (const name of namespaceExportNames) {
            expect(libModule[name]).toBeDefined();
            expectSameNamespace(libModule.default[name], libModule[name]);
        }
        expect(typeof libModule.initLibraryShims).toBe('function');

        // Verify window.* compatibility shims.
        libModule.initLibraryShims();
        expect(mockWindow.Fuse).toBe(libModule.Fuse);
        expect(mockWindow.DOMPurify).toBe(libModule.DOMPurify);
        expect(mockWindow.hljs).toBe(libModule.hljs);
        expect(mockWindow.localforage).toBe(libModule.localforage);
        expect(mockWindow.Handlebars).toBe(libModule.Handlebars);
        expect(mockWindow.diff_match_patch).toBe(libModule.DiffMatchPatch);
        expect(mockWindow.SVGInject).toBe(libModule.SVGInject);
        expect(mockWindow.showdown).toBe(libModule.showdown);
        expect(mockWindow.moment).toBe(libModule.moment);
        expectSameNamespace(mockWindow.Popper, libModule.Popper);
        expect(mockWindow.droll).toBe(libModule.droll);

        // highlight.js must keep every language of the installed package, with the same API surface as the package itself.
        const { hljs, moment } = libModule;
        expect(hljs.listLanguages().sort()).toEqual(fullHljs.listLanguages().sort());
        expect(Object.keys(hljs).sort()).toEqual(Object.keys(fullHljs).sort());

        for (const languageName of fullHljs.listLanguages()) {
            expect(hljs.getLanguage(languageName)).toBeTruthy();
            for (const alias of fullHljs.getLanguage(languageName).aliases ?? []) {
                expect(hljs.getLanguage(alias)).toBeTruthy();
            }
        }

        for (const [languageName, sample] of [
            ['haskell', 'main :: IO ()\nmain = print (1 < 2)'],
            ['latex', '\\begin{document}\n\\section{Intro} $x < y$\n\\end{document}'],
            ['perl', 'use strict;\nmy $x = 1;\nprint "$x\\n";'],
            ['r', 'x <- c(1, 2, 3)\nmean(x)'],
        ]) {
            const highlighted = hljs.highlight(sample, { language: languageName });
            expect(highlighted.language).toBe(languageName);
            expect(highlighted.value).toContain('<span class="hljs-');
        }

        // An unknown language keeps throwing as in upstream, so extension code that wraps hljs.highlight() in try/catch behaves the same.
        expect(() => hljs.highlight('a < b', { language: 'nonexistent-rare-fence' })).toThrow();

        // Runtime custom language registration (e.g. STscript) still works.
        hljs.registerLanguage('stscript-test', () => ({ keywords: 'echo' }));
        expect(hljs.getLanguage('stscript-test')).toBeTruthy();

        // Every locale file of the installed moment package stays in the bundle, so a browser language outside the UI
        // languages (pl-PL, tr-TR, ...) keeps its localized dates.
        const sampleIso = '2026-01-15T12:00:00Z';
        const momentLocaleDir = path.join(repoRoot, 'node_modules', 'moment', 'locale');
        const momentLocaleCodes = fs.readdirSync(momentLocaleDir)
            .filter(fileName => fileName.endsWith('.js'))
            .map(fileName => fileName.slice(0, -'.js'.length));
        expect(momentLocaleCodes.length).toBeGreaterThan(100);

        for (const code of [...momentLocaleCodes, 'pl-pl', 'tr-tr', 'sv-se', 'cs-cz', 'id-id', 'he-il', 'hi-in', 'ar-ae', 'ja-jp', 'de-de']) {
            const bundled = moment(sampleIso).utc().locale(code);
            const reference = fullMoment(sampleIso).utc().locale(code);
            expect(bundled.locale()).toBe(reference.locale());
            expect(bundled.format('LLLL')).toBe(reference.format('LLLL'));
        }
        expect(moment(sampleIso).locale('pl-pl').locale()).toBe('pl');
        expect(moment(sampleIso).locale('tr-tr').locale()).toBe('tr');
        expect(moment.duration(125000).locale('ja-jp').humanize()).toBe('2分');
    });

    test('(g) --tarball produces a deterministic pure-Node POSIX .tar.gz archive and release.yml attaches it', async () => {
        expect(fs.existsSync(tmpTarballPath)).toBe(true);

        const secondTarballPath = path.join(tmpWorkDir, 'second.tar.gz');
        await createDeterministicTarGz(tmpDistDir, secondTarballPath);

        const firstGz = fs.readFileSync(tmpTarballPath);
        const secondGz = fs.readFileSync(secondTarballPath);
        expect(firstGz.equals(secondGz)).toBe(true);

        const tarBuffer = zlib.gunzipSync(firstGz);
        const entries = parseTarEntryNames(tarBuffer);
        const names = new Set(entries.map(entry => entry.name));

        expect(names.has('dist/frontend/asset-manifest.json')).toBe(true);
        expect(names.has(`dist/frontend/${FRONTEND_INPUTS_STAMP_FILE}`)).toBe(false);
        expect(names.has(`dist/frontend/${manifest.assets['lib.js'].output}`)).toBe(true);
        expect(names.has(`dist/frontend/${manifest.assets['script.js'].output}`)).toBe(true);
        expect(names.has(`dist/frontend/${manifest.assets['style.css'].output}`)).toBe(true);
        expect(fs.existsSync(path.join(tmpDistDir, FRONTEND_INPUTS_STAMP_FILE))).toBe(true);

        const releaseYml = fs.readFileSync(releaseWorkflowPath, 'utf8');
        expect(releaseYml).toContain('SOURCE_DATE_EPOCH="$(git log -1 --format=%ct)" npm run build:frontend -- --require-terser --tarball "$out/sillybunny-frontend-assets.tar.gz"');
    });

    test('(h) defaults performance.frontendBuild.enabled to auto, gates SB_DEV=1, uses stat-stamp fast-path, and bundles core 3P extensions only', () => {
        const defaultConfig = fs.readFileSync(path.join(repoRoot, 'default', 'config.yaml'), 'utf8');
        expect(defaultConfig).toMatch(/frontendBuild:[\s\S]*?enabled:\s*auto/);

        expect(getFrontendAssetsEnabled({ env: {}, enabled: 'auto' })).toBe(true);
        expect(getFrontendAssetsEnabled({ env: {}, enabled: true })).toBe(true);
        expect(getFrontendAssetsEnabled({ env: {}, enabled: false })).toBe(false);
        expect(getFrontendAssetsEnabled({ env: {}, enabled: 'false' })).toBe(false);
        expect(getFrontendAssetsEnabled({ env: { SB_DEV: '1' }, enabled: 'auto' })).toBe(false);
        expect(getFrontendAssetsEnabled({ env: { SB_DEV: '1' }, enabled: true })).toBe(false);

        // Bundled git-tracked 3rd-party extensions are included while .gitkeep and user-installed 3P extensions remain excluded.
        expect(isExcludedFrontendPublicPath('scripts/extensions/third-party')).toBe(false);
        expect(isExcludedFrontendPublicPath('scripts/extensions/third-party/.gitkeep')).toBe(true);
        expect(isExcludedFrontendPublicPath('scripts/extensions/third-party/BunnyPresetTools/content.js')).toBe(false);
        expect(isExcludedFrontendPublicPath('scripts/extensions/third-party/ChatCompletionTabs/index.js')).toBe(false);
        expect(isExcludedFrontendPublicPath('scripts/extensions/third-party/user-custom-ext/index.js')).toBe(true);

        const bundledImports = manifest.importMap?.imports ?? {};
        expect(Object.keys(bundledImports).some(key => key.startsWith('/scripts/extensions/third-party/BunnyPresetTools/'))).toBe(true);
        expect(Object.keys(bundledImports).some(key => key.startsWith('/scripts/extensions/third-party/ChatCompletionTabs/'))).toBe(true);

        // Stat-stamp fast-path validates unchanged trees and invalidates immediately when an input file changes.
        const stampFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-stamp-fixture-'));
        try {
            const fixturePublic = path.join(stampFixtureRoot, 'public');
            const fixtureDist = path.join(stampFixtureRoot, 'dist', 'frontend');
            fs.mkdirSync(path.join(fixturePublic, 'scripts'), { recursive: true });
            fs.mkdirSync(fixtureDist, { recursive: true });
            fs.writeFileSync(path.join(fixturePublic, 'index.html'), '<!doctype html><html><body>hi</body></html>\n');
            fs.writeFileSync(path.join(fixturePublic, 'scripts', 'app.js'), 'export const a = 1;\n');

            const inputsHash = computeFrontendInputsHash({ repoRoot: stampFixtureRoot, publicRoot: fixturePublic });
            const fixtureManifest = { version: FRONTEND_MANIFEST_VERSION, inputsHash, assets: {}, importMap: { imports: {} } };
            expect(writeFrontendInputsStamp(inputsHash, { distRoot: fixtureDist, repoRoot: stampFixtureRoot, publicRoot: fixturePublic })).toBe(true);
            expect(fs.existsSync(path.join(fixtureDist, FRONTEND_INPUTS_STAMP_FILE))).toBe(true);

            const initialStamp = computeFrontendStatStamp({ repoRoot: stampFixtureRoot, publicRoot: fixturePublic });
            expect(initialStamp).toMatch(/^[0-9a-f]{64}$/);
            expect(isManifestFresh(fixtureManifest, { distRoot: fixtureDist, repoRoot: stampFixtureRoot, publicRoot: fixturePublic })).toBe(true);

            // Mutating a tracked public file invalidates both stat stamp and manifest freshness immediately.
            fs.writeFileSync(path.join(fixturePublic, 'scripts', 'app.js'), 'export const a = 2222;\n');
            clearFrontendManifestCache();
            expect(computeFrontendStatStamp({ repoRoot: stampFixtureRoot, publicRoot: fixturePublic })).not.toBe(initialStamp);
            expect(isManifestFresh(fixtureManifest, { distRoot: fixtureDist, repoRoot: stampFixtureRoot, publicRoot: fixturePublic })).toBe(false);
        } finally {
            fs.rmSync(stampFixtureRoot, { recursive: true, force: true });
        }
    });

    test('a manifest without an inputs hash is never fresh, whatever its version', () => {
        for (const version of [undefined, 0, 1, FRONTEND_MANIFEST_VERSION, FRONTEND_MANIFEST_VERSION + 1]) {
            expect(isManifestFresh({ version, assets: {}, importMap: { imports: {} } }, { distRoot: tmpDistDir })).toBe(false);
        }
        expect(isManifestFresh({ version: FRONTEND_MANIFEST_VERSION, inputsHash: '', assets: {} }, { distRoot: tmpDistDir })).toBe(false);
    });

    test('(j) the HTML rewriter matches attribute names exactly and hashes data-sb-href placeholders on purpose', () => {
        setSbDev(undefined);
        const solid = `${FRONTEND_ASSET_PREFIX}${manifest.assets['css/solid.min.css'].output}`;
        const brands = `${FRONTEND_ASSET_PREFIX}${manifest.assets['css/brands.min.css'].output}`;
        const scriptHashed = manifest.importMap.imports['/script.js'];
        // The rewriter adds the import map and its support check to any document, so compare the tags without them.
        const rewrite = html => rewriteFrontendHtml(html, { enabled: true, distRoot: tmpDistDir })
            .replace(/<script>if\(!\(window\.HTMLScriptElement[\s\S]*?<\/script>/, '')
            .replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '')
            .trim();

        // A link with href.
        expect(rewrite('<link rel="stylesheet" href="css/solid.min.css?v=1">'))
            .toBe(`<link rel="stylesheet" href="${solid}">`);

        // A deferred placeholder has data-sb-href and no href: the value is hashed and the source path is kept for the page script.
        expect(rewrite('<link data-sb-deferred-style data-sb-href="css/solid.min.css?v=1" data-sb-media="all">'))
            .toBe(`<link data-sb-deferred-style data-sb-href="${solid}" data-sb-media="all" data-sb-source-href="css/solid.min.css">`);

        // A link with both: each attribute is hashed on its own, whichever comes first, and the source path is the one of href.
        expect(rewrite('<link rel="stylesheet" href="css/solid.min.css" data-sb-deferred-style data-sb-href="css/brands.min.css">'))
            .toBe(`<link rel="stylesheet" href="${solid}" data-sb-deferred-style data-sb-href="${brands}" data-sb-source-href="css/solid.min.css">`);
        expect(rewrite('<link data-sb-deferred-style data-sb-href="css/brands.min.css" rel="stylesheet" href="css/solid.min.css">'))
            .toBe(`<link data-sb-deferred-style data-sb-href="${brands}" rel="stylesheet" href="${solid}" data-sb-source-href="css/solid.min.css">`);

        // Names that merely end in href or src are not those attributes.
        const foreignHref = '<link rel="stylesheet" xlink:href="css/solid.min.css">';
        expect(rewrite(foreignHref)).toBe(foreignHref);
        expect(rewrite('<script type="module" data-src="script.js" src="script.js"></script>'))
            .toBe(`<script type="module" data-src="script.js" src="${scriptHashed}"></script>`);
        const foreignSrc = '<script type="module" data-src="script.js"></script>';
        expect(rewrite(foreignSrc)).toBe(foreignSrc);
    });

    test('(k) an unreadable index.html is reported to the caller instead of becoming an empty page', () => {
        setSbDev(undefined);
        const missingPath = path.join(tmpWorkDir, 'missing-index.html');
        expect(readRewrittenFrontendHtml(missingPath, { enabled: true, distRoot: tmpDistDir })).toBeNull();
        expect(readRewrittenFrontendHtml(missingPath, { enabled: false })).toBeNull();

        const presentPath = path.join(tmpWorkDir, 'present-index.html');
        fs.writeFileSync(presentPath, '<html><head><link rel="stylesheet" href="css/solid.min.css"></head></html>', 'utf8');
        expect(readRewrittenFrontendHtml(presentPath, { enabled: true, distRoot: tmpDistDir })).toContain(manifest.assets['css/solid.min.css'].output);
        expect(readRewrittenFrontendHtml(presentPath, { enabled: false })).toContain('href="css/solid.min.css"');
    });

    test('(l) a lockfile change makes the built frontend stale, because lib.js bundles the installed packages', () => {
        const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-lock-fixture-'));
        try {
            const fixturePublic = path.join(fixtureRoot, 'public');
            fs.mkdirSync(fixturePublic, { recursive: true });
            fs.writeFileSync(path.join(fixturePublic, 'index.html'), '<!doctype html>\n', 'utf8');
            fs.writeFileSync(path.join(fixtureRoot, 'package.json'), '{"version":"1.0.0"}\n', 'utf8');
            fs.writeFileSync(path.join(fixtureRoot, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"node_modules/moment":{"version":"2.30.1"}}}\n', 'utf8');
            fs.writeFileSync(path.join(fixtureRoot, 'bun.lock'), '{\n  "packages": {\n    "moment": ["moment@2.30.1"]\n  }\n}\n', 'utf8');
            const roots = { repoRoot: fixtureRoot, publicRoot: fixturePublic };

            const baselineHash = computeFrontendInputsHash(roots);
            const baselineStamp = computeFrontendStatStamp(roots);

            // The stat stamp sees size and modification time, so the new content differs in length.
            fs.writeFileSync(path.join(fixtureRoot, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"node_modules/moment":{"version":"2.31.0-beta.1"}}}\n', 'utf8');
            const afterNpmLock = computeFrontendInputsHash(roots);
            expect(afterNpmLock).not.toBe(baselineHash);
            expect(computeFrontendStatStamp(roots)).not.toBe(baselineStamp);

            fs.writeFileSync(path.join(fixtureRoot, 'bun.lock'), '{\n  "packages": {\n    "moment": ["moment@2.30.2"]\n  }\n}\n', 'utf8');
            const afterBunLock = computeFrontendInputsHash(roots);
            expect(afterBunLock).not.toBe(afterNpmLock);

            // A Windows checkout with CRLF line endings must still match a build made from LF files.
            fs.writeFileSync(path.join(fixtureRoot, 'bun.lock'), '{\r\n  "packages": {\r\n    "moment": ["moment@2.30.2"]\r\n  }\r\n}\r\n', 'utf8');
            fs.writeFileSync(path.join(fixtureRoot, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"node_modules/moment":{"version":"2.31.0-beta.1"}}}\r\n', 'utf8');
            expect(computeFrontendInputsHash(roots)).toBe(afterBunLock);
        } finally {
            fs.rmSync(fixtureRoot, { recursive: true, force: true });
        }
    });

    test('(m) a browser without import map support is sent to the plain page once, and a supporting browser is left alone', () => {
        setSbDev(undefined);
        const rewritten = rewriteFrontendHtml(fs.readFileSync(indexHtmlPath, 'utf8'), { enabled: true, distRoot: tmpDistDir });

        const checkScripts = [...rewritten.matchAll(/<script>((?:(?!<\/script>)[\s\S])*HTMLScriptElement(?:(?!<\/script>)[\s\S])*)<\/script>/g)];
        expect(checkScripts).toHaveLength(1);
        const checkIndex = checkScripts[0].index;
        expect(checkIndex).toBeLessThan(rewritten.search(/<script\b[^>]*\btype="importmap"[^>]*>/i));
        expect(checkIndex).toBeLessThan(rewritten.search(/<link\b[^>]*\brel="modulepreload"[^>]*>/i));
        expect(checkIndex).toBeLessThan(rewritten.search(/<script\b[^>]*\btype="module"[^>]*>/i));

        // The page runs the check as a classic script in any browser, including ones that predate optional chaining and arrow functions.
        const checkSource = checkScripts[0][1];
        expect(checkSource).not.toMatch(/=>|\?\.|\blet\b|\bconst\b/);

        const runCheck = ({ htmlScriptElement, search = '', pathname = '/', hash = '' }) => {
            const replaced = [];
            const sandbox = {
                location: { search, pathname, hash, replace: url => replaced.push(url) },
            };
            sandbox.window = sandbox;
            if (htmlScriptElement) {
                sandbox.HTMLScriptElement = htmlScriptElement;
            }
            vm.runInContext(checkSource, vm.createContext(sandbox));
            return replaced;
        };

        expect(runCheck({ htmlScriptElement: { supports: type => type === 'importmap' } })).toEqual([]);
        expect(runCheck({})).toEqual(['/?sbRawFrontend=1']);
        expect(runCheck({ htmlScriptElement: {} })).toEqual(['/?sbRawFrontend=1']);
        expect(runCheck({ htmlScriptElement: { supports: () => false } })).toEqual(['/?sbRawFrontend=1']);
        expect(runCheck({ htmlScriptElement: { supports: () => false }, pathname: '/app/', search: '?a=b', hash: '#c' }))
            .toEqual(['/app/?a=b&sbRawFrontend=1#c']);
        // The flag ends the redirect, so a browser that stays unsupported cannot reload in a loop.
        expect(runCheck({ htmlScriptElement: { supports: () => false }, search: '?sbRawFrontend=1' })).toEqual([]);

        expect(isRawFrontendRequested({ query: { sbRawFrontend: '1' } })).toBe(true);
        expect(isRawFrontendRequested({ query: {} })).toBe(false);
        expect(isRawFrontendRequested({ query: { sbRawFrontend: '0' } })).toBe(false);
        expect(isRawFrontendRequested({})).toBe(false);
    });

    test('(n) the CSS flattener keeps @import rules with layer() or supports() as imports and ignores @import inside strings and comments', () => {
        const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-css-import-fixture-'));
        try {
            fs.mkdirSync(path.join(fixtureRoot, 'css'), { recursive: true });
            for (const name of ['base', 'grid', 'anon', 'combined', 'plain']) {
                fs.writeFileSync(path.join(fixtureRoot, 'css', `${name}.css`), `.${name} { color: red; }\n`, 'utf8');
            }

            fs.writeFileSync(path.join(fixtureRoot, 'layered.css'), [
                '@import url("./css/base.css") layer(base);',
                '@import "./css/grid.css" supports(display: grid) screen and (min-width: 600px);',
                '@import url(./css/anon.css) layer;',
                '@import url("./css/combined.css") layer(x) supports(display: flex) (min-width: 10px);',
                '@import url("./css/plain.css") screen and (min-width: 600px);',
                '.after { color: blue; }',
                '',
            ].join('\n'), 'utf8');

            const layered = flattenCssFile('layered.css', { publicRoot: fixtureRoot });
            expect(layered.inlinedImports).toEqual(['css/plain.css']);
            expect(layered.css).not.toMatch(/@media\s+(?:layer|supports)/i);
            expect(layered.css).toContain('@import url("/css/base.css") layer(base);');
            expect(layered.css).toContain('@import url("/css/grid.css") supports(display: grid) screen and (min-width: 600px);');
            expect(layered.css).toContain('@import url("/css/anon.css") layer;');
            expect(layered.css).toContain('@import url("/css/combined.css") layer(x) supports(display: flex) (min-width: 10px);');
            // A plain media query is still inlined as @media, and every kept @import stays ahead of the rules.
            expect(layered.css).toMatch(/@media screen and \(min-width: 600px\) \{\s*\.plain \{ color: red; \}\s*\}/);
            expect(layered.css.lastIndexOf('@import')).toBeLessThan(layered.css.indexOf('@media'));
            expect(layered.css.lastIndexOf('@import')).toBeLessThan(layered.css.indexOf('.after'));

            fs.writeFileSync(path.join(fixtureRoot, 'strings.css'), [
                '.a::after { content: "@import \'nope.css\';"; }',
                '.b::after { content: \'@import "nope2.css";\'; }',
                '.c::after { content: "\\"@import \'nope3.css\';"; }',
                '/* @import url("css/base.css"); */',
                '@import url("./css/plain.css");',
                '',
            ].join('\n'), 'utf8');

            const strings = flattenCssFile('strings.css', { publicRoot: fixtureRoot });
            expect(strings.inlinedImports).toEqual(['css/plain.css']);
            expect(strings.css).toContain('.a::after { content: "@import \'nope.css\';"; }');
            expect(strings.css).toContain('.b::after { content: \'@import "nope2.css";\'; }');
            expect(strings.css).toContain('.c::after { content: "\\"@import \'nope3.css\';"; }');
            expect(strings.css).not.toContain('@import url("/nope');
            expect(strings.css).not.toContain('base.css');
            expect(strings.css).toContain('.plain { color: red; }');
        } finally {
            fs.rmSync(fixtureRoot, { recursive: true, force: true });
        }
    });

    /**
     * Creates a dist directory whose two hashed files match the hash in their names and whose manifest is fresh for this checkout.
     * @param {object} [contents] Bytes of the two files; a file must be at least 2048 bytes for the compressed static cache to keep it
     * @param {string} [contents.scriptContent]
     * @param {string} [contents.styleContent]
     * @returns {{ distDir: string, scriptOutput: string, scriptContent: string, styleOutput: string, styleContent: string }}
     */
    function createVerifiableDist({ scriptContent = 'export const answer = 42;\n', styleContent = 'body{color:red}' } = {}) {
        const sha12 = content => crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
        const scriptOutput = `scripts/answer-${sha12(scriptContent)}.js`;
        const styleOutput = `style-${sha12(styleContent)}.css`;
        const distDir = createDistFixture({
            version: FRONTEND_MANIFEST_VERSION,
            inputsHash: manifest.inputsHash,
            importMap: { imports: { '/scripts/answer.js': `${FRONTEND_ASSET_PREFIX}${scriptOutput}` } },
            assets: {
                'scripts/answer.js': { hash: sha12(scriptContent), output: scriptOutput, bytes: scriptContent.length },
                'style.css': { hash: sha12(styleContent), output: styleOutput, bytes: styleContent.length },
            },
        }, { [scriptOutput]: scriptContent, [styleOutput]: styleContent });
        return { distDir, scriptOutput, scriptContent, styleOutput, styleContent };
    }

    test('(o) a build with a file that does not match the hash in its name is not trusted, and serving falls back to raw public/', () => {
        setSbDev(undefined);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const { distDir, scriptOutput, scriptContent, styleOutput, styleContent } = createVerifiableDist();
            const sampleHtml = '<head><link rel="stylesheet" href="style.css"></head>';

            expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();
            expect(shouldServeFrontendAssets({ distRoot: distDir })).toBe(true);
            expect(rewriteFrontendHtml(sampleHtml, { enabled: true, distRoot: distDir })).toContain(styleOutput);

            // Same name, other bytes (and another length, so that a size check alone would also notice).
            fs.writeFileSync(path.join(distDir, scriptOutput), `${scriptContent}export const extra = 1;\n`, 'utf8');
            clearFrontendManifestCache();
            expect(loadFrontendManifest({ distRoot: distDir })).toBeNull();
            expect(shouldServeFrontendAssets({ distRoot: distDir })).toBe(false);
            expect(rewriteFrontendHtml(sampleHtml, { enabled: true, distRoot: distDir })).toBe(sampleHtml);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(scriptOutput));

            // Same length, other bytes.
            fs.writeFileSync(path.join(distDir, scriptOutput), scriptContent.replace('42', '43'), 'utf8');
            clearFrontendManifestCache();
            expect(loadFrontendManifest({ distRoot: distDir })).toBeNull();

            // The original bytes restore trust.
            fs.writeFileSync(path.join(distDir, scriptOutput), scriptContent, 'utf8');
            clearFrontendManifestCache();
            expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();

            // A file that the manifest lists but that is missing (a partial copy of the build) is not trusted either.
            fs.rmSync(path.join(distDir, styleOutput));
            clearFrontendManifestCache();
            expect(loadFrontendManifest({ distRoot: distDir })).toBeNull();
            fs.writeFileSync(path.join(distDir, styleOutput), styleContent, 'utf8');
            clearFrontendManifestCache();
            expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();
        } finally {
            warn.mockRestore();
        }
    });

    test('(p) the immutable route refuses a hashed file that does not match its name and distrusts the build', async () => {
        setSbDev(undefined);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const { distDir, scriptOutput, scriptContent } = createVerifiableDist();
        const app = express();
        app.use(FRONTEND_ASSET_PREFIX, getFrontendAssetMiddleware({ distRoot: distDir }).immutableAssets);
        const server = http.createServer(app);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        // Reads each body to its end. A file larger than one read chunk is still being written when its headers
        // arrive, and a response that nobody reads keeps the client's socket busy.
        const get = async (requestPath) => {
            const response = await fetch(`${baseUrl}${FRONTEND_ASSET_PREFIX}${requestPath}`);
            return {
                status: response.status,
                cacheControl: response.headers.get('cache-control'),
                bytes: Buffer.from(await response.arrayBuffer()),
            };
        };

        try {
            expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();

            const intact = await get(scriptOutput);
            expect(intact.status).toBe(200);
            expect(intact.cacheControl).toMatch(/\bimmutable\b/);
            expect(intact.bytes.toString('utf8')).toBe(scriptContent);

            // Damage the file after the manifest was trusted: the request must not receive an immutable copy.
            fs.writeFileSync(path.join(distDir, scriptOutput), `${scriptContent}throw new Error('forged');\n`, 'utf8');
            const damaged = await get(scriptOutput);
            expect(damaged.status).toBe(404);
            expect(damaged.cacheControl ?? '').not.toMatch(/immutable/);
            expect(damaged.bytes.toString('utf8')).not.toContain('forged');

            // The next page request must get the plain page, so the manifest is distrusted without a restart.
            expect(loadFrontendManifest({ distRoot: distDir })).toBeNull();
            expect(shouldServeFrontendAssets({ distRoot: distDir })).toBe(false);

            // Missing and malformed hashed names still end in 404 and never reach public/.
            expect((await get('scripts/answer-000000000000.js')).status).toBe(404);
            expect((await get('..%2f..%2fpackage-abcdef123456.json')).status).toBe(404);
            expect((await get('%00-abcdef123456.js')).status).toBe(404);

            // Unhashed lookups keep their fallback to public/ and stay revalidating.
            const unhashed = await get('scripts/utils.js');
            expect(unhashed.status).toBe(200);
            expect(unhashed.cacheControl).toBe('no-cache');
            expect(unhashed.bytes.equals(fs.readFileSync(path.join(publicRoot, 'scripts', 'utils.js')))).toBe(true);
        } finally {
            // close() waits for every open connection, and the client's kept-alive socket would hold it until the
            // server's own keep-alive timeout, which is longer than the test timeout. This also covers an assertion
            // that fails while a response is still in flight.
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
            warn.mockRestore();
        }
    });

    describe('the compressed static cache in front of the dist routes', () => {
        // Larger than the 2048 bytes below which the compressed static cache keeps nothing.
        const LARGE_SCRIPT = 'export const answer = 42;\n'.repeat(400);
        const LARGE_STYLE = 'body { background: #111; color: #eee; }\n'.repeat(120);

        /** Reads the whole body, so that no response keeps a kept-alive socket busy. */
        function getRaw(port, requestPath, headers = {}) {
            return new Promise((resolve, reject) => {
                const request = http.get({ host: '127.0.0.1', port, path: requestPath, headers });
                request.setTimeout(3000, () => request.destroy(new Error(`Timeout: ${requestPath}`)));
                request.once('error', reject);
                request.once('response', async (response) => {
                    try {
                        const chunks = [];
                        for await (const chunk of response) {
                            chunks.push(chunk);
                        }
                        resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) });
                    } catch (error) {
                        reject(error);
                    }
                });
            });
        }

        /** Runs `run(port)` against `app` and closes the server, kept-alive sockets included, whatever the outcome. */
        async function withServer(app, run) {
            const server = http.createServer(app);
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            try {
                return await run(server.address().port);
            } finally {
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        }

        /** The mount of `/frontend-assets/` in src/server-main.js: the compressed static cache first, then the immutable route. */
        function mountImmutableAssets(distDir, cache) {
            const assets = getFrontendAssetMiddleware({ distRoot: distDir });
            const app = express();
            app.use(FRONTEND_ASSET_PREFIX, createCompressedStaticMiddleware(distDir, {
                cache,
                setHeaders: applyFrontendAssetHeaders,
                canServe: assets.canServeImmutable,
                loopbackBypass: false,
            }), assets.immutableAssets);
            return app;
        }

        /** Waits for the background warms that the cache has started, as a client that sends its next request later would. */
        const settleWarms = warm => Promise.all(warm.mock.results.map(({ value }) => value));

        test('(q) a damaged hashed file is refused on every request when the compressed cache sits in front of the immutable route', async () => {
            setSbDev(undefined);
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const { distDir, scriptOutput, scriptContent } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
            const filePath = path.join(distDir, ...scriptOutput.split('/'));
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const warm = jest.spyOn(cache, 'warm');
            const forged = scriptContent.replace('42', '43');
            expect(forged).toHaveLength(scriptContent.length);

            try {
                expect(loadFrontendManifest({ distRoot: distDir })).not.toBeNull();
                fs.writeFileSync(filePath, forged, 'utf8');

                await withServer(mountImmutableAssets(distDir, cache), async (port) => {
                    for (const acceptEncoding of ['gzip', 'br', undefined]) {
                        for (let request = 1; request <= 3; request += 1) {
                            const response = await getRaw(port, `${FRONTEND_ASSET_PREFIX}${scriptOutput}`, acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {});
                            expect({ acceptEncoding, request, status: response.status }).toEqual({ acceptEncoding, request, status: 404 });
                            expect(response.headers['cache-control'] ?? '').not.toMatch(/immutable/);
                            expect(response.headers['content-encoding']).toBeUndefined();
                            expect(response.body.toString('utf8')).not.toContain('= 43');
                            await settleWarms(warm);
                        }
                    }
                });

                expect(warm).not.toHaveBeenCalled();
                expect(cache.stats().entries).toBe(0);
                for (const encoding of ['gzip', 'br']) {
                    expect(cache.get(filePath, fs.statSync(filePath), encoding)).toBeNull();
                }

                // The refusal, the warning and the distrust of the build still come from the route.
                expect(loadFrontendManifest({ distRoot: distDir })).toBeNull();
                expect(warn).toHaveBeenCalledWith(expect.stringContaining(path.basename(scriptOutput)));
            } finally {
                warm.mockRestore();
                warn.mockRestore();
            }
        });

        test('(r) an intact hashed file is still served compressed from the cache, and a cache hit costs one stat and no hashing', async () => {
            setSbDev(undefined);
            const { distDir, scriptOutput, scriptContent } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
            const filePath = path.join(distDir, ...scriptOutput.split('/'));
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const warm = jest.spyOn(cache, 'warm');
            const url = `${FRONTEND_ASSET_PREFIX}${scriptOutput}`;

            await withServer(mountImmutableAssets(distDir, cache), async (port) => {
                const cold = await getRaw(port, url, { 'Accept-Encoding': 'gzip' });
                expect(cold.status).toBe(200);
                expect(cold.headers['content-encoding']).toBeUndefined();
                expect(cold.headers['cache-control']).toMatch(/\bimmutable\b/);
                expect(cold.body.toString('utf8')).toBe(scriptContent);
                await settleWarms(warm);

                const gzipHit = await getRaw(port, url, { 'Accept-Encoding': 'gzip' });
                expect(gzipHit.status).toBe(200);
                expect(gzipHit.headers['content-encoding']).toBe('gzip');
                expect(gzipHit.headers['cache-control']).toMatch(/\bimmutable\b/);
                expect(zlib.gunzipSync(gzipHit.body).toString('utf8')).toBe(scriptContent);
                expect(cache.stats().hits).toBe(1);

                await cache.warm(filePath, fs.statSync(filePath), 'br');
                const brotliHit = await getRaw(port, url, { 'Accept-Encoding': 'br' });
                expect(brotliHit.headers['content-encoding']).toBe('br');
                expect(brotliHit.headers['cache-control']).toMatch(/\bimmutable\b/);
                expect(zlib.brotliDecompressSync(brotliHit.body).toString('utf8')).toBe(scriptContent);

                // A request that the cache answers stats the file once (the cache's own stat, which the guard reuses) and hashes nothing.
                const sha256 = jest.spyOn(crypto, 'createHash');
                const realStatSync = fs.statSync;
                const statTargets = [];
                const stat = jest.spyOn(fs, 'statSync').mockImplementation((...args) => {
                    statTargets.push(String(args[0]));
                    return realStatSync(...args);
                });
                let hashings;
                try {
                    for (let request = 1; request <= 3; request += 1) {
                        const hit = await getRaw(port, url, { 'Accept-Encoding': 'gzip' });
                        expect(hit.headers['content-encoding']).toBe('gzip');
                    }
                    hashings = sha256.mock.calls.filter(([algorithm]) => algorithm === 'sha256').length;
                } finally {
                    sha256.mockRestore();
                    stat.mockRestore();
                }
                expect(hashings).toBe(0);
                expect(statTargets.filter(target => target === filePath)).toHaveLength(3);
            });

            warm.mockRestore();
        });

        test('(s) a hashed file that is damaged after its compressed copy was cached is refused on every later request', async () => {
            const damageKinds = {
                'the same size, a later modification time': (filePath, content) => {
                    fs.writeFileSync(filePath, content.replace('42', '43'), 'utf8');
                    const later = new Date(Date.now() + 10_000);
                    fs.utimesSync(filePath, later, later);
                },
                'another size': (filePath, content) => {
                    fs.writeFileSync(filePath, `${content}throw new Error('forged');\n`, 'utf8');
                },
            };

            for (const [kind, damage] of Object.entries(damageKinds)) {
                setSbDev(undefined);
                const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
                const { distDir, scriptOutput, scriptContent } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
                const filePath = path.join(distDir, ...scriptOutput.split('/'));
                const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
                const warm = jest.spyOn(cache, 'warm');
                const url = `${FRONTEND_ASSET_PREFIX}${scriptOutput}`;

                try {
                    await withServer(mountImmutableAssets(distDir, cache), async (port) => {
                        await getRaw(port, url, { 'Accept-Encoding': 'gzip' });
                        await settleWarms(warm);
                        const cached = await getRaw(port, url, { 'Accept-Encoding': 'gzip' });
                        expect({ kind, encoding: cached.headers['content-encoding'] }).toEqual({ kind, encoding: 'gzip' });

                        const warmsBeforeDamage = warm.mock.calls.length;
                        damage(filePath, scriptContent);
                        for (let request = 1; request <= 3; request += 1) {
                            const response = await getRaw(port, url, { 'Accept-Encoding': 'gzip' });
                            expect({ kind, request, status: response.status }).toEqual({ kind, request, status: 404 });
                            expect(response.headers['cache-control'] ?? '').not.toMatch(/immutable/);
                            expect(response.headers['content-encoding']).toBeUndefined();
                            await settleWarms(warm);
                        }
                        expect(warm.mock.calls.length).toBe(warmsBeforeDamage);
                    });

                    expect(cache.get(filePath, fs.statSync(filePath), 'gzip')).toBeNull();
                    expect(loadFrontendManifest({ distRoot: distDir })).toBeNull();
                } finally {
                    warm.mockRestore();
                    warn.mockRestore();
                }
            }
        });

        test('(t) the compressed cache in front of the public dist mount answers with the headers of the route behind it and adds no immutable claim', async () => {
            setSbDev(undefined);
            const { distDir, styleOutput, styleContent } = createVerifiableDist({ styleContent: LARGE_STYLE });
            const assets = getFrontendAssetMiddleware({ distRoot: distDir });
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const warm = jest.spyOn(cache, 'warm');
            const app = express();
            app.use(createCompressedStaticMiddleware(distDir, { cache, setHeaders: setPublicAssetHeaders, loopbackBypass: false }), assets.publicAssets);

            await withServer(app, async (port) => {
                const cold = await getRaw(port, `/${styleOutput}`, { 'Accept-Encoding': 'gzip' });
                expect(cold.status).toBe(200);
                expect(cold.headers['content-encoding']).toBeUndefined();
                expect(cold.headers['cache-control']).toBe('no-cache');
                await settleWarms(warm);

                const hit = await getRaw(port, `/${styleOutput}`, { 'Accept-Encoding': 'gzip' });
                expect(hit.headers['content-encoding']).toBe('gzip');
                expect(hit.headers['cache-control']).toBe(cold.headers['cache-control']);
                expect(zlib.gunzipSync(hit.body).toString('utf8')).toBe(styleContent);
            });

            warm.mockRestore();
        });

        /** The four static mounts of src/server-main.js in its order, over `distDir` and the repository's `public/`. */
        function mountProductionStatics(distDir, cache, { downstream } = {}) {
            const assets = getFrontendAssetMiddleware({ distRoot: distDir });
            const compressedPublicDist = createCompressedStaticMiddleware(distDir, { cache, setHeaders: setPublicAssetHeaders, loopbackBypass: false });
            const app = express();
            app.use(FRONTEND_ASSET_PREFIX, createCompressedStaticMiddleware(distDir, {
                cache,
                setHeaders: applyFrontendAssetHeaders,
                canServe: assets.canServeImmutable,
                loopbackBypass: false,
            }), assets.immutableAssets);
            app.use((request, response, next) => compressedPublicDist(request, response, error => (error ? next(error) : assets.publicAssets(request, response, next))));
            app.use(createCompressedStaticMiddleware(publicRoot, { cache, setHeaders: setPublicAssetHeaders, loopbackBypass: false }));
            app.use(express.static(publicRoot, { setHeaders: setPublicAssetHeaders }));
            if (downstream) {
                app.use(downstream);
            }
            return app;
        }

        /** Writes `<stem>-<12 hex digits of the intact content>.<extension>` below `distDir`; a damaged copy keeps that name and changes one digit of the bytes. */
        function addHashedFile(distDir, stem, extension, { damaged = false } = {}) {
            const hash = crypto.createHash('sha256').update(LARGE_SCRIPT).digest('hex').slice(0, 12);
            const output = `${stem}-${hash}${extension}`;
            fs.mkdirSync(path.dirname(path.join(distDir, output)), { recursive: true });
            fs.writeFileSync(path.join(distDir, output), damaged ? LARGE_SCRIPT.replace('42', '43') : LARGE_SCRIPT, 'utf8');
            return output;
        }

        /** The URL path that a browser sends for a file name: it encodes a space or a non-ASCII letter and leaves an at sign alone. */
        const browserForm = output => encodeURI(output);

        /**
         * Every request path that `send` maps to the file `requestForm` names: percent escapes decode, and a `.` segment disappears.
         * @param {string} requestForm Request path below the prefix, of the form `dir/stem-<12 hex digits>.ext`
         * @returns {Array<[string, string]>} Label and request path
         */
        function spellingsOf(requestForm) {
            const [, directory = '', stem, hash, extension] = /^(.*\/)?(.*)-([a-f0-9]{12})(\.[a-z0-9]+)$/i.exec(requestForm);
            const escape = (character, upperCase = false) => {
                const value = `%${character.charCodeAt(0).toString(16).padStart(2, '0')}`;
                return upperCase ? value.toUpperCase() : value;
            };
            // A name that a browser already escaped (`%20`) keeps that escape: escaping its percent sign would name another file.
            const escapeAll = text => text.replace(/%[0-9a-f]{2}|./gis, unit => (unit.length === 3 && unit[0] === '%' ? unit : escape(unit)));
            const name = `${stem}-${hash}${extension}`;
            return [
                ['the plain name', requestForm],
                ['the dot before the extension as %2e', `${directory}${stem}-${hash}${escape('.')}${extension.slice(1)}`],
                ['the dot before the extension as %2E', `${directory}${stem}-${hash}${escape('.', true)}${extension.slice(1)}`],
                ['the hyphen before the hash as %2d', `${directory}${stem}${escape('-')}${hash}${extension}`],
                ['the hyphen before the hash as %2D', `${directory}${stem}${escape('-', true)}${hash}${extension}`],
                ['the first hash digit', `${directory}${stem}-${escape(hash[0])}${hash.slice(1)}${extension}`],
                ['every hash digit', `${directory}${stem}-${escapeAll(hash)}${extension}`],
                ['the first letter of the extension', `${directory}${stem}-${hash}.${escape(extension[1])}${extension.slice(2)}`],
                ['the last letter of the extension', `${directory}${stem}-${hash}${extension.slice(0, -1)}${escape(extension.at(-1))}`],
                ['the first letter of the name', `${directory}${escape(stem[0])}${stem.slice(1)}-${hash}${extension}`],
                ['every character of the file name', `${directory}${escapeAll(name)}`],
                ['a trailing dot segment', `${requestForm}/.`],
                ['an encoded trailing dot segment', `${requestForm}/%2e`],
                ['a dot segment before the name', `${directory}./${name}`],
                ['an encoded dot segment before the name', `${directory}%2e/${name}`],
                ['a doubled slash before the name', `${directory}/${name}`],
                ['the dot as %2e and a query', `${directory}${stem}-${hash}${escape('.')}${extension.slice(1)}?v=1`],
            ];
        }

        test('(u) a damaged hashed file is refused under every spelling of its name, also when the compressed cache holds its bytes', async () => {
            setSbDev(undefined);
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const { distDir } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
            const damaged = ['big', 'sub/deep', 'at@x', 'sp bad'].map(stem => addHashedFile(distDir, stem, '.js', { damaged: true }));
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });

            // A copy that was cached while the file was intact would answer any spelling that skips the route.
            for (const output of damaged) {
                const filePath = path.join(distDir, ...output.split('/'));
                for (const encoding of ['gzip', 'br']) {
                    await cache.warm(filePath, fs.statSync(filePath), encoding);
                }
            }
            expect(cache.stats().entries).toBe(damaged.length * 2);
            const warm = jest.spyOn(cache, 'warm');

            try {
                await withServer(mountProductionStatics(distDir, cache), async (port) => {
                    for (const output of damaged) {
                        const encoded = browserForm(output);
                        const spellings = [
                            ...spellingsOf(encoded),
                            ['a trailing dot', `${encoded}.`],
                            ['an encoded trailing dot', `${encoded}%2e`],
                            ['an uppercase encoded trailing dot', `${encoded}%2E`],
                            ['an encoded trailing space', `${encoded}%20`],
                            ['trailing dot and encoded space', `${encoded}.%20`],
                            ['an NTFS ::$DATA stream', `${encoded}::$DATA`],
                            ['a lowercase NTFS ::$data stream', `${encoded}::$data`],
                            ['an encoded NTFS ::$DATA stream', `${encoded}%3a%3a$DATA`],
                            ['a trailing backslash', `${encoded}\\`],
                            ['a doubled trailing backslash', `${encoded}\\\\`],
                            ['a dot segment with trailing backslash', `${encoded}/.\\`],
                            ...(output.includes('@') ? [['the at sign as %40', output.replace('@', '%40')], ['the at sign as %40 and the dot as %2e', output.replace('@', '%40').replace('.js', '%2ejs')]] : []),
                            ...(output.includes('/') ? [
                                ['the slash as %2f', output.replace('/', '%2f')],
                                ['the slash as %2F', output.replace('/', '%2F')],
                                ['the slash as %5c', output.replace('/', '%5c')],
                                ['the slash as a literal backslash', encoded.replace('/', '\\')],
                                ['a trailing dot on the directory segment', encoded.replace('/', './')],
                                ['an encoded trailing space on the directory segment', encoded.replace('/', '%20/')],
                                ['an NTFS stream on the directory segment', encoded.replace('/', '::$INDEX_ALLOCATION/')],
                            ] : []),
                        ];
                        for (const [label, spelling] of spellings) {
                            for (const acceptEncoding of ['gzip', undefined]) {
                                for (let request = 1; request <= 3; request += 1) {
                                    const response = await getRaw(port, `${FRONTEND_ASSET_PREFIX}${spelling}`, acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {});
                                    expect({ output, label, acceptEncoding, request, status: response.status }).toEqual({ output, label, acceptEncoding, request, status: 404 });
                                    expect({ label, immutable: /\bimmutable\b/.test(response.headers['cache-control'] ?? '') }).toEqual({ label, immutable: false });
                                    expect({ label, encoding: response.headers['content-encoding'] }).toEqual({ label, encoding: undefined });
                                    expect({ label, damagedBytes: response.body.toString('utf8').includes('= 43') }).toEqual({ label, damagedBytes: false });
                                }
                            }
                        }
                    }
                });

                expect(warm).not.toHaveBeenCalled();
            } finally {
                warm.mockRestore();
                warn.mockRestore();
            }
        });

        test('(v) an intact hashed file is served under every spelling of its name like its plain name, and an encoded slash or backslash is refused', async () => {
            setSbDev(undefined);
            const { distDir } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
            const intact = ['ok', 'sub/okdeep', 'ok@x', 'sp ace', 'Mönch'].map(stem => addHashedFile(distDir, stem, '.js'));
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const warm = jest.spyOn(cache, 'warm');

            try {
                await withServer(mountProductionStatics(distDir, cache), async (port) => {
                    for (const output of intact) {
                        const plainUrl = `${FRONTEND_ASSET_PREFIX}${browserForm(output)}`;
                        const cold = await getRaw(port, plainUrl, { 'Accept-Encoding': 'gzip' });
                        expect({ output, status: cold.status }).toEqual({ output, status: 200 });
                        expect(cold.headers['cache-control']).toMatch(/\bimmutable\b/);
                        expect(cold.body.toString('utf8')).toBe(LARGE_SCRIPT);
                        await settleWarms(warm);

                        // What the plain name answers once its compressed copy exists: the other spellings must answer the same.
                        const plainGzip = await getRaw(port, plainUrl, { 'Accept-Encoding': 'gzip' });
                        const plainIdentity = await getRaw(port, plainUrl);
                        expect(plainGzip.headers['content-encoding']).toBe('gzip');
                        expect(plainIdentity.headers['content-encoding']).toBeUndefined();

                        const spellings = [
                            ...spellingsOf(browserForm(output)),
                            ...(output.includes('@') ? [['the at sign as %40', output.replace('@', '%40')], ['the at sign as %40 and the dot as %2e', output.replace('@', '%40').replace('.js', '%2ejs')]] : []),
                        ];
                        for (const [label, spelling] of spellings) {
                            const gzip = await getRaw(port, `${FRONTEND_ASSET_PREFIX}${spelling}`, { 'Accept-Encoding': 'gzip' });
                            const identity = await getRaw(port, `${FRONTEND_ASSET_PREFIX}${spelling}`);
                            expect({ output, label, status: gzip.status, encoding: gzip.headers['content-encoding'], cacheControl: gzip.headers['cache-control'] })
                                .toEqual({ output, label, status: 200, encoding: 'gzip', cacheControl: plainGzip.headers['cache-control'] });
                            expect(zlib.gunzipSync(gzip.body).toString('utf8')).toBe(LARGE_SCRIPT);
                            expect({ output, label, status: identity.status, encoding: identity.headers['content-encoding'], cacheControl: identity.headers['cache-control'] })
                                .toEqual({ output, label, status: 200, encoding: undefined, cacheControl: plainIdentity.headers['cache-control'] });
                            expect(identity.body.toString('utf8')).toBe(LARGE_SCRIPT);
                        }

                        const separatorSpellings = output.includes('/')
                            ? [['%2f', output.replace('/', '%2f')], ['%2F', output.replace('/', '%2F')], ['%5c', output.replace('/', '%5c')]]
                            : [];
                        for (const [label, spelling] of separatorSpellings) {
                            for (const acceptEncoding of ['gzip', undefined]) {
                                const response = await getRaw(port, `${FRONTEND_ASSET_PREFIX}${spelling}`, acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {});
                                expect({ label, acceptEncoding, status: response.status }).toEqual({ label, acceptEncoding, status: 404 });
                                expect(response.body.toString('utf8')).not.toContain('= 42');
                            }
                        }
                    }
                });
            } finally {
                warm.mockRestore();
            }
        });

        test('(w) a path that climbs out of the root, a null byte, a backslash or a malformed escape names no file under any of the four mounts', async () => {
            setSbDev(undefined);
            const { distDir } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
            // Outside dist/frontend, with a name and bytes that would pass the integrity check if the path reached it.
            const canary = addHashedFile(path.dirname(distDir), 'secret', '.js');
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const requestTails = [
                '..%2fpackage.json', '%2e%2e%2fpackage.json', '%2e%2e/package.json', '../../../package.json',
                '..%5cpackage.json', '%5cpackage.json', '%2e%2e%5cpackage.json',
                'package.json%00', 'x%00.js', '%00/../package.json',
                '..%2f..%2fpackage.json', 'sub/..%2f..%2fpackage.json', 'sub%2f..%2f..%2fpackage.json',
                `..%2f${canary}`, `%2e%2e%2f${canary}`, `../${canary}`, `sub/..%2f..%2f${canary}`, `%2e%2e/${canary}`,
                '%c0%afpackage.json', '%e0%80%afpackage.json', '%252e%252e%252fpackage.json',
                'big%zz-0123456789ab.js', 'ok%', '%ok-0123456789ab.js', '%', '%2',
            ];

            await withServer(mountProductionStatics(distDir, cache), async (port) => {
                for (const prefix of [FRONTEND_ASSET_PREFIX, '/']) {
                    for (const tail of requestTails) {
                        for (const acceptEncoding of ['gzip', undefined]) {
                            const request = `${prefix}${tail}`;
                            const response = await getRaw(port, request, acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {});
                            const body = response.body.toString('utf8');
                            expect({ request, acceptEncoding, refused: [400, 403, 404].includes(response.status) }).toEqual({ request, acceptEncoding, refused: true });
                            expect({ request, acceptEncoding, leaked: body.includes('"name": "sillybunny"') || body.includes('= 42') }).toEqual({ request, acceptEncoding, leaked: false });
                        }
                    }
                }
            });
        });

        test('(x) an unhashed name gets the headers of its plain name under every spelling, directory requests still reach express.static, and the next handler sees the original URL', async () => {
            setSbDev(undefined);
            const { distDir } = createVerifiableDist({ scriptContent: LARGE_SCRIPT });
            fs.writeFileSync(path.join(distDir, 'plain.js'), LARGE_SCRIPT, 'utf8');
            const damaged = addHashedFile(distDir, 'big', '.js', { damaged: true });
            const cache = createStaticCompressionCache({ maxBytes: 4 * 1024 * 1024 });
            const nextHandlerSaw = [];
            const downstream = (request, response) => {
                nextHandlerSaw.push({ url: request.url, originalUrl: request.originalUrl, baseUrl: request.baseUrl });
                response.status(404).end('end of the chain');
            };
            // The body as the client reads it: a spelling that arrives after the compressed copy exists is gzip, the first request is not.
            const summarize = response => ({
                status: response.status,
                cacheControl: response.headers['cache-control'],
                body: (response.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(response.body) : response.body).toString('utf8'),
            });
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

            try {
                await withServer(mountProductionStatics(distDir, cache, { downstream }), async (port) => {
                    // An unhashed file of dist/frontend, and an unhashed lookup that falls back to public/: same answer for each spelling, never immutable.
                    for (const [plain, spellings] of [
                        [`${FRONTEND_ASSET_PREFIX}plain.js`, ['plain%2ejs', 'pl%61in.js', 'plain.js/.', './plain.js']],
                        [`${FRONTEND_ASSET_PREFIX}style.css`, ['style%2ecss', 'st%79le.css', 'style.css/%2e']],
                    ]) {
                        for (const acceptEncoding of ['gzip', undefined]) {
                            const headers = acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {};
                            const expected = summarize(await getRaw(port, plain, headers));
                            expect(expected.status).toBe(200);
                            expect(expected.cacheControl).toBe('no-cache');
                            for (const spelling of spellings) {
                                const actual = summarize(await getRaw(port, `${FRONTEND_ASSET_PREFIX}${spelling}`, headers));
                                expect({ spelling, acceptEncoding, status: actual.status, cacheControl: actual.cacheControl }).toEqual({ spelling, acceptEncoding, status: 200, cacheControl: 'no-cache' });
                                expect(actual.body === expected.body).toBe(true);
                            }
                        }
                    }

                    // An encoded slash is refused, so a lookup that reached public/ through one no longer does.
                    expect((await getRaw(port, `${FRONTEND_ASSET_PREFIX}scripts/utils.js`)).status).toBe(200);
                    expect((await getRaw(port, `${FRONTEND_ASSET_PREFIX}scripts%2futils.js`)).status).toBe(404);

                    // A missing hashed name never falls back to public/, whatever its spelling.
                    expect((await getRaw(port, `${FRONTEND_ASSET_PREFIX}scripts/answer-000000000000%2ejs`)).status).toBe(404);

                    // A directory request is no file: express.static still answers it, with the URL the client sent.
                    const redirect = await getRaw(port, `${FRONTEND_ASSET_PREFIX}scripts`);
                    expect(redirect.status).toBe(301);
                    expect(redirect.headers.location).toBe(`${FRONTEND_ASSET_PREFIX}scripts/`);

                    // The dist/frontend mount behind the route makes no integrity claim and sends no immutable header: its answer must not depend on the spelling.
                    const expectedPlain = summarize(await getRaw(port, `/${damaged}`));
                    expect(expectedPlain.cacheControl).toBe('no-cache');
                    const encodedDot = summarize(await getRaw(port, `/${damaged.replace('.js', '%2ejs')}`));
                    expect(encodedDot).toEqual(expectedPlain);

                    // After the route has handed the sender its own URL, the next handler gets the URL that arrived.
                    nextHandlerSaw.length = 0;
                    expect((await getRaw(port, `${FRONTEND_ASSET_PREFIX}missing%2ejs?x=1`)).status).toBe(404);
                    expect(nextHandlerSaw).toEqual([{
                        url: `${FRONTEND_ASSET_PREFIX}missing%2ejs?x=1`,
                        originalUrl: `${FRONTEND_ASSET_PREFIX}missing%2ejs?x=1`,
                        baseUrl: '',
                    }]);
                });
            } finally {
                warn.mockRestore();
            }
        });

        test('(y) for generated request paths, the file that the resolver names is the file that express.static streams', async () => {
            const root = path.join(tmpWorkDir, 'resolver-differential');
            const files = ['a.js', 'sub/b.js', 'sub/.d.js', '.h/x.js', 'd/index.html', 'sub/deep/c-0123456789ab.js'];
            for (const relativePath of files) {
                fs.mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
                fs.writeFileSync(path.join(root, relativePath), relativePath, 'utf8');
            }
            const app = express();
            app.use(express.static(root));

            // A fixed seed keeps a failure reproducible; the pieces are the ones that make `send` and a naive reader of the raw path disagree.
            let state = 0x9e3779b9;
            const random = (limit) => {
                state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
                return state % limit;
            };
            const pieces = ['a', '.js', 'sub', 'b', 'deep', 'c-0123456789ab', '.', '..', '%2e', '%2E', '%2e%2e', '%61', '%2d', '-', '/', '//', '\\', 'd', 'index.html', '.d', '.h', 'x', '%00', '%zz', '%', '%c0%af', '%2f', '%5c'];
            const escapeAt = (text, index) => `${text.slice(0, index)}%${text.charCodeAt(index).toString(16)}${text.slice(index + 1)}`;
            const mutations = [
                text => escapeAt(text, 1 + random(text.length - 1)),
                text => text.replace('/', '//'),
                text => text.replace('/', '/./'),
                text => text.replace('/', '/%2e/'),
                text => text.replace(/\.(?=[a-z]+$)/, '%2e'),
                text => `${text}/`,
                text => `${text}/.`,
                text => `${text}/%2e`,
                text => text.replace(/([^/]+)$/, 'sub/../$1'),
                text => text.replace(/([^/]+)$/, '%2e%2e/$1'),
                text => `${text}%00`,
            ];
            // Half of the paths are a real file name with up to three spellings applied, so that many of them are served; the rest are junk.
            const nextRequestPath = () => {
                if (random(2) === 0) {
                    return `/${Array.from({ length: 1 + random(7) }, () => pieces[random(pieces.length)]).join('')}`;
                }
                let text = `/${files[random(files.length)]}`;
                for (let count = random(4); count > 0; count -= 1) {
                    text = mutations[random(mutations.length)](text);
                }
                return text;
            };

            await withServer(app, async (port) => {
                const seen = { file: 0, directory: 0, refused: 0, served: 0 };
                for (let iteration = 0; iteration < 2500; iteration += 1) {
                    const requestPath = nextRequestPath();
                    const response = await getRaw(port, requestPath);
                    const served = response.status === 200 ? response.body.toString('utf8') : null;
                    const resolved = resolveStaticRequest(root, requestPath);
                    seen[resolved.type] += 1;
                    seen.served += served === null ? 0 : 1;

                    // Encoded separators, literal backslashes, and Windows NTFS alias segments are refused on purpose, where `send` would accept them.
                    let hasNtfsAlias = false;
                    try {
                        const decoded = decodeURIComponent(requestPath);
                        const normalized = path.normalize(`.${path.sep}${decoded}`);
                        if (!decoded.includes('\0') && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(normalized)) {
                            hasNtfsAlias = normalized.split(/[\\/]/).some(segment => segment && segment !== '.' && segment !== '..' && (segment.includes(':') || /[. ]$/.test(segment)));
                        }
                    } catch {
                        hasNtfsAlias = false;
                    }
                    const refusedOnPurpose = /(?:%(?:2f|5c)|\\)/i.test(requestPath) || hasNtfsAlias;
                    let consistent = response.status < 500;
                    if (refusedOnPurpose) {
                        consistent &&= resolved.type === 'refused';
                    } else if (resolved.type === 'file') {
                        const relativePath = path.relative(root, resolved.filePath).split(path.sep).join('/');
                        const isFile = fs.existsSync(resolved.filePath) && fs.statSync(resolved.filePath).isFile();
                        consistent &&= served === (isFile ? relativePath : null);
                    } else if (resolved.type === 'directory') {
                        consistent &&= served === null || served === 'd/index.html';
                    } else {
                        consistent &&= served === null;
                    }
                    expect({ requestPath, served, resolved, consistent }).toEqual({ requestPath, served, resolved, consistent: true });
                }

                // The generator must reach every class, and some of its requests must be served, or the loop proves nothing.
                expect(seen.file).toBeGreaterThan(100);
                expect(seen.directory).toBeGreaterThan(20);
                expect(seen.refused).toBeGreaterThan(100);
                expect(seen.served).toBeGreaterThan(50);
            });
        });
    });

    test('(i) no case reads or writes the repository\'s own dist/frontend', () => {
        expect(snapshotRepositoryDist()).toBe(repositoryDistBefore);
    });
});
