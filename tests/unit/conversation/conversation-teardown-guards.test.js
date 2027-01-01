/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { describe, expect, jest, test } from '@jest/globals';
import { createConversationHarness } from '../../support/util/conversation-browser-harness.js';

const harness = createConversationHarness();
const { pub, mockEnv, makeConversation, makeChatRecords, flushMicrotasks, flushMacrotask } = harness;
const appendConversationMessage = jest.fn(async () => ({ id: 'img-1' }));
const selectRowDestroy = jest.fn();
const createSelectRow = jest.fn(({ select }) => {
    const row = document.createElement('div');
    row.append(select);
    return { row, destroy: selectRowDestroy };
});
const openDialog = jest.fn((options) => {
    if (mockEnv.activeDialogThrow) {
        throw new Error('dialog open failed');
    }
    const surface = document.createElement('div');
    const body = document.createElement('div');
    if (options?.content) {
        body.append(options.content);
    }
    const closed = new Promise((resolve) => {
        mockEnv.lastDialogResolveClosed = resolve;
    });
    return {
        surface,
        body,
        isOpen: true,
        setTitle: jest.fn(),
        setSubtitle: jest.fn(),
        close: jest.fn(),
        forceClose: jest.fn(),
        closed,
        push: jest.fn((pushOptions) => {
            let resolvePageClosed;
            const pageClosed = new Promise((resolve) => {
                resolvePageClosed = resolve;
            });
            const pageBody = document.createElement('div');
            if (pushOptions?.content) {
                pageBody.append(pushOptions.content);
            }
            const handle = {
                page: document.createElement('div'),
                body: pageBody,
                header: document.createElement('div'),
                headerStart: document.createElement('div'),
                headerEnd: document.createElement('div'),
                titleNode: document.createElement('div'),
                closeButton: document.createElement('button'),
                search: null,
                canClose: pushOptions?.canClose,
                closed: pageClosed,
                close: jest.fn(() => resolvePageClosed({ response: 'close' })),
                forceClose: jest.fn(),
                setResponseEnabled: jest.fn(),
                setTitle: jest.fn(),
                resolveClose: payload => resolvePageClosed(payload),
            };
            mockEnv.dialogHandles.push(handle);
            return handle;
        }),
    };
});

await harness.mockHost();
await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
    debounce: fn => fn,
    flashHighlight: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/world-info.js'), () => ({
    world_names: [],
}));
await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
const { openPopover } = await harness.mockMenu();
await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
    confirmMessageDeletion: jest.fn(async () => false),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-connection-notices.js'), () => ({
    notifyNotConnected: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({
    createIconButton: jest.fn(() => document.createElement('button')),
    openDialog,
    openAlert: jest.fn(async () => 'cancel'),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-editor/select-row.js'), () => ({
    createSelectRow,
}));
await harness.mockBrowserData();
const { generateConversationImage, generateConversationRaw } = await harness.mockGeneration();
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/reply-finalizer-browser.js'), () => ({
    acknowledgeGenerations: jest.fn(),
    finalizePendingReplies: jest.fn(async () => []),
    installReplyFinalizer: jest.fn(),
    wasReplyLanded: () => false,
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/details/styles.js'), () => ({
    ensureDetailsStyles: jest.fn(async () => undefined),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/character-picker-options.js'), () => ({
    getCharacterPickerOptions: () => ({ items: [] }),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/details/bulk-actions.js'), () => ({
    deleteChats: jest.fn(async () => true),
    downloadAttachmentsArchive: jest.fn(async () => true),
    exportChatsArchive: jest.fn(async () => true),
    removeAttachmentsFromChat: jest.fn(async () => true),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/details/actions.js'), () => ({
    addMembersTo: jest.fn(async () => ({ switched: false })),
    identityOf: view => ({ avatar: view.characters[0], groupId: view.kind === 'group' ? view.id : '' }),
    openCharacterEditor: jest.fn(async () => undefined),
    openConversation: jest.fn(async () => true),
    openDirectConversationWith: jest.fn(async () => true),
    showMessageInTimeline: jest.fn(async () => undefined),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/pickers.js'), () => ({
    editUserPersonaStatus: jest.fn(),
    hideConversationPickers: jest.fn(),
    toggleStartDirectConversationPicker: jest.fn(),
    toggleConversationGroupPicker: jest.fn(),
    toggleUserStatusPicker: jest.fn(),
    updateUserFooter: jest.fn(() => {
        if (mockEnv.failUserFooter) {
            throw new Error('footer update failed');
        }
    }),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-list-controls.js'), () => ({
    bindConversationListControls: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-folders-browser.js'), () => ({
    conversationFolders: { load: jest.fn(), subscribe: jest.fn() },
    installConversationFoldersHooks: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/selection.js'), () => ({
    enterConversationSelection: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/world-info.js'), () => ({
    getConversationWorldInfo: jest.fn(async () => ({})),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/dialogs.js'), () => ({
    confirmConversationAction: jest.fn(async () => false),
    promptConversationText: jest.fn(async () => null),
}));

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const { sendAutomaticMessage } = await import(pub('scripts/sillybunny-conversation/auto-engine.js'));
const { processSendQueue } = await import(pub('scripts/sillybunny-conversation/send-queue.js'));
const {
    buildConversationSystemPrompt,
} = await import(pub('scripts/sillybunny-conversation/prompt.js'));
const { scheduleConversationMemorySummary } = await import(pub('scripts/sillybunny-conversation/memory-summary.js'));
const { showLostReplyNotice } = await import(pub('scripts/sillybunny-conversation/reply-events-browser.js'));
const { bindReactionChips } = await import(pub('scripts/sillybunny-conversation/reactions-ui.js'));
const detailsWindow = await import(pub('scripts/sillybunny-conversation/details/window.js'));
const { buildPreferences } = await import(pub('scripts/sillybunny-conversation/details/pages/preferences.js'));
const state = await import(pub('scripts/sillybunny-conversation/state.js'));
const { conversationState, memorySummaryTimers, sendQueue } = state;
const seedData = harness.bind(createConversationData, state);

describe('secondary leaks and missing guards', () => {
    test('auto-engine re-validates target after awaiting generateConversationImage before attaching spontaneous selfie', async () => {
        const { data } = await seedData([makeConversation()]);
        await data.loadChat({ conversationId: 'conv_direct_alice', chatId: 'main' });

        let resolveImage;
        generateConversationImage.mockImplementationOnce(() => new Promise((resolve) => {
            resolveImage = resolve;
        }));

        const sending = sendAutomaticMessage({
            origin: 'auto',
            anchorAvatar: 'alice.png',
            speaker: { avatar: 'alice.png', name: 'Alice' },
            chatId: 'main',
            directive: 'say hi',
            token: 'tok-spontaneous',
            settings: { image_gen_enabled: true, spontaneous_selfies: true },
            spontaneousImage: true,
        });

        await flushMicrotasks();
        expect(generateConversationImage).toHaveBeenCalledTimes(1);

        await data.deleteConversation('conv_direct_alice');
        resolveImage('/user/images/selfie.png');

        await expect(sending).resolves.toBe('posted');
        expect(appendConversationMessage).not.toHaveBeenCalled();
    });

    test('details/window guards indexOf !== -1 before splicing pages so a late close cannot evict a live page', async () => {
        await seedData([makeConversation()]);
        await detailsWindow.openConversationDetails('conv_direct_alice', { page: 'media' });
        expect(mockEnv.dialogHandles).toHaveLength(1);
        const staleHandle = mockEnv.dialogHandles[0];
        const dialogBody = openDialog.mock.results.at(-1).value.body;

        mockEnv.lastDialogResolveClosed();
        await flushMicrotasks();
        const clickNavButton = (label) => {
            const button = [...dialogBody.querySelectorAll('button')].find(node => node.textContent?.includes(label));
            expect(button).toBeDefined();
            button.click();
        };
        clickNavButton('Chats');
        expect(mockEnv.dialogHandles).toHaveLength(2);
        const liveChatsHandle = mockEnv.dialogHandles[1];

        // Enter selection mode so pushing the next page proves liveChatsHandle stayed in current.pages via leaveSelection.
        liveChatsHandle.headerEnd.querySelector('button').click();
        expect(liveChatsHandle.canClose('escape')).toBe(false);

        staleHandle.resolveClose({ response: 'close' });
        await flushMicrotasks();

        clickNavButton('Files');
        expect(mockEnv.dialogHandles).toHaveLength(3);
        expect(liveChatsHandle.canClose('escape')).toBe(true);
    });

    test('details/pages/preferences disposes createSelectRow handle on unmount and catches refreshUserFooter failures', async () => {
        await seedData([makeConversation()]);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const spec = buildPreferences({ nav: { push: jest.fn() } });

        expect(typeof spec.dispose).toBe('function');
        spec.dispose();
        expect(selectRowDestroy).toHaveBeenCalledTimes(1);

        mockEnv.failUserFooter = true;
        const statusEntry = spec.content.querySelector('[data-sb-editor-field="persona-status-message"] input');
        statusEntry.value = 'busy';
        statusEntry.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMacrotask();
        await flushMicrotasks();
        expect(warn).toHaveBeenCalled();
    });

    test('prompt replaces all {{char}} and {{user}} occurrences in authors_note and clears pending memory summary timers on removal and teardown', async () => {
        const { data } = await seedData([makeConversation()]);
        jest.useFakeTimers();

        const systemPrompt = buildConversationSystemPrompt({
            authors_note: '{{char}} teases {{user}} while {{char}} texts {{user}} again.',
        }, 'alice.png');
        expect(systemPrompt).toContain('Alice teases Devon while Alice texts Devon again.');
        expect(systemPrompt).not.toContain('{{char}}');
        expect(systemPrompt).not.toContain('{{user}}');

        scheduleConversationMemorySummary('alice.png', { chatId: 'main' });
        expect(memorySummaryTimers.size).toBe(1);
        await data.deleteConversation('conv_direct_alice');
        expect(memorySummaryTimers.size).toBe(0);

        await seedData([makeConversation()]);
        scheduleConversationMemorySummary('alice.png', { chatId: 'main' });
        expect(memorySummaryTimers.size).toBe(1);
        window.dispatchEvent(new Event('pagehide'));
        expect(memorySummaryTimers.size).toBe(0);
        jest.advanceTimersByTime(5000);
        expect(generateConversationRaw).not.toHaveBeenCalled();
    });

    test('send-queue tracks and clears its retry timer on teardown so it does not outlive pagehide', async () => {
        jest.useFakeTimers();
        sendQueue.push({ avatar: 'alice.png', chatId: 'main', coalesced: true });
        const processItem = jest.fn(async () => 'retry');
        const waitForRoleplay = jest.fn(async () => false);

        const firstRun = processSendQueue({ processItem, waitForRoleplay });
        await jest.advanceTimersByTimeAsync(0);
        await firstRun;
        expect(jest.getTimerCount()).toBe(1);

        window.dispatchEvent(new Event('pagehide'));
        expect(jest.getTimerCount()).toBe(0);

        const secondRun = processSendQueue({ processItem, waitForRoleplay });
        await jest.advanceTimersByTimeAsync(0);
        await secondRun;
        expect(jest.getTimerCount()).toBe(1);
        window.dispatchEvent(new Event('pagehide'));
        expect(jest.getTimerCount()).toBe(0);
    });

    test('reply-events-browser avoids javascript:void(0) while preserving Regenerate link behavior', () => {
        const regenerate = jest.fn();
        showLostReplyNotice({ item: {}, regenerate });

        const [content] = globalThis.toastr.warning.mock.calls[0];
        const link = content.querySelector('a');
        expect(link).not.toBeNull();
        expect(link.getAttribute('href')).toBe('#');
        expect(link.getAttribute('href')).not.toMatch(/javascript:/i);

        const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(clickEvent);
        expect(clickEvent.defaultPrevented).toBe(true);
        expect(globalThis.toastr.clear).toHaveBeenCalledWith({ id: 'toast-1' }, { force: true });
        expect(regenerate).toHaveBeenCalledTimes(1);
    });

    test('reactions-ui bindReactionChips is idempotent and teardown unbinds listeners cleanly', async () => {
        const { data } = await seedData([makeConversation()], async (path) => {
            if (path === '/chat/get') {
                return {
                    status: 200,
                    json: {
                        chat: makeChatRecords([{
                            id: 'm1',
                            role: 'character',
                            name: 'Alice',
                            mes: 'hi',
                            extra: { conversation_reactions: [{ emoji: '🔥', by: 'user', at: 1 }] },
                        }]),
                    },
                };
            }
            return undefined;
        });
        await data.loadChat({ conversationId: 'conv_direct_alice', chatId: 'main' });
        conversationState.conversationWorkspaceOpen = true;
        conversationState.conversationSelectedAvatar = 'alice.png';

        const unbind1 = bindReactionChips();
        const unbind2 = bindReactionChips();
        expect(unbind2).toBe(unbind1);

        const chip = document.createElement('button');
        chip.className = 'sb-conversation-message-reaction-chip';
        chip.dataset.messageId = 'm1';
        chip.dataset.reaction = '🔥';
        document.body.append(chip);

        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(openPopover).toHaveBeenCalledTimes(1);

        unbind1();
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(openPopover).toHaveBeenCalledTimes(1);
    });
});
