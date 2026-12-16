/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';

async function settle() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

describe('profile update undo wiring', () => {
    test('Update offers Undo for the saved profile object with the record from before the Update', async () => {
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] };
        const { state, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: { api: 'openai', model: 'gpt-5' },
        });

        // Startup normalizes saved profiles (fav, folderId), so the record is read once the module is up.
        const recordBefore = structuredClone(profile);
        document.getElementById('update_connection_profile').click();
        await settle();

        const saved = state.extension_settings.connectionManager.profiles[0];
        expect(saved.model).toBe('gpt-5');
        expect(mocks.undo.offerProfileUpdateUndo).toHaveBeenCalledTimes(1);
        const [offer] = mocks.undo.offerProfileUpdateUndo.mock.calls[0];
        expect(offer.profile).toBe(saved);
        expect(offer.before).toEqual(recordBefore);
        expect(offer.before).not.toBe(saved);
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile updated', '', { timeOut: 1500 });
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile updated', expect.anything(), expect.anything());
    });

    test('the offer comes after the update events and its restore hook re-renders the details', async () => {
        const timeline = [];
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', exclude: [] };
        const { eventSource, event_types, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            undo: { offerProfileUpdateUndo: jest.fn(() => timeline.push('offer')) },
            commandValues: { api: 'openai' },
        });
        eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, () => { timeline.push('updated'); });
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, () => { timeline.push('loaded'); });

        document.getElementById('update_connection_profile').click();
        await settle();
        expect(timeline).toEqual(['updated', 'loaded', 'offer']);

        mocks.notice.refreshProfileSetsLine.mockClear();
        const [{ onRestored }] = mocks.undo.offerProfileUpdateUndo.mock.calls[0];
        await onRestored();
        expect(mocks.notice.refreshProfileSetsLine).toHaveBeenCalledTimes(1);
    });

    test('a failed saveSettings rolls the profile back in memory and offers no Undo toast', async () => {
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] };
        const { state, mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: { api: 'openai', model: 'gpt-5' },
        });
        const recordBefore = structuredClone(profile);
        mocks.script.saveSettings.mockRejectedValueOnce(new Error('disk full'));
        const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];

        await expect(source.saveSelected()).rejects.toThrow('disk full');
        expect(state.extension_settings.connectionManager.profiles[0]).toEqual(recordBefore);
        expect(mocks.undo.offerProfileUpdateUndo).not.toHaveBeenCalled();
    });

    test('an overlapping saveSelected returns false while an Update is already running', async () => {
        const profile = { id: 'p1', name: 'Updatable', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] };
        let releaseSave;
        const { mocks } = await importConnectionManagerModule({
            extension_settings: {
                connectionManager: { selectedProfile: 'p1', profiles: [profile], folders: [], favorites: [] },
            },
            oai_settings: { chat_completion_source: 'openai' },
            commandValues: { api: 'openai', model: 'gpt-5' },
        });
        mocks.script.saveSettings.mockImplementationOnce(() => new Promise(resolve => { releaseSave = resolve; }));
        const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];

        const first = source.saveSelected();
        await settle();
        await expect(source.saveSelected()).resolves.toBe(false);

        releaseSave();
        await expect(first).resolves.toBe(true);
        expect(mocks.undo.offerProfileUpdateUndo).toHaveBeenCalledTimes(1);
    });
});
