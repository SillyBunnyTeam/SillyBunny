/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { TextDecoder, TextEncoder } from 'node:util';

import {
    applyChatCompletionModelConstraints,
    applyClaudeModelParameterConstraints,
    applyGrokModelParameterConstraints,
    applyKimiK3ModelParameterConstraints,
    isKimiK3Model,
} from '../public/scripts/openai-model-capabilities.js';
import { importOpenAiModule } from './util/openai-harness.js';

const indexSource = fs.readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
const jquerySource = fs.readFileSync(fileURLToPath(new URL('../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8');

(0, eval)(jquerySource);
$.fn.select2 = function () { return this; };
$.fn.sortable = function () { return this; };

const { openai } = await importOpenAiModule();
const initialDefaults = structuredClone(openai.oai_settings);

describe('OpenAI-compatible Claude model capabilities', () => {
    beforeEach(() => {
        Object.assign(openai.oai_settings, structuredClone(initialDefaults));
        document.body.innerHTML = '';
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    test('removes unsupported parameters from provider-prefixed Claude 5 requests', () => {
        for (const model of ['anthropic/claude-sonnet-5', 'anthropic/claude-opus-5', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-haiku-5-5']) {
            const payload = {
                model,
                temperature: 0.8,
                top_p: 0.9,
                top_k: 40,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'reasoning_effort',
            };

            applyClaudeModelParameterConstraints(payload);

            expect(payload).toEqual({ model });
        }
    });

    test('preserves native Claude 5 reasoning controls while removing sampling parameters', () => {
        for (const model of ['claude-sonnet-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
            const payload = {
                model,
                temperature: 0.8,
                top_p: 0.9,
                top_k: 40,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'reasoning_effort',
            };

            applyClaudeModelParameterConstraints(payload, { preserveReasoning: true });

            expect(payload).toEqual({
                model,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'reasoning_effort',
            });
        }
    });

    test('applies Claude model constraints while building generation parameters', async () => {
        const baseSettings = {
            ...openai.oai_settings,
            temp_openai: 0.8,
            top_p_openai: 0.9,
            top_k_openai: 40,
            freq_pen_openai: 0.2,
            pres_pen_openai: 0.3,
            reasoning_effort: 'high',
        };

        for (const source of [openai.chat_completion_sources.CLAUDE, openai.chat_completion_sources.LINKAPI]) {
            const { generate_data } = await openai.createGenerationParameters(
                { ...baseSettings, chat_completion_source: source },
                'claude-sonnet-5',
                'normal',
                [],
            );
            expect(generate_data.reasoning_effort).toBe('high');
            expect(generate_data).not.toHaveProperty('temperature');
            expect(generate_data).not.toHaveProperty('top_p');
            expect(generate_data).not.toHaveProperty('top_k');
        }

        const { generate_data: openRouterData } = await openai.createGenerationParameters(
            { ...baseSettings, chat_completion_source: openai.chat_completion_sources.OPENROUTER },
            'anthropic/claude-sonnet-5',
            'normal',
            [],
        );
        expect(openRouterData).not.toHaveProperty('reasoning_effort');
        expect(openRouterData).not.toHaveProperty('temperature');
        expect(openRouterData).not.toHaveProperty('top_p');

        const { generate_data: linkApiTaggedData } = await openai.createGenerationParameters(
            { ...baseSettings, chat_completion_source: openai.chat_completion_sources.LINKAPI },
            '[SP]claude-sonnet-5',
            'normal',
            [],
        );
        expect(linkApiTaggedData).not.toHaveProperty('reasoning_effort');
        expect(linkApiTaggedData).not.toHaveProperty('temperature');
        expect(linkApiTaggedData).not.toHaveProperty('top_p');
        expect(linkApiTaggedData).not.toHaveProperty('frequency_penalty');
        expect(linkApiTaggedData).not.toHaveProperty('presence_penalty');
    });

    test('F1: applies claude_disable_* before mutual exclusion in createGenerationParameters and applyChatCompletionModelConstraints', async () => {
        const baseSettings = {
            ...openai.oai_settings,
            chat_completion_source: openai.chat_completion_sources.CLAUDE,
            temp_openai: 0.8,
            top_p_openai: 0.95,
        };

        const { generate_data: disableTopPData } = await openai.createGenerationParameters(
            { ...baseSettings, claude_disable_top_p: true, claude_disable_temperature: false },
            'claude-sonnet-4-6',
            'normal',
            [],
        );
        expect(disableTopPData.temperature).toBe(0.8);
        expect(disableTopPData).not.toHaveProperty('top_p');

        const { generate_data: disableTempData } = await openai.createGenerationParameters(
            { ...baseSettings, top_p_openai: 1.0, claude_disable_temperature: true, claude_disable_top_p: false },
            'claude-sonnet-4-6',
            'normal',
            [],
        );
        expect(disableTempData).not.toHaveProperty('temperature');
        expect(disableTempData.top_p).toBe(1.0);

        const { generate_data: defaultTieData } = await openai.createGenerationParameters(
            { ...baseSettings, claude_disable_temperature: false, claude_disable_top_p: false },
            'claude-sonnet-4-6',
            'normal',
            [],
        );
        expect(defaultTieData).not.toHaveProperty('temperature');
        expect(defaultTieData.top_p).toBe(0.95);

        const explicitTopP = applyChatCompletionModelConstraints(
            { model: 'claude-sonnet-4-6', temperature: 0.8, top_p: 1.0 },
            {
                decisions: [
                    { parameter: 'temperature', action: 'inherit' },
                    { parameter: 'top_p', action: 'include' },
                ],
            },
        );
        expect(explicitTopP).not.toHaveProperty('temperature');
        expect(explicitTopP.top_p).toBe(1.0);
    });

    test('F2: strips reasoning_effort, custom keys, and nested reasoning.effort on non-thinking Claude including dot versions', () => {
        for (const model of ['anthropic/claude-3.5-sonnet', 'anthropic/claude-3.5-haiku', 'claude-3-5-sonnet-20241022']) {
            const openRouterPayload = {
                model,
                temperature: 0.7,
                reasoning_effort: 'high',
                custom_reasoning_param_name: 'thinking_effort',
                thinking_effort: 'high',
                reasoning: { exclude: true, effort: 'high' },
            };
            applyChatCompletionModelConstraints(openRouterPayload, {
                source: 'custom',
                customReasoningParamName: 'thinking_effort',
                customReasoningParamFormat: 'openai',
            });
            expect(openRouterPayload).toEqual({
                model,
                temperature: 0.7,
                reasoning: { exclude: true },
            });

            const nanoPayload = {
                model,
                reasoning_effort: 'high',
                reasoning: { effort: 'high' },
            };
            applyChatCompletionModelConstraints(nanoPayload, {
                source: 'nanogpt',
                customReasoningParamName: '__proto__',
                customReasoningParamFormat: 'openai',
            });
            expect(nanoPayload).toEqual({ model });
            expect(({}).polluted).toBeUndefined();
        }
    });

    test('F3, Q6 & sibling parity: ViewModel, explicit-include precedence, auto effort, custom_exclude_body isolation, and sibling families', async () => {
        // F3: openrouter + openai/gpt-6-sol with reasoning_effort = 'none' omits sampling in BOTH ViewModel and builder
        Object.assign(openai.oai_settings, structuredClone(initialDefaults), {
            chat_completion_source: openai.chat_completion_sources.OPENROUTER,
            openrouter_model: 'openai/gpt-6-sol',
            reasoning_effort: 'none',
        });
        expect(openai.getSamplingParameterViewModel('temperature').reason).toBe('capability-forbidden');
        const { generate_data: orSolData } = await openai.createGenerationParameters(
            openai.oai_settings,
            'openai/gpt-6-sol',
            'normal',
            [],
        );
        expect(orSolData).not.toHaveProperty('temperature');
        expect(orSolData).not.toHaveProperty('top_p');

        // openrouter:anthropic/claude-sonnet-5 -> capability-forbidden in ViewModel
        Object.assign(openai.oai_settings, structuredClone(initialDefaults), {
            chat_completion_source: openai.chat_completion_sources.OPENROUTER,
            openrouter_model: 'anthropic/claude-sonnet-5',
        });
        expect(openai.getSamplingParameterViewModel('temperature').reason).toBe('capability-forbidden');

        // Un-profiled custom + claude-sonnet-5 keeps targetKey null while ViewModel still reports capability-forbidden
        Object.assign(openai.oai_settings, structuredClone(initialDefaults), {
            chat_completion_source: openai.chat_completion_sources.CUSTOM,
            custom_model: 'claude-sonnet-5',
        });
        const customView = openai.getSamplingParameterViewModel('temperature');
        expect(customView.targetKey).toBeNull();
        expect(customView.reason).toBe('capability-forbidden');

        // explicit-include cannot re-inject capability-forbidden fields (createGenerationParameters reads oai_settings.model_sampling_policies)
        for (const [source, model, targetKey] of [
            [openai.chat_completion_sources.OPENROUTER, 'anthropic/claude-sonnet-5', 'openrouter:anthropic/claude-sonnet-5'],
            [openai.chat_completion_sources.OPENROUTER, 'google/gemini-3.6-flash', 'openrouter:google/gemini-3.6-flash'],
            [openai.chat_completion_sources.OPENAI, 'gpt-6-astra', 'openai:gpt-6-astra'],
        ]) {
            const previousPolicies = openai.oai_settings.model_sampling_policies;
            openai.oai_settings.model_sampling_policies = {
                version: 1,
                targets: {
                    [targetKey]: {
                        parameters: {
                            temperature: 'include',
                            top_p: 'include',
                            frequency_penalty: 'include',
                            presence_penalty: 'include',
                        },
                    },
                },
            };
            try {
                const { generate_data } = await openai.createGenerationParameters(
                    {
                        ...initialDefaults,
                        chat_completion_source: source,
                        temp_openai: 0.7,
                        top_p_openai: 0.9,
                        freq_pen_openai: 0.2,
                        pres_pen_openai: 0.3,
                    },
                    model,
                    'normal',
                    [],
                );
                expect(generate_data).not.toHaveProperty('temperature');
                expect(generate_data).not.toHaveProperty('top_p');
                expect(generate_data).not.toHaveProperty('frequency_penalty');
                expect(generate_data).not.toHaveProperty('presence_penalty');
            } finally {
                openai.oai_settings.model_sampling_policies = previousPolicies;
            }
        }

        // Unmigrated 'auto' reasoning_effort is omitted on the frontend
        for (const source of [
            openai.chat_completion_sources.CUSTOM,
            openai.chat_completion_sources.OPENROUTER,
            openai.chat_completion_sources.OPENAI,
        ]) {
            const { generate_data } = await openai.createGenerationParameters(
                { ...initialDefaults, chat_completion_source: source, reasoning_effort: 'auto' },
                'gpt-4o',
                'normal',
                [],
            );
            expect(generate_data.reasoning_effort).toBeUndefined();
        }

        // I3: custom_exclude_body must NOT affect openai source
        const { generate_data: openaiGpt4o } = await openai.createGenerationParameters(
            {
                ...initialDefaults,
                chat_completion_source: openai.chat_completion_sources.OPENAI,
                custom_exclude_body: '- temperature\n- top_p',
                temp_openai: 0.7,
                top_p_openai: 0.9,
            },
            'gpt-4o',
            'normal',
            [],
        );
        expect(openaiGpt4o.temperature).toBe(0.7);
        expect(openaiGpt4o.top_p).toBe(0.9);

        // Sibling matrix: custom + o3-mini / [SP]o3-mini / gpt-5 / gpt-5-chat-latest vs gpt-5.2-chat-latest / gpt-6-astra / gpt-6-sol
        const { generate_data: customO3 } = await openai.createGenerationParameters(
            { ...initialDefaults, chat_completion_source: openai.chat_completion_sources.CUSTOM, temp_openai: 0.7 },
            '[SP]o3-mini',
            'normal',
            [],
        );
        expect(customO3).not.toHaveProperty('temperature');
        expect(customO3).not.toHaveProperty('max_tokens');
        expect(customO3.max_completion_tokens).toBe(initialDefaults.openai_max_tokens);

        const { generate_data: gpt5ChatLatest } = await openai.createGenerationParameters(
            { ...initialDefaults, chat_completion_source: openai.chat_completion_sources.OPENAI, temp_openai: 0.7, freq_pen_openai: 0.2 },
            'gpt-5-chat-latest',
            'normal',
            [],
        );
        expect(gpt5ChatLatest.temperature).toBe(0.7);
        expect(gpt5ChatLatest.frequency_penalty).toBe(0.2);

        const { generate_data: gpt52ChatLatest } = await openai.createGenerationParameters(
            { ...initialDefaults, chat_completion_source: openai.chat_completion_sources.OPENAI, temp_openai: 0.7, freq_pen_openai: 0.2 },
            'gpt-5.2-chat-latest',
            'normal',
            [],
        );
        expect(gpt52ChatLatest).not.toHaveProperty('temperature');
        expect(gpt52ChatLatest).not.toHaveProperty('frequency_penalty');

        const { generate_data: customSolNone } = await openai.createGenerationParameters(
            { ...initialDefaults, chat_completion_source: openai.chat_completion_sources.CUSTOM, reasoning_effort: 'none', temp_openai: 0.7 },
            'gpt-6-sol',
            'normal',
            [],
        );
        expect(customSolNone.temperature).toBe(0.7);

        const { generate_data: customSolHigh } = await openai.createGenerationParameters(
            { ...initialDefaults, chat_completion_source: openai.chat_completion_sources.CUSTOM, reasoning_effort: 'high', temp_openai: 0.7 },
            'gpt-6-sol',
            'normal',
            [],
        );
        expect(customSolHigh).not.toHaveProperty('temperature');
    });
});

describe('Grok model capabilities', () => {
    test('removes penalty samplers from Grok reasoning model requests', () => {
        for (const model of ['grok-4.6', 'grok-4.5', 'grok-4-0709', 'grok-code-fast-1', 'grok-3-mini', 'x-ai/Grok-4.6', '[SP]grok-4.6']) {
            const payload = {
                model,
                temperature: 0.8,
                top_p: 0.9,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                reasoning_effort: 'high',
            };

            applyGrokModelParameterConstraints(payload);

            expect(payload).toEqual({
                model,
                temperature: 0.8,
                top_p: 0.9,
                reasoning_effort: 'high',
            });
        }
    });

    test('leaves payloads for other models unchanged', () => {
        for (const model of ['grok-3', 'grok-2-vision', 'gpt-5.1', 'claude-sonnet-5', '', undefined]) {
            const payload = {
                model,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
            };

            applyGrokModelParameterConstraints(payload);

            expect(payload).toEqual({
                model,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
            });
        }
    });

    test('enforces Grok penalty constraints across linkapi, custom, openrouter, and openai reverse proxy while keeping gpt-4o penalties', async () => {
        jest.resetModules();
        const forwardedPayloads = [];
        const fetchMock = jest.fn(async (_url, options) => {
            forwardedPayloads.push(JSON.parse(options.body));
            return {
                ok: true,
                status: 200,
                headers: new Map(),
                json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
                text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }] }),
            };
        });
        await jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
        await jest.unstable_mockModule(fileURLToPath(new URL('../src/endpoints/secrets.js', import.meta.url)), () => ({
            SECRETS_FILE: 'secrets.json',
            SECRET_KEYS: {
                LINKAPI: 'api_key_linkapi',
                OPENAI: 'api_key_openai',
                CUSTOM: 'api_key_custom',
                OPENROUTER: 'api_key_openrouter',
            },
            allowKeysExposure: false,
            readSecret: jest.fn(() => 'test-key'),
            findSecret: jest.fn(() => 'test-key'),
            readSecretState: jest.fn(() => ({})),
            getAllSecrets: jest.fn(() => ({})),
            writeSecret: jest.fn(),
            deleteSecret: jest.fn(),
            migrateFlatSecrets: jest.fn(),
            SecretManager: class SecretManager {},
            router: express.Router(),
        }));
        await jest.unstable_mockModule(fileURLToPath(new URL('../src/endpoints/tokenizers.js', import.meta.url)), () => ({
            router: express.Router(),
            getTokenizerModel: jest.fn(() => 'gpt-4o'),
            getSentencepiceTokenizer: jest.fn(),
            getTiktokenTokenizer: jest.fn(),
            getWebTokenizer: jest.fn(),
            sentencepieceTokenizers: [],
            webTokenizers: [],
            TEXT_COMPLETION_MODELS: [],
        }));

        const { setConfigFilePath } = await import('../src/util.js');
        setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

        if (typeof globalThis.TextDecoder === 'undefined') {
            globalThis.TextDecoder = TextDecoder;
            globalThis.TextEncoder = TextEncoder;
        }

        const { router } = await import('../src/endpoints/backends/chat-completions.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: { root: '.' } };
            next();
        });
        app.use('/', router);

        const server = http.createServer(app);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        const postJson = (body) => new Promise((resolve, reject) => {
            const payload = JSON.stringify(body);
            const req = http.request({
                hostname: '127.0.0.1',
                port,
                path: '/generate',
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
            }, (res) => {
                let raw = '';
                res.on('data', chunk => { raw += chunk; });
                res.on('end', () => resolve({ status: res.statusCode, raw }));
            });
            req.on('error', reject);
            req.end(payload);
        });

        try {
            await postJson({
                chat_completion_source: 'linkapi',
                model: 'grok-4.6',
                messages: [{ role: 'user', content: 'Hi' }],
                temperature: 0.8,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                stream: false,
            });

            await postJson({
                chat_completion_source: 'custom',
                custom_url: 'https://proxy.example/v1',
                model: '[SP]grok-4.6',
                messages: [{ role: 'user', content: 'Hi' }],
                temperature: 0.8,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                stream: false,
            });

            await postJson({
                chat_completion_source: 'openrouter',
                model: 'x-ai/grok-4.6',
                messages: [{ role: 'user', content: 'Hi' }],
                temperature: 0.8,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                stream: false,
            });

            await postJson({
                chat_completion_source: 'openai',
                reverse_proxy: 'https://proxy.example/v1',
                proxy_password: 'proxy-key',
                model: 'grok-4.6',
                messages: [{ role: 'user', content: 'Hi' }],
                temperature: 0.8,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                stream: false,
            });

            await postJson({
                chat_completion_source: 'openai',
                model: 'gpt-4o',
                messages: [{ role: 'user', content: 'Hi' }],
                temperature: 0.8,
                frequency_penalty: 0.2,
                presence_penalty: 0.3,
                stream: false,
            });
        } finally {
            await new Promise(resolve => server.close(resolve));
        }

        expect(forwardedPayloads).toHaveLength(5);
        for (let i = 0; i < 4; i += 1) {
            expect(forwardedPayloads[i]).not.toHaveProperty('frequency_penalty');
            expect(forwardedPayloads[i]).not.toHaveProperty('presence_penalty');
        }
        expect(forwardedPayloads[4].frequency_penalty).toBe(0.2);
        expect(forwardedPayloads[4].presence_penalty).toBe(0.3);
    });
});

describe('Kimi K3 model capabilities', () => {
    beforeEach(() => {
        Object.assign(openai.oai_settings, structuredClone(initialDefaults));
        document.body.innerHTML = '';
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    test('recognizes native and provider-prefixed K3 model IDs', () => {
        for (const model of ['kimi-k3', 'KIMI-K3', 'moonshotai/kimi-k3', 'models:moonshotai/kimi-k3']) {
            expect(isKimiK3Model(model)).toBe(true);
        }
    });

    test('rejects unrelated model IDs', () => {
        for (const model of ['kimi-k2.5', 'moonshotai/kimi-k2', 'not-kimi-k3', '', undefined]) {
            expect(isKimiK3Model(model)).toBe(false);
        }
    });

    test('removes parameters fixed by the Kimi K3 API', () => {
        const payload = {
            model: 'moonshotai/Kimi-K3',
            temperature: 1,
            top_p: 0.95,
            frequency_penalty: 0,
            presence_penalty: 0,
            n: 3,
            max_tokens: 4096,
            reasoning_effort: 'max',
            thinking: { type: 'enabled' },
        };

        applyKimiK3ModelParameterConstraints(payload);

        expect(payload).toEqual({
            model: 'moonshotai/Kimi-K3',
            max_tokens: 4096,
            reasoning_effort: 'max',
        });
    });

    test('leaves non-K3 payloads unchanged', () => {
        const payload = {
            model: 'kimi-k2.5',
            temperature: 0.7,
            n: 2,
        };

        applyKimiK3ModelParameterConstraints(payload);

        expect(payload).toEqual({
            model: 'kimi-k2.5',
            temperature: 0.7,
            n: 2,
        });
    });

    test('applies K3 constraints and disables multi-swipe while building Custom, Moonshot, NanoGPT and OpenRouter generation parameters', async () => {
        for (const source of [
            openai.chat_completion_sources.CUSTOM,
            openai.chat_completion_sources.MOONSHOT,
            openai.chat_completion_sources.NANOGPT,
            openai.chat_completion_sources.OPENROUTER,
        ]) {
            const { generate_data, canMultiSwipe } = await openai.createGenerationParameters(
                { ...openai.oai_settings, chat_completion_source: source, n: 3, temp_openai: 0.9, top_p_openai: 0.8 },
                'moonshotai/kimi-k3',
                'normal',
                [],
            );
            expect(canMultiSwipe).toBe(false);
            expect(generate_data).not.toHaveProperty('temperature');
            expect(generate_data).not.toHaveProperty('top_p');
            expect(generate_data).not.toHaveProperty('n');
        }
    });

    test('exposes a dedicated Partial Prefill control only for K3 models', async () => {
        expect(indexSource).toMatch(/<div class="range-block" data-source="custom,moonshot,nanogpt,openrouter">[\s\S]*?id="openai_kimi_partial_prefill"/);
        expect(indexSource).toContain('for="openai_kimi_partial_prefill" class="range-block-title justifyLeft"');

        document.body.innerHTML = `
            <select id="chat_completion_source">
                <option value="moonshot">Moonshot</option>
                <option value="openai">OpenAI</option>
            </select>
            <select id="model_moonshot_select">
                <option value="kimi-k3">kimi-k3</option>
                <option value="kimi-k2.5">kimi-k2.5</option>
            </select>
            <div class="range-block" id="k3_block" data-source="custom,moonshot,nanogpt,openrouter">
                <input id="openai_kimi_partial_prefill" type="text" />
            </div>
        `;
        openai.model_list.splice(0, openai.model_list.length, { id: 'kimi-k3' }, { id: 'kimi-k2.5' });
        openai.initOpenAI();

        openai.oai_settings.chat_completion_source = openai.chat_completion_sources.MOONSHOT;
        $('#model_moonshot_select').val('kimi-k3').trigger('change');
        expect(document.getElementById('k3_block').style.display).not.toBe('none');

        $('#model_moonshot_select').val('kimi-k2.5').trigger('change');
        expect(document.getElementById('k3_block').style.display).toBe('none');

        document.body.innerHTML = '';
        await Promise.resolve();

        expect(indexSource.match(/class="start-reply-with-input [^"]*"/g)).toHaveLength(1);
        expect(indexSource).toContain('id="start_reply_with"');
    });
});
