/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const confirmDestructiveAction = jest.fn();
const loadStylesheetAsync = jest.fn();
const deleteMessage = jest.fn();
const removeRenderedMessagesFrom = jest.fn();
const saveChatConditional = jest.fn();
const showSwipeButtons = jest.fn();
const deleteItemizedPromptForMessage = jest.fn();
const emitEvent = jest.fn();

const chat = [];
const chatMetadata = {};
let chatDomElement;

const chatElement = {
    get 0() {
        return chatDomElement;
    },
    scrollTop: jest.fn(),
    find(selector) {
        const nodes = [...(chatDomElement?.querySelectorAll(selector) ?? [])];
        return {
            removeClass: (cls) => {
                nodes.forEach(node => node.classList.remove(cls));
            },
            last: () => ({
                addClass: (cls) => {
                    nodes.at(-1)?.classList.add(cls);
                },
            }),
        };
    },
};

await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-delete-confirm.js', () => ({
    confirmDestructiveAction,
}));
await jest.unstable_mockModule('../../public/scripts/dynamic-styles.js', () => ({
    loadStylesheetAsync,
}));
await jest.unstable_mockModule('../../public/scripts/events.js', () => ({
    eventSource: { emit: emitEvent },
    event_types: { MESSAGE_DELETED: 'message_deleted' },
}));
await jest.unstable_mockModule('../../public/scripts/itemized-prompts.js', () => ({
    deleteItemizedPromptForMessage,
}));
await jest.unstable_mockModule('../../public/script.js', () => ({
    chat,
    chat_metadata: chatMetadata,
    chatElement,
    deleteMessage,
    removeRenderedMessagesFrom,
    saveChatConditional,
    showSwipeButtons,
}));

const { createMessageSelection } = await import('../../public/scripts/sillybunny-editor/message-selection.js');
const {
    cancelMessageSelection,
    isMessageSelectionActive,
    openMessageSelection,
} = await import('../../public/scripts/sillybunny-message-selection.js');

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
    chat.length = 0;
    for (const key of Object.keys(chatMetadata)) {
        delete chatMetadata[key];
    }
    loadStylesheetAsync.mockResolvedValue();
    saveChatConditional.mockResolvedValue();
    emitEvent.mockResolvedValue();
    deleteMessage.mockResolvedValue();
});

afterEach(() => {
    cancelMessageSelection();
    document.body.replaceChildren();
});

describe('createMessageSelection confirm dialog races', () => {
    function buildFixture({ isStale = () => false, onDelete = jest.fn() } = {}) {
        const root = document.createElement('div');
        const header = document.createElement('div');
        const list = document.createElement('div');
        const actionBar = document.createElement('div');
        for (const key of ['m1', 'm2']) {
            const row = document.createElement('div');
            row.className = 'msg';
            row.dataset.id = key;
            row.textContent = key;
            list.append(row);
        }
        root.append(header, list, actionBar);
        document.body.append(root);
        const selection = createMessageSelection({
            root,
            list,
            rowSelector: '.msg',
            getKey: row => row.dataset.id ?? null,
            rowLabel: row => row.textContent ?? '',
            header,
            actionBar,
            isStale,
            onDelete,
        });
        return { root, list, actionBar, selection, onDelete };
    }

    test('does not delete when selection exited while the confirmation dialog was open', async () => {
        let resolveConfirm;
        confirmDestructiveAction.mockReturnValueOnce(new Promise((resolve) => {
            resolveConfirm = resolve;
        }));
        const { actionBar, selection, onDelete } = buildFixture();
        selection.enter('m1');

        actionBar.querySelector('[data-action-id="delete"]').click();
        selection.exit();
        resolveConfirm(true);
        await Promise.resolve();
        await Promise.resolve();

        expect(onDelete).not.toHaveBeenCalled();
        selection.destroy();
    });

    test('exits without deleting when isStale becomes true while the confirmation dialog was open', async () => {
        let stale = false;
        let resolveConfirm;
        confirmDestructiveAction.mockReturnValueOnce(new Promise((resolve) => {
            resolveConfirm = resolve;
        }));
        const { actionBar, selection, onDelete } = buildFixture({ isStale: () => stale });
        selection.enter('m1');

        actionBar.querySelector('[data-action-id="delete"]').click();
        stale = true;
        resolveConfirm(true);
        await Promise.resolve();
        await Promise.resolve();

        expect(selection.isActive).toBe(false);
        expect(onDelete).not.toHaveBeenCalled();
        selection.destroy();
    });
});

describe('createMessageSelection when the list changes under the mode', () => {
    function buildList({ isStale }) {
        const root = document.createElement('div');
        const header = document.createElement('div');
        const list = document.createElement('div');
        const actionBar = document.createElement('div');
        const addRow = key => {
            const row = document.createElement('div');
            row.className = 'msg';
            row.dataset.id = key;
            row.textContent = key;
            list.append(row);
            return row;
        };
        addRow('m1');
        addRow('m2');
        root.append(header, list, actionBar);
        document.body.append(root);
        const selection = createMessageSelection({
            root, list, rowSelector: '.msg', getKey: row => row.dataset.id ?? null, rowLabel: row => row.textContent ?? '', header, actionBar, isStale, onDelete: jest.fn(),
        });
        return { list, selection, addRow };
    }

    test('ends the mode and clears its marks when the list renders for another chat', async () => {
        let stale = false;
        const { list, selection, addRow } = buildList({ isStale: () => stale });
        selection.enter('m1');
        expect(list.querySelector('.is-selection-selected')?.dataset.id).toBe('m1');
        expect(list.querySelectorAll('.msg[tabindex]')).toHaveLength(2);

        stale = true;
        addRow('other-chat-1');
        await Promise.resolve();

        expect(selection.isActive).toBe(false);
        expect(list.querySelector('.is-selection-selected')).toBeNull();
        expect(list.querySelector('.msg[tabindex]')).toBeNull();
        selection.destroy();
    });

    test('keeps the mode when the list renders for the same chat, drops the choice of a row that went and marks a new row', async () => {
        const { list, selection, addRow } = buildList({ isStale: () => false });
        selection.enter('m1');
        selection.selection.select(['m1', 'm2']);

        list.querySelector('[data-id="m1"]').remove();
        const added = addRow('m3');
        await Promise.resolve();

        expect(selection.isActive).toBe(true);
        expect([...selection.selection.selectedKeys]).toEqual(['m2']);
        expect(added.hasAttribute('tabindex')).toBe(true);
        expect(list.querySelector('[data-id="m2"]').classList.contains('is-selection-selected')).toBe(true);
        selection.destroy();
    });
});

describe('roleplay message selection async races and window controls', () => {
    function mountRoleplayDom(messageCount) {
        document.body.innerHTML = `
            <div id="sheld">
                <div id="chat"></div>
                <div id="form_sheld">
                    <div id="dialogue_del_mes"></div>
                </div>
            </div>
        `;
        chatDomElement = document.getElementById('chat');
        for (let index = 0; index < messageCount; index++) {
            chat.push({ is_user: index % 2 === 0, is_system: false, mes: `Message ${index}` });
            const row = document.createElement('div');
            row.className = 'mes';
            row.setAttribute('mesid', String(index));
            row.setAttribute('ch_name', 'Nova');
            row.innerHTML = `<div class="mes_text">Message ${index}</div>`;
            chatDomElement.append(row);
        }
    }

    test('does not enter selection mode when isStillWanted turns false during async stylesheet load', async () => {
        mountRoleplayDom(2);
        let releaseSheet;
        loadStylesheetAsync.mockReturnValueOnce(new Promise((resolve) => {
            releaseSheet = resolve;
        }));
        let wanted = true;
        const onExit = jest.fn();

        const opening = openMessageSelection({
            isStillWanted: () => wanted,
            onExit,
        });
        wanted = false;
        releaseSheet();
        await opening;

        expect(isMessageSelectionActive()).toBe(false);
        expect(onExit).not.toHaveBeenCalled();
    });

    test('cutTail invokes syncWindowControls after saving when deleting tail messages', async () => {
        mountRoleplayDom(3);
        const order = [];
        saveChatConditional.mockImplementationOnce(async () => {
            order.push('save');
        });
        const syncWindowControls = jest.fn(async () => {
            order.push('syncWindowControls');
        });
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection({ syncWindowControls });
        const rows = document.querySelectorAll('#chat > .mes');
        rows[2].click();
        document.querySelector('#dialogue_del_mes [data-action-id="delete"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(removeRenderedMessagesFrom).toHaveBeenCalledWith(2);
        expect(chat).toHaveLength(2);
        expect(syncWindowControls).toHaveBeenCalledTimes(1);
        expect(order).toEqual(['save', 'syncWindowControls']);
    });

    test('non-tail deletion also invokes syncWindowControls after saving', async () => {
        mountRoleplayDom(3);
        const syncWindowControls = jest.fn();
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection({ syncWindowControls });
        const rows = document.querySelectorAll('#chat > .mes');
        rows[0].click();
        document.querySelector('#dialogue_del_mes [data-action-id="delete"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(deleteMessage).toHaveBeenCalledWith(0, undefined, false, false);
        expect(syncWindowControls).toHaveBeenCalledTimes(1);
    });
});
