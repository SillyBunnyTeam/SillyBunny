import { describe, expect, jest, test } from '@jest/globals';
import { getServerBootId } from '../../../src/server-boot-marker.js';

jest.unstable_mockModule('../../../src/sillybunny-notifications.js', () => ({ countUnseenNotifications: () => 3 }));
const { addUnseenNotifications } = await import('../../../src/middleware/sillybunny-page-headers.js');

describe('the ping', () => {
    const answer = (request) => {
        const headers = {};
        addUnseenNotifications(request, { set: (name, value) => { headers[name] = value; } }, () => {});
        return headers;
    };

    test('says how many notifications are unseen, and which start of the server answers', () => {
        expect(answer({ user: { profile: { handle: 'robin' } } })).toEqual({ 'X-Unseen-Notifications': '3', 'X-Server-Run': getServerBootId() });
    });

    test('says neither to a page that is not signed in', () => {
        expect(answer({})).toEqual({});
    });
});
