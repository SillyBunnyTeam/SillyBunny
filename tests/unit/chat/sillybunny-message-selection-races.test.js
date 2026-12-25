/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const confirmDestructiveAction = jest.fn();
const loadStylesheetAsync = jest.fn();
const deleteMessage = jest.fn();
const getFirstDisplayedMessageId = jest.fn();
const removeRenderedMessagesFrom = jest.fn();
const saveChatConditional = jest.fn();
const showSwipeButtons = jest.fn();
const updateViewMessageIds = jest.fn();
const deleteItemizedPromptForMessage = jest.fn();
const emitEvent = jest.fn();

const chat = [];
const chatMetadata = {};
const powerUser = { delete_messages_select_to_end: true };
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

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({
    confirmDestructiveAction,
}));
await jest.unstable_mockModule('../../../public/scripts/dynamic-styles.js', () => ({
    loadStylesheetAsync,
}));
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
    eventSource: { emit: emitEvent },
    event_types: { MESSAGE_DELETED: 'message_deleted' },
}));
await jest.unstable_mockModule('../../../public/scripts/itemized-prompts.js', () => ({
    deleteItemizedPromptForMessage,
}));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    power_user: powerUser,
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    chat,
    chat_metadata: chatMetadata,
    chatElement,
    deleteMessage,
    getFirstDisplayedMessageId,
    removeRenderedMessagesFrom,
    saveChatConditional,
    showSwipeButtons,
    updateViewMessageIds,
}));

const { createMessageSelection } = await import('../../../public/scripts/sillybunny-editor/message-selection.js');
const {
    cancelMessageSelection,
    isMessageSelectionActive,
    openMessageSelection,
} = await import('../../../public/scripts/sillybunny-message-selection.js');

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
    chat.length = 0;
    powerUser.delete_messages_select_to_end = true;
    for (const key of Object.keys(chatMetadata)) {
        delete chatMetadata[key];
    }
    loadStylesheetAsync.mockResolvedValue();
    saveChatConditional.mockResolvedValue();
    emitEvent.mockResolvedValue();
    deleteMessage.mockResolvedValue();
    getFirstDisplayedMessageId.mockImplementation(() => {
        const ids = [...(chatDomElement?.querySelectorAll('.mes') ?? [])]
            .map(node => Number(node.getAttribute('mesid')))
            .filter(value => !Number.isNaN(value));
        return Math.min(...ids);
    });
    updateViewMessageIds.mockImplementation((startIndex = null) => {
        const minId = startIndex ?? getFirstDisplayedMessageId();
        const nodes = [...(chatDomElement?.querySelectorAll('.mes') ?? [])];
        nodes.forEach((node, idx) => node.setAttribute('mesid', String(minId + idx)));
    });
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

    test('selectToEndOnPick pre-selects through the end on entry, hides Select to End, and clears on re-pick', () => {
        let enabled = true;
        const root = document.createElement('div');
        const header = document.createElement('div');
        const list = document.createElement('div');
        const actionBar = document.createElement('div');
        for (const key of ['m1', 'm2', 'm3', 'm4']) {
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
            selectToEndOnPick: () => enabled,
            onDelete: jest.fn(),
        });

        selection.enter('m2');
        expect(selection.selection.selectedKeys).toEqual(['m2', 'm3', 'm4']);
        expect(actionBar.querySelector('[data-action-id="select-to-end"]')).toBeNull();
        list.querySelector('[data-id="m3"]').click();
        expect(selection.selection.selectedKeys).toEqual(['m3', 'm4']);
        list.querySelector('[data-id="m3"]').click();
        expect(selection.selection.selectedKeys).toEqual([]);
        selection.exit();

        enabled = false;
        selection.enter('m2');
        expect(selection.selection.selectedKeys).toEqual(['m2']);
        expect(actionBar.querySelector('[data-action-id="select-to-end"]')).not.toBeNull();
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

    test('default select-to-end picks every following message and cuts the tail in one step', async () => {
        mountRoleplayDom(4);
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection();
        const rows = document.querySelectorAll('#chat > .mes');
        expect(document.querySelector('#dialogue_del_mes [data-action-id="select-to-end"]')).toBeNull();

        rows[1].click();
        expect([...document.querySelectorAll('#chat > .mes.is-selection-selected')].map(node => node.getAttribute('mesid'))).toEqual(['1', '2', '3']);
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('3 Selected');

        rows[2].click();
        expect([...document.querySelectorAll('#chat > .mes.is-selection-selected')].map(node => node.getAttribute('mesid'))).toEqual(['2', '3']);

        rows[2].click();
        expect(document.querySelectorAll('#chat > .mes.is-selection-selected')).toHaveLength(0);

        rows[1].click();
        document.querySelector('#dialogue_del_mes [data-action-id="delete"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(removeRenderedMessagesFrom).toHaveBeenCalledWith(1);
        expect(chat).toHaveLength(1);
        expect(deleteMessage).not.toHaveBeenCalled();
    });

    test('select-to-end covers unrendered newer messages in a windowed chat and Select All clears all of them', async () => {
        mountRoleplayDom(3);
        chat.push(
            { is_user: true, is_system: false, mes: 'Message 3' },
            { is_user: false, is_system: false, mes: 'Message 4' },
        );
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection();
        const rows = document.querySelectorAll('#chat > .mes');
        const selectAll = document.querySelector('#sb_message_selection_header .sb-selection-select-all');
        const deleteButton = document.querySelector('#dialogue_del_mes [data-action-id="delete"]');

        rows[0].click();
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('5 Selected');
        expect(selectAll.getAttribute('aria-pressed')).toBe('true');

        selectAll.click();
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('0 Selected');
        expect(selectAll.getAttribute('aria-pressed')).toBe('false');
        expect(deleteButton.disabled).toBe(true);

        rows[1].click();
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('4 Selected');

        deleteButton.click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(removeRenderedMessagesFrom).toHaveBeenCalledWith(1);
        expect(chat).toHaveLength(1);
        expect(deleteMessage).not.toHaveBeenCalled();
    });

    test('Select All covers unrendered older messages in a windowed chat and cuts cleanly', async () => {
        mountRoleplayDom(5);
        document.querySelector('#chat > .mes[mesid="0"]').remove();
        document.querySelector('#chat > .mes[mesid="1"]').remove();
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection();
        const selectAll = document.querySelector('#sb_message_selection_header .sb-selection-select-all');

        document.querySelector('#chat > .mes[mesid="2"]').click();
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('3 Selected');
        expect(selectAll.getAttribute('aria-pressed')).toBe('false');

        selectAll.click();
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('5 Selected');
        expect(selectAll.getAttribute('aria-pressed')).toBe('true');

        document.querySelector('#dialogue_del_mes [data-action-id="delete"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(removeRenderedMessagesFrom).toHaveBeenCalledWith(0);
        expect(chat).toHaveLength(0);
        expect(deleteMessage).not.toHaveBeenCalled();
    });

    test('non-tail deletion in a windowed chat deletes unrendered older and newer messages and renumbers rendered rows', async () => {
        powerUser.delete_messages_select_to_end = false;
        mountRoleplayDom(5);
        document.querySelector('#chat > .mes[mesid="0"]').remove();
        document.querySelector('#chat > .mes[mesid="1"]').remove();
        document.querySelector('#chat > .mes[mesid="4"]').remove();
        deleteMessage.mockImplementation(async (id) => {
            const row = chatDomElement.querySelector(`.mes[mesid="${id}"]`);
            if (!row) {
                return;
            }
            const minId = getFirstDisplayedMessageId();
            chat.splice(id, 1);
            row.remove();
            updateViewMessageIds(id <= minId ? id : null);
        });
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection();
        document.querySelector('#sb_message_selection_header .sb-selection-select-all').click();
        document.querySelector('#chat > .mes[mesid="3"]').click();
        expect(document.getElementById('dialogue_del_mes_count')?.textContent).toBe('4 Selected');

        document.querySelector('#dialogue_del_mes [data-action-id="delete"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(chat.map(item => item.mes)).toEqual(['Message 3']);
        expect([...chatDomElement.querySelectorAll('.mes')].map(node => node.getAttribute('mesid'))).toEqual(['0']);
        expect(deleteMessage).toHaveBeenCalledTimes(1);
        expect(deleteMessage).toHaveBeenCalledWith(2, undefined, false, false);
        expect(deleteItemizedPromptForMessage.mock.calls.map(call => call[0])).toEqual([4, 1, 0]);
        expect(showSwipeButtons).toHaveBeenCalled();
    });

    test('non-tail deletion also invokes syncWindowControls after saving', async () => {
        powerUser.delete_messages_select_to_end = false;
        mountRoleplayDom(3);
        const syncWindowControls = jest.fn();
        confirmDestructiveAction.mockResolvedValueOnce(true);

        await openMessageSelection({ syncWindowControls });
        expect(document.querySelector('#dialogue_del_mes [data-action-id="select-to-end"]')).not.toBeNull();
        const rows = document.querySelectorAll('#chat > .mes');
        rows[0].click();
        document.querySelector('#dialogue_del_mes [data-action-id="delete"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(deleteMessage).toHaveBeenCalledWith(0, undefined, false, false);
        expect(syncWindowControls).toHaveBeenCalledTimes(1);
    });
});
