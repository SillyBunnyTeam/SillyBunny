/**
 * Performance telemetry parsers, snapshot collector, and budget evaluator for the Android smoke harness.
 * Keeps dependencies limited to Node built-ins so `run-smoke.js` can load it before `tests/` npm install.
 */
import { parseProcesses } from './adb.js';
import { findServerProcesses } from './smoke-config.js';

export const DEFAULT_ANDROID_PERF_BUDGETS = Object.freeze({
    maxFilesMb: 800,
    maxGitMb: 95,
    maxAppPssMb: 350,
    maxJankyPct: 25,
    maxCpuFrameMs: 250,
    maxWarmServerHealthyMs: 12_000,
});

/** How long the server's CPU is measured at the end of a run, with the app idle. */
export const SERVER_IDLE_WINDOW_MS = 60_000;

/** USER_HZ, the unit of the times in `/proc/<pid>/stat`: 100 ticks a second in Linux's userspace ABI. */
export const CLOCK_TICKS_PER_SECOND = 100;

function parseFirstMs(raw, pattern) {
    const match = pattern.exec(raw);
    return match ? Number(match[1]) : null;
}

/**
 * Parses `dumpsys gfxinfo <pkg> framestats`, resolving PROFILEDATA columns dynamically by header name
 * so API 36+ column changes do not break frame timing calculations.
 * @param {string} raw Output of `dumpsys gfxinfo <pkg> framestats`.
 * @returns {object} Parsed frame metrics.
 */
export function parseGfxinfoFramestats(raw) {
    const text = String(raw ?? '');
    const totalMatch = /Total frames rendered:\s*(\d+)/.exec(text);
    const jankyMatch = /Janky frames:\s*(\d+)\s*\(([\d.]+)%\)/.exec(text);
    const legacyMatch = /Janky frames \(legacy\):\s*(\d+)\s*\(([\d.]+)%\)/.exec(text);

    const frames = [];
    const startIdx = text.indexOf('---PROFILEDATA---');
    if (startIdx !== -1) {
        const endIdx = text.indexOf('---PROFILEDATA---', startIdx + 17);
        const block = text.slice(startIdx, endIdx === -1 ? text.length : endIdx);
        let columns = null;
        for (const line of block.split(/\r?\n/)) {
            if (!line || line.startsWith('---')) {
                continue;
            }
            const parts = line.split(',');
            if (parts[0] === 'Flags') {
                columns = Object.fromEntries(parts.map((name, index) => [name.trim(), index]));
                continue;
            }
            if (!columns) {
                continue;
            }
            const valueOf = name => Number(parts[columns[name]] ?? 0);
            const flags = valueOf('Flags');
            const intendedVsync = valueOf('IntendedVsync');
            const frameCompleted = valueOf('FrameCompleted');
            if (flags !== 0 || intendedVsync <= 0 || frameCompleted <= intendedVsync) {
                continue;
            }
            const frameStart = valueOf('FrameStartTime') || valueOf('HandleInputStart') || intendedVsync;
            const syncQueued = valueOf('SyncQueued');
            const syncStart = valueOf('SyncStart');
            const swapBuffers = valueOf('SwapBuffers');
            const uiMs = syncQueued > frameStart ? (syncQueued - frameStart) / 1e6 : 0;
            const renderThreadMs = swapBuffers > syncStart ? (swapBuffers - syncStart) / 1e6 : 0;
            frames.push({
                frameCompleted,
                durMs: (frameCompleted - intendedVsync) / 1e6,
                cpuMs: uiMs + renderThreadMs,
            });
        }
    }

    let avgMs = null;
    let maxMs = null;
    let avgCpuMs = null;
    let maxCpuMs = null;
    let over16Cpu = 0;
    let over33Cpu = 0;
    let effectiveFps = null;

    if (frames.length > 0) {
        avgMs = +(frames.reduce((sum, frame) => sum + frame.durMs, 0) / frames.length).toFixed(2);
        maxMs = +Math.max(...frames.map(frame => frame.durMs)).toFixed(2);
        avgCpuMs = +(frames.reduce((sum, frame) => sum + frame.cpuMs, 0) / frames.length).toFixed(2);
        maxCpuMs = +Math.max(...frames.map(frame => frame.cpuMs)).toFixed(2);
        over16Cpu = frames.filter(frame => frame.cpuMs > 16.67).length;
        over33Cpu = frames.filter(frame => frame.cpuMs > 33.33).length;
        let activeTimeSeconds = 0;
        let activeFrames = 0;
        for (let index = 1; index < frames.length; index++) {
            const dt = (frames[index].frameCompleted - frames[index - 1].frameCompleted) / 1e9;
            if (dt > 0 && dt < 0.5) {
                activeTimeSeconds += dt;
                activeFrames++;
            }
        }
        if (activeTimeSeconds > 0.1) {
            effectiveFps = +(activeFrames / activeTimeSeconds).toFixed(1);
        }
    }

    return {
        totalFrames: totalMatch ? Number(totalMatch[1]) : 0,
        jankyFrames: jankyMatch ? Number(jankyMatch[1]) : 0,
        jankyPct: jankyMatch ? Number(jankyMatch[2]) : null,
        jankyLegacyPct: legacyMatch ? Number(legacyMatch[2]) : null,
        p50Ms: parseFirstMs(text, /50th percentile:\s*(\d+)ms/),
        p90Ms: parseFirstMs(text, /90th percentile:\s*(\d+)ms/),
        p95Ms: parseFirstMs(text, /95th percentile:\s*(\d+)ms/),
        p99Ms: parseFirstMs(text, /99th percentile:\s*(\d+)ms/),
        missedVsync: parseFirstMs(text, /Number Missed Vsync:\s*(\d+)/) ?? 0,
        slowUi: parseFirstMs(text, /Number Slow UI thread:\s*(\d+)/) ?? 0,
        framestatsCount: frames.length,
        avgMs,
        maxMs,
        avgCpuMs,
        maxCpuMs,
        over16Cpu,
        over33Cpu,
        effectiveFps,
    };
}

/**
 * Parses key memory totals from `dumpsys meminfo <pkg>`.
 * @param {string} raw Output of `dumpsys meminfo`.
 * @returns {{totalPssMb: number|null, totalRssMb: number|null, nativeHeapMb: number|null, dalvikHeapMb: number|null, webViews: number|null}} Summary.
 */
export function parseMeminfoSummary(raw) {
    const text = String(raw ?? '');
    const kbToMb = (pattern) => {
        const match = pattern.exec(text);
        return match ? +(Number(match[1]) / 1024).toFixed(1) : null;
    };
    const webViewsMatch = /WebViews:\s*(\d+)/.exec(text);
    return {
        totalPssMb: kbToMb(/TOTAL PSS:\s*(\d+)/),
        totalRssMb: kbToMb(/TOTAL RSS:\s*(\d+)/),
        nativeHeapMb: kbToMb(/Native Heap:\s*(\d+)/),
        dalvikHeapMb: kbToMb(/Dalvik Heap\s+(\d+)/),
        webViews: webViewsMatch ? Number(webViewsMatch[1]) : null,
    };
}

/**
 * Parses `du -sk` lines into megabytes keyed by relative directory path.
 * @param {string} raw Output of `du -sk ...`.
 * @returns {Record<string, number>} Map of path to size in MiB.
 */
export function parseDiskUsageMb(raw) {
    const sizes = {};
    for (const line of String(raw ?? '').split(/\r?\n/)) {
        const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
        if (match) {
            sizes[match[2]] = +(Number(match[1]) / 1024).toFixed(1);
        }
    }
    return sizes;
}

/**
 * Extracts `[sillybunny-android] healthy afterMs=<N>` markers from `server.log`.
 * @param {string} serverLog Contents of `server.log`.
 * @returns {{count: number, firstMs: number|null, lastMs: number|null, warmMs: number|null, minMs: number|null, maxMs: number|null, samples: number[]}} Timings.
 */
export function parseHealthyAfterMs(serverLog) {
    const samples = [];
    for (const match of String(serverLog ?? '').matchAll(/\[sillybunny-android\]\s+healthy\s+afterMs=(\d+)/g)) {
        samples.push(Number(match[1]));
    }
    const warmSamples = samples.slice(1);
    return {
        count: samples.length,
        firstMs: samples[0] ?? null,
        lastMs: samples.at(-1) ?? null,
        warmMs: warmSamples.length > 0 ? Math.min(...warmSamples) : null,
        minMs: samples.length > 0 ? Math.min(...samples) : null,
        maxMs: samples.length > 0 ? Math.max(...samples) : null,
        samples,
    };
}

function resolveWarmServerHealthyMs(serverHealthy) {
    if (!serverHealthy) {
        return null;
    }
    if (typeof serverHealthy.warmMs === 'number' && Number.isFinite(serverHealthy.warmMs)) {
        return serverHealthy.warmMs;
    }
    if (Array.isArray(serverHealthy.samples) && serverHealthy.samples.length > 1) {
        const warmSamples = serverHealthy.samples.slice(1).filter(value => typeof value === 'number' && Number.isFinite(value));
        if (warmSamples.length > 0) {
            return Math.min(...warmSamples);
        }
    }
    return serverHealthy.count > 1 ? serverHealthy.lastMs : null;
}

/**
 * Reads the memory lines of `/proc/<pid>/status`.
 * @param {string} raw File contents.
 * @returns {{vmRssKb: number|null, vmHwmKb: number|null, threads: number|null}} VmRSS and VmHWM in kB (null when the
 *     file has no such line), and the thread count.
 */
export function parseProcStatus(raw) {
    const text = String(raw ?? '');
    const kilobytes = name => {
        const match = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
        return match ? Number(match[1]) : null;
    };
    const threads = /^Threads:\s+(\d+)/m.exec(text);
    return { vmRssKb: kilobytes('VmRSS'), vmHwmKb: kilobytes('VmHWM'), threads: threads ? Number(threads[1]) : null };
}

/**
 * Reads the CPU times of `/proc/<pid>/stat`. The process name in field 2 can hold spaces and parentheses, so the
 * fields after it count from the last `)`.
 * @param {string} raw File contents.
 * @returns {{pid: number, comm: string, state: string, utimeTicks: number, stimeTicks: number, threads: number, startTicks: number}|null}
 *     Fields 1 to 3, utime (14), stime (15), num_threads (20) and starttime (22), or null when the text is not a stat line.
 */
export function parseProcStat(raw) {
    const text = String(raw ?? '').trim();
    const open = text.indexOf('(');
    const close = text.lastIndexOf(')');
    if (open < 1 || close < open) {
        return null;
    }
    const rest = text.slice(close + 1).trim().split(/\s+/);
    // Field n of proc(5) is rest[n - 3].
    const field = number => Number(rest[number - 3]);
    const parsed = { pid: Number(text.slice(0, open).trim()), comm: text.slice(open + 1, close), state: rest[0], utimeTicks: field(14), stimeTicks: field(15), threads: field(20), startTicks: field(22) };
    const numbers = [parsed.pid, parsed.utimeTicks, parsed.stimeTicks, parsed.threads, parsed.startTicks];
    return rest.length >= 20 && numbers.every(Number.isSafeInteger) ? parsed : null;
}

/**
 * The CPU use of one process between two {@link parseProcStat} reads, in percent of one core (a process with
 * several busy threads can pass 100).
 * @param {object|null} before Read at the start.
 * @param {object|null} after Read at the end.
 * @param {number} elapsedMs Time between the two reads.
 * @param {number} [ticksPerSecond] Clock ticks a second.
 * @returns {number|null} Percent to two decimals, or null when the two reads are not of the same process, the
 *     counters went backwards or no time passed.
 */
export function cpuPercentBetween(before, after, elapsedMs, ticksPerSecond = CLOCK_TICKS_PER_SECOND) {
    if (!before || !after || before.pid !== after.pid || before.startTicks !== after.startTicks || !(elapsedMs > 0)) {
        return null;
    }
    const ticks = (after.utimeTicks + after.stimeTicks) - (before.utimeTicks + before.stimeTicks);
    return ticks < 0 ? null : +((ticks / ticksPerSecond) / (elapsedMs / 1000) * 100).toFixed(2);
}

const toMb = kilobytes => (kilobytes === null ? null : +(kilobytes / 1024).toFixed(1));

/**
 * Evaluates a collected Android performance snapshot against numeric maximum ceilings.
 * Metrics that are absent from the snapshot are skipped so partial step selections remain usable.
 * @param {object} snapshot Collected performance snapshot.
 * @param {object} [budgets] Budget limits.
 * @returns {{ok: boolean, violations: Array<{metric: string, actual: number, max: number}>}} Evaluation result.
 */
export function evaluateAndroidPerfBudgets(snapshot, budgets = DEFAULT_ANDROID_PERF_BUDGETS) {
    const checks = [
        ['diskMb.files', snapshot?.diskMb?.files, budgets.maxFilesMb],
        ['diskMb.files/SillyBunny/.git', snapshot?.diskMb?.['files/SillyBunny/.git'], budgets.maxGitMb],
        ['meminfo.totalPssMb', snapshot?.meminfo?.totalPssMb, budgets.maxAppPssMb],
        ['gfxinfo.jankyPct', snapshot?.gfxinfo?.jankyPct, budgets.maxJankyPct],
        ['gfxinfo.maxCpuMs', snapshot?.gfxinfo?.maxCpuMs, budgets.maxCpuFrameMs],
        ['serverHealthy.warmMs', resolveWarmServerHealthyMs(snapshot?.serverHealthy), budgets.maxWarmServerHealthyMs],
    ];
    const violations = [];
    for (const [metric, actual, max] of checks) {
        if (typeof actual === 'number' && Number.isFinite(actual) && typeof max === 'number' && actual > max) {
            violations.push({ metric, actual, max });
        }
    }
    return { ok: violations.length === 0, violations };
}

/**
 * Formats a compact Markdown summary table for CI step summaries.
 * @param {object} snapshot Collected performance snapshot.
 * @param {{ok: boolean, violations: Array<{metric: string, actual: number, max: number}>}|null} [evaluation] Optional budget verdict.
 * @returns {string[]} Markdown lines.
 */
export function formatPerfSummaryMarkdown(snapshot, evaluation = null) {
    if (!snapshot) {
        return [];
    }
    const rows = [];
    if (typeof snapshot.diskMb?.files === 'number') {
        rows.push(`| App storage (\`files/\`) | ${snapshot.diskMb.files} MiB |`);
    }
    if (typeof snapshot.diskMb?.['files/SillyBunny/.git'] === 'number') {
        rows.push(`| Checkout \`.git\` | ${snapshot.diskMb['files/SillyBunny/.git']} MiB |`);
    }
    if (typeof snapshot.meminfo?.totalPssMb === 'number') {
        rows.push(`| App memory (TOTAL PSS) | ${snapshot.meminfo.totalPssMb} MiB |`);
    }
    if (typeof snapshot.serverHealthy?.firstMs === 'number') {
        rows.push(`| Server healthy (first / latest) | ${snapshot.serverHealthy.firstMs} ms / ${snapshot.serverHealthy.lastMs} ms |`);
    }
    if (snapshot.serverProcess) {
        const server = snapshot.serverProcess;
        rows.push(`| Server runtime | ${server.runtime === 'bun' ? 'Bun' : 'Node.js'} |`);
        if (typeof server.vmRssMb === 'number') {
            rows.push(`| Server memory (VmRSS of its processes) | ${server.vmRssMb} MiB |`);
        }
        if (typeof server.cpuPercent === 'number') {
            rows.push(`| Server idle CPU (${Math.round(server.idleWindowMs / 1000)} s, of one core) | ${server.cpuPercent}% |`);
        }
    }
    if (snapshot.gfxinfo?.totalFrames > 0) {
        rows.push(`| Compose/UI frames (jank / max CPU) | ${snapshot.gfxinfo.totalFrames} frames (${snapshot.gfxinfo.jankyPct ?? '?'}% jank, ${snapshot.gfxinfo.maxCpuMs ?? '?'} ms max CPU) |`);
    }
    if (rows.length === 0) {
        return [];
    }
    const lines = [
        '',
        '### Android Performance Snapshot',
        '| Metric | Measured |',
        '| --- | --- |',
        ...rows,
    ];
    if (evaluation && !evaluation.ok) {
        lines.push('', `Performance budget violations: ${evaluation.violations.map(v => `${v.metric}=${v.actual} > ${v.max}`).join(', ')}`);
    }
    return lines;
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Reads RSS and CPU of the server's processes at the start and the end of an idle window.
 *
 * The processes are the app user's `server.js` processes, whichever runtime serves (the supervisor and the server
 * it starts both count). `/proc/<pid>` is read through `run-as`, which is the app's own user and so sees its own
 * processes whatever the device's `hidepid` setting. A metric that cannot be read is null and nothing here throws.
 * @param {object} options Options.
 * @param {object} options.adb Adb client exposing `shellText`.
 * @param {string} options.pkg App package.
 * @param {number} options.idleWindowMs Time between the two reads.
 * @param {(ms: number) => Promise<void>} options.sleep Waits.
 * @param {() => number} options.now Clock in milliseconds.
 * @returns {Promise<object|null>} The server's metrics, or null when no server process runs.
 */
async function collectServerProcessMetrics({ adb, pkg, idleWindowMs, sleep, now }) {
    const text = async args => {
        try {
            return await adb.shellText(args, { timeoutMs: 20_000 });
        } catch {
            return '';
        }
    };
    const processes = parseProcesses(await text(['ps', '-A', '-o', 'PID,PPID,USER,NAME,ARGS']));
    const user = processes.find(item => item.name === pkg)?.user;
    const servers = user ? findServerProcesses(processes, user) : [];
    if (servers.length === 0) {
        return null;
    }
    const read = async (pid) => {
        const stat = parseProcStat(await text(['run-as', pkg, 'cat', `/proc/${pid}/stat`]));
        const status = parseProcStatus(await text(['run-as', pkg, 'cat', `/proc/${pid}/status`]));
        return { stat, status, at: now() };
    };
    const first = new Map();
    for (const server of servers) {
        first.set(server.pid, await read(server.pid));
    }
    await sleep(idleWindowMs);
    const rows = [];
    for (const server of servers) {
        const end = await read(server.pid);
        if (!end.stat) {
            continue;
        }
        const start = first.get(server.pid);
        rows.push({
            pid: server.pid,
            name: server.name,
            runtime: server.runtime,
            vmRssMb: toMb(end.status.vmRssKb),
            vmHwmMb: toMb(end.status.vmHwmKb),
            threads: end.stat.threads,
            cpuPercent: cpuPercentBetween(start.stat, end.stat, end.at - start.at),
            elapsedMs: end.at - start.at,
        });
    }
    if (rows.length === 0) {
        return null;
    }
    const sum = values => (values.some(value => typeof value !== 'number') ? null : +values.reduce((total, value) => total + value, 0).toFixed(2));
    return {
        runtime: rows[0].runtime,
        idleWindowMs,
        elapsedMs: rows[0].elapsedMs,
        vmRssMb: sum(rows.map(row => row.vmRssMb)),
        cpuPercent: sum(rows.map(row => row.cpuPercent)),
        processes: rows.map(({ elapsedMs, ...row }) => row),
    };
}

/**
 * Collects read-only performance metrics from a running smoke emulator before teardown.
 * Failures are swallowed per probe so telemetry never masks functional smoke results.
 *
 * `serverProcess` records the resident memory and the CPU use over an idle window of the process that serves,
 * Bun or Node.js, so the two can be compared. It is recorded and never gated: no budget names it.
 * @param {object} options Collector options.
 * @param {object} options.adb Adb client exposing `shellText`.
 * @param {string} options.pkg Target Android package name.
 * @param {object[]} [options.records] Completed step records.
 * @param {number} [options.idleWindowMs] Length of the server's CPU window.
 * @param {(ms: number) => Promise<void>} [options.sleep] Waits; injected by tests.
 * @param {() => number} [options.now] Clock in milliseconds; injected by tests.
 * @returns {Promise<object>} Snapshot object.
 */
export async function collectDevicePerfSnapshot({ adb, pkg, records = [], idleWindowMs = SERVER_IDLE_WINDOW_MS, sleep = defaultSleep, now = Date.now }) {
    const safeShell = async (args) => {
        try {
            return await adb.shellText(args, { timeoutMs: 20_000 });
        } catch {
            return '';
        }
    };

    const gfxRaw = await safeShell(['dumpsys', 'gfxinfo', pkg, 'framestats']);
    const memRaw = await safeShell(['dumpsys', 'meminfo', pkg]);
    const diskRaw = await safeShell([
        'run-as', pkg, 'sh', '-c',
        'du -sk files files/SillyBunny files/SillyBunny/.git files/SillyBunny/node_modules files/home 2>/dev/null || true',
    ]);
    const serverLog = await safeShell(['run-as', pkg, 'sh', '-c', 'cat files/logs/server.log 2>/dev/null || true']);
    const serverProcess = await collectServerProcessMetrics({ adb, pkg, idleWindowMs, sleep, now }).catch(() => null);

    return {
        collectedAt: new Date().toISOString(),
        pkg,
        stepDurationsMs: Object.fromEntries(
            records
                .map((record) => {
                    const duration = typeof record?.durationMs === 'number' ? record.durationMs : record?.ms;
                    return [record, duration];
                })
                .filter(([, duration]) => typeof duration === 'number')
                .map(([record, duration]) => [`step-${record.id}-${record.key}`, duration]),
        ),
        diskMb: parseDiskUsageMb(diskRaw),
        meminfo: parseMeminfoSummary(memRaw),
        gfxinfo: parseGfxinfoFramestats(gfxRaw),
        serverHealthy: parseHealthyAfterMs(serverLog),
        serverProcess,
    };
}
