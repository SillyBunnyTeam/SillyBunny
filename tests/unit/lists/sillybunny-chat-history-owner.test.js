/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { TextEncoder } from 'node:util';

// The archive helpers read this global when they load, and jsdom does not have it.
globalThis.TextEncoder ??= TextEncoder;

const pub = path => `../../../public/${path}`;
const DAY = 24 * 60 * 60 * 1000;
const NAMES = ['alpha', 'beta', 'gamma', 'open'];

let app;
let confirmDestructiveAction;
let openPopover;

/** Chat History with the module's own access to the app, over mocks of the app's modules. `groupId` is the open group, if any. */
async function openChatHistory({ groupId = null } = {}) {
    jest.resetModules();
    app = {
        characters: [{ avatar: 'ann.png', name: 'Ann' }, { avatar: 'ben.png', name: 'Ben' }],
        character: groupId ? undefined : 0,
        chat: 'open',
        infos: NAMES.map((name, index) => ({ file_id: name, file_name: `${name}.jsonl`, last_mes: Date.now() - (index + 1) * 40 * DAY })),
        deleteCharacterChatByName: jest.fn(async () => true),
        deleteGroupChatByName: jest.fn(async () => true),
        getPastCharacterChats: jest.fn(async () => (groupId ? [] : app.infos)),
        getGroupPastChats: jest.fn(async () => app.infos),
        displayPastChats: jest.fn(async () => {}),
    };
    confirmDestructiveAction = jest.fn(async () => true);
    openPopover = jest.fn();
    jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (values[index] ?? ''), ''),
    }));
    jest.unstable_mockModule(pub('scripts/sillybunny-action-menu.js'), () => ({ openPopover, closeActionMenu: jest.fn(), openActionMenu: jest.fn() }));
    jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({ confirmDestructiveAction }));
    jest.unstable_mockModule(pub('scripts/sillybunny-haptics.js'), () => ({ haptic: jest.fn() }));
    // The real module exports no `selected_group`. The character is a key that is read late, because a mock copies its exports once.
    jest.unstable_mockModule(pub('script.js'), () => ({
        characters: app.characters,
        this_chid: groupId ? undefined : { toString: () => String(app.character) },
        getPastCharacterChats: app.getPastCharacterChats,
        deleteCharacterChatByName: app.deleteCharacterChatByName,
        displayPastChats: app.displayPastChats,
        getRequestHeaders: () => ({}),
        getCurrentChatDetails: () => ({ characterName: groupId ? 'The Group' : app.characters[app.character]?.name }),
    }));
    jest.unstable_mockModule(pub('scripts/group-chats.js'), () => ({
        selected_group: groupId,
        getGroupPastChats: app.getGroupPastChats,
        deleteGroupChatByName: app.deleteGroupChatByName,
    }));
    jest.unstable_mockModule(pub('scripts/utils.js'), () => ({ timestampToMoment: value => ({ valueOf: () => value ?? NaN }), download: jest.fn() }));
    globalThis.SillyTavern = { getContext: () => ({ getCurrentChatId: () => app.chat }) };
    globalThis.toastr = { error: jest.fn() };

    const { createChatHistorySelection } = await import(pub('scripts/sillybunny-chat-history-selection.js'));
    const [surface, header, headerStart, headerEnd, titleNode, body, list] = Array.from({ length: 7 }, () => document.createElement('div'));
    header.append(headerStart, titleNode, headerEnd);
    body.append(list);
    surface.append(header, body);
    document.body.append(surface);
    for (const name of NAMES) {
        const row = document.createElement('div');
        row.className = 'sb-chat-history-row';
        row.dataset.sbListKey = `chat:${name}`;
        list.append(row);
    }
    const history = createChatHistorySelection({ frame: { surface, header, headerStart, headerEnd, titleNode, body, search: null, closeButton: null }, list, openRowMenu: jest.fn() });
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    return {
        history,
        selection: history.selection,
        async act(id, keys) {
            history.selection.enter(null);
            history.selection.select(keys.map(name => `chat:${name}`));
            body.nextElementSibling.querySelector(`[data-action-id="${id}"]`).click();
            for (let turn = 0; turn < 20; turn++) await settle();
        },
        async rule(label, value) {
            history.menuSection(document.body).items.find(item => item.label === label).onSelect();
            const { content } = openPopover.mock.lastCall[0];
            content.querySelector('input').value = String(value);
            content.querySelector('.sb-chat-history-rule__submit').click();
            for (let turn = 0; turn < 5; turn++) await settle();
            return content;
        },
    };
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ result: '{}\n' }) }));
    URL.createObjectURL = jest.fn(() => 'blob:zip');
    URL.revokeObjectURL = jest.fn();
    HTMLAnchorElement.prototype.click = jest.fn();
    globalThis.JSZip = class {
        file() {}
        async generateAsync() { return new Uint8Array([1]); }
    };
});

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
    for (const name of ['SillyTavern', 'toastr', 'fetch', 'JSZip']) delete globalThis[name];
});

const selected = selection => [...selection.selectedKeys].sort();
const exportRequests = () => globalThis.fetch.mock.calls.map(([, options]) => JSON.parse(options.body)).map(({ is_group, avatar_url, file }) => ({ is_group, avatar_url, file }));

describe('in a group chat', () => {
    test('Delete deletes the chats of the group, and turns off the toast that each failure would show', async () => {
        const { act } = await openChatHistory({ groupId: 'group-1' });
        await act('delete', ['alpha', 'beta']);
        expect(app.deleteGroupChatByName.mock.calls).toEqual([['group-1', 'alpha', { toastFailure: false }], ['group-1', 'beta', { toastFailure: false }]]);
        expect(app.deleteCharacterChatByName).not.toHaveBeenCalled();
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('Export asks for group chats', async () => {
        const { act } = await openChatHistory({ groupId: 'group-1' });
        await act('export', ['alpha', 'beta']);
        expect(exportRequests().map(({ is_group, file }) => [is_group, file])).toEqual([[true, 'alpha.jsonl'], [true, 'beta.jsonl']]);
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('a rule picks among the chats of the group', async () => {
        const { rule, selection } = await openChatHistory({ groupId: 'group-1' });
        await rule('Keep Newest…', 2);
        expect(app.getGroupPastChats).toHaveBeenCalledWith('group-1');
        expect(selected(selection)).toEqual(['chat:beta', 'chat:gamma']);
    });
});

describe('when the user opens something else during a delete', () => {
    test('another character stops the run: its chats are left alone and not selected, and the rest count as failed in one toast', async () => {
        const { act, selection } = await openChatHistory();
        app.deleteCharacterChatByName.mockImplementationOnce(async () => {
            app.character = 1;
            app.chat = 'a chat of Ben';
            return true;
        });
        await act('delete', ['alpha', 'beta', 'gamma']);
        expect(app.deleteCharacterChatByName.mock.calls).toEqual([[0, 'alpha']]);
        expect(globalThis.toastr.error.mock.calls).toEqual([['2 of 3 chats could not be deleted']]);
        expect(selection.isActive).toBe(false);
    });

    test('a chat of the run that is open now is not deleted, and the others still go', async () => {
        const { act } = await openChatHistory();
        app.deleteCharacterChatByName.mockImplementationOnce(async () => {
            app.chat = 'beta';
            return true;
        });
        await act('delete', ['alpha', 'beta', 'gamma']);
        expect(app.deleteCharacterChatByName.mock.calls).toEqual([[0, 'alpha'], [0, 'gamma']]);
        expect(globalThis.toastr.error.mock.calls).toEqual([['1 of 3 chats could not be deleted']]);
    });

    test('a character that moved in the list is still the one whose chats go', async () => {
        const { act } = await openChatHistory();
        app.deleteCharacterChatByName.mockImplementationOnce(async () => {
            app.characters.reverse();
            app.character = 1;
            return true;
        });
        await act('delete', ['alpha', 'beta']);
        expect(app.deleteCharacterChatByName.mock.calls).toEqual([[0, 'alpha'], [1, 'beta']]);
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('an export goes on with the character that it started with', async () => {
        const { act } = await openChatHistory();
        globalThis.fetch.mockImplementationOnce(async () => {
            app.character = 1;
            return { ok: true, json: async () => ({ result: '{}\n' }) };
        });
        await act('export', NAMES.slice(0, 3));
        expect(exportRequests().map(({ is_group, avatar_url }) => [is_group, avatar_url])).toEqual([[false, 'ann.png'], [false, 'ann.png'], [false, 'ann.png']]);
    });
});

describe('a rule whose chats cannot be read', () => {
    test.each([
        ['the request fails', () => app.getPastCharacterChats.mockRejectedValue(new TypeError('Failed to fetch'))],
        ['the answer is empty, although the list shows chats', () => app.getPastCharacterChats.mockResolvedValue([])],
    ])('says so when %s, and selects nothing', async (_, arrange) => {
        const { rule, selection } = await openChatHistory();
        arrange();
        const content = await rule('Select Older Than…', 7);
        expect(globalThis.toastr.error.mock.calls).toEqual([['Could not load chat data. Try reloading the page.']]);
        expect(content.querySelector('[role="status"]').textContent).toBe('');
        expect(content.querySelector('.sb-chat-history-rule__submit').disabled).toBe(false);
        expect(selection.isActive).toBe(false);
    });
});
