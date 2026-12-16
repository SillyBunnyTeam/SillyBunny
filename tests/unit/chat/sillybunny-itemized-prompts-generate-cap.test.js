/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

describe('Generate() itemized prompts cap', () => {
    const activeLoaded = [];

    afterEach(() => {
        while (activeLoaded.length) {
            activeLoaded.pop().cleanup();
        }
        jest.restoreAllMocks();
    });

    test('Generate() trims itemizedPrompts through trimItemizedPrompts and marks them dirty', async () => {
        const prepareOpenAIMessages = jest.fn(async () => [[{ role: 'user', content: 'Hi' }], 10]);
        const sendOpenAIRequest = jest.fn(async () => ({
            choices: [{ message: { content: 'Fresh reply' } }],
        }));
        const loaded = await importScriptModule({
            keepReal: ['scripts/itemized-prompts.js'],
            dom: `
                <div id="options_button"></div><div id="options"></div>
                <div id="export_button"></div><div id="export_format_popup"></div>
                <div id="online_status_indicator"></div><div id="online_status_text"></div>
                <select id="main_api"><option value="openai">openai</option></select>
                <div id="chat">
                    <div class="mes" mesid="0" is_system="false"></div>
                    <div class="mes" mesid="1" is_system="false"></div>
                </div>
                <div id="message_template" hidden><div class="mes"><div class="mes_block"><div class="ch_name"><span class="name_text"></span></div><div class="mes_text"></div></div></div></div>
                <textarea id="send_textarea"></textarea>
                <div id="send_but"></div><div id="mes_stop"></div>
            `,
            mocks: {
                'lib.js': base => ({
                    ...base,
                    DiffMatchPatch: class {},
                }),
                'scripts/openai.js': base => ({
                    ...base,
                    openai_messages_count: 1,
                    prepareOpenAIMessages,
                    sendOpenAIRequest,
                }),
                'scripts/sillybunny-action-menu.js': { openActionMenu: jest.fn() },
                'scripts/sillybunny-editor/object-navigation.js': { objectNavigation: { navigate: jest.fn(async () => ({ ok: true })) } },
                'scripts/csrf-token-refresh.js': { fetchWithCsrfRetry: jest.fn(async (url, initOrFn) => globalThis.fetch(url, typeof initOrFn === 'function' ? await initOrFn() : initOrFn)) },
                'scripts/sillybunny-editor/list-pagination.js': { createListPagination: jest.fn() },
                'scripts/sillybunny-editor/list-search.js': { createListSearch: jest.fn() },
                'scripts/sillybunny-group-editor.js': {
                    beginGroupEditorLoad: jest.fn(),
                    openGroupEditorSession: jest.fn(),
                    openGroupEditorCreateSession: jest.fn(),
                    captureGroupEditorSave: jest.fn(),
                    readGroupEditorBaseline: jest.fn(),
                    isGroupEditorOwner: jest.fn(() => false),
                    notifyGroupEditorChanged: jest.fn(),
                    rebaseGroupEditor: jest.fn(),
                    initGroupEditor: jest.fn(),
                    discardGroupEditorForEntity: jest.fn(),
                    attachGroupTagFilterMenus: jest.fn(),
                    prepareGroupEditorReveal: jest.fn(async () => true),
                    setGroupEditorFolderValue: jest.fn(),
                },
            },
        });
        activeLoaded.push(loaded);

        const itemized = await import('../../../public/scripts/itemized-prompts.js');
        const { script } = loaded;
        script.changeMainAPI('openai');
        script.setOnlineStatus('connected');
        script.characters.push({ name: 'Seraphina', avatar: 'seraphina.png', description: '', personality: '', scenario: '', first_mes: 'Hi' });
        script.setCharacterId('0');
        script.chat.push(
            { name: 'User', is_user: true, mes: 'Hello' },
            { name: 'Seraphina', is_user: false, mes: 'Original reply', extra: {} },
        );

        itemized.itemizedPrompts.length = 0;
        for (let i = 0; i < itemized.MAX_ITEMIZED_PROMPTS; i++) {
            itemized.itemizedPrompts.push({ mesId: 1000 + i, rawPrompt: `seed ${i}` });
        }
        expect(itemized.isItemizedPromptsDirty()).toBe(false);

        await script.Generate('regenerate', { preserveLastMessage: true });

        expect(itemized.itemizedPrompts).toHaveLength(itemized.MAX_ITEMIZED_PROMPTS);
        expect(itemized.itemizedPrompts[0].mesId).toBe(1001);
        expect(itemized.itemizedPrompts.at(-1).mesId).toBe(1);
        expect(itemized.isItemizedPromptsDirty()).toBe(true);
    });
});
