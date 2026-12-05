/**
 * The Android smoke's runtime-lock guard.
 *
 * The smoke APK carries the Node binaries that `android/runtime.lock` pins by GHCR digest. Until the Node
 * workflow (`android-runtime.yml`) first publishes, every digest is `null`, so there is nothing to test: the
 * smoke then skips with a `::notice::` and a job-summary line instead of failing every pull request. A lock in
 * which only some ABIs are pinned, or a malformed pin, is a broken lock and fails.
 *
 * The same lock pins Bun or pins `null`. Bun does not decide whether the smoke runs: the APK then bundles the
 * pinned Bun when the workflow stages it, and Node.js alone otherwise. The guard only refuses a Bun pin that the
 * smoke cannot read (`apk-check --runtime-lock` compares the APK's libbun.so records with it).
 */
import fs from 'node:fs';

/** The `outcome` the smoke reports when it skips. */
export const SKIPPED = 'skipped';

/** Machine codes of the guard's decisions. */
export const GUARD_CODES = Object.freeze({
    pinned: 'node-digests-pinned',
    unpinned: 'node-digests-unpinned',
    partial: 'node-digests-partial',
    invalidDigest: 'node-digest-invalid',
    invalidLock: 'runtime-lock-invalid',
    invalidBun: 'bun-pin-invalid',
});

const OCI_DIGEST = /^sha256:[0-9a-f]{64}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;

/**
 * What is wrong with a non-null `bun` pin of the lock, or null when the smoke can read it: a version, and for
 * every ABI an archive with the SHA-256 of its binary.
 * @param {unknown} pin The lock's `bun` value.
 * @param {string[]} abiNames The lock's ABIs.
 * @returns {string|null} Problem.
 */
function bunPinProblem(pin, abiNames) {
    if (typeof pin !== 'object' || Array.isArray(pin)) {
        return 'bun must be null or an object';
    }
    if (typeof pin.version !== 'string' || pin.version === '') {
        return 'bun.version must be a version string';
    }
    for (const abi of abiNames) {
        const archive = pin.archives?.[abi];
        if (!archive || typeof archive !== 'object' || typeof archive.binarySha256 !== 'string' || !HEX_SHA256.test(archive.binarySha256)) {
            return `bun.archives.${abi}.binarySha256 is not <64 hex>`;
        }
    }
    return null;
}

/**
 * Decides whether the smoke can run on a parsed `android/runtime.lock`.
 * @param {unknown} lock Parsed lock.
 * @returns {{ok: boolean, run: boolean, code: string, abis: Record<string, string|null>, bun?: string|null, detail?: string}}
 *     `ok` is false for a lock the smoke must fail on; `run` is true only when every ABI is pinned. `bun` is the
 *     pinned Bun version, or null for a lock that pins none; a failure from the Bun pin onward leaves it out.
 */
export function evaluateRuntimeLock(lock) {
    const invalid = (detail, abis = {}) => ({ ok: false, run: false, code: GUARD_CODES.invalidLock, abis, detail });
    if (!lock || typeof lock !== 'object' || Array.isArray(lock)) {
        return invalid('the lock is not a JSON object');
    }
    const abiNames = lock.abis;
    if (!Array.isArray(abiNames) || abiNames.length === 0 || !abiNames.every(abi => typeof abi === 'string' && abi.length > 0)) {
        return invalid('abis must be a non-empty list of ABI names');
    }
    const binaries = lock.node?.binaries;
    if (!binaries || typeof binaries !== 'object' || Array.isArray(binaries)) {
        return invalid('node.binaries must be an object');
    }

    /** @type {Record<string, string|null>} */
    const abis = {};
    const pin = lock.bun ?? null;
    for (const abi of abiNames) {
        const entry = binaries[abi];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return invalid(`node.binaries.${abi} is missing`, abis);
        }
        const { digest, sha256, size } = entry;
        if (digest === null) {
            // update-node-digests.py --reset clears all three together.
            if (sha256 !== null || size !== null) {
                return { ok: false, run: false, code: GUARD_CODES.invalidDigest, abis, detail: `node.binaries.${abi} has a sha256 or size but no digest` };
            }
            abis[abi] = null;
            continue;
        }
        if (typeof digest !== 'string' || !OCI_DIGEST.test(digest)) {
            return { ok: false, run: false, code: GUARD_CODES.invalidDigest, abis, detail: `node.binaries.${abi}.digest is not sha256:<64 hex>` };
        }
        if (typeof sha256 !== 'string' || !HEX_SHA256.test(sha256) || !Number.isSafeInteger(size) || size <= 0) {
            return { ok: false, run: false, code: GUARD_CODES.invalidDigest, abis, detail: `node.binaries.${abi} has a digest but no valid sha256 and size` };
        }
        abis[abi] = digest;
    }

    if (pin !== null) {
        const problem = bunPinProblem(pin, abiNames);
        if (problem) {
            return { ok: false, run: false, code: GUARD_CODES.invalidBun, abis, detail: problem };
        }
    }
    const bun = pin?.version ?? null;

    const pinned = Object.values(abis).filter(digest => digest !== null).length;
    if (pinned === abiNames.length) {
        return { ok: true, run: true, code: GUARD_CODES.pinned, abis, bun };
    }
    if (pinned === 0) {
        return { ok: true, run: false, code: GUARD_CODES.unpinned, abis, bun };
    }
    const missing = abiNames.filter(abi => abis[abi] === null);
    return { ok: false, run: false, code: GUARD_CODES.partial, abis, detail: `unpinned: ${missing.join(', ')}` };
}

/**
 * Reads and evaluates a lock file.
 * @param {string} file Path of `android/runtime.lock`.
 * @returns {ReturnType<typeof evaluateRuntimeLock>} Decision.
 */
export function evaluateRuntimeLockFile(file) {
    let lock;
    try {
        lock = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return { ok: false, run: false, code: GUARD_CODES.invalidLock, abis: {}, detail: `cannot read ${file}: ${error.message}` };
    }
    return evaluateRuntimeLock(lock);
}

/**
 * What the guard writes for GitHub Actions: step outputs, workflow commands for the log and job-summary
 * lines. Nothing here is printed for a run that goes ahead, apart from the outputs.
 * @param {ReturnType<typeof evaluateRuntimeLock>} decision Decision.
 * @returns {{outputs: Record<string, string>, commands: string[], summary: string[]}} GitHub Actions text.
 */
export function guardReport(decision) {
    if (!decision.ok) {
        return {
            outputs: { run: 'false', reason: decision.code },
            commands: ['::error title=Android runtime lock is invalid::android/runtime.lock is unreadable, malformed, pins Node for only some ABIs or pins a Bun that the smoke cannot read. The step log names the code and detail.'],
            summary: [],
        };
    }
    if (decision.run) {
        return { outputs: { run: 'true', reason: decision.code }, commands: [], summary: [] };
    }
    return {
        outputs: { run: 'false', reason: decision.code },
        commands: ['::notice title=Android smoke skipped::No Node digest is pinned in android/runtime.lock yet, so there is nothing to test.'],
        summary: ['Android smoke skipped. No Node digest is pinned in android/runtime.lock yet.', '', `- outcome: \`${SKIPPED}\``, `- reason: \`${decision.code}\``, ''],
    };
}

/**
 * Appends `key=value` lines to a GitHub Actions file command target (`$GITHUB_OUTPUT`).
 * @param {string} file Target file.
 * @param {Record<string, string>} values Values without newlines.
 */
export function appendOutputs(file, values) {
    const lines = Object.entries(values).map(([key, value]) => {
        if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) {
            throw new Error(`Output ${key} must be a single line.`);
        }
        return `${key}=${value}\n`;
    });
    fs.appendFileSync(file, lines.join(''));
}

/**
 * Appends Markdown lines to the job summary (`$GITHUB_STEP_SUMMARY`).
 * @param {string} file Target file.
 * @param {string[]} lines Lines.
 */
export function appendSummary(file, lines) {
    if (lines.length > 0) {
        fs.appendFileSync(file, `${lines.join('\n')}\n`);
    }
}
