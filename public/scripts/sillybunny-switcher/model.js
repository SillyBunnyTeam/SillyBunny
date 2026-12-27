/**
 * What the quick switcher lists: sections of items, and the search over them. No DOM and no imports, so that every rule of the order
 * and of the search is tested alone.
 *
 * @typedef {object} SwitcherItem
 * @property {string} kind `personas`, `characters` or `groups`.
 * @property {string} id
 * @property {string} label
 * @property {string} subtitle
 * @property {boolean} favorite
 * @property {boolean} current
 * @property {string|null} folderId
 * @property {() => Element|null} avatar
 *
 * @typedef {object} SwitcherFolder
 * @property {string} id
 * @property {string} name
 * @property {string} [color]
 * @property {boolean} expanded
 *
 * @typedef {object} SwitcherSection
 * @property {string} key
 * @property {string} title The name of the section; an only section has none.
 * @property {SwitcherFolder|null} folder
 * @property {SwitcherItem[]} items
 */

const searchTexts = new WeakMap();

function plain(text) {
    return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** @returns {string[]} The words of a query, in the form that the search compares. */
export function queryWords(query) {
    return plain(query).split(/\s+/).filter(Boolean);
}

/** @param {SwitcherItem} item */
function matches(item, words) {
    if (!searchTexts.has(item)) searchTexts.set(item, plain(`${item.label} ${item.subtitle}`));
    const text = searchTexts.get(item);
    return words.every(word => text.includes(word));
}

/**
 * Favorites, then each folder, then the rest, each in the order of `items`. A favorite shows under Favorites only.
 * @param {object} options
 * @param {SwitcherItem[]} options.items
 * @param {SwitcherFolder[]} options.folders
 * @param {string} options.favoritesTitle
 * @param {string} options.restTitle
 * @returns {SwitcherSection[]}
 */
export function buildSections({ items, folders, favoritesTitle, restTitle }) {
    const members = new Map(folders.map(folder => [folder.id, []]));
    const favorites = [];
    const rest = [];
    for (const item of items) (item.favorite ? favorites : members.get(item.folderId) ?? rest).push(item);
    return [
        ...(favorites.length ? [{ key: 'favorites', title: favoritesTitle, folder: null, items: favorites }] : []),
        ...folders.map(folder => ({ key: `folder:${folder.id}`, title: folder.name, folder, items: members.get(folder.id) })),
        ...(rest.length ? [{ key: 'rest', title: favorites.length || folders.length ? restTitle : '', folder: null, items: rest }] : []),
    ];
}

/**
 * The sections with the items that hold every word in their name or subtitle. A folder is open for its matches.
 * @param {SwitcherSection[]} sections
 * @param {string[]} words
 * @returns {SwitcherSection[]}
 */
export function searchSections(sections, words) {
    if (!words.length) return sections;
    return sections.flatMap(section => {
        const items = section.items.filter(item => matches(item, words));
        return items.length ? [{ ...section, folder: section.folder && { ...section.folder, expanded: true }, items }] : [];
    });
}

/**
 * Cuts the sections outside folders after `limit` items together, because each row costs an avatar. A folder that the user opens
 * shows all of its items.
 * @param {SwitcherSection[]} sections
 * @param {number} limit
 * @returns {{ sections: SwitcherSection[], next: SwitcherItem|null }} `next` is the first item that was left out.
 */
export function limitSections(sections, limit) {
    let room = limit;
    let next = null;
    const limited = sections.flatMap(section => {
        if (section.folder) return [section];
        const items = section.items.slice(0, room);
        next ??= section.items[items.length] ?? null;
        room -= items.length;
        return items.length ? [{ ...section, items }] : [];
    });
    return { sections: limited, next };
}

/**
 * Where the current item is, so that the switcher opens at it.
 * @param {SwitcherSection[]} sections
 * @returns {{ folderId: string|null, position: number }|null} `position` counts the items before it outside folders.
 */
export function locateCurrent(sections) {
    let position = 0;
    for (const section of sections) {
        const index = section.items.findIndex(item => item.current);
        if (index >= 0) return { folderId: section.folder?.id ?? null, position: section.folder ? 0 : position + index };
        if (!section.folder) position += section.items.length;
    }
    return null;
}
