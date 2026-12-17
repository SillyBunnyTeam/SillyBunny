import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

// The release of a lock can fail after its work is done, for example with EPERM on Windows while the lock folder is delete-pending.
const realLock = await import('../../../src/chat-file-lock.js');
let failRelease = false;
jest.unstable_mockModule('../../../src/chat-file-lock.js', () => ({
    ...realLock,
    withChatFileLocksAsync: async (filePaths, callback, options) => {
        const result = await realLock.withChatFileLocksAsync(filePaths, callback, options);
        if (failRelease) {
            throw Object.assign(new Error('operation not permitted, rmdir'), { code: 'EPERM', syscall: 'rmdir' });
        }
        return result;
    },
}));

const { router: chatsRouter } = await import('../../../src/endpoints/chats.js');

let baseUrl;
let directories;
let server;
let tempRoot;

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'rename-release-user' }, directories };
        next();
    });
    app.use('/api/chats', chatsRouter);
    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-chat-rename-release-'));
    directories = {
        backups: path.join(tempRoot, 'backups'),
        chats: path.join(tempRoot, 'chats'),
        characters: path.join(tempRoot, 'characters'),
        groupChats: path.join(tempRoot, 'group chats'),
    };
    for (const directory of Object.values(directories)) {
        fs.mkdirSync(directory, { recursive: true });
    }
});

afterEach(() => {
    failRelease = false;
    jest.restoreAllMocks();
    fs.rmSync(tempRoot, { recursive: true, force: true });
});

afterAll(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

function renameRequest() {
    return fetch(`${baseUrl}/api/chats/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatar_url: 'Test Card.png', original_file: 'Old Chat.jsonl', renamed_file: 'Renamed Chat.jsonl', is_group: false }),
    });
}

test('answers with the outcome of a rename that is done when the release of the locks fails', async () => {
    const chatDirectory = path.join(directories.chats, 'Test Card');
    fs.mkdirSync(chatDirectory, { recursive: true });
    fs.writeFileSync(path.join(chatDirectory, 'Old Chat.jsonl'), [
        JSON.stringify({ chat_metadata: {}, user_name: 'User', character_name: 'Character' }),
        JSON.stringify({ name: 'Character', mes: 'rename me' }),
    ].join('\n'));
    failRelease = true;
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await renameRequest();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, sanitizedFileName: 'Renamed Chat' });
    expect(fs.existsSync(path.join(chatDirectory, 'Old Chat.jsonl'))).toBe(false);
    expect(fs.existsSync(path.join(chatDirectory, 'Renamed Chat.jsonl'))).toBe(true);
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('release'), expect.objectContaining({ code: 'EPERM' }));
});

test('still answers 500 when the release fails and nothing was renamed', async () => {
    fs.mkdirSync(path.join(directories.chats, 'Test Card'), { recursive: true });
    failRelease = true;
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await renameRequest();

    expect(response.status).toBe(500);
});
