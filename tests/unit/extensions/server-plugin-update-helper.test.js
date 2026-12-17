import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

import { createDirectoryLink, nativeTmpDir } from '../../support/util/platform-capabilities.js';

import {
    applyServerPluginRelease,
    finalizeServerPluginRelease,
    recoverInterruptedServerPluginUpdates,
    rollbackServerPluginRelease,
    validateServerPluginUpdatePayload,
} from '../../../src/server-plugin-update-helper.js';
import { getServerPluginReleaseDigest, SERVER_PLUGIN_RELEASE_MARKER } from '../../../src/server-plugin-manager.js';

const tempDirectories = [];

function createFixture({ preservePaths = ['.cursor-key'] } = {}) {
    const root = fs.mkdtempSync(path.join(nativeTmpDir(), 'sillybunny-server-plugin-helper-'));
    tempDirectories.push(root);
    const pluginsRoot = path.join(root, 'plugins');
    const pluginPath = path.join(pluginsRoot, 'ExamplePlugin');
    const updatesRoot = path.join(pluginsRoot, '.server-plugin-updates');
    const stagingRoot = path.join(updatesRoot, 'ExamplePlugin-stage');
    const releaseRoot = path.join(stagingRoot, 'release');
    const lockPath = path.join(updatesRoot, 'active.lock');
    const transactionId = '11111111-1111-4111-8111-111111111111';
    const journalPath = path.join(updatesRoot, `${transactionId}.jsonl`);
    fs.mkdirSync(pluginPath, { recursive: true });
    fs.mkdirSync(releaseRoot, { recursive: true });
    fs.writeFileSync(path.join(pluginPath, 'package.json'), JSON.stringify({ name: 'example-server-plugin', version: '1.0.0' }));
    fs.writeFileSync(path.join(pluginPath, 'stale.txt'), 'remove me');
    fs.writeFileSync(path.join(pluginPath, '.cursor-key'), 'persistent-secret', { mode: 0o600 });
    fs.writeFileSync(path.join(releaseRoot, 'package.json'), JSON.stringify({
        name: 'example-server-plugin',
        version: '2.0.0',
        sillybunny: {
            serverPlugin: {
                id: 'example-server-plugin',
                preservePaths,
            },
        },
    }));
    fs.writeFileSync(path.join(releaseRoot, 'fresh.txt'), 'new release');
    fs.writeFileSync(path.join(releaseRoot, SERVER_PLUGIN_RELEASE_MARKER), JSON.stringify({
        packageName: 'example-server-plugin',
        version: '2.0.0',
        tag: 'v2.0.0',
        commit: 'a'.repeat(40),
    }));
    const releaseDigest = getServerPluginReleaseDigest(releaseRoot, { excludePaths: preservePaths });
    const payload = {
        transactionId,
        pluginsRoot,
        directoryName: 'ExamplePlugin',
        pluginPath,
        stagingRoot,
        releaseRoot,
        lockPath,
        journalPath,
        targetVersion: '2.0.0',
        tag: 'v2.0.0',
        commit: 'a'.repeat(40),
        // Staging records preserve paths with native separators.
        preservePaths: preservePaths.map(value => value.split('/').join(path.sep)),
        expectedPluginId: 'example-server-plugin',
        releaseDigest,
    };
    fs.writeFileSync(lockPath, JSON.stringify({ schemaVersion: 1, transactionId, pid: process.pid }));
    fs.writeFileSync(journalPath, `${JSON.stringify({ schemaVersion: 1, state: 'staged', ...payload })}\n`);

    return { root, pluginsRoot, pluginPath, stagingRoot, releaseRoot, lockPath, journalPath, payload };
}

afterEach(() => {
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('server plugin update helper', () => {
    test('removes a pre-journal staging directory left by a stopped worker', () => {
        const fixture = createFixture();
        fs.rmSync(fixture.journalPath);

        recoverInterruptedServerPluginUpdates(fixture.pluginsRoot);

        expect(fs.existsSync(fixture.stagingRoot)).toBe(false);
        expect(fs.existsSync(fixture.lockPath)).toBe(false);
        expect(fs.existsSync(fixture.pluginPath)).toBe(true);
    });

    test('copies shutdown-time state and atomically replaces the complete plugin directory', () => {
        const fixture = createFixture();
        const transaction = applyServerPluginRelease(fixture.payload);

        expect(fs.readFileSync(path.join(fixture.pluginPath, 'fresh.txt'), 'utf8')).toBe('new release');
        expect(fs.readFileSync(path.join(fixture.pluginPath, '.cursor-key'), 'utf8')).toBe('persistent-secret');
        expect(fs.existsSync(path.join(fixture.pluginPath, 'stale.txt'))).toBe(false);
        expect(fs.readFileSync(path.join(transaction.backupPath, 'stale.txt'), 'utf8')).toBe('remove me');
        expect(fs.existsSync(fixture.stagingRoot)).toBe(false);
        expect(fs.existsSync(fixture.lockPath)).toBe(true);

        finalizeServerPluginRelease(transaction);
        expect(fs.existsSync(fixture.lockPath)).toBe(false);
        expect(fs.existsSync(fixture.journalPath)).toBe(false);
    });

    test('copies a nested preserved path whose parent is absent from the release', () => {
        const fixture = createFixture({ preservePaths: ['state/key'] });
        fs.mkdirSync(path.join(fixture.pluginPath, 'state'));
        fs.writeFileSync(path.join(fixture.pluginPath, 'state', 'key'), 'runtime-state');

        const transaction = applyServerPluginRelease(fixture.payload);

        expect(fs.readFileSync(path.join(fixture.pluginPath, 'state', 'key'), 'utf8')).toBe('runtime-state');
        finalizeServerPluginRelease(transaction);
    });

    test('activates a release whose preserved state and Git objects are read-only', () => {
        const fixture = createFixture();
        const packPath = path.join('.git', 'objects', 'pack', 'pack-test.pack');
        fs.chmodSync(path.join(fixture.pluginPath, '.cursor-key'), 0o444);
        fs.mkdirSync(path.join(fixture.releaseRoot, path.dirname(packPath)), { recursive: true });
        fs.writeFileSync(path.join(fixture.releaseRoot, packPath), 'PACK');
        fs.chmodSync(path.join(fixture.releaseRoot, packPath), 0o444);

        const transaction = applyServerPluginRelease(fixture.payload);

        expect(fs.readFileSync(path.join(fixture.pluginPath, '.cursor-key'), 'utf8')).toBe('persistent-secret');
        expect(fs.lstatSync(path.join(fixture.pluginPath, '.cursor-key')).mode & 0o200).toBe(0);
        expect(fs.lstatSync(path.join(fixture.pluginPath, packPath)).mode & 0o200).toBe(0);
        finalizeServerPluginRelease(transaction);
        expect(fs.existsSync(fixture.journalPath)).toBe(false);
    });

    test('restores the previous plugin after activation validation fails', () => {
        const fixture = createFixture();
        const transaction = applyServerPluginRelease(fixture.payload);
        const failedPath = rollbackServerPluginRelease(transaction, 'plugin did not load');

        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
        expect(fs.readFileSync(path.join(failedPath, 'fresh.txt'), 'utf8')).toBe('new release');
        expect(fs.existsSync(fixture.lockPath)).toBe(false);
    });

    test('rejects staged metadata that differs from the request', () => {
        const fixture = createFixture();
        fixture.payload.commit = 'b'.repeat(40);

        expect(() => validateServerPluginUpdatePayload(fixture.payload)).toThrow('does not match');
    });

    test('rejects a symlink inserted into the verified release without writing outside staging', () => {
        const fixture = createFixture({ preservePaths: ['state/key'] });
        const outside = path.join(fixture.root, 'outside');
        fs.mkdirSync(path.join(fixture.pluginPath, 'state'));
        fs.writeFileSync(path.join(fixture.pluginPath, 'state', 'key'), 'secret');
        fs.mkdirSync(outside);
        createDirectoryLink(outside, path.join(fixture.releaseRoot, 'state'));

        expect(() => applyServerPluginRelease(fixture.payload)).toThrow('unsafe symbolic link');
        expect(fs.existsSync(path.join(outside, 'key'))).toBe(false);
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
    });

    test('rejects symlinked preserve source ancestors', () => {
        const fixture = createFixture({ preservePaths: ['state/key'] });
        const outside = path.join(fixture.root, 'outside-state');
        fs.mkdirSync(outside);
        fs.writeFileSync(path.join(outside, 'key'), 'external-secret');
        createDirectoryLink(outside, path.join(fixture.pluginPath, 'state'));

        expect(() => applyServerPluginRelease(fixture.payload)).toThrow('cannot contain symbolic links');
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
    });

    test('rejects a post-staging preserve file when the installed state is absent', () => {
        const fixture = createFixture();
        fs.rmSync(path.join(fixture.pluginPath, '.cursor-key'));
        fs.writeFileSync(path.join(fixture.releaseRoot, '.cursor-key'), 'unverified-state');

        expect(() => applyServerPluginRelease(fixture.payload)).toThrow('already contains preserved path');
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
    });

    test('rejects a symlinked backup directory', () => {
        const fixture = createFixture();
        const outside = path.join(fixture.root, 'outside-backups');
        fs.mkdirSync(outside);
        createDirectoryLink(outside, path.join(fixture.pluginsRoot, '.server-plugin-backups'));

        expect(() => applyServerPluginRelease(fixture.payload)).toThrow('must be a regular directory');
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
    });

    test('restores the previous plugin from the journal after interrupted activation', () => {
        const fixture = createFixture();
        applyServerPluginRelease(fixture.payload);

        expect(fs.readFileSync(path.join(fixture.pluginPath, 'fresh.txt'), 'utf8')).toBe('new release');
        expect(recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toEqual([fixture.payload.transactionId]);
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
        expect(fs.existsSync(fixture.lockPath)).toBe(false);
        expect(fs.existsSync(fixture.journalPath)).toBe(false);
    });

    test('recovers an interrupted update when native realpath fails with EISDIR', () => {
        const fixture = createFixture();
        applyServerPluginRelease(fixture.payload);
        const nativeRealpath = jest.spyOn(fs.realpathSync, 'native').mockImplementation(() => {
            throw Object.assign(new Error('EISDIR: illegal operation on a directory, realpath'), { code: 'EISDIR' });
        });
        try {
            expect(recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toEqual([fixture.payload.transactionId]);
            expect(nativeRealpath).toHaveBeenCalled();
        } finally {
            nativeRealpath.mockRestore();
        }
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
        expect(fs.existsSync(fixture.journalPath)).toBe(false);
    });

    test('still reports a missing plugins root as ENOENT', () => {
        const fixture = createFixture();

        expect(() => recoverInterruptedServerPluginUpdates(path.join(fixture.root, 'missing'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    });

    test('recognizes a rollback completed before its final journal record', () => {
        const fixture = createFixture();
        const transaction = applyServerPluginRelease(fixture.payload);
        const failedPath = path.join(transaction.backupRoot, 'ExamplePlugin-failed-before-journal');
        const latest = fs.readFileSync(fixture.journalPath, 'utf8').trim().split('\n').map(JSON.parse).at(-1);
        fs.appendFileSync(fixture.journalPath, `${JSON.stringify({
            ...latest,
            state: 'rolling-back',
            failedPath,
            rollbackHadLiveTarget: true,
        })}\n`);
        fs.renameSync(fixture.pluginPath, failedPath);
        fs.renameSync(transaction.backupPath, fixture.pluginPath);

        expect(recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toEqual([fixture.payload.transactionId]);
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
        expect(fs.readFileSync(path.join(failedPath, 'fresh.txt'), 'utf8')).toBe('new release');
        expect(fs.existsSync(fixture.lockPath)).toBe(false);
        expect(fs.existsSync(fixture.journalPath)).toBe(false);
    });

    describe('a journal that spells the plugins root differently', () => {
        // A symlinked parent stands in for the Windows 8.3 short name or letter case that
        // an older release recorded with the JS realpath.
        function respellJournal(fixture, aliasRoot, overrides = {}) {
            const respell = value => (typeof value === 'string' && value.startsWith(fixture.root)
                ? aliasRoot + value.slice(fixture.root.length)
                : value);
            const lines = fs.readFileSync(fixture.journalPath, 'utf8').trim().split('\n').map(line => (
                JSON.stringify({
                    ...Object.fromEntries(Object.entries(JSON.parse(line)).map(([key, value]) => [key, respell(value)])),
                    ...overrides,
                })
            ));
            fs.writeFileSync(fixture.journalPath, `${lines.join('\n')}\n`);
        }

        function createAliasedFixture() {
            const fixture = createFixture();
            const aliasRoot = `${fixture.root}-alias`;
            tempDirectories.push(aliasRoot);
            createDirectoryLink(fixture.root, aliasRoot);
            return { fixture, aliasRoot, aliasPlugins: path.join(aliasRoot, 'plugins') };
        }

        test('is accepted when the recorded root is an alias of the current one', () => {
            const fixture = createFixture();
            const aliasRoot = `${fixture.root}-alias`;
            tempDirectories.push(aliasRoot);
            createDirectoryLink(fixture.root, aliasRoot);
            applyServerPluginRelease(fixture.payload);
            respellJournal(fixture, aliasRoot);

            expect(recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toEqual([fixture.payload.transactionId]);
            expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
            expect(fs.existsSync(fixture.journalPath)).toBe(false);
        });

        test('is refused when the recorded root is another directory', () => {
            const fixture = createFixture();
            const otherRoot = `${fixture.root}-other`;
            tempDirectories.push(otherRoot);
            fs.cpSync(fixture.root, otherRoot, { recursive: true });
            applyServerPluginRelease(fixture.payload);
            respellJournal(fixture, otherRoot);

            expect(() => recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toThrow('Invalid interrupted server plugin update journal');
            expect(fs.existsSync(fixture.journalPath)).toBe(true);
        });

        test('is refused when a recorded backup path leaves the plugins root', () => {
            const { fixture, aliasRoot, aliasPlugins } = createAliasedFixture();
            applyServerPluginRelease(fixture.payload);
            fs.mkdirSync(path.join(fixture.root, 'elsewhere'));
            respellJournal(fixture, aliasRoot, { backupPath: path.join(aliasPlugins, '..', 'elsewhere', 'ExamplePlugin-backup') });

            expect(() => recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toThrow('Invalid backup path');
            expect(fs.existsSync(fixture.journalPath)).toBe(true);
        });

        test('is refused when a recorded staging root only shares a name prefix with the plugins root', () => {
            const { fixture, aliasRoot, aliasPlugins } = createAliasedFixture();
            applyServerPluginRelease(fixture.payload);
            const evilStaging = `${aliasPlugins}-evil${path.sep}ExamplePlugin-stage`;
            respellJournal(fixture, aliasRoot, { stagingRoot: evilStaging, releaseRoot: path.join(evilStaging, 'release') });

            expect(() => recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toThrow('Invalid interrupted server plugin update journal');
            expect(fs.existsSync(fixture.journalPath)).toBe(true);
        });

        test('recovers a rolling-back journal whose failed path was written under the alias', () => {
            const { fixture, aliasRoot } = createAliasedFixture();
            const transaction = applyServerPluginRelease(fixture.payload);
            const failedPath = path.join(transaction.backupRoot, 'ExamplePlugin-failed-before-journal');
            const latest = fs.readFileSync(fixture.journalPath, 'utf8').trim().split('\n').map(JSON.parse).at(-1);
            fs.appendFileSync(fixture.journalPath, `${JSON.stringify({
                ...latest,
                state: 'rolling-back',
                failedPath,
                rollbackHadLiveTarget: true,
            })}\n`);
            fs.renameSync(fixture.pluginPath, failedPath);
            fs.renameSync(transaction.backupPath, fixture.pluginPath);
            respellJournal(fixture, aliasRoot);
            const touchedPaths = [];
            const realLstat = fs.lstatSync;
            const lstat = jest.spyOn(fs, 'lstatSync').mockImplementation((...args) => {
                touchedPaths.push(String(args[0]));
                return realLstat(...args);
            });

            try {
                expect(recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toEqual([fixture.payload.transactionId]);
            } finally {
                lstat.mockRestore();
            }
            expect(touchedPaths).toContain(failedPath);
            expect(touchedPaths.filter(touched => touched.startsWith(aliasRoot))).toEqual([]);
            expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
            expect(fs.readFileSync(path.join(failedPath, 'fresh.txt'), 'utf8')).toBe('new release');
            expect(fs.existsSync(fixture.journalPath)).toBe(false);
        });
    });

    test('uses a valid journal to recover a partial lock after a crash', () => {
        const fixture = createFixture();
        applyServerPluginRelease(fixture.payload);
        fs.writeFileSync(fixture.lockPath, '');

        expect(recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toEqual([fixture.payload.transactionId]);
        expect(fs.readFileSync(path.join(fixture.pluginPath, 'stale.txt'), 'utf8')).toBe('remove me');
        expect(fs.existsSync(fixture.lockPath)).toBe(false);
    });

    test('refuses recovery while another live supervisor owns the transaction', () => {
        const fixture = createFixture();
        fs.writeFileSync(fixture.lockPath, JSON.stringify({
            schemaVersion: 1,
            transactionId: fixture.payload.transactionId,
            pid: process.ppid,
        }));

        expect(() => recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toThrow('Another SillyBunny supervisor owns');
        expect(fs.existsSync(fixture.lockPath)).toBe(true);
        expect(fs.existsSync(fixture.journalPath)).toBe(true);
    });

    test('fails closed when an unvalidated live release has lost its rollback backup', () => {
        const fixture = createFixture();
        const transaction = applyServerPluginRelease(fixture.payload);
        fs.rmSync(transaction.backupPath, { recursive: true, force: true });

        expect(() => recoverInterruptedServerPluginUpdates(fixture.pluginsRoot)).toThrow('rollback backup is missing');
        expect(fs.existsSync(fixture.lockPath)).toBe(true);
        expect(fs.existsSync(fixture.journalPath)).toBe(true);
    });

    test('never removes an update lock owned by a different transaction', () => {
        const fixture = createFixture();
        const transaction = applyServerPluginRelease(fixture.payload);
        const otherTransactionId = '22222222-2222-4222-8222-222222222222';
        fs.writeFileSync(fixture.lockPath, JSON.stringify({
            schemaVersion: 1,
            transactionId: otherTransactionId,
            pid: process.pid,
        }));

        expect(() => finalizeServerPluginRelease(transaction)).toThrow('belongs to another transaction');
        expect(JSON.parse(fs.readFileSync(fixture.lockPath, 'utf8')).transactionId).toBe(otherTransactionId);
    });
});
