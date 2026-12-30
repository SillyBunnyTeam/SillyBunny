import { CONNECT_API_MAP, createModelIcon, getRequestHeaders, substituteParams } from '../../script.js';
import { extension_settings, openThirdPartyExtensionMenu } from '../extensions.js';
import { t } from '../i18n.js';
// SillyBunny: profile requests read the Additional Parameters that a Custom endpoint profile stores.
import { chat_completion_sources, custom_endpoint_presets, oai_settings, proxies, isCustomConnectionTransition, ZAI_ENDPOINT, POLLINATIONS_ENDPOINT } from '../openai.js';
import { getCustomEndpointProfileRequestOverrides, resolveNamedCustomEndpointProfile } from '../openai-preset-utils.js';
import { SECRET_KEYS, secret_state } from '../secrets.js';
import { waitForServerKey } from '../sillybunny-connection-state.js'; // SillyBunny: a request for the server in use names the active key.
import { getCustomAuth, getProfileCustomConnection, resolveLegacyCustomConnection } from '../custom-providers.js';
import { getPresetManager } from '../preset-manager.js';
import { textgen_types, textgenerationwebui_settings } from '../textgen-settings.js';
import { getTokenCountAsync } from '../tokenizers.js';
import { createThumbnail, isTrueBoolean, isValidUrl } from '../utils.js';

const CHAT_COMPLETION_PROFILE_REQUEST_FIELDS = {
    'request-reasoning': ['include_reasoning', value => isTrueBoolean(String(value))],
    'reasoning-effort': ['reasoning_effort', value => String(value ?? '')],
    'verbosity': ['verbosity', value => String(value ?? '')],
    'enable-web-search': ['enable_web_search', value => isTrueBoolean(String(value))],
    'request-images': ['request_images', value => isTrueBoolean(String(value))],
    'request-image-resolution': ['request_image_resolution', value => String(value ?? '')],
    'request-image-aspect-ratio': ['request_image_aspect_ratio', value => String(value ?? '')],
    'custom-reasoning-preset': ['custom_reasoning_preset', value => String(value ?? '')],
    'custom-reasoning-param-format': ['custom_reasoning_param_format', value => String(value ?? '')],
    'custom-reasoning-param-name': ['custom_reasoning_param_name', value => String(value ?? '')],
    'custom-reasoning-enabled-value': ['custom_reasoning_enabled_value', value => String(value ?? '')],
    'custom-reasoning-disabled-value': ['custom_reasoning_disabled_value', value => String(value ?? '')],
    'custom-include-body': ['custom_include_body', value => String(value ?? '')],
    'custom-exclude-body': ['custom_exclude_body', value => String(value ?? '')],
    'custom-include-headers': ['custom_include_headers', value => String(value ?? '')],
};

/**
 * Reasoning settings a completion preset owns, keyed by the connection profile field that would
 * override them. A profile can only capture what was set when it was saved, and profiles saved
 * before these fields existed carry none of them, so the preset a profile points at is the
 * fallback: that is where the setting is usually made.
 * @type {Record<string, string>}
 */
const PRESET_BACKED_REASONING_FIELDS = Object.freeze({
    'reasoning-effort': 'reasoning_effort',
    'verbosity': 'verbosity',
});

/**
 * Loads the completion preset a connection profile points at.
 * @param {object} profile Connection profile
 * @returns {object|null} Preset, if it can be read
 */
function getProfileCompletionPreset(profile) {
    if (!profile?.preset) {
        return null;
    }

    try {
        return getPresetManager('openai')?.getCompletionPresetByName(profile.preset) ?? null;
    } catch (error) {
        console.warn('Could not read the completion preset of the connection profile', error);
        return null;
    }
}

export function getProfileServiceTier(profile) {
    const api = CONNECT_API_MAP[profile.api];
    const source = api?.source || api?.type;
    if (!['nanogpt', 'openrouter'].includes(source)) return undefined;
    if (profile.exclude?.includes('service-tier')) return undefined;
    // Older profiles inherit an explicitly bound preset choice, never the active UI's paid tier.
    const presetTier = api.selected === 'openai' ? getProfileCompletionPreset(profile)?.[`${source}_service_tier`] : undefined;
    const tier = profile['service-tier'] ?? presetTier;
    return tier === 'default' ? '' : (tier ?? '');
}

export function getChatCompletionProfileRequestOverrides(profile, overridePayload) {
    const overrides = {};
    const profileFieldNames = [];

    for (const [profileKey, [requestKey, coerceValue]] of Object.entries(CHAT_COMPLETION_PROFILE_REQUEST_FIELDS)) {
        if (!Object.hasOwn(profile, profileKey) || Object.hasOwn(overridePayload, requestKey)) {
            continue;
        }

        overrides[requestKey] = coerceValue(profile[profileKey]);
        profileFieldNames.push(requestKey);
    }

    // SillyBunny: a profile that states no reasoning preference of its own inherits the one its
    // preset carries, which is where the setting is usually made. An explicit value on the
    // profile, and anything the caller passes, still wins.
    const preset = getProfileCompletionPreset(profile);
    for (const [profileKey, requestKey] of Object.entries(PRESET_BACKED_REASONING_FIELDS)) {
        if (Object.hasOwn(profile, profileKey) || Object.hasOwn(overridePayload, requestKey)) {
            continue;
        }

        const value = preset?.[requestKey];
        if (value === undefined || value === null || value === '') {
            continue;
        }

        const [, coerceValue] = CHAT_COMPLETION_PROFILE_REQUEST_FIELDS[profileKey];
        overrides[requestKey] = coerceValue(value);
        profileFieldNames.push(requestKey);
    }

    // SillyBunny: a profile that records no Additional Parameters of its own uses the ones its Custom endpoint profile stores.
    const endpointOverrides = getCustomEndpointProfileRequestOverrides({
        profile,
        endpointProfiles: custom_endpoint_presets,
        overridePayload,
        isCustomSource: CONNECT_API_MAP[profile.api]?.source === chat_completion_sources.CUSTOM,
    });
    Object.assign(overrides, endpointOverrides);
    profileFieldNames.push(...Object.keys(endpointOverrides));

    return { overrides, profileFieldNames };
}

function getReverseProxyRequestFields(proxyPreset) {
    if (!proxyPreset?.url) {
        return {};
    }

    return {
        reverse_proxy: proxyPreset.url,
        proxy_password: proxyPreset.password,
    };
}

export function getChatCompletionProfileReverseProxy(profile, chatCompletionSource) {
    const profileProxyName = profile?.proxy;
    const profileProxy = proxies.find((preset) => preset.name === profileProxyName);
    const profileProxyFields = getReverseProxyRequestFields(profileProxy);
    if (profileProxyFields.reverse_proxy) {
        return profileProxyFields;
    }

    // SillyBunny: a profile that explicitly stores a proxy selection ('None' included)
    // must be honored as-is. Falling through here would leak the currently active
    // profile's proxy state into requests made under this profile (e.g. Agents).
    if (profileProxyName) {
        return {};
    }

    const sourceProxy = proxies.find((preset) => preset.name !== 'None' && preset.source === chatCompletionSource && preset.url);
    const sourceProxyFields = getReverseProxyRequestFields(sourceProxy);
    if (sourceProxyFields.reverse_proxy) {
        return sourceProxyFields;
    }

    return getReverseProxyRequestFields({
        url: oai_settings.reverse_proxy,
        password: oai_settings.proxy_password,
    });
}

/**
 * Generates a caption for an image using a multimodal model.
 * @param {string} base64Img Base64 encoded image
 * @param {string} prompt Prompt to use for captioning
 * @returns {Promise<string>} Generated caption
 */
export async function getMultimodalCaption(base64Img, prompt) {
    const useReverseProxy =
        (['openai', 'anthropic', 'google', 'mistral', 'vertexai', 'xai', 'zai', 'moonshot'].includes(extension_settings.caption.multimodal_api))
        && extension_settings.caption.allow_reverse_proxy
        && oai_settings.reverse_proxy
        && isValidUrl(oai_settings.reverse_proxy);

    throwIfInvalidModel(useReverseProxy);

    // OpenRouter has a payload limit of ~2MB. Google is 4MB, but we love democracy.
    // Ooba requires all images to be JPEGs. Koboldcpp just asked nicely.
    const isOllama = extension_settings.caption.multimodal_api === 'ollama';
    const isLlamaCpp = extension_settings.caption.multimodal_api === 'llamacpp';
    const isCustom = extension_settings.caption.multimodal_api === 'custom';
    const isOoba = extension_settings.caption.multimodal_api === 'ooba';
    const isKoboldCpp = extension_settings.caption.multimodal_api === 'koboldcpp';
    const isVllm = extension_settings.caption.multimodal_api === 'vllm';
    const base64Bytes = base64Img.length * 0.75;
    const compressionLimit = 2 * 1024 * 1024;
    const safeMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const mimeType = base64Img?.split(';')?.[0]?.split(':')?.[1] || 'image/jpeg';
    const isImage = mimeType.startsWith('image/');
    const thumbnailNeeded = ['google', 'openrouter', 'mistral', 'groq', 'vertexai'].includes(extension_settings.caption.multimodal_api);
    if ((isImage && thumbnailNeeded && base64Bytes > compressionLimit) || isOoba || isKoboldCpp) {
        const maxSide = 2048;
        base64Img = await createThumbnail(base64Img, maxSide, maxSide);
    } else if (isImage && !safeMimeTypes.includes(mimeType)) {
        base64Img = await createThumbnail(base64Img, null, null);
    }
    if (isOllama && base64Img.startsWith('data:image/')) {
        base64Img = base64Img.split(',')[1];
    }

    const proxyUrl = useReverseProxy ? oai_settings.reverse_proxy : '';
    const proxyPassword = useReverseProxy ? oai_settings.proxy_password : '';

    const requestBody = {
        image: base64Img,
        prompt: prompt,
        reverse_proxy: proxyUrl,
        proxy_password: proxyPassword,
        api: extension_settings.caption.multimodal_api || 'openai',
        model: extension_settings.caption.multimodal_model || 'gpt-4-turbo',
    };

    // Add Vertex AI specific parameters if using Vertex AI
    if (extension_settings.caption.multimodal_api === 'vertexai') {
        requestBody.vertexai_auth_mode = oai_settings.vertexai_auth_mode;
        requestBody.vertexai_region = oai_settings.vertexai_region;
        requestBody.vertexai_express_project_id = oai_settings.vertexai_express_project_id;
    }

    if (isOllama) {
        if (extension_settings.caption.multimodal_model === 'ollama_current') {
            requestBody.model = textgenerationwebui_settings.ollama_model;
        }

        if (extension_settings.caption.multimodal_model === 'ollama_custom') {
            requestBody.model = extension_settings.caption.ollama_custom_model;
        }

        requestBody.server_url = extension_settings.caption.alt_endpoint_enabled
            ? extension_settings.caption.alt_endpoint_url
            : textgenerationwebui_settings.server_urls[textgen_types.OLLAMA];
    }

    if (isVllm) {
        if (extension_settings.caption.multimodal_model === 'vllm_current') {
            requestBody.model = textgenerationwebui_settings.vllm_model;
        }

        requestBody.server_url = extension_settings.caption.alt_endpoint_enabled
            ? extension_settings.caption.alt_endpoint_url
            : textgenerationwebui_settings.server_urls[textgen_types.VLLM];
    }

    if (isLlamaCpp) {
        if (extension_settings.caption.multimodal_model === 'llamacpp_current') {
            requestBody.model = textgenerationwebui_settings.llamacpp_model;
        }

        requestBody.server_url = extension_settings.caption.alt_endpoint_enabled
            ? extension_settings.caption.alt_endpoint_url
            : textgenerationwebui_settings.server_urls[textgen_types.LLAMACPP];
    }

    if (isOoba) {
        requestBody.server_url = extension_settings.caption.alt_endpoint_enabled
            ? extension_settings.caption.alt_endpoint_url
            : textgenerationwebui_settings.server_urls[textgen_types.OOBA];
    }

    if (isKoboldCpp) {
        requestBody.server_url = extension_settings.caption.alt_endpoint_enabled
            ? extension_settings.caption.alt_endpoint_url
            : textgenerationwebui_settings.server_urls[textgen_types.KOBOLDCPP];
    }

    if (isCustom) {
        if (isCustomConnectionTransition()) throw new Error('A connection profile is still being applied.');
        if (extension_settings.caption.multimodal_model === 'custom_current') {
            requestBody.model = oai_settings.custom_model || '';
        }

        if (extension_settings.caption.multimodal_model === 'custom_custom') {
            requestBody.model = extension_settings.caption.custom_model || '';
        }

        requestBody.server_url = oai_settings.custom_url;
        requestBody.custom_include_headers = substituteParams(oai_settings.custom_include_headers);
        requestBody.custom_include_body = substituteParams(oai_settings.custom_include_body);
        requestBody.custom_exclude_body = substituteParams(oai_settings.custom_exclude_body);
        requestBody.custom_auth = getCustomAuth(oai_settings);
    }

    if (extension_settings.caption.multimodal_api === 'zai') {
        requestBody.zai_endpoint = oai_settings.zai_endpoint || ZAI_ENDPOINT.COMMON;
    }

    if (extension_settings.caption.multimodal_api === 'pollinations') {
        requestBody.pollinations_endpoint = oai_settings.pollinations_endpoint || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    if (extension_settings.caption.multimodal_api === 'workers_ai') {
        requestBody.workers_ai_account_id = oai_settings.workers_ai_account_id;
    }

    function getEndpointUrl() {
        switch (extension_settings.caption.multimodal_api) {
            case 'google':
            case 'vertexai':
                return '/api/google/caption-image';
            case 'anthropic':
                return '/api/anthropic/caption-image';
            case 'ollama':
                return '/api/backends/text-completions/ollama/caption-image';
            default:
                return '/api/openai/caption-image';
        }
    }

    const apiResult = await fetch(getEndpointUrl(), {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(requestBody),
    });

    if (!apiResult.ok) {
        throw new Error('Failed to caption image via Multimodal API.');
    }

    const { caption } = await apiResult.json();
    return String(caption).trim();
}

function throwIfInvalidModel(useReverseProxy) {
    const altEndpointEnabled = extension_settings.caption.alt_endpoint_enabled;
    const altEndpointUrl = extension_settings.caption.alt_endpoint_url;
    const multimodalModel = extension_settings.caption.multimodal_model;
    const multimodalApi = extension_settings.caption.multimodal_api;

    if (altEndpointEnabled && ['llamacpp', 'ooba', 'koboldcpp', 'vllm', 'ollama'].includes(multimodalApi) && !altEndpointUrl) {
        throw new Error('Secondary endpoint URL is not set.');
    }

    if (multimodalApi === 'openai' && !secret_state[SECRET_KEYS.OPENAI] && !useReverseProxy) {
        throw new Error('OpenAI API key is not set.');
    }

    if (multimodalApi === 'openrouter' && !secret_state[SECRET_KEYS.OPENROUTER]) {
        throw new Error('OpenRouter API key is not set.');
    }

    if (multimodalApi === 'anthropic' && !secret_state[SECRET_KEYS.CLAUDE] && !useReverseProxy) {
        throw new Error('Anthropic (Claude) API key is not set.');
    }

    if (multimodalApi === 'groq' && !secret_state[SECRET_KEYS.GROQ]) {
        throw new Error('Groq API key is not set.');
    }

    if (multimodalApi === 'google' && !secret_state[SECRET_KEYS.MAKERSUITE] && !useReverseProxy) {
        throw new Error('Google AI Studio API key is not set.');
    }

    if (multimodalApi === 'vertexai' && !useReverseProxy) {
        // Check based on authentication mode
        const authMode = oai_settings.vertexai_auth_mode || 'express';

        if (authMode === 'express') {
            // Express mode requires API key
            if (!secret_state[SECRET_KEYS.VERTEXAI]) {
                throw new Error('Google Vertex AI API key is not set for Express mode.');
            }
        } else if (authMode === 'full') {
            // Full mode requires Service Account JSON and region settings
            if (!secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
                throw new Error('Service Account JSON is required for Vertex AI Full mode. Please validate and save your Service Account JSON.');
            }
            if (!oai_settings.vertexai_region) {
                throw new Error('Region is required for Vertex AI Full mode.');
            }
        }
    }

    if (multimodalApi === 'mistral' && !secret_state[SECRET_KEYS.MISTRALAI] && !useReverseProxy) {
        throw new Error('Mistral AI API key is not set.');
    }

    if (multimodalApi === 'cohere' && !secret_state[SECRET_KEYS.COHERE]) {
        throw new Error('Cohere API key is not set.');
    }

    if (multimodalApi === 'xai' && !secret_state[SECRET_KEYS.XAI] && !useReverseProxy) {
        throw new Error('xAI API key is not set.');
    }

    if (multimodalApi === 'ollama' && !textgenerationwebui_settings.server_urls[textgen_types.OLLAMA] && !altEndpointEnabled) {
        throw new Error('Ollama server URL is not set.');
    }

    if (multimodalApi === 'ollama' && multimodalModel === 'ollama_current' && !textgenerationwebui_settings.ollama_model) {
        throw new Error('Ollama model is not set.');
    }

    if (multimodalApi === 'ollama' && multimodalModel === 'ollama_custom' && !extension_settings.caption.ollama_custom_model) {
        throw new Error('Ollama custom model tag is not set.');
    }

    if (multimodalApi === 'llamacpp' && !textgenerationwebui_settings.server_urls[textgen_types.LLAMACPP] && !altEndpointEnabled) {
        throw new Error('LlamaCPP server URL is not set.');
    }

    if (multimodalApi === 'ooba' && !textgenerationwebui_settings.server_urls[textgen_types.OOBA] && !altEndpointEnabled) {
        throw new Error('Text Generation WebUI server URL is not set.');
    }

    if (multimodalApi === 'koboldcpp' && !textgenerationwebui_settings.server_urls[textgen_types.KOBOLDCPP] && !altEndpointEnabled) {
        throw new Error('KoboldCpp server URL is not set.');
    }

    if (multimodalApi === 'vllm' && !textgenerationwebui_settings.server_urls[textgen_types.VLLM] && !altEndpointEnabled) {
        throw new Error('vLLM server URL is not set.');
    }

    if (multimodalApi === 'vllm' && multimodalModel === 'vllm_current' && !textgenerationwebui_settings.vllm_model) {
        throw new Error('vLLM model is not set.');
    }

    if (multimodalApi === 'custom' && !oai_settings.custom_url) {
        throw new Error('Custom API URL is not set.');
    }

    if (multimodalApi === 'custom' && multimodalModel === 'custom_custom' && !extension_settings.caption.custom_model) {
        throw new Error('Custom OpenAI-compatible Model ID is not set.');
    }

    if (multimodalApi === 'aimlapi' && !secret_state[SECRET_KEYS.AIMLAPI]) {
        throw new Error('AI/ML API key is not set.');
    }

    if (multimodalApi === 'moonshot' && !secret_state[SECRET_KEYS.MOONSHOT]) {
        throw new Error('Moonshot AI API key is not set.');
    }

    if (multimodalApi === 'nanogpt' && !secret_state[SECRET_KEYS.NANOGPT]) {
        throw new Error('NanoGPT API key is not set.');
    }

    if (multimodalApi === 'electronhub' && !secret_state[SECRET_KEYS.ELECTRONHUB]) {
        throw new Error('Electron Hub API key is not set.');
    }

    if (multimodalApi === 'chutes' && !secret_state[SECRET_KEYS.CHUTES]) {
        throw new Error('Chutes API key is not set.');
    }

    if (multimodalApi === 'zai' && !secret_state[SECRET_KEYS.ZAI]) {
        throw new Error('Z.AI API key is not set.');
    }

    if (multimodalApi === 'pollinations' && oai_settings.pollinations_endpoint !== POLLINATIONS_ENDPOINT.ANONYMOUS && !secret_state[SECRET_KEYS.POLLINATIONS]) {
        throw new Error('Pollinations API key is not set.');
    }

    if (multimodalApi === 'workers_ai' && (!secret_state[SECRET_KEYS.WORKERS_AI] || !oai_settings.workers_ai_account_id)) {
        throw new Error('Workers AI API key or account ID is not set.');
    }
}

/** SillyBunny: what a click on the message about the missing extension does, now and after a load of the page. */
export const openWebLlmInstaller = () => openThirdPartyExtensionMenu('https://github.com/SillyTavern/Extension-WebLLM');

/**
 * Check if the WebLLM extension is installed and supported.
 * @returns {boolean} Whether the extension is installed and supported
 */
export function isWebLlmSupported() {
    if (!('gpu' in navigator)) {
        const warningKey = 'webllm_browser_warning_shown';
        if (!sessionStorage.getItem(warningKey)) {
            toastr.error(t`Your browser does not support the WebGPU API. Please use a different browser.`, 'WebLLM', {
                preventDuplicates: true, // SillyBunny: without upstream's timeOut of 0, because the notification centre keeps the message.
            });
            sessionStorage.setItem(warningKey, '1');
        }
        return false;
    }

    if (!('llm' in SillyTavern)) {
        const warningKey = 'webllm_extension_warning_shown';
        if (!sessionStorage.getItem(warningKey)) {
            toastr.error(t`WebLLM extension is not installed. Click here to install it.`, 'WebLLM', {
                preventDuplicates: true, // SillyBunny: as above.
                about: 'webllm-extension', // SillyBunny: one entry in the notification centre
                onclick: openWebLlmInstaller,
                kept: { action: { name: 'install-webllm', values: {} } }, // SillyBunny: the click works after a load of the page too.
            });
            sessionStorage.setItem(warningKey, '1');
        }
        return false;
    }

    return true;
}

/**
 * Generates text in response to a chat prompt using WebLLM.
 * @param {any[]} messages Messages to use for generating
 * @param {object} params Additional parameters
 * @returns {Promise<string>} Generated response
 */
export async function generateWebLlmChatPrompt(messages, params = {}) {
    if (!isWebLlmSupported()) {
        throw new Error('WebLLM extension is not installed.');
    }

    console.debug('WebLLM chat completion request:', messages, params);
    const engine = SillyTavern.llm;
    const response = await engine.generateChatPrompt(messages, params);
    console.debug('WebLLM chat completion response:', response);
    return response;
}

/**
 * Counts the number of tokens in the provided text using WebLLM's default model.
 * Fallbacks to the current model's tokenizer if WebLLM token count fails.
 * @param {string} text Text to count tokens in
 * @returns {Promise<number>} Number of tokens in the text
 */
export async function countWebLlmTokens(text) {
    if (!isWebLlmSupported()) {
        throw new Error('WebLLM extension is not installed.');
    }

    try {
        const engine = SillyTavern.llm;
        const response = await engine.countTokens(text);
        return response;
    } catch (error) {
        // Fallback to using current model's tokenizer
        return await getTokenCountAsync(text);
    }
}

/**
 * Gets the size of the context in the WebLLM's default model.
 * @returns {Promise<number>} Size of the context in the WebLLM model
 */
export async function getWebLlmContextSize() {
    if (!isWebLlmSupported()) {
        throw new Error('WebLLM extension is not installed.');
    }

    const engine = SillyTavern.llm;
    await engine.loadModel();
    const model = await engine.getCurrentModelInfo();
    return model?.context_size;
}

/**
 * It uses the profiles to send a generate request to the API.
 */
/**
 * Gets the additional parameters a Connection Profile saved, as a request field.
 * A profile saved before the feature existed has none; the request then uses the ones of its source.
 * @param {object} profile Connection profile
 * @returns {{additional_parameters?: object}} Field to spread into the request data
 */
function getProfileAdditionalParameters(profile) {
    const saved = profile?.['additional-parameters'];
    if (typeof saved !== 'string') return {};
    if (!saved.trim()) return { additional_parameters: {} };
    try {
        const parsed = JSON.parse(saved);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { additional_parameters: parsed } : {};
    } catch {
        return {};
    }
}

export class ConnectionManagerRequestService {
    static defaultSendRequestParams = {
        stream: false,
        signal: null,
        extractData: true,
        includePreset: true,
        includeInstruct: true,
        instructSettings: {},
        modelOverride: '',
    };

    static getAllowedTypes() {
        return {
            openai: t`Chat Completion`,
            textgenerationwebui: t`Text Completion`,
        };
    }

    /**
     * @param {string} profileId
     * @param {string | (import('../custom-request.js').ChatCompletionMessage & {ignoreInstruct?: boolean})[]} prompt
     * @param {number} maxTokens
     * @param {Object} custom
     * @param {boolean?} [custom.stream=false]
     * @param {AbortSignal?} [custom.signal]
     * @param {boolean?} [custom.extractData=true]
     * @param {boolean?} [custom.includePreset=true]
     * @param {boolean?} [custom.includeInstruct=true]
     * @param {Partial<InstructSettings>?} [custom.instructSettings] Override instruct settings
     * SillyBunny: An isolated request can target a different model without changing the saved profile.
     * @param {string?} [custom.modelOverride] Override model name
     * @param {Record<string, any>} [overridePayload] - Override payload for the request
     * @returns {Promise<import('../custom-request.js').ExtractedData | (() => AsyncGenerator<import('../custom-request.js').StreamResponse>)>} If not streaming, returns extracted data; if streaming, returns a function that creates an AsyncGenerator
     */
    static async sendRequest(profileId, prompt, maxTokens, custom = this.defaultSendRequestParams, overridePayload = {}) {
        const { stream, signal, extractData, includePreset, includeInstruct, instructSettings, modelOverride } = { ...this.defaultSendRequestParams, ...custom };

        const context = SillyTavern.getContext();
        if (context.extensionSettings.disabledExtensions.includes('connection-manager')) {
            throw new Error('Connection Manager is not available');
        }

        const profile = this.getProfile(profileId);
        const selectedApiMap = this.validateProfile(profile);
        const profileRequestOverrides = getChatCompletionProfileRequestOverrides(profile, overridePayload);
        // SillyBunny: the server gives a request without a key ID the active key, which can belong to another server than the one of the profile.
        const { getRequestConnection, replaceResolvedParameters } = await import('./connection-manager/profile-server-credentials.js');
        await waitForServerKey(); // SillyBunny: the active key can still be the one of the server that was used before.

        try {
            switch (selectedApiMap.selected) {
                case 'openai': {
                    if (!selectedApiMap.source) {
                        throw new Error(`API type ${selectedApiMap.selected} does not support chat completions`);
                    }

                    const reverseProxyFields = getChatCompletionProfileReverseProxy(profile, selectedApiMap.source);

                    const model = typeof modelOverride === 'string' && modelOverride.trim()
                        ? modelOverride.trim()
                        : profile.model;
                    const messages = Array.isArray(prompt) ? prompt : [{ role: 'user', content: prompt }];
                    let customConnection = getProfileCustomConnection(profile);
                    if (customConnection === null) {
                        if (!overridePayload.custom_connection) throw new Error('This profile excludes its Custom connection. Supply a complete custom_connection override.');
                        customConnection = overridePayload.custom_connection;
                    } else if (customConnection === undefined && selectedApiMap.source === 'custom') {
                        const preset = includePreset ? getPresetManager('openai')?.getCompletionPresetByName(profile.preset) : {};
                        // SillyBunny: a profile from before Custom providers can name its endpoint profile instead of recording a URL.
                        const { profile: legacyProfile, unbound } = resolveNamedCustomEndpointProfile(profile, custom_endpoint_presets);
                        customConnection = resolveLegacyCustomConnection(oai_settings, legacyProfile, preset ?? {}, secret_state[SECRET_KEYS.CUSTOM]?.find(item => item.active)?.id ?? null);
                        if (customConnection && unbound) customConnection.credential = { mode: 'unbound' };
                        if (customConnection) replaceResolvedParameters(customConnection, legacyProfile, preset); // SillyBunny: the live headers can hold the token of another server.
                    }
                    if (customConnection) {
                        // SillyBunny: retain profile behaviour, but compatibility projections cannot replace the tuple.
                        for (const field of ['custom_include_headers', 'custom_include_body', 'custom_exclude_body']) {
                            if (!Object.hasOwn(profile, 'custom-connection') && profileRequestOverrides.overrides[field] !== undefined) {
                                customConnection.settings[field] = profileRequestOverrides.overrides[field];
                            }
                            delete profileRequestOverrides.overrides[field];
                        }
                        const overrides = { ...overridePayload };
                        delete overrides.custom_connection;
                        return await context.ChatCompletionService.processRequest({
                            stream, messages, max_tokens: maxTokens, ...reverseProxyFields,
                            ...profileRequestOverrides.overrides,
                            ...(modelOverride?.trim() ? { model: modelOverride.trim() } : {}),
                            ...overrides, __connectionProfileRequestFields: profileRequestOverrides.profileFieldNames,
                        }, { presetName: includePreset ? profile.preset : undefined, customConnection }, extractData, signal);
                    }
                    // SillyBunny: the server, its key and its headers, which can be missing in the profile.
                    const connection = getRequestConnection(profile, selectedApiMap, {
                        url: overridePayload[`${selectedApiMap.source}_url`] || undefined,
                        preset: includePreset ? getProfileCompletionPreset(profile) : null,
                    });
                    const ccRequestData = {
                        stream,
                        messages,
                        max_tokens: maxTokens,
                        model: model ?? connection.model,
                        chat_completion_source: selectedApiMap.source,
                        ...getProfileAdditionalParameters(profile),
                        ...(selectedApiMap.source === 'openrouter' && profile['openrouter-providers']
                            ? { provider: JSON.parse(profile['openrouter-providers']) } : {}),
                        secret_id: connection.secretId,
                        ...connection.parameters,
                        // SillyBunny: direct profile requests do not run the profile's slash commands,
                        // so recover reverse proxy fields from the profile preset or current proxy state.
                        ...reverseProxyFields,
                        custom_prompt_post_processing: profile['prompt-post-processing'],
                        service_tier: getProfileServiceTier(profile),
                        // SillyBunny: persist profile-scoped reasoning and image request settings through the shared request path.
                        ...profileRequestOverrides.overrides,
                        ...overridePayload,
                        __connectionProfileRequestFields: [
                            ...profileRequestOverrides.profileFieldNames,
                            ...(!Object.hasOwn(overridePayload, 'service_tier') ? ['service_tier'] : []),
                        ],
                    };

                    // Only set the URL field for the actual API source to avoid contaminating
                    // unrelated source URL fields that may be read from global settings
                    switch (selectedApiMap.source) {
                        case 'custom':
                            ccRequestData.custom_url = connection.url;
                            break;
                        case 'vertexai':
                            ccRequestData.vertexai_region = overridePayload.vertexai_region || profile['api-url'];
                            break;
                        case 'zai':
                            ccRequestData.zai_endpoint = overridePayload.zai_endpoint || profile['api-url'];
                            break;
                        case 'siliconflow':
                            ccRequestData.siliconflow_endpoint = overridePayload.siliconflow_endpoint || profile['api-url'];
                            break;
                        case 'minimax':
                            ccRequestData.minimax_endpoint = overridePayload.minimax_endpoint || profile['api-url'];
                            break;
                        case 'pollinations':
                            ccRequestData.pollinations_endpoint = overridePayload.pollinations_endpoint || profile['api-url'];
                            break;
                        // SillyBunny: honor LinkAPI region saved on the connection profile.
                        case 'linkapi':
                            ccRequestData.linkapi_endpoint = overridePayload.linkapi_endpoint || profile['api-url'];
                            break;
                        // SillyBunny: KoboldCpp's own Chat Completions API.
                        case 'koboldcpp':
                            ccRequestData.koboldcpp_url = connection.url;
                            break;
                    }

                    return await context.ChatCompletionService.processRequest(
                        ccRequestData,
                        {
                            presetName: includePreset ? profile.preset : undefined,
                        }, extractData, signal);
                }
                case 'textgenerationwebui': {
                    if (!selectedApiMap.type) {
                        throw new Error(`API type ${selectedApiMap.selected} does not support text completions`);
                    }

                    const connection = getRequestConnection(profile, selectedApiMap, { url: overridePayload.api_server }); // SillyBunny: the server and its key, which can be missing in the profile.
                    return await context.TextCompletionService.processRequest({
                        stream,
                        prompt,
                        max_tokens: maxTokens,
                        model: profile.model,
                        api_type: selectedApiMap.type,
                        service_tier: getProfileServiceTier(profile),
                        api_server: connection.url,
                        secret_id: connection.secretId,
                        ...overridePayload,
                    }, {
                        instructName: includeInstruct ? profile.instruct : undefined,
                        presetName: includePreset ? profile.preset : undefined,
                        instructSettings: includeInstruct ? instructSettings : undefined,
                    }, extractData, signal);
                }
                default: {
                    throw new Error(`Unknown API type ${selectedApiMap.selected}`);
                }
            }
        } catch (error) {
            throw new Error(Object.hasOwn(profile, 'custom-connection') ? `API request failed: ${error.message}` : 'API request failed', { cause: error });
        }
    }

    /**
    * If using text completion, return a formatted prompt string given an array of messages, a given profile ID, and optional instruct settings.
    * If using chat completion, simply return the given prompt as-is.
    * @param {ChatCompletionMessage[]} prompt An array of prompt messages.
    * @param {string} profileId ID of a given connection profile (from which to infer a completion preset).
    * @param {InstructSettings} instructSettings optional instruct settings
    */
    static constructPrompt(prompt, profileId, instructSettings = null) {
        const context = SillyTavern.getContext();
        const profile = this.getProfile(profileId);
        const selectedApiMap = this.validateProfile(profile);
        const instructName = profile.instruct;

        switch (selectedApiMap.selected) {
            case 'openai': {
                if (!selectedApiMap.source) {
                    throw new Error(`API type ${selectedApiMap.selected} does not support chat completions`);
                }
                return prompt;
            }
            case 'textgenerationwebui': {
                if (!selectedApiMap.type) {
                    throw new Error(`API type ${selectedApiMap.selected} does not support text completions`);
                }
                return context.TextCompletionService.constructPrompt(prompt, instructName, instructSettings);
            }
            default: {
                throw new Error(`Unknown API type ${selectedApiMap.selected}`);
            }
        }
    }

    /**
     * Respects allowed types.
     * @returns {import('./connection-manager/index.js').ConnectionProfile[]}
     */
    static getSupportedProfiles() {
        const context = SillyTavern.getContext();
        if (context.extensionSettings.disabledExtensions.includes('connection-manager')) {
            throw new Error('Connection Manager is not available');
        }

        const profiles = context.extensionSettings.connectionManager.profiles;
        return profiles.filter((p) => this.isProfileSupported(p));
    }

    /**
     * Return profile data given the profile ID
     * @param {string} profileId
     * @returns {import('./connection-manager/index.js').ConnectionProfile?} [profile]
     * @throws {Error}
     */
    static getProfile(profileId) {
        const profile = SillyTavern.getContext().extensionSettings.connectionManager.profiles.find((p) => p.id === profileId);
        if (!profile) throw new Error(`Profile not found (ID: ${profileId})`);
        return profile;
    }

    /**
     * Creates a model icon Image element for the given profile (or the currently selected profile).
     * Returns null if the profile is not found, has no API, or Connection Manager is unavailable.
     * @param {string} [profileId] - Profile ID. If omitted, uses the currently selected profile.
     * @returns {HTMLImageElement | null}
     */
    static getProfileIcon(profileId) {
        if ((SillyTavern.getContext()).extensionSettings.disabledExtensions.includes('connection-manager')) {
            return null;
        }

        const id = profileId ?? (SillyTavern.getContext()).extensionSettings.connectionManager.selectedProfile;
        if (!id) return null;

        try {
            const profile = this.getProfile(id);
            if (!profile?.api) return null;
            // SillyBunny: a profile can name its API by an alias, such as koboldcpp-chat, that has no icon of its own.
            const api = CONNECT_API_MAP[profile.api];
            return createModelIcon(api?.source || api?.type || api?.selected || profile.api, profile.model);
        } catch {
            return null;
        }
    }

    /**
     * @param {import('./connection-manager/index.js').ConnectionProfile?} [profile]
     * @returns {boolean}
     */
    static isProfileSupported(profile) {
        if (!profile || !profile.api) {
            return false;
        }

        const apiMap = CONNECT_API_MAP[profile.api];
        if (!apiMap || !Object.hasOwn(this.getAllowedTypes(), apiMap.selected)) {
            return false;
        }

        // Some providers not need model, like koboldcpp. But I don't want to check by provider.
        switch (apiMap.selected) {
            case 'openai':
                return !!apiMap.source;
            case 'textgenerationwebui':
                return !!apiMap.type;
        }

        return false;
    }

    /**
     * @param {import('./connection-manager/index.js').ConnectionProfile?} [profile]
     * @return {import('../slash-commands.js').ConnectAPIMap}
     * @throws {Error}
     */
    static validateProfile(profile) {
        if (!profile) {
            throw new Error('Could not find profile.');
        }
        if (!profile.api) {
            throw new Error('Select a connection profile that has an API');
        }

        const context = SillyTavern.getContext();
        const selectedApiMap = context.CONNECT_API_MAP[profile.api];
        if (!selectedApiMap) {
            throw new Error(`Unknown API type ${profile.api}`);
        }
        if (!Object.hasOwn(this.getAllowedTypes(), selectedApiMap.selected)) {
            throw new Error(`API type ${selectedApiMap.selected} is not supported. Supported types: ${Object.values(this.getAllowedTypes()).join(', ')}`);
        }

        return selectedApiMap;
    }

    /**
     * Create profiles dropdown and updates select element accordingly. Use onChange, onCreate, unUpdate, onDelete callbacks for custom behaviour. e.g updating extension settings.
     * @param {string} selector
     * @param {string} initialSelectedProfileId
     * @param {(profile?: import('./connection-manager/index.js').ConnectionProfile) => Promise<void> | void} onChange - 3 cases. 1- When user selects new profile. 2- When user deletes selected profile. 3- When user updates selected profile.
     * @param {(profile: import('./connection-manager/index.js').ConnectionProfile) => Promise<void> | void} onCreate
     * @param {(oldProfile: import('./connection-manager/index.js').ConnectionProfile, newProfile: import('./connection-manager/index.js').ConnectionProfile) => Promise<void> | void} unUpdate
     * @param {(profile: import('./connection-manager/index.js').ConnectionProfile) => Promise<void> | void} onDelete
     */
    static handleDropdown(
        selector,
        initialSelectedProfileId,
        onChange = () => { },
        onCreate = () => { },
        unUpdate = () => { },
        onDelete = () => { },
    ) {
        const context = SillyTavern.getContext();
        if (context.extensionSettings.disabledExtensions.includes('connection-manager')) {
            throw new Error('Connection Manager is not available');
        }

        /**
         * @type {JQuery<HTMLSelectElement>}
         */
        const dropdown = $(selector);

        if (!dropdown || !dropdown.length) {
            throw new Error(`Could not find dropdown with selector ${selector}`);
        }

        dropdown.empty();

        // Create default option using document.createElement
        const defaultOption = document.createElement('option');
        defaultOption.value = '';
        defaultOption.textContent = 'Select a Connection Profile';
        defaultOption.dataset.i18n = 'Select a Connection Profile';
        dropdown.append(defaultOption);

        const profiles = context.extensionSettings.connectionManager.profiles;

        // Create optgroups using document.createElement
        const groups = {};
        for (const [apiType, groupLabel] of Object.entries(this.getAllowedTypes())) {
            const optgroup = document.createElement('optgroup');
            optgroup.label = groupLabel;
            groups[apiType] = optgroup;
        }

        const sortedProfilesByGroup = {};
        for (const apiType of Object.keys(this.getAllowedTypes())) {
            sortedProfilesByGroup[apiType] = [];
        }

        for (const profile of profiles) {
            if (this.isProfileSupported(profile)) {
                const apiMap = CONNECT_API_MAP[profile.api];
                if (sortedProfilesByGroup[apiMap.selected]) {
                    sortedProfilesByGroup[apiMap.selected].push(profile);
                }
            }
        }

        // Sort each group alphabetically and add to dropdown
        for (const [apiType, groupProfiles] of Object.entries(sortedProfilesByGroup)) {
            if (groupProfiles.length === 0) continue;

            groupProfiles.sort((a, b) => a.name.localeCompare(b.name));

            const group = groups[apiType];
            for (const profile of groupProfiles) {
                const option = document.createElement('option');
                option.value = profile.id;
                option.textContent = profile.name;
                group.appendChild(option);
            }
        }

        for (const group of Object.values(groups)) {
            if (group.children.length > 0) {
                dropdown.append(group);
            }
        }

        const selectedProfile = profiles.find((p) => p.id === initialSelectedProfileId);
        if (selectedProfile) {
            dropdown.val(selectedProfile.id);
        }

        context.eventSource.on(context.eventTypes.CONNECTION_PROFILE_CREATED, async (profile) => {
            const isSupported = this.isProfileSupported(profile);
            if (!isSupported) {
                return;
            }

            const group = groups[CONNECT_API_MAP[profile.api].selected];
            const option = document.createElement('option');
            option.value = profile.id;
            option.textContent = profile.name;
            group.appendChild(option);

            await onCreate(profile);
        });

        context.eventSource.on(context.eventTypes.CONNECTION_PROFILE_UPDATED, async (oldProfile, newProfile) => {
            const currentSelected = dropdown.val();
            const isSelectedProfile = currentSelected === oldProfile.id;
            await unUpdate(oldProfile, newProfile);

            if (!this.isProfileSupported(newProfile)) {
                if (isSelectedProfile) {
                    dropdown.val('');
                    dropdown.trigger('change');
                }
                return;
            }

            const group = groups[CONNECT_API_MAP[newProfile.api].selected];
            const oldOption = group.querySelector(`option[value="${oldProfile.id}"]`);
            if (oldOption) {
                oldOption.remove();
            }

            const option = document.createElement('option');
            option.value = newProfile.id;
            option.textContent = newProfile.name;
            group.appendChild(option);

            if (isSelectedProfile) {
                // Ackchyually, we don't need to reselect but what if id changes? It is not possible for now I couldn't stop myself.
                dropdown.val(newProfile.id);
                dropdown.trigger('change');
            }
        });

        context.eventSource.on(context.eventTypes.CONNECTION_PROFILE_DELETED, async (profile) => {
            const currentSelected = dropdown.val();
            const isSelectedProfile = currentSelected === profile.id;
            if (!this.isProfileSupported(profile)) {
                return;
            }

            const group = groups[CONNECT_API_MAP[profile.api].selected];
            const optionToRemove = group.querySelector(`option[value="${profile.id}"]`);
            if (optionToRemove) {
                optionToRemove.remove();
            }

            if (isSelectedProfile) {
                dropdown.val('');
                dropdown.trigger('change');
            }

            await onDelete(profile);
        });

        dropdown.on('change', async () => {
            const profileId = dropdown.val();
            const profile = context.extensionSettings.connectionManager.profiles.find((p) => p.id === profileId);
            await onChange(profile);
        });
    }
}
