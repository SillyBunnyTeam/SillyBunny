import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

function stringsBetween(source, start, end) {
    const from = source.indexOf(start);
    expect(from).toBeGreaterThan(-1);
    const list = source
        .slice(from + start.length, source.indexOf(end, from))
        .replace(/\/\/[^\n]*/g, '')
        .replace('SETTINGS_FILE', '\'settings.json\'');
    return [...list.matchAll(/['"]([^'"]*)['"]/g)].map(match => match[1]).filter(Boolean);
}

function exportedString(source, name) {
    const match = source.match(new RegExp(`export const ${name} = ['"]([^'"]+)['"]`));
    expect(match).not.toBeNull();
    return match[1];
}

describe('the folder import of the Android app', () => {
    test('finds an account folder by the same names as the server', () => {
        const server = stringsBetween(read('src/endpoints/users-private.js'), 'const LIKELY_IMPORT_MARKERS = [', '];');
        const app = stringsBetween(read('android/app/src/main/java/io/github/sillybunnyteam/sillybunny/web/files/SillyTavernFolder.kt'), 'val MARKERS = setOf(', ')\n');

        expect(server).toContain('settings.json');
        expect(app).toEqual(server);
    });

    test('copies the same top-level account entries that the server imports', () => {
        const constantsSource = read('src/constants.js');
        const templateDirs = stringsBetween(constantsSource, 'export const USER_DIRECTORY_TEMPLATE = Object.freeze({', '});')
            .map(relativePath => relativePath.split('/')[0])
            .filter(Boolean);
        const serverTopLevel = [...new Set([
            exportedString(constantsSource, 'SETTINGS_FILE'),
            exportedString(read('src/endpoints/secrets.js'), 'SECRETS_FILE'),
            exportedString(read('src/entity-date-added.js'), 'ENTITY_DATE_ADDED_FILE'),
            exportedString(read('src/entity-last-chat.js'), 'ENTITY_LAST_CHAT_FILE'),
            ...templateDirs,
        ])];
        const app = stringsBetween(read('android/app/src/main/java/io/github/sillybunnyteam/sillybunny/web/files/SillyTavernFolder.kt'), 'val IMPORTABLE_TOP_LEVEL = setOf(', ')\n');

        expect(app).toEqual(serverTopLevel);
    });
});
