/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { TextEncoder } from 'node:util';

// The archive helpers read this global when they load, and jsdom does not have it.
globalThis.TextEncoder ??= TextEncoder;

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
}));
const openPopover = jest.fn();
const closeActionMenu = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openPopover, closeActionMenu, openActionMenu: jest.fn() }));
const confirmDestructiveAction = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-haptics.js', () => ({ haptic: jest.fn() }));

const { createChatHistorySelection } = await import('../../../public/scripts/sillybunny-chat-history-selection.js');
const { releaseRowIds } = await import('../../../public/scripts/sillybunny-editor/rows.js');

/** Chats as the list returns them: newest first, `open` is the open chat. */
function chatsOf(entries) {
    return entries.map(([name, daysAgo]) => ({ name, lastMessage: daysAgo === null ? 0 : NOW - daysAgo * DAY }));
}

function createFrame() {
    const surface = document.createElement('section');
    const header = document.createElement('header');
    const headerStart = document.createElement('div');
    const headerEnd = document.createElement('div');
    const titleNode = document.createElement('h2');
    titleNode.textContent = 'Chat History';
    const menuButton = document.createElement('button');
    menuButton.type = 'button';
    menuButton.setAttribute('aria-label', 'Menu');
    headerEnd.append(menuButton);
    header.append(headerStart, titleNode, headerEnd);
    const body = document.createElement('div');
    const list = document.createElement('div');
    list.tabIndex = -1;
    body.append(list);
    surface.append(header, body);
    document.body.append(surface);
    return { frame: { surface, header, headerStart, headerEnd, titleNode, body, search: null, closeButton: null }, list, menuButton };
}

function addRow(list, name) {
    const row = document.createElement('div');
    row.className = 'select_chat_block sb-chat-history-row';
    row.tabIndex = 0;
    row.dataset.sbListKey = `chat:${name}`;
    const title = document.createElement('span');
    title.className = 'select_chat_block_filename';
    title.textContent = name;
    const menu = document.createElement('button');
    menu.type = 'button';
    menu.setAttribute('aria-haspopup', 'menu');
    row.append(title, menu);
    list.append(row);
    return row;
}

function setUp({ chats = chatsOf([['alpha', 1], ['beta', 10], ['gamma', 40], ['delta', 100], ['open', 200]]), shown = chats, search = null, open = 'open', canEnter = () => true, deleteChat, exportChat } = {}) {
    const { frame, list, menuButton } = createFrame();
    frame.search = search;
    for (const chat of shown) addRow(list, chat.name);
    const api = {
        listChats: jest.fn(async () => chats),
        openChatName: jest.fn(() => open),
        openOwner: jest.fn(async () => ({ groupId: null, avatar: 'seraphina.png', name: 'Seraphina' })),
        deleteChat: deleteChat ?? jest.fn(async () => true),
        exportChat: exportChat ?? jest.fn(async (owner, name) => `{"chat":"${name}"}\n`),
        chatsChanged: jest.fn(async () => {}),
        saveFile: jest.fn(),
        loadJsZip: jest.fn(async () => class FakeZip {
            constructor() { this.files = []; }
            file(name, data) { this.files.push({ name, data }); }
            async generateAsync() { return new Uint8Array([JSON.stringify(this.files).length]); }
        }),
        now: () => NOW,
    };
    const rowMenu = jest.fn();
    const history = createChatHistorySelection({ frame, list, api, canEnter, openRowMenu: rowMenu });
    return { frame, list, menuButton, api, history, rowMenu, selection: history.selection };
}

const keysOf = selection => [...selection.selectedKeys].sort();
const rowOf = (list, name) => list.querySelector(`[data-sb-list-key="chat:${name}"]`);
const action = (frame, id) => frame.body.nextElementSibling.querySelector(`[data-action-id="${id}"]`);

/** The control that a popover of the module holds, found by what the user reads. */
function popoverContent() {
    return openPopover.mock.lastCall[0].content;
}
const buttonNamed = (root, label) => [...root.querySelectorAll('button')].find(button => button.textContent.trim() === label);

async function runRule(history, label, menuButton, value) {
    const item = history.menuSection(menuButton).items.find(candidate => candidate.label === label);
    item.onSelect();
    const content = popoverContent();
    if (value !== undefined) {
        const input = content.querySelector('input');
        input.value = String(value);
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    buttonNamed(content, 'Select').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    return content;
}

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
});

afterEach(() => {
    releaseRowIds(document.body);
    document.body.replaceChildren();
});

describe('the rows of Chat History', () => {
    test('the open chat has an insensitive check that names why, and Select All, a click and the count pass over it', () => {
        const { list, selection } = setUp();
        selection.enter(null);
        const check = rowOf(list, 'open').querySelector('.sb-selection-check');
        expect(check.disabled).toBe(true);
        expect(check.title).toBe('Open Chat');

        rowOf(list, 'open').click();
        expect(selection.count).toBe(0);
        selection.selectAll();
        expect(keysOf(selection)).toEqual(['chat:alpha', 'chat:beta', 'chat:delta', 'chat:gamma']);
        expect(selection.selectionTitle.textContent).toBe('4 selected');
    });

    test('every row but the open one selects with a click, and the Select item of the row menu enters with that row', () => {
        const { list, history, selection } = setUp();
        const item = history.rowMenuItem(rowOf(list, 'beta'));
        expect(item.label).toBe('Select');
        item.onSelect();
        expect(keysOf(selection)).toEqual(['chat:beta']);
        expect(history.rowMenuItem(rowOf(list, 'beta'))).toBeNull();
        rowOf(list, 'gamma').click();
        expect(keysOf(selection)).toEqual(['chat:beta', 'chat:gamma']);
    });

    test('a list with no chat to browse does not enter', () => {
        const { selection } = setUp({ canEnter: () => false });
        selection.enter(null);
        expect(selection.isActive).toBe(false);
    });

    test('the secondary click opens the menu of the row through openRowMenu and starts nothing', () => {
        const { list, rowMenu, selection } = setUp();
        rowOf(list, 'beta').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 4, clientY: 5 }));
        expect(rowMenu).toHaveBeenCalledTimes(1);
        expect(selection.isActive).toBe(false);
    });
});

describe('the header menu', () => {
    test('offers Select, Select Older Than… and Keep Newest… in one section', () => {
        const { history, menuButton } = setUp();
        const section = history.menuSection(menuButton);
        expect(section.items.map(item => item.label)).toEqual(['Select', 'Select Older Than…', 'Keep Newest…']);
    });

    test('Select enters the mode with nothing selected', () => {
        const { history, menuButton, selection } = setUp();
        history.menuSection(menuButton).items[0].onSelect();
        expect(selection.isActive).toBe(true);
        expect(selection.count).toBe(0);
    });

    test('the items are insensitive while there is no chat to select', () => {
        const { history, menuButton } = setUp({ canEnter: () => false });
        expect(history.menuSection(menuButton).items.every(item => item.disabled)).toBe(true);
    });
});

describe('Select Older Than…', () => {
    test('opens a popover from the menu button with the Older Than field at 30 and the shortcuts 7, 30, 90 and 180', () => {
        const { history, menuButton } = setUp();
        history.menuSection(menuButton).items[1].onSelect();
        const options = openPopover.mock.lastCall[0];
        expect(options.trigger).toBe(menuButton);
        const content = options.content;
        expect(content.querySelector('input').value).toBe('30');
        expect(content.textContent).toContain('Older Than');
        expect([...content.querySelectorAll('.sb-chat-history-rule__shortcuts button')].map(button => button.textContent)).toEqual(['7', '30', '90', '180']);
    });

    test('a shortcut fills the field', () => {
        const { history, menuButton } = setUp();
        history.menuSection(menuButton).items[1].onSelect();
        const content = popoverContent();
        buttonNamed(content, '90').click();
        expect(content.querySelector('input').value).toBe('90');
    });

    test('Select enters the mode with the chats whose last message is older than the days, and never the open chat', async () => {
        const { history, menuButton, selection } = setUp();
        await runRule(history, 'Select Older Than…', menuButton);
        expect(selection.isActive).toBe(true);
        expect(keysOf(selection)).toEqual(['chat:delta', 'chat:gamma']);
        expect(closeActionMenu).toHaveBeenCalled();
    });

    test('a chat with a date that cannot be read is never older', async () => {
        const chats = chatsOf([['alpha', 1], ['undated', null], ['old', 90], ['open', 200]]);
        const { history, menuButton, selection } = setUp({ chats });
        await runRule(history, 'Select Older Than…', menuButton, 7);
        expect(keysOf(selection)).toEqual(['chat:old']);
    });

    test('a rule that matches none says so, changes nothing and keeps the popover', async () => {
        const { history, menuButton, selection } = setUp();
        const content = await runRule(history, 'Select Older Than…', menuButton, 365);
        expect(selection.isActive).toBe(false);
        expect(closeActionMenu).not.toHaveBeenCalled();
        expect(content.querySelector('[role="status"]').textContent).toBe('No Results Found');
    });

    test('a rule takes only the chats that the list shows while a search hides others', async () => {
        const chats = chatsOf([['alpha', 1], ['beta', 60], ['gamma', 90], ['open', 200]]);
        const { history, menuButton, selection } = setUp({ chats, shown: chats.slice(0, 2) });
        await runRule(history, 'Select Older Than…', menuButton, 30);
        expect(keysOf(selection)).toEqual(['chat:beta']);
    });

    test('a rule that matches only hidden chats says so, changes nothing and keeps the popover', async () => {
        const chats = chatsOf([['alpha', 1], ['beta', 60], ['open', 200]]);
        const { history, menuButton, selection } = setUp({ chats, shown: chats.slice(0, 1) });
        const content = await runRule(history, 'Select Older Than…', menuButton, 30);
        expect(content.querySelector('[role="status"]').textContent).toBe('No Results Found');
        expect(closeActionMenu).not.toHaveBeenCalled();
        expect(selection.isActive).toBe(false);
    });

    test('inside the mode the rule replaces the selection', async () => {
        const { history, list, menuButton, selection } = setUp();
        selection.enter('chat:alpha');
        rowOf(list, 'beta').click();
        await runRule(history, 'Select Older Than…', menuButton, 90);
        expect(keysOf(selection)).toEqual(['chat:delta']);
    });
});

describe('Keep Newest…', () => {
    test('opens a popover with the Keep Newest field', () => {
        const { history, menuButton } = setUp();
        history.menuSection(menuButton).items[2].onSelect();
        const content = popoverContent();
        expect(content.textContent).toContain('Keep Newest');
        expect(content.querySelector('input').value).toBe('25');
        expect(content.querySelector('.sb-chat-history-rule__shortcuts')).toBeNull();
    });

    test('the open chat counts among the chats it keeps, so it takes a place and the newest of the others fill the rest', async () => {
        const { history, menuButton, selection } = setUp();
        await runRule(history, 'Keep Newest…', menuButton, 3);
        expect(keysOf(selection)).toEqual(['chat:delta', 'chat:gamma']);
    });

    test('the open chat is among the newest when it is newest, and keeping one keeps only the open chat', async () => {
        const chats = chatsOf([['open', 0], ['alpha', 1], ['beta', 2]]);
        const { history, menuButton, selection } = setUp({ chats });
        await runRule(history, 'Keep Newest…', menuButton, 1);
        expect(keysOf(selection)).toEqual(['chat:alpha', 'chat:beta']);
    });

    test('with no open chat it keeps the newest N', async () => {
        const { history, menuButton, selection } = setUp({ open: '' });
        await runRule(history, 'Keep Newest…', menuButton, 3);
        expect(keysOf(selection)).toEqual(['chat:delta', 'chat:open']);
    });

    test('a chat with a date that cannot be read is never selected and takes no place', async () => {
        const chats = chatsOf([['alpha', 1], ['undated', null], ['beta', 10], ['gamma', 40]]);
        const { history, menuButton, selection } = setUp({ chats, open: '' });
        await runRule(history, 'Keep Newest…', menuButton, 1);
        expect(keysOf(selection)).toEqual(['chat:beta', 'chat:gamma']);
    });

    test('keeping at least every chat matches none', async () => {
        const { history, menuButton, selection } = setUp();
        const content = await runRule(history, 'Keep Newest…', menuButton, 5);
        expect(selection.isActive).toBe(false);
        expect(content.querySelector('[role="status"]').textContent).toBe('No Results Found');
    });
});

describe('Delete', () => {
    test('is the last action of the bar, in the destructive style, after Export', () => {
        const { frame, selection } = setUp();
        selection.enter('chat:alpha');
        const buttons = [...frame.body.nextElementSibling.querySelectorAll('.sb-selection-action')];
        expect(buttons.map(button => button.dataset.actionId)).toEqual(['export', 'delete']);
        expect(buttons[1].classList.contains('is-danger')).toBe(true);
    });

    test('asks once with the count of one chat, and Cancel deletes nothing and keeps the selection', async () => {
        const { api, frame, selection } = setUp();
        confirmDestructiveAction.mockResolvedValue(false);
        selection.enter('chat:alpha');
        action(frame, 'delete').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete this chat? This cannot be undone.', confirmLabel: 'Delete' });
        expect(api.deleteChat).not.toHaveBeenCalled();
        expect(selection.isActive).toBe(true);
        expect(selection.count).toBe(1);
        expect(selection.isBusy).toBe(false);
    });

    test('states the count of several chats and never their names', async () => {
        const { frame, selection } = setUp();
        confirmDestructiveAction.mockResolvedValue(false);
        selection.enter(null);
        selection.select(['chat:alpha', 'chat:beta', 'chat:gamma']);
        action(frame, 'delete').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const { text } = confirmDestructiveAction.mock.lastCall[0];
        expect(text).toBe('Delete 3 chats? This cannot be undone.');
        expect(text).not.toMatch(/alpha|beta|gamma/);
    });

    test('deletes each chat by name in the order of the selection, redraws the list once and ends the mode', async () => {
        const { api, frame, selection } = setUp();
        confirmDestructiveAction.mockResolvedValue(true);
        selection.enter(null);
        selection.select(['chat:gamma', 'chat:alpha']);
        action(frame, 'delete').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(api.deleteChat.mock.calls.map(call => call[1])).toEqual(['gamma', 'alpha']);
        expect(api.chatsChanged).toHaveBeenCalledTimes(1);
        expect(selection.isActive).toBe(false);
        expect(selection.isBusy).toBe(false);
    });

    test('the mode is busy while the chats go, so a window that holds it can refuse to close', async () => {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const { frame, history, selection } = setUp({ deleteChat: jest.fn(() => gate.then(() => true)) });
        confirmDestructiveAction.mockResolvedValue(true);
        selection.enter('chat:alpha');
        action(frame, 'delete').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(selection.isBusy).toBe(true);
        expect(history.isBusy).toBe(true);
        expect(frame.body.nextElementSibling.querySelector('[data-action-id="delete"] .sb-selection-action__spinner')).not.toBeNull();
        release();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(history.isBusy).toBe(false);
    });

    test('a chat that fails stays selected with the mode, what went is not undone, and one toast says how many failed', async () => {
        const toastr = { error: jest.fn() };
        globalThis.toastr = toastr;
        try {
            const { api, frame, selection } = setUp({ deleteChat: jest.fn(async (owner, name) => name !== 'beta') });
            confirmDestructiveAction.mockResolvedValue(true);
            selection.enter(null);
            selection.select(['chat:alpha', 'chat:beta', 'chat:gamma']);
            action(frame, 'delete').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(api.deleteChat).toHaveBeenCalledTimes(3);
            expect(selection.isActive).toBe(true);
            expect(keysOf(selection)).toEqual(['chat:beta']);
            expect(toastr.error).toHaveBeenCalledTimes(1);
            expect(toastr.error.mock.calls[0][0]).toContain('1');
            expect(api.chatsChanged).toHaveBeenCalledTimes(1);
        } finally {
            delete globalThis.toastr;
        }
    });

    test('a delete that partly fails sends the query of the search again after the list was drawn', async () => {
        globalThis.toastr = { error: jest.fn() };
        try {
            // The mode closes the field and the filter stays in force; drawing the list again empties it.
            const search = { isOpen: true, query: 'a', open: jest.fn(), close: jest.fn(), suspend: jest.fn(), resume: jest.fn(), setQuery: jest.fn() };
            const { api, frame, selection } = setUp({ search, deleteChat: jest.fn(async (owner, name) => name !== 'beta') });
            api.chatsChanged.mockImplementation(async () => { search.query = ''; });
            confirmDestructiveAction.mockResolvedValue(true);
            selection.enter(null);
            selection.select(['chat:alpha', 'chat:beta']);
            action(frame, 'delete').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(search.setQuery.mock.calls).toEqual([['a']]);
            expect(search.setQuery.mock.invocationCallOrder[0]).toBeGreaterThan(api.chatsChanged.mock.invocationCallOrder[0]);
            expect(keysOf(selection)).toEqual(['chat:beta']);
        } finally {
            delete globalThis.toastr;
        }
    });

    test('a chat whose delete throws counts as failed and the others still go', async () => {
        globalThis.toastr = { error: jest.fn() };
        jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const { api, frame, selection } = setUp({ deleteChat: jest.fn(async (owner, name) => { if (name === 'alpha') throw new Error('offline'); return true; }) });
            confirmDestructiveAction.mockResolvedValue(true);
            selection.enter(null);
            selection.select(['chat:alpha', 'chat:beta']);
            action(frame, 'delete').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(api.deleteChat).toHaveBeenCalledTimes(2);
            expect(keysOf(selection)).toEqual(['chat:alpha']);
        } finally {
            delete globalThis.toastr;
        }
    });
});

describe('Export', () => {
    test('saves one ZIP of the JSONL file of each chat, named after the owner, and ends the mode', async () => {
        const { api, frame, selection } = setUp();
        selection.enter(null);
        selection.select(['chat:alpha', 'chat:beta']);
        action(frame, 'export').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(api.exportChat.mock.calls.map(call => call[1])).toEqual(['alpha', 'beta']);
        expect(api.saveFile).toHaveBeenCalledTimes(1);
        const [blob, fileName] = api.saveFile.mock.lastCall;
        expect(blob).toBeInstanceOf(Blob);
        expect(fileName).toBe('Seraphina Chats.zip');
        expect(confirmDestructiveAction).not.toHaveBeenCalled();
        expect(selection.isActive).toBe(false);
    });

    test('names the files after the chats and keeps two chats with one name apart', async () => {
        const entries = [];
        const { api, frame, selection } = setUp({ chats: chatsOf([['a/b', 1], ['a:b', 2], ['open', 9]]) });
        api.loadJsZip.mockResolvedValue(class {
            file(name, data) { entries.push({ name, data }); }
            async generateAsync() { return new Uint8Array([1]); }
        });
        selection.enter(null);
        selection.select(['chat:a/b', 'chat:a:b']);
        action(frame, 'export').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(entries.map(entry => entry.name)).toHaveLength(2);
        expect(new Set(entries.map(entry => entry.name)).size).toBe(2);
        expect(entries.every(entry => entry.name.endsWith('.jsonl') && !/[/\\:]/.test(entry.name))).toBe(true);
        expect(ArrayBuffer.isView(entries[0].data)).toBe(true);
    });

    test('a chat that cannot be read stays selected, the rest are saved and one toast says how many failed', async () => {
        globalThis.toastr = { error: jest.fn() };
        try {
            const { api, frame, selection } = setUp({ exportChat: jest.fn(async (owner, name) => { if (name === 'beta') throw new Error('gone'); return 'x\n'; }) });
            selection.enter(null);
            selection.select(['chat:alpha', 'chat:beta']);
            action(frame, 'export').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(api.saveFile).toHaveBeenCalledTimes(1);
            expect(selection.isActive).toBe(true);
            expect(keysOf(selection)).toEqual(['chat:beta']);
            expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        } finally {
            delete globalThis.toastr;
        }
    });

    test('a ZIP that cannot be saved leaves every chat selected, and busy ends', async () => {
        globalThis.toastr = { error: jest.fn() };
        jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const { api, frame, history, selection } = setUp();
            api.saveFile.mockImplementation(() => { throw new Error('blocked'); });
            selection.enter(null);
            selection.select(['chat:alpha', 'chat:beta']);
            action(frame, 'export').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(keysOf(selection)).toEqual(['chat:alpha', 'chat:beta']);
            expect(history.isBusy).toBe(false);
            expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        } finally {
            delete globalThis.toastr;
        }
    });

    test('saves nothing when no chat could be read', async () => {
        globalThis.toastr = { error: jest.fn() };
        try {
            const { api, frame, selection } = setUp({ exportChat: jest.fn(async () => { throw new Error('gone'); }) });
            selection.enter(null);
            selection.select(['chat:alpha']);
            action(frame, 'export').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(api.saveFile).not.toHaveBeenCalled();
            expect(selection.isActive).toBe(true);
        } finally {
            delete globalThis.toastr;
        }
    });
});

describe('after the list redraws', () => {
    test('sync drops a selected chat that is gone and decorates the new rows', () => {
        const { history, list, selection } = setUp();
        selection.enter(null);
        selection.select(['chat:alpha', 'chat:beta']);
        rowOf(list, 'alpha').remove();
        history.sync();
        expect(keysOf(selection)).toEqual(['chat:beta']);
        addRow(list, 'zeta');
        history.sync();
        expect(rowOf(list, 'zeta').querySelector('.sb-selection-check')).not.toBeNull();
    });

    test('sync does nothing outside the mode', () => {
        const { history, list } = setUp();
        history.sync();
        expect(list.querySelector('.sb-selection-check')).toBeNull();
    });
});

describe('start', () => {
    test('enters the mode from outside, with nothing selected, for the bottom bar that asks for Select Chats', () => {
        const { history, menuButton, selection } = setUp();
        history.start(menuButton);
        expect(selection.isActive).toBe(true);
        expect(selection.count).toBe(0);
    });
});

describe('destroy', () => {
    test('ends the mode and takes the action bar out', () => {
        const { frame, history, selection } = setUp();
        selection.enter('chat:alpha');
        history.destroy();
        expect(selection.isActive).toBe(false);
        expect(frame.body.nextElementSibling).toBeNull();
    });
});
