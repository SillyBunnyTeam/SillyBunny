import { CHARACTER_FILTER_TYPES } from './world-info-character-filter.js';

/**
 * The names that an item of a World Info character filter can take. The item stores the value that the scan compares
 * (`evaluateCharacterFilter()`): a character's avatar file name without its extension, a tag's ID, a persona's avatar ID.
 * SillyTavern's own filter list (`fillCharacterFilterOptionsHelper()` in world-info.js) stores the same values, so books
 * stay exchangeable. The editor shows the name of each instead.
 */

/**
 * The characters, tags or personas of a filter item type, sorted by label. Two of them with the same name, ignoring case,
 * take their value after the name in the label, so that they stay apart.
 * @param {string} type One of CHARACTER_FILTER_TYPES
 * @param {object} [context] The app context (`SillyTavern.getContext()`)
 * @returns {{ value: string, name: string, label: string }[]}
 */
export function filterTargets(type, context = globalThis.SillyTavern?.getContext?.()) {
    let entries = [];
    if (type === CHARACTER_FILTER_TYPES.CHARACTER) {
        // As world-info.js does: a character record without an avatar takes its name.
        entries = (context?.characters ?? []).map(character => ({ value: character?.avatar?.replace(/\.[^/.]+$/, '') ?? character?.name, name: character?.name }));
    } else if (type === CHARACTER_FILTER_TYPES.TAG) {
        entries = (context?.tags ?? []).map(tag => ({ value: tag?.id, name: tag?.name }));
    } else if (type === CHARACTER_FILTER_TYPES.PERSONA) {
        const personas = context?.powerUserSettings?.personas;
        entries = Object.entries(personas && typeof personas === 'object' ? personas : {}).map(([value, name]) => ({ value, name }));
    }
    const targets = entries
        .filter(entry => typeof entry.value === 'string' && entry.value)
        .map(entry => ({ value: entry.value, name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.value }));
    const counts = new Map();
    for (const { name } of targets) counts.set(name.toLocaleLowerCase(), (counts.get(name.toLocaleLowerCase()) ?? 0) + 1);
    return targets
        .map(target => ({ ...target, label: counts.get(target.name.toLocaleLowerCase()) > 1 ? `${target.name} (${target.value})` : target.name }))
        .sort((first, second) => first.label.localeCompare(second.label));
}

/**
 * The name to show for a stored value: the label of its character, tag or persona, or the value as it is when none has it.
 * @param {unknown} value
 * @param {{ value: string, label: string }[]} targets
 * @returns {string}
 */
export function filterNameLabel(value, targets) {
    return targets.find(target => target.value === value)?.label ?? String(value ?? '');
}

/**
 * The value to store for typed text: that of the one character, tag or persona whose label or name it is, ignoring case,
 * or else the text as typed.
 * @param {string} text
 * @param {{ value: string, name: string, label: string }[]} targets
 * @returns {string}
 */
export function filterNameValue(text, targets) {
    const typed = String(text ?? '').trim();
    const key = typed.toLocaleLowerCase();
    const matches = new Set(targets
        .filter(target => target.label.toLocaleLowerCase() === key || target.name.toLocaleLowerCase() === key)
        .map(target => target.value));
    return typed && matches.size === 1 ? [...matches][0] : typed;
}
