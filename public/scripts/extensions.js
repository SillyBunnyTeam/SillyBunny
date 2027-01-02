import { DOMPurify, Popper } from '../lib.js';
import { resumeCustomProviderOwner, suspendCustomProviderOwner } from './custom-providers.js';

import { eventSource, event_types, saveSettings, saveSettingsDebounced, getRequestHeaders, animation_duration, CLIENT_VERSION, getChatGeneration } from '../script.js';
import { POPUP_RESULT, POPUP_TYPE, Popup, callGenericPopup } from './popup.js';
import { confirmVerb } from './sillybunny-delete-confirm.js'; // SillyBunny: names a confirm's response with a verb.
import { renderTemplate, renderTemplateAsync } from './templates.js';
import { delay, deleteValueByPath, equalsIgnoreCaseAndAccents, escapeHtml, sanitizeSelector, setValueByPath, versionCompare } from './utils.js';
import { isAdmin } from './user.js';
import { addLocaleData, getCurrentLocale, t } from './i18n.js';
// SillyBunny: a dialog adapter that fails to load is reported, and the dialog does not open.
import { importOrReport } from './deferred-module.js';
import { debounce_timeout } from './constants.js';
import { accountStorage } from './util/AccountStorage.js';
import { SimpleMutex } from './util/SimpleMutex.js';
import { loadStylesheetAsync, prefetchAsset } from './dynamic-styles.js';
import { createExtensionScriptLoadError, formatExtensionLoadError, raiseReloadNotice, reportFailedExtensions } from './extension-load-errors.js';
import { raiseNotice, withdrawNotice } from './sillybunny-request-errors.js'; // SillyBunny: messages with an action, which stay in the notification centre.
import { setIconBusy, spinnerMarkup } from './sillybunny-editor/status-page.js'; // SillyBunny: the shared spinner
import {
    EXTENSION_BOOT_ACTIVATION_ACTION,
    buildExtensionAssetUrl,
    buildExtensionModuleUrl,
    normalizeExtensionBootId,
    resolveExtensionActivationState,
    resolveExtensionManifestRegistration,
    sortExtensionBootEntries,
} from './extension-boot-lifecycle/index.js';

export {
    getApiUrl,
    SimpleMutex as ModuleWorkerWrapper,
};

let extensionContextGetter = null;

export function setExtensionContextGetter(getter) {
    extensionContextGetter = typeof getter === 'function' ? getter : null;
}

export function getContext() {
    if (typeof extensionContextGetter !== 'function') {
        throw new Error('Extension context is not available yet.');
    }

    return extensionContextGetter();
}

/** @type {string[]} */
export let extensionNames = [];

/**
 * Holds the type of each extension.
 * Don't use this directly, use getExtensionType instead!
 * @type {Record<string, string>}
 */
export let extensionTypes = {};

/**
 * A list of active modules provided by the Extras API.
 * @type {string[]}
 */
export let modules = [];

/**
 * A set of active extensions.
 * @type {Set<string>}
 */
const activeExtensions = new Set();

/**
 * A set of normalized active extension identifiers.
 * @type {Set<string>}
 */
const activeExtensionDedupKeys = new Set();

/**
 * A set of normalized extension identifiers that are currently activating.
 * @type {Set<string>}
 */
const activatingExtensionDedupKeys = new Set();

// SillyBunny: track in-flight module script loads by element id so concurrent activations share one promise and retries recover from errors.
/** @type {Map<string, Promise<void>>} */
const inFlightExtensionScripts = new Map();

// SillyBunny: escape extension identifiers inside CSS attribute selectors even in minimal runtimes without CSS.escape.
function escapeCssAttributeValue(value) {
    const text = String(value ?? '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(text);
    }
    return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\d ').replace(/\n/g, '\\a ').replace(/\f/g, '\\c ');
}

/**
 * Errors that occurred while loading extensions.
 * @type {Set<string>}
 */
const extensionLoadErrors = new Set();
/** SillyBunny: the display names of the extensions that are switched on and did not load. */
const failedExtensionNames = new Set();

// SillyBunny: extensions append settings UI into shared columns; keep that surface resilient.
const extensionSettingsHostIds = ['extensions_settings', 'extensions_settings2'];
const ignoredExtensionSettingsSelectors = [];
const ignoredExtensionSettingsSelector = ignoredExtensionSettingsSelectors.join(', ');
const LEGACY_BUNDLED_OPT_IN_EXTENSION_IDS = [
    'sillytavern-character-colors',
    'sillytavern-image-gen',
    'sillytavern-moonlitechoestheme',
];
const genericExtensionSettingsClasses = new Set([
    'alignitemscenter',
    'alignitemsbaseline',
    'closeddrawer',
    'drawer-content',
    'extension_container',
    'flex-container',
    'flex1',
    'flexflowcolumn',
    'flexgrow',
    'flexnowrap',
    'hidden',
    'inline-drawer',
    'margin0',
    'marginbot10',
    'wide100p',
    'wide50p',
]);

let extensionSettingsDedupeObserver = null;
let extensionSettingsDedupeScheduled = false;
let observedExtensionSettingsContainers = new WeakSet();
let bundledOptInSettingsLoaded = false;
/** @type {object|null} */
let initialSettingsSnapshot = null;

// SillyBunny: expose the boot /api/settings/get payload to bundled extensions during activation so they do not re-fetch it.
export function getInitialSettingsSnapshot() {
    return initialSettingsSnapshot;
}
globalThis.__sbGetInitialSettingsSnapshot = getInitialSettingsSnapshot;

const getApiUrl = () => extension_settings.apiUrl;
const sortManifestsByOrder = (a, b) => parseInt(a.loading_order) - parseInt(b.loading_order) || String(a.display_name).localeCompare(String(b.display_name));
const sortManifestsByName = (a, b) => String(a.display_name).localeCompare(String(b.display_name)) || parseInt(a.loading_order) - parseInt(b.loading_order);
let connectedToApi = false;
let extensionPrefetchToken = 0;

/**
 * Holds manifest data for each extension.
 * @type {Record<string, object>}
 */
let manifests = {};

/**
 * Default URL for the Extras API.
 */
const defaultUrl = 'http://localhost:5100';
const extensionSecondaryPrefetchAssets = Object.freeze({
    tts: [
        { path: 'kokoro-worker.js', as: 'script' },
        { path: 'lib/kokoro.web.js', as: 'script' },
    ],
});

/**
 * Checks if the extension is officially supported by its URL pattern.
 * @param {string} url URL to check
 * @returns {boolean} True if the URL matches the official pattern
 */
export const EMPTY_AUTHOR = Object.freeze({
    name: '',
    url: '',
});

export function getAuthorFromUrl(url) {
    const result = structuredClone(EMPTY_AUTHOR);

    try {
        const parsedUrl = new URL(url);
        const pathSegments = parsedUrl.pathname.split('/').filter(s => s.length > 0);

        if (parsedUrl.host === 'github.com' && pathSegments.length >= 2) {
            result.name = pathSegments[0];
            result.url = `${parsedUrl.protocol}//${parsedUrl.hostname}/${result.name}`;
        }
    } catch (error) {
        console.debug('Error parsing URL:', error);
    }

    return result;
}

export const isOfficialExtension = (url) => {
    try {
        // SillyBunny: SillyBunnyTeam repositories are first party, like SillyTavern's.
        return /^https:\/\/github\.com\/(?:SillyTavern|SillyBunnyTeam)\/(.+)$/i.test(new URL(url).href);
    } catch {
        return false;
    }
};

let requiresReload = false;
let stateChanged = false;
let saveMetadataTimeout = null;

// SillyBunny: templates, styles, manifests and locales carry a version query. JavaScript modules use
// buildExtensionModuleUrl() instead, because a query makes an extension's own imports load a second copy.
function getExtensionAssetUrl(name, assetPath) {
    return buildExtensionAssetUrl(name, assetPath, CLIENT_VERSION);
}

function scheduleIdleTask(callback, timeout = 4000) {
    if ('requestIdleCallback' in window) {
        return window.requestIdleCallback(callback, { timeout });
    }

    return window.setTimeout(callback, Math.min(timeout, 1000));
}

// SillyBunny: resolve built-in extension module URLs through the active import map so <script src> and prefetch match hashed singletons.
function resolveModuleUrlThroughImportMap(url) {
    if (typeof import.meta?.resolve !== 'function') {
        return url;
    }

    try {
        return import.meta.resolve(url);
    } catch {
        return url;
    }
}

function prefetchExtensionAsset(name, assetPath, as) {
    if (!assetPath) {
        return;
    }

    try {
        // SillyBunny: scripts load without a query, so the hint must name the same URL (resolved through the import map when active).
        const url = as === 'script' ? buildExtensionModuleUrl(name, assetPath) : getExtensionAssetUrl(name, assetPath);
        prefetchAsset(as === 'script' ? resolveModuleUrlThroughImportMap(url) : url, { as });
    } catch (error) {
        console.debug('Could not prefetch extension asset', name, assetPath, error);
    }
}

function scheduleExtensionAssetPrefetch() {
    const connection = navigator.connection;
    if (connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType)) {
        return;
    }

    const token = ++extensionPrefetchToken;

    scheduleIdleTask(() => {
        if (token !== extensionPrefetchToken) {
            return;
        }

        // SillyBunny: do not prefetch already-activating extension entry JS/CSS or unused Gallery/Kokoro bundles;
        // only warm Kokoro's 2 MiB runtime when TTS is enabled and Kokoro is the active provider.
        const shouldPrefetchKokoro = Object.hasOwn(manifests, 'tts')
            && !isExtensionDisabled('tts')
            && Boolean(extension_settings.tts?.enabled)
            && extension_settings.tts?.currentProvider === 'Kokoro';
        if (shouldPrefetchKokoro) {
            for (const asset of extensionSecondaryPrefetchAssets.tts) {
                prefetchExtensionAsset('tts', asset.path, asset.as);
            }
        }
    });
}

export function cancelDebouncedMetadataSave() {
    if (saveMetadataTimeout) {
        console.debug('Debounced metadata save cancelled');
        clearTimeout(saveMetadataTimeout);
        saveMetadataTimeout = null;
    }
}

export function saveMetadataDebounced() {
    const context = getContext();
    const groupId = context.groupId;
    const characterId = context.characterId;
    const chatId = context.chatId;
    const generation = getChatGeneration();

    cancelDebouncedMetadataSave();

    saveMetadataTimeout = setTimeout(async () => {
        saveMetadataTimeout = null;
        // SillyBunny: catch async timer failures so rejected metadata saves never become unhandled promise rejections.
        try {
            const newContext = getContext();

            if (groupId !== newContext.groupId) {
                console.warn('Group changed, not saving metadata');
                return;
            }

            if (chatId !== newContext.chatId) {
                console.warn('Chat changed, not saving metadata');
                return;
            }

            if (!groupId && characterId !== newContext.characterId) {
                console.warn('Character changed, not saving metadata');
                return;
            }

            // SillyBunny: reopening or reloading the same chat keeps every check above satisfied while
            // the messages are cleared and not yet reloaded. Saving there writes an empty chat over the
            // populated file, which the server refuses. The generation changes on every chat load.
            if (generation !== getChatGeneration()) {
                console.warn('Chat reloaded, not saving metadata');
                return;
            }

            console.debug('Saving metadata...');
            await newContext.saveMetadata();
            console.debug('Saved metadata...');
        } catch (error) {
            console.error('Failed to save metadata:', error);
        }
    }, debounce_timeout.relaxed);
}

/**
 * Provides an ability for extensions to render HTML templates synchronously.
 * Templates sanitation and localization is forced.
 * @param {string} extensionName Extension name
 * @param {string} templateId Template ID
 * @param {object} templateData Additional data to pass to the template
 * @returns {string} Rendered HTML
 *
 * @deprecated Use renderExtensionTemplateAsync instead.
 */
export function renderExtensionTemplate(extensionName, templateId, templateData = {}, sanitize = true, localize = true) {
    return renderTemplate(getExtensionAssetUrl(extensionName, `${templateId}.html`), templateData, sanitize, localize, true);
}

/**
 * Provides an ability for extensions to render HTML templates asynchronously.
 * Templates sanitation and localization is forced.
 * @param {string} extensionName Extension name
 * @param {string} templateId Template ID
 * @param {object} templateData Additional data to pass to the template
 * @returns {Promise<string>} Rendered HTML
 */
export function renderExtensionTemplateAsync(extensionName, templateId, templateData = {}, sanitize = true, localize = true) {
    return renderTemplateAsync(getExtensionAssetUrl(extensionName, `${templateId}.html`), templateData, sanitize, localize, true);
}

export const extension_settings = {
    apiUrl: defaultUrl,
    apiKey: '',
    autoConnect: false,
    notifyUpdates: false,
    bundledOptInDefaultsApplied: false,
    bundledOptInProcessedExtensions: [],
    lockedExtensionsUnlockApplied: false,
    disabledExtensions: [],
    expressionOverrides: [],
    memory: {},
    note: {
        default: '',
        chara: [],
        wiAddition: [],
    },
    caption: {
        refine_mode: false,
    },
    expressions: {
        /** @type {number} see `EXPRESSION_API` */
        api: undefined,
        /** @type {string[]} */
        custom: [],
        showDefault: false,
        translate: false,
        /** @type {string} */
        fallback_expression: undefined,
        /** @type {string} */
        llmPrompt: undefined,
        allowMultiple: true,
        rerollIfSame: false,
        promptType: 'raw',
    },
    connectionManager: {
        selectedProfile: '',
        /** @type {import('./extensions/connection-manager/index.js').ConnectionProfile[]} */
        profiles: [],
        /** @type {import('./extensions/connection-manager/index.js').ConnectionProfileFolder[]} */
        folders: [],
    },
    dice: {},
    /** @type {import('./char-data.js').RegexScriptData[]} */
    regex: [],
    /** @type {import('./extensions/regex/index.js').RegexPreset[]} */
    regex_presets: [],
    /** @type {string[]} */
    character_allowed_regex: [],
    /** @type {Record<string, string[]>} */
    preset_allowed_regex: {},
    tts: {},
    sd: {
        prompts: {},
        character_prompts: {},
        character_negative_prompts: {},
    },
    chromadb: {},
    translate: {},
    objective: {},
    quickReply: {},
    randomizer: {
        controls: [],
        fluctuation: 0.1,
        enabled: false,
    },
    speech_recognition: {},
    rvc: {},
    hypebot: {},
    vectors: {},
    variables: {
        global: {},
    },
    /**
     * @type {import('./chats.js').FileAttachment[]}
     */
    attachments: [],
    /**
     * @type {Record<string, import('./chats.js').FileAttachment[]>}
     */
    character_attachments: {},
    /**
     * @type {string[]}
     */
    disabled_attachments: [],
    gallery: {
        /** @type {{[characterKey: string]: string}} */
        folders: {},
        /** @type {string} */
        sort: 'dateAsc',
    },
};

/**
 * SillyBunny: core and bundled extensions used to be force-enabled, which made any entry
 * the user still had in `disabledExtensions` for them a no-op. Now that those toggles are
 * honoured, drop those stale entries once so upgrading does not silently switch off
 * extensions that have been running all along. Choices made afterwards are respected.
 * @returns {boolean} True if the settings were changed.
 */
function clearStaleLockedExtensionDisables() {
    if (extension_settings.lockedExtensionsUnlockApplied) {
        return false;
    }

    extension_settings.lockedExtensionsUnlockApplied = true;

    const staleEntries = extension_settings.disabledExtensions
        .filter(name => ['core', 'bundled'].includes(getExtensionType(name)));

    if (staleEntries.length > 0) {
        console.log(`[Extensions] Re-enabled previously locked extensions: ${staleEntries.join(', ')}`);
        extension_settings.disabledExtensions = extension_settings.disabledExtensions
            .filter(name => !staleEntries.includes(name));
    }

    return true;
}

function applyBundledOptInDefaults({ migrateLegacy = false, initializeProcessedIds = false } = {}) {
    const bundledOptInExtensions = Object.entries(manifests)
        .filter(([name, manifest]) => manifest?.bundled_opt_in === true && ['core', 'bundled'].includes(getExtensionType(name)))
        .map(([name]) => name);

    const storedProcessedIds = Array.isArray(extension_settings.bundledOptInProcessedExtensions)
        ? extension_settings.bundledOptInProcessedExtensions
        : [];
    const processedIds = [];
    const processedKeys = new Set();
    let changed = initializeProcessedIds || !Array.isArray(extension_settings.bundledOptInProcessedExtensions);

    for (const id of storedProcessedIds) {
        const key = getExtensionDedupKey(id);
        if (!key || processedKeys.has(key)) {
            changed = true;
            continue;
        }

        processedKeys.add(key);
        processedIds.push(key);
        if (id !== key) {
            changed = true;
        }
    }

    // SillyBunny: the legacy global bit covered older opt-ins; newer bundled opt-ins are tracked per-extension.
    if (migrateLegacy && extension_settings.bundledOptInDefaultsApplied) {
        for (const id of LEGACY_BUNDLED_OPT_IN_EXTENSION_IDS) {
            const key = getExtensionDedupKey(id);
            if (processedKeys.has(key)) {
                continue;
            }

            processedKeys.add(key);
            processedIds.push(key);
            changed = true;
        }
    }

    for (const extensionName of bundledOptInExtensions) {
        const key = getExtensionDedupKey(extensionName);
        if (processedKeys.has(key)) {
            continue;
        }

        if (!extension_settings.disabledExtensions.some(name => areExtensionIdsEqual(name, extensionName))) {
            extension_settings.disabledExtensions.push(extensionName);
        }

        processedKeys.add(key);
        processedIds.push(key);
        changed = true;
    }

    extension_settings.bundledOptInProcessedExtensions = processedIds;
    if (bundledOptInExtensions.length > 0 && !extension_settings.bundledOptInDefaultsApplied) {
        extension_settings.bundledOptInDefaultsApplied = true;
        changed = true;
    }

    return changed;
}

// SillyBunny: observe #extensionsMenu mutations instead of running a permanent 1s setInterval poller when empty.
let extensionsMenuObserver = null;
let extensionsMenuBodyObserver = null;
let extensionsMenuHeadObserver = null;
let extensionsMenuSyncPending = false;

function disconnectExtensionsMenuAuxObservers() {
    extensionsMenuBodyObserver?.disconnect();
    extensionsMenuBodyObserver = null;
    extensionsMenuHeadObserver?.disconnect();
    extensionsMenuHeadObserver = null;
}

function disconnectExtensionsMenuObservers() {
    extensionsMenuObserver?.disconnect();
    extensionsMenuObserver = null;
    disconnectExtensionsMenuAuxObservers();
}

function syncExtensionsMenuAuxObservers(menu, hasMenuItems) {
    if (hasMenuItems || !menu || menu.childElementCount === 0 || typeof MutationObserver !== 'function') {
        disconnectExtensionsMenuAuxObservers();
        return;
    }
    // SillyBunny: watch body classes and head stylesheets while hidden wand items exist because CSS rules such as body.groupSpeakerControlsHidden can reveal them without mutating #extensionsMenu.
    if (!extensionsMenuBodyObserver && document.body) {
        extensionsMenuBodyObserver = new MutationObserver(scheduleExtensionsMenuSync);
        extensionsMenuBodyObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'style'],
        });
    }
    if (!extensionsMenuHeadObserver && document.head) {
        const attachedHeadLinkLoadListeners = new WeakSet();
        let observer = null;
        const attachHeadLinkLoadListener = (node) => {
            if (node?.tagName?.toUpperCase?.() === 'LINK' && String(node.rel || '').toLowerCase().split(/\s+/).includes('stylesheet') && !attachedHeadLinkLoadListeners.has(node) && typeof node.addEventListener === 'function') {
                attachedHeadLinkLoadListeners.add(node);
                node.addEventListener('load', () => {
                    attachedHeadLinkLoadListeners.delete(node);
                    if (extensionsMenuHeadObserver !== observer) return;
                    scheduleExtensionsMenuSync();
                }, { once: true });
            }
        };
        observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                if (mutation.type === 'attributes') {
                    attachHeadLinkLoadListener(mutation.target);
                } else {
                    for (const node of mutation.addedNodes ?? []) {
                        attachHeadLinkLoadListener(node);
                    }
                }
            }
            scheduleExtensionsMenuSync();
        });
        extensionsMenuHeadObserver = observer;
        extensionsMenuHeadObserver.observe(document.head, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['rel', 'href', 'disabled', 'media'],
        });
    }
}

function showHideExtensionsMenu() {
    const menu = document.getElementById('extensionsMenu');
    // Get the number of menu items that are not hidden
    const hasMenuItems = $('#extensionsMenu').children().filter((_, child) => $(child).css('display') !== 'none').length > 0;

    // SillyBunny: stop observing once a visible wand item shows the button so observers do not stay attached, or arm body and head observers while hidden children can still be revealed by CSS.
    if (hasMenuItems) {
        disconnectExtensionsMenuObservers();
    } else {
        syncExtensionsMenuAuxObservers(menu, false);
    }

    // Show or hide the menu button
    $('#extensionsMenuButton').toggle(hasMenuItems);
    return hasMenuItems;
}

// SillyBunny: coalesce wand-menu observer callbacks into one animation frame so mutation bursts do not repeat layout reads.
function scheduleExtensionsMenuSync() {
    if (extensionsMenuSyncPending) {
        return;
    }
    extensionsMenuSyncPending = true;
    const flush = () => {
        extensionsMenuSyncPending = false;
        showHideExtensionsMenu();
    };
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(flush);
    } else {
        queueMicrotask(flush);
    }
}

// SillyBunny: attach a scoped MutationObserver on #extensionsMenu until at least one visible menu item appears.
function watchExtensionsMenu() {
    if (typeof document === 'undefined' || typeof $ !== 'function') {
        return;
    }
    if (showHideExtensionsMenu()) {
        return;
    }
    const menu = document.getElementById('extensionsMenu');
    if (!menu || typeof MutationObserver !== 'function') {
        return;
    }
    extensionsMenuObserver?.disconnect();
    extensionsMenuObserver = new MutationObserver(scheduleExtensionsMenuSync);
    extensionsMenuObserver.observe(menu, {
        childList: true,
        subtree: true,
        attributes: true,
    });
    syncExtensionsMenuAuxObservers(menu, false);
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', watchExtensionsMenu, { once: true });
    } else {
        queueMicrotask(watchExtensionsMenu);
    }
}
eventSource?.on?.(event_types?.APP_READY, watchExtensionsMenu);

function getExtensionHomePage(manifest) {
    const candidate = manifest?.homepage || manifest?.homePage;

    if (typeof candidate !== 'string' || !candidate) {
        return '';
    }

    try {
        const url = new URL(candidate);
        if (!['http:', 'https:'].includes(url.protocol)) {
            return '';
        }

        return url.href;
    } catch {
        return '';
    }
}

function getFullExtensionName(extensionName) {
    // SillyBunny: clean and delete must suspend the same owner for bare and qualified names.
    return `third-party/${getExtensionFolder(String(extensionName || ''))}`;
}

function hasExtensionHook(extensionName, hookName) {
    const manifest = manifests[getFullExtensionName(extensionName)];
    return !!manifest?.hooks && Object.hasOwn(manifest.hooks, hookName);
}

/**
 * Gets the type of an extension based on its external ID.
 * @param {string} externalId External ID of the extension (excluding or including the leading 'third-party/')
 * @returns {string} Type of the extension (global, local, system, or empty string if not found)
 */
export function getExtensionType(externalId) {
    const id = Object.keys(extensionTypes).find(id => id === externalId || (id.startsWith('third-party') && id.endsWith(externalId)));
    return id ? extensionTypes[id] : '';
}

function isExternalExtension(externalId) {
    return ['local', 'global'].includes(getExtensionType(externalId));
}

function areExtensionIdsEqual(left, right) {
    return getExtensionDedupKey(left) === getExtensionDedupKey(right);
}

function resolveExtensionName(name) {
    const matches = extensionNames.filter(extName => {
        return equalsIgnoreCaseAndAccents(extName, name) || equalsIgnoreCaseAndAccents(extName, `third-party/${name}`);
    });
    return matches.find(extName => Object.hasOwn(manifests, extName)) ?? matches[0] ?? name;
}

function isExtensionDisabled(externalId) {
    return extension_settings.disabledExtensions.some(name => areExtensionIdsEqual(name, externalId));
}

function markExtensionInactive(name) {
    const extensionKey = getExtensionDedupKey(name);
    activeExtensions.delete(name);
    activeExtensionDedupKeys.delete(extensionKey);
    activatingExtensionDedupKeys.delete(extensionKey);
}

/**
 * Gets the folder name of a third-party extension.
 * @param {string} name Extension name, with or without the leading 'third-party/' or '/'
 * @returns {string} Folder name
 */
function getExtensionFolder(name) {
    return name.replace(/^third-party(?=\/)/, '').replace(/^\//, '');
}

/**
 * Performs a fetch of the Extras API.
 * @param {string|URL} endpoint Extras API endpoint
 * @param {RequestInit} args Request arguments
 * @returns {Promise<Response>} Response from the fetch
 */
export async function doExtrasFetch(endpoint, args = {}) {
    if (!args) {
        args = {};
    }

    if (!args.method) {
        Object.assign(args, { method: 'GET' });
    }

    if (!args.headers) {
        args.headers = {};
    }

    if (extension_settings.apiKey) {
        Object.assign(args.headers, {
            'Authorization': `Bearer ${extension_settings.apiKey}`,
        });
    }

    return await fetch(endpoint, args);
}

/**
 * Discovers extensions from the API.
 * @returns {Promise<{name: string, type: string, manifest?: object}[]|null>}
 */
async function discoverExtensions() {
    try {
        // SillyBunny: fall back to a live network request if the boot prefetch JSON fails, and return null when all discovery attempts fail.
        const prefetched = globalThis.__sbBootPrefetch?.extensionsDiscover;
        if (prefetched && typeof prefetched.then === 'function') {
            delete globalThis.__sbBootPrefetch.extensionsDiscover;
            const prefetchedResponse = await prefetched.catch(() => null);
            if (prefetchedResponse?.ok && !prefetchedResponse.bodyUsed) {
                try {
                    const prefetchedExtensions = await prefetchedResponse.json();
                    if (Array.isArray(prefetchedExtensions)) {
                        return prefetchedExtensions;
                    }
                } catch (err) {
                    console.warn('Prefetched extension discovery failed; falling back to network:', err);
                }
            }
        }

        let response = await fetch('/api/extensions/discover?manifests=1').catch(() => null);
        if (response?.ok) {
            try {
                const extensions = await response.json();
                if (Array.isArray(extensions)) {
                    return extensions;
                }
            } catch (err) {
                console.warn('Inline manifest discovery failed; retrying plain discovery:', err);
            }
        }

        response = await fetch('/api/extensions/discover');
        if (response.ok) {
            const extensions = await response.json();
            if (Array.isArray(extensions)) {
                return extensions;
            }
        }

        return null;
    } catch (err) {
        console.error(err);
        return null;
    }
}

function onDisableExtensionClick() {
    const name = $(this).data('name');
    disableExtension(name, false);
}

function onEnableExtensionClick() {
    const name = $(this).data('name');
    enableExtension(name, false);
}

/**
 * Handles toggling all extensions on or off.
 * @param {Object[]} extensionsToToggle
 * @param {JQuery<HTMLElement>} toggleContainer
 * @returns {Object[]} Updated extensionsToToggle array
 */
function onToggleAllExtensions(extensionsToToggle, toggleContainer) {
    const extensionNames = Object.keys(manifests);
    const thirdPartyExtensions = extensionNames.filter(name => ['local', 'global'].includes(getExtensionType(name)));

    const checkIfDisabled = (name) => {
        const toggle = extensionsToToggle.find(ext => ext.name === name);
        return toggle
            ? !toggle.enable
            : isExtensionDisabled(name);
    };

    if (thirdPartyExtensions.length === 0) return [];

    let enable = true;

    for (const name of thirdPartyExtensions) {
        const isEnabled = !checkIfDisabled(name);

        if (isEnabled) {
            enable = false;
            break;
        }
    }

    const toggleHandler = enable ? enableExtension : disableExtension;

    for (const name of thirdPartyExtensions) {
        const isDisabled = checkIfDisabled(name);
        const doToggleExtension = enable ? isDisabled : !isDisabled;

        if (doToggleExtension) {
            const toggle = extensionsToToggle.find(ext => ext.name === name);

            if (toggle) {
                toggle.toggleHandler = toggleHandler;
                toggle.enable = enable;
            } else {
                extensionsToToggle.push({ name, toggleHandler, enable });
            }

            // SillyBunny: the extension name is escaped before it enters the selector.
            toggleContainer
                .find(`.extension_block[data-name="${escapeCssAttributeValue(name.replace('third-party', ''))}"] .extension_toggle input`)
                .prop('checked', enable)
                .toggleClass('toggle_enable', !enable)
                .toggleClass('toggle_disable', enable)
                .toggleClass('checkbox_disabled', !enable);
        }
    }

    return extensionsToToggle;
}

/**
 * Calls a manifest hook for an extension.
 * Hooks are optional function names exported from the extension's JS entry point module.
 * The hook function can optionally return a Promise that will be awaited.
 * @param {string} name Extension name
 * @param {'install' | 'update' | 'delete' | 'enable' | 'disable' | 'activate' | 'clean'} hookName The hook to call
 * @returns {Promise<void>}
 */
async function callExtensionHook(name, hookName) {
    if (['disable', 'delete', 'clean'].includes(hookName)) suspendCustomProviderOwner(name);
    if (['activate', 'enable'].includes(hookName)) resumeCustomProviderOwner(name);
    const manifest = manifests[name];

    if (!manifest) {
        console.debug(`callExtensionHook: Extension "${name}" has no manifest, skipping hook "${hookName}"`);
        return;
    }

    if (!manifest.hooks || typeof manifest.hooks !== 'object') {
        return;
    }

    if (!Object.hasOwn(manifest.hooks, hookName)) {
        return;
    }

    const hookFunctionName = manifest.hooks[hookName];

    if (typeof hookFunctionName !== 'string' || !hookFunctionName) {
        console.warn(`callExtensionHook: Extension "${name}" hook "${hookName}" is not a valid string`);
        return;
    }

    if (!manifest.js) {
        console.warn(`callExtensionHook: Extension "${name}" has hook "${hookName}" but no JS entry point defined in manifest`);
        return;
    }

    // SillyBunny: the bare URL keeps this import and the extension's own imports on one module instance.
    const url = buildExtensionModuleUrl(name, manifest.js);
    console.debug(`callExtensionHook: Calling hook "${hookName}" (function "${hookFunctionName}") for extension "${name}"`);

    try {
        const module = await import(url);

        if (typeof module[hookFunctionName] !== 'function') {
            console.warn(`callExtensionHook: Extension "${name}" hook "${hookName}" references "${hookFunctionName}" which is not an exported function`);
            return;
        }

        const hookCallResult = module[hookFunctionName]();

        const HOOK_TIMEOUT = 5000;
        const HOOK_RESULT = {
            OK: 'ok',
            TIMEOUT: 'timeout',
        };

        const result = await Promise.race([
            (hookCallResult instanceof Promise ? hookCallResult : Promise.resolve(hookCallResult)).then(() => HOOK_RESULT.OK),
            delay(HOOK_TIMEOUT).then(() => HOOK_RESULT.TIMEOUT),
        ]);

        if (result === HOOK_RESULT.TIMEOUT) {
            console.warn(`callExtensionHook: Hook "${hookName}" for extension "${name}" timed out after ${HOOK_TIMEOUT}ms`);
        } else {
            console.debug(`callExtensionHook: Hook "${hookName}" completed for extension "${name}"`);
        }
    } catch (error) {
        console.error(`callExtensionHook: Error calling hook "${hookName}" for extension "${name}":`, error);
    }
}

/**
 * Enables an extension by name.
 * @param {string} name Extension name
 * @param {boolean} [reload=true] If true, reload the page after enabling the extension
 */
export async function enableExtension(name, reload = true) {
    const extensionName = resolveExtensionName(name);
    await callExtensionHook(extensionName, 'enable');
    extension_settings.disabledExtensions = extension_settings.disabledExtensions.filter(x => !areExtensionIdsEqual(x, extensionName));
    stateChanged = true;
    await saveSettings();
    if (reload) {
        location.reload();
    } else {
        requiresReload = true;
    }
}

/**
 * Disables an extension by name.
 * @param {string} name Extension name
 * @param {boolean} [reload=true] If true, reload the page after disabling the extension
 */
export async function disableExtension(name, reload = true) {
    const extensionName = resolveExtensionName(name);

    await callExtensionHook(extensionName, 'disable');
    extension_settings.disabledExtensions = extension_settings.disabledExtensions.filter(x => !areExtensionIdsEqual(x, extensionName));
    extension_settings.disabledExtensions.push(extensionName);
    markExtensionInactive(extensionName);
    await eventSource.emit(event_types.EXTENSION_DISABLED, extensionName);
    stateChanged = true;
    await saveSettings();
    if (reload) {
        location.reload();
    } else {
        requiresReload = true;
    }
}

/**
 * Finds an extension by name, allowing omission of the "third-party/" prefix.
 *
 * @param {string} name - The name of the extension to find
 * @returns {{name: string, enabled: boolean}|null} Object with name and enabled properties, or null if not found
 */
export function findExtension(name) {
    const internalExtensionName = resolveExtensionName(name);
    if (!extensionNames.includes(internalExtensionName)) return null;
    const isEnabled = !isExtensionDisabled(internalExtensionName);
    return { name: internalExtensionName, enabled: isEnabled };
}

/**
 * Returns a deep clone of an extension manifest by short or full name.
 * @param {string} name Extension name, with or without the third-party prefix
 * @returns {object|null} Cloned manifest, or null if not found
 */
export function getExtensionManifest(name) {
    const internalExtensionName = resolveExtensionName(name);
    const manifest = internalExtensionName ? manifests[internalExtensionName] : null;
    return manifest ? structuredClone(manifest) : null;
}

function getNormalizedSettingsText(value) {
    return String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function getExtensionSettingsTitle(element) {
    const titleElement = element.querySelector(':scope > .inline-drawer > .inline-drawer-header b, :scope > .inline-drawer > .inline-drawer-header strong, :scope > .inline-drawer > .inline-drawer-header [data-i18n], :scope > .inline-drawer-header b, :scope > .inline-drawer-header strong, :scope > h3, :scope > h4, :scope > [data-extension-name], :scope > .extension-name');
    const title = titleElement?.dataset?.extensionName || titleElement?.textContent || '';

    return getNormalizedSettingsText(title);
}

function getExtensionSettingsStructureKey(element) {
    // SillyBunny: include inner IDs, input names, and headings so distinct drawers with similar markup get distinct fingerprints.
    const tokens = [];
    for (const node of element.querySelectorAll('[id]')) {
        if (node.id) {
            tokens.push(`id:${node.id.toLowerCase()}`);
            if (tokens.length >= 12) {
                break;
            }
        }
    }
    let nameCount = 0;
    for (const node of element.querySelectorAll('[name]')) {
        const controlName = node.getAttribute('name');
        if (controlName) {
            tokens.push(`name:${controlName.toLowerCase()}`);
            if (++nameCount >= 12) {
                break;
            }
        }
    }
    let headingCount = 0;
    for (const node of element.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, .inline-drawer-header')) {
        const headingText = getNormalizedSettingsText(node.textContent);
        if (headingText) {
            tokens.push(`heading:${headingText}`);
            if (++headingCount >= 6) {
                break;
            }
        }
    }

    return tokens.length ? `structure:${tokens.join('|')}` : '';
}

function getExtensionSettingsClassKey(element) {
    const classes = [...element.classList]
        .map(className => className.toLowerCase())
        .filter(className => !genericExtensionSettingsClasses.has(className))
        .sort();

    return classes.length ? `class:${classes.join('.')}` : '';
}

function getExtensionSettingsDedupeKey(element) {
    const datasetName = element.dataset?.extensionName || element.dataset?.extensionId || '';
    if (datasetName) {
        return `data:${getNormalizedSettingsText(datasetName)}`;
    }

    if (element.id && !element.classList.contains('extension_container')) {
        return `id:${element.id.toLowerCase()}`;
    }

    const title = getExtensionSettingsTitle(element);
    if (title) {
        return `title:${title}`;
    }

    // SillyBunny: combine non-generic wrapper classes with inner structure or text so unrelated drawers sharing a wrapper class stay intact.
    const structureKey = getExtensionSettingsStructureKey(element);
    const classKey = getExtensionSettingsClassKey(element);
    if (classKey && structureKey) {
        return `${classKey}|${structureKey}`;
    }

    if (structureKey) {
        return structureKey;
    }

    if (classKey) {
        const text = getNormalizedSettingsText(element.textContent).slice(0, 120);
        return text ? `${classKey}|text:${text}` : '';
    }

    return '';
}

function getExtensionSettingsUnits(host) {
    const units = [];

    for (const child of host.children) {
        if (!(child instanceof HTMLElement) || (ignoredExtensionSettingsSelector && child.matches(ignoredExtensionSettingsSelector))) {
            continue;
        }

        if (child.classList.contains('extension_container')) {
            units.push(...[...child.children].filter(node => node instanceof HTMLElement));
        } else {
            units.push(child);
        }
    }

    return units;
}

function dedupeExtensionSettingsDrawers() {
    const seen = new Map();

    for (const hostId of extensionSettingsHostIds) {
        const host = document.getElementById(hostId);
        if (!host) {
            continue;
        }

        for (const unit of getExtensionSettingsUnits(host)) {
            if (!(unit instanceof HTMLElement) || (ignoredExtensionSettingsSelector && unit.matches(ignoredExtensionSettingsSelector))) {
                continue;
            }

            const key = getExtensionSettingsDedupeKey(unit);
            if (!key) {
                continue;
            }

            const existing = seen.get(key);
            if (existing && existing.isConnected) {
                console.warn('[Extensions] Removing duplicate settings drawer', { key, removed: unit.id || unit.className || unit.tagName });
                unit.remove();
                continue;
            }

            seen.set(key, unit);
        }
    }
}

function scheduleExtensionSettingsDedupe() {
    if (extensionSettingsDedupeScheduled) {
        return;
    }

    extensionSettingsDedupeScheduled = true;
    requestAnimationFrame(() => {
        extensionSettingsDedupeScheduled = false;
        dedupeExtensionSettingsDrawers();
    });
}

function observeExtensionSettingsContainer(container) {
    if (!(container instanceof HTMLElement) || !extensionSettingsDedupeObserver || observedExtensionSettingsContainers.has(container)) {
        return;
    }
    observedExtensionSettingsContainers.add(container);
    extensionSettingsDedupeObserver.observe(container, { childList: true, subtree: false });
}

function observeExtensionSettingsDrawers() {
    if (extensionSettingsDedupeObserver) {
        extensionSettingsDedupeObserver.disconnect();
    }
    observedExtensionSettingsContainers = new WeakSet();

    const hosts = extensionSettingsHostIds
        .map(id => document.getElementById(id))
        .filter(Boolean);

    if (!hosts.length) {
        return;
    }

    // SillyBunny: watch only top-level host and .extension_container childList changes (subtree: false)
    // so inner settings control mutations never trigger full drawer scans.
    extensionSettingsDedupeObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            for (const added of mutation.addedNodes) {
                if (added instanceof HTMLElement && added.classList.contains('extension_container')) {
                    observeExtensionSettingsContainer(added);
                }
            }
        }
        scheduleExtensionSettingsDedupe();
    });
    for (const host of hosts) {
        extensionSettingsDedupeObserver.observe(host, { childList: true, subtree: false });
        for (const child of host.children) {
            if (child instanceof HTMLElement && child.classList.contains('extension_container')) {
                observeExtensionSettingsContainer(child);
            }
        }
    }
    scheduleExtensionSettingsDedupe();
}

/**
 * Loads manifest.json files for extensions, reusing inline manifests from /api/extensions/discover?manifests=1 when available.
 * @param {string[]} names Array of extension names
 * @param {Map<string, object>|null} [inlineManifests=null] Optional map of inline manifests keyed by extension name
 * @returns {Promise<Record<string, object>>} Object with extension names as keys and their manifests as values
 */
export async function getManifests(names, inlineManifests = null) {
    const results = await Promise.all(names.map(async name => {
        const inlineManifest = inlineManifests?.get?.(name);
        if (inlineManifest && typeof inlineManifest === 'object') {
            return {
                name,
                ok: true,
                manifest: inlineManifest,
            };
        }

        try {
            const response = await fetch(getExtensionAssetUrl(name, 'manifest.json'));
            if (!response.ok) {
                return { name, ok: false };
            }

            return {
                name,
                ok: true,
                manifest: await response.json(),
            };
        } catch (err) {
            console.log('Could not load manifest.json for ' + name, err);
            return { name, ok: false };
        }
    }));

    const obj = {};
    const loadedManifestKeys = new Set();
    const loadedManifestNames = new Map();

    for (const result of results) {
        if (!result.ok) {
            continue;
        }

        const registrationState = resolveExtensionManifestRegistration({
            name: result.name,
            existingKeys: loadedManifestKeys,
        });
        if (!registrationState.shouldRegister) {
            const existingName = loadedManifestNames.get(registrationState.dedupeKey);
            const existingManifest = obj[existingName];
            const preferExternal = existingManifest?.bundled_opt_in === true && isExternalExtension(result.name);
            if (preferExternal) {
                delete obj[existingName];
                obj[result.name] = result.manifest;
                loadedManifestNames.set(registrationState.dedupeKey, result.name);
                console.warn(`[Extensions] Using installed extension "${result.name}" instead of bundled opt-in "${existingName}"`);
                continue;
            }
            console.warn(`[Extensions] Skipping duplicate manifest entry for "${result.name}"`);
            continue;
        }

        loadedManifestKeys.add(registrationState.dedupeKey);
        loadedManifestNames.set(registrationState.dedupeKey, result.name);
        obj[result.name] = result.manifest;
    }

    return obj;
}

/**
 * Tries to activate all available extensions that are not already active.
 * @returns {Promise<void>}
 */
async function activateExtensions() {
    extensionLoadErrors.clear();
    failedExtensionNames.clear(); // SillyBunny: for the message about the extensions that did not load.
    const clientVersion = CLIENT_VERSION.split(':')[1].replace(/^v/, '');
    const extensions = sortExtensionBootEntries(Object.entries(manifests));
    const extensionNames = extensions.map(x => x[0]);
    const promises = [];

    for (let entry of extensions) {
        const name = entry[0];
        const manifest = entry[1];
        const extensionKey = getExtensionDedupKey(name);
        const extensionDependencies = manifest.dependencies;
        const minClientVersion = manifest.minimum_client_version;
        const displayName = manifest.display_name || name;
        const isDisabled = isExtensionDisabled(name);
        const clientVersionMeetsMinimum = minClientVersion === undefined
            || versionCompare(clientVersion, minClientVersion, { mapSillyBunnyToSillyTavern: true });
        const disabledDependencyNames = Array.isArray(extensionDependencies)
            ? extensionDependencies.filter(dep => isExtensionDisabled(dep))
            : [];
        const activationState = resolveExtensionActivationState({
            name,
            manifest,
            availableModules: modules,
            availableExtensionNames: extensionNames,
            disabledDependencyNames,
            clientVersionMeetsMinimum,
            isDisabled,
            isActive: activeExtensions.has(name),
            isDedupeActive: activeExtensionDedupKeys.has(extensionKey),
            isDedupeActivating: activatingExtensionDedupKeys.has(extensionKey),
        });

        if (activationState.invalidRequires) {
            console.warn(`Extension ${name}: manifest.json 'requires' field is not an array. Loading allowed, but any intended requirements were not verified to exist.`);
        }

        if (activationState.invalidDependencies) {
            console.warn(`Extension ${name}: manifest.json 'dependencies' field is not an array. Loading allowed, but any intended requirements were not verified to exist.`);
        }

        if (activationState.shouldSkip) {
            continue;
        }

        if (activationState.shouldActivate) {
            const activateExtension = async () => {
                console.debug('Activating extension', name);
                activatingExtensionDedupKeys.add(extensionKey);
                const promise = addExtensionLocale(name, manifest).finally(() =>
                    Promise.all([addExtensionScript(name, manifest), addExtensionStyle(name, manifest)]),
                );
                await promise
                    .then(() => {
                        activeExtensions.add(name);
                        activeExtensionDedupKeys.add(extensionKey);
                        return callExtensionHook(name, 'activate');
                    })
                    .catch(err => {
                        const loadError = formatExtensionLoadError(err);
                        console.error('Could not activate extension', name, loadError, err);
                        failedExtensionNames.add(displayName); // SillyBunny: as above.
                        extensionLoadErrors.add(t`Extension "${displayName}" failed to load: ${loadError}`);
                    })
                    .finally(() => {
                        activatingExtensionDedupKeys.delete(extensionKey);
                    });
            };

            if (activationState.shouldWaitForDependencyActivations) {
                await Promise.allSettled(promises);
                try {
                    await activateExtension();
                } catch (error) {
                    console.error('Could not activate extension', name, error);
                }
            } else {
                promises.push(activateExtension().catch(error => {
                    console.error('Could not activate extension', name, error);
                }));
            }
        } else if (activationState.action === EXTENSION_BOOT_ACTIVATION_ACTION.MISSING_MODULES) {
            console.warn(t`Extension "${name}" did not load. Missing required Extras module(s): "${activationState.missingModules.join(', ')}"`);
            failedExtensionNames.add(displayName); // SillyBunny: as above.
            extensionLoadErrors.add(t`Extension "${displayName}" did not load. Missing required Extras module(s): "${activationState.missingModules.join(', ')}"`);
        } else if (activationState.action === EXTENSION_BOOT_ACTIVATION_ACTION.DISABLED_DEPENDENCIES) {
            console.warn(t`Extension "${name}" did not load. Required extensions exist but are disabled: "${activationState.disabledDependencies.join(', ')}". Enable them first, then reload.`);
            failedExtensionNames.add(displayName); // SillyBunny: as above.
            extensionLoadErrors.add(t`Extension "${displayName}" did not load. Required extensions exist but are disabled: "${activationState.disabledDependencies.join(', ')}". Enable them first, then reload.`);
        } else if (activationState.action === EXTENSION_BOOT_ACTIVATION_ACTION.MISSING_DEPENDENCIES) {
            console.warn(t`Extension "${name}" did not load. Missing required extensions: "${activationState.missingDependencies.join(', ')}"`);
            failedExtensionNames.add(displayName); // SillyBunny: as above.
            extensionLoadErrors.add(t`Extension "${displayName}" did not load. Missing required extensions: "${activationState.missingDependencies.join(', ')}"`);
        } else if (activationState.action === EXTENSION_BOOT_ACTIVATION_ACTION.CLIENT_VERSION_UNSUPPORTED) {
            console.warn(t`Extension "${name}" did not load. Requires ST client version ${minClientVersion}, but current version is ${clientVersion}.`);
            failedExtensionNames.add(displayName); // SillyBunny: as above.
            extensionLoadErrors.add(t`Extension "${displayName}" did not load. Requires ST client version ${minClientVersion}, but current version is ${clientVersion}.`);
        }
    }

    await Promise.allSettled(promises);
    $('#extensions_details').toggleClass('warning', extensionLoadErrors.size > 0);
    reportFailedExtensions([...failedExtensionNames], showExtensionsDetails, accountStorage); // SillyBunny: the button of the panel is out of sight.
}

async function connectClickHandler() {
    const baseUrl = String($('#extensions_url').val());
    extension_settings.apiUrl = baseUrl;
    const testApiKey = $('#extensions_api_key').val();
    extension_settings.apiKey = String(testApiKey);
    saveSettingsDebounced();
    await connectToApi(baseUrl);
}

function autoConnectInputHandler() {
    const value = $(this).prop('checked');
    extension_settings.autoConnect = !!value;

    if (value && !connectedToApi) {
        $('#extensions_connect').trigger('click');
    }

    saveSettingsDebounced();
}

async function addExtensionsButtonAndMenu() {
    // Guard against double-injection
    if (document.getElementById('extensionsMenu')) {
        return;
    }

    // SillyBunny: fetch both wand templates concurrently.
    const [buttonHTML, extensionsMenuHTML] = await Promise.all([
        renderTemplateAsync('wandButton'),
        renderTemplateAsync('wandMenu'),
    ]);

    $(document.body).append(extensionsMenuHTML);
    $('#leftSendForm').append(buttonHTML);

    const button = $('#extensionsMenuButton');
    const dropdown = $('#extensionsMenu');
    let isDropdownVisible = false;

    let popper = Popper.createPopper(button.get(0), dropdown.get(0), {
        placement: 'top-start',
    });

    $(button).on('click', function () {
        // SillyBunny: mobile sheet presentation animates `#extensionsMenu` on the compositor via sheet-gestures.js;
        // avoid jQuery fadeIn's 13ms opacity timer, jQuery `.show()`'s getComputedStyle flush, and Popper's forced layout pass on mobile sheets.
        const isMobileSheet = window.matchMedia('(max-width: 768px), (max-height: 360px)').matches;
        if (isDropdownVisible) {
            if (isMobileSheet) {
                dropdown.stop(true, true).css('display', 'none');
            } else {
                dropdown.fadeOut(animation_duration);
                popper.update();
            }
            isDropdownVisible = false;
        } else {
            if (isMobileSheet) {
                dropdown.stop(true, true).css({ display: 'flex', opacity: '' });
            } else {
                dropdown.fadeIn(animation_duration);
                popper.update();
            }
            isDropdownVisible = true;
        }
    });

    $('html').on('click', function (e) {
        if (!isDropdownVisible) return;
        const clickTarget = $(e.target);
        const noCloseTargets = ['#sd_gen', '#extensionsMenuButton', '#roll_dice'];
        if (!noCloseTargets.some(id => clickTarget.closest(id).length > 0)) {
            if (window.matchMedia('(max-width: 768px), (max-height: 360px)').matches) {
                dropdown.stop(true, true).css('display', 'none');
            } else {
                dropdown.fadeOut(animation_duration);
            }
            isDropdownVisible = false;
        }
    });

    // SillyBunny: attach the menu observer right after injecting #extensionsMenu so items added before APP_READY are caught.
    watchExtensionsMenu();
}

function notifyUpdatesInputHandler() {
    extension_settings.notifyUpdates = !!$('#extensions_notify_updates').prop('checked');
    saveSettingsDebounced();

    if (extension_settings.notifyUpdates) {
        checkForExtensionUpdates(true);
    }
}

/**
 * Connects to the Extras API.
 * @param {string} baseUrl Extras API base URL
 * @returns {Promise<void>}
 */
async function connectToApi(baseUrl) {
    if (!baseUrl) {
        return;
    }

    const url = new URL(baseUrl);
    url.pathname = '/api/modules';

    try {
        const getExtensionsResult = await doExtrasFetch(url);

        if (getExtensionsResult.ok) {
            const data = await getExtensionsResult.json();
            modules = data.modules;
            await activateExtensions();
            await eventSource.emit(event_types.EXTRAS_CONNECTED, modules);
        }

        updateStatus(getExtensionsResult.ok);
    } catch {
        updateStatus(false);
    }
}

/**
 * Updates the status of Extras API connection.
 * @param {boolean} success Whether the connection was successful
 */
function updateStatus(success) {
    connectedToApi = success;
    const _text = success ? t`Connected to API` : t`Could not connect to API`;
    const _class = success ? 'success' : 'failure';
    $('#extensions_status').text(_text);
    $('#extensions_status').attr('class', _class);
}

/**
 * Adds a CSS file for an extension.
 * @param {string} name Extension name
 * @param {object} manifest Extension manifest
 * @returns {Promise<void>} When the CSS is loaded
 */
function addExtensionStyle(name, manifest) {
    if (!manifest.css) {
        return Promise.resolve();
    }

    const url = getExtensionAssetUrl(name, manifest.css);
    const id = sanitizeSelector(`${name}-css`);

    return loadStylesheetAsync(url, { id }).then(() => undefined);
}

/**
 * Loads a JS file for an extension.
 * @param {string} name Extension name
 * @param {object} manifest Extension manifest
 * @returns {Promise<void>} When the script is loaded
 */
function addExtensionScript(name, manifest) {
    if (!manifest.js) {
        return Promise.resolve();
    }

    // SillyBunny: the bare URL (resolved through the import map when active) keeps the entry module and the files that import it on one module instance.
    const url = buildExtensionModuleUrl(name, manifest.js);
    const resolvedUrl = resolveModuleUrlThroughImportMap(url);
    const id = sanitizeSelector(`${name}-js`);

    // SillyBunny: share in-flight loads, resolve already-loaded scripts immediately, and remove failed tags so retries can reload.
    const existingPromise = inFlightExtensionScripts.get(id);
    if (existingPromise) {
        return existingPromise;
    }

    const existingScript = document.getElementById(id);
    if (existingScript && existingScript.tagName?.toUpperCase?.() === 'SCRIPT') {
        return Promise.resolve();
    }

    let settled = false;
    const loadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.id = id;
        script.type = 'module';
        script.src = resolvedUrl;
        script.async = true;
        script.onerror = function (err) {
            if (settled) {
                return;
            }
            settled = true;
            inFlightExtensionScripts.delete(id);
            if (typeof script.remove === 'function') {
                script.remove();
            } else {
                script.parentNode?.removeChild?.(script);
            }
            reject(createExtensionScriptLoadError(name, url, err));
        };
        script.onload = function () {
            if (settled) {
                return;
            }
            settled = true;
            if (script.dataset) {
                script.dataset.sbLoaded = 'true';
            }
            inFlightExtensionScripts.delete(id);
            resolve();
        };
        try {
            document.body.appendChild(script);
        } catch (err) {
            if (!settled) {
                settled = true;
                inFlightExtensionScripts.delete(id);
                reject(createExtensionScriptLoadError(name, url, err));
            }
        }
    });

    if (!settled) {
        inFlightExtensionScripts.set(id, loadPromise);
    }

    return loadPromise;
}

/**
 * Adds a localization data for an extension.
 * @param {string} name Extension name
 * @param {object} manifest Manifest object
 */
function addExtensionLocale(name, manifest) {
    // No i18n data in the manifest
    if (!manifest.i18n || typeof manifest.i18n !== 'object') {
        return Promise.resolve();
    }

    const currentLocale = getCurrentLocale();
    const localeFile = manifest.i18n[currentLocale];

    // Manifest doesn't provide a locale file for the current locale
    if (!localeFile) {
        return Promise.resolve();
    }

    return fetch(getExtensionAssetUrl(name, localeFile))
        .then(async response => {
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const data = await response.json();

            if (data && typeof data === 'object') {
                addLocaleData(currentLocale, data);
            }
        })
        .catch(err => {
            console.log('Could not load extension locale data for ' + name, err);
        });
}

/**
 * Generates HTML string for displaying an extension in the UI.
 *
 * @param {string} name - The name of the extension.
 * @param {object} manifest - The manifest of the extension.
 * @param {boolean} isActive - Whether the extension is active or not.
 * @param {boolean} isDisabled - Whether the extension is disabled or not.
 * @param {boolean} isExternal - Whether the extension is external or not.
 * @param {string} checkboxClass - The class for the checkbox HTML element.
 * @return {string} - The HTML string that represents the extension.
 */
function generateExtensionHtml(name, manifest, isActive, isDisabled, isExternal, checkboxClass) {
    function getExtensionIcon() {
        const type = getExtensionType(name);
        switch (type) {
            case 'global':
                return '<i class="fa-sm fa-fw fa-solid fa-server" data-i18n="[title]ext_type_global" title="This is a global extension, available for all users."></i>';
            case 'local':
                return '<i class="fa-sm fa-fw fa-solid fa-user" data-i18n="[title]ext_type_local" title="This is a local extension, available only for you."></i>';
            case 'core':
                return '<i class="fa-sm fa-fw fa-solid fa-cube" title="This is a SillyBunny core extension. It cannot be deleted and can be disabled."></i>';
            case 'bundled':
                return '<i class="fa-sm fa-fw fa-solid fa-box-archive" title="This is a bundled third-party extension. It cannot be deleted or updated, and can be disabled."></i>';
            case 'system':
                return '<i class="fa-sm fa-fw fa-solid fa-cog" data-i18n="[title]ext_type_system" title="This is a built-in extension. It cannot be deleted and can be disabled."></i>';
            default:
                return '<i class="fa-sm fa-fw fa-solid fa-question" title="Unknown extension type."></i>';
        }
    }

    const isUserAdmin = isAdmin();
    const extensionIcon = getExtensionIcon();
    const displayName = manifest.display_name;
    const displayVersion = manifest.version || '';
    const extensionHomePage = getExtensionHomePage(manifest);
    const externalId = name.replace('third-party', '');
    // SillyBunny: escape extension identifiers and metadata before interpolating into HTML attributes or text.
    const escapedName = escapeHtml(name);
    const escapedExternalId = escapeHtml(externalId);
    const escapedDisplayName = escapeHtml(displayName);
    const escapedDisplayVersion = escapeHtml(displayVersion);
    let originHtml = '';
    if (isExternal) {
        originHtml = extensionHomePage
            ? `<a href="${escapeHtml(extensionHomePage)}" target="_blank" rel="noopener noreferrer">`
            : '<a>';
    }

    let toggleElement = isActive || isDisabled ?
        `<input type="checkbox" title="${escapeHtml(t`Click to toggle`)}" data-name="${escapedName}" class="sb-switch ${isActive ? 'toggle_disable' : 'toggle_enable'} ${checkboxClass}" ${isActive ? 'checked' : ''}>` :
        `<input type="checkbox" title="Cannot enable extension" data-name="${escapedName}" class="sb-switch extension_missing ${checkboxClass}" disabled>`;
    // SillyBunny: retain native checked state and identify each switch by its extension's name.
    toggleElement = toggleElement.replace('<input ', `<input role="switch" aria-label="${escapedDisplayName}" `);

    let deleteButton = isExternal ? `<button class="btn_delete menu_button" data-name="${escapedExternalId}" data-i18n="[title]Delete" title="Delete"><i class="fa-fw fa-solid fa-trash-can"></i></button>` : '';
    let cleanButton = isExternal && hasExtensionHook(externalId, 'clean') ? `<button class="btn_clean menu_button" data-name="${escapedExternalId}" data-i18n="[title]Clean extension data" title="Clean extension data"><i class="fa-fw fa-solid fa-broom"></i></button>` : '';
    let reinstallButton = isExternal ? `<button class="btn_reinstall menu_button" data-name="${escapedExternalId}" data-i18n="[title]Reinstall" title="Reinstall"><i class="fa-fw fa-solid fa-rotate-right"></i></button>` : '';
    let updateButton = isExternal ? `<button class="btn_update menu_button displayNone" data-name="${escapedExternalId}" title="Update available"><i class="fa-solid fa-download fa-fw"></i></button>` : '';
    let moveButton = isExternal && isUserAdmin ? `<button class="btn_move menu_button" data-name="${escapedExternalId}" data-i18n="[title]Move" title="Move"><i class="fa-solid fa-folder-tree fa-fw"></i></button>` : '';
    let branchButton = isExternal && isUserAdmin ? `<button class="btn_branch menu_button" data-name="${escapedExternalId}" data-i18n="[title]Switch branch" title="Switch branch"><i class="fa-solid fa-code-branch fa-fw"></i></button>` : '';
    let modulesInfo = '';

    if (isActive && Array.isArray(manifest.optional)) {
        const optional = new Set(manifest.optional);
        modules.forEach(x => optional.delete(x));
        if (optional.size > 0) {
            // SillyBunny: module names are escaped as text, in place of passing through a sanitizer that keeps markup.
            const optionalString = escapeHtml([...optional].join(', '));
            modulesInfo = '<div class="extension_modules">' + t`Optional modules:` + ` <span class="optional">${optionalString}</span></div>`;
        }
    } else if (!isDisabled) { // Neither active nor disabled
        const requirements = new Set(manifest.requires);
        modules.forEach(x => requirements.delete(x));
        if (requirements.size > 0) {
            // SillyBunny: module names are escaped as text, in place of passing through a sanitizer that keeps markup.
            const requirementsString = escapeHtml([...requirements].join(', '));
            modulesInfo = `<div class="extension_modules">Missing modules: <span class="failure">${requirementsString}</span></div>`;
        }
    }

    // if external, wrap the name in a link to the repo

    let extensionHtml = `
        <!-- SillyBunny: retain delegated controls while sharing preference-row geometry. -->
        <div class="extension_block ds-row ds-row-switch" data-name="${escapedExternalId}">
            <div class="extension_icon">
                ${extensionIcon}
            </div>
            <div class="extension_text_block ds-row-text">
                ${originHtml}
                <span class="${isActive ? 'extension_enabled' : isDisabled ? 'extension_disabled' : 'extension_missing'}">
                    <span class="extension_name">${escapedDisplayName}</span>
                    <span class="extension_version">${escapedDisplayVersion}</span>
                    ${modulesInfo}
                </span>
                ${isExternal ? '</a>' : ''}
                <div class="extension_actions flex-container alignItemsCenter">${updateButton}${branchButton}${moveButton}${cleanButton}${reinstallButton}${deleteButton}</div>
            </div>
            <div class="extension_toggle ds-row-suffix">
                ${toggleElement}
            </div>
        </div>`;

    return extensionHtml;
}

function getExtensionDedupKey(name) {
    return normalizeExtensionBootId(name);
}

/**
 * Gets extension data and generates the corresponding HTML for displaying the extension.
 *
 * @param {Array} extension - An array where the first element is the extension name and the second element is the extension manifest.
 * @return {object} - An object with 'isExternal' indicating whether the extension is external, and 'extensionHtml' for the extension's HTML string.
 */
function getExtensionData(extension) {
    const name = extension[0];
    const manifest = extension[1];
    const isActive = activeExtensions.has(name);
    const isDisabled = isExtensionDisabled(name);
    const isExternal = isExternalExtension(name);

    const checkboxClass = isDisabled ? 'checkbox_disabled' : '';

    const extensionHtml = generateExtensionHtml(name, manifest, isActive, isDisabled, isExternal, checkboxClass);

    return { isExternal, extensionHtml, name, dedupeKey: getExtensionDedupKey(name) };
}


/**
 * Gets the module information to be displayed.
 *
 * @return {string} - The HTML string for the module information.
 */
function getModuleInformation() {
    let moduleInfo = modules.length ? `<p>${DOMPurify.sanitize(modules.join(', '))}</p>` : '<p class="failure">' + t`Not connected to the API!` + '</p>';
    return `
        <h3>` + t`Modules provided by your Extras API:` + `</h3>
        ${moduleInfo}
    `;
}

/**
 * Generates HTML for the extension load errors.
 * @returns {string} HTML string containing the errors that occurred while loading extensions.
 */
function getExtensionLoadErrorsHtml() {
    if (extensionLoadErrors.size === 0) {
        return '';
    }

    const container = document.createElement('div');
    container.classList.add('info-block', 'error');

    for (const error of extensionLoadErrors) {
        const errorElement = document.createElement('div');
        errorElement.textContent = error;
        container.appendChild(errorElement);
    }

    return container.outerHTML;
}

/**
 * Generates the HTML strings for all extensions and displays them in a full-screen popup.
 */
export async function showExtensionsDetails() { // SillyBunny: exported for a notification that a load of the page has kept.
    const abortController = new AbortController();
    let popupPromise;
    try {
        // SillyBunny: load manager presentation only when its Window is requested.
        const { adaptExtensionsManager, loadExtensionsManagerStyles } = await import('./sillybunny-editor/adapters/extensions-manager-dialog.js');
        await loadExtensionsManagerStyles();
        // If we are updating an extension, the "old" popup is still active. We should close that.
        let initialScrollTop = 0;
        const oldPopup = Popup.util.popups.find(popup => popup.content.querySelector('.extensions_info'));
        if (oldPopup) {
            initialScrollTop = oldPopup.content.scrollTop;
            await oldPopup.completeCancelled();
        }
        const htmlErrors = getExtensionLoadErrorsHtml();
        const htmlDefault = $('<div class="marginBot10"><h3>' + t`Built-in Extensions:` + '</h3></div>');

        const htmlExternal = $(`<div class="marginBot10">
            <div class="flex-container alignitemscenter spaceBetween flexnowrap marginBot10">
                <h3 class="margin0">${t`Installed Extensions:`}</h3>
                <div class="flex-container third_party_toolbar"></div>
            </div>
        </div>`);

        const htmlLoading = $(`<div class="flex-container alignItemsCenter justifyCenter marginTop10 marginBot5">
            ${spinnerMarkup(t`Loading third-party extensions`)}
            <span>` + t`Loading third-party extensions... Please wait...` + `</span>
        </div>`);
        // SillyBunny: keep the loading state inside the installed-extension group.
        htmlLoading.addClass('extensions_loading');

        htmlExternal.append(htmlLoading);

        const sortOrderKey = 'extensions_sortByName';
        const sortByName = accountStorage.getItem(sortOrderKey) === 'true';
        const sortFn = sortByName ? sortManifestsByName : sortManifestsByOrder;
        const extensions = Object.entries(manifests).sort((a, b) => sortFn(a[1], b[1])).map(getExtensionData);
        const renderedExtensions = new Set();
        let extensionsToToggle = [];

        extensions.forEach(value => {
            const { isExternal, extensionHtml, name, dedupeKey } = value;
            if (renderedExtensions.has(dedupeKey)) {
                console.warn(`[Extensions] Skipping duplicate extension block for "${name}"`);
                return;
            }

            renderedExtensions.add(dedupeKey);
            const container = isExternal ? htmlExternal : htmlDefault;
            container.append(extensionHtml);
        });

        const html = $('<div></div>')
            .addClass('extensions_info')
            .append(htmlErrors)
            .append(htmlDefault)
            .append(htmlExternal)
            .append(getModuleInformation());

        // SillyBunny: mark the existing title for the shared Window header adapter.
        const popupHeader = $('<header class="sb-popup-dialog-header"></header>')
            .append($('<h2 class="sb-dialog__title"></h2>').text(t`Extensions`));

        let extensionsPresentation;
        {
            const updateAction = async (force) => {
                requiresReload = true;
                await autoUpdateExtensions(force);
                await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            };

            const updateAllButton = document.createElement('button');
            updateAllButton.classList.add('menu_button', 'menu_button_icon');
            updateAllButton.textContent = t`Update all`;
            updateAllButton.addEventListener('click', () => updateAction(true));

            const updateEnabledOnlyButton = document.createElement('button');
            updateEnabledOnlyButton.classList.add('menu_button', 'menu_button_icon');
            updateEnabledOnlyButton.textContent = t`Update enabled`;
            updateEnabledOnlyButton.addEventListener('click', () => updateAction(false));

            const toggleAllExtensionsButton = document.createElement('div');
            toggleAllExtensionsButton.classList.add('menu_button', 'menu_button_icon');
            toggleAllExtensionsButton.title = t`Bulk toggle third-party extensions.`;
            toggleAllExtensionsButton.innerHTML = `
                <span>${t`Toggle extensions`}</span>
                <div class="fa-solid fa-circle-info opacity50p"></div>
            `;

            const restoreBulkToggledExtensionsButton = document.createElement('div');
            restoreBulkToggledExtensionsButton.classList.add('menu_button', 'menu_button_icon', 'fa-solid', 'fa-arrow-right-rotate', 'displayNone');
            restoreBulkToggledExtensionsButton.title = t`Restore toggled extensions.\n\nIt does not restore extensions toggled individually.`;

            toggleAllExtensionsButton.addEventListener('click', () => {
                extensionsToToggle = onToggleAllExtensions(extensionsToToggle, htmlExternal);

                for (const extension of extensionsToToggle) {
                    const { name } = extension;

                    // SillyBunny: the extension name is escaped before it enters the selector.
                    htmlExternal
                        .find(`.extension_block[data-name="${escapeCssAttributeValue(name.replace('third-party', ''))}"] .extension_toggle input`)
                        .off('click')
                        .one('click', () => {
                            extensionsToToggle = extensionsToToggle.filter(ext => ext.name !== name);
                        });
                }

                const restoreButtonHandler = extensionsToToggle.length > 0 ? 'remove' : 'add';

                restoreBulkToggledExtensionsButton.classList[restoreButtonHandler]('displayNone');
            });

            restoreBulkToggledExtensionsButton.addEventListener('click', () => {
                for (const extension of extensionsToToggle) {
                    const { name } = extension;
                    const isDisabled = isExtensionDisabled(name);

                    // SillyBunny: the extension name is escaped before it enters the selector.
                    htmlExternal
                        .find(`.extension_block[data-name="${escapeCssAttributeValue(name.replace('third-party', ''))}"] .extension_toggle input`)
                        .prop('checked', !isDisabled)
                        .toggleClass('toggle_enable', isDisabled)
                        .toggleClass('toggle_disable', !isDisabled)
                        .toggleClass('checkbox_disabled', isDisabled);
                }

                extensionsToToggle = [];
                restoreBulkToggledExtensionsButton.classList.add('displayNone');
            });

            // SillyBunny: preserve sort/update behavior while moving controls to the shared frame header.
            const sortOrderButton = document.createElement('button');
            sortOrderButton.classList.add('menu_button', 'menu_button_icon');
            sortOrderButton.textContent = sortByName ? t`Sort: Display Name` : t`Sort: Loading Order`;
            sortOrderButton.addEventListener('click', async () => {
                abortController.abort();
                accountStorage.setItem(sortOrderKey, sortByName ? 'false' : 'true');
                await showExtensionsDetails();
            });

            htmlExternal.find('.third_party_toolbar').append(restoreBulkToggledExtensionsButton, toggleAllExtensionsButton);
            html.prepend(popupHeader);
            // SillyBunny: move extension controls into shared Window chrome without replacing their handlers.
            extensionsPresentation = adaptExtensionsManager(html, {
                updateAllButton,
                updateEnabledOnlyButton,
                sortOrderButton,
                sortByName,
                toggleAllExtensionsButton,
                restoreBulkToggledExtensionsButton,
            });
        }

        let waitingForSave = false;

        const popup = new Popup(html, POPUP_TYPE.TEXT, '', {
            okButton: t`Close`,
            customButtons: [],
            allowVerticalScrolling: true,
            // SillyBunny: the Extensions manager needs a full-height scrolling surface.
            tier: 'window',
            size: 'fill',
            ...extensionsPresentation,
            onClosing: async () => {
                if (waitingForSave) {
                    return false;
                }

                waitingForSave = true;
                let toast = null;
                // SillyBunny: always reset waitingForSave and clear the toast so a save failure never traps the modal open.
                try {
                    for (const extension of extensionsToToggle) {
                        const { name, toggleHandler, enable } = extension;
                        const isDisabled = isExtensionDisabled(name);

                        try {
                            if (isDisabled && !enable) continue;
                            if (!isDisabled && enable) continue;

                            await toggleHandler(name, false);
                        } catch (error) {
                            console.error(`Could not toggle extension ${name}:`, error);
                            toastr.error(t`Could not toggle extension ${name}. See console for details`);
                        }
                    }

                    if (stateChanged) {
                        toast = toastr.info(t`The page will be reloaded shortly...`, t`Extensions state changed`);
                        let saved = false;
                        try {
                            // saveSettings catches its own errors and resolves false, so the result is the only failure signal.
                            saved = await saveSettings(0, { returnResult: true }) === true;
                        } catch (error) {
                            console.error('Could not save extension settings:', error);
                        }

                        if (saved) {
                            stateChanged = false;
                            requiresReload = true;
                        } else {
                            requiresReload = false;
                            toastr.error(t`Could not save extension settings. See console for details`);
                        }
                    }
                } finally {
                    if (toast) {
                        toastr.clear(toast);
                    }
                    waitingForSave = false;
                }

                return true;
            },
        });
        popup.dlg.setAttribute('aria-label', t`Extensions`);
        popupPromise = popup.show();
        popup.content.scrollTop = initialScrollTop;
        checkForUpdatesManual(sortFn, abortController.signal).finally(() => htmlLoading.remove());
    } catch (error) {
        toastr.error(t`Error loading extensions. See browser console for details.`);
        console.error(error);
    }
    if (popupPromise) {
        await popupPromise;
        abortController.abort();
    }
    if (requiresReload) {
        location.reload();
    }
}

/**
 * Handles the click event for the update button of an extension.
 * This function makes a POST request to '/api/extensions/update' with the extension's name.
 * If the extension is already up to date, it displays a success message.
 * If the extension is not up to date, it updates the extension and displays a success message with the new commit hash.
 */
async function onUpdateClick() {
    const isCurrentUserAdmin = isAdmin();
    const extensionName = $(this).data('name');
    const isGlobal = getExtensionType(extensionName) === 'global';
    if (isGlobal && !isCurrentUserAdmin) {
        toastr.error(t`You don't have permission to update global extensions.`);
        return;
    }

    const icon = $(this).find('i');
    setIconBusy(icon[0], true); // SillyBunny: the shared spinner in place of a spinning glyph
    try {
        await updateExtension(extensionName, false);
    } finally {
        setIconBusy(icon[0], false);
    }
}

/**
 * Updates a third-party extension via the API.
 * @param {string} extensionName Extension folder name
 * @param {boolean} quiet If true, don't show a success message
 * @param {number?} timeout Timeout in milliseconds to wait for the update to complete. If null, no timeout is set.
 */
async function updateExtension(extensionName, quiet, timeout = null) {
    try {
        const signal = timeout ? AbortSignal.timeout(timeout) : undefined;
        const response = await fetch('/api/extensions/update', {
            method: 'POST',
            signal: signal,
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName,
                global: getExtensionType(extensionName) === 'global',
            }),
        });

        if (!response.ok) {
            const text = await response.text();
            toastr.error(text || response.statusText, t`Extension update failed`, { timeOut: 5000 });
            console.error('Extension update failed', response.status, response.statusText, text);
            return;
        }

        const data = await response.json();
        withdrawNotice(`extension-update:${extensionName}`); // SillyBunny: the server answered this time.

        if (!quiet) {
            void showExtensionsDetails();
        }

        if (data.isUpToDate) {
            if (!quiet) {
                toastr.success(t`Extension is already up to date`);
            }
        } else {
            const fullExtensionName = extensionName.startsWith('third-party') ? extensionName : `third-party${extensionName}`;
            await callExtensionHook(fullExtensionName, 'update');
            // SillyBunny: an automatic update runs during the start, so the message keeps its Reload button in the notification centre.
            raiseReloadNotice(extensionName, name => t`Extension ${name} updated to ${data.shortCommitHash}`);
        }
    } catch (error) {
        console.error('Extension update error:', error);
        // SillyBunny: an update that the user started says why it ended. An automatic one would raise a message for each extension of an offline start.
        if (!quiet) raiseNotice(`extension-update:${extensionName}`, { type: 'error', title: t`Extension update failed`, text: t`Check the server connection, then update “${extensionName.replace(/^\//, '')}” again`, from: { extension: extensionName.replace(/^(?:third-party)?\/?/, 'third-party/') } });
    }
}

// SillyBunny: exported so Bundled Extras confirms a removal exactly as the Extensions panel does.
/**
 * Asks the user to confirm the deletion of an extension, then deletes it.
 * Creates a popup for the user to confirm before delete.
 * If the extension has a clean hook, the user can optionally run it before delete.
 * @param {string} extensionName Name of the extension
 */
export async function confirmAndDeleteExtension(extensionName) {
    const isCurrentUserAdmin = isAdmin();
    const isGlobal = getExtensionType(extensionName) === 'global';
    if (isGlobal && !isCurrentUserAdmin) {
        toastr.error(t`You don't have permission to delete global extensions.`);
        return;
    }

    const hasCleanHook = hasExtensionHook(extensionName, 'clean');
    const customInputs = hasCleanHook ? [{
        id: 'extension_delete_cleanup',
        label: t`Also clean up extension data`,
        type: 'checkbox',
        defaultState: false,
    }] : [];
    const popup = new Popup(t`Are you sure you want to delete ${escapeHtml(extensionName)}?`, POPUP_TYPE.CONFIRM, '', { customInputs, /* SillyBunny: names the response with a verb (confirmVerb). */ ...confirmVerb(t`Delete`, { destructive: true }) });
    const confirmation = await popup.show();
    if (confirmation === POPUP_RESULT.AFFIRMATIVE) {
        const shouldClean = hasCleanHook && Boolean(popup.inputResults?.get('extension_delete_cleanup'));
        await deleteExtension(extensionName, shouldClean);
    }
}

/**
 * Handles the click event for the delete button of an extension.
 * This function makes a POST request to '/api/extensions/delete' with the extension's name.
 * If the extension is deleted, it displays a success message.
 */
async function onDeleteClick() {
    // SillyBunny: the panel and Bundled Extras share one confirm-and-delete path.
    await confirmAndDeleteExtension($(this).data('name'));
}

/**
 * Handles the click event for the clean button of an extension.
 */
async function onCleanClick() {
    const extensionName = $(this).data('name');

    // SillyBunny: names the response with a verb (confirmVerb).
    const confirmation = await Popup.show.confirm(t`Clean extension data`, t`Are you sure you want to clean up data for ${escapeHtml(extensionName)}? This action cannot be undone.`, confirmVerb(t`Delete`, { destructive: true }));
    if (!confirmation) {
        return;
    }

    await cleanExtension(extensionName);
}

/**
 * Runs an extension clean hook.
 * @param {string} extensionName Extension name
 * @returns {Promise<void>}
 */
async function cleanExtension(extensionName) {
    const fullExtensionName = getFullExtensionName(extensionName);
    await callExtensionHook(fullExtensionName, 'clean');
    await saveSettings();
    toastr.success(t`Extension ${extensionName} data cleaned`);
    delay(1000).then(() => location.reload());
}

async function onReinstallClick() {
    // SillyBunny: a block without a name reads as '' so the string helpers below cannot throw on a number or undefined.
    const extensionName = String($(this).data('name') ?? '');
    const isCurrentUserAdmin = isAdmin();
    const isGlobal = getExtensionType(extensionName) === 'global';
    if (isGlobal && !isCurrentUserAdmin) {
        toastr.error(t`You don't have permission to reinstall global extensions`); // SillyBunny: no trailing period, by DESIGN.md
        return;
    }

    // SillyBunny: resolve third-party manifest keys regardless of whether the button passed a leading slash or full name.
    const fullExtensionName = Object.hasOwn(manifests, extensionName)
        ? extensionName
        : extensionName.startsWith('third-party/')
            ? extensionName
            : extensionName.startsWith('/')
                ? getFullExtensionName(extensionName)
                : `third-party/${extensionName}`;
    const apiExtensionName = fullExtensionName.startsWith('third-party/')
        ? fullExtensionName.slice('third-party/'.length)
        : extensionName.replace(/^\/+/, '');

    // Get the extension manifest to retrieve the repo URL
    // SillyBunny: manifests are keyed by the full extension name.
    const manifest = manifests[fullExtensionName];
    if (!manifest) {
        toastr.error(t`Cannot find extension manifest for ${extensionName}`);
        return;
    }

    // SillyBunny: validate the repository URL protocol via getExtensionHomePage and escape popup HTML interpolation.
    const repoUrl = getExtensionHomePage(manifest);
    if (!repoUrl) {
        toastr.error(t`Cannot find repository URL for ${extensionName}`);
        return;
    }

    // Confirm with user
    const confirmation = await callGenericPopup(
        t`This will delete and reinstall ${escapeHtml(extensionName)} from ${escapeHtml(repoUrl)}. Any local changes will be lost. Continue?`,
        POPUP_TYPE.CONFIRM,
        '',
        // SillyBunny: names the response with a verb (confirmVerb).
        confirmVerb(t`Continue`, { destructive: true }),
    );

    if (confirmation !== POPUP_RESULT.AFFIRMATIVE) {
        return;
    }

    try {
        // Delete the extension
        // SillyBunny: capitalisation by DESIGN.md
        toastr.info(t`Deleting ${extensionName}…`, t`Reinstalling extension`);
        await callExtensionHook(fullExtensionName, 'delete');

        const deleteResponse = await fetch('/api/extensions/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName: apiExtensionName,
                global: isGlobal,
            }),
        });

        if (!deleteResponse.ok) {
            const text = await deleteResponse.text();
            throw new Error(text || deleteResponse.statusText);
        }

        // Reinstall the extension
        // SillyBunny: capitalisation by DESIGN.md
        toastr.info(t`Installing ${extensionName}…`, t`Reinstalling extension`);
        const installed = await installExtension(repoUrl, isGlobal);
        if (!installed) {
            throw new Error(t`Extension installation failed`);
        }

        toastr.success(t`Extension ${extensionName} reinstalled successfully`);
        delay(1000).then(() => location.reload());
    } catch (error) {
        console.error('Reinstall failed:', error);
        // SillyBunny: capitalisation by DESIGN.md
        toastr.error(t`Failed to reinstall ${extensionName}: ${error.message}`, t`Reinstall failed`);
    }
}

async function onBranchClick() {
    const extensionName = $(this).data('name');
    const isCurrentUserAdmin = isAdmin();
    const isGlobal = getExtensionType(extensionName) === 'global';
    if (isGlobal && !isCurrentUserAdmin) {
        toastr.error(t`You don't have permission to switch branch.`);
        return;
    }

    let newBranch = '';

    // SillyBunny: load the dialog adapter on demand to keep startup free of dialog-only code.
    const [branches, adapter] = await Promise.all([
        getExtensionBranches(extensionName, isGlobal),
        importOrReport(import('./sillybunny-editor/adapters/misc-dialogs.js'), 'the dialog'),
    ]);
    if (!adapter) return;
    const { switchBranchOptions } = adapter;
    const selectElement = document.createElement('select');
    selectElement.classList.add('text_pole', 'wide100p');
    selectElement.addEventListener('change', function () {
        newBranch = this.value;
    });
    for (const branch of branches) {
        const option = document.createElement('option');
        option.value = branch.name;
        option.textContent = `${branch.name} (${branch.commit}) [${branch.label}]`;
        option.selected = branch.current;
        selectElement.appendChild(option);
    }

    const popup = new Popup(selectElement, POPUP_TYPE.CONFIRM, '', {
        // SillyBunny: mirror the native branch select in a searchable dialog row.
        ...switchBranchOptions(selectElement),
        okButton: t`Switch`,
        cancelButton: t`Cancel`,
    });
    const popupResult = await popup.show();

    if (!popupResult || !newBranch) {
        return;
    }

    await switchExtensionBranch(extensionName, isGlobal, newBranch);
}

async function onMoveClick() {
    const extensionName = $(this).data('name');
    const isCurrentUserAdmin = isAdmin();
    const isGlobal = getExtensionType(extensionName) === 'global';
    if (isGlobal && !isCurrentUserAdmin) {
        toastr.error(t`You don't have permission to move extensions.`);
        return;
    }

    const source = getExtensionType(extensionName);
    const destination = source === 'global' ? 'local' : 'global';

    const confirmationHeader = t`Move extension`;
    // SillyBunny: escape extensionName before Popup.show.confirm renders HTML.
    const escapedExtensionName = escapeHtml(extensionName);
    const confirmationText = source == 'global'
        ? t`Are you sure you want to move ${escapedExtensionName} to your local extensions? This will make it available only for you.`
        : t`Are you sure you want to move ${escapedExtensionName} to the global extensions? This will make it available for all users.`;

    // SillyBunny: names the response with a verb (confirmVerb).
    const confirmation = await Popup.show.confirm(confirmationHeader, confirmationText, confirmVerb(t`Move`));

    if (!confirmation) {
        return;
    }

    const button = this;
    const icon = $(this).find('i')[0];
    if (button instanceof HTMLButtonElement) {
        button.disabled = true;
    }
    setIconBusy(icon, true); // SillyBunny: the shared spinner in place of a spinning glyph
    try {
        await moveExtension(extensionName, source, destination);
    } finally {
        // SillyBunny: always clear the busy spinner and re-enable the button when moving completes or fails.
        setIconBusy(icon, false);
        if (button instanceof HTMLButtonElement) {
            button.disabled = false;
        }
    }
}

/**
 * Moves an extension via the API.
 * @param {string} extensionName Extension name
 * @param {string} source Source type
 * @param {string} destination Destination type
 * @returns {Promise<void>}
 */
async function moveExtension(extensionName, source, destination) {
    try {
        const result = await fetch('/api/extensions/move', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName,
                source,
                destination,
            }),
        });

        if (!result.ok) {
            const text = await result.text();
            toastr.error(text || result.statusText, t`Extension move failed`, { timeOut: 5000 });
            console.error('Extension move failed', result.status, result.statusText, text);
            return;
        }

        toastr.success(t`Extension ${extensionName} moved.`);
        await loadExtensionSettings({}, false, false);
        void showExtensionsDetails();
    } catch (error) {
        console.error('Error:', error);
    }
}

/**
 * Deletes an extension via the API.
 * @param {string} extensionName Extension name to delete, with or without the leading 'third-party/'
 * @param {boolean} [shouldClean=false] Whether to also run the 'clean' hook before deleting
 * @returns {Promise<boolean>} True if the extension was deleted
 */
export async function deleteExtension(extensionName, shouldClean = false) {
    const folderName = getExtensionFolder(extensionName);
    const fullExtensionName = `third-party/${folderName}`;

    if (shouldClean) {
        await callExtensionHook(fullExtensionName, 'clean');
    }

    await callExtensionHook(fullExtensionName, 'delete');

    try {
        const response = await fetch('/api/extensions/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName: folderName,
                global: getExtensionType(fullExtensionName) === 'global',
            }),
        });
        if (!response.ok) {
            throw new Error(await response.text() || response.statusText);
        }
    } catch (error) {
        console.error('Extension deletion failed:', error);
        toastr.error(t`Extension ${folderName} could not be deleted. See the browser console for details.`);
        return false;
    }

    // Delete or clean might have updated settings, which could race with the page reload, so we'll force save here
    await saveSettings();

    toastr.success(t`Extension ${folderName} deleted`);
    delay(1000).then(() => location.reload());
    return true;
}

/**
 * Fetches the version details of a specific extension.
 *
 * @param {string} extensionName - The name of the extension.
 * @param {AbortSignal} [abortSignal] - The signal to abort the operation.
 * @return {Promise<object>} - An object containing the extension's version details.
 * This object includes the currentBranchName, currentCommitHash, isUpToDate, and remoteUrl.
 * @throws {error} - If there is an error during the fetch operation, it logs the error to the console.
 */
async function getExtensionVersion(extensionName, abortSignal) {
    try {
        const response = await fetch('/api/extensions/version', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName,
                global: getExtensionType(extensionName) === 'global',
            }),
            signal: abortSignal,
        });

        // SillyBunny: a failed version request reads as unknown, so an error body is not parsed as a version.
        if (!response.ok) {
            return undefined;
        }

        const data = await response.json();
        return data;
    } catch (error) {
        console.error('Error:', error);
    }
}

/**
 * Gets the list of branches for a specific extension.
 * @param {string} extensionName The name of the extension
 * @param {boolean} isGlobal Whether the extension is global or not
 * @returns {Promise<ExtensionBranch[]>} List of branches for the extension
 * @typedef {object} ExtensionBranch
 * @property {string} name The name of the branch
 * @property {string} commit The commit hash of the branch
 * @property {boolean} current Whether this branch is the current one
 * @property {string} label The commit label of the branch
 */
async function getExtensionBranches(extensionName, isGlobal) {
    try {
        const response = await fetch('/api/extensions/branches', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName,
                global: isGlobal,
            }),
        });

        if (!response.ok) {
            const text = await response.text();
            toastr.error(text || response.statusText, t`Extension branches fetch failed`);
            console.error('Extension branches fetch failed', response.status, response.statusText, text);
            return [];
        }

        return await response.json();
    } catch (error) {
        console.error('Error:', error);
        return [];
    }
}

/**
 * Switches the branch of an extension.
 * @param {string} extensionName The name of the extension
 * @param {boolean} isGlobal If the extension is global
 * @param {string} branch Branch name to switch to
 * @returns {Promise<void>}
 */
async function switchExtensionBranch(extensionName, isGlobal, branch) {
    try {
        const response = await fetch('/api/extensions/switch', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName,
                branch,
                global: isGlobal,
            }),
        });

        if (!response.ok) {
            const text = await response.text();
            toastr.error(text || response.statusText, t`Extension branch switch failed`);
            console.error('Extension branch switch failed', response.status, response.statusText, text);
            return;
        }

        raiseReloadNotice(extensionName, name => t`Extension ${name} switched to ${branch}`); // SillyBunny: as above, with a Reload button.
        await loadExtensionSettings({}, false, false);
        void showExtensionsDetails();
    } catch (error) {
        console.error('Error:', error);
    }
}

/**
 * Installs a third-party extension via the API.
 * @param {string} url Extension repository URL
 * @param {boolean} global Is the extension global?
 * @param {string} [branch] Optional branch to install, if not provided the default branch will be used
 * @returns {Promise<boolean>} True if the extension was installed successfully, false otherwise
 */
export async function installExtension(url, global, branch = '') {
    try {
        const parsedUrl = new URL(url);
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            throw new Error('Invalid URL protocol');
        }

        // Normalize the URL (resolve relative paths, remove redundant segments, etc.)
        url = parsedUrl.href;
    } catch (error) {
        console.error('Invalid URL:', error);
        toastr.error(t`Only valid HTTP and HTTPS URLs are allowed.`, t`Invalid URL`);
        return false;
    }

    if (!isOfficialExtension(url)) {
        const extensionInstallationWarningKey = 'extensionInstallationWarningShown';
        if (accountStorage.getItem(extensionInstallationWarningKey)) {
            console.debug('Bypassed URL check for third-party extension (account preference).', url);
        } else {
            let dismissWarning = false;
            const confirmation = await Popup.show.confirm(
                t`Install a third-party extension?`,
                await renderTemplateAsync('thirdPartyExtensionWarning'),
                {
                    customInputs: [{ id: 'dontAskAgain', type: 'checkbox', label: t`Don't show this warning again`, defaultState: false }],
                    onClose: (popup) => {
                        if (!popup.result) {
                            return;
                        }
                        dismissWarning = Boolean(popup.inputResults?.get('dontAskAgain') ?? false);
                    },
                    okButton: t`Yes, install it`,
                    cancelButton: t`No, cancel`,
                },
            );
            if (!confirmation) {
                return false;
            }
            if (dismissWarning) {
                accountStorage.setItem(extensionInstallationWarningKey, '1');
            }
        }
    }

    console.debug('Extension installation started', url);

    toastr.info(t`Installing extension`, t`Please wait...`); // SillyBunny: a toast shows its text alone, so that says what happens.

    const request = await fetch('/api/extensions/install', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            url,
            global,
            branch,
        }),
    });

    if (!request.ok) {
        const text = await request.text();
        toastr.warning(text || request.statusText, t`Extension installation failed`, { timeOut: 5000 });
        console.error('Extension installation failed', request.status, request.statusText, text);
        // SillyBunny: report the result, so a caller can tell a failed install from a done one.
        return false;
    }

    const response = await request.json();
    toastr.success(t`Extension '${response.display_name}' by ${response.author} (version ${response.version}) has been installed successfully!`, t`Extension installation successful`);
    console.debug(`Extension "${response.display_name}" has been installed successfully at ${response.extensionPath}`);
    await loadExtensionSettings({}, false, false);
    await eventSource.emit(event_types.EXTENSION_SETTINGS_LOADED, response);

    if (response.folderName) {
        const extensionName = `third-party/${response.folderName}`;
        await callExtensionHook(extensionName, 'install');
    }

    return true;
}

/**
 * Loads extension settings from the app settings.
 * @param {object} settings App Settings
 * @param {boolean} versionChanged Is this a version change?
 * @param {boolean} enableAutoUpdate Enable auto-update
 * @param {object|null} [initialSettingsPayload=null] Raw /api/settings/get payload from startup
 */
export async function loadExtensionSettings(settings, versionChanged, enableAutoUpdate, initialSettingsPayload = null) {
    const persistedExtensionSettings = settings.extension_settings;
    const hasPersistedProcessedIds = Array.isArray(persistedExtensionSettings?.bundledOptInProcessedExtensions);
    const shouldInitializeProcessedIds = !bundledOptInSettingsLoaded && !hasPersistedProcessedIds;

    if (settings.extension_settings) {
        Object.assign(extension_settings, settings.extension_settings);
    }

    $('#extensions_url').val(extension_settings.apiUrl);
    $('#extensions_api_key').val(extension_settings.apiKey);
    $('#extensions_autoconnect').prop('checked', extension_settings.autoConnect);
    $('#extensions_notify_updates').prop('checked', extension_settings.notifyUpdates);

    // Activate offline extensions
    await eventSource.emit(event_types.EXTENSIONS_FIRST_LOAD);
    // SillyBunny: a failed discovery returns null and keeps the stored disabledExtensions list, in place of wiping it.
    const discoveredExtensions = await discoverExtensions();
    const discoverySucceeded = Array.isArray(discoveredExtensions);
    const extensions = discoverySucceeded ? discoveredExtensions : [];
    extensionNames = extensions.map(x => x.name);
    extensionTypes = Object.fromEntries(extensions.map(x => [x.name, x.type]));
    const inlineManifests = new Map();
    for (const ext of extensions) {
        if (ext?.name && ext.manifest && typeof ext.manifest === 'object') {
            inlineManifests.set(ext.name, ext.manifest);
        }
    }
    manifests = await getManifests(extensionNames, inlineManifests);

    // An extension without a loadable manifest cannot be used: drop it so state queries
    // and the extensions list do not report a ghost entry (e.g. leftover folder on disk)
    const namesWithoutManifest = extensionNames.filter(name => !Object.hasOwn(manifests, name));
    if (namesWithoutManifest.length) {
        console.warn('Ignoring extensions without a loadable manifest.json:', namesWithoutManifest);
        extensionNames = extensionNames.filter(name => Object.hasOwn(manifests, name));
        namesWithoutManifest.forEach(name => delete extensionTypes[name]);
    }

    // SillyBunny: skip pruning disabledExtensions and one-time migrations when discovery fails so transient errors never wipe user preferences.
    if (discoverySucceeded) {
        // Clean stale entries from disabledExtensions list
        const originalDisabledCount = extension_settings.disabledExtensions.length;
        extension_settings.disabledExtensions = extension_settings.disabledExtensions.filter(name => {
            // SillyBunny: normalized aliases survive third-party-to-bundled promotion.
            const exists = extensionNames.some(extensionName => areExtensionIdsEqual(name, extensionName));
            if (!exists) {
                console.log(`[Extensions] Removed stale disabled extension: ${name}`);
            }
            return exists;
        });
        const removedCount = originalDisabledCount - extension_settings.disabledExtensions.length;

        const unlockMigrationChanged = clearStaleLockedExtensionDisables();
        const bundledOptInChanged = applyBundledOptInDefaults({
            migrateLegacy: shouldInitializeProcessedIds,
            initializeProcessedIds: shouldInitializeProcessedIds,
        });

        if (unlockMigrationChanged || bundledOptInChanged || removedCount > 0) {
            saveSettingsDebounced();
        }
        bundledOptInSettingsLoaded = true;
    }

    scheduleExtensionAssetPrefetch();

    if (versionChanged && enableAutoUpdate) {
        await autoUpdateExtensions(false);
    }

    // SillyBunny: extension settings are injected by many independent modules,
    // so guard the shared settings columns against duplicate top-level drawers.
    observeExtensionSettingsDrawers();
    initialSettingsSnapshot = initialSettingsPayload && typeof initialSettingsPayload === 'object'
        ? initialSettingsPayload
        : null;
    try {
        await activateExtensions();
    } finally {
        initialSettingsSnapshot = null;
    }
    if (extension_settings.autoConnect && extension_settings.apiUrl) {
        connectToApi(extension_settings.apiUrl);
    }
}

export function doDailyExtensionUpdatesCheck() {
    setTimeout(() => {
        if (extension_settings.notifyUpdates) {
            checkForExtensionUpdates(false);
        }
    }, 1);
}

const concurrencyLimit = 5;
let activeRequestsCount = 0;
const versionCheckQueue = [];

function enqueueVersionCheck(fn) {
    return new Promise((resolve, reject) => {
        versionCheckQueue.push(() => fn().then(resolve).catch(reject));
        processVersionCheckQueue();
    });
}

function processVersionCheckQueue() {
    if (activeRequestsCount >= concurrencyLimit || versionCheckQueue.length === 0) {
        return;
    }
    activeRequestsCount++;
    const fn = versionCheckQueue.shift();
    fn().finally(() => {
        activeRequestsCount--;
        processVersionCheckQueue();
    });
}

/**
 * Performs a manual check for updates on all 3rd-party extensions.
 * @param {function} sortFn Sort function
 * @param {AbortSignal} abortSignal Signal to abort the operation
 * @returns {Promise<any[]>}
 */
async function checkForUpdatesManual(sortFn, abortSignal) {
    const promises = [];
    for (const id of Object.keys(manifests).filter(isExternalExtension).sort((a, b) => sortFn(manifests[a], manifests[b]))) {
        const externalId = id.replace('third-party', '');
        const promise = enqueueVersionCheck(async () => {
            try {
                const data = await getExtensionVersion(externalId, abortSignal);
                // SillyBunny: the extension id is escaped before it enters the selector.
                const extensionBlock = document.querySelector(`.extension_block[data-name="${escapeCssAttributeValue(externalId)}"]`);
                if (extensionBlock && data) {
                    if (data.isUpToDate === false) {
                        const buttonElement = extensionBlock.querySelector('.btn_update');
                        if (buttonElement) {
                            buttonElement.classList.remove('displayNone');
                        }
                        const nameElement = extensionBlock.querySelector('.extension_name');
                        if (nameElement) {
                            nameElement.classList.add('update_available');
                        }
                    }
                    let branch = data.currentBranchName;
                    let commitHash = data.currentCommitHash;
                    let origin = data.remoteUrl || getExtensionHomePage(manifests[id]);

                    const originLink = extensionBlock.querySelector('a');
                    if (originLink) {
                        try {
                            const url = new URL(origin);
                            if (!['https:', 'http:'].includes(url.protocol)) {
                                throw new Error('Invalid protocol');
                            }
                            originLink.href = url.href;
                            originLink.target = '_blank';
                            originLink.rel = 'noopener noreferrer';
                        } catch (error) {
                            console.log('Error setting origin link', originLink, error);
                        }
                    }

                    const versionElement = extensionBlock.querySelector('.extension_version');
                    // SillyBunny: a version reply without a branch or a hash adds no suffix, in place of printing "undefined".
                    if (versionElement && typeof branch === 'string' && typeof commitHash === 'string' && branch && commitHash) {
                        versionElement.textContent += ` (${branch}-${commitHash.substring(0, 7)})`;
                    }
                }
            } catch (error) {
                console.error('Error checking for extension updates', error);
            }
        });
        promises.push(promise);
    }
    return Promise.allSettled(promises);
}

/**
 * Checks if there are updates available for enabled 3rd-party extensions.
 * @param {boolean} force Skip nag check
 * @returns {Promise<any>}
 */
async function checkForExtensionUpdates(force) {
    if (!force) {
        const STORAGE_NAG_KEY = 'extension_update_nag';
        const currentDate = new Date().toDateString();

        // Don't nag more than once a day
        if (accountStorage.getItem(STORAGE_NAG_KEY) === currentDate) {
            return;
        }

        accountStorage.setItem(STORAGE_NAG_KEY, currentDate);
    }

    const isCurrentUserAdmin = isAdmin();
    const updatesAvailable = [];
    const promises = [];

    for (const [id, manifest] of Object.entries(manifests)) {
        const isDisabled = isExtensionDisabled(id);
        if (isDisabled) {
            console.debug(`Skipping extension: ${manifest.display_name} (${id}) for non-admin user`);
            continue;
        }
        const isGlobal = getExtensionType(id) === 'global';
        if (isGlobal && !isCurrentUserAdmin) {
            console.debug(`Skipping global extension: ${manifest.display_name} (${id}) for non-admin user`);
            continue;
        }

        if (manifest.auto_update && isExternalExtension(id)) {
            const promise = enqueueVersionCheck(async () => {
                try {
                    const data = await getExtensionVersion(id.replace('third-party', ''));
                    // SillyBunny: guard missing version payloads so failed checks do not throw or report false updates.
                    if (data?.isUpToDate === false) {
                        updatesAvailable.push(manifest.display_name);
                    }
                } catch (error) {
                    console.error('Error checking for extension updates', error);
                }
            });
            promises.push(promise);
        }
    }

    await Promise.allSettled(promises);

    if (updatesAvailable.length > 0) {
        // SillyBunny: a click opens the list, and the message stays in the notification centre because of that.
        raiseNotice('extension-updates', { type: 'info', title: t`Extension updates are currently available`, text: updatesAvailable.map(x => `• ${x}`).join('\n'), from: { page: 'extensions' }, onclick: showExtensionsDetails, action: { name: 'show-extensions', values: {} } });
    }
}

/**
 * Updates all enabled 3rd-party extensions that have auto-update enabled.
 * @param {boolean} forceAll Include disabled and not auto-updating
 * @returns {Promise<void>}
 */
async function autoUpdateExtensions(forceAll) {
    if (!Object.entries(manifests).some(([id, manifest]) => isExternalExtension(id) && (forceAll || manifest.auto_update))) {
        return;
    }

    const banner = toastr.info(t`This may take several minutes`, t`Updating your extensions`, { timeOut: 0, extendedTimeOut: 0, from: { page: 'extensions' } }); // SillyBunny: running work, which the notification centre keeps until every update has ended. Its title says what it is.
    const isCurrentUserAdmin = isAdmin();
    const promises = [];
    const autoUpdateTimeout = 60 * 1000;
    for (const [id, manifest] of Object.entries(manifests)) {
        const isDisabled = isExtensionDisabled(id);
        if (!forceAll && isDisabled) {
            console.debug(`Skipping extension: ${manifest.display_name} (${id}) for non-admin user`);
            continue;
        }
        const isGlobal = getExtensionType(id) === 'global';
        if (isGlobal && !isCurrentUserAdmin) {
            console.debug(`Skipping global extension: ${manifest.display_name} (${id}) for non-admin user`);
            continue;
        }
        if ((forceAll || manifest.auto_update) && isExternalExtension(id)) {
            console.debug(`Auto-updating 3rd-party extension: ${manifest.display_name} (${id})`);
            promises.push(updateExtension(id.replace('third-party', ''), true, autoUpdateTimeout));
        }
    }
    await Promise.allSettled(promises);
    toastr.clear(banner);
}

/**
 * Runs the generate interceptors for all extensions.
 * @param {any[]} chat Chat array
 * @param {number} contextSize Context size
 * @param {string} type Generation type
 * @returns {Promise<boolean>} True if generation should be aborted
 */
export async function runGenerationInterceptors(chat, contextSize, type) {
    let aborted = false;
    let exitImmediately = false;

    const abort = (/** @type {boolean} */ immediately) => {
        aborted = true;
        exitImmediately = immediately;
    };

    for (const [name, manifest] of Object.entries(manifests).filter(([, x]) => x.generate_interceptor).sort((a, b) => sortManifestsByOrder(a[1], b[1]))) {
        if (isExtensionDisabled(name) || !activeExtensions.has(name)) {
            continue;
        }

        const interceptorKey = manifest.generate_interceptor;
        if (typeof globalThis[interceptorKey] === 'function') {
            try {
                await globalThis[interceptorKey](chat, contextSize, abort, type);
            } catch (e) {
                console.error(`Failed running interceptor for ${manifest.display_name}`, e);
            }
        }

        if (exitImmediately) {
            break;
        }
    }

    return aborted;
}

// SillyBunny: tolerate malformed character json_data so extension field writes still update live card objects.
function parseCharacterJsonData(character) {
    if (!character?.json_data) {
        return null;
    }

    try {
        const parsed = JSON.parse(character.json_data);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) {
        console.warn('Failed to parse character json_data:', character.avatar, error);
        return null;
    }
}

/**
 * Writes a field to the character's data extensions object.
 * @param {number|string} characterId Index in the character array
 * @param {string} key Field name
 * @param {any} value Field value
 * @param {object} [options] Write options
 * @param {boolean} [options.throwOnError=false] Commit local data only after a successful save
 * @returns {Promise<void|boolean>} True on strict success
 */
export async function writeExtensionField(characterId, key, value, { throwOnError = false } = {}) {
    let context = getContext();
    let character = context.characters[characterId];
    if (!character) {
        if (throwOnError) {
            throw new Error('Character not found');
        }
        console.warn('Character not found', characterId);
        return;
    }
    const avatar = character.avatar;
    if (throwOnError && (typeof avatar !== 'string' || !avatar || avatar === 'none')) {
        throw new Error('Character has no saved identity');
    }
    const extensionPath = `data.extensions.${key}`;
    const isUnset = value === UNSET_VALUE;

    const saveDataRequest = {
        avatar,
        data: {
            extensions: {
                [key]: value,
            },
        },
    };
    const requestBody = JSON.stringify(saveDataRequest);
    async function persist() {
        const mergeResponse = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: requestBody,
        });

        if (!mergeResponse.ok) {
            console.error('Failed to save extension field', mergeResponse.statusText);
            if (throwOnError) {
                throw new Error('Failed to save extension field');
            }
        }
    }

    if (throwOnError) {
        // SillyBunny: bind the request to the card, then merge into its latest local state.
        value = JSON.parse(requestBody).data.extensions[key];
        await persist();
        context = getContext();
        characterId = context.characters.findIndex(candidate => candidate?.avatar === avatar);
        character = context.characters[characterId];
        if (!character) {
            throw new Error('Saved character is no longer available');
        }
    }

    // SillyBunny: malformed json_data is skipped, in place of failing the whole write.
    const jsonData = parseCharacterJsonData(character);
    if (isUnset) {
        deleteValueByPath(character, extensionPath);
    } else {
        setValueByPath(character, extensionPath, value);
    }

    // Process JSON data
    if (jsonData) {
        if (isUnset) {
            deleteValueByPath(jsonData, extensionPath);
        } else {
            setValueByPath(jsonData, extensionPath, value);
        }
        character.json_data = JSON.stringify(jsonData);

        // Make sure the data doesn't get lost when saving the current character
        if (Number(characterId) === Number(context.characterId)) {
            $('#character_json_data').val(character.json_data);
        }
    }

    if (!throwOnError) {
        await persist();
        return;
    }
    return true;
}

/**
 * Sentinel value that signals an extension field should be deleted.
 * @type {string}
 */
export const UNSET_VALUE = '__@@UNSET@@__';

/**
 * @typedef {object} BulkExtensionFieldResult
 * @property {string[]} updated Avatar filenames that were updated
 * @property {string[]} skipped Avatar filenames skipped by filters
 * @property {string[]} failed Avatar filenames that failed
 */

/**
 * Writes or deletes an extension field for multiple characters.
 * @param {string[]|null} avatars Avatar filenames. Empty/null targets all character cards.
 * @param {string} key Extension field name
 * @param {any} value Field value, or UNSET_VALUE to delete it
 * @param {object} [options={}] Options
 * @param {string} [options.filterPath] Dot-path filter that must exist
 * @returns {Promise<BulkExtensionFieldResult>} Bulk operation summary
 */
export async function writeExtensionFieldBulk(avatars, key, value, { filterPath } = {}) {
    const context = getContext();
    const extensionPath = `data.extensions.${key}`;
    const isUnset = value === UNSET_VALUE;
    const requestBody = {
        avatars: Array.isArray(avatars) && avatars.length > 0 ? avatars : [],
        data: {
            data: {
                extensions: {
                    [key]: value,
                },
            },
        },
    };

    const resolvedFilterPath = filterPath ?? (isUnset ? extensionPath : undefined);
    if (resolvedFilterPath) {
        requestBody.filter = { path: resolvedFilterPath };
    }

    const mergeResponse = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(requestBody),
    });

    if (!mergeResponse.ok) {
        console.error('Bulk extension field update failed', mergeResponse.statusText);
        return { updated: [], skipped: [], failed: [] };
    }

    /** @type {BulkExtensionFieldResult} */
    const result = await mergeResponse.json();
    const updatedSet = new Set(result.updated);

    for (const character of context.characters) {
        if (!character || !updatedSet.has(character.avatar)) {
            continue;
        }

        if (isUnset) {
            deleteValueByPath(character, extensionPath);
        } else {
            setValueByPath(character, extensionPath, value);
        }

        // SillyBunny: malformed json_data is skipped, in place of failing the whole bulk write.
        const jsonData = parseCharacterJsonData(character);
        if (jsonData) {
            if (isUnset) {
                deleteValueByPath(jsonData, extensionPath);
            } else {
                setValueByPath(jsonData, extensionPath, value);
            }
            character.json_data = JSON.stringify(jsonData);
        }
    }

    if (context.characterId !== undefined) {
        const activeChar = context.characters[context.characterId];
        if (activeChar && updatedSet.has(activeChar.avatar) && activeChar.json_data) {
            $('#character_json_data').val(activeChar.json_data);
        }
    }

    return result;
}

/**
 * Prompts the user to enter the Git URL of the extension to import.
 * After obtaining the Git URL, makes a POST request to '/api/extensions/install' to import the extension.
 * If the extension is imported successfully, a success message is displayed.
 * If the extension import fails, an error message is displayed and the error is logged to the console.
 * After successfully importing the extension, the extension settings are reloaded and a 'EXTENSION_SETTINGS_LOADED' event is emitted.
 * @param {string} [suggestUrl] Suggested URL to install
 * @returns {Promise<void>}
 */
export async function openThirdPartyExtensionMenu(suggestUrl = '') {
    const isCurrentUserAdmin = isAdmin();
    // SillyBunny: retain every template node in one adapter-owned content root and load the adapter on demand.
    const [templateMarkup, adapter] = await Promise.all([
        renderTemplateAsync('installExtension', { isCurrentUserAdmin }),
        importOrReport(import('./sillybunny-editor/adapters/misc-dialogs.js'), 'the dialog'),
    ]);
    if (!adapter) return;
    const { installExtensionOptions } = adapter;
    const html = $('<div>').append(templateMarkup);
    const okButton = isCurrentUserAdmin ? t`Install just for me` : t`Install`;

    let global = false;
    const installForAllButton = {
        text: t`Install for all users`,
        appendAtEnd: false,
        action: async () => {
            global = true;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        },
    };
    /** @type {import('./popup.js').CustomPopupInput} */
    const branchNameInput = {
        id: 'extension_branch_name',
        label: t`Branch or tag name (optional)`,
        type: 'text',
        tooltip: 'e.g. main, dev, v1.0.0',
    };

    const customButtons = isCurrentUserAdmin ? [installForAllButton] : [];
    const customInputs = [branchNameInput];
    // SillyBunny: move Popup-owned URL/branch controls into rows, preserving inputResults.
    const popup = new Popup(html, POPUP_TYPE.INPUT, suggestUrl ?? '', { okButton, customButtons, customInputs, ...installExtensionOptions(html[0]) });
    const input = await popup.show();

    if (!input) {
        console.debug('Extension install cancelled');
        return;
    }

    const url = String(input).trim();
    const branchName = String(popup.inputResults.get('extension_branch_name') ?? '').trim();
    await installExtension(url, global, branchName);
}

export async function initExtensions() {
    await addExtensionsButtonAndMenu();
    // SillyBunny: leave #extensionsMenuButton visibility to watchExtensionsMenu so an empty wand menu does not flash at boot.

    $('#extensions_connect').on('click', connectClickHandler);
    $('#extensions_autoconnect').on('input', autoConnectInputHandler);
    $('#extensions_details').on('click', showExtensionsDetails);
    $('#extensions_notify_updates').on('input', notifyUpdatesInputHandler);
    $(document).on('click', '.extensions_info .extension_block .toggle_disable', onDisableExtensionClick);
    $(document).on('click', '.extensions_info .extension_block .toggle_enable', onEnableExtensionClick);
    $(document).on('click', '.extensions_info .extension_block .btn_update', onUpdateClick);
    $(document).on('click', '.extensions_info .extension_block .btn_delete', onDeleteClick);
    $(document).on('click', '.extensions_info .extension_block .btn_clean', onCleanClick);
    // SillyBunny: Reinstall deletes a third-party extension and clones it again from its repository, which mends a broken copy without a manual folder delete.
    $(document).on('click', '.extensions_info .extension_block .btn_reinstall', onReinstallClick);
    $(document).on('click', '.extensions_info .extension_block .btn_move', onMoveClick);
    $(document).on('click', '.extensions_info .extension_block .btn_branch', onBranchClick);

    /**
     * Handles the click event for the third-party extension import button.
     *
     * @listens #third_party_extension_button#click - The click event of the '#third_party_extension_button' element.
     */
    $('#third_party_extension_button').on('click', () => openThirdPartyExtensionMenu());
}
