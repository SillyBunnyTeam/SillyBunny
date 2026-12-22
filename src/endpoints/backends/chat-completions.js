/* eslint-disable dot-notation */
import { createHmac } from 'node:crypto';
import process from 'node:process';
import { validateHeaderValue } from 'node:http';
import https from 'node:https';
import { text } from 'node:stream/consumers';
import { StringDecoder } from 'node:string_decoder'; // SillyBunny: decode streaming SSE bytes safely across split multi-byte UTF-8 chunks.
import nodeUtil from 'node:util';
import express from 'express';
import fetch from 'node-fetch';
import urlJoin from 'url-join';
import { getLocalPromptCacheValue, isLikelyLocalServerUrl } from '../../../public/scripts/local-url-utils.js';
import { getLinkApiBaseUrl, getLinkApiRequestFormat } from '../../../public/scripts/linkapi-utils.js';
import { applyGrokModelParameterConstraints, applyKimiK3ModelParameterConstraints, isKimiK3Model, zaiSupportsReasoningEffort } from '../../../public/scripts/openai-model-capabilities.js';
import { applyGenerationRequestControls, requestUsesReasoning } from '../../../public/scripts/generation-request-controls.js';
import { CustomAuthError, redactCustomKey, resolveCustomAuth } from '../../custom-auth.js';
import { applyAdditionalBodyParameters, getAdditionalHeaders, getAdditionalParameters } from '../../additional-parameters.js';

import {
    AIMLAPI_HEADERS,
    AZURE_OPENAI_KEYS,
    CHAT_COMPLETION_SOURCES,
    GEMINI_SAFETY,
    // SillyBunny: no reasoning effort maps, because toWireReasoningEffort() in src/reasoning-effort.js spells every effort.
    OPENAI_REASONING_EFFORT_MODELS,
    OPENAI_VERBOSITY_MODELS,
    OPENROUTER_HEADERS,
    VERTEX_SAFETY,
    SILICONFLOW_ENDPOINT,
    MINIMAX_ENDPOINT,
    ZAI_ENDPOINT,
    POLLINATIONS_ENDPOINT,
} from '../../constants.js';
import {
    forwardFetchResponse,
    // SillyBunny: a provider 401 reaches the browser as 400, see getRelayedStatus().
    getRelayedStatus,
    abortOnRequestClose,
    getConfigValue,
    pollStreamingRequestConnection,
    tryParse,
    uuidv4,
    mergeObjectWithYaml,
    color,
    trimTrailingSlash,
    flattenSchema,
    summarizeLlmPayloadForLog,
    isValidHostLabel,
    excludeKeysByYaml,
} from '../../util.js';
import { isRequestCancellationError } from '../../request-cancellation.js';
import { getResumableGeneration } from '../../resumable-generations.js';
import {
    convertClaudeMessages,
    convertGooglePrompt,
    convertTextCompletionPrompt,
    convertCohereMessages,
    convertMistralMessages,
    convertAI21Messages,
    convertXAIMessages,
    getPromptNames,
    calculateClaudeBudgetTokens,
    calculateGoogleBudgetTokens,
    postProcessPrompt,
    PROMPT_PROCESSING_TYPE,
    addAssistantPrefix,
    seedKimiK3PartialReasoning,
    embedOpenRouterMedia,
    addReasoningContentToToolCalls,
    addOpenRouterSignatures,
} from '../../prompt-converters.js';
// SillyBunny: hardened prompt cache marker placement, sticky session keys, and OpenRouter cache capability caching live in their own module.
import {
    applyClaudeRequestCaching,
    applyElectronHubRequestCaching,
    applyNanoGptRequestCaching,
    applyOpenAiSessionCacheKey,
    applyOpenRouterRequestCaching,
    applySessionRoutingKey,
    isOpenRouterGeminiModel,
} from '../../prompt-caching.js';
import { applyReasoningEffortNormalization, toOptionalWireReasoningEffort, toWireReasoningEffort } from '../../reasoning-effort.js';
import { isBunRuntime } from '../../runtime.js';
import {
    capFirstGenerateContentBody,
    collectGenerateContentHops,
    collectInteractionHops,
    continueGenerateContentStream,
    continueInteractionStream,
    getGenerateContentText,
    getVertexApiVersion,
    mergeGenerateContentHops,
    mergeInteractionHops,
} from '../../gemini-long-decode.js';

import { readSecret, SECRET_KEYS } from '../secrets.js';
import { NANOGPT_HOST } from '../../nanogpt-host.js';
import {
    getTokenizerModel,
    getSentencepiceTokenizer,
    getTiktokenTokenizer,
    sentencepieceTokenizers,
    TEXT_COMPLETION_MODELS,
    webTokenizers,
    getWebTokenizer,
} from '../tokenizers.js';
import { getVertexAIAuth, getProjectIdFromServiceAccount, getGoogleApiBaseUrl, invalidateVertexAIAuthCache } from '../google.js';
import { getCookieSecret } from '../../users.js';
import { fetchGoogleModels, GoogleModelsHttpError } from './google-models.js';
// SillyBunny: the KoboldCpp Chat Completion request code lives in its own module to keep this file close to upstream.
import { finalizeKoboldCppChatBody, getKoboldCppChatConnection, getKoboldCppChatRequest } from './koboldcpp-chat.js';
// SillyBunny: the browser shows the provider's own message instead of only the HTTP reason.
import { extractProviderMessage } from '../../../public/scripts/sillybunny-provider-message.js';
// SillyBunny: validate Vertex, Azure, and Workers AI URL segments before sending provider credentials.
import { encodeSafePathSegment, isSafeVertexRegion } from '../../provider-url-validation.js';
import { addClientNameHeaders } from '../../additional-headers.js';

const API_OPENAI = 'https://api.openai.com/v1';
const API_CLAUDE = 'https://api.anthropic.com/v1';
const API_MISTRAL = 'https://api.mistral.ai/v1';
const API_COHERE_V1 = 'https://api.cohere.ai/v1';
const API_COHERE_V2 = 'https://api.cohere.ai/v2';
const API_PERPLEXITY = 'https://api.perplexity.ai';
const API_GROQ = 'https://api.groq.com/openai/v1';
const API_MAKERSUITE = 'https://generativelanguage.googleapis.com';
const API_VERTEX_AI = 'https://us-central1-aiplatform.googleapis.com';
const API_AI21 = 'https://api.ai21.com/studio/v1';
const API_CHUTES = 'https://llm.chutes.ai/v1';
const API_ELECTRONHUB = 'https://api.electronhub.ai/v1';
const API_NANOGPT = `${NANOGPT_HOST}/api/v1`;
const API_DEEPSEEK = 'https://api.deepseek.com/beta';
const API_XAI = 'https://api.x.ai/v1';
const API_AIMLAPI = 'https://api.aimlapi.com/v1';
const API_POLLINATIONS = 'https://gen.pollinations.ai/v1';
const API_POLLINATIONS_ANON = 'https://text.pollinations.ai/v1';
const API_MOONSHOT = 'https://api.moonshot.ai/v1';
const API_FIREWORKS = 'https://api.fireworks.ai/inference/v1';
const API_COMETAPI = 'https://api.cometapi.com/v1';
const API_ZAI_COMMON = 'https://api.z.ai/api/paas/v4';
const API_ZAI_CODING = 'https://api.z.ai/api/coding/paas/v4';
const API_SILICONFLOW = 'https://api.siliconflow.com/v1';
const API_SILICONFLOW_CN = 'https://api.siliconflow.cn/v1';
const API_MINIMAX = 'https://api.minimax.io/v1';
const API_MINIMAX_CN = 'https://api.minimaxi.com/v1';
const API_WORKERS_AI = 'https://api.cloudflare.com/client/v4/accounts';
const API_OPENROUTER = 'https://openrouter.ai/api/v1';

/**
 * Lazily-cached HMAC key (instance cookie secret) for session-affinity hashing.
 * @type {string|undefined}
 */
let affinityKey;
function getAffinityKey() {
    if (affinityKey === undefined) {
        affinityKey = getCookieSecret(globalThis.DATA_ROOT);
    }
    return affinityKey;
}

/**
 * Gets OpenRouter transforms based on the request.
 * @param {import('express').Request} request Express request
 * @returns {string[] | undefined} OpenRouter transforms
 */
function getOpenRouterTransforms(request) {
    switch (request.body.middleout) {
        case 'on':
            return ['middle-out'];
        case 'off':
            return [];
        case 'auto':
            return undefined;
    }
}

/**
 * Gets OpenRouter plugins based on the request.
 * @param {import('express').Request} request
 * @returns {any[]} OpenRouter plugins
 */
function getOpenRouterPlugins(request) {
    const plugins = [];

    if (request.body.enable_web_search) {
        plugins.push({ 'id': 'web' });
    }

    return plugins;
}

export function shouldIncludeOpenRouterQuantizations(requestBody) {
    return Array.isArray(requestBody.quantizations)
        && requestBody.quantizations.length > 0
        && !Object.hasOwn(requestBody, 'secret_id');
}

function hasCustomReasoningParamConfig(requestBody) {
    return requestBody.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM
        && typeof requestBody.custom_reasoning_param_name === 'string'
        && requestBody.custom_reasoning_param_name.trim().length > 0
        && typeof requestBody.custom_reasoning_param_format === 'string'
        && requestBody.custom_reasoning_param_format.trim().length > 0;
}

function resolveCustomOpenAiReasoningEffort(requestBody) {
    return toOptionalWireReasoningEffort(requestBody.reasoning_effort);
}

function shouldEnableCustomReasoning(requestBody) {
    if (typeof requestBody.include_reasoning === 'boolean') {
        return requestBody.include_reasoning;
    }

    return Boolean(requestBody.reasoning_effort && !['auto', 'none'].includes(String(requestBody.reasoning_effort)));
}

function applyCustomReasoningParameters(bodyParams, requestBody) {
    if (!hasCustomReasoningParamConfig(requestBody)) {
        return;
    }

    const paramName = String(requestBody.custom_reasoning_param_name ?? '').trim();
    const format = String(requestBody.custom_reasoning_param_format ?? '').trim();
    if (!paramName || !format) {
        return;
    }

    const enabledValue = String(requestBody.custom_reasoning_enabled_value ?? 'enabled').trim() || 'enabled';
    const disabledValue = String(requestBody.custom_reasoning_disabled_value ?? 'disabled').trim() || 'disabled';
    const isEnabled = shouldEnableCustomReasoning(requestBody);

    switch (format) {
        case 'openai': {
            const reasoningEffort = resolveCustomOpenAiReasoningEffort(requestBody);
            if (reasoningEffort !== undefined) {
                bodyParams[paramName] = reasoningEffort;
            }
            break;
        }
        case 'boolean':
            bodyParams[paramName] = isEnabled;
            break;
        case 'string':
            bodyParams[paramName] = isEnabled ? enabledValue : disabledValue;
            break;
        case 'thinking_object':
            bodyParams[paramName] = { type: isEnabled ? enabledValue : disabledValue };
            break;
    }
}

function getOpenAiCompatibleServerUrl(requestBody) {
    return requestBody.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM ? requestBody.custom_url : '';
}

function applyLocalPromptCacheScope(bodyParams, requestBody) {
    if (requestBody.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM) {
        return;
    }

    const serverUrl = getOpenAiCompatibleServerUrl(requestBody);
    if (!isLikelyLocalServerUrl(serverUrl)) {
        return;
    }

    // SillyBunny: helper generations must explicitly opt out, because some
    // local llama.cpp servers default to --cache-prompt for every request.
    bodyParams.cache_prompt = getLocalPromptCacheValue(requestBody.cacheScope);
}

function formatVerboseGenerationPayload(payload) {
    const fullPayload = summarizeLlmPayloadForLog(payload, { includeText: true });

    try {
        return JSON.stringify(fullPayload, null, 2);
    } catch {
        return nodeUtil.inspect(fullPayload, { depth: null, colors: true, maxArrayLength: null, maxStringLength: null });
    }
}

function logVerboseGenerationRequest(provider, request, payload) {
    if (!request.body.log_prompts) {
        return;
    }

    // SillyBunny: keep full prompt payload diagnostics available through the existing prompt-log toggle.
    const metadata = `type=${request.body.type} source=${request.body.chat_completion_source} model=${request.body.model} stream=${request.body.stream}`;
    const payloadText = formatVerboseGenerationPayload(payload);
    console.log(`[ChatCompletions] ${provider} request payload: ${metadata}\n${payloadText}`);
}

/**
 * Hacky way to use JSON schema only if json_object format is supported.
 * @param {object} bodyParams Additional body parameters
 * @param {object[]} messages Array of messages
 * @param {object} jsonSchema JSON schema object
 */
function setJsonObjectFormat(bodyParams, messages, jsonSchema) {
    bodyParams['response_format'] = {
        type: 'json_object',
    };
    const message = {
        role: 'user',
        content: `JSON schema for the response:\n${JSON.stringify(jsonSchema.value, null, 4)}`,
    };
    messages.push(message);
}

function fetchBunLinkApiStream(url, options) {
    return new Promise((resolve, reject) => {
        const { body, ...requestOptions } = options;
        const upstreamRequest = https.request(url, requestOptions, upstreamResponse => {
            upstreamRequest.setTimeout(0);
            const status = upstreamResponse.statusCode ?? 500;
            resolve({
                ok: status >= 200 && status < 300,
                status,
                statusText: upstreamResponse.statusMessage ?? '',
                body: upstreamResponse,
                text: () => text(upstreamResponse),
            });
        });

        upstreamRequest.once('error', reject);
        upstreamRequest.end(body);
    });
}

/**
 * Sends a request to Claude API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendClaudeRequest(request, response) {
    const apiUrl = new URL(request.body.reverse_proxy || API_CLAUDE).toString();
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.CLAUDE);
    const divider = '-'.repeat(process.stdout.columns);

    if (!apiKey) {
        console.warn(color.red(`Claude API key is missing.\n${divider}`));
        return response.status(400).send({ error: true });
    }

    try {
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);
        const additionalHeaders = {};
        const betaHeaders = ['output-128k-2025-02-19', 'context-1m-2025-08-07'];
        const useTools = Array.isArray(request.body.tools) && request.body.tools.length > 0;
        const useSystemPrompt = Boolean(request.body.use_sysprompt);
        const convertedPrompt = convertClaudeMessages(request.body.messages, request.body.assistant_prefill, useSystemPrompt, useTools, getPromptNames(request));
        // SillyBunny: claude-fable-5 support (substring match also catches router ids like 'anthropic/claude-fable-5')
        const isFableModel = /claude-fable/.test(request.body.model);
        const useNativeJsonOutput = /claude-(fable-5-[12]|opus-5-5|sonnet-5-5|haiku-5-5)/.test(request.body.model);
        const isClaude5Model = /claude-(opus-5|sonnet-5|haiku-5)/.test(request.body.model);
        // SillyBunny: the 5.5 models of Opus and Sonnet take their own thinking type when no effort is picked (see the null-budget branch below).
        const isOpus55Model = /claude-opus-5-5(?:[-/:]|$)/.test(request.body.model);
        const isSonnet55Model = /claude-sonnet-5-5(?:[-/:]|$)/.test(request.body.model);
        const useThinking = /^claude-(3-7|opus-4|sonnet-4|haiku-4-5|opus-4-5|opus-4-6|sonnet-4-6|opus-4-7)/.test(request.body.model) || isFableModel || isClaude5Model;
        const useWebSearch = (/^claude-(3-5|3-7|opus-4|sonnet-4|haiku-4-5|opus-4-5|opus-4-6|sonnet-4-6|opus-4-7)/.test(request.body.model) || isFableModel || isClaude5Model) && Boolean(request.body.enable_web_search);
        const isLimitedSampling = /^claude-(opus-4-1|sonnet-4-5|haiku-4-5|opus-4-5|opus-4-6|opus-4-7|opus-4-8|sonnet-4-6)/.test(request.body.model);
        const useVerbosity = /^claude-(opus-4-5|opus-4-6|sonnet-4-6|opus-4-7|opus-4-8)/.test(request.body.model) || isFableModel || isClaude5Model;
        const noPrefillModel = /^claude-(opus-4-6|sonnet-4-6|opus-4-7|opus-4-8)/.test(request.body.model) || isFableModel || isClaude5Model;
        // SillyBunny: read per request so a saved config applies without a restart.
        const enableAdaptiveThinking = getConfigValue('claude.enableAdaptiveThinking', true, 'boolean');
        const isAdaptiveModel = /^claude-(opus-4-7|opus-4-8)/.test(request.body.model) || isFableModel || isClaude5Model || (enableAdaptiveThinking && /^claude-(opus-4-6|sonnet-4-6)/.test(request.body.model));
        const noSamplingModel = /^claude-(opus-4-7|opus-4-8)/.test(request.body.model) || isFableModel || isClaude5Model;
        let fixThinkingPrefill = false;
        // Add custom stop sequences
        const stopSequences = [];
        if (Array.isArray(request.body.stop)) {
            stopSequences.push(...request.body.stop);
        }

        const requestBody = {
            /** @type {any} */ system: [],
            messages: convertedPrompt.messages,
            model: request.body.model,
            max_tokens: request.body.max_tokens,
            stop_sequences: stopSequences,
            temperature: request.body.temperature,
            top_p: request.body.top_p,
            top_k: request.body.top_k > 0 ? request.body.top_k : undefined,
            stream: request.body.stream,
        };
        if (useSystemPrompt) {
            requestBody.system = convertedPrompt.systemPrompt;
        } else {
            delete requestBody.system;
        }
        let claudeFunctionTools;
        if (useTools) {
            betaHeaders.push('tools-2024-05-16');
            requestBody.tool_choice = { type: request.body.tool_choice };
            claudeFunctionTools = request.body.tools
                .filter(tool => tool.type === 'function')
                .map(tool => tool.function)
                .map(fn => ({ name: fn.name, description: fn.description, input_schema: flattenSchema(fn.parameters, request.body.chat_completion_source) }));
            requestBody.tools = claudeFunctionTools;
        }

        // Fable 5.1 and 5.2, Opus 5.5 and Sonnet 5.5 reject forced tools. Haiku 5.5 accepts them, but a forced tool skips its thinking.
        // All of them support native JSON outputs.
        if (request.body.json_schema) {
            if (useNativeJsonOutput) {
                requestBody.output_config = {
                    format: {
                        type: 'json_schema',
                        schema: request.body.json_schema.value,
                    },
                };
            } else {
                const jsonTool = {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description || 'Well-formed JSON object',
                    input_schema: request.body.json_schema.value,
                };
                requestBody.tools = [...(requestBody.tools || []), jsonTool];
                requestBody.tool_choice = { type: 'tool', name: request.body.json_schema.name };
            }
        }

        if (useWebSearch) {
            const webSearchTool = [{
                'type': 'web_search_20250305',
                'name': 'web_search',
            }];
            requestBody.tools = [...webSearchTool, ...(requestBody.tools || [])];
        }

        // SillyBunny: apply system, tool, and depth breakpoints within Anthropic's 4-breakpoint limit and live config.
        applyClaudeRequestCaching({
            requestBody: request.body,
            systemPrompt: convertedPrompt.systemPrompt,
            tools: claudeFunctionTools,
            allTools: requestBody.tools,
            messages: convertedPrompt.messages,
            useSystemPrompt,
            betaHeaders,
        });

        // SillyBunny: apply the claude_disable_* flags first, and let the limited-sampling rule act only when
        // both samplers remain. Otherwise one disabled sampler makes the rule drop the other, and no sampler is sent.
        if (request.body.claude_disable_temperature) {
            delete requestBody.temperature;
        }

        if (request.body.claude_disable_top_p) {
            delete requestBody.top_p;
        }

        if (noSamplingModel) {
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        } else if (isLimitedSampling && requestBody.temperature !== undefined && requestBody.top_p !== undefined) {
            if (requestBody.top_p < 1) {
                delete requestBody.temperature;
            } else {
                delete requestBody.top_p;
            }
        }

        const reasoningEffort = request.body.reasoning_effort;
        const includeReasoning = Boolean(request.body.include_reasoning);
        const budgetTokens = calculateClaudeBudgetTokens(requestBody.max_tokens, reasoningEffort, requestBody.stream, isAdaptiveModel);

        // Adaptive thinking: returns a string effort level (like Gemini 3)
        if (useThinking && typeof budgetTokens === 'string') {
            fixThinkingPrefill = true;
            requestBody.thinking = { type: 'adaptive' };
            if (noSamplingModel && includeReasoning) {
                requestBody.thinking.display = 'summarized';
            }
            requestBody.output_config ??= {};
            requestBody.output_config.effort = budgetTokens;
            // top_k is not allowed in adaptive mode
            delete requestBody.top_k;
        } else if (useThinking && (isFableModel || isClaude5Model) && reasoningEffort === 'auto' && includeReasoning) {
            // Fable/Claude 5 auto thinking is already enabled, but readable summaries require an explicit display request.
            fixThinkingPrefill = true;
            requestBody.thinking = { type: 'adaptive', display: 'summarized' };
        } else if (useThinking && Number.isInteger(budgetTokens)) {
            // Traditional thinking: returns a numeric budget
            fixThinkingPrefill = true;
            const minThinkTokens = 1024;
            if (requestBody.max_tokens <= minThinkTokens) {
                const newValue = requestBody.max_tokens + minThinkTokens;
                console.warn(color.yellow(`Claude thinking requires a minimum of ${minThinkTokens} response tokens.`));
                console.info(color.blue(`Increasing response length to ${newValue}.`));
                requestBody.max_tokens = newValue;
            }
            requestBody.thinking = {
                type: 'enabled',
                budget_tokens: budgetTokens,
            };

            // NO I CAN'T SILENTLY IGNORE THE TEMPERATURE.
            delete requestBody.temperature;
            delete requestBody.top_p;
            delete requestBody.top_k;
        } else if (isClaude5Model && budgetTokens === null) {
            // SillyBunny: with no effort picked, thinking is switched off explicitly. Opus 5.5 rejects `disabled`, so it gets adaptive thinking.
            // Sonnet 5.5 also rejects `disabled`, and `between_tools` is its way to turn off up-front thinking. That type accepts no `display` field.
            if (isOpus55Model) {
                requestBody.thinking = { type: 'adaptive' };
                if (includeReasoning) {
                    requestBody.thinking.display = 'summarized';
                }
            } else if (isSonnet55Model) {
                requestBody.thinking = { type: 'between_tools' };
            } else {
                requestBody.thinking = { type: 'disabled' };
            }
        }

        if ((fixThinkingPrefill || noPrefillModel) && convertedPrompt.messages.length && convertedPrompt.messages[convertedPrompt.messages.length - 1].role === 'assistant') {
            convertedPrompt.messages[convertedPrompt.messages.length - 1].role = 'user';
        }

        // Verbosity = 'effort' (same values as OpenAI) - only if not already set by adaptive thinking
        if (useVerbosity && request.body.verbosity && !requestBody.output_config?.effort) {
            betaHeaders.push('effort-2025-11-24');
            requestBody.output_config ??= {};
            requestBody.output_config.effort = request.body.verbosity;
        }

        if (betaHeaders.length) {
            additionalHeaders['anthropic-beta'] = betaHeaders.join(',');
        }

        logVerboseGenerationRequest('Claude', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /messages so reverse proxies do not receive //messages.
        const requestUrl = trimTrailingSlash(apiUrl) + '/messages';
        const requestOptions = {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            headers: {
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
                'x-api-key': apiKey,
                ...additionalHeaders,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
        };
        // SillyBunny: node-fetch's stream pipeline leaks Bun timeout rejections; direct HTTPS preserves global agents.
        const generateResponse = isBunRuntime() && request.body.stream && request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI
            ? await fetchBunLinkApiStream(requestUrl, requestOptions)
            : await fetch(requestUrl, requestOptions);

        if (request.body.stream) {
            // Pipe remote SSE stream to Express response
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const generateResponseText = await generateResponse.text();
                console.warn(color.red(`Claude API returned error: ${generateResponse.status} ${generateResponse.statusText}\n${generateResponseText}\n${divider}`));
                // SillyBunny: forward upstream error body/status so the client toast shows the real cause (401→400 per forwardFetchResponse convention)
                const errorBody = tryParse(generateResponseText) ?? { error: { message: generateResponseText || generateResponse.statusText } };
                return response.status(getRelayedStatus(response, generateResponse.status)).send(errorBody);
            }

            /** @type {any} */
            const generateResponseJson = await generateResponse.json();
            // SillyBunny: scan all content blocks for the first text block, not just
            // content[0]. When adaptive thinking is enabled, content[0] is a thinking
            // block ({ type: 'thinking', thinking: '...' }) with no .text property,
            // causing empty responses for Fable and other thinking-enabled models.
            const textBlock = Array.isArray(generateResponseJson?.content)
                ? generateResponseJson.content.find(block => block?.type === 'text')
                : null;
            const responseText = textBlock?.text || generateResponseJson?.content?.[0]?.text || '';
            console.debug('Claude response:', summarizeLlmPayloadForLog(generateResponseJson));

            // Wrap it back to OAI format + save the original content
            const reply = { choices: [{ 'message': { 'content': responseText } }], content: generateResponseJson.content };
            return response.send(reply);
        }
    } catch (error) {
        console.error(color.red(`Error communicating with Claude: ${error}\n${divider}`));
        if (!response.headersSent) {
            return response.status(500).send({ error: true });
        }
    }
}

/**
 * Sends a request to Google AI API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendMakerSuiteRequest(request, response) {
    const useVertexAi = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.VERTEXAI;
    const apiName = useVertexAi ? 'Google Vertex AI' : 'Google AI Studio';
    let apiUrl;
    let apiKey;

    let authHeader;
    let authType;
    let cachedVertexProjectId = null;
    let vertexServiceAccountCacheKey = null;

    if (useVertexAi) {
        apiUrl = new URL(request.body.reverse_proxy || API_VERTEX_AI);

        try {
            const auth = await getVertexAIAuth(request);
            authHeader = auth.authHeader;
            authType = auth.authType;
            cachedVertexProjectId = auth.projectId ?? null;
            vertexServiceAccountCacheKey = auth.serviceAccountCacheKey ?? null;
            console.debug(`Using Vertex AI authentication type: ${authType}`);
        } catch (error) {
            console.warn(`${apiName} authentication failed: ${error.message}`);
            return response.status(400).send({ error: true, message: error.message });
        }
    } else {
        apiUrl = new URL(request.body.reverse_proxy || API_MAKERSUITE);
        apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE);

        if (!request.body.reverse_proxy && !apiKey) {
            console.warn(`${apiName} API key is missing.`);
            return response.status(400).send({ error: true });
        }

        authHeader = `Bearer ${apiKey}`;
        authType = 'api_key';
    }

    const model = String(request.body.model);
    const stream = Boolean(request.body.stream);
    const enableWebSearch = Boolean(request.body.enable_web_search);
    const requestImages = Boolean(request.body.request_images);
    // SillyBunny: a missing effort means 'auto'. String(undefined) would give the level 'undefined'.
    const reasoningEffort = String(request.body.reasoning_effort || 'auto');
    const includeReasoning = Boolean(request.body.include_reasoning);
    const aspectRatio = String(request.body.request_image_aspect_ratio);
    const imageSize = String(request.body.request_image_resolution);
    const isGemma = model.includes('gemma');
    const isLearnLM = model.includes('learnlm');
    const isGemini4Model = m => typeof m === 'string' && /^gemini-(?:4|helium)(?:-|$)/.test(m);
    const isGemini4 = isGemini4Model(model);

    const responseMimeType = request.body.responseMimeType ?? (request.body.json_schema ? 'application/json' : undefined);
    const responseSchema = request.body.responseSchema ?? (request.body.json_schema ? request.body.json_schema.value : undefined);

    const generationConfig = {
        stopSequences: request.body.stop,
        candidateCount: 1,
        maxOutputTokens: request.body.max_tokens,
        temperature: request.body.temperature,
        topP: request.body.top_p,
        topK: request.body.top_k || undefined,
        responseMimeType: responseMimeType,
        responseSchema: responseSchema,
        seed: request.body.seed,
    };

    function getGeminiBody() {
        // #region UGLY MODEL LISTS AREA
        const imageGenerationModels = [
            'gemini-2.0-flash-exp',
            'gemini-2.0-flash-exp-image-generation',
            'gemini-2.0-flash-preview-image-generation',
            'gemini-2.5-flash-image-preview',
            'gemini-2.5-flash-image',
            'gemini-3-pro-image',
            'gemini-3.1-flash-image',
            'gemini-3.1-flash-lite-image', // SillyBunny: Nano Banana 2 Lite image output
            'gemini-nano-banana-2.1', // SillyBunny: Nano Banana 2.1 image output
        ];

        const isGemini4Model = m => typeof m === 'string' && /^gemini-(?:4|helium)(?:-|$)/.test(m);
        const isThinkingConfigModel = m => isGemini4Model(m) || (/^gemini-2.5-(flash|pro)/.test(m) && !/-image(-preview)?$/.test(m)) || (/^gemini-3[.\d]*-(flash|pro)/.test(m)) || /^gemini-nano-banana/.test(m); // SillyBunny: Gemini 4 and Nano Banana take thinkingLevel
        const isImageSizeModel = m => /^gemini-(?:3|nano-banana)/.test(m) && !/flash-lite-image/.test(m); // SillyBunny: Nano Banana takes imageSize, and gemini-3.1-flash-lite-image renders only at 1K, so it gets none
        // https://ai.google.dev/gemini-api/docs/latest-model#api-changes-and-parameter-updates
        const noSamplingModel = isGemini4Model(model) || /gemini-3\.[678]-flash|gemini-3\.5-flash-lite|gemini-nano-banana/.test(model); // SillyBunny: Gemini 4 and Nano Banana ignore sampling parameters

        const noSearchModels = [
            'gemini-2.0-flash-lite',
            'gemini-2.0-flash-lite-001',
            'gemini-2.0-flash-lite-preview-02-05',
            'gemini-robotics-er-1.5-preview',
            'gemini-3.1-flash-lite-image', // SillyBunny: gemini-3.1-flash-lite-image has no Google Search grounding
        ];
        // #endregion

        if (!Array.isArray(generationConfig.stopSequences) || !generationConfig.stopSequences.length) {
            delete generationConfig.stopSequences;
        }

        if (noSamplingModel) {
            delete generationConfig.temperature;
            delete generationConfig.topP;
            delete generationConfig.topK;
            delete generationConfig.candidateCount;
        }

        // SillyBunny: no per-request output cap here for Gemini 4. gemini-long-decode.js lowers the limit of the first non-streaming
        // request only and sends the full limit with each continuation token, so the reply can reach the user's limit.
        // A cap on this body would end the reply at the cap, and the Vertex URL would use v1, which has no continuation tokens.

        const enableImageModality = requestImages && imageGenerationModels.includes(model);
        const enableImageConfig = enableImageModality && (aspectRatio || imageSize);
        if (enableImageModality) {
            generationConfig.responseModalities = ['text', 'image'];
            if (enableImageConfig) {
                generationConfig.imageConfig = {};
                if (imageSize && isImageSizeModel(model)) {
                    generationConfig.imageConfig.imageSize = imageSize;
                }
                if (aspectRatio) {
                    generationConfig.imageConfig.aspectRatio = aspectRatio;
                }
            }
        }

        const useSystemPrompt = !enableImageModality && !isGemma && request.body.use_sysprompt;

        const tools = [];
        const prompt = convertGooglePrompt(request.body.messages, model, useSystemPrompt, getPromptNames(request));
        const safetySettings = [...GEMINI_SAFETY, ...(useVertexAi ? VERTEX_SAFETY : [])];

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0 && !enableImageModality && !isGemma) {
            const functionDeclarations = [];
            const customTools = [];
            for (const tool of request.body.tools) {
                if (tool.type === 'function') {
                    if (tool.function.parameters?.$schema) {
                        delete tool.function.parameters.$schema;
                    }
                    if (tool.function.parameters?.properties && Object.keys(tool.function.parameters.properties).length === 0) {
                        delete tool.function.parameters;
                    }
                    functionDeclarations.push(tool.function);
                } else if (tool[tool.type]) {
                    customTools.push({ [tool.type]: tool[tool.type] });
                }
            }
            if (functionDeclarations.length > 0) {
                tools.push({ function_declarations: functionDeclarations });
            }
            // Custom tools are only supported when no function calling is present
            if (functionDeclarations.length === 0 && customTools.length > 0) {
                tools.push(...customTools);
            }
        }

        if (enableWebSearch && !enableImageModality && !isGemma && !isLearnLM && !noSearchModels.includes(model)) {
            // Tool use with function calling is unsupported
            if (!tools.some(t => t.function_declarations)) {
                tools.push({ google_search: {} });
            }
        }

        if (isThinkingConfigModel(model)) {
            const thinkingConfig = {};
            const shouldIncludeThoughts = includeReasoning;

            const thinkingBudget = calculateGoogleBudgetTokens(generationConfig.maxOutputTokens, reasoningEffort, model);
            if (typeof thinkingBudget === 'number' && Number.isInteger(thinkingBudget)) {
                thinkingConfig.thinkingBudget = thinkingBudget;
            }

            if (typeof thinkingBudget === 'string' && thinkingBudget.length > 0) {
                thinkingConfig.thinkingLevel = isGemini4 ? thinkingBudget.toUpperCase() : thinkingBudget;
            }

            // Vertex doesn't allow mixing disabled thinking with includeThoughts
            if (shouldIncludeThoughts && useVertexAi && thinkingBudget === 0) {
                console.info('Thinking budget is 0, but includeThoughts is true. Thoughts will not be included in the response.');
            } else if (shouldIncludeThoughts) {
                thinkingConfig.includeThoughts = true;
            }

            if (Object.keys(thinkingConfig).length > 0) {
                generationConfig.thinkingConfig = thinkingConfig;
            }
        }

        let body = {
            contents: prompt.contents,
            safetySettings: safetySettings,
            generationConfig: generationConfig,
        };

        if (useSystemPrompt && Array.isArray(prompt.system_instruction.parts) && prompt.system_instruction.parts.length) {
            body.systemInstruction = prompt.system_instruction;
        }

        if (tools.length) {
            body.tools = tools;

            const toolChoice = request.body.tool_choice;
            let functionCallingConfig;

            // Translate OpenAI's `tool_choice` to Gemini's `functionCallingConfig`
            if (typeof toolChoice === 'string') {
                switch (toolChoice) {
                    case 'none':
                        functionCallingConfig = { mode: 'NONE' };
                        break;
                    case 'required':
                        functionCallingConfig = { mode: 'ANY' };
                        break;
                    case 'auto':
                        functionCallingConfig = { mode: 'AUTO' };
                        break;
                }
            } else if (typeof toolChoice === 'object' && toolChoice?.function?.name) {
                // Force a specific function call
                functionCallingConfig = {
                    mode: 'ANY',
                    allowedFunctionNames: [toolChoice.function.name],
                };
            }

            if (functionCallingConfig) {
                body.toolConfig = { functionCallingConfig };
            }
        }

        return body;
    }

    const body = getGeminiBody();
    logVerboseGenerationRequest(apiName, request, body);

    try {
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);

        const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
        const responseType = (stream ? 'streamGenerateContent' : 'generateContent');
        // SillyBunny: validate model, region, and projectId so crafted inputs cannot redirect Google or Vertex credentials.
        const encodedModel = encodeSafePathSegment(model);
        if (!encodedModel) {
            return response.status(400).send({ error: true });
        }

        let url;
        let headers = {
            'Content-Type': 'application/json',
        };

        if (useVertexAi) {
            // SillyBunny: Vertex keeps v1 unless the request can need long decode.
            const vertexApiVersion = getVertexApiVersion(model, body.generationConfig?.maxOutputTokens);
            if (authType === 'express') {
                // For Express mode (API key authentication), use the key parameter
                const keyParam = authHeader.replace('Bearer ', '');
                const region = request.body.vertexai_region || 'us-central1';
                if (!isSafeVertexRegion(region) || !isValidHostLabel(region)) {
                    console.warn('Vertex AI region is not valid');
                    return response.status(400).send({ error: true });
                }
                const projectId = request.body.vertexai_express_project_id;
                const hasProjectId = projectId !== undefined && projectId !== null && projectId !== '';
                const encodedProjectId = hasProjectId ? encodeSafePathSegment(projectId) : null;
                if (hasProjectId && !encodedProjectId) {
                    return response.status(400).send({ error: true });
                }
                const baseUrl = region === 'global'
                    ? 'https://aiplatform.googleapis.com'
                    : `https://${region}-aiplatform.googleapis.com`;
                url = encodedProjectId
                    ? `https://aiplatform.googleapis.com/${vertexApiVersion}/projects/${encodedProjectId}/locations/${region}/publishers/google/models/${encodedModel}:${responseType}?key=${keyParam}${stream ? '&alt=sse' : ''}`
                    : `${baseUrl}/${vertexApiVersion}/publishers/google/models/${encodedModel}:${responseType}?key=${keyParam}${stream ? '&alt=sse' : ''}`;
            } else if (authType === 'full') {
                // For Full mode (service account authentication), use project-specific URL
                // SillyBunny: reuse cached projectId from getVertexAIAuth instead of reading and parsing the secret twice.
                let projectId = cachedVertexProjectId;
                if (!projectId) {
                    const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT);
                    if (!serviceAccountJson) {
                        console.warn('Vertex AI Service Account JSON is missing.');
                        return response.status(400).send({ error: true });
                    }

                    try {
                        const serviceAccount = JSON.parse(serviceAccountJson);
                        projectId = getProjectIdFromServiceAccount(serviceAccount);
                    } catch (error) {
                        console.error('Failed to extract project ID from Service Account JSON:', error);
                        return response.status(400).send({ error: true });
                    }
                }
                const region = request.body.vertexai_region || 'us-central1';
                const encodedProjectId = encodeSafePathSegment(projectId);
                if (!isSafeVertexRegion(region) || !isValidHostLabel(region) || !encodedProjectId) {
                    console.warn('Vertex AI region or project ID is not valid');
                    return response.status(400).send({ error: true });
                }
                // Handle global region differently - no region prefix in hostname
                if (region === 'global') {
                    url = `https://aiplatform.googleapis.com/${vertexApiVersion}/projects/${encodedProjectId}/locations/${region}/publishers/google/models/${encodedModel}:${responseType}${stream ? '?alt=sse' : ''}`;
                } else {
                    url = `https://${region}-aiplatform.googleapis.com/${vertexApiVersion}/projects/${encodedProjectId}/locations/${region}/publishers/google/models/${encodedModel}:${responseType}${stream ? '?alt=sse' : ''}`;
                }
                headers['Authorization'] = authHeader;
            } else {
                // For proxy mode, use the original URL with Authorization header
                const baseUrl = getGoogleApiBaseUrl(apiUrl.toString(), vertexApiVersion);
                url = `${baseUrl}/publishers/google/models/${encodedModel}:${responseType}${stream ? '?alt=sse' : ''}`;
                headers['Authorization'] = authHeader;
            }
        } else {
            const baseUrl = getGoogleApiBaseUrl(apiUrl.toString(), apiVersion);
            url = `${baseUrl}/models/${encodedModel}:${responseType}?key=${apiKey}${stream ? '&alt=sse' : ''}`;
        }

        const sendRequest = requestBody => {
            const bodyWithParameters = applyAdditionalBodyParameters(structuredClone(requestBody), getAdditionalParameters(request.body));
            if (Object.hasOwn(requestBody, 'continuationToken')) bodyWithParameters.continuationToken = requestBody.continuationToken;
            return fetch(url, {
                body: JSON.stringify(bodyWithParameters),
                method: 'POST',
                headers: { ...headers, ...getAdditionalHeaders(getAdditionalParameters(request.body)) },
                signal: controller.signal,
                // SillyBunny: long thinking can send no bytes for longer than Bun's default fetch idle timeout, and 0 turns that timeout off.
                timeout: 0,
            });
        };

        // SillyBunny: Gemini 4 can split one reply across requests, so gemini-long-decode.js asks for the rest and joins it.
        const firstBody = capFirstGenerateContentBody(body, model, stream);
        const generateResponse = await sendRequest(firstBody);
        // SillyBunny: evict cached Vertex OAuth2 token on 401 so revoked or expired tokens refresh immediately.
        if (useVertexAi && authType === 'full' && generateResponse.status === 401 && vertexServiceAccountCacheKey) {
            invalidateVertexAIAuthCache(vertexServiceAccountCacheKey);
        }
        const sendHop = (continuationToken) => {
            getResumableGeneration(request)?.extendLifetime();
            return sendRequest({ ...body, continuationToken });
        };

        if (stream) {
            try {
                // SillyBunny: every Gemini model goes through the stitcher, because a stream that drops ends with the cut-off event that the page reads as a cut-off reply.
                const streamResponse = continueGenerateContentStream(generateResponse, sendHop, controller.signal);
                // Pipe remote SSE stream to Express response
                forwardFetchResponse(streamResponse, response, request, () => controller.abort());
            } catch (error) {
                console.error('Error forwarding streaming response:', error);
                if (!response.headersSent) {
                    return response.status(500).send({ error: true });
                }
            }
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`${apiName} API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }

            const hops = await collectGenerateContentHops(await generateResponse.json(), sendHop, controller.signal, firstBody !== body);
            /** @type {any} */
            const generateResponseJson = mergeGenerateContentHops(hops);

            const candidates = generateResponseJson?.candidates;
            if (!candidates || candidates.length === 0) {
                let message = `${apiName} API returned no candidate`;
                console.warn(message, generateResponseJson);
                if (generateResponseJson?.promptFeedback?.blockReason) {
                    message += `\nPrompt was blocked due to : ${generateResponseJson.promptFeedback.blockReason}`;
                }
                return response.send({ error: { message } });
            }

            const responseContent = candidates[0].content ?? candidates[0].output;
            const functionCall = (candidates?.[0]?.content?.parts ?? []).some(part => part.functionCall);
            const inlineData = (candidates?.[0]?.content?.parts ?? []).some(part => part.inlineData);
            console.debug(`${apiName} response:`, summarizeLlmPayloadForLog(generateResponseJson));

            const responseText = getGenerateContentText(hops);
            // SillyBunny: these finishes mean the model stopped before it finished the reply, and the client must know that.
            const isCutOff = ['MAX_TOKENS', 'CONTINUATION'].includes(candidates[0].finishReason);
            if (!responseText && !functionCall && !inlineData) {
                let message = isCutOff ? 'Gemini spent its output limit on thinking and wrote no reply. Try a lower Reasoning Effort or a higher Max Response Length.' : `${apiName} Candidate text empty`;
                console.warn(message, generateResponseJson);
                return response.send({ error: { message } });
            }

            // Wrap it back to OAI format (responseContent includes thought signatures in parts array)
            const reply = { choices: [{ 'message': { 'content': responseText }, 'finish_reason': isCutOff ? 'length' : undefined }], responseContent };
            return response.send(reply);
        }
    } catch (error) {
        console.error(`Error communicating with ${apiName} API:`, error);
        if (!response.headersSent) {
            return response.status(500).send({ error: true });
        }
    }
}

/**
 * Sends a request to AI21 API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendAI21Request(request, response) {
    if (!request.body) return response.sendStatus(400);

    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AI21);
    if (!apiKey) {
        console.warn('AI21 API key is missing.');
        return response.status(400).send({ error: true });
    }

    const bodyParams = {};
    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);
    // Hack to support JSON schema
    if (request.body.json_schema) {
        bodyParams.response_format = {
            type: 'json_object',
        };
        const message = {
            role: 'user',
            content: `JSON schema for the response:\n${JSON.stringify(request.body.json_schema.value, null, 4)}`,
        };
        request.body.messages.push(message);
    }
    const convertedPrompt = convertAI21Messages(request.body.messages, getPromptNames(request));
    const body = {
        messages: convertedPrompt,
        model: request.body.model,
        max_tokens: request.body.max_tokens,
        temperature: request.body.temperature,
        top_p: request.body.top_p,
        stop: request.body.stop,
        stream: request.body.stream,
        tools: request.body.tools,
        ...bodyParams,
    };
    const options = {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            ...getAdditionalHeaders(getAdditionalParameters(request.body)),
        },
        body: JSON.stringify(applyAdditionalBodyParameters(body, getAdditionalParameters(request.body))),
        signal: controller.signal,
    };

    logVerboseGenerationRequest('AI21', request, body);

    try {
        const generateResponse = await fetch(API_AI21 + '/chat/completions', options);
        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`AI21 API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('AI21 response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with AI21 API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to MistralAI API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendMistralAIRequest(request, response) {
    const apiUrl = new URL(request.body.reverse_proxy || API_MISTRAL).toString();
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MISTRALAI);

    if (!apiKey) {
        console.warn('MistralAI API key is missing.');
        return response.status(400).send({ error: true });
    }

    try {
        const messages = convertMistralMessages(request.body.messages, getPromptNames(request));
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);

        const requestBody = {
            'model': request.body.model,
            'messages': messages,
            'temperature': request.body.temperature,
            'top_p': request.body.top_p,
            'frequency_penalty': request.body.frequency_penalty,
            'presence_penalty': request.body.presence_penalty,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'safe_prompt': request.body.safe_prompt,
            'random_seed': request.body.seed === -1 ? undefined : request.body.seed,
            'stop': Array.isArray(request.body.stop) && request.body.stop.length > 0 ? request.body.stop : undefined,
        };

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            requestBody['tools'] = request.body.tools;
            requestBody['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.json_schema) {
            requestBody['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        // SillyBunny: Mistral documents prompt_cache_key as a hint that raises the chance of a prompt cache hit.
        applySessionRoutingKey({
            requestBody: request.body,
            target: requestBody,
            field: 'prompt_cache_key',
            namespace: 'mistralai',
            affinityKey: getAffinityKey,
            userHandle: request.user?.profile?.handle,
        });

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
            timeout: 0,
        };

        logVerboseGenerationRequest('MistralAI', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);
        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`MistralAI API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('MistralAI response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with MistralAI API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to Cohere API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendCohereRequest(request, response) {
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.COHERE);
    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    if (!apiKey) {
        console.warn('Cohere API key is missing.');
        return response.status(400).send({ error: true });
    }

    try {
        const convertedHistory = convertCohereMessages(request.body.messages, getPromptNames(request));
        const tools = [];
        const toolChoice = String(request.body.tool_choice ?? '').toUpperCase();

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            tools.push(...request.body.tools);
            tools.forEach(tool => {
                if (tool?.function?.parameters?.$schema) {
                    delete tool.function.parameters.$schema;
                }
            });
        }

        // https://docs.cohere.com/reference/chat
        const requestBody = {
            stream: Boolean(request.body.stream),
            model: request.body.model,
            messages: convertedHistory.chatHistory,
            temperature: request.body.temperature,
            max_tokens: request.body.max_tokens,
            k: request.body.top_k > 0 ? request.body.top_k : undefined,
            p: request.body.top_p,
            seed: request.body.seed,
            stop_sequences: request.body.stop,
            frequency_penalty: request.body.frequency_penalty,
            presence_penalty: request.body.presence_penalty,
            documents: [],
            tools: tools,
            tool_choice: ['REQUIRED', 'NONE'].includes(toolChoice) ? toolChoice : undefined,
        };

        const canDoSafetyMode = String(request.body.model).endsWith('08-2024');
        if (canDoSafetyMode) {
            requestBody.safety_mode = 'OFF';
        }

        if (request.body.json_schema) {
            requestBody.response_format = {
                type: 'json_schema',
                schema: request.body.json_schema.value,
            };
        }

        logVerboseGenerationRequest('Cohere', request, requestBody);

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
            timeout: 0,
        };

        const apiUrl = API_COHERE_V2 + '/chat';

        if (request.body.stream) {
            const stream = await fetch(apiUrl, config);
            forwardFetchResponse(stream, response, request, () => controller.abort());
        } else {
            const generateResponse = await fetch(apiUrl, config);
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`Cohere API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('Cohere response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with Cohere API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to DeepSeek API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendDeepSeekRequest(request, response) {
    const apiUrl = new URL(request.body.reverse_proxy || API_DEEPSEEK).toString();
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.DEEPSEEK);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('DeepSeek API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};
        // SillyBunny: this handler gates reasoning_effort and tool-call reasoning_content on the model id, so deepseek-flash has to match.
        const isThinkingModel = /(?:^|-)reasoner$|deepseek-v4|deepseek-flash/i.test(String(request.body.model || ''));

        if (request.body.logprobs > 0 && !isThinkingModel) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (isThinkingModel && request.body.reasoning_effort && !['auto', 'none'].includes(request.body.reasoning_effort)) {
            bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;

            // DeepSeek doesn't permit empty required arrays
            bodyParams.tools.forEach(tool => {
                const required = tool?.function?.parameters?.required;
                if (Array.isArray(required) && required.length === 0) {
                    delete tool.function.parameters.required;
                }
            });
        }

        // Hack to support JSON schema
        if (request.body.json_schema) {
            bodyParams.response_format = {
                type: 'json_object',
            };
            const message = {
                role: 'user',
                content: `JSON schema for the response:\n${JSON.stringify(request.body.json_schema.value, null, 4)}`,
            };
            request.body.messages.push(message);
        }

        const processedMessages = addAssistantPrefix(postProcessPrompt(request.body.messages, PROMPT_PROCESSING_TYPE.SEMI_TOOLS, getPromptNames(request)), bodyParams.tools, 'prefix');

        if (isThinkingModel && bodyParams.tools) {
            addReasoningContentToToolCalls(processedMessages);
        } else if (isThinkingModel) {
            for (const message of processedMessages) {
                if (message && typeof message === 'object' && 'reasoning_content' in message) {
                    delete message.reasoning_content;
                }
            }
        }

        const requestBody = {
            'messages': processedMessages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'stop': request.body.stop,
            'seed': request.body.seed,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('DeepSeek', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`DeepSeek API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('DeepSeek response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with DeepSeek API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to XAI API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendXaiRequest(request, response) {
    const apiUrl = new URL(request.body.reverse_proxy || API_XAI).toString();
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.XAI);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('xAI API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (request.body.logprobs > 0) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        if (request.body.reasoning_effort && !['auto', 'none'].includes(request.body.reasoning_effort)) {
            bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    strict: request.body.json_schema.strict ?? true,
                    schema: request.body.json_schema.value,
                },
            };
        }

        const processedMessages = request.body.messages = convertXAIMessages(request.body.messages, getPromptNames(request));

        const requestBody = {
            'messages': processedMessages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'max_completion_tokens': request.body.max_completion_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'seed': request.body.seed,
            'n': request.body.n,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
        };

        // SillyBunny: xAI routes requests with the same x-grok-conv-id to the server that holds their prompt cache.
        applySessionRoutingKey({
            requestBody: request.body,
            target: config.headers,
            field: 'x-grok-conv-id',
            namespace: 'xai',
            affinityKey: getAffinityKey,
            userHandle: request.user?.profile?.handle,
        });

        logVerboseGenerationRequest('xAI', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`xAI API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('xAI response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with xAI API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to AI/ML API.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendAimlapiRequest(request, response) {
    const apiUrl = API_AIMLAPI;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AIMLAPI);

    if (!apiKey) {
        console.warn('AI/ML API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (request.body.logprobs > 0) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
        const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
        if (wireEffort !== undefined) {
            bodyParams['reasoning_effort'] = wireEffort;
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        const requestBody = {
            'messages': request.body.messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens ?? request.body.max_completion_tokens, // SillyBunny: a profile override can set only max_completion_tokens.
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'seed': request.body.seed,
            'n': request.body.n,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...AIMLAPI_HEADERS,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('AI/ML API', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn(`AI/ML API returned error: ${generateResponse.status} ${generateResponse.statusText} ${errorText}`);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('AI/ML API response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with AI/ML API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to Electron Hub.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendElectronHubRequest(request, response) {
    const apiUrl = API_ELECTRONHUB;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.ELECTRONHUB);

    if (!apiKey) {
        console.warn('Electron Hub key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (request.body.enable_web_search) {
            bodyParams['web_search'] = true;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
        const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
        if (wireEffort !== undefined) {
            bodyParams['reasoning_effort'] = wireEffort;
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        // SillyBunny: apply Claude system prompt and depth cache markers with live config and safe block selection.
        applyElectronHubRequestCaching({
            requestBody: request.body,
            messages: request.body.messages,
            tools: request.body.tools,
            model: request.body.model,
        });

        const requestBody = {
            'messages': request.body.messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens ?? request.body.max_completion_tokens, // SillyBunny: a profile override can set only max_completion_tokens.
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'top_k': request.body.top_k > 0 ? request.body.top_k : undefined,
            'logit_bias': request.body.logit_bias,
            'seed': request.body.seed,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('Electron Hub', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn('Electron Hub returned error: ', errorText);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('Electron Hub response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with Electron Hub: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to Chutes.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendChutesRequest(request, response) {
    const apiUrl = API_CHUTES;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.CHUTES);

    if (!apiKey) {
        console.warn('Chutes key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        let bodyParams = {};

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        if (request.body.logprobs > 0) {
            bodyParams['top_logprobs'] = request.body.logprobs;
            bodyParams['logprobs'] = true;
        }

        if (request.body.json_schema) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    description: request.body.json_schema.description,
                    schema: request.body.json_schema.value,
                    strict: request.body.json_schema.strict ?? true,
                },
            };
        }

        // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
        const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
        if (wireEffort !== undefined) {
            bodyParams['reasoning_effort'] = wireEffort;
        }

        const requestBody = {
            'messages': request.body.messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens ?? request.body.max_completion_tokens, // SillyBunny: a profile override can set only max_completion_tokens.
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'repetition_penalty': request.body.repetition_penalty,
            'min_p': request.body.min_p,
            'top_p': request.body.top_p,
            'top_k': request.body.top_k > 0 ? request.body.top_k : undefined,
            'seed': request.body.seed,
            'stop': request.body.stop,
            'logit_bias': request.body.logit_bias,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('Chutes', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);

        if (request.body.stream) {
            forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        } else {
            if (!generateResponse.ok) {
                const errorText = await generateResponse.text();
                console.warn('Chutes returned error: ', errorText);
                const errorJson = tryParse(errorText) ?? { error: true };
                return response.status(500).send(errorJson);
            }
            const generateResponseJson = await generateResponse.json();
            console.debug('Chutes response:', summarizeLlmPayloadForLog(generateResponseJson));
            return response.send(generateResponseJson);
        }
    } catch (error) {
        console.error('Error communicating with Chutes: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a request to MiniMax.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendMinimaxRequest(request, response) {
    const apiUrl = request.body.minimax_endpoint === MINIMAX_ENDPOINT.CN
        ? API_MINIMAX_CN : API_MINIMAX;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.MINIMAX, request.body.secret_id);

    if (!apiKey) {
        console.warn('MiniMax key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        // MiniMax does not allow consecutive messages with the same role.
        const messages = postProcessPrompt(request.body.messages, PROMPT_PROCESSING_TYPE.MERGE_TOOLS, getPromptNames(request));

        let bodyParams = {};

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        const requestBody = {
            'messages': messages,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.model === 'M2-her' ? Math.min(request.body.max_tokens, 2048) : request.body.max_tokens,
            'stream': request.body.stream,
            'top_p': request.body.top_p,
            'stop': request.body.stop,
            ...bodyParams,
        };

        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
                ...getAdditionalHeaders(getAdditionalParameters(request.body)),
            },
            body: JSON.stringify(applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body))),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('MiniMax', request, requestBody);

        // SillyBunny: strip trailing slash on base URL before appending /chat/completions.
        const generateResponse = await fetch(trimTrailingSlash(apiUrl) + '/chat/completions', config);

        if (request.body.stream) {
            return forwardFetchResponse(generateResponse, response, request, () => controller.abort());
        }

        if (!generateResponse.ok) {
            const errorText = await generateResponse.text();
            console.warn('MiniMax returned error: ', errorText);
            const errorJson = tryParse(errorText) ?? { error: true };
            return response.status(500).send(errorJson);
        }

        const generateResponseJson = await generateResponse.json();
        console.debug('MiniMax response:', summarizeLlmPayloadForLog(generateResponseJson));
        return response.send(generateResponseJson);
    } catch (error) {
        console.error('Error communicating with MiniMax: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        } else {
            response.end();
        }
    }
}

/**
 * Sends a chat completion request to Azure OpenAI.
 * @param {express.Request} request Express request object (contains request.body with all generate_data)
 * @param {express.Response} response Express response object
 */
async function sendAzureOpenAIRequest(request, response) {
    // 1. GATHER & VALIDATE SETTINGS
    const { azure_base_url, azure_deployment_name, azure_api_version } = request.body;
    const apiKey = readSecret(request.user.directories, SECRET_KEYS.AZURE_OPENAI);
    if (!azure_base_url || !azure_deployment_name || !azure_api_version || !apiKey) {
        return response.status(400).send({
            error: {
                message: 'Azure OpenAI configuration is incomplete. Please provide Base URL, Deployment Name, API Version, and API Key in the connection settings.',
            },
        });
    }

    // 2. PREPARE THE REQUEST
    // SillyBunny: validate the Azure deployment name as a single path segment to prevent path traversal on the Azure host.
    const encodedDeploymentName = encodeSafePathSegment(azure_deployment_name);
    if (!encodedDeploymentName) {
        return response.status(400).send({
            error: {
                message: 'Azure OpenAI deployment name is invalid.',
            },
        });
    }
    const url = new URL(`/openai/deployments/${encodedDeploymentName}/chat/completions`, azure_base_url);
    url.searchParams.set('api-version', azure_api_version);
    const endpointUrl = url.toString();

    // Create the base payload with all standard parameters
    const apiRequestBody = /** @type {any} */ ({});
    for (const key of AZURE_OPENAI_KEYS) {
        if (Object.hasOwn(request.body, key)) {
            apiRequestBody[key] = request.body[key];
        }
    }

    // SillyBunny: attached after the whitelist copy so a client-supplied prompt_cache_key never passes through.
    applySessionRoutingKey({
        requestBody: request.body,
        target: apiRequestBody,
        field: 'prompt_cache_key',
        namespace: 'azure_openai',
        affinityKey: getAffinityKey,
        userHandle: request.user?.profile?.handle,
    });

    // Handle Structured Output (JSON Mode) by translating the custom `json_schema` object.
    if (request.body.json_schema) {
        apiRequestBody['response_format'] = {
            type: 'json_schema',
            json_schema: {
                name: request.body.json_schema.name,
                strict: request.body.json_schema.strict ?? true,
                schema: request.body.json_schema.value,
            },
        };
    }

    // Adjust logprobs for Azure OpenAI, which follows the OpenAI Chat Completions API spec.
    if (typeof apiRequestBody.logprobs === 'number' && apiRequestBody.logprobs > 0) {
        apiRequestBody.top_logprobs = apiRequestBody.logprobs;
        apiRequestBody.logprobs = true;
    }

    // Do not send reasoning effort to models which do not support it
    // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
    const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
    if (wireEffort !== undefined && OPENAI_REASONING_EFFORT_MODELS.includes(request.body.model)) {
        apiRequestBody['reasoning_effort'] = wireEffort;
    } else {
        delete apiRequestBody['reasoning_effort'];
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    const config = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
            ...getAdditionalHeaders(getAdditionalParameters(request.body)),
        },
        body: JSON.stringify(applyAdditionalBodyParameters(apiRequestBody, getAdditionalParameters(request.body))),
        signal: controller.signal,
    };

    console.info(`Sending request to Azure OpenAI: ${endpointUrl}`);
    logVerboseGenerationRequest('Azure OpenAI', request, apiRequestBody);
    try {
        const fetchResponse = await fetch(endpointUrl, config);

        if (request.body.stream) {
            return forwardFetchResponse(fetchResponse, response, request, () => controller.abort());
        }

        if (fetchResponse.ok) {
            /** @type {any} */
            const json = await fetchResponse.json();
            console.debug('Azure OpenAI response:', summarizeLlmPayloadForLog(json));
            return response.send(json);
        }

        const text = await fetchResponse.text();
        const data = tryParse(text) || { error: { message: fetchResponse.statusText || 'Unknown error occurred' } };
        return response.status(500).send(data);
    } catch (error) {
        const message = error.name === 'AbortError'
            ? 'Request was aborted by the client.'
            : (error.message || 'An unknown network error occurred.');
        return response.status(500).send({ error: { message, ...error } });
    }
}

export const router = express.Router();

router.post('/status', async function (request, statusResponse) {
    try {
        if (!request.body) return statusResponse.sendStatus(400);
        const customAuth = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM
            ? resolveCustomAuth(request.user.directories, request.body) : undefined;

        let apiUrl = '';
        let apiKey = '';
        let headers = {};
        let queryParams = {};

        if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)) {
            apiUrl = new URL(request.body.reverse_proxy || API_OPENAI).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CLAUDE) {
            apiUrl = new URL(request.body.reverse_proxy || API_CLAUDE).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.CLAUDE);

            if (!apiKey && !request.body.reverse_proxy) {
                console.warn('Claude API key is missing.');
                return statusResponse.status(400).send({ error: true });
            }

            const modelsUrl = new URL(urlJoin(apiUrl, '/models'));
            modelsUrl.searchParams.set('limit', '1000');
            const anthropicHeaders = {
                'anthropic-version': '2023-06-01',
            };
            if (apiKey) {
                anthropicHeaders['x-api-key'] = apiKey;
            }

            try {
                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: anthropicHeaders,
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const models = Array.isArray(data?.data)
                        ? data.data.filter(model => model?.id).map(model => ({ ...model, id: model.id }))
                        : [];

                    console.info('Available Claude models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                }

                console.warn('Claude models endpoint failed:', response.status, response.statusText);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            } catch (error) {
                console.error('Error fetching Claude models:', error);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = API_OPENROUTER;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.OPENROUTER, request.body.secret_id);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
            apiUrl = new URL(request.body.reverse_proxy || API_MISTRAL).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MISTRALAI);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = customAuth?.endpoint ?? request.body.custom_url;
            apiKey = customAuth?.key ?? readSecret(request.user.directories, SECRET_KEYS.CUSTOM, request.body.secret_id);
            headers = {};
            mergeObjectWithYaml(headers, request.body.custom_include_headers);
            addClientNameHeaders(headers);
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COHERE) {
            apiUrl = API_COHERE_V1;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COHERE);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CHUTES) {
            apiUrl = API_CHUTES;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.CHUTES);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.ELECTRONHUB) {
            apiUrl = API_ELECTRONHUB;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.ELECTRONHUB);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API_NANOGPT;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.NANOGPT);
            headers = {};
            queryParams = { detailed: true };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.DEEPSEEK) {
            apiUrl = new URL(request.body.reverse_proxy || API_DEEPSEEK.replace('/beta', '')).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.DEEPSEEK);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.XAI) {
            apiUrl = new URL(request.body.reverse_proxy || API_XAI).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.XAI);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.AIMLAPI) {
            apiUrl = API_AIMLAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.AIMLAPI);
            headers = { ...AIMLAPI_HEADERS };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            const isAnonymous = request.body.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
            apiUrl = 'https://gen.pollinations.ai/text';
            apiKey = isAnonymous ? 'anonymous' : readSecret(request.user.directories, SECRET_KEYS.POLLINATIONS);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API_GROQ;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.GROQ);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            apiUrl = API_COMETAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COMETAPI);
            headers = {};
            throw new Error('This provider is temporarily disabled.');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            apiUrl = new URL(request.body.reverse_proxy || API_MOONSHOT).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MOONSHOT);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiKey = readSecret(request.user.directories, SECRET_KEYS.FIREWORKS);
            const modelsUrl = 'https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless%3Dtrue&pageSize=200';

            try {
                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: {
                        'Authorization': 'Bearer ' + apiKey,
                        ...headers,
                    },
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const models = Array.isArray(data?.models)
                        ? data.models
                            .filter(m => m?.contextLength > 0 && m?.kind !== 'EMBEDDING_MODEL')
                            .map(m => ({
                                id: m.name,
                                name: m.displayName,
                                context_length: m.contextLength,
                                supports_tools: m.supportsTools,
                                supports_image_input: m.supportsImageInput,
                            }))
                        : [];

                    // Add router versions (fast, ultrafast) for models that have them
                    const routerVariants = {
                        fast: {
                            'accounts/fireworks/models/glm-5p2': 'accounts/fireworks/routers/glm-5p2-fast',
                            'accounts/fireworks/models/kimi-k2p6': 'accounts/fireworks/routers/kimi-k2p6-fast',
                            'accounts/fireworks/models/kimi-k2p7-code': 'accounts/fireworks/routers/kimi-k2p7-code-fast',
                            'accounts/fireworks/models/glm-5p3': 'accounts/fireworks/routers/glm-5p3-fast',
                            'accounts/fireworks/models/kimi-k3': 'accounts/fireworks/routers/kimi-k3-fast',
                        },
                        ultrafast: {
                            'accounts/fireworks/models/deepseek-v4p1-flash-1017': 'accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast',
                            'accounts/fireworks/models/kimi-k3p1-pro': 'accounts/fireworks/routers/kimi-k3p1-pro-ultrafast',
                        },
                    };
                    for (const [variant, routers] of Object.entries(routerVariants)) {
                        for (const [standardId, routerId] of Object.entries(routers)) {
                            const standard = models.find(m => m.id === standardId);
                            if (standard) {
                                models.push({
                                    ...standard,
                                    id: routerId,
                                    name: `${standard.name} (${variant})`,
                                });
                            }
                        }
                    }

                    console.debug('Available Fireworks models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                } else {
                    console.warn('Fireworks models endpoint failed:', response.status, response.statusText);
                    return statusResponse.send({ error: true, data: { data: [] } });
                }
            } catch (error) {
                console.error('Error fetching Fireworks models:', error);
                return statusResponse.send({ error: true, data: { data: [] } });
            }
        } else if ([CHAT_COMPLETION_SOURCES.MAKERSUITE, CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS].includes(request.body.chat_completion_source)) {
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE);
            apiUrl = trimTrailingSlash(request.body.reverse_proxy || API_MAKERSUITE);
            const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
            const baseUrl = getGoogleApiBaseUrl(apiUrl, apiVersion);
            const modelsUrl = !apiKey && request.body.reverse_proxy
                ? `${baseUrl}/models`
                : `${baseUrl}/models?key=${apiKey}`;

            if (!apiKey && !request.body.reverse_proxy) {
                console.warn('Google AI Studio API key is missing.');
                return statusResponse.status(400).send({ error: true });
            }

            try {
                const models = await fetchGoogleModels(modelsUrl);
                console.info('Available Google AI Studio models:', models.map(m => m.id));
                return statusResponse.send({ data: models });
            } catch (error) {
                if (error instanceof GoogleModelsHttpError) {
                    console.warn('Google AI Studio models endpoint failed:', error.status, error.statusText);
                    return statusResponse.send({ error: true, bypass: true, data: { data: [] } });
                }

                console.error('Error fetching Google AI Studio models:', error);
                return statusResponse.send({ error: true, bypass: true, data: { data: [] } });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.VERTEXAI) {
            let auth;
            try {
                auth = await getVertexAIAuth(request);
            } catch (error) {
                console.warn(`Google Vertex AI authentication failed: ${error.message}`);
                return statusResponse.status(400).send({ error: true, message: error.message });
            }

            const region = request.body.vertexai_region || 'us-central1';
            // SillyBunny: validate the Vertex AI region and project ID before building the status URL.
            if (auth.authType !== 'proxy' && !isSafeVertexRegion(region)) {
                return statusResponse.status(400).send({ error: true, message: 'Invalid Vertex AI region.' });
            }
            const vertexHeaders = {};
            let modelsUrl;

            if (auth.authType === 'express') {
                const apiKey = auth.authHeader.replace('Bearer ', '');
                const projectId = request.body.vertexai_express_project_id;
                const hasProjectId = projectId !== undefined && projectId !== null && projectId !== '';
                const encodedProjectId = hasProjectId ? encodeSafePathSegment(projectId) : null;
                if (hasProjectId && !encodedProjectId) {
                    return statusResponse.status(400).send({ error: true, message: 'Invalid Vertex AI project ID.' });
                }
                const baseUrl = region === 'global'
                    ? 'https://aiplatform.googleapis.com/v1'
                    : `https://${region}-aiplatform.googleapis.com/v1`;
                const parent = encodedProjectId
                    ? `projects/${encodedProjectId}/locations/${region}/publishers/google`
                    : 'publishers/google';
                modelsUrl = new URL(`${baseUrl}/${parent}/models`);
                vertexHeaders['x-goog-api-key'] = apiKey;
            } else if (auth.authType === 'full') {
                // SillyBunny: reuse cached projectId from getVertexAIAuth instead of re-reading and parsing the secret.
                let projectId = auth.projectId ?? null;
                if (!projectId) {
                    const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT);
                    if (!serviceAccountJson) {
                        console.warn('Vertex AI Service Account JSON is missing.');
                        return statusResponse.status(400).send({ error: true });
                    }

                    try {
                        const serviceAccount = JSON.parse(serviceAccountJson);
                        projectId = getProjectIdFromServiceAccount(serviceAccount);
                    } catch (error) {
                        console.error('Failed to extract project ID from Service Account JSON:', error);
                        return statusResponse.status(400).send({ error: true });
                    }
                }
                const encodedProjectId = encodeSafePathSegment(projectId);
                if (!encodedProjectId) {
                    return statusResponse.status(400).send({ error: true, message: 'Invalid Vertex AI project ID.' });
                }

                const baseUrl = region === 'global'
                    ? 'https://aiplatform.googleapis.com/v1'
                    : `https://${region}-aiplatform.googleapis.com/v1`;
                modelsUrl = new URL(`${baseUrl}/projects/${encodedProjectId}/locations/${region}/publishers/google/models`);
                vertexHeaders['Authorization'] = auth.authHeader;
            } else {
                const apiUrl = trimTrailingSlash(request.body.reverse_proxy || API_VERTEX_AI);
                const baseUrl = getGoogleApiBaseUrl(apiUrl, 'v1');
                modelsUrl = new URL(`${baseUrl}/publishers/google/models`);
                vertexHeaders['Authorization'] = auth.authHeader;
            }

            modelsUrl.searchParams.set('pageSize', '1000');

            try {
                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: vertexHeaders,
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const rawModels = Array.isArray(data) ? data : data?.publisherModels || data?.models || data?.data || [];
                    const models = Array.isArray(rawModels)
                        ? rawModels
                            .map(model => ({ ...model, id: String(model?.id || model?.name || '').split('/').pop() }))
                            .filter(model => /^(gemini|gemma|learnlm)-/.test(model.id))
                            .filter(model => !Array.isArray(model.supportedGenerationMethods) || model.supportedGenerationMethods.includes('generateContent'))
                        : [];

                    console.info('Available Google Vertex AI models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                }

                console.warn('Google Vertex AI models endpoint failed:', response.status, response.statusText);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            } catch (error) {
                console.error('Error fetching Google Vertex AI models:', error);
                return statusResponse.send({ error: true, bypass: true, data: [] });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.AZURE_OPENAI) {
            const { azure_base_url, azure_deployment_name, azure_api_version } = request.body;
            const apiKey = readSecret(request.user.directories, SECRET_KEYS.AZURE_OPENAI);

            // 1) Validate configuration from the frontend
            if (!apiKey || !azure_base_url || !azure_deployment_name || !azure_api_version) {
                console.warn('Azure OpenAI status check failed: missing config from frontend.');
                return statusResponse.status(400).send({ error: true, message: 'Azure configuration is incomplete.' });
            }
            // SillyBunny: validate the Azure deployment name as a single path segment to prevent path traversal on the Azure host.
            const encodedDeploymentName = encodeSafePathSegment(azure_deployment_name);
            if (!encodedDeploymentName) {
                console.warn('Azure OpenAI status check failed: invalid deployment name.');
                return statusResponse.status(400).send({ error: true, message: 'Azure deployment name is invalid.' });
            }
            // 2) Build URLs using the URL API for consistency and robustness.
            const modelsUrl = new URL('/openai/models', azure_base_url);
            modelsUrl.searchParams.set('api-version', azure_api_version);

            const chatUrl = new URL(`/openai/deployments/${encodedDeploymentName}/chat/completions`, azure_base_url);
            chatUrl.searchParams.set('api-version', azure_api_version);

            // Map common status codes to user-friendly error messages
            const azureStatusErrorMap = {
                400: 'API version may be invalid for this resource.',
                401: 'Invalid API key or insufficient permissions.',
                403: 'Invalid API key or insufficient permissions.',
                404: 'Endpoint URL appears incorrect (404).',
            };

            try {
                // ---- A) GET /models: fast sanity check for endpoint + api key + api version ----
                const apiConfigTest = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: { 'api-key': apiKey, 'Accept': 'application/json' },
                });

                if (!apiConfigTest.ok) {
                    let errText = '';
                    try { errText = await apiConfigTest.text(); } catch { /* response body may be empty */ }

                    console.warn('Azure OpenAI GET /models failed:', apiConfigTest.status, apiConfigTest.statusText, errText || '');

                    const defaultMessage = `Azure Models endpoint error: ${apiConfigTest.statusText}`;
                    const message = azureStatusErrorMap[apiConfigTest.status] ?? defaultMessage;
                    // SillyBunny: a provider 401 reaches the browser as 400, see getRelayedStatus().
                    return statusResponse.status(getRelayedStatus(statusResponse, apiConfigTest.status)).send({ error: true, message });
                }

                // ---- B) POST /chat/completions: verify deployment + read underlying model ID ----
                // Small, deterministic probe to minimize cost/latency
                const modelPayload = {
                    messages: [{ role: 'user', content: 'Say word Hi' }],
                    stream: false,
                    max_completion_tokens: 5,
                };

                const modelRequest = await fetch(chatUrl, {
                    method: 'POST',
                    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
                    body: JSON.stringify(modelPayload),
                });

                let modelResponse;
                try {
                    modelResponse = await modelRequest.json();
                } catch {
                    modelResponse = { raw: 'Failed to parse JSON response from chat completions probe.' };
                }

                const modelId = /** @type {any} */ (modelResponse)?.model;
                if (!modelId) {
                    console.warn('Azure status check succeeded but could not find a model ID in the response.');
                    console.debug('Azure Response Body:', summarizeLlmPayloadForLog(modelResponse));
                    // Keep a benign success to avoid UX disruption in the UI
                    return statusResponse.send({ data: [] });
                }

                console.info(color.green('Azure OpenAI connection successful. Detected model:'), modelId);
                // Consistent response format: always an array of { id }
                return statusResponse.send({ data: [{ id: modelId }] });
            } catch (error) {
                console.error('Azure OpenAI status check connection error:', error);
                return statusResponse.status(500).send({ error: true, message: 'Failed to connect to the Azure endpoint.' });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            const defaultApiUrl = request.body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN
                ? API_SILICONFLOW_CN : API_SILICONFLOW;
            apiUrl = defaultApiUrl;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.SILICONFLOW);
            headers = {};
            queryParams = { type: 'text', sub_type: 'chat' };
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            apiKey = readSecret(request.user.directories, SECRET_KEYS.WORKERS_AI, request.body.secret_id);

            if (!apiKey) {
                console.warn('Cloudflare Workers AI API key is missing.');
                return statusResponse.status(400).send({ error: true });
            }

            try {
                const rawAccountId = typeof request.body.workers_ai_account_id === 'string' ? request.body.workers_ai_account_id.trim() : '';
                // SillyBunny: validate the Workers AI account ID path segment so dot segments cannot leave /accounts/.
                const encodedAccountId = encodeSafePathSegment(rawAccountId);
                if (!encodedAccountId) {
                    console.warn('Cloudflare Workers AI Account ID is missing or invalid.');
                    return statusResponse.status(400).send({ error: true });
                }

                const modelsUrl = new URL(`${API_WORKERS_AI}/${encodedAccountId}/ai/models/search`);
                modelsUrl.searchParams.set('task', 'Text Generation');
                modelsUrl.searchParams.set('per_page', '1000');

                const response = await fetch(modelsUrl, {
                    method: 'GET',
                    headers: {
                        'Authorization': 'Bearer ' + apiKey,
                    },
                });

                if (response.ok) {
                    /** @type {any} */
                    const data = await response.json();
                    const models = Array.isArray(data?.result)
                        ? data.result.map(model => ({ ...model, id: model.name }))
                        : [];

                    console.debug('Available Cloudflare Workers AI models:', models.map(m => m.id));
                    return statusResponse.send({ data: models });
                } else {
                    console.warn('Cloudflare Workers AI models endpoint failed:', response.status, response.statusText);
                    // SillyBunny: a provider 401 reaches the browser as 400, see getRelayedStatus().
                    return statusResponse.status(getRelayedStatus(statusResponse, response.status)).send({ error: true });
                }
            } catch (error) {
                console.error('Error fetching Cloudflare Workers AI models:', error);
                return statusResponse.status(500).send({ error: true });
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) {
            apiUrl = `${getLinkApiBaseUrl(request.body.linkapi_endpoint)}/v1`;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.LINKAPI, request.body.secret_id);
            headers = {};
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.KOBOLDCPP) {
            // SillyBunny: KoboldCpp's own Chat Completions API. Its key, when one is saved, is in the headers.
            const connection = getKoboldCppChatConnection(request);
            if (!connection) {
                console.warn('KoboldCpp API URL is not valid.');
                return statusResponse.status(400).send({ error: true });
            }
            ({ apiUrl, headers } = connection);
        } else {
            console.warn('This chat completion source is not supported yet.');
            return statusResponse.status(400).send({ error: true });
        }

        // SillyBunny: KoboldCpp needs a key only when it was started with a password.
        if (!apiKey && !request.body.reverse_proxy && ![CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.KOBOLDCPP].includes(request.body.chat_completion_source)) {
            console.warn('Chat Completion API key is missing.');
            return statusResponse.status(400).send({ error: true });
        }

        const modelsUrl = new URL(urlJoin(apiUrl, '/models'));
        Object.keys(queryParams).forEach(key => {
            modelsUrl.searchParams.append(key, queryParams[key]);
        });
        const response = await fetch(modelsUrl, {
            method: 'GET',
            headers: {
                ...(customAuth ? customAuth.headers : { Authorization: 'Bearer ' + apiKey }),
                ...headers,
            },
            redirect: customAuth?.redirect,
        });

        if (response.ok) {
            /** @type {any} */
            let data = await response.json();

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS && Array.isArray(data)) {
                data = { data: data.map(model => ({ id: model.name, ...model })) };
            }

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CHUTES && Array.isArray(data?.data)) {
                data.data = data.data
                    .filter(model => model?.id)
                    .map(model => {
                        if (model.pricing?.prompt !== undefined && model.pricing?.completion !== undefined) {
                            return {
                                ...model,
                                pricing: {
                                    ...model.pricing,
                                    input: model.pricing.prompt,
                                    output: model.pricing.completion,
                                },
                            };
                        }
                        return model;
                    });
            }

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COHERE && Array.isArray(data?.models)) {
                data.data = data.models.map(model => ({ id: model.name, ...model }));
            }

            statusResponse.send(data);

            if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER && Array.isArray(data?.data)) {
                let models = [];

                data.data.forEach(model => {
                    const context_length = model.context_length;
                    const tokens_dollar = Number(1 / (1000 * model.pricing?.prompt));
                    const tokens_rounded = (Math.round(tokens_dollar * 1000) / 1000).toFixed(0);
                    models[model.id] = {
                        tokens_per_dollar: tokens_rounded + 'k',
                        context_length: context_length,
                    };
                });

                console.info('Available OpenRouter models:', models);
            } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
                const models = data?.data;
                console.info(models);
            } else {
                const models = data?.data;

                if (Array.isArray(models)) {
                    const modelIds = models.filter(x => x && typeof x === 'object').map(x => x.id).sort();
                    console.info('Available models:', modelIds);
                } else {
                    console.warn('Chat Completion endpoint did not return a list of models.');
                }
            }
        } else {
            console.error('Chat Completion status check failed. Either Access Token is incorrect or API endpoint is down.');
            statusResponse.send({ error: true, data: { data: [] } });
        }
    } catch (e) {
        if (e instanceof CustomAuthError) return statusResponse.status(400).send({ error: { message: e.message, code: e.code } });
        console.error(e);

        if (!statusResponse.headersSent) {
            statusResponse.send({ error: true });
        } else {
            statusResponse.end();
        }
    }
});

router.post('/bias', async function (request, response) {
    if (!request.body || !Array.isArray(request.body))
        return response.sendStatus(400);

    try {
        const result = {};
        const model = getTokenizerModel(String(request.query.model || ''));

        // no bias for claude
        if (model == 'claude') {
            return response.send(result);
        }

        let encodeFunction;

        if (sentencepieceTokenizers.includes(model)) {
            const tokenizer = getSentencepiceTokenizer(model);
            const instance = await tokenizer?.get();
            if (!instance) {
                console.error('Tokenizer not initialized:', model);
                return response.send({});
            }
            encodeFunction = (text) => new Uint32Array(instance.encodeIds(text));
        } else if (webTokenizers.includes(model)) {
            const tokenizer = getWebTokenizer(model);
            const instance = await tokenizer?.get();
            if (!instance) {
                console.warn('Tokenizer not initialized:', model);
                return response.send({});
            }
            encodeFunction = (text) => new Uint32Array(instance.encode(text));
        } else {
            const tokenizer = getTiktokenTokenizer(model);
            encodeFunction = (tokenizer.encode.bind(tokenizer));
        }

        // SillyBunny: a function expression before the loop replaces upstream's function declaration after the return. ESLint's no-inner-declarations rule, which the root config is to enable, refuses a function declaration inside a block.
        /**
         * Gets tokenids for a given entry
         * @param {string} text Entry text
         * @param {(string) => Uint32Array} encode Function to encode text to token ids
         * @returns {Uint32Array} Array of token ids
         */
        const getEntryTokens = (text, encode) => {
            // Get raw token ids from JSON array
            if (text.trim().startsWith('[') && text.trim().endsWith(']')) {
                try {
                    const json = JSON.parse(text);
                    if (Array.isArray(json) && json.every(x => typeof x === 'number')) {
                        return new Uint32Array(json);
                    }
                } catch {
                    // ignore
                }
            }

            // Otherwise, get token ids from tokenizer
            return encode(text);
        };

        for (const entry of request.body) {
            if (!entry || !entry.text) {
                continue;
            }

            try {
                const tokens = getEntryTokens(entry.text, encodeFunction);

                for (const token of tokens) {
                    result[token] = entry.value;
                }
            } catch {
                console.warn('Tokenizer failed to encode:', entry.text);
            }
        }

        // not needed for cached tokenizers
        //tokenizer.free();
        return response.send(result);
    } catch (error) {
        console.error(error);
        return response.send({});
    }
});

/**
 * Converts Chat Completions messages array to Responses API input format.
 * Extracts system messages as instructions and converts the rest to input items.
 * @param {Array} messages Chat Completions messages array
 * @returns {{ input: Array, instructions: string|undefined }}
 */
// SillyBunny: lift only leading system/developer messages into instructions so mid-chat depth injections keep the static prefix cache intact.
function convertMessagesToResponsesFormat(messages) {
    if (!Array.isArray(messages)) {
        return { input: String(messages), instructions: undefined };
    }

    const systemParts = [];
    const inputItems = [];
    let seenConversationMessage = false;

    for (const msg of messages) {
        if (!seenConversationMessage && (msg.role === 'system' || msg.role === 'developer')) {
            if (typeof msg.content === 'string') {
                systemParts.push(msg.content);
            } else if (Array.isArray(msg.content)) {
                for (const part of msg.content) {
                    if (part.type === 'text') {
                        systemParts.push(part.text);
                    }
                }
            }
        } else {
            seenConversationMessage = true;
            const role = (msg.role === 'assistant' || msg.role === 'system' || msg.role === 'developer')
                ? msg.role
                : 'user';
            const inputItem = { role };
            if (role === 'system' || role === 'developer') {
                // SillyBunny: system messages never carried media before, so only their text is sent, and an item without text is dropped.
                const content = typeof msg.content === 'string'
                    ? msg.content
                    : (Array.isArray(msg.content)
                        ? msg.content.filter(part => part?.type === 'text' && part.text).map(part => ({ type: 'input_text', text: part.text }))
                        : []);
                if (content.length === 0) {
                    continue;
                }
                inputItem.content = content;
            } else if (typeof msg.content === 'string') {
                inputItem.content = msg.content;
            } else if (Array.isArray(msg.content)) {
                inputItem.content = msg.content.map(part => {
                    if (part.type === 'text') {
                        return { type: 'input_text', text: part.text };
                    }
                    if (part.type === 'image_url') {
                        return { type: 'input_image', image_url: part.image_url.url };
                    }
                    return part;
                });
            } else {
                inputItem.content = msg.content;
            }
            inputItems.push(inputItem);
        }
    }

    return {
        input: inputItems,
        instructions: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    };
}

/**
 * Transforms a Responses API response to Chat Completions format.
 * @param {object} data Responses API response
 * @returns {object} Chat Completions compatible response
 */
function transformResponsesApiResponse(data) {
    let content = '';
    let reasoning_content = '';

    if (Array.isArray(data.output)) {
        for (const outputItem of data.output) {
            if (outputItem.type === 'message' && Array.isArray(outputItem.content)) {
                for (const part of outputItem.content) {
                    if (part.type === 'output_text') {
                        content += part.text;
                    }
                }
            }
            if (outputItem.type === 'reasoning' && Array.isArray(outputItem.content)) {
                for (const part of outputItem.content) {
                    if (part.type === 'reasoning_text') {
                        reasoning_content += part.text;
                    }
                }
            }
        }
    }

    const choice = {
        index: 0,
        message: {
            role: 'assistant',
            content: content,
        },
        finish_reason: data.status === 'completed' ? 'stop' : (data.status || 'stop'),
    };

    if (reasoning_content) {
        choice.message.reasoning_content = reasoning_content;
    }

    return {
        id: data.id || 'resp-' + uuidv4(),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: data.model || '',
        choices: [choice],
        usage: data.usage ? {
            prompt_tokens: data.usage.input_tokens || 0,
            completion_tokens: data.usage.output_tokens || 0,
            total_tokens: (data.usage.input_tokens || 0) + (data.usage.output_tokens || 0),
        } : undefined,
    };
}

function isExpectedStreamAbort(error) {
    return isRequestCancellationError(error);
}

/**
 * Transforms a Responses API SSE stream into Chat Completions SSE format.
 * @param {import('node-fetch').Response} fetchResponse The upstream Responses API response
 * @param {import('express').Response} expressResponse The Express response to write to
 * @param {import('express').Request} request The Express request to poll for OS-level disconnects
 * @param {() => void} onDisconnect Upstream disconnect callback
 */
function forwardResponsesApiStream(fetchResponse, expressResponse, request, onDisconnect = null) {
    const statusCode = getRelayedStatus(expressResponse, fetchResponse.status);
    const statusText = fetchResponse.statusText;

    if (!fetchResponse.ok) {
        console.warn(`Responses API streaming request failed with status ${fetchResponse.status} ${statusText}`);
    }

    expressResponse.statusCode = statusCode;
    expressResponse.statusMessage = statusText;

    if (!fetchResponse.ok || !fetchResponse.body) {
        fetchResponse.body?.pipe(expressResponse);
        return;
    }

    expressResponse.setHeader('Content-Type', 'text/event-stream');
    expressResponse.setHeader('Cache-Control', 'no-cache, no-transform');
    expressResponse.setHeader('Connection', 'keep-alive');

    let buffer = '';
    let done = false;
    const stopPolling = pollStreamingRequestConnection(request, expressResponse, closeStream);

    function closeStream() {
        if (done) {
            return;
        }

        done = true;
        stopPolling();
        try {
            onDisconnect?.();
        } catch (error) {
            console.warn('Error handling Responses API stream disconnect:', error);
        }
        if (fetchResponse.body && typeof fetchResponse.body.destroy === 'function') {
            fetchResponse.body.destroy();
        }
        if (!expressResponse.destroyed && !expressResponse.writableEnded) {
            expressResponse.end();
        }
    }

    function finishStream() {
        if (done) return;
        done = true;
        stopPolling();
        if (!expressResponse.writableEnded) {
            expressResponse.write('data: [DONE]\n\n');
            expressResponse.end();
        }
    }

    // SillyBunny: decode SSE stream chunks with StringDecoder so multi-byte UTF-8 characters split across TCP chunks stay intact.
    const utf8Decoder = new StringDecoder('utf8');
    const processResponsesLines = (lines) => {
        for (const line of lines) {
            if (done) break;
            if (line.startsWith('data: ')) {
                const dataStr = line.slice(6).trim();
                if (!dataStr || dataStr === '[DONE]') {
                    finishStream();
                    break;
                }

                try {
                    const event = JSON.parse(dataStr);
                    if (event.type === 'response.completed' || event.type === 'response.done') {
                        finishStream();
                        break;
                    }
                    const chatDelta = convertResponsesEventToChatDelta(event);
                    if (chatDelta) {
                        expressResponse.write(`data: ${JSON.stringify(chatDelta)}\n\n`);
                    }
                } catch {
                    // Skip unparseable events
                }
            } else if (line.startsWith('event: ')) {
                const eventType = line.slice(7).trim();
                if (eventType === 'response.completed' || eventType === 'response.done') {
                    finishStream();
                    break;
                }
            }
        }
    };

    fetchResponse.body.on('data', (chunk) => {
        if (done) return;
        buffer += typeof chunk === 'string' ? chunk : utf8Decoder.write(chunk);
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        processResponsesLines(lines);
    });

    fetchResponse.body.on('end', () => {
        if (!done) {
            const trailing = buffer + utf8Decoder.end();
            buffer = '';
            if (trailing) {
                processResponsesLines(trailing.split('\n'));
            }
        }
        finishStream();
    });

    fetchResponse.body.on('error', (err) => {
        stopPolling();
        if (done || isExpectedStreamAbort(err) || expressResponse.destroyed) {
            done = true;
            if (!expressResponse.destroyed && !expressResponse.writableEnded) {
                expressResponse.end();
            }
            return;
        }

        done = true;
        console.error('Responses API stream error:', err);
        if (!expressResponse.writableEnded) {
            expressResponse.end();
        }
    });

    const resumableGeneration = getResumableGeneration(request);
    if (resumableGeneration) {
        // SillyBunny: a resumable generation finishes without the client; only an explicit cancel stops it.
        resumableGeneration.onCancel(closeStream);
    } else {
        expressResponse.on('close', () => {
            closeStream();
        });
    }
}

/**
 * Converts a Responses API SSE event to a Chat Completions delta chunk.
 * @param {object} event Parsed Responses API event
 * @returns {object|null} Chat Completions chunk or null if event should be skipped
 */
function convertResponsesEventToChatDelta(event) {
    const type = event.type;

    if (type === 'response.output_text.delta') {
        return {
            id: event.response_id || 'chatcmpl-' + uuidv4(),
            object: 'chat.completion.chunk',
            choices: [{
                index: 0,
                delta: { content: event.delta || '' },
                finish_reason: null,
            }],
        };
    }

    if (type === 'response.reasoning_summary_text.delta') {
        return {
            id: event.response_id || 'chatcmpl-' + uuidv4(),
            object: 'chat.completion.chunk',
            choices: [{
                index: 0,
                delta: { reasoning_content: event.delta || '' },
                finish_reason: null,
            }],
        };
    }

    if (type === 'response.completed' || type === 'response.done') {
        return {
            id: event.response?.id || 'chatcmpl-' + uuidv4(),
            object: 'chat.completion.chunk',
            choices: [{
                index: 0,
                delta: {},
                finish_reason: 'stop',
            }],
        };
    }

    return null;
}

/**
 * Sends a request to the OpenAI Responses API (/v1/responses).
 * Transforms requests from Chat Completions format and normalizes responses back.
 */
async function sendOpenAIResponsesRequest(request, response) {
    const apiUrl = new URL(request.body.reverse_proxy || API_OPENAI).toString();
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('OpenAI API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        const { input, instructions } = convertMessagesToResponsesFormat(request.body.messages);

        // The Responses API only accepts: model, input, instructions, stream, store,
        // temperature, top_p, max_output_tokens, reasoning, text, and truncation.
        // Parameters like presence_penalty, frequency_penalty, seed, stop, logit_bias
        // are Chat Completions-only and must NOT be sent here.
        const requestBody = {
            model: request.body.model,
            input: input,
            instructions: instructions,
            temperature: request.body.temperature,
            max_output_tokens: request.body.max_tokens || request.body.max_completion_tokens,
            top_p: request.body.top_p,
            stream: request.body.stream || false,
            store: false,
        };

        // SillyBunny: attach an opaque prompt_cache_key for direct OpenAI Responses requests to improve cache routing.
        applyOpenAiSessionCacheKey({
            requestBody: request.body,
            targetBody: requestBody,
            affinityKey: getAffinityKey,
            userHandle: request.user?.profile?.handle,
        });

        // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
        const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
        if (wireEffort !== undefined) {
            requestBody.reasoning = {
                effort: wireEffort,
            };
        }

        if (request.body.verbosity && OPENAI_VERBOSITY_MODELS.test(request.body.model)) {
            requestBody.text = {
                verbosity: request.body.verbosity,
            };
        }

        // Model-specific parameter cleanup (mirrors frontend logic in createGenerationParameters)
        const model = request.body.model || '';
        if (/^(o1|o3|o4)/.test(model)) {
            delete requestBody.temperature;
            delete requestBody.top_p;
        } else if (/gpt-5/.test(model)) {
            if (!/gpt-5-chat-latest/.test(model) && !/gpt-5\.\d/.test(model)) {
                delete requestBody.temperature;
                delete requestBody.top_p;
            }
        }

        const endpointUrl = new URL('responses', trimTrailingSlash(apiUrl) + '/').toString();
        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
        };

        logVerboseGenerationRequest('OpenAI Responses API', request, requestBody);

        const fetchResponse = await fetch(endpointUrl, config);

        if (request.body.stream) {
            console.info('Streaming Responses API request in progress');
            return forwardResponsesApiStream(fetchResponse, response, request, () => controller.abort());
        }

        if (fetchResponse.ok) {
            const json = await fetchResponse.json();
            console.debug('OpenAI Responses API response:', summarizeLlmPayloadForLog(json));
            const transformed = transformResponsesApiResponse(json);
            return response.send(transformed);
        } else {
            const responseText = await fetchResponse.text();
            const errorData = tryParse(responseText);
            const message = fetchResponse.statusText || 'Unknown error occurred';
            console.error('OpenAI Responses API request error: ', message, responseText);
            if (!response.headersSent) {
                // SillyBunny: a provider 401 reaches the browser as 400, see getRelayedStatus().
                return response.status(getRelayedStatus(response, fetchResponse.status)).send(errorData ?? { error: true });
            }
        }
    } catch (error) {
        if (isExpectedStreamAbort(error)) {
            if (!response.headersSent && !response.destroyed) {
                response.end();
            }
            return;
        }

        console.error('Error communicating with OpenAI Responses API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        }
    }
}

function getSafeCompletionErrorStatus(status) {
    const parsed = Number(status);
    return Number.isInteger(parsed) && parsed >= 400 && parsed < 500 ? parsed : 502;
}
/**
 * Converts Chat Completions messages into Interactions API steps.
 * @param {object[]} messages Chat Completions messages
 * @param {boolean} useSystemPrompt Whether to lift leading system messages into system_instruction
 * @param {{userName?: string, charName?: string, startsWithGroupName?: (text: string) => boolean}} names Prompt names
 * @returns {{input: object[], system_instruction: string|undefined}} Interaction input and system instruction
 */
function convertMessagesToInteractionSteps(messages, useSystemPrompt, names) {
    const systemParts = [];
    const input = [];
    const toolCallNames = new Map();

    if (!Array.isArray(messages)) {
        return { input: [{ type: 'user_input', content: [{ type: 'text', text: String(messages) }] }], system_instruction: undefined };
    }

    const converted = messages.map(message => ({ ...message, content: message.content }));

    if (useSystemPrompt) {
        while (converted.length > 1 && converted[0].role === 'system') {
            const message = converted.shift();
            if (Array.isArray(message.content)) {
                systemParts.push(message.content.filter(part => part.type === 'text').map(part => part.text).join('\n\n'));
            } else {
                systemParts.push(String(message.content ?? ''));
            }
        }
    }

    for (const message of converted) {
        const parts = [];

        if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
            for (const toolCall of message.tool_calls) {
                const name = toolCall.function?.name;
                if (name && toolCall.id) {
                    toolCallNames.set(toolCall.id, name);
                }
                parts.push({
                    type: 'function_call',
                    id: toolCall.id,
                    name: name,
                    arguments: tryParse(toolCall.function?.arguments) ?? toolCall.function?.arguments ?? {},
                });
            }
        }

        if (typeof message.tool_call_id === 'string' && message.tool_call_id.length > 0) {
            input.push({
                type: 'function_result',
                call_id: message.tool_call_id,
                name: toolCallNames.get(message.tool_call_id) ?? 'unknown',
                result: String(message.content ?? ''),
            });
            continue;
        }

        const contentParts = Array.isArray(message.content) ? message.content : [{ type: 'text', text: String(message.content ?? '') }];
        for (const part of contentParts) {
            if (part.type === 'text') {
                if (part.text) {
                    parts.push({ type: 'text', text: part.text });
                }
            } else if (part.type === 'image_url' && typeof part.image_url?.url === 'string' && part.image_url.url.startsWith('data:')) {
                const [header, data] = part.image_url.url.split(',');
                parts.push({
                    type: 'image',
                    data: data,
                    mime_type: header.match(/data:([^;]+)/)?.[1] || 'image/png',
                });
            }
        }

        if (message.role === 'assistant' && parts.some(part => part.type === 'function_call')) {
            input.push(...parts);
            continue;
        }

        if (parts.length > 0) {
            input.push({ type: 'user_input', content: parts });
        }
    }

    return {
        input: input,
        system_instruction: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    };
}

// SillyBunny: these statuses mean the model stopped before it finished the reply, so the client receives them as a length finish.
const INTERACTION_CUT_OFF_STATUSES = ['requires_continuation', 'incomplete'];

/**
 * Transforms an Interactions API resource into a Chat Completions response.
 * @param {object} data Interactions API resource
 * @returns {object} Chat Completions compatible response
 */
function transformInteractionToChatCompletion(data) {
    let content = '';
    let reasoning_content = '';
    const toolCalls = [];
    const steps = Array.isArray(data?.steps) ? data.steps : [];

    for (const step of steps) {
        if (step?.type === 'model_output' && Array.isArray(step.content)) {
            for (const part of step.content) {
                if (part.type === 'text') {
                    content += part.text;
                }
            }
        }

        // Retain reasoning summaries so the UI can render thinking.
        if (step?.type === 'thought' && Array.isArray(step.summary)) {
            for (const part of step.summary) {
                if (part.type === 'text') {
                    reasoning_content += part.text;
                }
            }
        }

        if (step?.type === 'function_call') {
            toolCalls.push({
                id: step.id ?? 'call_' + uuidv4(),
                type: 'function',
                function: {
                    name: step.name,
                    arguments: JSON.stringify(step.arguments ?? {}),
                },
            });
        }
    }

    const message = {
        role: 'assistant',
        content: content,
    };

    if (reasoning_content) {
        message.reasoning_content = reasoning_content;
    }

    if (toolCalls.length > 0) {
        message.tool_calls = toolCalls;
    }

    const statusFinishReason = INTERACTION_CUT_OFF_STATUSES.includes(data?.status) ? 'length' : (data?.status === 'completed' ? 'stop' : (data?.status || 'stop'));
    const choice = {
        index: 0,
        message: message,
        finish_reason: toolCalls.length > 0 ? 'tool_calls' : statusFinishReason,
    };

    return {
        id: data?.id || 'int-' + uuidv4(),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: data?.model || '',
        choices: [choice],
        usage: data?.usage ? {
            prompt_tokens: data.usage.total_input_tokens || 0,
            completion_tokens: data.usage.total_output_tokens || 0,
            total_tokens: data.usage.total_tokens || 0,
        } : undefined,
    };
}

/**
 * Converts an Interactions API SSE event to a Chat Completions delta chunk.
 * @param {object} event Parsed Interactions API event
 * @returns {object|null} Chat Completions chunk or null if event should be skipped
 */
function convertInteractionEventToChatDelta(event) {
    const eventType = event?.event_type ?? event?.type;
    const interactionId = event?.interaction?.id ?? event?.interaction_id ?? 'chatcmpl-' + uuidv4();

    if (eventType === 'step.start' && event?.step?.type === 'function_call') {
        return {
            id: interactionId,
            object: 'chat.completion.chunk',
            choices: [{
                index: 0,
                delta: {
                    tool_calls: [{
                        index: event.index ?? 0,
                        id: event.step.id ?? 'call_' + uuidv4(),
                        type: 'function',
                        function: { name: event.step.name, arguments: '' },
                    }],
                },
                finish_reason: null,
            }],
        };
    }

    if (eventType !== 'step.delta' || !event?.delta) {
        return null;
    }

    if (event.delta.type === 'text') {
        return {
            id: interactionId,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { content: event.delta.text || '' }, finish_reason: null }],
        };
    }

    if (event.delta.type === 'thought_summary') {
        const text = event.delta.content?.type === 'text' ? event.delta.content.text : '';
        if (!text) {
            return null;
        }
        return {
            id: interactionId,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { reasoning_content: text }, finish_reason: null }],
        };
    }

    if (event.delta.type === 'arguments_delta') {
        return {
            id: interactionId,
            object: 'chat.completion.chunk',
            choices: [{
                index: 0,
                delta: {
                    tool_calls: [{ index: event.index ?? 0, function: { arguments: event.delta.arguments || '' } }],
                },
                finish_reason: null,
            }],
        };
    }

    return null;
}

/**
 * Transforms an Interactions API SSE stream into Chat Completions SSE format.
 * @param {import('node-fetch').Response} fetchResponse The upstream Interactions API response
 * @param {import('express').Response} expressResponse The Express response to write to
 * @param {import('express').Request} request The Express request to poll for OS-level disconnects
 * @param {() => void} onDisconnect Upstream disconnect callback
 */
function forwardInteractionStream(fetchResponse, expressResponse, request, onDisconnect = null) {
    const statusCode = getRelayedStatus(expressResponse, fetchResponse.status);
    const statusText = fetchResponse.statusText;

    if (!fetchResponse.ok) {
        console.warn(`Interactions API streaming request failed with status ${fetchResponse.status} ${statusText}`);
    }

    expressResponse.statusCode = statusCode;
    expressResponse.statusMessage = statusText;

    if (!fetchResponse.ok || !fetchResponse.body) {
        fetchResponse.body?.pipe(expressResponse);
        return;
    }

    expressResponse.setHeader('Content-Type', 'text/event-stream');
    expressResponse.setHeader('Cache-Control', 'no-cache, no-transform');
    expressResponse.setHeader('Connection', 'keep-alive');

    let buffer = '';
    let done = false;
    let interactionStatus = null;
    const stopPolling = pollStreamingRequestConnection(request, expressResponse, closeStream);

    function closeStream() {
        if (done) {
            return;
        }

        done = true;
        stopPolling();
        try {
            onDisconnect?.();
        } catch (error) {
            console.warn('Error handling Interactions API stream disconnect:', error);
        }
        if (fetchResponse.body && typeof fetchResponse.body.destroy === 'function') {
            fetchResponse.body.destroy();
        }
        if (!expressResponse.destroyed && !expressResponse.writableEnded) {
            expressResponse.end();
        }
    }

    function finishStream() {
        if (done) return;
        done = true;
        stopPolling();
        if (!expressResponse.writableEnded) {
            // SillyBunny: a cut-off interaction ends like a finished one, so this chunk is the only signal the client gets.
            if (INTERACTION_CUT_OFF_STATUSES.includes(interactionStatus)) {
                expressResponse.write(`data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\n`);
            }
            expressResponse.write('data: [DONE]\n\n');
            expressResponse.end();
        }
    }

    // SillyBunny: decode SSE stream chunks with StringDecoder so multi-byte UTF-8 characters split across TCP chunks stay intact.
    const utf8Decoder = new StringDecoder('utf8');
    const processInteractionLines = (lines) => {
        for (const line of lines) {
            if (done) break;
            if (!line.startsWith('data: ')) {
                continue;
            }

            const dataStr = line.slice(6).trim();
            if (!dataStr || dataStr === '[DONE]') {
                finishStream();
                break;
            }

            try {
                const event = JSON.parse(dataStr);
                const eventType = event?.event_type ?? event?.type;
                // SillyBunny: the status can arrive on a status update or inside the completed event, and the last one wins.
                interactionStatus = event?.interaction?.status ?? (eventType === 'interaction.status_update' ? event.status : null) ?? interactionStatus;
                if (eventType === 'interaction.completed') {
                    finishStream();
                    break;
                }
                const chatDelta = convertInteractionEventToChatDelta(event);
                if (chatDelta) {
                    expressResponse.write(`data: ${JSON.stringify(chatDelta)}\n\n`);
                }
            } catch {
                // Skip unparseable events
            }
        }
    };

    fetchResponse.body.on('data', (chunk) => {
        if (done) return;
        buffer += typeof chunk === 'string' ? chunk : utf8Decoder.write(chunk);
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        processInteractionLines(lines);
    });

    fetchResponse.body.on('end', () => {
        if (!done) {
            const trailing = buffer + utf8Decoder.end();
            buffer = '';
            if (trailing) {
                processInteractionLines(trailing.split('\n'));
            }
        }
        finishStream();
    });

    fetchResponse.body.on('error', (err) => {
        stopPolling();
        if (done || isExpectedStreamAbort(err) || expressResponse.destroyed) {
            done = true;
            if (!expressResponse.destroyed && !expressResponse.writableEnded) {
                expressResponse.end();
            }
            return;
        }

        done = true;
        console.error('Interactions API stream error:', err);
        if (!expressResponse.writableEnded) {
            expressResponse.end();
        }
    });

    const resumableGeneration = getResumableGeneration(request);
    if (resumableGeneration) {
        // SillyBunny: a resumable generation finishes without the client; only an explicit cancel stops it.
        resumableGeneration.onCancel(closeStream);
    } else {
        expressResponse.on('close', () => {
            closeStream();
        });
    }
}

/**
 * Sends a request to the Gemini Interactions API (/v1beta/interactions).
 * Transforms requests from Chat Completions format and normalizes responses back.
 * @param {express.Request} request Express request
 * @param {express.Response} response Express response
 */
async function sendGeminiInteractionsRequest(request, response) {
    const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE);

    if (!apiKey && !request.body.reverse_proxy) {
        console.warn('Google AI Studio API key is missing.');
        return response.status(400).send({ error: true });
    }

    const controller = new AbortController();
    abortOnRequestClose(request, controller, response);

    try {
        const model = String(request.body.model);
        const useSystemPrompt = Boolean(request.body.use_sysprompt);
        const { input, system_instruction } = convertMessagesToInteractionSteps(request.body.messages, useSystemPrompt, getPromptNames(request));

        const generationConfig = {
            max_output_tokens: request.body.max_tokens,
            temperature: request.body.temperature,
            top_p: request.body.top_p,
            seed: request.body.seed === -1 ? undefined : request.body.seed,
        };

        // Gemini 4 and Gemini 3.6+ ignore custom sampling values and return deprecation warning headers.
        if (/^gemini-4/.test(model) || /^gemini-3\.[6-9]/.test(model)) {
            delete generationConfig.temperature;
            delete generationConfig.top_p;
        }

        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            generationConfig.stop_sequences = request.body.stop;
        }

        // Thinking level substitutes for the generateContent thinkingBudget on this API.
        // SillyBunny: a missing effort means 'auto', as in generateContent.
        const thinkingBudget = calculateGoogleBudgetTokens(generationConfig.max_output_tokens, request.body.reasoning_effort || 'auto', model);
        if (thinkingBudget === 0) {
            generationConfig.thinking_level = 'minimal';
        } else if (typeof thinkingBudget === 'string' && thinkingBudget.length > 0) {
            generationConfig.thinking_level = thinkingBudget;
        }

        // Reasoning summaries must be requested explicitly.
        if (request.body.include_reasoning) {
            generationConfig.thinking_summaries = 'auto';
        }

        const requestBody = {
            model: model,
            input: input,
            // Interactions always runs stateless here: history is resent each turn and nothing is retained server-side.
            store: false,
            stream: Boolean(request.body.stream),
            generation_config: generationConfig,
        };

        if (system_instruction) {
            requestBody.system_instruction = system_instruction;
        }

        if (Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            const tools = [];
            for (const tool of request.body.tools) {
                if (tool.type === 'function' && tool.function) {
                    const parameters = tool.function.parameters ? { ...tool.function.parameters } : undefined;
                    if (parameters) {
                        delete parameters.$schema;
                        if (parameters.properties && Object.keys(parameters.properties).length === 0) {
                            delete parameters.properties;
                        }
                    }
                    tools.push({
                        type: 'function',
                        name: tool.function.name,
                        description: tool.function.description,
                        parameters: parameters,
                    });
                }
            }

            if (tools.length > 0) {
                requestBody.tools = tools;

                const toolChoice = request.body.tool_choice;
                if (toolChoice === 'none') {
                    generationConfig.tool_choice = 'none';
                } else if (toolChoice === 'required') {
                    generationConfig.tool_choice = 'any';
                } else if (toolChoice === 'auto') {
                    generationConfig.tool_choice = 'auto';
                }
            }
        }

        const responseSchema = request.body.responseSchema ?? (request.body.json_schema ? request.body.json_schema.value : undefined);
        if (responseSchema) {
            requestBody.response_format = {
                type: 'text',
                mime_type: 'application/json',
                schema: responseSchema,
            };
        }

        const apiUrl = trimTrailingSlash(request.body.reverse_proxy || API_MAKERSUITE);
        const apiVersion = getConfigValue('gemini.interactionsApiVersion', 'v1beta');
        const baseUrl = getGoogleApiBaseUrl(apiUrl, apiVersion);
        const endpointUrl = `${baseUrl}/interactions`;
        const config = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
            // SillyBunny: long thinking can send no bytes for longer than Bun's default fetch idle timeout, and 0 turns that timeout off.
            timeout: 0,
        };

        logVerboseGenerationRequest('Google Interactions API', request, requestBody);

        const generateResponse = await fetch(endpointUrl, config);
        // SillyBunny: Gemini 4 can split one reply across requests, so gemini-long-decode.js asks for the rest and joins it.
        const sendHop = (continuation_token) => {
            getResumableGeneration(request)?.extendLifetime();
            return fetch(endpointUrl, { ...config, body: JSON.stringify({ ...requestBody, continuation_token }) });
        };

        if (request.body.stream) {
            console.info('Streaming Interactions API request in progress');
            return forwardInteractionStream(continueInteractionStream(generateResponse, sendHop, controller.signal), response, request, () => controller.abort());
        }

        if (!generateResponse.ok) {
            const errorText = await generateResponse.text();
            console.warn(`Google Interactions API returned error: ${generateResponse.status} ${generateResponse.statusText}`, errorText);
            const errorJson = tryParse(errorText) ?? { error: true };
            return response.status(500).send(errorJson);
        }

        /** @type {any} */
        const generateResponseJson = mergeInteractionHops(await collectInteractionHops(await generateResponse.json(), sendHop, controller.signal));
        console.debug('Google Interactions API response:', summarizeLlmPayloadForLog(generateResponseJson));
        return response.send(transformInteractionToChatCompletion(generateResponseJson));
    } catch (error) {
        if (isExpectedStreamAbort(error)) {
            if (!response.headersSent && !response.destroyed) {
                response.end();
            }
            return;
        }

        console.error('Error communicating with Google Interactions API: ', error);
        if (!response.headersSent) {
            response.send({ error: true });
        }
    }
}

async function handleChatCompletionsGenerate(request, response) {
    let customAuth;
    try {
        if (!request.body) return response.status(400).send({ error: true });
        customAuth = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM
            ? resolveCustomAuth(request.user.directories, request.body) : undefined;

        // SillyBunny divergence: normalize here, before the source switch, so every provider
        // branch below inherits it. Extensions and hand-edited connection profiles can supply a
        // reasoning effort the frontend never validated, and the pass-through sources forward it
        // to the provider verbatim.
        applyReasoningEffortNormalization(request.body);

        // SillyBunny: enforce upstream GPT-6 Astra and GPT-6.1 constraints before dispatch so profile overrides
        // follow the same rules as the frontend builder.
        if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source)
            && /gpt-(?:6-astra|6\.1-(?:sol|terra))/.test(request.body.model)) {
            // A profile override can supply max_tokens after a preset set max_completion_tokens.
            request.body.max_completion_tokens = request.body.max_tokens ?? request.body.max_completion_tokens;
            delete request.body.max_tokens;
            if (/gpt-(?:6-astra|6\.1-sol)/.test(request.body.model) || request.body.reasoning_effort !== 'none') {
                for (const key of ['temperature', 'top_p', 'logprobs', 'top_logprobs']) {
                    delete request.body[key];
                }
            }
            if (/gpt-(?:6-astra|6\.1-sol)/.test(request.body.model)
                && [CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)) {
                for (const key of ['frequency_penalty', 'presence_penalty', 'logit_bias', 'stop']) {
                    delete request.body[key];
                }
            }
            if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI].includes(request.body.chat_completion_source)
                && /^gpt-(?:6-astra|6\.1-(?:sol|terra))/.test(request.body.model)) {
                delete request.body.tools;
                delete request.body.tool_choice;
            }
        }

        console.log(`[ChatCompletions] generate: type=${request.body.type} source=${request.body.chat_completion_source} model=${request.body.model} stream=${request.body.stream}`);

        const postProcessingType = request.body.custom_prompt_post_processing;
        if (Array.isArray(request.body.messages) && postProcessingType) {
            console.debug('Applying custom prompt post-processing of type', postProcessingType);
            request.body.messages = postProcessPrompt(
                request.body.messages,
                postProcessingType,
                getPromptNames(request));
        }

        if (request.body.json_schema?.value) {
            request.body.json_schema.value = flattenSchema(request.body.json_schema.value, request.body.chat_completion_source);
        }

        switch (request.body.chat_completion_source) {
            case CHAT_COMPLETION_SOURCES.CLAUDE: return await sendClaudeRequest(request, response);
            case CHAT_COMPLETION_SOURCES.AI21: return await sendAI21Request(request, response);
            case CHAT_COMPLETION_SOURCES.MAKERSUITE: return await sendMakerSuiteRequest(request, response);
            case CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS: return await sendGeminiInteractionsRequest(request, response);
            case CHAT_COMPLETION_SOURCES.VERTEXAI: return await sendMakerSuiteRequest(request, response);
            case CHAT_COMPLETION_SOURCES.MISTRALAI: return await sendMistralAIRequest(request, response);
            case CHAT_COMPLETION_SOURCES.COHERE: return await sendCohereRequest(request, response);
            case CHAT_COMPLETION_SOURCES.DEEPSEEK: return await sendDeepSeekRequest(request, response);
            case CHAT_COMPLETION_SOURCES.AIMLAPI: return await sendAimlapiRequest(request, response);
            case CHAT_COMPLETION_SOURCES.XAI: return await sendXaiRequest(request, response);
            case CHAT_COMPLETION_SOURCES.CHUTES: return await sendChutesRequest(request, response);
            case CHAT_COMPLETION_SOURCES.MINIMAX: return await sendMinimaxRequest(request, response);
            case CHAT_COMPLETION_SOURCES.ELECTRONHUB: return await sendElectronHubRequest(request, response);
            case CHAT_COMPLETION_SOURCES.AZURE_OPENAI: return await sendAzureOpenAIRequest(request, response);
            case CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES: return await sendOpenAIResponsesRequest(request, response);
            case CHAT_COMPLETION_SOURCES.LINKAPI: {
                const format = getLinkApiRequestFormat(request.body.model);
                if (format === 'openai') {
                    break; // OpenAI-compatible models use the shared chat/completions path below
                }
                const baseUrl = getLinkApiBaseUrl(request.body.linkapi_endpoint);
                const apiKey = readSecret(request.user.directories, SECRET_KEYS.LINKAPI, request.body.secret_id);
                if (!apiKey) {
                    console.warn('LinkAPI key is missing.');
                    return response.status(400).send({ error: true });
                }
                // Delegate to the native handlers through their reverse-proxy override path.
                request.body.proxy_password = apiKey;
                if (format === 'anthropic') {
                    request.body.reverse_proxy = `${baseUrl}/v1`; // handler appends '/messages'
                    return await sendClaudeRequest(request, response);
                }
                request.body.reverse_proxy = baseUrl; // getGoogleApiBaseUrl appends '/v1beta'
                return await sendMakerSuiteRequest(request, response);
            }
        }

        let apiUrl;
        let apiKey;
        let headers;
        let bodyParams;
        // SillyBunny: set for KoboldCpp's own Chat Completions API.
        /** @type {import('./koboldcpp-chat.js').KoboldCppChatRequest|null} */
        let koboldCppRequest = null;
        const isTextCompletion = Boolean(request.body.model && TEXT_COMPLETION_MODELS.includes(request.body.model)) || typeof request.body.messages === 'string';

        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENAI) {
            apiUrl = new URL(request.body.reverse_proxy || API_OPENAI).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.OPENAI, request.body.secret_id);
            headers = {};
            bodyParams = {
                logprobs: request.body.logprobs,
                top_logprobs: undefined,
            };

            // Adjust logprobs params for Chat Completions API, which expects { top_logprobs: number; logprobs: boolean; }
            if (!isTextCompletion && bodyParams.logprobs > 0) {
                bodyParams.top_logprobs = bodyParams.logprobs;
                bodyParams.logprobs = true;
            }

            if (getConfigValue('openai.randomizeUserId', false, 'boolean')) {
                bodyParams['user'] = uuidv4();
            }

            // SillyBunny: attach an opaque prompt_cache_key for direct OpenAI Chat Completions requests to improve cache routing.
            if (!isTextCompletion) {
                applyOpenAiSessionCacheKey({
                    requestBody: request.body,
                    targetBody: bodyParams,
                    affinityKey: getAffinityKey,
                    userHandle: request.user?.profile?.handle,
                });
            }

            embedOpenRouterMedia(request.body.messages, { audio: true, video: false });
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
            apiUrl = API_OPENROUTER;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.OPENROUTER, request.body.secret_id);
            // OpenRouter needs to pass the Referer and X-Title: https://openrouter.ai/docs#requests
            headers = { ...OPENROUTER_HEADERS };
            const includeReasoning = Boolean(request.body.include_reasoning);
            bodyParams = {
                transforms: getOpenRouterTransforms(request),
                plugins: getOpenRouterPlugins(request),
                reasoning: {
                    exclude: !includeReasoning,
                },
            };

            if (request.body.logprobs > 0) {
                bodyParams['top_logprobs'] = request.body.logprobs;
                bodyParams['logprobs'] = true;
            }

            if (request.body.min_p !== undefined) {
                bodyParams['min_p'] = request.body.min_p;
            }

            if (request.body.top_a !== undefined) {
                bodyParams['top_a'] = request.body.top_a;
            }

            if (request.body.repetition_penalty !== undefined) {
                bodyParams['repetition_penalty'] = request.body.repetition_penalty;
            }

            if (Array.isArray(request.body.provider) && request.body.provider.length > 0) {
                bodyParams['provider'] = {
                    allow_fallbacks: request.body.allow_fallbacks ?? true,
                    order: request.body.provider ?? [],
                };
            }

            // Connection Manager profile requests use secret_id and may target models that reject quantizations.
            if (shouldIncludeOpenRouterQuantizations(request.body)) {
                bodyParams['provider'] ??= {};
                bodyParams['provider']['quantizations'] = request.body.quantizations;
            }

            if (request.body.use_fallback) {
                bodyParams['route'] = 'fallback';
            }

            // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
            const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
            if (wireEffort !== undefined) {
                bodyParams['reasoning']['effort'] = wireEffort;
            }

            if (request.body.verbosity) {
                bodyParams['verbosity'] = request.body.verbosity;
            }

            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        strict: request.body.json_schema.strict ?? true,
                        schema: request.body.json_schema.value,
                    },
                };
            }

            const isGemini = isOpenRouterGeminiModel(request.body.model);

            if (Array.isArray(request.body.messages)) {
                embedOpenRouterMedia(request.body.messages, { audio: true, video: true });
                addOpenRouterSignatures(request.body.messages, request.body.model);
            }

            // SillyBunny: attach opaque sticky session_id and robust Claude/Gemini cache breakpoints.
            await applyOpenRouterRequestCaching({
                requestBody: request.body,
                bodyParams,
                tools: request.body.tools,
                affinityKey: getAffinityKey,
                userHandle: request.user?.profile?.handle,
            });

            if (isGemini) {
                bodyParams['safety_settings'] = GEMINI_SAFETY;
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            apiUrl = customAuth?.endpoint ?? request.body.custom_url;
            apiKey = customAuth?.key ?? readSecret(request.user.directories, SECRET_KEYS.CUSTOM, request.body.secret_id);
            headers = {};
            bodyParams = {
                logprobs: request.body.logprobs,
                top_logprobs: undefined,
            };

            // Adjust logprobs params for Chat Completions API, which expects { top_logprobs: number; logprobs: boolean; }
            if (!isTextCompletion && bodyParams.logprobs > 0) {
                bodyParams.top_logprobs = bodyParams.logprobs;
                bodyParams.logprobs = true;
            }

            applyCustomReasoningParameters(bodyParams, request.body);
            mergeObjectWithYaml(bodyParams, request.body.custom_include_body);
            mergeObjectWithYaml(headers, request.body.custom_include_headers);
            addClientNameHeaders(headers);
            embedOpenRouterMedia(request.body.messages, { audio: true, video: false });
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.PERPLEXITY) {
            apiUrl = API_PERPLEXITY;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.PERPLEXITY);
            headers = {};
            // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
            const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
            bodyParams = {
                ...(wireEffort !== undefined ? { reasoning_effort: wireEffort } : {}),
            };
            request.body.messages = postProcessPrompt(request.body.messages, PROMPT_PROCESSING_TYPE.STRICT, getPromptNames(request));
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        schema: request.body.json_schema.value,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.GROQ) {
            apiUrl = API_GROQ;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.GROQ);
            headers = {};
            bodyParams = {};
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        description: request.body.json_schema.description,
                        schema: request.body.json_schema.value,
                        strict: request.body.json_schema.strict ?? true,
                    },
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            apiUrl = API_FIREWORKS;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.FIREWORKS);
            headers = {};
            bodyParams = {};
            // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
            const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
            if (wireEffort !== undefined) {
                bodyParams['reasoning_effort'] = wireEffort;
            }
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: {
                        name: request.body.json_schema.name,
                        description: request.body.json_schema.description,
                        schema: request.body.json_schema.value,
                        strict: request.body.json_schema.strict ?? true,
                    },
                };
            }
            if (request.body.chat_id) {
                headers['x-session-affinity'] = createHmac('sha256', getAffinityKey()).update(request.body.chat_id).digest('hex').slice(0, 16);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.NANOGPT) {
            apiUrl = API_NANOGPT;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.NANOGPT);
            headers = {};
            bodyParams = {};

            // SillyBunny: explicit lists replace the legacy selector even when empty; malformed restrictions must fail closed.
            let hasProviderLists = false;
            for (const [field, key] of [
                ['nanogpt_allowed_providers', 'only'],
                ['nanogpt_ignored_providers', 'ignore'],
            ]) {
                if (!Object.hasOwn(request.body, field)) continue;
                hasProviderLists = true;
                const providers = request.body[field];
                if (!Array.isArray(providers) || providers.some(provider => typeof provider !== 'string' || !provider.trim())) {
                    return response.status(400).send({ error: true });
                }
                if (providers.length > 0) {
                    bodyParams['provider'] ??= {};
                    bodyParams['provider'][key] = providers;
                }
            }
            if (!hasProviderLists && Object.hasOwn(request.body, 'nanogpt_provider')) {
                const provider = request.body.nanogpt_provider;
                if (typeof provider !== 'string') {
                    return response.status(400).send({ error: true });
                }
                try {
                    validateHeaderValue('X-Provider', provider);
                } catch {
                    return response.status(400).send({ error: true });
                }
                if (provider.trim()) {
                    headers['X-Provider'] = provider;
                }
            }
            if (Object.hasOwn(request.body, 'nanogpt_payg_override') && typeof request.body.nanogpt_payg_override !== 'boolean') {
                return response.status(400).send({ error: true });
            }
            if (request.body.nanogpt_payg_override === true) {
                headers['X-Billing-Mode'] = 'paygo';
                bodyParams['billing_mode'] = 'paygo';
            }

            if (request.body.enable_web_search && !/:online$/.test(request.body.model)) {
                request.body.model = `${request.body.model}:online`;
            }
            if (request.body.min_p !== undefined) {
                bodyParams['min_p'] = request.body.min_p;
            }
            if (request.body.top_a !== undefined) {
                bodyParams['top_a'] = request.body.top_a;
            }
            if (request.body.repetition_penalty !== undefined) {
                bodyParams['repetition_penalty'] = request.body.repetition_penalty;
            }
            // SillyBunny divergence: 'auto' is truthy but means "unset", and upstream shipped it as
            // a bare `"reasoning": {}`. Every real rung, 'none' included, goes through untouched.
            if (request.body.reasoning_effort && request.body.reasoning_effort !== 'auto') {
                bodyParams['reasoning'] = { effort: toWireReasoningEffort(request.body.reasoning_effort) };
            }

            // SillyBunny: apply Claude system prompt and depth cache markers on NanoGPT.
            applyNanoGptRequestCaching({ requestBody: request.body, messages: request.body.messages, tools: request.body.tools, bodyParams, model: request.body.model });
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
            const isAnonymous = request.body.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
            apiUrl = isAnonymous ? API_POLLINATIONS_ANON : API_POLLINATIONS;
            apiKey = isAnonymous ? 'anonymous' : readSecret(request.user.directories, SECRET_KEYS.POLLINATIONS);
            headers = {};
            bodyParams = {
                seed: request.body.seed ?? Math.floor(Math.random() * 99999999),
            };
            if (!isAnonymous) {
                // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
                const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
                if (wireEffort !== undefined) {
                    bodyParams['reasoning_effort'] = wireEffort;
                }
                if (request.body.json_schema) {
                    bodyParams['response_format'] = {
                        type: 'json_schema',
                        json_schema: {
                            schema: request.body.json_schema.value,
                        },
                    };
                }
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
            apiUrl = new URL(request.body.reverse_proxy || API_MOONSHOT).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MOONSHOT);
            headers = {};
            bodyParams = isKimiK3Model(request.body.model) ? {} : {
                thinking: {
                    type: request.body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            // SillyBunny divergence: K3 always reasons and takes the depth from a top-level
            // reasoning_effort instead of the thinking object the older Kimi models use.
            if (isKimiK3Model(request.body.model) && request.body.reasoning_effort && !['auto', 'none'].includes(request.body.reasoning_effort)) {
                bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
            }
            request.body.json_schema
                ? setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema)
                : addAssistantPrefix(request.body.messages, [], 'partial');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.COMETAPI) {
            apiUrl = API_COMETAPI;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.COMETAPI);
            headers = {};
            bodyParams = {
                reasoning_effort: request.body.reasoning_effort,
            };
            throw new Error('This provider is temporarily disabled.');
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.ZAI) {
            const defaultApiUrl = request.body.zai_endpoint === ZAI_ENDPOINT.CODING ? API_ZAI_CODING : API_ZAI_COMMON;
            apiUrl = new URL(request.body.reverse_proxy || defaultApiUrl).toString();
            apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.ZAI);
            headers = {
                'Accept-Language': 'en-US,en',
            };
            const requiresThinking = /(?:^|[/:])glm-5\.3(?:[-/:]|$)/i.test(String(request.body.model));
            bodyParams = {
                thinking: {
                    type: requiresThinking || request.body.include_reasoning ? 'enabled' : 'disabled',
                },
            };
            // SillyBunny divergence: Z.AI takes the reasoning depth alongside thinking.type from
            // GLM-5.2 onwards.
            if (zaiSupportsReasoningEffort(request.body.model) && request.body.reasoning_effort && !['auto', 'none'].includes(request.body.reasoning_effort)) {
                bodyParams['reasoning_effort'] = toWireReasoningEffort(request.body.reasoning_effort);
            }
            if (request.body.json_schema) {
                setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
            const defaultApiUrl = request.body.siliconflow_endpoint === SILICONFLOW_ENDPOINT.CN
                ? API_SILICONFLOW_CN : API_SILICONFLOW;
            apiUrl = defaultApiUrl;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.SILICONFLOW);
            headers = {};
            bodyParams = {};
            if (request.body.json_schema) {
                setJsonObjectFormat(bodyParams, request.body.messages, request.body.json_schema);
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
            apiKey = readSecret(request.user.directories, SECRET_KEYS.WORKERS_AI, request.body.secret_id);
            const rawAccountId = typeof request.body.workers_ai_account_id === 'string' ? request.body.workers_ai_account_id.trim() : '';
            // SillyBunny: validate the Workers AI account ID path segment so dot segments cannot leave /accounts/.
            const encodedAccountId = encodeSafePathSegment(rawAccountId);
            if (!encodedAccountId) {
                console.warn('Cloudflare Workers AI Account ID is missing or invalid.');
                return response.status(400).send({ error: true });
            }
            apiUrl = `${API_WORKERS_AI}/${encodedAccountId}/ai/v1`;
            headers = {};
            bodyParams = {
                repetition_penalty: request.body.repetition_penalty,
            };
            if (request.body.json_schema) {
                bodyParams['response_format'] = {
                    type: 'json_schema',
                    json_schema: request.body.json_schema.value,
                };
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) {
            apiUrl = `${getLinkApiBaseUrl(request.body.linkapi_endpoint)}/v1`;
            apiKey = readSecret(request.user.directories, SECRET_KEYS.LINKAPI, request.body.secret_id);
            headers = {};
            bodyParams = {};
            // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
            const wireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
            if (wireEffort !== undefined && wireEffort !== 'none') {
                bodyParams['reasoning_effort'] = wireEffort;
            }
        } else if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.KOBOLDCPP) {
            // SillyBunny: KoboldCpp's own Chat Completions API. Its key, when one is saved, is in the headers.
            koboldCppRequest = getKoboldCppChatRequest(request);
            if (!koboldCppRequest) {
                console.warn('KoboldCpp API URL is not valid.');
                return response.status(400).send({ error: { message: 'KoboldCpp API URL is not valid.' } });
            }
            ({ apiUrl, headers, bodyParams } = koboldCppRequest);
            apiKey = '';
        } else {
            console.warn('This chat completion source is not supported yet.');
            return response.status(400).send({ error: true });
        }

        // SillyBunny: service tiers are explicit routing choices on these two aggregators.
        if ([CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source)
            && request.body.service_tier !== undefined) {
            if (!['auto', 'default', 'flex', 'priority'].includes(request.body.service_tier)) {
                return response.status(400).json({ error: true, field: 'service_tier' });
            }
            bodyParams.service_tier = request.body.service_tier;
        }

        // A few of OpenAIs reasoning models support reasoning effort
        const shouldUseDefaultOpenAiReasoningEffort = request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.CUSTOM
            || !hasCustomReasoningParamConfig(request.body);
        // SillyBunny: never put 'auto' on the wire, and send Min as 'minimal'.
        const defaultWireEffort = toOptionalWireReasoningEffort(request.body.reasoning_effort);
        if (defaultWireEffort !== undefined
            && shouldUseDefaultOpenAiReasoningEffort
            && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)
            && OPENAI_REASONING_EFFORT_MODELS.includes(request.body.model)) {
            bodyParams['reasoning_effort'] = defaultWireEffort;
        }

        if (request.body.verbosity && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES].includes(request.body.chat_completion_source)) {
            if (OPENAI_VERBOSITY_MODELS.test(request.body.model)) {
                bodyParams['verbosity'] = request.body.verbosity;
            }
        }

        applyLocalPromptCacheScope(bodyParams, request.body);

        // SillyBunny: KoboldCpp needs a key only when it was started with a password.
        if (!apiKey && !request.body.reverse_proxy && ![CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.KOBOLDCPP].includes(request.body.chat_completion_source)) {
            console.warn('OpenAI API key is missing.');
            return response.status(400).send({ error: true });
        }

        // Add custom stop sequences
        if (Array.isArray(request.body.stop) && request.body.stop.length > 0) {
            bodyParams['stop'] = request.body.stop;
        }

        const textPrompt = isTextCompletion ? convertTextCompletionPrompt(request.body.messages) : '';
        // SillyBunny: strip trailing slash on base URL (e.g. reverse_proxy or custom_url) before appending the endpoint path.
        const normalizedApiUrl = trimTrailingSlash(apiUrl);
        const endpointUrl = isTextCompletion && request.body.chat_completion_source !== CHAT_COMPLETION_SOURCES.OPENROUTER ?
            `${normalizedApiUrl}/completions` :
            `${normalizedApiUrl}/chat/completions`;

        const controller = new AbortController();
        // SillyBunny: KoboldCpp also gets an abort by key, because a proxy can keep KoboldCpp's side of a dropped connection open.
        abortOnRequestClose(request, controller, response, { onAbort: koboldCppRequest?.abort });

        if (!isTextCompletion && Array.isArray(request.body.tools) && request.body.tools.length > 0) {
            bodyParams['tools'] = request.body.tools;
            bodyParams['tool_choice'] = request.body.tool_choice;
        }

        const isAnonymousPollinations = request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.POLLINATIONS
            && request.body.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS;
        if (request.body.json_schema && !bodyParams['response_format'] && !isAnonymousPollinations) {
            bodyParams['response_format'] = {
                type: 'json_schema',
                json_schema: {
                    name: request.body.json_schema.name,
                    strict: request.body.json_schema.strict ?? true,
                    schema: request.body.json_schema.value,
                },
            };
        }

        // Grok rejects 'name' on non-user messages ("Only messages of role 'user' can have a name"),
        // so fold names into content like the native xAI path when a Grok model is reached through
        // OpenRouter, custom endpoints, or other OpenAI-compatible providers.
        if (!isTextCompletion && Array.isArray(request.body.messages) && /grok/i.test(String(request.body.model))) {
            request.body.messages = convertXAIMessages(request.body.messages, getPromptNames(request));
        }

        let requestBody = {
            'messages': isTextCompletion === false ? request.body.messages : undefined,
            'prompt': isTextCompletion === true ? textPrompt : undefined,
            'model': request.body.model,
            'temperature': request.body.temperature,
            'max_tokens': request.body.max_tokens,
            'max_completion_tokens': request.body.max_completion_tokens,
            'stream': request.body.stream,
            'presence_penalty': request.body.presence_penalty,
            'frequency_penalty': request.body.frequency_penalty,
            'top_p': request.body.top_p,
            'top_k': request.body.top_k > 0 ? request.body.top_k : undefined,
            'stop': isTextCompletion === false ? request.body.stop : undefined,
            'logit_bias': request.body.logit_bias,
            'seed': request.body.seed,
            'n': request.body.n,
            ...bodyParams,
        };

        // LinkAPI relays Grok verbatim, so penalty samplers reach a reasoning model and error the request.
        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.LINKAPI) applyGrokModelParameterConstraints(requestBody);
        const isKimiK3Request = !isTextCompletion && [CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.MOONSHOT, CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source) && isKimiK3Model(requestBody.model);
        if (isKimiK3Request) applyKimiK3ModelParameterConstraints(requestBody);
        if (!isTextCompletion && request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            const customModel = String(requestBody.model);
            if (/claude-(?:fable-5(?:-1|\.1)|opus-5-5)(?:[-/:]|$)/i.test(customModel)) {
                if (requestBody.thinking?.type !== 'adaptive') requestBody.thinking = { type: 'adaptive' };
                delete requestBody.thinking.budget_tokens;
            } else if (/claude-sonnet-5-5(?:[-/:]|$)/i.test(customModel)) {
                if (!['adaptive', 'between_tools'].includes(requestBody.thinking?.type)) requestBody.thinking = { type: 'adaptive' };
                delete requestBody.thinking.budget_tokens;
            } else if (/claude-haiku-5-5(?:[-/:]|$)/i.test(customModel) && requestBody.thinking) {
                if (requestBody.thinking.type === 'enabled' || requestBody.thinking.budget_tokens !== undefined) requestBody.thinking = { type: 'adaptive' };
                delete requestBody.thinking.budget_tokens;
            }
        }
        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            excludeKeysByYaml(requestBody, request.body.custom_exclude_body);
        }
        if (isKimiK3Request) {
            const responseFormatType = requestBody.response_format?.type;
            const usesStructuredOutput = Boolean(request.body.json_schema) || Boolean(requestBody.response_format && responseFormatType !== 'text');
            if (!usesStructuredOutput && Array.isArray(requestBody.messages)) {
                if ([CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.NANOGPT, CHAT_COMPLETION_SOURCES.OPENROUTER].includes(request.body.chat_completion_source)) addAssistantPrefix(requestBody.messages, [], 'partial');
                seedKimiK3PartialReasoning(requestBody.messages);
            }
        }
        // Additional parameters are last, so the user's values win over generated sampler constraints.
        applyAdditionalBodyParameters(requestBody, getAdditionalParameters(request.body));
        // SillyBunny: the budget of an in-chat agent or Story mode request caps that request after the user's parameters; the user's values win for every other key.
        if (request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM) {
            // The host's annotation never reaches the provider, also when the user's YAML names it.
            delete requestBody.request_controls;
            let reasoning;
            if (hasCustomReasoningParamConfig(request.body)) {
                const value = requestBody[request.body.custom_reasoning_param_name.trim()];
                const format = request.body.custom_reasoning_param_format.trim();
                const enabled = String(request.body.custom_reasoning_enabled_value ?? 'enabled').trim() || 'enabled';
                const disabled = String(request.body.custom_reasoning_disabled_value ?? 'disabled').trim() || 'disabled';
                const switchValue = format === 'thinking_object' ? value?.type : value;
                if (format === 'boolean' && typeof value === 'boolean') reasoning = value;
                if (['string', 'thinking_object'].includes(format) && [enabled, disabled].includes(switchValue)) reasoning = switchValue === enabled;
                if (format === 'openai' && typeof value === 'string') reasoning = requestUsesReasoning({ ...requestBody, reasoning_effort: value });
            }
            requestBody = applyGenerationRequestControls(requestBody, { ...request.body.request_controls, reasoning });
        }
        if (koboldCppRequest) requestBody = finalizeKoboldCppChatBody(requestBody, request.body);

        /** @type {import('node-fetch').RequestInit} */
        const config = {
            method: 'post',
            headers: {
                'Content-Type': 'application/json',
                ...(customAuth ? customAuth.headers : { Authorization: 'Bearer ' + apiKey }),
                ...headers,
                // Custom merged its own headers above: a Manual connection may set any header.
                ...(request.body.chat_completion_source === CHAT_COMPLETION_SOURCES.CUSTOM ? {} : getAdditionalHeaders(getAdditionalParameters(request.body))),
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
            ...(koboldCppRequest ? { timeout: 0 } : {}),
            redirect: customAuth?.redirect,
        };
        logVerboseGenerationRequest('Chat Completion', request, redactCustomKey(customAuth, requestBody));

        const fetchResponse = await fetch(endpointUrl, config);

        if (request.body.stream) {
            console.info('Streaming request in progress');
            if (customAuth?.key && !fetchResponse.ok) {
                const errorText = redactCustomKey(customAuth, await fetchResponse.text());
                return response.status(getRelayedStatus(response, fetchResponse.status)).send(errorText || 'Unknown error occurred');
            }
            const onDisconnect = koboldCppRequest ? () => koboldCppRequest.abort().finally(() => controller.abort()) : () => controller.abort();
            // SillyBunny: a streamed provider error can include the saved Custom key in its body.
            return forwardFetchResponse(fetchResponse, response, request, onDisconnect, {
                transformErrorText: text => redactCustomKey(customAuth, text),
            });
        }

        if (fetchResponse.ok) {
            /** @type {any} */
            const json = await fetchResponse.json();
            console.debug('Chat Completion response:', summarizeLlmPayloadForLog(redactCustomKey(customAuth, json)));
            return response.send(json);
        } else {
            const responseText = await fetchResponse.text();
            const errorData = tryParse(responseText);

            const message = fetchResponse.statusText || 'Unknown error occurred';
            const quota_error = fetchResponse.status === 429 && errorData?.error?.type === 'insufficient_quota';
            console.error('Chat completion request error: ', message, redactCustomKey(customAuth, responseText));

            if (!response.headersSent) {
                // SillyBunny: the client has no other way to learn what the provider said, because it only sees this body.
                const providerMessage = extractProviderMessage(responseText);
                response.status(getRelayedStatus(response, getSafeCompletionErrorStatus(fetchResponse.status))).send({ error: { message: redactCustomKey(customAuth, providerMessage || message) }, quota_error: quota_error });
            } else if (!response.writableEnded) {
                response.write(responseText);
            } else {
                response.end();
            }
        }
    } catch (error) {
        if (error instanceof CustomAuthError) return response.status(400).send({ error: { message: error.message, code: error.code } });
        if (isExpectedStreamAbort(error) || request.socket.destroyed) {
            if (!response.headersSent && !response.writableEnded) response.status(499).end();
            else if (!response.writableEnded) response.end();
            return;
        }
        const errorMessage = redactCustomKey(customAuth, String(error.message ?? ''));
        console.error('Generation failed', customAuth?.key ? errorMessage : error);
        const message = error.code === 'ECONNREFUSED' ? `Connection refused: ${errorMessage}` : errorMessage || 'Unknown error occurred';
        if (!response.headersSent) response.status(502).send({ error: customAuth?.key ? { message, code: error.code } : { message, ...error } });
        else response.end();
    }
}

router.post('/generate', handleChatCompletionsGenerate);

const multimodalModels = express.Router();

multimodalModels.post('/pollinations', async (_req, res) => {
    try {
        const response = await fetch('https://gen.pollinations.ai/models');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data)) {
            return res.json([]);
        }

        const multimodalModels = data
            .filter(m => Array.isArray(m?.input_modalities))
            .filter(m => m.input_modalities.includes('image'))
            .map(m => m.name);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/aimlapi', async (_req, res) => {
    try {
        const response = await fetch('https://api.aimlapi.com/v1/models');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data?.data)) {
            return res.json([]);
        }

        const multimodalModels = data.data.filter(m => m?.features?.includes('openai/chat-completion.vision')).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/nanogpt', async (_req, res) => {
    try {
        const response = await fetch(`${NANOGPT_HOST}/api/v1/models?detailed=true`);

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        if (!Array.isArray(data?.data)) {
            return res.json([]);
        }

        const multimodalModels = data.data.filter(m => m?.capabilities?.vision).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/workers_ai', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.WORKERS_AI);
        const rawAccountId = typeof req.body.workers_ai_account_id === 'string' ? req.body.workers_ai_account_id.trim() : '';

        if (!key || !rawAccountId) {
            return res.json([]);
        }

        // SillyBunny: validate the Workers AI account ID path segment so dot segments cannot leave /accounts/.
        const encodedAccountId = encodeSafePathSegment(rawAccountId);
        if (!encodedAccountId) {
            return res.sendStatus(400);
        }

        const apiUrl = `https://api.cloudflare.com/client/v4/accounts/${encodedAccountId}/ai/models/search?task=Text+Generation&per_page=1000`;
        const response = await fetch(apiUrl, {
            method: 'GET',
            headers: { 'Authorization': 'Bearer ' + key },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const models = Array.isArray(data?.result)
            ? data.result
                .filter(m => Array.isArray(m.properties) && m.properties.some(p => p.property_id === 'vision' && p.value === 'true'))
                .map(m => m.name)
            : [];
        return res.json(models);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/electronhub', async (_req, res) => {
    try {
        const response = await fetch('https://api.electronhub.ai/v1/models');

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const multimodalModels = data.data.filter(m => m.metadata?.vision).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/chutes', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.CHUTES);

        if (!key) {
            return res.json([]);
        }

        const response = await fetch('https://llm.chutes.ai/v1/models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        const data = await response.json();

        const modelsData = /** @type {{object: string, data: Array<{id: string, input_modalities?: string[]}>}} */ (data);
        const multimodalModels = modelsData.data
            .filter(m => m.input_modalities?.includes('image'))
            .map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/mistral', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.MISTRALAI);

        if (!key) {
            return res.json([]);
        }

        const response = await fetch('https://api.mistral.ai/v1/models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const multimodalModels = data.data.filter(m => m.capabilities?.vision).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/xai', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.XAI);

        if (!key) {
            return res.json([]);
        }

        // xAI's /models endpoint doesn't return modality info, so we must use /language-models instead
        const response = await fetch('https://api.x.ai/v1/language-models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const multimodalModels = data.models.filter(m => m.input_modalities?.includes('image')).map(m => m.id);
        if (!multimodalModels.includes('grok-4-0709')) {
            // The endpoint says it doesn't support images, but it does
            multimodalModels.push('grok-4-0709');
        }
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

multimodalModels.post('/moonshot', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.MOONSHOT);

        if (!key) {
            return res.json([]);
        }

        const response = await fetch('https://api.moonshot.ai/v1/models', {
            headers: {
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();

        const multimodalModels = data.data.filter(m => m.supports_image_in).map(m => m.id);
        return res.json(multimodalModels);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.use('/multimodal-models', multimodalModels);

router.post('/process', async function (request, response) {
    try {
        if (!Array.isArray(request.body.messages)) {
            return response.status(400).send({ error: 'Invalid messages format' });
        }

        if (!Object.values(PROMPT_PROCESSING_TYPE).includes(request.body.type)) {
            return response.status(400).send({ error: 'Unknown processing type' });
        }

        const messages = postProcessPrompt(request.body.messages, request.body.type, getPromptNames(request));
        return response.send({ messages });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
