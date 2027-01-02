import { promises as fsPromises } from 'node:fs';

import storage from 'node-persist';
import express from 'express';
import lodash from 'lodash';
import sanitize from 'sanitize-filename'; // SillyBunny: refuses handles that are not portable file names
import { checkForNewContent, CONTENT_TYPES } from './content-manager.js';
import {
    KEY_PREFIX,
    toKey,
    requireAdminMiddleware,
    getUserAvatar,
    getAllUserHandles,
    getPasswordSalt,
    getPasswordHash,
    getUserDirectories,
    ensurePublicDirectoriesExist,
    isUserRootInsideDataRoot,
    endAllUserSessions,
} from '../users.js';
import { DEFAULT_USER } from '../constants.js';
// SillyBunny: revoke Bearer sessions when an admin disables or deletes an account.
import { invalidateUserBearerSessions } from '../middleware/sessionAuth.js';
// SillyBunny: purge conversation index previews when an admin purges a user's data folder.
import { conversationIndex } from '../conversation-index.js';
// SillyBunny: a deleted account leaves no notifications behind.
import { forgetAccountNotifications } from '../sillybunny-notifications.js';
import { forgetAutomaticBackups } from '../sillybunny-backup-health.js';
// SillyBunny: the handle limit leaves room for the settings backup name that the handle is part of.
import { getSettingsBackupFilePrefix } from './settings.js';
import { generateTimestamp } from '../util.js';

export const router = express.Router();

// SillyBunny: the handle names the account folder and is part of each settings backup name, the longest file name that the server builds from a handle. A file system holds at most 255 bytes in a name, and a slug is ASCII, so one byte per character.
const MAX_HANDLE_LENGTH = 255 - `${getSettingsBackupFilePrefix('')}${generateTimestamp()}.json`.length;

/**
 * Slugifies a given text string.
 * - Converts to lowercase
 * - Trims whitespace
 * - Replaces spaces and special characters with hyphens
 * - Removes leading and trailing hyphens
 * - Uses lodash.deburr to remove diacritical marks
 * @param {string} text Text to slugify
 * @returns {string} Slugified text
 */
function slugify(text) {
    // SillyBunny: the preceding pass collapses runs into one hyphen, so at most one hyphen sits at either end.
    return lodash.deburr(String(text ?? '').toLowerCase().trim()).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

router.post('/get', requireAdminMiddleware, async (_request, response) => {
    try {
        /** @type {import('../users.js').User[]} */
        const users = await storage.values(x => x.key.startsWith(KEY_PREFIX));

        /** @type {Promise<import('../users.js').UserViewModel>[]} */
        const viewModelPromises = users
            .map(user => new Promise(resolve => {
                getUserAvatar(user.handle).then(avatar =>
                    resolve({
                        handle: user.handle,
                        name: user.name,
                        avatar: avatar,
                        admin: user.admin,
                        enabled: user.enabled,
                        created: user.created,
                        password: !!user.password,
                    }),
                );
            }));

        const viewModels = await Promise.all(viewModelPromises);
        viewModels.sort((x, y) => (x.created ?? 0) - (y.created ?? 0));
        return response.json(viewModels);
    } catch (error) {
        console.error('User list failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/disable', requireAdminMiddleware, async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, so a handle must be a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle) {
            console.warn('Disable user failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        if (request.body.handle === request.user.profile.handle) {
            console.warn('Disable user failed: Cannot disable yourself');
            return response.status(400).json({ error: 'Cannot disable yourself' });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Disable user failed: User not found');
            return response.status(404).json({ error: 'User not found' });
        }

        user.enabled = false;
        endAllUserSessions(user);
        await storage.setItem(toKey(request.body.handle), user);
        // SillyBunny: cut off the Bearer sessions of the disabled user at once.
        invalidateUserBearerSessions(user.handle);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User disable failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/enable', requireAdminMiddleware, async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, so a handle must be a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle) {
            console.warn('Enable user failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Enable user failed: User not found');
            return response.status(404).json({ error: 'User not found' });
        }

        user.enabled = true;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User enable failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/promote', requireAdminMiddleware, async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, so a handle must be a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle) {
            console.warn('Promote user failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Promote user failed: User not found');
            return response.status(404).json({ error: 'User not found' });
        }

        user.admin = true;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User promote failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/demote', requireAdminMiddleware, async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, so a handle must be a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle) {
            console.warn('Demote user failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        if (request.body.handle === request.user.profile.handle) {
            console.warn('Demote user failed: Cannot demote yourself');
            return response.status(400).json({ error: 'Cannot demote yourself' });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Demote user failed: User not found');
            return response.status(404).json({ error: 'User not found' });
        }

        user.admin = false;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User demote failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/create', requireAdminMiddleware, async (request, response) => {
    try {
        // SillyBunny: slugify() turns any value into text, and getPasswordHash() throws on a value that is not a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle || !request.body.name || typeof (request.body.password ?? '') !== 'string') {
            console.warn('Create user failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        const handles = await getAllUserHandles();
        const handle = slugify(request.body.handle);

        // SillyBunny: reject reserved Windows device names and non-portable handles before persisting the account.
        if (!handle || handle.length > MAX_HANDLE_LENGTH || sanitize(handle) !== handle || !isUserRootInsideDataRoot(handle)) {
            console.warn('Create user failed: Invalid handle');
            return response.status(400).json({ error: 'Invalid handle' });
        }

        if (handles.some(x => x === handle)) {
            console.warn('Create user failed: User with that handle already exists');
            return response.status(409).json({ error: 'User already exists' });
        }

        const salt = getPasswordSalt();
        const password = request.body.password ? getPasswordHash(request.body.password, salt) : '';

        const newUser = {
            handle: handle,
            name: request.body.name || 'Anonymous',
            created: Date.now(),
            password: password,
            salt: salt,
            admin: !!request.body.admin,
            enabled: true,
        };

        await storage.setItem(toKey(handle), newUser);
        // SillyBunny: work of a deleted account with this handle can end after the deletion and leave a notification.
        forgetAccountNotifications(handle);
        forgetAutomaticBackups(handle);

        // SillyBunny: an account whose folder was never made would answer 409 to a second create, so it is removed again.
        try {
            // Create user directories
            console.info('Creating data directories for', newUser.handle);
            await ensurePublicDirectoriesExist();
            const directories = getUserDirectories(newUser.handle);
            await checkForNewContent([directories], [CONTENT_TYPES.SETTINGS]);
        } catch (error) {
            await storage.removeItem(toKey(handle));
            throw error;
        }
        return response.json({ handle: newUser.handle });
    } catch (error) {
        console.error('User create failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/delete', requireAdminMiddleware, async (request, response) => {
    try {
        // SillyBunny: toKey() reads an array as the handle in it, so a handle must be a string.
        if (typeof request.body.handle !== 'string' || !request.body.handle) {
            console.warn('Delete user failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        if (request.body.handle === request.user.profile.handle) {
            console.warn('Delete user failed: Cannot delete yourself');
            return response.status(400).json({ error: 'Cannot delete yourself' });
        }

        if (request.body.handle === DEFAULT_USER.handle) {
            console.warn('Delete user failed: Cannot delete default user');
            return response.status(400).json({ error: 'Sorry, but the default user cannot be deleted. It is required as a fallback.' });
        }

        // SillyBunny: a purge removes the folder that the handle names, so the handle must belong to an account whose folder is directly inside the data root.
        const user = await storage.getItem(toKey(request.body.handle));
        if (!user) {
            console.error('Delete user failed: User not found');
            return response.status(404).json({ error: 'User not found' });
        }

        if (request.body.purge && !isUserRootInsideDataRoot(request.body.handle)) {
            console.error('Delete user failed: Invalid handle');
            return response.status(400).json({ error: 'Invalid handle' });
        }

        await storage.removeItem(toKey(request.body.handle));
        invalidateUserBearerSessions(user.handle);
        // SillyBunny: a new account can take the handle, and it must not see the notifications of the old one.
        forgetAccountNotifications(user.handle);
        forgetAutomaticBackups(user.handle);

        if (request.body.purge) {
            const directories = getUserDirectories(request.body.handle);
            console.info('Deleting data directories for', request.body.handle);
            await fsPromises.rm(directories.root, { recursive: true, force: true });
            // SillyBunny: drop purged user's conversation message previews from _cache/conversations.sqlite.
            try {
                if (directories.conversations) {
                    conversationIndex.retain(directories.conversations, []);
                }
            } catch (indexError) {
                console.warn('Could not clear conversation index rows for purged user:', indexError);
            }
        }

        return response.sendStatus(204);
    } catch (error) {
        console.error('User delete failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/slugify', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.text) {
            console.warn('Slugify failed: Missing required fields');
            return response.status(400).json({ error: 'Missing required fields' });
        }

        const text = slugify(request.body.text);

        return response.send(text);
    } catch (error) {
        console.error('Slugify failed:', error);
        return response.sendStatus(500);
    }
});
