/* global BigInt */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

// chats.js reads these values when it loads. With backups on, a save writes in place and compares stat tuples.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'true';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

const SLUG = '1e6905db-bab6-4901-913b-06d18cab5a8f';

/** @type {import('../../../src/endpoints/chats.js')} */
let chats;
/** @type {import('../../../src/chat-recovery.js')} */
let recovery;
/** @type {import('../../../src/chat-io-fastpath.js')} */
let fastpath;

beforeAll(async () => {
    chats = await import('../../../src/endpoints/chats.js');
    recovery = await import('../../../src/chat-recovery.js');
    fastpath = await import('../../../src/chat-io-fastpath.js');
});

const makeChat = (mes = 'Hello', integrity = SLUG) => [
    { user_name: 'User', character_name: 'Char', chat_metadata: { integrity } },
    { name: 'Char', is_user: false, mes },
];
const toJsonl = chat => chat.map(row => JSON.stringify(row)).join('\n');

describe('a chat file whose metadata changes while its content stays', () => {
    let workDir;
    let chatFile;
    let backupDir;
    let recoveryTarget;

    beforeEach(() => {
        jest.spyOn(console, 'info').mockImplementation(() => {});
        workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-chat-metadata-'));
        backupDir = path.join(workDir, 'backups');
        chatFile = path.join(workDir, 'chats', 'Char', 'chat.jsonl');
        fs.mkdirSync(path.dirname(chatFile), { recursive: true });
        fs.mkdirSync(backupDir);
        recoveryTarget = recovery.createCharacterChatTarget({ chatsDirectory: path.join(workDir, 'chats'), backupDirectory: backupDir, owner: 'Char', filename: 'chat.jsonl' });
        writeChat();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fastpath.chatStateCache.invalidate(chatFile);
        fs.rmSync(workDir, { recursive: true, force: true });
    });

    /** Writes the chat file from outside SillyBunny, last modified a minute ago. */
    function writeChat(text = toJsonl(makeChat())) {
        fs.writeFileSync(chatFile, text);
        const minuteAgo = new Date(Date.now() - 60_000);
        fs.utimesSync(chatFile, minuteAgo, minuteAgo);
    }

    /**
     * Reports a new change time at each look at the chat file, as antivirus software that marks a file on each open causes.
     * @param {object} [options]
     * @param {boolean} [options.isSettled] Whether the time before the first new one is a minute old, so that the stat alone proves the content
     * @param {() => void} [options.afterFirstRead] Runs once, when the chat file is closed for the first time
     * @returns {{ startAt: (look: number) => void, looks: () => number, isChatFile: (descriptor: number) => boolean }} Counts the looks from 1 again and names the first one that sees a new time; the number of looks since then; whether a descriptor is open on the chat file
     */
    function moveChangeTime({ isSettled = true, afterFirstRead } = {}) {
        const descriptors = new Set();
        const { openSync, closeSync, lstatSync, fstatSync } = fs;
        const minuteAgoNs = BigInt(Date.now() - 60_000) * 1_000_000n + 1n;
        let firstLook = 1;
        let looks = 0;
        const move = (stats, isChatFile) => {
            if (isChatFile && typeof stats?.ctimeNs === 'bigint') {
                looks++;
                stats.ctimeNs = (isSettled ? minuteAgoNs : stats.ctimeNs) + (looks >= firstLook ? BigInt(looks) * 1_000_001n : 0n);
            }
            return stats;
        };
        jest.spyOn(fs, 'openSync').mockImplementation((file, ...rest) => {
            const descriptor = openSync(file, ...rest);
            if (file === chatFile) descriptors.add(descriptor);
            return descriptor;
        });
        jest.spyOn(fs, 'closeSync').mockImplementation((descriptor) => {
            closeSync(descriptor);
            if (descriptors.delete(descriptor) && afterFirstRead) {
                const callback = afterFirstRead;
                afterFirstRead = undefined;
                callback();
            }
        });
        jest.spyOn(fs, 'lstatSync').mockImplementation((file, options) => move(lstatSync(file, options), file === chatFile));
        jest.spyOn(fs, 'fstatSync').mockImplementation((descriptor, options) => move(fstatSync(descriptor, options), descriptors.has(descriptor)));
        return {
            startAt: (look) => {
                firstLook = look;
                looks = 0;
            },
            looks: () => looks,
            isChatFile: descriptor => descriptors.has(descriptor),
        };
    }

    const save = chat => chats.trySaveChat(chat, chatFile, false, 'default-user', 'Char', backupDir, { recoveryTarget });
    const open = () => recovery.loadActiveChatWithRecovery(recoveryTarget);

    test('takes a changed save, and the next one', async () => {
        moveChangeTime();

        const first = await save(makeChat('Second'));
        const second = await save(makeChat('Third', first.integrity));

        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(makeChat('Third', second.integrity)));
    });

    test('opens', () => {
        moveChangeTime();

        expect(open()).toMatchObject({ status: 'ok', recovered: false, records: makeChat() });
    });

    describe.each([
        ['an old change time', true],
        ['a recent change time', false],
    ])('with %s', (_age, isSettled) => {
        test.each([
            ['a changed save of an open chat', 'Second', true],
            ['a changed save', 'Second', false],
            ['an unchanged save of an open chat', 'Hello', true],
            ['an unchanged save', 'Hello', false],
        ])('takes %s, whichever look sees the first new time', async (_name, mes, isOpen) => {
            const clock = moveChangeTime({ isSettled });
            let looksOfSave = 1;
            for (let look = 1; look <= looksOfSave; look++) {
                clock.startAt(Infinity);
                fastpath.chatStateCache.invalidate(chatFile);
                writeChat();
                if (isOpen) {
                    open();
                }
                clock.startAt(look);

                const { integrity } = await save(makeChat(mes));

                looksOfSave = Math.max(looksOfSave, clock.looks());
                expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(makeChat(mes, integrity)));
            }
            expect(looksOfSave).toBeGreaterThan(2);
        });
    });

    test.each([
        ['a changed save', 'Mine!'],
        ['an unchanged save', 'Hello'],
    ])('still refuses %s over other content of the same size and modification time', async (_name, mes) => {
        const other = toJsonl(makeChat('Other'));
        const { atime, mtime } = fs.statSync(chatFile);
        moveChangeTime({
            afterFirstRead: () => {
                fs.writeFileSync(chatFile, other);
                fs.utimesSync(chatFile, atime, mtime);
            },
        });

        await expect(save(makeChat(mes))).rejects.toThrow(/changed after it was checked/i);

        expect(fs.readFileSync(chatFile, 'utf8')).toBe(other);
    });

    test('refuses a save when another program rewrites the file with the same size and modification time during the snapshot read', async () => {
        const other = toJsonl(makeChat('Other'));
        const { atime, mtime } = fs.statSync(chatFile);
        const clock = moveChangeTime();
        const { readSync } = fs;
        let isRewritten = false;
        jest.spyOn(fs, 'readSync').mockImplementation((descriptor, ...rest) => {
            const bytesRead = readSync(descriptor, ...rest);
            if (!isRewritten && clock.isChatFile(descriptor)) {
                isRewritten = true;
                fs.writeFileSync(chatFile, other);
                fs.utimesSync(chatFile, atime, mtime);
            }
            return bytesRead;
        });

        await expect(save(makeChat('Mine!'))).rejects.toThrow(/changed while it was being checked/i);

        expect(isRewritten).toBe(true);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(other);
    });

    test('refuses a symlinked chat save when the target is replaced during the snapshot read while change time advances', async () => {
        const { lstatSync, statSync } = fs;
        moveChangeTime();
        jest.spyOn(fs, 'lstatSync').mockImplementation((file, options) => {
            const stats = lstatSync(file, options);
            if (file === chatFile) {
                return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
                    isFile: () => false,
                    isSymbolicLink: () => true,
                });
            }
            return stats;
        });
        jest.spyOn(fs, 'statSync').mockImplementation((file, options) => {
            const stats = statSync(file, options);
            if (file === chatFile) {
                return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
                    ino: typeof stats.ino === 'bigint' ? stats.ino + 1n : stats.ino + 1,
                });
            }
            return stats;
        });

        await expect(save(makeChat('Mine!'))).rejects.toThrow(/changed while it was being checked/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(makeChat()));
    });

    test('takes a symlinked chat save when only the target change time advances during the snapshot read', async () => {
        const { lstatSync } = fs;
        moveChangeTime();
        jest.spyOn(fs, 'lstatSync').mockImplementation((file, options) => {
            const stats = lstatSync(file, options);
            if (file === chatFile) {
                return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
                    isFile: () => false,
                    isSymbolicLink: () => true,
                });
            }
            return stats;
        });

        const saved = await save(makeChat('Second'));
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(makeChat('Second', saved.integrity)));
    });

    test('refuses a save when another program appends a message while the content is compared', async () => {
        const appended = `\n${JSON.stringify({ name: 'User', is_user: true, mes: 'Appended' })}`;
        const clock = moveChangeTime();
        clock.startAt(Infinity);
        open();
        clock.startAt(2);
        const { readSync } = fs;
        let isAppended = false;
        jest.spyOn(fs, 'readSync').mockImplementation((descriptor, ...rest) => {
            const bytesRead = readSync(descriptor, ...rest);
            if (!isAppended && clock.isChatFile(descriptor)) {
                isAppended = true;
                fs.appendFileSync(chatFile, appended);
            }
            return bytesRead;
        });

        await expect(save(makeChat('Second'))).rejects.toThrow(/changed after it was checked/i);

        expect(isAppended).toBe(true);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(makeChat()) + appended);
    });

    test('does not restore an older snapshot over a chat that another program repairs during the load', async () => {
        await save(makeChat('Saved'));
        const repaired = toJsonl(makeChat('Fixed'));
        writeChat('x'.repeat(repaired.length));
        const { atime, mtime } = fs.statSync(chatFile);
        moveChangeTime();
        const { readFileSync } = fs;
        let brokenReads = 0;
        jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => {
            const data = readFileSync(file, ...rest);
            // The first read takes no lock. A broken chat is read again under the lock, and that read decides the restore.
            if (typeof file === 'number' && String(data).startsWith('xx') && ++brokenReads === 2) {
                fs.writeFileSync(chatFile, repaired);
                fs.utimesSync(chatFile, atime, mtime);
            }
            return data;
        });

        open();

        expect(brokenReads).toBe(2);
        expect(readFileSync(chatFile, 'utf8')).toBe(repaired);
    });
});
