import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { areSameCanonicalPath } from './server-plugin-manager.js';
import {
    applyServerPluginRelease,
    discardPreparedServerPluginRelease,
    discardQueuedServerPluginRelease,
    finalizeServerPluginRelease,
    recoverInterruptedServerPluginUpdates,
    rollbackServerPluginRelease,
    validateServerPluginUpdatePayload,
} from './server-plugin-update-helper.js';
import {
    SERVER_PLUGIN_UPDATE_CANCEL_MESSAGE,
    SERVER_PLUGIN_UPDATE_PREPARE_MESSAGE,
    SERVER_PLUGIN_UPDATE_RESPONSE_MESSAGE,
    SERVER_PLUGIN_UPDATE_SUPERVISOR_API_ENV,
    SERVER_PLUGIN_UPDATE_SUPERVISOR_API_VERSION,
    SERVER_STARTUP_READY_MESSAGE,
} from './server-plugin-update-ipc.js';
import { serverDirectory } from './server-directory.js';

export const RESTART_EXIT_CODE = 75;
export const SERVER_PLUGIN_UPDATE_EXIT_CODE = 76;
export const SUPERVISOR_RELOAD_EXIT_CODE = 77;
export const SERVER_CRASH_EXIT_CODE = 1;
export const SUPERVISED_ENV = 'SILLYBUNNY_SUPERVISED';
export const LAUNCHER_ENV = 'SILLYBUNNY_LAUNCHER';
const ANDROID_APP_ENV = 'SILLYBUNNY_ANDROID_APP';
const SERVER_PLUGINS_ENV = 'SILLYTAVERN_ENABLESERVERPLUGINS';
export const SUPERVISOR_SHUTDOWN_MESSAGE = 'sillybunny:shutdown';
export const SUPERVISOR_FORCE_KILL_TIMEOUT_MS = 5000;
const SERVER_PLUGIN_ACTIVATION_TIMEOUT_MS = 150_000;
export const SERVER_PLUGIN_PREPARE_LEASE_MS = 2 * 60_000;
export const SUPERVISOR_CRASH_RESTART_DELAY_MS = 1000;
export const SUPERVISOR_CRASH_RESTART_LIMIT = 5;
export const SUPERVISOR_CRASH_WINDOW_MS = 10 * 60_000;

function samePluginDirectoryPath(reportedPath, expectedPath) {
    if (areSameCanonicalPath(reportedPath, expectedPath)) {
        return true;
    }
    const trimmedReported = typeof reportedPath === 'string' ? reportedPath.trim() : '';
    const trimmedExpected = typeof expectedPath === 'string' ? expectedPath.trim() : '';
    if (!trimmedReported || !trimmedExpected) {
        return false;
    }
    const resolvedReported = path.resolve(trimmedReported);
    const resolvedExpected = path.resolve(trimmedExpected);
    return process.platform === 'win32'
        ? resolvedReported.toLowerCase() === resolvedExpected.toLowerCase()
        : resolvedReported === resolvedExpected;
}

function createTimeout(ms, value) {
    let timer;
    const promise = new Promise(resolve => {
        timer = setTimeout(() => resolve(value), ms);
        timer.unref?.();
    });
    return { promise, cancel: () => clearTimeout(timer) };
}

async function stopChildForRollback(child, exitPromise) {
    if (child.exitCode !== null) {
        return;
    }

    try {
        if (typeof child.send === 'function' && child.connected !== false) {
            child.send(SUPERVISOR_SHUTDOWN_MESSAGE, () => { });
        } else {
            child.kill('SIGKILL');
        }
    } catch {
        child.kill('SIGKILL');
    }

    const gracefulTimeout = createTimeout(SUPERVISOR_FORCE_KILL_TIMEOUT_MS, null);
    const gracefulExit = await Promise.race([exitPromise, gracefulTimeout.promise]);
    gracefulTimeout.cancel();
    if (gracefulExit) {
        return;
    }

    child.kill('SIGKILL');
    const forceTimeout = createTimeout(SUPERVISOR_FORCE_KILL_TIMEOUT_MS, null);
    const forcedExit = await Promise.race([exitPromise, forceTimeout.promise]);
    forceTimeout.cancel();
    if (!forcedExit) {
        throw new Error('Updated server process did not exit for plugin rollback.');
    }
}

function parseConfigBoolean(rawValue) {
    const trimmed = String(rawValue ?? '').trim();
    if (trimmed.length === 0) {
        // Fail safe: an empty inline value may start a multi-line YAML scalar (e.g. `enableServerPlugins:\n  true`).
        return true;
    }

    let unquoted = trimmed;
    const isQuoted = (unquoted.startsWith('"') && unquoted.endsWith('"'))
        || (unquoted.startsWith('\'') && unquoted.endsWith('\''));
    if (isQuoted) {
        unquoted = unquoted.slice(1, -1).trim();
    } else {
        // Strip unquoted trailing YAML comment.
        const commentIndex = unquoted.search(/(?:^|\s)#/);
        if (commentIndex >= 0) {
            unquoted = unquoted.slice(0, commentIndex).trim();
        }
        if (unquoted.length === 0) {
            // Comment-only inline value may precede a multi-line YAML value; fail safe.
            return true;
        }
    }

    const lowered = unquoted.toLowerCase();
    if ((isQuoted && lowered === '') || lowered === 'false' || lowered === 'null' || lowered === '~') {
        return false;
    }

    // Fail safe: treat 'true' and any non-false / complex YAML expression as enabled so the supervisor stays active.
    return true;
}

function resolveConfigPathFromArgv(argv, defaultConfigPath) {
    if (!Array.isArray(argv)) {
        return defaultConfigPath;
    }

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === '--global') {
            return null;
        }
        if (arg === '--configPath' && index + 1 < argv.length) {
            return path.resolve(argv[index + 1]);
        }
        if (typeof arg === 'string' && arg.startsWith('--configPath=')) {
            return path.resolve(arg.slice('--configPath='.length));
        }
    }

    return defaultConfigPath;
}

/**
 * Lightweight pre-startup check for `enableServerPlugins` so Android app mode can skip
 * spawning a second Node.js supervisor process when server plugins are disabled.
 * Fails safe to `true` on any unreadable or ambiguous config so plugin updates remain supervised.
 * @param {NodeJS.ProcessEnv} [env] Environment to inspect
 * @param {object} [options] Optional overrides for tests
 * @param {boolean} [options.enableServerPlugins] Explicit override
 * @param {string} [options.configPath] Explicit config.yaml path
 * @param {string[]} [options.argv] Process argv for `--configPath` / `--global`
 * @returns {boolean} True when server plugins are enabled or cannot be confirmed disabled
 */
function isServerPluginsEnabledForSupervisor(env = process.env, options = {}) {
    if (typeof options.enableServerPlugins === 'boolean') {
        return options.enableServerPlugins;
    }

    if (Object.prototype.hasOwnProperty.call(env, SERVER_PLUGINS_ENV)) {
        const envValue = env[SERVER_PLUGINS_ENV];
        if (typeof envValue === 'string') {
            const lowered = envValue.trim().toLowerCase();
            if (lowered === 'true') return true;
            if (lowered === 'false') return false;
        }
        return Boolean(envValue);
    }

    const defaultPath = path.join(serverDirectory, 'config.yaml');
    const configPath = options.configPath ?? resolveConfigPathFromArgv(options.argv ?? process.argv, defaultPath);
    if (!configPath) {
        return true;
    }

    try {
        const content = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
        let enabled = false;
        for (const line of content.split(/\r?\n/)) {
            const match = /^(?:enableServerPlugins|"enableServerPlugins"|'enableServerPlugins')[ \t]*:[ \t]*(.*)$/.exec(line);
            if (match) {
                enabled = parseConfigBoolean(match[1]);
            }
        }
        return enabled;
    } catch (error) {
        if (error?.code === 'ENOENT') {
            return false;
        }
        return true;
    }
}

/**
 * Whether this process should act as a supervisor instead of booting the server.
 * A supervised child must not supervise again. Launcher scripts may wrap this
 * supervisor so a host-code update can replace the supervisor itself.
 * In Android APK mode launched via `start.sh`, bypass the extra Node.js supervisor
 * process when server plugins are disabled (`start.sh` handles restart exit codes
 * and `ServerManager` handles crash restarts and graceful shutdown).
 * @param {NodeJS.ProcessEnv} [env] Environment to inspect
 * @param {object} [options] Optional overrides for tests
 * @returns {boolean} True when a supervisor loop should run
 */
export function shouldSupervise(env = process.env, options = {}) {
    if (env[SUPERVISED_ENV] === '1') {
        return false;
    }

    if (env[ANDROID_APP_ENV] === '1' && env[LAUNCHER_ENV] === '1') {
        return isServerPluginsEnabledForSupervisor(env, options);
    }

    return true;
}

/**
 * Runs the server as a supervised child and relaunches it whenever it exits
 * with the restart exit code. This makes the in-app "Restart server" action
 * work regardless of how the process was started (bun server.js, node
 * server.js, Docker, systemd) without relying on platform-specific detached
 * relaunch helpers.
 *
 * A child that reported startup and then exits with a non-zero code or a
 * signal, while no stop was requested, crashed. It is relaunched after
 * SUPERVISOR_CRASH_RESTART_DELAY_MS, which doubles with each crash restart
 * inside SUPERVISOR_CRASH_WINDOW_MS. A crash after SUPERVISOR_CRASH_RESTART_LIMIT
 * restarts inside that window ends the supervisor, so that a crash that repeats
 * after every start cannot loop forever. A child that fails before it reports
 * startup, for example on a bad config or a port in use, would fail the same way
 * again, so its exit code is passed on without a relaunch.
 * @param {object} [options] Dependency injection for tests
 * @param {string[]} [options.argv] Command line of this process
 * @param {string[]} [options.execArgv] Runtime flags to forward to the child
 * @param {typeof spawn} [options.spawnFn] Spawn implementation
 * @param {(code: number) => never} [options.exitFn] Exit implementation
 * @returns {Promise<never>} Never resolves; exits the process instead
 */
export async function runSupervisor({
    argv = process.argv,
    execArgv = process.execArgv ?? [],
    spawnFn = spawn,
    exitFn = process.exit,
    pluginUpdate = {
        apply: applyServerPluginRelease,
        discard: discardQueuedServerPluginRelease,
        discardPrepared: discardPreparedServerPluginRelease,
        finalize: finalizeServerPluginRelease,
        recover: recoverInterruptedServerPluginUpdates,
        rollback: rollbackServerPluginRelease,
        validate: validateServerPluginUpdatePayload,
    },
    activationTimeoutMs = SERVER_PLUGIN_ACTIVATION_TIMEOUT_MS,
    prepareLeaseMs = SERVER_PLUGIN_PREPARE_LEASE_MS,
    pluginsRoot = path.join(serverDirectory, 'plugins'),
} = {}) {
    let child = null;
    let shuttingDown = false;
    let forceKillTimer = null;
    let pendingPluginUpdate = null;
    let pendingPluginUpdateTimer = null;
    let activatingPluginUpdate = null;
    const crashRestartTimes = [];
    let endCrashRestartWait = null;

    const recoverPluginUpdates = () => {
        try {
            pluginUpdate.recover?.(pluginsRoot);
            return true;
        } catch (error) {
            console.error('[SillyBunny] Failed to recover an interrupted server plugin update.', error);
            return false;
        }
    };

    if (!recoverPluginUpdates()) {
        return exitFn(1);
    }

    const clearPendingPluginUpdate = () => {
        if (pendingPluginUpdateTimer) {
            clearTimeout(pendingPluginUpdateTimer);
            pendingPluginUpdateTimer = null;
        }
        pendingPluginUpdate = null;
    };

    const discardPreparedUpdate = update => {
        const discard = pluginUpdate.discardPrepared ?? pluginUpdate.discard;
        discard(update);
    };

    const leasePendingPluginUpdate = () => {
        if (pendingPluginUpdateTimer) {
            clearTimeout(pendingPluginUpdateTimer);
        }
        pendingPluginUpdateTimer = setTimeout(() => {
            const expired = pendingPluginUpdate;
            clearPendingPluginUpdate();
            if (!expired) {
                return;
            }
            try {
                discardPreparedUpdate(expired);
                console.warn(`[SillyBunny] Discarded expired server plugin update ${expired.transactionId}.`);
            } catch (error) {
                console.error('[SillyBunny] Failed to discard an expired server plugin update.', error);
            }
        }, prepareLeaseMs);
        pendingPluginUpdateTimer.unref?.();
    };

    const forceStopChild = () => {
        if (child && child.exitCode === null) {
            child.kill('SIGKILL');
        }
    };

    const requestShutdown = () => {
        shuttingDown = true;
        endCrashRestartWait?.();
        if (!child || child.exitCode !== null) {
            return;
        }

        forceKillTimer ??= setTimeout(forceStopChild, SUPERVISOR_FORCE_KILL_TIMEOUT_MS);
        forceKillTimer.unref?.();

        if (typeof child.send === 'function' && child.connected !== false) {
            try {
                child.send(SUPERVISOR_SHUTDOWN_MESSAGE, error => error && forceStopChild());
                return;
            } catch {
                // Fall through to the force-stop fallback.
            }
        }

        forceStopChild();
    };

    const takeCrashRestartDelay = () => {
        const crashTime = Date.now();
        while (crashRestartTimes.length > 0 && crashTime - crashRestartTimes[0] >= SUPERVISOR_CRASH_WINDOW_MS) {
            crashRestartTimes.shift();
        }
        if (crashRestartTimes.length >= SUPERVISOR_CRASH_RESTART_LIMIT) {
            return null;
        }
        crashRestartTimes.push(crashTime);
        return SUPERVISOR_CRASH_RESTART_DELAY_MS * 2 ** (crashRestartTimes.length - 1);
    };

    const waitBeforeCrashRestart = delayMs => new Promise(resolve => {
        const timer = setTimeout(resolve, delayMs);
        endCrashRestartWait = () => {
            clearTimeout(timer);
            resolve();
        };
    }).finally(() => {
        endCrashRestartWait = null;
    });

    process.on('SIGINT', requestShutdown);
    process.on('SIGTERM', requestShutdown);
    // Windows delivers SIGHUP/SIGBREAK when the console window is closed or
    // Ctrl+Break is pressed, and it does not kill child processes with their
    // parent. Without this the server survives as an invisible process that
    // keeps holding the listen port.
    process.on('SIGHUP', requestShutdown);
    process.on('SIGBREAK', requestShutdown);
    process.on('exit', () => {
        if (forceKillTimer) {
            clearTimeout(forceKillTimer);
        }
        forceStopChild();
    });

    let isFirstLaunch = true;
    for (;;) {
        if (!isFirstLaunch && !pendingPluginUpdate && !activatingPluginUpdate && !recoverPluginUpdates()) {
            return exitFn(1);
        }

        const env = {
            ...process.env,
            [SUPERVISED_ENV]: '1',
            [SERVER_PLUGIN_UPDATE_SUPERVISOR_API_ENV]: SERVER_PLUGIN_UPDATE_SUPERVISOR_API_VERSION,
        };
        if (!isFirstLaunch) {
            env.SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH = '1';
        }

        try {
            child = spawnFn(argv[0], [...execArgv, ...argv.slice(1)], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env });
            let childStarted = false;
            let resolveStartup;
            const startupPromise = new Promise(resolve => {
                resolveStartup = resolve;
            });
            const respond = (requestId, response) => {
                try {
                    child.send({ type: SERVER_PLUGIN_UPDATE_RESPONSE_MESSAGE, requestId, ...response }, () => {
                        // A disconnect racing this response is handled by the
                        // request lease/cancellation protocol.
                    });
                } catch {
                    // The child may have disconnected while its request was being handled.
                }
            };
            const onMessage = message => {
                if (message?.type === SERVER_STARTUP_READY_MESSAGE) {
                    childStarted = true;
                    resolveStartup({ plugins: Array.isArray(message.plugins) ? message.plugins : [] });
                    return;
                }

                if (message?.type === SERVER_PLUGIN_UPDATE_PREPARE_MESSAGE) {
                    try {
                        if (pendingPluginUpdate?.transactionId === message.payload?.transactionId) {
                            leasePendingPluginUpdate();
                            respond(message.requestId, { ok: true });
                            return;
                        }
                        if (pendingPluginUpdate || activatingPluginUpdate) {
                            throw new Error('Another server plugin update is already queued.');
                        }
                        pluginUpdate.validate(message.payload);
                        pendingPluginUpdate = message.payload;
                        leasePendingPluginUpdate();
                        respond(message.requestId, { ok: true });
                    } catch (error) {
                        respond(message.requestId, { ok: false, code: 'invalid_update_handoff', error: error?.message || String(error) });
                    }
                    return;
                }

                if (message?.type === SERVER_PLUGIN_UPDATE_CANCEL_MESSAGE) {
                    try {
                        if (activatingPluginUpdate?.transactionId === message.payload?.transactionId) {
                            throw new Error('Server plugin activation has already started.');
                        }
                        if (pendingPluginUpdate?.transactionId === message.payload?.transactionId) {
                            discardPreparedUpdate(pendingPluginUpdate);
                            clearPendingPluginUpdate();
                        } else if (!pendingPluginUpdate) {
                            // This also resolves a PREPARE response that was
                            // lost after the supervisor accepted ownership.
                            pluginUpdate.discardPrepared?.(message.payload);
                        }
                        respond(message.requestId, { ok: true });
                    } catch (error) {
                        respond(message.requestId, { ok: false, code: 'update_cancel_failed', error: error?.message || String(error) });
                    }
                }
            };
            child.on('message', onMessage);
            const exitPromise = once(child, 'exit').then(([code, signal]) => ({ code, signal }));

            if (activatingPluginUpdate) {
                const activationTimeout = createTimeout(activationTimeoutMs, { timedOut: true });
                const activation = await Promise.race([
                    startupPromise.then(startup => ({ startup })),
                    exitPromise.then(exit => ({ exit })),
                    activationTimeout.promise,
                ]);
                activationTimeout.cancel();

                const loaded = activation.startup?.plugins.some(plugin => (
                    plugin?.id === activatingPluginUpdate.expectedPluginId
                    && samePluginDirectoryPath(plugin?.directoryPath, activatingPluginUpdate.pluginPath)
                ));
                if (!loaded) {
                    const reason = activation.timedOut
                        ? 'server startup timed out'
                        : activation.exit
                            ? 'updated server exited before startup completed'
                            : `plugin ${activatingPluginUpdate.expectedPluginId} did not load`;
                    if (!activation.exit) {
                        await stopChildForRollback(child, exitPromise);
                    }
                    pluginUpdate.rollback(activatingPluginUpdate, reason);
                    console.error(`[SillyBunny] Server plugin update rolled back: ${reason}.`);
                    activatingPluginUpdate = null;
                    child.off('message', onMessage);
                    if (shuttingDown) {
                        return exitFn(activation.exit?.signal ? 1 : (activation.exit?.code ?? 0));
                    }
                    isFirstLaunch = false;
                    continue;
                }

                try {
                    pluginUpdate.finalize(activatingPluginUpdate);
                    console.info(`[SillyBunny] Server plugin ${activatingPluginUpdate.expectedPluginId} update activated successfully.`);
                } catch (error) {
                    console.error('[SillyBunny] Server plugin update activated, but final cleanup failed.', error);
                    if (error?.serverPluginActivationRecorded === true && !recoverPluginUpdates()) {
                        console.error('[SillyBunny] The healthy plugin is active, but its update lock requires manual cleanup.');
                    } else if (error?.serverPluginActivationRecorded !== true) {
                        console.error('[SillyBunny] Activation could not be recorded; restoring the previous plugin now.');
                        await stopChildForRollback(child, exitPromise);
                        pluginUpdate.rollback(activatingPluginUpdate, 'activation could not be recorded durably');
                        activatingPluginUpdate = null;
                        child.off('message', onMessage);
                        if (shuttingDown) {
                            return exitFn(0);
                        }
                        isFirstLaunch = false;
                        continue;
                    }
                }
                activatingPluginUpdate = null;
            }

            const { code, signal } = await exitPromise;
            child.off('message', onMessage);
            if (forceKillTimer) {
                clearTimeout(forceKillTimer);
                forceKillTimer = null;
            }

            if (code === SERVER_PLUGIN_UPDATE_EXIT_CODE && !shuttingDown) {
                if (!pendingPluginUpdate) {
                    console.error('[SillyBunny] Server plugin update exit requested without a queued transaction.');
                    isFirstLaunch = false;
                    continue;
                }

                if (pendingPluginUpdateTimer) {
                    clearTimeout(pendingPluginUpdateTimer);
                    pendingPluginUpdateTimer = null;
                }
                try {
                    activatingPluginUpdate = pluginUpdate.apply(pendingPluginUpdate);
                } catch (error) {
                    console.error('[SillyBunny] Failed to activate the staged server plugin update. Restarting the previous version.', error);
                    if (!error?.preserveServerPluginTransaction && !error?.serverPluginTransactionCleaned) {
                        try {
                            pluginUpdate.discardPrepared?.(pendingPluginUpdate);
                        } catch (discardError) {
                            console.error('[SillyBunny] Failed to discard the rejected server plugin update.', discardError);
                        }
                    }
                } finally {
                    clearPendingPluginUpdate();
                }
                isFirstLaunch = false;
                continue;
            }

            if (pendingPluginUpdate) {
                try {
                    discardPreparedUpdate(pendingPluginUpdate);
                } catch (error) {
                    console.error('[SillyBunny] Failed to discard a queued server plugin update.', error);
                }
                clearPendingPluginUpdate();
            }

            if (code === RESTART_EXIT_CODE && !shuttingDown) {
                console.info('[SillyBunny] Restarting server...');
                isFirstLaunch = false;
                continue;
            }

            if (code === SUPERVISOR_RELOAD_EXIT_CODE && !shuttingDown) {
                console.info('[SillyBunny] Host update requires a fresh supervisor process.');
                return exitFn(RESTART_EXIT_CODE);
            }

            if (code !== 0 && childStarted && !shuttingDown) {
                const exitDescription = signal ? `signal ${signal}` : `exit code ${code}`;
                const restartDelayMs = takeCrashRestartDelay();
                if (restartDelayMs === null) {
                    console.error(`[SillyBunny] Server crashed (${exitDescription}) after ${SUPERVISOR_CRASH_RESTART_LIMIT} restarts within ${SUPERVISOR_CRASH_WINDOW_MS / 60_000} minutes. Not restarting it.`);
                } else {
                    console.warn(`[SillyBunny] Server crashed (${exitDescription}). Restarting in ${restartDelayMs / 1000} s...`);
                    await waitBeforeCrashRestart(restartDelayMs);
                    if (!shuttingDown) {
                        isFirstLaunch = false;
                        continue;
                    }
                }
            }

            return exitFn(signal ? 1 : (code ?? 0));
        } catch (error) {
            console.error('[SillyBunny] Supervisor failed to launch the server.', error);
            return exitFn(1);
        }
    }
}
