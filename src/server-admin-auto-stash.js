import fs from 'node:fs';
import path from 'node:path';

const REGULAR_FILE_MODES = new Set(['100644', '100755']);
const HASH_CHUNK_SIZE = 100;
const CONFLICT_DETAIL = 'git stash apply stopped with a conflict';
const MAX_LISTED_FILES = 10;

/**
 * Reads the commit a ref points to.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} ref
 * @returns {Promise<string>} Empty when the ref does not exist.
 */
async function readCommitSha(git, ref) {
    const sha = await git.revparse(['-q', '--verify', ref]).catch(() => '');
    return String(sha ?? '').trim();
}

async function listPaths(git, args) {
    const output = await git.raw(args);
    return String(output ?? '').split('\0').filter(Boolean);
}

/** Splits a list so that no git command line gets too long, which matters most on Windows. */
function toChunks(items) {
    const chunks = [];
    for (let start = 0; start < items.length; start += HASH_CHUNK_SIZE) {
        chunks.push(items.slice(start, start + HASH_CHUNK_SIZE));
    }
    return chunks;
}

const toLiteralPathspec = file => `:(literal)${file}`;

/**
 * Reads `git status`, including untracked files. Renames are off, so a moved file shows as a deletion and an addition.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<Map<string, string>>} Each reported path with its two-letter status code.
 */
async function readStatus(git) {
    const tokens = await listPaths(git, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
    return new Map(tokens.map(token => [token.slice(3), token.slice(0, 2)]));
}

async function readDirtyPaths(git) {
    return new Set((await readStatus(git)).keys());
}

/**
 * Lists the paths that HEAD has, out of the given ones.
 * @param {import('simple-git').SimpleGit} git
 * @param {string[]} files
 * @returns {Promise<Set<string>>}
 */
async function findPathsInHead(git, files) {
    const found = new Set();
    for (const chunk of toChunks(files)) {
        for (const file of await listPaths(git, ['ls-tree', '-z', '--name-only', '--full-name', 'HEAD', '--', ...chunk])) {
            found.add(file);
        }
    }
    return found;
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
 * Takes every tracked path that a failed `git stash apply` changed back to HEAD, and clears those paths in the index.
 * The stash entry still holds each of these changes.
 * Throws when a tracked path still differs from HEAD afterwards, so that nothing restarts into half a rollback.
 * @param {import('simple-git').SimpleGit} git
 * @param {Set<string>} dirtyBefore Paths that were already changed before the apply. Git refuses to overwrite them, so they are not the apply's.
 * @param {() => Promise<string>} getRoot
 * @returns {Promise<{ touched: boolean, conflicted: boolean }>}
 */
async function rollBackTrackedPaths(git, dirtyBefore, getRoot) {
    const listUnmerged = async () => (await listPaths(git, ['diff', '--name-only', '--no-renames', '--diff-filter=U', '-z']))
        .filter(file => !dirtyBefore.has(file));
    const listChanged = async () => [
        ...await listPaths(git, ['diff', '--name-only', '--no-renames', '-z', 'HEAD']),
        ...await listPaths(git, ['diff', '--cached', '--name-only', '--no-renames', '-z']),
    ].filter(file => !dirtyBefore.has(file));

    const unmerged = await listUnmerged();
    const paths = [...new Set([...unmerged, ...await listChanged()])];
    if (!paths.length) {
        return { touched: false, conflicted: false };
    }

    const inHead = await findPathsInHead(git, paths);
    for (const chunk of toChunks(paths.filter(file => inHead.has(file)))) {
        await git.raw(['checkout', 'HEAD', '--', ...chunk.map(toLiteralPathspec)]);
    }
    for (const chunk of toChunks(paths)) {
        await git.raw(['reset', '-q', '--', ...chunk.map(toLiteralPathspec)]);
    }

    // A conflicted path that HEAD lacks (both sides added it, or moved a file to it) holds merged text with markers.
    // The reset leaves it as an untracked file, and the entry rebuilds it on the next apply.
    for (const file of unmerged.filter(conflictedPath => !inHead.has(conflictedPath))) {
        const absolute = path.join(await getRoot(), ...file.split('/'));
        const stat = fs.lstatSync(absolute, { throwIfNoEntry: false });
        if (!stat) {
            continue;
        }
        if (!stat.isFile()) {
            throw new Error(`${file} is not a regular file and cannot be removed safely`);
        }
        fs.rmSync(absolute);
        removeEmptyParents(await getRoot(), absolute);
    }

    const leftover = [...new Set([...await listUnmerged(), ...await listChanged()])];
    if (leftover.length) {
        throw new Error(`Tracked files still differ from HEAD after the rollback: ${leftover.join(', ')}`);
    }
    return { touched: true, conflicted: unmerged.length > 0 };
}

/**
 * Lists the regular files that the entry holds and that a failed apply can leave in the tree as untracked files:
 * the entry's untracked tree, and the paths that its worktree or index version adds to HEAD (a file the update deleted
 * and the entry changed, or a staged new file). The list comes from the entry, so ignored files are included.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha
 * @returns {Promise<Map<string, Set<string>>>} Each path with the blob ids that count as the entry's copy.
 */
async function readEntryFiles(git, sha) {
    const blobs = new Map();
    const add = (file, mode, oid) => {
        if (REGULAR_FILE_MODES.has(mode)) {
            blobs.set(file, (blobs.get(file) ?? new Set()).add(oid));
        }
    };

    if (await readCommitSha(git, `${sha}^3`)) {
        for (const token of await listPaths(git, ['ls-tree', '-r', '-z', '--full-name', `${sha}^3`])) {
            const tab = token.indexOf('\t');
            const [mode, , oid] = token.slice(0, tab).split(' ');
            add(token.slice(tab + 1), mode, oid);
        }
    }
    for (const ref of [sha, `${sha}^2`]) {
        // With -z a raw entry is ":old new oldid newid status", a NUL, and the path.
        const tokens = await listPaths(git, ['diff-tree', '-r', '-z', '--no-renames', '--no-abbrev', '--diff-filter=A', 'HEAD', ref]);
        for (let index = 0; index + 1 < tokens.length; index += 2) {
            const [, mode, , oid] = tokens[index].split(' ');
            add(tokens[index + 1], mode, oid);
        }
    }
    return blobs;
}

/**
 * Removes the files that a failed apply left in the tree, when each is byte-identical to the entry's own copy.
 * The entry keeps all of them. A file that differs, is not a regular file, is tracked, or existed before the apply stays.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha
 * @param {Set<string>} dirtyBefore Does not list ignored files, so an ignored file that was there already and equals the entry's copy goes too. That loses nothing.
 * @param {() => Promise<string>} getRoot
 * @returns {Promise<{ removed: number, kept: string[] }>} The files that stay in the tree although the entry holds them.
 */
async function removeRestoredFiles(git, sha, dirtyBefore, getRoot) {
    const entryFiles = await readEntryFiles(git, sha);
    const root = entryFiles.size ? await getRoot() : '';
    const present = [...entryFiles.keys()]
        .filter(file => !dirtyBefore.has(file))
        .map(file => ({ file, absolute: path.join(root, ...file.split('/')) }))
        .filter(({ absolute }) => fs.lstatSync(absolute, { throwIfNoEntry: false }));
    if (!present.length) {
        return { removed: 0, kept: [] };
    }

    const tracked = new Set();
    for (const chunk of toChunks(present.map(({ file }) => file))) {
        for (const file of await listPaths(git, ['ls-files', '-z', '--full-name', '--', ...chunk.map(toLiteralPathspec)])) {
            tracked.add(file);
        }
    }
    const untracked = present.filter(({ file }) => !tracked.has(file));

    // lstat keeps a symlink out of the hashed list: hash-object would hash its target, not the link.
    const regular = untracked.filter(({ absolute }) => fs.lstatSync(absolute).isFile());
    const kept = new Set(untracked.map(({ file }) => file));
    let removed = 0;
    for (const chunk of toChunks(regular)) {
        const hashes = String(await git.raw(['hash-object', '--', ...chunk.map(({ absolute }) => absolute)])).split('\n');
        for (const [index, { file, absolute }] of chunk.entries()) {
            if (entryFiles.get(file)?.has(hashes[index]?.trim())) {
                fs.rmSync(absolute);
                removeEmptyParents(root, absolute);
                kept.delete(file);
                removed++;
            }
        }
    }
    return { removed, kept: [...kept] };
}

/**
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<{ sha: string, subject: string }[]>} The stash list, newest first.
 */
async function listStashEntries(git) {
    return String(await git.stash(['list', '--format=%H%x09%gs']))
        .split('\n')
        .filter(line => line.trim())
        .map(line => {
            const [sha, ...subject] = line.split('\t');
            return { sha: sha.trim(), subject: subject.join('\t') };
        });
}

/**
 * Removes this entry from the stash list, once its changes are in the tree.
 * `git stash drop` takes a position, so the position is looked up by SHA and checked again right before the drop, and
 * the SHA that git reports as dropped is compared with this one. An entry that went by mistake is stored again.
 * Never throws: the changes are already in the tree, so a failure here is a note and not a failed restore.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha
 * @returns {Promise<string | null>} What went wrong, or null when the entry is gone from the list.
 */
async function dropEntry(git, sha) {
    let entries = [];
    try {
        let ref = '';
        for (let attempt = 0; attempt < 2 && !ref; attempt++) {
            entries = await listStashEntries(git);
            const position = entries.findIndex(entry => entry.sha === sha);
            if (position < 0) {
                return 'it was not found in git stash';
            }
            if (await readCommitSha(git, `stash@{${position}}`) === sha) {
                ref = `stash@{${position}}`;
            }
        }
        if (!ref) {
            return 'git stash changed while it was being removed, so it was left in place';
        }

        const output = String(await git.stash(['drop', ref]));
        const dropped = /\(([0-9a-f]{40,64})\)/.exec(output)?.[1];
        if (!dropped || dropped === sha) {
            return null;
        }

        // Another process changed the list after the check. Put the entry that went by mistake back, with its own message.
        const subject = entries.find(entry => entry.sha === dropped)?.subject
            || String(await git.raw(['log', '-1', '--format=%s', dropped]).catch(() => '')).trim();
        try {
            await git.stash(['store', ...(subject ? ['-m', subject] : []), dropped]);
        } catch (storeError) {
            return `git stash entry ${dropped} of another process was removed by mistake and could not be put back (${storeError.message}); recover it with git stash store ${dropped}`;
        }
        return 'git stash changed while it was being removed, so it was left in place';
    } catch (error) {
        return error.message;
    }
}

/**
 * Lists files for a warning: the first few, and a count of the others.
 * @param {string[]} files
 */
function describeFiles(files) {
    const sorted = [...files].sort();
    const shown = sorted.slice(0, MAX_LISTED_FILES).join(', ');
    return sorted.length > MAX_LISTED_FILES ? `${shown}, and ${sorted.length - MAX_LISTED_FILES} more` : shown;
}

/**
 * Applies the entry this operation created, by its SHA, and then removes it from the stash list.
 * When the apply fails, the entry stays and every change the apply wrote is taken out of the tree again, so a later
 * `git stash apply` of the entry behaves as on the clean, updated checkout.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha The stash commit to restore.
 * @param {string} reason Names the step, for the log and the warning.
 * @returns {Promise<{ warning: string | null, conflictsRemain: boolean, restored: boolean }>}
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
            warning += ` These files remain in the tree: ${describeFiles(remaining)}.`;
        }
        console.warn(warning);
        return { warning, conflictsRemain, restored: false };
    };

    let rootPromise = null;
    const getRoot = () => {
        rootPromise ??= git.revparse(['--show-toplevel']).then(output => path.resolve(String(output).trim()));
        return rootPromise;
    };

    try {
        const dirtyBefore = await readDirtyPaths(git);
        // simple-git resolves when git exits 1 on a conflict, so the unmerged paths are what tells a conflict from a clean apply.
        const applyError = await git.stash(['apply', sha]).then(() => null, error => error);
        const conflictedPaths = (await listPaths(git, ['diff', '--name-only', '--no-renames', '--diff-filter=U', '-z']))
            .filter(file => !dirtyBefore.has(file));

        if (!applyError && !conflictedPaths.length) {
            const dropProblem = await dropEntry(git, sha);
            if (dropProblem) {
                const warning = `Auto-stashed changes were restored ${reason}, but stash entry ${sha} was not removed: ${dropProblem.replace(/[.\s]+$/, '')}.`;
                console.warn(warning);
                return { warning, conflictsRemain: false, restored: true };
            }
            console.info(`Auto-stashed changes restored ${reason}.`);
            return { warning: null, conflictsRemain: false, restored: true };
        }

        let rollback;
        try {
            rollback = await rollBackTrackedPaths(git, dirtyBefore, getRoot);
        } catch (rollbackError) {
            return fail(`${applyError?.message ?? CONFLICT_DETAIL}. Conflict markers could not be cleared: ${rollbackError.message}`, { conflictsRemain: true });
        }

        let kept = [];
        let removed = 0;
        try {
            ({ removed, kept } = await removeRestoredFiles(git, sha, dirtyBefore, getRoot));
        } catch (removeError) {
            console.warn(`Restored files could not be removed after the failed stash apply: ${removeError.message}`);
        }

        let remaining = kept;
        if (rollback.touched || removed) {
            const leftovers = [...await readDirtyPaths(git).catch(() => new Set())].filter(file => !dirtyBefore.has(file));
            remaining = [...new Set([...kept, ...leftovers])];
        }
        // git prints its whole conflict report as the error text, which is too long for a warning.
        return fail(rollback.conflicted ? CONFLICT_DETAIL : (applyError?.message ?? CONFLICT_DETAIL), { conflicted: rollback.conflicted, remaining });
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
    let restored = false;

    return {
        /**
         * Stashes the working tree, including untracked files.
         * Git exits 0 when it saved nothing, so the stash counts only when the top entry changed. When git fails after
         * it wrote the entry (for example it cannot remove a locked file), the entry still counts, so the caller can
         * restore it, and the error is thrown as before.
         * @param {import('simple-git').SimpleGit} git
         * @param {string} message
         * @returns {Promise<boolean>} Whether an entry was saved.
         */
        async push(git, message) {
            const before = await readCommitSha(git, 'refs/stash');
            let pushError = null;
            try {
                await git.stash(['push', '-u', '-m', message]);
            } catch (error) {
                pushError = error;
            }
            const after = await readCommitSha(git, 'refs/stash');
            const saved = Boolean(after) && after !== before;
            if (saved) {
                stashSha = after;
                awaitsRestore = true;
            }
            if (pushError) {
                throw pushError;
            }
            return saved;
        },
        /**
         * What an answer tells the page about the entry. `stashRestored` is true when its changes are back in the tree, also when the
         * entry itself could not be removed from the list.
         * @returns {{ stashed: boolean, stashRestored: boolean, stashId: string, stashPopWarning: string | null }}
         */
        getOutcome() {
            return { stashed: Boolean(stashSha), stashRestored: restored, stashId: stashSha, stashPopWarning: warning };
        },
        /** Throws when a failed restore left the tree in a state that must not boot, so no caller restarts into it. */
        assertSafeToRestart() {
            if (conflictsRemain) {
                throw new Error(warning);
            }
        },
        // A second restore would apply the entry again after it was dropped, or an entry that is not this operation's.
        async popOnce(reason) {
            const git = getGit();
            if (!git || !awaitsRestore) {
                return null;
            }
            awaitsRestore = false;
            ({ warning, conflictsRemain, restored } = await restoreEntry(git, stashSha, reason));
            return warning;
        },
    };
}
