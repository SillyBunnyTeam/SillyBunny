import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Packages that must stay out of the static import graph of the server boot.
const HEAVY_PACKAGES = [
    'vectra',
    'sillytavern-transformers',
    'bing-translate-api',
    'google-translate-api-x',
    '@zeldafan0225/ai_horde',
    'wavefile',
    'archiver',
    'proxy-agent',
    'jimp',
    '@jimp/core',
    'tiktoken',
    '@agnai/web-tokenizers',
    '@agnai/sentencepiece-js',
    '@anthropic-ai/tokenizer',
];

/**
 * Lists the static import specifiers of a module, skipping type-only `import('...')` in JSDoc and dynamic imports.
 * @param {string} source Module source
 * @returns {string[]} Specifiers
 */
function getStaticImports(source) {
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const specifiers = [];
    const pattern = /^\s*(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
    for (const match of withoutComments.matchAll(pattern)) {
        specifiers.push(match[1]);
    }
    return specifiers;
}

/**
 * Walks the static import graph from a module and returns every bare package specifier and local file it reaches.
 * @param {string} entry Absolute path of the entry module
 * @returns {{ packages: Map<string, string>, files: Set<string> }} Package specifier map and normalized relative file paths
 */
function collectStaticGraph(entry) {
    const packages = new Map();
    const files = new Set();
    const seen = new Set();
    const queue = [entry];
    while (queue.length > 0) {
        const file = queue.pop();
        if (seen.has(file) || !fs.existsSync(file)) continue;
        seen.add(file);
        files.add(path.relative(repoRoot, file).replaceAll('\\', '/'));
        for (const specifier of getStaticImports(fs.readFileSync(file, 'utf8'))) {
            if (specifier.startsWith('.')) {
                queue.push(path.resolve(path.dirname(file), specifier));
            } else if (!specifier.startsWith('node:') && !packages.has(specifier)) {
                packages.set(specifier, path.relative(repoRoot, file));
            }
        }
    }
    return { packages, files };
}

describe('server boot import graph', () => {
    test('heavy optional packages and src/jimp.js are not statically imported from server-startup.js', () => {
        const { packages, files } = collectStaticGraph(path.join(repoRoot, 'src', 'server-startup.js'));
        const leaked = HEAVY_PACKAGES.filter(name => packages.has(name)).map(name => `${name} <- ${packages.get(name)}`);
        expect(leaked).toEqual([]);
        expect(files.has('src/jimp.js')).toBe(false);
    });

    test('heavy optional packages and src/jimp.js are not statically imported from server-main.js', () => {
        const { packages, files } = collectStaticGraph(path.join(repoRoot, 'src', 'server-main.js'));
        const leaked = HEAVY_PACKAGES.filter(name => packages.has(name)).map(name => `${name} <- ${packages.get(name)}`);
        expect(leaked).toEqual([]);
        expect(files.has('src/jimp.js')).toBe(false);
    });
});

describe('lazy heavy dependencies', () => {
    test('request proxy loads proxy-agent only when enabled', async () => {
        const http = await import('node:http');
        const https = await import('node:https');
        const originalHttpAgent = http.default.globalAgent;
        const originalHttpsAgent = https.default.globalAgent;
        const originalAllProxy = process.env.all_proxy;
        const { default: initRequestProxy } = await import('../../../src/request-proxy.js');
        try {
            initRequestProxy({ enabled: false, url: 'http://127.0.0.1:9', bypass: [], enableKeepAlive: false, privateRequestFilterEnabled: false });
            expect(http.default.globalAgent).toBe(originalHttpAgent);

            const info = jest.spyOn(console, 'info').mockImplementation(() => { });
            initRequestProxy({ enabled: true, url: 'http://127.0.0.1:9', bypass: [], enableKeepAlive: false, privateRequestFilterEnabled: false });
            info.mockRestore();
            expect(http.default.globalAgent).not.toBe(originalHttpAgent);
            expect(http.default.globalAgent.constructor.name).toBe('ProxyAgent');
        } finally {
            http.default.globalAgent = originalHttpAgent;
            https.default.globalAgent = originalHttpsAgent;
            if (originalAllProxy === undefined) {
                delete process.env.all_proxy;
            } else {
                process.env.all_proxy = originalAllProxy;
            }
        }
    });

    test('transformers image decoding still loads its decoder on demand', async () => {
        const { getRawImage } = await import('../../../src/transformers.js');
        // Minimal 1x1 24-bit red BMP (pure-JS codec so worktrees with a junctioned node_modules need no symlink flags).
        const bmp = Buffer.alloc(58);
        bmp.write('BM', 0, 'ascii');
        bmp.writeUInt32LE(58, 2);
        bmp.writeUInt32LE(54, 10);
        bmp.writeUInt32LE(40, 14);
        bmp.writeInt32LE(1, 18);
        bmp.writeInt32LE(1, 22);
        bmp.writeUInt16LE(1, 26);
        bmp.writeUInt16LE(24, 28);
        bmp.writeUInt32LE(4, 34);
        bmp[54] = 0; // B
        bmp[55] = 0; // G
        bmp[56] = 255; // R

        const image = await getRawImage(bmp.toString('base64'));
        expect(image).not.toBeNull();
        expect([image.width, image.height, image.channels]).toEqual([1, 1, 4]);
        expect(Array.from(image.data)).toEqual([255, 0, 0, 255]);

        const resized = await image.resize(2, 2);
        expect([resized.width, resized.height, resized.channels]).toEqual([2, 2, 4]);
        expect(await getRawImage(Buffer.from('not an image').toString('base64'))).toBeNull();
    });
});
