import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import {
    MANIFEST_FILE_NAME,
    RECONCILE_MARKER_FILE_NAME,
    buildManifest,
    fingerprintCard,
    reconcileManagedContentWithStatus,
} from '../../../src/sillybunny-managed-content.js';
import { setConfigFilePath } from '../../../src/util.js';
import { createCard, createCardFile, createSpriteFile, createWorldFile } from '../../support/fixtures/managed-content/fixture-builder.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

jest.unstable_mockModule('../../../src/endpoints/thumbnails.js', () => ({
    invalidateThumbnail: jest.fn(),
}));
let contentManager;
let groupsModule;

const tempDirs = [];

function makeTempDir(prefix = 'sb-perf-pr5-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

beforeAll(async () => {
    contentManager = await import('../../../src/endpoints/content-manager.js');
    groupsModule = await import('../../../src/endpoints/groups.js');
});

afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('Cold-boot content & group reconciliation markers', () => {
    test('skips managed PNG/theme hashing and content.log writes on unchanged boots, and re-triggers on mutation or version bump', async () => {
        const bundledDir = makeTempDir('sb-bundled-');
        const userRoot = makeTempDir('sb-user-');

        const cardV1 = createCardFile({ card: createCard({ character_version: '1', first_mes: 'Hello v1' }) });
        const cardV2 = createCardFile({ card: createCard({ character_version: '2', first_mes: 'Hello v2' }) });
        const worldV1 = createWorldFile([{ key: ['lore'], content: 'v1' }]);
        const spriteV1 = createSpriteFile(1);

        const entries = [
            { filename: 'default_AssistantReisen.png', type: 'character' },
            { filename: 'Assistant Reisen', type: 'sprites' },
            { filename: 'SillyBunny Lexicon.json', type: 'world' },
        ];

        const writeBundledVersion = (cardBuf, previousManifest = null) => {
            fs.mkdirSync(path.join(bundledDir, 'Assistant Reisen'), { recursive: true });
            fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardBuf);
            fs.writeFileSync(path.join(bundledDir, 'Assistant Reisen', 'joy.webp'), spriteV1);
            fs.writeFileSync(path.join(bundledDir, 'SillyBunny Lexicon.json'), worldV1);
            const manifest = buildManifest({ bundledDirectory: bundledDir, entries, previous: previousManifest });
            fs.writeFileSync(path.join(bundledDir, MANIFEST_FILE_NAME), JSON.stringify(manifest));
            return manifest;
        };

        const manifestV1 = writeBundledVersion(cardV1);
        const manifestV2 = writeBundledVersion(cardV2, manifestV1);

        const presetDir = path.join(bundledDir, 'presets', 'openai');
        fs.mkdirSync(presetDir, { recursive: true });
        fs.writeFileSync(path.join(presetDir, 'PresetA.json'), '{}');
        fs.writeFileSync(path.join(presetDir, 'PresetB.json'), '{}');
        fs.writeFileSync(path.join(presetDir, 'PresetC.json'), '{}');

        const contentIndex = [
            ...entries.map(entry => ({ ...entry, folder: bundledDir })),
            { filename: 'presets/openai/PresetA.json', type: 'openai_preset', folder: bundledDir },
            { filename: 'presets/openai/PresetB.json', type: 'openai_preset', folder: bundledDir },
            { filename: 'presets/openai/PresetC.json', type: 'openai_preset', folder: bundledDir },
        ];

        const directories = {
            root: userRoot,
            characters: path.join(userRoot, 'characters'),
            worlds: path.join(userRoot, 'worlds'),
            backups: path.join(userRoot, 'backups'),
            themes: path.join(userRoot, 'themes'),
            quickreplies: path.join(userRoot, 'QuickReplies'),
            openAI_Settings: path.join(userRoot, 'OpenAI Settings'),
        };
        Object.values(directories).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        fs.writeFileSync(
            path.join(userRoot, 'default-preset-deletions.json'),
            JSON.stringify({ version: 1, deleted: { 'openai_preset::presets/openai/PresetB.json': true } }),
        );

        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.0.0-test',
        });

        expect(fs.existsSync(path.join(userRoot, RECONCILE_MARKER_FILE_NAME))).toBe(true);
        expect(fs.existsSync(path.join(directories.openAI_Settings, 'PresetB.json'))).toBe(false);

        const contentLogPath = path.join(userRoot, 'content.log');
        const logStatBefore = fs.statSync(contentLogPath);
        const readFileSpy = jest.spyOn(fs, 'readFileSync');

        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.0.0-test',
        });

        const readPaths = readFileSpy.mock.calls.map(([target]) => path.resolve(String(target)));
        expect(readPaths).not.toContain(path.resolve(path.join(directories.characters, 'default_AssistantReisen.png')));
        expect(readPaths.filter(p => p.endsWith('default-preset-deletions.json'))).toHaveLength(1);
        expect(fs.statSync(contentLogPath).mtimeMs).toBe(logStatBefore.mtimeMs);
        readFileSpy.mockRestore();

        const cardPath = path.join(directories.characters, 'default_AssistantReisen.png');
        fs.writeFileSync(cardPath, cardV1);
        const bumpedTime = new Date(Date.now() + 15_000);
        fs.utimesSync(cardPath, bumpedTime, bumpedTime);

        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.0.0-test',
        });

        expect(fingerprintCard(fs.readFileSync(cardPath))).toBe(manifestV2.items[0].fingerprint);

        const readSpyOnVersionBump = jest.spyOn(fs, 'readFileSync');
        await contentManager.seedContentForUser(contentIndex, directories, [], {
            managedDirectory: bundledDir,
            appVersion: '2.1.0-test',
        });
        const versionBumpReads = readSpyOnVersionBump.mock.calls.map(([target]) => path.resolve(String(target)));
        expect(versionBumpReads).toContain(path.resolve(cardPath));
        readSpyOnVersionBump.mockRestore();
    });

    test('does not persist managed reconciliation marker when a per-item update fails, allowing next boot to retry', () => {
        const bundledDir = makeTempDir('sb-bundled-retry-');
        const userRoot = makeTempDir('sb-user-retry-');
        const directories = {
            root: userRoot,
            characters: path.join(userRoot, 'characters'),
            worlds: path.join(userRoot, 'worlds'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(directories).forEach(dir => fs.mkdirSync(dir, { recursive: true }));

        const cardV1 = createCardFile({ card: createCard({ character_version: '1', first_mes: 'v1' }) });
        const cardV2 = createCardFile({ card: createCard({ character_version: '2', first_mes: 'v2' }) });
        const entries = [{ filename: 'default_AssistantReisen.png', type: 'character' }];

        fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardV1);
        const manifestV1 = buildManifest({ bundledDirectory: bundledDir, entries });
        fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardV2);
        const manifestV2 = buildManifest({ bundledDirectory: bundledDir, entries, previous: manifestV1 });
        fs.writeFileSync(path.join(bundledDir, MANIFEST_FILE_NAME), JSON.stringify(manifestV2));

        // User starts with v1, while bundled v2 file is temporarily missing to induce a caught per-item failure.
        const userCardPath = path.join(directories.characters, 'default_AssistantReisen.png');
        fs.writeFileSync(userCardPath, cardV1);
        fs.rmSync(path.join(bundledDir, 'default_AssistantReisen.png'));

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const failedPass = reconcileManagedContentWithStatus({
            bundledDirectory: bundledDir,
            directories,
            appVersion: '2.0.0-retry',
        });
        expect(failedPass).toEqual({ updated: [], clean: false });
        expect(fs.existsSync(path.join(userRoot, RECONCILE_MARKER_FILE_NAME))).toBe(false);
        warnSpy.mockRestore();

        // Once the bundled file is available again, the next boot retries and updates the card + writes the marker.
        fs.writeFileSync(path.join(bundledDir, 'default_AssistantReisen.png'), cardV2);
        const retryPass = reconcileManagedContentWithStatus({
            bundledDirectory: bundledDir,
            directories,
            appVersion: '2.0.0-retry',
        });
        expect(retryPass).toEqual({ updated: ['default_AssistantReisen.png'], clean: true });
        expect(fingerprintCard(fs.readFileSync(userCardPath))).toBe(manifestV2.items[0].fingerprint);
        expect(fs.existsSync(path.join(userRoot, RECONCILE_MARKER_FILE_NAME))).toBe(true);
    });

    test('writes .migrated-v1 signature marker after migrateGroupChatsMetadataFormat, skips reads when unchanged, and re-migrates newly copied legacy groups', async () => {
        const userRoot = makeTempDir('sb-groups-marker-');
        const userDirs = {
            root: userRoot,
            groups: path.join(userRoot, 'groups'),
            groupChats: path.join(userRoot, 'group chats'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(userDirs).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        fs.writeFileSync(path.join(userDirs.groups, 'g1.json'), JSON.stringify({
            id: 'g1',
            name: 'Group 1',
            members: [],
            chats: ['c1'],
            chat_id: 'c1',
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c1.jsonl'), '{"name":"Alice","mes":"Hi"}\n');

        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);

        const markerPath = groupsModule.getGroupsMigrationMarkerPath(userDirs);
        expect(path.basename(markerPath)).toBe('.migrated-v1');
        expect(fs.existsSync(markerPath)).toBe(true);
        expect(fs.readFileSync(markerPath, 'utf8').trim()).toMatch(/^v1:g1\.json:/);
        expect(fs.readdirSync(userDirs.groups)).toEqual(['g1.json']);

        const readFileSpy = jest.spyOn(fs.promises, 'readFile');
        const readdirSpy = jest.spyOn(fs.promises, 'readdir');
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        expect(readFileSpy).not.toHaveBeenCalled();
        expect(readdirSpy).toHaveBeenCalledTimes(1);
        expect(readdirSpy).toHaveBeenCalledWith(userDirs.groups, { withFileTypes: true });
        readFileSpy.mockRestore();
        readdirSpy.mockRestore();

        // Copying a legacy group file later invalidates the signature and triggers migration.
        fs.writeFileSync(path.join(userDirs.groups, 'g2.json'), JSON.stringify({
            id: 'g2',
            name: 'Legacy Imported Group',
            members: [],
            chats: ['c2'],
            chat_id: 'c2',
            chat_metadata: { note: 'imported-legacy-note' },
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c2.jsonl'), '{"name":"Bob","mes":"Old chat"}\n');

        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);

        const migratedGroup = JSON.parse(fs.readFileSync(path.join(userDirs.groups, 'g2.json'), 'utf8'));
        expect(migratedGroup.chat_metadata).toBeUndefined();
        const migratedChatLines = fs.readFileSync(path.join(userDirs.groupChats, 'c2.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        expect(migratedChatLines[0].chat_metadata).toEqual({ note: 'imported-legacy-note' });
        expect(fs.readFileSync(markerPath, 'utf8').trim()).toContain('g2.json:');
    });

    test('does not write the group marker while a group that needs migration was skipped, so the next boot retries it', async () => {
        const userRoot = makeTempDir('sb-groups-skipped-');
        const userDirs = {
            root: userRoot,
            groups: path.join(userRoot, 'groups'),
            groupChats: path.join(userRoot, 'group chats'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(userDirs).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        fs.writeFileSync(path.join(userDirs.groups, 'no-chats.json'), JSON.stringify({
            id: 'no-chats',
            name: 'Legacy group without a chats list',
            members: [],
            chat_id: 'c1',
            chat_metadata: { note: 'kept for the next attempt' },
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c1.jsonl'), '{"name":"Alice","mes":"Hi"}\n');
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);

        const markerPath = groupsModule.getGroupsMigrationMarkerPath(userDirs);
        expect(fs.existsSync(markerPath)).toBe(false);
        expect(JSON.parse(fs.readFileSync(path.join(userDirs.groups, 'no-chats.json'), 'utf8')).chat_metadata).toEqual({ note: 'kept for the next attempt' });

        // The group is fixed by hand (it now lists its chat), and the next boot migrates it and records the marker.
        fs.writeFileSync(path.join(userDirs.groups, 'no-chats.json'), JSON.stringify({
            id: 'no-chats',
            name: 'Legacy group without a chats list',
            members: [],
            chats: ['c1'],
            chat_id: 'c1',
            chat_metadata: { note: 'kept for the next attempt' },
        }));
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        warnSpy.mockRestore();

        expect(JSON.parse(fs.readFileSync(path.join(userDirs.groups, 'no-chats.json'), 'utf8')).chat_metadata).toBeUndefined();
        expect(fs.existsSync(markerPath)).toBe(true);
    });

    test('runs the group migration again for groups that an earlier migration version marked as done', async () => {
        const userRoot = makeTempDir('sb-groups-version-');
        const userDirs = {
            root: userRoot,
            groups: path.join(userRoot, 'groups'),
            groupChats: path.join(userRoot, 'group chats'),
            backups: path.join(userRoot, 'backups'),
        };
        Object.values(userDirs).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
        const groupPath = path.join(userDirs.groups, 'g1.json');
        fs.writeFileSync(groupPath, JSON.stringify({
            id: 'g1',
            name: 'Group 1',
            members: [],
            chats: ['c1'],
            chat_id: 'c1',
            chat_metadata: { note: 'needs the migration' },
        }));
        fs.writeFileSync(path.join(userDirs.groupChats, 'c1.jsonl'), '{"name":"Alice","mes":"Hi"}\n');

        const groupStat = fs.statSync(groupPath);
        const snapshot = `g1.json:${groupStat.size}:${Math.trunc(groupStat.mtimeMs)}`;
        const markerPath = groupsModule.getGroupsMigrationMarkerPath(userDirs);
        fs.mkdirSync(path.dirname(markerPath), { recursive: true });
        const { GROUPS_MIGRATION_VERSION } = groupsModule;
        expect(Number.isInteger(GROUPS_MIGRATION_VERSION)).toBe(true);

        // A marker of the current version for this exact snapshot is trusted.
        fs.writeFileSync(markerPath, `v${GROUPS_MIGRATION_VERSION}:${snapshot}\n`);
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        expect(JSON.parse(fs.readFileSync(groupPath, 'utf8')).chat_metadata).toEqual({ note: 'needs the migration' });

        // The same snapshot marked by an older migration version is migrated again, and the marker moves to the current version.
        fs.writeFileSync(markerPath, `v${GROUPS_MIGRATION_VERSION - 1}:${snapshot}\n`);
        await groupsModule.migrateGroupChatsMetadataFormat([userDirs]);
        expect(JSON.parse(fs.readFileSync(groupPath, 'utf8')).chat_metadata).toBeUndefined();
        expect(fs.readFileSync(markerPath, 'utf8')).toMatch(new RegExp(`^v${GROUPS_MIGRATION_VERSION}:g1\\.json:`));
    });
});
