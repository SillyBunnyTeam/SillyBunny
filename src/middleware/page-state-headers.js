/**
 * SillyBunny: facts about the account that a page reads from the answers it gets anyway, so that it asks for nothing more.
 * public/scripts/sillybunny-server-answers.js reads them.
 */

import { countUnseenNotifications } from '../sillybunny-notifications.js';

export const UNSEEN_NOTIFICATIONS_HEADER = 'X-Unseen-Notifications';
export const SIGNED_OUT_HEADER = 'X-Signed-Out';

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
 * Adds how many entries of the server's notification list the account has not seen. The page asks for the entries themselves
 * only when the user opens the notification centre.
 * @type {import('express').RequestHandler}
 */
export function addUnseenNotifications(request, response, next) {
    if (request.user) {
        response.set(UNSEEN_NOTIFICATIONS_HEADER, String(countUnseenNotifications(request.user.profile)));
    }
    next();
}
