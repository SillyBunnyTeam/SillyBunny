/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest test.each tables are not Playwright tests. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createGroupSpeakerControls, createGroupTurnRouting, getGroupEnabledMembers } from '../../../public/scripts/group-turn-routing.js';
import { createGroupChatsRuntime } from '../../support/util/group-chats-sandbox.js';
import { importScriptModule } from '../../support/util/script-harness.js';

if (typeof globalThis.$ !== 'function') {
    (0, eval)(readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8'));
}

const members = new Map([['alice.png', 0], ['bob.png', 1], ['carol.png', 2]]);
const resolveMember = avatar => members.get(avatar) ?? -1;

afterEach(() => {
    jest.restoreAllMocks();
    if (typeof globalThis.$ === 'function') {
        globalThis.$(document).off('click', '#wand_group_speaker_controls');
    }
    document.body.replaceChildren();
    document.body.className = '';
});

/**
 * An open group chat whose scope the test can change, with one routing owner that logs every event it receives.
 * `react` runs after each event is logged, as the owner's own handling would.
 */
function createRouting({ plan = () => ({ avatars: ['alice.png'], isCurrent: () => true }), react = () => {} } = {}) {
    const chat = [];
    let scope = { groupId: 'group-1', chatId: 'chat-1', strategy: 0, chat };
    const routing = createGroupTurnRouting({ getScope: () => scope });
    const context = {
        routing,
        chat,
        events: [],
        plans: [],
        setScope: changes => { scope = changes && { ...scope, ...changes }; },
        types: () => context.events.map(event => event.type),
    };
    context.owner = {
        ownerId: 'test-router',
        groupId: 'group-1',
        chatId: 'chat-1',
        plan: input => {
            context.plans.push(input);
            return plan(input);
        },
        onEvent: event => {
            context.events.push(event);
            react(event, context);
        },
    };
    context.lease = routing.api.acquire(context.owner);
    return context;
}

/**
 * Starts a turn, plans it and acknowledges the user message, as the host does before the first reply.
 */
function startPlannedTurn(routing) {
    const turn = routing.startTurn({ turnId: 1, text: 'Hello' });
    turn.plan(resolveMember);
    turn.acknowledge();
    return turn;
}

const twoSpeakers = () => ({ avatars: ['alice.png', 'bob.png'], isCurrent: () => true });

describe('group speaker controls and greetings', () => {
    const defaultCharacters = () => [
        { avatar: 'alice.png', name: 'Alice', first_mes: 'Hi from Alice', data: { alternate_greetings: ['Alt Alice'] } },
        { avatar: 'bob.png', name: 'Bob', first_mes: '', data: { alternate_greetings: [] } },
        { avatar: 'carol.png', name: 'Carol', first_mes: 'Hi from Carol', data: {} },
    ];
    const openGroup = { id: 'group-1', members: ['alice.png', 'bob.png', 'carol.png', 'ghost.png'], disabled_members: ['carol.png'] };
    const eventTypes = {
        GROUP_SPEAKER_SELECTION_CHANGED: 'group_speaker_selection_changed',
        CHARACTER_FIRST_MESSAGE_SELECTED: 'character_first_message_selected',
        MESSAGE_RECEIVED: 'message_received',
        CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
    };

    function mountControlsDom() {
        document.body.innerHTML = `
            <div id="group_speaker_controls" class="group_speaker_controls displayNone">
                <div id="group_typing_indicator" class="group_typing_indicator displayNone"></div>
                <div class="group_speaker_list"></div>
                <button id="group_add_greeting" type="button">Add New Greeting</button>
                <button id="group_speaker_now" type="button">Speak Now</button>
                <button id="group_speaker_hide" type="button">Hide</button>
            </div>
            <button id="wand_group_speaker_controls" type="button"></button>
        `;
    }

    function createControls({
        group = openGroup,
        groupId = 'group-1',
        characters = defaultCharacters(),
        chat = [],
        generation = 1,
        onEvent = null,
        formatGreeting = text => text,
    } = {}) {
        let currentGroup = group;
        let currentGroupId = groupId;
        let currentGeneration = generation;
        const events = [];
        const changes = [];
        const store = new Map();
        const toastr = { warning: jest.fn() };
        const saveGroupChat = jest.fn(async () => true);
        const printMessages = jest.fn(async () => {});
        const generateForMember = jest.fn();

        const controls = createGroupSpeakerControls({
            getSelectedGroupId: () => currentGroupId,
            getOpenGroup: () => currentGroup,
            getCharacters: () => characters,
            getChat: () => chat,
            getChatGeneration: () => currentGeneration,
            getThumbnailUrl: avatarId => `/thumb/${avatarId}`,
            getMessageTimeStamp: () => '2026-12-13',
            formatGreeting,
            emitEvent: async (typeKey, ...args) => {
                const type = eventTypes[typeKey];
                events.push([type, ...args]);
                if (type === eventTypes.GROUP_SPEAKER_SELECTION_CHANGED) {
                    changes.push(args[0]);
                }
                if (onEvent) {
                    return onEvent(type, args, controls);
                }
            },
            getStorage: () => ({
                getItem: key => store.get(key) ?? null,
                setItem: (key, value) => store.set(key, value),
            }),
            saveGroupChat,
            printMessages,
            generateForMember,
            toastr,
            $: globalThis.$,
        });

        return {
            controls,
            chat,
            events,
            changes,
            store,
            toastr,
            saveGroupChat,
            printMessages,
            generateForMember,
            setGroup: next => { currentGroup = next; },
            setGroupId: next => { currentGroupId = next; },
            bumpGeneration: () => { currentGeneration += 1; },
        };
    }

    test('getGroupEnabledMembers excludes disabled members and handles missing groups', () => {
        expect(getGroupEnabledMembers(openGroup)).toEqual(['alice.png', 'bob.png', 'ghost.png']);
        expect(getGroupEnabledMembers(null)).toEqual([]);
        expect(getGroupEnabledMembers({})).toEqual([]);
    });

    test('starts with no pick', () => {
        expect(createControls().controls.getSelectedAvatar()).toBe('');
    });

    test('setSelectedAvatar applies an enabled member pick, is idempotent, and reports changes once', () => {
        const { controls, changes } = createControls();

        expect(controls.setSelectedAvatar('bob.png')).toBe(true);
        expect(controls.setSelectedAvatar('bob.png')).toBe(true);
        expect(controls.setSelectedAvatar('')).toBe(true);

        expect(changes).toEqual(['bob.png', '']);
        expect(controls.getSelectedAvatar()).toBe('');
    });

    test('the pick is stored before the change event runs, so a listener can pick again', () => {
        const seen = [];
        const { controls } = createControls({
            onEvent: (type, [avatar], ctrl) => {
                if (type !== eventTypes.GROUP_SPEAKER_SELECTION_CHANGED) return;
                seen.push([avatar, ctrl.getSelectedAvatar()]);
                if (avatar === '') ctrl.setSelectedAvatar('bob.png');
            },
        });
        controls.setSelectedAvatar('alice.png');

        controls.clearSelection('alice.png');

        expect(seen).toEqual([['alice.png', 'alice.png'], ['', ''], ['bob.png', 'bob.png']]);
        expect(controls.getSelectedAvatar()).toBe('bob.png');
    });

    test.each([
        ['an avatar that is not a string', 7, openGroup],
        ['a muted member', 'carol.png', openGroup],
        ['an avatar from outside the group', 'dave.png', openGroup],
        ['a member whose character is gone', 'ghost.png', openGroup],
        ['any avatar when no group is open', 'alice.png', null],
    ])('setSelectedAvatar refuses %s and keeps the pick', (_name, avatar, group) => {
        const { controls, changes, setGroup } = createControls();
        controls.setSelectedAvatar('alice.png');
        setGroup(group);

        expect(controls.setSelectedAvatar(avatar)).toBe(false);

        expect(controls.getSelectedAvatar()).toBe('alice.png');
        expect(changes).toEqual(['alice.png']);
    });

    test('setSelectedAvatar clears the pick with an empty string even when no group is open', () => {
        const { controls, changes, setGroup } = createControls();
        controls.setSelectedAvatar('alice.png');
        setGroup(null);

        expect(controls.setSelectedAvatar('')).toBe(true);

        expect(controls.getSelectedAvatar()).toBe('');
        expect(changes).toEqual(['alice.png', '']);
    });

    test('getSelectedChid returns -1 without a pick, resolves an enabled pick, drops a muted pick, and keeps a ghost pick', () => {
        const { controls, changes } = createControls();
        expect(controls.getSelectedChid(openGroup)).toBe(-1);

        controls.setSelectedAvatar('bob.png');
        expect(controls.getSelectedChid(openGroup)).toBe(1);

        const mutedBobGroup = { ...openGroup, disabled_members: ['carol.png', 'bob.png'] };
        expect(controls.getSelectedChid(mutedBobGroup)).toBe(-1);
        expect(controls.getSelectedAvatar()).toBe('');
        expect(changes).toEqual(['bob.png', '']);

        const removable = [{ avatar: 'alice.png', name: 'Alice', first_mes: '' }];
        const { controls: dropCharControls, changes: dropChanges } = createControls({
            group: openGroup,
            characters: removable,
        });
        dropCharControls.setSelectedAvatar('alice.png');
        removable.length = 0;

        expect(dropCharControls.getSelectedChid(openGroup)).toBe(-1);
        expect(dropCharControls.getSelectedAvatar()).toBe('alice.png');
        expect(dropChanges).toEqual(['alice.png']);
    });

    test('clearSelection respects expectedAvatar so a mid-reply repick is preserved', () => {
        const { controls, changes } = createControls();
        controls.setSelectedAvatar('bob.png');

        controls.clearSelection('alice.png');
        expect(controls.getSelectedAvatar()).toBe('bob.png');
        expect(changes).toEqual(['bob.png']);

        controls.clearSelection('bob.png');
        expect(controls.getSelectedAvatar()).toBe('');
        expect(changes).toEqual(['bob.png', '']);
    });

    test('seedFreshGreeting prefers the selected speaker, formats extension output into swipe 0, and emits events on demand', async () => {
        const { controls, chat, events } = createControls({
            formatGreeting: text => (text ? `[rx:${text}]` : ''),
            onEvent: (type, [args]) => {
                if (type === eventTypes.CHARACTER_FIRST_MESSAGE_SELECTED && args.character.avatar === 'alice.png') {
                    args.output = 'Override Alice';
                }
            },
        });
        controls.setSelectedAvatar('bob.png');

        const result = await controls.seedFreshGreeting(openGroup);

        expect(result.aborted).toBe(false);
        expect(result.messageId).toBe(0);
        expect(chat).toHaveLength(1);
        expect(chat[0].original_avatar).toBe('alice.png');
        expect(chat[0].mes).toBe('[rx:Override Alice]');
        expect(chat[0].swipes).toEqual(['[rx:Override Alice]', '[rx:Alt Alice]']);
        expect(events.filter(([t]) => t === eventTypes.CHARACTER_FIRST_MESSAGE_SELECTED).map(([, a]) => a.character.avatar))
            .toEqual(['bob.png', 'alice.png']);
        expect(events.filter(([t]) => t === eventTypes.MESSAGE_RECEIVED)).toHaveLength(0);

        await result.emitEvents();
        expect(events.slice(-2)).toEqual([
            [eventTypes.MESSAGE_RECEIVED, 0, 'first_message'],
            [eventTypes.CHARACTER_MESSAGE_RENDERED, 0, 'first_message'],
        ]);
    });

    test('seedFreshGreeting returns aborted when the chat changes while an extension holds the greeting event', async () => {
        let bump = null;
        const ctx = createControls({
            characters: [{ avatar: 'bob.png', name: 'Bob', first_mes: '', data: {} }],
            group: { id: 'group-1', members: ['bob.png'], disabled_members: [] },
            onEvent: type => {
                if (type === eventTypes.CHARACTER_FIRST_MESSAGE_SELECTED) {
                    bump();
                }
            },
        });
        bump = ctx.bumpGeneration;

        const result = await ctx.controls.seedFreshGreeting({ id: 'group-1', members: ['bob.png'], disabled_members: [] });

        expect(result.aborted).toBe(true);
        expect(ctx.chat).toHaveLength(0);
    });

    test('DOM update, hide/restore persistence, typing indicator, and Shift+click wire through init()', () => {
        mountControlsDom();
        const { controls, store, generateForMember } = createControls();
        controls.init();
        controls.update();

        const chips = document.querySelectorAll('.group_speaker_avatar');
        expect(chips).toHaveLength(2);
        expect(chips[0].getAttribute('title')).toBe('Alice: Speak Next / Now');
        expect(chips[0].getAttribute('aria-pressed')).toBe('false');

        globalThis.$(chips[1]).trigger(globalThis.$.Event('click', { shiftKey: true }));
        expect(controls.getSelectedAvatar()).toBe('bob.png');
        expect(chips[1].getAttribute('aria-pressed')).toBe('true');
        expect(generateForMember).toHaveBeenCalledWith(1);

        controls.setTyping('Bob');
        expect(document.getElementById('group_typing_indicator').textContent).toBe('Bob is typing...');
        expect(document.getElementById('group_speaker_controls').classList.contains('is-typing')).toBe(true);

        globalThis.$('#group_speaker_hide').trigger('click');
        expect(store.get('GroupSpeakerControlsHidden')).toBe('true');
        expect(document.body.classList.contains('groupSpeakerControlsHidden')).toBe(true);
        expect(document.getElementById('group_speaker_controls').classList.contains('displayNone')).toBe(true);

        globalThis.$('#wand_group_speaker_controls').trigger('click');
        expect(store.get('GroupSpeakerControlsHidden')).toBe('false');
        expect(document.body.classList.contains('groupSpeakerControlsHidden')).toBe(false);
        expect(document.getElementById('group_speaker_controls').classList.contains('displayNone')).toBe(false);
    });

    test('Add New Greeting warns when unselected or empty, saves and emits when valid, and ignores overlapping clicks', async () => {
        mountControlsDom();
        let releaseEvent = null;
        const { controls, chat, events, toastr, saveGroupChat, printMessages } = createControls({
            onEvent: type => {
                if (type === eventTypes.CHARACTER_FIRST_MESSAGE_SELECTED) {
                    return new Promise(resolve => { releaseEvent = resolve; });
                }
            },
        });
        controls.init();
        controls.update();

        globalThis.$('#group_add_greeting').trigger('click');
        expect(toastr.warning).toHaveBeenCalledWith('Pick a group member first');

        controls.setSelectedAvatar('alice.png');
        globalThis.$('#group_add_greeting').trigger('click');
        globalThis.$('#group_add_greeting').trigger('click');
        expect(events.filter(([t]) => t === eventTypes.CHARACTER_FIRST_MESSAGE_SELECTED)).toHaveLength(1);

        releaseEvent();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(chat).toHaveLength(1);
        expect(saveGroupChat).toHaveBeenCalledWith('group-1');
        expect(printMessages).toHaveBeenCalledTimes(1);
        expect(events.slice(-2)).toEqual([
            [eventTypes.MESSAGE_RECEIVED, 0, 'first_message'],
            [eventTypes.CHARACTER_MESSAGE_RENDERED, 0, 'first_message'],
        ]);
    });

    test('Speak Now warns when unselected and triggers forced generation for a selected member', () => {
        mountControlsDom();
        const { controls, toastr, generateForMember } = createControls();
        controls.init();
        controls.update();

        globalThis.$('#group_speaker_now').trigger('click');
        expect(toastr.warning).toHaveBeenCalledWith('Pick a group member first');
        expect(generateForMember).not.toHaveBeenCalled();

        controls.setSelectedAvatar('bob.png');
        globalThis.$('#group_speaker_now').trigger('click');
        expect(generateForMember).toHaveBeenCalledWith(1);
    });

    test('Add New Greeting clears a muted pick and warns when the selected member has no greeting', async () => {
        mountControlsDom();
        const { controls, setGroup, toastr, chat } = createControls();
        controls.init();
        controls.update();

        controls.setSelectedAvatar('bob.png');
        globalThis.$('#group_add_greeting').trigger('click');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(toastr.warning).toHaveBeenCalledWith('Selected group member has no greeting');
        expect(chat).toHaveLength(0);

        setGroup({ ...openGroup, disabled_members: ['carol.png', 'bob.png'] });
        globalThis.$('#group_add_greeting').trigger('click');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(controls.getSelectedAvatar()).toBe('');
        expect(toastr.warning).toHaveBeenCalledWith('Pick a group member first');
    });

    test('seedFreshGreeting promotes the first alternate greeting when first_mes is empty and handles no-greeting groups without aborting', async () => {
        const altGroup = { id: 'group-1', members: ['alt.png'], disabled_members: [] };
        const altCtx = createControls({
            group: altGroup,
            characters: [{ avatar: 'alt.png', name: 'Alt', first_mes: '', data: { alternate_greetings: ['Alt One', 'Alt Two'] } }],
        });
        const altResult = await altCtx.controls.seedFreshGreeting(altGroup);
        expect(altResult.aborted).toBe(false);
        expect(altCtx.chat[0].mes).toBe('Alt One');
        expect(altCtx.chat[0].swipes).toEqual(['Alt One', 'Alt Two']);

        const emptyGroup = { id: 'group-1', members: ['bob.png'], disabled_members: [] };
        const emptyCtx = createControls({
            group: emptyGroup,
            characters: [{ avatar: 'bob.png', name: 'Bob', first_mes: '', data: {} }],
        });
        const emptyResult = await emptyCtx.controls.seedFreshGreeting(emptyGroup);
        expect(emptyResult.aborted).toBe(false);
        expect(emptyResult.messageId).toBe(-1);
        expect(emptyCtx.chat).toHaveLength(0);
        const eventCountBefore = emptyCtx.events.length;
        await emptyResult.emitEvents();
        expect(emptyCtx.events).toHaveLength(eventCountBefore);
    });

    test('update resets selection, typing indicator, and render cache when the group becomes unavailable', () => {
        mountControlsDom();
        const { controls, setGroup } = createControls();
        controls.init();
        controls.setSelectedAvatar('alice.png');
        controls.setTyping('Alice');

        setGroup(null);
        controls.update();

        expect(controls.getSelectedAvatar()).toBe('');
        expect(document.getElementById('group_speaker_controls').classList.contains('displayNone')).toBe(true);
        expect(document.getElementById('group_speaker_controls').classList.contains('is-typing')).toBe(false);
        expect(document.getElementById('group_typing_indicator').textContent).toBe('');

        // Reopening the same group must rebuild chips cleanly because avatarRenderKey was cleared.
        setGroup(openGroup);
        document.querySelector('.group_speaker_list').replaceChildren();
        controls.update();
        expect(document.querySelectorAll('.group_speaker_avatar')).toHaveLength(2);
    });

    test('circular ESM evaluation via script.js resolves eventSource, event_types, and accountStorage lazily', async () => {
        const loaded = await importScriptModule({
            keepReal: ['scripts/group-chats.js'],
            fetch: jest.fn(async () => ({ ok: true, json: async () => [], text: async () => '[]' })),
            dom: `
                <div id="group_speaker_controls" class="group_speaker_controls displayNone">
                    <div id="group_typing_indicator" class="group_typing_indicator displayNone"></div>
                    <div class="group_speaker_list"></div>
                </div>
            `,
            mocks: {
                'scripts/sillybunny-action-menu.js': { openActionMenu: jest.fn() },
                'scripts/sillybunny-editor/object-navigation.js': { objectNavigation: { navigate: jest.fn(async () => ({ ok: true })) } },
                // A strict group chat load rejects data that is not an array (upstream #6330). A tainted header is an
                // existing chat without messages, so the open seeds no greeting and renders nothing.
                'scripts/csrf-token-refresh.js': { fetchWithCsrfRetry: jest.fn(async () => ({ ok: true, json: async () => [{ chat_metadata: { tainted: true } }] })) },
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
        try {
            const groupChats = await import('../../../public/scripts/group-chats.js');
            const received = [];
            loaded.eventSource.on(loaded.script.event_types.GROUP_SPEAKER_SELECTION_CHANGED, avatar => received.push(avatar));
            loaded.script.characters.push({ avatar: 'alice.png', name: 'Alice', first_mes: 'Hi' });
            groupChats.groups.push({ id: 'g-1', chat_id: 'chat-1', members: ['alice.png'], disabled_members: [] });
            await groupChats.openGroupById('g-1', { switchMenu: false });

            expect(groupChats.setSelectedGroupSpeakerAvatar('alice.png')).toBe(true);
            expect(groupChats.getSelectedGroupSpeakerAvatar()).toBe('alice.png');
            expect(received).toContain('alice.png');
            expect(groupChats.setSelectedGroupSpeakerAvatar('')).toBe(true);
        } finally {
            loaded.cleanup();
        }
    });
});

describe('group turn routing leases', () => {
    test('offers version 1 of the contract as one frozen object', () => {
        const { routing } = createRouting();

        expect(routing.api.version).toBe(1);
        expect(typeof routing.api.acquire).toBe('function');
        expect(Object.isFrozen(routing.api)).toBe(true);
    });

    test('grants a lease on the open group chat that is current straight away', () => {
        const { lease, events } = createRouting();

        expect(lease).not.toBeNull();
        expect(lease.isCurrent()).toBe(true);
        expect(Object.isFrozen(lease)).toBe(true);
        expect(events).toEqual([]);
    });

    test('refuses a lease on another group or chat, or while another owner holds one', () => {
        const { routing, lease, owner } = createRouting();

        expect(routing.api.acquire({ ...owner, ownerId: 'other-router' })).toBeNull();
        lease.release('Done.');
        expect(routing.api.acquire({ ...owner, groupId: 'group-2' })).toBeNull();
        expect(routing.api.acquire({ ...owner, chatId: 'chat-2' })).toBeNull();
        expect(routing.api.acquire({ ...owner, ownerId: 'other-router' })?.isCurrent()).toBe(true);
    });

    test('refuses a lease when no group chat is open', () => {
        const { routing, lease, owner, setScope } = createRouting();
        lease.release('Done.');
        setScope(null);

        expect(routing.api.acquire(owner)).toBeNull();
    });

    test('rejects a request without an owner, a planner or an event handler', () => {
        const { routing, owner } = createRouting();

        expect(() => routing.api.acquire()).toThrow(TypeError);
        expect(() => routing.api.acquire({ ...owner, ownerId: '' })).toThrow(TypeError);
        expect(() => routing.api.acquire({ ...owner, plan: null })).toThrow(TypeError);
        expect(() => routing.api.acquire({ ...owner, onEvent: 'log' })).toThrow(TypeError);
    });

    test('a released lease is no longer current and starts no turns', () => {
        const { routing, lease, events } = createRouting();

        lease.release('Turned off.');

        expect(lease.isCurrent()).toBe(false);
        expect(routing.startTurn({ turnId: 1, text: 'Hello' })).toBeNull();
        expect(events).toEqual([]);
    });

    test.each([
        ['the open chat changes', { chatId: 'chat-2' }],
        ['another group is opened', { groupId: 'group-2' }],
        ['the group chat is closed', null],
        ['the group reply strategy changes', { strategy: 1 }],
    ])('revokes the lease when %s', (_, changes) => {
        const { routing, lease, events, setScope } = createRouting();

        setScope(changes);
        expect(lease.isCurrent()).toBe(false);
        expect(events).toEqual([]);
        routing.refresh();
        routing.refresh();

        expect(events).toEqual([{ type: 'revoked', reason: expect.any(String) }]);
        expect(events[0].reason).not.toBe('');
        expect(routing.startTurn({ turnId: 1, text: 'Hello' })).toBeNull();
    });

    test('a new owner can take over once the old lease is out of scope', () => {
        const { routing, owner, types, setScope } = createRouting();

        setScope({ chatId: 'chat-2' });
        const next = routing.api.acquire({ ...owner, ownerId: 'other-router', chatId: 'chat-2' });

        expect(next?.isCurrent()).toBe(true);
        expect(types()).toEqual(['revoked']);
    });

    test('an old lease cannot cancel or release the turn of the owner after it', () => {
        const { routing, lease, owner } = createRouting({ plan: twoSpeakers });
        lease.release('Done.');
        const next = routing.api.acquire({ ...owner, ownerId: 'other-router' });
        const turn = startPlannedTurn(routing);

        lease.cancel('Not mine to cancel.');
        lease.release('Not mine to release.');

        expect(next.isCurrent()).toBe(true);
        expect(turn.startReply('alice.png')).toBe(true);
    });
});

describe('routed turns', () => {
    test('reports each step of a planned turn to the owner in order', () => {
        const { routing, events, plans, chat, types } = createRouting({
            plan: () => ({ avatars: ['bob.png', 'alice.png'], isCurrent: () => true }),
        });

        const turn = routing.startTurn({ turnId: 7, text: 'Hello everyone' });
        expect(types()).toEqual(['turn-started']);
        const { requestId } = events[0];
        expect(requestId).toBeDefined();
        expect(events[0].turnId).toBe(7);

        expect(turn.plan(resolveMember)).toEqual([1, 0]);
        expect(plans).toEqual([{ requestId, turnId: 7, groupId: 'group-1', chatId: 'chat-1', chat, text: 'Hello everyone', addressed: { avatar: '', wholeGroup: false } }]);
        expect(plans[0].chat).toBe(chat);

        turn.acknowledge();
        expect(turn.startReply('bob.png')).toBe(true);
        expect(turn.finishReply('bob.png', 'success')).toBe(true);
        expect(turn.startReply('alice.png')).toBe(true);
        expect(turn.finishReply('alice.png', 'success')).toBe(true);
        turn.finish('success');

        expect(events.slice(1)).toEqual([
            { type: 'acknowledged', requestId, turnId: 7 },
            { type: 'reply-started', requestId, turnId: 7, avatar: 'bob.png' },
            { type: 'reply-completed', requestId, turnId: 7, avatar: 'bob.png', status: 'success' },
            { type: 'reply-started', requestId, turnId: 7, avatar: 'alice.png' },
            { type: 'reply-completed', requestId, turnId: 7, avatar: 'alice.png', status: 'success' },
            { type: 'finished', requestId, turnId: 7, status: 'success', reason: '' },
        ]);
    });

    test('gives every turn its own request id', () => {
        const { routing, events } = createRouting();

        routing.startTurn({ turnId: 1, text: 'One' }).finish('success');
        routing.startTurn({ turnId: 2, text: 'Two' }).finish('success');

        const [first, , second] = events;
        expect(first.requestId).not.toBe(second.requestId);
    });

    test('an empty plan is a turn without replies', () => {
        const { routing, types } = createRouting({ plan: () => ({ avatars: [], isCurrent: () => true }) });

        const turn = routing.startTurn({ turnId: 1, text: 'Just thinking out loud.' });

        expect(turn.plan(resolveMember)).toEqual([]);
        turn.acknowledge();
        turn.finish('success');
        expect(types()).toEqual(['turn-started', 'acknowledged', 'finished']);
    });

    test.each([
        ['declines', () => null],
        ['throws', () => { throw new Error('Planner broke.'); }],
        ['returns no list', () => ({ avatars: 'alice.png' })],
        ['names a card outside the group', () => ({ avatars: ['dave.png'] })],
        ['names a card twice', () => ({ avatars: ['alice.png', 'alice.png'] })],
        ['names something that is not a card', () => ({ avatars: [0] })],
    ])('hands the message back to native routing when the owner %s', (_, plan) => {
        const { routing, events, types } = createRouting({ plan });

        const turn = routing.startTurn({ turnId: 1, text: 'Hello' });

        expect(turn.plan(resolveMember)).toBeNull();
        expect(types()).toEqual(['turn-started', 'finished']);
        expect(events[1]).toMatchObject({ status: 'declined', reason: expect.any(String) });
        turn.acknowledge();
        turn.finish('success');
        expect(types()).toEqual(['turn-started', 'finished']);
    });

    test('a turn cancelled before planning goes to native routing without asking for a plan', () => {
        const { routing, plans, events, types } = createRouting({
            react: (event, { lease }) => {
                if (event.type === 'turn-started') lease.cancel('Busy elsewhere.');
            },
        });

        const turn = routing.startTurn({ turnId: 1, text: 'Hello' });

        expect(turn.plan(resolveMember)).toBeNull();
        expect(plans).toEqual([]);
        expect(types()).toEqual(['turn-started', 'finished']);
        expect(events.at(-1)).toMatchObject({ status: 'cancelled', reason: 'Busy elsewhere.' });
    });

    test('cancelling stops the turn before the next reply', () => {
        const { routing, lease, events, types } = createRouting({ plan: twoSpeakers });
        const turn = startPlannedTurn(routing);
        turn.startReply('alice.png');
        turn.finishReply('alice.png', 'success');

        lease.cancel('Changed my mind.');

        expect(turn.startReply('bob.png')).toBe(false);
        expect(lease.isCurrent()).toBe(true);
        expect(types()).toEqual(['turn-started', 'acknowledged', 'reply-started', 'reply-completed', 'finished']);
        expect(events.at(-1)).toMatchObject({ status: 'cancelled', reason: 'Changed my mind.' });
    });

    test('a plan that goes stale stops the turn before the next reply', () => {
        let current = true;
        const { routing, events } = createRouting({
            plan: () => ({ avatars: ['alice.png', 'bob.png'], isCurrent: () => current }),
        });
        const turn = startPlannedTurn(routing);
        turn.startReply('alice.png');
        turn.finishReply('alice.png', 'success');

        current = false;

        expect(turn.startReply('bob.png')).toBe(false);
        expect(events.at(-1)).toMatchObject({ type: 'finished', status: 'cancelled', reason: expect.any(String) });
    });

    test('releasing the lease mid-turn stops the remaining replies but still reports the end', () => {
        const { routing, lease, events } = createRouting({ plan: twoSpeakers });
        const turn = startPlannedTurn(routing);

        lease.release('Automatic replies turned off.');

        expect(turn.startReply('alice.png')).toBe(false);
        expect(events.at(-1)).toMatchObject({ type: 'finished', status: 'cancelled', reason: 'Automatic replies turned off.' });
    });

    test('revoking the lease mid-turn stops the remaining replies', () => {
        const { routing, events, setScope, types } = createRouting({ plan: twoSpeakers });
        const turn = startPlannedTurn(routing);

        setScope({ strategy: 2 });
        routing.refresh();

        expect(turn.startReply('alice.png')).toBe(false);
        expect(types()).toEqual(['turn-started', 'acknowledged', 'revoked', 'finished']);
        expect(events.at(-1)).toMatchObject({ status: 'cancelled', reason: events[2].reason });
    });

    test('a reply that was not saved ends the turn', () => {
        const { routing, events, types } = createRouting({ plan: twoSpeakers });
        const turn = startPlannedTurn(routing);
        turn.startReply('alice.png');

        expect(turn.finishReply('alice.png', 'failed')).toBe(false);
        expect(turn.startReply('bob.png')).toBe(false);
        expect(types()).toEqual(['turn-started', 'acknowledged', 'reply-started', 'reply-completed', 'finished']);
        expect(events.at(-2)).toMatchObject({ avatar: 'alice.png', status: 'failed' });
        expect(events.at(-1)).toMatchObject({ status: 'failed', reason: expect.any(String) });
    });

    test('ending a turn mid-reply closes the reply first, and only once', () => {
        const { routing, events, types } = createRouting();
        const turn = startPlannedTurn(routing);
        turn.startReply('alice.png');

        turn.finish('cancelled', 'Stopped.');
        turn.finish('failed');

        expect(types()).toEqual(['turn-started', 'acknowledged', 'reply-started', 'reply-completed', 'finished']);
        expect(events.at(-2)).toMatchObject({ avatar: 'alice.png', status: 'cancelled' });
        expect(events.at(-1)).toMatchObject({ status: 'cancelled', reason: 'Stopped.' });
    });

    test('an owner that throws while handling events never breaks the turn', () => {
        const { routing } = createRouting({
            react: () => { throw new Error('Owner broke.'); },
        });

        const turn = routing.startTurn({ turnId: 1, text: 'Hello' });

        expect(turn.plan(resolveMember)).toEqual([0]);
        expect(() => {
            turn.acknowledge();
            turn.startReply('alice.png');
            turn.finishReply('alice.png', 'success');
            turn.finish('success');
        }).not.toThrow();
    });
});

/**
 * A real group-chats.js runtime where a routing owner holds the lease. The owner's plan requests and
 * events go into the log next to the user message and each reply, so tests check exact call order.
 */
async function createRoutedGroupChat({ plan = () => ({ avatars: ['alice.png'], isCurrent: () => true }), react = () => {} } = {}) {
    const sandbox = await createGroupChatsRuntime();
    const { groupChats, log } = sandbox;
    const context = { ...sandbox, events: [], plans: [] };
    context.api = groupChats.groupTurnRoutingApi;
    context.lease = context.api.acquire({
        ownerId: 'test-router',
        groupId: 'group-1',
        chatId: 'chat-1',
        plan: input => {
            context.plans.push(input);
            log.push('plan');
            return plan(input);
        },
        onEvent: event => {
            context.events.push(event);
            log.push(event.avatar ? `${event.type} ${event.avatar}` : event.type);
            react(event, context);
        },
    });
    return context;
}

async function send(sandbox, text, params = {}) {
    sandbox.composer.value = text;
    return sandbox.groupChats.generateGroupWrapper(false, 'normal', params);
}

describe('group sends with a routing owner', () => {
    test('the owner plans who answers an ordinary message, and each reply waits for the one before it', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['bob.png', 'alice.png'], isCurrent: () => true }) });

        await send(sandbox, 'Hello everyone, how is Alice?');

        expect(sandbox.log).toEqual([
            'turn-started',
            'user message: Hello everyone, how is Alice?',
            'plan',
            'acknowledged',
            'reply-started bob.png',
            'normal reply by bob.png',
            'reply-completed bob.png',
            'reply-started alice.png',
            'normal reply by alice.png',
            'reply-completed alice.png',
            'finished',
        ]);
        expect(sandbox.plans[0]).toMatchObject({ groupId: 'group-1', chatId: 'chat-1', text: 'Hello everyone, how is Alice?' });
        expect(sandbox.plans[0].chat).toBe(sandbox.state.chat);
        expect(sandbox.events.filter(event => event.status).map(event => event.status)).toEqual(['success', 'success', 'success']);
        expect(sandbox.events.every(event => event.turnId === sandbox.groupChats.group_generation_id)).toBe(true);
    });

    test('the owner plans against a chat that already ends with the saved user message', async () => {
        const seen = [];
        const sandbox = await createRoutedGroupChat({
            plan: ({ chat }) => {
                seen.push({ ...chat.at(-1) });
                return { avatars: ['bob.png'], isCurrent: () => true };
            },
        });
        let saves = 0;
        sandbox.mocks.script.saveChatConditional.mockImplementation(async () => {
            saves++;
            return true;
        });

        await send(sandbox, 'Where did everyone go?');

        expect(seen).toEqual([{ name: 'User', mes: 'Where did everyone go?', is_user: true }]);
        expect(saves).toBe(1);
    });

    test.each([
        ['names a member', 'Alice, are you there?', { avatar: 'alice.png', wholeGroup: false }],
        ['addresses the whole group', 'Hello everyone.', { avatar: '', wholeGroup: true }],
        ['names a muted member only', 'Carol, are you there?', { avatar: '', wholeGroup: false }],
        ['addresses nobody', 'Nice weather.', { avatar: '', wholeGroup: false }],
    ])('the owner hears what native addressing found when a message %s, and its plan still answers', async (_, text, addressed) => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['bob.png'], isCurrent: () => true }) });

        await send(sandbox, text);

        expect(sandbox.plans[0].addressed).toEqual(addressed);
        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'bob.png' }]);
    });

    test('routed replies run without auto-continue or auto-swipe, which could add or redo a reply', async () => {
        const routed = await createRoutedGroupChat();
        await send(routed, 'Hello');

        const native = await createGroupChatsRuntime();
        await send(native, 'Hello');

        expect(routed.generationOptions[0]).toMatchObject({ suppressAutoContinue: true, suppressAutoSwipe: true });
        expect(native.generationOptions[0].suppressAutoContinue).toBeFalsy();
        expect(native.generationOptions[0].suppressAutoSwipe).toBeFalsy();
    });

    test('native routing answers when the owner declines', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => null });

        await send(sandbox, 'Alice, are you there?');

        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'alice.png' }]);
        expect(sandbox.events.map(event => event.type)).toEqual(['turn-started', 'finished']);
        expect(sandbox.events[1]).toMatchObject({ status: 'declined' });
    });

    test('native routing answers when the owner plans a muted member', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['carol.png'], isCurrent: () => true }) });

        await send(sandbox, 'Alice, are you there?');

        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'alice.png' }]);
        expect(sandbox.events.at(-1)).toMatchObject({ type: 'finished', status: 'declined' });
    });

    test('an empty plan saves the message without a reply', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: [], isCurrent: () => true }) });

        await send(sandbox, 'Just thinking out loud.');

        expect(sandbox.generations).toEqual([]);
        expect(sandbox.state.chat.at(-1)).toMatchObject({ is_user: true, mes: 'Just thinking out loud.' });
        expect(sandbox.events.map(event => event.type)).toEqual(['turn-started', 'acknowledged', 'finished']);
        expect(sandbox.events.at(-1).status).toBe('success');
    });

    test('the speaker bar pick answers instead of the plan, and the owner is not asked', async () => {
        const sandbox = await createRoutedGroupChat();
        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');

        await send(sandbox, 'Hello');

        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'bob.png' }]);
        expect(sandbox.events).toEqual([]);
        expect(sandbox.groupChats.getSelectedGroupSpeakerAvatar()).toBe('');
        expect(sandbox.lease.isCurrent()).toBe(true);
    });

    test.each([
        ['a forced speaker', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'normal', { force_chid: 1 })],
        ['forced speakers', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'normal', { force_chids: [1, 0] })],
        ['a swipe', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'swipe', {})],
        ['Continue', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'continue', {})],
        ['a regenerate generation', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'regenerate', {})],
        ['Regenerate with a draft in the composer', sandbox => sandbox.groupChats.regenerateGroup()],
        ['a quiet generation', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'quiet', { quiet_prompt: 'Summarize.' })],
        ['Impersonate', sandbox => sandbox.groupChats.generateGroupWrapper(false, 'impersonate', {})],
        ['auto mode', sandbox => sandbox.groupChats.generateGroupWrapper(true, 'normal', {})],
    ])('%s never starts a routed turn', async (_, generate) => {
        const sandbox = await createRoutedGroupChat();
        sandbox.composer.value = 'Hello';
        jest.spyOn(Math, 'random').mockReturnValue(0);

        await generate(sandbox);

        expect(sandbox.events).toEqual([]);
        expect(sandbox.plans).toEqual([]);
    });

    test('an empty send never starts a routed turn', async () => {
        const sandbox = await createRoutedGroupChat();

        await send(sandbox, '');

        expect(sandbox.events).toEqual([]);
    });

    test('with tool calling on, native routing answers and the owner hears why', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['bob.png'], isCurrent: () => true }) });
        sandbox.mocks.toolManager.canPerformToolCalls.mockReturnValue(true);

        await send(sandbox, 'Alice, are you there?');

        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'alice.png' }]);
        expect(sandbox.events.map(event => event.type)).toEqual(['turn-started', 'finished']);
        expect(sandbox.events[1]).toMatchObject({ status: 'declined', reason: expect.stringMatching(/tool/i) });
    });

    test.each([
        ['a planned member\'s model can call tools though the chat model cannot', 'plain-model', { 'bob.png': 'tool-model' }, 'declined',
            [{ type: 'normal', avatar: 'alice.png' }]],
        ['no planned member\'s model can call tools though the chat model can', 'tool-model', { 'alice.png': 'plain-model', 'bob.png': 'plain-model' }, 'success',
            [{ type: 'normal', avatar: 'bob.png' }, { type: 'normal', avatar: 'alice.png' }]],
    ])('tool calling is checked under each planned member\'s model override: %s', async (_, chatModel, memberModels, status, generations) => {
        jest.spyOn(console, 'debug').mockImplementation(() => {});
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['bob.png', 'alice.png'], isCurrent: () => true }) });
        sandbox.state.oai_settings.chat_completion_source = 'openai';
        sandbox.state.oai_settings.openai_model = chatModel;
        sandbox.groupChats.groups[0].member_models = memberModels;
        sandbox.mocks.toolManager.canPerformToolCalls.mockImplementation(() => sandbox.state.oai_settings.openai_model === 'tool-model');

        await send(sandbox, 'Alice, are you there?');

        expect(sandbox.events.at(-1)).toMatchObject({ type: 'finished', status });
        expect(sandbox.generations).toEqual(generations);
        expect(sandbox.state.oai_settings.openai_model).toBe(chatModel);
    });

    test('a routed turn whose message was not saved writes no replies', async () => {
        const sandbox = await createRoutedGroupChat();
        sandbox.mocks.script.saveChatConditional.mockResolvedValue(false);

        await send(sandbox, 'Hello');

        expect(sandbox.generations).toEqual([]);
        expect(sandbox.state.chat.at(-1)).toMatchObject({ is_user: true, mes: 'Hello' });
        expect(sandbox.events.map(event => event.type)).toEqual(['turn-started', 'finished']);
        expect(sandbox.events[1]).toMatchObject({ status: 'failed', reason: expect.stringMatching(/not saved/i) });
    });

    test('Stop ends the routed turn with the reply it interrupted', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['alice.png', 'bob.png'], isCurrent: () => true }) });
        const controller = new AbortController();
        const originalGenerate = sandbox.mocks.script.Generate.getMockImplementation();
        sandbox.mocks.script.Generate.mockImplementation(async (...args) => {
            await originalGenerate(...args);
            controller.abort();
        });

        await send(sandbox, 'Hello', { signal: controller.signal });

        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'alice.png' }]);
        expect(sandbox.events.slice(-2)).toMatchObject([
            { type: 'reply-completed', avatar: 'alice.png', status: 'cancelled' },
            { type: 'finished', status: 'cancelled' },
        ]);
    });

    test('a reply that was not saved ends the routed turn', async () => {
        const sandbox = await createRoutedGroupChat({ plan: () => ({ avatars: ['alice.png', 'bob.png'], isCurrent: () => true }) });
        sandbox.mocks.script.Generate.mockImplementation(async () => {});

        await send(sandbox, 'Hello');

        expect(sandbox.events.slice(-2)).toMatchObject([
            { type: 'reply-completed', avatar: 'alice.png', status: 'failed' },
            { type: 'finished', status: 'failed' },
        ]);
        expect(sandbox.log).not.toContain('reply-started bob.png');
    });

    test('a reply that throws still ends the routed turn', async () => {
        const sandbox = await createRoutedGroupChat();
        sandbox.mocks.script.Generate.mockRejectedValue(new Error('Backend went away.'));

        await expect(send(sandbox, 'Hello')).rejects.toThrow('Backend went away.');

        expect(sandbox.events.slice(-2)).toMatchObject([
            { type: 'reply-completed', avatar: 'alice.png', status: 'failed' },
            { type: 'finished', status: 'failed' },
        ]);
    });

    test('a turn whose cards fail to load still ends', async () => {
        const sandbox = await createRoutedGroupChat();
        sandbox.mocks.script.unshallowCharacter.mockRejectedValue(new Error('Card file is missing.'));

        await expect(send(sandbox, 'Hello')).rejects.toThrow('Card file is missing.');

        expect(sandbox.plans).toEqual([]);
        expect(sandbox.events.map(event => event.type)).toEqual(['turn-started', 'finished']);
        expect(sandbox.events[1]).toMatchObject({ status: 'failed' });
    });

    test('the owner can cancel the replies still to come', async () => {
        const sandbox = await createRoutedGroupChat({
            plan: () => ({ avatars: ['alice.png', 'bob.png'], isCurrent: () => true }),
            react: (event, { lease }) => {
                if (event.type === 'reply-completed') lease.cancel('That will do.');
            },
        });

        await send(sandbox, 'Hello');

        expect(sandbox.generations).toEqual([{ type: 'normal', avatar: 'alice.png' }]);
        expect(sandbox.events.at(-1)).toMatchObject({ type: 'finished', status: 'cancelled', reason: 'That will do.' });
    });

    test('changing the group reply strategy ends the lease', async () => {
        const sandbox = await createRoutedGroupChat();
        sandbox.groupChats.select_group_chats('group-1', false);

        sandbox.$('#rm_group_activation_strategy').val('1').trigger('change');
        const editorCallbacks = sandbox.mocks.groupEditor.initGroupEditor.mock.calls[0][0];
        await editorCallbacks.saveDraft('group-1', editorCallbacks.captureSnapshot());

        expect(sandbox.lease.isCurrent()).toBe(false);
        expect(sandbox.events).toEqual([{ type: 'revoked', reason: expect.any(String) }]);
    });
});

describe('swipes and Continue stay with the author', () => {
    for (const type of ['swipe', 'continue']) {
        test(`a ${type} of a message that names another member is still written by its author`, async () => {
            const sandbox = await createGroupChatsRuntime();
            sandbox.state.chat.push({ name: 'Bob', original_avatar: 'bob.png', mes: 'Alice, what do you think?', is_user: false });

            await sandbox.groupChats.generateGroupWrapper(false, type, {});

            expect(sandbox.generations).toEqual([{ type, avatar: 'bob.png' }]);
        });

        test(`a ${type} with everyone addressed in the composer is still written by the author alone`, async () => {
            const sandbox = await createGroupChatsRuntime();
            sandbox.composer.value = 'Over to you, everyone.';

            await sandbox.groupChats.generateGroupWrapper(false, type, {});

            expect(sandbox.generations).toEqual([{ type, avatar: 'bob.png' }]);
        });
    }
});
