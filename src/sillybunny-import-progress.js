const PROGRESS_INTERVAL_MS = 5000;

/**
 * Writes the start, the progress and the end of a SillyTavern import to the server console. A large import can run
 * for minutes with no other output, and a user who sees no output can stop the server while it writes the account.
 * The progress lines come from `addFile()` and not from a timer, because a failed import does not call `finish()`,
 * so nothing would stop the timer.
 * @param {object} options
 * @param {string} options.handle Handle of the account that receives the data
 * @param {'folder'|'zip'} options.source
 * @param {() => number} [options.now] Clock in milliseconds
 * @param {(line: string) => void} [options.log]
 * @returns {{ addFile: () => void, finish: () => void }} Call `addFile()` once for each imported file, and `finish()` only after the import succeeds.
 */
export function startImportProgressLog({ handle, source, now = Date.now, log = console.info }) {
    const startedAt = now();
    let lastLineAt = startedAt;
    let importedFiles = 0;

    const sourceName = source === 'zip' ? 'a SillyTavern backup ZIP' : 'a SillyTavern folder';
    log(`Importing ${sourceName} for "${handle}". Keep SillyBunny running until the import finishes.`);

    const addFile = () => {
        importedFiles++;
        const time = now();
        if (time - lastLineAt >= PROGRESS_INTERVAL_MS) {
            lastLineAt = time;
            log(`SillyTavern import for "${handle}": ${formatFileCount(importedFiles)} imported so far.`);
        }
    };

    const finish = () => {
        log(`SillyTavern import for "${handle}" finished: ${formatFileCount(importedFiles)} in ${formatDuration(now() - startedAt)}.`);
    };

    return { addFile, finish };
}

/**
 * @param {number} count
 * @returns {string}
 */
function formatFileCount(count) {
    return count === 1 ? '1 file' : `${count} files`;
}

/**
 * @param {number} milliseconds
 * @returns {string}
 */
function formatDuration(milliseconds) {
    if (milliseconds < 1000) {
        return 'under 1 s';
    }

    const roundedSeconds = Math.round(milliseconds / 1000);
    return roundedSeconds < 60 ? `${roundedSeconds} s` : `${Math.floor(roundedSeconds / 60)} min ${roundedSeconds % 60} s`;
}
