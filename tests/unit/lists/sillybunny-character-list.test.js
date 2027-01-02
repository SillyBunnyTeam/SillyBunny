/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { stylesheetHref } from '../../support/util/stylesheet-keys.js';

let renderer;
let stateRenderer;
let model;
let mounted;
let menu;
let resize;
let navigationGeneration;
let translationPrefix = '';
const navigationDestinations = new Map();
const pages = { characters: 1, groups: 1 };
const sizes = { characters: 10, groups: 10 };
const power_user = { charListGrid: false, show_tag_filters: true, bogus_folders: false };
const pageLoaded = jest.fn();
const printCharacters = jest.fn(async () => renderer?.render(model));
const toggleCharacterFavoriteById = jest.fn();
const toggleGroupFavoriteById = jest.fn();
const deleteCharacterById = jest.fn();
const duplicateCharacter = jest.fn();
const deleteGroupById = jest.fn();
const navigate = jest.fn();
const selectCharacterById = jest.fn();
const openGroupById = jest.fn();
const setActiveCharacter = jest.fn();
const setActiveGroup = jest.fn();
const saveSettingsDebounced = jest.fn();
const play = jest.fn();
const destroyTagMenu = jest.fn();
const attachTagFilterMenu = jest.fn(() => ({ refresh: jest.fn(), destroy: destroyTagMenu }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/tag-filter-menu.js', () => ({ attachTagFilterMenu }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ closePicker: jest.fn(), isPickerOpen: () => false }));
const runBulkAction = jest.fn();
const characterGroupOverlay = {
    legacyRowSelectionEnabled: true,
    setLegacyRowSelectionEnabled: jest.fn(enabled => { characterGroupOverlay.legacyRowSelectionEnabled = enabled; }),
    notifySharedSelectionState: jest.fn(async () => {}),
    runBulkAction,
};
const characterLibrary = Array.from({ length: 40 }, (_, id) => ({ name: `Name ${id}`, avatar: `${id}.png` }));
const groupLibrary = ['g', 'group-id', '0123'].map(id => ({ id, name: id }));
const setFilterData = jest.fn();
const setListPage = jest.fn((view, page) => { pages[view] = page; return stateRenderer?.(); });
const setListPageSize = jest.fn((view, size) => { sizes[view] = size; return stateRenderer?.(); });
const sorts = { characters: { field: 'name', order: 'asc' }, groups: { field: 'name', order: 'desc' } };
const setListSort = jest.fn();
const template = html => { const element = document.createElement('div'); element.innerHTML = html; return element; };
const originalDollar = Object.getOwnPropertyDescriptor(globalThis, '$');
const folderSave = jest.fn();
let generatedFolderId = 0;

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => translationPrefix + strings.reduce((out, string, index) => out + string + (values[index] ?? ''), ''),
}));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu: jest.fn(options => { menu = menu?.trigger === options.trigger ? null : options; }),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/object-navigation.js', () => ({ objectNavigation: {
    navigate, register: (kind, destination) => navigationDestinations.set(kind, destination), setNotify: jest.fn(), bindTopLevelClear: jest.fn(),
} }));
await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({
    world_names: [], openWorldInfoEditor: jest.fn(), getWorldInfoEditorState: jest.fn(),
    captureWorldInfoEditorListState: jest.fn(), restoreWorldInfoEditorListState: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateListChange: jest.fn((_rows, update) => update()),
    play, stopMotion: jest.fn(), animateOut: jest.fn((_node, _frames, done) => done()), MOTION_SLOW: 0,
    MOTION_FAST: 200, MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
    prefersReducedMotion: () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('reduced-motion'),
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    setCharacterListRenderer: value => { renderer = value; }, printCharacters,
    getCharacterRowData: (item, id) => ({ ...item, id, chid: id, avatarUrl: item.avatarUrl ?? `/thumb/${item.avatar}` }),
    getGroupRowData: group => ({ ...group, memberCountText: '2 characters', memberNamesText: 'One, Two' }),
    entitiesFilter: { setFilterData, clearFuzzySearchCaches: jest.fn() },
    getBackBlock: () => template('<span class="ch_name">Go back</span>'),
    getHiddenBlock: async count => template(`<p>${count} hidden</p>`),
    getEmptyBlock: async () => template('<div><h1>No characters found</h1><p>There are no items to display.</p></div>'),
    toggleCharacterFavoriteById, duplicateCharacter, deleteCharacterById,
    characterGroupOverlay, characters: characterLibrary, selectCharacterById,
    setActiveCharacter, setActiveGroup, saveSettingsDebounced,
    this_chid: 0,
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    toggleGroupFavoriteById, deleteGroupById, groups: groupLibrary, openGroupById,
    getGroupAvatarElement: () => template('<img src="/group.png">'),
    groupEditorTargetExists: jest.fn(), canPeekGroupMember: jest.fn(), canRestoreGroupMemberPeek: jest.fn(), openGroupMemberDefinition: jest.fn(),
    openGroupEditor: jest.fn(), captureGroupEditorListState: jest.fn(), restoreGroupEditorListState: jest.fn(), selected_group: null,
}));
await jest.unstable_mockModule('../../../public/scripts/tags.js', () => ({
    getTagBlock: item => template(`<span class="ch_name">${item.name}</span><span class="bogus_folder_counter">3 characters</span>`),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list-state.js', () => ({
    buildGroupMemberIndex: jest.fn(),
    resolveGroupRowData: jest.fn(),
    getCharacterListView: () => model.view,
    registerCharacterListStateRenderer: value => { stateRenderer = value; },
    getListPage: view => pages[view], setListPage,
    getListPageSize: view => sizes[view], setListPageSize,
    getListSort: view => sorts[view], setListSort,
    getListSortOptions: () => [{ field: 'name', order: 'asc', label: 'Name (A-Z)' }, { field: 'name', order: 'desc', label: 'Name (Z-A)' }],
}));

const { mountCharacterList, getMountedCharacterList, prepareCharacterListRestore } = await import('../../../public/scripts/sillybunny-character-list.js');
const folderStore = await import('../../../public/scripts/sillybunny-folders.js');
const createFolderState = () => folderStore.normalizeFoldersData(null, () => `folder-${++generatedFolderId}`);
const { eventSource, event_types } = await import('../../../public/scripts/events.js');
await import('../../../public/scripts/sillybunny-characters-navigation.js');
const characters = count => Array.from({ length: count }, (_, id) => ({ type: 'character', id, item: { name: `Name ${id}`, avatar: `${id}.png` } }));
const settle = async () => { for (let index = 0; index < 40; index++) await Promise.resolve(); };
const rows = () => [...document.querySelectorAll('#rm_print_characters_block > .ds-entity-row')];
const button = id => document.querySelector(`[data-action-id="${id}"]`);
const action = label => menu.sections.flatMap(section => section.items).find(item => item.label === label);
async function mount() {
    mounted = await mountCharacterList(undefined, { getNavigationGeneration: () => navigationGeneration });
    jest.spyOn(mounted.section, 'getClientRects').mockReturnValue([{}]);
    resize();
    return mounted;
}

beforeEach(() => {
    jest.clearAllMocks();
    play.mockReset().mockImplementation((_row, _frames, options) => { options.onEnd?.(); });
    selectCharacterById.mockReset().mockImplementation(async (id, { onAccepted } = {}) => {
        onAccepted?.();
        model.entities.forEach(entity => { entity.item.active = entity.type === 'character' && Number(entity.id) === id; });
        await eventSource.emit(event_types.CHAT_CHANGED);
        return true;
    });
    openGroupById.mockReset().mockImplementation(async (id, { onAccepted } = {}) => {
        onAccepted?.();
        model.entities.forEach(entity => { entity.item.active = entity.type === 'group' && entity.item.id === id; });
        await eventSource.emit(event_types.CHAT_CHANGED);
        return true;
    });
    runBulkAction.mockReset().mockResolvedValue(undefined);
    characterLibrary.splice(0, characterLibrary.length, ...Array.from({ length: 40 }, (_, id) => ({ name: `Name ${id}`, avatar: `${id}.png` })));
    renderer = null;
    stateRenderer = null;
    mounted = null;
    menu = null;
    navigationGeneration = 0;
    translationPrefix = '';
    pages.characters = pages.groups = 1;
    sizes.characters = sizes.groups = 10;
    Object.assign(power_user, { charListGrid: false, show_tag_filters: true, bogus_folders: false });
    generatedFolderId = 0;
    folderSave.mockReset();
    power_user.sb_folders = createFolderState();
    folderStore.configureFolderStore({ powerUser: power_user, saveSettingsDebounced: folderSave, idFactory: () => `folder-${++generatedFolderId}` });
    model = { view: 'characters', entities: characters(3), sourceCount: 3, hasAnyFilter: false, folderOpen: false, fullRefresh: false, pageLoaded };
    document.body.innerHTML = `<div id="rm_characters_block"><div id="charListFixedTop"><div id="rm_button_bar"><div id="rm_buttons_container"></div></div>
        <form id="form_character_search_form"><input id="character_search_bar"></form>
        <div class="rm_tag_controls"><div class="rm_tag_filter"><button class="filterByFavorites"></button><button class="filterByFolder"></button><button class="clearAllFilters"></button><button class="manageTags"></button><button class="showTagList"></button></div><div class="rm_tag_bogus_drilldown"></div></div></div>
        <div id="rm_print_characters_pagination"><button id="charListGridToggle"></button><button id="bulkEditButton"></button><span id="bulkSelectedCount"></span><button id="bulkSelectAllButton"></button><button id="bulkDeleteButton"></button></div>
        <div id="rm_print_characters_block"></div></div><button id="rm_button_create"></button><button id="rm_button_group_chats"></button>`;
    document.getElementById('charListGridToggle').onclick = () => { power_user.charListGrid = !power_user.charListGrid; document.body.classList.toggle('charListGrid', power_user.charListGrid); };
    globalThis.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(async () => {}) };
    globalThis.SillyBunnyShell = {
        openTab: jest.fn(async () => {
            navigationGeneration++;
            await Promise.resolve();
            await mounted.revealActiveEntity();
        }),
        closeCharacters: jest.fn(() => navigationGeneration++),
    };
    globalThis.ResizeObserver = class {
        constructor(callback) { this.callback = callback; }
        observe(element) { if (element.matches('.sb-character-list__header')) resize = this.callback; }
        disconnect() {}
        unobserve() {}
    };
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { callback(); return 1; });
});

afterEach(() => {
    (mounted ?? getMountedCharacterList())?.destroy();
    jest.restoreAllMocks();
    document.body.replaceChildren();
    document.body.className = '';
    delete globalThis.SillyBunnyAssets;
    delete globalThis.SillyBunnyShell;
    delete globalThis.SillyBunnyCharacterListController;
    delete globalThis.SillyBunnyFolderManager;
    delete globalThis.toastr;
    if (originalDollar) Object.defineProperty(globalThis, '$', originalDollar);
    else delete globalThis.$;
});

describe('shared Characters/Groups list', () => {
    test.each(['characters', 'groups'])('unchanged %s rows do not rewrite presentation, but state and real changes refresh', async view => {
        model.view = view;
        if (view === 'groups') model.entities = [{ type: 'group', id: 'g', item: { id: 'g', name: 'Name' } }];
        Object.assign(model.entities[0].item, { avatarTitle: 'Avatar', nameTitle: 'Name title' });
        await mount();
        const row = rows()[0];
        const avatar = row.querySelector('.ds-entity-row__avatar');
        const title = row.querySelector('.ds-entity-row__title');
        const more = row.querySelector('.ds-entity-row__suffix').lastElementChild;
        // Tooltip extensions remove title attributes after consuming them.
        for (const element of [avatar, title, more]) element.removeAttribute('title');
        const mutations = [];
        const observer = new MutationObserver(records => mutations.push(...records));
        observer.observe(row, { subtree: true, attributes: true, attributeFilter: ['title', 'aria-label', 'src', 'alt'] });
        model.entities[0].item.active = true;
        await mounted.render(model);
        expect([...mutations, ...observer.takeRecords()]).toHaveLength(0);
        expect(row.getAttribute('aria-current')).toBe('true');
        Object.assign(model.entities[0].item, { name: 'Renamed', avatarTitle: 'New avatar', nameTitle: 'Renamed title', favorite: true });
        await mounted.render(model);
        expect(rows()[0]).toBe(row);
        expect(avatar.title).toBe('New avatar');
        expect(title.title).toBe('Renamed title');
        expect(title.textContent).toContain('Renamed');
        expect(more.getAttribute('aria-label')).toBe('Actions for Renamed');
        expect(row.classList.contains('is_fav')).toBe(true);
        expect(row.querySelector('.ch_fav').value).toBe('true');
        translationPrefix = 'translated:';
        await mounted.render(model);
        expect(more.title).toBe('translated:Actions for Renamed');
        expect(more.getAttribute('aria-label')).toBe(more.title);
        observer.disconnect();
    });

    test('a changed avatar URL refreshes a retained character row', async () => {
        await mount();
        const row = rows()[0];
        model.entities[0].item.avatarUrl = '/new-avatar.png';
        model.entities[0].item.name = 'Renamed avatar';
        await mounted.render(model);
        expect(rows()[0]).toBe(row);
        expect(row.querySelector('img').getAttribute('src')).toBe('/new-avatar.png');
        expect(row.querySelector('img').alt).toBe('Renamed avatar');
    });

    test('mounts keyed character rows with upstream hooks and updates retained nodes', async () => {
        await mount();
        const row = rows()[0];
        expect(globalThis.SillyBunnyAssets.loadStylesheetAsync).toHaveBeenCalledWith(stylesheetHref('css/sillybunny-editor-shell.css'), { id: 'deferred-editor-shell-css' });
        expect(attachTagFilterMenu).toHaveBeenCalledWith(document.querySelector('.rm_tag_controls'));
        expect(row.id).toBe('CharID0');
        expect(row.getAttribute('data-chid')).toBe('0');
        expect(row.getAttribute('chid')).toBe('0');
        expect(row.querySelector('.avatar img').getAttribute('loading')).toBe('lazy');
        expect(row.querySelector('input.ch_fav')).not.toBeNull();
        model.entities[0].item.name = 'Updated';
        model.entities[0].item.favorite = true;
        await mounted.render(model);
        expect(rows()[0]).toBe(row);
        expect(row.querySelector('.ch_name').textContent).toBe('Updated');
        expect(row.querySelector('.ch_fav_icon')).not.toBeNull();
        expect(pageLoaded).toHaveBeenCalledTimes(2);
        expect(await mountCharacterList()).toBe(mounted);
    });

    test('mount destroys an initialized legacy pagination instance', async () => {
        const paginationDestroy = jest.fn();
        const paginationElement = document.getElementById('rm_print_characters_pagination');
        const jquery = jest.fn(() => ({
            data: key => key === 'pagination' ? { initialized: true } : undefined,
            pagination: paginationDestroy,
        }));
        jquery.fn = { pagination: jest.fn() };
        globalThis.$ = jquery;

        await mount();

        expect(jquery.mock.calls.some(([target]) => target === paginationElement || target === '#rm_print_characters_pagination')).toBe(true);
        expect(paginationDestroy).toHaveBeenCalledWith('destroy');
    });

    test('render removes unkeyed legacy rows before reconciling SillyBunny rows', async () => {
        await mount();
        const legacyRow = document.createElement('div');
        legacyRow.className = 'entity_block';
        legacyRow.dataset.chid = '99';
        document.getElementById('rm_print_characters_block').append(legacyRow);

        await mounted.render(model);

        expect(legacyRow.isConnected).toBe(false);
        expect(rows()).toHaveLength(3);
    });

    test('renders groups without legacy tag-folder or Back rows and keeps entity hidden counts', async () => {
        model = { ...model, view: 'groups', sourceCount: 5, hasAnyFilter: true, folderOpen: true, entities: [
            { type: 'group', id: 'group-id', item: { id: 'group-id', name: 'Group', fav: true } },
            { type: 'tag', id: 'tag-id', item: { name: 'Folder', folder_type: 'OPEN' } },
        ] };
        await mount();
        const group = document.querySelector('.group_select');
        expect(group.getAttribute('data-grid')).toBe('group-id');
        expect(group.getAttribute('grid')).toBe('group-id');
        expect(group.querySelector('.avatar img')).not.toBeNull();
        expect(group.querySelector('.group_select_counter').textContent).toBe('2 characters');
        expect(document.querySelector('.bogus_folder_select')).toBeNull();
        expect(document.querySelector('[tagid="back"]')).toBeNull();
        expect(rows().at(-1).textContent).toContain('4 hidden');
    });

    test('keeps empty folders visible when the library has no entities', async () => {
        const folder = folderStore.createFolder('characters', 'Empty folder');
        model = { ...model, entities: [], sourceCount: 0 };
        await mount();
        const header = document.querySelector(`[data-sb-list-key="folder:characters:${folder.id}"]`);
        expect(header).not.toBeNull();
        expect(header.textContent).toContain('0 characters');
    });

    test('keeps empty subtitle hooks hidden and reveals them when character data arrives', async () => {
        await mount();
        const row = rows()[0];
        expect(row.querySelector('.character_version')).not.toBeNull();
        expect(row.querySelector('.ch_description')).not.toBeNull();
        expect(row.querySelector('.character_version').hidden).toBe(true);
        expect(row.querySelector('.ch_description').hidden).toBe(true);
        expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe('');
        Object.assign(model.entities[0].item, { characterVersion: 'v2', creatorNotes: 'Notes' });
        await mounted.render(model);
        expect(row.querySelector('.character_version').hidden).toBe(false);
        expect(row.querySelector('.ch_description').hidden).toBe(false);
        expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe('v2 · Notes');
        model.entities[0].item.characterVersion = '';
        await mounted.render(model);
        expect(row.querySelector('.character_version').hidden).toBe(true);
        expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe('Notes');
    });

    test('pencil and menu clicks do not activate rows and retained handlers use current data', async () => {
        await mount();
        const row = rows()[0];
        const activation = jest.fn();
        row.addEventListener('click', activation);
        model.entities[0].id = 9;
        model.entities[0].item.name = 'Changed';
        await mounted.render(model);
        row.querySelector('[aria-label="Edit"]').click();
        await settle();
        expect(navigate).toHaveBeenCalledWith({ kind: 'character-editor', id: '0.png', via: 'character-list' }, expect.objectContaining({ from: expect.any(Function) }));
        row.querySelector('[aria-label="Actions for Changed"]').click();
        await settle();
        expect(action('Convert to Persona')).toBeDefined();
        action('Favorites').onSelect();
        await settle();
        expect(toggleCharacterFavoriteById).toHaveBeenCalledWith(9);
        expect(activation).not.toHaveBeenCalled();
    });

    test('Enter/Space activate exactly once with the real upstream global keyboard handler', async () => {
        await mount();
        const previousCSS = globalThis.CSS;
        globalThis.CSS = { supports: () => false };
        const { initKeyboard } = await import('../../../public/scripts/keyboard.js');
        const listeners = jest.spyOn(document, 'addEventListener');
        jest.spyOn(console, 'debug').mockImplementation(() => {});
        initKeyboard();
        const handler = listeners.mock.calls.find(([event]) => event === 'keydown')[1];
        try {
            const row = rows()[0];
            const activation = jest.fn();
            row.addEventListener('click', activation);
            for (const key of ['Enter', ' ']) {
                mounted.section.hidden = false;
                resize();
                row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
                await settle();
            }
            expect(selectCharacterById).toHaveBeenCalledTimes(2);
            expect(saveSettingsDebounced).toHaveBeenCalledTimes(2);
            expect(activation).not.toHaveBeenCalled();
            const edit = row.querySelector('button');
            edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            expect(selectCharacterById).toHaveBeenCalledTimes(2);
            mounted.section.hidden = false;
            resize();
            row.focus();
            row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            expect(document.activeElement).toBe(rows()[1]);
        } finally {
            document.removeEventListener('keydown', handler);
            globalThis.CSS = previousCSS;
        }
    });

    test('the list loads in batches: the page is the number of batches shown, clamped to the list, per view', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        pages.characters = 99;
        await mount();
        expect(rows()).toHaveLength(26);
        expect(mounted.captureState().page).toBe(3);
        expect(document.querySelector('.sb-list-pagination')).toBeNull();
        expect(document.querySelector('.ds-entity-list__footer').hidden).toBe(true);
        pages.characters = 1;
        await mounted.render(model);
        expect(rows()).toHaveLength(10);
        expect(document.querySelector('.ds-entity-list__footer').hidden).toBe(false);
        sizes.groups = 25;
        model.view = 'groups';
        model.entities = [{ type: 'group', id: 'g', item: { id: 'g', name: 'Group' } }];
        await mounted.render(model);
        expect(rows()).toHaveLength(1);
        expect(sizes.characters).toBe(10);
        expect(sizes.groups).toBe(25);
    });

    test('Show More appends the next batch in place, keeps the rows that are shown, and hands focus on when it hides', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        await mount();
        const first = rows()[0];
        const showMore = () => document.querySelector('.sb-list-show-more__button');
        expect(rows()).toHaveLength(10);
        expect(showMore().textContent).toBe('Show More');
        expect(showMore().hasAttribute('data-sb-copy-placeholder')).toBe(false);
        showMore().focus();
        showMore().click();
        await settle();
        expect(pages.characters).toBe(2);
        expect(rows()).toHaveLength(20);
        expect(rows()[0]).toBe(first);
        // A press from the keyboard (a click with no pointer behind it) moves focus to the first row that it added.
        expect(document.activeElement).toBe(rows()[10]);
        showMore().click();
        await settle();
        expect(pages.characters).toBe(3);
        expect(rows()).toHaveLength(26);
        expect(showMore().closest('.sb-list-show-more').hidden).toBe(true);
        expect(document.activeElement).toBe(rows()[20]);
    });

    test('superseded renders cannot write their batches into the new view', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        pages.characters = 3;
        await mount();
        const outgoing = mounted.render({ ...model, entities: characters(1) });
        const incoming = mounted.render({ ...model, view: 'groups', entities: [{ type: 'group', id: 'g', item: { id: 'g', name: 'Group' } }] });
        await Promise.all([outgoing, incoming]);
        expect(pages.characters).toBe(3);
        expect(pages.groups).toBe(1);
        expect(rows()[0].getAttribute('data-grid')).toBe('g');
        expect(mounted.section.dataset.view).toBe('groups');
    });

    test('row menus expose checked favorites and dispatch the confirmed delete wrappers', async () => {
        await mount();
        rows()[0].querySelector('[aria-label^="Actions for"]').click();
        await settle();
        expect(action('Favorites').checked).toBe(false);
        expect(action('Delete').danger).toBe(true);
        action('Delete').onSelect();
        action('Duplicate').onSelect();
        await settle();
        expect(deleteCharacterById).toHaveBeenCalledWith(0);
        expect(duplicateCharacter).toHaveBeenCalledWith({ avatar: '0.png' });
        model = { ...model, view: 'groups', entities: [{ type: 'group', id: 'g', item: { id: 'g', name: 'Group', fav: true } }] };
        await mounted.render(model);
        rows()[0].querySelector('[aria-label="Edit"]').click();
        await settle();
        expect(navigate).toHaveBeenLastCalledWith({ kind: 'group-editor', id: 'g', via: 'group-list' }, expect.any(Object));
        rows()[0].querySelector('[aria-label^="Actions for"]').click();
        await settle();
        expect(action('Favorites').checked).toBe(true);
        action('Favorites').onSelect();
        action('Delete').onSelect();
        await settle();
        expect(toggleGroupFavoriteById).toHaveBeenCalledWith('g');
        expect(deleteGroupById).toHaveBeenCalledWith('g');
    });

    test('a row menu that opens on the row itself, because the row hides its menu button, leaves no aria-expanded on the row when it closes', async () => {
        await mount();
        const row = rows()[0];

        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
        await settle();
        expect(menu.trigger).toBe(row);
        expect(menu.trackTrigger).toBe(false);
        menu.onClose?.();

        expect(row.hasAttribute('aria-expanded')).toBe(false);
    });

    test('legacy bulk transports stay in the DOM but do not own shared selection', async () => {
        await mount();
        const bulk = document.getElementById('bulkEditButton');
        expect(bulk.closest('.sb-character-list__transports')).not.toBeNull();
        expect(characterGroupOverlay.setLegacyRowSelectionEnabled).toHaveBeenCalledWith(false);
        expect(characterGroupOverlay.legacyRowSelectionEnabled).toBe(false);
        button('more').click();
        action('Select').onSelect();
        await settle();
        expect(mounted.section.dataset.selectionMode).toBe('true');
        expect(document.querySelector('.bulk_select_checkbox')).toBeNull();
        mounted.destroy();
        expect(destroyTagMenu).toHaveBeenCalledTimes(1);
        expect(characterGroupOverlay.setLegacyRowSelectionEnabled).toHaveBeenLastCalledWith(true);
    });

    test('navigation snapshots restore query, page, scroll and keyed focus', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        await mount();
        await mounted.restoreState({ query: 'Name', page: 2, scrollTop: 65, focusKey: 'character:10.png' });
        expect(setFilterData).toHaveBeenCalledWith('search', 'Name', true);
        expect(rows()).toHaveLength(20);
        expect(document.activeElement).toBe(rows()[10]);
        expect(mounted.captureState()).toEqual({ query: 'Name', page: 2, scrollTop: 65, focusKey: 'character:10.png' });
    });

    test('reveals a character by key without writing a search query', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        await mount();

        expect(await mounted.revealByKey('character:24.png')).toBe(true);

        expect(pages.characters).toBe(3);
        expect(document.activeElement).toBe(document.querySelector('[data-sb-list-key="character:24.png"]'));
        expect(setFilterData).not.toHaveBeenCalled();
    });

    test('clears filters for a by-key reveal only when the target is filtered out', async () => {
        model = { ...model, hasAnyFilter: true, sourceCount: 26, entities: characters(3) };
        const clearFilters = document.querySelector('.clearAllFilters');
        const clear = jest.fn(() => {
            model = { ...model, hasAnyFilter: false, entities: characters(26), sourceCount: 26 };
        });
        clearFilters.addEventListener('click', clear);
        await mount();

        expect(await mounted.revealByKey('character:24.png')).toBe(true);

        expect(clear).toHaveBeenCalledTimes(1);
        expect(pages.characters).toBe(3);
        expect(setFilterData).not.toHaveBeenCalled();
    });

    test('keeps active filters when a by-key reveal target is already in the filtered results', async () => {
        model = { ...model, hasAnyFilter: true, sourceCount: 3, entities: characters(3) };
        const clear = jest.fn();
        document.querySelector('.clearAllFilters').addEventListener('click', clear);
        await mount();

        expect(await mounted.revealByKey('character:2.png')).toBe(true);

        expect(clear).not.toHaveBeenCalled();
        expect(setFilterData).not.toHaveBeenCalled();
    });

    test('search shortcuts reach the upstream input engine and restored queries stay in sync', async () => {
        const input = document.getElementById('character_search_bar');
        const upstream = jest.fn();
        input.addEventListener('input', upstream);
        await mount();
        rows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
        expect(input.value).toBe('x');
        expect(upstream).toHaveBeenCalledTimes(1);
        input.value = 'restored';
        await mounted.render(model);
        expect(mounted.captureState().query).toBe('restored');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(input.value).toBe('');
        expect(upstream).toHaveBeenCalledTimes(2);
    });

    test('a view switch restores the search field through the control, and an empty field closes when the focus leaves it', async () => {
        await mount();
        const input = document.getElementById('character_search_bar');
        const field = document.querySelector('.sb-character-list__search');
        const state = () => [field.hidden, field.inert, field.getAttribute('aria-hidden'), field.dataset.state, button('search').getAttribute('aria-expanded')];
        expect(state()).toEqual([true, true, 'true', 'closed', 'false']);
        input.value = 'query';
        model = { ...model, view: 'groups', entities: [{ type: 'group', id: 'g', item: groupLibrary[0] }] };
        await mounted.render(model);
        expect(state()).toEqual([false, false, 'false', 'open', 'true']);
        expect(document.activeElement).not.toBe(input);
        input.value = '';
        model = { ...model, view: 'characters', entities: characters(3) };
        await mounted.render(model);
        expect(state()).toEqual([true, true, 'true', 'closed', 'false']);

        button('search').click();
        expect(state()).toEqual([false, false, 'false', 'open', 'true']);
        input.value = 'x';
        input.dispatchEvent(new FocusEvent('focusout', { relatedTarget: rows()[0], bubbles: true }));
        expect(field.hidden).toBe(false);
        input.value = '';
        input.dispatchEvent(new FocusEvent('focusout', { relatedTarget: rows()[0], bubbles: true }));
        expect(state()).toEqual([true, true, 'true', 'closed', 'false']);
    });

    test.each([0, 3])('first reveal waits for render, measured header and a row layout turn (%s rows)', async count => {
        const frames = [];
        window.requestAnimationFrame.mockImplementation(callback => { frames.push(callback); return frames.length; });
        model.entities = characters(count);
        model.sourceCount = count;
        await mount();
        expect(mounted.section.classList.contains('sb-character-list--preparing')).toBe(true);
        expect(frames).toHaveLength(0);
        const header = document.querySelector('.sb-list-header');
        const styles = jest.spyOn(window, 'getComputedStyle');
        resize([
            { target: header, contentRect: { width: 250 } },
            { target: header.querySelector('.sb-list-header__titles'), borderBoxSize: [{ inlineSize: 96 }] },
            ...[...header.querySelectorAll('button')].map(target => ({ target, borderBoxSize: [{ inlineSize: 44 }] })),
            { target: document.getElementById('rm_buttons_container'), borderBoxSize: [{ inlineSize: 40 }] },
        ]);
        expect(button('search').hidden).toBe(true);
        expect(frames).toHaveLength(1);
        frames[0]();
        expect(mounted.section.classList.contains('sb-character-list--preparing')).toBe(true);
        frames[1]();
        expect(mounted.section.classList.contains('sb-character-list--preparing')).toBe(false);
        expect(button('search').hidden).toBe(true);
        expect(styles).not.toHaveBeenCalled();
    });

    test('header actions, menus, overflow order and grid use existing transports', async () => {
        const archive = document.createElement('button');
        archive.title = 'Chat Archive';
        archive.setAttribute('aria-label', 'Chat Archive');
        const archiveClick = jest.fn();
        archive.onclick = archiveClick;
        document.getElementById('rm_buttons_container').append(archive);
        await mount();
        const create = jest.fn();
        document.getElementById('rm_button_create').onclick = create;
        button('new').click();
        expect(create).toHaveBeenCalledTimes(1);
        button('sort').click();
        const sortItems = menu.sections[0].items;
        expect(menu.sections.map(section => section.title)).toEqual(['Sort']);
        expect(menu.title).toBe('View Options');
        const checkedSortItems = sortItems.filter(item => item.checked);
        expect(checkedSortItems).toHaveLength(1);
        expect(checkedSortItems[0].label).toBe('Name (A-Z)');
        expect(checkedSortItems[0].kind).toBe('radio');
        expect(checkedSortItems[0].icon).not.toContain('fa-check');
        expect(action('Name (A-Z)').checked).toBe(true);
        expect(action('Grid')).toBeUndefined();
        expect(button('view').title).toBe('Grid View');
        button('view').click();
        await settle();
        expect(document.body.classList.contains('charListGrid')).toBe(true);
        expect(button('view').title).toBe('List View');
        const header = document.querySelector('.sb-list-header');
        header.style.padding = '8px';
        header.style.columnGap = '4px';
        const titles = header.querySelector('.sb-list-header__titles');
        const extensions = document.getElementById('rm_buttons_container');
        const widths = new Map([...header.querySelectorAll('button')].map(button => [button, 44]));
        widths.set(titles, 96);
        widths.set(extensions, 40);
        const split = button('sort').parentElement;
        widths.set(split, 88);
        [...header.children].forEach(child => {
            const width = widths.get(child) ?? 0;
            jest.spyOn(child, 'getBoundingClientRect').mockReturnValue({ width });
        });
        const measure = available => resize([
            { target: header, contentRect: { width: available - 16 } },
            ...[...widths].map(([target, width]) => ({ target, contentRect: { width } })),
        ]);
        measure(450);
        expect(split.hidden).toBe(false);
        measure(310);
        expect(extensions.hidden).toBe(true);
        expect(split.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
        measure(280);
        expect(button('search').hidden).toBe(false);
        measure(240);
        expect(button('search').hidden).toBe(true);
        expect(button('new').hidden).toBe(false);
        const openFolderManager = jest.fn();
        globalThis.SillyBunnyFolderManager = { open: openFolderManager };
        button('more').click();
        expect(action('Chat Archive')).toBeDefined();
        action('Chat Archive').onSelect();
        await settle();
        expect(archiveClick).toHaveBeenCalledTimes(1);
        expect(action('Show Tag List')).toBeUndefined();
        expect(action('Tags as Folders')).toBeUndefined();
        expect(action('Manage Folders')).toBeDefined();
        action('Manage Folders').onSelect();
        await settle();
        expect(openFolderManager).toHaveBeenCalledWith('characters');
        expect(action('Sort')).toBeUndefined();
        expect(action('Search')).toBeDefined();
        const listMenu = menu;
        const previousSize = sizes.characters;
        sizes.characters = 200;
        const rowsShown = action('Rows Shown…');
        menu = null;
        rowsShown.onSelect();
        await settle();
        expect(menu.sections.map(({ title, items }) => [title, items.map(({ label, checked }) => [label, checked])]))
            .toEqual([['Rows Shown', [['25', false], ['50', false], ['100', false], ['200', true], ['250', false]]]]);
        action('100').onSelect();
        await settle();
        expect(setListPageSize).toHaveBeenCalledWith('characters', 100);
        sizes.characters = previousSize;
        menu = listMenu;
        const viewOptions = action('View Options');
        // The action menu closes before it calls onSelect, so the same trigger can open the next menu.
        menu = null;
        viewOptions.onSelect();
        await settle();
        expect(menu.sections.map(section => section.title)).toEqual(['View', 'Sort']);
        expect(action('Grid').checked).toBe(true);
        action('List').onSelect();
        await settle();
        expect(power_user.charListGrid).toBe(false);
        measure(375);
        expect(button('search').hidden).toBe(false);
        widths.set(extensions, 220);
        measure(450);
        expect(extensions.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
    });

    test('the header arrow shows a non-default sort, the main icon names the next view and Search shows the field state', async () => {
        await mount();
        const field = document.querySelector('.sb-character-list__search');
        const sort = button('sort');
        expect(field.contains(sort)).toBe(false);
        expect(document.querySelector('.sb-list-header').contains(sort)).toBe(true);
        expect(sort.getAttribute('aria-label')).toBe('View Options');
        expect(sort.getAttribute('aria-haspopup')).toBe('menu');
        expect([sort.getAttribute('aria-pressed'), button('search').getAttribute('aria-pressed')]).toEqual(['false', 'false']);
        sorts.characters = { field: 'create_date', order: 'desc' };
        await mounted.render(model);
        expect([sort.getAttribute('aria-pressed'), button('search').getAttribute('aria-pressed')]).toEqual(['true', 'false']);
        sorts.characters = { field: 'name', order: 'asc' };
        power_user.charListGrid = true;
        await mounted.render(model);
        expect(sort.getAttribute('aria-pressed')).toBe('false');
        expect(button('view').getAttribute('aria-label')).toBe('List View');
        expect(button('view').querySelector('.fa-list')).not.toBeNull();
        button('search').click();
        expect(button('search').getAttribute('aria-pressed')).toBe('true');
        button('search').click();
        expect(button('search').getAttribute('aria-pressed')).toBe('false');
    });

    test('a folded slot keeps its natural width across observer deliveries and unfolds only when it fits', async () => {
        const slot = document.getElementById('rm_buttons_container');
        const archive = document.createElement('button');
        archive.title = 'Chat Archive';
        slot.append(archive);
        await mount();
        const header = document.querySelector('.sb-list-header');
        const split = button('sort').parentElement;
        const size = (target, width) => ({ target, contentRect: { width } });
        resize([
            size(header, 370), size(header.querySelector('.sb-list-header__titles'), 96),
            size(button('search'), 44), size(button('new'), 44), size(button('more'), 44),
            size(split, 88), size(slot, 20), size(archive, 44),
        ]);
        for (let frame = 0; frame < 4; frame++) {
            expect([slot.hidden, split.hidden, button('search').hidden]).toEqual([true, false, false]);
            resize([size(slot, 0), size(archive, 0)]);
        }
        resize([size(header, 390)]);
        expect(slot.hidden).toBe(false);
        resize([size(slot, 44), size(archive, 44)]);
        expect(slot.hidden).toBe(false);
        resize([size(header, 370)]);
        expect([slot.hidden, split.hidden]).toEqual([true, false]);
    });

    test('a zero-width extension measurement folds the slot before the view button at 391px', async () => {
        const previousMatchMedia = globalThis.matchMedia;
        globalThis.matchMedia = jest.fn(() => ({ matches: true }));
        const slot = document.getElementById('rm_buttons_container');
        const archive = document.createElement('button');
        archive.title = 'Chat Archive';
        slot.append(archive);
        await mount();
        const header = document.querySelector('.sb-list-header');
        const split = button('sort').parentElement;
        resize([
            { target: header, contentRect: { width: 391 } },
            { target: header.querySelector('.sb-list-header__titles'), borderBoxSize: [{ inlineSize: 105 }] },
            ...[...header.querySelectorAll('button')].map(target => ({ target, borderBoxSize: [{ inlineSize: 44 }] })),
            { target: split, borderBoxSize: [{ inlineSize: 88 }] },
            { target: slot, borderBoxSize: [{ inlineSize: 0 }] },
            { target: archive, borderBoxSize: [{ inlineSize: 0 }] },
        ]);
        expect(slot.hidden).toBe(true);
        expect(split.hidden).toBe(false);
        expect(button('search').hidden).toBe(false);
        expect(button('new').hidden).toBe(false);
        resize([{ target: slot, borderBoxSize: [{ inlineSize: 0 }] }, { target: archive, borderBoxSize: [{ inlineSize: 0 }] }]);
        expect(slot.hidden).toBe(true);
        expect(split.hidden).toBe(false);
        globalThis.matchMedia = previousMatchMedia;
    });

    test('a folded extension button keeps its icon in More, from its <i> or from itself', async () => {
        const slot = document.getElementById('rm_buttons_container');
        slot.innerHTML = '<div class="menu_button fa-solid fa-star" title="Star"></div>'
            + '<div class="menu_button fa-brands fa-discord" title="Discord"></div>'
            + '<button title="Heart"><i class="fa-regular fa-heart"></i></button>'
            + '<button aria-label="Bolt"><i class="fa-solid fa-fw fa-bolt"></i></button>';
        await mount();
        // Narrower than the four buttons at their 32px floor, so the slot folds.
        resize([{ target: document.querySelector('.sb-list-header'), contentRect: { width: 100 } }]);
        expect(slot.hidden).toBe(true);
        button('more').click();
        expect(menu.sections[0].items.map(item => [item.label, item.icon])).toEqual([
            ['Star', 'fa-solid fa-star'],
            ['Discord', 'fa-brands fa-discord'],
            ['Heart', 'fa-regular fa-heart'],
            ['Bolt', 'fa-solid fa-fw fa-bolt'],
        ]);
    });

    test('a folded extension button with no name is offered in More as Extension', async () => {
        const slot = document.getElementById('rm_buttons_container');
        slot.innerHTML = '<button><i class="fa-solid fa-ghost"></i></button>';
        const clicked = jest.fn();
        slot.firstElementChild.addEventListener('click', clicked);
        await mount();
        resize([{ target: document.querySelector('.sb-list-header'), contentRect: { width: 20 } }]);
        expect(slot.hidden).toBe(true);
        button('more').click();
        expect(menu.sections[0].items.map(item => [item.label, item.icon])).toEqual([['Extension', 'fa-solid fa-puzzle-piece']]);
        action('Extension').onSelect();
        await settle();
        expect(clicked).toHaveBeenCalledTimes(1);
    });

    test('More leaves out the extension buttons that their extension hides, and keeps a disabled one disabled', async () => {
        const slot = document.getElementById('rm_buttons_container');
        slot.innerHTML = '<button title="Shown"><i class="fa-solid fa-star"></i></button>'
            + '<button title="Off" disabled><i class="fa-solid fa-ban"></i></button>'
            + '<button title="Hidden" hidden><i class="fa-solid fa-eye-slash"></i></button>'
            + '<button title="Hidden By Style" style="display: none"><i class="fa-solid fa-eye-slash"></i></button>';
        await mount();
        resize([{ target: document.querySelector('.sb-list-header'), contentRect: { width: 20 } }]);
        expect(slot.hidden).toBe(true);
        button('more').click();
        expect(menu.sections[0].items.map(item => [item.label, Boolean(item.disabled)])).toEqual([['Shown', false], ['Off', true]]);
    });

    test('hidden extension buttons reserve no room, so the slot stays when its shown buttons fit', async () => {
        const slot = document.getElementById('rm_buttons_container');
        slot.innerHTML = '<button title="Shown"></button><button title="Hidden" hidden></button><button title="Hidden By Style" style="display: none"></button>';
        const [shown, hidden, hiddenByStyle] = slot.children;
        await mount();
        const header = document.querySelector('.sb-list-header');
        const size = (target, width) => ({ target, contentRect: { width } });
        // The titles, the buttons, the split button and one 44px extension button need 384px with the 4px gaps.
        resize([
            size(header, 384), size(header.querySelector('.sb-list-header__titles'), 96),
            size(button('search'), 44), size(button('new'), 44), size(button('more'), 44), size(button('sort').parentElement, 88),
            size(slot, 44), size(shown, 44), size(hidden, 0), size(hiddenByStyle, 0),
        ]);
        expect(slot.hidden).toBe(false);
    });

    test('an extension button or a split button part that folds while it has the focus gives the focus to More', async () => {
        const slot = document.getElementById('rm_buttons_container');
        slot.innerHTML = '<button title="Archive"><i class="fa-solid fa-box-archive"></i></button>';
        const archive = slot.firstElementChild;
        await mount();
        const header = document.querySelector('.sb-list-header');
        const split = button('sort').parentElement;
        const size = (target, width) => ({ target, contentRect: { width } });
        // Everything fits in 384px; 370px folds the slot, and 250px folds the split button too.
        resize([
            size(header, 384), size(header.querySelector('.sb-list-header__titles'), 96),
            size(button('search'), 44), size(button('new'), 44), size(button('more'), 44), size(split, 88),
            size(slot, 44), size(archive, 44),
        ]);
        archive.focus();
        resize([size(header, 370)]);
        expect(slot.hidden).toBe(true);
        expect(document.activeElement).toBe(button('more'));
        button('view').focus();
        resize([size(header, 250)]);
        expect([split.hidden, button('search').hidden]).toEqual([true, false]);
        expect(document.activeElement).toBe(button('more'));
        resize([size(header, 384)]);
        button('search').focus();
        resize([size(header, 250)]);
        expect(document.activeElement).toBe(button('search'));
    });

    test('late extension buttons retain their intrinsic width when the slot flex-shrinks', async () => {
        const observe = jest.spyOn(globalThis.ResizeObserver.prototype, 'observe');
        const unobserve = jest.spyOn(globalThis.ResizeObserver.prototype, 'unobserve');
        const extensions = document.getElementById('rm_buttons_container');
        extensions.style.marginInlineStart = '2px';
        await mount();
        const header = document.querySelector('.sb-list-header');
        resize([
            { target: header, contentRect: { width: 262 } },
            { target: header.querySelector('.sb-list-header__titles'), borderBoxSize: [{ inlineSize: 104 }] },
            ...[...header.querySelectorAll('button')].map(target => ({ target, borderBoxSize: [{ inlineSize: 44 }] })),
            { target: extensions, borderBoxSize: [{ inlineSize: 4 }] },
        ]);
        expect(button('search').hidden).toBe(false);
        const archive = document.createElement('button');
        archive.title = 'Chat Archive';
        extensions.append(archive);
        await settle();
        expect(observe).toHaveBeenCalledWith(archive, { box: 'border-box' });
        const styles = jest.spyOn(window, 'getComputedStyle');
        const bounds = jest.spyOn(Element.prototype, 'getBoundingClientRect');
        resize([
            { target: extensions, borderBoxSize: [{ inlineSize: 20 }] },
            { target: archive, borderBoxSize: [{ inlineSize: 40 }] },
        ]);
        expect(extensions.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
        resize([{ target: extensions, borderBoxSize: [{ inlineSize: 40 }] }]);
        expect(extensions.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
        resize([{ target: archive, borderBoxSize: [{ inlineSize: 84 }] }]);
        expect(extensions.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
        resize([
            { target: extensions, borderBoxSize: [{ inlineSize: 4 }] },
            { target: archive, borderBoxSize: [{ inlineSize: 0 }] },
        ]);
        expect(extensions.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
        resize([{ target: archive, borderBoxSize: [{ inlineSize: 40 }] }]);
        expect(extensions.hidden).toBe(true);
        expect(button('search').hidden).toBe(false);
        archive.remove();
        await settle();
        expect(unobserve).toHaveBeenCalledWith(archive);
        resize([{ target: extensions, borderBoxSize: [{ inlineSize: 4 }] }]);
        expect(extensions.hidden).toBe(false);
        expect(button('search').hidden).toBe(false);
        expect(styles).not.toHaveBeenCalled();
        expect(bounds).not.toHaveBeenCalled();
    });

    test('empty library and no-results status actions reuse existing copy and transports', async () => {
        model.entities = [];
        model.sourceCount = 0;
        await mount();
        const status = document.querySelector('.sb-character-list__status');
        expect(status.querySelector('.sb-status-page__title').textContent).toBe('No characters found');
        expect(status.querySelector('.sb-status-page__description').textContent).toBe('There are no items to display.');
        expect(status.querySelector('.sb-status-page__title').nextElementSibling).toBe(status.querySelector('.sb-status-page__description'));
        expect(document.querySelector('.sb-character-list__box').hidden).toBe(true);
        const create = jest.fn();
        document.getElementById('rm_button_create').addEventListener('click', create);
        status.querySelector('.sb-status-page__action').click();
        expect(create).toHaveBeenCalledTimes(1);
        model.sourceCount = 3;
        await mounted.render(model);
        expect(status.querySelector('.sb-status-page__title').textContent).toBe('No Results Found');
        expect(status.querySelector('.sb-status-page__description').textContent).toBe('Try a different search');
        expect(document.querySelector('.sb-character-list__box').hidden).toBe(true);
    });

    test('failed first render restores engines and can be retried', async () => {
        printCharacters.mockRejectedValueOnce(new Error('first render failed'));
        await expect(mount()).rejects.toThrow('first render failed');
        expect(characterGroupOverlay.legacyRowSelectionEnabled).toBe(true);
        expect(document.querySelector('#form_character_search_form #character_search_bar')).not.toBeNull();
        expect(getMountedCharacterList()).toBeNull();
        await mount();
        expect(rows()).toHaveLength(3);
    });

    test('concurrent mounts wait for styles before registering the renderer', async () => {
        let releaseStyles;
        globalThis.SillyBunnyAssets.loadStylesheetAsync.mockImplementationOnce(() => new Promise(resolve => { releaseStyles = resolve; }));
        const first = mountCharacterList();
        const second = mountCharacterList();
        expect(renderer).toBeNull();
        expect(document.getElementById('charListFixedTop').hasAttribute('style')).toBe(false);
        expect(document.querySelector('.sb-character-list')).toBeNull();
        releaseStyles();
        [mounted] = await Promise.all([first, second]);
        expect(await second).toBe(mounted);
        expect(document.querySelectorAll('.sb-character-list')).toHaveLength(1);
        expect(pageLoaded).toHaveBeenCalledTimes(1);
    });

    test('failed styles restore the fallback and a later mount can retry', async () => {
        globalThis.SillyBunnyAssets.loadStylesheetAsync.mockImplementationOnce((_href, { id }) => {
            const link = document.createElement('link');
            link.id = id;
            document.head.append(link);
            return Promise.reject(new Error('stylesheet unavailable'));
        });
        await expect(mount()).rejects.toThrow('stylesheet unavailable');
        expect(document.getElementById('deferred-entity-list-css')).toBeNull();
        expect(document.querySelector('#form_character_search_form #character_search_bar')).not.toBeNull();
        expect(document.getElementById('charListFixedTop').hasAttribute('style')).toBe(false);
        expect(renderer).toBeNull();
        await mount();
        expect(rows()).toHaveLength(3);
    });
});

async function enterSelection() {
    menu = null;
    button('more').click();
    action('Select').onSelect();
    await settle();
}

describe('chat activation and current entity', () => {
    test.each([
        ['characters', false], ['characters', true], ['groups', false], ['groups', true],
    ])('%s failure (rejection: %s) after a newer shell generation never reopens or restores focus', async (view, rejects) => {
        model.view = view;
        if (view === 'groups') model.entities = [{ type: 'group', id: 'g', item: groupLibrary[0] }];
        await mount();
        let fail;
        const select = view === 'groups' ? openGroupById : selectCharacterById;
        select.mockImplementationOnce((_id, { onAccepted }) => {
            onAccepted();
            return new Promise((resolve, reject) => { fail = () => rejects ? reject(new Error('load failed')) : resolve(false); });
        });
        globalThis.toastr = { error: jest.fn() };
        rows()[0].click();
        await settle();
        expect(mounted.section.hidden).toBe(true);
        const newerDestination = document.getElementById('rm_button_create');
        newerDestination.focus();
        navigationGeneration++;
        printCharacters.mockClear();
        fail();
        await settle();
        expect(globalThis.SillyBunnyShell.openTab).not.toHaveBeenCalled();
        expect(printCharacters).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(newerDestination);
        expect(globalThis.toastr.error.mock.calls).toEqual(rejects ? [['Check the server connection, then try again', `The chat with “${view === 'groups' ? 'g' : 'Name 0'}” could not be opened`, { escapeHtml: true }]] : []);
    });

    test.each(['characters', 'groups'])('%s Back uses the real navigation adapter and prints only the restored final state', async view => {
        model.view = view;
        if (view === 'groups') model.entities = groupLibrary.map(item => ({ type: 'group', id: item.id, item }));
        else model.entities = characters(26);
        await mount();
        const snapshot = { query: 'saved', page: view === 'groups' ? 1 : 2, scrollTop: 42, focusKey: view === 'groups' ? 'group:g' : 'character:10.png' };
        const kind = view === 'groups' ? 'group-list' : 'character-list';
        printCharacters.mockClear();
        let printedState;
        printCharacters.mockImplementationOnce(async () => {
            printedState = mounted.captureState();
            await renderer.render(model);
        });
        expect(await navigationDestinations.get(kind).open({ kind }, { restore: snapshot, isCurrent: () => true })).toBe(true);
        expect(printCharacters).toHaveBeenCalledTimes(1);
        expect(printedState).toMatchObject({ query: snapshot.query, page: snapshot.page });
        expect(mounted.captureState()).toEqual(snapshot);
    });

    test('a newer reveal discards a stale queued restore without suppressing its own print', async () => {
        await mount();
        const cancelRestore = prepareCharacterListRestore('characters', { query: 'stale', page: 2 }, () => false);
        printCharacters.mockClear();
        await mounted.revealActiveEntity();
        expect(printCharacters).toHaveBeenCalledTimes(1);
        expect(mounted.captureState()).toMatchObject({ query: '', page: 1 });
        cancelRestore();
    });

    test('navigation during recovery layout prevents deferred focus restoration', async () => {
        await mount();
        let focusFrame;
        window.requestAnimationFrame.mockImplementation(callback => { focusFrame = callback; return 1; });
        selectCharacterById.mockImplementationOnce(async (_id, { onAccepted }) => { onAccepted(); return false; });
        rows()[1].click();
        await settle();
        expect(focusFrame).toEqual(expect.any(Function));
        const destinationFocus = document.getElementById('rm_button_create');
        destinationFocus.focus();
        navigationGeneration++;
        focusFrame();
        await settle();
        expect(document.activeElement).toBe(destinationFocus);
    });

    test.each(['false', 'reject'])('an accepted load returning %s reopens its own dismissal with keyed row focus', async outcome => {
        await mount();
        const row = rows()[1];
        selectCharacterById.mockImplementationOnce(async (_id, { onAccepted }) => {
            onAccepted();
            resize();
            if (outcome === 'reject') throw new Error('load failed');
            return false;
        });
        globalThis.toastr = { error: jest.fn() };
        row.click();
        await settle();
        expect(globalThis.SillyBunnyShell.closeCharacters).toHaveBeenCalledTimes(1);
        expect(globalThis.SillyBunnyShell.openTab).toHaveBeenCalledWith('characters', 'characters');
        expect(mounted.section.hidden).toBe(false);
        expect(document.activeElement).toBe(row);
        expect(row.classList.contains('is-activating-entity')).toBe(false);
    });

    test('hidden lists defer active-row events until the next reveal', async () => {
        await mount();
        mounted.section.hidden = true;
        resize();
        model.entities[1].item.active = true;
        await eventSource.emit(event_types.CHAT_CHANGED);
        await mounted.render(model);
        expect(rows()[1].hasAttribute('aria-current')).toBe(false);
        mounted.section.hidden = false;
        resize();
        expect(rows()[1].getAttribute('aria-current')).toBe('true');
        expect(rows()[1].querySelector('.sb-character-list__active-dot').getAttribute('aria-hidden')).toBe('true');
    });

    test('unchanged presentation retains subtitle, badges and tag nodes; state-only changes keep the signature', async () => {
        model.entities[0].item.tags = ['Tag'];
        model.entities[0].item.favorite = true;
        await mount();
        const row = rows()[0];
        const subtitle = row.querySelector('.character_version');
        const badge = row.querySelector('.ch_fav_icon');
        const tag = row.querySelector('.tag');
        model.entities[0].item.active = true;
        await mounted.render(model);
        expect(row.querySelector('.character_version')).toBe(subtitle);
        expect(row.querySelector('.ch_fav_icon')).toBe(badge);
        expect(row.querySelector('.tag')).toBe(tag);
        expect(row.getAttribute('aria-current')).toBe('true');
    });

    test('view switches, initial reveals, hidden lists and large pages bypass FLIP', async () => {
        const { animateListChange } = await import('../../../public/scripts/sillybunny-motion.js');
        await mount();
        expect(animateListChange).not.toHaveBeenCalled();
        await mounted.revealActiveEntity();
        expect(animateListChange).not.toHaveBeenCalled();
        model.view = 'groups';
        model.entities = [{ type: 'group', id: 'g', item: groupLibrary[0] }];
        await mounted.render(model);
        expect(animateListChange).not.toHaveBeenCalled();
        mounted.section.hidden = true;
        resize();
        await mounted.render(model);
        expect(animateListChange).not.toHaveBeenCalled();
        mounted.section.hidden = false;
        resize();
        model.view = 'characters';
        model.entities = characters(100);
        sizes.characters = 100;
        await mounted.render(model);
        await mounted.render(model);
        expect(animateListChange).not.toHaveBeenCalled();
    });

    test('shell mounting and revealing print exactly once, including an off-page active entity', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        model.entities[24].item.active = true;
        mounted = await mountCharacterList(undefined, { render: false });
        expect(printCharacters).not.toHaveBeenCalled();
        await mounted.revealActiveEntity();
        expect(printCharacters).toHaveBeenCalledTimes(1);
        expect(mounted.captureState().page).toBe(3);
    });

    test('cached ResizeObserver measurements do not read layout or computed style on each render', async () => {
        await mount();
        const header = document.querySelector('.sb-list-header');
        resize([{ target: header, contentRect: { width: 320 } }]);
        const styles = jest.spyOn(window, 'getComputedStyle');
        const bounds = jest.spyOn(header, 'getBoundingClientRect');
        await mounted.render(model);
        await mounted.render(model);
        expect(styles).not.toHaveBeenCalled();
        expect(bounds).not.toHaveBeenCalled();
    });

    test.each(['characters', 'groups'])('%s closes on acceptance before chat loading completes, without highlight motion', async view => {
        model.view = view;
        if (view === 'groups') model.entities = [{ type: 'group', id: 'g', item: { id: 'g', name: 'Group' } }];
        await mount();
        const row = rows()[0];
        let finish;
        const select = view === 'groups' ? openGroupById : selectCharacterById;
        select.mockImplementationOnce((_id, { onAccepted }) => {
            onAccepted();
            onAccepted();
            return new Promise(resolve => { finish = resolve; });
        });
        row.querySelector('.ch_name').click();
        await settle();
        expect(select).toHaveBeenCalledWith(view === 'groups' ? 'g' : 0, { switchMenu: false, onAccepted: expect.any(Function) });
        expect(mounted.section.hidden).toBe(true);
        expect(play).not.toHaveBeenCalled();
        expect(globalThis.SillyBunnyShell.closeCharacters).toHaveBeenCalledTimes(1);
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
        resize();
        finish(true);
        await settle();
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
        expect(globalThis.SillyBunnyShell.closeCharacters).toHaveBeenCalledTimes(1);
        expect(row.classList.contains('is-activating-entity')).toBe(false);
    });

    test.each([
        ['characters', 'refused'], ['characters', 'failed'], ['characters', 'cancelled guard'],
        ['groups', 'refused'], ['groups', 'failed'], ['groups', 'cancelled guard'],
    ])('%s %s selection leaves the menu open', async (view, outcome) => {
        model.view = view;
        if (view === 'groups') model.entities = [{ type: 'group', id: 'g', item: { id: 'g', name: 'Group' } }];
        await mount();
        const select = view === 'groups' ? openGroupById : selectCharacterById;
        select.mockReset();
        if (outcome === 'failed') select.mockRejectedValue(new Error('load failed'));
        else select.mockResolvedValue(false);
        globalThis.toastr = { error: jest.fn() };
        rows()[0].click();
        await settle();
        expect(globalThis.SillyBunnyShell.closeCharacters).not.toHaveBeenCalled();
        expect(play).not.toHaveBeenCalled();
        expect(rows()[0].hasAttribute('aria-current')).toBe(false);
        expect(setActiveCharacter).not.toHaveBeenCalled();
        expect(setActiveGroup).not.toHaveBeenCalled();
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test.each([
        ['characters', ['0.png'], [null]],
        ['groups', [null], ['g']],
    ])('%s rows record the opened chat as the Auto-load Last Chat entity', async (view, character, group) => {
        model.view = view;
        if (view === 'groups') model.entities = [{ type: 'group', id: 'g', item: groupLibrary[0] }];
        await mount();
        rows()[0].click();
        await settle();
        // Index 0 has to reach upstream as its avatar; a numeric 0 would clear the entity instead.
        expect(setActiveCharacter.mock.calls).toEqual([character]);
        expect(setActiveGroup.mock.calls).toEqual([group]);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('records the clicked row even when the library reloads while its chat opens', async () => {
        await mount();
        selectCharacterById.mockImplementationOnce(async () => {
            characterLibrary.unshift({ name: 'Imported', avatar: 'imported.png' });
            return true;
        });
        rows()[1].click();
        await settle();
        expect(setActiveCharacter.mock.calls).toEqual([['1.png']]);
    });

    test('entering selection while chat loading cancels deferred dismissal', async () => {
        let finish;
        selectCharacterById.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await mount();
        rows()[0].click();
        await settle();
        await enterSelection();
        finish(true);
        await settle();
        expect(globalThis.SillyBunnyShell.closeCharacters).not.toHaveBeenCalled();
        expect(play).not.toHaveBeenCalled();
        // The chat still opened, so it remains the entity to auto-load.
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('the user pin keeps a successful chat activation open', async () => {
        document.body.insertAdjacentHTML('beforeend', '<input type="checkbox" id="rm_button_panel_pin"><div id="right-nav-panel"></div>');
        document.getElementById('rm_button_panel_pin').checked = true;
        await mount();
        rows()[0].click();
        await settle();
        expect(selectCharacterById).toHaveBeenCalledTimes(1);
        expect(rows()[0].getAttribute('aria-current')).toBe('true');
        expect(mounted.section.hidden).toBe(false);
        expect(globalThis.SillyBunnyShell.closeCharacters).not.toHaveBeenCalled();
    });

    test.each([
        ['769px and wider', false, 0],
        ['768px and narrower', true, 1],
    ])('the user pin applies at %s', async (_label, narrow, closed) => {
        window.matchMedia = jest.fn(query => ({ matches: narrow && query === '(max-width: 768px)' }));
        document.body.insertAdjacentHTML('beforeend', '<input type="checkbox" id="rm_button_panel_pin"><div id="right-nav-panel"></div>');
        document.getElementById('rm_button_panel_pin').checked = true;
        await mount();
        rows()[0].click();
        await settle();
        expect(globalThis.SillyBunnyShell.closeCharacters).toHaveBeenCalledTimes(closed);
        delete window.matchMedia;
    });

    test('the shell layout pinnedOpen class alone is not a user pin', async () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="right-nav-panel" class="pinnedOpen"></div>');
        await mount();
        rows()[0].click();
        await settle();
        expect(globalThis.SillyBunnyShell.closeCharacters).toHaveBeenCalledTimes(1);
    });

    test.each(['media', 'body'])('%s reduced motion commits and closes instantly without playing motion', async source => {
        window.matchMedia = jest.fn(() => ({ matches: source === 'media' }));
        document.body.classList.toggle('reduced-motion', source === 'body');
        await mount();
        rows()[0].click();
        await settle();
        expect(mounted.section.hidden).toBe(true);
        expect(play).not.toHaveBeenCalled();
        expect(globalThis.SillyBunnyShell.closeCharacters).toHaveBeenCalledTimes(1);
        delete window.matchMedia;
    });

    test('chat and group events update retained rows without rendering or affecting checkboxes', async () => {
        await mount();
        const original = rows();
        model.entities[1].item.active = true;
        printCharacters.mockClear();
        await eventSource.emit(event_types.CHAT_CHANGED);
        expect(rows()).toEqual(original);
        expect(original[1].getAttribute('aria-current')).toBe('true');
        expect(printCharacters).not.toHaveBeenCalled();
        model.entities[1].item.active = false;
        model.entities[2].item.active = true;
        await eventSource.emit(event_types.GROUP_UPDATED);
        expect(original[1].hasAttribute('aria-current')).toBe(false);
        expect(original[2].getAttribute('aria-current')).toBe('true');
        await enterSelection();
        original[0].click();
        expect(original[0].querySelector('.sb-selection-check').checked).toBe(true);
        expect(original[2].getAttribute('aria-current')).toBe('true');
        expect(selectCharacterById).not.toHaveBeenCalled();
        expect(globalThis.SillyBunnyShell.closeCharacters).not.toHaveBeenCalled();
    });

    test('folder headers expand and collapse through click and keyboard without activating chats', async () => {
        const folder = folderStore.createFolder('characters', 'Folder', { expanded: false });
        folderStore.setFolder('characters', ['0.png'], folder.id);
        await mount();
        const header = document.querySelector(`[data-sb-list-key="folder:characters:${folder.id}"]`);
        expect(header.getAttribute('aria-expanded')).toBe('false');
        expect(document.getElementById('CharID0')).toBeNull();
        header.click();
        await settle();
        expect(folderStore.getFolders('characters')[0].expanded).toBe(true);
        expect(header.getAttribute('aria-expanded')).toBe('true');
        expect(document.getElementById('CharID0')).not.toBeNull();
        header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle();
        expect(folderStore.getFolders('characters')[0].expanded).toBe(false);
        expect(selectCharacterById).not.toHaveBeenCalled();
        expect(globalThis.SillyBunnyShell.closeCharacters).not.toHaveBeenCalled();
    });

    test('folder sections mark their start, members and end apart from unfiled rows', async () => {
        const open = folderStore.createFolder('characters', 'Open', { expanded: true });
        const closed = folderStore.createFolder('characters', 'Closed', { expanded: false });
        folderStore.setFolder('characters', ['0.png', '1.png'], open.id);
        await mount();
        const classes = element => ['is-folder-section-start', 'is-folder-member', 'is-folder-section-end']
            .filter(name => element.classList.contains(name));
        const openHeader = document.querySelector(`[data-sb-list-key="folder:characters:${open.id}"]`);
        const closedHeader = document.querySelector(`[data-sb-list-key="folder:characters:${closed.id}"]`);
        expect(classes(openHeader)).toEqual(['is-folder-section-start']);
        expect(classes(document.getElementById('CharID0'))).toEqual(['is-folder-member']);
        expect(classes(document.getElementById('CharID1'))).toEqual(['is-folder-member', 'is-folder-section-end']);
        expect(classes(closedHeader)).toEqual(['is-folder-section-start', 'is-folder-section-end']);
        const unfiled = [...document.querySelectorAll('#rm_print_characters_block > .character_select')]
            .filter(row => !['CharID0', 'CharID1'].includes(row.id));
        expect(unfiled.length).toBeGreaterThan(0);
        for (const row of unfiled) expect(classes(row)).toEqual([]);

        openHeader.click();
        await settle();
        expect(classes(openHeader)).toEqual(['is-folder-section-start', 'is-folder-section-end']);
    });

    test('first reveal scrolls to the current row without focus theft or repeated scrolling', async () => {
        await mount();
        const row = rows()[2];
        row.scrollIntoView = jest.fn();
        model.entities[2].item.active = true;
        const focus = button('more');
        focus.focus();
        mounted.section.hidden = true;
        resize();
        mounted.section.hidden = false;
        resize();
        resize();
        expect(row.scrollIntoView).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(focus);
        mounted.section.hidden = true;
        resize();
        mounted.section.hidden = false;
        resize();
        expect(row.scrollIntoView).toHaveBeenCalledTimes(2);
    });

    test('reveal opens the page containing the current chat, but editor Back keeps its saved origin', async () => {
        model.entities = characters(26);
        model.sourceCount = 26;
        model.entities[24].item.active = true;
        await mount();
        await mounted.revealActiveEntity();
        expect(mounted.captureState().page).toBe(3);
        expect(document.getElementById('CharID24').getAttribute('aria-current')).toBe('true');
        await mounted.restoreState({ query: '', page: 1, scrollTop: 15, focusKey: null });
        await mounted.revealActiveEntity();
        expect(mounted.captureState().page).toBe(1);
        expect(mounted.captureState().scrollTop).toBe(15);
    });
});

describe('Characters/Groups shared selection mode', () => {
    test('row capture toggles without starting a chat; folder headers are inert', async () => {
        const folder = folderStore.createFolder('characters', 'Folder', { expanded: true });
        folderStore.setFolder('characters', ['0.png'], folder.id);
        model.entities[0].item.active = true;
        await mount();
        await enterSelection();
        const row = document.getElementById('CharID0');
        const activation = jest.fn();
        row.addEventListener('click', activation);
        expect(row.querySelector('.ds-entity-row__suffix').inert).toBe(true);
        expect(row.classList.contains('is-selected')).toBe(false);
        expect(document.querySelector(`[data-sb-list-key="folder:characters:${folder.id}"]`).inert).toBe(true);
        row.focus();
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(document.getElementById('CharID2'));
        row.querySelector('.ch_name').click();
        expect(activation).not.toHaveBeenCalled();
        expect(row.querySelector('.sb-selection-check').checked).toBe(true);
        expect(document.querySelector('.sb-selection-title').textContent).toBe('1 selected');
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(row.querySelector('.sb-selection-check').checked).toBe(false);
        expect(activation).not.toHaveBeenCalled();
        document.querySelector('.sb-selection-cancel').click();
        expect(row.querySelector('.ds-entity-row__suffix').inert).toBe(false);
        expect(row.classList.contains('is-selected')).toBe(true);
    });

    test('Shift range, Select all off-page, filtering and page re-renders retain keys', async () => {
        model.entities = characters(26);
        model.entities.push({ type: 'tag', id: 'folder', item: { name: 'Folder' } });
        model.sourceCount = 26;
        await mount();
        await enterSelection();
        rows()[0].click();
        rows()[3].dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true, cancelable: true }));
        expect(document.querySelector('.sb-selection-title').textContent).toBe('4 selected');
        document.querySelector('.sb-selection-select-all').click();
        expect(document.querySelector('.sb-selection-title').textContent).toBe('26 selected');
        await setListPage('characters', 2);
        expect(document.querySelectorAll('.is-selection-selected')).toHaveLength(20);
        model.entities = model.entities.slice(10, 12);
        await mounted.render(model);
        expect(document.querySelector('.sb-selection-title').textContent).toBe('26 selected');
        expect(document.querySelector('.sb-selection-select-all').getAttribute('aria-pressed')).toBe('true');
        characterLibrary.splice(25, 1);
        await mounted.render(model);
        expect(document.querySelector('.sb-selection-title').textContent).toBe('25 selected');
    });

    test('reloads retain avatars rather than reassigned character indices and prune replacements', async () => {
        await mount();
        await enterSelection();
        rows()[1].click();
        rows()[2].click();
        characterLibrary.splice(0, 1);
        characterLibrary.splice(1, 1, { name: 'Replacement', avatar: 'replacement.png' });
        model.entities = characterLibrary.slice(0, 3).map((item, id) => ({ type: 'character', id, item }));
        await mounted.render(model);
        expect(document.querySelector('.sb-selection-title').textContent).toBe('1 selected');
        expect(rows()[0].querySelector('.sb-selection-check').checked).toBe(true);
        expect(rows()[1].querySelector('.sb-selection-check').checked).toBe(false);
        document.querySelector('.sb-selection-action[data-action-id="delete"]').click();
        await settle();
        expect(runBulkAction).toHaveBeenCalledWith('delete', [0]);
    });

    test('bulk actions resolve the current index even if the library changed since rendering', async () => {
        await mount();
        await enterSelection();
        rows()[1].click();
        characterLibrary.splice(0, 1);
        document.querySelector('.sb-selection-action[data-action-id="delete"]').click();
        await settle();
        expect(runBulkAction).toHaveBeenCalledWith('delete', [0]);
    });

    test('bulk actions cannot use the replacement of an avatar removed since rendering', async () => {
        await mount();
        await enterSelection();
        rows()[1].click();
        characterLibrary.splice(1, 1, { name: 'Replacement', avatar: 'replacement.png' });
        document.querySelector('.sb-selection-action[data-action-id="delete"]').click();
        await settle();
        expect(runBulkAction).not.toHaveBeenCalled();
    });

    test('entering and leaving notify overlay state once, including empty selection and destroy', async () => {
        await mount();
        await enterSelection();
        expect(characterGroupOverlay.notifySharedSelectionState.mock.calls).toEqual([['select']]);
        document.querySelector('.sb-selection-cancel').click();
        await settle();
        expect(characterGroupOverlay.notifySharedSelectionState.mock.calls).toEqual([['select'], ['browse']]);
        await enterSelection();
        rows()[0].click();
        rows()[1].click();
        mounted.destroy();
        await settle();
        expect(characterGroupOverlay.notifySharedSelectionState.mock.calls).toEqual([['select'], ['browse'], ['select'], ['browse']]);
    });

    test.each([
        ['x', {}], ['f', { ctrlKey: true }], ['f', { metaKey: true }],
    ])('selection ignores search shortcut %s %j and restores it on exit', async (key, options) => {
        const input = document.getElementById('character_search_bar');
        const upstream = jest.fn();
        input.addEventListener('input', upstream);
        await mount();
        await enterSelection();
        const row = rows()[0];
        row.focus();
        row.dispatchEvent(new KeyboardEvent('keydown', { key, ...options, bubbles: true, cancelable: true }));
        expect(input.value).toBe('');
        expect(document.querySelector('.sb-character-list__search').hidden).toBe(true);
        expect(document.activeElement).toBe(row);
        expect(upstream).not.toHaveBeenCalled();
        document.querySelector('.sb-selection-cancel').click();
        await settle();
        row.dispatchEvent(new KeyboardEvent('keydown', { key, ...options, bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(input);
        expect(document.querySelector('.sb-character-list__search').hidden).toBe(false);
    });

    test.each(['favorite', 'tag', 'duplicate', 'persona', 'delete'])('character %s passes numeric indices and exits after settling', async actionId => {
        await mount();
        await enterSelection();
        rows()[0].click();
        rows()[1].click();
        document.querySelector(`.sb-selection-action[data-action-id="${actionId}"]`).click();
        await settle();
        expect(runBulkAction).toHaveBeenCalledWith(actionId, [0, 1]);
        expect(mounted.section.dataset.selectionMode).toBe('false');
    });

    test('Show More works in selection mode and leaves a keyboard target for Escape', async () => {
        model.entities = characters(11);
        model.sourceCount = 11;
        await mount();
        await enterSelection();
        const more = document.querySelector('.sb-list-show-more__button');
        more.focus();
        more.click();
        await settle();
        expect(rows()).toHaveLength(11);
        expect(document.activeElement).toBe(rows()[10]);
        expect(mounted.section.dataset.selectionMode).toBe('true');
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(mounted.section.dataset.selectionMode).toBe('false');
    });

    test.each(['tag', 'delete'])('group %s passes string ids, including numeric-looking ids', async actionId => {
        model = { ...model, view: 'groups', entities: groupLibrary.map(item => ({ type: 'group', id: item.id, item })) };
        await mount();
        await enterSelection();
        document.querySelector('.sb-selection-select-all').click();
        expect([...document.querySelectorAll('.sb-selection-action')].map(button => button.dataset.actionId)).toEqual(['tag', 'folder', 'delete']);
        document.querySelector(`.sb-selection-action[data-action-id="${actionId}"]`).click();
        await settle();
        expect(runBulkAction).toHaveBeenCalledWith(actionId, ['g', 'group-id', '0123']);
        expect(mounted.section.dataset.selectionMode).toBe('false');
    });

    test('only one action runs at a time, with busy state until completion', async () => {
        let resolve;
        runBulkAction.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        await mount();
        await enterSelection();
        rows()[0].click();
        const actionBar = document.querySelector('.sb-selection-action-bar');
        const favorite = actionBar.querySelector('[data-action-id="favorite"]');
        favorite.click();
        await settle();
        expect(actionBar.inert).toBe(true);
        expect(actionBar.getAttribute('aria-busy')).toBe('true');
        favorite.click();
        await settle();
        expect(runBulkAction).toHaveBeenCalledTimes(1);
        resolve();
        await settle();
        expect(actionBar.inert).toBe(false);
        expect(actionBar.hasAttribute('aria-busy')).toBe(false);
        expect(mounted.section.dataset.selectionMode).toBe('false');
    });

    test('a rejected bulk action reports the error, releases busy state, and retains the selection', async () => {
        globalThis.toastr = { error: jest.fn() };
        runBulkAction.mockRejectedValueOnce(new Error('bulk failed'));
        await mount();
        await enterSelection();
        rows()[0].click();
        document.querySelector('.sb-selection-action[data-action-id="favorite"]').click();
        await settle();
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Please check your browser’s console for details', 'Your favorites could not be updated', { escapeHtml: true });
        expect(document.querySelector('.sb-selection-action-bar').inert).toBe(false);
        expect(document.querySelector('.sb-selection-action-bar').hasAttribute('aria-busy')).toBe(false);
        expect(mounted.section.dataset.selectionMode).toBe('true');
        expect(document.querySelector('.sb-selection-title').textContent).toBe('1 selected');
    });

    test('Escape wins over search, restores focus, and view switches exit selection', async () => {
        await mount();
        const input = document.getElementById('character_search_bar');
        input.value = 'query';
        await mounted.render(model);
        await enterSelection();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(mounted.section.dataset.selectionMode).toBe('false');
        expect(document.activeElement).toBe(button('more'));
        expect(input.value).toBe('query');
        await enterSelection();
        rows()[0].click();
        model = { ...model, view: 'groups', entities: [{ type: 'group', id: 'g', item: groupLibrary[0] }] };
        await mounted.render(model);
        expect(mounted.section.dataset.selectionMode).toBe('false');
        await enterSelection();
        expect([...document.querySelectorAll('.sb-selection-action')].map(button => button.dataset.actionId)).toEqual(['tag', 'folder', 'delete']);
    });

    test('empty and folder-only lists cannot enter selection', async () => {
        model.entities = [{ type: 'tag', id: 'folder', item: { name: 'Folder' } }];
        await mount();
        button('more').click();
        expect(action('Select').disabled).toBe(true);
        action('Select').onSelect();
        await settle();
        expect(mounted.section.dataset.selectionMode).toBe('false');
    });
});
