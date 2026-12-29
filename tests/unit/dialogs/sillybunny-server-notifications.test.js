/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/scripts/${relative}`, import.meta.url));
const CHAT_CHANGED = 'chat_id_changed';
const MINUTE = 60_000;

const app = new EventEmitter();
/** The chat that is open. Its owner is the first character throughout, because a module mock copies its values once. */
const open = { chat: undefined };
const script = {
    characters: [{ avatar: 'Seraphina.png' }, { avatar: 'Rin.png' }],
    isGenerating: jest.fn(() => false),
    openCharacterChat: jest.fn(async (chat) => { open.chat = chat; }),
};
const openGroupChat = jest.fn(async (_group, chat) => { open.chat = chat; });
const openItem = jest.fn(async (_item, showChat) => {
    showChat();
    open.chat = 'Last chat';
    return true;
});
const openShellTarget = jest.fn();
const noteServerAnswer = jest.fn();

await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/script.js', import.meta.url)), () => ({
    ...script,
    eventSource: { on: (name, handler) => app.on(name, handler) },
    event_types: { CHAT_CHANGED },
    getCurrentChatId: () => open.chat,
    getRequestHeaders: () => ({ 'X-CSRF-Token': 'token' }),
    this_chid: 0,
}));
await jest.unstable_mockModule(pub('group-chats.js'), () => ({ groups: [{ id: '1700000000', chats: ['Old day'] }], openGroupChat, selected_group: null }));
await jest.unstable_mockModule(pub('i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('sillybunny-home/shell-targets.js'), () => ({ openShellTarget }));
await jest.unstable_mockModule(pub('sillybunny-switcher/library.js'), () => ({ openItem }));
await jest.unstable_mockModule(pub('sillybunny-request-errors.js'), () => ({ noteServerAnswer }));

const harness = useToastrHarness();
const { advance, finishAnimations, flush } = harness;

/** @type {typeof import('../../../public/scripts/sillybunny-server-notifications.js')} */
let server;
let store;
/** What POST /open answers. */
let held = [];
let requests = [];
/** The chats that the server lists for any character. */
let chatFiles = [];
let nextId = 0;

const entry = (kind, values = {}, minutesAgo = 0) => ({ id: `entry-${nextId += 1}`, kind, time: Date.now() - minutesAgo * MINUTE, values });
const reply = (values = {}) => entry('reply-ready', { chat: 'Old day', preview: 'The forest stirs.', avatar: 'Seraphina.png', group: '', ...values });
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
    const list = url === '/api/characters/chats' ? chatFiles.map(file_name => ({ file_name })) : { notifications: JSON.parse(JSON.stringify(held.filter(({ id }) => !dismissals().includes(id)))) };
    return { ok: true, status: 200, json: async () => list };
}

beforeAll(async () => {
    globalThis.toastr = harness.toastr;
    server = await import('../../../public/scripts/sillybunny-server-notifications.js');
    store = harness.toastQueue.notificationStore;
});

beforeEach(() => {
    held = [];
    requests = [];
    chatFiles = ['Old day.jsonl'];
    open.chat = undefined;
    script.isGenerating.mockReturnValue(false);
    jest.clearAllMocks();
    globalThis.SillyBunnyShell = { showChat: jest.fn() };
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

    test('a press opens its chat over whatever is open', async () => {
        open.chat = 'Another chat';
        held = [reply()];
        await server.syncServerNotifications();
        await press(cardAt(0));

        expect(openItem).toHaveBeenCalledWith({ kind: 'characters', id: 'Seraphina.png', current: false }, expect.any(Function));
        expect(globalThis.SillyBunnyShell.showChat).toHaveBeenCalledTimes(1);
        expect(open.chat).toBe('Old day');
        expect(dismissals()).toEqual([held[0].id]);
    });

    describe('does nothing and keeps its card when a press cannot open its chat:', () => {
        async function pressReply(values) {
            open.chat = 'Another chat';
            held = [reply(values)];
            await server.syncServerNotifications();
            await press(cardAt(0));
            expect(listed().map(([, title]) => title)).toEqual([`Reply in “${held[0].values.chat}” is ready`]);
            expect(dismissals()).toEqual([]);
        }

        test.each([
            ['a character', {}],
            ['a group', { avatar: '', group: '1700000000' }],
        ])('the chat of %s is gone', async (_name, values) => {
            await pressReply({ chat: 'Deleted day', ...values });
            expect(openItem).not.toHaveBeenCalled();
            expect(open.chat).toBe('Another chat');
            const listing = requests.find(({ url }) => url === '/api/characters/chats');
            expect(listing?.body).toEqual(values.group ? undefined : { avatar_url: 'Seraphina.png', file_name: 'Deleted day', simple: true });
        });

        test('the user stays with unsaved changes', async () => {
            openItem.mockResolvedValueOnce(false);
            await pressReply();
            expect(script.openCharacterChat).not.toHaveBeenCalled();
            expect(open.chat).toBe('Another chat');
        });

        test('the user went to another character meanwhile', async () => {
            const [first] = script.characters;
            openItem.mockImplementationOnce(async () => {
                script.characters[0] = { avatar: 'Rin.png' };
                return true;
            });
            await pressReply().finally(() => { script.characters[0] = first; });
            expect(script.openCharacterChat).not.toHaveBeenCalled();
        });

        test('the user went to another chat while the server was asked for this one', async () => {
            globalThis.fetch.mockImplementation((url, init) => {
                if (url === '/api/characters/chats') open.chat = 'Third chat';
                return answer(url, init);
            });
            await pressReply();
            expect(openItem).not.toHaveBeenCalled();
        });

        test('the chat could not be loaded', async () => {
            script.openCharacterChat.mockResolvedValueOnce(undefined);
            await pressReply();
        });
    });

    test('a press while a reply is written keeps the entry for later', async () => {
        script.isGenerating.mockReturnValue(true);
        held = [reply()];
        await server.syncServerNotifications();
        await press(cardAt(0));

        expect(openItem).not.toHaveBeenCalled();
        expect(listed().map(([, title]) => title)).toEqual(['Reply in “Old day” is ready']);
        expect(dismissals()).toEqual([]);
    });

    test('goes when its chat opens in another way, and only then', async () => {
        held = [reply(), reply({ avatar: 'Rin.png', preview: 'Rin laughs.' }), reply({ avatar: '', group: '1700000000', preview: 'All laugh.' })];
        await server.syncServerNotifications();
        open.chat = 'Other day';
        app.emit(CHAT_CHANGED);
        expect(listed()).toHaveLength(3);

        open.chat = 'Old day';
        app.emit(CHAT_CHANGED);
        await flush();
        expect(listed().map(([, , text]) => text).sort()).toEqual(['All laugh.', 'Rin laughs.']);
        expect(dismissals()).toEqual([]);
    });
});

describe('what the server adds to an answer', () => {
    test.each([
        ['reportRecoveredChat', 'warning', '“<b>Rin</b>” was opened from a recovery copy', 'The chat file was damaged or missing. The newest messages may be lost'],
        ['reportIncompleteRename', 'warning', 'Rename of <b>Rin</b> is incomplete', 'Some conversations will still use the old name'],
        ['reportKeptConversations', 'error', 'Some conversations with <b>Rin</b> could not be deleted', 'Their files are still saved on the server'],
    ])('%s says it once in the approved words, with the name as text', (report, type, title, text) => {
        server[report]('<b>Rin</b>');
        server[report]('<b>Rin</b>');

        const [card, ...others] = banners();
        expect(others).toEqual([]);
        expect([part(card, 'title'), part(card, 'message')]).toEqual([title, text]);
        expect(card.classList.contains(`toast-${type}`)).toBe(true);
        expect(card.querySelector('b')).toBeNull();
    });
});
