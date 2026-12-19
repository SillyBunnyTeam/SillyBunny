import { afterEach, describe, expect, jest, test } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { recoverFileWriteSync, tryWriteFileSync } from '../../../src/util.js';

const describeDirectoryFsync = process.platform === 'win32' ? describe.skip : describe;
let tempRoot;

afterEach(() => {
    jest.restoreAllMocks();
    if (tempRoot) {
        fs.rmSync(tempRoot, { recursive: true, force: true });
        tempRoot = undefined;
    }
});

describeDirectoryFsync('tryWriteFileSync durable writes', () => {
    test('flushes the parent directory after committing a durable write', () => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-durable-'));
        const filePath = path.join(tempRoot, 'metadata.json');
        const fsyncSync = fs.fsyncSync.bind(fs);
        let directoryFlushed = false;
        jest.spyOn(fs, 'fsyncSync').mockImplementation((fileDescriptor) => {
            if (fs.fstatSync(fileDescriptor).isDirectory()) {
                directoryFlushed = true;
            }
            return fsyncSync(fileDescriptor);
        });

        tryWriteFileSync(filePath, '{}', 'utf8', { durable: true });

        expect(directoryFlushed).toBe(true);
    });

    test('accepts filesystems that do not support directory fsync', () => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-durable-'));
        const filePath = path.join(tempRoot, 'metadata.json');
        const fsyncSync = fs.fsyncSync.bind(fs);
        jest.spyOn(fs, 'fsyncSync').mockImplementation((fileDescriptor) => {
            if (fs.fstatSync(fileDescriptor).isDirectory()) {
                throw Object.assign(new Error('unsupported'), { code: 'EINVAL' });
            }
            return fsyncSync(fileDescriptor);
        });

        expect(() => tryWriteFileSync(filePath, '{}', 'utf8', { durable: true })).not.toThrow();
        expect(fs.readFileSync(filePath, 'utf8')).toBe('{}');
    });
});

const RECOVERY_SUFFIX = '.sillybunny-write-recovery';
const ORIGINAL_CONTENT = 'original-card-content';
const NO_HARD_LINK_CODES = ['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS'];

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const refuseLink = code => jest.spyOn(fs, 'linkSync').mockImplementation(() => {
    throw Object.assign(new Error(code), { code });
});

/** Strands the record of a write that stopped after the card was taken away: the card is gone and the record holds its bytes. */
function strandRecordOfMissingCard() {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-recovery-link-'));
    const filePath = path.join(tempRoot, 'card.json');
    fs.writeFileSync(`${filePath}${RECOVERY_SUFFIX}`, JSON.stringify({
        version: 1,
        originalHash: sha256(ORIGINAL_CONTENT),
        nextHash: sha256('new-card-content'),
        originalData: Buffer.from(ORIGINAL_CONTENT, 'utf8').toString('base64'),
    }), 'utf8');
    return filePath;
}

const leftovers = () => fs.readdirSync(tempRoot).sort();

describe.each(NO_HARD_LINK_CODES)('recovering a missing card on storage whose hard link fails with %s', code => {
    test('restores the original bytes and removes the record and the temp file', () => {
        const filePath = strandRecordOfMissingCard();
        refuseLink(code);

        expect(recoverFileWriteSync(filePath)).toBe(true);

        expect(fs.readFileSync(filePath, 'utf8')).toBe(ORIGINAL_CONTENT);
        expect(leftovers()).toEqual(['card.json']);
    });

    test('flushes the restored card before it drops the record', () => {
        const filePath = strandRecordOfMissingCard();
        refuseLink(code);
        const events = [];
        const fsyncSync = fs.fsyncSync.bind(fs);
        const unlinkSync = fs.unlinkSync.bind(fs);
        const copyFileSync = fs.copyFileSync.bind(fs);
        jest.spyOn(fs, 'copyFileSync').mockImplementation((...copyArguments) => {
            events.push('copy');
            return copyFileSync(...copyArguments);
        });
        jest.spyOn(fs, 'fsyncSync').mockImplementation(descriptor => {
            events.push(fs.fstatSync(descriptor).isDirectory() ? 'flush directory' : `flush file of ${fs.fstatSync(descriptor).size} bytes`);
            return fsyncSync(descriptor);
        });
        jest.spyOn(fs, 'unlinkSync').mockImplementation(target => {
            if (String(target).endsWith(RECOVERY_SUFFIX)) {
                events.push('drop record');
            }
            return unlinkSync(target);
        });

        expect(recoverFileWriteSync(filePath)).toBe(true);

        // The restored card is a copy, so its bytes are not on disk until it is flushed itself.
        const copied = events.indexOf('copy');
        const dropped = events.indexOf('drop record');
        expect(copied).toBeGreaterThan(-1);
        expect(dropped).toBeGreaterThan(copied);
        const betweenCopyAndDrop = events.slice(copied, dropped);
        const cardFlush = `flush file of ${Buffer.byteLength(ORIGINAL_CONTENT)} bytes`;
        expect(betweenCopyAndDrop).toContain(cardFlush);
        // No directory flush runs on Windows, so there the flush of the card is the last step before the record goes.
        expect(betweenCopyAndDrop.at(-1)).toBe(process.platform === 'win32' ? cardFlush : 'flush directory');
    });

    test('leaves no half card and keeps the record when the copy stops in the middle', () => {
        const filePath = strandRecordOfMissingCard();
        refuseLink(code);
        const copyFileSync = fs.copyFileSync.bind(fs);
        const copySpy = jest.spyOn(fs, 'copyFileSync').mockImplementation((source, destination, mode) => {
            copyFileSync(source, destination, mode);
            fs.truncateSync(destination, 5);
            throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        });

        expect(() => recoverFileWriteSync(filePath)).toThrow(/no space left/);
        expect(leftovers()).toEqual(['card.json.sillybunny-write-recovery']);

        copySpy.mockRestore();
        expect(recoverFileWriteSync(filePath)).toBe(true);
        expect(fs.readFileSync(filePath, 'utf8')).toBe(ORIGINAL_CONTENT);
        expect(leftovers()).toEqual(['card.json']);
    });

    test('finishes on the next start when it stopped after the copy and before the record went', () => {
        const filePath = strandRecordOfMissingCard();
        refuseLink(code);
        const unlinkSync = fs.unlinkSync.bind(fs);
        const unlinkSpy = jest.spyOn(fs, 'unlinkSync').mockImplementation(target => {
            if (String(target).endsWith(RECOVERY_SUFFIX)) {
                throw Object.assign(new Error('stopped'), { code: 'EIO' });
            }
            return unlinkSync(target);
        });

        expect(() => recoverFileWriteSync(filePath)).toThrow(/write recovery file/i);
        expect(fs.readFileSync(filePath, 'utf8')).toBe(ORIGINAL_CONTENT);

        unlinkSpy.mockRestore();
        expect(recoverFileWriteSync(filePath)).toBe(false);
        expect(fs.readFileSync(filePath, 'utf8')).toBe(ORIGINAL_CONTENT);
        expect(leftovers()).toEqual(['card.json']);
    });

    test('does not overwrite a card that was recreated while it recovered', () => {
        const filePath = strandRecordOfMissingCard();
        const replacementPath = path.join(tempRoot, 'replacement');
        fs.writeFileSync(replacementPath, 'concurrent-card-content', 'utf8');
        jest.spyOn(fs, 'linkSync').mockImplementation(() => {
            fs.renameSync(replacementPath, filePath);
            throw Object.assign(new Error(code), { code });
        });

        expect(() => recoverFileWriteSync(filePath)).toThrow(/replaced file/i);
        expect(fs.readFileSync(filePath, 'utf8')).toBe('concurrent-card-content');
    });
});

describe('recovering a missing card on storage that can link', () => {
    test('still refuses a card that was recreated while it recovered', () => {
        const filePath = strandRecordOfMissingCard();
        const replacementPath = path.join(tempRoot, 'replacement');
        fs.writeFileSync(replacementPath, 'concurrent-card-content', 'utf8');
        const linkSync = fs.linkSync.bind(fs);
        jest.spyOn(fs, 'linkSync').mockImplementation((existingPath, newPath) => {
            fs.renameSync(replacementPath, filePath);
            return linkSync(existingPath, newPath);
        });

        expect(() => recoverFileWriteSync(filePath)).toThrow(/replaced file/i);
        expect(fs.readFileSync(filePath, 'utf8')).toBe('concurrent-card-content');
    });

    test('does not hide a link error that is not about missing link support', () => {
        const filePath = strandRecordOfMissingCard();
        refuseLink('EIO');

        expect(() => recoverFileWriteSync(filePath)).toThrow('EIO');
        expect(leftovers()).toEqual(['card.json.sillybunny-write-recovery']);
    });
});
