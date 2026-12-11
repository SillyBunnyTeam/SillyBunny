import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';

import { createAutoStash } from '../src/server-admin-auto-stash.js';

// These tests run real git against throwaway repositories: the failure modes sit in what git leaves on disk.
const ISOLATED_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
    delete ISOLATED_ENV[key];
}
const IDENTITY = ['user.name=Test', 'user.email=test@example.invalid', 'commit.gpgsign=false'];

const tempDirectories = [];

function runGit(cwd, ...args) {
    return execFileSync('git', ['-c', 'init.defaultBranch=main', ...IDENTITY.flatMap(entry => ['-c', entry]), ...args], { cwd, encoding: 'utf8', env: ISOLATED_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(root, file, content) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
}

function read(root, file) {
    return fs.readFileSync(path.join(root, file), 'utf8');
}

/**
 * Creates a clone that is one commit behind its remote, the state of a checkout before an update.
 * `upstream` maps a path to its new content, or to null to delete it.
 */
function createCheckout(upstream) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-auto-stash-'));
    tempDirectories.push(base);
    const remote = path.join(base, 'remote.git');
    const work = path.join(base, 'work');
    const other = path.join(base, 'other');

    runGit(base, 'init', '--bare', remote);
    runGit(base, 'clone', remote, work);
    write(work, 'a.txt', 'base\n');
    write(work, 'b.txt', 'line1\nline2\n');
    write(work, 'src/boot.js', 'export const boot = 1;\n');
    runGit(work, 'add', '.');
    runGit(work, 'commit', '-m', 'base');
    runGit(work, 'push', 'origin', 'main');

    runGit(base, 'clone', remote, other);
    for (const [file, content] of Object.entries(upstream)) {
        if (content === null) {
            runGit(other, 'rm', file);
        } else {
            write(other, file, content);
            runGit(other, 'add', file);
        }
    }
    runGit(other, 'commit', '-m', 'upstream');
    runGit(other, 'push', 'origin', 'main');
    runGit(work, 'fetch');

    return { work, git: simpleGit({ baseDir: work, config: IDENTITY }) };
}

function stashShas(work) {
    return runGit(work, 'stash', 'list', '--format=%H').split('\n').filter(Boolean);
}

function mergeUpstream(work) {
    runGit(work, 'merge', '--ff-only', 'origin/main');
}

beforeAll(() => {
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterAll(() => {
    jest.restoreAllMocks();
});

afterEach(() => {
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('createAutoStash with real git', () => {
    let checkout;
    let autoStash;

    beforeEach(() => {
        checkout = createCheckout({ 'c.txt': 'upstream\n' });
        autoStash = createAutoStash(() => checkout.git);
    });

    test('counts the stash only when git saved an entry', async () => {
        expect(await autoStash.push(checkout.git, 'nothing to save')).toBe(false);
        expect(autoStash.wasStashed()).toBe(false);
        expect(await autoStash.popOnce('after update')).toBeNull();

        write(checkout.work, 'a.txt', 'older stash of the user\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'user stash');
        const [userStash] = stashShas(checkout.work);

        expect(await autoStash.push(checkout.git, 'nothing new to save')).toBe(false);
        expect(autoStash.wasStashed()).toBe(false);
        expect(await autoStash.popOnce('after update')).toBeNull();
        expect(stashShas(checkout.work)).toEqual([userStash]);
    });

    test('restores tracked and untracked changes and leaves an older user stash alone', async () => {
        write(checkout.work, 'a.txt', 'older stash of the user\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'user stash');
        const [userStash] = stashShas(checkout.work);

        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        write(checkout.work, 'notes/u.txt', 'untracked\n');
        expect(await autoStash.push(checkout.git, 'SillyBunny auto-stash before update')).toBe(true);
        mergeUpstream(checkout.work);

        expect(await autoStash.popOnce('after update')).toBeNull();
        expect(autoStash.getWarning()).toBeNull();
        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
        expect(read(checkout.work, 'notes/u.txt')).toBe('untracked\n');
        expect(read(checkout.work, 'c.txt')).toBe('upstream\n');
        expect(stashShas(checkout.work)).toEqual([userStash]);
    });

    test('does not pop when another entry sits on top, and names its own SHA', async () => {
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        expect(await autoStash.push(checkout.git, 'SillyBunny auto-stash before update')).toBe(true);
        const [ownSha] = stashShas(checkout.work);

        write(checkout.work, 'b.txt', 'line1\nsomeone else\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'second tab');
        const [otherSha] = stashShas(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(ownSha);
        expect(warning).toContain('Your changes remain in git stash');
        expect(stashShas(checkout.work)).toEqual([otherSha, ownSha]);
        expect(read(checkout.work, 'a.txt')).toBe('base\n');
        expect(read(checkout.work, 'b.txt')).toBe('line1\nline2\n');
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
    });

    test('does not pop the same entry twice', async () => {
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        write(checkout.work, 'b.txt', 'line1\nsomeone else\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'user stash');
        const before = stashShas(checkout.work);

        await autoStash.popOnce('after update');
        await autoStash.popOnce('after update failure');

        expect(stashShas(checkout.work)).toEqual(before);
    });
});

describe('createAutoStash when the restore conflicts', () => {
    function expectNoConflictState(work) {
        expect(runGit(work, 'ls-files', '--unmerged')).toBe('');
        expect(runGit(work, 'diff', '--name-only', '--diff-filter=U')).toBe('');
        const withMarkers = runGit(work, 'ls-files', '-z').split('\0').filter(Boolean)
            .filter(file => fs.existsSync(path.join(work, file)) && /^(<{7}|>{7}) /m.test(read(work, file)));
        expect(withMarkers).toEqual([]);
    }

    test('keeps the entry whole, clears conflict markers and the index, and names the SHA', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n', 'src/boot.js': 'export const boot = 2;\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'src/boot.js', 'export const boot = 3;\n');
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        write(checkout.work, 'notes/u.txt', 'untracked\n');

        expect(await autoStash.push(checkout.git, 'SillyBunny auto-stash before update')).toBe(true);
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(sha);
        expect(warning).toContain('Your changes remain in git stash');
        expect(warning).toContain('b.txt');
        expect(autoStash.getWarning()).toBe(warning);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();

        // The stash entry still holds every change, tracked and untracked.
        expect(stashShas(checkout.work)).toEqual([sha]);
        expect(runGit(checkout.work, 'show', `${sha}:b.txt`)).toBe('line1\nLOCAL\n');
        expect(runGit(checkout.work, 'show', `${sha}:src/boot.js`)).toBe('export const boot = 3;\n');
        expect(runGit(checkout.work, 'show', `${sha}:a.txt`)).toBe('base\nlocal edit\n');
        expect(runGit(checkout.work, 'show', `${sha}^3:notes/u.txt`)).toBe('untracked\n');

        // The conflicted files are the checked-out version, so the server can boot.
        expectNoConflictState(checkout.work);
        expect(read(checkout.work, 'b.txt')).toBe('line1\nREMOTE\n');
        expect(read(checkout.work, 'src/boot.js')).toBe('export const boot = 2;\n');

        // Untracked files that the pop restored are not deleted.
        expect(read(checkout.work, 'notes/u.txt')).toBe('untracked\n');
    });

    test('handles a file that the update deleted and the user changed', async () => {
        const checkout = createCheckout({ 'b.txt': null });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');

        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(sha);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
        expect(stashShas(checkout.work)).toEqual([sha]);
        expect(runGit(checkout.work, 'show', `${sha}:b.txt`)).toBe('line1\nLOCAL\n');
        expectNoConflictState(checkout.work);
    });

    test('refuses a restart when the conflicted files could not be reset', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        const failingReset = new Proxy(checkout.git, {
            get(target, property) {
                if (property === 'raw') {
                    return args => (args[0] === 'reset' ? Promise.reject(new Error('index is locked')) : target.raw(args));
                }
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const autoStash = createAutoStash(() => failingReset);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');

        await autoStash.push(failingReset, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain('Conflict markers could not be cleared');
        expect(warning).toContain('index is locked');
        expect(warning).toContain(sha);
        expect(() => autoStash.assertSafeToRestart()).toThrow(warning);
        expect(stashShas(checkout.work)).toEqual([sha]);
    });
});
