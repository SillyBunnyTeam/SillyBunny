import fs from 'node:fs';
import path from 'node:path';

const STASH_TOP = 'stash@{0}';
const REGULAR_FILE_MODES = new Set(['100644', '100755']);
const HASH_CHUNK_SIZE = 100;
const CONFLICT_DETAIL = 'git stash pop stopped with a conflict';

/**
 * Reads the commit a stash ref points to.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} ref
 * @returns {Promise<string>} Empty when the ref does not exist.
 */
async function readStashSha(git, ref) {
    const sha = await git.revparse(['-q', '--verify', ref]).catch(() => '');
    return String(sha ?? '').trim();
}

async function listPaths(git, args) {
    const output = await git.raw(args);
    return String(output ?? '').split('\0').filter(Boolean);
}

/**
 * Reads `git status`, including untracked files.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<Map<string, string>>} Each reported path with its two-letter status code.
 */
async function readStatus(git) {
    const tokens = await listPaths(git, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    const entries = new Map();
    for (let index = 0; index < tokens.length; index++) {
        const code = tokens[index].slice(0, 2);
        entries.set(tokens[index].slice(3), code);
        // A rename or copy entry is followed by the path it came from.
        if ((code[0] === 'R' || code[0] === 'C') && tokens[index + 1]) {
            entries.set(tokens[++index], code);
        }
    }
    return entries;
}

async function readDirtyPaths(git) {
    return new Set((await readStatus(git)).keys());
}

/**
 * Takes every tracked path that a failed `git stash pop` changed back to HEAD, and clears those paths in the index.
 * The stash entry still holds each of these changes.
 * @param {import('simple-git').SimpleGit} git
 * @param {Set<string>} dirtyBefore Paths that were already changed before the pop. Git refuses to overwrite them, so they are not the pop's.
 * @returns {Promise<{ touched: boolean, conflicted: boolean }>}
 */
async function rollBackTrackedPaths(git, dirtyBefore) {
    const unmerged = (await listPaths(git, ['diff', '--name-only', '--diff-filter=U', '-z'])).filter(file => !dirtyBefore.has(file));
    const changed = [
        ...await listPaths(git, ['diff', '--name-only', '-z', 'HEAD']),
        ...await listPaths(git, ['diff', '--cached', '--name-only', '-z']),
    ];
    const paths = [...new Set([...unmerged, ...changed])].filter(file => !dirtyBefore.has(file));
    if (!paths.length) {
        return { touched: false, conflicted: false };
    }

    // A path that HEAD lacks (the update deleted it) holds the stash's version without markers, so it is not restored.
    const inHead = [];
    for (const changedPath of paths) {
        if (await git.raw(['cat-file', '-e', `HEAD:${changedPath}`]).then(() => true, () => false)) {
            inHead.push(`:(literal)${changedPath}`);
        }
    }
    if (inHead.length) {
        await git.raw(['checkout', 'HEAD', '--', ...inHead]);
    }
    await git.raw(['reset', '-q', '--', ...paths.map(changedPath => `:(literal)${changedPath}`)]);

    const remaining = (await listPaths(git, ['diff', '--name-only', '--diff-filter=U', '-z'])).filter(file => !dirtyBefore.has(file));
    if (remaining.length) {
        throw new Error(`Conflicted files remain after the rollback: ${remaining.join(', ')}`);
    }
    return { touched: true, conflicted: unmerged.length > 0 };
}

function removeEmptyParents(root, file) {
    let directory = path.dirname(file);
    while (directory !== root && directory.startsWith(root + path.sep)) {
        try {
            fs.rmdirSync(directory);
        } catch {
            return;
        }
        directory = path.dirname(directory);
    }
}

/**
 * Lists the regular-file blobs that the entry holds for these paths: its worktree version, its index version (a staged
 * new file), and its untracked files.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha
 * @param {string[]} files
 * @returns {Promise<Map<string, Set<string>>>} Each path with the blob ids that count as the entry's copy.
 */
async function readEntryBlobs(git, sha, files) {
    const refs = [sha, `${sha}^2`];
    if (await readStashSha(git, `${sha}^3`)) {
        refs.push(`${sha}^3`);
    }

    const blobs = new Map();
    for (const ref of refs) {
        for (let start = 0; start < files.length; start += HASH_CHUNK_SIZE) {
            for (const token of await listPaths(git, ['ls-tree', '-z', '--full-name', ref, '--', ...files.slice(start, start + HASH_CHUNK_SIZE)])) {
                const tab = token.indexOf('\t');
                const [mode, , oid] = token.slice(0, tab).split(' ');
                const file = token.slice(tab + 1);
                if (REGULAR_FILE_MODES.has(mode)) {
                    blobs.set(file, (blobs.get(file) ?? new Set()).add(oid));
                }
            }
        }
    }
    return blobs;
}

/**
 * Removes the files that a failed pop left in the tree as untracked files, when each is byte-identical to the entry's
 * own copy of that path. That covers the files the pop restored from the entry's untracked tree, a file that the update
 * deleted and the entry changed, and a file that the entry holds as a staged new file. The entry keeps all of them.
 * A file that differs, is not a regular file, or existed before the pop stays.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha
 * @param {Set<string>} dirtyBefore
 * @returns {Promise<number>} The number of files removed.
 */
async function removeRestoredFiles(git, sha, dirtyBefore) {
    const untracked = [...await readStatus(git)]
        .filter(([file, code]) => code === '??' && !dirtyBefore.has(file))
        .map(([file]) => file);
    if (!untracked.length) {
        return 0;
    }

    const root = path.resolve(String(await git.revparse(['--show-toplevel'])).trim());
    const entryBlobs = await readEntryBlobs(git, sha, untracked);
    // lstat keeps a symlink out of the list: hash-object would hash its target, not the link.
    const files = untracked
        .filter(file => entryBlobs.has(file))
        .map(file => ({ file, absolute: path.join(root, ...file.split('/')) }))
        .filter(({ absolute }) => fs.lstatSync(absolute, { throwIfNoEntry: false })?.isFile());

    let removed = 0;
    for (let start = 0; start < files.length; start += HASH_CHUNK_SIZE) {
        const chunk = files.slice(start, start + HASH_CHUNK_SIZE);
        const hashes = String(await git.raw(['hash-object', '--', ...chunk.map(({ absolute }) => absolute)])).split('\n');
        for (const [index, { file, absolute }] of chunk.entries()) {
            if (entryBlobs.get(file)?.has(hashes[index]?.trim())) {
                fs.rmSync(absolute);
                removeEmptyParents(root, absolute);
                removed++;
            }
        }
    }
    return removed;
}

/**
 * Applies the entry this operation created, and nothing else.
 * When the pop fails, the entry stays and every change the pop wrote is taken out of the tree again, so a later
 * `git stash apply` of the entry behaves as on the clean, updated checkout.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha The stash commit to restore.
 * @param {string} reason Names the step, for the log and the warning.
 * @returns {Promise<{ warning: string | null, conflictsRemain: boolean }>}
 */
async function restoreEntry(git, sha, reason) {
    /**
     * @param {string} detail
     * @param {{ conflictsRemain?: boolean, conflicted?: boolean, remaining?: string[] }} [options]
     */
    const fail = (detail, { conflictsRemain = false, conflicted = false, remaining = [] } = {}) => {
        let warning = `Auto-stashed changes could not be restored ${reason}: ${detail.replace(/[.\s]+$/, '')}. Your changes remain in git stash as ${sha}.`;
        if (conflicted) {
            warning += ' Applying it conflicts with the new version.';
        }
        if (remaining.length) {
            warning += ` These files remain in the tree: ${remaining.join(', ')}.`;
        }
        console.warn(warning);
        return { warning, conflictsRemain };
    };

    try {
        if (await readStashSha(git, STASH_TOP) !== sha) {
            return fail('the newest git stash entry is not the one this operation created');
        }

        const dirtyBefore = await readDirtyPaths(git);
        // simple-git resolves when git exits 1 on a conflict, so a dropped entry is the only proof of a clean restore.
        const popError = await git.stash(['pop', STASH_TOP]).then(() => null, error => error);
        if (await readStashSha(git, STASH_TOP) !== sha) {
            console.info(`Auto-stashed changes restored ${reason}.`);
            return { warning: null, conflictsRemain: false };
        }

        let rollback;
        try {
            rollback = await rollBackTrackedPaths(git, dirtyBefore);
        } catch (rollbackError) {
            return fail(`${popError?.message ?? CONFLICT_DETAIL}. Conflict markers could not be cleared: ${rollbackError.message}`, { conflictsRemain: true });
        }

        let removed = 0;
        try {
            removed = await removeRestoredFiles(git, sha, dirtyBefore);
        } catch (removeError) {
            console.warn(`Restored files could not be removed after the failed stash pop: ${removeError.message}`);
        }

        let remaining = [];
        if (rollback.touched || removed) {
            remaining = [...await readDirtyPaths(git).catch(() => new Set())].filter(file => !dirtyBefore.has(file));
        }
        // git prints its whole conflict report as the error text, which is too long for a warning.
        return fail(rollback.conflicted ? CONFLICT_DETAIL : (popError?.message ?? CONFLICT_DETAIL), { conflicted: rollback.conflicted, remaining });
    } catch (error) {
        return fail(error.message);
    }
}

/**
 * Tracks the one stash entry that a request created, and restores exactly that entry.
 * @param {() => import('simple-git').SimpleGit | null} getGit
 */
export function createAutoStash(getGit) {
    let stashSha = '';
    let awaitsRestore = false;
    let warning = null;
    let conflictsRemain = false;

    return {
        /**
         * Stashes the working tree, including untracked files.
         * Git exits 0 when it saved nothing, so the stash counts only when the top entry changed.
         * @param {import('simple-git').SimpleGit} git
         * @param {string} message
         * @returns {Promise<boolean>} Whether an entry was saved.
         */
        async push(git, message) {
            const before = await readStashSha(git, 'refs/stash');
            await git.stash(['push', '-u', '-m', message]);
            const after = await readStashSha(git, 'refs/stash');
            if (!after || after === before) {
                return false;
            }
            stashSha = after;
            awaitsRestore = true;
            return true;
        },
        wasStashed() {
            return Boolean(stashSha);
        },
        getWarning() {
            return warning;
        },
        /** Throws when a failed restore left conflict markers that could not be cleared, so no caller restarts into them. */
        assertSafeToRestart() {
            if (conflictsRemain) {
                throw new Error(warning);
            }
        },
        // A second restore would apply the entry below this operation's own, which is an older stash of the user.
        async popOnce(reason) {
            const git = getGit();
            if (!git || !awaitsRestore) {
                return null;
            }
            awaitsRestore = false;
            ({ warning, conflictsRemain } = await restoreEntry(git, stashSha, reason));
            return warning;
        },
    };
}
