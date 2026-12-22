/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

let activeRuntime = null;

afterEach(() => {
    activeRuntime?.cleanup();
    activeRuntime = null;
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

const GENERATION_DOM = `
    <select id="main_api"><option value="openai" selected>openai</option></select>
    <div id="send_form">
        <textarea id="send_textarea"></textarea>
        <div id="send_but"></div>
        <div id="mes_stop" style="display: none;"></div>
    </div>
    <div id="chat"></div>
    <div id="message_template" hidden>
        <div class="mes">
            <div class="mes_block">
                <div class="ch_name"><span class="name_text"></span></div>
                <div class="mes_text"></div>
                <div class="mes_timer"></div>
                <div class="tokenCounterDisplay"></div>
            </div>
            <div class="swipe_left"></div>
            <div class="swipe_right"></div>
            <div class="swipes-counter"></div>
        </div>
    </div>
`;

/**
 * Starts a streamed reply with message token counts on.
 * @param {() => Promise<number>} countTokens What the tokenizer answers once the stream has ended.
 */
async function createStreamingRuntime(countTokens) {
    let streamEnded = false;
    const getTokenCountAsync = jest.fn(async () => streamEnded ? countTokens() : 3);
    const sendOpenAIRequest = jest.fn(async () => async function* () {
        yield { text: 'Streamed reply', swipes: [], logprobs: null, toolCalls: [], state: {} };
        streamEnded = true;
    });
    const runtime = await importScriptModule({
        dom: GENERATION_DOM,
        mocks: {
            'scripts/openai.js': {
                sendOpenAIRequest,
                prepareOpenAIMessages: jest.fn(async () => [[{ role: 'user', content: 'Hi' }], 10]),
            },
            'scripts/tokenizers.js': { getTokenCountAsync },
        },
    });
    activeRuntime = runtime;
    Object.assign(runtime.state.oai_settings, { stream_openai: true, chat_completion_source: 'openai', openai_model: 'gpt-4o' });
    runtime.state.power_user.message_token_count_enabled = true;
    const { script, $ } = runtime;
    await runtime.runReady();
    $('#main_api').val('openai').trigger('change');
    script.characters.push({ name: 'Aster', avatar: 'aster.png', chat: 'aster-chat', description: '', personality: '', scenario: '', first_mes: 'Hello', mes_example: '', data: { extensions: {} } });
    script.setCharacterId(0);
    script.setCharacterName('Aster');
    script.setOnlineStatus('connected');
    script.chat.push({ name: 'User', is_user: true, is_system: false, mes: 'Hello there', extra: {} });
    return { ...runtime, getTokenCountAsync, isStreamEnded: () => streamEnded };
}

describe('the final token count of a streamed reply', () => {
    test('Stop ends the reply while the count is pending, so Generate() settles', async () => {
        const runtime = await createStreamingRuntime(() => new Promise(() => {}));
        const { script } = runtime;
        const notSettled = Symbol('not settled');

        const generation = script.Generate('normal');
        for (let attempt = 0; attempt < 200 && !(runtime.isStreamEnded() && runtime.getTokenCountAsync.mock.calls.length > 1); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(script.stopGeneration()).toBe(true);

        const outcome = await Promise.race([generation.then(() => 'settled'), new Promise(resolve => setTimeout(resolve, 1500, notSettled))]);
        expect(outcome).toBe('settled');
        expect(script.is_send_press).toBe(false);
    });

    test('a reply that ends normally keeps its token count', async () => {
        const runtime = await createStreamingRuntime(async () => 7);
        const { script } = runtime;

        await script.Generate('normal');

        expect(script.chat.at(-1).mes).toBe('Streamed reply');
        expect(script.chat.at(-1).extra.token_count).toBe(7);
    });
});
