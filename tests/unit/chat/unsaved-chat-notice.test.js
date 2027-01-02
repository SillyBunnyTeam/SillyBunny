/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { installBroadcastChannel } from '../../support/util/broadcast-channel.js';
import { importScriptModule } from '../../support/util/script-harness.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

installBroadcastChannel();

const UNSAVED = 'error | Your chat could not be saved | Check the server connection and keep this page open until the chat saves';
const REFUSED = 'error | Chat not saved | This save would have wiped messages, so the chat file was left unchanged. Reload the page to resync.';

const answer = (status, body = {}) => ({ ok: status === 200, status, statusText: 'failure', json: async () => body, text: async () => '' });

const SIGNED_OUT = 'warning | Your account was signed out | Your changes will not be saved until the next sign-in';
/** What the server answers to a save without an account, and to one with the token of an earlier session. */
const refusal = (isSignedOut = true) => ({
    ok: false, status: 403, statusText: 'Forbidden',
    headers: { get: name => (isSignedOut && name === 'X-Signed-Out' ? 'true' : null) },
    clone() { return this; },
    text: async () => (isSignedOut ? 'Forbidden' : 'Invalid CSRF token. Please refresh the page and try again.'),
    json: async () => { throw new SyntaxError('Not JSON'); },
});
const settle = async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

let toastr;
/** The account that the server sees in `/csrf-token`. */
let account;
/** What the server answers to the next save. A function can throw, as a request without an answer does. */
let onSave;

beforeEach(() => {
    toastr = createToastrRecorder();
    account = 'alice';
    onSave = () => answer(200, { integrity: 'next' });
    ask.mockReset().mockResolvedValue('cancel');
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
});

const noAnswer = () => { throw new TypeError('Failed to fetch'); };

const ask = jest.fn();

async function openSoloChat() {
    const loaded = await importScriptModule({
        mocks: {
            'scripts/server-generations.js': {
                createGenerationCommitPlan: jest.fn(() => null), initServerGenerations: jest.fn(), reloadServerCommittedReply: jest.fn(async () => false),
                describeOpenChat: () => ({ chat: { chat: { avatar: 'bunny.png' }, file: 'story' } }),
            },
            'scripts/sillybunny-editor/leave-dialog.js': { askLeaveEditor: ask },
        },
        fetch: async (url) => {
            if (String(url) === '/csrf-token') return answer(200, { token: `token of ${account}`, ...(account && { handle: account }) });
            return String(url) === '/api/chats/save' ? onSave() : answer(200);
        },
        keepReal: ['scripts/csrf-token-refresh.js', 'scripts/chat-save-guard.js', 'scripts/chat-backup-sequence.js', 'scripts/sillybunny-request-errors.js'],
        toastr,
    });
    loaded.script.characters.push({ name: 'Bunny', avatar: 'bunny.png', chat: 'story', first_mes: 'Hello', data: { extensions: {} } });
    loaded.script.setCharacterId(0);
    await loaded.script.refreshCsrfToken();
    loaded.script.chat.push({ name: 'Bunny', mes: 'Hello', extra: {} });
    return { save: options => loaded.script.saveChat(options), leave: loaded.script.flushPendingChatSavesForNavigation, cleanup: loaded.cleanup };
}

describe('a Roleplay chat with one character that cannot be saved', () => {
    test.each([['refuses it', () => answer(500, { error: 'http' })], ['gives no answer', noAnswer]])('raises one message that stays while the server %s, and withdraws it on the next save', async (failure, respond) => {
        const chat = await openSoloChat();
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
        chat.cleanup();
    });

    test('a save that would remove most of the chat raises the message that stays', async () => {
        const chat = await openSoloChat();
        onSave = () => answer(409, { error: 'destructive', reason: 'shrink' });
        await chat.save();
        await chat.save();
        expect(toastr.lines()).toEqual([REFUSED]);
        expect(toastr.live[0].options.timeOut).toBe(0);
        chat.cleanup();
    });

    test('a refused save that its caller must hear of keeps the message about the refusal', async () => {
        const chat = await openSoloChat();
        onSave = () => answer(409, { error: 'destructive', reason: 'shrink' });
        await expect(chat.save({ throwOnError: true })).rejects.toThrow('destructive');
        expect(toastr.lines()).toEqual([REFUSED]);
        chat.cleanup();
    });

    test.each([
        ['nobody is signed in', () => { account = null; return refusal(); }],
        ['another account is signed in', () => { account = 'bob'; return refusal(false); }],
    ])('is one message about the account when %s, and none is left after the sign-in', async (name, refuse) => {
        const chat = await openSoloChat();
        // The connection was gone first, so the chat has a message of its own.
        onSave = noAnswer;
        await chat.save();
        expect(toastr.lines()).toEqual([UNSAVED]);

        onSave = refuse;
        await chat.save();
        await chat.save();
        await chat.save({ chatName: 'story - Checkpoint #1' });
        await settle();
        expect(toastr.lines()).toEqual([SIGNED_OUT]);

        account = 'alice';
        onSave = () => answer(200, { integrity: 'later' });
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(toastr.live).toEqual([]);
        chat.cleanup();
    });

    test('has its own message again when the server refuses the new token too', async () => {
        const chat = await openSoloChat();
        onSave = () => refusal(false);
        await chat.save();
        await settle();
        expect(toastr.lines()).toEqual([UNSAVED]);
        chat.cleanup();
    });

    test('a checkpoint that could not be written has a message of its own, which a save of the chat does not end', async () => {
        const chat = await openSoloChat();
        onSave = noAnswer;
        await chat.save({ chatName: 'story - Checkpoint #1' });
        onSave = () => answer(200, { integrity: 'later' });
        await chat.save();
        expect(toastr.lines()).toEqual([UNSAVED]);

        await chat.save({ chatName: 'story - Checkpoint #1' });
        expect(toastr.live).toEqual([]);
        chat.cleanup();
    });
});

describe('leaving a chat that only this page holds', () => {
    test.each([
        ['could not be saved', () => answer(500, { error: 'http' })],
        ['would lose most of its messages', () => answer(409, { error: 'destructive', reason: 'shrink' })],
        ['waits for a sign-in', () => { account = null; return refusal(); }],
    ])('asks when the chat %s and still cannot be saved, also once its message was dismissed', async (name, refuse) => {
        const chat = await openSoloChat();
        await expect(chat.leave()).resolves.toBe(true);
        onSave = refuse;
        await chat.save();
        await settle();
        expect(ask).not.toHaveBeenCalled();

        await expect(chat.leave()).resolves.toBe(false);
        expect(ask).toHaveBeenLastCalledWith({ save: false });
        toastr.live.splice(0);
        await expect(chat.leave()).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(2);

        // The caller that asks itself, and one that leaves nothing.
        await expect(chat.leave({ asks: false })).resolves.toBe(true);
        await expect(chat.leave({ staying: true })).resolves.toBe(true);
        expect(ask).toHaveBeenCalledTimes(2);
        chat.cleanup();
    });

    test('saves once more, and asks nothing when that works', async () => {
        const chat = await openSoloChat();
        onSave = noAnswer;
        await chat.save();
        onSave = () => answer(200, { integrity: 'later' });
        await expect(chat.leave()).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
        expect(toastr.live).toEqual([]);
        chat.cleanup();
    });

    test('takes the message about the chat away when the user leaves without it', async () => {
        const chat = await openSoloChat();
        onSave = noAnswer;
        await chat.save();
        ask.mockResolvedValue('discard');
        await expect(chat.leave()).resolves.toBe(true);
        expect(toastr.live).toEqual([]);
        await expect(chat.leave()).resolves.toBe(true);
        expect(ask).toHaveBeenCalledTimes(1);
        chat.cleanup();
    });
});
