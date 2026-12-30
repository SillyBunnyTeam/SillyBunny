/**
 * @jest-environment jsdom
 */
import { describe, expect, jest, test } from '@jest/globals';

const pub = path => `../../../public/${path}`;
const settle = () => new Promise(resolve => setTimeout(resolve));
const shell = { showChat: jest.fn(), closePages: jest.fn() };
const root = document.documentElement;

/** The module on a page whose open chat is the one of a character, of a group, a Conversation, or none. */
async function load({ this_chid = 0, selected_group = null, isHome = false, online_status = 'Connected', conversation = { conversationWorkspaceOpen: false }, profile = '', state = 'online' } = {}) {
    jest.resetModules();
    jest.clearAllMocks();
    const listeners = new Map();
    const characters = [{ name: 'Maren Holt', avatar: 'maren.png' }, { name: 'Ada', avatar: 'ada.png' }];
    jest.unstable_mockModule(pub('script.js'), () => ({
        this_chid, characters, online_status, name1: 'Robin', getGeneratingModel: () => 'anthropic/claude-sonnet-5.6',
        event_types: { CHAT_CHANGED: 'chat', PERSONA_CHANGED: 'persona' },
        eventSource: { on: (event, listener) => listeners.set(event, listener) },
    }));
    jest.unstable_mockModule(pub('scripts/group-chats.js'), () => ({ groups: [{ id: '7', name: 'The Harbour' }], selected_group }));
    jest.unstable_mockModule(pub('scripts/sillybunny-home-state.js'), () => ({ isHomeActive: () => isHome }));
    jest.unstable_mockModule(pub('scripts/sillybunny-conversation/state.js'), () => ({ conversationState: conversation }));
    jest.unstable_mockModule(pub('scripts/sillybunny-conversation/context.js'), () => ({
        getConversationGroupById: id => (id ? { id, name: 'Night Shift', members: ['ada.png'] } : null),
        getCurrentCharacter: () => characters[1],
    }));
    jest.unstable_mockModule(pub('scripts/sillybunny-conversation/personas.js'), () => ({ getConnectionProfiles: () => [{ name: 'Fast', model: 'kimi-k3' }] }));
    jest.unstable_mockModule(pub('scripts/sillybunny-conversation/settings-store.js'), () => ({ getSettings: () => ({ connection_profile: profile }) }));
    delete root.dataset.sbSettingsOpen;
    root.dataset.sbConnection = state;
    document.body.innerHTML = '<div id="sheld"></div><div id="right-nav-panel"></div>';
    window.SillyBunnyShell = shell;
    return { ...await import('../../../public/scripts/sillybunny-open-chat.js'), listeners };
}

describe('the open chat', () => {
    const roleplay = { name: 'Maren Holt', from: { avatar: 'maren.png' }, persona: 'Robin', model: 'anthropic/claude-sonnet-5.6', connection: 'online', isCovered: false };
    const inConversation = { conversationWorkspaceOpen: true };

    test.each([
        ['of a character', {}, roleplay],
        ['of a group', { selected_group: '7' }, { ...roleplay, name: 'The Harbour', from: { group: '7' } }],
        ['without a connection', { online_status: 'no_connection', state: 'offline' }, { ...roleplay, model: '', connection: 'offline' }],
        ['in Conversation mode', { conversation: inConversation }, { ...roleplay, name: 'Ada', from: { avatar: 'ada.png' } }],
        ['in Conversation mode with a connection profile of its own', { conversation: inConversation, profile: 'Fast' }, { ...roleplay, name: 'Ada', from: { avatar: 'ada.png' }, model: 'kimi-k3' }],
        ['in Conversation mode with a group', { conversation: { ...inConversation, conversationSelectedGroupId: 'g' } }, { ...roleplay, name: 'Night Shift', from: { conversation: 'g' } }],
        ['on Home', { isHome: true }, null],
        ['when none is open', { this_chid: null }, null],
    ])('%s', async (_name, state, expected) => {
        const { readOpenChat } = await load(state);
        expect(readOpenChat()).toEqual(expected);
    });

    test.each([
        ['a page of the shell', () => { root.dataset.sbSettingsOpen = 'true'; }],
        ['the character drawer', () => { document.getElementById('right-nav-panel').classList.add('openDrawer'); }],
    ])('is covered by %s, and who follows it hears of that', async (_name, cover) => {
        const { followOpenChat, isChatCovered, readOpenChat } = await load();
        const listener = jest.fn();
        followOpenChat(listener);
        expect(isChatCovered()).toBe(false);
        cover();
        await settle();
        expect(listener).toHaveBeenCalled();
        expect([isChatCovered(), readOpenChat().isCovered]).toEqual([true, true]);
    });

    test('follows the connection and the events of the app', async () => {
        const { followOpenChat, listeners } = await load();
        const listener = jest.fn();
        followOpenChat(listener);
        root.dataset.sbConnection = 'offline';
        await settle();
        expect(listener).toHaveBeenCalledTimes(1);
        listeners.get('persona')();
        expect(listener).toHaveBeenCalledTimes(2);
    });

    test('of Roleplay lies under Conversation mode, and a Conversation keeps its mode as its pages close', async () => {
        const conversation = await load({ conversation: inConversation });
        expect([conversation.isChatCovered(), conversation.readOpenChat().isCovered]).toEqual([true, false]);
        conversation.showOpenChat();
        expect([shell.closePages.mock.calls.length, shell.showChat.mock.calls.length]).toEqual([1, 0]);
        const { showOpenChat } = await load();
        showOpenChat();
        expect([shell.closePages.mock.calls.length, shell.showChat.mock.calls.length]).toEqual([0, 1]);
    });
});
