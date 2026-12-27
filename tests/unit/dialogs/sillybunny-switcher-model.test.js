import { describe, expect, test } from '@jest/globals';
import { buildSections, limitSections, locateCurrent, queryWords, searchSections } from '../../../public/scripts/sillybunny-switcher/model.js';

const item = (id, extra = {}) => ({ kind: 'personas', id, label: id, subtitle: '', favorite: false, current: false, folderId: null, avatar: () => null, ...extra });
const folder = (id, extra = {}) => ({ id, name: `Folder ${id}`, expanded: false, ...extra });
const build = (items, folders = []) => buildSections({ items, folders, favoritesTitle: 'Favorites', restTitle: 'Personas' });
const shape = sections => sections.map(({ key, title, items }) => [key, title, items.map(({ id }) => id)]);
const many = (count, prefix = 'p') => Array.from({ length: count }, (_, index) => item(`${prefix}${index}`));

describe('the sections of the quick switcher', () => {
    test('are the favorites, the folders and the rest, each in the order of the list', () => {
        const items = [item('d'), item('b', { folderId: 'x' }), item('a', { favorite: true }), item('c', { folderId: 'y' }), item('e', { folderId: 'x' })];
        expect(shape(build(items, [folder('y'), folder('x')]))).toEqual([
            ['favorites', 'Favorites', ['a']], ['folder:y', 'Folder y', ['c']], ['folder:x', 'Folder x', ['b', 'e']], ['rest', 'Personas', ['d']],
        ]);
    });

    test('a favorite that is in a folder shows once, under Favorites', () => {
        expect(shape(build([item('a', { favorite: true, folderId: 'x' })], [folder('x')]))).toEqual([['favorites', 'Favorites', ['a']], ['folder:x', 'Folder x', []]]);
    });

    test('an item of a folder that is gone is not lost', () => {
        expect(shape(build([item('a', { folderId: 'gone' })], [folder('x')]))).toEqual([['folder:x', 'Folder x', []], ['rest', 'Personas', ['a']]]);
    });

    test('a list without favorites and folders has no heading', () => {
        expect(shape(build([item('a')]))).toEqual([['rest', '', ['a']]]);
        expect(build([])).toEqual([]);
    });
});

describe('the search', () => {
    const sections = build([
        item('Zoë', { subtitle: 'Space pilot' }), item('Rowan', { folderId: 'x', subtitle: 'Pilot of a barge' }), item('Moth', { folderId: 'y' }),
    ], [folder('x'), folder('y')]);

    test('needs every word, in the name or the subtitle, without regard for case and accents', () => {
        expect(shape(searchSections(sections, queryWords('  PILOT zoe ')))).toEqual([['rest', 'Personas', ['Zoë']]]);
        expect(searchSections(sections, queryWords('pilot moth'))).toEqual([]);
    });

    test('opens the folders of its matches and leaves the other folders out', () => {
        const found = searchSections(sections, queryWords('pilot'));
        expect(shape(found)).toEqual([['folder:x', 'Folder x', ['Rowan']], ['rest', 'Personas', ['Zoë']]]);
        expect(found[0].folder.expanded).toBe(true);
        expect(sections[0].folder.expanded).toBe(false);
    });

    test('without a word shows everything', () => {
        expect(searchSections(sections, queryWords('  '))).toBe(sections);
    });
});

describe('the rows that are drawn at once', () => {
    test('are cut over the sections together, and the first item that is left out is named', () => {
        const sections = build([...many(3).map(entry => ({ ...entry, favorite: true })), ...many(5, 'q')]);
        const { sections: shown, next } = limitSections(sections, 5);
        expect(shape(shown)).toEqual([['favorites', 'Favorites', ['p0', 'p1', 'p2']], ['rest', 'Personas', ['q0', 'q1']]]);
        expect(next.id).toBe('q2');
    });

    test('a folder keeps its items and takes none of the room', () => {
        const sections = build([...many(4).map(entry => ({ ...entry, folderId: 'x' })), ...many(2, 'q')], [folder('x')]);
        const { sections: shown, next } = limitSections(sections, 2);
        expect(shown[0].items).toHaveLength(4);
        expect(shown[1].items).toHaveLength(2);
        expect(next).toBeNull();
    });
});

describe('the place of the current item', () => {
    test('counts the items before it outside folders', () => {
        const items = [...many(2).map(entry => ({ ...entry, favorite: true })), item('f', { folderId: 'x' }), item('q'), item('now', { current: true })];
        expect(locateCurrent(build(items, [folder('x')]))).toEqual({ folderId: null, position: 3 });
    });

    test('names the folder that holds it, or nothing', () => {
        expect(locateCurrent(build([item('now', { current: true, folderId: 'x' })], [folder('x')]))).toEqual({ folderId: 'x', position: 0 });
        expect(locateCurrent(build(many(3)))).toBeNull();
    });
});
