import { beforeAll, afterAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';
import { CHAT_COMPLETION_SOURCES } from '../../../src/constants.js';

const actualNodeFetch = (await import('node-fetch')).default;
const nodeFetchMock = jest.fn((url, options) => actualNodeFetch(url, options));
await jest.unstable_mockModule('node-fetch', () => ({
    default: nodeFetchMock,
}));
const currentClaude5Models = ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-5-5'];

function captureClaudePayload() {
    nodeFetchMock.mockClear();
    let capturedBody = null;
    nodeFetchMock.mockImplementation(async (url, options) => {
        capturedBody = JSON.parse(options?.body ?? '{}');
        // Return a minimal successful Claude messages response
        return new Response(JSON.stringify({
            id: 'msg-test',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'ok' }],
            model: capturedBody.model,
            stop_reason: 'end_turn',
            usage: { input_tokens: 5, output_tokens: 2 },
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    });
    return () => capturedBody;
}

describe('Claude 5 backend request handling', () => {
    /** @type {import('http').Server} */
    let appServer;
    /** @type {import('../src/users.js').UserDirectoryList} */
    let userDirectories;
    const tempDirs = [];

    beforeAll(async () => {
        const configRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-claude-config-'));
        const configPath = path.join(configRoot, 'config.yaml');
        const defaultConfig = fs.readFileSync(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)), 'utf8');
        fs.writeFileSync(configPath, defaultConfig.replace('enableAdaptiveThinking: false', 'enableAdaptiveThinking: true'));
        tempDirs.push(configRoot);
        setConfigFilePath(configPath);

        const { SECRET_KEYS, SecretManager } = await import('../../../src/endpoints/secrets.js');
        const { router: chatCompletionsRouter } = await import('../../../src/endpoints/backends/chat-completions.js');

        const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-claude-sonnet5-'));
        tempDirs.push(userRoot);
        userDirectories = { root: userRoot, backups: userRoot };
        new SecretManager(userDirectories).writeSecret(SECRET_KEYS.LINKAPI, 'linkapi-test-key');
        new SecretManager(userDirectories).writeSecret(SECRET_KEYS.COHERE, 'cohere-test-key');

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: userDirectories };
            next();
        });
        app.use('/api/backends/chat-completions', chatCompletionsRouter);

        await new Promise((resolve) => {
            appServer = app.listen(3020, '127.0.0.1', resolve);
        });
    });

    afterAll(async () => {
        if (appServer) {
            await new Promise((resolve, reject) => {
                appServer.close((err) => err ? reject(err) : resolve());
            });
        }
        for (const dir of tempDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        nodeFetchMock.mockImplementation((url, options) => actualNodeFetch(url, options));
    });

    function makeRequest(overrides = {}) {
        return fetch('http://127.0.0.1:3020/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: CHAT_COMPLETION_SOURCES.CLAUDE,
                reverse_proxy: 'https://api.anthropic.com',
                proxy_password: 'test-key',
                model: 'claude-sonnet-5',
                stream: false,
                temperature: 0.8,
                top_p: 0.9,
                top_k: 40,
                max_tokens: 2000,
                messages: [{ role: 'user', content: 'Hello' }],
                ...overrides,
            }),
        });
    }

    test.each(currentClaude5Models)('%s with effort=high sends adaptive thinking and omits sampling params', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'high' });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking).toEqual({ type: 'adaptive' });
        expect(body.output_config?.effort).toBe('high');
        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
    });

    test.each([
        'claude-fable-5-2',
        'anthropic/claude-fable-5-2',
        'claude-fable-5-1',
        'anthropic/claude-fable-5-1',
        'claude-opus-5-5',
        'anthropic/claude-opus-5-5',
        'claude-sonnet-5-5',
        'anthropic/claude-sonnet-5-5',
        'claude-haiku-5-5',
        'anthropic/claude-haiku-5-5',
    ])('%s uses native JSON output alongside adaptive thinking', async (model) => {
        const getBody = captureClaudePayload();
        const schema = {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
            additionalProperties: false,
        };
        const res = await makeRequest({
            model,
            reasoning_effort: 'high',
            json_schema: { name: 'answer', value: schema },
        });

        expect(res.status).toBe(200);
        const body = getBody();
        expect(body.output_config).toEqual({
            format: { type: 'json_schema', schema },
            effort: 'high',
        });
        expect(body.thinking).toEqual({ type: 'adaptive' });
        expect(body).not.toHaveProperty('tools');
        expect(body).not.toHaveProperty('tool_choice');
    });

    test.each(['claude-fable-5', 'claude-sonnet-5'])('%s keeps the existing forced-tool JSON output', async (model) => {
        const getBody = captureClaudePayload();
        const schema = { type: 'object', properties: { answer: { type: 'string' } } };
        const res = await makeRequest({ model, json_schema: { name: 'answer', value: schema } });

        expect(res.status).toBe(200);
        expect(getBody().tools).toEqual([{
            name: 'answer',
            description: 'Well-formed JSON object',
            input_schema: schema,
        }]);
        expect(getBody().tool_choice).toEqual({ type: 'tool', name: 'answer' });
        expect(getBody().output_config?.format).toBeUndefined();
    });

    test.each(['claude-haiku-4-5', 'claude-sonnet-4-5'])('%s with json_schema and omitted reasoning_effort keeps forced tool without thinking', async (model) => {
        const getBody = captureClaudePayload();
        const schema = { type: 'object', properties: { answer: { type: 'string' } } };
        const res = await makeRequest({
            model,
            max_tokens: 512,
            json_schema: { name: 'answer', value: schema },
        });
        expect(res.status).toBe(200);
        const body = getBody();
        expect(body.tool_choice).toEqual({ type: 'tool', name: 'answer' });
        expect(body.thinking).toBeUndefined();
        expect(body.max_tokens).toBe(512);
    });

    test.each([
        ['claude-sonnet-5', 'xhigh'],
        ['claude-opus-5', 'xhigh'],
        ['claude-opus-5', 'max'],
    ])('%s preserves effort=%s', async (model, reasoningEffort) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: reasoningEffort });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking).toEqual({ type: 'adaptive' });
        expect(body.output_config?.effort).toBe(reasoningEffort);
    });

    test.each(['claude-sonnet-4-6', 'claude-opus-4-8', 'claude-fable-5'])('%s receives xhigh verbatim', async (model) => {
        // Older adaptive models used to have xhigh folded onto max. The picked rung now goes
        // out as-is, so a model that rejects it returns an error instead of thinking less.
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'xhigh' });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking).toEqual({ type: 'adaptive' });
        expect(body.output_config?.effort).toBe('xhigh');
    });

    test.each(currentClaude5Models)('%s with effort=none sends thinking.type disabled and omits sampling params', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'none' });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking).toEqual({ type: 'disabled' });
        expect(body.output_config).toBeUndefined();
        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
    });

    test('applies claude_disable_top_p and claude_disable_temperature before limited-sampling mutual exclusion', async () => {
        const getBody = captureClaudePayload();

        const disableTopPRes = await makeRequest({
            model: 'claude-sonnet-4-6',
            temperature: 0.8,
            top_p: 0.95,
            claude_disable_top_p: true,
        });
        expect(disableTopPRes.status).toBe(200);
        expect(getBody().temperature).toBe(0.8);
        expect(getBody()).not.toHaveProperty('top_p');

        const disableTempRes = await makeRequest({
            model: 'claude-sonnet-4-6',
            temperature: 0.8,
            top_p: 1.0,
            claude_disable_temperature: true,
        });
        expect(disableTempRes.status).toBe(200);
        expect(getBody()).not.toHaveProperty('temperature');
        expect(getBody().top_p).toBe(1.0);

        const defaultTieRes = await makeRequest({
            model: 'claude-sonnet-4-6',
            temperature: 0.8,
            top_p: 0.95,
        });
        expect(defaultTieRes.status).toBe(200);
        expect(getBody()).not.toHaveProperty('temperature');
        expect(getBody().top_p).toBe(0.95);
    });

    test.each(['claude-opus-4-7', 'claude-opus-4-8'])('%s omits temperature, top_p, and top_k on native Claude route', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'none' });
        expect(res.status).toBe(200);
        expect(getBody()).not.toHaveProperty('temperature');
        expect(getBody()).not.toHaveProperty('top_p');
        expect(getBody()).not.toHaveProperty('top_k');
    });

    test.each(currentClaude5Models)('%s with no reasoning_effort sends thinking.type disabled', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking).toEqual({ type: 'disabled' });
    });

    test.each([
        { effort: 'none', includeReasoning: false },
        { effort: 'none', includeReasoning: true },
        { effort: undefined, includeReasoning: false },
        { effort: 'auto', includeReasoning: false },
        { effort: 'auto', includeReasoning: true },
        { effort: 'high', includeReasoning: true },
    ])('Opus 5.5 keeps adaptive thinking with effort=$effort and summaries=$includeReasoning', async ({ effort, includeReasoning }) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({
            model: 'claude-opus-5-5',
            reasoning_effort: effort,
            include_reasoning: includeReasoning,
        });

        expect(res.status).toBe(200);
        const body = getBody();
        expect(body.thinking).toEqual(includeReasoning
            ? { type: 'adaptive', display: 'summarized' }
            : { type: 'adaptive' });
        expect(body.output_config?.effort).toBe(effort === 'high' ? 'high' : undefined);
        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
    });

    test.each(['claude-fable-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-haiku-5'])('%s with effort auto and include_reasoning sends adaptive thinking with summaries', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'auto', include_reasoning: true });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
        expect(body.output_config?.effort).toBeUndefined();
    });

    test.each(currentClaude5Models)('%s with include_reasoning adds display:summarized to thinking', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'high', include_reasoning: true });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.thinking?.type).toBe('adaptive');
        expect(body.thinking?.display).toBe('summarized');
    });

    test.each(currentClaude5Models)('%s sampling params are omitted at low effort', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'low' });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
    });

    test.each([
        { effort: 'none', includeReasoning: false },
        { effort: 'none', includeReasoning: true },
        { effort: undefined, includeReasoning: false },
        { effort: 'auto', includeReasoning: false },
    ])('Sonnet 5.5 sends between_tools thinking without display for effort=$effort and summaries=$includeReasoning', async ({ effort, includeReasoning }) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({
            model: 'claude-sonnet-5-5',
            reasoning_effort: effort,
            include_reasoning: includeReasoning,
        });

        expect(res.status).toBe(200);
        const body = getBody();
        expect(body.thinking).toEqual({ type: 'between_tools' });
        expect(body.output_config).toBeUndefined();
        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
    });

    test('Sonnet 5.5 with effort=high sends adaptive thinking and omits sampling params', async () => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model: 'claude-sonnet-5-5', reasoning_effort: 'high', include_reasoning: true });
        expect(res.status).toBe(200);
        const body = getBody();
        expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
        expect(body.output_config?.effort).toBe('high');
        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
    });

    // D6: the Custom include body is applied last, so the user's thinking object reaches the provider as written.
    const legacyEnabled = { type: 'enabled', budget_tokens: 1024 };
    test.each([
        { label: 'canonical Fable 5.1 ID', model: 'claude-fable-5-1', customExcludeBody: undefined, expectedThinking: legacyEnabled },
        { label: 'OpenRouter-style Fable 5.1 ID', model: 'anthropic/claude-fable-5.1', customExcludeBody: undefined, expectedThinking: legacyEnabled },
        { label: 'canonical Opus 5.5 ID', model: 'claude-opus-5-5', customExcludeBody: undefined, expectedThinking: legacyEnabled },
        { label: 'explicit thinking exclusion', model: 'claude-fable-5-1', customExcludeBody: 'thinking', expectedThinking: undefined },
        { label: 'Opus 5.5 thinking exclusion', model: 'claude-opus-5-5', customExcludeBody: 'thinking', expectedThinking: undefined },
        { label: 'Opus 5.5 adaptive display', model: 'claude-opus-5-5', customIncludeBody: 'thinking:\n  type: adaptive\n  display: summarized', expectedThinking: { type: 'adaptive', display: 'summarized' } },
        { label: 'Opus 5.5 adaptive display with legacy budget', model: 'claude-opus-5-5', customIncludeBody: 'thinking:\n  type: adaptive\n  display: summarized\n  budget_tokens: 1024', expectedThinking: { type: 'adaptive', display: 'summarized', budget_tokens: 1024 } },
        { label: 'Sonnet 5.5 legacy enabled', model: 'claude-sonnet-5-5', customIncludeBody: 'thinking:\n  type: enabled\n  budget_tokens: 1024', expectedThinking: legacyEnabled },
        { label: 'Sonnet 5.5 between_tools', model: 'claude-sonnet-5-5', customIncludeBody: 'thinking:\n  type: between_tools\n  budget_tokens: 1024', expectedThinking: { type: 'between_tools', budget_tokens: 1024 } },
        { label: 'Haiku 5.5 legacy enabled', model: 'claude-haiku-5-5', customIncludeBody: 'thinking:\n  type: enabled\n  budget_tokens: 1024', expectedThinking: legacyEnabled },
        { label: 'Haiku 5.5 disabled preserved', model: 'claude-haiku-5-5', customIncludeBody: 'thinking:\n  type: disabled', expectedThinking: { type: 'disabled' } },
    ])('Custom Claude include body with $label sends the thinking object as written', async ({ model, customIncludeBody = 'thinking:\n  type: enabled\n  budget_tokens: 1024', customExcludeBody, expectedThinking }) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({
            chat_completion_source: CHAT_COMPLETION_SOURCES.CUSTOM,
            custom_url: 'https://example.com/v1/chat/completions',
            custom_include_body: customIncludeBody,
            custom_exclude_body: customExcludeBody,
            model,
        });

        expect(res.status).toBe(200);
        expect(getBody().thinking).toEqual(expectedThinking);
    });

    test.each(currentClaude5Models)('%s with web search enabled includes the web_search tool', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({ model, reasoning_effort: 'high', enable_web_search: true });
        expect(res.status).toBe(200);
        const body = getBody();

        expect(Array.isArray(body.tools)).toBe(true);
        expect(body.tools.some(t => t.type === 'web_search_20250305')).toBe(true);
    });

    test.each(currentClaude5Models)('%s removes assistant prefill from messages', async (model) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({
            model,
            reasoning_effort: 'high',
            messages: [
                { role: 'user', content: 'Question' },
                { role: 'assistant', content: 'Start of answer' },
            ],
        });
        expect(res.status).toBe(200);
        const body = getBody();

        const lastMessage = body.messages[body.messages.length - 1];
        // noPrefillModel: last assistant role must have been converted to user
        expect(lastMessage.role).not.toBe('assistant');
    });

    test.each([
        ['required', 'REQUIRED'],
        ['auto', undefined],
    ])('Cohere maps tool_choice=%s to %s', async (toolChoice, expected) => {
        const getBody = captureClaudePayload();
        const res = await makeRequest({
            chat_completion_source: CHAT_COMPLETION_SOURCES.COHERE,
            model: 'command-r-plus',
            tool_choice: toolChoice,
            tools: [{ type: 'function', function: { name: 'search', parameters: { type: 'object' } } }],
        });

        expect(res.status).toBe(200);
        expect(getBody().tool_choice).toBe(expected);
    });

    test('Bun LinkAPI streams bypass the leaking node-fetch pipeline', async () => {
        Object.defineProperty(process.versions, 'bun', { configurable: true, value: 'test' });
        nodeFetchMock.mockReset();
        nodeFetchMock.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
        const upstreamResponse = Object.assign(new PassThrough(), {
            statusCode: 200,
            statusMessage: 'OK',
        });
        const upstreamRequest = Object.assign(new EventEmitter(), {
            setTimeout: jest.fn(),
            end: jest.fn(() => upstreamResponse.end('data: [DONE]\n\n')),
        });
        const requestSpy = jest.spyOn(https, 'request').mockImplementation((_url, _options, callback) => {
            process.nextTick(() => callback(upstreamResponse));
            return upstreamRequest;
        });

        try {
            const res = await makeRequest({
                chat_completion_source: CHAT_COMPLETION_SOURCES.LINKAPI,
                linkapi_endpoint: 'us',
                model: 'claude-fable-5',
                stream: true,
            });

            expect(res.status).toBe(200);
            expect(await res.text()).toBe('data: [DONE]\n\n');
            expect(requestSpy).toHaveBeenCalledWith('https://api.linkapi.ai/v1/messages', expect.any(Object), expect.any(Function));
            expect(nodeFetchMock).not.toHaveBeenCalled();
        } finally {
            requestSpy.mockRestore();
            nodeFetchMock.mockReset();
            nodeFetchMock.mockImplementation((url, options) => actualNodeFetch(url, options));
            delete process.versions.bun;
        }
    });
});
