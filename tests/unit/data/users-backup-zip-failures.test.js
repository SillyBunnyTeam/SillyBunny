import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import archiver from 'archiver';
import yauzl from 'yauzl';

import { OPEN_MEMBER, readReply, startAccountServer } from '../../support/util/user-account-harness.js';

const harness = await startAccountServer();

// A successful import copies the default content into the account, which can pass the default Jest timeout on a busy machine.
jest.setTimeout(30000);

const FAILED = 'Failed to import that SillyTavern backup ZIP.';
const SETTINGS = { 'settings.json': '{"owner":"zip"}' };
const CHAT = 'chats/Probe/chat.jsonl';

let member;
// The harness keeps its console mocks for the whole file, so the tests restore only their own spies.
const spies = [];

function createZip(entries) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip');
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);
        for (const [name, content] of Object.entries(entries)) {
            archive.append(content, { name });
        }
        archive.finalize();
    });
}

/**
 * Builds a backup ZIP whose chat entry does not inflate, after a settings file that does.
 */
async function createCorruptZip() {
    const zip = await createZip({ ...SETTINGS, [CHAT]: 'x'.repeat(5000) });
    const localHeader = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), zip.lastIndexOf(Buffer.from(CHAT)));
    const dataStart = localHeader + 30 + zip.readUInt16LE(localHeader + 26) + zip.readUInt16LE(localHeader + 28);
    zip.fill(0xff, dataStart, dataStart + 8);
    return zip;
}

/** Builds a backup ZIP in which the entry `corrupt` does not inflate. */
async function createZipWithCorruptEntry(entries, corrupt) {
    const zip = await createZip(entries);
    // The first occurrence of the name is in the local header of the entry, which starts 30 bytes before it.
    const localHeader = zip.indexOf(Buffer.from(corrupt)) - 30;
    const dataStart = localHeader + 30 + zip.readUInt16LE(localHeader + 26) + zip.readUInt16LE(localHeader + 28);
    zip.fill(0xff, dataStart, dataStart + 8);
    return zip;
}

async function importZip(zip) {
    return await readReply(await member.upload('/api/users/import-sillytavern/zip', 'backup.zip', zip));
}

function memberFile(relativePath) {
    return path.join(harness.userRoot(OPEN_MEMBER.handle), ...relativePath.split('/'));
}

beforeEach(async () => {
    await harness.reset();
    member = await harness.loginAs(OPEN_MEMBER);
});

afterEach(() => {
    for (const spy of spies.splice(0)) {
        spy.mockRestore();
    }
});

afterAll(() => harness.close());

describe('POST /api/users/import-sillytavern/zip, entry names', () => {
    test.each([
        ['a NUL character', 'characters/a\u0000b.png'],
        ['a colon in a folder name', 'user/images:x/a.png'],
        ['a colon in a file name', 'characters/a.png:stream'],
        ['a character that Windows refuses', 'characters/what?.png'],
        ['a reserved device name', 'characters/CON.png'],
        ['a reserved device name as a folder', 'characters/nul/a.png'],
        ['a file name that ends with a dot', 'characters/trail.png.'],
        ['a folder name that ends with a space', 'characters/folder /a.png'],
    ])('answers 400 to an entry name with %s, and writes nothing', async (_title, name) => {
        const reply = await importZip(await createZip({ ...SETTINGS, [name]: 'x' }));

        expect(reply).toEqual({ status: 400, body: { error: FAILED } });
        expect(fs.existsSync(memberFile('settings.json'))).toBe(false);
    });

    test('imports names with spaces, accents and inner dots', async () => {
        const entries = {
            ...SETTINGS,
            'chats/Ada Lovelace/Ada Lovelace - 2024-11-05 @12h 30m 15s.jsonl': '{}',
            'characters/Émile.png': 'card',
            'user/images/Ada/picture.v2.png': 'image',
        };

        const reply = await importZip(await createZip(entries));

        expect(reply).toMatchObject({ status: 200, body: { importedFiles: 4 } });
        for (const [name, content] of Object.entries(entries)) {
            expect(fs.readFileSync(memberFile(name), 'utf8')).toBe(content);
        }
    });
});

describe('POST /api/users/import-sillytavern/zip, failures', () => {
    test('answers 400 to an entry that does not inflate, and removes its partial file', async () => {
        const reply = await importZip(await createCorruptZip());

        expect(reply.status).toBe(400);
        expect(fs.existsSync(memberFile(CHAT))).toBe(false);
    });

    test('closes the archive when an entry fails', async () => {
        const archives = [];
        const open = yauzl.open;
        spies.push(jest.spyOn(yauzl, 'open').mockImplementation((file, options, callback) => open.call(yauzl, file, options, (error, zipfile) => {
            if (zipfile) {
                archives.push(zipfile);
            }
            callback(error, zipfile);
        })));

        const reply = await importZip(await createCorruptZip());

        expect(reply.status).toBe(400);
        expect(archives).toHaveLength(2);
        expect(archives.filter(zipfile => zipfile.isOpen)).toEqual([]);
    });

    test.each([
        ['the first entry', 0],
        ['a middle entry', 1],
        ['the last entry', 2],
    ])('keeps the file that %s replaces as it was when that entry does not inflate, and the files that were written before it', async (_title, failing) => {
        const names = ['settings.json', CHAT, 'characters/Probe.png'];
        const existing = Object.fromEntries(names.map(name => [name, `existing ${name}`]));
        for (const [name, content] of Object.entries(existing)) {
            fs.mkdirSync(path.dirname(memberFile(name)), { recursive: true });
            fs.writeFileSync(memberFile(name), content);
        }
        const archive = Object.fromEntries(names.map(name => [name, `${name}:`.padEnd(5000, 'x')]));

        const reply = await importZip(await createZipWithCorruptEntry(archive, names[failing]));

        expect(reply.status).toBe(400);
        names.forEach((name, index) => {
            const expected = index < failing ? archive[name] : existing[name];
            expect(fs.readFileSync(memberFile(name), 'utf8')).toBe(expected);
        });
    });

    test('leaves no partial file next to the file of a failed entry', async () => {
        fs.mkdirSync(path.dirname(memberFile(CHAT)), { recursive: true });
        fs.writeFileSync(memberFile(CHAT), 'existing chat');

        await importZip(await createCorruptZip());

        expect(fs.readdirSync(path.dirname(memberFile(CHAT)))).toEqual([path.basename(CHAT)]);
    });

    test('replaces a file with the entry that has its name, and leaves no other file next to it', async () => {
        fs.mkdirSync(path.dirname(memberFile(CHAT)), { recursive: true });
        fs.writeFileSync(memberFile(CHAT), 'existing chat');

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'from the archive' }));

        expect(reply).toMatchObject({ status: 200, body: { importedFiles: 2 } });
        expect(fs.readFileSync(memberFile(CHAT), 'utf8')).toBe('from the archive');
        expect(fs.readdirSync(path.dirname(memberFile(CHAT)))).toEqual([path.basename(CHAT)]);
    });

    test('imports again after a failed import, and the file that the failed import left alone is replaced', async () => {
        fs.mkdirSync(path.dirname(memberFile(CHAT)), { recursive: true });
        fs.writeFileSync(memberFile(CHAT), 'existing chat');
        expect((await importZip(await createCorruptZip())).status).toBe(400);

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'second try' }));

        expect(reply.status).toBe(200);
        expect(fs.readFileSync(memberFile(CHAT), 'utf8')).toBe('second try');
    });

    test('answers 500 without a server path when the server cannot write a file', async () => {
        fs.mkdirSync(harness.userRoot(OPEN_MEMBER.handle), { recursive: true });
        fs.writeFileSync(memberFile('chats'), 'a file where the chats folder belongs');

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: '{}' }));

        expect(reply).toEqual({ status: 500, body: { error: FAILED } });
    });

    test('answers, and keeps answering, when opening a file throws', async () => {
        const createWriteStream = fs.createWriteStream;
        spies.push(jest.spyOn(fs, 'createWriteStream').mockImplementation((target, ...args) => {
            if (path.dirname(String(target)).endsWith('Probe')) {
                throw Object.assign(new TypeError('The argument \'path\' is not valid.'), { code: 'ERR_INVALID_ARG_VALUE' });
            }
            return createWriteStream(target, ...args);
        }));

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: '{}' }));
        const next = await readReply(await member.get('/api/users/me'));

        expect(reply.status).toBe(400);
        expect(next.status).toBe(200);
    });
});

describe('POST /api/users/import-sillytavern/zip, a rename into place that the file system refuses', () => {
    // On Windows a scanner or the search indexer can hold a file for a moment after it closes, which makes a rename fail.
    const describeOnWindows = process.platform === 'win32' ? describe : describe.skip;
    const describeWithFileModes = process.platform === 'win32' ? describe.skip : describe;

    /** The error that this platform's `fs.promises.rename()` rejects with for `code`. */
    function renameError(code, from, to) {
        const [errno, [, description]] = [...util.getSystemErrorMap()].find(([, [name]]) => name === code);
        return Object.assign(new Error(`${code}: ${description}, rename '${from}' -> '${to}'`), { errno, code, syscall: 'rename', path: from, dest: to });
    }

    /**
     * Makes the rename of a partial file over `destination` fail with `code`, the first `times` times.
     * @returns {{ count: number }} How many renames were refused, so that a test can show that its failure happened
     */
    function refuseRenameOver(destination, code, times = Infinity) {
        const rename = fs.promises.rename;
        const refused = { count: 0 };
        spies.push(jest.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
            if (String(to) === destination && refused.count < times) {
                refused.count++;
                throw renameError(code, String(from), String(to));
            }
            return await rename.call(fs.promises, from, to);
        }));
        return refused;
    }

    function writeExistingChat() {
        fs.mkdirSync(path.dirname(memberFile(CHAT)), { recursive: true });
        fs.writeFileSync(memberFile(CHAT), 'existing chat');
    }

    describeOnWindows('on Windows', () => {
        test.each(['EPERM', 'EBUSY', 'EACCES'])('replaces the file when the rename into place fails once with %s', async (code) => {
            writeExistingChat();
            const refused = refuseRenameOver(memberFile(CHAT), code, 1);

            const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'from the archive' }));

            expect(refused.count).toBe(1);
            expect(reply).toMatchObject({ status: 200, body: { importedFiles: 2 } });
            expect(fs.readFileSync(memberFile(CHAT), 'utf8')).toBe('from the archive');
            expect(fs.readdirSync(path.dirname(memberFile(CHAT)))).toEqual([path.basename(CHAT)]);
        });
    });

    test('answers 500, keeps the file as it was and leaves no partial file when the rename into place keeps failing', async () => {
        writeExistingChat();
        const refused = refuseRenameOver(memberFile(CHAT), 'EPERM');

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'from the archive' }));

        expect(refused.count).toBeGreaterThan(0);
        expect(reply).toEqual({ status: 500, body: { error: FAILED } });
        expect(fs.readFileSync(memberFile(CHAT), 'utf8')).toBe('existing chat');
        expect(fs.readdirSync(path.dirname(memberFile(CHAT)))).toEqual([path.basename(CHAT)]);
    });

    test('answers 507 and names the full disk when a file does not fit', async () => {
        const refused = refuseRenameOver(memberFile(CHAT), 'ENOSPC');

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'from the archive' }));

        expect(refused.count).toBe(1);
        expect(reply).toEqual({ status: 507, body: { error: 'Not enough free storage.' } });
    });

    test('imports into folders that exist, although Bun on Windows cannot create a read-only folder again', async () => {
        writeExistingChat();
        const mkdirSync = fs.mkdirSync;
        spies.push(jest.spyOn(fs, 'mkdirSync').mockImplementation((directory, ...options) => {
            if (fs.existsSync(directory)) {
                throw Object.assign(new Error(`EEXIST: file already exists, mkdir '${directory}'`), { code: 'EEXIST', syscall: 'mkdir' });
            }
            return mkdirSync(directory, ...options);
        }));

        const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'from the archive' }));

        expect(reply).toMatchObject({ status: 200, body: { importedFiles: 2 } });
        expect(fs.readFileSync(memberFile(CHAT), 'utf8')).toBe('from the archive');
    });

    describeWithFileModes('where files have POSIX modes', () => {
        test('keeps the owner-only permission bits of secrets.json when the import replaces it, and no setuid bit', async () => {
            fs.mkdirSync(harness.userRoot(OPEN_MEMBER.handle), { recursive: true });
            fs.writeFileSync(memberFile('secrets.json'), '{}');
            fs.chmodSync(memberFile('secrets.json'), 0o4600);
            expect(fs.statSync(memberFile('secrets.json')).mode & 0o7777).toBe(0o4600);

            const reply = await importZip(await createZip({ ...SETTINGS, 'secrets.json': '{"api_key_openai":"from the archive"}' }));

            expect(reply.status).toBe(200);
            expect(fs.readFileSync(memberFile('secrets.json'), 'utf8')).toBe('{"api_key_openai":"from the archive"}');
            expect(fs.statSync(memberFile('secrets.json')).mode & 0o7777).toBe(0o600);
        });

        test('replaces the file when the file system refuses to change a mode', async () => {
            writeExistingChat();
            const [errno, [, description]] = [...util.getSystemErrorMap()].find(([, [name]]) => name === 'EPERM');
            spies.push(jest.spyOn(fs.promises, 'chmod').mockImplementation(async (target) => {
                throw Object.assign(new Error(`EPERM: ${description}, chmod '${target}'`), { errno, code: 'EPERM', syscall: 'chmod', path: String(target) });
            }));

            const reply = await importZip(await createZip({ ...SETTINGS, [CHAT]: 'from the archive' }));

            expect(reply).toMatchObject({ status: 200, body: { importedFiles: 2 } });
            expect(fs.readFileSync(memberFile(CHAT), 'utf8')).toBe('from the archive');
            expect(fs.readdirSync(path.dirname(memberFile(CHAT)))).toEqual([path.basename(CHAT)]);
        });
    });
});

describe('POST /api/users/import-sillytavern/zip, partial files of an import that stopped', () => {
    const STALE = '.import-0123456789abcdef.partial';
    const OTHER_NAMES = [
        '.import-0123456789abcde.partial',
        '.import-0123456789abcdefg.partial',
        '.import-0123456789ABCDEF.partial',
        'import-0123456789abcdef.partial',
        'a.import-0123456789abcdef.partial',
        '.import-0123456789abcdef.partial.bak',
    ];

    function plant(relativePath, content = 'half a file') {
        fs.mkdirSync(path.dirname(memberFile(relativePath)), { recursive: true });
        fs.writeFileSync(memberFile(relativePath), content);
    }

    test('removes the partial files that an earlier import left in the folders of the account', async () => {
        const folders = ['', 'characters', 'chats/Probe', 'user/images/Ada'];
        folders.forEach(folder => plant(path.posix.join(folder, STALE)));

        const reply = await importZip(await createZip(SETTINGS));

        expect(reply.status).toBe(200);
        for (const folder of folders) {
            expect(fs.existsSync(memberFile(path.posix.join(folder, STALE)))).toBe(false);
        }
    });

    test.each(OTHER_NAMES)('keeps %s, which is not the name of a partial file', async name => {
        plant(`characters/${name}`, 'mine');

        const reply = await importZip(await createZip(SETTINGS));

        expect(reply.status).toBe(200);
        expect(fs.readFileSync(memberFile(`characters/${name}`), 'utf8')).toBe('mine');
    });

    test('keeps a folder that is named like a partial file, and what is in it', async () => {
        plant(`characters/${STALE}/card.png`, 'mine');

        await importZip(await createZip(SETTINGS));

        expect(fs.readFileSync(memberFile(`characters/${STALE}/card.png`), 'utf8')).toBe('mine');
    });

    test('keeps a link that is named like a partial file, and the file it points to', async () => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-import-outside-'));
        try {
            const secret = path.join(outside, 'secret.txt');
            fs.writeFileSync(secret, 'outside the account');
            fs.mkdirSync(memberFile('characters'), { recursive: true });
            fs.symlinkSync(secret, memberFile(`characters/${STALE}`));

            const reply = await importZip(await createZip(SETTINGS));

            expect(reply.status).toBe(200);
            expect(fs.readFileSync(secret, 'utf8')).toBe('outside the account');
            expect(fs.lstatSync(memberFile(`characters/${STALE}`)).isSymbolicLink()).toBe(true);
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    test('does not enter a link to a folder, and leaves the partial file in the folder it points to', async () => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-import-outside-'));
        try {
            fs.writeFileSync(path.join(outside, STALE), 'outside the account');
            fs.mkdirSync(memberFile('characters'), { recursive: true });
            fs.symlinkSync(outside, memberFile('characters/linked'), 'dir');
            // The link stands where the import writes, so a followed link would reach the outside folder.
            fs.symlinkSync(outside, memberFile('chats'), 'dir');

            await importZip(await createZip(SETTINGS));

            expect(fs.readFileSync(path.join(outside, STALE), 'utf8')).toBe('outside the account');
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    test('keeps a partial file in a folder that an import never writes to', async () => {
        plant(`notes/${STALE}`);

        await importZip(await createZip(SETTINGS));

        expect(fs.existsSync(memberFile(`notes/${STALE}`))).toBe(true);
    });

    test('removes nothing when the archive is refused before the import starts', async () => {
        plant(`characters/${STALE}`);

        const reply = await importZip(await createZip({ ...SETTINGS, 'characters/CON.png': 'x' }));

        expect(reply.status).toBe(400);
        expect(fs.existsSync(memberFile(`characters/${STALE}`))).toBe(true);
    });
});
