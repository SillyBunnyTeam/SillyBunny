import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import yaml from 'yaml';
import { removeSentKeysFromExclusions } from '../../../public/scripts/sampling-parameter-policy.js';

import {
    CHAT_COMPLETION_SOURCES,
    MINIMAX_ENDPOINT,
    POLLINATIONS_ENDPOINT,
    SILICONFLOW_ENDPOINT,
    ZAI_ENDPOINT,
} from '../../../src/constants.js';
import {
    createLoopbackFetch,
    ensureDefaultConfigLoaded,
    startBackendApp,
    startFakeUpstream,
    testSecretFor,
} from '../../support/util/provider-contract-harness.js';

ensureDefaultConfigLoaded();

const actualNodeFetchModule = await import('node-fetch');
let activeUpstreamPort = null;
const loopbackFetch = createLoopbackFetch(actualNodeFetchModule.default, () => activeUpstreamPort);

await jest.unstable_mockModule('node-fetch', () => ({
    ...actualNodeFetchModule,
    default: loopbackFetch,
}));

const { SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');
const { router: chatCompletionsRouter } = await import('../../../src/endpoints/backends/chat-completions.js');

const GENERATE_ROUTE = '/api/backends/chat-completions/generate';
const STATUS_ROUTE = '/api/backends/chat-completions/status';
const USER_PROMPT = 'Hello from contract matrix';

const OPENAI_STREAM_CHUNKS = [
    'data: {"id":"cmpl-s1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"chunk-1-"}}]}\n\n',
    'data: {"id":"cmpl-s1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"chunk-2"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
];

const CLAUDE_STREAM_CHUNKS = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg-s1","type":"message","role":"assistant","content":[]}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"chunk-1-"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"chunk-2"}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

const GOOGLE_STREAM_CHUNKS = [
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"chunk-1-"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"chunk-2"}]},"finishReason":"STOP"}]}\n\n',
];

const COHERE_STREAM_CHUNKS = [
    'event: content-delta\ndata: {"type":"content-delta","index":0,"delta":{"message":{"content":{"text":"chunk-1-"}}}}\n\n',
    'event: content-delta\ndata: {"type":"content-delta","index":0,"delta":{"message":{"content":{"text":"chunk-2"}}}}\n\n',
    'event: message-end\ndata: {"type":"message-end"}\n\n',
];

const RESPONSES_STREAM_CHUNKS = [
    'data: {"type":"response.output_text.delta","response_id":"resp-s1","delta":"chunk-1-"}\n\n',
    'data: {"type":"response.output_text.delta","response_id":"resp-s1","delta":"chunk-2"}\n\n',
    'data: {"type":"response.completed","response":{"id":"resp-s1"}}\n\n',
];

const INTERACTIONS_STREAM_CHUNKS = [
    'data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"chunk-1-"}}\n\n',
    'data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"chunk-2"}}\n\n',
    'data: {"event_type":"interaction.completed","interaction":{"id":"int-s1","status":"completed"}}\n\n',
];

function openAiReply(source) {
    return {
        id: `cmpl-${source}`,
        object: 'chat.completion',
        choices: [{
            index: 0,
            message: { role: 'assistant', content: `reply-${source}` },
            finish_reason: 'stop',
        }],
    };
}

function assertBearerAuth(req, secret) {
    expect(req.headers.authorization).toBe(`Bearer ${secret}`);
}

function assertOpenAiBody(body, { stream, model }) {
    expect(body.model).toBe(model);
    expect(body.stream).toBe(stream);
    expect(body.max_tokens).toBe(64);
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body.messages.at(-1)).toMatchObject({ role: 'user', content: USER_PROMPT });
}

function assertOpenAiClientReply(response, source) {
    expect(response.status).toBe(200);
    expect(response.json?.choices?.[0]?.message?.content).toBe(`reply-${source}`);
}

/**
 * Contract table for every active Chat Completion source.
 * Disabled sources are listed separately in DISABLED_SOURCES so the completeness check covers 100% of CHAT_COMPLETION_SOURCES.
 */
const ACTIVE_CHAT_CONTRACTS = [
    {
        source: CHAT_COMPLETION_SOURCES.OPENAI,
        model: 'gpt-4o-mini',
        secretKey: SECRET_KEYS.OPENAI,
        expectedOrigin: 'https://api.openai.com',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('openai'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'openai'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.CLAUDE,
        model: 'claude-3-5-sonnet-20241022',
        secretKey: SECRET_KEYS.CLAUDE,
        expectedOrigin: 'https://api.anthropic.com',
        expectedPath: () => '/v1/messages',
        assertAuth: (req, secret) => {
            expect(req.headers['x-api-key']).toBe(secret);
            expect(req.headers['anthropic-version']).toBe('2023-06-01');
        },
        assertBody: (body, { stream, model }) => {
            expect(body.model).toBe(model);
            expect(body.stream).toBe(stream);
            expect(body.max_tokens).toBe(64);
            expect(Array.isArray(body.messages)).toBe(true);
            expect(body.messages[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: USER_PROMPT }] });
        },
        nonStreamReply: {
            id: 'msg-claude',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'reply-claude' }],
        },
        assertNonStreamReply: (res) => {
            expect(res.status).toBe(200);
            expect(res.json?.choices?.[0]?.message?.content).toBe('reply-claude');
            expect(res.json?.content).toEqual([{ type: 'text', text: 'reply-claude' }]);
        },
        streamChunks: CLAUDE_STREAM_CHUNKS,
        nonStreamErrorStyle: 'claude',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.OPENROUTER,
        model: 'openai/gpt-4o-mini',
        secretKey: SECRET_KEYS.OPENROUTER,
        expectedOrigin: 'https://openrouter.ai',
        expectedPath: () => '/api/v1/chat/completions',
        assertAuth: (req, secret) => {
            assertBearerAuth(req, secret);
            expect(req.headers['http-referer']).toBe('https://sillytavern.app');
            expect(req.headers['x-title']).toBe('SillyTavern');
        },
        assertBody: (body, ctx) => {
            assertOpenAiBody(body, ctx);
            expect(body.reasoning).toEqual({ exclude: true });
        },
        nonStreamReply: openAiReply('openrouter'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'openrouter'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.AI21,
        model: 'jamba-1.5-mini',
        secretKey: SECRET_KEYS.AI21,
        expectedOrigin: 'https://api.ai21.com',
        expectedPath: () => '/studio/v1/chat/completions',
        assertAuth: (req, secret) => {
            assertBearerAuth(req, secret);
            expect(req.headers.accept).toBe('application/json');
        },
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('ai21'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'ai21'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.MAKERSUITE,
        model: 'gemini-2.5-flash',
        secretKey: SECRET_KEYS.MAKERSUITE,
        expectedOrigin: 'https://generativelanguage.googleapis.com',
        expectedPath: (stream) => `/v1beta/models/gemini-2.5-flash:${stream ? 'streamGenerateContent' : 'generateContent'}`,
        assertAuth: (req, secret, { stream }) => {
            expect(req.searchParams.get('key')).toBe(secret);
            expect(req.searchParams.get('alt')).toBe(stream ? 'sse' : null);
        },
        assertBody: (body) => {
            expect(body.contents).toEqual([{ role: 'user', parts: [{ text: USER_PROMPT }] }]);
            expect(body.generationConfig?.maxOutputTokens).toBe(64);
            expect(Array.isArray(body.safetySettings)).toBe(true);
        },
        nonStreamReply: {
            candidates: [{ content: { role: 'model', parts: [{ text: 'reply-makersuite' }] }, finishReason: 'STOP' }],
        },
        assertNonStreamReply: (res) => {
            expect(res.status).toBe(200);
            expect(res.json?.choices?.[0]?.message?.content).toBe('reply-makersuite');
        },
        streamChunks: GOOGLE_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS,
        model: 'gemini-3.8-flash',
        secretKey: SECRET_KEYS.MAKERSUITE,
        expectedOrigin: 'https://generativelanguage.googleapis.com',
        expectedPath: () => '/v1beta/interactions',
        assertAuth: (req, secret) => {
            expect(req.headers['x-goog-api-key']).toBe(secret);
        },
        assertBody: (body, { stream, model }) => {
            expect(body.model).toBe(model);
            expect(body.store).toBe(false);
            expect(body.stream).toBe(stream);
            expect(body.generation_config?.max_output_tokens).toBe(64);
            expect(body.input).toEqual([{ type: 'user_input', content: [{ type: 'text', text: USER_PROMPT }] }]);
        },
        nonStreamReply: {
            id: 'int-1',
            model: 'gemini-3.8-flash',
            status: 'completed',
            steps: [{ type: 'model_output', content: [{ type: 'text', text: 'reply-gemini_interactions' }] }],
        },
        assertNonStreamReply: (res) => {
            expect(res.status).toBe(200);
            expect(res.json?.choices?.[0]?.message?.content).toBe('reply-gemini_interactions');
        },
        streamChunks: INTERACTIONS_STREAM_CHUNKS,
        streamTransform: 'chat-sse',
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'custom-stream',
    },
    {
        source: CHAT_COMPLETION_SOURCES.VERTEXAI,
        model: 'gemini-2.5-flash',
        secretKey: SECRET_KEYS.VERTEXAI,
        expectedOrigin: 'https://us-central1-aiplatform.googleapis.com',
        expectedPath: (stream) => `/v1/publishers/google/models/gemini-2.5-flash:${stream ? 'streamGenerateContent' : 'generateContent'}`,
        assertAuth: (req, secret, { stream }) => {
            expect(req.searchParams.get('key')).toBe(secret);
            expect(req.searchParams.get('alt')).toBe(stream ? 'sse' : null);
        },
        assertBody: (body) => {
            expect(body.contents).toEqual([{ role: 'user', parts: [{ text: USER_PROMPT }] }]);
            expect(body.generationConfig?.maxOutputTokens).toBe(64);
            expect(body.safetySettings.length).toBeGreaterThan(5);
        },
        nonStreamReply: {
            candidates: [{ content: { role: 'model', parts: [{ text: 'reply-vertexai' }] }, finishReason: 'STOP' }],
        },
        assertNonStreamReply: (res) => {
            expect(res.status).toBe(200);
            expect(res.json?.choices?.[0]?.message?.content).toBe('reply-vertexai');
        },
        streamChunks: GOOGLE_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.MISTRALAI,
        model: 'mistral-small-latest',
        secretKey: SECRET_KEYS.MISTRALAI,
        expectedOrigin: 'https://api.mistral.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('mistralai'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'mistralai'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.CUSTOM,
        model: 'custom-contract-model',
        secretKey: SECRET_KEYS.CUSTOM,
        directLoopback: true,
        buildExtraBody: (upstreamUrl) => ({ custom_url: `${upstreamUrl}/v1` }),
        expectedOrigin: null,
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: (body, ctx) => {
            assertOpenAiBody(body, ctx);
            // Loopback custom endpoints default to auxiliary cache scope, which opts out of llama.cpp prompt caching.
            expect(body.cache_prompt).toBe(false);
        },
        nonStreamReply: openAiReply('custom'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'custom'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.COHERE,
        model: 'command-r-plus',
        secretKey: SECRET_KEYS.COHERE,
        expectedOrigin: 'https://api.cohere.ai',
        expectedPath: () => '/v2/chat',
        assertAuth: assertBearerAuth,
        assertBody: (body, { stream, model }) => {
            expect(body.model).toBe(model);
            expect(body.stream).toBe(stream);
            expect(body.max_tokens).toBe(64);
            expect(Array.isArray(body.messages)).toBe(true);
            expect(body.messages.at(-1)).toMatchObject({ role: 'user', content: USER_PROMPT });
        },
        nonStreamReply: {
            id: 'coh-1',
            message: { role: 'assistant', content: [{ type: 'text', text: 'reply-cohere' }] },
        },
        assertNonStreamReply: (res) => {
            expect(res.status).toBe(200);
            expect(res.json?.message?.content?.[0]?.text).toBe('reply-cohere');
        },
        streamChunks: COHERE_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.PERPLEXITY,
        model: 'sonar',
        secretKey: SECRET_KEYS.PERPLEXITY,
        expectedOrigin: 'https://api.perplexity.ai',
        expectedPath: () => '/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('perplexity'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'perplexity'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.GROQ,
        model: 'llama-3.3-70b-versatile',
        secretKey: SECRET_KEYS.GROQ,
        expectedOrigin: 'https://api.groq.com',
        expectedPath: () => '/openai/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('groq'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'groq'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.CHUTES,
        model: 'deepseek-ai/DeepSeek-V3',
        secretKey: SECRET_KEYS.CHUTES,
        expectedOrigin: 'https://llm.chutes.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('chutes'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'chutes'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.ELECTRONHUB,
        model: 'gpt-4o-mini',
        secretKey: SECRET_KEYS.ELECTRONHUB,
        expectedOrigin: 'https://api.electronhub.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('electronhub'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'electronhub'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.NANOGPT,
        model: 'gpt-4o-mini',
        secretKey: SECRET_KEYS.NANOGPT,
        expectedOrigin: 'https://nano-gpt.com',
        expectedPath: () => '/api/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('nanogpt'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'nanogpt'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.DEEPSEEK,
        model: 'deepseek-chat',
        secretKey: SECRET_KEYS.DEEPSEEK,
        expectedOrigin: 'https://api.deepseek.com',
        expectedPath: () => '/beta/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('deepseek'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'deepseek'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.AIMLAPI,
        model: 'gpt-4o-mini',
        secretKey: SECRET_KEYS.AIMLAPI,
        expectedOrigin: 'https://api.aimlapi.com',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: (req, secret) => {
            assertBearerAuth(req, secret);
            expect(req.headers['http-referer']).toBe('https://sillytavern.app');
            expect(req.headers['x-title']).toBe('SillyTavern');
        },
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('aimlapi'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'aimlapi'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.XAI,
        model: 'grok-3',
        secretKey: SECRET_KEYS.XAI,
        expectedOrigin: 'https://api.x.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('xai'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'xai'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.POLLINATIONS,
        model: 'openai',
        secretKey: SECRET_KEYS.POLLINATIONS,
        expectedOrigin: 'https://gen.pollinations.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: (body, ctx) => {
            assertOpenAiBody(body, ctx);
            expect(typeof body.seed).toBe('number');
        },
        nonStreamReply: openAiReply('pollinations'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'pollinations'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.MOONSHOT,
        model: 'kimi-k2-0711-preview',
        secretKey: SECRET_KEYS.MOONSHOT,
        expectedOrigin: 'https://api.moonshot.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: (body, ctx) => {
            assertOpenAiBody(body, ctx);
            expect(body.thinking).toEqual({ type: 'disabled' });
        },
        nonStreamReply: openAiReply('moonshot'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'moonshot'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.FIREWORKS,
        model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
        secretKey: SECRET_KEYS.FIREWORKS,
        expectedOrigin: 'https://api.fireworks.ai',
        expectedPath: () => '/inference/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('fireworks'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'fireworks'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
        model: 'gpt-4o',
        secretKey: SECRET_KEYS.AZURE_OPENAI,
        directLoopback: true,
        buildExtraBody: (upstreamUrl) => ({
            azure_base_url: upstreamUrl,
            azure_deployment_name: 'contract-dep',
            azure_api_version: '2025-04-01-preview',
        }),
        expectedOrigin: null,
        expectedPath: () => '/openai/deployments/contract-dep/chat/completions',
        assertAuth: (req, secret) => {
            expect(req.headers['api-key']).toBe(secret);
            expect(req.searchParams.get('api-version')).toBe('2025-04-01-preview');
        },
        assertBody: (body, { stream }) => {
            expect(body).not.toHaveProperty('model');
            expect(body.stream).toBe(stream);
            expect(body.max_tokens).toBe(64);
            expect(body.messages).toEqual([{ role: 'user', content: USER_PROMPT }]);
        },
        nonStreamReply: openAiReply('azure_openai'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'azure_openai'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'azure-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES,
        model: 'gpt-4o-mini',
        secretKey: SECRET_KEYS.OPENAI,
        expectedOrigin: 'https://api.openai.com',
        expectedPath: () => '/v1/responses',
        assertAuth: assertBearerAuth,
        assertBody: (body, { stream, model }) => {
            expect(body.model).toBe(model);
            expect(body.stream).toBe(stream);
            expect(body.store).toBe(false);
            expect(body.max_output_tokens).toBe(64);
            expect(body.input).toEqual([{ role: 'user', content: USER_PROMPT }]);
        },
        nonStreamReply: {
            id: 'resp-1',
            model: 'gpt-4o-mini',
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: 'reply-openai_responses' }] }],
        },
        assertNonStreamReply: (res) => {
            expect(res.status).toBe(200);
            expect(res.json?.choices?.[0]?.message?.content).toBe('reply-openai_responses');
        },
        streamChunks: RESPONSES_STREAM_CHUNKS,
        streamTransform: 'chat-sse',
        nonStreamErrorStyle: 'passthrough-status',
        streamErrorStyle: 'custom-stream',
    },
    {
        source: CHAT_COMPLETION_SOURCES.ZAI,
        model: 'glm-4.5',
        secretKey: SECRET_KEYS.ZAI,
        expectedOrigin: 'https://api.z.ai',
        expectedPath: () => '/api/paas/v4/chat/completions',
        assertAuth: (req, secret) => {
            assertBearerAuth(req, secret);
            expect(req.headers['accept-language']).toBe('en-US,en');
        },
        assertBody: (body, ctx) => {
            assertOpenAiBody(body, ctx);
            expect(body.thinking).toEqual({ type: 'disabled' });
        },
        nonStreamReply: openAiReply('zai'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'zai'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.SILICONFLOW,
        model: 'Qwen/Qwen2.5-7B-Instruct',
        secretKey: SECRET_KEYS.SILICONFLOW,
        expectedOrigin: 'https://api.siliconflow.com',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('siliconflow'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'siliconflow'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.MINIMAX,
        model: 'MiniMax-M1',
        secretKey: SECRET_KEYS.MINIMAX,
        expectedOrigin: 'https://api.minimax.io',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('minimax'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'minimax'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'wrap-500',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.WORKERS_AI,
        model: '@cf/meta/llama-3.1-8b-instruct',
        secretKey: SECRET_KEYS.WORKERS_AI,
        buildExtraBody: () => ({ workers_ai_account_id: 'acct-contract-42' }),
        expectedOrigin: 'https://api.cloudflare.com',
        expectedPath: () => '/client/v4/accounts/acct-contract-42/ai/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('workers_ai'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'workers_ai'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.LINKAPI,
        model: 'gpt-4o-mini',
        secretKey: SECRET_KEYS.LINKAPI,
        expectedOrigin: 'https://linkapi.ai',
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: assertOpenAiBody,
        nonStreamReply: openAiReply('linkapi'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'linkapi'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
    },
    {
        source: CHAT_COMPLETION_SOURCES.KOBOLDCPP,
        model: 'koboldcpp/Llama-3.2-1B-Instruct-Q8_0',
        secretKey: SECRET_KEYS.KOBOLDCPP,
        directLoopback: true,
        buildExtraBody: (upstreamUrl) => ({ koboldcpp_url: upstreamUrl }),
        expectedOrigin: null,
        expectedPath: () => '/v1/chat/completions',
        assertAuth: assertBearerAuth,
        assertBody: (body, { stream }) => {
            expect(body).not.toHaveProperty('model');
            expect(body.stream).toBe(stream);
            expect(body.max_tokens).toBe(64);
            expect(body.genkey).toMatch(/^sillybunny-/);
            expect(body.messages).toEqual([{ role: 'user', content: USER_PROMPT }]);
        },
        nonStreamReply: openAiReply('koboldcpp'),
        assertNonStreamReply: (res) => assertOpenAiClientReply(res, 'koboldcpp'),
        streamChunks: OPENAI_STREAM_CHUNKS,
        nonStreamErrorStyle: 'shared',
        streamErrorStyle: 'forwardFetchResponse',
        expectsExplicitAbortEndpoint: true,
    },
];

const DISABLED_CHAT_SOURCES = [
    CHAT_COMPLETION_SOURCES.COMETAPI,
];

function buildGeneratePayload(row, upstreamUrl, overrides = {}) {
    return {
        chat_completion_source: row.source,
        model: row.model,
        messages: [{ role: 'user', content: USER_PROMPT }],
        max_tokens: 64,
        temperature: 0.7,
        top_p: 0.9,
        stream: false,
        ...(row.buildExtraBody ? row.buildExtraBody(upstreamUrl) : {}),
        ...overrides,
    };
}

function assertNonStreamErrorResponse(style, upstreamStatus, clientResponse, { malformed = false } = {}) {
    if (style === 'shared' || style === 'claude' || style === 'passthrough-status') {
        // 'shared' maps every other status outside 4xx to 502; the others keep the provider's status.
        const keptStatus = style === 'shared' && !(upstreamStatus >= 400 && upstreamStatus < 500) ? 502 : upstreamStatus;
        expect(clientResponse.status).toBe(keptStatus === 401 ? 400 : keptStatus);
        if (style === 'passthrough-status') {
            expect(clientResponse.json?.error).toBeTruthy();
        } else {
            expect(clientResponse.json?.error?.message).toBeTruthy();
        }
        // A 401 would make the browser drop its Basic auth credentials.
        expect(clientResponse.headers['x-upstream-status']).toBe(upstreamStatus === 401 ? '401' : undefined);
        return;
    }

    if (style === 'azure-500') {
        expect(clientResponse.status).toBe(500);
        expect(clientResponse.json?.error?.message).toBeTruthy();
        return;
    }

    // wrap-500 handlers map every non-OK upstream status to HTTP 500 with parsed JSON or { error: true }.
    expect(clientResponse.status).toBe(500);
    if (malformed) {
        expect(clientResponse.json).toEqual({ error: true });
    } else {
        expect(clientResponse.json?.error?.message).toBeTruthy();
    }
}

function assertStreamErrorResponse(style, upstreamStatus, clientResponse, expectedFragment) {
    const expectedStatus = upstreamStatus === 401 ? 400 : upstreamStatus;
    expect(clientResponse.status).toBe(expectedStatus);
    expect(clientResponse.text).toContain(expectedFragment);

    if (upstreamStatus === 401) {
        expect(clientResponse.headers['x-upstream-status']).toBe('401');
    }
}

function parseSseDataObjects(sseText) {
    return sseText
        .split('\n')
        .filter(line => line.startsWith('data: '))
        .map(line => line.slice(6).trim())
        .filter(data => data && data !== '[DONE]')
        .map(data => JSON.parse(data));
}

function assertStreamPayload(row, response) {
    if (row.streamTransform === 'chat-sse') {
        expect(response.text).toContain('data: [DONE]');
        const events = parseSseDataObjects(response.text);
        const text = events.map(event => event.choices?.[0]?.delta?.content ?? '').join('');
        expect(text).toBe('chunk-1-chunk-2');
        return;
    }

    expect(response.text).toBe(row.streamChunks.join(''));
}

async function assertExplicitAbortFollowup(row, upstream, generationReq) {
    if (!row.expectsExplicitAbortEndpoint) {
        return;
    }

    const sawAbortPost = await upstream.waitForRequests(
        reqs => reqs.some(req => req.pathname === '/api/extra/abort'),
    );
    expect(sawAbortPost).toBe(true);
    const abortReq = upstream.requests.find(req => req.pathname === '/api/extra/abort');
    expect(abortReq.method).toBe('POST');
    expect(abortReq.jsonBody).toEqual({ genkey: generationReq.jsonBody.genkey });
    expect(abortReq.headers.authorization).toBe(`Bearer ${testSecretFor(SECRET_KEYS.KOBOLDCPP)}`);
}

describe('Chat Completion provider contract matrix', () => {
    let upstream;
    let app;

    beforeAll(async () => {
        upstream = await startFakeUpstream();
        activeUpstreamPort = upstream.port;
        app = await startBackendApp({
            '/api/backends/chat-completions': chatCompletionsRouter,
        });
    });

    beforeEach(() => {
        upstream.reset();
        for (const method of ['debug', 'info', 'warn', 'error', 'log']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
    });

    afterEach(() => {
        upstream.releasePendingStreams();
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        activeUpstreamPort = null;
        if (app) {
            await app.close();
        }
        if (upstream) {
            await upstream.close();
        }
    });

    test('covers 100% of CHAT_COMPLETION_SOURCES in src/constants.js', () => {
        const expectedSources = Object.values(CHAT_COMPLETION_SOURCES).sort();
        const coveredSources = [
            ...ACTIVE_CHAT_CONTRACTS.map(row => row.source),
            ...DISABLED_CHAT_SOURCES,
        ].sort();

        expect(coveredSources).toEqual(expectedSources);
        expect(new Set(coveredSources).size).toBe(expectedSources.length);
    });

    describe.each(ACTIVE_CHAT_CONTRACTS)('$source', (row) => {
        test('sends expected request shape, auth, and returns non-streamed reply', async () => {
            upstream.replyJson(200, row.nonStreamReply);

            const response = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: false }),
            );

            row.assertNonStreamReply(response);
            expect(upstream.requests).toHaveLength(1);

            const [req] = upstream.requests;
            expect(req.method).toBe('POST');
            expect(req.originalOrigin).toBe(row.expectedOrigin);
            expect(req.pathname).toBe(row.expectedPath(false));
            row.assertAuth(req, testSecretFor(row.secretKey), { stream: false });
            row.assertBody(req.jsonBody, { stream: false, model: row.model });
        });

        test('relays chunked streaming reply intact', async () => {
            upstream.replyStream(row.streamChunks);

            const response = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: true }),
            );

            expect(response.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            const [req] = upstream.requests;
            expect(req.pathname).toBe(row.expectedPath(true));
            row.assertAuth(req, testSecretFor(row.secretKey), { stream: true });
            row.assertBody(req.jsonBody, { stream: true, model: row.model });
            assertStreamPayload(row, response);
        });

        test.each([
            [401, { error: { message: 'Invalid API key' } }, 'Invalid API key'],
            [429, { error: { message: 'Rate limit exceeded' } }, 'Rate limit exceeded'],
            [500, { error: { message: 'Upstream failure' } }, 'Upstream failure'],
        ])('reports upstream HTTP %i error cleanly (non-streaming and streaming)', async (status, errorPayload, expectedFragment) => {
            upstream.replyJson(status, errorPayload);
            const nonStreamResponse = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: false }),
            );
            expect(upstream.requests).toHaveLength(1);
            assertNonStreamErrorResponse(row.nonStreamErrorStyle, status, nonStreamResponse);

            upstream.reset();
            upstream.replyJson(status, errorPayload);
            const streamResponse = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: true }),
            );
            expect(upstream.requests).toHaveLength(1);
            assertStreamErrorResponse(row.streamErrorStyle, status, streamResponse, expectedFragment);
        });

        test('handles malformed non-JSON upstream error body cleanly (non-streaming and streaming)', async () => {
            const rawHtml = '<html><body>Bad Gateway</body></html>';

            upstream.replyText(502, rawHtml, { 'Content-Type': 'text/html' });
            const nonStreamResponse = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: false }),
            );
            expect(upstream.requests).toHaveLength(1);
            assertNonStreamErrorResponse(row.nonStreamErrorStyle, 502, nonStreamResponse, { malformed: true });

            upstream.reset();
            upstream.replyText(502, rawHtml, { 'Content-Type': 'text/html' });
            const streamResponse = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: true }),
            );
            expect(upstream.requests).toHaveLength(1);
            assertStreamErrorResponse(row.streamErrorStyle, 502, streamResponse, 'Bad Gateway');
        });

        test('propagates client abort to cancel active upstream stream', async () => {
            upstream.replyHangingStream(row.streamChunks[0]);

            const clientResult = await app.streamAndAbortAfterFirstChunk(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: true }),
            );
            expect(clientResult.status).toBe(200);
            expect(clientResult.firstChunk).toContain(row.streamTransform === 'chat-sse' ? 'chunk-1-' : row.streamChunks[0]);

            const generationReq = upstream.requests.find(req => req.pathname === row.expectedPath(true));
            expect(generationReq).toBeDefined();
            const aborted = await upstream.waitForAbort(generationReq);
            expect(aborted).toBe(true);
            await assertExplicitAbortFollowup(row, upstream, generationReq);
        });
    });

    describe('disabled source contract (cometapi)', () => {
        test('refuses /generate without contacting upstream', async () => {
            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.COMETAPI,
                model: 'gpt-4o-mini',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
            });

            expect(response.status).toBe(502);
            expect(response.json?.error?.message).toBe('This provider is temporarily disabled.');
            expect(upstream.requests).toHaveLength(0);
        });

        test('refuses /status without contacting upstream', async () => {
            const response = await app.postJson(STATUS_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.COMETAPI,
            });

            expect(response.json).toEqual({ error: true });
            expect(upstream.requests).toHaveLength(0);
        });
    });

    describe('status route provider errors', () => {
        const STATUS_BODIES = {
            [CHAT_COMPLETION_SOURCES.AZURE_OPENAI]: {
                chat_completion_source: CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
                azure_base_url: 'https://azure-resource.example.com',
                azure_deployment_name: 'deployment-one',
                azure_api_version: '2024-10-21',
            },
            [CHAT_COMPLETION_SOURCES.WORKERS_AI]: {
                chat_completion_source: CHAT_COMPLETION_SOURCES.WORKERS_AI,
                workers_ai_account_id: 'account-one',
            },
        };

        test.each(Object.keys(STATUS_BODIES).flatMap(source => [401, 403, 429, 500].map(status => [source, status])))(
            '%s reports a provider HTTP %i to the browser without a 401',
            async (source, status) => {
                upstream.replyJson(status, { error: { message: 'Provider refused' } });

                const response = await app.postJson(STATUS_ROUTE, STATUS_BODIES[source]);

                expect(upstream.requests).toHaveLength(1);
                expect(response.status).toBe(status === 401 ? 400 : status);
                expect(response.json?.error).toBe(true);
                expect(response.headers['x-upstream-status']).toBe(status === 401 ? '401' : undefined);
            },
        );
    });

    describe('provider routing variants', () => {
        test('LinkAPI delegates claude models to Anthropic messages format and streams intact', async () => {
            upstream.replyStream(CLAUDE_STREAM_CHUNKS);

            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.LINKAPI,
                model: 'claude-3-5-sonnet-20241022',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: true,
            });

            expect(response.status).toBe(200);
            expect(response.text).toBe(CLAUDE_STREAM_CHUNKS.join(''));
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].originalOrigin).toBe('https://linkapi.ai');
            expect(upstream.requests[0].pathname).toBe('/v1/messages');
            expect(upstream.requests[0].headers['x-api-key']).toBe(testSecretFor(SECRET_KEYS.LINKAPI));
        });

        test('LinkAPI delegates gemini models to Google generateContent format and streams intact', async () => {
            upstream.replyStream(GOOGLE_STREAM_CHUNKS);

            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.LINKAPI,
                model: 'gemini-2.5-flash',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: true,
            });

            expect(response.status).toBe(200);
            expect(response.text).toBe(GOOGLE_STREAM_CHUNKS.join(''));
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].originalOrigin).toBe('https://linkapi.ai');
            expect(upstream.requests[0].pathname).toBe('/v1beta/models/gemini-2.5-flash:streamGenerateContent');
            expect(upstream.requests[0].searchParams.get('key')).toBe(testSecretFor(SECRET_KEYS.LINKAPI));
        });

        test.each([
            ['pollinations anonymous', { chat_completion_source: CHAT_COMPLETION_SOURCES.POLLINATIONS, pollinations_endpoint: POLLINATIONS_ENDPOINT.ANONYMOUS, model: 'openai' }, 'https://text.pollinations.ai', '/v1/chat/completions', 'Bearer anonymous'],
            ['zai coding', { chat_completion_source: CHAT_COMPLETION_SOURCES.ZAI, zai_endpoint: ZAI_ENDPOINT.CODING, model: 'glm-4.5' }, 'https://api.z.ai', '/api/coding/paas/v4/chat/completions', `Bearer ${testSecretFor(SECRET_KEYS.ZAI)}`],
            ['siliconflow cn', { chat_completion_source: CHAT_COMPLETION_SOURCES.SILICONFLOW, siliconflow_endpoint: SILICONFLOW_ENDPOINT.CN, model: 'Qwen/Qwen2.5-7B-Instruct' }, 'https://api.siliconflow.cn', '/v1/chat/completions', `Bearer ${testSecretFor(SECRET_KEYS.SILICONFLOW)}`],
            ['minimax cn', { chat_completion_source: CHAT_COMPLETION_SOURCES.MINIMAX, minimax_endpoint: MINIMAX_ENDPOINT.CN, model: 'MiniMax-M1' }, 'https://api.minimaxi.com', '/v1/chat/completions', `Bearer ${testSecretFor(SECRET_KEYS.MINIMAX)}`],
        ])('routes regional/mode variant %s to expected upstream', async (_label, extra, expectedOrigin, expectedPath, expectedAuth) => {
            upstream.replyJson(200, openAiReply('variant'));

            const response = await app.postJson(GENERATE_ROUTE, {
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
                ...extra,
            });

            expect(response.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].originalOrigin).toBe(expectedOrigin);
            expect(upstream.requests[0].pathname).toBe(expectedPath);
            expect(upstream.requests[0].headers.authorization).toBe(expectedAuth);
        });

        test('Vertex AI reverse proxy mode routes directly to loopback proxy URL with Bearer password', async () => {
            upstream.replyJson(200, {
                candidates: [{ content: { role: 'model', parts: [{ text: 'reply-vertex-proxy' }] }, finishReason: 'STOP' }],
            });

            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.VERTEXAI,
                reverse_proxy: upstream.url,
                proxy_password: 'vertex-proxy-secret',
                model: 'gemini-2.5-flash',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
            });

            expect(response.status).toBe(200);
            expect(response.json?.choices?.[0]?.message?.content).toBe('reply-vertex-proxy');
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].originalOrigin).toBeNull();
            expect(upstream.requests[0].pathname).toBe('/v1/publishers/google/models/gemini-2.5-flash:generateContent');
            expect(upstream.requests[0].headers.authorization).toBe('Bearer vertex-proxy-secret');
        });

        test('Custom endpoint enables cache_prompt on loopback when cacheScope is main', async () => {
            upstream.replyJson(200, openAiReply('custom-main'));

            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.CUSTOM,
                custom_url: `${upstream.url}/v1`,
                model: 'custom-contract-model',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                cacheScope: 'main',
                stream: false,
            });

            expect(response.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].jsonBody.cache_prompt).toBe(true);
        });

        test('Claude reverse_proxy strips trailing slash before appending /messages', async () => {
            upstream.replyJson(200, {
                id: 'msg-claude-proxy',
                type: 'message',
                role: 'assistant',
                content: [{ type: 'text', text: 'reply-claude-proxy' }],
            });

            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.CLAUDE,
                reverse_proxy: `${upstream.url}/v1/`,
                proxy_password: 'claude-proxy-secret',
                model: 'claude-sonnet-4-6',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
            });

            expect(response.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].pathname).toBe('/v1/messages');
        });

        test.each([
            [CHAT_COMPLETION_SOURCES.OPENAI, 'gpt-4o-mini'],
            [CHAT_COMPLETION_SOURCES.MISTRALAI, 'mistral-large-latest'],
            [CHAT_COMPLETION_SOURCES.DEEPSEEK, 'deepseek-chat'],
            [CHAT_COMPLETION_SOURCES.XAI, 'grok-4'],
            [CHAT_COMPLETION_SOURCES.MOONSHOT, 'kimi-k2-0711-preview'],
            [CHAT_COMPLETION_SOURCES.ZAI, 'glm-4.5'],
        ])('%s reverse_proxy strips trailing slash before appending /chat/completions', async (source, model) => {
            upstream.replyJson(200, openAiReply(source));

            const response = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: source,
                reverse_proxy: 'https://proxy.example.com/',
                proxy_password: 'proxy-secret',
                model,
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
            });

            expect(response.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].originalUrl).toBe('https://proxy.example.com/chat/completions');
            expect(upstream.requests[0].pathname).toBe('/chat/completions');
        });

        test('Custom endpoint URL and OpenAI text completion reverse_proxy strip trailing slashes', async () => {
            upstream.replyJson(200, openAiReply('custom-slash'));

            const customResponse = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.CUSTOM,
                custom_url: `${upstream.url}/v1/`,
                model: 'custom-contract-model',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
            });

            expect(customResponse.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].pathname).toBe('/v1/chat/completions');

            upstream.reset();
            upstream.replyJson(200, { choices: [{ text: 'completion-reply' }] });

            const textCompletionResponse = await app.postJson(GENERATE_ROUTE, {
                chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
                reverse_proxy: 'https://proxy.example.com/',
                proxy_password: 'proxy-secret',
                model: 'gpt-3.5-turbo-instruct',
                messages: [{ role: 'user', content: USER_PROMPT }],
                max_tokens: 64,
                stream: false,
            });

            expect(textCompletionResponse.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            expect(upstream.requests[0].originalUrl).toBe('https://proxy.example.com/completions');
            expect(upstream.requests[0].pathname).toBe('/completions');
        });

        test.each([
            CHAT_COMPLETION_SOURCES.OPENAI,
            CHAT_COMPLETION_SOURCES.CLAUDE,
            CHAT_COMPLETION_SOURCES.OPENROUTER,
            CHAT_COMPLETION_SOURCES.MAKERSUITE,
            CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS,
            CHAT_COMPLETION_SOURCES.VERTEXAI,
            CHAT_COMPLETION_SOURCES.COHERE,
            CHAT_COMPLETION_SOURCES.DEEPSEEK,
            CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
            CHAT_COMPLETION_SOURCES.WORKERS_AI,
        ])('rejects missing secret for %s with HTTP 400 without calling upstream', async (source) => {
            const row = ACTIVE_CHAT_CONTRACTS.find(item => item.source === source);
            const response = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: false }),
                { headers: { 'x-test-keyless': 'true' } },
            );

            expect(response.status).toBe(400);
            expect(upstream.requests).toHaveLength(0);
        });

        test.each([
            CHAT_COMPLETION_SOURCES.OPENAI,
            CHAT_COMPLETION_SOURCES.CLAUDE,
            CHAT_COMPLETION_SOURCES.MAKERSUITE,
            CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS,
            CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES,
            CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
            CHAT_COMPLETION_SOURCES.COHERE,
            CHAT_COMPLETION_SOURCES.KOBOLDCPP,
        ])('aborts in-flight non-streaming upstream request for %s when client disconnects before headers arrive', async (source) => {
            const row = ACTIVE_CHAT_CONTRACTS.find(item => item.source === source);
            const hold = upstream.replyHangingBeforeHeaders();

            const client = app.startAbortablePost(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: false }),
            );
            const received = await hold.waitUntilReceived();
            client.abort();

            expect(await upstream.waitForAbort(received)).toBe(true);
            await assertExplicitAbortFollowup(row, upstream, received);
        });
    });

    describe('provider body mapping contracts', () => {
        const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const TINY_PNG_DATA_URI = `data:image/png;base64,${TINY_PNG_BASE64}`;
        const TINY_JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
        const TINY_JPEG_DATA_URI = `data:image/jpeg;base64,${TINY_JPEG_BASE64}`;
        const REMOTE_IMAGE_URL = 'https://example.invalid/sample.png';

        const SAMPLE_TOOLS = [{
            type: 'function',
            function: {
                name: 'get_weather',
                description: 'Look up current weather',
                parameters: {
                    $schema: 'http://json-schema.org/draft-07/schema#',
                    type: 'object',
                    properties: { city: { type: 'string' } },
                    required: ['city'],
                },
            },
        }];

        const TOOL_MESSAGES = [
            { role: 'user', content: 'Check weather in Tokyo' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{
                    id: 'call_weather_1',
                    type: 'function',
                    function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' },
                }],
            },
            { role: 'tool', tool_call_id: 'call_weather_1', content: '{"temp_c":22}' },
            { role: 'assistant', content: 'It is 22C in Tokyo.' },
            { role: 'user', content: 'Thanks!' },
        ];

        async function captureUpstreamRequest(source, overrides = {}) {
            const row = ACTIVE_CHAT_CONTRACTS.find(item => item.source === source);
            upstream.reset();
            upstream.replyJson(200, row.nonStreamReply);

            const response = await app.postJson(
                GENERATE_ROUTE,
                buildGeneratePayload(row, upstream.url, { stream: false, ...overrides }),
            );

            expect(response.status).toBe(200);
            expect(upstream.requests).toHaveLength(1);
            return upstream.requests[0];
        }

        describe('system-prompt placement', () => {
            test('OpenAI keeps leading and mid-chat system messages inline in messages', async () => {
                const messages = [
                    { role: 'system', content: 'Leading rule' },
                    { role: 'user', content: 'Hello' },
                    { role: 'system', content: 'Mid-chat note' },
                    { role: 'user', content: 'Next' },
                ];

                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, { messages });

                expect(req.jsonBody.messages).toEqual(messages);
                expect(req.jsonBody.system).toBeUndefined();
                expect(req.jsonBody.instructions).toBeUndefined();
                expect(req.jsonBody.systemInstruction).toBeUndefined();
            });

            test('Claude lifts leading system messages to top-level system only when use_sysprompt is true', async () => {
                const messages = [
                    { role: 'system', content: 'Rule A' },
                    { role: 'system', content: 'Rule B' },
                    { role: 'user', content: 'Hello' },
                    { role: 'assistant', content: 'Hi there' },
                    { role: 'system', content: 'Depth note' },
                    { role: 'user', content: 'Follow up' },
                ];

                const withSysPrompt = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    use_sysprompt: true,
                    messages,
                });

                expect(withSysPrompt.jsonBody.system).toEqual([
                    { type: 'text', text: 'Rule A' },
                    { type: 'text', text: 'Rule B' },
                ]);
                expect(withSysPrompt.jsonBody.messages).toEqual([
                    { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
                    { role: 'assistant', content: [{ type: 'text', text: 'Hi there' }] },
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Depth note' },
                            { type: 'text', text: 'Follow up' },
                        ],
                    },
                ]);

                const withoutSysPrompt = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    use_sysprompt: false,
                    messages: [
                        { role: 'system', content: 'Rule A' },
                        { role: 'user', content: 'Hello' },
                    ],
                });

                expect(withoutSysPrompt.jsonBody.system).toBeUndefined();
                expect(withoutSysPrompt.jsonBody.messages).toEqual([
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Rule A' },
                            { type: 'text', text: 'Hello' },
                        ],
                    },
                ]);
            });

            test.each([
                CHAT_COMPLETION_SOURCES.MAKERSUITE,
                CHAT_COMPLETION_SOURCES.VERTEXAI,
            ])('%s places leading system messages in systemInstruction when use_sysprompt is true', async (source) => {
                const req = await captureUpstreamRequest(source, {
                    use_sysprompt: true,
                    messages: [
                        { role: 'system', content: 'Rule A' },
                        { role: 'system', content: 'Rule B' },
                        { role: 'user', content: 'Hello' },
                        { role: 'assistant', content: 'Reply' },
                        { role: 'system', content: 'Mid note' },
                        { role: 'user', content: 'Next' },
                    ],
                });

                expect(req.jsonBody.systemInstruction).toEqual({
                    parts: [{ text: 'Rule A' }, { text: 'Rule B' }],
                });
                expect(req.jsonBody.contents).toEqual([
                    { role: 'user', parts: [{ text: 'Hello' }] },
                    { role: 'model', parts: [{ text: 'Reply' }] },
                    { role: 'user', parts: [{ text: 'Mid note\n\nNext' }] },
                ]);
            });

            test('MakerSuite folds leading system messages into contents when use_sysprompt is false', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    use_sysprompt: false,
                    messages: [
                        { role: 'system', content: 'Rule A' },
                        { role: 'user', content: 'Hello' },
                    ],
                });

                expect(req.jsonBody.systemInstruction).toBeUndefined();
                expect(req.jsonBody.contents).toEqual([
                    { role: 'user', parts: [{ text: 'Rule A\n\nHello' }] },
                ]);
            });

            test('OpenAI Responses lifts leading system and developer messages into instructions while preserving mid-chat injections in input', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, {
                    messages: [
                        { role: 'system', content: 'Sys 1' },
                        { role: 'developer', content: 'Dev 2' },
                        { role: 'user', content: 'Hello' },
                        { role: 'assistant', content: 'Hi' },
                        { role: 'system', content: 'Mid injection' },
                        { role: 'user', content: 'Continue' },
                    ],
                    presence_penalty: 0.4,
                    frequency_penalty: 0.2,
                    seed: 42,
                    stop: ['END'],
                });

                expect(req.jsonBody.instructions).toBe('Sys 1\n\nDev 2');
                expect(req.jsonBody.input).toEqual([
                    { role: 'user', content: 'Hello' },
                    { role: 'assistant', content: 'Hi' },
                    { role: 'system', content: 'Mid injection' },
                    { role: 'user', content: 'Continue' },
                ]);
                expect(req.jsonBody.presence_penalty).toBeUndefined();
                expect(req.jsonBody.frequency_penalty).toBeUndefined();
                expect(req.jsonBody.seed).toBeUndefined();
                expect(req.jsonBody.stop).toBeUndefined();
            });

            test('Gemini Interactions lifts leading system messages into top-level system_instruction when use_sysprompt is true', async () => {
                const withSysPrompt = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS, {
                    use_sysprompt: true,
                    messages: [
                        { role: 'system', content: 'Sys A' },
                        { role: 'system', content: 'Sys B' },
                        { role: 'user', content: 'Hello' },
                    ],
                });

                expect(withSysPrompt.jsonBody.system_instruction).toBe('Sys A\n\nSys B');
                expect(withSysPrompt.jsonBody.input).toEqual([
                    { type: 'user_input', content: [{ type: 'text', text: 'Hello' }] },
                ]);

                const withoutSysPrompt = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS, {
                    use_sysprompt: false,
                    messages: [
                        { role: 'system', content: 'Sys A' },
                        { role: 'user', content: 'Hello' },
                    ],
                });

                expect(withoutSysPrompt.jsonBody.system_instruction).toBeUndefined();
                expect(withoutSysPrompt.jsonBody.input).toEqual([
                    { type: 'user_input', content: [{ type: 'text', text: 'Sys A' }] },
                    { type: 'user_input', content: [{ type: 'text', text: 'Hello' }] },
                ]);
            });

            test('Cohere keeps system messages inline in messages and folds names into content', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.COHERE, {
                    messages: [
                        { role: 'system', content: 'Cohere system' },
                        { role: 'user', name: 'Alice', content: 'Hello' },
                        { role: 'assistant', name: 'Bob', content: 'Hi there' },
                    ],
                });

                expect(req.jsonBody.messages).toEqual([
                    { role: 'system', content: 'Cohere system' },
                    { role: 'user', content: 'Alice: Hello' },
                    { role: 'assistant', content: 'Bob: Hi there' },
                ]);
            });

            test('AI21 squashes leading system messages and merges consecutive same-role turns', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.AI21, {
                    messages: [
                        { role: 'system', content: 'Sys 1' },
                        { role: 'system', content: 'Sys 2' },
                        { role: 'user', content: 'U1' },
                        { role: 'user', content: 'U2' },
                        { role: 'assistant', content: 'A1' },
                        { role: 'user', content: 'U3' },
                    ],
                });

                expect(req.jsonBody.messages).toEqual([
                    { role: 'system', content: 'Sys 1\n\nSys 2' },
                    { role: 'user', content: 'U1\n\nU2' },
                    { role: 'assistant', content: 'A1' },
                    { role: 'user', content: 'U3' },
                ]);
            });

            test('Mistral keeps leading system role and rewrites post-assistant system messages to user', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MISTRALAI, {
                    messages: [
                        { role: 'system', content: 'Lead sys' },
                        { role: 'user', content: 'Hi' },
                        { role: 'assistant', content: 'Hello' },
                        { role: 'system', content: 'Post-assistant note' },
                        { role: 'user', content: 'Next' },
                    ],
                });

                expect(req.jsonBody.messages).toEqual([
                    { role: 'system', content: 'Lead sys' },
                    { role: 'user', content: 'Hi' },
                    { role: 'assistant', content: 'Hello' },
                    { role: 'user', content: 'Post-assistant note' },
                    { role: 'user', content: 'Next' },
                ]);
            });
        });

        describe('assistant, non-user, and tool roles', () => {
            test('OpenAI preserves assistant tool_calls and tool messages verbatim', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, {
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.messages).toEqual(TOOL_MESSAGES);
            });

            test('Claude converts assistant tool_calls to tool_use and tool messages to tool_result blocks', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.messages).toEqual([
                    { role: 'user', content: [{ type: 'text', text: 'Check weather in Tokyo' }] },
                    {
                        role: 'assistant',
                        content: [{
                            type: 'tool_use',
                            id: 'call_weather_1',
                            name: 'get_weather',
                            input: { city: 'Tokyo' },
                        }],
                    },
                    {
                        role: 'user',
                        content: [{
                            type: 'tool_result',
                            tool_use_id: 'call_weather_1',
                            content: '{"temp_c":22}',
                        }],
                    },
                    { role: 'assistant', content: [{ type: 'text', text: 'It is 22C in Tokyo.' }] },
                    { role: 'user', content: [{ type: 'text', text: 'Thanks!' }] },
                ]);
            });

            test('Claude appends trimmed assistant_prefill on prefill-capable models', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    model: 'claude-3-5-sonnet-20241022',
                    messages: [{ role: 'user', content: 'Start the story' }],
                    assistant_prefill: 'Once upon a time   ',
                });

                expect(req.jsonBody.messages.at(-1)).toEqual({
                    role: 'assistant',
                    content: [{ type: 'text', text: 'Once upon a time' }],
                });
            });

            test('Google MakerSuite maps assistant to model and tool exchanges to functionCall and functionResponse', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    model: 'gemini-2.5-flash',
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.contents).toEqual([
                    { role: 'user', parts: [{ text: 'Check weather in Tokyo' }] },
                    {
                        role: 'model',
                        parts: [{
                            functionCall: {
                                name: 'get_weather',
                                args: { city: 'Tokyo' },
                            },
                        }],
                    },
                    {
                        role: 'user',
                        parts: [{
                            functionResponse: {
                                name: 'get_weather',
                                response: {
                                    name: 'get_weather',
                                    content: '{"temp_c":22}',
                                },
                            },
                        }],
                    },
                    { role: 'model', parts: [{ text: 'It is 22C in Tokyo.' }] },
                    { role: 'user', parts: [{ text: 'Thanks!' }] },
                ]);
            });

            test('Google MakerSuite Gemini 3.8 stamps bypass thoughtSignature on unsigned functionCall and avoids trailing model prefill', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    model: 'gemini-3.8-flash',
                    messages: [
                        ...TOOL_MESSAGES.slice(0, 4),
                    ],
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.contents[1].parts[0]).toEqual({
                    functionCall: { name: 'get_weather', args: { city: 'Tokyo' } },
                    thoughtSignature: 'skip_thought_signature_validator',
                });
                expect(req.jsonBody.contents.at(-1)).toEqual({
                    role: 'user',
                    parts: [
                        {
                            functionResponse: {
                                name: 'get_weather',
                                response: { name: 'get_weather', content: '{"temp_c":22}' },
                            },
                        },
                        { text: 'It is 22C in Tokyo.' },
                    ],
                });
            });

            test('Gemini Interactions maps tool calls and results into function_call and function_result steps', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS, {
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.input).toEqual([
                    { type: 'user_input', content: [{ type: 'text', text: 'Check weather in Tokyo' }] },
                    {
                        type: 'function_call',
                        id: 'call_weather_1',
                        name: 'get_weather',
                        arguments: { city: 'Tokyo' },
                    },
                    {
                        type: 'function_result',
                        call_id: 'call_weather_1',
                        name: 'get_weather',
                        result: '{"temp_c":22}',
                    },
                    { type: 'user_input', content: [{ type: 'text', text: 'It is 22C in Tokyo.' }] },
                    { type: 'user_input', content: [{ type: 'text', text: 'Thanks!' }] },
                ]);
            });

            test('Cohere inserts an assistant primer on tool_calls messages and keeps tool role', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.COHERE, {
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                });

                expect(req.jsonBody.messages[1].role).toBe('assistant');
                expect(req.jsonBody.messages[1].content).toBe('I\'m going to call a tool for that: get_weather');
                expect(req.jsonBody.messages[2]).toEqual({
                    role: 'tool',
                    tool_call_id: 'call_weather_1',
                    content: '{"temp_c":22}',
                });
            });

            test('Mistral hashes tool_calls ids and tool_call_id to matching 9-char hex tokens', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MISTRALAI, {
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                const callId = req.jsonBody.messages[1].tool_calls[0].id;
                expect(callId).toMatch(/^[0-9a-f]{9}$/);
                expect(req.jsonBody.messages[2].tool_call_id).toBe(callId);
            });

            test('DeepSeek injects reasoning_content on reasoner tool calls and sets prefix on trailing assistant without tools', async () => {
                const reasonerReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.DEEPSEEK, {
                    model: 'deepseek-reasoner',
                    messages: TOOL_MESSAGES,
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                const toolCallMsg = reasonerReq.jsonBody.messages.find(msg => Array.isArray(msg.tool_calls));
                expect(toolCallMsg.reasoning_content).toBe('');

                const prefillReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.DEEPSEEK, {
                    model: 'deepseek-chat',
                    messages: [
                        { role: 'user', content: 'Continue' },
                        { role: 'assistant', content: 'Sure, ' },
                    ],
                });

                expect(prefillReq.jsonBody.messages.at(-1)).toMatchObject({
                    role: 'assistant',
                    content: 'Sure, ',
                    prefix: true,
                });
            });

            test('xAI folds assistant name into content while preserving user message name', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.XAI, {
                    char_name: 'Aria',
                    messages: [
                        { role: 'user', name: 'Alice', content: 'Hi' },
                        { role: 'assistant', name: 'Aria', content: 'Hello' },
                    ],
                });

                expect(req.jsonBody.messages).toEqual([
                    { role: 'user', name: 'Alice', content: 'Hi' },
                    { role: 'assistant', content: 'Aria: Hello' },
                ]);
            });
        });

        describe('multimodal image parts', () => {
            test('OpenAI passes image_url data URIs and URLs through unchanged and embeds audio_url as input_audio', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, {
                    messages: [{
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Inspect media' },
                            { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } },
                            { type: 'image_url', image_url: { url: REMOTE_IMAGE_URL } },
                            { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,UklGRg==' } },
                        ],
                    }],
                });

                expect(req.jsonBody.messages[0].content).toEqual([
                    { type: 'text', text: 'Inspect media' },
                    { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } },
                    { type: 'image_url', image_url: { url: REMOTE_IMAGE_URL } },
                    { type: 'input_audio', input_audio: { format: 'wav', data: 'UklGRg==' } },
                ]);
            });

            test('Claude converts image_url data URIs into base64 source blocks and relocates assistant images to a user turn', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    messages: [
                        {
                            role: 'user',
                            content: [
                                { type: 'text', text: 'Look at this' },
                                { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } },
                            ],
                        },
                        {
                            role: 'assistant',
                            content: [
                                { type: 'text', text: 'Here is mine' },
                                { type: 'image_url', image_url: { url: TINY_JPEG_DATA_URI } },
                            ],
                        },
                    ],
                });

                expect(req.jsonBody.messages).toEqual([
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Look at this' },
                            {
                                type: 'image',
                                source: {
                                    type: 'base64',
                                    media_type: 'image/png',
                                    data: TINY_PNG_BASE64,
                                },
                            },
                        ],
                    },
                    {
                        role: 'assistant',
                        content: [{ type: 'text', text: 'Here is mine' }],
                    },
                    {
                        role: 'user',
                        content: [{
                            type: 'image',
                            source: {
                                type: 'base64',
                                media_type: 'image/jpeg',
                                data: TINY_JPEG_BASE64,
                            },
                        }],
                    },
                ]);
            });

            test.each([
                CHAT_COMPLETION_SOURCES.MAKERSUITE,
                CHAT_COMPLETION_SOURCES.VERTEXAI,
            ])('%s converts image_url data URIs into inlineData parts', async (source) => {
                const req = await captureUpstreamRequest(source, {
                    messages: [{
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Describe this' },
                            { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } },
                        ],
                    }],
                });

                expect(req.jsonBody.contents).toEqual([{
                    role: 'user',
                    parts: [
                        { text: 'Describe this' },
                        {
                            inlineData: {
                                mimeType: 'image/png',
                                data: TINY_PNG_BASE64,
                            },
                        },
                    ],
                }]);
            });

            test('MakerSuite Gemini 3 attaches mediaResolution for high-detail image parts', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    model: 'gemini-3-flash',
                    messages: [{
                        role: 'user',
                        content: [
                            { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI, detail: 'high' } },
                        ],
                    }],
                });

                expect(req.jsonBody.contents[0].parts[0]).toEqual({
                    inlineData: {
                        mimeType: 'image/png',
                        data: TINY_PNG_BASE64,
                    },
                    mediaResolution: {
                        level: 'media_resolution_high',
                    },
                });
            });

            test('OpenAI Responses converts text and image_url parts into input_text and input_image', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, {
                    messages: [{
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Describe both' },
                            { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } },
                            { type: 'image_url', image_url: { url: REMOTE_IMAGE_URL } },
                        ],
                    }],
                });

                expect(req.jsonBody.input).toEqual([{
                    role: 'user',
                    content: [
                        { type: 'input_text', text: 'Describe both' },
                        { type: 'input_image', image_url: TINY_PNG_DATA_URI },
                        { type: 'input_image', image_url: REMOTE_IMAGE_URL },
                    ],
                }]);
            });

            test('Gemini Interactions converts image_url data URIs into Interactions image content parts', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS, {
                    messages: [{
                        role: 'user',
                        content: [
                            { type: 'text', text: 'Describe this' },
                            { type: 'image_url', image_url: { url: TINY_PNG_DATA_URI } },
                        ],
                    }],
                });

                expect(req.jsonBody.input).toEqual([{
                    type: 'user_input',
                    content: [
                        { type: 'text', text: 'Describe this' },
                        { type: 'image', data: TINY_PNG_BASE64, mime_type: 'image/png' },
                    ],
                }]);
            });
        });

        describe('tools and tool_choice mapping', () => {
            test('OpenAI forwards tools and named tool_choice verbatim', async () => {
                const toolChoice = { type: 'function', function: { name: 'get_weather' } };
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, {
                    tools: SAMPLE_TOOLS,
                    tool_choice: toolChoice,
                });

                expect(req.jsonBody.tools).toEqual(SAMPLE_TOOLS);
                expect(req.jsonBody.tool_choice).toEqual(toolChoice);
            });

            test('Claude converts OpenAI tools to input_schema definitions, wraps tool_choice, and adds tools beta header', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.tools).toEqual([{
                    name: 'get_weather',
                    description: 'Look up current weather',
                    input_schema: {
                        type: 'object',
                        properties: { city: { type: 'string' } },
                        required: ['city'],
                    },
                }]);
                expect(req.jsonBody.tool_choice).toEqual({ type: 'auto' });
                expect(req.headers['anthropic-beta']).toContain('tools-2024-05-16');
            });

            test.each([
                ['auto', { mode: 'AUTO' }],
                ['required', { mode: 'ANY' }],
                ['none', { mode: 'NONE' }],
                [
                    { type: 'function', function: { name: 'get_weather' } },
                    { mode: 'ANY', allowedFunctionNames: ['get_weather'] },
                ],
            ])('Google MakerSuite maps tools to function_declarations and translates tool_choice %j', async (toolChoice, expectedConfig) => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    tools: SAMPLE_TOOLS,
                    tool_choice: toolChoice,
                });

                expect(req.jsonBody.tools).toEqual([{
                    function_declarations: [{
                        name: 'get_weather',
                        description: 'Look up current weather',
                        parameters: {
                            type: 'object',
                            properties: { city: { type: 'string' } },
                            required: ['city'],
                        },
                    }],
                }]);
                expect(req.jsonBody.toolConfig).toEqual({ functionCallingConfig: expectedConfig });
            });

            test.each([
                ['auto', 'auto'],
                ['required', 'any'],
                ['none', 'none'],
            ])('Gemini Interactions maps tools to flat function definitions and tool_choice %s -> %s', async (toolChoice, expectedMode) => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS, {
                    tools: SAMPLE_TOOLS,
                    tool_choice: toolChoice,
                });

                expect(req.jsonBody.tools).toEqual([{
                    type: 'function',
                    name: 'get_weather',
                    description: 'Look up current weather',
                    parameters: {
                        type: 'object',
                        properties: { city: { type: 'string' } },
                        required: ['city'],
                    },
                }]);
                expect(req.jsonBody.generation_config.tool_choice).toBe(expectedMode);
            });

            test('Cohere strips $schema from tool parameters and forwards REQUIRED or NONE tool_choice only', async () => {
                const requiredReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.COHERE, {
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'required',
                });

                expect(requiredReq.jsonBody.tools[0].function.parameters.$schema).toBeUndefined();
                expect(requiredReq.jsonBody.tool_choice).toBe('REQUIRED');

                const autoReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.COHERE, {
                    tools: SAMPLE_TOOLS,
                    tool_choice: 'auto',
                });

                expect(autoReq.jsonBody.tool_choice).toBeUndefined();
            });

            test('DeepSeek strips empty required arrays from tool parameter schemas', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.DEEPSEEK, {
                    tools: [{
                        type: 'function',
                        function: {
                            name: 'list_items',
                            description: 'List items',
                            parameters: {
                                type: 'object',
                                properties: { filter: { type: 'string' } },
                                required: [],
                            },
                        },
                    }],
                    tool_choice: 'auto',
                });

                expect(req.jsonBody.tools[0].function.parameters).toEqual({
                    type: 'object',
                    properties: { filter: { type: 'string' } },
                });
                expect(req.jsonBody.tool_choice).toBe('auto');
            });
        });

        describe('reasoning parameter mapping', () => {
            test('OpenAI maps reasoning_effort to wire spelling only on reasoning-capable models', async () => {
                const o3Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, {
                    model: 'o3-mini',
                    reasoning_effort: 'min',
                });
                expect(o3Req.jsonBody.reasoning_effort).toBe('minimal');

                const gpt5Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, {
                    model: 'gpt-5',
                    reasoning_effort: 'high',
                    verbosity: 'low',
                });
                expect(gpt5Req.jsonBody.reasoning_effort).toBe('high');
                expect(gpt5Req.jsonBody.verbosity).toBe('low');

                const gpt4Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI, {
                    model: 'gpt-4o-mini',
                    reasoning_effort: 'high',
                });
                expect(gpt4Req.jsonBody.reasoning_effort).toBeUndefined();
            });

            test('OpenAI Responses maps reasoning_effort to reasoning.effort, verbosity to text.verbosity, and strips sampling on gpt-5', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, {
                    model: 'gpt-5',
                    reasoning_effort: 'min',
                    verbosity: 'medium',
                    temperature: 0.7,
                    top_p: 0.9,
                });

                expect(req.jsonBody.reasoning).toEqual({ effort: 'minimal' });
                expect(req.jsonBody.text).toEqual({ verbosity: 'medium' });
                expect(req.jsonBody.temperature).toBeUndefined();
                expect(req.jsonBody.top_p).toBeUndefined();
            });

            test('Claude maps traditional thinking budgets on claude-3-7 and adaptive thinking with effort on claude-opus-4-7', async () => {
                const traditionalReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    model: 'claude-3-7-sonnet-20250219',
                    max_tokens: 512,
                    reasoning_effort: 'medium',
                    temperature: 0.7,
                    top_p: 0.9,
                    top_k: 40,
                });

                expect(traditionalReq.jsonBody.thinking).toEqual({
                    type: 'enabled',
                    budget_tokens: 1024,
                });
                expect(traditionalReq.jsonBody.max_tokens).toBe(1536);
                expect(traditionalReq.jsonBody.temperature).toBeUndefined();
                expect(traditionalReq.jsonBody.top_p).toBeUndefined();
                expect(traditionalReq.jsonBody.top_k).toBeUndefined();

                const adaptiveReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CLAUDE, {
                    model: 'claude-opus-4-7',
                    max_tokens: 2048,
                    reasoning_effort: 'high',
                    include_reasoning: true,
                    temperature: 0.7,
                    top_p: 0.9,
                    top_k: 40,
                });

                expect(adaptiveReq.jsonBody.thinking).toEqual({
                    type: 'adaptive',
                    display: 'summarized',
                });
                expect(adaptiveReq.jsonBody.output_config).toEqual({ effort: 'high' });
                expect(adaptiveReq.jsonBody.temperature).toBeUndefined();
                expect(adaptiveReq.jsonBody.top_p).toBeUndefined();
                expect(adaptiveReq.jsonBody.top_k).toBeUndefined();
            });

            test('Google MakerSuite maps thinkingBudget on Gemini 2.5 and thinkingLevel on Gemini 3 and Gemini 4', async () => {
                const gemini25Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    model: 'gemini-2.5-flash',
                    max_tokens: 4000,
                    reasoning_effort: 'medium',
                    include_reasoning: true,
                });
                expect(gemini25Req.jsonBody.generationConfig.thinkingConfig).toEqual({
                    thinkingBudget: 1000,
                    includeThoughts: true,
                });

                const gemini3Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    model: 'gemini-3-flash',
                    max_tokens: 2048,
                    reasoning_effort: 'min',
                    include_reasoning: true,
                });
                expect(gemini3Req.jsonBody.generationConfig.thinkingConfig).toEqual({
                    thinkingLevel: 'minimal',
                    includeThoughts: true,
                });

                const gemini4Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MAKERSUITE, {
                    model: 'gemini-4-pro',
                    max_tokens: 2048,
                    reasoning_effort: 'xhigh',
                    include_reasoning: true,
                    temperature: 0.7,
                    top_p: 0.9,
                });
                expect(gemini4Req.jsonBody.generationConfig.thinkingConfig).toEqual({
                    thinkingLevel: 'high',
                    includeThoughts: true,
                });
                expect(gemini4Req.jsonBody.generationConfig.temperature).toBeUndefined();
                expect(gemini4Req.jsonBody.generationConfig.topP).toBeUndefined();
                expect(gemini4Req.jsonBody.generationConfig.candidateCount).toBeUndefined();
            });

            test('Gemini Interactions maps thinking_level and thinking_summaries and strips sampling on Gemini 3.8', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.GEMINI_INTERACTIONS, {
                    model: 'gemini-3.8-flash',
                    reasoning_effort: 'high',
                    include_reasoning: true,
                    temperature: 0.7,
                    top_p: 0.9,
                });

                expect(req.jsonBody.generation_config.thinking_level).toBe('high');
                expect(req.jsonBody.generation_config.thinking_summaries).toBe('auto');
                expect(req.jsonBody.generation_config.temperature).toBeUndefined();
                expect(req.jsonBody.generation_config.top_p).toBeUndefined();
            });

            test('OpenRouter, DeepSeek, xAI, Moonshot, Z.AI, NanoGPT, and Custom map provider-specific reasoning controls', async () => {
                const openRouterReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENROUTER, {
                    include_reasoning: true,
                    reasoning_effort: 'high',
                });
                expect(openRouterReq.jsonBody.reasoning).toEqual({ exclude: false, effort: 'high' });

                const deepSeekReasonerReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.DEEPSEEK, {
                    model: 'deepseek-reasoner',
                    reasoning_effort: 'min',
                });
                expect(deepSeekReasonerReq.jsonBody.reasoning_effort).toBe('minimal');

                const deepSeekChatReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.DEEPSEEK, {
                    model: 'deepseek-chat',
                    reasoning_effort: 'high',
                });
                expect(deepSeekChatReq.jsonBody.reasoning_effort).toBeUndefined();

                const xaiMinReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.XAI, {
                    reasoning_effort: 'min',
                });
                expect(xaiMinReq.jsonBody.reasoning_effort).toBe('minimal');

                const xaiNoneReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.XAI, {
                    reasoning_effort: 'none',
                });
                expect(xaiNoneReq.jsonBody.reasoning_effort).toBeUndefined();

                const kimiK2Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MOONSHOT, {
                    model: 'kimi-k2-0711-preview',
                    include_reasoning: true,
                });
                expect(kimiK2Req.jsonBody.thinking).toEqual({ type: 'enabled' });

                const kimiK3Req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.MOONSHOT, {
                    model: 'kimi-k3',
                    reasoning_effort: 'high',
                });
                expect(kimiK3Req.jsonBody.thinking).toBeUndefined();
                expect(kimiK3Req.jsonBody.reasoning_effort).toBe('high');
                expect(kimiK3Req.jsonBody.temperature).toBeUndefined();

                const zaiReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.ZAI, {
                    model: 'glm-5.2',
                    include_reasoning: true,
                    reasoning_effort: 'high',
                });
                expect(zaiReq.jsonBody.thinking).toEqual({ type: 'enabled' });
                expect(zaiReq.jsonBody.reasoning_effort).toBe('high');

                const nanoGptMinReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.NANOGPT, {
                    reasoning_effort: 'min',
                });
                expect(nanoGptMinReq.jsonBody.reasoning).toEqual({ effort: 'minimal' });

                const nanoGptAutoReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.NANOGPT, {
                    reasoning_effort: 'auto',
                });
                expect(nanoGptAutoReq.jsonBody.reasoning).toBeUndefined();

                const customReq = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CUSTOM, {
                    custom_reasoning_param_name: 'thinking',
                    custom_reasoning_param_format: 'thinking_object',
                    include_reasoning: true,
                });
                expect(customReq.jsonBody.thinking).toEqual({ type: 'enabled' });
            });

            test('direct server routes omit a literal auto reasoning_effort on the wire', async () => {
                for (const [source, extra] of [
                    [CHAT_COMPLETION_SOURCES.OPENROUTER, {}],
                    [CHAT_COMPLETION_SOURCES.LINKAPI, { model: 'gpt-4o-mini' }],
                    [CHAT_COMPLETION_SOURCES.FIREWORKS, {}],
                    [CHAT_COMPLETION_SOURCES.AIMLAPI, {}],
                    [CHAT_COMPLETION_SOURCES.ELECTRONHUB, {}],
                    [CHAT_COMPLETION_SOURCES.CHUTES, {}],
                    [CHAT_COMPLETION_SOURCES.PERPLEXITY, {}],
                    [CHAT_COMPLETION_SOURCES.POLLINATIONS, {}],
                    [CHAT_COMPLETION_SOURCES.NANOGPT, {}],
                    [CHAT_COMPLETION_SOURCES.CUSTOM, { custom_reasoning_param_name: 'reasoning_effort', custom_reasoning_param_format: 'openai' }],
                    [CHAT_COMPLETION_SOURCES.AZURE_OPENAI, { model: 'gpt-5' }],
                    [CHAT_COMPLETION_SOURCES.OPENAI, { model: 'gpt-5' }],
                    [CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, { model: 'gpt-5.4' }],
                ]) {
                    const req = await captureUpstreamRequest(source, {
                        reasoning_effort: 'auto',
                        ...extra,
                    });
                    expect(req.jsonBody).not.toHaveProperty('reasoning_effort');
                    expect(req.jsonBody.reasoning).toEqual(
                        source === CHAT_COMPLETION_SOURCES.OPENROUTER ? { exclude: true } : undefined,
                    );
                }
            });

            test('AIMLAPI, ElectronHub and Chutes send the length limit from max_completion_tokens when max_tokens is missing', async () => {
                for (const source of [CHAT_COMPLETION_SOURCES.AIMLAPI, CHAT_COMPLETION_SOURCES.ELECTRONHUB, CHAT_COMPLETION_SOURCES.CHUTES]) {
                    const onlyCompletion = await captureUpstreamRequest(source, { max_tokens: undefined, max_completion_tokens: 321 });
                    expect(onlyCompletion.jsonBody.max_tokens).toBe(321);

                    const both = await captureUpstreamRequest(source, { max_tokens: 100, max_completion_tokens: 321 });
                    expect(both.jsonBody.max_tokens).toBe(100);
                }
            });

            test('Custom keeps sampler keys that the user wrote in custom_include_body', async () => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CUSTOM, {
                    model: 'claude-opus-4-7',
                    custom_include_body: 'temperature: 0.4\ntop_p: 0.6\nfrequency_penalty: 0.1\nlogprobs: true',
                });

                expect(req.jsonBody).toMatchObject({ temperature: 0.4, top_p: 0.6, frequency_penalty: 0.1, logprobs: true });
            });

            test.each([
                ['a YAML list', '- presence_penalty\n- reasoning_effort'],
                ['a comma list', 'presence_penalty, reasoning_effort'],
                ['one key per line', 'presence_penalty\nreasoning_effort'],
            ])('Custom Exclude Body Parameters as %s drop the listed keys', async (_name, list) => {
                const req = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CUSTOM, {
                    model: 'claude-opus-4-6',
                    reasoning_effort: 'high',
                    custom_reasoning_param_name: 'reasoning_effort',
                    custom_reasoning_param_format: 'openai',
                    custom_include_body: 'presence_penalty: 0.4',
                    custom_exclude_body: list,
                });
                expect(req.jsonBody).not.toHaveProperty('presence_penalty');
                expect(req.jsonBody).not.toHaveProperty('reasoning_effort');
                expect(req.jsonBody.model).toBe('claude-opus-4-6');
            });

            test.each([
                [CHAT_COMPLETION_SOURCES.CUSTOM, '- temperature\n- reasoning_effort'],
                [CHAT_COMPLETION_SOURCES.CUSTOM, 'temperature, reasoning_effort'],
                [CHAT_COMPLETION_SOURCES.CUSTOM, 'temperature\nreasoning_effort'],
                [CHAT_COMPLETION_SOURCES.CUSTOM, 'temperature: null\nreasoning_effort: true'],
                [CHAT_COMPLETION_SOURCES.KOBOLDCPP, '- temperature\n- reasoning_effort'],
            ])('%s sends temperature but still excludes reasoning_effort for %j', async (source, list) => {
                const payload = {
                    chat_completion_source: source,
                    temperature: 0.4,
                    reasoning_effort: 'high',
                    custom_reasoning_param_name: 'reasoning_effort',
                    custom_reasoning_param_format: 'openai',
                    [`${source}_exclude_body`]: list,
                };
                removeSentKeysFromExclusions(payload, [{ parameter: 'temperature', reason: 'explicit-include' }], yaml.parse);
                const req = await captureUpstreamRequest(source, payload);
                expect(req.jsonBody.temperature).toBe(0.4);
                expect(req.jsonBody).not.toHaveProperty('reasoning_effort');
            });

            test('gpt-5 and o3 named models keep stop strings and logit_bias on Custom and NanoGPT', async () => {
                for (const model of ['gpt-5', 'o3']) {
                    const custom = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CUSTOM, {
                        model,
                        stop: ['STOP'],
                        logit_bias: { 42: -100 },
                    });
                    expect(custom.jsonBody.stop).toEqual(['STOP']);
                    expect(custom.jsonBody.logit_bias).toEqual({ 42: -100 });
                    expect(custom.jsonBody.max_tokens).toBe(64);
                }

                const nanoGpt = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.NANOGPT, { model: 'gpt-5', stop: ['STOP'] });
                expect(nanoGpt.jsonBody.stop).toEqual(['STOP']);
            });

            test('Claude Opus 4.7 keeps its reasoning effort on OpenRouter and Custom', async () => {
                const openRouter = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.OPENROUTER, {
                    model: 'anthropic/claude-opus-4.7',
                    reasoning_effort: 'high',
                    include_reasoning: false,
                });
                expect(openRouter.jsonBody.reasoning).toEqual({ exclude: true, effort: 'high' });

                const custom = await captureUpstreamRequest(CHAT_COMPLETION_SOURCES.CUSTOM, {
                    model: 'claude-opus-4-7',
                    reasoning_effort: 'high',
                    custom_reasoning_param_name: 'thinking_effort',
                    custom_reasoning_param_format: 'openai',
                });
                expect(custom.jsonBody.thinking_effort).toBe('high');
            });
        });
    });
});
