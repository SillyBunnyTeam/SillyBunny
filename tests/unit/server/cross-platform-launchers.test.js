import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const selfUpdateJsPath = path.join(repoRoot, 'scripts', 'self-update.js');
const selfUpdateShPath = path.join(repoRoot, 'scripts', 'self-update.sh');
const startBatPath = path.join(repoRoot, 'Start.bat');
const startNodeBatPath = path.join(repoRoot, 'Start-Node.bat');
const startShPath = path.join(repoRoot, 'start.sh');

const selfUpdateJsSource = fs.readFileSync(selfUpdateJsPath, 'utf8');
const selfUpdateShSource = fs.readFileSync(selfUpdateShPath, 'utf8');
const startBatSource = fs.readFileSync(startBatPath, 'utf8');
const startNodeBatSource = fs.readFileSync(startNodeBatPath, 'utf8');
const startShSource = fs.readFileSync(startShPath, 'utf8');

const hasBun = spawnSync('bun', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0;
const runtimeMatrix = [
    ['node', process.execPath],
    ...(hasBun ? [['bun', 'bun']] : []),
];

let suiteRoot = '';
let emptyGitConfigPath = '';

function resolveUsableBash(probeRoot) {
    const probePath = path.join(probeRoot, 'bash-probe.sh');
    fs.writeFileSync(probePath, '#!/usr/bin/env bash\nset -euo pipefail\nprintf ready\n');
    const candidates = [];

    if (process.platform === 'win32') {
        try {
            const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
            candidates.push(path.resolve(gitExecPath, '..', '..', '..', 'bin', 'bash.exe'));
        } catch {
            // Git Bash discovery is optional on Windows hosts without Git for Windows.
        }
    } else if (process.env.BASH) {
        candidates.push(process.env.BASH);
    }
    candidates.push('bash');

    for (const candidate of [...new Set(candidates.filter(Boolean))]) {
        try {
            const stdout = execFileSync(candidate, [probePath], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                windowsHide: true,
            });
            if (stdout.trim() === 'ready') {
                return candidate;
            }
        } catch {
            // Candidate cannot execute scripts in os.tmpdir() (e.g. unconfigured WSL stub).
        }
    }

    return null;
}

function toPosixShellPath(bashExecutable, targetPath) {
    if (process.platform !== 'win32' || !bashExecutable) {
        return targetPath;
    }

    return execFileSync(bashExecutable, ['-lc', 'cygpath -u "$1"', 'bash', targetPath], {
        encoding: 'utf8',
        windowsHide: true,
    }).trim();
}

function makeGitEnv(extraEnv = {}) {
    const env = isolatedGitEnv({ GIT_CONFIG_GLOBAL: emptyGitConfigPath });
    const setCaseInsensitive = (key, value) => {
        if (process.platform === 'win32') {
            const lower = key.toLowerCase();
            for (const existing of Object.keys(env)) {
                if (existing.toLowerCase() === lower && existing !== key) {
                    delete env[existing];
                }
            }
        }
        if (value === undefined) {
            delete env[key];
        } else {
            env[key] = value;
        }
    };

    for (const [key, value] of Object.entries(extraEnv)) {
        setCaseInsensitive(key, value);
    }
    return env;
}

function git(cwd, ...args) {
    const result = spawnSync('git', args, {
        cwd,
        env: makeGitEnv(),
        encoding: 'utf8',
        windowsHide: true,
    });
    if (result.status !== 0) {
        throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
    }
    return result.stdout.trim();
}

let fixtureCounter = 0;

function createSelfUpdateFixture({ gitInitArgs = [], gitCloneArgs = [] } = {}) {
    fixtureCounter += 1;
    const dir = path.join(suiteRoot, `fixture-${fixtureCounter}`);
    const remoteDir = path.join(dir, 'remote.git');
    // File URLs avoid backslashes in .git/config on Windows so the updater exercises its fast config parser.
    const remoteUrl = pathToFileURL(remoteDir).href;
    const upstreamWorkDir = path.join(dir, 'upstream-work');
    const cloneDir = path.join(dir, 'clone');

    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '--quiet', '--bare', '--initial-branch=release', ...gitInitArgs, remoteDir);
    git(dir, 'init', '--quiet', '--initial-branch=release', ...gitInitArgs, upstreamWorkDir);

    fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'initial\n');
    fs.writeFileSync(path.join(upstreamWorkDir, 'bun.lock'), 'lockfile-v1\n');
    git(upstreamWorkDir, 'add', 'README.md', 'bun.lock');
    git(upstreamWorkDir, 'commit', '--quiet', '-m', 'initial commit');
    git(upstreamWorkDir, 'remote', 'add', 'origin', remoteUrl);
    git(upstreamWorkDir, 'push', '--quiet', '-u', 'origin', 'release');
    git(dir, 'clone', '--quiet', '--branch', 'release', ...gitCloneArgs, remoteUrl, cloneDir);

    return { dir, remoteDir, upstreamWorkDir, cloneDir };
}

function runJsSelfUpdate(runtimeBin, cloneDir, args = [], extraEnv = {}, scriptPath = selfUpdateJsPath) {
    const result = spawnSync(runtimeBin, [scriptPath, '--repo', cloneDir, ...args], {
        cwd: cloneDir,
        env: makeGitEnv(extraEnv),
        encoding: 'utf8',
        windowsHide: true,
    });
    return {
        status: result.status,
        stdout: result.stdout || '',
        stderr: result.stderr || '',
    };
}

function seedRuntimePackages(appDir) {
    const files = [
        ['node_modules', 'express', 'package.json', '{"name":"express","version":"4.22.3"}\n'],
        ['node_modules', 'send', 'package.json', '{"name":"send","version":"0.19.2"}\n'],
        ['node_modules', 'serve-static', 'package.json', '{"name":"serve-static","version":"1.16.3"}\n'],
        ['node_modules', 'mime', 'package.json', '{"name":"mime","version":"3.0.0"}\n'],
        ['node_modules', 'send', 'node_modules', 'mime', 'package.json', '{"name":"mime","version":"1.6.0"}\n'],
    ];

    for (const segments of files) {
        const content = segments.pop();
        const filePath = path.join(appDir, ...segments);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content);
    }
}

const BOOT_FIXTURE_COLD_CALLS = ['dep:check,node-production', 'init', 'server'];

/**
 * Builds an app folder that a launcher can boot in Node.js mode. Every script the launcher
 * calls is a stub that appends one line to boot-calls.log, so a test can read which steps ran.
 */
function createBootApp(name, launcherPath = startShPath) {
    const appDir = path.join(suiteRoot, name);
    for (const folder of ['scripts', 'src', 'default', 'public', 'node_modules']) {
        fs.mkdirSync(path.join(appDir, folder), { recursive: true });
    }

    const logLine = text => `import fs from "node:fs"; fs.appendFileSync("boot-calls.log", ${text});\n`;
    if (launcherPath.endsWith('.bat')) {
        // The trailing `pause` would block an unattended run.
        fs.writeFileSync(
            path.join(appDir, path.basename(launcherPath)),
            fs.readFileSync(launcherPath, 'utf8').replace(/\r\npause\r\n/, '\r\n'),
            'utf8',
        );
    } else {
        fs.copyFileSync(launcherPath, path.join(appDir, path.basename(launcherPath)));
    }
    fs.writeFileSync(path.join(appDir, 'scripts', 'install-prerequisites.sh'), '#!/usr/bin/env bash\necho "prereq" >> boot-calls.log\n');
    fs.writeFileSync(path.join(appDir, 'scripts', 'dependency-state.js'), logLine('`dep:${process.argv.slice(2).join(",")}\\n`'));
    fs.writeFileSync(path.join(appDir, 'src', 'server-init.js'), logLine('"init\\n"'));
    fs.writeFileSync(path.join(appDir, 'src', 'config-init.js'), 'export function addMissingConfigValues() {}\n');
    fs.writeFileSync(path.join(appDir, 'server.js'), logLine('"server\\n"'));
    fs.writeFileSync(path.join(appDir, 'package.json'), '{"name":"sillybunny","type":"module"}\n');
    fs.writeFileSync(path.join(appDir, 'package-lock.json'), '{"lockfileVersion":3}\n');
    fs.writeFileSync(path.join(appDir, 'default', 'config.yaml'), 'port: 4444\n');
    fs.writeFileSync(path.join(appDir, 'config.yaml'), 'port: 4444\n');
    fs.writeFileSync(path.join(appDir, 'public', 'index.html'), '<!doctype html>\n');
    fs.writeFileSync(path.join(appDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1,"profiles":{}}\n');
    seedRuntimePackages(appDir);

    git(suiteRoot, 'init', '--quiet', '--initial-branch=release', appDir);
    git(appDir, 'add', 'package.json', 'package-lock.json', 'default/config.yaml', 'scripts/dependency-state.js', 'src/server-init.js', 'src/config-init.js');
    git(appDir, 'commit', '--quiet', '-m', 'posix boot fixture');
    return appDir;
}

function runStartShIn(appDir, args = ['--skip-self-update'], extraEnv = {}) {
    const result = spawnSync(
        bashExecutable,
        [toPosixShellPath(bashExecutable, path.join(appDir, 'start.sh')), ...args],
        {
            cwd: appDir,
            env: makeGitEnv({ SILLYBUNNY_USE_NODE: '1', ...extraEnv }),
            encoding: 'utf8',
            windowsHide: true,
        },
    );
    return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function runBatIn(appDir, batName, extraEnv = {}) {
    const result = spawnSync('cmd.exe', ['/d', '/c', `call ${batName}`], {
        cwd: appDir,
        env: makeGitEnv({ SILLYBUNNY_USE_NODE: '1', SILLYBUNNY_AUTO_UPDATE: '0', ...extraEnv }),
        encoding: 'utf8',
        windowsHide: true,
    });
    return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function takeBootCalls(appDir) {
    const logPath = path.join(appDir, 'boot-calls.log');
    const calls = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean) : [];
    fs.writeFileSync(logPath, '');
    return calls;
}

function extractShellFunction(source, name) {
    const lines = source.split('\n');
    const start = lines.findIndex(line => line.startsWith(`${name}() {`));
    if (start < 0) {
        throw new Error(`Could not find shell function ${name}`);
    }
    const end = lines.findIndex((line, index) => index > start && line === '}');
    if (end <= start) {
        throw new Error(`Could not find closing brace for shell function ${name}`);
    }
    return lines.slice(start, end + 1).join('\n');
}

const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-perf-launchers-bash-'));
const bashExecutable = resolveUsableBash(probeRoot);
fs.rmSync(probeRoot, { recursive: true, force: true });

const describeWin32 = process.platform === 'win32' ? describe : describe.skip;
const describeWin32Bun = process.platform === 'win32' && hasBun ? describe : describe.skip;
const describeShell = bashExecutable ? describe : describe.skip;

beforeAll(() => {
    suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-perf-launchers-'));
    emptyGitConfigPath = path.join(suiteRoot, 'empty.gitconfig');
    fs.writeFileSync(emptyGitConfigPath, '');
});

afterAll(() => {
    if (suiteRoot) {
        fs.rmSync(suiteRoot, { recursive: true, force: true });
    }
});

describe('cross-platform launcher static and line-ending contracts', () => {
    test('Windows batch launchers preserve strict CRLF line endings', () => {
        expect((startBatSource.match(/(?<!\r)\n/g) || []).length).toBe(0);
        expect((startBatSource.match(/\r\n/g) || []).length).toBeGreaterThan(50);
        expect((startNodeBatSource.match(/(?<!\r)\n/g) || []).length).toBe(0);
        expect((startNodeBatSource.match(/\r\n/g) || []).length).toBeGreaterThan(30);
    });

    test('POSIX shell and ESM self-update scripts preserve strict LF line endings', () => {
        expect(startShSource.includes('\r')).toBe(false);
        expect(selfUpdateShSource.includes('\r')).toBe(false);
        expect(selfUpdateJsSource.includes('\r')).toBe(false);
    });

    test('scripts/self-update.js uses only built-in node:* modules and hardens git invocations', () => {
        const specifiers = [...selfUpdateJsSource.matchAll(/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/gm)]
            .map(match => match[1]);
        expect(specifiers.length).toBeGreaterThan(0);
        expect(specifiers.every(specifier => specifier.startsWith('node:'))).toBe(true);
        expect(selfUpdateJsSource).toContain('\'fetch\', \'--quiet\', \'--no-tags\', \'--\', upstreamRemote');
        expect(selfUpdateJsSource).toContain('ref: refs/heads/.invalid');
        expect(selfUpdateJsSource).toContain('fs.realpathSync');
    });

    test('Start.bat and Start-Node.bat invoke server-init.js directly and fast-check known runtime paths', () => {
        expect(startBatSource).not.toContain('call npm run init');
        expect(startBatSource).not.toContain('call bun run init');
        expect(startNodeBatSource).not.toContain('call npm run init');

        expect(startBatSource).toContain('node "%~dp0src\\server-init.js"');
        expect(startBatSource).toContain('bun "%~dp0src\\server-init.js"');
        expect(startNodeBatSource).toContain('node "%~dp0src\\server-init.js"');

        expect(startBatSource).toContain('"%RUNTIME_CMD%" "%~dp0scripts\\self-update.js" --optional');
        expect(startBatSource).toContain('powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\\Self-Update.ps1" -Optional');
        expect(startBatSource).toContain('if !errorlevel! neq 0 echo Skipping self-update: the updater stopped with exit code !errorlevel!.');

        expect(startBatSource).toContain('if exist "%USERPROFILE%\\.bun\\bin\\bun.exe"');
        expect(startBatSource).toContain('if exist "%ProgramFiles%\\nodejs\\node.exe"');
        expect(startNodeBatSource).toContain('if exist "%ProgramFiles%\\nodejs\\node.exe"');

        expect(startBatSource).toContain('node_modules\\.cache\\.sillybunny-boot-stamp');
        expect(startNodeBatSource).toContain('node_modules\\.cache\\.sillybunny-boot-stamp');
        expect(startBatSource).toContain('"default\\config.yaml" "config.yaml" "scripts\\dependency-state.js"');
        expect(startNodeBatSource).toContain('"default\\config.yaml" "config.yaml" "scripts\\dependency-state.js"');
        expect(startBatSource).toContain('"node_modules\\mime\\package.json" "node_modules\\send\\node_modules\\mime\\package.json"');
        expect(startNodeBatSource).toContain('"node_modules\\mime\\package.json" "node_modules\\send\\node_modules\\mime\\package.json"');
        expect(startBatSource).toContain('node_modules\\send\\node_modules\\mime\\package.json');
        expect(startNodeBatSource).toContain('node_modules\\send\\node_modules\\mime\\package.json');
        expect(startBatSource).toContain('else if exist "!_common_rel!\\packed-refs"');
        expect(startNodeBatSource).toContain('else if exist "!_common_rel!\\packed-refs"');
    });

    test('the three launchers stamp the same files for a warm boot, so a file that one of them misses is not served stale there', () => {
        // Only the Windows job runs the batch files; this reads the lists they hold, so Linux sees one launcher drift from the others.
        const batList = source => source.match(/for %%P in \(((?:"[^"]+"\s*)+)\) do \(/)[1].match(/"([^"]+)"/g).map(item => item.slice(1, -1).replaceAll('\\', '/'));
        const shList = startShSource.match(/for path_item in \\\n((?:\s+[\w./-]+ \\\n)+\s+[\w./-]+); do/)[1].split(/\s*\\\n\s*/).map(item => item.trim()).filter(Boolean);

        expect(shList).toContain('config.yaml');
        expect(batList(startBatSource)).toEqual(shList);
        expect(batList(startNodeBatSource)).toEqual(shList);
    });

    test('start.sh gates install-prerequisites.sh, invokes server-init.js directly, and avoids exec on the server loop', () => {
        expect(startShSource).not.toContain('"$PACKAGE_MANAGER_CMD" run init');
        expect(startShSource).toContain('"$RUNTIME_CMD" "$SCRIPT_DIR/src/server-init.js"');
        expect(startShSource).toContain('if ! have_required_prerequisites; then');
        expect(startShSource).toContain('xcode-select -p');
        expect(startShSource).toContain('ld-linux-*.so.*');
        expect(startShSource).toContain('node_modules/.cache/.sillybunny-boot-stamp');
        expect(startShSource).toContain('node_modules/send/node_modules/mime/package.json');

        const runServerMatch = startShSource.match(/^run_server\(\) \{[\s\S]*?^\}/m);
        expect(runServerMatch).not.toBeNull();
        expect(runServerMatch[0]).not.toMatch(/\bexec\b/);
    });

    test('scripts/self-update.sh runs git status --porcelain once and configures optional fetch timeouts and --no-tags', () => {
        const porcelainMatches = selfUpdateShSource.match(/git status --porcelain --untracked-files=normal/g) || [];
        expect(porcelainMatches).toHaveLength(1);
        expect(selfUpdateShSource).toContain('remote.$upstream_remote.tagOpt=--no-tags');
        expect((selfUpdateShSource.match(/http\.lowSpeedLimit=1\b/g) || [])).toHaveLength(2);
        expect(selfUpdateShSource).not.toContain('http.lowSpeedLimit=1000');
        expect(selfUpdateShSource).toContain('http.lowSpeedTime=$low_speed_time');
        expect(selfUpdateShSource).toContain('fetch --quiet --no-tags -- "$upstream_remote"');
        expect(selfUpdateShSource).toContain('ref: refs/heads/.invalid');
        expect(selfUpdateJsSource).toContain('http.lowSpeedLimit=1');
        expect(selfUpdateJsSource).not.toContain('http.lowSpeedLimit=1000');
    });
});

function gitSupports(initArgs) {
    const probeDir = fs.mkdtempSync(path.join(suiteRoot, 'git-feature-probe-'));
    const supported = spawnSync('git', ['init', '--quiet', ...initArgs, probeDir], { env: makeGitEnv(), windowsHide: true }).status === 0;
    fs.rmSync(probeDir, { recursive: true, force: true });
    return supported;
}

// A fresh clone keeps its remote-tracking ref in packed-refs. A fetch that moves the ref writes a loose file,
// which is the state of an install that has been updated before.
function makeRefLoose(cloneDir, ref) {
    const sha = git(cloneDir, 'rev-parse', ref);
    git(cloneDir, 'update-ref', '-d', ref);
    git(cloneDir, 'update-ref', ref, sha);
}

function appendGitConfig(cloneDir, text) {
    fs.appendFileSync(path.join(cloneDir, '.git', 'config'), `\n${text}\n`);
}

function writeEmptyIncludeFile(cloneDir) {
    fs.writeFileSync(path.join(cloneDir, '.git', 'extra.gitconfig'), '');
}

/**
 * `fast: true` cases let scripts/self-update.js read the upstream from .git/config and compare the loose refs without
 * asking git. The other cases make it fall back to `git rev-parse @{upstream}` (and to `git rev-list` when the loose
 * refs are not both there). The answer printed to the user is the same in every case.
 */
const upstreamPathCases = [
    { name: 'a clone whose remote-tracking ref is a loose file', fast: true, upstream: 'origin/release' },
    {
        name: 'a branch name with slashes',
        fast: true,
        upstream: 'origin/feature/topic',
        setup: (cloneDir) => {
            git(cloneDir, 'checkout', '--quiet', '-b', 'feature/topic');
            git(cloneDir, 'push', '--quiet', '-u', 'origin', 'feature/topic');
        },
    },
    {
        name: 'a branch that tracks a remote branch with another name',
        fast: true,
        upstream: 'origin/stable',
        setup: (cloneDir) => {
            git(cloneDir, 'push', '--quiet', 'origin', 'release:stable');
            git(cloneDir, 'branch', '--quiet', '--set-upstream-to=origin/stable', 'release');
        },
    },
    {
        name: 'an SHA-256 repository',
        fast: true,
        upstream: 'origin/release',
        requires: ['--object-format=sha256'],
        fixture: { gitInitArgs: ['--object-format=sha256'] },
    },
    {
        name: 'a remote-tracking ref that exists only in packed-refs',
        fast: false,
        revList: true,
        upstream: 'origin/release',
        setup: cloneDir => git(cloneDir, 'pack-refs', '--all', '--prune'),
    },
    {
        name: 'a reftable repository',
        fast: false,
        revList: true,
        looseRefs: false,
        upstream: 'origin/release',
        requires: ['--ref-format=reftable'],
        fixture: { gitInitArgs: ['--ref-format=reftable'], gitCloneArgs: ['--ref-format=reftable'] },
    },
    {
        name: 'an [include] section',
        fast: false,
        upstream: 'origin/release',
        setup: (cloneDir) => {
            writeEmptyIncludeFile(cloneDir);
            appendGitConfig(cloneDir, '[include]\n\tpath = extra.gitconfig');
        },
    },
    {
        name: 'an [includeIf] section',
        fast: false,
        upstream: 'origin/release',
        setup: (cloneDir) => {
            writeEmptyIncludeFile(cloneDir);
            appendGitConfig(cloneDir, '[includeIf "gitdir:/nowhere/"]\n\tpath = extra.gitconfig');
        },
    },
    {
        name: 'a quoted value',
        fast: false,
        upstream: 'origin/release',
        setup: cloneDir => appendGitConfig(cloneDir, '[core]\n\teditor = "vim"'),
    },
    {
        name: 'a value followed by a comment',
        fast: false,
        upstream: 'origin/release',
        setup: cloneDir => appendGitConfig(cloneDir, '[core]\n\teditor = vim # my editor'),
    },
    {
        name: 'a backslash in a value that the lookup does not read',
        fast: true,
        upstream: 'origin/release',
        setup: cloneDir => appendGitConfig(cloneDir, '[core]\n\teditor = C:\\\\tools\\\\vim'),
    },
    {
        name: 'a backslash in the URL of the remote',
        fast: true,
        upstream: 'origin/release',
        setup: cloneDir => appendGitConfig(cloneDir, '[remote "origin"]\n\turl = C:\\\\mirror\\\\repo.git'),
    },
    {
        name: 'a value that continues on the next line',
        fast: false,
        upstream: 'origin/release',
        setup: cloneDir => appendGitConfig(cloneDir, '[core]\n\teditor = vim \\\n\t-f'),
    },
    {
        name: 'a second fetch refspec for the remote',
        fast: false,
        upstream: 'origin/release',
        setup: cloneDir => git(cloneDir, 'config', '--add', 'remote.origin.fetch', '+refs/tags/*:refs/tags/*'),
    },
    {
        name: 'a single-branch fetch refspec',
        fast: false,
        upstream: 'origin/release',
        setup: cloneDir => git(cloneDir, 'config', 'remote.origin.fetch', '+refs/heads/release:refs/remotes/origin/release'),
    },
].map(testCase => ({
    ...testCase,
    supported: (testCase.requires ?? []).every(arg => gitSupports([arg])),
}));

describe.each(runtimeMatrix)('scripts/self-update.js parity on %s', (_runtimeName, runtimeBin) => {
    test('reports up to date on a clean checkout and runs git status at most once', () => {
        const { cloneDir, dir } = createSelfUpdateFixture();
        const tracePath = path.join(dir, 'git-trace.log');

        const result = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional'], {
            GIT_TRACE: tracePath,
        });

        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout).toContain('Checking for updates on origin/release...');
        expect(result.stdout).toContain('SillyBunny is already up to date.');

        const traceText = fs.readFileSync(tracePath, 'utf8');
        const statusInvocations = traceText.match(/built-in: git status --porcelain --untracked-files=normal/g) || [];
        expect(statusInvocations).toHaveLength(1);
        expect(traceText).toContain('--no-tags');
    });

    test('supports PowerShell-style -Optional flag and linked git worktrees', () => {
        const { cloneDir, dir } = createSelfUpdateFixture();
        const worktreeDir = path.join(dir, 'linked-worktree');
        git(cloneDir, 'checkout', '-b', 'feature-branch');
        git(cloneDir, 'push', '--quiet', '-u', 'origin', 'feature-branch');
        git(cloneDir, 'checkout', '--quiet', 'release');
        git(cloneDir, 'worktree', 'add', '--quiet', worktreeDir, 'feature-branch');

        const result = runJsSelfUpdate(runtimeBin, worktreeDir, ['-Optional']);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Checking for updates on origin/feature-branch...');
        expect(result.stdout).toContain('SillyBunny is already up to date.');
    });

    test('executes when invoked through a directory junction or symlink', () => {
        const { cloneDir, dir } = createSelfUpdateFixture();
        const linkDir = path.join(dir, 'scripts-link');
        fs.symlinkSync(
            path.join(repoRoot, 'scripts'),
            linkDir,
            process.platform === 'win32' ? 'junction' : 'dir',
        );

        const result = runJsSelfUpdate(
            runtimeBin,
            cloneDir,
            ['--optional'],
            {},
            path.join(linkDir, 'self-update.js'),
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout).toContain('Checking for updates on origin/release...');
        expect(result.stdout).toContain('SillyBunny is already up to date.');
    });

    test('falls back to git rev-parse when .git/config has trailing comments on section headers', () => {
        const { cloneDir } = createSelfUpdateFixture();
        const headSha = git(cloneDir, 'rev-parse', 'HEAD');
        const fakeRemoteRef = path.join(cloneDir, '.git', 'refs', 'remotes', 'evil', 'other');
        fs.mkdirSync(path.dirname(fakeRemoteRef), { recursive: true });
        fs.writeFileSync(fakeRemoteRef, `${headSha}\n`);
        fs.appendFileSync(
            path.join(cloneDir, '.git', 'config'),
            [
                '',
                '[remote "evil"]',
                '\turl = https://example.invalid/evil.git',
                '\tfetch = +refs/heads/*:refs/remotes/evil/*',
                '[branch "other"] # inline comment',
                '\tremote = evil',
                '\tmerge = refs/heads/other',
                '',
            ].join('\n'),
        );

        const result = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional']);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout).toContain('Checking for updates on origin/release...');
        expect(result.stdout).not.toContain('evil/other');
        expect(result.stdout).toContain('SillyBunny is already up to date.');
    });

    test('fast-forwards cleanly when upstream advances', () => {
        const { upstreamWorkDir, cloneDir } = createSelfUpdateFixture();
        const beforeShort = git(cloneDir, 'rev-parse', '--short', 'HEAD');

        fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'updated upstream\n');
        git(upstreamWorkDir, 'add', 'README.md');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'upstream update');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');
        const afterShort = git(upstreamWorkDir, 'rev-parse', '--short', 'HEAD');

        const result = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional']);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Updating SillyBunny...');
        expect(result.stdout).toContain(`Updated SillyBunny from ${beforeShort} to ${afterShort}.`);
        expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('updated upstream\n');
    });

    test('restores a lone tracked bun.lock change before pulling updates', () => {
        const { upstreamWorkDir, cloneDir } = createSelfUpdateFixture();

        fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'after lockfile restore\n');
        git(upstreamWorkDir, 'add', 'README.md');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'advance release');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');

        fs.writeFileSync(path.join(cloneDir, 'bun.lock'), 'locally-mutated-bun-lock\n');

        const result = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional']);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Restoring tracked bun.lock before self-update...');
        expect(fs.readFileSync(path.join(cloneDir, 'bun.lock'), 'utf8')).toBe('lockfile-v1\n');
        expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('after lockfile restore\n');
    });

    test('preserves dirty worktrees instead of overwriting local changes', () => {
        const { upstreamWorkDir, cloneDir } = createSelfUpdateFixture();
        fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'remote edit\n');
        git(upstreamWorkDir, 'add', 'README.md');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'remote edit');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');

        fs.writeFileSync(path.join(cloneDir, 'README.md'), 'my uncommitted work\n');

        const optionalResult = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional']);
        expect(optionalResult.status).toBe(0);
        expect(optionalResult.stderr).toContain('Skipping self-update: the working tree is not clean. Commit, stash, or remove local changes first.');
        expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('my uncommitted work\n');

        const requiredResult = runJsSelfUpdate(runtimeBin, cloneDir, []);
        expect(requiredResult.status).toBe(1);
        expect(requiredResult.stderr).toContain('Self-update failed: the working tree is not clean. Commit, stash, or remove local changes first.');
        expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('my uncommitted work\n');
    });

    test('handles ahead, diverged, detached HEAD, missing upstream, and offline remotes cleanly', () => {
        const { upstreamWorkDir, cloneDir } = createSelfUpdateFixture();

        fs.writeFileSync(path.join(cloneDir, 'local.txt'), 'ahead\n');
        git(cloneDir, 'add', 'local.txt');
        git(cloneDir, 'commit', '--quiet', '-m', 'local commit');

        const aheadResult = runJsSelfUpdate(runtimeBin, cloneDir);
        expect(aheadResult.status).toBe(0);
        expect(aheadResult.stdout).toContain('Local branch \'release\' is already ahead of \'origin/release\'; nothing to pull.');

        fs.writeFileSync(path.join(upstreamWorkDir, 'remote.txt'), 'diverged\n');
        git(upstreamWorkDir, 'add', 'remote.txt');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'upstream commit');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');

        const divergedOptional = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional']);
        expect(divergedOptional.status).toBe(0);
        expect(divergedOptional.stderr).toContain('Skipping self-update: branch \'release\' has diverged from \'origin/release\'.');

        const divergedRequired = runJsSelfUpdate(runtimeBin, cloneDir);
        expect(divergedRequired.status).toBe(1);
        expect(divergedRequired.stderr).toContain('Self-update failed: branch \'release\' has diverged from \'origin/release\'.');

        const { cloneDir: offlineClone, dir: offlineParent } = createSelfUpdateFixture();
        git(offlineClone, 'remote', 'set-url', 'origin', path.join(offlineParent, 'missing-remote.git'));

        const offlineOptional = runJsSelfUpdate(runtimeBin, offlineClone, ['--optional'], {
            SILLYBUNNY_GIT_LOW_SPEED_TIME: '1',
        });
        expect(offlineOptional.status).toBe(0);
        expect(offlineOptional.stderr).toContain('Skipping self-update: could not fetch from \'origin\'.');

        const offlineRequired = runJsSelfUpdate(runtimeBin, offlineClone, []);
        expect(offlineRequired.status).toBe(1);
        expect(offlineRequired.stderr).toContain('Self-update failed: could not fetch from \'origin\'.');

        git(offlineClone, 'checkout', '--quiet', '-b', 'untracked-local-branch');
        const noUpstreamOptional = runJsSelfUpdate(runtimeBin, offlineClone, ['--optional']);
        expect(noUpstreamOptional.status).toBe(0);
        expect(noUpstreamOptional.stderr).toContain('Skipping self-update: branch \'untracked-local-branch\' does not have an upstream configured.');

        git(offlineClone, 'checkout', '--quiet', '--detach', 'HEAD');
        const detachedOptional = runJsSelfUpdate(runtimeBin, offlineClone, ['--optional']);
        expect(detachedOptional.status).toBe(0);
        expect(detachedOptional.stderr).toContain('Skipping self-update: detached HEAD checkouts cannot be updated automatically.');
    });

    for (const testCase of upstreamPathCases) {
        const describeCase = testCase.supported ? describe : describe.skip;
        describeCase(`upstream lookup and ref comparison with ${testCase.name}`, () => {
            test('prints the same answer as git and takes the expected path', () => {
                const { cloneDir, dir } = createSelfUpdateFixture(testCase.fixture);
                if (testCase.looseRefs !== false) {
                    makeRefLoose(cloneDir, 'refs/remotes/origin/release');
                }
                testCase.setup?.(cloneDir);
                const tracePath = path.join(dir, 'git-trace.log');

                const result = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional'], { GIT_TRACE: tracePath });
                expect(result.status).toBe(0);
                expect(result.stderr).toBe('');
                expect(result.stdout).toContain(`Checking for updates on ${testCase.upstream}...`);
                expect(result.stdout).toContain('SillyBunny is already up to date.');

                const traceText = fs.readFileSync(tracePath, 'utf8');
                expect(/built-in: git rev-parse --abbrev-ref/.test(traceText)).toBe(!testCase.fast);
                expect(/built-in: git rev-list --left-right/.test(traceText)).toBe(Boolean(testCase.revList));
            });
        });
    }

    test('a loose remote-tracking ref from before the fetch does not hide a new upstream commit', () => {
        const { cloneDir, upstreamWorkDir } = createSelfUpdateFixture();
        makeRefLoose(cloneDir, 'refs/remotes/origin/release');
        const beforeShort = git(cloneDir, 'rev-parse', '--short', 'HEAD');

        fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'moved on\n');
        git(upstreamWorkDir, 'add', 'README.md');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'upstream commit');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');
        const afterShort = git(upstreamWorkDir, 'rev-parse', '--short', 'HEAD');

        const result = runJsSelfUpdate(runtimeBin, cloneDir, ['--optional']);
        expect(result.status).toBe(0);
        expect(result.stdout).not.toContain('SillyBunny is already up to date.');
        expect(result.stdout).toContain(`Updated SillyBunny from ${beforeShort} to ${afterShort}.`);
        expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('moved on\n');
    });

    test('aborts a stalled HTTP remote promptly under http.lowSpeedLimit=1 and SILLYBUNNY_GIT_LOW_SPEED_TIME=1', async () => {
        const { cloneDir } = createSelfUpdateFixture();
        let sawRequest = false;
        const stalledServer = http.createServer(() => {
            sawRequest = true;
        });
        await new Promise(resolve => stalledServer.listen(0, '127.0.0.1', resolve));
        const port = stalledServer.address().port;
        let child = null;

        try {
            git(cloneDir, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/repo.git`);
            const noProxyEnv = makeGitEnv({
                SILLYBUNNY_GIT_LOW_SPEED_TIME: '1',
                SILLYBUNNY_SKIP_RELEASE_ASSETS: '1',
                NO_PROXY: '127.0.0.1,localhost',
                no_proxy: '127.0.0.1,localhost',
            });
            for (const key of Object.keys(noProxyEnv)) {
                if (/^(?:http|https|all)_proxy$/i.test(key)) {
                    delete noProxyEnv[key];
                }
            }
            const startedAt = Date.now();
            const result = await new Promise((resolve, reject) => {
                child = spawn(runtimeBin, [selfUpdateJsPath, '--optional', '--repo', cloneDir], {
                    cwd: cloneDir,
                    env: noProxyEnv,
                    windowsHide: true,
                });
                let stdout = '';
                let stderr = '';
                const killTimer = setTimeout(() => {
                    if (child && child.exitCode === null && child.signalCode === null) {
                        child.kill('SIGKILL');
                    }
                    reject(new Error('self-update.js stalled past 12000 ms'));
                }, 12_000);
                child.stdout.setEncoding('utf8');
                child.stderr.setEncoding('utf8');
                child.stdout.on('data', chunk => { stdout += chunk; });
                child.stderr.on('data', chunk => { stderr += chunk; });
                child.on('error', (error) => {
                    clearTimeout(killTimer);
                    reject(error);
                });
                child.on('close', (status) => {
                    clearTimeout(killTimer);
                    resolve({ status, stdout, stderr, elapsedMs: Date.now() - startedAt });
                });
            });

            expect(sawRequest).toBe(true);
            expect(result.status).toBe(0);
            expect(result.stderr).toContain('Skipping self-update: could not fetch from \'origin\'.');
            expect(result.elapsedMs).toBeLessThan(10_000);
        } finally {
            if (child && child.exitCode === null && child.signalCode === null) {
                child.kill('SIGKILL');
            }
            stalledServer.closeAllConnections?.();
            await new Promise(resolve => stalledServer.close(resolve));
        }
    }, 15_000);
});

describeWin32('Windows batch warm-boot fast-stamp execution', () => {
    test('Start-Node.bat skips dependency-state and server-init on unchanged warm boots and invalidates on change or missing nested mime', () => {
        const appDir = path.join(suiteRoot, 'win-warm-boot');
        fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'default'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'public'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'node_modules'), { recursive: true });

        fs.copyFileSync(startNodeBatPath, path.join(appDir, 'Start-Node.bat'));
        // Strip interactive `pause` at EOF so automated runs exit cleanly.
        const nonInteractiveBat = fs.readFileSync(path.join(appDir, 'Start-Node.bat'), 'utf8')
            .replace(/\r\npause\r\n/, '\r\n');
        fs.writeFileSync(path.join(appDir, 'Start-Node.bat'), nonInteractiveBat, 'utf8');

        fs.writeFileSync(path.join(appDir, 'package.json'), '{"name":"sillybunny","type":"module"}\n');
        fs.writeFileSync(path.join(appDir, 'package-lock.json'), '{"lockfileVersion":3}\n');
        fs.writeFileSync(path.join(appDir, 'default', 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(path.join(appDir, 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(path.join(appDir, 'public', 'index.html'), '<!doctype html>\n');
        fs.writeFileSync(path.join(appDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1,"profiles":{}}\n');
        seedRuntimePackages(appDir);

        fs.writeFileSync(
            path.join(appDir, 'scripts', 'dependency-state.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", `dep:${process.argv.slice(2).join(",")}\\n`);\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'src', 'server-init.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", "init\\n");\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'src', 'config-init.js'),
            'export function addMissingConfigValues() {}\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'server.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", "server\\n");\n',
        );

        git(suiteRoot, 'init', '--quiet', '--initial-branch=release', appDir);
        git(appDir, 'add', 'package.json', 'package-lock.json', 'default/config.yaml', 'scripts/dependency-state.js', 'src/server-init.js', 'src/config-init.js');
        git(appDir, 'commit', '--quiet', '-m', 'fixture');

        const bootOnce = () => spawnSync('cmd.exe', ['/d', '/c', 'call Start-Node.bat'], {
            cwd: appDir,
            env: makeGitEnv(),
            encoding: 'utf8',
            windowsHide: true,
        });

        const firstRun = bootOnce();
        expect(firstRun.status).toBe(0);
        const stampPath = path.join(appDir, 'node_modules', '.cache', '.sillybunny-boot-stamp');
        expect(fs.existsSync(stampPath)).toBe(true);
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server',
        ]);

        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        const secondRun = bootOnce();
        expect(secondRun.status).toBe(0);
        expect(secondRun.stdout).toContain('Dependencies are up to date.');
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'server',
        ]);

        // Deleting send/node_modules/mime (PR #1039 corruption case) must bypass the warm-boot stamp.
        fs.rmSync(path.join(appDir, 'node_modules', 'send', 'node_modules', 'mime'), { recursive: true, force: true });
        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        const missingMimeRun = bootOnce();
        expect(missingMimeRun.status).toBe(0);
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server',
        ]);

        // Restoring nested mime changes the stamp written during missingMimeRun, so this boot runs cold to refresh the stamp before warm boots resume.
        seedRuntimePackages(appDir);
        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        const thirdRun = bootOnce();
        expect(thirdRun.status).toBe(0);
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server',
        ]);

        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        const warmAfterRestoreRun = bootOnce();
        expect(warmAfterRestoreRun.status).toBe(0);
        expect(warmAfterRestoreRun.stdout).toContain('Dependencies are up to date.');
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'server',
        ]);

        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        fs.writeFileSync(path.join(appDir, 'default', 'config.yaml'), 'port: 4444\nlisten: false\n');
        const fourthRun = bootOnce();
        expect(fourthRun.status).toBe(0);
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server',
        ]);
    });

    test('Start-Node.bat resolves exact packed-refs SHA in linked worktrees with absolute commondir', () => {
        const mainRepo = path.join(suiteRoot, 'win-packed-main');
        const worktreeDir = path.join(suiteRoot, 'win-packed-wt');
        fs.mkdirSync(path.join(mainRepo, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(mainRepo, 'src'), { recursive: true });
        fs.mkdirSync(path.join(mainRepo, 'default'), { recursive: true });

        const nonInteractiveBat = startNodeBatSource.replace(/\r\npause\r\n/, '\r\n');
        fs.writeFileSync(path.join(mainRepo, 'Start-Node.bat'), nonInteractiveBat, 'utf8');
        fs.writeFileSync(path.join(mainRepo, 'package.json'), '{"name":"sillybunny","type":"module"}\n');
        fs.writeFileSync(path.join(mainRepo, 'package-lock.json'), '{"lockfileVersion":3}\n');
        fs.writeFileSync(path.join(mainRepo, 'default', 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(
            path.join(mainRepo, 'scripts', 'dependency-state.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", `dep:${process.argv.slice(2).join(",")}\\n`);\n',
        );
        fs.writeFileSync(
            path.join(mainRepo, 'src', 'server-init.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", "init\\n");\n',
        );
        fs.writeFileSync(
            path.join(mainRepo, 'src', 'config-init.js'),
            'export function addMissingConfigValues() {}\n',
        );
        fs.writeFileSync(
            path.join(mainRepo, 'server.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", "server\\n");\n',
        );

        git(suiteRoot, 'init', '--quiet', '--initial-branch=release', mainRepo);
        git(mainRepo, 'add', '-A');
        git(mainRepo, 'commit', '--quiet', '-m', 'packed base');
        const firstSha = git(mainRepo, 'rev-parse', 'HEAD');
        git(mainRepo, 'checkout', '--quiet', '-b', 'wt/v2.0.0');
        git(mainRepo, 'checkout', '--quiet', 'release');
        git(mainRepo, 'worktree', 'add', '--quiet', worktreeDir, 'wt/v2.0.0');
        git(mainRepo, 'pack-refs', '--all', '--prune');

        const wtGitLine = fs.readFileSync(path.join(worktreeDir, '.git'), 'utf8').trim();
        const wtGitDir = wtGitLine.slice('gitdir: '.length).trim();
        const absCommonDir = path.join(mainRepo, '.git').replace(/\\/g, '/');
        fs.writeFileSync(path.join(wtGitDir, 'commondir'), `${absCommonDir}\n`);

        fs.mkdirSync(path.join(worktreeDir, 'public'), { recursive: true });
        fs.writeFileSync(path.join(worktreeDir, 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(path.join(worktreeDir, 'public', 'index.html'), '<!doctype html>\n');
        fs.mkdirSync(path.join(worktreeDir, 'node_modules'), { recursive: true });
        fs.writeFileSync(path.join(worktreeDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1,"profiles":{}}\n');
        seedRuntimePackages(worktreeDir);

        const bootWt = () => spawnSync('cmd.exe', ['/d', '/c', 'call Start-Node.bat'], {
            cwd: worktreeDir,
            env: makeGitEnv(),
            encoding: 'utf8',
            windowsHide: true,
        });

        expect(bootWt().status).toBe(0);
        const stampFile = path.join(worktreeDir, 'node_modules', '.cache', '.sillybunny-boot-stamp');
        expect(fs.readFileSync(stampFile, 'utf8')).toContain(`ref: refs/heads/wt/v2.0.0@${firstSha}`);

        fs.writeFileSync(path.join(worktreeDir, 'boot-calls.log'), '');
        expect(bootWt().status).toBe(0);
        expect(fs.readFileSync(path.join(worktreeDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'server',
        ]);

        // Replace the 40-char SHA in packed-refs in place (same byte length, same minute) and confirm invalidation.
        const packedRefsPath = path.join(mainRepo, '.git', 'packed-refs');
        const nextSha = firstSha.startsWith('a') ? `b${firstSha.slice(1)}` : `a${firstSha.slice(1)}`;
        const updatedPackedRefs = fs.readFileSync(packedRefsPath, 'utf8')
            .replace(`${firstSha} refs/heads/wt/v2.0.0`, `${nextSha} refs/heads/wt/v2.0.0`);
        fs.writeFileSync(packedRefsPath, updatedPackedRefs, 'utf8');

        fs.writeFileSync(path.join(worktreeDir, 'boot-calls.log'), '');
        expect(bootWt().status).toBe(0);
        expect(fs.readFileSync(path.join(worktreeDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server',
        ]);
        expect(fs.readFileSync(stampFile, 'utf8')).toContain(`ref: refs/heads/wt/v2.0.0@${nextSha}`);
    });

    test('Start.bat runs self-update.js, skips warm-boot init when unchanged, and invalidates after fast-forward pull', () => {
        const { upstreamWorkDir, cloneDir } = createSelfUpdateFixture();
        fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(cloneDir, 'src'), { recursive: true });
        fs.mkdirSync(path.join(cloneDir, 'default'), { recursive: true });
        fs.mkdirSync(path.join(cloneDir, 'public'), { recursive: true });
        fs.mkdirSync(path.join(cloneDir, 'node_modules'), { recursive: true });

        const nonInteractiveStartBat = startBatSource.replace(/\r\npause\r\n/, '\r\n');
        fs.writeFileSync(path.join(cloneDir, 'Start.bat'), nonInteractiveStartBat, 'utf8');
        fs.copyFileSync(selfUpdateJsPath, path.join(cloneDir, 'scripts', 'self-update.js'));
        fs.writeFileSync(path.join(cloneDir, 'package.json'), '{"name":"sillybunny","type":"module"}\n');
        fs.writeFileSync(path.join(cloneDir, 'package-lock.json'), '{"lockfileVersion":3}\n');
        fs.writeFileSync(path.join(cloneDir, 'default', 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(
            path.join(cloneDir, 'scripts', 'dependency-state.js'),
            'import fs from "node:fs"; fs.appendFileSync("node_modules/boot-calls.log", `dep:${process.argv.slice(2).join(",")}\\n`);\n',
        );
        fs.writeFileSync(
            path.join(cloneDir, 'src', 'server-init.js'),
            'import fs from "node:fs"; fs.appendFileSync("node_modules/boot-calls.log", "init\\n");\n',
        );
        fs.writeFileSync(
            path.join(cloneDir, 'src', 'config-init.js'),
            'export function addMissingConfigValues() {}\n',
        );
        fs.writeFileSync(
            path.join(cloneDir, 'server.js'),
            [
                'import fs from "node:fs";',
                'const marker = "node_modules/restarted.once";',
                'if (!fs.existsSync(marker)) {',
                '    fs.writeFileSync(marker, "1");',
                '    fs.appendFileSync("node_modules/boot-calls.log", "server:75\\n");',
                '    process.exit(75);',
                '}',
                'fs.appendFileSync("node_modules/boot-calls.log", `server:0:skipBrowser=${process.env.SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH || ""}\\n`);',
                '',
            ].join('\n'),
        );
        fs.writeFileSync(path.join(cloneDir, '.gitignore'), 'node_modules/\nconfig.yaml\npublic/\n');

        git(cloneDir, 'add', '-A');
        git(cloneDir, 'commit', '--quiet', '-m', 'launcher fixture');
        git(cloneDir, 'push', '--quiet', 'origin', 'release');
        git(upstreamWorkDir, 'pull', '--quiet', '--ff-only');

        fs.writeFileSync(path.join(cloneDir, 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(path.join(cloneDir, 'public', 'index.html'), '<!doctype html>\n');
        fs.writeFileSync(path.join(cloneDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1,"profiles":{}}\n');
        seedRuntimePackages(cloneDir);

        const bootStartBat = () => spawnSync('cmd.exe', ['/d', '/c', 'call Start.bat'], {
            cwd: cloneDir,
            env: makeGitEnv({ SILLYBUNNY_USE_NODE: '1' }),
            encoding: 'utf8',
            windowsHide: true,
        });

        const coldRun = bootStartBat();
        expect(coldRun.status).toBe(0);
        expect(coldRun.stdout).toContain('Checking for updates on origin/release...');
        expect(coldRun.stdout).toContain('SillyBunny is already up to date.');
        expect(fs.readFileSync(path.join(cloneDir, 'node_modules', 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server:75',
            'server:0:skipBrowser=1',
        ]);

        fs.writeFileSync(path.join(cloneDir, 'node_modules', 'boot-calls.log'), '');
        const warmRun = bootStartBat();
        expect(warmRun.status).toBe(0);
        expect(warmRun.stdout).toContain('SillyBunny is already up to date.');
        expect(warmRun.stdout).toContain('Dependencies are up to date.');
        expect(fs.readFileSync(path.join(cloneDir, 'node_modules', 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'server:0:skipBrowser=',
        ]);

        fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'new release commit\n');
        git(upstreamWorkDir, 'add', 'README.md');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'release bump');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');

        fs.writeFileSync(path.join(cloneDir, 'node_modules', 'boot-calls.log'), '');
        const pulledRun = bootStartBat();
        expect(pulledRun.status).toBe(0);
        expect(pulledRun.stdout).toContain('Updated SillyBunny from ');
        expect(fs.readFileSync(path.join(cloneDir, 'node_modules', 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server:0:skipBrowser=',
        ]);
    });
});

describeWin32('Windows batch launcher stamp and updater failure handling', () => {
    test.each([
        ['Start.bat'],
        ['Start-Node.bat'],
    ])('%s runs server-init.js again after config.yaml changes between boots', (batName) => {
        const appDir = createBootApp(`win-config-stamp-${batName}`, path.join(repoRoot, batName));
        const boot = () => runBatIn(appDir, batName);

        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);
        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['server']);

        fs.writeFileSync(path.join(appDir, 'config.yaml'), 'port: 4444\ndisableChatBackup: true\n');
        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);

        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['server']);
    });

    test.each([
        ['Start.bat'],
        ['Start-Node.bat'],
    ])('%s runs the dependency check again when no copy of mime is left for send', (batName) => {
        const appDir = createBootApp(`win-mime-gone-${batName}`, path.join(repoRoot, batName));
        expect(runBatIn(appDir, batName).status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);
        expect(runBatIn(appDir, batName).status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['server']);

        fs.rmSync(path.join(appDir, 'node_modules', 'mime'), { recursive: true });
        fs.rmSync(path.join(appDir, 'node_modules', 'send', 'node_modules', 'mime'), { recursive: true });
        expect(runBatIn(appDir, batName).status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);
    });

    test('Start.bat starts the server when the optional updater exits with a non-zero code', () => {
        const appDir = createBootApp('win-updater-crash', startBatPath);
        fs.writeFileSync(
            path.join(appDir, 'scripts', 'self-update.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", "updater\\n"); process.exit(3);\n',
        );

        const result = runBatIn(appDir, 'Start.bat', { SILLYBUNNY_AUTO_UPDATE: '1' });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Skipping self-update: the updater stopped with exit code 3.');
        expect(takeBootCalls(appDir)).toEqual(['updater', ...BOOT_FIXTURE_COLD_CALLS]);
    });

    test.each([
        ['Start.bat'],
        ['Start-Node.bat'],
    ])('%s hands Node.js only the default compile cache folder and never an unchecked NODE_COMPILE_CACHE', (batName) => {
        const appDir = createBootApp(`win-compile-cache-${batName}`, path.join(repoRoot, batName));
        fs.writeFileSync(
            path.join(appDir, 'src', 'server-init.js'),
            'import fs from "node:fs"; fs.appendFileSync("env-trace.log", `init:${process.env.NODE_COMPILE_CACHE || ""}\\n`);\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'server.js'),
            'import fs from "node:fs"; fs.appendFileSync("env-trace.log", `server:${process.env.NODE_COMPILE_CACHE || ""}|req:${process.env.SILLYBUNNY_REQUESTED_COMPILE_CACHE || ""}\\n`);\n',
        );
        const expectedDefaultDir = path.resolve(appDir, 'node_modules', '.cache', 'sillybunny-v8');
        // The warm-boot stamp skips init after the first run, so only the cache value of each line is compared.
        const readTrace = () => {
            const lines = fs.readFileSync(path.join(appDir, 'env-trace.log'), 'utf8').trim().split(/\r?\n/);
            return {
                initLines: lines.filter(line => line.startsWith('init:')),
                serverLines: lines.filter(line => line.startsWith('server:')),
            };
        };
        const expectDefaultFolder = () => {
            const { initLines, serverLines } = readTrace();
            expect(initLines.every(line => line === 'init:')).toBe(true);
            expect(serverLines).toEqual([`server:${expectedDefaultDir}|req:`]);
        };
        const run = (compileCache) => {
            fs.writeFileSync(path.join(appDir, 'env-trace.log'), '');
            return runBatIn(appDir, batName, { NODE_COMPILE_CACHE: compileCache });
        };
        const ignoredNotice = 'Ignoring NODE_COMPILE_CACHE';

        const unsetRun = run(undefined);
        expect(unsetRun.status).toBe(0);
        expect(unsetRun.stdout).not.toContain(ignoredNotice);
        expect(readTrace().initLines).toEqual(['init:']);
        expectDefaultFolder();

        const sameRun = run(expectedDefaultDir.toUpperCase());
        expect(sameRun.status).toBe(0);
        expect(sameRun.stdout).not.toContain(ignoredNotice);
        expectDefaultFolder();

        const externalDir = path.join(suiteRoot, `win-external-cache-${batName}`);
        const externalRun = run(externalDir);
        expect(externalRun.status).toBe(0);
        expect(externalRun.stdout.split(/\r?\n/).filter(line => line.includes(ignoredNotice))).toHaveLength(1);
        expect(fs.existsSync(externalDir)).toBe(false);
        expectDefaultFolder();

        // The value is captured with delayed expansion, so none of these may run as a command or expand.
        for (const hostile of [
            'C:\\cache"&echo INJECTED&"',
            'C:\\cache^&echo INJECTED',
            'C:\\%PATH%\\cache%',
            'C:\\cache^%PATH^%^^',
            'C:\\cache!PATH!',
        ]) {
            const hostileRun = run(hostile);
            expect(hostileRun.status).toBe(0);
            expect(hostileRun.stdout).not.toContain('INJECTED');
            expect(hostileRun.stderr).not.toMatch(/was unexpected at this time|is not recognized/i);
            expectDefaultFolder();
        }
    });

    test.each([
        ['Start.bat'],
        ['Start-Node.bat'],
    ])('%s passes --include=dev for node-development and --omit=dev for node-production under NODE_ENV=production', (batName) => {
        const appDir = createBootApp(`win-npm-dev-flag-${batName}`, path.join(repoRoot, batName));
        fs.writeFileSync(
            path.join(appDir, 'scripts', 'dependency-state.js'),
            'if (process.argv[2] === "check") process.exit(1);\n',
        );
        // cmd.exe resolves npm.cmd in the current directory before PATH so the stub captures exact flags.
        fs.writeFileSync(
            path.join(appDir, 'npm.cmd'),
            '@echo off\r\necho %NODE_ENV%^|%*>>"npm-calls.log"\r\nexit /b 0\r\n',
            'utf8',
        );

        const eslintPkg = path.join(appDir, 'node_modules', 'eslint', 'package.json');
        const lockFile = path.join(appDir, 'package-lock.json');
        const takeNpmCalls = () => {
            const logPath = path.join(appDir, 'npm-calls.log');
            const lines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean) : [];
            fs.writeFileSync(logPath, '');
            return lines;
        };

        fs.mkdirSync(path.dirname(eslintPkg), { recursive: true });
        fs.writeFileSync(eslintPkg, '{"name":"eslint"}\n');
        expect(runBatIn(appDir, batName, { SILLYBUNNY_FORCE_INIT: '1' }).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|ci --no-audit --no-fund --include=dev --loglevel=error']);

        fs.rmSync(lockFile);
        expect(runBatIn(appDir, batName, { SILLYBUNNY_FORCE_INIT: '1' }).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|install --no-audit --no-fund --include=dev --loglevel=error']);

        fs.rmSync(eslintPkg);
        fs.writeFileSync(lockFile, '{"lockfileVersion":3}\n');
        expect(runBatIn(appDir, batName, { SILLYBUNNY_FORCE_INIT: '1' }).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|ci --no-audit --no-fund --omit=dev --loglevel=error']);

        fs.rmSync(lockFile);
        expect(runBatIn(appDir, batName, { SILLYBUNNY_FORCE_INIT: '1' }).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|install --no-audit --no-fund --omit=dev --loglevel=error']);
    });
});

describeWin32Bun('Windows Start.bat Bun-mode compile-cache handling', () => {
    test('Start.bat leaves NODE_COMPILE_CACHE unset in Bun mode and never runs the compile-cache module', () => {
        const appDir = createBootApp('win-bun-compile-cache-skip', startBatPath);
        fs.writeFileSync(
            path.join(appDir, 'src', 'node-compile-cache.js'),
            'process.stderr.write("UNEXPECTED_COMPILE_CACHE_CHECK\\n"); process.exit(9);\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'server.js'),
            'import fs from "node:fs"; fs.appendFileSync("env-trace.log", `bun:${process.env.NODE_COMPILE_CACHE || ""}|req:${process.env.SILLYBUNNY_REQUESTED_COMPILE_CACHE || ""}\\n`);\n',
        );

        const result = runBatIn(appDir, 'Start.bat', {
            SILLYBUNNY_USE_NODE: '0',
            SILLYBUNNY_USE_BUN: '1',
            NODE_COMPILE_CACHE: path.join(suiteRoot, 'ignored-in-bun'),
        });
        expect(result.status).toBe(0);
        expect(result.stderr).not.toContain('UNEXPECTED_COMPILE_CACHE_CHECK');
        expect(fs.readFileSync(path.join(appDir, 'env-trace.log'), 'utf8').trim()).toBe('bun:|req:');
    });
});

describeShell('POSIX shell warm-boot fast-stamp and self-update execution', () => {
    test('start.sh and scripts/self-update.sh execute warm-boot stamp, exit-75 restart, PR #1039 invalidation, and self-update cleanly', () => {
        const { upstreamWorkDir, cloneDir } = createSelfUpdateFixture();
        fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
        fs.copyFileSync(selfUpdateShPath, path.join(cloneDir, 'scripts', 'self-update.sh'));
        git(cloneDir, 'add', 'scripts/self-update.sh');
        git(cloneDir, 'commit', '--quiet', '-m', 'add self-update.sh');
        git(cloneDir, 'push', '--quiet', 'origin', 'release');
        git(upstreamWorkDir, 'pull', '--quiet', '--ff-only');

        fs.writeFileSync(path.join(upstreamWorkDir, 'README.md'), 'shell-pulled\n');
        git(upstreamWorkDir, 'add', 'README.md');
        git(upstreamWorkDir, 'commit', '--quiet', '-m', 'advance for sh');
        git(upstreamWorkDir, 'push', '--quiet', 'origin', 'release');

        fs.writeFileSync(path.join(cloneDir, 'bun.lock'), 'dirty-bun-lock\n');

        const shUpdate = spawnSync(
            bashExecutable,
            [toPosixShellPath(bashExecutable, path.join(cloneDir, 'scripts', 'self-update.sh')), '--optional'],
            {
                cwd: cloneDir,
                env: makeGitEnv(),
                encoding: 'utf8',
                windowsHide: true,
            },
        );
        expect(shUpdate.status).toBe(0);
        expect(shUpdate.stdout).toContain('Restoring tracked bun.lock before self-update...');
        expect(shUpdate.stdout).toContain('Updated SillyBunny from ');
        expect(fs.readFileSync(path.join(cloneDir, 'bun.lock'), 'utf8')).toBe('lockfile-v1\n');
        expect(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8')).toBe('shell-pulled\n');

        const appDir = path.join(suiteRoot, 'posix-warm-boot');
        fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'default'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'public'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'node_modules'), { recursive: true });

        fs.copyFileSync(startShPath, path.join(appDir, 'start.sh'));
        fs.writeFileSync(
            path.join(appDir, 'scripts', 'install-prerequisites.sh'),
            '#!/usr/bin/env bash\necho "prereq" >> boot-calls.log\n',
        );
        fs.writeFileSync(path.join(appDir, 'package.json'), '{"name":"sillybunny","type":"module"}\n');
        fs.writeFileSync(path.join(appDir, 'package-lock.json'), '{"lockfileVersion":3}\n');
        fs.writeFileSync(path.join(appDir, 'default', 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(path.join(appDir, 'config.yaml'), 'port: 4444\n');
        fs.writeFileSync(path.join(appDir, 'public', 'index.html'), '<!doctype html>\n');
        fs.writeFileSync(path.join(appDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1,"profiles":{}}\n');
        seedRuntimePackages(appDir);

        fs.writeFileSync(
            path.join(appDir, 'scripts', 'dependency-state.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", `dep:${process.argv.slice(2).join(",")}\\n`);\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'src', 'server-init.js'),
            'import fs from "node:fs"; fs.appendFileSync("boot-calls.log", "init\\n");\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'src', 'config-init.js'),
            'export function addMissingConfigValues() {}\n',
        );
        fs.writeFileSync(
            path.join(appDir, 'server.js'),
            [
                'import fs from "node:fs";',
                'const marker = "restarted.once";',
                'if (!fs.existsSync(marker)) {',
                '    fs.writeFileSync(marker, "1");',
                '    fs.appendFileSync("boot-calls.log", "server:75\\n");',
                '    process.exit(75);',
                '}',
                'fs.appendFileSync("boot-calls.log", `server:0:skipBrowser=${process.env.SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH || ""}\\n`);',
                '',
            ].join('\n'),
        );

        git(suiteRoot, 'init', '--quiet', '--initial-branch=release', appDir);
        git(appDir, 'add', 'package.json', 'package-lock.json', 'default/config.yaml', 'scripts/dependency-state.js', 'src/server-init.js', 'src/config-init.js');
        git(appDir, 'commit', '--quiet', '-m', 'posix fixture');

        const runStartSh = () => spawnSync(
            bashExecutable,
            [toPosixShellPath(bashExecutable, path.join(appDir, 'start.sh')), '--skip-self-update'],
            {
                cwd: appDir,
                env: makeGitEnv({ SILLYBUNNY_USE_NODE: '1' }),
                encoding: 'utf8',
                windowsHide: true,
            },
        );

        const coldBoot = runStartSh();
        expect(coldBoot.status).toBe(0);
        expect(coldBoot.stdout).toContain('Entering SillyBunny...');
        expect(coldBoot.stdout).toContain('Restarting SillyBunny...');
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server:75',
            'server:0:skipBrowser=1',
        ]);

        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        const warmBoot = runStartSh();
        expect(warmBoot.status).toBe(0);
        expect(warmBoot.stdout).toContain('Dependencies are up to date.');
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'server:0:skipBrowser=',
        ]);

        // Deleting send/node_modules/mime (PR #1039 corruption case) must miss the warm-boot stamp.
        fs.rmSync(path.join(appDir, 'node_modules', 'send', 'node_modules', 'mime'), { recursive: true, force: true });
        fs.writeFileSync(path.join(appDir, 'boot-calls.log'), '');
        const corruptedBoot = runStartSh();
        expect(corruptedBoot.status).toBe(0);
        expect(fs.readFileSync(path.join(appDir, 'boot-calls.log'), 'utf8').trim().split('\n')).toEqual([
            'dep:check,node-production',
            'init',
            'server:0:skipBrowser=',
        ]);
    });

    test.each([
        ['no server arguments', []],
        ['a custom --configPath', ['--configPath', 'custom.yaml']],
        ['--global', ['--global']],
    ])('start.sh runs server-init.js again after config.yaml changes between boots (%s)', (label, serverArgs) => {
        const appDir = createBootApp(`posix-config-stamp-${label.replace(/\W+/g, '-')}`);
        const boot = () => runStartShIn(appDir, ['--skip-self-update', ...serverArgs]);

        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);
        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['server']);

        // A config restored from an older install carries legacy keys that only init migrates.
        fs.writeFileSync(path.join(appDir, 'config.yaml'), 'port: 4444\ndisableChatBackup: true\n');
        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);

        // The stamp saved after init covers the rewritten file, so the next boot is warm again.
        expect(boot().status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['server']);
    });

    test('start.sh runs the dependency check again when no copy of mime is left for send', () => {
        const appDir = createBootApp('posix-mime-gone');
        expect(runStartShIn(appDir).status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);
        expect(runStartShIn(appDir).status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['server']);

        // dependency-state.js check fails when send cannot resolve mime; the gate in front of it must not hide that.
        fs.rmSync(path.join(appDir, 'node_modules', 'mime'), { recursive: true });
        fs.rmSync(path.join(appDir, 'node_modules', 'send', 'node_modules', 'mime'), { recursive: true });
        expect(runStartShIn(appDir).status).toBe(0);
        expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);
    });

    describe('a runtime that command -v finds but that does not run', () => {
        // Stands for a stale version-manager shim: present and executable, but it exits with 126 or 127.
        function createBrokenShims(appDir, exitCode) {
            const shimDir = path.join(appDir, 'broken-shims');
            fs.mkdirSync(shimDir, { recursive: true });
            for (const name of ['node', 'npm']) {
                fs.writeFileSync(path.join(shimDir, name), `#!/bin/sh\nexit ${exitCode}\n`);
                fs.chmodSync(path.join(shimDir, name), 0o755);
            }
            // The full prerequisite check is the step that repairs a runtime.
            fs.writeFileSync(
                path.join(appDir, 'scripts', 'install-prerequisites.sh'),
                `#!/usr/bin/env bash\necho "prereq" >> boot-calls.log\nrm -rf "${toPosixShellPath(bashExecutable, shimDir)}"\n`,
            );
            return { PATH: `${shimDir}${path.delimiter}${process.env.PATH}` };
        }

        test.each([126, 127])('the dependency check failing with status %i runs the prerequisite check once and goes on', (exitCode) => {
            const appDir = createBootApp(`posix-broken-runtime-cold-${exitCode}`);
            const env = createBrokenShims(appDir, exitCode);

            const result = runStartShIn(appDir, ['--skip-self-update'], env);
            expect(result.status).toBe(0);
            expect(takeBootCalls(appDir)).toEqual(['prereq', ...BOOT_FIXTURE_COLD_CALLS]);
        });

        test.each([126, 127])('a server that cannot start on a warm boot (status %i) runs the prerequisite check once and starts again', (exitCode) => {
            const appDir = createBootApp(`posix-broken-runtime-warm-${exitCode}`);
            expect(runStartShIn(appDir).status).toBe(0);
            expect(takeBootCalls(appDir)).toEqual(BOOT_FIXTURE_COLD_CALLS);

            const env = createBrokenShims(appDir, exitCode);
            const result = runStartShIn(appDir, ['--skip-self-update'], env);
            expect(result.status).toBe(0);
            expect(takeBootCalls(appDir)).toEqual(['prereq', 'server']);
        });

        test('a runtime that stays broken after the prerequisite check ends the launch with its status', () => {
            const appDir = createBootApp('posix-broken-runtime-stays');
            const env = createBrokenShims(appDir, 127);
            fs.writeFileSync(path.join(appDir, 'scripts', 'install-prerequisites.sh'), '#!/usr/bin/env bash\necho "prereq" >> boot-calls.log\n');

            const result = runStartShIn(appDir, ['--skip-self-update'], env);
            expect(result.status).toBe(127);
            expect(takeBootCalls(appDir)).toEqual(['prereq']);
        });
    });

    test.each([1, 3, 127])('start.sh starts the server when the optional updater exits with code %i', (exitCode) => {
        const appDir = createBootApp(`posix-updater-crash-${exitCode}`);
        fs.writeFileSync(
            path.join(appDir, 'scripts', 'self-update.sh'),
            `#!/usr/bin/env bash\necho "updater" >> boot-calls.log\nexit ${exitCode}\n`,
        );

        const result = runStartShIn(appDir, []);
        expect(result.status).toBe(0);
        expect(result.stderr).toContain(`Skipping self-update: the updater stopped with exit code ${exitCode}.`);
        expect(takeBootCalls(appDir)).toEqual(['updater', ...BOOT_FIXTURE_COLD_CALLS]);
    });

    test('start.sh still stops when an explicit --self-update fails', () => {
        const appDir = createBootApp('posix-updater-explicit');
        fs.writeFileSync(path.join(appDir, 'scripts', 'self-update.sh'), '#!/usr/bin/env bash\necho "updater" >> boot-calls.log\nexit 1\n');

        const result = runStartShIn(appDir, ['--self-update']);
        expect(result.status).not.toBe(0);
        expect(takeBootCalls(appDir)).toEqual(['updater']);
    });

    test('start.sh compute_boot_stamp handles Darwin GNU stat fallback, BSD stat fallback, and total stat failure', () => {
        const harnessDir = path.join(suiteRoot, 'posix-stat-fallback');
        const fakeBinDir = path.join(harnessDir, 'fakebin');
        fs.mkdirSync(fakeBinDir, { recursive: true });
        fs.writeFileSync(path.join(harnessDir, 'package.json'), '{"name":"fixture"}\n');

        const statPath = path.join(fakeBinDir, 'stat');
        const harnessScriptPath = path.join(harnessDir, 'harness.sh');
        const computeFn = extractShellFunction(startShSource, 'compute_boot_stamp');
        const harnessPosix = toPosixShellPath(bashExecutable, harnessDir);
        const fakeBinPosix = toPosixShellPath(bashExecutable, fakeBinDir);

        fs.writeFileSync(
            harnessScriptPath,
            [
                '#!/usr/bin/env bash',
                'set -euo pipefail',
                `SCRIPT_DIR="${harnessPosix}"`,
                'cd "$SCRIPT_DIR"',
                'HOST_OS="$TEST_HOST_OS"',
                'runtime_kind=node',
                'dependency_profile=node-production',
                'NODE_ENV=production',
                computeFn,
                'printf "STAMP=%s\\n" "$(compute_boot_stamp)"',
                '',
            ].join('\n'),
        );

        const runWithFakeStat = (hostOs, statScript) => {
            fs.writeFileSync(statPath, statScript);
            fs.chmodSync(statPath, 0o755);
            const result = spawnSync(
                bashExecutable,
                ['-c', `PATH="${fakeBinPosix}:$PATH" bash "${toPosixShellPath(bashExecutable, harnessScriptPath)}"`],
                {
                    cwd: harnessDir,
                    env: makeGitEnv({ TEST_HOST_OS: hostOs }),
                    encoding: 'utf8',
                    windowsHide: true,
                },
            );
            return { status: result.status, stdout: (result.stdout || '').trim() };
        };

        // macOS with Homebrew GNU stat on PATH (rejects BSD -f format, prints garbage before failing)
        const darwinGnu = runWithFakeStat(
            'Darwin',
            '#!/usr/bin/env bash\nif [[ "$1" == -f ]]; then echo "garbage"; exit 1; fi\necho "gnu-stat-ok"\n',
        );
        expect(darwinGnu.status).toBe(0);
        expect(darwinGnu.stdout).toContain('gnu-stat-ok;');

        // Non-Darwin BSD host (rejects GNU -c format, supports BSD -f)
        const freebsdBsd = runWithFakeStat(
            'FreeBSD',
            '#!/usr/bin/env bash\nif [[ "$1" == -c ]]; then exit 1; fi\necho "bsd-stat-ok"\n',
        );
        expect(freebsdBsd.status).toBe(0);
        expect(freebsdBsd.stdout).toContain('bsd-stat-ok;');

        // Broken stat failing on both -c and -f must emit an empty stamp instead of caching empty stats
        const brokenStat = runWithFakeStat(
            'Linux',
            '#!/usr/bin/env bash\nexit 1\n',
        );
        expect(brokenStat.status).toBe(0);
        expect(brokenStat.stdout).toBe('STAMP=');
    });

    test('scripts/self-update.sh names a tracked branch that is gone instead of fetching @{upstream}', () => {
        const { cloneDir } = createSelfUpdateFixture();
        fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
        fs.copyFileSync(selfUpdateShPath, path.join(cloneDir, 'scripts', 'self-update.sh'));
        git(cloneDir, 'add', 'scripts/self-update.sh');
        git(cloneDir, 'commit', '--quiet', '-m', 'add self-update.sh');
        git(cloneDir, 'push', '--quiet', 'origin', 'release');

        git(cloneDir, 'checkout', '--quiet', '-b', 'topic');
        git(cloneDir, 'push', '--quiet', '-u', 'origin', 'topic');
        git(cloneDir, 'push', '--quiet', 'origin', '--delete', 'topic');

        const runShUpdate = (args = []) => spawnSync(
            bashExecutable,
            [toPosixShellPath(bashExecutable, path.join(cloneDir, 'scripts', 'self-update.sh')), ...args],
            {
                cwd: cloneDir,
                env: makeGitEnv(),
                encoding: 'utf8',
                windowsHide: true,
            },
        );
        const goneMessage = 'branch \'topic\' tracks \'origin/topic\', which was not found. Run \'git fetch origin\' and try again. If the branch was deleted from \'origin\', run \'git switch release\' to update from the release branch instead.';

        const required = runShUpdate();
        expect(required.status).toBe(1);
        expect(required.stderr).toContain(`Self-update failed: ${goneMessage}`);
        expect(required.stdout).not.toContain('@{upstream}');
        expect(required.stderr).not.toContain('@{upstream}');

        const optional = runShUpdate(['--optional']);
        expect(optional.status).toBe(0);
        expect(optional.stderr).toContain(`Skipping self-update: ${goneMessage}`);

        git(cloneDir, 'switch', '--quiet', 'release');
        const afterSwitch = runShUpdate();
        expect(afterSwitch.status).toBe(0);
        expect(afterSwitch.stdout).toContain('Checking for updates on origin/release...');
        expect(afterSwitch.stdout).toContain('SillyBunny is already up to date.');

        git(cloneDir, 'checkout', '--quiet', '-b', 'untracked-local-branch');
        const noUpstream = runShUpdate();
        expect(noUpstream.status).toBe(1);
        expect(noUpstream.stderr).toContain('Self-update failed: branch \'untracked-local-branch\' does not have an upstream configured.');
    });

    test('start.sh passes --include=dev for node-development and --omit=dev for node-production under NODE_ENV=production', () => {
        const appDir = createBootApp('posix-npm-dev-flag');
        fs.writeFileSync(
            path.join(appDir, 'scripts', 'dependency-state.js'),
            'if (process.argv[2] === "check") process.exit(1);\n',
        );
        const stubBinDir = path.join(appDir, 'stub-bin');
        fs.mkdirSync(stubBinDir, { recursive: true });
        const npmStubPath = path.join(stubBinDir, 'npm');
        fs.writeFileSync(npmStubPath, '#!/bin/sh\nprintf "%s|%s\\n" "${NODE_ENV-}" "$*" >> npm-calls.log\n');
        fs.chmodSync(npmStubPath, 0o755);

        const eslintPkg = path.join(appDir, 'node_modules', 'eslint', 'package.json');
        const lockFile = path.join(appDir, 'package-lock.json');
        const env = {
            PATH: `${stubBinDir}${path.delimiter}${process.env.PATH}`,
            SILLYBUNNY_FORCE_INIT: '1',
            SILLYBUNNY_NODE_INSTALL: path.join(appDir, 'missing-macos-node'),
        };
        const takeNpmCalls = () => {
            const logPath = path.join(appDir, 'npm-calls.log');
            const lines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean) : [];
            fs.writeFileSync(logPath, '');
            return lines;
        };

        fs.mkdirSync(path.dirname(eslintPkg), { recursive: true });
        fs.writeFileSync(eslintPkg, '{"name":"eslint"}\n');
        expect(runStartShIn(appDir, ['--skip-self-update'], env).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|ci --no-audit --no-fund --include=dev']);

        fs.rmSync(lockFile);
        expect(runStartShIn(appDir, ['--skip-self-update'], env).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|install --no-audit --no-fund --include=dev']);

        fs.rmSync(eslintPkg);
        fs.writeFileSync(lockFile, '{"lockfileVersion":3}\n');
        expect(runStartShIn(appDir, ['--skip-self-update'], env).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|ci --no-audit --no-fund --omit=dev']);

        fs.rmSync(lockFile);
        expect(runStartShIn(appDir, ['--skip-self-update'], env).status).toBe(0);
        expect(takeNpmCalls()).toEqual(['production|install --no-audit --no-fund --omit=dev']);
    });

    test('scripts/self-update.sh aborts a stalled HTTP remote promptly under http.lowSpeedLimit=1 and SILLYBUNNY_GIT_LOW_SPEED_TIME=1', async () => {
        const { cloneDir } = createSelfUpdateFixture();
        fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
        fs.copyFileSync(selfUpdateShPath, path.join(cloneDir, 'scripts', 'self-update.sh'));
        git(cloneDir, 'add', 'scripts/self-update.sh');
        git(cloneDir, 'commit', '--quiet', '-m', 'add self-update.sh');
        git(cloneDir, 'push', '--quiet', 'origin', 'release');

        let sawRequest = false;
        const stalledServer = http.createServer(() => {
            sawRequest = true;
        });
        await new Promise(resolve => stalledServer.listen(0, '127.0.0.1', resolve));
        const port = stalledServer.address().port;
        let child = null;

        try {
            git(cloneDir, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/repo.git`);
            const noProxyEnv = makeGitEnv({
                SILLYBUNNY_GIT_LOW_SPEED_TIME: '1',
                SILLYBUNNY_SKIP_RELEASE_ASSETS: '1',
                NO_PROXY: '127.0.0.1,localhost',
                no_proxy: '127.0.0.1,localhost',
            });
            for (const key of Object.keys(noProxyEnv)) {
                if (/^(?:http|https|all)_proxy$/i.test(key)) {
                    delete noProxyEnv[key];
                }
            }
            const startedAt = Date.now();
            const result = await new Promise((resolve, reject) => {
                child = spawn(
                    bashExecutable,
                    [toPosixShellPath(bashExecutable, path.join(cloneDir, 'scripts', 'self-update.sh')), '--optional'],
                    {
                        cwd: cloneDir,
                        env: noProxyEnv,
                        windowsHide: true,
                    },
                );
                let stdout = '';
                let stderr = '';
                const killTimer = setTimeout(() => {
                    if (child && child.exitCode === null && child.signalCode === null) {
                        child.kill('SIGKILL');
                    }
                    reject(new Error('self-update.sh stalled past 12000 ms'));
                }, 12_000);
                child.stdout.setEncoding('utf8');
                child.stderr.setEncoding('utf8');
                child.stdout.on('data', chunk => { stdout += chunk; });
                child.stderr.on('data', chunk => { stderr += chunk; });
                child.on('error', (error) => {
                    clearTimeout(killTimer);
                    reject(error);
                });
                child.on('close', (status) => {
                    clearTimeout(killTimer);
                    resolve({ status, stdout, stderr, elapsedMs: Date.now() - startedAt });
                });
            });

            expect(sawRequest).toBe(true);
            expect(result.status).toBe(0);
            expect(result.stderr).toContain('Skipping self-update: could not fetch from \'origin\'.');
            expect(result.elapsedMs).toBeLessThan(10_000);
        } finally {
            if (child && child.exitCode === null && child.signalCode === null) {
                child.kill('SIGKILL');
            }
            stalledServer.closeAllConnections?.();
            await new Promise(resolve => stalledServer.close(resolve));
        }
    }, 15_000);
});
