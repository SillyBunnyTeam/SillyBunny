import vm from 'node:vm';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fetchChatRaw, fetchGroupChatRaw } from '../../../public/scripts/chat-reload-guard.js';
import { fetchWithCsrfRetry } from '../../../public/scripts/csrf-token-refresh.js';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

// The Data Bank works on a file for a while. These tests open another chat, refuse a request or drop it meanwhile.

const FIRST = { avatar: 'first.png', name: 'First', chat: 'first chat' };
const SECOND = { avatar: 'second.png', name: 'Second', chat: 'second chat' };
const OLD = { url: '/user/files/old.txt', name: 'notes.txt', size: 3, created: 1 };

/** What the page holds. */
let app;
/** What the server holds. */
let server;
/** What the server does with a path, in place of answering. @type {Map<string, () => Promise<unknown>>} */
let failing;
/** The functions of the Data Bank, over the state of the page as it is when they read it. */
let bank;
let toastr;

const ok = json => ({ ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) });
const refused = (status, json) => ({ ok: false, status, json: async () => json, text: async () => json?.error ?? 'Disk error' });
const noConnection = async () => { throw new TypeError('Failed to fetch'); };

async function fetchFromServer(path, { body } = {}) {
    if (failing.has(path)) return failing.get(path)();
    const request = JSON.parse(body);
    const chatOf = () => server.chats.get(request.id ?? `${request.avatar_url}/${request.file_name}`);
    switch (path) {
        case '/api/files/upload':
            server.files.set(`/user/files/${request.name}`, Buffer.from(request.data, 'base64').toString());
            return ok({ path: `/user/files/${request.name}` });
        case '/api/files/delete':
            return server.files.delete(request.path) ? ok({}) : refused(404);
        case '/api/chats/get':
        case '/api/chats/group/get':
            return chatOf() ? ok(chatOf()) : refused(404, { error: 'missing' });
        case '/api/chats/save':
        case '/api/chats/group/save': {
            const [header] = chatOf();
            if (header.chat_metadata.integrity !== request.chat[0].chat_metadata.integrity) return refused(400, { error: 'integrity' });
            return ok({ ok: true, integrity: saveChatFile(request.id ?? `${request.avatar_url}/${request.file_name}`, request.chat) });
        }
        default:
            throw new Error(`Unexpected request: ${path}`);
    }
}

function saveChatFile(key, [header, ...messages]) {
    const integrity = `${key} ${server.saves += 1}`;
    server.chats.set(key, [{ ...header, chat_metadata: { ...header.chat_metadata, integrity } }, ...messages]);
    return integrity;
}

const keyOf = ({ avatar, chat }) => `${avatar}/${chat}`;

/** Opens the chat of a character, as the page does: it waits for the saves, and then reads the file. */
async function openChat(character) {
    if (app.pendingSave) await script.saveChatConditional();
    await app.queue;
    app.loads += 1;
    app.isTemporary = false;
    app.chid = app.characters.indexOf(character);
    const [header, ...messages] = server.chats.get(keyOf(character));
    app.metadata = structuredClone(header.chat_metadata);
    app.messages = messages;
}

function enqueue(change) {
    const task = app.queue.then(() => change(new AbortController().signal));
    app.queue = task.catch(() => {});
    return task;
}

/** The parts of the page that the Data Bank uses. Each read gives the value of that moment, as an import does. */
const script = {
    get characters() { return app.characters; },
    get chat_metadata() { return app.metadata; },
    get isChatLoading() { return app.isLoading; },
    get selected_group() { return app.group?.id ?? null; },
    get this_chid() { return app.chid; },
    getCurrentChatId: () => app.group?.chat ?? app.characters[app.chid]?.chat,
    getRequestHeaders: () => ({}),
    queueChatFileChange: (_target, change) => enqueue(change),
    queueGroupChatFileChange: (_chatId, change) => enqueue(change),
    get reloadChatMutex() { return { isBusy: app.isReloading }; },
    watchChatLoads: () => {
        const { loads } = app;
        return () => loads !== app.loads;
    },
    refreshCsrfToken: async () => {},
    saveChatConditional: async () => {
        app.pendingSave = false;
        if (failing.has('chat') || app.isLoading || app.isTemporary) return false;
        app.metadata.integrity = saveChatFile(app.group?.chat ?? keyOf(app.characters[app.chid]), [{ chat_metadata: structuredClone(app.metadata) }, ...app.messages]);
        return true;
    },
    saveChatDebounced: () => { app.pendingSave = true; },
    saveSettings: async () => {
        app.pendingSettings = false;
        if (failing.has('settings')) return false;
        server.settings = structuredClone(app.settings);
        return true;
    },
    saveSettingsDebounced: () => { app.pendingSettings = true; },
};

beforeEach(async () => {
    let now = Date.UTC(2027, 0, 1);
    jest.spyOn(Date, 'now').mockImplementation(() => now += 1);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const settings = { attachments: [{ ...OLD }], character_attachments: {}, disabled_attachments: [] };
    app = { characters: [FIRST, SECOND], chid: 0, metadata: {}, messages: [], settings, queue: Promise.resolve(), isLoading: false, isReloading: false, isTemporary: false, loads: 0, pendingSave: false, pendingSettings: false };
    server = { files: new Map([[OLD.url, 'old']]), chats: new Map(), settings: structuredClone(settings), saves: 0 };
    failing = new Map();
    for (const character of [FIRST, SECOND]) saveChatFile(keyOf(character), [{ chat_metadata: { note: character.name } }, { mes: `Hello from ${character.name}` }]);
    saveChatFile('group chat', [{ chat_metadata: { note: 'Group' } }, { mes: 'Hello all' }]);
    await openChat(FIRST);

    global.fetch = jest.fn(fetchFromServer);

    toastr = { error: jest.fn(), warning: jest.fn() };
    bank = vm.createContext(Object.defineProperties({
        ATTACHMENT_SOURCE: { GLOBAL: 'global', CHAT: 'chat', CHARACTER: 'character' },
        Date,
        File,
        POPUP_RESULT: { AFFIRMATIVE: 1 },
        POPUP_TYPE: { CONFIRM: 'confirm' },
        compressRequest: async request => request,
        console,
        convertTextToBase64: text => Buffer.from(text).toString('base64'),
        eventSource: { emit: async () => {} },
        event_types: {},
        extension_settings: settings,
        fetch: fetchFromServer,
        fetchChatRaw,
        fetchGroupChatRaw,
        fetchWithCsrfRetry,
        getAvailableTargets: () => ['global', 'character', 'chat'],
        getBase64Async: async () => '',
        getFileAttachment: async url => server.files.get(url),
        getStringHash: text => text.length,
        isConvertible: () => false,
        isTemporaryChat: () => app.isTemporary,
        renderExtensionTemplateAsync: async () => 'dialog',
        t: createI18nMock().t,
        toastr,
        validateFile: async () => true,
    }, Object.getOwnPropertyDescriptors(script)));
    bank.delay = async () => { await new Promise(setImmediate); };
    bank.loadDataBank = async () => bank;
    loadDeclarations(bank, 'scripts/sillybunny-data-bank.js', ['LOAD_POLL_MS', 'MAX_CONFLICTS', 'unsavedOwners', 'isOpen', 'isMetadataLoading', 'waitForLoad', 'changeAttachments', 'saveAttachments', 'changeChat', 'changeClosedChat']);
    loadDeclarations(bank, 'scripts/chats.js', ['lastUploadTime', 'getAttachmentOwner', 'editAttachment', 'moveAttachment', 'replaceAttachment', 'deleteAttachment', 'uploadFileAttachment', 'uploadFileAttachmentToServer', 'deleteFileFromServer', 'ensureAttachmentsExist']);
});

/** Answers the dialog of Edit or Move, which has these values in its fields. */
function answerDialog(values, whileOpen = async () => {}) {
    const handlers = {};
    const field = name => ({ val: () => ({ on: (_event, handler) => { handlers[name] = handler; } }) });
    bank.$ = jest.fn(subject => (typeof subject === 'string' ? { find: selector => field(selector) } : { val: () => subject.value }));
    bank.callGenericPopup = async (_template, _type, _text, { onClosing = () => true }) => {
        for (const [name, value] of Object.entries(values)) handlers[name].call({ value });
        await whileOpen();
        dialog.isClosed = await onClosing({ result: 1 });
        return 1;
    };
}
/** Whether the dialog closed when the user pressed its button. */
const dialog = { isClosed: null };
const CONTENT = '[name="notepadFileContent"]';
const TARGET = '.moveAttachmentTarget';

const edit = (attachment = OLD, source = 'global') => bank.editAttachment(attachment, bank.getAttachmentOwner(source), () => {});
const move = () => bank.moveAttachment(OLD, bank.getAttachmentOwner('global'), () => {});
const upload = (source, name = 'new.txt') => bank.uploadFileAttachmentToServer(new File(['new'], name), source);

/** The files of a list with their text. A file that is gone has no text. */
const read = list => (list ?? []).map(({ url, name }) => [name, server.files.get(url)]);
/** What a load of the page reads, when nothing more is saved. */
const savedGlobal = () => read(server.settings.attachments);
const savedOf = character => read(server.settings.character_attachments[character.avatar]);
const savedInChat = key => read(server.chats.get(key)[0].chat_metadata.attachments);

const FAILURES = {
    'the server refuses the file': ['/api/files/upload', async () => refused(500)],
    'the request for the file never arrives': ['/api/files/upload', noConnection],
    'the server refuses the settings': ['settings', async () => false],
};

describe('a file that is edited or moved', () => {
    for (const [name, [path, answer]] of Object.entries(FAILURES)) {
        test(`stays where it is when ${name}`, async () => {
            failing.set(path, answer);

            answerDialog({ [CONTENT]: 'edited' });
            await edit();
            expect(savedGlobal()).toEqual([['notes.txt', 'old']]);
            expect(read(app.settings.attachments)).toContainEqual(['notes.txt', 'old']);
            // What the user wrote is in the dialog or in a file of its own.
            expect(dialog.isClosed && !read(app.settings.attachments).some(([, text]) => text === 'edited')).toBe(false);

            answerDialog({ [TARGET]: 'character' });
            await move();
            expect(savedGlobal()).toEqual([['notes.txt', 'old']]);
            expect(read(app.settings.attachments)).toContainEqual(['notes.txt', 'old']);
        });
    }

    test('stays where it is when the chat that it goes to cannot be saved', async () => {
        failing.set('chat', async () => false);
        answerDialog({ [TARGET]: 'chat' });

        await move();

        expect(savedGlobal()).toEqual([['notes.txt', 'old']]);
    });

    test('is replaced when everything works', async () => {
        answerDialog({ [CONTENT]: 'edited' });
        await edit();
        expect(savedGlobal()).toContainEqual(['notes.txt', 'edited']);
        expect(read(app.settings.attachments)).toEqual([['notes.txt', 'edited']]);
        expect([...server.files.values()]).toEqual(['edited']);
    });

    test('stays where it is when it goes to a temporary chat, which ends with the page', async () => {
        app.isTemporary = true;
        answerDialog({ [TARGET]: 'chat' });

        await move();

        expect(read(app.metadata.attachments)).toEqual([['notes.txt', 'old']]);
        expect(savedGlobal()).toEqual([['notes.txt', 'old']]);
        expect(read(app.settings.attachments)).toEqual([['notes.txt', 'old']]);
    });

    test('goes to the character that was open when the dialog asked', async () => {
        answerDialog({ [TARGET]: 'character' }, () => openChat(SECOND));

        await move();
        await script.saveSettings();

        expect(savedOf(FIRST)).toEqual([['notes.txt', 'old']]);
        expect(savedOf(SECOND)).toEqual([]);
    });

    test('keeps the new text when both files get the same name, because the clock did not move on', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(1);
        app.settings.attachments = [];
        await upload('global', 'same.txt');
        const [attachment] = app.settings.attachments;
        answerDialog({ [CONTENT]: 'edited' });

        await edit(attachment);

        expect(read(app.settings.attachments)).toEqual([['same.txt', 'edited']]);
    });

    test('goes back to its own chat when another chat opens while the dialog is open', async () => {
        await upload('chat', 'plan.txt');
        const [attachment] = app.metadata.attachments;
        answerDialog({ [CONTENT]: 'edited' }, () => openChat(SECOND));

        await edit(attachment, 'chat');

        expect(savedInChat(keyOf(FIRST))).toEqual([['plan.txt', 'edited']]);
        expect(app.metadata.attachments ?? []).toEqual([]);
    });
});

/** Lets everything run that waits for nothing but a turn. */
const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const lastBody = path => globalFetch().filter(([url]) => url === path).at(-1)[1].body;
const globalFetch = () => global.fetch.mock.calls;

/** Starts a load when the file is on the server and before it is in its list. */
async function uploadDuring(startLoad) {
    let endLoad;
    failing.set('/api/files/upload', async () => {
        failing.clear();
        endLoad = startLoad();
        return fetchFromServer('/api/files/upload', { body: JSON.stringify({ name: 'new.txt', data: Buffer.from('new').toString('base64') }) });
    });
    const url = await upload('chat');
    return { endLoad, url };
}

describe('an upload that ends after another chat was opened', () => {
    /** Holds the upload until the other chat is open. */
    async function uploadAndOpen(source, onOpen = () => {}) {
        failing.set('/api/files/upload', async () => {
            failing.clear();
            app.group = undefined;
            await openChat(SECOND);
            onOpen();
            return fetchFromServer('/api/files/upload', { body: JSON.stringify({ name: 'new.txt', data: Buffer.from('new').toString('base64') }) });
        });
        return upload(source);
    }

    test('goes to the chat that it was meant for, with the messages and the metadata of that chat', async () => {
        expect(await uploadAndOpen('chat')).toBe('/user/files/new.txt');

        expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
        const [header, ...messages] = server.chats.get(keyOf(FIRST));
        expect(header.chat_metadata.note).toBe('First');
        expect(messages).toEqual([{ mes: 'Hello from First' }]);
        await script.saveChatConditional();
        expect(savedInChat(keyOf(SECOND))).toEqual([]);
    });

    test('goes to the group chat that it was meant for', async () => {
        app.group = { id: 'group', chat: 'group chat' };
        app.chid = undefined;
        app.metadata = structuredClone(server.chats.get('group chat')[0].chat_metadata);

        await uploadAndOpen('chat');

        expect(savedInChat('group chat')).toEqual([['new.txt', 'new']]);
        expect(app.metadata.attachments ?? []).toEqual([]);
    });

    test('goes to the character that it was meant for', async () => {
        await uploadAndOpen('character');
        await script.saveSettings();

        expect(savedOf(FIRST)).toEqual([['new.txt', 'new']]);
        expect(savedOf(SECOND)).toEqual([]);
    });

    test('is in the chat when the user opens it again at once', async () => {
        await uploadAndOpen('chat');
        await openChat(FIRST);
        expect(read(app.metadata.attachments)).toEqual([['new.txt', 'new']]);
        // The page can save the chat, because it has the mark of the last save.
        await expect(fetchFromServer('/api/chats/save', { body: JSON.stringify({ avatar_url: FIRST.avatar, file_name: FIRST.chat, chat: [{ chat_metadata: app.metadata }] }) })).resolves.toMatchObject({ ok: true });
    });

    test('keeps what another page saves in that chat meanwhile', async () => {
        let reads = 0;
        await uploadAndOpen('chat', () => failing.set('/api/chats/get', async () => {
            const chat = structuredClone(server.chats.get(keyOf(FIRST)));
            if ((reads += 1) === 1) saveChatFile(keyOf(FIRST), [...chat, { mes: 'From another page' }]);
            return ok(chat);
        }));

        expect(reads).toBe(2);
        expect(server.chats.get(keyOf(FIRST)).slice(1)).toEqual([{ mes: 'Hello from First' }, { mes: 'From another page' }]);
        expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
    });

    test('is in the chat when that chat is being opened again at that moment', async () => {
        await uploadAndOpen('chat', () => {
            app.chid = 0;
            app.isLoading = true;
            const { chat_metadata: metadata } = structuredClone(server.chats.get(keyOf(FIRST))[0]);
            setTimeout(() => {
                app.metadata = metadata;
                app.messages = [{ mes: 'Hello from First' }];
                app.isLoading = false;
            });
        });
        await settle();

        expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
        expect(savedInChat(keyOf(SECOND))).toEqual([]);
    });

    test('is in the chat after a reload of that chat that had read the file before', async () => {
        const waiting = uploadDuring(() => {
            app.isReloading = true;
            const { chat_metadata: metadata } = structuredClone(server.chats.get(keyOf(FIRST))[0]);
            return () => {
                app.metadata = metadata;
                app.isReloading = false;
            };
        });
        const { endLoad, url } = await waiting;
        // The upload has ended before the load has, because what loads the chat can wait for a listener that waits for the upload.
        expect(url).toMatch(/^\/user\/files\//);
        endLoad();
        await settle();

        expect(read(app.metadata.attachments)).toEqual([['new.txt', 'new']]);
        expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
    });

    test('goes to its chat when the user is leaving it and its own save comes too late', async () => {
        failing.set('chat', async () => false);
        jest.spyOn(bank, 'saveChatConditional').mockImplementationOnce(async () => {
            failing.delete('chat');
            await openChat(SECOND);
            return false;
        });

        await upload('chat');

        expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
        expect(app.metadata.attachments ?? []).toEqual([]);
    });

    test('does not go to another temporary chat', async () => {
        app.isTemporary = true;
        failing.set('/api/files/upload', async () => {
            failing.clear();
            app.loads += 1;
            app.metadata = {};
            return ok({ path: '/user/files/new.txt' });
        });

        expect(await upload('chat')).toBeUndefined();

        expect(app.metadata.attachments ?? []).toEqual([]);
        expect(toastr.error).toHaveBeenCalledWith('The chat changed in the meantime', 'Could not upload file');
    });

    test('is read by a page that opens the chat again while the file is being changed', async () => {
        let opening;
        await uploadAndOpen('chat', () => failing.set('/api/chats/save', async () => {
            failing.clear();
            opening = openChat(FIRST);
            await settle();
            expect(app.chid).toBe(1);
            return fetchFromServer('/api/chats/save', { body: lastBody('/api/chats/save') });
        }));
        await opening;

        expect(read(app.metadata.attachments)).toEqual([['new.txt', 'new']]);
        expect(app.metadata.integrity).toBe(server.chats.get(keyOf(FIRST))[0].chat_metadata.integrity);
    });

    for (const [name, answer] of Object.entries({ 'the server refuses it': async () => refused(500, { error: 'Disk error' }), 'the server cannot be reached': noConnection })) {
        test(`says so when its chat cannot be changed, because ${name}`, async () => {
            expect(await uploadAndOpen('chat', () => failing.set('/api/chats/save', answer))).toBeUndefined();

            expect(toastr.error).toHaveBeenCalledTimes(1);
            expect(toastr.error).toHaveBeenCalledWith('The chat changed in the meantime', 'Could not upload file');
            expect(app.metadata.attachments ?? []).toEqual([]);
        });
    }
});

test('a file that is added to the open chat is saved when another chat opens at once', async () => {
    await upload('chat');
    await openChat(SECOND);
    expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
});

test('a file of a closed chat stays when its chat cannot be changed', async () => {
    await upload('chat');
    const owner = bank.getAttachmentOwner('chat');
    const [attachment] = app.metadata.attachments;
    await openChat(SECOND);
    failing.set('/api/chats/save', noConnection);

    await bank.deleteAttachment(attachment, 'chat', () => {}, false, false, owner);

    expect(savedInChat(keyOf(FIRST))).toEqual([['new.txt', 'new']]);
    expect(toastr.error).toHaveBeenCalledWith('The chat changed in the meantime', 'Could not delete file');
});

test('two files with one name that are uploaded in one tick of the clock stay two files', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1);
    await Promise.all([
        bank.uploadFileAttachmentToServer(new File(['one'], 'same.txt'), 'global'),
        bank.uploadFileAttachmentToServer(new File(['two'], 'same.txt'), 'character'),
    ]);
    await script.saveSettings();

    expect(savedGlobal()).toContainEqual(['same.txt', 'one']);
    expect(savedOf(FIRST)).toEqual([['same.txt', 'two']]);
});

test('a file that is deleted from a character is gone after a reload', async () => {
    await upload('character');
    await script.saveSettings();
    const [attachment] = app.settings.character_attachments[FIRST.avatar];

    await bank.deleteAttachment(attachment, 'character', () => {}, false);

    expect(app.pendingSettings).toBe(true);
    await script.saveSettings();
    expect(server.settings.character_attachments[FIRST.avatar]).toEqual([]);
});
