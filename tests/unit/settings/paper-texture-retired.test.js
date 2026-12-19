/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importTabsModule } from '../../support/util/tabs-harness.js';

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

describe('retired paper texture keys', () => {
    test('booting the shell with the old keys stored neither reads nor writes them and paints no texture state', async () => {
        window.localStorage.clear();
        window.localStorage.setItem('sb-paper-texture-enabled', 'true');
        window.localStorage.setItem('sb-paper-texture-opacity', '60');

        const getItemSpy = jest.spyOn(Storage.prototype, 'getItem');
        const setItemSpy = jest.spyOn(Storage.prototype, 'setItem');

        loaded = await importTabsModule({ storage: null });

        const touchedKeys = [
            ...getItemSpy.mock.calls.map(([key]) => key),
            ...setItemSpy.mock.calls.map(([key]) => key),
        ].filter(key => String(key).startsWith('sb-paper-texture-'));

        expect(touchedKeys).toEqual([]);
        expect(document.documentElement.hasAttribute('data-sb-paper-texture')).toBe(false);
        expect(document.documentElement.style.getPropertyValue('--sb-paper-texture-opacity')).toBe('');
        expect(window.localStorage.getItem('sb-paper-texture-enabled')).toBe('true');
        expect(window.localStorage.getItem('sb-paper-texture-opacity')).toBe('60');
    });

    test('values that the old setting would have rejected boot without an error and leave no texture group', async () => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});

        loaded = await importTabsModule({
            storage: {
                'sb-paper-texture-enabled': 'maybe',
                'sb-paper-texture-opacity': 'not a number',
            },
        });

        expect(errors.mock.calls.filter(([message]) => /paper/i.test(String(message)))).toEqual([]);
        expect(document.getElementById('sb-paper-texture-settings')).toBeNull();
        expect(document.documentElement.hasAttribute('data-sb-paper-texture')).toBe(false);
        expect(window.localStorage.getItem('sb-paper-texture-enabled')).toBe('maybe');
        expect(window.localStorage.getItem('sb-paper-texture-opacity')).toBe('not a number');
    });
});
