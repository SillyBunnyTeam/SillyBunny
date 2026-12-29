/** @jest-environment jsdom */
/* global globalThis, toastr */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

let onlineStatus = 'Connected';
let currentAvatar = 'Nova.png';
let currentGroupId = null;
let currentPersonaId = 'persona.png';
let composerHeld = false;
let conversationRecord = { id: 'conv_1', activeChatId: 'main' };

const conversationState = { conversationUploadActive: false };
const sendQueue = [];

const ensureDirectConversation = jest.fn();
const ensureConversationChatLoaded = jest.fn();
const appendConversationChatMessage = jest.fn();
const updateLastUserActivity = jest.fn();
const scheduleInterfaceRefresh = jest.fn();
const handleConversationSlashAction = jest.fn();
const processSendQueue = jest.fn();
const queueForcedConversationReply = jest.fn();
const populateFileAttachment = jest.fn();
const appendFileContent = jest.fn();

await jest.unstable_mockModule('../../../public/script.js', () => ({
    get is_send_press() {
        return false;
    },
    get online_status() {
        return onlineStatus;
    },
}));
await jest.unstable_mockModule('../../../public/scripts/constants.js', () => ({
    MEDIA_DISPLAY: { LIST: 'list' },
}));
await jest.unstable_mockModule('../../../public/scripts/chats.js', () => ({
    populateFileAttachment,
    appendFileContent,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getCharacterForAvatar: () => ({ name: 'Nova' }),
    getConversationName: () => 'The Crew',
    ensureDirectConversation,
    getConversationGroupIdForAvatar: () => currentGroupId,
    getConversationPersonaId: () => currentPersonaId,
    getConversationKey: (avatar, groupId, { personaId } = {}) => `${personaId}:${groupId || ''}:${avatar}`,
    getConversationRecord: () => conversationRecord,
    getCurrentCharAvatar: () => currentAvatar,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/personas.js', () => ({
    getConversationPersonaName: () => 'You',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/prompt.js', () => ({
    formatConversationFileSize: bytes => `${bytes} B`,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/shared-helpers.js', () => ({
    formatPromptText: text => String(text || '').trim(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({
    scheduleInterfaceRefresh,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-utils.js', () => ({
    escapeHtmlText: text => String(text || ''),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/screen-target.js', () => ({
    isComposerHeld: () => composerHeld,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
    getSettings: () => ({}),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({
    conversationState,
    sendQueue,
}));
// The composer keeps the reply target in its state with the address of its chat. A message stores it without the address.
function replyReference(target) {
    const reference = { ...target };
    for (const key of ['avatar', 'chatId', 'groupId', 'personaId']) {
        delete reference[key];
    }
    return reference;
}
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/timeline-render.js', () => ({
    clearConversationReplyTarget: () => {
        conversationState.conversationReplyTarget = null;
    },
    getConversationReplyReference: () => {
        const target = conversationState.conversationReplyTarget;
        return target ? replyReference(target) : null;
    },
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-store.js', () => ({
    appendConversationChatMessage,
    ensureConversationChatLoaded,
    getConversationAttachmentSummary: message => (message?.extra?.files?.[0]?.name ? `Attached file: ${message.extra.files[0].name}` : ''),
    getConversationFileAttachments: message => (Array.isArray(message?.extra?.files) ? message.extra.files.filter(item => item?.url) : []),
    getConversationMediaAttachments: message => (Array.isArray(message?.extra?.media) ? message.extra.media.filter(item => item?.url) : []),
    getConversationMessages: () => [],
    updateLastUserActivity,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/timeline-slash-commands.js', () => ({
    handleConversationSlashAction,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/typing.js', () => ({
    splitChatroomMessages: text => [text],
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-connection-notices.js', () => ({
    notifyNotConnected: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/send-queue.js', () => ({
    processSendQueue,
    queueForcedConversationReply,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/send-queue-utils.js', () => ({
    createConversationMessageRevisionEntries: messages => messages.map(item => item.id),
    createConversationQueueItem: item => item,
    createConversationQueueReplyTarget: () => null,
}));

const { CHROME_IDS } = await import('../../../public/scripts/sillybunny-conversation/constants.js');
const {
    buildConversationAttachmentPromptContext,
    populateConversationUserAttachments,
    submitConversationInput,
} = await import('../../../public/scripts/sillybunny-conversation/attachments.js');

let input;
let sendButton;
let fileInput;

function attachFiles(files) {
    Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: files,
    });
}

// A file input that forgets its files when the page clears it, as a real one does.
function holdFiles(files) {
    let held = files;
    Object.defineProperty(fileInput, 'files', {
        configurable: true,
        get: () => held,
    });
    Object.defineProperty(fileInput, 'value', {
        configurable: true,
        get: () => '',
        set: () => {
            held = [];
        },
    });
}

beforeEach(() => {
    document.body.innerHTML = `
        <textarea id="${CHROME_IDS.input}"></textarea>
        <button id="${CHROME_IDS.send}" type="button">Send</button>
        <input id="${CHROME_IDS.fileInput}" type="file" />
        <div id="${CHROME_IDS.attachmentPreview}"></div>
    `;
    input = document.getElementById(CHROME_IDS.input);
    sendButton = document.getElementById(CHROME_IDS.send);
    fileInput = document.getElementById(CHROME_IDS.fileInput);

    onlineStatus = 'Connected';
    currentAvatar = 'Nova.png';
    currentGroupId = null;
    currentPersonaId = 'persona.png';
    composerHeld = false;
    conversationRecord = { id: 'conv_1', activeChatId: 'main' };
    conversationState.conversationUploadActive = false;
    conversationState.conversationReplyTarget = null;
    sendQueue.length = 0;

    jest.clearAllMocks();
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    ensureDirectConversation.mockResolvedValue({ id: 'conv_1', activeChatId: 'main' });
    ensureConversationChatLoaded.mockResolvedValue({ conversationId: 'conv_1', chatId: 'main' });
    appendConversationChatMessage.mockImplementation((_avatar, message) => ({ id: 'msg-1', ...message }));
    handleConversationSlashAction.mockResolvedValue(false);
});

describe('submitConversationInput concurrency and draft safety', () => {
    test('guards the entire async submission flow before ensureDirectConversation and ensureConversationChatLoaded', async () => {
        conversationRecord = null;
        let releaseCreate;
        ensureDirectConversation.mockReturnValueOnce(new Promise((resolve) => {
            releaseCreate = resolve;
        }));
        input.value = 'Hello Nova';

        const first = submitConversationInput();
        expect(conversationState.conversationUploadActive).toBe(true);
        expect(sendButton.disabled).toBe(true);

        // A second submit while conversation creation is awaiting is ignored.
        await submitConversationInput();
        expect(ensureDirectConversation).toHaveBeenCalledTimes(1);

        releaseCreate({ id: 'conv_new', activeChatId: 'main' });
        await first;

        expect(conversationState.conversationUploadActive).toBe(false);
        expect(appendConversationChatMessage).toHaveBeenCalledTimes(1);
        expect(input.value).toBe('');
    });

    test('resets conversationUploadActive on early returns, load failure, forced reply, and slash commands', async () => {
        // Load failure.
        ensureConversationChatLoaded.mockResolvedValueOnce(null);
        input.value = 'Hello';
        await submitConversationInput();
        expect(conversationState.conversationUploadActive).toBe(false);

        // Empty-input forced reply.
        input.value = '';
        await submitConversationInput();
        expect(queueForcedConversationReply).toHaveBeenCalledTimes(1);
        expect(conversationState.conversationUploadActive).toBe(false);

        // Handled slash command.
        handleConversationSlashAction.mockResolvedValueOnce(true);
        input.value = '/remind 10m tea';
        await submitConversationInput();
        expect(conversationState.conversationUploadActive).toBe(false);
        expect(input.value).toBe('');
    });

    test('does not wipe another conversation draft when the user switches conversations mid-await', async () => {
        let releaseLoad;
        ensureConversationChatLoaded.mockReturnValueOnce(new Promise((resolve) => {
            releaseLoad = resolve;
        }));
        input.value = 'Message for Nova';

        const pending = submitConversationInput();
        // Switch active conversation while chat loading is awaiting.
        currentAvatar = 'Orion.png';
        input.value = 'Draft for Orion';
        releaseLoad({ conversationId: 'conv_1', chatId: 'main' });
        await pending;

        expect(appendConversationChatMessage).toHaveBeenCalledWith('Nova.png', expect.objectContaining({ mes: 'Message for Nova' }), expect.any(Object));
        expect(input.value).toBe('Draft for Orion');
    });

    test('does not wipe another conversation draft when switching during a handled slash command', async () => {
        let releaseSlash;
        handleConversationSlashAction.mockReturnValueOnce(new Promise((resolve) => {
            releaseSlash = resolve;
        }));
        input.value = '/remind 15m check';

        const pending = submitConversationInput();
        currentPersonaId = 'other-persona.png';
        input.value = 'Draft on other persona';
        releaseSlash(true);
        await pending;

        expect(input.value).toBe('Draft on other persona');
    });

    test('loads populateFileAttachment and appendFileContent from ../chats.js', async () => {
        const note = { name: 'notes.txt', type: 'text/plain', size: 12 };
        attachFiles([note]);
        populateFileAttachment.mockImplementationOnce(async (messageInput) => {
            messageInput.extra.files = [{ url: '/user/files/notes.txt', name: 'notes.txt' }];
            messageInput.extra.media = [{ url: '/img.png' }];
        });
        appendFileContent.mockResolvedValueOnce('Contents of notes.txt');

        const messageInput = { role: 'user', name: 'You', mes: '', extra: {} };
        await populateConversationUserAttachments(messageInput);
        expect(populateFileAttachment).toHaveBeenCalledWith(messageInput, CHROME_IDS.fileInput);
        expect(messageInput.extra.media_display).toBe('list');
        expect(messageInput.extra.inline_image).toBe(true);

        const promptContext = await buildConversationAttachmentPromptContext(messageInput, '');
        expect(appendFileContent).toHaveBeenCalledTimes(1);
        expect(promptContext).toContain('Attached file: notes.txt');
        expect(promptContext).toContain('Attached file text: Contents of notes.txt');
    });

    describe('a message that could not be sent', () => {
        const NOT_SENT = 'error | Message to Nova could not be sent | Your message remains saved';
        const fail = () => Promise.reject(new Error('Failed to fetch'));

        beforeEach(() => {
            globalThis.toastr = createToastrRecorder();
            jest.spyOn(console, 'error').mockImplementation(() => {});
        });

        test.each([
            ['the conversation could not be made', () => { conversationRecord = null; ensureDirectConversation.mockImplementationOnce(fail); }],
            ['the chat did not load', () => ensureConversationChatLoaded.mockImplementationOnce(fail)],
            ['the chat is gone', () => ensureConversationChatLoaded.mockResolvedValueOnce(null)],
            ['the chat did not take it', () => appendConversationChatMessage.mockReturnValueOnce(null)],
        ])('raises one notification when %s, and the next message that is sent withdraws it', async (name, breakOnce) => {
            for (let attempt = 0; attempt < 2; attempt++) {
                breakOnce();
                input.value = 'Hello Nova';
                await submitConversationInput();
                expect(input.value).toBe('Hello Nova');
                expect(globalThis.toastr.lines()).toEqual([NOT_SENT]);
            }

            await submitConversationInput();
            expect(input.value).toBe('');
            expect(globalThis.toastr.live).toEqual([]);
        });

        test('says nothing of a message when the user asked only for a reply', async () => {
            ensureConversationChatLoaded.mockImplementationOnce(fail);
            await submitConversationInput();
            expect(globalThis.toastr.live).toEqual([]);
        });

        test('names the group', async () => {
            currentGroupId = 'conv_group';
            ensureConversationChatLoaded.mockResolvedValueOnce(null);
            input.value = 'Hello all';
            await submitConversationInput();
            expect(globalThis.toastr.live[0].title).toBe('Message to The Crew could not be sent');
        });
    });

    describe('a message that the chat does not take', () => {
        // The conversation can be gone from the cache by the time that the message is written, which the store answers with null.
        function expectDraftKept() {
            expect(sendQueue).toHaveLength(0);
            expect(processSendQueue).not.toHaveBeenCalled();
            expect(updateLastUserActivity).not.toHaveBeenCalled();
            expect(toastr.error).toHaveBeenCalledTimes(1);
            expect(conversationState.conversationUploadActive).toBe(false);
        }

        test('keeps the text in the box and tells the user, and queues no reply', async () => {
            appendConversationChatMessage.mockReturnValueOnce(null);
            input.value = 'Hello Nova';

            await submitConversationInput();

            expect(appendConversationChatMessage).toHaveBeenCalledTimes(1);
            expect(input.value).toBe('Hello Nova');
            expectDraftKept();
        });

        test('keeps the text and the files when the message with its files is not taken', async () => {
            holdFiles([{ name: 'notes.txt', type: 'text/plain', size: 12 }]);
            populateFileAttachment.mockImplementationOnce(async (messageInput) => {
                messageInput.extra.files = [{ url: '/user/files/notes.txt', name: 'notes.txt' }];
            });
            appendConversationChatMessage.mockReturnValueOnce(null);
            input.value = 'Hello with a file';

            await submitConversationInput();

            expect(input.value).toBe('Hello with a file');
            expect(fileInput.files).toHaveLength(1);
            expectDraftKept();
        });

        describe('that replies to a message', () => {
            const REFERENCE = { messageId: 'nova-1', name: 'Nova', role: 'character', text: 'How was the trip?', attachmentSummary: '', createdAt: 1 };

            beforeEach(() => {
                conversationState.conversationReplyTarget = { ...REFERENCE, avatar: 'Nova.png', chatId: 'main', groupId: '', personaId: 'persona.png' };
            });

            test('keeps the reply, so that the message sent again is still a reply, and a message that is taken ends the reply', async () => {
                appendConversationChatMessage.mockReturnValueOnce(null);
                input.value = 'It was fine';

                await submitConversationInput();
                await submitConversationInput();

                expect(appendConversationChatMessage).toHaveBeenCalledTimes(2);
                expect(appendConversationChatMessage.mock.calls[1][1].extra.conversation_reply_to).toEqual(REFERENCE);
                expect(conversationState.conversationReplyTarget).toBeNull();
            });

            test('keeps the reply when the message with its files is not taken', async () => {
                holdFiles([{ name: 'notes.txt', type: 'text/plain', size: 12 }]);
                populateFileAttachment.mockImplementationOnce(async (messageInput) => {
                    messageInput.extra.files = [{ url: '/user/files/notes.txt', name: 'notes.txt' }];
                });
                appendConversationChatMessage.mockReturnValueOnce(null);
                input.value = 'The notes of the trip';

                await submitConversationInput();

                expect(appendConversationChatMessage.mock.calls[0][1].extra.conversation_reply_to).toEqual(REFERENCE);
                expect(conversationState.conversationReplyTarget).toMatchObject(REFERENCE);
            });
        });
    });

    describe('an attachment that does not upload', () => {
        const notes = { name: 'notes.txt', type: 'text/plain', size: 12 };
        const photo = { name: 'photo.png', type: 'image/png', size: 34 };

        beforeEach(() => {
            input.value = 'Draft with an attachment';
        });

        function expectNothingSent() {
            expect(appendConversationChatMessage).not.toHaveBeenCalled();
            expect(sendQueue).toHaveLength(0);
            expect(processSendQueue).not.toHaveBeenCalled();
            expect(input.value).toBe('Draft with an attachment');
            expect(conversationState.conversationUploadActive).toBe(false);
        }

        test('keeps the draft and the file and sends nothing when the upload fails', async () => {
            holdFiles([notes]);
            // populateFileAttachment() reports its own failures with a toast and resolves, leaving the message without the file.
            populateFileAttachment.mockResolvedValueOnce(undefined);

            await submitConversationInput();

            expectNothingSent();
            expect(fileInput.files).toHaveLength(1);
        });

        test('sends nothing when only some of the files upload', async () => {
            holdFiles([notes, photo]);
            populateFileAttachment.mockImplementationOnce(async (messageInput) => {
                messageInput.extra.media = [{ url: '/user/images/photo.png' }];
            });

            await submitConversationInput();

            expectNothingSent();
            expect(fileInput.files).toHaveLength(2);
        });

        test('sends the message and clears the box when every file uploads', async () => {
            holdFiles([notes]);
            populateFileAttachment.mockImplementationOnce(async (messageInput) => {
                messageInput.extra.files = [{ url: '/user/files/notes.txt', name: 'notes.txt' }];
            });

            await submitConversationInput();

            expect(appendConversationChatMessage).toHaveBeenCalledTimes(1);
            expect(sendQueue).toHaveLength(1);
            expect(input.value).toBe('');
            expect(fileInput.files).toHaveLength(0);
        });
    });
});
