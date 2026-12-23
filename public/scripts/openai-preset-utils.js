/**
 * Builds a Chat Completion preset body from live settings and the OpenAI settings map.
 * The default preserves legacy behavior by including connection fields.
 *
 * @param {Record<string, any>} settings Live OpenAI settings
 * @param {Record<string, [string, string, boolean, boolean, boolean?]>} settingsMap OpenAI preset setting map
 * @param {object} [options] Build options
 * @param {boolean} [options.includeConnection=true] Whether to include provider/model/API fields
 * @param {boolean} [options.includeSampling=true] Whether to include sampling/temperature/penalty fields
 * @returns {Record<string, any>} Preset body
 */
export function buildChatCompletionPreset(settings, settingsMap, { includeConnection = true, includeSampling = true } = {}) {
    const presetBody = {};

    for (const [presetKey, [, settingsKey, , isConnection, isSampling]] of Object.entries(settingsMap ?? {})) {
        if (isConnection && !includeConnection) {
            continue;
        }

        if (isSampling && !includeSampling) {
            continue;
        }

        presetBody[presetKey] = settings?.[settingsKey];
    }

    return structuredClone(presetBody);
}

/**
 * Preserve upstream NanoGPT provider settings without reviving explicitly cleared lists.
 * @param {Record<string, any>} settings Settings or preset to migrate in place
 * @param {object} [options] Migration options
 * @param {boolean} [options.partial=false] Preserve omitted lists in request overrides
 */
export function migrateNanoGptProviderSettings(settings, { partial = false } = {}) {
    const hasAllowed = Object.hasOwn(settings, 'nanogpt_allowed_providers');
    const hasIgnored = Object.hasOwn(settings, 'nanogpt_ignored_providers');

    if (!hasAllowed && !hasIgnored) {
        if (!Object.hasOwn(settings, 'nanogpt_provider')) {
            return;
        }
        const provider = settings.nanogpt_provider;
        settings.nanogpt_allowed_providers = typeof provider === 'string' && !provider.trim() ? [] : [provider];
        settings.nanogpt_ignored_providers = [];
    } else if (!partial) {
        if (!hasAllowed) settings.nanogpt_allowed_providers = [];
        if (!hasIgnored) settings.nanogpt_ignored_providers = [];
    }

    const allowed = settings.nanogpt_allowed_providers;
    const ignored = settings.nanogpt_ignored_providers;
    settings.nanogpt_provider = Array.isArray(allowed) && allowed.length === 1 && Array.isArray(ignored) && ignored.length === 0
        ? allowed[0] : '';
}

/**
 * Lists settings keys that represent sampling/temperature/penalty settings.
 *
 * @param {Record<string, [string, string, boolean, boolean, boolean?]>} settingsMap OpenAI preset setting map
 * @returns {string[]} Settings keys that should be stored in model sampling profiles
 */
export function getChatCompletionSamplingSettingsKeys(settingsMap) {
    return Object.entries(settingsMap ?? {})
        .filter(([, [, , , , isSampling]]) => isSampling)
        .map(([, [, settingsKey]]) => settingsKey);
}

/**
 * Builds a model sampling profile snapshot from live settings.
 *
 * @param {Record<string, any>} settings Live OpenAI settings
 * @param {Record<string, [string, string, boolean, boolean, boolean?]>} settingsMap OpenAI preset setting map
 * @returns {Record<string, any>} Sampling settings snapshot
 */
export function buildChatCompletionSamplingSettingsSnapshot(settings, settingsMap) {
    const snapshot = {};

    for (const settingsKey of getChatCompletionSamplingSettingsKeys(settingsMap)) {
        snapshot[settingsKey] = settings?.[settingsKey];
    }

    return structuredClone(snapshot);
}

const OPENAI_SAMPLING_PROFILE_SOURCE = 'openai';
const OPENAI_SAMPLING_PROFILE_SOURCES = new Set([
    'openai',
    'openai_responses',
    'azure_openai',
]);
const OPENAI_MODEL_PROVIDER_SEGMENTS = new Set([
    'openai',
    'openai-responses',
    'azure-openai',
]);

function normalizeSamplingProfileSource(source) {
    return String(source ?? '').trim().toLowerCase();
}

function normalizeSamplingProfileModel(model) {
    return String(model ?? '')
        .trim()
        .toLowerCase()
        .replace(/\\/g, '/')
        .replace(/:+/g, '/')
        .replace(/[\s_]+/g, '-')
        .replace(/\/+/g, '/')
        .replace(/-+/g, '-')
        .replace(/^[-/]+|[-/]+$/g, '');
}

function stripOpenAIModelProviderPrefix(model) {
    let normalizedModel = normalizeSamplingProfileModel(model).replace(/^(?:models\/)+/, '');
    const slashSegments = normalizedModel.split('/');
    const openAiSegmentIndex = slashSegments.findIndex(segment => OPENAI_MODEL_PROVIDER_SEGMENTS.has(segment));

    if (openAiSegmentIndex >= 0 && slashSegments[openAiSegmentIndex + 1]) {
        return slashSegments.slice(openAiSegmentIndex + 1).join('-');
    }

    return normalizedModel.replace(/^(?:openai|openai-responses|azure-openai)[-/]+/, '');
}

function normalizeOpenAIModelForSamplingProfile(model) {
    let normalizedModel = stripOpenAIModelProviderPrefix(model)
        .replace(/^chatgpt(?=\d)/, 'chatgpt-')
        .replace(/^chatgpt-/, 'gpt-')
        .replace(/^gpt(?=\d)/, 'gpt-')
        .replace(/^(o[134])(?=[a-z])/, '$1-');

    normalizedModel = normalizedModel
        .replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, '')
        .replace(/-latest$/, '');

    return normalizedModel;
}

function isOpenAIModelForSamplingProfile(model) {
    const normalizedModel = normalizeSamplingProfileModel(model);
    const normalizedOpenAIModel = normalizeOpenAIModelForSamplingProfile(model);

    return Boolean(normalizedOpenAIModel) && (
        normalizedModel.split('/').some(segment => OPENAI_MODEL_PROVIDER_SEGMENTS.has(segment))
        || /^(?:gpt(?:-|\d)|codex(?:-|$)|omni(?:-|$)|o[134](?:-|\d|$))/.test(normalizedOpenAIModel)
    );
}

/**
 * Builds a canonical key for model sampling profiles.
 *
 * @param {string} source Chat Completion source
 * @param {string} model Chat Completion model
 * @returns {string|null} Canonical model sampling profile key
 */
export function buildChatCompletionSamplingProfileKey(source, model) {
    const normalizedSource = normalizeSamplingProfileSource(source);
    const normalizedModel = normalizeSamplingProfileModel(model);

    if (!normalizedSource || !normalizedModel) {
        return null;
    }

    const isOpenAIProfile = OPENAI_SAMPLING_PROFILE_SOURCES.has(normalizedSource)
        || (normalizedSource === 'custom' && isOpenAIModelForSamplingProfile(normalizedModel));

    const profileSource = isOpenAIProfile ? OPENAI_SAMPLING_PROFILE_SOURCE : normalizedSource;
    const profileModel = isOpenAIProfile ? normalizeOpenAIModelForSamplingProfile(normalizedModel) : normalizedModel;

    if (!profileModel) {
        return null;
    }

    return `${profileSource}:${profileModel}`;
}

/**
 * Lists profile keys to try when loading/clearing model sampling profiles.
 * The legacy exact key keeps saved profiles from earlier SillyBunny builds usable.
 *
 * @param {string} source Chat Completion source
 * @param {string} model Chat Completion model
 * @returns {string[]} Canonical key followed by legacy fallback keys
 */
export function getChatCompletionSamplingProfileLookupKeys(source, model) {
    const legacyKey = source && model ? `${source}:${model}` : null;

    return [
        buildChatCompletionSamplingProfileKey(source, model),
        legacyKey,
    ].filter((key, index, keys) => key && keys.indexOf(key) === index);
}

/**
 * Returns whether OpenAI preset saves should include provider/model/API fields.
 *
 * @param {Record<string, any>} settings Live OpenAI settings
 * @returns {boolean} True when linked preset mode is enabled
 */
export function shouldIncludeConnectionFieldsInPreset(settings) {
    return Boolean(settings?.bind_preset_to_connection);
}

/**
 * Returns whether OpenAI preset saves should include sampling/temperature/penalty fields.
 *
 * @param {Record<string, any>} settings Live OpenAI settings
 * @returns {boolean} True when sampling fields should be included in presets
 */
export function shouldIncludeSamplingFieldsInPreset(settings) {
    // Legacy settings that predate this toggle should keep saving sampling fields.
    return settings?.bind_preset_to_sampling !== false;
}

/**
 * Builds a Chat Completion preset body using the current linked-preset mode.
 *
 * @param {Record<string, any>} settings Live OpenAI settings
 * @param {Record<string, [string, string, boolean, boolean, boolean?]>} settingsMap OpenAI preset setting map
 * @returns {Record<string, any>} Preset body
 */
export function buildChatCompletionPresetForSave(settings, settingsMap) {
    return buildChatCompletionPreset(settings, settingsMap, {
        includeConnection: shouldIncludeConnectionFieldsInPreset(settings),
        includeSampling: shouldIncludeSamplingFieldsInPreset(settings),
    });
}

/**
 * Normalizes a reverse proxy preset while preserving legacy presets that do not
 * yet have a source binding.
 *
 * @param {Record<string, any>} preset Reverse proxy preset
 * @param {object} [options] Normalize options
 * @param {string[]} [options.supportedSources=[]] Chat Completion sources that can use reverse proxies
 * @returns {{name: string, url: string, password: string, source: string}}
 */
export function normalizeReverseProxyPreset(preset, { supportedSources = [] } = {}) {
    const name = String(preset?.name ?? 'None');
    const source = String(preset?.source ?? '');

    return {
        name,
        url: String(preset?.url ?? ''),
        password: String(preset?.password ?? ''),
        source: name === 'None' || !supportedSources.includes(source) ? '' : source,
    };
}

/**
 * Builds a reverse proxy preset from the current proxy form and backend source.
 *
 * @param {Record<string, any>} preset Reverse proxy preset data
 * @param {object} [options] Build options
 * @param {string[]} [options.supportedSources=[]] Chat Completion sources that can use reverse proxies
 * @returns {{name: string, url: string, password: string, source: string}}
 */
export function buildReverseProxyPresetForSave(preset, { supportedSources = [] } = {}) {
    return normalizeReverseProxyPreset(preset, { supportedSources });
}

/**
 * The Custom source's Additional Parameters. Endpoint profiles store them under the same keys as the live settings.
 */
const CUSTOM_ENDPOINT_PARAMETER_KEYS = Object.freeze(['custom_include_body', 'custom_exclude_body', 'custom_include_headers']);

/**
 * @typedef {Partial<Record<'custom_include_body'|'custom_exclude_body'|'custom_include_headers', string>>} CustomEndpointParameters
 */

/**
 * Picks the Additional Parameters from an endpoint profile or from the live settings.
 * The values are YAML, which is indentation-sensitive, so they are kept verbatim.
 *
 * @param {Record<string, any>|null|undefined} source Endpoint profile or live OpenAI settings
 * @returns {CustomEndpointParameters} Only the parameters that the source holds
 */
export function pickCustomEndpointParameters(source) {
    /** @type {CustomEndpointParameters} */
    const parameters = {};

    for (const parameterKey of CUSTOM_ENDPOINT_PARAMETER_KEYS) {
        const value = source?.[parameterKey];
        if (value !== undefined && value !== null) {
            parameters[parameterKey] = String(value);
        }
    }

    return parameters;
}

/**
 * Gives one endpoint profile the live value of every Additional Parameter that it does not store.
 * The live values belong to the profile that is selected, so only that profile may take them. A copy
 * into any other profile would send the headers of one provider, which can hold a token, to another.
 * None is left out because it stores empty values.
 *
 * @param {Record<string, any>|null|undefined} preset The selected Custom endpoint profile, changed in place
 * @param {Record<string, any>} settings Live OpenAI settings
 * @returns {boolean} True when the profile changed
 */
export function fillMissingCustomEndpointParameters(preset, settings) {
    if (!preset || preset.name === 'None') {
        return false;
    }

    let changed = false;

    for (const [parameterKey, value] of Object.entries(pickCustomEndpointParameters(settings))) {
        if (!Object.hasOwn(preset, parameterKey)) {
            preset[parameterKey] = value;
            changed = true;
        }
    }

    return changed;
}

/**
 * Normalizes a Custom OpenAI-compatible endpoint profile.
 * None stores empty Additional Parameters, as it stores an empty URL, key and model, so selecting it clears them.
 * Another profile without them gets none, so selecting it leaves the current ones in place.
 *
 * @param {Record<string, any>} preset Custom endpoint profile
 * @returns {{name: string, url: string, key: string, model: string, secretId: string} & CustomEndpointParameters}
 */
export function normalizeCustomEndpointPreset(preset) {
    const name = String(preset?.name ?? 'None');
    const secretId = String(preset?.secretId ?? preset?.['secret-id'] ?? preset?.secret_id ?? '');

    if (name === 'None') {
        return {
            name,
            url: '',
            key: '',
            model: '',
            secretId: '',
            ...Object.fromEntries(CUSTOM_ENDPOINT_PARAMETER_KEYS.map(parameterKey => [parameterKey, ''])),
        };
    }

    return {
        name,
        url: String(preset?.url ?? ''),
        key: secretId ? '' : String(preset?.key ?? ''), // Don't persist plaintext key if secretId exists
        model: String(preset?.model ?? ''),
        secretId,
        ...pickCustomEndpointParameters(preset),
    };
}

/**
 * Builds a Custom OpenAI-compatible endpoint profile from the current form.
 *
 * @param {Record<string, any>} preset Custom endpoint profile data
 * @returns {{name: string, url: string, key: string, model: string, secretId: string} & CustomEndpointParameters}
 */
export function buildCustomEndpointPresetForSave(preset) {
    return normalizeCustomEndpointPreset(preset);
}

/**
 * @typedef {ReturnType<typeof normalizeCustomEndpointPreset>} CustomEndpointPreset
 */

/**
 * Finds the loaded Custom endpoint profile that a saved selection names.
 * A selection whose name is not in the array joins it as a normalised stand-in, so the selection is always an entry of the array.
 *
 * @param {CustomEndpointPreset[]} presets Loaded profiles, changed in place when the selection is missing
 * @param {Record<string, any>|null|undefined} savedSelectedPreset Selection from the saved settings
 * @returns {CustomEndpointPreset|null} The entry of the array, or null when nothing was saved
 */
export function resolveSavedCustomEndpointSelection(presets, savedSelectedPreset) {
    if (!savedSelectedPreset) {
        return null;
    }

    const normalized = normalizeCustomEndpointPreset(savedSelectedPreset);
    const savedSelectedName = normalized.name;
    if (!savedSelectedName) {
        return null;
    }

    const selected = presets.find(preset => preset.name === savedSelectedName) ?? null;
    if (!selected) {
        presets.push(normalized);
        return normalized;
    }

    return selected;
}

/**
 * Updates the profile with the incoming name in place, or adds the incoming profile.
 * The returned profile is an entry of the array, so a caller can compare it with the selection by identity.
 *
 * @param {CustomEndpointPreset[]} presets Loaded profiles, changed in place
 * @param {CustomEndpointPreset} normalizedPreset Incoming profile, already normalised
 * @param {CustomEndpointParameters} parametersToApply Additional Parameters to store; empty keeps the stored ones
 * @returns {{ preset: CustomEndpointPreset, created: boolean }}
 */
export function upsertCustomEndpointPreset(presets, normalizedPreset, parametersToApply) {
    const preset = presets.find(p => p.name === normalizedPreset.name);
    if (preset) {
        preset.url = normalizedPreset.url;
        preset.key = normalizedPreset.key;
        preset.model = normalizedPreset.model;
        preset.secretId = normalizedPreset.secretId || preset.secretId || '';
        Object.assign(preset, parametersToApply);
        return { preset, created: false };
    }

    if (parametersToApply) {
        Object.assign(normalizedPreset, parametersToApply);
    }
    presets.push(normalizedPreset);
    return { preset: normalizedPreset, created: true };
}

/**
 * Chooses the Custom endpoint profile that a secret id selects.
 * A connection profile rotates the Custom secrets without the profile dropdown, so the selection follows the active secret.
 * An id that no profile holds, while the selected profile holds another one, selects None.
 *
 * @param {CustomEndpointPreset[]} presets Loaded profiles
 * @param {CustomEndpointPreset|null|undefined} selectedPreset The selected profile
 * @param {unknown} secretId Id of the active Custom secret
 * @returns {{ preset: CustomEndpointPreset, key: string, applyParameters: boolean }|null} The selection to make, or null to keep the current one.
 *   `key` is what the key input shows, and `applyParameters` tells whether the live Additional Parameters take the values of `preset`.
 */
export function resolveCustomEndpointSelectionBySecretId(presets, selectedPreset, secretId) {
    const normalizedSecretId = String(secretId ?? '').trim();
    if (!normalizedSecretId) {
        return null;
    }

    const matchedPreset = presets.find(preset => preset.name !== 'None' && String(preset.secretId ?? '').trim() === normalizedSecretId);
    if (matchedPreset) {
        return { preset: matchedPreset, key: matchedPreset.key, applyParameters: matchedPreset !== selectedPreset };
    }

    const selectedSecretId = String(selectedPreset?.secretId ?? '').trim();
    if (selectedSecretId && selectedSecretId !== normalizedSecretId) {
        const nonePreset = presets.find(preset => preset.name === 'None') ?? normalizeCustomEndpointPreset({ name: 'None' });
        return { preset: nonePreset, key: '', applyParameters: true };
    }

    return null;
}

/**
 * Removes the profile with a name and chooses the profile to select next: the one before it, or None when the array is empty.
 *
 * @param {CustomEndpointPreset[]} presets Loaded profiles, changed in place
 * @param {unknown} name Name of the profile to remove
 * @returns {{ next: CustomEndpointPreset }|null} The profile to select, or null when no profile has the name
 */
export function removeCustomEndpointPreset(presets, name) {
    const index = presets.findIndex(preset => preset.name === name);
    if (index === -1) {
        return null;
    }

    presets.splice(index, 1);
    const next = presets.length > 0
        ? presets[Math.max(0, index - 1)]
        : normalizeCustomEndpointPreset({ name: 'None' });
    return { next };
}

/** Label of the empty stored key that a connection profile switch makes active for a server without a key. */
export const NO_KEY_LABEL = 'No key';

/**
 * Whether an entry of the key state is the empty key of `NO_KEY_LABEL`. The server masks an empty key and a short one in the same way, so only
 * the label tells those two apart. A longer key that has the label does not match.
 *
 * @param {{ label?: string, value?: string }|null|undefined} entry Entry of the key state
 * @returns {boolean}
 */
export function isNoKeyEntry(entry) {
    return entry?.label === NO_KEY_LABEL && /^\**$/.test(entry.value ?? '');
}

/**
 * @param {string} value Server URL as the user wrote it
 * @returns {string} The same text for each way to write one address
 */
function normalizeServer(value) {
    try {
        const url = new URL(value.trim());
        if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
        url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
        return url.href;
    } catch {
        return value.trim();
    }
}

/**
 * Whether two server URLs name the same address. Another port is another address.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export const isSameServer = (a, b) => normalizeServer(a) === normalizeServer(b);

/**
 * Gets the part of a server URL that two ports of one host have in common.
 *
 * @param {string} value Server URL as the user wrote it
 * @returns {string} Host, path and query, or an empty string when no request can use the URL
 */
export function getServerWithoutPort(value) {
    try {
        const { protocol, hostname, pathname, search } = new URL(normalizeServer(value));
        return ['http:', 'https:'].includes(protocol) ? `${hostname}${pathname}${search}` : '';
    } catch {
        return '';
    }
}

/**
 * Finds a Custom endpoint profile by its exact name. The name "none" in any case finds the None profile.
 * A fuzzy match could send a profile to a different endpoint, so there is none.
 *
 * @param {CustomEndpointPreset[]} presets Loaded profiles
 * @param {string} name Name to look up
 * @returns {CustomEndpointPreset|undefined}
 */
export function findCustomEndpointPresetByName(presets, name) {
    return presets.find(preset => preset.name === name)
        ?? (name.toLowerCase() === 'none' ? presets.find(preset => preset.name === 'None') : undefined);
}

/**
 * Chat Completion request fields for the Additional Parameters, keyed by the connection profile field that records them.
 * @type {Readonly<Record<string, keyof CustomEndpointParameters>>}
 */
const CUSTOM_ENDPOINT_PARAMETER_REQUEST_FIELDS = Object.freeze({
    'custom-include-body': 'custom_include_body',
    'custom-exclude-body': 'custom_exclude_body',
    'custom-include-headers': 'custom_include_headers',
});

/**
 * Gets the Additional Parameters that a connection profile takes from the Custom endpoint profile it names.
 * A request through a connection profile runs none of the profile's commands, so it would not otherwise send
 * the values that applying the profile sets. A value that the connection profile records, and a value that
 * the caller passes, still win.
 *
 * @param {object} options Lookup data
 * @param {Record<string, any>|null|undefined} options.profile Connection profile
 * @param {Record<string, any>[]|null|undefined} options.endpointProfiles Custom endpoint profiles
 * @param {Record<string, any>} [options.overridePayload] Request fields that the caller passes
 * @param {boolean} options.isCustomSource Whether the connection profile uses the Custom source
 * @returns {CustomEndpointParameters} Request fields to add, keyed by request field name
 */
export function getCustomEndpointProfileRequestOverrides({ profile, endpointProfiles, overridePayload = {}, isCustomSource }) {
    // Only a Custom profile selects an endpoint profile, so a name on a profile of another source is stale.
    if (!isCustomSource) {
        return {};
    }

    const endpointProfileName = profile?.['custom-endpoint-profile'];
    const endpointProfile = endpointProfileName ? endpointProfiles?.find(preset => preset.name === endpointProfileName) : null;
    if (!endpointProfile) {
        return {};
    }

    // Normalise so that None gives its empty values, which are the values that applying the profile sets.
    const storedParameters = pickCustomEndpointParameters(normalizeCustomEndpointPreset(endpointProfile));
    /** @type {CustomEndpointParameters} */
    const overrides = {};

    for (const [profileKey, requestKey] of Object.entries(CUSTOM_ENDPOINT_PARAMETER_REQUEST_FIELDS)) {
        if (Object.hasOwn(profile, profileKey) || Object.hasOwn(overridePayload, requestKey) || !Object.hasOwn(storedParameters, requestKey)) {
            continue;
        }

        overrides[requestKey] = storedParameters[requestKey];
    }

    return overrides;
}

/**
 * Fills a Custom connection profile that names an endpoint profile and records no URL of its own with the URL, the key, the
 * model and the Additional Parameters of that endpoint profile. Applying such a profile ran /custom-endpoint-profile, which
 * set them together, but resolveLegacyCustomConnection() reads only the fields of the profile, so it paired the profile's key
 * with the live URL. A field that the profile records and includes wins, as its command ran after the endpoint profile.
 *
 * @param {Record<string, any>} profile Connection profile
 * @param {CustomEndpointPreset[]|null|undefined} endpointProfiles Custom endpoint profiles
 * @returns {{ profile: Record<string, any>, unbound: boolean }} The profile to resolve, and whether its key must stay unbound
 *   because the endpoint profile is gone or stores no key
 */
export function resolveNamedCustomEndpointProfile(profile, endpointProfiles) {
    const name = profile?.['custom-endpoint-profile'];
    const excluded = Array.isArray(profile?.exclude) ? profile.exclude : [];
    const included = command => profile[command] !== undefined && !excluded.includes(command);
    if (!name || String(name).toLowerCase() === 'none' || excluded.includes('custom-endpoint-profile') || included('api-url')) {
        return { profile, unbound: false };
    }

    const endpoint = findCustomEndpointPresetByName(endpointProfiles ?? [], String(name));
    if (!endpoint) {
        return { profile, unbound: true };
    }

    const stored = normalizeCustomEndpointPreset(endpoint);
    const resolved = { ...profile, 'api-url': stored.url, 'secret-id': stored.secretId };
    const taken = ['api-url', 'secret-id'];
    if (!included('model')) {
        resolved.model = stored.model;
        taken.push('model');
    }
    for (const [command, field] of Object.entries(CUSTOM_ENDPOINT_PARAMETER_REQUEST_FIELDS)) {
        if (included(command) || stored[field] === undefined) continue;
        resolved[command] = stored[field];
        taken.push(command);
    }
    resolved.exclude = excluded.filter(command => !taken.includes(command));
    return { profile: resolved, unbound: !stored.secretId };
}

/**
 * Builds the storage key for model favorites, scoping Custom endpoint favorites by URL.
 *
 * @param {string} source Chat Completion source
 * @param {string} url Custom OpenAI-compatible endpoint URL
 * @returns {string} Model favorites storage key
 */
export function getCustomEndpointFavoritesKey(source, url) {
    const normalizedSource = String(source ?? '');

    if (normalizedSource !== 'custom') {
        return normalizedSource;
    }

    const normalizedUrl = String(url ?? '').trim().replace(/\/+$/, '');
    return normalizedUrl ? `${normalizedSource}::${normalizedUrl}` : normalizedSource;
}

/**
 * Gets the store of favourite models that the settings hold, and creates it when it is missing or of the wrong kind.
 * The store maps a favourites key to a list of model ids.
 *
 * @param {Record<string, any>} settings Live OpenAI settings, changed in place
 * @returns {Record<string, string[]>} The store, which is `settings.model_favorites` itself
 */
export function ensureModelFavoritesStore(settings) {
    if (!settings.model_favorites || typeof settings.model_favorites !== 'object' || Array.isArray(settings.model_favorites)) {
        settings.model_favorites = {};
    }

    return settings.model_favorites;
}

function cleanModelFavorites(models) {
    return [...new Set(
        models
            .filter(model => typeof model === 'string')
            .map(model => model.trim())
            .filter(Boolean),
    )];
}

/**
 * Gets the favourite models of a source and stores the cleaned list. A Custom source keeps one list per endpoint URL.
 * The first read of a URL copies the legacy list of the Custom source into it, and leaves that list in place.
 *
 * @param {Record<string, any>} settings Live OpenAI settings, changed in place
 * @param {string} source Chat Completion source
 * @returns {string[]} The list that the store holds
 */
export function getModelFavoritesForSource(settings, source) {
    const favoritesStore = ensureModelFavoritesStore(settings);
    const favoritesKey = getCustomEndpointFavoritesKey(source, settings.custom_url);

    if (source === 'custom' && favoritesKey !== source && !Object.hasOwn(favoritesStore, favoritesKey)) {
        favoritesStore[favoritesKey] = Array.isArray(favoritesStore[source]) ? [...favoritesStore[source]] : [];
    }

    if (!Array.isArray(favoritesStore[favoritesKey])) {
        favoritesStore[favoritesKey] = [];
    }

    favoritesStore[favoritesKey] = cleanModelFavorites(favoritesStore[favoritesKey]);

    return favoritesStore[favoritesKey];
}

/**
 * Stores the cleaned favourite models of a source under its favourites key.
 *
 * @param {Record<string, any>} settings Live OpenAI settings, changed in place
 * @param {string} source Chat Completion source
 * @param {unknown} favorites Model ids; anything but a list stores an empty list
 */
export function setModelFavoritesForSource(settings, source, favorites) {
    const favoritesStore = ensureModelFavoritesStore(settings);
    const favoritesKey = getCustomEndpointFavoritesKey(source, settings.custom_url);

    favoritesStore[favoritesKey] = cleanModelFavorites(Array.isArray(favorites) ? favorites : []);
}

const defaultTemplateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);

function normalizeModelIdSearchValue(value) {
    return String(value ?? '').trim();
}

function setFavoriteButtonTouchTarget(button) {
    if (!(button instanceof HTMLButtonElement)) {
        return;
    }

    for (const property of ['width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'flex-basis']) {
        button.style.setProperty(property, '44px', 'important');
    }
    button.style.setProperty('padding', '0', 'important');
}

function readModelIdSearchOption(option) {
    const attrs = {};

    for (const attribute of Array.from(option.attributes)) {
        if (['selected', 'data-sb-model-id-generated', 'data-favorite'].includes(attribute.name)) {
            continue;
        }

        attrs[attribute.name] = attribute.value;
    }

    return {
        value: normalizeModelIdSearchValue(option.value),
        text: option.textContent.trim() || option.value,
        attrs,
    };
}

function readModelIdSearchStaticEntries(select, control) {
    return Array.from(select.children).map(child => {
        if (child.getAttribute('data-sb-model-id-generated') === 'true') {
            return null;
        }

        if (child instanceof HTMLOptGroupElement) {
            const attrs = {};
            for (const attribute of Array.from(child.attributes)) {
                if (['label', 'data-sb-model-id-generated'].includes(attribute.name)) {
                    continue;
                }

                attrs[attribute.name] = attribute.value;
            }

            const isDynamicGroup = control.dynamicGroupId && child.id === control.dynamicGroupId;
            return {
                type: 'group',
                label: child.label,
                attrs,
                dynamic: Boolean(isDynamicGroup),
                options: isDynamicGroup
                    ? []
                    : Array.from(child.children)
                        .filter(option => option instanceof HTMLOptionElement)
                        .map(readModelIdSearchOption),
            };
        }

        if (child instanceof HTMLOptionElement) {
            return {
                type: 'option',
                option: readModelIdSearchOption(child),
            };
        }

        return null;
    }).filter(Boolean);
}

function addModelIdSearchOption(optionMap, option) {
    const value = normalizeModelIdSearchValue(option?.value);
    if (!value || optionMap.has(value)) {
        return;
    }

    optionMap.set(value, {
        value,
        text: String(option?.text || value),
        attrs: option?.attrs || {},
    });
}

function createModelIdSearchOptionElement(option, { favorite = false } = {}) {
    const optionElement = new Option(option.text || option.value, option.value);

    for (const [name, value] of Object.entries(option.attrs || {})) {
        if (!['selected', 'data-sb-model-id-generated', 'data-favorite'].includes(name)) {
            optionElement.setAttribute(name, value);
        }
    }

    optionElement.setAttribute('data-sb-model-id-generated', 'true');
    optionElement.setAttribute('data-favorite', favorite ? 'true' : 'false');
    return optionElement;
}

function modelIdSearchOptionMatches(option, query) {
    if (!query) {
        return true;
    }

    const haystack = `${option.value} ${option.text}`.toLowerCase();
    return haystack.includes(query);
}

function appendModelIdSearchOption(parent, option, renderedValues, { favorite = false } = {}) {
    if (renderedValues.has(option.value)) {
        return false;
    }

    parent.appendChild(createModelIdSearchOptionElement(option, { favorite }));
    renderedValues.add(option.value);
    return true;
}

function rebuildModelIdSearchDatalist(control, optionMap, favoriteOptions, query) {
    if (!control.datalist) {
        return;
    }

    const datalist = document.querySelector(control.datalist);
    if (!(datalist instanceof HTMLDataListElement)) {
        return;
    }

    const seen = new Set();
    const options = [...favoriteOptions, ...optionMap.values()];
    datalist.replaceChildren();

    for (const option of options) {
        if (seen.has(option.value) || !modelIdSearchOptionMatches(option, query)) {
            continue;
        }

        const optionElement = document.createElement('option');
        optionElement.value = option.value;
        optionElement.label = option.text;
        datalist.appendChild(optionElement);
        seen.add(option.value);
    }
}

/**
 * Owns the Chat Completion model ID search inputs, datalists, Favorites groups, Select2 setup for OpenAI, and favorite star toggles.
 * Callers inject browser dependencies so this module stays import-safe in Node without DOM globals.
 *
 * @param {object} deps
 * @param {Record<string, string>} deps.sources `chat_completion_sources` map
 * @param {() => Record<string, any>} deps.getSettings Live `oai_settings` getter
 * @param {() => any[]} deps.getModelList Live `model_list` getter
 * @param {string} deps.defaultOpenAIModel Default OpenAI model id fallback
 * @param {() => boolean} deps.shouldUseNativeApiSelects Whether Select2 should be skipped for touch or narrow windows
 * @param {() => any} deps.getDropdownParent Resolves the Select2 dropdown parent jQuery element
 * @param {(...args: any[]) => any} deps.textValueMatcher Select2 option matcher
 * @param {() => void} deps.saveSettingsDebounced Persists favorite changes
 * @param {(strings: TemplateStringsArray, ...values: any[]) => string} [deps.t] Localization template tag
 * @param {any} [deps.$] jQuery override; defaults to `globalThis.$`
 */
export function createOpenAIModelSearchController(deps) {
    const {
        sources,
        getSettings,
        getModelList,
        defaultOpenAIModel,
        shouldUseNativeApiSelects,
        getDropdownParent,
        textValueMatcher,
        saveSettingsDebounced,
    } = deps;
    const t = deps.t ?? defaultTemplateTag;
    const getJQuery = () => deps.$ ?? globalThis.$;

    const controls = [
        { source: sources.CLAUDE, setting: 'claude_model', input: '#claude_model_id', select: '#model_claude_select', dynamicGroupId: 'claude_other_models' },
        { source: sources.AI21, setting: 'ai21_model', input: '#ai21_model_id', select: '#model_ai21_select', dynamicGroupId: 'ai21_other_models' },
        { source: sources.COHERE, setting: 'cohere_model', input: '#cohere_model_id', select: '#model_cohere_select', dynamicGroupId: 'cohere_other_models' },
        { source: sources.PERPLEXITY, setting: 'perplexity_model', input: '#perplexity_model_id', select: '#model_perplexity_select', dynamicGroupId: 'perplexity_other_models' },
        { source: sources.MAKERSUITE, setting: 'google_model', input: '#makersuite_model_id', select: '#model_google_select', dynamicGroupId: 'google_other_models' },
        { source: sources.VERTEXAI, setting: 'vertexai_model', input: '#vertexai_model_id', select: '#model_vertexai_select', dynamicGroupId: 'vertexai_other_models' },
        { source: sources.CUSTOM, setting: 'custom_model', input: '#custom_model_id', select: '#model_custom_select', datalist: '#model_custom_select_fill', dynamicOnly: true },
        { source: sources.ZAI, setting: 'zai_model', input: '#zai_model_id', select: '#model_zai_select', dynamicGroupId: 'zai_other_models' },
        { source: sources.LINKAPI, setting: 'linkapi_model', input: '#linkapi_model_id', select: '#model_linkapi_select', dynamicGroupId: 'linkapi_other_models', dynamicOnly: true },
    ];

    // Cache static options per select element so rebuilding never loses initial markup options and tests with fresh DOM never see stale entries.
    const openAiStaticGroupsCache = new WeakMap();
    const searchStaticEntriesCache = new WeakMap();
    const searchQueryState = new Map();

    function getQueryState(source) {
        if (!searchQueryState.has(source)) {
            searchQueryState.set(source, { query: '' });
        }

        return searchQueryState.get(source);
    }

    function cacheOpenAIStaticModelGroups() {
        const $ = getJQuery();
        const $modelSelect = $('#model_openai_select');
        const selectEl = $modelSelect[0];
        if (!selectEl) {
            return [];
        }

        if (openAiStaticGroupsCache.has(selectEl)) {
            return openAiStaticGroupsCache.get(selectEl);
        }

        const groups = $modelSelect.children().not('#openai_external_category, [data-sb-generated="true"]').map((_, element) => {
            if (element.tagName === 'OPTGROUP') {
                return {
                    type: 'group',
                    label: element.label,
                    options: Array.from(element.children).map(option => ({
                        value: option.value,
                        text: option.textContent.trim(),
                    })),
                };
            }

            return {
                type: 'option',
                value: element.value,
                text: element.textContent.trim(),
            };
        }).get();

        openAiStaticGroupsCache.set(selectEl, groups);
        return groups;
    }

    function collectOpenAIOptionMap() {
        const settings = getSettings();
        const modelList = getModelList();
        const optionMap = new Map();
        const externalModels = [sources.OPENAI, sources.OPENAI_RESPONSES].includes(settings.chat_completion_source)
            ? (Array.isArray(modelList) ? modelList : [])
            : [];
        const addOption = (option) => {
            if (!option?.value || optionMap.has(option.value)) {
                return;
            }

            optionMap.set(option.value, {
                value: option.value,
                text: option.text || option.value,
            });
        };

        for (const entry of cacheOpenAIStaticModelGroups()) {
            if (entry.type === 'group') {
                entry.options.forEach(addOption);
            } else {
                addOption(entry);
            }
        }

        for (const model of externalModels) {
            if (typeof model?.id === 'string' && model.id.length > 0) {
                addOption({ value: model.id, text: model.id });
            }
        }

        return optionMap;
    }

    function createOpenAIModelOption(option, { favorite = false } = {}) {
        const $ = getJQuery();
        return $('<option>', {
            value: option.value,
            text: option.text,
        })
            .attr('data-sb-generated', 'true')
            .attr('data-favorite', favorite ? 'true' : 'false');
    }

    function syncOpenAIInput(modelId = getSettings().openai_model) {
        getJQuery()('#openai_model_id').val(String(modelId || ''));
    }

    function ensureOpenAIOption(modelId) {
        const $ = getJQuery();
        const value = String(modelId || '');
        const $modelSelect = $('#model_openai_select');

        if (!value || $modelSelect.length === 0 || $modelSelect.find(`option[value="${CSS.escape(value)}"]`).length > 0) {
            return;
        }

        let $currentGroup = $modelSelect.find('optgroup[data-sb-current-model="true"]');
        if ($currentGroup.length === 0) {
            $currentGroup = $('<optgroup>', {
                label: t`Current`,
            })
                .attr('data-sb-generated', 'true')
                .attr('data-sb-current-model', 'true');
            $modelSelect.append($currentGroup);
        } else {
            $currentGroup.empty();
        }

        $currentGroup.append(createOpenAIModelOption({ value, text: value }));
    }

    function appendOpenAIModelEntry($container, entry, favoriteValues = new Set()) {
        const $ = getJQuery();
        if (entry.type === 'group') {
            const $group = $('<optgroup>', { label: entry.label }).attr('data-sb-generated', 'true');
            entry.options
                .filter(option => !favoriteValues.has(option.value))
                .forEach(option => $group.append(createOpenAIModelOption(option)));

            if ($group.children().length > 0) {
                $container.append($group);
            }
            return;
        }

        if (!favoriteValues.has(entry.value)) {
            $container.append(createOpenAIModelOption(entry));
        }
    }

    function initOpenAIModelSearch() {
        const $ = getJQuery();
        const $modelSelect = $('#model_openai_select');

        if (shouldUseNativeApiSelects() || $modelSelect.length === 0) {
            return;
        }

        if ($modelSelect.hasClass('select2-hidden-accessible')) {
            $modelSelect.select2('destroy');
        }

        $modelSelect.select2({
            dropdownParent: getDropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            matcher: textValueMatcher,
        });
    }

    function updateOpenAIFavoriteButton() {
        const $ = getJQuery();
        const $favoriteButton = $('#model_openai_favorite_toggle');
        if ($favoriteButton.length === 0) {
            return;
        }

        const settings = getSettings();
        const currentModel = String($('#openai_model_id').val() || settings.openai_model || $('#model_openai_select').val() || '');
        const isFavorite = currentModel.length > 0 && getModelFavoritesForSource(settings, sources.OPENAI).includes(currentModel);
        const title = currentModel.length === 0
            ? t`Select a Model First`
            : isFavorite
                ? t`Remove Current Model From Favorites`
                : t`Add Current Model to Favorites`;

        $favoriteButton.prop('disabled', currentModel.length === 0);
        $favoriteButton.attr('title', title);
        $favoriteButton.attr('aria-label', title);
        $favoriteButton.attr('aria-pressed', String(isFavorite));
        $favoriteButton.toggleClass('is-favorite', isFavorite);
    }

    function rebuildOpenAISelect() {
        const $ = getJQuery();
        const $modelSelect = $('#model_openai_select');

        if ($modelSelect.length === 0) {
            return;
        }

        const settings = getSettings();
        const modelList = getModelList();
        const optionMap = collectOpenAIOptionMap();
        const selectedValue = String(settings.openai_model || $modelSelect.val() || defaultOpenAIModel || '');
        const favoriteOptions = getModelFavoritesForSource(settings, sources.OPENAI)
            .filter(Boolean)
            .map(modelId => optionMap.get(modelId) || { value: modelId, text: modelId });
        const favoriteValues = new Set(favoriteOptions.map(option => option.value));
        const externalModels = [sources.OPENAI, sources.OPENAI_RESPONSES].includes(settings.chat_completion_source)
            ? (Array.isArray(modelList) ? modelList : [])
            : [];

        $modelSelect.empty();

        if (favoriteOptions.length > 0) {
            const $favoritesGroup = $('<optgroup>', {
                label: t`Favorites`,
            }).attr('data-sb-generated', 'true');

            favoriteOptions.forEach(option => $favoritesGroup.append(createOpenAIModelOption(option, { favorite: true })));
            $modelSelect.append($favoritesGroup);
        }

        cacheOpenAIStaticModelGroups().forEach(entry => appendOpenAIModelEntry($modelSelect, entry, favoriteValues));

        const $externalGroup = $('<optgroup>', {
            id: 'openai_external_category',
            label: 'External',
        }).attr('data-sb-generated', 'true');

        const externalIds = [...new Set(
            externalModels
                .map(model => typeof model?.id === 'string' ? model.id.trim() : '')
                .filter(Boolean),
        )].sort((left, right) => left.localeCompare(right));

        externalIds
            .filter(modelId => !favoriteValues.has(modelId))
            .forEach(modelId => {
                $externalGroup.append(createOpenAIModelOption({ value: modelId, text: modelId }));
            });

        $modelSelect.append($externalGroup);
        $externalGroup.toggle(settings.show_external_models);

        if (selectedValue && $modelSelect.find(`option[value="${CSS.escape(selectedValue)}"]`).length === 0) {
            const $currentGroup = $('<optgroup>', {
                label: t`Current`,
            })
                .attr('data-sb-generated', 'true')
                .attr('data-sb-current-model', 'true');

            $currentGroup.append(createOpenAIModelOption({ value: selectedValue, text: selectedValue }));
            $modelSelect.append($currentGroup);
        }

        let nextValue = selectedValue;
        if (!nextValue || $modelSelect.find(`option[value="${CSS.escape(nextValue)}"]`).length === 0) {
            nextValue = defaultOpenAIModel;
        }
        if (!nextValue || $modelSelect.find(`option[value="${CSS.escape(nextValue)}"]`).length === 0) {
            nextValue = String($modelSelect.find('option').first().val() || '');
        }

        if (nextValue) {
            $modelSelect.val(nextValue);
            settings.openai_model = nextValue;
        }

        syncOpenAIInput(nextValue);
        initOpenAIModelSearch();
        $modelSelect.trigger('change.select2');
        updateOpenAIFavoriteButton();
    }

    function toggleOpenAIModelFavorite() {
        const $ = getJQuery();
        const settings = getSettings();
        const modelId = String($('#openai_model_id').val() || settings.openai_model || $('#model_openai_select').val() || '');
        if (!modelId) {
            return;
        }

        const favorites = [...getModelFavoritesForSource(settings, sources.OPENAI)];
        const favoriteIndex = favorites.indexOf(modelId);

        if (favoriteIndex >= 0) {
            favorites.splice(favoriteIndex, 1);
        } else {
            favorites.unshift(modelId);
        }

        setModelFavoritesForSource(settings, sources.OPENAI, favorites);
        rebuildOpenAISelect();
        $('#model_openai_select').val(modelId).trigger('change.select2');
        updateOpenAIFavoriteButton();
        saveSettingsDebounced();
    }

    function getModelIdSearchStaticEntries(control) {
        if (control.dynamicOnly) {
            return [];
        }

        const select = document.querySelector(control.select);
        if (!(select instanceof HTMLSelectElement)) {
            return [];
        }

        if (!searchStaticEntriesCache.has(select)) {
            searchStaticEntriesCache.set(select, readModelIdSearchStaticEntries(select, control));
        }

        return searchStaticEntriesCache.get(select);
    }

    function getModelIdSearchDynamicOptions(control) {
        const settings = getSettings();
        const modelList = getModelList();
        if (settings.chat_completion_source !== control.source || !Array.isArray(modelList)) {
            return [];
        }

        return modelList
            .map(model => {
                const id = normalizeModelIdSearchValue(model?.id);
                if (!id) {
                    return null;
                }

                return {
                    value: id,
                    text: String(model?.name || model?.display_name || id),
                };
            })
            .filter(Boolean);
    }

    function updateModelIdSearchFavoriteButton(control) {
        const input = document.querySelector(control.input);
        const select = document.querySelector(control.select);
        const button = document.querySelector(`[data-sb-model-id-favorite-source="${CSS.escape(control.source)}"]`);

        if (!(input instanceof HTMLInputElement) || !(select instanceof HTMLSelectElement) || !(button instanceof HTMLButtonElement)) {
            return;
        }

        const settings = getSettings();
        const modelId = normalizeModelIdSearchValue(input.value || settings[control.setting] || '');
        const isFavorite = modelId.length > 0 && getModelFavoritesForSource(settings, control.source).includes(modelId);
        const title = modelId.length === 0
            ? t`Enter a Model First`
            : isFavorite
                ? t`Remove Current Model From Favorites`
                : t`Add Current Model to Favorites`;

        button.disabled = modelId.length === 0;
        button.title = title;
        button.setAttribute('aria-label', title);
        button.setAttribute('aria-pressed', String(isFavorite));
        button.classList.toggle('is-favorite', isFavorite);
    }

    function rebuildModelIdSearchControl(control, { preserveQuery = false } = {}) {
        const input = document.querySelector(control.input);
        const select = document.querySelector(control.select);

        if (!(input instanceof HTMLInputElement) || !(select instanceof HTMLSelectElement)) {
            return;
        }

        const settings = getSettings();
        const state = getQueryState(control.source);
        const staticEntries = getModelIdSearchStaticEntries(control);
        const query = preserveQuery ? normalizeModelIdSearchValue(state.query).toLowerCase() : '';
        const selectedValue = normalizeModelIdSearchValue(settings[control.setting] ?? input.value ?? select.value);
        const favorites = [...getModelFavoritesForSource(settings, control.source)].sort((left, right) => left.localeCompare(right));
        const favoriteValues = new Set(favorites);
        const dynamicOptions = getModelIdSearchDynamicOptions(control);
        const optionMap = new Map();

        for (const entry of staticEntries) {
            if (entry.type === 'group') {
                entry.options.forEach(option => addModelIdSearchOption(optionMap, option));
            } else {
                addModelIdSearchOption(optionMap, entry.option);
            }
        }

        dynamicOptions.forEach(option => addModelIdSearchOption(optionMap, option));
        favorites.forEach(modelId => addModelIdSearchOption(optionMap, { value: modelId, text: modelId }));
        addModelIdSearchOption(optionMap, { value: selectedValue, text: selectedValue });

        const favoriteOptions = favorites
            .map(modelId => optionMap.get(modelId))
            .filter(Boolean)
            .filter(option => modelIdSearchOptionMatches(option, query));
        const renderedValues = new Set();

        select.replaceChildren();

        if (favoriteOptions.length > 0) {
            const favoritesGroup = document.createElement('optgroup');
            favoritesGroup.label = t`Favorites`;
            favoritesGroup.setAttribute('data-sb-model-id-generated', 'true');
            favoriteOptions.forEach(option => appendModelIdSearchOption(favoritesGroup, option, renderedValues, { favorite: true }));
            select.appendChild(favoritesGroup);
        }

        for (const entry of staticEntries) {
            if (entry.type === 'option') {
                const option = entry.option;
                if (!favoriteValues.has(option.value) && modelIdSearchOptionMatches(option, query)) {
                    appendModelIdSearchOption(select, option, renderedValues);
                }
                continue;
            }

            const group = document.createElement('optgroup');
            group.label = entry.label;
            for (const [name, value] of Object.entries(entry.attrs || {})) {
                group.setAttribute(name, value);
            }
            group.setAttribute('data-sb-model-id-generated', 'true');

            const groupOptions = entry.dynamic ? dynamicOptions : entry.options;
            groupOptions
                .filter(option => !favoriteValues.has(option.value))
                .filter(option => modelIdSearchOptionMatches(option, query))
                .forEach(option => appendModelIdSearchOption(group, option, renderedValues));

            if (group.children.length > 0 || entry.dynamic) {
                select.appendChild(group);
            }
        }

        if (!staticEntries.some(entry => entry.type === 'group' && entry.dynamic) && dynamicOptions.length > 0) {
            const dynamicGroup = document.createElement('optgroup');
            dynamicGroup.label = t`From API`;
            // Preserve control.dynamicGroupId on dynamic-only selects such as #model_linkapi_select because status checks and /model lookups query that optgroup by ID.
            if (control.dynamicGroupId) {
                dynamicGroup.id = control.dynamicGroupId;
            }
            dynamicGroup.setAttribute('data-sb-model-id-generated', 'true');
            dynamicOptions
                .filter(option => !favoriteValues.has(option.value))
                .filter(option => modelIdSearchOptionMatches(option, query))
                .forEach(option => appendModelIdSearchOption(dynamicGroup, option, renderedValues));

            if (dynamicGroup.children.length > 0) {
                select.appendChild(dynamicGroup);
            }
        }

        if (selectedValue && !renderedValues.has(selectedValue)) {
            const currentGroup = document.createElement('optgroup');
            currentGroup.label = t`Current`;
            currentGroup.setAttribute('data-sb-model-id-generated', 'true');
            appendModelIdSearchOption(currentGroup, optionMap.get(selectedValue) || { value: selectedValue, text: selectedValue }, renderedValues);
            select.appendChild(currentGroup);
        }

        if (select.options.length === 0) {
            const emptyOption = new Option(t`No matching models`, '');
            emptyOption.disabled = true;
            emptyOption.setAttribute('data-sb-model-id-generated', 'true');
            select.appendChild(emptyOption);
        }

        if (selectedValue && select.querySelector(`option[value="${CSS.escape(selectedValue)}"]`)) {
            select.value = selectedValue;
        }

        if (!preserveQuery) {
            input.value = selectedValue;
        }

        rebuildModelIdSearchDatalist(control, optionMap, favoriteOptions, query);
        updateModelIdSearchFavoriteButton(control);
    }

    function toggleModelIdSearchFavorite(control) {
        const input = document.querySelector(control.input);
        const select = document.querySelector(control.select);

        if (!(input instanceof HTMLInputElement) || !(select instanceof HTMLSelectElement)) {
            return;
        }

        const settings = getSettings();
        const modelId = normalizeModelIdSearchValue(input.value || settings[control.setting] || '');
        if (!modelId) {
            return;
        }

        const favorites = [...getModelFavoritesForSource(settings, control.source)];
        const favoriteIndex = favorites.indexOf(modelId);

        if (favoriteIndex >= 0) {
            favorites.splice(favoriteIndex, 1);
        } else {
            favorites.unshift(modelId);
        }

        settings[control.setting] = modelId;
        input.value = modelId;
        setModelFavoritesForSource(settings, control.source, favorites);
        getQueryState(control.source).query = '';
        rebuildModelIdSearchControl(control);
        saveSettingsDebounced();
    }

    function ensureModelIdSearchFavoriteButton(control) {
        const input = document.querySelector(control.input);
        if (!(input instanceof HTMLInputElement) || !(input.parentElement instanceof HTMLElement)) {
            return;
        }

        const row = input.parentElement;
        row.classList.add('sb-model-id-search-row');
        input.classList.add('sb-model-id-search-input');

        let button = row.querySelector(`[data-sb-model-id-favorite-source="${CSS.escape(control.source)}"]`);
        if (button instanceof HTMLButtonElement) {
            setFavoriteButtonTouchTarget(button);
            return;
        }

        button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button menu_button_icon sb-model-id-favorite-toggle';
        button.dataset.sbModelIdFavoriteSource = control.source;
        button.innerHTML = '<i class="fa-solid fa-star" aria-hidden="true"></i>';
        button.addEventListener('click', () => toggleModelIdSearchFavorite(control));

        input.insertAdjacentElement('afterend', button);
        setFavoriteButtonTouchTarget(button);
    }

    function initModelIdSearchControl(control) {
        const input = document.querySelector(control.input);
        const select = document.querySelector(control.select);

        if (!(input instanceof HTMLInputElement) || !(select instanceof HTMLSelectElement)) {
            return;
        }

        getModelIdSearchStaticEntries(control);
        ensureModelIdSearchFavoriteButton(control);

        if (input.dataset.sbModelIdSearchBound !== 'true') {
            input.addEventListener('input', () => {
                getQueryState(control.source).query = input.value;
                rebuildModelIdSearchControl(control, { preserveQuery: true });
            });
            input.addEventListener('focus', () => {
                getQueryState(control.source).query = input.value;
                rebuildModelIdSearchControl(control, { preserveQuery: true });
            });
            input.addEventListener('blur', () => {
                window.setTimeout(() => {
                    if (document.activeElement !== input && document.activeElement !== select) {
                        getQueryState(control.source).query = '';
                        rebuildModelIdSearchControl(control);
                    }
                }, 160);
            });
            input.dataset.sbModelIdSearchBound = 'true';
        }

        if (select.dataset.sbModelIdSearchBound !== 'true') {
            select.addEventListener('change', () => {
                window.setTimeout(() => {
                    getQueryState(control.source).query = '';
                    rebuildModelIdSearchControl(control);
                }, 0);
            });
            select.dataset.sbModelIdSearchBound = 'true';
        }

        rebuildModelIdSearchControl(control);
    }

    function refreshSource(source = getSettings().chat_completion_source) {
        const control = controls.find(item => item.source === source);
        if (control) {
            rebuildModelIdSearchControl(control);
        }
    }

    function updateSearchFavoriteButtons() {
        controls.forEach(updateModelIdSearchFavoriteButton);
    }

    function init() {
        cacheOpenAIStaticModelGroups();
        rebuildOpenAISelect();
        controls.forEach(initModelIdSearchControl);

        const favoriteButton = document.getElementById('model_openai_favorite_toggle');
        if (favoriteButton instanceof HTMLElement && favoriteButton.dataset.sbOpenAiFavoriteBound !== 'true') {
            getJQuery()('#model_openai_favorite_toggle').on('click', toggleOpenAIModelFavorite);
            favoriteButton.dataset.sbOpenAiFavoriteBound = 'true';
        }
    }

    return {
        init,
        rebuildOpenAISelect,
        refreshSource,
        syncOpenAIInput,
        ensureOpenAIOption,
        updateOpenAIFavoriteButton,
        updateSearchFavoriteButtons,
    };
}
