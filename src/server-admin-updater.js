import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';

import { sync as commandExistsSync } from 'command-exists';
import { simpleGit } from 'simple-git';

import { ANDROID_APP_UPDATE_REQUIRED, checkAndroidAppGate, getAndroidAppGitOptions, inspectAndroidAppGate, isAndroidApp } from './android-app-gate.js';
import { getInstallType, hasOwnGitCheckout, INSTALL_TYPE } from './install-type.js';
import { getNpmCommand } from './npm-launcher.js';
import { isBunRuntime, isNativeTermuxEnvironment } from './runtime.js';
import { createAutoStash } from './server-admin-auto-stash.js';
import {
    getBranchDisplayNames,
    getGeneratedInstallChangePaths,
    getRemoteBranchesFromSummary,
    getStatusDisplayBranch,
    isGitRepository,
    isRuntimeBranch,
    NON_GIT_REPOSITORY_MESSAGE,
    resolveRemoteBranchName,
} from './server-admin-git.js';
import { parseOptionalBoolean } from './server-admin-input.js';
import { serverDirectory } from './server-directory.js';
import { takeUpdateNews } from './sillybunny-update-check.js';
import { requireAdminMiddleware } from './users.js';
import { getConfigValue, getVersion } from './util.js';

const GIT_OPTIONS = Object.freeze({
    timeout: { block: 10 * 60 * 1000 },
    // Keep update-time git from detaching background maintenance: under Bun
    // builds before 1.4.0 on Windows a detached child inherits the listen
    // socket handle and keeps the port bound across the restart (#710,
    // oven-sh/bun#36936).
    config: ['gc.auto=0', 'maintenance.auto=false'],
    ...getAndroidAppGitOptions(),
});

function toTrimmedString(value) {
    return String(value ?? '').trim();
}

function truncateOutput(value, maxLength = 6000) {
    const text = String(value ?? '').trim();
    if (text.length <= maxLength) {
        return text;
    }

    return `${text.slice(0, maxLength - 1).trimEnd()}\n…`;
}

async function restoreGeneratedInstallFileChanges(git, gitStatus) {
    const generatedPaths = getGeneratedInstallChangePaths(gitStatus?.files);

    if (!generatedPaths.length) {
        return gitStatus;
    }

    try {
        await git.raw(['restore', '--staged', '--worktree', '--', ...generatedPaths]);
    } catch {
        await git.raw(['reset', 'HEAD', '--', ...generatedPaths]);
        await git.raw(['checkout', '--', ...generatedPaths]);
    }

    // Windows launchers can rewrite install metadata while recovering from stale Bun locks.
    console.info(`Restored generated install file changes before checking for updates: ${generatedPaths.join(', ')}.`);

    return await git.status();
}

async function runCommand(command, args, options = {}) {
    return await new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: serverDirectory,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            ...options,
        });

        let stdout = '';
        let stderr = '';

        child.stdout?.on('data', chunk => {
            stdout += String(chunk);
        });

        child.stderr?.on('data', chunk => {
            stderr += String(chunk);
        });

        child.once('error', reject);
        child.once('close', code => {
            if (code === 0) {
                resolve({ stdout, stderr });
                return;
            }

            const output = truncateOutput(stderr || stdout || `Command failed with exit code ${code}.`);
            const error = Object.assign(new Error(output), { code, stdout, stderr });
            reject(error);
        });
    });
}

function getInstallCommand({ directory, commandExists, bunRuntime, env = process.env }) {
    const bunLockPath = path.join(directory, 'bun.lock');
    const packageLockPath = path.join(directory, 'package-lock.json');

    // Android APK runs dedicated Pure Bun or dedicated Node; Bun keeps .npmrc-equivalent guards and the copyfile backend.
    if (env?.SILLYBUNNY_ANDROID_APP === '1') {
        if (bunRuntime && fs.existsSync(bunLockPath) && commandExists('bun')) {
            return {
                command: 'bun',
                args: [
                    'install',
                    '--frozen-lockfile',
                    '--production',
                    '--ignore-scripts',
                    '--minimum-release-age=604800',
                    '--backend=copyfile',
                    '--no-progress',
                    '--no-summary',
                ],
            };
        }

        if (fs.existsSync(packageLockPath) && commandExists('npm')) {
            return {
                command: 'npm',
                args: ['ci', '--no-audit', '--no-fund', '--omit=dev'],
            };
        }

        return null;
    }

    const preferNodeInstall = isNativeTermuxEnvironment() && !bunRuntime;

    if (!preferNodeInstall && (bunRuntime || fs.existsSync(bunLockPath)) && commandExists('bun')) {
        return {
            command: 'bun',
            args: ['install'],
        };
    }

    if (fs.existsSync(packageLockPath) && commandExists('npm')) {
        return {
            command: 'npm',
            args: ['ci', '--no-audit', '--no-fund', '--omit=dev'],
        };
    }

    return null;
}

/**
 * Returns the command that runs an install command without a shell.
 * @param {{ command: string, args: string[] }} installCommand
 * @param {{ platform: NodeJS.Platform, env: NodeJS.ProcessEnv, bunRuntime: boolean }} options
 * @returns {{ command: string, args: string[] }}
 */
function getInstallSpawnCommand(installCommand, { platform, env, bunRuntime }) {
    // Node on Windows needs npm-cli.js; Bun resolves npm.cmd without a shell.
    if (installCommand.command === 'npm' && platform === 'win32' && !bunRuntime) {
        return getNpmCommand(installCommand.args, { env, platform });
    }

    return installCommand;
}

/**
 * Installs dependencies after a self-update merge.
 * The returned command is the install command shown in the admin UI, not the spawned executable.
 * @param {object} [options] Injectable for tests.
 * @param {string} [options.directory] Checkout to install into.
 * @param {NodeJS.Platform} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {boolean} [options.bunRuntime] Whether the server runs under Bun.
 * @param {(command: string) => boolean} [options.commandExists]
 * @param {typeof runCommand} [options.run]
 * @returns {Promise<{ command: string, stdout: string, stderr: string } | null>} null when no install command applies.
 */
export async function installUpdateDependencies({
    directory = serverDirectory,
    platform = process.platform,
    env = process.env,
    bunRuntime = isBunRuntime(),
    commandExists = commandExistsSync,
    run = runCommand,
} = {}) {
    const installCommand = getInstallCommand({ directory, commandExists, bunRuntime, env });

    if (!installCommand) {
        return null;
    }

    const restorePackageLockAfterInstall = installCommand.command === 'npm'
        && installCommand.args.includes('ci')
        && commandExists('git')
        && fs.existsSync(path.join(directory, 'package-lock.json'));
    const spawnCommand = getInstallSpawnCommand(installCommand, { platform, env, bunRuntime });
    const result = await run(spawnCommand.command, spawnCommand.args, { cwd: directory, env });

    if (restorePackageLockAfterInstall) {
        await run('git', ['restore', '--', 'package-lock.json'], { cwd: directory, env }).catch(() => null);
    }

    // npm ci wipes node_modules/ (including .sillybunny-dependencies.json), so on Android
    // clean npm caches, prune non-runtime artifacts, re-mark dependency state, and run server-init so
    // the next cold boot can start offline without triggering another destructive npm ci.
    if (env.SILLYBUNNY_ANDROID_APP === '1' && installCommand.command === 'npm' && installCommand.args.includes('ci')) {
        const cacheTargets = [];
        if (env.HOME) {
            cacheTargets.push(path.join(env.HOME, '.npm'));
        }
        const tmpCacheBase = env.TMPDIR || (env.HOME ? path.join(env.HOME, '.cache') : '');
        if (tmpCacheBase) {
            cacheTargets.push(path.join(tmpCacheBase, 'npm-cache'));
        }
        for (const cachePath of cacheTargets) {
            await fs.promises.rm(cachePath, { recursive: true, force: true }).catch(() => null);
        }

        const pruneScript = path.join(directory, 'scripts', 'prune-android-node-modules.js');
        if (fs.existsSync(pruneScript)) {
            await run(process.execPath, [pruneScript, '--node-modules', path.join(directory, 'node_modules')], { cwd: directory, env }).catch(() => null);
        }

        const dependencyStateScript = path.join(directory, 'scripts', 'dependency-state.js');
        if (fs.existsSync(dependencyStateScript)) {
            await run(process.execPath, [dependencyStateScript, 'mark', 'node-production'], { cwd: directory, env }).catch(() => null);
        }

        const serverInitScript = path.join(directory, 'src', 'server-init.js');
        if (fs.existsSync(serverInitScript)) {
            await run(process.execPath, [serverInitScript], { cwd: directory, env }).catch(() => null);
        }
    }

    return {
        command: [installCommand.command, ...installCommand.args].join(' '),
        stdout: result.stdout,
        stderr: result.stderr,
    };
}

export async function getRepositoryStatus() {
    const status = {
        supported: false,
        isRepo: false,
        branch: '',
        trackingBranch: '',
        currentCommit: '',
        remoteCommit: '',
        displayBranch: '',
        ahead: 0,
        behind: 0,
        hasLocalChanges: false,
        changedFiles: [],
        changedFilesCount: 0,
        canUpdate: false,
        message: '',
    };

    if (!commandExistsSync('git')) {
        status.message = 'Git is not available in this environment.';
        return status;
    }

    status.supported = true;

    const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
    const isRepo = await isGitRepository(git, hasOwnGitCheckout(serverDirectory));

    if (!isRepo) {
        status.message = NON_GIT_REPOSITORY_MESSAGE;
        return status;
    }

    status.isRepo = true;
    status.branch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));
    status.currentCommit = toTrimmedString(await git.revparse(['--short', 'HEAD']).catch(() => ''));

    const gitStatus = await restoreGeneratedInstallFileChanges(git, await git.status());
    status.hasLocalChanges = !gitStatus.isClean();
    status.changedFilesCount = gitStatus.files.length;
    status.changedFiles = gitStatus.files.slice(0, 12).map(file => ({
        path: file.path,
        index: file.index,
        workingDir: file.working_dir,
    }));

    const trackingBranch = toTrimmedString(await git.revparse(['--abbrev-ref', '@{u}']).catch(() => ''));
    status.trackingBranch = trackingBranch;
    status.displayBranch = getStatusDisplayBranch(status.branch, trackingBranch);

    if (!trackingBranch) {
        status.message = 'This branch is not tracking an upstream remote.';
        return status;
    }

    await git.fetch();

    const [aheadRaw = '0', behindRaw = '0'] = (await git.raw(['rev-list', '--left-right', '--count', `HEAD...${trackingBranch}`]))
        .trim()
        .split(/\s+/);

    status.ahead = Number(aheadRaw) || 0;
    status.behind = Number(behindRaw) || 0;
    status.remoteCommit = toTrimmedString(await git.revparse(['--short', trackingBranch]).catch(() => ''));
    const autoStashForStatus = getConfigValue('autoStashBeforePull', false, 'boolean');
    status.canUpdate = status.behind > 0 && status.ahead === 0 && (!status.hasLocalChanges || autoStashForStatus);
    status.autoStash = autoStashForStatus;

    if (status.behind > 0 && status.ahead > 0) {
        status.message = 'This branch has diverged from upstream and needs manual Git resolution.';
    } else if (status.hasLocalChanges && !autoStashForStatus) {
        status.message = 'Local changes are present, so auto-update is blocked to protect your work.';
    } else if (status.hasLocalChanges && autoStashForStatus) {
        status.message = `Local changes will be auto-stashed before updating. ${status.behind} upstream commit${status.behind === 1 ? '' : 's'} available.`;
    } else if (status.behind > 0) {
        status.message = `${status.behind} upstream commit${status.behind === 1 ? '' : 's'} available.`;
    } else if (status.ahead > 0) {
        status.message = 'This branch is ahead of upstream, likely because of local bundle patches.';
    } else {
        status.message = 'Already up to date.';
    }

    return status;
}

/** A check that nobody waits for gives up on a slow network, because it holds back the user's own git tasks. */
const UPDATE_CHECK_TIMEOUT_MS = 30_000;

/**
 * Looks for an update that the Update button can install now, and leaves the working tree alone. What blocks an update stands on
 * the Server page.
 * @param {{ isFetchDue: boolean }} options Without a fetch it looks at what the last one brought.
 * @returns {Promise<import('./sillybunny-update-check.js').AvailableUpdate|null>} `version` is empty when it is the installed one.
 */
async function getAvailableUpdate({ isFetchDue }) {
    if (getInstallType() !== INSTALL_TYPE.GIT || !commandExistsSync('git')) {
        return null;
    }
    const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS, timeout: { block: UPDATE_CHECK_TIMEOUT_MS } });
    if (!await isGitRepository(git, hasOwnGitCheckout(serverDirectory))) {
        return null;
    }
    const trackingBranch = toTrimmedString(await git.revparse(['--abbrev-ref', '@{u}']).catch(() => ''));
    if (!trackingBranch) {
        return null;
    }
    if (isFetchDue) {
        await git.fetch();
    }
    const [ahead, behind] = (await git.raw(['rev-list', '--left-right', '--count', `HEAD...${trackingBranch}`])).trim().split(/\s+/).map(Number);
    if (ahead > 0 || !(behind > 0)) {
        return null;
    }
    // An update puts the files back that the launchers rewrite, so they block nothing.
    const { files } = await git.status();
    const isBlockedByChanges = files.length > 0 && !getGeneratedInstallChangePaths(files).length && !getConfigValue('autoStashBeforePull', false, 'boolean');
    if (isBlockedByChanges || (await inspectAndroidAppGate(git, { ref: trackingBranch })).blocked) {
        return null;
    }
    const [commit, version] = await Promise.all([
        git.revparse([trackingBranch]),
        git.show([`${trackingBranch}:package.json`]).then(text => String(JSON.parse(text).version ?? '')).catch(() => ''),
    ]);
    const { pkgVersion } = await getVersion();
    return { commit: toTrimmedString(commit), changes: behind, version: version === pkgVersion ? '' : version };
}

function isSafeGitBranchName(branch) {
    if (!branch || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.')) {
        return false;
    }
    if (branch === '@' || branch.includes('..') || branch.includes('@{') || branch.includes('//')) {
        return false;
    }
    if (/[\u0000-\u0020\u007f~^:?*[\\]/.test(branch)) {
        return false;
    }
    return !branch.split('/').some(segment => segment.length === 0 || segment.startsWith('.') || segment.endsWith('.lock'));
}

const GIT_RUN_BUSY_MESSAGE = 'Another update, branch switch or status check is running. Try again in a moment.';
// The exit follows a scheduled restart after about 200 ms, and `requestGracefulExit()` forces it within 10 s.
const RESTART_GATE_HOLD_MS = 30_000;
let taskRunning = false;
let restartHold = false;
let restartHoldTimer = null;

/**
 * Runs one git task at a time: an update, a branch switch, a branch list or a status check. Each of them can take
 * `index.lock`, and the first two stash and restore the one working tree. The list and the status check hold the gate
 * across their `git fetch`, so an update that starts during a slow fetch gets 409.
 * After a restart is scheduled the gate stays closed, because the process exits shortly after the reply and must not
 * start another stash before that. The hold ends by itself, so a process that does not exit cannot stay closed for good.
 * @template T
 * @param {() => Promise<T>} task
 * @param {() => T} onBusy
 * @returns {Promise<T>}
 */
export async function runExclusiveGitTask(task, onBusy) {
    if (taskRunning || restartHold) {
        return onBusy();
    }
    taskRunning = true;
    try {
        return await task();
    } finally {
        taskRunning = false;
    }
}

export function sendGitRunBusy(response) {
    return response.status(409).json({ error: GIT_RUN_BUSY_MESSAGE });
}

function holdGitGateForRestart() {
    restartHold = true;
    clearTimeout(restartHoldTimer);
    restartHoldTimer = setTimeout(() => {
        restartHold = false;
    }, RESTART_GATE_HOLD_MS);
    restartHoldTimer.unref?.();
}

/** Opens the gate again at once. Only tests need this; a real process exits or waits out the hold. */
export function resetGitRunGateForTests() {
    taskRunning = false;
    restartHold = false;
    clearTimeout(restartHoldTimer);
}

/**
 * @param {import('express').Router} router
 * @param {{ scheduleRestart: (response: import('express').Response, options?: { reloadSupervisor?: boolean }) => void }} deps
 */
export function registerServerAdminUpdaterRoutes(router, { scheduleRestart }) {
    const exclusiveGitRun = handler => (request, response) => runExclusiveGitTask(() => handler(request, response), () => sendGitRunBusy(response));
    const scheduleGitRestart = (response, options) => {
        holdGitGateForRestart();
        scheduleRestart(response, options);
    };

    // Each open page of an administrator asks about once an hour. The server asks GitHub once a day.
    router.post('/available-update', requireAdminMiddleware, exclusiveGitRun(async (request, response) => {
        try {
            response.json({ update: await takeUpdateNews(request.user.profile.handle, getAvailableUpdate) });
        } catch (error) {
            console.warn('Could not look for a SillyBunny update:', error.message);
            response.sendStatus(502);
        }
    }));

    router.post('/update', requireAdminMiddleware, exclusiveGitRun(async (_request, response) => {
        let git = null;
        const autoStashPopper = createAutoStash(() => git);
        try {
            const repository = await getRepositoryStatus();

            if (!repository.supported) {
                return response.status(400).json({ error: repository.message || 'Git updates are unavailable in this environment.' });
            }

            if (!repository.isRepo) {
                return response.status(400).json({ error: repository.message || NON_GIT_REPOSITORY_MESSAGE });
            }

            if (!repository.trackingBranch) {
                return response.status(409).json({ error: repository.message || 'This branch is not tracking an upstream remote.', repository });
            }

            const autoStash = getConfigValue('autoStashBeforePull', false, 'boolean');
            git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });

            if (repository.hasLocalChanges) {
                if (!autoStash) {
                    return response.status(409).json({ error: repository.message || 'Local changes are present, so auto-update is blocked.', repository });
                }
                try {
                    if (await autoStashPopper.push(git, 'SillyBunny auto-stash before update')) {
                        console.info('Local changes, including untracked files, stashed before update.');
                    }
                } catch (stashError) {
                    console.error('Failed to stash local changes.', stashError);
                    // Git can fail after it wrote the entry, with part of the tree already cleaned.
                    await autoStashPopper.popOnce('after the stash failed');
                    return response.status(500).json({
                        error: 'Failed to stash local changes: ' + stashError.message,
                        stashed: autoStashPopper.wasStashed(),
                        stashPopWarning: autoStashPopper.getWarning(),
                    });
                }
            }

            if (repository.ahead > 0 && repository.behind > 0) {
                await autoStashPopper.popOnce('after diverged-branch update stop');
                return response.status(409).json({
                    error: repository.message || 'This branch has diverged from upstream.',
                    repository,
                    stashed: autoStashPopper.wasStashed(),
                    stashPopWarning: autoStashPopper.getWarning(),
                });
            }

            if (repository.behind === 0) {
                await autoStashPopper.popOnce('after no-op update');
                return response.json({
                    updated: false,
                    restarting: false,
                    stashed: autoStashPopper.wasStashed(),
                    stashPopWarning: autoStashPopper.getWarning(),
                    message: `Already up to date on ${repository.branch || 'current branch'} tracking ${repository.trackingBranch}.`,
                    repository,
                });
            }

            await git.fetch();

            const androidAppGate = await checkAndroidAppGate(git, { ref: repository.trackingBranch, branch: repository.branch });
            if (androidAppGate.blocked) {
                await autoStashPopper.popOnce('after the Android app update gate stopped the update');
                return response.status(409).json({
                    error: 'This SillyBunny update requires a newer version of the Android app. Update the SillyBunny APK first, and try again.',
                    code: ANDROID_APP_UPDATE_REQUIRED,
                    required: androidAppGate.required,
                    installed: androidAppGate.installed,
                    reason: androidAppGate.reason,
                    repository,
                    stashed: autoStashPopper.wasStashed(),
                    stashPopWarning: autoStashPopper.getWarning(),
                });
            }

            // Merge the checked APK commit even if a concurrent fetch moves the ref.
            await git.raw(['merge', '--ff-only', androidAppGate.commit ?? repository.trackingBranch]);

            await autoStashPopper.popOnce('after update');
            autoStashPopper.assertSafeToRestart();

            const install = await installUpdateDependencies();

            const nextRepository = await getRepositoryStatus();
            const nextVersion = await getVersion();

            scheduleGitRestart(response, { reloadSupervisor: true });

            const stashPopWarning = autoStashPopper.getWarning();
            response.status(202).json({
                updated: true,
                restarting: true,
                stashed: autoStashPopper.wasStashed(),
                stashPopWarning,
                message: stashPopWarning || `Update applied from ${repository.trackingBranch}. Restarting SillyBunny now.`,
                version: nextVersion,
                repository: nextRepository,
                install: install ? {
                    command: install.command,
                    stdout: truncateOutput(install.stdout),
                    stderr: truncateOutput(install.stderr),
                } : null,
            });
        } catch (error) {
            console.error('Failed to update SillyBunny.', error);
            await autoStashPopper.popOnce('after update failure');
            response.status(500).json({
                error: error.message || 'Failed to update SillyBunny.',
                stashed: autoStashPopper.wasStashed(),
                stashPopWarning: autoStashPopper.getWarning(),
            });
        }
    }));

    router.post('/branches', requireAdminMiddleware, exclusiveGitRun(async (_request, response) => {
        try {
            if (!commandExistsSync('git')) {
                return response.status(400).json({ error: 'Git is not available in this environment.' });
            }

            const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
            const isRepo = await isGitRepository(git, hasOwnGitCheckout(serverDirectory));

            if (!isRepo) {
                return response.status(400).json({ error: NON_GIT_REPOSITORY_MESSAGE });
            }

            const currentBranch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));
            const trackingBranch = toTrimmedString(await git.revparse(['--abbrev-ref', '@{u}']).catch(() => ''));
            const displayBranch = getStatusDisplayBranch(currentBranch, trackingBranch);

            await git.fetch(['--all', '--prune']);
            const branchSummary = await git.branch(['-r']);
            const branches = getBranchDisplayNames(getRemoteBranchesFromSummary(branchSummary));

            response.json({
                currentBranch,
                displayBranch,
                branches,
            });
        } catch (error) {
            console.error('Failed to list branches.', error);
            response.status(500).json({ error: error.message || 'Failed to list branches.' });
        }
    }));

    router.post('/switch-branch', requireAdminMiddleware, exclusiveGitRun(async (request, response) => {
        let git = null;
        const autoStashPopper = createAutoStash(() => git);
        try {
            if (request.body !== undefined && (request.body === null || typeof request.body !== 'object' || Array.isArray(request.body))) {
                return response.status(400).json({ error: 'Request body must be a JSON object.' });
            }

            const rawBranch = request.body?.branch;
            if (rawBranch !== undefined && rawBranch !== null && typeof rawBranch !== 'string') {
                return response.status(400).json({ error: 'Branch name must be a string.' });
            }

            const branch = typeof rawBranch === 'string' ? rawBranch.trim() : '';
            const autoStash = parseOptionalBoolean(request.body?.autoStash, 'autoStash', false);

            if (!branch) {
                return response.status(400).json({ error: 'Branch name is required.' });
            }

            if (!isSafeGitBranchName(branch)) {
                return response.status(400).json({ error: 'Invalid branch name.' });
            }

            if (!commandExistsSync('git')) {
                return response.status(400).json({ error: 'Git is not available in this environment.' });
            }

            git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
            const isRepo = await isGitRepository(git, hasOwnGitCheckout(serverDirectory));

            if (!isRepo) {
                return response.status(400).json({ error: NON_GIT_REPOSITORY_MESSAGE });
            }

            const gitStatus = await git.status();
            const hasLocalChanges = !gitStatus.isClean();

            if (hasLocalChanges && !autoStash) {
                return response.status(400).json({
                    error: 'You have local changes. Enable auto-stash or commit/discard your changes first.',
                    hasLocalChanges: true,
                    changedFiles: gitStatus.files.slice(0, 10).map(f => f.path),
                });
            }

            if (hasLocalChanges && autoStash) {
                await autoStashPopper.push(git, `Auto-stash before switching to ${branch}`);
            }

            let branchSummary = await git.branch(['-r']);
            let remoteBranches = getRemoteBranchesFromSummary(branchSummary);
            let remoteBranch = resolveRemoteBranchName(remoteBranches, branch);

            if (!remoteBranch) {
                await git.fetch(['--all', '--prune']);
                branchSummary = await git.branch(['-r']);
                remoteBranches = getRemoteBranchesFromSummary(branchSummary);
                remoteBranch = resolveRemoteBranchName(remoteBranches, branch);
            }

            const currentBranch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));
            const useRuntimeBranch = Boolean(remoteBranch && isRuntimeBranch(currentBranch));
            const androidApp = isAndroidApp();
            // Non-runtime checkout prefers an existing local branch over origin/<branch>, so gate the local commit when it exists.
            const hasLocalBranch = androidApp && !useRuntimeBranch
                ? Boolean(await git.revparse(['--verify', `refs/heads/${branch}`]).catch(() => ''))
                : false;
            const gateRef = hasLocalBranch ? `refs/heads/${branch}` : (remoteBranch || branch);

            const androidAppGate = await checkAndroidAppGate(git, { ref: gateRef, branch: currentBranch });
            if (androidAppGate.blocked) {
                await autoStashPopper.popOnce('after the Android app update gate stopped the branch switch');
                return response.status(409).json({
                    error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.',
                    code: ANDROID_APP_UPDATE_REQUIRED,
                    required: androidAppGate.required,
                    installed: androidAppGate.installed,
                    reason: androidAppGate.reason,
                    branch,
                    stashed: autoStashPopper.wasStashed(),
                    stashPopWarning: autoStashPopper.getWarning(),
                });
            }

            if (useRuntimeBranch) {
                // Keep runtime APK checkouts pinned to the checked commit.
                await git.raw(['checkout', '-B', currentBranch, androidAppGate.commit ?? remoteBranch]);
                await git.raw(['branch', `--set-upstream-to=${remoteBranch}`, currentBranch]);
            } else if (androidApp) {
                // Pin non-runtime APK checkouts to the exact commit approved by the Android gate.
                if (hasLocalBranch) {
                    await git.raw(['checkout', '-B', branch, androidAppGate.commit]);
                } else if (remoteBranch && remoteBranch !== branch) {
                    await git.raw(['checkout', '-b', branch, androidAppGate.commit]);
                    await git.raw(['branch', `--set-upstream-to=${remoteBranch}`, branch]);
                } else {
                    await git.raw(['checkout', '--detach', androidAppGate.commit]);
                }
            } else {
                // Without a branch of this name, `git checkout <name>` can restore a tracked file of that name instead.
                const branchExists = Boolean(remoteBranch)
                    || Boolean(await git.revparse(['--verify', '--quiet', `refs/heads/${branch}`]).catch(() => ''));
                if (!branchExists) {
                    await autoStashPopper.popOnce('after the branch was not found');
                    return response.status(404).json({
                        error: `Branch "${branch}" was not found.`,
                        branch,
                        stashed: autoStashPopper.wasStashed(),
                        stashPopWarning: autoStashPopper.getWarning(),
                    });
                }
                await git.checkout([branch, '--']);
            }

            await autoStashPopper.popOnce('after switching branch');
            autoStashPopper.assertSafeToRestart();

            scheduleGitRestart(response, { reloadSupervisor: true });

            const stashed = autoStashPopper.wasStashed();
            const stashPopWarning = autoStashPopper.getWarning();
            response.status(202).json({
                ok: true,
                branch,
                stashed,
                stashRestored: stashed && autoStashPopper.wasRestored(),
                stashPopWarning,
                restarting: true,
                message: `Switched to branch "${branch}". Restarting SillyBunny now.`,
            });
        } catch (error) {
            await autoStashPopper.popOnce('after switching branch failed');
            console.error('Failed to switch branch.', error);
            response.status(error.status || 500).json({
                error: error.message || 'Failed to switch branch.',
                stashed: autoStashPopper.wasStashed(),
                stashPopWarning: autoStashPopper.getWarning(),
            });
        }
    }));
}
