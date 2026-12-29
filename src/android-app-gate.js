import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const ANDROID_APP_UPDATE_REQUIRED = 'android_app_update_required';

// The app configures git only through these variables, and simple-git 4 removes each inherited
// GIT_* variable that the allowEnvironment option does not name.
const ANDROID_APP_GIT_ENVIRONMENT = Object.freeze([
    'GIT_EXEC_PATH',
    'GIT_TEMPLATE_DIR',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_CONFIG_GLOBAL',
    'GIT_ATTR_NOSYSTEM',
    'GIT_SSL_CAINFO',
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
]);

export function isAndroidApp() {
    return process.env.SILLYBUNNY_ANDROID_APP === '1';
}

export function getAndroidAppGitOptions() {
    return isAndroidApp() ? { allowEnvironment: ANDROID_APP_GIT_ENVIRONMENT } : {};
}

async function updateBlockedStatus(status) {
    const directory = process.env.SILLYBUNNY_ANDROID_STATUS_DIR;
    if (!directory) {
        return;
    }

    const statusPath = path.join(directory, 'update-blocked.json');
    let temporaryPath = null;
    try {
        if (!status) {
            await fs.rm(statusPath, { force: true });
            return;
        }

        await fs.mkdir(directory, { recursive: true });
        temporaryPath = `${statusPath}.${randomUUID()}.tmp`;
        await fs.writeFile(temporaryPath, `${JSON.stringify(status)}\n`, { encoding: 'utf8', flag: 'wx' });
        await fs.rename(temporaryPath, statusPath);
        temporaryPath = null;
    } catch (error) {
        console.warn('Failed to update the Android update-blocked status file.', error);
    } finally {
        if (temporaryPath) {
            await fs.rm(temporaryPath, { force: true }).catch(error => console.warn('Failed to remove the temporary Android update-blocked status file.', error));
        }
    }
}

/**
 * @typedef {object} AndroidAppGate
 * @property {boolean} blocked
 * @property {any} [commit] The commit that was looked at, or null when the reference names none
 * @property {number|null} [required]
 * @property {number} [installed]
 * @property {string|null} [reason]
 * @property {any} [upstream] The commit that is blocked
 */

/**
 * Compares the installed app with the one that a commit needs, and changes nothing.
 * @returns {Promise<AndroidAppGate>}
 */
export async function inspectAndroidAppGate(git, { ref }) {
    if (!isAndroidApp()) {
        return { blocked: false };
    }

    if (typeof ref !== 'string' || ref.length === 0 || ref.startsWith('-')) {
        throw new Error('Invalid git reference.');
    }

    const installedVersion = process.env.SILLYBUNNY_ANDROID_APP_VERSION_CODE ?? '';
    const installedInteger = /^\d+$/.test(installedVersion) ? BigInt(installedVersion) : 0n;
    const installed = Number(installedInteger);
    let required = null;
    let reason = null;
    let commit = null;

    try {
        commit = (await git.revparse([ref])).trim();
    } catch {
        // An unresolved ref cannot be verified as compatible with the installed APK.
        reason = 'missing';
    }

    if (!reason) {
        let treeEntry = null;
        if (typeof git.raw === 'function') {
            try {
                treeEntry = (await git.raw(['ls-tree', '--name-only', commit, '--', 'android/min-app-version'])).trim();
            } catch {
                // Fall back to direct git.show when a test double does not stub ls-tree.
                treeEntry = null;
            }
        }

        if (treeEntry === '') {
            // The commit tree genuinely omits android/min-app-version (predates APK gates).
            reason = 'missing';
        } else {
            let value;
            try {
                value = (await git.show([`${commit}:android/min-app-version`])).trim();
            } catch (error) {
                if (treeEntry === 'android/min-app-version') {
                    // The file exists in the target commit tree, so failing to read its blob on a
                    // partial clone is a transient network/promisor failure — never poison update-blocked.json.
                    throw new Error(`Could not read android/min-app-version for ${commit}: ${error?.message || 'git show failed'}`);
                }
                // Branches without this file predate the APK launch-token and update gates.
                reason = 'missing';
            }

            if (!reason) {
                if (/^\d+$/.test(value)) {
                    const numeric = Number(value);
                    required = Number.isFinite(numeric) ? numeric : Number.MAX_SAFE_INTEGER;
                    // Compare before numeric serialization so rounding cannot allow newer code.
                    if (BigInt(value) > installedInteger) {
                        reason = 'newer';
                    }
                } else {
                    reason = 'invalid';
                }
            }
        }
    }

    return { blocked: Boolean(reason), commit, required, installed, reason };
}

/**
 * Compares the versions for an update that is about to run, and tells the app when it blocks the update.
 * @returns {Promise<AndroidAppGate>}
 */
export async function checkAndroidAppGate(git, { ref, branch }) {
    const { blocked, commit, required, installed, reason } = await inspectAndroidAppGate(git, { ref });
    if (!isAndroidApp()) {
        return { blocked };
    }

    if (!blocked) {
        await updateBlockedStatus(null);
        return { blocked: false, commit };
    }

    await updateBlockedStatus({ required, installed, reason, upstream: commit, branch });
    return { blocked: true, required, installed, reason, upstream: commit };
}
