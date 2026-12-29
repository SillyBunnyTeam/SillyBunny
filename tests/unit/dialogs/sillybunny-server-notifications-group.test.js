/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// A module mock copies its values once, so the group is the open one throughout this file, and only its chat changes.
const GROUP = '1700000000';
const pub = relative => fileURLToPath(new URL(`../../../public/scripts/${relative}`, import.meta.url));
let openChat = 'Another chat';
const openGroupChat = jest.fn(async (_group, chat) => { openChat = chat; });

await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/script.js', import.meta.url)), () => ({
    characters: [],
    eventSource: { on: jest.fn() },
    event_types: {},
    getCurrentChatId: () => openChat,
    getRequestHeaders: () => ({}),
    isGenerating: () => false,
    openCharacterChat: jest.fn(),
    this_chid: undefined,
}));
await jest.unstable_mockModule(pub('group-chats.js'), () => ({ groups: [{ id: GROUP, chats: ['Old day'] }], openGroupChat, selected_group: GROUP }));
await jest.unstable_mockModule(pub('i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('sillybunny-home/shell-targets.js'), () => ({ openShellTarget: jest.fn() }));
await jest.unstable_mockModule(pub('sillybunny-switcher/library.js'), () => ({ openItem: jest.fn(async () => true) }));
await jest.unstable_mockModule(pub('sillybunny-request-errors.js'), () => ({ noteServerAnswer: jest.fn() }));

const harness = useToastrHarness();
const { advance, finishAnimations, flush } = harness;
let server;

beforeAll(async () => {
    globalThis.toastr = harness.toastr;
    server = await import('../../../public/scripts/sillybunny-server-notifications.js');
});

beforeEach(() => {
    openChat = 'Another chat';
    openGroupChat.mockClear();
});

test.each([
    ['opens the chat of a group and dismisses the entry', 'Old day', true],
    ['keeps the entry of a chat that the group no longer has', 'Deleted day', false],
])('a press %s', async (_name, chat, isOpened) => {
    const notification = { id: chat, kind: 'reply-ready', time: Date.now(), values: { chat, preview: 'All laugh.', avatar: '', group: GROUP } };
    const dismissed = [];
    globalThis.fetch = jest.fn(async (url, { body }) => {
        if (url.endsWith('/dismiss')) dismissed.push(...JSON.parse(body).ids);
        return { ok: true, status: 200, json: async () => ({ notifications: [{ ...notification }] }) };
    });
    await server.syncServerNotifications();
    window.jQuery(harness.toastQueue.notificationStore.entries[0].entry.element).trigger('click');
    await advance(300);
    await finishAnimations();
    for (let turn = 0; turn < 8; turn += 1) await flush();

    expect(openGroupChat.mock.calls).toEqual(isOpened ? [[GROUP, chat]] : []);
    expect(openChat).toBe(isOpened ? 'Old day' : 'Another chat');
    expect(dismissed).toEqual(isOpened ? [chat] : []);
    expect(harness.toastQueue.notificationStore.entries).toHaveLength(isOpened ? 0 : 1);
});
