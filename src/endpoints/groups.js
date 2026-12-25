import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import { default as writeFileAtomic } from 'write-file-atomic';

import { color, getConfigValue, tryParse, tryWriteFileSync } from '../util.js';
import { getFileNameValidationFunction } from '../middleware/validateFileName.js';
import { clearChatRecoveryState, createGroupChatTarget, markChatDeleted, runChatRecoveryBestEffort } from '../chat-recovery.js';
// SillyBunny: serialize group date-added sidecar writes through non-blocking async locks so concurrent routes do not stall the event loop.
import { createEntityDateAddedAsync, ensureEntityDateAddedAsync, reconcileEntityDateAddedAsync, removeEntityDateAddedAsync } from '../entity-date-added.js';
// SillyBunny: validate cached group JSON against settled file stamps so same-tick rewrites miss the cache.
import { isFileStampCurrent, statFileStamp } from '../file-stamp.js';
import { getGroupChatPath } from './chats.js';

export const router = express.Router();
const isChatBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', 25, 'number'));
const getEntityDateAddedRoot = directories => directories.root || path.dirname(directories.groups);
// SillyBunny: store a per-user signature of groups/*.json outside groups/ so unchanged boots skip reparsing group files while newly copied legacy groups still trigger migration.
const GROUPS_METADATA_MARKER_DIR = '_groups_metadata';
export const GROUPS_MIGRATED_MARKER_FILE = '.migrated-v1';
// SillyBunny: bump when migrateGroupChatsMetadataFormat gains or changes a step. The marker covers only the file list, so without a new version unchanged groups would never run the new step.
export const GROUPS_MIGRATION_VERSION = 1;

/**
 * Returns the marker file path indicating legacy group chat metadata migration has completed for a user.
 * Stored under the user metadata root rather than `groups/` so directory listings of `groups/` stay clean.
 * @param {import('../users.js').UserDirectoryList} userDirs
 * @returns {string}
 */
export function getGroupsMigrationMarkerPath(userDirs) {
    return path.join(getEntityDateAddedRoot(userDirs), GROUPS_METADATA_MARKER_DIR, GROUPS_MIGRATED_MARKER_FILE);
}

function readGroupsMigrationMarker(markerPath) {
    try {
        if (!fs.existsSync(markerPath)) {
            return null;
        }
        return fs.readFileSync(markerPath, 'utf8').trim();
    } catch {
        return null;
    }
}

async function readGroupsDirectoryState(groupsDir) {
    const groupFiles = await fsPromises.readdir(groupsDir, { withFileTypes: true });
    const jsonNames = groupFiles
        .filter(entry => entry.isFile() && path.extname(entry.name) === '.json')
        .map(entry => entry.name)
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const parts = [];
    for (const name of jsonNames) {
        try {
            const stat = fs.statSync(path.join(groupsDir, name));
            parts.push(`${name}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
        } catch {
            parts.push(`${name}:missing`);
        }
    }
    return {
        groupFiles,
        signature: `v${GROUPS_MIGRATION_VERSION}:${parts.join('|')}`,
    };
}
const getGroupDateAddedFallback = stat => [Number(stat.birthtimeMs), Number(stat.ctimeMs), Number(stat.mtimeMs)]
    .find(timestamp => Number.isFinite(timestamp) && timestamp > 0) ?? Date.now();

// SillyBunny: bounded file-stamp LRU cache for parsed group JSON files, invalidated on create/edit/delete/migration.
const MAX_GROUP_JSON_CACHE_ENTRIES = 512;
/** @type {Map<string, { stamp: import('../file-stamp.js').FileStamp, data: any }>} */
const groupJsonCache = new Map();

function readCachedGroupJson(filePath, stamp) {
    const cacheKey = path.resolve(filePath);
    const cached = groupJsonCache.get(cacheKey);
    if (cached && isFileStampCurrent(cached.stamp, stamp)) {
        groupJsonCache.delete(cacheKey);
        groupJsonCache.set(cacheKey, cached);
        return structuredClone(cached.data);
    }

    const fileContents = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(fileContents);
    if (groupJsonCache.has(cacheKey)) {
        groupJsonCache.delete(cacheKey);
    } else if (groupJsonCache.size >= MAX_GROUP_JSON_CACHE_ENTRIES) {
        const oldestKey = groupJsonCache.keys().next().value;
        groupJsonCache.delete(oldestKey);
    }
    groupJsonCache.set(cacheKey, {
        stamp,
        data: structuredClone(parsed),
    });
    return parsed;
}

function invalidateGroupJsonCache(filePath) {
    groupJsonCache.delete(path.resolve(filePath));
}

export function clearGroupsCache() {
    groupJsonCache.clear();
}

export function getGroupsCacheStats() {
    return { size: groupJsonCache.size, maxEntries: MAX_GROUP_JSON_CACHE_ENTRIES };
}

/**
 * Warns if group data contains deprecated metadata keys and removes them.
 * @param {object} groupData Group data object
 */
function warnOnGroupMetadata(groupData) {
    if (typeof groupData !== 'object' || groupData === null) {
        return;
    }
    ['chat_metadata', 'past_metadata'].forEach(key => {
        if (Object.hasOwn(groupData, key)) {
            console.warn(color.yellow(`Group JSON data for "${groupData.id}" contains deprecated key "${key}".`));
            delete groupData[key];
        }
    });
}

// SillyBunny: other routes join stored chat IDs into paths, so a group may store only IDs that name a file inside the group chats folder.
/**
 * Checks the chat list in the body of a group create or edit request.
 * @param {import('express').Request} request Request whose body holds the group data
 * @returns {boolean} False when the body has a chat list with an ID that names no file inside the group chats folder
 */
function hasValidChatIds(request) {
    const { chats } = request.body;
    return !Array.isArray(chats) || chats.every(chatId => getGroupChatPath(request.user.directories.groupChats, chatId) !== null);
}

/**
 * Migrates group metadata to include chat metadata for each group chat instead of the group itself.
 * @param {import('../users.js').UserDirectoryList[]} userDirectories Listing of all users' directories
 */
export async function migrateGroupChatsMetadataFormat(userDirectories) {
    for (const userDirs of userDirectories) {
        try {
            // SillyBunny: skip re-parsing every group and chat file once this exact groups/*.json snapshot has migrated cleanly.
            const markerPath = getGroupsMigrationMarkerPath(userDirs);
            const beforeState = await readGroupsDirectoryState(userDirs.groups);
            if (readGroupsMigrationMarker(markerPath) === beforeState.signature) {
                continue;
            }
            let anyDataMigrated = false;
            let migrationClean = true;
            const backupPath = path.join(userDirs.backups, '_group_metadata_update');
            const { groupFiles } = beforeState;
            const groupChatFiles = await fsPromises.readdir(userDirs.groupChats, { withFileTypes: true });
            // SillyBunny: capture addition dates asynchronously before metadata migration rewrites group files.
            await reconcileEntityDateAddedAsync(
                getEntityDateAddedRoot(userDirs),
                'groups',
                groupFiles
                    .filter(groupFile => groupFile.isFile() && path.extname(groupFile.name) === '.json')
                    .map(groupFile => ({
                        groupFile,
                        filePath: path.join(userDirs.groups, groupFile.name),
                    }))
                    .map(({ groupFile, filePath }) => {
                        try {
                            return { id: groupFile.name, fallback: getGroupDateAddedFallback(fs.statSync(filePath)) };
                        } catch {
                            return null;
                        }
                    })
                    .filter(Boolean),
            );
            for (const groupFile of groupFiles) {
                try {
                    const isJsonFile = groupFile.isFile() && path.extname(groupFile.name) === '.json';
                    if (!isJsonFile) {
                        continue;
                    }
                    const groupFilePath = path.join(userDirs.groups, groupFile.name);
                    const groupDataRaw = await fsPromises.readFile(groupFilePath, 'utf8');
                    const groupData = tryParse(groupDataRaw) || {};
                    const needsMigration = ['chat_metadata', 'past_metadata'].some(key => Object.hasOwn(groupData, key));
                    if (!needsMigration) {
                        continue;
                    }
                    if (!fs.existsSync(backupPath)) {
                        await fsPromises.mkdir(backupPath, { recursive: true });
                    }
                    await fsPromises.copyFile(groupFilePath, path.join(backupPath, groupFile.name));
                    const allMetadata = {
                        ...(groupData.past_metadata || {}),
                        [groupData.chat_id]: (groupData.chat_metadata || {}),
                    };
                    if (!Array.isArray(groupData.chats)) {
                        // SillyBunny: a skipped group still has its legacy keys, so the marker must not claim this snapshot is migrated.
                        migrationClean = false;
                        console.warn(color.yellow(`Group ${groupFile.name} has no chats array, skipping migration.`));
                        continue;
                    }
                    for (const chatId of groupData.chats) {
                        try {
                            const chatFileName = sanitize(`${chatId}.jsonl`);
                            const chatFileDirent = groupChatFiles.find(f => f.isFile() && f.name === chatFileName);
                            if (!chatFileDirent) {
                                console.warn(color.yellow(`Group chat file ${chatId} not found, skipping migration.`));
                                continue;
                            }
                            const chatFilePath = path.join(userDirs.groupChats, chatFileName);
                            const chatMetadata = allMetadata[chatId] || {};
                            const chatDataRaw = await fsPromises.readFile(chatFilePath, 'utf8');
                            const chatData = chatDataRaw.split('\n').filter(line => line.trim()).map(line => tryParse(line)).filter(Boolean);
                            const alreadyHasMetadata = chatData.length > 0 && Object.hasOwn(chatData[0], 'chat_metadata');
                            if (alreadyHasMetadata) {
                                console.log(color.yellow(`Group chat ${chatId} already has chat metadata, skipping update.`));
                                continue;
                            }
                            await fsPromises.copyFile(chatFilePath, path.join(backupPath, chatFileName));
                            const chatHeader = { chat_metadata: chatMetadata, user_name: 'unused', character_name: 'unused' };
                            const newChatData = [chatHeader, ...chatData];
                            const newChatDataRaw = newChatData.map(entry => JSON.stringify(entry)).join('\n');
                            await writeFileAtomic(chatFilePath, newChatDataRaw, 'utf8');
                            console.log(`Updated group chat data format for ${chatId}`);
                            anyDataMigrated = true;
                        } catch (chatError) {
                            migrationClean = false;
                            console.error(color.red(`Could not update existing chat data for ${chatId}`), chatError);
                        }
                    }
                    delete groupData.chat_metadata;
                    delete groupData.past_metadata;
                    await writeFileAtomic(groupFilePath, JSON.stringify(groupData, null, 4), 'utf8');
                    // SillyBunny: invalidate cached group JSON after metadata migration writes the file.
                    invalidateGroupJsonCache(groupFilePath);
                    console.log(`Migrated group chats metadata for group: ${groupData.id}`);
                    anyDataMigrated = true;
                } catch (groupError) {
                    migrationClean = false;
                    console.error(color.red(`Could not process group file ${groupFile.name}`), groupError);
                }
            }
            if (anyDataMigrated) {
                console.log(color.green(`Completed migration of group chats metadata for user at ${userDirs.root}`));
                console.log(color.cyan(`Backups of modified files are located at ${backupPath}`));
            }
            // SillyBunny: persist the post-migration groups/*.json signature only when every group migrated cleanly.
            if (migrationClean) {
                const persistedSignature = anyDataMigrated
                    ? (await readGroupsDirectoryState(userDirs.groups)).signature
                    : beforeState.signature;
                await fsPromises.mkdir(path.dirname(markerPath), { recursive: true });
                await writeFileAtomic(markerPath, `${persistedSignature}\n`, 'utf8');
            }
        } catch (directoryError) {
            console.error(color.red(`Error migrating group chats metadata for user at ${userDirs.root}`), directoryError);
        }
    }
}

// SillyBunny: async handler with outer try/catch so awaited date-added reconciliation cannot reject unhandled in Express 4.
router.post('/all', async (request, response) => {
    try {
        const groups = [];

        if (!fs.existsSync(request.user.directories.groups)) {
            fs.mkdirSync(request.user.directories.groups);
        }

        const files = fs.readdirSync(request.user.directories.groups).filter(x => path.extname(x) === '.json');
        const chats = fs.readdirSync(request.user.directories.groupChats).filter(x => path.extname(x) === '.jsonl');
        const chatFileSet = new Set(chats);
        // SillyBunny: capture file stamps once per group file so both date-added fallback and JSON cache validation share one stat.
        /** @type {Map<string, { stats: import('node:fs').BigIntStats, stamp: import('../file-stamp.js').FileStamp }>} */
        const groupStats = new Map();
        const dateAddedEntries = files.map(file => {
            try {
                const stamped = statFileStamp(path.join(request.user.directories.groups, file));
                groupStats.set(file, stamped);
                return { id: file, fallback: getGroupDateAddedFallback(stamped.stats) };
            } catch {
                return null;
            }
        }).filter(Boolean);
        // SillyBunny: reconcile group date-added metadata with the non-blocking async lock so concurrent requests queue without Atomics.wait.
        const dateAddedByFile = await reconcileEntityDateAddedAsync(
            getEntityDateAddedRoot(request.user.directories),
            'groups',
            dateAddedEntries,
        );

        files.forEach(function (file) {
            try {
                const filePath = path.join(request.user.directories.groups, file);
                const stamped = groupStats.get(file) ?? statFileStamp(filePath);
                // SillyBunny: reuse cached parsed group JSON when its settled file stamp is unchanged.
                const group = readCachedGroupJson(filePath, stamped.stamp);
                group.date_added = dateAddedByFile.get(file);
                group.create_date = new Date(Number(stamped.stats.birthtimeMs)).toISOString();

                let chat_size = 0;
                let date_last_chat = 0;
                let latestChatId = null;

                if (Array.isArray(group.chats)) {
                    /** @type {string[]} */
                    const normalizedChats = [];
                    const seenChats = new Set();

                    for (const rawChatId of group.chats) {
                        const chatId = String(rawChatId);
                        const chatFileName = sanitize(`${chatId}.jsonl`);

                        if (seenChats.has(chatId) || !chatFileSet.has(chatFileName)) {
                            continue;
                        }

                        seenChats.add(chatId);
                        normalizedChats.push(chatId);

                        const chatStat = fs.statSync(path.join(request.user.directories.groupChats, chatFileName));
                        chat_size += chatStat.size;

                        if (chatStat.mtimeMs >= date_last_chat) {
                            date_last_chat = chatStat.mtimeMs;
                            latestChatId = chatId;
                        }
                    }

                    // If at least one real group chat still exists, prefer the on-disk truth over
                    // stale chat IDs that were saved without a corresponding JSONL.
                    if (normalizedChats.length > 0) {
                        group.chats = normalizedChats;

                        if (!normalizedChats.includes(String(group.chat_id ?? ''))) {
                            group.chat_id = latestChatId ?? normalizedChats[normalizedChats.length - 1];
                        }
                    }
                }

                group.date_last_chat = date_last_chat;
                group.chat_size = chat_size;
                groups.push(group);
            } catch (error) {
                console.error(error);
            }
        });

        return response.send(groups);
    } catch (error) {
        console.error('Could not read groups.', error);
        return response.sendStatus(500);
    }
});

// SillyBunny: async handler with outer try/catch so awaited date-added sidecar creation cannot reject unhandled in Express 4.
router.post('/create', async (request, response) => {
    try {
        if (!request.body) {
            return response.sendStatus(400);
        }
        // SillyBunny: check the chat list before the group is stored, because other routes join its IDs into paths.
        if (!hasValidChatIds(request)) {
            return response.sendStatus(400);
        }

        warnOnGroupMetadata(request.body);
        const id = String(Date.now());
        const groupMetadata = {
            id: id,
            name: request.body.name ?? 'New Group',
            members: request.body.members ?? [],
            avatar_url: request.body.avatar_url,
            allow_self_responses: !!request.body.allow_self_responses,
            activation_strategy: request.body.activation_strategy ?? 0,
            generation_mode: request.body.generation_mode ?? 0,
            disabled_members: request.body.disabled_members ?? [],
            fav: request.body.fav,
            chat_id: request.body.chat_id ?? id,
            chats: request.body.chats ?? [id],
            generation_mode_join_prefix: request.body.generation_mode_join_prefix ?? '',
            generation_mode_join_suffix: request.body.generation_mode_join_suffix ?? '',
            // SillyBunny: the frontend create payload carries hideMutedSprites and member_models, so they are
            // whitelisted here. Without that the route drops them when it creates the group.
            hideMutedSprites: !!request.body.hideMutedSprites,
            member_models: (request.body.member_models && typeof request.body.member_models === 'object' && !Array.isArray(request.body.member_models))
                ? request.body.member_models
                : {},
        };
        const pathToFile = path.join(request.user.directories.groups, sanitize(`${id}.json`));
        const fileData = JSON.stringify(groupMetadata, null, 4);

        if (!fs.existsSync(request.user.directories.groups)) {
            fs.mkdirSync(request.user.directories.groups);
        }

        const operationTime = Date.now();
        const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
        const fileName = path.basename(pathToFile);
        try {
            // SillyBunny: persist the initial header so the first ordinary open also works after a reload.
            const chatFilePath = path.join(request.user.directories.groupChats, sanitize(`${groupMetadata.chat_id}.jsonl`));
            if (!fs.existsSync(chatFilePath)) {
                const chatHeader = { chat_metadata: {}, user_name: 'unused', character_name: 'unused' };
                tryWriteFileSync(chatFilePath, JSON.stringify(chatHeader), 'utf8', { expectedFileAbsent: true, durable: true });
            }
            tryWriteFileSync(pathToFile, fileData);
            // SillyBunny: invalidate cached group JSON on create.
            invalidateGroupJsonCache(pathToFile);
        } catch (error) {
            console.error('Could not create group data.', error);
            return response.sendStatus(500);
        }
        try {
            // SillyBunny: record group creation date asynchronously without blocking the event loop.
            await createEntityDateAddedAsync(dateAddedRoot, 'groups', fileName, operationTime);
        } catch (metadataError) {
            console.error('Could not record date-added metadata after creating a group.', metadataError);
        }
        return response.send(groupMetadata);
    } catch (error) {
        console.error('Could not create group data.', error);
        return response.sendStatus(500);
    }
});

// SillyBunny: async handler with outer try/catch so awaited date-added sidecar updates cannot reject unhandled in Express 4.
router.post('/edit', getFileNameValidationFunction('id'), async (request, response) => {
    try {
        if (!request.body || !request.body.id) {
            return response.sendStatus(400);
        }
        // SillyBunny: check the chat list before the group is stored, because other routes join its IDs into paths.
        if (!hasValidChatIds(request)) {
            return response.sendStatus(400);
        }
        warnOnGroupMetadata(request.body);
        const id = request.body.id;
        const pathToFile = path.join(request.user.directories.groups, sanitize(`${id}.json`));
        const fileData = JSON.stringify(request.body, null, 4);
        const operationTime = Date.now();
        const fileExists = fs.existsSync(pathToFile);
        const migrationFallback = fileExists ? getGroupDateAddedFallback(fs.statSync(pathToFile)) : operationTime;
        const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
        const fileName = path.basename(pathToFile);

        if (fileExists) {
            // SillyBunny: preserve existing group date-added metadata asynchronously before rewriting the file.
            await ensureEntityDateAddedAsync(
                dateAddedRoot,
                'groups',
                fileName,
                migrationFallback,
                operationTime,
            );
            // SillyBunny: a delete that ran while the sidecar call waited has removed the group, and this edit came first, so writing would bring the group back.
            if (fs.existsSync(pathToFile)) {
                tryWriteFileSync(pathToFile, fileData);
                // SillyBunny: invalidate cached group JSON on edit.
                invalidateGroupJsonCache(pathToFile);
            }
        } else {
            tryWriteFileSync(pathToFile, fileData);
            // SillyBunny: invalidate cached group JSON on edit.
            invalidateGroupJsonCache(pathToFile);
            try {
                // SillyBunny: record group creation date asynchronously when edit creates a missing file so concurrent edits do not stall the event loop.
                await createEntityDateAddedAsync(dateAddedRoot, 'groups', fileName, operationTime);
            } catch (metadataError) {
                console.error('Could not record date-added metadata after creating a group.', metadataError);
            }
        }
        return response.send({ ok: true });
    } catch (error) {
        console.error('Could not edit group data.', error);
        return response.sendStatus(500);
    }
});

router.post('/delete', getFileNameValidationFunction('id'), async (request, response) => {
    if (!request.body || !request.body.id) {
        return response.sendStatus(400);
    }
    // SillyBunny: converting another value to a file name can throw, and a throw before the try block leaves this async route uncaught.
    if (typeof request.body.id !== 'string' && typeof request.body.id !== 'number') {
        return response.sendStatus(400);
    }

    const id = request.body.id;
    const pathToGroup = path.join(request.user.directories.groups, sanitize(`${id}.json`));
    const dateAddedRoot = getEntityDateAddedRoot(request.user.directories);
    const groupFileName = path.basename(pathToGroup);

    try {
        // Delete group chats
        const group = JSON.parse(fs.readFileSync(pathToGroup, 'utf8'));
        /** @type {ReturnType<typeof createGroupChatTarget>[]} */
        let recoveryTargets = [];

        if (group && Array.isArray(group.chats)) {
            const chatFiles = group.chats.map(chat => sanitize(`${chat}.jsonl`));
            recoveryTargets = chatFiles.map(chatFile => createGroupChatTarget({
                groupChatsDirectory: request.user.directories.groupChats,
                backupDirectory: request.user.directories.backups,
                filename: chatFile,
                maxRecoveryStates: maxTotalChatBackups,
            }));
            if (isChatBackupEnabled) {
                // SillyBunny: tombstones keep intentional group deletion from looking like recoverable loss.
                for (const recoveryTarget of recoveryTargets) {
                    runChatRecoveryBestEffort(
                        () => markChatDeleted(recoveryTarget),
                        'Failed to mark chat recovery state for deletion; continuing with group deletion.',
                    );
                }
            }
            for (const chatFile of chatFiles) {
                console.info('Deleting group chat', chatFile);
                const pathToFile = path.join(request.user.directories.groupChats, chatFile);

                if (fs.existsSync(pathToFile)) {
                    fs.unlinkSync(pathToFile);
                }
            }
        }
        if (fs.existsSync(pathToGroup)) {
            fs.unlinkSync(pathToGroup);
        }
        // SillyBunny: invalidate cached group JSON on delete.
        invalidateGroupJsonCache(pathToGroup);
        try {
            // SillyBunny: remove deleted group date-added metadata asynchronously without blocking the event loop.
            await removeEntityDateAddedAsync(dateAddedRoot, 'groups', groupFileName);
        } catch (metadataError) {
            console.error('Could not remove date-added metadata after group deletion.', metadataError);
        }
        for (const recoveryTarget of recoveryTargets) {
            runChatRecoveryBestEffort(
                () => clearChatRecoveryState(recoveryTarget),
                'Failed to clear chat recovery state after group deletion.',
            );
        }
    } catch (error) {
        console.error('Could not delete group chats. Clean them up manually.', error);
        return response.sendStatus(500);
    }

    return response.send({ ok: true });
});
