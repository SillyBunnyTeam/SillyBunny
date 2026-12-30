import { getRequestHeaders } from '../script.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup.js';
import { canViewSecrets } from './secrets.js';
import { renderTemplateAsync } from './templates.js';
import { ensureImageFormatSupported, escapeHtml, getBase64Async, humanFileSize } from './utils.js';
// SillyBunny: a dialog adapter that fails to load is reported, and the dialog does not open.
import { importOrReport } from './deferred-module.js';
import { t } from './i18n.js';
// SillyBunny: what the ping says about the account and about the server's notifications.
import { eventSource, event_types } from './events.js';
import { noteServerAnswer, raiseNotice, withdrawNotice } from './sillybunny-request-errors.js'; // A failure has one entry, which goes when the next try works.
import { noteServerRun } from './csrf-token-refresh.js'; // SillyBunny: see extendUserSession().
import { forgetNotificationsOf } from './sillybunny-notification-storage.js'; // SillyBunny: see deleteUser().
import { notificationStore } from './sillybunny-toast-motion.js';

const BACKUP_NOTICE = 'user-backup';
const SNAPSHOT_NOTICE = 'settings-snapshot';
const RESTORE_NOTICE = 'settings-restore';

/**
 * @type {import('../../src/users.js').UserViewModel} Logged in user
 */
export let currentUser = null;
export let accountsEnabled = false;

// Extend the session every 10 minutes
const SESSION_EXTEND_INTERVAL = 10 * 60 * 1000;

/**
 * Enable or disable user account controls in the UI.
 * @param {boolean} isEnabled User account controls enabled
 * @returns {Promise<void>}
 */
export async function setUserControls(isEnabled) {
    accountsEnabled = isEnabled;

    if (!isEnabled) {
        $('#logout_button').hide();
        $('#admin_button').hide();
        return;
    }

    $('#logout_button').show();
    await getCurrentUser();
}

/**
 * SillyBunny: the settings split detaches #account_controls before the settings load, so the
 * document-wide lookups miss its buttons. The Data tab calls this with its container.
 * @param {ParentNode} root Subtree that holds the account controls
 */
export function syncUserControls(root = document) {
    const $root = $(root);
    $root.find('#logout_button').toggle(accountsEnabled);
    $root.find('#admin_button').toggle(accountsEnabled && isAdmin());
}

/**
 * Check if the current user is an admin.
 * @returns {boolean} True if the current user is an admin
 */
export function isAdmin() {
    if (!accountsEnabled) {
        return true;
    }

    if (!currentUser) {
        return false;
    }

    return Boolean(currentUser.admin);
}

/**
 * Gets the handle string of the current user.
 * @returns {string} User handle
 */
export function getCurrentUserHandle() {
    return currentUser?.handle || 'default-user';
}

/**
 * Get the current user.
 * @returns {Promise<void>}
 */
async function getCurrentUser() {
    try {
        const response = await fetch('/api/users/me', {
            headers: getRequestHeaders(),
        });

        if (!response.ok) {
            throw new Error('Failed to get current user');
        }

        currentUser = await response.json();
        $('#admin_button').toggle(accountsEnabled && isAdmin());
    } catch (error) {
        console.error('Error getting current user:', error);
    }
}

/**
 * Get a list of all users.
 * @returns {Promise<import('../../src/users.js').UserViewModel[]>} Users
 */
async function getUsers() {
    try {
        const response = await fetch('/api/users/get', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            throw new Error('Failed to get users');
        }

        return response.json();
    } catch (error) {
        console.error('Error getting users:', error);
    }
}

/**
 * Enable a user account.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function enableUser(handle, callback) {
    try {
        const response = await fetch('/api/users/enable', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to enable user');
            throw new Error('Failed to enable user');
        }

        callback();
    } catch (error) {
        console.error('Error enabling user:', error);
    }
}

async function disableUser(handle, callback) {
    try {
        const response = await fetch('/api/users/disable', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data?.error || 'Unknown error', 'Failed to disable user');
            throw new Error('Failed to disable user');
        }

        callback();
    } catch (error) {
        console.error('Error disabling user:', error);
    }
}

/**
 * Promote a user to admin.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function promoteUser(handle, callback) {
    try {
        const response = await fetch('/api/users/promote', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to promote user');
            throw new Error('Failed to promote user');
        }

        callback();
    } catch (error) {
        console.error('Error promoting user:', error);
    }
}

/**
 * Demote a user from admin.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function demoteUser(handle, callback) {
    try {
        const response = await fetch('/api/users/demote', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to demote user');
            throw new Error('Failed to demote user');
        }

        callback();
    } catch (error) {
        console.error('Error demoting user:', error);
    }
}

/**
 * Create a new user.
 * @param {HTMLFormElement} form Form element
 */
async function createUser(form, callback) {
    const errors = [];
    const formData = new FormData(form);

    if (!formData.get('handle')) {
        errors.push('Handle is required');
    }

    if (formData.get('password') !== formData.get('confirm')) {
        errors.push('Passwords do not match');
    }

    if (errors.length) {
        toastr.error(errors.join(', '), 'Failed to create user');
        return;
    }

    const body = {};
    formData.forEach(function (value, key) {
        if (key === 'confirm') {
            return;
        }
        if (key.startsWith('_')) {
            key = key.substring(1);
        }
        body[key] = value;
    });

    try {
        const response = await fetch('/api/users/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to create user');
            throw new Error('Failed to create user');
        }

        form.reset();
        callback();
    } catch (error) {
        console.error('Error creating user:', error);
    }
}

/**
 * Backup a user's data.
 * @param {string} handle Handle of the user to backup
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function backupUserData(handle, callback) {
    try {
        toastr.info(t`Please wait for the download to start.`, 'Backup Requested');
        const response = await fetch('/api/users/backup', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            throw new Error(`Failed to backup user data: ${await response.text().catch(() => '')}`); // SillyBunny: the console has the server's reason.
        }

        const includesSecrets = await canViewSecrets();
        if (includesSecrets === false) {
            toastr.warning(t`The backup will not include secrets due to a server configuration.`, 'Secrets Not Included');
        }

        const blob = await response.blob();
        const header = response.headers.get('Content-Disposition');
        const parts = header.split(';');
        const filename = parts[1].split('=')[1].replaceAll('"', '');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        withdrawNotice(BACKUP_NOTICE); // SillyBunny: this export worked.
        callback();
    } catch (error) {
        console.error('Error backing up user data:', error);
        // SillyBunny: an export can take minutes, so its failure is a notification, which stays in the notification centre. A download that broke off fails here too.
        raiseNotice(BACKUP_NOTICE, { type: 'error', title: t`Your backup could not be exported`, text: t`Check the server connection, then download the backup again`, from: { page: 'data-security' } });
    }
}

/**
 * Shows a popup to change a user's password.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function changePassword(handle, callback) {
    try {
        // SillyBunny: load the dialog adapter on demand to keep startup free of dialog-only code.
        const [templateMarkup, adapter] = await Promise.all([
            renderTemplateAsync('changePassword'),
            importOrReport(import('./sillybunny-editor/adapters/misc-dialogs.js'), 'the dialog'),
        ]);
        if (!adapter) return;
        const { accountFormOptions } = adapter;
        const template = $(templateMarkup);
        template.find('.currentPasswordBlock').toggle(!isAdmin());
        let newPassword = '';
        let confirmPassword = '';
        let oldPassword = '';
        template.find('input[name="current"]').on('input', function () {
            oldPassword = String($(this).val());
        });
        template.find('input[name="password"]').on('input', function () {
            newPassword = String($(this).val());
        });
        template.find('input[name="confirm"]').on('input', function () {
            confirmPassword = String($(this).val());
        });
        // SillyBunny: entry rows adopt the password fields without changing their security attributes.
        const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { okButton: 'Change', cancelButton: 'Cancel', wide: false, large: false, ...accountFormOptions(template, { title: t`Change Password` }) });
        if (result === POPUP_RESULT.CANCELLED || result === POPUP_RESULT.NEGATIVE) {
            throw new Error('Change password cancelled');
        }

        if (newPassword !== confirmPassword) {
            toastr.error(t`Passwords do not match`, 'Failed to change password');
            throw new Error('Passwords do not match');
        }

        const response = await fetch('/api/users/change-password', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, newPassword, oldPassword }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to change password');
            throw new Error('Failed to change password');
        }

        toastr.success(t`Password changed successfully`, 'Password Changed');
        callback();
    } catch (error) {
        console.error('Error changing password:', error);
    }
}

/**
 * Delete a user.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function deleteUser(handle, callback) {
    try {
        if (handle === currentUser.handle) {
            toastr.error(t`Cannot delete yourself`, 'Failed to delete user');
            throw new Error('Cannot delete yourself');
        }

        let purge = false;
        let confirmHandle = '';

        // SillyBunny: load the dialog adapter on demand to keep startup free of dialog-only code.
        const [templateMarkup, adapter] = await Promise.all([
            renderTemplateAsync('deleteUser'),
            importOrReport(import('./sillybunny-editor/adapters/misc-dialogs.js'), 'the dialog'),
        ]);
        if (!adapter) return;
        const { accountFormOptions } = adapter;
        const template = $(templateMarkup);
        template.find('#deleteUserName').text(handle);
        template.find('input[name="deleteUserData"]').on('input', function () {
            purge = $(this).is(':checked');
        });
        template.find('input[name="deleteUserHandle"]').on('input', function () {
            confirmHandle = String($(this).val());
        });

        const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', {
            okButton: 'Delete',
            cancelButton: 'Cancel',
            wide: false,
            large: false,
            // SillyBunny: keep Cancel focused; the frame adopts the existing wipe-data switch once.
            defaultResult: POPUP_RESULT.NEGATIVE,
            ...accountFormOptions(template, { destructive: true }),
        });

        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            throw new Error('Delete user cancelled');
        }

        if (handle !== confirmHandle) {
            toastr.error(t`Handles do not match`, 'Failed to delete user');
            throw new Error('Handles do not match');
        }

        const response = await fetch('/api/users/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, purge }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to delete user');
            throw new Error('Failed to delete user');
        }

        toastr.success(t`User deleted successfully`, 'User Deleted');
        callback();

        forgetNotificationsOf(handle); // SillyBunny: this browser can hold what the account was told.
    } catch (error) {
        console.error('Error deleting user:', error);
    }
}

/**
 * Reset a user's settings.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function resetSettings(handle, callback) {
    try {
        let password = '';
        // SillyBunny: load the dialog adapter on demand to keep startup free of dialog-only code.
        const [templateMarkup, adapter] = await Promise.all([
            renderTemplateAsync('resetSettings'),
            importOrReport(import('./sillybunny-editor/adapters/misc-dialogs.js'), 'the dialog'),
        ]);
        if (!adapter) return;
        const { accountFormOptions } = adapter;
        const template = $(templateMarkup);
        template.find('input[name="password"]').on('input', function () {
            password = String($(this).val());
        });
        // SillyBunny: reset is destructive, never the Return default; password validation stays upstream.
        const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { okButton: 'Reset', cancelButton: 'Cancel', wide: false, large: false, defaultResult: POPUP_RESULT.NEGATIVE, ...accountFormOptions(template, { title: t`Reset Settings`, destructive: true }) });

        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            throw new Error('Reset settings cancelled');
        }

        const response = await fetch('/api/users/reset-settings', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, password }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to reset settings');
            throw new Error('Failed to reset settings');
        }

        toastr.success(t`Settings reset successfully`, 'Settings Reset');
        callback();
    } catch (error) {
        console.error('Error resetting settings:', error);
    }
}

/**
 * Change a user's display name.
 * @param {string} handle User handle
 * @param {string} name Current name
 * @param {function} callback Success callback
 */
async function changeName(handle, name, callback) {
    try {
        const template = $(await renderTemplateAsync('changeName'));
        const result = await callGenericPopup(template, POPUP_TYPE.INPUT, name, { okButton: 'Change', cancelButton: 'Cancel', wide: false, large: false });

        if (!result) {
            throw new Error('Change name cancelled');
        }

        name = String(result);

        const response = await fetch('/api/users/change-name', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, name }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to change name');
            throw new Error('Failed to change name');
        }

        toastr.success(t`Name changed successfully`, 'Name Changed');
        callback();
    } catch (error) {
        console.error('Error changing name:', error);
    }
}

/**
 * Restore a settings snapshot.
 * @param {string} name Snapshot name
 * @param {function} callback Success callback
 */
async function restoreSnapshot(name, callback) {
    try {
        const confirm = await callGenericPopup(
            `Are you sure you want to restore the settings from "${escapeHtml(name)}"?`,
            POPUP_TYPE.CONFIRM,
            '',
            // SillyBunny: restoring a settings snapshot is destructive; Return must not confirm it.
            {
                okButton: 'Restore',
                cancelButton: 'Cancel',
                defaultResult: POPUP_RESULT.NEGATIVE,
                wide: false,
                large: false,
                // SillyBunny: the destructive style is set before the first paint.
                onOpening(popup) { popup.okButton.classList.add('is-destructive'); },
            },
        );

        if (confirm !== POPUP_RESULT.AFFIRMATIVE) {
            return; // SillyBunny: Cancel is no failure.
        }

        const response = await fetch('/api/settings/restore-snapshot', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name }),
        });

        if (!response.ok) {
            throw new Error(`Failed to restore snapshot: ${await response.text().catch(() => '')}`); // SillyBunny: most failures are plain text, and the console has them.
        }

        withdrawNotice(RESTORE_NOTICE); // SillyBunny: this restore worked.
        callback();
    } catch (error) {
        console.error('Error restoring snapshot:', error);
        raiseNotice(RESTORE_NOTICE, { type: 'error', title: t`Your settings snapshot could not be restored`, text: t`Check the server connection, then try again`, from: { page: 'data-security' } }); // SillyBunny: one entry, which ends once a restore works.
    }
}

/**
 * Load the content of a settings snapshot.
 * @param {string} name Snapshot name
 * @returns {Promise<string>} Snapshot content
 */
async function loadSnapshotContent(name) {
    try {
        const response = await fetch('/api/settings/load-snapshot', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to load snapshot content');
            throw new Error('Failed to load snapshot content');
        }

        return response.text();
    } catch (error) {
        console.error('Error loading snapshot content:', error);
    }
}

/**
 * Gets a list of settings snapshots.
 * @returns {Promise<Snapshot[]>} List of snapshots
 * @typedef {Object} Snapshot
 * @property {string} name Snapshot name
 * @property {number} date Date in milliseconds
 * @property {number} size File size in bytes
 */
async function getSnapshots() {
    try {
        const response = await fetch('/api/settings/get-snapshots', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to get settings snapshots');
            throw new Error('Failed to get settings snapshots');
        }

        const snapshots = await response.json();
        return snapshots;
    } catch (error) {
        console.error('Error getting settings snapshots:', error);
        return [];
    }
}

/**
 * Make a snapshot of the current settings.
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function makeSnapshot(callback) {
    try {
        const response = await fetch('/api/settings/make-snapshot', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            throw new Error(`Failed to make snapshot: ${await response.text().catch(() => '')}`); // SillyBunny: as above.
        }
        withdrawNotice(SNAPSHOT_NOTICE);

        toastr.success(t`Snapshot created successfully`, 'Snapshot Created');
        callback();
    } catch (error) {
        console.error('Error making snapshot:', error);
        raiseNotice(SNAPSHOT_NOTICE, { type: 'error', title: t`Your settings snapshot could not be created`, text: t`Check the server connection, then try again`, from: { page: 'data-security' } }); // SillyBunny: as above.
    }
}

/**
 * Open the settings snapshots view.
 */
async function viewSettingsSnapshots() {
    const template = $(await renderTemplateAsync('snapshotsView'));
    async function renderSnapshots() {
        const snapshots = await getSnapshots();
        template.find('.snapshotList').empty();

        for (const snapshot of snapshots.sort((a, b) => b.date - a.date)) {
            const snapshotBlock = template.find('.snapshotTemplate .snapshot').clone();
            snapshotBlock.find('.snapshotName').text(snapshot.name);
            snapshotBlock.find('.snapshotDate').text(new Date(snapshot.date).toLocaleString());
            snapshotBlock.find('.snapshotSize').text(humanFileSize(snapshot.size));
            snapshotBlock.find('.snapshotRestoreButton').on('click', async (e) => {
                e.stopPropagation();
                restoreSnapshot(snapshot.name, () => location.reload());
            });
            // SillyBunny: keep the expanded state available to assistive technology after the row moves.
            snapshotBlock.on('inline-drawer-toggle', async () => {
                const expandButton = snapshotBlock.find('.snapshotExpandButton');
                expandButton.attr('aria-expanded', snapshotBlock.find('.inline-drawer-icon').hasClass('up') ? 'true' : 'false');
                const contentBlock = snapshotBlock.find('.snapshotContent');
                if (!contentBlock.val()) {
                    const content = await loadSnapshotContent(snapshot.name);
                    contentBlock.val(content);
                }
            });
            template.find('.snapshotList').append(snapshotBlock);
        }
    }

    // SillyBunny: snapshots use the shared Window body and preserve the existing action/list nodes.
    // SillyBunny: bind before framing moves the header action so the live handler is never lost.
    template.find('.makeSnapshotButton').on('click', () => makeSnapshot(renderSnapshots));
    // SillyBunny: load the list and adapter first so the Window opens at its final height.
    const [, adapter] = await Promise.all([
        renderSnapshots(),
        importOrReport(import('./sillybunny-editor/adapters/window-content-dialogs.js'), 'the dialog'),
    ]);
    if (!adapter) return;
    const { snapshotsOptions } = adapter;
    callGenericPopup(template, POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: false, large: false, allowVerticalScrolling: true, ...snapshotsOptions(template) });
}

/**
 * Reset everything to default.
 * @param {function} callback Success callback
 */
async function resetEverything(callback) {
    try {
        const step1Response = await fetch('/api/users/reset-step1', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!step1Response.ok) {
            const data = await step1Response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to reset');
            throw new Error('Failed to reset everything');
        }

        let password = '';
        let code = '';

        // SillyBunny: load the dialog adapter on demand to keep startup free of dialog-only code.
        const [templateMarkup, adapter] = await Promise.all([
            renderTemplateAsync('userReset'),
            importOrReport(import('./sillybunny-editor/adapters/misc-dialogs.js'), 'the dialog'),
        ]);
        if (!adapter) return;
        const { accountFormOptions } = adapter;
        const template = $(templateMarkup);
        template.find('input[name="password"]').on('input', function () {
            password = String($(this).val());
        });
        template.find('input[name="code"]').on('input', function () {
            code = String($(this).val());
        });
        const confirm = await callGenericPopup(
            template,
            POPUP_TYPE.CONFIRM,
            '',
            // SillyBunny: preserve the two-step reset flow, with native entries and Cancel as default.
            { okButton: 'Reset', cancelButton: 'Cancel', wide: false, large: false, defaultResult: POPUP_RESULT.NEGATIVE, ...accountFormOptions(template, { title: t`Reset Everything`, destructive: true }) },
        );

        if (confirm !== POPUP_RESULT.AFFIRMATIVE) {
            throw new Error('Reset everything cancelled');
        }

        const step2Response = await fetch('/api/users/reset-step2', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ password, code }),
        });

        if (!step2Response.ok) {
            const data = await step2Response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to reset');
            throw new Error('Failed to reset everything');
        }

        toastr.success(t`Everything reset successfully`, 'Reset Everything');
        callback();
    } catch (error) {
        console.error('Error resetting everything:', error);
    }
}

async function openUserProfile() {
    await getCurrentUser();
    // SillyBunny: load the Window adapter alongside the profile template so startup skips dialog-only code.
    const [templateMarkup, adapter] = await Promise.all([
        renderTemplateAsync('userProfile'),
        importOrReport(import('./sillybunny-editor/adapters/window-content-dialogs.js'), 'the dialog'),
    ]);
    if (!adapter) return;
    const { accountProfileOptions } = adapter;
    const template = $(templateMarkup);
    // SillyBunny: bind the account role to its adopted property row.
    template.find('.sb-account-properties .userRole').text(currentUser.admin ? 'Admin' : 'User');
    template.find('.userName').text(currentUser.name);
    template.find('.userHandle').text(currentUser.handle);
    template.find('.avatar img').attr('src', currentUser.avatar);
    template.find('.userCreated').text(new Date(currentUser.created).toLocaleString());
    template.find('.hasPassword').toggle(currentUser.password);
    template.find('.noPassword').toggle(!currentUser.password);
    // SillyBunny: Settings Snapshots and Download Backup are rows in the Data Export category, so this popup binds neither.
    template.find('.userChangeNameButton').on('click', async () => changeName(currentUser.handle, currentUser.name, async () => {
        await getCurrentUser();
        template.find('.userName').text(currentUser.name);
    }));
    template.find('.userChangePasswordButton').on('click', () => changePassword(currentUser.handle, async () => {
        await getCurrentUser();
        template.find('.hasPassword').toggle(currentUser.password);
        template.find('.noPassword').toggle(!currentUser.password);
    }));
    template.find('.userResetSettingsButton').on('click', () => resetSettings(currentUser.handle, () => location.reload()));
    template.find('.userResetAllButton').on('click', () => resetEverything(() => location.reload()));
    template.find('.userAvatarChange').on('click', () => template.find('.avatarUpload').trigger('click'));
    template.find('.avatarUpload').on('change', async function () {
        if (!(this instanceof HTMLInputElement)) {
            return;
        }

        const file = this.files[0];
        if (!file) {
            return;
        }

        await cropAndUploadAvatar(currentUser.handle, file);
        await getCurrentUser();
        template.find('.avatar img').attr('src', currentUser.avatar);
    });
    template.find('.userAvatarRemove').on('click', async function () {
        await changeAvatar(currentUser.handle, '');
        await getCurrentUser();
        template.find('.avatar img').attr('src', currentUser.avatar);
    });

    if (!accountsEnabled) {
        template.find('[data-require-accounts]').hide();
        template.find('.accountsDisabledHint').show();
    }

    const popupOptions = {
        okButton: 'Close',
        wide: false,
        large: false,
        allowVerticalScrolling: true,
        allowHorizontalScrolling: false,
        // SillyBunny: account profile uses the shared Window while keeping its source controls live.
        ...accountProfileOptions(template),
    };
    callGenericPopup(template, POPUP_TYPE.TEXT, '', popupOptions);
}

/**
 * Crop and upload an avatar image.
 * @param {string} handle User handle
 * @param {File} file Avatar file
 * @returns {Promise<string>}
 */
async function cropAndUploadAvatar(handle, file) {
    const dataUrl = await getBase64Async(await ensureImageFormatSupported(file));
    const croppedImage = await callGenericPopup('Set the crop position of the avatar image', POPUP_TYPE.CROP, '', { cropAspect: 1, cropImage: dataUrl });
    if (!croppedImage) {
        return;
    }

    await changeAvatar(handle, String(croppedImage));

    return String(croppedImage);
}

/**
 * Change the avatar of the user.
 * @param {string} handle User handle
 * @param {string} avatar File to upload or base64 string
 * @returns {Promise<void>} Avatar URL
 */
async function changeAvatar(handle, avatar) {
    try {
        const response = await fetch('/api/users/change-avatar', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar, handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(data.error || 'Unknown error', 'Failed to change avatar');
            return;
        }
    } catch (error) {
        console.error('Error changing avatar:', error);
    }
}

async function openAdminPanel() {
    async function renderUsers() {
        const users = await getUsers();
        template.find('.usersList').empty();
        for (const user of users) {
            const userBlock = template.find('.userAccountTemplate .userAccount').clone();
            userBlock.find('.userName').text(user.name);
            userBlock.find('.userHandle').text(user.handle);
            userBlock.find('.userStatus').text(user.enabled ? 'Enabled' : 'Disabled');
            userBlock.find('.userRole').text(user.admin ? 'Admin' : 'User');
            userBlock.find('.avatar img').attr('src', user.avatar);
            userBlock.find('.hasPassword').toggle(user.password);
            userBlock.find('.noPassword').toggle(!user.password);
            userBlock.find('.userCreated').text(new Date(user.created).toLocaleString());
            userBlock.find('.userEnableButton').toggle(!user.enabled).on('click', () => enableUser(user.handle, renderUsers));
            userBlock.find('.userDisableButton').toggle(user.enabled).on('click', () => disableUser(user.handle, renderUsers));
            userBlock.find('.userPromoteButton').toggle(!user.admin).on('click', () => promoteUser(user.handle, renderUsers));
            userBlock.find('.userDemoteButton').toggle(user.admin).on('click', () => demoteUser(user.handle, renderUsers));
            userBlock.find('.userChangePasswordButton').on('click', () => changePassword(user.handle, renderUsers));
            userBlock.find('.userDelete').on('click', () => deleteUser(user.handle, renderUsers));
            userBlock.find('.userChangeNameButton').on('click', async () => changeName(user.handle, user.name, renderUsers));
            userBlock.find('.userBackupButton').on('click', function () {
                $(this).addClass('disabled').off('click');
                backupUserData(user.handle, renderUsers);
            });
            userBlock.find('.userAvatarChange').on('click', () => userBlock.find('.avatarUpload').trigger('click'));
            userBlock.find('.avatarUpload').on('change', async function () {
                if (!(this instanceof HTMLInputElement)) {
                    return;
                }

                const file = this.files[0];
                if (!file) {
                    return;
                }

                await cropAndUploadAvatar(user.handle, file);
                renderUsers();
            });
            userBlock.find('.userAvatarRemove').on('click', async function () {
                await changeAvatar(user.handle, '');
                renderUsers();
            });
            template.find('.usersList').append(userBlock);
        }
    }

    // SillyBunny: load the Window adapter alongside the admin template so startup skips dialog-only code.
    const [templateMarkup, adapter] = await Promise.all([
        renderTemplateAsync('admin'),
        importOrReport(import('./sillybunny-editor/adapters/window-content-dialogs.js'), 'the dialog'),
    ]);
    if (!adapter) return;
    const { adminPanelOptions, loadAdminPanelStyles } = adapter;
    const template = $(templateMarkup);
    // SillyBunny: frame the source form before its nodes move into the Window.
    const adminOptions = adminPanelOptions(template);

    template.find('.adminNav > button').on('click', function () {
        if (this.classList.contains('newUserButton')) {
            return;
        }
        const target = String($(this).data('target-tab'));
        template.find('.navTab').each(function () {
            $(this).toggle(this.classList.contains(target));
        });
    });

    // SillyBunny: keep the generated handle inside the active form after the form is adopted.
    template.find('.createUserDisplayName').on('input', async function () {
        const form = $(this).closest('.userCreateForm');
        const slug = await slugify(String($(this).val()));
        form.find('.createUserHandle').val(slug);
    });

    template.find('.userCreateForm').on('submit', function (event) {
        if (!(event.target instanceof HTMLFormElement)) {
            return;
        }

        event.preventDefault();
        createUser(event.target, () => {
            // SillyBunny: the page leaves through its Cancel (Back) button; an immediate-apply page would have a Back button.
            event.target.closest('dialog.popup')?.querySelector('.sb-dialog__back, .popup-button-cancel')?.click();
            renderUsers();
        });
    });

    // SillyBunny: the new-user form is a pushed Window page with Cancel and Create in its header; Create submits the live form, whose existing submit handler validates and creates.
    template.find('.newUserButton').on('click', function (event) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const form = adminOptions.newUserForm?.();
        if (!form) return;
        void callGenericPopup(form, POPUP_TYPE.CONFIRM, '', {
            okButton: t`Create`,
            cancelButton: t`Cancel`,
            tier: 'window',
            size: 'content',
            title: t`New User`,
            allowVerticalScrolling: true,
            // A refused or failed creation keeps the page open, as the form's own button did.
            onClosing: popup => {
                if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
                form.requestSubmit();
                return false;
            },
            onClose: () => adminOptions.restoreNewUserForm?.(),
        });
    });

    // SillyBunny: the admin view is a Window; its new-user inputs retain their source identities.
    // SillyBunny: load the list first, so that the Window opens at its final height. A failed load still opens it.
    // The rows are shared entity rows, so the Window also waits for their sheet, or the rows would change look when it arrives.
    await Promise.all([
        renderUsers().catch(error => console.error('Error rendering users:', error)),
        loadAdminPanelStyles(),
    ]);
    callGenericPopup(template, POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: false, large: false, allowVerticalScrolling: true, allowHorizontalScrolling: false, ...adminOptions });
}

/**
 * Log out the current user.
 * @returns {Promise<void>}
 */
async function logout() {
    await fetch('/api/users/logout', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
    });

    // On an explicit logout stop auto login
    // to allow user to change username even
    // when auto auth (such as authelia or basic)
    // would be valid
    const urlParams = new URLSearchParams(window.location.search);
    urlParams.set('noauto', 'true');

    window.location.search = urlParams.toString();
}

/**
 * Runs a text through the slugify API endpoint.
 * @param {string} text Text to slugify
 * @returns {Promise<string>} Slugified text
 */
async function slugify(text) {
    try {
        const response = await fetch('/api/users/slugify', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ text }),
        });

        if (!response.ok) {
            throw new Error('Failed to slugify text');
        }

        return response.text();
    } catch (error) {
        console.error('Error slugifying text:', error);
        return text;
    }
}

/**
 * Pings the server to extend the user session.
 */
async function extendUserSession() {
    try {
        const settleUnloaded = notificationStore.expectUnloaded(); // SillyBunny: see below.
        const response = await fetch('/api/ping?extend=1', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        noteServerAnswer(response); // SillyBunny: an account that was signed out is told so.

        if (!response.ok) {
            throw new Error('Ping did not succeed', { cause: response.status });
        }

        // SillyBunny: only the number comes with the ping. The entries load when the notification centre opens.
        settleUnloaded(Number(response.headers.get('X-Unseen-Notifications')) > 0);
        noteServerRun(response.headers.get('X-Server-Run')); // SillyBunny: a page can stay open while the server is started again.
    } catch (error) {
        console.error('Failed to extend user session', error);
    }
}

jQuery(() => {
    $('#logout_button').on('click', () => {
        logout();
    });
    $('#admin_button').on('click', () => {
        openAdminPanel();
    });
    $('#account_button').on('click', () => {
        openUserProfile();
    });
    // SillyBunny: the Data Export rows hold Download Backup and Settings Snapshots instead of the Account popup.
    $('#user_backup_button').on('click', async function () {
        // backupUserData() calls back only on success, and this row stays on screen, so the button
        // is enabled again after a failure too.
        $(this).prop('disabled', true);
        await backupUserData(getCurrentUserHandle(), () => {});
        $(this).prop('disabled', false);
    });
    $('#settings_snapshots_button').on('click', () => {
        viewSettingsSnapshots();
    });
    // SillyBunny: the ping also brings the number of the server's notifications, so it runs without accounts too, and once when the app is ready.
    const ping = async () => {
        if (currentUser || !accountsEnabled) {
            await extendUserSession();
        }
    };
    eventSource.once(event_types.APP_READY, ping);
    setInterval(ping, SESSION_EXTEND_INTERVAL);
});
