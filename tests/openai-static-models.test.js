import { expect, test } from '@jest/globals';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { CHAT_COMPLETION_SOURCES } from '../src/constants.js';

const gpt56Models = ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'];
const gpt6Models = ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'];
const currentGemmaModels = ['gemma-4-31b-it', 'gemma-4-26b-a4b-it'];
const currentClaudeModels = ['claude-opus-5', 'claude-sonnet-5'];
const currentGoogleStudioModels = ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite-image', 'gemini-nano-banana-2.1'];
const currentVertexModels = ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite-image', 'gemini-nano-banana-2.1'];
const retiredMainModels = [
    'chatgpt-4o-latest',
    'gpt-4.5-preview',
    'gpt-4.5-preview-2025-02-27',
    'o1-preview',
    'o1-preview-2024-09-12',
    'o1-mini',
    'o1-mini-2024-09-12',
    'gpt-4-turbo-preview',
    'gpt-4-0125-preview',
    'gpt-4-1106-preview',
    'gpt-4-0314',
];
const retiredCaptionModels = [
    'chatgpt-4o-latest',
    'gpt-4.5-preview',
    'gpt-4.5-preview-2025-02-27',
    'gpt-4-vision-preview',
];

// Claude retired IDs removed from both pickers
const retiredClaudeModels = [
    'claude-opus-4-0',
    'claude-opus-4-20250514',
    'claude-sonnet-4-0',
    'claude-sonnet-4-20250514',
    'claude-3-7-sonnet-latest',
    'claude-3-7-sonnet-20250219',
    'claude-3-5-sonnet-latest',
    'claude-3-5-sonnet-20241022',
    'claude-3-5-sonnet-20240620',
    'claude-3-5-haiku-latest',
    'claude-3-5-haiku-20241022',
    'claude-3-opus-20240229',
    'claude-3-haiku-20240307',
];

// IDs removed from Google AI Studio (main google select / data-type="google" caption options).
// Note: some of these (e.g. gemini-3.1-flash-lite-preview, gemini-3-pro-preview) are legitimately
// retained in the Vertex sections, so tests must scope checks to the AI Studio selects only.
const retiredGoogleStudioModels = [
    'gemini-3.7-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite-preview',
    'gemini-3.1-flash-image-preview',
    'gemini-3-pro-preview',
    'gemini-3-pro-image-preview',
    'gemini-2.5-pro-preview-03-25',
    'gemini-2.5-pro-preview-05-06',
    'gemini-2.5-pro-preview-06-05',
    'gemini-2.5-flash-preview-05-20',
    'gemini-2.5-flash-preview-09-2025',
    'gemini-2.5-flash-lite-preview-06-17',
    'gemini-2.5-flash-lite-preview-09-2025',
    'gemini-2.5-flash-image-preview',
    'gemini-2.0-flash',
    'gemini-2.0-flash-001',
    'gemini-2.0-flash-lite',
    'gemini-2.0-flash-lite-001',
    'gemini-2.0-flash-lite-preview',
    'gemini-2.0-flash-lite-preview-02-05',
    'gemini-2.0-pro-exp',
    'gemini-2.0-pro-exp-02-05',
    'gemini-exp-1206',
    'gemini-2.0-flash-exp',
    'gemini-2.0-flash-thinking-exp',
    'gemini-2.0-flash-thinking-exp-01-21',
    'gemini-2.0-flash-thinking-exp-1219',
    'gemini-2.0-flash-exp-image-generation',
    'gemini-2.0-flash-preview-image-generation',
    'gemini-robotics-er-1.5-preview',
    'learnlm-2.0-flash-experimental',
    'gemma-3-27b-it',
    'gemma-3-12b-it',
    'gemma-3-4b-it',
    'gemma-3-1b-it',
];

// IDs removed from Vertex AI selects (the retired Gemini 2.0 and 2.5 models; 3.x previews are Vertex-only retained)
const retiredVertexModels = [
    'gemini-2.0-flash-exp',
    'gemini-2.0-flash-preview-image-generation',
    'gemini-2.0-flash',
    'gemini-2.0-flash-001',
    'gemini-2.0-flash-lite-001',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
];

function readSource(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

function getSelectOptionIds(source, selectId) {
    const select = source.match(new RegExp(`<select id="${selectId}"[^>]*>([\\s\\S]*?)</select>`));
    return [...select[1].matchAll(/<option[^>]*value="([^"]+)"/g)].map((match) => match[1]);
}

function getDataTypeOptionIds(source, dataType) {
    return [...source.matchAll(new RegExp(`<option[^>]*data-type="${dataType}"[^>]*value="([^"]+)"`, 'g'))].map(m => m[1]);
}

test('OpenAI pickers include GPT-5.6 and GPT-6 and omit retired native OpenAI models', () => {
    const mainPicker = getSelectOptionIds(readSource('../public/index.html'), 'model_openai_select');
    const captionPicker = getSelectOptionIds(readSource('../public/scripts/extensions/caption/settings.html'), 'caption_multimodal_model');

    expect(mainPicker).toEqual(expect.arrayContaining([...gpt56Models, ...gpt6Models]));
    expect(captionPicker).toEqual(expect.arrayContaining([...gpt56Models, ...gpt6Models]));
    expect(mainPicker).toEqual(expect.not.arrayContaining(retiredMainModels));
    expect(captionPicker).toEqual(expect.not.arrayContaining(retiredCaptionModels));
    expect(readSource('../public/index.html')).toContain('<option value="gpt-5.3-chat-latest">gpt-5.3-chat-latest (deprecated)</option>');
});

for (const model of ['gpt-6-astra', 'gpt-6-astra-2026-09-14', 'gpt-6.1-sol', 'gpt-6.1-terra']) {
    test(`${model} enables images without advertising unsupported tool calls`, () => {
        const imageSupport = readSource('../public/scripts/openai.js').match(/export function isImageInliningSupported\(\) \{[\s\S]*?\n\}/)[0].replace('export ', '');
        const toolSupport = readSource('../public/scripts/tool-calling.js').match(/static isToolCallingSupported\([\s\S]*?\n {4}\}/)[0].replace('static ', 'function ');

        for (const source of [CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, CHAT_COMPLETION_SOURCES.AZURE_OPENAI]) {
            const settings = {
                chat_completion_source: source,
                openai_model: model,
                azure_openai_model: model,
                media_inlining: true,
                function_calling: true,
                custom_prompt_post_processing: 0,
            };
            const context = {
                main_api: 'openai',
                chat_completion_sources: CHAT_COMPLETION_SOURCES,
                oai_settings: settings,
                getChatCompletionModel: () => settings.openai_model,
                custom_prompt_post_processing_types: { NONE: 0 },
                model_list: [],
            };

            expect(runInNewContext(`(${imageSupport})()`, context)).toBe(true);
            expect(runInNewContext(`(${toolSupport})()`, context)).toBe(false);
            settings.openai_model = 'gpt-5.6-sol';
            expect(runInNewContext(`(${toolSupport})()`, context)).toBe(source !== CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES);
        }
    });
}


test('GPT-6 models are listed once in the image-capable model list', () => {
    const openAiScript = readSource('../public/scripts/openai.js');
    const visionModels = openAiScript.match(/const visionSupportedModels = \[([\s\S]*?)\];/)[1];
    const occurrences = Object.fromEntries(gpt6Models.map(model => [model, visionModels.split(`'${model}'`).length - 1]));

    expect(occurrences).toEqual({ 'gpt-6.1-sol': 1, 'gpt-6.1-terra': 1, 'gpt-6-astra': 1, 'gpt-6-sol': 1, 'gpt-6-luna': 1 });
});

test('GPT-5.6 and GPT-6 support distinct max reasoning effort and 1.05-million-token context', () => {
    const constants = readSource('../src/constants.js');
    const openAiScript = readSource('../public/scripts/openai.js');

    const models = [...gpt56Models, ...gpt6Models];
    for (const model of models) {
        expect(constants).toContain(`'${model}'`);
    }
    const contextLimit = openAiScript.match(/function getMaxContextOpenAI\(value\) \{[\s\S]*?\n\}/)[0];
    const contextConstants = openAiScript.match(/^const (?:max_[a-z0-9]+|unlocked_max) = .+;$/gm).join('\n');
    const reasoningEffort = openAiScript.match(/function getReasoningEffort\([\s\S]*?\n\}/)[0];
    for (const model of models) {
        expect(runInNewContext(`${contextConstants}\n(${contextLimit})(model)`, {
            model,
            isMaxContextUnlockedForSource: () => false,
        })).toBe(1050000);
        for (const source of [CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES, CHAT_COMPLETION_SOURCES.CUSTOM]) {
            expect(runInNewContext(`(${reasoningEffort})(settings, model)`, {
                model,
                settings: { chat_completion_source: source, reasoning_effort: 'max' },
                chat_completion_sources: CHAT_COMPLETION_SOURCES,
                reasoning_effort_types: { none: 'none', min: 'min' },
            })).toBe('max');
        }
    }
});

for (const [model, expected] of [
    ['gpt-6.1-sol', 1050000],
    ['gpt-6.1-terra', 1050000],
    ['gpt-6-astra-2026-09-14', 1050000],
    ['gpt-6-sol', 1050000],
    ['gpt-6-luna', 1050000],
    ['gpt-5.4', 1000000],
    ['gpt-5-mini', 400000],
    ['gpt-4o', 128000],
    ['gpt-4-0314', 8191],
    ['gpt-3.5-turbo', 4095],
    ['unknown-model', 128000],
]) {
    test(`uses upstream context limits for ${model} while preserving the context unlock`, () => {
        const source = readSource('../public/scripts/openai.js');
        const contextLimit = source.match(/function getMaxContextOpenAI\(value\) \{[\s\S]*?\n\}/)[0];
        const contextConstants = source.match(/^const (?:max_[a-z0-9]+|unlocked_max) = .+;$/gm).join('\n');

        expect(runInNewContext(`${contextConstants}\n(${contextLimit})(model)`, {
            model,
            isMaxContextUnlockedForSource: () => false,
        })).toBe(expected);
        expect(runInNewContext(`${contextConstants}\n(${contextLimit})(model)`, {
            model,
            isMaxContextUnlockedForSource: () => true,
        })).toBe(2000000);
    });
}

test('Claude pickers include current Claude 5 models and omit all retired Claude IDs', () => {
    const mainSource = readSource('../public/index.html');
    const captionSource = readSource('../public/scripts/extensions/caption/settings.html');
    const openAiScript = readSource('../public/scripts/openai.js');
    const mainPicker = getSelectOptionIds(mainSource, 'model_claude_select');
    const captionPicker = getDataTypeOptionIds(captionSource, 'anthropic');
    const claudeContextConfig = openAiScript.match(/if \(oai_settings\.chat_completion_source == chat_completion_sources\.CLAUDE\) \{\s+if \(maxContextUnlocked\) \{([\s\S]*?)oai_settings\.openai_max_context/)[1];
    const visionModels = openAiScript.match(/const visionSupportedModels = \[([\s\S]*?)\];/)[1];

    expect(mainPicker).toEqual(expect.arrayContaining(currentClaudeModels));
    expect(mainPicker).toContain('claude-fable-5-2');
    expect(mainPicker).toContain('claude-fable-5-1');
    expect(mainPicker).toContain('claude-opus-5-5');
    expect(mainPicker).toContain('claude-sonnet-5-5');
    expect(mainPicker).toContain('claude-haiku-5-5');
    expect(captionPicker).toEqual(expect.arrayContaining(currentClaudeModels));
    expect(captionPicker).toContain('claude-fable-5-2');
    expect(captionPicker).toContain('claude-fable-5-1');
    expect(captionPicker).toContain('claude-opus-5-5');
    expect(captionPicker).toContain('claude-sonnet-5-5');
    expect(captionPicker).toContain('claude-haiku-5-5');
    expect(mainPicker).toEqual(expect.not.arrayContaining(retiredClaudeModels));
    expect(captionPicker).toEqual(expect.not.arrayContaining(retiredClaudeModels));
    expect(openAiScript).toContain('claude_model: \'claude-opus-5\'');
    expect(claudeContextConfig).toContain('opus-5');
    expect(claudeContextConfig).toContain('haiku-5');
    expect(claudeContextConfig).toContain('attr(\'max\', max_1mil)');
    expect(visionModels).toContain('\'claude-opus-5\'');
    expect(visionModels).toContain('\'claude-haiku-5\'');
    expect(mainSource).toContain('<option value="claude-sonnet-4-5">claude-sonnet-4-5 (deprecated)</option>');
    expect(mainSource).toContain('<option value="claude-sonnet-4-5-20250929">claude-sonnet-4-5-20250929 (deprecated)</option>');
});

test('Other provider pickers omit confirmed-retired model IDs', () => {
    const mainSource = readSource('../public/index.html');
    const mainHtml = mainSource; // full source for providers not in model_openai_select

    // AI21, Groq, MiniMax, DeepSeek, Perplexity, Cohere, Moonshot are separate selects;
    // check raw source since select IDs vary.
    expect(mainHtml).toEqual(expect.not.stringContaining('value="jamba-1.7-mini"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="jamba-1.7-large"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="deepseek-r1-distill-llama-70b"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="gemma2-9b-it"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="meta-llama/llama-4-maverick-17b-128e-instruct"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="llama-guard-3-8b"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="llama3-70b-8192"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="llama3-8b-8192"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="mistral-saba-24b"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="MiniMax-M1"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="deepseek-v4"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="deepseek-coder"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="sonar-reasoning"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="r1-1776"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="c4ai-aya-23-8b"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="c4ai-aya-23"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="c4ai-aya-expanse-8b"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="c4ai-aya-vision-8b"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="command-light"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="command-r"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="command-r-plus"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="kimi-k2-0711-preview"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="moonshot-v1-auto"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="kimi-latest"'));
    expect(mainHtml).toEqual(expect.not.stringContaining('value="kimi-thinking-preview"'));
});

test('Moonshot picker includes Kimi K3 with its one-million-token context', () => {
    const mainSource = readSource('../public/index.html');
    const openAiScript = readSource('../public/scripts/openai.js');
    const moonshotPicker = getSelectOptionIds(mainSource, 'model_moonshot_select');

    expect(moonshotPicker).toContain('kimi-k3');
    expect(openAiScript).toContain('\'kimi-k3\': max_1mil');
});

test('Google AI Studio pickers include current models and omit all retired Gemini/Gemma models', () => {
    const mainSource = readSource('../public/index.html');
    const captionSource = readSource('../public/scripts/extensions/caption/settings.html');

    // Scope to only the AI Studio selects — Vertex legitimately retains some preview IDs.
    const mainAiStudio = getSelectOptionIds(mainSource, 'model_google_select');
    const captionAiStudio = getDataTypeOptionIds(captionSource, 'google');

    expect(mainAiStudio).toEqual(expect.not.arrayContaining(retiredGoogleStudioModels));
    expect(captionAiStudio).toEqual(expect.not.arrayContaining(retiredGoogleStudioModels));
    expect(mainAiStudio).toEqual(expect.arrayContaining(currentGoogleStudioModels));
    expect(captionAiStudio).toEqual(expect.arrayContaining(currentGoogleStudioModels));
    expect(mainAiStudio).toEqual(expect.arrayContaining(currentGemmaModels));
    expect(captionAiStudio).toEqual(expect.arrayContaining(currentGemmaModels));
});

test('Vertex AI pickers include current models and omit retired Gemini 2.0 and 2.5 entries', () => {
    const mainSource = readSource('../public/index.html');
    const captionSource = readSource('../public/scripts/extensions/caption/settings.html');

    const mainVertex = getSelectOptionIds(mainSource, 'model_vertexai_select');
    const captionVertex = getDataTypeOptionIds(captionSource, 'vertexai');

    expect(mainVertex).toEqual(expect.not.arrayContaining(retiredVertexModels));
    expect(captionVertex).toEqual(expect.not.arrayContaining(retiredVertexModels));
    expect(mainVertex).toEqual(expect.arrayContaining(currentVertexModels));
    expect(captionVertex).toEqual(expect.arrayContaining(currentVertexModels));
});

test('saved AI Studio models follow the IDs that AI Studio routes to newer models', () => {
    const openAiScript = readSource('../public/scripts/openai.js');
    const migrate = openAiScript.match(/function migrateChatCompletionSettings\(settings\) \{[\s\S]*?\n\}/)[0];
    const migrateSettings = settings => runInNewContext(`(${migrate})(settings); settings`, {
        settings,
        migrateNanoGptProviderSettings: () => {},
        legacy_group_nudge_prompt: 'legacy',
        default_group_nudge_prompt: 'default',
        character_names_behavior: {},
        chat_completion_sources: CHAT_COMPLETION_SOURCES,
        custom_prompt_post_processing_types: {},
        reasoning_effort_types: {},
    });

    expect(migrateSettings({ google_model: 'gemini-3.7-flash', vertexai_model: 'gemini-3.7-flash' }))
        .toEqual({ google_model: 'gemini-3.8-flash', vertexai_model: 'gemini-3.7-flash' });
    expect(migrateSettings({ google_model: 'gemini-3.5-flash', vertexai_model: 'gemini-3.5-flash' }))
        .toEqual({ google_model: 'gemini-3.6-flash', vertexai_model: 'gemini-3.5-flash' });
});

for (const [model, expected] of [
    ['gemini-4-argon', 1000000],
    ['gemini-3.8-flash', 1000000],
    ['gemini-3.1-flash-lite-image', 65535],
    ['gemini-nano-banana-2.1', 128000],
]) {
    test(`sets the Google context limit for ${model}`, () => {
        const openAiScript = readSource('../public/scripts/openai.js');
        const contextBranches = openAiScript.match(/chat_completion_sources\.VERTEXAI\]\.includes\(oai_settings\.chat_completion_source\)\) \{\n\s+(if \(maxContextUnlocked\) \{[\s\S]*?\n {8}\}\n)/)[1];
        const contextConstants = openAiScript.match(/^const (?:max_[a-z0-9]+|unlocked_max) = .+;$/gm).join('\n');
        let maxContext;
        runInNewContext(`${contextConstants}\n${contextBranches}`, {
            value: model,
            maxContextUnlocked: false,
            $: () => ({ attr: (_name, limit) => { maxContext = limit; } }),
        });

        expect(maxContext).toBe(expected);
    });
}

test('Gemini 4 and Nano Banana accept inline media', () => {
    const openAiScript = readSource('../public/scripts/openai.js');
    const visionModels = openAiScript.match(/const visionSupportedModels = \[([\s\S]*?)\];/)[1];
    const videoModels = openAiScript.match(/const videoSupportedModels = \[([\s\S]*?)\];/)[1];
    const audioModels = openAiScript.match(/const audioSupportedModels = \[([\s\S]*?)\];/)[1];

    for (const model of ['gemini-4', 'gemini-nano-banana']) {
        expect(visionModels).toContain(`'${model}'`);
        expect(videoModels).toContain(`'${model}'`);
    }
    expect(audioModels).toContain('\'gemini-4\'');
});

test('new provider models are the defaults where requested', () => {
    const openAiScript = readSource('../public/scripts/openai.js');
    const defaultPreset = JSON.parse(readSource('../default/content/presets/openai/Default.json'));

    expect(openAiScript).toContain('openai_model: \'gpt-6-sol\'');
    expect(openAiScript).toContain('google_model: \'gemini-3.8-flash\'');
    expect(openAiScript).toContain('vertexai_model: \'gemini-3.8-flash\'');
    expect(openAiScript).toContain('minimax_model: \'MiniMax-M3\'');
    expect(openAiScript).toContain('zai_model: \'glm-5.3\'');
    expect(defaultPreset).toMatchObject({
        google_model: 'gemini-3.8-flash',
        vertexai_model: 'gemini-3.8-flash',
        minimax_model: 'MiniMax-M3',
    });
});

test('Z.AI includes GLM-5.3-Flash with multimodal and one-million-token support', () => {
    const mainSource = readSource('../public/index.html');
    const captionSource = readSource('../public/scripts/extensions/caption/settings.html');
    const openAiScript = readSource('../public/scripts/openai.js');
    const visionModels = openAiScript.match(/const visionSupportedModels = \[([\s\S]*?)\];/)[1];
    const videoModels = openAiScript.match(/const videoSupportedModels = \[([\s\S]*?)\];/)[1];

    expect(getSelectOptionIds(mainSource, 'model_zai_select')).toContain('glm-5.3-flash');
    expect(getDataTypeOptionIds(captionSource, 'zai')).toContain('glm-5.3-flash');
    expect(openAiScript).toContain('\'glm-5.3-flash\': max_1mil');
    expect(visionModels).toContain('\'glm-5.3-flash\'');
    expect(videoModels).toContain('\'glm-5.3-flash\'');
});

test('MiniMax includes M3 with multimodal and one-million-token support', () => {
    const mainSource = readSource('../public/index.html');
    const openAiScript = readSource('../public/scripts/openai.js');

    expect(getSelectOptionIds(mainSource, 'model_minimax_select')).toContain('MiniMax-M3');
    expect(openAiScript).toContain('oai_settings.minimax_model === \'MiniMax-M3\' ? max_1mil');
    expect(openAiScript).toContain('case chat_completion_sources.MINIMAX:\n            return oai_settings.minimax_model === \'MiniMax-M3\';');
});

test('Caption picker omits retired Cohere and Groq vision models', () => {
    const captionSource = readSource('../public/scripts/extensions/caption/settings.html');

    expect(captionSource).toEqual(expect.not.stringContaining('value="c4ai-aya-vision-8b"'));
    expect(captionSource).toEqual(expect.not.stringContaining('value="meta-llama/llama-4-maverick-17b-128e-instruct"'));
});
