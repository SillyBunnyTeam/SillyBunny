/**
 * @jest-environment jsdom
 */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { describe, expect, jest, test } from '@jest/globals';

import { extractProviderMessage, isProviderErrorPayload } from '../../../public/scripts/sillybunny-provider-message.js';
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const reports = { reportRecoveredChat: jest.fn(), reportIncompleteRename: jest.fn(), reportKeptConversations: jest.fn() };
const checkSignIn = jest.fn();
const showSignedOut = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-server-notifications.js', () => reports);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-signed-out.js', () => ({ checkSignIn, showSignedOut }));

const {
    REQUEST_ERROR_HINT_KINDS,
    createFailedResponseError,
    describeRequestError,
    getFailureStatus,
    getThrownResponseFailure,
    getRequestErrorHint,
    hintKindFor,
    noteServerAnswer,
    showRequestError,
} = await import('../../../public/scripts/sillybunny-request-errors.js');

describe('extractProviderMessage', () => {
    test.each([
        ['an OpenAI style error object', '{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}', 'Incorrect API key provided'],
        ['an error that is a plain string', '{"error":"Provider unavailable"}', 'Provider unavailable'],
        ['a message field', '{"message":"Model is loading"}', 'Model is loading'],
        ['a FastAPI detail string', '{"detail":"Service temporarily unavailable"}', 'Service temporarily unavailable'],
        ['a nested detail error', { detail: { error: { message: 'Quota exceeded' } } }, 'Quota exceeded'],
        ['a list of errors, as Gemini sends them', '[{"error":{"message":"API key not valid"}}]', 'API key not valid'],
        ['the upstream body wrapped by the text completion route', { error: true, status: 401, response: '{"error":{"message":"Bad key"}}' }, 'Bad key'],
        ['a wrapped plain text body', { error: true, status: 500, response: 'upstream connect error' }, 'upstream connect error'],
        ['plain text', '  upstream   connect error\n', 'upstream connect error'],
        ['a message inside a body that starts with a bracket', '{"error":{"message":"[400 Bad Request] API key not valid"}}', '[400 Bad Request] API key not valid'],
        ['a string error that starts with a bracket', { error: '[429] Too Many Requests' }, '[429] Too Many Requests'],
        ['a wrapped body that starts with a bracket', { error: true, status: 429, response: '[429] Too Many Requests' }, '[429] Too Many Requests'],
    ])('reads %s', (_name, body, expected) => {
        expect(extractProviderMessage(body)).toBe(expected);
    });

    test.each([
        ['an empty body', ''],
        ['nothing', undefined],
        ['an error flag without text', { error: true }],
        ['a web page', '<html><body><h1>502 Bad Gateway</h1></body></html>'],
        ['a doctype page', '<!DOCTYPE html><html></html>'],
        ['JSON that cannot be parsed', '{"error": '],
        ['a whole body that starts with a bracket and is not JSON', '[429] Too Many Requests'],
        ['a body without any known field', '{"id":"x","choices":[]}'],
    ])('returns nothing for %s', (_name, body) => {
        expect(extractProviderMessage(body)).toBe('');
    });

    test('does not read the generated text of a successful payload as an error', () => {
        expect(extractProviderMessage({ response: 'Once upon a time', done: false })).toBe('');
    });

    test('cuts long plain text', () => {
        expect(extractProviderMessage('x'.repeat(1000))).toHaveLength(300);
    });

    test('stops at deeply nested bodies', () => {
        expect(extractProviderMessage({ error: { error: { error: { error: { error: { message: 'deep' } } } } } })).toBe('');
    });
});

describe('isProviderErrorPayload', () => {
    test.each([
        ['Anthropic message_start frame', { type: 'message_start', message: { id: 'msg_01', type: 'message', role: 'assistant', content: [] } }],
        ['Ollama streaming chunk object', { model: 'llama3', message: { role: 'assistant', content: 'hi' }, done: false }],
        ['empty detail object', { detail: {} }],
        ['empty detail array', { detail: [] }],
        ['whitespace detail string', { detail: '   ' }],
        ['whitespace message string', { message: '   ' }],
        ['OpenAI streaming delta', { id: 'cmpl-1', choices: [{ delta: { content: 'hi' } }] }],
        ['null', null],
        ['primitive string', 'error'],
    ])('returns false for %s', (_name, payload) => {
        expect(isProviderErrorPayload(payload)).toBe(false);
    });

    test.each([
        ['Anthropic error event', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }],
        ['empty error object', { error: {} }],
        ['plain string error', { error: 'Provider unavailable' }],
        ['non-empty message string', { message: 'Model is loading' }],
        ['non-empty detail string', { detail: 'Not authenticated' }],
        ['non-empty FastAPI detail array', { detail: [{ msg: 'Field required' }] }],
        ['non-empty detail object', { detail: { error: { message: 'Quota exceeded' } } }],
        ['Gemini array error payload', [{ error: { message: 'API key not valid' } }]],
    ])('returns true for %s', (_name, payload) => {
        expect(isProviderErrorPayload(payload)).toBe(true);
    });

    // Events of a real Claude stream, recorded through an Anthropic-format proxy, as the stream reader receives them.
    test.each([
        ['message_start', '{"type":"message_start","message":{"model":"claude-opus-4-6","id":"msg_011Ci9ugSXchrGpSwCbwBZZs","type":"message","role":"assistant","content":[],"container":null,"stop_reason":null,"stop_sequence":null,"stop_details":null,"usage":{"input_tokens":3,"cache_creation_input_tokens":12382,"cache_read_input_tokens":0,"cache_creation":{"ephemeral_5m_input_tokens":12382,"ephemeral_1h_input_tokens":0},"output_tokens":1,"service_tier":"standard","inference_geo":"global","speed":"standard"},"diagnostics":null}}'],
        ['content_block_start', '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""} }'],
        ['ping', '{"type": "ping"}'],
        ['content_block_delta', '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" bland,"}      }'],
        ['content_block_stop', '{"type":"content_block_stop","index":0     }'],
        ['message_delta', '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null,"stop_details":null,"container":null},"usage":{"input_tokens":3,"cache_creation_input_tokens":12382,"cache_read_input_tokens":0,"output_tokens":30}         }'],
        ['message_stop', '{"type":"message_stop"      }'],
    ])('returns false for the recorded %s event', (_name, data) => {
        expect(isProviderErrorPayload(JSON.parse(data))).toBe(false);
    });
});

describe('hintKindFor', () => {
    test.each([
        [401, REQUEST_ERROR_HINT_KINDS.key],
        [403, REQUEST_ERROR_HINT_KINDS.key],
        [404, REQUEST_ERROR_HINT_KINDS.model],
        [429, REQUEST_ERROR_HINT_KINDS.rate],
        [500, REQUEST_ERROR_HINT_KINDS.down],
        [503, REQUEST_ERROR_HINT_KINDS.down],
        [400, ''],
        [200, ''],
        [0, ''],
    ])('status %i', (status, kind) => {
        expect(hintKindFor(status)).toBe(kind);
    });
});

describe('getRequestErrorHint', () => {
    test.each([
        ['key', 'The provider didn’t accept your API key. Check it in Backend ▸ Connections.'],
        ['model', 'The provider couldn’t find the selected model or address. Check both in Backend ▸ Connections.'],
        ['rate', 'The provider is limiting your requests, or your credits ran out. Wait a moment and try again, or check your account with the provider.'],
        ['down', 'The provider couldn’t be reached or is having problems. Try again in a few minutes.'],
    ])('says what to do about a %s failure', (kind, text) => {
        expect(getRequestErrorHint(kind)).toBe(text);
    });

    test('has nothing to say about an unknown kind', () => {
        expect(getRequestErrorHint('')).toBe('');
        expect(getRequestErrorHint('other')).toBe('');
    });
});

describe('describeRequestError', () => {
    test('prefers the provider message over the HTTP reason', () => {
        expect(describeRequestError({ status: 401, statusText: 'Unauthorized', body: '{"error":{"message":"Bad key"}}' }))
            .toEqual({ message: 'Bad key', hintKind: REQUEST_ERROR_HINT_KINDS.key });
    });

    test('falls back to the HTTP reason, then to the status number', () => {
        expect(describeRequestError({ status: 404, statusText: 'Not Found', body: '' }).message).toBe('Not Found');
        expect(describeRequestError({ status: 404 }).message).toBe('Unknown error (404)');
        expect(describeRequestError({}).message).toBe('Unknown error');
    });

    test('lets a message extracted by the caller win', () => {
        expect(describeRequestError({ status: 400, message: 'Own text', body: '{"message":"Other"}' }).message).toBe('Own text');
    });
});

describe('createFailedResponseError', () => {
    test('carries the provider message', () => {
        expect(createFailedResponseError({ status: 429, body: '{"error":{"message":"Slow down"}}' }).message).toBe('Slow down');
    });

    test('keeps the status wording when the provider said nothing', () => {
        expect(createFailedResponseError({ status: 502, body: '<html></html>' }).message).toBe('Got response status 502');
    });
});

describe('getFailureStatus', () => {
    const fakeResponse = (status, upstream) => ({ status, headers: new Headers(upstream ? { 'X-Upstream-Status': upstream } : {}) });

    test('reads the original status of a provider 401 that the server turned into 400', () => {
        expect(getFailureStatus(fakeResponse(400, '401'))).toBe(401);
    });

    test('uses the response status otherwise', () => {
        expect(getFailureStatus(fakeResponse(429))).toBe(429);
        expect(getFailureStatus(fakeResponse(400, 'nope'))).toBe(400);
    });
});

describe('getThrownResponseFailure', () => {
    test('accepts the error body the text completion route throws', () => {
        const body = { error: true, status: 401, response: 'Bad key' };
        expect(getThrownResponseFailure(body)).toEqual({ status: 401, body });
    });

    test('keeps an error body that has no text, so the status hint still shows', () => {
        const body = { error: true, status: 403, response: '<html></html>' };
        expect(getThrownResponseFailure(body)).toEqual({ status: 403, body });
    });

    test('treats a network failure code as a provider that could not be reached', () => {
        const body = { error: true, status: 'ECONNREFUSED', response: 'fetch failed' };
        expect(getThrownResponseFailure(body)).toEqual({ status: 503, body });
    });

    test('ignores real errors and bodies with nothing to say', () => {
        expect(getThrownResponseFailure(new Error('x'))).toBeNull();
        expect(getThrownResponseFailure('x')).toBeNull();
        expect(getThrownResponseFailure(null)).toBeNull();
        expect(getThrownResponseFailure({ choices: [] })).toBeNull();
    });
});

describe('showRequestError', () => {
    test('shows a plain string when no hint fits', () => {
        const toast = { error: jest.fn() };
        showRequestError({ title: 'Chat Completion API', status: 400, body: '{"error":{"message":"Too many tokens"}}', toast });
        expect(toast.error).toHaveBeenCalledWith('Too many tokens', 'Chat Completion API', {});
    });

    test('shows the message and the hint as DOM, never as markup', () => {
        const toast = { error: jest.fn() };
        showRequestError({ title: 'Chat Completion API', status: 401, body: '{"error":{"message":"<b>Bad</b> key"}}', toast });

        const [content, title, options] = toast.error.mock.calls[0];
        expect(title).toBe('Chat Completion API');
        expect(options.escapeHtml).toBe(false);
        expect(content.children).toHaveLength(2);
        expect(content.children[0].textContent).toBe('<b>Bad</b> key');
        expect(content.children[0].querySelector('b')).toBeNull();
        expect(content.children[1].dataset.sbRequestErrorHint).toBe(REQUEST_ERROR_HINT_KINDS.key);
        expect(content.children[1].hasAttribute('data-sb-copy-placeholder')).toBe(false);
        expect(content.children[1].textContent).toBe(getRequestErrorHint(REQUEST_ERROR_HINT_KINDS.key));
    });

    test('passes extra toast options through', () => {
        const toast = { error: jest.fn() };
        showRequestError({ title: 'T', status: 500, message: 'x', toastOptions: { timeOut: 10000 }, toast });
        expect(toast.error.mock.calls[0][2]).toEqual({ timeOut: 10000, escapeHtml: false });
    });
});

describe('noteServerAnswer', () => {
    const answer = (status, headers = {}) => ({ status, ok: status < 400, headers: new Map(Object.entries(headers)) });
    const note = async (...args) => {
        jest.clearAllMocks();
        noteServerAnswer(...args);
        await new Promise(resolve => setTimeout(resolve, 0));
    };

    test.each([
        ['X-Chat-Recovered', 'reportRecoveredChat'],
        ['X-Conversations-Not-Renamed', 'reportIncompleteRename'],
        ['X-Conversations-Not-Deleted', 'reportKeptConversations'],
    ])('tells the user what %s says, with the name', async (header, report) => {
        await note(answer(200, { [header]: '1' }), 'Rin');
        expect(reports[report].mock.calls).toEqual([['Rin']]);
        expect(Object.values(reports).filter(mock => mock.mock.calls.length)).toHaveLength(1);
        expect(showSignedOut).not.toHaveBeenCalled();
        expect(checkSignIn).not.toHaveBeenCalled();
    });

    test('says nothing for an ordinary answer, also one without headers', async () => {
        await note(answer(200));
        await note({ ok: true, status: 200 });
        await note(answer(500));
        for (const mock of [...Object.values(reports), showSignedOut, checkSignIn]) {
            expect(mock).not.toHaveBeenCalled();
        }
    });

    test('tells an account that was signed out from a token that is stale', async () => {
        await note(answer(403, { 'X-Signed-Out': 'true' }));
        expect([showSignedOut, checkSignIn].map(mock => mock.mock.calls.length)).toEqual([1, 0]);
        await note(answer(403));
        expect([showSignedOut, checkSignIn].map(mock => mock.mock.calls.length)).toEqual([0, 1]);
    });
});
