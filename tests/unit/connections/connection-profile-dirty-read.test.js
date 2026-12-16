/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const TABLES = {
    ccCommands: ['api', 'model', 'proxy', 'stop-strings'],
    tcCommands: ['api', 'model'],
    allowEmpty: ['stop-strings'],
    resolveServiceTier: () => undefined,
};

let read;
let settings;
let source;
let readResult;
let applying;
let sequence;

const clean = profile => ({ ...profile });
const changed = profile => ({ ...profile, model: 'gpt-5' });

beforeEach(async () => {
    jest.resetModules();
    settings = {
        connectionManager: {
            selectedProfile: 'p1',
            profiles: [
                { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', 'stop-strings': '' },
                { id: 'p2', name: 'Two', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', 'stop-strings': '' },
            ],
        },
    };
    applying = false;
    sequence = 0;
    readResult = changed;
    source = {
        readNext: jest.fn(async profile => readResult({ ...profile })),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => sequence),
        getMainApi: jest.fn(() => 'openai'),
        resolveMainApi: jest.fn(api => api),
        saveSelected: jest.fn(async () => {}),
        tables: TABLES,
    };
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    read = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-read.js');
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('isSelectedProfileDirtyNow', () => {
    test('is false with no source (the Connection Manager is off), and reads nothing', async () => {
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
    });

    test('is true when Update would change a setting the selected profile applies', async () => {
        read.setProfileDirtySource(source);
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(true);
        expect(source.readNext).toHaveBeenCalledTimes(1);
        expect(source.readNext.mock.calls[0][0].id).toBe('p1');
    });

    test('is false when the read matches the saved profile', async () => {
        read.setProfileDirtySource(source);
        readResult = clean;
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
    });

    test('reads every time: a second call sees what changed in between', async () => {
        read.setProfileDirtySource(source);
        readResult = clean;
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
        readResult = changed;
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(true);
        expect(source.readNext).toHaveBeenCalledTimes(2);
    });

    test('is false with no selected profile, and reads nothing', async () => {
        read.setProfileDirtySource(source);
        settings.connectionManager.selectedProfile = '';
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test('is false while a profile apply runs, so the saved profile is used, and reads nothing', async () => {
        read.setProfileDirtySource(source);
        applying = true;
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test('is false when another profile is selected while the read is in flight', async () => {
        read.setProfileDirtySource(source);
        source.readNext.mockImplementation(async profile => {
            settings.connectionManager.selectedProfile = 'p2';
            return changed(profile);
        });
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
    });

    test('is false when an apply starts while the read is in flight', async () => {
        read.setProfileDirtySource(source);
        source.readNext.mockImplementation(async profile => {
            sequence += 1;
            return changed(profile);
        });
        await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
    });

    describe('when the read fails', () => {
        beforeEach(() => {
            read.setProfileDirtySource(source);
            jest.spyOn(console, 'warn').mockImplementation(() => {});
        });

        test('it gives the last state recorded for this profile, and warns', async () => {
            read.recordProfileDirtyState(true, 'p1');
            source.readNext.mockRejectedValue(new Error('read'));
            await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(true);
            expect(console.warn).toHaveBeenCalledTimes(1);

            read.recordProfileDirtyState(false, 'p1');
            await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
        });

        test('a state recorded for another profile does not count', async () => {
            read.recordProfileDirtyState(true, 'p2');
            source.readNext.mockRejectedValue(new Error('read'));
            await expect(read.isSelectedProfileDirtyNow()).resolves.toBe(false);
        });
    });
});

describe('isSelectedProfileDirtyLast', () => {
    test('is false before anything was recorded, and with no source', () => {
        expect(read.isSelectedProfileDirtyLast()).toBe(false);
        read.setProfileDirtySource(source);
        expect(read.isSelectedProfileDirtyLast()).toBe(false);
    });

    test('follows the recorded state for the selected profile, and reads nothing', () => {
        read.setProfileDirtySource(source);
        read.recordProfileDirtyState(true, 'p1');
        expect(read.isSelectedProfileDirtyLast()).toBe(true);
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test('ignores a state recorded for another profile, or when nothing is selected', () => {
        read.setProfileDirtySource(source);
        read.recordProfileDirtyState(true, 'p2');
        expect(read.isSelectedProfileDirtyLast()).toBe(false);

        read.recordProfileDirtyState(true, 'p1');
        settings.connectionManager.selectedProfile = '';
        expect(read.isSelectedProfileDirtyLast()).toBe(false);
    });
});

describe('describeAppliedContent', () => {
    test('is the same for two records that apply the same settings, whatever their key order', () => {
        expect(read.describeAppliedContent({ model: 'a', api: 'openai' })).toBe(read.describeAppliedContent({ api: 'openai', model: 'a' }));
    });

    test('leaves out the listing keys and the name, which apply nothing', () => {
        const base = { id: 'p1', model: 'a', fav: false, folderId: null, name: 'One' };
        expect(read.describeAppliedContent({ ...base, fav: true, folderId: 'f', name: 'Uno' })).toBe(read.describeAppliedContent(base));
    });

    test('differs when a setting differs', () => {
        expect(read.describeAppliedContent({ model: 'a' })).not.toBe(read.describeAppliedContent({ model: 'b' }));
    });
});
