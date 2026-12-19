import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('../../../src', import.meta.url));

function listSourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return listSourceFiles(entryPath);
        }
        return entry.name.endsWith('.js') ? [entryPath] : [];
    });
}

/*
 * A code that compares a password with a stored hash must count the attempt before it compares, or the first different
 * answer after the limit tells a guesser the right password. The routes of src/endpoints/users-private.js share the
 * count of checkAccountPassword(). These are the other places that compare a hash, each with a limit of its own:
 * the login route (loginLimiter), the session login (sessionAuth), basic auth and the login of src/users.js.
 * This test reads the source text, since nothing else can observe a comparison that a new route adds.
 */
const EXPECTED_COMPARISONS = {
    'endpoints/users-private.js': 1,
    'endpoints/users-public.js': 1,
    'middleware/basicAuth.js': 1,
    'middleware/sessionAuth.js': 1,
    'users.js': 1,
};

// Calls that store a new hash, hash for the command line tool, or hash against a dummy salt so that an unknown or disabled
// handle takes as long as a known one (two in the login route); they compare nothing.
const EXPECTED_OTHER_CALLS = {
    'endpoints/users-admin.js': 1,
    'endpoints/users-private.js': 1,
    'endpoints/users-public.js': 3,
    'recover-password.js': 1,
};

function findCalls() {
    const comparisons = {};
    const others = {};
    for (const file of listSourceFiles(sourceRoot)) {
        const key = path.relative(sourceRoot, file).split(path.sep).join('/');
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
            const code = line.trim();
            if (!code.includes('getPasswordHash(') || code.startsWith('//') || code.startsWith('*') || /^(export\s+)?function\s/.test(code)) {
                continue;
            }
            // A hash is compared in constant time with `timingSafeEqualStrings(stored, getPasswordHash(...))`.
            const target = /[!=]==\s*getPasswordHash\(|timingSafeEqualStrings\([^)]*getPasswordHash\(/.test(code) ? comparisons : others;
            target[key] = (target[key] ?? 0) + 1;
        }
    }
    return { comparisons, others };
}

describe('places that compare a password hash', () => {
    test('are the ones that count attempts, and no other file compares one', () => {
        const { comparisons } = findCalls();

        expect(comparisons).toEqual(EXPECTED_COMPARISONS);
    });

    test('leave only calls that store a hash or run in the command line tool', () => {
        const { others } = findCalls();

        expect(others).toEqual(EXPECTED_OTHER_CALLS);
    });
});
