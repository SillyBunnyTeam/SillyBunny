/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importGroupChatsModule } from '../../support/util/group-chats-module-harness.js';

const chatSaved = jest.fn();

window.addEventListener('sb:chat-saved', chatSaved);

afterEach(() => {
    chatSaved.mockClear();
    jest.restoreAllMocks();
});

function answer(ok, body = {}) {
    return { ok, status: ok ? 200 : 500, statusText: 'failure', json: async () => body };
}

describe('a group chat save tells Recent Chats once the file and the group are on disk', () => {
    async function loadGroupChat({ saveResponse, onEdit = () => {} }) {
        const fetchMock = jest.fn(async (url) => {
            if (url === '/api/groups/edit') {
                onEdit();
                return answer(true);
            }
            if (url === '/api/chats/group/get') return answer(true, [{ mes: 'original', extra: {} }]);
            return answer(true);
        });
        const { groupChats } = await importGroupChatsModule({
            fetch: fetchMock,
            chat: [{ mes: 'original', extra: {} }],
            chat_metadata: {},
            fetchWithCsrfRetry: jest.fn(async (url, build) => {
                if (url !== '/api/chats/group/save') return fetchMock(url, typeof build === 'function' ? await build() : build);
                await build();
                return saveResponse;
            }),
        });
        groupChats.groups.push({ id: 'group', chat_id: 'story', chats: ['story'], members: [] });
        await groupChats.openGroupById('group');
        chatSaved.mockClear();
        return groupChats;
    }

    test('dispatches sb:chat-saved after a successful save of the active group chat', async () => {
        const groupChats = await loadGroupChat({ saveResponse: answer(true, { integrity: 'saved' }) });

        await expect(groupChats.saveGroupChat('group', false, false, true)).resolves.toBe(true);

        expect(chatSaved).toHaveBeenCalledTimes(1);
    });

    test('dispatches after the group metadata write, not before it', async () => {
        const order = [];
        const groupChats = await loadGroupChat({
            saveResponse: answer(true, { integrity: 'saved' }),
            onEdit: () => order.push('edit'),
        });
        chatSaved.mockImplementation(() => order.push('saved'));

        await expect(groupChats.saveGroupChat('group', true, false, true)).resolves.toBe(true);

        expect(order).toEqual(['edit', 'saved']);
    });

    test('dispatches nothing when the server refuses the save', async () => {
        const groupChats = await loadGroupChat({ saveResponse: answer(false, { error: 'http' }) });

        await expect(groupChats.saveGroupChat('group', false, false, false)).resolves.toBe(false);

        expect(chatSaved).not.toHaveBeenCalled();
    });
});
