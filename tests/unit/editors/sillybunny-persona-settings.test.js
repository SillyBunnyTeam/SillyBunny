/** @jest-environment jsdom */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const power_user = {};
const saveSettingsDebounced = jest.fn();
let closed;
const openDialog = jest.fn(({ content }) => {
    document.getElementById('host').append(content);
    return { isOpen: true, closed: new Promise(resolve => { closed = resolve; }) };
});
await jest.unstable_mockModule('../../../public/script.js', () => ({ saveSettingsDebounced }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({ openDialog }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-memory.js', () => ({ isPersonaMemoryOn: () => power_user.sb_persona_chat_memory !== false }));
const { openPersonaSettings } = await import('../../../public/scripts/sillybunny-persona-settings.js');
const { eventSource, event_types } = await import('../../../public/scripts/events.js');

const UPSTREAM = ['persona_show_notifications', 'persona_allow_multi_connections', 'persona_auto_lock'];
const switches = () => [...document.querySelectorAll('#host [role="switch"]')];

beforeEach(async () => {
    closed?.();
    closed = undefined;
    await Promise.resolve();
    jest.clearAllMocks();
    delete power_user.sb_persona_chat_memory;
    document.body.innerHTML = `<div id="host"></div><div id="upstream">${UPSTREAM.map(id => `<label><input id="${id}" type="checkbox"></label>`).join('')}</div>`;
});

afterEach(async () => {
    closed?.();
    closed = undefined;
    await Promise.resolve();
    document.body.replaceChildren();
});

describe('Persona Settings', () => {
    test('is a dialog with the four switches, each showing its value', () => {
        document.getElementById('persona_auto_lock').checked = true;
        openPersonaSettings();
        expect(openDialog).toHaveBeenCalledWith(expect.objectContaining({ tier: 'dialog', title: 'Persona Settings' }));
        expect([...document.querySelectorAll('#host .ds-row-label')].map(label => label.textContent)).toEqual([
            'Persona for Each Chat', 'Show notifications on switching personas',
            'Allow multiple persona connections per character', 'Auto-lock a chosen persona to the chat',
        ]);
        expect(switches().map(input => input.checked)).toEqual([true, false, false, true]);
        openPersonaSettings();
        expect(openDialog).toHaveBeenCalledTimes(1);
    });

    test.each(UPSTREAM.map((id, index) => [id, index + 1]))('the switch of %s runs the handlers of SillyTavern\'s own input, which stays in its place', (id, index) => {
        const input = document.getElementById(id);
        const parent = input.parentElement;
        const onInput = jest.fn(() => input.checked);
        input.addEventListener('input', onInput);
        openPersonaSettings();
        switches()[index].click();
        expect(onInput).toHaveReturnedWith(true);
        expect(onInput).toHaveBeenCalledTimes(1);
        expect(input.parentElement).toBe(parent);
    });

    test('chat memory is on without a saved value, and a change is saved', () => {
        openPersonaSettings();
        switches()[0].click();
        expect(power_user.sb_persona_chat_memory).toBe(false);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
        switches()[0].click();
        expect(power_user.sb_persona_chat_memory).toBe(true);
    });

    test('follows settings that other code changes, until it closes', async () => {
        openPersonaSettings();
        const input = document.getElementById('persona_auto_lock');
        input.checked = true;
        await eventSource.emit(event_types.SETTINGS_UPDATED);
        expect(switches()[3].checked).toBe(true);
        closed();
        await Promise.resolve();
        input.checked = false;
        await eventSource.emit(event_types.SETTINGS_UPDATED);
        expect(switches()[3].checked).toBe(true);
        document.getElementById('host').replaceChildren();
        openPersonaSettings();
        expect(openDialog).toHaveBeenCalledTimes(2);
    });
});
