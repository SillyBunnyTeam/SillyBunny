/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const power_user = {};
const allTags = [];
const updatePersonaDescriptors = jest.fn(async (ids, update) => ids.forEach(id => update(power_user.persona_descriptions[id])));
const printTagList = jest.fn();
const limitTagChips = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({ getThumbnailUrlForViewport: (type, id) => `/${type}/${id}` }));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user }));
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({
    updatePersonaDescriptors,
    getPersonaRecord: id => (power_user.personas[id] === undefined ? null : { name: power_user.personas[id], descriptor: power_user.persona_descriptions[id] }),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/entity-row.js', () => ({ limitTagChips }));
await jest.unstable_mockModule('../../../public/scripts/tags.js', () => ({
    tags: allTags, printTagList, sortTags: tags => [...tags].sort((a, b) => a.name.localeCompare(b.name)),
    getTag: (name, { createNew }) => {
        const existing = allTags.find(tag => tag.name === name);
        if (existing || !createNew) return existing;
        allTags.push({ id: `new-${name}`, name });
        return allTags.at(-1);
    },
}));
const labels = await import('../../../public/scripts/sillybunny-persona-labels.js');

const record = id => power_user.persona_descriptions[id];

beforeEach(() => {
    jest.clearAllMocks();
    globalThis.$ = element => [element];
    allTags.splice(0, Infinity, { id: 'noir', name: 'Noir' }, { id: 'hero', name: 'Hero' }, { id: 'secret', name: 'Secret', is_hidden_on_character_card: true });
    power_user.personas = { 'a.png': 'Ann', 'b.png': 'Ben' };
    power_user.persona_descriptions = { 'a.png': { title: 'A baker', tags: ['noir', 'gone', 'hero'] } , 'b.png': { extension: { kept: true } } };
});

afterEach(() => {
    delete globalThis.$;
});

describe('favorites and tags of personas', () => {
    test('a record from before them, a persona without one and a gone persona have none', () => {
        delete power_user.persona_descriptions['b.png'];
        expect(['b.png', 'gone.png'].map(id => [labels.isPersonaFavorite(id), labels.getPersonaTags(id)])).toEqual([[false, []], [false, []]]);
        expect(labels.listTaggablePersonas()[1]).toEqual({ avatarId: 'b.png', name: 'Ben', subtitle: '', avatar: { src: '/persona/b.png', alt: '' }, tagIds: [] });
    });

    test('tags come in the order of the tag list, and ids of tags that are gone are left out', () => {
        expect(labels.getPersonaTags('a.png').map(tag => tag.id)).toEqual(['hero', 'noir']);
    });

    test('the favorites mark is a key that goes again, and other keys of a record stay', async () => {
        await labels.setPersonasFavorite(['a.png', 'b.png'], true);
        expect([labels.isPersonaFavorite('a.png'), record('b.png')]).toEqual([true, { extension: { kept: true }, fav: true }]);
        await labels.setPersonasFavorite(['b.png'], false);
        expect(record('b.png')).toEqual({ extension: { kept: true } });
    });

    test('a tag is given and taken once, also by the name of a new one', async () => {
        await labels.setPersonasTag(['a.png', 'b.png'], 'hero', true);
        await labels.setPersonasTag(['a.png', 'b.png'], 'hero', true);
        expect([record('a.png').tags, record('b.png').tags]).toEqual([['noir', 'gone', 'hero'], ['hero']]);
        await labels.setPersonasTag(['a.png', 'b.png'], 'hero', false);
        expect([record('a.png').tags, record('b.png').tags]).toEqual([['noir', 'gone'], []]);
        await labels.addPersonasTagByName(['b.png'], 'Villain');
        await labels.addPersonasTagByName(['b.png'], 'Noir');
        expect(record('b.png').tags).toEqual(['new-Villain', 'noir']);
        expect(allTags).toHaveLength(4);
    });

    test('a picker offers the tags by name, each with a dot of its colour', () => {
        allTags[0].color = 'red';
        const items = labels.tagPickerItems();
        expect(items.map(({ value, label }) => [value, label])).toEqual([['hero', 'Hero'], ['noir', 'Noir'], ['secret', 'Secret']]);
        expect(items[1].icon.style.backgroundColor).toBe('red');
        expect(labels.tagPickerItems([allTags[1]])).toHaveLength(1);
    });

    test('a row leaves out the tags that are hidden on character cards', () => {
        record('a.png').tags = ['secret', 'hero'];
        const slot = document.createElement('div');
        slot.append('old');
        labels.renderPersonaTags(slot, 'a.png');
        expect(slot.childNodes).toHaveLength(0);
        expect(printTagList).toHaveBeenCalledWith([slot], { tags: [allTags[1]], tagOptions: { isCharacterList: true } });
        expect(limitTagChips).toHaveBeenCalledWith(slot, { allNames: ['Hero'] });
    });
});
