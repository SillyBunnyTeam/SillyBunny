import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * A reader never sees half a file: bytes go to a unique temporary file beside the target, which then replaces it.
 * Removes the temporary file if writing or renaming fails.
 * @param {string} path
 * @param {string | Uint8Array} bytes
 */
export function writeAtomically(path, bytes) {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    let replaced = false;
    let tempExistedAlready = false;
    try {
        writeFileSync(temporary, bytes, { flag: 'wx' });
        renameSync(temporary, path);
        replaced = true;
    } catch (error) {
        if (error?.code === 'EEXIST') {
            tempExistedAlready = true;
        }
        throw error;
    } finally {
        if (!replaced && !tempExistedAlready) {
            try {
                rmSync(temporary, { force: true, maxRetries: 3, retryDelay: 50 });
            } catch {
                // Best-effort cleanup so the original write or rename error surfaces.
            }
        }
    }
}
