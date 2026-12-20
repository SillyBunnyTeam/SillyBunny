/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import fs from 'node:fs';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { createFakeAdapter } from '../../support/helpers/fake-manage-adapter.js';

const confirmDestructiveAction = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));

const { createCollectionList } = await import('../../../public/scripts/sillybunny-manage/collection-list.js');

const settle = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };

let root;
let actionBar;
let header;
let handle;
let query;
let reports;
let opened;

/** A list in the shape a host mounts it: a root, a standalone selection header, an action bar and the list under them. */
async function mount(adapter, options = {}) {
    handle = createCollectionList({
        adapter,
        root,
        header,
        actionBar,
        getQuery: () => query,
        report: (shown, total) => reports.push([shown, total]),
        onOpened: item => opened.push(item.key),
        ...options,
    });
    root.append(handle.element);
    await handle.refresh();
    return handle;
}

const rows = () => [...root.querySelectorAll('.sb-manage-row')];
const labels = () => rows().map(row => row.querySelector('.ds-entity-row__title').textContent);
const row = key => root.querySelector(`.sb-manage-row[data-sb-list-key="${key}"]`);
const removeButton = key => row(key)?.querySelector('.sb-manage-row__remove');
const actionButton = id => actionBar.querySelector(`[data-action-id="${id}"]`);

beforeEach(() => {
    document.body.replaceChildren();
    root = document.createElement('div');
    header = document.createElement('div');
    actionBar = document.createElement('div');
    root.append(header, actionBar);
    document.body.append(root);
    window.matchMedia = () => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    globalThis.toastr = { error: jest.fn(), success: jest.fn(), warning: jest.fn() };
    confirmDestructiveAction.mockReset();
    confirmDestructiveAction.mockImplementation(async () => true);
    query = '';
    reports = [];
    opened = [];
    handle = null;
});

afterEach(() => {
    handle?.destroy();
    document.body.replaceChildren();
    delete globalThis.toastr;
});

describe('the collection list', () => {
    test('draws the items of the adapter as rows with a name, a subtitle and the icon of the collection', async () => {
        const adapter = createFakeAdapter();
        adapter.store[1].subtitle = 'Second one';
        await mount(adapter);
        expect(labels()).toEqual(['Alpha', 'Beta', 'Gamma']);
        expect(row('beta').querySelector('.ds-entity-row__subtitle').textContent).toBe('Second one');
        expect(row('alpha').querySelector('.sb-manage-row__icon').className).toContain('fa-puzzle-piece');
        expect(handle.element.querySelector('[role="list"]').getAttribute('aria-label')).toBe('Widgets');
        expect(handle.total).toBe(3);
        expect(handle.visibleCount).toBe(3);
    });

    test('the item in use has the current state and the selected fill', async () => {
        await mount(createFakeAdapter({ current: 'beta' }));
        expect(row('beta').getAttribute('aria-current')).toBe('true');
        expect(row('beta').classList.contains('is-selected')).toBe(true);
        expect(row('alpha').hasAttribute('aria-current')).toBe(false);
    });

    test('a row has no menu button, and a remove button that is named for its item', async () => {
        await mount(createFakeAdapter());
        expect(root.querySelector('[aria-haspopup="menu"]')).toBeNull();
        expect(removeButton('alpha').getAttribute('aria-label')).toBe('Delete Alpha');
        expect(removeButton('alpha').closest('.ds-entity-row__suffix')).not.toBeNull();
    });

    test('a collection without a remove action has no remove buttons, and one without open has rows that open nothing', async () => {
        await mount(createFakeAdapter({ canRemove: false, canOpen: false }));
        expect(root.querySelector('.sb-manage-row__remove')).toBeNull();
        row('alpha').click();
        await settle();
        expect(opened).toEqual([]);
    });

    test('the search narrows the rows and reports the shown and the total count', async () => {
        await mount(createFakeAdapter({ names: ['Alpha', 'Alpine', 'Beta'] }));
        query = 'alp';
        handle.render();
        expect(labels()).toEqual(['Alpha', 'Alpine']);
        expect(reports.at(-1)).toEqual([2, 3]);
        expect(handle.visibleCount).toBe(2);
        expect(handle.total).toBe(3);
    });

    test('an empty collection and an empty search say so', async () => {
        await mount(createFakeAdapter({ names: [] }));
        expect(handle.element.querySelector('.sb-status-page').textContent).toContain('No Widgets');
        expect(root.querySelector('.sb-manage-list__rows').hidden).toBe(true);
        expect(root.querySelector('[role="list"]')).toBeNull();
        handle.destroy();
        root.replaceChildren(header, actionBar);
        await mount(createFakeAdapter());
        query = 'zzz';
        handle.render();
        expect(handle.element.querySelector('.sb-status-page').textContent).toContain('No Results Found');
        expect(rows()).toHaveLength(0);
    });

    test('Show More adds the next 50 rows, and Select All takes every item behind it', async () => {
        const names = Array.from({ length: 120 }, (_, index) => `Item ${String(index).padStart(3, '0')}`);
        await mount(createFakeAdapter({ names }));
        expect(rows()).toHaveLength(50);
        const more = handle.element.querySelector('.sb-list-show-more');
        expect(more.hidden).toBe(false);
        handle.selection.enter('item 000', row('item 000'));
        handle.selection.selectAll();
        expect(handle.selection.count).toBe(120);
        handle.selection.exit();
        more.querySelector('button').click();
        await settle();
        expect(rows()).toHaveLength(100);
        more.querySelector('button').click();
        await settle();
        expect(rows()).toHaveLength(120);
        expect(more.hidden).toBe(true);
    });

    test('Select All covers the filtered items only', async () => {
        await mount(createFakeAdapter({ names: ['Alpha', 'Alpine', 'Beta'] }));
        query = 'alp';
        handle.render();
        handle.selection.enter('alpha', row('alpha'));
        handle.selection.selectAll();
        expect(handle.selection.selectedKeys.sort()).toEqual(['alpha', 'alpine']);
    });
});

describe('entering selection mode from a row', () => {
    test('a secondary click, the Menu key and Shift+F10 select that row, and a primary click opens it', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        row('beta').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 4, clientY: 4 }));
        expect(handle.selection.isActive).toBe(true);
        expect(handle.selection.selectedKeys).toEqual(['beta']);
        handle.selection.exit();

        row('gamma').focus();
        row('gamma').dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
        expect(handle.selection.selectedKeys).toEqual(['gamma']);
        handle.selection.exit();

        row('alpha').focus();
        row('alpha').dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
        expect(handle.selection.selectedKeys).toEqual(['alpha']);
        expect(adapter.calls.open).toEqual([]);
    });

    test('a long press on a touch screen selects that row, and the click that follows it opens nothing', async () => {
        jest.useFakeTimers();
        try {
            const adapter = createFakeAdapter();
            await mount(adapter);
            const press = new Event('pointerdown', { bubbles: true, cancelable: true });
            for (const [property, value] of Object.entries({ pointerType: 'touch', pointerId: 1, clientX: 5, clientY: 5 })) Object.defineProperty(press, property, { value });
            row('gamma').dispatchEvent(press);
            jest.advanceTimersByTime(500);
            expect(handle.selection.selectedKeys).toEqual(['gamma']);
            row('gamma').click();
            expect(adapter.calls.open).toEqual([]);
        } finally {
            jest.useRealTimers();
        }
    });

    test('Ctrl+click and Shift+click select, and the row they hit does not open', async () => {
        const adapter = createFakeAdapter({ names: ['Alpha', 'Beta', 'Gamma', 'Delta'] });
        await mount(adapter);
        row('beta').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        expect(handle.selection.selectedKeys).toEqual(['beta']);
        row('delta').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
        expect(handle.selection.selectedKeys.sort()).toEqual(['beta', 'delta', 'gamma']);
        expect(adapter.calls.open).toEqual([]);
    });

    test('a click on a row opens the item and tells the host', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        row('gamma').click();
        await settle();
        expect(adapter.calls.open).toEqual(['gamma']);
        expect(opened).toEqual(['gamma']);
    });

    test('Return on a focused row opens it', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        row('beta').focus();
        row('beta').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle();
        expect(adapter.calls.open).toEqual(['beta']);
    });

    test('an adapter that declines to open keeps the host from closing', async () => {
        const adapter = createFakeAdapter();
        adapter.open = async () => false;
        await mount(adapter);
        row('beta').click();
        await settle();
        expect(opened).toEqual([]);
    });

    test('a click on the remove button does not open the row', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        removeButton('beta').click();
        await settle();
        expect(adapter.calls.open).toEqual([]);
    });

    test('while selecting, a click toggles the row and opens nothing', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        handle.selection.enter('alpha', row('alpha'));
        row('beta').click();
        expect(handle.selection.selectedKeys.sort()).toEqual(['alpha', 'beta']);
        expect(adapter.calls.open).toEqual([]);
    });

    test('the remove buttons leave the tab order while rows are selected', async () => {
        await mount(createFakeAdapter());
        handle.selection.enter('alpha', row('alpha'));
        expect(row('beta').querySelector('.ds-entity-row__suffix').inert).toBe(true);
        handle.selection.exit();
        expect(row('beta').querySelector('.ds-entity-row__suffix').inert).toBe(false);
    });
});

describe('items that cannot be selected', () => {
    test('stay in the list with an insensitive check and the reason, and have no remove button', async () => {
        await mount(createFakeAdapter({ unselectable: { beta: 'Built-in' } }));
        expect(removeButton('beta')).toBeNull();
        expect(removeButton('alpha')).not.toBeNull();
        handle.selection.enter('alpha', row('alpha'));
        const check = row('beta').querySelector('.sb-selection-check');
        expect(check.disabled).toBe(true);
        expect(check.title).toBe('Built-in');
        expect(row('beta').querySelector('.ds-entity-row__badge').textContent).toBe('Built-in');
    });

    test.each([['Ctrl+click', { ctrlKey: true }], ['Shift+click', { shiftKey: true }]])('%s on one neither starts the mode nor opens it', async (_name, modifier) => {
        const adapter = createFakeAdapter({ unselectable: { beta: 'Built-in' } });
        await mount(adapter);
        row('beta').focus();
        row('beta').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, ...modifier }));
        row('beta').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifier }));
        await settle();
        expect(handle.selection.isActive).toBe(false);
        expect(adapter.calls.open).toEqual([]);
    });

    test('Select All and a click pass over them', async () => {
        await mount(createFakeAdapter({ unselectable: { beta: 'Built-in' } }));
        handle.selection.enter('alpha', row('alpha'));
        handle.selection.selectAll();
        expect(handle.selection.selectedKeys.sort()).toEqual(['alpha', 'gamma']);
        row('beta').click();
        expect(handle.selection.selectedKeys.sort()).toEqual(['alpha', 'gamma']);
    });
});

describe('deleting', () => {
    test('the remove button asks once for one item, with the count and no name, and deletes it', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        removeButton('beta').click();
        await settle();
        expect(adapter.calls.confirm).toEqual([1]);
        expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete this widget? This cannot be undone.', confirmLabel: 'Delete' });
        expect(adapter.calls.delete).toEqual([['beta']]);
        expect(labels()).toEqual(['Alpha', 'Gamma']);
        expect(handle.selection.isActive).toBe(false);
    });

    test('Cancel in the alert deletes nothing', async () => {
        const adapter = createFakeAdapter();
        confirmDestructiveAction.mockImplementation(async () => false);
        await mount(adapter);
        removeButton('beta').click();
        await settle();
        expect(adapter.calls.delete).toEqual([]);
        expect(labels()).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    test('the Delete action of the bar asks once for the count of the selection, runs it and leaves the mode', async () => {
        const adapter = createFakeAdapter({ names: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'] });
        await mount(adapter);
        handle.selection.enter('alpha', row('alpha'));
        handle.selection.select(['alpha', 'gamma', 'epsilon']);
        actionButton('delete').click();
        await settle();
        expect(confirmDestructiveAction).toHaveBeenCalledTimes(1);
        expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete 3 widgets? This cannot be undone.', confirmLabel: 'Delete' });
        expect(adapter.calls.delete).toEqual([['alpha', 'gamma', 'epsilon']]);
        expect(labels()).toEqual(['Beta', 'Delta']);
        expect(handle.selection.isActive).toBe(false);
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('items that failed stay selected, the mode stays, and one toast says how many failed', async () => {
        const adapter = createFakeAdapter({ names: ['Alpha', 'Beta', 'Gamma', 'Delta'], failing: ['beta', 'delta'] });
        await mount(adapter);
        handle.selection.enter('alpha', row('alpha'));
        handle.selection.selectAll();
        actionButton('delete').click();
        await settle();
        expect(labels()).toEqual(['Beta', 'Delta']);
        expect(handle.selection.isActive).toBe(true);
        expect(handle.selection.selectedKeys.sort()).toEqual(['beta', 'delta']);
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        expect(globalThis.toastr.error.mock.calls[0][0]).toContain('2 of 4');
    });

    test('a failed remove button keeps the item and tells the user', async () => {
        await mount(createFakeAdapter({ failing: ['beta'] }));
        removeButton('beta').click();
        await settle();
        expect(labels()).toEqual(['Alpha', 'Beta', 'Gamma']);
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('the list is busy while an action runs: the bar is inert, the list says so, and a second remove is ignored', async () => {
        const adapter = createFakeAdapter({ names: ['Alpha', 'Beta', 'Gamma'] });
        await mount(adapter);
        const release = adapter.hold();
        handle.selection.enter('alpha', row('alpha'));
        handle.selection.select(['alpha', 'beta']);
        actionButton('delete').click();
        await settle();
        expect(handle.isBusy).toBe(true);
        expect(actionBar.inert).toBe(true);
        expect(root.querySelector('[role="list"]').getAttribute('aria-busy')).toBe('true');
        expect(header.querySelector('.sb-selection-select-all').disabled).toBe(true);
        removeButton('gamma').click();
        row('gamma').click();
        await settle();
        expect(adapter.calls.delete).toHaveLength(1);
        expect(adapter.calls.open).toEqual([]);
        release();
        await settle();
        expect(handle.isBusy).toBe(false);
        expect(root.querySelector('[role="list"]').hasAttribute('aria-busy')).toBe(false);
    });

    test('a remove button is busy-locked the same way', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        const release = adapter.hold();
        removeButton('alpha').click();
        await settle();
        expect(handle.isBusy).toBe(true);
        expect(root.querySelector('[role="list"]').getAttribute('aria-busy')).toBe('true');
        expect(row('beta').querySelector('.ds-entity-row__suffix').inert).toBe(true);
        release();
        await settle();
        expect(handle.isBusy).toBe(false);
        expect(row('beta').querySelector('.ds-entity-row__suffix').inert).toBe(false);
    });

    test('focus goes to a neighbour row when the row that had it is deleted', async () => {
        await mount(createFakeAdapter());
        removeButton('beta').focus();
        removeButton('beta').click();
        await settle();
        expect(document.activeElement).toBe(row('gamma'));
    });
});

describe('actions with a choice', () => {
    test('choose gets the keys, the trigger and the bounds, and run gets what it answered', async () => {
        const adapter = createFakeAdapter({ withExport: true });
        const bounds = document.createElement('div');
        await mount(adapter, { bounds });
        handle.selection.enter('alpha', row('alpha'));
        handle.selection.select(['alpha', 'beta']);
        const button = actionButton('export');
        button.click();
        await settle();
        expect(adapter.calls.choose[0].keys).toEqual(['alpha', 'beta']);
        expect(adapter.calls.choose[0].context.bounds).toBe(bounds);
        expect(adapter.calls.choose[0].context.trigger).toBe(button);
        expect(adapter.calls.export).toEqual([{ keys: ['alpha', 'beta'], choice: 'zip' }]);
        expect(confirmDestructiveAction).not.toHaveBeenCalled();
        expect(handle.selection.isActive).toBe(false);
    });

    test.each([['choose', 'export', () => { handle.selection.enter('alpha', row('alpha')); actionButton('export').click(); }], ['confirm', 'delete', () => removeButton('beta').click()]])('an adapter whose %s throws is logged and toasted once, and no action runs', async (hook, id, press) => {
        const adapter = createFakeAdapter({ withExport: true });
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const unhandled = jest.fn();
        process.on('unhandledRejection', unhandled);
        await mount(adapter);
        adapter.actions.find(action => action.id === id)[hook] = () => { throw new Error('boom'); };

        press();
        await settle();
        await new Promise(resolve => setTimeout(resolve, 0));
        process.off('unhandledRejection', unhandled);

        expect(unhandled).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalled();
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        expect(adapter.calls.delete).toEqual([]);
        expect(adapter.calls.export).toEqual([]);
        error.mockRestore();
    });

    test('only the action marked remove gets a button on each row, and the bar lists every action', async () => {
        await mount(createFakeAdapter({ withExport: true }));
        expect(root.querySelectorAll('.sb-manage-row__remove')).toHaveLength(3);
        expect(actionBar.hidden).toBe(true);
        handle.selection.enter('alpha', row('alpha'));
        expect([...actionBar.querySelectorAll('.sb-selection-action')].map(button => button.dataset.actionId)).toEqual(['delete', 'export']);
    });
});

describe('the adapter and the host', () => {
    test('a change that the adapter announces draws the list again', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        adapter.store.push({ key: 'delta', label: 'Delta' });
        adapter.emit();
        await settle();
        expect(labels()).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
    });

    test('destroy unsubscribes from the adapter', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        expect(adapter.listenerCount).toBe(1);
        handle.destroy();
        expect(adapter.listenerCount).toBe(0);
    });

    test('a list that was refreshed twice draws the answer of the later call', async () => {
        const adapter = createFakeAdapter();
        await mount(adapter);
        const slow = adapter.list;
        let releaseFirst;
        adapter.list = () => new Promise(resolve => { releaseFirst = () => resolve([{ key: 'old', label: 'Old' }]); });
        const first = handle.refresh();
        adapter.list = slow;
        const second = handle.refresh();
        await second;
        releaseFirst();
        await first;
        expect(labels()).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    test('a standalone header shows the count while selecting and goes away when it ends, with no dialog frame', async () => {
        await mount(createFakeAdapter());
        expect(header.hidden).toBe(true);
        handle.selection.enter('alpha', row('alpha'));
        expect(header.hidden).toBe(false);
        expect(header.querySelector('.sb-selection-title').textContent).toBe('1 selected');
        expect(document.querySelector('dialog')).toBeNull();
        handle.selection.exit();
        expect(header.hidden).toBe(true);
    });

    test('the module imports no dialog frame, so any host can mount it', () => {
        const source = fs.readFileSync(new URL('../../../public/scripts/sillybunny-manage/collection-list.js', import.meta.url), 'utf8');
        expect(source).not.toMatch(/from\s+['"][^'"]*\/dialog\.js['"]/);
        expect(source).not.toMatch(/import\(\s*['"][^'"]*\/dialog\.js['"]/);
    });
});
