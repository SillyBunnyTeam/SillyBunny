/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { importGroupChatsModule } from '../../support/util/group-chats-module-harness.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const UNSAVED = 'error | Your chat could not be saved | Check the server connection and keep this page open until the chat saves';

const answer = (status, body = {}) => ({ ok: status === 200, status, statusText: 'failure', json: async () => body, text: async () => '' });

let toastr;
/** What the server answers to the next save. A function can throw, as a request without an answer does. */
let onSave;

beforeEach(() => {
    toastr = createToastrRecorder();
    onSave = () => answer(200, { integrity: 'next' });
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
});

const noAnswer = () => { throw new TypeError('Failed to fetch'); };

async function openGroupChat() {
    const load = async url => answer(200, url === '/api/chats/group/get' ? [{ mes: 'Hello', extra: {} }] : {});
    const { groupChats } = await importGroupChatsModule({
        fetch: load,
        chat: [{ mes: 'Hello', extra: {} }],
        chat_metadata: {},
        fetchWithCsrfRetry: async url => (url === '/api/chats/group/save' ? onSave() : load(url)),
    });
    window.toastr = toastr;
    groupChats.groups.push({ id: 'group', chat_id: 'story', chats: ['story'], members: [] });
    await groupChats.openGroupById('group');
    return { save: () => groupChats.saveGroupChat('group', false).catch(() => false) };
}

describe('a Roleplay chat with a group that cannot be saved', () => {
    test.each([['refuses it', () => answer(500, { error: 'http' })], ['gives no answer', noAnswer]])('raises one message that stays while the server %s, and withdraws it on the next save', async (failure, respond) => {
        const chat = await openGroupChat();
        await chat.save();
        expect(toastr.live).toEqual([]);

        onSave = respond;
        await chat.save();
        await chat.save();
        expect(toastr.lines()).toEqual([UNSAVED]);
        expect(toastr.live[0].options.timeOut).toBe(0);

        onSave = () => answer(200, { integrity: 'later' });
        await chat.save();
        expect(toastr.live).toEqual([]);
    });

    test('a save that would remove most of the chat says so', async () => {
        const chat = await openGroupChat();
        onSave = () => answer(409, { error: 'destructive', reason: 'shrink' });
        await chat.save();
        expect(toastr.lines()).toEqual(['error | Chat not saved | This save would have wiped messages, so the chat file was left unchanged. Reload the page to resync.']);
    });
});
