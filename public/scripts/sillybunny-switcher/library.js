/** Reads the personas, characters and groups that the quick switcher lists, and opens the one that is picked. */

import { characters, getThumbnailUrlForViewport, selectCharacterById, this_chid } from '../../script.js';
import { getGroupAvatarElement, groups, openGroupById, selected_group } from '../group-chats.js';
import { t } from '../i18n.js';
import { usePersona, user_avatar } from '../personas.js';
import { power_user, sortEntitiesList } from '../power-user.js';
import { rememberOpenedEntity } from '../sillybunny-auto-load.js';
import { buildGroupMemberIndex, getListSort } from '../sillybunny-character-list-state.js';
import { createLazyImage } from '../sillybunny-editor/lazy-image.js';
import { confirmActiveEditorLeave } from '../sillybunny-editor/navigation.js';
import { personaSubtitle } from '../sillybunny-entity-subtitles.js';
import { getFolderId, getFolders } from '../sillybunny-folders.js';
import { getCharacterSubtitle, getGroupSubtitle } from '../sillybunny-library-subtitles.js';
import { isPersonaFavorite } from '../sillybunny-persona-labels.js';
import { buildSections } from './model.js';

const UNNAMED_PERSONA = '[Unnamed Persona]';

/** @returns {Readonly<Record<string, { label: string, searchLabel: string, placeholder: string, emptyTitle: string }>>} */
export const switcherViews = () => ({
    personas: { label: t`Personas`, searchLabel: t`Search Personas`, placeholder: t`Search personas…`, emptyTitle: t`No Personas` },
    characters: { label: t`Characters`, searchLabel: t`Search Characters`, placeholder: t`Search characters…`, emptyTitle: t`No Characters` },
    groups: { label: t`Groups`, searchLabel: t`Search Groups`, placeholder: t`Search groups…`, emptyTitle: t`No Groups` },
});

const isFavorite = value => value === true || value === 'true';

function personaItems() {
    const direction = power_user.persona_sort_order === 'desc' ? -1 : 1;
    // SillyTavern makes a persona without a name for every avatar file, which nobody looks for by that name.
    return Object.entries(power_user.personas)
        .filter(([id, name]) => id === user_avatar || (name && name !== UNNAMED_PERSONA))
        .map(([id, name]) => ({
            kind: 'personas', id, label: name || id, subtitle: personaSubtitle(power_user.persona_descriptions[id]),
            favorite: isPersonaFavorite(id), current: id === user_avatar, folderId: getFolderId('personas', id),
            avatar: () => createLazyImage(getThumbnailUrlForViewport('persona', id)),
        }))
        .sort((left, right) => direction * left.label.localeCompare(right.label));
}

/** Puts characters or groups in the order of their own list. The random order would change at every look, so names order it here. */
function inListOrder(view, type, sources) {
    const sort = getListSort(view);
    const entities = sources.map((item, id) => ({ type, id, item }));
    sortEntitiesList(entities, null, null, sort.order === 'random' ? { field: 'name', order: 'asc', rule: null } : sort);
    return entities.map(({ item }) => item);
}

function characterItems() {
    const current = selected_group ? null : characters[Number(this_chid)]?.avatar;
    return inListOrder('characters', 'character', characters.filter(character => character?.avatar)).map(character => ({
        kind: 'characters', id: character.avatar, label: character.name, subtitle: getCharacterSubtitle(character),
        favorite: isFavorite(character.fav), current: character.avatar === current, folderId: getFolderId('characters', character.avatar),
        avatar: () => (character.avatar === 'none' ? null : createLazyImage(getThumbnailUrlForViewport('avatar', character.avatar))),
    }));
}

function groupItems() {
    const members = buildGroupMemberIndex(characters);
    return inListOrder('groups', 'group', groups).map(group => ({
        kind: 'groups', id: String(group.id), label: group.name, subtitle: getGroupSubtitle(group, members),
        favorite: isFavorite(group.fav), current: String(group.id) === String(selected_group), folderId: getFolderId('groups', String(group.id)),
        avatar: () => getGroupAvatarElement(group),
    }));
}

const ITEMS = { personas: personaItems, characters: characterItems, groups: groupItems };

/** @param {'personas'|'characters'|'groups'} view */
export function readSections(view) {
    return buildSections({ items: ITEMS[view](), folders: getFolders(view), favoritesTitle: t`Favorites`, restTitle: switcherViews()[view].label });
}

/**
 * Uses a persona, or opens the last chat of a character or a group.
 * @param {import('./model.js').SwitcherItem} item
 * @param {() => void} showChat Closes the pages over the chat. It runs once the chat may open, so a chat that cannot leaves them open.
 * @returns {Promise<boolean>} False when nothing was opened, because the user stays with unsaved changes or the chat did not load.
 */
export async function openItem({ kind, id, current }, showChat) {
    if (kind === 'personas') {
        if (!current) await usePersona(id);
        return true;
    }
    if (!await confirmActiveEditorLeave()) return false;
    const options = { switchMenu: false, onAccepted: showChat };
    const opened = kind === 'groups'
        ? await openGroupById(id, options)
        : await selectCharacterById(characters.findIndex(character => character?.avatar === id), options);
    if (opened) rememberOpenedEntity(kind === 'groups' ? 'group' : 'character', id);
    return Boolean(opened);
}
