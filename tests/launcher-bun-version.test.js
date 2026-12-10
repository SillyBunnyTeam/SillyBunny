import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const startShPath = path.join(repoRoot, 'start.sh');
const prerequisitesShPath = path.join(repoRoot, 'scripts', 'install-prerequisites.sh');
const startBatSource = fs.readFileSync(path.join(repoRoot, 'Start.bat'), 'utf8');
const prerequisitesPs1Source = fs.readFileSync(path.join(repoRoot, 'scripts', 'Install-Prerequisites.ps1'), 'utf8');

const PINNED = /^bun@(\d+\.\d+\.\d+)$/.exec(packageJson.packageManager)?.[1];
const OLDER_WARNING = /\[SillyBunny\] Bun \S+ is older than the supported \S+\./;

const isWindows = process.platform === 'win32';
const describePosix = isWindows ? describe.skip : describe;
const describeWin32Bun = isWindows && spawnSync('bun', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0 ? describe : describe.skip;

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

describe('the required Bun version has one source', () => {
    test('package.json packageManager names the pinned Bun, and engines.bun asks for it', () => {
        expect(PINNED).toBeDefined();
        expect(packageJson.engines.bun).toBe(`>= ${PINNED}`);
    });

    test('the Windows launcher and installer read the version from package.json and not from a literal', () => {
        expect(startBatSource).toContain('packageManager');
        expect(prerequisitesPs1Source).toContain('packageManager');
        expect(startBatSource).not.toContain(PINNED);
        expect(prerequisitesPs1Source).not.toContain(PINNED);
    });

    test('the Windows installer passes that version to the Bun installer', () => {
        expect(prerequisitesPs1Source).toMatch(/install\.ps1[^\r\n]*\)\} -Version \$\w+/);
    });
});

describePosix('start.sh warns when the Bun it runs is older than the required one', () => {
    function createBunApp(name, packageManager = `bun@${PINNED}`) {
        const appDir = freshDir(name);
        fs.copyFileSync(startShPath, path.join(appDir, 'start.sh'));
        writeExecutable(path.join(appDir, 'scripts', 'install-prerequisites.sh'), '#!/usr/bin/env bash\necho prereq >> calls.log\n');
        fs.writeFileSync(path.join(appDir, 'scripts', 'dependency-state.js'), 'process.exit(0);\n');
        fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(appDir, 'src', 'server-init.js'), '');
        fs.writeFileSync(path.join(appDir, 'server.js'), 'import fs from "node:fs"; fs.appendFileSync("calls.log", "server\\n");\n');
        const manifest = { name: 'sillybunny', type: 'module', ...(packageManager ? { packageManager } : {}) };
        fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(manifest));
        return appDir;
    }

    /** A `bun` that reports `version` and runs every other command through Node.js. */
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
        for (const unset of ['SILLYBUNNY_USE_NODE', 'SILLYBUNNY_ANDROID_APP', 'TERMUX_VERSION']) {
            if (!(unset in extraEnv)) {
                delete env[unset];
            }
        }
        const result = spawnSync('bash', [path.join(appDir, 'start.sh'), '--skip-self-update'], { cwd: appDir, env, encoding: 'utf8' });
        const callsLog = path.join(appDir, 'calls.log');
        return {
            status: result.status,
            output: `${result.stdout}${result.stderr}`,
            calls: fs.existsSync(callsLog) ? fs.readFileSync(callsLog, 'utf8').trim().split('\n') : [],
        };
    }

    test.each(['1.4.4', '1.3.14', '1.0.0', '0.8.1', '1.4.4-canary.20261201', '1.4.4+abc123'])('Bun %s gets the warning, with both versions, and the server still starts', (found) => {
        const result = startIn(createBunApp('older'), found);
        expect(result.output).toContain(`[SillyBunny] Bun ${found} is older than the supported ${PINNED}. Update Bun with \`bun upgrade\`.`);
        expect(result.status).toBe(0);
        expect(result.calls).toEqual(['server']);
    });

    test.each([PINNED, '1.4.10', '1.5.0', '2.0.0', '10.0.0', `${PINNED}-canary.20261201`, `${PINNED}+abc123`])('Bun %s gets no warning', (found) => {
        const result = startIn(createBunApp('current'), found);
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.status).toBe(0);
        expect(result.calls).toEqual(['server']);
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
        expect(startIn(app, '9.1.1').output).toContain('[SillyBunny] Bun 9.1.1 is older than the supported 9.1.2.');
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

    /**
     * Runs the real script in a copy of the repository layout, with a PATH that has no Bun and a `curl` that
     * downloads nothing: it prints a stand-in for the script it was asked for, and that stand-in records its
     * arguments and creates the files that the real installer would.
     */
    function runInstaller({ termux = false, existingBunOriginal = false, packageManager = `bun@${PINNED}` } = {}) {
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
        const standIn = [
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
        const result = spawnSync(bash, [path.join(root, 'scripts', 'install-prerequisites.sh')], { cwd: root, env, encoding: 'utf8' });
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

    test('stops with a message when package.json names no Bun version', () => {
        const result = runInstaller({ packageManager: '' });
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
});

describeWin32Bun('Start.bat warns when the Bun it runs is older than the required one', () => {
    // Windows CI runs the Bun that package.json pins, so the required version is moved instead of the installed one.
    function startWith(packageManager) {
        const appDir = freshDir('win-bun');
        const startBat = fs.readFileSync(path.join(repoRoot, 'Start.bat'), 'utf8').replace(/\r\npause\r\n/, '\r\n');
        fs.writeFileSync(path.join(appDir, 'Start.bat'), startBat, 'utf8');
        fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(appDir, 'scripts', 'dependency-state.js'), 'process.exit(0);\n');
        fs.writeFileSync(path.join(appDir, 'src', 'server-init.js'), '');
        fs.writeFileSync(path.join(appDir, 'server.js'), '');
        fs.writeFileSync(path.join(appDir, 'package.json'), `{\r\n    "name": "sillybunny",\r\n    "type": "module",\r\n    "packageManager": "${packageManager}"\r\n}\r\n`);
        const result = spawnSync('cmd.exe', ['/d', '/c', 'call Start.bat'], {
            cwd: appDir,
            env: { ...process.env, SILLYBUNNY_USE_NODE: '', SILLYBUNNY_USE_BUN: '1', SILLYBUNNY_AUTO_UPDATE: '0' },
            encoding: 'utf8',
            windowsHide: true,
        });
        return { status: result.status, output: `${result.stdout}${result.stderr}` };
    }

    test('warns when package.json requires a newer Bun', () => {
        const result = startWith('bun@99.0.0');
        expect(result.output).toContain('is older than the supported 99.0.0.');
        expect(result.status).toBe(0);
    });

    test.each(['bun@0.1.0', 'bun@0.1.0+sha512.0f0f'])('stays quiet when package.json requires %s', (packageManager) => {
        const result = startWith(packageManager);
        expect(result.output).not.toMatch(OLDER_WARNING);
        expect(result.status).toBe(0);
    });
});
