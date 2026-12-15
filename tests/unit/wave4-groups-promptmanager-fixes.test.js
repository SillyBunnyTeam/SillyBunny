/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { importGroupChatsModule } from '../util/group-chats-module-harness.js';
import { EventEmitter } from '../../public/lib/eventemitter.js';
import { event_types } from '../../public/scripts/events.js';

const resolvePublic = relativePath => fileURLToPath(new URL(`../../public/${relativePath}`, import.meta.url));
const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;

function ensureJQueryForPromptManager() {
    if (typeof globalThis.$ !== 'function' || !globalThis.$.fn) {
        const jquerySource = readFileSync(resolvePublic('lib/jquery-3.5.1.min.js'), 'utf8');
        (0, eval)(jquerySource);
    }
    if (globalThis.$.fx) {
        globalThis.$.fx.off = true;
    }
    globalThis.$.fn.select2 = function () { return this; };
}

function makeStatusPageStub() {
    return function createStatusPage({ state, title, description = '', compact }) {
        const element = document.createElement('div');
        element.className = `sb-status-page${compact ? ' sb-status-page--compact' : ''}`;
        const heading = document.createElement('h3');
        const desc = document.createElement('p');
        element.append(heading, desc);
        const update = values => {
            if (values.state) element.dataset.state = values.state;
            if (values.title !== undefined) heading.textContent = values.title;
            if (values.description !== undefined) desc.textContent = values.description;
        };
        update({ state, title, description });
        return { element, update };
    };
}

function mountGroupDom() {
    document.body.innerHTML = `
        <div id="chat"></div>
        <textarea id="send_textarea"></textarea>
        <div id="rm_group_chats_block">
            <div id="sb_group_editor_content">
                <input id="rm_group_chat_name" type="text" value="" />
                <textarea id="rm_group_generation_mode_join_prefix" class="autoSetHeight"></textarea>
                <textarea id="rm_group_generation_mode_join_suffix" class="autoSetHeight"></textarea>
                <input id="group_avatar_button" type="file" />
                <button id="rm_group_restore_avatar" type="button"></button>
                <section class="sb-editor-section">
                    <button id="groupCurrentMemberPopoutButton" type="button">Pop out</button>
                    <div id="currentGroupMembers" class="ds-entity-list">
                        <div id="rm_group_members_header">
                            <input id="rm_group_members_filter" type="search" value="" />
                        </div>
                        <span data-sb-group-list-status></span>
                        <div id="rm_group_members" class="rm_group_members"></div>
                        <div id="rm_group_members_pagination" class="group_pagination"></div>
                    </div>
                </section>
                <section class="sb-editor-section">
                    <div class="ds-entity-list">
                        <div><input id="rm_group_filter" type="search" value="" /></div>
                        <span data-sb-group-list-status></span>
                        <div id="rm_group_add_members"></div>
                        <div id="rm_group_add_members_pagination"></div>
                    </div>
                </section>
                <button id="rm_group_submit" type="button"></button>
            </div>
        </div>
        <div id="group_avatar_preview"></div>
        <div id="group_avatars_template" hidden>
            <div class="collage_1"><img class="img_1" /></div>
        </div>
        <div id="rm_button_selected_ch"><h2></h2></div>
        <div id="movingDivs"></div>
        <div id="zoomed_avatar_template"><div class="zoomed_avatar"></div></div>
    `;
    document.getElementById('rm_group_chats_block').getClientRects = () => [{ width: 320, height: 600 }];
}

async function flushMicrotasks(count = 10) {
    for (let i = 0; i < count; i++) {
        await Promise.resolve();
    }
}

async function flushTimersAndMicrotasks() {
    for (let i = 0; i < 4; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.innerHTML = '';
    globalThis.ResizeObserver = OriginalResizeObserver;
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
    if (typeof window !== 'undefined' && window.jQuery) {
        window.jQuery(document).off();
    }
    if (globalThis.CSS) {
        globalThis.CSS.supports = () => true;
    }
    if (typeof window !== 'undefined') {
        window.matchMedia = () => ({
            matches: false,
            addEventListener: () => {},
            removeEventListener: () => {},
        });
    }
});

describe('Wave 4 Lane B: group-chats.js fixes', () => {
    test('getGroupAvatar prevents DOM XSS from hostile group name and avatar_url', async () => {
        const { groupChats } = await importGroupChatsModule();
        const hostileName = '"><img src=x onerror=alert(1) data-xss="name">';
        const hostileUrl = 'user/files/a" onerror="alert(1)" data-xss="url.png';

        const avatar = groupChats.getGroupAvatar({
            id: 'g-xss',
            name: hostileName,
            avatar_url: hostileUrl,
            members: [],
        });

        const root = avatar[0];
        expect(root.classList.contains('avatar')).toBe(true);
        expect(root.getAttribute('title')).toBe(`[Group] ${hostileName}`);
        expect(root.querySelectorAll('img')).toHaveLength(1);
        expect(root.querySelector('[data-xss]')).toBeNull();
        expect(root.querySelector('img').getAttribute('src')).toBe(hostileUrl);
        expect(root.querySelector('img').getAttribute('onerror')).toBeNull();
    });

    test('deleteGroup checks response.ok before mutating state or emitting events and preserves active chat for non-selected groups', async () => {
        const emittedDeletes = [];
        let deleteResponse = { ok: false, status: 500 };
        const fetchMock = jest.fn(async (url) => {
            if (url === '/api/groups/delete') return deleteResponse;
            if (url === '/api/chats/group/get') {
                return { ok: true, status: 200, json: async () => [{ chat_metadata: { tainted: true } }, { name: 'Alice', mes: 'Hello' }] };
            }
            if (url === '/api/chats/group/info') {
                return { ok: true, status: 200, json: async () => ({ file_name: 'chat.jsonl' }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const { groupChats, eventSource, mocks } = await importGroupChatsModule({ fetch: fetchMock });
        mountGroupDom();
        document.querySelector('#rm_button_selected_ch h2').textContent = 'Active';
        eventSource.on(mocks.script.event_types.GROUP_CHAT_DELETED, chatId => emittedDeletes.push(chatId));

        groupChats.groups.push(
            { id: 'g1', name: 'Active', chat_id: 'chat-1', chats: ['chat-1'], members: ['alice.png'] },
            { id: 'g2', name: 'Other', chat_id: 'chat-2', chats: ['chat-2', 'chat-2b'], members: ['bob.png'] },
        );
        await groupChats.openGroupById('g1', { switchMenu: false });
        groupChats.select_group_chats('g2', false);
        document.querySelector('#rm_button_selected_ch h2').textContent = 'Active';
        mocks.script.clearChat.mockClear();
        mocks.script.resetChatState.mockClear();

        await expect(groupChats.deleteGroup('g2')).resolves.toBe(false);
        expect(emittedDeletes).toEqual([]);
        expect(groupChats.groups.map(g => g.id)).toEqual(['g1', 'g2']);
        expect(groupChats.selected_group).toBe('g1');
        expect(mocks.script.clearChat).not.toHaveBeenCalled();

        deleteResponse = { ok: true, status: 200 };
        await expect(groupChats.deleteGroup('g2')).resolves.toBe(true);
        expect(emittedDeletes).toEqual(['chat-2', 'chat-2b']);
        expect(groupChats.groups.map(g => g.id)).toEqual(['g1']);
        expect(groupChats.selected_group).toBe('g1');
        expect(document.querySelector('#rm_button_selected_ch h2').textContent).toBe('Active');
        expect(mocks.script.clearChat).not.toHaveBeenCalled();
        expect(mocks.script.resetChatState).not.toHaveBeenCalled();

        emittedDeletes.length = 0;
        await expect(groupChats.deleteGroup('g1')).resolves.toBe(true);
        expect(emittedDeletes).toEqual(['chat-1']);
        expect(groupChats.selected_group).toBeNull();
        expect(document.querySelector('#rm_button_selected_ch h2').textContent).toBe('');
        expect(mocks.script.clearChat).toHaveBeenCalledTimes(1);
        expect(mocks.script.resetChatState).toHaveBeenCalledTimes(1);
    });

    test('restoreGroupMemberFocus skips focusing the fallback search input on touch devices', async () => {
        mountGroupDom();
        window.matchMedia = query => ({
            matches: query === '(pointer: coarse)',
            addEventListener: () => {},
            removeEventListener: () => {},
        });

        const loaded = await importGroupChatsModule({
            characters: [{ avatar: 'alice.png', name: 'Alice' }],
            fetch: jest.fn(async (url) => {
                if (url === '/api/groups/all') {
                    return {
                        ok: true,
                        json: async () => [{ id: 'g1', name: 'G', chat_id: 'c1', chats: ['c1'], members: [], disabled_members: [], member_models: {} }],
                    };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }),
            mockStatusPage: { createStatusPage: makeStatusPageStub() },
        });
        await loaded.runReady();
        await loaded.groupChats.getGroups();
        loaded.groupChats.select_group_chats('g1', false);

        document.body.focus();
        document.querySelector('#rm_group_add_members .group_member .ch_name').click();
        await flushMicrotasks(20);

        expect(document.activeElement).not.toBe(document.getElementById('rm_group_filter'));
    });

    test('select_group_chats passes DOM elements rather than numeric indices to resetScrollHeight', async () => {
        mountGroupDom();
        globalThis.CSS.supports = () => false;

        const loaded = await importGroupChatsModule({
            fetch: jest.fn(async (url) => {
                if (url === '/api/groups/all') {
                    return {
                        ok: true,
                        json: async () => [{ id: 'g1', name: 'G', chat_id: 'c1', chats: ['c1'], members: ['alice.png'], disabled_members: [] }],
                    };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }),
        });
        await loaded.runReady();
        await loaded.groupChats.getGroups();
        loaded.mocks.utils.resetScrollHeight.mockClear();

        loaded.groupChats.select_group_chats('g1', false);

        expect(loaded.mocks.utils.resetScrollHeight).toHaveBeenCalledTimes(2);
        for (const [arg] of loaded.mocks.utils.resetScrollHeight.mock.calls) {
            expect(typeof arg).not.toBe('number');
            expect(arg).toBeInstanceOf(HTMLElement);
            expect(arg.classList.contains('autoSetHeight')).toBe(true);
        }
    });

    test('getGroupChat bounds /api/chats/group/info concurrency, avoids bumping generation on missing groups, and drops stale completions', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const resolvers = new Map();
        const getResolvers = new Map();

        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/chats/group/info') {
                const { id } = JSON.parse(init.body);
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                return await new Promise(resolve => {
                    resolvers.set(id, () => {
                        inFlight--;
                        resolve({ ok: true, status: 200, json: async () => ({ file_name: `${id}.jsonl` }) });
                    });
                    setTimeout(() => resolvers.get(id)?.(), 5);
                });
            }
            if (url === '/api/chats/group/get') {
                const { id } = JSON.parse(init.body);
                if (getResolvers.has(id)) {
                    return await getResolvers.get(id);
                }
                return {
                    ok: true,
                    status: 200,
                    json: async () => [{ chat_metadata: { tainted: true, integrity: `int-${id}` } }, { name: 'Alice', mes: `msg-${id}` }],
                };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const { groupChats, state, mocks } = await importGroupChatsModule({ fetch: fetchMock });

        await expect(groupChats.getGroupChat('missing-id', false, { switchMenu: false })).resolves.toBe(false);
        expect(mocks.script.incrementChatGeneration).not.toHaveBeenCalled();

        const manyChats = Array.from({ length: 12 }, (_, idx) => `c-${idx}`);
        groupChats.groups.push(
            { id: 'g-many', name: 'Many', chat_id: 'c-0', chats: manyChats, members: ['alice.png'] },
            { id: 'g-race-1', name: 'Race 1', chat_id: 'race-1', chats: ['race-1'], members: ['alice.png'] },
            { id: 'g-race-2', name: 'Race 2', chat_id: 'race-2', chats: ['race-2'], members: ['bob.png'] },
        );

        await expect(groupChats.getGroupChat('g-many', false, { switchMenu: false })).resolves.toBe(true);
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(4);

        let resolveRace1;
        getResolvers.set('race-1', new Promise(resolve => { resolveRace1 = resolve; }));

        const firstLoad = groupChats.getGroupChat('g-race-1', false, { switchMenu: false });
        await new Promise(resolve => setTimeout(resolve, 25));
        const secondLoad = groupChats.getGroupChat('g-race-2', false, { switchMenu: false });
        await expect(secondLoad).resolves.toBe(true);
        expect(state.chat[0]?.mes).toBe('msg-race-2');
        expect(state.chat_metadata.integrity).toBe('int-race-2');

        resolveRace1({
            ok: true,
            status: 200,
            json: async () => [{ chat_metadata: { tainted: true, integrity: 'int-stale-race-1' } }, { name: 'Alice', mes: 'STALE' }],
        });
        await expect(firstLoad).resolves.toBe(false);
        expect(state.chat[0]?.mes).toBe('msg-race-2');
        expect(state.chat_metadata.integrity).toBe('int-race-2');
    });

    test('runWithGroupMemberModelOverride supports MINIMAX, WORKERS_AI, LINKAPI, skips KOBOLDCPP, and restores oai_settings on error', async () => {
        jest.resetModules();
        mountGroupDom();
        const observedModels = [];
        const oaiSettings = {
            chat_completion_source: 'minimax',
            minimax_model: 'base-minimax',
            workers_ai_model: 'base-workers',
            linkapi_model: 'base-linkapi',
        };
        const generateMock = jest.fn(async () => {
            observedModels.push({
                source: oaiSettings.chat_completion_source,
                minimax: oaiSettings.minimax_model,
                workers: oaiSettings.workers_ai_model,
                linkapi: oaiSettings.linkapi_model,
            });
            if (oaiSettings.chat_completion_source === 'linkapi') {
                throw new Error('simulated provider error');
            }
            return { messageChunk: '' };
        });

        const { groupChats } = await importGroupChatsModule({
            oai_settings: oaiSettings,
            fetch: jest.fn(async (url) => {
                if (url === '/api/chats/group/get') {
                    return { ok: true, status: 200, json: async () => [{ chat_metadata: { tainted: true } }] };
                }
                return { ok: true, status: 200, json: async () => ({ ok: true }) };
            }),
            script: { Generate: generateMock },
        });

        const openaiModule = await import('../../public/scripts/openai.js');
        openaiModule.chat_completion_sources.MINIMAX = 'minimax';
        openaiModule.chat_completion_sources.WORKERS_AI = 'workers_ai';
        openaiModule.chat_completion_sources.LINKAPI = 'linkapi';
        openaiModule.chat_completion_sources.KOBOLDCPP = 'koboldcpp';

        groupChats.groups.push({
            id: 'g-models',
            name: 'Models',
            chat_id: 'c-models',
            chats: ['c-models'],
            members: ['alice.png'],
            disabled_members: [],
            member_models: { 'alice.png': 'override-model' },
        });
        await groupChats.openGroupById('g-models', { switchMenu: false });

        oaiSettings.chat_completion_source = 'minimax';
        await groupChats.generateGroupWrapper(false, 'normal', { force_chids: [0], suppressUserMessage: true });
        expect(observedModels.at(-1).minimax).toBe('override-model');
        expect(oaiSettings.minimax_model).toBe('base-minimax');

        oaiSettings.chat_completion_source = 'workers_ai';
        await groupChats.generateGroupWrapper(false, 'normal', { force_chids: [0], suppressUserMessage: true });
        expect(observedModels.at(-1).workers).toBe('override-model');
        expect(oaiSettings.workers_ai_model).toBe('base-workers');

        oaiSettings.chat_completion_source = 'linkapi';
        await expect(groupChats.generateGroupWrapper(false, 'normal', { force_chids: [0], suppressUserMessage: true }))
            .rejects.toThrow('simulated provider error');
        expect(observedModels.at(-1).linkapi).toBe('override-model');
        expect(oaiSettings.linkapi_model).toBe('base-linkapi');

        oaiSettings.chat_completion_source = 'koboldcpp';
        await groupChats.generateGroupWrapper(false, 'normal', { force_chids: [0], suppressUserMessage: true });
        expect(oaiSettings.minimax_model).toBe('base-minimax');
        expect(oaiSettings.workers_ai_model).toBe('base-workers');
        expect(oaiSettings.linkapi_model).toBe('base-linkapi');
    });

    test('toggleGroupFavoriteById and restoreGroupAvatar serialize via enqueueGroupEditSave and roll back on failure', async () => {
        mountGroupDom();
        const editOrder = [];
        let releaseFirstEdit;
        let failNextEdit = false;

        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/groups/edit') {
                const payload = JSON.parse(init.body);
                editOrder.push({ fav: payload.fav, avatar_url: payload.avatar_url });
                if (editOrder.length === 1) {
                    return await new Promise(resolve => {
                        releaseFirstEdit = () => resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
                    });
                }
                if (failNextEdit) {
                    failNextEdit = false;
                    return { ok: false, status: 500, json: async () => ({}) };
                }
                return { ok: true, status: 200, json: async () => ({ ok: true }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const loaded = await importGroupChatsModule({ fetch: fetchMock });
        await loaded.runReady();
        loaded.groupChats.groups.push({
            id: 'g-ser',
            name: 'Serial',
            fav: false,
            avatar_url: 'user/files/custom.jpg',
            chat_id: 'c1',
            chats: ['c1'],
            members: ['alice.png'],
            disabled_members: [],
        });
        loaded.groupChats.select_group_chats('g-ser', false);

        const firstToggle = loaded.groupChats.toggleGroupFavoriteById('g-ser');
        await flushMicrotasks();
        expect(editOrder).toHaveLength(1);

        const secondToggle = loaded.groupChats.toggleGroupFavoriteById('g-ser');
        await flushMicrotasks();
        expect(editOrder).toHaveLength(1);

        releaseFirstEdit();
        await Promise.all([firstToggle, secondToggle]);
        expect(editOrder).toEqual([
            { fav: true, avatar_url: 'user/files/custom.jpg' },
            { fav: false, avatar_url: 'user/files/custom.jpg' },
        ]);
        expect(loaded.groupChats.groups[0].fav).toBe(false);

        failNextEdit = true;
        document.getElementById('rm_group_restore_avatar').click();
        await flushTimersAndMicrotasks();
        expect(loaded.groupChats.groups[0].avatar_url).toBe('user/files/custom.jpg');

        loaded.mocks.utils.getBase64Async.mockResolvedValueOnce('data:image/png;base64,AAAA');
        loaded.mocks.popup.callGenericPopup.mockResolvedValueOnce('data:image/png;base64,BBBB');
        loaded.mocks.utils.createThumbnail.mockResolvedValueOnce('data:image/jpeg;base64,CCCC');
        loaded.mocks.utils.saveBase64AsFile.mockResolvedValueOnce('user/files/uploaded.jpg');
        failNextEdit = true;
        const fileInput = document.getElementById('group_avatar_button');
        Object.defineProperty(fileInput, 'files', {
            configurable: true,
            value: [new File(['x'], 'avatar.png', { type: 'image/png' })],
        });
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        await flushTimersAndMicrotasks();
        expect(loaded.groupChats.groups[0].avatar_url).toBe('user/files/custom.jpg');
    });

    test('renameGroupMember updates disabled_members and member_models and serializes active chat integrity updates', async () => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const savedPayloads = [];
        let releaseInitialSave;
        let saveStep = 0;

        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/chats/group/get') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => [
                        { chat_metadata: { tainted: true, integrity: 'int-0' } },
                        { name: 'Bob', original_avatar: 'bob.png', force_avatar: '/thumbnail?type=avatar&file=bob.png', mes: 'Hi', is_user: false },
                    ],
                };
            }
            if (url === '/api/chats/group/save') {
                saveStep++;
                const payload = JSON.parse(init.body);
                savedPayloads.push(payload);
                if (saveStep === 1) {
                    await new Promise(resolve => { releaseInitialSave = resolve; });
                }
                return { ok: true, status: 200, json: async () => ({ integrity: `int-${saveStep}` }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const { groupChats, state } = await importGroupChatsModule({ fetch: fetchMock });
        groupChats.groups.push({
            id: 'g-ren',
            name: 'Rename Group',
            chat_id: 'chat-ren',
            chats: ['chat-ren'],
            members: ['alice.png', 'bob.png'],
            disabled_members: ['bob.png'],
            member_models: { 'bob.png': 'gpt-5-mini' },
        });
        await groupChats.openGroupById('g-ren', { switchMenu: false });
        state.chat_metadata.integrity = 'int-0';

        const queuedSave = groupChats.saveGroupChat('g-ren', false);
        await flushMicrotasks();
        expect(savedPayloads).toHaveLength(1);

        const renaming = groupChats.renameGroupMember('bob.png', 'robert.png', 'Robert');
        await flushMicrotasks();
        expect(savedPayloads).toHaveLength(1);

        releaseInitialSave();
        await queuedSave;
        await renaming;

        expect(groupChats.groups[0].members).toEqual(['alice.png', 'robert.png']);
        expect(groupChats.groups[0].disabled_members).toEqual(['robert.png']);
        expect(groupChats.groups[0].member_models).toEqual({ 'robert.png': 'gpt-5-mini' });
        expect(savedPayloads).toHaveLength(2);
        expect(savedPayloads[1].chat[0].chat_metadata.integrity).toBe('int-1');
        expect(state.chat_metadata.integrity).toBe('int-2');
        expect(state.chat[0]).toMatchObject({ name: 'Robert', original_avatar: 'robert.png' });
    });

    test('deleteGroupChatByName, deleteGroupChat, and saveGroupBookmarkChat preserve local state on server failure and keep deletion committed if follow-up load fails', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        let allowDelete = false;
        const fetchMock = jest.fn(async (url) => {
            if (url === '/api/chats/group/delete') {
                return allowDelete
                    ? { ok: true, status: 200, json: async () => ({ ok: true }) }
                    : { ok: false, status: 500, statusText: 'Server Error' };
            }
            if (url === '/api/chats/group/save') return { ok: false, status: 500, statusText: 'Save Error' };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const { groupChats, state, mocks } = await importGroupChatsModule({ fetch: fetchMock });
        groupChats.groups.push({
            id: 'g-rb',
            name: 'Rollback Group',
            chat_id: 'chat-a',
            chats: ['chat-a', 'chat-b'],
            members: ['alice.png'],
        });
        state.chat_metadata.customFlag = 'keep-me';

        await expect(groupChats.deleteGroupChatByName('g-rb', 'chat-b')).resolves.toBe(false);
        expect(groupChats.groups[0].chats).toEqual(['chat-a', 'chat-b']);

        await groupChats.deleteGroupChat('g-rb', 'chat-a');
        expect(groupChats.groups[0].chats).toEqual(['chat-a', 'chat-b']);
        expect(groupChats.groups[0].chat_id).toBe('chat-a');
        expect(state.chat_metadata.customFlag).toBe('keep-me');

        await expect(groupChats.saveGroupBookmarkChat('g-rb', 'bookmark-1', null, undefined)).resolves.toBe(false);
        expect(groupChats.groups[0].chats).toEqual(['chat-a', 'chat-b']);

        allowDelete = true;
        mocks.script.clearChat.mockRejectedValueOnce(new Error('follow-up open failed'));
        await expect(groupChats.deleteGroupChat('g-rb', 'chat-a')).rejects.toThrow('follow-up open failed');
        expect(groupChats.groups[0].chats).toEqual(['chat-b']);
        expect(groupChats.groups[0].chat_id).toBe('');
    });

    test('deleteGroupChatByName keeps the local removal and emits the delete event when only the metadata save fails', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const fetchMock = jest.fn(async (url) => {
            if (url === '/api/groups/edit') return { ok: false, status: 500, statusText: 'Edit Error' };
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });
        const { groupChats, eventSource, mocks } = await importGroupChatsModule({ fetch: fetchMock });
        const emittedDeletes = [];
        eventSource.on(mocks.script.event_types.GROUP_CHAT_DELETED, chatId => emittedDeletes.push(chatId));
        groupChats.groups.push({ id: 'g-md', name: 'Metadata Group', chat_id: 'chat-a', chats: ['chat-a', 'chat-b'], members: ['alice.png'] });
        const toastError = jest.spyOn(globalThis.toastr, 'error').mockImplementation(() => {});

        await expect(groupChats.deleteGroupChatByName('g-md', 'chat-b')).resolves.toBe(true);

        expect(fetchMock).toHaveBeenCalledWith('/api/chats/group/delete', expect.anything());
        expect(groupChats.groups[0].chats).toEqual(['chat-a']);
        expect(groupChats.groups[0].chat_id).toBe('chat-a');
        expect(emittedDeletes).toEqual(['chat-b']);
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(toastError.mock.calls[0][1]).toBe('Group chat could not be saved');
    });

    test('explicit-save draft unshallows newly added members in both edit and create modes', async () => {
        mountGroupDom();
        const unshallowed = [];
        const loaded = await importGroupChatsModule({
            characters: [
                { avatar: 'alice.png', name: 'Alice' },
                { avatar: 'bob.png', name: 'Bob' },
            ],
            fetch: jest.fn(async (url) => {
                if (url === '/api/groups/all') {
                    return {
                        ok: true,
                        json: async () => [{ id: 'g1', name: 'Edit Group', chat_id: 'c1', chats: ['c1'], members: [], disabled_members: [], member_models: {} }],
                    };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }),
            script: {
                unshallowCharacter: jest.fn(async idx => { unshallowed.push(idx); }),
            },
            mockStatusPage: { createStatusPage: makeStatusPageStub() },
        });
        await loaded.runReady();
        await loaded.groupChats.getGroups();

        loaded.groupChats.select_group_chats('g1', false);
        await loaded.groupChats.runGroupMemberActionByChid(1, 'add');
        expect(unshallowed).toEqual(['1']);

        unshallowed.length = 0;
        loaded.groupChats.select_group_chats(null, false);
        await loaded.groupChats.runGroupMemberActionByChid(0, 'add');
        expect(unshallowed).toEqual(['0']);
    });

    test('member list popout avoids duplicate #rm_group_members_filter id and syncs empty status page', async () => {
        mountGroupDom();
        const loaded = await importGroupChatsModule({
            characters: [{ avatar: 'alice.png', name: 'Alice' }],
            fetch: jest.fn(async (url) => {
                if (url === '/api/groups/all') {
                    return {
                        ok: true,
                        json: async () => [{ id: 'g1', name: 'Popout Group', chat_id: 'c1', chats: ['c1'], members: ['alice.png'], disabled_members: [], member_models: {} }],
                    };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }),
            groupEditor: {
                attachGroupTagFilterMenus: jest.fn(() => ({ destroy: jest.fn() })),
            },
            mockStatusPage: { createStatusPage: makeStatusPageStub() },
        });
        await loaded.runReady();
        await loaded.groupChats.getGroups();
        loaded.groupChats.select_group_chats('g1', false);

        document.getElementById('groupCurrentMemberPopoutButton').click();
        expect(document.querySelectorAll('#rm_group_members_filter')).toHaveLength(1);
        expect(document.getElementById('rm_group_members_filter_popout')).not.toBeNull();

        await loaded.groupChats.runGroupMemberActionByChid(0, 'remove');
        const popoutRows = document.querySelector('#groupMemberListPopout .rm_group_members');
        expect(popoutRows.childElementCount).toBe(0);
        expect(popoutRows.nextElementSibling?.classList.contains('sb-status-page')).toBe(true);
        expect(popoutRows.nextElementSibling?.dataset.state).toBe('empty');
    });

    test('editor navigation exempts #rm_group_members_filter_popout from capture-phase Escape', async () => {
        jest.resetModules();
        await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-action-menu.js'), () => ({
            isActionMenuOpen: () => false,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-editor/picker.js'), () => ({
            isPickerOpen: () => false,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-editor/leave-dialog.js'), () => ({
            askLeaveEditor: jest.fn(async () => 'stay'),
        }));

        const { registerEditorNavigation } = await import('../../public/scripts/sillybunny-editor/navigation.js');
        const close = jest.fn();
        const unregister = registerEditorNavigation({
            session: { isDirty: () => false, flushDraft: () => {}, save: async () => true, discard: () => {} },
            isActive: () => true,
            close,
        });

        try {
            const popoutField = document.createElement('input');
            popoutField.id = 'rm_group_members_filter_popout';
            const onKeydown = jest.fn();
            popoutField.addEventListener('keydown', onKeydown);
            document.body.append(popoutField);

            const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            popoutField.dispatchEvent(event);
            await flushMicrotasks();

            expect(event.defaultPrevented).toBe(false);
            expect(onKeydown).toHaveBeenCalledTimes(1);
            expect(close).not.toHaveBeenCalled();
        } finally {
            unregister();
        }
    });

    test('reconcileGroupCharacterRows maps character indices in O(1) without per-row characters.indexOf calls and openGroupEditor uses ResizeObserver without delay polling', async () => {
        mountGroupDom();
        const observedCallbacks = [];
        globalThis.ResizeObserver = class {
            constructor(cb) { this.cb = cb; observedCallbacks.push(this); }
            observe() {}
            disconnect() { this.disconnected = true; }
        };

        const loaded = await importGroupChatsModule({
            characters: [
                { avatar: 'alice.png', name: 'Alice' },
                { avatar: 'bob.png', name: 'Bob' },
                { avatar: 'carol.png', name: 'Carol' },
            ],
            fetch: jest.fn(async (url) => {
                if (url === '/api/groups/all') {
                    return {
                        ok: true,
                        json: async () => [{ id: 'g1', name: 'Perf Group', chat_id: 'c1', chats: ['c1'], members: ['bob.png', 'carol.png'], disabled_members: [] }],
                    };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }),
        });
        await loaded.runReady();
        await loaded.groupChats.getGroups();

        const indexOfSpy = jest.spyOn(loaded.state.characters, 'indexOf');
        loaded.groupChats.select_group_chats('g1', false);
        expect(indexOfSpy).not.toHaveBeenCalled();
        expect(document.querySelector('#rm_group_members .group_member[data-avatar="bob.png"]').dataset.chid).toBe('1');
        expect(document.querySelector('#rm_group_members .group_member[data-avatar="carol.png"]').dataset.chid).toBe('2');

        const root = document.getElementById('rm_group_chats_block');
        let visible = false;
        root.getClientRects = () => (visible ? [{ width: 320, height: 600 }] : []);
        const opening = loaded.groupChats.openGroupEditor('g1');
        await flushMicrotasks();
        expect(observedCallbacks.length).toBeGreaterThan(0);

        visible = true;
        observedCallbacks.at(-1).cb();
        await expect(opening).resolves.toBe(true);
        expect(observedCallbacks.at(-1).disconnected).toBe(true);
        expect(loaded.mocks.utils.delay).not.toHaveBeenCalled();
    });

    test('queuedGroupChatIntegrityByFile bounds retained entries past 64 distinct chat files', async () => {
        let saveCounter = 0;
        const sentIntegrities = new Map();
        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/chats/group/save') {
                const payload = JSON.parse(init.body);
                sentIntegrities.set(payload.id, payload.chat[0]?.chat_metadata?.integrity);
                return { ok: true, status: 200, json: async () => ({ integrity: `int-${++saveCounter}` }) };
            }
            if (url === '/api/chats/group/get') {
                return { ok: true, status: 200, json: async () => [{ chat_metadata: { tainted: true } }] };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });

        const { groupChats, state } = await importGroupChatsModule({ fetch: fetchMock });
        const chatIds = Array.from({ length: 70 }, (_, idx) => `chat-${idx}`);
        groupChats.groups.push({ id: 'g-cap', name: 'Cap', chat_id: 'chat-0', chats: [...chatIds], members: ['alice.png'] });
        await groupChats.openGroupById('g-cap', { switchMenu: false });

        for (const chatId of chatIds) {
            groupChats.groups[0].chat_id = chatId;
            delete state.chat_metadata.integrity;
            await groupChats.saveGroupChat('g-cap', false);
        }

        groupChats.groups[0].chat_id = 'chat-0';
        delete state.chat_metadata.integrity;
        await groupChats.saveGroupChat('g-cap', false);
        expect(sentIntegrities.get('chat-0')).toBeUndefined();

        groupChats.groups[0].chat_id = 'chat-69';
        delete state.chat_metadata.integrity;
        await groupChats.saveGroupChat('g-cap', false);
        expect(sentIntegrities.get('chat-69')).toBe('int-70');
    });
});

describe('Wave 4 Lane B: PromptManager.js fixes', () => {
    async function loadPromptManagerRuntime({ waitImpl, sourceTokenCountsImpl, renderTemplateImpl } = {}) {
        jest.resetModules();
        ensureJQueryForPromptManager();

        const eventSource = new EventEmitter();
        const waitUntilConditionMock = jest.fn(waitImpl ?? (async () => true));
        const getPromptSourceTokenCountsMock = jest.fn(sourceTokenCountsImpl ?? (async (prompts) => Object.fromEntries(prompts.map(p => [p.identifier, 12]))));
        const renderTemplateMock = jest.fn(renderTemplateImpl ?? (async (name, data) => {
            if (name === 'promptManagerHeader') {
                return `<div class="pm-header"></div><ul id="${data.prefix}prompt_manager_list"></ul><div class="${data.prefix}prompt_manager_footer_slot"></div>`;
            }
            if (name === 'promptManagerFooter') {
                return `<div class="${data.prefix}prompt_manager_footer"><select id="${data.prefix}prompt_manager_footer_append_prompt">${data.promptsHtml}</select><button class="menu_button"></button><button class="menu_button"></button><button class="caution"></button><button id="prompt-manager-import"></button><button id="prompt-manager-export"></button><button class="menu_button"></button></div>`;
            }
            if (name === 'promptManagerListHeader') {
                return '<li class="pm-list-header"></li>';
            }
            return '';
        }));

        class FakeMessage {}
        class FakeTokenHandler {
            getCounts() { return {}; }
            getTotal() { return 0; }
            resetCounts() {}
            async countUntrackedAsync() { return 0; }
        }
        const popupMock = {
            Popup: { show: { confirm: jest.fn(async () => 1) } },
            POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
        };
        const storage = new Map();

        await jest.unstable_mockModule(resolvePublic('lib.js'), () => ({
            DOMPurify: { sanitize: value => String(value ?? '') },
        }));
        await jest.unstable_mockModule(resolvePublic('script.js'), () => ({
            event_types,
            eventSource,
            is_send_press: false,
            main_api: 'openai',
            saveSettingsDebounced: jest.fn(),
            substituteParams: text => String(text ?? ''),
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/group-chats.js'), () => ({
            is_group_generating: false,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/openai.js'), () => ({
            getCurrentOpenAIPresetPromptOrder: () => [],
            Message: FakeMessage,
            TokenHandler: FakeTokenHandler,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/power-user.js'), () => ({
            power_user: { prompt_manager_drag_locked: false },
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/utils.js'), () => ({
            debounce: fn => fn,
            waitUntilCondition: waitUntilConditionMock,
            escapeHtml: str => String(str ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            uuidv4: () => 'uuid-test',
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/constants.js'), () => ({
            debounce_timeout: { relaxed: 0, quick: 0 },
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/templates.js'), () => ({
            renderTemplateAsync: renderTemplateMock,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/popup.js'), () => popupMock);
        await jest.unstable_mockModule(resolvePublic('scripts/i18n.js'), () => ({
            t: (strings, ...values) => (Array.isArray(strings)
                ? strings.reduce((out, part, idx) => out + part + (values[idx] ?? ''), '')
                : String(strings ?? '')),
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/RossAscends-mods.js'), () => ({
            isMobile: () => false,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/util/AccountStorage.js'), () => ({
            accountStorage: {
                getItem: key => (storage.has(key) ? storage.get(key) : null),
                setItem: (key, value) => storage.set(key, String(value)),
            },
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/prompt-token-counts.js'), () => ({
            createCommentOnlyContentCheck: () => () => false,
            getPromptDisplayTokenCounts: () => ({}),
            getPromptSourceTokenCounts: getPromptSourceTokenCountsMock,
            getRuntimePreparedPromptContent: () => null,
            mergePromptTokenCounts: (source, runtime) => ({ ...source, ...runtime }),
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/prompt-manager-marker-preview.js'), () => ({
            getRenderedMarkerPrompt: () => '',
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/prompt-manager-order.js'), () => ({
            reorderPromptOrder: order => order,
        }));
        await jest.unstable_mockModule(resolvePublic('scripts/prompt-variable-cleanup.js'), () => ({
            clearPromptSetVariables: jest.fn(),
        }));

        const { PromptManager } = await import('../../public/scripts/PromptManager.js');
        return {
            PromptManager,
            mocks: { popup: popupMock },
            waitUntilConditionMock,
            getPromptSourceTokenCountsMock,
            renderTemplateMock,
        };
    }

    function mountPromptManagerDom() {
        document.body.innerHTML = `
            <input id="openai_max_context" type="number" value="4096" />
            <input id="openai_max_tokens" type="number" value="256" />
            <textarea id="main_prompt_quick_edit_textarea"></textarea>
            <textarea id="nsfw_prompt_quick_edit_textarea"></textarea>
            <textarea id="jailbreak_prompt_quick_edit_textarea"></textarea>
            <div id="quick-edit-container"></div>
            <div class="sb-shell-panel sb-shell-panel-active">
                <div class="sb-shell-panel-scroller">
                    <div id="completion_prompt_manager">
                        <ul id="completion_prompt_manager_list"></ul>
                    </div>
                </div>
            </div>
            <div class="sb-shell-scroller">
                <div id="completion_prompt_manager_popup" style="display:none">
                    <div id="completion_prompt_manager_popup_tabs"></div>
                    <div id="completion_prompt_manager_popup_edit">
                        <input id="completion_prompt_manager_popup_entry_form_name" value="" />
                        <select id="completion_prompt_manager_popup_entry_form_role"><option value="system">system</option></select>
                        <textarea id="completion_prompt_manager_popup_entry_form_prompt">Prompt text</textarea>
                        <div id="completion_prompt_manager_depth_block"><input id="completion_prompt_manager_popup_entry_form_injection_depth" value="4" /></div>
                        <div id="completion_prompt_manager_order_block"><input id="completion_prompt_manager_popup_entry_form_injection_order" value="100" /></div>
                        <select id="completion_prompt_manager_popup_entry_form_injection_position"><option value="0">0</option></select>
                        <div id="completion_prompt_manager_forbid_overrides_block"><input id="completion_prompt_manager_popup_entry_form_forbid_overrides" type="checkbox" /></div>
                        <select id="completion_prompt_manager_popup_entry_form_injection_trigger"></select>
                        <div id="completion_prompt_manager_popup_entry_source_block"><span id="completion_prompt_manager_popup_entry_source"></span></div>
                        <button id="completion_prompt_manager_popup_entry_form_save" type="button"></button>
                        <button id="completion_prompt_manager_popup_entry_form_reset" type="button"></button>
                        <button id="completion_prompt_manager_popup_entry_form_close" type="button"></button>
                    </div>
                    <div id="completion_prompt_manager_popup_inspect">
                        <div id="completion_prompt_manager_popup_entry_form_inspect_list"></div>
                        <button id="completion_prompt_manager_popup_inspect_close_button" type="button"></button>
                    </div>
                    <div id="completion_prompt_manager_popup_preview">
                        <button id="completion_prompt_manager_popup_preview_close_button" type="button"></button>
                    </div>
                    <button id="completion_prompt_manager_popup_close_button" type="button"></button>
                </div>
            </div>
        `;
        document.querySelector('.sb-shell-panel-scroller').scrollTo = jest.fn();
    }

    function createManager(PromptManager, { strategy = 'global', prompts, promptOrder } = {}) {
        const manager = new PromptManager();
        manager.init({
            prefix: 'completion_',
            containerIdentifier: 'completion_prompt_manager',
            listIdentifier: 'completion_prompt_manager_list',
            promptOrder: { strategy, dummyId: 100001 },
            warningTokenThreshold: 1500,
            dangerTokenThreshold: 500,
            defaultPrompts: {},
            version: 1,
        }, {
            prompts: prompts ?? [
                { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Hello', system_prompt: true, marker: false },
                { identifier: 'custom-1', name: 'Custom 1', role: 'system', content: 'Body 1', system_prompt: false, marker: false },
                { identifier: 'custom-2', name: 'Custom 2', role: 'system', content: 'Body 2', system_prompt: false, marker: false },
            ],
            prompt_order: promptOrder ?? [
                {
                    character_id: 100001,
                    order: [
                        { identifier: 'main', enabled: true },
                        { identifier: 'custom-1', enabled: true },
                        { identifier: 'custom-2', enabled: true },
                    ],
                },
            ],
            openai_max_context: 4096,
            openai_max_tokens: 256,
        });
        manager.activeCharacter = { id: 100001, name: 'TestChar' };
        manager.tokenHandler = {
            getCounts: () => ({}),
            getTotal: () => 0,
            resetCounts: () => {},
            countUntrackedAsync: async () => 12,
        };
        manager.saveServiceSettings = jest.fn(async () => {});
        manager.tryGenerate = jest.fn(async () => {});
        manager.updatePromptPreview = jest.fn();
        return manager;
    }

    test('createQuickEdit, loadMessagesIntoInspectForm, and renderPromptManager prevent stored XSS', async () => {
        const { PromptManager } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        const hostileId = '"><img src=x onerror=alert(1) data-xss="id">';
        const hostileContent = '</textarea><img src=x onerror=alert(1) data-xss="content">';
        const manager = createManager(PromptManager, {
            prompts: [
                { identifier: 'main', name: 'Main', role: 'system', content: 'safe', system_prompt: true, marker: false },
                { identifier: 'nsfw', name: 'NSFW', role: 'system', content: '', system_prompt: true, marker: false },
                { identifier: 'jailbreak', name: 'JB', role: 'system', content: '', system_prompt: true, marker: false },
                { identifier: 'quick-xss', name: 'Quick', role: 'system', content: hostileContent, system_prompt: false, marker: false },
                { identifier: hostileId, name: 'Hostile', role: 'system', content: 'safe', system_prompt: false, marker: false },
            ],
        });

        manager.createQuickEdit('quick-xss', '<img src=x onerror=alert(1) data-xss="title">');
        const quickContainer = document.getElementById('quick-edit-container');
        expect(quickContainer.querySelector('[data-xss]')).toBeNull();
        expect(quickContainer.querySelector('img')).toBeNull();
        expect(quickContainer.querySelector('textarea').value).toBe(hostileContent);

        manager.loadMessagesIntoInspectForm({
            getCollection: () => [{
                displayName: '<b>Title</b>',
                role: '<img src=x onerror=alert(1) data-xss="role">',
                content: '<script>alert(1)</script>',
                getTokens: () => 42,
            }],
        });
        const inspectList = document.getElementById('completion_prompt_manager_popup_entry_form_inspect_list');
        expect(inspectList.querySelector('img')).toBeNull();
        expect(inspectList.querySelector('script')).toBeNull();
        expect(inspectList.querySelector('span').textContent).toContain('Role: <img src=x onerror=alert(1) data-xss="role">');

        await manager.renderPromptManager(manager.renderRequestId);
        const footerSelect = document.getElementById('completion_prompt_manager_footer_append_prompt');
        expect(document.getElementById('completion_prompt_manager').querySelector('img')).toBeNull();
        expect(Array.from(footerSelect.querySelectorAll('option')).map(o => o.value)).toContain(hostileId);
    });

    test('import truncates trailing prompt_order entries when importing a shorter order', async () => {
        const { PromptManager } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        globalThis.toastr = { warning: jest.fn(), success: jest.fn() };
        const manager = createManager(PromptManager, {
            promptOrder: [{
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'custom-1', enabled: true },
                    { identifier: 'custom-2', enabled: true },
                    { identifier: 'trailing-a', enabled: true },
                    { identifier: 'trailing-b', enabled: false },
                ],
            }],
        });
        const originalRef = manager.getPromptOrderForCharacter({ id: 100001 });

        manager.import({
            version: 1,
            type: 'global',
            data: {
                prompts: [{ identifier: 'imported', name: 'Imported', role: 'system', content: 'New', system_prompt: false, marker: false }],
                prompt_order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'imported', enabled: true },
                ],
            },
        });

        expect(manager.getPromptOrderForCharacter({ id: 100001 })).toBe(originalRef);
        expect(originalRef).toEqual([
            { identifier: 'main', enabled: true },
            { identifier: 'imported', enabled: true },
        ]);

        const charManager = createManager(PromptManager, {
            strategy: 'character',
            promptOrder: [{
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'custom-1', enabled: true },
                    { identifier: 'trailing-c', enabled: false },
                ],
            }],
        });
        charManager.import({
            version: 1,
            type: 'character',
            data: {
                prompts: [],
                prompt_order: [{ identifier: 'main', enabled: true }],
            },
        });
        expect(charManager.getPromptOrderForCharacter(charManager.activeCharacter)).toEqual([
            { identifier: 'main', enabled: true },
        ]);
    });

    test('showPopup cancels 240ms focus and 250ms mobile scroll timers on hidePopup and area switches', async () => {
        jest.useFakeTimers();
        const { PromptManager } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        window.matchMedia = query => ({
            matches: query === '(max-width: 768px)',
            addEventListener: () => {},
            removeEventListener: () => {},
        });
        const resetEvents = [];
        const onReset = () => resetEvents.push(true);
        window.addEventListener('sb-mobile-viewport-reset', onReset);

        try {
            const manager = createManager(PromptManager);
            manager.isDesktopSplitLayout = () => false;

            const textarea = document.getElementById('completion_prompt_manager_popup_entry_form_prompt');
            const previewClose = document.getElementById('completion_prompt_manager_popup_preview_close_button');

            manager.showPopup('edit');
            manager.hidePopup();
            resetEvents.length = 0;
            document.body.focus();
            jest.advanceTimersByTime(300);

            expect(document.activeElement).not.toBe(textarea);
            expect(resetEvents).toHaveLength(0);

            manager.showPopup('edit');
            manager.showPopup('preview');
            jest.advanceTimersByTime(240);
            expect(document.activeElement).toBe(previewClose);
            expect(document.activeElement).not.toBe(textarea);
        } finally {
            window.removeEventListener('sb-mobile-viewport-reset', onReset);
        }
    });

    test('render coalesces overlapping waitUntilCondition pollers, re-checks hidden surface after wait, and catches tryGenerate rejections', async () => {
        const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        let resolveWait;
        const { PromptManager, waitUntilConditionMock } = await loadPromptManagerRuntime({
            waitImpl: () => new Promise(resolve => { resolveWait = resolve; }),
        });
        mountPromptManagerDom();
        const manager = createManager(PromptManager);

        manager.render(true);
        manager.render(true);
        manager.render(true);
        expect(waitUntilConditionMock).toHaveBeenCalledTimes(1);

        document.querySelector('.sb-shell-panel').classList.remove('sb-shell-panel-active');
        resolveWait(true);
        await flushTimersAndMicrotasks();

        expect(manager.tryGenerate).not.toHaveBeenCalled();
        expect(manager.pendingDeferredRender).toEqual({ afterTryGenerate: true });

        document.querySelector('.sb-shell-panel').classList.add('sb-shell-panel-active');
        const unhandled = [];
        const onUnhandled = reason => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            waitUntilConditionMock.mockImplementation(async () => true);
            manager.tryGenerate = jest.fn(async () => { throw new Error('dry-run failed'); });
            const renderPmSpy = jest.spyOn(manager, 'renderPromptManager');

            manager.flushDeferredRender({ force: false });
            await flushTimersAndMicrotasks();

            expect(manager.tryGenerate).toHaveBeenCalledTimes(1);
            expect(renderPmSpy).toHaveBeenCalledTimes(1);
            expect(consoleErrorSpy).toHaveBeenCalled();
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });

    test('populateSourcePromptTokenCounts passes normal generationType and discards stale async writes', async () => {
        const deferreds = [];
        const { PromptManager, getPromptSourceTokenCountsMock } = await loadPromptManagerRuntime({
            sourceTokenCountsImpl: (prompts) => new Promise(resolve => {
                deferreds.push({ prompts, resolve });
            }),
        });
        mountPromptManagerDom();
        const manager = createManager(PromptManager, {
            prompts: [
                { identifier: 'normal-scoped', name: 'Normal Scoped', role: 'system', content: 'Normal text', injection_trigger: ['normal'], system_prompt: false, marker: false },
                { identifier: 'impersonate-only', name: 'Impersonate Only', role: 'system', content: 'Imp text', injection_trigger: ['impersonate'], system_prompt: false, marker: false },
            ],
            promptOrder: [{
                character_id: 100001,
                order: [
                    { identifier: 'normal-scoped', enabled: true },
                    { identifier: 'impersonate-only', enabled: true },
                ],
            }],
        });

        manager.renderRequestId = 1;
        const slowFirstPass = manager.populateSourcePromptTokenCounts(1);
        expect(getPromptSourceTokenCountsMock).toHaveBeenCalledTimes(1);
        expect(deferreds[0].prompts.map(p => p.identifier)).toEqual(['normal-scoped']);

        manager.renderRequestId = 2;
        const fastSecondPass = manager.populateSourcePromptTokenCounts(2);
        deferreds[1].resolve({ 'normal-scoped': 99 });
        await fastSecondPass;
        expect(manager.sourcePromptTokenCounts).toEqual({ 'normal-scoped': 99 });
        expect(manager.sourcePromptTokenUsage).toBe(99);

        deferreds[0].resolve({ 'normal-scoped': 1 });
        await slowFirstPass;
        expect(manager.sourcePromptTokenCounts).toEqual({ 'normal-scoped': 99 });
        expect(manager.sourcePromptTokenUsage).toBe(99);
    });

    test('handleDeletePrompt captures selection before dialog, awaits confirmation, getPromptIndexById returns null when missing, handleToggle guards null, and sortable destroys before re-init', async () => {
        const { PromptManager, mocks } = await loadPromptManagerRuntime();
        mountPromptManagerDom();
        const manager = createManager(PromptManager);

        expect(manager.getPromptIndexById('main')).toBe(0);
        expect(manager.getPromptIndexById('does-not-exist')).toBeNull();

        const runtimeRow = document.createElement('li');
        runtimeRow.className = 'completion_prompt_manager_prompt';
        runtimeRow.dataset.pmIdentifier = 'missing-entry';
        const toggleButton = document.createElement('span');
        runtimeRow.append(toggleButton);
        document.body.append(runtimeRow);
        expect(() => manager.handleToggle({ target: toggleButton, preventDefault: () => {}, stopPropagation: () => {} })).not.toThrow();

        const sortableCalls = [];
        globalThis.$.fn.sortable = function (arg) {
            sortableCalls.push(arg);
            if (arg === 'destroy') {
                this.removeData('ui-sortable').removeClass('ui-sortable');
            } else if (typeof arg === 'object') {
                this.data('ui-sortable', { active: true }).addClass('ui-sortable');
            }
            return this;
        };
        await manager.renderPromptManager(manager.renderRequestId);
        manager.makeDraggable();
        expect(sortableCalls.map(arg => (typeof arg === 'object' ? 'init' : arg))).toEqual(['init', 'enable']);

        sortableCalls.length = 0;
        manager.makeDraggable();
        expect(sortableCalls.map(arg => (typeof arg === 'object' ? 'init' : arg))).toEqual(['destroy', 'init', 'enable']);

        sortableCalls.length = 0;
        await manager.renderPromptManager(manager.renderRequestId);
        expect(sortableCalls).toEqual(['destroy']);

        const select = document.getElementById('completion_prompt_manager_footer_append_prompt');
        select.value = 'custom-1';
        let resolveConfirm;
        mocks.popup.Popup.show.confirm.mockImplementationOnce(() => new Promise(resolve => { resolveConfirm = resolve; }));

        let deleteResolved = false;
        const deleting = manager.handleDeletePrompt().then(result => {
            deleteResolved = true;
            return result;
        });
        await flushMicrotasks();
        expect(deleteResolved).toBe(false);

        select.value = 'custom-2';
        resolveConfirm(1);
        await expect(deleting).resolves.toBe(true);
        expect(manager.getPromptById('custom-1')).toBeNull();
        expect(manager.getPromptById('custom-2')).not.toBeNull();
    });
});
