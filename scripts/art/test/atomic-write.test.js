import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { writeAtomically } from '../lib/atomic-write.js';

const libDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib');

test('writeAtomically writes and replaces files cleanly without leaving temporary files', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-art-atomic-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const target = join(dir, 'nested', 'output.txt');
    writeAtomically(target, 'first');
    assert.equal(readFileSync(target, 'utf8'), 'first');

    writeAtomically(target, Buffer.from('second'));
    assert.equal(readFileSync(target, 'utf8'), 'second');
    assert.deepEqual(readdirSync(join(dir, 'nested')), ['output.txt']);
    assert.match(readFileSync(join(libDir, 'commands.js'), 'utf8'), /export \{ writeAtomically \};/);
    assert.doesNotMatch(readFileSync(join(libDir, 'managed.js'), 'utf8'), /function writeAtomically\s*\(/);
});

test('writeAtomically removes its temporary file when writing or renaming fails', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-art-atomic-fail-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    // Renaming a file over an existing directory fails on POSIX and Windows.
    const existingDir = join(dir, 'target-dir');
    mkdirSync(existingDir);
    assert.throws(() => writeAtomically(existingDir, 'data'));
    assert.deepEqual(readdirSync(dir), ['target-dir']);

    assert.throws(() => writeAtomically(join(dir, 'bad-payload.txt'), /** @type {any} */ (null)));
    assert.deepEqual(readdirSync(dir), ['target-dir']);
});
