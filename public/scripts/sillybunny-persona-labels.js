/**
 * The favorites mark and the tags of personas. Personas share the tags of characters and groups, but keep the ids of theirs in
 * their own record: SillyTavern's Prune deletes the tag assignments of every key that is no character or group.
 */

import { getThumbnailUrlForViewport } from '../script.js';
import { getPersonaRecord, updatePersonaDescriptors } from './personas.js';
import { power_user } from './power-user.js';
import { limitTagChips } from './sillybunny-editor/entity-row.js';
import { personaSubtitle } from './sillybunny-entity-subtitles.js';
import { getTag, printTagList, sortTags, tags } from './tags.js';

const tagIdsOf = descriptor => (Array.isArray(descriptor?.tags) ? descriptor.tags : []);

export const isPersonaFavorite = avatarId => Boolean(getPersonaRecord(avatarId)?.descriptor?.fav);

/** @returns {import('./tags.js').Tag[]} The persona's tags in the order of the tag list. A restored backup can name tags that are gone. */
export function getPersonaTags(avatarId) {
    const ids = tagIdsOf(getPersonaRecord(avatarId)?.descriptor);
    return ids.length ? sortTags(tags.filter(tag => ids.includes(tag.id))) : [];
}

/**
 * Every persona, for the Tag Manager.
 * @returns {{ avatarId: string, name: string, subtitle: string, avatar: { src: string, alt: string }, tagIds: string[] }[]}
 */
export function listTaggablePersonas() {
    return Object.entries(power_user.personas).map(([avatarId, name]) => {
        const descriptor = power_user.persona_descriptions[avatarId];
        return {
            avatarId, name, subtitle: personaSubtitle(descriptor),
            avatar: { src: getThumbnailUrlForViewport('persona', avatarId), alt: '' },
            tagIds: tagIdsOf(descriptor),
        };
    });
}

/**
 * @param {string[]} avatarIds
 * @param {boolean} favorite
 */
export function setPersonasFavorite(avatarIds, favorite) {
    return updatePersonaDescriptors(avatarIds, descriptor => {
        if (favorite) descriptor.fav = true;
        else delete descriptor.fav;
    });
}

/**
 * @param {string[]} avatarIds
 * @param {string} tagId
 * @param {boolean} applied
 */
export function setPersonasTag(avatarIds, tagId, applied) {
    return updatePersonaDescriptors(avatarIds, descriptor => {
        const others = tagIdsOf(descriptor).filter(id => id !== tagId);
        descriptor.tags = applied ? [...others, tagId] : others;
    });
}

/** Gives the personas the tag of that name, which is made when there is none. */
export function addPersonasTagByName(avatarIds, name) {
    return setPersonasTag(avatarIds, getTag(name, { createNew: true }).id, true);
}

/** The items of a picker of tags, in alphabetical order, each with the dot of its colour. */
export function tagPickerItems(offered = tags) {
    return offered.map(tag => {
        const dot = document.createElement('span');
        dot.className = 'sb-tag-filter-menu-dot';
        dot.style.backgroundColor = tag.color || 'var(--sb-muted-fg)';
        return { value: tag.id, label: tag.name, icon: dot };
    }).sort((left, right) => left.label.localeCompare(right.label));
}

/** Draws the persona's tags in the tags slot of its row, as the lists of characters and groups draw theirs. */
export function renderPersonaTags(slot, avatarId) {
    const shown = getPersonaTags(avatarId).filter(tag => !tag.is_hidden_on_character_card);
    slot.replaceChildren();
    printTagList($(slot), { tags: shown, tagOptions: { isCharacterList: true } });
    limitTagChips(slot, { allNames: shown.map(tag => tag.name) });
}
