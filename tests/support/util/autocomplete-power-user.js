import { jest } from '@jest/globals';

export async function mockAutocompletePowerUser() {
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
    return mockPowerUser;
}
