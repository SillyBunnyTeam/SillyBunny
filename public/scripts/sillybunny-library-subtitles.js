import * as script from '../script.js';
import { characterSubtitle, groupMemberSubtitle } from './sillybunny-entity-subtitles.js';

export function getCharacterSubtitle(character) {
    return characterSubtitle(script.getCharacterRowData(character), script.name1);
}

export function getGroupSubtitle(group) {
    return groupMemberSubtitle(script.getGroupRowData(group));
}
