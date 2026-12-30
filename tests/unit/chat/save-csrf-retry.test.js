/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fetchWithCsrfRetry as realFetchWithCsrfRetry, isTokenForThisPage as realIsTokenForThisPage } from '../../../public/scripts/csrf-token-refresh.js';
import { importScriptModule } from '../../support/util/script-harness.js';

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

/** The answer of the server when the CSRF token of the request is not the token of the session. */
const csrfRefused = () => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    clone: () => ({ text: async () => 'ForbiddenError: Invalid CSRF token. Please refresh the page and try again.' }),
});

const answer = (body = {}) => ({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
});

describe('a save that the server refused for a stale CSRF token', () => {
    test('the chat save fetches a token for this page and saves once more', async () => {
        const sentTokens = [];
        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/csrf-token') return answer({ token: 'token-of-this-page' });
            if (url === '/api/chats/save') {
                sentTokens.push(init.headers['X-CSRF-Token']);
                return sentTokens.length === 1 ? csrfRefused() : answer({ integrity: 'saved' });
            }
            return answer();
        });
        loaded = await importScriptModule({
            fetch: fetchMock,
            mocks: {
                'scripts/csrf-token-refresh.js': {
                    fetchWithCsrfRetry: realFetchWithCsrfRetry,
                    isTokenForThisPage: realIsTokenForThisPage,
                },
            },
        });
        const { script } = loaded;
        script.characters.push({ name: 'Story', avatar: 'story.png', chat: 'story', data: { extensions: {} } });
        script.setCharacterId(0);
        script.setCharacterName('Story');
        script.chat.push({ name: 'Story', mes: 'original', extra: {}, is_user: false });

        await expect(script.saveChat({ throwOnError: true })).resolves.toBe(true);

        expect(sentTokens).toEqual([undefined, 'token-of-this-page']);
    });
});
