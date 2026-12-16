/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importTabsModule } from '../../support/util/tabs-harness.js';

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

describe('Connections panel wiring in the tabs module', () => {
    test('the panel gets the dirty-state subscription, the switch guard and the capture of unsaved edits from the Connection Manager module', async () => {
        const subscribeProfileDirtyState = jest.fn(() => () => {});
        const confirmProfileSwitch = jest.fn(async () => true);
        const captureProfileEdits = jest.fn(async () => {});
        let deps = null;
        loaded = await importTabsModule({
            mocks: {
                'scripts/extensions/connection-manager/profile-dirty-state.js': { subscribeProfileDirtyState, confirmProfileSwitch, captureProfileEdits },
                'scripts/sillybunny-connections-panel.js': base => ({
                    ...base,
                    createConnectionsPanel: jest.fn(options => {
                        deps = options;
                        return { column: document.createElement('div'), sync: jest.fn() };
                    }),
                }),
            },
        });

        expect(deps).not.toBeNull();
        deps.subscribeProfileDirtyState(() => {});
        expect(subscribeProfileDirtyState).toHaveBeenCalledTimes(1);
        await expect(deps.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(confirmProfileSwitch).toHaveBeenCalledWith('p2');
        await deps.captureProfileEdits('text');
        expect(captureProfileEdits).toHaveBeenCalledWith('text');
    });
});
