/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
}));
await jest.unstable_mockModule('../../public/scripts/popup.js', () => ({ Popup: class {}, POPUP_TYPE: {}, POPUP_RESULT: {} }));

const archive = '../../public/scripts/extensions/sillybunny-chats-archive/src';
const { parseChatJsonl } = await import(`${archive}/core.js`);
const { cancelNavigation, cancelSearch, cancelViewer, clearViewerMatch, exitDeepSearch } = await import(`${archive}/ui/cancellation.js`);
const { syncBusyControls, stopBusyTask } = await import(`${archive}/ui/busy.js`);
const { appendOption, button: plainButton, el, flatButton, rowActionButton, setCount, setStatus, showCount, syncBanner, tr } = await import(`${archive}/ui/dom.js`);
const { downloadBlob, downloadChat } = await import(`${archive}/ui/downloads.js`);
const {
    commaValues,
    countFromText,
    countText,
    dateFromInput,
    dateInputText,
    mebibytesText,
    sizeFromMebibytes,
} = await import(`${archive}/ui/filter-values.js`);
const { allRows, messageCount, ownerLabel, ownerOrReason } = await import(`${archive}/ui/rows.js`);
const { organizationFocusKey, markOrganizationControl, preserveArchiveFocus } = await import(`${archive}/ui/focus.js`);
const { buildMessagesGroup, buildRawOnlyGroup } = await import(`${archive}/ui/messages.js`);
const { bindSearchField, closeMentionsOnEscape } = await import(`${archive}/ui/search.js`);
const { MESSAGE_PAGE_SIZE, RAW_PREVIEW_CHARS } = await import(`${archive}/ui/constants.js`);

const ctx = {
    translate: text => text,
    timestampToMoment: value => ({ isValid: () => true, format: () => `formatted ${value}` }),
};
// jsdom does not lay out, so it has no scrollIntoView.
Element.prototype.scrollIntoView = jest.fn();
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => {
    document.body.replaceChildren();
    jest.useRealTimers();
});

function chat(count, { header = { chat_metadata: { note: 'kept' } }, mutate } = {}) {
    const lines = header ? [JSON.stringify(header)] : [];
    for (let index = 0; index < count; index++) {
        const record = { name: index % 2 ? 'You' : 'Alice', is_user: index % 2 === 1, send_date: `October ${1 + index % 27}, 2026`, mes: `Message ${index + 1}` };
        lines.push(JSON.stringify(mutate?.(record, index) ?? record));
    }
    return lines.join('\n');
}

async function messagesGroup(raw, state = { deepRows: null, deepQuery: '' }) {
    const shaped = await parseChatJsonl(raw);
    const group = buildMessagesGroup(ctx, state, { raw, shaped });
    document.body.append(group.section);
    return { group, shaped };
}

const cards = () => [...document.querySelectorAll('.sbca-msg')];
const button = name => [...document.querySelectorAll('button, summary')].find(node => node.textContent.trim() === name);

describe('focus survives a rerender', () => {
    function layout() {
        const ui = {
            root: document.createElement('div'),
            list: document.createElement('div'),
            listHeading: document.createElement('h3'),
            viewerContent: document.createElement('div'),
        };
        for (const node of [ui.listHeading, ui.viewerContent]) node.tabIndex = -1;
        ui.root.append(ui.listHeading, ui.list, ui.viewerContent);
        document.body.append(ui.root);
        return ui;
    }

    function control(ui, parent, key, fallback = '') {
        const node = document.createElement('button');
        markOrganizationControl(node, key, fallback);
        parent.append(node);
        return node;
    }

    test('a rebuilt control with the same key takes the focus back', () => {
        const ui = layout();
        const key = organizationFocusKey('manager', 'folders', 'f1', 'rename');
        control(ui, ui.root, key).focus();
        preserveArchiveFocus(ui, () => {
            ui.root.querySelector('[data-sbca-focus-key]').remove();
            control(ui, ui.root, key);
        });
        expect(document.activeElement).toBe(ui.root.querySelector('[data-sbca-focus-key]'));
    });

    test('a control that is gone hands the focus to the one named as its fallback', () => {
        const ui = layout();
        const fallbackKey = organizationFocusKey('manager', 'folders', 'create');
        const create = control(ui, ui.root, fallbackKey);
        const doomed = control(ui, ui.root, organizationFocusKey('manager', 'folders', 'f1', 'delete'), fallbackKey);
        doomed.focus();
        preserveArchiveFocus(ui, () => doomed.remove());
        expect(document.activeElement).toBe(create);
    });

    test('with no keyed control left, the open chat or the list heading gets the focus', () => {
        const ui = layout();
        const inViewer = document.createElement('button');
        ui.viewerContent.append(inViewer);
        inViewer.focus();
        preserveArchiveFocus(ui, () => inViewer.remove());
        expect(document.activeElement).toBe(ui.viewerContent);

        const row = document.createElement('div');
        row.tabIndex = 0;
        ui.list.append(row);
        row.focus();
        preserveArchiveFocus(ui, () => row.remove());
        expect(document.activeElement).toBe(ui.listHeading);
    });

    test('focus outside the archive is never taken', () => {
        const ui = layout();
        const outside = document.createElement('button');
        document.body.append(outside);
        outside.focus();
        preserveArchiveFocus(ui, () => control(ui, ui.root, 'k'));
        expect(document.activeElement).toBe(outside);
    });

    test('focus that stays connected is left where it is', () => {
        const ui = layout();
        const kept = control(ui, ui.root, 'kept');
        control(ui, ui.root, 'other');
        kept.focus();
        preserveArchiveFocus(ui, () => ui.root.querySelectorAll('[data-sbca-focus-key]')[1].remove());
        expect(document.activeElement).toBe(kept);
    });
});

describe('cancelling the open chat', () => {
    test('aborts the load without forgetting it, so a late result can still be recognised as stale', () => {
        const controller = new AbortController();
        const state = { viewerAbort: controller };
        cancelViewer(state);
        expect(controller.signal.aborted).toBe(true);
        expect(state.viewerAbort).toBe(controller);
    });
});

describe('search field keys', () => {
    function mount() {
        const field = document.createElement('div');
        field.className = 'sb-dialog__search';
        const input = document.createElement('input');
        field.append(input);
        const menu = document.createElement('div');
        menu.hidden = true;
        document.body.append(field);
        const ui = { search: input, mentionMenu: menu, mentionIndex: -1, queryTimer: null, characterMentions: [] };
        const cleanup = bindSearchField(ctx, {}, ui);
        return { ui, input, menu, cleanup };
    }

    function press(input, key, init = {}) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        input.dispatchEvent(event);
        return event;
    }

    test('Enter while an IME composes leaves the pending content search alone', () => {
        const { ui, input } = mount();
        ui.queryTimer = setTimeout(() => {}, 10_000);
        const composing = press(input, 'Enter', { isComposing: true });
        expect(composing.defaultPrevented).toBe(false);
        expect(ui.queryTimer).not.toBeNull();
        const plain = press(input, 'Enter');
        expect(plain.defaultPrevented).toBe(true);
        expect(ui.queryTimer).toBeNull();
    });

    test('arrows move through the mention options and Enter picks the active one', () => {
        const { input, menu } = mount();
        const picked = [];
        ['Alice', 'Bob'].forEach((name, index) => {
            const option = document.createElement('button');
            option.className = 'sbca-mention-option';
            option.id = `option-${index}`;
            option.addEventListener('click', () => picked.push(name));
            menu.append(option);
        });
        menu.hidden = false;
        press(input, 'ArrowUp');
        expect(input.getAttribute('aria-activedescendant')).toBe('option-1');
        press(input, 'ArrowDown');
        expect(input.getAttribute('aria-activedescendant')).toBe('option-0');
        press(input, 'Enter');
        expect(picked).toEqual(['Alice']);
    });

    test('Escape closes an open mention menu first and reports it handled', () => {
        const { ui, input, menu } = mount();
        expect(closeMentionsOnEscape(ui)).toBe(false);
        menu.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        expect(closeMentionsOnEscape(ui)).toBe(true);
        expect(menu.hidden).toBe(true);
        expect(input.getAttribute('aria-expanded')).toBe('false');
    });

    test('the cleanup stops the listeners', () => {
        const { ui, input, cleanup } = mount();
        ui.queryTimer = setTimeout(() => {}, 10_000);
        cleanup();
        press(input, 'Enter');
        expect(ui.queryTimer).not.toBeNull();
    });
});

describe('Messages group', () => {
    test('a long chat opens on its first page, pages forward, and jumps to the latest messages', async () => {
        await messagesGroup(chat(250));
        expect(MESSAGE_PAGE_SIZE).toBe(100);
        const list = document.querySelector('.sbca-message-list');
        expect(list.getAttribute('role')).toBe('list');
        expect(list.getAttribute('aria-label')).toBe('Chat Messages');
        expect(cards()).toHaveLength(100);
        expect(cards()[0].textContent).toContain('Message 1');
        expect(button('Show 100 More Messages')).toBeDefined();
        expect(button('Show 100 Earlier Messages')).toBeUndefined();

        button('Show 100 More Messages').click();
        expect(cards()).toHaveLength(100);
        expect(cards()[0].textContent).toContain('Message 101');
        expect(button('Show 100 Earlier Messages')).toBeDefined();
        expect(document.activeElement).toBe(cards()[0]);

        button('Latest Messages').click();
        expect(cards()).toHaveLength(100);
        expect(cards().at(-1).textContent).toContain('Message 250');
        expect(button('Show 100 More Messages')).toBeUndefined();
        expect(document.activeElement).toBe(cards()[0]);
    });

    test('a short chat has no paging and no Latest Messages button', async () => {
        await messagesGroup(chat(5));
        expect(cards()).toHaveLength(5);
        expect(button('Latest Messages')).toBeUndefined();
        expect(document.querySelector('.sbca-pager')).toBeNull();
    });

    test('authors keep their role label and date, and swipes and extra data open lazily', async () => {
        await messagesGroup(chat(6, {
            mutate: (record, index) => (index === 2
                ? { ...record, swipes: ['a', 'b'], extra: { model: 'x' } }
                : index === 3 ? { ...record, is_system: true, name: 'Narrator' } : record),
        }));
        expect(cards()[0].querySelector('time').textContent).toBe('formatted October 1, 2026');
        expect(cards()[1].querySelector('.sbca-role')).toBeNull();
        expect(cards()[3].dataset.sbcaRole).toBe('system');
        expect(cards()[3].querySelector('.sbca-role').textContent).toBe('System');
        expect(cards()[2].textContent).toContain('2 response alternatives');
        const expanders = cards()[2].querySelectorAll('.ds-row-expander');
        expect([...expanders].map(node => node.querySelector('.ds-row-expander__toggle').textContent)).toEqual(['Response Alternatives', 'Extension Data']);
        expect(cards()[2].querySelector('.sbca-json')).toBeNull();
        expanders[1].querySelector('.ds-row-expander__toggle').click();
        await settle();
        expect(JSON.parse(expanders[1].querySelector('.sbca-json').textContent)).toEqual({ model: 'x' });
    });

    test('a search match opens its page, is marked and named, and takes the focus', async () => {
        const state = { deepRows: [], deepQuery: '150' };
        const { group } = await messagesGroup(chat(250), state);
        expect(cards()[0].textContent).toContain('Message 101');
        const marked = document.querySelectorAll('.sbca-msg-match');
        expect(marked).toHaveLength(1);
        expect(marked[0].textContent).toContain('Message 150');
        expect(marked[0].querySelector('.sbca-match-label').textContent).toBe('First search match');
        group.focusMatch();
        expect(document.activeElement).toBe(marked[0]);
    });

    test('a chat with no search never marks a message', async () => {
        await messagesGroup(chat(120));
        expect(document.querySelector('.sbca-msg-match')).toBeNull();
    });

    test('an empty chat says so and offers nothing to page', async () => {
        await messagesGroup(chat(0));
        expect(cards()).toHaveLength(0);
        expect(document.body.textContent).toContain('This chat is empty.');
        expect(document.querySelector('.sbca-pager')).toBeNull();
    });

    test('Show Raw File swaps the messages for the raw text and back', async () => {
        const raw = chat(3);
        await messagesGroup(raw);
        const toggle = button('Show Raw File');
        const view = document.querySelector('.sbca-raw');
        expect(view.hidden).toBe(true);
        expect(toggle.getAttribute('aria-controls')).toBe(view.id);
        toggle.click();
        expect(view.hidden).toBe(false);
        expect(view.textContent).toBe(raw);
        expect(document.querySelector('.sbca-messages').hidden).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(toggle.textContent).toBe('Show Messages');
        toggle.click();
        expect(view.hidden).toBe(true);
        expect(document.querySelector('.sbca-messages').hidden).toBe(false);
    });

    test('a raw file past the preview limit is cut and says how to get the rest', async () => {
        const raw = chat(2, { mutate: (record, index) => ({ ...record, mes: index === 0 ? 'x'.repeat(RAW_PREVIEW_CHARS) : record.mes }) });
        await messagesGroup(raw);
        button('Show Raw File').click();
        const text = document.querySelector('.sbca-raw').textContent;
        expect(text.startsWith(raw.slice(0, RAW_PREVIEW_CHARS))).toBe(true);
        expect(text.length).toBeLessThan(raw.length);
        expect(text.endsWith('Raw preview truncated. Download the original file to inspect the rest.')).toBe(true);
    });

    test('chat metadata is an expander that renders its JSON on first open only', async () => {
        await messagesGroup(chat(2));
        const metadata = [...document.querySelectorAll('.sbca-messages-group > .ds-row-expander')].find(node => node.textContent.includes('Chat Metadata'));
        const toggle = metadata.querySelector('.ds-row-expander__toggle');
        expect(metadata.querySelector('.sbca-json')).toBeNull();
        toggle.click();
        await settle();
        toggle.click();
        toggle.click();
        await settle();
        expect(metadata.querySelectorAll('.sbca-json')).toHaveLength(1);
        expect(JSON.parse(metadata.querySelector('.sbca-json').textContent)).toEqual({ note: 'kept' });
    });

    test('a chat without metadata has no metadata expander', async () => {
        await messagesGroup(chat(2, { header: null }));
        expect(document.querySelector('.sbca-messages-group > .ds-row-expander')).toBeNull();
    });

    test('a file that cannot be parsed shows a warning and the raw text behind its toggle', () => {
        const raw = '{"chat_metadata": {}}\n{this is not json';
        const { section } = buildRawOnlyGroup(ctx, raw);
        document.body.append(section);
        const warning = section.querySelector('[role="alert"]');
        expect(warning.textContent).toContain('This file contains invalid JSONL. You can still download or inspect the original file.');
        const toggle = button('Show Raw File');
        const view = section.querySelector('.sbca-raw');
        expect(view.hidden).toBe(true);
        toggle.click();
        expect(view.textContent).toBe(raw);
        expect(toggle.textContent).toBe('Hide Raw File');
        expect(section.querySelector('.sbca-message-list')).toBeNull();
    });
});

describe('filter field values', () => {
    test('a comma list drops blanks and trims each item', () => {
        expect(commaValues(' alice , ,bob,, carol ')).toEqual(['alice', 'bob', 'carol']);
        expect(commaValues(undefined)).toEqual([]);
        expect(commaValues(null)).toEqual([]);
        expect(commaValues('')).toEqual([]);
    });

    test('a size in mebibytes becomes bytes, and anything that is not a size is no limit', () => {
        expect(sizeFromMebibytes('2')).toBe(2 * 1024 * 1024);
        expect(sizeFromMebibytes('1.5')).toBe(1.5 * 1024 * 1024);
        expect(sizeFromMebibytes('0')).toBe(0);
        for (const text of ['', '   ', undefined, null, 'big', '-1', 'Infinity', '1e999']) {
            expect(sizeFromMebibytes(text)).toBeUndefined();
        }
    });

    test('a count accepts only whole numbers that are not negative', () => {
        expect(countFromText('12')).toBe(12);
        expect(countFromText(' 7 ')).toBe(7);
        expect(countFromText('0')).toBe(0);
        for (const text of ['', ' ', undefined, '2.5', '-3', 'many', '9007199254740993']) {
            expect(countFromText(text)).toBeUndefined();
        }
    });

    test('limits go back into their fields as the text they came from', () => {
        expect(mebibytesText(undefined)).toBe('');
        expect(mebibytesText(sizeFromMebibytes('3'))).toBe('3');
        expect(mebibytesText(1024 * 1024 / 2)).toBe('0.5');
        expect(countText(undefined)).toBe('');
        expect(countText(0)).toBe('0');
        expect(countText(countFromText('41'))).toBe('41');
    });

    test('a date field covers the whole local day from its first to its last millisecond', () => {
        const start = new Date(dateFromInput('2026-03-09'));
        const end = new Date(dateFromInput('2026-03-09', true));
        expect([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds()]).toEqual([2026, 2, 9, 0, 0, 0, 0]);
        expect([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours(), end.getMinutes(), end.getSeconds(), end.getMilliseconds()]).toEqual([2026, 2, 9, 23, 59, 59, 999]);
    });

    test('a date field that is not YYYY-MM-DD sets no limit', () => {
        for (const text of ['', '2026-3-9', '09/03/2026', 'March 9', '2026-03-09T10:00', undefined]) {
            expect(dateFromInput(text)).toBeUndefined();
        }
    });

    test('a stored date limit fills its field again, and a missing or broken one leaves it empty', () => {
        expect(dateInputText(dateFromInput('2026-12-01'))).toBe('2026-12-01');
        expect(dateInputText(dateFromInput('2026-01-31', true))).toBe('2026-01-31');
        expect(dateInputText(undefined)).toBe('');
        expect(dateInputText(Number.NaN)).toBe('');
    });
});

describe('row labels', () => {
    const named = { kind: 'chat', ownerName: 'Alice' };

    test('all rows lists the chats before the orphans', () => {
        const state = { rows: [{ id: 'a' }, { id: 'b' }], orphanRows: [{ id: 'o' }] };
        expect(allRows(state).map(item => item.id)).toEqual(['a', 'b', 'o']);
    });

    test('an owner shows its name, an unlinked group says so, and anything else is unknown', () => {
        expect(ownerLabel(ctx, named)).toBe('Alice');
        expect(ownerLabel(ctx, { orphanType: 'unlinked-group' })).toBe('Unlinked group');
        expect(ownerLabel(ctx, { orphanType: 'root' })).toBe('Unknown owner');
        expect(ownerLabel(ctx, {})).toBe('Unknown owner');
    });

    test('an orphan shows why it is orphaned, and a chat shows its owner', () => {
        expect(ownerOrReason(ctx, named)).toBe('Alice');
        expect(ownerOrReason(ctx, { kind: 'orphan', orphanType: 'missing-character' })).toBe('Missing character');
        expect(ownerOrReason(ctx, { kind: 'orphan', orphanType: 'missing-group' })).toBe('Missing group');
        expect(ownerOrReason(ctx, { kind: 'orphan', orphanType: 'unlinked-group' })).toBe('Unlinked group');
        expect(ownerOrReason(ctx, { kind: 'orphan', orphanType: 'root' })).toBe('Root file');
        expect(ownerOrReason(ctx, { kind: 'orphan', orphanType: 'something-new' })).toBe('Orphaned');
    });

    test('one message is singular and every other count is plural', () => {
        expect(messageCount(ctx, 1)).toBe('1 message');
        expect(messageCount(ctx, 0)).toBe('0 messages');
        expect(messageCount(ctx, 25)).toBe('25 messages');
    });
});

describe('dom helpers', () => {
    function statusUi() {
        const ui = {
            status: document.createElement('div'),
            banner: document.createElement('div'),
            bannerText: document.createElement('span'),
            bannerAction: document.createElement('button'),
            dialog: { setSubtitle: jest.fn() },
            listPage: { setSubtitle: jest.fn() },
        };
        ui.status.setAttribute('aria-busy', 'true');
        return ui;
    }

    test('translation fills each placeholder everywhere it appears, and keeps replacement text literal', () => {
        const translating = { translate: text => `<${text}>` };
        expect(tr(translating, '{a} and {a} and {b}', { a: 1, b: '$&' })).toBe('<1 and 1 and $&>');
        expect(tr({}, '{a}-{a}-{b}', { a: 1, b: '$&' })).toBe('1-1-$&');
        expect(tr({}, 'plain')).toBe('plain');
        expect(tr(ctx, 'No {missing} value', {})).toBe('No {missing} value');
    });

    test('elements are built with the class and text that were asked for', () => {
        const node = el('p', 'note', '');
        expect(node.className).toBe('note');
        expect(node.textContent).toBe('');
        expect(el('p').className).toBe('');
        expect(el('p', '', '0').textContent).toBe('0');
        const action = plainButton('go', 'Go');
        expect(action.type).toBe('button');
        expect(action.className).toBe('go');
    });

    test('options are appended with their value and label', () => {
        const select = document.createElement('select');
        const option = appendOption(select, 'v', 'Label');
        expect(select.options).toHaveLength(1);
        expect(option.value).toBe('v');
        expect(option.textContent).toBe('Label');
    });

    test('icon buttons name themselves for assistive technology and hide their glyph', () => {
        const row = rowActionButton('Delete chat', 'trash', 'danger');
        expect(row.className).toBe('sbca-row-action danger');
        expect(row.title).toBe('Delete chat');
        expect(row.getAttribute('aria-label')).toBe('Delete chat');
        expect(row.querySelector('i.fa-solid.fa-trash').getAttribute('aria-hidden')).toBe('true');
        expect(rowActionButton('Open', 'eye').className).toBe('sbca-row-action');

        const withIcon = flatButton('Save', 'floppy-disk', 'primary');
        expect(withIcon.className).toBe('sbca-flat-button primary');
        expect(withIcon.querySelector('i.fa-floppy-disk')).not.toBeNull();
        expect(withIcon.querySelector('.sbca-button-copy').textContent).toBe('Save');
        expect(flatButton('Cancel').querySelector('i')).toBeNull();
    });

    test('a quiet status is announced but keeps the banner hidden; an alert shows it', () => {
        const ui = statusUi();
        setStatus(ui, 'Loaded 4 chats.');
        expect(ui.status.textContent).toBe('Loaded 4 chats.');
        expect(ui.bannerText.textContent).toBe('Loaded 4 chats.');
        expect(ui.banner.hidden).toBe(true);

        setStatus(ui, 'Could not load.', { alert: true });
        expect(ui.banner.hasAttribute('data-alert')).toBe(true);
        expect(ui.banner.hidden).toBe(false);

        setStatus(ui, '', { alert: true });
        expect(ui.banner.hasAttribute('data-alert')).toBe(false);
        expect(ui.banner.hidden).toBe(true);
    });

    test('the banner stays hidden behind the status page, even while busy or alerting', () => {
        const ui = statusUi();
        ui.banner.dataset.busy = 'true';
        syncBanner(ui);
        expect(ui.banner.hidden).toBe(false);
        ui.statusPageShown = true;
        syncBanner(ui);
        expect(ui.banner.hidden).toBe(true);
    });

    test('the count goes to both headers, and an active selection blanks it', () => {
        const ui = statusUi();
        setCount(ui, '12 chats');
        expect(ui.dialog.setSubtitle).toHaveBeenLastCalledWith('12 chats');
        expect(ui.listPage.setSubtitle).toHaveBeenLastCalledWith('12 chats');
        ui.selection = { isActive: true };
        showCount(ui);
        expect(ui.dialog.setSubtitle).toHaveBeenLastCalledWith('');
        expect(ui.listPage.setSubtitle).toHaveBeenLastCalledWith('');
        ui.selection = { isActive: false };
        showCount(ui);
        expect(ui.dialog.setSubtitle).toHaveBeenLastCalledWith('12 chats');

        const bare = { dialog: { setSubtitle: jest.fn() } };
        showCount(bare);
        expect(bare.dialog.setSubtitle).toHaveBeenCalledWith('');
    });
});

describe('busy banner and cancelling work', () => {
    function busyUi() {
        const ui = {
            status: document.createElement('div'),
            banner: document.createElement('div'),
            bannerText: document.createElement('span'),
            bannerAction: document.createElement('button'),
            viewerContent: document.createElement('div'),
        };
        ui.banner.append(ui.bannerText, ui.bannerAction);
        document.body.append(ui.status, ui.banner, ui.viewerContent);
        return ui;
    }

    test('a load shows Cancel, a scan shows Stop Scan, and a search shows the banner without a button', () => {
        const ui = busyUi();
        const state = { listAbort: new AbortController() };
        syncBusyControls(ctx, state, ui);
        expect(ui.bannerAction.textContent).toBe('Cancel');
        expect(ui.bannerAction.hidden).toBe(false);
        expect(ui.banner.dataset.busy).toBe('true');
        expect(ui.banner.hidden).toBe(false);

        state.listAbort = null;
        state.scanAbort = new AbortController();
        syncBusyControls(ctx, state, ui);
        expect(ui.bannerAction.textContent).toBe('Stop Scan');
        expect(ui.bannerAction.hidden).toBe(false);

        state.scanAbort = null;
        state.searchAbort = new AbortController();
        syncBusyControls(ctx, state, ui);
        expect(ui.bannerAction.hidden).toBe(true);
        expect(ui.banner.dataset.busy).toBe('true');
    });

    test('a load outranks a scan, and a scan outranks a search', () => {
        const ui = busyUi();
        syncBusyControls(ctx, { listAbort: {}, scanAbort: {}, searchAbort: {} }, ui);
        expect(ui.bannerAction.dataset.task).toBe('load');
        syncBusyControls(ctx, { scanAbort: {}, searchAbort: {} }, ui);
        expect(ui.bannerAction.dataset.task).toBe('scan');
    });

    test('when the work ends the banner clears and a stopped button is armed again for the next task', () => {
        const ui = busyUi();
        const state = { listAbort: new AbortController() };
        syncBusyControls(ctx, state, ui);
        stopBusyTask(ctx, state, ui);
        expect(ui.bannerAction.disabled).toBe(true);
        syncBusyControls(ctx, state, ui);
        expect(ui.bannerAction.disabled).toBe(true);

        state.listAbort = null;
        syncBusyControls(ctx, state, ui);
        expect(ui.banner.dataset.busy).toBeUndefined();
        expect(ui.banner.hidden).toBe(true);
        expect(ui.bannerAction.hidden).toBe(true);

        state.scanAbort = new AbortController();
        syncBusyControls(ctx, state, ui);
        expect(ui.bannerAction.disabled).toBe(false);
        expect(ui.bannerAction.textContent).toBe('Stop Scan');
    });

    test('stopping a load aborts it and shows Stopping…', () => {
        const ui = busyUi();
        const state = { listAbort: new AbortController(), scanAbort: new AbortController() };
        stopBusyTask(ctx, state, ui);
        expect(state.listAbort.signal.aborted).toBe(true);
        expect(state.scanAbort.signal.aborted).toBe(false);
        expect(ui.bannerAction.textContent).toBe('Stopping…');
        expect(ui.bannerAction.disabled).toBe(true);
    });

    test('stopping a scan aborts it and says the current server scan still finishes', () => {
        const ui = busyUi();
        const state = { scanAbort: new AbortController() };
        stopBusyTask(ctx, state, ui);
        expect(state.scanAbort.signal.aborted).toBe(true);
        expect(ui.status.textContent).toBe('Stopping after the current server scan…');
        expect(ui.bannerAction.textContent).toBe('Stopping…');
    });

    test('stopping with nothing to stop changes nothing', () => {
        const ui = busyUi();
        ui.bannerAction.textContent = 'Cancel';
        stopBusyTask(ctx, { searchAbort: new AbortController() }, ui);
        expect(ui.bannerAction.textContent).toBe('Cancel');
        expect(ui.bannerAction.disabled).toBe(false);
        expect(ui.status.textContent).toBe('');
    });

    test('cancelling a search aborts it once, clears the status and the busy flag', () => {
        const ui = busyUi();
        const controller = new AbortController();
        const state = { searchAbort: controller };
        ui.status.textContent = 'Searching…';
        ui.status.setAttribute('aria-busy', 'true');
        ui.banner.dataset.busy = 'true';
        cancelSearch(ctx, state, ui);
        expect(controller.signal.aborted).toBe(true);
        expect(state.searchAbort).toBeNull();
        expect(ui.status.textContent).toBe('');
        expect(ui.status.hasAttribute('aria-busy')).toBe(false);
        expect(ui.banner.dataset.busy).toBeUndefined();
    });

    test('cancelling with no search running leaves a status message alone', () => {
        const ui = busyUi();
        ui.status.textContent = 'Loaded 3 chats.';
        ui.status.setAttribute('aria-busy', 'true');
        cancelSearch(ctx, { searchAbort: null }, ui);
        expect(ui.status.textContent).toBe('Loaded 3 chats.');
        expect(ui.status.hasAttribute('aria-busy')).toBe(false);
    });

    test('leaving deep search cancels the search, drops its results and unmarks the open chat', () => {
        const ui = busyUi();
        ui.viewerContent.innerHTML = '<div class="sbca-msg sbca-msg-match keep"><span class="sbca-match-label">Match</span></div><div class="sbca-msg"></div>';
        const controller = new AbortController();
        const state = { searchAbort: controller, deepRows: [{ id: 1 }], deepQuery: 'storm' };
        exitDeepSearch(ctx, state, ui);
        expect(controller.signal.aborted).toBe(true);
        expect(state.deepRows).toBeNull();
        expect(state.deepQuery).toBe('');
        expect(ui.viewerContent.querySelector('.sbca-msg-match')).toBeNull();
        expect(ui.viewerContent.querySelector('.sbca-match-label')).toBeNull();
        expect(ui.viewerContent.querySelector('.keep')).not.toBeNull();
    });

    test('clearing the match marks leaves the messages themselves in place', () => {
        const ui = busyUi();
        ui.viewerContent.innerHTML = '<div class="sbca-msg sbca-msg-match"></div><div class="sbca-msg sbca-msg-match"></div>';
        clearViewerMatch(ui);
        expect(ui.viewerContent.querySelectorAll('.sbca-msg')).toHaveLength(2);
        expect(ui.viewerContent.querySelectorAll('.sbca-msg-match')).toHaveLength(0);
    });

    test('cancelling navigation aborts it, and does nothing when none runs', () => {
        const controller = new AbortController();
        cancelNavigation({ navigationAbort: controller });
        expect(controller.signal.aborted).toBe(true);
        expect(() => cancelNavigation({})).not.toThrow();
        expect(() => cancelViewer({})).not.toThrow();
    });
});

describe('downloading a chat', () => {
    let created;
    let clicks;

    function downloadUi() {
        return { status: document.createElement('div'), bannerText: document.createElement('span'), banner: document.createElement('div') };
    }

    function readBlob(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsText(blob);
        });
    }

    const originalCreateObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

    const installUrl = () => {
        created = [];
        clicks = [];
        URL.createObjectURL = jest.fn(blob => {
            created.push(blob);
            return `blob:test/${created.length}`;
        });
        URL.revokeObjectURL = jest.fn();
        jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() {
            clicks.push({ href: this.href, download: this.download, attached: this.isConnected });
        });
    };

    const flushRevokeTimer = () => new Promise(resolve => setTimeout(resolve, 0));

    afterEach(() => {
        if (originalCreateObjectUrlDescriptor) {
            Object.defineProperty(URL, 'createObjectURL', originalCreateObjectUrlDescriptor);
        } else {
            delete URL.createObjectURL;
        }
        if (originalRevokeObjectUrlDescriptor) {
            Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectUrlDescriptor);
        } else {
            delete URL.revokeObjectURL;
        }
        jest.useRealTimers();
        jest.restoreAllMocks();
        delete window.toastr;
    });

    const raw = [
        JSON.stringify({ chat_metadata: {} }),
        JSON.stringify({ name: 'Alice', mes: 'Hello there' }),
        JSON.stringify({ name: 'System', mes: 'Hidden note', is_system: true }),
        JSON.stringify({ name: 'You', mes: 'Hi', extra: { display_text: 'Hi (shown)' } }),
    ].join('\n');

    test('JSONL is saved exactly as stored under the chat file id', async () => {
        installUrl();
        window.toastr = { success: jest.fn(), error: jest.fn() };
        const ui = downloadUi();
        downloadChat(ctx, ui, { file_id: 'abc123' }, raw, 'jsonl');
        expect(created).toHaveLength(1);
        expect(created[0].type).toBe('application/x-ndjson;charset=utf-8');
        expect(await readBlob(created[0])).toBe(raw);
        expect(clicks).toEqual([{ href: 'blob:test/1', download: 'abc123.jsonl', attached: true }]);
        expect(document.querySelector('a[download]')).toBeNull();
        expect(ui.status.textContent).toBe('Download started.');
        expect(window.toastr.success).toHaveBeenCalledWith('Download started.');
        await flushRevokeTimer();
    });

    test('text export keeps spoken messages with their display text and leaves system messages out', async () => {
        installUrl();
        const ui = downloadUi();
        downloadChat(ctx, ui, { file_id: 'abc123' }, raw, 'txt');
        expect(created[0].type).toBe('text/plain;charset=utf-8');
        expect(await readBlob(created[0])).toBe('Alice: Hello there\n\nYou: Hi (shown)');
        expect(clicks[0].download).toBe('abc123.txt');
        await flushRevokeTimer();
    });

    test('a file that is not valid JSONL reports the failure for text export and downloads nothing', () => {
        installUrl();
        window.toastr = { success: jest.fn(), error: jest.fn() };
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const ui = downloadUi();
        downloadChat(ctx, ui, { file_id: 'bad' }, '{"mes": "ok"}\n{broken', 'txt');
        expect(created).toHaveLength(0);
        expect(clicks).toHaveLength(0);
        expect(ui.status.textContent).toBe('Could not prepare this download.');
        expect(window.toastr.error).toHaveBeenCalledWith('Could not prepare this download.');
        expect(window.toastr.success).not.toHaveBeenCalled();
        expect(consoleError).toHaveBeenCalledTimes(1);
    });

    test('the same broken file can still be saved as raw JSONL', async () => {
        installUrl();
        const ui = downloadUi();
        downloadChat(ctx, ui, { file_id: 'bad' }, '{broken', 'jsonl');
        expect(await readBlob(created[0])).toBe('{broken');
        expect(ui.status.textContent).toBe('Download started.');
        await flushRevokeTimer();
    });

    test('the object URL is released after the click, not before', () => {
        jest.useFakeTimers();
        installUrl();
        downloadBlob('x', 'text/plain', 'x.txt');
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        jest.runAllTimers();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test/1');
    });
});
