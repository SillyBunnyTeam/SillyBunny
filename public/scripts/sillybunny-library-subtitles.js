import * as script from '../script.js';
import { characterSubtitle, groupMemberSubtitle } from './sillybunny-entity-subtitles.js';
import { buildGroupMemberIndex, resolveGroupRowData } from './sillybunny-character-list-state.js';

export { buildGroupMemberIndex };

export function getCharacterSubtitle(character) {
    return characterSubtitle(script.getCharacterRowData(character), script.name1);
}

export function getGroupSubtitle(group, memberIndex = null) {
    const data = memberIndex ? resolveGroupRowData(group, memberIndex) : script.getGroupRowData(group);
    return groupMemberSubtitle(data);
}
