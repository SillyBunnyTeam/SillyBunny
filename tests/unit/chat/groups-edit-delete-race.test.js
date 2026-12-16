import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';
import { withSidecarLockAsync } from '../../support/util/sidecar-lock.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const diskCacheEnvironmentKey = 'SILLYTAVERN_PERFORMANCE_USEDISKCACHE';
const originalDiskCacheSetting = process.env[diskCacheEnvironmentKey];
process.env[diskCacheEnvironmentKey] = 'false';
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

// Import before unstable_mockModule so mocked routes still acquire the real sidecar lock.
const realDateAdded = await import('../../../src/entity-date-added.js');
const reached = new Map();
function reachedPromise(name) {
    let signal;
    const promise = new Promise((resolve) => {
        signal = resolve;
    });
    reached.set(name, signal);
    return promise;
}
jest.unstable_mockModule('../../../src/entity-date-added.js', () => ({
    ...realDateAdded,
    ensureEntityDateAddedAsync: (...args) => {
        reached.get('ensure')?.();
        return realDateAdded.ensureEntityDateAddedAsync(...args);
    },
    removeEntityDateAddedAsync: (...args) => {
        reached.get('remove')?.();
        return realDateAdded.removeEntityDateAddedAsync(...args);
    },
}));

const { router: groupsRouter } = await import('../../../src/endpoints/groups.js');

let baseUrl;
let directories;
let server;
let tempRoot;

beforeAll(async () => {
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'group-race-user' }, directories };
        next();
    });
    app.use('/api/groups', groupsRouter);
    await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-group-race-'));
    directories = {
        root: tempRoot,
        backups: path.join(tempRoot, 'backups'),
        groupChats: path.join(tempRoot, 'group chats'),
        groups: path.join(tempRoot, 'groups'),
    };
    for (const directory of Object.values(directories)) {
        fs.mkdirSync(directory, { recursive: true });
    }
});

afterEach(() => {
    reached.clear();
    jest.restoreAllMocks();
    fs.rmSync(tempRoot, { recursive: true, force: true });
});

afterAll(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (originalDiskCacheSetting === undefined) {
        delete process.env[diskCacheEnvironmentKey];
    } else {
        process.env[diskCacheEnvironmentKey] = originalDiskCacheSetting;
    }
    process.chdir(originalWorkingDirectory);
});

function postJson(resource, body) {
    return fetch(`${baseUrl}${resource}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

test('a delete that runs while an edit waits for the date-added sidecar leaves the group deleted', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {});
    const group = { id: 'raced-group', name: 'Raced', members: [], chats: ['raced-chat'] };
    const groupFile = path.join(directories.groups, 'raced-group.json');
    const chatFile = path.join(directories.groupChats, 'raced-chat.jsonl');
    fs.writeFileSync(groupFile, JSON.stringify(group));
    fs.writeFileSync(chatFile, '{}\n');

    let markHeld;
    const held = new Promise((resolve) => {
        markHeld = resolve;
    });
    let endHold;
    const holding = withSidecarLockAsync(realDateAdded.ENTITY_DATE_ADDED_FILE, tempRoot, () => new Promise((resolve) => {
        endHold = resolve;
        markHeld();
    }));
    await held;

    const editReached = reachedPromise('ensure');
    const removeReached = reachedPromise('remove');
    const editing = postJson('/api/groups/edit', { ...group, name: 'Edited' });
    await editReached;
    const deleting = postJson('/api/groups/delete', { id: 'raced-group' });
    // The delete removes the files before it awaits the sidecar, so it has removed them when it reaches the sidecar.
    await removeReached;
    endHold();
    await holding;
    const [editResponse, deleteResponse] = await Promise.all([editing, deleting]);

    expect(deleteResponse.status).toBe(200);
    expect(editResponse.status).toBe(200);
    expect(fs.existsSync(groupFile)).toBe(false);
    expect(fs.existsSync(chatFile)).toBe(false);
});
