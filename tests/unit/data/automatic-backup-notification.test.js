/* global globalThis */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

const { router: chatsRouter, trySaveChat } = await import('../../../src/endpoints/chats.js');
const { triggerAutoSave } = await import('../../../src/endpoints/settings.js');
const list = await import('../../../src/sillybunny-notifications.js');
const { forgetAutomaticBackups, reportAutomaticBackup } = await import('../../../src/sillybunny-backup-health.js');

const THROTTLE_MS = 10_000;
const SETTINGS_WINDOW_MS = 10 * 60 * 1000;

describe('automatic backups that are not written', () => {
    let handle;
    let root;
    let backups;
    let previousDataRoot;
    let testCount = 0;

    beforeEach(() => {
        jest.useFakeTimers();
        // The throttle and the state of the backups are kept for each account, so each test has its own.
        handle = `writer-${testCount += 1}`;
        for (const method of ['error', 'warn']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
        previousDataRoot = globalThis.DATA_ROOT;
        globalThis.DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-backup-health-'));
        root = path.join(globalThis.DATA_ROOT, handle);
        backups = path.join(root, 'backups');
        fs.mkdirSync(backups, { recursive: true });
        fs.writeFileSync(path.join(root, 'settings.json'), '{"theme":"dark"}');
    });

    afterEach(() => {
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        jest.restoreAllMocks();
        fs.rmSync(globalThis.DATA_ROOT, { recursive: true, force: true, maxRetries: 5 });
        globalThis.DATA_ROOT = previousDataRoot;
    });

    const entries = () => list.openNotifications({ handle: handle });
    const blockBackups = () => {
        fs.rmSync(backups, { recursive: true, force: true });
        fs.writeFileSync(backups, 'a file where the folder belongs');
    };
    const repairBackups = () => {
        fs.rmSync(backups, { force: true });
        fs.mkdirSync(backups);
    };

    async function saveChat(text) {
        await trySaveChat(
            [{ chat_metadata: {}, user_name: 'unused', character_name: 'unused' }, { name: 'User', is_user: true, mes: text }],
            path.join(root, `${text}.jsonl`), false, handle, text, backups,
        );
        jest.advanceTimersByTime(THROTTLE_MS + 10);
    }

    function saveSettings() {
        triggerAutoSave(handle);
        jest.advanceTimersByTime(SETTINGS_WINDOW_MS + 10);
    }

    test('raise no notification while they work', async () => {
        await saveChat('one');
        saveSettings();
        expect(entries()).toEqual([]);
    });

    test('raise one notification for chats and settings together, and take it back when all of them work again', async () => {
        blockBackups();
        await saveChat('one');
        await saveChat('two');
        saveSettings();
        expect(entries()).toEqual([expect.objectContaining({ kind: 'backups-failing', values: {} })]);
        expect(list.openNotifications({ handle: 'another' })).toEqual([]);

        repairBackups();
        await saveChat('three');
        expect(entries()).toHaveLength(1);
        saveSettings();
        expect(entries()).toEqual([]);
    });

    test.each([
        ['a character', 'one.jsonl', () => ['/api/chats/get', { avatar_url: 'Rin.png', file_name: 'one' }], () => path.join(root, 'chats', 'Rin')],
        ['a group', 'one.jsonl', () => ['/api/chats/group/get', { id: 'one' }], () => path.join(root, 'group chats')],
        ['the information about a group', 'one.jsonl', () => ['/api/chats/group/info', { id: 'one' }], () => path.join(root, 'group chats')],
    ])('are noticed when the chat of %s is opened, and so is the repair', async (_name, file, getRequest, getFolder) => {
        jest.useRealTimers();
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { profile: { handle }, directories: { backups, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats') } };
            next();
        });
        app.use('/api/chats', chatsRouter);
        const server = await new Promise((resolve) => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        const [route, body] = getRequest();
        const open = async () => {
            const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            expect(response.status).toBe(200);
        };
        try {
            fs.mkdirSync(getFolder(), { recursive: true });
            fs.writeFileSync(path.join(getFolder(), file), '{"chat_metadata":{},"user_name":"unused","character_name":"unused"}\n{"name":"User","is_user":true,"mes":"one"}');
            blockBackups();
            await open();
            await open();
            expect(entries()).toEqual([expect.objectContaining({ kind: 'backups-failing' })]);

            repairBackups();
            await open();
            expect(entries()).toEqual([]);
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    });

    test('are news again for an account that takes the name of a deleted one', async () => {
        reportAutomaticBackup(handle, 'chat', false);
        forgetAutomaticBackups(handle);
        list.forgetAccountNotifications(handle);
        reportAutomaticBackup(handle, 'chat', false);
        expect(entries()).toHaveLength(1);
    });

    test('do not come back after a dismissal until a backup has worked', async () => {
        blockBackups();
        await saveChat('one');
        list.dismissNotifications({ handle: handle }, entries().map(({ id }) => id));
        await saveChat('two');
        expect(entries()).toEqual([]);

        repairBackups();
        await saveChat('three');
        blockBackups();
        await saveChat('four');
        expect(entries()).toHaveLength(1);
    });
});
