import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import {
    buildFrontendAssets,
    parseCliArgs,
} from '../scripts/build-frontend-assets.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildScriptPath = path.join(repoRoot, 'scripts', 'build-frontend-assets.js');

const SAMPLE_JS = [
    '// Long explanatory comment that Terser strips during minification.',
    'export function computeGreetingMessage(recipientName) {',
    '    const normalizedRecipient = String(recipientName ?? "").trim();',
    '    return `Hello, ${normalizedRecipient || "world"}!`;',
    '}',
    '',
].join('\n');

describe('build-frontend-assets --require-terser enforcement', () => {
    let tempDir = '';

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-frontend-terser-'));
    });

    afterEach(() => {
        if (tempDir) {
            fs.rmSync(tempDir, { recursive: true, force: true });
            tempDir = '';
        }
    });

    function createMinimalFixture() {
        const fixtureRoot = path.join(tempDir, 'repo');
        const publicRoot = path.join(fixtureRoot, 'public');
        const distRoot = path.join(fixtureRoot, 'dist', 'frontend');
        fs.mkdirSync(publicRoot, { recursive: true });
        fs.writeFileSync(path.join(publicRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="app.js"></script></body></html>\n', 'utf8');
        fs.writeFileSync(path.join(publicRoot, 'app.js'), SAMPLE_JS, 'utf8');
        return { fixtureRoot, publicRoot, distRoot };
    }

    test('parseCliArgs defaults requireTerser to false and enables it for --require-terser', () => {
        expect(parseCliArgs([])).toEqual({
            tarballPath: null,
            distPath: null,
            requireTerser: false,
        });
        expect(parseCliArgs(['--dist', 'out/frontend', '--require-terser', '--tarball=out.tar.gz'])).toEqual({
            tarballPath: 'out.tar.gz',
            distPath: 'out/frontend',
            requireTerser: true,
        });
    });

    test('rejects before mutating distRoot when requireTerser is true and terser is unavailable or invalid', async () => {
        const { fixtureRoot, publicRoot, distRoot } = createMinimalFixture();

        for (const badResult of [null, undefined, {}]) {
            await expect(buildFrontendAssets({
                repoRoot: fixtureRoot,
                publicRoot,
                distRoot,
                requireTerser: true,
                loadTerser: async () => badResult,
            })).rejects.toThrow(/terser is required.*--require-terser/i);

            expect(fs.existsSync(distRoot)).toBe(false);
        }

        const existingMarker = path.join(distRoot, 'keep.txt');
        fs.mkdirSync(distRoot, { recursive: true });
        fs.writeFileSync(existingMarker, 'existing\n', 'utf8');

        await expect(buildFrontendAssets({
            repoRoot: fixtureRoot,
            publicRoot,
            distRoot,
            requireTerser: true,
            loadTerser: async () => null,
        })).rejects.toThrow(/terser is required.*--require-terser/i);

        expect(fs.readFileSync(existingMarker, 'utf8')).toBe('existing\n');
    });

    test('keeps non-strict warning fallback by default when terser is unavailable or undefined', async () => {
        for (const unavailableValue of [null, undefined]) {
            const { fixtureRoot, publicRoot, distRoot } = createMinimalFixture();
            const { manifest } = await buildFrontendAssets({
                repoRoot: fixtureRoot,
                publicRoot,
                distRoot,
                loadTerser: async () => unavailableValue,
            });

            expect(manifest.warnings).toContain('Skipped JS minification for app.js: terser is not installed.');
            const builtOutput = fs.readFileSync(path.join(distRoot, manifest.assets['app.js'].output), 'utf8');
            expect(builtOutput).toBe(SAMPLE_JS);
        }
    });

    test('minifies JS with zero warnings when requireTerser is true and terser is installed', async () => {
        const { fixtureRoot, publicRoot, distRoot } = createMinimalFixture();

        const { manifest } = await buildFrontendAssets({
            repoRoot: fixtureRoot,
            publicRoot,
            distRoot,
            requireTerser: true,
        });

        expect(manifest.warnings).toEqual([]);
        const builtOutput = fs.readFileSync(path.join(distRoot, manifest.assets['app.js'].output), 'utf8');
        expect(Buffer.byteLength(builtOutput, 'utf8')).toBeLessThan(Buffer.byteLength(SAMPLE_JS, 'utf8'));
        expect(builtOutput).not.toContain('Long explanatory comment');
    });

    test('CLI exits non-zero and skips writing dist when --require-terser runs without terser', () => {
        const distRoot = path.join(tempDir, 'cli-dist');
        const blockerHook = [
            'export async function resolve(specifier, context, nextResolve) {',
            '    if (specifier === "terser") {',
            '        const err = new Error("Cannot find package \'terser\'");',
            '        err.code = "ERR_MODULE_NOT_FOUND";',
            '        throw err;',
            '    }',
            '    return nextResolve(specifier, context);',
            '}',
        ].join('\n');
        const registerImport = `data:text/javascript,${encodeURIComponent(
            `import { register } from 'node:module'; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(blockerHook)}`)});`,
        )}`;

        const result = spawnSync(
            process.execPath,
            ['--import', registerImport, buildScriptPath, '--require-terser', '--dist', distRoot],
            {
                cwd: repoRoot,
                encoding: 'utf8',
                timeout: 30_000,
                windowsHide: true,
            },
        );

        expect(result.error).toBeUndefined();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('terser is required for JS minification (--require-terser)');
        expect(fs.existsSync(distRoot)).toBe(false);
    });
});
