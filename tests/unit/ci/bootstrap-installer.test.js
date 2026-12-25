import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { isolatedGitEnv } from '../../support/util/isolated-git-env.js';
import { nativeTmpDir } from '../../support/util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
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

/**
 * The PowerShell that runs the Windows installer here: Windows PowerShell on Windows, `pwsh` elsewhere when it is
 * installed. Without one, the PowerShell tests of the migration are skipped.
 * @returns {string|null}
 */
function findPowerShell() {
    const candidates = process.platform === 'win32' ? ['powershell.exe'] : ['pwsh'];
    for (const candidate of candidates) {
        const probe = spawnSync(candidate, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { stdio: 'ignore', env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } });
        if (probe.status === 0) {
            return candidate;
        }
    }
    return null;
}

const powerShell = findPowerShell();
const describePowerShell = powerShell ? describe : describe.skip;

// Root can write to a read-only file, so the read-only config cases run only on Windows or for a user who is not root.
const describeReadOnlyConfig = process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() !== 0) ? describe : describe.skip;

/** What the fixture repositories ignore, as the real repository ignores the user's files that a migration copies. */
const FIXTURE_GITIGNORE = [
    '/config.yaml',
    '/data',
    'secrets.json',
    '/certs',
    '/plugins/*',
    '!/plugins/package.json',
    'public/scripts/extensions/third-party/*',
    '!public/scripts/extensions/third-party/Bundled',
    '',
].join('\n');

/** @param {string[]} originLines The lines of `cors.origin` and its entries. @param {string} [eol] */
const configWithCors = (originLines, eol = '\n') => [
    'dataRoot: ./data',
    '# a comment of the user',
    'cors:',
    '  # Enable or disable CORS middleware',
    '  enabled: true',
    ...originLines,
    '  # Allowed methods',
    '  methods:',
    '    - "OPTIONS"',
    'port: 4444',
    '',
].join(eol);

/**
 * Old configs and what the migration must leave of them. `after` is null when the file must stay byte for byte as it is.
 * The first two shapes are the ones that every old default used: the default file of the tags and the file that the old
 * server wrote.
 * @type {{name: string, before: string, after: string|null}[]}
 */
const corsCases = [
    {
        name: 'the old default, as in the default config of every old tag',
        before: configWithCors(['  # Allowed origins. Use "null" to match the default browser file origin.', '  origin:', '    - "null"']),
        after: configWithCors(['  # Allowed origins. Use "null" to match the default browser file origin.', '  origin: []']),
    },
    {
        name: 'the old default, as the old server wrote it into config.yaml',
        before: 'dataRoot: ./data\ncors:\n  enabled: true\n  origin:\n    - "null"\n  methods:\n    - OPTIONS\n  allowedHeaders: []\n',
        after: 'dataRoot: ./data\ncors:\n  enabled: true\n  origin: []\n  methods:\n    - OPTIONS\n  allowedHeaders: []\n',
    },
    {
        name: 'the old default with CRLF line endings',
        before: configWithCors(['  origin:', '    - "null"'], '\r\n'),
        after: configWithCors(['  origin: []'], '\r\n'),
    },
    {
        name: 'the old default at the end of a file with no final newline',
        before: 'cors:\n  enabled: true\n  origin:\n    - "null"',
        after: 'cors:\n  enabled: true\n  origin: []',
    },
    {
        name: 'the old default with the entry at the indent of the key, and non-ASCII text elsewhere',
        before: '# café ☕\ncors:\n  origin:\n  - "null"\n  methods: []\n',
        after: '# café ☕\ncors:\n  origin: []\n  methods: []\n',
    },
    {
        name: 'the old default after a UTF-8 byte order mark',
        before: `\uFEFF${configWithCors(['  origin:', '    - "null"'])}`,
        after: `\uFEFF${configWithCors(['  origin: []'])}`,
    },
    {
        name: 'the old default after a byte order mark, with non-ASCII text in a comment and in a value',
        before: `\uFEFF# café ☕ 数据\n${configWithCors(['  origin:', '    - "null"'])}note: "José 数据"\n`,
        after: `\uFEFF# café ☕ 数据\n${configWithCors(['  origin: []'])}note: "José 数据"\n`,
    },
    { name: 'a custom origin', before: configWithCors(['  origin:', '    - "https://app.example.com"']), after: null },
    { name: 'a wildcard origin', before: configWithCors(['  origin: "*"']), after: null },
    { name: 'an origin that is already empty', before: configWithCors(['  origin: []']), after: null },
    { name: '"null" next to another origin', before: configWithCors(['  origin:', '    - "null"', '    - "https://app.example.com"']), after: null },
    { name: '"null" after another origin', before: configWithCors(['  origin:', '    - "https://app.example.com"', '    - "null"']), after: null },
    { name: '"null" as a flow list', before: configWithCors(['  origin: ["null"]']), after: null },
    { name: 'a single-quoted "null"', before: configWithCors(['  origin:', '    - \'null\'']), after: null },
    { name: 'a YAML null, which is not the string "null"', before: configWithCors(['  origin:', '    - null']), after: null },
    { name: 'a comment on the entry', before: configWithCors(['  origin:', '    - "null" # the user keeps this']), after: null },
    { name: 'a comment between the key and the entry', before: configWithCors(['  origin:', '    # the user keeps this', '    - "null"']), after: null },
    { name: 'an origin key that is not a child of cors', before: 'proxy:\n  origin:\n    - "null"\ncors:\n  enabled: true\n', after: null },
    { name: 'an origin key nested deeper in cors', before: 'cors:\n  enabled: true\n  other:\n    origin:\n      - "null"\n', after: null },
    { name: 'a config with no cors section', before: 'dataRoot: ./data\nport: 4444\n', after: null },
];

/**
 * Data roots of an old config and the line that the migration adds to `.git/info/exclude`. `line` is null when it adds
 * nothing. Each line is anchored at the root of the new install and matches only a directory.
 * @type {{name: string, value: string, line: string|null}[]}
 */
const excludeCases = [
    { name: 'a relative folder', value: './mydata', line: '/mydata/' },
    { name: 'a relative folder without ./ and with a trailing slash', value: 'mydata/', line: '/mydata/' },
    { name: 'a folder with a space, quoted', value: '"./my data"', line: '/my data/' },
    { name: 'a nested folder', value: './users/data', line: '/users/data/' },
    { name: 'a folder with characters that a pattern reads as a wildcard', value: './my[1]data*', line: '/my\\[1\\]data\\*/' },
    { name: 'Windows separators', value: '.\\my data\\inner', line: '/my data/inner/' },
    { name: 'the default folder, which .gitignore already covers', value: './data', line: null },
    { name: 'the default folder without ./', value: 'data', line: null },
    { name: 'a folder inside the default folder', value: './data/accounts', line: null },
];

/**
 * dataRoot values that the installers must read as the server's YAML parser does. `folder` holds the data in the old
 * install, and `line` is the line that the migration adds to `.git/info/exclude`, or null when it adds nothing.
 * @type {{name: string, config: string, folder: string, line: string|null}[]}
 */
const dataRootParseCases = [
    { name: 'a value that is only a comment, which YAML reads as empty', config: 'dataRoot: # nothing\n', folder: 'data', line: null },
    { name: 'a # inside the folder name', config: 'dataRoot: ./my#data\n', folder: 'my#data', line: '/my#data/' },
    { name: 'a folder name that starts with #', config: 'dataRoot: ./#data\n', folder: '#data', line: '/#data/' },
    { name: 'a comment after the folder name', config: 'dataRoot: ./mydata # the user keeps this\n', folder: 'mydata', line: '/mydata/' },
    { name: 'a byte order mark before dataRoot on the first line', config: '\uFEFFdataRoot: ./mydata\n', folder: 'mydata', line: '/mydata/' },
    { name: 'a non-ASCII folder name, written as UTF-8', config: 'dataRoot: ./données\n', folder: 'données', line: '/données/' },
];

/** The one line that the installer prints when it changes `cors.origin`. */
const CORS_LOG_LINE = /^\[SillyBunny\] .*cors\.origin.*\["null"\].*\[\]/;

/** @param {string} excludeFile @returns {string[]} The lines of an exclude file that are not comments or blank. */
function patternsOf(excludeFile) {
    return readFileSync(excludeFile, 'utf8').split(/\r?\n/).filter(line => line && !line.startsWith('#'));
}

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

    test('release.yml ships every bootstrap script as a release asset, the shell installer as Install-SillyBunny.sh', () => {
        expect(releaseWorkflow).toContain('if [ -d scripts/bootstrap ]; then');
        expect(releaseWorkflow).toContain('-name \'*.ps1\' -o -name \'*.cmd\'');
        expect(releaseWorkflow).toContain('cp scripts/bootstrap/install.sh "$out/Install-SillyBunny.sh"');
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

    function git(cwd, ...args) {
        const result = spawnSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8' });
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
        const env = isolatedGitEnv({ HOME: homeDir, ...extraEnv });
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
        writeFile(path.join(fixtureRepo, '.gitignore'), FIXTURE_GITIGNORE);
        writeFile(path.join(fixtureRepo, 'data', '.gitkeep'), '');
        writeFile(path.join(fixtureRepo, 'plugins', 'package.json'), 'tracked\n');
        writeFile(path.join(fixtureRepo, 'public', 'scripts', 'extensions', 'third-party', 'Bundled', 'index.js'), 'new bundled\n');
        writeFile(path.join(fixtureRepo, 'scripts', 'self-update.sh'), 'echo "SELF-UPDATE $*"\n');
        writeFile(path.join(fixtureRepo, 'scripts', 'install-prerequisites.sh'), 'echo "PREREQUISITES $*"\n[ -z "$FAKE_PREREQUISITES_FAIL" ]\n');
        writeFile(path.join(fixtureRepo, 'start.sh'), 'echo "STARTED in $PWD"\n');
        git(workDir, 'init', '--quiet', '--initial-branch=release', fixtureRepo);
        git(fixtureRepo, 'add', '-A');
        git(fixtureRepo, 'add', '-f', 'data/.gitkeep');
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
            env: isolatedGitEnv({ HOME: homeDir }),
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

    describe('--migrate-from, config.yaml cors.origin', () => {
        let runs = 0;

        function migrateConfig(configYaml, { readOnly = false } = {}) {
            runs += 1;
            const oldDir = makeOldInstall(`old-cors-${runs}`, configYaml);
            if (readOnly) {
                chmodSync(path.join(oldDir, 'config.yaml'), 0o444);
            }
            const target = path.join(workDir, `migrated-cors-${runs}`);
            const result = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start']);
            return { ...result, oldDir, target, config: readFileSync(path.join(target, 'config.yaml')) };
        }

        test.each(corsCases)('$name', ({ before, after }) => {
            const { status, output, config, oldDir } = migrateConfig(before);
            expect(status).toBe(0);
            expect(config).toEqual(Buffer.from(after ?? before));
            expect(readFileSync(path.join(oldDir, 'config.yaml'))).toEqual(Buffer.from(before));
            const lines = output.split('\n').filter(line => line.includes('cors.origin'));
            expect(lines.map(line => CORS_LOG_LINE.test(line))).toEqual(after === null ? [] : [true]);
        });

        describeReadOnlyConfig('a read-only config.yaml', () => {
            test('keeps the old default, and the migration goes on', () => {
                const { before } = corsCases[0];
                const { status, output, config, target } = migrateConfig(before, { readOnly: true });
                expect(status).toBe(0);
                expect(config).toEqual(Buffer.from(before));
                expect(existsSync(path.join(target, 'data', 'default-user', 'chats', 'Seraphina', 'chat.jsonl'))).toBe(true);
                expect(readdirSync(target).filter(name => name.startsWith('config.yaml.'))).toEqual([]);
                expect(output).not.toContain('cors.origin');
            });
        });
    });

    describe('--migrate-from, a data root inside the new install', () => {
        let runs = 0;

        function migrateDataRoot(value, { createFolder = true, extraEnv = {} } = {}) {
            runs += 1;
            const oldDir = makeOldInstall(`old-exclude-${runs}`, `dataRoot: ${value}\n`);
            const folder = value.replace(/^"|"$/g, '').replace(/^\.\//, '').replace(/\/$/, '');
            if (createFolder) {
                writeFile(path.join(oldDir, folder, 'default-user', 'settings.json'), '{}\n');
            }
            const target = path.join(workDir, `migrated-exclude-${runs}`);
            const result = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start'], extraEnv);
            return { ...result, target, folder, exclude: path.join(target, '.git', 'info', 'exclude') };
        }

        test.each(excludeCases.filter(({ value }) => !value.includes('\\')))('$name', ({ value, line }) => {
            const { status, target, folder, exclude } = migrateDataRoot(value);
            expect(status).toBe(0);
            expect(existsSync(path.join(target, folder, 'default-user', 'settings.json'))).toBe(true);
            expect(patternsOf(exclude)).toEqual(line === null ? [] : [line]);
            expect(git(target, 'status', '--porcelain')).toBe('');
        });

        test.each(dataRootParseCases)('$name: the data is copied and the tree stays clean', ({ config, folder, line }) => {
            runs += 1;
            const oldDir = makeOldInstall(`old-parse-${runs}`, config);
            writeFile(path.join(oldDir, folder, 'default-user', 'settings.json'), '{}\n');
            const target = path.join(workDir, `migrated-parse-${runs}`);
            const { status } = runInstaller(['--dir', target, '--migrate-from', oldDir, '--no-start']);
            expect(status).toBe(0);
            expect(existsSync(path.join(target, folder, 'default-user', 'settings.json'))).toBe(true);
            expect(patternsOf(path.join(target, '.git', 'info', 'exclude'))).toEqual(line === null ? [] : [line]);
            expect(git(target, 'status', '--porcelain')).toBe('');
        });

        test('self-update and Auto-Stash both see a clean tree', () => {
            const { target } = migrateDataRoot('./mydata');
            expect(git(target, 'status', '--porcelain', '--untracked-files=normal')).toBe('');
            expect(git(target, 'stash', 'push', '-u', '-m', 'auto')).toContain('No local changes to save');
            expect(existsSync(path.join(target, 'mydata', 'default-user', 'settings.json'))).toBe(true);
        });

        test('the folder is excluded before the old install has one, because the first start creates it', () => {
            const { status, target, exclude } = migrateDataRoot('./later-data', { createFolder: false });
            expect(status).toBe(0);
            expect(existsSync(path.join(target, 'later-data'))).toBe(false);
            expect(patternsOf(exclude)).toEqual(['/later-data/']);
        });

        test('an absolute data root outside the install gets nothing', () => {
            const outside = path.join(workDir, 'outside-data');
            const { status, exclude } = migrateDataRoot(outside, { createFolder: false });
            expect(status).toBe(0);
            expect(patternsOf(exclude)).toEqual([]);
        });

        test('a line that is already there is not added twice', () => {
            const template = path.join(workDir, 'git-template');
            writeFile(path.join(template, 'info', 'exclude'), '# own comment\n/mydata/\n');
            const { status, exclude } = migrateDataRoot('./mydata', { extraEnv: { GIT_TEMPLATE_DIR: template } });
            expect(status).toBe(0);
            expect(patternsOf(exclude)).toEqual(['/mydata/']);
        });

        test('a line that is already there is not added twice, also before the folder exists', () => {
            const template = path.join(workDir, 'git-template-later');
            writeFile(path.join(template, 'info', 'exclude'), '/later-data/\n');
            const { status, target, exclude } = migrateDataRoot('./later-data', { createFolder: false, extraEnv: { GIT_TEMPLATE_DIR: template } });
            expect(status).toBe(0);
            expect(existsSync(path.join(target, 'later-data'))).toBe(false);
            expect(patternsOf(exclude)).toEqual(['/later-data/']);
        });

        test('an exclude file that ends without a newline keeps its last line apart from the new one', () => {
            const template = path.join(workDir, 'git-template-no-newline');
            writeFile(path.join(template, 'info', 'exclude'), '/mine');
            const { status, exclude } = migrateDataRoot('./mydata', { extraEnv: { GIT_TEMPLATE_DIR: template } });
            expect(status).toBe(0);
            expect(patternsOf(exclude)).toEqual(['/mine', '/mydata/']);
        });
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
        gitEnv = isolatedGitEnv();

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

describePowerShell('Install-SillyBunny.ps1 -MigrateFrom config fixes', () => {
    let workDir;
    let fixtureRepo;
    let homeDir;
    let runs = 0;

    function git(cwd, ...args) {
        const result = spawnSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8' });
        if (result.status !== 0) {
            throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
        }
        return result.stdout.trim();
    }

    function writeFile(filePath, content) {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, content);
    }

    function migrate(configYaml, { folder = null, extraEnv = {}, readOnlyConfig = false } = {}) {
        runs += 1;
        const oldDir = path.join(workDir, `old-${runs}`);
        const target = path.join(workDir, `new-${runs}`);
        writeFile(path.join(oldDir, 'package.json'), '{\n    "name": "sillybunny"\n}\n');
        writeFileSync(path.join(oldDir, 'config.yaml'), configYaml);
        if (readOnlyConfig) {
            chmodSync(path.join(oldDir, 'config.yaml'), 0o444);
        }
        if (folder) {
            writeFile(path.join(oldDir, folder, 'default-user', 'settings.json'), '{}\n');
        }
        const result = spawnSync(powerShell, [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            powershellPath,
            '-Repo',
            fixtureRepo,
            '-Dir',
            target,
            '-MigrateFrom',
            oldDir,
            '-NoStart',
        ], {
            cwd: workDir,
            env: isolatedGitEnv({ HOME: homeDir, USERPROFILE: homeDir, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', ...extraEnv }),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 120000,
        });
        return {
            status: result.status,
            output: `${result.stdout}${result.stderr}`,
            target,
            oldDir,
            config: readFileSync(path.join(target, 'config.yaml')),
            exclude: path.join(target, '.git', 'info', 'exclude'),
        };
    }

    beforeAll(() => {
        workDir = mkdtempSync(path.join(nativeTmpDir(), 'sb-ps-migrate-'));
        homeDir = path.join(workDir, 'home');
        fixtureRepo = path.join(workDir, 'fixture');
        mkdirSync(homeDir);
        writeFile(path.join(fixtureRepo, 'package.json'), '{\n    "name": "sillybunny"\n}\n');
        writeFile(path.join(fixtureRepo, '.gitignore'), FIXTURE_GITIGNORE);
        writeFile(path.join(fixtureRepo, 'data', '.gitkeep'), '');
        git(workDir, 'init', '--quiet', '--initial-branch=release', fixtureRepo);
        git(fixtureRepo, 'add', '-A');
        git(fixtureRepo, 'add', '-f', 'data/.gitkeep');
        git(fixtureRepo, 'commit', '--quiet', '-m', 'fixture');
    });

    afterAll(() => {
        if (workDir) {
            rmSync(workDir, { recursive: true, force: true });
        }
    });

    test.each(corsCases)('cors.origin: $name', ({ before, after }) => {
        const { status, output, config, oldDir } = migrate(before);
        expect(status).toBe(0);
        // Compared as bytes, so a changed line ending, BOM or encoding of the rest shows.
        expect(config).toEqual(Buffer.from(after ?? before));
        expect(readFileSync(path.join(oldDir, 'config.yaml'))).toEqual(Buffer.from(before));
        const lines = output.split(/\r?\n/).filter(line => line.includes('cors.origin'));
        expect(lines.map(line => CORS_LOG_LINE.test(line))).toEqual(after === null ? [] : [true]);
    });

    describeReadOnlyConfig('cors.origin: a read-only config.yaml', () => {
        test('keeps the old default, and the migration goes on', () => {
            const { before } = corsCases[0];
            const { status, output, config, target } = migrate(before, { folder: 'data', readOnlyConfig: true });
            expect(status).toBe(0);
            expect(config).toEqual(Buffer.from(before));
            expect(existsSync(path.join(target, 'data', 'default-user', 'settings.json'))).toBe(true);
            expect(output).not.toContain('cors.origin');
        });
    });

    test.each(excludeCases)('data root: $name', ({ value, line }) => {
        const { status, target, exclude } = migrate(`dataRoot: ${value}\n`);
        expect(status).toBe(0);
        expect(patternsOf(exclude)).toEqual(line === null ? [] : [line]);
        expect(git(target, 'status', '--porcelain')).toBe('');
    });

    test.each(dataRootParseCases)('data root: $name: the data is copied and the tree stays clean', ({ config, folder, line }) => {
        const { status, target, exclude } = migrate(config, { folder });
        expect(status).toBe(0);
        expect(existsSync(path.join(target, folder, 'default-user', 'settings.json'))).toBe(true);
        expect(patternsOf(exclude)).toEqual(line === null ? [] : [line]);
        expect(git(target, 'status', '--porcelain')).toBe('');
    });

    test('data root: a folder that the old install has is copied and the tree stays clean', () => {
        const { status, target } = migrate('dataRoot: ./my data\n', { folder: 'my data' });
        expect(status).toBe(0);
        expect(existsSync(path.join(target, 'my data', 'default-user', 'settings.json'))).toBe(true);
        expect(git(target, 'status', '--porcelain')).toBe('');
    });

    test('data root: an absolute path outside the install gets nothing', () => {
        const { status, exclude } = migrate(`dataRoot: "${path.join(workDir, 'outside-data')}"\n`);
        expect(status).toBe(0);
        expect(patternsOf(exclude)).toEqual([]);
    });

    test('data root: a line that is already there is not added twice', () => {
        const template = path.join(workDir, 'git-template');
        writeFile(path.join(template, 'info', 'exclude'), '# own comment\n/mydata/\n');
        const { status, exclude } = migrate('dataRoot: ./mydata\n', { extraEnv: { GIT_TEMPLATE_DIR: template } });
        expect(status).toBe(0);
        expect(patternsOf(exclude)).toEqual(['/mydata/']);
    });

    test('data root: a line that is already there is not added twice, also before the folder exists', () => {
        const template = path.join(workDir, 'git-template-later');
        writeFile(path.join(template, 'info', 'exclude'), '/later-data/\n');
        const { status, target, exclude } = migrate('dataRoot: ./later-data\n', { extraEnv: { GIT_TEMPLATE_DIR: template } });
        expect(status).toBe(0);
        expect(existsSync(path.join(target, 'later-data'))).toBe(false);
        expect(patternsOf(exclude)).toEqual(['/later-data/']);
    });
});
