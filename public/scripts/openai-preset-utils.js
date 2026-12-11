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
 * Lists preset keys that represent provider/model/API connection state.
 *
 * @param {Record<string, [string, string, boolean, boolean, boolean?]>} settingsMap OpenAI preset setting map
 * @returns {string[]} Preset keys that should be treated as connection fields
 */
export function getChatCompletionConnectionPresetKeys(settingsMap) {
    return Object.entries(settingsMap ?? {})
        .filter(([, [, , , isConnection]]) => isConnection)
        .map(([presetKey]) => presetKey);
}

/**
 * Lists preset keys that represent sampling/temperature/penalty settings.
 *
 * @param {Record<string, [string, string, boolean, boolean, boolean?]>} settingsMap OpenAI preset setting map
 * @returns {string[]} Preset keys that should be treated as sampling fields
 */
export function getChatCompletionSamplingPresetKeys(settingsMap) {
    return Object.entries(settingsMap ?? {})
        .filter(([, [, , , , isSampling]]) => isSampling)
        .map(([presetKey]) => presetKey);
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
export const CUSTOM_ENDPOINT_PARAMETER_KEYS = Object.freeze(['custom_include_body', 'custom_exclude_body', 'custom_include_headers']);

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
    const savedSelectedName = savedSelectedPreset ? normalizeCustomEndpointPreset(savedSelectedPreset).name : null;
    const selected = savedSelectedName
        ? presets.find(preset => preset.name === savedSelectedName) ?? null
        : null;
    if (savedSelectedName && !selected) {
        const standIn = normalizeCustomEndpointPreset(savedSelectedPreset);
        presets.push(standIn);
        return standIn;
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
 * The store maps a favourites key (see `getCustomEndpointFavoritesKey`) to a list of model ids.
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

/**
 * Keeps the model ids that are text, trimmed, not empty and not repeated, in their first order.
 * @param {unknown[]} models
 * @returns {string[]}
 */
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
 * Stores the cleaned favourite models of a source, under the same key that `getModelFavoritesForSource` reads.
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
