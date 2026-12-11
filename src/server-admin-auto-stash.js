const STASH_TOP = 'stash@{0}';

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

async function listConflictedPaths(git) {
    const output = await git.raw(['diff', '--name-only', '--diff-filter=U', '-z']);
    return String(output ?? '').split('\0').filter(Boolean);
}

/**
 * Puts every path that a failed `git stash pop` left unmerged back to the checked-out commit and clears the index.
 * Untracked files that the pop restored stay, because deleting them could lose a change.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<string[]>} The paths that were unmerged.
 */
async function discardConflictedPaths(git) {
    const conflicted = await listConflictedPaths(git);
    if (!conflicted.length) {
        return conflicted;
    }

    // A path that HEAD lacks (the update deleted it) holds the stash's version without markers, so it is left alone.
    const restorable = [];
    for (const conflictedPath of conflicted) {
        const inHead = await git.raw(['cat-file', '-e', `HEAD:${conflictedPath}`]).then(() => true, () => false);
        if (inHead) {
            restorable.push(`:(literal)${conflictedPath}`);
        }
    }
    if (restorable.length) {
        await git.raw(['checkout', 'HEAD', '--', ...restorable]);
    }
    await git.raw(['reset', '-q']);

    const remaining = await listConflictedPaths(git);
    if (remaining.length) {
        throw new Error(`Conflicted files remain after cleanup: ${remaining.join(', ')}`);
    }
    return conflicted;
}

/**
 * Applies the entry this operation created, and nothing else.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} sha The stash commit to restore.
 * @param {string} reason Names the step, for the log and the warning.
 * @returns {Promise<{ warning: string | null, conflictsRemain: boolean }>}
 */
async function restoreEntry(git, sha, reason) {
    const keptNote = `Your changes remain in git stash as ${sha}.`;
    const fail = (detail, conflictsRemain = false) => {
        const warning = `Auto-stashed changes could not be restored ${reason}: ${detail.replace(/[.\s]+$/, '')}. ${keptNote}`;
        console.warn(warning);
        return { warning, conflictsRemain };
    };

    try {
        if (await readStashSha(git, STASH_TOP) !== sha) {
            return fail('the newest git stash entry is not the one this operation created');
        }

        // simple-git resolves when git exits 1 on a conflict, so a dropped entry is the only proof of a clean restore.
        const popError = await git.stash(['pop', STASH_TOP]).then(() => null, error => error);
        if (await readStashSha(git, STASH_TOP) !== sha) {
            console.info(`Auto-stashed changes restored ${reason}.`);
            return { warning: null, conflictsRemain: false };
        }

        let detail = popError ? popError.message : 'git stash pop stopped with a conflict';
        try {
            const discarded = await discardConflictedPaths(git);
            if (discarded.length) {
                detail = `${detail.replace(/[.\s]+$/, '')}. Conflicted files were reset to the checked-out version: ${discarded.join(', ')}`;
            }
        } catch (cleanupError) {
            return fail(`${detail.replace(/[.\s]+$/, '')}. Conflict markers could not be cleared: ${cleanupError.message}`, true);
        }
        return fail(detail);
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
