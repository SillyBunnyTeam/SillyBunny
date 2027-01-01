import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';
import { mockAutocompletePowerUser } from '../../support/util/autocomplete-power-user.js';

installI18nGlobals();

const mockPowerUser = await mockAutocompletePowerUser();

await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    updateSecretDisplay: jest.fn(),
}));

const {
    disconnectExtensionSettingsObservers,
    reconnectExtensionSettingsObservers,
    watchExtensionSettings,
} = await import('../../../public/scripts/sillybunny-settings-presentation.js');

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    mockPowerUser.stscript.autocomplete.state = 1;
    mockPowerUser.stscript.autocomplete.showInAllMacroFields = false;
    restoreBrowserGlobals();
});

describe('extension settings observers', () => {
    test('watchExtensionSettings observers disconnect on close and reconnect on reopen', () => {
        const createdObservers = [];
        class FakeHTMLElement {
            constructor() {
                this.isConnected = true;
                this.dataset = {};
                this.id = '';
            }
            querySelectorAll() { return []; }
            addEventListener() {}
        }
        class FakeMO {
            constructor(cb) {
                this.cb = cb;
                this.observing = false;
                this.disconnectCount = 0;
                this.observeCount = 0;
                createdObservers.push(this);
            }
            observe() { this.observing = true; this.observeCount++; }
            disconnect() { this.observing = false; this.disconnectCount++; }
            takeRecords() { return []; }
        }
        global.HTMLElement = FakeHTMLElement;
        global.MutationObserver = FakeMO;

        const scope = new FakeHTMLElement();
        watchExtensionSettings(scope);
        expect(createdObservers).toHaveLength(1);
        expect(createdObservers[0].observing).toBe(true);

        disconnectExtensionSettingsObservers();
        expect(createdObservers[0].observing).toBe(false);
        expect(createdObservers[0].disconnectCount).toBe(1);

        reconnectExtensionSettingsObservers();
        expect(createdObservers[0].observing).toBe(true);
        expect(createdObservers[0].observeCount).toBe(2);

        // Leave clean paused=false state.
        scope.isConnected = false;
        reconnectExtensionSettingsObservers();
    });
});
