import express from 'express';

import { MAX_NOTIFICATIONS_PER_LIST, dismissNotifications, openNotifications } from '../sillybunny-notifications.js';

/** The list of the account and the list of the administrators. */
const MAX_IDS = 2 * MAX_NOTIFICATIONS_PER_LIST;

export const router = express.Router();

/** The page shows the entries now, so this also marks them as seen. It is a POST, because it changes that. */
router.post('/open', (request, response) => {
    response.json({ notifications: openNotifications(request.user.profile) });
});

router.post('/dismiss', (request, response) => {
    const ids = request.body?.ids;
    if (!Array.isArray(ids) || ids.length > MAX_IDS || !ids.every(id => typeof id === 'string')) {
        return response.sendStatus(400);
    }
    dismissNotifications(request.user.profile, ids);
    return response.sendStatus(204);
});
