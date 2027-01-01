/** @jest-environment jsdom */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { describe, expect, jest, test } from '@jest/globals';
import { createConversationHarness } from '../../support/util/conversation-browser-harness.js';

const harness = createConversationHarness();
const { pub, mockEnv, makeConversation, flushMicrotasks, setMatchMedia, setMaxTouchPoints, setUserActivation } = harness;
const loadStylesheetAsync = jest.fn(async () => undefined);
const whenStyled = jest.fn(async () => true);

await harness.mockHost();
await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
    debounce: fn => fn,
    flashHighlight: jest.fn(),
}));
await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({
    loadStylesheetAsync,
}));
await harness.mockMenu();
await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
    confirmMessageDeletion: jest.fn(async () => false),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-connection-notices.js'), () => ({
    notifyNotConnected: jest.fn(),
}));
await harness.mockBrowserData();
await harness.mockGeneration();
await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/emoji/emoji-style-ready.js'), () => ({
    whenStyled,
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
const lazyParts = await import(pub('scripts/sillybunny-conversation/lazy-parts.js'));
const chrome = await import(pub('scripts/sillybunny-conversation/chrome.js'));
const { toggleConversationSearchBar } = await import(pub('scripts/sillybunny-conversation/timeline-render.js'));
const { processSendQueue } = await import(pub('scripts/sillybunny-conversation/send-queue.js'));
const { openEmojiChooser } = await import(pub('scripts/sillybunny-conversation/emoji/emoji-chooser.js'));
const { createChooserView } = await import(pub('scripts/sillybunny-conversation/emoji/emoji-chooser-view.js'));
const state = await import(pub('scripts/sillybunny-conversation/state.js'));
const { conversationState, sendQueue } = state;
const seedData = harness.bind(createConversationData, state);

describe('touch focus policy and send-queue focus preservation', () => {
    test('chrome close-list, chrome disableConversationModeForCurrentCharacter, and lazy-parts respect touch-focus policy', async () => {
        const composer = document.createElement('textarea');
        composer.id = 'sb_conversation_input';
        const roleplayInput = document.createElement('textarea');
        roleplayInput.id = 'send_textarea';
        document.body.append(composer, roleplayInput);

        setMatchMedia(q => q === '(pointer: coarse)');
        await chrome.runConversationAction('close-list');
        expect(document.activeElement).not.toBe(composer);

        chrome.disableConversationModeForCurrentCharacter({ focusRoleplay: true });
        expect(document.activeElement).not.toBe(roleplayInput);

        lazyParts.disableConversationModeForCurrentCharacter({ focusRoleplay: true });
        expect(document.activeElement).not.toBe(roleplayInput);

        setMatchMedia(() => false);
        await chrome.runConversationAction('close-list');
        expect(document.activeElement).toBe(composer);

        chrome.disableConversationModeForCurrentCharacter({ focusRoleplay: true });
        expect(document.activeElement).toBe(roleplayInput);

        composer.focus();
        lazyParts.disableConversationModeForCurrentCharacter({ focusRoleplay: true });
        expect(document.activeElement).toBe(roleplayInput);
    });

    test('timeline-render toggleConversationSearchBar uses focusForTyping so touch devices only focus inside user activation', () => {
        const tools = document.createElement('div');
        tools.id = 'sb_conversation_tools';
        const search = document.createElement('input');
        search.id = 'sb_conversation_search';
        search.type = 'search';
        tools.append(search);
        document.body.append(tools);

        setMatchMedia(q => q === '(pointer: coarse)');
        setUserActivation(false);
        toggleConversationSearchBar(true);
        expect(document.activeElement).not.toBe(search);

        setUserActivation(true);
        toggleConversationSearchBar(true);
        expect(document.activeElement).toBe(search);
    });

    test('emoji-chooser uses isCoarseTouchDevice for touch-only devices and emoji-chooser-view never falls back to searchEntry on touch', async () => {
        setMatchMedia(() => false);
        setMaxTouchPoints(5);
        const trigger = document.createElement('button');
        document.body.append(trigger);

        openEmojiChooser({ trigger, kind: 'insert', onPick() {} });
        await flushMicrotasks();

        expect(mockEnv.popoverSurfaces).toHaveLength(1);
        expect(mockEnv.popoverSurfaces[0].options.initialFocus()).toBe(mockEnv.popoverSurfaces[0].options.content);
        mockEnv.popoverSurfaces[0].surface.close();

        const view = createChooserView({
            kind: 'insert',
            recents: [],
            touch: true,
            requestClose: jest.fn(),
            recordRecent: jest.fn(),
            onPick: jest.fn(),
        });
        document.body.append(view.element);
        view.focusInitial();
        expect(document.activeElement).not.toBe(view.element.querySelector('.sb-emoji-search-entry'));
    });

    test('send-queue processSendQueue restores composer focus only for the active conversation when focus is not elsewhere', async () => {
        await seedData([
            makeConversation({ id: 'conv_direct_alice', characters: ['alice.png'] }),
            makeConversation({ id: 'conv_direct_bob', characters: ['bob.png'] }),
        ]);
        conversationState.conversationWorkspaceOpen = true;
        conversationState.conversationSelectedAvatar = 'alice.png';
        conversationState.conversationSelectedGroupId = null;

        const composer = document.createElement('textarea');
        composer.id = 'sb_conversation_input';
        const sendButton = document.createElement('button');
        sendButton.id = 'sb_conversation_send';
        const searchInput = document.createElement('input');
        searchInput.id = 'sb_conversation_search';
        const inlineEditor = document.createElement('textarea');
        const otherButton = document.createElement('button');
        document.body.append(composer, sendButton, searchInput, inlineEditor, otherButton);

        const activeItem = () => ({ avatar: 'alice.png', groupId: '', chatId: 'main', personaId: 'persona.png', conversationKey: 'conv_direct_alice' });
        const backgroundItem = () => ({ avatar: 'bob.png', groupId: '', chatId: 'main', personaId: 'persona.png', conversationKey: 'conv_direct_bob' });
        const noopProcess = jest.fn(async () => undefined);
        const runQueueOnce = async (item) => {
            sendQueue.push(item);
            const run = processSendQueue({ processItem: noopProcess });
            await jest.advanceTimersByTimeAsync(6000);
            await run;
        };

        jest.useFakeTimers();

        document.body.focus();
        await runQueueOnce(activeItem());
        expect(document.activeElement).toBe(composer);

        for (const target of [searchInput, inlineEditor, otherButton]) {
            target.focus();
            await runQueueOnce(activeItem());
            expect(document.activeElement).toBe(target);
        }

        const closedDialog = document.createElement('dialog');
        closedDialog.className = 'popup';
        document.body.append(closedDialog);
        otherButton.blur();
        await runQueueOnce(activeItem());
        expect(document.activeElement).toBe(composer);
        closedDialog.remove();

        const sidePanel = document.createElement('aside');
        sidePanel.className = 'sb-side-panel sb-dialog sb-dialog--window';
        sidePanel.setAttribute('role', 'complementary');
        document.body.append(sidePanel);
        composer.blur();
        expect(document.activeElement).not.toBe(composer);
        await runQueueOnce(activeItem());
        expect(document.activeElement).toBe(composer);
        sidePanel.remove();

        const dialog = document.createElement('dialog');
        dialog.setAttribute('open', '');
        document.body.append(dialog);
        otherButton.blur();
        composer.blur();
        await runQueueOnce(activeItem());
        expect(document.activeElement).not.toBe(composer);
        dialog.remove();

        otherButton.blur();
        await runQueueOnce(backgroundItem());
        expect(document.activeElement).not.toBe(composer);

        setMatchMedia(q => q === '(pointer: coarse)');
        await runQueueOnce(activeItem());
        expect(document.activeElement).not.toBe(composer);
    });
});
