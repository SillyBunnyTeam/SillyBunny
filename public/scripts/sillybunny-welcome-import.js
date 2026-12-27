import { typedImportFolder } from './sillybunny-android-folders.js';

const FOLDER_ENDPOINT = '/api/users/import-sillytavern/folder';
const ZIP_ENDPOINT = '/api/users/import-sillytavern/zip';

/**
 * @typedef {{ status: 'imported', message: string } | { status: 'failed', message: string }
 *     | { status: 'empty' } | { status: 'cancelled' } | { status: 'busy' }} ImportResult
 */

/**
 * @typedef {object} ImportHooks
 * @property {() => void} [onStart] Called once, after the user confirms and before the request. An import that is
 *     cancelled, that has no folder path, or that comes while another runs never calls it.
 */

/**
 * Runs the SillyTavern imports of the server for the Welcome dialog. An import replaces the settings of the account,
 * so the marker is set before the request: the boot after the reload must not show Welcome to an account that
 * the user has just filled with their own data. A failed request clears the marker again and stays on the page. That
 * is a guess: the server copies section by section, so a failure part-way may have replaced earlier sections, and a
 * gateway timeout can arrive after the server finished.
 * @param {object} deps
 * @param {(endpoint: string, options: { body: unknown, useFormData?: boolean }) => Promise<{ message?: string }>} deps.request
 * @param {(sourceName: string) => Promise<boolean>} deps.confirm Asks the user to replace the data of the account.
 * @param {() => void} deps.reload
 * @param {() => void} deps.markImportPending
 * @param {() => void} deps.clearImportPending
 */
export function createSillyTavernImport({ request, confirm, reload, markImportPending, clearImportPending }) {
    let busy = false;

    /**
     * @param {string} sourceName What the user is asked to confirm.
     * @param {string} endpoint
     * @param {() => Promise<{ body: unknown, useFormData?: boolean }>} prepare Runs after the user confirms.
     * @param {(() => void) | undefined} onStart
     * @returns {Promise<ImportResult>}
     */
    async function run(sourceName, endpoint, prepare, onStart) {
        if (busy) {
            return { status: 'busy' };
        }
        busy = true;
        try {
            if (!(await confirm(sourceName))) {
                return { status: 'cancelled' };
            }
            try {
                onStart?.();
                const options = await prepare();
                markImportPending();
                const result = await request(endpoint, options);
                reload();
                return { status: 'imported', message: result?.message ?? '' };
            } catch (error) {
                clearImportPending();
                return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
            }
        } finally {
            busy = false;
        }
    }

    /**
     * @param {() => Promise<import('./sillybunny-android-folders.js').ImportFolder | null>} pick
     * @param {ImportHooks} [hooks]
     * @returns {Promise<ImportResult>}
     */
    async function importPickedFolder(pick, { onStart } = {}) {
        let folder;
        try {
            folder = await pick();
        } catch (error) {
            return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
        }
        if (!folder) {
            return { status: 'cancelled' };
        }
        try {
            return await run(folder.name, FOLDER_ENDPOINT, async () => ({ body: { sourcePath: await folder.open() } }), onStart);
        } finally {
            folder.close();
        }
    }

    return {
        importPickedFolder,

        /**
         * @param {string} sourcePath The folder on the server.
         * @param {ImportHooks} [hooks]
         * @returns {Promise<ImportResult>}
         */
        async importFolder(sourcePath, hooks) {
            const path = String(sourcePath ?? '').trim();
            if (!path) {
                return { status: 'empty' };
            }
            return importPickedFolder(async () => typedImportFolder(path), hooks);
        },

        /**
         * @param {File} file The backup ZIP.
         * @param {ImportHooks} [hooks]
         * @returns {Promise<ImportResult>}
         */
        async importZip(file, { onStart } = {}) {
            const body = new FormData();
            body.append('avatar', file, file.name);
            return run(file.name, ZIP_ENDPOINT, async () => ({ body, useFormData: true }), onStart);
        },
    };
}
