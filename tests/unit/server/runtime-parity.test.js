import { afterEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { formatParityCheckLine, formatParitySummary, parseParityCliArgs } from '../../runtime-parity.js';
import {
    buildCaptionDecodeProbeSpec,
    buildGzipJsonBody,
    buildMultipartFileBody,
    buildScenarioLogPath,
    buildServerLaunchSpec,
    createMinimalPngBuffer,
    extractCookieHeader,
    formatLogTail,
    isPathInsideDirectory,
    mergeCookieHeaders,
    parseSseStreamText,
    resolveCaptionProbeTimeoutMs,
    resolveParityRuntime,
    runChecksWithLimit,
    startFakeUpstreamServer,
    verifyCaptionImageDecode,
} from '../../support/util/runtime-parity-harness.js';

describe('runtime parity harness helpers', () => {
    test('resolves explicit and environment runtimes and rejects unknown values', () => {
        expect(resolveParityRuntime('bun', {})).toBe('bun');
        expect(resolveParityRuntime('NODE', {})).toBe('node');
        expect(resolveParityRuntime(undefined, { SILLYBUNNY_PARITY_RUNTIME: 'bun' })).toBe('bun');
        expect(resolveParityRuntime(undefined, { SILLYBUNNY_PARITY_RUNTIME: 'node' })).toBe('node');
        expect(() => resolveParityRuntime('deno', {})).toThrow('Unsupported parity runtime "deno"');
    });

    test('builds isolated server launch specs for both runtimes without touching repo config', () => {
        const dataRoot = path.join('/tmp', 'parity-root');
        const nodeSpec = buildServerLaunchSpec('node', { port: 45123, dataRoot, nodePath: '/usr/bin/node' });
        expect(nodeSpec).toEqual({
            command: '/usr/bin/node',
            args: [
                '--no-warnings',
                'server.js',
                '--browserLaunchEnabled=false',
                '--port', '45123',
                '--dataRoot', dataRoot,
                '--configPath', path.join(dataRoot, 'config.yaml'),
            ],
            configPath: path.join(dataRoot, 'config.yaml'),
        });

        const bunSpec = buildServerLaunchSpec('bun', { port: 45124, dataRoot, bunPath: '/usr/bin/bun', extraArgs: ['--disableCsrf'] });
        expect(bunSpec).toEqual({
            command: '/usr/bin/bun',
            args: [
                'server.js',
                '--browserLaunchEnabled=false',
                '--port', '45124',
                '--dataRoot', dataRoot,
                '--configPath', path.join(dataRoot, 'config.yaml'),
                '--disableCsrf',
            ],
            configPath: path.join(dataRoot, 'config.yaml'),
        });
    });

    test('parses CLI runtime and log-file flags and rejects unknown flags', () => {
        expect(parseParityCliArgs(['--runtime', 'bun', '--log-file', '/tmp/bun.log'], {})).toEqual({
            runtime: 'bun',
            logFilePath: '/tmp/bun.log',
        });
        expect(parseParityCliArgs(['--runtime=node', '--log-file=/tmp/node.log'], {})).toEqual({
            runtime: 'node',
            logFilePath: '/tmp/node.log',
        });
        expect(parseParityCliArgs([], { SILLYBUNNY_PARITY_RUNTIME: 'bun', SILLYBUNNY_PARITY_SERVER_LOG: '/tmp/env.log' })).toEqual({
            runtime: 'bun',
            logFilePath: '/tmp/env.log',
        });
        expect(() => parseParityCliArgs(['--unknown'], {})).toThrow('Unknown argument "--unknown"');
    });

    test('extracts session Cookie pairs from Set-Cookie headers', () => {
        const response = {
            headers: {
                getSetCookie: () => [
                    'session-abc=payload123; path=/; httponly; samesite=lax',
                    'session-abc.sig=sig456; path=/; httponly',
                ],
                get: () => null,
            },
        };
        expect(extractCookieHeader(/** @type {any} */ (response))).toBe('session-abc=payload123; session-abc.sig=sig456');
        expect(mergeCookieHeaders(
            'session-abc=old; session-abc.sig=oldsig; keep=1',
            'session-abc=new; session-abc.sig=newsig',
        )).toBe('session-abc=new; session-abc.sig=newsig; keep=1');
    });

    test('builds multipart payloads containing a valid PNG signature', () => {
        const png = createMinimalPngBuffer();
        expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);

        const multipart = buildMultipartFileBody({
            fieldName: 'avatar',
            fileName: 'sample.png',
            contentType: 'image/png',
            content: png,
            boundary: '----TestBoundary',
        });
        expect(multipart.contentType).toBe('multipart/form-data; boundary=----TestBoundary');
        expect(multipart.body.includes(png)).toBe(true);
        expect(multipart.body.toString('latin1')).toContain('name="avatar"; filename="sample.png"');
        expect(multipart.body.toString('latin1')).toContain('------TestBoundary--');
    });

    test('builds gzip-encoded JSON request bodies that inflate back verbatim', () => {
        const payload = {
            note: 'café-テスト',
            lines: Array.from({ length: 40 }, () => 'repeated-parity-line'),
        };
        const encoded = buildGzipJsonBody(payload);

        expect(encoded.headers).toEqual({
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
        });
        expect(encoded.body.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))).toBe(true);
        expect(encoded.body.length).toBeLessThan(encoded.rawBytes.length);
        expect(JSON.parse(gunzipSync(encoded.body).toString('utf8'))).toEqual(payload);
    });

    test('parses streamed SSE deltas and completion sentinel', () => {
        const sse = [
            'data: {"choices":[{"delta":{"content":"Hello "}}]}',
            '',
            'data: {"choices":[{"delta":{"content":"world"}}]}',
            '',
            'data: [DONE]',
            '',
        ].join('\n');

        expect(parseSseStreamText(sse)).toEqual({
            text: 'Hello world',
            done: true,
            chunks: ['Hello ', 'world'],
        });
    });

    test('checks directory containment and formats log tails', () => {
        const parent = path.resolve('/tmp/parity-root');
        expect(isPathInsideDirectory(parent, path.join(parent, 'default-user', 'chats', 'a.jsonl'))).toBe(true);
        expect(isPathInsideDirectory(parent, path.resolve('/tmp/parity-root-sibling/a.jsonl'))).toBe(false);
        expect(isPathInsideDirectory(parent, parent)).toBe(false);

        expect(formatLogTail([])).toBe('(no server output captured)');
        expect(formatLogTail(['a', 'b', 'c'], 2)).toBe('b\nc');
    });

    test('names the log file of a boot security scenario after the scenario, next to the main server log', () => {
        const mainLog = path.join('/tmp', 'ci', 'bun-parity-server.log');

        expect(buildScenarioLogPath(mainLog, 'boot-security-basic-auth')).toBe(path.join('/tmp', 'ci', 'bun-parity-server-boot-security-basic-auth.log'));
        expect(buildScenarioLogPath(path.join('/tmp', 'ci', 'server'), 'boot-security-user-accounts')).toBe(path.join('/tmp', 'ci', 'server-boot-security-user-accounts'));
        expect(buildScenarioLogPath('', 'boot-security-basic-auth')).toBe('');
    });

    test('gives the caption decode probe the time left in its check, and skips it when less than 5 s remain', () => {
        expect(resolveCaptionProbeTimeoutMs(30_000, 1_000)).toBe(27_000);
        expect(resolveCaptionProbeTimeoutMs(30_000, 23_000)).toBe(5_000);
        expect(resolveCaptionProbeTimeoutMs(30_000, 23_001)).toBeNull();
        expect(resolveCaptionProbeTimeoutMs(30_000, 40_000)).toBeNull();
    });

    test('builds caption decode probe launch specs for both runtimes and verifies image decoding', async () => {
        const nodeSpec = buildCaptionDecodeProbeSpec('node', { nodePath: '/usr/bin/node' });
        expect(nodeSpec.command).toBe('/usr/bin/node');
        expect(nodeSpec.args.slice(0, 3)).toEqual(['--no-warnings', '--input-type=module', '-e']);
        expect(nodeSpec.args[3]).toContain('verifyCaptionImageDecode');

        const bunSpec = buildCaptionDecodeProbeSpec('bun', { bunPath: '/usr/bin/bun' });
        expect(bunSpec.command).toBe('/usr/bin/bun');
        expect(bunSpec.args[0]).toBe('-e');
        expect(bunSpec.args[1]).toContain('verifyCaptionImageDecode');

        await expect(verifyCaptionImageDecode()).resolves.toBeUndefined();
    }, 15_000);
});

describe('local fake upstream server', () => {
    /** @type {Awaited<ReturnType<typeof startFakeUpstreamServer>> | null} */
    let upstream = null;

    afterEach(async () => {
        if (upstream) {
            await upstream.close();
            upstream = null;
        }
    });

    test('streams SSE deltas and records incoming requests on loopback', async () => {
        upstream = await startFakeUpstreamServer();
        expect(upstream.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);

        const response = await fetch(`${upstream.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'parity-stream-model',
                messages: [{ role: 'user', content: 'hi' }],
                stream: true,
            }),
        });
        expect(response.status).toBe(200);
        const parsed = parseSseStreamText(await response.text());
        expect(parsed).toEqual({
            text: 'Hello from parity!',
            done: true,
            chunks: ['Hello ', 'from ', 'parity!'],
        });
        expect(upstream.requests).toHaveLength(1);
        expect(upstream.requests[0].body.model).toBe('parity-stream-model');
    });

    test('returns a JSON chat completion for non-streaming Custom-source requests and records stream false', async () => {
        upstream = await startFakeUpstreamServer();
        const messages = [{ role: 'user', content: 'Return a non-streaming reply' }];

        const response = await fetch(`${upstream.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'parity-nonstream-model',
                messages,
                stream: false,
            }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/json');
        await expect(response.json()).resolves.toEqual({
            id: 'chatcmpl-parity-nonstream',
            object: 'chat.completion',
            model: 'parity-nonstream-model',
            choices: [{
                index: 0,
                message: { role: 'assistant', content: 'Hello from non-streaming parity!' },
                finish_reason: 'stop',
            }],
        });
        expect(upstream.requests).toHaveLength(1);
        expect(upstream.requests[0].body).toEqual({
            model: 'parity-nonstream-model',
            messages,
            stream: false,
        });
    });

    test('detects client aborts on silent open streams', async () => {
        upstream = await startFakeUpstreamServer();
        const closedPromise = upstream.waitForNextSilentClose();
        const controller = new AbortController();

        const response = await fetch(`${upstream.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'parity-cancel-silent',
                messages: [{ role: 'user', content: 'abort me' }],
                stream: true,
            }),
            signal: controller.signal,
        });
        expect(response.status).toBe(200);

        const reader = response.body.getReader();
        const first = await reader.read();
        expect(new TextDecoder().decode(first.value)).toContain('First chunk');

        controller.abort();
        await reader.cancel().catch(() => undefined);

        let timeoutId = null;
        let outcome;
        try {
            outcome = await Promise.race([
                closedPromise,
                new Promise(resolve => {
                    timeoutId = setTimeout(() => resolve({ closed: false }), 2_000);
                    timeoutId.unref?.();
                }),
            ]);
        } finally {
            if (timeoutId !== null) {
                clearTimeout(timeoutId);
            }
        }
        expect(outcome).toEqual({ closed: true });
    });
});

describe('runtime parity check time limit', () => {
    test('fails a check that never settles with its name and runs no later check', async () => {
        const ran = [];
        const checks = [
            { id: 'fast', title: 'Fast check', run: async () => { ran.push('fast'); } },
            { id: 'stuck', title: 'Stuck check', run: () => new Promise(() => {}) },
            { id: 'later', title: 'Later check', run: async () => { ran.push('later'); } },
        ];

        await expect(runChecksWithLimit(checks, { checkTimeoutMs: 25 })).rejects.toThrow(/"stuck".*Stuck check.*25 ms/);
        expect(ran).toEqual(['fast']);
    });

    test('reports each passing check with its title through the callback', async () => {
        const passed = [];
        const results = await runChecksWithLimit(
            [{ id: 'one', title: 'One', run: async () => {} }],
            { checkTimeoutMs: 1_000, onCheckPass: result => passed.push(result.id) },
        );

        expect(results.map(result => result.id)).toEqual(['one']);
        expect(passed).toEqual(['one']);
    });

    test('marks a check that skipped its work as skipped, in the result, the callback, the line and the summary', async () => {
        const reported = [];
        const results = await runChecksWithLimit(
            [
                { id: 'whole', title: 'Whole', run: async () => {} },
                { id: 'partial', title: 'Partial', run: async () => ({ skipped: 'probe: no time left' }) },
            ],
            { checkTimeoutMs: 1_000, onCheckPass: result => reported.push(result) },
        );

        expect(results.map(result => result.skipped)).toEqual([undefined, 'probe: no time left']);
        expect(reported).toEqual(results);
        expect(formatParityCheckLine('node', results[0])).toMatch(/^\[runtime-parity:node\] PASS Whole \(\d+ms\)$/);
        expect(formatParityCheckLine('node', results[1])).toBe('[runtime-parity:node] SKIP Partial (probe: no time left)');
        expect(formatParitySummary({ runtime: 'node', bootDurationMs: 5, totalDurationMs: 9, checks: results }))
            .toBe('[runtime-parity:node] 1 of 2 parity checks passed, 1 skipped (boot 5ms, total 9ms).');
        expect(formatParitySummary({ runtime: 'bun', bootDurationMs: 5, totalDurationMs: 9, checks: [results[0]] }))
            .toBe('[runtime-parity:bun] All 1 parity checks passed (boot 5ms, total 9ms).');
    });

    test('keeps the original error of a check that fails inside the limit', async () => {
        const checks = [{ id: 'broken', title: 'Broken', run: async () => { throw new Error('assertion failed'); } }];

        await expect(runChecksWithLimit(checks, { checkTimeoutMs: 1_000 })).rejects.toThrow('assertion failed');
    });
});

describe('imports of the parity files', () => {
    // run-bun-checks and run-node-checks install the root dependencies only, so an import of a package that only tests/ holds
    // fails both runtime jobs. verifyCaptionImageDecode() loads these two modules of src/, which the root install runs.
    const SOURCE_MODULES = ['../../../src/fetch-patch.js', '../../../src/transformers.js'].map(file => fileURLToPath(new URL(file, import.meta.url)));
    const PARITY_FILES = ['../../runtime-parity.js', '../../support/util/runtime-parity-harness.js'];
    const parityPath = file => fileURLToPath(new URL(file, import.meta.url));

    function specifiersOf(file) {
        const source = fs.readFileSync(parityPath(file), 'utf8');
        const patterns = [/^\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/gm, /^\s*import\s*['"]([^'"]+)['"]/gm, /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g, /^\s*export\s[^'"]*?from\s*['"]([^'"]+)['"]/gm];
        return patterns.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1]));
    }

    test.each(PARITY_FILES)('%s imports only node built-ins, the other parity file and the two modules of src/ that the caption probe loads', (file) => {
        const specifiers = specifiersOf(file);
        const resolved = specifier => path.resolve(path.dirname(parityPath(file)), specifier);
        const isParityFile = specifier => specifier.startsWith('.') && PARITY_FILES.some(other => parityPath(other) === resolved(specifier));
        const isSourceModule = specifier => specifier.startsWith('.') && SOURCE_MODULES.includes(resolved(specifier));
        const allowed = specifier => specifier.startsWith('node:') || isParityFile(specifier) || isSourceModule(specifier);

        expect(specifiers.length).toBeGreaterThan(0);
        expect(specifiers.filter(specifier => !allowed(specifier))).toEqual([]);
    });
});
