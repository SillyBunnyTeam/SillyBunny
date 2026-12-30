import { getRequestHeaders } from '../script.js';
import { event_types, eventSource } from './events.js';
import { t } from './i18n.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { announceServerUpdate, raiseNotice } from './sillybunny-request-errors.js';
import { isAdmin } from './user.js';
import { accountStorage } from './util/AccountStorage.js';

export const INSTALL_NOTICE_STORAGE_KEY = 'sillybunny_install_notice';
const UPDATE_CHECK_OFF_KEY = 'sillybunny_update_check_off';
/** How often an open page asks the server, which knows whether a new day has begun. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Shows admins a once-a-day notice when this copy is neither a Git checkout nor Docker.
 * The server answers from local state only, so this never reaches GitHub.
 * @param {object} [deps] Overrides for tests.
 * @returns {Promise<boolean>} True when the notice was shown.
 */
export async function doInstallNoticeCheck({
    storage = accountStorage,
    checkAdmin = isAdmin,
    fetchImpl = globalThis.fetch,
    getHeaders = getRequestHeaders,
    notify = (message, title) => globalThis.toastr?.warning(message, title),
    now = new Date(),
} = {}) {
    if (!checkAdmin()) {
        return false;
    }

    const today = now.toDateString();
    if (storage.getItem(INSTALL_NOTICE_STORAGE_KEY) === today) {
        return false;
    }

    let installType = '';
    try {
        const response = await fetchImpl('/api/server-admin/install-type', {
            method: 'POST',
            headers: getHeaders(),
            body: '{}',
        });
        if (!response.ok) {
            return false;
        }
        installType = (await response.json())?.installType ?? '';
    } catch {
        return false;
    }

    storage.setItem(INSTALL_NOTICE_STORAGE_KEY, today);

    if (installType !== 'unsupported') {
        return false;
    }

    notify('This copy of SillyBunny was not installed with Git, so it cannot update. Reinstall with the installer from the latest release to keep getting updates: https://github.com/SillyBunnyTeam/SillyBunny/releases/latest', 'Updates unavailable');
    return true;
}

/** @param {Pick<Storage, 'getItem'>} [storage] */
export function isUpdateCheckOn(storage = accountStorage) {
    return storage.getItem(UPDATE_CHECK_OFF_KEY) !== 'true';
}

/** @param {boolean} isOn */
export function setUpdateCheckOn(isOn) {
    if (isOn) {
        accountStorage.removeItem(UPDATE_CHECK_OFF_KEY);
    } else {
        accountStorage.setItem(UPDATE_CHECK_OFF_KEY, 'true');
    }
}

/** @param {{ changes: number, version: string }} update */
function notifyUpdate({ changes, version }) {
    const text = changes === 1
        ? version ? t`Version ${version} is ready to install with 1 change` : t`1 change is ready to install`
        : version ? t`Version ${version} is ready to install with ${changes} changes` : t`${changes} changes are ready to install`;
    raiseNotice('server-update', { type: 'info', title: t`A new SillyBunny update is available!`, text, from: { page: 'server' }, onclick: () => openShellTarget('server'), action: { name: 'open-page', values: { page: 'server' } } });
}

/**
 * Asks the server, for administrators, whether there is an update to install. The server looks once a day, for all pages and
 * administrators together, and names each update to an administrator once.
 * @param {object} [deps] Overrides for tests.
 * @returns {Promise<boolean>} True when the user was told.
 */
export async function doUpdateCheck({
    storage = accountStorage,
    checkAdmin = isAdmin,
    fetchImpl = globalThis.fetch,
    getHeaders = getRequestHeaders,
    notify = notifyUpdate,
} = {}) {
    if (!checkAdmin() || !isUpdateCheckOn(storage)) {
        return false;
    }
    const response = await fetchImpl('/api/server-admin/available-update', { method: 'POST', headers: getHeaders(), body: '{}' }).catch(() => null);
    const { update = null } = response?.ok ? await response.json() : {};
    if (update) {
        notify(update);
    }
    return Boolean(update);
}

/**
 * Runs the checks once the app is ready. APP_READY auto-fires for late listeners, so this is safe at any point.
 */
export function initInstallNotice() {
    const checkForUpdate = () => void doUpdateCheck().catch(error => console.debug('[SillyBunny] Update check failed.', error));
    eventSource.once(event_types.APP_READY, () => {
        announceServerUpdate();
        void doInstallNoticeCheck().catch(error => console.debug('[SillyBunny] Install notice check failed.', error));
        checkForUpdate();
        setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
    });
}
