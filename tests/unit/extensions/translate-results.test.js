/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createDeferred, loadUpstreamExtension, settled } from '../../support/util/upstream-extension-harness.js';

const failed = { ok: false, statusText: 'Internal Server Error' };
const translated = text => ({ ok: true, text: async () => text });

const FIRST_CHAT = { characters: [{ avatar: 'first.png' }, { avatar: 'second.png' }], characterId: 0, groupId: null, chatId: 'a chat' };

let chat;

async function loadTranslate(autoMode) {
    return loadUpstreamExtension('translate', {
        html: '<textarea id="send_textarea"></textarea><div id="translate_wand_container"></div><div id="chat"></div>',
        settings: { translate: { provider: 'google', target_language: 'de', internal_language: 'en', auto_mode: autoMode } },
        context: { ...FIRST_CHAT, chat, saveChat: jest.fn(async () => {}) },
        script: { reloadCurrentChat: jest.fn(), saveChatDebounced: jest.fn(), updateMessageBlock: jest.fn(), updateMessageTokenAccounting: jest.fn() },
        extensions: { renderExtensionTemplateAsync: async (_extension, name) => (name === 'buttons' ? '<div id="translate_chat"></div><div id="translate_input_message"></div>' : '') },
        modules: {
            'scripts/popup.js': { POPUP_TYPE: {}, callGenericPopup: jest.fn() },
            'scripts/sillybunny-delete-confirm.js': { confirmVerb: jest.fn() },
            'scripts/reasoning.js': { updateReasoningUI: jest.fn() },
            'scripts/secrets.js': { secret_state: {} },
            'scripts/utils.js': { splitRecursive: text => [text] },
        },
    });
}

const messageBox = () => document.getElementById('send_textarea');

beforeEach(() => {
    chat = [];
    jest.spyOn(console, 'log').mockImplementation(() => {});
    global.fetch = jest.fn(async () => failed);
});

describe('a message that the user impersonates', () => {
    test('stays as it was when its translation fails, and the error shows once', async () => {
        const { events, toastr } = await loadTranslate('responses');
        messageBox().value = 'My reply';

        await events.emit('IMPERSONATE_READY', 'My reply');

        expect(messageBox().value).toBe('My reply');
        expect(toastr.error).toHaveBeenCalledTimes(1);
        expect(toastr.warning).not.toHaveBeenCalled();
    });

    test('keeps what the user types while the translation runs, and says that it was not translated', async () => {
        const answer = createDeferred();
        global.fetch.mockReturnValue(answer.promise);
        const { events, toastr } = await loadTranslate('responses');
        messageBox().value = 'My reply';

        const translation = events.emit('IMPERSONATE_READY', 'My reply');
        messageBox().value = 'My reply, and more';
        answer.resolve(translated('Meine Antwort'));
        await translation;

        expect(messageBox().value).toBe('My reply, and more');
        expect(toastr.warning).toHaveBeenCalledTimes(1);
    });

    test('is replaced by its translation', async () => {
        global.fetch.mockResolvedValue(translated('Meine Antwort'));
        const { events } = await loadTranslate('responses');
        messageBox().value = 'My reply';

        await events.emit('IMPERSONATE_READY', 'My reply');

        expect(messageBox().value).toBe('Meine Antwort');
    });
});

describe('a message that the user sent', () => {
    test('keeps its text when its translation fails', async () => {
        chat = [{ is_user: true, mes: 'Mein Text', extra: {} }];
        const { events, toastr } = await loadTranslate('inputs');

        await events.emit('USER_MESSAGE_RENDERED', 0);

        expect(chat[0]).toEqual({ is_user: true, mes: 'Mein Text', extra: {} });
        expect(toastr.error).toHaveBeenCalledTimes(1);
    });

    test('keeps an edit that the user makes while the translation runs', async () => {
        chat = [{ is_user: true, mes: 'Mein Text', extra: {} }];
        const answer = createDeferred();
        global.fetch.mockReturnValue(answer.promise);
        const { events } = await loadTranslate('inputs');

        const translation = events.emit('USER_MESSAGE_RENDERED', 0);
        chat[0].mes = 'Mein neuer Text';
        answer.resolve(translated('My text'));
        await translation;

        expect(chat[0]).toEqual({ is_user: true, mes: 'Mein neuer Text', extra: {} });
    });

    test('holds the translation for the model and shows the text that the user wrote', async () => {
        chat = [{ is_user: true, mes: 'Mein Text', extra: {} }];
        global.fetch.mockResolvedValue(translated('My text'));
        const { events } = await loadTranslate('inputs');

        await events.emit('USER_MESSAGE_RENDERED', 0);

        expect(chat[0]).toEqual({ is_user: true, mes: 'My text', extra: { display_text: 'Mein Text' } });
    });
});

describe('Translate Chat, when its messages are no longer in the open chat', () => {
    const ANOTHER_CHAT = 'A different chat was loaded. Messages translated so far remain translated';
    const SAME_CHAT = 'The chat changed in the meantime. Messages translated so far remain translated';

    test.each([
        ['another character with a chat of the same name was opened', ANOTHER_CHAT, context => Object.assign(context, { characterId: 1, chat: [{ mes: 'Other', extra: {} }] })],
        ['another chat of the same character was opened', ANOTHER_CHAT, context => Object.assign(context, { chatId: 'another chat', chat: [{ mes: 'Other', extra: {} }] })],
        ['a group was opened', ANOTHER_CHAT, context => Object.assign(context, { characterId: undefined, groupId: 'group', chatId: 'group chat', chat: [] })],
        ['a message was deleted', SAME_CHAT, context => context.chat.shift()],
        ['the same chat was loaded again', SAME_CHAT, context => { context.chat = context.chat.map(message => ({ ...message })); }],
        ['the chat was closed and none is open', SAME_CHAT, context => Object.assign(context, { characterId: undefined, chatId: undefined, chat: [] })],
    ])('stops after %s, and says what happened', async (_name, text, change) => {
        chat = [{ mes: 'One', extra: {} }, { mes: 'Two', extra: {} }, { mes: 'Three', extra: {} }];
        const second = createDeferred();
        global.fetch.mockResolvedValueOnce(translated('Eins')).mockReturnValueOnce(second.promise);
        const { context, toastr } = await loadTranslate('none');

        document.getElementById('translate_chat').click();
        await settled(() => expect(global.fetch).toHaveBeenCalledTimes(2));
        change(context);
        second.resolve(translated('Zwei'));
        await settled(() => expect(toastr.warning).toHaveBeenCalled());

        expect(toastr.warning.mock.calls).toEqual([[text, 'Chat translation stopped']]);
        expect(global.fetch).toHaveBeenCalledTimes(2);
        expect(context.saveChat).not.toHaveBeenCalled();
    });
});

describe('the translation of one message, when its chat is closed before it arrives', () => {
    const openSecondChat = context => Object.assign(context, { characterId: 1, chatId: 'another chat', chat: [{ is_user: false, mes: 'Other', extra: {} }] });
    const loadAgain = (context) => { context.chat = JSON.parse(JSON.stringify(context.chat)); };
    const press = () => $('<div class="mes" mesid="0"><div class="mes_translate"></div></div>').appendTo('#chat').find('.mes_translate').trigger('click');

    test.each([
        ['that the user sent', 'inputs', { is_user: true, mes: 'Mein Text', extra: {} }, events => events.emit('USER_MESSAGE_RENDERED', 0), openSecondChat, 'A different chat was loaded'],
        ['that the model wrote', 'responses', { is_user: false, mes: 'Hello', extra: {} }, events => events.emit('CHARACTER_MESSAGE_RENDERED', 0), openSecondChat, 'A different chat was loaded'],
        ['that the model wrote with reasoning', 'responses', { is_user: false, mes: 'Hello', extra: { reasoning: 'A thought' } }, events => events.emit('CHARACTER_MESSAGE_RENDERED', 0), openSecondChat, 'A different chat was loaded'],
        ['whose button the user pressed', 'none', { is_user: false, mes: 'Hello', extra: { reasoning: 'A thought' } }, press, openSecondChat, 'A different chat was loaded'],
        ['of a chat that was loaded again', 'none', { is_user: false, mes: 'Hello', extra: {} }, press, loadAgain, 'The chat changed in the meantime'],
    ])('is not lost without a word for a message %s, and goes to no other message', async (_name, autoMode, message, translateIt, change, text) => {
        chat = [message];
        const answer = createDeferred();
        global.fetch.mockReturnValueOnce(answer.promise).mockResolvedValue(translated('Another translation'));
        const { context, events, toastr } = await loadTranslate(autoMode);

        translateIt(events);
        await settled(() => expect(global.fetch).toHaveBeenCalledTimes(1));
        change(context);
        const shown = JSON.parse(JSON.stringify(context.chat));
        answer.resolve(translated('A translation'));
        await settled(() => expect(toastr.warning).toHaveBeenCalled());
        await new Promise(resolve => setTimeout(resolve));

        expect(toastr.warning.mock.calls).toEqual([[text, 'Your message was not translated']]);
        expect(context.chat).toEqual(shown);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });
});

describe('a translation that fails', () => {
    test('leaves the translation that the message has when Translate Chat asked for it', async () => {
        chat = [{ mes: 'Hello', extra: { display_text: 'Hallo', reasoning: 'A thought', reasoning_display_text: 'Ein Gedanke' } }];
        const { context } = await loadTranslate('none');
        const saved = createDeferred();
        context.saveChat = async () => saved.resolve();

        document.getElementById('translate_chat').click();
        await saved.promise;

        expect(chat[0].extra).toEqual({ display_text: 'Hallo', reasoning: 'A thought', reasoning_display_text: 'Ein Gedanke' });
    });

    test('leaves the translation that another run has made in the meantime', async () => {
        chat = [{ is_user: false, mes: 'Hello', extra: {} }];
        const first = createDeferred();
        global.fetch.mockReturnValueOnce(first.promise).mockResolvedValue(translated('Hallo'));
        const { events } = await loadTranslate('responses');

        const failing = events.emit('CHARACTER_MESSAGE_RENDERED', 0);
        await settled(() => expect(global.fetch).toHaveBeenCalledTimes(1));
        await events.emit('MESSAGE_UPDATED', 0);
        first.resolve(failed);
        await failing;

        expect(chat[0].extra.display_text).toBe('Hallo');
    });

    test('takes the old translation off a message that the user edited', async () => {
        chat = [{ is_user: false, mes: 'A new text', extra: { display_text: 'Der alte Text' } }];
        const { events } = await loadTranslate('responses');

        await events.emit('MESSAGE_UPDATED', 0);

        expect(chat[0].extra.display_text).toBeUndefined();
    });
});
