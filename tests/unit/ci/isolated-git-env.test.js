import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { dropAmbientGitVariables, isolatedGitEnv } from '../../support/util/isolated-git-env.js';

const AMBIENT = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_AUTHOR_NAME', 'GIT_CONFIG_PARAMETERS'];

describe('isolatedGitEnv', () => {
    let root;
    let decoy;
    let saved;

    const run = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

    beforeEach(() => {
        root = realpathSync(mkdtempSync(path.join(tmpdir(), 'isolated-git-env-')));
        decoy = path.join(root, 'decoy');
        const clean = isolatedGitEnv();
        run(root, clean, 'init', '-q', '-b', 'main', decoy);
        run(decoy, clean, 'commit', '-q', '--allow-empty', '-m', 'decoy');
        // What `git rebase --exec` or a hook would give the unit suite.
        saved = Object.fromEntries(AMBIENT.map(name => [name, process.env[name]]));
        process.env.GIT_DIR = path.join(decoy, '.git');
        process.env.GIT_WORK_TREE = decoy;
        process.env.GIT_INDEX_FILE = path.join(decoy, '.git', 'index');
        process.env.GIT_COMMON_DIR = path.join(decoy, '.git');
        process.env.GIT_NAMESPACE = 'ambient';
        process.env.GIT_AUTHOR_NAME = 'Ambient';
    });

    afterEach(() => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
        rmSync(root, { recursive: true, force: true });
    });

    test('drops every GIT_ variable of the process, so a temporary repository is not the ambient one', () => {
        const env = isolatedGitEnv();
        for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) {
            expect(env).not.toHaveProperty(name);
        }
        expect(env.GIT_AUTHOR_NAME).toBe('Test Author');
    });

    test('lets git init and commit in a temporary folder leave the ambient repository alone', () => {
        const before = run(decoy, isolatedGitEnv(), 'rev-parse', 'HEAD');
        const fixture = path.join(root, 'fixture');
        const env = isolatedGitEnv();
        run(root, env, 'init', '-q', '-b', 'main', fixture);
        writeFileSync(path.join(fixture, 'a.txt'), 'a\n');
        run(fixture, env, 'add', 'a.txt');
        run(fixture, env, 'commit', '-q', '-m', 'fixture');

        // On Windows git prints forward slashes and the long name of an 8.3 temp folder.
        expect(realpathSync.native(run(fixture, env, 'rev-parse', '--show-toplevel'))).toBe(realpathSync.native(fixture));
        expect(run(fixture, env, 'log', '--format=%an %s')).toBe('Test Author fixture');
        expect(run(decoy, isolatedGitEnv(), 'rev-parse', 'HEAD')).toBe(before);
    });

    test('follows the ambient repository without it, which is the hazard', () => {
        const fixture = path.join(root, 'fixture');
        const ambient = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
        run(root, ambient, 'init', '-q', '-b', 'main', fixture);
        expect(run(fixture, ambient, 'rev-parse', '--git-dir')).toBe(path.join(decoy, '.git'));
    });

    test('leaves core.autocrlf to the repository, whatever the machine configures', () => {
        const machineConfig = path.join(root, 'machine-gitconfig');
        writeFileSync(machineConfig, '[core]\n\tautocrlf = true\n');
        process.env.GIT_CONFIG_GLOBAL = machineConfig;
        const committedBytes = (env) => {
            const fixture = path.join(root, `fixture-${Math.random().toString(36).slice(2)}`);
            run(root, env, 'init', '-q', '-b', 'main', fixture);
            writeFileSync(path.join(fixture, 'a.txt'), 'a\r\n');
            run(fixture, env, 'add', 'a.txt');
            return run(fixture, env, 'cat-file', '-s', ':a.txt');
        };

        // The machine's setting strips the \r from the committed blob; the isolated environment does not read it.
        expect(committedBytes({ ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined, GIT_COMMON_DIR: undefined, GIT_NAMESPACE: undefined })).toBe('2');
        expect(committedBytes(isolatedGitEnv())).toBe('3');

        const env = isolatedGitEnv();
        const fixture = path.join(root, 'own-config');
        run(root, env, 'init', '-q', '-b', 'main', fixture);
        run(fixture, env, 'config', 'core.autocrlf', 'true');
        expect(run(fixture, env, 'config', '--get', 'core.autocrlf')).toBe('true');
    });

    test('dropAmbientGitVariables clears the GIT_ variables of this process and puts them back', () => {
        const restore = dropAmbientGitVariables();
        expect(Object.keys(process.env).filter(name => name.toUpperCase().startsWith('GIT_'))).toEqual([]);
        restore();
        expect(process.env.GIT_DIR).toBe(path.join(decoy, '.git'));
        expect(process.env.GIT_AUTHOR_NAME).toBe('Ambient');
    });

    test('applies extra variables last and returns a new object each time', () => {
        const first = isolatedGitEnv({ GIT_AUTHOR_NAME: 'Someone', HOME: root });
        expect(first.GIT_AUTHOR_NAME).toBe('Someone');
        expect(first.HOME).toBe(root);
        expect(isolatedGitEnv()).not.toBe(first);
        expect(isolatedGitEnv().GIT_AUTHOR_NAME).toBe('Test Author');
    });
});

const testsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SPAWNS_GIT = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['"`]git\b|\bgit\(/;
const CHANGES_A_REPOSITORY = /['"`](?:init|clone|commit)['"`]|\bgit (?:init|clone|commit)\b/;
const ISOLATES = /\b(?:isolatedGitEnv|createGitEnv)\(/;

function testFiles(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return entry.name === 'node_modules' ? [] : testFiles(entryPath);
        }
        return entry.name.endsWith('.test.js') ? [entryPath] : [];
    });
}

describe('tests that create a repository', () => {
    test('start git with an environment that drops GIT_DIR and the other GIT_ variables', () => {
        const offenders = testFiles(testsDirectory)
            .filter(file => path.basename(file) !== 'isolated-git-env.test.js')
            .filter((file) => {
                const source = readFileSync(file, 'utf8');
                return SPAWNS_GIT.test(source) && CHANGES_A_REPOSITORY.test(source) && !ISOLATES.test(source);
            })
            .map(file => path.basename(file));
        expect(offenders).toEqual([]);
    });

    test('are found by the scan', () => {
        const found = testFiles(testsDirectory)
            .filter(file => SPAWNS_GIT.test(readFileSync(file, 'utf8')) && CHANGES_A_REPOSITORY.test(readFileSync(file, 'utf8')))
            .map(file => path.basename(file));
        expect(found).toEqual(expect.arrayContaining(['bootstrap-installer.test.js', 'server-plugin-manager.test.js', 'release-notes.test.js', 'android-smoke-fixtures.test.js']));
    });
});
