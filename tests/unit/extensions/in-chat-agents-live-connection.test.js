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

let store;
let read;
let settings;
let source;
let readResult;
let applying;

const clean = profile => ({ ...profile });
const changed = profile => ({ ...profile, model: 'gpt-5' });

beforeEach(async () => {
    jest.resetModules();
    settings = {
        connectionManager: {
            selectedProfile: 'selected',
            profiles: [{ id: 'selected', name: 'Selected', mode: 'cc', api: 'openai', model: 'gpt-4o', proxy: 'None', 'stop-strings': '' }],
        },
    };
    applying = false;
    readResult = changed;
    source = {
        readNext: jest.fn(async profile => readResult({ ...profile })),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => 0),
        getMainApi: jest.fn(() => 'openai'),
        resolveMainApi: jest.fn(api => api),
        saveSelected: jest.fn(async () => {}),
        tables: TABLES,
    };
    await jest.unstable_mockModule(pub('script.js'), () => ({ getRequestHeaders: jest.fn(() => ({})), saveSettingsDebounced: jest.fn() }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings, getContext: jest.fn(() => ({ groupId: null })) }));
    await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({ regexFromString: jest.fn(), uuidv4: jest.fn(() => 'test-uuid') }));
    store = await import('../../../public/scripts/extensions/in-chat-agents/agent-store.js');
    read = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-read.js');
});

afterEach(() => {
    document.body.replaceChildren();
    jest.restoreAllMocks();
});

describe('a helper that falls back to the selected Connection Manager profile', () => {
    describe('at a request (read fresh)', () => {
        test.each([
            ['resolveConnectionProfileForRequest', () => store.resolveConnectionProfileForRequest('')],
            ['resolveCompanionConnectionProfileForRequest', () => store.resolveCompanionConnectionProfileForRequest('')],
        ])('%s: a clean selected profile gives its id, a dirty one the live connection', async (_name, resolve) => {
            read.setProfileDirtySource(source);
            readResult = clean;
            await expect(resolve()).resolves.toBe('selected');
            readResult = changed;
            await expect(resolve()).resolves.toBe('');
            readResult = clean;
            await expect(resolve()).resolves.toBe('selected');
        });

        test('reads at each request, and the read is Update on the selected profile', async () => {
            read.setProfileDirtySource(source);
            await store.resolveConnectionProfileForRequest('');
            await store.resolveConnectionProfileForRequest('');
            expect(source.readNext).toHaveBeenCalledTimes(2);
            expect(source.readNext.mock.calls[0][0].id).toBe('selected');
        });

        test('the live select wins over the saved selection, as before, and is judged the same way', async () => {
            document.body.innerHTML = '<select id="connection_profiles"><option value="selected">S</option></select>';
            document.getElementById('connection_profiles').value = 'selected';
            settings.connectionManager.selectedProfile = '';
            read.setProfileDirtySource(source);
            // With no selected profile the read has nothing to compare, so the id stands.
            await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('selected');
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('gives the live connection when nothing is selected', async () => {
            settings.connectionManager.selectedProfile = '';
            read.setProfileDirtySource(source);
            await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('');
        });

        test('uses the saved profile while a profile apply runs', async () => {
            read.setProfileDirtySource(source);
            applying = true;
            await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('selected');
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('a read that fails follows the last state of the mark for the selected profile', async () => {
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            read.setProfileDirtySource(source);
            source.readNext.mockRejectedValue(new Error('read'));
            read.recordProfileDirtyState(true, 'selected');
            await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('');
            read.recordProfileDirtyState(false, 'selected');
            await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('selected');
        });

        test('changes nothing with the Connection Manager off (no source)', async () => {
            await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('selected');
            await expect(store.resolveCompanionConnectionProfileForRequest('')).resolves.toBe('selected');
        });

        describe('an explicit profile is never changed, and nothing is read for it', () => {
            beforeEach(() => {
                read.setProfileDirtySource(source);
                readResult = changed;
            });

            test('the profile of the agent itself', async () => {
                await expect(store.resolveConnectionProfileForRequest('own')).resolves.toBe('own');
                await expect(store.resolveCompanionConnectionProfileForRequest('own')).resolves.toBe('own');
                expect(source.readNext).not.toHaveBeenCalled();
            });

            test('the default of the extension', async () => {
                store.setGlobalSettings({ connectionProfile: 'extension-default' });
                await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('extension-default');
                await expect(store.resolveCompanionConnectionProfileForRequest('')).resolves.toBe('extension-default');
                expect(source.readNext).not.toHaveBeenCalled();
            });

            test('the companion default', async () => {
                store.setGlobalSettings({ companionConnectionProfile: 'companion-default' });
                await expect(store.resolveCompanionConnectionProfileForRequest('')).resolves.toBe('companion-default');
                expect(source.readNext).not.toHaveBeenCalled();
            });

            test('the companion default does not change what a regular agent falls back to', async () => {
                store.setGlobalSettings({ companionConnectionProfile: 'companion-default' });
                await expect(store.resolveConnectionProfileForRequest('')).resolves.toBe('');
            });

            test('resolveSelectedConnectionProfileForRequest ignores the In-Chat Agents default and follows the selected Connection Manager profile', async () => {
                store.setGlobalSettings({ connectionProfile: 'extension-default' });
                readResult = clean;
                await expect(store.resolveSelectedConnectionProfileForRequest('')).resolves.toBe('selected');
                readResult = changed;
                await expect(store.resolveSelectedConnectionProfileForRequest('')).resolves.toBe('');
                await expect(store.resolveSelectedConnectionProfileForRequest('own')).resolves.toBe('own');
            });
        });
    });

    describe('for a label or a key (the last state of the mark, no read)', () => {
        beforeEach(() => {
            read.setProfileDirtySource(source);
        });

        test.each([
            ['resolveConnectionProfile', () => store.resolveConnectionProfile('')],
            ['resolveCompanionConnectionProfile', () => store.resolveCompanionConnectionProfile('')],
        ])('%s follows the last state recorded for the selected profile', (_name, resolve) => {
            expect(resolve()).toBe('selected');
            read.recordProfileDirtyState(true, 'selected');
            expect(resolve()).toBe('');
            read.recordProfileDirtyState(true, 'another');
            expect(resolve()).toBe('selected');
            expect(source.readNext).not.toHaveBeenCalled();
        });

        test('an explicit profile, the extension default and the companion default are never changed', () => {
            read.recordProfileDirtyState(true, 'selected');
            expect(store.resolveConnectionProfile('own')).toBe('own');
            expect(store.resolveCompanionConnectionProfile('own')).toBe('own');
            store.setGlobalSettings({ connectionProfile: 'extension-default', companionConnectionProfile: 'companion-default' });
            expect(store.resolveConnectionProfile('')).toBe('extension-default');
            expect(store.resolveCompanionConnectionProfile('')).toBe('companion-default');
        });

        test('with no source nothing changes', () => {
            read.setProfileDirtySource(null);
            read.recordProfileDirtyState(true, 'selected');
            expect(store.resolveConnectionProfile('')).toBe('selected');
        });
    });

    test('getActiveConnectionProfile keeps its meaning and never reads', () => {
        read.setProfileDirtySource(source);
        read.recordProfileDirtyState(true, 'selected');
        expect(store.getActiveConnectionProfile()).toBe('selected');
        expect(source.readNext).not.toHaveBeenCalled();
        store.setGlobalSettings({ connectionProfile: 'extension-default' });
        expect(store.getActiveConnectionProfile()).toBe('extension-default');
    });
});
