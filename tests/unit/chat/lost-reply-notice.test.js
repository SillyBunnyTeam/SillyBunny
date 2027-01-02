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
 * The module on an app that holds chat files and has one of them open. What a press does to a chat is tested on the real app, in
 * tests/e2e/chat/lost-reply-regenerate.e2e.js; these tests are about the message: what it says, and when it goes.
 * @param {{ group?: string|null, online?: string }} options A module mock copies its exports once, so these are fixed for each app.
 */
async function startApp({ group = null, online = 'Valid' } = {}) {
    /** The members of the group who can speak. */
    const speakers = new Set(['Nova.png', 'Kit.png']);
    jest.resetModules();
    const files = {
        [UNNAMED]: [message('You', 'Hi')],
        'Chat A': [message('You', 'Hi'), message('Nova', 'Hello'), message('You', 'Go on')],
        'Chat B': [message('You', 'Hey'), message('Nova', 'A reply that has to stay')],
    };
    const app = { files, open: '', generating: false, stays: false, streams: [] };
    const chat = [];
    const characters = [{ avatar: 'Nova.png', name: 'Nova', chat: '' }];
    const groups = [{ id: 'group', name: 'The Crew', chats: Object.keys(files) }];
    const events = new EventEmitter();
    const open = async (file) => {
        app.open = file;
        characters[0].chat = file;
        chat.splice(0, chat.length, ...files[file]);
        events.emit('CHAT_CHANGED');
        await settle();
    };
    const Generate = jest.fn(async () => {});

    await jest.unstable_mockModule('../../../public/script.js', () => ({
        characters,
        chat,
        cleanUpMessage: ({ getMessage }) => getMessage,
        deleteLastMessage: (...options) => deleteLastMessage(...options),
        event_types: new Proxy({}, { get: (_target, name) => String(name) }),
        eventSource: { on: (name, listener) => events.on(name, listener), once: (name, listener) => events.once(name, listener), emit: async () => {} },
        Generate,
        getCurrentChatId: () => app.open,
        getGeneratingApi: () => '',
        getGeneratingModel: () => '',
        getRequestHeaders: () => ({}),
        getThumbnailUrl: () => '',
        isGenerating: () => app.generating,
        isGenerationRunActive: () => false,
        main_api: 'openai',
        messageEdit: jest.fn(),
        name2: '',
        online_status: online,
        openCharacterChat: open,
        reloadCurrentChat: jest.fn(),
        saveChatConditional: jest.fn(async () => true),
        selectCharacterById: async () => true,
        setEditedMessageId: jest.fn(),
        setSendButtonState: jest.fn(),
        swipe: jest.fn(),
        this_chid: 0,
        updateMessageBlock: jest.fn(),
        updateMessageTokenAccounting: jest.fn(),
    }));
    const resumeGroupRound = jest.fn(async () => {});
    const deleteLastMessage = jest.fn();
    await jest.unstable_mockModule(`${scripts}/group-chats.js`, () => ({
        findGroupSpeakers: avatars => avatars.filter(avatar => speakers.has(avatar)),
        getGroupRoundRemaining: () => [],
        group_generation_id: null,
        groups,
        openGroupById: async () => true,
        openGroupChat: (_id, file) => open(file),
        resumeGroupRound,
        selected_group: group,
    }));
    const notifyNotConnected = jest.fn();
    await jest.unstable_mockModule(`${scripts}/i18n.js`, () => createI18nMock());
    await jest.unstable_mockModule(`${scripts}/openai.js`, () => ({ getCurrentReasoningEffort: () => null }));
    await jest.unstable_mockModule(`${scripts}/reasoning.js`, () => ({ parseAutoReasoningFromString: () => null, parseReasoningInSwipes: () => {} }));
    await jest.unstable_mockModule(`${scripts}/utils.js`, () => ({ trimSpaces: text => text.trim() }));
    await jest.unstable_mockModule(`${scripts}/sillybunny-connection-notices.js`, () => ({ notifyNotConnected }));
    await jest.unstable_mockModule(`${scripts}/sillybunny-editor/navigation.js`, () => ({ confirmActiveEditorLeave: async () => !app.stays }));
    await jest.unstable_mockModule(`${scripts}/sillybunny-temporary-chat.js`, () => ({ leaveTemporaryChat: async () => true }));
    const toastr = globalThis.toastr = createToastrRecorder();
    await jest.unstable_mockModule(`${scripts}/sillybunny-toast-motion.js`, () => ({ notificationStore: toastr.store }));
    await jest.unstable_mockModule(`${scripts}/resumable-generation.js`, () => ({
        forgetLeftReply: () => {},
        getActiveGenerationIds: () => [],
        getLeftReplies: () => [],
        onActiveGenerationsChange: () => {},
        onServerOwnedReplyMissing: () => {},
        pageId: 'page',
    }));

    // The chats of the character on the server, for the check that a chat is still there.
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => Object.keys(files).map(file => ({ file_name: `${file}.jsonl` })) }));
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
    const { describeOpenChat, initServerGenerations, openRoleplayChat, reportClosedEdit } = await import('../../../public/scripts/server-generations.js');
    const { hasNotice } = await import('../../../public/scripts/sillybunny-request-errors.js');
    initServerGenerations();

    return {
        app,
        deleteLastMessage,
        describeOpenChat,
        Generate,
        hasNotice,
        notifyNotConnected,
        openRoleplayChat,
        reportClosedEdit,
        resumeGroupRound,
        speakers,
        toastr,
        open,
        emit: async (name, ...details) => {
            events.emit(name, ...details);
            await settle();
        },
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

describe('the notice of a lost reply', () => {
    /** A reply that would have been the next message of a chat. */
    const append = (app, file = 'Chat A') => ({ kind: 'append', index: app.files[file].length, anchor: getMessageIdentity(app.files[file].at(-1)) });
    /** An app that lost the next reply of Chat A and has Chat B open now. */
    async function loseAndLeave(options) {
        const run = await startApp(options);
        await run.open('Chat A');
        await run.lose(append(run.app));
        await run.open('Chat B');
        return run;
    }

    test('is one entry for each of two chats, and the same reply again adds none', async () => {
        const { app, toastr, open, lose } = await loseAndLeave();
        await lose(append(app, 'Chat B'));
        await open('Chat A');
        await lose(append(app));
        expect(toastr.lines()).toEqual([LOST('Chat A'), LOST('Chat B')]);
    });

    test.each([
        ['the reply that it would go on with waits', { kind: 'continue', index: 2, is_user: false }, 0, [LOST('Chat A'), expect.stringContaining('Finish the edit before starting a generation')]],
        ['the last reply waits', { kind: 'append', is_user: false }, 0, [LOST('Chat A'), expect.stringContaining('Finish the edit before starting a generation')]],
        ['the user\'s own message writes the reply', { kind: 'append', is_user: true }, 1, []],
        ['an earlier message writes the reply', { kind: 'append', is_user: false, edited: 0 }, 1, []],
    ])('pressed during an edit of %s', async (name, { kind, index, is_user, edited = 2 }, replies, lines) => {
        const { app, Generate, toastr, open, lose, press } = await startApp();
        app.files['Chat A'][2].is_user = is_user;
        await open('Chat A');
        const target = getMessageIdentity(app.files['Chat A'][2]);
        await lose(kind === 'append' ? append(app) : { kind, index, target });
        const row = { getAttribute: () => String(edited) };
        globalThis.document.getElementById = id => (id === 'curEditTextarea' ? { value: 'My own words', closest: () => row } : null);
        await press();
        expect(Generate).toHaveBeenCalledTimes(replies);
        expect(toastr.lines()).toEqual(lines);
    });

    test('has no button when its chat had moved on before it was raised', async () => {
        const { toastr, open, lose } = await startApp();
        await open('Chat A');
        await lose({ kind: 'append', index: 1, anchor: 'another message' });
        expect(toastr.lines()).toEqual([LOST('Chat A')]);
        expect(typeof toastr.live[0].message).toBe('string');
    });

    test.each([
        ['got another message', (messages) => { messages.push(message('You', 'Something else')); }],
        ['had its last message edited, which keeps its name and date', (messages) => { messages[2] = { ...messages[2], mes: 'Go on, please' }; }],
        ['was swiped', (messages) => { messages[2] = { ...messages[2], swipes: ['Go on', 'More'], swipe_id: 1 }; }],
    ])('goes when its chat %s, and not for what happens in another chat', async (name, change) => {
        const { app, toastr, open, emit } = await loseAndLeave();
        await emit('MESSAGE_SENT');
        expect(toastr.live).toHaveLength(1);

        change(app.files['Chat A']);
        await open('Chat A');
        expect(toastr.live).toEqual([]);
    });

    test.each([
        ['is renamed', 'CHAT_RENAMED', { avatarId: 'Nova.png', oldFileName: 'Chat A.jsonl', newFileName: 'New.jsonl' }, { avatarId: 'Orion.png', oldFileName: 'Chat A.jsonl', newFileName: 'New.jsonl' }],
        ['loses its character', 'CHARACTER_DELETED', { id: 0, character: { avatar: 'Nova.png' } }, { id: 1, character: { avatar: 'Orion.png' } }],
        ['has its character renamed', 'CHARACTER_RENAMED', 'Nova.png', 'Orion.png'],
    ])('goes when its chat %s, and not a chat of another character with the same name', async (name, event, own, other) => {
        const { toastr, emit } = await loseAndLeave();
        await emit(event, other);
        expect(toastr.live).toHaveLength(1);
        await emit(event, own);
        expect(toastr.live).toEqual([]);
    });

    test('goes when its chat is deleted, which the event tells by the name of the file alone', async () => {
        const { app, toastr, emit } = await loseAndLeave();
        await emit('CHAT_DELETED', 'Chat A');
        expect(toastr.live).toHaveLength(1);
        delete app.files['Chat A'];
        await emit('CHAT_DELETED', 'Chat A');
        expect(toastr.live).toEqual([]);

        const crew = await loseAndLeave({ group: 'group' });
        await crew.emit('GROUP_CHAT_DELETED', 'Chat A');
        expect(crew.toastr.live).toEqual([]);
    });

    test('stays through a press that cannot act, and through a chat that was deleted on another device it goes', async () => {
        const { app, Generate, toastr, press } = await loseAndLeave();
        const lost = toastr.live[0];
        app.stays = true;
        await press(lost);
        app.stays = false;
        app.generating = true;
        await press(lost);
        app.generating = false;
        globalThis.fetch.mockRejectedValueOnce(new Error('offline'));
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        await press(lost);
        expect(toastr.live).toContain(lost);
        expect([app.open, Generate.mock.calls]).toEqual(['Chat B', []]);

        delete app.files['Chat A'];
        await press(lost);
        expect(toastr.live).not.toContain(lost);
        expect([app.open, Generate.mock.calls]).toEqual(['Chat B', []]);
    });

    test('its chat does not open over another one that the user opened while the server was asked for it', async () => {
        const { app, open, openRoleplayChat } = await loseAndLeave();
        await open('Chat B');
        const target = { chat: { avatar: 'Nova.png' }, file: 'Chat A' };
        const { fetch } = globalThis;
        globalThis.fetch = jest.fn(async (...request) => {
            await open(UNNAMED);
            return fetch(...request);
        });
        await expect(openRoleplayChat(target)).resolves.toBe(false);
        expect(app.open).toBe(UNNAMED);

        globalThis.fetch = fetch;
        await expect(openRoleplayChat(target)).resolves.toBe(true);
        expect(app.open).toBe('Chat A');
    });

    test('its chat is told apart from one that is gone', async () => {
        const { app, openRoleplayChat } = await loseAndLeave();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        delete app.files['Chat A'];
        await expect(openRoleplayChat({ chat: { avatar: 'Nova.png' }, file: 'Chat A' })).resolves.toBeNull();
    });

    test('stays without a connection, and says what is missing before it opens another chat', async () => {
        const { app, notifyNotConnected, toastr, press } = await loseAndLeave({ online: 'no_connection' });
        await press();
        expect(notifyNotConnected).toHaveBeenCalledTimes(1);
        expect(app.open).toBe('Chat B');
        expect(toastr.lines()).toEqual([LOST('Chat A')]);
    });

    test('lets go of the chat and the reply that its button holds once the user has dismissed it', async () => {
        const { hasNotice, toastr } = await loseAndLeave();
        expect(hasNotice('lost-reply:lost in Chat A')).toBe(true);
        toastr.dismiss(toastr.live[0]);
        expect(hasNotice('lost-reply:lost in Chat A')).toBe(false);
    });

    test.each([[null, 'Nova'], ['group', 'The Crew']])('names a chat that the user has not named by its character or group (%s)', async (group, name) => {
        const { toastr, open, lose } = await startApp({ group });
        await open(UNNAMED);
        await lose({ kind: 'append', index: 9, anchor: 'another message' });
        await lose({ kind: 'append', state: 'failed', page: 'other', id: 'failed', reason: 'empty-reply' });
        expect(toastr.lines()).toEqual([LOST(name), `error | Reply in “${name}” was not added | The model did not return a reply`]);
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
    await lose({ kind: 'append', state: 'failed', ...item }); // The server says so again until the acknowledgement lands.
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

describe('an unfinished reply of a group that a restart lost', () => {
    const STARTED = 'noon';
    async function loseInGroup({ round = [], muted = [] } = {}) {
        const run = await startApp({ group: 'group' });
        run.app.files['Chat A'].push({ ...message('Nova', 'Half of an answer'), extra: { server_generation_placeholder: STARTED } });
        muted.forEach(avatar => run.speakers.delete(avatar));
        await run.open('Chat A');
        await run.lose({ kind: 'append', index: 3, anchor: 'what came before', started: STARTED, member: 'Nova.png', round });
        return run;
    }

    test('makes room for the new one only when its member can still speak', async () => {
        const run = await loseInGroup({ round: ['Kit.png'] });
        await run.press();
        expect(run.deleteLastMessage).toHaveBeenCalledTimes(1);
        expect(run.resumeGroupRound).toHaveBeenCalledWith(['Nova.png', 'Kit.png']);
    });

    test('stays, with its notice, when its member was muted since and nobody else is left to speak', async () => {
        const run = await loseInGroup();
        run.speakers.clear();
        await run.press();
        expect(run.deleteLastMessage).not.toHaveBeenCalled();
        expect(run.resumeGroupRound).not.toHaveBeenCalled();
        expect(run.toastr.lines()).toEqual([LOST('Chat A')]);

        run.speakers.add('Nova.png');
        await run.press();
        expect(run.resumeGroupRound).toHaveBeenCalledWith(['Nova.png']);
    });

    test('stays while the rest of its round goes on without its member', async () => {
        const run = await loseInGroup({ round: ['Kit.png'], muted: ['Nova.png'] });
        await run.press();
        expect(run.deleteLastMessage).not.toHaveBeenCalled();
        expect(run.resumeGroupRound).toHaveBeenCalledWith(['Kit.png']);
    });

    test('has no button when nobody can speak', async () => {
        const { toastr } = await loseInGroup({ muted: ['Nova.png'] });
        expect(toastr.lines()).toEqual([LOST('Chat A')]);
        expect(typeof toastr.live[0].message).toBe('string');
    });
});

describe('the notice of a message edit that was closed', () => {
    const edit = (text, details) => ({ mesId: 1, identity: 'sent at noon', text, ...details });

    test('is one entry for each edit, because each holds the only copy of its text', async () => {
        const { open, reportClosedEdit, toastr } = await startApp();
        await open('Chat A');
        reportClosedEdit(edit('First'));
        reportClosedEdit(edit('First')); // The reload and the draft both report it.
        expect(toastr.live).toHaveLength(1);

        reportClosedEdit(edit('Second'));
        reportClosedEdit(edit('First', { identity: 'sent at one' }));
        expect(toastr.live).toHaveLength(3);
        expect(new Set(toastr.live.map(({ options }) => options.about)).size).toBe(3);
    });

    test('is raised for a later edit with the same text, once the first message is gone', async () => {
        const { open, reportClosedEdit, toastr } = await startApp();
        await open('Chat A');
        reportClosedEdit(edit('Same words'));
        toastr.dismiss(toastr.live[0]);
        reportClosedEdit(edit('Same words'));
        expect(toastr.live).toHaveLength(1);
    });
});
