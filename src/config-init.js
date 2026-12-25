import fs from 'node:fs';
import path from 'node:path';
import yaml from 'yaml';
import color from 'chalk';
import _ from 'lodash';
import { serverDirectory } from './server-directory.js';
import { keyToEnv, setConfigFilePath, stringToBool } from './util.js';
// SillyBunny: the whitelist entries that an existing config trusted as proxies are checked before they are copied.
import { filterValidIpPatterns } from './express-common.js';

const keyMigrationMap = [
    {
        oldKey: 'disableThumbnails',
        newKey: 'thumbnails.enabled',
        migrate: (value) => !value,
    },
    {
        oldKey: 'thumbnailsQuality',
        newKey: 'thumbnails.quality',
        migrate: (value) => value,
    },
    {
        oldKey: 'avatarThumbnailsPng',
        newKey: 'thumbnails.format',
        migrate: (value) => (value ? 'png' : 'jpg'),
    },
    {
        oldKey: 'disableChatBackup',
        newKey: 'backups.chat.enabled',
        migrate: (value) => !value,
    },
    {
        oldKey: 'numberOfBackups',
        newKey: 'backups.common.numberOfBackups',
        migrate: (value) => value,
    },
    {
        oldKey: 'maxTotalChatBackups',
        newKey: 'backups.chat.maxTotalBackups',
        migrate: (value) => value,
    },
    {
        oldKey: 'chatBackupThrottleInterval',
        newKey: 'backups.chat.throttleInterval',
        migrate: (value) => value,
    },
    {
        oldKey: 'enableExtensions',
        newKey: 'extensions.enabled',
        migrate: (value) => value,
    },
    {
        oldKey: 'enableExtensionsAutoUpdate',
        newKey: 'extensions.autoUpdate',
        migrate: (value) => value,
    },
    {
        oldKey: 'extras.disableAutoDownload',
        newKey: 'extensions.models.autoDownload',
        migrate: (value) => !value,
    },
    {
        oldKey: 'extras.classificationModel',
        newKey: 'extensions.models.classification',
        migrate: (value) => value,
    },
    {
        oldKey: 'extras.captioningModel',
        newKey: 'extensions.models.captioning',
        migrate: (value) => value,
    },
    {
        oldKey: 'extras.embeddingModel',
        newKey: 'extensions.models.embedding',
        migrate: (value) => value,
    },
    {
        oldKey: 'extras.speechToTextModel',
        newKey: 'extensions.models.speechToText',
        migrate: (value) => value,
    },
    {
        oldKey: 'extras.textToSpeechModel',
        newKey: 'extensions.models.textToSpeech',
        migrate: (value) => value,
    },
    {
        oldKey: 'minLogLevel',
        newKey: 'logging.minLogLevel',
        migrate: (value) => value,
    },
    {
        oldKey: 'cardsCacheCapacity',
        newKey: 'performance.memoryCacheCapacity',
        migrate: (value) => `${value}mb`,
    },
    {
        oldKey: 'cookieSecret',
        newKey: 'cookieSecret',
        migrate: () => void 0,
        remove: true,
    },
    {
        oldKey: 'extras.promptExpansionModel',
        newKey: 'extras.promptExpansionModel',
        migrate: () => void 0,
        remove: true,
    },
    {
        oldKey: 'autheliaAuth',
        newKey: 'sso.autheliaAuth',
        migrate: (value) => value,
    },
    {
        oldKey: 'authentikAuth',
        newKey: 'sso.authentikAuth',
        migrate: (value) => value,
    },
    {
        // The old default was false, so a stored false does not tell a choice from the default and moves to "auto".
        // SillyBunny: true was never the default, so it is a choice and stays on; upstream moved it to "auto", which turns the
        // filter off for a server that does not listen on the network and has no user accounts.
        // An environment variable is set on purpose and keeps its value.
        oldKey: 'privateAddressWhitelist.enabled',
        newKey: 'privateAddressWhitelist.mode',
        migrate: (value) => value === true || value === 'true' ? true : 'auto',
        migrateEnv: (value) => value,
    },
];

/**
 * Gets all keys from an object recursively.
 * @param {object} obj Object to get all keys from
 * @param {string} prefix Prefix to prepend to all keys
 * @returns {string[]} Array of all keys in the object
 */
function getAllKeys(obj, prefix = '') {
    if (typeof obj !== 'object' || Array.isArray(obj) || obj === null) {
        return [];
    }

    return _.flatMap(Object.keys(obj), key => {
        const newPrefix = prefix ? `${prefix}.${key}` : key;
        if (typeof obj[key] === 'object' && !Array.isArray(obj[key])) {
            return getAllKeys(obj[key], newPrefix);
        } else {
            return [newPrefix];
        }
    });
}

/**
 * SillyBunny: gets the whitelist entries that a config from before SillyTavern 1.20 trusted as proxies.
 * The environment variable wins over the file, as it does for `getConfigValue('whitelist')`.
 * @param {any} config Parsed config.yaml
 * @returns {string[]|null} Valid IP patterns, or null for a config without settings or without a whitelist
 */
function getWhitelistToTrust(config) {
    if (!_.isPlainObject(config) || Object.keys(config).length === 0) {
        return null;
    }

    let entries = _.get(config, 'whitelist');
    const envValue = process.env[keyToEnv('whitelist')];
    if (envValue) {
        try {
            entries = JSON.parse(envValue);
        } catch {
            entries = [];
        }
    }

    return Array.isArray(entries)
        ? filterValidIpPatterns(entries, (entry, message) => `Warning: Not copying the invalid whitelist entry ${entry} to forwardedHeaders.trustedProxies - ${message}`)
        : null;
}

/**
 * Compares the current config.yaml with the default config.yaml and adds any missing values.
 * @param {string} configPath Path to config.yaml
 */
export function addMissingConfigValues(configPath) {
    try {
        const defaultConfig = yaml.parse(fs.readFileSync(path.join(serverDirectory, './default/config.yaml'), 'utf8'));

        if (!fs.existsSync(configPath)) {
            console.warn(color.yellow(`Warning: config.yaml not found at ${configPath}. Creating a new one with default values.`));
            fs.writeFileSync(configPath, yaml.stringify(defaultConfig));
            return;
        }

        let config = yaml.parse(fs.readFileSync(configPath, 'utf8'));

        // SillyBunny: existing configs without the upstream mode setting need the automatic filter mode, even when they never had the old enabled key.
        // A config with the old key gets its mode from the migration below.
        if (_.isPlainObject(config) && Object.keys(config).length > 0 && !_.has(config, 'privateAddressWhitelist.mode') && !_.has(config, 'privateAddressWhitelist.enabled')) {
            _.set(config, 'privateAddressWhitelist.mode', 'auto');
        }

        // Migrate old keys to new keys
        const migratedKeys = [];
        for (const { oldKey, newKey, migrate, migrateEnv, remove } of keyMigrationMap) {
            // Migrate environment variables
            const oldEnvKey = keyToEnv(oldKey);
            const newEnvKey = keyToEnv(newKey);
            if (process.env[oldEnvKey] && !process.env[newEnvKey]) {
                const oldValue = process.env[oldEnvKey];
                const newValue = (migrateEnv ?? migrate)(stringToBool(oldValue));
                process.env[newEnvKey] = newValue;
                delete process.env[oldEnvKey];
                console.warn(color.yellow(`Warning: Using a deprecated environment variable: ${oldEnvKey}. Please use ${newEnvKey} instead.`));
                console.log(`Redirecting ${color.blue(oldEnvKey)}=${oldValue} -> ${color.blue(newEnvKey)}=${newValue}`);
            }

            if (_.has(config, oldKey)) {
                if (remove) {
                    _.unset(config, oldKey);
                    migratedKeys.push({
                        oldKey,
                        newValue: void 0,
                    });
                    continue;
                }

                const oldValue = _.get(config, oldKey);
                // SillyBunny: a config that already has the new key keeps its value, so a leftover old key cannot replace a mode that the user set.
                const hasNewValue = _.has(config, newKey);
                const newValue = hasNewValue ? _.get(config, newKey) : migrate(oldValue);
                if (!hasNewValue) {
                    _.set(config, newKey, newValue);
                }
                _.unset(config, oldKey);

                migratedKeys.push({
                    oldKey,
                    newKey,
                    oldValue,
                    newValue,
                });
            }
        }

        // SillyBunny: before SillyTavern 1.20, SillyBunny believed the forwarded headers of every whitelisted address. An existing
        // config keeps those proxies, or a reverse proxy on another host loses requireHttps, the Secure cookie flag and the client
        // address of rate limits. A fresh install gets the loopback default.
        const trustedProxiesKey = 'forwardedHeaders.trustedProxies';
        const whitelistToTrust = _.has(config, trustedProxiesKey) || process.env[keyToEnv(trustedProxiesKey)] ? null : getWhitelistToTrust(config);
        if (whitelistToTrust) {
            _.set(config, trustedProxiesKey, whitelistToTrust);
            migratedKeys.push({
                oldKey: 'whitelist',
                newKey: trustedProxiesKey,
                newValue: whitelistToTrust,
            });
        }

        // Get all keys from the original config
        const originalKeys = getAllKeys(config);

        // SillyBunny: a config.yaml that does not set hostWhitelist.enabled ran with the check off, so keep it off. Without this, the default (on) would fill the gap below. A file that parses to nothing has no settings to keep and gets the defaults.
        if (_.isPlainObject(config) && _.has(defaultConfig, 'hostWhitelist.enabled') && !_.has(config, 'hostWhitelist.enabled')) {
            _.set(config, 'hostWhitelist.enabled', false);
            console.log('Preserving hostWhitelist.enabled=false for existing config.yaml.');
        }

        // SillyBunny: a list that the config has is the user's, whatever its length. Upstream uses defaultsDeep(), which merges lists
        // by position, so a shortened `whitelist` gets the home network ranges of the default list back.
        // With `undefined`, mergeWith() merges two sections and gives a missing key its default.
        config = _.mergeWith(config, defaultConfig, (value, defaultValue) =>
            _.isPlainObject(value) && _.isPlainObject(defaultValue) ? undefined : value);

        // Get all keys from the updated config
        const updatedKeys = getAllKeys(config);

        // Find the keys that were added
        const addedKeys = _.difference(updatedKeys, originalKeys);

        if (addedKeys.length === 0 && migratedKeys.length === 0) {
            return;
        }

        if (addedKeys.length > 0) {
            console.log('Adding missing config values to config.yaml:', addedKeys);
        }

        if (migratedKeys.length > 0) {
            console.log('Migrating config values in config.yaml:', migratedKeys);
        }

        fs.writeFileSync(configPath, yaml.stringify(config));
    } catch (error) {
        console.warn(color.yellow('Could not add missing config values to config.yaml'), error);
    }
}

/**
 * Performs early initialization tasks before the server starts.
 * @param {string} configPath Path to config.yaml
 */
export function initConfig(configPath) {
    console.log('Using config path:', color.green(configPath));
    setConfigFilePath(configPath);
    addMissingConfigValues(configPath);
}
