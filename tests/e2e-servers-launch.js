import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { READY_MESSAGE, SERVER_LIST_VARIABLE, SERVER_LOG_VARIABLE, getServerCommand } from './e2e-servers.js';

// Starts all test servers at once, because Playwright starts its webServer entries one after another. The servers
// stay in the process group of this launcher, and Playwright stops that group when the run ends.

const repositoryDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const servers = JSON.parse(process.env[SERVER_LIST_VARIABLE]);
const READY_TIMEOUT_MS = 120_000;
const STOP_GRACE_TIMEOUT_MS = 5_000;
const STOP_KILL_TIMEOUT_MS = 2_000;
const LOG_LINES_KEPT = 40;
const children = [];
let ready = false;
let stopping = false;

const serverLogPath = process.env[SERVER_LOG_VARIABLE]?.trim() || '';
let logFd = null;
if (serverLogPath) {
    fs.mkdirSync(path.dirname(serverLogPath), { recursive: true });
    // Use a synchronous descriptor so crash output reaches disk before process.exit or SIGKILL.
    logFd = fs.openSync(serverLogPath, 'w');
}

function closeServerLog() {
    if (logFd === null) {
        return;
    }
    const fd = logFd;
    logFd = null;
    try {
        fs.closeSync(fd);
    } catch {
        // Shutdown continues even if closing the log descriptor fails.
    }
}

process.on('exit', closeServerLog);

function writeServerLog(textOrBuffer) {
    if (logFd === null) {
        return;
    }
    try {
        fs.writeSync(logFd, textOrBuffer);
    } catch {
        closeServerLog();
    }
}

function createLogWriter(index) {
    if (logFd === null) {
        return null;
    }
    if (servers.length === 1) {
        return chunk => writeServerLog(chunk);
    }
    const prefix = `[server ${index + 1}] `;
    let atLineStart = true;
    return chunk => {
        if (logFd === null) {
            return;
        }
        const text = chunk.toString();
        if (!text) {
            return;
        }
        let output = '';
        for (let i = 0; i < text.length; i++) {
            if (atLineStart) {
                output += prefix;
                atLineStart = false;
            }
            const ch = text[i];
            output += ch;
            if (ch === '\n') {
                atLineStart = true;
            }
        }
        writeServerLog(output);
    };
}

function isChildRunning(child) {
    return Boolean(child?.pid) && child.exitCode === null && child.signalCode === null;
}

function waitForChildrenExit(exitPromises, timeoutMs) {
    if (exitPromises.length === 0) {
        return Promise.resolve(true);
    }
    return new Promise(resolve => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                resolve(false);
            }
        }, timeoutMs);
        timer.unref?.();
        Promise.all(exitPromises).then(() => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(true);
            }
        });
    });
}

function report(message, lines = []) {
    const formatted = `${message}\n${lines.map(line => `  ${line}`).join('\n')}\n`;
    // The write is synchronous, so the message is out before the process group stops.
    fs.writeSync(2, formatted);
    if (logFd !== null) {
        writeServerLog(formatted);
    }
}

/**
 * Stops all servers and this launcher. Playwright stops the process group only while the launcher runs, so a
 * launcher that stops by itself must stop the servers first.
 * @param {number} [exitCode=1]
 */
async function stopAll(exitCode = 1) {
    if (stopping) {
        return;
    }
    stopping = true;
    if (process.platform === 'win32') {
        for (const { child } of children) {
            if (!isChildRunning(child)) {
                continue;
            }
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        }
        closeServerLog();
        process.exit(exitCode);
    }

    const liveChildren = children.map(entry => entry.child).filter(isChildRunning);
    const exitPromises = liveChildren.map(child => new Promise(resolve => {
        if (!isChildRunning(child)) {
            resolve();
            return;
        }
        child.once('exit', () => resolve());
    }));

    for (const child of liveChildren) {
        try {
            child.kill('SIGTERM');
        } catch {
            // The child may already have exited.
        }
    }

    if (exitCode === 0) {
        try {
            const exitedCleanly = await waitForChildrenExit(exitPromises, STOP_GRACE_TIMEOUT_MS);
            if (!exitedCleanly) {
                const stragglers = liveChildren.filter(isChildRunning);
                const killPromises = stragglers.map(child => new Promise(resolve => {
                    if (!isChildRunning(child)) {
                        resolve();
                        return;
                    }
                    child.once('exit', () => resolve());
                }));
                for (const child of stragglers) {
                    try {
                        child.kill('SIGKILL');
                    } catch {
                        // The child may already have exited.
                    }
                }
                await waitForChildrenExit(killPromises, STOP_KILL_TIMEOUT_MS);
            }
        } finally {
            closeServerLog();
        }
        process.exit(0);
    }

    closeServerLog();
    process.kill(0, 'SIGKILL');
}

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        if (!stopping) {
            stopAll(0);
        }
    });
}

function fail(message, lines) {
    report(message, lines);
    stopAll(1);
}

function isPortInUse(port) {
    return new Promise(resolve => {
        const socket = net.connect(port, '127.0.0.1');
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('error', () => resolve(false));
    });
}

async function waitUntilAnswering({ url }, { label, lines }) {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const answered = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2_000) })
            .then(response => response.status < 500, () => false);
        if (answered) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    fail(`${label} did not answer within ${READY_TIMEOUT_MS / 1000} s. Its last output:`, lines);
}

for (const [index, server] of servers.entries()) {
    const label = `Test server ${index + 1} (${server.url})`;
    // The port was free when the config chose it. Another process may have taken it since then.
    if (await isPortInUse(server.port)) {
        fail(`${label} cannot start, because another process listens on port ${server.port}.`);
    }

    const lines = [];
    const keep = data => {
        lines.push(...data.toString().split('\n').filter(Boolean));
        lines.splice(0, Math.max(0, lines.length - LOG_LINES_KEPT));
    };
    const writeStdoutLog = createLogWriter(index);
    const writeStderrLog = createLogWriter(index);
    const { command, args } = getServerCommand(process.env, server);
    const child = spawn(command, args, { cwd: repositoryDirectory, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => {
        keep(data);
        writeStdoutLog?.(data);
    });
    child.stderr.on('data', data => {
        keep(data);
        writeStderrLog?.(data);
    });
    child.on('error', error => fail(`${label} could not start: ${error.message}`, lines));
    child.on('exit', (code, signal) => {
        if (stopping) {
            return;
        }
        const message = `${label} stopped ${ready ? 'during the tests' : 'before it was ready'} (${signal ?? `exit code ${code}`}). Its last output:`;
        if (ready) {
            report(message, lines);
        } else {
            fail(message, lines);
        }
    });
    children.push({ child, label, lines });
}

await Promise.all(servers.map((server, index) => waitUntilAnswering(server, children[index])));
ready = true;
process.stdout.write(`${READY_MESSAGE}\n`);
