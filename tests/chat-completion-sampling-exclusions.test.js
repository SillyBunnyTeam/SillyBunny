/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    POLICY_SCHEMA_VERSION,
    createSamplingTargetKey,
} from '../public/scripts/sampling-parameter-policy.js';
import { importOpenAiModule } from './util/openai-harness.js';

const jquerySource = fs.readFileSync(fileURLToPath(new URL('../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8');

(0, eval)(jquerySource);
$.fn.select2 = function () { return this; };
$.fn.sortable = function () { return this; };

const { openai, mocks } = await importOpenAiModule();
const { getCustomStoppingStrings } = await import('../public/scripts/power-user.js');
const initialDefaults = structuredClone(openai.oai_settings);
const sources = openai.chat_completion_sources;

/**
 * Builds the request body that the browser sends for a source and model.
 * @param {string} source Chat Completion source
 * @param {string} model Model id
 * @param {Record<string, any>} [overrides] Settings overrides
 * @returns {Promise<Record<string, any>>} The generate_data object
 */
async function buildRequest(source, model, overrides = {}) {
    const { generate_data } = await openai.createGenerationParameters(
        {
            ...openai.oai_settings,
            chat_completion_source: source,
            temp_openai: 0.7,
            top_p_openai: 0.9,
            top_k_openai: 40,
            freq_pen_openai: 0.2,
            pres_pen_openai: 0.3,
            openai_max_tokens: 256,
            reasoning_effort: 'low',
            ...overrides,
        },
        model,
        'normal',
        [{ role: 'user', content: 'Hello' }],
    );
    return generate_data;
}

/**
 * Stores Send for parameters on the target that a request to this source and model uses.
 * @param {string} source Chat Completion source
 * @param {string} model Model id
 * @param {string[]} parameters Canonical parameter ids
 * @param {string} [customProfileId] Saved endpoint profile id
 */
function sendParameters(source, model, parameters, customProfileId) {
    const targetKey = createSamplingTargetKey({ source, model, customProfileId });
    openai.oai_settings.model_sampling_policies = {
        version: POLICY_SCHEMA_VERSION,
        targets: {
            [targetKey]: { parameters: Object.fromEntries(parameters.map(id => [id, 'include'])) },
        },
    };
}

describe('Chat Completion request assembly', () => {
    beforeEach(async () => {
        Object.assign(openai.oai_settings, structuredClone(initialDefaults));
        getCustomStoppingStrings.mockReturnValue([]);
        mocks.powerUser.request_token_probabilities = false;
        await openai.loadCustomEndpointPresets({
            custom_endpoint_presets: [],
            selected_custom_endpoint_preset: null,
        });
        document.body.innerHTML = '';
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    describe('token limit key', () => {
        test.each([
            sources.AIMLAPI,
            sources.ELECTRONHUB,
            sources.CHUTES,
            sources.CUSTOM,
            sources.NANOGPT,
            sources.LINKAPI,
            sources.POLLINATIONS,
            sources.FIREWORKS,
            sources.KOBOLDCPP,
        ])('%s keeps max_tokens for gpt-5, o3 and gpt-6 models', async (source) => {
            for (const model of ['gpt-5', 'gpt-5.2', 'o3', 'gpt-6-astra']) {
                const data = await buildRequest(source, model);
                expect(data.max_tokens).toBe(256);
                expect(data).not.toHaveProperty('max_completion_tokens');
            }
        });

        test.each([sources.OPENAI, sources.OPENAI_RESPONSES, sources.AZURE_OPENAI, sources.OPENROUTER])(
            '%s moves the limit to max_completion_tokens for o-series, gpt-5 and gpt-6 models',
            async (source) => {
                const prefix = source === sources.OPENROUTER ? 'openai/' : '';
                for (const model of ['o3', 'gpt-5', 'gpt-6-astra']) {
                    const data = await buildRequest(source, `${prefix}${model}`);
                    expect(data.max_completion_tokens).toBe(256);
                    expect(data).not.toHaveProperty('max_tokens');
                }
            },
        );
    });

    describe('upstream model blocks keep their source scope', () => {
        test('o-series, gpt-5 and gpt-6 lose their rejected parameters only on OpenAI-like sources', async () => {
            const o3 = await buildRequest(sources.OPENAI, 'o3');
            for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']) {
                expect(o3).not.toHaveProperty(key);
            }

            const gpt5 = await buildRequest(sources.AZURE_OPENAI, 'gpt-5');
            for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']) {
                expect(gpt5).not.toHaveProperty(key);
            }

            const gpt6 = await buildRequest(sources.OPENROUTER, 'openai/gpt-6-astra');
            expect(gpt6).not.toHaveProperty('temperature');
            expect(gpt6).not.toHaveProperty('top_p');
        });

        test('stop strings, logit_bias and logprobs stay for gpt-5 and o3 named models on Custom', async () => {
            getCustomStoppingStrings.mockReturnValue(['STOP']);
            mocks.powerUser.request_token_probabilities = true;
            const bias = { 42: -100 };
            const originalFetch = globalThis.fetch;
            globalThis.fetch = jest.fn(async () => ({ json: async () => bias }));

            try {
                for (const model of ['gpt-5', 'o3']) {
                    const data = await buildRequest(sources.CUSTOM, model, {
                        bias_preset_selected: 'test',
                        bias_presets: { test: [{ text: 'x', value: -100 }] },
                    });
                    expect(data.stop).toEqual(['STOP']);
                    expect(data.logit_bias).toEqual(bias);
                    expect(data.logprobs).toBe(5);
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        });

        test('stop strings stay for a gpt-5 named model on NanoGPT', async () => {
            getCustomStoppingStrings.mockReturnValue(['STOP']);

            const data = await buildRequest(sources.NANOGPT, 'gpt-5');

            expect(data.stop).toEqual(['STOP']);
        });

        test('a gpt-5 named model on Custom and KoboldCpp keeps its samplers and penalties', async () => {
            const custom = await buildRequest(sources.CUSTOM, 'gpt-5');
            expect(custom).toMatchObject({ temperature: 0.7, top_p: 0.9, frequency_penalty: 0.2, presence_penalty: 0.3 });

            // KoboldCpp has its own frequency_penalty removal, so only the other three stay.
            const koboldCpp = await buildRequest(sources.KOBOLDCPP, 'gpt-5');
            expect(koboldCpp).toMatchObject({ temperature: 0.7, top_p: 0.9, presence_penalty: 0.3 });
        });

        test('Z.AI drops penalties and Moonshot drops the Kimi K2.5 samplers', async () => {
            const zai = await buildRequest(sources.ZAI, 'glm-4.5');
            expect(zai).not.toHaveProperty('presence_penalty');
            expect(zai).not.toHaveProperty('frequency_penalty');

            const moonshot = await buildRequest(sources.MOONSHOT, 'kimi-k2.5');
            for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']) {
                expect(moonshot).not.toHaveProperty(key);
            }

            const custom = await buildRequest(sources.CUSTOM, 'kimi-k2.5');
            expect(custom.temperature).toBe(0.7);
        });
    });

    describe('Claude models on proxies', () => {
        test.each([
            [sources.OPENROUTER, 'anthropic/claude-opus-4.7'],
            [sources.OPENROUTER, '~anthropic/claude-opus-4-8'],
            [sources.CUSTOM, 'claude-opus-4-7'],
            [sources.LINKAPI, '[SP]claude-opus-4-8'],
        ])('%s model %s loses its samplers and keeps its reasoning effort', async (source, model) => {
            const data = await buildRequest(source, model, { reasoning_effort: 'high', custom_reasoning_param_name: 'reasoning_effort' });

            for (const key of ['temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty']) {
                expect(data).not.toHaveProperty(key);
            }
            expect(data.reasoning_effort).toBe('high');
        });

        test('Claude 5 models lose samplers and reasoning on proxies, and keep reasoning on LinkAPI', async () => {
            const openRouter = await buildRequest(sources.OPENROUTER, 'anthropic/claude-sonnet-5', { reasoning_effort: 'high' });
            expect(openRouter).not.toHaveProperty('temperature');
            expect(openRouter).not.toHaveProperty('reasoning_effort');

            const linkApi = await buildRequest(sources.LINKAPI, '[SP]claude-sonnet-5', { reasoning_effort: 'high' });
            expect(linkApi).not.toHaveProperty('temperature');
            expect(linkApi.reasoning_effort).toBe('high');
        });

        test('Sonnet 4.5 and Haiku 4.5 keep one sampler on routes that the server does not handle', async () => {
            for (const [source, model] of [
                [sources.OPENROUTER, 'anthropic/claude-sonnet-4.5'],
                [sources.OPENROUTER, 'anthropic/claude-haiku-4-5'],
                [sources.CUSTOM, 'claude-sonnet-4-5-20250929'],
                [sources.LINKAPI, '[SP]claude-sonnet-4-5'],
            ]) {
                const nearDefault = await buildRequest(source, model, { top_p_openai: 1 });
                expect(nearDefault).toHaveProperty('temperature', 0.7);
                expect(nearDefault).not.toHaveProperty('top_p');

                const topPSet = await buildRequest(source, model, { top_p_openai: 0.9 });
                expect(topPSet).not.toHaveProperty('temperature');
                expect(topPSet).toHaveProperty('top_p', 0.9);
            }
        });

        test('Sonnet 4.5 stays untouched on the Claude handler routes and for other Claude models', async () => {
            const native = await buildRequest(sources.CLAUDE, 'claude-sonnet-4-5');
            expect(native).toMatchObject({ temperature: 0.7, top_p: 0.9 });

            const linkApiAnthropic = await buildRequest(sources.LINKAPI, 'claude-sonnet-4-5');
            expect(linkApiAnthropic).toMatchObject({ temperature: 0.7, top_p: 0.9 });

            for (const model of ['anthropic/claude-opus-4.5', 'anthropic/claude-sonnet-4.6', 'anthropic/claude-3.5-sonnet']) {
                const data = await buildRequest(sources.OPENROUTER, model);
                expect(data).toMatchObject({ temperature: 0.7, top_p: 0.9 });
            }
        });

        test('proxies keep the penalties of Claude and Gemini models that accept them', async () => {
            for (const model of ['anthropic/claude-sonnet-4.6', 'google/gemini-2.5-flash']) {
                const data = await buildRequest(sources.OPENROUTER, model);
                expect(data).toMatchObject({ frequency_penalty: 0.2, presence_penalty: 0.3 });
            }
        });
    });

    describe('Send wins over a built-in rule', () => {
        test('Grok penalties return with Send on a source that is not xAI', async () => {
            const without = await buildRequest(sources.OPENROUTER, 'x-ai/grok-4');
            expect(without).not.toHaveProperty('presence_penalty');
            expect(without).not.toHaveProperty('frequency_penalty');

            sendParameters(sources.OPENROUTER, 'x-ai/grok-4', ['presence_penalty', 'frequency_penalty']);
            const withSend = await buildRequest(sources.OPENROUTER, 'x-ai/grok-4');
            expect(withSend).toMatchObject({ presence_penalty: 0.3, frequency_penalty: 0.2 });
        });

        test('o-series temperature returns with Send', async () => {
            sendParameters(sources.OPENAI, 'o3', ['temperature']);

            const data = await buildRequest(sources.OPENAI, 'o3');

            expect(data.temperature).toBe(0.7);
            expect(data).not.toHaveProperty('top_p');
        });

        test('Claude Fable and Opus 4.7 temperature return with Send on proxies', async () => {
            for (const [source, model] of [
                [sources.OPENROUTER, 'anthropic/claude-fable-5'],
                [sources.CUSTOM, 'claude-opus-4-7'],
            ]) {
                sendParameters(source, model, ['temperature']);

                const data = await buildRequest(source, model);

                expect(data.temperature).toBe(0.7);
                expect(data).not.toHaveProperty('top_p');
            }
        });

        test('Sonnet 4.5 on OpenRouter sends both samplers when the user sends both', async () => {
            sendParameters(sources.OPENROUTER, 'anthropic/claude-sonnet-4.5', ['temperature', 'top_p']);

            const data = await buildRequest(sources.OPENROUTER, 'anthropic/claude-sonnet-4.5');

            expect(data).toMatchObject({ temperature: 0.7, top_p: 0.9 });
        });

        test('Send works for Custom without a saved profile', async () => {
            sendParameters(sources.CUSTOM, 'o3', ['temperature']);
            expect(Object.keys(openai.oai_settings.model_sampling_policies.targets)).toEqual(['custom:__unsaved__:o3']);

            const data = await buildRequest(sources.CUSTOM, 'o3', { temp_openai: 0.4 });

            expect(data.temperature).toBe(0.4);
        });
    });

    describe('legacy exclusion lists', () => {
        test('custom_exclude_body changes only requests to Custom', async () => {
            const settings = { custom_exclude_body: '- temperature\n- top_p', koboldcpp_exclude_body: '- presence_penalty' };

            const openAi = await buildRequest(sources.OPENAI, 'gpt-4o', settings);
            expect(openAi).toMatchObject({ temperature: 0.7, top_p: 0.9, presence_penalty: 0.3 });

            const custom = await buildRequest(sources.CUSTOM, 'gpt-4o', settings);
            expect(custom).not.toHaveProperty('temperature');
            expect(custom).not.toHaveProperty('top_p');
            expect(custom.presence_penalty).toBe(0.3);

            const koboldCpp = await buildRequest(sources.KOBOLDCPP, 'gpt-4o', settings);
            expect(koboldCpp).toMatchObject({ temperature: 0.7, top_p: 0.9 });
            expect(koboldCpp).not.toHaveProperty('presence_penalty');
        });

        test('the Sampling UI decision shows the exclusions that the request applies', () => {
            Object.assign(openai.oai_settings, {
                custom_exclude_body: '- temperature',
                koboldcpp_exclude_body: '- top_p',
                custom_model: 'my-model',
            });

            openai.oai_settings.chat_completion_source = sources.CUSTOM;
            expect(openai.getSamplingParameterViewModel('temperature')).toMatchObject({ action: 'omit', reason: 'legacy-exclusion' });
            expect(openai.getSamplingParameterViewModel('top_p')).toMatchObject({ action: 'inherit', reason: 'provider-default' });

            openai.oai_settings.chat_completion_source = sources.KOBOLDCPP;
            expect(openai.getSamplingParameterViewModel('top_p')).toMatchObject({ action: 'omit', reason: 'legacy-exclusion' });
            expect(openai.getSamplingParameterViewModel('temperature')).toMatchObject({ action: 'inherit' });

            openai.oai_settings.chat_completion_source = sources.OPENAI;
            expect(openai.getSamplingParameterViewModel('temperature')).toMatchObject({ action: 'inherit' });
        });
    });

    describe('Custom without a saved profile', () => {
        test('the Sampling UI can store Send and Omit', () => {
            Object.assign(openai.oai_settings, { chat_completion_source: sources.CUSTOM, custom_model: 'my-model' });

            const view = openai.getSamplingParameterViewModel('temperature');
            expect(view.targetKey).toBe('custom:__unsaved__:my-model');

            expect(openai.setSamplingParameterTransmissionState('temperature', 'omit')).toBe(true);
            expect(openai.getSamplingParameterTransmissionState('temperature')).toBe('omit');
            expect(openai.getSamplingParameterViewModel('temperature')).toMatchObject({ action: 'omit', reason: 'explicit-omit' });
        });
    });

    describe('reasoning effort', () => {
        test.each([
            [sources.OPENAI, 'gpt-5.2'],
            [sources.AZURE_OPENAI, 'gpt-5.2'],
            [sources.CUSTOM, 'gpt-5.2'],
            [sources.OPENROUTER, 'openai/gpt-5.2'],
        ])('%s model %s keeps temperature and top_p only when reasoning effort is none or unset', async (source, model) => {
            for (const effort of ['none', 'auto']) {
                const data = await buildRequest(source, model, { reasoning_effort: effort });
                expect(data).toMatchObject({ temperature: 0.7, top_p: 0.9 });
            }

            if (source === sources.CUSTOM) {
                return;
            }
            for (const effort of ['min', 'low', 'high', 'max']) {
                const data = await buildRequest(source, model, { reasoning_effort: effort });
                expect(data).not.toHaveProperty('temperature');
                expect(data).not.toHaveProperty('top_p');
            }
        });

        test('gpt-5-chat-latest keeps its samplers at every effort', async () => {
            const data = await buildRequest(sources.OPENAI, 'gpt-5-chat-latest', { reasoning_effort: 'high' });

            expect(data).toMatchObject({ temperature: 0.7, top_p: 0.9 });
        });

        test('OpenRouter sends none for the OpenAI models that accept it, and keeps GPT-6 sampling at None', async () => {
            for (const model of ['openai/gpt-5.1', 'openai/gpt-5.6', 'openai/gpt-6-sol', 'openai/gpt-6-luna', 'openai/gpt-6.1-terra']) {
                const data = await buildRequest(sources.OPENROUTER, model, { reasoning_effort: 'none' });
                expect(data.reasoning_effort).toBe('none');
            }

            const terra = await buildRequest(sources.OPENROUTER, 'openai/gpt-6.1-terra', { reasoning_effort: 'none' });
            expect(terra).toMatchObject({ temperature: 0.7, top_p: 0.9 });

            for (const model of ['openai/gpt-5', 'openai/gpt-6-astra', 'openai/gpt-6.1-sol', 'anthropic/claude-sonnet-4.6']) {
                const data = await buildRequest(sources.OPENROUTER, model, { reasoning_effort: 'none' });
                expect(data.reasoning_effort).toBeUndefined();
            }
        });

        test('auto reaches the request for sources whose server gives it a meaning', async () => {
            for (const [source, model] of [
                [sources.CLAUDE, 'claude-fable-5'],
                [sources.MAKERSUITE, 'gemini-2.5-flash'],
                [sources.OPENAI, 'gpt-5'],
            ]) {
                const data = await buildRequest(source, model, { reasoning_effort: 'auto' });
                expect(data.reasoning_effort).toBe('auto');
            }
        });
    });
});
