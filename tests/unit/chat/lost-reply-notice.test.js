/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { getMessageIdentity } from '../../../public/scripts/generation-commit-plan.js';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const LOST = file => `warning | Reply in “${file}” was lost | The server restarted before the reply was finished`;
const scripts = '../../../public/scripts';
/** The name of a chat that the user has not named. */
const UNNAMED = 'Nova - 2026-12-29@15h07m55s628ms';
const message = (name, mes) => ({ name, mes, is_user: name === 'You', send_date: `sent ${mes}`, extra: {}, swipes: [mes], swipe_id: 0 });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * The module on an app that holds chat files and has one of them open. Each action of the app acts on the open chat, and
 * Regenerate and Continue change it, as the app's do.
 * @param {{ group?: string|null }} options A module mock copies its exports once, so the open group is fixed for each app.
 */
async function startApp({ group = null } = {}) {
    jest.resetModules();
    const files = {
        [UNNAMED]: [message('You', 'Hi')],
        'Chat A': [message('You', 'Hi'), message('Nova', 'Hello'), message('You', 'Go on')],
        'Chat B': [message('You', 'Hey'), message('Nova', 'A reply that has to stay')],
    };
    const app = { files, open: '', generating: false, stays: false, acted: [], streams: [] };
    const chat = [];
    const characters = [{ avatar: 'Nova.png', name: 'Nova', chat: '' }];
    const events = new EventEmitter();
    const open = async (file) => {
        app.open = file;
        characters[0].chat = file;
        chat.splice(0, chat.length, ...files[file]);
        events.emit('CHAT_CHANGED');
        await settle();
    };
    const act = name => (...details) => {
        app.acted.push([name, app.open, ...details]);
        files[app.open].pop();
    };
    const accept = async (_id, { onAccepted }) => {
        if (app.stays) {
            return false;
        }
        onAccepted();
        return true;
    };

    await jest.unstable_mockModule('../../../public/script.js', () => ({
        characters,
        chat,
        cleanUpMessage: ({ getMessage }) => getMessage,
        event_types: new Proxy({}, { get: (_target, name) => String(name) }),
        eventSource: { on: (name, listener) => events.on(name, listener), emit: async () => {} },
        getCurrentChatId: () => app.open,
        getGeneratingApi: () => '',
        getGeneratingModel: () => '',
        getRequestHeaders: () => ({}),
        getThumbnailUrl: () => '',
        isGenerating: () => app.generating,
        main_api: 'openai',
        messageEdit: jest.fn(),
        name2: '',
        openCharacterChat: open,
        reloadCurrentChat: jest.fn(),
        saveChatConditional: jest.fn(async () => true),
        selectCharacterById: accept,
        setEditedMessageId: jest.fn(),
        swipe: (_event, _direction, { forceMesId, message: swiped }) => act('swipe')(forceMesId, swiped.mes),
        this_chid: 0,
        updateMessageBlock: jest.fn(),
        updateMessageTokenAccounting: jest.fn(),
    }));
    await jest.unstable_mockModule(`${scripts}/group-chats.js`, () => ({
        getGroupRoundRemaining: () => [],
        group_generation_id: null,
        groups: [{ id: 'group', name: 'The Crew' }],
        openGroupById: accept,
        openGroupChat: (_id, file) => open(file),
        resumeGroupRound: act('round'),
        selected_group: group,
    }));
    await jest.unstable_mockModule(`${scripts}/i18n.js`, () => createI18nMock());
    await jest.unstable_mockModule(`${scripts}/openai.js`, () => ({ getCurrentReasoningEffort: () => null }));
    await jest.unstable_mockModule(`${scripts}/reasoning.js`, () => ({ parseAutoReasoningFromString: () => null, parseReasoningInSwipes: () => {} }));
    await jest.unstable_mockModule(`${scripts}/utils.js`, () => ({ copyText: jest.fn(), trimSpaces: text => text.trim() }));
    await jest.unstable_mockModule(`${scripts}/resumable-generation.js`, () => ({
        getActiveGenerationIds: () => [],
        onActiveGenerationsChange: () => {},
        onServerOwnedReplyMissing: () => {},
        pageId: 'page',
    }));

    document.body.innerHTML = '<button id="option_regenerate"></button><button id="option_continue"></button>';
    document.getElementById('option_regenerate').addEventListener('click', act('regenerate'));
    document.getElementById('option_continue').addEventListener('click', act('continue'));
    globalThis.$ = selector => ({ trigger: () => document.querySelector(selector).click() });
    globalThis.fetch = jest.fn(async () => ({ ok: true }));
    globalThis.SillyBunnyShell = { showChat: jest.fn() };
    globalThis.EventSource = class {
        constructor() {
            app.streams.push(this);
        }
        addEventListener(_type, listener) {
            this.push = pending => listener({ data: JSON.stringify({ pending }) });
        }
        close() {}
    };
    const toastr = globalThis.toastr = createToastrRecorder();
    const { describeOpenChat, initServerGenerations } = await import('../../../public/scripts/server-generations.js');
    initServerGenerations();

    return {
        app,
        describeOpenChat,
        toastr,
        open,
        emit: name => events.emit(name),
        /** The chat that is open says that a restart lost a reply. */
        async lose(item) {
            app.streams.at(-1).push([{ id: `lost in ${app.open}`, state: 'lost', page: 'page', ...item }]);
            await settle();
        },
        async press(entry = toastr.live[0]) {
            toastr.press(entry);
            await settle();
            await settle();
        },
    };
}

afterEach(() => {
    delete globalThis.SillyBunnyShell;
});

const lastOf = (app, file) => app.files[file].at(-1);
/** Each way that the user asks for a lost reply again, and what it does in the chat of that reply. */
const KINDS = [
    ['a new reply', null, app => ({ kind: 'append', index: 3, anchor: getMessageIdentity(lastOf(app, 'Chat A')) }), ['regenerate', 'Chat A']],
    ['a continued reply', null, app => ({ kind: 'continue', index: 2, target: getMessageIdentity(lastOf(app, 'Chat A')) }), ['continue', 'Chat A']],
    ['a swipe', null, app => ({ kind: 'swipe', index: 2, target: getMessageIdentity(lastOf(app, 'Chat A')) }), ['swipe', 'Chat A', 2, 'Go on']],
    ['a member of a group', 'group', app => ({ kind: 'append', index: 3, anchor: getMessageIdentity(lastOf(app, 'Chat A')), member: 'Nova.png', round: ['Orion.png'] }), ['round', 'Chat A', ['Nova.png', 'Orion.png']]],
];

describe.each(KINDS)('the notice of a lost reply that was %s', (name, group, itemOf, action) => {
    test('opens its own chat first when another one is open, and leaves that one as it was', async () => {
        const { app, toastr, open, lose, press } = await startApp({ group });
        await open('Chat A');
        await lose(itemOf(app));
        expect(toastr.lines()).toEqual([LOST('Chat A')]);

        await open('Chat B');
        const before = structuredCloneOf(app.files['Chat B']);
        await press();

        expect(app.acted.map(entry => entry.slice(0, action.length))).toEqual([action]);
        expect(app.files['Chat B']).toEqual(before);
        expect(app.open).toBe('Chat A');
        expect(toastr.live).toEqual([]);
        expect(globalThis.SillyBunnyShell.showChat).toHaveBeenCalled();
    });

    test('does nothing in either chat when its chat has moved on in the meantime, and goes', async () => {
        const { app, toastr, open, lose, press } = await startApp({ group });
        await open('Chat A');
        await lose(itemOf(app));
        await open('Chat B');
        app.files['Chat A'].push(message('You', 'Written in another tab'));
        const before = structuredCloneOf(app.files);
        await press();

        expect(app.acted).toEqual([]);
        expect(app.files).toEqual(before);
        expect(toastr.live).toEqual([]);
    });
});

const structuredCloneOf = value => JSON.parse(JSON.stringify(value));

describe('the notice of a lost reply', () => {
    const append = (app, file = 'Chat A') => ({ kind: 'append', index: app.files[file].length, anchor: getMessageIdentity(lastOf(app, file)) });

    test('goes when its chat gets another message, but not when another chat does', async () => {
        const { app, toastr, open, lose, emit } = await startApp();
        await open('Chat A');
        await lose(append(app));
        await open('Chat B');
        emit('MESSAGE_SENT');
        expect(toastr.live).toHaveLength(1);

        app.files['Chat A'].push(message('You', 'Something else'));
        await open('Chat A');
        expect(toastr.live).toEqual([]);
    });

    test('stays when its chat cannot be opened, or while another reply is written', async () => {
        const { app, toastr, open, lose, press } = await startApp();
        await open('Chat A');
        await lose(append(app));
        await open('Chat B');

        app.stays = true;
        await press();
        expect(app.acted).toEqual([]);
        expect(app.open).toBe('Chat B');
        expect(toastr.lines()).toEqual([LOST('Chat A')]);

        app.stays = false;
        app.generating = true;
        await press();
        expect(app.acted).toEqual([]);
        expect(app.open).toBe('Chat B');
        expect(toastr.lines()).toContain(LOST('Chat A'));

        app.generating = false;
        await press(toastr.live.find(entry => entry.title.includes('Chat A')));
        expect(app.acted.map(([action, file]) => [action, file])).toEqual([['regenerate', 'Chat A']]);
    });

    test('is one entry for each of two chats, and the same reply again adds none', async () => {
        const { app, toastr, open, lose } = await startApp();
        await open('Chat A');
        await lose(append(app));
        await lose(append(app));
        await open('Chat B');
        await lose(append(app, 'Chat B'));
        expect(toastr.lines()).toEqual([LOST('Chat A'), LOST('Chat B')]);
    });

    test.each([[null, 'Nova'], ['group', 'The Crew']])('names a chat that the user has not named by its character or group (%s)', async (group, name) => {
        const { toastr, open, lose } = await startApp({ group });
        await open(UNNAMED);
        await lose({ kind: 'append', index: 9, anchor: 'another message' });
        await lose({ kind: 'append', state: 'failed', page: 'other', id: 'failed', reason: 'empty-reply' });
        expect(toastr.lines()).toEqual([LOST(name), `error | Reply in “${name}” was not added | The model did not return a reply`]);
    });

    test('has no button when its chat had moved on before it was raised', async () => {
        const { toastr, open, lose } = await startApp();
        await open('Chat A');
        await lose({ kind: 'append', index: 1, anchor: 'another message' });
        expect(toastr.lines()).toEqual([LOST('Chat A')]);
        expect(typeof toastr.live[0].message).toBe('string');
    });
});

test.each([
    ['the chat changed', { page: 'other', reason: 'chat-changed' }, 'warning', 'The chat changed in the meantime'],
    ['the model failed', { page: 'other', reason: 'empty-reply' }, 'error', 'The model did not return a reply'],
    ['the server could not write it', { page: 'other', reason: 'error' }, 'error', 'Please check SillyBunny’s server console for details'],
    ['of a reason that only the server knows', { page: 'other', reason: 'EACCES: /home/user/chat.jsonl' }, 'error', 'Please check SillyBunny’s server console for details'],
])('a reply that was not added because %s names its chat', async (name, item, type, text) => {
    const { toastr, open, lose } = await startApp();
    await open('Chat A');
    await lose({ kind: 'append', state: 'failed', ...item });
    await lose({ kind: 'append', state: 'failed', ...item });
    expect(toastr.lines()).toEqual([`${type} | Reply in “Chat A” was not added | ${text}`]);
});

test('chats that the user has not named share the name of their character, and each has a key of its own', async () => {
    const { describeOpenChat, open } = await startApp();
    await open(UNNAMED);
    const first = describeOpenChat();
    await open('Chat A');
    const named = describeOpenChat();
    expect([first.name, named.name]).toEqual(['Nova', 'Chat A']);

    const crew = await startApp({ group: 'group' });
    await crew.open('Chat A');
    expect(new Set([first.key, named.key, crew.describeOpenChat().key]).size).toBe(3);
});
