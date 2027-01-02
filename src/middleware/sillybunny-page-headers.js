/**
 * SillyBunny: facts that a page reads from the answers it gets anyway, so that it asks for nothing more. They are headers,
 * because the bodies are the ones that SillyTavern's code and its extensions expect.
 */

import { getServerBootId } from '../server-boot-marker.js';
import { countUnseenNotifications } from '../sillybunny-notifications.js';

const UNSEEN_NOTIFICATIONS_HEADER = 'X-Unseen-Notifications';
const SERVER_RUN_HEADER = 'X-Server-Run';
export const SIGNED_OUT_HEADER = 'X-Signed-Out';
export const CHAT_RECOVERED_HEADER = 'X-Chat-Recovered';
export const CONVERSATIONS_NOT_RENAMED_HEADER = 'X-Conversations-Not-Renamed';
export const CONVERSATIONS_NOT_DELETED_HEADER = 'X-Conversations-Not-Deleted';

/**
 * Says how many conversations a finished rename or deletion could not change.
 * @param {import('express').Response} response
 * @param {string} header
 * @param {{ failed: number }} result
 */
export function setFailedConversations(response, header, { failed }) {
    if (failed > 0) {
        response.set(header, String(failed));
    }
}

/**
 * Marks the answer to a request that no account made, so that a page can tell the end of its session from a stale CSRF token:
 * the server refuses both with 403. GET answers stay as they are, because a browser or a proxy can cache them.
 * @type {import('express').RequestHandler}
 */
export function markSignedOut(request, response, next) {
    if (!request.user && request.method !== 'GET' && request.method !== 'HEAD') {
        response.set(SIGNED_OUT_HEADER, 'true');
    }
    next();
}

/**
 * Adds how many entries of the server's notification list the account has not seen, and the id of this start of the server, which ends
 * the notifications that the browser has stored. The page asks for the entries themselves only when the user opens the notification centre.
 * @type {import('express').RequestHandler}
 */
export function addUnseenNotifications(request, response, next) {
    if (request.user) {
        response.set(UNSEEN_NOTIFICATIONS_HEADER, String(countUnseenNotifications(request.user.profile)));
        response.set(SERVER_RUN_HEADER, getServerBootId());
    }
    next();
}
