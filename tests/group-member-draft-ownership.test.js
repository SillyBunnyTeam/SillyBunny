/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { importGroupChatsModule } from './util/group-chats-module-harness.js';
import { createGroupChatsRuntime } from './util/group-chats-sandbox.js';

function mountEditorDom() {
    document.body.innerHTML = `
        <div id="rm_group_chats_block">
            <div id="rm_group_members" class="rm_group_members"></div>
            <div id="rm_group_members_pagination"></div>
            <div id="rm_group_add_members"></div>
            <div id="rm_group_add_members_pagination"></div>
        </div>
    `;
}

async function setupDraftOwnedGroup({ liveMembers, unshallow = async () => {} }) {
    mountEditorDom();
    const editCalls = [];
    const group = {
        id: 'fixture',
        chat_id: 'chat-fixture',
        chats: ['chat-fixture'],
        name: 'Fixture Group',
        members: [...liveMembers],
        disabled_members: [],
        member_models: {},
    };
    const loaded = await importGroupChatsModule({
        characters: [
            { name: 'Candidate', avatar: 'candidate.png' },
            { name: 'Anchor', avatar: 'anchor.png' },
        ],
        fetch: jest.fn(async (url, request = {}) => {
            if (url === '/api/groups/all') {
                return { ok: true, json: async () => [structuredClone(group)] };
            }
            if (url === '/api/groups/edit') {
                editCalls.push(JSON.parse(request.body ?? '{}'));
                return { ok: true, json: async () => ({ ok: true }) };
            }
            return { ok: true, json: async () => ({ ok: true }) };
        }),
        script: {
            unshallowCharacter: jest.fn(unshallow),
        },
        groupEditor: {
            isGroupEditorOwner: jest.fn(() => true),
        },
    });
    await loaded.runReady();
    await loaded.groupChats.getGroups();
    loaded.groupChats.select_group_chats('fixture', false);
    return { ...loaded, editCalls };
}

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

describe('group member draft ownership', () => {
    test('a duplicate add while unshallowing never falls through to live persistence', async () => {
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        // Live group holds anchor.png so unshallowGroupMembers genuinely pauses on unshallowCharacter.
        const { groupChats, editCalls } = await setupDraftOwnedGroup({
            liveMembers: ['anchor.png'],
            unshallow: () => pending,
        });

        const firstAdd = groupChats.runGroupMemberActionByChid(0, 'add');
        try {
            await groupChats.runGroupMemberActionByChid(0, 'add');
            expect(document.querySelectorAll('#rm_group_members .group_member[data-avatar="candidate.png"]')).toHaveLength(1);
            expect(groupChats.groups[0].members).toEqual(['anchor.png']);
            expect(editCalls).toEqual([]);
        } finally {
            release();
            await firstAdd;
        }
        expect(groupChats.groups[0].members).toEqual(['anchor.png']);
        expect(editCalls).toEqual([]);
    });

    test('removing an already-removed draft member never removes the live member', async () => {
        const { groupChats, editCalls } = await setupDraftOwnedGroup({
            liveMembers: ['candidate.png'],
        });

        await groupChats.runGroupMemberActionByChid(0, 'remove');
        expect(document.querySelectorAll('#rm_group_members .group_member')).toHaveLength(0);
        expect(groupChats.groups[0].members).toEqual(['candidate.png']);

        await groupChats.runGroupMemberActionByChid(0, 'remove');
        expect(groupChats.groups[0].members).toEqual(['candidate.png']);
        expect(editCalls).toEqual([]);
    });
});

describe('group member commands act on the selected group and save it', () => {
    const CHID = { alice: 0, bob: 1, carol: 2 };
    const groupOf = (id, chat) => ({
        id,
        name: id,
        chat_id: chat,
        chats: [chat],
        members: ['alice.png', 'bob.png', 'carol.png'],
        disabled_members: [],
        activation_strategy: 0,
        allow_self_responses: false,
    });
    const editBodies = sandbox => sandbox.fetchMock.mock.calls
        .filter(([url]) => url === '/api/groups/edit')
        .map(([, request]) => JSON.parse(request.body));
    const setup = () => createGroupChatsRuntime({
        groups: [groupOf('group-1', 'chat-1'), groupOf('group-2', 'chat-2')],
        chats: { 'chat-1': [], 'chat-2': [] },
        openInitialGroup: false,
    });

    test('a group opened from the list, whose editor never loaded, changes and saves', async () => {
        const sandbox = await setup();
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');

        expect(sandbox.groupChats.groups[0].members).toEqual(['bob.png', 'alice.png', 'carol.png']);
        expect(editBodies(sandbox).at(-1)).toMatchObject({ id: 'group-1', members: ['bob.png', 'alice.png', 'carol.png'] });
    });

    test('moves down, disables, enables and removes, each saved', async () => {
        const sandbox = await setup();
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        const [group] = sandbox.groupChats.groups;

        await sandbox.groupChats.runGroupMemberCommand(CHID.alice, 'down');
        expect(group.members).toEqual(['bob.png', 'alice.png', 'carol.png']);
        await sandbox.groupChats.runGroupMemberCommand(CHID.carol, 'disable');
        expect(group.disabled_members).toEqual(['carol.png']);
        await sandbox.groupChats.runGroupMemberCommand(CHID.carol, 'enable');
        expect(group.disabled_members).toEqual([]);
        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'remove');
        expect(group.members).toEqual(['alice.png', 'carol.png']);

        expect(editBodies(sandbox)).toHaveLength(4);
        expect(editBodies(sandbox).at(-1)).toMatchObject({ members: ['alice.png', 'carol.png'], disabled_members: [] });
    });

    test('does not save when the command changes nothing, and ignores a member outside the group', async () => {
        const sandbox = await setup();
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        await sandbox.groupChats.runGroupMemberCommand(CHID.alice, 'up');
        await sandbox.groupChats.runGroupMemberCommand(CHID.carol, 'enable');
        await sandbox.groupChats.runGroupMemberCommand(3, 'up');
        await sandbox.groupChats.runGroupMemberCommand(99, 'up');

        expect(editBodies(sandbox)).toEqual([]);
        expect(sandbox.groupChats.groups[0].members).toEqual(['alice.png', 'bob.png', 'carol.png']);
    });

    test('a group that the editor loaded changes and saves, and the editor adopts the saved group', async () => {
        const sandbox = await setup();
        sandbox.mocks.groupEditor.isGroupEditorOwner.mockImplementation(id => String(id) === 'group-1');
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        sandbox.groupChats.select_group_chats('group-1', false);
        sandbox.mocks.groupEditor.rebaseGroupEditor.mockClear();

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');

        expect(sandbox.groupChats.groups[0].members).toEqual(['bob.png', 'alice.png', 'carol.png']);
        expect(editBodies(sandbox).at(-1)).toMatchObject({ id: 'group-1', members: ['bob.png', 'alice.png', 'carol.png'] });
        expect(sandbox.mocks.groupEditor.rebaseGroupEditor).toHaveBeenCalledWith(expect.objectContaining({ members: ['bob.png', 'alice.png', 'carol.png'] }));
    });

    test('changes the selected group, not the group that the editor loaded earlier', async () => {
        const sandbox = await setup();
        sandbox.mocks.groupEditor.isGroupEditorOwner.mockImplementation(id => String(id) === 'group-1');
        sandbox.groupChats.select_group_chats('group-1', false);
        await sandbox.groupChats.openGroupById('group-2', { switchMenu: false });
        const [first, second] = sandbox.groupChats.groups;

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');
        await sandbox.groupChats.runGroupMemberCommand(CHID.carol, 'disable');

        expect(second.members).toEqual(['bob.png', 'alice.png', 'carol.png']);
        expect(second.disabled_members).toEqual(['carol.png']);
        expect(first.members).toEqual(['alice.png', 'bob.png', 'carol.png']);
        expect(first.disabled_members).toEqual([]);
        expect(editBodies(sandbox).every(body => body.id === 'group-2')).toBe(true);
        expect(sandbox.mocks.groupEditor.rebaseGroupEditor).not.toHaveBeenCalled();
    });

    // `/member-add` is upstream's own callback: it pushes the member and calls saveGroupChat(selected_group, true), whose group
    // save is debounced, so the save lands shortly after the call.
    test.each([
        ['a group opened from the list', async (sandbox) => {
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        }],
        ['a group that the editor owns', async (sandbox) => {
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockImplementation(id => String(id) === 'group-1');
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
            sandbox.groupChats.select_group_chats('group-1', false);
        }],
        ['the selected group while the editor holds another one', async (sandbox) => {
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockImplementation(id => String(id) === 'group-1');
            sandbox.groupChats.select_group_chats('group-1', false);
            await sandbox.groupChats.openGroupById('group-2', { switchMenu: false });
        }],
    ])('a member that /member-add pushes is saved for %s', async (_name, open) => {
        const sandbox = await setup();
        await open(sandbox);
        const group = sandbox.groupChats.groups.find(candidate => candidate.id === sandbox.groupChats.selected_group);

        group.members.push('dave.png');
        await sandbox.groupChats.saveGroupChat(sandbox.groupChats.selected_group, true);
        await new Promise(resolve => setTimeout(resolve, 1200));

        expect(editBodies(sandbox).at(-1)).toMatchObject({ id: group.id, members: ['alice.png', 'bob.png', 'carol.png', 'dave.png'] });
        expect(editBodies(sandbox).every(body => body.id === group.id)).toBe(true);
    });

    test('tells listeners that the group was updated', async () => {
        const sandbox = await setup();
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        const updated = jest.fn();
        sandbox.eventSource.on('group_updated', updated);

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');

        expect(updated).toHaveBeenCalledTimes(1);
    });
});
