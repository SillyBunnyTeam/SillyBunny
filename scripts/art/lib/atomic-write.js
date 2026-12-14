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
    try {
        writeFileSync(temporary, bytes, { flag: 'wx' });
        renameSync(temporary, path);
        replaced = true;
    } finally {
        if (!replaced) {
            try {
                rmSync(temporary, { force: true });
            } catch {
                // Best-effort cleanup so the original write or rename error surfaces.
            }
        }
    }
}
