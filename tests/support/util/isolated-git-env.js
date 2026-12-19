/**
 * Environment for a `git` that a test starts in a temporary repository.
 *
 * Git exports GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE to the commands it starts (`git rebase --exec`, hooks), and a
 * child `git` follows them instead of its working directory, so `git init` or `git commit` in a temporary folder would
 * write to the repository that started the run. Every GIT_* variable of the process is therefore dropped, the user's
 * and the system's configuration is ignored. That also drops the `core.autocrlf=true` default of Git for Windows, which
 * lives in the system configuration, so no machine default changes a fixture; a repository can still set its own.
 * @param {Record<string, string>} [extra] Variables applied last.
 * @returns {Record<string, string>} A new environment object.
 */
export function isolatedGitEnv(extra = {}) {
    /** @type {Record<string, string>} */
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined && !key.toUpperCase().startsWith('GIT_')) {
            env[key] = value;
        }
    }
    return Object.assign(env, {
        GIT_CONFIG_NOSYSTEM: '1',
        // Git for Windows maps /dev/null to NUL, but it cannot open the os.devNull path (\\.\nul) as a config file.
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Test Author',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test Author',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
    }, extra);
}

/**
 * Removes every GIT_ variable from `process.env`, for a test whose code under test hands `process.env` to the `git` it
 * starts (simple-git does). A bare `execFileSync('git')` in that code still gets the real process environment, because
 * Jest gives a test file a copy of `process.env`.
 * @returns {() => void} Puts the removed variables back.
 */
export function dropAmbientGitVariables() {
    const removed = Object.entries(process.env).filter(([name]) => name.toUpperCase().startsWith('GIT_'));
    for (const [name] of removed) {
        delete process.env[name];
    }
    return () => {
        Object.assign(process.env, Object.fromEntries(removed));
    };
}
