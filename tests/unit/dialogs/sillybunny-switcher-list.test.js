/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { buildSections } from '../../../public/scripts/sillybunny-switcher/model.js';

const pub = path => fileURLToPath(new URL(`../../../public/scripts/${path}`, import.meta.url));
let items = [];
let folders = [];
const setFolderExpanded = jest.fn((view, id, expanded) => { folders = folders.map(folder => folder.id === id ? { ...folder, expanded } : folder); });
const names = { personas: 'Personas', characters: 'Characters', groups: 'Groups' };

await jest.unstable_mockModule(pub('i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('sillybunny-folders.js'), () => ({ setFolderExpanded }));
await jest.unstable_mockModule(pub('sillybunny-switcher/library.js'), () => ({
    switcherViews: () => Object.fromEntries(Object.entries(names).map(([view, label]) => [view, { label, searchLabel: `Search ${label}`, placeholder: 'Search…', emptyTitle: `No ${label}` }])),
    readSections: view => buildSections({ items, folders, favoritesTitle: 'Favorites', restTitle: names[view] }),
}));
const { createSwitcherList } = await import(pub('sillybunny-switcher/list.js'));

const item = (id, extra = {}) => ({ kind: 'personas', id, label: id, subtitle: '', favorite: false, current: false, folderId: null, avatar: () => document.createElement('img'), ...extra });
const folder = (id, extra = {}) => ({ id, name: `Folder ${id}`, expanded: false, ...extra });
let list;
let notes;
let onPick;
let onLeave;

function open(view = 'personas') {
    list = createSwitcherList({ notes, onPick, onLeave, onResize: () => {} });
    document.body.replaceChildren(list.search.element, list.list, list.status);
    list.show(view);
    list.search.input.focus();
    return list;
}

const rowTexts = () => [...document.querySelectorAll('.sb-switcher__row')].map(row => (row.querySelector('.sb-switcher__title') ?? row).textContent);
const row = text => [...document.querySelectorAll('.sb-switcher__row')].find(node => node.querySelector('.sb-switcher__title')?.textContent === text);
const activeRow = () => document.getElementById(list.search.input.getAttribute('aria-activedescendant'))?.querySelector('.sb-switcher__title').textContent;
const press = key => list.search.input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
function search(text) {
    list.search.input.value = text;
    list.search.input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
    items = [item('Alice'), item('Bob', { current: true, subtitle: 'Pilot' }), item('Carol')];
    folders = [];
    notes = { list: jest.fn(() => []), active: jest.fn(() => []), set: jest.fn(async () => {}), edit: jest.fn() };
    onPick = jest.fn();
    onLeave = jest.fn();
    globalThis.toastr = { error: jest.fn() };
});

afterEach(() => {
    list?.destroy();
    document.body.replaceChildren();
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

describe('the rows', () => {
    test('are a tree that the search field names and controls, and the focus stays in the field', () => {
        open();
        const { input } = list.search;
        expect(input.getAttribute('role')).toBe('combobox');
        expect(input.getAttribute('aria-controls')).toBe(list.list.id);
        expect(input.getAttribute('aria-label')).toBe('Search Personas');
        expect(list.list.getAttribute('role')).toBe('tree');
        expect(list.list.getAttribute('aria-label')).toBe('Personas');
        expect(document.activeElement).toBe(input);
        expect([...list.list.children].every(child => child.getAttribute('role') === 'group' && child.getAttribute('aria-label'))).toBe(true);
    });

    test('the current item is active on opening, and has the check that is not read out', () => {
        open();
        expect(activeRow()).toBe('Bob');
        expect(row('Bob').getAttribute('aria-selected')).toBe('true');
        expect(row('Alice').getAttribute('aria-selected')).toBe('false');
        expect(row('Bob').querySelector('.sb-switcher__check').getAttribute('aria-hidden')).toBe('true');
        expect(row('Alice').querySelector('.sb-switcher__check')).toBeNull();
    });

    test('the arrow keys move the active row and stop at both ends, and Enter picks it', () => {
        open();
        press('ArrowDown');
        expect(activeRow()).toBe('Carol');
        press('ArrowDown');
        expect(activeRow()).toBe('Carol');
        press('PageUp');
        expect(activeRow()).toBe('Alice');
        press('Enter');
        expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'Alice' }));
    });

    test('a key of an input method picks nothing', () => {
        open();
        list.search.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
        expect(onPick).not.toHaveBeenCalled();
    });

    test('are cut at fifty, and Show More adds the next ones from the first new row on', () => {
        items = Array.from({ length: 120 }, (_, index) => item(`P${index}`));
        open();
        expect(document.querySelectorAll('.sb-switcher__item')).toHaveLength(50);
        row('Show More').click();
        expect(document.querySelectorAll('.sb-switcher__item')).toHaveLength(100);
        expect(activeRow()).toBe('P50');
    });

    test('reach down to a current item that is far down', () => {
        items = Array.from({ length: 120 }, (_, index) => item(`P${index}`, { current: index === 72 }));
        open();
        expect(activeRow()).toBe('P72');
        expect(document.querySelectorAll('.sb-switcher__item')).toHaveLength(100);
    });
});

describe('the search', () => {
    test('activates the first match, and the current item again once the field is empty', () => {
        items = [item('Rowan'), item('Bob', { current: true }), item('Roland')];
        open();
        search('ro');
        expect(rowTexts()).toEqual(['Rowan', 'Roland']);
        expect(activeRow()).toBe('Rowan');
        search('');
        expect(activeRow()).toBe('Bob');
    });

    test('that finds nothing says so outside the tree', () => {
        open();
        search('zzz');
        expect(list.list.hidden).toBe(true);
        expect(list.status.textContent).toContain('No Results Found');
        expect(list.status.getAttribute('aria-live')).toBe('polite');
        expect(list.search.input.hasAttribute('aria-activedescendant')).toBe(false);
        press('Enter');
        expect(onPick).not.toHaveBeenCalled();
    });

    test('is not asked for in an empty library', () => {
        items = [];
        open();
        expect(list.status.textContent).toContain('No Personas');
    });

    test('starts again from fifty rows', () => {
        items = Array.from({ length: 120 }, (_, index) => item(`P${index}`));
        open();
        row('Show More').click();
        search('p');
        expect(document.querySelectorAll('.sb-switcher__item')).toHaveLength(50);
    });
});

describe('a folder', () => {
    beforeEach(() => {
        items = [item('Alice', { folderId: 'x' }), item('Bob', { current: true }), item('Carol', { folderId: 'y' })];
        folders = [folder('x'), folder('y', { expanded: true })];
    });

    test('shows its items while it is open, and keeps its state for the list that it belongs to', () => {
        open();
        expect(rowTexts()).toEqual(['Folder x', 'Folder y', 'Carol', 'Bob']);
        row('Folder x').click();
        expect(setFolderExpanded).toHaveBeenCalledWith('personas', 'x', true);
        expect(rowTexts()).toEqual(['Folder x', 'Alice', 'Folder y', 'Carol', 'Bob']);
        expect(row('Folder x').getAttribute('aria-expanded')).toBe('true');
        expect(document.getElementById(row('Folder x').getAttribute('aria-owns')).textContent).toContain('Alice');
    });

    test('opens and closes with Right and Left while the field is empty', () => {
        open();
        press('PageUp');
        expect(activeRow()).toBe('Folder x');
        press('ArrowLeft');
        expect(setFolderExpanded).not.toHaveBeenCalled();
        press('ArrowRight');
        expect(rowTexts()).toContain('Alice');
        press('ArrowLeft');
        expect(rowTexts()).not.toContain('Alice');
        search('folder');
        press('ArrowRight');
        expect(setFolderExpanded).toHaveBeenCalledTimes(2);
    });

    test('that holds the current item is open for the visit, and its stored state stays', () => {
        items = [item('Alice', { folderId: 'x', current: true }), item('Bob')];
        open();
        expect(activeRow()).toBe('Alice');
        expect(setFolderExpanded).not.toHaveBeenCalled();
        row('Folder x').click();
        expect(rowTexts()).not.toContain('Alice');
        expect(setFolderExpanded).not.toHaveBeenCalled();
    });
});

describe('the Scenario Notes', () => {
    let active;
    beforeEach(() => {
        active = ['heist'];
        notes.list.mockImplementation(() => [{ id: 'heist', name: 'Heist' }, { id: 'night', name: 'Night Shift' }]);
        notes.active.mockImplementation(() => active);
        notes.set.mockImplementation(async ids => { active = ids; });
    });

    test('open under the persona in use, whose row picks nothing and says how many are on', () => {
        open();
        expect(row('Bob').textContent).toContain('1 Scenario Note on');
        expect(row('Bob').getAttribute('aria-expanded')).toBe('false');
        press('Enter');
        expect(onPick).not.toHaveBeenCalled();
        expect(rowTexts()).toEqual(['Alice', 'Bob', 'Heist', 'Night Shift', 'Edit Scenario Notes', 'Carol']);
        expect(row('Bob').textContent).not.toContain('Scenario Note on');
        expect([row('Heist'), row('Night Shift')].map(node => node.getAttribute('aria-checked'))).toEqual(['true', 'false']);
        expect(row('Alice').hasAttribute('aria-expanded')).toBe(false);
    });

    test('turn on and off, one by one, and the switcher stays open at the note', async () => {
        open();
        row('Bob').click();
        row('Night Shift').click();
        await Promise.resolve();
        await Promise.resolve();
        expect(notes.set).toHaveBeenLastCalledWith(['heist', 'night']);
        expect(row('Night Shift').getAttribute('aria-checked')).toBe('true');
        row('Heist').click();
        await Promise.resolve();
        await Promise.resolve();
        expect(notes.set).toHaveBeenLastCalledWith(['night']);
        expect(onPick).not.toHaveBeenCalled();
        expect(onLeave).not.toHaveBeenCalled();
    });

    test('that could not be saved keep their stored state, and the error shows', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        notes.set.mockImplementation(async () => { throw new Error('save rejected'); });
        open();
        row('Bob').click();
        row('Night Shift').click();
        await new Promise(resolve => setTimeout(resolve));
        expect(row('Night Shift').getAttribute('aria-checked')).toBe('false');
        expect(globalThis.toastr.error).toHaveBeenCalledWith('Please check your browser’s console for details', 'Your Scenario Notes could not be changed', { escapeHtml: true });
    });

    test('are edited on their own page, for which the switcher closes', () => {
        open();
        row('Bob').click();
        row('Edit Scenario Notes').click();
        expect(onLeave).toHaveBeenCalledTimes(1);
        expect(notes.edit).toHaveBeenCalledTimes(1);
    });

    test('belong to a persona, not to a character', () => {
        items = [item('Lorcan', { kind: 'characters', current: true })];
        open('characters');
        row('Lorcan').click();
        expect(onPick).toHaveBeenCalledTimes(1);
    });

    test('clicking a closed folder activates it before expanding, scrollbar mousedown stays unblocked, and aria-expanded tracks empty results', () => {
        folders = [folder('f1', { name: 'Cast', expanded: false })];
        items = [item('Alice', { current: true }), item('Dora', { folderId: 'f1' })];
        open();
        expect(activeRow()).toBe('Alice');
        expect(list.search.input.getAttribute('aria-expanded')).toBe('true');

        const listMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        list.list.dispatchEvent(listMouseDown);
        expect(listMouseDown.defaultPrevented).toBe(false);

        const folderRow = row('Cast');
        const rowMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        folderRow.dispatchEvent(rowMouseDown);
        expect(rowMouseDown.defaultPrevented).toBe(true);

        folderRow.click();
        expect(activeRow()).toBe('Cast');
        expect(row('Dora')).toBeDefined();

        search('no-such-match');
        expect(list.list.hidden).toBe(true);
        expect(list.search.input.getAttribute('aria-expanded')).toBe('false');
    });
});
