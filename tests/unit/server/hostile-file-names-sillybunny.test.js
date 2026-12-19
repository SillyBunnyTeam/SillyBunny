import { describe, expect, test } from '@jest/globals';

import { checkRow } from '../../support/util/hostile-file-names-harness.js';
import { DIRECT_CONVERSATION, GROUP_CONVERSATION } from '../../support/util/hostile-file-names-routes.js';
import { ROW_TIMEOUT_MS, useRouteTable } from '../../support/util/hostile-file-names-suite.js';

const PERSONA = 'user-default.png';
// Many requests per row: a limit that answers 429 would hide the name handling that the row is about.
const NO_RATE_LIMIT = { points: 1_000_000, durationSeconds: 60 };

describe('hostile names on the routes of SillyBunny', () => {
    const { rows, getHarness } = useRouteTable({
        '/api/sillybunny/themes': () => import('../../../src/endpoints/sillybunny-bundled-themes.js'),
        '/api/sillybunny/managed-content': async () => ({ router: (await import('../../../src/endpoints/sillybunny-managed-content.js')).createManagedContentRouter({ rateLimit: NO_RATE_LIMIT }) }),
        '/api/sillybunny-conversation': () => import('../../../src/endpoints/sillybunny-conversation.js'),
    }, {
        async seed(user) {
            const { createConversation } = await import('../../../src/conversation-store.js');
            createConversation(user, { id: DIRECT_CONVERSATION, kind: 'direct', personaId: PERSONA, characters: ['seed.png'], chats: [{ id: 'main', name: 'Main', records: [{ chat_metadata: {}, user_name: 'user', character_name: 'seed' }] }], activeChatId: 'main', createdAt: Date.UTC(2026, 0, 1) });
            createConversation(user, { id: GROUP_CONVERSATION, kind: 'group', personaId: PERSONA, characters: ['seed.png', 'other.png'], chats: [{ id: 'main', name: 'Main', records: [{ chat_metadata: {}, user_name: 'user', character_name: 'seed' }] }], activeChatId: 'main', createdAt: Date.UTC(2026, 0, 2) });
        },
    });

    test('the rows of these routes are listed', () => {
        expect(rows.length).toBeGreaterThan(0);
    });

    test.each(rows)('$title refuses hostile names or keeps them inside the user folder', async (row) => {
        expect(await checkRow(getHarness(), row)).toEqual([]);
    }, ROW_TIMEOUT_MS);
});
