import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';

const {
    backupDedupeCache,
    chatInfoCache,
    chatStateCache,
    ensureBackupMtimeAfterSync,
    extractStatTuple,
    getLatestBackupFileInfo,
    pruneBackupsByPrefix,
    tryHardLinkPreWriteBackupSync,
    withValidationTime,
} = await import('../../../src/chat-io-fastpath.js');

const {
    clearChatRecoveryRuntimeCaches,
    createCharacterChatTarget,
} = await import('../../../src/chat-recovery.js');

const {
    clearActiveDeferredChatPreWrites,
    removeOldRegularChatBackups,
    trySaveChat,
} = await import('../../../src/endpoints/chats.js');

const DEFAULT_MAX_TOTAL_BACKUPS = 25;

function makeChatPayload(messageText, integrity = undefined) {
    const metadata = integrity ? { integrity } : {};
    return [
        { user_name: 'User', character_name: 'Char', chat_metadata: metadata },
        { name: 'Char', is_user: false, mes: messageText },
    ];
}

describe('Chat backup ring pruning under rapid back-to-back saves', () => {
    let tempRoot;
    let chatsRoot;
    let charChatsDir;
    let backupsDir;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-backup-prune-race-'));
        chatsRoot = path.join(tempRoot, 'chats');
        charChatsDir = path.join(chatsRoot, 'Char');
        backupsDir = path.join(tempRoot, 'backups');
        fs.mkdirSync(charChatsDir, { recursive: true });
        fs.mkdirSync(backupsDir, { recursive: true });
        chatStateCache.clear();
        chatInfoCache.clear();
        backupDedupeCache.clear();
        clearChatRecoveryRuntimeCaches();
        clearActiveDeferredChatPreWrites();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        clearActiveDeferredChatPreWrites();
        clearChatRecoveryRuntimeCaches();
        chatStateCache.clear();
        chatInfoCache.clear();
        backupDedupeCache.clear();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    test('pruneBackupsByPrefix preserves preserveFilePath even when strictly older than every peer for limit >= 1, and removes all for limit <= 0', () => {
        const prefix = 'chat_pre_write_char_';
        const oldestTime = new Date(Date.now() - 15_000);
        const midTime = new Date(Date.now() - 10_000);
        const newestTime = new Date(Date.now() - 5_000);

        const protectedFile = path.join(backupsDir, `${prefix}20261208-000000_0000-protected.jsonl`);
        const peerA = path.join(backupsDir, `${prefix}20261208-000000_aaaa-peer.jsonl`);
        const peerB = path.join(backupsDir, `${prefix}20261208-000000_bbbb-peer.jsonl`);
        const peerC = path.join(backupsDir, `${prefix}20261208-000000_cccc-peer.jsonl`);

        for (const [filePath, mtime] of [
            [protectedFile, oldestTime],
            [peerA, midTime],
            [peerB, newestTime],
            [peerC, newestTime],
        ]) {
            fs.writeFileSync(filePath, path.basename(filePath), 'utf8');
            fs.utimesSync(filePath, mtime, mtime);
        }

        pruneBackupsByPrefix(backupsDir, prefix, 3, [], { preserveFilePath: protectedFile });
        let remaining = fs.readdirSync(backupsDir).sort();
        expect(remaining).toHaveLength(3);
        expect(remaining).toContain(path.basename(protectedFile));
        expect(remaining).not.toContain(path.basename(peerA));

        pruneBackupsByPrefix(backupsDir, prefix, 1, [], { preserveFilePath: protectedFile });
        remaining = fs.readdirSync(backupsDir).sort();
        expect(remaining).toEqual([path.basename(protectedFile)]);

        pruneBackupsByPrefix(backupsDir, prefix, 0, [], { preserveFilePath: protectedFile });
        expect(fs.readdirSync(backupsDir)).toEqual([]);

        fs.writeFileSync(peerA, 'neg-limit', 'utf8');
        pruneBackupsByPrefix(backupsDir, prefix, -5, [], { preserveFilePath: peerA });
        expect(fs.readdirSync(backupsDir)).toEqual([]);
    });

    test('rapid trySaveChat saves through a symlinked backup directory keep the just-written pre-write backup', async () => {
        const linkedBackupsDir = path.join(tempRoot, 'backups-link');
        fs.symlinkSync(backupsDir, linkedBackupsDir, process.platform === 'win32' ? 'junction' : 'dir');
        const chatFile = path.join(charChatsDir, 'linked.jsonl');
        let res = await trySaveChat(makeChatPayload('msg-0'), chatFile, false, 'u1', 'Char', linkedBackupsDir, { deferBackup: false });

        // Every pre-write backup gets a future mtime, so a new backup trails its peers unless the prune is told which file to keep.
        const peerTime = new Date(Date.now() + 20_000);
        const realUtimes = fs.utimesSync.bind(fs);
        jest.spyOn(fs, 'utimesSync').mockImplementation(() => {
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        });

        for (let i = 1; i <= 8; i++) {
            for (const f of fs.readdirSync(backupsDir)) {
                if (f.startsWith('chat_pre_write_char_')) {
                    realUtimes(path.join(backupsDir, f), peerTime, peerTime);
                }
            }
            res = await trySaveChat(makeChatPayload(`msg-${i}`, res.integrity), chatFile, false, 'u1', 'Char', linkedBackupsDir, { deferBackup: false });
            const bodies = fs.readdirSync(backupsDir)
                .filter(f => f.startsWith('chat_pre_write_char_'))
                .map(f => fs.readFileSync(path.join(backupsDir, f), 'utf8'));
            expect(bodies.some(body => body.includes(`"msg-${i - 1}"`))).toBe(true);
        }
    });

    test('pruneBackupsByPrefix breaks equal-mtime ties deterministically in filename order even when readdirSync returns newest first', () => {
        const prefix = 'chat_char_';
        const tiedTime = new Date(Date.now() - 10_000);
        const names = [
            `${prefix}20261208-000001.jsonl`,
            `${prefix}20261208-000002.jsonl`,
            `${prefix}20261208-000003.jsonl`,
            `${prefix}20261208-000004.jsonl`,
        ];

        for (const name of names) {
            const fullPath = path.join(backupsDir, name);
            fs.writeFileSync(fullPath, name, 'utf8');
            fs.utimesSync(fullPath, tiedTime, tiedTime);
        }

        // Simulate Linux tmpfs directory order where the newest entry is returned first.
        const realReaddir = fs.readdirSync.bind(fs);
        jest.spyOn(fs, 'readdirSync').mockImplementation((dir, ...args) => {
            const result = realReaddir(dir, ...args);
            if (path.resolve(String(dir)) === path.resolve(backupsDir) && Array.isArray(result)) {
                return [...result].sort().reverse();
            }
            return result;
        });

        pruneBackupsByPrefix(backupsDir, prefix, 2);

        const remaining = realReaddir(backupsDir).sort();
        expect(remaining).toEqual(names.slice(-2));
        expect(getLatestBackupFileInfo(backupsDir, prefix)?.fileName).toBe(names[names.length - 1]);
    });

    test('rapid trySaveChat saves never unlink the just-written pre-write backup even when utimesSync fails and peers have >= mtime', async () => {
        const chatFile = path.join(charChatsDir, 'rapid-copy.jsonl');
        let res = await trySaveChat(makeChatPayload('msg-0'), chatFile, false, 'u1', 'Char', backupsDir, {
            deferBackup: false,
        });

        // Reproduce coarse-clock tmpfs and filesystems that refuse utimesSync so freshly written backups trail existing peers.
        const peerTime = new Date(Date.now() + 20_000);
        const realUtimes = fs.utimesSync.bind(fs);
        jest.spyOn(fs, 'utimesSync').mockImplementation(() => {
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        });

        for (let i = 1; i <= 8; i++) {
            const prevMsg = `msg-${i - 1}`;
            for (const f of fs.readdirSync(backupsDir)) {
                if (f.startsWith('chat_pre_write_char_')) {
                    realUtimes(path.join(backupsDir, f), peerTime, peerTime);
                }
            }
            res = await trySaveChat(makeChatPayload(`msg-${i}`, res.integrity), chatFile, false, 'u1', 'Char', backupsDir, {
                deferBackup: false,
            });
            const prewrites = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_pre_write_char_'));
            expect(prewrites.length).toBeLessThanOrEqual(3);
            const bodies = prewrites.map(f => fs.readFileSync(path.join(backupsDir, f), 'utf8'));
            expect(bodies.some(body => body.includes(`"${prevMsg}"`))).toBe(true);
        }
    });

    test('mixed hard-link and copy-fallback saves after bumped mtimes preserve strict chronological ring order without self-deletion', async () => {
        const chatFile = path.join(charChatsDir, 'rapid-mixed.jsonl');
        const recoveryTarget = createCharacterChatTarget({
            chatsDirectory: chatsRoot,
            backupDirectory: backupsDir,
            owner: 'Char',
            filename: 'rapid-mixed.jsonl',
        });

        let res = await trySaveChat(makeChatPayload('msg-0'), chatFile, false, 'u1', 'Char', backupsDir, {
            recoveryTarget,
            deferBackup: false,
        });

        // Rapid sub-millisecond hard-link bumps can push existing backup mtimes ahead of Date.now().
        const bumpedBase = Date.now() + 15_000;
        for (let i = 1; i <= 3; i++) {
            res = await trySaveChat(makeChatPayload(`msg-${i}`, res.integrity), chatFile, false, 'u1', 'Char', backupsDir, {
                recoveryTarget,
                deferBackup: false,
            });
            const latest = getLatestBackupFileInfo(backupsDir, 'chat_pre_write_char_');
            const mtime = new Date(bumpedBase + i * 10);
            fs.utimesSync(latest.filePath, mtime, mtime);
        }

        const linkSpy = jest.spyOn(fs, 'linkSync');
        // Repeat recoveryTarget on consecutive saves (i % 3 !== 2) so both hard-link and copy-fallback paths run after the bump.
        for (let i = 4; i <= 10; i++) {
            const prevMsg = `msg-${i - 1}`;
            const useRecovery = i % 3 !== 2;
            res = await trySaveChat(makeChatPayload(`msg-${i}`, res.integrity), chatFile, false, 'u1', 'Char', backupsDir, {
                recoveryTarget: useRecovery ? recoveryTarget : undefined,
                deferBackup: false,
            });
            const prewrites = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_pre_write_char_'));
            expect(prewrites).toHaveLength(3);
            const latest = getLatestBackupFileInfo(backupsDir, 'chat_pre_write_char_');
            expect(latest).not.toBeNull();
            expect(fs.readFileSync(latest.filePath, 'utf8')).toContain(`"${prevMsg}"`);
        }
        expect(linkSpy).toHaveBeenCalled();

        const finalBodies = fs.readdirSync(backupsDir)
            .filter(f => f.startsWith('chat_pre_write_char_'))
            .map(f => fs.readFileSync(path.join(backupsDir, f), 'utf8'));
        expect(finalBodies.some(b => b.includes('"msg-7"'))).toBe(true);
        expect(finalBodies.some(b => b.includes('"msg-8"'))).toBe(true);
        expect(finalBodies.some(b => b.includes('"msg-9"'))).toBe(true);
    });

    test('full global pre-write ring with future-bumped peers never evicts another chat just-written backup', async () => {
        const futureBase = Date.now() + 5_000;
        for (let j = 0; j < DEFAULT_MAX_TOTAL_BACKUPS; j++) {
            const fillerPath = path.join(backupsDir, `chat_pre_write_zzzother${j}_20261208-000000_ffff${String(j).padStart(4, '0')}.jsonl`);
            fs.writeFileSync(fillerPath, `{"chat_metadata":{}}\n{"mes":"filler-${j}"}`, 'utf8');
            const mtime = new Date(futureBase + j * 10);
            fs.utimesSync(fillerPath, mtime, mtime);
        }

        const chatFile = path.join(charChatsDir, 'other-chat.jsonl');
        const res0 = await trySaveChat(makeChatPayload('alpha-0'), chatFile, false, 'u1', 'Alpha', backupsDir, {
            deferBackup: false,
        });
        await trySaveChat(makeChatPayload('alpha-1', res0.integrity), chatFile, false, 'u1', 'Alpha', backupsDir, {
            deferBackup: false,
        });

        const allPrewrites = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_pre_write_'));
        const alphaPrewrites = allPrewrites.filter(f => f.startsWith('chat_pre_write_alpha_'));
        expect(allPrewrites).toHaveLength(DEFAULT_MAX_TOTAL_BACKUPS);
        expect(alphaPrewrites).toHaveLength(1);
        expect(fs.readFileSync(path.join(backupsDir, alphaPrewrites[0]), 'utf8')).toContain('"alpha-0"');
    });

    test('tryHardLinkPreWriteBackupSync advances mtime strictly past bigint nanosecond floor even when source is ahead of Date.now()', () => {
        const src = path.join(tempRoot, 'latest.jsonl');
        const dst = path.join(backupsDir, 'chat_pre_write_char_20261208-000000_0001.jsonl');
        fs.writeFileSync(src, '{"chat_metadata":{}}\n{"mes":"src"}', 'utf8');
        const futureSource = new Date(Date.now() + 5_000);
        fs.utimesSync(src, futureSource, futureSource);
        const st = fs.lstatSync(src, { bigint: true });
        const newestNs = st.mtimeNs > st.ctimeNs ? st.mtimeNs : st.ctimeNs;
        const tuple = withValidationTime(extractStatTuple(st), newestNs + 200_000_000n);
        const sameTickFloorNs = st.mtimeNs;

        const result = tryHardLinkPreWriteBackupSync(src, dst, tuple, sameTickFloorNs, null);
        expect(result.linked).toBe(true);
        expect(result.bumpedMtime).toBe(true);
        expect(result.tuple.mtimeNs > sameTickFloorNs).toBe(true);
    });

    test('ensureBackupMtimeAfterSync advances past sub-millisecond floorNs just below a millisecond boundary', () => {
        const targetFile = path.join(backupsDir, 'chat_pre_write_char_20261208-000000_0002.jsonl');
        fs.writeFileSync(targetFile, '{"chat_metadata":{}}\n{"mes":"subms"}', 'utf8');
        const st = fs.lstatSync(targetFile, { bigint: true });
        // Simulate a previous utimesSync whose float64-seconds conversion landed 42 ns below a millisecond boundary.
        const subMsFloorNs = ((st.mtimeNs / 1_000_000n) + 5_000n) * 1_000_000n - 42n;

        const utimesSpy = jest.spyOn(fs, 'utimesSync');
        const updated = ensureBackupMtimeAfterSync(targetFile, subMsFloorNs);
        expect(updated).not.toBeNull();
        expect(utimesSpy).toHaveBeenCalledTimes(1);
        const requestedMs = utimesSpy.mock.calls[0][1].getTime();
        const expectedMinMs = Number((subMsFloorNs + 999_999n) / 1_000_000n) + 1;
        expect(requestedMs).toBe(expectedMinMs);
        expect(updated.mtimeNs > subMsFloorNs).toBe(true);
    });

    test('ensureBackupMtimeAfterSync tracks per-directory monotonic floor across calls and resets on backupDedupeCache.clear()', () => {
        const fileA = path.join(backupsDir, 'chat_pre_write_a_20261208-000000_0001.jsonl');
        const fileB = path.join(backupsDir, 'chat_pre_write_b_20261208-000000_0002.jsonl');
        const fileC = path.join(backupsDir, 'chat_pre_write_c_20261208-000000_0003.jsonl');
        const baseTime = new Date(Date.now() + 5_000);

        for (const p of [fileA, fileB, fileC]) {
            fs.writeFileSync(p, '{"chat_metadata":{}}\n{"mes":"x"}', 'utf8');
            fs.utimesSync(p, baseTime, baseTime);
        }

        const tupleA = ensureBackupMtimeAfterSync(fileA, null);
        const tupleB = ensureBackupMtimeAfterSync(fileB, null);
        expect(tupleA).not.toBeNull();
        expect(tupleB).not.toBeNull();
        expect(tupleB.mtimeNs > tupleA.mtimeNs).toBe(true);

        backupDedupeCache.clear();
        const utimesSpy = jest.spyOn(fs, 'utimesSync');
        const tupleC = ensureBackupMtimeAfterSync(fileC, null);
        expect(tupleC).not.toBeNull();
        expect(utimesSpy).not.toHaveBeenCalled();
    });

    test('far-future clock-glitched backup never poisons backupMtimeFloorByDir or stamps other chats into the far future', async () => {
        const farFuture = new Date('2099-01-01T00:00:00.000Z');
        const poisonedSameChat = path.join(backupsDir, 'chat_pre_write_char_20990101-000000_ffff0000.jsonl');
        fs.writeFileSync(poisonedSameChat, '{"chat_metadata":{}}\n{"mes":"poison-char"}', 'utf8');
        fs.utimesSync(poisonedSameChat, farFuture, farFuture);
        ensureBackupMtimeAfterSync(poisonedSameChat, null);

        for (let j = 1; j < DEFAULT_MAX_TOTAL_BACKUPS; j++) {
            const poisonedPath = path.join(backupsDir, `chat_pre_write_poison${j}_20990101-000000_ffff${String(j).padStart(4, '0')}.jsonl`);
            fs.writeFileSync(poisonedPath, `{"chat_metadata":{}}\n{"mes":"poison-${j}"}`, 'utf8');
            fs.utimesSync(poisonedPath, farFuture, farFuture);
        }

        const chatFile = path.join(charChatsDir, 'normal.jsonl');
        const recoveryTarget = createCharacterChatTarget({
            chatsDirectory: chatsRoot,
            backupDirectory: backupsDir,
            owner: 'Char',
            filename: 'normal.jsonl',
        });
        const res0 = await trySaveChat(makeChatPayload('sane-0'), chatFile, false, 'u1', 'Char', backupsDir, {
            recoveryTarget,
            deferBackup: false,
        });
        await trySaveChat(makeChatPayload('sane-1', res0.integrity), chatFile, false, 'u1', 'Char', backupsDir, {
            recoveryTarget,
            deferBackup: false,
        });

        const charPrewrites = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_pre_write_char_'));
        const sanePrewrite = charPrewrites.find(f => fs.readFileSync(path.join(backupsDir, f), 'utf8').includes('"sane-0"'));
        expect(sanePrewrite).toBeDefined();
        const savedPath = path.join(backupsDir, sanePrewrite);
        const savedMtimeMs = Number(fs.lstatSync(savedPath, { bigint: true }).mtimeNs / 1_000_000n);
        expect(savedMtimeMs).toBeLessThan(Date.now() + 60_000);

        const betaFile = path.join(charChatsDir, 'beta.jsonl');
        const beta0 = await trySaveChat(makeChatPayload('beta-0'), betaFile, false, 'u1', 'Beta', backupsDir, {
            deferBackup: false,
        });
        await trySaveChat(makeChatPayload('beta-1', beta0.integrity), betaFile, false, 'u1', 'Beta', backupsDir, {
            deferBackup: false,
        });
        const betaPrewrites = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_pre_write_beta_'));
        expect(betaPrewrites).toHaveLength(1);
        const betaPath = path.join(backupsDir, betaPrewrites[0]);
        expect(fs.readFileSync(betaPath, 'utf8')).toContain('"beta-0"');
        expect(Number(fs.lstatSync(betaPath, { bigint: true }).mtimeNs / 1_000_000n)).toBeLessThan(Date.now() + 60_000);
    });

    test('tryHardLinkPreWriteBackupSync still bumps an aged hard link to Date.now() when newestExistingMtime is far in the future', () => {
        const agedSrc = path.join(tempRoot, 'aged-latest.jsonl');
        const agedDst = path.join(backupsDir, 'chat_pre_write_aged_20261208-000000_0001.jsonl');
        fs.writeFileSync(agedSrc, '{"chat_metadata":{}}\n{"mes":"aged"}', 'utf8');
        const sixMonthsAgo = new Date(Date.now() - 180 * 86_400 * 1000);
        fs.utimesSync(agedSrc, sixMonthsAgo, sixMonthsAgo);
        const agedStats = fs.lstatSync(agedSrc, { bigint: true });
        const agedNewestNs = agedStats.mtimeNs > agedStats.ctimeNs ? agedStats.mtimeNs : agedStats.ctimeNs;
        const agedTuple = withValidationTime(extractStatTuple(agedStats), agedNewestNs + 200_000_000n);
        const year2099Ns = 4_070_908_800_000_000_000n;
        const linked = tryHardLinkPreWriteBackupSync(agedSrc, agedDst, agedTuple, year2099Ns, null);
        expect(linked.linked).toBe(true);
        expect(linked.bumpedMtime).toBe(true);
        expect(Number(linked.tuple.mtimeNs / 1_000_000n)).toBeLessThan(Date.now() + 60_000);
        expect(Number(linked.tuple.mtimeNs / 1_000_000n)).toBeGreaterThanOrEqual(Date.now() - 5_000);
    });

    test('pruneBackupsByPrefix resolves an unnormalized preserveFilePath, tolerates ENOENT and directories, ignores missing or outside preserveFilePath, and handles NaN limit', () => {
        const prefix = 'chat_pre_write_char_';
        const tiedTime = new Date(Date.now() - 10_000);
        const keepPath = path.join(backupsDir, `${prefix}20261208-000000_0000-keep.jsonl`);
        const peerA = path.join(backupsDir, `${prefix}20261208-000000_aaaa-peer.jsonl`);
        const peerB = path.join(backupsDir, `${prefix}20261208-000000_bbbb-peer.jsonl`);
        const nestedDir = path.join(backupsDir, `${prefix}subdir`);
        fs.mkdirSync(nestedDir);
        for (const p of [keepPath, peerA, peerB]) {
            fs.writeFileSync(p, path.basename(p), 'utf8');
            fs.utimesSync(p, tiedTime, tiedTime);
        }

        const lstatSpy = jest.spyOn(fs, 'lstatSync');
        pruneBackupsByPrefix(backupsDir, prefix, Number.NaN, [], { preserveFilePath: keepPath });
        expect(lstatSpy).not.toHaveBeenCalled();
        lstatSpy.mockRestore();

        const unnormalizedKeepPath = `${backupsDir}${path.sep}.${path.sep}${path.basename(keepPath)}`;

        const realReaddir = fs.readdirSync.bind(fs);
        jest.spyOn(fs, 'readdirSync').mockImplementation((dir, ...args) => {
            const list = realReaddir(dir, ...args);
            if (path.resolve(String(dir)) === path.resolve(backupsDir) && Array.isArray(list)) {
                return [`${prefix}20261208-000000_0000-vanished.jsonl`, ...list];
            }
            return list;
        });

        pruneBackupsByPrefix(backupsDir, prefix, 2, [], { preserveFilePath: unnormalizedKeepPath });

        const remaining = realReaddir(backupsDir).sort();
        expect(remaining).toContain(path.basename(keepPath));
        expect(remaining).toContain(path.basename(peerB));
        expect(remaining).toContain(path.basename(nestedDir));
        expect(remaining).not.toContain(path.basename(peerA));

        const outsideFile = path.join(tempRoot, 'outside.jsonl');
        fs.writeFileSync(outsideFile, 'outside', 'utf8');
        const peerC = path.join(backupsDir, `${prefix}20261208-000000_cccc-peer.jsonl`);
        fs.writeFileSync(peerC, 'c', 'utf8');
        fs.utimesSync(peerC, tiedTime, tiedTime);
        pruneBackupsByPrefix(backupsDir, prefix, 2, [], { preserveFilePath: path.join(backupsDir, 'missing.jsonl') });
        pruneBackupsByPrefix(backupsDir, prefix, 1, [], { preserveFilePath: outsideFile });
        expect(realReaddir(backupsDir).filter(f => f.endsWith('.jsonl'))).toEqual([path.basename(peerC)]);
    });

    test('pruneBackupsByPrefix orders by bigint mtimeNs even when float64 mtimeMs collapses sub-ULP nanosecond offsets', () => {
        const prefix = 'chat_pre_write_nano_';
        const olderByNs = path.join(backupsDir, `${prefix}20261208-000000_zzzz-older.jsonl`);
        const newerByNs = path.join(backupsDir, `${prefix}20261208-000000_0000-newer.jsonl`);
        const newestByNs = path.join(backupsDir, `${prefix}20261208-000000_1111-newest.jsonl`);
        const identicalTime = new Date(Date.now() - 10_000);
        for (const p of [newestByNs, newerByNs, olderByNs]) {
            fs.writeFileSync(p, path.basename(p), 'utf8');
            fs.utimesSync(p, identicalTime, identicalTime);
        }

        // At 1.796e12 ms, IEEE-754 float64 ULP is ~244 ns, so +10n/+20n/+30n collapse to one float64 mtimeMs.
        const baseNs = 1_796_732_800_000_000_000n;
        const collapsedMs = baseNs / 1_000_000n;
        const mtimeMap = new Map([
            [path.resolve(olderByNs), baseNs + 10n],
            [path.resolve(newerByNs), baseNs + 20n],
            [path.resolve(newestByNs), baseNs + 30n],
        ]);
        const realLstat = fs.lstatSync.bind(fs);
        jest.spyOn(fs, 'lstatSync').mockImplementation((target, opts) => {
            const st = realLstat(target, opts);
            const override = mtimeMap.get(path.resolve(String(target)));
            if (override !== undefined && opts && typeof opts === 'object' && opts.bigint) {
                return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
                    mtimeNs: override,
                    mtimeMs: collapsedMs,
                });
            }
            return st;
        });

        pruneBackupsByPrefix(backupsDir, prefix, 2);

        const remaining = fs.readdirSync(backupsDir).sort();
        expect(remaining).toEqual([path.basename(newerByNs), path.basename(newestByNs)]);
    });

    test('regular chat backups and removeOldRegularChatBackups preserve preserveFilePath while excluding recovery prefixes', () => {
        const futureBase = Date.now() + 5_000;
        const protectedRegular = path.join(backupsDir, 'chat_alpha_20260101-000000.jsonl');
        const newerRegularA = path.join(backupsDir, 'chat_beta_20261208-000001.jsonl');
        const newerRegularB = path.join(backupsDir, 'chat_gamma_20261208-000002.jsonl');
        const preWriteGuard = path.join(backupsDir, 'chat_pre_write_alpha_20260101-000000_id.jsonl');
        const forcedGuard = path.join(backupsDir, 'chat_forced_overwrite_alpha_20260101-000000.jsonl');

        const oldTime = new Date(Date.now() - 20_000);
        fs.writeFileSync(protectedRegular, 'reg-protected', 'utf8');
        fs.utimesSync(protectedRegular, oldTime, oldTime);
        fs.writeFileSync(preWriteGuard, 'prewrite', 'utf8');
        fs.utimesSync(preWriteGuard, oldTime, oldTime);
        fs.writeFileSync(forcedGuard, 'forced', 'utf8');
        fs.utimesSync(forcedGuard, oldTime, oldTime);
        for (const [idx, p] of [[0, newerRegularA], [1, newerRegularB]]) {
            fs.writeFileSync(p, `reg-${idx}`, 'utf8');
            const mtime = new Date(futureBase + idx * 10);
            fs.utimesSync(p, mtime, mtime);
        }

        removeOldRegularChatBackups(backupsDir, 2, { preserveFilePath: protectedRegular });
        const afterRemoveOld = fs.readdirSync(backupsDir);
        expect(afterRemoveOld).toContain(path.basename(protectedRegular));
        expect(afterRemoveOld).toContain(path.basename(newerRegularB));
        expect(afterRemoveOld).not.toContain(path.basename(newerRegularA));
        expect(afterRemoveOld).toContain(path.basename(preWriteGuard));
        expect(afterRemoveOld).toContain(path.basename(forcedGuard));
    });

    test('regular chat backup written through trySaveChat survives a full global regular ring with future-bumped peers', async () => {
        const futureBase = Date.now() + 5_000;
        const freshBackupsDir = path.join(tempRoot, 'regular-ring-backups');
        fs.mkdirSync(freshBackupsDir, { recursive: true });
        for (let j = 0; j < DEFAULT_MAX_TOTAL_BACKUPS; j++) {
            const p = path.join(freshBackupsDir, `chat_zzzother${j}_20261208-0000${String(j).padStart(2, '0')}.jsonl`);
            fs.writeFileSync(p, `{"chat_metadata":{}}\n{"mes":"reg-filler-${j}"}`, 'utf8');
            const mtime = new Date(futureBase + j * 10);
            fs.utimesSync(p, mtime, mtime);
        }
        const chatFile = path.join(charChatsDir, 'regular-save.jsonl');
        await trySaveChat(makeChatPayload('regular-saved-body'), chatFile, false, 'u1', 'Alpha', freshBackupsDir, {
            deferBackup: false,
        });
        const allRegular = fs.readdirSync(freshBackupsDir).filter(f => f.startsWith('chat_') && !f.startsWith('chat_pre_write_') && !f.startsWith('chat_forced_overwrite_'));
        const alphaRegular = allRegular.filter(f => f.startsWith('chat_alpha_'));
        expect(allRegular).toHaveLength(DEFAULT_MAX_TOTAL_BACKUPS);
        expect(alphaRegular).toHaveLength(1);
        expect(fs.readFileSync(path.join(freshBackupsDir, alphaRegular[0]), 'utf8')).toContain('"regular-saved-body"');
    });

    test('a regular chat backup survives the per-chat limit when its peer is ahead in mtime and the file system refuses timestamp updates', async () => {
        const previousLimit = process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS;
        process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS = '1';
        try {
            const peer = path.join(backupsDir, 'chat_alpha_20261208-000000.jsonl');
            fs.writeFileSync(peer, '{"chat_metadata":{}}\n{"mes":"older-peer"}', 'utf8');
            const future = new Date(Date.now() + 20_000);
            fs.utimesSync(peer, future, future);
            jest.spyOn(fs, 'utimesSync').mockImplementation(() => {
                throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
            });

            const chatFile = path.join(charChatsDir, 'common-limit.jsonl');
            await trySaveChat(makeChatPayload('common-limit-body'), chatFile, false, 'u1', 'Alpha', backupsDir, { deferBackup: false });

            const alphaRegular = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_alpha_'));
            expect(alphaRegular).toHaveLength(1);
            expect(fs.readFileSync(path.join(backupsDir, alphaRegular[0]), 'utf8')).toContain('"common-limit-body"');
        } finally {
            if (previousLimit === undefined) {
                delete process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS;
            } else {
                process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS = previousLimit;
            }
        }
    });

    test('forced-overwrite backups survive a full global forced-overwrite ring when peers are ahead in mtime', async () => {
        const futureBase = Date.now() + 5_000;
        for (let j = 0; j < DEFAULT_MAX_TOTAL_BACKUPS; j++) {
            const fillerPath = path.join(backupsDir, `chat_forced_overwrite_zzzother${j}_20261208-000000.jsonl`);
            fs.writeFileSync(fillerPath, `{"chat_metadata":{}}\n{"mes":"forced-${j}"}`, 'utf8');
            const mtime = new Date(futureBase + j * 10);
            fs.utimesSync(fillerPath, mtime, mtime);
        }

        const chatFile = path.join(charChatsDir, 'forced.jsonl');
        await trySaveChat(makeChatPayload('before-force'), chatFile, false, 'u1', 'Alpha', backupsDir, {
            deferBackup: false,
        });
        await trySaveChat(makeChatPayload('after-force'), chatFile, true, 'u1', 'Alpha', backupsDir, {
            deferBackup: false,
        });

        const allForced = fs.readdirSync(backupsDir).filter(f => f.startsWith('chat_forced_overwrite_'));
        const forcedBackups = allForced.filter(f => f.startsWith('chat_forced_overwrite_alpha_'));
        expect(allForced).toHaveLength(DEFAULT_MAX_TOTAL_BACKUPS);
        expect(forcedBackups).toHaveLength(1);
        expect(fs.readFileSync(path.join(backupsDir, forcedBackups[0]), 'utf8')).toContain('"before-force"');
    });
});
