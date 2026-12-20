/** @jest-environment jsdom */

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const writeExtensionField = jest.fn();
const writePresetExtensionField = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: [{ avatar: 'ann.png', data: { extensions: {} } }],
    saveSettingsDebounced: jest.fn(),
    substituteParams: value => value,
    substituteParamsExtended: value => value,
    this_chid: 0,
}));
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: { regex: [] }, writeExtensionField }));
await jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({ getPresetManager: () => ({ writePresetExtensionField }) }));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ regexFromString: () => null }));
await jest.unstable_mockModule('../../../public/lib.js', () => ({ lodash: { set: jest.fn() } }));

const { saveScriptsByType, SCRIPT_TYPES } = await import('../../../public/scripts/extensions/regex/engine.js');

const scripts = [{ id: 'a' }];
const saved = jest.fn();
const noteSave = event => saved(event.detail);

beforeEach(() => {
    jest.resetAllMocks();
    window.addEventListener('sb:regex-scripts-saved', noteSave);
});

afterEach(() => window.removeEventListener('sb:regex-scripts-saved', noteSave));

describe('sb:regex-scripts-saved', () => {
    test.each(['GLOBAL', 'SCOPED', 'PRESET'])('a save of the %s list sends its type and the scripts that were saved', async (name) => {
        await saveScriptsByType(scripts, SCRIPT_TYPES[name]);
        expect(saved.mock.calls).toEqual([[{ type: SCRIPT_TYPES[name], scripts }]]);
    });

    test.each([
        ['SCOPED', writeExtensionField],
        ['PRESET', writePresetExtensionField],
    ])('the %s list sends it after the save only, and never when the save fails', async (name, write) => {
        let refuse;
        write.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
        const save = saveScriptsByType(scripts, SCRIPT_TYPES[name]);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(write).toHaveBeenCalledTimes(1);
        expect(saved).not.toHaveBeenCalled();
        refuse(new TypeError('Failed to fetch'));
        await expect(save).rejects.toThrow('Failed to fetch');
        expect(saved).not.toHaveBeenCalled();
    });
});
