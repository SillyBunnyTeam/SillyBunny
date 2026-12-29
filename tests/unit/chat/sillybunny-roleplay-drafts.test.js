/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Playwright does not recognize Jest test callbacks. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

/** The parts of the app that the module reads. A module mock copies its exports once, so the values that change are read through functions and shared objects. */
const app = { characters: [], chat: [], chatId: undefined, temporary: false, account: 'user-a' };
const powerUser = { restore_user_input: true };
const appListeners = new Map();

const messageEdit = jest.fn(async (id, { draftText = null } = {}) => {
    const editor = document.createElement('textarea');
    editor.className = 'edit_textarea';
    editor.value = draftText ?? app.chat[id].mes;
    document.querySelector(`.mes[mesid="${id}"]`).append(editor);
});
const showMoreMessages = jest.fn(async () => {});
const autoFitSendTextAreaDebounced = jest.fn();

await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: app.characters,
    chat: app.chat,
    chatElement: { get 0() { return document.getElementById('chat'); } },
    getCurrentChatId: () => app.chatId,
    messageEdit,
    showMoreMessages,
    this_chid: 0,
}));
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    eventSource: { on: (name, listener) => appListeners.set(name, [...(appListeners.get(name) ?? []), listener]) },
    event_types: new Proxy({}, { get: (_target, name) => name }),
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ selected_group: null }));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: powerUser }));
await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ autoFitSendTextAreaDebounced }));
const reportClosedEdit = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/server-generations.js', () => ({ reportClosedEdit }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-temporary-chat-state.js', () => ({ isTemporaryChat: () => app.temporary }));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ getCurrentUserHandle: () => app.account }));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
    trimSpaces: text => text,
}));

const STORAGE_KEY = 'sb_roleplay_drafts';
const box = () => document.getElementById('send_textarea');
const editor = () => document.querySelector('.edit_textarea');
const message = (mes, fields = {}) => ({ name: 'Reisen', is_user: false, send_date: `sent ${mes}`, mes, ...fields });

/** The listeners of the page, so that a reload can take them away as a browser does. */
let pageListeners = [];

async function emit(name, ...args) {
    for (const listener of appListeners.get(name) ?? []) {
        await listener(...args);
    }
}

/** Loads the module, and starts it with the `input` that loaded it, as script.js does. */
async function startModule(input) {
    for (const target of [document, window]) {
        const { addEventListener } = target;
        target.addEventListener = (...args) => {
            pageListeners.push([target, ...args]);
            addEventListener.apply(target, args);
        };
    }
    (await import('../../../public/scripts/sillybunny-roleplay-drafts.js')).startRoleplayDrafts(input);
    for (const target of [document, window]) {
        delete target.addEventListener;
    }
}

/** A page that has no chat open. */
async function loadPage({ start = true } = {}) {
    document.body.innerHTML = '<div id="chat"></div><textarea id="send_textarea"></textarea>';
    app.chatId = undefined;
    if (start) {
        await startModule();
    }
}

function leavePage() {
    window.dispatchEvent(new Event('pagehide'));
    for (const [target, ...args] of pageListeners) {
        target.removeEventListener(...args);
    }
    pageListeners = [];
    appListeners.clear();
    jest.resetModules();
}

async function reload() {
    leavePage();
    await loadPage();
}

function drawMessages(messages, from = 0) {
    app.chat.splice(0, app.chat.length, ...messages);
    document.getElementById('chat').replaceChildren(...messages.slice(from).map((_, index) => {
        const element = document.createElement('div');
        element.className = 'mes';
        element.setAttribute('mesid', String(from + index));
        return element;
    }));
}

/** Opens a chat as the app does: the messages of the chat are on screen when the event comes. `from` is the oldest one that is. */
async function openChat(file, { messages = [message('Hello')], avatar = 'Reisen.png', from = 0 } = {}) {
    app.characters[0] = { avatar, chat: file };
    app.chatId = file;
    app.temporary = false;
    drawMessages(messages, from);
    await emit('CHAT_CHANGED', file);
    await jest.advanceTimersByTimeAsync(0);
}

/** Home and Close Chat. */
async function closeChat() {
    app.chatId = undefined;
    drawMessages([]);
    await emit('CHAT_CHANGED', undefined);
}

async function openTemporaryChat() {
    await openChat('Temporary Chat: Reisen');
    app.temporary = true;
    await emit('CHAT_CHANGED', app.chatId);
}

/** What the user's typing, a send and a slash command do: the box changes and an `input` follows. */
function type(text, target = box()) {
    target.value = text;
    target.dispatchEvent(new Event('input', { bubbles: true }));
}

/** What upstream keeps for the account's tabs, as its "Restore User Input" setting writes it. */
function setUpstreamText(text) {
    localStorage.setItem(`${app.account}_userInput`, text);
}

/** The stored drafts as `kind, chat file, text`, after the write of a page that goes away. */
function storedDrafts() {
    window.dispatchEvent(new Event('pagehide'));
    return (JSON.parse(sessionStorage.getItem(STORAGE_KEY))?.entries ?? [])
        .map(({ kind, chat, text }) => [kind, chat.slice(chat.lastIndexOf(':') + 1), text]);
}

beforeEach(async () => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    powerUser.restore_user_input = true;
    app.account = 'user-a';
    app.temporary = false;
    showMoreMessages.mockImplementation(async () => {});
    await loadPage();
});

afterEach(() => {
    leavePage();
    jest.useRealTimers();
});

describe('a text that the user did not type in the open chat', () => {
    test('does not replace the draft of the chat: upstream puts the text of another tab in the box at start', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        box().value = 'of another tab';

        await openChat('Chat A');

        expect(box().value).toBe('of another tab');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'mine']]);
    });

    test('takes no draft with it when the user empties the box, and is the draft once the user types in it', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        box().value = 'of another tab';
        await openChat('Chat A');

        type('');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'mine']]);

        type('new');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'new']]);
    });

    test('gives way to the draft at the first chat after a reload when upstream keeps an empty text, because the browser put it back', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        setUpstreamText('');
        box().value = 'put back by the browser';

        await openChat('Chat A');

        expect(box().value).toBe('mine');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'mine']]);
    });

    test('that the browser put back gives way to the draft of the first chat that has one, also after a chat without a draft', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        setUpstreamText('');
        box().value = 'put back by the browser';
        await openChat('Chat B');

        await openChat('Chat A');

        expect(box().value).toBe('mine');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'mine']]);
    });

    test('that code put in the box after a restored draft left stays when a chat with a draft opens', async () => {
        await openChat('Chat C');
        type('kept for C');
        box().value = '';
        await openChat('Chat A');
        type('kept for A');
        await reload();
        await openChat('Chat A');
        await openChat('Chat B');
        box().value = 'put there by code';
        setUpstreamText('');

        await openChat('Chat C');

        expect(box().value).toBe('put there by code');
    });

    test('known limit: a text that code put in the box before any chat with a draft opened gives way to the draft of that chat when upstream keeps an empty text', async () => {
        await openChat('Chat A');
        type('kept for A');
        await reload();
        await openChat('Chat B');
        box().value = 'put there by code';
        setUpstreamText('');

        await openChat('Chat A');

        expect(box().value).toBe('kept for A');
    });

    test('stays, and the chat still opens, when the text that upstream keeps cannot be read', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        box().value = 'put back by the browser';
        const storage = Object.getOwnPropertyDescriptor(window, 'localStorage');
        // Firefox throws on any use of the storage while the site may not keep data.
        Object.defineProperty(window, 'localStorage', { configurable: true, get: () => { throw new DOMException('The operation is insecure.', 'SecurityError'); } });
        try {
            await openChat('Chat A');
        } finally {
            if (storage) {
                Object.defineProperty(window, 'localStorage', storage);
            } else {
                delete window.localStorage;
            }
        }

        expect(box().value).toBe('put back by the browser');
    });
});

describe('a restored text', () => {
    test('comes without an input event, which would make upstream keep it as the text of the account, and the box still fits it', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        const onInput = jest.fn();
        box().addEventListener('input', onInput);

        await openChat('Chat A');

        expect(box().value).toBe('mine');
        expect(onInput).not.toHaveBeenCalled();
        expect(autoFitSendTextAreaDebounced).toHaveBeenCalledTimes(1);
    });

    test('stays with its chat when nobody typed in it, also where the chat is open on the way to a new one', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        await openChat('Chat A');

        await openChat('New chat');

        expect(box().value).toBe('');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'mine']]);
        await openChat('Chat A');
        expect(box().value).toBe('mine');
    });

    test('stays with its chat when it was upstream that put the same text back', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        box().value = 'mine';
        await openChat('Chat A');

        await closeChat();

        expect(box().value).toBe('');
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'mine']]);
    });

    test('is gone when it is sent', async () => {
        await openChat('Chat A');
        type('mine');
        await reload();
        await openChat('Chat A');

        type('');

        expect(storedDrafts()).toEqual([]);
    });
});

describe('a typed text that moves with the box', () => {
    test('is the draft of the next chat only', async () => {
        await openChat('Chat A');
        type('moving');

        await openChat('Chat B');

        expect(box().value).toBe('moving');
        expect(storedDrafts()).toEqual([['composer', 'Chat B', 'moving']]);
    });

    test('leaves its first chat through Home too, so it is in no chat once it was sent', async () => {
        await openChat('Chat A');
        type('moving');

        await closeChat();
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'moving']]);
        await openChat('Chat B');
        expect(storedDrafts()).toEqual([['composer', 'Chat B', 'moving']]);

        type('');
        expect(storedDrafts()).toEqual([]);
    });

    test('leaves its chat when it is sent in a temporary chat', async () => {
        await openChat('Chat A');
        type('moving');

        await openTemporaryChat();
        type('');

        expect(storedDrafts()).toEqual([]);
    });

    test('leaves the draft of the next chat alone until the user types there', async () => {
        await openChat('Chat B');
        type('kept for B');
        box().value = '';
        await openChat('Chat A');
        type('moving');

        await openChat('Chat B');
        expect(box().value).toBe('moving');
        expect(storedDrafts()).toEqual([['composer', 'Chat B', 'kept for B'], ['composer', 'Chat A', 'moving']]);

        type('moving, and more');
        expect(storedDrafts()).toEqual([['composer', 'Chat B', 'moving, and more']]);
    });

    test('leaves the draft of the next chat alone when it is sent there', async () => {
        await openChat('Chat B');
        type('kept for B');
        box().value = '';
        await openChat('Chat A');
        type('moving');

        await openChat('Chat B');
        type('');

        expect(storedDrafts()).toEqual([['composer', 'Chat B', 'kept for B']]);
    });

    test('moves to a chat with a draft also when another tab emptied the text that upstream keeps', async () => {
        await openChat('Chat B');
        type('kept for B');
        box().value = '';
        await openChat('Chat A');
        type('moving');
        setUpstreamText('');

        await openChat('Chat B');

        expect(box().value).toBe('moving');
        expect(storedDrafts()).toEqual([['composer', 'Chat B', 'kept for B'], ['composer', 'Chat A', 'moving']]);
    });
});

describe('a chat that keeps no draft of the composer', () => {
    test('is a temporary chat', async () => {
        await openTemporaryChat();
        type('secret');

        expect(storedDrafts()).toEqual([]);
    });

    test('leaves what was typed in a temporary chat in the box when a chat with a draft opens and upstream keeps an empty text', async () => {
        await openChat('Chat A');
        type('kept for A');
        box().value = '';
        await openTemporaryChat();
        type('typed in the temporary chat');
        setUpstreamText('');

        await openChat('Chat A');

        expect(box().value).toBe('typed in the temporary chat');
    });

    test('is every chat while Restore User Input is off; an unsaved edit is kept', async () => {
        powerUser.restore_user_input = false;
        await openChat('Chat A');
        type('typed');
        await messageEdit(0);
        type('edited', editor());

        expect(storedDrafts()).toEqual([['edit', 'Chat A', 'edited']]);
    });
});

describe('an unsaved message edit', () => {
    const greeting = message('Greeting');
    const userNods = message('*nods*', { name: 'User', is_user: true, send_date: 'first' });
    const reisenNods = message('*nods*', { send_date: 'second' });

    async function editMessage(id, text) {
        await messageEdit(id);
        type(text, editor());
        messageEdit.mockClear();
    }

    test('opens again on its message when an earlier message was deleted in another tab', async () => {
        await openChat('Chat A', { messages: [greeting, userNods, reisenNods] });
        await editMessage(1, '*nods slowly*');
        await reload();

        await openChat('Chat A', { messages: [userNods, reisenNods] });

        expect(messageEdit.mock.calls).toEqual([[0, { draftText: '*nods slowly*' }]]);
    });

    test('is dropped when its message is gone or has another text', async () => {
        await openChat('Chat A', { messages: [greeting, userNods] });
        await editMessage(1, '*nods slowly*');
        await reload();

        await openChat('Chat A', { messages: [greeting, { ...userNods, mes: '*shrugs*' }] });

        expect(messageEdit).not.toHaveBeenCalled();
        expect(storedDrafts()).toEqual([]);
        expect(reportClosedEdit).not.toHaveBeenCalled();
    });

    test('is reported with its text, once, when a reply has replaced its message', async () => {
        await openChat('Chat A', { messages: [greeting, userNods, reisenNods] });
        await editMessage(2, '*nods twice*');
        await reload();

        await openChat('Chat A', { messages: [greeting, userNods, { ...reisenNods, mes: '*a longer reply*' }] });
        await openChat('Chat A', { messages: [greeting, userNods, { ...reisenNods, mes: '*a longer reply*' }] });

        expect(reportClosedEdit.mock.calls).toEqual([[{ mesId: expect.any(Number), identity: expect.any(String), text: '*nods twice*' }]]);
        expect(messageEdit).not.toHaveBeenCalled();
    });

    test('is dropped when the user deletes its message, and kept when another one goes', async () => {
        await openChat('Chat A', { messages: [greeting, userNods, reisenNods] });
        await editMessage(2, '*nods twice*');

        const [, , edited] = document.querySelectorAll('.mes');
        app.chat.splice(0, 1);
        document.querySelector('.mes').remove();
        edited.setAttribute('mesid', '1');
        await emit('MESSAGE_DELETED', 2);
        expect(storedDrafts()).toEqual([['edit', 'Chat A', '*nods twice*']]);

        // The editor is not open yet when the restore still loads older messages.
        editor().remove();
        app.chat.shift();
        await emit('MESSAGE_DELETED', 1);
        expect(storedDrafts()).toEqual([['edit', 'Chat A', '*nods twice*']]);

        app.chat.length = 0;
        await emit('MESSAGE_DELETED', 0);
        expect(storedDrafts()).toEqual([]);
    });

    test('is dropped by Save and Cancel, and kept when another message is updated or the chat is cleared', async () => {
        await openChat('Chat A', { messages: [greeting, userNods] });
        await editMessage(1, '*nods slowly*');
        editor().remove();

        await emit('MESSAGE_UPDATED', 0);
        await jest.advanceTimersByTimeAsync(0);
        expect(storedDrafts()).toEqual([['edit', 'Chat A', '*nods slowly*']]);

        const messages = [...document.querySelectorAll('.mes')];
        await emit('MESSAGE_UPDATED', 1);
        document.getElementById('chat').replaceChildren();
        await jest.advanceTimersByTimeAsync(0);
        expect(storedDrafts()).toEqual([['edit', 'Chat A', '*nods slowly*']]);

        document.getElementById('chat').append(...messages);
        await emit('MESSAGE_UPDATED', 1);
        await jest.advanceTimersByTimeAsync(0);
        expect(storedDrafts()).toEqual([]);
    });

    test('is dropped by Cancel after its message was moved up, which sends no event', async () => {
        await openChat('Chat A', { messages: [greeting, userNods] });
        await editMessage(1, '*nods slowly*');

        drawMessages([userNods, greeting]);
        await emit('MESSAGE_UPDATED', 0);
        await jest.advanceTimersByTimeAsync(0);

        expect(storedDrafts()).toEqual([]);
    });

    describe('on a page of older messages', () => {
        const messages = [greeting, userNods, ...Array.from({ length: 8 }, (_, index) => message(`Message ${index}`))];

        /** Each call puts two older messages on screen, after a wait that a test can hold. */
        function loadOlderMessages(wait = async () => {}) {
            showMoreMessages.mockImplementation(async () => {
                const oldest = Number(document.querySelector('.mes')?.getAttribute('mesid'));
                await wait();
                if (oldest > 0 && document.querySelector(`.mes[mesid="${oldest}"]`)) {
                    drawMessages([...app.chat], Math.max(0, oldest - 2));
                }
            });
        }

        async function storeEdit() {
            await openChat('Chat A', { messages });
            await editMessage(1, '*nods slowly*');
            await reload();
        }

        test('opens after its page was loaded', async () => {
            loadOlderMessages();
            await storeEdit();

            await openChat('Chat A', { messages, from: 6 });
            await jest.runAllTimersAsync();

            expect(messageEdit.mock.calls).toEqual([[1, { draftText: '*nods slowly*' }]]);
        });

        test('waits for another load of older messages that is under way', async () => {
            let loads = 0;
            loadOlderMessages();
            const load = showMoreMessages.getMockImplementation();
            showMoreMessages.mockImplementation(async () => (++loads > 2 ? load() : undefined));
            await storeEdit();

            await openChat('Chat A', { messages, from: 6 });
            await jest.runAllTimersAsync();

            expect(messageEdit.mock.calls).toEqual([[1, { draftText: '*nods slowly*' }]]);
        });

        test('is kept and opens when the same chat is opened a second time meanwhile', async () => {
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            loadOlderMessages(() => held);
            await storeEdit();
            await openChat('Chat A', { messages, from: 6 });

            // The second open clears the chat first, and the load of the first open ends in the empty chat.
            document.getElementById('chat').replaceChildren();
            release();
            await jest.advanceTimersByTimeAsync(0);
            expect(showMoreMessages).toHaveBeenCalledTimes(1);
            loadOlderMessages();
            await openChat('Chat A', { messages, from: 6 });
            await jest.runAllTimersAsync();

            expect(messageEdit.mock.calls).toEqual([[1, { draftText: '*nods slowly*' }]]);
        });

        test.each([
            ['its message is deleted', () => app.chat.splice(1, 1)],
            ['the user opens another edit', () => messageEdit(6)],
        ])('is not restored any more when %s meanwhile', async (_change, change) => {
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            await storeEdit();
            showMoreMessages.mockImplementation(() => held);
            await openChat('Chat A', { messages, from: 6 });

            await change();
            jest.clearAllMocks();
            release();
            await jest.runAllTimersAsync();

            expect(showMoreMessages).not.toHaveBeenCalled();
            expect(messageEdit).not.toHaveBeenCalled();
        });

        test('is kept, and nothing loads or opens in the other chat, when a branch with the same messages opens meanwhile', async () => {
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            loadOlderMessages(() => held);
            await storeEdit();
            await openChat('Chat A', { messages, from: 6 });
            showMoreMessages.mockClear();

            await openChat('Branch of chat A', { messages, from: 1 });
            release();
            await jest.runAllTimersAsync();

            expect(showMoreMessages).not.toHaveBeenCalled();
            expect(messageEdit).not.toHaveBeenCalled();
            expect(storedDrafts()).toEqual([['edit', 'Chat A', '*nods slowly*']]);
        });
    });
});

describe('a chat that is deleted or renamed', () => {
    async function leaveDraftsInChatA() {
        await openChat('Chat A');
        type('typed in A');
        await messageEdit(0);
        type('edited in A', editor());
        box().value = '';
        await openChat('Chat B');
        messageEdit.mockClear();
    }

    test('leaves no draft for a chat that takes its name', async () => {
        await leaveDraftsInChatA();

        await emit('CHAT_DELETED', 'Chat A');

        expect(storedDrafts()).toEqual([]);
    });

    test('leaves no draft when its character is deleted', async () => {
        await leaveDraftsInChatA();

        await emit('CHARACTER_DELETED', { id: 0, character: { avatar: 'Reisen.png' } });

        expect(storedDrafts()).toEqual([]);
    });

    test('leaves the drafts of the other chats alone: one of a group, and one of another character', async () => {
        const entries = ['group:7:Chat A', 'character:Tewi.png:Chat C'].map(chat => ({ kind: 'composer', chat, text: 'kept' }));
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, account: 'user-a', entries }));
        await reload();
        await openChat('Chat B');

        await emit('CHAT_DELETED', 'Chat A');
        await emit('CHARACTER_DELETED', { id: 0, character: { avatar: 'Reisen.png' } });
        expect(storedDrafts().map(([, chat]) => chat)).toEqual(['Chat A', 'Chat C']);

        await emit('GROUP_CHAT_DELETED', 'Chat A');
        expect(storedDrafts().map(([, chat]) => chat)).toEqual(['Chat C']);
    });

    test('takes its drafts to the new name, and the open chat has them back', async () => {
        await openChat('Chat A');
        type('typed in A');
        await reload();
        await openChat('Chat A');
        await messageEdit(0);
        type('edited in A', editor());
        messageEdit.mockClear();

        // The rename loads the open chat again under its new name, and then sends the event.
        await openChat('Renamed');
        await emit('CHAT_RENAMED', { avatarId: 'Reisen.png', groupId: null, oldFileName: 'Chat A.jsonl', newFileName: 'Renamed.jsonl' });
        await jest.advanceTimersByTimeAsync(0);

        expect(box().value).toBe('typed in A');
        expect(messageEdit.mock.calls).toEqual([[0, { draftText: 'edited in A' }]]);
        expect(storedDrafts()).toEqual([['composer', 'Renamed', 'typed in A'], ['edit', 'Renamed', 'edited in A']]);
    });

    test('takes its drafts along when its character is renamed, which gives the character another avatar file', async () => {
        await leaveDraftsInChatA();

        await emit('CHARACTER_RENAMED', 'Reisen.png', 'Udonge.png');

        await openChat('Chat A', { avatar: 'Udonge.png' });
        expect(box().value).toBe('typed in A');
        expect(messageEdit.mock.calls).toEqual([[0, { draftText: 'edited in A' }]]);
    });
});

describe('the page', () => {
    test('keeps the text of the input that loaded the module, and no text that was in the box before', async () => {
        leavePage();
        await loadPage({ start: false });
        box().value = 'of another tab';
        await openChat('Chat A');
        await startModule();
        expect(storedDrafts()).toEqual([]);

        leavePage();
        let input;
        box().addEventListener('input', (event) => { input = event; }, { once: true });
        type('the first keys');
        await startModule(input);
        expect(storedDrafts()).toEqual([['composer', 'Chat A', 'the first keys']]);
    });

    test('writes at once when it hides, because a hidden page can be discarded without another event', async () => {
        await openChat('Chat A');
        type('mine');
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();

        const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        visibility.mockRestore();

        expect(sessionStorage.getItem(STORAGE_KEY)).toContain('mine');
    });

    test('reads no draft before a chat is open, because the account is not known yet', async () => {
        await openChat('Chat A');
        type('mine');
        leavePage();
        app.account = 'default-user';
        await loadPage();
        await closeChat();
        app.account = 'user-a';

        await openChat('Chat A');

        expect(box().value).toBe('mine');
    });
});
