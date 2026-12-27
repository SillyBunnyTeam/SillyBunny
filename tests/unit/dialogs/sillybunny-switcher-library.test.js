/** @jest-environment jsdom */
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const pub = path => fileURLToPath(new URL(`../../../public/${path}`, import.meta.url));
const characters = [];
const groups = [];
const power_user = { personas: {}, persona_descriptions: {}, persona_sort_order: 'asc' };
const personaModule = { user_avatar: 'a.png', usePersona: jest.fn(async () => {}) };
const open = async (id, { onAccepted }) => { onAccepted(); return true; };
const selectCharacterById = jest.fn(open);
const openGroupById = jest.fn(open);
const confirmActiveEditorLeave = jest.fn(async () => true);
const rememberOpenedEntity = jest.fn();
let sort = { field: 'name', order: 'asc', rule: null };
const sortEntitiesList = jest.fn((entities, _force, _filter, { order }) => entities.sort((left, right) => (order === 'desc' ? -1 : 1) * left.item.name.localeCompare(right.item.name)));

await jest.unstable_mockModule(pub('script.js'), () => ({ characters, this_chid: '0', getThumbnailUrlForViewport: (type, id) => `/${type}/${id}`, selectCharacterById }));
await jest.unstable_mockModule(pub('scripts/group-chats.js'), () => ({ groups, selected_group: null, getGroupAvatarElement: () => document.createElement('div'), openGroupById }));
await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
await jest.unstable_mockModule(pub('scripts/personas.js'), () => personaModule);
await jest.unstable_mockModule(pub('scripts/power-user.js'), () => ({ power_user, sortEntitiesList }));
await jest.unstable_mockModule(pub('scripts/sillybunny-auto-load.js'), () => ({ rememberOpenedEntity }));
await jest.unstable_mockModule(pub('scripts/sillybunny-character-list-state.js'), () => ({ buildGroupMemberIndex: () => new Map(), getListSort: () => sort }));
await jest.unstable_mockModule(pub('scripts/sillybunny-editor/lazy-image.js'), () => ({ createLazyImage: () => document.createElement('img') }));
await jest.unstable_mockModule(pub('scripts/sillybunny-editor/navigation.js'), () => ({ confirmActiveEditorLeave }));
await jest.unstable_mockModule(pub('scripts/sillybunny-folders.js'), () => ({ getFolderId: () => null, getFolders: () => [] }));
await jest.unstable_mockModule(pub('scripts/sillybunny-library-subtitles.js'), () => ({ getCharacterSubtitle: character => character.data ?? '', getGroupSubtitle: () => 'Members' }));
await jest.unstable_mockModule(pub('scripts/sillybunny-persona-labels.js'), () => ({ isPersonaFavorite: id => id === 'c.png' }));
const { openItem, readSections } = await import(pub('scripts/sillybunny-switcher/library.js'));

const labels = view => readSections(view).map(({ title, items }) => [title, items.map(({ label }) => label)]);

beforeEach(() => {
    jest.clearAllMocks();
    confirmActiveEditorLeave.mockResolvedValue(true);
    sort = { field: 'name', order: 'asc', rule: null };
    power_user.persona_sort_order = 'asc';
    power_user.personas = { 'b.png': 'Bob', 'a.png': 'Alice', 'c.png': 'Carol', 'd.png': 'Dora' };
    power_user.persona_descriptions = { 'a.png': { description: 'Navigator\nOther details' }, 'b.png': { title: 'Pilot', description: 'Longer text' } };
    characters.splice(0, characters.length, { name: 'Lorcan', avatar: 'l.png' }, { name: 'Aveline', avatar: 'v.png', fav: 'true' }, { name: 'Bram', avatar: 'm.png' });
    groups.splice(0, groups.length, { id: '7', name: 'Winter Court' }, { id: '3', name: 'Harbour', fav: true });
});

describe('what the switcher lists', () => {
    test('personas in the order of their list, the favorites first', () => {
        expect(labels('personas')).toEqual([['Favorites', ['Carol']], ['Personas', ['Alice', 'Bob', 'Dora']]]);
        power_user.persona_sort_order = 'desc';
        expect(labels('personas')[1]).toEqual(['Personas', ['Dora', 'Bob', 'Alice']]);
    });

    test('a persona with the subtitle that its own list shows, and nothing in its record changes', () => {
        const before = JSON.stringify(power_user.persona_descriptions);
        const [, { items }] = readSections('personas');
        expect(items.map(({ subtitle, current }) => [subtitle, current])).toEqual([['Navigator', true], ['Pilot', false], ['', false]]);
        expect(JSON.stringify(power_user.persona_descriptions)).toBe(before);
    });

    test('a persona without a name only while it is in use, by its file', () => {
        power_user.personas = { 'x.png': '[Unnamed Persona]', 'y.png': '', 'a.png': '' };
        expect(labels('personas')).toEqual([['', ['a.png']]]);
    });

    test('characters and groups in the order of their lists', () => {
        expect(labels('characters')).toEqual([['Favorites', ['Aveline']], ['Characters', ['Bram', 'Lorcan']]]);
        expect(labels('groups')).toEqual([['Favorites', ['Harbour']], ['Groups', ['Winter Court']]]);
        sort = { field: 'name', order: 'desc', rule: null };
        expect(labels('characters')[1]).toEqual(['Characters', ['Lorcan', 'Bram']]);
    });

    test('a list in random order by name, so that a search does not shuffle it', () => {
        sort = { field: 'name', order: 'random', rule: null };
        readSections('characters');
        expect(sortEntitiesList.mock.calls.at(-1)[3]).toEqual({ field: 'name', order: 'asc', rule: null });
    });

    test('characters with avatar "none" return null avatar and sparse character holes are skipped safely', async () => {
        characters.splice(0, characters.length, undefined, { name: 'Ghost', avatar: 'none' }, { name: 'Bram', avatar: 'm.png' });
        const items = readSections('characters').flatMap(({ items: sectionItems }) => sectionItems);
        expect(items.map(item => item.label)).toEqual(['Bram', 'Ghost']);
        expect(items.find(item => item.label === 'Ghost').avatar()).toBeNull();

        await openItem(items.find(item => item.label === 'Bram'), jest.fn());
        expect(selectCharacterById).toHaveBeenCalledWith(2, expect.objectContaining({ switchMenu: false }));
    });
});

describe('opening an item', () => {
    const find = (view, label) => readSections(view).flatMap(({ items }) => items).find(item => item.label === label);

    test('a persona is used, and the page that is open stays', async () => {
        const showChat = jest.fn();
        await openItem(find('personas', 'Bob'), showChat);
        expect(personaModule.usePersona).toHaveBeenCalledWith('b.png');
        expect(showChat).not.toHaveBeenCalled();
    });

    test('the persona in use is not chosen again', async () => {
        await openItem(find('personas', 'Alice'), jest.fn());
        expect(personaModule.usePersona).not.toHaveBeenCalled();
    });

    test('a character opens over any page, and is remembered for the next start', async () => {
        const showChat = jest.fn();
        await openItem(find('characters', 'Bram'), showChat);
        expect(showChat).toHaveBeenCalledTimes(1);
        expect(selectCharacterById).toHaveBeenCalledWith(2, { switchMenu: false, onAccepted: showChat });
        expect(rememberOpenedEntity).toHaveBeenCalledWith('character', 'm.png');
    });

    test('a group opens, and is remembered too', async () => {
        const showChat = jest.fn();
        await openItem(find('groups', 'Winter Court'), showChat);
        expect(openGroupById).toHaveBeenCalledWith('7', { switchMenu: false, onAccepted: showChat });
        expect(rememberOpenedEntity).toHaveBeenCalledWith('group', '7');
    });

    test('an editor with changes that the user keeps stays open', async () => {
        confirmActiveEditorLeave.mockResolvedValue(false);
        const showChat = jest.fn();
        await openItem(find('characters', 'Bram'), showChat);
        expect(showChat).not.toHaveBeenCalled();
        expect(selectCharacterById).not.toHaveBeenCalled();
    });

    test('a chat that cannot open now, for example during a reply, leaves the page open and is not remembered', async () => {
        selectCharacterById.mockResolvedValueOnce(false);
        const showChat = jest.fn();
        await openItem(find('characters', 'Bram'), showChat);
        expect(showChat).not.toHaveBeenCalled();
        expect(rememberOpenedEntity).not.toHaveBeenCalled();
    });
});
