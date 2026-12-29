// Native Node Modules
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import process from 'node:process';
import { Buffer } from 'node:buffer';

// Express and other dependencies
import storage from 'node-persist';
import express from 'express';
import mime from 'mime-types';
// SillyBunny: archiver is lazy-loaded only as a ZIP64 backup fallback; routine backups stream with lazy fflate.
import _ from 'lodash';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import sanitize from 'sanitize-filename';
import ipMatching from 'ip-matching';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';

import { USER_DIRECTORY_TEMPLATE, DEFAULT_USER, PUBLIC_DIRECTORIES, SETTINGS_FILE, UPLOADS_DIRECTORY } from './constants.js';
import { getConfigValue, color, delay, generateTimestamp, invalidateFirefoxCache, isPathUnderParent, recoverFileWriteSync, resolveFileInDirectory, setPermissionsSync, setUserFileHeaders } from './util.js';
import { allowKeysExposure, readSecret, writeSecret, SECRETS_FILE } from './endpoints/secrets.js';
import { getContentOfType } from './endpoints/content-manager.js';
import { serverDirectory } from './server-directory.js';
import { filterValidIpPatterns, getIpAddress, getIpFromRequest, retryAfter } from './express-common.js';
import { extensionsEnabledFeatureGuard } from './endpoints/extensions.js';
import { setStoredMediaHeaders } from './stored-media-headers.js'; // SillyBunny: gives the stored images route its own content type and nosniff.
import { BACKUP_DEFLATE_LEVEL, NativeDeflateZipEntry, getZipEntryName, getZipUnixAttributes } from './zip-native-deflate.js'; // SillyBunny: native zlib deflate, Unix modes and cleaned names for the backup ZIP entries.
import { SIGNED_OUT_HEADER } from './middleware/sillybunny-page-headers.js'; // SillyBunny: tells a page that its session ended.
import { ADMINISTRATORS, raiseNotification } from './sillybunny-notifications.js'; // SillyBunny: a failed migration reaches the administrators in the app.
import { sameFileIdentity } from './file-identity.js'; // SillyBunny: tolerate libuv < 1.51 Windows lstat dev === 0 when matching against fstat dev.

export const KEY_PREFIX = 'user:';
const AVATAR_PREFIX = 'avatar:';
const ENABLE_ACCOUNTS = getConfigValue('enableUserAccounts', false, 'boolean');
const AUTHELIA_AUTH = getConfigValue('sso.autheliaAuth', false, 'boolean');
const AUTHENTIK_AUTH = getConfigValue('sso.authentikAuth', false, 'boolean');
const PER_USER_BASIC_AUTH = getConfigValue('perUserBasicAuth', false, 'boolean');
const ANON_CSRF_SECRET = crypto.randomBytes(64).toString('base64');
// SillyBunny: preserve the explicit ['*'] wildcard documented in config.yaml before validating IP/CIDR entries.
const RAW_TRUSTED_PROXIES = getConfigValue('sso.trustedProxies', ['127.0.0.1', '::1']);
const TRUSTED_PROXIES = !Array.isArray(RAW_TRUSTED_PROXIES)
    ? RAW_TRUSTED_PROXIES
    : (RAW_TRUSTED_PROXIES.length === 1 && RAW_TRUSTED_PROXIES[0] === '*')
        ? ['*']
        : filterValidIpPatterns(RAW_TRUSTED_PROXIES, (entry, message) => `${color.red('Warning')}: Ignoring invalid sso.trustedProxies entry ${color.yellow(entry)} - ${message}`);
const PREFER_REAL_IP_HEADER = !!getConfigValue('rateLimiting.preferRealIpHeader', false, 'boolean');
const BASIC_AUTH_ATTEMPTS = getConfigValue('rateLimiting.basicAuthMaxAttempts', 5, 'number');

const basicAuthLimiter = new RateLimiterMemory({
    points: BASIC_AUTH_ATTEMPTS > 0 ? BASIC_AUTH_ATTEMPTS : Number.MAX_SAFE_INTEGER,
    duration: 60,
});
/** @type {Map<string, Promise<void>>} */
const basicAuthLocks = new Map();

/**
 * Cache for user directories.
 * @type {Map<string, UserDirectoryList>}
 */
const DIRECTORIES_CACHE = new Map();
const PUBLIC_USER_AVATAR = '/img/default-user.png';
const COOKIE_SECRET_PATH = 'cookie-secret.txt';

const STORAGE_KEYS = {
    csrfSecret: 'csrfSecret',
    /**
     * @deprecated Read from COOKIE_SECRET_PATH in DATA_ROOT instead.
     */
    cookieSecret: 'cookieSecret',
};

/**
 * @typedef {Object} User
 * @property {string} handle - The user's short handle. Used for directories and other references
 * @property {string} name - The user's name. Displayed in the UI
 * @property {number} created - The timestamp when the user was created
 * @property {string} password - Scrypt hash of the user's password
 * @property {string} salt - Salt used for hashing the password
 * @property {boolean} enabled - Whether the user is enabled
 * @property {boolean} admin - Whether the user is an admin (can manage other users)
 * @property {number} [sessionEpoch] - Incremented to end all sessions of the user, absent until first used
 */

/**
 * @typedef {Object} UserViewModel
 * @property {string} handle - The user's short handle. Used for directories and other references
 * @property {string} name - The user's name. Displayed in the UI
 * @property {string} avatar - The user's avatar image
 * @property {boolean} [admin] - Whether the user is an admin (can manage other users)
 * @property {boolean} password - Whether the user is password protected
 * @property {boolean} [enabled] - Whether the user is enabled
 * @property {number} [created] - The timestamp when the user was created
 */

/**
 * @typedef {Object} UserDirectoryList
 * @property {string} root - The root directory for the user
 * @property {string} thumbnails - The directory where the thumbnails are stored
 * @property {string} thumbnailsBg - The directory where the background thumbnails are stored
 * @property {string} thumbnailsAvatar - The directory where the avatar thumbnails are stored
 * @property {string} thumbnailsPersona - The directory where the persona thumbnails are stored
 * @property {string} thumbnailsBgMobile - The directory where the mobile background thumbnails are stored
 * @property {string} thumbnailsAvatarMobile - The directory where the mobile avatar thumbnails are stored
 * @property {string} thumbnailsPersonaMobile - The directory where the mobile persona thumbnails are stored
 * @property {string} worlds - The directory where the WI are stored
 * @property {string} user - The directory where the user's public data is stored
 * @property {string} avatars - The directory where the avatars are stored
 * @property {string} userImages - The directory where the images are stored
 * @property {string} groups - The directory where the groups are stored
 * @property {string} groupChats - The directory where the group chats are stored
 * @property {string} chats - The directory where the chats are stored
 * @property {string} characters - The directory where the characters are stored
 * @property {string} backgrounds - The directory where the backgrounds are stored
 * @property {string} novelAI_Settings - The directory where the NovelAI settings are stored
 * @property {string} koboldAI_Settings - The directory where the KoboldAI settings are stored
 * @property {string} openAI_Settings - The directory where the OpenAI settings are stored
 * @property {string} textGen_Settings - The directory where the TextGen settings are stored
 * @property {string} themes - The directory where the themes are stored
 * @property {string} movingUI - The directory where the moving UI data is stored
 * @property {string} extensions - The directory where the extensions are stored
 * @property {string} instruct - The directory where the instruct templates is stored
 * @property {string} context - The directory where the context templates is stored
 * @property {string} quickreplies - The directory where the quick replies are stored
 * @property {string} assets - The directory where the assets are stored
 * @property {string} comfyWorkflows - The directory where the ComfyUI workflows are stored
 * @property {string} files - The directory where the uploaded files are stored
 * @property {string} vectors - The directory where the vectors are stored
 * @property {string} backups - The directory where the backups are stored
 * @property {string} sysprompt - The directory where the system prompt data is stored
 * @property {string} reasoning - The directory where the reasoning templates are stored
 * @property {string} inChatAgents - The directory where the in-chat agents are stored
 * @property {string} inChatAgentGroups - The directory where the in-chat agent groups are stored
 * @property {string} conversations - SillyBunny: the directory where conversation mode stores its conversations
 */

/**
 * Ensures that the content directories exist.
 * @returns {Promise<import('./users.js').UserDirectoryList[]>} - The list of user directories
 */
export async function ensurePublicDirectoriesExist() {
    for (const dir of Object.values(PUBLIC_DIRECTORIES)) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }

    const userHandles = await getAllUserHandles();
    const directoriesList = userHandles.map(handle => getUserDirectories(handle));
    for (const userDirectories of directoriesList) {
        for (const dir of Object.values(userDirectories)) {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        }
    }
    return directoriesList;
}

/**
 * Prints an error message and exits the process if necessary
 * @param {string} message The error message to print
 * @returns {void}
 */
function logSecurityAlert(message) {
    const { basicAuthMode, whitelistMode } = globalThis.COMMAND_LINE_ARGS;
    if (basicAuthMode || whitelistMode) return; // safe!
    console.error(color.red(message));
    if (getConfigValue('securityOverride', false, 'boolean')) {
        console.warn(color.red('Security has been overridden. If it\'s not a trusted network, change the settings.'));
        return;
    }
    process.exit(1);
}

/**
 * SillyBunny: the risks that the console warns of at each start, for a note on the Server page while they last.
 * @returns {Promise<{ networkOpen: boolean, csrfDisabled: boolean, accountsWithoutPassword: number }>}
 */
export async function getSecurityRisks() {
    const { listen, basicAuthMode, whitelistMode, disableCsrf } = globalThis.COMMAND_LINE_ARGS;
    const users = listen && ENABLE_ACCOUNTS ? await getAllEnabledUsers() : [];
    return {
        networkOpen: Boolean(listen && !ENABLE_ACCOUNTS && !basicAuthMode && !whitelistMode),
        csrfDisabled: Boolean(disableCsrf),
        accountsWithoutPassword: users.filter(user => !user.password).length,
    };
}

/**
 * Verifies the security settings and prints warnings if necessary
 * @returns {Promise<void>}
 */
export async function verifySecuritySettings() {
    const { listen, basicAuthMode } = globalThis.COMMAND_LINE_ARGS;

    // Skip all security checks as listen is set to false
    if (!listen) {
        return;
    }

    if (!ENABLE_ACCOUNTS) {
        logSecurityAlert('Your current SillyBunny configuration is insecure (listening to non-localhost). Enable whitelisting, basic authentication or user accounts.');
    }

    const users = await getAllEnabledUsers();
    const unprotectedUsers = users.filter(x => !x.password);
    const unprotectedAdminUsers = unprotectedUsers.filter(x => x.admin);

    if (unprotectedUsers.length > 0) {
        console.warn(color.blue('A friendly reminder that the following users are not password protected:'));
        unprotectedUsers.map(x => `${color.yellow(x.handle)} ${color.red(x.admin ? '(admin)' : '')}`).forEach(x => console.warn(x));
        console.log();
        console.warn(`Consider setting a password in the admin panel or by using the ${color.blue('recover.js')} script.`);
        console.log();

        if (unprotectedAdminUsers.length > 0) {
            logSecurityAlert('If you are not using basic authentication or whitelisting, you should set a password for all admin users.');
        }
    }

    if (basicAuthMode) {
        const perUserBasicAuth = getConfigValue('perUserBasicAuth', false, 'boolean');
        if (perUserBasicAuth && !ENABLE_ACCOUNTS) {
            console.error(color.red(
                'Per-user basic authentication is enabled, but user accounts are disabled. This configuration may be insecure.',
            ));
        } else if (!perUserBasicAuth) {
            const basicAuthUserName = getConfigValue('basicAuthUser.username', '');
            const basicAuthUserPassword = getConfigValue('basicAuthUser.password', '');
            if (!basicAuthUserName || !basicAuthUserPassword) {
                console.warn(color.yellow(
                    'Basic Authentication is enabled, but username or password is not set or empty!',
                ));
            }
        }
    }
}

export function cleanUploads() {
    try {
        const uploadsPath = path.join(globalThis.DATA_ROOT, UPLOADS_DIRECTORY);
        if (fs.existsSync(uploadsPath)) {
            const uploads = fs.readdirSync(uploadsPath);

            if (!uploads.length) {
                return;
            }

            console.debug(`Cleaning uploads folder (${uploads.length} files)`);
            uploads.forEach(file => {
                const pathToFile = path.join(uploadsPath, file);
                fs.unlinkSync(pathToFile);
            });
        }
    } catch (err) {
        console.error(err);
    }
}

/**
 * Gets a list of all user directories.
 * @returns {Promise<import('./users.js').UserDirectoryList[]>} - The list of user directories
 */
export async function getUserDirectoriesList() {
    const userHandles = await getAllUserHandles();
    const directoriesList = userHandles.map(handle => getUserDirectories(handle));
    return directoriesList;
}

/** SillyBunny: the most entries of a folder that a failed migration looks at, because it holds back the start of the server. */
const MAX_COUNTED_LEFT_ENTRIES = 20_000;

/**
 * SillyBunny: counts the files of a failed migration that are not in their new place, whole.
 * @param {string} oldPath File or folder that was to be moved
 * @param {string} newPath Its new place
 * @returns {number} At most MAX_COUNTED_LEFT_ENTRIES. A folder that cannot be read counts as one file.
 */
function countFilesLeft(oldPath, newPath) {
    /** @type {[string, string][]} */
    const pending = [[oldPath, newPath]];
    let count = 0;
    let looked = 0;
    // The list grows while it is walked.
    for (const [source, target] of pending) {
        if (looked++ >= MAX_COUNTED_LEFT_ENTRIES) {
            break;
        }
        try {
            const stat = fs.lstatSync(source, { throwIfNoEntry: false });
            if (stat?.isDirectory()) {
                for (const name of fs.readdirSync(source)) {
                    pending.push([path.join(source, name), path.join(target, name)]);
                }
            } else if (stat) {
                count += Number(fs.lstatSync(target, { throwIfNoEntry: false })?.size !== stat.size);
            }
        } catch {
            count++;
        }
    }
    return count;
}

/**
 * Perform migration from the old user data format to the new one.
 */
export async function migrateUserData() {
    const publicDirectory = path.join(process.cwd(), 'public');

    // No need to migrate if the characters directory doesn't exists
    if (!fs.existsSync(path.join(publicDirectory, 'characters'))) {
        return;
    }

    const TIMEOUT = 10;

    console.log();
    console.log(color.magenta('Preparing to migrate user data...'));
    console.log(`All public data will be moved to the ${globalThis.DATA_ROOT} directory.`);
    console.log('This process may take a while depending on the amount of data to move.');
    console.log(`Backups will be placed in the ${PUBLIC_DIRECTORIES.backups} directory.`);
    console.log(`The process will start in ${TIMEOUT} seconds. Press Ctrl+C to cancel.`);

    for (let i = TIMEOUT; i > 0; i--) {
        console.log(`${i}...`);
        await delay(1000);
    }

    console.log(color.magenta('Starting migration... Do not interrupt the process!'));

    const userDirectories = getUserDirectories(DEFAULT_USER.handle);

    const dataMigrationMap = [
        {
            old: path.join(publicDirectory, 'assets'),
            new: userDirectories.assets,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'backgrounds'),
            new: userDirectories.backgrounds,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'characters'),
            new: userDirectories.characters,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'chats'),
            new: userDirectories.chats,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'context'),
            new: userDirectories.context,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'group chats'),
            new: userDirectories.groupChats,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'groups'),
            new: userDirectories.groups,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'instruct'),
            new: userDirectories.instruct,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'KoboldAI Settings'),
            new: userDirectories.koboldAI_Settings,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'movingUI'),
            new: userDirectories.movingUI,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'NovelAI Settings'),
            new: userDirectories.novelAI_Settings,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'OpenAI Settings'),
            new: userDirectories.openAI_Settings,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'QuickReplies'),
            new: userDirectories.quickreplies,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'TextGen Settings'),
            new: userDirectories.textGen_Settings,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'themes'),
            new: userDirectories.themes,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'user'),
            new: userDirectories.user,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'User Avatars'),
            new: userDirectories.avatars,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'worlds'),
            new: userDirectories.worlds,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'scripts/extensions/third-party'),
            new: userDirectories.extensions,
            file: false,
        },
        {
            old: path.join(process.cwd(), 'thumbnails'),
            new: userDirectories.thumbnails,
            file: false,
        },
        {
            old: path.join(process.cwd(), 'vectors'),
            new: userDirectories.vectors,
            file: false,
        },
        {
            old: path.join(process.cwd(), 'secrets.json'),
            new: path.join(userDirectories.root, 'secrets.json'),
            file: true,
        },
        {
            old: path.join(publicDirectory, 'settings.json'),
            new: path.join(userDirectories.root, 'settings.json'),
            file: true,
        },
        {
            old: path.join(publicDirectory, 'stats.json'),
            new: path.join(userDirectories.root, 'stats.json'),
            file: true,
        },
    ];

    const currentDate = new Date().toISOString().split('T')[0];
    const backupDirectory = path.join(process.cwd(), PUBLIC_DIRECTORIES.backups, '_migration', currentDate);

    if (!fs.existsSync(backupDirectory)) {
        fs.mkdirSync(backupDirectory, { recursive: true });
    }

    const errors = [];
    let filesLeft = 0; // SillyBunny: files of the user, where `errors` has folders.

    for (const migration of dataMigrationMap) {
        console.log(`Migrating ${migration.old} to ${migration.new}...`);

        try {
            if (!fs.existsSync(migration.old)) {
                console.log(color.yellow(`Skipping migration of ${migration.old} as it does not exist.`));
                continue;
            }

            if (migration.file) {
                // Copy the file to the new location
                fs.cpSync(migration.old, migration.new, { force: true });
                // Move the file to the backup location
                fs.cpSync(
                    migration.old,
                    path.join(backupDirectory, path.basename(migration.old)),
                    { recursive: true, force: true },
                );
                fs.rmSync(migration.old, { recursive: true, force: true });
            } else {
                // Copy the directory to the new location
                fs.cpSync(migration.old, migration.new, { recursive: true, force: true });
                // Move the directory to the backup location
                fs.cpSync(
                    migration.old,
                    path.join(backupDirectory, path.basename(migration.old)),
                    { recursive: true, force: true },
                );
                fs.rmSync(migration.old, { recursive: true, force: true });
            }
        } catch (error) {
            console.error(color.red(`Error migrating ${migration.old} to ${migration.new}:`), error.message);
            errors.push(migration.old);
            filesLeft += countFilesLeft(migration.old, migration.new); // SillyBunny: for the notification below.
        }
    }

    if (errors.length > 0) {
        console.log(color.red('Migration completed with errors. Move the following files manually:'));
        errors.forEach(error => console.error(error));
    }

    // SillyBunny: only the number, because the paths are for the console of the server. A folder whose files all arrived and that could only not be removed is no news.
    if (filesLeft > 0) {
        raiseNotification(ADMINISTRATORS, 'migration-incomplete', { count: filesLeft });
    }

    console.log(color.green('Migration completed!'));
}

export async function migrateSystemPrompts() {
    /**
     * Gets the default system prompts.
     * @returns {Promise<any[]>} - The list of default system prompts
     */
    async function getDefaultSystemPrompts() {
        try {
            return getContentOfType('sysprompt', 'json');
        } catch {
            return [];
        }
    }

    const directories = await getUserDirectoriesList();
    for (const directory of directories) {
        try {
            const migrateMarker = path.join(directory.sysprompt, '.migrated');
            if (fs.existsSync(migrateMarker)) {
                continue;
            }
            const backupsPath = path.join(directory.backups, '_sysprompt');
            fs.mkdirSync(backupsPath, { recursive: true });
            const defaultPrompts = await getDefaultSystemPrompts();
            const instucts = fs.readdirSync(directory.instruct);
            let migratedPrompts = [];
            for (const instruct of instucts) {
                const instructPath = path.join(directory.instruct, instruct);
                const sysPromptPath = path.join(directory.sysprompt, instruct);
                if (path.extname(instruct) === '.json' && !fs.existsSync(sysPromptPath)) {
                    const instructData = JSON.parse(fs.readFileSync(instructPath, 'utf8'));
                    if ('system_prompt' in instructData && 'name' in instructData) {
                        const backupName = sanitize(`${instructData.name}.json`);
                        if (!backupName) {
                            continue;
                        }
                        const backupPath = path.join(backupsPath, backupName);
                        fs.cpSync(instructPath, backupPath, { force: true });
                        const syspromptData = { name: instructData.name, content: instructData.system_prompt };
                        migratedPrompts.push(syspromptData);
                        delete instructData.system_prompt;
                        writeFileAtomicSync(instructPath, JSON.stringify(instructData, null, 4));
                    }
                }
            }
            // Only leave unique contents
            migratedPrompts = _.uniqBy(migratedPrompts, 'content');
            // Only leave contents that are not in the default prompts
            migratedPrompts = migratedPrompts.filter(x => !defaultPrompts.some(y => y.content === x.content));
            for (const sysPromptData of migratedPrompts) {
                sysPromptData.name = `[Migrated] ${sysPromptData.name}`;
                const syspromptPath = path.join(directory.sysprompt, sanitize(`${sysPromptData.name}.json`));
                writeFileAtomicSync(syspromptPath, JSON.stringify(sysPromptData, null, 4));
                console.log(`Migrated system prompt ${sysPromptData.name} for ${directory.root.split(path.sep).pop()}`);
            }
            writeFileAtomicSync(migrateMarker, '');
        } catch (error) {
            console.error('Error migrating system prompts:', error);
        }
    }
}

export async function migratePublicOverrides() {
    const migrationMap = [
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'forbidden-by-whitelist.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'forbidden-by-whitelist.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'host-not-allowed.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'host-not-allowed.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'unauthorized.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'unauthorized.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'url-not-found.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'url-not-found.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'css', 'user.css'),
            newPath: path.join(globalThis.DATA_ROOT, '_css', 'user.css'),
        },
    ];

    for (const { oldPath, newPath } of migrationMap) {
        try {
            if (fs.existsSync(newPath)) {
                continue;
            }
            if (fs.existsSync(oldPath)) {
                fs.mkdirSync(path.dirname(newPath), { recursive: true });
                fs.cpSync(oldPath, newPath, { force: true });
                fs.unlinkSync(oldPath);
                setPermissionsSync(newPath);
                console.log(`Migrated ${path.basename(oldPath)} to data root.`);
            }
        } catch (error) {
            console.error(`Error migrating ${oldPath} to ${newPath}:`, error);
        }
    }
}

/**
 * Converts a user handle to a storage key.
 * @param {string} handle User handle
 * @returns {string} The key for the user storage
 */
export function toKey(handle) {
    return `${KEY_PREFIX}${handle}`;
}

/**
 * Converts a user handle to a storage key for avatars.
 * @param {string} handle User handle
 * @returns {string} The key for the avatar storage
 */
export function toAvatarKey(handle) {
    return `${AVATAR_PREFIX}${handle}`;
}

/**
 * Initializes the user storage.
 * @param {string} dataRoot The root directory for user data
 * @returns {Promise<void>}
 */
export async function initUserStorage(dataRoot) {
    console.log('Using data root:', color.green(dataRoot));
    await storage.init({
        dir: path.join(dataRoot, '_storage'),
        ttl: false, // Never expire
        expiredInterval: 0,
    });

    const keys = await getAllUserHandles();

    // If there are no users, create the default user
    if (keys.length === 0) {
        await storage.setItem(toKey(DEFAULT_USER.handle), DEFAULT_USER);
    }
}

/**
 * SillyBunny: keeps a secret file of the data root readable by its owner only, where the file system has POSIX modes.
 * @param {string} filePath Path to the secret file
 */
function restrictSecretFilePermissions(filePath) {
    if (process.platform === 'win32') {
        return;
    }
    try {
        fs.chmodSync(filePath, 0o600);
    } catch {
        // Ignore filesystems that do not support POSIX file modes.
    }
}

/**
 * Get the cookie secret from the config. If it doesn't exist, generate a new one.
 * @param {string} dataRoot The root directory for user data
 * @returns {string} The cookie secret
 */
export function getCookieSecret(dataRoot) {
    const cookieSecretPath = path.join(dataRoot, COOKIE_SECRET_PATH);

    if (fs.existsSync(cookieSecretPath)) {
        const stat = fs.statSync(cookieSecretPath);
        if (stat.size > 0) {
            // SillyBunny: tighten legacy cookie-secret.txt permissions on POSIX hosts so other local users cannot sign sessions.
            restrictSecretFilePermissions(cookieSecretPath);
            return fs.readFileSync(cookieSecretPath, 'utf8');
        }
    }

    const oldSecret = getConfigValue(STORAGE_KEYS.cookieSecret);
    if (oldSecret) {
        console.log('Migrating cookie secret from config.yaml...');
        // SillyBunny: prevent other local POSIX users from reading the signing secret and forging sessions.
        writeFileAtomicSync(cookieSecretPath, oldSecret, { encoding: 'utf8', mode: 0o600 });
        restrictSecretFilePermissions(cookieSecretPath);
        return oldSecret;
    }

    console.warn(color.yellow('Cookie secret is missing from data root. Generating a new one...'));
    const secret = crypto.randomBytes(64).toString('base64');
    // SillyBunny: prevent other local POSIX users from reading the signing secret and forging sessions.
    writeFileAtomicSync(cookieSecretPath, secret, { encoding: 'utf8', mode: 0o600 });
    restrictSecretFilePermissions(cookieSecretPath);
    return secret;
}

/**
 * Generates a random password salt.
 * @returns {string} The password salt
 */
export function getPasswordSalt() {
    return crypto.randomBytes(16).toString('base64');
}

/**
 * Get the session name for the current server.
 * @returns {string} The session name
 */
export function getCookieSessionName() {
    // Get server hostname and hash it to generate a session suffix
    const hostname = os.hostname() || 'localhost';
    const suffix = crypto.createHash('sha256').update(hostname).digest('hex').slice(0, 8);
    return `session-sillybunny-${suffix}`;
}

export function getSessionCookieAge() {
    // Defaults to "no expiration" if not set
    const configValue = getConfigValue('sessionTimeout', -1, 'number');

    // Convert to milliseconds
    if (configValue > 0) {
        return configValue * 1000;
    }

    // "No expiration" is just 400 days as per RFC 6265
    if (configValue < 0) {
        return 400 * 24 * 60 * 60 * 1000;
    }

    // 0 means session cookie is deleted when the browser session ends
    // (depends on the implementation of the browser)
    return undefined;
}

/**
 * Get the session cookie expiration date for the current request.
 * Uses Date setters rather than millisecond arithmetic so Bun doesn't overflow large values.
 * @param {number} [sessionTimeoutSeconds] Optional cached sessionTimeout value in seconds
 * @returns {Date|undefined} The cookie expiration date, or undefined for a session cookie
 */
export function getSessionCookieExpires(sessionTimeoutSeconds = getConfigValue('sessionTimeout', -1, 'number')) {
    if (sessionTimeoutSeconds === 0) {
        return undefined;
    }

    const expires = new Date();

    if (sessionTimeoutSeconds > 0) {
        expires.setUTCSeconds(expires.getUTCSeconds() + sessionTimeoutSeconds);
        return expires;
    }

    expires.setUTCDate(expires.getUTCDate() + 400);
    return expires;
}

// SillyBunny: hash both strings to fixed-length digests so timingSafeEqual leaks neither length nor matching prefix.
/**
 * @param {unknown} left First value to compare
 * @param {unknown} right Second value to compare
 * @returns {boolean} True when both inputs are strings with equal contents
 */
export function timingSafeEqualStrings(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') {
        return false;
    }
    const leftDigest = crypto.createHash('sha256').update(left).digest();
    const rightDigest = crypto.createHash('sha256').update(right).digest();
    return crypto.timingSafeEqual(leftDigest, rightDigest);
}

// SillyBunny: serialize rate-limited checks per key so concurrent bursts cannot all pass get() before consume() increments.
/**
 * @template T
 * @param {Map<string, Promise<void>>} locks Active tail promises keyed by rate-limit key
 * @param {string} key Rate-limit key to serialize on
 * @param {() => Promise<T>} task Async work to execute exclusively for this key
 * @returns {Promise<T>}
 */
export async function withRateLimitLock(locks, key, task) {
    const previous = locks.get(key) ?? Promise.resolve();
    /** @type {() => void} */
    let release = () => {};
    const current = new Promise((resolve) => {
        release = () => resolve(undefined);
    });
    const tail = previous.then(() => current, () => current);
    locks.set(key, tail);
    await previous.catch(() => {});
    try {
        return await task();
    } finally {
        release();
        if (locks.get(key) === tail) {
            locks.delete(key);
        }
    }
}

/**
 * Checks Basic Auth credentials under the shared per-IP rate limiter and lock.
 * @template T
 * @param {import('express').Request} request Request object
 * @param {() => Promise<T>} verifyFn Returns a truthy value for valid credentials, or falsy for invalid credentials
 * @returns {Promise<T>}
 * @throws {RateLimiterRes} When the client IP has reached basicAuthMaxAttempts
 */
export async function runBasicAuthCheck(request, verifyFn) {
    if (BASIC_AUTH_ATTEMPTS <= 0) {
        return verifyFn();
    }

    const ip = getIpAddress(request, PREFER_REAL_IP_HEADER);
    return withRateLimitLock(basicAuthLocks, ip, async () => {
        const rateLimit = await basicAuthLimiter.get(ip);
        // SillyBunny: reject as soon as consumedPoints reaches points so exhausted clients cannot verify credentials.
        if (rateLimit !== null && rateLimit.consumedPoints >= basicAuthLimiter.points) {
            throw rateLimit;
        }

        const matched = await verifyFn();
        if (matched) {
            await basicAuthLimiter.delete(ip);
            return matched;
        }

        await basicAuthLimiter.consume(ip);
        return matched;
    });
}

/**
 * Gets the session lifetime the server enforces, matching the cookie lifetime when sessionTimeout is positive.
 * @returns {number} Milliseconds since the last session refresh after which a session ends, or 0 if not limited
 */
export function getSessionTimeoutMs() {
    const configValue = getConfigValue('sessionTimeout', -1, 'number');
    return configValue > 0 ? configValue * 1000 : 0;
}

/**
 * Checks whether a session has outlived the session timeout.
 * The timeout slides like the cookie lifetime: it counts from the last time the session was refreshed.
 * @param {{ touch?: number }} session Session object
 * @param {number} timeoutMs Session timeout in milliseconds, 0 if not limited
 * @param {number} [now] Current timestamp
 * @returns {boolean} Whether the session has expired
 */
export function isSessionExpired(session, timeoutMs, now = Date.now()) {
    if (!timeoutMs) {
        return false;
    }

    const touch = Number(session?.touch);
    return !Number.isFinite(touch) || touch <= 0 || now - touch > timeoutMs;
}

/**
 * Logs the user into the provided session.
 * @param {object} session Session object
 * @param {User} user User account object
 */
export function setSessionUser(session, user) {
    // SillyBunny: the tabs of a browser share one session, so an open page of the previous account could write to this one with its CSRF token.
    // It gets its new token here: tabs that each fetch one after the sign-in would overwrite the cookie, and so the token, of each other.
    if (session.handle !== user.handle) {
        session.csrfToken = crypto.randomBytes(32).toString('hex');
    }
    session.handle = user.handle;
    session.version = getAccountVersion(user);
    session.touch = Date.now();
}

/**
 * Ends all existing sessions of the user on every device. The caller saves the user record.
 * @param {User} user User account object
 */
export function endAllUserSessions(user) {
    user.sessionEpoch = (Number(user.sessionEpoch) || 0) + 1;
}

/**
 * Hashes a password using scrypt with the provided salt.
 * @param {string} password Password to hash
 * @param {string} salt Salt to use for hashing
 * @returns {string} Hashed password
 */
export function getPasswordHash(password, salt) {
    return crypto.scryptSync(password.normalize(), salt, 64).toString('base64');
}

/**
 * Get the CSRF secret from the storage.
 * @param {import('express').Request} [request] HTTP request object
 * @returns {string} The CSRF secret
 */
export function getCsrfSecret(request) {
    if (!request || !request.user) {
        return ANON_CSRF_SECRET;
    }

    let csrfSecret = readSecret(request.user.directories, STORAGE_KEYS.csrfSecret);

    if (!csrfSecret) {
        csrfSecret = crypto.randomBytes(64).toString('base64');
        writeSecret(request.user.directories, STORAGE_KEYS.csrfSecret, csrfSecret);
    }

    return csrfSecret;
}

/**
 * Gets a list of all user handles.
 * @returns {Promise<string[]>} - The list of user handles
 */
export async function getAllUserHandles() {
    const keys = await storage.keys(x => x.key.startsWith(KEY_PREFIX));
    const handles = keys.map(x => x.replace(KEY_PREFIX, ''));
    return handles;
}

/**
 * Gets the directories listing for the provided user.
 * @param {string} handle User handle
 * @returns {UserDirectoryList} User directories
 */
export function getUserDirectories(handle) {
    if (DIRECTORIES_CACHE.has(handle)) {
        const cache = DIRECTORIES_CACHE.get(handle);
        if (cache) {
            return cache;
        }
    }

    const directories = structuredClone(USER_DIRECTORY_TEMPLATE);
    for (const key in directories) {
        directories[key] = path.join(globalThis.DATA_ROOT, handle, USER_DIRECTORY_TEMPLATE[key]);
    }
    DIRECTORIES_CACHE.set(handle, directories);
    return directories;
}

// SillyBunny: getUserDirectories() joins the handle into a path as it is, so routes that remove or archive a whole user folder check where it is first.
/**
 * Checks that the root folder of a handle is a folder directly inside the data root.
 * @param {string} handle User handle
 * @returns {boolean} Whether the root folder is a direct child of the data root and has the handle as its name
 */
export function isUserRootInsideDataRoot(handle) {
    const root = path.resolve(getUserDirectories(handle).root);
    return path.dirname(root) === path.resolve(globalThis.DATA_ROOT) && path.basename(root) === handle;
}

/**
 * Gets the avatar URL for the provided user.
 * @param {string} handle User handle
 * @returns {Promise<string>} User avatar URL
 */
export async function getUserAvatar(handle) {
    try {
        // Check if the user has a custom avatar
        const avatarKey = toAvatarKey(handle);
        const avatar = await storage.getItem(avatarKey);

        if (avatar) {
            return avatar;
        }

        // Fallback to reading from files if custom avatar is not set
        const directory = getUserDirectories(handle);
        const pathToSettings = path.join(directory.root, SETTINGS_FILE);
        const settings = fs.existsSync(pathToSettings) ? JSON.parse(fs.readFileSync(pathToSettings, 'utf8')) : {};
        const avatarFile = settings?.power_user?.default_persona || settings?.user_avatar;
        if (!avatarFile) {
            return PUBLIC_USER_AVATAR;
        }
        const avatarPath = path.join(directory.avatars, sanitize(avatarFile));
        if (!fs.existsSync(avatarPath)) {
            return PUBLIC_USER_AVATAR;
        }
        const mimeType = mime.lookup(avatarPath);
        const base64Content = fs.readFileSync(avatarPath, 'base64');
        return `data:${mimeType};base64,${base64Content}`;
    } catch {
        // Ignore errors
        return PUBLIC_USER_AVATAR;
    }
}

/**
 * Checks if the user should be redirected to the login page.
 * @param {import('express').Request} request Request object
 * @returns {boolean} Whether the user should be redirected to the login page
 */
export function shouldRedirectToLogin(request) {
    return ENABLE_ACCOUNTS && !request.user;
}

/**
 * Tries auto-login if there is only one user and it's not password protected.
 * or another configured method such authlia or basic
 * @param {import('express').Request} request Request object
 * @param {boolean} basicAuthMode If Basic auth mode is enabled
 * @returns {Promise<boolean>} Whether auto-login was performed
 */
export async function tryAutoLogin(request, basicAuthMode) {
    if (!ENABLE_ACCOUNTS || request.user || !request.session) {
        return false;
    }

    if (!request.query.noauto) {
        if (await singleUserLogin(request)) {
            return true;
        }

        if (AUTHELIA_AUTH && await autheliaUserLogin(request)) {
            return true;
        }

        if (AUTHENTIK_AUTH && await authentikUserLogin(request)) {
            return true;
        }

        if (basicAuthMode && PER_USER_BASIC_AUTH && await basicUserLogin(request)) {
            return true;
        }
    }

    return false;
}

/**
 * Tries auto-login if there is only one user and it's not password protected.
 * @param {import('express').Request} request Request object
 * @returns {Promise<boolean>} Whether auto-login was performed
 */
async function singleUserLogin(request) {
    if (!request.session) {
        return false;
    }

    const userHandles = await getAllUserHandles();
    if (userHandles.length === 1) {
        const user = await storage.getItem(toKey(userHandles[0]));
        if (user && !user.password) {
            setSessionUser(request.session, user);
            return true;
        }
    }
    return false;
}

/**
 * Attempts auto-login using an Authelia header.
 * https://www.authelia.com/integration/trusted-header-sso/introduction/
 * @param {import('express').Request} request Request object
 * @returns {Promise<boolean>} Whether auto-login was performed
 */
async function autheliaUserLogin(request) {
    return headerUserLogin(request, 'Remote-User');
}

/**
 * Attempts auto-login using an Authentik header.
 * https://docs.goauthentik.io/add-secure-apps/providers/proxy/forward_auth/
 * @param {import('express').Request} request Request object
 * @returns {Promise<boolean>} Whether auto-login was performed
 */
async function authentikUserLogin(request) {
    return headerUserLogin(request, 'X-Authentik-Username');
}

/**
 * Check if the request can authenticate SSO users based on the trusted proxies configuration and the request's IP address.
 * @param {string} ip The IP address of the request
 * @returns {boolean} If the request is from a trusted proxy based on the configuration
 */
function isRequestFromTrustedProxy(ip) {
    if (!Array.isArray(TRUSTED_PROXIES)) {
        console.warn(color.yellow('sso.trustedProxies is not an array. Please check your config.yaml. SSO auto-login will not work.'));
        return false;
    }

    if (TRUSTED_PROXIES.length === 1 && TRUSTED_PROXIES[0] === '*') {
        console.warn(color.yellow('sso.trustedProxies is set to accept all IPs. This is not recommended for production environments.'));
        return true;
    }

    if (!ip || ip === 'unknown') {
        return false;
    }

    for (const entry of TRUSTED_PROXIES) {
        try {
            const match = ipMatching.getMatch(entry);
            if (ipMatching.matches(ip, match)) {
                return true;
            }
        } catch {
            continue;
        }
    }

    return false;
}

/**
 * Tries auto-login with a given header.
 * @param {import('express').Request} request Request object
 * @param {string} [header='Remote-User'] The header to use for the trusted user
 * @returns {Promise<boolean>} Whether auto-login was performed
 */
async function headerUserLogin(request, header = 'Remote-User') {
    if (!request.session) {
        return false;
    }

    const remoteUser = request.get(header);
    if (!remoteUser) {
        return false;
    }
    console.debug(`Attempting auto-login for user from header ${header}: ${remoteUser}`);

    const ip = getIpFromRequest(request);
    const isTrusted = isRequestFromTrustedProxy(ip);
    if (!isTrusted) {
        console.warn(color.yellow(`Received ${header} header from untrusted IP ${ip}. Ignoring for auto-login.`));
        return false;
    }

    const userHandles = await getAllUserHandles();
    for (const userHandle of userHandles) {
        if (remoteUser.toLowerCase() === userHandle) {
            const user = await storage.getItem(toKey(userHandle));
            if (user && user.enabled) {
                setSessionUser(request.session, user);
                return true;
            }
        }
    }
    return false;
}

/**
 * Tries auto-login with basic auth username.
 * @param {import('express').Request} request Request object
 * @returns {Promise<boolean>} Whether auto-login was performed
 */
async function basicUserLogin(request) {
    if (!request.session) {
        return false;
    }

    const authHeader = request.headers.authorization;

    if (!authHeader) {
        return false;
    }

    const [scheme, credentials] = authHeader.split(' ');

    if (scheme !== 'Basic' || !credentials) {
        return false;
    }

    const [username, ...passwordParts] = Buffer.from(credentials, 'base64')
        .toString('utf8')
        .split(':');
    const password = passwordParts.join(':');

    // SillyBunny: throttle GET /login Basic Auth with the shared limiter even when listen is false, and compare hashes in constant time.
    const matchedUser = await runBasicAuthCheck(request, async () => {
        const userHandles = await getAllUserHandles();
        for (const userHandle of userHandles) {
            if (username === userHandle) {
                const user = await storage.getItem(toKey(userHandle));
                // Verify pass again here just to be sure
                if (user && user.enabled && user.password && timingSafeEqualStrings(user.password, getPasswordHash(password, user.salt))) {
                    return user;
                }
            }
        }
        return null;
    });

    if (matchedUser) {
        setSessionUser(request.session, matchedUser);
        return true;
    }

    return false;
}

// SillyBunny: validate cookie sessions against active user records before Basic Auth bypasses authentication.
/**
 * Checks whether a request cookie session maps to an enabled account with a matching account version.
 * Clears stale handle and version fields when the account is missing, disabled, or rotated.
 * @param {import('express').Request} request Request object
 * @returns {Promise<boolean>} True when the session belongs to an active account
 */
export async function hasActiveUserSession(request) {
    const session = request.session;
    if (!session) {
        return false;
    }

    const handle = session.handle;
    if (typeof handle !== 'string' || !handle) {
        if (handle !== undefined && handle !== null) {
            session.handle = null;
            session.version = null;
        }
        return false;
    }

    /** @type {User} */
    const user = await storage.getItem(toKey(handle));
    if (!user || !user.enabled) {
        session.handle = null;
        session.version = null;
        return false;
    }

    if (!timingSafeEqualStrings(session.version, getAccountVersion(user))) {
        session.handle = null;
        session.version = null;
        return false;
    }

    return true;
}

/**
 * Gets the account version tag for the provided user.
 * @param {User} user User account object
 * @returns {string} Account version tag
 */
export function getAccountVersion(user) {
    const parts = [user.handle, user.password, user.salt];
    // Leaving out an absent or zero counter keeps the version of sessions created before it existed
    if (user.sessionEpoch) {
        parts.push(user.sessionEpoch);
    }

    return crypto.createHash('shake256', { outputLength: 8 })
        .update(JSON.stringify(parts))
        .digest('hex');
}

/**
 * Middleware to add user data to the request object.
 * @param {import('express').Request} request Request object
 * @param {import('express').Response} response Response object
 * @param {import('express').NextFunction} next Next function
 */
export async function setUserDataMiddleware(request, response, next) {
    // If user accounts are disabled, use the default user
    if (!ENABLE_ACCOUNTS) {
        const handle = DEFAULT_USER.handle;
        const directories = getUserDirectories(handle);
        request.user = {
            profile: DEFAULT_USER,
            directories: directories,
        };
        return next();
    }

    if (!request.session) {
        console.error('Session not available');
        return response.sendStatus(500);
    }

    // If user accounts are enabled, get the user from the session
    let handle = request.session?.handle;

    // If we have the only user and it's not password protected, use it
    if (!handle) {
        return next();
    }

    if (typeof handle !== 'string') {
        request.session.handle = null;
        request.session.version = null;
        return next();
    }

    /** @type {User} */
    let user;
    // SillyBunny: Express 4 does not catch a rejection from async middleware, so a failed read answers here or the request stays open.
    try {
        user = await storage.getItem(toKey(handle));
    } catch (error) {
        console.error('Failed to read the user record:', handle, error);
        return response.sendStatus(500);
    }

    if (!user) {
        console.error('User not found:', handle);
        // SillyBunny: clear deleted-account handles from session cookies so stale cookies cannot linger.
        request.session.handle = null;
        request.session.version = null;
        return next();
    }

    if (!user.enabled) {
        console.error('User is disabled:', handle);
        // SillyBunny: clear disabled-account handles from session cookies so stale cookies cannot linger.
        request.session.handle = null;
        request.session.version = null;
        return next();
    }

    // A session belongs to the account version it was created for. Every login sets it.
    if (!timingSafeEqualStrings(request.session.version, getAccountVersion(user))) {
        console.warn('User data has changed since the session was created. Invalidating session for user:', handle);
        request.session.handle = null;
        request.session.csrfToken = null;
        request.session.version = null;
        request.session = null;
        // SillyBunny: this answer comes before the middleware that marks the others.
        response.set(SIGNED_OUT_HEADER, 'true');
        return response.sendStatus(403);
    }

    // The server enforces sessionTimeout itself instead of relying on the cookie expiry alone.
    if (isSessionExpired(request.session, getSessionTimeoutMs())) {
        console.info('Session expired for user:', handle);
        request.session.handle = null;
        request.session.csrfToken = null;
        request.session.version = null;
        request.session.touch = null;
        return next();
    }

    const directories = getUserDirectories(handle);
    request.user = {
        profile: user,
        directories: directories,
    };

    // Touch the session if loading the home page
    if (request.method === 'GET' && request.path === '/') {
        request.session.touch = Date.now();
    }

    return next();
}

/**
 * Middleware to add user data to the request object.
 * @param {import('express').Request} request Request object
 * @param {import('express').Response} response Response object
 * @param {import('express').NextFunction} next Next function
 */
export function requireLoginMiddleware(request, response, next) {
    if (!request.user) {
        return response.sendStatus(403);
    }

    return next();
}

/**
 * Middleware to host the login page.
 * @param {import('express').Request} request Request object
 * @param {import('express').Response} response Response object
 */
export async function loginPageMiddleware(request, response) {
    if (!ENABLE_ACCOUNTS) {
        console.log('User accounts are disabled. Redirecting to index page.');
        return response.redirect('/');
    }

    try {
        const { basicAuthMode } = globalThis.COMMAND_LINE_ARGS;
        const autoLogin = await tryAutoLogin(request, basicAuthMode);

        if (autoLogin) {
            return response.redirect('/');
        }
    } catch (error) {
        if (error instanceof RateLimiterRes) {
            // SillyBunny: answer 429 with Retry-After when GET /login Basic Auth hits the shared rate limit.
            console.error('Auto-login failed: Rate limited from', getIpAddress(request, PREFER_REAL_IP_HEADER));
            return retryAfter(response, error).status(429).json({ error: 'Too many attempts. Try again later or contact your admin.' });
        }
        console.error('Error during auto-login:', error);
    }

    response.set('Cache-Control', 'no-cache');
    return response.sendFile('login.html', { root: path.join(serverDirectory, 'public') });
}

/**
 * Creates a route handler for serving files from a specific directory.
 * @param {(req: import('express').Request) => string} directoryFn A function that returns the directory path to serve files from
 * @param {{recoverInterruptedWrites?: boolean}} [options] Route options
 * @returns {import('express').RequestHandler}
 */
function createRouteHandler(directoryFn, { recoverInterruptedWrites = false } = {}) {
    return async (req, res) => {
        try {
            const directory = directoryFn(req);
            const filePath = decodeURIComponent(req.params[0]);
            const fullPath = path.join(directory, filePath);
            if (!isPathUnderParent(directory, path.resolve(fullPath))) {
                return res.sendStatus(403);
            }
            const isDirectPng = path.dirname(path.resolve(fullPath)) === path.resolve(directory)
                && path.extname(fullPath).toLowerCase() === '.png';
            if (recoverInterruptedWrites && isDirectPng) {
                recoverFileWriteSync(fullPath);
            }
            const exists = fs.existsSync(fullPath);
            if (!exists) {
                return res.sendStatus(404);
            }

            invalidateFirefoxCache(filePath, req, res);
            setUserFileHeaders(filePath, res);
            return res.sendFile(filePath, { root: directory });
        } catch (error) {
            return res.sendStatus(500);
        }
    };
}

/**
 * Creates a route handler for serving extensions.
 * @param {(req: import('express').Request) => string} directoryFn A function that returns the directory path to serve files from
 * @returns {import('express').RequestHandler}
 */
function createExtensionsRouteHandler(directoryFn) {
    return async (req, res) => {
        try {
            const filePath = decodeURIComponent(req.params[0]);
            const [extensionFolder, ...fileParts] = path.normalize(filePath).split(path.sep).filter(part => part && part !== '.');
            if (!extensionFolder) {
                return res.sendStatus(404);
            }

            // User extensions take precedence over global ones
            for (const directory of [directoryFn(req), PUBLIC_DIRECTORIES.globalExtensions]) {
                if (!isPathUnderParent(directory, path.resolve(directory, filePath))) {
                    return res.sendStatus(403);
                }

                // A file belongs to its extension folder. The folder itself may be linked from elsewhere.
                const resolved = fileParts.length
                    ? resolveFileInDirectory(path.join(directory, extensionFolder), path.join(...fileParts))
                    : resolveFileInDirectory(directory, extensionFolder);
                if (resolved) {
                    return res.sendFile(resolved.file, { root: resolved.root });
                }
            }

            return res.sendStatus(404);
        } catch (error) {
            return res.sendStatus(500);
        }
    };
}

/**
 * Verifies that the current user is an admin.
 * @param {import('express').Request} request Request object
 * @param {import('express').Response} response Response object
 * @param {import('express').NextFunction} next Next function
 * @returns {any}
 */
export function requireAdminMiddleware(request, response, next) {
    if (!request.user) {
        return response.sendStatus(403);
    }

    if (request.user.profile.admin) {
        return next();
    }

    console.warn('Unauthorized access to admin endpoint:', request.originalUrl);
    return response.sendStatus(403);
}

// SillyBunny: lazy-load fflate for streaming backups to avoid eager archiver boot cost, with lazy archiver ZIP64 fallback.
const ZIP_STORE_EXTENSIONS = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.gif',
    '.avif',
    '.zip',
    '.gz',
    '.gzip',
    '.bz2',
    '.xz',
    '.7z',
    '.zst',
    '.woff2',
    '.mp3',
    '.mp4',
    '.m4a',
    '.ogg',
    '.opus',
    '.webm',
    '.flac',
]);
const EMPTY_ZIP_CHUNK = new Uint8Array(0);
const BACKUP_STREAM_HIGH_WATER_MARK = 64 * 1024;
const SECRETS_MIGRATION_BACKUP_RE = /^backups\/secrets_migration_[^/]*\.json$/;
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_FILE_BYTES = 0xffffffff;
const ZIP32_CONSERVATIVE_TOTAL_BYTES = 0xdfffffff;
const DEFAULT_ZIP64_THRESHOLDS = Object.freeze({
    maxEntries: ZIP32_MAX_ENTRIES,
    maxFileBytes: ZIP32_MAX_FILE_BYTES,
    maxTotalBytes: ZIP32_CONSERVATIVE_TOTAL_BYTES,
});

/** @type {Promise<typeof import('fflate')> | null} */
let fflateModulePromise = null;

/**
 * Lazy-loads `fflate` only when a backup archive is requested.
 * @returns {Promise<typeof import('fflate')>} Loaded fflate module
 */
function loadFflate() {
    if (!fflateModulePromise) {
        fflateModulePromise = import('fflate').catch((error) => {
            fflateModulePromise = null;
            throw error;
        });
    }
    return fflateModulePromise;
}

/**
 * Lazy-loads optional `archiver` only when a backup exceeds ZIP32 limits and needs ZIP64 headers.
 * @param {() => Promise<any>} [importArchiver] Dynamic importer override (used by tests)
 * @returns {Promise<typeof import('archiver').default>} Loaded archiver factory
 */
async function loadArchiverModule(importArchiver = () => import('archiver')) {
    try {
        const mod = await importArchiver();
        return mod.default ?? mod;
    } catch (error) {
        if (
            error?.code === 'ERR_MODULE_NOT_FOUND'
            || error?.code === 'MODULE_NOT_FOUND'
            || /Cannot find (?:package|module)/i.test(error?.message ?? '')
        ) {
            throw new Error(
                'Backup exceeds ZIP32 limits (>4 GiB or >65,535 files) and requires the optional archiver ZIP64 fallback, which is not installed.',
                { cause: error },
            );
        }
        throw error;
    }
}

/**
 * Clamps a file timestamp into the local-time DOS ZIP range (1980-2099) required by `fflate`.
 * @param {Date | number | null | undefined} mtime Raw filesystem modification time
 * @returns {Date} Date within 1980-2099 local time
 */
export function clampZipEntryMtime(mtime) {
    const date = mtime instanceof Date ? mtime : new Date(mtime ?? Date.now());
    if (Number.isNaN(date.getTime())) {
        return new Date();
    }

    const year = date.getFullYear();
    if (year < 1980) {
        return new Date(1980, 0, 1, 0, 0, 0);
    }
    if (year > 2099) {
        return new Date(2099, 11, 31, 23, 59, 58);
    }
    return date;
}

/**
 * Checks whether a relative POSIX path inside a user folder should be omitted from backups.
 * @param {string} relativePosixPath Relative POSIX path under the user's root directory
 * @returns {boolean} True when the file should be excluded
 */
function shouldIgnoreBackupEntry(relativePosixPath) {
    if (allowKeysExposure) {
        return false;
    }

    return relativePosixPath === SECRETS_FILE || SECRETS_MIGRATION_BACKUP_RE.test(relativePosixPath);
}

/**
 * Resolves the user root once, so that the walk runs on the real path.
 * The root itself may be a symlink, or sit below one (a user folder moved to another disk, a symlinked data root);
 * symlinks below it are the ones that are never followed.
 * @param {string} rootDir Absolute user root directory
 * @returns {Promise<string>} Real path of the user root
 */
async function resolveBackupRoot(rootDir) {
    const resolvedRoot = await fs.promises.realpath(rootDir);
    const rootStat = await fs.promises.stat(resolvedRoot);
    if (!rootStat.isDirectory()) {
        throw new Error('User backup root is not a valid directory.');
    }
    return resolvedRoot;
}

/**
 * Gives the name that a file or an empty folder has inside the backup ZIP.
 * The ignore rules also apply to the cleaned name, so that a file such as `..\secrets.json` cannot appear under the name of an excluded file.
 * @param {string} relativePosixPath Path below the user root, with forward slashes
 * @param {boolean} [directory=false] Whether the entry is an empty folder, whose name then ends in `/`
 * @returns {string | null} The entry name, null when the backup leaves the file or folder out on purpose, and empty when no name is left for it
 */
function getBackupEntryName(relativePosixPath, directory = false) {
    const cleaned = getZipEntryName(directory ? `${relativePosixPath}/` : relativePosixPath);
    // getZipEntryName() reads a trailing backslash as the mark of a folder, so a file whose name ends in one would restore as an empty folder without its bytes.
    const name = directory || !cleaned.endsWith('/') ? cleaned : cleaned.slice(0, -1);
    if (!name) {
        console.warn(`Backup skipped "${relativePosixPath}": no name is left for it inside a ZIP.`);
        return '';
    }
    return shouldIgnoreBackupEntry(name) ? null : name;
}

/**
 * Returns true for filesystem errors caused by a path vanishing or turning into a non-directory or symlink during backup traversal or file open.
 * @param {unknown} error Caught filesystem error
 * @returns {boolean} True when the entry should be skipped rather than aborting the backup
 */
function isTransientBackupPathError(error) {
    const code = /** @type {{ code?: string } | null | undefined} */ (error)?.code;
    // ELOOP is what O_NOFOLLOW or a symlink loop reports; FreeBSD reports EMLINK.
    return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EMLINK';
}

/** SillyBunny: what the server itself writes and removes at any time: old backups, thumbnails, and the temporary files and locks of a write. */
const TRANSIENT_BACKUP_ENTRY_RE = /^(?:backups|thumbnails)\/|\.(?:\d+|tmp|lock|lock\.owner\.json|sillybunny-write-recovery)$/;

/**
 * SillyBunny: counts what a backup should hold and does not, for the account that asked for it.
 * @param {string} resolvedRoot Real path of the user root directory
 */
function createLeftOutCounter(resolvedRoot) {
    let count = 0;
    return {
        /** A file whose name or place the archive cannot hold. */
        add: () => { count += 1; },
        /** A file or folder that was listed and is gone or something else now. What a folder held is not known, so it counts as one. @param {string} entryName */
        addVanished: (entryName) => { count += Number(!TRANSIENT_BACKUP_ENTRY_RE.test(entryName)); },
        /**
         * A link, which the backup does not follow. Nothing is lost with one that names nothing, or something in the user's folder: the
         * archive holds that under its own name. A link to a folder elsewhere counts as one.
         * @param {string} absolutePath
         */
        addLink: async (absolutePath) => {
            const target = await fs.promises.realpath(absolutePath).catch(() => null);
            count += Number(target !== null && !isPathUnderParent(resolvedRoot, target));
        },
        get count() {
            return count;
        },
    };
}

/**
 * Walks a resolved user root directory without following symlinks and yields its regular files in a stable order.
 * A folder with nothing in it is yielded as a directory entry (`directory: true`, name ending in `/`), because no file would otherwise recreate it.
 * The `entryName` of each entry is the cleaned name that the ZIP gets, which can differ from the path on disk (see getZipEntryName()).
 * @param {string} resolvedRoot Real path of the user root directory
 * @param {ReturnType<typeof createLeftOutCounter>} leftOut Counts what the archive will lack
 * @returns {AsyncGenerator<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>} Entries to archive
 */
async function* walkBackupFiles(resolvedRoot, leftOut) {
    // SillyBunny: names on disk can clean to ZIP paths that clash, such as one path twice or a path below a file. The restore then fails or loses an entry, so each ZIP path goes to one entry.
    // An entry whose path on disk is already its ZIP name claims the path during the walk, so it wins over every renamed entry. A renamed entry waits until the walk ends, and renamed files claim before renamed empty folders because a folder has no bytes to lose. A waiting entry gets a new lstat at its turn, and an entry that is gone, became a link or changed its kind by then takes no path.
    const claimedFiles = new Set();
    /** ZIP paths that must stay folders, which are the empty folder entries and every folder above a claimed path. */
    const claimedFolders = new Set();
    /** @type {Array<{ absolutePath: string, entryName: string, archiveName: string }>} */
    const renamedFiles = [];
    /** @type {Array<{ absolutePath: string, entryName: string, archiveName: string }>} */
    const renamedFolders = [];
    /**
     * Gives a ZIP path to one entry and logs a warning for an entry that cannot have its path.
     * @param {string} entryName Path of the file or folder on disk, relative to the root
     * @param {string} archiveName Cleaned name that the ZIP gets; the name of a folder ends in `/`
     * @returns {boolean} False when a file or a folder already has the path, or when a file has the place of a folder above it
     */
    const claimArchivePath = (entryName, archiveName) => {
        const directory = archiveName.endsWith('/');
        const archivePath = directory ? archiveName.slice(0, -1) : archiveName;
        const foldersAbove = [];
        for (let end = archivePath.indexOf('/'); end !== -1; end = archivePath.indexOf('/', end + 1)) {
            foldersAbove.push(archivePath.slice(0, end));
        }
        const fileAbove = foldersAbove.find(folder => claimedFiles.has(folder));
        let clash = '';
        if (claimedFiles.has(archivePath)) {
            clash = `another file already has the path "${archivePath}" inside the ZIP`;
        } else if (claimedFolders.has(archivePath)) {
            clash = `the path "${archivePath}" inside the ZIP is already a folder`;
        } else if (fileAbove) {
            clash = `the path "${archivePath}" inside the ZIP would be below the file "${fileAbove}"`;
        }
        if (clash) {
            console.warn(`Backup skipped "${entryName}": ${clash}.`);
            return false;
        }
        (directory ? claimedFolders : claimedFiles).add(archivePath);
        for (const folder of foldersAbove) {
            claimedFolders.add(folder);
        }
        return true;
    };
    /**
     * @param {string} absolutePath File or empty folder found by the walk
     * @param {boolean} directory Whether the entry is an empty folder
     * @returns {Promise<fs.Stats | null>} Its lstat, or null when it vanished, is a symlink, or is no longer a regular file (a folder when `directory` is true)
     */
    const lstatEntry = async (absolutePath, directory) => {
        let stat;
        try {
            stat = await fs.promises.lstat(absolutePath);
        } catch (error) {
            if (isTransientBackupPathError(error)) {
                return null;
            }
            throw error;
        }
        const sameKind = directory ? stat.isDirectory() : stat.isFile();
        return stat.isSymbolicLink() || !sameKind ? null : stat;
    };

    /**
     * @param {string} currentDir
     * @param {string} relativePrefix
     * @returns {AsyncGenerator<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>}
     */
    async function* walk(currentDir, relativePrefix) {
        // SillyBunny: skip subdirectories that vanish or turn into non-directories or symlinks between listing and reading so backup export does not abort on concurrent folder changes.
        let dirStat = null;
        if (relativePrefix) {
            try {
                dirStat = await fs.promises.lstat(currentDir);
            } catch (error) {
                if (isTransientBackupPathError(error)) {
                    leftOut.addVanished(relativePrefix);
                    return;
                }
                throw error;
            }
            if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
                leftOut.addVanished(relativePrefix);
                return;
            }
        }

        let dirents;
        try {
            dirents = await fs.promises.readdir(currentDir, { withFileTypes: true });
        } catch (error) {
            if (relativePrefix && isTransientBackupPathError(error)) {
                leftOut.addVanished(relativePrefix);
                return;
            }
            throw error;
        }
        dirents.sort((a, b) => a.name.localeCompare(b.name));

        if (dirents.length === 0 && relativePrefix && dirStat) {
            const directoryName = getBackupEntryName(relativePrefix, true);
            if (directoryName === `${relativePrefix}/`) {
                if (claimArchivePath(relativePrefix, directoryName)) {
                    yield { absolutePath: currentDir, entryName: directoryName, size: 0, directory: true, mtime: dirStat.mtime, mode: dirStat.mode };
                }
            } else if (directoryName) {
                renamedFolders.push({ absolutePath: currentDir, entryName: relativePrefix, archiveName: directoryName });
            }
            return;
        }

        for (const dirent of dirents) {
            const absolutePath = path.resolve(currentDir, dirent.name);
            const entryName = relativePrefix ? `${relativePrefix}/${dirent.name}` : dirent.name;
            if (dirent.isSymbolicLink()) {
                if (!shouldIgnoreBackupEntry(entryName)) {
                    await leftOut.addLink(absolutePath);
                }
                continue;
            }

            if (!isPathUnderParent(resolvedRoot, absolutePath)) {
                continue;
            }

            if (shouldIgnoreBackupEntry(entryName)) {
                continue;
            }

            if (dirent.isDirectory()) {
                yield* walk(absolutePath, entryName);
            } else if (dirent.isFile()) {
                const archiveName = getBackupEntryName(entryName);
                if (!archiveName) {
                    if (archiveName !== null) {
                        leftOut.add();
                    }
                    continue;
                }
                if (archiveName !== entryName) {
                    renamedFiles.push({ absolutePath, entryName, archiveName });
                    continue;
                }

                const stat = await lstatEntry(absolutePath, false);
                if (!stat) {
                    leftOut.addVanished(entryName);
                    continue;
                }
                if (!claimArchivePath(entryName, archiveName)) {
                    leftOut.add();
                    continue;
                }
                yield { absolutePath, entryName: archiveName, size: stat.size };
            }
        }
    }

    yield* walk(resolvedRoot, '');
    for (const file of renamedFiles) {
        const stat = await lstatEntry(file.absolutePath, false);
        if (stat && claimArchivePath(file.entryName, file.archiveName)) {
            yield { absolutePath: file.absolutePath, entryName: file.archiveName, size: stat.size };
        } else if (stat) {
            leftOut.add();
        } else {
            leftOut.addVanished(file.entryName);
        }
    }
    for (const folder of renamedFolders) {
        const stat = await lstatEntry(folder.absolutePath, true);
        if (stat && claimArchivePath(folder.entryName, folder.archiveName)) {
            yield { absolutePath: folder.absolutePath, entryName: folder.archiveName, size: 0, directory: true, mtime: stat.mtime, mode: stat.mode };
        }
    }
}

/**
 * Determines whether an archive exceeds ZIP32 bounds and must use the ZIP64 `archiver` fallback.
 * @param {{ entryCount: number, totalUncompressedBytes: number, maxFileBytes: number }} summary Size summary of the files walked so far
 * @param {{ maxEntries?: number, maxFileBytes?: number, maxTotalBytes?: number }} [thresholds] Optional threshold overrides
 * @returns {boolean} True when ZIP64 fallback is required
 */
function needsZip64Fallback(summary, thresholds = DEFAULT_ZIP64_THRESHOLDS) {
    const maxEntries = thresholds?.maxEntries ?? DEFAULT_ZIP64_THRESHOLDS.maxEntries;
    const maxFileBytes = thresholds?.maxFileBytes ?? DEFAULT_ZIP64_THRESHOLDS.maxFileBytes;
    const maxTotalBytes = thresholds?.maxTotalBytes ?? DEFAULT_ZIP64_THRESHOLDS.maxTotalBytes;

    return summary.entryCount > maxEntries
        || summary.maxFileBytes >= maxFileBytes
        || summary.totalUncompressedBytes >= maxTotalBytes;
}

/**
 * Lists the files of a backup, and stops as soon as a ZIP32 limit is crossed. The list is therefore never longer than
 * the entry limit, and an account that needs the ZIP64 fallback is walked again lazily by that fallback instead of
 * being held in memory.
 * @param {string} resolvedRoot Real path of the user root directory
 * @param {{ maxEntries?: number, maxFileBytes?: number, maxTotalBytes?: number }} [thresholds] Optional threshold overrides
 * @returns {Promise<{ needsZip64: boolean, files: Array<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>, leftOut: ReturnType<typeof createLeftOutCounter> }>} The entries, or an empty list when ZIP64 is needed
 */
async function collectBackupFiles(resolvedRoot, thresholds = undefined) {
    /** @type {Array<{ absolutePath: string, entryName: string, size: number, directory?: boolean, mtime?: Date, mode?: number }>} */
    const files = [];
    const summary = { entryCount: 0, totalUncompressedBytes: 0, maxFileBytes: 0 };
    const leftOut = createLeftOutCounter(resolvedRoot);

    for await (const file of walkBackupFiles(resolvedRoot, leftOut)) {
        files.push(file);
        summary.entryCount += 1;
        summary.totalUncompressedBytes += file.size;
        summary.maxFileBytes = Math.max(summary.maxFileBytes, file.size);

        if (needsZip64Fallback(summary, thresholds)) {
            return { needsZip64: true, files: [], leftOut };
        }
    }

    return { needsZip64: false, files, leftOut };
}

/**
 * Streams a ZIP64 backup archive using lazy-loaded `archiver` when an account exceeds ZIP32 limits.
 * @param {object} options Archive options
 * @param {AsyncIterable<{ absolutePath: string, entryName: string, directory?: boolean, mtime?: Date, mode?: number }>} options.files Entries to archive, walked lazily
 * @param {string} options.handle User handle
 * @param {import('express').Response} options.response Express response or writable stream
 * @param {() => Promise<typeof import('archiver').default>} [options.loadArchiver] Optional archiver loader override
 * @param {ReturnType<typeof createLeftOutCounter>} options.leftOut Counts the files that could not be opened
 * @returns {Promise<void>}
 */
async function createBackupArchiveWithArchiver({ files, handle, response, loadArchiver, leftOut }) {
    const archiver = await loadArchiverModule(loadArchiver);

    const timestamp = generateTimestamp();
    if (typeof response.attachment === 'function') {
        response.attachment(`${handle}-${timestamp}.zip`);
    }

    const archive = archiver('zip', { forceZip64: true, zlib: { level: BACKUP_DEFLATE_LEVEL } });
    let aborted = false;
    let settled = false;
    /** @type {fs.ReadStream | null} */
    let activeReadStream = null;
    let releaseEntryWait = () => {};

    await new Promise((resolve, reject) => {
        const cleanup = () => {
            response.off('close', onResponseClose);
            response.off('finish', onResponseFinish);
            response.off('error', onError);
            archive.off('error', onError);
            archive.off('warning', onWarning);
            archive.off('entry', onEntry);
        };

        const abortArchiving = () => {
            aborted = true;
            archive.abort();
            activeReadStream?.destroy();
            releaseEntryWait();
        };

        const onEntry = () => releaseEntryWait();

        const finishResolve = () => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            resolve();
        };

        const onError = (error) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            abortArchiving();

            if (typeof response.headersSent === 'boolean' && response.headersSent) {
                console.error('ZIP64 backup stream failed after headers were sent:', error);
                if (!response.destroyed) {
                    response.destroy();
                }
                resolve();
                return;
            }

            reject(error);
        };

        const onWarning = (warning) => {
            if (warning?.code === 'ENOENT') {
                console.warn('Backup ZIP64 warning (file vanished):', warning.message);
                return;
            }
            onError(warning);
        };

        const onResponseClose = () => {
            if (!response.writableFinished) {
                abortArchiving();
            }
            finishResolve();
        };

        const onResponseFinish = () => {
            console.info('Archive wrote %d bytes (ZIP64)', archive.pointer());
            finishResolve();
        };

        response.on('close', onResponseClose);
        response.on('finish', onResponseFinish);
        response.on('error', onError);
        archive.on('error', onError);
        archive.on('warning', onWarning);
        archive.on('entry', onEntry);

        // @ts-ignore
        archive.pipe(response);

        (async () => {
            for await (const file of files) {
                if (aborted || response.destroyed) {
                    return;
                }

                if (file.directory) {
                    const directoryProcessed = new Promise((resolve) => {
                        releaseEntryWait = resolve;
                    });
                    archive.append(Buffer.alloc(0), { name: file.entryName, date: clampZipEntryMtime(file.mtime), mode: (file.mode ?? 0o755) & 0o7777 });
                    await directoryProcessed;
                    continue;
                }

                // archive.file() would open the path itself, after the walk, and follow a symlink that replaced the file.
                const opened = await openBackupFile(file.absolutePath);
                if (!opened) {
                    leftOut.addVanished(file.entryName);
                    continue;
                }
                // The client can leave while the file is being opened. Nothing reads or closes the file after that.
                if (aborted || response.destroyed) {
                    await opened.fileHandle.close().catch(() => {});
                    return;
                }

                // One entry at a time: archiver queues every appended source, so appending the whole list at once
                // would hold an open descriptor per file and a second copy of the list.
                const entryProcessed = new Promise((resolve) => {
                    releaseEntryWait = resolve;
                });
                const readStream = opened.fileHandle.createReadStream({
                    highWaterMark: BACKUP_STREAM_HIGH_WATER_MARK,
                    autoClose: true,
                });
                activeReadStream = readStream;
                // archiver pipes a stream source into a PassThrough of its own and forwards no error from the source.
                // Without this listener a read error is an uncaught exception, and the server exits on those.
                readStream.on('error', (error) => {
                    if (activeReadStream === readStream) {
                        onError(error);
                    } else {
                        console.warn('Backup read stream failed after its entry was archived:', error);
                    }
                });
                const ext = path.extname(file.entryName).toLowerCase();
                archive.append(readStream, {
                    name: file.entryName,
                    store: ZIP_STORE_EXTENSIONS.has(ext),
                    date: clampZipEntryMtime(opened.stat.mtime),
                    mode: opened.stat.mode & 0o7777,
                });
                await entryProcessed;
                activeReadStream = null;
            }

            if (!aborted && !response.destroyed) {
                await archive.finalize();
            }
        })().catch(onError);
    });
}

// Not defined on Windows, where the identity check in openBackupFile() is the only guard.
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const BACKUP_OPEN_ATTEMPTS = 2;

/**
 * Opens a regular file of a user folder for a backup, refusing anything that is no longer that file.
 * The walk only skips symlinks that exist when it looks, so the open must not follow one that replaced the file
 * afterwards: it uses O_NOFOLLOW where the platform has it, and it always checks that the opened descriptor is the
 * file that the preceding lstat saw (same device and inode). A file that was rewritten atomically in between gets one retry.
 * @param {string} absolutePath Absolute path of the file inside the real user root
 * @returns {Promise<{ fileHandle: fs.promises.FileHandle, stat: fs.Stats } | null>} The opened file, or null when it vanished, is a symlink or is not a regular file
 */
async function openBackupFile(absolutePath) {
    for (let attempt = 0; attempt < BACKUP_OPEN_ATTEMPTS; attempt++) {
        let pathStat;
        try {
            pathStat = await fs.promises.lstat(absolutePath);
        } catch (error) {
            if (isTransientBackupPathError(error)) {
                return null;
            }
            throw error;
        }
        if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
            return null;
        }

        let fileHandle;
        try {
            fileHandle = await fs.promises.open(absolutePath, fs.constants.O_RDONLY | O_NOFOLLOW);
        } catch (error) {
            if (isTransientBackupPathError(error)) {
                return null;
            }
            throw error;
        }

        try {
            const fdStat = await fileHandle.stat();
            if (fdStat.isFile() && sameFileIdentity(fdStat, pathStat)) {
                return { fileHandle, stat: fdStat };
            }
        } catch (error) {
            await fileHandle.close().catch(() => {});
            throw error;
        }
        await fileHandle.close().catch(() => {});
    }

    console.warn(`Backup skipped "${absolutePath}": the file changed while it was being opened.`);
    return null;
}

/**
 * Waits for a writable stream to drain, resolving early on close/abort and rejecting on stream error.
 * @param {import('node:stream').Writable} writable Target writable stream
 * @param {() => boolean} isAborted Returns true when archiving has been aborted
 * @returns {Promise<void>}
 */
function waitForWritableDrain(writable, isAborted) {
    if (isAborted() || writable.destroyed || writable.writableEnded) {
        return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
        const cleanup = () => {
            writable.off('drain', onDrain);
            writable.off('close', onClose);
            writable.off('error', onError);
        };
        const onDrain = () => {
            cleanup();
            resolve();
        };
        const onClose = () => {
            cleanup();
            resolve();
        };
        const onError = (err) => {
            cleanup();
            reject(err);
        };

        writable.once('drain', onDrain);
        writable.once('close', onClose);
        writable.once('error', onError);
    });
}

/**
 * Streams a single opened file handle into an fflate ZIP entry while honoring downstream backpressure
 * and aborting before an entry can wrap 32-bit ZIP32 sizes.
 * @param {object} options Stream options
 * @param {fs.promises.FileHandle} options.fileHandle Opened regular file handle
 * @param {import('fflate').ZipPassThrough | NativeDeflateZipEntry} options.entry Target fflate ZIP entry (stored as is, or deflated by native zlib)
 * @param {import('node:stream').Writable} options.writable Target HTTP response or writable stream
 * @param {number} options.maxFileBytes Exclusive ZIP32 byte limit enforced on compressed output (deflated entries) and raw bytes (stored entries)
 * @param {() => boolean} options.isAborted Returns true when aborted
 * @param {() => boolean} options.consumeDrainFlag Consumes and returns whether downstream asked for backpressure
 * @param {(stream: { destroy: () => unknown } | null) => void} options.setActiveStream Tracks what to destroy when the backup is aborted
 * @returns {Promise<void>}
 */
async function streamFileIntoZipEntry({ fileHandle, entry, writable, maxFileBytes, isAborted, consumeDrainFlag, setActiveStream }) {
    const readStream = fileHandle.createReadStream({
        highWaterMark: BACKUP_STREAM_HIGH_WATER_MARK,
        autoClose: true,
    });
    setActiveStream(readStream);

    try {
        if (entry instanceof NativeDeflateZipEntry) {
            let compressedBytes = 0;
            const compressedChunks = entry.start(readStream);
            // Destroying the entry destroys the source and the compressor together.
            setActiveStream(entry);
            for await (const compressed of compressedChunks) {
                if (isAborted()) {
                    return;
                }

                // SillyBunny: abort before compressed output reaches ZIP32's 32-bit field limit because fflate wraps sizes silently instead of switching to ZIP64.
                compressedBytes += compressed.byteLength;
                if (compressedBytes >= maxFileBytes) {
                    throw new Error(`Backup entry ${JSON.stringify(entry.filename)} exceeded the ZIP32 compressed size limit during archiving.`);
                }

                entry.ondata?.(null, compressed, false);
                if (isAborted()) {
                    return;
                }
                if (consumeDrainFlag()) {
                    await waitForWritableDrain(writable, isAborted);
                }
            }

            if (isAborted()) {
                return;
            }

            entry.finish();
            if (isAborted()) {
                return;
            }
            if (consumeDrainFlag()) {
                await waitForWritableDrain(writable, isAborted);
            }
            return;
        }

        let streamedBytes = 0;
        for await (const chunk of readStream) {
            if (isAborted()) {
                return;
            }

            const bytes = chunk instanceof Uint8Array
                ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                : Buffer.from(chunk);
            // SillyBunny: abort before a growing stored file wraps ZIP32's 32-bit entry size header.
            streamedBytes += bytes.byteLength;
            if (streamedBytes >= maxFileBytes) {
                throw new Error(`Backup entry ${JSON.stringify(entry.filename)} grew past the ZIP32 size limit while reading.`);
            }
            entry.push(bytes, false);
            if (isAborted()) {
                return;
            }

            if (consumeDrainFlag()) {
                await waitForWritableDrain(writable, isAborted);
            }
        }

        if (isAborted()) {
            return;
        }

        entry.push(EMPTY_ZIP_CHUNK, true);
        if (isAborted()) {
            return;
        }
        if (consumeDrainFlag()) {
            await waitForWritableDrain(writable, isAborted);
        }
    } catch (error) {
        if (isAborted() && error?.code === 'ERR_STREAM_PREMATURE_CLOSE') {
            return;
        }
        throw error;
    } finally {
        setActiveStream(null);
        if (!readStream.destroyed) {
            readStream.destroy();
        }
        await fileHandle.close().catch(() => {});
    }
}

/**
 * Creates an archive of the user's data root directory.
 * @param {string} handle User handle
 * @param {import('express').Response} response Express response object to write to
 * @param {object} [options] Optional internal overrides (used by tests)
 * @param {{ maxEntries?: number, maxFileBytes?: number, maxTotalBytes?: number }} [options.zip64Thresholds] Thresholds triggering ZIP64 fallback and streaming ZIP32 bounds. `maxFileBytes` bounds one file, one compressed entry and the cumulative archive offset, because all three are 32-bit fields.
 * @param {() => Promise<typeof import('archiver').default>} [options.loadArchiver] Loader override for optional `archiver` ZIP64 fallback
 * @param {(count: number) => void} [options.onIncomplete] Runs after the archive has ended, with the number of files that it lacks
 * @returns {Promise<void>} Promise that resolves when the archive is created
 */
// SillyBunny: stream backups via lazy fflate (native zlib deflate, STORE for compressed media) and fall back to lazy archiver when ZIP64 is required.
export async function createBackupArchive(handle, response, { zip64Thresholds = undefined, loadArchiver = undefined, onIncomplete = undefined } = {}) {
    const directories = getUserDirectories(handle);

    console.info('Backup requested for', handle);

    const resolvedRoot = await resolveBackupRoot(directories.root);
    const collected = await collectBackupFiles(resolvedRoot, zip64Thresholds);
    const reportLeftOutFiles = (leftOut) => {
        if (leftOut.count > 0 && response.writableFinished) onIncomplete?.(leftOut.count);
    };
    if (collected.needsZip64) {
        const leftOut = createLeftOutCounter(resolvedRoot);
        await createBackupArchiveWithArchiver({
            files: walkBackupFiles(resolvedRoot, leftOut),
            handle,
            response,
            loadArchiver,
            leftOut,
        });
        reportLeftOutFiles(leftOut);
        return;
    }

    const { files, leftOut } = collected;
    const maxFileBytes = zip64Thresholds?.maxFileBytes ?? ZIP32_MAX_FILE_BYTES;
    const { Zip, ZipPassThrough } = await loadFflate();

    const timestamp = generateTimestamp();
    if (typeof response.attachment === 'function') {
        response.attachment(`${handle}-${timestamp}.zip`);
    }

    let totalBytes = 0;
    let needsDrain = false;
    let aborted = false;
    let zipEnded = false;
    /** @type {Error | null} */
    let streamError = null;
    /** @type {{ destroy: () => unknown } | null} */
    let activeReadStream = null;

    const zip = new Zip((err, chunk, final) => {
        if (err) {
            if (!aborted) {
                streamError = err;
                aborted = true;
            }
            return;
        }

        if (aborted || response.destroyed) {
            return;
        }

        if (chunk && chunk.byteLength > 0) {
            // SillyBunny: stop before cumulative archive data reaches ZIP32's 32-bit offset ceiling so central-directory offsets never wrap.
            if (!final && totalBytes + chunk.byteLength >= maxFileBytes) {
                streamError = new Error('Backup archive grew past the ZIP32 offset limit during archiving.');
                aborted = true;
                return;
            }
            totalBytes += chunk.byteLength;
            if (!response.write(chunk)) {
                needsDrain = true;
            }
        }

        if (final) {
            zipEnded = true;
        }
    });

    const onResponseClose = () => {
        if (!response.writableFinished && !zipEnded) {
            aborted = true;
            activeReadStream?.destroy();
            zip.terminate();
        }
    };

    const onResponseError = (err) => {
        streamError = err;
        aborted = true;
        activeReadStream?.destroy();
        zip.terminate();
    };

    response.on('close', onResponseClose);
    response.on('error', onResponseError);

    const isAborted = () => aborted || streamError !== null || response.destroyed;
    const consumeDrainFlag = () => {
        const flag = needsDrain;
        needsDrain = false;
        return flag;
    };

    try {
        for (const file of files) {
            if (isAborted()) {
                break;
            }

            if (file.directory) {
                const directoryEntry = new ZipPassThrough(file.entryName);
                directoryEntry.mtime = clampZipEntryMtime(file.mtime);
                Object.assign(directoryEntry, getZipUnixAttributes(file.mode ?? 0o755, true));
                zip.add(directoryEntry);
                directoryEntry.push(EMPTY_ZIP_CHUNK, true);
                if (streamError) {
                    throw streamError;
                }
                if (consumeDrainFlag()) {
                    await waitForWritableDrain(response, isAborted);
                }
                continue;
            }

            const opened = await openBackupFile(file.absolutePath);
            if (!opened) {
                leftOut.addVanished(file.entryName);
                continue;
            }
            const { fileHandle, stat: fdStat } = opened;

            let streamStarted = false;
            try {
                // SillyBunny: stop cleanly if the client disconnected while openBackupFile() was in flight so zip.add() is never called on a terminated Zip.
                if (isAborted()) {
                    break;
                }

                if (fdStat.size >= maxFileBytes) {
                    throw new Error(`Backup entry ${JSON.stringify(file.entryName)} grew past the ZIP32 size limit during archiving.`);
                }

                const ext = path.extname(file.entryName).toLowerCase();
                const mtime = clampZipEntryMtime(fdStat.mtime);
                let entry;
                if (ZIP_STORE_EXTENSIONS.has(ext)) {
                    entry = new ZipPassThrough(file.entryName);
                    entry.mtime = mtime;
                    Object.assign(entry, getZipUnixAttributes(fdStat.mode));
                } else {
                    // Native zlib deflates compressible data several times faster than fflate's JavaScript deflate at the same level.
                    entry = new NativeDeflateZipEntry(file.entryName, {
                        mtime,
                        mode: fdStat.mode,
                        maxUncompressedBytes: maxFileBytes,
                    });
                }

                zip.add(entry);
                if (streamError) {
                    throw streamError;
                }
                if (consumeDrainFlag()) {
                    await waitForWritableDrain(response, isAborted);
                }

                streamStarted = true;
                await streamFileIntoZipEntry({
                    fileHandle,
                    entry,
                    writable: response,
                    maxFileBytes,
                    isAborted,
                    consumeDrainFlag,
                    setActiveStream: (stream) => {
                        activeReadStream = stream;
                    },
                });
            } finally {
                if (!streamStarted) {
                    await fileHandle.close().catch(() => {});
                }
            }

            if (streamError) {
                throw streamError;
            }
        }

        if (streamError) {
            throw streamError;
        }

        if (aborted || response.destroyed) {
            return;
        }

        zip.end();
        if (streamError) {
            throw streamError;
        }

        console.info('Archive wrote %d bytes', totalBytes);

        await new Promise((resolve, reject) => {
            if (response.writableFinished || response.destroyed) {
                resolve();
                return;
            }

            const cleanup = () => {
                response.off('finish', onDone);
                response.off('close', onDone);
                response.off('error', onErr);
            };
            const onDone = () => {
                cleanup();
                resolve();
            };
            const onErr = (err) => {
                cleanup();
                reject(err);
            };

            response.once('finish', onDone);
            response.once('close', onDone);
            response.once('error', onErr);
            response.end();
        });
    } catch (error) {
        aborted = true;
        activeReadStream?.destroy();
        zip.terminate();

        if (typeof response.headersSent === 'boolean' && response.headersSent) {
            console.error('Backup stream failed after headers were sent:', error);
            if (!response.destroyed) {
                response.destroy();
            }
            return;
        }

        throw error;
    } finally {
        response.off('close', onResponseClose);
        response.off('error', onResponseError);
    }

    reportLeftOutFiles(leftOut);
}

/**
 * Gets all of the users.
 * @returns {Promise<User[]>}
 */
async function getAllUsers() {
    if (!ENABLE_ACCOUNTS) {
        return [];
    }
    /**
     * @type {User[]}
     */
    // SillyBunny: filter by KEY_PREFIX so avatar:* blobs and other non-user keys are not returned as users.
    const users = await storage.values(x => x.key.startsWith(KEY_PREFIX));
    return users.filter(x => x && typeof x === 'object');
}

/**
 * Gets all of the enabled users.
 * @returns {Promise<User[]>}
 */
export async function getAllEnabledUsers() {
    const users = await getAllUsers();
    return users.filter(x => x.enabled);
}

/**
 * Express router for serving files from the user's directories.
 */
export const router = express.Router();
router.use('/backgrounds/*', createRouteHandler(req => req.user.directories.backgrounds));
router.use('/characters/*', createRouteHandler(req => req.user.directories.characters, { recoverInterruptedWrites: true }));
router.use('/User%20Avatars/*', createRouteHandler(req => req.user.directories.avatars));
router.use('/assets/*', createRouteHandler(req => req.user.directories.assets));
// SillyBunny: stored images name their own content type and forbid sniffing, so no global middleware decides it.
router.use('/user/images/*', setStoredMediaHeaders, createRouteHandler(req => req.user.directories.userImages));
router.use('/user/files/*', createRouteHandler(req => req.user.directories.files));
router.use('/scripts/extensions/third-party/*', extensionsEnabledFeatureGuard, createExtensionsRouteHandler(req => req.user.directories.extensions));
