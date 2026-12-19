import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { unzipSync } from 'fflate';
import yauzl from 'yauzl';

import { DEFAULT_USER } from '../../../src/constants.js';
import { readReply, startAccountServer } from '../../support/util/user-account-harness.js';

jest.setTimeout(30000);

const SOURCE_HANDLE = 'backup-source';

// A Linux file name can hold a backslash or a colon. Windows cannot create these files, so there is nothing to back up there.
const describeWhereNamesAllowed = process.platform === 'win32' ? describe.skip : describe;

// File names that need normalization before entering a backup ZIP. The restore reader (yauzl) refuses the whole archive
// for an entry that keeps a backslash, a drive prefix, a leading slash, or a `..` segment; secrets excluded after
// normalization must also stay out.
const ODD_FILES = {
    'settings.json': '{"theme":"bunny"}',
    '..\\top-dotdot.json': '{"odd":"dotdot"}',
    '\\leading-backslash.json': '{"odd":"backslash"}',
    'C:drive.json': '{"odd":"drive"}',
    '..\\characters\\hero.json': '{"odd":"hero"}',
    'chats/back\\slash.json': '{"odd":"slash"}',
    'chats/foo\\..\\bar.json': '{"odd":"resolved-dotdot"}',
    '\\..': '{"odd":"dropped-root-dotdot"}',
    'foo\\..': '{"odd":"dropped-sub-dotdot"}',
    'a\\..\\secrets.json': '{"api_key":"must-exclude-dotdot-secret"}',
    '.\\secrets.json': '{"api_key":"must-exclude-dot-secret"}',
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
    ])('is written with yauzl-safe normalized names and restores: %s', async (_label, options) => {
        writeSourceFolder();

        const zipBuffer = await backupSourceFolder(options);

        expect(await listEntryNames(zipBuffer)).toEqual([
            'characters/hero.json',
            'chats/back/slash.json',
            'chats/bar.json',
            'drive.json',
            'leading-backslash.json',
            'settings.json',
            'top-dotdot.json',
        ]);
        const unzipped = unzipSync(new Uint8Array(zipBuffer));
        for (const payload of Object.values(unzipped)) {
            const text = Buffer.from(payload).toString('utf8');
            expect(text).not.toContain('must-exclude-dotdot-secret');
            expect(text).not.toContain('must-exclude-dot-secret');
        }

        const reply = await readReply(await admin.upload('/api/users/import-sillytavern/zip', 'backup.zip', zipBuffer));

        expect(reply.status).toBe(200);
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'settings.json'), 'utf8'))).toEqual({ theme: 'bunny' });
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'characters', 'hero.json'), 'utf8'))).toEqual({ odd: 'hero' });
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'chats', 'back', 'slash.json'), 'utf8'))).toEqual({ odd: 'slash' });
        expect(JSON.parse(fs.readFileSync(path.join(targetRoot, 'chats', 'bar.json'), 'utf8'))).toEqual({ odd: 'resolved-dotdot' });
        expect(fs.existsSync(path.join(targetRoot, 'secrets.json'))).toBe(false);
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('writes one entry for two files that clean to the same name, and says which file was skipped: %s', async (_label, options) => {
        const sourceRoot = harness.userRoot(SOURCE_HANDLE);
        fs.mkdirSync(path.join(sourceRoot, 'chats'), { recursive: true });
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'bar.json'), '{"odd":"real-file"}');
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'foo\\..\\bar.json'), '{"odd":"resolved-dotdot"}');
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'x\\y.json'), '{"odd":"backslash"}');
        fs.mkdirSync(path.join(sourceRoot, 'chats', 'x'), { recursive: true });
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'x', 'y.json'), '{"odd":"real-nested"}');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => { });

        try {
            const zipBuffer = await backupSourceFolder(options);

            expect(await listEntryNames(zipBuffer)).toEqual(['chats/bar.json', 'chats/x/y.json']);
            const unzipped = unzipSync(new Uint8Array(zipBuffer));
            expect(JSON.parse(Buffer.from(unzipped['chats/bar.json']).toString('utf8'))).toEqual({ odd: 'real-file' });
            expect(JSON.parse(Buffer.from(unzipped['chats/x/y.json']).toString('utf8'))).toEqual({ odd: 'real-nested' });
            const warnings = warn.mock.calls.map(call => String(call[0]));
            expect(warnings.some(text => text.includes('foo\\..\\bar.json') && text.includes('chats/bar.json'))).toBe(true);
            expect(warnings.some(text => text.includes('x\\y.json') && text.includes('chats/x/y.json'))).toBe(true);
        } finally {
            warn.mockRestore();
        }
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('keeps the empty folder when a renamed file cleans to its path: %s', async (_label, options) => {
        const sourceRoot = harness.userRoot(SOURCE_HANDLE);
        fs.mkdirSync(sourceRoot, { recursive: true });
        fs.mkdirSync(path.join(sourceRoot, 'chats', 'foo'), { recursive: true });
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'foo\\..\\foo'), 'file that conflicts with the empty folder');
        fs.writeFileSync(path.join(sourceRoot, 'settings.json'), '{"theme":"bunny"}');

        const zipBuffer = await backupSourceFolder(options);

        const reply = await readReply(await admin.upload('/api/users/import-sillytavern/zip', 'backup.zip', zipBuffer));

        expect(reply.status).toBe(200);
        expect(await listEntryNames(zipBuffer)).toEqual(['chats/foo/', 'settings.json']);
        expect(fs.statSync(path.join(targetRoot, 'chats', 'foo')).isDirectory()).toBe(true);
    });

    test.each([
        ['streaming path', undefined],
        ['ZIP64 fallback', { zip64Thresholds: { maxTotalBytes: 1 } }],
    ])('keeps the file whose own path is the ZIP name when a file that cleans to that name sorts first: %s', async (_label, options) => {
        const sourceRoot = harness.userRoot(SOURCE_HANDLE);
        fs.mkdirSync(path.join(sourceRoot, 'chats'), { recursive: true });
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'bar.json'), '{"odd":"real-file"}');
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'a\\..\\bar.json'), '{"odd":"same-folder"}');
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'baz.json'), '{"odd":"real-other"}');
        fs.writeFileSync(path.join(sourceRoot, 'a\\..\\chats\\baz.json'), '{"odd":"other-folder"}');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => { });

        try {
            const zipBuffer = await backupSourceFolder(options);

            expect(await listEntryNames(zipBuffer)).toEqual(['chats/bar.json', 'chats/baz.json']);
            const unzipped = unzipSync(new Uint8Array(zipBuffer));
            expect(JSON.parse(Buffer.from(unzipped['chats/bar.json']).toString('utf8'))).toEqual({ odd: 'real-file' });
            expect(JSON.parse(Buffer.from(unzipped['chats/baz.json']).toString('utf8'))).toEqual({ odd: 'real-other' });
        } finally {
            warn.mockRestore();
        }
    });

    // The ZIP64 fallback walks the folder a second time, and that walk never sees the first file, so only the streaming path shows the turn.
    test.each([
        ['is removed', (file) => fs.rmSync(file)],
        ['is replaced by a link', (file, sourceRoot) => {
            fs.rmSync(file);
            fs.symlinkSync(path.join(sourceRoot, 'settings.json'), file);
        }],
    ])('gives the ZIP name to the next file that cleans to it when the first such file %s before its turn', async (_label, change) => {
        const sourceRoot = harness.userRoot(SOURCE_HANDLE);
        fs.mkdirSync(path.join(sourceRoot, 'chats'), { recursive: true });
        const first = path.join(sourceRoot, 'chats', 'a\\..\\baz.json');
        fs.writeFileSync(first, '{"odd":"first"}');
        fs.writeFileSync(path.join(sourceRoot, 'chats', 'b\\..\\baz.json'), '{"odd":"second"}');
        fs.writeFileSync(path.join(sourceRoot, 'settings.json'), '{"theme":"bunny"}');
        // The walk reaches settings.json after it listed chats/, so the change lands between that listing and the turn of the two odd files.
        const lstat = fs.promises.lstat;
        let changed = false;
        const lstatSpy = jest.spyOn(fs.promises, 'lstat').mockImplementation(async (target, ...rest) => {
            if (!changed && path.basename(String(target)) === 'settings.json') {
                changed = true;
                change(first, sourceRoot);
            }
            return await lstat.call(fs.promises, target, ...rest);
        });
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => { });

        try {
            const zipBuffer = await backupSourceFolder();

            expect(changed).toBe(true);
            expect(await listEntryNames(zipBuffer)).toEqual(['chats/baz.json', 'settings.json']);
            const unzipped = unzipSync(new Uint8Array(zipBuffer));
            expect(JSON.parse(Buffer.from(unzipped['chats/baz.json']).toString('utf8'))).toEqual({ odd: 'second' });
        } finally {
            lstatSpy.mockRestore();
            warn.mockRestore();
        }
    });
});
