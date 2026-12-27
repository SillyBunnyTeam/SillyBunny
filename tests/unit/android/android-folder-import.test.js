import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** The quoted strings between two texts, with the server's file name constant resolved. */
function stringsBetween(source, start, end) {
    const from = source.indexOf(start);
    expect(from).toBeGreaterThan(-1);
    const list = source.slice(from + start.length, source.indexOf(end, from)).replace('SETTINGS_FILE', '\'settings.json\'');
    return [...list.matchAll(/['"]([^'"]+)['"]/g)].map(match => match[1]);
}

describe('the folder import of the Android app', () => {
    test('finds an account folder by the same names as the server', () => {
        const server = stringsBetween(read('src/endpoints/users-private.js'), 'const LIKELY_IMPORT_MARKERS = [', '];');
        const app = stringsBetween(read('android/app/src/main/java/io/github/sillybunnyteam/sillybunny/web/files/SillyTavernFolder.kt'), 'val MARKERS = setOf(', ')\n');

        expect(server).toContain('settings.json');
        expect(app).toEqual(server);
    });
});
