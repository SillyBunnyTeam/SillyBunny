import { describe, expect, test } from '@jest/globals';
import { bootApp } from '../../support/app/boot.js';
import { createFakeContext, createFakePage } from '../../support/util/fake-page.js';

/*
 * What a fake context can prove about the reset of the account: when `bootApp()` remembers the settings, when the close of
 * the context writes the backend and the motion flag back, what else the save carries, and with which version. That the server
 * stores it, and that the next spec of a worker finds the account as it was, is proved in tests/e2e/ci/support-modules.e2e.js.
 */

const SETTINGS_URL = 'http://app.test/api/settings/get';

const original = { _version: 4, main_api: 'openai', power_user: { reduced_motion: false } };

/**
 * A context whose own request client answers like the settings routes of the server and keeps what it is sent.
 * @param {object} held The settings that the server holds when the test ends.
 * @param {{ saveStatus?: number }} [options]
 */
function contextOf(held, { saveStatus = 200 } = {}) {
    const requests = [];
    const context = createFakeContext();
    context.request = {
        get: async (path) => { requests.push(['get', path]); return { json: async () => ({ token: 'token' }) }; },
        post: async (path, { headers, data }) => {
            requests.push(['post', path, headers['X-CSRF-Token'], data]);
            if (path === '/api/settings/get') return { json: async () => ({ settings: JSON.stringify(held) }) };
            return { ok: () => saveStatus < 400, status: () => saveStatus, text: async () => 'refused' };
        },
    };
    return { context, requests, saves: () => requests.filter(([, path]) => path === '/api/settings/save') };
}

/** Boots a fake page of the context, and has the page read the settings once, as the app does. */
async function bootAndRead(context, writes, answered = original) {
    const page = createFakePage({ context, server: () => ({ json: { settings: JSON.stringify(answered) } }) });
    await bootApp(page, { writes });
    await page.send(SETTINGS_URL);
    return page;
}

describe('the account of a context that booted with real writes', () => {
    test('gets the backend and the motion flag back, on top of what the server holds, with its version', async () => {
        const left = { ...original, _version: 7, main_api: 'textgenerationwebui', power_user: { reduced_motion: true, theme: 'Mine' }, accountStorage: { seen: 'yes' } };
        const { context, saves } = contextOf(left);
        await bootAndRead(context, 'real');

        await context.close();

        expect(saves()).toEqual([['post', '/api/settings/save', 'token', {
            _version: 7,
            main_api: 'openai',
            power_user: { reduced_motion: false, theme: 'Mine' },
            accountStorage: { seen: 'yes' },
        }]]);
        expect(context.calls.map(([name]) => name)).toEqual(['setOffline', 'close']);
    });

    test('gets a setting back that the first answer did not hold by removing it', async () => {
        const { context, saves } = contextOf({ ...original, power_user: { reduced_motion: true } });
        await bootAndRead(context, 'real', { _version: 4, main_api: 'openai', power_user: {} });

        await context.close();

        expect(saves()[0][3].power_user).toEqual({});
    });

    test('leaves the rest of the account as it is, because the app builds it as it starts', async () => {
        const { context, saves } = contextOf({ ...original, _version: 9, firstRun: false, extension_settings: { note: {} }, accountStorage: { seen: 'yes' } });
        await bootAndRead(context, 'real', { ...original, firstRun: true });

        await context.close();

        expect(saves()).toEqual([]);
    });

    test('is remembered from the first answer, not from a later one that holds what the spec saved', async () => {
        const { context, saves } = contextOf({ ...original, _version: 6, main_api: 'koboldhorde' });
        const page = await bootAndRead(context, 'real');
        await page.send(SETTINGS_URL);

        await context.close();

        expect(saves()[0][3].main_api).toBe('openai');
    });

    test('is written back once when the context is closed twice', async () => {
        const { context, requests, saves } = contextOf({ ...original, _version: 5, main_api: 'koboldhorde' });
        await bootAndRead(context, 'real');

        await context.close();
        await context.close();

        expect(saves()).toHaveLength(1);
        expect(requests.filter(([, path]) => path === '/api/settings/get')).toHaveLength(1);
    });

    test('is written back before the context closes, and a refused save fails the close after the context is closed', async () => {
        const { context } = contextOf({ ...original, main_api: 'koboldhorde' }, { saveStatus: 409 });
        await bootAndRead(context, 'real');

        await expect(context.close()).rejects.toThrow('could not be given back after the test: 409 refused');

        expect(context.calls.map(([name]) => name)).toEqual(['setOffline', 'close']);
    });
});

describe('the account of a context that booted with stubbed writes', () => {
    test('is not read or written, because no save of the spec reaches it', async () => {
        const { context, requests } = contextOf({ ...original, main_api: 'koboldhorde' });
        await bootAndRead(context, 'stubbed');

        await context.close();

        expect(requests).toEqual([]);
    });
});
