import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, jest, test } from '@jest/globals';
import { parse as parseYaml } from 'yaml';

import {
    assertDockerfileInstallsRequiredPackages,
    buildCommandCheckScript,
    checkRequiredCommands,
    DEFAULT_CONTAINER_DATA_DIR,
    DEFAULT_CONTAINER_PORT,
    EXIT,
    findFatalLogLines,
    findFreePort,
    findMissingDockerfilePackages,
    main,
    nativeTmpDir,
    parseCliArgs,
    parseDockerfileApkPackages,
    REQUIRED_IMAGE_COMMANDS,
    runDockerSmoke,
    verifyMountedDataDir,
} from '../../../scripts/docker-smoke.js';
import { isEntryPoint } from '../../../scripts/ratchet-common.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dockerfilePath = path.join(repoRoot, 'Dockerfile');
const dockerPublishWorkflowPath = path.join(repoRoot, '.github', 'workflows', 'docker-publish.yml');
const dockerSmokeWorkflowPath = path.join(repoRoot, '.github', 'workflows', 'docker-smoke.yml');
const prChecksWorkflowPath = path.join(repoRoot, '.github', 'workflows', 'pr-checks.yml');

// GitHub's path filter: patterns apply in order, and the last pattern that matches decides, so a later positive
// pattern includes a path again after a negation excluded it.
function runsFor(patterns, file) {
    // A `**/` segment may match no directory, as in the documented `docs/**/*.md` matching `docs/README.md`.
    const toRegExp = glob => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\0').replace(/\*\*/g, '\x01').replace(/\*/g, '[^/]*').replace(/\0/g, '(?:.*/)?').replace(/\x01/g, '.*')}$`);
    let included = false;
    for (const pattern of patterns) {
        const negated = pattern.startsWith('!');
        if (toRegExp(negated ? pattern.slice(1) : pattern).test(file)) {
            included = !negated;
        }
    }
    return included;
}

const HEALTHY_STARTUP_LOGS = [
    'Mode: Default (Root)',
    'Resource not found, copying from defaults: config.yaml',
    '\u001b[32mSynchronized missing files: /home/bun/app/public/\u001b[39m',
    'SillyBunny startup on Bun 1.4.4. Environment: production. Server directory: /home/bun/app',
    'Failed to resolve whitelist hostname \u001b[31mhost.docker.internal\u001b[39m: getaddrinfo ENOTFOUND host.docker.internal',
    'Failed to resolve whitelist hostname \u001b[31mgateway.docker.internal\u001b[39m: getaddrinfo ENOTFOUND gateway.docker.internal',
    'Preferring IPv4 for DNS resolution',
    '',
    'SillyBunny v2.0.0-dev',
    'SillyBunny is listening on \u001b[32m IPv4: 0.0.0.0:4444\u001b[39m',
    'To limit connections to internal localhost only ([::1] or 127.0.0.1), change the setting in config.yaml to "listen: false".',
    'Go to: \u001b[34mhttp://127.0.0.1:4444\u001b[39m to open SillyBunny',
].join('\n');

function extractActionRefs(workflowSource) {
    return [...workflowSource.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
}

function makeResponse(status, body = '') {
    return {
        status,
        text: async () => body,
    };
}

function extractMountedHostDir(dockerArgs, containerDataDir = DEFAULT_CONTAINER_DATA_DIR) {
    const suffix = `:${containerDataDir}`;
    for (let index = 0; index < dockerArgs.length - 1; index++) {
        if (dockerArgs[index] === '-v' && dockerArgs[index + 1].endsWith(suffix)) {
            return dockerArgs[index + 1].slice(0, -suffix.length);
        }
    }
    return null;
}

function seedMountedDataDir(hostDir) {
    fs.mkdirSync(path.join(hostDir, 'default-user'), { recursive: true });
    fs.writeFileSync(path.join(hostDir, 'default-user', 'settings.json'), '{}', 'utf8');
    fs.mkdirSync(path.join(hostDir, '_storage'), { recursive: true });
    const secretPath = path.join(hostDir, 'cookie-secret.txt');
    if (!fs.existsSync(secretPath)) {
        fs.writeFileSync(secretPath, 'smoke-secret', 'utf8');
    }
}

const OK = { status: 0, stdout: '', stderr: '', error: null };

/**
 * A docker CLI stand-in that records calls and behaves like a healthy image: `run -d` seeds the mounted data folder
 * the way first-run seeding does, and `exec` succeeds. Each handler may return a result to take over a command.
 */
function createFakeDocker(handlers = {}) {
    const calls = [];
    const logReads = {};
    const runDocker = async (args) => {
        calls.push(args);
        const name = args.at(-1);
        if (args[0] === 'run' && args.includes('--entrypoint')) {
            return OK;
        }
        if (args[0] === 'run' && args[1] === '-d') {
            const hostDir = extractMountedHostDir(args);
            const custom = handlers.run?.(args, hostDir);
            if (custom) {
                return custom;
            }
            if (hostDir) {
                seedMountedDataDir(hostDir);
                if (args.includes('SILLYTAVERN_HEARTBEATINTERVAL=2')) {
                    fs.writeFileSync(path.join(hostDir, 'heartbeat.json'), '{}', 'utf8');
                }
            }
            return { ...OK, stdout: 'container-id\n' };
        }
        if (args[0] === 'inspect') {
            return handlers.inspect?.(name) ?? { ...OK, stdout: 'true|running|0|false|0\n' };
        }
        if (args[0] === 'logs') {
            logReads[name] = (logReads[name] ?? 0) + 1;
            return handlers.logs?.(name, logReads[name]) ?? { ...OK, stdout: HEALTHY_STARTUP_LOGS };
        }
        if (args[0] === 'exec') {
            return handlers.exec?.(args) ?? OK;
        }
        if (args[0] === 'stop') {
            return handlers.stop?.(args) ?? OK;
        }
        if (args[0] === 'rm') {
            return handlers.rm?.(args) ?? OK;
        }
        throw new Error(`Unexpected docker args: ${args.join(' ')}`);
    };
    return { runDocker, calls };
}

const readyFetch = async (url) => (
    url.endsWith('/csrf-token')
        ? makeResponse(200, JSON.stringify({ token: 'tok' }))
        : makeResponse(200, '<html></html>')
);

function smokeOptions(overrides = {}) {
    return {
        containerName: 'sb',
        stabilizeMs: 0,
        allocatePort: async () => 45200,
        fetchFn: readyFetch,
        sleep: async () => {},
        log: () => {},
        ...overrides,
    };
}

function runArgsOf(calls, name) {
    return calls.find(call => call[0] === 'run' && call[1] === '-d' && call[3] === name);
}

describe('docker smoke CLI argument parsing', () => {
    test('parses image and numeric overrides', () => {
        expect(parseCliArgs([
            'sillybunny:smoke',
            '--timeout-ms', '45000',
            '--stabilize-ms', '0',
            '--poll-interval-ms', '250',
            '--container-port', '8080',
        ])).toEqual({
            help: false,
            image: 'sillybunny:smoke',
            startupTimeoutMs: 45000,
            stabilizeMs: 0,
            pollIntervalMs: 250,
            containerPort: 8080,
        });
    });

    test('recognizes help flags without requiring an image', () => {
        expect(parseCliArgs(['--help']).help).toBe(true);
        expect(parseCliArgs(['-h']).help).toBe(true);
    });

    test('rejects missing image, unknown options, and invalid numeric flags', () => {
        expect(() => parseCliArgs([])).toThrow('Missing required <image> argument.');
        expect(() => parseCliArgs(['img:1', 'extra'])).toThrow('Unexpected extra positional argument: extra');
        expect(() => parseCliArgs(['img:1', '--bogus'])).toThrow('Unknown option: --bogus');
        expect(() => parseCliArgs(['img:1', '--timeout-ms', '0'])).toThrow('--timeout-ms must be at least 1');
        expect(() => parseCliArgs(['img:1', '--poll-interval-ms', 'abc'])).toThrow('--poll-interval-ms requires an integer');
        expect(() => parseCliArgs(['img:1', '--container-port', '70000'])).toThrow('--container-port must be between 1 and 65535');
    });

    test('CLI exits 0 on --help and 2 on invalid usage', () => {
        const scriptPath = path.join(repoRoot, 'scripts', 'docker-smoke.js');
        const helpOutput = execFileSync(process.execPath, [scriptPath, '--help'], { encoding: 'utf8' });
        expect(helpOutput).toContain('Usage: node scripts/docker-smoke.js <image>');

        let failure = null;
        try {
            execFileSync(process.execPath, [scriptPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            failure = error;
        }
        expect(failure).not.toBeNull();
        expect(failure.status).toBe(EXIT.usage);
        expect(failure.stderr).toContain('Missing required <image> argument.');
    });
});

describe('findFatalLogLines', () => {
    test('allows normal fresh Docker startup logs', () => {
        expect(findFatalLogLines(HEALTHY_STARTUP_LOGS)).toEqual([]);
    });

    test('flags uncaught exceptions, unhandled rejections, and runtime errors', () => {
        const logs = [
            'SillyBunny startup on Bun 1.4.4.',
            '\u001b[31mUncaught exception: Error: boom\u001b[39m',
            'Unhandled rejection: Error: failed',
            'UnhandledPromiseRejection: rejected',
            'TypeError: mime.lookup is not a function',
            'ERR_MODULE_NOT_FOUND: Cannot find package "express"',
            'A critical error has occurred while starting the server: Error: bad config',
            'FATAL: Could not write default file: /home/bun/app/config.yaml',
            '[SillyBunny] Server crashed (exit code 1). Restarting in 1 s...',
            'Deferred startup maintenance failed.',
            'Bun has crashed. This indicates a bug in Bun, not your code.',
        ].join('\n');

        const matches = findFatalLogLines(logs);
        expect(matches.map(entry => entry.lineNumber)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    });

    test('flags missing binaries, ENOENT, permission errors, and bind conflicts', () => {
        const logs = [
            '/bin/sh: 1: git: not found',
            'bash: git-lfs: command not found',
            'Error: spawn git ENOENT',
            'EACCES: permission denied, mkdir \'/home/bun/app/data\'',
            'cp: can\'t create \'config/config.yaml\': Read-only file system',
            'Warning: Could not create data',
            'listen EADDRINUSE: address already in use 0.0.0.0:4444',
        ].join('\n');

        const matches = findFatalLogLines(logs);
        expect(matches.map(entry => entry.lineNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });
});

describe('required command inventory checks', () => {
    test('builds a POSIX command-v check script and rejects unsafe names', () => {
        const script = buildCommandCheckScript();
        for (const entry of REQUIRED_IMAGE_COMMANDS) {
            expect(script).toContain(entry.command);
        }
        expect(script).toContain('command -v "$cmd"');
        expect(() => buildCommandCheckScript([{ command: 'git; rm -rf /' }])).toThrow('Invalid command name');
    });

    test('checkRequiredCommands passes when docker exits 0 with no missing commands', async () => {
        const calls = [];
        const runDocker = async (args) => {
            calls.push(args);
            return { status: 0, stdout: '', stderr: '', error: null };
        };

        const result = await checkRequiredCommands('sillybunny:smoke', { runDocker });
        expect(result.ok).toBe(true);
        expect(result.checked).toEqual(REQUIRED_IMAGE_COMMANDS.map(entry => entry.command));
        expect(calls).toHaveLength(1);
        expect(calls[0].slice(0, 6)).toEqual(['run', '--rm', '--entrypoint', 'sh', 'sillybunny:smoke', '-c']);
    });

    test('checkRequiredCommands reports every missing command from stdout', async () => {
        const runDocker = async () => ({
            status: 1,
            stdout: 'MISSING:git\nMISSING:git-lfs\n',
            stderr: '',
            error: new Error('exit 1'),
        });

        await expect(checkRequiredCommands('sillybunny:smoke', { runDocker }))
            .rejects
            .toThrow('Required commands missing from image "sillybunny:smoke": git, git-lfs.');
    });

    test('checkRequiredCommands reports docker failure when no MISSING lines are emitted', async () => {
        const runDocker = async () => ({
            status: 125,
            stdout: '',
            stderr: 'Unable to find image \'missing:tag\' locally',
            error: new Error('exit 125'),
        });

        await expect(checkRequiredCommands('missing:tag', { runDocker }))
            .rejects
            .toThrow('Command inventory check failed for image "missing:tag" (exit 125): Unable to find image');
    });
});

describe('runDockerSmoke orchestration', () => {
    test('default pass runs commands, mounts a temp data volume, polls readiness, verifies seeded data and logs, and cleans up', async () => {
        const fetchedUrls = [];
        const sleeps = [];
        let clock = 1000;
        let indexProbeCount = 0;
        const { runDocker, calls } = createFakeDocker();

        const fetchFn = async (url) => {
            fetchedUrls.push(url);
            if (url.endsWith('/')) {
                indexProbeCount++;
                if (indexProbeCount === 1) {
                    throw new Error('connect ECONNREFUSED 127.0.0.1:45123');
                }
                return makeResponse(200, '<!doctype html><title>SillyBunny</title>');
            }
            return makeResponse(200, JSON.stringify({ token: 'abc123' }));
        };

        const result = await runDockerSmoke('sillybunny:smoke', {
            ...smokeOptions({ containerName: 'sb-test', allocatePort: async () => 45123 }),
            passes: ['default'],
            startupTimeoutMs: 10_000,
            stabilizeMs: 250,
            pollIntervalMs: 100,
            runDocker,
            fetchFn,
            sleep: async (ms) => {
                sleeps.push(ms);
                clock += ms;
            },
            now: () => clock,
        });

        const firstRun = runArgsOf(calls, 'sb-test');
        const mountedHostDir = extractMountedHostDir(firstRun);
        expect(result.hostPort).toBe(45123);
        expect(result.containerName).toBe('sb-test');
        expect(result.persistedData.userFileCount).toBeGreaterThan(0);
        expect(mountedHostDir.startsWith(path.join(nativeTmpDir(), 'sillybunny-docker-smoke-'))).toBe(true);
        expect(firstRun).toEqual([
            'run', '-d', '--name', 'sb-test',
            '-p', `127.0.0.1:45123:${DEFAULT_CONTAINER_PORT}`,
            '-v', `${mountedHostDir}:${DEFAULT_CONTAINER_DATA_DIR}`,
            'sillybunny:smoke',
        ]);
        expect(fetchedUrls.slice(0, 3)).toEqual([
            'http://127.0.0.1:45123/',
            'http://127.0.0.1:45123/',
            'http://127.0.0.1:45123/csrf-token',
        ]);
        expect(sleeps.slice(0, 2)).toEqual([100, 250]);
        expect(calls.filter(call => call[0] === 'rm')).toEqual([['rm', '-f', 'sb-test'], ['rm', '-f', 'sb-test-restart']]);
        expect(fs.existsSync(mountedHostDir)).toBe(false);
    });

    test('fails when container writes no persistent data into the mounted volume and cleans up both', async () => {
        const { runDocker, calls } = createFakeDocker({ run: () => ({ ...OK, stdout: 'cid\n' }) });

        await expect(runDockerSmoke('sillybunny:no-persist', {
            ...smokeOptions({ containerName: 'sb-no-persist' }),
            passes: ['default'],
            runDocker,
        })).rejects.toThrow('Container did not write persistent data into mounted volume');

        const mountedHostDir = extractMountedHostDir(runArgsOf(calls, 'sb-no-persist'));
        expect(calls.at(-1)).toEqual(['rm', '-f', 'sb-no-persist']);
        expect(fs.existsSync(mountedHostDir)).toBe(false);
    });

    test('fails when the volume holds only the cookie secret and no seeded default-user files', async () => {
        const { runDocker, calls } = createFakeDocker({
            run: (args, hostDir) => {
                fs.writeFileSync(path.join(hostDir, 'cookie-secret.txt'), 'secret', 'utf8');
                return { ...OK, stdout: 'cid\n' };
            },
        });

        await expect(runDockerSmoke('sillybunny:secret-only', {
            ...smokeOptions({ containerName: 'sb-secret-only' }),
            passes: ['default'],
            runDocker,
        })).rejects.toThrow('lacks expected persistent user/data state');

        expect(calls.some(call => call[0] === 'stop')).toBe(false);
        expect(calls.at(-1)).toEqual(['rm', '-f', 'sb-secret-only']);
    });

    test('verifyMountedDataDir requires the seeded default-user folder with a file in it', () => {
        const tempRoot = fs.mkdtempSync(path.join(nativeTmpDir(), 'sb-verify-data-'));
        try {
            expect(() => verifyMountedDataDir(tempRoot)).toThrow('did not write persistent data');

            fs.writeFileSync(path.join(tempRoot, 'cookie-secret.txt'), 'secret', 'utf8');
            expect(() => verifyMountedDataDir(tempRoot)).toThrow('lacks expected persistent user/data state');

            fs.mkdirSync(path.join(tempRoot, '_storage'));
            fs.writeFileSync(path.join(tempRoot, '_storage', 'default-user'), '{}', 'utf8');
            expect(() => verifyMountedDataDir(tempRoot)).toThrow('lacks expected persistent user/data state');

            fs.mkdirSync(path.join(tempRoot, 'default-user'));
            expect(() => verifyMountedDataDir(tempRoot)).toThrow('lacks expected persistent user/data state');

            fs.writeFileSync(path.join(tempRoot, 'default-user', 'settings.json'), '{}', 'utf8');
            expect(verifyMountedDataDir(tempRoot)).toEqual({
                entries: ['_storage', 'cookie-secret.txt', 'default-user'],
                fileCount: 3,
                userFileCount: 1,
            });
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('starts a second container on the same volume after stopping the first and requires it to be ready with the data intact', async () => {
        const { runDocker, calls } = createFakeDocker();

        await runDockerSmoke('sillybunny:restart', {
            ...smokeOptions({ containerName: 'sb-restart' }),
            passes: ['default'],
            runDocker,
        });

        const names = calls.map(call => call[0]);
        const stopIndex = names.indexOf('stop');
        const secondRunIndex = calls.findIndex(call => call[0] === 'run' && call[3] === 'sb-restart-restart');
        expect(stopIndex).toBeGreaterThan(-1);
        expect(calls[stopIndex].at(-1)).toBe('sb-restart');
        expect(secondRunIndex).toBeGreaterThan(stopIndex);
        expect(extractMountedHostDir(calls[secondRunIndex])).toBe(extractMountedHostDir(runArgsOf(calls, 'sb-restart')));
        expect(calls.slice(secondRunIndex).some(call => call[0] === 'inspect' && call.at(-1) === 'sb-restart-restart')).toBe(true);
    });

    test('fails when the second container does not find the first run\'s data', async () => {
        for (const wipe of [
            hostDir => fs.rmSync(path.join(hostDir, 'default-user', 'settings.json')),
            hostDir => fs.writeFileSync(path.join(hostDir, 'cookie-secret.txt'), 'regenerated', 'utf8'),
        ]) {
            let runCount = 0;
            const { runDocker, calls } = createFakeDocker({
                run: (args, hostDir) => {
                    runCount++;
                    if (runCount === 2) {
                        fs.writeFileSync(path.join(hostDir, 'default-user', 'other.json'), '{}', 'utf8');
                        wipe(hostDir);
                        return { ...OK, stdout: 'cid\n' };
                    }
                    return null;
                },
            });

            await expect(runDockerSmoke('sillybunny:lost-data', {
                ...smokeOptions({ containerName: 'sb-lost' }),
                passes: ['default'],
                runDocker,
            })).rejects.toThrow('did not keep the first run\'s data');

            expect(calls.filter(call => call[0] === 'rm').map(call => call.at(-1))).toEqual(['sb-lost', 'sb-lost-restart']);
        }
    });

    test('compose pass mirrors docker-compose.yml: PUID and PGID, heartbeat, bind mounts, restart policy and a healthcheck exec', async () => {
        const { runDocker, calls } = createFakeDocker();

        await runDockerSmoke('sillybunny:compose', {
            ...smokeOptions({ containerName: 'sb-c' }),
            passes: ['compose'],
            puid: 4321,
            pgid: 4322,
            runDocker,
        });

        const run = runArgsOf(calls, 'sb-c-compose');
        const envValues = run.flatMap((arg, index) => (run[index - 1] === '-e' ? [arg] : []));
        expect(envValues).toEqual(expect.arrayContaining(['PUID=4321', 'PGID=4322', 'SILLYTAVERN_HEARTBEATINTERVAL=2']));
        expect(run.slice(run.indexOf('--restart'), run.indexOf('--restart') + 2)).toEqual(['--restart', 'unless-stopped']);
        const mounts = run.flatMap((arg, index) => (run[index - 1] === '-v' ? [arg.slice(arg.lastIndexOf(':') + 1)] : []));
        expect(mounts).toEqual(expect.arrayContaining([
            '/home/bun/app/config',
            DEFAULT_CONTAINER_DATA_DIR,
            '/home/bun/app/plugins',
            '/home/bun/app/public/scripts/extensions/third-party',
        ]));
        expect(calls).toContainEqual(['exec', 'sb-c-compose', 'bun', 'src/healthcheck.js']);
        expect(calls.some(call => call[0] === 'stop')).toBe(false);
        const configMount = run.find(arg => arg.endsWith(':/home/bun/app/config'));
        expect(fs.existsSync(configMount.slice(0, configMount.lastIndexOf(':')))).toBe(false);
    });

    test('compose pass retries the healthcheck and fails when it never exits 0', async () => {
        let attempts = 0;
        const retrying = createFakeDocker({
            exec: () => (++attempts < 3 ? { status: 1, stdout: '', stderr: 'Heartbeat file not found', error: null } : OK),
        });
        await runDockerSmoke('sillybunny:compose-retry', {
            ...smokeOptions({ containerName: 'sb-retry' }),
            passes: ['compose'],
            runDocker: retrying.runDocker,
        });
        expect(attempts).toBe(3);

        const failing = createFakeDocker({
            exec: () => ({ status: 1, stdout: '', stderr: 'Server is unresponsive.', error: null }),
        });
        await expect(runDockerSmoke('sillybunny:compose-unhealthy', {
            ...smokeOptions({ containerName: 'sb-unhealthy' }),
            passes: ['compose'],
            runDocker: failing.runDocker,
        })).rejects.toThrow('never exited 0 in "sb-unhealthy-compose"');
        expect(failing.calls.at(-1)).toEqual(['rm', '-f', 'sb-unhealthy-compose']);
    });

    test('compose pass fails when the healthcheck exits 0 without a heartbeat file to check', async () => {
        const { runDocker } = createFakeDocker({
            run: (args, hostDir) => {
                seedMountedDataDir(hostDir);
                return { ...OK, stdout: 'cid\n' };
            },
        });

        await expect(runDockerSmoke('sillybunny:no-heartbeat', {
            ...smokeOptions({ containerName: 'sb-no-heartbeat' }),
            passes: ['compose'],
            runDocker,
        })).rejects.toThrow('so it checked nothing');
    });

    test('rejects an unknown or empty pass list', async () => {
        await expect(runDockerSmoke('sillybunny:x', { passes: ['bogus'], runDocker: createFakeDocker().runDocker })).rejects.toThrow('Unknown or empty smoke pass list');
        await expect(runDockerSmoke('sillybunny:x', { passes: [], runDocker: createFakeDocker().runDocker })).rejects.toThrow('Unknown or empty smoke pass list');
    });

    test('scans the logs again right before teardown so late failures are caught', async () => {
        const late = createFakeDocker({
            logs: (name, read) => ({ ...OK, stdout: read >= 2 ? `${HEALTHY_STARTUP_LOGS}\nDeferred startup maintenance failed.` : HEALTHY_STARTUP_LOGS }),
        });
        await expect(runDockerSmoke('sillybunny:late-fatal', {
            ...smokeOptions({ containerName: 'sb-late' }),
            passes: ['default'],
            runDocker: late.runDocker,
        })).rejects.toThrow('Deferred startup maintenance failed');
        expect(late.calls.some(call => call[0] === 'stop')).toBe(false);

        const lateSecond = createFakeDocker({
            logs: (name, read) => ({
                ...OK,
                stdout: name === 'sb-late2-restart' && read >= 2 ? `${HEALTHY_STARTUP_LOGS}\nDeferred startup maintenance failed.` : HEALTHY_STARTUP_LOGS,
            }),
        });
        await expect(runDockerSmoke('sillybunny:late-fatal-2', {
            ...smokeOptions({ containerName: 'sb-late2' }),
            passes: ['default'],
            runDocker: lateSecond.runDocker,
        })).rejects.toThrow('Deferred startup maintenance failed');
    });

    test('a container that restarts under its restart policy fails as a crash loop, in readiness and after stabilization', async () => {
        const startup = createFakeDocker({ inspect: () => ({ ...OK, stdout: 'true|running|0|false|2\n' }) });
        await expect(runDockerSmoke('sillybunny:loop', {
            ...smokeOptions({ containerName: 'sb-loop' }),
            passes: ['compose'],
            runDocker: startup.runDocker,
        })).rejects.toThrow('crash looping');

        let inspects = 0;
        const afterReady = createFakeDocker({
            inspect: () => ({ ...OK, stdout: ++inspects === 1 ? 'true|running|0|false|0\n' : 'true|running|0|false|1\n' }),
        });
        await expect(runDockerSmoke('sillybunny:loop-late', {
            ...smokeOptions({ containerName: 'sb-loop-late' }),
            passes: ['compose'],
            runDocker: afterReady.runDocker,
        })).rejects.toThrow('was not stable after startup');
    });

    test('only the compose pass runs with a restart policy, so the restart-count check can fire', async () => {
        const { runDocker, calls } = createFakeDocker();
        await runDockerSmoke('sillybunny:policy', { ...smokeOptions({ containerName: 'sb-p' }), runDocker });
        expect(runArgsOf(calls, 'sb-p')).not.toContain('--restart');
        expect(runArgsOf(calls, 'sb-p-compose')).toContain('--restart');
    });

    test('SIGINT and SIGTERM tear down the active container and temp volume before exiting', async () => {
        for (const signal of ['SIGINT', 'SIGTERM']) {
            const dockerCalls = [];
            const signalBus = new EventEmitter();
            const exitSignals = [];
            let mountedHostDir = null;
            let enteredSleep;
            const sleepStarted = new Promise(resolve => {
                enteredSleep = resolve;
            });

            const runDocker = async (args) => {
                dockerCalls.push(args);
                if (args[0] === 'run' && args[1] === '-d') {
                    mountedHostDir = extractMountedHostDir(args);
                    seedMountedDataDir(mountedHostDir);
                    return { status: 0, stdout: 'cid\n', stderr: '', error: null };
                }
                if (args[0] === 'inspect') {
                    return { status: 0, stdout: 'true|running|0|false|0\n', stderr: '', error: null };
                }
                return { status: 0, stdout: '', stderr: '', error: null };
            };

            const smokePromise = runDockerSmoke('sillybunny:signal', {
                containerName: `sb-${signal.toLowerCase()}`,
                startupTimeoutMs: 60_000,
                pollIntervalMs: 5_000,
                allocatePort: async () => 45129,
                runDocker,
                fetchFn: async () => {
                    throw new Error('connect ECONNREFUSED');
                },
                sleep: () => {
                    enteredSleep();
                    return new Promise(() => {});
                },
                log: () => {},
                signalTarget: signalBus,
                onSignalExit: (receivedSignal) => {
                    expect(dockerCalls.filter(call => call[0] === 'rm')).toEqual([['rm', '-f', `sb-${signal.toLowerCase()}`]]);
                    expect(fs.existsSync(mountedHostDir)).toBe(false);
                    exitSignals.push(receivedSignal);
                },
            });

            await sleepStarted;
            expect(signalBus.listenerCount('SIGINT')).toBe(1);
            expect(signalBus.listenerCount('SIGTERM')).toBe(1);

            signalBus.emit(signal);

            await expect(smokePromise).rejects.toThrow(`Docker smoke interrupted by ${signal}.`);
            expect(exitSignals).toEqual([signal]);
            expect(dockerCalls.filter(call => call[0] === 'rm')).toHaveLength(1);
            expect(fs.existsSync(mountedHostDir)).toBe(false);
            expect(signalBus.listenerCount('SIGINT')).toBe(0);
            expect(signalBus.listenerCount('SIGTERM')).toBe(0);
        }
    });

    test('SIGINT arriving while docker run -d is pending waits for it to settle before docker rm -f and temp cleanup', async () => {
        const dockerCalls = [];
        const events = [];
        const signalBus = new EventEmitter();
        const exitSignals = [];
        let mountedHostDir = null;
        let markRunStarted;
        const runStarted = new Promise(resolve => {
            markRunStarted = resolve;
        });
        let resolveRun;
        const pendingRun = new Promise(resolve => {
            resolveRun = resolve;
        });

        const runDocker = async (args) => {
            dockerCalls.push(args);
            if (args[0] === 'run' && args[1] === '-d') {
                events.push('run-start');
                mountedHostDir = extractMountedHostDir(args);
                markRunStarted();
                const result = await pendingRun;
                seedMountedDataDir(mountedHostDir);
                events.push('run-resolved');
                return result;
            }
            if (args[0] === 'rm') {
                events.push('rm');
                return { status: 0, stdout: '', stderr: '', error: null };
            }
            return { status: 0, stdout: '', stderr: '', error: null };
        };

        const smokePromise = runDockerSmoke('sillybunny:signal-during-run', {
            containerName: 'sb-sigint-during-run',
            allocatePort: async () => 45130,
            runDocker,
            fetchFn: async () => {
                throw new Error('fetch should not run after SIGINT during docker run');
            },
            log: () => {},
            signalTarget: signalBus,
            onSignalExit: (receivedSignal) => {
                expect(dockerCalls.filter(call => call[0] === 'rm')).toEqual([['rm', '-f', 'sb-sigint-during-run']]);
                expect(fs.existsSync(mountedHostDir)).toBe(false);
                exitSignals.push(receivedSignal);
            },
        });

        await runStarted;
        events.push('signal');
        signalBus.emit('SIGINT');

        // Give cleanup a turn to prove rm -f does not run while docker run -d is still pending.
        await new Promise(resolve => setTimeout(resolve, 25));
        expect(dockerCalls.filter(call => call[0] === 'rm')).toEqual([]);
        expect(exitSignals).toEqual([]);
        expect(fs.existsSync(mountedHostDir)).toBe(true);

        resolveRun({ status: 0, stdout: 'cid\n', stderr: '', error: null });

        await expect(smokePromise).rejects.toThrow('Docker smoke interrupted by SIGINT.');
        expect(events).toEqual(['run-start', 'signal', 'run-resolved', 'rm']);
        expect(exitSignals).toEqual(['SIGINT']);
        expect(dockerCalls.filter(call => call[0] === 'rm')).toEqual([['rm', '-f', 'sb-sigint-during-run']]);
        expect(fs.existsSync(mountedHostDir)).toBe(false);
        expect(signalBus.listenerCount('SIGINT')).toBe(0);
        expect(signalBus.listenerCount('SIGTERM')).toBe(0);
    });

    test('serializes follow-up cleanup and waits before onSignalExit when docker run settles mid-pass-1', async () => {
        const signalBus = new EventEmitter();
        const events = [];
        let activeRmCount = 0;
        let maxConcurrentRm = 0;
        let mountedHostDir = null;
        let markRunStarted;
        const runStarted = new Promise(resolve => {
            markRunStarted = resolve;
        });
        let resolveRun;
        const pendingRun = new Promise(resolve => {
            resolveRun = resolve;
        });
        let markFirstRmStarted;
        const firstRmStarted = new Promise(resolve => {
            markFirstRmStarted = resolve;
        });
        let releaseFirstRm;
        const firstRmGate = new Promise(resolve => {
            releaseFirstRm = resolve;
        });
        let rmCallIndex = 0;

        const runDocker = async (args) => {
            if (args[0] === 'run' && args[1] === '-d') {
                events.push('run-start');
                mountedHostDir = extractMountedHostDir(args);
                markRunStarted();
                const result = await pendingRun;
                fs.mkdirSync(mountedHostDir, { recursive: true });
                seedMountedDataDir(mountedHostDir);
                events.push('run-resolved');
                return result;
            }
            if (args[0] === 'rm') {
                const callNum = ++rmCallIndex;
                activeRmCount++;
                maxConcurrentRm = Math.max(maxConcurrentRm, activeRmCount);
                events.push(`rm-${callNum}-start`);
                if (callNum === 1) {
                    markFirstRmStarted();
                    await firstRmGate;
                }
                activeRmCount--;
                events.push(`rm-${callNum}-end`);
                return { status: 0, stdout: '', stderr: '', error: null };
            }
            return { status: 0, stdout: '', stderr: '', error: null };
        };

        const smokePromise = runDockerSmoke('sillybunny:signal-late-run', {
            containerName: 'sb-sigint-late-run',
            startCleanupWaitMs: 15,
            allocatePort: async () => 45131,
            runDocker,
            fetchFn: async () => {
                throw new Error('fetch should not run after SIGINT');
            },
            log: () => {},
            signalTarget: signalBus,
            onSignalExit: (receivedSignal) => {
                events.push(`exit:${receivedSignal}`);
            },
        });

        await runStarted;
        events.push('signal');
        signalBus.emit('SIGINT');

        await firstRmStarted;
        resolveRun({ status: 0, stdout: 'cid\n', stderr: '', error: null });
        await new Promise(resolve => setTimeout(resolve, 25));

        expect(maxConcurrentRm).toBe(1);
        expect(events).not.toContain('rm-2-start');
        expect(events).not.toContain('exit:SIGINT');

        releaseFirstRm();

        await expect(smokePromise).rejects.toThrow('Docker smoke interrupted by SIGINT.');
        expect(maxConcurrentRm).toBe(1);
        expect(events).toEqual([
            'run-start',
            'signal',
            'rm-1-start',
            'run-resolved',
            'rm-1-end',
            'rm-2-start',
            'rm-2-end',
            'exit:SIGINT',
        ]);
        expect(fs.existsSync(mountedHostDir)).toBe(false);
        expect(signalBus.listenerCount('SIGINT')).toBe(0);
    });

    test('fails fast when the container exits before becoming ready and still removes it', async () => {
        const dockerCalls = [];
        let sleepCalls = 0;

        const runDocker = async (args) => {
            dockerCalls.push(args);
            if (args[0] === 'run') {
                return { status: 0, stdout: 'cid\n', stderr: '', error: null };
            }
            if (args[0] === 'inspect') {
                return { status: 0, stdout: 'false|exited|1|false|0\n', stderr: '', error: null };
            }
            if (args[0] === 'logs') {
                return { status: 0, stdout: '', stderr: 'A critical error has occurred while starting the server', error: null };
            }
            if (args[0] === 'rm') {
                return { status: 0, stdout: '', stderr: '', error: null };
            }
            throw new Error(`Unexpected docker args: ${args.join(' ')}`);
        };

        await expect(runDockerSmoke('sillybunny:broken', {
            containerName: 'sb-exit',
            startupTimeoutMs: 60_000,
            allocatePort: async () => 45124,
            runDocker,
            fetchFn: async () => {
                throw new Error('should not be called');
            },
            sleep: async () => {
                sleepCalls++;
            },
            log: () => {},
        })).rejects.toThrow('Container "sb-exit" exited before becoming ready (status: exited, exitCode: 1, oomKilled: false)');

        expect(sleepCalls).toBe(0);
        expect(dockerCalls.at(-1)).toEqual(['rm', '-f', 'sb-exit']);
    });

    test('fails on readiness timeout when HTTP never returns 200 and cleans up', async () => {
        const dockerCalls = [];
        let clock = 0;

        const runDocker = async (args) => {
            dockerCalls.push(args);
            if (args[0] === 'run') {
                return { status: 0, stdout: 'cid\n', stderr: '', error: null };
            }
            if (args[0] === 'inspect') {
                return { status: 0, stdout: 'true|running|0|false|0\n', stderr: '', error: null };
            }
            if (args[0] === 'logs') {
                return { status: 0, stdout: 'Still starting...', stderr: '', error: null };
            }
            if (args[0] === 'rm') {
                return { status: 0, stdout: '', stderr: '', error: null };
            }
            throw new Error(`Unexpected docker args: ${args.join(' ')}`);
        };

        await expect(runDockerSmoke('sillybunny:slow', {
            containerName: 'sb-timeout',
            startupTimeoutMs: 300,
            pollIntervalMs: 150,
            allocatePort: async () => 45125,
            runDocker,
            fetchFn: async () => makeResponse(503, 'Starting'),
            sleep: async (ms) => {
                clock += ms;
            },
            now: () => clock,
            log: () => {},
        })).rejects.toThrow('did not become ready at http://127.0.0.1:45125 within 300 ms (last probe: GET / returned HTTP 503)');

        expect(dockerCalls.at(-1)).toEqual(['rm', '-f', 'sb-timeout']);
    });

    test('fails when container crashes during stabilization and cleans up', async () => {
        const dockerCalls = [];
        let inspectCount = 0;

        const runDocker = async (args) => {
            dockerCalls.push(args);
            if (args[0] === 'run') {
                return { status: 0, stdout: 'cid\n', stderr: '', error: null };
            }
            if (args[0] === 'inspect') {
                inspectCount++;
                const state = inspectCount === 1
                    ? 'true|running|0|false|0\n'
                    : 'false|exited|137|true|0\n';
                return { status: 0, stdout: state, stderr: '', error: null };
            }
            if (args[0] === 'logs') {
                return { status: 0, stdout: 'Killed', stderr: '', error: null };
            }
            if (args[0] === 'rm') {
                return { status: 0, stdout: '', stderr: '', error: null };
            }
            throw new Error(`Unexpected docker args: ${args.join(' ')}`);
        };

        const fetchFn = async (url) => (
            url.endsWith('/csrf-token')
                ? makeResponse(200, JSON.stringify({ token: 'tok' }))
                : makeResponse(200, '<html></html>')
        );

        await expect(runDockerSmoke('sillybunny:crash', {
            containerName: 'sb-crash',
            stabilizeMs: 100,
            allocatePort: async () => 45126,
            runDocker,
            fetchFn,
            sleep: async () => {},
            log: () => {},
        })).rejects.toThrow('Container "sb-crash" was not stable after startup (running: false, status: exited, exitCode: 137, restartCount: 0)');

        expect(dockerCalls.at(-1)).toEqual(['rm', '-f', 'sb-crash']);
    });

    test('fails when fatal errors appear in container logs and still removes container even if cleanup fails', async () => {
        const dockerCalls = [];

        const runDocker = async (args) => {
            dockerCalls.push(args);
            if (args[0] === 'run') {
                return { status: 0, stdout: 'cid\n', stderr: '', error: null };
            }
            if (args[0] === 'inspect') {
                return { status: 0, stdout: 'true|running|0|false|0\n', stderr: '', error: null };
            }
            if (args[0] === 'logs') {
                return {
                    status: 0,
                    stdout: `${HEALTHY_STARTUP_LOGS}\nDeferred startup maintenance failed.`,
                    stderr: '',
                    error: null,
                };
            }
            if (args[0] === 'rm') {
                throw new Error('daemon busy');
            }
            throw new Error(`Unexpected docker args: ${args.join(' ')}`);
        };

        const fetchFn = async (url) => (
            url.endsWith('/csrf-token')
                ? makeResponse(200, JSON.stringify({ token: 'tok' }))
                : makeResponse(200, '<html></html>')
        );

        await expect(runDockerSmoke('sillybunny:logerr', {
            containerName: 'sb-logerr',
            stabilizeMs: 0,
            allocatePort: async () => 45127,
            runDocker,
            fetchFn,
            sleep: async () => {},
            log: () => {},
        })).rejects.toThrow('Found 1 fatal error line(s) in container logs');

        expect(dockerCalls.at(-1)).toEqual(['rm', '-f', 'sb-logerr']);
    });

    test('allocates an ephemeral loopback port cleanly', async () => {
        const port = await findFreePort('127.0.0.1');
        expect(Number.isInteger(port)).toBe(true);
        expect(port).toBeGreaterThan(0);
        expect(port).toBeLessThanOrEqual(65535);
    });

    test('default sleep keeps top-level await alive across readiness retries and stabilization', async () => {
        let indexCalls = 0;
        const { runDocker } = createFakeDocker();
        const fetchFn = async (url) => {
            if (url.endsWith('/')) {
                indexCalls++;
                if (indexCalls === 1) {
                    throw new Error('connect ECONNREFUSED');
                }
                return makeResponse(200, '<html></html>');
            }
            return makeResponse(200, JSON.stringify({ token: 'tok' }));
        };

        const inProcess = await runDockerSmoke('sillybunny:smoke', {
            containerName: 'sb-default-sleep',
            passes: ['default'],
            startupTimeoutMs: 5_000,
            pollIntervalMs: 10,
            stabilizeMs: 10,
            runDocker,
            fetchFn,
            log: () => {},
        });
        expect(inProcess.containerName).toBe('sb-default-sleep');
        // One failed and one answered probe for the first container, one answered probe for the second.
        expect(indexCalls).toBe(3);

        // Run through a fresh ESM process with top-level await; unref'd sleep/port handles would exit 13.
        const moduleUrl = new URL('../../../scripts/docker-smoke.js', import.meta.url).href;
        const childScript = `
            import fs from 'node:fs';
            import path from 'node:path';
            import { DEFAULT_CONTAINER_DATA_DIR, runDockerSmoke } from ${JSON.stringify(moduleUrl)};
            let tries = 0;
            const runDocker = async (args) => {
                if (args[0] === 'run' && args[1] === '-d') {
                    const idx = args.indexOf('-v');
                    const spec = idx >= 0 ? args[idx + 1] : '';
                    const suffix = ':' + DEFAULT_CONTAINER_DATA_DIR;
                    if (spec.endsWith(suffix)) {
                        const hostDir = spec.slice(0, -suffix.length);
                        fs.mkdirSync(path.join(hostDir, 'default-user'), { recursive: true });
                        fs.writeFileSync(path.join(hostDir, 'default-user', 'settings.json'), '{}', 'utf8');
                        if (!fs.existsSync(path.join(hostDir, 'cookie-secret.txt'))) {
                            fs.writeFileSync(path.join(hostDir, 'cookie-secret.txt'), 'secret', 'utf8');
                        }
                    }
                    return { status: 0, stdout: 'ok\\n', stderr: '', error: null };
                }
                if (args[0] === 'inspect') return { status: 0, stdout: 'true|running|0|false|0\\n', stderr: '', error: null };
                if (args[0] === 'logs') return { status: 0, stdout: 'SillyBunny is listening', stderr: '', error: null };
                return { status: 0, stdout: 'ok\\n', stderr: '', error: null };
            };
            const fetchFn = async (url) => {
                if (url.endsWith('/')) {
                    tries++;
                    if (tries === 1) throw new Error('ECONNREFUSED');
                    return { status: 200, text: async () => '<html></html>' };
                }
                return { status: 200, text: async () => JSON.stringify({ token: 'ok' }) };
            };
            const res = await runDockerSmoke('sillybunny:smoke', {
                containerName: 'sb-tla-check',
                passes: ['default'],
                startupTimeoutMs: 5000,
                pollIntervalMs: 20,
                stabilizeMs: 20,
                runDocker,
                fetchFn,
                log: () => {},
            });
            console.log(JSON.stringify({ containerName: res.containerName, tries }));
        `;
        const output = execFileSync(process.execPath, ['--input-type=module', '-e', childScript], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        expect(JSON.parse(output.trim())).toEqual({ containerName: 'sb-tla-check', tries: 3 });
    });

    test('isEntryPoint matches the canonical docker-smoke script path', () => {
        const scriptPath = path.join(repoRoot, 'scripts', 'docker-smoke.js');
        const scriptUrl = new URL('../../../scripts/docker-smoke.js', import.meta.url).href;
        expect(isEntryPoint(scriptPath, scriptUrl)).toBe(true);
        expect(isEntryPoint('', scriptUrl)).toBe(false);
        expect(isEntryPoint(path.join(repoRoot, 'scripts', 'other.js'), scriptUrl)).toBe(false);
    });
});

describe('Dockerfile command inventory alignment', () => {
    test('parseDockerfileApkPackages handles flags, line continuations, and virtual groups', () => {
        const sample = [
            'FROM oven/bun:1.4.4-alpine',
            'RUN apk add --no-cache \\',
            '    -t .build-deps \\',
            '    git=2.45.0 \\',
            '    nodejs npm && echo ok',
        ].join('\n');

        const packages = parseDockerfileApkPackages(sample);
        expect(packages.has('git')).toBe(true);
        expect(packages.has('nodejs')).toBe(true);
        expect(packages.has('npm')).toBe(true);
        expect(packages.has('.build-deps')).toBe(false);
        expect(packages.has('echo')).toBe(false);
    });

    test('parseDockerfileApkPackages counts only the packages of the last stage', () => {
        const sample = [
            'FROM oven/bun:1.4.4-alpine AS builder',
            'RUN apk add --no-cache gcompat nodejs git',
            'FROM oven/bun:1.4.4-alpine',
            'RUN apk add --no-cache tini',
        ].join('\n');
        const packages = parseDockerfileApkPackages(sample);
        expect([...packages]).toEqual(['tini']);
        expect(findMissingDockerfilePackages(sample).map(item => item.command)).toEqual(expect.arrayContaining(['node', 'git']));
    });

    test('findMissingDockerfilePackages flags removed packages', () => {
        const stripped = 'FROM oven/bun:1.4.4-alpine\nRUN apk add --no-cache tini git\n';
        const missing = findMissingDockerfilePackages(stripped);
        expect(missing.map(item => item.command)).toEqual(
            expect.arrayContaining(['node', 'npm', 'git-lfs', 'su-exec', 'usermod', 'groupmod']),
        );
        expect(missing.map(item => item.command)).not.toContain('git');
        expect(missing.map(item => item.command)).not.toContain('tini');
    });

    test('parseDockerfileApkPackages handles flags before add and ignores Dockerfile and shell comments', () => {
        const sample = [
            'FROM oven/bun:1.4.4-alpine',
            'RUN echo "keep # quoted" && apk -U --no-cache -X https://dl-cdn.alpinelinux.org/alpine/edge/main add \\',
            '    # comment inside continuation',
            '    git \\',
            '    tini # nodejs',
            'RUN echo ok # && apk add npm',
            'RUN echo ok;# apk add shadow',
        ].join('\n');

        const packages = parseDockerfileApkPackages(sample);
        expect(packages.has('git')).toBe(true);
        expect(packages.has('tini')).toBe(true);
        expect(packages.has('nodejs')).toBe(false);
        expect(packages.has('npm')).toBe(false);
        expect(packages.has('shadow')).toBe(false);
    });

    test('assertDockerfileInstallsRequiredPackages names each missing package and passes the repository Dockerfile', () => {
        const stripped = 'FROM oven/bun:1.4.4-alpine\nRUN apk add --no-cache tini git\n';
        expect(() => assertDockerfileInstallsRequiredPackages(stripped)).toThrow(/"nodejs" for node.*"su-exec" for su-exec/);
        expect(() => assertDockerfileInstallsRequiredPackages(fs.readFileSync(dockerfilePath, 'utf8'))).not.toThrow();
    });

    test('main fails before invoking Docker when the Dockerfile omits a required apk package', async () => {
        const stripped = 'FROM oven/bun:1.4.4-alpine\nRUN apk add --no-cache tini git\n';
        const runSmoke = jest.fn();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const previousExitCode = process.exitCode;
        try {
            await main(['sillybunny:test'], {
                readDockerfile: () => stripped,
                runSmoke,
            });
            expect(runSmoke).not.toHaveBeenCalled();
            expect(process.exitCode).toBe(EXIT.failed);
            expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/"nodejs" for node/));
        } finally {
            process.exitCode = previousExitCode;
            errorSpy.mockRestore();
        }
    });

    test('main runs the smoke check with forwarded options when the Dockerfile satisfies required packages', async () => {
        const runSmoke = jest.fn(async () => {});
        const previousExitCode = process.exitCode;
        try {
            await main(['sillybunny:test', '--container-port', '4555', '--timeout-ms', '9000'], {
                readDockerfile: () => fs.readFileSync(dockerfilePath, 'utf8'),
                runSmoke,
            });
            expect(runSmoke).toHaveBeenCalledWith('sillybunny:test', expect.objectContaining({
                containerPort: 4555,
                startupTimeoutMs: 9000,
            }));
            expect(process.exitCode).toBe(EXIT.ok);
        } finally {
            process.exitCode = previousExitCode;
        }
    });

    test('Dockerfile installs every command listed in REQUIRED_IMAGE_COMMANDS', () => {
        const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
        expect(dockerfile).toMatch(/^FROM oven\/bun:[^\s]+-alpine$/m);
        expect(dockerfile).toContain('ARG APP_HOME=/home/bun/app');
        expect(DEFAULT_CONTAINER_DATA_DIR).toBe('/home/bun/app/data');
        expect(findMissingDockerfilePackages(dockerfile)).toEqual([]);
        expect(dockerfile).toContain(`EXPOSE ${DEFAULT_CONTAINER_PORT}`);
        expect(dockerfile).toContain('ENTRYPOINT ["tini", "--", "./docker-entrypoint.sh"]');
    });
});

describe('Docker smoke CI workflow contracts', () => {
    test('docker-publish.yml gates both publish jobs behind the smoke job on native amd64 and arm64 runners', () => {
        const source = fs.readFileSync(dockerPublishWorkflowPath, 'utf8');
        const workflow = parseYaml(source);
        const smoke = workflow.jobs.smoke;

        expect(smoke).toBeDefined();
        expect(smoke.environment).toBeUndefined();
        expect(smoke.permissions).toEqual({ contents: 'read' });
        expect(smoke['runs-on']).toBe('${{ matrix.runner }}');

        const legs = smoke.strategy.matrix.include;
        expect(legs.map(leg => leg.platform).sort()).toEqual(['linux/amd64', 'linux/arm64']);
        expect(legs.find(leg => leg.platform === 'linux/amd64').runner).not.toMatch(/arm/);
        expect(legs.find(leg => leg.platform === 'linux/arm64').runner).toMatch(/arm/);
        expect(smoke.steps.some(step => step.uses?.startsWith('docker/setup-qemu-action@'))).toBe(false);

        const checkoutStep = smoke.steps.find(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkoutStep.with.ref).toContain('github.event.release.tag_name');
        expect(checkoutStep.with.ref).toContain('github.sha');

        const buildStep = smoke.steps.find(step => step.uses?.startsWith('docker/build-push-action@'));
        expect(buildStep.with.platforms).toBe('${{ matrix.platform }}');
        expect(buildStep.with.load).toBe(true);
        expect(buildStep.with.push).toBe(false);
        expect(buildStep.with.tags).toBe('sillybunny:smoke');

        const smokeStep = smoke.steps.find(step => step.run?.includes('scripts/docker-smoke.js'));
        expect(smokeStep.run).toContain('sillybunny:smoke');

        expect(workflow.jobs['publish-release'].needs).toEqual(['smoke']);
        expect(workflow.jobs['publish-staging'].needs).toEqual(['smoke']);

        const uses = extractActionRefs(source);
        expect(uses.length).toBeGreaterThan(0);
        for (const reference of uses) {
            expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        }
    });

    test('smoke checkouts do not persist credentials', () => {
        const publishJobs = parseYaml(fs.readFileSync(dockerPublishWorkflowPath, 'utf8')).jobs;
        const smokeJobs = parseYaml(fs.readFileSync(dockerSmokeWorkflowPath, 'utf8')).jobs;
        const checkouts = [...Object.values(publishJobs), ...Object.values(smokeJobs)]
            .flatMap(job => job.steps)
            .filter(step => step.uses?.startsWith('actions/checkout@'));
        expect(checkouts.length).toBeGreaterThan(0);
        expect(checkouts.filter(step => step.with['persist-credentials'] !== false)).toEqual([]);
    });

    test('docker-smoke.yml runs for every change that docker-publish.yml publishes, and pins every action SHA', () => {
        const smokeSource = fs.readFileSync(dockerSmokeWorkflowPath, 'utf8');
        const publishSource = fs.readFileSync(dockerPublishWorkflowPath, 'utf8');
        const prChecksSource = fs.readFileSync(prChecksWorkflowPath, 'utf8');
        const workflow = parseYaml(smokeSource);
        const publish = parseYaml(publishSource);

        expect(workflow.permissions).toEqual({ contents: 'read' });

        const paths = workflow.on.pull_request.paths;
        const publishPaths = publish.on.push.paths;
        expect(paths[0]).toBe('**');
        expect(publishPaths[0]).toBe('**');
        expect(publish.on.push['paths-ignore']).toBeUndefined();
        expect(paths.slice(paths.findIndex(entry => entry.startsWith('!')) + 1).filter(entry => !entry.startsWith('!'))).toEqual(expect.arrayContaining([
            '.github/workflows/docker-smoke.yml',
            '.github/workflows/docker-publish.yml',
        ]));

        // Both filters must treat every file alike, apart from the two workflow files that only the smoke filter re-includes.
        const smokeOnly = new Set(['.github/workflows/docker-smoke.yml', '.github/workflows/docker-publish.yml']);
        const samples = [
            'README.md', 'docs/guide.md', 'docs/deep/page.md', 'screenshots/ui.webp', 'assets-src/art/icon.png', 'tests/unit.test.js', '.github/workflows/ci.yml', '.github/pull_request_template.md',
            'src/server-main.js', 'public/index.html', 'public/scripts/readme.md', 'public/lib/pkg/README.md', 'default/content/notes.md',
            'default/content/index.json', 'package.json', 'Dockerfile', 'scripts/docker-smoke.js', 'plugins/notes.md',
            ...smokeOnly,
        ];
        const differing = samples.filter(file => runsFor(paths, file) !== runsFor(publishPaths, file));
        expect(differing.sort()).toEqual([...smokeOnly].sort());
        for (const file of smokeOnly) {
            expect([file, runsFor(paths, file)]).toEqual([file, true]);
        }
        // Markdown is skipped unless the image ships it.
        for (const shipped of ['public/scripts/readme.md', 'public/lib/pkg/README.md', 'default/content/notes.md']) {
            expect([shipped, runsFor(publishPaths, shipped)]).toEqual([shipped, true]);
        }
        for (const skipped of ['README.md', 'docs/guide.md', 'screenshots/ui.webp', 'assets-src/art/icon.png', 'plugins/notes.md', '.github/pull_request_template.md']) {
            expect([skipped, runsFor(publishPaths, skipped)]).toEqual([skipped, false]);
        }

        const job = workflow.jobs['docker-smoke'];
        expect(job).toBeDefined();
        expect(job.needs).toBeUndefined();

        const buildStep = job.steps.find(step => step.uses?.startsWith('docker/build-push-action@'));
        expect(buildStep.with.platforms).toBe('linux/amd64');
        expect(buildStep.with.load).toBe(true);
        expect(buildStep.with.push).toBe(false);
        expect(buildStep.with.tags).toBe('sillybunny:smoke');

        const smokeStep = job.steps.find(step => step.run?.includes('scripts/docker-smoke.js'));
        expect(smokeStep.run).toContain('sillybunny:smoke');

        const knownRefs = new Set([
            ...extractActionRefs(publishSource),
            ...extractActionRefs(prChecksSource),
        ]);
        const smokeRefs = extractActionRefs(smokeSource);
        expect(smokeRefs.length).toBeGreaterThan(0);
        for (const reference of smokeRefs) {
            expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
            expect(knownRefs.has(reference)).toBe(true);
        }
    });

    test('docker-smoke.yml runs the native arm64 smoke only when the image build changes', () => {
        const workflow = parseYaml(fs.readFileSync(dockerSmokeWorkflowPath, 'utf8'));
        const armJob = workflow.jobs['docker-smoke-arm64'];
        expect(armJob['runs-on']).toMatch(/arm/);
        expect(armJob.needs).toEqual(['arm64-changes']);
        expect(armJob.if).toContain('needs.arm64-changes.outputs.arm64');

        const buildStep = armJob.steps.find(step => step.uses?.startsWith('docker/build-push-action@'));
        expect(buildStep.with.platforms).toBe('linux/arm64');
        expect(buildStep.with.push).toBe(false);
        expect(armJob.steps.some(step => step.run?.includes('scripts/docker-smoke.js'))).toBe(true);

        const changesStep = workflow.jobs['arm64-changes'].steps.find(step => step.id === 'scope');
        expect(changesStep.uses).toBeUndefined();
        for (const trigger of ['Dockerfile', 'docker/', '.dockerignore']) {
            expect(changesStep.run).toContain(trigger);
        }
        expect(changesStep.env.BASE_SHA).toBe('${{ github.event.pull_request.base.sha }}');
        expect(changesStep.run).toMatch(/arm64=true/);
    });
});
