/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for Home clicks. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const scripts = '../../../public/scripts/';
const home = `${scripts}sillybunny-home/`;
const menu = { openHomeMenu: jest.fn(), openAssistantMenu: jest.fn(), openChatMenu: jest.fn() };
let menuLoad;
jest.unstable_mockModule(`${home}menu.js`, () => menuLoad.promise);

const avatar = 'default_AssistantReisen.png';
const panelMarkup = `<div class="welcomePanel">
    <button class="sbHomeMenuButton"></button>
    <div data-sb-home-list="assistants"></div>
    <div class="recentChat" data-avatar="${avatar}" data-file="First"><button class="chatMenu"></button></div>
</div>`;
const getItem = jest.fn(key => localStorage.getItem(key));
const callGenericPopup = jest.fn();
jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: [{ name: 'Reisen', avatar }], chat: [], displayVersion: '', system_avatar: '', this_chid: undefined,
    getCurrentChatId: jest.fn(), getRequestHeaders: () => ({}), getMobileThumbnailUrl: () => '', getThumbnailUrl: jest.fn(),
    event_types: {}, eventSource: {}, getCharacters: jest.fn(), printCharactersDebounced: jest.fn(), saveSettingsDebounced: jest.fn(),
    deleteCharacterChatByName: jest.fn(), doNewChat: jest.fn(), openCharacterChat: jest.fn(), renameGroupOrCharacterChat: jest.fn(),
    selectCharacterById: jest.fn(), setActiveCharacter: jest.fn(), setActiveGroup: jest.fn(),
}));
jest.unstable_mockModule(`${scripts}group-chats.js`, () => ({
    groups: [], deleteGroupChatByName: jest.fn(), getGroupAvatar: jest.fn(), openGroupById: jest.fn(), openGroupChat: jest.fn(),
}));
jest.unstable_mockModule(`${scripts}extensions.js`, () => ({ extension_settings: {} }));
jest.unstable_mockModule(`${scripts}i18n.js`, createI18nMock);
jest.unstable_mockModule(`${scripts}popup.js`, () => ({ callGenericPopup, POPUP_TYPE: { INPUT: 3 }, POPUP_RESULT: {}, Popup: jest.fn() }));
jest.unstable_mockModule(`${scripts}templates.js`, () => ({ renderTemplateAsync: async name => name === 'chatRename' ? 'Rename' : panelMarkup }));
jest.unstable_mockModule(`${scripts}util/AccountStorage.js`, () => ({ accountStorage: { getItem } }));
jest.unstable_mockModule(`${scripts}utils.js`, () => ({
    clamp: jest.fn(), flashHighlight: jest.fn(), isElementInViewport: jest.fn(), sortMoments: jest.fn(), timestampToMoment: jest.fn(),
}));
jest.unstable_mockModule(`${scripts}sillybunny-editor/adapters/utility-dialogs.js`, () => ({ utilityFormOptions: jest.fn() }));
jest.unstable_mockModule(`${scripts}sillybunny-editor/list-shell.js`, () => ({ loadListEditorStyles: jest.fn() }));
jest.unstable_mockModule(`${scripts}sillybunny-temporary-chat.js`, () => ({ leaveTemporaryChat: jest.fn() }));
jest.unstable_mockModule(`${scripts}sillybunny-conversation.js`, () => ({ loadConversationWelcomeChats: async () => [] }));
jest.unstable_mockModule(`${home}getting-started-boot.js`, () => ({}));
jest.unstable_mockModule(`${home}welcome-boot.js`, () => ({}));
jest.unstable_mockModule(`${home}assistant-managed-app.js`, () => ({
    createAppManagedAssistants: () => ({ refreshStatus: jest.fn(), waitForFirstAnswer: jest.fn(), getManaged: jest.fn(), keepCardsCurrent: jest.fn() }),
}));

beforeEach(async () => {
    jest.resetModules();
    jest.clearAllMocks();
    menuLoad = Promise.withResolvers();
    window.fetch = async () => ({ ok: true, json: async () => [] });
    window.ResizeObserver = class { observe() {} disconnect() {} };
    localStorage.setItem('WelcomePage_PanelMode', 'compact');
    localStorage.setItem('WelcomePage_LastMode', 'conversation');
    document.body.innerHTML = '<div id="chat"></div>';
    const { openWelcomeScreen } = await import(`${scripts}welcome-screen.js`);
    await openWelcomeScreen();
    getItem.mockClear();
});

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    delete window.fetch;
    delete window.ResizeObserver;
    jest.restoreAllMocks();
});

describe.each([
    ['Home', '.sbHomeMenuButton', menu.openHomeMenu],
    ['assistant', '.sbHomeRowMenu', menu.openAssistantMenu],
    ['chat', '.chatMenu', menu.openChatMenu],
])('loading the %s menu', (name, selector, open) => {
    test('only the first click opens the menu and decides keyboard focus', async () => {
        const trigger = document.querySelector(selector);
        trigger.click();
        await nextTurn();
        trigger.dispatchEvent(new MouseEvent('click', { detail: 1 }));
        expect(open).not.toHaveBeenCalled();
        menuLoad.resolve(menu);
        await nextTurn();

        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0]).toBe(trigger);
        expect(open.mock.calls[0].at(-1).keyboard).toBe(true);

        trigger.dispatchEvent(new MouseEvent('click', { detail: 1 }));
        await nextTurn();
        expect(open).toHaveBeenCalledTimes(2);
        expect(open.mock.calls[1].at(-1).keyboard).toBe(false);
    });

    test('a trigger that left the page cannot open a menu', async () => {
        const trigger = document.querySelector(selector);
        trigger.click();
        trigger.remove();
        menuLoad.resolve(menu);
        await nextTurn();
        expect(open).not.toHaveBeenCalled();
    });

    test('a failed import logs once and releases the trigger for a retry', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const failure = new Error('menu unavailable');
        const trigger = document.querySelector(selector);
        trigger.click();
        await nextTurn();
        menuLoad.reject(failure);
        await nextTurn();
        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(`Could not open the ${name} menu.`, failure);
        expect(open).not.toHaveBeenCalled();

        menuLoad = Promise.withResolvers();
        trigger.click();
        menuLoad.resolve(menu);
        await nextTurn();
        expect(open).toHaveBeenCalledTimes(1);
    });
});

test.each(['.sbHomeRowMenu', '.chatMenu'])('%s needs the original panel even if the trigger stays connected', async (selector) => {
    const trigger = document.querySelector(selector);
    trigger.click();
    document.body.append(trigger);
    document.querySelector('.welcomePanel').remove();
    menuLoad.resolve(menu);
    await nextTurn();
    expect(menu.openAssistantMenu).not.toHaveBeenCalled();
    expect(menu.openChatMenu).not.toHaveBeenCalled();
});

test('different triggers keep independent snapshots from their first clicks', async () => {
    const { getSharedGettingStartedState } = await import(`${home}getting-started.js`);
    const panel = document.querySelector('.welcomePanel');
    const row = panel.querySelector('.recentChat');
    const readRow = jest.spyOn(row, 'getAttribute');
    const clickAll = () => {
        panel.querySelector('.sbHomeMenuButton').click();
        panel.querySelector('.sbHomeRowMenu').click();
        panel.querySelector('.chatMenu').click();
    };
    clickAll();
    localStorage.setItem('WelcomePage_PanelMode', 'list');
    localStorage.setItem('WelcomePage_LastMode', 'roleplay');
    getSharedGettingStartedState().setHidden(true);
    row.dataset.file = 'Second';
    clickAll();
    expect(getItem.mock.calls).toEqual([['WelcomePage_PanelMode'], ['WelcomePage_LastMode']]);
    expect(readRow.mock.calls.filter(([key]) => key === 'data-file')).toHaveLength(1);
    menuLoad.resolve(menu);
    await nextTurn();

    expect(menu.openHomeMenu.mock.calls[0][1]).toEqual({ displayMode: 'compact', gettingStartedHidden: false });
    expect(menu.openAssistantMenu.mock.calls[0][1].lastMode).toBe('conversation');
    expect(menu.openAssistantMenu.mock.calls[0][2].bounds).toBe(panel);
    expect(menu.openChatMenu.mock.calls[0][2].bounds).toBe(panel);
    menu.openChatMenu.mock.calls[0][1].rename();
    await nextTurn();
    expect(callGenericPopup).toHaveBeenCalledWith('Rename', 3, 'First');
});
