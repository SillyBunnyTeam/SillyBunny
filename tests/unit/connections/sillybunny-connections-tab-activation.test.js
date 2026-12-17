/** @jest-environment jsdom */
import { afterEach, describe, expect, test } from '@jest/globals';
import { importTabsModule } from '../../support/util/tabs-harness.js';

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
});

describe('the Connections tab and the unsaved-changes mark', () => {
    test('the panel reads the live settings only while its tab is shown', async () => {
        loaded = await importTabsModule();
        const panel = loaded.mocks['scripts/sillybunny-connections-panel.js'].createConnectionsPanel.mock.results[0].value;
        panel.setActive.mockClear();

        loaded.shell.openTab('left', 'agents');
        await loaded.flush();
        expect(panel.setActive.mock.calls).toEqual([[false]]);

        loaded.shell.openTab('left', 'connections');
        await loaded.flush();
        expect(panel.setActive.mock.calls).toEqual([[false], [true]]);

        loaded.shell.openTab('left', 'agents');
        await loaded.flush();
        expect(panel.setActive.mock.calls).toEqual([[false], [true], [false]]);
    });

    test('closing the settings page while the tab is shown stops the reads', async () => {
        loaded = await importTabsModule();
        const panel = loaded.mocks['scripts/sillybunny-connections-panel.js'].createConnectionsPanel.mock.results[0].value;
        loaded.shell.openTab('left', 'connections');
        await loaded.flush();
        panel.setActive.mockClear();

        document.getElementById('sb-settings-close').click();
        await loaded.flush();

        expect(panel.setActive.mock.calls).toEqual([[false]]);
    });
});
