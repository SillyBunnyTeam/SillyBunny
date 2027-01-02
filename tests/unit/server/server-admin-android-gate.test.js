/* eslint-disable playwright/no-standalone-expect -- Jest test.each tables are not Playwright tests. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCAL_BRANCH = 'runtime/sillybunny-server';
const TRACKING_BRANCH = 'origin/staging';
const UPSTREAM = '0123456789abcdef0123456789abcdef01234567';
const RELEASE_UPSTREAM = '2222222222222222222222222222222222222222';
const LOCAL_BRANCH_COMMIT = '3333333333333333333333333333333333333333';
const MOVED_UPSTREAM = 'fedcba9876543210fedcba9876543210fedcba98';
const STASH_SHA = '5555555555555555555555555555555555555555';
const OTHER_STASH_SHA = '7777777777777777777777777777777777777777';
const STASH_SUBJECT = 'On main: SillyBunny auto-stash before update';
const ENV_KEYS = [
    'SILLYBUNNY_ANDROID_APP',
    'SILLYBUNNY_ANDROID_APP_VERSION_CODE',
    'SILLYBUNNY_ANDROID_STATUS_DIR',
    'SILLYTAVERN_AUTOSTASHBEFOREPULL',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
const tempDirectories = [];
const blockedVersions = [
    { reason: 'newer', value: '2\n', required: 2 },
    { reason: 'missing', value: new Error('missing minimum version file'), required: null },
    { reason: 'invalid', value: '1.5\n', required: null },
];
const branchSwitchPaths = [
    {
        branch: LOCAL_BRANCH,
        rawCalls: [
            [['checkout', '-B', LOCAL_BRANCH, 'origin/release']],
            [['branch', '--set-upstream-to=origin/release', LOCAL_BRANCH]],
        ],
        apkRawCalls: [
            [['checkout', '-B', LOCAL_BRANCH, RELEASE_UPSTREAM]],
            [['branch', '--set-upstream-to=origin/release', LOCAL_BRANCH]],
        ],
        checkoutCalls: [],
        apkCheckoutCalls: [],
    },
    {
        branch: 'staging',
        rawCalls: [],
        apkRawCalls: [
            [['checkout', '-b', 'release', RELEASE_UPSTREAM]],
            [['branch', '--set-upstream-to=origin/release', 'release']],
        ],
        checkoutCalls: [[['release', '--']]],
        apkCheckoutCalls: [],
    },
];
let fixture;
let configDirectory;
let invalidateVersionCache;
let router;
let installUpdateDependencies;
let resetGitRunGateForTests;

function createRepository({ branch = LOCAL_BRANCH, dirty = false, required = '2\n' } = {}) {
    const state = {
        branch,
        dirty,
        ahead: 0,
        behind: 1,
        commit: '1111111111111111111111111111111111111111',
        trackingBranch: TRACKING_BRANCH,
        refs: {
            [TRACKING_BRANCH]: UPSTREAM,
            'origin/release': RELEASE_UPSTREAM,
            'fork/release': RELEASE_UPSTREAM,
            release: RELEASE_UPSTREAM,
            'local-only': UPSTREAM,
        },
        minimumVersions: {
            [UPSTREAM]: required,
            [RELEASE_UPSTREAM]: required,
            [MOVED_UPSTREAM]: '2\n',
        },
        onMinimumRead: null,
        remoteBranches: ['origin/HEAD', 'origin/staging', 'origin/release'],
        remoteBranchesAfterFetch: null,
        stashed: false,
        stashPopError: null,
        stashSavesNothing: false,
        stashMissing: false,
        dropError: null,
        stashTop: null,
        droppedSha: null,
        storeError: null,
        conflictedPaths: [],
        discardedPaths: null,
        resetError: null,
    };
    function resolveCommit(ref) {
        if (ref === 'HEAD') {
            return state.commit;
        }
        if (/^[a-f0-9]{40}$/.test(ref)) {
            return ref;
        }
        const commit = state.refs[ref];
        if (!commit) {
            throw new Error(`Unknown ref: ${ref}`);
        }
        return commit;
    }
    const git = {
        checkIsRepo: jest.fn(async () => true),
        status: jest.fn(async () => {
            const files = state.dirty ? [{ path: 'local-notes.txt', index: '?', working_dir: '?' }] : [];
            return { files, isClean: () => files.length === 0 };
        }),
        fetch: jest.fn(async () => {
            if (state.remoteBranchesAfterFetch) {
                state.remoteBranches = state.remoteBranchesAfterFetch;
            }
        }),
        branch: jest.fn(async () => ({ branches: Object.fromEntries(state.remoteBranches.map(branch => [branch, {}])) })),
        revparse: jest.fn(async args => {
            if (args[0] === '-q' && args[1] === '--verify') {
                if (args[2] === 'stash@{0}') {
                    return state.stashed && !state.stashMissing ? (state.stashTop ?? STASH_SHA) : '';
                }
                return state.stashed && args[2] === 'refs/stash' ? STASH_SHA : '';
            }
            if (args[0] === '--verify' && args[1] === '--quiet') {
                return resolveCommit(args[2]);
            }
            if (args[0] === '--abbrev-ref') {
                return args[1] === 'HEAD' ? state.branch : state.trackingBranch;
            }
            if (args[0] === '--short') {
                return resolveCommit(args[1]).slice(0, 7);
            }
            if (args[0] === '--verify') {
                return resolveCommit(args[1]);
            }
            if (args.length === 1) {
                return resolveCommit(args[0]);
            }
            throw new Error(`Unexpected revparse: ${JSON.stringify(args)}`);
        }),
        show: jest.fn(async args => {
            if (args.length === 1 && args[0].endsWith(':android/min-app-version')) {
                // Ref movement must not change a minimum read addressed by an immutable commit.
                state.onMinimumRead?.();
                const commit = resolveCommit(args[0].slice(0, -':android/min-app-version'.length));
                const value = state.minimumVersions[commit];
                if (value instanceof Error) {
                    throw value;
                }
                if (value === undefined) {
                    throw new Error(`Missing minimum version at ${commit}`);
                }
                return value;
            }
            throw new Error(`Unexpected show: ${JSON.stringify(args)}`);
        }),
        raw: jest.fn(async args => {
            switch (args[0]) {
                case 'diff-tree':
                    return '';
                case 'log':
                    return 'On main: WIP of another process\n';
                case 'ls-tree': {
                    if (args[1] === '-z') {
                        return state.conflictedPaths.map(conflictedPath => `${conflictedPath}\0`).join('');
                    }
                    const commit = resolveCommit(args[2]);
                    if (state.lsTreePresent?.[commit] !== undefined) {
                        return state.lsTreePresent[commit] ? 'android/min-app-version\n' : '';
                    }
                    const value = state.minimumVersions[commit];
                    if (value === undefined || value instanceof Error) {
                        return '';
                    }
                    return 'android/min-app-version\n';
                }
                case 'rev-list':
                    return `${state.ahead}\t${state.behind}\n`;
                case 'diff':
                    return state.conflictedPaths.map(conflictedPath => `${conflictedPath}\0`).join('');
                case 'cat-file':
                    return '';
                case 'status':
                    return '';
                case 'reset':
                    if (state.resetError) {
                        throw state.resetError;
                    }
                    state.conflictedPaths = [];
                    return '';
                case 'merge':
                    state.commit = resolveCommit(args[2]);
                    state.behind = state.commit === resolveCommit(state.trackingBranch) ? 0 : 1;
                    return '';
                case 'checkout':
                    if (args[1] === 'HEAD') {
                        state.discardedPaths = args.slice(3);
                        return '';
                    }
                    if (args[1] === '--detach') {
                        state.branch = 'HEAD';
                        state.commit = resolveCommit(args[2]);
                    } else {
                        state.branch = args[2];
                        state.commit = resolveCommit(args[3]);
                    }
                    return '';
                case 'branch':
                    state.trackingBranch = args[1].replace('--set-upstream-to=', '');
                    return '';
                default:
                    throw new Error(`Unexpected raw git call: ${JSON.stringify(args)}`);
            }
        }),
        checkout: jest.fn(async args => {
            const [branch] = args;
            state.branch = branch;
            state.commit = resolveCommit(branch);
        }),
        stash: jest.fn(async args => {
            if (args[0] === 'push') {
                state.stashed = !state.stashSavesNothing;
                state.dirty = state.stashSavesNothing;
                return '';
            }
            if (args[0] === 'apply' && args[1] === STASH_SHA && state.stashed) {
                if (state.stashPopError) {
                    throw state.stashPopError;
                }
                state.dirty = true;
                return '';
            }
            if (args[0] === 'list') {
                return state.stashed && !state.stashMissing ? `${STASH_SHA}\t${STASH_SUBJECT}\n` : '';
            }
            if (args[0] === 'drop' && args[1] === 'stash@{0}' && state.stashed) {
                if (state.dropError) {
                    throw state.dropError;
                }
                if (state.droppedSha) {
                    return `Dropped refs/stash@{0} (${state.droppedSha})\n`;
                }
                state.stashed = false;
                return `Dropped refs/stash@{0} (${STASH_SHA})\n`;
            }
            if (args[0] === 'store') {
                if (state.storeError) {
                    throw state.storeError;
                }
                return '';
            }
            throw new Error(`Unexpected stash: ${JSON.stringify(args)}`);
        }),
    };
    return { git, state, resolveCommit };
}

const gitFactory = jest.fn(() => fixture.git);
const execFile = jest.fn((file, args, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    if (file !== 'git') {
        throw new Error(`Unexpected execFile: ${file}`);
    }
    try {
        if (args[0] === 'show') {
            cb(null, `${fixture.state.commit.slice(0, 7)}\n2026-10-20 12:00:00 +0000\n${fixture.state.commit}\n`, '');
            return;
        }
        if (args[0] === 'rev-parse' && args[1] === '@{u}') {
            cb(null, `${fixture.resolveCommit(fixture.state.trackingBranch)}\n`, '');
            return;
        }
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
            cb(null, `${fixture.state.branch}\n`, '');
            return;
        }
        cb(new Error(`Unexpected git execFile args: ${JSON.stringify(args)}`));
    } catch (error) {
        cb(error);
    }
});
const spawn = jest.fn(() => { throw new Error('Unexpected child process spawn'); });
const requestGracefulExit = jest.fn();

await jest.unstable_mockModule('simple-git', () => ({
    default: gitFactory,
    simpleGit: gitFactory,
    CheckRepoActions: { IS_REPO_ROOT: 'IS_REPO_ROOT' },
}));
await jest.unstable_mockModule('command-exists', () => ({ sync: command => command === 'git' }));
await jest.unstable_mockModule('node:child_process', () => ({ ...childProcess, execFile, spawn }));
await jest.unstable_mockModule('../../../src/shutdown.js', () => ({ requestGracefulExit }));

beforeAll(async () => {
    configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-admin-android-config-'));
    const configPath = path.join(configDirectory, 'config.yaml');
    fs.writeFileSync(configPath, 'autoStashBeforePull: true\n');
    const utilModule = await import('../../../src/util.js');
    ({ invalidateVersionCache } = utilModule);
    utilModule.setConfigFilePath(configPath);
    ({ router } = await import('../../../src/endpoints/server-admin.js'));
    ({ installUpdateDependencies, resetGitRunGateForTests } = await import('../../../src/server-admin-updater.js'));
});

beforeEach(() => {
    resetGitRunGateForTests();
    jest.clearAllMocks();
    invalidateVersionCache();
    for (const key of ENV_KEYS) {
        delete process.env[key];
    }
    process.env.SILLYBUNNY_ANDROID_APP = '1';
    process.env.SILLYBUNNY_ANDROID_APP_VERSION_CODE = '1';
    fixture = createRepository();
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
        if (originalEnv[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = originalEnv[key];
        }
    }
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

afterAll(() => {
    fs.rmSync(configDirectory, { recursive: true, force: true });
});

async function invoke(routePath, body = {}, { prepare } = {}) {
    const route = router.stack.find(layer => layer.route?.path === routePath && layer.route.methods.post)?.route;
    if (!route) {
        throw new Error(`Missing POST handler: ${routePath}`);
    }
    const response = new EventEmitter();
    response.statusCode = 200;
    response.status = function (code) { this.statusCode = code; return this; };
    // A real finish event starts the restart timer; JSON here only records the response.
    response.json = function (value) { this.body = value; return this; };
    prepare?.(response);
    await route.stack.at(-1).handle({ body }, response);
    expect(spawn).not.toHaveBeenCalled();
    expect(requestGracefulExit).not.toHaveBeenCalled();
    return response;
}

// Reads of the stash refs belong to the auto-stash and are checked in the call-order tests, not in the route's own git reads.
function getRevparseCalls() {
    return fixture.git.revparse.mock.calls.filter(([args]) => !(args[0] === '-q' && args[1] === '--verify'));
}

function getRevparseOrders() {
    return fixture.git.revparse.mock.calls
        .map(([args], index) => ({ args, order: fixture.git.revparse.mock.invocationCallOrder[index] }))
        .filter(({ args }) => !(args[0] === '-q' && args[1] === '--verify'))
        .map(({ order }) => order);
}

// RESTART_RESPONSE_DELAY_MS in src/endpoints/server-admin.js is 200 ms.
function waitForRestartDelay() {
    return new Promise(resolve => setTimeout(resolve, 300));
}

function getMutationRawCalls() {
    return fixture.git.raw.mock.calls.filter(([args]) => args[0] !== 'rev-list' && args[0] !== 'ls-tree' && args[0] !== 'diff' && args[0] !== 'status' && args[0] !== 'diff-tree' && args[0] !== 'log');
}

function getFirstMutationRawOrder() {
    const index = fixture.git.raw.mock.calls.findIndex(([args]) => args[0] !== 'rev-list' && args[0] !== 'ls-tree' && args[0] !== 'diff' && args[0] !== 'status' && args[0] !== 'diff-tree' && args[0] !== 'log');
    return index >= 0 ? fixture.git.raw.mock.invocationCallOrder[index] : undefined;
}

function expectNoCheckoutOrMerge() {
    expect(fixture.git.checkout).not.toHaveBeenCalled();
    expect(getMutationRawCalls()).toEqual([]);
}

function expectStashRoundTrip({ restored = true } = {}) {
    const expectedNames = restored ? ['push', 'apply', 'list', 'drop'] : ['push', 'apply'];
    expect(fixture.git.stash.mock.calls.map(([args]) => args[0])).toEqual(expectedNames);
    expect(fixture.git.stash).toHaveBeenNthCalledWith(1, ['push', '-u', '-m', expect.any(String)]);
    expect(fixture.git.stash).toHaveBeenNthCalledWith(2, ['apply', STASH_SHA]);
    if (restored) {
        expect(fixture.git.stash).toHaveBeenNthCalledWith(4, ['drop', 'stash@{0}']);
    }
}

function expectPinnedMinimumRead(ref, commit) {
    const resolutionIndex = fixture.git.revparse.mock.calls.findIndex(([args]) => args.length === 1 && args[0] === ref);
    expect(resolutionIndex).toBeGreaterThanOrEqual(0);
    const resolutionOrder = fixture.git.revparse.mock.invocationCallOrder[resolutionIndex];
    const lsTreeIndex = fixture.git.raw.mock.calls.findIndex(([args]) => args[0] === 'ls-tree');
    expect(lsTreeIndex).toBeGreaterThanOrEqual(0);
    expect(fixture.git.raw.mock.calls[lsTreeIndex]).toEqual([['ls-tree', '--name-only', commit, '--', 'android/min-app-version']]);
    const lsTreeOrder = fixture.git.raw.mock.invocationCallOrder[lsTreeIndex];
    expect(resolutionOrder).toBeLessThan(lsTreeOrder);
    const minimumReadIndex = fixture.git.show.mock.calls.findIndex(([args]) => args[0] !== '-s');
    if (minimumReadIndex >= 0) {
        expect(fixture.git.show.mock.calls.filter(([args]) => args[0] !== '-s')).toEqual([[[`${commit}:android/min-app-version`]]]);
        const minimumReadOrder = fixture.git.show.mock.invocationCallOrder[minimumReadIndex];
        expect(lsTreeOrder).toBeLessThan(minimumReadOrder);
        return { resolutionOrder, minimumReadOrder };
    }
    return { resolutionOrder, minimumReadOrder: lsTreeOrder };
}

function getGitCalls() {
    return Object.entries(fixture.git)
        .flatMap(([method, mock]) => mock.mock.calls.map((args, index) => ({ order: mock.mock.invocationCallOrder[index], call: [method, ...args] })))
        .sort((left, right) => left.order - right.order)
        .map(({ call }) => call);
}

function enableStatusFile() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-admin-android-status-'));
    tempDirectories.push(directory);
    process.env.SILLYBUNNY_ANDROID_STATUS_DIR = directory;
    return path.join(directory, 'update-blocked.json');
}

describe('server admin Android update gate', () => {
    test.each(blockedVersions)('/update blocks $reason and restores auto-stashed changes', async ({ value, required, reason }) => {
        fixture = createRepository({ dirty: true, required: value });

        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({
            error: 'This SillyBunny update requires a newer version of the Android app. Update the SillyBunny APK first, and try again.',
            code: 'android_app_update_required',
            required,
            installed: 1,
            reason,
            repository: { branch: LOCAL_BRANCH, trackingBranch: TRACKING_BRANCH, hasLocalChanges: true },
            stashed: true,
            stashPopWarning: null,
        });
        const { resolutionOrder, minimumReadOrder } = expectPinnedMinimumRead(TRACKING_BRANCH, UPSTREAM);
        expect(fixture.git.fetch).toHaveBeenCalledTimes(2);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.fetch.mock.invocationCallOrder[1]);
        expectNoCheckoutOrMerge();
        expectStashRoundTrip();
        expect(fixture.git.stash.mock.invocationCallOrder[1]).toBeGreaterThan(minimumReadOrder);
        expect(fixture.state.dirty).toBe(true);
        expect(fixture.state.stashed).toBe(false);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/update blocks a clean checkout without trying to pop an existing stash', async () => {
        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({ code: 'android_app_update_required', stashed: false, stashPopWarning: null });
        expect(fixture.git.stash).not.toHaveBeenCalled();
        expectNoCheckoutOrMerge();
    });

    test('/update keeps the gate response and warning when stash pop fails', async () => {
        fixture.state.dirty = true;
        fixture.state.stashPopError = new Error('stash conflict');

        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({
            error: 'This SillyBunny update requires a newer version of the Android app. Update the SillyBunny APK first, and try again.',
            code: 'android_app_update_required',
            stashed: true,
            stashPopWarning: expect.stringContaining('stash conflict'),
        });
        expectStashRoundTrip({ restored: false });
        expect(fixture.state.stashed).toBe(true);
        expectNoCheckoutOrMerge();
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/update records the current local branch rather than its display or upstream name', async () => {
        const statusPath = enableStatusFile();

        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body.repository).toMatchObject({ branch: LOCAL_BRANCH, displayBranch: 'staging' });
        expect(JSON.parse(fs.readFileSync(statusPath, 'utf8'))).toEqual({
            required: 2, installed: 1, reason: 'newer', upstream: UPSTREAM, branch: LOCAL_BRANCH,
        });
    });

    test('/update records the checked SHA even when the tracking ref moves during the minimum read', async () => {
        const statusPath = enableStatusFile();
        fixture.state.minimumVersions[MOVED_UPSTREAM] = '1\n';
        fixture.state.onMinimumRead = () => { fixture.state.refs[TRACKING_BRANCH] = MOVED_UPSTREAM; };

        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({ code: 'android_app_update_required', required: 2, reason: 'newer' });
        expectPinnedMinimumRead(TRACKING_BRANCH, UPSTREAM);
        expect(fixture.state.refs[TRACKING_BRANCH]).toBe(MOVED_UPSTREAM);
        expect(fixture.git.revparse.mock.calls.filter(([args]) => args.length === 1)).toEqual([[[TRACKING_BRANCH]]]);
        expect(fs.readFileSync(statusPath, 'utf8')).toBe(`{"required":2,"installed":1,"reason":"newer","upstream":"${UPSTREAM}","branch":"${LOCAL_BRANCH}"}\n`);
        expectNoCheckoutOrMerge();
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/update blocks an unresolved ref without reading a minimum and restores its auto-stash', async () => {
        const statusPath = enableStatusFile();
        fixture = createRepository({ dirty: true, required: '1\n' });
        delete fixture.state.refs[TRACKING_BRANCH];

        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({
            error: 'This SillyBunny update requires a newer version of the Android app. Update the SillyBunny APK first, and try again.', code: 'android_app_update_required', required: null, installed: 1, reason: 'missing',
            repository: { branch: LOCAL_BRANCH, trackingBranch: TRACKING_BRANCH }, stashed: true, stashPopWarning: null,
        });
        expect(fixture.git.revparse.mock.calls.filter(([args]) => args.length === 1)).toEqual([[[TRACKING_BRANCH]]]);
        const resolutionIndex = fixture.git.revparse.mock.calls.findIndex(([args]) => args.length === 1);
        expect(fixture.git.revparse.mock.invocationCallOrder[resolutionIndex]).toBeGreaterThan(fixture.git.fetch.mock.invocationCallOrder[1]);
        expect(fixture.git.show).not.toHaveBeenCalled();
        expect(fs.readFileSync(statusPath, 'utf8')).toBe(`{"required":null,"installed":1,"reason":"missing","upstream":null,"branch":"${LOCAL_BRANCH}"}\n`);
        expectNoCheckoutOrMerge();
        expectStashRoundTrip();
        expect(fixture.git.stash.mock.invocationCallOrder[1]).toBeGreaterThan(fixture.git.revparse.mock.invocationCallOrder[resolutionIndex]);
        expect(fixture.state.dirty).toBe(true);
        expect(fixture.state.stashed).toBe(false);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test.each(['0\n', '1\n'])('/update continues the existing merge and stash flow for allowed minimum %j', async required => {
        fixture = createRepository({ dirty: true, required });

        const response = await invoke('/update');

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ updated: true, restarting: true, stashed: true, stashPopWarning: null, install: null });
        expect(fixture.git.raw).toHaveBeenCalledWith(['merge', '--ff-only', UPSTREAM]);
        const { resolutionOrder, minimumReadOrder } = expectPinnedMinimumRead(TRACKING_BRANCH, UPSTREAM);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.fetch.mock.invocationCallOrder[1]);
        const mergeIndex = fixture.git.raw.mock.calls.findIndex(([args]) => args[0] === 'merge');
        expect(minimumReadOrder).toBeLessThan(fixture.git.raw.mock.invocationCallOrder[mergeIndex]);
        expect(fixture.state.commit).toBe(UPSTREAM);
        expectStashRoundTrip();
        expect(response.listenerCount('finish')).toBe(1);
    });

    test('/update merges only the checked SHA when the tracking ref moves to a newer minimum during the read', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.onMinimumRead = () => { fixture.state.refs[TRACKING_BRANCH] = MOVED_UPSTREAM; };

        const response = await invoke('/update');

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({
            updated: true, stashed: true, stashPopWarning: null,
            repository: { currentCommit: UPSTREAM.slice(0, 7), remoteCommit: MOVED_UPSTREAM.slice(0, 7), behind: 1 },
            version: { gitRevision: UPSTREAM.slice(0, 7), isLatest: false },
        });
        const { resolutionOrder, minimumReadOrder } = expectPinnedMinimumRead(TRACKING_BRANCH, UPSTREAM);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.fetch.mock.invocationCallOrder[1]);
        expect(fixture.git.raw.mock.calls.filter(([args]) => args[0] === 'merge')).toEqual([[['merge', '--ff-only', UPSTREAM]]]);
        const mergeIndex = fixture.git.raw.mock.calls.findIndex(([args]) => args[0] === 'merge');
        expect(minimumReadOrder).toBeLessThan(fixture.git.raw.mock.invocationCallOrder[mergeIndex]);
        expect(fixture.state.refs[TRACKING_BRANCH]).toBe(MOVED_UPSTREAM);
        expect(fixture.state.commit).toBe(UPSTREAM);
        expectStashRoundTrip();
        expect(response.listenerCount('finish')).toBe(1);
    });

    test('/update pops its auto-stash once when a step after the merge fails', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        const readStatus = fixture.git.status.getMockImplementation();
        fixture.git.status.mockImplementation(async () => {
            if (fixture.git.raw.mock.calls.some(([args]) => args[0] === 'merge')) {
                throw new Error('status failed after the merge');
            }
            return readStatus();
        });

        const response = await invoke('/update');

        expect(response.statusCode).toBe(500);
        expect(response.body).toEqual({ error: 'status failed after the merge', stashed: true, stashRestored: true, stashId: STASH_SHA, stashPopWarning: null });
        expect(fixture.git.raw.mock.calls.filter(([args]) => args[0] === 'merge')).toHaveLength(1);
        expectStashRoundTrip();
        expect(fixture.state.stashed).toBe(false);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/update keeps the warning of a failed pop when a later step fails', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.stashPopError = new Error('stash conflict');
        const readStatus = fixture.git.status.getMockImplementation();
        fixture.git.status.mockImplementation(async () => {
            if (fixture.git.raw.mock.calls.some(([args]) => args[0] === 'merge')) {
                throw new Error('status failed after the merge');
            }
            return readStatus();
        });

        const response = await invoke('/update');

        expect(response.statusCode).toBe(500);
        expect(response.body).toEqual({
            error: 'status failed after the merge',
            stashed: true,
            stashRestored: false, stashId: STASH_SHA, stashPopWarning: expect.stringContaining('after update: stash conflict'),
        });
        expectStashRoundTrip({ restored: false });
        expect(fixture.state.stashed).toBe(true);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/update pops its auto-stash once in catch when the merge fails', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        const runRaw = fixture.git.raw.getMockImplementation();
        fixture.git.raw.mockImplementation(async args => {
            if (args[0] === 'merge') {
                throw new Error('merge failed before post-merge pop');
            }
            return runRaw(args);
        });

        const response = await invoke('/update');

        expect(response.statusCode).toBe(500);
        expect(response.body).toEqual({ error: 'merge failed before post-merge pop', stashed: true, stashRestored: true, stashId: STASH_SHA, stashPopWarning: null });
        expectStashRoundTrip();
        expect(fixture.state.stashed).toBe(false);
        expect(fixture.state.dirty).toBe(true);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test.each([undefined, '0', 'true'])('/update preserves non-APK git reads when mode is %j', async mode => {
        if (mode === undefined) {
            delete process.env.SILLYBUNNY_ANDROID_APP;
        } else {
            process.env.SILLYBUNNY_ANDROID_APP = mode;
        }
        fixture.state.dirty = true;

        const response = await invoke('/update');

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ updated: true, stashed: true, install: null });
        expect(fixture.git.show).not.toHaveBeenCalled();
        expect(getRevparseCalls()).toHaveLength(8);
        expect(fixture.git.revparse.mock.calls.filter(([args]) => args.length === 1)).toEqual([]);
        expect(fixture.git.raw.mock.calls.filter(([args]) => args[0] !== 'rev-list' && args[0] !== 'diff' && args[0] !== 'status')).toEqual([[['merge', '--ff-only', TRACKING_BRANCH]]]);
        expectStashRoundTrip();
        expect(getGitCalls()).toEqual([
            ['checkIsRepo'],
            ['revparse', ['--abbrev-ref', 'HEAD']],
            ['revparse', ['--short', 'HEAD']],
            ['status'],
            ['revparse', ['--abbrev-ref', '@{u}']],
            ['fetch'],
            ['raw', ['rev-list', '--left-right', '--count', `HEAD...${TRACKING_BRANCH}`]],
            ['revparse', ['--short', TRACKING_BRANCH]],
            ['revparse', ['-q', '--verify', 'refs/stash']],
            ['stash', ['push', '-u', '-m', 'SillyBunny auto-stash before update']],
            ['revparse', ['-q', '--verify', 'refs/stash']],
            ['fetch'],
            ['raw', ['merge', '--ff-only', TRACKING_BRANCH]],
            ['raw', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']],
            ['stash', ['apply', STASH_SHA]],
            ['raw', ['diff', '--name-only', '--no-renames', '--diff-filter=U', '-z']],
            ['stash', ['list', '--format=%H%x09%gs']],
            ['revparse', ['-q', '--verify', 'stash@{0}']],
            ['stash', ['drop', 'stash@{0}']],
            ['checkIsRepo'],
            ['revparse', ['--abbrev-ref', 'HEAD']],
            ['revparse', ['--short', 'HEAD']],
            ['status'],
            ['revparse', ['--abbrev-ref', '@{u}']],
            ['fetch'],
            ['raw', ['rev-list', '--left-right', '--count', `HEAD...${TRACKING_BRANCH}`]],
            ['revparse', ['--short', TRACKING_BRANCH]],
        ]);
    });

    test.each([
        { ahead: 0, behind: 0, status: 200 },
        { ahead: 1, behind: 1, status: 409 },
    ])('/update leaves its existing early stop intact at $ahead ahead and $behind behind', async ({ ahead, behind, status }) => {
        Object.assign(fixture.state, { ahead, behind, dirty: true });

        const response = await invoke('/update');

        expect(response.statusCode).toBe(status);
        expect(response.body).toMatchObject({ stashed: true, stashPopWarning: null });
        expect(fixture.git.show).not.toHaveBeenCalled();
        expectStashRoundTrip();
        expectNoCheckoutOrMerge();
    });
});

describe('server admin Android branch-switch gate', () => {
    test.each([
        ...blockedVersions.map(version => ({ ...version, branch: LOCAL_BRANCH })),
        { reason: 'newer', value: '2\n', required: 2, branch: 'staging' },
    ])('/switch-branch blocks $reason from $branch before either checkout path', async ({ value, required, reason, branch }) => {
        fixture = createRepository({ branch, dirty: true, required: value });

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body).toEqual({
            error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.', code: 'android_app_update_required', required, installed: 1, reason, branch: 'release', stashed: true, stashRestored: true, stashId: STASH_SHA, stashPopWarning: null,
        });
        const { resolutionOrder, minimumReadOrder } = expectPinnedMinimumRead('origin/release', RELEASE_UPSTREAM);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.branch.mock.invocationCallOrder[0]);
        expectNoCheckoutOrMerge();
        expectStashRoundTrip();
        expect(fixture.git.stash.mock.invocationCallOrder[1]).toBeGreaterThan(minimumReadOrder);
        expect(fixture.state.branch).toBe(branch);
        expect(fixture.state.dirty).toBe(true);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/switch-branch does not pop a stash when the checkout was clean', async () => {
        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({ code: 'android_app_update_required', stashed: false, stashPopWarning: null });
        expect(fixture.git.stash).not.toHaveBeenCalled();
        expectNoCheckoutOrMerge();
    });

    test('/switch-branch keeps the gate response and warning when stash pop fails', async () => {
        fixture.state.dirty = true;
        fixture.state.stashPopError = new Error('stash conflict');

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({
            error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.',
            code: 'android_app_update_required',
            reason: 'newer',
            branch: 'release',
            stashed: true,
            stashPopWarning: expect.stringContaining('stash conflict'),
        });
        expectStashRoundTrip({ restored: false });
        expect(fixture.state.stashed).toBe(true);
        expectNoCheckoutOrMerge();
        expect(response.listenerCount('finish')).toBe(0);
    });

    test.each(branchSwitchPaths)('/switch-branch continues its allowed checkout path from $branch', async ({ branch, apkRawCalls, apkCheckoutCalls }) => {
        fixture = createRepository({ branch, dirty: true, required: '1\n' });

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ ok: true, branch: 'release', stashed: true, stashRestored: true, stashPopWarning: null, restarting: true });
        const { minimumReadOrder } = expectPinnedMinimumRead('origin/release', RELEASE_UPSTREAM);
        expect(getMutationRawCalls()).toEqual(apkRawCalls);
        expect(fixture.git.checkout.mock.calls).toEqual(apkCheckoutCalls);
        const checkoutOrder = getFirstMutationRawOrder() ?? fixture.git.checkout.mock.invocationCallOrder[0];
        expect(minimumReadOrder).toBeLessThan(checkoutOrder);
        expect(fixture.state.commit).toBe(RELEASE_UPSTREAM);
        expectStashRoundTrip();
        expect(response.listenerCount('finish')).toBe(1);
    });

    test('/switch-branch checks out only the checked SHA when the remote ref moves during the minimum read', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.onMinimumRead = () => { fixture.state.refs['origin/release'] = MOVED_UPSTREAM; };

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ ok: true, branch: 'release', stashed: true, stashRestored: true, stashPopWarning: null, restarting: true });
        const { minimumReadOrder } = expectPinnedMinimumRead('origin/release', RELEASE_UPSTREAM);
        expect(getRevparseCalls()).toEqual([[['--abbrev-ref', 'HEAD']], [['origin/release']]]);
        expect(getMutationRawCalls()).toEqual([
            [['checkout', '-B', LOCAL_BRANCH, RELEASE_UPSTREAM]],
            [['branch', '--set-upstream-to=origin/release', LOCAL_BRANCH]],
        ]);
        expect(minimumReadOrder).toBeLessThan(getFirstMutationRawOrder());
        expect(fixture.git.checkout).not.toHaveBeenCalled();
        expect(fixture.state.refs['origin/release']).toBe(MOVED_UPSTREAM);
        expect(fixture.state.commit).toBe(RELEASE_UPSTREAM);
        expect(fixture.state.branch).toBe(LOCAL_BRANCH);
        expect(fixture.state.trackingBranch).toBe('origin/release');
        expectStashRoundTrip();
        expect(response.listenerCount('finish')).toBe(1);
    });

    test.each(branchSwitchPaths)('/switch-branch preserves non-APK git reads from $branch', async ({ branch, rawCalls, checkoutCalls }) => {
        delete process.env.SILLYBUNNY_ANDROID_APP;
        fixture = createRepository({ branch, dirty: true });

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ ok: true, stashed: true, stashRestored: true });
        expect(fixture.git.show).not.toHaveBeenCalled();
        expect(getRevparseCalls()).toEqual([[['--abbrev-ref', 'HEAD']]]);
        expect(fixture.git.fetch).not.toHaveBeenCalled();
        expect(fixture.git.raw.mock.calls.filter(([args]) => args[0] !== 'status' && args[0] !== 'diff')).toEqual(rawCalls);
        expect(fixture.git.checkout.mock.calls).toEqual(checkoutCalls);
        expectStashRoundTrip();
        expect(getGitCalls()).toEqual([
            ['checkIsRepo'],
            ['status'],
            ['revparse', ['-q', '--verify', 'refs/stash']],
            ['stash', ['push', '-u', '-m', 'Auto-stash before switching to release']],
            ['revparse', ['-q', '--verify', 'refs/stash']],
            ['branch', ['-r']],
            ['revparse', ['--abbrev-ref', 'HEAD']],
            ...rawCalls.map(([args]) => ['raw', args]),
            ...checkoutCalls.map(([checkoutBranch]) => ['checkout', checkoutBranch]),
            ['raw', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']],
            ['stash', ['apply', STASH_SHA]],
            ['raw', ['diff', '--name-only', '--no-renames', '--diff-filter=U', '-z']],
            ['stash', ['list', '--format=%H%x09%gs']],
            ['revparse', ['-q', '--verify', 'stash@{0}']],
            ['stash', ['drop', 'stash@{0}']],
        ]);
    });

    test.each([
        { branch: 'release', remote: 'origin/release' },
        { branch: 'fork/release', remote: 'fork/release' },
    ])('/switch-branch checks $remote resolved after the fallback fetch', async ({ branch, remote }) => {
        fixture.state.dirty = true;
        fixture.state.remoteBranches = ['origin/staging'];
        fixture.state.remoteBranchesAfterFetch = ['origin/staging', remote];

        const response = await invoke('/switch-branch', { branch, autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body.code).toBe('android_app_update_required');
        expect(fixture.git.fetch).toHaveBeenCalledWith(['--all', '--prune']);
        expect(fixture.git.branch).toHaveBeenCalledTimes(2);
        const { resolutionOrder } = expectPinnedMinimumRead(remote, RELEASE_UPSTREAM);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.branch.mock.invocationCallOrder[1]);
        expectStashRoundTrip();
        expectNoCheckoutOrMerge();
    });

    test('/switch-branch checks the requested local ref when no remote resolves', async () => {
        fixture.state.dirty = true;
        fixture.state.remoteBranches = ['origin/staging'];

        const response = await invoke('/switch-branch', { branch: 'local-only', autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({ code: 'android_app_update_required', branch: 'local-only' });
        expect(fixture.git.branch).toHaveBeenCalledTimes(2);
        const { resolutionOrder } = expectPinnedMinimumRead('local-only', UPSTREAM);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.branch.mock.invocationCallOrder[1]);
        expectStashRoundTrip();
        expectNoCheckoutOrMerge();
    });

    test('/switch-branch records the current local branch before changing it', async () => {
        const statusPath = enableStatusFile();

        const response = await invoke('/switch-branch', { branch: 'release' });

        expect(response.statusCode).toBe(409);
        expect(JSON.parse(fs.readFileSync(statusPath, 'utf8'))).toEqual({
            required: 2, installed: 1, reason: 'newer', upstream: RELEASE_UPSTREAM, branch: LOCAL_BRANCH,
        });
        expect(fixture.state.branch).toBe(LOCAL_BRANCH);
    });

    test('/switch-branch records the checked SHA when the remote ref moves during a blocked minimum read', async () => {
        const statusPath = enableStatusFile();
        fixture.state.minimumVersions[MOVED_UPSTREAM] = '1\n';
        fixture.state.onMinimumRead = () => { fixture.state.refs['origin/release'] = MOVED_UPSTREAM; };

        const response = await invoke('/switch-branch', { branch: 'release' });

        expect(response.statusCode).toBe(409);
        expect(response.body).toEqual({
            error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.', code: 'android_app_update_required', required: 2, installed: 1, reason: 'newer', branch: 'release', stashed: false, stashRestored: false, stashId: '', stashPopWarning: null,
        });
        expectPinnedMinimumRead('origin/release', RELEASE_UPSTREAM);
        expect(getRevparseCalls()).toEqual([[['--abbrev-ref', 'HEAD']], [['origin/release']]]);
        expect(fixture.state.refs['origin/release']).toBe(MOVED_UPSTREAM);
        expect(fs.readFileSync(statusPath, 'utf8')).toBe(`{"required":2,"installed":1,"reason":"newer","upstream":"${RELEASE_UPSTREAM}","branch":"${LOCAL_BRANCH}"}\n`);
        expectNoCheckoutOrMerge();
        expect(fixture.state.branch).toBe(LOCAL_BRANCH);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test.each(branchSwitchPaths)('/switch-branch blocks an unresolved ref from $branch without a minimum read and restores its auto-stash', async ({ branch }) => {
        const statusPath = enableStatusFile();
        fixture = createRepository({ branch, dirty: true, required: '1\n' });
        delete fixture.state.refs['origin/release'];

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body).toEqual({
            error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.', code: 'android_app_update_required', required: null, installed: 1, reason: 'missing', branch: 'release', stashed: true, stashRestored: true, stashId: STASH_SHA, stashPopWarning: null,
        });
        const expectedRevparse = branch === LOCAL_BRANCH
            ? [[['--abbrev-ref', 'HEAD']], [['origin/release']]]
            : [[['--abbrev-ref', 'HEAD']], [['--verify', 'refs/heads/release']], [['origin/release']]];
        expect(getRevparseCalls()).toEqual(expectedRevparse);
        const resolutionOrder = getRevparseOrders().at(-1);
        expect(resolutionOrder).toBeGreaterThan(fixture.git.branch.mock.invocationCallOrder[0]);
        expect(fixture.git.show).not.toHaveBeenCalled();
        expect(fs.readFileSync(statusPath, 'utf8')).toBe(`{"required":null,"installed":1,"reason":"missing","upstream":null,"branch":"${branch}"}\n`);
        expectNoCheckoutOrMerge();
        expectStashRoundTrip();
        expect(fixture.git.stash.mock.invocationCallOrder[1]).toBeGreaterThan(resolutionOrder);
        expect(fixture.state.branch).toBe(branch);
        expect(fixture.state.dirty).toBe(true);
        expect(fixture.state.stashed).toBe(false);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test.each([
        { currentBranch: 'staging', targetBranch: 'release', remoteRef: 'origin/release', localRequired: '2\n', expectedReason: 'newer', expectedRequired: 2 },
        { currentBranch: 'staging', targetBranch: 'release', remoteRef: 'origin/release', localRequired: new Error('missing minimum version file'), expectedReason: 'missing', expectedRequired: null },
        { currentBranch: 'release', targetBranch: 'staging', remoteRef: TRACKING_BRANCH, localRequired: '2\n', expectedReason: 'newer', expectedRequired: 2 },
    ])('/switch-branch from $currentBranch blocks an incompatible existing local branch $targetBranch ($expectedReason) even when $remoteRef passes', async ({
        currentBranch,
        targetBranch,
        localRequired,
        expectedReason,
        expectedRequired,
    }) => {
        const statusPath = enableStatusFile();
        fixture = createRepository({ branch: currentBranch, dirty: true, required: '1\n' });
        fixture.state.refs[`refs/heads/${targetBranch}`] = LOCAL_BRANCH_COMMIT;
        fixture.state.minimumVersions[LOCAL_BRANCH_COMMIT] = localRequired;

        const response = await invoke('/switch-branch', { branch: targetBranch, autoStash: true });

        expect(response.statusCode).toBe(409);
        expect(response.body).toEqual({
            error: 'This branch requires a newer version of the Android app. Update the SillyBunny APK first, and try switching branches again.',
            code: 'android_app_update_required',
            required: expectedRequired,
            installed: 1,
            reason: expectedReason,
            branch: targetBranch,
            stashed: true,
            stashRestored: true,
            stashId: STASH_SHA,
            stashPopWarning: null,
        });
        expectPinnedMinimumRead(`refs/heads/${targetBranch}`, LOCAL_BRANCH_COMMIT);
        expect(JSON.parse(fs.readFileSync(statusPath, 'utf8'))).toEqual({
            required: expectedRequired,
            installed: 1,
            reason: expectedReason,
            upstream: LOCAL_BRANCH_COMMIT,
            branch: currentBranch,
        });
        expectNoCheckoutOrMerge();
        expectStashRoundTrip();
        expect(fixture.state.branch).toBe(currentBranch);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test.each([
        { currentBranch: 'staging', targetBranch: 'release', remoteRef: 'origin/release', remoteCommit: RELEASE_UPSTREAM },
        { currentBranch: 'release', targetBranch: 'staging', remoteRef: TRACKING_BRANCH, remoteCommit: UPSTREAM },
    ])('/switch-branch from $currentBranch pins the checked SHA when $remoteRef moves during the minimum read', async ({
        currentBranch,
        targetBranch,
        remoteRef,
        remoteCommit,
    }) => {
        fixture = createRepository({ branch: currentBranch, dirty: true, required: '1\n' });
        fixture.state.onMinimumRead = () => { fixture.state.refs[remoteRef] = MOVED_UPSTREAM; };

        const response = await invoke('/switch-branch', { branch: targetBranch, autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ ok: true, branch: targetBranch, stashed: true, stashRestored: true, restarting: true });
        const { minimumReadOrder } = expectPinnedMinimumRead(remoteRef, remoteCommit);
        expect(getMutationRawCalls()).toEqual([
            [['checkout', '-b', targetBranch, remoteCommit]],
            [['branch', `--set-upstream-to=${remoteRef}`, targetBranch]],
        ]);
        expect(minimumReadOrder).toBeLessThan(getFirstMutationRawOrder());
        expect(fixture.git.checkout).not.toHaveBeenCalled();
        expect(fixture.state.refs[remoteRef]).toBe(MOVED_UPSTREAM);
        expect(fixture.state.commit).toBe(remoteCommit);
        expect(fixture.state.branch).toBe(targetBranch);
        expect(fixture.state.trackingBranch).toBe(remoteRef);
        expectStashRoundTrip();
        expect(response.listenerCount('finish')).toBe(1);
    });

    test('/switch-branch from staging pins an allowed existing local branch to its checked SHA when the local ref moves during the minimum read', async () => {
        fixture = createRepository({ branch: 'staging', dirty: true, required: '1\n' });
        fixture.state.refs['refs/heads/release'] = LOCAL_BRANCH_COMMIT;
        fixture.state.minimumVersions[LOCAL_BRANCH_COMMIT] = '1\n';
        fixture.state.onMinimumRead = () => { fixture.state.refs['refs/heads/release'] = MOVED_UPSTREAM; };

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({ ok: true, branch: 'release', stashed: true, stashRestored: true, stashPopWarning: null, restarting: true });
        const { minimumReadOrder } = expectPinnedMinimumRead('refs/heads/release', LOCAL_BRANCH_COMMIT);
        expect(getMutationRawCalls()).toEqual([
            [['checkout', '-B', 'release', LOCAL_BRANCH_COMMIT]],
        ]);
        expect(minimumReadOrder).toBeLessThan(getFirstMutationRawOrder());
        expect(fixture.git.checkout).not.toHaveBeenCalled();
        expect(fixture.state.refs['refs/heads/release']).toBe(MOVED_UPSTREAM);
        expect(fixture.state.commit).toBe(LOCAL_BRANCH_COMMIT);
        expect(fixture.state.branch).toBe('release');
        expectStashRoundTrip();
        expect(response.listenerCount('finish')).toBe(1);
    });

    test.each(['--help', '-B', 'bad..branch', 'branch@{0}', 'foo.lock'])('/switch-branch rejects unsafe branch name %j with 400 before touching git', async badBranch => {
        const statusPath = enableStatusFile();
        fixture = createRepository({ dirty: true, required: '1\n' });

        const response = await invoke('/switch-branch', { branch: badBranch, autoStash: true });

        expect(response.statusCode).toBe(400);
        expect(fixture.git.status).not.toHaveBeenCalled();
        expect(fixture.git.stash).not.toHaveBeenCalled();
        expect(fs.existsSync(statusPath)).toBe(false);
    });

    test('/switch-branch restores auto-stash when checkout throws', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        const origRaw = fixture.git.raw.getMockImplementation();
        fixture.git.raw.mockImplementation(async args => {
            if (args[0] === 'checkout') {
                throw new Error('checkout failed');
            }
            return origRaw(args);
        });

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(500);
        expect(response.body).toEqual({ error: 'checkout failed', stashed: true, stashRestored: true, stashId: STASH_SHA, stashPopWarning: null });
        expectStashRoundTrip();
        expect(fixture.state.stashed).toBe(false);
        expect(fixture.state.dirty).toBe(true);
    });

    test('/switch-branch returns stashPopWarning on 202 when restoring auto-stash fails', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.stashPopError = new Error('stash conflict');

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body).toMatchObject({
            ok: true,
            branch: 'release',
            stashed: true,
            stashRestored: false,
            stashPopWarning: expect.stringContaining('after switching branch: stash conflict'),
            restarting: true,
        });
        expectStashRoundTrip({ restored: false });
        expect(fixture.state.stashed).toBe(true);
        expect(response.listenerCount('finish')).toBe(1);
    });

    test('/switch-branch returns stashPopWarning on 500 when both checkout and stash pop fail', async () => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.stashPopError = new Error('stash conflict');
        const origRaw = fixture.git.raw.getMockImplementation();
        fixture.git.raw.mockImplementation(async args => {
            if (args[0] === 'checkout') {
                throw new Error('checkout failed');
            }
            return origRaw(args);
        });

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(500);
        expect(response.body).toEqual({
            error: 'checkout failed',
            stashed: true,
            stashRestored: false, stashId: STASH_SHA, stashPopWarning: expect.stringContaining('after switching branch failed: stash conflict'),
        });
        expectStashRoundTrip({ restored: false });
        expect(fixture.state.stashed).toBe(true);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('/switch-branch restores auto-stash without writing update-blocked.json when promisor git.show fails on an existing file', async () => {
        const statusPath = enableStatusFile();
        fixture = createRepository({ dirty: true, required: new Error('promisor fetch failed') });
        fixture.state.lsTreePresent = { [RELEASE_UPSTREAM]: true };

        const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(500);
        expect(fs.existsSync(statusPath)).toBe(false);
        expectStashRoundTrip();
        expect(fixture.state.stashed).toBe(false);
    });
});

test('installUpdateDependencies cleans npm caches, prunes node_modules, marks dependency-state, and runs server-init on Android', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-android-post-ci-'));
    const homeDir = path.join(dir, 'home');
    const tmpDir = path.join(dir, 'tmp');
    tempDirectories.push(dir);
    fs.mkdirSync(path.join(homeDir, '.npm'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'npm-cache'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
    fs.writeFileSync(path.join(dir, 'scripts', 'prune-android-node-modules.js'), '');
    fs.writeFileSync(path.join(dir, 'scripts', 'dependency-state.js'), '');
    fs.writeFileSync(path.join(dir, 'src', 'server-init.js'), '');
    const calls = [];
    const run = jest.fn(async (cmd, args) => {
        calls.push([cmd, args]);
        return { stdout: '', stderr: '' };
    });

    await installUpdateDependencies({
        directory: dir,
        platform: 'linux',
        env: { SILLYBUNNY_ANDROID_APP: '1', HOME: homeDir, TMPDIR: tmpDir },
        bunRuntime: false,
        commandExists: cmd => cmd === 'npm',
        run,
    });

    expect(fs.existsSync(path.join(homeDir, '.npm'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'npm-cache'))).toBe(false);
    expect(calls).toEqual([
        ['npm', ['ci', '--no-audit', '--no-fund', '--omit=dev']],
        [process.execPath, [path.join(dir, 'scripts', 'prune-android-node-modules.js'), '--node-modules', path.join(dir, 'node_modules')]],
        [process.execPath, [path.join(dir, 'scripts', 'dependency-state.js'), 'mark', 'node-production']],
        [process.execPath, [path.join(dir, 'src', 'server-init.js')]],
    ]);
});

test.each(['/update', '/switch-branch'])('%s reads APK mode and installed version for every request', async route => {
    process.env.SILLYBUNNY_ANDROID_APP = '0';
    expect((await invoke(route, { branch: 'release' })).statusCode).toBe(202);

    // A scheduled restart keeps the gate closed until the process exits, so each request here starts a new process.
    resetGitRunGateForTests();
    fixture = createRepository();
    process.env.SILLYBUNNY_ANDROID_APP = '1';
    const blocked = await invoke(route, { branch: 'release' });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body.code).toBe('android_app_update_required');

    resetGitRunGateForTests();
    fixture = createRepository();
    process.env.SILLYBUNNY_ANDROID_APP_VERSION_CODE = '2';
    expect((await invoke(route, { branch: 'release' })).statusCode).toBe(202);
});

describe('server admin git runs', () => {
    function holdStatus() {
        const original = fixture.git.status.getMockImplementation();
        let release;
        const pending = new Promise(resolve => {
            release = resolve;
        });
        fixture.git.status.mockImplementationOnce(async () => {
            await pending;
            return original();
        });
        return release;
    }

    test('/update does not count a stash that saved nothing and does not pop', async () => {
        fixture.state.dirty = true;
        fixture.state.stashSavesNothing = true;

        const response = await invoke('/update');

        expect(response.statusCode).toBe(409);
        expect(response.body).toMatchObject({ code: 'android_app_update_required', stashed: false, stashPopWarning: null });
        expect(fixture.git.stash.mock.calls.map(([args]) => args[0])).toEqual(['push']);
    });

    test.each(['/update', '/switch-branch'])('%s reports an entry that is no longer in the stash list and keeps the restored tree', async route => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.stashMissing = true;

        const response = await invoke(route, { branch: 'release', autoStash: true });

        expect(response.statusCode).toBe(202);
        expect(response.body.stashPopWarning).toContain(`stash entry ${STASH_SHA} was not removed: it was not found in git stash`);
        expect(fixture.git.stash.mock.calls.map(([args]) => args[0])).toEqual(['push', 'apply', 'list']);
        expect(fixture.state.dirty).toBe(true);
    });

    test.each([
        ['/update', {}],
        ['/switch-branch', { branch: 'release', autoStash: true }],
    ])('%s takes a conflicting pop back out of the tree and reports the stash SHA', async (route, body) => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.stashPopError = new Error('stash conflict');
        fixture.state.conflictedPaths = ['src/boot.js'];

        const response = await invoke(route, body);

        expect(response.statusCode).toBe(202);
        expect(response.body.stashPopWarning).toContain(`Your changes remain in git stash as ${STASH_SHA}.`);
        expect(response.body.stashPopWarning).toContain('Applying it conflicts with the new version.');
        expect(fixture.state.discardedPaths).toEqual([':(literal)src/boot.js']);
        expect(fixture.state.conflictedPaths).toEqual([]);
        expect(fixture.state.stashed).toBe(true);
        expect(response.listenerCount('finish')).toBe(1);
        expect(response.body).toMatchObject({ stashed: true, stashRestored: false, stashId: STASH_SHA });
    });

    test.each([
        ['/update', {}],
        ['/switch-branch', { branch: 'release', autoStash: true }],
    ])('%s refuses to restart when conflict markers could not be cleared', async (route, body) => {
        fixture = createRepository({ dirty: true, required: '1\n' });
        fixture.state.stashPopError = new Error('stash conflict');
        fixture.state.conflictedPaths = ['src/boot.js'];
        fixture.state.resetError = new Error('index is locked');

        const response = await invoke(route, body);

        expect(response.statusCode).toBe(500);
        expect(response.body.error).toContain('Conflict markers could not be cleared');
        expect(response.body.stashPopWarning).toContain(STASH_SHA);
        expect(response.body.stashed).toBe(true);
        expect(response.listenerCount('finish')).toBe(0);
        expect(fixture.git.stash.mock.calls.map(([args]) => args[0])).toEqual(['push', 'apply']);
    });

    test('every other git route gets 409 while one runs, and the gate opens afterwards', async () => {
        const release = holdStatus();
        const first = invoke('/switch-branch', { branch: 'release' });
        await new Promise(resolve => setImmediate(resolve));

        const busy = {
            error: 'Another update, branch switch or status check is running. Try again in a moment.',
        };
        for (const route of ['/switch-branch', '/update', '/branches', '/status']) {
            const blocked = await invoke(route, { branch: 'release' });
            expect(blocked.statusCode).toBe(409);
            expect(blocked.body).toEqual(busy);
        }
        expect(fixture.git.status).toHaveBeenCalledTimes(1);
        expect(fixture.git.fetch).not.toHaveBeenCalled();

        release();
        expect((await first).statusCode).toBe(409);
        expect((await first).body.code).toBe('android_app_update_required');

        const afterwards = await invoke('/switch-branch', { branch: 'release' });
        expect(afterwards.body.code).toBe('android_app_update_required');
        expect((await invoke('/branches')).statusCode).toBe(200);
        expect((await invoke('/status')).statusCode).toBe(200);
    });

    test('a status check holds the gate, so an update that starts meanwhile gets 409', async () => {
        const release = holdStatus();
        const status = invoke('/status');
        await new Promise(resolve => setImmediate(resolve));

        expect((await invoke('/update')).statusCode).toBe(409);
        expect((await invoke('/switch-branch', { branch: 'release' })).statusCode).toBe(409);

        release();
        expect((await status).statusCode).toBe(200);
        expect((await invoke('/switch-branch', { branch: 'release' })).body.code).toBe('android_app_update_required');
    });

    test('the busy flag is released when a route throws', async () => {
        fixture.git.status.mockRejectedValueOnce(new Error('git is broken'));

        const failed = await invoke('/switch-branch', { branch: 'release' });
        expect(failed.statusCode).toBe(500);

        const afterwards = await invoke('/switch-branch', { branch: 'release' });
        expect(afterwards.body.code).toBe('android_app_update_required');
    });

    test('the gate stays closed once a restart is scheduled, because the process exits shortly after the reply', async () => {
        process.env.SILLYBUNNY_ANDROID_APP = '0';

        const first = await invoke('/switch-branch', { branch: 'release' });
        expect(first.statusCode).toBe(202);
        expect(first.listenerCount('finish')).toBe(1);

        for (const route of ['/update', '/switch-branch', '/branches', '/status']) {
            expect((await invoke(route, { branch: 'staging' })).statusCode).toBe(409);
        }
        expect(fixture.git.stash).not.toHaveBeenCalled();
    });

    test('a restart still happens when the client left before the reply, and the exit is requested once', async () => {
        process.env.SILLYBUNNY_ANDROID_APP = '0';

        const response = await invoke('/switch-branch', { branch: 'release' }, {
            prepare: fakeResponse => {
                fakeResponse.destroyed = true;
            },
        });

        expect(response.statusCode).toBe(202);
        await waitForRestartDelay();
        expect(requestGracefulExit).toHaveBeenCalledTimes(1);
    });

    test('a connection that closes without finishing still requests the exit, once', async () => {
        process.env.SILLYBUNNY_ANDROID_APP = '0';

        const response = await invoke('/switch-branch', { branch: 'release' });
        expect(response.statusCode).toBe(202);
        expect(requestGracefulExit).not.toHaveBeenCalled();

        response.emit('close');
        await waitForRestartDelay();
        expect(requestGracefulExit).toHaveBeenCalledTimes(1);

        response.emit('finish');
        response.emit('close');
        await waitForRestartDelay();
        expect(requestGracefulExit).toHaveBeenCalledTimes(1);
    });

    test('the request socket closing also requests the exit, for runtimes whose response gives no close', async () => {
        process.env.SILLYBUNNY_ANDROID_APP = '0';
        const socket = new EventEmitter();

        await invoke('/update', {}, {
            prepare: fakeResponse => {
                fakeResponse.req = { socket };
            },
        });
        socket.emit('close');

        await waitForRestartDelay();
        expect(requestGracefulExit).toHaveBeenCalledTimes(1);
    });

    test('the gate opens again when a process that scheduled a restart keeps running', async () => {
        process.env.SILLYBUNNY_ANDROID_APP = '0';
        jest.useFakeTimers();
        try {
            expect((await invoke('/switch-branch', { branch: 'release' })).statusCode).toBe(202);
            expect((await invoke('/update')).statusCode).toBe(409);

            jest.advanceTimersByTime(29_000);
            expect((await invoke('/branches')).statusCode).toBe(409);

            jest.advanceTimersByTime(2_000);
            expect((await invoke('/branches')).statusCode).toBe(200);
        } finally {
            jest.useRealTimers();
        }
    });

    describe('when the stash entry cannot be removed after a clean restore', () => {
        beforeEach(() => {
            fixture = createRepository({ dirty: true, required: '1\n' });
        });

        test('a failing drop is a note, and the changes count as restored', async () => {
            fixture.state.dropError = new Error('index is locked');

            const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

            expect(response.statusCode).toBe(202);
            expect(response.body.stashRestored).toBe(true);
            expect(response.body.stashPopWarning).toBe(`Auto-stashed changes were restored after switching branch, but stash entry ${STASH_SHA} was not removed: index is locked.`);
            expect(fixture.state.dirty).toBe(true);
        });

        test('a position that no longer holds this entry is left alone', async () => {
            fixture.state.stashTop = OTHER_STASH_SHA;

            const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

            expect(response.body.stashPopWarning).toContain('git stash changed while it was being removed, so it was left in place');
            expect(response.body.stashRestored).toBe(true);
            expect(fixture.git.stash.mock.calls.map(([args]) => args[0])).toEqual(['push', 'apply', 'list', 'list']);
        });

        test('an entry that the drop removed by mistake is stored again with its own message', async () => {
            fixture.state.droppedSha = OTHER_STASH_SHA;

            const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

            expect(fixture.git.stash).toHaveBeenLastCalledWith(['store', '-m', 'On main: WIP of another process', OTHER_STASH_SHA]);
            expect(response.body.stashPopWarning).toContain('git stash changed while it was being removed, so it was left in place');
            expect(response.body.stashRestored).toBe(true);
        });

        test('a put-back that fails names the entry that was dropped', async () => {
            fixture.state.droppedSha = OTHER_STASH_SHA;
            fixture.state.storeError = new Error('cannot write the reflog');

            const response = await invoke('/switch-branch', { branch: 'release', autoStash: true });

            expect(response.body.stashPopWarning).toContain(`git stash entry ${OTHER_STASH_SHA} of another process was removed by mistake and could not be put back (cannot write the reflog)`);
            expect(response.body.stashPopWarning).toContain(`git stash store ${OTHER_STASH_SHA}`);
            expect(response.body.stashRestored).toBe(true);
        });
    });

    describe('without the Android app', () => {
        beforeEach(() => {
            delete process.env.SILLYBUNNY_ANDROID_APP;
        });

        test('/switch-branch answers 404 for a name that is no branch and does not run git checkout', async () => {
            fixture.state.dirty = true;

            const response = await invoke('/switch-branch', { branch: 'README.md', autoStash: true });

            expect(response.statusCode).toBe(404);
            expect(response.body).toMatchObject({ error: 'Branch "README.md" was not found.', branch: 'README.md', stashed: true, stashPopWarning: null });
            expect(fixture.git.checkout).not.toHaveBeenCalled();
            expect(fixture.state.stashed).toBe(false);
            expect(fixture.state.dirty).toBe(true);
            expect(response.listenerCount('finish')).toBe(0);
        });

        test('/switch-branch switches to a local branch that has no remote branch, with a path separator after the name', async () => {
            fixture.state.refs['refs/heads/local-only'] = UPSTREAM;

            const response = await invoke('/switch-branch', { branch: 'local-only' });

            expect(response.statusCode).toBe(202);
            expect(fixture.git.checkout).toHaveBeenCalledTimes(1);
            expect(fixture.git.checkout).toHaveBeenCalledWith(['local-only', '--']);
        });
    });
});
