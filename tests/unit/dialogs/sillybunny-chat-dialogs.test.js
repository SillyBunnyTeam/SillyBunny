/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const openDialog = jest.fn();
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: parts => parts.join('') }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({ openDialog }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openActionMenu: jest.fn() }));
const createChatHistorySelection = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-chat-history-selection.js', () => ({ createChatHistorySelection }));
const chatDialogs = await import('../../../public/scripts/sillybunny-chat-dialogs.js');
const { openChatHistoryDialog } = chatDialogs;
const { openActionMenu } = await import('../../../public/scripts/sillybunny-action-menu.js');
const { releaseRowIds } = await import('../../../public/scripts/sillybunny-editor/rows.js');

const frames = [];

function createFrame(options) {
    const root = document.createElement('section');
    root.className = `sb-dialog ${options.className ?? ''}`;
    const body = document.createElement('div');
    body.className = 'sb-dialog__body';
    const page = document.createElement('section');
    const header = document.createElement('header');
    header.className = 'sb-dialog__header';
    const headerStart = document.createElement('div');
    headerStart.className = 'sb-dialog__header-start';
    const headerEnd = document.createElement('div');
    headerEnd.className = 'sb-dialog__header-end';
    header.append(headerStart, headerEnd);
    page.append(header, body);
    root.append(page);
    if (options.content) body.append(options.content);
    document.body.append(root);

    let resolveClosed;
    const closed = new Promise(resolve => { resolveClosed = resolve; });
    let query = '';
    let searchOpen = false;
    const searchInput = document.createElement('input');
    const search = {
        setQuery: jest.fn((value, { notify = true } = {}) => {
            searchInput.value = value;
            query = value;
            return notify;
        }),
        open: jest.fn(() => { searchOpen = true; }),
        get isOpen() { return searchOpen; },
        get query() { return query; },
    };
    const frame = {
        options,
        focusedWhenOpened: document.activeElement,
        root,
        page,
        header,
        surface: root,
        body,
        search,
        searchInput,
        closed,
        close: jest.fn((response, reason) => resolveClosed({ response, reason })),
        push: jest.fn(spec => {
            const childPage = document.createElement('section');
            childPage.className = spec.className ?? '';
            const childHeader = document.createElement('header');
            childHeader.className = 'sb-dialog__header';
            const childBody = document.createElement('div');
            childBody.className = 'sb-dialog__body';
            if (spec.content) childBody.append(spec.content);
            childPage.append(childHeader, childBody);
            root.append(childPage);
            let resolvePageClosed;
            const pageClosed = new Promise(resolve => { resolvePageClosed = resolve; });
            return { root, page: childPage, closed: pageClosed, resolveClosed: resolvePageClosed };
        }),
        setResponseEnabled: jest.fn(),
        resolveClosed,
    };
    frames.push(frame);
    return frame;
}

function historyMarkup() {
    const legacyHost = document.createElement('div');
    legacyHost.id = 'shadow_select_chat_popup';
    legacyHost.style.display = 'none';

    const popup = document.createElement('div');
    popup.id = 'select_chat_popup';
    const heading = document.createElement('h3');
    heading.id = 'selectChatPopupHeaderText';
    heading.textContent = 'Chat History';
    const search = document.createElement('input');
    search.id = 'select_chat_search';
    search.placeholder = 'Search...';
    const close = document.createElement('button');
    close.id = 'select_chat_cross';
    const datedLabel = document.createElement('label');
    datedLabel.title = 'Dated only';
    const datedText = document.createElement('span');
    datedText.dataset.i18n = 'Dated only';
    datedText.textContent = 'Dated only';
    const dated = document.createElement('input');
    dated.id = 'chat_cleanup_only_dated';
    dated.type = 'checkbox';
    dated.checked = true;
    datedLabel.append(datedText, dated);
    const list = document.createElement('div');
    list.id = 'select_chat_div';
    const header = document.createElement('div');
    header.setAttribute('name', 'selectChatPopupHeader');
    const help = document.createElement('a');
    help.className = 'notes-link';
    help.href = 'https://docs.sillytavern.app/usage/core-concepts/chatfilemanagement/';
    heading.append(help);
    const newChat = document.createElement('button');
    newChat.id = 'newChatFromManageScreenButton';
    const importButton = document.createElement('button');
    importButton.id = 'chat_import_button';
    const backupsButton = document.createElement('button');
    backupsButton.setAttribute('aria-controls', 'chat_backups_list');
    header.append(heading, search, close, newChat, importButton, backupsButton);
    const management = document.createElement('div');
    management.id = 'chat_management_tools';
    const labelGroup = document.createElement('div');
    labelGroup.className = 'chat_label_group';
    for (const id of ['chat_auto_label_current', 'chat_auto_label_dated', 'chat_tools_cancel']) {
        const button = document.createElement('button');
        button.id = id;
        labelGroup.append(button);
    }
    const cleanupGroup = document.createElement('div');
    cleanupGroup.className = 'chat_cleanup_group';
    cleanupGroup.setAttribute('aria-label', 'Chat Cleanup Tools');
    for (const [id, value] of [['chat_cleanup_age', '90'], ['chat_cleanup_keep', '25']]) {
        const input = document.createElement('input');
        input.id = id;
        input.type = 'number';
        input.min = '0';
        input.max = '9999';
        input.step = '1';
        input.value = value;
        cleanupGroup.append(input);
    }
    const unit = document.createElement('select');
    unit.id = 'chat_cleanup_unit';
    unit.setAttribute('aria-label', 'Cleanup age unit');
    unit.append(new Option('days', 'days'));
    cleanupGroup.append(unit, datedLabel);
    for (const id of ['chat_cleanup_preview', 'chat_cleanup_run']) {
        const button = document.createElement('button');
        button.id = id;
        cleanupGroup.append(button);
    }
    management.append(labelGroup, cleanupGroup);
    const status = document.createElement('div');
    status.id = 'chat_cleanup_status';
    status.setAttribute('aria-live', 'polite');
    popup.append(header, management, status, list);
    legacyHost.append(popup);
    document.body.append(legacyHost);
    return { legacyHost, popup, heading, search, close, datedLabel, dated, list, management, labelGroup, cleanupGroup, status, newChat, importButton, backupsButton };
}

/** What the lazy module hands back: the controller of the selection, with the parts that Chat History calls. */
function createSelectionStub() {
    const stub = {
        selection: { isActive: false },
        isBusy: false,
        menuSection: jest.fn(() => ({ items: [{ label: 'Select' }, { label: 'Select Older Than…' }, { label: 'Keep Newest…' }] })),
        rowMenuItem: jest.fn(() => ({ label: 'Select', onSelect: jest.fn() })),
        start: jest.fn(),
        sync: jest.fn(),
        destroy: jest.fn(),
    };
    return stub;
}

function appendChatRow(list, name) {
    const wrapper = document.createElement('div');
    wrapper.className = 'select_chat_block_wrapper';
    const block = document.createElement('div');
    block.className = 'select_chat_block';
    block.setAttribute('file_name', name);
    for (const [className, text] of [['select_chat_block_filename', name], ['select_chat_info', ''], ['select_chat_block_mes', 'Hello']]) {
        const node = document.createElement('span');
        node.className = className;
        node.textContent = text;
        block.append(node);
    }
    for (const className of ['renameChatButton', 'PastChat_cross', 'exportRawChatButton', 'exportChatButton']) {
        const button = document.createElement('i');
        button.className = className;
        button.title = className;
        block.append(button);
    }
    wrapper.append(block);
    list.append(wrapper);
    return block;
}

let selectionStub;

beforeEach(() => {
    openDialog.mockImplementation(createFrame);
    selectionStub = createSelectionStub();
    createChatHistorySelection.mockImplementation(() => selectionStub);
});

afterEach(() => {
    for (const frame of frames.splice(0)) frame.root.remove();
    releaseRowIds(document.body);
    document.body.replaceChildren();
    openDialog.mockReset();
    openActionMenu.mockReset();
    createChatHistorySelection.mockReset();
});

test('Chat History moves the source nodes, proxies frame search and restores its compatibility host', async () => {
    const source = historyMarkup();
    const searchEvents = jest.fn();
    source.search.addEventListener('input', searchEvents);
    const frame = await openChatHistoryDialog();

    expect(await openChatHistoryDialog()).toBe(frame);
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(frame.options).toMatchObject({ tier: 'window', title: 'Chat History', className: 'sb-chat-history-dialog' });
    expect(frame.options.content).toBe(source.popup);
    expect(source.search).toBe(frame.root.querySelector('#select_chat_search'));
    expect(source.heading.hidden).toBe(true);
    expect(source.search.hidden).toBe(true);
    expect(source.close.hidden).toBe(true);
    expect(source.legacyHost.classList.contains('sb-chat-history-compat-open')).toBe(true);
    expect(frame.header.querySelector('.sb-chat-history-new-chat')).not.toBeNull();
    expect(frame.options.subtitle).toBe('');
    // The search is revealed from its icon, so it starts closed and opens only for a query that the legacy field holds.
    expect(frame.options.search.collapsed).toBe(true);
    expect(frame.search.open).not.toHaveBeenCalled();
    source.search.value = 'QA query';
    expect(await openChatHistoryDialog()).toBe(frame);
    expect(frame.search.setQuery).toHaveBeenLastCalledWith('QA query', { notify: false });
    expect(frame.search.open).toHaveBeenCalledTimes(1);

    frame.header.querySelector('.sb-chat-history-menu').click();
    const [selectSection, toolsSection] = openActionMenu.mock.lastCall[0].sections;
    expect(selectSection.items.map(item => item.label)).toEqual(['Select', 'Select Older Than…', 'Keep Newest…']);
    expect(toolsSection.items.map(item => item.label)).toEqual(['Import Chat', 'Backups', 'Label Current', 'Label Dated', 'Help']);
    frame.options.search.onChange('history query');
    expect(source.search.value).toBe('history query');
    expect(searchEvents).toHaveBeenCalledTimes(1);

    frame.search.setQuery('history query', { notify: false });
    source.search.value = '';
    source.list.append(document.createElement('div'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(frame.search.query).toBe('');
    expect(frame.searchInput.value).toBe('');

    source.close.click();
    await frame.closed;
    await Promise.resolve();
    expect(frame.close).toHaveBeenCalledWith('close', 'close');
    expect(source.popup.parentElement).toBe(source.legacyHost);
    expect(source.legacyHost.style.display).toBe('none');
    expect(source.legacyHost.classList.contains('sb-chat-history-compat-open')).toBe(false);
    expect(source.heading.hidden).toBe(false);
    expect(source.search.hidden).toBe(false);
    expect(source.close.hidden).toBe(false);
    expect(source.management.hidden).toBe(false);
    expect(source.labelGroup.parentElement).toBe(source.management);
    expect(source.cleanupGroup.parentElement).toBe(source.management);
    expect(source.datedLabel.contains(source.dated)).toBe(true);
    expect(selectionStub.destroy).toHaveBeenCalledTimes(1);
});

test('Chat History closes when an upstream flow hides its compatibility wrapper', async () => {
    const source = historyMarkup();
    const frame = await openChatHistoryDialog();
    source.legacyHost.style.display = 'none';
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(frame.close).toHaveBeenCalledWith('close', 'legacy-host-hidden');
    await frame.closed;
    await Promise.resolve();
    expect(source.legacyHost.style.display).toBe('none');
    expect(source.popup.parentElement).toBe(source.legacyHost);
});

test('Chat History reports incomplete required markup instead of silently returning', async () => {
    await expect(openChatHistoryDialog()).rejects.toThrow('Chat History markup is incomplete');
});

describe('the entity row sheet of Chat History', () => {
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));

    function deferred() {
        let resolve;
        let reject;
        const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
        return { promise, resolve, reject };
    }

    afterEach(() => {
        delete window.SillyBunnyAssets;
        jest.restoreAllMocks();
    });

    test('is requested once and applied before the dialog is created', async () => {
        historyMarkup();
        const sheet = deferred();
        const loadStylesheetAsync = jest.fn(() => sheet.promise);
        window.SillyBunnyAssets = { loadStylesheetAsync };

        const opening = openChatHistoryDialog();
        await flush();

        expect(loadStylesheetAsync).toHaveBeenCalledTimes(1);
        expect(loadStylesheetAsync.mock.calls[0][0]).toMatch(/^css\/sillybunny-entity-list\.css\?v=[\w.-]+$/);
        expect(loadStylesheetAsync.mock.calls[0][1]).toEqual({ id: 'deferred-entity-list-css' });
        expect(openDialog).not.toHaveBeenCalled();

        sheet.resolve({});
        const frame = await opening;
        expect(openDialog).toHaveBeenCalledTimes(1);
        expect(frame.options.title).toBe('Chat History');
    });

    test('a second call during the wait finds the dialog of the first one', async () => {
        historyMarkup();
        const sheet = deferred();
        window.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(() => sheet.promise) };

        const first = openChatHistoryDialog();
        const second = openChatHistoryDialog();
        await flush();
        sheet.resolve({});

        const [firstFrame, secondFrame] = await Promise.all([first, second]);
        expect(secondFrame).toBe(firstFrame);
        expect(openDialog).toHaveBeenCalledTimes(1);
    });

    test('the window records the control that opened it, though another control took the focus while it loaded', async () => {
        const source = historyMarkup();
        const sheet = deferred();
        window.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(() => sheet.promise) };
        const opener = document.createElement('button');
        document.body.append(opener);
        opener.focus();
        expect(document.activeElement).toBe(opener);

        const opening = openChatHistoryDialog();
        await flush();
        // Upstream focuses its own search field a moment after it draws the list, which can come before the window opens.
        source.search.focus();
        expect(document.activeElement).toBe(source.search);
        sheet.resolve({});
        const frame = await opening;

        expect(frame.focusedWhenOpened).toBe(opener);
    });

    test('a failed load opens the dialog unstyled and warns instead of rejecting', async () => {
        historyMarkup();
        const failure = new Error('stylesheet failed');
        window.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(() => Promise.reject(failure)) };
        jest.spyOn(console, 'warn').mockImplementation(() => {});

        const frame = await openChatHistoryDialog();

        expect(openDialog).toHaveBeenCalledTimes(1);
        expect(frame.options.title).toBe('Chat History');
        expect(console.warn).toHaveBeenCalledWith('Failed to load the entity list stylesheet:', failure);
    });
});

describe('the selection of Chat History', () => {
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));

    test('is built from the window, the list and the row menu', async () => {
        const source = historyMarkup();
        const frame = await openChatHistoryDialog();
        expect(createChatHistorySelection).toHaveBeenCalledTimes(1);
        const options = createChatHistorySelection.mock.calls[0][0];
        expect(options.frame).toBe(frame);
        expect(options.list).toBe(source.list);
        expect(typeof options.openRowMenu).toBe('function');
        expect(typeof options.canEnter).toBe('function');
    });

    test('the window does not close while an action runs', async () => {
        historyMarkup();
        const frame = await openChatHistoryDialog();
        expect(frame.options.canClose('close')).toBe(true);
        selectionStub.isBusy = true;
        expect(frame.options.canClose('close')).toBe(false);
        expect(frame.options.canClose('escape')).toBe(false);
    });

    test('the row menu leads with the Select item of the selection', async () => {
        const source = historyMarkup();
        const block = appendChatRow(source.list, 'chat one');
        await openChatHistoryDialog();
        await flush();
        block.querySelector('.sb-chat-history-row-menu').click();
        const sections = openActionMenu.mock.lastCall[0].sections;
        expect(selectionStub.rowMenuItem).toHaveBeenCalledWith(block);
        expect(sections[0].items.map(item => item.label)).toEqual(['Select']);
        expect(sections.slice(1).flatMap(section => section.items.map(item => item.label))).toEqual(['renameChatButton', 'exportRawChatButton', 'exportChatButton', 'PastChat_cross']);
    });

    test('a row menu while the mode is active has no Select item', async () => {
        const source = historyMarkup();
        const block = appendChatRow(source.list, 'chat one');
        selectionStub.rowMenuItem.mockReturnValue(null);
        await openChatHistoryDialog();
        await flush();
        block.querySelector('.sb-chat-history-row-menu').click();
        expect(openActionMenu.mock.lastCall[0].sections.map(section => section.items.length)).toEqual([1, 2, 1]);
    });

    test('rows that the list draws get the key of the selection and a sync of the mode', async () => {
        const source = historyMarkup();
        await openChatHistoryDialog();
        const block = appendChatRow(source.list, 'chat one');
        await flush();
        expect(block.dataset.sbListKey).toBe('chat:chat one');
        expect(selectionStub.sync).toHaveBeenCalled();
    });

    test('the key of a row holds the exact file name, which the open chat is compared with', async () => {
        const source = historyMarkup();
        await openChatHistoryDialog();
        const block = appendChatRow(source.list, ' spaced ');
        await flush();
        expect(block.dataset.sbListKey).toBe('chat: spaced ');
    });

    test('canEnter refuses while the list has no chat or the backups show', async () => {
        const source = historyMarkup();
        await openChatHistoryDialog();
        const { canEnter } = createChatHistorySelection.mock.calls[0][0];
        expect(canEnter()).toBe(false);
        appendChatRow(source.list, 'chat one');
        await flush();
        expect(canEnter()).toBe(true);
        source.popup.querySelector('.sb-chat-history-list-page').classList.add('chatBackupsOpen');
        expect(canEnter()).toBe(false);
    });

    test('opening with select starts the mode, also in a window that is already open', async () => {
        historyMarkup();
        const frame = await openChatHistoryDialog({ select: true });
        expect(selectionStub.start).toHaveBeenCalledTimes(1);
        expect(await openChatHistoryDialog({ select: true })).toBe(frame);
        expect(selectionStub.start).toHaveBeenCalledTimes(2);
        expect(await openChatHistoryDialog()).toBe(frame);
        expect(selectionStub.start).toHaveBeenCalledTimes(2);
    });
});

test('Chat History no longer offers Mass Delete Chats or the Chat Cleanup page', () => {
    expect(chatDialogs.openMassDeleteChatDialog).toBeUndefined();
});
