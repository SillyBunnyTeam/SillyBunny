/**
 * @jest-environment jsdom
 */
import { describe, expect, jest, test } from '@jest/globals';

const pub = path => `../../../public/${path}`;
const settle = () => new Promise(resolve => setTimeout(resolve));
const beforeReturn = jest.fn();
const showChat = jest.fn();

/** The button, on a page whose open chat is the one of a character, of a group, or none. */
async function load({ this_chid = 0, selected_group = null, isHome = false } = {}) {
    jest.resetModules();
    jest.clearAllMocks();
    const listeners = new Map();
    jest.unstable_mockModule(pub('script.js'), () => ({
        this_chid,
        characters: [{ name: 'Maren Holt' }],
        event_types: { CHAT_CHANGED: 'chat', CHARACTER_RENAMED: 'renamed' },
        eventSource: { on: (event, listener) => listeners.set(event, listener) },
    }));
    jest.unstable_mockModule(pub('scripts/group-chats.js'), () => ({ groups: [{ id: '7', name: 'The Harbour' }], selected_group }));
    jest.unstable_mockModule(pub('scripts/sillybunny-home-state.js'), () => ({ isHomeActive: () => isHome }));
    delete document.documentElement.dataset.sbSettingsOpen;
    document.body.innerHTML = '<div id="sheld"></div><div id="right-nav-panel"></div>';
    window.SillyBunnyShell = { showChat };
    const { createReturnToChat } = await import('../../../public/scripts/sillybunny-open-chat.js');
    return { button: createReturnToChat(beforeReturn), listeners };
}

describe('the way back to the open chat', () => {
    const root = document.documentElement;

    test.each([
        ['a page of the shell', () => { root.dataset.sbSettingsOpen = 'true'; }],
        ['Conversation mode', () => { document.getElementById('sheld').dataset.sbConversationMode = 'on'; }],
        ['the character drawer', () => { document.getElementById('right-nav-panel').classList.add('openDrawer'); }],
    ])('is there while %s lies over the chat, and names the character', async (_name, cover) => {
        const { button } = await load();
        expect(button.hidden).toBe(true);
        cover();
        await settle();
        expect(button.hidden).toBe(false);
        expect(button.textContent).toBe('Maren Holt');
    });

    test.each([
        ['a group', { selected_group: '7' }, 'The Harbour'],
        ['Home', { isHome: true }, ''],
        ['no chat', { this_chid: null }, ''],
    ])('on %s', async (_name, state, name) => {
        const { button, listeners } = await load(state);
        root.dataset.sbSettingsOpen = 'true';
        listeners.get('chat')();
        expect([button.textContent, button.hidden]).toEqual([name, name === '']);
    });

    test('closes the list and then the pages', async () => {
        const { button } = await load();
        button.click();
        expect(beforeReturn).toHaveBeenCalledTimes(1);
        expect(showChat).toHaveBeenCalledTimes(1);
        expect(beforeReturn.mock.invocationCallOrder[0]).toBeLessThan(showChat.mock.invocationCallOrder[0]);
    });
});
