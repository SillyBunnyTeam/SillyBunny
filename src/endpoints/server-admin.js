import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import express from 'express';
import _ from 'lodash';
import yaml from 'yaml';

import { APP_NAME, formatRuntimeLabel } from '../runtime.js';
import { getServerLogSnapshot } from '../server-log-buffer.js';
import { getInstallType } from '../install-type.js';
import {
    discardStagedServerPluginRelease,
    getServerPluginUpdateCapabilities,
    stageServerPluginRelease,
} from '../server-plugin-manager.js';
import {
    cancelServerPluginUpdateHandoff,
    prepareServerPluginUpdateHandoff,
} from '../server-plugin-update-ipc.js';
import { isPathInside } from '../path-containment.js';
import { serverDirectory } from '../server-directory.js';
import { getSecurityRisks, requireAdminMiddleware } from '../users.js';
import { getConfig, getConfigValue, getVersion, keyToEnv, toBoolean, tryWriteFileSync } from '../util.js';
import { getThumbnailDimensions, getThumbnailMobileDimensions, setThumbnailDimensions, setThumbnailMobileDimensions } from './image-metadata.js';
import { getThumbnailMobileRuntimeSettings, getThumbnailRuntimeSettings, setThumbnailMobileRuntimeSettings, setThumbnailRuntimeSettings } from './thumbnails.js';
import { normalizeCachingDepth, PROMPT_CACHING_DEFAULTS } from '../prompt-caching.js';
import { requestGracefulExit } from '../shutdown.js';
import { getServerBootId } from '../server-boot-marker.js';
import { createHttpError, parseOptionalBoolean } from '../server-admin-input.js';
import {
    getRepositoryStatus,
    registerServerAdminUpdaterRoutes,
    runExclusiveGitTask,
    sendGitRunBusy,
} from '../server-admin-updater.js';
import {
    LAUNCHER_ENV as RESTART_LAUNCHER_ENV,
    RESTART_EXIT_CODE,
    SERVER_PLUGIN_PREPARE_LEASE_MS,
    SERVER_PLUGIN_UPDATE_EXIT_CODE,
    SUPERVISOR_RELOAD_EXIT_CODE,
    SUPERVISED_ENV as RESTART_SUPERVISED_ENV,
} from '../server-supervisor.js';

const RESTART_RESPONSE_DELAY_MS = 200;
const CHAT_COMPLETION_CONFIG_DEFAULTS = Object.freeze({
    claude: Object.freeze({
        ...PROMPT_CACHING_DEFAULTS.claude,
        enableAdaptiveThinking: true,
    }),
    gemini: Object.freeze({
        apiVersion: 'v1beta',
        thoughtSignatures: true,
        ...PROMPT_CACHING_DEFAULTS.gemini,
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
const SILLYBUNNY_RECOMMENDED_THUMBNAILS = THUMBNAIL_CONFIG_DEFAULTS;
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
const SILLYBUNNY_RECOMMENDED_THUMBNAILS_MOBILE = THUMBNAIL_MOBILE_CONFIG_DEFAULTS;

export const router = express.Router();

function getConfigFilePath() {
    const configPath = globalThis.COMMAND_LINE_ARGS?.configPath;
    return path.resolve(configPath || path.join(serverDirectory, 'config.yaml'));
}

function assertRequestObject(value, fieldName = 'Request body') {
    if (value === undefined) {
        return {};
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw createHttpError(400, `${fieldName} must be an object.`);
    }
    return value;
}

function parseOptionalFiniteNumber(value, fieldName) {
    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw createHttpError(400, `${fieldName} must be a finite number.`);
        }
        return value;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
            return undefined;
        }
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) {
            throw createHttpError(400, `${fieldName} must be a finite number.`);
        }
        return parsed;
    }
    throw createHttpError(400, `${fieldName} must be a number.`);
}

// An absent value skips the stale-file check. Any other value that is not a finite number is a client mistake and must not skip it silently.
function parseExpectedLastModifiedMs(value) {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw createHttpError(400, 'expectedLastModifiedMs must be a finite number.');
    }
    return value;
}

function parseOptionalInteger(value, fieldName, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
    const numericValue = parseOptionalFiniteNumber(value, fieldName);
    if (numericValue === undefined) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.trunc(numericValue)));
}

function parseOptionalString(value, fieldName, fallback = '') {
    if (value === undefined || value === null) {
        return fallback;
    }
    if (typeof value !== 'string') {
        throw createHttpError(400, `${fieldName} must be a string.`);
    }
    return value;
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

// Lenient on purpose: it reads values from a config.yaml that a person may have edited, and falls back instead of failing.
// parseRequestThumbnailSettingsInput is the strict twin for request bodies.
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

function parseRequestThumbnailDimensionsPair(value, fieldName, fallback) {
    if (value === undefined || value === null) {
        return [...fallback];
    }
    if (!Array.isArray(value)) {
        throw createHttpError(400, `${fieldName} must be a [width, height] array.`);
    }
    return [
        parseOptionalInteger(value[0], `${fieldName}[0]`, { min: 1, max: 4096, fallback: fallback[0] }),
        parseOptionalInteger(value[1], `${fieldName}[1]`, { min: 1, max: 4096, fallback: fallback[1] }),
    ];
}

function parseRequestThumbnailSettingsInput(rawSettings, fieldName, { mobile = false } = {}) {
    const defaults = mobile ? THUMBNAIL_MOBILE_CONFIG_DEFAULTS : THUMBNAIL_CONFIG_DEFAULTS;
    const settings = assertRequestObject(rawSettings, fieldName);
    const rawFormat = parseOptionalString(settings.format, `${fieldName}.format`, defaults.format);
    const format = rawFormat.toLowerCase().trim() === 'png' ? 'png' : 'jpg';
    const dimensions = settings.dimensions === undefined || settings.dimensions === null
        ? {}
        : assertRequestObject(settings.dimensions, `${fieldName}.dimensions`);
    return {
        enabled: parseOptionalBoolean(settings.enabled, `${fieldName}.enabled`, defaults.enabled),
        format,
        quality: parseOptionalInteger(settings.quality, `${fieldName}.quality`, { min: 1, max: 100, fallback: defaults.quality }),
        dimensions: {
            bg: parseRequestThumbnailDimensionsPair(dimensions.bg, `${fieldName}.dimensions.bg`, defaults.dimensions.bg),
            avatar: parseRequestThumbnailDimensionsPair(dimensions.avatar, `${fieldName}.dimensions.avatar`, defaults.dimensions.avatar),
            persona: parseRequestThumbnailDimensionsPair(dimensions.persona, `${fieldName}.dimensions.persona`, defaults.dimensions.persona),
        },
    };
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

function resolveUserThumbnailDirectories(directories) {
    if (!directories || typeof directories !== 'object') {
        throw createHttpError(400, 'Thumbnail directory configuration is unavailable for the active user.');
    }
    const requiredKeys = [
        'root',
        'thumbnails',
        'thumbnailsBg',
        'thumbnailsAvatar',
        'thumbnailsPersona',
        'thumbnailsBgMobile',
        'thumbnailsAvatarMobile',
        'thumbnailsPersonaMobile',
    ];
    for (const key of requiredKeys) {
        if (typeof directories[key] !== 'string' || !directories[key].trim()) {
            throw createHttpError(400, 'Thumbnail directory configuration is unavailable for the active user.');
        }
    }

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

    if (!isPathInside(userRoot, thumbnailRoot)) {
        throw createHttpError(400, 'Thumbnail directory is outside the active user data folder.');
    }

    for (const directory of thumbnailSubdirectories) {
        if (!isPathInside(thumbnailRoot, directory)) {
            throw createHttpError(400, 'Thumbnail subdirectory is outside the thumbnail cache folder.');
        }
    }

    return { thumbnailRoot, thumbnailSubdirectories };
}

function clearThumbnailCacheForUser(resolvedDirectories) {
    const { thumbnailRoot, thumbnailSubdirectories } = resolvedDirectories;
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

function parseChatCompletionConfigInput(rawSettings, existingSettings = CHAT_COMPLETION_CONFIG_DEFAULTS) {
    const settings = assertRequestObject(rawSettings, 'settings');
    const claude = settings.claude === undefined || settings.claude === null
        ? {}
        : assertRequestObject(settings.claude, 'settings.claude');
    const gemini = settings.gemini === undefined || settings.gemini === null
        ? {}
        : assertRequestObject(settings.gemini, 'settings.gemini');
    const fallbackClaude = existingSettings?.claude ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude;
    const fallbackGemini = existingSettings?.gemini ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini;

    const rawDepth = parseOptionalFiniteNumber(claude.cachingAtDepth, 'settings.claude.cachingAtDepth');
    const cachingAtDepth = normalizeCachingDepth(
        rawDepth ?? fallbackClaude.cachingAtDepth ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.cachingAtDepth,
    );
    const rawApiVersion = parseOptionalString(
        gemini.apiVersion,
        'settings.gemini.apiVersion',
        fallbackGemini.apiVersion ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion,
    );

    return {
        claude: {
            enableSystemPromptCache: parseOptionalBoolean(
                claude.enableSystemPromptCache,
                'settings.claude.enableSystemPromptCache',
                fallbackClaude.enableSystemPromptCache ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableSystemPromptCache,
            ),
            cachingAtDepth,
            extendedTTL: parseOptionalBoolean(
                claude.extendedTTL,
                'settings.claude.extendedTTL',
                fallbackClaude.extendedTTL ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.extendedTTL,
            ),
            enableAdaptiveThinking: parseOptionalBoolean(
                claude.enableAdaptiveThinking,
                'settings.claude.enableAdaptiveThinking',
                fallbackClaude.enableAdaptiveThinking ?? CHAT_COMPLETION_CONFIG_DEFAULTS.claude.enableAdaptiveThinking,
            ),
        },
        gemini: {
            apiVersion: rawApiVersion.trim() || CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.apiVersion,
            thoughtSignatures: parseOptionalBoolean(
                gemini.thoughtSignatures,
                'settings.gemini.thoughtSignatures',
                fallbackGemini.thoughtSignatures ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.thoughtSignatures,
            ),
            enableSystemPromptCache: parseOptionalBoolean(
                gemini.enableSystemPromptCache,
                'settings.gemini.enableSystemPromptCache',
                fallbackGemini.enableSystemPromptCache ?? CHAT_COMPLETION_CONFIG_DEFAULTS.gemini.enableSystemPromptCache,
            ),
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

    let exitRequested = false;
    const requestRestartExit = () => {
        if (exitRequested) {
            return;
        }
        exitRequested = true;
        setTimeout(() => {
            const canReloadSupervisor = process.env[RESTART_LAUNCHER_ENV] === '1';
            const exitCode = reloadSupervisor && canReloadSupervisor ? SUPERVISOR_RELOAD_EXIT_CODE : RESTART_EXIT_CODE;
            if (reloadSupervisor && !canReloadSupervisor) {
                console.info('Restarting the server with the updated code now. The lightweight supervisor process keeps its current code until the next full stop/start; launching through Start.bat or start.sh lets updates reload it automatically.');
            }
            console.info(`Restart requested; exiting with code ${exitCode} for relaunch.`);
            requestGracefulExit(exitCode);
        }, RESTART_RESPONSE_DELAY_MS);
    };

    // A client that drops the connection before the reply ends never gives 'finish', and under Bun the response gets no
    // 'close' either, so the request socket is watched too. The restart is wanted in every case: whatever asked for it
    // is already on disk, and a server that stays up would run the old code.
    response.once('finish', requestRestartExit);
    response.once('close', requestRestartExit);
    response.req?.socket?.once?.('close', requestRestartExit);
    if (response.destroyed) {
        requestRestartExit();
    }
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
    return cancel;
}

// Cheap install classification for the client-side non-Git notice; no Git or network calls.
router.post('/install-type', requireAdminMiddleware, (_request, response) => {
    response.json({ installType: getInstallType() });
});

// A status check runs git status, git restore and git fetch, which can take index.lock during an update. While a git
// task runs it answers 409 at once instead of waiting: a wait can last minutes and ends in a restart that drops the
// connection. The panel shows the message where it shows any status error.
router.post('/status', requireAdminMiddleware, (_request, response) => runExclusiveGitTask(async () => {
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
}, () => sendGitRunBusy(response)));

// Apart from the status, which needs Git and the network, so that the notes show without them too.
router.post('/security-risks', requireAdminMiddleware, async (_request, response) => {
    response.json(await getSecurityRisks());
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
        const body = assertRequestObject(request.body);
        if (typeof body.content !== 'string') {
            return response.status(400).json({ error: 'Config content must be a string.' });
        }
        const content = body.content;
        const restart = parseOptionalBoolean(body.restart, 'restart', false);
        const expectedLastModifiedMs = parseExpectedLastModifiedMs(body.expectedLastModifiedMs);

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
        if (!yaml.isMap(parsed.contents)) {
            return response.status(400).json({ error: 'Config content must be a YAML mapping.' });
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
        const body = assertRequestObject(request.body);
        const restart = parseOptionalBoolean(body.restart, 'restart', false);
        const expectedLastModifiedMs = parseExpectedLastModifiedMs(body.expectedLastModifiedMs);
        const { configPath, stat, document } = readConfigDocument();
        const normalizedSettings = parseChatCompletionConfigInput(body.settings, getChatCompletionConfigState(document));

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
        const body = assertRequestObject(request.body);
        const clearCache = parseOptionalBoolean(body.clearCache, 'clearCache', false);
        const expectedLastModifiedMs = parseExpectedLastModifiedMs(body.expectedLastModifiedMs);
        const normalizedSettings = parseRequestThumbnailSettingsInput(body.settings, 'settings');
        const normalizedMobileSettings = parseRequestThumbnailSettingsInput(body.mobileSettings, 'mobileSettings', { mobile: true });
        const resolvedThumbnailDirs = clearCache ? resolveUserThumbnailDirectories(request.user?.directories) : null;
        const { configPath, stat, document } = readConfigDocument();

        ensureExpectedConfigMtime(stat, expectedLastModifiedMs);
        applyThumbnailConfigState(document, normalizedSettings, normalizedMobileSettings);

        const nextStat = writeConfigDocument(configPath, document);
        applyThumbnailRuntimeConfig(normalizedSettings, normalizedMobileSettings);

        let clearResult = null;
        if (resolvedThumbnailDirs) {
            clearResult = clearThumbnailCacheForUser(resolvedThumbnailDirs);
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
        const result = clearThumbnailCacheForUser(resolveUserThumbnailDirectories(request.user?.directories));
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
        const body = assertRequestObject(request.body);
        const limit = parseOptionalInteger(body.limit, 'limit', { min: 50, max: 600, fallback: 250 });
        const afterId = parseOptionalInteger(body.afterId, 'afterId', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });

        response.json(getServerLogSnapshot({ limit, afterId }));
    } catch (error) {
        console.error('Failed to read server console logs.', error);
        response.status(error.status || 500).json({ error: error.message || 'Failed to read server console logs.' });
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
        const body = assertRequestObject(request.body);
        if (typeof body.directoryName !== 'string') {
            return response.status(400).json({
                error: 'Server plugin directoryName is invalid.',
                code: 'invalid_directory',
            });
        }
        if (typeof body.targetVersion !== 'string') {
            return response.status(400).json({
                error: 'targetVersion must be a stable X.Y.Z release version.',
                code: 'invalid_version',
            });
        }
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
            directoryName: body.directoryName,
            targetVersion: body.targetVersion,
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

registerServerAdminUpdaterRoutes(router, { scheduleRestart });
