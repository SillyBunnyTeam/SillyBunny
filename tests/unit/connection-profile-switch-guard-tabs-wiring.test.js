/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importTabsModule } from '../util/tabs-harness.js';

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

describe('Connections panel wiring in the tabs module', () => {
    test('the panel gets the dirty-state subscription and the switch guard from the Connection Manager module', async () => {
        const subscribeProfileDirtyState = jest.fn(() => () => {});
        const confirmProfileSwitch = jest.fn(async () => true);
        let deps = null;
        loaded = await importTabsModule({
            mocks: {
                'scripts/extensions/connection-manager/profile-dirty-state.js': { subscribeProfileDirtyState, confirmProfileSwitch },
                'scripts/sillybunny-connections-panel.js': {
                    createConnectionsPanel: jest.fn(options => {
                        deps = options;
                        return { column: document.createElement('div'), sync: jest.fn() };
                    }),
                },
            },
        });

        expect(deps).not.toBeNull();
        deps.subscribeProfileDirtyState(() => {});
        expect(subscribeProfileDirtyState).toHaveBeenCalledTimes(1);
        await expect(deps.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(confirmProfileSwitch).toHaveBeenCalledWith('p2');
    });
});
