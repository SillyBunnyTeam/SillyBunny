import { getRequestHeaders } from '../script.js';
import { event_types, eventSource } from './events.js';
import { t } from './i18n.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { isAdmin } from './user.js';
import { accountStorage } from './util/AccountStorage.js';

export const INSTALL_NOTICE_STORAGE_KEY = 'sillybunny_install_notice';
/** The day of the last check, and the commit that the user was told of. */
const UPDATE_CHECK_STORAGE_KEY = 'sillybunny_update_check';
const UPDATE_CHECK_OFF_KEY = 'sillybunny_update_check_off';
/** How often an open page looks whether a new day has begun. */
const DAY_CHECK_INTERVAL_MS = 60 * 60 * 1000;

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
    notify = (message, title) => globalThis.toastr?.warning(message, title, { timeOut: 0, extendedTimeOut: 0, closeButton: true }),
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

function readLastCheck(storage) {
    try {
        const { day = '', commit = '' } = JSON.parse(storage.getItem(UPDATE_CHECK_STORAGE_KEY)) ?? {};
        return { day, commit };
    } catch {
        return { day: '', commit: '' };
    }
}

/** @param {{ changes: number, version: string }} update */
function notifyUpdate({ changes, version }) {
    const text = changes === 1
        ? version ? t`Version ${version} is ready to install with 1 change` : t`1 change is ready to install`
        : version ? t`Version ${version} is ready to install with ${changes} changes` : t`${changes} changes are ready to install`;
    globalThis.toastr?.info(text, t`A new SillyBunny update is available!`, { escapeHtml: true, onclick: () => openShellTarget('server') });
}

/**
 * Asks the server, for administrators and at most once a day, whether GitHub has an update, and tells the user of each update once.
 * A check that fails leaves the day open, so the next one tries again.
 * @param {object} [deps] Overrides for tests.
 * @returns {Promise<boolean>} True when the user was told.
 */
export async function doUpdateCheck({
    storage = accountStorage,
    checkAdmin = isAdmin,
    fetchImpl = globalThis.fetch,
    getHeaders = getRequestHeaders,
    notify = notifyUpdate,
    now = new Date(),
} = {}) {
    const last = readLastCheck(storage);
    const day = now.toDateString();
    if (!checkAdmin() || !isUpdateCheckOn(storage) || last.day === day) {
        return false;
    }
    const response = await fetchImpl('/api/server-admin/available-update', { method: 'POST', headers: getHeaders(), body: '{}' }).catch(() => null);
    if (!response?.ok) {
        return false;
    }
    const { update } = await response.json();
    const isNews = Boolean(update) && update.commit !== last.commit;
    storage.setItem(UPDATE_CHECK_STORAGE_KEY, JSON.stringify({ day, commit: update?.commit ?? last.commit }));
    if (isNews) {
        notify(update);
    }
    return isNews;
}

/**
 * Runs the checks once the app is ready. APP_READY auto-fires for late listeners, so this is safe at any point.
 */
export function initInstallNotice() {
    const checkForUpdate = () => void doUpdateCheck().catch(error => console.debug('[SillyBunny] Update check failed.', error));
    eventSource.once(event_types.APP_READY, () => {
        void doInstallNoticeCheck().catch(error => console.debug('[SillyBunny] Install notice check failed.', error));
        checkForUpdate();
        setInterval(checkForUpdate, DAY_CHECK_INTERVAL_MS);
    });
}
