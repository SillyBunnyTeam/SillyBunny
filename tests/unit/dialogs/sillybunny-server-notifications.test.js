/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/scripts/${relative}`, import.meta.url));
const MINUTE = 60_000;
/** The name that the app gives a chat, which the user has never chosen. */
const UNNAMED = 'Seraphina - 2026-12-29@15h07m55s628ms';

const keyOfChat = ({ chat: { avatar = '', group = '' }, file }) => JSON.stringify([avatar, group, file]);
/** The chat on screen. */
const open = { chat: null };
const isGenerating = jest.fn(() => false);
const openRoleplayChat = jest.fn(async (target) => {
    open.chat = target;
    return true;
});
const openShellTarget = jest.fn();
const noteServerAnswer = jest.fn();

await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/script.js', import.meta.url)), () => ({
    getRequestHeaders: () => ({ 'X-CSRF-Token': 'token' }),
    isGenerating,
}));
await jest.unstable_mockModule(pub('server-generations.js'), () => ({
    getChatName: ({ chat, file }) => (file === UNNAMED ? { 'Seraphina.png': 'Seraphina', 1700000000: 'The Crew' }[chat.avatar || chat.group] : file),
    getTargetKey: keyOfChat,
    isOpenChat: target => open.chat !== null && keyOfChat(open.chat) === keyOfChat(target),
    openRoleplayChat,
}));
await jest.unstable_mockModule(pub('sillybunny-conversation/context.js'), () => ({ getConversationChatName: (conversationId, chatId) => `${conversationId} ${chatId}` }));
await jest.unstable_mockModule(pub('i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('sillybunny-home/shell-targets.js'), () => ({ openShellTarget }));
const notices = await import(pub('sillybunny-request-errors.js'));
await jest.unstable_mockModule(pub('sillybunny-request-errors.js'), () => ({ ...notices, noteServerAnswer }));

const harness = useToastrHarness();
const { advance, finishAnimations, flush } = harness;

/** @type {typeof import('../../../public/scripts/sillybunny-server-notifications.js')} */
let server;
let store;
/** What POST /open answers. */
let held = [];
let requests = [];
let nextId = 0;

const entry = (kind, values = {}, minutesAgo = 0) => ({ id: `entry-${nextId += 1}`, kind, time: Date.now() - minutesAgo * MINUTE, values });
const reply = (values = {}, minutesAgo = 0) => entry('reply-ready', { chat: 'Old day', preview: 'The forest stirs.', avatar: 'Seraphina.png', group: '', ...values }, minutesAgo);
const part = (card, name) => card.querySelector(`.toast-${name}`)?.textContent ?? '';
const listed = () => store.entries.map(({ entry: { element, type } }) => [type, part(element, 'title'), part(element, 'message')]);
const banners = () => harness.toastQueue.getNotificationQueue().shown;
const dismissals = () => requests.filter(({ url }) => url.endsWith('/dismiss')).flatMap(({ body }) => body.ids);
const cardAt = index => store.entries[index].entry.element;
const press = async (card) => {
    window.jQuery(card).trigger('click');
    await advance(300);
    await finishAnimations();
    for (let turn = 0; turn < 6; turn += 1) await flush();
};

/** The server: it lists what is held, less what was dismissed. */
async function answer(url, { body }) {
    requests.push({ url, body: JSON.parse(body) });
    const list = { notifications: JSON.parse(JSON.stringify(held.filter(({ id }) => !dismissals().includes(id)))) };
    return { ok: true, status: 200, json: async () => list };
}

beforeAll(async () => {
    globalThis.toastr = harness.toastr;
    server = await import('../../../public/scripts/sillybunny-server-notifications.js');
    store = harness.toastQueue.notificationStore;
    notices.followNotificationStore(store);
});

beforeEach(() => {
    held = [];
    requests = [];
    open.chat = null;
    isGenerating.mockReturnValue(false);
    jest.clearAllMocks();
    globalThis.fetch = jest.fn(answer);
});

describe('the entries of the server', () => {
    test('are cards of the list with the approved words, newest first, each at its own time and without a banner', async () => {
        harness.toastr.warning('One minute old', 'A message of the page');
        await advance(MINUTE);
        await finishAnimations();
        held = [
            entry('backups-failing', {}, 0.5),
            entry('backup-incomplete', { count: 3 }, 10),
            entry('reply-ready', { chat: 'Old day', preview: 'The forest stirs.', avatar: 'Seraphina.png', group: '' }, 20),
            entry('plugin-failed', { plugin: 'clock' }, 30),
            entry('migration-incomplete', { count: 2 }, 40),
        ];
        await server.syncServerNotifications();

        expect(banners()).toEqual([]);
        expect(listed()).toEqual([
            ['error', 'Your backups could not be saved', 'Check that the server has free disk space and can write to its backups folder'],
            ['warning', 'A message of the page', 'One minute old'],
            ['warning', 'Your backup is incomplete', '3 files were left out of the archive'],
            ['info', 'Reply in “Old day” is ready', 'The forest stirs.'],
            ['error', 'Server plugin “clock” could not start', 'Please check SillyBunny’s server console for details'],
            ['error', '2 user files could not be moved', 'Please check SillyBunny’s server console for details'],
        ]);
        expect(store.entries.filter(({ time }) => time === held[1].time)).toHaveLength(1);
    });

    test('have words of their own for one file', async () => {
        held = [entry('backup-incomplete', { count: 1 }, 1), entry('migration-incomplete', { count: 1 }, 2)];
        await server.syncServerNotifications();
        expect(listed().map(([, title, text]) => [title, text])).toEqual([
            ['Your backup is incomplete', '1 file was left out of the archive'],
            ['1 user file could not be moved', 'Please check SillyBunny’s server console for details'],
        ]);
    });

    test('show values as text, and a kind that this page does not know not at all', async () => {
        held = [entry('plugin-failed', { plugin: '<img src=x>' }), entry('later-version', { html: '<b>new</b>' })];
        await server.syncServerNotifications();

        expect(listed()).toHaveLength(1);
        expect(listed()[0][1]).toBe('Server plugin “<img src=x>” could not start');
        expect(cardAt(0).querySelector('img')).toBeNull();
    });

    test('come once however often the list opens, and go when the server has taken them back', async () => {
        held = [entry('backups-failing'), entry('plugin-failed', { plugin: 'clock' })];
        await server.syncServerNotifications();
        await server.syncServerNotifications();
        expect(listed()).toHaveLength(2);

        held = [held[1]];
        await server.syncServerNotifications();
        expect(listed().map(([, title]) => title)).toEqual(['Server plugin “clock” could not start']);
        expect(dismissals()).toEqual([]);
    });

    test('are dismissed on the server too, once, and do not come back from an answer that was on its way', async () => {
        held = [entry('backups-failing')];
        await server.syncServerNotifications();
        store.clear();
        await flush();
        expect(dismissals()).toEqual([held[0].id]);

        await server.syncServerNotifications();
        expect(listed()).toEqual([]);
        expect(dismissals()).toEqual([held[0].id]);
    });

    test('are asked for in order, so an answer that is late takes no newer entry away', async () => {
        const [older, newer] = [entry('backups-failing', {}, 5), entry('plugin-failed', { plugin: 'clock' }, 1)];
        const waiting = [];
        globalThis.fetch.mockImplementation((url) => {
            requests.push({ url });
            return new Promise(resolve => waiting.push(list => resolve({ ok: true, status: 200, json: async () => ({ notifications: list }) })));
        });
        const syncs = [server.syncServerNotifications(), server.syncServerNotifications()];
        await flush();
        expect(requests).toHaveLength(1);

        waiting[0]([older]);
        await flush();
        await flush();
        waiting[1]([newer, older]);
        await Promise.all(syncs);
        expect(listed()).toHaveLength(2);
    });

    test('stay when their banner came while an older answer was on its way', async () => {
        const notification = reply();
        let respond;
        globalThis.fetch.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
        const sync = server.syncServerNotifications();
        await flush();
        server.showServerNotification(notification, { banner: true });
        respond({ ok: true, status: 200, json: async () => ({ notifications: [] }) });
        await sync;
        expect(banners()).toHaveLength(1);
    });

    test.each([
        ['cannot be reached', () => Promise.reject(new TypeError('offline'))],
        ['refuses', () => Promise.resolve({ ok: false, status: 502 })],
    ])('stay dismissed when the server %s, and the dismissal is sent again', async (_name, fail) => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        held = [entry('backups-failing')];
        await server.syncServerNotifications();
        globalThis.fetch.mockImplementationOnce(fail);
        store.clear();
        await flush();
        await flush();
        expect(dismissals()).toEqual([]);

        await server.syncServerNotifications();
        expect(dismissals()).toEqual([held[0].id]);
        expect(listed()).toEqual([]);
        await server.syncServerNotifications();
        expect(dismissals()).toHaveLength(1);
    });

    test('take the dot away when they have arrived, and a ping from before does not bring it back', async () => {
        const settlePing = store.expectUnloaded();
        store.expectUnloaded()(true);
        globalThis.fetch.mockResolvedValue({ ok: false, status: 502 });
        await server.syncServerNotifications();
        expect(store.indicator).toBe('unseen');

        globalThis.fetch.mockImplementation(answer);
        await server.syncServerNotifications();
        expect(store.indicator).toBe('none');
        settlePing(true);
        expect(store.indicator).toBe('none');
    });

    test('leave the list alone when the server refuses, and the refusal is looked at', async () => {
        held = [entry('backups-failing')];
        await server.syncServerNotifications();
        const refusal = { ok: false, status: 403 };
        globalThis.fetch.mockResolvedValueOnce(refusal);
        await server.syncServerNotifications();

        expect(listed()).toHaveLength(1);
        expect(noteServerAnswer).toHaveBeenLastCalledWith(refusal);
    });

    test('a press on a plugin that failed opens the Server page', async () => {
        held = [entry('plugin-failed', { plugin: 'clock' })];
        await server.syncServerNotifications();
        await press(cardAt(0));

        expect(openShellTarget).toHaveBeenCalledWith('server');
        expect(listed()).toEqual([]);
    });
});

describe('a reply that is ready', () => {
    test('shows a banner once when the page has waited for it, and is then the entry of the server', async () => {
        const notification = reply();
        server.showServerNotification(notification, { banner: true });
        server.showServerNotification(notification, { banner: true });
        expect(banners().map(card => [part(card, 'title'), part(card, 'message')])).toEqual([['Reply in “Old day” is ready', 'The forest stirs.']]);

        await advance(4000);
        await finishAnimations();
        held = [notification];
        await server.syncServerNotifications();
        expect(listed()).toHaveLength(1);
    });

    test.each([
        ['a character', {}, { chat: { avatar: 'Seraphina.png' }, file: 'Old day' }],
        ['a group', { avatar: '', group: '1700000000' }, { chat: { group: '1700000000' }, file: 'Old day' }],
    ])('a press opens the chat of %s, and the entry is dismissed', async (_name, values, target) => {
        held = [reply(values)];
        await server.syncServerNotifications();
        await press(cardAt(0));

        expect(openRoleplayChat.mock.calls).toEqual([[target]]);
        expect(listed()).toEqual([]);
        expect(dismissals()).toEqual([held[0].id]);
    });

    test('names a chat that the user has not named by its character or group', async () => {
        held = [reply({ chat: UNNAMED }), reply({ chat: UNNAMED, avatar: '', group: '1700000000' })];
        await server.syncServerNotifications();
        expect(listed().map(([, title]) => title).sort()).toEqual(['Reply in “Seraphina” is ready', 'Reply in “The Crew” is ready']);
    });

    test('keeps its place and is not dismissed when a press did not open its chat', async () => {
        held = [entry('backups-failing', {}, 1), reply({}, 5), entry('plugin-failed', { plugin: 'clock' }, 9)];
        await server.syncServerNotifications();
        openRoleplayChat.mockResolvedValueOnce(false);
        await press(cardAt(1));

        expect(listed().map(([, title]) => title)).toEqual(['Your backups could not be saved', 'Reply in “Old day” is ready', 'Server plugin “clock” could not start']);
        expect(dismissals()).toEqual([]);
        await press(cardAt(1));
        expect(dismissals()).toEqual([held[1].id]);
    });

    test('goes when a press finds that its chat is gone', async () => {
        held = [reply()];
        await server.syncServerNotifications();
        openRoleplayChat.mockResolvedValueOnce(null);
        await press(cardAt(0));
        expect(listed()).toEqual([]);
        expect(dismissals()).toEqual([held[0].id]);
    });

    test('a press while a reply is written keeps the entry for later', async () => {
        isGenerating.mockReturnValue(true);
        held = [reply()];
        await server.syncServerNotifications();
        await press(cardAt(0));

        expect(openRoleplayChat).not.toHaveBeenCalled();
        expect(listed().map(([, title]) => title)).toEqual(['Reply in “Old day” is ready']);
        expect(dismissals()).toEqual([]);
    });

    test('goes when its chat opens in another way, or was renamed or deleted, and only then', async () => {
        held = [reply(), reply({ avatar: 'Rin.png', preview: 'Rin laughs.' }), reply({ avatar: '', group: '1700000000', preview: 'All laugh.' })];
        await server.syncServerNotifications();
        open.chat = { chat: { avatar: 'Seraphina.png' }, file: 'Other day' };
        notices.settleNotices();
        expect(listed()).toHaveLength(3);

        open.chat = { chat: { avatar: 'Seraphina.png' }, file: 'Old day' };
        notices.settleNotices();
        await flush();
        expect(listed().map(([, , text]) => text).sort()).toEqual(['All laugh.', 'Rin laughs.']);

        // What server-generations.js does for a chat that was renamed or deleted.
        notices.withdrawNotices(({ chat }) => chat?.chat.avatar === 'Rin.png');
        await flush();
        await flush();
        expect(listed().map(([, , text]) => text)).toEqual(['All laugh.']);
        expect(dismissals().sort()).toEqual([held[0].id, held[1].id].sort());
    });
});

describe('what the server adds to an answer', () => {
    const words = card => [part(card, 'title'), part(card, 'message')];

    test.each([
        ['reportIncompleteRename', 'warning', 'Rename of <b>Rin</b> is incomplete', 'Some conversations will still use the old name'],
        ['reportKeptConversations', 'error', 'Some conversations with <b>Rin</b> could not be deleted', 'Their files are still saved on the server'],
    ])('%s says it once for each character in the approved words, with the name as text', async (report, type, title, text) => {
        server[report]({ id: 'Rin.png', name: '<b>Rin</b>' });
        server[report]({ id: 'Rin.png', name: '<b>Rin</b>' });
        server[report]({ id: 'Rin1.png', name: '<b>Rin</b>' });
        store.open({ arrive() {}, leave: (_element, remove) => remove(), close() {} });

        const cards = store.entries.map(record => record.entry.element);
        expect(cards.map(words)).toEqual([[title, text], [title, text]]);
        expect(cards[0].classList.contains(`toast-${type}`)).toBe(true);
        expect(cards[0].querySelector('b')).toBeNull();
        store.close();
    });

    test('names a chat that came from its recovery copy as the user knows it, in either mode, and once for each chat', async () => {
        const report = file => server.reportRecoveredChat({ chat: { avatar: 'Seraphina.png' }, file });
        await report(UNNAMED);
        await report(UNNAMED);
        await report('Old day');
        await server.reportRecoveredChat({ conversationId: 'Rin', chatId: 'main' });
        store.open({ arrive() {}, leave: (_element, remove) => remove(), close() {} });

        const text = 'The chat file was damaged or missing. The newest messages may be lost';
        expect(store.entries.map(record => words(record.entry.element))).toEqual([
            ['“Rin main” was opened from a recovery copy', text],
            ['“Old day” was opened from a recovery copy', text],
            ['“Seraphina” was opened from a recovery copy', text],
        ]);
        store.close();
    });
});
