/*
* CODE FOR OPENAI SUPPORT
* By CncAnon (@CncAnon1)
* https://github.com/CncAnon1/TavernAITurbo
*/
// SillyBunny: the server reads Exclude Body Parameters as YAML.
import { Fuse, DOMPurify, yaml } from '../lib.js';

import {
    abortStatusCheck,
    cancelStatusCheck,
    characters,
    event_types,
    eventSource,
    extension_prompt_roles,
    extension_prompt_types,
    Generate,
    getCurrentChatId,
    getExtensionPrompt,
    getExtensionPromptMaxDepth,
    getMediaDisplay,
    getMediaIndex,
    getRequestHeaders,
    is_send_press,
    main_api,
    name1,
    name2,
    resultCheckStatus,
    saveSettings,
    saveSettingsDebounced,
    setOnlineStatus,
    startStatusLoading,
    substituteParams,
    substituteParamsExtended,
    refreshMessageModelIcons,
    system_message_types,
    this_chid,
} from '../script.js';
import { getGroupNames, selected_group } from './group-chats.js';

import {
    chatCompletionDefaultPrompts,
    INJECTION_POSITION,
    Prompt,
    PromptManager,
    promptManagerDefaultPromptOrders,
} from './PromptManager.js';

import { forceCharacterEditorTokenize, getCustomStoppingStrings, persona_description_positions, power_user } from './power-user.js';
// SillyBunny: Manual endpoint profiles can rotate a saved Custom secret.
import { rotateSecret, SECRET_KEYS, secret_state, writeSecret, updateSecretDisplay } from './secrets.js';
import { CUSTOM_CONNECTION_FIELDS, CUSTOM_CREDENTIAL_KEYS, CUSTOM_PROVIDER_CONTROLS, applyCustomSnapshot, captureCustomConnection, captureCustomFields, ensureCustomProviderState, getCustomAuth, getCustomProvider, listCustomProviders, normalizeCustomEndpoint, reconcileCustomCredential, settingsForCustomRequest, switchCustomProvider, validateCustomSnapshot } from './custom-providers.js';

import { getEventSourceStream } from './sse-stream.js';
import { fetchResumable } from './resumable-generation.js';
import { applyGenerationRequestControls, isGenerationLengthFinish } from './generation-request-controls.js';
import {
    cancelDebounce,
    createThumbnail,
    delay,
    download,
    escapeHtml,
    getAudioDurationFromDataURL,
    getBase64Async,
    getFileText,
    getImageSizeFromDataURL,
    getSortableDelay,
    getStringHash,
    getVideoDurationFromDataURL,
    isDataURL,
    isFalseBoolean,
    isTrueBoolean,
    isUuid,
    isValidUrl,
    parseJsonFile,
    resetScrollHeight,
    stringFormat,
    textValueMatcher,
    uuidv4,
} from './utils.js';
import { countChatCompletionPayloadTokensOpenAIAsync, countTokensOpenAIAsync, getTokenizerModel, primeOpenAITokenCache } from './tokenizers.js';
import { isMobile } from './RossAscends-mods.js';
import { saveLogprobsForActiveMessage } from './logprobs.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { renderTemplateAsync } from './templates.js';
import { SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { confirmVerb } from './sillybunny-delete-confirm.js'; // SillyBunny: names a confirm's response with a verb.
import { shouldForwardChatId } from './local-url-utils.js'; // SillyBunny: decides which requests carry chat_id for provider cache routing.
import { t } from './i18n.js';
// SillyBunny: a dialog adapter that fails to load is reported, and the dialog does not open.
import { importOrReport } from './deferred-module.js';
import { ToolManager } from './tool-calling.js';
import { accountStorage } from './util/AccountStorage.js';
import { COMETAPI_IGNORE_PATTERNS, IGNORE_SYMBOL, MEDIA_DISPLAY, MEDIA_TYPE } from './constants.js';
import { setOpenRouterProviders, syncNanoGptProvidersForModel, syncOpenRouterProvidersForModel, updateNanoGptProvidersWarning, updateOpenRouterProvidersWarning } from './textgen-models.js';
import { getNanoGptServiceTiers, isNanoGptPayg, updateServiceTierOptions } from './service-tiers.js';
import { hasTextOrArrayPayload, shouldRetainContextAtDepth, stripHtmlTagsFromContext, stripOocBlocksFromContext } from './ooc-blocks.js';
import { checkPostInterceptChatBudget, shouldCheckPostInterceptChatBudget } from './openai-prompt-budget.js';
// SillyBunny: Connect with an empty key marks the key field and says what is missing.
import { flagMissingKey } from './sillybunny-connection-notices.js';
import { deferStatusCheck, prepareConnection, waitForServerKey } from './sillybunny-connection-state.js'; // SillyBunny: a status check waits until the server URL and its key are set.
// SillyBunny: keep Chat Completion preset, endpoint profile, favorites, and model search logic out of this upstream-origin file.
import {
    buildChatCompletionPresetForSave,
    buildChatCompletionSamplingProfileKey,
    buildChatCompletionSamplingSettingsSnapshot,
    buildCustomEndpointPresetForSave,
    buildReverseProxyPresetForSave,
    createOpenAIModelSearchController,
    fillMissingCustomEndpointParameters,
    ensureModelFavoritesStore,
    findCustomEndpointPresetByName,
    getChatCompletionSamplingProfileLookupKeys,
    isNoKeyEntry,
    isSameServer,
    migrateNanoGptProviderSettings,
    normalizeCustomEndpointPreset,
    normalizeReverseProxyPreset,
    pickCustomEndpointParameters,
    removeCustomEndpointPreset,
    resolveCustomEndpointSelectionBySecretId,
    resolveSavedCustomEndpointSelection,
    shouldIncludeSamplingFieldsInPreset,
    upsertCustomEndpointPreset,
} from './openai-preset-utils.js';
import {
    POLICY_SCHEMA_VERSION,
    applySamplingParameterPolicy,
    createSamplingRequestContext,
    createSamplingTargetKey,
    getChatLegacyExclusions,
    getTargetSamplingPolicy,
    normalizeStoredSamplingPolicies,
    normalizeTransmissionState,
    // SillyBunny: Send takes priority over server exclusions.
    resolveEffectiveParameterDecision,
    setTargetParameterState,
} from './sampling-parameter-policy.js';
import { applyClaude45SamplerExclusion, applyClaudeModelParameterConstraints, applyKimiK3ModelParameterConstraints, isKimiK3Model } from './openai-model-capabilities.js';
import { TOOL_CALL_RECURSE_LIMIT_DEFAULT, normalizeToolCallRecurseLimit } from './tool-call-recurse-limit.js';
import { LINKAPI_ENDPOINT, getLinkApiRequestFormat } from './linkapi-utils.js';
// SillyBunny: the KoboldCpp Chat Completion state and model list live in the KoboldCpp module to keep this file close to upstream.
import { getKoboldCppChatState, refreshKoboldCppModels } from './sillybunny-koboldcpp-models.js';
// SillyBunny: the Chat Completion settings drawers are built by the settings content module to keep this file close to upstream.
import { OPENAI_SETTINGS_GROUPS, groupSettingsIntoDrawers, syncGroupedSettingsVisibility } from './sillybunny-settings-content.js';
// SillyBunny: failed requests show the provider's own message and a hint instead of only the HTTP reason.
import { StatedError, createFailedResponseError, raiseNotice, showRequestError, getFailureStatus, withdrawNotice } from './sillybunny-request-errors.js';
import { fetchSave } from './csrf-token-refresh.js'; // SillyBunny: see saveOpenAIPreset().
import { isProviderErrorPayload } from './sillybunny-provider-message.js';
// SillyBunny: model details for the shared picker rows of the Connections select rows.
import { registerOptionDetails } from './sillybunny-editor/option-details.js';
import { describeAimlapiModel, describeChutesModel, describeElectronHubModel, describeOpenRouterModel } from './sillybunny-model-details.js';
import { reportReplacedModel, reportSavedPreset, reportUnsavedPreset } from './sillybunny-model-options.js';
import { IN_CHAT_AGENT_PROMPT_KEY_PREFIX, RUNTIME_AGENTS_IDENTIFIER, collectInChatAgentInspectionRecords, getInChatAgentContributionKind, isInChatAgentPromptIdentifier, trimOldestRetainedContribution } from './in-chat-agent-inspection.js';

export {
    openai_messages_count,
    oai_settings,
    loadOpenAISettings,
    setOpenAIMessages,
    setOpenAIMessageExamples,
    setupChatCompletionPromptManager,
    sendOpenAIRequest,
    TokenHandler,
    IdentifierNotFoundError,
    Message,
    MessageCollection,
    // SillyBunny: the KoboldCpp model switcher reconnects after KoboldCpp loads a model.
    getStatusOpen,
};

let openai_messages_count = 0;

const default_main_prompt = 'Write {{char}}\'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.';
const default_nsfw_prompt = '';
const default_jailbreak_prompt = '';
const default_impersonation_prompt = '[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don\'t write as {{char}} or system. Don\'t describe actions of {{char}}.]';
const default_assistant_impersonation = '{{user}}:';
const default_enhance_definitions_prompt = 'If you have more knowledge of {{char}}, add to the character\'s lore and personality to enhance them but keep the Character Sheet\'s definitions absolute.';
const default_wi_format = '{0}';
const default_new_chat_prompt = '[Start a new Chat]';
const default_new_group_chat_prompt = '[Start a new group chat. Group members: {{group}}]';
const default_new_example_chat_prompt = '[Example Chat]';
const default_continue_nudge_prompt = '[Continue your last message without repeating its original content.]';
const default_bias = 'Default (none)';
const default_personality_format = '{{personality}}';
const default_scenario_format = '{{scenario}}';
const legacy_group_nudge_prompt = '[Write the next reply only as {{char}}.]';
const default_group_nudge_prompt = '[Group chat turn: write the next reply only as {{char}}. The full conversation matters: {{char}} may address, react to, interrupt, answer, agree with, disagree with, or ask questions of any participant, not only {{user}}. Other participants currently present: {{notChar}}. Do not write dialogue or actions for anyone except {{char}}.]';
const default_bias_presets = {
    [default_bias]: [],
    'Anti-bond': [
        { id: '22154f79-dd98-41bc-8e34-87015d6a0eaf', text: ' bond', value: -50 },
        { id: '8ad2d5c4-d8ef-49e4-bc5e-13e7f4690e0f', text: ' future', value: -50 },
        { id: '52a4b280-0956-4940-ac52-4111f83e4046', text: ' bonding', value: -50 },
        { id: 'e63037c7-c9d1-4724-ab2d-7756008b433b', text: ' connection', value: -25 },
    ],
};

// SillyBunny: a message that carries media or tool invocations and no text still counts as a prompt payload.
function hasPromptPayload(chatItem) {
    return hasTextOrArrayPayload(chatItem?.content, [
        chatItem?.media,
        chatItem?.invocations,
    ]);
}

const max_2k = 2047;
const max_4k = 4095;
const max_8k = 8191;
const max_16k = 16383;
const max_32k = 32767;
const max_64k = 65535;
const max_128k = 128 * 1000;
const max_200k = 200 * 1000;
const max_256k = 256 * 1000;
const max_400k = 400 * 1000;
const max_1mil = 1000 * 1000;
const max_1050k = 1050 * 1000;
const max_2mil = 2000 * 1000;
const unlocked_max = max_2mil;
const oai_max_temp = 2.0;
const claude_max_temp = 1.0;
const mistral_max_temp = 1.5;
const openrouter_website_model = 'OR_Website';
const openai_max_stop_strings = 4;

const textCompletionModels = [
    'gpt-3.5-turbo-instruct',
    'gpt-3.5-turbo-instruct-0914',
    'text-davinci-003',
    'text-davinci-002',
    'text-davinci-001',
    'text-curie-001',
    'text-babbage-001',
    'text-ada-001',
    'code-davinci-002',
    'code-davinci-001',
    'code-cushman-002',
    'code-cushman-001',
    'text-davinci-edit-001',
    'code-davinci-edit-001',
    'text-embedding-ada-002',
    'text-similarity-davinci-001',
    'text-similarity-curie-001',
    'text-similarity-babbage-001',
    'text-similarity-ada-001',
    'text-search-davinci-doc-001',
    'text-search-curie-doc-001',
    'text-search-babbage-doc-001',
    'text-search-ada-doc-001',
    'code-search-babbage-code-001',
    'code-search-ada-code-001',
];

let biasCache = undefined;
export let model_list = [];
// SillyBunny: the NanoGPT model list tells which models may take a flex or priority tier; the other two keep the reminder and the generation of a preset change.
let nanoGptModelList = [];
let hasShownPresetConnectionBindingReminder = false;
let settingsPresetChangeGeneration = 0;

export const chat_completion_sources = {
    OPENAI: 'openai',
    CLAUDE: 'claude',
    OPENROUTER: 'openrouter',
    AI21: 'ai21',
    MAKERSUITE: 'makersuite',
    GEMINI_INTERACTIONS: 'gemini_interactions',
    VERTEXAI: 'vertexai',
    MISTRALAI: 'mistralai',
    CUSTOM: 'custom',
    COHERE: 'cohere',
    PERPLEXITY: 'perplexity',
    GROQ: 'groq',
    ELECTRONHUB: 'electronhub',
    CHUTES: 'chutes',
    NANOGPT: 'nanogpt',
    DEEPSEEK: 'deepseek',
    AIMLAPI: 'aimlapi',
    XAI: 'xai',
    POLLINATIONS: 'pollinations',
    MOONSHOT: 'moonshot',
    FIREWORKS: 'fireworks',
    COMETAPI: 'cometapi',
    AZURE_OPENAI: 'azure_openai',
    OPENAI_RESPONSES: 'openai_responses',
    ZAI: 'zai',
    SILICONFLOW: 'siliconflow',
    MINIMAX: 'minimax',
    WORKERS_AI: 'workers_ai',
    LINKAPI: 'linkapi',
    KOBOLDCPP: 'koboldcpp', // SillyBunny: KoboldCpp's own Chat Completions API, apart from Text Completion KoboldCpp.
};

export const REVERSE_PROXY_SUPPORTED_SOURCES = [
    chat_completion_sources.CLAUDE,
    chat_completion_sources.OPENAI,
    chat_completion_sources.OPENAI_RESPONSES,
    chat_completion_sources.MISTRALAI,
    chat_completion_sources.MAKERSUITE,
    chat_completion_sources.GEMINI_INTERACTIONS,
    chat_completion_sources.VERTEXAI,
    chat_completion_sources.DEEPSEEK,
    chat_completion_sources.XAI,
    chat_completion_sources.ZAI,
    chat_completion_sources.MOONSHOT,
];

const REVERSE_PROXY_SOURCE_LABELS = {
    [chat_completion_sources.OPENAI]: 'OpenAI',
    [chat_completion_sources.OPENAI_RESPONSES]: 'OpenAI (Responses)',
    [chat_completion_sources.CLAUDE]: 'Claude',
    [chat_completion_sources.MISTRALAI]: 'MistralAI',
    [chat_completion_sources.MAKERSUITE]: 'AI Studio',
    [chat_completion_sources.GEMINI_INTERACTIONS]: 'Gemini Interactions API',
    [chat_completion_sources.VERTEXAI]: 'Vertex AI',
    [chat_completion_sources.DEEPSEEK]: 'DeepSeek',
    [chat_completion_sources.XAI]: 'xAI',
    [chat_completion_sources.ZAI]: 'Z.AI',
    [chat_completion_sources.MOONSHOT]: 'Moonshot',
};

const character_names_behavior = {
    NONE: -1,
    DEFAULT: 0,
    COMPLETION: 1,
    CONTENT: 2,
};

const continue_postfix_types = {
    NONE: '',
    SPACE: ' ',
    NEWLINE: '\n',
    DOUBLE_NEWLINE: '\n\n',
};

export const custom_prompt_post_processing_types = {
    NONE: '',
    /** @deprecated Use MERGE instead. */
    CLAUDE: 'claude',
    MERGE: 'merge',
    MERGE_TOOLS: 'merge_tools',
    SEMI: 'semi',
    SEMI_TOOLS: 'semi_tools',
    STRICT: 'strict',
    STRICT_TOOLS: 'strict_tools',
    SINGLE: 'single',
};

const openrouter_middleout_types = {
    AUTO: 'auto',
    ON: 'on',
    OFF: 'off',
};

export const reasoning_effort_types = {
    none: 'none',
    low: 'low',
    medium: 'medium',
    high: 'high',
    min: 'min',
    max: 'max',
    xhigh: 'xhigh',
};

export const reasoning_tag_styles = {
    think: 'think',
    thinking: 'thinking',
    thought: 'thought',
};

export const custom_reasoning_preset_types = {
    OPENAI: 'openai',
    GLM_5_1: 'glm_5_1',
    KIMI_K2: 'kimi_k2',
    CUSTOM: 'custom',
};

export const custom_reasoning_param_formats = {
    OPENAI: 'openai',
    BOOLEAN: 'boolean',
    STRING: 'string',
    THINKING_OBJECT: 'thinking_object',
};

export const verbosity_levels = {
    auto: 'auto',
    low: 'low',
    medium: 'medium',
    high: 'high',
};

export const tool_reasoning_modes = {
    DISABLED: 'disabled',
    SINCE_LAST_USER: 'since_last_user',
    ACTIVE_CHAIN: 'active_chain',
};

// Providers that support interleaved reasoning forwarding in tool-call chains.
const interleaved_reasoning_providers = [
    chat_completion_sources.OPENROUTER,
];

export const ZAI_ENDPOINT = {
    COMMON: 'common',
    CODING: 'coding',
};

export const POLLINATIONS_ENDPOINT = {
    AUTHENTICATED: 'authenticated',
    ANONYMOUS: 'anonymous',
};

export const SILICONFLOW_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

export const MINIMAX_ENDPOINT = {
    GLOBAL: 'global',
    CN: 'cn',
};

const sensitiveFields = [
    'reverse_proxy',
    'proxy_password',
    'custom_url',
    'custom_include_body',
    'custom_exclude_body',
    'custom_include_headers',
    // SillyBunny: KoboldCpp Chat Completion connection.
    'koboldcpp_url',
    'koboldcpp_include_body',
    'koboldcpp_exclude_body',
    'koboldcpp_include_headers',
    'vertexai_region',
    'vertexai_express_project_id',
    'azure_base_url',
    'azure_deployment_name',
    'workers_ai_account_id',
];

/**
 * preset_name -> [selector, setting_name, is_checkbox, is_connection, is_sampling]
 * The optional is_sampling flag marks fields for preset sampling binding and model sampling profiles.
 * @type {Record<string, [string, string, boolean, boolean, boolean?]>}
 */
export const settingsToUpdate = {
    chat_completion_source: ['#chat_completion_source', 'chat_completion_source', false, true, false],
    temperature: ['#temp_openai', 'temp_openai', false, false, true],
    frequency_penalty: ['#freq_pen_openai', 'freq_pen_openai', false, false, true],
    presence_penalty: ['#pres_pen_openai', 'pres_pen_openai', false, false, true],
    top_p: ['#top_p_openai', 'top_p_openai', false, false, true],
    claude_disable_temperature: ['#claude_disable_temperature', 'claude_disable_temperature', true, false, true],
    claude_disable_top_p: ['#claude_disable_top_p', 'claude_disable_top_p', true, false, true],
    top_k: ['#top_k_openai', 'top_k_openai', false, false, true],
    top_a: ['#top_a_openai', 'top_a_openai', false, false, true],
    min_p: ['#min_p_openai', 'min_p_openai', false, false, true],
    repetition_penalty: ['#repetition_penalty_openai', 'repetition_penalty_openai', false, false, true],
    max_context_unlocked: ['#oai_max_context_unlocked', 'max_context_unlocked', true, false, false],
    openai_model: ['#model_openai_select', 'openai_model', false, true],
    openai_token_limit_parameter: ['#openai_token_limit_parameter', 'openai_token_limit_parameter', false, true],
    claude_model: ['#model_claude_select', 'claude_model', false, true],
    openrouter_model: ['#model_openrouter_select', 'openrouter_model', false, true],
    openrouter_use_fallback: ['#openrouter_use_fallback', 'openrouter_use_fallback', true, true],
    openrouter_group_models: ['#openrouter_group_models', 'openrouter_group_models', false, true],
    openrouter_sort_models: ['#openrouter_sort_models', 'openrouter_sort_models', false, true],
    openrouter_providers: ['#openrouter_providers_chat', 'openrouter_providers', false, true],
    openrouter_service_tier: ['#openrouter_service_tier_chat', 'openrouter_service_tier', false, true],
    openrouter_quantizations: ['#openrouter_quantizations_chat', 'openrouter_quantizations', false, true],
    openrouter_allow_fallbacks: ['#openrouter_allow_fallbacks', 'openrouter_allow_fallbacks', true, true],
    openrouter_middleout: ['#openrouter_middleout', 'openrouter_middleout', false, true],
    tool_reasoning_mode: ['#tool_reasoning_mode', 'tool_reasoning_mode', false, false],
    ai21_model: ['#model_ai21_select', 'ai21_model', false, true],
    mistralai_model: ['#model_mistralai_select', 'mistralai_model', false, true],
    cohere_model: ['#model_cohere_select', 'cohere_model', false, true],
    perplexity_model: ['#model_perplexity_select', 'perplexity_model', false, true],
    groq_model: ['#model_groq_select', 'groq_model', false, true],
    chutes_model: ['#model_chutes_select', 'chutes_model', false, true],
    chutes_sort_models: ['#chutes_sort_models', 'chutes_sort_models', false, true],
    siliconflow_model: ['#model_siliconflow_select', 'siliconflow_model', false, true],
    siliconflow_endpoint: ['#siliconflow_endpoint', 'siliconflow_endpoint', false, true],
    minimax_model: ['#model_minimax_select', 'minimax_model', false, true],
    minimax_endpoint: ['#minimax_endpoint', 'minimax_endpoint', false, true],
    electronhub_model: ['#model_electronhub_select', 'electronhub_model', false, true],
    electronhub_sort_models: ['#electronhub_sort_models', 'electronhub_sort_models', false, true],
    electronhub_group_models: ['#electronhub_group_models', 'electronhub_group_models', false, true],
    nanogpt_model: ['#model_nanogpt_select', 'nanogpt_model', false, true],
    nanogpt_provider: ['', 'nanogpt_provider', false, true],
    nanogpt_allowed_providers: ['#nanogpt_allowed_providers', 'nanogpt_allowed_providers', false, true],
    nanogpt_ignored_providers: ['#nanogpt_ignored_providers', 'nanogpt_ignored_providers', false, true],
    nanogpt_payg_override: ['#nanogpt_payg_override', 'nanogpt_payg_override', true, true],
    nanogpt_service_tier: ['#nanogpt_service_tier', 'nanogpt_service_tier', false, true],
    deepseek_model: ['#model_deepseek_select', 'deepseek_model', false, true],
    aimlapi_model: ['#model_aimlapi_select', 'aimlapi_model', false, true],
    xai_model: ['#model_xai_select', 'xai_model', false, true],
    pollinations_model: ['#model_pollinations_select', 'pollinations_model', false, true],
    pollinations_endpoint: ['#pollinations_endpoint', 'pollinations_endpoint', false, true],
    moonshot_model: ['#model_moonshot_select', 'moonshot_model', false, true],
    fireworks_model: ['#model_fireworks_select', 'fireworks_model', false, true],
    cometapi_model: ['#model_cometapi_select', 'cometapi_model', false, true],
    custom_model: ['#custom_model_id', 'custom_model', false, true],
    custom_model_icon_detection: ['#custom_model_icon_detection', 'custom_model_icon_detection', true, true],
    custom_url: ['#custom_api_url_text', 'custom_url', false, true],
    custom_include_body: ['#custom_include_body', 'custom_include_body', false, true],
    custom_exclude_body: ['#custom_exclude_body', 'custom_exclude_body', false, true],
    custom_include_headers: ['#custom_include_headers', 'custom_include_headers', false, true],
    custom_prompt_post_processing: ['#custom_prompt_post_processing', 'custom_prompt_post_processing', false, true],
    // SillyBunny: KoboldCpp Chat Completion connection. The Additional Parameters popup reads its fields when it opens.
    koboldcpp_url: ['#koboldcpp_chat_url_text', 'koboldcpp_url', false, true],
    koboldcpp_include_body: ['', 'koboldcpp_include_body', false, true],
    koboldcpp_exclude_body: ['', 'koboldcpp_exclude_body', false, true],
    koboldcpp_include_headers: ['', 'koboldcpp_include_headers', false, true],
    google_model: ['#model_google_select', 'google_model', false, true],
    vertexai_model: ['#model_vertexai_select', 'vertexai_model', false, true],
    zai_model: ['#model_zai_select', 'zai_model', false, true],
    zai_endpoint: ['#zai_endpoint', 'zai_endpoint', false, true],
    linkapi_model: ['#model_linkapi_select', 'linkapi_model', false, true],
    linkapi_endpoint: ['#linkapi_endpoint', 'linkapi_endpoint', false, true],
    workers_ai_model: ['#model_workers_ai_select', 'workers_ai_model', false, true],
    workers_ai_account_id: ['#workers_ai_account_id', 'workers_ai_account_id', false, true],
    openai_max_context: ['#openai_max_context', 'openai_max_context', false, false],
    openai_max_tokens: ['#openai_max_tokens', 'openai_max_tokens', false, false],
    names_behavior: ['#names_behavior', 'names_behavior', false, false],
    send_if_empty: ['#send_if_empty_textarea', 'send_if_empty', false, false],
    impersonation_prompt: ['#impersonation_prompt_textarea', 'impersonation_prompt', false, false],
    new_chat_prompt: ['#newchat_prompt_textarea', 'new_chat_prompt', false, false],
    new_group_chat_prompt: ['#newgroupchat_prompt_textarea', 'new_group_chat_prompt', false, false],
    new_example_chat_prompt: ['#newexamplechat_prompt_textarea', 'new_example_chat_prompt', false, false],
    continue_nudge_prompt: ['#continue_nudge_prompt_textarea', 'continue_nudge_prompt', false, false],
    bias_preset_selected: ['#openai_logit_bias_preset', 'bias_preset_selected', false, false],
    bias_presets: ['', 'bias_presets', false, false],
    reverse_proxy: ['#openai_reverse_proxy', 'reverse_proxy', false, true],
    wi_format: ['#wi_format_textarea', 'wi_format', false, false],
    scenario_format: ['#scenario_format_textarea', 'scenario_format', false, false],
    personality_format: ['#personality_format_textarea', 'personality_format', false, false],
    group_nudge_prompt: ['#group_nudge_prompt_textarea', 'group_nudge_prompt', false, false],
    stream_openai: ['#stream_toggle', 'stream_openai', true, false],
    prompts: ['', 'prompts', false, false],
    prompt_order: ['', 'prompt_order', false, false],
    show_external_models: ['#openai_show_external_models', 'show_external_models', true, true],
    proxy_password: ['#openai_proxy_access_key', 'proxy_password', false, true],
    assistant_prefill: ['#claude_assistant_prefill', 'assistant_prefill', false, false],
    kimi_partial_prefill: ['#openai_kimi_partial_prefill', 'kimi_partial_prefill', false, false],
    assistant_impersonation: ['#claude_assistant_impersonation', 'assistant_impersonation', false, false],
    use_sysprompt: ['#use_sysprompt', 'use_sysprompt', true, false],
    vertexai_auth_mode: ['#vertexai_auth_mode', 'vertexai_auth_mode', false, true],
    vertexai_region: ['#vertexai_region', 'vertexai_region', false, true],
    vertexai_express_project_id: ['#vertexai_express_project_id', 'vertexai_express_project_id', false, true],
    squash_system_messages: ['#squash_system_messages', 'squash_system_messages', true, false],
    media_inlining: ['#openai_media_inlining', 'media_inlining', true, false],
    inline_image_quality: ['#openai_inline_image_quality', 'inline_image_quality', false, false],
    continue_prefill: ['#continue_prefill', 'continue_prefill', true, false],
    continue_postfix: ['#continue_postfix', 'continue_postfix', false, false],
    function_calling: ['#openai_function_calling', 'function_calling', true, false],
    tool_call_recurse_limit: ['#tool_call_recurse_limit', 'tool_call_recurse_limit', false, false],
    show_thoughts: ['#openai_show_thoughts', 'show_thoughts', true, false],
    auto_append_reasoning_tags: ['#openai_auto_append_reasoning_tags', 'auto_append_reasoning_tags', true, false],
    auto_append_reasoning_tag_style: ['#openai_reasoning_tag_style', 'auto_append_reasoning_tag_style', false, false],
    reasoning_effort: ['#openai_reasoning_effort', 'reasoning_effort', false, false],
    verbosity: ['#openai_verbosity', 'verbosity', false, false],
    enable_web_search: ['#openai_enable_web_search', 'enable_web_search', true, false],
    seed: ['#seed_openai', 'seed', false, false],
    n: ['#n_openai', 'n', false, false],
    bypass_status_check: ['#openai_bypass_status_check', 'bypass_status_check', true, true],
    request_images: ['#openai_request_images', 'request_images', true, false],
    request_image_aspect_ratio: ['#request_image_aspect_ratio', 'request_image_aspect_ratio', false, false],
    request_image_resolution: ['#request_image_resolution', 'request_image_resolution', false, false],
    azure_base_url: ['#azure_base_url', 'azure_base_url', false, true],
    azure_deployment_name: ['#azure_deployment_name', 'azure_deployment_name', false, true],
    azure_api_version: ['#azure_api_version', 'azure_api_version', false, true],
    azure_openai_model: ['#azure_openai_model', 'azure_openai_model', false, true],
    extensions: ['#NULL_SELECTOR', 'extensions', false, false],
};

const default_settings = {
    preset_settings_openai: 'Default',
    temp_openai: 1.0,
    freq_pen_openai: 0,
    pres_pen_openai: 0,
    top_p_openai: 1.0,
    top_k_openai: 0,
    min_p_openai: 0,
    top_a_openai: 0,
    repetition_penalty_openai: 1,
    stream_openai: false,
    // SillyBunny: upstream defaults to 4095 and 300. A reasoning model's hidden thinking counts against the reply cap,
    // so a cap of 300 can end a reply before any text.
    openai_max_context: max_32k,
    openai_max_tokens: 2048,
    ...chatCompletionDefaultPrompts,
    ...promptManagerDefaultPromptOrders,
    send_if_empty: '',
    impersonation_prompt: default_impersonation_prompt,
    new_chat_prompt: default_new_chat_prompt,
    new_group_chat_prompt: default_new_group_chat_prompt,
    new_example_chat_prompt: default_new_example_chat_prompt,
    continue_nudge_prompt: default_continue_nudge_prompt,
    bias_preset_selected: default_bias,
    bias_presets: default_bias_presets,
    wi_format: default_wi_format,
    group_nudge_prompt: default_group_nudge_prompt,
    scenario_format: default_scenario_format,
    personality_format: default_personality_format,
    openai_model: 'gpt-6-sol',
    openai_token_limit_parameter: 'auto',
    claude_model: 'claude-sonnet-5-5',
    claude_disable_temperature: false,
    claude_disable_top_p: false,
    google_model: 'gemini-3.8-flash',
    vertexai_model: 'gemini-3.8-flash',
    ai21_model: 'jamba-large',
    mistralai_model: 'mistral-large-latest',
    cohere_model: 'command-r-plus-08-2024', // SillyBunny: a model that #model_cohere_select lists because the retired command-r-plus cannot be picked back once changed.
    perplexity_model: 'sonar-pro',
    groq_model: 'llama-3.3-70b-versatile',
    chutes_model: 'deepseek-ai/DeepSeek-V3-0324',
    chutes_sort_models: 'alphabetically',
    siliconflow_model: 'deepseek-ai/DeepSeek-V3',
    siliconflow_endpoint: SILICONFLOW_ENDPOINT.GLOBAL,
    minimax_model: 'MiniMax-M3',
    minimax_endpoint: MINIMAX_ENDPOINT.GLOBAL,
    electronhub_model: 'gpt-4o-mini',
    electronhub_sort_models: 'alphabetically',
    electronhub_group_models: false,
    nanogpt_model: 'gpt-4o-mini',
    nanogpt_provider: '',
    nanogpt_allowed_providers: [],
    nanogpt_ignored_providers: [],
    nanogpt_payg_override: false,
    nanogpt_service_tier: '',
    deepseek_model: 'deepseek-flash',
    aimlapi_model: 'chatgpt-4o-latest',
    xai_model: 'grok-3-beta',
    pollinations_model: 'openai',
    pollinations_endpoint: POLLINATIONS_ENDPOINT.AUTHENTICATED,
    cometapi_model: 'gpt-4o',
    moonshot_model: 'kimi-k3', // SillyBunny: a model that #model_moonshot_select lists; the retired 'kimi-latest' left the row blank.
    fireworks_model: 'accounts/fireworks/models/kimi-k2-instruct',
    zai_model: 'glm-5.3',
    zai_endpoint: ZAI_ENDPOINT.COMMON,
    linkapi_model: 'claude-sonnet-4-5',
    linkapi_endpoint: LINKAPI_ENDPOINT.GLOBAL,
    workers_ai_model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    workers_ai_account_id: '',
    azure_base_url: '',
    azure_deployment_name: '',
    azure_api_version: '2024-02-15-preview',
    azure_openai_model: '',
    custom_model: '',
    custom_model_icon_detection: false,
    custom_url: '',
    custom_include_body: '',
    custom_exclude_body: '',
    custom_include_headers: '',
    // SillyBunny: KoboldCpp Chat Completion connection.
    koboldcpp_url: '',
    koboldcpp_include_body: '',
    koboldcpp_exclude_body: '',
    koboldcpp_include_headers: '',
    additional_parameters: {},
    openrouter_model: openrouter_website_model,
    openrouter_use_fallback: false,
    openrouter_group_models: false,
    openrouter_sort_models: 'alphabetically',
    openrouter_providers: [],
    openrouter_service_tier: '',
    openrouter_quantizations: [],
    openrouter_allow_fallbacks: true,
    openrouter_middleout: openrouter_middleout_types.ON,
    tool_reasoning_mode: tool_reasoning_modes.DISABLED,
    reverse_proxy: '',
    chat_completion_source: chat_completion_sources.OPENAI,
    max_context_unlocked: true,
    show_external_models: false,
    proxy_password: '',
    assistant_prefill: '',
    kimi_partial_prefill: '',
    assistant_impersonation: default_assistant_impersonation,
    use_sysprompt: false,
    vertexai_auth_mode: 'express',
    vertexai_region: 'us-central1',
    vertexai_express_project_id: '',
    squash_system_messages: false,
    media_inlining: true,
    inline_image_quality: 'auto',
    bypass_status_check: false,
    continue_prefill: false,
    function_calling: false,
    tool_call_recurse_limit: TOOL_CALL_RECURSE_LIMIT_DEFAULT,
    names_behavior: character_names_behavior.DEFAULT,
    continue_postfix: continue_postfix_types.SPACE,
    custom_prompt_post_processing: custom_prompt_post_processing_types.NONE,
    show_thoughts: true,
    auto_append_reasoning_tags: false,
    auto_append_reasoning_tag_style: reasoning_tag_styles.think,
    reasoning_effort: reasoning_effort_types.none,
    verbosity: verbosity_levels.auto,
    custom_reasoning_preset: custom_reasoning_preset_types.OPENAI,
    custom_reasoning_param_name: 'reasoning_effort',
    custom_reasoning_param_format: custom_reasoning_param_formats.OPENAI,
    custom_reasoning_enabled_value: 'enabled',
    custom_reasoning_disabled_value: 'disabled',
    enable_web_search: false,
    request_images: false,
    request_image_aspect_ratio: '',
    request_image_resolution: '',
    seed: -1,
    n: 1,
    bind_preset_to_connection: false,
    // Undefined keeps legacy saved settings linked; use shouldIncludeSamplingFieldsInPreset when reading it.
    bind_preset_to_sampling: true,
    model_sampling_profiles: {},
    model_sampling_profiles_enabled: false,
    model_sampling_policies: {
        version: POLICY_SCHEMA_VERSION,
        targets: {},
    },
    extensions: {},
    model_favorites: {},
};

const oai_settings = structuredClone(default_settings);

const CUSTOM_REASONING_PRESETS = {
    [custom_reasoning_preset_types.OPENAI]: {
        paramName: 'reasoning_effort',
        format: custom_reasoning_param_formats.OPENAI,
        enabledValue: 'enabled',
        disabledValue: 'disabled',
    },
    [custom_reasoning_preset_types.GLM_5_1]: {
        paramName: 'thinking',
        format: custom_reasoning_param_formats.THINKING_OBJECT,
        enabledValue: 'enabled',
        disabledValue: 'disabled',
    },
    [custom_reasoning_preset_types.KIMI_K2]: {
        paramName: 'thinking',
        format: custom_reasoning_param_formats.THINKING_OBJECT,
        enabledValue: 'enabled',
        disabledValue: 'disabled',
    },
};

export let proxies = [
    {
        name: 'None',
        url: '',
        password: '',
        source: '',
    },
];
export let selected_proxy = proxies[0];

export let custom_endpoint_presets = [
    {
        name: 'None',
        url: '',
        key: '',
        model: '',
        secretId: '',
    },
];
export let selected_custom_endpoint_preset = custom_endpoint_presets[0];

export let openai_setting_names;
export let openai_settings;

function applyToolCallRecurseLimit(value = oai_settings.tool_call_recurse_limit) {
    const recurseLimit = normalizeToolCallRecurseLimit(value);
    oai_settings.tool_call_recurse_limit = recurseLimit;
    ToolManager.RECURSE_LIMIT = recurseLimit;
    $('#tool_call_recurse_limit').val(recurseLimit);
    $('#tool_call_recurse_limit_counter').val(recurseLimit);
    return recurseLimit;
}

/** @type {import('./PromptManager.js').PromptManager} */
export let promptManager = null;

/**
 * SillyBunny: prompt order reset needs the selected preset's saved order, not the current modified settings.
 * Gets the prompt order from the selected OpenAI preset before user edits are applied.
 * @param {number|string|null} characterId Character/dummy ID to match in the preset prompt order.
 * @returns {Array<Object>} Prompt order from the selected preset, or an empty array.
 */
export function getCurrentOpenAIPresetPromptOrder(characterId) {
    const presetName = oai_settings.preset_settings_openai;
    const presetIndex = openai_setting_names?.[presetName];
    const presetPromptOrder = openai_settings?.[presetIndex]?.prompt_order;

    if (!Array.isArray(presetPromptOrder)) {
        return [];
    }

    const promptOrderEntry = presetPromptOrder.find(entry => String(entry?.character_id) === String(characterId))
        ?? presetPromptOrder.find(entry => Array.isArray(entry?.order));

    return Array.isArray(promptOrderEntry?.order) ? promptOrderEntry.order : [];
}

async function validateReverseProxy(signal) {
    if (!oai_settings.reverse_proxy) {
        return;
    }

    try {
        new URL(oai_settings.reverse_proxy);
    } catch (err) {
        toastr.error(t`Entered reverse proxy address is not a valid URL`);
        setOnlineStatus('no_connection');
        resultCheckStatus();
        throw err;
    }
    const rememberKey = `Proxy_SkipConfirm_${getStringHash(oai_settings.reverse_proxy)}`;
    const skipConfirm = accountStorage.getItem(rememberKey) === 'true';

    // SillyBunny: names the response with a verb (confirmVerb).
    const confirmation = skipConfirm || await Popup.show.confirm(t`Connecting to Proxy`, await renderTemplateAsync('proxyConnectionWarning', { proxyURL: DOMPurify.sanitize(oai_settings.reverse_proxy) }), confirmVerb(t`Connect`));

    if (signal?.aborted) {
        return;
    }

    if (!confirmation) {
        toastr.error(t`Update or remove your reverse proxy settings.`);
        setOnlineStatus('no_connection');
        resultCheckStatus();
        throw new Error('Proxy connection denied.');
    }

    accountStorage.setItem(rememberKey, String(true));
}

/**
 * Formats chat messages into chat completion messages.
 * @param {ChatMessage[]} chat - Array containing all messages.
 * @returns {object[]} - Array containing all messages formatted for chat completion.
 */
function setOpenAIMessages(chat) {
    let j = 0;
    // clean openai msgs
    const messages = [];
    // Get current API and model for thought signature validation
    const currentApi = oai_settings.chat_completion_source;
    const currentModel = getChatCompletionModel();

    for (let i = chat.length - 1; i >= 0; i--) {
        let role = chat[j].is_user ? 'user' : 'assistant';
        let content = chat[j].mes;

        // If this symbol flag is set, completely ignore the message.
        // This can be used to hide messages without affecting the number of messages in the chat.
        if (chat[j].extra?.[IGNORE_SYMBOL]) {
            j++;
            continue;
        }

        // 100% legal way to send a message as system
        if (chat[j].extra?.type === system_message_types.NARRATOR) {
            role = 'system';
        }

        // for groups or sendas command - prepend a character's name
        switch (oai_settings.names_behavior) {
            case character_names_behavior.NONE:
                break;
            case character_names_behavior.DEFAULT:
                if ((selected_group && chat[j].name !== name1) || (chat[j].force_avatar && chat[j].name !== name1 && chat[j].extra?.type !== system_message_types.NARRATOR)) {
                    content = `${chat[j].name}: ${content}`;
                }
                break;
            case character_names_behavior.CONTENT:
                if (chat[j].extra?.type !== system_message_types.NARRATOR) {
                    content = `${chat[j].name}: ${content}`;
                }
                break;
            case character_names_behavior.COMPLETION:
                break;
            default:
                break;
        }

        // remove caret return (waste of tokens)
        const contextDepth = Math.max(0, chat.length - j - 1);
        content = stripHtmlTagsFromContext(
            stripOocBlocksFromContext(content.replace(/\r/gm, ''), shouldRetainContextAtDepth(contextDepth, power_user.ooc_context_depth)),
            shouldRetainContextAtDepth(contextDepth, power_user.html_context_depth),
        );

        const name = chat[j].name;
        const media = chat[j]?.extra?.media;
        const mediaDisplay = getMediaDisplay(chat[j]);
        const mediaIndex = getMediaIndex(chat[j]);
        const invocations = chat[j]?.extra?.tool_invocations?.slice();

        // Only send thought signatures if they were generated by the same API and model
        const originApi = chat[j]?.extra?.api;
        const originModel = chat[j]?.extra?.model;
        const isSameModel = originApi === currentApi && originModel === currentModel;
        const signature = isSameModel ? chat[j]?.extra?.reasoning_signature : null;
        const reasoning = isSameModel ? String(chat[j]?.extra?.reasoning ?? '') : '';
        const agentContributions = Array.isArray(chat[j].agentContributions)
            ? structuredClone(chat[j].agentContributions).map(contribution => ({
                ...contribution,
                content: typeof contribution.content === 'string'
                    ? contribution.content.replace(/\r/gm, '')
                    : contribution.content,
            }))
            : null;

        // Remove reasoning metadata from invocations if the API/model don't match
        if (Array.isArray(invocations) && invocations.length > 0) {
            invocations.forEach((invocation, index) => {
                if (!isSameModel && (invocation.signature || invocation.reasoning)) {
                    const cloneInvocation = structuredClone(invocation);
                    delete cloneInvocation.signature;
                    delete cloneInvocation.reasoning;
                    invocations[index] = cloneInvocation;
                }
            });
        }

        const message = {
            'role': role,
            'content': content,
            name: name,
            'media': media,
            'mediaDisplay': mediaDisplay,
            'mediaIndex': mediaIndex,
            'invocations': invocations,
            'signature': signature,
            'reasoning': reasoning,
            ...(agentContributions && { agentContributions }),
        };
        if (hasPromptPayload(message)) {
            messages[i] = message;
        }
        j++;
    }

    return messages.filter(Boolean);
}

/**
 * Formats chat examples into chat completion messages.
 * @param {string[]} mesExamplesArray - Array containing all examples.
 * @returns {object[]} - Array containing all examples formatted for chat completion.
 */
function setOpenAIMessageExamples(mesExamplesArray) {
    // get a nice array of all blocks of all example messages = array of arrays (important!)
    const examples = [];
    for (let item of mesExamplesArray) {
        // remove <START> {Example Dialogue:} and replace \r\n with just \n
        let replaced = item.replace(/<START>/i, '{Example Dialogue:}').replace(/\r/gm, '');
        let parsed = parseExampleIntoIndividual(replaced, true);
        // add to the example message blocks array
        examples.push(parsed);
    }
    return examples;
}

/**
 * One-time setup for prompt manager module.
 *
 * @param openAiSettings
 * @returns {PromptManager|null}
 */
function setupChatCompletionPromptManager(openAiSettings) {
    // Do not set up prompt manager more than once
    if (promptManager) {
        promptManager.render(false);
        return promptManager;
    }

    promptManager = new PromptManager();

    const configuration = {
        prefix: 'completion_',
        containerIdentifier: 'completion_prompt_manager',
        listIdentifier: 'completion_prompt_manager_list',
        toggleDisabled: [],
        sortableDelay: getSortableDelay(),
        defaultPrompts: {
            main: default_main_prompt,
            nsfw: default_nsfw_prompt,
            jailbreak: default_jailbreak_prompt,
            enhanceDefinitions: default_enhance_definitions_prompt,
        },
        promptOrder: {
            strategy: 'global',
            dummyId: 100001,
        },
    };

    promptManager.saveServiceSettings = () => {
        saveSettingsDebounced();
        return new Promise((resolve) => eventSource.once(event_types.SETTINGS_UPDATED, resolve));
    };

    promptManager.tryGenerate = () => {
        if (characters[this_chid]) {
            return Generate('normal', {}, true);
        } else {
            return Promise.resolve();
        }
    };

    promptManager.tokenHandler = tokenHandler;

    promptManager.init(configuration, openAiSettings);
    promptManager.render(false);

    return promptManager;
}

function getEffectiveImpersonationPrompt() {
    const prompt = String(oai_settings.impersonation_prompt ?? '').trim() || default_impersonation_prompt;
    return substituteParams(prompt);
}

function getEffectiveAssistantImpersonationPrefill(settings) {
    const prefill = String(settings?.assistant_impersonation ?? '').trim() || default_assistant_impersonation;
    return substituteParams(prefill);
}

/**
 * Parses the example messages into individual messages.
 * @param {string} messageExampleString - The string containing the example messages
 * @param {boolean} appendNamesForGroup - Whether to append the character name for group chats
 * @returns {Message[]} Array of message objects
 */
export function parseExampleIntoIndividual(messageExampleString, appendNamesForGroup = true) {
    const groupBotNames = getGroupNames().map(name => `${name}:`);

    let result = []; // array of msgs
    let tmp = messageExampleString.split('\n');
    let cur_msg_lines = [];
    let in_user = false;
    let in_bot = false;
    let botName = name2;

    // DRY my cock and balls :)
    function add_msg(name, role, system_name) {
        // join different newlines (we split them by \n and join by \n)
        // remove char name
        // strip to remove extra spaces
        let parsed_msg = cur_msg_lines.join('\n').replace(name + ':', '').trim();

        if (appendNamesForGroup && selected_group && ['example_user', 'example_assistant'].includes(system_name)) {
            parsed_msg = `${name}: ${parsed_msg}`;
        }

        result.push({ 'role': role, 'content': parsed_msg, 'name': system_name });
        cur_msg_lines = [];
    }
    // skip first line as it'll always be "This is how {bot name} should talk"
    for (let i = 1; i < tmp.length; i++) {
        let cur_str = tmp[i];
        // if it's the user message, switch into user mode and out of bot mode
        // yes, repeated code, but I don't care
        if (cur_str.startsWith(name1 + ':')) {
            in_user = true;
            // we were in the bot mode previously, add the message
            if (in_bot) {
                add_msg(botName, 'system', 'example_assistant');
            }
            in_bot = false;
        } else if (cur_str.startsWith(name2 + ':') || groupBotNames.some(n => cur_str.startsWith(n))) {
            if (!cur_str.startsWith(name2 + ':') && groupBotNames.length) {
                botName = cur_str.split(':')[0];
            }

            in_bot = true;
            // we were in the user mode previously, add the message
            if (in_user) {
                add_msg(name1, 'system', 'example_user');
            }
            in_user = false;
        }
        // push the current line into the current message array only after checking for presence of user/bot
        cur_msg_lines.push(cur_str);
    }
    // Special case for last message in a block because we don't have a new message to trigger the switch
    if (in_user) {
        add_msg(name1, 'system', 'example_user');
    } else if (in_bot) {
        add_msg(botName, 'system', 'example_assistant');
    }
    return result;
}

export function formatWorldInfo(value, { wiFormat = null } = {}) {
    if (!value) {
        return '';
    }

    const format = wiFormat ?? oai_settings.wi_format;

    if (!format.trim()) {
        return value;
    }

    return stringFormat(format, value);
}

/**
 * This function populates the injections in the conversation.
 *
 * @param {Prompt[]} prompts - Array containing injection prompts.
 * @param {Object[]} messages - Array containing all messages.
 * @returns {Promise<Object[]>} - Array containing all messages with injections.
 */
async function populationInjectionPrompts(prompts, messages) {
    let totalInsertedMessages = 0;

    const roleTypes = {
        'system': extension_prompt_roles.SYSTEM,
        'user': extension_prompt_roles.USER,
        'assistant': extension_prompt_roles.ASSISTANT,
    };

    const maxDepth = getExtensionPromptMaxDepth();
    for (let i = 0; i <= maxDepth; i++) {
        // Get prompts for current depth
        const depthPrompts = prompts.filter(prompt => prompt.injection_depth === i && prompt.content);

        const roleMessages = [];
        const separator = '\n';
        const wrap = false;

        // Group prompts by priority
        const extensionPromptsOrder = '100';
        const orderGroups = {
            [extensionPromptsOrder]: [],
        };
        for (const prompt of depthPrompts) {
            const order = prompt.injection_order ?? 100;
            if (!orderGroups[order]) {
                orderGroups[order] = [];
            }
            orderGroups[order].push(prompt);
        }

        // Process each order group in order (b - a = low to high ; a - b = high to low)
        const orders = Object.keys(orderGroups).sort((a, b) => +b - +a);
        for (const order of orders) {
            const orderPrompts = orderGroups[order];

            // Order of priority for roles (most important go lower)
            const roles = ['system', 'user', 'assistant'];
            for (const role of roles) {
                const rolePrompts = orderPrompts
                    .filter(prompt => prompt.role === role)
                    .map(x => x.content)
                    .join(separator);

                // Get extension prompt
                const extensionContributions = [];
                const extensionPrompt = order === extensionPromptsOrder
                    ? await getExtensionPrompt(extension_prompt_types.IN_CHAT, i, separator, roleTypes[role], wrap, ({ key, prompt, value }) => {
                        if (!key.startsWith(IN_CHAT_AGENT_PROMPT_KEY_PREFIX) || !value.trim()) return;
                        extensionContributions.push({
                            identifier: key.replace(/\W/g, '_'),
                            name: String(prompt.name ?? '').trim() || key,
                            role,
                            content: value.trim(),
                            kind: getInChatAgentContributionKind(key),
                        });
                    })
                    : '';
                const jointPrompt = [rolePrompts, extensionPrompt].filter(x => x).map(x => x.trim()).join(separator);

                const promptContributions = orderPrompts
                    .filter(prompt => prompt.role === role && isInChatAgentPromptIdentifier(prompt.identifier) && prompt.content)
                    .map(prompt => ({
                        identifier: prompt.identifier,
                        name: String(prompt.name ?? '').trim() || prompt.identifier,
                        role,
                        content: String(prompt.content).trim(),
                        kind: getInChatAgentContributionKind(prompt.identifier),
                    }));
                const agentContributions = [...promptContributions, ...extensionContributions];

                if (jointPrompt && jointPrompt.length) {
                    roleMessages.push({
                        'role': role,
                        'content': jointPrompt,
                        injected: true,
                        ...(agentContributions.length > 0 && { agentContributions }),
                    });
                }
            }
        }

        if (roleMessages.length) {
            const injectIdx = i + totalInsertedMessages;
            messages.splice(injectIdx, 0, ...roleMessages);
            totalInsertedMessages += roleMessages.length;
        }
    }

    messages = messages.reverse();
    return messages;
}

/**
 * How many chat messages are prepared and counted per batched request. Larger windows save
 * more round trips; smaller ones waste less work when the context budget runs out early.
 * @type {number}
 */
const CHAT_HISTORY_PRIME_WINDOW = 64;

/**
 * Counts a window of chat history in one request so the per-message counting below hits the cache.
 * Mirrors the exact message shapes buildChatMessage produces: Message replaces a falsy role
 * with 'system' and only counts content when it is a non-empty string, and setName counts a
 * second shape that carries the name. A shape that stops matching costs a cache miss, not a
 * wrong count - the unbatched path still counts whatever it is actually given.
 * @param {{prompt: object, prepared: object}[]} preparedChatPrompts - Prompts prepared ahead of the loop.
 * @returns {Promise<void>}
 */
async function primeChatHistoryTokenCache(preparedChatPrompts) {
    const candidates = [];

    for (const { prompt, prepared } of preparedChatPrompts) {
        const role = prepared.role || 'system';
        const content = prepared.content;

        if (typeof content !== 'string' || content.length === 0) {
            continue;
        }

        // SillyBunny: Message.createAsync accepts name directly, so prime only the final named or unnamed payload.
        if (promptManager.serviceSettings.names_behavior === character_names_behavior.COMPLETION && prompt.name) {
            const name = promptManager.isValidName(prompt.name) ? prompt.name : promptManager.sanitizeName(prompt.name);
            candidates.push({ role, content, name });
        } else {
            candidates.push({ role, content });
        }
    }

    await primeOpenAITokenCache(candidates);
}

/**
 * Populates the chat history of the conversation.
 * @param {object[]} messages - Array containing all messages.
 * @param {import('./PromptManager').PromptCollection} prompts - Map object containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param type
 * @param cyclePrompt
 */
async function populateChatHistory(messages, prompts, chatCompletion, type = null, cyclePrompt = null) {
    if (!prompts.has('chatHistory')) {
        return;
    }

    chatCompletion.add(new MessageCollection('chatHistory'), prompts.index('chatHistory'));

    // Reserve budget for new chat message
    const newChat = selected_group ? oai_settings.new_group_chat_prompt : oai_settings.new_chat_prompt;
    const newChatMessage = await Message.createAsync('system', substituteParams(newChat), 'newMainChat');
    chatCompletion.reserveBudget(newChatMessage);

    // Reserve budget for group nudge
    let groupNudgeMessage = null;
    const noGroupNudgeTypes = ['impersonate'];
    if (selected_group && prompts.has('groupNudge') && !noGroupNudgeTypes.includes(type)) {
        groupNudgeMessage = await Message.fromPromptAsync(prompts.get('groupNudge'));
        chatCompletion.reserveBudget(groupNudgeMessage);
    }

    // Reserve budget for continue nudge
    let continueMessageCollection = null;
    if (type === 'continue' && cyclePrompt && !oai_settings.continue_prefill) {
        const promptObject = {
            identifier: 'continueNudge',
            role: 'system',
            content: substituteParamsExtended(oai_settings.continue_nudge_prompt, { lastChatMessage: String(cyclePrompt).trim() }),
            system_prompt: true,
        };
        continueMessageCollection = new MessageCollection('continueNudge');
        const continueMessageIndex = messages.findLastIndex(x => !x.injected);
        if (continueMessageIndex >= 0) {
            const continueMessage = messages.splice(continueMessageIndex, 1)[0];
            const prompt = new Prompt(continueMessage);
            const chatMessage = await Message.fromPromptAsync(promptManager.preparePrompt(prompt));
            continueMessageCollection.add(chatMessage);
        }
        const continueNudgePrompt = new Prompt(promptObject);
        const preparedNudgePrompt = promptManager.preparePrompt(continueNudgePrompt);
        const continueNudgeMessage = await Message.fromPromptAsync(preparedNudgePrompt);
        continueMessageCollection.add(continueNudgeMessage);
        chatCompletion.reserveBudget(continueMessageCollection);
    }

    const lastChatPrompt = messages[messages.length - 1];
    const message = await Message.createAsync('user', oai_settings.send_if_empty, 'emptyUserMessageReplacement');
    if (lastChatPrompt && lastChatPrompt.role === 'assistant' && oai_settings.send_if_empty && chatCompletion.canAfford(message)) {
        chatCompletion.insert(message, 'chatHistory');
    }

    const imageInlining = isImageInliningSupported();
    const videoInlining = isVideoInliningSupported();
    const audioInlining = isAudioInliningSupported();
    const canUseTools = ToolManager.isToolCallingSupported();
    const includeSignature = isReasoningSignatureSupported();
    const isToolReasoningProvider = interleaved_reasoning_providers.includes(oai_settings.chat_completion_source);
    const toolReasoningMode = isToolReasoningProvider
        ? getEffectiveToolReasoningMode()
        : tool_reasoning_modes.DISABLED;
    const includeToolReasoning = toolReasoningMode !== tool_reasoning_modes.DISABLED;
    const lastUserIdx = messages.findLastIndex(x => x.role === 'user');

    // Insert chat messages as long as there is budget available
    const chatPool = [...messages].reverse();

    // SillyBunny divergence from upstream: prepare and count a window of chat prompts at a
    // time. Upstream prepares and counts inside the loop below, which costs a round trip per
    // message (two once names are enabled) - free on localhost, but the dominant cost of
    // building a prompt against a remotely hosted server. Windowing rather than doing the
    // whole pool matters because the loop stops as soon as the budget is spent, so priming
    // everything would tokenize a long history that was never going to be used. Preparing
    // here instead of inside the loop is also what keeps the primed cache keys exact:
    // substituteParams is macro-driven, so preparing the same prompt twice can produce
    // different content and the prime would silently miss.
    const preparedChatPrompts = new Array(chatPool.length);
    const prepareChatPromptWindow = async (start) => {
        const end = Math.min(start + CHAT_HISTORY_PRIME_WINDOW, chatPool.length);

        for (let i = start; i < end; i++) {
            if (preparedChatPrompts[i]) {
                continue;
            }

            // We do not want to mutate the prompt
            const prompt = new Prompt(chatPool[i]);
            prompt.identifier = `chatHistory-${messages.length - i}`;
            preparedChatPrompts[i] = { prompt, prepared: promptManager.preparePrompt(prompt) };
        }

        await primeChatHistoryTokenCache(preparedChatPrompts.slice(start, end));
    };

    for (let index = 0; index < chatPool.length; index++) {
        if (index % CHAT_HISTORY_PRIME_WINDOW === 0) {
            await prepareChatPromptWindow(index);
        }

        const chatPrompt = chatPool[index];

        const { prompt } = preparedChatPrompts[index];
        let preparedPrompt = preparedChatPrompts[index].prepared;
        let survivingContributions = Array.isArray(chatPrompt.agentContributions)
            ? structuredClone(chatPrompt.agentContributions)
            : [];

        /**
         * Inline a media attachment into the chat message.
         * @param {MediaAttachment} media - The media attachment to inline.
         * @param {Message} message - The message receiving the attachment.
         */
        const inlineMediaAttachment = async (media, message) => {
            if (!media || !media.url) {
                return;
            }
            if (!media.type) {
                media.type = MEDIA_TYPE.IMAGE;
            }
            if (imageInlining && media.type === MEDIA_TYPE.IMAGE) {
                await message.addImage(media.url);
            }
            if (videoInlining && media.type === MEDIA_TYPE.VIDEO) {
                await message.addVideo(media.url);
            }
            if (audioInlining && media.type === MEDIA_TYPE.AUDIO) {
                await message.addAudio(media.url);
            }
        };

        const buildChatMessage = async () => {
            // The first build reuses the prompt prepared (and counted) before the loop; the
            // trimming path below mutates prompt.content, so those rebuilds prepare again.
            const prepared = preparedPrompt ?? promptManager.preparePrompt(prompt);
            preparedPrompt = null;
            // SillyBunny: pass completion name into fromPromptAsync so Message counts once instead of discarding and recounting in setName.
            const messageName = promptManager.serviceSettings.names_behavior === character_names_behavior.COMPLETION && prompt.name
                ? (promptManager.isValidName(prompt.name) ? prompt.name : promptManager.sanitizeName(prompt.name))
                : undefined;
            const message = await Message.fromPromptAsync(prepared, messageName);
            if (survivingContributions.length > 0) {
                message.agentContributions = survivingContributions;
            }
            if (Array.isArray(chatPrompt.media) && chatPrompt.media.length) {
                if (chatPrompt.mediaDisplay === MEDIA_DISPLAY.LIST) {
                    // SillyBunny: fetch and prepare list attachments in parallel, then append in deterministic order.
                    if (chatPrompt.media.length > 1) {
                        const preparedItems = await Promise.all(chatPrompt.media.map(media => prepareInlineMediaAttachment(media, { imageInlining, videoInlining, audioInlining })));
                        for (const item of preparedItems) {
                            if (item) {
                                message.content = message.ensureContentIsArray();
                                message.content.push(item.contentBlock);
                                message.tokens += item.tokens;
                            }
                        }
                    } else {
                        for (const media of chatPrompt.media) {
                            await inlineMediaAttachment(media, message);
                        }
                    }
                }
                if (chatPrompt.mediaDisplay === MEDIA_DISPLAY.GALLERY) {
                    const media = chatPrompt.media[chatPrompt.mediaIndex];
                    await inlineMediaAttachment(media, message);
                }
            }
            return message;
        };

        let chatMessage = await buildChatMessage();
        while (!chatCompletion.canAfford(chatMessage) && survivingContributions.length > 0 && typeof prompt.content === 'string') {
            const trimmed = trimOldestRetainedContribution(prompt.content, survivingContributions);
            if (!trimmed.changed) break;
            prompt.content = trimmed.content;
            survivingContributions = trimmed.contributions;
            chatMessage = await buildChatMessage();
        }

        if (canUseTools && Array.isArray(chatPrompt.invocations)) {
            const promptIdx = messages.indexOf(chatPrompt);
            const reasoningIsEligible = toolReasoningMode !== tool_reasoning_modes.DISABLED
                && promptIdx > lastUserIdx;
            let previousAssistantReasoning = '';
            if (reasoningIsEligible) {
                if (toolReasoningMode === tool_reasoning_modes.ACTIVE_CHAIN) {
                    // Strict chain mode: skip tool/tool-call messages, then use only the first assistant text boundary.
                    for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                        const candidate = messages[idx];
                        if (candidate?.role === 'tool') {
                            continue;
                        }
                        if (candidate?.role === 'assistant' && Array.isArray(candidate.invocations)) {
                            continue;
                        }
                        const hasAssistantText = candidate?.role === 'assistant'
                            && !Array.isArray(candidate.invocations)
                            && typeof candidate.content === 'string'
                            && candidate.content.trim().length > 0;
                        if (hasAssistantText) {
                            previousAssistantReasoning = String(candidate.reasoning ?? '');
                        }
                        break;
                    }
                } else if (toolReasoningMode === tool_reasoning_modes.SINCE_LAST_USER) {
                    // Broad mode: use the latest assistant text reasoning anywhere since the last user.
                    for (let idx = promptIdx - 1; idx > lastUserIdx; idx--) {
                        const candidate = messages[idx];
                        const hasAssistantText = candidate?.role === 'assistant'
                            && !Array.isArray(candidate.invocations)
                            && typeof candidate.content === 'string'
                            && candidate.content.trim().length > 0;
                        if (!hasAssistantText) {
                            continue;
                        }
                        const candidateReasoning = String(candidate.reasoning ?? '');
                        if (candidateReasoning) {
                            previousAssistantReasoning = candidateReasoning;
                            break;
                        }
                    }
                }
            }
            /** @type {import('./tool-calling.js').ToolInvocation[]} */
            const invocations = chatPrompt.invocations.map(invocation => {
                const clone = structuredClone(invocation);
                if (!reasoningIsEligible) {
                    delete clone.reasoning;
                } else if (previousAssistantReasoning) {
                    // Prefer currently editable assistant-text reasoning based on forwarding mode over invocation snapshot.
                    clone.reasoning = previousAssistantReasoning;
                }
                return clone;
            });
            const toolCallMessage = await Message.createAsync(chatMessage.role, undefined, 'toolCall-' + chatMessage.identifier);
            const toolResultMessages = await Promise.all(invocations.slice().reverse().map((invocation) => Message.createAsync('tool', invocation.result || '[No content]', invocation.id)));
            await toolCallMessage.setToolCalls(invocations, includeSignature, includeToolReasoning);
            if (chatCompletion.canAffordAll([toolCallMessage, ...toolResultMessages])) {
                for (const resultMessage of toolResultMessages) {
                    chatCompletion.insertAtStart(resultMessage, 'chatHistory');
                }
                chatCompletion.insertAtStart(toolCallMessage, 'chatHistory');
            } else {
                break;
            }

            continue;
        }

        if (includeSignature && chatPrompt.signature) {
            chatMessage.signature = chatPrompt.signature;
        }

        if (chatCompletion.canAfford(chatMessage)) {
            chatCompletion.insertAtStart(chatMessage, 'chatHistory');
        } else {
            break;
        }
    }

    // Insert and free new chat
    chatCompletion.freeBudget(newChatMessage);
    chatCompletion.insertAtStart(newChatMessage, 'chatHistory');

    // Reserve budget for group nudge
    if (selected_group && groupNudgeMessage) {
        chatCompletion.freeBudget(groupNudgeMessage);
        chatCompletion.insertAtEnd(groupNudgeMessage, 'chatHistory');
    }

    // Insert and free continue nudge
    if (type === 'continue' && continueMessageCollection) {
        chatCompletion.freeBudget(continueMessageCollection);
        chatCompletion.add(continueMessageCollection, -1);
    }
}

/**
 * This function populates the dialogue examples in the conversation.
 *
 * @param {import('./PromptManager').PromptCollection} prompts - Map object containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {Object[]} messageExamples - Array containing all message examples.
 */
async function populateDialogueExamples(prompts, chatCompletion, messageExamples) {
    if (!prompts.has('dialogueExamples')) {
        return;
    }

    chatCompletion.add(new MessageCollection('dialogueExamples'), prompts.index('dialogueExamples'));
    if (Array.isArray(messageExamples) && messageExamples.length) {
        const newExampleChatContent = substituteParams(oai_settings.new_example_chat_prompt);
        // SillyBunny: prime dialogue example token counts in one parallel batch and pass name into Message.createAsync to avoid double-counting.
        const exampleTokenCandidates = [];
        if (typeof newExampleChatContent === 'string' && newExampleChatContent.length > 0) {
            exampleTokenCandidates.push({ role: 'system', content: newExampleChatContent });
        }
        for (const dialogue of messageExamples) {
            for (const prompt of dialogue) {
                exampleTokenCandidates.push({ role: 'system', content: prompt.content || '', name: prompt.name });
            }
        }
        await primeOpenAITokenCache(exampleTokenCandidates);

        const newExampleChat = await Message.createAsync('system', newExampleChatContent, 'newChat');
        for (const dialogue of [...messageExamples]) {
            const dialogueIndex = messageExamples.indexOf(dialogue);
            const chatMessages = await Promise.all(dialogue.map((prompt, promptIndex) => {
                const role = 'system';
                const content = prompt.content || '';
                const identifier = `dialogueExamples ${dialogueIndex}-${promptIndex}`;
                return Message.createAsync(role, content, identifier, prompt.name);
            }));

            if (!chatCompletion.canAffordAll([newExampleChat, ...chatMessages])) {
                break;
            }

            chatCompletion.insert(newExampleChat, 'dialogueExamples');
            for (const chatMessage of chatMessages) {
                chatCompletion.insert(chatMessage, 'dialogueExamples');
            }
        }
    }
}

/**
 * @param {number} position - Prompt position in the extensions object.
 * @returns {string|false} - The prompt position for prompt collection.
 */
export function getPromptPosition(position) {
    if (position == extension_prompt_types.BEFORE_PROMPT) {
        return 'start';
    }

    if (position == extension_prompt_types.IN_PROMPT) {
        return 'end';
    }

    return false;
}

/**
 * Gets a Chat Completion role based on the prompt role.
 * @param {number} role Role of the prompt.
 * @returns {string} Mapped role.
 */
export function getPromptRole(role) {
    switch (role) {
        case extension_prompt_roles.SYSTEM:
            return 'system';
        case extension_prompt_roles.USER:
            return 'user';
        case extension_prompt_roles.ASSISTANT:
            return 'assistant';
        default:
            return 'system';
    }
}

/**
 * Populate a chat conversation by adding prompts to the conversation and managing system and user prompts.
 *
 * @param {import('./PromptManager.js').PromptCollection} prompts - PromptCollection containing all prompts where the key is the prompt identifier and the value is the prompt object.
 * @param {ChatCompletion} chatCompletion - An instance of ChatCompletion class that will be populated with the prompts.
 * @param {Object} options - An object with optional settings.
 * @param {string} options.bias - A bias to be added in the conversation.
 * @param {string} options.quietPrompt - Instruction prompt for extras
 * @param {string} options.quietImage - Image prompt for extras
 * @param {string} options.type - The type of the chat, can be 'impersonate'.
 * @param {string} options.cyclePrompt - The last prompt in the conversation.
 * @param {object[]} options.messages - Array containing all messages.
 * @param {object[]} options.messageExamples - Array containing all message examples.
 * @returns {Promise<void>}
 */
async function populateChatCompletion(prompts, chatCompletion, { bias, quietPrompt, quietImage, type, cyclePrompt, messages, messageExamples }) {
    // Helper function for preparing a prompt, that already exists within the prompt collection, for completion
    const addToChatCompletion = async (source, target = null) => {
        // We need the prompts array to determine a position for the source.
        if (false === prompts.has(source)) return;

        if (promptManager.isPromptDisabledForActiveCharacter(source) && source !== 'main') {
            promptManager.log(`Skipping prompt ${source} because it is disabled`);
            return;
        }

        const prompt = prompts.get(source);

        if (prompt.injection_position === INJECTION_POSITION.ABSOLUTE) {
            promptManager.log(`Skipping prompt ${source} because it is an absolute prompt`);
            return;
        }

        const index = target ? prompts.index(target) : prompts.index(source);
        const collection = new MessageCollection(source);
        const message = await Message.fromPromptAsync(prompt);
        collection.add(message);
        chatCompletion.add(collection, index);
    };

    chatCompletion.reserveBudget(3); // every reply is primed with <|start|>assistant<|message|>

    // SillyBunny: prime token counts for all prompt markers, custom prompts, and relative extensions in one parallel batch.
    const promptTokenCandidates = [];
    const queuePromptCandidate = (prompt) => {
        if (!prompt || typeof prompt.content !== 'string' || prompt.content.length === 0) {
            return;
        }
        promptTokenCandidates.push({ role: prompt.role || 'system', content: prompt.content });
    };
    for (const source of ['worldInfoBefore', 'main', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription', 'impersonate', 'quietPrompt', 'nsfw', 'jailbreak', 'enhanceDefinitions', 'bias', 'summary', 'authorsNote', 'vectorsMemory', 'vectorsDataBank', 'smartContext', 'groupNudge']) {
        if (prompts.has(source)) {
            queuePromptCandidate(prompts.get(source));
        }
    }
    for (const prompt of prompts.collection) {
        if (prompt && (prompt.system_prompt === false || (prompt.extension && prompt.position))) {
            queuePromptCandidate(prompt);
        }
    }
    await primeOpenAITokenCache(promptTokenCandidates);

    // Character and world information
    await addToChatCompletion('worldInfoBefore');
    await addToChatCompletion('main');
    await addToChatCompletion('worldInfoAfter');
    await addToChatCompletion('charDescription');
    await addToChatCompletion('charPersonality');
    await addToChatCompletion('scenario');
    await addToChatCompletion('personaDescription');

    // Collection of control prompts that will always be positioned last
    chatCompletion.setOverriddenPrompts(prompts.overriddenPrompts);
    const controlPrompts = new MessageCollection('controlPrompts');

    const impersonateMessage = await Message.fromPromptAsync(prompts.get('impersonate')) ?? null;
    if (type === 'impersonate' && !promptManager.isPromptDisabledForActiveCharacter('impersonate')) {
        controlPrompts.add(impersonateMessage);
    }

    // Add quiet prompt to control prompts
    // This should always be last, even in control prompts. Add all further control prompts BEFORE this prompt
    const quietPromptMessage = await Message.fromPromptAsync(prompts.get('quietPrompt')) ?? null;
    if (quietPromptMessage && quietPromptMessage.content) {
        if (isImageInliningSupported() && quietImage) {
            await quietPromptMessage.addImage(quietImage);
        }

        controlPrompts.add(quietPromptMessage);
    }

    chatCompletion.reserveBudget(controlPrompts);

    // Add ordered system and user prompts
    const systemPrompts = ['nsfw', 'jailbreak'];
    const userRelativePrompts = prompts.collection
        .filter((prompt) => false === prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE)
        .reduce((acc, prompt) => {
            acc.push(prompt.identifier);
            return acc;
        }, []);
    const absolutePrompts = prompts.collection
        .filter((prompt) => prompt.injection_position === INJECTION_POSITION.ABSOLUTE)
        .reduce((acc, prompt) => {
            acc.push(prompt);
            return acc;
        }, []);

    for (const identifier of [...systemPrompts, ...userRelativePrompts]) {
        await addToChatCompletion(identifier);
    }

    // Add enhance definition instruction
    if (prompts.has('enhanceDefinitions')) await addToChatCompletion('enhanceDefinitions');

    // Bias
    if (bias && bias.trim().length) await addToChatCompletion('bias');

    const injectToMain = async (/** @type {Prompt} */ prompt, /** @type {string|number} */ position) => {
        if (chatCompletion.has('main')) {
            const message = await Message.fromPromptAsync(prompt);
            chatCompletion.insert(message, 'main', position);
        } else {
            // Convert the relative prompt to an injection and place it relative to main prompt
            // Keeping prompts in the same order bucket will squash them together during in-chat injection
            const indexOfMain = absolutePrompts.findIndex(p => p.identifier === 'main');
            if (indexOfMain >= 0) {
                const main = absolutePrompts[indexOfMain];
                const promptCopy = new Prompt(prompt);
                promptCopy.role = main.role;
                promptCopy.injection_position = main.injection_position;
                promptCopy.injection_depth = main.injection_depth;
                promptCopy.injection_order = main.injection_order;
                const newIndex = position === 'end' ? indexOfMain + 1 : indexOfMain;
                absolutePrompts.splice(newIndex, 0, promptCopy);
            }
        }
    };

    const knownPrompts = [
        'summary',
        'authorsNote',
        'vectorsMemory',
        'vectorsDataBank',
        'smartContext',
    ];

    // Known relative extension prompts
    for (const key of knownPrompts) {
        if (prompts.has(key)) {
            const prompt = prompts.get(key);
            if (prompt.position) {
                await injectToMain(prompt, prompt.position);
            }
        }
    }

    // Other relative extension prompts
    for (const prompt of prompts.collection.filter(p => p.extension && p.position)) {
        await injectToMain(prompt, prompt.position);
    }

    // Pre-allocation of tokens for tool data
    if (ToolManager.canPerformToolCalls(type)) {
        const toolData = {};
        await ToolManager.registerFunctionToolsOpenAI(toolData);
        const toolMessage = [{ role: 'user', content: JSON.stringify(toolData) }];
        const toolTokens = await tokenHandler.countAsync(toolMessage);
        chatCompletion.reserveBudget(toolTokens);
    }

    // Displace the message to be continued from its original position before performing in-chat injections
    // In case if it is an assistant message, we want to prepend the users assistant prefill on the message
    if (type === 'continue' && oai_settings.continue_prefill && messages.length) {
        const chatMessage = messages.shift();
        const isAssistantRole = chatMessage.role === 'assistant';
        const supportsAssistantPrefill = oai_settings.chat_completion_source === chat_completion_sources.CLAUDE;
        const namesInCompletion = oai_settings.names_behavior === character_names_behavior.COMPLETION;
        const assistantPrefill = isAssistantRole && supportsAssistantPrefill ? substituteParams(oai_settings.assistant_prefill) : '';
        const messageContent = [assistantPrefill, chatMessage.content].filter(x => x).join('\n\n');
        // SillyBunny: pass completion name directly into createAsync to avoid discarding the initial token count.
        const continueName = chatMessage.name && namesInCompletion ? promptManager.sanitizeName(chatMessage.name) : undefined;
        const continueMessage = await Message.createAsync(chatMessage.role, messageContent, 'continuePrefill', continueName);
        controlPrompts.add(continueMessage);
        chatCompletion.reserveBudget(continueMessage);
    }

    // Add in-chat injections
    messages = await populationInjectionPrompts(absolutePrompts, messages);

    // Decide whether dialogue examples should always be added
    if (power_user.pin_examples) {
        await populateDialogueExamples(prompts, chatCompletion, messageExamples);
        await populateChatHistory(messages, prompts, chatCompletion, type, cyclePrompt);
    } else {
        await populateChatHistory(messages, prompts, chatCompletion, type, cyclePrompt);
        await populateDialogueExamples(prompts, chatCompletion, messageExamples);
    }

    chatCompletion.freeBudget(controlPrompts);
    if (controlPrompts.collection.length) chatCompletion.add(controlPrompts);
}

/**
 * Combines system prompts with prompt manager prompts
 *
 * @param {Object} options - An object with optional settings.
 * @param {string} options.scenario - The scenario or context of the dialogue.
 * @param {string} options.charPersonality - Description of the character's personality.
 * @param {string} options.name2 - The second name to be used in the messages.
 * @param {string} options.worldInfoBefore - The world info to be added before the main conversation.
 * @param {string} options.worldInfoAfter - The world info to be added after the main conversation.
 * @param {string} options.charDescription - Description of the character.
 * @param {string} options.quietPrompt - The quiet prompt to be used in the conversation.
 * @param {string} options.bias - The bias to be added in the conversation.
 * @param {Object} options.extensionPrompts - An object containing additional prompts.
 * @param {string} options.systemPromptOverride - Character card override of the main prompt
 * @param {string} options.jailbreakPromptOverride - Character card override of the PHI
 * @param {string} options.type - The type of generation that triggered the prompt
 * @returns {Promise<Object>} prompts - The prepared and merged system and user-defined prompts.
 */
async function preparePromptsForChatCompletion({ scenario, charPersonality, name2, worldInfoBefore, worldInfoAfter, charDescription, quietPrompt, bias, extensionPrompts, systemPromptOverride, jailbreakPromptOverride, type }) {
    const scenarioText = scenario && oai_settings.scenario_format ? substituteParams(oai_settings.scenario_format) : (scenario || '');
    const charPersonalityText = charPersonality && oai_settings.personality_format ? substituteParams(oai_settings.personality_format) : (charPersonality || '');
    const groupNudge = substituteParams(oai_settings.group_nudge_prompt);
    const impersonationPrompt = getEffectiveImpersonationPrompt();

    // Create entries for system prompts
    const systemPrompts = [
        // Ordered prompts for which a marker should exist
        { role: 'system', content: formatWorldInfo(worldInfoBefore), identifier: 'worldInfoBefore' },
        { role: 'system', content: formatWorldInfo(worldInfoAfter), identifier: 'worldInfoAfter' },
        { role: 'system', content: charDescription, identifier: 'charDescription' },
        { role: 'system', content: charPersonalityText, identifier: 'charPersonality' },
        { role: 'system', content: scenarioText, identifier: 'scenario' },
        // Unordered prompts without marker
        { role: 'system', content: impersonationPrompt, identifier: 'impersonate' },
        { role: 'system', content: quietPrompt, identifier: 'quietPrompt' },
        { role: 'system', content: groupNudge, identifier: 'groupNudge' },
        { role: 'assistant', content: bias, identifier: 'bias' },
    ];

    // Tavern Extras - Summary
    const summary = extensionPrompts['1_memory'];
    if (summary && summary.value) systemPrompts.push({
        role: getPromptRole(summary.role),
        content: summary.value,
        identifier: 'summary',
        position: getPromptPosition(summary.position),
    });

    // Authors Note
    const authorsNote = extensionPrompts['2_floating_prompt'];
    if (authorsNote && authorsNote.value) systemPrompts.push({
        role: getPromptRole(authorsNote.role),
        content: authorsNote.value,
        identifier: 'authorsNote',
        position: getPromptPosition(authorsNote.position),
    });

    // Vectors Memory
    const vectorsMemory = extensionPrompts['3_vectors'];
    if (vectorsMemory && vectorsMemory.value) systemPrompts.push({
        role: 'system',
        content: vectorsMemory.value,
        identifier: 'vectorsMemory',
        position: getPromptPosition(vectorsMemory.position),
    });

    const vectorsDataBank = extensionPrompts['4_vectors_data_bank'];
    if (vectorsDataBank && vectorsDataBank.value) systemPrompts.push({
        role: getPromptRole(vectorsDataBank.role),
        content: vectorsDataBank.value,
        identifier: 'vectorsDataBank',
        position: getPromptPosition(vectorsDataBank.position),
    });

    // Smart Context (ChromaDB)
    const smartContext = extensionPrompts.chromadb;
    if (smartContext && smartContext.value) systemPrompts.push({
        role: 'system',
        content: smartContext.value,
        identifier: 'smartContext',
        position: getPromptPosition(smartContext.position),
    });

    // Persona Description
    if (power_user.persona_description && power_user.persona_description_position === persona_description_positions.IN_PROMPT) {
        systemPrompts.push({ role: 'system', content: power_user.persona_description, identifier: 'personaDescription' });
    }

    const knownExtensionPrompts = [
        '1_memory',
        '2_floating_prompt',
        '3_vectors',
        '4_vectors_data_bank',
        'chromadb',
        'PERSONA_DESCRIPTION',
        'QUIET_PROMPT',
        'DEPTH_PROMPT',
    ];

    // Anything that is not a known extension prompt
    for (const key in extensionPrompts) {
        if (Object.hasOwn(extensionPrompts, key)) {
            const prompt = extensionPrompts[key];
            if (knownExtensionPrompts.includes(key)) continue;
            if (!extensionPrompts[key].value) continue;
            if (![extension_prompt_types.BEFORE_PROMPT, extension_prompt_types.IN_PROMPT].includes(prompt.position)) continue;

            const hasFilter = typeof prompt.filter === 'function';
            if (hasFilter && !await prompt.filter()) continue;
            const promptName = typeof prompt.name === 'string' ? prompt.name.trim() : '';

            systemPrompts.push({
                identifier: key.replace(/\W/g, '_'),
                position: getPromptPosition(prompt.position),
                role: getPromptRole(prompt.role),
                content: prompt.value,
                ...(promptName && { name: promptName }),
                extension: true,
            });
        }
    }

    // This is the prompt order defined by the user
    const prompts = promptManager.getPromptCollection(type);

    // Merge system prompts with prompt manager prompts
    systemPrompts.forEach(prompt => {
        const collectionPrompt = prompts.get(prompt.identifier);

        // Apply system prompt role/depth overrides if they set in the prompt manager
        if (collectionPrompt) {
            // In-Chat / Relative
            prompt.injection_position = collectionPrompt.injection_position ?? prompt.injection_position;
            // Depth for In-Chat
            prompt.injection_depth = collectionPrompt.injection_depth ?? prompt.injection_depth;
            // Priority for In-Chat
            prompt.injection_order = collectionPrompt.injection_order ?? prompt.injection_order;
            // Role (system, user, assistant)
            prompt.role = collectionPrompt.role ?? prompt.role;
        }

        const newPrompt = promptManager.preparePrompt(prompt);
        const markerIndex = prompts.index(prompt.identifier);

        if (-1 !== markerIndex) prompts.collection[markerIndex] = newPrompt;
        else prompts.add(newPrompt);
    });

    // Apply character-specific main prompt
    const systemPrompt = prompts.get('main') ?? null;
    const isSystemPromptDisabled = promptManager.isPromptDisabledForActiveCharacter('main');
    if (systemPromptOverride && systemPrompt && systemPrompt.forbid_overrides !== true && !isSystemPromptDisabled) {
        const mainOriginalContent = systemPrompt.content;
        systemPrompt.content = systemPromptOverride;
        const mainReplacement = promptManager.preparePrompt(systemPrompt, mainOriginalContent);
        prompts.override(mainReplacement, prompts.index('main'));
    }

    // Apply character-specific jailbreak
    const jailbreakPrompt = prompts.get('jailbreak') ?? null;
    const isJailbreakPromptDisabled = promptManager.isPromptDisabledForActiveCharacter('jailbreak');
    if (jailbreakPromptOverride && jailbreakPrompt && jailbreakPrompt.forbid_overrides !== true && !isJailbreakPromptDisabled) {
        const jbOriginalContent = jailbreakPrompt.content;
        jailbreakPrompt.content = jailbreakPromptOverride;
        const jbReplacement = promptManager.preparePrompt(jailbreakPrompt, jbOriginalContent);
        prompts.override(jbReplacement, prompts.index('jailbreak'));
    }

    return prompts;
}

/**
 * Take a configuration object and prepares messages for a chat with OpenAI's chat completion API.
 * Handles prompts, prepares chat history, manages token budget, and processes various user settings.
 *
 * @param {Object} content - System prompts provided by SillyTavern
 * @param {string} content.name2 - The second name to be used in the messages.
 * @param {string} content.charDescription - Description of the character.
 * @param {string} content.charPersonality - Description of the character's personality.
 * @param {string} content.scenario - The scenario or context of the dialogue.
 * @param {string} content.worldInfoBefore - The world info to be added before the main conversation.
 * @param {string} content.worldInfoAfter - The world info to be added after the main conversation.
 * @param {string} content.bias - The bias to be added in the conversation.
 * @param {string} content.type - The type of the chat, can be 'impersonate'.
 * @param {string} content.quietPrompt - The quiet prompt to be used in the conversation.
 * @param {string} content.quietImage - Image prompt for extras
 * @param {string} content.cyclePrompt - The last prompt used for chat message continuation.
 * @param {string} content.systemPromptOverride - The system prompt override.
 * @param {string} content.jailbreakPromptOverride - The jailbreak prompt override.
 * @param {object} content.extensionPrompts - An array of additional prompts.
 * @param {object[]} content.messages - An array of messages to be used as chat history.
 * @param {string[]} content.messageExamples - An array of messages to be used as dialogue examples.
 * @param dryRun - Whether this is a live call or not.
 * @returns {Promise<(any[]|boolean)[]>} An array where the first element is the prepared chat and the second element is a boolean flag.
 */
export async function prepareOpenAIMessages({
    name2,
    charDescription,
    charPersonality,
    scenario,
    worldInfoBefore,
    worldInfoAfter,
    bias,
    type,
    quietPrompt,
    quietImage,
    extensionPrompts,
    cyclePrompt,
    systemPromptOverride,
    jailbreakPromptOverride,
    messages,
    messageExamples,
    responseLength = null,
}, dryRun) {
    // Without a character selected, there is no way to accurately calculate tokens
    if (!promptManager.activeCharacter && dryRun) return [null, false];

    // SillyBunny: a message about a prompt that is too long is about the preset that made it, which can change during the request.
    const isUserReply = !dryRun && type !== 'quiet';
    const promptsNotice = `prompts-too-long:${oai_settings.preset_settings_openai}`;
    const agentsNotice = `agents-too-long:${oai_settings.preset_settings_openai}`;

    const chatCompletion = new ChatCompletion();
    if (power_user.console_log_prompts) chatCompletion.enableLogging();

    const userSettings = Number.isFinite(responseLength) && responseLength > 0
        ? { ...promptManager.serviceSettings, openai_max_tokens: responseLength }
        : promptManager.serviceSettings;
    chatCompletion.setTokenBudget(userSettings.openai_max_context, userSettings.openai_max_tokens);

    try {
        // Merge markers and ordered user prompts with system prompts
        const prompts = await preparePromptsForChatCompletion({
            scenario,
            charPersonality,
            name2,
            worldInfoBefore,
            worldInfoAfter,
            charDescription,
            quietPrompt,
            bias,
            extensionPrompts,
            systemPromptOverride,
            jailbreakPromptOverride,
            type,
        });

        // Fill the chat completion with as much context as the budget allows
        await populateChatCompletion(prompts, chatCompletion, { bias, quietPrompt, quietImage, type, cyclePrompt, messages, messageExamples });
        if (isUserReply) withdrawNotice(promptsNotice); // SillyBunny: the prompts of this preset fit again.
    } catch (error) {
        if (error instanceof TokenBudgetExceededError) {
            // SillyBunny: only a reply that was asked for tells the user; a token count or a background request keeps to the note in the Prompt Manager.
            if (isUserReply) raiseNotice(promptsNotice, { type: 'error', title: t`Prompts exceed the context size`, text: t`Raise the context size or turn off some prompts`, from: { page: 'presets' } });
            chatCompletion.log('Mandatory prompts exceed the context size.');
            promptManager.error = t`Not enough free tokens for mandatory prompts. Raise your token limit or disable custom prompts.`;
        } else if (error instanceof InvalidCharacterNameError) {
            toastr.warning(t`An error occurred while counting tokens: Invalid character name`);
            chatCompletion.log('Invalid character name');
            promptManager.error = t`The name of at least one character contained whitespaces or special characters. Please check your user and character name.`;
        } else {
            toastr.error(t`An unknown error occurred while counting tokens. Further information may be available in console.`);
            chatCompletion.log('----- Unexpected error while preparing prompts -----');
            chatCompletion.log(String(error?.message ?? error));
            chatCompletion.log(error.stack);
            chatCompletion.log('----------------------------------------------------');
        }
    } finally {
        // SillyBunny: the detached In-Chat Agent records are collected on every send, so the Agents row has its data
        // when the Prompt Manager opens later. Their tokens are counted off the send path unless the panel is showing them.
        const isRuntimeAgentPanelShown = Boolean(
            dryRun
            || promptManager?.activePopupArea === 'inspect'
            || (typeof document?.getElementById === 'function' && (
                document.getElementById(`${promptManager?.configuration?.prefix ?? ''}prompt_manager_popup`)?.classList?.contains('openDrawer')
                || document.getElementById(`${promptManager?.configuration?.prefix ?? ''}prompt_manager_list`)?.offsetParent !== null
            )),
        );
        const runtimeAgentCounts = Promise.resolve(chatCompletion.buildRuntimeAgentMessages());
        if (isRuntimeAgentPanelShown) {
            await runtimeAgentCounts;
        }
        // Pass chat completion to prompt manager for inspection
        promptManager.setChatCompletion(chatCompletion);

        if (oai_settings.squash_system_messages && dryRun == false) {
            await chatCompletion.squashSystemMessages();
        }

        // All information is up-to-date, render.
        if (false === dryRun) promptManager.render(false);

        // SillyBunny: refresh Prompt Manager when deferred runtime-agent counts resolve so the Agents row gets its totals without blocking send.
        if (!isRuntimeAgentPanelShown) {
            void runtimeAgentCounts.then(runtimeMessages => {
                // A newer prompt may have replaced this one while the counts ran.
                if (runtimeMessages?.getCollection().length && promptManager.runtimeAgentMessages === runtimeMessages) {
                    promptManager.setChatCompletion(chatCompletion);
                    promptManager.render(false);
                }
            });
        }
    }

    let chat = chatCompletion.getChat();

    // SillyBunny: only prompt-ready listeners that mutate the finalized chat should
    // trigger the post-mutation budget recount.
    const eventData = { chat, dryRun, chatChanged: false };
    await eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, eventData);
    if (!Array.isArray(eventData.chat)) {
        chatCompletion.log('Pre-generation intercepts produced an invalid chat payload.');
        throw new Error('Pre-generation intercepts produced an invalid chat payload.');
    }

    chat = eventData.chat;

    if (!dryRun && shouldCheckPostInterceptChatBudget(eventData)) {
        const { promptTokens, promptTokenBudget, exceeded } = await checkPostInterceptChatBudget(chat, userSettings, countChatCompletionPayloadTokensOpenAIAsync);
        if (exceeded) {
            // SillyBunny: the message says that no reply is coming, and stays in the notification centre until a prompt fits.
            if (isUserReply) raiseNotice(agentsNotice, { type: 'error', title: t`Agents exceed prompt length`, text: t`Your reply was not requested, because the prompt has ${promptTokens} tokens and the limit is ${promptTokenBudget}`, from: { extension: 'in-chat-agents' } });
            chatCompletion.log(`Pre-generation intercepts exceed the context size. Tokens: ${promptTokens}. Budget: ${promptTokenBudget}.`);
            promptManager.error = t`Pre-generation intercepts made the prompt too large. Reduce intercept output, raise your token limit, or disable the intercept agent.`;
            promptManager.render(false);
            throw new TokenBudgetExceededError('pre-generation intercepts');
        }
    }

    if (isUserReply) withdrawNotice(agentsNotice); // SillyBunny: this prompt goes out.

    openai_messages_count = chat.filter(x => !x?.tool_calls && ['user', 'assistant', 'tool'].includes(x?.role)).length || 0;

    return [chat, promptManager.tokenHandler.counts];
}

/**
 * Extracts a human-readable message from a Chat Completion error response.
 * Providers can return an error object without a message field, or the error as
 * a plain string. statusText is only used for non-2xx responses, since for an
 * HTTP 200 carrying an error payload it is just "OK" (#5647).
 * @param {object} data Parsed response body
 * @param {Response} response Fetch response
 * @returns {string} Error message to display and throw
 */
function getChatCompletionErrorMessage(data, response) {
    // SillyBunny: check trimmed top-level message and detail fallbacks before HTTP statusText so gateway/FastAPI errors surface real text.
    const payload = /** @type {any} */ (data);
    const error = payload?.error ?? payload?.detail?.error;
    const stringMessage = (typeof payload?.message === 'string' && payload.message.trim())
        || (typeof payload?.detail === 'string' && payload.detail.trim())
        || (typeof payload?.detail?.[0]?.msg === 'string' && payload.detail[0].msg.trim())
        || undefined;
    const message = typeof error === 'string' ? error : (error?.message || error?.code || error?.type || stringMessage);
    return String(message || (!response.ok && response.statusText) || t`Unknown error`);
}

/**
 * Shows a Chat Completion error body as a toast.
 * @param {object} data Parsed response body
 * @param {Response} response Fetch response
 * @param {string} title Toast title
 */
function showChatCompletionError(data, response, title) {
    // SillyBunny: the provider's message comes first, the HTTP reason only fills in when it said nothing.
    showRequestError({
        title,
        status: getFailureStatus(response),
        statusText: getChatCompletionErrorMessage(data, response),
        body: data,
    });
}

/**
 * Handles errors during streaming requests.
 * @param {Response} response
 * @param {string} decoded - response text or decoded stream data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 * @returns {boolean} True when the user was told about the error, so the caller knows whether it still has to.
 */
export function tryParseStreamingError(response, decoded, { quiet = false } = {}) {
    // SillyBunny: the three upstream branches share one toast path, and the return value tells the caller whether a toast was shown.
    let reported = false;
    try {
        const data = JSON.parse(decoded);

        if (!data) {
            return reported;
        }

        reported = Boolean(data.quota_error);
        checkQuotaError(data, { quiet });
        checkModerationError(data, { quiet });

        // these do not throw correctly (equiv to Error("[object Object]"))
        // if trying to fix "[object Object]" displayed to users, start here

        // SillyBunny: ignore non-error streaming frames whose `message` is an object (e.g. Anthropic message_start or Ollama chunks).
        if (isProviderErrorPayload(data)) {
            !quiet && showChatCompletionError(data, response, 'Chat Completion API');
            reported = !quiet;
            throw new Error(typeof data === 'string' ? data : JSON.stringify(data));
        }
    } catch {
        // No JSON. Do nothing.
    }
    return reported;
}

/**
 * Checks if the response contains a quota error and displays a popup if it does.
 * @param data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 * @returns {void}
 * @throws {object} - response JSON
 */
function checkQuotaError(data, { quiet = false } = {}) {
    if (!data) {
        return;
    }

    if (data.quota_error) {
        !quiet && renderTemplateAsync('quotaError').then((html) => Popup.show.text('Quota Error', html));

        throw new Error(typeof data === 'string' ? data : JSON.stringify(data));
    }
}

/**
 * @param {any} data
 * @param {object} [options]
 * @param {boolean?} [options.quiet=false] Suppress toast messages
 */
function checkModerationError(data, { quiet = false } = {}) {
    const moderationError = data?.error?.message?.includes('requires moderation');
    if (moderationError && !quiet) {
        const moderationReason = `Reasons: ${data?.error?.metadata?.reasons?.join(', ') ?? '(N/A)'}`;
        const flaggedText = data?.error?.metadata?.flagged_input ?? '(N/A)';
        toastr.warning(flaggedText, moderationReason, { timeOut: 10000 }); // SillyBunny: it explains the error that follows, so the notification centre keeps it.
    }
}

/**
 * Gets the API model for the selected chat completion source.
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @returns {string} API model
 */
export function getChatCompletionModel(settings = null) {
    settings = settings ?? oai_settings;
    const source = settings.chat_completion_source;
    switch (source) {
        case chat_completion_sources.CLAUDE:
            return settings.claude_model;
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.OPENAI_RESPONSES:
            return settings.openai_model;
        case chat_completion_sources.MAKERSUITE:
        case chat_completion_sources.GEMINI_INTERACTIONS:
            return settings.google_model;
        case chat_completion_sources.VERTEXAI:
            return settings.vertexai_model;
        case chat_completion_sources.OPENROUTER:
            return settings.openrouter_model !== openrouter_website_model ? settings.openrouter_model : null;
        case chat_completion_sources.AI21:
            return settings.ai21_model;
        case chat_completion_sources.MISTRALAI:
            return settings.mistralai_model;
        case chat_completion_sources.CUSTOM:
            return settings.custom_model;
        case chat_completion_sources.COHERE:
            return settings.cohere_model;
        case chat_completion_sources.PERPLEXITY:
            return settings.perplexity_model;
        case chat_completion_sources.GROQ:
            return settings.groq_model;
        case chat_completion_sources.SILICONFLOW:
            return settings.siliconflow_model;
        case chat_completion_sources.MINIMAX:
            return settings.minimax_model;
        case chat_completion_sources.ELECTRONHUB:
            return settings.electronhub_model;
        case chat_completion_sources.CHUTES:
            return settings.chutes_model;
        case chat_completion_sources.NANOGPT:
            return settings.nanogpt_model;
        case chat_completion_sources.DEEPSEEK:
            return settings.deepseek_model;
        case chat_completion_sources.AIMLAPI:
            return settings.aimlapi_model;
        case chat_completion_sources.XAI:
            return settings.xai_model;
        case chat_completion_sources.POLLINATIONS:
            return settings.pollinations_model;
        case chat_completion_sources.COMETAPI:
            return settings.cometapi_model;
        case chat_completion_sources.MOONSHOT:
            return settings.moonshot_model;
        case chat_completion_sources.FIREWORKS:
            return settings.fireworks_model;
        case chat_completion_sources.AZURE_OPENAI:
            return settings.azure_openai_model;
        case chat_completion_sources.ZAI:
            return settings.zai_model;
        case chat_completion_sources.WORKERS_AI:
            return settings.workers_ai_model;
        case chat_completion_sources.LINKAPI:
            return settings.linkapi_model;
        case chat_completion_sources.KOBOLDCPP: {
            // SillyBunny: KoboldCpp serves whichever model it has loaded, and reports "inactive" when none is.
            const loadedModel = getKoboldCppChatState()?.loadedModel;
            return loadedModel && loadedModel !== 'inactive' ? loadedModel : '';
        }
        default:
            console.error(`Unknown chat completion source: ${source}`);
            return '';
    }
}

const configurableContextUnlockSources = new Set([
    chat_completion_sources.OPENROUTER,
    chat_completion_sources.NANOGPT,
]);

function isContextUnlockConfigurable(source = oai_settings.chat_completion_source) {
    return configurableContextUnlockSources.has(source);
}

function isMaxContextUnlockedForSource(settings = oai_settings) {
    // SillyBunny keeps most OpenAI-compatible sources unlocked; expose model limits only where users requested them.
    return !isContextUnlockConfigurable(settings.chat_completion_source) || !!settings.max_context_unlocked;
}

function syncMaxContextUnlockedControl(settings = oai_settings) {
    const isConfigurable = isContextUnlockConfigurable(settings.chat_completion_source);
    const isUnlocked = isMaxContextUnlockedForSource(settings);

    $('#oai_max_context_unlocked').prop('checked', isUnlocked);
    $('#oai_max_context_unlocked_block').toggle(isConfigurable);

    return isUnlocked;
}

function shouldRequestReasoning(settings = oai_settings) {
    return Boolean(settings.show_thoughts || settings.auto_append_reasoning_tags);
}

function getAutoAppendReasoningTagStyle(settings = oai_settings) {
    const style = String(settings.auto_append_reasoning_tag_style ?? '').trim().toLowerCase();
    if (Object.values(reasoning_tag_styles).includes(style)) {
        return style;
    }

    return reasoning_tag_styles.think;
}

function getAutoAppendReasoningTagPair(settings = oai_settings) {
    const tagName = getAutoAppendReasoningTagStyle(settings);
    return {
        openTag: `<${tagName}>`,
        closeTag: `</${tagName}>`,
    };
}

function shouldInjectAutoAppendReasoningInstruction(settings = oai_settings, model = null, type = 'normal') {
    if (!settings.auto_append_reasoning_tags || type === 'quiet') {
        return false;
    }

    const source = settings.chat_completion_source;
    if (source === chat_completion_sources.CUSTOM) {
        return true;
    }

    const normalizedModel = String(model ?? getChatCompletionModel(settings) ?? '').trim().toLowerCase();
    if (!normalizedModel) {
        return false;
    }

    if ([chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES, chat_completion_sources.AZURE_OPENAI].includes(source)) {
        return ['gpt-4.5', 'o1', 'o3'].some(prefix => normalizedModel.startsWith(prefix));
    }

    if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.GEMINI_INTERACTIONS, chat_completion_sources.VERTEXAI].includes(source)) {
        return ['gemini-2.0-flash-thinking-exp', 'gemini-2.0-pro-exp'].some(prefix => normalizedModel.startsWith(prefix));
    }

    return false;
}

function appendAutoAppendReasoningInstruction(messages, settings = oai_settings, model = null, type = 'normal') {
    if (!shouldInjectAutoAppendReasoningInstruction(settings, model, type)) {
        return messages;
    }

    const { openTag, closeTag } = getAutoAppendReasoningTagPair(settings);
    const instruction = `Before your final answer, place any visible reasoning inside ${openTag}...${closeTag}. Put the user-facing reply after ${closeTag}, and always close the tag before the final reply.`;
    const nextMessages = structuredClone(messages);
    const systemMessage = nextMessages.find(message => message?.role === 'system' && typeof message?.content === 'string');

    if (systemMessage) {
        const existingContent = String(systemMessage.content ?? '').trim();
        systemMessage.content = existingContent ? `${existingContent}\n\n${instruction}` : instruction;
        return nextMessages;
    }

    nextMessages.unshift({
        role: 'system',
        content: instruction,
    });
    return nextMessages;
}

function getCustomReasoningPresetConfig(preset = custom_reasoning_preset_types.OPENAI) {
    return CUSTOM_REASONING_PRESETS[preset] ?? CUSTOM_REASONING_PRESETS[custom_reasoning_preset_types.OPENAI];
}

function isMessageStyleChatCompletions(settings = oai_settings) {
    const activeMainApi = String($('#main_api').val() || main_api || '');

    if (activeMainApi !== 'openai') {
        return false;
    }

    const model = String(getChatCompletionModel(settings) || '');
    return !textCompletionModels.includes(model);
}

function updateAdvancedFormattingVisibility() {
    $('#AdvancedFormatting').toggleClass('sb-chat-completion-mode', isMessageStyleChatCompletions());
}

function getApiSelect2DropdownParent() {
    // SillyBunny: the provider forms live in the Connections panel, not in `#rm_api_block`.
    // A dropdown parent that resolves to that empty block would render every model picker
    // where the user cannot see it, so the panel is preferred and the block is only the
    // fallback for the brief window before the panel is built.
    const apiDropdownParent = $('.sb-connections-panel');
    if (apiDropdownParent.length) {
        return apiDropdownParent;
    }
    const apiBlock = $('#rm_api_block');
    return apiBlock.length ? apiBlock : $(document.body);
}

function getPromptManagerSelect2DropdownParent() {
    const promptManagerPopup = $('#completion_prompt_manager_popup');
    return promptManagerPopup.length ? promptManagerPopup : getApiSelect2DropdownParent();
}

// SillyBunny: Select2's search field opens the soft keyboard on touch screens, so a mobile browser or a window of 768px or less
// keeps the native selects. Upstream tests `isMobile()` alone.
function shouldUseNativeApiSelects() {
    return isMobile() || (window.matchMedia?.('(max-width: 768px)')?.matches ?? false);
}

// SillyBunny: delegate model ID search fields, datalists, and favorites to keep this upstream-origin file thin.
const openAIModelSearch = createOpenAIModelSearchController({
    sources: chat_completion_sources,
    getSettings: () => oai_settings,
    getModelList: () => model_list,
    defaultOpenAIModel: default_settings.openai_model,
    shouldUseNativeApiSelects,
    getDropdownParent: getApiSelect2DropdownParent,
    // Wrap circularly imported bindings in closures to avoid TDZ errors during module evaluation.
    textValueMatcher: (...args) => textValueMatcher(...args),
    t: (strings, ...values) => t(strings, ...values),
    saveSettingsDebounced: () => saveSettingsDebounced(),
});

// SillyBunny: keep preset-bound prompt controls grouped in drawers while preserving the live upstream nodes.
function groupOpenAISettingsIntoDrawers() {
    groupSettingsIntoDrawers($('#range_block_openai'), OPENAI_SETTINGS_GROUPS, { drawerClass: 'sb-openai-settings-drawer' });
}

function updateOpenAISettingsGroupVisibility() {
    syncGroupedSettingsVisibility('#range_block_openai .sb-openai-settings-drawer');
}

function isKimiK3PartialPrefillActive() {
    const supportedSources = [chat_completion_sources.CUSTOM, chat_completion_sources.MOONSHOT, chat_completion_sources.NANOGPT, chat_completion_sources.OPENROUTER];
    const isSupportedSource = supportedSources.includes(oai_settings.chat_completion_source);
    return isSupportedSource && isKimiK3Model(getChatCompletionModel());
}

function updateKimiK3PrefillVisibility() {
    $('#openai_kimi_partial_prefill').closest('.range-block').toggle(isKimiK3PartialPrefillActive());
}

/**
 * Gets the prefill that should be sent ahead of the model's reply, and prepended back onto it.
 * SillyBunny divergence: Kimi K3's partial prefill is a preset-scoped field of its own rather
 * than the global Start Reply With, so it never reaches the models that reject a prefill.
 * K3 falls back to the global value when its own field is empty, so setups that predate the
 * field keep working until their text is moved across.
 * @returns {string} The prefill in effect for the current API and model
 */
export function getEffectivePromptBias() {
    if (main_api === 'openai' && isKimiK3PartialPrefillActive()) {
        return oai_settings.kimi_partial_prefill || power_user.user_prompt_bias;
    }

    return power_user.user_prompt_bias;
}

// SillyBunny: deferred UI refresh reconciles fork formatting visibility, grouped drawers, and the OpenAI favorite toggle after layout settles.
function scheduleOpenAIUiRefresh() {
    window.requestAnimationFrame(() => {
        updateAdvancedFormattingVisibility();
        updateOpenAISettingsGroupVisibility();
        openAIModelSearch.updateOpenAIFavoriteButton();
    });

    window.setTimeout(() => {
        updateAdvancedFormattingVisibility();
        updateOpenAISettingsGroupVisibility();
        openAIModelSearch.updateOpenAIFavoriteButton();
    }, 200);
}

// SillyBunny: the Connections select rows show each model's details (what the select2 templates show) as a
// picker subtitle at every width; select2 itself is not initialised at 768px and below. NanoGPT's template
// builds text nodes only; the others parse catalogue fields as HTML, so they are described in sillybunny-model-details.js.
registerOptionDetails({
    model_openrouter_select: option => describeOpenRouterModel(model_list.find(x => x.id === option.value)),
    model_aimlapi_select: option => describeAimlapiModel(model_list.find(x => x.id === option.value)),
    model_electronhub_select: option => describeElectronHubModel(model_list.find(x => x.id === option.value)),
    model_chutes_select: option => describeChutesModel(model_list.find(x => x.id === option.value)),
    model_nanogpt_select: option => getNanoGptModelTemplate({ id: option.value, text: option.textContent, element: option }),
});

function getOpenRouterModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    let tokens_dollar = Number(1 / (1000 * model.pricing?.prompt));
    let tokens_rounded = (Math.round(tokens_dollar * 1000) / 1000).toFixed(0);

    const price = 0 === Number(model.pricing?.prompt) ? 'Free' : `${tokens_rounded}k t/$ `;

    // SillyBunny: catalogue fields are untrusted, so every interpolated field is escaped before jQuery parses the markup.
    return $((`
        <div class="flex-container flexFlowColumn" title="${escapeHtml(model.id)}">
            <div><strong>${escapeHtml(model.name)}</strong> | ${escapeHtml(model.context_length)} ctx | <small>${escapeHtml(price)}</small></div>
        </div>
    `));
}

function calculateOpenRouterCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.OPENROUTER) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.openrouter_model);

    if (model?.pricing) {
        const completionCost = Number(model.pricing.completion);
        const promptCost = Number(model.pricing.prompt);
        const completionTokens = oai_settings.openai_max_tokens;
        const promptTokens = (oai_settings.openai_max_context - completionTokens);
        const totalCost = (completionCost * completionTokens) + (promptCost * promptTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(3);
        }
    }

    if (oai_settings.enable_web_search) {
        const webSearchCost = (0.02).toFixed(2);
        cost = t`${cost} + $${webSearchCost}`;
    }

    $('#openrouter_max_prompt_cost').text(cost);
}

function getElectronHubModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.input;
    const outputPrice = model.pricing?.output;
    const price = inputPrice && outputPrice ? `$${inputPrice}/$${outputPrice} in/out Mtoken` : 'Unknown';

    // SillyBunny: a `title` is a tooltip, not an accessible name, so each capability icon is an image with the same words as its label.
    const visionIcon = model.metadata?.vision ? '<i class="fa-solid fa-eye fa-sm" role="img" title="This model supports vision" aria-label="This model supports vision"></i>' : '';
    const reasoningIcon = model.metadata?.reasoning ? '<i class="fa-solid fa-brain fa-sm" role="img" title="This model supports reasoning" aria-label="This model supports reasoning"></i>' : '';
    const toolCallsIcon = model.metadata?.function_call ? '<i class="fa-solid fa-wrench fa-sm" role="img" title="This model supports function tools" aria-label="This model supports function tools"></i>' : '';
    const premiumIcon = model?.premium_model ? '<i class="fa-solid fa-crown fa-sm" role="img" title="This model requires a subscription" aria-label="This model requires a subscription"></i>' : '';

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);
    iconsContainer.insertAdjacentHTML('beforeend', premiumIcon);

    const capabilities = (iconsContainer.children.length) ? ` | ${iconsContainer.innerHTML}` : '';

    // SillyBunny: catalogue fields are untrusted, so every interpolated field is escaped before jQuery parses the markup.
    return $((`
        <div class="flex-container alignItemsBaseline" title="${escapeHtml(model.id)}">
            <strong>${escapeHtml(model.name)}</strong> | ${escapeHtml(model.tokens)} ctx | <small>${escapeHtml(price)}</small>${capabilities}
        </div>
    `));
}

function calculateElectronHubCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.ELECTRONHUB) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.electronhub_model);

    if (model?.pricing) {
        const outputCost = Number(model.pricing.output / 1000000);
        const inputCost = Number(model.pricing.input / 1000000);
        const outputTokens = oai_settings.openai_max_tokens;
        const inputTokens = (oai_settings.openai_max_context - outputTokens);
        const totalCost = (outputCost * outputTokens) + (inputCost * inputTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(4);
        }
    }

    $('#electronhub_max_prompt_cost').text(cost);
}

function getChutesModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.input;
    const outputPrice = model.pricing?.output;

    let price = 'Unknown';
    if (inputPrice !== undefined && outputPrice !== undefined) {
        // Check if both prices are 0 (free model)
        if (inputPrice === 0 && outputPrice === 0) {
            price = 'Free';
        } else {
            price = `$${inputPrice}/$${outputPrice} in/out Mtoken`;
        }
    }

    const contextLength = model.context_length || model.max_model_len || 'Unknown';
    // SillyBunny: a `title` is a tooltip, not an accessible name, so each capability icon is an image with the same words as its label.
    const visionIcon = model.input_modalities?.includes('image') ? '<i class="fa-solid fa-eye fa-sm" role="img" title="This model supports vision" aria-label="This model supports vision"></i>' : '';
    const reasoningIcon = model.supported_features?.includes('reasoning') ? '<i class="fa-solid fa-brain fa-sm" role="img" title="This model supports reasoning" aria-label="This model supports reasoning"></i>' : '';
    const toolCallsIcon = model.supported_features?.includes('structured_outputs') ? '<i class="fa-solid fa-wrench fa-sm" role="img" title="This model supports function tools" aria-label="This model supports function tools"></i>' : '';

    const iconsContainer = document.createElement('span');
    iconsContainer.insertAdjacentHTML('beforeend', visionIcon);
    iconsContainer.insertAdjacentHTML('beforeend', reasoningIcon);
    iconsContainer.insertAdjacentHTML('beforeend', toolCallsIcon);

    const capabilities = (iconsContainer.children.length) ? ` | ${iconsContainer.innerHTML}` : '';

    // SillyBunny: catalogue fields are untrusted, so every interpolated field is escaped before jQuery parses the markup.
    return $((`
        <div class="flex-container alignItemsBaseline" title="${escapeHtml(model.id)}">
            <strong>${escapeHtml(model.id)}</strong> | ${escapeHtml(contextLength)} ctx | <small>${escapeHtml(price)}</small>${capabilities}
        </div>
    `));
}

function getNanoGptModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const inputPrice = model.pricing?.prompt;
    const outputPrice = model.pricing?.completion;

    let price = 'Unknown';
    if (inputPrice !== undefined && outputPrice !== undefined) {
        // Check if both prices are 0 (free model)
        if (inputPrice === 0 && outputPrice === 0) {
            price = 'Free';
        } else {
            price = `$${Math.round(inputPrice * 100) / 100}/$${Math.round(outputPrice * 100) / 100} in/out Mtoken`;
        }
    }

    const contextLength = model.context_length || 'Unknown';

    // SillyBunny: share upstream model details with the mobile picker; treat catalogue fields as text.
    const row = $('<span>', { class: 'flex-container alignItemsBaseline', title: model.id });
    row.append($('<strong>').text(model.name || model.id), document.createTextNode(` | ${contextLength} ctx | `), $('<small>').text(price));
    const icons = $('<span>');
    for (const [capability, icon, title] of [
        ['vision', 'eye', 'This model supports vision'],
        ['reasoning', 'brain', 'This model supports reasoning'],
        ['tool_calling', 'wrench', 'This model supports tool calling'],
    ]) {
        if (model.capabilities?.[capability] === true) {
            icons.append($('<i>', { class: `fa-solid fa-${icon} fa-sm`, role: 'img', title, 'aria-label': title }), ' ');
        }
    }

    const sub = model.subscription;
    if (sub?.included === true) {
        const multiplier = sub.inputTokenMultiplier;
        const multiplied = Number.isFinite(multiplier) && multiplier > 0 && multiplier !== 1;
        const title = 'Included in subscription' + (multiplied ? ` - Input Multiplier: ${multiplier}x` : '');
        icons.append($('<small>', { title }).append(
            $('<i>', { class: 'fa-solid fa-crown fa-xs', 'aria-hidden': 'true' }),
            multiplied ? ` Sub (${multiplier}x)` : ' Sub',
        ));
    } else if (sub?.included === false) {
        icons.append($('<small>', { title: typeof sub.note === 'string' ? sub.note : 'Not in Sub' }).append(
            $('<i>', { class: 'fa-solid fa-circle-info fa-sm', 'aria-hidden': 'true' }), ' Not in Sub',
        ));
    }
    if (icons.children().length) row.append(' | ', icons);
    return row;
}

function calculateChutesCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.CHUTES) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.chutes_model);

    if (model?.pricing) {
        const outputPrice = model.pricing?.output;
        const inputPrice = model.pricing?.input;

        if (outputPrice !== undefined && inputPrice !== undefined) {
            const outputCost = Number(outputPrice / 1000000);
            const inputCost = Number(inputPrice / 1000000);
            const outputTokens = oai_settings.openai_max_tokens;
            const inputTokens = (oai_settings.openai_max_context - outputTokens);
            const totalCost = (outputCost * outputTokens) + (inputCost * inputTokens);
            if (!isNaN(totalCost)) {
                cost = '$' + totalCost.toFixed(4);
            }
        }
    }

    $('#chutes_max_prompt_cost').text(cost);
}

function saveModelList(data) {
    model_list = data.map((model) => ({ ...model }));
    model_list.sort((a, b) => a?.id && b?.id && a.id.localeCompare(b.id));

    if (oai_settings.chat_completion_source == chat_completion_sources.OPENROUTER) {
        model_list = openRouterSortBy(model_list, oai_settings.openrouter_sort_models);

        $('#model_openrouter_select').empty();

        if (true === oai_settings.openrouter_group_models) {
            appendOpenRouterOptions(openRouterGroupByVendor(model_list), oai_settings.openrouter_group_models);
        } else {
            appendOpenRouterOptions(model_list);
        }

        $('#model_openrouter_select').val(oai_settings.openrouter_model).trigger('change');
    }

    if ([chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES].includes(oai_settings.chat_completion_source)) {
        // SillyBunny: rebuild the OpenAI select with favorites and external models before reading the active selection.
        openAIModelSearch.rebuildOpenAISelect();
        const selectedModel = $('#model_openai_select').find(`option[value="${CSS.escape(oai_settings.openai_model)}"]`).length > 0
            ? oai_settings.openai_model
            : String($('#model_openai_select').val() || default_settings.openai_model);

        if (selectedModel) {
            $('#model_openai_select').val(selectedModel).trigger('change');
        }
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CUSTOM) {
        $('.model_custom_select').empty();
        $('.model_custom_select').append('<option value="">None</option>');
        model_list.forEach((model) => {
            $('.model_custom_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                    selected: model.id == oai_settings.custom_model,
                }));
        });

        if (!oai_settings.custom_model && model_list.length > 0 && !oai_settings.custom_provider_state?.active) {
            $('#model_custom_select').val(model_list[0].id).trigger('change');
        }
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.AIMLAPI) {
        $('#model_aimlapi_select').empty();
        const chatModels = model_list.filter(m => m.type === 'chat-completion');

        appendAimlapiOptions(aimlapiGroupByVendor(chatModels));

        if (!oai_settings.aimlapi_model && chatModels.length > 0) {
            oai_settings.aimlapi_model = chatModels[0].id;
        }

        $('#model_aimlapi_select').val(oai_settings.aimlapi_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.MISTRALAI) {
        $('#model_mistralai_select').empty();

        for (const model of model_list.filter(model => model?.capabilities?.completion_chat)) {
            $('#model_mistralai_select').append(new Option(model.id, model.id));
        }

        const selectedModel = model_list.find(model => model.id === oai_settings.mistralai_model);
        if (!selectedModel) {
            oai_settings.mistralai_model = model_list.find(model => model?.capabilities?.completion_chat)?.id;
        }

        $('#model_mistralai_select').val(oai_settings.mistralai_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.ELECTRONHUB) {
        model_list = model_list.filter(model => model?.endpoints?.includes('/v1/chat/completions'));

        model_list = electronHubSortBy(model_list, oai_settings.electronhub_sort_models);

        $('#model_electronhub_select').empty();

        const groupedList = oai_settings.electronhub_group_models ? electronHubGroupByVendor(model_list) : model_list;
        appendElectronHubOptions(groupedList, oai_settings.electronhub_group_models);

        const selectedModel = model_list.find(model => model.id === oai_settings.electronhub_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.electronhub_model)) {
            oai_settings.electronhub_model = model_list[0].id;
        }

        $('#model_electronhub_select').val(oai_settings.electronhub_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CHUTES) {
        model_list = model_list.filter(model => typeof model.id === 'string' && !model.id.toLowerCase().includes('affine'));

        model_list = chutesSortBy(model_list, oai_settings.chutes_sort_models);

        $('#model_chutes_select').empty();

        for (const model of model_list) {
            const option = $('<option>').val(model.id).text(model.id);
            option.attr('data-model', JSON.stringify(model));
            $('#model_chutes_select').append(option);
        }

        const selectedModel = model_list.find(model => model.id === oai_settings.chutes_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.chutes_model)) {
            oai_settings.chutes_model = model_list[0].id;
        }

        $('#model_chutes_select').val(oai_settings.chutes_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.NANOGPT) {
        $('#model_nanogpt_select').empty();
        // SillyBunny: NanoGPT restrictions need the catalogue even after the visible source changes.
        nanoGptModelList = model_list;
        model_list.forEach((model) => {
            $('#model_nanogpt_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.name || model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.nanogpt_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.nanogpt_model)) {
            oai_settings.nanogpt_model = model_list[0].id;
        }

        $('#model_nanogpt_select').val(oai_settings.nanogpt_model).trigger('change');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        $('#model_workers_ai_select').empty();
        model_list.forEach((model) => {
            $('#model_workers_ai_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.workers_ai_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.workers_ai_model)) {
            oai_settings.workers_ai_model = model_list[0].id;
        }

        $('#model_workers_ai_select').val(oai_settings.workers_ai_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.DEEPSEEK && model_list.length > 0) {
        $('#model_deepseek_select').empty();
        model_list.forEach((model) => {
            $('#model_deepseek_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.deepseek_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.deepseek_model)) {
            oai_settings.deepseek_model = model_list[0].id;
        }

        $('#model_deepseek_select').val(oai_settings.deepseek_model).trigger('change');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        $('#model_pollinations_select').empty();
        model_list.forEach((model) => {
            $('#model_pollinations_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.pollinations_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.pollinations_model)) {
            oai_settings.pollinations_model = model_list[0].id;
        }

        $('#model_pollinations_select').val(oai_settings.pollinations_model).trigger('change');
    }

    if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.GEMINI_INTERACTIONS].includes(oai_settings.chat_completion_source)) {
        // Clear only the "Other" optgroup for dynamic models
        $('#google_other_models').empty();

        // Get static model options that are already in the HTML
        const staticModels = [];
        $('#model_google_select option').each(function () {
            staticModels.push($(this).val());
        });

        // Add dynamic models to the "Other" group
        model_list.forEach((model) => {
            // Only add if not already in static list
            if (!staticModels.includes(model.id)) {
                $('#google_other_models').append(
                    $('<option>', {
                        value: model.id,
                        text: model.id,
                    }));
            }
        });

        // Merge static models into model_list
        staticModels.forEach(modelId => {
            if (!model_list.some(model => model.id === modelId)) {
                model_list.push({ id: modelId });
            }
        });

        if (model_list.length > 0 && !oai_settings.google_model) {
            oai_settings.google_model = model_list[0].id;
        }

        if (oai_settings.google_model && $('#model_google_select').find(`option[value="${CSS.escape(oai_settings.google_model)}"]`).length === 0) {
            $('#google_other_models').append(
                $('<option>', {
                    value: oai_settings.google_model,
                    text: oai_settings.google_model,
                }),
            );
        }

        $('#model_google_select').val(oai_settings.google_model).trigger('change');
        $('#makersuite_model_id').val(oai_settings.google_model);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.GROQ) {
        $('#model_groq_select').empty();
        model_list.forEach((model) => {
            $('#model_groq_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.groq_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.groq_model)) {
            oai_settings.groq_model = model_list[0].id;
        }

        $('#model_groq_select').val(oai_settings.groq_model).trigger('change');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        $('#model_siliconflow_select').empty();
        model_list.forEach((model) => {
            $('#model_siliconflow_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.siliconflow_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.siliconflow_model)) {
            oai_settings.siliconflow_model = model_list[0].id;
        }

        $('#model_siliconflow_select').val(oai_settings.siliconflow_model).trigger('change');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.FIREWORKS) {
        $('#model_fireworks_select').empty();
        model_list.sort((a, b) => (a?.name || a?.id || '').localeCompare(b?.name || b?.id || ''));
        model_list.forEach((model) => {
            $('#model_fireworks_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.name || model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.fireworks_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.fireworks_model)) {
            oai_settings.fireworks_model = model_list[0].id;
        }

        $('#model_fireworks_select').val(oai_settings.fireworks_model).trigger('change');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COMETAPI) {
        $('#model_cometapi_select').empty();

        model_list.forEach((model) => {
            const modelId = model.id.toLowerCase();
            const isIgnoredModel = COMETAPI_IGNORE_PATTERNS.some(pattern => modelId.includes(pattern));

            if (isIgnoredModel) {
                return;
            }

            $('#model_cometapi_select').append(new Option(model.id, model.id));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.cometapi_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.cometapi_model)) {
            oai_settings.cometapi_model = model_list[0].id;
            saveSettingsDebounced();
        }

        $('#model_cometapi_select').val(oai_settings.cometapi_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.AZURE_OPENAI) {
        const modelId = model_list?.[0]?.id || '';
        oai_settings.azure_openai_model = modelId;

        $('#azure_openai_model')
            .empty()
            .append(new Option(modelId || 'None', modelId || '', true, true))
            .trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.XAI) {
        $('#model_xai_select').empty();
        model_list.forEach((model) => {
            $('#model_xai_select').append(
                $('<option>', {
                    value: model.id,
                    text: model.id,
                }));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.xai_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.xai_model)) {
            oai_settings.xai_model = model_list[0].id;
        }

        $('#model_xai_select').val(oai_settings.xai_model).trigger('change');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.MOONSHOT) {
        $('#model_moonshot_select').empty();
        model_list.forEach((model) => {
            $('#model_moonshot_select').append(new Option(model.id, model.id));
        });

        const selectedModel = model_list.find(model => model.id === oai_settings.moonshot_model);
        if (model_list.length > 0 && (!selectedModel || !oai_settings.moonshot_model)) {
            oai_settings.moonshot_model = model_list[0].id;
        }

        $('#model_moonshot_select').val(oai_settings.moonshot_model).trigger('change');
    }

    // Claude - hybrid approach: keep static optgroups, add dynamic to "Other" optgroup
    if (oai_settings.chat_completion_source == chat_completion_sources.CLAUDE) {
        // Clear only dynamic models from "Other" optgroup
        $('#claude_other_models').empty();

        // Get static model option values to avoid duplicates
        const staticClaudeModels = [];
        $('#model_claude_select option').each(function () {
            staticClaudeModels.push($(this).val());
        });

        // Add dynamic models not already in static list
        model_list.forEach((model) => {
            if (!staticClaudeModels.includes(model.id)) {
                $('#claude_other_models').append(
                    $('<option>', { value: model.id, text: model.id }),
                );
            }
        });

        // If no models loaded, static list remains as fallback
        if (model_list.length > 0) {
            const selectedModel = [...staticClaudeModels, ...model_list.map(m => m.id)].includes(oai_settings.claude_model)
                ? oai_settings.claude_model
                : model_list[0]?.id || oai_settings.claude_model;
            $('#model_claude_select').val(selectedModel).trigger('change');
            $('#claude_model_id').val(selectedModel);
        }
    }

    // AI21 - hybrid approach
    if (oai_settings.chat_completion_source == chat_completion_sources.AI21) {
        $('#ai21_other_models').empty();
        const staticAI21Models = [];
        $('#model_ai21_select option').each(function () {
            staticAI21Models.push($(this).val());
        });
        model_list.forEach((model) => {
            if (!staticAI21Models.includes(model.id)) {
                $('#ai21_other_models').append(
                    $('<option>', { value: model.id, text: model.id }),
                );
            }
        });
        if (model_list.length > 0) {
            const selectedModel = [...staticAI21Models, ...model_list.map(m => m.id)].includes(oai_settings.ai21_model)
                ? oai_settings.ai21_model
                : model_list[0]?.id || oai_settings.ai21_model;
            $('#model_ai21_select').val(selectedModel).trigger('change');
            $('#ai21_model_id').val(selectedModel);
        }
    }

    // Cohere - hybrid approach
    if (oai_settings.chat_completion_source == chat_completion_sources.COHERE) {
        $('#cohere_other_models').empty();
        const staticCohereModels = [];
        $('#model_cohere_select option').each(function () {
            staticCohereModels.push($(this).val());
        });
        model_list.forEach((model) => {
            if (!staticCohereModels.includes(model.id)) {
                $('#cohere_other_models').append(
                    $('<option>', { value: model.id, text: model.id }),
                );
            }
        });
        if (model_list.length > 0) {
            const selectedModel = [...staticCohereModels, ...model_list.map(m => m.id)].includes(oai_settings.cohere_model)
                ? oai_settings.cohere_model
                : model_list[0]?.id || oai_settings.cohere_model;
            $('#model_cohere_select').val(selectedModel).trigger('change');
            $('#cohere_model_id').val(selectedModel);
        }
    }

    // Perplexity - hybrid approach
    if (oai_settings.chat_completion_source == chat_completion_sources.PERPLEXITY) {
        $('#perplexity_other_models').empty();
        const staticPerplexityModels = [];
        $('#model_perplexity_select option').each(function () {
            staticPerplexityModels.push($(this).val());
        });
        model_list.forEach((model) => {
            if (!staticPerplexityModels.includes(model.id)) {
                $('#perplexity_other_models').append(
                    $('<option>', { value: model.id, text: model.id }),
                );
            }
        });
        if (model_list.length > 0) {
            const selectedModel = [...staticPerplexityModels, ...model_list.map(m => m.id)].includes(oai_settings.perplexity_model)
                ? oai_settings.perplexity_model
                : model_list[0]?.id || oai_settings.perplexity_model;
            $('#model_perplexity_select').val(selectedModel).trigger('change');
            $('#perplexity_model_id').val(selectedModel);
        }
    }

    // ZAI - hybrid approach
    if (oai_settings.chat_completion_source == chat_completion_sources.ZAI) {
        $('#zai_other_models').empty();
        const staticZAIModels = [];
        $('#model_zai_select option').each(function () {
            staticZAIModels.push($(this).val());
        });
        model_list.forEach((model) => {
            if (!staticZAIModels.includes(model.id)) {
                $('#zai_other_models').append(
                    $('<option>', { value: model.id, text: model.id }),
                );
            }
        });
        if (model_list.length > 0) {
            const selectedModel = [...staticZAIModels, ...model_list.map(m => m.id)].includes(oai_settings.zai_model)
                ? oai_settings.zai_model
                : model_list[0]?.id || oai_settings.zai_model;
            $('#model_zai_select').val(selectedModel).trigger('change');
            $('#zai_model_id').val(selectedModel);
        }
    }

    // LinkAPI - dynamic list only (models are scoped to the active key's group)
    // SillyBunny: rebuild through the search control so #linkapi_other_models stays populated and custom or profile-selected IDs are preserved.
    if (oai_settings.chat_completion_source == chat_completion_sources.LINKAPI) {
        // SillyBunny: a whitespace-only ID is not a saved model.
        if (model_list.length > 0 && !String(oai_settings.linkapi_model ?? '').trim()) {
            oai_settings.linkapi_model = model_list[0].id;
        }
        openAIModelSearch.refreshSource(chat_completion_sources.LINKAPI);
        if (String(oai_settings.linkapi_model ?? '').trim()) {
            $('#model_linkapi_select').val(oai_settings.linkapi_model).trigger('change');
            $('#linkapi_model_id').val(oai_settings.linkapi_model);
        }
    }

    // VertexAI - hybrid approach: keep static optgroups, add dynamic to "From API" optgroup
    if (oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI) {
        // Clear only dynamic models from "From API" optgroup
        $('#vertexai_other_models').empty();

        // Get static model option values to avoid duplicates
        const staticVertexAIModels = [];
        $('#model_vertexai_select option').each(function () {
            staticVertexAIModels.push($(this).val());
        });

        // Add dynamic models not already in static list
        model_list.forEach((model) => {
            if (!staticVertexAIModels.includes(model.id)) {
                $('#vertexai_other_models').append(
                    $('<option>', { value: model.id, text: model.id }),
                );
            }
        });

        // Merge static models into model_list for selection
        staticVertexAIModels.forEach(modelId => {
            if (!model_list.some(model => model.id === modelId)) {
                model_list.push({ id: modelId });
            }
        });

        if (model_list.length > 0) {
            const selectedModel = [...staticVertexAIModels, ...model_list.map(m => m.id)].includes(oai_settings.vertexai_model)
                ? oai_settings.vertexai_model
                : model_list[0]?.id || oai_settings.vertexai_model;
            $('#model_vertexai_select').val(selectedModel).trigger('change');
            $('#vertexai_model_id').val(selectedModel);
        }
    }

    // SillyBunny: upstream selects do not maintain per-source model search datalists or Favorites groups.
    openAIModelSearch.refreshSource(oai_settings.chat_completion_source);
}

function appendOpenRouterOptions(model_list, groupModels = false, sort = false) {
    $('#model_openrouter_select').append($('<option>', { value: openrouter_website_model, text: t`Use OpenRouter website setting` }));

    const appendOption = (model, parent = null) => {
        (parent || $('#model_openrouter_select')).append(
            $('<option>', {
                value: model.id,
                text: model.name,
            }));
    };

    if (groupModels) {
        model_list.forEach((models, vendor) => {
            const optgroup = $(`<optgroup label="${vendor}">`);

            models.forEach((model) => {
                appendOption(model, optgroup);
            });

            $('#model_openrouter_select').append(optgroup);
        });
    } else {
        model_list.forEach((model) => {
            appendOption(model);
        });
    }
}

const openRouterSortBy = (data, property = 'alphabetically') => {
    return data.sort((a, b) => {
        if (property === 'context_length') {
            return b.context_length - a.context_length;
        } else if (property === 'pricing.prompt') {
            return parseFloat(a.pricing.prompt) - parseFloat(b.pricing.prompt);
        } else {
            // Alphabetically
            return a?.name && b?.name && a.name.localeCompare(b.name);
        }
    });
};

function openRouterGroupByVendor(array) {
    return array.reduce((acc, curr) => {
        const vendor = curr.id.split('/')[0];

        if (!acc.has(vendor)) {
            acc.set(vendor, []);
        }

        acc.get(vendor).push(curr);

        return acc;
    }, new Map());
}

// SillyBunny: the Chutes and Electron Hub sort, group and append helpers below read per-source settings that saved presets hold (chutes_sort_models, electronhub_sort_models, electronhub_group_models). Upstream replaces them with sortModelsBy(), groupModelsByVendor() and shared settings: https://github.com/SillyTavern/SillyTavern/pull/5536
function chutesSortBy(data, property = 'alphabetically') {
    return data.sort((a, b) => {
        if (property === 'context_length') {
            return b.context_length - a.context_length;
        } else if (property === 'pricing.input') {
            const aPrice = parseFloat(a.pricing?.input || 0);
            const bPrice = parseFloat(b.pricing?.input || 0);
            return aPrice - bPrice;
        } else if (property === 'pricing.output') {
            const aPrice = parseFloat(a.pricing?.output || 0);
            const bPrice = parseFloat(b.pricing?.output || 0);
            return aPrice - bPrice;
        } else {
            return a?.id && b?.id && a.id.localeCompare(b.id);
        }
    });
}

function appendElectronHubOptions(model_list, groupModels = false) {
    const appendOption = (model, parent = null) => {
        (parent || $('#model_electronhub_select')).append(
            $('<option>', {
                value: model.id,
                text: model.name,
            }));
    };

    if (groupModels) {
        model_list.forEach((models, vendor) => {
            const optgroup = $('<optgroup>').attr('label', vendor);

            models.forEach((model) => {
                appendOption(model, optgroup);
            });

            $('#model_electronhub_select').append(optgroup);
        });
    } else {
        model_list.forEach((model) => {
            appendOption(model);
        });
    }
}

function electronHubSortBy(data, property = 'alphabetically') {
    return data.sort((a, b) => {
        if (property === 'context_length') {
            return b.tokens - a.tokens;
        } else if (property === 'pricing.input') {
            return parseFloat(a.pricing.input) - parseFloat(b.pricing.input);
        } else if (property === 'pricing.output') {
            return parseFloat(a.pricing.output) - parseFloat(b.pricing.output);
        } else {
            return a?.name && b?.name && a.name.localeCompare(b.name);
        }
    });
}

function electronHubGroupByVendor(array) {
    return array.reduce((acc, curr) => {
        const vendor = String(curr?.name || curr?.id || 'Other').split(':')[0].trim() || 'Other';

        if (!acc.has(vendor)) {
            acc.set(vendor, []);
        }

        acc.get(vendor).push(curr);

        return acc;
    }, new Map());
}

function aimlapiGroupByVendor(array) {
    return array.reduce((acc, curr) => {
        const vendor = curr.info.developer;

        if (!acc.has(vendor)) {
            acc.set(vendor, []);
        }

        acc.get(vendor).push(curr);

        return acc;
    }, new Map());
}

function appendAimlapiOptions(model_list) {
    const appendOption = (model, parent = null) => {
        (parent || $('#model_aimlapi_select')).append(
            $('<option>', {
                value: model.id,
                text: model.info?.name || model.name || model.id,
            }));
    };

    model_list.forEach((models, vendor) => {
        const optgroup = $(`<optgroup label="${vendor}">`);

        models.forEach((model) => {
            appendOption(model, optgroup);
        });

        $('#model_aimlapi_select').append(optgroup);
    });
}

function getAimlapiModelTemplate(option) {
    const model = model_list.find(x => x.id === option?.element?.value);

    if (!option.id || !model) {
        return option.text;
    }

    const vendor = model.id.split('/')[0];

    // SillyBunny: catalogue fields are untrusted, so every interpolated field is escaped before jQuery parses the markup.
    return $((`
        <div class="flex-container flexFlowColumn" title="${escapeHtml(model.id)}">
            <div><strong>${escapeHtml(model.info?.name || model.name || model.id)}</strong> | ${escapeHtml(vendor)}</div>
        </div>
    `));
}

/**
 * Get the reasoning effort from chat completion settings
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @param {string} model Model name (optional, used for ElectronHub)
 * @returns {string} Reasoning effort, if present
 */
function getReasoningEffort(settings = null, model = null) {
    settings = settings ?? oai_settings;
    model = model ?? getChatCompletionModel(settings);

    // These sources expect the effort as string.
    const reasoningEffortSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.OPENAI_RESPONSES,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.PERPLEXITY,
        chat_completion_sources.COMETAPI,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.CHUTES,
        chat_completion_sources.FIREWORKS,
        chat_completion_sources.KOBOLDCPP, // SillyBunny: KoboldCpp turns the effort into a thinking limit.
    ];

    if (!reasoningEffortSources.includes(settings.chat_completion_source)) {
        return settings.reasoning_effort;
    }

    function resolveReasoningEffort() {
        if (settings.chat_completion_source === chat_completion_sources.FIREWORKS) {
            switch (settings.reasoning_effort) {
                case 'auto':
                    return undefined;
                case reasoning_effort_types.none:
                    // SillyBunny: only None can switch thinking off. Minimum is a positive effort.
                    return settings.show_thoughts ? undefined : 'none';
                case reasoning_effort_types.min:
                    return reasoning_effort_types.low;
                default:
                    return settings.reasoning_effort;
            }
        }

        switch (settings.reasoning_effort) {
            case reasoning_effort_types.none:
                if (settings.chat_completion_source === chat_completion_sources.OPENROUTER && !settings.show_thoughts) return 'none';
                // GPT-5.1 and newer, GPT-6 Sol, GPT-6 Luna, and GPT-6.1 Terra accept 'none' as a real value that pins thinking off;
                // omitting the field instead lets the model pick its own default depth.
                // Everywhere else 'none' stays unsent, since endpoints that do not list it reject it.
                // SillyBunny: OpenRouter documents 'none' as "disables reasoning", and it names the same OpenAI models with an 'openai/' prefix.
                return [chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES, chat_completion_sources.AZURE_OPENAI, chat_completion_sources.CUSTOM, chat_completion_sources.OPENROUTER].includes(settings.chat_completion_source) && /^(?:gpt-5\.(?:[1-9]|\d{2,})|gpt-6-(?:sol|luna)|gpt-6\.1-terra)/.test(settings.chat_completion_source === chat_completion_sources.OPENROUTER ? String(model ?? '').replace(/^openai\//, '') : model)
                    ? reasoning_effort_types.none
                    : undefined;
            case reasoning_effort_types.min:
                // SillyBunny: Minimum is a positive effort, not the switch for disabling thinking.
                return 'minimal';
            case reasoning_effort_types.max:
                if ([chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES, chat_completion_sources.AZURE_OPENAI, chat_completion_sources.OPENROUTER].includes(settings.chat_completion_source)
                    && /^(?:openai\/)?gpt-6(?:\.\d+)?-/.test(model)) {
                    return reasoning_effort_types.max;
                }
                if ([chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(settings.chat_completion_source)
                    && /^gpt-5\.6/.test(model)) {
                    // GPT-5.6 reserves "max" effort for the Responses API.
                    return 'xhigh';
                }
                // SillyBunny: Preserve the full ladder on proxies and the Responses API.
                return [chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(settings.chat_completion_source) ? reasoning_effort_types.high : reasoning_effort_types.max;
            default:
                return settings.reasoning_effort;
        }
    }

    const reasoningEffort = resolveReasoningEffort();

    // Check if the resolved effort supported by the model
    if (settings.chat_completion_source === chat_completion_sources.ELECTRONHUB) {
        if (Array.isArray(model_list) && reasoningEffort) {
            const currentModel = model_list.find(m => m.id === model);
            const supportedEfforts = currentModel?.metadata?.supported_reasoning_efforts;
            if (Array.isArray(supportedEfforts) && supportedEfforts.includes(reasoningEffort)) {
                return reasoningEffort;
            }
            return undefined;
        }
    }

    return reasoningEffort;
}

/**
 * Get the reasoning effort a chat completion request would send right now.
 * Stamped onto received messages so the UI can show what a message was generated with.
 * @returns {string} Reasoning effort, empty when none is sent
 */
export function getCurrentReasoningEffort() {
    if (main_api !== 'openai') {
        return '';
    }

    return String(getReasoningEffort() ?? '');
}

/**
 * Get the verbosity from chat completion settings
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @returns {string} Verbosity level, if present
 */
function getVerbosity(settings = null) {
    settings = settings ?? oai_settings;

    if (settings.verbosity === verbosity_levels.auto) {
        return undefined;
    }

    // TODO: Adjust verbosity based on model capabilities
    return settings.verbosity;
}

/**
 * Choose the token limit key independently of model-specific sampling rules.
 * @param {Record<string, any>} payload Request after model-specific adjustments
 * @param {ChatCompletionSettings} settings Chat completion settings
 * @param {number} limit Response budget, including any per-request override
 */
export function applyOpenAITokenLimit(payload, settings, limit) {
    if (payload.chat_completion_source !== chat_completion_sources.OPENAI || textCompletionModels.includes(payload.model)) {
        return;
    }

    const mode = settings.openai_token_limit_parameter ?? 'auto';
    // New GPT generations can arrive in the API model list before they have dedicated rules.
    const major = /^(?:openai\/)?gpt-(\d+)(?:\.\d+)?(?:-|$)/i.exec(payload.model)?.[1];
    const useCompletionTokens = Number(major) >= 5 || payload.max_completion_tokens != null;
    if (mode === 'max_completion_tokens' || (mode === 'auto' && useCompletionTokens)) {
        payload.max_completion_tokens = limit;
        delete payload.max_tokens;
    } else if (mode === 'max_tokens') {
        payload.max_tokens = limit;
        delete payload.max_completion_tokens;
    }
}

/**
 * Build the generation parameter object for an OAI request.
 * @param {ChatCompletionSettings} settings Initial chat completion settings
 * @param {string} model Model name
 * @param {string} type Request type (impersonate, quiet, continue, etc)
 * @param {ChatCompletionMessage[]} messages Array of chat completion messages
 * @param {import('../script.js').AdditionalRequestOptions} options Additional request options
 * @returns {Promise<object>} Final generation parameters object appropriate for the chat completion source
 */
// SillyBunny: Auxiliary requests can opt out of chat-scoped caching.
export async function createGenerationParameters(settings, model, type, messages, { jsonSchema = null, cacheScope = null } = {}) {
    await waitForServerKey(); // SillyBunny: the server adds the active key to a request, so the request waits for the end of a change of that key.
    if (settings === oai_settings && customConnectionTransition) throw new Error('A connection profile is still being applied.');
    // The provider this request belongs to, fixed now: by the time the request is ready, another one may be selected.
    const customProviderId = settings.chat_completion_source === chat_completion_sources.CUSTOM
        ? settings.custom_provider_state?.active?.provider?.id ?? null : null;
    // Tool/bias preparation can await; freeze a managed tuple before another selection can change it.
    if (settings === oai_settings && settings.chat_completion_source === chat_completion_sources.CUSTOM && settings.custom_provider_state?.active) settings = settingsForCustomRequest(settings, captureCurrentCustomConnection());
    // HACK: Filter out null and non-object messages
    if (!Array.isArray(messages)) {
        throw new Error('messages must be an array');
    }
    messages = messages.filter(msg => msg && typeof msg === 'object');
    // SillyBunny: A reasoning template can require explicit tags in generated text.
    messages = appendAutoAppendReasoningInstruction(messages, settings, model, type);

    // DeepSeek only accepts image blocks in user messages. Media can also be
    // attached to system and assistant messages by the shared inlining path.
    const isDeepSeekVisionModel = typeof model === 'string' && /deepseek-(?:flash|v4-flash)/i.test(model);
    if (isDeepSeekVisionModel) {
        messages = messages.flatMap((message) => {
            if (!['system', 'assistant'].includes(message.role) || !Array.isArray(message.content)) {
                return [message];
            }

            const content = message.content.filter(block => block?.type !== 'image_url');
            return content.length > 0 ? [{ ...message, content }] : [];
        });
    }

    // "OpenAI-like" sources
    const gptSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.OPENAI_RESPONSES,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
    ];

    // Sources that support the "seed" parameter
    const seedSupportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.OPENAI_RESPONSES,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.COHERE,
        chat_completion_sources.GROQ,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.NANOGPT,
        chat_completion_sources.XAI,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.CHUTES,
        chat_completion_sources.LINKAPI,
        chat_completion_sources.KOBOLDCPP, // SillyBunny: KoboldCpp uses the seed as its sampler seed.
    ];

    // Sources that support logprobs
    const logprobsSupportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.CHUTES,
    ];

    // Sources that support logit bias
    const logitBiasSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.CHUTES,
        chat_completion_sources.CUSTOM,
    ];

    // Sources that support "n" parameter for multi-swipe
    const multiswipeSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.XAI,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.MOONSHOT,
    ];

    const isO1 = gptSources.includes(settings.chat_completion_source) && ['o1-2024-12-17', 'o1'].includes(model);
    const isWorkersAIJsonMode = settings.chat_completion_source === chat_completion_sources.WORKERS_AI && jsonSchema;
    const isKimiK3Request = [chat_completion_sources.CUSTOM, chat_completion_sources.MOONSHOT, chat_completion_sources.NANOGPT, chat_completion_sources.OPENROUTER].includes(settings.chat_completion_source)
        && isKimiK3Model(model);
    const stream = settings.stream_openai && type !== 'quiet' && !isO1 && !isWorkersAIJsonMode;

    const noMultiSwipeTypes = ['quiet', 'impersonate', 'continue'];
    const canMultiSwipe = settings.n > 1 && !noMultiSwipeTypes.includes(type) && multiswipeSources.includes(settings.chat_completion_source) && !isKimiK3Request;

    let logit_bias = {};
    if (settings.bias_preset_selected
        && logitBiasSources.includes(settings.chat_completion_source)
        && Array.isArray(settings.bias_presets[settings.bias_preset_selected])
        && settings.bias_presets[settings.bias_preset_selected].length) {
        logit_bias = biasCache || await calculateLogitBias();
        biasCache = logit_bias;
    }

    if (Object.keys(logit_bias).length === 0) {
        logit_bias = undefined;
    }

    const generate_data = {
        'type': type,
        'messages': messages,
        'log_prompts': Boolean(power_user.console_log_prompts),
        'model': model,
        'temperature': Number(settings.temp_openai),
        'frequency_penalty': Number(settings.freq_pen_openai),
        'presence_penalty': Number(settings.pres_pen_openai),
        'top_p': Number(settings.top_p_openai),
        'max_tokens': settings.openai_max_tokens,
        'stream': stream,
        'logit_bias': logit_bias,
        'stop': getCustomStoppingStrings(openai_max_stop_strings),
        'chat_completion_source': settings.chat_completion_source,
        'n': canMultiSwipe ? settings.n : undefined,
        'user_name': name1,
        'char_name': name2,
        'group_names': getGroupNames(),
        'include_reasoning': shouldRequestReasoning(settings),
        'reasoning_effort': getReasoningEffort(settings, model),
        'enable_web_search': Boolean(settings.enable_web_search),
        'request_images': Boolean(settings.request_images),
        'request_image_resolution': String(settings.request_image_resolution),
        'request_image_aspect_ratio': String(settings.request_image_aspect_ratio),
        'custom_prompt_post_processing': settings.custom_prompt_post_processing,
        'verbosity': getVerbosity(settings),
        'cacheScope': cacheScope ?? (type === 'quiet' ? 'auxiliary' : 'main'),
    };

    if (settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
        generate_data.azure_base_url = settings.azure_base_url;
        generate_data.azure_deployment_name = settings.azure_deployment_name;
        generate_data.azure_api_version = settings.azure_api_version;
        // Reasoning effort is not supported on some Azure models (e.g. GPT-3.x, GPT-4.x)
        if (/^gpt-[34]/.test(model)) {
            delete generate_data.reasoning_effort;
        }
    }

    if (!canMultiSwipe && ToolManager.canPerformToolCalls(type, settings, model)) {
        await ToolManager.registerFunctionToolsOpenAI(generate_data);
    }

    // Empty array will produce a validation error
    if (!Array.isArray(generate_data.stop) || !generate_data.stop.length) {
        delete generate_data.stop;
    }

    if (settings.reverse_proxy && REVERSE_PROXY_SUPPORTED_SOURCES.includes(settings.chat_completion_source)) {
        await validateReverseProxy();
        generate_data.reverse_proxy = settings.reverse_proxy;
        generate_data.proxy_password = settings.proxy_password;
    }

    // Add logprobs request (max 5 per OpenAI docs)
    const useLogprobs = !!power_user.request_token_probabilities;
    if (useLogprobs && logprobsSupportedSources.includes(settings.chat_completion_source)) {
        generate_data.logprobs = 5;
    }

    // Remove logit bias/logprobs/stop-strings if not supported by the model
    const isVision = (m) => ['gpt', 'vision'].every(x => typeof m === 'string' && m.includes(x));
    if (gptSources.includes(settings.chat_completion_source) && isVision(model)) {
        delete generate_data.logit_bias;
        delete generate_data.stop;
        delete generate_data.logprobs;
    }
    if (gptSources.includes(settings.chat_completion_source) && /gpt-4.5/.test(model)) {
        delete generate_data.logprobs;
    }

    if (settings.chat_completion_source === chat_completion_sources.CLAUDE) {
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.use_sysprompt = settings.use_sysprompt;
        generate_data.stop = getCustomStoppingStrings(); // Claude shouldn't have limits on stop strings.
        // Don't add a prefill on quiet gens (summarization) and when using continue prefill.
        if (type !== 'quiet' && !(type === 'continue' && settings.continue_prefill)) {
            generate_data.assistant_prefill = type === 'impersonate'
                ? getEffectiveAssistantImpersonationPrefill(settings)
                : substituteParams(settings.assistant_prefill);
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.OPENROUTER) {
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
        generate_data.use_fallback = settings.openrouter_use_fallback;
        generate_data.provider = settings.openrouter_providers;
        generate_data.service_tier = settings.openrouter_service_tier || undefined;
        generate_data.quantizations = settings.openrouter_quantizations;
        generate_data.allow_fallbacks = settings.openrouter_allow_fallbacks;
        generate_data.middleout = settings.openrouter_middleout;
    }

    // SillyBunny: forward chat_id on main turns so the backend can derive opaque session cache routing keys.
    if (shouldForwardChatId(settings.chat_completion_source, type, generate_data.cacheScope)) {
        generate_data.chat_id = getCurrentChatId();
    }

    if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.GEMINI_INTERACTIONS, chat_completion_sources.VERTEXAI].includes(settings.chat_completion_source)) {
        const stopStringsLimit = 5;
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.stop = getCustomStoppingStrings(stopStringsLimit).slice(0, stopStringsLimit).filter(x => x.length >= 1 && x.length <= 16);
        generate_data.use_sysprompt = settings.use_sysprompt;
        if (settings.chat_completion_source === chat_completion_sources.VERTEXAI) {
            generate_data.vertexai_auth_mode = settings.vertexai_auth_mode;
            generate_data.vertexai_region = settings.vertexai_region;
            generate_data.vertexai_express_project_id = settings.vertexai_express_project_id;
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.MISTRALAI) {
        generate_data.safe_prompt = false; // already defaults to false, but just incase they change that in the future.
        generate_data.stop = getCustomStoppingStrings(); // Mistral shouldn't have limits on stop strings.
    }

    if (settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        generate_data.custom_url = settings.custom_url;
        generate_data.custom_include_body = substituteParams(settings.custom_include_body);
        generate_data.custom_exclude_body = substituteParams(settings.custom_exclude_body);
        generate_data.custom_include_headers = substituteParams(settings.custom_include_headers);
        generate_data.custom_auth = getCustomAuth(settings);
        // SillyBunny: a Custom endpoint profile binds the request to its saved secret, not to the last active CUSTOM key. The secret
        // is read here with the URL, because a profile switch while bias or tools are awaited would pair one endpoint's key with the
        // other endpoint's URL.
        const endpointSecretId = settings === oai_settings && !generate_data.custom_auth && getEndpointSecretId();
        if (endpointSecretId) generate_data.secret_id = endpointSecretId;
        generate_data.custom_reasoning_preset = settings.custom_reasoning_preset;
        generate_data.custom_reasoning_param_name = settings.custom_reasoning_param_name;
        generate_data.custom_reasoning_param_format = settings.custom_reasoning_param_format;
        generate_data.custom_reasoning_enabled_value = settings.custom_reasoning_enabled_value;
        generate_data.custom_reasoning_disabled_value = settings.custom_reasoning_disabled_value;
    } else if (settings.chat_completion_source === chat_completion_sources.KOBOLDCPP) {
        // SillyBunny: KoboldCpp's own Chat Completions API.
        generate_data.koboldcpp_url = settings.koboldcpp_url;
        generate_data.koboldcpp_include_body = substituteParams(settings.koboldcpp_include_body);
        generate_data.koboldcpp_exclude_body = substituteParams(settings.koboldcpp_exclude_body);
        generate_data.koboldcpp_include_headers = substituteParams(settings.koboldcpp_include_headers);
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.top_a = Number(settings.top_a_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        // KoboldCpp takes far more stop strings than the OpenAI limit.
        generate_data.stop = getCustomStoppingStrings();
        // KoboldCpp uses a frequency penalty only in place of a missing presence penalty.
        delete generate_data.frequency_penalty;
    } else {
        // Every other source: the user's own request fields, applied last on the server
        const additionalParameters = getAdditionalParameters(settings);
        if (Object.values(additionalParameters).some(Boolean)) {
            generate_data.additional_parameters = Object.fromEntries(Object.entries(additionalParameters).map(([field, value]) => [field, substituteParams(value)]));
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.COHERE) {
        // Clamp to 0.01 -> 0.99
        generate_data.top_p = Math.min(Math.max(Number(settings.top_p_openai), 0.01), 0.99);
        // SillyBunny: A disabled Cohere top-k must not become a zero limit.
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        // Clamp to 0 -> 1
        generate_data.frequency_penalty = Math.min(Math.max(Number(settings.freq_pen_openai), 0), 1);
        generate_data.presence_penalty = Math.min(Math.max(Number(settings.pres_pen_openai), 0), 1);
        generate_data.stop = getCustomStoppingStrings(5);
    }

    if (settings.chat_completion_source === chat_completion_sources.PERPLEXITY) {
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.frequency_penalty = Number(settings.freq_pen_openai);
        generate_data.presence_penalty = Number(settings.pres_pen_openai);
        delete generate_data.stop;
    }

    // https://console.groq.com/docs/openai
    if (settings.chat_completion_source === chat_completion_sources.GROQ) {
        delete generate_data.logprobs;
        delete generate_data.logit_bias;
        delete generate_data.top_logprobs;
        delete generate_data.n;
    }

    // https://api-docs.deepseek.com/api/create-chat-completion
    if (settings.chat_completion_source === chat_completion_sources.DEEPSEEK) {
        generate_data.top_p = generate_data.top_p || Number.EPSILON;
    }

    if (settings.chat_completion_source === chat_completion_sources.CLAUDE) {
        generate_data.claude_disable_temperature = Boolean(settings.claude_disable_temperature);
        generate_data.claude_disable_top_p = Boolean(settings.claude_disable_top_p);
    }

    if (settings.chat_completion_source === chat_completion_sources.XAI) {
        const xaiReasoningModels = ['grok-3-mini', 'grok-4.20-multi-agent'];
        if (!xaiReasoningModels.some(m => model.includes(m))) {
            delete generate_data.reasoning_effort;
        }

        if (model.includes('grok-3-mini')) {
            delete generate_data.stop;
        }

        if (model.includes('grok-4') || model.includes('grok-code')) {
            // grok-4-fast-non-reasoning accepts stop
            if (!model.includes('grok-4-fast-non-reasoning')) {
                delete generate_data.stop;
            }
        }
    }

    // https://docs.electronhub.ai/api-reference/chat/completions
    if (settings.chat_completion_source === chat_completion_sources.ELECTRONHUB) {
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
    }

    if (settings.chat_completion_source === chat_completion_sources.CHUTES) {
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.stop = getCustomStoppingStrings();
    }

    // https://docs.z.ai/api-reference/llm/chat-completion
    if (settings.chat_completion_source === chat_completion_sources.ZAI) {
        generate_data.top_p = generate_data.top_p || 0.01;
        generate_data.stop = getCustomStoppingStrings(1);
        generate_data.zai_endpoint = settings.zai_endpoint || ZAI_ENDPOINT.COMMON;
        delete generate_data.presence_penalty;
        delete generate_data.frequency_penalty;
    }

    if (settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        generate_data.pollinations_endpoint = settings.pollinations_endpoint || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    if (settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        generate_data.siliconflow_endpoint = settings.siliconflow_endpoint || SILICONFLOW_ENDPOINT.GLOBAL;
    }

    if (settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        generate_data.minimax_endpoint = settings.minimax_endpoint || MINIMAX_ENDPOINT.GLOBAL;
        // MiniMax rejects zero temperature.
        if (Number.isFinite(generate_data.temperature)) {
            generate_data.temperature = Math.min(Math.max(generate_data.temperature, Number.EPSILON), 1.0);
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        generate_data.workers_ai_account_id = settings.workers_ai_account_id;
        generate_data.top_k = settings.top_k_openai > 0 ? Math.min(Number(settings.top_k_openai), 50) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.seed = settings.seed >= 1 ? Number(settings.seed) : undefined;
        generate_data.top_p = Math.max(Number(settings.top_p_openai), 0.001);
        delete generate_data.n;
        delete generate_data.logit_bias;
    }

    // https://docs.nano-gpt.com/api-reference/endpoint/chat-completion#temperature-&-nucleus
    if (settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        generate_data.nanogpt_provider = settings.nanogpt_provider;
        generate_data.nanogpt_allowed_providers = settings.nanogpt_allowed_providers;
        generate_data.nanogpt_ignored_providers = settings.nanogpt_ignored_providers;
        generate_data.nanogpt_payg_override = settings.nanogpt_payg_override;
        generate_data.service_tier = await getNanoGptServiceTier(settings, model);
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
    }

    // https://platform.moonshot.ai/docs/api/chat#public-service-address
    if (settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        // >Kimi API is fully compatible with OpenAI's API format
        if (/kimi-k2.5/.test(model)) {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
        }
    }

    if (settings.chat_completion_source === chat_completion_sources.LINKAPI) {
        generate_data.linkapi_endpoint = settings.linkapi_endpoint || LINKAPI_ENDPOINT.GLOBAL;
        const linkApiFormat = getLinkApiRequestFormat(model);
        if (linkApiFormat === 'anthropic') {
            generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
            generate_data.use_sysprompt = settings.use_sysprompt;
            generate_data.claude_disable_temperature = Boolean(settings.claude_disable_temperature);
            generate_data.claude_disable_top_p = Boolean(settings.claude_disable_top_p);
            generate_data.stop = getCustomStoppingStrings(); // Claude shouldn't have limits on stop strings.
            // Don't add a prefill on quiet gens (summarization) and when using continue prefill.
            if (type !== 'quiet' && !(type === 'continue' && settings.continue_prefill)) {
                generate_data.assistant_prefill = type === 'impersonate'
                    ? getEffectiveAssistantImpersonationPrefill(settings)
                    : substituteParams(settings.assistant_prefill);
            }
        } else if (linkApiFormat === 'google') {
            const stopStringsLimit = 5;
            generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
            generate_data.use_sysprompt = settings.use_sysprompt;
            generate_data.stop = getCustomStoppingStrings(stopStringsLimit).slice(0, stopStringsLimit).filter(x => x.length >= 1 && x.length <= 16);
        }
    }

    if (seedSupportedSources.includes(settings.chat_completion_source) && settings.seed >= 0) {
        generate_data.seed = settings.seed;
    }

    if ([chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES, chat_completion_sources.AZURE_OPENAI].includes(settings.chat_completion_source) && /^(o1|o3|o4)/.test(model) ||
        (chat_completion_sources.OPENROUTER === settings.chat_completion_source && /^openai\/(o1|o3|o4)/.test(model))) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        delete generate_data.stop;
        delete generate_data.logit_bias;
        delete generate_data.temperature;
        delete generate_data.top_p;
        delete generate_data.frequency_penalty;
        delete generate_data.presence_penalty;
        if (/^(openai\/)?(o1)/.test(model)) {
            generate_data.messages.forEach((msg) => {
                if (msg.role === 'system') {
                    msg.role = 'user';
                }
            });
            delete generate_data.n;
            delete generate_data.tools;
            delete generate_data.tool_choice;
        }
    }

    if (gptSources.includes(settings.chat_completion_source) && /gpt-5/.test(model)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        if (/gpt-5-chat-latest/.test(model)) {
            delete generate_data.tools;
            delete generate_data.tool_choice;
        } else if (/gpt-5\.\d/.test(model) && !/chat-latest/.test(model)) {
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
            delete generate_data.logit_bias;
            delete generate_data.stop;
            // SillyBunny: OpenAI accepts temperature and top_p on GPT-5.x only at reasoning effort none. An unset or 'auto' effort keeps them.
            if (![undefined, 'auto', 'none'].includes(generate_data.reasoning_effort)) {
                delete generate_data.temperature;
                delete generate_data.top_p;
            }
        } else {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
            delete generate_data.logit_bias;
            delete generate_data.stop;
        }
    }

    if (gptSources.includes(settings.chat_completion_source) && /gpt-6(?:\.\d+)?-/.test(model)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        if (model.includes('gpt-6-astra') || model.includes('gpt-6.1-sol') || generate_data.reasoning_effort !== 'none') {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.logprobs;
            delete generate_data.top_logprobs;
        }
    }

    applyOpenAITokenLimit(generate_data, settings, settings.openai_max_tokens);
    // SillyBunny: Claude Fable, Claude 5 and Opus 4.7 and 4.8 reject sampling parameters, including through provider-prefixed proxy model ids.
    applyClaudeModelParameterConstraints(generate_data, {
        preserveReasoning: [chat_completion_sources.CLAUDE, chat_completion_sources.LINKAPI].includes(settings.chat_completion_source),
    });
    if (isKimiK3Request) {
        applyKimiK3ModelParameterConstraints(generate_data);
    }

    if (jsonSchema) {
        generate_data.json_schema = jsonSchema;
    }

    // SillyBunny: apply per-target transmission choices without changing sampler presets.
    const requestSource = settings.chat_completion_source || '';
    const requestProfile = samplingProfileId(settings);
    const targetKey = createSamplingTargetKey({
        source: requestSource,
        model: model,
        customProfileId: requestProfile,
    }) || '';

    const policy = getTargetSamplingPolicy(
        oai_settings.model_sampling_policies,
        targetKey || null,
    );

    const activeValues = {
        temperature: settings.temp_openai,
        top_p: settings.top_p_openai,
        presence_penalty: settings.pres_pen_openai,
        frequency_penalty: settings.freq_pen_openai,
    };

    // SillyBunny: KoboldCpp keeps its own exclude list, and Custom exclusions never leak to other sources.
    const legacyExclusions = getChatLegacyExclusions(settings.chat_completion_source, settings);

    const samplingContext = createSamplingRequestContext({
        backend: 'chat',
        source: requestSource,
        model: model,
        customProfileId: requestProfile,
        activeValues,
        policy,
        legacyExclusions,
    });

    const { decisions } = applySamplingParameterPolicy(generate_data, samplingContext);
    // SillyBunny: policy controls generated fields only. The server applies user YAML last.

    // SillyBunny: the Claude source gets the Sonnet 4.5 and Haiku 4.5 rule from its server handler. Every other route needs it here,
    // because the server pattern misses prefixed and dotted ids. It runs after the policy so that it sees which samplers the user omitted or sent.
    if (settings.chat_completion_source !== chat_completion_sources.CLAUDE) {
        applyClaude45SamplerExclusion(generate_data, { decisions });
    }

    return { generate_data, stream, canMultiSwipe, customProviderId };
}

/**
 * Send a chat completion request to backend
 * @param {string} type Request type (impersonate, quiet, continue, etc)
 * @param {ChatCompletionMessage[]} messages Array of chat completion messages
 * @param {AbortSignal?} signal Abort signal for request cancellation
 * @param {import('../script.js').AdditionalRequestOptions} options Additional request options
 * @returns {Promise<unknown>}
 * @throws {Error}
 */
async function sendOpenAIRequest(type, messages, signal, { jsonSchema = null, cacheScope = null, maxOutputTokens = 0, responseLength = null, preserveReasoningBudget = false } = {}) {
    // Provide default abort signal
    if (!signal) {
        signal = new AbortController().signal;
    }

    const model = getChatCompletionModel(oai_settings);
    let { generate_data, stream, canMultiSwipe, customProviderId } = await createGenerationParameters(oai_settings, model, type, messages, { jsonSchema, cacheScope });
    // The second argument tells a provider extension whose request this is. The selected provider may have changed since.
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, generate_data, { customProviderId });

    const requestControls = { maxOutputTokens, responseLength, preserveReasoningBudget };
    // SillyBunny: KoboldCpp also merges its Additional Parameters server-side.
    if ([chat_completion_sources.CUSTOM, chat_completion_sources.KOBOLDCPP].includes(generate_data.chat_completion_source)) {
        if ((Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) || (Number.isFinite(responseLength) && responseLength > 0)) {
            // SillyBunny: custom YAML is applied server-side, so its final payload owns the limit.
            generate_data.request_controls = requestControls;
        }
    } else {
        generate_data = applyGenerationRequestControls(generate_data, requestControls);
    }

    console.log(`[OpenAI frontend] sendOpenAIRequest: type=${type} source=${generate_data.chat_completion_source} model=${generate_data.model} stream=${generate_data.stream}`);

    const generate_url = '/api/backends/chat-completions/generate';
    const response = await fetchResumable(generate_url, {
        method: 'POST',
        body: JSON.stringify(generate_data),
        headers: getRequestHeaders(),
        signal: signal,
    });

    if (!response.ok) {
        const errorBody = await response.text();
        // SillyBunny: bodies that are not JSON (proxy pages, plain text) still get an error message.
        if (!tryParseStreamingError(response, errorBody)) {
            showRequestError({ title: 'Chat Completion API', status: getFailureStatus(response), statusText: response.statusText, body: errorBody });
        }
        throw createFailedResponseError({ status: getFailureStatus(response), body: errorBody });
    }
    if (stream) {
        const eventStream = getEventSourceStream();
        response.body.pipeThrough(eventStream);
        const reader = eventStream.readable.getReader();
        return async function* streamData() {
            let text = '';
            const swipes = [];
            const toolCalls = [];
            const state = { reasoning: '', reasoning_tokens: 0, images: [], signature: '', toolSignatures: {} };
            while (true) {
                const { done, value } = await reader.read();
                if (done) return;
                const rawData = value.data;
                if (rawData === '[DONE]') return;
                tryParseStreamingError(response, rawData);
                const parsed = JSON.parse(rawData);
                if (isGenerationLengthFinish(parsed)) {
                    state.finishReason = 'length';
                }

                if (parsed.usage?.completion_tokens_details?.reasoning_tokens) {
                    state.reasoning_tokens = parsed.usage.completion_tokens_details.reasoning_tokens;
                }

                if (canMultiSwipe && Array.isArray(parsed?.choices) && parsed?.choices?.[0]?.index > 0) {
                    const swipeIndex = parsed.choices[0].index - 1;
                    // FIXME: state.reasoning should be an array to support multi-swipe
                    swipes[swipeIndex] = (swipes[swipeIndex] || '') + getStreamingReply(parsed, state, { overrideShowThoughts: false });
                } else {
                    text += getStreamingReply(parsed, state);
                }

                ToolManager.parseToolCalls(toolCalls, parsed, state.toolSignatures);

                yield { text, swipes: swipes, logprobs: parseChatCompletionLogprobs(parsed), toolCalls: toolCalls, state: state };
            }
        };
    } else {
        const data = await response.json();

        checkQuotaError(data);
        checkModerationError(data);

        if (data.error) {
            const message = getChatCompletionErrorMessage(data, response);
            // SillyBunny: the toast shows the provider's message and a hint.
            showChatCompletionError(data, response, t`API returned an error`);
            throw new StatedError(message); // SillyBunny: says that the words are the provider's.
        }

        if (type !== 'quiet') {
            const logprobs = parseChatCompletionLogprobs(data);
            // Delay is required to allow the active message to be updated to
            // the one we are generating (happens right after sendOpenAIRequest)
            delay(1).then(() => saveLogprobsForActiveMessage(logprobs, null));
        }

        if (data.usage?.completion_tokens_details?.reasoning_tokens) {
            data.reasoningTokens = data.usage.completion_tokens_details.reasoning_tokens;
        }

        return data;
    }
}

/**
 * Extracts the reply from the response data from a chat completions-like source
 * @param {object} data Response data from the chat completions-like source
 * @param {object} state Additional state to keep track of
 * @param {object} [options] Additional options
 * @param {string?} [options.chatCompletionSource] Chat completion source
 * @param {boolean?} [options.overrideShowThoughts] Override show thoughts
 * @returns {string} The reply extracted from the response data
 */
export function getStreamingReply(data, state, { chatCompletionSource = null, overrideShowThoughts = null } = {}) {
    const chat_completion_source = chatCompletionSource ?? oai_settings.chat_completion_source;
    const show_thoughts = overrideShowThoughts ?? shouldRequestReasoning(oai_settings);

    if (chat_completion_source === chat_completion_sources.LINKAPI) {
        // LinkAPI relays Anthropic, Gemini, or OpenAI SSE depending on the model's routing leg,
        // so detect the payload shape instead of assuming a single format.
        if (Array.isArray(data?.candidates)) {
            // Gemini leg
            const inlineData = data?.candidates?.[0]?.content?.parts?.filter(x => x.inlineData && !x.thought)?.map(x => x.inlineData) || [];
            if (Array.isArray(inlineData) && inlineData.length > 0) {
                state.images.push(...inlineData.map(x => `data:${x.mimeType};base64,${x.data}`).filter(isDataURL));
            }
            if (show_thoughts) {
                state.reasoning += (data?.candidates?.[0]?.content?.parts?.filter(x => x.thought)?.map(x => x.text)?.[0] || '');
            }
            const parts = data?.candidates?.[0]?.content?.parts || [];
            parts.forEach((part) => {
                if (part.thoughtSignature && typeof part.text === 'string') {
                    state.signature = part.thoughtSignature;
                }
            });
            return data?.candidates?.[0]?.content?.parts?.filter(x => !x.thought)?.map(x => x.text)?.[0] || '';
        }
        if (Array.isArray(data?.choices)) {
            // OpenAI-compatible leg
            if (show_thoughts) {
                state.reasoning +=
                    data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                    data.choices?.filter(x => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                    '';
            }
            return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
        }
        // Anthropic leg (content_block_delta events); other event types yield an empty string.
        if (show_thoughts) {
            state.reasoning += data?.delta?.thinking || '';
        }
        return data?.delta?.text || '';
    } else if (chat_completion_source === chat_completion_sources.CLAUDE) {
        if (show_thoughts) {
            state.reasoning += data?.delta?.thinking || '';
        }
        return data?.delta?.text || '';
    } else if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.VERTEXAI].includes(chat_completion_source)) {
        const inlineData = data?.candidates?.[0]?.content?.parts?.filter(x => x.inlineData && !x.thought)?.map(x => x.inlineData) || [];
        if (Array.isArray(inlineData) && inlineData.length > 0) {
            state.images.push(...inlineData.map(x => `data:${x.mimeType};base64,${x.data}`).filter(isDataURL));
        }
        if (show_thoughts) {
            state.reasoning += (data?.candidates?.[0]?.content?.parts?.filter(x => x.thought && typeof x.text === 'string')?.map(x => x.text)?.join('') || '');
        }
        // Extract thought signatures from streaming chunks (typically in final chunk)
        const parts = data?.candidates?.[0]?.content?.parts || [];
        parts.forEach((part) => {
            if (part.thoughtSignature && typeof part.text === 'string') {
                state.signature = part.thoughtSignature;
            }
        });
        return data?.candidates?.[0]?.content?.parts?.filter(x => !x.thought && typeof x.text === 'string')?.map(x => x.text)?.join('') || '';
    } else if (chat_completion_source === chat_completion_sources.COHERE) {
        return data?.delta?.message?.content?.text || data?.delta?.message?.tool_plan || '';
    } else if (chat_completion_source === chat_completion_sources.DEEPSEEK) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '');
        }
        return data.choices?.[0]?.delta?.content || '';
    } else if (chat_completion_source === chat_completion_sources.XAI) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '');
        }
        return data.choices?.[0]?.delta?.content || '';
    } else if (chat_completion_source === chat_completion_sources.OPENROUTER) {
        const imageUrls = data?.choices?.[0]?.delta?.images?.filter(x => x.type === 'image_url')?.map(x => x?.image_url?.url) || [];
        if (Array.isArray(imageUrls) && imageUrls.length > 0) {
            state.images.push(...imageUrls.filter(isDataURL));
        }
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter(x => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter(x => x?.message?.reasoning)?.[0]?.message?.reasoning ??
                data.choices?.filter(x => x?.message?.reasoning_content)?.[0]?.message?.reasoning_content ??
                '';
        }
        // Extract thought signatures from OpenRouter streaming.
        const reasoningDetails = [
            ...(data?.choices?.[0]?.delta?.reasoning_details || []),
            ...(data?.choices?.[0]?.message?.reasoning_details || []),
        ];
        reasoningDetails.forEach((detail) => {
            if (detail.type === 'reasoning.encrypted' && detail.data) {
                const isToolLikeId = typeof detail.id === 'string' && /^(tool_|call_)/.test(detail.id);
                if (typeof detail.id === 'string' && detail.id.length > 0) {
                    state.toolSignatures[detail.id] = detail.data;
                }
                if (!isToolLikeId) {
                    state.signature = detail.data;
                }
            }
        });
        return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    } else if ([chat_completion_sources.CUSTOM, chat_completion_sources.POLLINATIONS, chat_completion_sources.AIMLAPI, chat_completion_sources.MOONSHOT, chat_completion_sources.COMETAPI, chat_completion_sources.ELECTRONHUB, chat_completion_sources.NANOGPT, chat_completion_sources.ZAI, chat_completion_sources.SILICONFLOW, chat_completion_sources.CHUTES, chat_completion_sources.MINIMAX, chat_completion_sources.WORKERS_AI, chat_completion_sources.FIREWORKS, chat_completion_sources.KOBOLDCPP].includes(chat_completion_source)) { // SillyBunny: KoboldCpp streams thinking as reasoning_content.
        if (show_thoughts) {
            state.reasoning +=
                data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content ??
                data.choices?.filter(x => x?.delta?.reasoning)?.[0]?.delta?.reasoning ??
                '';
        }
        return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    } else if (chat_completion_source === chat_completion_sources.MISTRALAI) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.content?.[0]?.thinking)?.[0]?.delta?.content?.[0]?.thinking?.[0]?.text || '');
        }
        const content = data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
        return Array.isArray(content) ? content.map(x => x.text).filter(x => x).join('') : content;
    } else if (chat_completion_source === chat_completion_sources.GEMINI_INTERACTIONS) {
        if (show_thoughts) {
            state.reasoning += (data.choices?.filter(x => x?.delta?.reasoning_content)?.[0]?.delta?.reasoning_content || '');
        }
        return data.choices?.[0]?.delta?.content || '';
    } else {
        return data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
    }
}

/**
 * parseChatCompletionLogprobs converts the response data returned from a chat
 * completions-like source into an array of TokenLogprobs found in the response.
 * @param {Object} data - response data from a chat completions-like source
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseChatCompletionLogprobs(data) {
    if (!data) {
        return null;
    }

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.AIMLAPI:
            return Object.keys(data?.choices?.[0]?.logprobs ?? {}).includes('content')
                ? parseOpenAIChatLogprobs(data.choices[0]?.logprobs)
                : parseOpenAITextLogprobs(data.choices[0]?.logprobs);
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.OPENAI_RESPONSES:
        case chat_completion_sources.AZURE_OPENAI:
        case chat_completion_sources.OPENROUTER:
        case chat_completion_sources.DEEPSEEK:
        case chat_completion_sources.XAI:
        case chat_completion_sources.CUSTOM:
        case chat_completion_sources.CHUTES:
            if (!data.choices?.length) {
                return null;
            }
            // OpenAI Text Completion API is treated as a chat completion source
            // by SillyTavern, hence its presence in this function.
            return textCompletionModels.includes(getChatCompletionModel())
                ? parseOpenAITextLogprobs(data.choices[0]?.logprobs)
                : parseOpenAIChatLogprobs(data.choices[0]?.logprobs);
        default:
        // implement other chat completion sources here
    }
    return null;
}

/**
 * parseOpenAIChatLogprobs receives a `logprobs` response from OpenAI's chat
 * completion API and converts into the structure used by the Token Probabilities
 * view.
 * @param {{content: { token: string, logprob: number, top_logprobs: { token: string, logprob: number }[] }[]}} logprobs
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseOpenAIChatLogprobs(logprobs) {
    const { content } = logprobs ?? {};

    if (!Array.isArray(content)) {
        return null;
    }

    /** @type {(x: { token: string, logprob: number }) => [string, number]} */
    const toTuple = (x) => [x.token, x.logprob];

    return content.map(({ token, logprob, top_logprobs = [] }) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        const chosenTopToken = top_logprobs.some((top) => token === top.token);
        /** @type {import('./logprobs.js').Candidate[]} */
        const topLogprobs = chosenTopToken
            ? top_logprobs.map(toTuple)
            : [...top_logprobs.map(toTuple), [token, logprob]];
        return { token, topLogprobs };
    });
}

/**
 * parseOpenAITextLogprobs receives a `logprobs` response from OpenAI's text
 * completion API and converts into the structure used by the Token Probabilities
 * view.
 * @param {{tokens: string[], token_logprobs: number[], top_logprobs: { token: string, logprob: number }[][]}} logprobs
 * @returns {import('./logprobs.js').TokenLogprobs[] | null} converted logprobs
 */
function parseOpenAITextLogprobs(logprobs) {
    const { tokens, token_logprobs, top_logprobs } = logprobs ?? {};

    if (!Array.isArray(tokens)) {
        return null;
    }

    return tokens.map((token, i) => {
        // Add the chosen token to top_logprobs if it's not already there, then
        // convert to a list of [token, logprob] pairs
        /** @type {any[]} */
        const topLogprobs = top_logprobs[i] ? Object.entries(top_logprobs[i]) : [];
        const chosenTopToken = topLogprobs.some(([topToken]) => token === topToken);
        if (!chosenTopToken) {
            topLogprobs.push([token, token_logprobs[i]]);
        }
        return { token, topLogprobs };
    });
}

async function calculateLogitBias() {
    const body = JSON.stringify(oai_settings.bias_presets[oai_settings.bias_preset_selected]);
    let result = {};

    try {
        const reply = await fetch(`/api/backends/chat-completions/bias?model=${getTokenizerModel()}`, {
            method: 'POST',
            headers: getRequestHeaders(),
            body,
        });

        result = await reply.json();
    } catch (err) {
        result = {};
        console.error(err);
    }
    return result;
}

class TokenHandler {
    /**
     * @param {(messages: object[] | object, full?: boolean) => Promise<number>} countTokenAsyncFn Function to count tokens
     */
    constructor(countTokenAsyncFn) {
        this.countTokenAsyncFn = countTokenAsyncFn;
        this.counts = {
            'start_chat': 0,
            'prompt': 0,
            'bias': 0,
            'nudge': 0,
            'jailbreak': 0,
            'impersonate': 0,
            'examples': 0,
            'conversation': 0,
        };
    }

    getCounts() {
        return this.counts;
    }

    resetCounts() {
        Object.keys(this.counts).forEach((key) => this.counts[key] = 0);
    }

    setCounts(counts) {
        this.counts = counts;
    }

    uncount(value, type) {
        this.counts[type] -= value;
    }

    /**
     * Count tokens for a message or messages.
     * @param {object|any[]} messages Messages to count tokens for
     * @param {boolean} [full] Count full tokens
     * @param {string} [type] Identifier for the token count
     * @returns {Promise<number>} The token count
     */
    async countAsync(messages, full, type) {
        const token_count = await this.countTokenAsyncFn(messages, full);
        this.counts[type] += token_count;

        return token_count;
    }

    async countUntrackedAsync(messages, full) {
        return this.countTokenAsyncFn(messages, full);
    }

    getTokensForIdentifier(identifier) {
        return this.counts[identifier] ?? 0;
    }

    getTotal() {
        return Object.values(this.counts).reduce((a, b) => a + (isNaN(b) ? 0 : b), 0);
    }

    log() {
        console.table({ ...this.counts, 'total': this.getTotal() });
    }
}


const tokenHandler = new TokenHandler(countTokensOpenAIAsync);

// Thrown by ChatCompletion when a requested prompt couldn't be found.
class IdentifierNotFoundError extends Error {
    constructor(identifier) {
        super(`Identifier ${identifier} not found.`);
        this.name = 'IdentifierNotFoundError';
    }
}

// Thrown by ChatCompletion when the token budget is unexpectedly exceeded
class TokenBudgetExceededError extends Error {
    constructor(identifier = '') {
        super(`Token budged exceeded. Message: ${identifier}`);
        this.name = 'TokenBudgetExceeded';
    }
}

// Thrown when a character name is invalid
class InvalidCharacterNameError extends Error {
    constructor(identifier = '') {
        super(`Invalid character name. Message: ${identifier}`);
        this.name = 'InvalidCharacterName';
    }
}

// SillyBunny: bounded 32-entry LRU cache for inlined multimodal images keyed by (url, compressMode, quality), also capped by byte budget so uncompressed data URLs cannot pin unbounded memory.
const MULTIMODAL_IMAGE_CACHE_MAX = 32;
const MULTIMODAL_IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
/** @type {Map<string, { value: { dataUrl: string, width: number, height: number, tokens: number }, bytes: number }>} */
const multimodalImageCache = new Map();
let multimodalImageCacheBytes = 0;

function estimateMultimodalImageCacheBytes(key, value) {
    const keyLength = typeof key === 'string' ? key.length : 0;
    const dataUrlLength = typeof value?.dataUrl === 'string' ? value.dataUrl.length : 0;
    return (keyLength + dataUrlLength) * 2;
}

const COMPRESS_IMAGE_SOURCES = [
    chat_completion_sources.OPENROUTER,
    chat_completion_sources.MAKERSUITE,
    chat_completion_sources.MISTRALAI,
    chat_completion_sources.VERTEXAI,
];

function getMultimodalImageCompressMode(source = oai_settings.chat_completion_source) {
    return COMPRESS_IMAGE_SOURCES.includes(source) ? 'compress' : 'passthrough';
}

function getMultimodalImageCacheKey(image, compressMode, quality) {
    const raw = String(image ?? '');
    if (raw.length <= 256) {
        return `${compressMode}|${quality}|${raw}`;
    }
    return `${compressMode}|${quality}|len:${raw.length}|h:${getStringHash(raw)}|${raw.slice(0, 64)}|${raw.slice(-32)}`;
}

function getCachedMultimodalImage(key) {
    const entry = multimodalImageCache.get(key);
    if (!entry) {
        return null;
    }
    multimodalImageCache.delete(key);
    multimodalImageCache.set(key, entry);
    return entry.value;
}

function setCachedMultimodalImage(key, value) {
    const existing = multimodalImageCache.get(key);
    if (existing) {
        multimodalImageCacheBytes = Math.max(0, multimodalImageCacheBytes - existing.bytes);
        multimodalImageCache.delete(key);
    }
    const entryBytes = estimateMultimodalImageCacheBytes(key, value);
    if (entryBytes > MULTIMODAL_IMAGE_CACHE_MAX_BYTES) {
        return;
    }
    while (
        multimodalImageCache.size > 0
        && (
            multimodalImageCache.size >= MULTIMODAL_IMAGE_CACHE_MAX
            || multimodalImageCacheBytes + entryBytes > MULTIMODAL_IMAGE_CACHE_MAX_BYTES
        )
    ) {
        const oldestKey = multimodalImageCache.keys().next().value;
        const oldest = multimodalImageCache.get(oldestKey);
        multimodalImageCache.delete(oldestKey);
        if (oldest) {
            multimodalImageCacheBytes = Math.max(0, multimodalImageCacheBytes - oldest.bytes);
        }
    }
    multimodalImageCache.set(key, { value, bytes: entryBytes });
    multimodalImageCacheBytes += entryBytes;
}

/**
 * Clears the multimodal attachment LRU cache.
 */
export function clearMultimodalImageCache() {
    multimodalImageCache.clear();
    multimodalImageCacheBytes = 0;
}

/**
 * Returns the current number of entries in the multimodal attachment LRU cache.
 * @returns {number}
 */
export function getMultimodalImageCacheSize() {
    return multimodalImageCache.size;
}

/**
 * SillyBunny: returns the estimated UTF-16 byte size of the multimodal attachment LRU cache.
 * @returns {number}
 */
export function getMultimodalImageCacheBytes() {
    return multimodalImageCacheBytes;
}

/**
 * Computes OpenAI vision token cost from image dimensions and quality mode.
 * @param {number} width
 * @param {number} height
 * @param {string} quality
 * @returns {number}
 */
function calculateImageTokensFromDimensions(width, height, quality) {
    if (quality === 'low') {
        return Message.tokensPerImage;
    }
    if (quality === 'auto' && width <= 512 && height <= 512) {
        return Message.tokensPerImage;
    }
    const scale = 2048 / Math.min(width, height);
    const scaledWidth = Math.round(width * scale);
    const scaledHeight = Math.round(height * scale);
    const finalScale = 768 / Math.min(scaledWidth, scaledHeight);
    const finalWidth = Math.round(scaledWidth * finalScale);
    const finalHeight = Math.round(scaledHeight * finalScale);
    const squares = Math.ceil(finalWidth / 512) * Math.ceil(finalHeight / 512);
    return squares * 170 + 85;
}

/**
 * SillyBunny: resolves, compresses, and token-costs an image attachment using the entry- and byte-bounded LRU cache.
 * @param {string} image Image URL or Data URL.
 * @param {object} [options]
 * @param {string} [options.compressMode]
 * @param {string} [options.quality]
 * @param {(url: string) => Promise<string>} [options.fetchDataUrl]
 * @param {(dataUrl: string) => Promise<string>} [options.compressImage]
 * @param {(dataUrl: string) => Promise<{ width: number, height: number }>} [options.getImageSize]
 * @returns {Promise<{ dataUrl: string, width: number, height: number, tokens: number } | null>}
 */
export async function prepareMultimodalImage(image, {
    compressMode = getMultimodalImageCompressMode(),
    quality = oai_settings.inline_image_quality || default_settings.inline_image_quality,
    fetchDataUrl = null,
    compressImage = null,
    getImageSize = getImageSizeFromDataURL,
} = {}) {
    const cacheKey = getMultimodalImageCacheKey(image, compressMode, quality);
    const cached = getCachedMultimodalImage(cacheKey);
    if (cached) {
        return cached;
    }

    let resolvedImage = image;
    if (!isDataURL(resolvedImage)) {
        try {
            if (typeof fetchDataUrl === 'function') {
                resolvedImage = await fetchDataUrl(resolvedImage);
            } else {
                const response = await fetch(resolvedImage, { method: 'GET', cache: 'force-cache' });
                if (!response.ok) throw new Error('Failed to fetch image');
                const blob = await response.blob();
                resolvedImage = await getBase64Async(blob);
            }
        } catch (error) {
            console.error('Image adding skipped', error);
            return null;
        }
    }

    if (typeof compressImage === 'function') {
        resolvedImage = await compressImage(resolvedImage);
    } else {
        resolvedImage = await Message.prototype.compressImage.call(null, resolvedImage);
    }

    let width = 0;
    let height = 0;
    let tokens = Message.tokensPerImage;
    if (quality !== 'low') {
        try {
            const size = await getImageSize(resolvedImage);
            width = Number(size?.width) || 0;
            height = Number(size?.height) || 0;
            tokens = width > 0 && height > 0
                ? calculateImageTokensFromDimensions(width, height, quality)
                : Message.tokensPerImage;
        } catch (error) {
            tokens = Message.tokensPerImage;
            console.error('Failed to get image token cost', error);
        }
    }

    const prepared = { dataUrl: resolvedImage, width, height, tokens };
    setCachedMultimodalImage(cacheKey, prepared);
    return prepared;
}

/**
 * Prepares a single media attachment without mutating the target Message so lists can run via Promise.all.
 * @param {any} media
 * @param {{ imageInlining: boolean, videoInlining: boolean, audioInlining: boolean }} flags
 * @returns {Promise<{ contentBlock: object, tokens: number } | null>}
 */
async function prepareInlineMediaAttachment(media, { imageInlining, videoInlining, audioInlining }) {
    if (!media || !media.url) {
        return null;
    }
    if (!media.type) {
        media.type = MEDIA_TYPE.IMAGE;
    }
    const quality = oai_settings.inline_image_quality || default_settings.inline_image_quality;

    if (imageInlining && media.type === MEDIA_TYPE.IMAGE) {
        const prepared = await prepareMultimodalImage(media.url, { quality });
        if (!prepared) {
            return null;
        }
        return {
            contentBlock: { type: 'image_url', image_url: { url: prepared.dataUrl, detail: quality } },
            tokens: prepared.tokens,
        };
    }

    if (videoInlining && media.type === MEDIA_TYPE.VIDEO) {
        let video = media.url;
        if (!isDataURL(video)) {
            try {
                const response = await fetch(video, { method: 'GET', cache: 'force-cache' });
                if (!response.ok) throw new Error('Failed to fetch video');
                const blob = await response.blob();
                video = await getBase64Async(blob);
            } catch (error) {
                console.error('Video adding skipped', error);
                return null;
            }
        }
        let tokens = 263 * 40;
        try {
            const duration = await getVideoDurationFromDataURL(video);
            tokens = 263 * Math.ceil(duration);
        } catch (error) {
            console.error('Failed to get video token cost', error);
        }
        return {
            contentBlock: { type: 'video_url', video_url: { url: video, detail: quality } },
            tokens,
        };
    }

    if (audioInlining && media.type === MEDIA_TYPE.AUDIO) {
        let audio = media.url;
        if (!isDataURL(audio)) {
            try {
                const response = await fetch(audio, { method: 'GET', cache: 'force-cache' });
                if (!response.ok) throw new Error('Failed to fetch audio');
                const blob = await response.blob();
                audio = await getBase64Async(blob);
            } catch (error) {
                console.error('Audio adding skipped', error);
                return null;
            }
        }
        let tokens = 32 * 300;
        try {
            const duration = await getAudioDurationFromDataURL(audio);
            tokens = 32 * Math.ceil(duration);
        } catch (error) {
            console.error('Failed to get audio token cost', error);
        }
        return {
            contentBlock: { type: 'audio_url', audio_url: { url: audio } },
            tokens,
        };
    }

    return null;
}

/**
 * Used for creating, managing, and interacting with a specific message object.
 */
class Message {
    static tokensPerImage = 85;

    /** @type {number} */
    tokens;
    /** @type {string} */
    identifier;
    /** @type {string} */
    role;
    /** @type {string|any[]} */
    content;
    /** @type {string} */
    name;
    /** @type {string} */
    displayName;
    /** @type {object} */
    tool_call = null;
    /** @type {string?} */
    signature = null;
    /** @type {string?} */
    reasoning = null;
    /** @type {object[]|null} */
    agentContributions = null;

    /**
     * @constructor
     * @param {string} role - The role of the entity creating the message.
     * @param {string} content - The actual content of the message.
     * @param {string} identifier - A unique identifier for the message.
     * @private Don't use this constructor directly. Use createAsync instead.
     */
    constructor(role, content, identifier) {
        this.identifier = identifier;
        this.role = role;
        this.content = content;

        if (!this.role) {
            console.log(`Message role not set, defaulting to 'system' for identifier '${this.identifier}'`);
            this.role = 'system';
        }

        this.tokens = 0;
    }

    /**
     * Create a new Message instance.
     * @param {string} role
     * @param {string} content
     * @param {string} identifier
     * @param {string} [name]
     * @returns {Promise<Message>} Message instance
     */
    static async createAsync(role, content, identifier, name = undefined) {
        const message = new Message(role, content, identifier);

        // SillyBunny: accept optional name upfront so callers count named messages once instead of recounting in setName.
        if (name !== undefined) {
            message.name = name;
            message.tokens = await tokenHandler.countAsync({ role: message.role, content: message.content, name: message.name });
        } else if (typeof message.content === 'string' && message.content.length > 0) {
            message.tokens = await tokenHandler.countAsync({ role: message.role, content: message.content });
        }

        return message;
    }

    /**
     * Reconstruct the message from a tool invocation.
     * @param {import('./tool-calling.js').ToolInvocation[]} invocations - The tool invocations to reconstruct the message from.
     * @param {boolean} includeSignature Whether to include the signature in the tool calls.
     * @param {boolean} includeReasoning Whether to include plaintext reasoning fallback.
     * @returns {Promise<void>}
     */
    async setToolCalls(invocations, includeSignature, includeReasoning = false) {
        this.tool_calls = invocations.map(i => ({
            id: i.id,
            type: 'function',
            function: {
                arguments: i.parameters,
                name: i.name,
            },
            ...(includeSignature && i.signature ? { signature: i.signature } : {}),
        }));
        const fallbackReasoning = invocations.find(i => typeof i.reasoning === 'string' && i.reasoning.length > 0)?.reasoning || null;
        this.reasoning = includeReasoning ? fallbackReasoning : null;
        this.tokens = await tokenHandler.countAsync({
            role: this.role,
            tool_calls: JSON.stringify(this.tool_calls),
            ...(this.reasoning ? { reasoning: this.reasoning } : {}),
        });
    }

    /**
     * Add a name to the message.
     * @param {string} name Name to set for the message.
     * @returns {Promise<void>}
     */
    async setName(name) {
        this.name = name;
        this.tokens = await tokenHandler.countAsync({ role: this.role, content: this.content, name: this.name });
    }

    /**
     * Ensures the content is an array. If it's a string, converts it to an array with a single text object.
     * @returns {any[]} Content as an array
     */
    ensureContentIsArray() {
        const textContent = this.content;
        if (!Array.isArray(this.content)) {
            this.content = [];
            if (typeof textContent === 'string') {
                this.content.push({ type: 'text', text: textContent });
            }
        }
        return this.content;
    }

    /**
     * Adds an image to the message.
     * @param {string} image Image URL or Data URL.
     * @returns {Promise<void>}
     */
    async addImage(image) {
        this.content = this.ensureContentIsArray();
        const quality = oai_settings.inline_image_quality || default_settings.inline_image_quality;
        // SillyBunny: reuse compressed dataUrl and vision token cost from bounded multimodal LRU across turns.
        const prepared = await prepareMultimodalImage(image, {
            quality,
            compressImage: img => this.compressImage(img),
        });
        if (!prepared) {
            return;
        }

        this.content.push({ type: 'image_url', image_url: { 'url': prepared.dataUrl, 'detail': quality } });
        this.tokens += prepared.tokens;
    }

    /**
     * Adds a video to the message.
     * @param {string} video Video URL or Data URL.
     * @returns {Promise<void>}
     */
    async addVideo(video) {
        this.content = this.ensureContentIsArray();
        const isDataUrl = isDataURL(video);
        if (!isDataUrl) {
            try {
                const response = await fetch(video, { method: 'GET', cache: 'force-cache' });
                if (!response.ok) throw new Error('Failed to fetch video');
                const blob = await response.blob();
                video = await getBase64Async(blob);
            } catch (error) {
                console.error('Video adding skipped', error);
                return;
            }
        }

        // Note: No compression for videos (unlike images)
        const quality = oai_settings.inline_image_quality || default_settings.inline_image_quality;
        this.content.push({ type: 'video_url', video_url: { 'url': video, 'detail': quality } });

        try {
            // Using Gemini calculation (263 tokens per second)
            const duration = await getVideoDurationFromDataURL(video);
            this.tokens += 263 * Math.ceil(duration);
        } catch (error) {
            // Convservative estimate for video token cost without knowing duration
            this.tokens += 263 * 40; // ~40 second video (60 seconds max)
            console.error('Failed to get video token cost', error);
        }
    }

    /**
     * Adds a audio to the message.
     * @param {string} audio Audio URL or Data URL.
     * @returns {Promise<void>}
     */
    async addAudio(audio) {
        this.content = this.ensureContentIsArray();
        const isDataUrl = isDataURL(audio);
        if (!isDataUrl) {
            try {
                const response = await fetch(audio, { method: 'GET', cache: 'force-cache' });
                if (!response.ok) throw new Error('Failed to fetch audio');
                const blob = await response.blob();
                audio = await getBase64Async(blob);
            } catch (error) {
                console.error('Audio adding skipped', error);
                return;
            }
        }

        this.content.push({ type: 'audio_url', audio_url: { 'url': audio } });

        try {
            // Using Gemini calculation (32 tokens per second)
            const duration = await getAudioDurationFromDataURL(audio);
            this.tokens += 32 * Math.ceil(duration);
        } catch (error) {
            // Estimate for audio token cost without knowing duration
            const tokens = 32 * 300; // ~5 minute audio
            this.tokens += tokens;
            console.error('Failed to get audio token cost', error);
        }
    }

    /**
     * Compress an image if it exceeds the size threshold for the current chat completion source.
     * @param {string} image Data URL of the image.
     * @returns {Promise<string>} Compressed image as a Data URL.
     */
    async compressImage(image) {
        const compressImageSources = [
            chat_completion_sources.OPENROUTER,
            chat_completion_sources.MAKERSUITE,
            chat_completion_sources.MISTRALAI,
            chat_completion_sources.VERTEXAI,
        ];
        const sizeThreshold = 2 * 1024 * 1024;
        const dataSize = image.length * 0.75;
        const safeMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
        const mimeType = image?.split(';')?.[0]?.split(':')?.[1];
        if (compressImageSources.includes(oai_settings.chat_completion_source) && dataSize > sizeThreshold) {
            const maxSide = 2048;
            image = await createThumbnail(image, maxSide, maxSide);
        } else if (!safeMimeTypes.includes(mimeType)) {
            image = await createThumbnail(image, null, null);
        }
        return image;
    }

    /**
     * Get the token cost of an image.
     * @param {string} dataUrl Data URL of the image.
     * @param {string} quality String representing the quality of the image. Can be 'low', 'auto', or 'high'.
     * @returns {Promise<number>} The token cost of the image.
     */
    async getImageTokenCost(dataUrl, quality) {
        if (quality === 'low') {
            return Message.tokensPerImage;
        }

        const size = await getImageSizeFromDataURL(dataUrl);

        // If the image is small enough, we can use the low quality token cost
        if (quality === 'auto' && size.width <= 512 && size.height <= 512) {
            return Message.tokensPerImage;
        }

        /*
        * Images are first scaled to fit within a 2048 x 2048 square, maintaining their aspect ratio.
        * Then, they are scaled such that the shortest side of the image is 768px long.
        * Finally, we count how many 512px squares the image consists of.
        * Each of those squares costs 170 tokens. Another 85 tokens are always added to the final total.
        * https://platform.openai.com/docs/guides/vision/calculating-costs
        */

        const scale = 2048 / Math.min(size.width, size.height);
        const scaledWidth = Math.round(size.width * scale);
        const scaledHeight = Math.round(size.height * scale);

        const finalScale = 768 / Math.min(scaledWidth, scaledHeight);
        const finalWidth = Math.round(scaledWidth * finalScale);
        const finalHeight = Math.round(scaledHeight * finalScale);

        const squares = Math.ceil(finalWidth / 512) * Math.ceil(finalHeight / 512);
        const tokens = squares * 170 + 85;
        return tokens;
    }

    /**
     * Create a new Message instance from a prompt asynchronously.
     * @static
     * @param {Object} prompt - The prompt object.
     * @param {string} [name] - Optional completion name to include in the initial token count.
     * @returns {Promise<Message>} A new instance of Message.
     */
    static async fromPromptAsync(prompt, name = undefined) {
        const message = await Message.createAsync(prompt.role, prompt.content, prompt.identifier, name);
        const promptName = typeof prompt.name === 'string' ? prompt.name.trim() : '';
        if (prompt.extension && promptName) {
            message.displayName = promptName;
        }
        return message;
    }

    /**
     * Returns the number of tokens in the message.
     * @returns {number} Number of tokens in the message.
     */
    getTokens() { return this.tokens; }
}

/**
 * Used for creating, managing, and interacting with a collection of Message instances.
 *
 * @class MessageCollection
 */
class MessageCollection {
    collection = [];
    identifier;

    /**
     * @constructor
     * @param {string} identifier - A unique identifier for the MessageCollection.
     * @param {...Object} items - An array of Message or MessageCollection instances to be added to the collection.
     */
    constructor(identifier, ...items) {
        for (let item of items) {
            if (!(item instanceof Message || item instanceof MessageCollection)) {
                throw new Error('Only Message and MessageCollection instances can be added to MessageCollection');
            }
        }

        this.collection.push(...items);
        this.identifier = identifier;
    }

    /**
     * Get chat in the format of {role, name, content, tool_calls}.
     * @returns {Array} Array of objects with role, name, and content properties.
     */
    getChat() {
        return this.collection.reduce((acc, message) => {
            if (message.content || message.tool_calls) {
                acc.push({
                    role: message.role,
                    content: message.content,
                    ...(message.name && { name: message.name }),
                    ...(message.tool_calls && { tool_calls: message.tool_calls }),
                    ...(message.role === 'tool' && { tool_call_id: message.identifier }),
                    ...(message.signature && { signature: message.signature }),
                    ...(message.reasoning && { reasoning: message.reasoning }),
                });
            }
            return acc;
        }, []);
    }

    /**
     * Method to get the collection of messages.
     * @returns {Array} The collection of Message instances.
     */
    getCollection() {
        return this.collection;
    }

    /**
     * Add a new item to the collection.
     * @param {Object} item - The Message or MessageCollection instance to be added.
     */
    add(item) {
        this.collection.push(item);
    }

    /**
     * Get an item from the collection by its identifier.
     * @param {string} identifier - The identifier of the item to be found.
     * @returns {Object} The found item, or undefined if no item was found.
     */
    getItemByIdentifier(identifier) {
        return this.collection.find(item => item?.identifier === identifier);
    }

    /**
     * Check if an item with the given identifier exists in the collection.
     * @param {string} identifier - The identifier to check.
     * @returns {boolean} True if an item with the given identifier exists, false otherwise.
     */
    hasItemWithIdentifier(identifier) {
        return this.collection.some(message => message.identifier === identifier);
    }

    /**
     * Get the total number of tokens in the collection.
     * @returns {number} The total number of tokens.
     */
    getTokens() {
        return this.collection.reduce((tokens, message) => tokens + message.getTokens(), 0);
    }

    /**
     * Combines message collections into a single collection.
     * @returns {Message[]} The collection of messages flattened into a single array.
     */
    flatten() {
        return this.collection.reduce((acc, message) => {
            if (message instanceof MessageCollection) {
                acc.push(...message.flatten());
            } else {
                acc.push(message);
            }
            return acc;
        }, []);
    }
}

/**
 * OpenAI API chat completion representation
 * const map = [{identifier: 'example', message: {role: 'system', content: 'exampleContent'}}, ...];
 *
 * This class creates a chat context that can be sent to Open AI's api
 * Includes message management and token budgeting.
 *
 * @see https://platform.openai.com/docs/guides/gpt/chat-completions-api
 *
 */
export class ChatCompletion {
    /**
     * Combines consecutive system messages into one if they have no name attached.
     * @returns {Promise<void>}
     */
    async squashSystemMessages() {
        const excludeList = ['newMainChat', 'newChat', 'groupNudge'];
        this.messages.collection = this.messages.flatten();

        // SillyBunny: concatenate consecutive system runs first and count merged runs once in parallel
        // instead of O(S^2) serial prefix counts, preserving upstream squashing boundaries verbatim.
        const shouldSquash = (message) => {
            return !excludeList.includes(message.identifier) && message.role === 'system' && !message.name;
        };

        let lastMessage = null;
        let lastParts = null;
        const squashedMessages = [];
        const mergedRuns = [];

        const flushRun = () => {
            if (lastMessage && lastParts && lastParts.length > 1) {
                lastMessage.content = lastParts.join('\n');
                mergedRuns.push(lastMessage);
            }
            lastParts = null;
        };

        for (const message of this.messages.collection) {
            // Force exclude empty messages
            if (message.role === 'system' && !message.content) {
                continue;
            }

            if (shouldSquash(message)) {
                if (lastMessage && shouldSquash(lastMessage)) {
                    if (!lastParts) {
                        lastParts = [lastMessage.content];
                    }
                    lastParts.push(message.content);
                } else {
                    flushRun();
                    squashedMessages.push(message);
                    lastMessage = message;
                }
            } else {
                flushRun();
                squashedMessages.push(message);
                lastMessage = message;
            }
        }
        flushRun();

        if (mergedRuns.length > 0) {
            await Promise.all(mergedRuns.map(async (message) => {
                message.tokens = await tokenHandler.countAsync({ role: message.role, content: message.content });
            }));
        }

        this.messages.collection = squashedMessages;
    }

    /**
     * Initializes a new instance of ChatCompletion.
     * Sets up the initial token budget and a new message collection.
     */
    constructor() {
        this.tokenBudget = 0;
        this.messages = new MessageCollection('root');
        this.runtimeAgentMessages = null;
        this.loggingEnabled = false;
        this.overriddenPrompts = [];
    }

    /**
     * Retrieves all messages.
     *
     * @returns {MessageCollection} The MessageCollection instance holding all messages.
     */
    getMessages() {
        return this.messages;
    }

    getRuntimeAgentMessages() {
        return this.runtimeAgentMessages;
    }

    /**
     * Collects the detached In-Chat Agent inspection records into `runtimeAgentMessages`, which is set before the first
     * await, so a caller that does not wait for the returned promise still has the records. The promise settles when
     * every record has its token count.
     * @returns {Promise<MessageCollection|null>} The collection, or null when the records could not be collected.
     */
    async buildRuntimeAgentMessages() {
        this.runtimeAgentMessages = null;
        const runtimeMessages = new MessageCollection(RUNTIME_AGENTS_IDENTIFIER);

        try {
            // SillyBunny: count detached In-Chat Agent inspection records concurrently in one batch,
            // deduplicating identical {role, content} payloads and using countUntrackedAsync to avoid tokenHandler.counts.undefined pollution.
            const countMessageTokens = typeof tokenHandler.countUntrackedAsync === 'function'
                ? message => tokenHandler.countUntrackedAsync(message)
                : message => tokenHandler.countAsync(message);
            const builtMessages = collectInChatAgentInspectionRecords(this.messages.flatten()).map((record) => {
                const message = new Message(record.role, record.content, record.identifier);
                message.displayName = record.name;
                message.kind = record.kind;
                runtimeMessages.add(message);
                return message;
            });
            this.runtimeAgentMessages = runtimeMessages;
            const pendingCounts = new Map();
            await Promise.all(builtMessages.map(async (message) => {
                const contentKey = typeof message.content === 'string' ? `s:${message.content}` : `j:${JSON.stringify(message.content)}`;
                const key = `${message.role}\0${contentKey}`;
                let countPromise = pendingCounts.get(key);
                if (!countPromise) {
                    countPromise = countMessageTokens({ role: message.role, content: message.content });
                    pendingCounts.set(key, countPromise);
                }
                message.tokens = await countPromise;
            }));
        } catch (error) {
            console.warn('[PromptManager] Failed to count detached In-Chat Agent inspection tokens:', error);
        }

        return this.runtimeAgentMessages;
    }

    /**
     * Calculates and sets the token budget based on context and response.
     *
     * @param {number} context - Number of tokens in the context.
     * @param {number} response - Number of tokens in the response.
     */
    setTokenBudget(context, response) {
        this.log(`Prompt tokens: ${context}`);
        this.log(`Completion tokens: ${response}`);

        this.tokenBudget = context - response;

        this.log(`Token budget: ${this.tokenBudget}`);
    }

    /**
     * Adds a message or message collection to the collection.
     *
     * @param {Message|MessageCollection} collection - The message or message collection to add.
     * @param {number|null} position - The position at which to add the collection.
     * @returns {ChatCompletion} The current instance for chaining.
     */
    add(collection, position = null) {
        this.validateMessageCollection(collection);
        this.checkTokenBudget(collection, collection.identifier);

        if (null !== position && -1 !== position) {
            this.messages.collection[position] = collection;
        } else {
            this.messages.collection.push(collection);
        }

        this.decreaseTokenBudgetBy(collection.getTokens());

        this.log(`Added ${collection.identifier}. Remaining tokens: ${this.tokenBudget}`);

        return this;
    }

    /**
     * Inserts a message at the start of the specified collection.
     *
     * @param {Message} message - The message to insert.
     * @param {string} identifier - The identifier of the collection where to insert the message.
     */
    insertAtStart(message, identifier) {
        this.insert(message, identifier, 'start');
    }

    /**
     * Inserts a message at the end of the specified collection.
     *
     * @param {Message} message - The message to insert.
     * @param {string} identifier - The identifier of the collection where to insert the message.
     */
    insertAtEnd(message, identifier) {
        this.insert(message, identifier, 'end');
    }

    /**
     * Inserts a message at the specified position in the specified collection.
     *
     * @param {Message} message - The message to insert.
     * @param {string} identifier - The identifier of the collection where to insert the message.
     * @param {string|number} position - The position at which to insert the message ('start' or 'end').
     */
    insert(message, identifier, position = 'end') {
        this.validateMessage(message);
        this.checkTokenBudget(message, message.identifier);

        const index = this.findMessageIndex(identifier);
        if (message.content || message.tool_calls) {
            if ('start' === position) this.messages.collection[index].collection.unshift(message);
            else if ('end' === position) this.messages.collection[index].collection.push(message);
            else if (typeof position === 'number') this.messages.collection[index].collection.splice(position, 0, message);

            this.decreaseTokenBudgetBy(message.getTokens());

            this.log(`Inserted ${message.identifier} into ${identifier}. Remaining tokens: ${this.tokenBudget}`);
        }
    }

    /**
     * Remove the last item of the collection
     *
     * @param identifier
     */
    removeLastFrom(identifier) {
        const index = this.findMessageIndex(identifier);
        const message = this.messages.collection[index].collection.pop();

        if (!message) {
            this.log(`No message to remove from ${identifier}`);
            return;
        }

        this.increaseTokenBudgetBy(message.getTokens());

        this.log(`Removed ${message.identifier} from ${identifier}. Remaining tokens: ${this.tokenBudget}`);
    }

    /**
     * Checks if the token budget can afford the tokens of the specified message.
     *
     * @param {Message|MessageCollection} message - The message to check for affordability.
     * @returns {boolean} True if the budget can afford the message, false otherwise.
     */
    canAfford(message) {
        return 0 <= this.tokenBudget - message.getTokens();
    }

    /**
     * Checks if the token budget can afford the tokens of all the specified messages.
     * @param {Message[]} messages - The messages to check for affordability.
     * @returns {boolean} True if the budget can afford all the messages, false otherwise.
     */
    canAffordAll(messages) {
        return 0 <= this.tokenBudget - messages.reduce((total, message) => total + message.getTokens(), 0);
    }

    /**
     * Checks if a message with the specified identifier exists in the collection.
     *
     * @param {string} identifier - The identifier to check for existence.
     * @returns {boolean} True if a message with the specified identifier exists, false otherwise.
     */
    has(identifier) {
        return this.messages.hasItemWithIdentifier(identifier);
    }

    /**
     * Retrieves the total number of tokens in the collection.
     *
     * @returns {number} The total number of tokens.
     */
    getTotalTokenCount() {
        return this.messages.getTokens();
    }

    /**
     * Retrieves the chat as a flattened array of messages.
     *
     * @returns {Array} The chat messages.
     */
    getChat() {
        const chat = [];
        for (let item of this.messages.collection) {
            if (item instanceof MessageCollection) {
                chat.push(...item.getChat());
            } else if (item instanceof Message && (item.content || item.tool_calls)) {
                const message = {
                    role: item.role,
                    content: item.content,
                    ...(item.name ? { name: item.name } : {}),
                    ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
                    ...(item.role === 'tool' ? { tool_call_id: item.identifier } : {}),
                    ...(item.signature ? { signature: item.signature } : {}),
                    ...(item.reasoning ? { reasoning: item.reasoning } : {}),
                };
                chat.push(message);
            } else {
                this.log(`Skipping invalid or empty message in collection: ${JSON.stringify(item)}`);
            }
        }
        return chat;
    }

    /**
     * Logs an output message to the console if logging is enabled.
     *
     * @param {string} output - The output message to log.
     */
    log(output) {
        if (this.loggingEnabled) console.log('[ChatCompletion] ' + output);
    }

    /**
     * Enables logging of output messages to the console.
     */
    enableLogging() {
        this.loggingEnabled = true;
    }

    /**
     * Disables logging of output messages to the console.
     */
    disableLogging() {
        this.loggingEnabled = false;
    }

    /**
     * Validates if the given argument is an instance of MessageCollection.
     * Throws an error if the validation fails.
     *
     * @param {MessageCollection|Message} collection - The collection to validate.
     */
    validateMessageCollection(collection) {
        if (!(collection instanceof MessageCollection)) {
            console.log(JSON.stringify(collection));
            throw new Error('Argument must be an instance of MessageCollection');
        }
    }

    /**
     * Validates if the given argument is an instance of Message.
     * Throws an error if the validation fails.
     *
     * @param {Message} message - The message to validate.
     */
    validateMessage(message) {
        if (!(message instanceof Message)) {
            console.log(JSON.stringify(message));
            throw new Error('Argument must be an instance of Message');
        }
    }

    /**
     * Checks if the token budget can afford the tokens of the given message.
     * Throws an error if the budget can't afford the message.
     *
     * @param {Message|MessageCollection} message - The message to check.
     * @param {string} identifier - The identifier of the message.
     */
    checkTokenBudget(message, identifier) {
        if (!this.canAfford(message)) {
            throw new TokenBudgetExceededError(identifier);
        }
    }

    /**
     * Reserves the tokens required by the given message from the token budget.
     *
     * @param {Message|MessageCollection|number} message - The message whose tokens to reserve.
     */
    reserveBudget(message) {
        const tokens = typeof message === 'number' ? message : message.getTokens();
        this.decreaseTokenBudgetBy(tokens);
    }

    /**
     * Frees up the tokens used by the given message from the token budget.
     *
     * @param {Message|MessageCollection} message - The message whose tokens to free.
     */
    freeBudget(message) { this.increaseTokenBudgetBy(message.getTokens()); }

    /**
     * Increases the token budget by the given number of tokens.
     * This function should be used sparingly, per design the completion should be able to work with its initial budget.
     *
     * @param {number} tokens - The number of tokens to increase the budget by.
     */
    increaseTokenBudgetBy(tokens) {
        this.tokenBudget += tokens;
    }

    /**
     * Decreases the token budget by the given number of tokens.
     * This function should be used sparingly, per design the completion should be able to work with its initial budget.
     *
     * @param {number} tokens - The number of tokens to decrease the budget by.
     */
    decreaseTokenBudgetBy(tokens) {
        this.tokenBudget -= tokens;
    }

    /**
     * Finds the index of a message in the collection by its identifier.
     * Throws an error if a message with the given identifier is not found.
     *
     * @param {string} identifier - The identifier of the message to find.
     * @returns {number} The index of the message in the collection.
     */
    findMessageIndex(identifier) {
        const index = this.messages.collection.findIndex(item => item?.identifier === identifier);
        if (index < 0) {
            throw new IdentifierNotFoundError(identifier);
        }
        return index;
    }

    /**
     * Sets the list of overridden prompts.
     * @param {string[]} list A list of prompts that were overridden.
     */
    setOverriddenPrompts(list) {
        this.overriddenPrompts = list;
    }

    getOverriddenPrompts() {
        return this.overriddenPrompts ?? [];
    }
}

/**
 * Migrate old Chat Completion settings to new format.
 * @param {ChatCompletionSettings} settings Settings to migrate
 */
function migrateChatCompletionSettings(settings) {
    migrateNanoGptProviderSettings(settings);
    if (Object.hasOwn(settings, 'openai_token_limit_parameter') && !['auto', 'max_tokens', 'max_completion_tokens'].includes(settings.openai_token_limit_parameter)) {
        settings.openai_token_limit_parameter = default_settings.openai_token_limit_parameter;
    }

    // SillyBunny: import shared sort preferences without replacing per-source choices.
    for (const source of ['openrouter', 'electronhub', 'chutes']) {
        if (settings.sort_models !== undefined) settings[`${source}_sort_models`] ??= settings.sort_models;
        if (source !== 'chutes' && settings.group_models !== undefined) settings[`${source}_group_models`] ??= settings.group_models;
    }
    const migrateMap = [
        { oldKey: 'group_nudge_prompt', oldValue: legacy_group_nudge_prompt, newKey: 'group_nudge_prompt', newValue: default_group_nudge_prompt },
        { oldKey: 'names_in_completion', oldValue: true, newKey: 'names_behavior', newValue: character_names_behavior.COMPLETION },
        { oldKey: 'chat_completion_source', oldValue: 'palm', newKey: 'chat_completion_source', newValue: chat_completion_sources.MAKERSUITE },
        { oldKey: 'custom_prompt_post_processing', oldValue: custom_prompt_post_processing_types.CLAUDE, newKey: 'custom_prompt_post_processing', newValue: custom_prompt_post_processing_types.MERGE },
        { oldKey: 'ai21_model', oldValue: /^j2-/, newKey: 'ai21_model', newValue: 'jamba-large' },
        { oldKey: 'google_model', oldValue: 'gemini-3.1-flash-lite-preview', newKey: 'google_model', newValue: 'gemini-3.1-flash-lite' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3.1-flash-lite-preview', newKey: 'vertexai_model', newValue: 'gemini-3.1-flash-lite' },
        { oldKey: 'google_model', oldValue: 'gemini-3.1-flash-image-preview', newKey: 'google_model', newValue: 'gemini-3.1-flash-image' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3.1-flash-image-preview', newKey: 'vertexai_model', newValue: 'gemini-3.1-flash-image' },
        { oldKey: 'google_model', oldValue: 'gemini-3-pro-image-preview', newKey: 'google_model', newValue: 'gemini-3-pro-image' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3-pro-image-preview', newKey: 'vertexai_model', newValue: 'gemini-3-pro-image' },
        // SillyBunny: AI Studio routes requests for these IDs to the newer model, so saved selections move to the model that answers.
        { oldKey: 'google_model', oldValue: 'gemini-3.7-flash', newKey: 'google_model', newValue: 'gemini-3.8-flash' },
        { oldKey: 'google_model', oldValue: 'gemini-3.5-flash', newKey: 'google_model', newValue: 'gemini-3.6-flash' },
        { oldKey: 'image_inlining', oldValue: false, newKey: 'media_inlining', newValue: false },
        { oldKey: 'image_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'video_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'audio_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'claude_use_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'use_makersuite_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'mistralai_model', oldValue: /^(mistral-medium|mistral-small)$/, newKey: 'mistralai_model', newValue: (settings.mistralai_model + '-latest') },
        { oldKey: 'deepseek_model', oldValue: /^deepseek-(chat|reasoner|coder|v4-flash)$/, newKey: 'deepseek_model', newValue: 'deepseek-flash' },
        // SillyBunny: Older presets used auto to leave reasoning effort unset.
        { oldKey: 'reasoning_effort', oldValue: 'auto', newKey: 'reasoning_effort', newValue: reasoning_effort_types.none },
    ];

    for (const migration of migrateMap) {
        if (Object.hasOwn(settings, migration.oldKey)) {
            const shouldMigrate = migration.oldValue instanceof RegExp
                ? migration.oldValue.test(settings[migration.oldKey])
                : settings[migration.oldKey] === migration.oldValue;
            if (shouldMigrate) {
                settings[migration.newKey] = migration.newValue;
            }
            if (migration.oldKey !== migration.newKey) {
                delete settings[migration.oldKey];
            }
        }
    }
}

// SillyBunny: the flex and priority tiers of NanoGPT need the billing eligibility of the model, which its list tells.
export async function getNanoGptServiceTier(settings, modelId) {
    const tier = settings.nanogpt_service_tier;
    if (!tier) return undefined;
    // Explicit API overrides still reach backend validation; only UI tiers need billing eligibility.
    if (!['flex', 'priority'].includes(tier)) return tier;
    let model = nanoGptModelList.find(model => model.id === modelId);
    if (!model) {
        // Background profile requests may run before NanoGPT has ever been connected in the UI.
        const response = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ chat_completion_source: chat_completion_sources.NANOGPT }),
            signal: AbortSignal.timeout(10000),
        });
        const data = response.ok ? await response.json() : null;
        if (!Array.isArray(data?.data)) throw new Error('service_tier');
        nanoGptModelList = data.data;
        model = nanoGptModelList.find(model => model.id === modelId);
    }
    if (!model) throw new Error('service_tier');
    if (!isNanoGptPayg(model, settings)) return undefined;
    if (!getNanoGptServiceTiers(model, settings).includes(tier)) throw new Error('service_tier');
    return tier;
}

function updateNanoGptServiceTierControl() {
    updateServiceTierOptions('#nanogpt_service_tier', getNanoGptServiceTiers(nanoGptModelList.find(model => model.id === oai_settings.nanogpt_model), oai_settings));
}

function updateNanoGptProviderControls() {
    for (const key of ['nanogpt_allowed_providers', 'nanogpt_ignored_providers']) {
        const select = document.getElementById(key);
        const providers = oai_settings[key];
        if (!(select instanceof HTMLSelectElement) || !Array.isArray(providers)) continue;

        for (const provider of providers) {
            if (typeof provider === 'string' && !Array.from(select.options).some(option => option.value === provider)) {
                select.add(new Option(provider, provider));
            }
        }
        $(select).val(providers).trigger('change.select2');
    }
    $('#nanogpt_payg_override').prop('checked', oai_settings.nanogpt_payg_override === true);
    $('#nanogpt_service_tier').val(oai_settings.nanogpt_service_tier);
    updateNanoGptServiceTierControl();
    updateNanoGptProvidersWarning('#nanogpt_allowed_providers');
}

/**
 * Load OpenAI settings from backend data
 * @param {any} data Settings data from backend
 * @param {ChatCompletionSettings} settings Saved settings from backend
 */
function loadOpenAISettings(data, settings) {
    // Private metadata is deliberately absent from settingsToUpdate/preset serialization.
    if (settings.custom_provider_state !== undefined) oai_settings.custom_provider_state = structuredClone(settings.custom_provider_state);
    else delete oai_settings.custom_provider_state;
    openai_setting_names = data.openai_setting_names;
    openai_settings = data.openai_settings;
    openai_settings.forEach(function (item, i) {
        openai_settings[i] = JSON.parse(item);
    });

    $('#settings_preset_openai').empty();
    const settingNames = {};
    openai_setting_names.forEach(function (item, i) {
        settingNames[item] = i;
        const option = document.createElement('option');
        option.value = i;
        option.text = item;
        $('#settings_preset_openai').append(option);
    });
    openai_setting_names = settingNames;

    migrateChatCompletionSettings(settings);
    ensureModelFavoritesStore(settings);


    // SillyBunny: index settingsToUpdate by key once so initial settings hydration stays O(K) instead of O(K^2).
    const settingsToUpdateByKey = new Map(Object.values(settingsToUpdate).map(entry => [entry[1], entry]));
    for (const key of Object.keys(default_settings)) {
        // Invalid NanoGPT restrictions must reach request validation, not become unrestricted defaults.
        const isNanoGptRequestSetting = ['nanogpt_allowed_providers', 'nanogpt_ignored_providers', 'nanogpt_payg_override'].includes(key);
        oai_settings[key] = isNanoGptRequestSetting && Object.hasOwn(settings, key) ? settings[key] : settings[key] ?? default_settings[key];
        const settingToUpdate = settingsToUpdateByKey.get(key);
        if (settingToUpdate) {
            const [selector] = settingToUpdate;
            const $element = $(selector);

            if ($element.length === 0) {
                continue;
            }

            if ($element.is('input[type="checkbox"]')) {
                $element.prop('checked', oai_settings[key]);
            } else if ($element.is('select')) {
                $element.val(oai_settings[key]);
                $element.find(`option[value="${CSS.escape(oai_settings[key])}"]`).prop('selected', true);
            } else {
                $element.val(oai_settings[key]);
                if ($element.is('input[type="range"]')) {
                    const id = $element.attr('id');
                    const $counter = $(`input[type="number"][data-for="${id}"]`);
                    if ($counter.length > 0) {
                        $counter.val(Number(oai_settings[key]));
                    }
                }
            }
        }
    }
    oai_settings.model_sampling_policies = normalizeStoredSamplingPolicies(oai_settings.model_sampling_policies);

    applyToolCallRecurseLimit(oai_settings.tool_call_recurse_limit);
    syncMaxContextUnlockedControl(oai_settings);

    restoreOpenAIPresetSelection();
    $('#bind_preset_to_connection').prop('checked', oai_settings.bind_preset_to_connection);
    $('#bind_preset_to_sampling').prop('checked', shouldIncludeSamplingFieldsInPreset(oai_settings));
    updateBindPresetToConnectionHelp();
    updateBindPresetToSamplingHelp();
    syncModelSamplingProfilesUI();
    $('#openai_external_category').toggle(oai_settings.show_external_models);
    $('.reverse_proxy_warning').toggle(oai_settings.reverse_proxy !== '');

    // Don't display Service Account JSON in textarea - it's stored in backend secrets
    $('#vertexai_service_account_json').val('');
    updateVertexAIServiceAccountStatus();

    normalizeLogitBiasState();
    refreshLogitBiasPresetOptions();
    $('#openai_logit_bias_preset').trigger('change');

    setNamesBehaviorControls();
    setContinuePostfixControls();
    setToolReasoningControls();
    setAutoAppendReasoningTagControls();

    // SillyBunny: saved provider names must survive catalogue failures and absent providers.
    setOpenRouterProviders('#openrouter_providers_chat', oai_settings.openrouter_providers);
    $('#openrouter_quantizations_chat').trigger('change');
    updateNanoGptProviderControls();
    // SillyBunny: upstream has no Favorites optgroup or star toggle on the OpenAI model select.
    openAIModelSearch.rebuildOpenAISelect();
    openAIModelSearch.updateOpenAIFavoriteButton();
    updateAdvancedFormattingVisibility();
    updateOpenAISettingsGroupVisibility();
    $('#chat_completion_source').trigger('change');
    scheduleOpenAIUiRefresh();
}

// SillyBunny: each row shows one subtitle, the description of its current mode, so the recommendation is not a second line.
function updateBindPresetToConnectionHelp() {
    const copy = document.getElementById('bind_preset_to_connection_copy');
    if (!(copy instanceof HTMLElement)) {
        return;
    }

    copy.textContent = oai_settings.bind_preset_to_connection
        ? t`Linked mode: choosing a preset can also switch the provider, model, and other connection-specific options saved inside that preset`
        : t`Independent mode: choosing a preset keeps your current provider and model, so one preset can be reused across multiple connections`;
}

// SillyBunny: see updateBindPresetToConnectionHelp().
function updateBindPresetToSamplingHelp() {
    const copy = document.getElementById('bind_preset_to_sampling_copy');
    if (!(copy instanceof HTMLElement)) {
        return;
    }

    copy.textContent = shouldIncludeSamplingFieldsInPreset(oai_settings)
        ? t`Linked mode: choosing a preset also updates temperature, penalties, and other sampling sliders to values saved inside that preset`
        : t`Independent mode: choosing a preset leaves your current sampling sliders unchanged, so one set of sampling values can be reused across multiple presets`;
}

function syncModelSamplingProfilesUI() {
    const $toggle = $('#model_sampling_profiles_enabled');

    if (!$toggle.length) {
        return;
    }

    const enabled = Boolean(oai_settings.model_sampling_profiles_enabled);
    $toggle.prop('checked', enabled);
}

function getModelSamplingProfileKey() {
    const source = oai_settings.chat_completion_source;
    const model = getChatCompletionModel();
    if (!source || !model) {
        return null;
    }
    return buildChatCompletionSamplingProfileKey(source, model);
}

function getModelSamplingProfileKeys() {
    const source = oai_settings.chat_completion_source;
    const model = getChatCompletionModel();
    if (!source || !model) {
        return [];
    }
    return getChatCompletionSamplingProfileLookupKeys(source, model);
}

function getModelSamplingProfileMatch() {
    const profileKeys = getModelSamplingProfileKeys();
    const profiles = oai_settings.model_sampling_profiles;

    if (!profileKeys.length || !profiles) {
        return null;
    }

    for (const profileKey of profileKeys) {
        if (Object.hasOwn(profiles, profileKey)) {
            return {
                canonicalKey: profileKeys[0],
                profileKey,
                profile: profiles[profileKey],
            };
        }
    }

    return null;
}

function getSamplingSettingsSnapshot() {
    return buildChatCompletionSamplingSettingsSnapshot(oai_settings, settingsToUpdate);
}

function applySamplingSettings(profile) {
    if (!profile) {
        return false;
    }

    const updateInput = (selector, value) => $(selector).val(value).trigger('input');
    const updateCheckbox = (selector, value) => $(selector).prop('checked', value).trigger('input');
    let changed = false;

    for (const [selector, setting, isCheckbox, , isSampling] of Object.values(settingsToUpdate)) {
        if (!isSampling || profile[setting] === undefined || profile[setting] === oai_settings[setting]) {
            continue;
        }

        const value = profile[setting];
        if (selector) {
            if (isCheckbox) {
                updateCheckbox(selector, value);
            } else {
                updateInput(selector, value);
            }
        }

        oai_settings[setting] = value;
        changed = true;
    }

    return changed;
}

function saveSamplingProfileForCurrentModel() {
    const profileKey = getModelSamplingProfileKey();
    if (!profileKey) {
        // SillyBunny: capitalisation by DESIGN.md
        toastr.warning(t`No model is currently selected`, t`Cannot save sampling profile`);
        return;
    }
    oai_settings.model_sampling_profiles ??= {};
    oai_settings.model_sampling_profiles[profileKey] = getSamplingSettingsSnapshot();
    for (const lookupKey of getModelSamplingProfileKeys()) {
        if (lookupKey !== profileKey) {
            delete oai_settings.model_sampling_profiles[lookupKey];
        }
    }
    saveSettingsDebounced();
    const modelLabel = getChatCompletionModel();

    // Visual feedback flash
    const $saveButton = $('#model_sampling_profile_save');
    $saveButton.addClass('success-flash');
    setTimeout(() => {
        $saveButton.removeClass('success-flash');
    }, 1200);

    // SillyBunny: capitalisation by DESIGN.md
    toastr.success(t`Saved sampling settings for ${modelLabel}`, t`Model sampling profile saved`);
}

function clearSamplingProfileForCurrentModel() {
    const profileKeys = getModelSamplingProfileKeys();
    if (!profileKeys.length) {
        // SillyBunny: capitalisation by DESIGN.md
        toastr.warning(t`No model is currently selected`, t`Cannot clear sampling profile`);
        return;
    }
    const profiles = oai_settings.model_sampling_profiles;
    const deletedKeys = profileKeys.filter(profileKey => profiles && Object.hasOwn(profiles, profileKey));

    if (deletedKeys.length) {
        for (const profileKey of deletedKeys) {
            delete profiles[profileKey];
        }
        saveSettingsDebounced();
        const modelLabel = getChatCompletionModel();
        // SillyBunny: capitalisation by DESIGN.md
        toastr.info(t`Cleared sampling profile for ${modelLabel}`, t`Model sampling profile removed`);
    } else {
        const modelLabel = getChatCompletionModel();
        toastr.info(t`No saved sampling profile exists for ${modelLabel}`, t`No sampling profile to clear`); // SillyBunny: capitalisation by DESIGN.md; no trailing period, by DESIGN.md
    }
}

export function maybeApplyModelSamplingProfile() {
    if (!oai_settings.model_sampling_profiles_enabled) {
        return;
    }
    const profileMatch = getModelSamplingProfileMatch();
    if (!profileMatch) {
        return;
    }
    applySamplingSettings(profileMatch.profile);
    if (profileMatch.profileKey !== profileMatch.canonicalKey) {
        oai_settings.model_sampling_profiles[profileMatch.canonicalKey] = structuredClone(profileMatch.profile);
        saveSettingsDebounced();
    }
    // SillyBunny: Removed constant "Model sampling profile loaded" toast to reduce UI noise
}

function maybeShowPresetConnectionBindingReminder(previousPresetName, nextPresetName) {
    if (hasShownPresetConnectionBindingReminder || !oai_settings.bind_preset_to_connection) {
        return;
    }

    if (!previousPresetName || previousPresetName === nextPresetName) {
        return;
    }

    hasShownPresetConnectionBindingReminder = true;
    // SillyBunny: the reminder quotes the #bind_preset_to_connection label in index.html, so keep the two in step.
    toastr.info(
        t`This preset is linked to your API and model settings. Turn off "Keep API/Model Linked to Preset" if you want one preset to stay reusable across multiple connections.`,
        t`Preset switch also changes the connection setup`,
        { timeOut: 9000 },
    );
}

function setNamesBehaviorControls() {
    switch (oai_settings.names_behavior) {
        case character_names_behavior.NONE:
            $('#character_names_none').prop('checked', true);
            break;
        case character_names_behavior.DEFAULT:
            $('#character_names_default').prop('checked', true);
            break;
        case character_names_behavior.COMPLETION:
            $('#character_names_completion').prop('checked', true);
            break;
        case character_names_behavior.CONTENT:
            $('#character_names_content').prop('checked', true);
            break;
    }

    const checkedItemText = $('input[name="character_names"]:checked ~ span').text().trim();
    $('#character_names_display').text(checkedItemText);
}

function setContinuePostfixControls() {
    switch (oai_settings.continue_postfix) {
        case continue_postfix_types.NONE:
            $('#continue_postfix_none').prop('checked', true);
            break;
        case continue_postfix_types.SPACE:
            $('#continue_postfix_space').prop('checked', true);
            break;
        case continue_postfix_types.NEWLINE:
            $('#continue_postfix_newline').prop('checked', true);
            break;
        case continue_postfix_types.DOUBLE_NEWLINE:
            $('#continue_postfix_double_newline').prop('checked', true);
            break;
        default:
            // Prevent preset value abuse
            oai_settings.continue_postfix = continue_postfix_types.SPACE;
            $('#continue_postfix_space').prop('checked', true);
            break;
    }

    $('#continue_postfix').val(oai_settings.continue_postfix);
    const checkedItemText = $('input[name="continue_postfix"]:checked ~ span').text().trim();
    $('#continue_postfix_display').text(checkedItemText);
}

function setToolReasoningControls() {
    const isEnabled = shouldRequestReasoning(oai_settings);
    $('#tool_reasoning_mode').prop('disabled', !isEnabled);
    $('#openrouter_interleaved_thinking_disabled_hint').toggle(!isEnabled);
}

function setAutoAppendReasoningTagControls() {
    $('#openai_reasoning_tag_style').prop('disabled', !oai_settings.auto_append_reasoning_tags);
}

async function getStatusOpen() {
    if (customConnectionTransition) return;
    if (deferStatusCheck()) return; // SillyBunny: no check starts between the server URL and the key of a connection profile.
    // SillyBunny: only the latest connection attempt may update status or provider models.
    cancelStatusCheck('New Chat Completion status check');
    const revision = customConnectionRevision;
    const statusSignal = abortStatusCheck.signal;
    const isCurrentCheck = () => !statusSignal.aborted && main_api === 'openai' && revision === customConnectionRevision && !customConnectionTransition;
    let customAuth;
    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        try { customAuth = getCustomAuth(oai_settings); } catch (error) { showCustomProviderError(error); setOnlineStatus('no_connection'); return resultCheckStatus(); }
        if (customAuth && oai_settings.custom_provider_state.active.models.mode === 'manual') {
            setOnlineStatus(t`Not checked; use Test Message`);
            return resultCheckStatus();
        }
    }
    const noValidateSources = [
        // SillyBunny: Claude supports the live catalogue check.
        chat_completion_sources.AI21,
        chat_completion_sources.PERPLEXITY,
        chat_completion_sources.ZAI,
        chat_completion_sources.MINIMAX,
    ];
    if (noValidateSources.includes(oai_settings.chat_completion_source)) {
        let status = t`Key saved; press \"Test Message\" to verify.`;
        setOnlineStatus(status);
        updateFeatureSupportFlags();
        return resultCheckStatus();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM && !isValidUrl(oai_settings.custom_url)) {
        console.debug('Invalid endpoint URL of Custom OpenAI API:', oai_settings.custom_url);
        setOnlineStatus(t`Invalid endpoint URL. Requests may fail.`);
        return resultCheckStatus();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI && !isValidUrl(oai_settings.azure_base_url)) {
        console.debug('Invalid endpoint URL of Azure OpenAI API:', oai_settings.azure_base_url);
        setOnlineStatus(t`Invalid Azure endpoint URL. Requests may fail.`);
        return resultCheckStatus();
    }

    // SillyBunny: KoboldCpp's own Chat Completions API cannot connect without its URL.
    if (oai_settings.chat_completion_source === chat_completion_sources.KOBOLDCPP && !isValidUrl(oai_settings.koboldcpp_url)) {
        console.debug('Invalid KoboldCpp API URL:', oai_settings.koboldcpp_url);
        setOnlineStatus('no_connection');
        return resultCheckStatus();
    }

    let data = {
        reverse_proxy: oai_settings.reverse_proxy,
        proxy_password: oai_settings.proxy_password,
        chat_completion_source: oai_settings.chat_completion_source,
    };

    if (oai_settings.reverse_proxy && REVERSE_PROXY_SUPPORTED_SOURCES.includes(oai_settings.chat_completion_source)) {
        try {
            await validateReverseProxy(statusSignal);
        } catch (error) {
            if (!isCurrentCheck()) {
                return;
            }
            console.error(error);
            setOnlineStatus('no_connection');
            return resultCheckStatus();
        }
        if (!isCurrentCheck()) {
            return;
        }
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        $('.model_custom_select').empty();
        data.custom_url = oai_settings.custom_url;
        data.custom_include_headers = substituteParams(oai_settings.custom_include_headers);
        data.custom_include_body = substituteParams(oai_settings.custom_include_body);
        data.custom_exclude_body = substituteParams(oai_settings.custom_exclude_body);
        data.custom_auth = customAuth;
        // SillyBunny: names the key of the endpoint profile, for its own server only.
        const endpointSecretId = getEndpointSecretId();
        if (!customAuth && endpointSecretId) {
            data.secret_id = endpointSecretId;
        }
    }

    // SillyBunny: KoboldCpp's own Chat Completions API.
    if (oai_settings.chat_completion_source === chat_completion_sources.KOBOLDCPP) {
        data.koboldcpp_url = oai_settings.koboldcpp_url;
        data.koboldcpp_include_headers = substituteParams(oai_settings.koboldcpp_include_headers);
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI) {
        data.azure_base_url = oai_settings.azure_base_url;
        data.azure_deployment_name = oai_settings.azure_deployment_name;
        data.azure_api_version = oai_settings.azure_api_version;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        data.siliconflow_endpoint = oai_settings.siliconflow_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        data.minimax_endpoint = oai_settings.minimax_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.LINKAPI) {
        data.linkapi_endpoint = oai_settings.linkapi_endpoint;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI) {
        data.vertexai_auth_mode = oai_settings.vertexai_auth_mode;
        data.vertexai_region = oai_settings.vertexai_region;
        data.vertexai_express_project_id = oai_settings.vertexai_express_project_id;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        data.workers_ai_account_id = oai_settings.workers_ai_account_id;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        data.pollinations_endpoint = oai_settings.pollinations_endpoint || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    const canBypass = ([chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES].includes(oai_settings.chat_completion_source) && oai_settings.bypass_status_check)
        || oai_settings.chat_completion_source === chat_completion_sources.CUSTOM;
    if (canBypass) {
        setOnlineStatus(customAuth ? t`Not checked; use Test Message` : t`Status check bypassed`);
    }

    try {
        const response = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(data),
            signal: statusSignal,
            cache: 'no-cache',
        });

        const responseData = await response.json();
        // SillyBunny: A superseded check cannot update the new source or end its spinner.
        if (!isCurrentCheck()) return;
        if (responseData.error?.code === 'CUSTOM_AUTH') {
            showCustomProviderError(new Error(responseData.error.message));
            setOnlineStatus('no_connection');
            return resultCheckStatus();
        }
        if (!response.ok) throw new Error(response.statusText);

        if ('data' in responseData && Array.isArray(responseData.data)) {
            const previousModel = getChatCompletionModel();
            saveModelList(responseData.data);
            // SillyBunny: a list without the chosen model selects another one, which can cost more.
            reportReplacedModel({
                source: oai_settings.chat_completion_source,
                previous: previousModel,
                builtIn: getChatCompletionModel({ ...default_settings, chat_completion_source: oai_settings.chat_completion_source }),
                current: getChatCompletionModel(),
            });
        }
        if (!('error' in responseData)) {
            setOnlineStatus(t`Valid`);
        }
        if (responseData.bypass) {
            setOnlineStatus(customAuth ? t`Not checked; use Test Message` : t`Status check bypassed`);
        }
    } catch (error) {
        if (!isCurrentCheck()) {
            return;
        }
        console.error(error);

        if (!canBypass) {
            setOnlineStatus('no_connection');
        }
    }

    // SillyBunny: the KoboldCpp model switcher gets the loaded model's context size and media support.
    if (oai_settings.chat_completion_source === chat_completion_sources.KOBOLDCPP) {
        await refreshKoboldCppModels('chat');
        if (!isCurrentCheck()) {
            return;
        }
        applyConfigurableContextLimit();
    }

    updateFeatureSupportFlags();
    return resultCheckStatus();
}

/**
 * Get OpenAI preset body from settings
 * @param {ChatCompletionSettings} settings The settings object
 * @returns {Object} The preset body object
 */
export function getChatCompletionPreset(settings = oai_settings) {
    return buildChatCompletionPresetForSave(settings, settingsToUpdate);
}

function normalizeLogitBiasEntry(entry) {
    if (typeof entry !== 'object' || entry === null || !Object.hasOwn(entry, 'text') || !Object.hasOwn(entry, 'value')) {
        return null;
    }

    const value = Number(entry.value);

    return {
        ...entry,
        id: entry.id || uuidv4(),
        text: String(entry.text ?? ''),
        value: Number.isFinite(value) ? value : 0,
    };
}

function normalizeLogitBiasPresets(source, { includeDefaults = false, keepEntries = false } = {}) {
    const presets = includeDefaults ? structuredClone(default_bias_presets) : {};

    if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [name, entries] of Object.entries(source)) {
            if (!Array.isArray(entries)) {
                continue;
            }

            // SillyBunny: the Logit Bias list keeps each row's entry object and the array its drag handler sorts, so the
            // state that is already live is normalised in place; copying it on every call (the Add button runs this) cut
            // the rows already drawn off from what is saved.
            if (keepEntries) {
                const kept = entries.map(entry => {
                    const normalized = normalizeLogitBiasEntry(entry);
                    return normalized ? Object.assign(entry, normalized) : null;
                }).filter(Boolean);
                if (kept.length !== entries.length || kept.some((entry, index) => entry !== entries[index])) {
                    entries.splice(0, entries.length, ...kept);
                }
                presets[name] = entries;
                continue;
            }

            presets[name] = entries.map(normalizeLogitBiasEntry).filter(Boolean);
        }
    }

    return presets;
}

function normalizeLogitBiasState(selectedPreset = oai_settings.bias_preset_selected) {
    oai_settings.bias_presets = normalizeLogitBiasPresets(oai_settings.bias_presets, { includeDefaults: true, keepEntries: true }); // SillyBunny: see normalizeLogitBiasPresets.

    let selected = typeof selectedPreset === 'string' && selectedPreset.trim()
        ? selectedPreset
        : oai_settings.bias_preset_selected;

    if (!selected || !Array.isArray(oai_settings.bias_presets[selected])) {
        selected = Object.keys(oai_settings.bias_presets).find(name => Array.isArray(oai_settings.bias_presets[name])) || default_bias;
    }

    if (!Array.isArray(oai_settings.bias_presets[selected])) {
        oai_settings.bias_presets[selected] = [];
    }

    oai_settings.bias_preset_selected = selected;
    return oai_settings.bias_presets[selected];
}

function applyLogitBiasPresetSettings(preset) {
    const hasBiasPresets = preset && typeof preset === 'object' && Object.hasOwn(preset, 'bias_presets');

    if (hasBiasPresets) {
        oai_settings.bias_presets = normalizeLogitBiasPresets(preset.bias_presets, { includeDefaults: true });
    }

    normalizeLogitBiasState(hasBiasPresets ? preset.bias_preset_selected : oai_settings.bias_preset_selected);
}

function refreshLogitBiasPresetOptions() {
    const selectedPreset = oai_settings.bias_preset_selected;
    const select = $('#openai_logit_bias_preset');

    select.empty();
    for (const preset of Object.keys(oai_settings.bias_presets)) {
        const option = document.createElement('option');
        option.innerText = preset;
        option.value = preset;
        option.selected = preset === selectedPreset;
        select.append(option);
    }

    select.val(oai_settings.bias_preset_selected);
}

/**
 * Persist a settings preset with the given name
 *
 * @param {string} name - Name of the preset
 * @param {ChatCompletionSettings} settings The settings object
 * @param {boolean} triggerUi Whether the change event of preset UI element should be emitted
 * @returns {Promise<void>}
 */
async function saveOpenAIPreset(name, settings, triggerUi = true) {
    const presetBody = getChatCompletionPreset(settings);
    // SillyBunny: the save waits for the sign-in when the account was signed out.
    const savePresetSettings = await fetchSave('/api/presets/save', () => ({
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name: name,
            preset: presetBody,
        }),
    })).catch(() => null); // SillyBunny: a request without an answer is a failed save too.

    if (savePresetSettings?.ok) {
        reportSavedPreset(name); // SillyBunny: ends the message of an earlier failure.
        const data = await savePresetSettings.json();

        if (Object.keys(openai_setting_names).includes(data.name)) {
            oai_settings.preset_settings_openai = data.name;
            const value = openai_setting_names[data.name];
            openai_settings[value] = presetBody;
            $(`#settings_preset_openai option[value="${value}"]`).prop('selected', true);
            if (triggerUi) $('#settings_preset_openai').trigger('change');
        } else {
            openai_settings.push(presetBody);
            openai_setting_names[data.name] = openai_settings.length - 1;
            const option = document.createElement('option');
            option.selected = true;
            option.value = String(openai_settings.length - 1);
            option.innerText = data.name;
            if (triggerUi) $('#settings_preset_openai').append(option).trigger('change');
        }

        // SillyBunny: Background saves have no UI change event to notify preset listeners.
        if (!triggerUi) {
            await eventSource.emit(event_types.PRESET_CHANGED, { apiId: 'openai', name: data.name });
        }
        eventSource.emit(event_types.OAI_PRESET_SAVED, { data: presetBody, presetName: data.name });
    } else {
        reportUnsavedPreset(name); // SillyBunny: names the preset.
        throw new Error('Failed to save preset');
    }
}

function onLogitBiasPresetChange() {
    // SillyBunny: Removed bias presets must not leave the editor pointing at missing data.
    const value = String($('#openai_logit_bias_preset').find(':selected').val() ?? oai_settings.bias_preset_selected ?? default_bias);
    const preset = normalizeLogitBiasState(value);
    refreshLogitBiasPresetOptions();

    const list = $('.openai_logit_bias_list');
    list.empty();

    for (const entry of preset) {
        if (entry) {
            createLogitBiasListItem(entry);
        }
    }

    // Check if a sortable instance exists
    if (list.sortable('instance') !== undefined) {
        // Destroy the instance
        list.sortable('destroy');
    }

    // Make the list sortable
    list.sortable({
        delay: getSortableDelay(),
        handle: '.drag-handle',
        stop: function () {
            const order = [];
            list.children().each(function () {
                order.unshift($(this).data('id'));
            });
            preset.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            console.log('Logit bias reordered:', JSON.stringify(preset));
            saveSettingsDebounced();
        },
    });

    biasCache = undefined;
    saveSettingsDebounced();
}

function createNewLogitBiasEntry() {
    const entry = { id: uuidv4(), text: '', value: 0 };
    normalizeLogitBiasState().push(entry);
    biasCache = undefined;
    createLogitBiasListItem(entry);
    saveSettingsDebounced();
}

function createLogitBiasListItem(entry) {
    if (!entry.id) {
        entry.id = uuidv4();
    }
    const id = entry.id;
    const template = $('#openai_logit_bias_template .openai_logit_bias_form').clone();
    template.data('id', id);
    template.find('.openai_logit_bias_text').val(entry.text).on('input', function () {
        entry.text = String($(this).val());
        biasCache = undefined;
        saveSettingsDebounced();
    });
    template.find('.openai_logit_bias_value').val(entry.value).on('input', function () {
        const min = Number($(this).attr('min'));
        const max = Number($(this).attr('max'));
        let value = Number($(this).val());

        if (value < min) {
            $(this).val(min);
            value = min;
        }

        if (value > max) {
            $(this).val(max);
            value = max;
        }

        entry.value = value;
        biasCache = undefined;
        saveSettingsDebounced();
    });
    template.find('.openai_logit_bias_remove').on('click', function () {
        $(this).closest('.openai_logit_bias_form').remove();
        const preset = normalizeLogitBiasState();
        const index = preset.findIndex(item => item.id === id);
        if (index >= 0) {
            preset.splice(index, 1);
        }
        onLogitBiasPresetChange();
    });
    $('.openai_logit_bias_list').prepend(template);
}

async function createNewLogitBiasPreset() {
    const name = await Popup.show.input(t`Preset name:`, null);

    if (!name) {
        return;
    }

    if (name in oai_settings.bias_presets) {
        toastr.error(t`Preset name should be unique.`);
        return;
    }

    oai_settings.bias_preset_selected = name;
    oai_settings.bias_presets[name] = [];

    addLogitBiasPresetOption(name);
    saveSettingsDebounced();
}

function addLogitBiasPresetOption(name) {
    normalizeLogitBiasState(name);
    refreshLogitBiasPresetOptions();
    $('#openai_logit_bias_preset').trigger('change');
}

function onImportPresetClick() {
    $('#openai_preset_import_file').trigger('click');
}

function onLogitBiasPresetImportClick() {
    $('#openai_logit_bias_import_file').trigger('click');
}

async function onPresetImportFileChange(e) {
    const file = e.target.files[0];

    if (!file) {
        return;
    }

    const name = file.name.replace(/\.[^/.]+$/, '');
    const importedFile = await getFileText(file);
    let presetBody;
    e.target.value = '';

    try {
        presetBody = JSON.parse(importedFile);
    } catch (err) {
        toastr.error(t`Invalid file`);
        return;
    }

    const fields = sensitiveFields.filter(field => presetBody[field]).map(field => `<b>${field}</b>`);
    const shouldConfirm = fields.length > 0;

    if (shouldConfirm) {
        const textHeader = 'The imported preset contains proxy and/or custom endpoint settings.';
        const textMessage = fields.join('<br>');
        const cancelButton = { text: 'Cancel import', result: POPUP_RESULT.CANCELLED, appendAtEnd: true };
        const popupOptions = { customButtons: [cancelButton], okButton: 'Remove them', cancelButton: 'Import as-is' };
        const popupResult = await Popup.show.confirm(textHeader, textMessage, popupOptions);

        if (popupResult === POPUP_RESULT.CANCELLED) {
            console.log('Import cancelled by user');
            return;
        }

        if (popupResult === POPUP_RESULT.AFFIRMATIVE) {
            sensitiveFields.forEach(field => delete presetBody[field]);
        }
    }

    if (name in openai_setting_names) {
        // SillyBunny: names the response with a verb (confirmVerb).
        const confirm = await callGenericPopup('Preset name already exists. Overwrite?', POPUP_TYPE.CONFIRM, '', confirmVerb(t`Overwrite`, { destructive: true }));

        if (!confirm) {
            return;
        }
    }

    await eventSource.emit(event_types.OAI_PRESET_IMPORT_READY, { data: presetBody, presetName: name });

    // SillyBunny: migrate before merging an import with an existing preset's provider lists.
    migrateNanoGptProviderSettings(presetBody);

    // SillyBunny: the save waits for the sign-in when the account was signed out.
    const savePresetSettings = await fetchSave('/api/presets/save', () => ({
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name: name,
            preset: presetBody,
        }),
    })).catch(() => null); // SillyBunny: a request without an answer is a failed save too.

    if (!savePresetSettings?.ok) {
        reportUnsavedPreset(name); // SillyBunny: names the preset.
        return;
    }
    reportSavedPreset(name); // SillyBunny: ends the message of an earlier failure.

    const data = await savePresetSettings.json();

    if (Object.keys(openai_setting_names).includes(data.name)) {
        oai_settings.preset_settings_openai = data.name;
        const value = openai_setting_names[data.name];
        Object.assign(openai_settings[value], presetBody);
        $(`#settings_preset_openai option[value="${value}"]`).prop('selected', true);
        $('#settings_preset_openai').trigger('change');
    } else {
        openai_settings.push(presetBody);
        openai_setting_names[data.name] = openai_settings.length - 1;
        const option = document.createElement('option');
        option.selected = true;
        option.value = String(openai_settings.length - 1);
        option.innerText = data.name;
        $('#settings_preset_openai').append(option).trigger('change');
    }
}

async function onExportPresetClick() {
    if (!oai_settings.preset_settings_openai) {
        toastr.error(t`No preset selected`);
        return;
    }

    const preset = structuredClone(openai_settings[openai_setting_names[oai_settings.preset_settings_openai]]);

    const fieldValues = sensitiveFields.filter(field => preset[field]).map(field => `<b>${field}</b>: <code>${preset[field]}</code>`);
    if (fieldValues.length > 0) {
        const textHeader = t`Your preset contains proxy and/or custom endpoint settings.`;
        const textMessage = '<div>' + t`Do you want to remove these fields before exporting?` + `</div><br>${DOMPurify.sanitize(fieldValues.join('<br>'))}`;
        const cancelButton = { text: 'Cancel', result: POPUP_RESULT.CANCELLED, appendAtEnd: true };
        // SillyBunny: "No" exports with the fields, so it keeps its own label and the custom Cancel is the only Cancel (confirmVerb).
        const popupOptions = { ...confirmVerb(t`Remove`, { negative: t`No` }), customButtons: [cancelButton] };
        const popupResult = await Popup.show.confirm(textHeader, textMessage, popupOptions);

        if (popupResult === POPUP_RESULT.CANCELLED) {
            console.log('Export cancelled by user');
            return;
        }

        if (popupResult === POPUP_RESULT.AFFIRMATIVE) {
            sensitiveFields.forEach(field => delete preset[field]);
        }
    }

    const exportConnectionTemplate = $(await renderTemplateAsync('exportPreset'));
    await new Popup(exportConnectionTemplate, POPUP_TYPE.TEXT).show();

    const removeConnectionData = exportConnectionTemplate.find('input[name="export_connection_data"]:checked').val() === 'false';
    if (removeConnectionData) {
        for (const [, [, settingName, , isConnection]] of Object.entries(settingsToUpdate)) {
            if (isConnection) {
                delete preset[settingName];
            }
        }
    }

    await eventSource.emit(event_types.OAI_PRESET_EXPORT_READY, preset);
    const presetJsonString = JSON.stringify(preset, null, 4);
    const presetFileName = `${oai_settings.preset_settings_openai}.json`;
    download(presetJsonString, presetFileName, 'application/json');
}

async function onLogitBiasPresetImportFileChange(e) {
    const file = e.target.files[0];

    if (!file || file.type !== 'application/json') {
        return;
    }

    const name = file.name.replace(/\.[^/.]+$/, '');
    const importedFile = await parseJsonFile(file);
    e.target.value = '';

    if (name in oai_settings.bias_presets) {
        toastr.error(t`Preset name should be unique.`);
        return;
    }

    if (!Array.isArray(importedFile)) {
        toastr.error(t`Invalid logit bias preset file.`);
        return;
    }

    const validEntries = [];

    for (const entry of importedFile) {
        if (typeof entry == 'object' && entry !== null) {
            if (Object.hasOwn(entry, 'text') &&
                Object.hasOwn(entry, 'value')) {
                if (!entry.id) {
                    entry.id = uuidv4();
                }
                validEntries.push(entry);
            }
        }
    }

    oai_settings.bias_presets[name] = validEntries.map(normalizeLogitBiasEntry).filter(Boolean);
    oai_settings.bias_preset_selected = name;

    addLogitBiasPresetOption(name);
    saveSettingsDebounced();
}

function onLogitBiasPresetExportClick() {
    if (!oai_settings.bias_preset_selected || Object.keys(oai_settings.bias_presets).length === 0) {
        return;
    }

    const presetJsonString = JSON.stringify(oai_settings.bias_presets[oai_settings.bias_preset_selected], null, 4);
    const presetFileName = `${oai_settings.bias_preset_selected}.json`;
    download(presetJsonString, presetFileName, 'application/json');
}

async function onDeletePresetClick() {
    // SillyBunny: names the response with a verb (confirmVerb).
    const confirm = await callGenericPopup(t`Delete the preset? This action is irreversible and your current settings will be overwritten.`, POPUP_TYPE.CONFIRM, '', confirmVerb(t`Delete`, { destructive: true }));

    if (!confirm) {
        return;
    }

    const nameToDelete = oai_settings.preset_settings_openai;
    const value = openai_setting_names[oai_settings.preset_settings_openai];
    $(`#settings_preset_openai option[value="${value}"]`).remove();
    delete openai_setting_names[oai_settings.preset_settings_openai];
    oai_settings.preset_settings_openai = null;

    if (Object.keys(openai_setting_names).length) {
        oai_settings.preset_settings_openai = Object.keys(openai_setting_names)[0];
        const newValue = openai_setting_names[oai_settings.preset_settings_openai];
        $(`#settings_preset_openai option[value="${newValue}"]`).prop('selected', true);
        $('#settings_preset_openai').trigger('change');
    }

    const response = await fetch('/api/presets/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ apiId: 'openai', name: nameToDelete }),
    });

    if (!response.ok) {
        toastr.warning(t`Preset was not deleted from server`);
    } else {
        toastr.success(t`Preset deleted`);
        await eventSource.emit(event_types.PRESET_DELETED, { apiId: 'openai', name: nameToDelete });
    }

    saveSettingsDebounced();
}

async function onLogitBiasPresetDeleteClick() {
    // SillyBunny: names the response with a verb (confirmVerb).
    const value = await callGenericPopup(t`Delete the preset?`, POPUP_TYPE.CONFIRM, '', confirmVerb(t`Delete`, { destructive: true }));

    if (!value) {
        return;
    }

    $(`#openai_logit_bias_preset option[value="${oai_settings.bias_preset_selected}"]`).remove();
    delete oai_settings.bias_presets[oai_settings.bias_preset_selected];
    oai_settings.bias_preset_selected = null;

    if (Object.keys(oai_settings.bias_presets).length) {
        oai_settings.bias_preset_selected = Object.keys(oai_settings.bias_presets)[0];
        $(`#openai_logit_bias_preset option[value="${oai_settings.bias_preset_selected}"]`).prop('selected', true);
        $('#openai_logit_bias_preset').trigger('change');
    }

    biasCache = undefined;
    saveSettingsDebounced();
}

/**
 * Promise that resolves when the most recently started preset application has fully completed.
 * The change handler defers the actual apply behind an event emission, so programmatic preset
 * switches (e.g. /preset, connection profiles) must await this to sequence follow-up commands
 * such as /api and /model correctly.
 * @type {Promise<void>}
 */
let presetApplicationPromise = Promise.resolve();

/**
 * Gets a promise that resolves when the currently pending preset application completes.
 * @returns {Promise<void>} Promise that resolves when the preset is fully applied.
 */
export function getPresetApplicationPromise() {
    return presetApplicationPromise;
}

function restoreOpenAIPresetSelection(presetName = oai_settings.preset_settings_openai) {
    const presetValue = openai_setting_names?.[presetName];

    if (presetValue === undefined) {
        return;
    }

    oai_settings.preset_settings_openai = presetName;
    $('#settings_preset_openai').val(String(presetValue));
}

// SillyBunny: suppress redundant debounced saves while applying a preset; onSettingsPresetChange saves once at completion.
let isApplyingOpenAiPreset = false;

function scheduleOpenAiSettingsSave() {
    if (!isApplyingOpenAiPreset) {
        saveSettingsDebounced();
    }
}

// Load OpenAI preset settings
function onSettingsPresetChange() {
    const changeGeneration = ++settingsPresetChangeGeneration;
    const presetNameBefore = oai_settings.preset_settings_openai;

    const presetName = $('#settings_preset_openai').find(':selected').text();
    oai_settings.preset_settings_openai = presetName;

    const preset = structuredClone(openai_settings[openai_setting_names[oai_settings.preset_settings_openai]]);

    migrateChatCompletionSettings(preset);
    maybeShowPresetConnectionBindingReminder(presetNameBefore, presetName);

    const updateInput = (selector, value) => $(selector).val(value).trigger('input', { source: 'preset' });
    const updateCheckbox = (selector, value) => $(selector).prop('checked', value).trigger('input', { source: 'preset' });

    // Allow subscribers to alter the preset before applying deltas
    return presetApplicationPromise = eventSource.emit(event_types.OAI_PRESET_CHANGED_BEFORE, {
        preset: preset,
        presetName: presetName,
        settingsToUpdate: settingsToUpdate,
        settings: oai_settings,
        savePreset: saveOpenAIPreset,
        presetNameBefore: presetNameBefore,
    }).finally(async () => {
        // SillyBunny: A newer selection can win while extensions inspect the preset.
        if (changeGeneration !== settingsPresetChangeGeneration) {
            return;
        }

        isApplyingOpenAiPreset = true;
        const replacingConnection = oai_settings.bind_preset_to_connection && CUSTOM_CONNECTION_FIELDS.some(field => preset[field] !== undefined && preset[field] !== oai_settings[field]);
        const ownsTransition = !customConnectionTransition;
        const oldProviderId = oai_settings.custom_provider_state?.active?.provider?.id ?? null;
        const release = ownsTransition ? beginCustomConnectionTransition() : () => {};
        try {
            if (oai_settings.bind_preset_to_connection) $('.model_custom_select').empty();
            if (replacingConnection && oai_settings.custom_provider_state?.active?.provider && ownsTransition) {
                switchCustomProvider(oai_settings, null, currentCustomSecretId());
            }
            const previousConnection = captureCustomFields(oai_settings, true);

            for (const [key, [selector, setting, isCheckbox, isConnection, isSampling]] of Object.entries(settingsToUpdate)) {
                if (isConnection && !oai_settings.bind_preset_to_connection) {
                    continue;
                }

                if (isSampling && !shouldIncludeSamplingFieldsInPreset(oai_settings)) {
                    continue;
                }

                // Extensions don't need UI updates and shouldn't fallback to current settings
                if (key === 'extensions') {
                    oai_settings.extensions = preset.extensions || {};
                    continue;
                }

                if (key === 'bias_preset_selected') {
                    continue;
                }

                if (key === 'bias_presets') {
                    applyLogitBiasPresetSettings(preset);
                    continue;
                }

                if (preset[key] !== undefined) {
                    if (isCheckbox) {
                        updateCheckbox(selector, preset[key]);
                    } else {
                        updateInput(selector, preset[key]);
                    }
                    oai_settings[setting] = preset[key];
                }
            }

            if (replacingConnection && oai_settings.custom_provider_state?.active && ownsTransition) {
                const active = oai_settings.custom_provider_state.active;
                active.credential = oai_settings.custom_url !== previousConnection.custom_url && active.credential.mode === 'legacy-custom' && active.credential.id
                    ? { mode: 'unbound' } : reconcileCustomCredential(active.auth, active.credential, oai_settings.custom_url);
            }
            release();
            if (replacingConnection && ownsTransition) commitCustomConnection(oldProviderId, 'preset');
            syncMaxContextUnlockedControl(oai_settings);

            // These cannot be changed via preset if unbound to connection
            if (oai_settings.bind_preset_to_connection) {
                $('#chat_completion_source').trigger('change');
                setOpenRouterProviders('#openrouter_providers_chat', oai_settings.openrouter_providers);
                $('#openrouter_quantizations_chat').trigger('change');
                updateNanoGptProviderControls();
            } else if (deferUnboundPresetContextCapDepth === 0 && contextCapState === getContextCapState()) {
                // SillyBunny: an unbound preset keeps the selected model but writes its own context size, which can be
                // larger than that model's cap. The slider maximum is that cap only when it was set for this source,
                // model and unlock state: a source change empties the model list, and until the list loads,
                // onModelChange() sets no cap, so the maximum still belongs to the previous source.
                applyOpenAIContextMax($('#openai_max_context').attr('max'));
            }

            // SillyBunny: upstream has no Favorites optgroup or star toggle to update after preset changes.
            openAIModelSearch.rebuildOpenAISelect();
            openAIModelSearch.updateOpenAIFavoriteButton();
            updateAdvancedFormattingVisibility();
            updateOpenAISettingsGroupVisibility();
            scheduleOpenAIUiRefresh();
            $('#openai_logit_bias_preset').trigger('change');

            // SillyBunny: re-assert the per-model sampling profile after a preset has
            // written its sampling values, so a bound model profile always wins over
            // the (Default/char) preset. Without this, starting a new chat or switching to a backend
            // with a saved sampling profile silently reverts to the preset's sampling.
            maybeApplyModelSamplingProfile();
        } finally {
            release();
            isApplyingOpenAiPreset = false;
        }

        calculateOpenRouterCost();
        calculateElectronHubCost();
        calculateChutesCost();
        cancelDebounce(saveSettingsDebounced);
        if (ownsTransition) await saveSettings();
        await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER);
        await eventSource.emit(event_types.PRESET_CHANGED, { apiId: 'openai', name: presetName });
    });
}

function getMaxContextOpenAI(value) {
    if (isMaxContextUnlockedForSource()) {
        return unlocked_max;
    }

    /** @type {[RegExp, number][]} */
    const contextMap = [
        [/^gpt-6(?:\.\d+)?-/, max_1050k],
        [/^gpt-5\.6/, max_1050k],
        [/^gpt-5\.[45]/, max_1mil],
        [/^gpt-5/, max_400k],
        [/gpt-4\.1/, max_1mil],
        [/gpt-audio/, max_128k],
        [/^o1/, max_128k],
        [/^o[34]/, max_200k],
        [/chatgpt-4o-latest|gpt-4-turbo|gpt-4o|gpt-4-1106|gpt-4-0125|gpt-4-vision/, max_128k],
        [/gpt-3\.5-turbo-1106/, max_16k],
        [/^(gpt-4|gpt-4-0314|gpt-4-0613)$/, max_8k],
        [/^(gpt-4-32k|gpt-4-32k-0314|gpt-4-32k-0613)$/, max_32k],
        [/gpt-realtime/, max_32k],
        [/^(gpt-3\.5-turbo-16k|gpt-3\.5-turbo-16k-0613)$/, max_16k],
        [/^code-davinci-002$/, max_8k],
        [/^(text-curie-001|text-babbage-001|text-ada-001)$/, max_2k],
        [/gpt-3/, max_4k],
    ];

    for (const [regex, max] of contextMap) {
        if (regex.test(value)) {
            return max;
        }
    }

    // Safe default for most modern models
    return max_128k;
}

/**
 * @param {string} model MiniMax model identifier
 * @returns {number} Maximum context size in tokens
 */
function getMiniMaxMaxContext(model) {
    switch (model) {
        case 'MiniMax-M3': // SillyBunny: keep the M3 context cap for saved model IDs.
        case 'MiniMax-M4': return max_1mil;
        case 'M2-her': return 65536;
        default: return 204800;
    }
}

/**
 * Get the maximum context size for Gemini models based on model identifier and optional model list.
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getGeminiMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = model_list.find((record) => record.id === model)?.inputTokenLimit;
        if (Number.isFinite(contextLength) && contextLength > 0) {
            return contextLength;
        }
    }

    /** @type {[RegExp, number][]} */
    const contextMap = [
        [/gemini-2\.5-flash-image/, max_32k],
        [/gemini-3\.1-flash-image/, max_128k],
        [/gemini-3-pro-image/, max_64k],
        // SillyBunny: image IDs must match before the broader text-model fallback.
        [/gemini-3\.1-flash-lite-image/, max_64k],
        [/gemini-nano-banana/, max_128k],
        [/^gemini-(?:4|helium)(?:-|$)/, max_1mil],
        [/gemini-(?:3[.\d]*|2\.(?:5|0))-(pro|flash)/, max_1mil],
        [/(gemini-exp|learnlm-2\.0-flash|gemini-robotics)/, max_1mil],
        [/gemma-3-27b-it/, max_128k],
        [/gemma-3n-e4b-it/, max_8k],
        [/gemma-3/, max_32k],
        [/gemma-4/, max_256k],
    ];

    for (const [regex, max] of contextMap) {
        if (regex.test(model)) {
            return max;
        }
    }

    return max_128k;
}

/**
 * Get the maximum temperature for Gemini models based on model identifier and optional model list.
 * @param {string} model Model identifier
 * @returns {number} Maximum temperature for Gemini models
 */
function getGeminiMaxTemp(model) {
    if (Array.isArray(model_list) && model_list.length > 0) {
        const temp = model_list.find((record) => record.id === model)?.maxTemperature;
        if (Number.isFinite(temp) && temp > 0) {
            return temp;
        }
    }

    if (/(vision|ultra)/.test(model)) {
        return 1.0;
    }

    return 2.0;
}

/**
 * Get the maximum context size for the Mistral model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getMistralMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = model_list.find((record) => record.id === model)?.max_context_length;
        if (contextLength) {
            return contextLength;
        }
    }

    // Return context size if model found, otherwise default to 32k
    return max_32k;
}

/**
 * Get the maximum context size for the Groq model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getGroqMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const contextLength = model_list.find((record) => record.id === model)?.context_window;
        if (contextLength) {
            return contextLength;
        }
    }

    const contextMap = {
        'gemma2-9b-it': max_8k,
        'llama-3.3-70b-versatile': max_128k,
        'llama-3.1-8b-instant': max_128k,
        'llama3-70b-8192': max_8k,
        'llama3-8b-8192': max_8k,
        'llama-guard-3-8b': max_8k,
        'mixtral-8x7b-32768': max_32k,
        'deepseek-r1-distill-llama-70b': max_128k,
        'llama-3.3-70b-specdec': max_8k,
        'llama-3.2-1b-preview': max_128k,
        'llama-3.2-3b-preview': max_128k,
        'llama-3.2-11b-vision-preview': max_128k,
        'llama-3.2-90b-vision-preview': max_128k,
        'qwen-2.5-32b': max_128k,
        'deepseek-r1-distill-qwen-32b': max_128k,
        'deepseek-r1-distill-llama-70b-specdec': max_128k,
        'mistral-saba-24b': max_32k,
        'meta-llama/llama-4-scout-17b-16e-instruct': max_128k,
        'meta-llama/llama-4-maverick-17b-128e-instruct': max_128k,
        'compound-beta': max_128k,
        'compound-beta-mini': max_128k,
        'qwen/qwen3-32b': max_128k,
    };

    // Return context size if model found, otherwise default to 128k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_128k;
}

/**
 * Get the maximum context size for the Z.AI model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked If context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getZaiMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    const contextMap = {
        'glm-5.4': max_1mil,
        'glm-5.3': max_1mil,
        'glm-5.3-flash': max_1mil,
        'glm-5.2': max_1mil,
        'glm-5.1': max_200k,
        'glm-5-turbo': max_200k,
        'glm-5v-turbo': max_200k,
        'glm-5': max_200k,
        'glm-4.7': max_200k,
        'glm-4.7-flash': max_200k,
        'glm-4.7-flashx': max_200k,
        'glm-4.6v': max_128k,
        'glm-4.6v-flash': max_128k,
        'glm-4.6v-flashx': max_128k,
        'glm-4.6': max_200k,
        'glm-4.5': max_128k,
        'glm-4-32b-0414-128k': max_128k,
        'glm-4.5-air': max_128k,
        'glm-4.5v': max_64k,
        'autoglm-phone-multilingual': max_64k,
    };

    // Return context size if model found, otherwise default to 128k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_128k;
}

/**
 * Get the maximum context size for the SiliconFlow model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getSiliconflowMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    const contextMap = {
        'baidu/ERNIE-4.5-300B-A47B': max_128k,
        'ByteDance-Seed/Seed-OSS-36B-Instruct': max_256k,
        'deepseek-ai/DeepSeek-R1': max_128k,
        'deepseek-ai/DeepSeek-V3': max_128k,
        'deepseek-ai/DeepSeek-V3.1': max_128k,
        'deepseek-ai/DeepSeek-V3.1-Terminus': max_128k,
        'deepseek-ai/DeepSeek-V3.2-Exp': max_128k,
        'deepseek-ai/deepseek-vl2': max_4k,
        'inclusionAI/Ling-1T': max_128k,
        'inclusionAI/Ling-flash-2.0': max_128k,
        'inclusionAI/Ling-mini-2.0': max_128k,
        'inclusionAI/Ring-1T': max_128k,
        'inclusionAI/Ring-flash-2.0': max_128k,
        'meta-llama/Llama-3.3-70B-Instruct': max_32k,
        'meta-llama/Meta-Llama-3.1-8B-Instruct': max_32k,
        'MiniMaxAI/MiniMax-M1-80k': max_128k,
        'MiniMaxAI/MiniMax-M2': max_128k,
        'moonshotai/Kimi-K2-Instruct': max_128k,
        'moonshotai/Kimi-K2-Instruct-0905': max_256k,
        'moonshotai/Kimi-K2-Thinking': max_256k,
        'openai/gpt-oss-120b': max_128k,
        'openai/gpt-oss-20b': max_128k,
        'Qwen/Qwen3-235B-A22B-Instruct-2507': max_256k,
        'Qwen/Qwen3-235B-A22B-Thinking-2507': max_256k,
        'Qwen/Qwen3-30B-A3B-Instruct-2507': max_256k,
        'Qwen/Qwen3-30B-A3B-Thinking-2507': max_256k,
        'Qwen/Qwen3-VL-235B-A22B-Instruct': max_256k,
        'Qwen/Qwen3-VL-235B-A22B-Thinking': max_256k,
        'Qwen/Qwen3-VL-30B-A3B-Instruct': max_256k,
        'Qwen/Qwen3-VL-30B-A3B-Thinking': max_256k,
        'Qwen/Qwen3-VL-32B-Instruct': max_256k,
        'Qwen/Qwen3-VL-32B-Thinking': max_256k,
        'Qwen/Qwen3-VL-8B-Instruct': max_256k,
        'Qwen/Qwen3-VL-8B-Thinking': max_256k,
        'stepfun-ai/step3': max_64k,
        'tencent/Hunyuan-A13B-Instruct': max_128k,
        'zai-org/GLM-4.5': max_128k,
        'zai-org/GLM-4.5-Air': max_128k,
        'zai-org/GLM-4.5V': max_64k,
        'zai-org/GLM-4.6': max_200k,
    };

    // Return context size if model found, otherwise default to 32k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_32k;
}

/**
 * Get the maximum context size for the Moonshot model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked If context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getMoonshotMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list) && model_list.length > 0) {
        const modelInfo = model_list.find((record) => record.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
    }

    const contextMap = {
        'moonshot-v1-8k': max_8k,
        'moonshot-v1-32k': max_32k,
        'moonshot-v1-128k': max_128k,
        'moonshot-v1-auto': max_128k,
        'moonshot-v1-8k-vision-preview': max_8k,
        'moonshot-v1-32k-vision-preview': max_32k,
        'moonshot-v1-128k-vision-preview': max_128k,
        'kimi-k2-0711-preview': max_32k,
        'kimi-latest': max_256k,
        'kimi-thinking-preview': max_32k,
        'kimi-k2.5': max_256k,
        'kimi-k2-0905-preview': max_256k,
        'kimi-k2-turbo-preview': max_256k,
        'kimi-k2-thinking': max_256k,
        'kimi-k2-thinking-turbo': max_256k,
        'kimi-k3': max_1mil,
    };

    // Return context size if model found, otherwise default to 32k
    return Object.entries(contextMap).find(([key]) => model.includes(key))?.[1] || max_32k;
}

/**
 * Get the maximum context size for the Fireworks model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getFireworksMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    // First check if model info is available from model_list
    if (Array.isArray(model_list) && model_list.length > 0) {
        const modelInfo = model_list.find((record) => record.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
        if (modelInfo?.context_window) {
            return modelInfo.context_window;
        }
    }

    return max_32k;
}

/**
 * Get the maximum context size for the Chutes model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getChutesMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list)) {
        const modelInfo = model_list.find(m => m.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
    }
    return max_8k;
}

/**
 * Get the maximum context size for the ElectronHub model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getElectronHubMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list)) {
        const modelInfo = model_list.find(m => m.id === model);
        if (modelInfo?.tokens) {
            return modelInfo.tokens;
        }
    }
    return max_128k;
}

/**
 * Get the maximum context size for the NanoGPT model
 * @param {string} model Model identifier
 * @param {boolean} isUnlocked Whether context limits are unlocked
 * @returns {number} Maximum context size in tokens
 */
function getNanoGptMaxContext(model, isUnlocked) {
    if (isUnlocked) {
        return unlocked_max;
    }

    if (Array.isArray(model_list)) {
        const modelInfo = model_list.find(m => m.id === model);
        if (modelInfo?.context_length) {
            return modelInfo.context_length;
        }
    }

    return max_128k;
}

// SillyBunny: tracks the (source, model, unlock) tuple the slider max belongs to so unbound presets only clamp against a matching cap.
let contextCapState = '';
let deferUnboundPresetContextCapDepth = 0;

function getContextCapState() {
    return JSON.stringify([oai_settings.chat_completion_source, getChatCompletionModel() ?? '', isMaxContextUnlockedForSource()]);
}

// SillyBunny: connection profiles run /preset before /model, so defer unbound preset clamping until the target model applies.
export function beginDeferUnboundPresetContextCap() {
    deferUnboundPresetContextCapDepth += 1;
}

export function endDeferUnboundPresetContextCap({ applyFallbackCap = false } = {}) {
    deferUnboundPresetContextCapDepth = Math.max(0, deferUnboundPresetContextCapDepth - 1);
    if (applyFallbackCap && deferUnboundPresetContextCapDepth === 0 && contextCapState === getContextCapState()) {
        applyOpenAIContextMax($('#openai_max_context').attr('max'));
    }
}

function applyOpenAIContextMax(maxContext) {
    const normalizedMaxContext = Number(maxContext) || max_128k;

    $('#openai_max_context').attr('max', normalizedMaxContext);
    oai_settings.openai_max_context = Math.min(normalizedMaxContext, oai_settings.openai_max_context);
    $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
    $('#openai_max_context_counter').attr('max', normalizedMaxContext);
}

function applyConfigurableContextLimit() {
    const maxContextUnlocked = isMaxContextUnlockedForSource(oai_settings);

    if (oai_settings.chat_completion_source === chat_completion_sources.OPENROUTER) {
        if (maxContextUnlocked) {
            applyOpenAIContextMax(unlocked_max);
            // SillyBunny: record the cap state when a preset or unlock toggle applies a known limit so later unbound preset clamping matches.
            contextCapState = getContextCapState();
        } else {
            const model = model_list.find(m => m.id == oai_settings.openrouter_model);
            applyOpenAIContextMax(model?.context_length || max_128k);
            contextCapState = Array.isArray(model_list) && model_list.length > 0 ? getContextCapState() : '';
        }
        calculateOpenRouterCost();
        return true;
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        applyOpenAIContextMax(getNanoGptMaxContext(oai_settings.nanogpt_model, maxContextUnlocked));
        // SillyBunny: record the cap state when unlock is active or models are loaded, and clear it while falling back on an unloaded list.
        contextCapState = (maxContextUnlocked || (Array.isArray(model_list) && model_list.length > 0)) ? getContextCapState() : '';
        return true;
    }

    // SillyBunny: KoboldCpp drops the start of a prompt longer than the context it loaded.
    if (oai_settings.chat_completion_source === chat_completion_sources.KOBOLDCPP) {
        const koboldContext = getKoboldCppChatState()?.contextSize;
        applyOpenAIContextMax(koboldContext ?? unlocked_max);
        contextCapState = koboldContext != null ? getContextCapState() : '';
        return true;
    }

    return false;
}

async function onModelChange() {
    biasCache = undefined;
    let value = String($(this).val() || '');

    // Skip setting the context size for sources that get it from external APIs
    const hasModelsLoaded = Array.isArray(model_list) && model_list.length > 0;
    const maxContextUnlocked = syncMaxContextUnlockedControl(oai_settings);

    if ($(this).is('#claude_model_id')) {
        if (value) {
            oai_settings.claude_model = value;
            $('#model_claude_select').val(value);
        }
    }
    if ($(this).is('#ai21_model_id')) {
        if (value) {
            oai_settings.ai21_model = value;
            $('#model_ai21_select').val(value);
        }
    }
    if ($(this).is('#cohere_model_id')) {
        if (value) {
            oai_settings.cohere_model = value;
            $('#model_cohere_select').val(value);
        }
    }
    if ($(this).is('#perplexity_model_id')) {
        if (value) {
            oai_settings.perplexity_model = value;
            $('#model_perplexity_select').val(value);
        }
    }
    if ($(this).is('#zai_model_id')) {
        if (value) {
            oai_settings.zai_model = value;
            $('#model_zai_select').val(value);
        }
    }
    if ($(this).is('#linkapi_model_id')) {
        if (value) {
            oai_settings.linkapi_model = value;
            $('#model_linkapi_select').val(value);
        }
    }
    if ($(this).is('#vertexai_model_id')) {
        if (value) {
            oai_settings.vertexai_model = value;
            $('#model_vertexai_select').val(value);
        }
    }

    if ($(this).is('#model_claude_select')) {
        if (value.includes('-v')) {
            value = value.replace('-v', '-');
        } else if (value === '' || value === 'claude-2') {
            value = default_settings.claude_model;
        }
        console.log('Claude model changed to', value);
        oai_settings.claude_model = value;
        $('#model_claude_select').val(oai_settings.claude_model);
        $('#claude_model_id').val(value);
    }

    if ($(this).is('#model_openai_select')) {
        console.log('OpenAI model changed to', value);
        oai_settings.openai_model = value;
        // SillyBunny: upstream has no OpenAI model ID search input.
        openAIModelSearch.syncOpenAIInput(value);
        $('#openai_token_limit_parameter').prop('disabled', textCompletionModels.includes(value));
    }

    if ($(this).is('#model_openrouter_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null OR model selected. Ignoring.');
            return;
        }

        console.log('OpenRouter model changed to', value);
        oai_settings.openrouter_model = value;
        syncOpenRouterProvidersForModel(value, '#openrouter_providers_chat');
    }

    if ($(this).is('#model_ai21_select')) {
        if (value === '' || value.startsWith('j2-')) {
            value = 'jamba-large';
            $('#model_ai21_select').val(value);
        }

        console.log('AI21 model changed to', value);
        oai_settings.ai21_model = value;
        $('#ai21_model_id').val(value);
    }

    if ($(this).is('#model_google_select')) {
        if (!value) {
            console.debug('Null Google model selected. Ignoring.');
            return;
        }

        console.log('Google model changed to', value);
        oai_settings.google_model = value;
        // SillyBunny: The manual model field and picker must agree.
        $('#makersuite_model_id').val(value);
    }

    if ($(this).is('#model_vertexai_select')) {
        if (!value) {
            console.debug('Null Vertex AI model selected. Ignoring.');
            return;
        }

        console.log('Vertex AI model changed to', value);
        oai_settings.vertexai_model = value;
        // SillyBunny: Vertex AI keeps a manual ID outside its picker.
        $('#vertexai_model_id').val(value);
    }

    if ($(this).is('#model_mistralai_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null MistralAI model selected. Ignoring.');
            return;
        }
        console.log('MistralAI model changed to', value);
        oai_settings.mistralai_model = value;
        $('#model_mistralai_select').val(oai_settings.mistralai_model);
    }

    if ($(this).is('#model_cohere_select')) {
        console.log('Cohere model changed to', value);
        oai_settings.cohere_model = value;
        $('#cohere_model_id').val(value);
    }

    if ($(this).is('#model_perplexity_select')) {
        console.log('Perplexity model changed to', value);
        oai_settings.perplexity_model = value;
        $('#perplexity_model_id').val(value);
    }

    if ($(this).is('#model_groq_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null Groq model selected. Ignoring.');
            return;
        }
        console.log('Groq model changed to', value);
        oai_settings.groq_model = value;
    }

    if ($(this).is('#model_siliconflow_select')) {
        if (!value) {
            console.debug('Null SiliconFlow model selected. Ignoring.');
            return;
        }
        console.log('SiliconFlow model changed to', value);
        oai_settings.siliconflow_model = value;
    }

    if ($(this).is('#model_minimax_select')) {
        if (!value) {
            console.debug('Null MiniMax model selected. Ignoring.');
            return;
        }
        console.log('MiniMax model changed to', value);
        oai_settings.minimax_model = value;
    }

    if ($(this).is('#model_electronhub_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null ElectronHub model selected. Ignoring.');
            return;
        }
        console.log('ElectronHub model changed to', value);
        oai_settings.electronhub_model = value;
    }

    if ($(this).is('#model_chutes_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null Chutes model selected. Ignoring.');
            return;
        }
        console.log('Chutes model changed to', value);
        oai_settings.chutes_model = value;
    }

    if ($(this).is('#model_nanogpt_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null NanoGPT model selected. Ignoring.');
            return;
        }

        console.log('NanoGPT model changed to', value);
        oai_settings.nanogpt_model = value;
        syncNanoGptProvidersForModel(value, '#nanogpt_allowed_providers');
        updateNanoGptServiceTierControl();
    }

    if ($(this).is('#model_workers_ai_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null Workers AI model selected. Ignoring.');
            return;
        }
        console.log('Workers AI model changed to', value);
        oai_settings.workers_ai_model = value;
    }

    if ($(this).is('#model_deepseek_select')) {
        if (!value) {
            console.debug('Null DeepSeek model selected. Ignoring.');
            return;
        }

        console.log('DeepSeek model changed to', value);
        oai_settings.deepseek_model = value;
    }

    if (value && $(this).is('#model_custom_select') && value !== oai_settings.custom_model) {
        console.log('Custom model changed to', value);
        oai_settings.custom_model = value;
        $('#custom_model_id').val(value).trigger('input');
    }

    if (value && $(this).is('#model_pollinations_select')) {
        console.log('Pollinations model changed to', value);
        oai_settings.pollinations_model = value;
    }

    if ($(this).is('#model_aimlapi_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null AI/ML model selected. Ignoring.');
            return;
        }
        console.log('AI/ML model changed to', value);
        oai_settings.aimlapi_model = value;
    }

    if ($(this).is('#model_xai_select')) {
        if (!value) {
            console.debug('Null XAI model selected. Ignoring.');
            return;
        }
        console.log('XAI model changed to', value);
        oai_settings.xai_model = value;
    }

    if ($(this).is('#model_moonshot_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null Moonshot model selected. Ignoring.');
            return;
        }
        console.log('Moonshot model changed to', value);
        oai_settings.moonshot_model = value;
    }

    if ($(this).is('#model_fireworks_select')) {
        if (!value || !hasModelsLoaded) {
            console.debug('Null Fireworks model selected. Ignoring.');
            return;
        }
        console.log('Fireworks model changed to', value);
        oai_settings.fireworks_model = value;
    }

    if ($(this).is('#model_cometapi_select')) {
        if (!value) {
            console.debug('Null CometAPI model selected. Ignoring.');
            return;
        }
        console.log('CometAPI model changed to', value);
        oai_settings.cometapi_model = value;
    }

    if ($(this).is('#azure_openai_model')) {
        if (!value) {
            console.debug('Null Azure OpenAI model selected. Ignoring.');
            return;
        }
        oai_settings.azure_openai_model = value;
    }

    if ($(this).is('#model_zai_select')) {
        console.log('ZAI model changed to', value);
        oai_settings.zai_model = value;
        $('#zai_model_id').val(value);
    }

    if (value && $(this).is('#model_linkapi_select')) {
        console.log('LinkAPI model changed to', value);
        oai_settings.linkapi_model = value;
        $('#linkapi_model_id').val(value);
    }

    // SillyBunny: the Interactions source uses the AI Studio models, so it takes their context caps. Without a cap, the
    // slider keeps the maximum of the previous source or of the page.
    if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.GEMINI_INTERACTIONS, chat_completion_sources.VERTEXAI].includes(oai_settings.chat_completion_source)) {
        $('#openai_max_context').attr('max', getGeminiMaxContext(value, maxContextUnlocked));
        const makersuite_max_temp = getGeminiMaxTemp(value);
        oai_settings.temp_openai = Math.min(makersuite_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', makersuite_max_temp).val(oai_settings.temp_openai).trigger('input');
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.OPENROUTER) {
        applyConfigurableContextLimit();

        if (value && (value.includes('claude') || value.includes('palm-2'))) {
            oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
            $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
        } else {
            oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
            $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
        }
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CLAUDE) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (/^claude-(opus-5|sonnet-5|haiku-5|sonnet-4-(?:[5-9]|\d{2,})|opus-4-(?:[6-9]|\d{2,})|fable)/.test(value)) { // SillyBunny: current Claude models with 1M context windows
            $('#openai_max_context').attr('max', max_1mil);
        } else if (/^claude-(3|opus|haiku|sonnet)/.test(value)) {
            $('#openai_max_context').attr('max', max_200k);
        } else {
            $('#openai_max_context').attr('max', max_200k);
        }

        oai_settings.openai_max_context = Math.min(oai_settings.openai_max_context, Number($('#openai_max_context').attr('max')));
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');

        $('#openai_reverse_proxy').attr('placeholder', 'https://api.anthropic.com/v1');

        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if ([chat_completion_sources.AZURE_OPENAI, chat_completion_sources.OPENAI, chat_completion_sources.OPENAI_RESPONSES].includes(oai_settings.chat_completion_source)) {
        $('#openai_max_context').attr('max', getMaxContextOpenAI(value));
        oai_settings.openai_max_context = Math.min(oai_settings.openai_max_context, Number($('#openai_max_context').attr('max')));
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');

        $('#openai_reverse_proxy').attr('placeholder', 'https://api.openai.com/v1');

        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MISTRALAI) {
        const maxContext = getMistralMaxContext(oai_settings.mistralai_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(oai_settings.openai_max_context, Number($('#openai_max_context').attr('max')));
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(mistral_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', mistral_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COHERE) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (['command-light-nightly', 'command-light', 'command'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_4k);
        } else if (oai_settings.cohere_model.includes('command-r') || ['c4ai-aya-23', 'c4ai-aya-expanse-32b', 'command-nightly', 'command-a-vision-07-2025'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_128k);
        } else if (['command-a-03-2025'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_256k);
        } else if (['c4ai-aya-23-8b', 'c4ai-aya-expanse-8b'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_8k);
        } else if (['c4ai-aya-vision-8b', 'c4ai-aya-vision-32b'].includes(oai_settings.cohere_model)) {
            $('#openai_max_context').attr('max', max_16k);
        } else {
            $('#openai_max_context').attr('max', max_4k);
        }
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.PERPLEXITY) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (['sonar', 'sonar-reasoning', 'sonar-reasoning-pro', 'r1-1776'].includes(oai_settings.perplexity_model)) {
            $('#openai_max_context').attr('max', 127000);
        } else if (['sonar-pro'].includes(oai_settings.perplexity_model)) {
            $('#openai_max_context').attr('max', 200000);
        } else if (oai_settings.perplexity_model.includes('llama-3.1')) {
            const isOnline = oai_settings.perplexity_model.includes('online');
            const contextSize = isOnline ? 128 * 1024 - 4000 : 128 * 1024;
            $('#openai_max_context').attr('max', contextSize);
        } else {
            $('#openai_max_context').attr('max', max_128k);
        }
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.GROQ) {
        const maxContext = getGroqMaxContext(oai_settings.groq_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.AI21) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (oai_settings.ai21_model.startsWith('jamba-')) {
            $('#openai_max_context').attr('max', max_256k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CUSTOM) {
        $('#openai_max_context').attr('max', unlocked_max);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.CHUTES) {
        const maxContext = getChutesMaxContext(oai_settings.chutes_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');

        calculateChutesCost();
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.ELECTRONHUB) {
        const maxContext = getElectronHubMaxContext(oai_settings.electronhub_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');

        calculateElectronHubCost();
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.NANOGPT) {
        applyConfigurableContextLimit();
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.WORKERS_AI) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else {
            const model = model_list.find(m => m.id === oai_settings.workers_ai_model);
            const ctxProp = Array.isArray(model?.properties) && model.properties.find(p => p.property_id === 'context_window');
            const contextLength = ctxProp ? Number(ctxProp.value) : max_8k;
            $('#openai_max_context').attr('max', contextLength || max_8k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        // SillyBunny: Workers AI must not inherit another source’s temperature cap.
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MINIMAX) {
        const maxContext = getMiniMaxMaxContext(oai_settings.minimax_model);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.POLLINATIONS) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else {
            $('#openai_max_context').attr('max', max_128k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.DEEPSEEK) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (['deepseek-reasoner', 'deepseek-chat', 'deepseek-v4'].includes(oai_settings.deepseek_model)) {
            $('#openai_max_context').attr('max', max_128k);
        } else if (oai_settings.deepseek_model == 'deepseek-coder') {
            $('#openai_max_context').attr('max', max_16k);
        } else {
            $('#openai_max_context').attr('max', max_64k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COMETAPI) {
        $('#openai_max_context').attr('max', maxContextUnlocked ? unlocked_max : max_128k);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.XAI) {
        if (maxContextUnlocked) {
            $('#openai_max_context').attr('max', unlocked_max);
        } else if (oai_settings.xai_model.includes('grok-2-vision')) {
            $('#openai_max_context').attr('max', max_32k);
        } else if (oai_settings.xai_model.includes('grok-4-fast')) {
            $('#openai_max_context').attr('max', max_2mil);
        } else if (oai_settings.xai_model.includes('grok-4')) {
            $('#openai_max_context').attr('max', max_256k);
        } else if (oai_settings.xai_model.includes('grok-code')) {
            $('#openai_max_context').attr('max', max_256k);
        } else {
            // grok 2 and grok 3
            $('#openai_max_context').attr('max', max_128k);
        }

        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.AIMLAPI) {
        let maxContext;
        if (maxContextUnlocked) {
            maxContext = unlocked_max;
        } else {
            const model = model_list.find(m => m.id === oai_settings.aimlapi_model);
            maxContext = (model?.info?.contextLength ?? model?.context_length) || max_32k;
            console.log('[AI/ML API] Model CTX:', model?.info?.contextLength);
        }

        $('#openai_max_context')
            .prop('max', maxContext)
            .val(Math.min(Number(oai_settings.openai_max_context), maxContext))
            .trigger('input');

        $('#temp_openai')
            .prop('max', oai_max_temp)
            .val(Number(oai_settings.temp_openai))
            .trigger('input');

        oai_settings.openai_max_context = Number($('#openai_max_context').val());
        oai_settings.temp_openai = Number($('#temp_openai').val());
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.COHERE) {
        oai_settings.pres_pen_openai = Math.min(Math.max(0, oai_settings.pres_pen_openai), 1);
        $('#pres_pen_openai').attr('max', 1).attr('min', 0).val(oai_settings.pres_pen_openai).trigger('input');
        oai_settings.freq_pen_openai = Math.min(Math.max(0, oai_settings.freq_pen_openai), 1);
        $('#freq_pen_openai').attr('max', 1).attr('min', 0).val(oai_settings.freq_pen_openai).trigger('input');
    } else {
        $('#pres_pen_openai').attr('max', 2).attr('min', -2).val(oai_settings.pres_pen_openai).trigger('input');
        $('#freq_pen_openai').attr('max', 2).attr('min', -2).val(oai_settings.freq_pen_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.MOONSHOT) {
        const maxContext = getMoonshotMaxContext(oai_settings.moonshot_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.FIREWORKS) {
        const maxContext = getFireworksMaxContext(oai_settings.fireworks_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source === chat_completion_sources.SILICONFLOW) {
        const maxContext = getSiliconflowMaxContext(oai_settings.siliconflow_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(oai_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.ZAI) {
        const maxContext = getZaiMaxContext(oai_settings.zai_model, maxContextUnlocked);
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
        $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
    }

    if (oai_settings.chat_completion_source == chat_completion_sources.LINKAPI) {
        const linkApiFormat = getLinkApiRequestFormat(oai_settings.linkapi_model);
        // Context size follows the underlying model family, not the wire format:
        // bracket-tagged per-request channels route via the OpenAI leg but keep native context.
        const linkApiModelId = String(oai_settings.linkapi_model || '').toLowerCase();
        const maxContext = maxContextUnlocked ? unlocked_max
            : linkApiModelId.includes('gemini') ? max_1mil
                : linkApiModelId.includes('claude') ? max_200k
                    : max_128k;
        $('#openai_max_context').attr('max', maxContext);
        oai_settings.openai_max_context = Math.min(Number($('#openai_max_context').attr('max')), oai_settings.openai_max_context);
        $('#openai_max_context').val(oai_settings.openai_max_context).trigger('input');
        // Anthropic and Gemini relays reject temperatures above 1.0.
        if (linkApiFormat !== 'openai') {
            oai_settings.temp_openai = Math.min(claude_max_temp, oai_settings.temp_openai);
            $('#temp_openai').attr('max', claude_max_temp).val(oai_settings.temp_openai).trigger('input');
        } else {
            $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
        }
    }

    $('#openai_max_context_counter').attr('max', Number($('#openai_max_context').attr('max')));
    // SillyBunny: an unbound preset caps its context at this maximum only while the state matches.
    contextCapState = getContextCapState();

    saveSettingsDebounced();
    updateFeatureSupportFlags();
    updateKimiK3PrefillVisibility();
    updateAdvancedFormattingVisibility();
    // SillyBunny: upstream has no per-source model search controls or favorite star buttons.
    openAIModelSearch.updateOpenAIFavoriteButton();
    openAIModelSearch.refreshSource(oai_settings.chat_completion_source);
    openAIModelSearch.updateSearchFavoriteButtons();
    maybeApplyModelSamplingProfile();
    eventSource.emit(event_types.CHATCOMPLETION_MODEL_CHANGED, value);
}

async function onOpenrouterModelSortChange() {
    await getStatusOpen();
}

async function onChutesModelSortChange() {
    await getStatusOpen();
}

async function onElectronHubModelSortChange() {
    await getStatusOpen();
}

async function onNewPresetClick() {
    const name = await Popup.show.input(t`Preset name:`, t`Hint: Use a character/group name to bind preset to a specific chat.`, oai_settings.preset_settings_openai);

    if (!name) {
        return;
    }

    await saveOpenAIPreset(name, oai_settings);
}

function onReverseProxyInput() {
    oai_settings.reverse_proxy = String($(this).val());
    $('.reverse_proxy_warning').toggle(oai_settings.reverse_proxy != '');
    saveSettingsDebounced();
}

async function onConnectButtonClick(e) {
    e.stopPropagation();
    if (customConnectionTransition) return;
    if (deferStatusCheck()) return; // SillyBunny: a held Connect starts no loading state and saves no typed key.

    /** @type {Object.<string, {key: string, selector: string, proxy?: boolean, keyless?: boolean}>} */
    const apiSourceConfig = {
        [chat_completion_sources.OPENROUTER]: { key: SECRET_KEYS.OPENROUTER, selector: '#api_key_openrouter', proxy: false },
        [chat_completion_sources.MAKERSUITE]: { key: SECRET_KEYS.MAKERSUITE, selector: '#api_key_makersuite', proxy: true },
        [chat_completion_sources.GEMINI_INTERACTIONS]: { key: SECRET_KEYS.MAKERSUITE, selector: '#api_key_makersuite', proxy: true },
        [chat_completion_sources.CLAUDE]: { key: SECRET_KEYS.CLAUDE, selector: '#api_key_claude', proxy: true },
        [chat_completion_sources.OPENAI]: { key: SECRET_KEYS.OPENAI, selector: '#api_key_openai', proxy: true },
        [chat_completion_sources.OPENAI_RESPONSES]: { key: SECRET_KEYS.OPENAI, selector: '#api_key_openai', proxy: true },
        [chat_completion_sources.AI21]: { key: SECRET_KEYS.AI21, selector: '#api_key_ai21', proxy: false },
        [chat_completion_sources.MISTRALAI]: { key: SECRET_KEYS.MISTRALAI, selector: '#api_key_mistralai', proxy: true },
        [chat_completion_sources.CUSTOM]: { key: SECRET_KEYS.CUSTOM, selector: '#api_key_custom', proxy: false, keyless: true },
        [chat_completion_sources.COHERE]: { key: SECRET_KEYS.COHERE, selector: '#api_key_cohere', proxy: false },
        [chat_completion_sources.PERPLEXITY]: { key: SECRET_KEYS.PERPLEXITY, selector: '#api_key_perplexity', proxy: false },
        [chat_completion_sources.GROQ]: { key: SECRET_KEYS.GROQ, selector: '#api_key_groq', proxy: false },
        [chat_completion_sources.SILICONFLOW]: { key: SECRET_KEYS.SILICONFLOW, selector: '#api_key_siliconflow', proxy: false },
        [chat_completion_sources.ELECTRONHUB]: { key: SECRET_KEYS.ELECTRONHUB, selector: '#api_key_electronhub', proxy: false },
        [chat_completion_sources.NANOGPT]: { key: SECRET_KEYS.NANOGPT, selector: '#api_key_nanogpt', proxy: false },
        [chat_completion_sources.DEEPSEEK]: { key: SECRET_KEYS.DEEPSEEK, selector: '#api_key_deepseek', proxy: true },
        [chat_completion_sources.XAI]: { key: SECRET_KEYS.XAI, selector: '#api_key_xai', proxy: true },
        [chat_completion_sources.AIMLAPI]: { key: SECRET_KEYS.AIMLAPI, selector: '#api_key_aimlapi', proxy: false },
        [chat_completion_sources.MOONSHOT]: { key: SECRET_KEYS.MOONSHOT, selector: '#api_key_moonshot', proxy: true },
        [chat_completion_sources.FIREWORKS]: { key: SECRET_KEYS.FIREWORKS, selector: '#api_key_fireworks', proxy: false },
        [chat_completion_sources.COMETAPI]: { key: SECRET_KEYS.COMETAPI, selector: '#api_key_cometapi', proxy: false },
        [chat_completion_sources.AZURE_OPENAI]: { key: SECRET_KEYS.AZURE_OPENAI, selector: '#api_key_azure_openai', proxy: false },
        [chat_completion_sources.ZAI]: { key: SECRET_KEYS.ZAI, selector: '#api_key_zai', proxy: true },
        [chat_completion_sources.CHUTES]: { key: SECRET_KEYS.CHUTES, selector: '#api_key_chutes', proxy: false },
        [chat_completion_sources.POLLINATIONS]: { key: SECRET_KEYS.POLLINATIONS, selector: '#api_key_pollinations', proxy: false, keyless: oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS },
        [chat_completion_sources.WORKERS_AI]: { key: SECRET_KEYS.WORKERS_AI, selector: '#api_key_workers_ai', proxy: false },
        [chat_completion_sources.MINIMAX]: { key: SECRET_KEYS.MINIMAX, selector: '#api_key_minimax', proxy: false },
        [chat_completion_sources.LINKAPI]: { key: SECRET_KEYS.LINKAPI, selector: '#api_key_linkapi', proxy: false },
        // SillyBunny: KoboldCpp needs a key only when it was started with a password.
        [chat_completion_sources.KOBOLDCPP]: { key: SECRET_KEYS.KOBOLDCPP, selector: '#api_key_koboldcpp_chat', proxy: false, keyless: true },
    };

    // Vertex AI Express version - use API key
    if (oai_settings.vertexai_auth_mode === 'express') {
        apiSourceConfig[chat_completion_sources.VERTEXAI] = { key: SECRET_KEYS.VERTEXAI, selector: '#api_key_vertexai', proxy: true };
    }

    // Vertex AI Full version - use service account
    if (oai_settings.chat_completion_source === chat_completion_sources.VERTEXAI && oai_settings.vertexai_auth_mode === 'full') {
        if (!secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
            toastr.error(t`Service Account JSON is required for Vertex AI full version. Please validate and save your Service Account JSON.`);
            return;
        }
    }

    // Other generic configs
    const config = apiSourceConfig[oai_settings.chat_completion_source];
    if (config) {
        const apiKey = String($(config.selector).val()).trim();
        const customEndpointPreset = oai_settings.chat_completion_source === chat_completion_sources.CUSTOM
            && selected_custom_endpoint_preset?.name !== 'None'
            // SillyBunny: a key for an address that was typed over the profile's is not the profile's key.
            && isSameServer(selected_custom_endpoint_preset?.url ?? '', oai_settings.custom_url)
            ? selected_custom_endpoint_preset
            : null;

        // SillyBunny: an explicitly entered key replaces the profile binding; an empty input reuses it.
        if (apiKey.length) {
            const managed = oai_settings.chat_completion_source === chat_completion_sources.CUSTOM && oai_settings.custom_provider_state?.active;
            if (managed) {
                if (managed.auth.mode === 'none') { showCustomProviderError(new Error(t`This setup does not accept a key.`)); return; }
                const revision = customConnectionRevision;
                const endpoint = normalizeCustomEndpoint(oai_settings.custom_url);
                // SillyBunny: names the response with a verb (confirmVerb).
                if (endpoint.startsWith('http:') && !await Popup.show.confirm(t`Send a key over HTTP?`, t`This API root is not encrypted. Only approve it on a trusted local network.`, confirmVerb(t`Send`))) return;
                const id = await writeSecret(config.key, apiKey, undefined, { activate: false });
                if (!id) { showCustomProviderError(new Error(t`Could not save the connection key.`)); return; }
                if (revision !== customConnectionRevision) return;
                managed.credential = validateCustomSnapshot({ ...captureCurrentCustomConnection(), credential: { mode: 'reference', key: config.key, id, endpoint } }).credential;
                customConnectionChanged('edit', { invalidateStatus: true, clearKey: true });
            } else {
                const secretId = await writeSecret(config.key, apiKey);
                if (customEndpointPreset) {
                    if (!secretId) {
                        return;
                    }
                    customEndpointPreset.secretId = secretId;
                    customEndpointPreset.key = '';
                    if (customEndpointPreset === selected_custom_endpoint_preset) {
                        updateCustomEndpointKeyInput(customEndpointPreset, '');
                    }
                    if (await saveSettings(0, { returnResult: true }) !== true) {
                        return;
                    }
                }
            }
        }

        if (!secret_state[config.key] && (!config.proxy || !oai_settings.reverse_proxy) && !config.keyless) {
            // SillyBunny: an empty key gets an answer, but only for a real click, because auto-connect
            // and profile changes click this button through jQuery's trigger(), which has no originalEvent. A keyboard
            // click made with element.click() has one but is not trusted, so isTrusted would silence it.
            if (e.originalEvent) {
                flagMissingKey(document.querySelector(config.selector));
            } else {
                console.log(`No secret key saved for ${oai_settings.chat_completion_source}`);
            }
            return;
        }
    }

    startStatusLoading();
    saveSettingsDebounced();
    await getStatusOpen();
}

function toggleChatCompletionForms() {
    if (oai_settings.chat_completion_source == chat_completion_sources.CLAUDE) {
        $('#model_claude_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.OPENAI || oai_settings.chat_completion_source == chat_completion_sources.OPENAI_RESPONSES) {
        // SillyBunny: upstream does not rebuild OpenAI favorites and external optgroups on source switch.
        openAIModelSearch.rebuildOpenAISelect();
        if (oai_settings.show_external_models && (!Array.isArray(model_list) || model_list.length == 0)) {
            const hasSelectedModel = $('#model_openai_select').find(`option[value="${CSS.escape(oai_settings.openai_model)}"]`).length > 0;
            if (hasSelectedModel) {
                $('#model_openai_select').trigger('change');
            }
        } else {
            $('#model_openai_select').trigger('change');
        }
    } else if ([chat_completion_sources.MAKERSUITE, chat_completion_sources.GEMINI_INTERACTIONS].includes(oai_settings.chat_completion_source)) {
        // SillyBunny: the Interactions source shares the AI Studio model search picker.
        openAIModelSearch.refreshSource(chat_completion_sources.MAKERSUITE);
        $('#model_google_select').val(oai_settings.google_model).trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.VERTEXAI) {
        // Enable the selected mode's options before reading the model from the dropdown.
        onVertexAIAuthModeChange.call($('#vertexai_auth_mode')[0]);
        $('#model_vertexai_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.OPENROUTER) {
        $('#model_openrouter_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.AI21) {
        $('#model_ai21_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.MISTRALAI) {
        $('#model_mistralai_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.COHERE) {
        $('#model_cohere_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.PERPLEXITY) {
        $('#model_perplexity_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.GROQ) {
        $('#model_groq_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.CHUTES) {
        $('#model_chutes_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.SILICONFLOW) {
        $('#model_siliconflow_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.MINIMAX) {
        $('#model_minimax_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.ELECTRONHUB) {
        $('#model_electronhub_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.NANOGPT) {
        $('#model_nanogpt_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.CUSTOM) {
        syncCustomModelSelect();
        $('#model_custom_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.DEEPSEEK) {
        $('#model_deepseek_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.AIMLAPI) {
        $('#model_aimlapi_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.XAI) {
        $('#model_xai_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.POLLINATIONS) {
        $('#pollinations_key_section').toggle(oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.AUTHENTICATED);
        $('#model_pollinations_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.MOONSHOT) {
        $('#model_moonshot_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.FIREWORKS) {
        $('#model_fireworks_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.COMETAPI) {
        $('#model_cometapi_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.AZURE_OPENAI) {
        $('#azure_openai_model').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.ZAI) {
        $('#model_zai_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.WORKERS_AI) {
        $('#model_workers_ai_select').trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.LINKAPI) {
        // SillyBunny: populate Current/dynamic options before triggering change so linkapi_model is selectable immediately.
        openAIModelSearch.refreshSource(chat_completion_sources.LINKAPI);
        $('#linkapi_model_id').val(oai_settings.linkapi_model);
        $('#model_linkapi_select').val(oai_settings.linkapi_model).trigger('change');
    } else if (oai_settings.chat_completion_source == chat_completion_sources.KOBOLDCPP) {
        // SillyBunny: KoboldCpp has no model setting whose change handler would reset the temperature and penalty limits.
        $('#temp_openai').attr('max', oai_max_temp).val(oai_settings.temp_openai).trigger('input');
        $('#pres_pen_openai').attr('max', 2).attr('min', -2).val(oai_settings.pres_pen_openai).trigger('input');
        $('#freq_pen_openai').attr('max', 2).attr('min', -2).val(oai_settings.freq_pen_openai).trigger('input');
    }

    $('[data-source]').each(function () {
        // SillyBunny: the shared Sampling tab shows every sampler for every provider
        // (sillybunny-tabs.js SB_SAMPLER_REGISTRY); unsupported values are ignored by the provider.
        if (this.hasAttribute('data-sb-sampler-ungated')) {
            $(this).show();
            return;
        }

        const mode = $(this).data('source-mode');
        const validSources = $(this).data('source').split(',');
        const effectiveSource = oai_settings.chat_completion_source === chat_completion_sources.OPENAI_RESPONSES
            ? chat_completion_sources.OPENAI
            : oai_settings.chat_completion_source === chat_completion_sources.GEMINI_INTERACTIONS
                ? chat_completion_sources.MAKERSUITE
                : oai_settings.chat_completion_source;
        const matchesSource = validSources.includes(oai_settings.chat_completion_source) || validSources.includes(effectiveSource);
        $(this).toggle(mode !== 'except' ? matchesSource : !matchesSource);
    });

    applyCustomProviderControls();
    setToolReasoningControls();
    updateAdvancedFormattingVisibility();
    updateKimiK3PrefillVisibility();
    updateOpenAISettingsGroupVisibility();
    // SillyBunny: upstream has no OpenAI favorite toggle to resync after form changes.
    openAIModelSearch.updateOpenAIFavoriteButton();
    renderAdditionalParametersSummary();
}

/**
 * The input of each control a Custom provider may show or hide. The control's block is its closest data-source element.
 * @type {Record<import('./custom-providers.js').CustomProviderControl, string>}
 */
const CUSTOM_PROVIDER_CONTROL_INPUTS = {
    temperature: '#temp_openai', top_p: '#top_p_openai', top_k: '#top_k_openai', top_a: '#top_a_openai', min_p: '#min_p_openai',
    repetition_penalty: '#repetition_penalty_openai', frequency_penalty: '#freq_pen_openai', presence_penalty: '#pres_pen_openai',
    seed: '#seed_openai', n: '#n_openai', logit_bias: '#openai_logit_bias_preset', reasoning_effort: '#openai_reasoning_effort',
    verbosity: '#openai_verbosity', show_thoughts: '#openai_show_thoughts', function_calling: '#openai_function_calling',
    web_search: '#openai_enable_web_search', inline_media: '#openai_media_inlining', inline_image_quality: '#openai_inline_image_quality',
    request_images: '#openai_request_images', system_prompt: '#use_sysprompt',
};

/**
 * Gets the ID of the named Custom provider that is the selected connection.
 * @returns {string|null} Provider ID, or null for Manual and for every other source or API
 */
export function getActiveCustomProviderId() {
    if (main_api !== 'openai' || oai_settings.chat_completion_source !== chat_completion_sources.CUSTOM) return null;
    return oai_settings.custom_provider_state?.active?.provider?.id ?? null;
}

/**
 * Shows and hides the controls a selected Custom provider declared, on top of what the Custom source shows by default.
 * Everything a provider did not name keeps the visibility its data-source attribute gives it.
 */
function applyCustomProviderControls() {
    const controls = getCustomProvider(getActiveCustomProviderId())?.controls;
    for (const name of CUSTOM_PROVIDER_CONTROLS) {
        const block = $(CUSTOM_PROVIDER_CONTROL_INPUTS[name]).closest('[data-source]');
        if (!block.length) continue;
        // SillyBunny: the Responses and Interactions forms share their parent source's controls.
        const source = oai_settings.chat_completion_source;
        const sources = String(block.data('source')).split(',');
        const matchesSource = sources.includes(source) || (source === chat_completion_sources.OPENAI_RESPONSES && sources.includes(chat_completion_sources.OPENAI))
            || (source === chat_completion_sources.GEMINI_INTERACTIONS && sources.includes(chat_completion_sources.MAKERSUITE));
        let visible = block.data('source-mode') !== 'except' ? matchesSource : !matchesSource;
        if (controls?.hide?.includes(name)) visible = false;
        if (controls?.show?.includes(name)) visible = true;
        block.toggle(visible);
    }
}

async function testApiConnection() {
    // Check if the previous request is still in progress
    if (is_send_press) {
        toastr.info(t`Please wait for the previous request to complete.`);
        return;
    }

    try {
        const reply = await sendOpenAIRequest('quiet', [{ 'role': 'user', 'content': 'Hi' }], new AbortController().signal);
        console.log(reply);
        toastr.success(t`API connection successful!`);
    } catch (err) {
        toastr.error(t`Could not get a reply from API. Check your connection settings / API key and try again.`);
    }
}

export function reconnectOpenAi() {
    if (customConnectionTransition) return;
    if (main_api == 'openai') {
        setOnlineStatus('no_connection');
        resultCheckStatus();
        $('#api_button_openai').trigger('click');
    }
}

function onProxyAccessKeyShowClick() {
    $('#openai_proxy_access_key').toggleClass('masked-secret');
    $(this).toggleClass('fa-eye-slash fa-eye');
}

/** The three additional parameter fields of a connection. Each one holds YAML text. */
export const ADDITIONAL_PARAMETER_FIELDS = Object.freeze(['include_body', 'exclude_body', 'include_headers']);

/**
 * Gets the additional parameters of a Chat Completion source.
 * SillyBunny: KoboldCpp has a separate YAML store so it never inherits Manual headers.
 * Custom and KoboldCpp keep their own settings; every other source has an entry in `additional_parameters`.
 * @param {object} [settings] Chat Completion settings
 * @param {string} [source] Chat Completion source, defaults to the selected one
 * @returns {{include_body: string, exclude_body: string, include_headers: string}} YAML text per field, empty if unset
 */
export function getAdditionalParameters(settings = oai_settings, source = settings.chat_completion_source) {
    const stored = source === chat_completion_sources.KOBOLDCPP
        ? { include_body: settings.koboldcpp_include_body, exclude_body: settings.koboldcpp_exclude_body, include_headers: settings.koboldcpp_include_headers }
        : source === chat_completion_sources.CUSTOM
            ? { include_body: settings.custom_include_body, exclude_body: settings.custom_exclude_body, include_headers: settings.custom_include_headers }
            : settings.additional_parameters?.[source];
    return {
        include_body: String(stored?.include_body ?? ''),
        exclude_body: String(stored?.exclude_body ?? ''),
        include_headers: String(stored?.include_headers ?? ''),
    };
}

/**
 * Sets the additional parameters of a Chat Completion source. Fields that are not passed keep their value.
 * @param {{include_body?: string, exclude_body?: string, include_headers?: string}} values YAML text per field
 * @param {string} [source] Chat Completion source, defaults to the selected one
 */
export function setAdditionalParameters(values, source = oai_settings.chat_completion_source) {
    const next = { ...getAdditionalParameters(oai_settings, source) };
    for (const field of ADDITIONAL_PARAMETER_FIELDS) {
        if (values[field] !== undefined) next[field] = String(values[field] ?? '');
    }

    if (source === chat_completion_sources.CUSTOM) {
        for (const field of ADDITIONAL_PARAMETER_FIELDS) {
            const key = `custom_${field}`;
            if (oai_settings[key] === next[field]) continue;
            oai_settings[key] = next[field];
            // SillyBunny: a named setup must never edit the remembered Manual endpoint.
            if (selected_custom_endpoint_preset && selected_custom_endpoint_preset.name !== 'None' && !oai_settings.custom_provider_state?.active?.provider) {
                selected_custom_endpoint_preset[key] = next[field];
            }
            customConnectionEdited(key);
        }
    } else if (source === chat_completion_sources.KOBOLDCPP) {
        for (const field of ADDITIONAL_PARAMETER_FIELDS) oai_settings[`koboldcpp_${field}`] = next[field];
    } else {
        if (!oai_settings.additional_parameters || typeof oai_settings.additional_parameters !== 'object') oai_settings.additional_parameters = {};
        if (Object.values(next).some(Boolean)) {
            oai_settings.additional_parameters[source] = next;
        } else {
            delete oai_settings.additional_parameters[source];
        }
    }

    renderAdditionalParametersSummary();
    saveSettingsDebounced();
}

/**
 * Counts what a set of additional parameters does, for display.
 * @param {{include_body: string, exclude_body: string, include_headers: string}} parameters YAML text per field
 * @returns {{added: number, removed: number, headers: number, invalid: string[]}} Counts, and the fields that are not valid YAML
 */
export function countAdditionalParameters(parameters) {
    const result = { added: 0, removed: 0, headers: 0, invalid: [] };
    const parse = (field) => {
        const text = parameters[field];
        if (!text.trim()) return undefined;
        try {
            return yaml.parse(text);
        } catch {
            result.invalid.push(field);
            return undefined;
        }
    };
    const countKeys = (value) => (Array.isArray(value) ? value : [value])
        .filter(item => item && typeof item === 'object' && !Array.isArray(item))
        .reduce((count, item) => count + Object.keys(item).length, 0);

    result.added = countKeys(parse('include_body'));
    const removed = parse('exclude_body');
    result.removed = Array.isArray(removed) ? removed.length : removed && typeof removed === 'object' ? Object.keys(removed).length : typeof removed === 'string' ? 1 : 0;
    result.headers = countKeys(parse('include_headers'));
    return result;
}

/**
 * Shows on the connection panel whether the selected source has additional parameters, without opening the dialog.
 * A screenshot of the panel is then enough to see that a connection sends something of its own.
 */
export function renderAdditionalParametersSummary() {
    const button = document.getElementById('customize_additional_parameters');
    const summary = document.getElementById('additional_parameters_summary');
    if (!button || !summary) return;

    const counts = countAdditionalParameters(getAdditionalParameters());
    const total = counts.added + counts.removed + counts.headers;
    const active = total > 0 || counts.invalid.length > 0;

    button.classList.toggle('additional_parameters_active', active);
    const badge = button.querySelector('.additional_parameters_count');
    if (badge) badge.textContent = active ? String(total) : '';

    const parts = [];
    if (counts.added) parts.push(t`body added: ${counts.added}`);
    if (counts.removed) parts.push(t`body removed: ${counts.removed}`);
    if (counts.headers) parts.push(t`headers: ${counts.headers}`);
    if (counts.invalid.length) parts.push(t`invalid YAML, ignored`);
    summary.textContent = active ? t`Additional parameters:` + ' ' + parts.join(', ') : '';
    summary.classList.toggle('displayNone', !active);
}

async function onCustomizeParametersClick() {
    const source = oai_settings.chat_completion_source;
    const template = $(await renderTemplateAsync('customEndpointAdditionalParameters'));
    const sourceName = $(`#chat_completion_source option[value="${source}"]`).first().text() || source;
    template.find('#additional_parameters_source').text(source === chat_completion_sources.CUSTOM ? $('#chat_completion_source option:selected').text() || sourceName : sourceName);

    // SillyBunny: rebind stale editor text instead of saving it to a different endpoint.
    let endpoint = selected_custom_endpoint_preset;
    let setup = oai_settings.custom_provider_state?.active;
    const current = getAdditionalParameters(oai_settings, source);
    for (const field of ADDITIONAL_PARAMETER_FIELDS) {
        template.find(`#custom_${field}`).val(current[field]).on('input', function () {
            if (source === chat_completion_sources.CUSTOM && (endpoint !== selected_custom_endpoint_preset || setup !== oai_settings.custom_provider_state?.active)) {
                endpoint = selected_custom_endpoint_preset;
                setup = oai_settings.custom_provider_state?.active;
                const next = getAdditionalParameters(oai_settings, source);
                for (const key of ADDITIONAL_PARAMETER_FIELDS) template.find(`#custom_${key}`).val(next[key]);
                return;
            }
            setAdditionalParameters({ [field]: String($(this).val()) }, source);
        });
    }
    if (source !== chat_completion_sources.CUSTOM) {
        template.find('#custom_reasoning_preset').closest('.flex1').remove();
    } else {
        bindCustomReasoningFields(template);
    }

    // SillyBunny: load the Window adapter on demand and preserve YAML whitespace while the shared Window body owns scrolling.
    const adapter = await importOrReport(import('./sillybunny-editor/adapters/window-content-dialogs.js'), 'the dialog');
    if (!adapter) return;
    const { customEndpointParametersOptions } = adapter;
    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true, large: true, ...customEndpointParametersOptions(template) });
}

function bindCustomReasoningFields(template) {
    const syncCustomReasoningPopup = () => {
        template.find('#custom_reasoning_preset').val(oai_settings.custom_reasoning_preset);
        template.find('#custom_reasoning_param_name').val(oai_settings.custom_reasoning_param_name);
        template.find('#custom_reasoning_param_format').val(oai_settings.custom_reasoning_param_format);
        template.find('#custom_reasoning_enabled_value').val(oai_settings.custom_reasoning_enabled_value);
        template.find('#custom_reasoning_disabled_value').val(oai_settings.custom_reasoning_disabled_value);

        const format = String(oai_settings.custom_reasoning_param_format ?? custom_reasoning_param_formats.OPENAI);
        const showToggleValues = [custom_reasoning_param_formats.STRING, custom_reasoning_param_formats.THINKING_OBJECT].includes(format);
        template.find('.sb-custom-reasoning-toggle-values').toggle(showToggleValues);
    };

    const applyCustomReasoningPreset = (preset, { preserveValues = false } = {}) => {
        setCustomReasoningPreset(preset, { preserveValues });
        syncCustomReasoningPopup();
        saveSettingsDebounced();
    };

    template.find('#custom_reasoning_preset').on('input', function () {
        applyCustomReasoningPreset(String($(this).val()));
    });

    template.find('#custom_reasoning_param_name').on('input', function () {
        oai_settings.custom_reasoning_preset = custom_reasoning_preset_types.CUSTOM;
        oai_settings.custom_reasoning_param_name = String($(this).val()).trim();
        syncCustomReasoningPopup();
        saveSettingsDebounced();
    });

    template.find('#custom_reasoning_param_format').on('input', function () {
        oai_settings.custom_reasoning_preset = custom_reasoning_preset_types.CUSTOM;
        oai_settings.custom_reasoning_param_format = String($(this).val());
        syncCustomReasoningPopup();
        saveSettingsDebounced();
    });

    template.find('#custom_reasoning_enabled_value').on('input', function () {
        oai_settings.custom_reasoning_preset = custom_reasoning_preset_types.CUSTOM;
        oai_settings.custom_reasoning_enabled_value = String($(this).val()).trim();
        syncCustomReasoningPopup();
        saveSettingsDebounced();
    });

    template.find('#custom_reasoning_disabled_value').on('input', function () {
        oai_settings.custom_reasoning_preset = custom_reasoning_preset_types.CUSTOM;
        oai_settings.custom_reasoning_disabled_value = String($(this).val()).trim();
        syncCustomReasoningPopup();
        saveSettingsDebounced();
    });

    syncCustomReasoningPopup();
}

/**
 * Check if the model supports image inlining
 * @returns {boolean} True if the model supports image inlining
 */
export function isImageInliningSupported() {
    if (main_api !== 'openai') {
        return false;
    }

    if (!oai_settings.media_inlining) {
        return false;
    }

    // gultra just isn't being offered as multimodal, thanks google.
    const visionSupportedModels = [
        // OpenAI
        'chatgpt-4o-latest',
        'gpt-4-turbo',
        'gpt-4-vision',
        'gpt-4.1',
        'gpt-4.5-preview',
        'gpt-4o',
        'gpt-6-astra',
        'gpt-6.1-sol',
        'gpt-6.1-terra',
        'gpt-6-sol',
        'gpt-6-luna',
        'gpt-5',
        'o1',
        'o3',
        'o4-mini',
        // Claude
        'claude-3',
        'claude-fable', // SillyBunny: claude-fable-5 vision support
        'claude-opus-5', // SillyBunny: claude-opus-5 vision support
        'claude-sonnet-5', // SillyBunny: claude-sonnet-5 vision support
        'claude-haiku-5',
        'claude-opus-4',
        'claude-sonnet-4',
        'claude-haiku-4',
        // Cohere
        'c4ai-aya-vision',
        'command-a-vision',
        // Google AI Studio
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemini-nano-banana', // SillyBunny: Nano Banana vision support
        'gemini-exp-1206',
        'learnlm',
        'gemini-robotics',
        // MistralAI
        'mistral-small-2503',
        'mistral-small-2506',
        'mistral-small-latest',
        'mistral-medium-latest',
        'mistral-medium-2505',
        'mistral-medium-2508',
        'pixtral',
        // xAI (Grok)
        'grok-4',
        'grok-2-vision',
        // Moonshot
        'moonshot-v1-8k-vision-preview',
        'moonshot-v1-32k-vision-preview',
        'moonshot-v1-128k-vision-preview',
        'kimi-k2.5',
        'kimi-latest',
        // DeepSeek
        'deepseek-v4-flash-vision-exp',
        'deepseek-flash',
        'deepseek-v4-flash',
        // Z.AI (GLM)
        'glm-5.4',
        'glm-5.3-flash',
        // SillyBunny: GLM vision variants do not all share the same prefix.
        'glm-5v-turbo',
        'glm-4.5v',
        'glm-4.6v',
        'autoglm-phone',
        // SiliconFlow
        'Qwen/Qwen3-VL-32B-Instruct',
        'Qwen/Qwen3-VL-8B-Instruct',
        'Qwen/Qwen3-VL-235B-A22B-Instruct',
        'Qwen/Qwen3-VL-30B-A3B-Instruct',
        'zai-org/GLM-4.5V',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.OPENAI_RESPONSES:
        case chat_completion_sources.AZURE_OPENAI: {
            const modelToCheck = oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI
                ? oai_settings.azure_openai_model
                : oai_settings.openai_model;
            return visionSupportedModels.some(model =>
                modelToCheck.includes(model)
                && ['gpt-4-turbo-preview', 'o1-mini', 'o3-mini'].some(x => !modelToCheck.includes(x)),
            );
        }
        case chat_completion_sources.MAKERSUITE:
            return visionSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.GEMINI_INTERACTIONS:
            return visionSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return visionSupportedModels.some(model => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.CLAUDE:
            return visionSupportedModels.some(model => oai_settings.claude_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.openrouter_model)?.architecture?.input_modalities?.includes('image'));
        case chat_completion_sources.CUSTOM:
            return true;
        // SillyBunny: KoboldCpp reads images only with a vision projector loaded.
        case chat_completion_sources.KOBOLDCPP:
            return getKoboldCppChatState()?.vision === true;
        case chat_completion_sources.MISTRALAI:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.mistralai_model)?.capabilities?.vision);
        case chat_completion_sources.COHERE:
            return visionSupportedModels.some(model => oai_settings.cohere_model.includes(model));
        case chat_completion_sources.MINIMAX:
            return oai_settings.minimax_model === 'MiniMax-M3';
        case chat_completion_sources.XAI:
            // TODO: xAI's /models endpoint doesn't return modality info
            return visionSupportedModels.some(model => oai_settings.xai_model.includes(model));
        case chat_completion_sources.AIMLAPI:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.aimlapi_model)?.features?.includes('openai/chat-completion.vision'));
        case chat_completion_sources.CHUTES:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.chutes_model)?.input_modalities?.includes('image'));
        case chat_completion_sources.ELECTRONHUB:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.electronhub_model)?.metadata?.vision);
        case chat_completion_sources.POLLINATIONS:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.pollinations_model)?.input_modalities?.includes('image'));
        case chat_completion_sources.COMETAPI:
            return true;
        case chat_completion_sources.MOONSHOT:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.moonshot_model)?.supports_image_in);
        case chat_completion_sources.NANOGPT:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.nanogpt_model)?.capabilities?.vision);
        case chat_completion_sources.ZAI:
            return visionSupportedModels.some(model => oai_settings.zai_model.includes(model));
        case chat_completion_sources.LINKAPI:
            return visionSupportedModels.some(model => oai_settings.linkapi_model.includes(model));
        case chat_completion_sources.SILICONFLOW:
            return visionSupportedModels.some(model => oai_settings.siliconflow_model.includes(model));
        case chat_completion_sources.DEEPSEEK:
            return visionSupportedModels.some(model => oai_settings.deepseek_model.includes(model));
        case chat_completion_sources.WORKERS_AI: {
            const waiModel = Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.workers_ai_model);
            return Boolean(waiModel && Array.isArray(waiModel.properties) && waiModel.properties.some(p => p.property_id === 'vision' && p.value === 'true'));
        }
        case chat_completion_sources.FIREWORKS:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.fireworks_model)?.supports_image_input);
        default:
            return false;
    }
}

/**
 * Check if the model supports video inlining
 * @returns {boolean} True if the model supports video inlining
 */
export function isVideoInliningSupported() {
    if (main_api !== 'openai') {
        return false;
    }

    if (!oai_settings.media_inlining) {
        return false;
    }

    const videoSupportedModels = [
        // Gemini
        'gemini-2.0',
        'gemini-2.5',
        'gemini-exp-1206',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemma-4',
        'gemini-nano-banana', // SillyBunny: Nano Banana video support
        // Z.AI (GLM)
        'glm-5.4',
        'glm-5.3-flash',
        'glm-5v-turbo',
        'glm-4.5v',
        'glm-4.6v',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.MAKERSUITE:
            return videoSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.GEMINI_INTERACTIONS:
            return videoSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return videoSupportedModels.some(model => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.MINIMAX:
            return oai_settings.minimax_model === 'MiniMax-M3';
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.openrouter_model)?.architecture?.input_modalities?.includes('video'));
        case chat_completion_sources.ZAI:
            return videoSupportedModels.some(model => oai_settings.zai_model.includes(model));
        case chat_completion_sources.LINKAPI:
            return videoSupportedModels.some(model => oai_settings.linkapi_model.includes(model));
        default:
            return false;
    }
}

/**
 * Check if the model supports video inlining
 * @returns {boolean} True if the model supports audio inlining
 */
export function isAudioInliningSupported() {
    if (main_api !== 'openai') {
        return false;
    }

    if (!oai_settings.media_inlining) {
        return false;
    }

    const audioSupportedModels = [
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-4',
        'gemini-helium',
        'gemini-exp-1206',
        'gpt-4o-audio',
        'gpt-4o-realtime',
        'gpt-4o-mini-audio',
        'gpt-4o-mini-realtime',
        'gpt-audio',
        'gpt-realtime',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.OPENAI_RESPONSES:
            return audioSupportedModels.some(model => oai_settings.openai_model.includes(model));
        case chat_completion_sources.MAKERSUITE:
            return audioSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.GEMINI_INTERACTIONS:
            return audioSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return audioSupportedModels.some(model => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.openrouter_model)?.architecture?.input_modalities?.includes('audio'));
        case chat_completion_sources.CUSTOM:
            return true;
        // SillyBunny: KoboldCpp reads audio only with an audio projector loaded.
        case chat_completion_sources.KOBOLDCPP:
            return getKoboldCppChatState()?.audio === true;
        default:
            return false;
    }
}

/**
 * Gets the tool-call reasoning forwarding mode.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {string} Reasoning forwarding mode
 */
function getToolReasoningMode(settings = oai_settings) {
    const mode = String(settings.tool_reasoning_mode ?? '');
    if (Object.values(tool_reasoning_modes).includes(mode)) {
        return mode;
    }
    return tool_reasoning_modes.DISABLED;
}

/**
 * Gets the effective tool-call reasoning forwarding mode.
 * Interleaved thinking requires explicit reasoning requests.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {string} Effective reasoning forwarding mode
 */
function getEffectiveToolReasoningMode(settings = oai_settings) {
    if (!shouldRequestReasoning(settings)) {
        return tool_reasoning_modes.DISABLED;
    }

    return getToolReasoningMode(settings);
}

/**
 * Check if the model supports encrypted reasoning signatures.
 * @param {ChatCompletionSettings} settings Settings object to use
 * @returns {boolean} True if reasoning signatures should be included in the request
 */
export function isReasoningSignatureSupported(settings = oai_settings) {
    // If it's Vertex AI or Makersuite, that's OK - convertGooglePrompt() will handle it later
    const isGoogle = [chat_completion_sources.VERTEXAI, chat_completion_sources.MAKERSUITE, chat_completion_sources.GEMINI_INTERACTIONS].includes(settings.chat_completion_source);
    // Need a more crunchy check for OpenRouter: look for Gemini models
    const isOpenRouterGemini = settings.chat_completion_source === chat_completion_sources.OPENROUTER && /google\/gemini/i.test(settings.openrouter_model);
    return isGoogle || isOpenRouterGemini;
}

/**
 * Proxy stuff
 */
export function loadProxyPresets(settings) {
    let proxyPresets = settings.proxies;
    if (!Array.isArray(proxyPresets) || proxyPresets.length === 0) {
        proxyPresets = proxies.map(preset => normalizeProxyPreset(preset));
    } else {
        proxyPresets = proxyPresets.map(preset => normalizeProxyPreset(preset));
    }

    proxies = proxyPresets;
    selected_proxy = normalizeProxyPreset(settings.selected_proxy || selected_proxy);
    if (!proxies.some(preset => preset.name === selected_proxy.name)) {
        proxies.push(selected_proxy);
    }

    $('#openai_proxy_preset').empty();

    for (const preset of proxies) {
        appendProxyPresetOption(preset);
    }
    $('#openai_proxy_preset').val(selected_proxy.name);
    setProxyPreset(selected_proxy.name, selected_proxy.url, selected_proxy.password, selected_proxy.source, { applySource: false, silent: true });
}

function normalizeProxyPreset(preset) {
    return normalizeReverseProxyPreset(preset, { supportedSources: REVERSE_PROXY_SUPPORTED_SOURCES });
}

function getReverseProxySourceLabel(source) {
    return REVERSE_PROXY_SOURCE_LABELS[source] || '';
}

function getReverseProxyPresetOptionText(preset) {
    const normalizedPreset = normalizeProxyPreset(preset);
    const sourceLabel = getReverseProxySourceLabel(normalizedPreset.source);

    return sourceLabel ? `${normalizedPreset.name} [${sourceLabel}]` : normalizedPreset.name;
}

function getProxyPresetOption(name) {
    return $('#openai_proxy_preset option').filter((_, option) => option.value === name);
}

function appendProxyPresetOption(preset) {
    const normalizedPreset = normalizeProxyPreset(preset);
    const option = document.createElement('option');
    option.innerText = getReverseProxyPresetOptionText(normalizedPreset);
    option.value = normalizedPreset.name;
    option.selected = normalizedPreset.name === 'None';
    $('#openai_proxy_preset').append(option);
}

function updateProxyPresetOption(preset) {
    const option = getProxyPresetOption(preset.name);

    if (option.length > 0) {
        option.text(getReverseProxyPresetOptionText(preset));
    } else {
        appendProxyPresetOption(preset);
    }
}

function setProxyPreset(name, url, password, source = '', { applySource = true, silent = false } = {}) {
    const normalizedPreset = normalizeProxyPreset({ name, url, password, source });
    const preset = proxies.find(p => p.name === normalizedPreset.name);
    if (preset) {
        preset.url = normalizedPreset.url;
        preset.password = normalizedPreset.password;
        preset.source = normalizedPreset.source;
        selected_proxy = preset;
    } else {
        let new_proxy = normalizedPreset;
        proxies.push(new_proxy);
        selected_proxy = new_proxy;
    }

    $('#openai_reverse_proxy_name').val(normalizedPreset.name);
    oai_settings.reverse_proxy = normalizedPreset.url;
    $('#openai_reverse_proxy').val(oai_settings.reverse_proxy);
    oai_settings.proxy_password = normalizedPreset.password;
    $('#openai_proxy_access_key').val(oai_settings.proxy_password);
    $('#openai_proxy_source').val(normalizedPreset.source || '');

    const shouldSwitchSource = applySource && normalizedPreset.source && normalizedPreset.source !== oai_settings.chat_completion_source;

    // SillyBunny: when applying a bound preset during settings load (silent), switch the backend
    // and refresh source-dependent UI without triggering a reconnect or the proxy confirmation modal,
    // which would otherwise block the startup loader and freeze the settings panel. See #304 regression.
    if (silent) {
        if (shouldSwitchSource) {
            oai_settings.chat_completion_source = normalizedPreset.source;
            $('#chat_completion_source').val(normalizedPreset.source);
            toggleChatCompletionForms();
        }
        return;
    }

    if (shouldSwitchSource) {
        $('#chat_completion_source').val(normalizedPreset.source).trigger('change');
    } else {
        reconnectOpenAi();
    }
}

function onProxyPresetChange() {
    const value = String($('#openai_proxy_preset').find(':selected').val());
    const selectedPreset = proxies.find(preset => preset.name === value);

    if (selectedPreset) {
        setProxyPreset(selectedPreset.name, selectedPreset.url, selectedPreset.password, selectedPreset.source);
    } else {
        console.error(t`Proxy preset '${value}' not found in proxies array.`);
    }
    saveSettingsDebounced();
}

// SillyBunny: reverse direction of the reverse-proxy backend binding. Selecting a bound preset already
// switches the backend (forward); this keeps the binding two-way by selecting a preset bound to the
// newly chosen backend. Guarded against re-entrancy so it can't feed back into the source change handler.
let isSyncingProxyBinding = false;

/**
 * Selects the reverse proxy preset bound to the given Chat Completion source, when one exists.
 * @param {string} source Chat Completion source value
 */
function syncProxyPresetToBoundSource(source) {
    if (isSyncingProxyBinding) {
        return;
    }
    if (!source || !REVERSE_PROXY_SUPPORTED_SOURCES.includes(source)) {
        return;
    }
    // Already on a preset bound to this source; nothing to switch.
    if (selected_proxy && selected_proxy.name !== 'None' && selected_proxy.source === source) {
        return;
    }
    const boundPreset = proxies.find(preset => preset.name !== 'None' && preset.source === source);
    if (!boundPreset || boundPreset.name === selected_proxy?.name) {
        return;
    }

    isSyncingProxyBinding = true;
    try {
        $('#openai_proxy_preset').val(boundPreset.name);
        // applySource: false avoids re-triggering the source change we are already handling;
        // silent: true applies the proxy URL/password without a redundant reconnect.
        setProxyPreset(boundPreset.name, boundPreset.url, boundPreset.password, boundPreset.source, { applySource: false, silent: true });
        saveSettingsDebounced();
    } finally {
        isSyncingProxyBinding = false;
    }
}

$('#save_proxy').on('click', async function () {
    const presetName = $('#openai_reverse_proxy_name').val();
    const reverseProxy = $('#openai_reverse_proxy').val();
    const proxyPassword = $('#openai_proxy_access_key').val();
    const preset = buildReverseProxyPresetForSave({
        name: presetName,
        url: reverseProxy,
        password: proxyPassword,
        source: $('#openai_proxy_source').val() || '',
    }, { supportedSources: REVERSE_PROXY_SUPPORTED_SOURCES });

    setProxyPreset(preset.name, preset.url, preset.password, preset.source);
    saveSettingsDebounced();
    toastr.success(t`Proxy Saved`);
    updateProxyPresetOption(preset);
    $('#openai_proxy_preset').val(preset.name);
});

$('#delete_proxy').on('click', async function () {
    const presetName = $('#openai_reverse_proxy_name').val();
    const index = proxies.findIndex(preset => preset.name === presetName);

    if (index !== -1) {
        proxies.splice(index, 1);
        getProxyPresetOption(presetName).remove();

        if (proxies.length > 0) {
            const newIndex = Math.max(0, index - 1);
            selected_proxy = proxies[newIndex];
        } else {
            selected_proxy = normalizeProxyPreset({ name: 'None', url: '', password: '', source: '' });
        }

        setProxyPreset(selected_proxy.name, selected_proxy.url, selected_proxy.password, selected_proxy.source);

        saveSettingsDebounced();
        $('#openai_proxy_preset').val(selected_proxy.name);
        toastr.success(t`Proxy Deleted`);
    } else {
        toastr.error(t`Could not find proxy with name '${presetName}'`);
    }
});

/**
 * Custom OpenAI-compatible endpoint profile stuff
 */
export async function loadCustomEndpointPresets(settings) {
    const hasSavedCustomEndpointPresets = Array.isArray(settings.custom_endpoint_presets) && settings.custom_endpoint_presets.length > 0;
    let endpointPresets = settings.custom_endpoint_presets;

    if (!hasSavedCustomEndpointPresets) {
        endpointPresets = custom_endpoint_presets.map(preset => normalizeCustomEndpointPreset(preset));
    } else {
        endpointPresets = endpointPresets.map(preset => normalizeCustomEndpointPreset(preset));
    }

    custom_endpoint_presets = endpointPresets;

    if (!custom_endpoint_presets.some(preset => preset.name === 'None')) {
        custom_endpoint_presets.unshift(normalizeCustomEndpointPreset({ name: 'None' }));
    }

    // SillyBunny: re-resolve the saved selection against the presets array so both point at the same object.
    selected_custom_endpoint_preset = resolveSavedCustomEndpointSelection(custom_endpoint_presets, settings.selected_custom_endpoint_preset);

    // SillyBunny: the live Additional Parameters belong to the selected endpoint profile. A selected profile that
    // stores none takes them, so it keeps them from then on. No other profile takes them, because that would send
    // the headers of one provider to another. The settings save stores the filled values, so this runs once.
    if (!oai_settings.custom_provider_state?.active && fillMissingCustomEndpointParameters(selected_custom_endpoint_preset, oai_settings)) {
        saveSettingsDebounced();
    }

    $('#custom_endpoint_preset').empty();

    for (const preset of custom_endpoint_presets) {
        appendCustomEndpointPresetOption(preset);
    }

    $('#custom_endpoint_preset').val(selected_custom_endpoint_preset?.name || 'None');

    // SillyBunny: 'None' means "use the URL/model typed in the fields"; applying it at load would blank them.
    if (!oai_settings.custom_provider_state?.active && selected_custom_endpoint_preset && selected_custom_endpoint_preset.name !== 'None') {
        // SillyBunny: load-time apply must not rotate or write secrets; requests send secret_id explicitly.
        await setCustomEndpointPreset(
            selected_custom_endpoint_preset.name,
            selected_custom_endpoint_preset.url,
            selected_custom_endpoint_preset.key,
            selected_custom_endpoint_preset.model,
            { secretId: selected_custom_endpoint_preset.secretId, writeKey: false, reconnect: false },
        );
    } else {
        $('#custom_endpoint_preset_name').val('');
    }
}

function getCustomEndpointPresetOption(name) {
    return $('#custom_endpoint_preset option').filter((_, option) => option.value === name);
}

function appendCustomEndpointPresetOption(preset) {
    const normalizedPreset = normalizeCustomEndpointPreset(preset);
    const option = document.createElement('option');
    option.innerText = normalizedPreset.name;
    option.value = normalizedPreset.name;
    option.selected = normalizedPreset.name === 'None';
    $('#custom_endpoint_preset').append(option);
}

function updateCustomEndpointPresetOption(preset) {
    const option = getCustomEndpointPresetOption(preset.name);

    if (option.length > 0) {
        option.text(preset.name);
    } else {
        appendCustomEndpointPresetOption(preset);
    }
}

async function activateCustomEndpointPresetSecret(preset, { forceWrite = false } = {}) {
    if (!preset || preset.name === 'None') {
        return;
    }

    if (preset.secretId && (!forceWrite || !preset.key)) {
        // SillyBunny: rotate to the bound profile secret instead of writing duplicate or accidental empty keys.
        // Skip when it is already active (e.g. a connection profile just rotated it): rotating re-triggers a full API reconnect.
        const isAlreadyActive = secret_state[SECRET_KEYS.CUSTOM]?.some(secret => secret.id === preset.secretId && secret.active);
        if (!isAlreadyActive) {
            await rotateSecret(SECRET_KEYS.CUSTOM, preset.secretId);
        }
        return;
    }

    // SillyBunny: legacy/keyless profiles get a stable per-profile secret id, even when the key is intentionally empty.
    const secretId = await writeSecret(SECRET_KEYS.CUSTOM, preset.key, undefined, { allowEmpty: true });
    if (secretId) {
        preset.secretId = secretId;
    }
}

function updateCustomEndpointKeyInput(preset, key) {
    if (preset?.secretId) {
        // SillyBunny: saved profile secrets are write-only in the UI; avoid replaying stale plaintext copies.
        $('#api_key_custom').val('').attr('placeholder', t`(saved secret)`);
        return;
    }

    $('#api_key_custom').removeAttr('placeholder').val(key);
}

// SillyBunny: connection profiles can rotate CUSTOM secrets without using the endpoint preset dropdown.
// This runs only while a connection profile is applied, and that sets the profile's own Additional Parameters
// afterwards. A new selection therefore takes the Additional Parameters that its endpoint profile stores, so the
// live ones do not stay with the profile that was selected before. A caller outside that application would change
// the live parameters with no profile values to follow.
export function syncCustomEndpointPresetSelectionBySecretId(secretId) {
    if (oai_settings.custom_provider_state?.active?.provider) return false;
    const selection = resolveCustomEndpointSelectionBySecretId(custom_endpoint_presets, selected_custom_endpoint_preset, secretId);
    if (!selection) {
        return false;
    }

    selected_custom_endpoint_preset = selection.preset;
    $('#custom_endpoint_preset').val(selection.preset.name);
    updateCustomEndpointKeyInput(selection.preset, selection.key);
    if (selection.applyParameters) {
        Object.assign(oai_settings, pickCustomEndpointParameters(selection.preset));
        renderAdditionalParametersSummary();
    }
    return true;
}

/**
 * SillyBunny: a profile rollback selects the endpoint profile of the restored tuple again. The endpoint setter would rotate or
 * write its key and reconnect while the rollback still restores the rest.
 * @param {object|null} preset Endpoint profile that was selected before the profile applied
 */
export function restoreCustomEndpointPresetSelection(preset) {
    selected_custom_endpoint_preset = preset;
    $('#custom_endpoint_preset').val(preset?.name || 'None');
    $('#custom_endpoint_preset_name').val(preset && preset.name !== 'None' ? preset.name : '');
    updateCustomEndpointKeyInput(preset, preset?.key ?? '');
}

/** SillyBunny: endpoint setters also rotate keys and replace live fields, which are already resolved in a snapshot. */
export function syncCustomEndpointPresetSelectionForSnapshot(name, snapshot) {
    const endpoint = custom_endpoint_presets.find(item => item.name === name && item.url === snapshot.settings.custom_url);
    selected_custom_endpoint_preset = endpoint ?? custom_endpoint_presets.find(item => item.name === 'None');
    $('#custom_endpoint_preset').val(selected_custom_endpoint_preset?.name || 'None');
    $('#custom_endpoint_preset_name').val(endpoint && name !== 'None' ? name : '');
}

// SillyBunny: endpoint profiles also store the Additional Parameters. Without `parameters` the stored and the live
// values stay as they are, because the live values can differ from the stored ones on purpose, for example when a
// connection profile sets its own.
async function setCustomEndpointPreset(name, url, key, model, { secretId = '', writeKey = true, reconnect = true, parameters = null } = {}) {
    // SillyBunny: an explicit endpoint selection returns Manual to its own key binding.
    if (oai_settings.custom_provider_state?.active?.provider) return;
    if (oai_settings.custom_provider_state?.active) oai_settings.custom_provider_state.active = null;
    const normalizedPreset = normalizeCustomEndpointPreset({ name, url, key, model, secretId, ...pickCustomEndpointParameters(parameters) });
    const parametersToApply = parameters ? pickCustomEndpointParameters(normalizedPreset) : {};
    const { preset, created } = upsertCustomEndpointPreset(custom_endpoint_presets, normalizedPreset, parametersToApply);
    selected_custom_endpoint_preset = preset;
    if (created) {
        appendCustomEndpointPresetOption(preset);
    }

    $('#custom_endpoint_preset_name').val(normalizedPreset.name === 'None' ? '' : normalizedPreset.name);
    oai_settings.custom_url = normalizedPreset.url;
    $('#custom_api_url_text').val(oai_settings.custom_url);
    oai_settings.custom_model = normalizedPreset.model;
    $('#custom_model_id').val(oai_settings.custom_model);
    $('#model_custom_select').val(oai_settings.custom_model);
    // SillyBunny: refresh Custom endpoint favorites and datalist for the selected profile URL.
    openAIModelSearch.refreshSource(chat_completion_sources.CUSTOM);
    Object.assign(oai_settings, parametersToApply);
    if (reconnect) {
        renderAdditionalParametersSummary();
        renderCustomProviderSetup();
    }

    if (writeKey) {
        await activateCustomEndpointPresetSecret(selected_custom_endpoint_preset);
    }
    updateCustomEndpointKeyInput(selected_custom_endpoint_preset, normalizedPreset.key);

    if (reconnect && oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
        reconnectOpenAi();
    }
}

async function onCustomEndpointPresetChange() {
    const value = String($('#custom_endpoint_preset').find(':selected').val());
    const selectedPreset = custom_endpoint_presets.find(preset => preset.name === value);

    if (selectedPreset) {
        await setCustomEndpointPreset(selectedPreset.name, selectedPreset.url, selectedPreset.key, selectedPreset.model, { secretId: selectedPreset.secretId, parameters: selectedPreset });
    } else {
        console.error(t`Custom endpoint profile '${value}' not found in custom endpoint profiles array.`);
    }
    saveSettingsDebounced();
}

$('#save_custom_endpoint').on('click', async function () {
    const presetName = String($('#custom_endpoint_preset_name').val()).trim();
    const keyInputValue = String($('#api_key_custom').val()).trim();

    if (!presetName || presetName === 'None') {
        toastr.error(t`Please enter a name for the endpoint profile`); // SillyBunny: no trailing period, by DESIGN.md
        return;
    }

    const existingPreset = custom_endpoint_presets.find(preset => preset.name === presetName);
    // SillyBunny: a new address does not take the key of the saved one. The active key is for it, once the change of the address has ended.
    const url = String($('#custom_api_url_text').val());
    const keepsKey = Boolean(existingPreset) && !keyInputValue && isSameServer(existingPreset.url, url);
    if (await prepareConnection() === false) return;
    const preset = buildCustomEndpointPresetForSave({
        name: presetName,
        url,
        key: keyInputValue,
        model: $('#custom_model_id').val(),
        secretId: keepsKey ? existingPreset.secretId : '',
        // SillyBunny: Save stores the Additional Parameters in effect, which are the live ones. The selected profile
        // can hold other values when a connection profile set its own.
        ...pickCustomEndpointParameters(oai_settings),
    });

    // Bind the active CUSTOM secret when saving without typing a new key (e.g. picked via the secrets manager)
    const activeSecret = secret_state[SECRET_KEYS.CUSTOM]?.find(s => s.active);
    if (!keyInputValue && !preset.secretId && activeSecret) {
        preset.secretId = activeSecret.id;
    }

    // Write a secret when a key was typed, or mint a stable empty secret for keyless endpoints
    if (keyInputValue || !preset.secretId) {
        const selected = selected_custom_endpoint_preset;
        const selectedSecretId = selected?.secretId;
        await activateCustomEndpointPresetSecret(preset, { forceWrite: true });
        // SillyBunny: the selected endpoint profile takes a key that the user chooses at its server, and this one is for the saved profile only.
        if (selected && selected.name !== preset.name) selected.secretId = selectedSecretId;
        // SillyBunny: a failed secret write must not fall back to the old profile binding.
        if (!preset.secretId) {
            return;
        }
    }

    await setCustomEndpointPreset(preset.name, preset.url, preset.key, preset.model, { secretId: preset.secretId, writeKey: false, parameters: preset });
    // SillyBunny: update selection before yielding to persistence so a later user selection wins.
    updateCustomEndpointPresetOption(preset);
    $('#custom_endpoint_preset').val(preset.name);
    // SillyBunny: persist the new secret binding before a successful Save can be followed by a reload.
    if (await saveSettings(0, { returnResult: true }) !== true) {
        return;
    }
    toastr.success(t`Custom endpoint profile saved`);
});

$('#delete_custom_endpoint').on('click', async function () {
    const presetName = $('#custom_endpoint_preset_name').val();
    const removal = removeCustomEndpointPreset(custom_endpoint_presets, presetName);

    if (removal) {
        getCustomEndpointPresetOption(presetName).remove();
        selected_custom_endpoint_preset = removal.next;

        await setCustomEndpointPreset(
            selected_custom_endpoint_preset.name,
            selected_custom_endpoint_preset.url,
            selected_custom_endpoint_preset.key,
            selected_custom_endpoint_preset.model,
            { secretId: selected_custom_endpoint_preset.secretId, parameters: selected_custom_endpoint_preset },
        );

        saveSettingsDebounced();
        $('#custom_endpoint_preset').val(selected_custom_endpoint_preset.name);
        // SillyBunny: capitalisation by DESIGN.md
        toastr.success(t`Custom endpoint profile deleted`);
    } else {
        toastr.error(t`Could not find custom endpoint profile with name '${presetName}'`);
    }
});

// SillyBunny: connection profiles record the selected Custom endpoint profile by name, like /proxy does for
// reverse proxies. Secret ids are not unique across endpoint profiles (saving one without retyping the key binds it
// to the active secret), so re-selecting by secret alone lands on the first profile that shares it.
async function runCustomEndpointPresetCallback(_, value) {
    if (oai_settings.custom_provider_state?.active?.provider) return '';
    if (!value) {
        return oai_settings.chat_completion_source === chat_completion_sources.CUSTOM
            ? (selected_custom_endpoint_preset?.name || 'None')
            : '';
    }

    const name = String(value).trim();
    const preset = findCustomEndpointPresetByName(custom_endpoint_presets, name);

    if (!preset) {
        toastr.warning(t`Custom endpoint profile '${name}' not found`);
        return '';
    }

    $('#custom_endpoint_preset').val(preset.name);
    await setCustomEndpointPreset(preset.name, preset.url, preset.key, preset.model, { secretId: preset.secretId, parameters: preset });
    saveSettingsDebounced();
    return preset.name;
}

function runProxyCallback(_, value) {
    if (!value) {
        return selected_proxy?.name || '';
    }

    const proxyNames = proxies.map(preset => preset.name);

    // SillyBunny: 'None' is the no-proxy sentinel connection profiles send when they
    // have no proxy configured, but the None preset itself is deletable. Resolve the
    // sentinel exactly — fuzzy search could land on a real proxy — and recreate it
    // silently instead of warning about a preset the user never chose.
    if (value.trim().toLowerCase() === 'none' && !proxyNames.some(name => name.toLowerCase() === 'none')) {
        setProxyPreset('None', '', '', '');
        updateProxyPresetOption(selected_proxy);
        $('#openai_proxy_preset').val(selected_proxy.name);
        saveSettingsDebounced();
        return selected_proxy.name;
    }

    const fuse = new Fuse(proxyNames);
    const result = fuse.search(value);

    if (result.length === 0) {
        toastr.warning(t`Proxy preset '${value}' not found`);
        return '';
    }

    const foundName = result[0].item;
    $('#openai_proxy_preset').val(foundName).trigger('change');
    return foundName;
}

function getSlashCommandStringValue(value) {
    return String(value ?? '');
}

function getSlashCommandBooleanValue(value, commandName) {
    if (isTrueBoolean(value)) {
        return true;
    }

    if (isFalseBoolean(value)) {
        return false;
    }

    throw new Error(t`Invalid value "${value}" for /${commandName}. Use true or false.`);
}

function getSlashCommandEnumValue(value, validValues, commandName) {
    if (!validValues.includes(value)) {
        throw new Error(t`Invalid value "${value}" for /${commandName}. Valid values are: ${validValues.join(', ')}`);
    }

    return value;
}

function hasSlashCommandValue(args, value) {
    return isTrueBoolean(String(args?.force ?? 'false'))
        || args?._hasUnnamedArgument
        || String(value ?? '').trim().length > 0;
}

function syncCustomReasoningSettingControls() {
    $('#custom_reasoning_preset').val(oai_settings.custom_reasoning_preset);
    $('#custom_reasoning_param_name').val(oai_settings.custom_reasoning_param_name);
    $('#custom_reasoning_param_format').val(oai_settings.custom_reasoning_param_format);
    $('#custom_reasoning_enabled_value').val(oai_settings.custom_reasoning_enabled_value);
    $('#custom_reasoning_disabled_value').val(oai_settings.custom_reasoning_disabled_value);

    const format = String(oai_settings.custom_reasoning_param_format ?? custom_reasoning_param_formats.OPENAI);
    const showToggleValues = [custom_reasoning_param_formats.STRING, custom_reasoning_param_formats.THINKING_OBJECT].includes(format);
    $('.sb-custom-reasoning-toggle-values').toggle(showToggleValues);
}

function setCustomReasoningPreset(preset, { preserveValues = false } = {}) {
    oai_settings.custom_reasoning_preset = preset;

    if (preset !== custom_reasoning_preset_types.CUSTOM) {
        const presetConfig = getCustomReasoningPresetConfig(preset);
        oai_settings.custom_reasoning_param_name = presetConfig.paramName;
        oai_settings.custom_reasoning_param_format = presetConfig.format;
        if (!preserveValues) {
            oai_settings.custom_reasoning_enabled_value = presetConfig.enabledValue;
            oai_settings.custom_reasoning_disabled_value = presetConfig.disabledValue;
        }
    }

    syncCustomReasoningSettingControls();
}

function markCustomReasoningPreset() {
    oai_settings.custom_reasoning_preset = custom_reasoning_preset_types.CUSTOM;
    syncCustomReasoningSettingControls();
}

function markCustomReasoningPresetForManualCommand(args) {
    if (!isTrueBoolean(String(args?.quiet ?? 'false'))) {
        markCustomReasoningPreset();
    }
}

function runBooleanChatCompletionSettingCallback(commandName, settingName, selector, onChange = null) {
    return (args, value) => {
        const stringValue = getSlashCommandStringValue(value).trim();
        if (!hasSlashCommandValue(args, value)) {
            return String(Boolean(oai_settings[settingName]));
        }

        oai_settings[settingName] = getSlashCommandBooleanValue(stringValue, commandName);
        $(selector).prop('checked', oai_settings[settingName]);
        onChange?.();
        saveSettingsDebounced();
        return String(oai_settings[settingName]);
    };
}

function runEnumChatCompletionSettingCallback(commandName, settingName, selector, validValues, onChange = null) {
    return (args, value) => {
        const stringValue = getSlashCommandStringValue(value).trim();
        if (!hasSlashCommandValue(args, value)) {
            return getSlashCommandStringValue(oai_settings[settingName]);
        }

        oai_settings[settingName] = getSlashCommandEnumValue(stringValue, validValues, commandName);
        $(selector).val(oai_settings[settingName]);
        onChange?.(args);
        saveSettingsDebounced();
        return getSlashCommandStringValue(oai_settings[settingName]);
    };
}

function runStringChatCompletionSettingCallback(commandName, settingName, selector, onChange = null, validValues = null, normalizeValue = value => value) {
    return (args, value) => {
        if (!hasSlashCommandValue(args, value)) {
            return getSlashCommandStringValue(oai_settings[settingName]);
        }

        const stringValue = normalizeValue(getSlashCommandStringValue(value).trim());
        if (Array.isArray(validValues) && stringValue) {
            getSlashCommandEnumValue(stringValue, validValues, commandName);
        }

        oai_settings[settingName] = stringValue;
        $(selector).val(oai_settings[settingName]);
        onChange?.(args);
        saveSettingsDebounced();
        return getSlashCommandStringValue(oai_settings[settingName]);
    };
}

// SillyBunny: the Custom endpoint additional parameters are YAML, which is indentation-sensitive, so unlike the
// other string settings the value is stored verbatim instead of trimmed.
function runCustomEndpointParameterCallback(customSettingName, selector) {
    return (args, value) => {
        // SillyBunny: KoboldCpp keeps its own Additional Parameters, so its connection profiles record and apply those.
        const settingName = oai_settings.chat_completion_source === chat_completion_sources.KOBOLDCPP
            ? customSettingName.replace(/^custom_/, 'koboldcpp_')
            : customSettingName;

        if (!hasSlashCommandValue(args, value)) {
            return getSlashCommandStringValue(oai_settings[settingName]);
        }

        oai_settings[settingName] = getSlashCommandStringValue(value);
        $(selector).val(oai_settings[settingName]);
        renderAdditionalParametersSummary();
        saveSettingsDebounced();
        return oai_settings[settingName];
    };
}

const REQUEST_IMAGE_RESOLUTION_VALUES = ['', '1K', '2K', '4K'];
const REQUEST_IMAGE_ASPECT_RATIO_VALUES = ['', '1:1', '9:16', '16:9', '3:4', '4:3', '3:2', '2:3', '5:4', '4:5', '21:9'];

function registerChatCompletionProfileSlashCommand({ name, callback, description, typeList = [ARGUMENT_TYPE.STRING], enumList = [], forceEnum = false }) {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name,
        callback,
        returns: t`current value`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'quiet',
                description: t`suppress UI side effects where supported`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description,
                typeList,
                enumList,
                forceEnum,
            }),
        ],
        helpString: `Sets the Chat Completion ${description}. Gets the current value if no argument is provided.`,
    }));
}

function registerChatCompletionProfileSlashCommands() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'service-tier',
        callback: (args, value) => {
            const selector = main_api === 'textgenerationwebui'
                ? ($('#textgen_type').val() === 'openrouter' ? '#openrouter_service_tier_text' : null)
                : main_api === 'openai' && ({ nanogpt: '#nanogpt_service_tier', openrouter: '#openrouter_service_tier_chat' })[oai_settings.chat_completion_source];
            if (!selector) return '';
            if (hasSlashCommandValue(args, value)) {
                const tier = getSlashCommandStringValue(value).trim();
                getSlashCommandEnumValue(tier, ['default', 'flex', 'priority'], 'service-tier');
                $(selector).val(tier === 'default' ? '' : tier).trigger('change');
            }
            return document.querySelector(selector)?.value || 'default';
        },
        returns: t`current value`,
        unnamedArgumentList: [SlashCommandArgument.fromProps({
            description: 'Flex + Priority',
            typeList: [ARGUMENT_TYPE.STRING],
            enumList: ['default', 'flex', 'priority'],
            forceEnum: true,
        })],
        helpString: 'Flex + Priority',
    }));
    registerChatCompletionProfileSlashCommand({
        name: 'request-reasoning',
        callback: runBooleanChatCompletionSettingCallback('request-reasoning', 'show_thoughts', '#openai_show_thoughts', setToolReasoningControls),
        description: 'request model reasoning setting',
        typeList: [ARGUMENT_TYPE.BOOLEAN],
    });
    registerChatCompletionProfileSlashCommand({
        name: 'reasoning-effort',
        callback: runEnumChatCompletionSettingCallback('reasoning-effort', 'reasoning_effort', '#openai_reasoning_effort', Object.values(reasoning_effort_types)),
        description: 'reasoning effort',
        enumList: Object.values(reasoning_effort_types),
        forceEnum: true,
    });
    registerChatCompletionProfileSlashCommand({
        name: 'verbosity',
        callback: runEnumChatCompletionSettingCallback('verbosity', 'verbosity', '#openai_verbosity', Object.values(verbosity_levels)),
        description: 'verbosity',
        enumList: Object.values(verbosity_levels),
        forceEnum: true,
    });
    registerChatCompletionProfileSlashCommand({
        name: 'enable-web-search',
        callback: runBooleanChatCompletionSettingCallback('enable-web-search', 'enable_web_search', '#openai_enable_web_search', calculateOpenRouterCost),
        description: 'web search request setting',
        typeList: [ARGUMENT_TYPE.BOOLEAN],
    });
    registerChatCompletionProfileSlashCommand({
        name: 'request-images',
        callback: runBooleanChatCompletionSettingCallback('request-images', 'request_images', '#openai_request_images'),
        description: 'inline image request setting',
        typeList: [ARGUMENT_TYPE.BOOLEAN],
    });
    registerChatCompletionProfileSlashCommand({
        name: 'request-image-resolution',
        callback: runStringChatCompletionSettingCallback('request-image-resolution', 'request_image_resolution', '#request_image_resolution', null, REQUEST_IMAGE_RESOLUTION_VALUES, value => value.toLowerCase() === 'auto' ? '' : value),
        description: 'requested image resolution',
        enumList: ['auto', ...REQUEST_IMAGE_RESOLUTION_VALUES.filter(Boolean)],
        forceEnum: true,
    });
    registerChatCompletionProfileSlashCommand({
        name: 'request-image-aspect-ratio',
        callback: runStringChatCompletionSettingCallback('request-image-aspect-ratio', 'request_image_aspect_ratio', '#request_image_aspect_ratio', null, REQUEST_IMAGE_ASPECT_RATIO_VALUES, value => value.toLowerCase() === 'auto' ? '' : value),
        description: 'requested image aspect ratio',
        enumList: ['auto', ...REQUEST_IMAGE_ASPECT_RATIO_VALUES.filter(Boolean)],
        forceEnum: true,
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-reasoning-preset',
        callback: runEnumChatCompletionSettingCallback('custom-reasoning-preset', 'custom_reasoning_preset', '#custom_reasoning_preset', Object.values(custom_reasoning_preset_types), () => setCustomReasoningPreset(oai_settings.custom_reasoning_preset)),
        description: 'custom reasoning preset',
        enumList: Object.values(custom_reasoning_preset_types),
        forceEnum: true,
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-reasoning-param-format',
        callback: runEnumChatCompletionSettingCallback('custom-reasoning-param-format', 'custom_reasoning_param_format', '#custom_reasoning_param_format', Object.values(custom_reasoning_param_formats), markCustomReasoningPresetForManualCommand),
        description: 'custom reasoning parameter format',
        enumList: Object.values(custom_reasoning_param_formats),
        forceEnum: true,
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-reasoning-param-name',
        callback: runStringChatCompletionSettingCallback('custom-reasoning-param-name', 'custom_reasoning_param_name', '#custom_reasoning_param_name', markCustomReasoningPresetForManualCommand),
        description: 'custom reasoning parameter name',
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-reasoning-enabled-value',
        callback: runStringChatCompletionSettingCallback('custom-reasoning-enabled-value', 'custom_reasoning_enabled_value', '#custom_reasoning_enabled_value', markCustomReasoningPresetForManualCommand),
        description: 'custom reasoning enabled value',
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-reasoning-disabled-value',
        callback: runStringChatCompletionSettingCallback('custom-reasoning-disabled-value', 'custom_reasoning_disabled_value', '#custom_reasoning_disabled_value', markCustomReasoningPresetForManualCommand),
        description: 'custom reasoning disabled value',
    });
    // SillyBunny: these three commands also save KoboldCpp connection profiles, which keep their own Additional Parameters.
    registerChatCompletionProfileSlashCommand({
        name: 'custom-include-body',
        callback: runCustomEndpointParameterCallback('custom_include_body', '#custom_include_body'),
        description: 'include body parameters (YAML) of the Custom endpoint, or of KoboldCpp while it is selected',
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-exclude-body',
        callback: runCustomEndpointParameterCallback('custom_exclude_body', '#custom_exclude_body'),
        description: 'exclude body parameters (YAML) of the Custom endpoint, or of KoboldCpp while it is selected',
    });
    registerChatCompletionProfileSlashCommand({
        name: 'custom-include-headers',
        callback: runCustomEndpointParameterCallback('custom_include_headers', '#custom_include_headers'),
        description: 'include request headers (YAML) of the Custom endpoint, or of KoboldCpp while it is selected',
    });
}

/**
 * Handle Vertex AI authentication mode change
 */
function onVertexAIAuthModeChange() {
    const authMode = String($(this).val());
    oai_settings.vertexai_auth_mode = authMode;

    $('#vertexai_form [data-mode]').each(function () {
        const mode = $(this).data('mode');
        $(this).toggle(mode === authMode);
        $(this).find('option').toggle(mode === authMode);
        $(this).filter('optgroup').prop('disabled', mode !== authMode);
    });

    const modelSelect = $('#model_vertexai_select');
    const selectedMode = modelSelect.find('option:selected').closest('[data-mode]').data('mode');
    if (selectedMode && selectedMode !== authMode) {
        modelSelect.val(default_settings.vertexai_model).trigger('change');
    }

    saveSettingsDebounced();
}

/**
 * Validate Vertex AI service account JSON
 */
async function onVertexAIValidateServiceAccount() {
    const jsonContent = String($('#vertexai_service_account_json').val()).trim();

    if (!jsonContent) {
        toastr.error(t`Please enter Service Account JSON content`);
        return;
    }

    try {
        const serviceAccount = JSON.parse(jsonContent);
        const requiredFields = ['type', 'project_id', 'private_key', 'client_email', 'client_id'];
        const missingFields = requiredFields.filter(field => !serviceAccount[field]);

        if (missingFields.length > 0) {
            toastr.error(t`Missing required fields: ${missingFields.join(', ')}`);
            updateVertexAIServiceAccountStatus(false, t`Missing fields: ${missingFields.join(', ')}`);
            return;
        }

        if (serviceAccount.type !== 'service_account') {
            toastr.error(t`Invalid service account type. Expected "service_account"`);
            updateVertexAIServiceAccountStatus(false, t`Invalid service account type`);
            return;
        }

        // Save to backend secret storage
        const keyLabel = serviceAccount.client_email || '';
        await writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, jsonContent, keyLabel);

        // Show success status
        updateVertexAIServiceAccountStatus(true, `Project: ${serviceAccount.project_id}, Email: ${serviceAccount.client_email}`);

        toastr.success(t`Service Account JSON is valid and saved securely`);
        saveSettingsDebounced();
    } catch (error) {
        console.error('JSON validation error:', error);
        toastr.error(t`Invalid JSON format`);
        updateVertexAIServiceAccountStatus(false, t`Invalid JSON format`);
    }
}

/**
 * Clear Vertex AI service account JSON
 */
async function onVertexAIClearServiceAccount() {
    $('#vertexai_service_account_json').val('');

    // Clear from backend secret storage
    await writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, '');

    updateVertexAIServiceAccountStatus(false);
    toastr.info(t`Service Account JSON cleared`);
    saveSettingsDebounced();
}

/**
 * Handle Vertex AI service account JSON input change
 */
function onVertexAIServiceAccountJsonChange() {
    const jsonContent = String($(this).val()).trim();

    // Autocomplete has been triggered, don't validate if the input is a UUID
    if (isUuid(jsonContent)) {
        return;
    }

    if (jsonContent) {
        // Auto-validate when content is pasted
        try {
            const serviceAccount = JSON.parse(jsonContent);
            const requiredFields = ['type', 'project_id', 'private_key', 'client_email'];
            const hasAllFields = requiredFields.every(field => serviceAccount[field]);

            if (hasAllFields && serviceAccount.type === 'service_account') {
                updateVertexAIServiceAccountStatus(false, t`JSON appears valid - click "Validate JSON" to save`);
            } else {
                updateVertexAIServiceAccountStatus(false, t`Incomplete or invalid JSON`);
            }
        } catch (error) {
            updateVertexAIServiceAccountStatus(false, t`Invalid JSON format`);
        }
    } else {
        updateVertexAIServiceAccountStatus(false);
    }

    // Don't save settings automatically
    // saveSettingsDebounced();
}

/**
 * Update the Vertex AI service account status display
 * @param {boolean} isValid - Whether the service account is valid
 * @param {string} message - Status message to display
 */
function updateVertexAIServiceAccountStatus(isValid = false, message = '') {
    const statusDiv = $('#vertexai_service_account_status');
    const infoSpan = $('#vertexai_service_account_info');

    // If no explicit message provided, check if we have a saved service account
    if (!message && secret_state[SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT]) {
        isValid = true;
        message = t`Service Account JSON is saved and ready to use`;
    }

    // SillyBunny: escape status messages because callers pass uploaded JSON fields into this HTML slot.
    if (isValid && message) {
        infoSpan.html(`<i class="fa-solid fa-check-circle" style="color: var(--color-primary, var(--sb-accent, var(--SmartThemeQuoteColor)));"></i> ${escapeHtml(message)}`);
        statusDiv.show();
    } else if (!isValid && message) {
        infoSpan.html(`<i class="fa-solid fa-exclamation-triangle" style="color: var(--warning, #ffb46b);"></i> ${escapeHtml(message)}`);
        statusDiv.show();
    } else {
        statusDiv.hide();
    }
}

function updateFeatureSupportFlags() {
    const featureFlags = {
        openai_function_calling_supported: ToolManager.isToolCallingSupported(),
        openai_image_inlining_supported: isImageInliningSupported(),
        openai_video_inlining_supported: isVideoInliningSupported(),
        openai_audio_inlining_supported: isAudioInliningSupported(),
    };

    for (const [key, value] of Object.entries(featureFlags)) {
        const element = document.getElementById(key);
        if (element) {
            element.dataset.ccToggle = String(value ?? false);
        }
    }
}

let customConnectionRevision = 0;
let customConnectionTransition = 0;
let settingsSaveDeferred = false;

/** Longest a transition may hold back settings saves and status updates before it is released for its owner. */
const CUSTOM_CONNECTION_TRANSITION_TIMEOUT = 30000;

/**
 * Suppress connection-dependent requests during a profile's final overlay.
 * @returns {() => void} Release function. Safe to call more than once.
 */
export function beginCustomConnectionTransition() {
    customConnectionTransition++;
    let released = false;
    let timer = null;
    const release = () => {
        if (released) return;
        released = true;
        clearTimeout(timer);
        customConnectionTransition--;
        // A save requested during the transition was held back, not dropped.
        if (customConnectionTransition === 0 && settingsSaveDeferred) {
            settingsSaveDeferred = false;
            saveSettingsDebounced();
        }
    };
    // Settings saves are held back while a transition is open, so one that never ends must not stay open.
    timer = setTimeout(() => {
        console.warn('A Custom connection transition was not released in time. Releasing it so settings can be saved again.');
        release();
    }, CUSTOM_CONNECTION_TRANSITION_TIMEOUT);
    return release;
}

/**
 * Holds a settings save back while a Custom connection transition is open.
 * The save is repeated once the last open transition is released.
 * @returns {boolean} True if the save was held back and the caller should not save now
 */
export function deferSettingsSaveForCustomConnection() {
    if (!customConnectionTransition) return false;
    settingsSaveDeferred = true;
    return true;
}

/** Whether the active Custom tuple is being restored by a Profile. */
export function isCustomConnectionTransition() {
    return customConnectionTransition > 0;
}

/** Reproject a restored tuple after a compositional load or rollback. */
export function refreshCustomConnection() {
    renderCustomProviderSetup();
    // SillyBunny: Rollback can replace YAML without firing any field events.
    renderAdditionalParametersSummary();
    updateSecretDisplay();
}

/** Publish the final tuple after staging has ended; only real connection replacements invalidate discovery. */
export function commitCustomConnection(oldProviderId, reason = 'profile restore') {
    customConnectionChanged(reason, { oldProviderId, invalidateStatus: true, clearModels: true, clearKey: true });
}

/** Connect the committed Chat Completion source once, without submitting pending key input. */
export async function connectChatCompletion() {
    startStatusLoading();
    await getStatusOpen();
}

/**
 * SillyBunny: gets the key of the selected endpoint profile, which is for the server of that profile only. Another address that is typed over it
 * gets the active key.
 * @returns {string} Secret ID, or an empty string
 */
export function getEndpointSecretId() {
    const { url, secretId } = selected_custom_endpoint_preset ?? {};
    return secretId && isSameServer(url, oai_settings.custom_url) ? secretId : '';
}

function currentCustomSecretId() {
    // SillyBunny: the selected endpoint can bind a different secret than the active vault entry.
    const id = getEndpointSecretId() || (secret_state[SECRET_KEYS.CUSTOM]?.find(item => item.active)?.id ?? null);
    // SillyBunny: the No key entry is captured as the ID null, so that a profile still works after that entry is deleted.
    return isNoKeyEntry(secret_state[SECRET_KEYS.CUSTOM]?.find(item => item.id === id)) ? null : id;
}

/** Capture the active tuple for private Profile persistence. */
export function captureCurrentCustomConnection() {
    return captureCustomConnection(oai_settings, currentCustomSecretId());
}

function showCustomProviderError(error) {
    $('#custom_provider_error').text(error.message);
}

function customConnectionChanged(reason, { oldProviderId = oai_settings.custom_provider_state?.active?.provider?.id ?? null, invalidateStatus = false, clearModels = false, clearKey = false } = {}) {
    if (customConnectionTransition) return;
    if (invalidateStatus) {
        customConnectionRevision++;
        cancelStatusCheck();
        $('#custom_provider_error').text('');
        if (main_api === 'openai' && oai_settings.chat_completion_source === 'custom') setOnlineStatus('no_connection');
        resultCheckStatus();
    }
    if (clearModels) {
        model_list = [];
        $('.model_custom_select').empty().append(new Option(t`None`, ''));
    }
    if (clearKey) $('#api_key_custom').val('');
    renderCustomProviderSetup();
    // SillyBunny: Switching a setup can replace YAML without a source change.
    renderAdditionalParametersSummary();
    updateSecretDisplay();
    updateFeatureSupportFlags();
    saveSettingsDebounced();
    void eventSource.emit(event_types.CUSTOM_CONNECTION_CHANGED, { oldProviderId, newProviderId: oai_settings.custom_provider_state?.active?.provider?.id ?? null, reason });
}

function customConnectionEdited(field, previousValue) {
    if (customConnectionTransition) return;
    const endpointChanged = field === 'custom_url' && previousValue !== oai_settings.custom_url;
    const active = oai_settings.custom_provider_state?.active;
    if (endpointChanged && active) {
        active.credential = active.credential.mode === 'legacy-custom' && active.credential.id
            ? { mode: 'unbound' } : reconcileCustomCredential(active.auth, active.credential, oai_settings.custom_url);
    }
    customConnectionChanged('edit', { invalidateStatus: endpointChanged || field === 'custom_include_headers', clearModels: endpointChanged });
}

/** Restore a resolved tuple; a missing helper does not prevent using saved values. */
export function restoreCustomConnection(snapshot, reason = 'profile restore') {
    const value = validateCustomSnapshot(snapshot);
    // SillyBunny: each of these has words for the user.
    if (value.credential.mode === 'reference' && !secret_state[value.credential.key]?.some(item => item.id === value.credential.id)) throw new StatedError('The profile key no longer exists. Choose a stored key.');
    if (value.credential.mode === 'legacy-custom' && value.credential.id && !secret_state[SECRET_KEYS.CUSTOM]?.some(item => item.id === value.credential.id)) throw new StatedError('The captured Custom key no longer exists. Choose a stored key.');
    if (value.credential.mode === 'reference' && value.credential.endpoint !== normalizeCustomEndpoint(value.settings.custom_url)) throw new StatedError('The profile key is not approved for this API root.');
    const oldProviderId = oai_settings.custom_provider_state?.active?.provider?.id ?? null;
    applyCustomSnapshot(oai_settings, value, currentCustomSecretId());
    customConnectionChanged(reason, { oldProviderId, invalidateStatus: true, clearModels: true, clearKey: true });
}

/**
 * Select within Chat Completion / Custom only. No implicit API switch or paid request.
 * @param {string|null} id Opaque registered/saved provider ID, or null for remembered Manual
 * @returns {Promise<void>}
 */
export async function selectCustomProvider(id) {
    if (main_api !== 'openai' || oai_settings.chat_completion_source !== chat_completion_sources.CUSTOM) throw new Error('Select Chat Completion → Custom before choosing a provider setup.');
    if ((oai_settings.custom_provider_state?.active?.provider?.id ?? null) === id) return;
    const oldProviderId = oai_settings.custom_provider_state?.active?.provider?.id ?? null;
    switchCustomProvider(oai_settings, id, currentCustomSecretId());
    customConnectionChanged('selection', { oldProviderId, invalidateStatus: true, clearModels: true, clearKey: true });
}

/** Bind a masked vault entry to the visible connection, without rotating its category. */
export async function bindCustomCredential(key, id) {
    if (!oai_settings.custom_provider_state?.active) throw new Error('No managed Custom connection is selected.');
    if (!CUSTOM_CREDENTIAL_KEYS.includes(key) || !secret_state[key]?.some(item => item.id === id)) throw new Error('Choose an existing eligible Chat Completion key.');
    const endpoint = normalizeCustomEndpoint(oai_settings.custom_url);
    const revision = customConnectionRevision;
    if (oai_settings.custom_provider_state.active.auth.mode === 'none') throw new Error('This connection does not accept a key.');
    // SillyBunny: names the response with a verb (confirmVerb).
    if (endpoint.startsWith('http:') && !await Popup.show.confirm(t`Send a key over HTTP?`, t`This API root is not encrypted. Only approve it on a trusted local network.`, confirmVerb(t`Send`))) return;
    if (revision !== customConnectionRevision) throw new Error('The connection changed. Select its key again.');
    oai_settings.custom_provider_state.active.credential = validateCustomSnapshot({ ...captureCurrentCustomConnection(), credential: { mode: 'reference', key, id, endpoint } }).credential;
    customConnectionChanged('edit', { invalidateStatus: true });
}

/** Prefix of a source dropdown option that stands for a named Custom provider setup. */
const CUSTOM_PROVIDER_OPTION_PREFIX = 'custom:';

/**
 * Splits a source dropdown value into the Chat Completion source and, for a named setup, its provider ID.
 * @param {string} value Selected option value
 * @returns {{source: string, providerId?: string}} The source to use and the provider ID if the option names a setup
 */
function parseSourceOption(value) {
    return value.startsWith(CUSTOM_PROVIDER_OPTION_PREFIX)
        ? { source: chat_completion_sources.CUSTOM, providerId: value.slice(CUSTOM_PROVIDER_OPTION_PREFIX.length) }
        : { source: value };
}

/**
 * Lists the named Custom provider setups in the source dropdown, in their own group, and shows the active one as selected.
 * They stay Custom connections: the group only makes them findable by name where every other provider is picked.
 * @param {Map<string, {label: string, owner: string, registered: boolean}>} entries Setups by provider ID, including unavailable saved ones
 * @param {string[]} labels Labels of the registered setups, to tell apart equal names
 * @param {string} activeId Provider ID of the active setup, or an empty string for Manual
 */
function renderCustomProviderSourceOptions(entries, labels, activeId) {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('chat_completion_source'));
    if (!select) return;
    const groupId = 'chat_completion_custom_providers';
    document.getElementById(groupId)?.remove();

    // Saved setups of removed extensions are only listed while they are the active connection.
    const listed = [...entries].filter(([key, entry]) => entry.registered || key === activeId)
        .sort((a, b) => a[1].label.localeCompare(b[1].label) || a[0].localeCompare(b[0]));
    if (listed.length) {
        const group = document.createElement('optgroup');
        group.id = groupId;
        group.label = t`Custom Providers`;
        for (const [key, entry] of listed) {
            const label = labels.filter(label => label === entry.label).length > 1 ? `${entry.label} (${entry.owner})` : entry.label;
            group.append(new Option(label, CUSTOM_PROVIDER_OPTION_PREFIX + key));
        }
        select.querySelector('optgroup')?.after(group);
    }

    const isCustom = oai_settings.chat_completion_source === chat_completion_sources.CUSTOM;
    select.value = isCustom && activeId ? CUSTOM_PROVIDER_OPTION_PREFIX + activeId : oai_settings.chat_completion_source;
}

/**
 * Makes the Custom model dropdown show the model in use, adding it to the list if it is not there.
 * The dropdown is the model picker of a named provider, and a stale selection must never be read back as a choice.
 */
function syncCustomModelSelect() {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('model_custom_select'));
    if (!select) return;
    const model = oai_settings.custom_model ?? '';
    if (model && ![...select.options].some(option => option.value === model)) {
        select.add(new Option(model, model));
    }
    select.value = model;
}

function renderCustomProviderSetup() {
    const state = oai_settings.custom_provider_state;
    const card = document.getElementById('custom_provider_card');
    if (!card) return;
    if (state && state.version !== 1) {
        $('#custom_provider_card, #custom_credential_binding, #custom_provider_advanced').addClass('displayNone');
        showCustomProviderError(new Error('Unsupported Custom provider state version. Keep this record and use a supporting build.'));
        return;
    }
    const registrations = listCustomProviders();
    const active = state?.active;
    const id = active?.provider?.id ?? '';
    const saved = Object.values(state?.drafts ?? {});
    if (active?.provider) saved.push({ provider: active.provider });
    const entries = new Map(registrations.map(entry => [entry.id, { label: entry.definition.label, owner: entry.ownerExtension, registered: true }]));
    for (const slot of saved) {
        if (!entries.has(slot.provider.id)) entries.set(slot.provider.id, { label: `${slot.provider.label} (${t`extension unavailable`})`, owner: slot.provider.id.split(':')[0], registered: false });
    }
    const labels = registrations.map(entry => entry.definition.label);
    renderCustomProviderSourceOptions(entries, labels, id);

    // The provider card: who this is and which extension added it. Hidden for the Manual connection.
    const named = Boolean(active?.provider);
    const definition = getCustomProvider(id);
    const entry = entries.get(id);
    $('#custom_provider_card').toggleClass('displayNone', !named);
    $('#custom_provider_name').text(entry?.label ?? '');
    $('#custom_provider_owner').text((entry?.owner ?? '').replace(/^third-party\//, ''));
    $('#custom_provider_info').text(named ? definition ? definition.note ?? '' : t`extension unavailable` : '');
    // A place for the provider's own inputs. It is emptied whenever another connection takes over.
    const slot = document.getElementById('custom_provider_extension_settings');
    // Also when the provider's extension is gone: its inputs would look alive without doing anything.
    if (slot && (slot.dataset.provider !== id || !definition)) {
        slot.replaceChildren();
        slot.dataset.provider = id;
    }
    applyCustomProviderControls();
    for (const [selector, url] of [['#custom_provider_documentation', definition?.documentationUrl], ['#custom_provider_support', definition?.supportUrl]]) $(selector).attr('href', url ?? '').toggleClass('displayNone', !url);

    for (const [field, selector] of [['custom_url', '#custom_api_url_text'], ['custom_model', '#custom_model_id'], ['custom_prompt_post_processing', '#custom_prompt_post_processing'], ['custom_include_headers', '#custom_include_headers'], ['custom_include_body', '#custom_include_body'], ['custom_exclude_body', '#custom_exclude_body']]) $(selector).val(oai_settings[field]);
    if (active?.models.suggestions?.length && !model_list.length) {
        const models = /** @type {HTMLSelectElement} */ (document.getElementById('model_custom_select'));
        models.replaceChildren(new Option(t`None`, ''), ...active.models.suggestions.map(model => new Option(model.label ?? model.id, model.id)));
    }
    syncCustomModelSelect();
    $('#custom_credential_binding').toggleClass('displayNone', !active);
    $('#api_key_custom').prop('disabled', active?.auth.mode === 'none');

    // A named provider brings its own endpoint and model source, so the manual fields step back.
    // The Advanced switch brings them back, together with the actions that change the setup itself.
    const details = !named || Boolean($('#custom_provider_details_toggle').prop('checked'));
    const otherDrafts = saved.some(slot => slot.provider.id !== id);
    $('#custom_provider_advanced').toggleClass('displayNone', !named && !otherDrafts);
    $('#custom_provider_details').toggleClass('displayNone', !named);
    $('#custom_provider_actions').toggleClass('displayNone', !details || (!named && !otherDrafts));
    // SillyBunny: endpoint profiles belong to Manual, not an extension's setup.
    $('#custom_endpoint_profiles').toggleClass('displayNone', named);
    $('#custom_endpoint_block').toggleClass('displayNone', !details);
    $('#custom_key_block').toggleClass('displayNone', named && active.auth.mode === 'none');
    $('#custom_key_optional').toggleClass('displayNone', named && active.auth.mode !== 'none' && active.auth.required);
    $('#custom_model_id_block').toggleClass('displayNone', !details && active.models.mode === 'discover');
    $('#custom_model_select_block').toggleClass('displayNone', !details && active.models.mode === 'manual' && !active.models.suggestions?.length);
    $('#custom_key_title').text(named ? t`API Key` : t`Custom API Key`);
    $('#custom_model_select_title').text(named ? t`Model` : t`Available Models`);
    // Prompt post-processing is shared by several sources. For a named provider it is one of the connection details.
    const isCustomSource = oai_settings.chat_completion_source === chat_completion_sources.CUSTOM;
    $('#prompt_post_processing_form').toggleClass('displayNone', isCustomSource && !details);
    const modified = definition && CUSTOM_CONNECTION_FIELDS.some(field => definition.defaults[field] !== oai_settings[field]);
    $('#custom_provider_modified').text(named && definition ? modified ? t`Changed from the provider defaults.` : t`Using the provider defaults.` : '');
    $('#custom_provider_reset').prop('disabled', !definition).toggleClass('displayNone', !named);
    $('#custom_provider_detach').prop('disabled', !named).toggleClass('displayNone', !named);
    $('#custom_provider_forget').prop('disabled', !otherDrafts);
    const credentialSelect = document.getElementById('custom_credential_select');
    if (!credentialSelect) return;
    const unbound = new Option(t`Choose a saved key`, 'unbound');
    unbound.disabled = active?.auth.mode === 'none';
    credentialSelect.replaceChildren(unbound);
    if (active && (active.auth.mode === 'none' || !active.auth.required)) credentialSelect.add(new Option(t`No key`, 'none'));
    if (active?.credential.mode === 'legacy-custom') credentialSelect.add(new Option(t`Captured Manual key selection`, 'legacy'));
    if (active?.auth.mode !== 'none') for (const key of CUSTOM_CREDENTIAL_KEYS) for (const secret of secret_state[key] ?? []) credentialSelect.add(new Option(`${key.replace('api_key_', '')}: ${secret.label || t`Unlabeled`} (••••••••)`, JSON.stringify([key, secret.id])));
    credentialSelect.value = active?.credential.mode === 'reference' ? JSON.stringify([active.credential.key, active.credential.id]) : active?.credential.mode === 'none' ? 'none' : active?.credential.mode === 'legacy-custom' ? 'legacy' : 'unbound';
}

function initCustomProviderSetup() {
    const handleError = error => { showCustomProviderError(error); renderCustomProviderSetup(); };
    $('#custom_provider_details_toggle').on('input', renderCustomProviderSetup);
    $('#custom_credential_select').on('change', async function () {
        const value = String($(this).val());
        try {
            if (value === 'unbound') {
                oai_settings.custom_provider_state.active.credential = validateCustomSnapshot({ ...captureCurrentCustomConnection(), credential: { mode: 'unbound' } }).credential;
                customConnectionChanged('edit', { invalidateStatus: true });
            } else if (value === 'none') {
                const active = oai_settings.custom_provider_state.active;
                if (active.auth.mode !== 'none' && active.auth.required) throw new Error('This provider requires a key.');
                active.credential = validateCustomSnapshot({ ...captureCurrentCustomConnection(), credential: { mode: 'none' } }).credential;
                customConnectionChanged('edit', { invalidateStatus: true });
            } else if (value && value !== 'legacy') await bindCustomCredential(...JSON.parse(value));
        } catch (error) { handleError(error); }
    });
    $('#custom_provider_reset').on('click', async () => {
        const active = oai_settings.custom_provider_state?.active;
        const definition = getCustomProvider(active?.provider?.id);
        // SillyBunny: names the response with a verb (confirmVerb).
        if (!definition || !await Popup.show.confirm(t`Reset provider defaults?`, t`This replaces the connection fields. Your stored keys are kept.`, confirmVerb(t`Reset`, { destructive: true }))) return;
        const credential = reconcileCustomCredential(definition.auth, active.credential, definition.defaults.custom_url);
        restoreCustomConnection({ version: 1, settings: definition.defaults, provider: active.provider, models: definition.models, auth: definition.auth, credential }, 'reset');
    });
    $('#custom_provider_detach').on('click', () => {
        const snapshot = captureCurrentCustomConnection();
        snapshot.provider = null;
        restoreCustomConnection(snapshot, 'detach');
    });
    $('#custom_provider_forget').on('click', async () => {
        const state = ensureCustomProviderState(oai_settings);
        const select = document.createElement('select');
        for (const [id, snapshot] of Object.entries(state.drafts)) select.add(new Option(snapshot.provider.label, id));
        // SillyBunny: names the response with a verb (confirmVerb).
        if (!select.options.length || !await Popup.show.confirm(t`Forget saved setup?`, select, confirmVerb(t`Forget`, { destructive: true }))) return;
        delete state.drafts[select.value];
        renderCustomProviderSetup();
        saveSettingsDebounced();
    });
    eventSource.on(event_types.CUSTOM_PROVIDER_REGISTRY_CHANGED, renderCustomProviderSetup);
    eventSource.on(event_types.SETTINGS_LOADED_AFTER, renderCustomProviderSetup);
    eventSource.on(event_types.SECRET_WRITTEN, renderCustomProviderSetup);
    // SillyBunny: an endpoint profile that still names a deleted key would keep the key that the user chooses next from its server, and the cleared binding must be saved.
    eventSource.on(event_types.SECRET_DELETED, (key, id) => {
        if (key === SECRET_KEYS.CUSTOM && id) {
            for (const preset of custom_endpoint_presets) {
                if (preset.secretId === id) preset.secretId = '';
            }
            saveSettingsDebounced();
        }
        renderCustomProviderSetup();
    });
    eventSource.on(event_types.CHATCOMPLETION_SOURCE_CHANGED, renderCustomProviderSetup);
    renderCustomProviderSetup();
}

export function initOpenAI() {
    initCustomProviderSetup();
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'openrouter-providers',
        callback: (_args, value) => {
            if (value) {
                const providers = JSON.parse(String(value));
                if (!Array.isArray(providers) || !providers.every(provider => typeof provider === 'string')) {
                    throw new Error('OpenRouter providers must be a JSON array of strings.');
                }
                oai_settings.openrouter_providers = providers;
                // Refresh the widget without dropping selected providers disabled for the current model.
                // SillyBunny: The live catalogue can omit a saved provider.
                setOpenRouterProviders('#openrouter_providers_chat', providers);
                saveSettingsDebounced();
            }
            return JSON.stringify(oai_settings.openrouter_providers);
        },
        returns: 'JSON array of selected OpenRouter providers',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'JSON array of provider names; [] clears the selection',
                typeList: [ARGUMENT_TYPE.LIST],
            }),
        ],
        helpString: 'Gets or sets the OpenRouter providers for Chat Completion. Omit the argument to read the current selection.',
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'proxy',
        callback: runProxyCallback,
        returns: 'current proxy',
        namedArgumentList: [],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'name',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
                enumProvider: () => proxies.map(preset => new SlashCommandEnumValue(preset.name, preset.url)),
            }),
        ],
        helpString: 'Sets a proxy preset by name.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'custom-endpoint-profile',
        callback: runCustomEndpointPresetCallback,
        returns: 'current custom endpoint profile',
        namedArgumentList: [],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'name',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
                enumProvider: () => custom_endpoint_presets.map(preset => new SlashCommandEnumValue(preset.name, preset.url)),
            }),
        ],
        helpString: 'Sets a Custom OpenAI-compatible endpoint profile by name. Gets the current one if no name is provided.',
    }));
    // SillyBunny: Connection Manager snapshots Chat Completion request behavior via slash commands.
    registerChatCompletionProfileSlashCommands();

    $('#test_api_button').on('click', testApiConnection);

    $('#temp_openai').on('input', function () {
        oai_settings.temp_openai = Number($(this).val());
        $('#temp_counter_openai').val(Number($(this).val()).toFixed(2));
        scheduleOpenAiSettingsSave();
    });

    $('#freq_pen_openai').on('input', function () {
        oai_settings.freq_pen_openai = Number($(this).val());
        $('#freq_pen_counter_openai').val(Number($(this).val()).toFixed(2));
        scheduleOpenAiSettingsSave();
    });

    $('#pres_pen_openai').on('input', function () {
        oai_settings.pres_pen_openai = Number($(this).val());
        $('#pres_pen_counter_openai').val(Number($(this).val()).toFixed(2));
        scheduleOpenAiSettingsSave();
    });

    $('#top_p_openai').on('input', function () {
        oai_settings.top_p_openai = Number($(this).val());
        $('#top_p_counter_openai').val(Number($(this).val()).toFixed(2));
        scheduleOpenAiSettingsSave();
    });

    $('#claude_disable_temperature').on('input', function () {
        oai_settings.claude_disable_temperature = !!$(this).prop('checked');
        scheduleOpenAiSettingsSave();
    });

    $('#claude_disable_top_p').on('input', function () {
        oai_settings.claude_disable_top_p = !!$(this).prop('checked');
        scheduleOpenAiSettingsSave();
    });

    $('#top_k_openai').on('input', function () {
        oai_settings.top_k_openai = Number($(this).val());
        $('#top_k_counter_openai').val(Number($(this).val()).toFixed(0));
        scheduleOpenAiSettingsSave();
    });

    $('#top_a_openai').on('input', function () {
        oai_settings.top_a_openai = Number($(this).val());
        $('#top_a_counter_openai').val(Number($(this).val()));
        scheduleOpenAiSettingsSave();
    });

    $('#min_p_openai').on('input', function () {
        oai_settings.min_p_openai = Number($(this).val());
        $('#min_p_counter_openai').val(Number($(this).val()));
        scheduleOpenAiSettingsSave();
    });

    $('#repetition_penalty_openai').on('input', function () {
        oai_settings.repetition_penalty_openai = Number($(this).val());
        $('#repetition_penalty_counter_openai').val(Number($(this).val()));
        scheduleOpenAiSettingsSave();
    });

    $('#openai_max_context').on('input', function () {
        oai_settings.openai_max_context = Number($(this).val());
        $('#openai_max_context_counter').val(`${$(this).val()}`);
        if (!isApplyingOpenAiPreset) {
            calculateOpenRouterCost();
            calculateElectronHubCost();
            calculateChutesCost();
        }
        scheduleOpenAiSettingsSave();
    });

    $('#openai_max_tokens').on('input', function () {
        oai_settings.openai_max_tokens = Number($(this).val());
        if (!isApplyingOpenAiPreset) {
            calculateOpenRouterCost();
            calculateElectronHubCost();
            calculateChutesCost();
        }
        scheduleOpenAiSettingsSave();
    });

    $('#stream_toggle').on('change', function () {
        oai_settings.stream_openai = !!$('#stream_toggle').prop('checked');
        scheduleOpenAiSettingsSave();
    });

    $('#use_sysprompt').on('change', function () {
        oai_settings.use_sysprompt = !!$('#use_sysprompt').prop('checked');
        scheduleOpenAiSettingsSave();
    });

    $('#send_if_empty_textarea').on('input', function () {
        oai_settings.send_if_empty = String($('#send_if_empty_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#impersonation_prompt_textarea').on('input', function () {
        oai_settings.impersonation_prompt = String($('#impersonation_prompt_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#newchat_prompt_textarea').on('input', function () {
        oai_settings.new_chat_prompt = String($('#newchat_prompt_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#newgroupchat_prompt_textarea').on('input', function () {
        oai_settings.new_group_chat_prompt = String($('#newgroupchat_prompt_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#newexamplechat_prompt_textarea').on('input', function () {
        oai_settings.new_example_chat_prompt = String($('#newexamplechat_prompt_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#continue_nudge_prompt_textarea').on('input', function () {
        oai_settings.continue_nudge_prompt = String($('#continue_nudge_prompt_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#wi_format_textarea').on('input', function () {
        oai_settings.wi_format = String($('#wi_format_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#scenario_format_textarea').on('input', function () {
        oai_settings.scenario_format = String($('#scenario_format_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#personality_format_textarea').on('input', function () {
        oai_settings.personality_format = String($('#personality_format_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#group_nudge_prompt_textarea').on('input', function () {
        oai_settings.group_nudge_prompt = String($('#group_nudge_prompt_textarea').val());
        scheduleOpenAiSettingsSave();
    });

    $('#update_oai_preset').on('click', async function () {
        const name = oai_settings.preset_settings_openai;
        await saveOpenAIPreset(name, oai_settings, false);
        toastr.success(t`Preset updated`);
    });

    $('#impersonation_prompt_restore').on('click', function () {
        oai_settings.impersonation_prompt = default_impersonation_prompt;
        $('#impersonation_prompt_textarea').val(oai_settings.impersonation_prompt);
        saveSettingsDebounced();
    });

    $('#newchat_prompt_restore').on('click', function () {
        oai_settings.new_chat_prompt = default_new_chat_prompt;
        $('#newchat_prompt_textarea').val(oai_settings.new_chat_prompt);
        saveSettingsDebounced();
    });

    $('#newgroupchat_prompt_restore').on('click', function () {
        oai_settings.new_group_chat_prompt = default_new_group_chat_prompt;
        $('#newgroupchat_prompt_textarea').val(oai_settings.new_group_chat_prompt);
        saveSettingsDebounced();
    });

    $('#newexamplechat_prompt_restore').on('click', function () {
        oai_settings.new_example_chat_prompt = default_new_example_chat_prompt;
        $('#newexamplechat_prompt_textarea').val(oai_settings.new_example_chat_prompt);
        saveSettingsDebounced();
    });

    $('#continue_nudge_prompt_restore').on('click', function () {
        oai_settings.continue_nudge_prompt = default_continue_nudge_prompt;
        $('#continue_nudge_prompt_textarea').val(oai_settings.continue_nudge_prompt);
        saveSettingsDebounced();
    });

    $('#wi_format_restore').on('click', function () {
        oai_settings.wi_format = default_wi_format;
        $('#wi_format_textarea').val(oai_settings.wi_format);
        saveSettingsDebounced();
    });

    $('#scenario_format_restore').on('click', function () {
        oai_settings.scenario_format = default_scenario_format;
        $('#scenario_format_textarea').val(oai_settings.scenario_format);
        saveSettingsDebounced();
    });

    $('#personality_format_restore').on('click', function () {
        oai_settings.personality_format = default_personality_format;
        $('#personality_format_textarea').val(oai_settings.personality_format);
        saveSettingsDebounced();
    });

    $('#group_nudge_prompt_restore').on('click', function () {
        oai_settings.group_nudge_prompt = default_group_nudge_prompt;
        $('#group_nudge_prompt_textarea').val(oai_settings.group_nudge_prompt);
        saveSettingsDebounced();
    });

    $('#openai_bypass_status_check').on('input', function () {
        oai_settings.bypass_status_check = !!$(this).prop('checked');
        getStatusOpen();
        saveSettingsDebounced();
    });

    $('#chat_completion_source').on('change', function (event) {
        // SillyBunny: Changing source must not replace the independently selected preset.
        const presetName = oai_settings.preset_settings_openai;
        const { source, providerId } = parseSourceOption(String($(this).find(':selected').val()));
        if (customConnectionTransition) {
            oai_settings.chat_completion_source = source;
            toggleChatCompletionForms();
            return;
        }
        customConnectionRevision++;
        cancelStatusCheck('Chat Completion source changed');
        model_list = [];
        oai_settings.chat_completion_source = source;
        contextCapState = '';
        syncMaxContextUnlockedControl(oai_settings);
        toggleChatCompletionForms();
        applyConfigurableContextLimit();
        syncProxyPresetToBoundSource(oai_settings.chat_completion_source);
        // SillyBunny: source switches should not reset the selected settings preset.
        restoreOpenAIPresetSelection(presetName);
        maybeApplyModelSamplingProfile();
        saveSettingsDebounced();

        // A named setup was picked, or the user picked plain Custom, which means the Manual connection.
        // Code that only re-triggers this event keeps whichever setup is active.
        const pickedByUser = Boolean(event.originalEvent);
        const targetProvider = providerId ?? (pickedByUser && source === chat_completion_sources.CUSTOM ? null : undefined);
        const activeProvider = oai_settings.custom_provider_state?.active?.provider?.id ?? null;
        if (targetProvider !== undefined && targetProvider !== activeProvider) {
            // Selecting a setup never connects on its own: the user chooses a key and clicks Connect.
            void selectCustomProvider(targetProvider).catch(error => { showCustomProviderError(error); renderCustomProviderSetup(); });
        } else {
            reconnectOpenAi();
            renderCustomProviderSetup();
        }
        forceCharacterEditorTokenize();
        updateFeatureSupportFlags();
        eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
    });

    $('#oai_max_context_unlocked').on('input', function (_e, data) {
        // SillyBunny: A preset can carry an unlock flag for a different source.
        if (isContextUnlockConfigurable()) {
            oai_settings.max_context_unlocked = !!$(this).prop('checked');
        }
        syncMaxContextUnlockedControl(oai_settings);
        if (data?.source !== 'preset') {
            $('#chat_completion_source').trigger('change');
        } else {
            applyConfigurableContextLimit();
        }
        saveSettingsDebounced();
    });

    $('#openai_token_limit_parameter').on('input', function () {
        oai_settings.openai_token_limit_parameter = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_show_external_models').on('input', function () {
        oai_settings.show_external_models = !!$(this).prop('checked');
        // SillyBunny: upstream does not rebuild the OpenAI model select around a Favorites optgroup.
        openAIModelSearch.rebuildOpenAISelect();
        saveSettingsDebounced();
    });

    $('#openai_proxy_access_key').on('input', function () {
        oai_settings.proxy_password = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_proxy_access_key').on('copy cut', function (event) {
        if ($(this).hasClass('masked-secret')) {
            event.preventDefault();
        }
    });

    $('#claude_assistant_prefill').on('input', function () {
        oai_settings.assistant_prefill = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_kimi_partial_prefill').on('input', function () {
        oai_settings.kimi_partial_prefill = String($(this).val());
        saveSettingsDebounced();
    });

    $('#claude_assistant_impersonation').on('input', function () {
        oai_settings.assistant_impersonation = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openrouter_use_fallback').on('input', function () {
        oai_settings.openrouter_use_fallback = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openrouter_group_models').on('input', function () {
        oai_settings.openrouter_group_models = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openrouter_sort_models').on('input', function () {
        oai_settings.openrouter_sort_models = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openrouter_allow_fallbacks').on('input', function () {
        oai_settings.openrouter_allow_fallbacks = !!$(this).prop('checked');
        updateOpenRouterProvidersWarning('#openrouter_providers_chat');
        saveSettingsDebounced();
    });

    $('#openrouter_middleout').on('input', function () {
        oai_settings.openrouter_middleout = String($(this).val());
        saveSettingsDebounced();
    });

    $('#electronhub_sort_models').on('input', function () {
        oai_settings.electronhub_sort_models = String($(this).val());
        saveSettingsDebounced();
    });

    $('#chutes_sort_models').on('input', function () {
        oai_settings.chutes_sort_models = String($(this).val());
        saveSettingsDebounced();
    });

    $('#electronhub_group_models').on('input', function () {
        oai_settings.electronhub_group_models = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#squash_system_messages').on('input', function () {
        oai_settings.squash_system_messages = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openai_media_inlining').on('input', function () {
        oai_settings.media_inlining = !!$(this).prop('checked');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#openai_inline_image_quality').on('input', function () {
        oai_settings.inline_image_quality = String($(this).val());
        saveSettingsDebounced();
    });

    $('#continue_prefill').on('input', function () {
        oai_settings.continue_prefill = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#openai_function_calling').on('input', function () {
        oai_settings.function_calling = !!$(this).prop('checked');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#tool_call_recurse_limit').on('input', function () {
        applyToolCallRecurseLimit($(this).val());
        saveSettingsDebounced();
    });

    $('#tool_reasoning_mode').on('input', function () {
        oai_settings.tool_reasoning_mode = getToolReasoningMode({
            ...oai_settings,
            tool_reasoning_mode: String($(this).val()),
        });
        saveSettingsDebounced();
    });

    $('#seed_openai').on('input', function () {
        oai_settings.seed = Number($(this).val());
        saveSettingsDebounced();
    });

    $('#n_openai').on('input', function () {
        oai_settings.n = Number($(this).val());
        saveSettingsDebounced();
    });

    $('#custom_api_url_text').on('input', function () {
        const previous = oai_settings.custom_url;
        oai_settings.custom_url = String($(this).val());
        customConnectionEdited('custom_url', previous);
        saveSettingsDebounced();
    });

    // SillyBunny: KoboldCpp Chat Completion URL.
    $('#koboldcpp_chat_url_text').on('input', function () {
        oai_settings.koboldcpp_url = String($(this).val());
        saveSettingsDebounced();
    });

    $('#custom_api_url_text').on('change', function () {
        oai_settings.custom_url = String($(this).val());
        if (oai_settings.chat_completion_source === chat_completion_sources.CUSTOM) {
            // SillyBunny: reload URL-scoped Custom favorites when the endpoint URL changes.
            openAIModelSearch.refreshSource(chat_completion_sources.CUSTOM);
        }
        saveSettingsDebounced();
    });

    $('#custom_model_id').on('input', function () {
        oai_settings.custom_model = String($(this).val());
        customConnectionEdited('custom_model');
        updateKimiK3PrefillVisibility();
        updateOpenAISettingsGroupVisibility();
        saveSettingsDebounced();
    });

    // SillyBunny: upstream has no manual OpenAI model ID input or Current optgroup fallback.
    $('#openai_model_id').on('input', function () {
        const value = String($(this).val());
        oai_settings.openai_model = value;

        if (value) {
            openAIModelSearch.ensureOpenAIOption(value);
            $('#model_openai_select').val(value).trigger('change');
        } else {
            openAIModelSearch.updateOpenAIFavoriteButton();
            saveSettingsDebounced();
        }
    });

    $('#claude_model_id').on('input', function () {
        oai_settings.claude_model = String($(this).val());
        saveSettingsDebounced();
    });
    $('#ai21_model_id').on('input', function () {
        oai_settings.ai21_model = String($(this).val());
        saveSettingsDebounced();
    });
    $('#cohere_model_id').on('input', function () {
        oai_settings.cohere_model = String($(this).val());
        saveSettingsDebounced();
    });
    $('#perplexity_model_id').on('input', function () {
        oai_settings.perplexity_model = String($(this).val());
        saveSettingsDebounced();
    });
    // SillyBunny: upstream has no AI Studio model ID search input or favorite star toggle.
    $('#makersuite_model_id').on('input', function () {
        const value = String($(this).val());
        oai_settings.google_model = value;

        if (value) {
            openAIModelSearch.refreshSource(chat_completion_sources.MAKERSUITE);
            $('#model_google_select').val(value).trigger('change');
        } else {
            openAIModelSearch.updateSearchFavoriteButtons();
            saveSettingsDebounced();
        }
    });
    $('#zai_model_id').on('input', function () {
        oai_settings.zai_model = String($(this).val());
        saveSettingsDebounced();
    });
    // SillyBunny: sync #model_linkapi_select and trigger onModelChange on input so /model and profile switches update LinkAPI limits and UI.
    $('#linkapi_model_id').on('input', function () {
        const value = String($(this).val());
        oai_settings.linkapi_model = value;

        if (value.trim()) {
            const isFocused = document.activeElement === this;
            void onModelChange.call(this);
            if (isFocused && $(this).val() !== value) {
                $(this).val(value);
            }
        } else {
            openAIModelSearch.updateSearchFavoriteButtons();
            saveSettingsDebounced();
        }
    });
    $('#vertexai_model_id').on('input', function () {
        oai_settings.vertexai_model = String($(this).val());
        saveSettingsDebounced();
    });

    $('#custom_model_icon_detection').on('input', function () {
        oai_settings.custom_model_icon_detection = !!$(this).prop('checked');
        refreshMessageModelIcons();
        saveSettingsDebounced();
    });

    $('#custom_prompt_post_processing').on('change', function () {
        oai_settings.custom_prompt_post_processing = String($(this).val());
        customConnectionEdited('custom_prompt_post_processing');
        updateFeatureSupportFlags();
        saveSettingsDebounced();
    });

    $('#names_behavior').on('input', function () {
        oai_settings.names_behavior = Number($(this).val());
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#azure_base_url').on('input', function () {
        oai_settings.azure_base_url = String($(this).val());
        saveSettingsDebounced();
    });

    $('#azure_deployment_name').on('input', function () {
        oai_settings.azure_deployment_name = String($(this).val());
        saveSettingsDebounced();
    });

    $('#azure_api_version').on('input change', function () {
        oai_settings.azure_api_version = String($(this).val());
        saveSettingsDebounced();
    });

    $('#character_names_none').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.NONE;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_default').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.DEFAULT;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_completion').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.COMPLETION;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#character_names_content').on('input', function () {
        oai_settings.names_behavior = character_names_behavior.CONTENT;
        setNamesBehaviorControls();
        saveSettingsDebounced();
    });

    $('#continue_postifx').on('input', function () {
        oai_settings.continue_postfix = String($(this).val());
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_none').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.NONE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_space').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.SPACE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_newline').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.NEWLINE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#continue_postfix_double_newline').on('input', function () {
        oai_settings.continue_postfix = continue_postfix_types.DOUBLE_NEWLINE;
        setContinuePostfixControls();
        saveSettingsDebounced();
    });

    $('#openai_show_thoughts').on('input', function () {
        oai_settings.show_thoughts = !!$(this).prop('checked');
        setToolReasoningControls();
        saveSettingsDebounced();
    });

    $('#openai_auto_append_reasoning_tags').on('input', function () {
        oai_settings.auto_append_reasoning_tags = !!$(this).prop('checked');
        setToolReasoningControls();
        setAutoAppendReasoningTagControls();
        saveSettingsDebounced();
    });

    $('#openai_reasoning_tag_style').on('input', function () {
        oai_settings.auto_append_reasoning_tag_style = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_reasoning_effort').on('input', function () {
        oai_settings.reasoning_effort = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_verbosity').on('input', function () {
        oai_settings.verbosity = String($(this).val());
        saveSettingsDebounced();
    });

    $('#openai_enable_web_search').on('input', function () {
        oai_settings.enable_web_search = !!$(this).prop('checked');
        calculateOpenRouterCost();
        saveSettingsDebounced();
    });

    $('#openai_request_images').on('input', function () {
        oai_settings.request_images = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    $('#request_image_resolution').on('input', function () {
        oai_settings.request_image_resolution = String($(this).val());
        saveSettingsDebounced();
    });

    $('#request_image_aspect_ratio').on('input', function () {
        oai_settings.request_image_aspect_ratio = String($(this).val());
        saveSettingsDebounced();
    });

    if (!CSS.supports('field-sizing', 'content')) {
        $(document).on('input', '#openai_settings .autoSetHeight', function () {
            resetScrollHeight($(this));
        });
    }

    // SillyBunny: `shouldUseNativeApiSelects()` also covers a window of 768px or less, where upstream tests `isMobile()` alone.
    if (!shouldUseNativeApiSelects()) {
        $('#model_openai_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            matcher: textValueMatcher,
        });
        $('#model_openrouter_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getOpenRouterModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_aimlapi_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getAimlapiModelTemplate,
        });
        $('#model_electronhub_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getElectronHubModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_chutes_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getChutesModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_nanogpt_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            templateResult: getNanoGptModelTemplate,
            matcher: textValueMatcher,
        });
        $('#model_workers_ai_select').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            placeholder: t`Select a model`,
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
            matcher: textValueMatcher,
        });
        // SillyBunny: KoboldCpp admin-mode model switcher.
        $('#koboldcpp_chat_model').select2({
            dropdownParent: getApiSelect2DropdownParent(),
            searchInputPlaceholder: t`Search models...`,
            searchInputCssClass: 'text_pole',
            width: '100%',
        });
        $('#completion_prompt_manager_popup_entry_form_injection_trigger').select2({
            dropdownParent: getPromptManagerSelect2DropdownParent(),
            placeholder: t`All types (default)`,
            width: '100%',
            closeOnSelect: false,
        });
    }

    $('#nanogpt_allowed_providers, #nanogpt_ignored_providers').on('change', function () {
        // jQuery val() omits disabled options, including saved restrictions on other models.
        oai_settings[this.id] = Array.from(this.selectedOptions, option => option.value);
        migrateNanoGptProviderSettings(oai_settings);
        updateNanoGptProviderControls();
        saveSettingsDebounced();
    });

    $('#nanogpt_payg_override').on('input', function () {
        oai_settings.nanogpt_payg_override = this.checked;
        updateNanoGptServiceTierControl();
        saveSettingsDebounced();
    });

    $('#nanogpt_service_tier, #openrouter_service_tier_chat').on('change', function () {
        const key = this.id === 'nanogpt_service_tier' ? 'nanogpt_service_tier' : 'openrouter_service_tier';
        oai_settings[key] = this.value;
        saveSettingsDebounced();
    });

    $('#openrouter_providers_chat').on('change', function () {
        oai_settings.openrouter_providers = Array.from(this.selectedOptions, option => option.value);

        updateOpenRouterProvidersWarning('#openrouter_providers_chat');
        saveSettingsDebounced();
    });

    $('#openrouter_quantizations_chat').on('change', function () {
        const selectedQuantizations = $(this).val();

        // Not a multiple select?
        if (!Array.isArray(selectedQuantizations)) {
            return;
        }

        oai_settings.openrouter_quantizations = selectedQuantizations;

        saveSettingsDebounced();
    });

    $('#bind_preset_to_connection').on('input', function () {
        oai_settings.bind_preset_to_connection = !!$(this).prop('checked');
        updateBindPresetToConnectionHelp();
        saveSettingsDebounced();
    });

    $('#bind_preset_to_sampling').on('input', function () {
        oai_settings.bind_preset_to_sampling = !!$(this).prop('checked');
        updateBindPresetToSamplingHelp();
        saveSettingsDebounced();
    });

    $('#model_sampling_profiles_enabled').on('input', function () {
        oai_settings.model_sampling_profiles_enabled = !!$(this).prop('checked');
        syncModelSamplingProfilesUI();
        if (oai_settings.model_sampling_profiles_enabled) {
            maybeApplyModelSamplingProfile();
        }
        saveSettingsDebounced();
    });

    $('#model_sampling_profile_save').on('click', function () {
        saveSamplingProfileForCurrentModel();
    });

    $('#model_sampling_profile_clear').on('click', function () {
        clearSamplingProfileForCurrentModel();
    });

    groupOpenAISettingsIntoDrawers();
    // SillyBunny: upstream has no per-source model ID search fields, datalists, or favorite star toggles.
    openAIModelSearch.init();
    updateAdvancedFormattingVisibility();
    updateOpenAISettingsGroupVisibility();
    scheduleOpenAIUiRefresh();

    $('#api_button_openai').on('click', onConnectButtonClick);
    $('#main_api').on('change', updateAdvancedFormattingVisibility);
    $('#openai_reverse_proxy').on('input', onReverseProxyInput);
    $('#model_openai_select').on('change', onModelChange);
    $('#model_claude_select').on('change', onModelChange);
    $('#model_google_select').on('change', onModelChange);
    $('#model_vertexai_select').on('change', onModelChange);
    $('#vertexai_auth_mode').on('change', onVertexAIAuthModeChange);
    $('#vertexai_region').on('input', function () {
        oai_settings.vertexai_region = String($(this).val());
        saveSettingsDebounced();
    });
    $('#vertexai_express_project_id').on('input', function () {
        oai_settings.vertexai_express_project_id = String($(this).val());
        saveSettingsDebounced();
    });
    $('#zai_endpoint').on('input', function () {
        oai_settings.zai_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#linkapi_endpoint').on('input', function () {
        oai_settings.linkapi_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#pollinations_endpoint').on('input', function () {
        oai_settings.pollinations_endpoint = String($(this).val());
        $('#pollinations_key_section').toggle(oai_settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.AUTHENTICATED);
        reconnectOpenAi();
        saveSettingsDebounced();
    });
    $('#siliconflow_endpoint').on('input', function () {
        oai_settings.siliconflow_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#minimax_endpoint').on('input', function () {
        oai_settings.minimax_endpoint = String($(this).val());
        saveSettingsDebounced();
    });
    $('#workers_ai_account_id').on('input', function () {
        oai_settings.workers_ai_account_id = String($(this).val());
        saveSettingsDebounced();
    });
    $('#vertexai_service_account_json').on('input', onVertexAIServiceAccountJsonChange);
    $('#vertexai_validate_service_account').on('click', onVertexAIValidateServiceAccount);
    $('#vertexai_clear_service_account').on('click', onVertexAIClearServiceAccount);
    $('#model_openrouter_select').on('change', onModelChange);
    $('#openrouter_group_models').on('change', onOpenrouterModelSortChange);
    $('#openrouter_sort_models').on('change', onOpenrouterModelSortChange);
    $('#chutes_sort_models').on('change', onChutesModelSortChange);
    $('#electronhub_group_models').on('change', onElectronHubModelSortChange);
    $('#electronhub_sort_models').on('change', onElectronHubModelSortChange);
    $('#model_ai21_select').on('change', onModelChange);
    $('#model_mistralai_select').on('change', onModelChange);
    $('#model_cohere_select').on('change', onModelChange);
    $('#model_perplexity_select').on('change', onModelChange);
    $('#model_groq_select').on('change', onModelChange);
    $('#model_chutes_select').on('change', onModelChange);
    $('#model_siliconflow_select').on('change', onModelChange);
    $('#model_minimax_select').on('change', onModelChange);
    $('#model_electronhub_select').on('change', onModelChange);
    $('#model_nanogpt_select').on('change', onModelChange);
    $('#model_deepseek_select').on('change', onModelChange);
    $('#model_aimlapi_select').on('change', onModelChange);
    $('#model_custom_select').on('change', onModelChange);
    $('#model_xai_select').on('change', onModelChange);
    $('#model_pollinations_select').on('change', onModelChange);
    $('#model_cometapi_select').on('change', onModelChange);
    $('#model_moonshot_select').on('change', onModelChange);
    $('#model_fireworks_select').on('change', onModelChange);
    $('#azure_openai_model').on('change', onModelChange);
    $('#model_zai_select').on('change', onModelChange);
    $('#model_workers_ai_select').on('change', onModelChange);
    $('#model_linkapi_select').on('change', onModelChange);
    $('#settings_preset_openai').on('change', onSettingsPresetChange);
    $('#new_oai_preset').on('click', onNewPresetClick);
    $('#delete_oai_preset').on('click', onDeletePresetClick);
    $('#openai_logit_bias_preset').on('change', onLogitBiasPresetChange);
    $('#openai_logit_bias_new_preset').on('click', createNewLogitBiasPreset);
    $('#openai_logit_bias_new_entry').on('click', createNewLogitBiasEntry);
    $('#openai_logit_bias_import_file').on('input', onLogitBiasPresetImportFileChange);
    $('#openai_preset_import_file').on('input', onPresetImportFileChange);
    $('#export_oai_preset').on('click', onExportPresetClick);
    $('#openai_logit_bias_import_preset').on('click', onLogitBiasPresetImportClick);
    $('#openai_logit_bias_export_preset').on('click', onLogitBiasPresetExportClick);
    $('#openai_logit_bias_delete_preset').on('click', onLogitBiasPresetDeleteClick);
    $('#import_oai_preset').on('click', onImportPresetClick);
    $('#openai_proxy_access_key_show').on('click', onProxyAccessKeyShowClick);
    $('#customize_additional_parameters').on('click', onCustomizeParametersClick);
    $('#openai_proxy_preset').on('change', onProxyPresetChange);
    $('#custom_endpoint_preset').on('change', onCustomEndpointPresetChange);
}

// SillyBunny: managed requests must not pick up a sampling policy from an inactive Manual endpoint.
function samplingProfileId(settings) {
    const active = settings.custom_provider_state?.active;
    return active ? active.credential.id : selected_custom_endpoint_preset?.secretId || undefined;
}

export function getSamplingParameterTransmissionState(parameterId) {
    const source = oai_settings.chat_completion_source || '';
    const model = getChatCompletionModel(oai_settings);
    const customProfileId = samplingProfileId(oai_settings);
    const targetKey = createSamplingTargetKey({ source, model, customProfileId });
    if (!targetKey) {
        return 'inherit';
    }
    const policy = getTargetSamplingPolicy(oai_settings.model_sampling_policies, targetKey);
    return normalizeTransmissionState(policy.parameters?.[parameterId]);
}

export function setSamplingParameterTransmissionState(parameterId, state) {
    const source = oai_settings.chat_completion_source || '';
    const model = getChatCompletionModel(oai_settings);
    const customProfileId = samplingProfileId(oai_settings);
    const targetKey = createSamplingTargetKey({ source, model, customProfileId });
    if (!targetKey) {
        return false;
    }
    oai_settings.model_sampling_policies ??= { version: POLICY_SCHEMA_VERSION, targets: {} };
    const normalized = normalizeTransmissionState(state);
    setTargetParameterState(oai_settings.model_sampling_policies, targetKey, parameterId, normalized);
    saveSettingsDebounced();
    return true;
}

export function getSamplingParameterViewModel(parameterId) {
    const source = oai_settings.chat_completion_source || '';
    const model = getChatCompletionModel(oai_settings);
    const customProfileId = samplingProfileId(oai_settings);
    const targetKey = createSamplingTargetKey({ source, model, customProfileId });
    const policy = getTargetSamplingPolicy(oai_settings.model_sampling_policies, targetKey);
    // SillyBunny: the badge shows the exclusions that request assembly applies.
    const decision = resolveEffectiveParameterDecision(parameterId, createSamplingRequestContext({
        backend: 'chat',
        source,
        model,
        customProfileId,
        policy,
        legacyExclusions: getChatLegacyExclusions(source, oai_settings),
        activeValues: {},
    }));
    return {
        ...decision,
        targetKey: targetKey || null,
        storedState: normalizeTransmissionState(policy.parameters?.[parameterId]),
    };
}
