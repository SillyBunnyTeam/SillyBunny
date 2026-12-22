import { power_user } from './power-user.js';
import { t } from './i18n.js';
import { openActionMenu } from './sillybunny-action-menu.js';
import { createEntityRow, entityKey, entityRowMotionKey, limitTagChips, releaseTagChips } from './sillybunny-editor/entity-row.js';
import { createListHeader, foldHeaderControl } from './sillybunny-editor/list-header.js';
import { createListShowMore } from './sillybunny-editor/list-show-more.js';
import { reconcileRows, bindListKeyboard, rowEntry } from './sillybunny-editor/list-rows.js';
import { createListSearch } from './sillybunny-editor/list-search.js';
import { createStatusPage } from './sillybunny-editor/status-page.js';
import { createSelectionMode } from './sillybunny-editor/selection-mode.js';
import { createFolderMotion, createFolderRow, folderCountLabel } from './sillybunny-editor/folder-row.js';
import { attachTagFilterMenu } from './sillybunny-editor/tag-filter-menu.js';
import { closePicker, isPickerOpen } from './sillybunny-editor/picker.js';
import { LAYOUT_MOBILE_QUERY } from './sillybunny-editor/breakpoints.js';
import { objectNavigation } from './sillybunny-editor/object-navigation.js';
import { eventSource, event_types } from './events.js';
import { animateListChange, prefersReducedMotion, stopMotion } from './sillybunny-motion.js';
import { getFolders, getFolderId, setFolder, setFolderExpanded, subscribe as subscribeFolders } from './sillybunny-folders.js';
import { rememberOpenedEntity } from './sillybunny-auto-load.js';
import { buildGroupMemberIndex, resolveGroupRowData as resolveSharedGroupRowData } from './sillybunny-character-list-state.js';
import { substituteNameMacros } from './sillybunny-name-macros.js';

export { buildGroupMemberIndex };

const CHARACTER_LIST_STYLESHEETS = Object.freeze([
    { href: 'css/sillybunny-entity-list.css?v=9f07c2a9b6', id: 'deferred-entity-list-css' },
    { href: 'css/sillybunny-editor-shell.css?v=0ba5aa15f0', id: 'deferred-editor-shell-css' },
    { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
    { href: 'css/sillybunny-character-list.css?v=a6ef0c3b77', id: 'deferred-character-list-css' },
]);
const DEFAULT_BATCH_SIZE = 50;
export const CHARACTER_LIST_MAX_MOUNTED_ROWS = 60;
const CHARACTER_LIST_WINDOW_SIZE = 50;
const CHARACTER_LIST_OVERSCAN = 10;
const CHARACTER_LIST_ROW_HEIGHT = 56;
const SUBTITLE_NOTES_PREVIEW_LIMIT = 320;
const mountedLists = new WeakMap();
const mountingLists = new WeakMap();
const rowFactories = new WeakMap();
const rowPresentations = new WeakMap();
const rowSubtitles = new WeakMap();
/** The hidden favorite input and the active dot of a row, captured once when the row is built. */
const rowExtras = new WeakMap();
const pendingListRestores = new Map();

/** Supplies a route's snapshot before shell activation renders the list. */
export function prepareCharacterListRestore(view, snapshot, isCurrent = () => true) {
    if (!['characters', 'groups'].includes(view)) throw new TypeError(`Invalid character list view: ${view}`);
    const request = { snapshot, isCurrent };
    pendingListRestores.set(view, request);
    return () => {
        if (pendingListRestores.get(view) === request) pendingListRestores.delete(view);
    };
}

let scriptModulePromise;
let groupModulePromise;
let stateModulePromise;
let tagModulePromise;

function loadScriptModule() {
    scriptModulePromise ??= import('../script.js');
    return scriptModulePromise;
}

function loadGroupModule() {
    groupModulePromise ??= import('./group-chats.js');
    return groupModulePromise;
}

function loadStateModule() {
    stateModulePromise ??= import('./sillybunny-character-list-state.js');
    return stateModulePromise;
}

function loadTagModule() {
    tagModulePromise ??= import('./tags.js');
    return tagModulePromise;
}

function thumbnailUrl(script, avatar) {
    const value = textValue(avatar);
    if (!value) return '';
    return script.getThumbnailUrlForViewport?.('avatar', value) ?? value;
}

function node(tag, className = '', text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function icon(name) {
    const element = node('i', `fa-solid fa-${name}`);
    element.setAttribute('aria-hidden', 'true');
    return element;
}

function run(action) {
    Promise.resolve().then(action).catch(error => globalThis.toastr?.error(error?.message ?? String(error)));
}

function actionButton(label, glyph, action, { menu = false } = {}) {
    const button = node('button', 'ds-entity-row__button');
    button.type = 'button';
    if (menu) button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(icon(glyph));
    button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        run(() => action(button));
    });
    // The upstream Enter handler walks past native buttons to their compat row.
    button.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });
    return button;
}

function valueFrom(data, item, ...keys) {
    for (const key of keys) {
        if (data?.[key] !== undefined && data?.[key] !== null) return data[key];
        if (item?.[key] !== undefined && item?.[key] !== null) return item[key];
    }
    return undefined;
}

function textValue(value) {
    return value === undefined || value === null ? '' : String(value);
}

function isFavorite(value) {
    return value === true || value === 1 || value === 'true';
}

function setActiveState(row, active) {
    row.classList.toggle('is-active-entity', Boolean(active));
    row.classList.toggle('is-selected', Boolean(active));
    if (active) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
}

function makeBadge(glyph, className, label) {
    const badge = node('span', className);
    if (glyph) badge.append(icon(glyph));
    if (label) badge.append(document.createTextNode(label));
    return badge;
}

/** Builds a bounded primitive diff key for potentially large strings without JSON serialization. */
export function compactTextKey(value) {
    const text = textValue(value);
    if (text.length <= 96) return text;
    let hash = 2166136261;
    const step = text.length > 1024 ? (text.length >> 8) : 1;
    for (let index = 0; index < text.length; index += step) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
    }
    return `${text.length}:${text.slice(0, 32)}:${text.slice(-32)}:${hash >>> 0}`;
}

function compactTagsKey(tags) {
    if (!Array.isArray(tags) || !tags.length) return '';
    let out = '';
    for (let index = 0; index < tags.length; index++) {
        const tag = tags[index];
        if (index > 0) out += '\u001e';
        if (typeof tag === 'string') out += tag;
        else if (tag && typeof tag === 'object') {
            out += `${tag.id ?? ''}\u001d${tag.name ?? ''}\u001d${tag.color ?? ''}\u001d${tag.color2 ?? ''}\u001d${tag.is_hidden_on_character_card ? 1 : 0}`;
        }
    }
    return out;
}

export function resolveGroupRowData(group, memberIndex, selectedGroup = null) {
    return resolveSharedGroupRowData(group, memberIndex, selectedGroup, { translate: t });
}

function buildCharacterSubtitleParts(row, entry) {
    let refs = row ? rowSubtitles.get(row) : null;
    if (!refs) {
        refs = {
            versionNode: node('span', 'character_version'),
            notesNode: node('span', 'ch_description'),
            avatarUrlNode: null,
        };
        if (row) rowSubtitles.set(row, refs);
    }
    const aux = entry.auxText;
    const notes = entry.notesText.length > SUBTITLE_NOTES_PREVIEW_LIMIT
        ? entry.notesText.slice(0, SUBTITLE_NOTES_PREVIEW_LIMIT)
        : entry.notesText;
    const avatarText = entry.showAvatar && entry.avatarFileText ? entry.avatarFileText : '';

    if (refs.versionNode.textContent !== aux) refs.versionNode.textContent = aux;
    refs.versionNode.hidden = !aux;
    if (refs.notesNode.textContent !== notes) refs.notesNode.textContent = notes;
    refs.notesNode.hidden = !notes;

    const values = [refs.versionNode, refs.notesNode];
    if (avatarText) {
        refs.avatarUrlNode ??= node('span', 'ch_avatar_url');
        if (refs.avatarUrlNode.textContent !== avatarText) refs.avatarUrlNode.textContent = avatarText;
        refs.avatarUrlNode.hidden = false;
        values.push(refs.avatarUrlNode);
    } else if (refs.avatarUrlNode) {
        refs.avatarUrlNode.remove();
        refs.avatarUrlNode = null;
    }

    const parts = [];
    let hasVisiblePart = false;
    for (const value of values) {
        if (!value.hidden && hasVisiblePart) parts.push(document.createTextNode(' · '));
        if (!value.hidden) hasVisiblePart = true;
        parts.push(value);
    }
    return parts;
}

function groupSubtitle(data, item) {
    const count = textValue(data.memberCountText ?? data.memberCount);
    const names = textValue(valueFrom(data, item, 'memberNamesText'));
    if (!count && !names) return null;
    const parts = [];
    if (count) parts.push(node('span', 'group_select_counter', count));
    if (names) parts.push(node('span', 'group_select_block_list ch_description', names.length > SUBTITLE_NOTES_PREVIEW_LIMIT ? names.slice(0, SUBTITLE_NOTES_PREVIEW_LIMIT) : names));
    return parts;
}

/** Builds a compact primitive presentation key for an entity row without JSON serialization. */
export function entityPresentationSignature(entry, tags = [], actionLabels = null) {
    if (entry.kind === 'hidden') return `hidden\u001f${entry.item?.name ?? ''}`;
    const { data, item } = entry;
    const idPart = entry.kind === 'group'
        ? textValue(data?.id ?? item?.id)
        : textValue(data?.chid ?? data?.id ?? entry.entity?.id);
    const avatarPart = entry.kind === 'group'
        ? `${textValue(data?.avatarUrl)}\u001e${(data?.avatarInfo?.memberAvatars ?? item?.members?.slice(0, 4) ?? []).join(',')}`
        : textValue(entry.avatarSrc);
    const memberNamesPreview = entry.kind === 'group'
        ? textValue(valueFrom(data, item, 'memberNamesText')).slice(0, SUBTITLE_NOTES_PREVIEW_LIMIT)
        : '';
    const notesPreview = entry.kind === 'character'
        ? textValue(entry.notesText).slice(0, SUBTITLE_NOTES_PREVIEW_LIMIT)
        : '';
    const subtitlePart = entry.kind === 'group'
        ? `${textValue(data?.memberCountText ?? data?.memberCount)}\u001e${compactTextKey(memberNamesPreview)}`
        : `${compactTextKey(entry.auxText)}\u001e${compactTextKey(notesPreview)}\u001e${entry.showAvatar ? entry.avatarFileText : ''}`;
    return [
        entry.kind,
        idPart,
        entry.label ?? textValue(item?.name),
        avatarPart,
        textValue(data?.avatarTitle),
        textValue(data?.nameTitle),
        entry.favorite ? '1' : '0',
        entry.assistant ? '1' : '0',
        subtitlePart,
        compactTagsKey(tags),
        actionLabels ? `${actionLabels[0]}\u001e${actionLabels[1]}` : '',
    ].join('\u001f');
}

function rowTags(row, key, data, tags) {
    const tagSlot = row.slots?.tags ?? row.querySelector('.ds-entity-row__tags');
    if (!tagSlot) return;
    const printTagList = tags?.printTagList;
    tagSlot.replaceChildren();
    if (typeof printTagList === 'function' && typeof globalThis.$ === 'function') {
        printTagList(globalThis.$(tagSlot), {
            forEntityOrKey: key,
            tagOptions: { isCharacterList: true },
        });
    } else {
        const names = Array.isArray(data?.tags) ? data.tags : [];
        for (const tag of names) {
            const chip = node('span', 'tag');
            chip.append(node('span', 'tag_name', typeof tag === 'string' ? tag : textValue(tag.name)));
            tagSlot.append(chip);
        }
    }
    const allNames = Array.isArray(data?.tags)
        ? data.tags.map(tag => typeof tag === 'string' ? tag : textValue(tag?.name)).filter(Boolean)
        : typeof tags?.getTagsList === 'function'
            ? tags.getTagsList(key).filter(tag => !tag.is_hidden_on_character_card).map(tag => tag.name)
            : [...tagSlot.querySelectorAll('.tag:not(.placeholder-expander)')]
                .map(tag => tag.querySelector('.tag_name')?.textContent ?? tag.textContent ?? '')
                .map(name => name.trim())
                .filter(Boolean);
    limitTagChips(tagSlot, { allNames });
}

async function createHiddenEntry(count, script) {
    const template = await script.getHiddenBlock?.(count);
    const legacy = template?.[0] ?? template;
    return {
        kind: 'hidden',
        key: 'status:hidden',
        item: { name: legacy?.textContent?.trim() || textValue(count) },
    };
}

function normalizeEntry(entity, view, dataModules, memberIndex = null) {
    const item = entity.item ?? entity;
    if (entity.type === 'group' || view === 'groups') {
        const data = Array.isArray(item?.members) && memberIndex
            ? resolveGroupRowData(item, memberIndex, dataModules.groups?.selected_group)
            : (dataModules.script.getGroupRowData?.(item) ?? item);
        return {
            kind: 'group',
            key: entityKey('group', data.id ?? entity.id),
            entity,
            item,
            data,
            label: textValue(data.name ?? item.name),
            favorite: isFavorite(valueFrom(data, item, 'favorite', 'fav')),
            assistant: false,
            active: Boolean(valueFrom(data, item, 'active', 'isActive')),
            buildAvatar: () => {
                const avatar = dataModules.groups.getGroupAvatarElement(item);
                avatar?.querySelectorAll('img').forEach(image => {
                    image.setAttribute('loading', 'lazy');
                    image.setAttribute('decoding', 'async');
                    if (!image.hasAttribute('alt')) image.alt = '';
                });
                return avatar;
            },
        };
    }
    const data = dataModules.script.getCharacterRowData?.(item, entity.id) ?? item;
    const label = textValue(data.name ?? item.name);
    const avatarSrc = textValue(valueFrom(data, item, 'avatarUrl')) || thumbnailUrl(dataModules.script, valueFrom(data, item, 'avatar'));
    return {
        kind: 'character',
        key: entityKey('character', valueFrom(data, item, 'avatar') ?? entity.id),
        entity,
        item,
        data,
        label,
        auxText: textValue(valueFrom(data, item, 'auxFieldValue', 'characterVersion')),
        notesText: substituteNameMacros(textValue(valueFrom(data, item, 'creatorNotes', 'description')), { char: label, user: textValue(dataModules.script.name1) }),
        avatarFileText: textValue(valueFrom(data, item, 'avatarFileName', 'avatar')),
        showAvatar: Boolean(valueFrom(data, item, 'showCardAvatarUrls')),
        favorite: isFavorite(valueFrom(data, item, 'favorite', 'fav')),
        assistant: Boolean(valueFrom(data, item, 'assistant', 'isAssistant')),
        active: Boolean(valueFrom(data, item, 'active', 'isActive')),
        avatarSrc,
        avatar: {
            src: avatarSrc,
            alt: label,
        },
    };
}

function rowOptions(entry, existingRow = null) {
    if (entry.kind === 'hidden') {
        return {
            key: entry.key,
            label: entry.item.name,
            title: entry.item.name,
            compatClasses: { row: ['entity_block'] },
            attributes: { 'aria-hidden': 'true' },
        };
    }
    const { data, item } = entry;
    const badges = [];
    if (entry.favorite) {
        const favorite = makeBadge('star', 'ch_fav_icon');
        favorite.title = t`Favorites`;
        favorite.setAttribute('aria-label', favorite.title);
        badges.push(favorite);
    }
    if (entry.kind === 'character' && entry.assistant) {
        const assistant = makeBadge('user-graduate', 'ch_assistant');
        assistant.title = t`This character will be used as a welcome page assistant.`;
        badges.push(assistant);
    }
    const subtitle = entry.kind === 'group'
        ? groupSubtitle(data, item)
        : buildCharacterSubtitleParts(existingRow, entry);
    const avatar = entry.kind === 'group' ? entry.buildAvatar() : entry.avatar;
    return {
        key: entry.key,
        label: entry.label,
        title: entry.label,
        subtitle,
        avatar,
        tags: true,
        badges,
        activation: 'activate',
        compatClasses: {
            row: [entry.kind === 'group' ? 'group_select' : 'character_select', 'entity_block'],
            avatar: ['avatar'],
            title: ['ch_name'],
            subtitle: entry.kind === 'group' ? ['group_select_block_list', 'ch_description'] : [],
            tags: ['tags', 'tags_inline'],
        },
        attributes: entry.kind === 'group'
            ? { 'data-grid': textValue(data.id ?? item.id), grid: textValue(data.id ?? item.id) }
            : {
                'data-chid': textValue(data.chid ?? data.id ?? entry.entity.id),
                chid: textValue(data.chid ?? data.id ?? entry.entity.id),
                id: `CharID${data.chid ?? data.id ?? entry.entity.id}`,
            },
    };
}

function createRowEntry(entry, actionHandlers) {
    if (entry.kind === 'folder') {
        const factory = createFolderRow(entry);
        rowFactories.set(factory.row, factory);
        return factory.row;
    }
    if (entry.kind !== 'character' && entry.kind !== 'group') {
        const factory = createEntityRow(rowOptions(entry));
        rowFactories.set(factory.row, factory);
        return factory.row;
    }
    // SillyBunny: the row is built bare with its action buttons. updateRow builds the presentation once, because
    // a new row has no stored presentation signature, so building it here as well would do the work twice.
    let row;
    const factory = createEntityRow({
        key: entry.key,
        label: entry.label,
        activation: 'activate',
        suffix: [
            actionButton(t`Edit`, 'pen', () => actionHandlers.edit(rowEntry(row))),
            actionButton(t`Actions for ${entry.label}`, 'ellipsis-vertical', trigger => actionHandlers.menu(trigger, rowEntry(row)), { menu: true }),
        ],
    });
    ({ row } = factory);
    rowFactories.set(row, factory);
    const favoriteInput = node('input', 'ch_fav');
    favoriteInput.type = 'hidden';
    row.append(favoriteInput);
    const indicator = node('span', 'sb-character-list__active-dot');
    indicator.setAttribute('aria-hidden', 'true');
    row.append(indicator);
    rowExtras.set(row, { favoriteInput, indicator });
    return row;
}

function applySetPosition(row, setSizeText, posInSet) {
    if (!posInSet || !setSizeText) return;
    const posText = String(posInSet);
    if (row.getAttribute('aria-setsize') !== setSizeText) row.setAttribute('aria-setsize', setSizeText);
    if (row.getAttribute('aria-posinset') !== posText) row.setAttribute('aria-posinset', posText);
}

function updateRow(row, entry, dependencies, visible, setSizeText) {
    const factory = rowFactories.get(row);
    // A folder row is a button, and a button takes no place in a set.
    if (entry.kind !== 'hidden' && entry.kind !== 'folder') applySetPosition(row, setSizeText, entry.posInSet);
    if (entry.kind === 'folder') {
        const signature = `${entry.folder?.id ?? ''}\u001f${entry.folder?.name ?? ''}\u001f${entry.folder?.color ?? ''}\u001f${entry.countLabel ?? ''}\u001f${entry.expanded ? 1 : 0}\u001f${entry.temporaryExpansion ? 1 : 0}\u001f${entry.inert ? 1 : 0}`;
        if (rowPresentations.get(row) !== signature) {
            factory.update(entry);
            rowPresentations.set(row, signature);
        }
        return;
    }
    const tagKey = entry.kind === 'group' ? entry.data?.id ?? entry.item.id : entry.data?.avatar ?? entry.item.avatar;
    const tags = dependencies.tags.getTagsList?.(tagKey) ?? entry.data?.tags ?? [];
    const actionLabels = entry.kind === 'character' || entry.kind === 'group'
        ? [t`Edit`, t`Actions for ${entry.label}`] : null;
    const signature = entityPresentationSignature(entry, tags, actionLabels);
    const changed = rowPresentations.get(row) !== signature;
    const extras = rowExtras.get(row);
    if (changed) {
        const indicator = extras?.indicator ?? row.querySelector('.sb-character-list__active-dot');
        factory.update(rowOptions(entry, row));
        if (indicator) factory.slots.title.prepend(indicator);
        if (actionLabels) {
            if (factory.slots.avatar) factory.slots.avatar.title = textValue(entry.data.avatarTitle);
            factory.slots.title.title = textValue(entry.data.nameTitle);
            const edit = factory.slots.suffix.firstElementChild;
            edit.title = actionLabels[0];
            edit.setAttribute('aria-label', edit.title);
            const more = factory.slots.suffix.lastElementChild;
            more.title = actionLabels[1];
            more.setAttribute('aria-label', more.title);
        }
        rowPresentations.set(row, signature);
    }
    if (entry.kind === 'character' || entry.kind === 'group') {
        if (visible) setActiveState(row, entry.active);
        row.classList.toggle('is_fav', entry.favorite);
        const favoriteInput = extras?.favoriteInput ?? row.querySelector('.ch_fav');
        if (favoriteInput instanceof HTMLInputElement) favoriteInput.value = textValue(valueFrom(entry.data, entry.item, 'fav', 'favorite'));
        if (changed) rowTags(row, tagKey, entry.data, dependencies.tags);
    }
}

function getHiddenCount(model) {
    if (Number.isFinite(model.hidden)) return Math.max(0, model.hidden);
    const renderedEntities = model.entities.filter(entity => entity.type !== 'tag').length;
    return Math.max(0, Number(model.sourceCount) - renderedEntities);
}

function modelEntityKey(entity) {
    if (entity.type === 'group') return entityKey('group', entity.item?.id ?? entity.id);
    if (entity.type === 'character') return entityKey('character', (entity.item ?? entity).avatar);
    return null;
}

function makeMenuItem(label, glyph, onSelect, options = {}) {
    return { label, icon: `fa-solid fa-${glyph}`, onSelect: () => run(onSelect), ...options };
}

const ICON_STYLE_CLASSES = new Set(['fa-solid', 'fa-regular', 'fa-brands', 'fas', 'far', 'fab']);

/**
 * The Font Awesome classes of an extension button for its item in More. SillyTavern's own buttons carry the classes on the button and
 * not on an `<i>`, and a brands or regular icon draws nothing under `fa-solid`, so the classes are kept as the button has them.
 */
function extensionIcon(control) {
    const classes = [...(control.querySelector('i') ?? control).classList].filter(name => name.startsWith('fa-') || ICON_STYLE_CLASSES.has(name));
    if (!classes.some(name => !ICON_STYLE_CLASSES.has(name))) return 'fa-solid fa-puzzle-piece';
    return classes.some(name => ICON_STYLE_CLASSES.has(name)) ? classes.join(' ') : ['fa-solid', ...classes].join(' ');
}

/**
 * Whether an extension shows its button: the `hidden` attribute and an inline `display: none` (jQuery's `.hide()`) hide it. A class
 * that hides it is not seen, because the header fit reads no computed style while it handles a resize.
 */
function extensionShown(control) {
    return !control.hidden && control.style.display !== 'none';
}

function clickTransport(selector) {
    document.querySelector(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function destroyLegacyPagination(container) {
    const jquery = globalThis.$;
    const element = container.querySelector('#rm_print_characters_pagination');
    if (typeof jquery !== 'function' || typeof jquery.fn?.pagination !== 'function' || !element) return;
    const pagination = jquery(element);
    if (!pagination.data?.('pagination')?.initialized) return;
    pagination.pagination('destroy');
}

function modelCount(model) {
    return model.entities.filter(entity => entity.type === 'character' || entity.type === 'group').length;
}

function entityFolderKey(entity, view) {
    const item = entity.item ?? entity;
    return view === 'groups' ? String(item.id ?? entity.id ?? '') : String(item.avatar ?? '');
}

function countLabel(count, view) {
    return folderCountLabel(count, view);
}

function buildVisibleRows(model, view, query) {
    const folders = getFolders(view);
    const folderIds = new Set(folders.map(folder => folder.id));
    const membersByFolder = new Map(folders.map(folder => [folder.id, []]));
    const unfiled = [];
    const entities = model.entities.filter(entity => entity.type === 'character' || entity.type === 'group');
    for (const entity of entities) {
        const folderId = getFolderId(view, entityFolderKey(entity, view));
        const members = folderIds.has(folderId) ? membersByFolder.get(folderId) : null;
        if (members) members.push(entity);
        else unfiled.push(entity);
    }

    const filtered = Boolean(String(query ?? '').trim()) || Boolean(model.hasAnyFilter);
    const rows = [];
    for (const folder of folders) {
        const members = membersByFolder.get(folder.id);
        if (filtered && !members.length) continue;
        const header = {
            kind: 'folder',
            key: `folder:${view}:${folder.id}`,
            folder: { ...folder, scope: view },
            scope: view,
            count: members.length,
            countLabel: countLabel(members.length, view),
            expanded: filtered || folder.expanded,
            temporaryExpansion: filtered,
        };
        rows.push(header);
        if (!header.expanded) continue;
        for (const entity of members) rows.push({
            kind: 'entity',
            key: modelEntityKey(entity),
            entity,
            folderId: folder.id,
        });
    }
    for (const entity of unfiled) rows.push({ kind: 'entity', key: modelEntityKey(entity), entity, folderId: null });
    return rows;
}

/**
 * Marks the rows of each folder section on the current page so CSS can frame a
 * folder header and its members as one group, apart from unfiled rows.
 * @param {HTMLElement} container Rows container in display order.
 */
function decorateFolderSections(container) {
    const rows = [...container.children];
    const sectionOf = row => {
        const entry = rowEntry(row);
        if (entry?.kind === 'folder') return entry.folder?.id ?? null;
        return entry?.folderId ?? null;
    };
    rows.forEach((row, index) => {
        const section = sectionOf(row);
        const isHeader = rowEntry(row)?.kind === 'folder';
        const nextSection = index + 1 < rows.length ? sectionOf(rows[index + 1]) : null;
        const nextIsHeader = rowEntry(rows[index + 1])?.kind === 'folder';
        const previousSection = index > 0 ? sectionOf(rows[index - 1]) : null;
        row.classList.toggle('is-folder-member', Boolean(section) && !isHeader);
        row.classList.toggle('is-folder-section-start', Boolean(section) && (isHeader || previousSection !== section));
        row.classList.toggle('is-folder-section-end', Boolean(section) && (nextSection !== section || nextIsHeader));
    });
}

async function loadStylesheets(stylesheets) {
    const loader = globalThis.SillyBunnyAssets?.loadStylesheetAsync;
    if (!loader) return;
    await Promise.all(stylesheets.map(async ({ href, id }) => {
        let link = document.getElementById(id);
        try {
            const loading = loader(href, { id });
            link = document.getElementById(id);
            await loading;
        } catch (error) {
            if (link instanceof HTMLLinkElement && document.getElementById(id) === link) link.remove();
            throw error;
        }
    }));
}

/**
 * Loads the deferred styles needed by the Characters and Groups list.
 * @param {{ href: string, id: string }[]} [stylesheets]
 * @returns {Promise<void>}
 */
export async function loadCharacterListStyles(stylesheets = CHARACTER_LIST_STYLESHEETS) {
    await loadStylesheets(stylesheets);
}

function createCharacterListController(container, dependencies, restoreDOM) {
    const rowsContainer = document.getElementById('rm_print_characters_block');
    if (!(rowsContainer instanceof HTMLElement)) throw new Error('Character list rows container is missing.');
    const section = node('section', 'sb-character-list');
    section.dataset.view = 'characters';
    const loading = createStatusPage({ state: 'loading', title: t`Loading Characters`, busy: section });
    const status = node('div', 'sb-character-list__status');
    status.append(loading.element);

    const searchEntry = node('label', 'sb-character-list__search-entry');
    const searchField = node('div', 'sb-character-list__search sb-list-search-bar');
    searchField.hidden = true;
    const searchInput = document.getElementById('character_search_bar');
    if (!(searchInput instanceof HTMLInputElement)) throw new Error('Character search input is missing.');
    searchEntry.append(icon('magnifying-glass'), searchInput);
    searchField.append(searchEntry);
    searchInput.setAttribute('aria-label', t`Search`);
    const filters = document.querySelector('#rm_characters_block #charListFixedTop > .rm_tag_controls');
    if (!(filters instanceof HTMLElement)) throw new Error('Character list filters are missing.');
    filters.classList.add('ds-tag-filter');
    const filterRow = node('div', 'sb-character-list__filters');
    filterRow.append(filters);
    const tagMenu = attachTagFilterMenu(filters);
    const box = node('div', 'ds-entity-list sb-character-list__box');
    const overlay = dependencies.script.characterGroupOverlay;
    overlay.setLegacyRowSelectionEnabled(false);
    rowsContainer.replaceChildren();
    rowsContainer.classList.add('ds-entity-list__rows', 'sb-character-list__rows');
    rowsContainer.setAttribute('role', 'list');
    const footer = node('div', 'ds-entity-list__footer');
    const selectionHeader = node('header', 'sb-character-list__selection-header');
    const selectionBar = node('div', 'sb-character-list__selection-bar');
    box.append(rowsContainer, footer, selectionBar);
    const transport = document.getElementById('rm_print_characters_pagination');

    const state = {
        view: 'characters',
        rows: new Map(),
        lastQuery: '',
        selectableKeys: [],
        visibleRows: [],
    };
    let header;
    let search;
    let showMore;
    let overflowed = new Set();
    let resizeObserver;
    let extensionObserver;
    const dataModules = dependencies;
    let typingUntil = 0;
    const folderMotion = createFolderMotion();
    let renderRevision = 0;
    let suppressedStateRenders = 0;
    let handlingSearchInput = false;
    let unbindKeyboard;
    let unsubscribeFolders;
    let destroyed = false;
    let selection;
    let selectionActive = false;
    let bulkBusy = false;
    let switchingView = false;
    let pendingActivation = null;
    let listVisible = false;
    let visibilityObserver;
    let preserveRestoredScroll = false;
    let revealActiveOnRender = false;
    let latestModel = null;
    const headerWidths = new Map();
    let headerWidth = 0;
    let firstRenderComplete = false;
    let firstRevealFrame = 0;
    let headerGap = 0;
    let extensionSlot;
    let extensionItems = new Set();
    let extensionGap = 0;
    let extensionInsets = 0;
    let extensionMargin = 0;
    let currentPageRows = [];
    let currentHiddenEntry = null;
    let currentMemberIndex = null;
    let windowStart = 0;
    let windowEnd = 0;
    let gridObserver = null;
    let lastGridMode = Boolean(power_user.charListGrid);
    const measuredHeights = new Map();
    let heightKeys = [];
    let heightOffsets = new Float64Array(1);
    let heightsDirty = true;

    const rebuildHeightOffsets = () => {
        const len = heightKeys.length;
        if (heightOffsets.length !== len + 1) heightOffsets = new Float64Array(len + 1);
        let sum = 0;
        heightOffsets[0] = 0;
        for (let i = 0; i < len; i++) {
            const h = measuredHeights.get(heightKeys[i]);
            sum += h > 0 ? h : CHARACTER_LIST_ROW_HEIGHT;
            heightOffsets[i + 1] = sum;
        }
        heightsDirty = false;
    };
    const ensureHeightOffsets = () => {
        if (heightsDirty) rebuildHeightOffsets();
    };
    const rowOffsetAt = index => {
        ensureHeightOffsets();
        return heightOffsets[Math.max(0, Math.min(heightKeys.length, index))];
    };
    const rowHeightAt = index => {
        ensureHeightOffsets();
        if (index < 0 || index >= heightKeys.length) return CHARACTER_LIST_ROW_HEIGHT;
        return heightOffsets[index + 1] - heightOffsets[index];
    };
    const totalRowsHeight = () => {
        ensureHeightOffsets();
        return heightOffsets[heightKeys.length];
    };
    const averageRowHeight = () => {
        ensureHeightOffsets();
        return heightKeys.length > 0 ? heightOffsets[heightKeys.length] / heightKeys.length : CHARACTER_LIST_ROW_HEIGHT;
    };
    const rowIndexAtOffset = offset => {
        ensureHeightOffsets();
        const len = heightKeys.length;
        if (len <= 0 || offset <= 0) return 0;
        if (offset >= heightOffsets[len]) return len - 1;
        let low = 0;
        let high = len - 1;
        while (low <= high) {
            const mid = (low + high) >> 1;
            if (heightOffsets[mid + 1] <= offset) low = mid + 1;
            else if (heightOffsets[mid] > offset) high = mid - 1;
            else return mid;
        }
        return Math.max(0, Math.min(len - 1, low));
    };
    const measureMountedRows = () => {
        let changed = false;
        for (const child of rowsContainer.children) {
            if (!(child instanceof HTMLElement)) continue;
            const key = child.dataset.sbListKey;
            const height = child.offsetHeight;
            if (key && height > 0 && measuredHeights.get(key) !== height) {
                measuredHeights.set(key, height);
                changed = true;
            }
        }
        if (changed) heightsDirty = true;
        return changed;
    };

    const menu = (trigger, title, sections, how = {}) => openActionMenu({ trigger, title, sections, ...how });
    function refresh() {
        if (suppressedStateRenders || destroyed) return;
        return dataModules.script.printCharacters(false);
    }

    function decorateSelection() {
        const active = Boolean(selection?.isActive);
        if (active !== selectionActive) {
            selectionActive = active;
            if (active) {
                closeTagPicker();
                cancelActivation();
            }
            run(() => overlay.notifySharedSelectionState(active ? 'select' : 'browse'));
        }
        selection?.decorate();
        for (const row of rowsContainer.querySelectorAll('.ds-entity-row')) {
            if (listVisible) row.classList.toggle('is-selected', !active && Boolean(rowEntry(row)?.active));
            for (const control of row.querySelectorAll('.ds-entity-row__suffix')) control.inert = active;
            if (row.matches('.sb-folder-row')) {
                row.inert = active;
                if (active) row.setAttribute('aria-disabled', 'true');
                else row.removeAttribute('aria-disabled');
                row.tabIndex = active ? -1 : 0;
            }
        }
    }

    function closeTagPicker() {
        const trigger = filters.querySelector('.sb-tag-filter-menu-button');
        if (trigger && isPickerOpen(trigger)) closePicker({ animate: false, restoreFocus: false });
    }

    function isEntityActive(entity, view = state.view) {
        const item = entity?.item ?? entity;
        if (item?.active !== undefined || item?.isActive !== undefined) {
            return Boolean(item.active ?? item.isActive);
        }
        if (entity?.type === 'group' || view === 'groups') {
            if (Array.isArray(item?.members) && dataModules.groups && 'selected_group' in dataModules.groups) {
                return Boolean(dataModules.groups.selected_group && dataModules.groups.selected_group === item.id);
            }
            const data = dataModules.script.getGroupRowData?.(item) ?? item;
            return Boolean(data?.active ?? data?.isActive);
        }
        const data = dataModules.script.getCharacterRowData?.(item, entity?.id) ?? item;
        return Boolean(data?.active ?? data?.isActive);
    }

    function isVirtualized(pageLength = currentPageRows.length) {
        // Bypass 1D vertical row virtualization in multi-column Grid view to prevent column jitter and inflated scroll heights.
        if (power_user.charListGrid) return false;
        return pageLength + (currentHiddenEntry ? 1 : 0) > CHARACTER_LIST_MAX_MOUNTED_ROWS;
    }

    function computeCharacterWindow(pageLength = currentPageRows.length) {
        if (!isVirtualized(pageLength)) {
            return {
                start: 0,
                end: pageLength,
                includeHidden: Boolean(currentHiddenEntry),
                topPad: 0,
                bottomPad: 0,
            };
        }
        const viewportHeight = box.clientHeight > 0 ? box.clientHeight : 600;
        const scrollOffset = Math.max(0, box.scrollTop);
        const totalHeight = totalRowsHeight();
        const firstVisible = rowIndexAtOffset(scrollOffset);
        const lastVisible = rowIndexAtOffset(scrollOffset + viewportHeight);
        let start = Math.max(0, firstVisible - CHARACTER_LIST_OVERSCAN);
        let end = Math.min(pageLength, lastVisible + 1 + CHARACTER_LIST_OVERSCAN);
        if (end >= pageLength) {
            const bottomViewStart = rowIndexAtOffset(Math.max(0, totalHeight - viewportHeight));
            start = Math.max(0, Math.min(start, bottomViewStart - CHARACTER_LIST_OVERSCAN));
        }
        if (end - start > CHARACTER_LIST_WINDOW_SIZE) {
            // The cap trims the overscan. Rows on screen stay mounted, so a viewport taller than the cap shows no blank spacer.
            const windowSize = Math.max(CHARACTER_LIST_WINDOW_SIZE, lastVisible - firstVisible + 1);
            start = Math.max(0, Math.min(firstVisible, pageLength - windowSize));
            end = Math.min(pageLength, start + windowSize);
        }
        const includeHidden = Boolean(currentHiddenEntry) && end >= pageLength;
        const hiddenHeight = currentHiddenEntry && !includeHidden ? CHARACTER_LIST_ROW_HEIGHT : 0;
        return {
            start,
            end,
            includeHidden,
            topPad: rowOffsetAt(start),
            bottomPad: Math.max(0, totalHeight - rowOffsetAt(end) + hiddenHeight),
        };
    }

    function scrollCharacterIndexIntoView(indexInPage) {
        if (indexInPage < 0) return;
        const viewportHeight = box.clientHeight > 0 ? box.clientHeight : 600;
        const top = rowOffsetAt(indexInPage);
        const bottom = top + rowHeightAt(indexInPage);
        const viewTop = box.scrollTop;
        const viewBottom = viewTop + viewportHeight;
        if (top < viewTop) box.scrollTop = top;
        else if (bottom > viewBottom) box.scrollTop = Math.max(0, bottom - viewportHeight);
    }

    function renderWindow() {
        const { start, end, includeHidden, topPad, bottomPad } = computeCharacterWindow(currentPageRows.length);
        windowStart = start;
        windowEnd = end;
        const nextTop = topPad > 0 ? `${topPad}px` : '';
        const nextBottom = bottomPad > 0 ? `${bottomPad}px` : '';
        if (rowsContainer.style.paddingTop !== nextTop) {
            if (nextTop) rowsContainer.style.paddingTop = nextTop;
            else rowsContainer.style.removeProperty('padding-top');
        }
        if (rowsContainer.style.paddingBottom !== nextBottom) {
            if (nextBottom) rowsContainer.style.paddingBottom = nextBottom;
            else rowsContainer.style.removeProperty('padding-bottom');
        }

        const slice = start === 0 && end === currentPageRows.length
            ? currentPageRows
            : currentPageRows.slice(start, end);
        const setSizeText = String(state.visibleRows.length);
        const windowEntries = slice.map((entry, idx) => {
            const posInSet = start + idx + 1;
            if (entry.kind === 'folder') {
                return { ...entry, inert: selection.isActive, posInSet };
            }
            return {
                ...normalizeEntry(entry.entity, state.view, dataModules, currentMemberIndex),
                folderId: entry.folderId,
                posInSet,
            };
        });
        if (includeHidden && currentHiddenEntry) windowEntries.push(currentHiddenEntry);

        const nextKeys = new Set(windowEntries.map(entry => String(entry.key)));
        for (const [id, cached] of state.rows) {
            if (!nextKeys.has(id)) releaseTagChips(cached.row);
        }

        reconcileRows({
            container: rowsContainer,
            cache: state.rows,
            entries: windowEntries,
            key: entry => entry.key,
            signature: entry => entry.kind,
            create: entry => createRowEntry(entry, { edit: openEditor, menu: openRowMenu }),
            update: (row, entry) => updateRow(row, entry, dataModules, listVisible, setSizeText),
        });
        decorateFolderSections(rowsContainer);
        if (isVirtualized() && measureMountedRows()) {
            const hiddenHeight = currentHiddenEntry && !includeHidden ? CHARACTER_LIST_ROW_HEIGHT : 0;
            const adjustedBottom = Math.max(0, totalRowsHeight() - rowOffsetAt(end) + hiddenHeight);
            const adjustedBottomText = adjustedBottom > 0 ? `${adjustedBottom}px` : '';
            if (rowsContainer.style.paddingBottom !== adjustedBottomText) {
                if (adjustedBottomText) rowsContainer.style.paddingBottom = adjustedBottomText;
                else rowsContainer.style.removeProperty('padding-bottom');
            }
        }
    }

    function ensureCharacterIndexMounted(indexInPage) {
        if (indexInPage < 0 || indexInPage >= currentPageRows.length) return;
        if (!isVirtualized()) return;
        if (indexInPage < windowStart || indexInPage >= windowEnd) {
            scrollCharacterIndexIntoView(indexInPage);
            renderWindow();
            decorateSelection();
        }
    }

    function syncActiveRows() {
        if (destroyed || !listVisible) return;
        for (const { row } of state.rows.values()) {
            const entry = rowEntry(row);
            if (!entry || (entry.kind !== 'character' && entry.kind !== 'group')) continue;
            entry.active = isEntityActive(entry.entity, entry.kind === 'group' ? 'groups' : 'characters');
            setActiveState(row, entry.active);
        }
        decorateSelection();
    }

    function cancelActivation() {
        const activation = pendingActivation;
        pendingActivation = null;
        if (activation) stopMotion(activation.row);
    }

    function syncListVisibility() {
        const visible = !section.closest('[hidden], [aria-hidden="true"]') && section.getClientRects().length > 0;
        if (visible === listVisible) return;
        listVisible = visible;
        if (!visible) {
            if (!pendingActivation?.dismissed) cancelActivation();
            return;
        }
        syncActiveRows();
        if (!preserveRestoredScroll) scrollToActiveRow();
    }

    function scrollToActiveRow() {
        let activeRow = rowsContainer.querySelector('[aria-current="true"]');
        if (!activeRow && isVirtualized()) {
            const activeIndex = currentPageRows.findIndex(entry => entry.kind === 'entity' && isEntityActive(entry.entity, state.view));
            if (activeIndex >= 0) {
                scrollCharacterIndexIntoView(activeIndex);
                renderWindow();
                decorateSelection();
                activeRow = rowsContainer.querySelector('[aria-current="true"]');
            }
        }
        activeRow?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    }

    /** Reveals the current chat after shell mounting; editor Back restores its own origin instead. */
    async function revealActiveEntity(isCurrent = () => true) {
        const view = dataModules.state.getCharacterListView();
        const requestedRestore = pendingListRestores.get(view);
        pendingListRestores.delete(view);
        const restore = requestedRestore?.isCurrent() ? requestedRestore : null;
        const generation = dependencies.getNavigationGeneration();
        const isRevealCurrent = () => !destroyed && isCurrent() && (!restore || restore.isCurrent())
            && dependencies.getNavigationGeneration() === generation;
        if (!isRevealCurrent()) return;
        if (restore) await applyRestoreSnapshot(restore.snapshot, view);
        if (!isRevealCurrent()) return;
        revealActiveOnRender = !restore && !preserveRestoredScroll;
        try {
            await dataModules.script.printCharacters(false);
        } finally {
            revealActiveOnRender = false;
        }
        if (!isRevealCurrent()) return;
        section.hidden = false;
        syncListVisibility();
        syncActiveRows();
        if (restore) await finishRestoreSnapshot(restore.snapshot, isRevealCurrent);
        if (!isRevealCurrent()) return;
        if (!preserveRestoredScroll && !selection.isActive) scrollToActiveRow();
        preserveRestoredScroll = false;
    }

    async function revealByKey(key, { highlight = false, isCurrent = () => true } = {}) {
        if (typeof key !== 'string' || !key || destroyed || !isCurrent()) return false;
        const view = key.startsWith('group:') ? 'groups' : key.startsWith('character:') ? 'characters' : null;
        if (!view || view !== state.view) return false;

        const findEntity = () => latestModel?.entities.find(entity => modelEntityKey(entity) === key);
        let entity = findEntity();
        if (!entity && latestModel?.hasAnyFilter) {
            document.querySelector('#rm_characters_block .clearAllFilters')?.click();
            await dataModules.script.printCharacters(false);
            if (destroyed || !isCurrent()) return false;
            entity = findEntity();
        }
        if (!entity) return false;
        const folderId = getFolderId(view, entityFolderKey(entity, view));
        if (folderId && getFolders(view).find(folder => folder.id === folderId)?.expanded !== true) {
            setFolderExpanded(view, folderId, true);
            await dataModules.script.printCharacters(false);
            if (destroyed || !isCurrent()) return false;
        }
        const index = state.visibleRows.findIndex(entry => entry.kind === 'entity' && entry.key === key);
        if (index < 0) return false;

        const pageSize = Number(dataModules.state.getListPageSize?.(view)) || DEFAULT_BATCH_SIZE;
        // The list only grows: revealing a row never hides the batches that were already shown.
        const batches = Math.max(Number(dataModules.state.getListPage?.(view)) || 1, Math.floor(index / pageSize) + 1);
        await dataModules.state.setListPage?.(view, batches);
        if (destroyed || !isCurrent()) return false;

        const mountRevealedRow = () => {
            const pageIndex = currentPageRows.findIndex(entry => entry.kind === 'entity' && entry.key === key);
            if (pageIndex >= 0) ensureCharacterIndexMounted(pageIndex);
            return state.rows.get(key)?.row ?? [...rowsContainer.children].find(element => element.dataset.sbListKey === key);
        };
        let row = mountRevealedRow();
        if (!row) {
            await dataModules.script.printCharacters(false);
            if (destroyed || !isCurrent()) return false;
            row = mountRevealedRow();
        }
        if (!(row instanceof HTMLElement)) return false;

        row.scrollIntoView?.({ block: 'nearest' });
        row.focus({ preventScroll: true });
        if (highlight && !prefersReducedMotion() && typeof globalThis.$ === 'function') {
            const { flashHighlight } = await import('./utils.js');
            if (!destroyed && isCurrent()) flashHighlight(globalThis.$(row), 2000);
        }
        return true;
    }

    async function activateChat(row, entry) {
        if (pendingActivation || destroyed || selection.isActive) return;
        const activation = {
            row, view: state.view, dismissed: false, snapshot: captureState(), generation: dependencies.getNavigationGeneration(),
        };
        pendingActivation = activation;
        row.classList.add('is-activating-entity');
        const onAccepted = () => {
            if (pendingActivation !== activation || destroyed || selection.isActive || activation.dismissed
                || dependencies.getNavigationGeneration() !== activation.generation) return;
            // The shell also uses pinnedOpen for layout; only the user's pin prevents dismissal, and only above the phone layout.
            if (document.getElementById('rm_button_panel_pin')?.checked && !window.matchMedia?.(LAYOUT_MOBILE_QUERY).matches) return;
            activation.dismissed = true;
            section.hidden = true;
            globalThis.SillyBunnyShell?.closeCharacters?.();
            activation.generation = dependencies.getNavigationGeneration();
        };
        const reopen = async () => {
            const isRecoveryCurrent = () => pendingActivation === activation && !destroyed
                && dependencies.getNavigationGeneration() === activation.generation;
            if (!activation.dismissed || !isRecoveryCurrent()) return;
            const cancelRestore = prepareCharacterListRestore(activation.view, { ...activation.snapshot, focusKey: entry.key }, isRecoveryCurrent);
            try {
                const opening = globalThis.SillyBunnyShell?.openTab?.('characters', activation.view);
                // The recovery itself synchronously advances the shell generation.
                activation.generation = dependencies.getNavigationGeneration();
                await opening;
            } finally {
                cancelRestore();
            }
        };
        try {
            // Key the record to the clicked row, not a library index: the library can reload while the chat loads.
            const key = String(entry.kind === 'group' ? (entry.data.id ?? entry.item.id) : (entry.data.avatar ?? entry.item.avatar));
            const selected = entry.kind === 'group'
                ? await dataModules.groups.openGroupById(key, { switchMenu: false, onAccepted })
                : await dataModules.script.selectCharacterById(Number(entry.data.chid ?? entry.entity.id), { switchMenu: false, onAccepted });
            if (!selected) {
                await reopen();
                return;
            }
            // Row activation stops the click before RossAscends-mods.js can record the Auto-load Last Chat entity.
            rememberOpenedEntity(entry.kind, key);
            if (pendingActivation !== activation || destroyed || selection.isActive || state.view !== activation.view) return;
            syncActiveRows();
        } catch (error) {
            await reopen();
            throw error;
        } finally {
            row.classList.remove('is-activating-entity');
            if (pendingActivation === activation) pendingActivation = null;
        }
    }

    function selectionIdsByKey() {
        const entries = state.view === 'groups'
            ? dataModules.groups.groups.map(group => [entityKey('group', group.id), String(group.id)])
            : dataModules.script.characters.flatMap((character, index) => character?.avatar ? [[entityKey('character', character.avatar), index]] : []);
        return new Map(entries);
    }

    async function bulkAction(action) {
        if (bulkBusy) return;
        const idsByKey = selectionIdsByKey();
        const keys = selection.selectedKeys.filter(key => idsByKey.has(key));
        selection.select(keys);
        if (!keys.length) return;
        const currentSelection = selection;
        bulkBusy = true;
        selectionBar.inert = true;
        selectionBar.setAttribute('aria-busy', 'true');
        try {
            await overlay.runBulkAction(action, keys.map(key => idsByKey.get(key)));
            if (!destroyed && selection === currentSelection) selection.exit();
        } finally {
            bulkBusy = false;
            selectionBar.inert = false;
            selectionBar.removeAttribute('aria-busy');
        }
    }

    function bulkMoveToFolder(trigger, selectedKeys) {
        const folderKeysBySelectionKey = state.view === 'groups'
            ? new Map(dataModules.groups.groups.map(group => [entityKey('group', group.id), String(group.id)]))
            : new Map(dataModules.script.characters.flatMap(character => character?.avatar
                ? [[entityKey('character', character.avatar), String(character.avatar)]]
                : []));
        const keys = selectedKeys.map(key => folderKeysBySelectionKey.get(key)).filter(key => key !== undefined);
        if (!keys.length) return;
        const folders = getFolders(state.view);
        const currentFolder = key => {
            const folderId = getFolderId(state.view, key);
            return folderId && folders.some(folder => folder.id === folderId) ? folderId : null;
        };
        const items = [
            makeMenuItem(t`No Folder`, 'folder', () => {
                setFolder(state.view, keys, null);
                selection.exit();
            }, { kind: 'radio', checked: keys.every(key => currentFolder(key) === null) }),
            ...folders.map(folder => makeMenuItem(folder.name, 'folder', () => {
                setFolder(state.view, keys, folder.id);
                selection.exit();
            }, { kind: 'radio', checked: keys.every(key => currentFolder(key) === folder.id) })),
        ];
        menu(trigger, t`Move to Folder`, [{ items }]);
    }

    function createSelection() {
        const action = (id, label, glyph, danger = false) => ({
            id, label, icon: `fa-solid fa-${glyph}`, danger, onActivate: () => run(() => bulkAction(id)),
        });
        const folderAction = {
            id: 'folder', label: t`Move to Folder`, icon: 'fa-solid fa-folder',
            onActivate: selectedKeys => bulkMoveToFolder(selectionBar.querySelector('[data-action-id="folder"]'), selectedKeys),
        };
        const actions = state.view === 'groups'
            ? [action('tag', t`Tag`, 'tags'), folderAction, action('delete', t`Delete`, 'trash', true)]
            : [
                action('favorite', t`Favorite`, 'star'),
                action('tag', t`Tag`, 'tags'),
                folderAction,
                action('duplicate', t`Duplicate`, 'copy'),
                action('persona', t`Convert to Persona`, 'user'),
                action('delete', t`Delete`, 'trash', true),
            ];
        return createSelectionMode({
            root: section, list: rowsContainer, header: selectionHeader, actionBar: selectionBar,
            rowSelector: '.character_select, .group_select',
            getKey: row => row.dataset.sbListKey,
            rowLabel: row => row.querySelector('.ch_name')?.textContent ?? '',
            iconOnlyAtNarrow: true,
            getAllKeys: () => state.selectableKeys,
            // The rows are a window of the list, so the range cannot come from the DOM. It takes the shown rows in display
            // order, which leaves out the members of a collapsed folder and follows each folder's own grouping.
            getRangeKeys: () => currentPageRows.filter(entry => entry.kind === 'entity').map(entry => entry.key),
            canEnter: () => !bulkBusy && state.selectableKeys.length > 0,
            openRowMenu: (row, how) => {
                const entry = rowEntry(row);
                if (entry) openRowMenu(how.trigger, entry, how);
            },
            actions,
            onChange: decorateSelection,
            onExit: () => {
                decorateSelection();
                if (!switchingView) run(refresh);
            },
        });
    }

    /** The batch size is the saved page size; the page is the number of batches shown. */
    const batchSizeOf = view => Number(dataModules.state.getListPageSize?.(view)) || DEFAULT_BATCH_SIZE;

    async function writeBatches(view, batches, isCurrent = () => true) {
        suppressedStateRenders++;
        try {
            // A render that a newer one overtook while it waited must not write its clamped count over the newer view's.
            await Promise.resolve();
            if (!isCurrent()) return;
            if (dataModules.state.getListPage(view) !== batches) await dataModules.state.setListPage(view, batches);
        } finally {
            suppressedStateRenders--;
        }
    }

    async function showMoreRows() {
        const view = state.view;
        const shownBefore = currentPageRows.length;
        await dataModules.state.setListPage(view, (Number(dataModules.state.getListPage(view)) || 1) + 1);
        if (destroyed || view !== state.view) return;
        // A button that hides itself would drop the keyboard focus: continue at the first row that was added.
        if (showMore.isComplete && (document.activeElement === showMore.button || !section.contains(document.activeElement))) {
            ensureCharacterIndexMounted(shownBefore);
            const addedKey = currentPageRows[shownBefore]?.key;
            (addedKey ? state.rows.get(addedKey)?.row : rowsContainer.children[shownBefore])?.focus({ preventScroll: true });
        }
    }

    function currentSortOptions() {
        const options = dataModules.state.getListSortOptions?.(state.view);
        if (Array.isArray(options) && options.length) return options;
        return [...document.querySelectorAll('#character_sort_order option')]
            .filter(option => option.dataset.field && option.dataset.field !== 'search' && !option.hidden)
            .map(option => ({ field: option.dataset.field, order: option.dataset.order, rule: option.dataset.rule, label: option.textContent.trim() }));
    }

    function openSortMenu(trigger, folded = false) {
        const current = dataModules.state.getListSort?.(state.view) ?? {};
        const sortItems = currentSortOptions().map(option => makeMenuItem(option.label || option.i18nKey || t`Sort`, 'arrow-down-wide-short', () => dataModules.state.setListSort?.(state.view, option), {
            kind: 'radio',
            checked: option.field === current.field && option.order === current.order && (option.rule ?? null) === (current.rule ?? null),
        }));
        const sections = [{ title: t`Sort`, items: sortItems }];
        if (folded) {
            const items = [[false, t`List`], [true, t`Grid`]].map(([grid, label]) => makeMenuItem(label, grid ? 'table-cells-large' : 'list', () => {
                if (Boolean(power_user.charListGrid) !== grid) clickTransport('#charListGridToggle');
            }, { kind: 'radio', checked: Boolean(power_user.charListGrid) === grid }));
            sections.unshift({ title: t`View`, items });
        }
        menu(trigger, t`View Options`, sections);
    }

    function syncSortState() {
        const sort = dataModules.state.getListSort?.(state.view) ?? {};
        const altered = sort.field !== 'name' || sort.order !== 'asc' || (sort.rule ?? null) !== null;
        header.button('sort').setAttribute('aria-pressed', String(altered));
        const view = header.button('view');
        const label = power_user.charListGrid ? t`List View` : t`Grid View`;
        view.title = label;
        view.setAttribute('aria-label', label);
        view.firstElementChild.className = power_user.charListGrid ? 'fa-solid fa-list' : 'fa-solid fa-table-cells-large';
    }

    function openListMenu(trigger) {
        const filter = selector => document.querySelector(`#rm_characters_block ${selector}`);
        const sections = [];
        if (overflowed.has('extensions')) {
            const items = [...extensionItems].filter(extensionShown).map(control => {
                const label = control.getAttribute('aria-label') || control.getAttribute('title') || control.textContent.trim();
                const disabled = control.disabled || control.getAttribute('aria-disabled') === 'true';
                return label
                    ? makeMenuItem(label, 'puzzle-piece', () => control.click(), { icon: extensionIcon(control), disabled })
                    : makeMenuItem(t`Extension`, 'puzzle-piece', () => control.click(), { disabled });
            });
            if (items.length) sections.push({ items });
        }
        if (overflowed.has('search')) sections.push({ items: [makeMenuItem(t`Search`, 'magnifying-glass', () => search.toggle())] });
        if (overflowed.has('sort')) sections.push({ items: [makeMenuItem(t`View Options`, 'arrow-down-wide-short', () => openSortMenu(trigger, true))] });
        sections.push({ items: [makeMenuItem(t`Select`, 'check-double', () => selection.enter(null, trigger), { disabled: bulkBusy || !state.selectableKeys.length })] });
        sections.push({ items: [
            makeMenuItem(t`Manage Tags`, 'tags', () => filter('.manageTags')?.click()),
            makeMenuItem(t`Clear All Filters`, 'filter-circle-xmark', () => filter('.clearAllFilters')?.click()),
        ] });
        sections.push({ items: [makeMenuItem(t`Manage Folders`, 'folder', () => globalThis.SillyBunnyFolderManager?.open?.(state.view)
            ?? import('./sillybunny-folder-manager.js').then(module => module.openFolderManager(state.view)))] });
        sections.push({ items: [makeMenuItem(t`Import`, 'file-import', () => globalThis.SillyBunnyShell?.openTab?.('characters', 'import'))] });
        menu(trigger, state.view === 'groups' ? t`Groups` : t`Characters`, sections);
    }

    async function openEditor(entry) {
        const target = entry.kind === 'group'
            ? { kind: 'group-editor', id: String(entry.data.id ?? entry.item.id), via: 'group-list' }
            : { kind: 'character-editor', id: String(entry.data.avatar ?? entry.item.avatar), via: 'character-list' };
        await objectNavigation.navigate(target, { from: () => ({ kind: state.view === 'groups' ? 'group-list' : 'character-list' }) });
    }

    async function characterAction(entry, action) {
        const script = dataModules.script;
        const avatar = entry.data.avatar ?? entry.item.avatar;
        const id = entry.data.chid ?? entry.data.id ?? entry.entity.id;
        if (action === 'favorite') {
            if (typeof script.toggleCharacterFavoriteById === 'function') await script.toggleCharacterFavoriteById(id);
            return;
        }
        if (action === 'duplicate') {
            if (typeof script.duplicateCharacter === 'function') await script.duplicateCharacter({ avatar });
            return;
        }
        if (action === 'persona') {
            const personas = await import('./personas.js');
            await personas.convertCharacterToPersona(Number(id));
            return;
        }
        if (action === 'delete') await script.deleteCharacterById(id);
    }

    async function groupAction(entry, action) {
        const groups = dataModules.groups;
        const id = entry.data.id ?? entry.item.id;
        if (action === 'favorite' && typeof groups.toggleGroupFavoriteById === 'function') await groups.toggleGroupFavoriteById(id);
        if (action === 'delete' && typeof groups.deleteGroupById === 'function') await groups.deleteGroupById(id);
    }

    function openRowMenu(trigger, entry, how = {}) {
        const row = trigger.closest('.character_select, .group_select');
        const select = row ? selection.menuItem(row) : null;
        const favorite = entry.favorite;
        const favoriteItem = makeMenuItem(t`Favorites`, 'star', () => entry.kind === 'group'
            ? groupAction(entry, 'favorite')
            : characterAction(entry, 'favorite'), { kind: 'check', checked: favorite });
        const actionItems = entry.kind === 'group'
            ? [makeMenuItem(t`Delete`, 'trash', () => groupAction(entry, 'delete'), { danger: true })]
            : [
                makeMenuItem(t`Duplicate`, 'copy', () => characterAction(entry, 'duplicate')),
                makeMenuItem(t`Convert to Persona`, 'user', () => characterAction(entry, 'persona')),
                makeMenuItem(t`Delete`, 'trash', () => characterAction(entry, 'delete'), { danger: true }),
            ];
        menu(trigger, entry.label, [...(select ? [{ items: [select] }] : []), { items: [favoriteItem] }, { items: actionItems }], how);
    }

    function createHeader() {
        const actions = [
            { id: 'search', label: t`Search`, icon: 'magnifying-glass', toggle: true, onActivate: () => search.toggle(), overflowPriority: 2 },
            { id: 'new', label: t`New`, icon: 'plus', onActivate: () => {
                globalThis.SillyBunnyCharactersNavigation?.recordCreateOrigin?.(state.view);
                clickTransport(state.view === 'groups' ? '#rm_button_group_chats' : '#rm_button_create');
            } },
            {
                id: 'sort', label: t`View Options`, icon: 'caret-down', menu: true, toggle: true, className: 'sb-character-list__sort',
                onActivate: openSortMenu, overflowPriority: 1,
                main: { id: 'view', label: t`Grid View`, icon: 'table-cells-large', onActivate: () => clickTransport('#charListGridToggle') },
            },
            { id: 'more', label: t`More…`, icon: 'ellipsis-vertical', menu: true, onActivate: openListMenu },
        ];
        header = createListHeader({ title: t`Characters`, actions, className: 'sb-character-list__header' });
        extensionSlot = document.getElementById('rm_buttons_container');
        if (extensionSlot) {
            extensionSlot.classList.add('sb-character-list__extension-slot');
            extensionSlot.dataset.overflowPriority = '0';
            extensionSlot.dataset.overflowId = 'extensions';
            header.element.insertBefore(extensionSlot, header.button('sort').parentElement);
        }
        return header.element;
    }

    async function renderStatus(model, revision) {
        let content = null;
        const hasVisibleFolder = state.visibleRows.some(entry => entry.kind === 'folder');
        if (!model.sourceCount && !hasVisibleFolder) {
            const template = await dataModules.script.getEmptyBlock?.();
            const legacy = template?.[0] ?? template;
            const legacyTitle = legacy?.querySelector?.('h1')?.textContent?.trim()
                || legacy?.find?.('h1')?.text?.()?.trim();
            const empty = createStatusPage({
                state: 'empty',
                icon: 'address-card',
                title: legacyTitle || t`No Results`,
                description: t`There are no items to display.`,
                compact: true,
                actions: [{ label: t`New`, primary: true, onActivate: () => {
                    globalThis.SillyBunnyCharactersNavigation?.recordCreateOrigin?.(state.view);
                    clickTransport(state.view === 'groups' ? '#rm_button_group_chats' : '#rm_button_create');
                } }],
            });
            content = empty.element;
        } else if (!model.entities.length && !hasVisibleFolder) {
            const empty = createStatusPage({ state: 'no-results', title: t`No Results Found`, description: t`Try a different search`, compact: true, actions: [{ label: t`Clear All Filters`, onActivate: () => document.querySelector('#rm_characters_block .clearAllFilters')?.click() }] });
            content = empty.element;
        }
        if (revision !== renderRevision) return;
        const isEmpty = Boolean(content);
        box.hidden = isEmpty;
        status.hidden = !isEmpty;
        status.replaceChildren(...(content ? [content] : []));
    }

    async function render(model) {
        if (destroyed) return;
        if (!model || !Array.isArray(model.entities)) throw new TypeError('Character list model requires entities.');
        latestModel = model;
        const revision = ++renderRevision;
        const view = model.view === 'groups' ? 'groups' : 'characters';
        const viewChanged = state.view !== model.view;
        if (viewChanged) {
            cancelActivation();
            closeTagPicker();
            switchingView = true;
            selection.exit();
            selection.destroy();
            switchingView = false;
        }
        state.view = view;
        const idsByKey = selectionIdsByKey();
        state.selectableKeys = model.entities.filter(entity => entity.type !== 'tag')
            .map(entity => view === 'groups'
                ? entityKey('group', entity.item?.id ?? entity.id)
                : entityKey('character', (entity.item ?? entity).avatar))
            .filter(key => idsByKey.has(key));
        if (viewChanged) selection = createSelection();
        if (selection.isActive) selection.select(selection.selectedKeys.filter(key => idsByKey.has(key)));
        search.setQuery(searchInput.value, { notify: false });
        if (viewChanged || searchInput.value) {
            // The control owns the field's state (inert, aria-hidden, aria-expanded); a restore neither moves focus nor animates.
            if (searchInput.value) search.open({ focus: false, animate: false });
            else search.close({ focus: false, animate: false });
        }
        section.dataset.view = state.view;
        header?.setTitle(state.view === 'groups' ? t`Groups` : t`Characters`);
        header?.setSubtitle(countLabel(model.sourceCount, state.view));
        syncSortState();
        setOverflow();
        const visibleRows = buildVisibleRows(model, view, search.query);
        state.visibleRows = visibleRows;
        const batchSize = batchSizeOf(state.view);
        let batches = Number(dataModules.state.getListPage?.(state.view)) || 1;
        let revealIndex = -1;
        if (revealActiveOnRender && !selection.isActive) {
            const activeEntity = model.entities.find(entity => (entity.type === 'character' || entity.type === 'group') && isEntityActive(entity, view));
            revealIndex = activeEntity ? visibleRows.findIndex(entry => entry.kind === 'entity' && entry.key === modelEntityKey(activeEntity)) : -1;
            if (revealIndex >= 0) batches = Math.max(batches, Math.floor(revealIndex / batchSize) + 1);
        }
        const clampedBatches = Math.min(Math.max(1, Math.ceil(visibleRows.length / batchSize)), batches);
        await writeBatches(view, clampedBatches, () => revision === renderRevision);
        if (revision !== renderRevision) return;
        const pageRows = visibleRows.slice(0, clampedBatches * batchSize);
        showMore.update({ shown: pageRows.length, total: visibleRows.length });
        footer.hidden = showMore.isComplete;
        const hidden = getHiddenCount(model);
        const hiddenEntry = model.hasAnyFilter && hidden > 0
            ? await createHiddenEntry(hidden, dataModules.script)
            : null;
        if (revision !== renderRevision) return;
        function pruneMeasuredHeights() {
            if (!measuredHeights.size) return;
            const entityPrefix = view === 'groups' ? 'group:' : 'character:';
            const folderPrefix = `folder:${view}:`;
            const liveFolderKeys = new Set(getFolders(view).map(folder => `${folderPrefix}${folder.id}`));
            const canPruneEntities = idsByKey.size > 0 || !model.sourceCount;
            const visibleEntityKeys = canPruneEntities
                ? new Set(visibleRows.filter(entry => entry.kind === 'entity').map(entry => String(entry.key)))
                : null;
            for (const key of measuredHeights.keys()) {
                if (key === 'status:hidden') {
                    if (!hiddenEntry) measuredHeights.delete(key);
                } else if (key.startsWith(folderPrefix)) {
                    if (!liveFolderKeys.has(key)) measuredHeights.delete(key);
                } else if (canPruneEntities && key.startsWith(entityPrefix)) {
                    if (!idsByKey.has(key) && !visibleEntityKeys.has(key)) measuredHeights.delete(key);
                }
            }
        }
        lastGridMode = Boolean(power_user.charListGrid);
        currentPageRows = pageRows;
        heightKeys = pageRows.map(entry => String(entry.key));
        heightsDirty = true;
        currentHiddenEntry = hiddenEntry;
        pruneMeasuredHeights();
        currentMemberIndex = view === 'groups' ? buildGroupMemberIndex(dataModules.script.characters) : null;
        let scrollTop = model.fullRefresh ? 0 : box.scrollTop;
        if (revealIndex >= 0 && isVirtualized(pageRows.length)) {
            const viewportHeight = box.clientHeight > 0 ? box.clientHeight : 600;
            scrollTop = Math.max(0, rowOffsetAt(revealIndex) - Math.floor(viewportHeight / 2));
        }
        box.scrollTop = scrollTop;
        const updateRows = () => {
            renderWindow();
            folderMotion.reveal(rowsContainer);
        };
        for (const child of [...rowsContainer.children]) {
            if (!child.hasAttribute('data-sb-list-key')) child.remove();
        }
        // A folder opening reveals its own rows, so the list-wide change motion would play over it.
        if (listVisible && !viewChanged && !revealActiveOnRender && !folderMotion.pending && state.rows.size > 0 && !isVirtualized(pageRows.length) && pageRows.length + (hiddenEntry ? 1 : 0) <= 50 && Date.now() >= typingUntil && state.lastQuery === search.query) animateListChange(rowsContainer, updateRows, { key: entityRowMotionKey });
        else updateRows();
        decorateSelection();
        box.scrollTop = scrollTop;
        state.lastQuery = search?.query ?? '';
        search?.report(modelCount(model), model.sourceCount);
        await renderStatus(model, revision);
        if (revision === renderRevision) {
            firstRenderComplete = true;
            finishFirstReveal();
        }
        if (revision === renderRevision) syncListVisibility();
        if (revision === renderRevision) model.pageLoaded?.();
    }

    function captureState() {
        const focused = document.activeElement instanceof HTMLElement ? document.activeElement.closest('[data-sb-list-key]') : null;
        return {
            query: search?.query ?? searchInput.value,
            page: dataModules.state.getListPage?.(state.view) ?? 1,
            scrollTop: box.scrollTop,
            focusKey: focused?.dataset.sbListKey ?? null,
        };
    }

    async function applyRestoreSnapshot(snapshot, view = state.view) {
        preserveRestoredScroll = true;
        if (snapshot.query !== undefined) {
            const query = String(snapshot.query);
            search.setQuery(query, { notify: false });
            dataModules.script.entitiesFilter?.setFilterData?.('search', query, true);
            dataModules.script.entitiesFilter?.clearFuzzySearchCaches?.();
        }
        if (Number.isInteger(snapshot.page) && snapshot.page > 0) {
            await writeBatches(view, snapshot.page);
        }
    }

    async function restoreState(snapshot, isCurrent = () => true) {
        if (!snapshot || !isCurrent()) return;
        await applyRestoreSnapshot(snapshot);
        if (!isCurrent()) return;
        await dataModules.script.printCharacters?.(false);
        if (!isCurrent()) return;
        await finishRestoreSnapshot(snapshot, isCurrent);
    }

    async function finishRestoreSnapshot(snapshot, isCurrent) {
        if (!isCurrent()) return;
        box.scrollTop = Number(snapshot.scrollTop) || 0;
        if (isVirtualized()) {
            const { start, end } = computeCharacterWindow(currentPageRows.length);
            if (start !== windowStart || end !== windowEnd) {
                renderWindow();
                decorateSelection();
            }
        }
        if (snapshot.focusKey) {
            const focusIndex = currentPageRows.findIndex(entry => entry.key === snapshot.focusKey);
            if (focusIndex >= 0) ensureCharacterIndexMounted(focusIndex);
            await new Promise(resolve => requestAnimationFrame(() => {
                if (isCurrent() && !destroyed) {
                    [...rowsContainer.querySelectorAll('[data-sb-list-key]')]
                        .find(row => row.dataset.sbListKey === snapshot.focusKey)?.focus({ preventScroll: true });
                }
                resolve();
            }));
        }
    }

    function headerItemWidth(item) {
        const allocatedWidth = headerWidths.get(item) ?? 0;
        if (item !== extensionSlot) return allocatedWidth;
        // A slot can be measured before its controls; reserve each target floor until its natural width is known.
        const targetFloor = globalThis.matchMedia?.('(pointer: coarse)').matches ? 44 : 32;
        const shown = [...extensionItems].filter(extensionShown);
        const intrinsicWidth = shown.reduce((sum, child) => sum + Math.max(targetFloor, headerWidths.get(child) ?? 0), 0)
            + Math.max(0, shown.length - 1) * extensionGap + extensionInsets;
        return Math.max(allocatedWidth, intrinsicWidth) + extensionMargin;
    }

    function observeExtensionItems() {
        const previous = extensionItems;
        extensionItems = new Set(extensionSlot.children);
        for (const child of previous) {
            if (extensionItems.has(child)) continue;
            resizeObserver?.unobserve(child);
            headerWidths.delete(child);
        }
        for (const child of extensionItems) {
            if (!previous.has(child)) resizeObserver?.observe(child, { box: 'border-box' });
        }
        setOverflow();
    }

    function setOverflow() {
        if (!header?.element || !headerWidth) return;
        const element = header.element;
        const children = [...element.children].filter(child => !child.matches('.sb-list-header__spacer'));
        let required = children.reduce((sum, child) => sum + headerItemWidth(child), 0) + headerGap * children.length;
        const candidates = children.filter(child => child.hasAttribute('data-overflow-priority') && (child !== extensionSlot || [...extensionItems].some(extensionShown)))
            .sort((first, second) => Number(first.dataset.overflowPriority) - Number(second.dataset.overflowPriority));
        const wanted = [];
        for (const button of candidates) {
            if (required <= headerWidth) break;
            wanted.push(button.dataset.overflowId);
            required -= headerItemWidth(button) + headerGap;
        }
        overflowed = new Set(wanted);
        const more = header.button('more');
        header.setOverflowed(wanted, more);
        if (extensionSlot) foldHeaderControl(extensionSlot, overflowed.has('extensions'), more);
    }

    function finishFirstReveal() {
        if (!firstRenderComplete || firstRevealFrame || !section.classList.contains('sb-character-list--preparing')) return;
        if (resizeObserver && !headerWidth) return;
        // Allow a rendering turn for auto-contained rows, even when they do not resize their parent.
        firstRevealFrame = requestAnimationFrame(() => {
            firstRevealFrame = requestAnimationFrame(() => {
                firstRevealFrame = 0;
                if (destroyed) return;
                setOverflow();
                section.classList.remove('sb-character-list--preparing');
            });
        });
    }

    function mount() {
        section.classList.add('sb-character-list--preparing');
        const headerElement = createHeader();
        section.append(headerElement, selectionHeader, searchField, filterRow, box, status);
        if (transport) {
            transport.classList.add('sb-character-list__transports');
            section.append(transport);
        }
        container.append(section);
        selection = createSelection();
        const searchStatus = node('div', 'sb-character-list__search-status');
        searchStatus.setAttribute('aria-live', 'polite');
        section.append(searchStatus);
        const beginInput = () => { handlingSearchInput = true; };
        const endInput = () => { handlingSearchInput = false; };
        searchInput.addEventListener('input', beginInput);
        search = createListSearch({
            field: searchField,
            input: searchInput,
            trigger: header.button('search'),
            scope: section,
            status: searchStatus,
            debounce: 0,
            closeEmptyOnBlur: true,
            onChange: () => {
                typingUntil = Date.now() + 400;
                if (!handlingSearchInput) searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            },
            typeToSearchSelector: '[data-sb-list-key]',
        });
        searchInput.addEventListener('input', endInput);
        showMore = createListShowMore({ onShowMore: showMoreRows });
        footer.append(showMore.element);
        footer.hidden = true;
        const isRowEntryNavigable = entry => !(selection.isActive && entry?.kind === 'folder');
        const findNavigableIndex = (fromIndex, step) => {
            for (let cursor = fromIndex; cursor >= 0 && cursor < currentPageRows.length; cursor += step) {
                if (isRowEntryNavigable(currentPageRows[cursor])) return cursor;
            }
            return -1;
        };
        const onBoxScroll = () => {
            if (destroyed || !isVirtualized()) return;
            const { start, end } = computeCharacterWindow(currentPageRows.length);
            if (start === windowStart && end === windowEnd) return;
            renderWindow();
            decorateSelection();
        };
        const onVirtualKeydown = event => {
            // Shift passes: selection mode reads Shift with a move key as a range once the focus has moved.
            if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
            if (!isVirtualized()) return;
            if (event.target === showMore.button && (event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
                const targetIndex = event.key === 'Home'
                    ? findNavigableIndex(0, 1)
                    : findNavigableIndex(currentPageRows.length - 1, -1);
                if (targetIndex >= 0) {
                    event.preventDefault();
                    event.stopPropagation();
                    scrollCharacterIndexIntoView(targetIndex);
                    renderWindow();
                    decorateSelection();
                    state.rows.get(currentPageRows[targetIndex].key)?.row?.focus({ preventScroll: true });
                }
                return;
            }
            if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
            if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !power_user.charListGrid) return;
            const row = event.target instanceof Element ? event.target.closest('.ds-entity-row--activatable:not([aria-disabled="true"])') : null;
            if (!row || event.target !== row || !rowsContainer.contains(row)) return;
            const currentIndex = currentPageRows.findIndex(entry => entry.key === row.dataset.sbListKey);
            if (currentIndex < 0) return;
            const rowHeight = averageRowHeight();
            const pageStep = Math.max(1, Math.floor((box.clientHeight > 0 ? box.clientHeight : 600) / rowHeight) - 1);
            let targetIndex = -1;
            if (event.key === 'Home') targetIndex = findNavigableIndex(0, 1);
            else if (event.key === 'End') targetIndex = findNavigableIndex(currentPageRows.length - 1, -1);
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') targetIndex = findNavigableIndex(currentIndex - 1, -1);
            else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') targetIndex = findNavigableIndex(currentIndex + 1, 1);
            else if (event.key === 'PageUp') targetIndex = findNavigableIndex(Math.max(0, currentIndex - pageStep), -1) !== -1
                ? findNavigableIndex(Math.max(0, currentIndex - pageStep), -1)
                : findNavigableIndex(0, 1);
            else if (event.key === 'PageDown') targetIndex = findNavigableIndex(Math.min(currentPageRows.length - 1, currentIndex + pageStep), 1) !== -1
                ? findNavigableIndex(Math.min(currentPageRows.length - 1, currentIndex + pageStep), 1)
                : findNavigableIndex(currentPageRows.length - 1, -1);

            if (targetIndex < 0) {
                if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') event.preventDefault();
                return;
            }
            if (targetIndex === currentIndex) {
                event.preventDefault();
                return;
            }
            if (targetIndex < windowStart || targetIndex >= windowEnd || event.key === 'Home' || event.key === 'End' || event.key === 'PageUp' || event.key === 'PageDown') {
                event.preventDefault();
                event.stopPropagation();
                scrollCharacterIndexIntoView(targetIndex);
                renderWindow();
                decorateSelection();
                state.rows.get(currentPageRows[targetIndex].key)?.row?.focus({ preventScroll: true });
            }
        };
        box.addEventListener('scroll', onBoxScroll, { passive: true });
        box.addEventListener('keydown', onVirtualKeydown, true);
        unbindKeyboard = bindListKeyboard(rowsContainer, {
            rowSelector: '.ds-entity-row--activatable:not([aria-disabled="true"])',
            trailingStops: () => [showMore.button],
            onOpen: (row, event) => {
                if (selection.isActive) return true;
                const entry = rowEntry(row);
                if (entry?.kind === 'folder') {
                    if (entry.temporaryExpansion) return true;
                    folderMotion.toggle(row, entry.expanded, () => setFolderExpanded(entry.scope, entry.folder.id, !entry.expanded));
                    row.focus({ preventScroll: true });
                    return true;
                }
                if (entry?.kind === 'character' || entry?.kind === 'group') {
                    // Keep the upstream selection guards, but own completion instead of its mobile-only delegated close.
                    event.preventDefault();
                    event.stopPropagation();
                    run(() => activateChat(row, entry));
                    return true;
                }
                if (event instanceof KeyboardEvent) {
                    if (event.key === 'Enter') return false;
                    if (event.key === ' ') {
                        row.click();
                        return true;
                    }
                }
                return false;
            },
        });
        const headerStyle = getComputedStyle(header.element);
        const measuredGap = Number.parseFloat(headerStyle.columnGap);
        headerGap = Number.isFinite(measuredGap) ? measuredGap : 4;
        if (extensionSlot) {
            const style = getComputedStyle(extensionSlot);
            const pixels = value => Number.parseFloat(value) || 0;
            extensionGap = pixels(style.columnGap);
            extensionInsets = pixels(style.paddingInlineStart) + pixels(style.paddingInlineEnd)
                + pixels(style.borderInlineStartWidth) + pixels(style.borderInlineEndWidth);
            extensionMargin = pixels(style.marginInlineStart) + pixels(style.marginInlineEnd);
        }
        resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver((entries = []) => {
            for (const entry of entries) {
                if (entry.target === header.element) headerWidth = entry.contentRect.width;
                else {
                    const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
                    // Folding hides the slot's children too. Their zero boxes are not their natural widths.
                    if (width > 0 || (extensionItems.has(entry.target) && !extensionSlot.hidden)) headerWidths.set(entry.target, width);
                }
            }
            setOverflow();
            finishFirstReveal();
            syncListVisibility();
        }) : null;
        resizeObserver?.observe(header.element, { box: 'border-box' });
        resizeObserver?.observe(section);
        for (const child of header.element.children) resizeObserver?.observe(child, { box: 'border-box' });
        visibilityObserver = new MutationObserver(syncListVisibility);
        for (const ancestor of [document.documentElement, section.closest('#right-nav-panel'), section.closest('#sb-settings-page')].filter(Boolean)) {
            visibilityObserver.observe(ancestor, { attributes: true, attributeFilter: ['hidden', 'aria-hidden', 'class', 'data-sb-settings-open'] });
        }
        if (document.body) {
            gridObserver = new MutationObserver(() => {
                const nextGrid = Boolean(power_user.charListGrid);
                if (nextGrid === lastGridMode || destroyed) return;
                lastGridMode = nextGrid;
                syncSortState();
                if (currentPageRows.length > 0) {
                    renderWindow();
                    decorateSelection();
                }
            });
            gridObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
        const activeEvents = [event_types.CHAT_CHANGED, event_types.CHAT_LOADED, event_types.GROUP_UPDATED].filter(Boolean);
        activeEvents.forEach(event => eventSource.on(event, syncActiveRows));
        unsubscribeFolders = subscribeFolders(({ scope }) => {
            if (!scope || scope === state.view) run(refresh);
        });
        if (extensionSlot) {
            observeExtensionItems();
            extensionObserver = new MutationObserver(observeExtensionItems);
            extensionObserver.observe(extensionSlot, { childList: true, subtree: true, characterData: true });
        }
        setOverflow();
        loading.release();
        loading.element.remove();
        section.dataset.mounted = 'true';
        return {
            section,
            render,
            refresh,
            captureState,
            restoreState,
            revealActiveEntity,
            revealByKey,
            destroy() {
                if (destroyed) return;
                destroyed = true;
                cancelActivation();
                renderRevision++;
                cancelAnimationFrame(firstRevealFrame);
                box.removeEventListener('scroll', onBoxScroll);
                box.removeEventListener('keydown', onVirtualKeydown, true);
                for (const { row } of state.rows.values()) releaseTagChips(row);
                measuredHeights.clear();
                unbindKeyboard();
                resizeObserver?.disconnect();
                extensionObserver?.disconnect();
                gridObserver?.disconnect();
                visibilityObserver.disconnect();
                activeEvents.forEach(event => eventSource.removeListener(event, syncActiveRows));
                unsubscribeFolders?.();
                tagMenu.destroy();
                search.destroy();
                selection.exit();
                selection.destroy();
                searchInput.removeEventListener('input', beginInput);
                searchInput.removeEventListener('input', endInput);
                showMore.destroy();
                header.destroy();
                mountedLists.delete(container);
                dataModules.script.setCharacterListRenderer(null);
                dataModules.state.registerCharacterListStateRenderer?.(null);
                if (globalThis.SillyBunnyCharacterListController?.section === section) delete globalThis.SillyBunnyCharacterListController;
                restoreDOM();
                section.remove();
                overlay.setLegacyRowSelectionEnabled(true);
            },
        };
    }

    return { section, mount, render, state };
}

/**
 * Mounts the shared Characters/Groups list controller.
 * @param {HTMLElement} [container] Existing #rm_characters_block host.
 * @returns {Promise<{ section: HTMLElement, render: (model: object) => Promise<void>|void, captureState: () => object, restoreState: (state: object) => Promise<void>, revealActiveEntity: (isCurrent?: () => boolean) => Promise<void>, destroy: () => void }>}
 */
export async function mountCharacterList(container = document.getElementById('rm_characters_block'), { render = true, getNavigationGeneration = () => 0 } = {}) {
    if (!(container instanceof HTMLElement)) throw new TypeError('Character list requires an HTMLElement host.');
    if (mountedLists.has(container)) return mountedLists.get(container);
    if (mountingLists.has(container)) return mountingLists.get(container);
    const promise = (async () => {
        await loadCharacterListStyles();
        destroyLegacyPagination(container);
        const originalChildren = [...container.children].map(element => ({ element, style: element.getAttribute('style') }));
        const engineSelectors = ['#character_search_bar', '#charListFixedTop > .rm_tag_controls', '#rm_print_characters_block', '#rm_print_characters_pagination', '#rm_buttons_container'];
        const engines = engineSelectors.map(selector => container.querySelector(selector)).filter(Boolean).map(element => {
            const marker = document.createComment('sb-character-list-origin');
            element.before(marker);
            return { element, marker, attributes: [...element.attributes].map(attribute => [attribute.name, attribute.value]) };
        });
        const originalRows = [...(container.querySelector('#rm_print_characters_block')?.childNodes ?? [])];
        const restoreDOM = () => {
            for (const { element, marker, attributes } of engines) {
                marker.replaceWith(element);
                for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name);
                for (const [name, value] of attributes) element.setAttribute(name, value);
            }
            container.querySelector('#rm_print_characters_block')?.replaceChildren(...originalRows);
            for (const { element, style } of originalChildren) {
                if (style === null) element.removeAttribute('style');
                else element.setAttribute('style', style);
            }
        };
        for (const { element } of originalChildren) element.style.setProperty('display', 'none', 'important');
        const section = node('section', 'sb-character-list sb-character-list--loading');
        section.append(createStatusPage({ state: 'loading', title: t`Loading Characters` }).element);
        container.append(section);
        let mounted;
        try {
            const [script, groups, state, tags] = await Promise.all([loadScriptModule(), loadGroupModule(), loadStateModule(), loadTagModule()]);
            const controller = createCharacterListController(container, { script, groups, state, tags, getNavigationGeneration }, restoreDOM);
            section.remove();
            mounted = controller.mount();
            for (const { element, style } of originalChildren) {
                if (!mounted.section.contains(element)) continue;
                if (style === null) element.removeAttribute('style');
                else element.setAttribute('style', style);
            }
            state.registerCharacterListStateRenderer?.(mounted.refresh);
            script.setCharacterListRenderer({ render: mounted.render });
            if (render) await script.printCharacters?.(false);
            section.remove();
            mountedLists.set(container, mounted);
            globalThis.SillyBunnyCharacterListController = mounted;
            return mounted;
        } catch (error) {
            mounted?.destroy();
            if (!mounted) restoreDOM();
            container.querySelectorAll(':scope > .sb-character-list').forEach(element => element.remove());
            throw error;
        }
    })();
    mountingLists.set(container, promise);
    try {
        return await promise;
    } finally {
        mountingLists.delete(container);
    }
}

/** Returns the mounted controller for a host, if present. @param {HTMLElement} container @returns {object|null} */
export function getMountedCharacterList(container = document.getElementById('rm_characters_block')) {
    return container instanceof HTMLElement ? mountedLists.get(container) ?? null : null;
}

/** Restores state captured from a list destination. @param {object|null} state @param {() => boolean} [isCurrent] @returns {Promise<void>} */
export async function restoreCharacterListState(state, isCurrent) {
    const mounted = getMountedCharacterList();
    if (!mounted) return;
    await mounted.restoreState(state, isCurrent);
}
