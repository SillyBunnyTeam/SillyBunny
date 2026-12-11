import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';

import { createAutoStash } from '../src/server-admin-auto-stash.js';
import { canCreateFileSymlinks } from './util/platform-capabilities.js';

// Each test starts dozens of git processes, and process start-up on the Windows runner is many times slower than on Linux.
jest.setTimeout(60_000);

// These tests run real git against throwaway repositories: the failure modes sit in what git leaves on disk.
const ISOLATED_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_PARAMETERS']) {
    delete ISOLATED_ENV[key];
}
const IDENTITY = ['user.name=Test', 'user.email=test@example.invalid', 'commit.gpgsign=false'];

const tempDirectories = [];

// simple-git refuses an explicit environment that carries guarded names such as EDITOR, so only the plain ones are passed.
function pickEnv(...names) {
    return Object.fromEntries(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
}

/**
 * A simple-git that ignores the developer's git configuration (diff.renames, core.autocrlf, hooks, signing). simple-git 4
 * removes GIT_CONFIG_GLOBAL from the environment, so a home folder without a .gitconfig does that job, and the system
 * file is switched off with GIT_CONFIG_NOSYSTEM.
 */
function createIsolatedGit(work) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-auto-stash-home-'));
    tempDirectories.push(home);
    return simpleGit({ baseDir: work, config: IDENTITY, allowEnvironment: ['GIT_CONFIG_NOSYSTEM'] })
        .env({ ...pickEnv('PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG'), HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1' });
}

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
    runGit(other, 'commit', '--allow-empty', '-m', 'upstream');
    runGit(other, 'push', 'origin', 'main');
    runGit(work, 'fetch');

    return { work, git: createIsolatedGit(work) };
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

    test('applies its own entry by SHA when other entries sit on top, and removes exactly that entry', async () => {
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        expect(await autoStash.push(checkout.git, 'SillyBunny auto-stash before update')).toBe(true);
        const [ownSha] = stashShas(checkout.work);

        write(checkout.work, 'b.txt', 'line1\nsomeone else\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'second tab');
        const [otherSha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        expect(await autoStash.popOnce('after update')).toBeNull();

        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
        expect(read(checkout.work, 'b.txt')).toBe('line1\nline2\n');
        expect(stashShas(checkout.work)).toEqual([otherSha]);
        expect(stashShas(checkout.work)).not.toContain(ownSha);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
    });

    test('reports an entry that is gone from the list and leaves the other entries alone', async () => {
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [ownSha] = stashShas(checkout.work);
        write(checkout.work, 'b.txt', 'line1\nsomeone else\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'user stash');
        const [otherSha] = stashShas(checkout.work);
        // Another process drops this request's entry between the push and the restore. The commit stays reachable here.
        runGit(checkout.work, 'stash', 'drop', 'stash@{1}');

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(`stash entry ${ownSha} was not removed: it was not found in git stash`);
        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
        expect(stashShas(checkout.work)).toEqual([otherSha]);
    });

    test('does not restore the same entry twice', async () => {
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        write(checkout.work, 'b.txt', 'line1\nsomeone else\n');
        runGit(checkout.work, 'stash', 'push', '-m', 'user stash');
        const [otherSha] = stashShas(checkout.work);

        await autoStash.popOnce('after update');
        write(checkout.work, 'a.txt', 'base\nedited again\n');
        await autoStash.popOnce('after update failure');

        expect(read(checkout.work, 'a.txt')).toBe('base\nedited again\n');
        expect(stashShas(checkout.work)).toEqual([otherSha]);
    });

    test('counts an entry that git wrote before its push failed, restores it, and still throws', async () => {
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        write(checkout.work, 'notes/u.txt', 'untracked\n');
        const git = new Proxy(checkout.git, {
            get(target, property) {
                if (property === 'stash') {
                    return async args => {
                        const result = await target.stash(args);
                        if (args[0] === 'push') {
                            throw new Error('cannot remove a locked file');
                        }
                        return result;
                    };
                }
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const stash = createAutoStash(() => git);

        await expect(stash.push(git, 'SillyBunny auto-stash before update')).rejects.toThrow('cannot remove a locked file');

        expect(stash.wasStashed()).toBe(true);
        expect(stashShas(checkout.work)).toHaveLength(1);
        expect(await stash.popOnce('after the stash failed')).toBeNull();
        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
        expect(read(checkout.work, 'notes/u.txt')).toBe('untracked\n');
        expect(stashShas(checkout.work)).toEqual([]);
    });

    test('does not count a push that failed before it wrote an entry', async () => {
        const git = new Proxy(checkout.git, {
            get(target, property) {
                if (property === 'stash') {
                    return async () => {
                        throw new Error('index is locked');
                    };
                }
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const stash = createAutoStash(() => git);

        await expect(stash.push(git, 'SillyBunny auto-stash before update')).rejects.toThrow('index is locked');

        expect(stash.wasStashed()).toBe(false);
        expect(await stash.popOnce('after the stash failed')).toBeNull();
    });
});

describe('createAutoStash when the restore conflicts', () => {
    function expectCleanTree(work) {
        expect(runGit(work, 'status', '--porcelain=v1', '--untracked-files=all')).toBe('');
        expect(runGit(work, 'ls-files', '--unmerged')).toBe('');
        const withMarkers = runGit(work, 'ls-files', '-z').split('\0').filter(Boolean)
            .filter(file => fs.existsSync(path.join(work, file)) && /^(<{7}|>{7}) /m.test(read(work, file)));
        expect(withMarkers).toEqual([]);
    }

    function runFailingGit(work, args) {
        try {
            runGit(work, ...args);
        } catch (error) {
            return `${error.stdout}${error.stderr}`;
        }
        throw new Error(`git ${args.join(' ')} was expected to fail`);
    }

    /** A git whose `stash apply` is followed by a change of the tree, as a user's edit during the update would be. */
    function afterPop(git, change) {
        return new Proxy(git, {
            get(target, property) {
                if (property === 'stash') {
                    return async args => {
                        const result = await target.stash(args);
                        if (args[0] === 'apply') {
                            change();
                        }
                        return result;
                    };
                }
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
    }

    /** A git that runs `hook` right after the named raw command, or right before the named stash command. */
    function withHook(git, { afterRaw, beforeStash }) {
        return new Proxy(git, {
            get(target, property) {
                if (property === 'raw' && afterRaw) {
                    return async args => {
                        const result = await target.raw(args);
                        if (args[0] === afterRaw.command) {
                            afterRaw.run();
                        }
                        return result;
                    };
                }
                if (property === 'stash' && beforeStash) {
                    return args => {
                        if (args[0] === beforeStash.command) {
                            beforeStash.run();
                        }
                        return target.stash(args);
                    };
                }
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
    }

    test('takes the whole failed pop out of the tree and leaves the entry whole', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n', 'src/boot.js': 'export const boot = 2;\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'src/boot.js', 'export const boot = 3;\n');
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        write(checkout.work, 'notes/u.txt', 'untracked\n');
        write(checkout.work, 'top.txt', 'top level untracked\n');

        expect(await autoStash.push(checkout.git, 'SillyBunny auto-stash before update')).toBe(true);
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toBe(`Auto-stashed changes could not be restored after update: git stash apply stopped with a conflict. Your changes remain in git stash as ${sha}. Applying it conflicts with the new version.`);
        expect(autoStash.getWarning()).toBe(warning);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();

        // The entry still holds every change, tracked and untracked.
        expect(stashShas(checkout.work)).toEqual([sha]);
        expect(runGit(checkout.work, 'show', `${sha}:b.txt`)).toBe('line1\nLOCAL\n');
        expect(runGit(checkout.work, 'show', `${sha}:src/boot.js`)).toBe('export const boot = 3;\n');
        expect(runGit(checkout.work, 'show', `${sha}:a.txt`)).toBe('base\nlocal edit\n');
        expect(runGit(checkout.work, 'show', `${sha}^3:notes/u.txt`)).toBe('untracked\n');

        // The tree is the updated checkout: no markers, no index entries, no restored untracked files, no empty folder.
        expectCleanTree(checkout.work);
        expect(read(checkout.work, 'b.txt')).toBe('line1\nREMOTE\n');
        expect(read(checkout.work, 'src/boot.js')).toBe('export const boot = 2;\n');
        expect(read(checkout.work, 'a.txt')).toBe('base\n');
        expect(fs.existsSync(path.join(checkout.work, 'notes'))).toBe(false);
        expect(fs.existsSync(path.join(checkout.work, 'top.txt'))).toBe(false);

        // The user can apply the entry by hand and gets the same conflict the route saw.
        const applyOutput = runFailingGit(checkout.work, ['stash', 'apply', sha]);
        expect(applyOutput).toContain('CONFLICT (content): Merge conflict in b.txt');
        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
        expect(read(checkout.work, 'notes/u.txt')).toBe('untracked\n');
        expect(read(checkout.work, 'top.txt')).toBe('top level untracked\n');
        expect(stashShas(checkout.work)).toEqual([sha]);
    });

    test('keeps a change that the user made after the stash, and a restored file that was edited since', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'notes/u.txt', 'untracked\n');
        const git = afterPop(checkout.git, () => {
            write(checkout.work, 'notes/u.txt', 'untracked and edited\n');
            write(checkout.work, 'notes/extra.txt', 'created meanwhile\n');
        });
        const autoStash = createAutoStash(() => git);
        await autoStash.push(git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);
        write(checkout.work, 'a.txt', 'base\nedited after the stash\n');
        write(checkout.work, 'later.txt', 'created after the stash\n');
        runGit(checkout.work, 'add', 'a.txt');

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(sha);
        expect(warning).toContain('These files remain in the tree: notes/extra.txt, notes/u.txt.');
        expect(warning).not.toMatch(/\ba\.txt\b/);
        expect(read(checkout.work, 'a.txt')).toBe('base\nedited after the stash\n');
        expect(read(checkout.work, 'later.txt')).toBe('created after the stash\n');
        expect(read(checkout.work, 'notes/u.txt')).toBe('untracked and edited\n');
        expect(read(checkout.work, 'notes/extra.txt')).toBe('created meanwhile\n');
        expect(read(checkout.work, 'b.txt')).toBe('line1\nREMOTE\n');
        expect(runGit(checkout.work, 'ls-files', '--unmerged')).toBe('');
        expect(stashShas(checkout.work)).toEqual([sha]);
    });

    test('leaves the tree alone when the pop stops before it writes anything', async () => {
        const checkout = createCheckout({ 'c.txt': 'upstream\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        write(checkout.work, 'notes/u.txt', 'untracked\n');
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);
        write(checkout.work, 'a.txt', 'base\nedited after the stash\n');
        write(checkout.work, 'notes/u.txt', 'a different file\n');

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(`Your changes remain in git stash as ${sha}.`);
        expect(warning).not.toContain('Applying it conflicts');
        expect(read(checkout.work, 'a.txt')).toBe('base\nedited after the stash\n');
        expect(read(checkout.work, 'notes/u.txt')).toBe('a different file\n');
        expect(stashShas(checkout.work)).toEqual([sha]);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
    });

    test('removes a file that the update deleted and the user changed, and apply then reports the modify/delete conflict', async () => {
        const checkout = createCheckout({ 'b.txt': null });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');

        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(`Your changes remain in git stash as ${sha}.`);
        expect(warning).not.toContain('remain in the tree');
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
        expect(stashShas(checkout.work)).toEqual([sha]);
        expect(runGit(checkout.work, 'show', `${sha}:b.txt`)).toBe('line1\nLOCAL\n');
        expectCleanTree(checkout.work);
        expect(fs.existsSync(path.join(checkout.work, 'b.txt'))).toBe(false);
        expect(read(checkout.work, 'a.txt')).toBe('base\n');

        expect(runFailingGit(checkout.work, ['stash', 'apply', sha])).toContain('CONFLICT (modify/delete): b.txt');
        expect(read(checkout.work, 'b.txt')).toBe('line1\nLOCAL\n');
        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
    });

    test('removes a new file that the entry holds in its index, and apply then restores it', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'new/n.txt', 'new and staged\n');
        runGit(checkout.work, 'add', 'new/n.txt');

        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).not.toContain('remain in the tree');
        expect(stashShas(checkout.work)).toEqual([sha]);
        expectCleanTree(checkout.work);
        expect(fs.existsSync(path.join(checkout.work, 'new'))).toBe(false);

        expect(runFailingGit(checkout.work, ['stash', 'apply', sha])).toContain('CONFLICT (content): Merge conflict in b.txt');
        expect(read(checkout.work, 'new/n.txt')).toBe('new and staged\n');
    });

    test('keeps a file of the entry that was edited after the apply, and lists it', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'n.txt', 'new and staged\n');
        runGit(checkout.work, 'add', 'n.txt');
        const git = afterPop(checkout.git, () => write(checkout.work, 'n.txt', 'new and edited\n'));
        const autoStash = createAutoStash(() => git);
        await autoStash.push(git, 'SillyBunny auto-stash before update');
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain('These files remain in the tree: n.txt.');
        expect(read(checkout.work, 'n.txt')).toBe('new and edited\n');
    });

    test('restores a file that git mv moved, when the entry also conflicts with the update', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        runGit(checkout.work, 'mv', 'src/boot.js', 'src/start.js');

        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(`Your changes remain in git stash as ${sha}.`);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
        expectCleanTree(checkout.work);
        expect(read(checkout.work, 'src/boot.js')).toBe('export const boot = 1;\n');
        expect(fs.existsSync(path.join(checkout.work, 'src/start.js'))).toBe(false);
        expect(runFailingGit(checkout.work, ['stash', 'apply', sha])).toContain('CONFLICT (content): Merge conflict in b.txt');
        expect(fs.existsSync(path.join(checkout.work, 'src/start.js'))).toBe(true);
    });

    test('removes the merged file with markers that a rename/rename conflict leaves at a path HEAD lacks', async () => {
        const checkout = createCheckout({});
        const long = ['one', 'two', 'three', 'four', 'five', 'six'].join('\n');
        runGit(checkout.work, 'pull', '--ff-only', 'origin', 'main');
        write(checkout.work, 'x.txt', `${long}\n`);
        runGit(checkout.work, 'add', 'x.txt');
        runGit(checkout.work, 'commit', '-m', 'add x');
        runGit(checkout.work, 'push', 'origin', 'main');
        const other = path.join(path.dirname(checkout.work), 'other');
        runGit(other, 'pull', 'origin', 'main');
        runGit(other, 'mv', 'x.txt', 'y.txt');
        write(other, 'y.txt', `${long}\nUP\n`);
        runGit(other, 'add', '-A');
        runGit(other, 'commit', '-m', 'move x to y');
        runGit(other, 'push', 'origin', 'main');
        runGit(checkout.work, 'fetch');
        runGit(checkout.work, 'mv', 'x.txt', 'z.txt');
        write(checkout.work, 'z.txt', `${long}\nLOCAL\n`);
        runGit(checkout.work, 'add', '-A');

        const autoStash = createAutoStash(() => checkout.git);
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(`Your changes remain in git stash as ${sha}.`);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
        expectCleanTree(checkout.work);
        expect(fs.existsSync(path.join(checkout.work, 'z.txt'))).toBe(false);
        expect(fs.existsSync(path.join(checkout.work, 'x.txt'))).toBe(false);
        expect(read(checkout.work, 'y.txt')).toBe(`${long}\nUP\n`);
        expect(runFailingGit(checkout.work, ['stash', 'apply', sha])).toContain('CONFLICT (rename/rename)');
    });

    test('handles paths with spaces, a newline and non-ASCII characters', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        // A Windows file name cannot hold a newline.
        const names = ['with space.txt', ...(process.platform === 'win32' ? [] : ['new\nline.txt']), 'café/日本語.txt'];
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        for (const name of names) {
            write(checkout.work, name, `content of ${JSON.stringify(name)}\n`);
        }
        const autoStash = createAutoStash(() => checkout.git);
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).not.toContain('remain in the tree');
        expectCleanTree(checkout.work);
        for (const name of names) {
            expect(fs.existsSync(path.join(checkout.work, name))).toBe(false);
        }
        expect(fs.existsSync(path.join(checkout.work, 'café'))).toBe(false);
        expect(runFailingGit(checkout.work, ['stash', 'apply', sha])).toContain('CONFLICT (content): Merge conflict in b.txt');
        for (const name of names) {
            expect(read(checkout.work, name)).toBe(`content of ${JSON.stringify(name)}\n`);
        }
    });

    test('removes an ignored file that the update made ignored, when it equals the entry', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n', '.gitignore': 'secret/\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'secret/key.txt', 'ignored after the update\n');
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain(`Your changes remain in git stash as ${sha}.`);
        expect(runGit(checkout.work, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored')).toBe('');
        expect(runFailingGit(checkout.work, ['stash', 'apply', sha])).toContain('CONFLICT (content): Merge conflict in b.txt');
        expect(read(checkout.work, 'secret/key.txt')).toBe('ignored after the update\n');
    });

    test('keeps an ignored file that was edited after the apply, and lists it', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n', '.gitignore': 'secret/\n' });
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        write(checkout.work, 'secret/edited.txt', 'before\n');
        write(checkout.work, 'secret/key.txt', 'same\n');
        const git = afterPop(checkout.git, () => write(checkout.work, 'secret/edited.txt', 'after\n'));
        const autoStash = createAutoStash(() => git);
        await autoStash.push(git, 'SillyBunny auto-stash before update');
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain('These files remain in the tree: secret/edited.txt.');
        expect(read(checkout.work, 'secret/edited.txt')).toBe('after\n');
        expect(fs.existsSync(path.join(checkout.work, 'secret/key.txt'))).toBe(false);
    });

    test('leaves a symlink of the entry in place and lists it', async () => {
        if (!canCreateFileSymlinks()) {
            return;
        }
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        const autoStash = createAutoStash(() => checkout.git);
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        fs.symlinkSync('a.txt', path.join(checkout.work, 'link.txt'));
        await autoStash.push(checkout.git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain('These files remain in the tree: link.txt.');
        // Git for Windows writes a link as a plain file that holds its target when core.symlinks is off.
        const linkPath = path.join(checkout.work, 'link.txt');
        const linkTarget = fs.lstatSync(linkPath).isSymbolicLink() ? fs.readlinkSync(linkPath) : fs.readFileSync(linkPath, 'utf8');
        expect(linkTarget).toBe('a.txt');
        expect(stashShas(checkout.work)).toEqual([sha]);
        expect(() => autoStash.assertSafeToRestart()).not.toThrow();
    });

    test('lists at most ten remaining files and counts the others', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        for (let index = 0; index < 230; index++) {
            write(checkout.work, `many/f${String(index).padStart(3, '0')}.txt`, `file ${index}\n`);
        }
        const git = afterPop(checkout.git, () => {
            for (let index = 0; index < 230; index += 10) {
                write(checkout.work, `many/f${String(index).padStart(3, '0')}.txt`, 'edited\n');
            }
        });
        const autoStash = createAutoStash(() => git);
        await autoStash.push(git, 'SillyBunny auto-stash before update');
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        // 23 files differ from the entry and stay; the 207 others are removed in chunks of 100.
        expect(warning).toContain('These files remain in the tree: many/f000.txt, many/f010.txt, many/f020.txt, many/f030.txt, many/f040.txt, many/f050.txt, many/f060.txt, many/f070.txt, many/f080.txt, many/f090.txt, and 13 more.');
        expect(fs.readdirSync(path.join(checkout.work, 'many'))).toHaveLength(23);
    });

    test('puts back an entry that another process pushed between the check and the drop, with its own message', async () => {
        const checkout = createCheckout({ 'c.txt': 'upstream\n' });
        write(checkout.work, 'a.txt', 'base\nlocal edit\n');
        const git = withHook(checkout.git, {
            beforeStash: {
                command: 'drop',
                run: () => {
                    write(checkout.work, 'b.txt', 'line1\nother process\n');
                    runGit(checkout.work, 'stash', 'push', '-m', 'second tab', '--', 'b.txt');
                },
            },
        });
        const autoStash = createAutoStash(() => git);
        await autoStash.push(git, 'SillyBunny auto-stash before update');
        const [ownSha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        // The drop hit the other process's entry, which is now stored again; this entry stays, and the tree holds its changes.
        expect(warning).toContain(`stash entry ${ownSha} was not removed: git stash changed while it was being removed, so it was left in place`);
        expect(autoStash.wasRestored()).toBe(true);
        expect(read(checkout.work, 'a.txt')).toBe('base\nlocal edit\n');
        expect(stashShas(checkout.work)).toHaveLength(2);
        expect(stashShas(checkout.work)).toContain(ownSha);
        expect(runGit(checkout.work, 'stash', 'list', '--format=%gs')).toContain('second tab');
    });

    test('blocks the restart when a tracked file still differs from HEAD after the rollback', async () => {
        const checkout = createCheckout({ 'b.txt': 'line1\nREMOTE\n' });
        write(checkout.work, 'b.txt', 'line1\nLOCAL\n');
        const git = withHook(checkout.git, {
            afterRaw: {
                command: 'reset',
                run: () => write(checkout.work, 'src/boot.js', 'export const boot = 99;\n'),
            },
        });
        const autoStash = createAutoStash(() => git);
        await autoStash.push(git, 'SillyBunny auto-stash before update');
        const [sha] = stashShas(checkout.work);
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain('Tracked files still differ from HEAD after the rollback: src/boot.js');
        expect(warning).toContain(sha);
        expect(() => autoStash.assertSafeToRestart()).toThrow('Tracked files still differ from HEAD');
        expect(autoStash.wasRestored()).toBe(false);
    });

    test('blocks the restart when a conflicted path that HEAD lacks is not a regular file', async () => {
        const checkout = createCheckout({});
        const long = ['one', 'two', 'three', 'four', 'five', 'six'].join('\n');
        runGit(checkout.work, 'pull', '--ff-only', 'origin', 'main');
        write(checkout.work, 'x.txt', `${long}\n`);
        runGit(checkout.work, 'add', 'x.txt');
        runGit(checkout.work, 'commit', '-m', 'add x');
        runGit(checkout.work, 'push', 'origin', 'main');
        const other = path.join(path.dirname(checkout.work), 'other');
        runGit(other, 'pull', 'origin', 'main');
        runGit(other, 'mv', 'x.txt', 'y.txt');
        write(other, 'y.txt', `${long}\nUP\n`);
        runGit(other, 'add', '-A');
        runGit(other, 'commit', '-m', 'move x to y');
        runGit(other, 'push', 'origin', 'main');
        runGit(checkout.work, 'fetch');
        runGit(checkout.work, 'mv', 'x.txt', 'z.txt');
        write(checkout.work, 'z.txt', `${long}\nLOCAL\n`);
        runGit(checkout.work, 'add', '-A');
        // A folder takes the place of the merged file z.txt as soon as the apply has written it.
        const replacing = new Proxy(checkout.git, {
            get(target, property) {
                if (property === 'stash') {
                    return async args => {
                        const result = await target.stash(args);
                        if (args[0] === 'apply') {
                            fs.rmSync(path.join(checkout.work, 'z.txt'));
                            fs.mkdirSync(path.join(checkout.work, 'z.txt'));
                        }
                        return result;
                    };
                }
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const autoStash = createAutoStash(() => replacing);
        await autoStash.push(replacing, 'SillyBunny auto-stash before update');
        mergeUpstream(checkout.work);

        const warning = await autoStash.popOnce('after update');

        expect(warning).toContain('z.txt is not a regular file and cannot be removed safely');
        expect(() => autoStash.assertSafeToRestart()).toThrow('z.txt is not a regular file');
        expect(fs.statSync(path.join(checkout.work, 'z.txt')).isDirectory()).toBe(true);
    });

    test('refuses a restart when the failed pop could not be taken out of the tree', async () => {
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
