import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import yauzl from 'yauzl';

import { DEFAULT_USER } from '../src/constants.js';
import { readReply, startAccountServer } from './util/user-account-harness.js';

jest.setTimeout(30000);

const SOURCE_HANDLE = 'backup-source';

// A Linux file name can hold a backslash or a colon. Windows cannot create these files, so there is nothing to back up there.
const describeWhereNamesAllowed = process.platform === 'win32' ? describe.skip : describe;

// Names that archiver cleaned when it wrote the backup. The restore reader (yauzl) refuses the whole archive for an
// entry that keeps a backslash, a drive prefix or a leading slash or `..`.
const ODD_FILES = {
    'settings.json': '{"theme":"bunny"}',
    '..\\top-dotdot.json': '{"odd":"dotdot"}',
    '\\leading-backslash.json': '{"odd":"backslash"}',
    'C:drive.json': '{"odd":"drive"}',
    '..\\characters\\hero.json': '{"odd":"hero"}',
    'chats/back\\slash.json': '{"odd":"slash"}',
};

let harness;
let targetRoot;
let admin;

function writeSourceFolder() {
    const sourceRoot = harness.userRoot(SOURCE_HANDLE);
    for (const [name, content] of Object.entries(ODD_FILES)) {
        const filePath = path.join(sourceRoot, ...name.split('/'));
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content);
    }
}

async function backupSourceFolder(options) {
    const chunks = [];
    const output = new PassThrough();
    output.on('data', chunk => chunks.push(chunk));
    await harness.users.createBackupArchive(SOURCE_HANDLE, output, options);
    return Buffer.concat(chunks);
}

// The way the restore opens an archive: yauzl with its default checks on every entry name.
function listEntryNames(zipBuffer) {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (error, zipfile) => {
            if (error) {
                reject(error);
                return;
            }
            const names = [];
            zipfile.on('error', reject);
            zipfile.on('end', () => resolve(names.sort()));
            zipfile.on('entry', (entry) => {
                names.push(entry.fileName);
                zipfile.readEntry();
            });
            zipfile.readEntry();
        });
    });
}

describeWhereNamesAllowed('a backup of a user folder with file names that the restore refuses as they are', () => {
    beforeAll(async () => {
        harness = await startAccountServer();
        targetRoot = harness.userRoot(DEFAULT_USER.handle);
    });

    beforeEach(async () => {
        await harness.reset();
        fs.rmSync(harness.userRoot(SOURCE_HANDLE), { recursive: true, force: true, maxRetries: 5 });
        admin = await harness.loginAs(DEFAULT_USER);
    });

    afterAll(async () => {
        await harness?.close();
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('is written with the names archiver gave them and restores: %s', async (_label, options) => {
        writeSourceFolder();

        const zipBuffer = await backupSourceFolder(options);

        expect(await listEntryNames(zipBuffer)).toEqual([
            'characters/hero.json',
            'chats/back/slash.json',
            'drive.json',
            'leading-backslash.json',
            'settings.json',
            'top-dotdot.json',
        ]);

        const reply = await readReply(await admin.upload('/api/users/import-sillytavern/zip', 'backup.zip', zipBuffer));

        expect(reply.status).toBe(200);
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'settings.json'), 'utf8'))).toEqual({ theme: 'bunny' });
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'characters', 'hero.json'), 'utf8'))).toEqual({ odd: 'hero' });
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'chats', 'back', 'slash.json'), 'utf8'))).toEqual({ odd: 'slash' });
    });
});
