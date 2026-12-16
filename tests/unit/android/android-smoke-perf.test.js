import { describe, expect, test } from '@jest/globals';

import {
    collectDevicePerfSnapshot,
    cpuPercentBetween,
    DEFAULT_ANDROID_PERF_BUDGETS,
    evaluateAndroidPerfBudgets,
    formatPerfSummaryMarkdown,
    parseDiskUsageMb,
    parseGfxinfoFramestats,
    parseHealthyAfterMs,
    parseMeminfoSummary,
    parseProcStat,
    parseProcStatus,
    SERVER_IDLE_WINDOW_MS,
} from '../../android-smoke/perf-metrics.js';

const PKG = 'io.github.sillybunnyteam.sillybunny.debug';
const LIB_DIR = `/data/app/~~Eu3D3ATm1tYOtt6HPk1aYw==/${PKG}-nrQ2AivKJXY2kwtuHFPZ5g==/lib/x86_64`;

/** `/proc/<pid>/status` of a server on the emulator (Linux 6.x), cut down to the fields around the ones that are read. */
function procStatus({ name, pid, ppid = 4388, rssKb, hwmKb, threads }) {
    return [
        `Name:\t${name}`,
        'Umask:\t0077',
        'State:\tS (sleeping)',
        `Tgid:\t${pid}`,
        'Ngid:\t0',
        `Pid:\t${pid}`,
        `PPid:\t${ppid}`,
        'TracerPid:\t0',
        'Uid:\t10190\t10190\t10190\t10190',
        'Gid:\t10190\t10190\t10190\t10190',
        'FDSize:\t256',
        'VmPeak:\t 1834512 kB',
        'VmSize:\t 1522408 kB',
        'VmLck:\t       0 kB',
        'VmPin:\t       0 kB',
        `VmHWM:\t${String(hwmKb).padStart(8)} kB`,
        `VmRSS:\t${String(rssKb).padStart(8)} kB`,
        `RssAnon:\t${String(rssKb - 33264).padStart(8)} kB`,
        'RssFile:\t   33264 kB',
        'RssShmem:\t       0 kB',
        'VmData:\t  901232 kB',
        `Threads:\t${threads}`,
        '',
    ].join('\n');
}

/** `/proc/<pid>/stat`: fields 14 and 15 are utime and stime, 20 num_threads and 22 starttime, all in clock ticks. */
function procStat({ pid, comm, ppid = 4388, utime, stime, threads, start = 120345 }) {
    return `${pid} (${comm}) S ${ppid} 4300 0 0 -1 4194560 18453 0 12 0 ${utime} ${stime} 0 0 20 0 ${threads} 0 ${start} 1559961600 26221 18446744073709551615 `
        + '1 1 0 0 0 0 0 4096 1088 0 0 0 17 1 0 0 0 0 0 0 0 0 0 0 0 0 0\n';
}

const SAMPLE_GFXINFO_API36 = `
Total frames rendered: 120
Janky frames: 6 (5.00%)
Janky frames (legacy): 3 (2.50%)
50th percentile: 17ms
90th percentile: 18ms
95th percentile: 19ms
99th percentile: 97ms
Number Missed Vsync: 1
Number Slow UI thread: 3
---PROFILEDATA---
Flags,FrameTimelineVsyncId,IntendedVsync,Vsync,InputEventId,HandleInputStart,AnimationStart,PerformTraversalsStart,DrawStart,FrameDeadline,FrameInterval,FrameStartTime,SyncQueued,SyncStart,IssueDrawCommandsStart,SwapBuffers,FrameCompleted,DequeueBufferDuration,QueueBufferDuration,GpuCompleted,SwapBuffersCompleted,DisplayPresentTime,CommandSubmissionCompleted
0,101,1000000000,1000000000,0,1000100000,1000200000,1000300000,1000500000,1016666667,16666667,1000100000,1004100000,1004500000,1005000000,1006500000,1010000000,0,0,1010000000,1010000000,0,1007000000
0,102,1016666667,1016666667,0,1016766667,1016866667,1016966667,1017066667,1033333334,16666667,1016766667,1034766667,1035000000,1035500000,1037000000,1040000000,0,0,1040000000,1040000000,0,1038000000
---PROFILEDATA---
`;

describe('Android smoke performance collector and budget evaluator', () => {
    test('parses API 36 dumpsys gfxinfo framestats dynamically by header column name', () => {
        const parsed = parseGfxinfoFramestats(SAMPLE_GFXINFO_API36);
        expect(parsed).toEqual(expect.objectContaining({
            totalFrames: 120,
            jankyFrames: 6,
            jankyPct: 5,
            jankyLegacyPct: 2.5,
            p50Ms: 17,
            p90Ms: 18,
            p95Ms: 19,
            p99Ms: 97,
            missedVsync: 1,
            slowUi: 3,
            framestatsCount: 2,
            over16Cpu: 1,
            over33Cpu: 0,
        }));
        expect(parsed.avgCpuMs).toBeCloseTo(13, 1);
        expect(parsed.maxCpuMs).toBeCloseTo(20, 1);
    });

    test('parses dumpsys meminfo, du -sk disk usage, and server.log healthy markers', () => {
        const mem = parseMeminfoSummary([
            '  Native Heap    24576    24576',
            '  Dalvik Heap     8192     8192',
            '         Native Heap:    24576',
            '           TOTAL PSS:   163840            TOTAL RSS:   327680',
            '    Death Recipients:        3             WebViews:        1',
        ].join('\n'));
        expect(mem).toEqual({
            totalPssMb: 160,
            totalRssMb: 320,
            nativeHeapMb: 24,
            dalvikHeapMb: 8,
            webViews: 1,
        });

        const disk = parseDiskUsageMb('681984\tfiles\n62464\tfiles/SillyBunny/.git\n');
        expect(disk).toEqual({
            files: 666,
            'files/SillyBunny/.git': 61,
        });

        const healthy = parseHealthyAfterMs([
            '[sillybunny-android] healthy afterMs=37695',
            '[sillybunny-android] healthy afterMs=3288',
        ].join('\n'));
        expect(healthy).toEqual({
            count: 2,
            firstMs: 37695,
            lastMs: 3288,
            warmMs: 3288,
            minMs: 3288,
            maxMs: 37695,
            samples: [37695, 3288],
        });
    });

    test('evaluates Android performance budgets and flags only exceeded ceilings', () => {
        const healthySnapshot = {
            diskMb: { files: 666, 'files/SillyBunny/.git': 61 },
            meminfo: { totalPssMb: 170 },
            gfxinfo: { totalFrames: 120, jankyPct: 5.4, maxCpuMs: 95.6 },
            serverHealthy: { count: 2, firstMs: 37_695, lastMs: 3_400 },
        };
        expect(evaluateAndroidPerfBudgets(healthySnapshot, DEFAULT_ANDROID_PERF_BUDGETS)).toEqual({
            ok: true,
            violations: [],
        });

        const regressedSnapshot = {
            diskMb: { files: 1028, 'files/SillyBunny/.git': 163 },
            meminfo: { totalPssMb: 410 },
            gfxinfo: { totalFrames: 120, jankyPct: 30, maxCpuMs: 472.4 },
            serverHealthy: { count: 2, firstMs: 91_000, lastMs: 14_500 },
        };
        const evaluation = evaluateAndroidPerfBudgets(regressedSnapshot, DEFAULT_ANDROID_PERF_BUDGETS);
        expect(evaluation.ok).toBe(false);
        expect(evaluation.violations.map(v => v.metric)).toEqual([
            'diskMb.files',
            'diskMb.files/SillyBunny/.git',
            'meminfo.totalPssMb',
            'gfxinfo.jankyPct',
            'gfxinfo.maxCpuMs',
            'serverHealthy.warmMs',
        ]);

        const markdown = formatPerfSummaryMarkdown(regressedSnapshot, evaluation).join('\n');
        expect(markdown).toContain('### Android Performance Snapshot');
        expect(markdown).toContain('Performance budget violations:');
    });

    test('evaluates serverHealthy.warmMs from warm restarts rather than a slow post-Repair final cold start', () => {
        const postRepairHealthy = parseHealthyAfterMs([
            '[sillybunny-android] healthy afterMs=37695',
            '[sillybunny-android] healthy afterMs=3410',
            '[sillybunny-android] healthy afterMs=3120',
            '[sillybunny-android] healthy afterMs=28400',
        ].join('\n'));
        expect(postRepairHealthy.warmMs).toBe(3120);
        expect(postRepairHealthy.lastMs).toBe(28400);
        expect(evaluateAndroidPerfBudgets({ serverHealthy: postRepairHealthy }, DEFAULT_ANDROID_PERF_BUDGETS)).toEqual({
            ok: true,
            violations: [],
        });

        // Hand-built snapshots with samples but without precomputed warmMs use the same warm-sample rule.
        expect(evaluateAndroidPerfBudgets({
            serverHealthy: { count: 4, firstMs: 37695, lastMs: 28400, samples: [37695, 3410, 3120, 28400] },
        }, DEFAULT_ANDROID_PERF_BUDGETS)).toEqual({
            ok: true,
            violations: [],
        });

        // If every restart after the initial boot is slow, the warm budget still flags the regression.
        const slowRestarts = parseHealthyAfterMs([
            '[sillybunny-android] healthy afterMs=37695',
            '[sillybunny-android] healthy afterMs=14200',
            '[sillybunny-android] healthy afterMs=28400',
        ].join('\n'));
        expect(evaluateAndroidPerfBudgets({ serverHealthy: slowRestarts }, DEFAULT_ANDROID_PERF_BUDGETS)).toEqual({
            ok: false,
            violations: [{ metric: 'serverHealthy.warmMs', actual: 14200, max: DEFAULT_ANDROID_PERF_BUDGETS.maxWarmServerHealthyMs }],
        });
    });

    test('collects a non-fatal device snapshot through the injected adb client', async () => {
        const adb = {
            shellText: async (args) => {
                if (args[0] === 'dumpsys' && args[1] === 'gfxinfo') return SAMPLE_GFXINFO_API36;
                if (args[0] === 'dumpsys' && args[1] === 'meminfo') return 'TOTAL PSS: 163840 TOTAL RSS: 327680';
                if (args[0] === 'run-as' && String(args[4]).startsWith('du')) return '681984\tfiles\n62464\tfiles/SillyBunny/.git\n';
                if (args[0] === 'run-as' && String(args[4]).startsWith('cat')) return '[sillybunny-android] healthy afterMs=3500\n';
                throw new Error('unexpected command');
            },
        };

        const snapshot = await collectDevicePerfSnapshot({
            adb,
            pkg: 'io.github.sillybunnyteam.sillybunny.debug',
            records: [
                { id: 1, key: 'first-run', durationMs: 62_800 },
                { id: 2, key: 'legacy-ms', ms: 1_250 },
            ],
        });
        expect(snapshot.stepDurationsMs).toEqual({
            'step-1-first-run': 62_800,
            'step-2-legacy-ms': 1_250,
        });
        expect(snapshot.diskMb.files).toBe(666);
        expect(snapshot.meminfo.totalPssMb).toBe(160);
        expect(snapshot.gfxinfo.jankyPct).toBe(5);
        expect(snapshot.serverHealthy.lastMs).toBe(3500);
    });
});

describe('server process metrics: /proc text and the idle window', () => {
    test('reads VmRSS, VmHWM and the thread count from /proc/<pid>/status', () => {
        expect(parseProcStatus(procStatus({ name: 'bun', pid: 4410, rssKb: 104884, hwmKb: 118276, threads: 14 }))).toEqual({
            vmRssKb: 104884, vmHwmKb: 118276, threads: 14,
        });
        expect(parseProcStatus(procStatus({ name: 'libnode.so', pid: 4411, rssKb: 61440, hwmKb: 70656, threads: 11 }))).toEqual({
            vmRssKb: 61440, vmHwmKb: 70656, threads: 11,
        });
        // A kernel thread or a process that is gone has no Vm lines.
        expect(parseProcStatus('Name:\tkworker\nState:\tI (idle)\nThreads:\t1\n')).toEqual({ vmRssKb: null, vmHwmKb: null, threads: 1 });
        expect(parseProcStatus('')).toEqual({ vmRssKb: null, vmHwmKb: null, threads: null });
        expect(parseProcStatus(null)).toEqual({ vmRssKb: null, vmHwmKb: null, threads: null });
    });

    test('reads utime, stime, the thread count and the start time from /proc/<pid>/stat', () => {
        expect(parseProcStat(procStat({ pid: 4410, comm: 'bun', utime: 612, stime: 144, threads: 14 }))).toEqual({
            pid: 4410, comm: 'bun', state: 'S', utimeTicks: 612, stimeTicks: 144, threads: 14, startTicks: 120345,
        });
        // The name can hold spaces and parentheses, so the fields count from the last `)`.
        expect(parseProcStat(procStat({ pid: 4455, comm: '(sd-pam) x y)', utime: 3, stime: 1, threads: 2 }))).toMatchObject({
            pid: 4455, comm: '(sd-pam) x y)', utimeTicks: 3, stimeTicks: 1, threads: 2, startTicks: 120345,
        });
    });

    test('refuses /proc/<pid>/stat text that is empty, cut off or not numbers', () => {
        for (const text of ['', null, 'garbage', '4410 (bun) S 4388 4300', '4410 bun S 4388 4300 0 0 -1 4194560 18453 0 12 0 612 144 0 0 20 0 14 0 120345',
            procStat({ pid: 4410, comm: 'bun', utime: 'x', stime: 1, threads: 1 })]) {
            expect(parseProcStat(text)).toBeNull();
        }
    });

    test('turns a tick difference into the percent of one core over the window', () => {
        const at = (utimeTicks, stimeTicks, extra = {}) => ({ pid: 4410, utimeTicks, stimeTicks, startTicks: 120345, ...extra });
        // 12 + 6 ticks = 0.18 s of CPU in 60 s: 0.3 %.
        expect(cpuPercentBetween(at(612, 144), at(624, 150), 60_000)).toBe(0.3);
        expect(cpuPercentBetween(at(612, 144), at(612, 144), 60_000)).toBe(0);
        // 3000 ticks (30 s) in 60 s is half a core, and a busy process can pass 100 with several threads.
        expect(cpuPercentBetween(at(0, 0), at(2000, 1000), 60_000)).toBe(50);
        expect(cpuPercentBetween(at(0, 0), at(9000, 3000), 60_000)).toBe(200);
        // The window is the time between the two reads, not the nominal one.
        expect(cpuPercentBetween(at(0, 0), at(30, 0), 61_500)).toBe(0.49);
    });

    test('gives no percent when the process was replaced, went backwards, or the window is empty', () => {
        const at = (utimeTicks, extra = {}) => ({ pid: 4410, utimeTicks, stimeTicks: 0, startTicks: 120345, ...extra });
        expect(cpuPercentBetween(at(10), at(20, { startTicks: 125000 }), 60_000)).toBeNull();
        expect(cpuPercentBetween(at(10), at(20, { pid: 4999 }), 60_000)).toBeNull();
        expect(cpuPercentBetween(at(20), at(10), 60_000)).toBeNull();
        expect(cpuPercentBetween(at(10), at(20), 0)).toBeNull();
        expect(cpuPercentBetween(null, at(20), 60_000)).toBeNull();
        expect(cpuPercentBetween(at(10), null, 60_000)).toBeNull();
    });
});

/**
 * An adb client for the collector: `ps` lists the processes that `runtime` gives the app, and `run-as <pkg> cat
 * /proc/<pid>/...` answers from `procs` (a pid's reads in order, one entry for each time the file is read).
 */
function serverAdb({ runtime, procs, clock }) {
    const psLine = (pid, ppid, name, args) => `${String(pid).padStart(5)} ${String(ppid).padStart(5)} u0_a190        ${name.padEnd(27)} ${args}`;
    const processes = {
        bun: [psLine(4410, 4388, 'bun', 'bun --smol server.js'), psLine(4455, 4410, 'libbun.so', `${LIB_DIR}/libbun.so --smol server.js`)],
        node: [psLine(4410, 4388, 'libnode.so', `${LIB_DIR}/libnode.so --no-warnings server.js`)],
        none: [],
    }[runtime];
    const reads = [];
    return {
        reads,
        shellText: async (args) => {
            if (args[0] === 'ps') {
                return ['  PID  PPID USER           NAME                        ARGS', psLine(4300, 611, PKG, PKG), ...processes, ''].join('\n');
            }
            if (args[0] === 'run-as' && args[1] === PKG && args[2] === 'cat' && args.length === 4) {
                const [, pid, kind] = /^\/proc\/(\d+)\/(stat|status)$/.exec(args[3]) ?? [];
                if (pid && procs[pid]?.[kind]?.length) {
                    reads.push({ pid: Number(pid), kind, at: clock.now() });
                    return procs[pid][kind].shift();
                }
                return '';
            }
            throw new Error('unexpected command');
        },
    };
}

/** A clock that the injected sleep moves, so a 60 s window costs no time. */
function fakeClock() {
    const clock = { time: 1_000_000, now: () => clock.time, sleep: async (ms) => { clock.time += ms; clock.slept.push(ms); }, slept: [] };
    return clock;
}

describe('collecting the server process metrics', () => {
    const bunProcs = () => ({
        4410: {
            stat: [procStat({ pid: 4410, comm: 'bun', utime: 612, stime: 144, threads: 14 }), procStat({ pid: 4410, comm: 'bun', utime: 624, stime: 150, threads: 14 })],
            status: [procStatus({ name: 'bun', pid: 4410, rssKb: 99000, hwmKb: 110000, threads: 14 }), procStatus({ name: 'bun', pid: 4410, rssKb: 104884, hwmKb: 118276, threads: 14 })],
        },
        4455: {
            stat: [procStat({ pid: 4455, comm: 'bun', ppid: 4410, utime: 40, stime: 10, threads: 3 }), procStat({ pid: 4455, comm: 'bun', ppid: 4410, utime: 40, stime: 10, threads: 3 })],
            status: [procStatus({ name: 'bun', pid: 4455, ppid: 4410, rssKb: 20480, hwmKb: 20480, threads: 3 }), procStatus({ name: 'bun', pid: 4455, ppid: 4410, rssKb: 20480, hwmKb: 20480, threads: 3 })],
        },
    });

    test('reads each server process twice, 60 s apart, and records its RSS and CPU for Bun', async () => {
        const clock = fakeClock();
        const adb = serverAdb({ runtime: 'bun', procs: bunProcs(), clock });
        const snapshot = await collectDevicePerfSnapshot({ adb, pkg: PKG, sleep: clock.sleep, now: clock.now });
        expect(SERVER_IDLE_WINDOW_MS).toBe(60_000);
        expect(clock.slept).toEqual([60_000]);
        expect(snapshot.serverProcess).toEqual({
            runtime: 'bun',
            idleWindowMs: 60_000,
            elapsedMs: 60_000,
            vmRssMb: 122.4,
            cpuPercent: 0.3,
            processes: [
                { pid: 4410, name: 'bun', runtime: 'bun', vmRssMb: 102.4, vmHwmMb: 115.5, threads: 14, cpuPercent: 0.3 },
                { pid: 4455, name: 'libbun.so', runtime: 'bun', vmRssMb: 20, vmHwmMb: 20, threads: 3, cpuPercent: 0 },
            ],
        });
        // Both files of each pid are read at the start and the end of the window, through run-as.
        expect(adb.reads.map(read => [read.pid, read.kind, read.at - 1_000_000])).toEqual([
            [4410, 'stat', 0], [4410, 'status', 0], [4455, 'stat', 0], [4455, 'status', 0],
            [4410, 'stat', 60_000], [4410, 'status', 60_000], [4455, 'stat', 60_000], [4455, 'status', 60_000],
        ]);
    });

    test('records the same fields for Node.js, so the two runtimes compare', async () => {
        const clock = fakeClock();
        const procs = {
            4410: {
                stat: [procStat({ pid: 4410, comm: 'libnode.so', utime: 900, stime: 300, threads: 11 }), procStat({ pid: 4410, comm: 'libnode.so', utime: 903, stime: 301, threads: 11 })],
                status: [procStatus({ name: 'libnode.so', pid: 4410, rssKb: 61000, hwmKb: 70000, threads: 11 }), procStatus({ name: 'libnode.so', pid: 4410, rssKb: 61440, hwmKb: 70656, threads: 11 })],
            },
        };
        const snapshot = await collectDevicePerfSnapshot({ adb: serverAdb({ runtime: 'node', procs, clock }), pkg: PKG, sleep: clock.sleep, now: clock.now });
        expect(snapshot.serverProcess).toMatchObject({ runtime: 'node', vmRssMb: 60, cpuPercent: 0.07, processes: [{ pid: 4410, runtime: 'node', vmRssMb: 60, vmHwmMb: 69, threads: 11, cpuPercent: 0.07 }] });
    });

    test('records no server process, and waits no minute for it, when none runs', async () => {
        const clock = fakeClock();
        const snapshot = await collectDevicePerfSnapshot({ adb: serverAdb({ runtime: 'none', procs: {}, clock }), pkg: PKG, sleep: clock.sleep, now: clock.now });
        expect(snapshot.serverProcess).toBeNull();
        expect(clock.slept).toEqual([]);
    });

    test('keeps the RSS of a process that was replaced during the window and leaves its CPU out', async () => {
        const clock = fakeClock();
        const procs = bunProcs();
        procs[4410].stat[1] = procStat({ pid: 4410, comm: 'bun', utime: 5, stime: 1, threads: 14, start: 130000 });
        const snapshot = await collectDevicePerfSnapshot({ adb: serverAdb({ runtime: 'bun', procs, clock }), pkg: PKG, sleep: clock.sleep, now: clock.now });
        expect(snapshot.serverProcess.processes[0]).toMatchObject({ pid: 4410, vmRssMb: 102.4, cpuPercent: null });
        expect(snapshot.serverProcess.cpuPercent).toBeNull();
        expect(snapshot.serverProcess.vmRssMb).toBe(122.4);
    });

    test('a process that vanishes before the second read has no row, and the snapshot still comes back', async () => {
        const clock = fakeClock();
        const procs = bunProcs();
        procs[4455].stat.length = 1;
        procs[4455].status.length = 1;
        const snapshot = await collectDevicePerfSnapshot({ adb: serverAdb({ runtime: 'bun', procs, clock }), pkg: PKG, sleep: clock.sleep, now: clock.now });
        expect(snapshot.serverProcess.processes.map(item => item.pid)).toEqual([4410]);
        expect(snapshot.serverProcess).toMatchObject({ vmRssMb: 102.4, cpuPercent: 0.3 });
    });

    test('a failing run-as leaves the other metrics alone', async () => {
        const adb = {
            shellText: async (args) => {
                if (args[0] === 'dumpsys' && args[1] === 'meminfo') return 'TOTAL PSS: 163840 TOTAL RSS: 327680';
                throw new Error('device offline');
            },
        };
        const snapshot = await collectDevicePerfSnapshot({ adb, pkg: PKG, sleep: async () => {} });
        expect(snapshot.serverProcess).toBeNull();
        expect(snapshot.meminfo.totalPssMb).toBe(160);
    });

    test('a server metric is recorded, never gated: no budget names it, however large it is', () => {
        expect(Object.keys(DEFAULT_ANDROID_PERF_BUDGETS).sort()).toEqual([
            'maxAppPssMb', 'maxCpuFrameMs', 'maxFilesMb', 'maxGitMb', 'maxJankyPct', 'maxWarmServerHealthyMs',
        ]);
        const snapshot = { serverProcess: { runtime: 'bun', vmRssMb: 4096, cpuPercent: 250, processes: [] } };
        expect(evaluateAndroidPerfBudgets(snapshot, { ...DEFAULT_ANDROID_PERF_BUDGETS, maxServerRssMb: 1, maxServerCpuPercent: 1 })).toEqual({ ok: true, violations: [] });
    });

    test('puts the runtime, the resident memory and the idle CPU in the summary table', () => {
        const rows = formatPerfSummaryMarkdown({
            serverProcess: { runtime: 'bun', idleWindowMs: 60_000, elapsedMs: 60_012, vmRssMb: 122.4, cpuPercent: 0.3, processes: [{ vmHwmMb: 115.5 }, { vmHwmMb: 20 }] },
        }).join('\n');
        expect(rows).toContain('| Server runtime | Bun |');
        expect(rows).toContain('| Server memory (VmRSS of its processes) | 122.4 MiB |');
        expect(rows).toContain('| Server idle CPU (60 s, of one core) | 0.3% |');
        expect(formatPerfSummaryMarkdown({ serverProcess: { runtime: 'node', idleWindowMs: 60_000, vmRssMb: 60, cpuPercent: null, processes: [] } }).join('\n')).toContain('| Server runtime | Node.js |');
        expect(formatPerfSummaryMarkdown({ serverProcess: { runtime: 'node', idleWindowMs: 60_000, vmRssMb: 60, cpuPercent: null, processes: [] } }).join('\n')).not.toContain('idle CPU');
    });
});
