#!/usr/bin/env node

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

export const DEFAULT_CONTAINER_PORT = 4444;
export const DEFAULT_CONTAINER_DATA_DIR = '/home/bun/app/data';
export const DEFAULT_STARTUP_TIMEOUT_MS = 120_000;
export const DEFAULT_STABILIZE_MS = 3_000;
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;
const START_CLEANUP_WAIT_MS = 5_000;

const EXPECTED_DATA_STATE_ENTRIES = Object.freeze([
    '_storage',
    'default-user',
    'cookie-secret.txt',
]);

export const EXIT = Object.freeze({
    ok: 0,
    failed: 1,
    usage: 2,
});

const SAFE_COMMAND_NAME = /^[a-zA-Z0-9._-]+$/;

/**
 * Runtime commands that must exist on PATH inside the SillyBunny Docker image.
 * Keep apkPackage aligned with Dockerfile so unit tests detect drift.
 */
export const REQUIRED_IMAGE_COMMANDS = Object.freeze([
    // Runs init, server.js, healthcheck.js, and dependency installs.
    Object.freeze({ command: 'bun', source: 'base-image' }),
    // Runs package.json init, npm, and Quick Image Gen sync transforms.
    Object.freeze({ command: 'node', source: 'apk', apkPackage: 'nodejs' }),
    // Runs npm ci for server plugin updates and fallback installs.
    Object.freeze({ command: 'npm', source: 'apk', apkPackage: 'npm' }),
    // Manages extension, plugin, and server repository operations.
    Object.freeze({ command: 'git', source: 'apk', apkPackage: 'git' }),
    // Supports Git LFS extension and plugin repositories.
    Object.freeze({ command: 'git-lfs', source: 'apk', apkPackage: 'git-lfs' }),
    // Acts as PID 1 in the image entrypoint to forward signals and reap zombies.
    Object.freeze({ command: 'tini', source: 'apk', apkPackage: 'tini' }),
    // Drops privileges to the bun user in PUID/PGID mode.
    Object.freeze({ command: 'su-exec', source: 'apk', apkPackage: 'su-exec' }),
    // Updates the bun user UID and GID in PUID/PGID mode.
    Object.freeze({ command: 'usermod', source: 'apk', apkPackage: 'shadow' }),
    // Updates the bun group GID in PUID/PGID mode.
    Object.freeze({ command: 'groupmod', source: 'apk', apkPackage: 'shadow' }),
    // Interprets docker-entrypoint.sh and package scripts.
    Object.freeze({ command: 'sh', source: 'base-image' }),
]);

/**
 * Log patterns that signal a broken startup, missing binary, permission error, or crash.
 * Avoid broad words such as "not found" or "Failed" alone because normal startup logs
 * "Resource not found, copying from defaults: config.yaml" and DNS warnings for
 * host.docker.internal on Linux runners.
 */
export const FATAL_LOG_PATTERNS = Object.freeze([
    Object.freeze({ reason: 'uncaught exception', pattern: /\bUncaught exception\b/i }),
    Object.freeze({ reason: 'unhandled rejection', pattern: /\b(?:Unhandled rejection|UnhandledPromiseRejection)\b/i }),
    Object.freeze({
        reason: 'runtime or module error',
        pattern: /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|ERR_MODULE_NOT_FOUND|ERR_INVALID_ARG_TYPE)\b/,
    }),
    Object.freeze({ reason: 'missing module or package', pattern: /\b(?:Cannot find (?:module|package)|ResolveMessage:\s*Cannot find)\b/i }),
    Object.freeze({ reason: 'critical startup error', pattern: /\bA critical error has occurred while starting the server\b/i }),
    Object.freeze({ reason: 'fatal initialization error', pattern: /\bFATAL:/ }),
    Object.freeze({ reason: 'supervisor crash', pattern: /\[SillyBunny\]\s*(?:Server crashed|Supervisor failed to launch the server)\b/i }),
    Object.freeze({ reason: 'deferred startup failure', pattern: /\bDeferred startup maintenance failed\b/i }),
    Object.freeze({ reason: 'native runtime crash', pattern: /\b(?:Segmentation fault|SIGSEGV|SIGABRT|Bun has crashed)\b|\bpanic\(/i }),
    Object.freeze({ reason: 'missing command in shell', pattern: /\bcommand not found\b|:\s*not found\s*$/i }),
    Object.freeze({ reason: 'missing binary or file (ENOENT)', pattern: /\bENOENT\b/ }),
    Object.freeze({ reason: 'permission or read-only error', pattern: /\b(?:EACCES|EPERM|EROFS)\b|\b(?:Permission denied|Read-only file system)\b/i }),
    Object.freeze({ reason: 'entrypoint filesystem warning', pattern: /\bWarning:\s*(?:Could not create|Failed to update permissions)\b/i }),
    Object.freeze({ reason: 'listen address error', pattern: /\b(?:EADDRINUSE|EADDRNOTAVAIL)\b/ }),
]);

/**
 * Prints CLI usage instructions.
 */
export function printHelp() {
    console.log(`Usage: node scripts/docker-smoke.js <image> [options]

Verifies that a built SillyBunny Docker image contains every required runtime
command, starts cleanly in a fresh container with a temporary host data volume,
answers HTTP readiness probes (GET / and GET /csrf-token), persists user data
into the mounted volume, stays running after startup, and prints no fatal
errors in its logs.

Options:
  --timeout-ms <ms>        Startup readiness timeout in ms (default: ${DEFAULT_STARTUP_TIMEOUT_MS}).
  --stabilize-ms <ms>      Wait after readiness before final checks (default: ${DEFAULT_STABILIZE_MS}).
  --poll-interval-ms <ms>  Delay between readiness polls in ms (default: ${DEFAULT_POLL_INTERVAL_MS}).
  --container-port <port>  Port exposed inside the container (default: ${DEFAULT_CONTAINER_PORT}).
  -h, --help               Show this help.

Exit codes:
  ${EXIT.ok}  All smoke checks passed.
  ${EXIT.failed}  Smoke check failed.
  ${EXIT.usage}  Invalid command-line arguments.`);
}

function parsePositiveInt(flag, rawValue, { allowZero = false } = {}) {
    if (rawValue === undefined || rawValue === '' || !/^\d+$/.test(rawValue)) {
        throw new Error(`${flag} requires an integer value; received "${rawValue ?? ''}".`);
    }
    const parsed = Number.parseInt(rawValue, 10);
    const minimum = allowZero ? 0 : 1;
    if (!Number.isSafeInteger(parsed) || parsed < minimum) {
        throw new Error(`${flag} must be at least ${minimum}; received "${rawValue}".`);
    }
    return parsed;
}

/**
 * Parses CLI arguments for the Docker smoke runner.
 * @param {string[]} argv Arguments after the script path.
 * @returns {{
 *   help: boolean,
 *   image: string | null,
 *   startupTimeoutMs: number,
 *   stabilizeMs: number,
 *   pollIntervalMs: number,
 *   containerPort: number,
 * }}
 */
export function parseCliArgs(argv) {
    const parsed = {
        help: false,
        image: null,
        startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
        stabilizeMs: DEFAULT_STABILIZE_MS,
        pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
        containerPort: DEFAULT_CONTAINER_PORT,
    };

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === '-h' || arg === '--help') {
            parsed.help = true;
            return parsed;
        }
        if (arg === '--timeout-ms') {
            parsed.startupTimeoutMs = parsePositiveInt(arg, argv[++index]);
            continue;
        }
        if (arg === '--stabilize-ms') {
            parsed.stabilizeMs = parsePositiveInt(arg, argv[++index], { allowZero: true });
            continue;
        }
        if (arg === '--poll-interval-ms') {
            parsed.pollIntervalMs = parsePositiveInt(arg, argv[++index]);
            continue;
        }
        if (arg === '--container-port') {
            const port = parsePositiveInt(arg, argv[++index]);
            if (port > 65535) {
                throw new Error(`--container-port must be between 1 and 65535; received "${port}".`);
            }
            parsed.containerPort = port;
            continue;
        }
        if (arg.startsWith('-')) {
            throw new Error(`Unknown option: ${arg}`);
        }
        if (parsed.image !== null) {
            throw new Error(`Unexpected extra positional argument: ${arg}`);
        }
        parsed.image = arg;
    }

    if (!parsed.image) {
        throw new Error('Missing required <image> argument.');
    }

    return parsed;
}

/**
 * Removes ANSI escape sequences from a log string.
 * @param {string} text Raw text.
 * @returns {string} Plain text.
 */
export function stripAnsi(text) {
    return stripVTControlCharacters(String(text ?? ''));
}

/**
 * Scans container logs for lines that match known fatal error patterns.
 * @param {string} logs Combined stdout and stderr logs.
 * @returns {{ lineNumber: number, line: string, reason: string }[]}
 */
export function findFatalLogLines(logs) {
    const matches = [];
    const lines = String(logs ?? '').split(/\r?\n/);

    for (let index = 0; index < lines.length; index++) {
        const cleanLine = stripAnsi(lines[index]).trim();
        if (!cleanLine) {
            continue;
        }

        for (const rule of FATAL_LOG_PATTERNS) {
            if (rule.pattern.test(cleanLine)) {
                matches.push({
                    lineNumber: index + 1,
                    line: cleanLine,
                    reason: rule.reason,
                });
                break;
            }
        }
    }

    return matches;
}

/**
 * Builds a POSIX sh script that verifies every required command exists on PATH.
 * @param {readonly { command: string }[]} [commands]
 * @returns {string}
 */
export function buildCommandCheckScript(commands = REQUIRED_IMAGE_COMMANDS) {
    const names = commands.map(entry => entry.command);
    for (const name of names) {
        if (!SAFE_COMMAND_NAME.test(name)) {
            throw new Error(`Invalid command name in inventory: "${name}"`);
        }
    }

    return [
        'missing=""',
        `for cmd in ${names.join(' ')}; do`,
        '    if ! command -v "$cmd" >/dev/null 2>&1; then',
        '        printf \'MISSING:%s\\n\' "$cmd"',
        '        missing="$missing $cmd"',
        '    fi',
        'done',
        'if [ -n "$missing" ]; then',
        '    exit 1',
        'fi',
    ].join('\n');
}

/**
 * Extracts alpine apk package names installed by RUN apk add instructions.
 * @param {string} dockerfileContent Raw Dockerfile text.
 * @returns {Set<string>}
 */
export function parseDockerfileApkPackages(dockerfileContent) {
    const packages = new Set();
    // Collapse Dockerfile line continuations before scanning shell statements.
    const joined = String(dockerfileContent ?? '').replace(/\\\r?\n/g, ' ');

    for (const rawLine of joined.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!/^RUN\s+/i.test(trimmed)) {
            continue;
        }

        const commandLine = trimmed.replace(/^RUN\s+/i, '');
        const segments = commandLine.split(/&&|\|\||;/);
        for (const segment of segments) {
            const match = /\bapk\s+add\b(.*)$/.exec(segment);
            if (!match) {
                continue;
            }
            const tokens = match[1].trim().split(/\s+/).filter(Boolean);
            for (let index = 0; index < tokens.length; index++) {
                const token = tokens[index];
                if (token === '--virtual' || token === '-t') {
                    // Skip the virtual group name that follows -t / --virtual.
                    index++;
                    continue;
                }
                if (token.startsWith('-')) {
                    continue;
                }
                const packageName = token.replace(/[=<>~].*$/, '');
                if (packageName) {
                    packages.add(packageName);
                }
            }
        }
    }

    return packages;
}

/**
 * Lists required apk-installed commands whose package is absent from Dockerfile.
 * @param {string} dockerfileContent Raw Dockerfile text.
 * @param {readonly { command: string, source: string, apkPackage?: string }[]} [commands]
 * @returns {{ command: string, apkPackage: string }[]}
 */
export function findMissingDockerfilePackages(dockerfileContent, commands = REQUIRED_IMAGE_COMMANDS) {
    const installedPackages = parseDockerfileApkPackages(dockerfileContent);
    const missing = [];

    for (const entry of commands) {
        if (entry.source === 'apk' && entry.apkPackage && !installedPackages.has(entry.apkPackage)) {
            missing.push({ command: entry.command, apkPackage: entry.apkPackage });
        }
    }

    return missing;
}

/**
 * Runs the Docker CLI without a shell and returns structured output.
 * @param {string[]} args Docker CLI arguments.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, error: Error | null }>}
 */
export function defaultRunDocker(args, { timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
        execFile('docker', args, {
            encoding: 'utf8',
            timeout: timeoutMs,
            maxBuffer: 10 * 1024 * 1024,
        }, (error, stdout, stderr) => {
            if (error && error.code === 'ENOENT') {
                reject(new Error('Docker CLI ("docker") was not found on PATH.'));
                return;
            }

            if (!error) {
                resolve({ status: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: null });
                return;
            }

            const status = typeof error.code === 'number' ? error.code : 1;
            resolve({
                status,
                stdout: String(stdout ?? ''),
                stderr: String(stderr ?? ''),
                error,
            });
        });
    });
}

/**
 * Allocates an ephemeral free TCP port on the loopback interface.
 * @param {string} [host]
 * @returns {Promise<number>}
 */
export function findFreePort(host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, host, () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : null;
            server.close((closeError) => {
                if (closeError) {
                    reject(closeError);
                    return;
                }
                if (!port) {
                    reject(new Error('Could not allocate an ephemeral loopback port.'));
                    return;
                }
                resolve(port);
            });
        });
    });
}

/**
 * Verifies every command in the inventory resolves via `command -v` inside the image.
 * @param {string} image Docker image reference.
 * @param {{
 *   commands?: readonly { command: string }[],
 *   runDocker?: typeof defaultRunDocker,
 *   timeoutMs?: number,
 * }} [options]
 * @returns {Promise<{ ok: true, checked: string[] }>}
 */
export async function checkRequiredCommands(image, {
    commands = REQUIRED_IMAGE_COMMANDS,
    runDocker = defaultRunDocker,
    timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
} = {}) {
    const script = buildCommandCheckScript(commands);
    const result = await runDocker(
        ['run', '--rm', '--entrypoint', 'sh', image, '-c', script],
        { timeoutMs },
    );

    const missing = [...result.stdout.matchAll(/^MISSING:(.+)$/gm)].map(match => match[1].trim());
    if (result.status !== 0 || missing.length > 0) {
        if (missing.length > 0) {
            throw new Error(`Required commands missing from image "${image}": ${missing.join(', ')}.`);
        }
        const detail = (result.stderr || result.stdout || result.error?.message || 'unknown error').trim();
        throw new Error(`Command inventory check failed for image "${image}" (exit ${result.status}): ${detail}`);
    }

    return { ok: true, checked: commands.map(entry => entry.command) };
}

function parseInspectState(stdout) {
    const [running, status, exitCode, oomKilled, restartCount] = String(stdout ?? '').trim().split('|');
    return {
        running: running === 'true',
        status: status || 'unknown',
        exitCode: Number.parseInt(exitCode || '0', 10),
        oomKilled: oomKilled === 'true',
        restartCount: Number.parseInt(restartCount || '0', 10),
    };
}

async function fetchWithTimeout(fetchFn, url, timeoutMs, interruptSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    const onInterrupt = () => controller.abort();
    if (interruptSignal?.aborted) {
        controller.abort();
    } else {
        interruptSignal?.addEventListener('abort', onInterrupt, { once: true });
    }
    try {
        return await fetchFn(url, { signal: controller.signal });
    } finally {
        clearTimeout(timer);
        interruptSignal?.removeEventListener('abort', onInterrupt);
    }
}

async function probeServerReady(baseUrl, { fetchFn, requestTimeoutMs, interruptSignal }) {
    const indexResponse = await fetchWithTimeout(fetchFn, `${baseUrl}/`, requestTimeoutMs, interruptSignal);
    const indexStatus = indexResponse.status;
    await indexResponse.text?.().catch(() => '');
    if (indexStatus !== 200) {
        return { ready: false, detail: `GET / returned HTTP ${indexStatus}` };
    }

    return await probeCsrfEndpoint(baseUrl, { fetchFn, requestTimeoutMs, interruptSignal });
}

async function probeCsrfEndpoint(baseUrl, { fetchFn, requestTimeoutMs, interruptSignal }) {
    const csrfResponse = await fetchWithTimeout(fetchFn, `${baseUrl}/csrf-token`, requestTimeoutMs, interruptSignal);
    const csrfStatus = csrfResponse.status;
    const rawBody = await csrfResponse.text?.().catch(() => '');
    if (csrfStatus !== 200) {
        return { ready: false, detail: `GET /csrf-token returned HTTP ${csrfStatus}` };
    }

    let payload;
    try {
        payload = JSON.parse(rawBody);
    } catch {
        return { ready: false, detail: 'GET /csrf-token did not return valid JSON' };
    }

    if (typeof payload?.token !== 'string' || payload.token.length === 0) {
        return { ready: false, detail: 'GET /csrf-token returned an empty token' };
    }

    return { ready: true, detail: 'GET / and GET /csrf-token returned HTTP 200' };
}

async function readContainerLogs(runDocker, containerName) {
    try {
        const result = await runDocker(['logs', containerName], { timeoutMs: 15_000 });
        return [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    } catch {
        return '';
    }
}

function formatLogsAppendix(logs) {
    return logs ? `\n--- Container logs ---\n${logs}` : '\n--- Container logs ---\n(no log output captured)';
}

function defaultSleep(ms, abortSignal) {
    // Keep the timer ref'd so top-level `await main(...)` does not exit with code 13 while polling or stabilizing.
    return new Promise(resolve => {
        if (abortSignal?.aborted) {
            resolve();
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            abortSignal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        abortSignal?.addEventListener('abort', onAbort, { once: true });
    });
}

function waitForSettled(promise, timeoutMs) {
    return new Promise((resolve) => {
        let done = false;
        const finish = (settled) => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            resolve(settled);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        timer.unref?.();
        Promise.resolve(promise).then(() => finish(true), () => finish(true));
    });
}

async function waitForInterruptible(promise, abortSignal) {
    if (!abortSignal) {
        return await promise;
    }
    if (abortSignal.aborted) {
        Promise.resolve(promise).catch(() => {});
        return undefined;
    }
    return await new Promise((resolve, reject) => {
        const onAbort = () => resolve(undefined);
        abortSignal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(promise).then(
            (value) => {
                abortSignal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error) => {
                abortSignal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

/**
 * Resolves the OS temporary directory through `realpathSync.native` so Docker
 * bind mounts receive a canonical host path on macOS, Linux, and Windows.
 * @returns {string}
 */
export function nativeTmpDir() {
    const tmpDir = os.tmpdir();
    try {
        return fs.realpathSync.native(tmpDir);
    } catch {
        return tmpDir;
    }
}

/**
 * Throws unless the mounted host directory contains at least one persisted file
 * and a SillyBunny data-root entry (`_storage`, `default-user`, or `cookie-secret.txt`).
 * @param {string} dataDir
 * @returns {{ entries: string[], fileCount: number }}
 */
export function verifyMountedDataDir(dataDir) {
    if (!dataDir || !fs.existsSync(dataDir)) {
        throw new Error(`Mounted data directory "${dataDir}" does not exist.`);
    }

    const entries = fs.readdirSync(dataDir).sort();
    if (entries.length === 0) {
        throw new Error(`Container did not write persistent data into mounted volume "${dataDir}".`);
    }

    const hasExpectedState = EXPECTED_DATA_STATE_ENTRIES.some(name => entries.includes(name));
    let fileCount = 0;
    const stack = [dataDir];
    while (stack.length > 0) {
        const currentDir = stack.pop();
        for (const dirent of fs.readdirSync(currentDir, { withFileTypes: true })) {
            const fullPath = path.join(currentDir, dirent.name);
            if (dirent.isDirectory()) {
                stack.push(fullPath);
            } else if (dirent.isFile()) {
                fileCount++;
            }
        }
    }

    if (!hasExpectedState || fileCount === 0) {
        throw new Error(
            `Mounted data directory "${dataDir}" lacks expected persistent user/data state `
            + `(entries: ${entries.join(', ')}; files: ${fileCount}).`,
        );
    }

    return { entries, fileCount };
}

async function removeTempDataDir(tempDataDir, { image, runDocker }) {
    if (!tempDataDir) {
        return;
    }
    try {
        fs.rmSync(tempDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        return;
    } catch (error) {
        const code = error && typeof error === 'object' ? error.code : null;
        if (code !== 'EACCES' && code !== 'EPERM') {
            return;
        }
    }

    // Containers run as root by default, so non-root Linux hosts can hit EACCES
    // removing nested directories inside the bind mount unless a helper container clears them.
    try {
        await runDocker([
            'run', '--rm', '--entrypoint', 'sh',
            '-v', `${tempDataDir}:/cleanup`,
            image,
            '-c', 'rm -rf /cleanup/* /cleanup/.[!.]* /cleanup/..?*',
        ], { timeoutMs: 15_000 });
    } catch {
        // Ignore cleanup failure so the caller keeps the primary smoke result.
    }

    try {
        fs.rmSync(tempDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
        // Ignore cleanup failure so the caller keeps the primary smoke result.
    }
}

function signalExitCode(signal) {
    const code = os.constants.signals[signal];
    return typeof code === 'number' ? 128 + code : EXIT.failed;
}

/**
 * Runs the full Docker image smoke check: required commands, container boot with
 * a mounted temporary data volume, HTTP readiness, stabilization liveness check,
 * fatal log scan, host-side persistence verification, and cleanup.
 * @param {string} image Docker image tag or ID to verify.
 * @param {object} [options]
 * @param {readonly { command: string }[]} [options.commands]
 * @param {number} [options.containerPort]
 * @param {string} [options.containerDataDir]
 * @param {number} [options.startupTimeoutMs]
 * @param {number} [options.stabilizeMs]
 * @param {number} [options.pollIntervalMs]
 * @param {number} [options.requestTimeoutMs]
 * @param {number} [options.startCleanupWaitMs]
 * @param {string} [options.containerName]
 * @param {typeof defaultRunDocker} [options.runDocker]
 * @param {typeof fetch} [options.fetchFn]
 * @param {typeof findFreePort} [options.allocatePort]
 * @param {(ms: number, abortSignal?: AbortSignal) => Promise<void>} [options.sleep]
 * @param {() => number} [options.now]
 * @param {(message: string) => void} [options.log]
 * @param {{ on?: Function, off?: Function, removeListener?: Function }} [options.signalTarget]
 * @param {(signal: string) => void} [options.onSignalExit]
 * @returns {Promise<{
 *   image: string,
 *   containerName: string,
 *   hostPort: number,
 *   checkedCommands: string[],
 *   logs: string,
 *   persistedData: { entries: string[], fileCount: number },
 * }>}
 */
export async function runDockerSmoke(image, {
    commands = REQUIRED_IMAGE_COMMANDS,
    containerPort = DEFAULT_CONTAINER_PORT,
    containerDataDir = DEFAULT_CONTAINER_DATA_DIR,
    startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
    stabilizeMs = DEFAULT_STABILIZE_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    startCleanupWaitMs = START_CLEANUP_WAIT_MS,
    containerName = `sillybunny-smoke-${randomBytes(6).toString('hex')}`,
    runDocker = defaultRunDocker,
    fetchFn = globalThis.fetch,
    allocatePort = findFreePort,
    sleep = defaultSleep,
    now = () => Date.now(),
    log = console.log,
    signalTarget = process,
    onSignalExit = (signal) => {
        process.exit(signalExitCode(signal));
    },
} = {}) {
    if (!image || typeof image !== 'string') {
        throw new Error('A Docker image reference is required.');
    }

    log(`[docker-smoke] Checking ${commands.length} required commands in ${image}...`);
    const { checked: checkedCommands } = await checkRequiredCommands(image, { commands, runDocker });
    log(`[docker-smoke] All required commands present: ${checkedCommands.join(', ')}`);

    const hostPort = await allocatePort('127.0.0.1');
    const baseUrl = `http://127.0.0.1:${hostPort}`;
    const tempDataDir = fs.mkdtempSync(path.join(nativeTmpDir(), 'sillybunny-docker-smoke-'));
    const interruptController = new AbortController();
    let containerAttempted = false;
    let startPromise = null;
    let startSettled = false;
    let cleanupAttemptedBeforeStartSettled = false;
    let interruptedSignal = null;
    let cleanupPromise = null;
    let followUpCleanupPromise = null;
    let signalHandlersAttached = false;

    const runCleanupPass = async () => {
        if (containerAttempted) {
            try {
                await runDocker(['rm', '-f', containerName], { timeoutMs: 15_000 });
            } catch {
                // Ignore cleanup failure so the caller keeps the primary smoke result.
            }
        }
        await removeTempDataDir(tempDataDir, { image, runDocker });
    };

    const cleanupResources = async () => {
        if (!cleanupPromise) {
            cleanupPromise = (async () => {
                if (startPromise && !startSettled) {
                    // Wait briefly for an in-flight docker run so rm -f removes the created container instead of racing ahead of it.
                    const settled = await waitForSettled(startPromise, startCleanupWaitMs);
                    if (!settled) {
                        cleanupAttemptedBeforeStartSettled = true;
                    }
                }
                await runCleanupPass();
            })();
        }
        await cleanupPromise;
        // Wait for follow-up cleanup when docker run settles during pass 1 so onSignalExit and finally do not finish early.
        while (followUpCleanupPromise) {
            const pendingFollowUp = followUpCleanupPromise;
            await pendingFollowUp;
            if (followUpCleanupPromise === pendingFollowUp) {
                break;
            }
        }
    };

    const onSigInt = () => handleSignal('SIGINT');
    const onSigTerm = () => handleSignal('SIGTERM');

    const detachSignalHandlers = () => {
        if (!signalHandlersAttached) {
            return;
        }
        signalHandlersAttached = false;
        const remove = signalTarget?.off ?? signalTarget?.removeListener;
        if (typeof remove === 'function') {
            remove.call(signalTarget, 'SIGINT', onSigInt);
            remove.call(signalTarget, 'SIGTERM', onSigTerm);
        }
    };

    const attachSignalHandlers = () => {
        if (signalHandlersAttached || typeof signalTarget?.on !== 'function') {
            return;
        }
        signalHandlersAttached = true;
        signalTarget.on('SIGINT', onSigInt);
        signalTarget.on('SIGTERM', onSigTerm);
    };

    const handleSignal = (signal) => {
        if (interruptedSignal) {
            return;
        }
        interruptedSignal = signal;
        detachSignalHandlers();
        log(`[docker-smoke] Received ${signal}; cleaning up container ${containerName} and temporary data directory...`);
        const cleanup = cleanupResources();
        cleanup.finally(() => {
            onSignalExit(signal);
        });
        interruptController.abort();
    };

    const throwIfInterrupted = () => {
        if (interruptedSignal) {
            throw new Error(`Docker smoke interrupted by ${interruptedSignal}.`);
        }
    };

    try {
        attachSignalHandlers();
        log(`[docker-smoke] Starting ${image} as ${containerName} on 127.0.0.1:${hostPort}->${containerPort} (data: ${tempDataDir}->${containerDataDir})...`);
        throwIfInterrupted();
        containerAttempted = true;
        const pendingStart = runDocker([
            'run',
            '-d',
            '--name', containerName,
            '-p', `127.0.0.1:${hostPort}:${containerPort}`,
            '-v', `${tempDataDir}:${containerDataDir}`,
            image,
        ]);
        startPromise = pendingStart;
        let startResult;
        try {
            startResult = await pendingStart;
        } finally {
            startSettled = true;
            startPromise = null;
            if (interruptedSignal && cleanupAttemptedBeforeStartSettled && !followUpCleanupPromise) {
                // Chain after pass 1 so rm -f and temp-dir deletion never overlap and signal exit waits for completion.
                const priorCleanup = cleanupPromise ?? Promise.resolve();
                followUpCleanupPromise = priorCleanup.catch(() => {}).then(() => runCleanupPass());
                await followUpCleanupPromise;
            }
        }
        throwIfInterrupted();

        if (startResult.status !== 0) {
            const logs = await readContainerLogs(runDocker, containerName);
            const detail = (startResult.stderr || startResult.stdout || startResult.error?.message || 'unknown error').trim();
            throw new Error(`Failed to start container for "${image}" (exit ${startResult.status}): ${detail}${formatLogsAppendix(logs)}`);
        }

        const deadline = now() + startupTimeoutMs;
        let ready = false;
        let lastProbeDetail = 'no probe completed';

        while (true) {
            throwIfInterrupted();
            const inspectResult = await runDocker([
                'inspect',
                '--format',
                '{{.State.Running}}|{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.RestartCount}}',
                containerName,
            ]);
            throwIfInterrupted();

            if (inspectResult.status !== 0) {
                const detail = (inspectResult.stderr || inspectResult.stdout || 'inspect failed').trim();
                throw new Error(`Failed to inspect container "${containerName}": ${detail}`);
            }

            const state = parseInspectState(inspectResult.stdout);
            if (!state.running) {
                const logs = await readContainerLogs(runDocker, containerName);
                throw new Error(
                    `Container "${containerName}" exited before becoming ready `
                    + `(status: ${state.status}, exitCode: ${state.exitCode}, oomKilled: ${state.oomKilled}).`
                    + formatLogsAppendix(logs),
                );
            }

            try {
                const probe = await probeServerReady(baseUrl, {
                    fetchFn,
                    requestTimeoutMs,
                    interruptSignal: interruptController.signal,
                });
                throwIfInterrupted();
                if (probe.ready) {
                    ready = true;
                    break;
                }
                lastProbeDetail = probe.detail;
            } catch (error) {
                throwIfInterrupted();
                lastProbeDetail = error instanceof Error ? error.message : String(error);
            }

            if (now() >= deadline) {
                break;
            }

            await waitForInterruptible(sleep(pollIntervalMs, interruptController.signal), interruptController.signal);
            throwIfInterrupted();
        }

        if (!ready) {
            const logs = await readContainerLogs(runDocker, containerName);
            throw new Error(
                `Container "${containerName}" did not become ready at ${baseUrl} within ${startupTimeoutMs} ms `
                + `(last probe: ${lastProbeDetail}).`
                + formatLogsAppendix(logs),
            );
        }

        log(`[docker-smoke] Server answered at ${baseUrl}; waiting ${stabilizeMs} ms to confirm stability...`);
        if (stabilizeMs > 0) {
            await waitForInterruptible(sleep(stabilizeMs, interruptController.signal), interruptController.signal);
            throwIfInterrupted();
        }

        const postInspect = await runDocker([
            'inspect',
            '--format',
            '{{.State.Running}}|{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.RestartCount}}',
            containerName,
        ]);
        throwIfInterrupted();

        if (postInspect.status !== 0) {
            const detail = (postInspect.stderr || postInspect.stdout || 'inspect failed').trim();
            throw new Error(`Failed to inspect container "${containerName}" after stabilization: ${detail}`);
        }

        const postState = parseInspectState(postInspect.stdout);
        if (!postState.running || postState.restartCount > 0) {
            const logs = await readContainerLogs(runDocker, containerName);
            throw new Error(
                `Container "${containerName}" was not stable after startup `
                + `(running: ${postState.running}, status: ${postState.status}, `
                + `exitCode: ${postState.exitCode}, restartCount: ${postState.restartCount}).`
                + formatLogsAppendix(logs),
            );
        }

        try {
            const stabilityProbe = await probeCsrfEndpoint(baseUrl, {
                fetchFn,
                requestTimeoutMs,
                interruptSignal: interruptController.signal,
            });
            throwIfInterrupted();
            if (!stabilityProbe.ready) {
                const logs = await readContainerLogs(runDocker, containerName);
                throw new Error(
                    `Server failed post-stabilization check (${stabilityProbe.detail}).`
                    + formatLogsAppendix(logs),
                );
            }
        } catch (error) {
            throwIfInterrupted();
            if (error instanceof Error && error.message.includes('--- Container logs ---')) {
                throw error;
            }
            const logs = await readContainerLogs(runDocker, containerName);
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Server failed post-stabilization check (${detail}).${formatLogsAppendix(logs)}`);
        }

        const logs = await readContainerLogs(runDocker, containerName);
        throwIfInterrupted();
        const fatalLines = findFatalLogLines(logs);
        if (fatalLines.length > 0) {
            const summary = fatalLines
                .map(item => `  L${item.lineNumber} [${item.reason}]: ${item.line}`)
                .join('\n');
            throw new Error(
                `Found ${fatalLines.length} fatal error line(s) in container logs:\n${summary}`
                + formatLogsAppendix(logs),
            );
        }

        let persistedData;
        try {
            persistedData = verifyMountedDataDir(tempDataDir);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`${detail}${formatLogsAppendix(logs)}`);
        }
        log(`[docker-smoke] Verified persistent data in mounted volume (${persistedData.fileCount} file(s): ${persistedData.entries.join(', ')}).`);

        log(`[docker-smoke] Passed for ${image}.`);
        return {
            image,
            containerName,
            hostPort,
            checkedCommands,
            logs,
            persistedData,
        };
    } finally {
        detachSignalHandlers();
        await cleanupResources();
    }
}

function resolveEntryPath(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync.native(resolved);
    } catch {
        return resolved;
    }
}

export function isEntryPoint(entryArg, moduleUrl) {
    if (!entryArg) {
        return false;
    }
    const left = resolveEntryPath(entryArg);
    const right = resolveEntryPath(fileURLToPath(moduleUrl));
    return process.platform === 'win32'
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
}

async function main(argv) {
    let options;
    try {
        options = parseCliArgs(argv);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        console.error('Run with --help for usage.');
        process.exitCode = EXIT.usage;
        return;
    }

    if (options.help) {
        printHelp();
        process.exitCode = EXIT.ok;
        return;
    }

    try {
        await runDockerSmoke(options.image, {
            containerPort: options.containerPort,
            startupTimeoutMs: options.startupTimeoutMs,
            stabilizeMs: options.stabilizeMs,
            pollIntervalMs: options.pollIntervalMs,
        });
        process.exitCode = EXIT.ok;
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = EXIT.failed;
    }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
    await main(process.argv.slice(2));
}
