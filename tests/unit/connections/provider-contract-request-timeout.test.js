import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { CHAT_COMPLETION_SOURCES } from '../../../src/constants.js';
import {
    createLoopbackFetch,
    ensureDefaultConfigLoaded,
    startBackendApp,
    startFakeUpstream,
} from '../../support/util/provider-contract-harness.js';

ensureDefaultConfigLoaded();

const actualNodeFetchModule = await import('node-fetch');
let activeUpstreamPort = null;
const loopbackFetch = createLoopbackFetch(actualNodeFetchModule.default, () => activeUpstreamPort);
/** The options of every request that the routes sent through `node-fetch`. */
const sentOptions = [];
const recordingFetch = Object.assign((url, options) => {
    sentOptions.push(options);
    return loopbackFetch(url, options);
}, loopbackFetch);

await jest.unstable_mockModule('node-fetch', () => ({
    ...actualNodeFetchModule,
    default: recordingFetch,
}));

const { router: chatCompletionsRouter } = await import('../../../src/endpoints/backends/chat-completions.js');

const GENERATE_ROUTE = '/api/backends/chat-completions/generate';

const SENDERS = [
    {
        source: CHAT_COMPLETION_SOURCES.MISTRALAI,
        model: 'mistral-small-latest',
        reply: { id: 'm-1', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] },
        streamChunks: ['data: {"id":"m-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', 'data: [DONE]\n\n'],
    },
    {
        source: CHAT_COMPLETION_SOURCES.COHERE,
        model: 'command-r-plus',
        reply: { id: 'c-1', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
        streamChunks: [
            'event: content-delta\ndata: {"type":"content-delta","index":0,"delta":{"message":{"content":{"text":"ok"}}}}\n\n',
            'event: message-end\ndata: {"type":"message-end"}\n\n',
        ],
    },
];

describe('requests to providers that can stay silent for minutes', () => {
    let upstream;
    let app;

    beforeAll(async () => {
        upstream = await startFakeUpstream();
        activeUpstreamPort = upstream.port;
        app = await startBackendApp({ '/api/backends/chat-completions': chatCompletionsRouter });
    });

    beforeEach(() => {
        upstream.reset();
        sentOptions.length = 0;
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
        await app?.close();
        await upstream?.close();
    });

    test.each(SENDERS.flatMap(sender => [[sender.source, false, sender], [sender.source, true, sender]]))('%s turns the fetch idle timeout off (stream: %s)', async (_source, stream, sender) => {
        if (stream) {
            upstream.replyStream(sender.streamChunks);
        } else {
            upstream.replyJson(200, sender.reply);
        }

        const response = await app.postJson(GENERATE_ROUTE, {
            chat_completion_source: sender.source,
            model: sender.model,
            messages: [{ role: 'user', content: 'Hello' }],
            max_tokens: 64,
            stream,
        });

        expect(response.status).toBe(200);
        expect(sentOptions).toHaveLength(1);
        // Under Bun, fetch ends a request that gets no bytes for 360 s unless the timeout is 0.
        expect(sentOptions[0].timeout).toBe(0);
    });
});
