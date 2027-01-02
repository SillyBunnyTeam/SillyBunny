/** @jest-environment jsdom */
import vm from 'node:vm';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { loadUpstreamExtension } from '../../support/util/upstream-extension-harness.js';

const OLD = { url: '/user/files/old.txt', name: 'notes.txt', size: 3, created: 1 };

let settings;
let serverFiles;
let failing;

/** The commands over the real functions of `chats.js`, with a server that holds files and can refuse a request. */
async function loadCommands() {
    const chats = vm.createContext({});
    Object.assign(chats, {
        console,
        Date,
        characters: [],
        this_chid: undefined,
        chat_metadata: {},
        extension_settings: settings,
        eventSource: { emit: async () => {} },
        event_types: {},
        fetch: async (path, { body }) => {
            if (failing.has(path)) return { ok: false, text: async () => 'Disk error' };
            const { name, data, path: file } = JSON.parse(body);
            if (path === '/api/files/delete') return { ok: serverFiles.delete(file) };
            serverFiles.set(`/user/files/${name}`, atob(data));
            return { ok: true, json: async () => ({ path: `/user/files/${name}` }) };
        },
        convertTextToBase64: text => btoa(text),
        getBase64Async: async () => '',
        getRequestHeaders: () => ({}),
        getStringHash: () => 1,
        isConvertible: () => false,
        saveMetadataDebounced: () => {},
        saveSettingsDebounced: () => {},
        t: createI18nMock().t,
        validateFile: async () => true,
        ATTACHMENT_SOURCE: { GLOBAL: 'global', CHAT: 'chat', CHARACTER: 'character' },
    });
    loadDeclarations(chats, 'scripts/chats.js', ['uploadFileAttachment', 'uploadFileAttachmentToServer', 'deleteFileFromServer', 'deleteAttachment', 'ensureAttachmentsExist']);

    const loaded = await loadUpstreamExtension('attachments', {
        settings,
        modules: {
            'scripts/chats.js': {
                deleteAttachment: chats.deleteAttachment,
                getDataBankAttachments: () => settings.attachments,
                getDataBankAttachmentsForSource: source => (source === 'global' ? settings.attachments : []),
                getFileAttachment: jest.fn(),
                uploadFileAttachmentToServer: chats.uploadFileAttachmentToServer,
            },
            'scripts/slash-commands/SlashCommandClosure.js': { SlashCommandClosure: class {} },
            'scripts/slash-commands/SlashCommandExecutor.js': { SlashCommandExecutor: class {} },
        },
    });
    chats.toastr = loaded.toastr;
    return loaded;
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    settings = { attachments: [{ ...OLD }], disabled_attachments: [] };
    serverFiles = new Map([[OLD.url, 'old']]);
    failing = new Set();
    // jsdom has no File.text().
    File.prototype.text = function () {
        return new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsText(this);
        });
    };
});

const listed = () => settings.attachments.map(({ url, name }) => ({ name, text: serverFiles.get(url) }));

describe('/db-update', () => {
    test('keeps the old file and its entry when the new one cannot be saved', async () => {
        failing.add('/api/files/upload');
        const { commands, toastr } = await loadCommands();

        const url = await commands.get('db-update')({ source: 'global', name: OLD.name }, 'new');

        expect(url).toBeFalsy();
        expect(listed()).toEqual([{ name: OLD.name, text: 'old' }]);
        expect(toastr.error).toHaveBeenCalledTimes(1);
    });

    test('replaces the old file and returns the address of the new one', async () => {
        const { commands } = await loadCommands();

        const url = await commands.get('db-update')({ source: 'global', name: OLD.name }, 'new');

        expect(listed()).toEqual([{ name: OLD.name, text: 'new' }]);
        expect(settings.attachments[0].url).toBe(url);
        expect([...serverFiles.keys()]).toEqual([url]);
    });

    test('returns the new address and says that the old file is still on the server', async () => {
        failing.add('/api/files/delete');
        const { commands, toastr } = await loadCommands();

        const url = await commands.get('db-update')({ source: 'global', name: OLD.name }, 'new');

        expect(listed()).toEqual([{ name: OLD.name, text: 'new' }]);
        expect(settings.attachments[0].url).toBe(url);
        expect(toastr.error).toHaveBeenCalledWith('Error: Disk error', 'Could not delete file');
    });

    test('keeps the old file when its chat was closed during the upload', async () => {
        const { commands } = await loadCommands();

        const update = commands.get('db-update')({ source: 'global', name: OLD.name }, 'new');
        settings.attachments = [];
        await update;

        expect(serverFiles.get(OLD.url)).toBe('old');
    });
});

describe('/db-delete', () => {
    test('says that the server could not delete the file', async () => {
        failing.add('/api/files/delete');
        const { commands, toastr } = await loadCommands();

        await commands.get('db-delete')({ source: 'global' }, OLD.name);

        expect(toastr.error).toHaveBeenCalledTimes(1);
        expect(toastr.error).toHaveBeenCalledWith('Error: Disk error', 'Could not delete file');
    });

    test('deletes the file and its entry without a message', async () => {
        const { commands, toastr } = await loadCommands();

        await expect(commands.get('db-delete')({ source: 'global' }, OLD.name)).resolves.toBe('');

        expect(listed()).toEqual([]);
        expect(serverFiles.size).toBe(0);
        expect(toastr.error).not.toHaveBeenCalled();
    });
});
