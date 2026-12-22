/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

let menuOptions;
let pickerOptions;
const openActionMenu = jest.fn(options => menuOptions = options);
let popoverOptions;
const openPopover = jest.fn(options => { popoverOptions = options; return { close: jest.fn(), get isOpen() { return true; } }; });
const closeActionMenu = jest.fn();
const openPicker = jest.fn(options => pickerOptions = options);
const closePicker = jest.fn();

await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu, openPopover,
    closeActionMenu,
}));
const confirmDestructiveAction = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ closePicker, openPicker }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(),
    createSheetController: ({ sheet, backdrop, getInitialFocus, onClose }) => ({
        open: () => {
            sheet.hidden = false;
            backdrop.hidden = false;
            getInitialFocus()?.focus();
        },
        close: () => {
            sheet.hidden = true;
            backdrop.hidden = true;
            onClose();
            return true;
        },
    }),
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));

// The default adapters read the library through script.js and the personas through power-user.js.
const libraryCharacters = [{ name: 'Alice', avatar: 'alice.png' }, { name: 'Nobody', avatar: 'none' }];
let listState;
await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: libraryCharacters,
    name1: 'Alex',
    getCharacterRowData: character => ({ name: character.name, auxFieldValue: 'v2', creatorNotes: '{{char}} meets {{user}}' }),
    getGroupRowData: group => listState.resolveGroupRowData(group, libraryCharacters),
    default_avatar: '/img/ai4.png',
    getMobileThumbnailUrl: (type, file) => `/small/${type}/${file}`,
    getThumbnailUrlForViewport: (type, file) => `/viewport/${type}/${file}`,
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({ groups: [{ id: 'crew', name: 'Crew', members: ['alice.png', 'none'] }] }));
// Only the imports of the group projection are mocked: a member index that a mock builds finds members in any list.
await jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: () => null, setItem: () => {} } }));
await jest.unstable_mockModule('../../../public/scripts/filters.js', () => ({ FILTER_TYPES: {} }));
listState = await import('../../../public/scripts/sillybunny-character-list-state.js');
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: {
    personas: { 'a.png': 'Ikari', 'b.png': 'Ikari', 'c.png': 'Ikari', 'd.png': 'Ikari' },
    persona_descriptions: {
        'a.png': { description: 'Navigator\r\nOther details' },
        'b.png': { title: 'Pilot', description: 'Not the title' },
        'c.png': { description: 'Captain' },
    },
} }));

const folders = await import('../../../public/scripts/sillybunny-folders.js');
const settle = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
const { createFolderManager, loadDefaultAdapter } = await import('../../../public/scripts/sillybunny-folder-manager.js');

let settings;
let manager;
let save;
let id;
const adapter = {
    getItems: () => [{ id: 'g1', name: 'Group One' }, { id: 'g2', name: 'Group Two' }],
    getKey: item => item.id,
    getName: item => item.name,
};

beforeEach(() => {
    document.body.replaceChildren();
    window.matchMedia = () => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    save = jest.fn();
    id = 0;
    settings = { sb_folders: folders.normalizeFoldersData(null) };
    folders.configureFolderStore({ powerUser: settings, saveSettingsDebounced: save, idFactory: () => `folder-${++id}` });
    menuOptions = null;
    popoverOptions = null;
    pickerOptions = null;
});

afterEach(() => {
    manager?.close();
    manager = null;
    document.body.replaceChildren();
});

const personaAdapter = {
    getItems: () => ['a.png', 'b.png'],
    getKey: avatarId => avatarId,
    getName: avatarId => ({ 'a.png': 'Alice', 'b.png': 'Bob' })[avatarId],
};

function mount(scope = 'groups', source = adapter) {
    manager = createFolderManager(scope, source);
    manager.show();
    return manager;
}

describe('Folder Manager', () => {
    test('creates folders from the header plus and reports empty names inline', () => {
        mount();
        manager.root.querySelector('.sb-folder-manager__add').click();
        const input = popoverOptions.content.querySelector('input');
        expect(input.placeholder).toBe('');
        expect(popoverOptions.titleInput).toBe(input);
        expect(popoverOptions.titleLabel.textContent).toBe('New Folder');
        input.value = '  Scenes  ';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
        expect(folders.getFolders('groups')).toEqual([]);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
        expect(folders.getFolders('groups')).toEqual([]);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(folders.getFolders('groups').map(folder => folder.name)).toEqual(['Scenes']);
        input.value = ' ';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(popoverOptions.content.querySelector('.sb-folder-manager__error').textContent).toBe('Enter a folder name.');
    });

    test('renames inline and exposes colour, expansion, ordering and delete actions', async () => {
        const first = folders.createFolder('groups', 'First');
        folders.createFolder('groups', 'Second');
        mount();
        const input = manager.root.querySelector(`[data-folder-id="${first.id}"] input`);
        input.value = 'Renamed';
        input.dispatchEvent(new Event('blur'));
        expect(folders.getFolders('groups')[0].name).toBe('Renamed');
        manager.root.querySelector(`[data-folder-id="${first.id}"] .sb-folder-manager__row-menu`).click();
        const items = menuOptions.sections.flatMap(section => section.items);
        expect(items.map(item => item.label)).toEqual(['Select', 'Rename', 'Colour', 'Expanded by Default', 'Move Down', 'Delete']);
        expect(items.filter(item => item.data?.sbReorder).map(item => item.data.sbReorder)).toEqual(['down']);
        items.find(item => item.label === 'Expanded by Default').onSelect();
        items.find(item => item.label === 'Move Down').onSelect();
        expect(folders.getFolders('groups').map(folder => folder.name)).toEqual(['Second', 'Renamed']);
        expect(document.querySelector('.sb-reorder-status').textContent).toBe('Moved Renamed to position 2 of 2');
        expect(folders.getFolders('groups')[1].expanded).toBe(false);
        items.find(item => item.label === 'Colour').onSelect();
        expect(manager.root.querySelector('toolcool-color-picker')).not.toBeNull();
        expect(save).toHaveBeenCalled();
    });

    test('delete confirmation is a destructive alert with Cancel focused; Delete leaves members unfiled', async () => {
        const folder = folders.createFolder('groups', 'Delete me');
        folders.setFolder('groups', ['g1'], folder.id);
        mount();
        const openDelete = () => {
            manager.root.querySelector(`[data-folder-id="${folder.id}"] .sb-folder-manager__row-menu`).click();
            menuOptions.sections.flatMap(section => section.items).find(item => item.label === 'Delete').onSelect();
            return document.querySelector('.sb-dialog-host[role="alertdialog"]');
        };
        let alert = openDelete();
        expect(alert.querySelector('.sb-dialog__heading').textContent).toBe('Delete Folder?');
        expect(document.activeElement).toBe(alert.querySelector('[data-response="cancel"]'));
        alert.querySelector('[data-response="cancel"]').click();
        await settle();
        expect(folders.getFolders('groups')).toHaveLength(1);
        alert = openDelete();
        const remove = alert.querySelector('[data-response="delete"]');
        expect(remove.classList.contains('is-destructive')).toBe(true);
        remove.click();
        await settle();
        expect(folders.getFolders('groups')).toEqual([]);
        expect(folders.getFolderId('groups', 'g1')).toBeNull();
        expect(manager.host.open).toBe(true);
    });

    test('deleting the folder whose members page is open pops the page', async () => {
        const folder = folders.createFolder('groups', 'Open');
        mount();
        manager.root.querySelector(`[data-folder-id="${folder.id}"]`).click();
        expect(manager.root.querySelector('.sb-dialog__back')).not.toBeNull();
        folders.deleteFolder('groups', folder.id);
        await settle();
        expect(manager.root.querySelector('.sb-dialog__back')).toBeNull();
        expect(manager.root.textContent).toContain('No Folders');
    });

    test('opens member page, removes members and adds searchable items', () => {
        const folder = folders.createFolder('groups', 'Members');
        folders.setFolder('groups', ['g1'], folder.id);
        mount();
        manager.root.querySelector(`[data-folder-id="${folder.id}"]`).click();
        expect(manager.root.querySelector('.sb-dialog__back')).not.toBeNull();
        expect(manager.root.querySelector('.sb-dialog__page:not([hidden]) .sb-dialog__title').textContent).toBe('Members');
        expect(manager.root.querySelectorAll('.sb-folder-manager__member-row')).toHaveLength(1);
        manager.root.querySelector('.sb-folder-manager__remove').click();
        expect(folders.getFolderMembers('groups', folder.id)).toEqual([]);
        manager.root.querySelector('.sb-folder-manager__add-member').click();
        expect(pickerOptions.items).toHaveLength(2);
        expect(pickerOptions.bounds).toBe(manager.root);
        expect(pickerOptions.renderAsPopover).toBeUndefined();
        pickerOptions.onSelect('g2');
        expect(folders.getFolderMembers('groups', folder.id)).toEqual(['g2']);
        expect(manager.root.querySelectorAll('.sb-folder-manager__member-row')).toHaveLength(1);
        manager.root.querySelector('.sb-dialog__back').click();
        expect(manager.root.querySelector('.sb-dialog__back')).toBeNull();
        expect(manager.root.querySelector(`[data-folder-id="${folder.id}"] .sb-folder-manager__count`)).not.toBeNull();
    });

    test('opens as a Window-tier frame with Close and closes through it', async () => {
        mount();
        expect(manager.host.classList.contains('sb-dialog-host')).toBe(true);
        expect(manager.root.classList.contains('sb-dialog--window')).toBe(true);
        expect(manager.root.querySelector('.sb-dialog__title').textContent).toBe('Folders');
        expect(document.activeElement).toBe(manager.root.querySelector('.sb-dialog__search-toggle'));
        manager.root.querySelector('.sb-dialog__close').click();
        await manager.closed;
        expect(manager.host.isConnected).toBe(false);
        manager = null;
    });

    test('uses scope-specific empty state copy', () => {
        mount('characters');
        expect(manager.root.textContent).toContain('No Folders');
        expect(manager.root.textContent).toContain('Create a folder to sort characters in the list.');
    });

    test('the empty page offers New Folder and opens the create popover', () => {
        mount();
        const action = manager.root.querySelector('.sb-status-page__action');
        expect(action.textContent).toBe('New Folder');
        action.click();
        expect(popoverOptions.title).toBe('New Folder');
        expect(popoverOptions.trigger).toBe(manager.root.querySelector('.sb-folder-manager__add'));
    });

    test('a search without a match offers no action', () => {
        jest.useFakeTimers();
        folders.createFolder('groups', 'Alpha');
        mount();
        manager.root.querySelector('.sb-dialog__search-toggle').click();
        const search = manager.root.querySelector('.sb-dialog__search-input');
        search.value = 'zzz';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        expect(manager.root.querySelector('.sb-status-page__title').textContent).toBe('No Results Found');
        expect(manager.root.querySelector('.sb-status-page__action')).toBeNull();
        jest.useRealTimers();
    });

    test('the members page offers Add when the folder is empty and rows use the shared row button', () => {
        const folder = folders.createFolder('groups', 'Empty');
        mount();
        expect(manager.root.querySelector('.sb-folder-manager__list').classList.contains('ds-pref-group')).toBe(false);
        expect(manager.root.querySelector('.sb-folder-manager__row-menu').classList.contains('ds-entity-row__button')).toBe(true);
        expect(manager.root.querySelector('.sb-folder-manager__folder-row .menu_button')).toBeNull();
        manager.root.querySelector(`[data-folder-id="${folder.id}"]`).click();
        const action = manager.root.querySelector('.sb-dialog__page:not([hidden]) .sb-status-page__action');
        expect(action.textContent).toBe('Add');
        action.click();
        expect(pickerOptions.items).toHaveLength(2);
    });
});

describe('Folder Manager persona scope', () => {
    test('distinguishes same-named members and keeps the folder marker beside the picker subtitle', async () => {
        const folder = folders.createFolder('personas', 'Crew');
        folders.setFolder('personas', ['a.png', 'b.png', 'd.png'], folder.id);
        mount('personas', await loadDefaultAdapter('personas'));
        manager.root.querySelector('.sb-folder-manager__folder-row').click();
        const rows = [...manager.root.querySelectorAll('.sb-folder-manager__member-row')];
        expect(rows.map(row => row.querySelector('.ds-entity-row__title').textContent)).toEqual(['Ikari', 'Ikari', 'Ikari']);
        expect(rows.map(row => row.querySelector('.ds-entity-row__subtitle')?.textContent)).toEqual(['Navigator', 'Pilot', undefined]);
        expect(rows.map(row => row.getAttribute('aria-description'))).toEqual(['Navigator', 'Pilot', null]);
        manager.root.querySelector('.sb-folder-manager__add-member').click();
        expect(pickerOptions.items.map(item => [item.value, item.subtitle])).toEqual([
            ['a.png', 'In this folder · Navigator'], ['b.png', 'In this folder · Pilot'], ['c.png', 'Captain'], ['d.png', 'In this folder'],
        ]);
        pickerOptions.onSelect('c.png');
        expect(manager.root.querySelector('.sb-folder-manager__members').textContent).toContain('Captain');
    });

    test.each([['characters', 'v2 · Alice meets Alex'], ['groups', 'Alice, Nobody']])('the %s adapter uses the library row projection', async (scope, expected) => {
        const source = await loadDefaultAdapter(scope);
        expect(source.getSubtitle(source.getItems()[0])).toBe(expected);
    });

    test('a group in a folder and in the Add picker shows the names of its characters', async () => {
        const folder = folders.createFolder('groups', 'Crews');
        folders.setFolder('groups', ['crew'], folder.id);
        mount('groups', await loadDefaultAdapter('groups'));
        manager.root.querySelector('.sb-folder-manager__folder-row').click();
        const row = manager.root.querySelector('.sb-folder-manager__member-row');
        expect(row.querySelector('.ds-entity-row__subtitle')?.textContent).toBe('Alice, Nobody');
        expect(row.getAttribute('aria-description')).toBe('Alice, Nobody');
        manager.root.querySelector('.sb-folder-manager__add-member').click();
        expect(pickerOptions.items.map(item => [item.value, item.subtitle])).toEqual([['crew', 'In this folder · Alice, Nobody']]);
    });

    test('lists personas under their folder, adds and removes members, and counts personas', () => {
        const folder = folders.createFolder('personas', 'Casts');
        folders.setFolder('personas', ['a.png'], folder.id);
        mount('personas', personaAdapter);
        expect(manager.root.querySelector(`[data-folder-id="${folder.id}"] .sb-folder-manager__count`).textContent).toBe('1 persona');
        manager.root.querySelector(`[data-folder-id="${folder.id}"]`).click();
        expect(manager.root.querySelectorAll('.sb-folder-manager__member-row')).toHaveLength(1);
        expect(manager.root.querySelector('.sb-folder-manager__member-row').textContent).toContain('Alice');
        manager.root.querySelector('.sb-folder-manager__add-member').click();
        expect(pickerOptions.items.map(item => item.label)).toEqual(['Alice', 'Bob']);
        pickerOptions.onSelect('b.png');
        expect(folders.getFolderMembers('personas', folder.id)).toEqual(['a.png', 'b.png']);
        manager.root.querySelector('.sb-folder-manager__remove').click();
        expect(folders.getFolderMembers('personas', folder.id)).toEqual(['b.png']);
        expect(folders.getFolders('groups')).toEqual([]);
    });

    test('words its empty folder page and its delete alert for personas', async () => {
        const folder = folders.createFolder('personas', 'Casts');
        mount('personas', personaAdapter);
        manager.root.querySelector(`[data-folder-id="${folder.id}"] .sb-folder-manager__row-menu`).click();
        menuOptions.sections.flatMap(section => section.items).find(item => item.label === 'Delete').onSelect();
        const body = document.querySelector('.sb-dialog-host[role="alertdialog"] .sb-dialog__message');
        expect(body.textContent).toBe('The personas in this folder stay in your list. They are no longer in a folder.');
        expect(body.querySelector('[data-sb-copy-placeholder]')).toBeNull();
        document.querySelector('.sb-dialog-host[role="alertdialog"] [data-response="cancel"]').click();
        await settle();
        manager.root.querySelector(`[data-folder-id="${folder.id}"]`).click();
        const description = manager.root.querySelector('.sb-status-page__description');
        expect(description.textContent).toBe('Add personas to this folder to list them under it.');
        expect(description.hasAttribute('data-sb-copy-placeholder')).toBe(false);
    });

    test.each([
        ['personas', personaAdapter, ['a.png', 'gone.png', 'also-gone.png'], '1 persona'],
        ['groups', adapter, ['g1', 'gone'], '1 group'],
    ])('the %s folder count leaves out members that no longer exist', (scope, source, keys, label) => {
        const folder = folders.createFolder(scope, 'Casts');
        folders.setFolder(scope, keys, folder.id);
        mount(scope, source);
        expect(manager.root.querySelector(`[data-folder-id="${folder.id}"] .sb-folder-manager__count`).textContent).toBe(label);
    });
});

describe('Folder Manager backgrounds scope', () => {
    const files = ['a.png', 'b.png'];
    const backgroundAdapter = (extra = {}) => ({
        getItems: () => files,
        getKey: file => file,
        getName: file => file.replace(/\.png$/, ''),
        ...extra,
    });

    beforeEach(() => {
        folders.attachBackgroundBridge({ move: jest.fn(), unassign: jest.fn(), rename: jest.fn(), remove: jest.fn() });
        folders.hydrateBackgroundIndex({ folders: [{ id: 'u1', name: 'One' }, { id: 'u2', name: 'Two' }], imageFolderMap: { 'a.png': ['u1', 'u2'], 'gone.png': ['u1'] } });
    });

    test('counts the backgrounds that exist, and Remove takes a member out of that folder only', () => {
        mount('backgrounds', backgroundAdapter());
        expect(manager.root.querySelector('[data-folder-id="u1"] .sb-folder-manager__count').textContent).toBe('1 background');
        manager.root.querySelector('[data-folder-id="u1"]').click();
        expect(manager.root.querySelectorAll('.sb-folder-manager__member-row')).toHaveLength(1);
        manager.root.querySelector('.sb-folder-manager__remove').click();
        expect(folders.getFolderMembers('backgrounds', 'u1')).toEqual(['gone.png']);
        expect(folders.getFolderMembers('backgrounds', 'u2')).toEqual(['a.png']);
    });

    test('a folder made in the manager takes the id that the adapter got from the server before anything refers to it', async () => {
        let issue;
        const createFolder = jest.fn(() => new Promise(resolve => { issue = resolve; }));
        mount('backgrounds', backgroundAdapter({ createFolder }));
        manager.root.querySelector('.sb-folder-manager__add').click();
        const input = popoverOptions.content.querySelector('input');
        input.value = 'Fresh';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(createFolder).toHaveBeenCalledWith('Fresh');
        expect(folders.getFolders('backgrounds').map(folder => folder.id)).toEqual(['u1', 'u2']);
        issue({ id: 'server-9', name: 'Fresh', thumbnailFile: '' });
        await settle();
        expect(folders.getFolders('backgrounds').map(folder => folder.id)).toEqual(['u1', 'u2', 'server-9']);
        expect(manager.root.querySelector('[data-folder-id="server-9"]')).not.toBeNull();
    });

    test('a refused create leaves no folder and says why', async () => {
        mount('backgrounds', backgroundAdapter({ createFolder: jest.fn(async () => { throw new Error('refused'); }) }));
        manager.root.querySelector('.sb-folder-manager__add').click();
        const input = popoverOptions.content.querySelector('input');
        input.value = 'Fresh';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle();
        expect(folders.getFolders('backgrounds').map(folder => folder.id)).toEqual(['u1', 'u2']);
        expect(popoverOptions.content.querySelector('.sb-folder-manager__error').textContent).toBe('refused');
    });

    test('deleting a folder leaves its backgrounds unfiled, and the alert says they stay in the gallery', async () => {
        mount('backgrounds', backgroundAdapter());
        manager.root.querySelector('[data-folder-id="u2"] .sb-folder-manager__row-menu').click();
        menuOptions.sections.flatMap(section => section.items).find(item => item.label === 'Delete').onSelect();
        const body = document.querySelector('.sb-dialog-host[role="alertdialog"] .sb-dialog__message');
        expect(body.textContent).toBe('The backgrounds in this folder stay in your gallery. They are no longer in a folder.');
        expect(body.querySelector('[data-sb-copy-placeholder]')).toBeNull();
        document.querySelector('.sb-dialog-host[role="alertdialog"] [data-response="delete"]').click();
        await settle();
        expect(folders.getFolders('backgrounds').map(folder => folder.id)).toEqual(['u1']);
        expect(folders.getFolderMembers('backgrounds', 'u1')).toEqual(['a.png', 'gone.png']);
    });
});

describe('Folder Manager selection mode', () => {
    const checks = () => [...manager.root.querySelectorAll('.sb-folder-manager__folder-row > .sb-selection-check')];
    const deleteButton = () => manager.root.querySelector('.sb-folder-manager__selection-bar [data-action-id="delete"]');

    function enter() {
        manager.root.querySelector('.sb-dialog__menu').click();
        menuOptions.sections.flatMap(section => section.items).find(item => item.label === 'Select').onSelect();
    }

    test('the header menu carries Select, and selecting takes the rows\' name fields and buttons out of use', () => {
        folders.createFolder('groups', 'First');
        mount();
        manager.root.querySelector('.sb-dialog__menu').click();
        expect(menuOptions.title).toBe('Folders');
        expect(menuOptions.sections.flatMap(section => section.items).map(item => item.label)).toEqual(['Select']);
        enter();
        expect(manager.root.dataset.selectionMode).toBe('true');
        expect(manager.root.querySelector('.sb-folder-manager__name').inert).toBe(true);
        expect([...manager.root.querySelectorAll('.sb-folder-manager__folder-row .ds-entity-row__suffix')].every(node => node.inert)).toBe(true);
        expect([...manager.root.querySelectorAll('.sb-folder-manager__selection-bar [data-action-id]')].map(node => node.dataset.actionId)).toEqual(['delete']);
    });

    test('Select is disabled while there is no folder', () => {
        mount();
        manager.root.querySelector('.sb-dialog__menu').click();
        expect(menuOptions.sections[0].items[0].disabled).toBe(true);
    });

    test('Delete confirms once with the count, deletes each folder and leaves its members unfiled', async () => {
        const first = folders.createFolder('groups', 'First');
        folders.createFolder('groups', 'Second');
        const third = folders.createFolder('groups', 'Third');
        folders.setFolder('groups', ['g1'], first.id);
        mount();
        enter();
        checks()[0].click();
        checks()[1].click();
        deleteButton().click();
        await settle();
        expect(confirmDestructiveAction).toHaveBeenCalledTimes(1);
        expect(confirmDestructiveAction.mock.calls[0][0]).toEqual({ confirmLabel: 'Delete', text: 'Delete 2 folders? The groups in this folder stay in your library. They are no longer in a folder.' });
        expect(folders.getFolders('groups').map(folder => folder.id)).toEqual([third.id]);
        expect(folders.getFolderId('groups', 'g1')).toBeNull();
        expect(manager.root.dataset.selectionMode).toBe('false');
    });

    test('a Shift range under a search takes no folder that the search hides', async () => {
        jest.useFakeTimers();
        const [first, hidden, last] = ['Forest', 'Castle', 'Forest Path'].map(name => folders.createFolder('groups', name));
        mount();
        manager.root.querySelector('.sb-dialog__search-toggle').click();
        const search = manager.root.querySelector('.sb-dialog__search-input');
        search.value = 'forest';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        const rowOf = folder => manager.root.querySelector(`[data-folder-id="${folder.id}"]`);
        const press = (folder, init) => rowOf(folder).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
        expect([first, hidden, last].map(folder => rowOf(folder).hidden)).toEqual([false, true, false]);

        press(first, { ctrlKey: true });
        press(last, { shiftKey: true });
        expect(manager.root.querySelector('.sb-dialog__selection-title').textContent).toBe('2 selected');
        deleteButton().click();
        await settle();

        expect(folders.getFolders('groups').map(folder => folder.id)).toEqual([hidden.id]);
        jest.useRealTimers();
    });

    test('Delete asks about this folder when one is selected, with the body of the scope under the question', async () => {
        folders.createFolder('groups', 'First');
        mount();
        enter();
        confirmDestructiveAction.mockClear();
        checks()[0].click();
        deleteButton().click();
        await settle();
        expect(confirmDestructiveAction.mock.calls[0][0].text).toBe('Delete this folder? The groups in this folder stay in your library. They are no longer in a folder.');
    });

    test('declining the confirmation keeps every folder and the selection', async () => {
        folders.createFolder('groups', 'First');
        mount();
        enter();
        confirmDestructiveAction.mockResolvedValueOnce(false);
        checks()[0].click();
        deleteButton().click();
        await settle();
        expect(folders.getFolders('groups')).toHaveLength(1);
        expect(manager.root.dataset.selectionMode).toBe('true');
    });
});

describe('Folder Manager default adapters: the member pictures', () => {
    /** The order in which a detached image gets its loading attributes and its address. */
    function recordImageAssignments() {
        const order = [];
        const create = document.createElement.bind(document);
        jest.spyOn(document, 'createElement').mockImplementation(tag => {
            const element = create(tag);
            if (tag === 'img') {
                for (const name of ['loading', 'decoding', 'src']) {
                    let value;
                    Object.defineProperty(element, name, { configurable: true, get: () => value, set: next => { order.push(name); value = next; } });
                }
            }
            return element;
        });
        return order;
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test.each([
        ['a character', 'characters', libraryCharacters[0], '/small/avatar/alice.png'],
        ['a persona', 'personas', 'a.png', '/small/persona/a.png'],
        ['a character without a picture', 'characters', libraryCharacters[1], '/img/ai4.png'],
    ])('the picture of %s is lazy before it has an address, and is the small thumbnail', async (_name, scope, item, expected) => {
        const adapter = await loadDefaultAdapter(scope);
        const order = recordImageAssignments();

        const image = adapter.getAvatar(item);

        expect(order).toEqual(['loading', 'decoding', 'src']);
        expect(image.loading).toBe('lazy');
        expect(image.decoding).toBe('async');
        expect(image.src).toBe(expected);
        expect(image.alt).toBe('');
    });

    test('a member row of a folder shows the lazy picture, so a long folder asks for the pictures that are on the screen', async () => {
        const folder = folders.createFolder('characters', 'Favourites');
        folders.setFolder('characters', ['alice.png'], folder.id);
        mount('characters', await loadDefaultAdapter('characters'));

        manager.root.querySelector(`[data-folder-id="${folder.id}"]`).click();

        const image = manager.root.querySelector('.sb-folder-manager__member-row img');
        expect(image.loading).toBe('lazy');
        expect(image.getAttribute('src')).toBe('/small/avatar/alice.png');
    });
});
