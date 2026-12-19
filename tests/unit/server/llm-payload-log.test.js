import util from 'node:util';
import { describe, expect, test } from '@jest/globals';

import { summarizeLlmPayloadForLog } from '../../../src/llm-payload-log.js';

function inspectSummary(payload, options) {
    const result = summarizeLlmPayloadForLog(payload, options);
    return typeof result === 'string' ? util.stripVTControlCharacters(result) : result;
}

describe('summarizeLlmPayloadForLog', () => {
    test('returns payload verbatim when includeText is true', () => {
        const payload = { model: 'test-model', prompt: 'full secret prompt text' };
        expect(summarizeLlmPayloadForLog(payload, { includeText: true })).toBe(payload);
    });

    test('handles null, undefined, primitives, strings, and bare arrays', () => {
        expect(summarizeLlmPayloadForLog(null)).toBeNull();
        expect(summarizeLlmPayloadForLog(undefined)).toBeUndefined();
        expect(summarizeLlmPayloadForLog(42)).toBe(42);
        expect(summarizeLlmPayloadForLog(false)).toBe(false);
        expect(summarizeLlmPayloadForLog('hello world')).toEqual({ chars: 11 });

        expect(summarizeLlmPayloadForLog([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'there' },
        ])).toEqual({
            count: 2,
            roles: { user: 1, assistant: 1 },
            contentItems: 2,
            textChars: 7,
            partTypes: { text: 2 },
            previews: [
                { role: 'user', type: 'text', preview: 'hi' },
                { role: 'assistant', type: 'text', preview: 'there' },
            ],
        });
    });

    test('summarizes OpenAI-style chat requests and responses while redacting long text', () => {
        const secretTail = 'SECRET_PROMPT_TAIL_SHOULD_NOT_APPEAR';
        const longText = `${'a'.repeat(220)} ${secretTail}`;
        const summary = inspectSummary({
            model: 'gpt-test',
            stream: true,
            temperature: 0.7,
            max_tokens: 512,
            prompt: longText,
            instructions: longText,
            stop: ['END', 'STOP'],
            tools: [{ type: 'function', function: { name: 'lookup' } }],
            response_format: { type: 'json_schema', json_schema: { name: 'out' } },
            messages: [
                { role: 'system', name: 'narrator', content: 'Stay in character.' },
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: longText },
                        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
                    ],
                },
                { role: 'assistant', content: 'Calling tool', tool_calls: [{ id: 'c1' }, { id: 'c2' }] },
                { role: 'tool', tool_call_id: 'c1', content: 'tool result' },
                { role: 'user', content: 'fifth preview should be capped' },
            ],
            choices: [
                { finish_reason: 'stop', message: { role: 'assistant', content: 'Final answer' } },
                { finish_reason: 'length', text: 'Legacy completion text' },
                { delta: { role: 'assistant', content: 'stream chunk' } },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 25, longNote: 'x'.repeat(200) },
            customFlag: true,
        });

        expect(summary).toContain('model: \'gpt-test\'');
        expect(summary).toContain('stream: true');
        expect(summary).toContain('temperature: 0.7');
        expect(summary).toContain(`prompt: { chars: ${longText.length} }`);
        expect(summary).toContain(`instructions: { chars: ${longText.length} }`);
        expect(summary).toContain('stop: { count: 2, chars: 7 }');
        expect(summary).toContain('tools: { count: 1 }');
        expect(summary).toContain('namedMessages: 1');
        expect(summary).toContain('toolCalls: 2');
        expect(summary).toContain('toolResponses: 1');
        expect(summary).toContain('image_url: 2');
        expect(summary).toContain('finishReasons: { stop: 1, length: 1, unknown: 1 }');
        expect(summary).toContain('longNote: { chars: 200 }');
        expect(summary).toContain('otherKeys: [ \'customFlag\' ]');
        expect(summary).toContain('…');
        expect(summary).not.toContain(secretTail);
        expect(summary).not.toContain('fifth preview should be capped');
    });

    test('summarizes Gemini-style contents, candidates, system instructions, and multimodal parts', () => {
        const summary = inspectSummary({
            model: 'gemini-test',
            systemInstruction: { parts: [{ text: 'System rules' }] },
            system_instruction: { parts: [{ text: 'Alt system rules' }] },
            contents: [
                {
                    role: 'user',
                    parts: [
                        { text: 'Look at this\n\n   image' },
                        { inlineData: { mimeType: 'image/png', data: 'BASE64_BLOB' } },
                        { thought: true, thoughtSignature: 'sig', text: 'internal reasoning' },
                        { functionCall: { name: 'search', args: {} } },
                        { functionResponse: { name: 'search', response: {} } },
                    ],
                },
            ],
            candidates: [
                { finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Candidate text' }] } },
                { finishReason: 'MAX_TOKENS', output: 'Direct string candidate' },
            ],
            responseContent: { role: 'model', parts: [{ text: 'Response content text' }] },
            safetySettings: [{ category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' }],
            generationConfig: { temperature: 0.5, candidateCount: 1, stopSequences: ['###'], thinkingConfig: { budget: 1024 } },
            usage_metadata: { promptTokenCount: 40, candidatesTokenCount: 10 },
        });

        expect(summary).toContain('inlineData: 1');
        expect(summary).toContain('thought: 1');
        expect(summary).toContain('functionCall: 1');
        expect(summary).toContain('functionResponse: 1');
        expect(summary).toContain('Look at this image');
        expect(summary).toContain('safetySettings: { count: 1 }');
        expect(summary).toContain('stopSequences: { count: 1 }');
        expect(summary).toContain('thinkingConfig: { keys: [ \'budget\' ] }');
        expect(summary).toContain('Candidate text');
        expect(summary).toContain('Response content text');
        expect(summary).not.toContain('BASE64_BLOB');
    });

    test('summarizes Anthropic and Responses API content arrays and reasoning objects', () => {
        const summary = inspectSummary({
            model: 'claude-test',
            input: [{ role: 'user', content: [{ type: 'input_text', input_text: 'Prompt input' }] }],
            content: [
                'raw string part',
                { type: 'output_text', output_text: 'Reply output' },
                { type: 'text', content: 'Nested content text' },
                { type: 'video_url', video_url: { url: 'https://example.test/v.mp4' } },
                { type: 'audio_url', audio_url: { url: 'https://example.test/a.mp3' } },
                { tool_calls: [{ id: 't1' }] },
            ],
            reasoning: { effort: 'high' },
            output_config: { format: 'text' },
        });

        expect(summary).toContain('Prompt input');
        expect(summary).toContain('raw string part');
        expect(summary).toContain('Reply output');
        expect(summary).toContain('video_url: 2');
        expect(summary).toContain('audio_url: 2');
        expect(summary).toContain('tool_calls: 1');
        expect(summary).toContain('reasoning: { effort: \'high\' }');
        expect(summary).toContain('output_config: { format: \'text\' }');
    });
});
