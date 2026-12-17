/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { importTabsModule } from '../../support/util/tabs-harness.js';

let loaded = null;
let tryGenerate = null;
let context = null;

const DEBOUNCE_WAIT_MS = 400;

beforeEach(async () => {
    tryGenerate = jest.fn(async () => {});
    context = {
        mainApi: 'openai',
        characterId: 0,
        characters: [{ name: 'Lyra' }],
        name2: 'Lyra',
        chat: [{ mes: 'Hello' }],
        promptManager: { tokenUsage: 4200, tryGenerate },
    };
    loaded = await importTabsModule({ storage: {}, mobile: false, context });
    await loaded.flush();
    await sleep(DEBOUNCE_WAIT_MS);
    tryGenerate.mockClear();
});

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function setVisibility(state) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

describe('top bar Context Size refresh', () => {
    test('shows Context Size and the character name by default on desktop', () => {
        expect(document.getElementById('sb-topbar-title')?.textContent).toBe(`${(4200).toLocaleString()} · Lyra`);
    });

    test('runs no dry-run prompt build on window focus, visibility or page show', async () => {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('pageshow'));
        setVisibility('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        setVisibility('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await loaded.flush();
        await sleep(DEBOUNCE_WAIT_MS);

        expect(tryGenerate).not.toHaveBeenCalled();
    });

    test('still refreshes the character name on window focus', async () => {
        context.characters[0].name = 'Mira';
        context.name2 = 'Mira';
        window.dispatchEvent(new Event('focus'));
        await loaded.flush();

        expect(document.getElementById('sb-topbar-title')?.textContent).toBe(`${(4200).toLocaleString()} · Mira`);
        expect(tryGenerate).not.toHaveBeenCalled();
    });

    test.each([
        'CHAT_CHANGED',
        'MESSAGE_SENT',
        'MESSAGE_RECEIVED',
        'MESSAGE_EDITED',
        'MESSAGE_DELETED',
        'MESSAGE_SWIPED',
        'GENERATION_ENDED',
        'SETTINGS_UPDATED',
        'PRESET_CHANGED',
        'CONNECTION_PROFILE_LOADED',
    ])('runs one dry-run prompt build after %s', async eventName => {
        await loaded.eventSource.emit(loaded.event_types[eventName]);
        await loaded.flush();
        await sleep(DEBOUNCE_WAIT_MS);

        expect(tryGenerate).toHaveBeenCalledTimes(1);
    });

    test('merges the events of one send into one dry-run prompt build', async () => {
        await loaded.eventSource.emit(loaded.event_types.MESSAGE_SENT);
        await loaded.eventSource.emit(loaded.event_types.MESSAGE_RECEIVED);
        await loaded.eventSource.emit(loaded.event_types.GENERATION_ENDED);
        await loaded.flush();
        await sleep(DEBOUNCE_WAIT_MS);

        expect(tryGenerate).toHaveBeenCalledTimes(1);
    });
});
