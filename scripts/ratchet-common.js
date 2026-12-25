import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function compareCodeUnits(left, right) {
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
}

function resolveEntryPath(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync.native(resolved);
    } catch {
        return resolved;
    }
}

export function isEntryPoint(entryArg, moduleUrl) {
    if (!entryArg) {
        return false;
    }
    const left = resolveEntryPath(entryArg);
    const right = resolveEntryPath(fileURLToPath(moduleUrl));
    return process.platform === 'win32'
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
}
