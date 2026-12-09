import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';

import express from 'express';
import _ from 'lodash';
import yaml from 'yaml';
import { sync as commandExistsSync } from 'command-exists';
import { simpleGit } from 'simple-git';

// SillyBunny: share the APK runtime gate between Server Tools update paths.
import { ANDROID_APP_UPDATE_REQUIRED, checkAndroidAppGate, getAndroidAppGitOptions, isAndroidApp } from '../android-app-gate.js';
import { APP_NAME, formatRuntimeLabel, isBunRuntime, isNativeTermuxEnvironment } from '../runtime.js';
import {
    getBranchDisplayNames,
    getGeneratedInstallChangePaths,
    getRemoteBranchesFromSummary,
    getStatusDisplayBranch,
    NON_GIT_REPOSITORY_MESSAGE,
    isRuntimeBranch,
    isGitRepository,
    resolveRemoteBranchName,
} from '../server-admin-git.js';
import { getServerLogSnapshot } from '../server-log-buffer.js';
import { getInstallType, hasOwnGitCheckout } from '../install-type.js';
import { getNpmCommand } from '../npm-launcher.js';
import {
    discardStagedServerPluginRelease,
    getServerPluginUpdateCapabilities,
    stageServerPluginRelease,
} from '../server-plugin-manager.js';
import {
    cancelServerPluginUpdateHandoff,
    prepareServerPluginUpdateHandoff,
} from '../server-plugin-update-ipc.js';
import { serverDirectory } from '../server-directory.js';
import { requireAdminMiddleware } from '../users.js';
import { getConfig, getConfigValue, getVersion, isPathUnderParent, keyToEnv, toBoolean, tryWriteFileSync } from '../util.js';
import { getThumbnailDimensions, getThumbnailMobileDimensions, setThumbnailDimensions, setThumbnailMobileDimensions } from './image-metadata.js';
import { getThumbnailMobileRuntimeSettings, getThumbnailRuntimeSettings, setThumbnailMobileRuntimeSettings, setThumbnailRuntimeSettings } from './thumbnails.js';
import { normalizeCachingDepth } from '../prompt-caching.js';
import { requestGracefulExit } from '../shutdown.js';
import { getServerBootId } from '../server-boot-marker.js';
import {
    LAUNCHER_ENV as RESTART_LAUNCHER_ENV,
    RESTART_EXIT_CODE,
    SERVER_PLUGIN_PREPARE_LEASE_MS,
    SERVER_PLUGIN_UPDATE_EXIT_CODE,
    SUPERVISOR_RELOAD_EXIT_CODE,
    SUPERVISED_ENV as RESTART_SUPERVISED_ENV,
} from '../server-supervisor.js';

const GIT_OPTIONS = Object.freeze({
    timeout: { block: 10 * 60 * 1000 },
    // Keep update-time git from detaching background maintenance: under Bun
    // builds before 1.4.0 on Windows a detached child inherits the listen
    // socket handle and keeps the port bound across the restart (#710,
    // oven-sh/bun#36936).
    config: ['gc.auto=0', 'maintenance.auto=false'],
    ...getAndroidAppGitOptions(),
});
const RESTART_RESPONSE_DELAY_MS = 200;
const CHAT_COMPLETION_CONFIG_DEFAULTS = Object.freeze({
    claude: Object.freeze({
        enableSystemPromptCache: false,
        cachingAtDepth: -1,
        extendedTTL: false,
        enableAdaptiveThinking: true,
    }),
    gemini: Object.freeze({
        apiVersion: 'v1beta',
        thoughtSignatures: true,
        enableSystemPromptCache: false,
    }),
});
// Value types of the config.yaml keys that the chat completion settings page mirrors.
const CHAT_COMPLETION_CONFIG_KEY_TYPES = Object.freeze({
    'claude.enableSystemPromptCache': 'boolean',
    'claude.cachingAtDepth': 'depth',
    'claude.extendedTTL': 'boolean',
    'claude.enableAdaptiveThinking': 'boolean',
    'gemini.apiVersion': 'string',
    'gemini.thoughtSignatures': 'boolean',
    'gemini.enableSystemPromptCache': 'boolean',
});
const THUMBNAIL_CONFIG_DEFAULTS = Object.freeze({
    enabled: true,
    format: 'png',
    quality: 100,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([864, 1280]),
        persona: Object.freeze([864, 1280]),
    }),
});
const SILLYBUNNY_RECOMMENDED_THUMBNAILS = Object.freeze({
    enabled: true,
    format: 'png',
    quality: 100,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([864, 1280]),
        persona: Object.freeze([864, 1280]),
    }),
});
const THUMBNAIL_MOBILE_CONFIG_DEFAULTS = Object.freeze({
    enabled: true,
    format: 'jpg',
    quality: 82,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([320, 480]),
        persona: Object.freeze([320, 480]),
    }),
});
const SILLYBUNNY_RECOMMENDED_THUMBNAILS_MOBILE = Object.freeze({
    enabled: true,
    format: 'jpg',
    quality: 82,
    dimensions: Object.freeze({
        bg: Object.freeze([240, 135]),
        avatar: Object.freeze([320, 480]),
        persona: Object.freeze([320, 480]),
    }),
});

export const router = express.Router();

function getConfigFilePath() {
    const configPath = globalThis.COMMAND_LINE_ARGS?.configPath;
    return path.resolve(configPath || path.join(serverDirectory, 'config.yaml'));
}

function createHttpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function toTrimmedString(value) {
    return String(value ?? '').trim();
}

function normalizeInteger(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return fallback;
    }

    return Math.min(max, Math.max(min, Math.trunc(numericValue)));
}

function normalizeThumbnailDimensionsPair(value, fallback) {
    const plainValue = typeof value?.toJSON === 'function' ? value.toJSON() : value;
    const source = Array.isArray(plainValue) ? plainValue : fallback;
    return [
        normalizeInteger(source?.[0], { min: 1, max: 4096, fallback: fallback[0] }),
        normalizeInteger(source?.[1], { min: 1, max: 4096, fallback: fallback[1] }),
    ];
}

function normalizeThumbnailSettingsInput(settings = {}, { mobile = false } = {}) {
    const defaults = mobile ? THUMBNAIL_MOBILE_CONFIG_DEFAULTS : THUMBNAIL_CONFIG_DEFAULTS;
    const format = String(settings?.format ?? defaults.format).toLowerCase().trim() === 'png' ? 'png' : 'jpg';
    return {
        enabled: Boolean(settings?.enabled ?? defaults.enabled),
        format,
        quality: normalizeInteger(settings?.quality, { min: 1, max: 100, fallback: defaults.quality }),
        dimensions: {
            bg: normalizeThumbnailDimensionsPair(settings?.dimensions?.bg, defaults.dimensions.bg),
            avatar: normalizeThumbnailDimensionsPair(settings?.dimensions?.avatar, defaults.dimensions.avatar),
            persona: normalizeThumbnailDimensionsPair(settings?.dimensions?.persona, defaults.dimensions.persona),
        },
    };
}

function truncateOutput(value, maxLength = 6000) {
    const text = String(value ?? '').trim();
    if (text.length <= maxLength) {
        return text;
    }

    return `${text.slice(0, maxLength - 1).trimEnd()}\n…`;
}

function readConfigDocument() {
    const configPath = getConfigFilePath();

    if (!fs.existsSync(configPath)) {
        throw createHttpError(404, `Config file not found at ${configPath}`);
    }

    const stat = fs.statSync(configPath);
    const content = fs.readFileSync(configPath, 'utf8');
    const document = yaml.parseDocument(content, { prettyErrors: true });

    if (document.errors.length > 0) {
        throw createHttpError(400, document.errors.map(error => error.message).join('\n\n'));
    }

    return {
        configPath,
        stat,
        content,
        document,
    };
}

function ensureExpectedConfigMtime(stat, expectedLastModifiedMs) {
    if (Number.isFinite(expectedLastModifiedMs) && Math.trunc(stat.mtimeMs) !== Math.trunc(expectedLastModifiedMs)) {
        throw createHttpError(409, 'config.yaml changed on disk. Reload it before saving again.');
    }
}

function writeConfigDocument(configPath, document) {
    const nextContent = document.toString();
    const serializedContent = nextContent.endsWith('\n') ? nextContent : `${nextContent}\n`;
    tryWriteFileSync(configPath, serializedContent);
    return fs.statSync(configPath);
}

function getChatCompletionConfigState(document) {
    const getConfig = (pathParts, fallback) => document.getIn(pathParts) ?? fallback;

    const cachingAtDepth = normalizeCachingDepth(getConfig(['claude', 'cachingAtDepth'], CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth));

    return {
        claude: {
            enableSystemPromptCache: toBoolean(getConfig(['claude', 'enableSystemPromptCache'], CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableSystemPromptCache)),
            cachingAtDepth,
            extendedTTL: toBoolean(getConfig(['claude', 'extendedTTL'], CHAT_COMPLETION_CONFIG_DEFAULTS.claude.extendedTTL)),
            enableAdaptiveThinking: toBoolean(getConfig(['claude', 'enableAdaptiveThinking'], CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableAdaptiveThinking)),
        },
        gemini: {
            apiVersion: toTrimmedString(getConfig(['gemini', 'apiVersion'], CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion)) || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion,
            thoughtSignatures: toBoolean(getConfig(['gemini', 'thoughtSignatures'], CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.thoughtSignatures)),
            enableSystemPromptCache: toBoolean(getConfig(['gemini', 'enableSystemPromptCache'], CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.enableSystemPromptCache)),
        },
    };
}

/**
 * Lists the mirrored config keys whose value an environment variable decides, so a save cannot change them.
 * @returns {string[]}
 */
function getEnvManagedChatCompletionKeys() {
    return Object.keys(CHAT_COMPLETION_CONFIG_KEY_TYPES).filter(key => keyToEnv(key) in process.env);
}

/**
 * Reads the saved settings and replaces the env-managed keys with the value the server uses.
 * Environment values of other keys never enter the result.
 * @param {yaml.Document} document
 * @returns {{ settings: ReturnType<typeof getChatCompletionConfigState>, envManaged: string[] }}
 */
function getEffectiveChatCompletionConfigState(document) {
    const settings = getChatCompletionConfigState(document);
    const envManaged = getEnvManagedChatCompletionKeys();

    for (const key of envManaged) {
        const fallback = _.get(CHAT_COMPLETION_CONFIG_DEFAULTS, key);
        switch (CHAT_COMPLETION_CONFIG_KEY_TYPES[key]) {
            case 'boolean':
                _.set(settings, key, getConfigValue(key, fallback, 'boolean'));
                break;
            case 'depth':
                _.set(settings, key, normalizeCachingDepth(getConfigValue(key, fallback, 'number')));
                break;
            default:
                _.set(settings, key, toTrimmedString(getConfigValue(key, fallback)) || fallback);
        }
    }

    return { settings, envManaged };
}

/**
 * Copies the mirrored keys into the cached config object that getConfigValue reads, so a save applies at once.
 * The object itself is never replaced and no other key is copied.
 * @param {ReturnType<typeof getChatCompletionConfigState>} settings
 */
function applyChatCompletionConfigToCache(settings) {
    const cachedConfig = getConfig();
    for (const key of Object.keys(CHAT_COMPLETION_CONFIG_KEY_TYPES)) {
        _.set(cachedConfig, key, _.get(settings, key));
    }
}

function getThumbnailConfigState(document) {
    const getConfig = (pathParts, fallback) => document.getIn(pathParts) ?? fallback;
    return normalizeThumbnailSettingsInput({
        enabled: getConfig(['thumbnails', 'enabled'], THUMBNAIL_CONFIG_DEFAULTS.enabled),
        format: getConfig(['thumbnails', 'format'], THUMBNAIL_CONFIG_DEFAULTS.format),
        quality: getConfig(['thumbnails', 'quality'], THUMBNAIL_CONFIG_DEFAULTS.quality),
        dimensions: {
            bg: getConfig(['thumbnails', 'dimensions', 'bg'], THUMBNAIL_CONFIG_DEFAULTS.dimensions.bg),
            avatar: getConfig(['thumbnails', 'dimensions', 'avatar'], THUMBNAIL_CONFIG_DEFAULTS.dimensions.avatar),
            persona: getConfig(['thumbnails', 'dimensions', 'persona'], THUMBNAIL_CONFIG_DEFAULTS.dimensions.persona),
        },
    });
}

function getThumbnailMobileConfigState(document) {
    const getConfig = (pathParts, fallback) => document.getIn(pathParts) ?? fallback;
    return normalizeThumbnailSettingsInput({
        enabled: getConfig(['thumbnails', 'mobile', 'enabled'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.enabled),
        format: getConfig(['thumbnails', 'mobile', 'format'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.format),
        quality: getConfig(['thumbnails', 'mobile', 'quality'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.quality),
        dimensions: {
            bg: getConfig(['thumbnails', 'mobile', 'dimensions', 'bg'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.dimensions.bg),
            avatar: getConfig(['thumbnails', 'mobile', 'dimensions', 'avatar'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.dimensions.avatar),
            persona: getConfig(['thumbnails', 'mobile', 'dimensions', 'persona'], THUMBNAIL_MOBILE_CONFIG_DEFAULTS.dimensions.persona),
        },
    }, { mobile: true });
}

function applyThumbnailConfigState(document, settings, mobileSettings) {
    document.setIn(['thumbnails', 'enabled'], settings.enabled);
    document.setIn(['thumbnails', 'format'], settings.format);
    document.setIn(['thumbnails', 'quality'], settings.quality);
    document.setIn(['thumbnails', 'dimensions', 'bg'], settings.dimensions.bg);
    document.setIn(['thumbnails', 'dimensions', 'avatar'], settings.dimensions.avatar);
    document.setIn(['thumbnails', 'dimensions', 'persona'], settings.dimensions.persona);

    document.setIn(['thumbnails', 'mobile', 'enabled'], mobileSettings.enabled);
    document.setIn(['thumbnails', 'mobile', 'format'], mobileSettings.format);
    document.setIn(['thumbnails', 'mobile', 'quality'], mobileSettings.quality);
    document.setIn(['thumbnails', 'mobile', 'dimensions', 'bg'], mobileSettings.dimensions.bg);
    document.setIn(['thumbnails', 'mobile', 'dimensions', 'avatar'], mobileSettings.dimensions.avatar);
    document.setIn(['thumbnails', 'mobile', 'dimensions', 'persona'], mobileSettings.dimensions.persona);
}

function applyThumbnailRuntimeConfig(settings, mobileSettings) {
    setThumbnailRuntimeSettings(settings);
    setThumbnailDimensions(settings.dimensions);
    setThumbnailMobileRuntimeSettings(mobileSettings);
    setThumbnailMobileDimensions(mobileSettings.dimensions);
}

function countFilesRecursively(directory) {
    if (!fs.existsSync(directory)) {
        return 0;
    }

    let count = 0;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            count += countFilesRecursively(entryPath);
        } else if (entry.isFile()) {
            count++;
        }
    }
    return count;
}

function clearDirectoryContents(directory) {
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
        return;
    }

    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        fs.rmSync(path.join(directory, entry.name), { recursive: true, force: true });
    }
}

function clearThumbnailCacheForUser(directories) {
    const userRoot = path.resolve(directories.root);
    const thumbnailRoot = path.resolve(directories.thumbnails);
    const thumbnailSubdirectories = [
        directories.thumbnailsBg,
        directories.thumbnailsAvatar,
        directories.thumbnailsPersona,
        directories.thumbnailsBgMobile,
        directories.thumbnailsAvatarMobile,
        directories.thumbnailsPersonaMobile,
    ]
        .map(directory => path.resolve(directory));

    if (thumbnailRoot === userRoot || !isPathUnderParent(userRoot, thumbnailRoot)) {
        throw createHttpError(400, 'Thumbnail directory is outside the active user data folder.');
    }

    for (const directory of thumbnailSubdirectories) {
        if (directory === thumbnailRoot || !isPathUnderParent(thumbnailRoot, directory)) {
            throw createHttpError(400, 'Thumbnail subdirectory is outside the thumbnail cache folder.');
        }
    }

    const filesDeleted = countFilesRecursively(thumbnailRoot);
    clearDirectoryContents(thumbnailRoot);

    for (const directory of thumbnailSubdirectories) {
        fs.mkdirSync(directory, { recursive: true });
    }

    return {
        directory: thumbnailRoot,
        filesDeleted,
    };
}

function normalizeChatCompletionConfigInput(settings, existingSettings = CHAT_COMPLETION_CONFIG_DEFAULTS) {
    const fallbackClaude = existingSettings?.claude ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude;
    const fallbackGemini = existingSettings?.gemini ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini;
    const cachingAtDepth = normalizeCachingDepth(settings?.claude?.cachingAtDepth ?? fallbackClaude.cachingAtDepth ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth);

    return {
        claude: {
            enableSystemPromptCache: toBoolean(settings?.claude?.enableSystemPromptCache ?? fallbackClaude.enableSystemPromptCache ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableSystemPromptCache),
            cachingAtDepth,
            extendedTTL: toBoolean(settings?.claude?.extendedTTL ?? fallbackClaude.extendedTTL ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.extendedTTL),
            enableAdaptiveThinking: toBoolean(settings?.claude?.enableAdaptiveThinking ?? fallbackClaude.enableAdaptiveThinking ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableAdaptiveThinking),
        },
        gemini: {
            apiVersion: toTrimmedString(settings?.gemini?.apiVersion ?? fallbackGemini.apiVersion ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion) || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion,
            thoughtSignatures: toBoolean(settings?.gemini?.thoughtSignatures ?? fallbackGemini.thoughtSignatures ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.thoughtSignatures),
            enableSystemPromptCache: toBoolean(settings?.gemini?.enableSystemPromptCache ?? fallbackGemini.enableSystemPromptCache ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.enableSystemPromptCache),
        },
    };
}

function applyChatCompletionConfigState(document, settings) {
    document.setIn(['claude', 'enableSystemPromptCache'], settings.claude.enableSystemPromptCache);
    document.setIn(['claude', 'cachingAtDepth'], settings.claude.cachingAtDepth);
    document.setIn(['claude', 'extendedTTL'], settings.claude.extendedTTL);
    document.setIn(['claude', 'enableAdaptiveThinking'], settings.claude.enableAdaptiveThinking);
    document.setIn(['gemini', 'apiVersion'], settings.gemini.apiVersion);
    document.setIn(['gemini', 'thoughtSignatures'], settings.gemini.thoughtSignatures);
    document.setIn(['gemini', 'enableSystemPromptCache'], settings.gemini.enableSystemPromptCache);
}

function getServerPluginUpdatePayload(stagedUpdate) {
    return {
        transactionId: stagedUpdate.transactionId,
        pluginsRoot: stagedUpdate.pluginsRoot,
        directoryName: stagedUpdate.directoryName,
        stagingRoot: stagedUpdate.stagingRoot,
        releaseRoot: stagedUpdate.releaseRoot,
        pluginPath: stagedUpdate.pluginPath,
        lockPath: stagedUpdate.lockPath,
        journalPath: stagedUpdate.journalPath,
        targetVersion: stagedUpdate.targetVersion,
        tag: stagedUpdate.tag,
        commit: stagedUpdate.commit,
        preservePaths: stagedUpdate.preservePaths,
        expectedPluginId: stagedUpdate.expectedPluginId,
        releaseDigest: stagedUpdate.releaseDigest,
    };
}

function isManagedRestart() {
    return process.env[RESTART_LAUNCHER_ENV] === '1' || process.env[RESTART_SUPERVISED_ENV] === '1';
}

function scheduleRestart(response, { reloadSupervisor = false } = {}) {
    // Either a launcher script (Start.bat/start.sh) or the server.js
    // supervisor watches for the restart exit code. Direct launches are
    // supervised since server.js became self-supervising, so exiting with the
    // restart code is sufficient on every platform.
    if (!isManagedRestart()) {
        console.warn(`No launcher or supervisor detected; the process will exit with code ${RESTART_EXIT_CODE} and must be restarted by its service manager.`);
    }

    response.once('finish', () => {
        setTimeout(() => {
            const canReloadSupervisor = process.env[RESTART_LAUNCHER_ENV] === '1';
            const exitCode = reloadSupervisor && canReloadSupervisor ? SUPERVISOR_RELOAD_EXIT_CODE : RESTART_EXIT_CODE;
            if (reloadSupervisor && !canReloadSupervisor) {
                console.info('Restarting the server with the updated code now. The lightweight supervisor process keeps its current code until the next full stop/start; launching through Start.bat or start.sh lets updates reload it automatically.');
            }
            console.info(`Restart requested; exiting with code ${exitCode} for relaunch.`);
            requestGracefulExit(exitCode);
        }, RESTART_RESPONSE_DELAY_MS);
    });
}

export async function scheduleServerPluginUpdate(response, stagedUpdate, {
    prepareHandoff = prepareServerPluginUpdateHandoff,
    cancelHandoff = cancelServerPluginUpdateHandoff,
    discardStaged = discardStagedServerPluginRelease,
    requestExit = requestGracefulExit,
    restartDelayMs = RESTART_RESPONSE_DELAY_MS,
} = {}) {
    const payload = getServerPluginUpdatePayload(stagedUpdate);
    const discardAfterLease = () => {
        const timer = setTimeout(() => {
            try {
                discardStaged(stagedUpdate);
            } catch (error) {
                console.error('Failed to clean up an unacknowledged server plugin update.', error);
            }
        }, SERVER_PLUGIN_PREPARE_LEASE_MS + 1000);
        timer.unref?.();
    };

    try {
        await prepareHandoff(payload);
    } catch (error) {
        try {
            await cancelHandoff(payload);
        } catch (cancelError) {
            console.error('Failed to resolve an unacknowledged server plugin update handoff.', cancelError);
            discardAfterLease();
        }
        error.serverPluginHandoffManaged = true;
        throw error;
    }
    let completed = false;
    let cancelled = false;

    const cancel = async () => {
        if (completed || cancelled) {
            return;
        }
        cancelled = true;
        try {
            await cancelHandoff(payload);
        } catch (error) {
            console.error('Failed to cancel server plugin update handoff.', error);
            discardAfterLease();
        }
    };

    if (response.destroyed) {
        await cancel();
        const error = new Error('Client disconnected before the server plugin update was accepted.');
        error.serverPluginHandoffManaged = true;
        throw error;
    }

    response.once('finish', () => {
        completed = true;
        setTimeout(() => {
            console.info(`Server plugin ${stagedUpdate.directoryName} update staged; shutting down for safe replacement.`);
            requestExit(SERVER_PLUGIN_UPDATE_EXIT_CODE);
        }, restartDelayMs);
    });
    response.once('close', () => void cancel());
    // Bun raises no response 'close' when the client leaves, but the socket does.
    response.socket?.once('close', () => void cancel());
    return cancel;
}

async function restoreAutoStash(git, { reason = 'after update failure' } = {}) {
    try {
        await git.stash(['pop']);
        console.info(`Auto-stashed changes restored ${reason}.`);
        return null;
    } catch (error) {
        const warning = `Auto-stashed changes could not be restored ${reason}: ${error.message}. Your changes remain in git stash.`;
        console.warn(warning);
        return warning;
    }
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

    // SillyBunny: Windows launchers can rewrite install metadata while recovering from stale Bun locks.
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
            const error = new Error(output);
            error.code = code;
            error.stdout = stdout;
            error.stderr = stderr;
            reject(error);
        });
    });
}

function getInstallCommand({ directory, commandExists, bunRuntime, env = process.env }) {
    const bunLockPath = path.join(directory, 'bun.lock');
    const packageLockPath = path.join(directory, 'package-lock.json');

    // SillyBunny: Android APK runs dedicated Pure Bun or dedicated Node:
    // Bun keeps .npmrc-equivalent guards (--ignore-scripts, 7-day release age) + copyfile backend.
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
    // SillyBunny: Node on Windows needs npm-cli.js; Bun resolves npm.cmd without a shell.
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

    // SillyBunny: npm ci wipes node_modules/ (including .sillybunny-dependencies.json), so on Android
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

async function getRepositoryStatus() {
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

// SillyBunny: cheap install classification for the client-side non-Git notice; no Git or network calls.
router.post('/install-type', requireAdminMiddleware, (_request, response) => {
    response.json({ installType: getInstallType() });
});

router.post('/status', requireAdminMiddleware, async (_request, response) => {
    try {
        const version = await getVersion();
        const repository = await getRepositoryStatus();
        response.json({
            runtime: formatRuntimeLabel(),
            configPath: getConfigFilePath(),
            installType: getInstallType(),
            version,
            repository,
        });
    } catch (error) {
        console.error('Failed to get server admin status.', error);
        response.status(500).json({ error: error.message || 'Failed to get server status.' });
    }
});

router.post('/config/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, content } = readConfigDocument();

        response.json({
            path: configPath,
            content,
            lastModifiedMs: stat.mtimeMs,
        });
    } catch (error) {
        console.error('Failed to read config.yaml.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to read config.yaml.' });
    }
});

router.post('/config/save', requireAdminMiddleware, async (request, response) => {
    try {
        const content = String(request.body?.content ?? '');
        const restart = Boolean(request.body?.restart);
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);

        if (!content.trim()) {
            return response.status(400).json({ error: 'Config content cannot be empty.' });
        }

        const { configPath, stat } = readConfigDocument();
        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);

        const parsed = yaml.parseDocument(content, { prettyErrors: true });
        if (parsed.errors.length > 0) {
            return response.status(400).json({
                error: parsed.errors.map(error => error.message).join('\n\n'),
            });
        }

        const nextContent = content.endsWith('\n') ? content : `${content}\n`;
        tryWriteFileSync(configPath, nextContent);
        const nextStat = fs.statSync(configPath);
        applyChatCompletionConfigToCache(getChatCompletionConfigState(parsed));

        if (restart) {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                restarting: true,
                path: configPath,
                lastModifiedMs: nextStat.mtimeMs,
                message: 'Config saved. Restarting SillyBunny now.',
            });
        }

        return response.json({
            ok: true,
            restarting: false,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            message: 'Config saved. Restart the server to apply changes.',
        });
    } catch (error) {
        console.error('Failed to save config.yaml.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to save config.yaml.' });
    }
});

router.post('/config/chat-completions/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, document } = readConfigDocument();
        const { settings, envManaged } = getEffectiveChatCompletionConfigState(document);

        response.json({
            path: configPath,
            lastModifiedMs: stat.mtimeMs,
            settings,
            envManaged,
        });
    } catch (error) {
        console.error('Failed to read chat completions config settings.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to read chat completions config settings.' });
    }
});

router.post('/config/chat-completions/save', requireAdminMiddleware, async (request, response) => {
    try {
        const restart = Boolean(request.body?.restart);
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);
        const { configPath, stat, document } = readConfigDocument();
        const existingSettings = getChatCompletionConfigState(document);
        const normalizedSettings = normalizeChatCompletionConfigInput(request.body?.settings, existingSettings);

        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);
        applyChatCompletionConfigState(document, normalizedSettings);

        const nextStat = writeConfigDocument(configPath, document);
        applyChatCompletionConfigToCache(getChatCompletionConfigState(document));
        const { settings: nextSettings, envManaged } = getEffectiveChatCompletionConfigState(document);

        if (restart) {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                restarting: true,
                path: configPath,
                lastModifiedMs: nextStat.mtimeMs,
                settings: nextSettings,
                envManaged,
                message: 'Chat completion server config saved. Restarting SillyBunny now.',
            });
        }

        return response.json({
            ok: true,
            restarting: false,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            settings: nextSettings,
            envManaged,
            message: 'Chat completion server config saved.',
        });
    } catch (error) {
        console.error('Failed to save chat completions config settings.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to save chat completions config settings.' });
    }
});

router.post('/config/thumbnail-settings/get', requireAdminMiddleware, async (_request, response) => {
    try {
        const { configPath, stat, document } = readConfigDocument();
        const settings = getThumbnailConfigState(document);
        const mobileSettings = getThumbnailMobileConfigState(document);

        applyThumbnailRuntimeConfig(settings, mobileSettings);

        response.json({
            path: configPath,
            lastModifiedMs: stat.mtimeMs,
            settings,
            mobileSettings,
            runtime: {
                ...getThumbnailRuntimeSettings(),
                dimensions: getThumbnailDimensions(),
            },
            mobileRuntime: {
                ...getThumbnailMobileRuntimeSettings(),
                dimensions: getThumbnailMobileDimensions(),
            },
            recommended: SILLYBUNNY_RECOMMENDED_THUMBNAILS,
            recommendedMobile: SILLYBUNNY_RECOMMENDED_THUMBNAILS_MOBILE,
        });
    } catch (error) {
        console.error('Failed to read thumbnail config settings.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to read thumbnail config settings.' });
    }
});

router.post('/config/thumbnail-settings/save', requireAdminMiddleware, async (request, response) => {
    try {
        const clearCache = Boolean(request.body?.clearCache);
        const expectedLastModifiedMs = Number(request.body?.expectedLastModifiedMs);
        const normalizedSettings = normalizeThumbnailSettingsInput(request.body?.settings);
        const normalizedMobileSettings = normalizeThumbnailSettingsInput(request.body?.mobileSettings, { mobile: true });
        const { configPath, stat, document } = readConfigDocument();

        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);
        applyThumbnailConfigState(document, normalizedSettings, normalizedMobileSettings);

        const nextStat = writeConfigDocument(configPath, document);
        applyThumbnailRuntimeConfig(normalizedSettings, normalizedMobileSettings);

        let clearResult = null;
        if (clearCache) {
            clearResult = clearThumbnailCacheForUser(request.user.directories);
        }

        response.json({
            ok: true,
            path: configPath,
            lastModifiedMs: nextStat.mtimeMs,
            settings: normalizedSettings,
            mobileSettings: normalizedMobileSettings,
            cleared: clearResult,
            message: clearResult
                ? `Thumbnail settings saved and ${clearResult.filesDeleted} cached file${clearResult.filesDeleted === 1 ? '' : 's'} cleared.`
                : 'Thumbnail settings saved. New thumbnails will use these values.',
        });
    } catch (error) {
        console.error('Failed to save thumbnail config settings.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to save thumbnail config settings.' });
    }
});

router.post('/thumbnails/clear-cache', requireAdminMiddleware, async (request, response) => {
    try {
        const result = clearThumbnailCacheForUser(request.user.directories);
        response.json({
            ok: true,
            cleared: result,
            message: `Cleared ${result.filesDeleted} cached thumbnail file${result.filesDeleted === 1 ? '' : 's'}.`,
        });
    } catch (error) {
        console.error('Failed to clear thumbnail cache.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to clear thumbnail cache.' });
    }
});

router.post('/logs', requireAdminMiddleware, async (request, response) => {
    try {
        const limit = normalizeInteger(request.body?.limit, { min: 50, max: 600, fallback: 250 });
        const afterId = normalizeInteger(request.body?.afterId, { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });

        response.json(getServerLogSnapshot({ limit, afterId }));
    } catch (error) {
        console.error('Failed to read server console logs.', error);
        response.status(500).json({ error: error.message || 'Failed to read server console logs.' });
    }
});

router.get('/server-plugins/capabilities', requireAdminMiddleware, (_request, response) => {
    const capabilities = getServerPluginUpdateCapabilities();
    const serverPluginsEnabled = getConfigValue('enableServerPlugins', false, 'boolean');

    response.json({
        ...capabilities,
        available: capabilities.available && serverPluginsEnabled,
        serverPluginsEnabled,
        serverBootId: getServerBootId(),
    });
});

router.post('/server-plugins/apply-release', requireAdminMiddleware, async (request, response) => {
    let stagedUpdate = null;
    let cancelHandoff = null;

    try {
        if (!getConfigValue('enableServerPlugins', false, 'boolean')) {
            return response.status(409).json({
                error: 'Server plugins are disabled in config.yaml.',
                code: 'server_plugins_disabled',
            });
        }

        const capabilities = getServerPluginUpdateCapabilities();
        if (!capabilities.available) {
            return response.status(503).json({
                error: capabilities.safeRestart
                    ? 'Git and npm are required for automatic server plugin updates.'
                    : 'This SillyBunny process is not managed by the built-in supervisor.',
                code: capabilities.safeRestart ? 'tooling_unavailable' : 'safe_restart_unavailable',
            });
        }

        stagedUpdate = await stageServerPluginRelease({
            pluginsRoot: path.join(serverDirectory, 'plugins'),
            directoryName: request.body?.directoryName,
            targetVersion: request.body?.targetVersion,
        });

        if (stagedUpdate.action === 'unchanged') {
            scheduleRestart(response);
            return response.status(202).json({
                ok: true,
                action: 'restart',
                restarting: true,
                currentVersion: stagedUpdate.currentVersion,
                targetVersion: stagedUpdate.targetVersion,
                serverBootId: getServerBootId(),
                message: `Server plugin v${stagedUpdate.targetVersion} is installed. Restarting SillyBunny to activate it.`,
            });
        }

        cancelHandoff = await scheduleServerPluginUpdate(response, stagedUpdate);

        return response.status(202).json({
            ok: true,
            action: 'updated',
            restarting: true,
            currentVersion: stagedUpdate.currentVersion,
            targetVersion: stagedUpdate.targetVersion,
            tag: stagedUpdate.tag,
            commit: stagedUpdate.commit,
            serverBootId: getServerBootId(),
            message: `Server plugin ${stagedUpdate.tag} staged. Restarting SillyBunny to replace it safely.`,
        });
    } catch (error) {
        if (cancelHandoff) {
            await cancelHandoff();
        } else if (!error.serverPluginHandoffManaged) {
            discardStagedServerPluginRelease(stagedUpdate);
        }
        console.error('Failed to apply server plugin release.', error);
        return response.status(error.status || 500).json({
            error: error.message || 'Failed to apply server plugin release.',
            code: error.code || 'server_plugin_update_failed',
        });
    }
});

router.post('/restart', requireAdminMiddleware, async (_request, response) => {
    try {
        scheduleRestart(response);
        response.status(202).json({
            ok: true,
            restarting: true,
            serverBootId: getServerBootId(),
            message: `${APP_NAME} is restarting.`,
        });
    } catch (error) {
        console.error('Failed to restart server.', error);
        response.status(500).json({ error: error.message || 'Failed to restart server.' });
    }
});

router.post('/update', requireAdminMiddleware, async (_request, response) => {
    let git = null;
    let stashed = false;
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
        let stashPopWarning = null;

        if (repository.hasLocalChanges) {
            if (!autoStash) {
                return response.status(409).json({ error: repository.message || 'Local changes are present, so auto-update is blocked.', repository });
            }
            try {
                await git.stash(['push', '-u', '-m', 'SillyBunny auto-stash before update']);
                stashed = true;
                console.info('Local changes, including untracked files, stashed before update.');
            } catch (stashError) {
                console.error('Failed to stash local changes.', stashError);
                return response.status(500).json({ error: 'Failed to stash local changes: ' + stashError.message });
            }
        }

        if (repository.ahead > 0 && repository.behind > 0) {
            if (stashed) {
                stashPopWarning = await restoreAutoStash(git, { reason: 'after diverged-branch update stop' });
            }
            return response.status(409).json({ error: repository.message || 'This branch has diverged from upstream.', repository, stashed, stashPopWarning });
        }

        if (repository.behind === 0) {
            if (stashed) {
                stashPopWarning = await restoreAutoStash(git, { reason: 'after no-op update' });
            }
            return response.json({
                updated: false,
                restarting: false,
                stashed,
                stashPopWarning,
                message: `Already up to date on ${repository.branch || 'current branch'} tracking ${repository.trackingBranch}.`,
                repository,
            });
        }

        await git.fetch();

        // SillyBunny: block APK updates requiring a newer runtime before merging.
        const androidAppGate = await checkAndroidAppGate(git, { ref: repository.trackingBranch, branch: repository.branch });
        if (androidAppGate.blocked) {
            if (stashed) {
                stashPopWarning = await restoreAutoStash(git, { reason: 'after the Android app update gate stopped the update' });
            }
            return response.status(409).json({
                error: 'This SillyBunny update requires a newer version of the Android app. Update the SillyBunny APK first, and try again.',
                code: ANDROID_APP_UPDATE_REQUIRED,
                required: androidAppGate.required,
                installed: androidAppGate.installed,
                reason: androidAppGate.reason,
                repository,
                stashed,
                stashPopWarning,
            });
        }

        // SillyBunny: merge the checked APK commit even if a concurrent fetch moves the ref.
        await git.raw(['merge', '--ff-only', androidAppGate.commit ?? repository.trackingBranch]);

        if (stashed) {
            stashPopWarning = await restoreAutoStash(git, { reason: 'after update' });
        }

        const install = await installUpdateDependencies();

        const nextRepository = await getRepositoryStatus();
        const nextVersion = await getVersion();

        scheduleRestart(response, { reloadSupervisor: true });

        response.status(202).json({
            updated: true,
            restarting: true,
            stashed,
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
        let stashPopWarning = null;
        if (stashed && git) {
            stashPopWarning = await restoreAutoStash(git, { reason: 'after update failure' });
        }
        response.status(500).json({
            error: error.message || 'Failed to update SillyBunny.',
            stashed,
            stashPopWarning,
        });
    }
});

router.post('/branches', requireAdminMiddleware, async (_request, response) => {
    try {
        if (!commandExistsSync('git')) {
            return response.status(400).json({ error: 'Git is not available in this environment.' });
        }

        const git = simpleGit({ baseDir: serverDirectory, ...GIT_OPTIONS });
        const isRepo = await isGitRepository(git, hasOwnGitCheckout(serverDirectory));

        if (!isRepo) {
            return response.status(400).json({ error: NON_GIT_REPOSITORY_MESSAGE });
        }

        // Get current branch
        const currentBranch = toTrimmedString(await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''));
        const trackingBranch = toTrimmedString(await git.revparse(['--abbrev-ref', '@{u}']).catch(() => ''));
        const displayBranch = getStatusDisplayBranch(currentBranch, trackingBranch);

        // Get all remote branches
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
});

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

router.post('/switch-branch', requireAdminMiddleware, async (request, response) => {
    let git = null;
    let stashed = false;
    try {
        const branch = String(request.body?.branch ?? '').trim();
        const autoStash = Boolean(request.body?.autoStash);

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

        // Check for local changes
        const gitStatus = await git.status();
        const hasLocalChanges = !gitStatus.isClean();

        if (hasLocalChanges && !autoStash) {
            return response.status(400).json({
                error: 'You have local changes. Enable auto-stash or commit/discard your changes first.',
                hasLocalChanges: true,
                changedFiles: gitStatus.files.slice(0, 10).map(f => f.path),
            });
        }

        // Stash if needed
        if (hasLocalChanges && autoStash) {
            await git.stash(['push', '-u', '-m', `Auto-stash before switching to ${branch}`]);
            stashed = true;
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
        // SillyBunny: check whether a local branch already exists before gating non-runtime APK switches.
        const hasLocalBranch = androidApp && !useRuntimeBranch
            ? Boolean(await git.revparse(['--verify', `refs/heads/${branch}`]).catch(() => ''))
            : false;
        const gateRef = hasLocalBranch ? `refs/heads/${branch}` : (remoteBranch || branch);

        // SillyBunny: gate the resolved APK branch before either checkout path.
        const androidAppGate = await checkAndroidAppGate(git, { ref: gateRef, branch: currentBranch });
        if (androidAppGate.blocked) {
            let stashPopWarning = null;
            const wasStashed = stashed;
            if (stashed) {
                stashPopWarning = await restoreAutoStash(git, { reason: 'after the Android app update gate stopped the branch switch' });
                stashed = false;
            }
            return response.status(409).json({
                error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.',
                code: ANDROID_APP_UPDATE_REQUIRED,
                required: androidAppGate.required,
                installed: androidAppGate.installed,
                reason: androidAppGate.reason,
                branch,
                stashed: wasStashed,
                stashPopWarning,
            });
        }

        if (useRuntimeBranch) {
            // SillyBunny: keep runtime APK checkouts pinned to the checked commit.
            await git.raw(['checkout', '-B', currentBranch, androidAppGate.commit ?? remoteBranch]);
            await git.raw(['branch', `--set-upstream-to=${remoteBranch}`, currentBranch]);
        } else if (androidApp) {
            // SillyBunny: pin non-runtime APK checkouts to the exact commit approved by the Android gate.
            if (hasLocalBranch) {
                await git.raw(['checkout', '-B', branch, androidAppGate.commit]);
            } else if (remoteBranch && remoteBranch !== branch) {
                await git.raw(['checkout', '-b', branch, androidAppGate.commit]);
                await git.raw(['branch', `--set-upstream-to=${remoteBranch}`, branch]);
            } else {
                await git.raw(['checkout', '--detach', androidAppGate.commit]);
            }
        } else {
            await git.checkout(branch);
        }

        // Try to pop stash if we stashed
        let stashRestored = false;
        const wasStashed = stashed;
        if (stashed) {
            stashed = false;
            try {
                await git.stash(['pop']);
                stashRestored = true;
            } catch (stashError) {
                console.warn('Failed to restore stash after branch switch:', stashError);
            }
        }

        // Schedule restart
        scheduleRestart(response, { reloadSupervisor: true });

        response.status(202).json({
            ok: true,
            branch,
            stashed: wasStashed,
            stashRestored,
            restarting: true,
            message: `Switched to branch "${branch}". Restarting SillyBunny now.`,
        });
    } catch (error) {
        if (git && stashed) {
            await restoreAutoStash(git, { reason: 'after switching branch failed' });
        }
        console.error('Failed to switch branch.', error);
        response.status(500).json({ error: error.message || 'Failed to switch branch.' });
    }
});
