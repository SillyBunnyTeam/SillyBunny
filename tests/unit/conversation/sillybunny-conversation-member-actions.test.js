/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const views = new Map();
const conversationData = {
    removeMember: jest.fn(async () => ({ conversation: { id: 'conv_direct' } })),
    removeExtra: jest.fn(async () => undefined),
    addMembers: jest.fn(async () => undefined),
};
const openAlert = jest.fn(async () => 'cancel');

await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({ openAlert }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/details/actions.js', () => ({ openConversation: jest.fn(async () => undefined) }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/details/access.js', () => ({
    conversationData,
    getCardName: avatar => avatar.replace('.png', ''),
    getView: id => views.get(id),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/details/page-kit.js', () => ({
    el: (tag, className = '', text = undefined) => {
        const node = document.createElement(tag);
        node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    },
    showUndoToast: jest.fn(),
}));

const { removeExtraMember, removeGroupMember } = await import('../../../public/scripts/sillybunny-conversation/details/member-actions.js');

describe('the alert that asks before a person is removed from a conversation', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        views.clear();
        openAlert.mockResolvedValue('cancel');
    });

    test('says that the group becomes a conversation, for a member of a group of two', async () => {
        views.set('group_1', { id: 'group_1', kind: 'group', characters: ['Nova.png', 'Orion.png'] });

        await removeGroupMember({ conversationId: 'group_1', avatar: 'Nova.png', nav: {} });

        const [options] = openAlert.mock.calls[0];
        expect(options.heading).toBe('Remove Nova?');
        expect(options.bodyNode.textContent).toBe('The group becomes a conversation with the member who stays.');
        expect(options.bodyNode.hasAttribute('data-sb-copy-placeholder')).toBe(false);
        expect(conversationData.removeMember).not.toHaveBeenCalled();
    });

    test('says that an extra cannot be added back, for an extra of a direct conversation', async () => {
        await removeExtraMember({ conversationId: 'conv_1', avatar: 'Nova.png' });

        const [options] = openAlert.mock.calls[0];
        expect(options.heading).toBe('Remove Nova?');
        expect(options.bodyNode.textContent).toBe('An extra cannot be added back after it is removed.');
        expect(options.bodyNode.hasAttribute('data-sb-copy-placeholder')).toBe(false);
        expect(conversationData.removeExtra).not.toHaveBeenCalled();
    });

    test('asks nothing for a member of a group of three or more, who goes at once with Undo', async () => {
        views.set('group_1', { id: 'group_1', kind: 'group', characters: ['Nova.png', 'Orion.png', 'Vega.png'] });

        await removeGroupMember({ conversationId: 'group_1', avatar: 'Vega.png', nav: {} });

        expect(openAlert).not.toHaveBeenCalled();
        expect(conversationData.removeMember).toHaveBeenCalledWith('group_1', 'Vega.png');
    });
});
