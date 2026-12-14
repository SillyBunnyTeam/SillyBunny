import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { nativeTmpDir } from './util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bootstrapDir = path.join(repoRoot, 'scripts', 'bootstrap');
const installerPath = path.join(bootstrapDir, 'install.sh');
const powershellPath = path.join(bootstrapDir, 'Install-SillyBunny.ps1');
const installerSource = readFileSync(installerPath, 'utf8');
const powershellSource = readFileSync(powershellPath, 'utf8');
const cmdSource = readFileSync(path.join(bootstrapDir, 'Install-SillyBunny.cmd'), 'utf8');
const releaseWorkflow = readFileSync(path.join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
const smokeWorkflow = readFileSync(path.join(repoRoot, '.github', 'workflows', 'bootstrap-smoke.yml'), 'utf8');

const describePosix = process.platform === 'win32' ? describe.skip : describe;
const describeWin32 = process.platform === 'win32' ? describe : describe.skip;

describe('bootstrap installer sources', () => {
    test('install.sh runs only from main() on its last line', () => {
        const lines = installerSource.trimEnd().split('\n');
        expect(lines.at(-1)).toBe('main "$@"');
        expect(installerSource).toContain('set -euo pipefail');
    });

    test('install.sh clones the release branch as a blob-filtered Git checkout', () => {
        expect(installerSource).toContain('DEFAULT_REF=\'release\'');
        expect(installerSource).toContain('clone --filter=blob:none --branch "$ref" -- "$repo" "$install_dir"');
        expect(installerSource).toContain('bash "$install_dir/scripts/self-update.sh" --optional');
    });

    test('the Windows installer is UTF-8 without BOM so irm | iex parses CmdletBinding cleanly', () => {
        const rawBytes = readFileSync(powershellPath);
        expect(rawBytes.subarray(0, 3).equals(Buffer.from([0xEF, 0xBB, 0xBF]))).toBe(false);
        expect(powershellSource.startsWith('\uFEFF')).toBe(false);
    });

    test('the Windows installer pins portable Git by version and SHA-256', () => {
        expect(powershellSource).toContain('$minGitBaseUrl = \'https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.1\'');
        expect(powershellSource).toMatch(/'x64' = @\{ File = 'MinGit-2\.56\.0-64-bit\.zip'; Sha256 = '[0-9a-f]{64}' \}/);
        expect(powershellSource).toMatch(/'arm64' = @\{ File = 'MinGit-2\.56\.0-arm64\.zip'; Sha256 = '[0-9a-f]{64}' \}/);
        expect(powershellSource).toContain('Get-FileHash -LiteralPath $zip -Algorithm SHA256');
    });

    test('the Windows installer tries winget, then Chocolatey, then Scoop, then portable Git', () => {
        const winget = powershellSource.indexOf('Name = \'winget\'');
        const choco = powershellSource.indexOf('Name = \'choco\'');
        const scoop = powershellSource.indexOf('Name = \'scoop\'');
        const minGit = powershellSource.indexOf('Install-MinGit\n        if');
        expect(winget).toBeGreaterThan(-1);
        expect(choco).toBeGreaterThan(winget);
        expect(scoop).toBeGreaterThan(choco);
        expect(minGit).toBeGreaterThan(scoop);
    });

    test('the Windows installer never calls exit, so `irm | iex` keeps the user\'s window open', () => {
        expect(powershellSource).not.toMatch(/^\s*exit\b/m);
        expect(powershellSource.trimEnd().split('\n').at(-1)).toMatch(/^Install-SillyBunny /);
    });

    test('the Windows installer disables the wizard for all CLI options and invokes release asset seeding non-fatally', () => {
        for (const paramName of ['Dir', 'Ref', 'Repo', 'MigrateFrom', 'NoStart', 'Runtime']) {
            expect(powershellSource).toContain(`-not $PSBoundParameters.ContainsKey('${paramName}')`);
        }
        expect(powershellSource).toContain('if (-not $Runtime -and $wizResult.Runtime)');
        expect(powershellSource).toContain('function Invoke-ReleaseAssetSeed');
        expect(powershellSource).toContain('scripts\\seed-release-assets.js');
        expect(powershellSource).toContain('SILLYBUNNY_SKIP_RELEASE_ASSETS');
        expect(powershellSource).toContain('SILLYBUNNY_RELEASE_ASSET_BASE_URL');
        expect(powershellSource).toContain('dist\\.release-assets-none');
        const cloneAt = powershellSource.indexOf('Invoke-Git -c advice.detachedHead=false clone');
        const seedAt = powershellSource.indexOf('Invoke-ReleaseAssetSeed $Dir', cloneAt);
        const startAt = powershellSource.indexOf('Start-SillyBunny $Dir', seedAt);
        expect(cloneAt).toBeGreaterThan(-1);
        expect(seedAt).toBeGreaterThan(cloneAt);
        expect(startAt).toBeGreaterThan(seedAt);
    });

    test('install.sh validates relative dataRoot segments without unquoted expansion', () => {
        expect(installerSource).not.toMatch(/for\s+seg\s+in\s+\$data_root\b/);
        expect(installerSource).toContain('local rest="$data_root" seg has_real_segment=0');
    });

    test('the .cmd wrapper bypasses the execution policy for its own run and uses CRLF', () => {
        expect(cmdSource).toContain('powershell -NoProfile -ExecutionPolicy Bypass -File "%_installer%" %*');
        expect(cmdSource.split('\n').slice(0, -1).every(line => line.endsWith('\r'))).toBe(true);
    });

    test('release.yml ships every bootstrap script as a release asset', () => {
        expect(releaseWorkflow).toContain('if [ -d scripts/bootstrap ]; then');
        expect(releaseWorkflow).toContain('-name \'*.sh\' -o -name \'*.ps1\' -o -name \'*.cmd\'');
    });

    test('bootstrap-smoke runs on PRs to staging and release that touch the installer, a launcher or the startup path', () => {
        const pullRequest = parseYaml(smokeWorkflow).on.pull_request;
        expect(pullRequest.branches).toEqual(['staging', 'release']);
        expect(pullRequest.paths).toEqual(expect.arrayContaining([
            'scripts/bootstrap/**',
            'start.sh',
            'start-bun.sh',
            'start-node.sh',
            '*.bat',
            '*.cmd',
            '*.command',
            '*.ps1',
            'scripts/install-prerequisites.sh',
            'package-lock.json',
            'src/**',
            '.github/workflows/bootstrap-smoke.yml',
        ]));
        expect(smokeWorkflow).toContain('ubuntu-latest');
        expect(smokeWorkflow).toContain('macos-latest');
        expect(smokeWorkflow).toContain('windows-latest');
    });

    test('bootstrap-smoke runs on staging pushes that touch the same paths, guards fork pushes, keeps push runs uncancelled, and skips the Android jobs there', () => {
        const workflow = parseYaml(smokeWorkflow);
        const forkPushGuard = 'github.event_name != \'push\' || github.repository == \'SillyBunnyTeam/SillyBunny\'';
        expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
        expect(workflow.on.push.branches).toEqual(['staging']);
        expect(workflow.on.push.paths).toEqual(workflow.on.pull_request.paths);
        expect(workflow.concurrency).toEqual({
            group: '${{ github.workflow }}-${{ github.event.pull_request.number || format(\'{0}-{1}\', github.event_name, github.ref) }}',
            'cancel-in-progress': '${{ github.event_name == \'pull_request\' }}',
        });
        expect(workflow.jobs['android-changes'].if).toBe('github.event_name != \'push\'');
        expect(workflow.jobs.android.needs).toBe('android-changes');
        expect(workflow.jobs.android.if).toBe('needs.android-changes.outputs.run == \'true\'');
        expect(workflow.jobs.posix.if).toBe(forkPushGuard);
        expect(workflow.jobs.windows.if).toBe(forkPushGuard);
    });

    test('bootstrap-smoke covers Linux arm64, where the launcher switches to Node.js on its own', () => {
        const matrix = parseYaml(smokeWorkflow).jobs.posix.strategy.matrix.include;
        const armLegs = matrix.filter(entry => entry.os === 'ubuntu-24.04-arm');
        expect(armLegs).toHaveLength(1);
        expect(armLegs[0].expect).toBe('node');
    });

    test('bootstrap-smoke waits between Windows readiness probes whatever the response was', () => {
        const windowsJob = parseYaml(smokeWorkflow).jobs.windows;
        const probeSteps = windowsJob.steps.filter(step => (step.run ?? '').includes('Invoke-WebRequest') && (step.run ?? '').includes('$ready'));
        expect(probeSteps.length).toBeGreaterThan(0);
        for (const step of probeSteps) {
            expect(step.run).not.toMatch(/catch\s*\{\s*Start-Sleep/);
            expect(step.run).toMatch(/catch \{\}\s*\n(?:\s*#.*\n)?\s*Start-Sleep/);
        }
    });
});

describePosix('install.sh against a fixture repository', () => {
    let workDir;
    let fixtureRepo;
    let homeDir;

    const gitEnv = {
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
    };

    function git(cwd, ...args) {
        const result = spawnSync('git', args, { cwd, env: { ...process.env, ...gitEnv }, encoding: 'utf8' });
        if (result.status !== 0) {
            throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
        }
        return result.stdout.trim();
    }

    function writeFile(filePath, content) {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, content);
    }

    function runInstaller(args, extraEnv = {}) {
        const env = { ...process.env, ...gitEnv, HOME: homeDir, ...extraEnv };
        delete env.TERMUX_VERSION;
        delete env.PREFIX;
        Object.assign(env, extraEnv);
        const result = spawnSync('bash', [installerPath, '--repo', fixtureRepo, ...args], {
            cwd: workDir,
            env,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { status: result.status, output: `${result.stdout}${result.stderr}` };
    }

    function makeOldInstall(name, configYaml) {
        const oldDir = path.join(workDir, name);
        writeFile(path.join(oldDir, 'package.json'), '{\n    "name": "sillybunny",\n    "version": "1.8.1"\n}\n');
        writeFile(path.join(oldDir, 'config.yaml'), configYaml);
        writeFile(path.join(oldDir, 'data', 'default-user', 'chats', 'Seraphina', 'chat.jsonl'), '{"mes":"hi"}\n');
        writeFile(path.join(oldDir, 'plugins', 'my-plugin', 'index.js'), 'user plugin\n');
        writeFile(path.join(oldDir, 'plugins', 'package.json'), 'old tracked copy\n');
        writeFile(path.join(oldDir, 'public', 'scripts', 'extensions', 'third-party', 'Bundled', 'index.js'), 'old bundled\n');
        writeFile(path.join(oldDir, 'public', 'scripts', 'extensions', 'third-party', 'Mine', 'index.js'), 'user extension\n');
        writeFile(path.join(oldDir, 'secrets.json'), '{"api_key_openai":"placeholder"}\n');
        return oldDir;
    }

    function snapshot(dir) {
        const result = spawnSync('bash', ['-c', 'find . -type f -exec cksum {} + | sort'], { cwd: dir, encoding: 'utf8' });
        return result.stdout;
    }

    beforeAll(() => {
        workDir = mkdtempSync(path.join(tmpdir(), 'sb-bootstrap-'));
        homeDir = path.join(workDir, 'home');
        fixtureRepo = path.join(workDir, 'fixture');
        mkdirSync(homeDir);

        writeFile(path.join(fixtureRepo, 'package.json'), '{\n    "name": "sillybunny"\n}\n');
        writeFile(path.join(fixtureRepo, 'data', '.gitkeep'), '');
        writeFile(path.join(fixtureRepo, 'plugins', 'package.json'), 'tracked\n');
        writeFile(path.join(fixtureRepo, 'public', 'scripts', 'extensions', 'third-party', 'Bundled', 'index.js'), 'new bundled\n');
        writeFile(path.join(fixtureRepo, 'scripts', 'self-update.sh'), 'echo "SELF-UPDATE $*"\n');
        writeFile(path.join(fixtureRepo, 'scripts', 'install-prerequisites.sh'), 'echo "PREREQUISITES $*"\n[ -z "$FAKE_PREREQUISITES_FAIL" ]\n');
        writeFile(path.join(fixtureRepo, 'start.sh'), 'echo "STARTED in $PWD"\n');
        git(workDir, 'init', '--quiet', '--initial-branch=release', fixtureRepo);
        git(fixtureRepo, 'add', '-A');
        git(fixtureRepo, 'commit', '--quiet', '-m', 'fixture');
        git(fixtureRepo, 'tag', 'v9.9.9');
    });

    afterAll(() => {
        rmSync(workDir, { recursive: true, force: true });
    });

    test('a fresh install clones release into ~/SillyBunny and tracks origin/release', () => {
        const { status, output } = runInstaller(['--no-start']);
        expect(status).toBe(0);
        const target = path.join(homeDir, 'SillyBunny');
        expect(existsSync(path.join(target, '.git'))).toBe(true);
        expect(git(target, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/release');
        expect(output).toContain(`bash "${target}/start.sh"`);
    });

    test('rerunning on an existing install updates it and never re-clones', () => {
        const target = path.join(homeDir, 'SillyBunny');
        const head = git(target, 'rev-parse', 'HEAD');
        writeFile(path.join(target, 'data', 'default-user', 'marker.txt'), 'kept\n');
        const { status, output } = runInstaller(['--no-start', '--ref', 'v9.9.9']);
        expect(status).toBe(0);
        expect(output).toContain('SELF-UPDATE --optional');
        expect(output).toContain('--ref is ignored for an existing install.');
        expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
        expect(readFileSync(path.join(target, 'data', 'default-user', 'marker.txt'), 'utf8')).toBe('kept\n');
    });

    test('--ref installs a pinned tag and says updates are off', () => {
        const target = path.join(workDir, 'pinned');
        const { status, output } = runInstaller(['--dir', target, '--ref', 'v9.9.9', '--no-start']);
        expect(status).toBe(0);
        expect(output).toContain('Installed tag v9.9.9. Automatic updates are off for a pinned tag.');
        expect(git(target, 'describe', '--tags')).toBe('v9.9.9');
    });

    test('without --no-start it hands off to the clone\'s start.sh', () => {
        const target = path.join(workDir, 'started');
        const { status, output } = runInstaller(['--dir', target]);
        expect(status).toBe(0);
        expect(output).toContain(`STARTED in ${target}`);
    });

    test('--migrate-from copies user data into a fresh clone and leaves the old folder untouched', () => {
        const oldDir = makeOldInstall('old-zip', 'dataRoot: "./data" # comment\nport: 4444\n');
        const before = snapshot(oldDir);
        const target = path.join(workDir, 'migrated');

        const { status, output } = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start']);
        expect(status).toBe(0);
        expect(snapshot(oldDir)).toBe(before);

        expect(readFileSync(path.join(target, 'data', 'default-user', 'chats', 'Seraphina', 'chat.jsonl'), 'utf8')).toBe('{"mes":"hi"}\n');
        expect(readFileSync(path.join(target, 'config.yaml'), 'utf8')).toContain('port: 4444');
        expect(readFileSync(path.join(target, 'secrets.json'), 'utf8')).toContain('placeholder');
        expect(readFileSync(path.join(target, 'plugins', 'my-plugin', 'index.js'), 'utf8')).toBe('user plugin\n');
        expect(readFileSync(path.join(target, 'public', 'scripts', 'extensions', 'third-party', 'Mine', 'index.js'), 'utf8')).toBe('user extension\n');

        // Tracked files keep the freshly installed version.
        expect(readFileSync(path.join(target, 'plugins', 'package.json'), 'utf8')).toBe('tracked\n');
        expect(readFileSync(path.join(target, 'public', 'scripts', 'extensions', 'third-party', 'Bundled', 'index.js'), 'utf8')).toBe('new bundled\n');
        expect(git(target, 'status', '--porcelain', '--', 'plugins/package.json', 'public/scripts/extensions/third-party/Bundled')).toBe('');

        expect(output).toContain('plugins/my-plugin');
        expect(output).not.toContain('plugins/package.json');
    });

    test('--migrate-from follows a custom relative dataRoot', () => {
        const oldDir = makeOldInstall('old-custom-root', 'dataRoot: ./userdata\n');
        writeFile(path.join(oldDir, 'userdata', 'default-user', 'settings.json'), '{}\n');
        const target = path.join(workDir, 'migrated-custom');

        const { status } = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start']);
        expect(status).toBe(0);
        expect(existsSync(path.join(target, 'userdata', 'default-user', 'settings.json'))).toBe(true);
    });

    test('--migrate-from refuses a relative dataRoot outside the old folder before cloning', () => {
        const oldDir = makeOldInstall('old-outside-root', 'dataRoot: ../shared\n');
        const target = path.join(workDir, 'migrated-outside');

        const { status, output } = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start']);
        expect(status).not.toBe(0);
        expect(output).toContain('dataRoot outside its folder');
        expect(existsSync(target)).toBe(false);
    });

    test('--migrate-from keeps spaces and glob characters literal when validating relative dataRoot', () => {
        const spacedDir = makeOldInstall('old-spaced-root', 'dataRoot: "./my data"\n');
        writeFile(path.join(spacedDir, 'my data', 'default-user', 'settings.json'), '{"spaced":true}\n');
        const spacedTarget = path.join(workDir, 'migrated-spaced');

        const spacedResult = runInstaller(['--dir', spacedTarget, '--migrate-from', spacedDir, '--no-start']);
        expect(spacedResult.status).toBe(0);
        expect(existsSync(path.join(spacedTarget, 'my data', 'default-user', 'settings.json'))).toBe(true);

        const globTraversalDir = makeOldInstall('old-glob-traversal', 'dataRoot: "./*/.."\n');
        const globTarget = path.join(workDir, 'migrated-glob-traversal');
        const globResult = runInstaller(['--dir', globTarget, '--migrate-from', globTraversalDir, '--no-start']);
        expect(globResult.status).not.toBe(0);
        expect(globResult.output).toContain('dataRoot outside its folder');
        expect(existsSync(globTarget)).toBe(false);
    });

    test('an old ZIP install at the target is refused with the migration command', () => {
        const oldDir = makeOldInstall('old-at-target', 'dataRoot: ./data\n');
        const before = snapshot(oldDir);

        const { status, output } = runInstaller(['--dir', oldDir, '--no-start']);
        expect(status).not.toBe(0);
        expect(output).toContain(`--migrate-from "${oldDir}"`);
        expect(snapshot(oldDir)).toBe(before);
    });

    test('a non-empty unrelated folder is refused', () => {
        const target = path.join(workDir, 'not-empty');
        writeFile(path.join(target, 'notes.txt'), 'mine\n');
        const { status, output } = runInstaller(['--dir', target, '--no-start']);
        expect(status).not.toBe(0);
        expect(output).toContain('exists and isn\'t empty');
    });

    test('the folder holding the installer is refused with a subfolder suggestion', () => {
        const target = path.join(workDir, 'downloads');
        const copiedInstaller = path.join(target, 'install.sh');
        writeFile(copiedInstaller, installerSource);
        const result = spawnSync('bash', [copiedInstaller, '--repo', fixtureRepo, '--dir', target, '--no-start'], {
            cwd: workDir,
            env: { ...process.env, ...gitEnv, HOME: homeDir },
            encoding: 'utf8',
        });
        expect(result.status).not.toBe(0);
        const resolved = realpathSync(target);
        expect(`${result.stdout}${result.stderr}`).toContain(`${resolved} holds this installer (install.sh), and the install needs an empty folder. Install into a subfolder instead: --dir "${resolved}/SillyBunny"`);
        expect(existsSync(path.join(target, '.git'))).toBe(false);
    });

    test('Termux refuses Android shared storage', () => {
        const { status, output } = runInstaller(['--dir', '/sdcard/SillyBunny', '--no-start'], { TERMUX_VERSION: '0.118.0' });
        expect(status).not.toBe(0);
        expect(output).toContain('Android shared storage');
    });

    test('macOS installs Node.js through the clone\'s prerequisites unless Bun is forced', () => {
        // Pretend to be a Mac. The fixture clone's prerequisites script records its arguments.
        const fakeBin = path.join(workDir, 'fake-mac-bin');
        writeFile(path.join(fakeBin, 'uname'), '#!/bin/sh\n[ "$1" = "-s" ] && echo Darwin || echo arm64\n');
        spawnSync('chmod', ['+x', path.join(fakeBin, 'uname')]);
        const macEnv = { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` };

        const target = path.join(workDir, 'mac-node');
        const { status, output } = runInstaller(['--dir', target, '--no-start'], macEnv);
        expect(status).toBe(0);
        expect(output).toContain('PREREQUISITES --require-node-runtime --skip-bun');

        const forcedBun = runInstaller(['--dir', path.join(workDir, 'mac-bun'), '--use-bun', '--no-start'], macEnv);
        expect(forcedBun.status).toBe(0);
        expect(forcedBun.output).not.toContain('PREREQUISITES');

        const linux = runInstaller(['--dir', path.join(workDir, 'not-mac'), '--no-start']);
        expect(linux.status).toBe(0);
        expect(linux.output).not.toContain('PREREQUISITES');
    });

    test('on macOS a clone that cannot install Node.js still completes the install and migration', () => {
        // An older ref, such as a pinned tag, whose prerequisites script exits 1 on macOS.
        const fakeBin = path.join(workDir, 'fake-mac-bin-no-node');
        writeFile(path.join(fakeBin, 'uname'), '#!/bin/sh\n[ "$1" = "-s" ] && echo Darwin || echo arm64\n');
        spawnSync('chmod', ['+x', path.join(fakeBin, 'uname')]);
        const macEnv = { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, FAKE_PREREQUISITES_FAIL: '1' };
        const oldDir = makeOldInstall('old-mac-no-node', 'dataRoot: ./data\n');
        const target = path.join(workDir, 'mac-no-node');

        const { status, output } = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start'], macEnv);
        expect(status).toBe(0);
        expect(output).toContain('Node.js was not installed automatically');
        expect(output).toContain(`bash "${target}/start.sh"`);
        expect(existsSync(path.join(target, 'data', 'default-user', 'chats', 'Seraphina', 'chat.jsonl'))).toBe(true);

        const rerun = runInstaller(['--dir', target, '--no-start'], macEnv);
        expect(rerun.status).toBe(0);
        expect(rerun.output).toContain('already installed');
    });

    test('unknown options and missing values fail with usage', () => {
        expect(runInstaller(['--bogus']).output).toContain('Unknown option: --bogus');
        expect(runInstaller(['--ref']).output).toContain('--ref needs a value.');
        expect(runInstaller(['--dir', '--no-start']).output).toContain('--dir needs a value.');
    });
});

describeWin32('Install-SillyBunny.ps1 against a fixture repository (Windows)', () => {
    let workDir;
    let fixtureRepo;
    let gitEnv;

    function git(cwd, ...args) {
        const result = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
        if (result.status !== 0) {
            throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
        }
        return result.stdout.trim();
    }

    function writeFile(filePath, content) {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, content);
    }

    function runPsInstaller(args, extraEnv = {}) {
        const env = { ...gitEnv };
        delete env.SILLYBUNNY_RELEASE_ASSET_BASE_URL;
        delete env.SILLYBUNNY_SKIP_RELEASE_ASSETS;
        delete env.SILLYBUNNY_USE_BUN;
        delete env.SILLYBUNNY_USE_NODE;
        Object.assign(env, extraEnv);
        const result = spawnSync('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            powershellPath,
            ...args,
        ], {
            cwd: workDir,
            env,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 60000,
        });
        return { status: result.status, output: `${result.stdout}${result.stderr}` };
    }

    beforeAll(() => {
        workDir = mkdtempSync(path.join(nativeTmpDir(), 'sb-win-bootstrap-'));
        const gitConfig = path.join(workDir, 'gitconfig');
        writeFileSync(gitConfig, '');
        gitEnv = { ...process.env };
        for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
            delete gitEnv[key];
        }
        Object.assign(gitEnv, {
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: gitConfig,
            GIT_AUTHOR_NAME: 'test',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'test',
            GIT_COMMITTER_EMAIL: 'test@example.com',
        });

        fixtureRepo = path.join(workDir, 'fixture');
        const fakeSeeder = [
            'import fs from "node:fs";',
            'const logPath = process.env.TEST_SEED_LOG;',
            'if (logPath) fs.appendFileSync(logPath, JSON.stringify(process.argv.slice(2)) + "\\n");',
            'if (process.env.TEST_SEED_FAIL === "1") process.exit(23);',
        ].join('\n');

        writeFile(path.join(fixtureRepo, 'package.json'), '{\n    "name": "sillybunny",\n    "version": "2.4.0",\n    "type": "module"\n}\n');
        writeFile(path.join(fixtureRepo, 'scripts', 'seed-release-assets.js'), `${fakeSeeder}\n`);
        writeFile(path.join(fixtureRepo, 'Start.bat'), [
            '@echo off',
            'if defined TEST_START_LOG (',
            '  >>"%TEST_START_LOG%" echo USE_BUN=%SILLYBUNNY_USE_BUN%;USE_NODE=%SILLYBUNNY_USE_NODE%',
            ')',
            'exit /b 0',
        ].join('\r\n') + '\r\n');
        git(workDir, 'init', '--quiet', '--initial-branch=release', fixtureRepo);
        git(fixtureRepo, 'add', '-A');
        git(fixtureRepo, 'commit', '--quiet', '-m', 'release 2.4.0');
        git(fixtureRepo, 'tag', 'v2.4.0');
        git(fixtureRepo, 'checkout', '--quiet', '-b', 'staging');
        writeFile(path.join(fixtureRepo, 'package.json'), '{\n    "name": "sillybunny",\n    "version": "2.5.0-dev",\n    "type": "module"\n}\n');
        git(fixtureRepo, 'commit', '--quiet', '-am', 'staging dev');
        git(fixtureRepo, 'checkout', '--quiet', 'release');
    });

    afterAll(() => {
        if (workDir) {
            rmSync(workDir, { recursive: true, force: true });
        }
    });

    test('passing -Runtime and -Repo without -Dir or -NoStart skips the wizard and preserves -Runtime', () => {
        const fakeHome = path.join(workDir, 'home-runtime');
        const startLog = path.join(workDir, 'start-runtime.log');
        mkdirSync(fakeHome, { recursive: true });

        const { status, output } = runPsInstaller(['-Repo', fixtureRepo, '-Runtime', 'node'], {
            USERPROFILE: fakeHome,
            TEST_START_LOG: startLog,
        });

        expect(status).toBe(0);
        expect(output).not.toContain('[SillyBunny] Setup');
        expect(existsSync(path.join(fakeHome, 'SillyBunny', '.git'))).toBe(true);
        expect(readFileSync(startLog, 'utf8').trim()).toBe('USE_BUN=;USE_NODE=1');
    });

    test('Invoke-ReleaseAssetSeed seeds release and pinned tags non-fatally while skipping custom repos, staging, and opt-out', () => {
        const logFile = path.join(workDir, 'win-seed.log');
        const readLog = () => (existsSync(logFile)
            ? readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
            : []);
        const resetLog = () => rmSync(logFile, { force: true });

        resetLog();
        const customDir = path.join(workDir, 'win-seed-custom');
        expect(runPsInstaller(['-Repo', fixtureRepo, '-Dir', customDir, '-Ref', 'release', '-NoStart'], {
            TEST_SEED_LOG: logFile,
        }).status).toBe(0);
        expect(readLog()).toEqual([]);

        resetLog();
        const releaseDir = path.join(workDir, 'win-seed-release');
        expect(runPsInstaller(['-Repo', fixtureRepo, '-Dir', releaseDir, '-Ref', 'release', '-NoStart'], {
            SILLYBUNNY_RELEASE_ASSET_BASE_URL: 'http://127.0.0.1:1/releases',
            TEST_SEED_LOG: logFile,
        }).status).toBe(0);
        expect(readLog()).toEqual([['--optional', '--repo', releaseDir, '--tag', 'v2.4.0']]);

        resetLog();
        const tagDir = path.join(workDir, 'win-seed-tag');
        expect(runPsInstaller(['-Repo', fixtureRepo, '-Dir', tagDir, '-Ref', 'v2.4.0', '-NoStart'], {
            SILLYBUNNY_RELEASE_ASSET_BASE_URL: 'http://127.0.0.1:1/releases',
            TEST_SEED_LOG: logFile,
        }).status).toBe(0);
        expect(readLog()).toEqual([['--optional', '--repo', tagDir, '--tag', 'v2.4.0']]);

        resetLog();
        const stagingDir = path.join(workDir, 'win-seed-staging');
        expect(runPsInstaller(['-Repo', fixtureRepo, '-Dir', stagingDir, '-Ref', 'staging', '-NoStart'], {
            SILLYBUNNY_RELEASE_ASSET_BASE_URL: 'http://127.0.0.1:1/releases',
            TEST_SEED_LOG: logFile,
        }).status).toBe(0);
        expect(readLog()).toEqual([]);

        resetLog();
        const skipDir = path.join(workDir, 'win-seed-skip');
        expect(runPsInstaller(['-Repo', fixtureRepo, '-Dir', skipDir, '-Ref', 'release', '-NoStart'], {
            SILLYBUNNY_RELEASE_ASSET_BASE_URL: 'http://127.0.0.1:1/releases',
            SILLYBUNNY_SKIP_RELEASE_ASSETS: '1',
            TEST_SEED_LOG: logFile,
        }).status).toBe(0);
        expect(readLog()).toEqual([]);

        resetLog();
        const failDir = path.join(workDir, 'win-seed-fail');
        expect(runPsInstaller(['-Repo', fixtureRepo, '-Dir', failDir, '-Ref', 'release', '-NoStart'], {
            SILLYBUNNY_RELEASE_ASSET_BASE_URL: 'http://127.0.0.1:1/releases',
            TEST_SEED_LOG: logFile,
            TEST_SEED_FAIL: '1',
        }).status).toBe(0);
        expect(readLog()).toEqual([['--optional', '--repo', failDir, '--tag', 'v2.4.0']]);
    });

    test('Install-SillyBunny.ps1 parses via ScriptBlock::Create as used by irm | iex', () => {
        const result = spawnSync(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                '[void][scriptblock]::Create([System.IO.File]::ReadAllText($env:SB_PS_PATH, [System.Text.UTF8Encoding]::new($false)))',
            ],
            {
                encoding: 'utf8',
                windowsHide: true,
                env: { ...process.env, SB_PS_PATH: powershellPath },
            },
        );
        expect(result.status).toBe(0);
    });
});
