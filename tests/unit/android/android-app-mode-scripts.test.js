import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const launcherSource = readFileSync(path.join(repoRoot, 'start.sh'), 'utf8');
const describePosix = process.platform === 'win32' ? describe.skip : describe;

function extractShellFunction(source, name) {
    const lines = source.split('\n');
    const start = lines.findIndex(line => line.startsWith(`${name}() {`));
    expect(start).toBeGreaterThanOrEqual(0);
    const end = lines.findIndex((line, index) => index > start && line === '}');
    expect(end).toBeGreaterThan(start);
    return lines.slice(start, end + 1).join('\n');
}

function launcherEnv(extraEnv = {}) {
    const env = isolatedGitEnv();
    for (const key of Object.keys(env)) {
        if (key.startsWith('SILLYBUNNY_') || ['TERMUX_VERSION', 'PREFIX', 'BASH_ENV', 'ENV'].includes(key)) {
            delete env[key];
        }
    }
    return { ...env, ...extraEnv };
}

describe('Android app script sources', () => {
    test('the initial minimum version is a single decimal integer', () => {
        expect(readFileSync(path.join(repoRoot, 'android', 'min-app-version'), 'utf8')).toBe('1\n');
    });

    test('APK helper functions remain extractable for shell checks', () => {
        for (const name of ['is_android_app', 'is_termux', 'prefer_node_runtime', 'resolve_package_manager_kind', 'prepare_android_runtime_switch', 'prune_android_node_modules']) {
            expect(extractShellFunction(launcherSource, name)).toMatch(new RegExp(`^${name}\\(\\) \\{`));
        }
        // Never exec Node inside start.sh (preserves exit-75/77 restart loop and StopEscalation parent-child tree).
        const runServerFn = extractShellFunction(launcherSource, 'run_server');
        expect(runServerFn).not.toMatch(/\bexec\s+"\$RUNTIME_CMD"/);
        expect(launcherSource).toContain('supervisor_reload_exit_code=77');
    });

    test('prune_android_node_modules delegates to scripts/prune-android-node-modules.js and preserves package.json, entrypoints, and LICENSE files', () => {
        const pruneFn = extractShellFunction(launcherSource, 'prune_android_node_modules');
        expect(pruneFn).toContain('"$RUNTIME_CMD" "$SCRIPT_DIR/scripts/prune-android-node-modules.js" --node-modules "$SCRIPT_DIR/node_modules"');
        const pruneScript = path.join(repoRoot, 'scripts', 'prune-android-node-modules.js');

        const runPrune = (nmDir) => spawnSync(process.execPath, [pruneScript, '--node-modules', nmDir], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const wasms = [
            'ort-wasm-simd-threaded.wasm',
            'ort-wasm-simd.wasm',
            'ort-wasm-threaded.wasm',
            'ort-wasm.wasm',
        ];
        const tempRoot = mkdtempSync(path.join(tmpdir(), 'sb-android-prune-'));
        try {
            writeFileSync(path.join(tempRoot, 'package.json'), '{"name":"sillybunny"}\n');
            const nm = path.join(tempRoot, 'node_modules');
            const write = (rel, content = 'x') => {
                const target = path.join(nm, rel);
                mkdirSync(path.dirname(target), { recursive: true });
                writeFileSync(target, content);
                return target;
            };

            const keepPkgJson = write('sample-pkg/package.json', '{"name":"sample-pkg"}\n');
            const keepIndexJs = write('sample-pkg/index.js', 'export const ok = true;\n');
            const deadMap = write('sample-pkg/dist/index.js.map', '{}');
            const deadDts = write('sample-pkg/dist/index.d.ts', 'export {};');
            const deadDmts = write('sample-pkg/dist/index.d.mts', 'export {};');
            const deadDcts = write('sample-pkg/dist/index.d.cts', 'export {};');
            const deadDocs = write('sample-pkg/docs/guide.md', '# guide');
            const keepDocsLicense = write('sample-pkg/docs/LICENSE', 'MIT\n');
            const deadTest = write('sample-pkg/test/spec.js', 'test');
            const keepTestWithPkg = write('pkg-with-test-pkg/test/package.json', '{"type":"module"}\n');
            const keepReferencedTest = write('pkg-with-test-main/package.json', '{"name":"pkg-with-test-main","main":"./test/entry.js"}\n');
            const keepReferencedEntry = write('pkg-with-test-main/test/entry.js', 'module.exports = 1;\n');
            const deadScopedTests = write('@scope/lib/tests/a.js', 'test');
            const keepScopedPkg = write('@scope/lib/package.json', '{"name":"@scope/lib"}\n');

            // Case 1: only 3 of 4 active WASMs exist in sillytavern-transformers -> keep ALL onnxruntime-web WASMs.
            for (const w of wasms.slice(0, 3)) {
                write(`sillytavern-transformers/dist/${w}`, 'active-wasm-bytes');
            }
            const ortWasmFiles = wasms.map((w) => write(`onnxruntime-web/dist/${w}`, 'dup-wasm-bytes'));
            const keepOrtJs = write('onnxruntime-web/dist/ort.min.js', 'js');

            let result = runPrune(nm);
            expect(result.status).toBe(0);
            expect(existsSync(keepPkgJson)).toBe(true);
            expect(existsSync(keepIndexJs)).toBe(true);
            expect(existsSync(keepScopedPkg)).toBe(true);
            expect(existsSync(keepTestWithPkg)).toBe(true);
            expect(existsSync(keepDocsLicense)).toBe(true);
            expect(existsSync(keepReferencedTest)).toBe(true);
            expect(existsSync(keepReferencedEntry)).toBe(true);
            expect(existsSync(keepOrtJs)).toBe(true);
            expect(existsSync(deadMap)).toBe(false);
            expect(existsSync(deadDts)).toBe(false);
            expect(existsSync(deadDmts)).toBe(false);
            expect(existsSync(deadDcts)).toBe(false);
            expect(existsSync(deadDocs)).toBe(false);
            expect(existsSync(deadTest)).toBe(false);
            expect(existsSync(deadScopedTests)).toBe(false);
            for (const ortFile of ortWasmFiles) {
                expect(existsSync(ortFile)).toBe(true);
            }

            // Case 2: all 4 active WASMs exist in sillytavern-transformers/dist -> prune duplicate onnxruntime-web WASMs.
            write(`sillytavern-transformers/dist/${wasms[3]}`, 'active-wasm-bytes');
            result = runPrune(nm);
            expect(result.status).toBe(0);
            for (const w of wasms) {
                expect(existsSync(path.join(nm, 'sillytavern-transformers', 'dist', w))).toBe(true);
                expect(existsSync(path.join(nm, 'onnxruntime-web', 'dist', w))).toBe(false);
            }
            expect(existsSync(keepOrtJs)).toBe(true);
        } finally {
            rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});

describePosix('Android app launcher runtime selection', () => {
    let functions;

    beforeAll(() => {
        functions = ['is_truthy', 'is_android_app', 'is_termux', 'prefer_node_runtime']
            .map(name => extractShellFunction(launcherSource, name))
            .join('\n\n');
    });

    function runFunction(name, env = {}, prelude = '') {
        return spawnSync('bash', ['-c', `set -euo pipefail\n${functions}\n${prelude}\n${name}`], {
            env: launcherEnv(env),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    }

    test.each([
        ['1', 0],
        ['', 1],
        ['0', 1],
        ['true', 1],
        ['01', 1],
        [' 1 ', 1],
    ])('is_android_app accepts only the exact flag: %j', (value, status) => {
        const result = runFunction('is_android_app', { SILLYBUNNY_ANDROID_APP: value });
        expect(result.status).toBe(status);
        expect(result.stdout + result.stderr).toBe('');
    });

    test('is_android_app is disabled when the flag is unset', () => {
        expect(runFunction('is_android_app').status).toBe(1);
    });

    test.each([
        { TERMUX_VERSION: '0.118.0' },
        { PREFIX: '/data/data/com.termux/files/usr' },
    ])('APK mode takes precedence over Termux detection: %j', termuxEnv => {
        expect(runFunction('is_termux', termuxEnv).status).toBe(0);
        expect(runFunction('is_termux', { ...termuxEnv, SILLYBUNNY_ANDROID_APP: '1' }).status).toBe(1);
        expect(runFunction('is_termux', { ...termuxEnv, SILLYBUNNY_ANDROID_APP: 'true' }).status).toBe(0);
    });

    test.each([
        [{}, 0],
        [{ SILLYBUNNY_USE_NODE: '1' }, 0],
        [{ SILLYBUNNY_USE_BUN: '1' }, 1],
        [{ SILLYBUNNY_USE_BUN: 'TRUE' }, 1],
        [{ SILLYBUNNY_USE_BUN: '0' }, 0],
        [{ SILLYBUNNY_USE_NODE: '1', SILLYBUNNY_USE_BUN: '1' }, 0],
        [{ TERMUX_VERSION: '0.118.0', SILLYBUNNY_TERMUX_RUNTIME: 'bun' }, 0],
    ])('APK runtime overrides stay silent and bypass host detection: %j', (env, status) => {
        const result = runFunction('prefer_node_runtime', { SILLYBUNNY_ANDROID_APP: '1', ...env },
            'uname() { printf "unexpected host detection\\n" >&2; return 99; }');
        expect(result.status).toBe(status);
        expect(result.stdout + result.stderr).toBe('');
    });

    test('non-APK macOS auto-selection keeps its existing message', () => {
        const result = runFunction('prefer_node_runtime', {}, 'uname() { echo Darwin; }');
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('[SillyBunny] macOS detected — using Node.js to avoid Bun CPU overhead (oven-sh/bun#26415)\n');
        expect(result.stderr).toBe('');
    });
});

describePosix('Android app launcher without prerequisite installation', () => {
    let workDir;
    let binDir;
    let homeDir;

    beforeAll(() => {
        workDir = mkdtempSync(path.join(tmpdir(), 'sb-android-launcher-'));
        binDir = path.join(workDir, 'bin');
        homeDir = path.join(workDir, 'home');
        mkdirSync(binDir);
        mkdirSync(homeDir);
        mkdirSync(path.join(workDir, 'scripts'));
        writeFileSync(path.join(workDir, 'start.sh'), launcherSource);
        writeFileSync(path.join(workDir, 'scripts', 'install-prerequisites.sh'), 'echo unexpected-prerequisites >&2\nexit 91\n');
        for (const runtime of ['node', 'npm', 'bun']) {
            writeFileSync(path.join(binDir, runtime), `#!/bin/bash\nprintf '${runtime}: %s\\n' "$*" >> "$TEST_CALLS"\n`, { mode: 0o755 });
        }
    });

    afterAll(() => {
        if (workDir) {
            rmSync(workDir, { recursive: true, force: true });
        }
    });

    test.each(['node', 'bun'])('APK %s launch skips prerequisites even with Termux environment', runtime => {
        const callsFile = path.join(workDir, `calls-${runtime}`);
        const result = spawnSync('bash', [path.join(workDir, 'start.sh'), '--skip-self-update', '--port', '54321'], {
            cwd: workDir,
            env: launcherEnv({
                PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
                HOME: homeDir,
                BUN_INSTALL: path.join(homeDir, '.bun'),
                SILLYBUNNY_ANDROID_APP: '1',
                SILLYBUNNY_USE_BUN: runtime === 'bun' ? '1' : '0',
                TERMUX_VERSION: '0.118.0',
                PREFIX: '/data/data/com.termux/files/usr',
                TEST_CALLS: callsFile,
            }),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('Dependencies are up to date.\nEntering SillyBunny...\n');
        expect(result.stderr).toBe('');
        const calls = readFileSync(callsFile, 'utf8');
        // Dedicated mode: Node checks node-production and Pure Bun checks bun-production.
        expect(calls).toContain(`${runtime}: ${workDir}/scripts/dependency-state.js check ${runtime}-production\n`);
        expect(calls).toContain(`${runtime}: ${workDir}/src/server-init.js\n`);
        expect(calls).toContain(`${runtime}: ${runtime === 'node' ? '--no-warnings ' : ''}server.js --port 54321\n`);
    });

    test('APK Pure Bun mode runs hardened bun install, clears stale Node node_modules on switch, and launches bun --smol', () => {
        const bunDir = mkdtempSync(path.join(tmpdir(), 'sb-android-pure-bun-'));
        const bunBin = path.join(bunDir, 'bin');
        const callsFile = path.join(bunDir, 'calls');
        const bunCache = path.join(bunDir, 'bun-cache');
        try {
            mkdirSync(bunBin);
            mkdirSync(path.join(bunDir, 'scripts'));
            mkdirSync(path.join(bunDir, 'node_modules'), { recursive: true });
            mkdirSync(bunCache, { recursive: true });
            writeFileSync(path.join(bunCache, 'cached.tgz'), 'cache');
            writeFileSync(path.join(bunDir, 'start.sh'), launcherSource);
            writeFileSync(path.join(bunDir, 'bun.lock'), '{}\n');
            writeFileSync(path.join(bunDir, 'node_modules', 'stale-from-npm.txt'), 'stale');
            writeFileSync(
                path.join(bunDir, 'node_modules', '.sillybunny-dependencies.json'),
                '{"version":1,"profiles":{"node-production":{"hash":"abc"}}}\n',
            );
            writeFileSync(
                path.join(bunBin, 'bun'),
                '#!/bin/bash\nprintf \'bun: %s\\n\' "$*" >> "$TEST_CALLS"\nif [[ "$1" == */dependency-state.js && "$2" == check ]]; then exit 1; fi\n',
                { mode: 0o755 },
            );
            for (const cmd of ['node', 'npm']) {
                writeFileSync(
                    path.join(bunBin, cmd),
                    `#!/bin/bash\nprintf '${cmd}: %s\\n' "$*" >> "$TEST_CALLS"\n`,
                    { mode: 0o755 },
                );
            }
            const result = spawnSync('bash', [path.join(bunDir, 'start.sh'), '--skip-self-update', '--port', '54321'], {
                cwd: bunDir,
                env: launcherEnv({
                    PATH: `${bunBin}${path.delimiter}${process.env.PATH}`,
                    HOME: homeDir,
                    BUN_INSTALL_CACHE_DIR: bunCache,
                    SILLYBUNNY_ANDROID_APP: '1',
                    SILLYBUNNY_USE_BUN: '1',
                    SILLYBUNNY_BUN_SMOL: '1',
                    TEST_CALLS: callsFile,
                }),
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            expect(result.status).toBe(0);
            const calls = readFileSync(callsFile, 'utf8');
            expect(calls).toContain(`bun: ${bunDir}/scripts/dependency-state.js check bun-production\n`);
            expect(calls).toContain(
                'bun: install --frozen-lockfile --ignore-scripts --minimum-release-age=604800 --backend=copyfile --no-progress --no-summary --production\n',
            );
            expect(calls).not.toContain('npm:');
            expect(calls).toContain(`bun: ${bunDir}/scripts/dependency-state.js mark bun-production\n`);
            expect(calls).toContain('bun: --smol server.js --port 54321\n');
            expect(existsSync(path.join(bunDir, 'node_modules', 'stale-from-npm.txt'))).toBe(false);
            expect(existsSync(bunCache)).toBe(false);
        } finally {
            rmSync(bunDir, { recursive: true, force: true });
        }
    });

    test('warm Android node boot skips redundant dependency-state and init spawns until HEAD changes', () => {
        const repoDir = mkdtempSync(path.join(tmpdir(), 'sb-android-fastboot-'));
        try {
            mkdirSync(path.join(repoDir, 'scripts'));
            mkdirSync(path.join(repoDir, 'default'));
            mkdirSync(path.join(repoDir, 'public'));
            mkdirSync(path.join(repoDir, 'node_modules', 'express'), { recursive: true });
            mkdirSync(path.join(repoDir, 'node_modules', 'send'), { recursive: true });
            mkdirSync(path.join(repoDir, 'node_modules', 'serve-static'), { recursive: true });
            mkdirSync(path.join(repoDir, '.git', 'refs', 'heads'), { recursive: true });
            writeFileSync(path.join(repoDir, 'start.sh'), launcherSource);
            writeFileSync(path.join(repoDir, 'package.json'), '{"name":"sillybunny"}\n');
            writeFileSync(path.join(repoDir, 'package-lock.json'), '{}\n');
            writeFileSync(path.join(repoDir, 'default', 'config.yaml'), 'port: 8000\n');
            writeFileSync(path.join(repoDir, 'config.yaml'), 'port: 8000\n');
            writeFileSync(path.join(repoDir, 'public', 'index.html'), '<!doctype html>\n');
            writeFileSync(path.join(repoDir, 'node_modules', 'express', 'package.json'), '{"name":"express"}\n');
            writeFileSync(path.join(repoDir, 'node_modules', 'send', 'package.json'), '{"name":"send"}\n');
            writeFileSync(path.join(repoDir, 'node_modules', 'serve-static', 'package.json'), '{"name":"serve-static"}\n');
            writeFileSync(path.join(repoDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1}\n');
            writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/release\n');
            writeFileSync(path.join(repoDir, '.git', 'refs', 'heads', 'release'), '1111111111111111111111111111111111111111\n');

            const runBoot = (label, versionCode = '1') => {
                const callsFile = path.join(repoDir, `calls-${label}`);
                const result = spawnSync('bash', [path.join(repoDir, 'start.sh'), '--skip-self-update', '--port', '54321'], {
                    cwd: repoDir,
                    env: launcherEnv({
                        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
                        HOME: homeDir,
                        SILLYBUNNY_ANDROID_APP: '1',
                        SILLYBUNNY_ANDROID_APP_VERSION_CODE: versionCode,
                        TEST_CALLS: callsFile,
                    }),
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
                return { result, calls: readFileSync(callsFile, 'utf8') };
            };

            // First boot has no fast-boot stamp yet, so it runs dependency-state + server-init.js and writes the stamp.
            const first = runBoot('first');
            expect(first.result.status).toBe(0);
            expect(first.calls).toContain('dependency-state.js check node-production');
            expect(first.calls).toContain('src/server-init.js\n');

            // Second boot matches the stamp and launches server.js directly.
            const second = runBoot('second');
            expect(second.result.status).toBe(0);
            expect(second.calls).not.toContain('dependency-state.js');
            expect(second.calls).not.toContain('src/server-init.js');
            expect(second.calls).toContain('node: --no-warnings server.js --port 54321\n');

            // Advancing HEAD invalidates the stamp so dependency checks and init run again.
            writeFileSync(path.join(repoDir, '.git', 'refs', 'heads', 'release'), '2222222222222222222222222222222222222222\n');
            const third = runBoot('third');
            expect(third.result.status).toBe(0);
            expect(third.calls).toContain('dependency-state.js check node-production');
            expect(third.calls).toContain('src/server-init.js\n');

            // Upgrading the APK versionCode also invalidates the stamp.
            const fourth = runBoot('fourth', '2');
            expect(fourth.result.status).toBe(0);
            expect(fourth.calls).toContain('dependency-state.js check node-production');
            expect(fourth.calls).toContain('src/server-init.js\n');
        } finally {
            rmSync(repoDir, { recursive: true, force: true });
        }
    });
});


// The runtime switch tests run the whole launcher against stub runtimes. The stubs model what the real tools do
// to node_modules: `check` passes only for a profile that the marker lists, `mark` writes the marker, and an
// installer creates a partial tree, then fails when TEST_OFFLINE is set (no network, or any other install failure).
const SWITCH_KEEP_DIR = '.sillybunny-runtime-switch';
const SWITCH_STUB = String.raw`#!/bin/bash
printf '%s: %s\n' "$(basename "$0")" "$*" >> "$TEST_CALLS"
case "$1" in
    */dependency-state.js)
        marker="$PWD/node_modules/.sillybunny-dependencies.json"
        if [[ "$2" == check ]]; then
            [[ "$TEST_CHECK_FAILS" != 1 && -f "$marker" ]] && grep -q "\"$3\"" "$marker"
            exit
        fi
        printf '{"version":1,"profiles":{"%s":{}}}\n' "$3" > "$marker"
        exit 0
        ;;
esac
if [[ ( "$(basename "$0")" == bun && "$1" == install ) || ( "$(basename "$0")" == npm && "$1" == ci ) ]]; then
    old=no; kept=no
    [[ -e "$PWD/node_modules/old-pkg" ]] && old=yes
    [[ -e "$PWD/__KEEP__/node_modules/old-pkg" ]] && kept=yes
    printf 'install sees old=%s kept=%s\n' "$old" "$kept" >> "$TEST_CALLS"
    mkdir -p "$PWD/node_modules/new-pkg"
    printf 'partial' > "$PWD/node_modules/new-pkg/partial.txt"
    [[ "$TEST_TOUCH_LOCK" == 1 ]] && printf 'rewritten\n' >> "$PWD/bun.lock"
    if [[ "$TEST_OFFLINE" == 1 ]]; then
        echo "network unreachable" >&2
        exit "$(( TEST_INSTALL_STATUS ? TEST_INSTALL_STATUS : 7 ))"
    fi
fi
exit 0
`.replaceAll('__KEEP__', SWITCH_KEEP_DIR);

describePosix('Android app runtime switch keeps the previous packages', () => {
    let rootDir;
    let binDir;
    let homeDir;
    let counter = 0;

    beforeAll(() => {
        rootDir = mkdtempSync(path.join(tmpdir(), 'sb-android-switch-'));
        binDir = path.join(rootDir, 'bin');
        homeDir = path.join(rootDir, 'home');
        mkdirSync(binDir);
        mkdirSync(homeDir);
        for (const runtime of ['bun', 'node', 'npm']) {
            writeFileSync(path.join(binDir, runtime), SWITCH_STUB, { mode: 0o755 });
        }
    });

    afterAll(() => {
        if (rootDir) {
            rmSync(rootDir, { recursive: true, force: true });
        }
    });

    function marker(profile) {
        return `{"version":1,"profiles":{"${profile}":{}}}\n`;
    }

    /** A checkout whose node_modules holds an installed tree of `profile`, or none when `profile` is null. */
    function checkout(profile) {
        const dir = path.join(rootDir, `checkout-${counter++}`);
        mkdirSync(path.join(dir, 'scripts'), { recursive: true });
        writeFileSync(path.join(dir, 'start.sh'), launcherSource);
        writeFileSync(path.join(dir, 'package.json'), '{"name":"sillybunny"}\n');
        writeFileSync(path.join(dir, 'bun.lock'), '{}\n');
        writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
        if (profile) {
            mkdirSync(path.join(dir, 'node_modules', 'old-pkg'), { recursive: true });
            mkdirSync(path.join(dir, 'node_modules', '.cache'), { recursive: true });
            writeFileSync(path.join(dir, 'node_modules', 'old-pkg', 'package.json'), '{"name":"old-pkg"}\n');
            writeFileSync(path.join(dir, 'node_modules', '.cache', '.sillybunny-boot-stamp'), 'old-stamp\n');
            writeFileSync(path.join(dir, 'node_modules', '.sillybunny-dependencies.json'), marker(profile));
        }
        return dir;
    }

    function launch(dir, { runtime, offline = false, status, app = true, stale = false, touchLock = false }) {
        const calls = path.join(dir, 'calls');
        writeFileSync(calls, '');
        const env = {
            PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
            HOME: homeDir,
            BUN_INSTALL: path.join(homeDir, '.bun'),
            SILLYBUNNY_USE_BUN: runtime === 'bun' ? '1' : '0',
            TEST_CALLS: calls,
        };
        if (runtime === 'node') env.SILLYBUNNY_USE_NODE = '1';
        if (app) env.SILLYBUNNY_ANDROID_APP = '1';
        if (offline) env.TEST_OFFLINE = '1';
        if (stale) env.TEST_CHECK_FAILS = '1';
        if (touchLock) env.TEST_TOUCH_LOCK = '1';
        if (status !== undefined) env.TEST_INSTALL_STATUS = String(status);
        const result = spawnSync('bash', [path.join(dir, 'start.sh'), '--skip-self-update', '--port', '54321'], {
            cwd: dir,
            env: launcherEnv(env),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { result, calls: readFileSync(calls, 'utf8') };
    }

    const modules = dir => path.join(dir, 'node_modules');
    const markerText = dir => readFileSync(path.join(modules(dir), '.sillybunny-dependencies.json'), 'utf8');
    const keepDir = dir => path.join(dir, SWITCH_KEEP_DIR);

    test('a switch to Bun moves the Node.js packages aside during the install and deletes them once Bun marked the new ones', () => {
        const dir = checkout('node-production');
        const { result, calls } = launch(dir, { runtime: 'bun' });
        expect(result.status).toBe(0);
        expect(calls).toContain('install sees old=no kept=yes\n');
        expect(existsSync(keepDir(dir))).toBe(false);
        expect(existsSync(path.join(modules(dir), 'old-pkg'))).toBe(false);
        expect(existsSync(path.join(modules(dir), 'new-pkg'))).toBe(true);
        expect(markerText(dir)).toContain('"bun-production"');
    });

    test('a switch to Node.js moves the Bun packages aside during the install and deletes them once Node.js marked the new ones', () => {
        const dir = checkout('bun-production');
        const { result, calls } = launch(dir, { runtime: 'node' });
        expect(result.status).toBe(0);
        expect(calls).toContain('npm: ci --no-audit --no-fund --omit=dev\n');
        expect(calls).toContain('install sees old=no kept=yes\n');
        expect(existsSync(keepDir(dir))).toBe(false);
        expect(existsSync(path.join(modules(dir), 'old-pkg'))).toBe(false);
        expect(markerText(dir)).toContain('"node-production"');
    });

    test.each([7, 134])('a failed install for Bun puts the Node.js packages and their marker back and exits with status %i', code => {
        const dir = checkout('node-production');
        const { result, calls } = launch(dir, { runtime: 'bun', offline: true, status: code });
        expect(result.status).toBe(code);
        expect(existsSync(keepDir(dir))).toBe(false);
        expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
        expect(existsSync(path.join(modules(dir), 'new-pkg'))).toBe(false);
        expect(readFileSync(path.join(modules(dir), '.cache', '.sillybunny-boot-stamp'), 'utf8')).toBe('old-stamp\n');
        expect(markerText(dir)).toBe(marker('node-production'));
        expect(calls).not.toContain('dependency-state.js mark');
        expect(calls).not.toContain('server.js');
        expect(result.stderr).toContain('[SillyBunny]');
    });

    test('a failed install for Node.js puts the Bun packages and their marker back', () => {
        const dir = checkout('bun-production');
        const { result } = launch(dir, { runtime: 'node', offline: true });
        expect(result.status).toBe(7);
        expect(existsSync(keepDir(dir))).toBe(false);
        expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
        expect(existsSync(path.join(modules(dir), 'new-pkg'))).toBe(false);
        expect(markerText(dir)).toBe(marker('bun-production'));
    });

    test('a failed install also puts back the tracked lock file that it rewrote, so the old marker still matches', () => {
        const dir = checkout('node-production');
        const git = args => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dir, encoding: 'utf8', env: isolatedGitEnv() });
        writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\ncalls\n.sillybunny-runtime-switch/\n');
        expect(git(['init', '-q']).status).toBe(0);
        expect(git(['add', '.gitignore', 'package.json', 'bun.lock', 'package-lock.json', 'start.sh']).status).toBe(0);
        expect(git(['commit', '-q', '-m', 'files']).status).toBe(0);
        const { result } = launch(dir, { runtime: 'bun', offline: true, touchLock: true });
        expect(result.status).toBe(7);
        expect(readFileSync(path.join(dir, 'bun.lock'), 'utf8')).toBe('{}\n');
        expect(git(['status', '--porcelain', '--untracked-files=normal']).stdout).toBe('');
        expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
    });

    test('after a failed switch to Bun, Node.js starts the old install with no network and no installer call', () => {
        const dir = checkout('node-production');
        expect(launch(dir, { runtime: 'bun', offline: true }).result.status).toBe(7);
        const { result, calls } = launch(dir, { runtime: 'node', offline: true });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Dependencies are up to date.');
        expect(calls).not.toContain('npm: ci');
        expect(calls).not.toContain('install sees');
        expect(calls).toContain('node: --no-warnings server.js --port 54321\n');
        expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
    });

    test('a first run with no network finds nothing to keep or restore and fails as before', () => {
        const dir = checkout(null);
        const { result, calls } = launch(dir, { runtime: 'bun', offline: true });
        expect(result.status).toBe(7);
        expect(calls).toContain('install sees old=no kept=no\n');
        expect(existsSync(keepDir(dir))).toBe(false);
        expect(result.stderr).not.toContain('restoring');
    });

    test('the same runtime reinstalls in place and keeps nothing aside', () => {
        const dir = checkout('node-production');
        const { result, calls } = launch(dir, { runtime: 'node', offline: true, stale: true });
        expect(result.status).toBe(7);
        expect(calls).toContain('install sees old=yes kept=no\n');
        expect(existsSync(keepDir(dir))).toBe(false);
    });

    describe('a kept folder that an interrupted start left behind', () => {
        function interrupted(dir, newTree) {
            mkdirSync(path.join(keepDir(dir)), { recursive: true });
            renameSync(modules(dir), path.join(keepDir(dir), 'node_modules'));
            if (newTree === 'partial') {
                mkdirSync(path.join(modules(dir), 'new-pkg'), { recursive: true });
                writeFileSync(path.join(modules(dir), 'new-pkg', 'partial.txt'), 'partial');
            } else if (newTree === 'finished') {
                mkdirSync(path.join(modules(dir), 'new-pkg'), { recursive: true });
                writeFileSync(path.join(modules(dir), '.sillybunny-dependencies.json'), marker('bun-production'));
            }
        }

        test('is restored when node_modules is missing', () => {
            const dir = checkout('node-production');
            interrupted(dir, 'none');
            const { result, calls } = launch(dir, { runtime: 'node', offline: true });
            expect(result.status).toBe(0);
            expect(calls).not.toContain('install sees');
            expect(existsSync(keepDir(dir))).toBe(false);
            expect(markerText(dir)).toBe(marker('node-production'));
            expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
        });

        test('is restored over a partial install that has no marker', () => {
            const dir = checkout('node-production');
            interrupted(dir, 'partial');
            const { result } = launch(dir, { runtime: 'node', offline: true });
            expect(result.status).toBe(0);
            expect(existsSync(keepDir(dir))).toBe(false);
            expect(existsSync(path.join(modules(dir), 'new-pkg'))).toBe(false);
            expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
            expect(markerText(dir)).toBe(marker('node-production'));
        });

        test('is deleted when node_modules holds a finished install', () => {
            const dir = checkout('node-production');
            interrupted(dir, 'finished');
            const { result, calls } = launch(dir, { runtime: 'bun', offline: true });
            expect(result.status).toBe(0);
            expect(calls).not.toContain('install sees');
            expect(existsSync(keepDir(dir))).toBe(false);
            expect(existsSync(path.join(modules(dir), 'new-pkg'))).toBe(true);
            expect(existsSync(path.join(modules(dir), 'old-pkg'))).toBe(false);
        });
    });

    test('outside the app a runtime switch deletes nothing and keeps nothing aside', () => {
        const dir = checkout('node-production');
        const { result, calls } = launch(dir, { runtime: 'bun', offline: true, app: false });
        expect(result.status).toBe(7);
        expect(calls).toContain('install sees old=yes kept=no\n');
        expect(existsSync(keepDir(dir))).toBe(false);
        expect(existsSync(path.join(modules(dir), 'old-pkg', 'package.json'))).toBe(true);
    });

    test('the kept folder holds only an ignored node_modules, so the self-update status check stays clean', () => {
        const dir = checkout('node-production');
        writeFileSync(path.join(dir, '.gitignore'), readFileSync(path.join(repoRoot, '.gitignore'), 'utf8'));
        mkdirSync(path.join(keepDir(dir), 'node_modules', 'old-pkg'), { recursive: true });
        writeFileSync(path.join(keepDir(dir), 'node_modules', 'old-pkg', 'package.json'), '{}\n');
        const git = args => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dir, encoding: 'utf8', env: isolatedGitEnv() });
        expect(git(['init', '-q']).status).toBe(0);
        expect(git(['add', '.gitignore', 'package.json', 'bun.lock', 'package-lock.json', 'start.sh']).status).toBe(0);
        expect(git(['commit', '-q', '-m', 'files']).status).toBe(0);
        const status = git(['status', '--porcelain', '--untracked-files=normal']);
        expect(status.status).toBe(0);
        expect(status.stdout).toBe('');
    });
});
