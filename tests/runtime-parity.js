import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { resolveParityRuntime, runRuntimeParitySuite } from './support/util/runtime-parity-harness.js';

export function parseParityCliArgs(argv, env = process.env) {
    let runtime;
    let logFilePath = env.SILLYBUNNY_PARITY_SERVER_LOG || '';

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === '--runtime' && argv[index + 1]) {
            runtime = argv[++index];
        } else if (arg.startsWith('--runtime=')) {
            runtime = arg.slice('--runtime='.length);
        } else if (arg === '--log-file' && argv[index + 1]) {
            logFilePath = argv[++index];
        } else if (arg.startsWith('--log-file=')) {
            logFilePath = arg.slice('--log-file='.length);
        } else {
            throw new Error(`Unknown argument "${arg}". Supported flags: --runtime <bun|node>, --log-file <path>.`);
        }
    }

    return {
        runtime: resolveParityRuntime(runtime, env),
        logFilePath,
    };
}

export function formatParityCheckLine(runtime, check) {
    return check.skipped
        ? `[runtime-parity:${runtime}] SKIP ${check.title} (${check.skipped})`
        : `[runtime-parity:${runtime}] PASS ${check.title} (${check.durationMs}ms)`;
}

export function formatParitySummary(summary) {
    const skipped = summary.checks.filter(check => check.skipped).length;
    const counts = skipped > 0
        ? `${summary.checks.length - skipped} of ${summary.checks.length} parity checks passed, ${skipped} skipped`
        : `All ${summary.checks.length} parity checks passed`;
    return `[runtime-parity:${summary.runtime}] ${counts} (boot ${summary.bootDurationMs}ms, total ${summary.totalDurationMs}ms).`;
}

async function main() {
    const { runtime, logFilePath } = parseParityCliArgs(process.argv.slice(2));
    console.log(`[runtime-parity:${runtime}] Booting real SillyBunny server with isolated temp data root...`);

    const summary = await runRuntimeParitySuite({
        runtime,
        logFilePath,
        onCheckPass: check => {
            console.log(formatParityCheckLine(runtime, check));
        },
    });

    console.log(formatParitySummary(summary));
}

function resolveEntryPath(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync.native(resolved);
    } catch {
        return resolved;
    }
}

const resolvedArg = process.argv[1] ? resolveEntryPath(process.argv[1]) : '';
const resolvedSelf = resolveEntryPath(fileURLToPath(import.meta.url));
const isEntrypoint = Boolean(resolvedArg) && (
    process.platform === 'win32'
        ? resolvedArg.toLowerCase() === resolvedSelf.toLowerCase()
        : resolvedArg === resolvedSelf
);
if (isEntrypoint) {
    main().catch(error => {
        console.error(`[runtime-parity] FAILED: ${error?.stack || error}`);
        if (error?.serverLogTail) {
            console.error('--- Server log tail ---');
            console.error(error.serverLogTail);
        }
        process.exit(1);
    });
}
