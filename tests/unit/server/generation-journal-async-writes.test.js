import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

afterEach(() => {
    jest.restoreAllMocks();
});

describe('generation journal async writes', () => {
    test('generation journal coalesces rapid mutations via async atomic writes without sync fsync stalls', async () => {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-journal-async-'));
        try {
            const journal = await import('../../../src/generation-journal.js');
            const user = { directories: { root: tempRoot } };
            const makePlan = index => ({
                chat: { avatar: 'Aster.png' },
                file: 'chat-1',
                kind: 'append',
                index,
                anchor: 'a1',
                target: null,
                started: '2026-11-26T00:00:00.000Z',
                page: 'page-1',
                message: { original_avatar: null },
                round: [],
            });

            const journalPath = path.join(tempRoot, journal.testExports.JOURNAL_FILE);
            journal.recordGeneration(user, 'gen-1', makePlan(1));
            journal.recordGeneration(user, 'gen-2', makePlan(2));
            // Not written synchronously before microtask flush.
            expect(fs.existsSync(journalPath)).toBe(false);

            await journal.flushJournal(journalPath);
            expect(fs.existsSync(journalPath)).toBe(true);
            const saved = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
            expect(saved.map(entry => entry.id)).toEqual(['gen-1', 'gen-2']);

            // Coalesce delete and verify file is removed cleanly.
            journal.forgetGeneration(user, 'gen-1');
            journal.forgetGeneration(user, 'gen-2');
            await journal.flushJournal(journalPath);
            expect(fs.existsSync(journalPath)).toBe(false);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});
