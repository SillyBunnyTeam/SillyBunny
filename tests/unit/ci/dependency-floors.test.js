import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readText = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');
const manifest = JSON.parse(readText('package.json'));
const npmLock = JSON.parse(readText('package-lock.json')).packages;
const bunLock = readText('bun.lock');

/**
 * Splits a version or a range into its three numbers; a range gives the lowest version that it allows.
 * @param {string} text Text such as '1.6.1', '^3.4.0' or '~1.2.3'
 * @returns {number[]} Major, minor and patch
 */
function lowestVersion(text) {
    const match = text.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) {
        throw new Error(`No version in "${text}"`);
    }
    return match.slice(1).map(Number);
}

function isAtLeast(text, floor) {
    const [actual, wanted] = [lowestVersion(text), lowestVersion(floor)];
    for (let index = 0; index < 3; index++) {
        if (actual[index] !== wanted[index]) {
            return actual[index] > wanted[index];
        }
    }
    return true;
}

/** The text of the line that Bun's lock file keeps for a package, such as '"yauzl": ["yauzl@3.4.0", ...'. */
function bunLockLine(name) {
    const line = bunLock.split('\n').find(entry => entry.trimStart().startsWith(`"${name}": [`));
    if (!line) {
        throw new Error(`bun.lock has no entry for ${name}`);
    }
    return line;
}

describe('dependency floors that only the lock files keep', () => {
    // An older @jimp/core reads the header of an image with a file-type that a crafted header sends into a loop that
    // blocks the event loop, so one request freezes the server. package.json may allow an older range than the lock.
    test.each([
        ['package-lock.json', () => npmLock['node_modules/@jimp/core'].version, () => npmLock['node_modules/@jimp/core'].dependencies['file-type']],
        ['bun.lock', () => bunLockLine('@jimp/core').match(/"@jimp\/core@([^"]+)"/)[1], () => bunLockLine('@jimp/core').match(/"file-type": "([^"]+)"/)[1]],
    ])('%s holds @jimp/core 1.6.1 or later, which takes file-type 21.3.3 or later', (_file, coreVersion, fileTypeRange) => {
        expect(isAtLeast(coreVersion(), '1.6.1')).toBe(true);
        expect(isAtLeast(fileTypeRange(), '21.3.3')).toBe(true);
    });

    test('package-lock.json holds a top-level file-type of 21.3.3 or later, where @jimp/core finds it', () => {
        expect(isAtLeast(npmLock['node_modules/file-type'].version, '21.3.3')).toBe(true);
    });

    // An older yauzl stalls the import of a backup ZIP and leaves a truncated file.
    test('package.json allows yauzl 3.4.0 or later and both lock files hold it', () => {
        expect(isAtLeast(manifest.dependencies.yauzl, '3.4.0')).toBe(true);
        expect(isAtLeast(npmLock['node_modules/yauzl'].version, '3.4.0')).toBe(true);
        expect(isAtLeast(bunLockLine('yauzl').match(/"yauzl@([^"]+)"/)[1], '3.4.0')).toBe(true);
    });
});

describe('dependency pins', () => {
    // 4.2 sends HTTP/2 requests that never finish under Bun. Raise the pin only after a translate call under Bun
    // finishes with the newer release.
    test('bing-translate-api stays at exactly 4.1.0 in package.json and in both lock files', () => {
        expect(manifest.dependencies['bing-translate-api']).toBe('4.1.0');
        expect(npmLock['node_modules/bing-translate-api'].version).toBe('4.1.0');
        expect(bunLockLine('bing-translate-api')).toContain('"bing-translate-api@4.1.0"');
    });
});

describe('lock file parity', () => {
    /** Every package version that package-lock.json installs, as "name@version" (an npm alias is named by its real package). */
    function npmPackages() {
        const names = new Set();
        for (const [key, entry] of Object.entries(npmLock)) {
            if (key && !entry.link) {
                names.add(`${entry.name ?? key.split('node_modules/').pop()}@${entry.version}`);
            }
        }
        return names;
    }

    /** Every package version that bun.lock holds, as "name@version" (bun.lock is JSON with trailing commas). */
    function bunPackages() {
        const parsed = JSON.parse(bunLock.replace(/,(\s*[}\]])/g, '$1'));
        return new Set(Object.values(parsed.packages).map(([id]) => id));
    }

    // Bun and npm installs must resolve to the same versions, so a floor read from one lock file holds for the other.
    test('package-lock.json and bun.lock hold the same package versions', () => {
        const npm = npmPackages();
        const bun = bunPackages();
        expect({
            onlyInPackageLock: [...npm].filter(id => !bun.has(id)).sort(),
            onlyInBunLock: [...bun].filter(id => !npm.has(id)).sort(),
        }).toEqual({ onlyInPackageLock: [], onlyInBunLock: [] });
    });
});
