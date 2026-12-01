/**
 * @jest-environment jsdom
 */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../public/${relative}`, import.meta.url));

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

async function createController() {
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
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/side-panel.js'), () => ({
        registerSidePanel: jest.fn(() => ({ open: jest.fn(), close: jest.fn() })),
    }));

    const { createChatActionsSearchController } = await import('../public/scripts/sillybunny-tabs/chat-actions-search.js');
    return createChatActionsSearchController({
        createElement,
        formatChatTokenEstimate: () => '',
        normalizeChatFileName: name => String(name ?? ''),
        formatChatTimestamp: () => '2026-11-27',
        getChatFilesForContext: jest.fn(async () => []),
        invalidateChatFilesCache: jest.fn(),
        getChatUiContext: () => ({ hasChat: true, canBrowseChats: true, chatId: '' }),
        getBottomChatBarState: () => ({}),
        getChatbarState: () => ({}),
        getChatSidebarRefs: () => null,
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
});
