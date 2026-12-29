/* global globalThis */
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';

import { createI18nMock } from '../../support/util/i18n-mock.js';

const openShellTarget = jest.fn();

let doInstallNoticeCheck;
let doUpdateCheck;
let INSTALL_NOTICE_STORAGE_KEY;

beforeAll(async () => {
    jest.unstable_mockModule('../../../public/script.js', () => ({ getRequestHeaders: jest.fn(() => ({})) }));
    jest.unstable_mockModule('../../../public/scripts/events.js', () => ({ eventSource: { once: jest.fn() }, event_types: { APP_READY: 'app_ready' } }));
    jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ isAdmin: jest.fn(() => true) }));
    jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: jest.fn(), setItem: jest.fn() } }));
    jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
    jest.unstable_mockModule('../../../public/scripts/sillybunny-home/shell-targets.js', () => ({ openShellTarget }));
    ({ doInstallNoticeCheck, doUpdateCheck, INSTALL_NOTICE_STORAGE_KEY } = await import('../../../public/scripts/sillybunny-install-notice.js'));
});

function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: jest.fn(key => values.get(key) ?? null),
        setItem: jest.fn((key, value) => values.set(key, value)),
    };
}

function respondWith(installType, ok = true) {
    return jest.fn(async () => ({ ok, json: async () => ({ installType }) }));
}

const now = new Date('2026-10-04T12:00:00Z');

describe('non-Git install notice', () => {
    test('notifies admins of unsupported installs once per day', async () => {
        const storage = createStorage();
        const notify = jest.fn();
        const fetchImpl = respondWith('unsupported');
        const deps = { storage, notify, fetchImpl, checkAdmin: () => true, getHeaders: () => ({}), now };

        await expect(doInstallNoticeCheck(deps)).resolves.toBe(true);
        await expect(doInstallNoticeCheck(deps)).resolves.toBe(false);

        expect(notify).toHaveBeenCalledTimes(1);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl).toHaveBeenCalledWith('/api/server-admin/install-type', expect.objectContaining({ method: 'POST' }));
        expect(storage.getItem(INSTALL_NOTICE_STORAGE_KEY)).toBe(now.toDateString());
    });

    test('stays quiet for Git and Docker installs', async () => {
        const notify = jest.fn();
        for (const installType of ['git', 'docker']) {
            await expect(doInstallNoticeCheck({ storage: createStorage(), notify, fetchImpl: respondWith(installType), checkAdmin: () => true, getHeaders: () => ({}), now })).resolves.toBe(false);
        }
        expect(notify).not.toHaveBeenCalled();
    });

    test('skips non-admins without a request', async () => {
        const fetchImpl = respondWith('unsupported');
        await expect(doInstallNoticeCheck({ storage: createStorage(), notify: jest.fn(), fetchImpl, checkAdmin: () => false, getHeaders: () => ({}), now })).resolves.toBe(false);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('retries on a later load when the request fails', async () => {
        const storage = createStorage();
        await expect(doInstallNoticeCheck({ storage, notify: jest.fn(), fetchImpl: respondWith('unsupported', false), checkAdmin: () => true, getHeaders: () => ({}), now })).resolves.toBe(false);
        await expect(doInstallNoticeCheck({ storage, notify: jest.fn(), fetchImpl: jest.fn(async () => { throw new Error('offline'); }), checkAdmin: () => true, getHeaders: () => ({}), now })).resolves.toBe(false);
        expect(storage.setItem).not.toHaveBeenCalled();
    });
});

describe('the daily update check', () => {
    const today = new Date('2026-10-04T12:00:00Z');
    const tomorrow = new Date('2026-10-05T12:00:00Z');
    const UPDATE = { commit: 'aaa', changes: 12, version: '2.1.0' };
    const answer = (update, ok = true) => jest.fn(async () => ({ ok, json: async () => ({ update }) }));
    const check = (storage, fetchImpl, overrides = {}) => doUpdateCheck({ storage, fetchImpl, checkAdmin: () => true, getHeaders: () => ({}), now: today, ...overrides });
    const info = jest.fn();

    afterEach(() => {
        info.mockClear();
        openShellTarget.mockClear();
        delete globalThis.toastr;
    });

    test.each([
        ['with the version', UPDATE, 'Version 2.1.0 is ready to install with 12 changes'],
        ['without a version that is the installed one', { ...UPDATE, version: '' }, '12 changes are ready to install'],
        ['with the version and one change', { ...UPDATE, changes: 1 }, 'Version 2.1.0 is ready to install with 1 change'],
        ['of one change', { ...UPDATE, changes: 1, version: '' }, '1 change is ready to install'],
    ])('tells of an update %s, and a click opens the Server page', async (_name, update, text) => {
        globalThis.toastr = { info };
        await expect(check(createStorage(), answer(update))).resolves.toBe(true);

        expect(info.mock.calls).toEqual([[text, 'A new SillyBunny update is available!', { escapeHtml: true, onclick: expect.any(Function) }]]);
        info.mock.calls[0][2].onclick();
        expect(openShellTarget).toHaveBeenCalledWith('server');
    });

    test('asks once a day, and tells of each update once', async () => {
        const storage = createStorage();
        const notify = jest.fn();
        const fetchImpl = answer(UPDATE);
        await check(storage, fetchImpl, { notify });
        await check(storage, fetchImpl, { notify });
        expect(fetchImpl).toHaveBeenCalledTimes(1);

        await check(storage, fetchImpl, { notify, now: tomorrow });
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledTimes(1);

        await check(storage, answer({ ...UPDATE, commit: 'bbb' }), { notify, now: new Date('2026-10-06T12:00:00Z') });
        expect(notify).toHaveBeenCalledTimes(2);
    });

    test('says nothing without an update', async () => {
        const notify = jest.fn();
        await expect(check(createStorage(), answer(null), { notify })).resolves.toBe(false);
        expect(notify).not.toHaveBeenCalled();
    });

    test('asks nothing for a member, or when the switch is off', async () => {
        const fetchImpl = answer(UPDATE);
        await check(createStorage(), fetchImpl, { checkAdmin: () => false });
        await check(createStorage({ sillybunny_update_check_off: 'true' }), fetchImpl);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('asks again on the same day after a check that failed', async () => {
        const storage = createStorage();
        const notify = jest.fn();
        await check(storage, answer(UPDATE, false), { notify });
        await check(storage, jest.fn(async () => { throw new Error('offline'); }), { notify });
        expect(notify).not.toHaveBeenCalled();
        await check(storage, answer(UPDATE), { notify });
        expect(notify).toHaveBeenCalledTimes(1);
    });
});
