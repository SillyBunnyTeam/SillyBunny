/** @jest-environment jsdom */
import { afterAll, beforeEach, describe, expect, test } from '@jest/globals';

import { importPowerUserModule } from '../../support/util/power-user-harness.js';

document.body.innerHTML = `
    <select id="themes"></select>
    <textarea id="customCSS"></textarea>
    <input id="customCSSEnabled" type="checkbox" />
    <div id="main-text-color-picker"></div>
`;

const DEBOUNCE_MS = 30;
const THEME_UPDATED = 'theme_updated';

// The harness passes debounced functions through unchanged. A trailing timer stands in for the real debounce,
// so the count of THEME_UPDATED events matches what an extension's listener receives.
function trailingDebounce(fn) {
    let timer = null;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), DEBOUNCE_MS);
    };
}

const { powerUser, mocks, runReady, cleanup } = await importPowerUserModule({
    script: {
        event_types: {
            SETTINGS_UPDATED: 'settings_updated',
            APP_READY: 'app_ready',
            CHAT_CHANGED: 'chat_changed',
            CHARACTER_EDITED: 'character_edited',
            THEME_UPDATED,
        },
    },
    utils: { debounce: trailingDebounce },
});
const initialDefaults = structuredClone(powerUser.power_user);
await runReady();

afterAll(() => {
    cleanup();
});

function makeTheme(name, color) {
    return {
        name,
        main_text_color: color,
        italics_text_color: color,
        underline_text_color: color,
        quote_text_color: color,
        blur_tint_color: color,
        chat_tint_color: color,
        user_mes_blur_tint_color: color,
        bot_mes_blur_tint_color: color,
        shadow_color: color,
        border_color: color,
        custom_css: '',
    };
}

const themes = [makeTheme('Theme A', 'rgba(10, 10, 10, 1)'), makeTheme('Theme B', 'rgba(200, 200, 200, 1)')];

const settle = () => new Promise(resolve => setTimeout(resolve, DEBOUNCE_MS * 4));
const themeUpdates = () => mocks.eventSource.emit.mock.calls.filter(([event]) => event === THEME_UPDATED).length;

async function loadSettings() {
    $('#themes').empty();
    await powerUser.loadPowerUserSettings(
        { power_user: { ...structuredClone(initialDefaults), theme: 'Theme A', custom_css: '' } },
        { themes: themes.map(theme => ({ ...theme })), context: [], instruct: [], sysprompt: [], reasoning: [] },
    );
}

describe('THEME_UPDATED', () => {
    beforeEach(async () => {
        await loadSettings();
        await settle();
        mocks.eventSource.emit.mockClear();
    });

    test('one colour change sends one event', async () => {
        document.getElementById('main-text-color-picker').dispatchEvent(new CustomEvent('change', { detail: { rgba: 'rgba(1, 2, 3, 1)' } }));
        await settle();

        expect(powerUser.power_user.main_text_color).toBe('rgba(1, 2, 3, 1)');
        expect(themeUpdates()).toBe(1);
    });

    test('a theme switch sends one event, not one per colour', async () => {
        await powerUser.switchUiTheme('Theme B');
        await settle();

        expect(powerUser.power_user.main_text_color).toBe('rgba(200, 200, 200, 1)');
        expect(themeUpdates()).toBe(1);
    });

    test('loading the settings at start sends one event', async () => {
        await loadSettings();
        await settle();

        expect(themeUpdates()).toBe(1);
    });
});
