import { describe, expect, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';
import archiver from 'archiver';
import { Zip, unzipSync } from 'fflate';
import yauzl from 'yauzl';

import {
    BACKUP_DEFLATE_LEVEL,
    NativeDeflateZipEntry,
    crc32,
    crc32Fallback,
    getZipEntryName,
    getZipUnixAttributes,
} from '../../../src/zip-native-deflate.js';

function randomBytes(length, seed) {
    let state = seed;
    const bytes = Buffer.alloc(length);
    for (let i = 0; i < length; i++) {
        state = (state * 1664525 + 1013904223) >>> 0;
        bytes[i] = state >>> 24;
    }
    return bytes;
}

describe('running CRC-32', () => {
    test('matches the standard check value, and chunked input gives the CRC of the whole', () => {
        expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
        expect(crc32Fallback(Buffer.from('123456789'))).toBe(0xcbf43926);
        expect(crc32Fallback(Buffer.alloc(0))).toBe(0);

        const data = randomBytes(300_000, 5);
        let chunked = 0;
        let chunkedFallback = 0;
        for (let offset = 0; offset < data.length; offset += 65_536) {
            const chunk = data.subarray(offset, offset + 65_536);
            chunked = crc32(chunk, chunked);
            chunkedFallback = crc32Fallback(chunk, chunkedFallback);
        }

        expect(chunked).toBe(zlib.crc32(data));
        expect(chunkedFallback).toBe(zlib.crc32(data));
    });
});

describe('getZipUnixAttributes', () => {
    test('puts the Unix mode with its file type in the high 16 bits, as the earlier archiver backup did', () => {
        const file = getZipUnixAttributes(0o100755);
        expect(file.os).toBe(3);
        expect(file.attrs >>> 16).toBe(0o100755);
        expect(file.attrs & 0xffff).toBe(0x20);

        const readonly = getZipUnixAttributes(0o444);
        expect(readonly.attrs >>> 16).toBe(0o100444);

        const folder = getZipUnixAttributes(0o40750, true);
        expect(folder.attrs >>> 16).toBe(0o040750);
        expect(folder.attrs & 0xffff).toBe(0x10);
    });

    test('stays a positive integer below 2^32, which fflate writes as four bytes', () => {
        const { attrs } = getZipUnixAttributes(0o7777);
        expect(attrs).toBeGreaterThan(0);
        expect(attrs).toBeLessThan(2 ** 32);
        expect(Number.isInteger(attrs)).toBe(true);
    });
});

describe('getZipEntryName', () => {
    test.each([
        ['settings.json', 'settings.json'],
        ['chats/Émile/chat.jsonl', 'chats/Émile/chat.jsonl'],
        ['..\\top-dotdot.json', 'top-dotdot.json'],
        ['\\leading-backslash.json', 'leading-backslash.json'],
        ['C:drive.json', 'drive.json'],
        ['we\\ird.txt', 'we/ird.txt'],
        ['chats/back\\slash.json', 'chats/back/slash.json'],
        ['..\\..\\up-twice.json', 'up-twice.json'],
        ['..\\characters\\hero.json', 'characters/hero.json'],
        ['a//b///c.json', 'a/b/c.json'],
        ['chats/', 'chats/'],
        ['we\\ird/', 'we/ird/'],
        ['C:D:two-prefixes.json', 'two-prefixes.json'],
        ['C:D:E:F:four-prefixes.json', 'four-prefixes.json'],
        ['\\', ''],
        ['..\\', ''],
        ['C:', ''],
        ['..', ''],
        ['\\..', ''],
        ['C:..', ''],
        ['foo\\..', ''],
        ['..\\..', ''],
        ['a\\..\\b.json', 'b.json'],
        ['chats/foo\\..\\bar.json', 'chats/bar.json'],
        ['a\\..\\C:drive.json', 'drive.json'],
        ['.\\secrets.json', 'secrets.json'],
        ['a\\./..\\b.json', 'b.json'],
        ['a/b\\../', 'a/'],
    ])('cleans %j to %j into a yauzl-safe entry name', (name, expected) => {
        const cleaned = getZipEntryName(name);
        expect(cleaned).toBe(expected);
        expect(cleaned ? yauzl.validateFileName(cleaned) : null).toBeNull();
    });

    // archiver is the oracle: its backup wrote these names, and the restore of such a backup is what has to keep working.
    async function nameWrittenByArchiver(name) {
        const archive = archiver('zip');
        const chunks = [];
        const finished = new Promise((resolve, reject) => {
            archive.on('data', chunk => chunks.push(chunk));
            archive.on('end', resolve);
            archive.on('error', reject);
        });
        archive.append(Buffer.alloc(0), { name });
        archive.finalize();
        try {
            await finished;
        } catch {
            return '';
        }
        return Object.keys(unzipSync(new Uint8Array(Buffer.concat(chunks))))[0] ?? '';
    }

    test('gives the name that archiver wrote, and always a name that the restore accepts', async () => {
        const parts = ['a', 'b.json', '.', '..', '\\', '/', '//', 'C:', 'd:', 'x1:', '..\\', '../'];
        let state = 12345;
        const names = [];
        for (let count = 0; count < 300; count++) {
            let name = '';
            state = (state * 1664525 + 1013904223) >>> 0;
            const length = 1 + (state >>> 29);
            for (let index = 0; index < length; index++) {
                state = (state * 1664525 + 1013904223) >>> 0;
                name += parts[(state >>> 16) % parts.length];
            }
            names.push(name);
        }

        const mismatches = [];
        for (const name of names) {
            const ours = getZipEntryName(name);
            const theirs = await nameWrittenByArchiver(name);
            // archiver cleans in three passes and leaves '.' and non-leading or bare '..' segments intact, so any archiver output that still needs cleaning is not compared.
            if (getZipEntryName(theirs) === theirs && ours !== theirs) {
                mismatches.push({ name, ours, theirs });
            }

            expect(getZipEntryName(ours)).toBe(ours);
            expect(ours).not.toMatch(/\\/);
            expect(ours).not.toMatch(/^\w+:/);
            expect(ours).not.toMatch(/^\//);
            expect(ours).not.toMatch(/^\.\.\//);
            expect(ours.split('/')).not.toContain('..');
            expect(ours.split('/')).not.toContain('.');
            expect(ours ? yauzl.validateFileName(ours) : null).toBeNull();
        }
        expect(mismatches).toEqual([]);
    });
});

describe('NativeDeflateZipEntry in an fflate Zip', () => {
    async function zipWith(entries) {
        const chunks = [];
        const zip = new Zip((error, chunk) => {
            if (error) {
                throw error;
            }
            chunks.push(Buffer.from(chunk));
        });

        for (const { entry, source } of entries) {
            zip.add(entry);
            for await (const compressed of entry.start(source)) {
                entry.ondata(null, compressed, false);
            }
            entry.finish();
        }
        zip.end();
        return Buffer.concat(chunks);
    }

    test('deflates at the backup level, with the CRC and size of the uncompressed data', async () => {
        const content = Buffer.concat([randomBytes(50_000, 1), Buffer.from('text '.repeat(40_000))]);
        const entry = new NativeDeflateZipEntry('dir/data.bin', { mtime: new Date(2024, 4, 5, 6, 7, 8), mode: 0o100640 });
        const source = Readable.from([content.subarray(0, 70_000), content.subarray(70_000)]);

        const zipBuffer = await zipWith([{ entry, source }]);

        expect(BACKUP_DEFLATE_LEVEL).toBe(1);
        expect(entry.size).toBe(content.byteLength);
        expect(entry.crc).toBe(zlib.crc32(content));
        expect(Buffer.from(unzipSync(new Uint8Array(zipBuffer))['dir/data.bin']).equals(content)).toBe(true);
    });

    test('an empty source gives a valid empty entry', async () => {
        const entry = new NativeDeflateZipEntry('empty.txt');
        const zipBuffer = await zipWith([{ entry, source: Readable.from([]) }]);

        expect(entry.size).toBe(0);
        expect(entry.crc).toBe(0);
        expect(Buffer.from(unzipSync(new Uint8Array(zipBuffer))['empty.txt']).byteLength).toBe(0);
    });

    test('a source that fails ends the compressed stream with that error, and destroy() stops the chain', async () => {
        const failing = new NativeDeflateZipEntry('broken.txt');
        const source = new Readable({
            read() {
                this.push(Buffer.from('some data'));
                setImmediate(() => this.destroy(new Error('disk read failed')));
            },
        });
        const zip = new Zip(() => {});
        zip.add(failing);
        await expect((async () => {
            for await (const chunk of failing.start(source)) {
                failing.ondata(null, chunk, false);
            }
        })()).rejects.toThrow('disk read failed');

        const stopped = new NativeDeflateZipEntry('stopped.txt');
        const endless = new Readable({ read() { this.push(Buffer.alloc(1024, 0x61)); } });
        const output = stopped.start(endless);
        stopped.destroy();
        expect(output.destroyed).toBe(true);
        expect(endless.destroyed).toBe(true);
    });

    test('aborts mid-stream when uncompressed bytes reach maxUncompressedBytes before size can wrap', async () => {
        const bounded = new NativeDeflateZipEntry('growing.jsonl', { maxUncompressedBytes: 4096 });
        let pushes = 0;
        const source = new Readable({
            read() {
                pushes += 1;
                if (pushes <= 6) {
                    this.push(Buffer.alloc(1024, 0x61));
                } else {
                    this.push(null);
                }
            },
        });
        const zip = new Zip(() => {});
        zip.add(bounded);

        await expect((async () => {
            for await (const chunk of bounded.start(source)) {
                bounded.ondata(null, chunk, false);
            }
        })()).rejects.toThrow(/ZIP32 size limit/);

        expect(bounded.size).toBeLessThan(4096);
        expect(source.destroyed).toBe(true);
    });

    describe('after the entry is done', () => {
        // jest does not start Node with --expose-gc; the flag can still be switched on for this process.
        v8.setFlagsFromString('--expose-gc');
        const collectGarbage = vm.runInNewContext('gc');

        // The Zip keeps every entry until zip.end(), so a finished entry that kept its streams would keep their zlib buffers too.
        async function streamsOfEntryAfter(finishEntry) {
            const zip = new Zip(() => {});
            const entry = new NativeDeflateZipEntry('chats/log.jsonl');
            zip.add(entry);
            const watched = [];
            await (async () => {
                const source = Readable.from([Buffer.from('chat line\n'.repeat(5000))]);
                const output = entry.start(source);
                watched.push(new global.WeakRef(source), new global.WeakRef(output));
                await finishEntry(entry, output);
            })();
            // The pipeline reports its end on a later tick, and a WeakRef target lives until the end of the current turn.
            // How many turns that takes depends on the machine, so collect until the streams are gone or two seconds pass.
            let alive;
            for (let attempt = 0; attempt < 100; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 20));
                collectGarbage();
                alive = watched.map(reference => reference.deref() !== undefined);
                if (!alive.includes(true)) {
                    break;
                }
            }
            zip.end();
            return alive;
        }

        test('a finished entry holds none of its streams, although the Zip still holds the entry', async () => {
            const alive = await streamsOfEntryAfter(async (entry, output) => {
                for await (const compressed of output) {
                    entry.ondata(null, compressed, false);
                }
                entry.finish();
            });

            expect(alive).toEqual([false, false]);
        });

        test('a destroyed entry holds none of its streams either', async () => {
            const alive = await streamsOfEntryAfter(async (entry) => {
                entry.destroy();
            });

            expect(alive).toEqual([false, false]);
        });
    });
});
