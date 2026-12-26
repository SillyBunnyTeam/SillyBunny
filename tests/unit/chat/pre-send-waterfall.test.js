import { afterEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import * as walk from 'acorn-walk';
import { loadDeclarations, readClientModule } from '../../support/util/load-declarations.js';
import { createI18nMock } from '../../support/util/i18n-mock.js';

afterEach(() => {
    jest.restoreAllMocks();
});

describe('Pre-send waterfall (itemizedPromptsDirty, ping freshness, OpenAI shadow guard, lazy greetings)', () => {
    test('itemizedPromptsDirty makes saveItemizedPrompts a no-op until mutated, while bookmark saves still write', async () => {
        jest.resetModules();
        const storage = new Map();
        const setItem = jest.fn(async (key, value) => {
            storage.set(key, structuredClone(value));
        });
        const getItem = jest.fn(async key => structuredClone(storage.get(key) ?? null));
        const emit = jest.fn(async () => {});

        await jest.unstable_mockModule('../../../public/lib.js', () => ({
            DiffMatchPatch: class {},
            DOMPurify: { sanitize: value => value },
            localforage: {
                createInstance: () => ({
                    getItem,
                    setItem,
                    removeItem: jest.fn(async key => storage.delete(key)),
                    clear: jest.fn(async () => storage.clear()),
                }),
            },
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat: [],
            event_types: {
                ITEMIZED_PROMPTS_LOADED: 'loaded',
                ITEMIZED_PROMPTS_SAVED: 'saved',
                ITEMIZED_PROMPTS_DELETED: 'deleted',
                CHAT_DELETED: 'chat_deleted',
                GROUP_CHAT_DELETED: 'group_chat_deleted',
            },
            eventSource: { emit, on: jest.fn() },
            getCurrentChatId: jest.fn(() => 'chat-1'),
            reloadCurrentChat: jest.fn(),
        }));
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
        await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ oai_settings: {} }));
        await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ Popup: class {}, POPUP_TYPE: {} }));
        await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: {}, registerDebugFunction: jest.fn() }));
        await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ isMobile: () => false }));
        await jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({ renderTemplateAsync: jest.fn(async () => '') }));
        await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({
            getFriendlyTokenizerName: () => ({ tokenizerName: 'test' }),
            getTokenCountAsync: jest.fn(async () => 0),
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ copyText: jest.fn() }));

        const mod = await import('../../../public/scripts/itemized-prompts.js');
        storage.set('chat-1', [{ mesId: 1, rawPrompt: 'before' }]);

        await mod.loadItemizedPrompts('chat-1');
        expect(mod.isItemizedPromptsDirty()).toBe(false);

        // Clean save is an instant no-op.
        await mod.saveItemizedPrompts('chat-1');
        expect(setItem).not.toHaveBeenCalled();

        // Saving to a new chatId (e.g. bookmark/checkpoint copy) writes even when clean.
        await mod.saveItemizedPrompts('chat-bookmark');
        expect(setItem).toHaveBeenCalledTimes(1);

        // Mutating via replaceItemizedPromptText marks dirty and writes once.
        await mod.replaceItemizedPromptText(1, 'after');
        expect(mod.isItemizedPromptsDirty()).toBe(true);
        await mod.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(2);
        expect(mod.isItemizedPromptsDirty()).toBe(false);

        // Subsequent clean save is a no-op again.
        await mod.saveItemizedPrompts('chat-1');
        expect(setItem).toHaveBeenCalledTimes(2);
    });

    test('pingServer skips /api/ping within 5 seconds of server contact and pings when cold or stale', async () => {
        const mockFetch = jest.fn(async () => ({ ok: true }));
        const context = vm.createContext({
            fetch: mockFetch,
            Date,
            console,
            getRequestHeaders: () => ({}),
        });
        loadDeclarations(context, 'script.js', [
            'SERVER_CONTACT_FRESHNESS_MS',
            'lastSuccessfulServerContactAt',
            'recordSuccessfulServerContact',
            'pingServer',
        ]);

        // Cold connection still pings.
        expect(await context.pingServer({ allowRecentContact: true, now: 10_000 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // Fresh contact (< 5000 ms) skips /api/ping.
        context.recordSuccessfulServerContact(10_000);
        expect(await context.pingServer({ allowRecentContact: true, now: 14_999 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // Stale contact (>= 5000 ms) pings again.
        expect(await context.pingServer({ allowRecentContact: true, now: 15_000 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(2);

        // Explicit ping without allowRecentContact always probes the network.
        context.recordSuccessfulServerContact(20_000);
        expect(await context.pingServer({ now: 20_100 })).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    test('script.js guards OpenAI shadow prompt counting, uses lazy card fields, and avoids sync getTokenCount in Generate', () => {
        const { ast } = readClientModule('script.js');
        const generateNode = ast.body
            .map(node => node.declaration ?? node)
            .find(node => node.type === 'FunctionDeclaration' && node.id?.name === 'Generate');
        expect(generateNode).toBeDefined();

        const isMainApiOpenAiCheck = (expr, operator) => expr?.type === 'BinaryExpression'
            && expr.operator === operator
            && expr.left?.type === 'Identifier'
            && expr.left.name === 'main_api'
            && expr.right?.type === 'Literal'
            && expr.right.value === 'openai';

        let hasLazyCardFieldsCall = false;
        let hasAllowRecentContactPing = false;
        let awaitedAutoContinueCounts = 0;
        let syncGetTokenCountCalls = 0;
        const messageTokenCountCallSites = [];

        walk.ancestor(generateNode, {
            CallExpression(node, ancestors) {
                if (node.callee?.type !== 'Identifier') return;
                const name = node.callee.name;
                if (name === 'getCharacterCardFieldsLazy') {
                    hasLazyCardFieldsCall = true;
                } else if (name === 'pingServer') {
                    const arg = node.arguments[0];
                    if (arg?.type === 'ObjectExpression' && arg.properties.some(prop => prop.type === 'Property'
                        && prop.key?.type === 'Identifier'
                        && prop.key.name === 'allowRecentContact'
                        && prop.value?.type === 'Literal'
                        && prop.value.value === true)) {
                        hasAllowRecentContactPing = true;
                    }
                } else if (name === 'countLastMessageForAutoContinue') {
                    const parent = ancestors[ancestors.length - 2];
                    if (parent?.type === 'AwaitExpression') {
                        awaitedAutoContinueCounts += 1;
                    }
                } else if (name === 'getTokenCount') {
                    syncGetTokenCountCalls += 1;
                } else if (name === 'getMessagesTokenCount') {
                    const guardedByOpenAiCheck = ancestors.some((anc, index) => {
                        const child = ancestors[index + 1];
                        if (anc.type === 'ConditionalExpression' || anc.type === 'IfStatement') {
                            return (isMainApiOpenAiCheck(anc.test, '===') && child === anc.alternate)
                                || (isMainApiOpenAiCheck(anc.test, '!==') && child === anc.consequent);
                        }
                        return false;
                    });
                    messageTokenCountCallSites.push(guardedByOpenAiCheck);
                }
            },
        });

        expect(hasLazyCardFieldsCall).toBe(true);
        expect(hasAllowRecentContactPing).toBe(true);
        expect(awaitedAutoContinueCounts).toBeGreaterThanOrEqual(3);
        expect(syncGetTokenCountCalls).toBe(0);
        expect(messageTokenCountCallSites.length).toBeGreaterThanOrEqual(1);
        expect(messageTokenCountCallSites.every(Boolean)).toBe(true);
    });
});
