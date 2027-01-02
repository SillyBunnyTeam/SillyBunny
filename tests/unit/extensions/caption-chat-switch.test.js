/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createDeferred, loadUpstreamExtension } from '../../support/util/upstream-extension-harness.js';

const CHARACTERS = [{ avatar: 'first.png' }, { avatar: 'second.png' }];
const PICTURE = { url: '/user/images/picture.png', type: 'image' };

let context;
let review;
let reviewOpened;

async function loadCaption() {
    review = createDeferred();
    reviewOpened = createDeferred();
    return loadUpstreamExtension('caption', {
        settings: { caption: { source: 'local', template: 'A picture of {{caption}}', refine_mode: true } },
        context,
        script: {
            appendMediaToMessage: jest.fn(),
            chat_metadata: {},
            saveChatConditional: jest.fn(),
            substituteParams: (text, options) => text.replace('{{caption}}', options?.dynamicMacros?.caption),
            updateMessageTokenAccounting: jest.fn(),
        },
        extensions: { getApiUrl: jest.fn(), doExtrasFetch: jest.fn() },
        modules: {
            'scripts/RossAscends-mods.js': { getMessageTimeStamp: () => 'now' },
            'scripts/constants.js': { debounce_timeout: {}, MEDIA_DISPLAY: {}, MEDIA_SOURCE: { UPLOAD: 'upload' }, MEDIA_TYPE: { IMAGE: 'image', VIDEO: 'video', AUDIO: 'audio', getFromMime: () => 'image' }, SCROLL_BEHAVIOR: {} },
            'scripts/extensions/shared.js': { getMultimodalCaption: jest.fn() },
            'scripts/openai.js': { oai_settings: {}, POLLINATIONS_ENDPOINT: {} },
            'scripts/popup.js': { callGenericPopup: jest.fn(), Popup: { show: { input: () => { reviewOpened.resolve(); return review.promise; } } }, POPUP_TYPE: {} },
            'scripts/secrets.js': { SECRET_KEYS: {}, secret_state: {} },
            'scripts/textgen-settings.js': { textgen_types: {}, textgenerationwebui_settings: {} },
            'scripts/utils.js': {
                ensureImageFormatSupported: async file => file,
                getBase64Async: async () => 'data:image/png;base64,AAAA',
                getFileExtension: () => 'png',
                isTrueBoolean: value => value === 'true',
                saveBase64AsFile: async () => PICTURE.url,
            },
        },
    });
}

function openSecondChat() {
    Object.assign(context, { characterId: 1, chatId: 'second chat', chat: [{ mes: 'Other.', extra: {} }] });
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    context = { characters: CHARACTERS, characterId: 0, groupId: null, chatId: 'first chat', chat: [{ mes: '', extra: { media: [{ ...PICTURE }] } }], addOneMessage: jest.fn(), saveChat: jest.fn(async () => {}), scrollOnMediaLoad: jest.fn() };
    global.fetch = jest.fn(async url => (url === '/api/extra/caption' ? { ok: true, json: async () => ({ caption: 'a rabbit' }) } : { blob: async () => new Blob(['picture'], { type: 'image/png' }) }));
});

describe('a message whose pictures are captioned on their own', () => {
    test('asks for no more captions after its chat was closed, and says so once', async () => {
        const upload = { ...PICTURE, source: 'upload' };
        context.chat = [{ mes: 'Look.', extra: { media: [{ ...upload }, { ...upload }, { ...upload }] } }];
        const { events, settings, toastr } = await loadCaption();
        settings.caption.auto_mode = true;

        const sent = events.emit('MESSAGE_SENT', 0);
        await reviewOpened.promise;
        openSecondChat();
        review.resolve('A picture of a rabbit');
        await sent;

        expect(global.fetch.mock.calls.filter(([url]) => url === '/api/extra/caption')).toHaveLength(1);
        expect(toastr.error).toHaveBeenCalledTimes(1);
        expect(toastr.error).toHaveBeenCalledWith('A different chat was loaded', 'Failed to caption');
    });
});

describe('a picture that is captioned on its own while its message goes', () => {
    const upload = { ...PICTURE, source: 'upload' };

    test.each([
        ['the message was deleted from the same chat', () => context.chat.pop()],
        ['the same chat was loaded again', () => { context.chat = context.chat.map(message => ({ ...message })); }],
        ['the chat was closed and none is open', () => Object.assign(context, { characterId: undefined, chatId: undefined, chat: [] })],
    ])('does not speak of another chat when %s', async (_name, change) => {
        context.chat = [{ mes: 'Look.', extra: { media: [{ ...upload }] } }];
        const { events, settings, toastr } = await loadCaption();
        settings.caption.auto_mode = true;

        const sent = events.emit('MESSAGE_SENT', 0);
        await reviewOpened.promise;
        change();
        review.resolve('A picture of a rabbit');
        await sent;

        expect(toastr.error.mock.calls).toEqual([['The chat changed in the meantime', 'Failed to caption']]);
    });

    test('speaks of another chat when it was opened during a caption that failed', async () => {
        context.chat = [{ mes: 'Look.', extra: { media: [{ ...upload }, { ...upload }] } }];
        const { events, settings, toastr } = await loadCaption();
        settings.caption.auto_mode = true;
        const answer = global.fetch.getMockImplementation();
        let captions = 0;
        global.fetch.mockImplementation(async (url, ...rest) => {
            if (url !== '/api/extra/caption' || ++captions > 1) return answer(url, ...rest);
            openSecondChat();
            return { ok: false };
        });

        await events.emit('MESSAGE_SENT', 0);

        expect(toastr.error.mock.calls.at(-1)).toEqual(['A different chat was loaded', 'Failed to caption']);
    });
});

describe('a caption that the user reviews while another chat opens', () => {
    test('is not posted into that chat', async () => {
        const { commands, toastr } = await loadCaption();

        const command = commands.get('caption')({ mesId: 0 }, '');
        await reviewOpened.promise;
        openSecondChat();
        review.resolve('A picture of a rabbit');
        await command;

        expect(context.chat).toEqual([{ mes: 'Other.', extra: {} }]);
        expect(context.saveChat).not.toHaveBeenCalled();
        expect(toastr.error).toHaveBeenCalledWith('A different chat was loaded', 'Failed to caption');
    });

    test('is posted when its chat is still open', async () => {
        const { commands, toastr } = await loadCaption();

        const command = commands.get('caption')({ mesId: 0 }, '');
        review.resolve('A picture of a rabbit');

        await expect(command).resolves.toBe('a rabbit');
        expect(context.chat.map(message => message.mes)).toEqual(['', 'A picture of a rabbit']);
        expect(toastr.error).not.toHaveBeenCalled();
    });
});
