import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

import { setConfigFilePath } from '../../../src/util.js';
import { USER_DIRECTORY_TEMPLATE } from '../../../src/constants.js';

let root;
let DataMaidService;

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-data-maid-fonts-'));
    // Importing the service reads the config file, so the path is set first.
    fs.copyFileSync(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)), path.join(root, 'config.yaml'));
    setConfigFilePath(path.join(root, 'config.yaml'));
    ({ DataMaidService } = await import('../../../src/endpoints/data-maid.js'));
});

afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

function createUser(fontNames, settings) {
    const userRoot = fs.mkdtempSync(path.join(root, 'user-'));
    const directories = { root: userRoot };
    for (const [key, relative] of Object.entries(USER_DIRECTORY_TEMPLATE)) {
        directories[key] = path.join(userRoot, relative);
        fs.mkdirSync(directories[key], { recursive: true });
    }
    directories.backups = path.join(userRoot, 'backups');
    fs.mkdirSync(directories.backups, { recursive: true });
    for (const name of fontNames) {
        fs.writeFileSync(path.join(directories.files, name), 'x');
    }
    if (settings !== undefined) {
        fs.writeFileSync(path.join(userRoot, 'settings.json'), JSON.stringify(settings));
    }
    return directories;
}

const looseFiles = async (directories) => {
    const report = await new DataMaidService('fonts-test', directories).generateReport();
    return report.files.map(file => path.basename(file)).sort();
};

describe('Data Maid and imported fonts', () => {
    test('an imported font is not a loose file, any other unreferenced file still is', async () => {
        const directories = createUser(['sb-font-0123456789ab.woff2', 'sb-font-ffffffffffff.ttf', '_sbca_organization.json', 'loose.txt', 'my-sb-font-0123456789ab.woff2']);

        expect(await looseFiles(directories)).toEqual(['loose.txt', 'my-sb-font-0123456789ab.woff2']);
    });

    test('a font file that the saved fonts name is kept and one that they do not name is loose', async () => {
        const directories = createUser(['sb-font-0123456789ab.woff2', 'sb-font-ffffffffffff.ttf'], {
            power_user: { sb_fonts: [{ id: 'a', family: 'Mine', file: '/user/files/sb-font-0123456789ab.woff2' }] },
        });

        expect(await looseFiles(directories)).toEqual(['sb-font-ffffffffffff.ttf']);
    });

    test('a settings file without saved fonts makes every font file loose', async () => {
        const directories = createUser(['sb-font-0123456789ab.woff2'], { power_user: {} });

        expect(await looseFiles(directories)).toEqual(['sb-font-0123456789ab.woff2']);
    });

    test('a saved fonts value of the wrong type keeps every font file', async () => {
        const directories = createUser(['sb-font-0123456789ab.woff2'], { power_user: { sb_fonts: 'broken' } });

        expect(await looseFiles(directories)).toEqual([]);
    });
});
