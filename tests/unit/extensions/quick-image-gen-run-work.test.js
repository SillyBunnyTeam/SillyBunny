/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createStreamResponse, loadQigModule } from '../../support/util/qig-module-harness.js';

// A run is one card among the app's running work, from its start to its end, whatever ends it.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

/** The cards that show now. */
let cards;
let harness;
let answers;
let loader;

beforeEach(() => {
    cards = [];
    answers = [];
    loader = {
        show: jest.fn((options) => {
            const card = { title: options.title, message: options.message, from: options.from, said: [] };
            cards.push(card);
            const hide = () => { cards = cards.filter(other => other !== card); };
            card.stop = async () => { await options.onStop(); hide(); };
            return { hide: async () => hide(), update: (state) => { Object.assign(card, state); card.said.push(state); } };
        }),
    };
});

afterEach(() => {
    harness?.cleanup();
    harness = null;
    jest.restoreAllMocks();
});

async function load(qigSettings = {}) {
    harness = await loadQigModule({
        context: { loader },
        qigSettings: { provider: 'local', localType: 'a1111', localUrl: 'http://127.0.0.1:7860', localModel: 'model', confirmBeforeGenerate: false, autoInsert: false, useLastMessage: false, prompt: 'a lake', ...qigSettings },
        fetch: (url, { method, signal } = {}) => {
            if (String(url).includes('/sdapi/v1/progress')) return createStreamResponse({ progress: 0.5 });
            if (method !== 'POST' || !String(url).includes('/sdapi/v1/txt2img')) return undefined;
            return new Promise((resolve, reject) => {
                signal?.addEventListener('abort', () => reject(signal.reason));
                answers.push({
                    succeed: () => resolve(createStreamResponse({ images: [PNG], info: '{}' })),
                    fail: () => resolve(createStreamResponse('Fixture error', { status: 500 })),
                });
            });
        },
    });
    return harness;
}

const ask = () => harness.slashCommands.get('qig').callback({ mode: 'direct' }, 'a lake');
const capability = async () => (await import('../../../public/scripts/sillybunny-conversation/extension-capabilities.js')).getExtensionCapability('quick-image-gen');
const messages = type => harness.toastr[type].mock.calls.map(([message]) => message);

describe('a run that the user starts', () => {
    test.each(['succeed', 'fail'])('has one card like that of Image Generation, until it %ss', async (end) => {
        await load();
        const run = ask();
        await settle();
        expect(cards).toEqual([expect.objectContaining({ title: 'Image Generation', message: 'Generating an image...', from: { extension: 'stable-diffusion' } })]);
        answers[0][end]();
        await run;
        expect(cards).toEqual([]);
        expect(loader.show).toHaveBeenCalledTimes(1);
    });

    test('says which image it makes and how far all of them are', async () => {
        await load({ batchCount: 2 });
        const run = ask();
        await settle(600);
        expect(cards[0]).toMatchObject({ message: 'Generating image 1/2...', progress: 0.25 });
        answers[0].succeed();
        await settle();
        expect(cards[0]).toMatchObject({ message: 'Generating image 2/2...', progress: 0.5 });
        answers[1].succeed();
        await run;
        expect(cards).toEqual([]);
    });

    test('ends with Stop and with another chat, each with one message', async () => {
        await load();
        const first = ask();
        await settle();
        await cards[0].stop();
        expect(cards).toEqual([]);
        await first;
        expect(messages('info')).toEqual([expect.stringContaining('Stopped waiting')]);

        harness.toastr.info.mockClear();
        await settle(1100);
        const second = ask();
        await settle();
        expect(cards).toHaveLength(1);
        await harness.eventSource.emit(harness.event_types.CHAT_CHANGED);
        expect(cards).toEqual([]);
        await second;
        expect(messages('info')).toEqual([expect.stringContaining('Stopped waiting')]);
    });

    test('says that it failed with an error that leaves by itself', async () => {
        await load();
        const run = ask();
        await settle();
        answers[0].fail();
        await run;
        const [[message, , options]] = harness.toastr.error.mock.calls;
        expect(message).toContain('Generation failed');
        expect(options.timeOut).toBeUndefined();
    });
});

describe('a run that another part of the app asks for', () => {
    test('tells its caller how far it is and has no card, also beside one of the user', async () => {
        await load();
        const own = ask();
        await settle();
        const onProgress = jest.fn();
        const external = (await capability()).generateImage('a sprite', '', { onProgress });
        await settle(600);
        expect(cards).toHaveLength(1);
        expect(onProgress).toHaveBeenLastCalledWith(0.5);
        answers[1].succeed();
        await external;
        expect(cards).toHaveLength(1);
        answers[0].succeed();
        await own;
        expect(cards).toEqual([]);
    });

    test('has a card of its own when its caller shows nothing, whose Stop leaves the other run alone', async () => {
        await load();
        const own = ask();
        await settle();
        const external = (await capability()).generateImage('a sprite').catch(error => error.name);
        await settle();
        expect(cards).toHaveLength(2);
        await cards[1].stop();
        await expect(external).resolves.toBe('AbortError');
        expect(cards).toHaveLength(1);
        answers[0].succeed();
        await own;
        expect(cards).toEqual([]);
    });
});

test('the button of an automatic run is free again when the palette button was turned off meanwhile', async () => {
    await load({ paletteMode: 'direct' });
    const button = document.getElementById('qig-generate-btn');
    expect(button).not.toBeNull();
    const run = ask();
    await settle();
    expect(button.getAttribute('aria-label')).not.toBe('Generate');
    answers[0].succeed();
    await run;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Generate');
});
