import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const store = new Map();
const setItem = jest.fn(async (key, value) => {
    store.set(key, structuredClone(value));
});
let failNextLoad = false;
const mockEventSource = { emit: jest.fn(async () => {}) };

await jest.unstable_mockModule('../../../public/lib.js', () => ({
    DiffMatchPatch: class {},
    DOMPurify: {},
    localforage: {
        createInstance: () => ({
            getItem: async key => {
                if (failNextLoad) {
                    failNextLoad = false;
                    throw new Error('IndexedDB is not available');
                }
                return store.has(key) ? structuredClone(store.get(key)) : null;
            },
            setItem,
            removeItem: async key => {
                store.delete(key);
            },
            clear: async () => store.clear(),
        }),
    },
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    chat: [],
    event_types: { ITEMIZED_PROMPTS_LOADED: 'loaded', ITEMIZED_PROMPTS_SAVED: 'saved', ITEMIZED_PROMPTS_DELETED: 'deleted' },
    eventSource: mockEventSource,
    getCurrentChatId: () => 'chat',
    reloadCurrentChat: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ oai_settings: {} }));
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ Popup: class {}, POPUP_TYPE: {} }));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: {}, registerDebugFunction: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ isMobile: () => false }));
await jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({ renderTemplateAsync: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({
    getFriendlyTokenizerName: () => ({ tokenizerName: '' }),
    getTokenCountAsync: async () => 0,
}));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ copyText: jest.fn() }));
jest.spyOn(console, 'log').mockImplementation(() => {});

const itemized = await import('../../../public/scripts/itemized-prompts.js');

beforeEach(async () => {
    store.clear();
    setItem.mockClear();
    failNextLoad = false;
    // The module keeps the loaded chat across tests, so each test starts from a known empty state.
    await itemized.clearItemizedPrompts();
    setItem.mockClear();
});

describe('the chat that the itemized prompts were loaded for', () => {
    test('a chat that is deleted while loaded gives up the loaded id and the dirty mark, so a later save of any chat writes', async () => {
        store.set('chat-1', [{ mesId: 1, rawPrompt: 'a' }]);
        await itemized.loadItemizedPrompts('chat-1');
        await itemized.replaceItemizedPromptText(1, 'edited');
        expect(itemized.isItemizedPromptsDirty()).toBe(true);

        await itemized.deleteItemizedPrompts('chat-1');

        expect(itemized.isItemizedPromptsDirty()).toBe(false);
        await itemized.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(1);
    });

    test('deleting another chat keeps the loaded chat and its dirty mark', async () => {
        store.set('chat-1', [{ mesId: 1, rawPrompt: 'a' }]);
        store.set('chat-2', [{ mesId: 1, rawPrompt: 'b' }]);
        await itemized.loadItemizedPrompts('chat-1');
        await itemized.replaceItemizedPromptText(1, 'edited');

        await itemized.deleteItemizedPrompts('chat-2');

        expect(itemized.isItemizedPromptsDirty()).toBe(true);
        await itemized.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(1);
        expect(store.get('chat-1')).toEqual([{ mesId: 1, rawPrompt: 'edited' }]);
    });

    test('clearing everything empties the list, the dirty mark and the loaded id', async () => {
        store.set('chat-1', [{ mesId: 1, rawPrompt: 'a' }]);
        await itemized.loadItemizedPrompts('chat-1');
        await itemized.replaceItemizedPromptText(1, 'edited');

        await itemized.clearItemizedPrompts();

        expect(itemized.itemizedPrompts).toEqual([]);
        expect(itemized.isItemizedPromptsDirty()).toBe(false);
        await itemized.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(1);
        expect(store.get('chat-1')).toEqual([]);
    });

    test('a load that fails leaves the stored prompts alone: the next plain save of that chat is skipped, and a forced one writes', async () => {
        store.set('chat-1', [{ mesId: 1, rawPrompt: 'stored' }]);
        failNextLoad = true;

        await itemized.loadItemizedPrompts('chat-1');
        await itemized.saveItemizedPrompts('chat-1');

        expect(setItem).not.toHaveBeenCalled();
        expect(store.get('chat-1')).toEqual([{ mesId: 1, rawPrompt: 'stored' }]);

        await itemized.saveItemizedPrompts('chat-1', { force: true });

        expect(setItem).toHaveBeenCalledTimes(1);
    });

    test('saving another chat does not clear the dirty mark of the loaded chat', async () => {
        store.set('chat-1', [{ mesId: 1, rawPrompt: 'a' }]);
        await itemized.loadItemizedPrompts('chat-1');
        await itemized.replaceItemizedPromptText(1, 'edited');

        await itemized.saveItemizedPrompts('chat-bookmark');

        expect(setItem).toHaveBeenCalledTimes(1);
        expect(itemized.isItemizedPromptsDirty()).toBe(true);
        await itemized.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(2);
        expect(itemized.isItemizedPromptsDirty()).toBe(false);
    });
});
