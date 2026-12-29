import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SUPPORTED_RUNTIMES = Object.freeze(['bun', 'node']);
const DEFAULT_READY_TIMEOUT_MS = 120_000;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
const DEFAULT_CHECK_TIMEOUT_MS = 30_000;
const LOG_LINES_KEPT = 80;
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;]*[a-zA-Z]/;

// Valid 1x1 transparent PNG bytes, so image-metadata readers parse uploads without errors.
const MINIMAL_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// Deterministic 3x2 RGBA PNG: red, green, blue, white, black, and half-transparent blue.
const CAPTION_TEST_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAJUlEQVR4AQEaAOX/AP8AAP8A/wD/AAD//wD/////AAAA/wAA/4Ci9wx1JWtabAAAAABJRU5ErkJggg==';
const CAPTION_TEST_PNG_PIXELS = Object.freeze([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255,
    255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 255, 128,
]);

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function createMinimalPngBuffer() {
    return Buffer.from(MINIMAL_PNG_BASE64, 'base64');
}

export function resolveParityRuntime(runtime, env = process.env) {
    const candidate = String(runtime || env.SILLYBUNNY_PARITY_RUNTIME || (process.versions?.bun ? 'bun' : 'node'))
        .trim()
        .toLowerCase();
    if (!SUPPORTED_RUNTIMES.includes(candidate)) {
        throw new Error(`Unsupported parity runtime "${candidate}". Expected one of: ${SUPPORTED_RUNTIMES.join(', ')}.`);
    }
    return /** @type {'bun' | 'node'} */ (candidate);
}

export function buildServerLaunchSpec(runtime, {
    port,
    dataRoot,
    configPath = path.join(dataRoot, 'config.yaml'),
    extraArgs = [],
    nodePath = process.versions?.bun ? 'node' : process.execPath,
    bunPath = process.versions?.bun ? process.execPath : 'bun',
}) {
    const normalizedRuntime = resolveParityRuntime(runtime);
    const serverArgs = [
        'server.js',
        '--browserLaunchEnabled=false',
        '--port', String(port),
        '--dataRoot', dataRoot,
        '--configPath', configPath,
        ...extraArgs,
    ];

    if (normalizedRuntime === 'node') {
        return {
            command: nodePath,
            args: ['--no-warnings', ...serverArgs],
            configPath,
        };
    }

    return {
        command: bunPath,
        args: serverArgs,
        configPath,
    };
}

export function buildCaptionDecodeProbeSpec(runtime, {
    nodePath = process.versions?.bun ? 'node' : process.execPath,
    bunPath = process.versions?.bun ? process.execPath : 'bun',
} = {}) {
    const normalizedRuntime = resolveParityRuntime(runtime);
    const script = 'import { verifyCaptionImageDecode } from \'./tests/support/util/runtime-parity-harness.js\'; await verifyCaptionImageDecode();';

    if (normalizedRuntime === 'node') {
        return {
            command: nodePath,
            args: ['--no-warnings', '--input-type=module', '-e', script],
        };
    }

    return {
        command: bunPath,
        args: ['-e', script],
    };
}

export async function verifyCaptionImageDecode() {
    await import('../../../src/fetch-patch.js');
    const { getRawImage } = await import('../../../src/transformers.js');

    const decoded = await getRawImage(CAPTION_TEST_PNG_BASE64);
    assert.ok(decoded, 'Expected getRawImage() to decode the valid 3x2 PNG fixture');
    assert.equal(decoded.width, 3);
    assert.equal(decoded.height, 2);
    assert.equal(decoded.channels, 4);
    assert.deepEqual(Array.from(decoded.data), CAPTION_TEST_PNG_PIXELS);

    const resized = await decoded.resize(2, 2);
    assert.equal(resized.width, 2);
    assert.equal(resized.height, 2);
    assert.equal(resized.channels, 4);
    assert.equal(resized.data.length, 16);

    const invalidBase64 = Buffer.from('not-an-image', 'utf8').toString('base64');
    const rejected = await getRawImage(invalidBase64);
    assert.equal(rejected, null, 'Expected getRawImage() to return null for non-image bytes');
}

async function runCaptionDecodeProbe(runtime, {
    repositoryRoot = REPOSITORY_ROOT,
    timeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
    nodePath = process.versions?.bun ? 'node' : process.execPath,
    bunPath = process.versions?.bun ? process.execPath : 'bun',
} = {}) {
    const normalizedRuntime = resolveParityRuntime(runtime);
    const { command, args } = buildCaptionDecodeProbeSpec(normalizedRuntime, { nodePath, bunPath });

    await new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: repositoryRoot,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        let stdout = '';
        child.stdout?.on('data', chunk => { stdout += chunk.toString(); });
        child.stderr?.on('data', chunk => { stderr += chunk.toString(); });

        let settled = false;
        let timedOut = false;
        const finish = error => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        };

        const timer = setTimeout(() => {
            timedOut = true;
            void stopServerProcessTree(child).finally(() => {
                finish(new Error(`Caption decode probe under ${normalizedRuntime} timed out after ${timeoutMs} ms.`));
            });
        }, timeoutMs);
        timer.unref?.();

        child.once('error', error => {
            finish(new Error(`Failed to run caption decode probe under ${normalizedRuntime}: ${error.message}`));
        });
        child.once('close', (code, signal) => {
            if (timedOut) {
                return;
            }
            if (code === 0) {
                finish(null);
                return;
            }
            const output = (stderr || stdout).trim();
            finish(new Error(
                `Caption decode probe under ${normalizedRuntime} failed (code=${code}, signal=${signal})${output ? `: ${output}` : ''}`,
            ));
        });
    });
}

export function findFreePort() {
    return new Promise((resolve, reject) => {
        const listener = net.createServer();
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', () => {
            const address = listener.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            listener.close(error => (error ? reject(error) : resolve(port)));
        });
    });
}

export function extractCookieHeader(response) {
    const rawCookies = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);

    return rawCookies
        .map(cookie => String(cookie).split(';')[0].trim())
        .filter(Boolean)
        .join('; ');
}

export function mergeCookieHeaders(existingCookie, nextCookie) {
    const jar = new Map();
    for (const header of [existingCookie, nextCookie]) {
        for (const pair of String(header || '').split(';')) {
            const trimmed = pair.trim();
            if (!trimmed) {
                continue;
            }
            const separator = trimmed.indexOf('=');
            if (separator <= 0) {
                continue;
            }
            jar.set(trimmed.slice(0, separator).trim(), trimmed.slice(separator + 1).trim());
        }
    }
    return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

/**
 * Encodes a single-file multipart/form-data payload without runtime-specific FormData quirks.
 * @param {{ fieldName: string, fileName: string, contentType: string, content: Buffer, boundary?: string }} options Multipart file entry
 * @returns {{ body: Buffer, contentType: string }}
 */
export function buildMultipartFileBody({
    fieldName,
    fileName,
    contentType,
    content,
    boundary = `----SillyBunnyParity${Date.now().toString(16)}`,
}) {
    const header = Buffer.from(
        `--${boundary}\r\n`
        + `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\n`
        + `Content-Type: ${contentType}\r\n\r\n`,
        'utf8',
    );
    const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    return {
        body: Buffer.concat([header, content, footer]),
        contentType: `multipart/form-data; boundary=${boundary}`,
    };
}

export function buildGzipJsonBody(payload) {
    const rawBytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const body = gzipSync(rawBytes);
    return {
        body,
        rawBytes,
        headers: {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
        },
    };
}

export function parseSseStreamText(rawText) {
    const chunks = [];
    let done = false;

    for (const rawLine of String(rawText).split(/\r?\n/)) {
        if (!rawLine.startsWith('data:')) {
            continue;
        }
        const payload = rawLine.slice(5).trim();
        if (!payload) {
            continue;
        }
        if (payload === '[DONE]') {
            done = true;
            continue;
        }
        const parsed = JSON.parse(payload);
        const delta = parsed?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') {
            chunks.push(delta);
        }
    }

    return {
        text: chunks.join(''),
        done,
        chunks,
    };
}

export function formatLogTail(lines, maxLines = LOG_LINES_KEPT) {
    if (!Array.isArray(lines) || lines.length === 0) {
        return '(no server output captured)';
    }
    return lines.slice(-maxLines).join('\n');
}

/**
 * Puts the log of a boot security scenario beside the main server log, named after the scenario, so that a job which
 * collects `<main log base>*` keeps one log per scenario.
 * @param {string} logFilePath Path of the main server log, or an empty string for no log files
 * @param {string} scenarioId
 * @returns {string}
 */
export function buildScenarioLogPath(logFilePath, scenarioId) {
    if (!logFilePath) {
        return '';
    }
    const { dir, name, ext } = path.parse(logFilePath);
    return path.join(dir, `${name}-${scenarioId}${ext}`);
}

// The caption decode probe starts a second runtime and imports the image stack, which takes seconds to start.
const CAPTION_PROBE_MIN_TIMEOUT_MS = 5_000;
const CAPTION_PROBE_RESERVE_MS = 2_000;

/**
 * Returns the time the caption decode probe may use inside the time limit of its check, or null when it is too short
 * for a probe to finish.
 * @param {number} checkTimeoutMs
 * @param {number} elapsedMs
 * @returns {number | null}
 */
export function resolveCaptionProbeTimeoutMs(checkTimeoutMs, elapsedMs) {
    const remainingMs = checkTimeoutMs - elapsedMs - CAPTION_PROBE_RESERVE_MS;
    return remainingMs >= CAPTION_PROBE_MIN_TIMEOUT_MS ? remainingMs : null;
}

export function isPathInsideDirectory(parentDir, targetPath) {
    const relative = path.relative(path.resolve(parentDir), path.resolve(targetPath));
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function resolveTempDirectory() {
    try {
        return fs.realpathSync.native(os.tmpdir());
    } catch {
        return os.tmpdir();
    }
}

/**
 * Clears and unrefs the race timer as soon as either branch settles so resolved checks never hold the event loop open.
 * @template T, U
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {() => U} onTimeout
 * @returns {Promise<T | U>}
 */
async function raceWithTimeout(promise, timeoutMs, onTimeout) {
    let timer = null;
    try {
        return await Promise.race([
            promise,
            new Promise((resolve, reject) => {
                timer = setTimeout(() => {
                    try {
                        resolve(onTimeout());
                    } catch (error) {
                        reject(error);
                    }
                }, timeoutMs);
                timer.unref?.();
            }),
        ]);
    } finally {
        if (timer !== null) {
            clearTimeout(timer);
        }
    }
}

async function stopServerProcessTree(child, graceTimeoutMs = 5_000) {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
        return;
    }

    const exitPromise = new Promise(resolve => {
        child.once('exit', () => resolve());
    });

    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        await raceWithTimeout(exitPromise, 2_000, () => undefined);
        return;
    }

    // Detached POSIX spawns own their process group, so negative PID stops both supervisor and server child.
    const signalTarget = signal => {
        try {
            process.kill(-child.pid, signal);
        } catch {
            try {
                child.kill(signal);
            } catch {
                // Process already exited.
            }
        }
    };

    signalTarget('SIGTERM');
    const exitedGracefully = await raceWithTimeout(
        exitPromise.then(() => true),
        graceTimeoutMs,
        () => false,
    );

    if (!exitedGracefully && child.exitCode === null) {
        signalTarget('SIGKILL');
        await raceWithTimeout(exitPromise, 2_000, () => undefined);
    }
}

/**
 * Starts the real SillyBunny server on an ephemeral loopback port with a throwaway temp data root.
 * @param {{
 *   runtime: 'bun' | 'node',
 *   repositoryRoot?: string,
 *   readyTimeoutMs?: number,
 *   logFilePath?: string,
 *   configYaml?: string,
 *   extraArgs?: string[],
 *   readyHeaders?: Record<string, string>,
 *   nodePath?: string,
 *   bunPath?: string,
 * }} options Launch options
 * @returns {Promise<{
 *   runtime: 'bun' | 'node',
 *   repositoryRoot: string,
 *   nodePath: string,
 *   bunPath: string,
 *   port: number,
 *   baseUrl: string,
 *   dataRoot: string,
 *   configPath: string,
 *   bootDurationMs: number,
 *   getLogTail: () => string,
 *   stop: () => Promise<void>,
 * }>}
 */
async function startParityServer({
    runtime,
    repositoryRoot = REPOSITORY_ROOT,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    logFilePath = '',
    configYaml = '',
    extraArgs = [],
    readyHeaders = {},
    nodePath = process.versions?.bun ? 'node' : process.execPath,
    bunPath = process.versions?.bun ? process.execPath : 'bun',
}) {
    const normalizedRuntime = resolveParityRuntime(runtime);
    const port = await findFreePort();
    const dataRoot = fs.mkdtempSync(path.join(resolveTempDirectory(), `sillybunny-parity-${normalizedRuntime}-`));
    const { command, args, configPath } = buildServerLaunchSpec(normalizedRuntime, {
        port,
        dataRoot,
        extraArgs,
        nodePath,
        bunPath,
    });
    if (configYaml) {
        fs.writeFileSync(configPath, configYaml, 'utf8');
    }
    const baseUrl = `http://127.0.0.1:${port}`;

    let logStream = null;
    if (logFilePath) {
        fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
        logStream = fs.createWriteStream(logFilePath, { flags: 'w' });
    }

    const logLines = [];
    const appendOutput = chunk => {
        const text = chunk.toString();
        if (logStream) {
            logStream.write(text);
        }
        for (const line of text.split(/\r?\n/)) {
            if (line) {
                logLines.push(line);
            }
        }
        if (logLines.length > LOG_LINES_KEPT) {
            logLines.splice(0, logLines.length - LOG_LINES_KEPT);
        }
    };

    const startedAt = Date.now();
    const child = spawn(command, args, {
        cwd: repositoryRoot,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            SILLYBUNNY_LAUNCHER: '1',
            SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH: '1',
        },
    });

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    let spawnError = null;
    child.on('error', error => {
        spawnError = error;
    });

    let stopped = false;
    const stop = async () => {
        if (stopped) {
            return;
        }
        stopped = true;
        try {
            await stopServerProcessTree(child);
        } finally {
            if (logStream) {
                await new Promise(resolve => logStream.end(resolve));
            }
            try {
                // Windows releases SQLite and log file handles shortly after process exit.
                fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
            } catch (error) {
                console.warn(`Could not remove parity temp data root ${dataRoot}: ${error.message}`);
            }
        }
    };

    try {
        const deadline = Date.now() + readyTimeoutMs;
        while (Date.now() < deadline) {
            if (spawnError) {
                throw new Error(`Failed to spawn ${normalizedRuntime} server (${command}): ${spawnError.message}`);
            }
            if (child.exitCode !== null || child.signalCode !== null) {
                throw new Error(
                    `${normalizedRuntime} server exited before becoming ready (code=${child.exitCode}, signal=${child.signalCode}).\n`
                    + `${formatLogTail(logLines)}`,
                );
            }
            const ready = await fetch(`${baseUrl}/csrf-token`, {
                headers: readyHeaders,
                signal: AbortSignal.timeout(2_000),
            }).then(response => response.ok, () => false);
            if (ready) {
                return {
                    runtime: normalizedRuntime,
                    repositoryRoot,
                    nodePath,
                    bunPath,
                    port,
                    baseUrl,
                    dataRoot,
                    configPath,
                    bootDurationMs: Date.now() - startedAt,
                    getLogTail: () => formatLogTail(logLines),
                    stop,
                };
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }

        throw new Error(
            `${normalizedRuntime} server did not become ready within ${readyTimeoutMs / 1000}s.\n`
            + `${formatLogTail(logLines)}`,
        );
    } catch (error) {
        await stop();
        throw error;
    }
}

/**
 * Starts a local fake OpenAI-compatible upstream HTTP server on 127.0.0.1 for streamed and cancelled checks.
 * Never makes external network requests.
 * @returns {Promise<{
 *   port: number,
 *   baseUrl: string,
 *   requests: Array<{ method: string, url: string, body: any }>,
 *   waitForNextSilentClose: () => Promise<{ closed: boolean }>,
 *   close: () => Promise<void>,
 * }>}
 */
export async function startFakeUpstreamServer() {
    const requests = [];
    const activeResponses = new Set();
    let pendingCloseResolvers = [];

    const resolveCloseWaiters = () => {
        for (const resolve of pendingCloseResolvers.splice(0)) {
            resolve({ closed: true });
        }
    };

    const server = http.createServer((request, response) => {
        const chunks = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            let parsedBody = {};
            try {
                parsedBody = rawBody ? JSON.parse(rawBody) : {};
            } catch {
                response.writeHead(400, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
                return;
            }

            requests.push({
                method: request.method,
                url: request.url,
                body: parsedBody,
            });

            if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
                response.writeHead(404, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ error: { message: 'Not found' } }));
                return;
            }

            if (parsedBody.model === 'parity-cancel-silent') {
                activeResponses.add(response);
                response.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                });
                response.write('data: {"choices":[{"delta":{"content":"First chunk"}}]}\n\n');

                let closed = false;
                const handleClosed = () => {
                    if (closed) {
                        return;
                    }
                    closed = true;
                    activeResponses.delete(response);
                    if (!response.writableEnded) {
                        response.end();
                    }
                    resolveCloseWaiters();
                };

                // Stay silent after the first chunk so disconnect detection cannot rely on a broken pipe from later writes.
                request.on('close', handleClosed);
                response.on('close', handleClosed);
                request.socket?.on('close', handleClosed);
                return;
            }

            if (parsedBody.model === 'parity-stream-model') {
                const deltas = ['Hello ', 'from ', 'parity!'];
                response.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                });

                let index = 0;
                const writeNext = () => {
                    if (response.destroyed || response.writableEnded) {
                        return;
                    }
                    if (index < deltas.length) {
                        const content = deltas[index++];
                        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
                        const timer = setTimeout(writeNext, 20);
                        timer.unref?.();
                        return;
                    }
                    response.write('data: [DONE]\n\n');
                    response.end();
                };
                writeNext();
                return;
            }

            if (parsedBody.model === 'parity-nonstream-model') {
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({
                    id: 'chatcmpl-parity-nonstream',
                    object: 'chat.completion',
                    model: parsedBody.model,
                    choices: [{
                        index: 0,
                        message: { role: 'assistant', content: 'Hello from non-streaming parity!' },
                        finish_reason: 'stop',
                    }],
                }));
                return;
            }

            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({
                choices: [{ message: { role: 'assistant', content: 'ok' } }],
            }));
        });
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    return {
        port,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        requests,
        waitForNextSilentClose: () => new Promise(resolve => {
            pendingCloseResolvers.push(resolve);
        }),
        close: async () => {
            for (const response of activeResponses) {
                if (!response.writableEnded) {
                    response.end();
                }
            }
            activeResponses.clear();
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(() => resolve()));
        },
    };
}

async function fetchCsrfSession(baseUrl, extraHeaders = {}) {
    const response = await fetch(`${baseUrl}/csrf-token`, { headers: extraHeaders });
    assert.equal(response.status, 200, `GET /csrf-token returned ${response.status}`);
    const cookie = extractCookieHeader(response);
    const cacheControl = response.headers.get('cache-control') || '';
    const payload = await response.json();
    const token = String(payload?.token ?? '');
    assert.ok(token.length >= 32 && token !== 'disabled', `Expected real CSRF token, got "${token}"`);
    assert.ok(cookie.length > 0, 'Expected GET /csrf-token to set session cookies');
    assert.ok(cacheControl.includes('no-store'), `Expected no-store Cache-Control header, got "${cacheControl}"`);
    return { token, cookie, cacheControl };
}

async function readUntil(reader, predicate, timeoutMs = 5_000) {
    const decoder = new TextDecoder();
    let collected = '';
    const deadline = Date.now() + timeoutMs;

    while (!predicate(collected)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            throw new Error(`Timed out waiting for streamed chunk. Received so far: ${JSON.stringify(collected)}`);
        }
        const next = await raceWithTimeout(reader.read(), remaining, () => {
            throw new Error('Stream read timed out');
        });
        if (next.done) {
            break;
        }
        collected += decoder.decode(next.value, { stream: true });
    }

    return collected;
}

async function runParityChecks(server, upstream, { onCheckPass = null, checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS } = {}) {
    /** @type {{ token: string, cookie: string } | null} */
    let session = null;

    const authHeaders = (extra = {}) => ({
        Cookie: session.cookie,
        'X-CSRF-Token': session.token,
        ...extra,
    });

    const checks = [
        {
            id: 'security-tokens',
            title: 'Security tokens (CSRF)',
            run: async () => {
                const indexResponse = await fetch(`${server.baseUrl}/`);
                assert.equal(indexResponse.status, 200, `GET / returned ${indexResponse.status}`);
                const indexHtml = await indexResponse.text();
                assert.ok(indexHtml.includes('<html') || indexHtml.includes('<!DOCTYPE html'), 'GET / did not serve HTML');

                session = await fetchCsrfSession(server.baseUrl);

                const missingToken = await fetch(`${server.baseUrl}/api/ping`, { method: 'POST' });
                assert.equal(missingToken.status, 403, `POST without CSRF token returned ${missingToken.status}`);
                const missingBody = await missingToken.text();
                assert.ok(missingBody.includes('Invalid CSRF token'), `Unexpected missing-CSRF body: ${JSON.stringify(missingBody)}`);
                assert.equal(ANSI_ESCAPE_PATTERN.test(missingBody), false, 'CSRF error response leaked ANSI control codes');

                const cookieOnly = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: { Cookie: session.cookie },
                });
                assert.equal(cookieOnly.status, 403, `POST with session cookie but no CSRF header returned ${cookieOnly.status}`);

                const wrongToken = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: {
                        Cookie: session.cookie,
                        'X-CSRF-Token': '0'.repeat(session.token.length),
                    },
                });
                assert.equal(wrongToken.status, 403, `POST with wrong CSRF token returned ${wrongToken.status}`);
                const wrongBody = await wrongToken.text();
                assert.ok(wrongBody.includes('Invalid CSRF token'), `Unexpected wrong-CSRF body: ${JSON.stringify(wrongBody)}`);

                const validToken = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: authHeaders(),
                });
                assert.equal(validToken.status, 204, `POST /api/ping with valid CSRF token returned ${validToken.status}`);
            },
        },
        {
            id: 'forwarded-whitelist',
            title: 'Forwarded IP whitelist enforcement',
            run: async () => {
                const blockedIndex = await fetch(`${server.baseUrl}/`, {
                    headers: { 'X-Forwarded-For': '203.0.113.9' },
                });
                assert.equal(blockedIndex.status, 403, `GET / with unlisted X-Forwarded-For returned ${blockedIndex.status}`);
                await blockedIndex.body?.cancel();

                const blockedApi = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: authHeaders({ 'X-Forwarded-For': '203.0.113.9' }),
                });
                assert.equal(blockedApi.status, 403, `POST /api/ping with unlisted X-Forwarded-For returned ${blockedApi.status}`);
                await blockedApi.body?.cancel();

                const allowedLoopback = await fetch(`${server.baseUrl}/`);
                assert.equal(allowedLoopback.status, 200, `GET / from loopback after forwarded block returned ${allowedLoopback.status}`);
                await allowedLoopback.body?.cancel();
            },
        },
        {
            id: 'request-bodies',
            title: 'Request bodies',
            run: async () => {
                const unicodeName = 'parity-café-テスト.txt';
                const parsedResponse = await fetch(`${server.baseUrl}/api/files/sanitize-filename`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ fileName: unicodeName }),
                });
                assert.equal(parsedResponse.status, 200, `POST /api/files/sanitize-filename returned ${parsedResponse.status}`);
                assert.deepEqual(await parsedResponse.json(), { fileName: unicodeName });

                const formBodyResponse = await fetch(`${server.baseUrl}/api/files/sanitize-filename`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
                    body: new URLSearchParams({ fileName: 'parity-urlencoded.txt' }).toString(),
                });
                assert.equal(formBodyResponse.status, 200, `URL-encoded POST returned ${formBodyResponse.status}`);
                assert.deepEqual(await formBodyResponse.json(), { fileName: 'parity-urlencoded.txt' });

                // Exceed Express's default 100 KB JSON limit to verify SillyBunny's raised JSON limit on both runtimes.
                const largePayloadText = `${'SillyBunny-parity-body-テスト-'.repeat(8_000)}END`;
                const largeBuffer = Buffer.from(largePayloadText, 'utf8');
                assert.ok(largeBuffer.length > 200_000, 'Large JSON test payload must exceed 200 KB');

                const largeUploadResponse = await fetch(`${server.baseUrl}/api/files/upload`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        name: 'parity-large-body.txt',
                        data: largeBuffer.toString('base64'),
                    }),
                });
                assert.equal(largeUploadResponse.status, 200, `Large JSON upload returned ${largeUploadResponse.status}`);
                const largeUploadJson = await largeUploadResponse.json();
                assert.equal(largeUploadJson.path, '/user/files/parity-large-body.txt');

                const servedLarge = await fetch(`${server.baseUrl}${largeUploadJson.path}`, {
                    headers: { Cookie: session.cookie },
                });
                assert.equal(servedLarge.status, 200, `GET ${largeUploadJson.path} returned ${servedLarge.status}`);
                const servedBytes = Buffer.from(await servedLarge.arrayBuffer());
                assert.ok(servedBytes.equals(largeBuffer), 'Large JSON-uploaded file bytes did not round-trip intact');

                const malformedResponse = await fetch(`${server.baseUrl}/api/files/sanitize-filename`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: '{"fileName": "broken',
                });
                assert.equal(malformedResponse.status, 400, `Malformed JSON returned ${malformedResponse.status}`);
                const malformedText = await malformedResponse.text();
                assert.equal(malformedText.includes('SyntaxError'), false, 'Malformed JSON response leaked internal error details');

                const healthAfterBadJson = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: authHeaders(),
                });
                assert.equal(healthAfterBadJson.status, 204, 'Server did not stay healthy after invalid JSON body');
            },
        },
        {
            id: 'gzip-request-body',
            title: 'Gzip-encoded JSON request body',
            run: async () => {
                const characterName = 'ParityGzipChar';
                const avatarUrl = `${characterName}.png`;
                const fileName = 'parity-gzip-roundtrip-chat';
                const repeatedMessage = `${'Compressed parity body line with café-テスト. '.repeat(120)}END`;
                const gzipChat = [
                    {
                        user_name: 'ParityUser',
                        character_name: characterName,
                        create_date: '2026-11-29@00h00m00s',
                        chat_metadata: {
                            parity_marker: 'parity-gzip-chat-save',
                            note: 'café-テスト',
                        },
                    },
                    {
                        name: characterName,
                        is_user: false,
                        is_system: false,
                        send_date: '2026-11-29T00:00:01.000Z',
                        mes: repeatedMessage,
                        extra: { api: 'custom', model: 'parity-nonstream-model' },
                    },
                ];

                const compressedSave = buildGzipJsonBody({
                    ch_name: characterName,
                    file_name: fileName,
                    avatar_url: avatarUrl,
                    chat: gzipChat,
                });
                assert.ok(
                    compressedSave.body.length < compressedSave.rawBytes.length,
                    'Gzip-encoded JSON body did not compress smaller than raw JSON',
                );

                const saveResponse = await fetch(`${server.baseUrl}/api/chats/save`, {
                    method: 'POST',
                    headers: authHeaders(compressedSave.headers),
                    body: compressedSave.body,
                });
                assert.equal(saveResponse.status, 200, `Gzipped POST /api/chats/save returned ${saveResponse.status}`);
                const saveResult = await saveResponse.json();
                assert.equal(saveResult.ok, true);
                assert.ok(typeof saveResult.integrity === 'string' && saveResult.integrity.length > 0, 'Missing integrity token on gzipped chat save');

                const chatFilePath = path.join(server.dataRoot, 'default-user', 'chats', characterName, `${fileName}.jsonl`);
                assert.ok(isPathInsideDirectory(server.dataRoot, chatFilePath), 'Gzip-saved chat escaped temp dataRoot');
                assert.ok(fs.existsSync(chatFilePath), `Expected gzip-saved chat file at ${chatFilePath}`);

                const compressedReload = buildGzipJsonBody({
                    ch_name: characterName,
                    file_name: fileName,
                    avatar_url: avatarUrl,
                });
                const reloadResponse = await fetch(`${server.baseUrl}/api/chats/get`, {
                    method: 'POST',
                    headers: authHeaders(compressedReload.headers),
                    body: compressedReload.body,
                });
                assert.equal(reloadResponse.status, 200, `Gzipped POST /api/chats/get returned ${reloadResponse.status}`);
                const reloaded = await reloadResponse.json();
                assert.equal(Array.isArray(reloaded), true);
                assert.equal(reloaded.length, gzipChat.length);
                assert.equal(reloaded[0].chat_metadata.parity_marker, 'parity-gzip-chat-save');
                assert.equal(reloaded[0].chat_metadata.note, 'café-テスト');
                assert.equal(reloaded[0].chat_metadata.integrity, saveResult.integrity);
                assert.equal(reloaded[1].mes, repeatedMessage);
            },
        },
        {
            id: 'file-uploads',
            title: 'File uploads',
            run: async () => {
                const pngBytes = createMinimalPngBuffer();
                const fileName = 'parity-upload.png';
                const multipart = buildMultipartFileBody({
                    fieldName: 'avatar',
                    fileName,
                    contentType: 'image/png',
                    content: pngBytes,
                });

                const uploadResponse = await fetch(`${server.baseUrl}/api/backgrounds/upload`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': multipart.contentType }),
                    body: multipart.body,
                });
                assert.equal(uploadResponse.status, 200, `POST /api/backgrounds/upload returned ${uploadResponse.status}`);
                assert.equal(await uploadResponse.text(), fileName);

                const storedPath = path.join(server.dataRoot, 'default-user', 'backgrounds', fileName);
                assert.ok(isPathInsideDirectory(server.dataRoot, storedPath), 'Uploaded file escaped temp dataRoot');
                assert.ok(fs.existsSync(storedPath), `Expected uploaded file at ${storedPath}`);
                assert.ok(fs.readFileSync(storedPath).equals(pngBytes), 'Stored background file bytes differ from upload');

                const uploadsTempDir = path.join(server.dataRoot, '_uploads');
                if (fs.existsSync(uploadsTempDir)) {
                    const leftovers = fs.readdirSync(uploadsTempDir);
                    assert.deepEqual(leftovers, [], `Multer temp upload was not cleaned up: ${leftovers.join(', ')}`);
                }

                const served = await fetch(`${server.baseUrl}/backgrounds/${fileName}`, {
                    headers: { Cookie: session.cookie },
                });
                assert.equal(served.status, 200, `GET /backgrounds/${fileName} returned ${served.status}`);
                assert.ok(String(served.headers.get('content-type') || '').includes('image/png'));
                const servedBytes = Buffer.from(await served.arrayBuffer());
                assert.ok(servedBytes.equals(pngBytes), 'Served background bytes did not match uploaded PNG');
            },
        },
        {
            id: 'chat-save-reload',
            title: 'Saving and reloading a chat',
            run: async () => {
                const characterName = 'ParityChar';
                const avatarUrl = `${characterName}.png`;
                const fileName = 'parity-roundtrip-chat';
                const initialChat = [
                    {
                        user_name: 'ParityUser',
                        character_name: characterName,
                        create_date: '2026-11-27@00h00m00s',
                        chat_metadata: {
                            parity_marker: 'parity-chat-save',
                            note: 'café-テスト',
                        },
                    },
                    {
                        name: characterName,
                        is_user: false,
                        is_system: false,
                        send_date: '2026-11-27T00:00:01.000Z',
                        mes: 'Greetings from the parity check.',
                        extra: { api: 'custom', model: 'parity-stream-model' },
                    },
                    {
                        name: 'ParityUser',
                        is_user: true,
                        is_system: false,
                        send_date: '2026-11-27T00:00:02.000Z',
                        mes: 'Line 1\nLine 2 — "quoted" & テスト',
                        extra: {},
                    },
                ];

                const saveResponse = await fetch(`${server.baseUrl}/api/chats/save`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        ch_name: characterName,
                        file_name: fileName,
                        avatar_url: avatarUrl,
                        chat: initialChat,
                    }),
                });
                assert.equal(saveResponse.status, 200, `POST /api/chats/save returned ${saveResponse.status}`);
                const saveResult = await saveResponse.json();
                assert.equal(saveResult.ok, true);
                assert.ok(typeof saveResult.integrity === 'string' && saveResult.integrity.length > 0, 'Missing integrity token on chat save');

                const chatFilePath = path.join(server.dataRoot, 'default-user', 'chats', characterName, `${fileName}.jsonl`);
                assert.ok(isPathInsideDirectory(server.dataRoot, chatFilePath), 'Saved chat escaped temp dataRoot');
                assert.ok(fs.existsSync(chatFilePath), `Expected saved chat file at ${chatFilePath}`);

                const reloadResponse = await fetch(`${server.baseUrl}/api/chats/get`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        ch_name: characterName,
                        file_name: fileName,
                        avatar_url: avatarUrl,
                    }),
                });
                assert.equal(reloadResponse.status, 200, `POST /api/chats/get returned ${reloadResponse.status}`);
                const reloaded = await reloadResponse.json();
                assert.equal(Array.isArray(reloaded), true);
                assert.equal(reloaded.length, initialChat.length);
                assert.equal(reloaded[0].user_name, 'ParityUser');
                assert.equal(reloaded[0].character_name, characterName);
                assert.equal(reloaded[0].chat_metadata.parity_marker, 'parity-chat-save');
                assert.equal(reloaded[0].chat_metadata.note, 'café-テスト');
                assert.equal(reloaded[0].chat_metadata.integrity, saveResult.integrity);
                assert.equal(reloaded[1].mes, initialChat[1].mes);
                assert.equal(reloaded[2].mes, initialChat[2].mes);

                const appendedMessage = {
                    name: characterName,
                    is_user: false,
                    is_system: false,
                    send_date: '2026-11-27T00:00:03.000Z',
                    mes: 'Follow-up saved with integrity.',
                    extra: { api: 'custom' },
                };
                const secondSave = await fetch(`${server.baseUrl}/api/chats/save`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        ch_name: characterName,
                        file_name: fileName,
                        avatar_url: avatarUrl,
                        chat: [...reloaded, appendedMessage],
                    }),
                });
                assert.equal(secondSave.status, 200, `Second POST /api/chats/save returned ${secondSave.status}`);
                const secondSaveResult = await secondSave.json();
                assert.equal(secondSaveResult.ok, true);
                assert.notEqual(secondSaveResult.integrity, saveResult.integrity);

                const secondReload = await fetch(`${server.baseUrl}/api/chats/get`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        ch_name: characterName,
                        file_name: fileName,
                        avatar_url: avatarUrl,
                    }),
                });
                assert.equal(secondReload.status, 200);
                const reloadedAgain = await secondReload.json();
                assert.equal(reloadedAgain.length, 4);
                assert.equal(reloadedAgain[3].mes, appendedMessage.mes);
                assert.equal(reloadedAgain[0].chat_metadata.integrity, secondSaveResult.integrity);
            },
        },
        {
            id: 'non-streamed-generation',
            title: 'Non-streaming generation',
            run: async () => {
                const requestCountBefore = upstream.requests.length;
                const promptMessages = [{ role: 'user', content: 'Return a non-streaming greeting' }];
                const response = await fetch(`${server.baseUrl}/api/backends/chat-completions/generate`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        chat_completion_source: 'custom',
                        custom_url: upstream.baseUrl,
                        model: 'parity-nonstream-model',
                        messages: promptMessages,
                        stream: false,
                    }),
                });
                assert.equal(response.status, 200, `Non-streaming generation returned ${response.status}`);
                assert.ok(
                    String(response.headers.get('content-type') || '').includes('application/json'),
                    `Expected JSON response for non-streaming generation, got "${response.headers.get('content-type')}"`,
                );

                const completion = await response.json();
                assert.equal(completion.id, 'chatcmpl-parity-nonstream');
                assert.equal(completion.model, 'parity-nonstream-model');
                assert.equal(completion.choices?.[0]?.message?.role, 'assistant');
                assert.equal(completion.choices?.[0]?.message?.content, 'Hello from non-streaming parity!');
                assert.equal(completion.choices?.[0]?.finish_reason, 'stop');

                const upstreamRequest = upstream.requests[requestCountBefore];
                assert.ok(upstreamRequest, 'Fake upstream did not receive non-streaming generation request');
                assert.equal(upstreamRequest.body.model, 'parity-nonstream-model');
                assert.equal(upstreamRequest.body.stream, false);
                assert.deepEqual(upstreamRequest.body.messages, promptMessages);
            },
        },
        {
            id: 'streamed-generation',
            title: 'Streamed generation',
            run: async () => {
                const requestCountBefore = upstream.requests.length;
                const response = await fetch(`${server.baseUrl}/api/backends/chat-completions/generate`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        chat_completion_source: 'custom',
                        custom_url: upstream.baseUrl,
                        model: 'parity-stream-model',
                        messages: [{ role: 'user', content: 'Stream a greeting' }],
                        stream: true,
                    }),
                });
                assert.equal(response.status, 200, `Streamed generation returned ${response.status}`);
                assert.ok(response.body, 'Streamed generation response had no body stream');

                const rawSse = await response.text();
                const parsed = parseSseStreamText(rawSse);
                assert.equal(parsed.text, 'Hello from parity!');
                assert.equal(parsed.done, true, 'Streamed generation did not emit [DONE]');
                assert.deepEqual(parsed.chunks, ['Hello ', 'from ', 'parity!']);

                const upstreamRequest = upstream.requests[requestCountBefore];
                assert.ok(upstreamRequest, 'Fake upstream did not receive streamed generation request');
                assert.equal(upstreamRequest.body.model, 'parity-stream-model');
                assert.equal(upstreamRequest.body.stream, true);
                assert.deepEqual(upstreamRequest.body.messages, [{ role: 'user', content: 'Stream a greeting' }]);
            },
        },
        {
            id: 'cancelled-generation',
            title: 'Cancelled generation',
            run: async () => {
                const directClosedPromise = upstream.waitForNextSilentClose();
                const abortController = new AbortController();
                const directResponse = await fetch(`${server.baseUrl}/api/backends/chat-completions/generate`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        chat_completion_source: 'custom',
                        custom_url: upstream.baseUrl,
                        model: 'parity-cancel-silent',
                        messages: [{ role: 'user', content: 'Abort direct stream' }],
                        stream: true,
                    }),
                    signal: abortController.signal,
                });
                assert.equal(directResponse.status, 200, `Direct cancel stream returned ${directResponse.status}`);
                const directReader = directResponse.body.getReader();
                const firstDirectChunk = await readUntil(directReader, text => text.includes('First chunk'));
                assert.ok(firstDirectChunk.includes('First chunk'));

                abortController.abort();
                await directReader.cancel().catch(() => undefined);
                const directCloseOutcome = await raceWithTimeout(
                    directClosedPromise,
                    DEFAULT_CANCEL_TIMEOUT_MS,
                    () => ({ closed: false }),
                );
                assert.equal(directCloseOutcome.closed, true, 'Client disconnect did not propagate abort to upstream within 5s');

                const resumableClosedPromise = upstream.waitForNextSilentClose();
                const generationId = 'parity_cancel_resumable_001';
                const resumableResponse = await fetch(`${server.baseUrl}/api/backends/chat-completions/generate`, {
                    method: 'POST',
                    headers: authHeaders({
                        'Content-Type': 'application/json',
                        'X-Generation-Id': generationId,
                    }),
                    body: JSON.stringify({
                        chat_completion_source: 'custom',
                        custom_url: upstream.baseUrl,
                        model: 'parity-cancel-silent',
                        messages: [{ role: 'user', content: 'Cancel resumable stream' }],
                        stream: true,
                    }),
                });
                assert.equal(resumableResponse.status, 200, `Resumable cancel stream returned ${resumableResponse.status}`);
                const resumableReader = resumableResponse.body.getReader();
                const firstResumableChunk = await readUntil(resumableReader, text => text.includes('First chunk'));
                assert.ok(firstResumableChunk.includes('First chunk'));

                const cancelResponse = await fetch(`${server.baseUrl}/api/resumable-generations/cancel`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ id: generationId }),
                });
                assert.equal(cancelResponse.status, 204, `POST /api/resumable-generations/cancel returned ${cancelResponse.status}`);

                const resumableCloseOutcome = await raceWithTimeout(
                    resumableClosedPromise,
                    DEFAULT_CANCEL_TIMEOUT_MS,
                    () => ({ closed: false }),
                );
                assert.equal(resumableCloseOutcome.closed, true, 'Resumable cancel did not propagate abort to upstream within 5s');

                const tailRead = await raceWithTimeout(
                    resumableReader.read().then(result => result.done),
                    DEFAULT_CANCEL_TIMEOUT_MS,
                    () => false,
                );
                await resumableReader.cancel().catch(() => undefined);
                assert.equal(tailRead, true, 'Cancelled resumable response stream did not close on the client side');

                const healthAfterCancel = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: authHeaders(),
                });
                assert.equal(healthAfterCancel.status, 204, 'Server did not remain healthy after cancelled generations');
            },
        },
        {
            id: 'caption-image-decode',
            title: 'Caption route and image decoding',
            run: async () => {
                const checkStartedAt = Date.now();
                const missingImage = await fetch(`${server.baseUrl}/api/extra/caption`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({}),
                });
                assert.equal(missingImage.status, 400, `POST /api/extra/caption without image returned ${missingImage.status}`);
                await missingImage.body?.cancel();

                const invalidImage = await fetch(`${server.baseUrl}/api/extra/caption`, {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ image: Buffer.from('not-an-image', 'utf8').toString('base64') }),
                });
                assert.equal(invalidImage.status, 400, `POST /api/extra/caption with invalid bytes returned ${invalidImage.status}`);
                await invalidImage.body?.cancel();

                const healthAfterCaption = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: authHeaders(),
                });
                assert.equal(healthAfterCaption.status, 204, 'Server did not stay healthy after rejected caption requests');
                await healthAfterCaption.body?.cancel();

                const elapsedMs = Date.now() - checkStartedAt;
                const probeTimeoutMs = resolveCaptionProbeTimeoutMs(checkTimeoutMs, elapsedMs);
                if (probeTimeoutMs === null) {
                    return { skipped: `caption decode probe: less than ${CAPTION_PROBE_MIN_TIMEOUT_MS} ms of the ${checkTimeoutMs} ms check limit are left for it` };
                }
                await runCaptionDecodeProbe(server.runtime, {
                    repositoryRoot: server.repositoryRoot || REPOSITORY_ROOT,
                    timeoutMs: probeTimeoutMs,
                    nodePath: server.nodePath,
                    bunPath: server.bunPath,
                });
            },
        },
    ];

    return await runChecksWithLimit(checks, { checkTimeoutMs, onCheckPass });
}

/**
 * Runs checks in order. A check that has not settled after `checkTimeoutMs` fails the run with its name, so a hung
 * request surfaces as a named failure instead of using up the whole job timeout.
 * A check that returns `{ skipped: reason }` did not run all of its work. Its result carries `skipped`, so a report
 * shows a skip, not a pass.
 * @param {Array<{ id: string, title: string, run: () => Promise<void | { skipped: string }> }>} checks
 * @param {{ checkTimeoutMs?: number, onCheckPass?: ((result: { id: string, title: string, durationMs: number, skipped?: string }) => void) | null }} [options]
 * `onCheckPass` runs for every check that did not fail, skipped ones included.
 * @returns {Promise<Array<{ id: string, title: string, durationMs: number, skipped?: string }>>}
 */
export async function runChecksWithLimit(checks, { checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS, onCheckPass = null } = {}) {
    const results = [];
    for (const check of checks) {
        const startedAt = Date.now();
        const outcome = await raceWithTimeout(check.run(), checkTimeoutMs, () => {
            throw new Error(`Parity check "${check.id}" (${check.title}) did not finish within ${checkTimeoutMs} ms.`);
        });
        const result = {
            id: check.id,
            title: check.title,
            durationMs: Date.now() - startedAt,
            ...(typeof outcome?.skipped === 'string' ? { skipped: outcome.skipped } : {}),
        };
        results.push(result);
        onCheckPass?.(result);
    }
    return results;
}

/**
 * Spawns and tears down one isolated loopback server per security configuration to verify each middleware gate on a real boot.
 * @param {{
 *   runtime: 'bun' | 'node',
 *   repositoryRoot?: string,
 *   readyTimeoutMs?: number,
 *   checkTimeoutMs?: number,
 *   logFilePath?: string,
 *   onCheckPass?: ((result: { id: string, title: string, durationMs: number, skipped?: string }) => void) | null,
 * }} options `logFilePath` is the main server log; each scenario logs to a file named after it beside that log.
 * @returns {Promise<Array<{ id: string, title: string, durationMs: number, skipped?: string }>>}
 */
export async function runBootSecurityChecks({
    runtime,
    repositoryRoot = REPOSITORY_ROOT,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
    logFilePath = '',
    onCheckPass = null,
}) {
    const basicUser = 'parity-user';
    const basicPassword = 'parity-password';
    const validBasicAuth = `Basic ${Buffer.from(`${basicUser}:${basicPassword}`, 'utf8').toString('base64')}`;
    const wrongBasicAuth = `Basic ${Buffer.from(`${basicUser}:wrong-password`, 'utf8').toString('base64')}`;

    const scenarios = [
        {
            id: 'boot-security-csrf-disabled-and-forwarded-header-ignored',
            title: 'Boot security (--disableCsrf accepts tokenless POST; X-Forwarded-For ignored when forwarding is off)',
            // The two settings are independent. One boot checks both to save a server start.
            configYaml: 'whitelistMode: true\nenableForwardedWhitelist: false\n',
            extraArgs: ['--disableCsrf'],
            readyHeaders: {},
            verify: async server => {
                const tokenResponse = await fetch(`${server.baseUrl}/csrf-token`);
                assert.equal(tokenResponse.status, 200, `GET /csrf-token with --disableCsrf returned ${tokenResponse.status}`);
                const tokenPayload = await tokenResponse.json();
                assert.equal(tokenPayload.token, 'disabled');

                const tokenlessPost = await fetch(`${server.baseUrl}/api/ping`, { method: 'POST' });
                assert.equal(tokenlessPost.status, 204, `POST /api/ping without CSRF token under --disableCsrf returned ${tokenlessPost.status}`);
                await tokenlessPost.body?.cancel();

                const indexWithForwarded = await fetch(`${server.baseUrl}/`, {
                    headers: { 'X-Forwarded-For': '203.0.113.9' },
                });
                assert.equal(indexWithForwarded.status, 200, `GET / with forwarding off ignored X-Forwarded-For expected 200, got ${indexWithForwarded.status}`);
                await indexWithForwarded.body?.cancel();

                const apiWithForwarded = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: { 'X-Forwarded-For': '203.0.113.9' },
                });
                assert.equal(apiWithForwarded.status, 204, `POST /api/ping with forwarding off expected 204, got ${apiWithForwarded.status}`);
                await apiWithForwarded.body?.cancel();
            },
        },
        {
            id: 'boot-security-basic-auth',
            title: 'Boot security (Basic Auth required)',
            // Bind listenAddress.ipv4 to 127.0.0.1 so basicAuthMode activates without opening a non-loopback socket.
            configYaml: [
                'listen: true',
                'protocol:',
                '  ipv4: true',
                '  ipv6: false',
                'listenAddress:',
                '  ipv4: 127.0.0.1',
                '  ipv6: \'[::1]\'',
                'whitelistMode: true',
                'basicAuthMode: true',
                'basicAuthUser:',
                `  username: "${basicUser}"`,
                `  password: "${basicPassword}"`,
                'sessionAuth:',
                '  enabled: false',
                '',
            ].join('\n'),
            extraArgs: [],
            readyHeaders: { Authorization: validBasicAuth },
            verify: async server => {
                const unauthIndex = await fetch(`${server.baseUrl}/`);
                assert.equal(unauthIndex.status, 401, `Unauthenticated GET / with basicAuthMode returned ${unauthIndex.status}`);
                assert.ok(String(unauthIndex.headers.get('www-authenticate') || '').includes('Basic'), 'Expected WWW-Authenticate Basic challenge');
                await unauthIndex.body?.cancel();

                const unauthToken = await fetch(`${server.baseUrl}/csrf-token`);
                assert.equal(unauthToken.status, 401, `Unauthenticated GET /csrf-token with basicAuthMode returned ${unauthToken.status}`);
                await unauthToken.body?.cancel();

                const unauthApi = await fetch(`${server.baseUrl}/api/ping`, { method: 'POST' });
                assert.equal(unauthApi.status, 401, `Unauthenticated POST /api/ping with basicAuthMode returned ${unauthApi.status}`);
                await unauthApi.body?.cancel();

                const wrongCreds = await fetch(`${server.baseUrl}/`, {
                    headers: { Authorization: wrongBasicAuth },
                });
                assert.equal(wrongCreds.status, 401, `Wrong Basic Auth credentials returned ${wrongCreds.status}`);
                await wrongCreds.body?.cancel();

                const authedIndex = await fetch(`${server.baseUrl}/`, {
                    headers: { Authorization: validBasicAuth },
                });
                assert.equal(authedIndex.status, 200, `Authenticated GET / with Basic Auth returned ${authedIndex.status}`);
                await authedIndex.body?.cancel();

                const csrfSession = await fetchCsrfSession(server.baseUrl, { Authorization: validBasicAuth });
                const authedApi = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: {
                        Authorization: validBasicAuth,
                        Cookie: csrfSession.cookie,
                        'X-CSRF-Token': csrfSession.token,
                    },
                });
                assert.equal(authedApi.status, 204, `Authenticated POST /api/ping with Basic Auth returned ${authedApi.status}`);
                await authedApi.body?.cancel();
            },
        },
        {
            id: 'boot-security-user-accounts',
            title: 'Boot security (User accounts gate /api/)',
            configYaml: 'enableUserAccounts: true\n',
            extraArgs: [],
            readyHeaders: {},
            verify: async server => {
                const unauthRoot = await fetch(`${server.baseUrl}/`, { redirect: 'manual' });
                assert.equal(unauthRoot.status, 302, `Unauthenticated GET / with accounts enabled returned ${unauthRoot.status}`);
                assert.equal(unauthRoot.headers.get('location'), '/login');
                await unauthRoot.body?.cancel();

                const csrfSession = await fetchCsrfSession(server.baseUrl);

                const unauthPing = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: {
                        Cookie: csrfSession.cookie,
                        'X-CSRF-Token': csrfSession.token,
                    },
                });
                assert.equal(unauthPing.status, 403, `Unauthenticated POST /api/ping with accounts enabled returned ${unauthPing.status}`);
                await unauthPing.body?.cancel();

                const unauthMe = await fetch(`${server.baseUrl}/api/users/me`, {
                    headers: { Cookie: csrfSession.cookie },
                });
                assert.equal(unauthMe.status, 403, `Unauthenticated GET /api/users/me returned ${unauthMe.status}`);
                await unauthMe.body?.cancel();

                const unauthSettings = await fetch(`${server.baseUrl}/api/settings/get`, {
                    method: 'POST',
                    headers: {
                        Cookie: csrfSession.cookie,
                        'X-CSRF-Token': csrfSession.token,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({}),
                });
                assert.equal(unauthSettings.status, 403, `Unauthenticated POST /api/settings/get returned ${unauthSettings.status}`);
                await unauthSettings.body?.cancel();

                const loginResponse = await fetch(`${server.baseUrl}/api/users/login`, {
                    method: 'POST',
                    headers: {
                        Cookie: csrfSession.cookie,
                        'X-CSRF-Token': csrfSession.token,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ handle: 'default-user', password: '' }),
                });
                assert.equal(loginResponse.status, 200, `POST /api/users/login for default-user returned ${loginResponse.status}`);
                const loginPayload = await loginResponse.json();
                assert.equal(loginPayload.handle, 'default-user');

                const authedCookie = mergeCookieHeaders(csrfSession.cookie, extractCookieHeader(loginResponse));
                const authedMe = await fetch(`${server.baseUrl}/api/users/me`, {
                    headers: { Cookie: authedCookie },
                });
                assert.equal(authedMe.status, 200, `Authenticated GET /api/users/me returned ${authedMe.status}`);
                const mePayload = await authedMe.json();
                assert.equal(mePayload.handle, 'default-user');

                // The sign-in ended the token from before it. The session has its new one already, so this answer sets no cookie.
                const authedSession = await (await fetch(`${server.baseUrl}/csrf-token`, { headers: { Cookie: authedCookie } })).json();
                const authedPing = await fetch(`${server.baseUrl}/api/ping`, {
                    method: 'POST',
                    headers: {
                        Cookie: authedCookie,
                        'X-CSRF-Token': authedSession.token,
                    },
                });
                assert.equal(authedPing.status, 204, `Authenticated POST /api/ping returned ${authedPing.status}`);
                await authedPing.body?.cancel();
            },
        },
    ];

    const results = [];
    for (const scenario of scenarios) {
        let scenarioServer = null;
        try {
            scenarioServer = await startParityServer({
                runtime,
                repositoryRoot,
                readyTimeoutMs,
                logFilePath: buildScenarioLogPath(logFilePath, scenario.id),
                configYaml: scenario.configYaml,
                extraArgs: scenario.extraArgs,
                readyHeaders: scenario.readyHeaders,
            });
            const [result] = await runChecksWithLimit(
                [{
                    id: scenario.id,
                    title: scenario.title,
                    run: () => scenario.verify(scenarioServer),
                }],
                { checkTimeoutMs, onCheckPass },
            );
            results.push(result);
        } catch (error) {
            if (scenarioServer) {
                error.serverLogTail = scenarioServer.getLogTail();
            }
            throw error;
        } finally {
            await scenarioServer?.stop();
        }
    }

    return results;
}

/**
 * Boots the real server under the target runtime, runs every parity check, and cleans up all resources.
 * @param {{
 *   runtime?: string,
 *   logFilePath?: string,
 *   readyTimeoutMs?: number,
 *   onCheckPass?: (result: { id: string, title: string, durationMs: number, skipped?: string }) => void,
 * }} [options] Suite options
 * @returns {Promise<{
 *   runtime: 'bun' | 'node',
 *   bootDurationMs: number,
 *   totalDurationMs: number,
 *   checks: Array<{ id: string, title: string, durationMs: number, skipped?: string }>,
 * }>}
 */
export async function runRuntimeParitySuite({
    runtime,
    logFilePath = process.env.SILLYBUNNY_PARITY_SERVER_LOG || '',
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    onCheckPass = null,
} = {}) {
    const targetRuntime = resolveParityRuntime(runtime);
    const totalStart = Date.now();
    const upstream = await startFakeUpstreamServer();
    let server = null;
    let bootDurationMs = 0;
    let checks = [];

    try {
        server = await startParityServer({
            runtime: targetRuntime,
            readyTimeoutMs,
            logFilePath,
        });
        bootDurationMs = server.bootDurationMs;
        checks = await runParityChecks(server, upstream, { onCheckPass });
    } catch (error) {
        if (server) {
            error.serverLogTail = server.getLogTail();
        }
        throw error;
    } finally {
        await server?.stop();
        await upstream.close();
    }

    const securityChecks = await runBootSecurityChecks({
        runtime: targetRuntime,
        readyTimeoutMs,
        logFilePath,
        onCheckPass,
    });

    return {
        runtime: targetRuntime,
        bootDurationMs,
        totalDurationMs: Date.now() - totalStart,
        checks: [...checks, ...securityChecks],
    };
}
