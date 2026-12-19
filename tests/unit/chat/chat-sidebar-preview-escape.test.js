/**
 * @jest-environment jsdom
 */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

function createElement(tagName, { id = '', className = '', text = '', html = '', attrs = {} } = {}) {
    const element = document.createElement(tagName);
    if (id) element.id = id;
    if (className) element.className = className;
    if (text) element.textContent = text;
    if (html) element.innerHTML = html;
    for (const [key, value] of Object.entries(attrs)) {
        element.setAttribute(key, value);
    }
    return element;
}

async function createController(overrides = {}) {
    jest.resetModules();
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (values[index] ?? ''), ''),
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-chat-dialogs.js'), () => ({
        openMassDeleteChatDialog: jest.fn(),
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({
        openAlert: jest.fn(async () => 'cancel'),
    }));
    const openSpy = overrides.openSpy ?? jest.fn();
    const closeSpy = overrides.closeSpy ?? jest.fn();
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/side-panel.js'), () => ({
        registerSidePanel: jest.fn(() => ({ open: openSpy, close: closeSpy })),
    }));

    const chatbarState = overrides.chatbarState ?? {};
    const { createChatActionsSearchController } = await import('../../../public/scripts/sillybunny-tabs/chat-actions-search.js');
    return createChatActionsSearchController({
        createElement,
        formatChatTokenEstimate: () => '',
        normalizeChatFileName: name => String(name ?? ''),
        formatChatTimestamp: () => '2026-11-27',
        getChatFilesForContext: jest.fn(async () => []),
        invalidateChatFilesCache: jest.fn(),
        getChatUiContext: () => ({ hasChat: true, canBrowseChats: true, chatId: '' }),
        getBottomChatBarState: () => ({}),
        getChatbarState: () => chatbarState,
        getChatSidebarRefs: () => chatbarState.sidebar ?? null,
        getChatScriptModule: jest.fn(async () => ({})),
        getSillyTavernContext: () => ({ chat: [] }),
        getChatScrollElement: () => null,
        getReducedMotionScrollBehavior: () => 'auto',
        setButtonDisabled: jest.fn(),
        setSearchStatusText: jest.fn(),
        scheduleChatbarRefresh: jest.fn(),
        scheduleBottomChatBarRefresh: jest.fn(),
        scrollElementIntoManagedView: jest.fn(),
        SB_CHAT_SEARCH_MARK_SELECTOR: 'mark[data-sb-chat-search="true"]',
        SB_CHATBAR_SEARCH_DEBOUNCE: 120,
        ...overrides,
    });
}

afterEach(() => {
    document.body.innerHTML = '';
    delete window.__previewRan;
    jest.restoreAllMocks();
});

describe('chat sidebar file button', () => {
    test('renders the message preview and the chat name as text, never as markup', async () => {
        const controller = await createController();
        const listRoot = document.createElement('div');
        document.body.append(listRoot);

        const preview = '<img src=x onerror="window.__previewRan = true"> hello';
        const fileName = '<b>name</b>';
        const onSelect = jest.fn();

        controller.renderChatFiles(
            listRoot,
            [{ fileName, preview, lastMessage: 1, chatItems: 3, fileSize: '1kb' }],
            '',
            { onSelect },
        );

        const button = listRoot.querySelector('button.sb-chat-file');
        expect(button).not.toBeNull();
        expect(button.querySelector('img')).toBeNull();
        expect(button.querySelector('b')).toBeNull();
        expect(button.querySelector('.sb-chat-file-preview').textContent).toBe(preview);
        expect(button.querySelector('.sb-chat-file-head strong').textContent).toBe(fileName);
        expect(button.querySelector('.sb-chat-file-head small').textContent).toBe('2026-11-27');
        expect([...button.querySelectorAll('.sb-chat-file-meta small')].map(node => node.textContent)).toEqual(['3 msg', '1kb']);
        expect(window.__previewRan).toBeUndefined();

        button.click();
        expect(onSelect).toHaveBeenCalledWith(fileName);
    });

    test('shows a loading page before opening on a cold cache and renders synchronously on a warm cache', async () => {
        document.body.innerHTML = `
            <template id="generic_draggable_template">
                <div class="draggable"><div class="dragTitle"></div><button class="dragClose"></button></div>
            </template>
            <div id="movingDivs"></div>
        `;
        const chatbarState = {};
        let htmlAtOpen = '';
        let busyAtOpen = null;
        const openSpy = jest.fn(() => {
            htmlAtOpen = chatbarState.sidebar.list.textContent;
            busyAtOpen = chatbarState.sidebar.list.getAttribute('aria-busy');
        });
        const refreshChatbarState = jest.fn(async () => {});
        let cachedFiles = null;

        const controller = await createController({
            chatbarState,
            openSpy,
            refreshChatbarState,
            getCachedChatFilesForContext: () => cachedFiles,
            getChatFilesCacheKey: () => 'character:alice.png',
            getChatUiContext: () => ({ hasChat: true, canBrowseChats: true, chatId: 'chat-1' }),
            normalizeChatInfo: id => ({ fileName: id, preview: '', lastMessage: 0, chatItems: 0, fileSize: '' }),
        });

        controller.setChatSidebarOpenState(true);
        expect(htmlAtOpen).toContain('Loading Chats');
        expect(busyAtOpen).toBe('true');
        expect(refreshChatbarState).toHaveBeenCalledWith({ refreshStale: true });

        controller.renderChatFiles(
            chatbarState.sidebar.list,
            [{ fileName: 'chat-1', preview: 'hello', lastMessage: 1, chatItems: 1, fileSize: '1kb' }],
            'chat-1',
            { onSelect: jest.fn() },
        );
        expect(chatbarState.sidebar.list.getAttribute('aria-busy')).toBeNull();
        expect(chatbarState.sidebar.list.querySelectorAll('button.sb-chat-file')).toHaveLength(1);

        controller.setChatSidebarOpenState(false);
        refreshChatbarState.mockClear();
        cachedFiles = [{ fileName: 'chat-2', preview: 'warm preview', lastMessage: 2, chatItems: 2, fileSize: '2kb' }];
        controller.setChatSidebarOpenState(true);
        expect(htmlAtOpen).toContain('warm preview');
        expect(busyAtOpen).toBeNull();
        expect(refreshChatbarState).not.toHaveBeenCalled();
    });

    test('closing or failing a cold Recent Chats load removes the loading status page and does not poison renderedContextKey', async () => {
        document.body.innerHTML = `
            <template id="generic_draggable_template">
                <div class="draggable"><div class="dragTitle"></div><button class="dragClose"></button></div>
            </template>
            <div id="movingDivs"></div>
        `;
        const chatbarState = {};
        let htmlAtOpen = '';
        let busyAtOpen = null;
        const openSpy = jest.fn(() => {
            htmlAtOpen = chatbarState.sidebar.list.textContent;
            busyAtOpen = chatbarState.sidebar.list.getAttribute('aria-busy');
        });
        const rejectHandles = [];
        const refreshChatbarState = jest.fn(() => new Promise((_resolve, reject) => {
            rejectHandles.push(reject);
        }));
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const controller = await createController({
            chatbarState,
            openSpy,
            refreshChatbarState,
            getCachedChatFilesForContext: () => null,
            getChatFilesCacheKey: () => 'character:alice.png',
            getChatUiContext: () => ({ hasChat: true, canBrowseChats: true, chatId: 'chat-1' }),
            normalizeChatInfo: id => ({ fileName: id, preview: '', lastMessage: 0, chatItems: 0, fileSize: '' }),
        });

        try {
            controller.setChatSidebarOpenState(true);
            expect(htmlAtOpen).toContain('Loading Chats');
            expect(busyAtOpen).toBe('true');

            controller.setChatSidebarOpenState(false);
            expect(chatbarState.sidebar.list.childElementCount).toBe(0);
            expect(chatbarState.sidebar.renderedContextKey).toBe('');

            controller.setChatSidebarOpenState(true);
            expect(htmlAtOpen).toContain('Loading Chats');
            expect(busyAtOpen).toBe('true');
            const secondLoadingPage = chatbarState.sidebar.loadingPage;

            rejectHandles[0](new Error('stale failure'));
            await Promise.resolve();
            await Promise.resolve();
            expect(chatbarState.sidebar.loadingPage).toBe(secondLoadingPage);
            expect(chatbarState.sidebar.list.getAttribute('aria-busy')).toBe('true');
            expect(chatbarState.sidebar.list.textContent).toContain('Loading Chats');

            rejectHandles[1](new Error('network failure'));
            await Promise.resolve();
            await Promise.resolve();

            expect(chatbarState.sidebar.loadingPage).toBeNull();
            expect(chatbarState.sidebar.list.childElementCount).toBe(0);
            expect(chatbarState.sidebar.list.getAttribute('aria-busy')).toBeNull();
            expect(chatbarState.sidebar.renderedContextKey).toBe('');
        } finally {
            warnSpy.mockRestore();
        }
    });
});
