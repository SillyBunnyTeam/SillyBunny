import { DOMPurify, Fuse } from '../../../lib.js';

import { activateSendButtons, cancelStatusCheck, resultCheckStatus, CONNECT_API_MAP, deactivateSendButtons, event_types, eventSource, main_api, online_status, saveSettings, saveSettingsDebounced } from '../../../script.js'; // SillyBunny: CONNECT_API_MAP names the backend of a profile's api.
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../extensions.js';
import { ensureSpinnerStyles } from '../../sillybunny-editor/status-page.js'; // SillyBunny: the profile spinner is the shared spinner
import { waitForKeyChange, waitForPendingStatusCheck, waitForServerKey } from '../../sillybunny-connection-state.js'; // SillyBunny: wait for key/endpoint reconnects before a profile read and model selection.
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { confirmVerb } from '../../sillybunny-delete-confirm.js'; // SillyBunny: names a confirm's response with a verb.
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { SlashCommandAbortController } from '../../slash-commands/SlashCommandAbortController.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandDebugController } from '../../slash-commands/SlashCommandDebugController.js';
import { enumTypes, SlashCommandEnumValue } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandClosure } from '../../slash-commands/SlashCommandClosure.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommandScope } from '../../slash-commands/SlashCommandScope.js';
import { cancelDebounce, collapseSpaces, escapeHtml, getUniqueName, isFalseBoolean, isTrueBoolean, uuidv4, waitUntilCondition } from '../../utils.js';
import { t } from '../../i18n.js';
import { StatedError, reportFailure } from '../../sillybunny-request-errors.js';
import { getSecretLabelById } from '../../secrets.js';
import { beginDeferUnboundPresetContextCap, chat_completion_sources, custom_endpoint_presets, endDeferUnboundPresetContextCap, getEndpointSecretId, maybeApplyModelSamplingProfile, oai_settings, selected_custom_endpoint_preset, syncCustomEndpointPresetSelectionForSnapshot, syncCustomEndpointPresetSelectionBySecretId } from '../../openai.js';
import { resolveNamedCustomEndpointProfile } from '../../openai-preset-utils.js'; // SillyBunny: an old Custom profile takes its endpoint profile's URL and key.
import { performFuzzySearch } from '/scripts/power-user.js';
import { StreamingDisplay } from '/scripts/streaming-display.js';
import { ConnectionManagerRequestService, getProfileServiceTier } from '../shared.js';
import { formatReasoning } from '/scripts/reasoning.js';
import { abandonProfileSwitchReport, beginProfileSwitchReport, finishProfileSwitchReport, initProfileChangeNotice, markScriptedProfileSwitch, refreshProfileSetsLine, takeProfileSwitchStart } from './profile-change-notice.js';
import { CUSTOM_CONNECTION_COMMANDS, PROFILE_SNAPSHOT_NAMES, PROFILE_SWITCH_COPY, getAppliedCommands, getProfileCommandList, isForeignCustomParameter } from './profile-change-model.js';
import { offerProfileUpdateUndo, restoreProfileRecord } from './profile-update-undo.js'; // SillyBunny: the Update toast offers Undo and rolls back a failed save.
import { registerProfileDirtySource } from './profile-dirty-state.js'; // SillyBunny: the Connections panel marks unsaved changes.
import { keepValuesOnScriptedLeave, noteScriptedProfileCreated, noteUserSwitch, restoreKeptValuesOnReturn } from './profile-kept-values.js'; // SillyBunny: unsaved values survive a script's profile round trip.
import { commitProfileReload, offerProfileReloadUndo, prepareProfileReload, watchKeptValues } from './profile-kept-notices.js'; // SillyBunny: Undo in the Reload toast and the Restore notification.
// SillyBunny: adopt upstream controls into shared dialog rows without changing profile persistence.
import { adaptProfileDetails, adaptProfileFolders, profileDialogOptions, releaseProfileDialog } from './sillybunny-dialogs.js';
import { beginCustomConnectionTransition, captureCurrentCustomConnection, commitCustomConnection, connectChatCompletion, restoreCustomConnection, refreshCustomConnection, settingsToUpdate } from '../../openai.js';
import { CUSTOM_CONNECTION_FIELDS, getCustomProvider, getProfileCustomConnection, resolveLegacyCustomConnection } from '../../custom-providers.js';
import { getPresetManager } from '../../preset-manager.js';

const MODULE_NAME = 'connection-manager';
const NONE = '<None>';
const EMPTY = '<Empty>';
const PROFILE_APPLICATION_ABORTED = 'Profile application aborted';
let profileApplySequence = 0;

const DEFAULT_SETTINGS = {
    profiles: [],
    folders: [],
    selectedProfile: null,
};

// Commands that can record an empty value into the profile
const ALLOW_EMPTY = [
    'stop-strings',
    'start-reply-with',
    // A profile without additional parameters has to remove the ones of the previous connection
    'additional-parameters',
    'prompt-post-processing',
    'request-image-resolution',
    'request-image-aspect-ratio',
    'custom-reasoning-param-name',
    'custom-reasoning-enabled-value',
    'custom-reasoning-disabled-value',
    'custom-include-body',
    'custom-exclude-body',
    'custom-include-headers',
];

const CLEAR_ON_EMPTY_RESULT = [
    'api-url',
    'secret-id',
    'custom-endpoint-profile',
];

const CC_COMMANDS = [
    'api',
    'preset',
    // Do not fix; CC needs to set the API twice because it could be overridden by the preset
    'api',
    'secret-id',
    // SillyBunny: re-select the Custom endpoint profile by name after the secret (secret ids are shared between
    // endpoint profiles) and before the URL/model so the recorded values win over the endpoint profile's.
    'custom-endpoint-profile',
    'api-url',
    // SillyBunny: the status check before /model sends the request headers of the server, so they are set by then, like its key.
    'custom-include-body',
    'custom-exclude-body',
    'custom-include-headers',
    'model',
    'service-tier',
    'openrouter-providers',
    'proxy',
    'stop-strings',
    'start-reply-with',
    'reasoning-template',
    // SillyBunny: persist Chat Completion reasoning and request behavior in connection profiles.
    'request-reasoning',
    'reasoning-effort',
    'verbosity',
    'enable-web-search',
    'request-images',
    'request-image-resolution',
    'request-image-aspect-ratio',
    'custom-reasoning-preset',
    'custom-reasoning-param-format',
    'custom-reasoning-param-name',
    'custom-reasoning-enabled-value',
    'custom-reasoning-disabled-value',
    'prompt-post-processing',
    'additional-parameters',
    'regex-preset',
];

const TC_COMMANDS = [
    'api',
    'preset',
    'api-url',
    // SillyBunny: the key is set with the URL, because the status check before /model and the token counts of later commands send both.
    'secret-id',
    'model',
    'service-tier',
    'sysprompt',
    'sysprompt-state',
    'instruct',
    'context',
    'instruct-state',
    'tokenizer',
    'stop-strings',
    'start-reply-with',
    'reasoning-template',
    'regex-preset',
];

// SillyBunny: the profile snapshot labels live in PROFILE_SNAPSHOT_NAMES (profile-change-model.js), so each label here names one command.
const FANCY_NAMES = {
    'custom-connection': 'Custom connection',
    'api': 'API',
    'api-url': 'Server URL',
    'preset': 'Settings Preset',
    'model': 'Model',
    'service-tier': 'Flex + Priority',
    'openrouter-providers': 'OpenRouter Providers',
    'proxy': 'Proxy Preset',
    'custom-endpoint-profile': 'Custom Endpoint Profile',
    'sysprompt-state': 'Use System Prompt',
    'sysprompt': 'System Prompt Name',
    'instruct-state': 'Instruct Mode',
    'instruct': 'Instruct Template',
    'context': 'Context Template',
    'tokenizer': 'Tokenizer',
    'stop-strings': 'Custom Stopping Strings',
    'start-reply-with': 'Start Reply With',
    'reasoning-template': 'Reasoning Template',
    'request-reasoning': 'Request Model Reasoning',
    'reasoning-effort': 'Reasoning Effort',
    'verbosity': 'Verbosity',
    'enable-web-search': 'Enable Web Search',
    'request-images': 'Request Inline Images',
    'request-image-resolution': 'Request Image Resolution',
    'request-image-aspect-ratio': 'Request Image Aspect Ratio',
    'custom-reasoning-preset': 'Custom Reasoning Preset',
    'custom-reasoning-param-format': 'Custom Reasoning Parameter Format',
    'custom-reasoning-param-name': 'Custom Reasoning Parameter Name',
    'custom-reasoning-enabled-value': 'Custom Reasoning Enabled Value',
    'custom-reasoning-disabled-value': 'Custom Reasoning Disabled Value',
    'custom-include-body': 'Custom Include Body Parameters',
    'custom-exclude-body': 'Custom Exclude Body Parameters',
    'custom-include-headers': 'Custom Include Request Headers',
    'prompt-post-processing': 'Prompt Post-Processing',
    'additional-parameters': 'Additional Parameters',
    'secret-id': 'Secret',
    'regex-preset': 'Regex Preset',
};

// SillyBunny: FANCY_NAMES is in header capitalisation because the View rows and the "Also sets" line use it as titles, but the Edit dialog
// shows the same names as check labels, which take sentence capitalisation. These ids hold only plain words, so lowering all but the first letter is exact.
const SENTENCE_CASE_CHECK_IDS = new Set([
    'custom-endpoint-profile', 'request-images', 'request-image-resolution', 'request-image-aspect-ratio', 'custom-reasoning-preset',
    'custom-reasoning-param-format', 'custom-reasoning-param-name', 'custom-reasoning-enabled-value', 'custom-reasoning-disabled-value',
    'custom-include-body', 'custom-exclude-body', 'custom-include-headers',
]);

/**
 * The label of a command's check box in the Edit dialog.
 * @param {string} id Command id
 * @returns {string}
 */
function getCommandCheckLabel(id) {
    const name = FANCY_NAMES[id];
    return SENTENCE_CASE_CHECK_IDS.has(id) ? name.charAt(0) + name.slice(1).toLowerCase() : name;
}

/**
 * A wrapper for the connection manager spinner.
 */
class ConnectionManagerSpinner {
    // SillyBunny: a superseding pick must also release any pending model-list wait.
    static abortControllers = [];
    abortController = new AbortController();

    /** @type {HTMLElement} */
    spinnerElement;

    constructor() {
        // @ts-ignore
        this.spinnerElement = document.getElementById('connection_profile_spinner');
    }

    start() {
        // SillyBunny: Separate controllers keep a late stop from hiding the next spinner.
        ConnectionManagerSpinner.abortControllers.push(this.abortController);
        ensureSpinnerStyles();
        this.spinnerElement.classList.remove('hidden');
    }

    stop() {
        const index = ConnectionManagerSpinner.abortControllers.indexOf(this.abortController);
        if (index === -1) {
            return;
        }

        ConnectionManagerSpinner.abortControllers.splice(index, 1);
        if (ConnectionManagerSpinner.abortControllers.length === 0) {
            this.spinnerElement.classList.add('hidden');
        }
    }

    isAborted() {
        return this.abortController.signal.aborted;
    }

    static abort() {
        for (const controller of ConnectionManagerSpinner.abortControllers) {
            controller.abort();
        }
        ConnectionManagerSpinner.abortControllers = [];
        document.getElementById('connection_profile_spinner')?.classList.add('hidden');
    }
}

/**
 * Waits for a profile command, or rejects as soon as a newer apply aborts this one.
 * SillyBunny: the selection queue runs one apply at a time, so a superseded apply that kept waiting on a command that
 * never settles would hold every later switch. The abandoned command keeps running.
 * @template T
 * @param {T|Promise<T>} promise Command result; /proxy, /service-tier and /model can return a plain value
 * @param {AbortSignal} signal Abort signal of the apply
 * @returns {Promise<T>} The command result
 */
function untilProfileAbort(promise, signal) {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new Error(PROFILE_APPLICATION_ABORTED));
        if (signal.aborted) onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
}

/**
 * Checks if an error came from a superseded profile application.
 * @param {unknown} error Error-like value
 * @returns {boolean}
 */
function isProfileApplicationAbort(error) {
    return error instanceof Error && error.message === PROFILE_APPLICATION_ABORTED;
}

/**
 * Get named arguments for the command callback.
 * @param {object} [args] Additional named arguments
 * @param {string} [args.force] Whether to force setting the value
 * @returns {object} Named arguments
 */
function getNamedArguments(args = {}) {
    // None of the commands here use underscored args, but better safe than sorry
    return {
        _scope: new SlashCommandScope(),
        _abortController: new SlashCommandAbortController(),
        _debugController: new SlashCommandDebugController(),
        _parserFlags: {},
        _hasUnnamedArgument: false,
        quiet: 'true',
        ...args,
    };
}

/** @type {() => SlashCommandEnumValue[]} */
const profilesProvider = () => [
    new SlashCommandEnumValue(NONE),
    ...extension_settings.connectionManager.profiles.map(p => new SlashCommandEnumValue(p.name, null, enumTypes.name, enumIcons.server)),
];

/**
 * @typedef {Object} ConnectionProfile
 * @property {string} id Unique identifier
 * @property {string} mode Mode of the connection profile
 * @property {string} [name] Name of the connection profile
 * @property {string} [api] API
 * @property {string} [preset] Settings Preset
 * @property {string} [model] Model
 * @property {string} [openrouter-providers] JSON array of OpenRouter providers
 * @property {string} [proxy] Proxy Preset
 * @property {string} [custom-endpoint-profile] Custom endpoint profile name
 * @property {string} [instruct] Instruct Template
 * @property {string} [context] Context Template
 * @property {string} [instruct-state] Instruct Mode
 * @property {string} [tokenizer] Tokenizer
 * @property {string} [stop-strings] Custom Stopping Strings
 * @property {string} [start-reply-with] Start Reply With
 * @property {string} [reasoning-template] Reasoning Template
 * @property {string} [request-reasoning] Request model reasoning
 * @property {string} [reasoning-effort] Reasoning effort
 * @property {string} [verbosity] Verbosity
 * @property {string} [enable-web-search] Enable web search
 * @property {string} [request-images] Request inline images
 * @property {string} [request-image-resolution] Request image resolution
 * @property {string} [request-image-aspect-ratio] Request image aspect ratio
 * @property {string} [custom-reasoning-preset] Custom reasoning preset
 * @property {string} [custom-reasoning-param-format] Custom reasoning parameter format
 * @property {string} [custom-reasoning-param-name] Custom reasoning parameter name
 * @property {string} [custom-reasoning-enabled-value] Custom reasoning enabled value
 * @property {string} [custom-reasoning-disabled-value] Custom reasoning disabled value
 * @property {string} [custom-include-body] Custom endpoint include body parameters (YAML)
 * @property {string} [custom-exclude-body] Custom endpoint exclude body parameters (YAML)
 * @property {string} [custom-include-headers] Custom endpoint include request headers (YAML)
 * @property {string} [prompt-post-processing] Prompt Post-Processing
 * @property {string} [sysprompt] System Prompt Name
 * @property {string} [sysprompt-state] Use System Prompt
 * @property {string} [api-url] Server URL
 * @property {string} [secret-id] Secret ID
 * @property {string} [regex-preset] Regex Preset ID
 * @property {string} [active-agents] Active in-chat agents summary
 * @property {string} [samplers] Sampler summary
 * @property {string} [instruct-template] Instruct template name
 * @property {string} [context-template] Context template name
 * @property {string} [system-prompt] System prompt name
 * @property {number|string} [world-info-active-count] Active World Info entries count
 * @property {string[]} [exclude] Commands to exclude
 * @property {string|null} [folderId] Folder identifier, or null for the root level
 * @property {boolean|string} [fav] Whether this profile is a favorite
 * @property {import('../../custom-providers.js').CustomConnectionSnapshot | {version: 1, excluded: true}} [custom-connection] Atomic resolved Custom connection
 */

/**
 * @typedef {Object} ConnectionProfileFolder
 * @property {string} id Unique identifier
 * @property {string} name Folder display name
 * @property {number} sortOrder Folder sort order
 */

/**
 * Normalizes a folder name for storage.
 * @param {unknown} name Folder name
 * @returns {string} Normalized folder name
 */
function normalizeFolderName(name) {
    return collapseSpaces(DOMPurify.sanitize(String(name ?? ''))).trim();
}

/**
 * Normalizes a folder id from UI/settings values.
 * @param {unknown} folderId Folder id
 * @returns {string|null} Normalized folder id
 */
function normalizeFolderId(folderId) {
    return typeof folderId === 'string' && folderId.length > 0 ? folderId : null;
}

/**
 * Gets the connection profile folders array.
 * @returns {ConnectionProfileFolder[]} Folders
 */
function getConnectionProfileFolders() {
    if (!Array.isArray(extension_settings.connectionManager.folders)) {
        extension_settings.connectionManager.folders = [];
    }

    return extension_settings.connectionManager.folders;
}

/**
 * Gets folders sorted by name.
 * @returns {ConnectionProfileFolder[]} Sorted folders
 */
function getSortedFolders() {
    return getConnectionProfileFolders().slice().sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Gets profiles sorted by name without mutating settings.
 * @returns {ConnectionProfile[]} Sorted profiles
 */
function getSortedProfiles() {
    return extension_settings.connectionManager.profiles.slice().sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
}

/**
 * Counts profiles in a folder.
 * @param {string} folderId Folder id
 * @returns {number} Number of profiles in the folder
 */
function getFolderProfileCount(folderId) {
    return extension_settings.connectionManager.profiles.filter(profile => profile.folderId === folderId).length;
}

/**
 * Gets folder manager template data.
 * @returns {{folders: Array<ConnectionProfileFolder & {profileCount: number}>, hasFolders: boolean}}
 */
function getFolderManagerTemplateData() {
    const folders = getSortedFolders().map(folder => ({
        ...folder,
        profileCount: getFolderProfileCount(folder.id),
    }));

    return {
        folders,
        hasFolders: folders.length > 0,
    };
}

/**
 * Creates a new connection profile folder.
 * @param {unknown} name Folder name
 * @returns {ConnectionProfileFolder|null} Created folder, or null if invalid
 */
function createFolder(name) {
    const folderName = normalizeFolderName(name);
    if (!folderName) {
        toastr.error(t`Folder name cannot be empty`); // SillyBunny: no trailing period, by DESIGN.md
        return null;
    }

    const folders = getConnectionProfileFolders();
    const sortOrder = folders.reduce((max, folder) => Math.max(max, Number(folder.sortOrder) || 0), 0) + 1;
    const folder = {
        id: uuidv4(),
        name: folderName,
        sortOrder,
    };

    folders.push(folder);
    return folder;
}

/**
 * Renames a connection profile folder.
 * @param {string} folderId Folder id
 * @param {unknown} newName New folder name
 * @returns {ConnectionProfileFolder|null} Renamed folder, or null if invalid
 */
function renameFolder(folderId, newName) {
    const folder = getConnectionProfileFolders().find(x => x.id === folderId);
    if (!folder) {
        toastr.error(t`Folder not found`); // SillyBunny: no trailing period, by DESIGN.md
        return null;
    }

    const folderName = normalizeFolderName(newName);
    if (!folderName) {
        toastr.error(t`Folder name cannot be empty`); // SillyBunny: no trailing period, by DESIGN.md
        return null;
    }

    folder.name = folderName;
    return folder;
}

/**
 * Deletes a connection profile folder and moves contained profiles to root.
 * @param {string} folderId Folder id
 * @returns {{folder: ConnectionProfileFolder, affectedProfiles: Array<{oldProfile: ConnectionProfile, profile: ConnectionProfile}>}|null} Deleted folder and moved profiles
 */
function deleteFolder(folderId) {
    const folders = getConnectionProfileFolders();
    const index = folders.findIndex(x => x.id === folderId);
    if (index === -1) {
        toastr.error(t`Folder not found`); // SillyBunny: no trailing period, by DESIGN.md
        return null;
    }

    const [folder] = folders.splice(index, 1);
    const affectedProfiles = extension_settings.connectionManager.profiles
        .filter(profile => profile.folderId === folderId)
        .map(profile => ({ oldProfile: structuredClone(profile), profile }));

    for (const { profile } of affectedProfiles) {
        profile.folderId = null;
    }

    return { folder, affectedProfiles };
}

// SillyBunny: exported so the Manage window moves profiles through the same check as the Edit dialog.
/**
 * Moves a connection profile to a folder.
 * @param {string} profileId Profile id
 * @param {string|null} folderId Folder id, or null for root
 * @returns {boolean} Whether the profile was moved
 */
export function moveProfileToFolder(profileId, folderId) {
    const profile = extension_settings.connectionManager.profiles.find(x => x.id === profileId);
    if (!profile) {
        toastr.error(t`Profile not found`); // SillyBunny: no trailing period, by DESIGN.md
        return false;
    }

    const normalizedFolderId = normalizeFolderId(folderId);
    if (normalizedFolderId && !getConnectionProfileFolders().some(folder => folder.id === normalizedFolderId)) {
        toastr.error(t`Folder not found`); // SillyBunny: no trailing period, by DESIGN.md
        return false;
    }

    if (profile.folderId === normalizedFolderId) {
        return false;
    }

    profile.folderId = normalizedFolderId;
    return true;
}

/**
 * Toggles a connection profile favorite state.
 * @param {string} profileId Profile id
 * @returns {ConnectionProfile|null} Updated profile, or null if missing
 */
function toggleProfileFavorite(profileId) {
    const profile = extension_settings.connectionManager.profiles.find(x => x.id === profileId);
    if (!profile) {
        toastr.error(t`Profile not found`); // SillyBunny: no trailing period, by DESIGN.md
        return null;
    }

    profile.fav = !profile.fav;
    return profile;
}

/**
 * Updates the favorite button state.
 * @param {boolean} isFavorite Whether the selected profile is a favorite
 */
function updateFavoriteButtonState(isFavorite) {
    const button = document.getElementById('toggle_profile_favorite');
    if (!button) {
        return;
    }

    const hasProfile = Boolean(extension_settings.connectionManager.selectedProfile);
    // SillyBunny: capitalisation by DESIGN.md
    const title = !hasProfile
        ? t`Select a Profile to Toggle Favorite`
        : isFavorite
            ? t`Remove From Favorites`
            : t`Add to favorites`;

    button.classList.toggle('is_fav', isFavorite);
    button.setAttribute('aria-pressed', String(isFavorite));
    button.setAttribute('aria-label', title);
    button.title = title;
}

/**
 * Migrates and validates connection manager settings.
 * @returns {boolean} Whether settings were changed
 */
function migrateConnectionManagerSettings() {
    const settings = extension_settings.connectionManager;
    let changed = false;

    if (!Array.isArray(settings.profiles)) {
        settings.profiles = [];
        changed = true;
    }

    if (!Array.isArray(settings.folders)) {
        settings.folders = [];
        changed = true;
    }

    const seenFolderIds = new Set();
    /** @type {ConnectionProfileFolder[]} */
    const normalizedFolders = [];

    for (const [index, folder] of settings.folders.entries()) {
        if (!folder || typeof folder !== 'object') {
            changed = true;
            continue;
        }

        const id = typeof folder.id === 'string' && folder.id ? folder.id : uuidv4();
        if (seenFolderIds.has(id)) {
            changed = true;
            continue;
        }

        const name = normalizeFolderName(folder.name);
        if (!name) {
            changed = true;
            continue;
        }

        const sortOrder = Number.isFinite(Number(folder.sortOrder)) ? Number(folder.sortOrder) : index;
        normalizedFolders.push({ id, name, sortOrder });
        seenFolderIds.add(id);

        if (id !== folder.id || name !== folder.name || sortOrder !== folder.sortOrder) {
            changed = true;
        }
    }

    if (normalizedFolders.length !== settings.folders.length) {
        changed = true;
    }
    settings.folders = normalizedFolders;

    const folderIds = new Set(normalizedFolders.map(folder => folder.id));
    for (const profile of settings.profiles) {
        if (!profile || typeof profile !== 'object') {
            continue;
        }

        const normalizedFolderId = normalizeFolderId(profile.folderId);
        if (normalizedFolderId && !folderIds.has(normalizedFolderId)) {
            console.warn(`Connection profile "${profile.name ?? profile.id}" referenced a missing folder. Moving it to root.`);
            profile.folderId = null;
            changed = true;
        } else if (profile.folderId !== normalizedFolderId) {
            profile.folderId = normalizedFolderId;
            changed = true;
        }

        const isFavorite = profile.fav === true || profile.fav === 'true';
        if (profile.fav !== isFavorite) {
            profile.fav = isFavorite;
            changed = true;
        }
    }

    if (settings.selectedProfile && !settings.profiles.some(profile => profile?.id === settings.selectedProfile)) {
        settings.selectedProfile = null;
        changed = true;
    }

    return changed;
}

/**
 * Finds the best match for the search value.
 * @param {string} value Search value
 * @returns {ConnectionProfile|null} Best match or null
 */
function findProfileByName(value) {
    // Try to find exact match
    const profile = extension_settings.connectionManager.profiles.find(p => p.name === value);

    if (profile) {
        return profile;
    }

    // Try to find fuzzy match
    const fuse = new Fuse(extension_settings.connectionManager.profiles, { keys: ['name'] });
    const results = fuse.search(value);

    if (results.length === 0) {
        return null;
    }

    const bestMatch = results[0];
    return bestMatch.item;
}

function getCustomEndpointProfileSecretId(mode) {
    if (
        mode !== 'cc' ||
        main_api !== 'openai' ||
        oai_settings.chat_completion_source !== chat_completion_sources.CUSTOM ||
        oai_settings.custom_provider_state?.active ||
        selected_custom_endpoint_preset?.name === 'None'
    ) {
        return '';
    }

    // SillyBunny: Custom endpoint profiles bind to their saved preset secret, not the active fallback key. An address that is typed over the one of
    // the endpoint profile has the active key.
    return getEndpointSecretId().trim();
}

function syncAppliedCustomEndpointProfileSecret(mode, secretId) {
    if (
        mode !== 'cc' ||
        main_api !== 'openai' ||
        oai_settings.chat_completion_source !== chat_completion_sources.CUSTOM
    ) {
        return;
    }

    // SillyBunny: Custom status/model fetches read the selected preset secret after profile apply.
    syncCustomEndpointPresetSelectionBySecretId(secretId);
}

// SillyBunny: excluded tuples must not leave a second copy of their credentials or YAML in compatibility fields.
function excludeCustomConnection(profile) {
    profile['custom-connection'] = { version: 1, excluded: true };
    for (const command of CUSTOM_CONNECTION_COMMANDS) {
        if (command !== 'api') delete profile[command];
    }
}

/**
 * Reads the connection profile from the commands.
 * @param {string} mode Mode of the connection profile
 * @param {ConnectionProfile} profile Connection profile
 * @param {boolean} [cleanUp] Whether to clean up the profile
 * @param {() => Promise<void>} [waitForKey] SillyBunny: how to wait for the key of the server. A read that saves nothing must not change it.
 */
async function readProfileFromCommands(mode, profile, cleanUp = false, waitForKey = waitForServerKey) {
    const commands = mode === 'cc' ? CC_COMMANDS : TC_COMMANDS;
    const opposingCommands = mode === 'cc' ? TC_COMMANDS : CC_COMMANDS;
    const excludeList = Array.isArray(profile.exclude) ? profile.exclude : [];
    const custom = mode === 'cc' && oai_settings.chat_completion_source === 'custom';
    // SillyBunny: a legacy profile can intentionally supply only a model or only a URL.
    const partial = profile.api === 'custom' && (!Object.hasOwn(profile, 'api-url') || !Object.hasOwn(profile, 'model'));
    const atomic = Object.hasOwn(profile, 'custom-connection') || custom && !partial && !CUSTOM_CONNECTION_COMMANDS.some(command => excludeList.includes(command));
    const dedicatedYaml = custom || oai_settings.chat_completion_source === chat_completion_sources.KOBOLDCPP;
    // A typed address starts the key change without a wait, so reading the active key before it ends records the key of the old server.
    if (mode === (main_api === 'openai' ? 'cc' : 'tc') && commands.includes('secret-id') && !excludeList.includes('secret-id')) await waitForKey();
    for (const command of commands) {
        try {
            if (excludeList.includes(command)) {
                continue;
            }

            // SillyBunny: recording both spellings would replay excluded fields and copy Manual headers into unrelated profiles.
            if ((command === 'additional-parameters' && dedicatedYaml)
                || (['custom-include-body', 'custom-exclude-body', 'custom-include-headers'].includes(command) && !dedicatedYaml)) {
                delete profile[command];
                continue;
            }

            // The provider selection only belongs to OpenRouter. Other profiles must not show or overwrite it.
            if (command === 'openrouter-providers' && oai_settings.chat_completion_source !== 'openrouter') {
                delete profile[command];
                continue;
            }

            const allowEmpty = ALLOW_EMPTY.includes(command);
            const args = getNamedArguments();
            if (command === 'secret-id') {
                const customEndpointSecretId = getCustomEndpointProfileSecretId(mode);
                if (customEndpointSecretId) {
                    profile[command] = customEndpointSecretId;
                    continue;
                }
            }

            const result = await SlashCommandParser.commands[command].callback(args, '');
            if (result || (allowEmpty && result === '')) {
                // The /prompt-post-processing getter reports "none" for an empty setting; store the real value.
                profile[command] = command === 'prompt-post-processing' && result === 'none' ? '' : result;
                continue;
            }

            if (cleanUp && CLEAR_ON_EMPTY_RESULT.includes(command)) {
                delete profile[command];
            }
        } catch (error) {
            console.error(`Failed to execute command: ${command}`, error);
        }
    }

    if (cleanUp) {
        for (const command of commands) {
            if (command.endsWith('-state') && profile[command] === 'false') {
                delete profile[command.replace('-state', '')];
            }
        }
        for (const command of opposingCommands) {
            if (commands.includes(command)) {
                continue;
            }

            delete profile[command];
        }
    }
    if (custom && atomic) {
        profile.api = 'custom';
        // SillyBunny: The excluded sentinel must also clear the endpoint projections.
        if (excludeList.includes('custom-connection')) excludeCustomConnection(profile);
        else {
            const snapshot = captureCurrentCustomConnection();
            profile['custom-connection'] = snapshot;
            profile['api-url'] = snapshot.settings.custom_url;
            profile.model = snapshot.settings.custom_model;
            profile['prompt-post-processing'] = snapshot.settings.custom_prompt_post_processing;
            if (snapshot.credential.mode === 'legacy-custom' || snapshot.credential.mode === 'reference' && snapshot.credential.key === 'api_key_custom') profile['secret-id'] = snapshot.credential.id;
            else delete profile['secret-id'];
        }
    } else if (!custom) delete profile['custom-connection'];

    enrichProfileSnapshot(profile);
}

function truncateSummary(value, maxLength = 260) {
    const text = String(value ?? '').trim();
    const chars = Array.from(text);
    return chars.length > maxLength ? `${chars.slice(0, maxLength - 3).join('')}...` : text;
}

function readInputDisplayValue(selector) {
    const element = document.querySelector(selector);

    if (element instanceof HTMLSelectElement) {
        const selectedText = Array.from(element.selectedOptions)
            .map(option => String(option.textContent ?? '').trim())
            .filter(Boolean)
            .join(', ');
        return selectedText || String(element.value ?? '').trim();
    }

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        return String(element.value ?? '').trim();
    }

    return '';
}

function getActiveAgentsSummary() {
    const agents = typeof globalThis.SillyBunnyAgents?.getEnabledAgents === 'function'
        ? globalThis.SillyBunnyAgents.getEnabledAgents()
        : [];

    if (!Array.isArray(agents) || agents.length === 0) {
        return NONE;
    }

    return truncateSummary(agents
        .map(agent => `${agent.name || agent.id} (order ${agent.injection?.order ?? 0})`)
        .join(', '));
}

function getSamplerSummary() {
    const context = getContext();
    const isChatCompletion = main_api === 'openai';
    const settings = isChatCompletion ? context.chatCompletionSettings : context.textCompletionSettings;

    if (!settings) {
        return NONE;
    }

    const temperature = isChatCompletion ? settings.temp_openai : settings.temp;
    const topP = isChatCompletion ? settings.top_p_openai : settings.top_p;
    const topK = isChatCompletion ? settings.top_k_openai : settings.top_k;

    return [
        `Temperature: ${temperature ?? NONE}`,
        `Top P: ${topP ?? NONE}`,
        `Top K: ${topK ?? NONE}`,
    ].join(', ');
}

function getWorldInfoActiveCount() {
    const values = $('#world_info').val();
    return Array.isArray(values) ? values.length : values ? 1 : 0;
}

function enrichProfileSnapshot(profile) {
    // SillyBunny: include fork-only connection summary fields so exported profile
    // snapshots still reflect the active shell state when reopened later.
    profile['active-agents'] = getActiveAgentsSummary();
    profile.samplers = getSamplerSummary();
    profile['instruct-template'] = readInputDisplayValue('#instruct_presets') || profile.instruct || NONE;
    profile['context-template'] = readInputDisplayValue('#context_presets') || profile.context || NONE;
    profile['system-prompt'] = readInputDisplayValue('#sysprompt_select') || profile.sysprompt || NONE;
    profile['world-info-active-count'] = String(getWorldInfoActiveCount());
}

/**
 * Creates a new connection profile.
 * @param {string} [forceName] Name of the connection profile
 * @returns {Promise<ConnectionProfile>} Created connection profile
 */
async function createConnectionProfile(forceName = null) {
    const mode = main_api === 'openai' ? 'cc' : 'tc';
    const id = uuidv4();
    /** @type {ConnectionProfile} */
    const profile = {
        id,
        mode,
        exclude: [],
        folderId: null,
        fav: false,
    };

    await readProfileFromCommands(mode, profile);

    // SillyBunny: one row per applied command, keyed by command id, so a checkbox's value is the id it excludes.
    const rows = getProfileCommandRows(profile);
    const template = $(await renderExtensionTemplateAsync(MODULE_NAME, 'profile', { rows }));
    template.find('input[name="exclude"]').on('input', function () {
        const keyName = String($(this).val());

        if (!Array.isArray(profile.exclude)) {
            profile.exclude = [];
        }

        const excludeState = !$(this).prop('checked');
        if (excludeState) {
            profile.exclude.push(keyName);
        } else {
            const index = profile.exclude.indexOf(keyName);
            index !== -1 && profile.exclude.splice(index, 1);
        }
    });
    const isNameTaken = (n) => extension_settings.connectionManager.profiles.some(p => p.name === n);
    const suggestedName = getUniqueName(collapseSpaces(`${profile.api ?? ''} ${profile.model ?? ''} - ${profile.preset ?? ''}`), isNameTaken);
    // SillyBunny: check rows and an adopted mainInput share the Dialog scrolling body.
    let name = forceName ?? await callGenericPopup(template, POPUP_TYPE.INPUT, suggestedName, profileDialogOptions(template[0]));
    // If it's cancelled, it will be false
    if (!name) {
        return null;
    }
    name = DOMPurify.sanitize(String(name));
    if (!name) {
        toastr.error(t`Name cannot be empty.`);
        return null;
    }

    if (isNameTaken(name) || name === NONE) {
        toastr.error(t`A profile with the same name already exists.`);
        return null;
    }

    if (Array.isArray(profile.exclude)) {
        for (const command of profile.exclude) {
            // SillyBunny: Removing the tuple alone would reactivate legacy connection fields.
            if (command === 'custom-connection') excludeCustomConnection(profile);
            else delete profile[command];
        }
    }

    profile.name = String(name);
    return profile;
}

/**
 * Deletes the selected connection profile.
 * @returns {Promise<{ deleted: boolean, clearedSelected: boolean }>}
 */
async function deleteConnectionProfile() {
    const selectedProfile = extension_settings.connectionManager.selectedProfile;
    if (!selectedProfile) {
        return { deleted: false, clearedSelected: false };
    }

    const index = extension_settings.connectionManager.profiles.findIndex(p => p.id === selectedProfile);
    if (index === -1) {
        return { deleted: false, clearedSelected: false };
    }

    const profile = extension_settings.connectionManager.profiles[index];
    const name = profile.name;
    // SillyBunny: names the response with a verb (confirmVerb).
    const confirm = await Popup.show.confirm(t`Are you sure you want to delete the selected profile?`, escapeHtml(name), confirmVerb(t`Delete`, { destructive: true }));

    if (!confirm) {
        return { deleted: false, clearedSelected: false };
    }

    // SillyBunny: look up the profile again after confirmation because the list or selection can change while the dialog is open.
    const currentIndex = extension_settings.connectionManager.profiles.findIndex(p => p.id === profile.id);
    if (currentIndex === -1) {
        return { deleted: false, clearedSelected: false };
    }
    const clearedSelected = extension_settings.connectionManager.selectedProfile === profile.id;
    extension_settings.connectionManager.profiles.splice(currentIndex, 1);
    if (clearedSelected) {
        extension_settings.connectionManager.selectedProfile = null;
    }
    await saveSettings();

    await eventSource.emit(event_types.CONNECTION_PROFILE_DELETED, profile);
    return { deleted: true, clearedSelected };
}

// SillyBunny: formatProfileCommandValue formats a profile's command value for the id-keyed rows.
/**
 * Formats one recorded command value of the connection profile for display.
 * @param {ConnectionProfile} profile Connection profile
 * @param {string} key Command id
 * @returns {string|undefined} Display value, or undefined when the command has no value to show
 */
function formatProfileCommandValue(profile, key) {
    if (!profile[key]) {
        return profile[key] === '' && ALLOW_EMPTY.includes(key) ? EMPTY : undefined;
    }

    // UUID is not very useful in the UI, so we replace it with a label (if available)
    if (key === 'secret-id') {
        const label = getSecretLabelById(profile[key]);
        if (label) {
            return label;
        }
    }

    if (key === 'regex-preset') {
        const label = extension_settings.regex_presets?.find(p => p.id === profile[key])?.name;
        if (label) {
            return label;
        }
    }

    return profile[key];
}

/**
 * Builds one row per command a switch to the profile applies, keyed by command id, in FANCY_NAMES order.
 * @param {ConnectionProfile} profile Connection profile
 * @returns {{ id: string, label: string, value: string }[]} Rows for the View and Create popups
 */
function getProfileCommandRows(profile) {
    // SillyBunny: rows follow the apply rules, so proxy shows None when it resets and service tier shows the tier it sends.
    const serviceTier = getProfileServiceTier(profile);
    const viewOrder = Object.keys(FANCY_NAMES);
    return getAppliedCommands(profile, { ccCommands: CC_COMMANDS, tcCommands: TC_COMMANDS, allowEmpty: ALLOW_EMPTY, serviceTierApplied: serviceTier !== undefined })
        .sort((a, b) => viewOrder.indexOf(a) - viewOrder.indexOf(b))
        .map(id => {
            let value = formatProfileCommandValue(profile, id);
            if (id === 'proxy' && !profile.proxy) {
                value = NONE;
            } else if (id === 'service-tier') {
                value = serviceTier === '' ? 'default' : serviceTier;
            } else if (id === 'custom-connection') {
                try {
                    const snapshot = getProfileCustomConnection(profile);
                    value = snapshot ? `${snapshot.provider?.label ?? t`Manual`} · ${snapshot.settings.custom_url} · ${snapshot.settings.custom_model}${snapshot.provider && !getCustomProvider(snapshot.provider.id) ? ` (${t`extension unavailable`})` : ''}` : t`Excluded: keep the current connection. Background requests require a complete override.`;
                } catch (error) {
                    value = error.message;
                }
            }
            return { id, label: FANCY_NAMES[id], value };
        });
}

/**
 * Applies the connection profile.
 * @param {ConnectionProfile} profile Connection profile
 * @param {function(): boolean} isCurrent Whether this selection still owns connection qualification
 * @param {function(): Promise<void>} qualifyConnection Qualify the committed connection within the selection queue
 * @returns {Promise<void>}
 */
async function applyConnectionProfile(profile, isCurrent, qualifyConnection) {
    if (!profile) {
        return;
    }

    const snapshot = getProfileCustomConnection(profile);
    if (profile.api && !CONNECT_API_MAP[profile.api]) throw new Error(`Unknown API: ${profile.api}`);
    const connectionFields = Object.values(settingsToUpdate).filter(([, , , connection]) => connection).map(([, field]) => field);
    const previous = { ...Object.fromEntries(connectionFields.map(field => [field, structuredClone(oai_settings[field])])), custom_provider_state: structuredClone(oai_settings.custom_provider_state) };
    const previousMainApi = main_api;
    // SillyBunny: a rollback restores the active key and the endpoint profile with the URL. The modules load on the first apply,
    // because the start-up module set does not grow without the maintainer.
    const [{ captureProfileConnection }, { holdProfileStatusChecks }, { followProfileCredentials }] = await Promise.all([
        import('./profile-connection-rollback.js'), import('./profile-status-checks.js'), import('./profile-server-credentials.js'),
    ]);
    const rollback = captureProfileConnection();
    const credentials = followProfileCredentials(); // SillyBunny: what the profile does not bring must not come from the previous server.
    const previousProviderId = previous.custom_provider_state?.active?.provider?.id ?? null;
    const previousApi = await SlashCommandParser.commands.api.callback(getNamedArguments(), '');
    if (!isCurrent()) throw new Error(PROFILE_APPLICATION_ABORTED);
    const preset = getPresetManager('openai')?.getCompletionPresetByName(profile.preset) ?? {};
    // SillyBunny: a profile from before Custom providers can name its endpoint profile instead of recording a URL.
    const { profile: legacyProfile, unbound } = resolveNamedCustomEndpointProfile(profile, custom_endpoint_presets);
    const changesLegacyRoot = legacyProfile['api-url'] !== undefined && legacyProfile['api-url'] !== oai_settings.custom_url || oai_settings.bind_preset_to_connection && CUSTOM_CONNECTION_FIELDS.some(field => field !== 'custom_model' && preset[field] !== undefined && preset[field] !== oai_settings[field]);
    const legacy = snapshot === undefined && (profile.api === 'custom' || !profile.api && oai_settings.chat_completion_source === 'custom' && changesLegacyRoot) ? resolveLegacyCustomConnection(oai_settings, legacyProfile, preset) : undefined;
    if (legacy && unbound) legacy.credential = { mode: 'unbound' };
    // SillyBunny: mixed-mode restores use only the legacy profile's included YAML, never the active provider's.
    if (legacy) {
        for (const field of ['custom_include_headers', 'custom_include_body', 'custom_exclude_body']) {
            const id = field.replaceAll('_', '-');
            if (!legacyProfile.exclude?.includes(id) && typeof legacyProfile[id] === 'string') legacy.settings[field] = legacyProfile[id];
        }
        credentials.replaceResolvedParameters(legacy, legacyProfile, preset);
    }
    const resolvedCustomConnection = snapshot ?? legacy;
    const compositional = snapshot === null;
    const transactional = snapshot !== undefined || legacy !== undefined;
    // Ordinary commands own their reconnects; cancel only a confirmed atomic replacement here.
    if (transactional && !compositional && $('.api_button.disabled').length) {
        cancelStatusCheck('Canceled because a Custom connection Profile is being applied');
        resultCheckStatus();
    }
    const release = transactional ? beginCustomConnectionTransition() : () => {};

    const mode = profile.mode;
    const commands = mode === 'cc' ? CC_COMMANDS : TC_COMMANDS;
    const spinner = new ConnectionManagerSpinner();
    spinner.start();

    const failedCommands = [];
    const willApplyModel = !transactional && mode === 'cc' && Boolean(String(profile.model ?? '').trim() && !profile.exclude?.includes('model'));
    let appliedModelCommand = false;
    let deferReleased = !willApplyModel;
    const releaseDefer = (applyFallbackCap) => {
        if (deferReleased) {
            return;
        }
        deferReleased = true;
        endDeferUnboundPresetContextCap({ applyFallbackCap });
    };
    const onProfileAbort = () => releaseDefer(false);
    if (willApplyModel) {
        // SillyBunny: defer unbound preset context clamping until /model sets the target model's cap, releasing immediately on abort so a superseding profile sees clean depth.
        beginDeferUnboundPresetContextCap();
        spinner.abortController.signal.addEventListener('abort', onProfileAbort, { once: true });
    }

    // SillyBunny: the keys come back first, inside a transition, so that no Chat Completion check pairs a restored key with the
    // profile's URL. When a key stays changed, the transition also covers the rest of the rollback, the URL of a source that would
    // send that key goes empty, the connection ends off, and the function returns false.
    const restorePrevious = async () => {
        const apiBefore = main_api;
        const sourceBefore = oai_settings.chat_completion_source;
        const switching = previousApi !== await SlashCommandParser.commands.api.callback(getNamedArguments(), '');
        // A transition blocks the cancel of the running check, whose follow-up requests would mix the two servers, so the hold comes first.
        checks?.hold();
        const releaseRollback = beginCustomConnectionTransition();
        let restored = false;
        try {
            restored = await rollback.restoreKeys();
            if (restored) releaseRollback();
            await SlashCommandParser.commands.api.callback(getNamedArguments(), previousApi);
            Object.assign(oai_settings, previous);
            if (previous.custom_provider_state === undefined) delete oai_settings.custom_provider_state;
            for (const [selector, field, checkbox, connection] of Object.values(settingsToUpdate)) {
                if (!connection) continue;
                if (checkbox) $(selector).prop('checked', oai_settings[field]);
                else $(selector).val(oai_settings[field]);
            }
            rollback.restoreEndpoint();
            refreshCustomConnection();
        } finally {
            releaseRollback();
        }
        checks?.release();
        if (!restored) {
            rollback.clearUnpinnedUrls();
            cancelStatusCheck('Canceled because a connection Profile could not restore its key');
            resultCheckStatus();
            if (main_api !== apiBefore) await eventSource.emit(event_types.MAIN_API_CHANGED, { apiId: main_api });
            if (oai_settings.chat_completion_source !== sourceBefore) await eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
            return false;
        }
        // The last status check described the profile's server, so check the restored one.
        if (!transactional && !switching && main_api === 'openai') void connectChatCompletion();
        else checks?.start();
        return true;
    };

    let failed = false;
    // SillyBunny: an ordinary apply checks its server once the server URL, the key and the request headers are all set.
    const checks = transactional ? null : holdProfileStatusChecks();
    try {
        if (resolvedCustomConnection) await SlashCommandParser.commands.api.callback(getNamedArguments(), 'custom');
        for (const command of commands) {
            if (spinner.isAborted()) {
                throw new Error(PROFILE_APPLICATION_ABORTED);
            }

            // SillyBunny: the server, its key and its headers are set by now, and /model picks from the model list that this check loads.
            if (command === 'model' && checks) {
                const dropping = credentials.dropKey(profile);
                if (dropping) {
                    rollback.noteKeyCommand('secret-id', dropping);
                    await untilProfileAbort(dropping, spinner.abortController.signal);
                }
                checks.connect();
                cancelDebounce(saveSettingsDebounced);
            }

            if (profile.exclude?.includes(command) && CUSTOM_CONNECTION_COMMANDS.includes(command)) continue;
            if ((snapshot !== undefined || resolvedCustomConnection) && CUSTOM_CONNECTION_COMMANDS.includes(command)) continue;
            // SillyBunny: the headers of another server would go to the live Custom server after the next switch to Custom.
            if (isForeignCustomParameter(profile, command)) continue;
            // Profiles saved before the fix may hold the getter's "none" instead of an empty value.
            let argument = command === 'prompt-post-processing' && profile[command] === 'none' ? '' : profile[command];
            if (command === 'service-tier') {
                const tier = getProfileServiceTier(profile);
                argument = tier === '' ? 'default' : tier;
            }
            const allowEmpty = ALLOW_EMPTY.includes(command);
            // SillyBunny: a profile without a proxy value means "no proxy". Reset the
            // proxy preset instead of skipping, otherwise the previous profile's proxy
            // stays active and leaks into requests made under this profile.
            if (command === 'proxy' && !argument && !profile.exclude?.includes(command)) {
                argument = 'None';
            }
            // SillyBunny: an old profile records no request headers, and the live ones can hold the token of the previous server.
            if (argument === undefined) argument = credentials.replaceParameter(profile, command, preset);
            if (!argument && !(allowEmpty && argument === '')) {
                continue;
            }
            if (command === 'model') {
                // SillyBunny: secret rotation and endpoint updates start async status checks that refresh key-scoped model lists.
                const statusCheckFinished = await waitForPendingStatusCheck({ timeoutMs: 5000, signal: spinner.abortController.signal });
                cancelDebounce(saveSettingsDebounced);
                if (spinner.isAborted()) {
                    throw new Error(PROFILE_APPLICATION_ABORTED);
                }
                if (!statusCheckFinished) {
                    console.warn('Connection Manager: the status check did not finish in time, so /model runs against the model list loaded so far.');
                }
            }
            try {
                const args = getNamedArguments({ ...(allowEmpty ? { force: 'true' } : {}), ...(transactional ? { connect: 'false', quiet: 'true' } : {}) });
                // Applying a regex preset reloads the chat. A chat change handler that selects a profile would wait for this one forever.
                if (command === 'regex-preset') args.await = 'false';
                if (command === 'api-url' || command === 'secret-id') checks?.replaceCheck(); // SillyBunny: a new server or key needs a new check.
                const commandPromise = SlashCommandParser.commands[command].callback(args, argument);
                if (command === 'secret-id' || command === 'custom-endpoint-profile') rollback.noteKeyCommand(command, commandPromise); // SillyBunny: a rollback waits for this command and restores its key.
                // SillyBunny: profile application triggers UI handlers that queue partial settings saves.
                // Keep persistence centralized in the explicit save after the full profile is applied.
                cancelDebounce(saveSettingsDebounced);
                try {
                    const result = await untilProfileAbort(commandPromise, spinner.abortController.signal);
                    credentials.noteResult(command, result); // SillyBunny: tells whether the profile brought a key or an endpoint profile.

                    if (command === 'secret-id') {
                        syncAppliedCustomEndpointProfileSecret(mode, result || argument);
                    }
                    if (command === 'model' && result) {
                        appliedModelCommand = true;
                    }

                    // Validate critical commands succeeded
                    if (['api', 'model', 'preset'].includes(command)) {
                        if (!result && argument && !allowEmpty) {
                            console.warn(`Profile application: ${command} returned empty result for argument "${argument}"`);
                            failedCommands.push({ command, argument, reason: 'empty result' });
                        }
                    }
                } finally {
                    cancelDebounce(saveSettingsDebounced);
                }
            } catch (error) {
                if (spinner.isAborted()) {
                    throw new Error(PROFILE_APPLICATION_ABORTED);
                }

                throw new StatedError(`Could not apply profile setting ${command}.`, { cause: error });
            }

            if (spinner.isAborted()) {
                throw new Error(PROFILE_APPLICATION_ABORTED);
            }
        }

        if (resolvedCustomConnection) {
            await SlashCommandParser.commands.api.callback(getNamedArguments(), 'custom');
            // Save the actual outgoing tuple, never a preset's temporary connection fields.
            Object.assign(oai_settings, Object.fromEntries(CUSTOM_CONNECTION_FIELDS.map(field => [field, previous[field]])));
            oai_settings.custom_provider_state = structuredClone(previous.custom_provider_state);
            restoreCustomConnection(resolvedCustomConnection);
            // SillyBunny: the endpoint label follows Manual snapshots without replaying endpoint setters over their tuple.
            if (!resolvedCustomConnection.provider) syncCustomEndpointPresetSelectionForSnapshot(profile['custom-endpoint-profile'], resolvedCustomConnection);
        } else if (compositional) {
            await restorePrevious();
        }
        if (mode === 'cc') {
            maybeApplyModelSamplingProfile();
            cancelDebounce(saveSettingsDebounced);
        }

        // Show user-visible errors if any commands failed
        if (failedCommands.length > 0) {
            const commandList = failedCommands
                .map(f => `${FANCY_NAMES[f.command] || f.command}: ${f.reason}`)
                .join(', ');
            toastr.warning(
                t`Some profile settings could not be applied: ${commandList}`,
                t`Profile application incomplete`, // SillyBunny: capitalisation by DESIGN.md
                { timeOut: 8000 },
            );
        }
    } catch (error) {
        failed = true;
        // SillyBunny: enqueueApply() reports no error of a superseded apply, so a key that its rollback could not restore is reported here.
        if (!await restorePrevious() && isProfileApplicationAbort(error)) toastr.error('Could not apply profile setting secret-id.', t`Could not load connection profile`);
        throw error;
    } finally {
        if (willApplyModel) {
            spinner.abortController.signal.removeEventListener('abort', onProfileAbort);
            releaseDefer(!spinner.isAborted() && !appliedModelCommand);
        }
        spinner.stop();
        release();
        if (checks?.release() || failed && transactional) resultCheckStatus();
    }

    if (transactional && !compositional) {
        commitCustomConnection(previousProviderId);
        if (previousMainApi !== main_api) await eventSource.emit(event_types.MAIN_API_CHANGED, { apiId: main_api });
        if (previous.chat_completion_source !== oai_settings.chat_completion_source) await eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
        // A newer selection may have arrived while commands or final events were awaited.
        if (isCurrent()) await qualifyConnection();
    }
    credentials.notify(profile); // SillyBunny: a server that needs a key or headers fails without them, so the user is told.
}

/**
 * Updates the selected connection profile.
 * @param {ConnectionProfile} profile Connection profile
 * @param {() => Promise<void>} [waitForKey] SillyBunny: see `readProfileFromCommands()`
 * @returns {Promise<void>}
 */
async function updateConnectionProfile(profile, waitForKey) {
    profile.mode = main_api === 'openai' ? 'cc' : 'tc';
    await readProfileFromCommands(profile.mode, profile, true, waitForKey);
}

/**
 * Renders the connection profile details.
 * @param {HTMLSelectElement} profiles Select element containing connection profiles
 */
function renderConnectionProfiles(profiles) {
    profiles.innerHTML = '';
    const selectedProfileId = extension_settings.connectionManager.selectedProfile;
    const noneOption = document.createElement('option');

    noneOption.value = '';
    noneOption.textContent = NONE;
    noneOption.selected = !selectedProfileId;
    profiles.appendChild(noneOption);

    /**
     * Creates an option element for a profile.
     * @param {ConnectionProfile} profile Connection profile
     * @param {boolean} [allowSelected] Whether this option can become the visible selected option
     * @returns {HTMLOptionElement} Profile option
     */
    function createProfileOption(profile, allowSelected = true) {
        const option = document.createElement('option');
        option.value = profile.id;
        option.textContent = `${profile.fav ? '★ ' : ''}${profile.name}`;
        option.selected = allowSelected && profile.id === selectedProfileId;
        option.dataset.folderId = profile.folderId ?? '';
        option.dataset.favorite = String(Boolean(profile.fav));
        return option;
    }

    const sortedProfiles = getSortedProfiles();
    const favoriteProfiles = sortedProfiles.filter(profile => profile.fav);

    if (favoriteProfiles.length > 0) {
        const favoritesGroup = document.createElement('optgroup');
        favoritesGroup.label = '★ Favorites';
        for (const profile of favoriteProfiles) {
            favoritesGroup.appendChild(createProfileOption(profile, false));
        }
        profiles.appendChild(favoritesGroup);
    }

    const rootProfiles = sortedProfiles.filter(profile => !profile.folderId);
    for (const profile of rootProfiles) {
        profiles.appendChild(createProfileOption(profile));
    }

    for (const folder of getSortedFolders()) {
        const folderProfiles = sortedProfiles.filter(profile => profile.folderId === folder.id);
        if (folderProfiles.length === 0) {
            continue;
        }

        const optgroup = document.createElement('optgroup');
        optgroup.label = `📁 ${folder.name}`;
        for (const profile of folderProfiles) {
            optgroup.appendChild(createProfileOption(profile));
        }

        profiles.appendChild(optgroup);
    }
}

/**
 * Renders the content of the details element.
 * @param {HTMLElement} detailsContent Content element of the details
 */
/**
 * Builds the profile's details as the body of the details modal.
 *
 * The same summary the inline card used, without the card: the modal supplies the frame, the
 * heading, and the scroll region, so the markup here is only the list of settings and the omitted
 * ones. Nothing is cached, because a profile can be edited while the modal is up and the summary is
 * cheap to build.
 *
 * @param {object} profile
 * @returns {Promise<string>} sanitized HTML
 */
async function buildProfileDetailsContent(profile) {
    // SillyBunny: applied commands keyed by id, then the snapshot fields under their own heading. A template
    // snapshot is shown only for TC profiles (a profile without a mode is TC) that do not apply the template themselves.
    const applied = getProfileCommandRows(profile);
    const appliedIds = new Set(applied.map(row => row.id));
    const pairedCommands = { 'instruct-template': 'instruct', 'context-template': 'context', 'system-prompt': 'sysprompt' };
    const snapshot = Object.keys(PROFILE_SNAPSHOT_NAMES)
        .filter(id => profile[id] !== undefined && profile[id] !== null && profile[id] !== '')
        .filter(id => !pairedCommands[id] || (profile.mode !== 'cc' && !appliedIds.has(pairedCommands[id])))
        .map(id => ({ id, label: PROFILE_SNAPSHOT_NAMES[id], value: profile[id] }));
    const templateParams = { applied, snapshot, snapshotHeading: PROFILE_SWITCH_COPY.snapshotHeading };
    if (Array.isArray(profile.exclude) && profile.exclude.length > 0) {
        templateParams.omitted = profile.exclude.map(e => FANCY_NAMES[e] ?? PROFILE_SNAPSHOT_NAMES[e] ?? e).join(', ');
    }
    return renderExtensionTemplateAsync(MODULE_NAME, 'view', templateParams);
}

async function renderDetailsContent(detailsContent) {
    refreshProfileSetsLine(); // SillyBunny: keep the "Also sets" card line in step with the selected profile.
    detailsContent.innerHTML = '';
    if (detailsContent.classList.contains('hidden')) {
        return;
    }
    const selectedProfile = extension_settings.connectionManager.selectedProfile;
    const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
    if (profile) {
        detailsContent.innerHTML = await buildProfileDetailsContent(profile);
    } else {
        detailsContent.textContent = t`No profile selected`;
    }
}

/**
 * Callback for the /profile-genstream command
 * Generates text using Connection Manager with streaming display support.
 * @param {object} args Named arguments
 * @param {string} value Unnamed argument (the prompt)
 * @returns {Promise<string>} The generated text, optionally with formatted reasoning
 */
async function generateStreamCallback(args, value) {
    if (!value) {
        console.warn('WARN: No argument provided for /profile-genstream command');
        return '';
    }

    // Check if Connection Manager is available
    const context = getContext();
    if (context.extensionSettings.disabledExtensions.includes('connection-manager')) {
        toastr.error(t`Connection Manager is required for /profile-genstream. Use /gen or /genraw instead.`);
        return '';
    }

    const profileIdOrName = args?.profile;
    const includeReasoning = isTrueBoolean(args?.reasoning);
    const systemPrompt = typeof args?.system == 'string' ? args.system : '';
    const maxTokens = Number(args?.length ?? 2048) || 2048;
    const lock = isTrueBoolean(args?.lock);
    const generatingLabel = typeof args?.generating === 'string' ? args.generating : 'Generating...';
    const completedLabel = typeof args?.completed === 'string' ? args.completed : 'Generated';
    const enableStop = !isFalseBoolean(args?.stop);
    const onStopClosure = args?.onStop instanceof SlashCommandClosure ? args.onStop : null;
    const onCompleteClosure = args?.onComplete instanceof SlashCommandClosure ? args.onComplete : null;

    // Parse delay: 'infinite' or negative = null (stay open), number = delay in ms
    let completeDelay = 3000; // Default 3 seconds
    if (args?.delay !== undefined) {
        if (typeof args.delay === 'string' && args.delay.toLowerCase() === 'infinite') {
            completeDelay = null; // Stay until user closes
        } else {
            const parsed = Number(args.delay);
            if (!isNaN(parsed) && parsed >= 0) {
                completeDelay = parsed;
            } else if (!isNaN(parsed) && parsed < 0) {
                completeDelay = null; // Negative = infinite
            }
        }
    }

    // Create abort controller for stop functionality (when stop is enabled)
    const abortController = enableStop ? new AbortController() : null;

    // Compose the stop handler: abort the request + optionally invoke user closure
    const onStopHandler = enableStop ? async () => {
        abortController.abort();
        if (onStopClosure) {
            try {
                const localClosure = onStopClosure.getCopy();
                localClosure.onProgress = () => { };
                await localClosure.execute();
            } catch (e) {
                console.error('[GenStream] Error executing onStop closure', e);
            }
        }
    } : null;

    try {
        if (lock) {
            deactivateSendButtons();
        }

        // Determine which profile to use
        // Use the currently selected profile if no profile specified
        let effectiveProfileId = context.extensionSettings.connectionManager.selectedProfile;

        const profiles = context.extensionSettings.connectionManager.profiles;

        if (profileIdOrName) {
            // Use try to find profile by id first, then fuse search
            const profile = profiles.find(p => p.id === profileIdOrName);
            if (profile) {
                effectiveProfileId = profile.id;
            } else {
                const keys = [
                    { name: 'name', weight: 10 },
                ];
                const fuseResults = performFuzzySearch('profile', profiles, keys, profileIdOrName);
                if (fuseResults.length > 0) {
                    effectiveProfileId = fuseResults[0].item.id;
                } else {
                    toastr.warning(t`Connection profile not found: ${profileIdOrName}`);
                    return '';
                }
            }
        }

        if (!effectiveProfileId) {
            toastr.error(t`No connection profile specified or selected. Use profile= argument or select a profile in Connection Manager.`);
            return '';
        }

        // Create streaming display
        const display = new StreamingDisplay();
        // SillyBunny: a failed stream shows it a second time, for the retry.
        const showDisplay = () => display.show({
            label: generatingLabel,
            icon: ConnectionManagerRequestService.getProfileIcon(effectiveProfileId),
            onStop: onStopHandler,
        });
        showDisplay();

        const messages = [
            ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
            { role: 'user', content: value },
        ];

        let finalText = '';
        let finalReasoning = '';

        /** Gets the final (if requested, formatted) text to return for this command @returns {string} */
        function buildResultText() {
            // Format output with reasoning if requested
            if (includeReasoning && finalReasoning) {
                const { formatted } = formatReasoning(finalReasoning, finalText);
                return formatted;
            }

            return finalText;
        }

        try {
            // Attempt streaming first
            const streamResponse = await ConnectionManagerRequestService.sendRequest(
                effectiveProfileId,
                messages,
                maxTokens,
                { extractData: true, includePreset: true, stream: true, signal: abortController?.signal ?? undefined },
            );

            if (typeof streamResponse === 'function') {
                const generator = streamResponse();
                for await (const chunk of generator) {
                    finalText = chunk.text;
                    finalReasoning = chunk.state?.reasoning || '';
                    display.updateReasoning(finalReasoning);
                    display.updateContent(finalText);
                }
            } else {
                // Non-streaming fallback within the try block
                const extracted = streamResponse;
                finalText = extracted?.content || '';
                finalReasoning = extracted?.reasoning || '';
                if (finalReasoning) {
                    display.updateReasoning(finalReasoning);
                }
                display.updateContent(finalText);
            }
        } catch (error) {
            // If the user clicked stop, don't retry — show stopped state and return empty
            if (abortController?.signal?.aborted) {
                display.markStopped({ label: `${generatingLabel} [Stopped]`, delay: completeDelay }); // SillyBunny: it leaves as it does after success.
                return buildResultText();
            }

            console.warn('[Slash Commands] Streaming failed, falling back to non-streaming:', error);
            showDisplay(); // SillyBunny: an empty display with its Stop, because the retry can take as long as the first request.

            // Retry with non-streaming
            // SillyBunny: forward the abort signal to the non-streaming fallback, so an abort ends it as it ends the streaming request.
            let response;
            try {
                response = await ConnectionManagerRequestService.sendRequest(
                    effectiveProfileId,
                    messages,
                    maxTokens,
                    { extractData: true, includePreset: true, stream: false, signal: abortController?.signal ?? undefined },
                );
            } catch (fallbackError) {
                if (abortController?.signal?.aborted) {
                    display.markStopped({ label: `${generatingLabel} [Stopped]`, delay: completeDelay }); // SillyBunny: it leaves as it does after success.
                    return buildResultText();
                }
                display.hide({ instant: true });
                throw fallbackError;
            }

            const extracted = /** @type {import('../../custom-request.js').ExtractedData} */ (response);
            finalText = extracted?.content || '';
            finalReasoning = extracted?.reasoning || '';

            if (finalReasoning) {
                display.updateReasoning(finalReasoning);
            }
            display.updateContent(finalText);
        }

        // Mark as complete with delay (null = stay open until user closes)
        display.complete({ label: completedLabel, delay: completeDelay });

        // Invoke onComplete closure if provided
        if (onCompleteClosure) {
            try {
                const localClosure = onCompleteClosure.getCopy();
                localClosure.onProgress = () => { };
                await localClosure.execute();
            } catch (e) {
                console.error('[GenStream] Error executing onComplete closure', e);
            }
        }

        if (!finalText) {
            toastr.warning(t`Generation returned empty result`);
            return '';
        }

        return buildResultText();
    } catch (err) {
        console.error('Error on /genstream generation', err);
        toastr.error(err.message, t`API Error`, { preventDuplicates: true });
        return '';
    } finally {
        if (lock) {
            activateSendButtons();
        }
    }
}

export async function init() {
    extension_settings.connectionManager = extension_settings.connectionManager || structuredClone(DEFAULT_SETTINGS);

    let settingsChanged = false;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (extension_settings.connectionManager[key] === undefined) {
            extension_settings.connectionManager[key] = structuredClone(DEFAULT_SETTINGS[key]);
            settingsChanged = true;
        }
    }
    settingsChanged = migrateConnectionManagerSettings() || settingsChanged;
    if (settingsChanged) {
        await saveSettings();
    }

    const container = document.getElementById('rm_api_block');
    const settings = await renderExtensionTemplateAsync(MODULE_NAME, 'settings');
    container.insertAdjacentHTML('afterbegin', settings);

    /** @type {HTMLSelectElement} */
    // @ts-ignore
    const profiles = document.getElementById('connection_profiles');
    const detailsContent = document.getElementById('connection_profile_details_content');
    renderConnectionProfiles(profiles);

    /**
     * Applies a real disabled state to an action icon.
     * @param {HTMLElement | null} button
     * @param {boolean} disabled
     */
    function setActionButtonDisabled(button, disabled) {
        if (!button) {
            return;
        }

        button.classList.toggle('disabled', disabled);
        button.toggleAttribute('disabled', disabled);
        button.setAttribute('aria-disabled', String(disabled));
    }

    /**
     * Checks whether an action icon is disabled.
     * @param {HTMLElement | null} button
     * @returns {boolean}
     */
    function isActionButtonDisabled(button) {
        return !button
            || button.classList.contains('disabled')
            || button.hasAttribute('disabled')
            || button.getAttribute('aria-disabled') === 'true';
    }

    function toggleProfileSpecificButtons() {
        const profileId = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === profileId);
        const profileSpecificButtons = [
            'view_connection_profile',
            'update_connection_profile',
            'edit_connection_profile',
            'toggle_profile_favorite',
            'reload_connection_profile',
            'delete_connection_profile',
        ];
        profileSpecificButtons.forEach(id => setActionButtonDisabled(document.getElementById(id), !profileId));
        updateFavoriteButtonState(Boolean(profile?.fav));
    }
    toggleProfileSpecificButtons();
    initProfileChangeNotice({ ccCommands: CC_COMMANDS, tcCommands: TC_COMMANDS, allowEmpty: ALLOW_EMPTY, fancyNames: FANCY_NAMES }); // SillyBunny: first paint of the "Also sets" card line.
    // SillyBunny: lends Update's own read (on a clone, so nothing is saved), the same read in a given mode, the apply state, the
    // live backend with the map from a profile's api to its backend, the Update action itself, and kept-value application (`applyValues`).
    let qualifyingProfile = false;
    registerProfileDirtySource({
        readNext: async (profile, { settleKey = false } = {}) => {
            const next = structuredClone(profile);
            await updateConnectionProfile(next, settleKey ? waitForServerKey : waitForKeyChange);
            return next;
        },
        // Update reads in the live mode. The profile's own mode shows its settings that do not depend on the live API while another Backend Type is live.
        readNextInMode: async (profile, mode) => {
            const next = structuredClone(profile);
            await readProfileFromCommands(mode, next, true, waitForKeyChange);
            return next;
        },
        isApplying: () => qualifyingProfile || ConnectionManagerSpinner.abortControllers.length > 0,
        getApplySequence: () => profileApplySequence,
        getMainApi: () => main_api,
        resolveMainApi: api => CONNECT_API_MAP[api]?.selected,
        saveSelected: updateSelectedProfile,
        // Applies profile objects that hold kept values. A new apply counts as one for Undo and Restore; inside a switch it shares the switch's sequence.
        applyValues: async (values, { newApply }) => {
            const restore = async sequence => {
                const current = () => sequence === profileApplySequence;
                for (const value of values) {
                    await applyConnectionProfile(value, current, qualifyConnection);
                    if (!current()) return false;
                }
                if (newApply) await saveSettings();
                return current();
            };
            return newApply ? enqueueApply(restore) : restore(profileApplySequence);
        },
        tables: { ccCommands: CC_COMMANDS, tcCommands: TC_COMMANDS, allowEmpty: ALLOW_EMPTY, resolveServiceTier: getProfileServiceTier },
    });
    watchKeptValues(); // SillyBunny: shows the Restore notification when a script's switch leaves unsaved values behind.

    /**
     * Refreshes profile organization controls after folder/favorite changes.
     * @returns {Promise<void>}
     */
    async function refreshProfileOrganizationUi() {
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
        toggleProfileSpecificButtons();
    }

    /**
     * Emits profile update events for changed profiles.
     * @param {Array<{oldProfile: ConnectionProfile, profile: ConnectionProfile}>} profilePairs Changed profiles
     * @returns {Promise<void>}
     */
    async function emitProfileUpdatePairs(profilePairs) {
        for (const { oldProfile, profile } of profilePairs) {
            await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
        }
    }

    /**
     * Opens the profile folder manager popup.
     * @returns {Promise<void>}
     */
    async function showProfileFolderManager() {
        /** @type {Popup|null} */
        let popup = null;

        async function refreshFolderManagerContent() {
            if (!popup) {
                return;
            }

            const content = await buildFolderManagerContent();
            // SillyBunny: release adopted row IDs before replacing immediate-apply content.
            releaseProfileDialog(popup.content);
            popup.content.innerHTML = '';
            $(popup.content).append(content);
        }

        async function buildFolderManagerContent() {
            const template = $(await renderExtensionTemplateAsync(MODULE_NAME, 'folder-manager', getFolderManagerTemplateData()));

            template.find('#add_new_folder').on('click', async () => {
                const nameInput = template.find('#new_profile_folder_name');
                const folder = createFolder(nameInput.val());
                if (!folder) {
                    return;
                }

                await saveSettings();
                await refreshProfileOrganizationUi();
                await refreshFolderManagerContent();
                toastr.success(t`Profile folder created`); // SillyBunny: no trailing period, by DESIGN.md
            });
            template.find('#new_profile_folder_name').on('keydown', function (event) {
                if (event.key !== 'Enter') {
                    return;
                }

                event.preventDefault();
                template.find('#add_new_folder').trigger('click');
            });

            template.find('.folder-name-input').on('change', async function () {
                const input = $(this);
                const originalName = String(input.data('originalName') ?? '');
                const folderId = String(input.closest('.folder-item').data('folderId') ?? '');
                const newName = normalizeFolderName(input.val());

                if (newName === originalName) {
                    input.val(originalName);
                    return;
                }

                const folder = renameFolder(folderId, newName);
                if (!folder) {
                    input.val(originalName);
                    return;
                }

                await saveSettings();
                await refreshProfileOrganizationUi();
                await refreshFolderManagerContent();
                toastr.success(t`Profile folder renamed`); // SillyBunny: no trailing period, by DESIGN.md
            });

            template.find('.folder-delete-btn').on('click', async function () {
                const folderId = String($(this).closest('.folder-item').data('folderId') ?? '');
                const folder = getConnectionProfileFolders().find(x => x.id === folderId);
                if (!folder) {
                    toastr.error(t`Folder not found`); // SillyBunny: no trailing period, by DESIGN.md
                    return;
                }

                const profileCount = getFolderProfileCount(folderId);
                const confirm = await Popup.show.confirm(
                    t`Delete profile folder?`,
                    profileCount > 0
                        ? t`Deleting "${folder.name}" will move ${profileCount} profile(s) to the root level.`
                        : folder.name,
                    {
                        // SillyBunny: final destructive confirmations focus Cancel and mark the irreversible action, with a verb (confirmVerb).
                        ...confirmVerb(t`Delete`, { destructive: true }),
                    },
                );
                if (!confirm) {
                    return;
                }

                const result = deleteFolder(folderId);
                if (!result) {
                    return;
                }

                await saveSettings();
                await emitProfileUpdatePairs(result.affectedProfiles);
                await refreshProfileOrganizationUi();
                await refreshFolderManagerContent();
                toastr.success(t`Profile folder deleted`); // SillyBunny: no trailing period, by DESIGN.md
            });

            // SillyBunny: retain folder-item ancestry and every live input/action handler.
            adaptProfileFolders(template[0]);
            return template;
        }

        const content = await buildFolderManagerContent();
        popup = new Popup(content, POPUP_TYPE.TEXT, '', {
            okButton: t`Close`,
            cancelButton: false,
            wide: true,
            allowVerticalScrolling: true,
            // SillyBunny: immediate apply uses header Close; keep the title on content refresh.
            tier: 'dialog',
            title: t`Manage Profile Folders`,
            onClose: () => releaseProfileDialog(popup.content),
        });
        await popup.show();
    }

    const manageFoldersButton = document.getElementById('manage_profile_folders');
    manageFoldersButton?.addEventListener('click', showProfileFolderManager);

    const favoriteButton = document.getElementById('toggle_profile_favorite');
    favoriteButton?.addEventListener('click', async () => {
        if (isActionButtonDisabled(favoriteButton)) {
            return;
        }

        const profileId = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === profileId);
        if (!profile) {
            toastr.warning(t`No profile selected.`);
            return;
        }

        const oldProfile = structuredClone(profile);
        const updatedProfile = toggleProfileFavorite(profile.id);
        if (!updatedProfile) {
            return;
        }

        await saveSettings();
        await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, updatedProfile);
        await refreshProfileOrganizationUi();
    });

    // Serialize command side effects, while suppressing obsolete selection success.
    let selectionQueue = Promise.resolve();
    async function qualifyConnection() {
        qualifyingProfile = true;
        try {
            await connectChatCompletion();
        } finally {
            qualifyingProfile = false;
        }
    }
    // SillyBunny: Reload and standalone Undo own a queue slot. A scripted return restores inside its switch.
    function enqueueApply(run) {
        const sequence = ++profileApplySequence;
        ConnectionManagerSpinner.abort();
        if (qualifyingProfile) {
            cancelStatusCheck('Canceled because another connection Profile was selected');
            resultCheckStatus();
        }
        const operation = selectionQueue.then(async () => {
            if (sequence !== profileApplySequence) return false;
            try {
                return await run(sequence);
            } catch (error) {
                if (sequence !== profileApplySequence || isProfileApplicationAbort(error)) return false;
                throw error;
            }
        });
        selectionQueue = operation.catch(() => {});
        return operation;
    }

    /**
     * Applies a profile through the selection queue, or none for an empty id.
     * @param {string} profileId Profile to apply
     * @param {{ reload?: boolean, kept?: any }} [options] A Reload, with the unsaved values it read before it was queued
     * @returns {Promise<boolean>} Whether this selection settled; false when a newer one or an out-of-band selection change won
     */
    function selectProfile(profileId, { reload = false, kept = null } = {}) {
        // SillyBunny: the origin and the selection are read before the queue, because a scripted mark is consumed by this call
        // and a create, delete or newer switch can change the selection while this one waits.
        const start = reload ? { origin: 'user', notify: true, previousProfileId: profileId } : takeProfileSwitchStart();
        const selectedBefore = extension_settings.connectionManager.selectedProfile ?? null;
        const before = profileApplySequence;
        const selectionHeld = () => (extension_settings.connectionManager.selectedProfile ?? null) === selectedBefore;
        return enqueueApply(async sequence => {
            const current = () => sequence === profileApplySequence;
            const profile = profileId ? extension_settings.connectionManager.profiles.find(p => p.id === profileId) : null;
            if (profileId && !profile) throw new Error('Connection profile no longer exists.');
            if (start.origin === 'scripted') await keepValuesOnScriptedLeave(start.previousProfileId, profileId, before);
            if (!current() || !selectionHeld()) return false;
            if (!reload && start.origin !== 'scripted') noteUserSwitch();
            const report = profile && beginProfileSwitchReport({ profile, applySequence: sequence, ...start });
            try {
                if (profile) await applyConnectionProfile(profile, current, qualifyConnection);
            } catch (error) {
                if (report) abandonProfileSwitchReport(report);
                throw error;
            }
            if (!current() || !selectionHeld()) return false;
            if (reload) commitProfileReload();
            extension_settings.connectionManager.selectedProfile = profileId;
            profiles.value = profileId;
            if (profile && start.origin === 'scripted' && !await restoreKeptValuesOnReturn(profile, sequence, start.previousProfileId)) return false;
            await renderDetailsContent(detailsContent);
            if (!current()) return false;
            toggleProfileSpecificButtons();
            await saveSettings();
            if (!current()) return false;
            await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, profile?.name ?? NONE);
            if (!current()) return false;
            if (reload && !offerProfileReloadUndo(profile, kept)) toastr.success(t`Connection profile reloaded`, '', { timeOut: 1500 });
            if (report) void finishProfileSwitchReport(report, current);
            return true;
        });
    }
    function selectionError(error) {
        profiles.value = extension_settings.connectionManager.selectedProfile ?? '';
        reportFailure(t`Could not load connection profile`, error); // SillyBunny: says what the user can do in place of the browser's words.
    }
    /** SillyBunny: New and Update save the profile, so their failure is not one of a load. */
    function saveError(error) {
        reportFailure(t`Your connection profile could not be saved`, error);
    }
    profiles.addEventListener('change', () => { void selectProfile(profiles.value).catch(selectionError); });

    const reloadButton = document.getElementById('reload_connection_profile');
    reloadButton.addEventListener('click', async () => {
        // SillyBunny: Disabled controls can still receive scripted clicks.
        if (isActionButtonDisabled(reloadButton)) {
            return;
        }

        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        if (!profile) {
            console.debug('No profile selected');
            return;
        }
        // SillyBunny: Reload reads the unsaved values for its Undo before it is queued, as the queue counts a new sequence and the
        // read must see the carried edits of the sequence before it. A switch or apply that starts during the read ends this Reload.
        const sequence = profileApplySequence;
        const kept = await prepareProfileReload(sequence);
        if (sequence !== profileApplySequence || extension_settings.connectionManager.selectedProfile !== profile.id) {
            return;
        }
        await selectProfile(profile.id, { reload: true, kept }).catch(selectionError);
    });

    const createButton = document.getElementById('create_connection_profile');
    createButton.addEventListener('click', async () => {
        let isSaved = false;
        try {
            const profile = await createConnectionProfile();
            if (!profile) return;
            extension_settings.connectionManager.profiles.push(profile);
            extension_settings.connectionManager.selectedProfile = profile.id;
            noteUserSwitch(); // SillyBunny: creating a profile via UI selects it as a user switch.
            await saveSettings();
            isSaved = true;
            renderConnectionProfiles(profiles);
            await renderDetailsContent(detailsContent);
            toggleProfileSpecificButtons();
            await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
            await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, profile.name);
        } catch (error) {
            // SillyBunny: what fails after the save is no failure of it.
            if (isSaved) console.error('[Connection Manager] The new profile is saved, and could not be shown:', error);
            else saveError(error);
        }
    });

    // SillyBunny: the Update action is a named function, so the Update button and the switch guard's Save run the same code.
    let isUpdatingSelectedProfile = false;
    async function updateSelectedProfile() {
        if (isUpdatingSelectedProfile) {
            return false;
        }
        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        if (!profile) {
            console.debug('No profile selected');
            return false;
        }
        isUpdatingSelectedProfile = true;
        const oldProfile = structuredClone(profile);
        let saved = false;
        try {
            await updateConnectionProfile(profile);
            await renderDetailsContent(detailsContent);
            await saveSettings();
            saved = true;
            await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
            await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, profile.name);
            // SillyBunny: Undo in the Update toast. It takes the default toast timing, because a fixed timeOut would hide it too soon to press.
            offerProfileUpdateUndo({ profile, before: oldProfile, onRestored: () => renderDetailsContent(detailsContent) });
            return true;
        } catch (error) {
            if (saved) {
                console.error('[Connection Manager] The profile is saved, and could not be shown:', error);
                return true;
            }
            restoreProfileRecord(profile, oldProfile);
            await renderDetailsContent(detailsContent).catch(() => {});
            throw error;
        } finally {
            isUpdatingSelectedProfile = false;
        }
    }

    const updateButton = document.getElementById('update_connection_profile');
    updateButton.addEventListener('click', async () => {
        if (isActionButtonDisabled(updateButton)) {
            return;
        }

        await updateSelectedProfile().catch(saveError);
    });

    // SillyBunny: the Manage window deletes and moves profiles outside this extension's own controls and announces it here, so the drop-down, the details and the buttons redraw, and LOADED(NONE) goes out only when the active profile was cleared.
    document.addEventListener('sb:connection-profiles-changed', async event => {
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
        toggleProfileSpecificButtons();
        if (event.detail?.clearedSelected) {
            await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, NONE);
        }
    });

    const deleteButton = document.getElementById('delete_connection_profile');
    deleteButton.addEventListener('click', async () => {
        if (isActionButtonDisabled(deleteButton)) {
            return;
        }

        // SillyBunny: skip re-render and LOADED(NONE) when deletion is cancelled, and emit LOADED(NONE) only if the active profile was cleared.
        const { deleted, clearedSelected } = await deleteConnectionProfile();
        if (!deleted) {
            return;
        }
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
        toggleProfileSpecificButtons();
        if (clearedSelected) {
            await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, NONE);
        }
    });

    const editButton = document.getElementById('edit_connection_profile');
    editButton.addEventListener('click', async () => {
        if (isActionButtonDisabled(editButton)) {
            return;
        }

        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        if (!profile) {
            console.debug('No profile selected');
            return;
        }
        if (!Array.isArray(profile.exclude)) {
            profile.exclude = [];
        }

        let saveChanges = false;
        const sortByViewOrder = (a, b) => Object.keys(FANCY_NAMES).indexOf(a) - Object.keys(FANCY_NAMES).indexOf(b);
        // SillyBunny: one checkbox per command id (CC lists `api` twice), so a checkbox's value is the id it excludes.
        const commands = getProfileCommandList(profile, { ccCommands: CC_COMMANDS, tcCommands: TC_COMMANDS });
        const rows = commands.slice().sort(sortByViewOrder).map(id => ({ id, label: getCommandCheckLabel(id), checked: !profile.exclude.includes(id) }));
        const folders = getSortedFolders().map(folder => ({
            ...folder,
            selected: folder.id === profile.folderId,
        }));
        const template = $(await renderExtensionTemplateAsync(MODULE_NAME, 'edit', { name: profile.name, rows, folders }));
        let newName = await callGenericPopup(template, POPUP_TYPE.INPUT, profile.name, {
            // SillyBunny: preserve the folder select, exclusions and name control inside shared rows.
            ...profileDialogOptions(template[0], { edit: true }),
            customButtons: [{
                text: t`Save and Update`,
                // SillyBunny: Save is the sole suggested response; keep this extra response neutral.
                result: POPUP_RESULT.AFFIRMATIVE,
                action: () => {
                    saveChanges = true;
                },
            }],
        });

        // If it's cancelled, it will be false
        if (!newName) {
            return;
        }
        newName = DOMPurify.sanitize(String(newName));
        if (!newName) {
            toastr.error(t`Name cannot be empty.`);
            return;
        }

        if (profile.name !== newName && extension_settings.connectionManager.profiles.some(p => p.name === newName)) {
            toastr.error(t`A profile with the same name already exists.`);
            return;
        }

        // SillyBunny: exclude entries the popup did not render (other mode, legacy or unknown ids) are kept as they are.
        const renderedIds = new Set(rows.map(r => r.id));
        const uncheckedIds = template.find('input[name="exclude"]:not(:checked)').map(function () {
            return String($(this).val());
        }).get();
        const newExcludeList = [...profile.exclude.filter(e => !renderedIds.has(e)), ...uncheckedIds];
        const newFolderId = normalizeFolderId(template.find('#profile_folder_select').val());

        const oldProfile = structuredClone(profile);
        moveProfileToFolder(profile.id, newFolderId);

        if (newExcludeList.length !== profile.exclude.length || !newExcludeList.every(e => profile.exclude.includes(e))) {
            profile.exclude = newExcludeList;
            for (const command of uncheckedIds) { // SillyBunny: only the ids unchecked here lose their value, never carried-over entries.
                if (command === 'custom-connection') excludeCustomConnection(profile);
                else delete profile[command];
            }
            if (saveChanges) {
                await updateConnectionProfile(profile);
            } else {
                toastr.warning(t`Press "Update" to record them into the profile.`, 'Included settings list updated'); // SillyBunny: the profile lacks them until then, so the notification centre keeps it.
            }
        }

        if (profile.name !== newName) {
            toastr.success(t`Connection profile renamed.`);
            profile.name = newName;
        }

        await saveSettings();
        await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
    });

    /**
     * Opens the selected profile's summary as a modal.
     *
     * An in-place expansion under the picker would push every control below it down the page, so the
     * panel would read as though the detail were one more setting and the list it belongs to would move
     * off screen. A modal keeps the picker where it is and dims the rest while the summary is read,
     * which is also how every other profile action (create, edit, rename, delete) presents itself.
     */
    async function showProfileDetails() {
        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        const content = profile
            ? await buildProfileDetailsContent(profile)
            : `<div class="margin5">${DOMPurify.sanitize(t`No profile selected`)}</div>`;

        // SillyBunny: read-only values use selectable property rows, keeping summary selectors/i18n.
        const details = $(content);
        if (profile) adaptProfileDetails(details[0]);
        const popup = new Popup(details, POPUP_TYPE.TEXT, profile?.name ?? '', {
            okButton: t`Close`,
            cancelButton: false,
            wide: true,
            allowVerticalScrolling: true,
            // SillyBunny: immediate-apply viewer has header Close and no OK response.
            tier: 'dialog',
            title: profile?.name ?? t`View connection profile details`,
            onClose: () => releaseProfileDialog(popup.content),
        });
        await popup.show();
    }

    /** @type {HTMLElement} */
    const viewDetails = document.getElementById('view_connection_profile');
    viewDetails.addEventListener('click', async () => {
        if (isActionButtonDisabled(viewDetails)) {
            return;
        }

        viewDetails.classList.add('active');
        try {
            await showProfileDetails();
        } finally {
            viewDetails.classList.remove('active');
        }
    });

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile',
        helpString: 'Switch to a connection profile or return the name of the current profile in no argument is provided. Use <code>&lt;None&gt;</code> to switch to no profile.',
        returns: 'name of the profile',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Name of the connection profile',
                enumProvider: profilesProvider,
                isRequired: false,
            }),
        ],
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'await',
                description: 'Wait for the connection profile to be applied before returning.',
                isRequired: false,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'true',
                enumList: commonEnumProviders.boolean('trueFalse')(),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'timeout',
                description: 'Maximum time to wait for the API connection to be established, in milliseconds. Set to 0 to disable. Only applies when await=true.',
                isRequired: false,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '2000',
            }),
            // SillyBunny: scripted switches stay silent unless quiet=false.
            SlashCommandNamedArgument.fromProps({
                name: 'quiet',
                description: t`Suppress toast message notifications.`,
                isRequired: false,
                defaultValue: 'true',
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                enumList: commonEnumProviders.boolean('trueFalse')(),
            }),
        ],
        callback: async (args, value) => {
            if (!value || typeof value !== 'string') {
                const selectedProfile = extension_settings.connectionManager.selectedProfile;
                const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
                if (!profile) {
                    return NONE;
                }
                return profile.name;
            }

            if (value === NONE) {
                // SillyBunny: A script that clears the selection must keep unsaved values for its return.
                markScriptedProfileSwitch({ notify: false });
                const selection = selectProfile('');
                if (!isFalseBoolean(String(args?.await))) await selection;
                else void selection.catch(selectionError);
                return NONE;
            }

            const profile = findProfileByName(value);

            if (!profile) {
                return '';
            }

            const shouldAwait = !isFalseBoolean(String(args?.await));
            // SillyBunny: A script opts into the switch summary only with quiet=false.
            markScriptedProfileSwitch({ notify: isFalseBoolean(String(args?.quiet)) });
            const selection = selectProfile(profile.id);

            if (shouldAwait) {
                await selection;

                // We should also await the connection to be established
                const parsedTimeout = parseInt(args?.timeout?.toString());
                const timeout = !isNaN(parsedTimeout) ? Math.max(0, parsedTimeout) : 2000;
                if (timeout > 0) {
                    await waitUntilCondition(() => online_status !== 'no_connection', timeout, 100, { rejectOnTimeout: false });
                }
            } else void selection.catch(selectionError);

            return profile.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-list',
        helpString: 'List all connection profile names.',
        returns: 'list of profile names',
        callback: () => JSON.stringify(extension_settings.connectionManager.profiles.map(p => p.name)),
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-create',
        returns: 'name of the new profile',
        helpString: 'Create a new connection profile using the current settings.',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'name of the new connection profile',
                isRequired: true,
                typeList: [ARGUMENT_TYPE.STRING],
            }),
        ],
        callback: async (_args, name) => {
            if (!name || typeof name !== 'string') {
                toastr.warning(t`Please provide a name for the new connection profile.`);
                return '';
            }
            const profile = await createConnectionProfile(name);
            if (!profile) {
                return '';
            }
            extension_settings.connectionManager.profiles.push(profile);
            extension_settings.connectionManager.selectedProfile = profile.id;
            noteScriptedProfileCreated(profile.id); // SillyBunny: keep a script-created profile under any active scripted detour.
            await saveSettings();
            renderConnectionProfiles(profiles);
            await renderDetailsContent(detailsContent);
            toggleProfileSpecificButtons();
            await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
            return profile.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-update',
        helpString: 'Update the selected connection profile.',
        callback: async () => {
            const selectedProfile = extension_settings.connectionManager.selectedProfile;
            const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
            if (!profile) {
                toastr.warning(t`No profile selected.`);
                return '';
            }
            const oldProfile = structuredClone(profile);
            await updateConnectionProfile(profile);
            await renderDetailsContent(detailsContent);
            await saveSettings();
            await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
            return profile.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-get',
        helpString: 'Get the details of the connection profile. Returns the selected profile if no argument is provided.',
        returns: 'object of the selected profile',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Name of the connection profile',
                enumProvider: profilesProvider,
                isRequired: false,
            }),
        ],
        callback: async (_args, value) => {
            if (!value || typeof value !== 'string') {
                const selectedProfile = extension_settings.connectionManager.selectedProfile;
                const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
                if (!profile) {
                    return '';
                }
                return JSON.stringify(profile);
            }

            const profile = findProfileByName(value);
            if (!profile) {
                return '';
            }
            return JSON.stringify(profile);
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-genstream',
        callback: generateStreamCallback,
        returns: t`generated text`,
        namedArgumentList: [
            new SlashCommandNamedArgument(
                'lock', t`lock user input during generation`, [ARGUMENT_TYPE.BOOLEAN], false, false, 'off', commonEnumProviders.boolean('onOff')(),
            ),
            SlashCommandNamedArgument.fromProps({
                name: 'profile',
                description: t`connection profile ID to use for generation`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: commonEnumProviders.connectionProfiles(),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'reasoning',
                description: t`include formatted reasoning in the output`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
                enumProvider: commonEnumProviders.boolean('trueFalse'),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'system',
                description: t`system prompt at the start`,
                typeList: [ARGUMENT_TYPE.STRING],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'length',
                description: t`API response length in tokens`,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '2048',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'generating',
                description: t`label/title for the generation display`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'Generating...',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'completed',
                description: t`updated label/title for when generation completes`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'Generated',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'delay',
                description: t`auto-hide delay in ms after generation completes. Use "infinite" or negative to keep until manually closed`,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '3000',
                enumList: [
                    new SlashCommandEnumValue('infinite', 'Keep the streaming display open until manually closed', 'command', '♾️'),
                    new SlashCommandEnumValue('any delay in seconds', null, 'number', '⌚', () => true, input => input),
                ],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'stop',
                description: t`show a stop button on the streaming display that aborts generation when clicked`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'true',
                enumProvider: commonEnumProviders.boolean('trueFalse'),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'onStop',
                description: t`closure to execute when the stop button is clicked (in addition to aborting the request)`,
                typeList: [ARGUMENT_TYPE.CLOSURE],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'onComplete',
                description: t`closure to execute after generation completes successfully`,
                typeList: [ARGUMENT_TYPE.CLOSURE],
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'prompt',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
            }),
        ],
        helpString: `
            <div>
                ${t`Generates text using Connection Manager with streaming display. Shows live generation progress including reasoning (thinking) and content.`}
            </div>
            <div>
                ${t`Requires Connection Manager extension. Uses the currently selected profile or the specified profile= argument.`}
            </div>
            <div>
                ${t`Use reasoning=true to include formatted reasoning in the output (using the defined reasoning template). This can be parsed later with /reasoning-parse.`}
            </div>
            <div>
                ${t`Use delay to control auto-hide behavior: number (ms), "infinite", or negative to keep the display open until manually closed. The display shows a green LED when complete.`}
            </div>
            <div>
                ${t`A stop button is shown by default (stop=true). Click it to abort generation and return whatever was streamed so far. Use stop=false to hide the stop button.`}
            </div>
            <div>
                ${t`Use onStop and onComplete closures for custom behavior when generation is stopped or completes.`}
            </div>
            <div>
                ${t`Example: <pre><code>/profile-genstream profile=my-profile-id reasoning=true Summarize the following text</code></pre>`}
            </div>
            <div>
                ${t`Example with infinite display: <pre><code>/profile-genstream delay=infinite Tell me a story</code></pre>`}
            </div>
            <div>
                ${t`Example with custom stop handler: <pre><code>/profile-genstream onStop={: /echo "Generation stopped!" :} Tell me a story</code></pre>`}
            </div>
        `,
    }));
}
