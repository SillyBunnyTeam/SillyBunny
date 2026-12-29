import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const startShPath = path.join(repoRoot, 'start.sh');
const startBatPath = path.join(repoRoot, 'Start.bat');
const prerequisitesShPath = path.join(repoRoot, 'scripts', 'install-prerequisites.sh');
const prerequisitesPs1Path = path.join(repoRoot, 'scripts', 'Install-Prerequisites.ps1');
const startShSource = fs.readFileSync(startShPath, 'utf8');
const startBatSource = fs.readFileSync(startBatPath, 'utf8');
const prerequisitesShSource = fs.readFileSync(prerequisitesShPath, 'utf8');
const prerequisitesPs1Source = fs.readFileSync(prerequisitesPs1Path, 'utf8');

const PINNED = /^bun@(\d+\.\d+\.\d+)$/.exec(packageJson.packageManager)?.[1];
const OLDER_WARNING = /\[SillyBunny\] Bun \S+ is older than the supported \S+\./;

const isWindows = process.platform === 'win32';
const describePosix = isWindows ? describe.skip : describe;
const describeWin32 = isWindows ? describe : describe.skip;

let suiteRoot = '';
let counter = 0;

beforeAll(() => {
    suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-launcher-bun-'));
});

afterAll(() => {
    fs.rmSync(suiteRoot, { recursive: true, force: true });
});

function freshDir(name) {
    counter += 1;
    const dir = path.join(suiteRoot, `${name}-${counter}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function writeExecutable(file, body) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, { mode: 0o755 });
}

function resolveTool(name) {
    return execFileSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
}

/** A folder that holds only the named system tools, so that no Bun on the host is found by accident. */
function createToolDir(name, tools) {
    const dir = freshDir(name);
    for (const tool of tools) {
        fs.symlinkSync(resolveTool(tool), path.join(dir, tool));
    }
    return dir;
}

function writeStubAppFiles(appDir, {
    packageJsonText,
    dependencyCheckExit = 0,
    serverInitSource = '',
    serverSource = '',
}) {
    fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'scripts', 'dependency-state.js'), `process.exit(${dependencyCheckExit});\n`);
    fs.writeFileSync(path.join(appDir, 'src', 'server-init.js'), serverInitSource);
    fs.writeFileSync(path.join(appDir, 'server.js'), serverSource);
    fs.writeFileSync(path.join(appDir, 'package.json'), packageJsonText);
}

describe('the required Bun version has one source', () => {
    test('package.json packageManager names the pinned Bun, and engines.bun asks for it', () => {
        expect(PINNED).toBeDefined();
        expect(packageJson.engines.bun).toBe(`>= ${PINNED}`);
    });

    test('the launchers and installers read the version from package.json and not from a literal', () => {
        expect(startShSource).toContain('packageManager');
        expect(prerequisitesShSource).toContain('packageManager');
        expect(startBatSource).toContain('packageManager');
        expect(prerequisitesPs1Source).toContain('packageManager');
        expect(startShSource).not.toContain(PINNED);
        expect(prerequisitesShSource).not.toContain(PINNED);
        expect(startBatSource).not.toContain(PINNED);
        expect(prerequisitesPs1Source).not.toContain(PINNED);
    });

    test('the Windows installer passes that version to the Bun installer script block', () => {
        expect(prerequisitesPs1Source).toMatch(/\[scriptblock\]::Create\(\(Invoke-RestMethod -Uri 'https:\/\/bun\.sh\/install\.ps1'\)\)/);
        expect(prerequisitesPs1Source).toMatch(/& \$\w+ -Version \$\w+/);
    });
});

describePosix('start.sh warns when the Bun it runs is older than the required one', () => {
    function createBunApp(name, packageManager = `bun@${PINNED}`, { serverInitSource = '' } = {}) {
        const appDir = freshDir(name);
        fs.copyFileSync(startShPath, path.join(appDir, 'start.sh'));
        writeExecutable(path.join(appDir, 'scripts', 'install-prerequisites.sh'), '#!/usr/bin/env bash\necho prereq >> calls.log\n');
        const manifest = { name: 'sillybunny', type: 'module', ...(packageManager ? { packageManager } : {}) };
        writeStubAppFiles(appDir, {
            packageJsonText: JSON.stringify(manifest),
            serverInitSource,
            serverSource: 'import fs from "node:fs"; fs.appendFileSync("calls.log", "server\\n");\n',
        });
        return appDir;
    }

    function createFakeBun(version) {
        const binDir = freshDir('fake-bun');
        const reply = version === null ? 'exit 1' : `printf '%s\\n' '${version}'; exit 0`;
        writeExecutable(path.join(binDir, 'bun'), `#!/usr/bin/env bash\nif [[ "\${1:-}" == --version ]]; then ${reply}; fi\nexec node "$@"\n`);
        return binDir;
    }

    function startIn(appDir, bunVersion, extraEnv = {}) {
        const env = {
            ...process.env,
            PATH: `${createFakeBun(bunVersion)}${path.delimiter}${process.env.PATH}`,
            BUN_INSTALL: freshDir('bun-install'),
            SILLYBUNNY_USE_BUN: '1',
            ...extraEnv,
        };
        for (const unset of ['SILLYBUNNY_USE_NODE', 'SILLYBUNNY_ANDROID_APP', 'TERMUX_VERSION', 'PREFIX', 'SILLYBUNNY_BUN_SMOL', 'SILLYBUNNY_FORCE_INIT']) {
            if (!(unset in extraEnv)) {
                delete env[unset];
            }
        }
        const result = spawnSync('bash', [path.join(appDir, 'start.sh'), '--skip-self-update'], {
            cwd: appDir,
            env,
            encoding: 'utf8',
            timeout: 20_000,
        });
        const callsLog = path.join(appDir, 'calls.log');
        return {
            status: result.status,
            output: `${result.stdout}${result.stderr}`,
            calls: fs.existsSync(callsLog) ? fs.readFileSync(callsLog, 'utf8').trim().split('\n') : [],
        };
    }

    test.each(['1.4.4', '1.3.14', '1.0.0', '0.8.1', '1.4.4-canary.20261201', '1.4.4+abc123'])('Bun %s gets the warning, with both versions, and the server still starts', (found) => {
        const result = startIn(createBunApp('older'), found);
        expect(result.output).toContain(`[SillyBunny] Bun ${found} is older than the supported ${PINNED}. Update Bun to ${PINNED}.`);
        expect(result.output).not.toContain('bun upgrade');
        expect(result.status).toBe(0);
        expect(result.calls).toEqual(['server']);
    });

    test.each([PINNED, '1.5.10', '1.10.0', '2.0.0', '10.0.0', `${PINNED}-canary.20261201`, `${PINNED}+abc123`])('Bun %s gets no warning', (found) => {
        const result = startIn(createBunApp('current'), found);
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.status).toBe(0);
        expect(result.calls).toEqual(['server']);
    });

    test('start.sh warns before server-init.js runs, so an older Bun still prints the notice if init fails', () => {
        const app = createBunApp('init-fail', `bun@${PINNED}`, { serverInitSource: 'process.exit(1);\n' });
        const result = startIn(app, '1.3.14');
        expect(result.status).toBe(1);
        expect(result.output).toContain(`[SillyBunny] Bun 1.3.14 is older than the supported ${PINNED}. Update Bun to ${PINNED}.`);
    });

    test('compares the numbers of a version, not its text', () => {
        const [major, minor, patch] = PINNED.split('.').map(Number);
        const app = createBunApp('numeric', `bun@${major}.${minor + 10}.${patch + 5}`);
        expect(startIn(app, `${major}.${minor + 9}.99`).output).toMatch(OLDER_WARNING);
        expect(startIn(app, `${major}.${minor + 10}.${patch + 5}`).output).not.toMatch(OLDER_WARNING);
        expect(startIn(app, `${major}.${minor + 10}.${patch + 10}`).output).not.toMatch(OLDER_WARNING);
    });

    test('takes the required version from package.json', () => {
        const app = createBunApp('other-pin', 'bun@9.1.2');
        expect(startIn(app, '9.1.1').output).toContain('[SillyBunny] Bun 9.1.1 is older than the supported 9.1.2. Update Bun to 9.1.2.');
        expect(startIn(app, '9.1.2').output).not.toMatch(OLDER_WARNING);
    });

    test('reads a packageManager with a hash suffix', () => {
        const app = createBunApp('hashed-pin', 'bun@9.1.2+sha512.0f0f');
        expect(startIn(app, '9.1.1').output).toContain('is older than the supported 9.1.2.');
    });

    test.each([
        ['a Bun that prints nothing', null, `bun@${PINNED}`],
        ['output that is not a version', 'not-a-version', `bun@${PINNED}`],
        ['no packageManager field', '1.0.0', undefined],
        ['another package manager', '1.0.0', 'pnpm@9.0.0'],
        ['a four-part packageManager version', '1.0.0', 'bun@9.1.2.0'],
        ['a trailing-text packageManager version', '1.0.0', 'bun@9.1.2foo'],
    ])('does not warn for %s, and starts', (_label, found, packageManager) => {
        const result = startIn(createBunApp('unknown', packageManager ?? ''), found);
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.status).toBe(0);
        expect(result.calls).toEqual(['server']);
    });

    test('does not warn when the launcher runs Node.js', () => {
        const result = startIn(createBunApp('node-mode'), '1.0.0', { SILLYBUNNY_USE_NODE: '1' });
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.status).toBe(0);
    });

    test('does not warn in the Android app, which bundles its own Bun', () => {
        const result = startIn(createBunApp('android'), '1.0.0', { SILLYBUNNY_ANDROID_APP: '1' });
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.status).toBe(0);
    });
});

describePosix('install-prerequisites.sh installs the required Bun when Bun is missing', () => {
    const BASE_TOOLS = ['bash', 'uname', 'dirname', 'tr', 'sed', 'head', 'cat', 'mkdir', 'chmod', 'grep', 'awk', 'env', 'ls', 'rm', 'mv'];

    function runInstaller({ termux = false, existingBunOriginal = false, packageManager = `bun@${PINNED}`, failInstall = false } = {}) {
        const root = freshDir('prereq');
        fs.mkdirSync(path.join(root, 'scripts'));
        fs.copyFileSync(prerequisitesShPath, path.join(root, 'scripts', 'install-prerequisites.sh'));
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'sillybunny', ...(packageManager ? { packageManager } : {}) }));

        const home = freshDir('home');
        const bunInstall = path.join(home, '.bun');
        const prefix = path.join(home, 'prefix');
        const glibcRoot = path.join(prefix, 'glibc');
        const log = path.join(root, 'installer-args.log');
        const toolDir = createToolDir('tools', BASE_TOOLS);
        const bash = resolveTool('bash');

        // Shadow any host bun in appended fallback dirs (/usr/local/bin, /opt/homebrew/bin) until the fake install writes BUN_INSTALL/bin/bun.
        writeExecutable(path.join(toolDir, 'bun'), `#!${bash}\nexit 1\n`);

        const fakeBunBody = [
            `mkdir -p "${bunInstall}/bin"`,
            `printf '#!${bash}\\necho ${PINNED}\\n' > "${bunInstall}/bin/bun"`,
            `chmod +x "${bunInstall}/bin/bun"`,
        ];
        const termuxBody = [
            `mkdir -p "${bunInstall}/lib"`,
            `printf '#!${bash}\\necho ${PINNED}\\n' > "${bunInstall}/bin/buno"`,
            `chmod +x "${bunInstall}/bin/buno"`,
            `: > "${bunInstall}/lib/bun-shim.so"`,
        ];
        const standIn = failInstall
            ? [`printf '%s\\n' "$*" >> "${log}"`, 'exit 1'].join('\n')
            : [
                `printf '%s\\n' "$*" >> "${log}"`,
                ...fakeBunBody,
                ...(termux ? termuxBody : []),
            ].join('\n');
        writeExecutable(path.join(toolDir, 'curl'), `#!${bash}\nprintf '%s\\n' "curl $*" >> "${log}"\ncat <<'STAND_IN'\n${standIn}\nSTAND_IN\n`);

        if (termux) {
            writeExecutable(path.join(toolDir, 'grun'), `#!${bash}\nexit 0\n`);
            fs.mkdirSync(path.join(glibcRoot, 'lib'), { recursive: true });
            fs.writeFileSync(path.join(glibcRoot, 'lib', 'ld-linux-aarch64.so.1'), '');
            if (existingBunOriginal) {
                writeExecutable(path.join(bunInstall, 'bin', 'buno'), `#!${bash}\necho 1.9.9\n`);
            }
        }

        const env = {
            PATH: toolDir,
            HOME: home,
            BUN_INSTALL: bunInstall,
            ...(termux ? { TERMUX_VERSION: '1', PREFIX: prefix, GLIBC_ROOT: glibcRoot } : {}),
        };
        const result = spawnSync(bash, [path.join(root, 'scripts', 'install-prerequisites.sh')], {
            cwd: root,
            env,
            encoding: 'utf8',
            timeout: 20_000,
        });
        return {
            status: result.status,
            output: `${result.stdout}${result.stderr}`,
            calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [],
        };
    }

    test('passes the git tag of the required version to the Bun install script', () => {
        const result = runInstaller();
        expect(result.output).toContain('Bun was not found. Installing it automatically...');
        expect(result.status).toBe(0);
        expect(result.calls).toEqual(['curl -fsSL https://bun.sh/install', `bun-v${PINNED}`]);
    });

    test('takes the version from package.json', () => {
        const result = runInstaller({ packageManager: 'bun@9.1.2+sha512.0f0f' });
        expect(result.calls).toContain('bun-v9.1.2');
    });

    test.each(['', 'bun@9.1.2.0', 'bun@9.1.2foo'])('stops with a message when packageManager is invalid (%s)', (packageManager) => {
        const result = runInstaller({ packageManager });
        expect(result.status).not.toBe(0);
        expect(result.output).toContain('package.json');
        expect(result.calls).toEqual([]);
    });

    test('Termux: asks bun-termux for the required version', () => {
        const result = runInstaller({ termux: true });
        expect(result.status).toBe(0);
        expect(result.calls[1]).toMatch(new RegExp(`^install --source \\S+ --bun-version ${PINNED.replace(/\./g, '\\.')}$`));
    });

    test('Termux: a Bun that bun-termux installed earlier is kept, not replaced by the required version', () => {
        const result = runInstaller({ termux: true, existingBunOriginal: true });
        expect(result.status).toBe(0);
        expect(result.calls[1]).toMatch(/^install --source \S+$/);
        expect(result.calls[1]).not.toContain('--bun-version');
    });

    test('Termux: manual install fallback hint names the pinned Bun version on a first install', () => {
        const result = runInstaller({ termux: true, failInstall: true });
        expect(result.status).not.toBe(0);
        expect(result.output).toContain(`| bash -s install --bun-version ${PINNED}`);
    });
});

describeWin32('Start.bat warns when the Bun it runs is older than the required one', () => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const comSpec = process.env.ComSpec || path.join(systemRoot, 'System32', 'cmd.exe');
    const powershellExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    let stubBunExe = '';

    // Start.bat calls `bun` without `call`, so this suite compiles a PE stub instead of a .cmd script to return control through server.js on Windows CI without Bun installed.
    beforeAll(() => {
        const stubDir = freshDir('win-fake-bun-exe');
        stubBunExe = path.join(stubDir, 'bun.exe');
        const csharpPath = path.join(stubDir, 'FakeBun.cs');
        fs.writeFileSync(csharpPath, [
            'using System;',
            'using System.IO;',
            'public static class FakeBun {',
            '    public static int Main(string[] args) {',
            '        if (args.Length > 0 && args[0] == "--version") {',
            '            string version = Environment.GetEnvironmentVariable("SB_TEST_BUN_VERSION");',
            '            if (string.IsNullOrEmpty(version)) { return 1; }',
            '            Console.WriteLine(version);',
            '            return 0;',
            '        }',
            '        string joined = string.Join(" ", args);',
            '        string log = Environment.GetEnvironmentVariable("SB_TEST_CALLS_LOG");',
            '        if (!string.IsNullOrEmpty(log)) {',
            '            File.AppendAllText(log, joined + Environment.NewLine);',
            '        }',
            '        string failOn = Environment.GetEnvironmentVariable("SB_TEST_FAIL_ON");',
            '        if (!string.IsNullOrEmpty(failOn) && joined.IndexOf(failOn, StringComparison.OrdinalIgnoreCase) >= 0) {',
            '            return 1;',
            '        }',
            '        return 0;',
            '    }',
            '}',
            '',
        ].join('\r\n'), 'utf8');

        const compileScript = path.join(stubDir, 'compile.ps1');
        fs.writeFileSync(compileScript, [
            'param([string]$SourcePath, [string]$OutPath)',
            '$ErrorActionPreference = "Stop"',
            '$source = Get-Content -Raw -LiteralPath $SourcePath',
            'Add-Type -TypeDefinition $source -OutputAssembly $OutPath -OutputType ConsoleApplication',
            '',
        ].join('\r\n'), 'utf8');

        const compiled = spawnSync(powershellExe, [
            '-NoProfile',
            '-NonInteractive',
            '-InputFormat', 'None',
            '-ExecutionPolicy', 'Bypass',
            '-File', compileScript,
            '-SourcePath', csharpPath,
            '-OutPath', stubBunExe,
        ], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 40_000,
            windowsHide: true,
        });

        if (compiled.status !== 0 || !fs.existsSync(stubBunExe)) {
            throw new Error(`Failed to compile fake bun.exe (${compiled.status}): ${compiled.stdout}${compiled.stderr}`);
        }
    }, 45_000);

    function createStartBatFixture({
        packageJsonText = `{\r\n    "name": "sillybunny",\r\n    "type": "module",\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`,
        dirName = 'Silly Bunny (test)',
        bunBinName = 'bin',
        seedWarmBoot = false,
    } = {}) {
        const root = freshDir('win-bun');
        const appDir = path.join(root, dirName);
        const binDir = path.join(root, bunBinName);
        const emptyProfile = path.join(root, 'profile');
        fs.mkdirSync(appDir, { recursive: true });
        fs.mkdirSync(binDir, { recursive: true });
        fs.mkdirSync(emptyProfile, { recursive: true });

        const startBat = startBatSource.replace(/\r?\npause\r?\n/, '\r\n');
        fs.writeFileSync(path.join(appDir, 'Start.bat'), startBat, 'utf8');
        writeStubAppFiles(appDir, { packageJsonText });

        if (seedWarmBoot) {
            fs.writeFileSync(path.join(appDir, 'config.yaml'), 'port: 4444\r\n');
            fs.mkdirSync(path.join(appDir, 'public'), { recursive: true });
            fs.writeFileSync(path.join(appDir, 'public', 'index.html'), '<!doctype html>\r\n');
            fs.mkdirSync(path.join(appDir, 'node_modules'), { recursive: true });
            fs.writeFileSync(path.join(appDir, 'node_modules', '.sillybunny-dependencies.json'), '{"version":1,"profiles":{}}\r\n');
            for (const pkg of ['express', 'send', 'serve-static']) {
                const pkgDir = path.join(appDir, 'node_modules', pkg);
                fs.mkdirSync(pkgDir, { recursive: true });
                fs.writeFileSync(path.join(pkgDir, 'package.json'), `{"name":"${pkg}"}\r\n`);
            }
        }

        fs.copyFileSync(stubBunExe, path.join(binDir, 'bun.exe'));
        fs.writeFileSync(path.join(binDir, 'npm.cmd'), '@echo off\r\nexit /b 0\r\n', 'utf8');
        return { root, appDir, binDir, emptyProfile, callsLog: path.join(appDir, 'calls.log') };
    }

    function executeStartBat(fixture, { bunVersion = '1.4.4', failOn = '', extraEnv = {} } = {}) {
        const nodeDir = path.dirname(process.execPath);
        const env = {
            ComSpec: comSpec,
            SystemRoot: systemRoot,
            PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
            PATH: `${fixture.binDir};${nodeDir};${path.join(systemRoot, 'System32')}`,
            ProgramFiles: path.join(fixture.root, 'empty-pf'),
            'ProgramFiles(x86)': path.join(fixture.root, 'empty-pf86'),
            APPDATA: path.join(fixture.root, 'empty-appdata'),
            LocalAppData: path.join(fixture.root, 'empty-localappdata'),
            USERPROFILE: fixture.emptyProfile,
            SILLYBUNNY_USE_NODE: '',
            SILLYBUNNY_USE_BUN: '1',
            SILLYBUNNY_AUTO_UPDATE: '0',
            SB_TEST_BUN_VERSION: bunVersion ?? '',
            SB_TEST_CALLS_LOG: fixture.callsLog,
            SB_TEST_FAIL_ON: failOn,
            ...extraEnv,
        };

        const result = spawnSync(comSpec, ['/d', '/c', path.join(fixture.appDir, 'Start.bat')], {
            cwd: fixture.appDir,
            env,
            input: '\r\n',
            encoding: 'utf8',
            timeout: 15_000,
            windowsHide: true,
        });
        return {
            error: result.error,
            status: result.status,
            stdout: result.stdout || '',
            stderr: result.stderr || '',
            output: `${result.stdout || ''}${result.stderr || ''}`,
            calls: fs.existsSync(fixture.callsLog)
                ? fs.readFileSync(fixture.callsLog, 'utf8').trim().split(/\r?\n/).filter(Boolean)
                : [],
        };
    }

    function runStartBat({ bunVersion = '1.4.4', packageJsonText, dirName, bunBinName, failOn = '', extraEnv = {} } = {}) {
        const fixture = createStartBatFixture({ packageJsonText, dirName, bunBinName });
        return executeStartBat(fixture, { bunVersion, failOn, extraEnv });
    }

    test.each(['1.4.4', '1.3.14', '1.4.4-canary.20261201', '1.4.4+abc123'])('warns for Bun %s, preserves its version text, and starts server.js', (found) => {
        const result = runStartBat({ bunVersion: found });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.output).toContain(`[SillyBunny] Bun ${found} is older than the supported ${PINNED}. Update Bun to ${PINNED}.`);
        expect(result.output).not.toContain('bun upgrade');
        expect(result.calls).toContain('server.js');
    });

    test.each([PINNED, '1.10.0', '2.0.0', `${PINNED}-canary.20261201`, `${PINNED}+abc123`])('stays quiet for Bun %s and starts server.js', (found) => {
        const result = runStartBat({ bunVersion: found });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.calls).toContain('server.js');
    });

    test.each([
        ['hash suffix', '{\r\n    "packageManager": "bun@9.1.2+sha512.0f0f"\r\n}\r\n', '9.1.1', '9.1.2'],
        ['prerelease suffix', '{\r\n    "packageManager": "bun@9.1.2-canary.1"\r\n}\r\n', '9.1.1', '9.1.2'],
        ['single-line JSON with earlier scoped dep', '{"dependencies":{"@jimp/core":"^1.7.0"},"packageManager":"bun@9.1.2"}', '9.1.1', '9.1.2'],
        ['single-line JSON with similar key name before packageManager', '{"not_packageManager":"bun@0.0.1","packageManager":"bun@9.1.2"}', '9.1.1', '9.1.2'],
        ['leading-zero minor parts (no octal error)', '{\r\n    "packageManager": "bun@1.09.0"\r\n}\r\n', '1.08.0', '1.09.0'],
        ['parts >= 1000 without rank carry', '{\r\n    "packageManager": "bun@1.4.1000"\r\n}\r\n', '1.4.999', '1.4.1000'],
    ])('handles %s cleanly', (_label, packageJsonText, bunVersion, expectedRequired) => {
        const result = runStartBat({ bunVersion, packageJsonText });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.output).toContain(`[SillyBunny] Bun ${bunVersion} is older than the supported ${expectedRequired}. Update Bun to ${expectedRequired}.`);
        expect(result.output).not.toMatch(/Invalid number/i);
        expect(result.calls).toContain('server.js');
    });

    test('treats parts >= 1000 in patch as lower than the next minor', () => {
        const result = runStartBat({
            bunVersion: '1.4.1000',
            packageJsonText: '{\r\n    "packageManager": "bun@1.5.0"\r\n}\r\n',
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.output).toContain('[SillyBunny] Bun 1.4.1000 is older than the supported 1.5.0. Update Bun to 1.5.0.');
        expect(result.calls).toContain('server.js');
    });

    test.each([
        ['missing packageManager', '{\r\n    "name": "sillybunny"\r\n}\r\n', '1.0.0'],
        ['non-Bun packageManager', '{\r\n    "packageManager": "pnpm@9.0.0"\r\n}\r\n', '1.0.0'],
        ['empty bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, null],
        ['non-version bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, 'not-a-version'],
        ['version part over 6 digits', '{\r\n    "packageManager": "bun@1.4.1000000"\r\n}\r\n', '1.4.0'],
        ['four-part packageManager version', '{\r\n    "packageManager": "bun@9.1.2.0"\r\n}\r\n', '1.0.0'],
        ['trailing-text packageManager version', '{\r\n    "packageManager": "bun@9.1.2foo"\r\n}\r\n', '1.0.0'],
        ['leading hyphen in bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, '-1.4.4'],
        ['leading plus in bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, '+1.4.4'],
        ['leading hyphen in packageManager', '{\r\n    "packageManager": "bun@-1.4.5"\r\n}\r\n', '1.4.4'],
        ['delayed-expansion token in bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, '1.4!BOGUS!.4'],
        ['trailing delayed-expansion token in bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, '1.4.4!BOGUS!'],
        ['trailing space token in bun --version', `{\r\n    "packageManager": "bun@${PINNED}"\r\n}\r\n`, '1.4.4 extra-junk'],
        ['delayed-expansion token in packageManager', '{\r\n    "packageManager": "bun@1.4!NO!.5"\r\n}\r\n', '1.4.4'],
        ['trailing delayed-expansion token in packageManager', '{\r\n    "packageManager": "bun@1.4.5!BOGUS!"\r\n}\r\n', '1.4.4'],
        ['comma-delimited junk inside packageManager', '{\r\n    "packageManager": "bun@1.4.5,extra"\r\n}\r\n', '1.4.4'],
        ['similar key before real packageManager', `{"not_packageManager":"bun@9.9.9","packageManager":"bun@${PINNED}"}`, PINNED],
    ])('stays quiet for %s and starts server.js', (_label, packageJsonText, bunVersion) => {
        const result = runStartBat({ bunVersion, packageJsonText });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.calls).toContain('server.js');
    });

    test('never executes cmd.exe metacharacters from package.json, bun --version, or RUNTIME_CMD path', () => {
        const fromPkg = runStartBat({
            bunVersion: '1.4.4',
            packageJsonText: '{\r\n    "packageManager": "bun@1.4.5&echo INJECTED_PKG>&2"\r\n}\r\n',
        });
        expect(fromPkg.status).toBe(0);
        expect(fromPkg.stderr).toBe('');
        expect(fromPkg.output).not.toContain('INJECTED_PKG');
        expect(fromPkg.output).not.toMatch(OLDER_WARNING);

        const fromBun = runStartBat({ bunVersion: '1.4.4&echo INJECTED_BUN' });
        expect(fromBun.status).toBe(0);
        expect(fromBun.stderr).toBe('');
        expect(fromBun.output).not.toContain('INJECTED_BUN');
        expect(fromBun.output).not.toMatch(OLDER_WARNING);

        const fromPath = runStartBat({ bunVersion: '1.4.4', bunBinName: 'R&D@home' });
        expect(fromPath.status).toBe(0);
        expect(fromPath.stderr).toBe('');
        expect(fromPath.output).toContain(`[SillyBunny] Bun 1.4.4 is older than the supported ${PINNED}. Update Bun to ${PINNED}.`);
        expect(fromPath.calls).toContain('server.js');
    });

    test('Start.bat warns before server-init.js runs, so an older Bun still prints the notice if init fails', () => {
        const result = runStartBat({ bunVersion: '1.3.14', failOn: 'server-init.js' });
        expect(result.error).toBeUndefined();
        expect(result.stderr).toBe('');
        expect(result.output).toContain(`[SillyBunny] Bun 1.3.14 is older than the supported ${PINNED}. Update Bun to ${PINNED}.`);
        expect(result.calls).not.toContain('server.js');
    });

    test('still prints the warning on a warm boot', () => {
        const fixture = createStartBatFixture({ seedWarmBoot: true });
        const cold = executeStartBat(fixture, { bunVersion: '1.4.4' });
        expect(cold.status).toBe(0);
        expect(cold.stderr).toBe('');
        expect(cold.calls).toContain('server.js');

        fs.writeFileSync(fixture.callsLog, '', 'utf8');
        const warm = executeStartBat(fixture, { bunVersion: '1.4.4' });
        expect(warm.status).toBe(0);
        expect(warm.stderr).toBe('');
        expect(warm.output).toContain('Dependencies are up to date.');
        expect(warm.output).toContain(`[SillyBunny] Bun 1.4.4 is older than the supported ${PINNED}. Update Bun to ${PINNED}.`);
        expect(warm.calls).toEqual(['server.js']);
    });

    test('does not warn when Node.js mode is forced', () => {
        const result = runStartBat({
            bunVersion: '1.0.0',
            extraEnv: { SILLYBUNNY_USE_NODE: '1', SILLYBUNNY_USE_BUN: '' },
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.output).toContain('Dependencies are up to date.');
        expect(result.output).not.toMatch(OLDER_WARNING);
    });
});

describeWin32('Install-Prerequisites.ps1 reads and passes the required Bun version', () => {
    const powershellExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

    function runPrerequisitesPs1({
        packageManager = `bun@${PINNED}`,
        hasExistingBun = false,
        dirName = 'Silly Bunny [test] (1)',
    } = {}) {
        const root = freshDir('win-ps1');
        const appDir = path.join(root, dirName);
        const scriptsDir = path.join(appDir, 'scripts');
        const profileDir = path.join(root, 'profile');
        const binDir = path.join(root, 'bin');
        const emptyModulesDir = path.join(root, 'empty-modules');
        const emptyLocalAppData = path.join(root, 'empty-localappdata');
        fs.mkdirSync(scriptsDir, { recursive: true });
        fs.mkdirSync(profileDir, { recursive: true });
        fs.mkdirSync(binDir, { recursive: true });
        fs.mkdirSync(emptyModulesDir, { recursive: true });
        fs.mkdirSync(emptyLocalAppData, { recursive: true });

        fs.copyFileSync(prerequisitesPs1Path, path.join(scriptsDir, 'Install-Prerequisites.ps1'));
        const manifest = { name: 'sillybunny', ...(packageManager ? { packageManager } : {}) };
        fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(manifest, null, 4), 'utf8');

        if (hasExistingBun) {
            fs.writeFileSync(path.join(binDir, 'bun.cmd'), '@echo off\r\necho 1.3.14\r\n', 'utf8');
        }

        const logPath = path.join(root, 'ps1-calls.log');
        const harnessPath = path.join(root, 'run-harness.ps1');
        // Isolate PSModulePath and disable auto-loading so Get-Command does not scan pre-installed runner modules when LocalAppData is empty.
        const harnessBody = [
            'param([string]$ScriptPath)',
            '$PSModuleAutoLoadingPreference = \'None\'',
            'Import-Module "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\Modules\\Microsoft.PowerShell.Management", "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\Modules\\Microsoft.PowerShell.Utility"',
            'function global:Invoke-RestMethod {',
            '    param([string]$Uri)',
            '    Add-Content -LiteralPath $env:SB_TEST_LOG -Value "IRM:$Uri"',
            '    $escapedLog = $env:SB_TEST_LOG.Replace("\'", "\'\'")',
            '    $escapedBin = $env:SB_TEST_BUN_BIN.Replace("\'", "\'\'")',
            '    return @"',
            '#!/usr/bin/env pwsh',
            'param([String]`$Version = "latest")',
            'Add-Content -LiteralPath \'$escapedLog\' -Value "VERSION:`$Version"',
            'New-Item -ItemType Directory -Force -Path \'$escapedBin\' | Out-Null',
            'Set-Content -LiteralPath (Join-Path \'$escapedBin\' \'bun.cmd\') -Value "@echo off``r``necho `$Version"',
            '"@',
            '}',
            '& $ScriptPath',
        ].join('\r\n');
        fs.writeFileSync(harnessPath, harnessBody, 'utf8');

        const systemRoot = process.env.SystemRoot || 'C:\\Windows';
        const env = {
            SystemRoot: systemRoot,
            WINDIR: systemRoot,
            SystemDrive: process.env.SystemDrive || 'C:',
            ComSpec: process.env.ComSpec || path.join(systemRoot, 'System32', 'cmd.exe'),
            TEMP: root,
            TMP: root,
            PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
            PATH: `${binDir};${path.join(systemRoot, 'System32')};${path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')}`,
            PSModulePath: emptyModulesDir,
            USERPROFILE: profileDir,
            ProgramFiles: path.join(root, 'empty-pf'),
            'ProgramFiles(x86)': path.join(root, 'empty-pf86'),
            LocalAppData: emptyLocalAppData,
            SB_TEST_LOG: logPath,
            SB_TEST_BUN_BIN: path.join(profileDir, '.bun', 'bin'),
        };

        const result = spawnSync(powershellExe, [
            '-NoProfile',
            '-NonInteractive',
            '-InputFormat', 'None',
            '-ExecutionPolicy', 'Bypass',
            '-File', harnessPath,
            '-ScriptPath', path.join(scriptsDir, 'Install-Prerequisites.ps1'),
        ], {
            cwd: appDir,
            env,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 30_000,
            windowsHide: true,
        });

        return {
            error: result.error,
            status: result.status,
            output: `${result.stdout}${result.stderr}`,
            calls: fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/) : [],
        };
    }

    test('passes the pinned version from package.json to bun.sh/install.ps1', () => {
        const result = runPrerequisitesPs1();
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.calls).toEqual([
            'IRM:https://bun.sh/install.ps1',
            `VERSION:${PINNED}`,
        ]);
    }, 35_000);

    test('strips hash metadata from packageManager before passing -Version', () => {
        const result = runPrerequisitesPs1({ packageManager: 'bun@9.1.2+sha512.0f0f' });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.calls).toEqual([
            'IRM:https://bun.sh/install.ps1',
            'VERSION:9.1.2',
        ]);
    }, 35_000);

    test.each(['', 'bun@9.1.2.0', 'bun@9.1.2foo'])('fails with a clear error when packageManager is invalid (%s)', (packageManager) => {
        const result = runPrerequisitesPs1({ packageManager });
        expect(result.error).toBeUndefined();
        expect(result.status).not.toBe(0);
        expect(result.output).toContain('packageManager');
        expect(result.calls).toEqual([]);
    }, 35_000);

    test('does not download or replace Bun when Bun is already available', () => {
        const result = runPrerequisitesPs1({ hasExistingBun: true });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.calls).toEqual([]);
    }, 35_000);
});
