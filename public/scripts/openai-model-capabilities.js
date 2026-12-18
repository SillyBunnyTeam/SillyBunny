const FORBIDDEN_PROPERTY_NAMES = new Set([
    '__proto__',
    'prototype',
    'constructor',
]);

const OPENAI_GPT6_NO_TOOLS_SOURCES = new Set([
    'openai',
    'openai_responses',
    'azure_openai',
]);

/**
 * Normalizes a model identifier for anchored family pattern matching.
 *
 * @param {unknown} model Raw model identifier
 * @returns {string} Lowercased trimmed model string
 */
function normalizeModel(model) {
    return String(model ?? '').trim().toLowerCase();
}

/**
 * Checks whether an object holds a defined own property (not `undefined`).
 *
 * @param {Record<string, any>} object Target payload
 * @param {string} key Property name
 * @returns {boolean} Whether the own property exists with a defined value
 */
function hasDefinedOwnProperty(object, key) {
    return Object.hasOwn(object, key) && object[key] !== undefined;
}

/**
 * Swaps `max_tokens` to `max_completion_tokens` while preserving an explicit
 * `max_tokens` limit over an existing `max_completion_tokens` fallback.
 *
 * @param {Record<string, any>} payload Request payload
 */
function swapMaxTokensToCompletion(payload) {
    if (hasDefinedOwnProperty(payload, 'max_tokens')) {
        payload.max_completion_tokens = payload.max_tokens;
    }
    delete payload.max_tokens;
}

/**
 * Strips non-native reasoning effort controls from a Claude payload routed
 * through an OpenAI-compatible or aggregator endpoint.
 *
 * @param {Record<string, any>} payload Request payload
 * @param {object} [options] Custom reasoning options
 * @param {string} [options.customReasoningParamName] Configured custom reasoning parameter name
 * @param {string} [options.customReasoningParamFormat] Configured custom reasoning parameter format
 */
function stripClaudeReasoningFields(payload, { customReasoningParamName, customReasoningParamFormat } = {}) {
    delete payload.reasoning_effort;
    delete payload.custom_reasoning_param_name;

    if (customReasoningParamFormat === 'openai' && typeof customReasoningParamName === 'string') {
        const safeKey = customReasoningParamName.trim();
        if (safeKey && !FORBIDDEN_PROPERTY_NAMES.has(safeKey)) {
            delete payload[safeKey];
        }
    }

    if (payload.reasoning && typeof payload.reasoning === 'object' && !Array.isArray(payload.reasoning)) {
        delete payload.reasoning.effort;
        if (Object.keys(payload.reasoning).length === 0) {
            delete payload.reasoning;
        }
    }
}

/**
 * Checks whether a model ID targets any Anthropic Claude model, including
 * provider-prefixed, tilde-prefixed, and bracket-tagged IDs.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a Claude model
 */
export function isClaudeModel(model) {
    return /(?:^|[/:~\]])claude(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a Claude model rejects all sampling parameters (`temperature`, `top_p`, `top_k`, penalties).
 * Covers Opus 4.7/4.8, Fable, and Claude 5 models across hyphen and dot version formats.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether sampling parameters are unsupported
 */
export function isClaudeNoSamplingModel(model) {
    return /(?:^|[/:~\]])claude-(?:fable|opus-4[-.][78]|(?:opus|sonnet|haiku)-5)(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a Claude model enforces mutual exclusion between `temperature` and `top_p`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether `temperature` and `top_p` are mutually exclusive
 */
export function isClaudeLimitedSamplingModel(model) {
    return /(?:^|[/:~\]])claude-(?:opus-4[-.][156]|(?:sonnet|haiku)-4[-.]5|sonnet-4[-.]6)(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a Claude model does not support reasoning/thinking effort controls.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a non-thinking Claude release
 */
function isClaudeNonThinkingModel(model) {
    return /(?:^|[/:~\]])claude-(?:3[-.](?:[0-5]|opus|sonnet|haiku)|2|instant)(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a model ID targets a Google Gemini model.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a Gemini model
 */
export function isGeminiModel(model) {
    return /(?:^|[/:~\]])gemini(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a Gemini model rejects sampling parameters (`temperature`, `top_p`, `top_k`, `candidateCount`).
 * Covers Gemini 3.6–3.9, 3.5-flash-lite, 4.x, and Nano Banana models.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether sampling parameters are unsupported
 */
export function isGeminiNoSamplingModel(model) {
    return /(?:^|[/:~\]])gemini-(?:3[-.][6-9]|3[-.]5-flash-lite|4|nano-banana)(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a model ID targets an xAI Grok model.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a Grok model
 */
export function isGrokModel(model) {
    return /(?:^|[/:~\]])grok(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a model ID targets an OpenAI o1/o3/o4 reasoning model.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is in the OpenAI o-series
 */
export function isOpenAiOSeriesModel(model) {
    return /(?:^|[/:~\]])o[134](?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a model ID targets an OpenAI GPT-5-family model.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a GPT-5 model
 */
function isGpt5Model(model) {
    return /(?:^|[/:~\]])gpt-5(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a model ID is specifically `gpt-5-chat-latest` (matching upstream verbatim).
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is `gpt-5-chat-latest`
 */
function isGpt5ChatLatestModel(model) {
    return /(?:^|[/:~\]])gpt-5-chat-latest(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a GPT-5 point release allows `temperature` and `top_p`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a non-chat-latest `gpt-5.x` point release
 */
function isGpt5PointSamplingModel(model) {
    const normalized = normalizeModel(model);
    return /(?:^|[/:~\]])gpt-5\.\d/.test(normalized) && !/chat-latest/.test(normalized);
}

/**
 * Checks whether a GPT-5 model rejects `frequency_penalty` and `presence_penalty`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether penalties are unsupported
 */
export function isGpt5NoPenaltiesModel(model) {
    return isGpt5Model(model) && !isGpt5ChatLatestModel(model);
}

/**
 * Checks whether a GPT-5 model rejects `temperature` and `top_p`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether `temperature` and `top_p` are unsupported
 */
export function isGpt5NoSamplingModel(model) {
    return isGpt5Model(model) && !isGpt5ChatLatestModel(model) && !isGpt5PointSamplingModel(model);
}

/**
 * Checks whether a model ID targets an OpenAI GPT-6-family model.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is a GPT-6 model
 */
function isGpt6Model(model) {
    return /(?:^|[/:~\]])gpt-6(?:\.\d+)?-/.test(normalizeModel(model));
}

/**
 * Checks whether a GPT-6 model unconditionally rejects sampling parameters (`6-astra`, `6.1-sol`).
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether sampling parameters are always forbidden
 */
export function isGpt6AlwaysNoSamplingModel(model) {
    return /(?:^|[/:~\]])gpt-(?:6-astra|6\.1-sol)(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a GPT-6 model conditionally allows sampling only when `reasoning_effort === 'none'`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether sampling depends on `reasoning_effort === 'none'`
 */
export function isGpt6ConditionalSamplingModel(model) {
    return isGpt6Model(model) && !isGpt6AlwaysNoSamplingModel(model);
}

/**
 * Checks whether a model ID targets `gpt-6.1-terra`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is `gpt-6.1-terra`
 */
function isGpt6TerraModel(model) {
    return /(?:^|[/:~\]])gpt-6\.1-terra(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Checks whether a model ID targets Moonshot Kimi K2.5.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is Kimi K2.5
 */
export function isKimiK25Model(model) {
    return /(?:^|[/:~\]])kimi-k2[.-]5(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Removes request parameters that are unsupported by the selected Claude model.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @param {object} [options] Constraint options
 * @param {boolean} [options.preserveReasoning=false] Keep reasoning fields for native Claude handlers
 * @param {string} [options.customReasoningParamName] Configured custom reasoning parameter name
 * @param {string} [options.customReasoningParamFormat] Configured custom reasoning parameter format
 * @returns {Record<string, any>} The request data
 */
export function applyClaudeModelParameterConstraints(
    generateData,
    { preserveReasoning = false, customReasoningParamName, customReasoningParamFormat } = {},
) {
    if (!generateData || typeof generateData !== 'object') {
        return generateData;
    }

    const model = generateData.model;
    const hasRestrictedSampling = isClaudeNoSamplingModel(model);

    if (hasRestrictedSampling) {
        delete generateData.temperature;
        delete generateData.top_p;
        delete generateData.top_k;
        delete generateData.frequency_penalty;
        delete generateData.presence_penalty;
        if (!preserveReasoning) {
            stripClaudeReasoningFields(generateData, { customReasoningParamName, customReasoningParamFormat });
        }
        return generateData;
    }

    if (!preserveReasoning && isClaudeNonThinkingModel(model)) {
        stripClaudeReasoningFields(generateData, { customReasoningParamName, customReasoningParamFormat });
    }

    return generateData;
}

/**
 * Removes penalty samplers that Grok reasoning models reject.
 * xAI errors the request instead of ignoring them, and proxies that relay Grok through an
 * OpenAI-compatible endpoint forward whatever they are given. Matches the model set the native
 * xAI path already strips these for, including provider-prefixed and tag-prefixed IDs.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @returns {Record<string, any>} The request data
 */
export function applyGrokModelParameterConstraints(generateData) {
    const model = normalizeModel(generateData?.model);

    if (!/(?:^|[/:~\]])grok-(?:3-mini|4|code)(?:[-./:_]|$)/i.test(model)) {
        return generateData;
    }

    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;

    return generateData;
}

/**
 * Checks whether a Z.AI model accepts the top-level `reasoning_effort` parameter.
 * Z.AI documents it from GLM-5.2 onwards; older GLM releases only take `thinking.type`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model accepts a reasoning effort
 */
export function zaiSupportsReasoningEffort(model) {
    const normalizedModel = normalizeModel(model);
    const version = normalizedModel.match(/(?:^|[/:~\]])glm-(\d+)(?:\.(\d+))?/);

    if (!version) {
        return false;
    }

    const major = Number(version[1]);
    const minor = Number(version[2] ?? 0);

    return major > 5 || (major === 5 && minor >= 2);
}

/**
 * Checks whether a model ID targets Kimi K3, including provider-prefixed IDs.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is Kimi K3
 */
export function isKimiK3Model(model) {
    return /(?:^|[/:~\]])kimi-k3(?:[-./:_]|$)/i.test(normalizeModel(model));
}

/**
 * Removes request parameters fixed by the Kimi K3 API.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @returns {Record<string, any>} The request data
 */
export function applyKimiK3ModelParameterConstraints(generateData) {
    if (!isKimiK3Model(generateData?.model)) {
        return generateData;
    }

    delete generateData.temperature;
    delete generateData.top_p;
    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;
    delete generateData.n;
    delete generateData.thinking;

    return generateData;
}

/**
 * Applies model-specific non-policy parameter constraints and mutual exclusions
 * to a Chat Completion payload in place. Intended to run after `applySamplingParameterPolicy`.
 *
 * @param {Record<string, any>} payload Chat Completion request payload
 * @param {object} [options] Constraint options
 * @param {string} [options.source] Chat completion source identifier
 * @param {string} [options.model] Override model identifier when omitted from wire payload (e.g. Azure OpenAI)
 * @param {boolean} [options.preserveReasoning=false] Keep reasoning fields for native Claude handlers
 * @param {boolean} [options.skipTokenKeySwap=false] Keep token limit key unchanged (e.g. OpenAI Responses API)
 * @param {string} [options.customReasoningParamName] Configured custom reasoning parameter name
 * @param {string} [options.customReasoningParamFormat] Configured custom reasoning parameter format
 * @param {string} [options.reasoningEffort] Effective reasoning effort for conditional model rules
 * @param {ReadonlyArray<{ parameter: string, action: string }>} [options.decisions] Resolved policy decisions
 * @returns {Record<string, any>} The constrained payload
 */
export function applyChatCompletionModelConstraints(payload, options = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return payload;
    }

    const {
        source = payload.chat_completion_source ?? '',
        model: modelOverride,
        preserveReasoning = false,
        skipTokenKeySwap = false,
        customReasoningParamName,
        customReasoningParamFormat,
        reasoningEffort = payload.reasoning_effort,
        decisions,
    } = options;

    const model = String(modelOverride ?? payload.model ?? '').trim();
    const normalizedSource = String(source ?? '').trim().toLowerCase();
    const normalizedEffort = typeof reasoningEffort === 'string'
        ? reasoningEffort.trim().toLowerCase()
        : '';

    if (isClaudeModel(model)) {
        // SillyBunny: apply explicit disable checkboxes before mutual exclusion so one never drops both samplers.
        if (payload.claude_disable_temperature) {
            delete payload.temperature;
        }
        if (payload.claude_disable_top_p) {
            delete payload.top_p;
        }

        if (isClaudeNoSamplingModel(model)) {
            delete payload.temperature;
            delete payload.top_p;
            delete payload.top_k;
            delete payload.frequency_penalty;
            delete payload.presence_penalty;
            if (!preserveReasoning) {
                stripClaudeReasoningFields(payload, { customReasoningParamName, customReasoningParamFormat });
            }
        } else {
            if (!preserveReasoning && isClaudeNonThinkingModel(model)) {
                stripClaudeReasoningFields(payload, { customReasoningParamName, customReasoningParamFormat });
            }
            if (!preserveReasoning && payload.thinking?.type === 'enabled') {
                delete payload.temperature;
                delete payload.top_p;
                delete payload.top_k;
            } else if (isClaudeLimitedSamplingModel(model)
                && hasDefinedOwnProperty(payload, 'temperature')
                && hasDefinedOwnProperty(payload, 'top_p')) {
                const tempInclude = Array.isArray(decisions)
                    && decisions.some(d => d.parameter === 'temperature' && d.action === 'include');
                const topPInclude = Array.isArray(decisions)
                    && decisions.some(d => d.parameter === 'top_p' && d.action === 'include');
                if (topPInclude && !tempInclude) {
                    delete payload.temperature;
                } else if (tempInclude && !topPInclude) {
                    delete payload.top_p;
                } else if (Number(payload.top_p) < 1) {
                    delete payload.temperature;
                } else {
                    delete payload.top_p;
                }
            }
        }
    }

    if (isGeminiNoSamplingModel(model)) {
        delete payload.temperature;
        delete payload.top_p;
        delete payload.top_k;
        delete payload.candidateCount;
        delete payload.frequency_penalty;
        delete payload.presence_penalty;
    }

    applyGrokModelParameterConstraints(payload);
    applyKimiK3ModelParameterConstraints(payload);
    // Keep applyClaudeModelParameterConstraints wired through a direct caller on non-modelOverride payloads.
    if (modelOverride === undefined) {
        applyClaudeModelParameterConstraints(payload, {
            preserveReasoning,
            customReasoningParamName,
            customReasoningParamFormat,
        });
    }

    if (isOpenAiOSeriesModel(model)) {
        if (!skipTokenKeySwap) {
            swapMaxTokensToCompletion(payload);
        }
        delete payload.logprobs;
        delete payload.top_logprobs;
        delete payload.stop;
        delete payload.logit_bias;
        delete payload.temperature;
        delete payload.top_p;
        delete payload.frequency_penalty;
        delete payload.presence_penalty;
        if (/(?:^|[/:~\]])o1(?:[-./:_]|$)/i.test(normalizeModel(model))) {
            if (Array.isArray(payload.messages)) {
                payload.messages = payload.messages.map(msg => (
                    msg && typeof msg === 'object' && msg.role === 'system'
                        ? { ...msg, role: 'user' }
                        : msg
                ));
            }
            delete payload.n;
            delete payload.tools;
            delete payload.tool_choice;
        }
    }

    if (isGpt5Model(model)) {
        if (!skipTokenKeySwap) {
            swapMaxTokensToCompletion(payload);
        }
        delete payload.logprobs;
        delete payload.top_logprobs;
        if (isGpt5ChatLatestModel(model)) {
            delete payload.tools;
            delete payload.tool_choice;
        } else {
            delete payload.frequency_penalty;
            delete payload.presence_penalty;
            delete payload.logit_bias;
            delete payload.stop;
            if (isGpt5NoSamplingModel(model)) {
                delete payload.temperature;
                delete payload.top_p;
            }
        }
    }

    if (isGpt6Model(model)) {
        if (!skipTokenKeySwap) {
            swapMaxTokensToCompletion(payload);
        }
        const alwaysNoSampling = isGpt6AlwaysNoSamplingModel(model);
        if (alwaysNoSampling || normalizedEffort !== 'none') {
            delete payload.temperature;
            delete payload.top_p;
            delete payload.logprobs;
            delete payload.top_logprobs;
        }
        if (alwaysNoSampling) {
            delete payload.frequency_penalty;
            delete payload.presence_penalty;
            if (OPENAI_GPT6_NO_TOOLS_SOURCES.has(normalizedSource)) {
                delete payload.logit_bias;
                delete payload.stop;
            }
        }
        if (OPENAI_GPT6_NO_TOOLS_SOURCES.has(normalizedSource)
            && (alwaysNoSampling || isGpt6TerraModel(model) || normalizedEffort !== 'none')) {
            delete payload.tools;
            delete payload.tool_choice;
        }
    }

    return payload;
}
