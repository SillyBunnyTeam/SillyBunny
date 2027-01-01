/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { fileURLToPath } from 'node:url';

import { importTagsModule } from '../../support/util/tags-module-harness.js';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

let menuOptions;
let popoverOptions;
const openActionMenu = jest.fn(options => menuOptions = options);
const closeActionMenu = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({
    getCharacterRowData: character => ({ creatorNotes: character.notes }),
    getGroupRowData: group => ({ memberNamesText: group.names }),
}));
const openPopover = jest.fn(options => { popoverOptions = options; return { close: jest.fn(), get isOpen() { return true; } }; });
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu, openPopover, closeActionMenu, positionPopover: jest.fn(),
}));
const confirmDestructiveAction = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list-state.js', () => ({
    buildGroupMemberIndex: characters => ({ findMember: token => characters.find(character => character.avatar === token || character.name === token), findByAvatar: avatar => characters.find(character => character.avatar === avatar) }),
    resolveGroupRowData: group => ({ memberNamesText: group.names ?? '' }),
}));
let personas = [];
const setPersonasTag = jest.fn(async ([avatarId], tagId, applied) => {
    const persona = personas.find(candidate => candidate.avatarId === avatarId);
    persona.tagIds = applied ? [...persona.tagIds, tagId] : persona.tagIds.filter(id => id !== tagId);
});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-labels.js', () => ({ listTaggablePersonas: () => personas, setPersonasTag }));
const { createTagManager, parseTagName, countLiveTagEntities, updateTagColors, loadTagManagerStyles, loadTagManagerModules, openTagManager, refreshTagManager } = await import('../../../public/scripts/sillybunny-tag-manager.js');
const settle = async () => { for (let index = 0; index < 15; index++) await Promise.resolve(); };
let manager;
let state;
let adapter;
let mobile;
const names = () => [...manager.root.querySelectorAll('.tag_view_item')].map(row => row.id);
const input = id => manager.root.querySelector(`[id="${id}"] .sb-tag-manager__name`);
const key = (node, value, options = {}) => node.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }));

beforeEach(async () => {
    await loadTagManagerModules();
    jest.clearAllMocks();
    menuOptions = null;
    popoverOptions = null;
    personas = [];
    mobile = { matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() };
    window.matchMedia = () => mobile;
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    state = {
        tags: [{ id: 'alpha', name: 'Alpha', color: 'red', sort_order: 0 }, { id: 'beta', name: 'Béta', sort_order: 1 }],
        tagMap: { 'Alice.png': ['alpha', 'alpha'], group: ['alpha'], orphan: ['alpha'] },
        characters: [{ avatar: 'Alice.png' }], groups: [{ id: 'group' }],
        settings: { tag_sort_mode: 'manual', bogus_folders: false, main_text_color: 'white' },
    };
    adapter = {
        getState: () => state, commit: jest.fn(),
        create: jest.fn(name => { const tag = { id: 'new', name }; state.tags.push(tag); return tag; }),
        rename: jest.fn((tag, name) => tag.name = name),
        sort: tags => tags.slice().sort((a, b) => a.sort_order - b.sort_order),
        folderTypes: { NONE: { tooltip: 'No Folder' }, OPEN: { tooltip: 'Open Folder', fa_icon: 'fa-folder-open' }, CLOSED: { tooltip: 'Closed Folder', fa_icon: 'fa-eye-slash' } },
        actions: Object.fromEntries(['backup', 'restore', 'prune', 'delete', 'deleteMany', 'folder', 'color'].map(action => [action, jest.fn()])),
    };
    globalThis.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(async () => {}) };
});

afterEach(() => {
    if (manager) {
        for (const tag of state.tags) { const field = input(tag.id); if (field) field.value = tag.name; }
        manager.close();
    }
    manager = null;
    document.body.replaceChildren();
    delete globalThis.SillyBunnyAssets;
    delete globalThis.$;
    jest.useRealTimers();
});

function mount() {
    manager = createTagManager(adapter);
    manager.show();
    return manager;
}

describe('tag manager model', () => {
    test('trims names; rejects empty, case and accent duplicates except self', () => {
        expect(parseTagName('  New  ', state.tags)).toEqual({ ok: true, name: 'New' });
        expect(parseTagName(' \n ', state.tags)).toEqual({ ok: false, error: 'Enter a name.' });
        expect(parseTagName('alpha', state.tags)).toEqual({ ok: false, error: 'That name is already in use.' });
        expect(parseTagName('BETA', state.tags).ok).toBe(false);
        expect(parseTagName('Alpha', state.tags, 'alpha').ok).toBe(true);
    });

    test('counts unique live character/group keys, not duplicate assignments, entities or orphans', () => {
        state.characters.push({ avatar: 'Alice.png' }, { avatar: 'Bob.png' });
        state.groups.push({ id: 'group' });
        state.tagMap['Bob.png'] = null;
        expect([...countLiveTagEntities(state.tagMap, state.characters, state.groups)]).toEqual([['alpha', 2]]);
    });

    test('F6 updates every chip and dot token immediately, including resets and folder avatars', () => {
        document.body.innerHTML = '<div class="ds-tag-chips"><span class="tag" id="alpha"></span></div><i data-sb-tag-id="alpha"></i><div class="bogus_folder_select" tagid="alpha"><span class="avatar"></span></div><span class="tag" id="beta"></span>';
        const tag = { id: 'alpha', color: 'rgb(1, 2, 3)', color2: 'rgb(4, 5, 6)' };
        updateTagColors(tag);
        for (const node of document.querySelectorAll('[id="alpha"], [data-sb-tag-id="alpha"], [tagid="alpha"]')) {
            expect(node.style.getPropertyValue('--sb-tag-color')).toBe(tag.color);
            expect(node.style.getPropertyValue('--sb-tag-color2')).toBe(tag.color2);
        }
        expect(document.querySelector('.avatar').style.backgroundColor).toBe(tag.color);
        expect(document.querySelector('[id="beta"]').style.cssText).toBe('');
        updateTagColors({ ...tag, color: '', color2: '' });
        expect(document.querySelector('.tag').style.getPropertyValue('--sb-tag-color')).toBe('var(--sb-muted-fg)');
    });
});

describe('tag manager interactions', () => {
    test('the members page shows the character notes and group member names', () => {
        state.characters[0].notes = 'Navigator';
        state.groups[0].names = 'Alice, Bob';
        mount();
        manager.root.querySelector('.tag_view_item').click();
        const subtitles = manager.root.querySelectorAll('.sb-tag-manager__members .ds-entity-row__subtitle');
        expect([...subtitles].map(node => node.textContent)).toEqual(['Navigator', 'Alice, Bob']);
    });

    test('personas count as entries and are members, which are taken out of and put back in through their own record', async () => {
        // The file of a persona can have the name of a character's.
        personas = [{ avatarId: 'Alice.png', name: 'Me', subtitle: 'A baker', avatar: { src: '/me.png', alt: '' }, tagIds: ['alpha'] }];
        adapter.actions.addMember = jest.fn();
        adapter.actions.removeMember = jest.fn();
        mount();
        expect(manager.root.querySelector('[id="alpha"] .tag_view_counter_value').textContent).toBe('3');
        manager.root.querySelector('.tag_view_item').click();
        const members = () => [...manager.root.querySelectorAll('.sb-tag-manager__members .ds-entity-row__title')].map(node => node.textContent);
        expect(members()).toEqual(['Alice.png', 'group', 'Me']);
        [...manager.root.querySelectorAll('.sb-tag-manager__member-remove')].at(-1).click();
        await settle();
        expect(setPersonasTag).toHaveBeenCalledWith(['Alice.png'], 'alpha', false);
        expect(adapter.actions.removeMember).not.toHaveBeenCalled();
        expect(members()).toEqual(['Alice.png', 'group']);
        expect(adapter.commit).toHaveBeenCalledTimes(1);
    });

    test('does not save while typing; commits trimmed value once on Enter, not again on blur', () => {
        mount();
        const field = input('alpha');
        field.value = '  Renamed  ';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        expect(state.tags[0].name).toBe('Alpha');
        expect(adapter.commit).not.toHaveBeenCalled();
        key(field, 'Enter');
        field.dispatchEvent(new Event('blur'));
        expect(state.tags[0].name).toBe('Renamed');
        expect(field.value).toBe('Renamed');
        expect(adapter.commit).toHaveBeenCalledTimes(1);
    });

    test('keeps an invalid value with inline error and vetoes close, returning focus', () => {
        mount();
        const field = input('alpha');
        field.value = 'beta';
        field.dispatchEvent(new Event('blur'));
        manager.root.querySelector('.sb-dialog__close').focus();
        expect(manager.close()).toBe(false);
        expect(field.value).toBe('beta');
        expect(field.getAttribute('aria-invalid')).toBe('true');
        expect(field.getAttribute('aria-describedby')).toBe(field.nextElementSibling.id);
        expect(document.activeElement).toBe(field);
        expect(manager.host.open).toBe(true);
        expect(adapter.commit).not.toHaveBeenCalled();
    });

    test('Escape reverts an invalid pending rename without saving or closing the dialog', () => {
        mount();
        const field = input('alpha');
        field.value = '';
        key(field, 'Enter');
        key(field, 'Escape');
        expect(field.value).toBe('Alpha');
        expect(field.getAttribute('aria-invalid')).toBe('false');
        expect(adapter.commit).not.toHaveBeenCalled();
        expect(manager.host.open).toBe(true);
    });

    test('a valid pending rename commits before closing', async () => {
        mount();
        input('alpha').value = 'Final';
        expect(manager.close()).toBe(true);
        await manager.closed;
        expect(state.tags[0].name).toBe('Final');
        expect(adapter.commit).toHaveBeenCalledTimes(1);
        expect(manager.host.isConnected).toBe(false);
    });

    test('mobile scrim taps do not close the sheet', () => {
        mobile.matches = true;
        mount();
        input('alpha').value = ' ';
        manager.host.querySelector('.sb-dialog-scrim').click();
        expect(manager.host.open).toBe(true);
        expect(input('alpha').getAttribute('aria-invalid')).toBe(null);
    });

    test.each(['cancel', 'button', 'drag'])('mobile %s close route vetoes invalid pending names', route => {
        mobile.matches = true;
        mount();
        input('alpha').value = ' ';
        if (route === 'cancel') manager.host.dispatchEvent(new Event('cancel', { cancelable: true }));
        if (route === 'button') manager.root.querySelector('.sb-dialog__close').click();
        if (route === 'drag') {
            const handle = manager.root.querySelector('.sb-dialog__handle');
            handle.dispatchEvent(new MouseEvent('pointerdown', { clientY: 5, bubbles: true }));
            handle.dispatchEvent(new MouseEvent('pointerup', { clientY: 150, bubbles: true }));
        }
        expect(manager.host.open).toBe(true);
        expect(input('alpha').getAttribute('aria-invalid')).toBe('true');
    });

    test('creation stays disabled until a valid name and rejects duplicates', () => {
        mount();
        manager.root.querySelector('.sb-tag-manager__add').click();
        const field = popoverOptions.content.querySelector('input');
        const create = popoverOptions.content.querySelector('button');
        expect(create.disabled).toBe(true);
        field.value = 'New tag';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        expect(adapter.create).not.toHaveBeenCalled();
        key(field, 'Enter', { isComposing: true });
        key(field, 'Enter', { keyCode: 229 });
        expect(adapter.create).not.toHaveBeenCalled();
        key(field, 'Enter');
        expect(adapter.create).toHaveBeenCalledWith('New tag');
        expect(input('new').value).toBe('New tag');
        manager.root.querySelector('.sb-tag-manager__add').click();
        const duplicate = popoverOptions.content.querySelector('input');
        const duplicateButton = popoverOptions.content.querySelector('button');
        duplicate.value = 'alpha';
        duplicate.dispatchEvent(new Event('input', { bubbles: true }));
        expect(duplicateButton.disabled).toBe(true);
        expect(adapter.create).toHaveBeenCalledTimes(1);
    });

    test('the header plus opens a labelled name popover', () => {
        mount();
        const add = manager.root.querySelector('.sb-tag-manager__add');
        expect(add.getAttribute('aria-label')).toBe('Create a New Tag');
        add.click();
        const field = popoverOptions.content.querySelector('input');
        expect(field.placeholder).toBe('');
        expect(popoverOptions.titleInput).toBe(field);
        expect(popoverOptions.titleLabel.textContent).toBe('Create a New Tag');
        expect(popoverOptions.content.querySelector('strong').textContent).toBe('Create a New Tag');
    });

    test.each(['alphabetical', 'by_entries'])('dragging from %s keeps the grip and switches to manual ordering', mode => {
        state.settings.tag_sort_mode = mode;
        const sortable = jest.fn();
        globalThis.$ = Object.assign(() => ({ sortable }), { fn: { sortable() {} } });
        mount();
        expect(manager.root.querySelector('.drag-handle').hidden).toBe(false);
        const options = sortable.mock.calls[0][0];
        expect(options.disabled).toBe(false);
        options.start();
        const list = manager.root.querySelector('.tag_view_list_tags');
        list.insertBefore(list.lastElementChild, list.firstElementChild);
        options.update();
        options.stop();
        expect(state.settings.tag_sort_mode).toBe('manual');
        expect(names()).toEqual(['beta', 'alpha']);
        expect(adapter.commit).toHaveBeenCalledTimes(1);
    });

    test('legacy tag-folder controls are absent from the manager', async () => {
        mount();
        expect(manager.root.querySelector('.sb-tag-manager__folder')).toBeNull();
        manager.root.querySelector('.sb-dialog__menu').click();
        expect(menuOptions.sections.flatMap(section => section.items).some(item => item.label === 'Tags as Folders')).toBe(false);
    });

    test.each(['Backup', 'Restore', 'Prune'])('%s routes to its upstream handler', async label => {
        mount();
        manager.root.querySelector('.sb-dialog__menu').click();
        menuOptions.sections.flatMap(section => section.items).find(item => item.label === label).onSelect();
        await settle();
        expect(adapter.actions[label.toLowerCase()]).toHaveBeenCalledTimes(1);
    });

    test('row menu routes delete and colour actions, and manual moves are keyboard alternatives', async () => {
        mount();
        const row = manager.root.querySelector('[id="alpha"]');
        expect(manager.root.querySelectorAll('toolcool-color-picker')).toHaveLength(0);
        row.querySelector('.sb-tag-manager__row-menu').click();
        let items = menuOptions.sections.flatMap(section => section.items);
        expect(items.some(item => item.label === 'Move Up')).toBe(false);
        expect(items.filter(item => item.data?.sbReorder).map(item => item.data.sbReorder)).toEqual(['down']);
        items.find(item => item.label === 'Move Down').onSelect();
        await settle();
        expect(names()).toEqual(['beta', 'alpha']);
        expect(document.querySelector('.sb-reorder-status').textContent).toBe('Moved Alpha to position 2 of 2');
        items.find(item => item.label === 'Delete').onSelect();
        await settle();
        expect(adapter.actions.delete).toHaveBeenCalledWith(row);
        expect(items[0].label).toBe('Select');
        items.find(item => item.label === 'Background Color').onSelect();
        await settle();
        const picker = row.querySelector('toolcool-color-picker');
        expect(manager.root.querySelectorAll('toolcool-color-picker')).toHaveLength(1);
        expect(picker.parentElement.hidden).toBe(false);
        picker.dispatchEvent(new CustomEvent('change', { detail: { rgba: 'red' } }));
        expect(adapter.actions.color).toHaveBeenCalledWith(expect.any(CustomEvent), 'color');
        state.settings.tag_sort_mode = 'alphabetical';
        row.querySelector('.sb-tag-manager__row-menu').click();
        items = menuOptions.sections.flatMap(section => section.items);
        expect(items.some(item => item.data?.sbReorder)).toBe(false);
    });

    test('external reprint reconciles counts, colour and rows while preserving focus and scroll', () => {
        mount();
        const field = input('alpha');
        field.focus();
        field.value = 'Pending';
        const scroller = manager.root.querySelector('.sb-dialog__body');
        scroller.scrollTop = 100;
        state.tagMap['Alice.png'].push('beta');
        state.tags[0].color = 'blue';
        state.tags.push({ id: 'external', name: 'External', sort_order: 2 });
        manager.refresh();
        expect(input('alpha')).toBe(field);
        expect(field.value).toBe('Pending');
        expect(document.activeElement).toBe(field);
        expect(scroller.scrollTop).toBe(100);
        expect(names()).toContain('external');
        expect(manager.root.querySelector('[id="beta"] .tag_view_counter_value').textContent).toBe('1');
        expect(manager.root.querySelector('[id="external"] .ds-entity-row__subtitle').textContent).toBe('0\u00a0entries');
        expect(manager.root.querySelector('[data-sb-tag-id="alpha"]').style.getPropertyValue('--sb-tag-color')).toBe('blue');
        expect(adapter.commit).not.toHaveBeenCalled();
    });

    test('a reconciliation-induced blur neither commits nor replaces the focused draft or selection', () => {
        mount();
        const field = input('beta');
        field.focus();
        field.value = 'Pending rename';
        field.setSelectionRange(1, 5, 'backward');
        const list = manager.root.querySelector('.tag_view_list_tags');
        const insertBefore = list.insertBefore.bind(list);
        jest.spyOn(list, 'insertBefore').mockImplementation((node, cursor) => {
            if (node.contains(field)) field.blur();
            return insertBefore(node, cursor);
        });
        state.tags[1].sort_order = -1;
        manager.refresh();
        expect(names()).toEqual(['beta', 'alpha']);
        expect(field.value).toBe('Pending rename');
        expect(document.activeElement).toBe(field);
        expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([1, 5, 'backward']);
        expect(state.tags[1].name).toBe('Béta');
        expect(adapter.rename).not.toHaveBeenCalled();
        expect(adapter.commit).not.toHaveBeenCalled();
    });

    test('restore replacement with the same id edits the live object, not the stale row closure', () => {
        mount();
        const original = state.tags[0];
        state.tags[0] = { ...original, name: 'Restored' };
        manager.refresh();
        const field = input('alpha');
        expect(field.value).toBe('Restored');
        field.value = 'Live rename';
        key(field, 'Enter');
        expect(state.tags[0].name).toBe('Live rename');
        expect(original.name).toBe('Alpha');
        field.value = 'draft';
        key(field, 'Escape');
        expect(field.value).toBe('Live rename');
    });

    test('closing reveals a hidden invalid pending field before returning focus', () => {
        jest.useFakeTimers();
        mount();
        const field = input('alpha');
        field.value = ' ';
        key(field, 'Enter');
        const search = manager.root.querySelector('.sb-dialog__search-input');
        search.value = 'beta';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        expect(field.closest('.tag_view_item').hidden).toBe(true);
        expect(manager.close()).toBe(false);
        expect(field.closest('.tag_view_item').hidden).toBe(false);
        expect(document.activeElement).toBe(field);
    });

    test('search uses the shared debounce, drops rows that do not match and retains a pending field', () => {
        jest.useFakeTimers();
        mount();
        const search = manager.root.querySelector('.sb-dialog__search-input');
        manager.root.querySelector('.sb-dialog__search-toggle').click();
        search.value = 'alpha';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        expect(manager.root.querySelector('[id="beta"]')).toBeNull();
        expect(manager.root.querySelector('[id="alpha"]').hidden).toBe(false);
        key(search, 'Escape');
        expect(manager.root.querySelector('.sb-dialog__search').hidden).toBe(false);
        expect(search.value).toBe('');
        expect(manager.root.querySelector('[id="beta"]').hidden).toBe(false);
        const pending = input('beta');
        pending.value = ' ';
        key(pending, 'Enter');
        search.value = 'alpha';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        expect(input('beta')).toBe(pending);
        expect(pending.closest('.tag_view_item').hidden).toBe(true);
    });

    test('failed deferred styles remove only failed links and permit a retry', async () => {
        globalThis.SillyBunnyAssets.loadStylesheetAsync.mockImplementation((href, { id }) => {
            const link = document.createElement('link');
            link.id = id;
            document.head.append(link);
            return id === 'deferred-tag-manager-css' ? Promise.reject(new Error('offline')) : Promise.resolve();
        });
        await expect(loadTagManagerStyles()).rejects.toThrow('offline');
        expect(document.getElementById('deferred-tag-manager-css')).toBeNull();
        globalThis.SillyBunnyAssets.loadStylesheetAsync.mockResolvedValue();
        await expect(loadTagManagerStyles()).resolves.toBeUndefined();
        document.head.querySelectorAll('link').forEach(link => link.remove());
    });

    test('the singleton reprint entry coalesces refreshes of an open manager', async () => {
        const opening = openTagManager(adapter);
        // Both lazy modules load before the first render, which takes a macrotask.
        await new Promise(resolve => setTimeout(resolve, 0));
        await settle();
        const sort = jest.spyOn(adapter, 'sort');
        state.tags.push({ id: 'external', name: 'External' });
        refreshTagManager();
        refreshTagManager();
        refreshTagManager();
        expect(sort).not.toHaveBeenCalled();
        await settle();
        expect(sort).toHaveBeenCalledTimes(1);
        expect(document.querySelector('[id="external"]')).not.toBeNull();
        document.querySelector('.sb-dialog__close').click();
        await opening;
    });
});

describe('tag manager batches, counts and refresh cost', () => {
    const fill = total => {
        state.tags = Array.from({ length: total }, (_, index) => ({ id: `t${index}`, name: `Tag ${String(index).padStart(3, '0')}`, sort_order: index }));
        state.tagMap = {};
    };
    const showMore = () => manager.root.querySelector('.sb-list-show-more__button');

    test('mounts one batch of 50 and Show More loads the next', async () => {
        fill(120);
        mount();
        expect(names()).toHaveLength(50);
        expect(manager.root.querySelector('.ds-entity-list__footer').hidden).toBe(false);
        showMore().click();
        await settle();
        expect(names()).toHaveLength(100);
        showMore().click();
        await settle();
        expect(names()).toHaveLength(120);
        expect(manager.root.querySelector('.ds-entity-list__footer').hidden).toBe(true);
    });

    test('the Show More and selection-mode modules load when the dialog opens, not at startup', async () => {
        const realShowMore = await import('../../../public/scripts/sillybunny-editor/list-show-more.js');
        const realSelectionMode = await import('../../../public/scripts/sillybunny-editor/selection-mode.js');
        let showMoreLoaded = 0;
        let selectionModeLoaded = 0;
        try {
            jest.resetModules();
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-show-more.js'), () => {
                showMoreLoaded += 1;
                return realShowMore;
            });
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/selection-mode.js'), () => {
                selectionModeLoaded += 1;
                return realSelectionMode;
            });

            const freshManager = await import('../../../public/scripts/sillybunny-tag-manager.js');
            expect(showMoreLoaded).toBe(0);
            expect(selectionModeLoaded).toBe(0);

            await freshManager.loadTagManagerModules();
            expect(showMoreLoaded).toBe(1);
            expect(selectionModeLoaded).toBe(1);
        } finally {
            // Restore real modules so subsequent tests use the uninstrumented implementations.
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-show-more.js'), () => realShowMore);
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/selection-mode.js'), () => realSelectionMode);
        }
    });

    test('rows sit in the rows container and the footer sits in the box', () => {
        fill(60);
        mount();
        const box = manager.root.querySelector('.sb-tag-manager__list');
        expect(box.classList.contains('ds-entity-list')).toBe(true);
        expect(box.classList.contains('ds-pref-group')).toBe(false);
        expect([...box.children].map(node => node.className)).toEqual(['ds-entity-list__rows tag_view_list_tags', 'ds-entity-list__footer']);
        expect(manager.root.querySelector('.tag_view_list_tags > .tag_view_item')).not.toBeNull();
        expect(manager.root.querySelector('.tag_view_item .menu_button')).toBeNull();
        expect(manager.root.querySelector('.sb-tag-manager__row-menu').classList.contains('ds-entity-row__button')).toBe(true);
    });

    test('a search filters the whole collection before the batch limit applies', () => {
        jest.useFakeTimers();
        fill(120);
        state.tags[110].name = 'Needle';
        mount();
        expect(manager.root.querySelector('[id="t110"]')).toBeNull();
        const search = manager.root.querySelector('.sb-dialog__search-input');
        manager.root.querySelector('.sb-dialog__search-toggle').click();
        search.value = 'needle';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        expect(names()).toEqual(['t110']);
        expect(manager.root.querySelector('.ds-entity-list__footer').hidden).toBe(true);
    });

    test('a created tag and a moved tag are revealed with their batch', () => {
        fill(120);
        mount();
        manager.root.querySelector('.sb-tag-manager__add').click();
        const field = popoverOptions.content.querySelector('input');
        field.value = 'Zzz new';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        adapter.create.mockImplementationOnce(name => { const tag = { id: 'new', name, sort_order: 500 }; state.tags.push(tag); return tag; });
        key(field, 'Enter');
        expect(input('new')).not.toBeNull();
        expect(names()).toHaveLength(121);
    });

    test('a move across the batch edge keeps the moved tag on screen', () => {
        fill(120);
        mount();
        const row = manager.root.querySelector('[id="t49"]');
        row.querySelector('.sb-tag-manager__row-menu').click();
        menuOptions.sections.flatMap(section => section.items).find(item => item.label === 'Move Down').onSelect();
        return settle().then(() => {
            expect(input('t49')).not.toBeNull();
            expect(names()).toHaveLength(100);
        });
    });

    test('dragging with unloaded rows keeps their order after the loaded rows', () => {
        fill(120);
        const sortable = jest.fn();
        globalThis.$ = Object.assign(() => ({ sortable }), { fn: { sortable() {} } });
        mount();
        const options = sortable.mock.calls[0][0];
        options.start();
        const list = manager.root.querySelector('.tag_view_list_tags');
        list.insertBefore(list.lastElementChild, list.firstElementChild);
        options.update();
        options.stop();
        const order = adapter.sort(state.tags).map(tag => tag.id);
        expect(order.slice(0, 3)).toEqual(['t49', 't0', 't1']);
        expect(order.slice(50)).toEqual(Array.from({ length: 70 }, (_, index) => `t${index + 50}`));
    });

    test('the entries label is singular for exactly one entry', () => {
        state.tagMap = { 'Alice.png': ['alpha', 'beta'], group: ['beta'] };
        mount();
        const label = id => manager.root.querySelector(`[id="${id}"] .ds-entity-row__subtitle`);
        expect(label('alpha').textContent).toBe('1\u00a0entry');
        expect(label('alpha').querySelector('[data-i18n]')).toBeNull();
        expect(label('beta').textContent).toBe('2\u00a0entries');
        expect(label('beta').querySelector('[data-i18n="tag_entries"]')).not.toBeNull();
        state.tagMap = { 'Alice.png': ['beta', 'alpha'], group: ['alpha'] };
        manager.refresh();
        expect(label('alpha').textContent).toBe('2\u00a0entries');
        expect(label('alpha').querySelector('[data-i18n="tag_entries"]')).not.toBeNull();
        expect(label('beta').textContent).toBe('1\u00a0entry');
    });

    test('an unchanged state skips the reconcile pass and a changed one runs it', () => {
        mount();
        const row = manager.root.querySelector('[id="alpha"]');
        row.hidden = true;
        manager.refresh();
        expect(row.hidden).toBe(true);
        state.tags[0].name = 'Alpha 2';
        manager.refresh();
        expect(row.hidden).toBe(false);
        expect(input('alpha').value).toBe('Alpha 2');
    });

    test('the empty page offers New and opens the create popover', () => {
        state.tags = [];
        mount();
        const action = manager.root.querySelector('.sb-tag-manager__empty .sb-status-page__action');
        expect(action.textContent).toBe('New');
        action.click();
        expect(popoverOptions.title).toBe('Create a New Tag');
    });

    test('a search without a match offers no action', () => {
        jest.useFakeTimers();
        mount();
        const search = manager.root.querySelector('.sb-dialog__search-input');
        manager.root.querySelector('.sb-dialog__search-toggle').click();
        search.value = 'zzz';
        search.dispatchEvent(new Event('input'));
        jest.advanceTimersByTime(300);
        expect(manager.root.querySelector('.sb-tag-manager__empty .sb-status-page__title').textContent).toBe('No Results Found');
        expect(manager.root.querySelector('.sb-tag-manager__empty .sb-status-page__action')).toBeNull();
    });
});

describe('tag manager sort in the header', () => {
    test('the sort button precedes the header menu, which keeps no duplicate sort', () => {
        mount();
        const sort = manager.root.querySelector('.sb-tag-manager__sort');
        const bar = manager.root.querySelector('.sb-dialog__search');
        expect(bar.contains(sort)).toBe(false);
        expect(sort.nextElementSibling).toBe(manager.root.querySelector('.sb-dialog__menu'));
        manager.root.querySelector('.sb-dialog__menu').click();
        const header = menuOptions.sections.flatMap(section => section.items);
        expect(header.map(item => item.label)).toEqual(['Select', 'Backup', 'Restore', 'Prune']);
        sort.click();
        expect(menuOptions.title).toBe('Sort');
        expect(menuOptions.sections[0].title).toBe('Sort mode');
        expect(menuOptions.sections[0].items.filter(item => item.checked).map(item => item.label)).toEqual(['Manual (Drag & Drop)']);
    });

    test('choosing a sort mode presses only the sort button, and manual releases it', async () => {
        mount();
        const sort = manager.root.querySelector('.sb-tag-manager__sort');
        const toggle = manager.root.querySelector('.sb-dialog__search-toggle');
        expect([sort.getAttribute('aria-pressed'), toggle.getAttribute('aria-pressed')]).toEqual(['false', 'false']);
        sort.click();
        menuOptions.sections[0].items.find(item => item.label === 'Alphabetical (A-Z)').onSelect();
        await settle();
        expect(state.settings.tag_sort_mode).toBe('alphabetical');
        expect([sort.getAttribute('aria-pressed'), toggle.getAttribute('aria-pressed')]).toEqual(['true', 'false']);
        sort.click();
        menuOptions.sections[0].items.find(item => item.label === 'Manual (Drag & Drop)').onSelect();
        await settle();
        expect([sort.getAttribute('aria-pressed'), toggle.getAttribute('aria-pressed')]).toEqual(['false', 'false']);
    });
});

describe('tag manager selection mode', () => {
    const checks = () => [...manager.root.querySelectorAll('.tag_view_item > .sb-selection-check')];
    const deleteButton = () => manager.root.querySelector('.sb-tag-manager__selection-bar [data-action-id="delete"]');

    async function enter() {
        manager.root.querySelector('.sb-dialog__menu').click();
        menuOptions.sections.flatMap(section => section.items).find(item => item.label === 'Select').onSelect();
        await settle();
    }

    test('the header menu starts it, and the rows lose their name fields and buttons', async () => {
        mount();
        await enter();
        expect(manager.root.dataset.selectionMode).toBe('true');
        expect(manager.root.querySelector('.sb-dialog__selection-cancel')).not.toBeNull();
        expect(input('alpha').inert).toBe(true);
        expect([...manager.root.querySelectorAll('.tag_view_item .ds-entity-row__suffix')].every(node => node.inert)).toBe(true);
        expect([...manager.root.querySelectorAll('.sb-tag-manager__selection-bar [data-action-id]')].map(node => node.dataset.actionId)).toEqual(['delete']);
        manager.root.querySelector('.sb-dialog__selection-cancel').click();
        expect(manager.root.dataset.selectionMode).toBe('false');
        expect(input('alpha').inert).toBe(false);
    });

    test('Delete confirms once with the count, then hands the selected ids to the adapter and leaves selection', async () => {
        mount();
        await enter();
        checks().forEach(check => check.click());
        deleteButton().click();
        await settle();
        expect(confirmDestructiveAction).toHaveBeenCalledTimes(1);
        expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete 2 tags? This cannot be undone.', confirmLabel: 'Delete' });
        expect(adapter.actions.deleteMany).toHaveBeenCalledWith(['alpha', 'beta']);
        expect(manager.root.dataset.selectionMode).toBe('false');
    });

    test('Show More keeps every tag that Select All took, also those that are not drawn yet', async () => {
        state.tags = Array.from({ length: 160 }, (_, index) => ({ id: `t${index}`, name: `Tag ${index}`, sort_order: index }));
        mount();
        await enter();
        const title = () => manager.root.querySelector('.sb-dialog__selection-title').textContent;
        manager.root.querySelector('.sb-dialog__selection-select-all').click();
        expect(title()).toBe('160 selected');

        manager.root.querySelector('.sb-list-show-more__button').click();
        await settle();

        expect(title()).toBe('160 selected');
    });

    test('declining the confirmation deletes nothing and keeps the selection', async () => {
        mount();
        await enter();
        confirmDestructiveAction.mockResolvedValueOnce(false);
        checks()[0].click();
        deleteButton().click();
        await settle();
        expect(adapter.actions.deleteMany).not.toHaveBeenCalled();
        expect(manager.root.dataset.selectionMode).toBe('true');
    });
});

describe('tag manager upstream bridge', () => {
    test('the upstream bridge keeps all callers on one opener and preserves delete/merge tag-map paths', async () => {
        document.body.innerHTML = `
            <div id="tag_template"><span class="tag"><span class="tag_name"></span><span class="tag_remove"></span></span></div>
            <div id="bogus_folder_template"><div class="bogus_folder_select"><span class="avatar"></span></div></div>
            <div id="tag_view_template"><div class="tag_view_item"><span class="tag_view_name"></span></div></div>
            <button class="tags_view"></button>
            <input id="tag_view_restore_input" type="file" />
            <div id="rm_characters_block"><div class="rm_tag_filter"></div></div>
        `;
        let mergeTarget = '';
        const { tagsModule, $, mocks, state: app } = await importTagsModule({
            characters: [{ avatar: 'Alice.png', name: 'Alice' }, { avatar: 'Bob.png', name: 'Bob' }],
            dialog: {
                openAlert: jest.fn(async ({ bodyNode }) => {
                    const select = bodyNode.querySelector('#merge_tag_select');
                    if (select) {
                        select.value = mergeTarget;
                    }
                    return 'delete';
                }),
            },
        });
        tagsModule.loadTagsSettings({
            tags: [
                { id: 'alpha', name: 'Alpha', color: '', color2: '', folder_type: 'NONE', sort_order: 0 },
                { id: 'beta', name: 'Beta', color: '', color2: '', folder_type: 'NONE', sort_order: 1 },
                { id: 'gamma', name: 'Gamma', color: '', color2: '', folder_type: 'NONE', sort_order: 2 },
                { id: 'unused', name: 'Unused', color: '', color2: '', folder_type: 'NONE', sort_order: 3 },
            ],
            tag_map: {
                'Alice.png': ['alpha', 'gamma'],
                'Bob.png': ['alpha'],
                'orphan.png': ['beta'],
            },
        });
        app.power_user.personas = { 'me.png': 'Me', 'you.png': 'You', 'plain.png': 'Plain' };
        const personaTags = app.power_user.persona_descriptions = { 'me.png': { tags: ['personaOnly', 'alpha'] }, 'you.png': { tags: ['alpha', 'beta'] }, 'plain.png': {} };
        tagsModule.tags.push({ id: 'personaOnly', name: 'Persona only', color: '', color2: '', folder_type: 'NONE', sort_order: 4 });
        tagsModule.initTags();

        $('.tags_view').trigger('click');
        await settle();
        expect(mocks.openTagManager).toHaveBeenCalledTimes(1);
        const passedAdapter = mocks.openTagManager.mock.calls[0][0];

        tagsModule.printTagFilters(tagsModule.tag_filter_type.character_list);
        const manageChip = document.querySelector('#rm_characters_block .rm_tag_filter .tag.manageTags');
        expect(manageChip).not.toBeNull();
        expect(manageChip.id).toBe('2');
        $(manageChip).trigger('click');
        await settle();
        expect(mocks.openTagManager).toHaveBeenCalledTimes(2);

        passedAdapter.actions.backup();
        expect(mocks.utils.download).toHaveBeenCalledTimes(1);

        const restoreClicks = jest.fn();
        document.getElementById('tag_view_restore_input').addEventListener('click', restoreClicks);
        passedAdapter.actions.restore();
        expect(restoreClicks).toHaveBeenCalledTimes(1);

        await passedAdapter.actions.prune();
        expect(mocks.Popup.show.confirm).toHaveBeenCalled();
        expect(tagsModule.tags.map(tag => tag.id)).not.toContain('unused');
        expect(tagsModule.tag_map).not.toHaveProperty('orphan.png');
        expect(tagsModule.tags.map(tag => tag.id)).toContain('personaOnly');

        const gammaRow = document.createElement('div');
        gammaRow.className = 'tag_view_item';
        gammaRow.id = 'gamma';
        passedAdapter.actions.folder(gammaRow);
        expect(tagsModule.tags.find(tag => tag.id === 'gamma').folder_type).not.toBe('NONE');

        mergeTarget = 'beta';
        const alphaRow = document.createElement('div');
        alphaRow.className = 'tag_view_item';
        alphaRow.id = 'alpha';
        await passedAdapter.actions.delete(alphaRow);
        expect(tagsModule.tags.map(tag => tag.id)).toEqual(['beta', 'gamma', 'personaOnly']);
        expect(personaTags).toEqual({ 'me.png': { tags: ['personaOnly', 'beta'] }, 'you.png': { tags: ['beta'] }, 'plain.png': {} });
        expect(tagsModule.tag_map['Alice.png']).toEqual(['gamma', 'beta']);
        expect(tagsModule.tag_map['Bob.png']).toEqual(['beta']);

        mergeTarget = '';
        await passedAdapter.actions.delete(gammaRow);
        expect(tagsModule.tags.map(tag => tag.id)).toEqual(['beta', 'personaOnly']);
        expect(tagsModule.tag_map['Alice.png']).toEqual(['beta']);
        expect(tagsModule.tag_map['Bob.png']).toEqual(['beta']);
    });

    test('Restore over a tag with another id moves the personas that have it to the new id', async () => {
        document.body.innerHTML = '<button class="tags_view"></button><input id="tag_view_restore_input" type="file" />';
        const { tagsModule, $, mocks, state: app } = await importTagsModule();
        app.power_user.persona_descriptions = { 'me.png': { tags: ['old-hero', 'noir'] } };
        tagsModule.loadTagsSettings({ tags: [{ id: 'old-hero', name: 'Hero' }, { id: 'noir', name: 'Noir' }], tag_map: {} });
        tagsModule.initTags();
        $('.tags_view').trigger('click');
        await settle();
        mocks.utils.parseJsonFile.mockResolvedValueOnce({ tags: [{ id: 'new-hero', name: 'Hero' }], tag_map: {} });
        mocks.openTagManager.mock.calls[0][0].actions.restore();
        const input = document.getElementById('tag_view_restore_input');
        Object.defineProperty(input, 'files', { value: [{}] });
        input.dispatchEvent(new Event('change'));
        await settle();
        expect(tagsModule.tags.map(tag => tag.id).sort()).toEqual(['new-hero', 'noir']);
        expect(app.power_user.persona_descriptions['me.png'].tags).toEqual(['new-hero', 'noir']);
    });
});
