import { afterEach, describe, expect, jest, test } from '@jest/globals';

// Seed minimal localStorage so i18n module load stays quiet in Node Jest.
if (!global.localStorage) {
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

// i18n.js creates its MutationObserver while the module loads, and Node has none.
if (!global.MutationObserver) {
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}
const mockPowerUser = {
    stscript: {
        autocomplete: {
            state: 1,
            showInAllMacroFields: false,
        },
    },
    experimental_macro_engine: false,
};

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: mockPowerUser,
    registerDebugFunction: jest.fn(),
    fuzzySearchCharacters: jest.fn(() => []),
    fuzzySearchGroups: jest.fn(() => []),
    loadMovingUIState: jest.fn(),
    playMessageSound: jest.fn(),
}));

await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    updateSecretDisplay: jest.fn(),
}));

const {
    disconnectExtensionSettingsObservers,
    reconnectExtensionSettingsObservers,
    watchExtensionSettings,
} = await import('../../../public/scripts/sillybunny-settings-presentation.js');

const originalGlobals = {
    document: global.document,
    window: global.window,
    HTMLElement: global.HTMLElement,
    Element: global.Element,
    MutationObserver: global.MutationObserver,
    localStorage: global.localStorage,
    fetch: global.fetch,
    scheduler: global.scheduler,
    $: global.$,
};

afterEach(() => {
    jest.clearAllMocks();
    mockPowerUser.stscript.autocomplete.state = 1;
    mockPowerUser.stscript.autocomplete.showInAllMacroFields = false;
    global.document = originalGlobals.document;
    global.window = originalGlobals.window;
    global.HTMLElement = originalGlobals.HTMLElement;
    global.Element = originalGlobals.Element;
    global.MutationObserver = originalGlobals.MutationObserver;
    global.localStorage = originalGlobals.localStorage;
    global.fetch = originalGlobals.fetch;
    global.scheduler = originalGlobals.scheduler;
    global.$ = originalGlobals.$;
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
