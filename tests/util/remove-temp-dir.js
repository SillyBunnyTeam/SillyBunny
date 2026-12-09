import fs from 'node:fs';

/**
 * Removes a temporary folder in a test teardown.
 * A server, a journal flush or a file handle that is still closing can write into the folder while it is removed,
 * which makes a plain recursive remove fail with ENOTEMPTY, EBUSY or EPERM. Node.js retries these codes.
 * @param {string} directory
 */
export function removeTempDir(directory) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
