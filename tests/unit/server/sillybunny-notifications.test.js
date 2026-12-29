import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';

import { ADMIN, MEMBER, readReply, startAccountServer } from '../../support/util/user-account-harness.js';

const UNSEEN = 'x-unseen-notifications';
const SIGNED_OUT = 'x-signed-out';

let accounts;
let list;

beforeAll(async () => {
    accounts = await startAccountServer();
    list = await import('../../../src/sillybunny-notifications.js');
});

beforeEach(async () => {
    await accounts.reset();
    list.resetNotificationsForTests();
});

afterAll(() => accounts.close());

const open = async client => (await readReply(await client.post('/api/sillybunny/notifications/open'))).body.notifications;
const dismiss = (client, body) => client.post('/api/sillybunny/notifications/dismiss', body);
const countOnPing = async client => (await client.post('/api/ping')).headers.get(UNSEEN);

describe('the list of server notifications', () => {
    test('a second entry about the same thing takes the place of the first', () => {
        list.raiseNotification('one', 'backup-incomplete', { count: 1 });
        list.raiseNotification('one', 'backup-incomplete', { count: 2 });
        list.raiseNotification('one', 'reply-ready', { chat: 'A' }, 'chat a');
        list.raiseNotification('one', 'reply-ready', { chat: 'B' }, 'chat b');

        const entries = list.openNotifications({ handle: 'one' });
        expect(entries).toHaveLength(3);
        expect(entries.filter(({ kind }) => kind === 'backup-incomplete').map(({ values }) => values)).toEqual([{ count: 2 }]);
    });

    test('a withdrawn entry is gone, and the others stay', () => {
        list.raiseNotification('one', 'reply-ready', { chat: 'A' }, 'chat a');
        list.raiseNotification('one', 'reply-ready', { chat: 'B' }, 'chat b');
        list.withdrawNotification('one', 'reply-ready', 'chat a');

        expect(list.openNotifications({ handle: 'one' }).map(({ values }) => values.chat)).toEqual(['B']);
    });

    test('holds a limited number of short entries, and only the values that their text needs', () => {
        for (let index = 0; index < 30; index++) {
            list.raiseNotification('one', 'plugin-failed', { plugin: `${index} ${'x'.repeat(5000)}`, path: '/srv/data', error: 'ENOSPC' }, String(index));
        }

        const entries = list.openNotifications({ handle: 'one' });
        expect(entries).toHaveLength(list.MAX_NOTIFICATIONS_PER_LIST);
        expect(entries.some(({ values }) => values.plugin.startsWith('9 '))).toBe(false);
        for (const { values } of entries) {
            expect(Object.keys(values)).toEqual(['plugin']);
            expect(values.plugin.length).toBeLessThanOrEqual(200);
        }
    });
});

describe('the routes of the server notifications', () => {
    test('an account sees its own entries, and only an administrator sees the shared ones', async () => {
        list.raiseNotification(MEMBER.handle, 'backups-failing');
        list.raiseNotification(list.ADMINISTRATORS, 'plugin-failed', { plugin: 'clock' });
        const [admin, member] = await Promise.all([accounts.loginAs(ADMIN), accounts.loginAs(MEMBER)]);

        expect((await open(member)).map(({ kind }) => kind)).toEqual(['backups-failing']);
        expect(await open(admin)).toEqual([{ id: expect.any(String), kind: 'plugin-failed', time: expect.any(Number), values: { plugin: 'clock' } }]);
    });

    test('the ping brings the number of entries that the account has not seen, and no entry', async () => {
        const member = await accounts.loginAs(MEMBER);
        expect(await countOnPing(member)).toBe('0');

        list.raiseNotification(MEMBER.handle, 'backups-failing');
        const ping = await member.post('/api/ping');
        expect([ping.status, ping.headers.get(UNSEEN), await ping.text()]).toEqual([204, '1', '']);

        await open(member);
        expect(await countOnPing(member)).toBe('0');
        expect(await open(member)).toHaveLength(1);
    });

    test('an account dismisses an entry for itself alone', async () => {
        const own = list.raiseNotification(MEMBER.handle, 'backups-failing');
        const shared = list.raiseNotification(list.ADMINISTRATORS, 'migration-incomplete', { count: 2 });
        const [admin, member] = await Promise.all([accounts.loginAs(ADMIN), accounts.loginAs(MEMBER)]);

        expect((await dismiss(admin, { ids: [own.id] })).status).toBe(204);
        expect((await dismiss(member, { ids: [shared.id] })).status).toBe(204);
        expect(await open(member)).toHaveLength(1);
        expect(await open(admin)).toHaveLength(1);

        await dismiss(member, { ids: [own.id] });
        await dismiss(admin, { ids: [shared.id] });
        expect(await open(member)).toEqual([]);
        expect(await open(admin)).toEqual([]);
        expect(list.openNotifications({ handle: 'another-admin', admin: true })).toHaveLength(1);
    });

    test.each([
        ['no ids', {}],
        ['an id that is no text', { ids: [{ toString: 'x' }] }],
        ['more ids than an account can have', { ids: Array.from({ length: 41 }, String) }],
    ])('refuses %s', async (_name, body) => {
        const member = await accounts.loginAs(MEMBER);
        expect((await dismiss(member, body)).status).toBe(400);
    });

    test('a deleted account leaves nothing to the next owner of its handle', async () => {
        list.raiseNotification(MEMBER.handle, 'backups-failing');
        const admin = await accounts.loginAs(ADMIN);

        expect((await admin.post('/api/users/delete', { handle: MEMBER.handle })).status).toBe(204);
        expect(list.openNotifications({ handle: MEMBER.handle })).toEqual([]);
    });
});

describe('the mark of an ended session', () => {
    test('is on the refusal of a request that no account made, and on no answer to an account', async () => {
        const visitor = await accounts.client().post('/api/ping');
        expect([visitor.status, visitor.headers.get(SIGNED_OUT), visitor.headers.get(UNSEEN)]).toEqual([403, 'true', null]);

        const member = await accounts.loginAs(MEMBER);
        expect((await member.post('/api/ping')).headers.get(SIGNED_OUT)).toBeNull();
        const forbidden = await member.post('/api/users/get');
        expect([forbidden.status, forbidden.headers.get(SIGNED_OUT)]).toEqual([403, null]);
    });

    test('is on the refusal after a sign-out, and after the account was signed out everywhere', async () => {
        const [member, other] = await Promise.all([accounts.loginAs(MEMBER), accounts.loginAs(MEMBER)]);
        await member.post('/api/users/logout');
        expect((await member.post('/api/ping')).headers.get(SIGNED_OUT)).toBe('true');

        const { default: storage } = await import('node-persist');
        const record = await accounts.account(MEMBER.handle);
        await storage.setItem(accounts.users.toKey(MEMBER.handle), { ...record, sessionEpoch: (record.sessionEpoch ?? 0) + 1 });
        const refused = await other.post('/api/ping');
        expect([refused.status, refused.headers.get(SIGNED_OUT)]).toEqual([403, 'true']);
    });

    test('is on no answer that a cache can keep', async () => {
        expect((await accounts.client().get('/api/users/me')).headers.get(SIGNED_OUT)).toBeNull();
    });
});
