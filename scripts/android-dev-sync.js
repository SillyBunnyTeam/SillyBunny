#!/usr/bin/env node
/**
 * Instant On-Device USB Web Dev Loop for SillyBunny Android Debug APKs (APK-10).
 *
 * Syncs local frontend (`public/`) and server (`src/`, `server.js`, `default/`) edits directly into
 * a USB-connected debug APK (`io.github.sillybunnyteam.sillybunny.debug`) in ~1 second without
 * rebuilding an APK or pushing to GitHub, OR serves a local bare git mirror over `adb reverse`.
 *
 * Usage:
 *   node scripts/android-dev-sync.mjs push [--files path1,path2] [--watch] [--serial ID] [--dry-run]
 *   node scripts/android-dev-sync.mjs serve-git [--port 18444] [--serial ID] [--dry-run]
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, watch } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const DEBUG_PACKAGE = 'io.github.sillybunnyteam.sillybunny.debug';
export const REMOTE_CHECKOUT_REL = 'files/SillyBunny';

/** Top-level paths permitted to sync into the device checkout (never user data, secrets, or node_modules). */
export const ALLOWED_SYNC_PREFIXES = Object.freeze([
    'public/',
    'src/',
    'default/',
    'scripts/',
    'server.js',
    'package.json',
    'start.sh',
]);

export const FORBIDDEN_SYNC_SEGMENTS = Object.freeze([
    '.git',
    'node_modules',
    'data',
    'dist',
    'android',
    'tests',
    '.env',
]);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Validates and normalizes a repo-relative path for pushing into the debug app's checkout.
 * Rejects absolute paths, path traversal, forbidden directories (data/, .git/, node_modules/),
 * and anything outside ALLOWED_SYNC_PREFIXES.
 * @param {string} rawPath
 * @returns {string} POSIX-normalized repo-relative path
 */
export function normalizeSyncPath(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
        throw new Error('Sync path must be a non-empty string.');
    }
    const posix = rawPath.trim().replaceAll('\\', '/').replace(/^\.\//, '');
    if (posix.startsWith('/') || /^[A-Za-z]:/.test(posix) || posix.includes('\0')) {
        throw new Error(`Refusing non-relative path: ${rawPath}`);
    }
    const segments = posix.split('/');
    if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
        throw new Error(`Refusing unsafe path traversal: ${rawPath}`);
    }
    if (FORBIDDEN_SYNC_SEGMENTS.includes(segments[0])) {
        throw new Error(`Refusing protected path outside web/server sync scope: ${posix}`);
    }
    const allowed = ALLOWED_SYNC_PREFIXES.some(prefix =>
        prefix.endsWith('/') ? posix.startsWith(prefix) : posix === prefix,
    );
    if (!allowed) {
        throw new Error(`Path "${posix}" is outside allowed sync scope (${ALLOWED_SYNC_PREFIXES.join(', ')}).`);
    }
    return posix;
}

/**
 * Encodes one or more `{ name, content }` regular files into a standard POSIX ustar tar archive
 * Buffer with zero external `tar` binary dependencies (works identically on Windows, macOS, Linux).
 * @param {Array<{ name: string, content: Buffer, mode?: number }>} entries
 * @returns {Buffer}
 */
export function buildUstarTar(entries) {
    const chunks = [];
    for (const entry of entries) {
        const nameBytes = Buffer.from(entry.name, 'utf8');
        let nameField = entry.name;
        let prefixField = '';
        if (nameBytes.length > 100) {
            const splitAt = entry.name.lastIndexOf('/');
            if (splitAt <= 0) {
                throw new Error(`Tar entry name exceeds 100 bytes without directory prefix: ${entry.name}`);
            }
            prefixField = entry.name.slice(0, splitAt);
            nameField = entry.name.slice(splitAt + 1);
            if (Buffer.byteLength(nameField, 'utf8') > 100 || Buffer.byteLength(prefixField, 'utf8') > 155) {
                throw new Error(`Tar entry path exceeds POSIX ustar limits: ${entry.name}`);
            }
        }
        const header = Buffer.alloc(512, 0);
        const content = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content);
        const mode = (entry.mode ?? 0o644).toString(8).padStart(7, '0');
        const size = content.length.toString(8).padStart(11, '0');
        const mtime = Math.floor(Date.now() / 1000).toString(8).padStart(11, '0');

        header.write(nameField, 0, 100, 'utf8');
        header.write(`${mode}\0`, 100, 8, 'ascii');
        header.write('0000000\0', 108, 8, 'ascii'); // uid
        header.write('0000000\0', 116, 8, 'ascii'); // gid
        header.write(`${size}\0`, 124, 12, 'ascii');
        header.write(`${mtime}\0`, 136, 12, 'ascii');
        header.fill(0x20, 148, 156); // checksum placeholder spaces
        header.write('0', 156, 1, 'ascii'); // regular file
        header.write('ustar\0', 257, 6, 'ascii');
        header.write('00', 263, 2, 'ascii');
        if (prefixField) {
            header.write(prefixField, 345, 155, 'utf8');
        }

        let checksum = 0;
        for (let i = 0; i < 512; i++) {
            checksum += header[i];
        }
        header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

        chunks.push(header);
        if (content.length > 0) {
            chunks.push(content);
            const remainder = content.length % 512;
            if (remainder !== 0) {
                chunks.push(Buffer.alloc(512 - remainder, 0));
            }
        }
    }
    // End-of-archive marker: two 512-byte zero blocks.
    chunks.push(Buffer.alloc(1024, 0));
    return Buffer.concat(chunks);
}

/**
 * Parses CLI options for `android-dev-sync.mjs`.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
    const args = [...argv];
    let command = 'push';
    if (args.length > 0 && !args[0].startsWith('-')) {
        command = args.shift();
    }
    if (!['push', 'serve-git', 'help'].includes(command)) {
        throw new Error(`Unknown command "${command}". Expected "push" or "serve-git".`);
    }
    const options = {
        command,
        files: [],
        watch: false,
        serial: null,
        port: 18444,
        dryRun: false,
        help: command === 'help',
    };

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '-h' || arg === '--help') {
            options.help = true;
        } else if (arg === '--watch') {
            options.watch = true;
        } else if (arg === '--dry-run') {
            options.dryRun = true;
        } else if (arg === '--serial') {
            const value = args[++i];
            if (!value) throw new Error('--serial requires a device serial');
            options.serial = value;
        } else if (arg === '--port') {
            const value = Number(args[++i]);
            if (!Number.isInteger(value) || value < 1024 || value > 65535) {
                throw new Error('--port must be an integer between 1024 and 65535');
            }
            options.port = value;
        } else if (arg === '--files') {
            const value = args[++i];
            if (!value) throw new Error('--files requires a comma-separated list of repo-relative paths');
            for (const item of value.split(',').map(s => s.trim()).filter(Boolean)) {
                options.files.push(normalizeSyncPath(item));
            }
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }
    return options;
}

/**
 * Builds the `adb` invocation arguments for pushing a ustar archive into the debug APK checkout.
 * Always targets `io.github.sillybunnyteam.sillybunny.debug` (release APKs block `run-as`).
 * @param {{ serial?: string|null }} [options]
 * @returns {string[]}
 */
export function buildAdbPushTarArgs({ serial = null } = {}) {
    const prefix = serial ? ['-s', serial] : [];
    return [
        ...prefix,
        'exec-in',
        'run-as',
        DEBUG_PACKAGE,
        'tar',
        '-xf',
        '-',
        '-C',
        REMOTE_CHECKOUT_REL,
    ];
}

/**
 * Discovers modified/untracked files under allowed sync prefixes via `git status --porcelain`.
 * @param {string} [repoRoot=REPO_ROOT]
 * @returns {string[]}
 */
export function discoverChangedSyncFiles(repoRoot = REPO_ROOT) {
    const result = spawnSync('git', ['status', '--porcelain=v1', '-uall', '--', 'public', 'src', 'default', 'scripts', 'server.js', 'start.sh'], {
        cwd: repoRoot,
        encoding: 'utf8',
    });
    if (result.status !== 0) {
        throw new Error(`git status failed: ${(result.stderr || '').trim()}`);
    }
    const files = [];
    for (const line of result.stdout.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const status = line.slice(0, 2);
        if (status.includes('D')) continue;
        let rel = line.slice(3).trim();
        if (rel.includes(' -> ')) {
            rel = rel.split(' -> ').pop().trim();
        }
        rel = rel.replace(/^"|"$/g, '');
        try {
            const normalized = normalizeSyncPath(rel);
            const fullPath = path.join(repoRoot, normalized);
            if (existsSync(fullPath) && statSync(fullPath).isFile()) {
                files.push(normalized);
            }
        } catch {
            // Skip files outside sync allowlist.
        }
    }
    return [...new Set(files)].sort();
}

function pushFilesToDevice(relPaths, { serial = null, dryRun = false, repoRoot = REPO_ROOT } = {}) {
    const normalized = [...new Set(relPaths.map(normalizeSyncPath))].sort();
    if (normalized.length === 0) {
        console.log('[android-dev] No modified files in public/ or src/ to push.');
        return { count: 0, bytes: 0 };
    }

    const entries = normalized.map(rel => {
        const full = path.join(repoRoot, rel);
        const stat = statSync(full);
        return {
            name: rel,
            content: readFileSync(full),
            mode: rel.endsWith('.sh') ? 0o755 : (stat.mode & 0o777) || 0o644,
        };
    });
    const archive = buildUstarTar(entries);
    const adbArgs = buildAdbPushTarArgs({ serial });

    if (dryRun) {
        console.log(`[android-dev] DRY RUN: adb ${adbArgs.join(' ')}`);
        console.log(`[android-dev] Would stream ${entries.length} file(s) (${archive.length} tar bytes):`);
        for (const rel of normalized) {
            console.log(`  - ${rel}`);
        }
        return { count: entries.length, bytes: archive.length };
    }

    const result = spawnSync('adb', adbArgs, {
        input: archive,
        stdio: ['pipe', 'inherit', 'pipe'],
    });
    if (result.error) {
        throw new Error(`Failed to execute adb: ${result.error.message}`);
    }
    if (result.status !== 0) {
        const stderr = (result.stderr?.toString('utf8') || '').trim();
        throw new Error(`adb push failed (exit ${result.status}): ${stderr || 'Ensure USB debugging is enabled and the debug APK is installed.'}`);
    }

    const touchedServer = normalized.some(p => p.startsWith('src/') || p === 'server.js' || p === 'start.sh');
    console.log(`[android-dev] Pushed ${entries.length} file(s) (${archive.length} bytes) into ${DEBUG_PACKAGE}/${REMOTE_CHECKOUT_REL}.`);
    if (touchedServer) {
        console.log('[android-dev] Server files changed — tap Restart server in Android Settings to pick up backend edits.');
    } else {
        console.log('[android-dev] Reload the WebView (or pull/refresh) to see your frontend edit immediately.');
    }
    return { count: entries.length, bytes: archive.length };
}

function runWatchLoop({ serial, dryRun, repoRoot = REPO_ROOT }) {
    const watchDirs = ['public', 'src'].map(dir => path.join(repoRoot, dir)).filter(existsSync);
    const pending = new Set();
    let timer = null;

    const flush = () => {
        timer = null;
        const batch = [...pending];
        pending.clear();
        if (batch.length === 0) return;
        try {
            pushFilesToDevice(batch, { serial, dryRun, repoRoot });
        } catch (error) {
            console.error(`[android-dev] Sync failed: ${error.message}`);
        }
    };

    const watchers = watchDirs.map(dir => watch(dir, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const rel = path.relative(repoRoot, path.join(dir, filename.toString())).replaceAll('\\', '/');
        try {
            const normalized = normalizeSyncPath(rel);
            const full = path.join(repoRoot, normalized);
            if (!existsSync(full) || !statSync(full).isFile()) return;
            pending.add(normalized);
            if (timer) clearTimeout(timer);
            timer = setTimeout(flush, 120);
        } catch {
            // Ignore temp/swap files outside allowlist.
        }
    }));

    console.log(`[android-dev] Watching ${watchDirs.map(d => path.relative(repoRoot, d)).join(', ')} -> ${DEBUG_PACKAGE} (Ctrl+C to stop)...`);
    process.on('SIGINT', () => {
        for (const w of watchers) w.close();
        process.exit(0);
    });
}

function runServeGit({ port, serial, dryRun, repoRoot = REPO_ROOT }) {
    const gitDirResult = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: repoRoot, encoding: 'utf8' });
    if (gitDirResult.status !== 0) {
        throw new Error('Must be run inside a git repository.');
    }
    const gitDir = gitDirResult.stdout.trim();
    const reverseArgs = [...(serial ? ['-s', serial] : []), 'reverse', `tcp:${port}`, `tcp:${port}`];

    if (dryRun) {
        console.log(`[android-dev] DRY RUN: git update-server-info && adb ${reverseArgs.join(' ')}`);
        console.log(`[android-dev] Would serve ${gitDir} at http://127.0.0.1:${port}/repo.git`);
        return;
    }

    const updateInfo = spawnSync('git', ['update-server-info'], { cwd: repoRoot, encoding: 'utf8' });
    if (updateInfo.status !== 0) {
        throw new Error(`git update-server-info failed: ${updateInfo.stderr}`);
    }

    const adbRev = spawnSync('adb', reverseArgs, { encoding: 'utf8' });
    if (adbRev.status !== 0) {
        throw new Error(`adb reverse failed: ${(adbRev.stderr || adbRev.error?.message || '').trim()}`);
    }

    // Serve read-only dumb HTTP git objects strictly on 127.0.0.1 for debug APK -PdebugRepoUrl.
    const server = http.createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405).end();
            return;
        }
        const urlPath = (req.url || '/').split('?')[0];
        if (!urlPath.startsWith('/repo.git/')) {
            res.writeHead(404).end();
            return;
        }
        const rel = urlPath.slice('/repo.git/'.length);
        const resolved = path.resolve(gitDir, rel);
        if (!resolved.startsWith(path.resolve(gitDir) + path.sep) || !existsSync(resolved) || !statSync(resolved).isFile()) {
            res.writeHead(404).end();
            return;
        }
        const data = readFileSync(resolved);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length });
        if (req.method === 'HEAD') {
            res.end();
        } else {
            res.end(data);
        }
    });

    server.listen(port, '127.0.0.1', () => {
        console.log(`[android-dev] Serving read-only git mirror at http://127.0.0.1:${port}/repo.git (adb reverse active).`);
        console.log(`[android-dev] Build a debug APK with: ./gradlew :app:assembleDebug -PdebugRepoUrl=http://127.0.0.1:${port}/repo.git`);
        console.log('[android-dev] Press Ctrl+C to stop and remove adb reverse.');
    });

    const cleanup = () => {
        server.close();
        spawn('adb', [...(serial ? ['-s', serial] : []), 'reverse', '--remove', `tcp:${port}`], { stdio: 'ignore' });
        process.exit(0);
    };
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);
}

function printHelp() {
    console.log(`Usage:
  npm run android:dev -- push [--files path1,path2] [--watch] [--serial ID] [--dry-run]
  npm run android:dev -- serve-git [--port 18444] [--serial ID] [--dry-run]

Modes:
  push       Streams modified/specified files under public/ or src/ straight into
             ${DEBUG_PACKAGE}/${REMOTE_CHECKOUT_REL} over USB via adb run-as.
             Add --watch to auto-push every saved edit in <1s without rebuilding the APK.
  serve-git  Exposes a read-only local git HTTP mirror over adb reverse so a debug APK built
             with -PdebugRepoUrl=http://127.0.0.1:<port>/repo.git can git clone/pull locally.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    try {
        const opts = parseArgs(process.argv.slice(2));
        if (opts.help) {
            printHelp();
            process.exit(0);
        }
        if (opts.command === 'push') {
            const initial = opts.files.length > 0 ? opts.files : discoverChangedSyncFiles();
            pushFilesToDevice(initial, { serial: opts.serial, dryRun: opts.dryRun });
            if (opts.watch) {
                runWatchLoop({ serial: opts.serial, dryRun: opts.dryRun });
            }
        } else if (opts.command === 'serve-git') {
            runServeGit({ port: opts.port, serial: opts.serial, dryRun: opts.dryRun });
        }
    } catch (error) {
        console.error(`[android-dev] Error: ${error.message}`);
        process.exit(1);
    }
}
