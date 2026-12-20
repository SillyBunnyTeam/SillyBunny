/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { createFakeAdapter } from '../../support/helpers/fake-manage-adapter.js';

let menuOptions;
const openActionMenu = jest.fn(options => { menuOptions = options; });
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu, openPopover: jest.fn(), closeActionMenu: jest.fn(),
}));
const confirmDestructiveAction = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ closePicker: jest.fn(), openPicker: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(),
    createSheetController: ({ sheet, backdrop, getInitialFocus, onClose }) => ({
        open: () => { sheet.hidden = false; backdrop.hidden = false; getInitialFocus()?.focus(); },
        close: () => { sheet.hidden = true; backdrop.hidden = true; onClose(); return true; },
    }),
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));

let adapters;
const loadManageAdapter = jest.fn(async id => adapters[id]);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-manage/adapters/index.js', () => ({ loadManageAdapter }));

const { openManageWindow } = await import('../../../public/scripts/sillybunny-manage/manage-window.js');

const settle = async () => { for (let index = 0; index < 30; index++) await Promise.resolve(); };
const host = () => document.querySelector('.sb-dialog-host[open]');
const rows = () => [...document.querySelectorAll('.sb-manage-row')];
const row = key => document.querySelector(`.sb-manage-row[data-sb-list-key="${key}"]`);

let pending;

async function openWindow(adapter, id = 'fake') {
    adapters = { [id]: adapter };
    pending = openManageWindow(id);
    await settle();
    return pending;
}

async function closeWindow() {
    host()?.querySelector('.sb-dialog__close')?.click();
    await settle();
}

beforeEach(() => {
    document.body.replaceChildren();
    window.matchMedia = () => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    globalThis.toastr = { error: jest.fn() };
    delete globalThis.SillyBunnyAssets;
    menuOptions = null;
    loadManageAdapter.mockClear();
    confirmDestructiveAction.mockReset();
    confirmDestructiveAction.mockImplementation(async () => true);
});

afterEach(async () => {
    await closeWindow();
    document.body.replaceChildren();
    delete globalThis.toastr;
});

describe('the Manage window', () => {
    test('is a Window titled with the collection, with the whole list in its body and a collapsed search', async () => {
        const adapter = createFakeAdapter();
        void openWindow(adapter);
        await settle();
        const frame = host();
        expect(frame.classList.contains('sb-dialog-host')).toBe(true);
        expect(frame.querySelector('.sb-dialog__title').textContent).toBe('Widgets');
        expect(rows().map(item => item.dataset.sbListKey)).toEqual(['alpha', 'beta', 'gamma']);
        expect(frame.querySelector('.sb-dialog__search-toggle')).not.toBeNull();
        expect(frame.querySelector('.sb-dialog__search').hidden).toBe(true);
    });

    test('the search narrows the rows', async () => {
        void openWindow(createFakeAdapter({ names: ['Alpha', 'Alpine', 'Beta'] }));
        await settle();
        host().querySelector('.sb-dialog__search-toggle').click();
        const search = host().querySelector('.sb-dialog__search-input');
        search.value = 'alp';
        search.dispatchEvent(new Event('input'));
        await new Promise(resolve => setTimeout(resolve, 350));
        expect(rows().map(item => item.dataset.sbListKey)).toEqual(['alpha', 'alpine']);
    });

    test('has no header menu where the collection has no whole-collection commands', async () => {
        void openWindow(createFakeAdapter());
        await settle();
        expect(host().querySelector('.sb-dialog__menu')).toBeNull();
    });

    test('has a header menu that holds the collection commands and no others', async () => {
        const commands = [
            { label: 'New', icon: 'fa-solid fa-plus', onSelect: jest.fn() },
            { label: 'Import', icon: 'fa-solid fa-file-import', onSelect: jest.fn() },
        ];
        void openWindow(createFakeAdapter({ commands }));
        await settle();
        host().querySelector('.sb-dialog__menu').click();
        expect(menuOptions.sections.flatMap(section => section.items).map(item => item.label)).toEqual(['New', 'Import']);
    });

    test('pressing a row opens the item and closes the window', async () => {
        const adapter = createFakeAdapter();
        void openWindow(adapter);
        await settle();
        row('beta').click();
        await settle();
        expect(adapter.calls.open).toEqual(['beta']);
        expect(host()).toBeNull();
        await expect(pending).resolves.toBeUndefined();
    });

    test('selecting puts Cancel, the count and Select All in the header of the window, and Cancel leaves the mode', async () => {
        void openWindow(createFakeAdapter());
        await settle();
        row('alpha').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const frame = host();
        expect(frame.querySelector('.sb-dialog__selection-title').textContent).toBe('1 selected');
        expect(frame.querySelector('.sb-dialog__selection-select-all')).not.toBeNull();
        expect(frame.querySelector('.sb-selection-action-bar [data-action-id="delete"]')).not.toBeNull();
        frame.querySelector('.sb-dialog__selection-cancel').click();
        expect(frame.querySelector('.sb-dialog__selection-title')).toBeNull();
    });

    test('deletes the selection after one alert and stays open with the rest', async () => {
        const adapter = createFakeAdapter();
        void openWindow(adapter);
        await settle();
        row('alpha').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        row('gamma').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        host().querySelector('[data-action-id="delete"]').click();
        await settle();
        expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete 2 widgets? This cannot be undone.', confirmLabel: 'Delete' });
        expect(rows().map(item => item.dataset.sbListKey)).toEqual(['beta']);
        expect(host()).not.toBeNull();
    });

    test('refuses to close while an action runs, and closes once it has ended', async () => {
        const adapter = createFakeAdapter();
        void openWindow(adapter);
        await settle();
        const release = adapter.hold();
        row('alpha').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        host().querySelector('[data-action-id="delete"]').click();
        await settle();
        host().querySelector('.sb-dialog__close')?.click();
        host().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle();
        expect(host()).not.toBeNull();
        release();
        await settle();
        await closeWindow();
        expect(host()).toBeNull();
    });

    test('keeps the selection while an action runs: Cancel, Escape and a click on a row change nothing, and the failed item stays selected', async () => {
        const adapter = createFakeAdapter({ failing: ['alpha'] });
        void openWindow(adapter);
        await settle();
        const release = adapter.hold();
        row('alpha').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        host().querySelector('[data-action-id="delete"]').click();
        await settle();
        const title = () => host().querySelector('.sb-dialog__selection-title')?.textContent;
        host().querySelector('.sb-selection-cancel')?.click();
        row('beta').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        row('gamma').click();
        const during = title();
        // Released before the assertions, because a window with a running action does not close for the next test.
        release();
        await settle();
        expect([during, title()]).toEqual(['1 selected', '1 selected']);
        expect(row('alpha').querySelector('.sb-selection-check').checked).toBe(true);
    });

    test('is one window at a time: a second call returns the open window and opens no other', async () => {
        const adapter = createFakeAdapter();
        void openWindow(adapter);
        await settle();
        const again = openManageWindow('fake');
        await settle();
        expect(document.querySelectorAll('.sb-dialog-host[open]')).toHaveLength(1);
        expect(loadManageAdapter).toHaveBeenCalledTimes(1);
        await closeWindow();
        await expect(again).resolves.toBeUndefined();
    });

    test('a second call brings the open window forward: its search button takes the focus', async () => {
        void openWindow(createFakeAdapter());
        await settle();
        row('beta').focus();
        void openManageWindow('fake');
        expect(document.activeElement).toBe(host().querySelector('.sb-dialog__search-toggle'));
    });

    test('opens nothing for an id that has no adapter', async () => {
        adapters = {};
        await openManageWindow('missing');
        expect(host()).toBeNull();
    });

    test('closing releases the list: the adapter loses its subscriber, and the next call opens a fresh window', async () => {
        const adapter = createFakeAdapter();
        void openWindow(adapter);
        await settle();
        expect(adapter.listenerCount).toBe(1);
        await closeWindow();
        expect(adapter.listenerCount).toBe(0);
        void openWindow(adapter);
        await settle();
        expect(host()).not.toBeNull();
    });

    test('waits for the stylesheets that the rows need before it shows', async () => {
        const loaded = [];
        globalThis.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(async (href, { id }) => { loaded.push(id); }) };
        void openWindow(createFakeAdapter());
        await settle();
        expect(loaded).toEqual(expect.arrayContaining(['deferred-editor-shell-css', 'deferred-entity-list-css', 'deferred-manage-css']));
        expect(host()).not.toBeNull();
    });

    test('a list that cannot be read tells the user once and closes the window', async () => {
        const adapter = createFakeAdapter();
        adapter.list = async () => { throw new Error('offline'); };
        void openWindow(adapter);
        await settle();
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
        expect(host()).toBeNull();
    });
});
