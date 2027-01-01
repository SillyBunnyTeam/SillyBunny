/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { describe, expect, jest, test } from '@jest/globals';
import { createConversationHarness } from '../../support/util/conversation-browser-harness.js';

const harness = createConversationHarness();
const { pub, mockEnv, makeConversation, flushMicrotasks, flushMacrotask } = harness;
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
const { openPopover } = await harness.mockMenu();
await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
    confirmMessageDeletion: jest.fn(async () => false),
}));
await jest.unstable_mockModule(pub('scripts/sillybunny-connection-notices.js'), () => ({
    notifyNotConnected: jest.fn(),
}));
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
await jest.unstable_mockModule(pub('scripts/sillybunny-home/windows.js'), () => ({
    openHelp: jest.fn(() => {
        throw new Error('help boom');
    }),
}));

const { createConversationData } = await import(pub('scripts/sillybunny-conversation/conversation-data.js'));
const chrome = await import(pub('scripts/sillybunny-conversation/chrome.js'));
const { openEmojiChooser } = await import(pub('scripts/sillybunny-conversation/emoji/emoji-chooser.js'));
const state = await import(pub('scripts/sillybunny-conversation/state.js'));
const seedData = harness.bind(createConversationData, state);

describe('dynamic import error handling', () => {
    test('chrome dynamic imports and emoji-chooser catch failures without wedging state', async () => {
        await seedData([makeConversation()]);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        mockEnv.activeDialogThrow = true;
        await expect(chrome.openConversationDetails('conv_direct_alice')).resolves.toBe(false);
        await expect(chrome.openConversationPreferences()).resolves.toBe(false);
        expect(warn).toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('The details window could not be opened');
        expect(globalThis.toastr.warning).toHaveBeenCalledWith('Preferences could not be opened');

        warn.mockClear();
        const menuTrigger = document.createElement('button');
        document.body.append(menuTrigger);
        await chrome.runConversationAction('open-main-menu', {}, menuTrigger);
        const menuItems = mockEnv.lastActionMenuOptions.sections.flatMap(section => section.items);
        menuItems.find(item => item.label === 'Manage Folders')?.onSelect();
        menuItems.find(item => item.label === 'Help')?.onSelect();
        await flushMacrotask();
        await flushMicrotasks();
        expect(warn).toHaveBeenCalledTimes(2);

        warn.mockClear();
        whenStyled.mockRejectedValueOnce(new Error('style probe failed')).mockResolvedValueOnce(true);
        const emojiTrigger = document.createElement('button');
        document.body.append(emojiTrigger);
        const onCloseFirst = jest.fn();

        const first = openEmojiChooser({ trigger: emojiTrigger, kind: 'insert', onPick() {}, onClose: onCloseFirst });
        await flushMicrotasks();
        expect(warn).toHaveBeenCalled();
        expect(onCloseFirst).toHaveBeenCalledTimes(1);
        expect(first.isOpen).toBe(false);
        expect(openPopover).not.toHaveBeenCalled();

        const second = openEmojiChooser({ trigger: emojiTrigger, kind: 'insert', onPick() {} });
        await flushMicrotasks();
        expect(openPopover).toHaveBeenCalledTimes(1);
        expect(second.isOpen).toBe(true);
    });
});
