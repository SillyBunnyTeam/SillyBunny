/* global globalThis */
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const powerUser = {
    smooth_streaming: true,
    smooth_streaming_speed: 50,
    smooth_streaming_no_think: false,
    ios_webkit_disable_smooth_streaming: false,
    android_disable_smooth_streaming: false,
};

const delayCalls = [];
const delayMock = jest.fn(async (ms) => {
    delayCalls.push(ms);
});

const resolvePublic = (relativePath) => fileURLToPath(new URL(`../public/${relativePath}`, import.meta.url));

await jest.unstable_mockModule(resolvePublic('scripts/power-user.js'), () => ({
    power_user: powerUser,
}));
await jest.unstable_mockModule(resolvePublic('scripts/mobile-streaming.js'), () => ({
    isSmoothStreamingEffectivelyEnabled: ({ smoothStreaming }) => Boolean(smoothStreaming),
}));
await jest.unstable_mockModule(resolvePublic('scripts/utils.js'), () => ({
    delay: delayMock,
}));

const {
    default: EventSourceStream,
    SmoothEventSourceStream,
    StreamPacer,
    getEventSourceStream,
} = await import('../public/scripts/sse-stream.js');

const encoder = new TextEncoder();
let originalDocument;

beforeAll(() => {
    originalDocument = globalThis.document;
    globalThis.document = { hasFocus: () => true };
});

afterAll(() => {
    if (originalDocument === undefined) {
        delete globalThis.document;
    } else {
        globalThis.document = originalDocument;
    }
});

beforeEach(() => {
    powerUser.smooth_streaming = true;
    powerUser.smooth_streaming_speed = 50;
    powerUser.smooth_streaming_no_think = false;
    delayCalls.length = 0;
    delayMock.mockClear();
});

function streamOf(chunks) {
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
            }
            controller.close();
        },
    });
}

async function drain(readable) {
    const events = [];
    const reader = readable.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return events;
        events.push({ type: value.type, data: value.data, lastEventId: value.lastEventId });
    }
}

function readEvents(...chunks) {
    return drain(streamOf(chunks).pipeThrough(new EventSourceStream()));
}

function readSmoothEvents(...chunks) {
    return drain(streamOf(chunks).pipeThrough(new SmoothEventSourceStream()));
}

function splitAt(text, ...offsets) {
    const bytes = encoder.encode(text);
    const cuts = [0, ...offsets, bytes.length];
    return cuts.slice(1).map((end, index) => bytes.slice(cuts[index], end));
}

function oneByteChunks(text) {
    return Array.from(encoder.encode(text), byte => Uint8Array.of(byte));
}

function seededRandom(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

function randomChunks(text, random) {
    const bytes = encoder.encode(text);
    const chunks = [];
    for (let start = 0; start < bytes.length;) {
        const end = Math.min(bytes.length, start + 1 + Math.floor(random() * 9));
        chunks.push(bytes.slice(start, end));
        start = end;
    }
    return chunks;
}

const message = (data, lastEventId = '') => ({ type: 'message', data, lastEventId });

describe('getEventSourceStream', () => {
    test('returns SmoothEventSourceStream when smooth streaming is enabled and EventSourceStream when disabled', () => {
        powerUser.smooth_streaming = true;
        expect(getEventSourceStream()).toBeInstanceOf(SmoothEventSourceStream);

        powerUser.smooth_streaming = false;
        const stream = getEventSourceStream();
        expect(stream).toBeInstanceOf(EventSourceStream);
        expect(stream).not.toBeInstanceOf(SmoothEventSourceStream);
    });
});

describe('EventSourceStream', () => {
    describe.each([
        ['LF', '\n'],
        ['CRLF', '\r\n'],
        ['CR', '\r'],
    ])('with %s line endings', (_name, eol) => {
        const block = (...lines) => lines.map(line => line + eol).join('') + eol;

        test('dispatches one message event per event block', async () => {
            expect(await readEvents(block('data: one') + block('data: two'))).toEqual([message('one'), message('two')]);
        });

        test('joins the data lines of one event with newlines', async () => {
            expect(await readEvents(block('data: a', 'data: b', 'data: c'))).toEqual([message('a\nb\nc')]);
            expect(await readEvents(block('data: a', 'data:', 'data: c'))).toEqual([message('a\n\nc')]);
        });

        test('skips comment lines and comment-only blocks', async () => {
            const chunk = block(': OPENROUTER PROCESSING') + block('data: a', ': ping', 'data: b') + block(':ok');
            expect(await readEvents(chunk)).toEqual([message('a\nb')]);
        });

        test('keeps the same events for every way of cutting the byte stream', async () => {
            const stream = block('id: 1', 'event: update', 'data: café 日本', ': note', 'data: \u{1F600}') + block('data: tail');
            const expected = [
                { type: 'update', data: 'café 日本\n\u{1F600}', lastEventId: '1' },
                message('tail', '1'),
            ];
            const length = encoder.encode(stream).length;
            for (let cut = 0; cut <= length; cut++) {
                expect(await readEvents(...splitAt(stream, cut))).toEqual(expected);
            }
            expect(await readEvents(...oneByteChunks(stream))).toEqual(expected);
            const random = seededRandom(2024);
            for (let round = 0; round < 60; round++) {
                expect(await readEvents(...randomChunks(stream, random))).toEqual(expected);
            }
        });
    });

    test('keeps a multibyte character that is split across chunks', async () => {
        const text = 'data: é日\u{1F600}\n\n';
        const expected = [message('é日\u{1F600}')];
        expect(await readEvents(...splitAt(text, 7))).toEqual(expected);
        expect(await readEvents(...splitAt(text, 9))).toEqual(expected);
        expect(await readEvents(...splitAt(text, 10))).toEqual(expected);
        expect(await readEvents(...splitAt(text, 12, 14))).toEqual(expected);
        expect(await readEvents(...splitAt(text, 13))).toEqual(expected);
    });

    test('reads a line ending that is cut between its carriage return and its line feed', async () => {
        expect(await readEvents('data: a\r', '\n', '\r', '\n', 'data: b\r\n\r', '\n')).toEqual([message('a'), message('b')]);
    });

    test('accepts different line endings in different events of one stream', async () => {
        expect(await readEvents('data: lf\n\ndata: crlf\r\n\r\ndata: cr\r\r')).toEqual([message('lf'), message('crlf'), message('cr')]);
    });

    test('strips one leading space from a field value and no other', async () => {
        expect(await readEvents('data:tight\n\ndata: one\n\ndata:  two\n\ndata:\ttab\n\n')).toEqual([
            message('tight'),
            message('one'),
            message(' two'),
            message('\ttab'),
        ]);
    });

    test('keeps colons inside a field value', async () => {
        const payload = '{"url":"http://host:80/a:b","t":"12:30"}';
        expect(await readEvents(`data: ${payload}\n\n`)).toEqual([message(payload)]);
    });

    test('names the event type from the event field and resets it for the next event', async () => {
        expect(await readEvents('event: update\ndata: 1\n\ndata: 2\n\nevent:\ndata: 3\n\n')).toEqual([
            { type: 'update', data: '1', lastEventId: '' },
            message('2'),
            message('3'),
        ]);
    });

    test('keeps the last event id for later events until an id field replaces it', async () => {
        expect(await readEvents('id: 7\ndata: a\n\ndata: b\n\nid: 8\ndata: c\n\nid:\ndata: d\n\n')).toEqual([
            message('a', '7'),
            message('b', '7'),
            message('c', '8'),
            message('d'),
        ]);
    });

    test('ignores an id field that contains a null character', async () => {
        expect(await readEvents('id: 5\ndata: a\n\nid: x\0y\ndata: b\n\n')).toEqual([message('a', '5'), message('b', '5')]);
    });

    test('does not dispatch a block without data but still records its id', async () => {
        expect(await readEvents('id: 9\n\nevent: ping\n\nretry: 3000\n\ndata: z\n\n')).toEqual([message('z', '9')]);
    });

    test('ignores the retry field and unknown fields', async () => {
        expect(await readEvents('retry: 3000\nfoo: bar\nDATA: loud\ndata: kept\n\n')).toEqual([message('kept')]);
    });

    test('drops a byte order mark at the start of the stream', async () => {
        expect(await readEvents(Uint8Array.of(0xEF, 0xBB, 0xBF), 'data: a\n\n')).toEqual([message('a')]);
        expect(await readEvents(Uint8Array.of(0xEF, 0xBB), Uint8Array.of(0xBF), 'data: a\n\n')).toEqual([message('a')]);
    });

    test('keeps delivering events after the DONE marker', async () => {
        expect(await readEvents('data: a\n\ndata: [DONE]\n\ndata: late\n\n')).toEqual([message('a'), message('[DONE]'), message('late')]);
    });

    test('delivers an error event with its type and payload', async () => {
        const payload = '{"error":{"message":"Rate limit reached","type":"rate_limit"}}';
        expect(await readEvents(`event: error\ndata: ${payload}\n\ndata: ${payload}\n\n`)).toEqual([
            { type: 'error', data: payload, lastEventId: '' },
            message(payload),
        ]);
    });

    test('delivers malformed JSON as text and keeps reading', async () => {
        const broken = '{"choices":[{"delta":{"content":"a';
        expect(await readEvents(`data: ${broken}\n\ndata: {"ok":true}\n\n`)).toEqual([message(broken), message('{"ok":true}')]);
        expect(await readEvents('data: {"choices":[{"delta":', '{"content":"a"}}]}\n', '\n')).toEqual([message('{"choices":[{"delta":{"content":"a"}}]}')]);
    });

    test('delivers reasoning deltas whole when a chunk ends inside a multibyte character', async () => {
        const payloads = [
            { choices: [{ index: 0, delta: { reasoning_content: 'Think é日', content: null } }] },
            { choices: [{ index: 0, delta: { reasoning: '\u{1F600}', content: 'Hi' } }] },
        ];
        const text = payloads.map(payload => `data: ${JSON.stringify(payload)}\n\n`).join('');
        const cuts = [encoder.encode(text).indexOf(0xC3) + 1, encoder.encode(text).indexOf(0xF0) + 2];
        const events = await readEvents(...splitAt(text, ...cuts));
        expect(events.map(event => JSON.parse(event.data))).toEqual(payloads);
    });

    test('delivers tool call deltas whose arguments are split inside a token', async () => {
        const fragments = ['{"ci', 'ty": "Pa', 'ris", "un', 'it": "c"}'];
        const payloads = fragments.map((fragment, index) => ({
            choices: [{
                index: 0,
                delta: { tool_calls: [{ index: 0, ...(index === 0 ? { id: 'call_1', type: 'function' } : {}), function: { ...(index === 0 ? { name: 'weather' } : {}), arguments: fragment } }] },
            }],
        }));
        const text = payloads.map(payload => `data: ${JSON.stringify(payload)}\n\n`).join('') + 'data: [DONE]\n\n';
        for (const size of [1, 3, 7, 16]) {
            const chunks = [];
            const bytes = encoder.encode(text);
            for (let start = 0; start < bytes.length; start += size) {
                chunks.push(bytes.slice(start, start + size));
            }
            const events = await readEvents(...chunks);
            expect(events.map(event => event.data)).toEqual([...payloads.map(payload => JSON.stringify(payload)), '[DONE]']);
            const argumentText = events.slice(0, -1).map(event => JSON.parse(event.data).choices[0].delta.tool_calls[0].function.arguments).join('');
            expect(JSON.parse(argumentText)).toEqual({ city: 'Paris', unit: 'c' });
        }
    });

    test('reads partial input split by empty chunks', async () => {
        expect(await readEvents('data: a', '', '\n', new Uint8Array(0), '\n')).toEqual([message('a')]);
    });

    test('emits nothing for a stream with no bytes or only empty chunks', async () => {
        expect(await readEvents()).toEqual([]);
        expect(await readEvents(new Uint8Array(0), '')).toEqual([]);
    });

    test('drops a final event that never received its blank line', async () => {
        expect(await readEvents('data: a\n\ndata: partial')).toEqual([message('a')]);
        expect(await readEvents('data: a\n')).toEqual([]);
    });

    test('delivers a 1 MiB single-chunk event unchanged', async () => {
        const payload = 'x'.repeat(1024 * 1024);
        const events = await readEvents(`data: ${payload}\n\n`);
        expect(events).toHaveLength(1);
        expect(events[0].data.length).toBe(payload.length);
        expect(events[0].data === payload).toBe(true);
    });

    test('delivers a 1 MiB multibyte event unchanged when chunk edges fall inside characters', async () => {
        const payload = 'é'.repeat(512 * 1024);
        const bytes = encoder.encode(`data: ${payload}\n\n`);
        const chunks = [];
        for (let start = 0; start < bytes.length; start += 65537) {
            chunks.push(bytes.slice(start, start + 65537));
        }
        const events = await readEvents(...chunks);
        expect(events).toHaveLength(1);
        expect(events[0].data.length).toBe(payload.length);
        expect(events[0].data === payload).toBe(true);
    });

    test('delivers many events from one chunk in order', async () => {
        const count = 20000;
        const text = Array.from({ length: count }, (_value, index) => `data: ${index}\n\n`).join('');
        const events = await readEvents(text);
        expect(events).toHaveLength(count);
        expect(events.every((event, index) => event.data === String(index))).toBe(true);
    });

    test('rejects reads with the error of a source that fails after some events', async () => {
        const failure = new Error('connection lost');
        let source;
        const readable = new ReadableStream({
            start(controller) {
                source = controller;
            },
        }).pipeThrough(new EventSourceStream());
        const reader = readable.getReader();
        source.enqueue(encoder.encode('data: first\n\n'));
        expect((await reader.read()).value.data).toBe('first');
        source.error(failure);
        await expect(reader.read()).rejects.toBe(failure);
    });
});

/**
 * Feeds one JSON payload through SmoothEventSourceStream and records emitted payloads,
 * delay() arguments, and console.debug calls.
 * @param {unknown} json Parsed payload to stream as one SSE event
 * @param {object} [options]
 * @param {boolean} [options.noThink=true] Whether smooth_streaming_no_think is enabled
 */
async function collectSmooth(json, { noThink = true } = {}) {
    delayCalls.length = 0;
    delayMock.mockClear();
    powerUser.smooth_streaming_no_think = noThink;
    const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {});
    try {
        const events = await readSmoothEvents(`data: ${JSON.stringify(json)}\n\n`);
        return {
            payloads: events.map(event => JSON.parse(event.data)),
            delays: [...delayCalls],
            debugCalls: debugSpy.mock.calls.map(call => [...call]),
        };
    } finally {
        debugSpy.mockRestore();
    }
}

describe('SmoothEventSourceStream parsing', () => {
    test('splits Cohere content deltas into one chunk per character', async () => {
        const json = { type: 'content-delta', index: 0, delta: { message: { content: { text: 'Hé' } } } };
        const result = await collectSmooth(json);
        expect(result.payloads).toEqual([
            { type: 'content-delta', index: 0, delta: { message: { content: { text: 'H' } } } },
            { type: 'content-delta', index: 0, delta: { message: { content: { text: 'é' } } } },
        ]);
        expect(result.delays).toEqual([20]);
    });

    test('splits text_delta events into one chunk per character and keeps the event fields', async () => {
        const json = { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Hey' } };
        const result = await collectSmooth(json);
        expect(result.payloads).toEqual([
            { type: 'content_block_delta', index: 2, delta: { text: 'H' } },
            { type: 'content_block_delta', index: 2, delta: { text: 'e' } },
            { type: 'content_block_delta', index: 2, delta: { text: 'y' } },
        ]);
        expect(result.delays).toEqual([20, 20]);
    });

    test('splits by grapheme clusters so astral code points and ZWJ sequences stay whole', async () => {
        const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
        const result = await collectSmooth({ token: `A\u{1F600}${family}` });
        expect(result.payloads).toEqual([
            { token: 'A' },
            { token: '\u{1F600}' },
            { token: family },
        ]);
        expect(result.delays).toEqual([20, 20]);
    });

    test('marks thinking_delta characters as reasoning so smooth_streaming_no_think sends them whole without delays', async () => {
        const json = { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hm' } };
        const unpaced = await collectSmooth(json, { noThink: true });
        expect(unpaced.payloads).toEqual([
            { type: 'content_block_delta', index: 0, delta: { thinking: 'Hm' } },
        ]);
        expect(unpaced.delays).toEqual([]);

        const paced = await collectSmooth(json, { noThink: false });
        expect(paced.payloads).toEqual([
            { type: 'content_block_delta', index: 0, delta: { thinking: 'H' } },
            { type: 'content_block_delta', index: 0, delta: { thinking: 'm' } },
        ]);
        expect(paced.delays).toEqual([20]);
    });

    describe('Google candidates', () => {
        const usageMetadata = { totalTokenCount: 3 };
        const candidate = (parts, extra = {}) => ({ content: { role: 'model', parts }, index: 0, ...extra });

        test('splits answer text into one candidate per character and keeps the other fields', async () => {
            const json = { candidates: [candidate([{ text: 'ab' }], { safetyRatings: [] })], usageMetadata };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([
                { candidates: [candidate([{ text: 'a' }], { safetyRatings: [] })], usageMetadata },
                { candidates: [candidate([{ text: 'b' }], { safetyRatings: [] })], usageMetadata },
            ]);
            expect(result.delays).toEqual([20]);
        });

        test('marks thought parts as reasoning and separates the parts with a blank line', async () => {
            const json = { candidates: [candidate([{ text: 'ab', thought: true }, { text: 'cd' }])] };
            const unpaced = await collectSmooth(json, { noThink: true });
            expect(unpaced.payloads).toEqual([
                { candidates: [candidate([{ text: 'ab\n\n', thought: true }])] },
                { candidates: [candidate([{ text: 'c' }])] },
                { candidates: [candidate([{ text: 'd' }])] },
            ]);
            expect(unpaced.delays).toEqual([20, 20]);

            const paced = await collectSmooth(json, { noThink: false });
            expect(paced.payloads).toEqual([
                { candidates: [candidate([{ text: 'a', thought: true }])] },
                { candidates: [candidate([{ text: 'b\n\n', thought: true }])] },
                { candidates: [candidate([{ text: 'c' }])] },
                { candidates: [candidate([{ text: 'd' }])] },
            ]);
            expect(paced.delays).toEqual([20, 20, 20]);
        });

        test('adds no blank line after the last part', async () => {
            const json = { candidates: [candidate([{ text: 'a' }, { text: 'b' }])] };
            const result = await collectSmooth(json);
            expect(result.payloads.map(item => item.candidates[0].content.parts[0].text)).toEqual(['a\n\n', 'b']);
        });

        test.each([
            ['a function call', { functionCall: { name: 'weather', args: { city: 'Paris' } } }],
            ['inline data', { inlineData: { mimeType: 'image/png', data: 'AAAA' } }],
        ])('passes %s through as one event with an empty chunk', async (_name, part) => {
            const json = { candidates: [candidate([{ text: 'Look' }, part])], usageMetadata };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([json]);
            expect(result.delays).toEqual([]);
        });

        test('yields nothing for a candidate that is not the primary one', async () => {
            const result = await collectSmooth({ candidates: [candidate([{ text: 'ab' }], { index: 1 })] });
            expect(result.payloads).toEqual([]);
            expect(result.debugCalls).toEqual([]);
        });
    });

    test('splits NovelAI and KoboldCpp token events into one chunk per character', async () => {
        const result = await collectSmooth({ token: 'Hi', final: false });
        expect(result.payloads).toEqual([
            { token: 'H', final: false },
            { token: 'i', final: false },
        ]);
        expect(result.delays).toEqual([20]);
    });

    describe('llama.cpp content', () => {
        test('splits content into one chunk per character and keeps the other fields', async () => {
            const result = await collectSmooth({ content: 'Hi', stop: false });
            expect(result.payloads).toEqual([
                { content: 'H', stop: false },
                { content: 'i', stop: false },
            ]);
            expect(result.delays).toEqual([20]);
        });

        test('passes a secondary swipe through silently without logging a parsing error', async () => {
            const json = { content: 'Hi', index: 1 };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([json]);
            expect(result.debugCalls).toEqual([]);
        });

        test('leaves a top-level content field of a chat completion chunk to the choices', async () => {
            const json = { object: 'chat.completion.chunk', content: 'zz', choices: [{ index: 0, delta: { content: 'ab' } }] };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([
                { ...json, choices: [{ index: 0, delta: { content: 'a' } }] },
                { ...json, choices: [{ index: 0, delta: { content: 'b' } }] },
            ]);
        });
    });

    describe('OpenAI-like choices', () => {
        const chunk = { id: 'c1', object: 'chat.completion.chunk' };

        test('splits delta content and keeps the other choice fields', async () => {
            const json = { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: 'H日' }, finish_reason: null }] };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([
                { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: 'H' }, finish_reason: null }] },
                { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: '日' }, finish_reason: null }] },
            ]);
            expect(result.delays).toEqual([20]);
        });

        test('splits completion text', async () => {
            const result = await collectSmooth({ choices: [{ index: 0, text: 'Hi' }] });
            expect(result.payloads).toEqual([
                { choices: [{ index: 0, text: 'H' }] },
                { choices: [{ index: 0, text: 'i' }] },
            ]);
            expect(result.delays).toEqual([20]);
        });

        test('splits delta text', async () => {
            const result = await collectSmooth({ choices: [{ index: 0, delta: { text: 'Hi' } }] });
            expect(result.payloads).toEqual([
                { choices: [{ index: 0, delta: { text: 'H' } }] },
                { choices: [{ index: 0, delta: { text: 'i' } }] },
            ]);
        });

        test('splits message content', async () => {
            const result = await collectSmooth({ choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' } }] });
            expect(result.payloads).toEqual([
                { choices: [{ index: 0, message: { role: 'assistant', content: 'H' } }] },
                { choices: [{ index: 0, message: { role: 'assistant', content: 'i' } }] },
            ]);
        });

        test('marks thinking text as reasoning', async () => {
            const json = { choices: [{ index: 0, thinking: 'Hm' }] };
            const unpaced = await collectSmooth(json, { noThink: true });
            expect(unpaced.payloads).toEqual([json]);
            expect(unpaced.delays).toEqual([]);

            const paced = await collectSmooth(json, { noThink: false });
            expect(paced.payloads).toEqual([
                { choices: [{ index: 0, thinking: 'H' }] },
                { choices: [{ index: 0, thinking: 'm' }] },
            ]);
            expect(paced.delays).toEqual([20]);
        });

        test.each(['reasoning_content', 'reasoning'])('marks delta %s as reasoning and moves the content to its last character', async field => {
            const json = { choices: [{ index: 0, delta: { [field]: 'abc', content: 'Hi' } }] };
            const unpaced = await collectSmooth(json, { noThink: true });
            expect(unpaced.payloads).toEqual([json]);
            expect(unpaced.delays).toEqual([]);

            const paced = await collectSmooth(json, { noThink: false });
            expect(paced.payloads).toEqual([
                { choices: [{ index: 0, delta: { [field]: 'a', content: '' } }] },
                { choices: [{ index: 0, delta: { [field]: 'b', content: '' } }] },
                { choices: [{ index: 0, delta: { [field]: 'c', content: 'Hi' } }] },
            ]);
            expect(paced.delays).toEqual([20, 20]);
        });

        test('prefers delta reasoning_content over delta content', async () => {
            const result = await collectSmooth({ choices: [{ index: 0, delta: { reasoning_content: 'a', content: 'zz' } }] });
            expect(result.payloads).toEqual([{ choices: [{ index: 0, delta: { reasoning_content: 'a', content: 'zz' } }] }]);
            expect(result.delays).toEqual([]);
        });

        test('marks thinking blocks inside a content array as reasoning', async () => {
            const block = text => ({ type: 'thinking', thinking: [{ type: 'text', text }] });
            const json = { choices: [{ index: 0, delta: { content: [block('ab')] } }] };
            const unpaced = await collectSmooth(json, { noThink: true });
            expect(unpaced.payloads).toEqual([json]);
            expect(unpaced.delays).toEqual([]);

            const paced = await collectSmooth(json, { noThink: false });
            expect(paced.payloads).toEqual([
                { choices: [{ index: 0, delta: { content: [block('a')] } }] },
                { choices: [{ index: 0, delta: { content: [block('b')] } }] },
            ]);
            expect(paced.delays).toEqual([20]);
        });

        test('passes a secondary swipe through silently without logging a parsing error', async () => {
            const json = { choices: [{ index: 1, delta: { content: 'ab' } }] };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([json]);
            expect(result.debugCalls).toEqual([]);
        });

        test('passes an empty choices list through silently without logging a parsing error', async () => {
            const json = { choices: [], usage: { total_tokens: 3 } };
            const result = await collectSmooth(json);
            expect(result.payloads).toEqual([json]);
            expect(result.debugCalls).toEqual([]);
        });
    });

    test.each([
        ['an empty first delta', { choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] }],
        ['a final delta with a finish reason', { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }],
        ['a tool call delta', { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"ci' } }] } }] }],
        ['a content array without thinking text', { choices: [{ index: 0, delta: { content: [{ type: 'text', text: 'ab' }] } }] }],
        ['an input_json_delta event', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"ci' } }],
        ['a message_delta event', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }],
        ['a Cohere tool call delta', { type: 'tool-call-delta', index: 0, delta: { message: { tool_calls: { function: { arguments: '{"ci' } } } } }],
        ['an empty final token event', { token: '', final: true }],
        ['an error object', { error: { message: 'Rate limit reached', type: 'rate_limit' } }],
        ['a JSON string', 'plain'],
        ['a JSON array', [1, 2]],
    ])('passes %s through unchanged and logs the unknown-format error', async (_name, json) => {
        const result = await collectSmooth(json);
        expect(result.payloads).toEqual([json]);
        expect(result.debugCalls).toHaveLength(1);
        expect(result.debugCalls[0][0]).toBe('Smooth Streaming parsing error');
        expect(result.debugCalls[0][1]).toBeInstanceOf(Error);
        expect(result.debugCalls[0][1].message).toBe('Unknown event data format');
        expect(result.debugCalls[0][1].cause).toBeUndefined();
    });
});

describe('smooth streaming delays', () => {
    async function measureDelaysFor(token, speed) {
        delayCalls.length = 0;
        powerUser.smooth_streaming_speed = speed;
        powerUser.smooth_streaming_no_think = false;
        await readSmoothEvents(`data: ${JSON.stringify({ token })}\n\n`);
        return [...delayCalls];
    }

    test.each([
        [50, 20, 250, 500],
        [0, 40, 500, 1000],
        [-100, 80, 1000, 2000],
    ])('at speed %s skips the leading zero delay and waits %s ms for a letter, %s ms after a comma and %s ms after a sentence end', async (speed, letter, comma, sentence) => {
        for (const character of ['a', ' ', '日', '-']) {
            const delays = await measureDelaysFor(`${character}x`, speed);
            expect(delays).toHaveLength(1);
            expect(delays[0]).toBeCloseTo(letter, 9);
        }
        for (const character of [',', '\n']) {
            const delays = await measureDelaysFor(`${character}x`, speed);
            expect(delays).toHaveLength(1);
            expect(delays[0]).toBeCloseTo(comma, 9);
        }
        for (const character of ['.', '!', '?']) {
            const delays = await measureDelaysFor(`${character}x`, speed);
            expect(delays).toHaveLength(1);
            expect(delays[0]).toBeCloseTo(sentence, 9);
        }
    });

    test.each([100, 150])('at speed %s accumulates sub-frame delays until reaching the 16 ms frame slice', async (speed) => {
        for (const character of ['a', ' ', '日', '-']) {
            expect(await measureDelaysFor(`${character.repeat(39)}x`, speed)).toEqual([]);
            const delays = await measureDelaysFor(`${character.repeat(40)}x`, speed);
            expect(delays).toHaveLength(1);
            expect(delays[0]).toBeCloseTo(16, 9);
        }
        for (const character of [',', '\n']) {
            expect(await measureDelaysFor(`${character.repeat(3)}x`, speed)).toEqual([]);
            expect(await measureDelaysFor(`${character.repeat(4)}x`, speed)).toEqual([20]);
        }
        for (const character of ['.', '!', '?']) {
            expect(await measureDelaysFor(`${character}x`, speed)).toEqual([]);
            expect(await measureDelaysFor(`${character.repeat(2)}x`, speed)).toEqual([20]);
        }
    });

    test('carries accumulated sub-frame owedMs into a direct delay once stepMs reaches SMOOTH_MIN_PAUSE_MS', async () => {
        // Speed 80 gives 8 ms after a letter (below SMOOTH_MIN_PAUSE_MS) and 100 ms after a comma, so the comma flushes 108 ms.
        const delays = await measureDelaysFor('a,x', 80);
        expect(delays).toHaveLength(1);
        expect(delays[0]).toBeCloseTo(108, 9);
    });

    test('StreamPacer uses requestAnimationFrame for coalesced slices when visible and clears owedMs when unfocused', async () => {
        const originalRaf = globalThis.requestAnimationFrame;
        const originalCancelRaf = globalThis.cancelAnimationFrame;
        const previousDoc = globalThis.document;
        const rafCallbacks = [];
        try {
            globalThis.requestAnimationFrame = jest.fn(cb => {
                rafCallbacks.push(cb);
                return rafCallbacks.length;
            });
            globalThis.cancelAnimationFrame = jest.fn();
            globalThis.document = { hasFocus: () => true, visibilityState: 'visible' };

            powerUser.smooth_streaming_speed = 95;
            const pacer = new StreamPacer();
            pacer.lastUnit = 'a';
            for (let i = 0; i < 7; i++) {
                expect(pacer.pause(true)).toBeNull();
            }
            const frameWait = pacer.pause(true);
            expect(frameWait).toBeInstanceOf(Promise);
            expect(rafCallbacks).toHaveLength(1);
            expect(delayCalls).toEqual([]);
            rafCallbacks.shift()();
            await frameWait;
            expect(pacer.owedMs).toBe(0);

            expect(pacer.pause(true)).toBeNull();
            expect(pacer.owedMs).toBeCloseTo(2, 9);
            expect(pacer.pause(false)).toBeNull();
            expect(pacer.owedMs).toBe(0);

            globalThis.document = { hasFocus: () => true, visibilityState: 'hidden' };
            for (let i = 0; i < 7; i++) {
                expect(pacer.pause(true)).toBeNull();
            }
            await pacer.pause(true);
            expect(rafCallbacks).toHaveLength(0);
            expect(delayCalls).toEqual([16]);
        } finally {
            if (originalRaf === undefined) {
                delete globalThis.requestAnimationFrame;
            } else {
                globalThis.requestAnimationFrame = originalRaf;
            }
            if (originalCancelRaf === undefined) {
                delete globalThis.cancelAnimationFrame;
            } else {
                globalThis.cancelAnimationFrame = originalCancelRaf;
            }
            globalThis.document = previousDoc;
        }
    });

    test('does not wait before the first character or after [DONE] resets lastUnit and owedMs', async () => {
        delayCalls.length = 0;
        await readSmoothEvents(
            `data: ${JSON.stringify({ token: '.' })}\n\n`,
            'data: [DONE]\n\n',
            `data: ${JSON.stringify({ token: 'a' })}\n\n`,
        );
        expect(delayCalls).toEqual([]);

        delayCalls.length = 0;
        await readSmoothEvents(
            `data: ${JSON.stringify({ token: '.' })}\n\n`,
            `data: ${JSON.stringify({ token: 'a' })}\n\n`,
        );
        expect(delayCalls).toEqual([500]);

        delayCalls.length = 0;
        powerUser.smooth_streaming_speed = 100;
        await readSmoothEvents(
            `data: ${JSON.stringify({ token: '.x' })}\n\n`,
            'data: [DONE]\n\n',
            `data: ${JSON.stringify({ token: '.x' })}\n\n`,
        );
        expect(delayCalls).toEqual([]);
    });
});
