/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { importGroupChatsModule } from '../../support/util/group-chats-module-harness.js';
import { createGroupChatsRuntime } from '../../support/util/group-chats-sandbox.js';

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
        await sandbox.groupChats.runGroupMemberCommand(3, 'disable');
        await sandbox.groupChats.runGroupMemberCommand('', 'remove');
        await sandbox.groupChats.runGroupMemberCommand(null, 'remove');
        await sandbox.groupChats.runGroupMemberCommand(99, 'up');

        expect(editBodies(sandbox)).toEqual([]);
        expect(sandbox.groupChats.groups[0].members).toEqual(['alice.png', 'bob.png', 'carol.png']);
        expect(sandbox.groupChats.groups[0].disabled_members).toEqual([]);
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
        // The group save is debounced, so wait for it to land instead of for a fixed time.
        for (let attempt = 0; attempt < 400 && !editBodies(sandbox).some(body => body.members.includes('dave.png')); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 25));
        }

        expect(editBodies(sandbox).at(-1)).toMatchObject({ id: group.id, members: ['alice.png', 'bob.png', 'carol.png', 'dave.png'] });
        expect(editBodies(sandbox).every(body => body.id === group.id)).toBe(true);
    });

    const editorHooks = sandbox => sandbox.mocks.groupEditor.initGroupEditor.mock.calls[0][0];
    const previewTitle = () => document.querySelector('#group_avatar_preview .avatar')?.getAttribute('title') ?? null;
    const withCustomAvatars = (...groups) => groups.map(group => ({ ...group, avatar_url: `data:image/png;base64,${group.id}` }));
    const mountPreview = () => document.body.insertAdjacentHTML('beforeend', '<div id="group_avatar_preview"></div>');

    test('does not draw the collage of the selected group into the editor of another group', async () => {
        const sandbox = await createGroupChatsRuntime({
            groups: withCustomAvatars(groupOf('group-1', 'chat-1'), groupOf('group-2', 'chat-2')),
            chats: { 'chat-1': [], 'chat-2': [] },
            openInitialGroup: false,
        });
        mountPreview();
        sandbox.mocks.groupEditor.isGroupEditorOwner.mockImplementation(id => String(id) === 'group-1');
        sandbox.groupChats.select_group_chats('group-1', false);
        await sandbox.groupChats.openGroupById('group-2', { switchMenu: false });
        expect(previewTitle()).toBe('[Group] group-1');

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');

        expect(previewTitle()).toBe('[Group] group-1');
    });

    test('leaves the collage that the editor drew from its unsaved draft', async () => {
        const sandbox = await createGroupChatsRuntime({
            groups: withCustomAvatars(groupOf('group-1', 'chat-1')),
            chats: { 'chat-1': [] },
            openInitialGroup: false,
        });
        mountPreview();
        sandbox.mocks.groupEditor.isGroupEditorOwner.mockReturnValue(true);
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        sandbox.groupChats.select_group_chats('group-1', false);
        const hooks = editorHooks(sandbox);
        const saved = hooks.captureSnapshot();
        sandbox.mocks.groupEditor.readGroupEditorBaseline.mockReturnValue(saved);
        hooks.applySnapshot({ ...saved, name: 'Draft name' });
        expect(previewTitle()).toBe('[Group] Draft name');

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');

        expect(previewTitle()).toBe('[Group] Draft name');
    });

    test('does not draw the collage of a group that the editor does not show', async () => {
        const sandbox = await createGroupChatsRuntime({
            groups: withCustomAvatars(groupOf('group-1', 'chat-1')),
            chats: { 'chat-1': [] },
            openInitialGroup: false,
        });
        mountPreview();
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');

        expect(previewTitle()).toBeNull();
    });

    test('keeps the members, disabled members and model overrides of an edited draft together', async () => {
        const group = { ...groupOf('group-1', 'chat-1'), disabled_members: ['bob.png'], member_models: { 'bob.png': 'profile-bob' } };
        const sandbox = await createGroupChatsRuntime({ groups: [group], chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.mocks.groupEditor.isGroupEditorOwner.mockReturnValue(true);
        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        sandbox.groupChats.select_group_chats('group-1', false);
        const hooks = editorHooks(sandbox);
        const saved = hooks.captureSnapshot();
        sandbox.mocks.groupEditor.readGroupEditorBaseline.mockReturnValue(saved);
        hooks.applySnapshot({ ...saved, members: ['carol.png', 'bob.png', 'alice.png'] });

        await sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'remove');

        expect(sandbox.groupChats.groups[0].members).toEqual(['alice.png', 'carol.png']);
        expect(sandbox.groupChats.groups[0].disabled_members).toEqual([]);
        expect(sandbox.groupChats.groups[0].member_models).toEqual({});
        expect(hooks.captureSnapshot()).toMatchObject({
            members: ['carol.png', 'bob.png', 'alice.png'],
            disabled_members: ['bob.png'],
            member_models: { 'bob.png': 'profile-bob' },
        });
    });

    describe('with the editor saving at the same time', () => {
        const flushMicrotasks = async () => {
            for (let i = 0; i < 20; i++) await Promise.resolve();
        };
        const gateEdits = (sandbox) => {
            const posts = [];
            const gates = [];
            const original = sandbox.fetchMock.getMockImplementation();
            sandbox.fetchMock.mockImplementation(async (url, request) => {
                if (url === '/api/groups/edit') {
                    posts.push(JSON.parse(request.body).members);
                    await new Promise(resolve => gates.push(resolve));
                }
                return original(url, request);
            });
            return { posts, releaseOne: () => gates.shift()?.(), release: () => gates.splice(0).forEach(resolve => resolve()) };
        };

        test('a Save that is already in flight does not revert the change in memory', async () => {
            const sandbox = await setup();
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockReturnValue(true);
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
            sandbox.groupChats.select_group_chats('group-1', false);
            const hooks = editorHooks(sandbox);
            const gate = gateEdits(sandbox);

            const saving = hooks.saveDraft('group-1', hooks.captureSnapshot());
            const command = sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');
            await flushMicrotasks();
            gate.release();
            await flushMicrotasks();
            gate.release();
            await Promise.all([saving, command]);

            expect(sandbox.groupChats.groups[0].members).toEqual(['bob.png', 'alice.png', 'carol.png']);
            expect(gate.posts.at(-1)).toEqual(['bob.png', 'alice.png', 'carol.png']);
        });

        test('a Save that starts while the command saves already holds the change and waits for the command save', async () => {
            const sandbox = await setup();
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockReturnValue(true);
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
            sandbox.groupChats.select_group_chats('group-1', false);
            const hooks = editorHooks(sandbox);
            sandbox.mocks.groupEditor.readGroupEditorBaseline.mockReturnValue(hooks.captureSnapshot());
            const gate = gateEdits(sandbox);

            const command = sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');
            await flushMicrotasks();

            const snapshot = hooks.captureSnapshot();
            expect(snapshot.members).toEqual(['bob.png', 'alice.png', 'carol.png']);
            const saving = hooks.saveDraft('group-1', { ...snapshot, name: 'Saved Name' });
            await flushMicrotasks();
            expect(gate.posts).toHaveLength(1);

            gate.releaseOne();
            await flushMicrotasks();
            expect(gate.posts).toHaveLength(2);
            gate.releaseOne();
            await Promise.all([command, saving]);

            expect(sandbox.groupChats.groups[0].name).toBe('Saved Name');
            expect(sandbox.groupChats.groups[0].members).toEqual(['bob.png', 'alice.png', 'carol.png']);
        });

        test('rolls back the live group and adopted editor draft when /api/groups/edit fails', async () => {
            const sandbox = await setup();
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockReturnValue(true);
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
            sandbox.groupChats.select_group_chats('group-1', false);
            const hooks = editorHooks(sandbox);
            sandbox.mocks.groupEditor.readGroupEditorBaseline.mockReturnValue(hooks.captureSnapshot());
            const original = sandbox.fetchMock.getMockImplementation();
            sandbox.fetchMock.mockImplementation(async (url, request) => {
                if (url === '/api/groups/edit') {
                    return { ok: false, status: 500, json: async () => ({}) };
                }
                return original(url, request);
            });

            await expect(sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up')).rejects.toThrow(/Could not save group/);
            expect(sandbox.groupChats.groups[0].members).toEqual(['alice.png', 'bob.png', 'carol.png']);
            expect(hooks.captureSnapshot().members).toEqual(['alice.png', 'bob.png', 'carol.png']);
        });

        test('preserves a draft roster edit made while a failing member command save is in flight', async () => {
            const sandbox = await setup();
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockReturnValue(true);
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
            sandbox.groupChats.select_group_chats('group-1', false);
            const hooks = editorHooks(sandbox);
            sandbox.mocks.groupEditor.readGroupEditorBaseline.mockReturnValue(hooks.captureSnapshot());
            let rejectEdit;
            const original = sandbox.fetchMock.getMockImplementation();
            sandbox.fetchMock.mockImplementation(async (url, request) => {
                if (url === '/api/groups/edit') {
                    return await new Promise((_resolve, reject) => { rejectEdit = reject; });
                }
                return original(url, request);
            });

            const command = sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');
            await flushMicrotasks();
            hooks.applySnapshot({ ...hooks.captureSnapshot(), members: ['carol.png', 'alice.png', 'bob.png'] });
            rejectEdit(new Error('network error'));

            await expect(command).rejects.toThrow('network error');
            expect(sandbox.groupChats.groups[0].members).toEqual(['alice.png', 'bob.png', 'carol.png']);
            expect(hooks.captureSnapshot().members).toEqual(['carol.png', 'alice.png', 'bob.png']);
        });

        test('a queued command keeps the group that was selected when it was invoked even if another group opens before it runs', async () => {
            const sandbox = await setup();
            sandbox.mocks.groupEditor.isGroupEditorOwner.mockImplementation(id => String(id) === 'group-1');
            await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
            sandbox.groupChats.select_group_chats('group-1', false);
            const hooks = editorHooks(sandbox);
            const gate = gateEdits(sandbox);

            const saving = hooks.saveDraft('group-1', hooks.captureSnapshot());
            const command = sandbox.groupChats.runGroupMemberCommand(CHID.bob, 'up');
            await flushMicrotasks();
            await sandbox.groupChats.openGroupById('group-2', { switchMenu: false });
            gate.releaseOne();
            await flushMicrotasks();
            gate.releaseOne();
            await Promise.all([saving, command]);

            expect(sandbox.groupChats.groups[0].members).toEqual(['bob.png', 'alice.png', 'carol.png']);
            expect(sandbox.groupChats.groups[1].members).toEqual(['alice.png', 'bob.png', 'carol.png']);
        });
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
