/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const canSendAgain = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-signed-out.js', () => ({ canSendAgain }));
const { fetchSave, fetchWithCsrfRetry, hasHeldSaves, isInvalidCsrfTokenResponse } = await import('../../../public/scripts/csrf-token-refresh.js');

function responseWith(status, body) {
    return new Response(body, { status });
}

describe('the account of a token', () => {
    const loadModule = async () => {
        jest.resetModules();
        return import('../../../public/scripts/csrf-token-refresh.js');
    };

    test('is the one that the page was loaded for, whoever signs in later', async () => {
        const { isTokenForThisPage } = await loadModule();
        expect(isTokenForThisPage({ token: 'a', handle: 'alice' })).toBe(true);
        expect(isTokenForThisPage({ token: 'b', handle: 'bob' })).toBe(false);
        expect(isTokenForThisPage({ token: 'c' })).toBe(false);
        expect(isTokenForThisPage({ token: 'd', handle: 'alice' })).toBe(true);
    });

    test('is another one when a new account has the handle of a deleted one', async () => {
        const { getPageHandle, isTokenForThisPage } = await loadModule();
        expect(getPageHandle()).toBe('');
        expect(isTokenForThisPage({ token: 'a', handle: 'alice', created: 1 })).toBe(true);
        expect(isTokenForThisPage({ token: 'b', handle: 'alice', created: 2 })).toBe(false);
        expect(isTokenForThisPage({ token: 'c', handle: 'alice', created: 1 })).toBe(true);
        // Without accounts the server names no time.
        expect(isTokenForThisPage({ token: 'd', handle: 'alice' })).toBe(true);
        expect(getPageHandle()).toBe('alice');
    });

    test('is not asked for on a server that names none', async () => {
        const { isTokenForThisPage } = await loadModule();
        expect(isTokenForThisPage({ token: 'a' })).toBe(true);
        expect(isTokenForThisPage({ token: 'b' })).toBe(true);
    });
});

describe('CSRF token refresh retry helper', () => {
    test('detects invalid CSRF token responses without consuming the original body', async () => {
        const response = responseWith(403, 'ForbiddenError: Invalid CSRF token. Please refresh the page and try again.');

        await expect(isInvalidCsrfTokenResponse(response)).resolves.toBe(true);
        await expect(response.text()).resolves.toContain('Invalid CSRF token');
    });

    test('refreshes and retries once for invalid CSRF token responses', async () => {
        let token = 'old-token';
        const fetchFn = jest.fn()
            .mockResolvedValueOnce(responseWith(403, 'ForbiddenError: Invalid CSRF token. Please refresh the page and try again.'))
            .mockResolvedValueOnce(responseWith(200, '{"ok":true}'));
        const refreshCsrfToken = jest.fn(async () => {
            token = 'new-token';
        });
        const buildInit = jest.fn(() => ({
            method: 'POST',
            headers: { 'X-CSRF-Token': token },
            body: '{}',
        }));

        const response = await fetchWithCsrfRetry('/api/test', buildInit, { refreshCsrfToken, fetchFn });

        expect(response.status).toBe(200);
        expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
        expect(buildInit).toHaveBeenCalledTimes(2);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        expect(fetchFn.mock.calls[0][1].headers['X-CSRF-Token']).toBe('old-token');
        expect(fetchFn.mock.calls[1][1].headers['X-CSRF-Token']).toBe('new-token');
    });

    test('gives the refusal back when the page may not have a new token', async () => {
        const refusal = responseWith(403, 'Invalid CSRF token. Please refresh the page and try again.');
        const fetchFn = jest.fn().mockResolvedValue(refusal);

        await expect(fetchWithCsrfRetry('/api/test', () => ({ method: 'POST' }), { refreshCsrfToken: async () => null, fetchFn })).resolves.toBe(refusal);
        expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    test('does not retry ordinary forbidden responses', async () => {
        const fetchFn = jest.fn().mockResolvedValue(responseWith(403, 'Forbidden'));
        const refreshCsrfToken = jest.fn();
        const buildInit = jest.fn(() => ({ method: 'POST' }));

        const response = await fetchWithCsrfRetry('/api/test', buildInit, { refreshCsrfToken, fetchFn });

        expect(response.status).toBe(403);
        expect(refreshCsrfToken).not.toHaveBeenCalled();
        expect(fetchFn).toHaveBeenCalledTimes(1);
        expect(buildInit).toHaveBeenCalledTimes(1);
    });

    test('does not loop after a refreshed token is still rejected', async () => {
        const fetchFn = jest.fn()
            .mockResolvedValueOnce(responseWith(403, 'ForbiddenError: Invalid CSRF token. Please refresh the page and try again.'))
            .mockResolvedValueOnce(responseWith(403, 'ForbiddenError: Invalid CSRF token. Please refresh the page and try again.'));
        const refreshCsrfToken = jest.fn(async () => {});
        const buildInit = jest.fn(() => ({ method: 'POST' }));

        const response = await fetchWithCsrfRetry('/api/test', buildInit, { refreshCsrfToken, fetchFn });

        expect(response.status).toBe(403);
        expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        expect(buildInit).toHaveBeenCalledTimes(2);
    });
});

describe('fetchSave', () => {
    let token;
    const send = () => fetchSave('/api/worldinfo/edit', () => ({ method: 'POST', headers: { 'X-CSRF-Token': token }, body: '{}' }));
    const sentTokens = () => globalThis.fetch.mock.calls.map(([, init]) => init.headers['X-CSRF-Token']);

    beforeEach(() => {
        token = 'stale';
        canSendAgain.mockReset();
        canSendAgain.mockImplementation(async () => { token = 'fresh'; return 'signed-in'; });
    });
    const nativeFetch = globalThis.fetch;
    afterEach(() => { globalThis.fetch = nativeFetch; });

    test('sends a refused save again once the account of the page is signed in', async () => {
        const saved = { status: 200, ok: true };
        globalThis.fetch = jest.fn().mockResolvedValueOnce({ status: 403 }).mockResolvedValueOnce(saved);
        await expect(send()).resolves.toBe(saved);
        expect(canSendAgain.mock.calls).toEqual([['stale']]);
        expect(sentTokens()).toEqual(['stale', 'fresh']);
    });

    test('knows the token of a compressed save, whose headers are an object of their own', async () => {
        globalThis.fetch = jest.fn().mockResolvedValueOnce({ status: 403 }).mockResolvedValue({ status: 200 });
        await fetchSave('/api/test', async () => ({ method: 'POST', headers: new Headers({ 'X-CSRF-Token': 'stale' }) }));
        expect(canSendAgain.mock.calls).toEqual([['stale']]);
    });

    test('gives up when the server refuses each new token, and holds the save until then', async () => {
        const refusal = { status: 403 };
        canSendAgain.mockImplementation(async () => {
            expect(hasHeldSaves()).toBe(true);
            return 'renewed';
        });
        globalThis.fetch = jest.fn(async () => refusal);
        await expect(send()).resolves.toBe(refusal);
        expect(globalThis.fetch).toHaveBeenCalledTimes(4);
        expect(hasHeldSaves()).toBe(false);
    });

    test('sends a save that is ready at once, because the page can be closing', () => {
        globalThis.fetch = jest.fn(async () => ({ status: 200 }));
        void send();
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    test('gives back a refusal that has another cause, and any other answer at once', async () => {
        const refusal = { status: 403 };
        canSendAgain.mockResolvedValue(null);
        globalThis.fetch = jest.fn(async () => refusal);
        await expect(send()).resolves.toBe(refusal);
        expect(sentTokens()).toEqual(['stale']);

        const failure = { status: 500 };
        globalThis.fetch = jest.fn(async () => failure);
        await expect(send()).resolves.toBe(failure);
        expect(canSendAgain).toHaveBeenCalledTimes(1);
    });
});
