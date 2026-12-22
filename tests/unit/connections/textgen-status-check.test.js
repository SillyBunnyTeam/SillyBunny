/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importStoryModeRuntime } from '../../support/util/story-mode-harness.js';

/** The key fields that Connect reads. A field that is missing would read as a typed key. */
const KEY_FIELDS = ['mancer', 'vllm', 'aphrodite', 'tabby', 'togetherai', 'ooba', 'infermaticai', 'dreamgen', 'openrouter-tg', 'koboldcpp', 'llamacpp', 'featherless', 'huggingface', 'generic'];

const DOM = `
    <div id="options_button"></div>
    <div id="options"></div>
    <div id="export_button"></div>
    <div id="export_format_popup"></div>
    <div id="online_status_indicator"></div>
    <div id="online_status_text"></div>
    <select id="main_api"><option value="textgenerationwebui" selected>textgenerationwebui</option></select>
    <button id="api_button_textgenerationwebui" class="api_button"></button>
    <div class="api_loading" style="display:none"></div>
    <input id="vllm_api_url_text" value="http://127.0.0.1:8000" />
    ${KEY_FIELDS.map(name => `<input id="api_key_${name}" value="" />`).join('')}
    <div id="chat"></div>
    <div id="message_template" hidden><div class="mes"><div class="mes_block"><div class="mes_text"></div></div></div></div>
    <textarea id="send_textarea"></textarea>
    <div id="send_but"></div>
    <div id="mes_stop"></div>
`;

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

/** Loads the real status functions of script.js and textgen-settings.js, with a vLLM server set. */
async function loadTextCompletion() {
    const requests = [];
    const deferStatusCheck = jest.fn(() => false);
    const writeSecret = jest.fn(async () => 'secret-id');
    loaded = await importStoryModeRuntime({
        dom: DOM,
        keepReal: ['scripts/textgen-settings.js'],
        fetch: jest.fn((url, options) => {
            if (url !== '/api/backends/text-completions/status') return Promise.resolve(new Response('{}', { status: 200 }));
            // Like the browser's fetch, a request ends with the reason of its signal.
            return new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(options.signal.reason));
                requests.push({ body: JSON.parse(options.body), answer: () => resolve(new Response(JSON.stringify({ data: [] }), { status: 200 })) });
            });
        }),
        extraMocks: {
            'scripts/sillybunny-connection-state.js': base => ({ ...base, deferStatusCheck }),
            'scripts/secrets.js': base => ({ ...base, writeSecret }),
        },
    });
    await loaded.runReady();
    loaded.$('#main_api').trigger('change');
    const textgen = await import('../../../public/scripts/textgen-settings.js');
    Object.assign(textgen.textgenerationwebui_settings, { type: 'vllm', vllm_model: 'model-a', server_urls: { vllm: 'http://127.0.0.1:8000' } });
    requests.length = 0;
    return {
        deferStatusCheck,
        requests,
        script: loaded.script,
        textgen,
        writeSecret,
        connect: () => loaded.$('#api_button_textgenerationwebui').trigger('click'),
        isLoading: () => document.querySelector('.api_loading').style.display !== 'none',
        settle: () => new Promise(resolve => setTimeout(resolve, 0)),
    };
}

describe('the Text Completion status check', () => {
    test('a canceled check leaves the loading state to the check that replaced it', async () => {
        const { connect, isLoading, requests, script, settle } = await loadTextCompletion();
        connect();
        expect(requests).toHaveLength(1);

        script.cancelStatusCheck('Another server');
        connect();
        await settle();

        expect(requests).toHaveLength(2);
        expect(isLoading()).toBe(true);

        requests[1].answer();
        await settle();
        expect(isLoading()).toBe(false);
        expect(script.online_status).toBe('model-a');
    });

    test('a check that is canceled as its answer arrives does not report the old server', async () => {
        const { connect, requests, script, settle } = await loadTextCompletion();
        connect();

        requests[0].answer();
        script.cancelStatusCheck('Another server');
        await settle();

        expect(script.online_status).toBe('no_connection');
    });

    test('Connect sends nothing, starts no loading state and saves no typed key while checks are held', async () => {
        const { connect, deferStatusCheck, isLoading, requests, settle, textgen, writeSecret } = await loadTextCompletion();
        document.getElementById('api_key_vllm').value = 'typed-key';
        deferStatusCheck.mockReturnValue(true);

        connect();
        await textgen.getStatusTextgen();
        await settle();

        expect(requests).toEqual([]);
        expect(writeSecret).not.toHaveBeenCalled();
        expect(isLoading()).toBe(false);

        deferStatusCheck.mockReturnValue(false);
        connect();
        await settle();
        expect(writeSecret).toHaveBeenCalledTimes(1);
        expect(requests.map(request => request.body)).toEqual([{ api_server: 'http://127.0.0.1:8000', api_type: 'vllm' }]);
    });
});
