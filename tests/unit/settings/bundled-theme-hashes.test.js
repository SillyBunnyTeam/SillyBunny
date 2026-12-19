import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const testsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const themesDirectory = path.join(testsDirectory, '..', 'default', 'content', 'themes');
const contentManagerSource = fs.readFileSync(path.join(testsDirectory, '..', 'src', 'endpoints', 'content-manager.js'), 'utf8');

/*
 * hashes[name] lists the SHA-256 of every version of a bundled theme file, the current one last. When you change a
 * theme file, append its new hash here. The hash of the file it replaces then has to be in the stale list of
 * src/endpoints/content-manager.js (CONTRAST_REVISED_THEME_HASHES, or the Libadwaita Light entry of
 * MANAGED_BUNDLED_THEMES). Without it, a user who still has the old copy never gets the new file.
 * The table starts at the version that the first contrast revision replaced, because earlier versions have no stale list,
 * except that it also holds the older versions of Dark V 1.0 and Black Orange.
 */
const hashes = JSON.parse(fs.readFileSync(path.join(testsDirectory, 'support', 'fixtures', 'bundled-theme-hashes.json'), 'utf8'));

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const HASH_PATTERN = /[0-9a-f]{64}/g;

/**
 * Reads the stale hashes of every managed theme from the source text of content-manager.js. The two tables are not
 * exported and a reconcile run needs the old file contents, so the text is the only way to read them.
 * @returns {Map<string, Set<string>>} Theme name to its stale hashes
 */
function readStaleHashes() {
    const stale = new Map();
    const add = (name, text) => stale.set(name, new Set([...(stale.get(name) ?? []), ...text.match(HASH_PATTERN) ?? []]));

    const table = contentManagerSource.match(/const CONTRAST_REVISED_THEME_HASHES = Object\.freeze\(\{([\s\S]*?)\n\}\);/)?.[1];
    expect(table).toBeDefined();
    for (const entry of table.matchAll(/^ {4}(?:'([^']+)'|([\w]+)): (\[[^\]]*\]|'[0-9a-f]{64}'),?$/gm)) {
        add(entry[1] ?? entry[2], entry[3]);
    }

    const libadwaita = contentManagerSource.match(/bundledPath: 'themes\/Libadwaita Light\.json',\s*staleHashes: Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1];
    expect(libadwaita).toBeDefined();
    add('Libadwaita Light', libadwaita);

    return stale;
}

const themeNames = fs.readdirSync(themesDirectory).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).sort();

describe('bundled theme files and their stale hashes', () => {
    test('the table lists every bundled theme and no other', () => {
        expect(Object.keys(hashes).sort()).toEqual(themeNames);
    });

    test.each(themeNames)('%s: the file has the newest hash of the table', (name) => {
        const current = sha256(fs.readFileSync(path.join(themesDirectory, `${name}.json`)));

        expect(hashes[name].at(-1)).toBe(current);
    });

    test('every earlier version of a theme is in the stale list that replaces it', () => {
        const stale = readStaleHashes();

        const missing = Object.entries(hashes).flatMap(([name, versions]) => {
            return versions.slice(0, -1).filter(hash => !stale.get(name)?.has(hash)).map(hash => `${name}: ${hash}`);
        });

        expect(missing).toEqual([]);
    });

    test('no stale list holds the current file or a theme that is not bundled', () => {
        const stale = readStaleHashes();

        const wrong = [...stale].flatMap(([name, set]) => {
            return !hashes[name] ? [`${name}: no bundled file`] : [...set].filter(hash => hash === hashes[name].at(-1)).map(hash => `${name}: ${hash}`);
        });

        expect(wrong).toEqual([]);
    });
});
