import { StatedError } from './sillybunny-request-errors.js';

const ANDROID_HOST_API = Symbol.for('sillybunny.androidHost');

const FAILURES = {
    notFound: 'No SillyTavern user data was found there. Point to the app folder, its data folder, or a specific user folder.',
    noExtensions: 'No third-party extensions folder was found in that SillyTavern account.',
    several: 'Multiple SillyTavern user folders were found. Please point to the exact user folder you want to import.',
    storage: 'Not enough free storage.',
};
const UNREADABLE = 'Failed to import that SillyTavern folder.';

/**
 * A folder to import, before the server has a path to it.
 * @typedef {object} ImportFolder
 * @property {string} name What the user is asked to confirm.
 * @property {(onProgress?: (done: number, total: number) => void) => Promise<string>} open Gives the path that the server reads.
 * @property {() => void} close Ends the use of the path.
 */

/**
 * Whether the page runs in an Android app that can pick a folder. The server has no permission to read a path that the
 * user types there, because Android gives an app only the folders that the user picks. A browser and an older app
 * answer false.
 * @returns {boolean}
 */
export function picksImportFolder() {
    return Boolean(globalThis[ANDROID_HOST_API]?.folders);
}

/**
 * @param {'account' | 'extensions'} part What `open()` copies for the server.
 * @returns {Promise<ImportFolder | null>} Null when the user picks none.
 * @throws {StatedError} When the folder holds no account, with a message for the user.
 */
export async function pickImportFolder(part) {
    const { folders } = globalThis[ANDROID_HOST_API];
    const picked = expectState(await folders.pick(), 'picked');
    if (!picked) {
        return null;
    }
    let closed = false;
    return {
        name: picked.name,
        open: async (onProgress) => {
            const copied = expectState(await folders.copy(part, onProgress), 'copied');
            if (!copied) {
                throw new StatedError(UNREADABLE);
            }
            return copied.path;
        },
        close: () => {
            if (closed) return;
            closed = true;
            folders.release();
        },
    };
}

/**
 * @param {string} path
 * @returns {ImportFolder}
 */
export function typedImportFolder(path) {
    return { name: path, open: async () => path, close: () => {} };
}

function expectState(answer, state) {
    if (answer.state === 'failed') {
        throw new StatedError(FAILURES[answer.reason] ?? UNREADABLE);
    }
    return answer.state === state ? answer : null;
}
