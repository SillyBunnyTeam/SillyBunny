import { getThumbnailUrlForViewport, saveSettingsDebounced } from '../script.js';
import { isFirefox } from './browser-fixes.js';
import { t } from './i18n.js';
import { reportFailure } from './sillybunny-request-errors.js';
import { power_user } from './power-user.js';
import {
    deletePersonaRecord, duplicatePersonaRecord, getPersonaDisplayAvatars, getPersonaEditorStates, getPersonaRecord,
    listPersonaAvatars, usePersona,
} from './personas.js';
import { closeActionMenu, isActionMenuOpen, openActionMenu } from './sillybunny-action-menu.js';
import { confirmDestructiveAction } from './sillybunny-delete-confirm.js';
import { createEntityRow, entityKey, entityRowMotionKey, releaseTagChips } from './sillybunny-editor/entity-row.js';
import { createFolderMotion, createFolderRow, decorateFolderSections, folderCountLabel } from './sillybunny-editor/folder-row.js';
import { createListHeader, watchHeaderButton } from './sillybunny-editor/list-header.js';
import { bindListKeyboard, createRowCountItems, readListRowCount, reconcileRows, rowEntry } from './sillybunny-editor/list-rows.js';
import { createListSearch } from './sillybunny-editor/list-search.js';
import { createListShowMore } from './sillybunny-editor/list-show-more.js';
import { objectNavigation } from './sillybunny-editor/object-navigation.js';
import { openPicker } from './sillybunny-editor/picker.js';
import { createSearchEntry } from './sillybunny-editor/search-entry.js';
import { createSelectionMode } from './sillybunny-editor/selection-mode.js';
import { createStatusPage } from './sillybunny-editor/status-page.js';
import { personaSubtitle } from './sillybunny-entity-subtitles.js';
import { getFolderId, getFolders, setFolder, setFolderExpanded, subscribe as subscribeFolders } from './sillybunny-folders.js';
import { animateListChange } from './sillybunny-motion.js';
import { createPersonaFilters } from './sillybunny-persona-filters.js';
import {
    addPersonasTagByName, getPersonaTags, isPersonaFavorite, renderPersonaTags, setPersonasFavorite, setPersonasTag, tagPickerItems,
} from './sillybunny-persona-labels.js';
import { registerPersonaView } from './sillybunny-persona-views.js';
import { accountStorage } from './util/AccountStorage.js';

const ROW_COUNT_KEY = 'Personas_PerPage';
// SillyTavern's own persona panel reads and writes this key too.
const GRID_KEY = 'Personas_GridView';
// `persona_sort_order` is SillyTavern's and knows only A-Z and Z-A, so the third order has a key of its own.
const FAVORITES_FIRST_KEY = 'SillyBunny_Personas_FavoritesFirst';
// The list of characters animates a change up to this many rows too.
const ANIMATED_ROW_LIMIT = 50;
const CHANGE_WEIGHT = { states: 0, persona: 1, avatar: 2, list: 3 };
const mountedLists = new WeakMap();

function element(tag, className = '') {
    const node = document.createElement(tag);
    node.className = className;
    return node;
}

function icon(name) {
    const node = element('i', `fa-solid fa-${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

/** @param {string} title What the user reads when it fails. */
function run(title, action) {
    Promise.resolve().then(action).catch(error => reportFailure(title, error));
}

function rowButton(label, glyph, action, { menu = false } = {}) {
    const node = element('button', 'ds-entity-row__button');
    node.type = 'button';
    node.title = label;
    node.setAttribute('aria-label', label);
    if (menu) {
        node.setAttribute('aria-haspopup', 'menu');
        node.setAttribute('aria-expanded', 'false');
    }
    node.append(icon(glyph));
    node.addEventListener('click', event => {
        event.stopPropagation();
        run(t`The persona list could not be updated`, () => action(node));
    });
    return node;
}

function menuItem(label, glyph, action, { failure = t`The persona list could not be updated`, ...options } = {}) {
    return { label, icon: `fa-solid fa-${glyph}`, onSelect: () => run(failure, action), ...options };
}

const batchSize = () => readListRowCount(accountStorage.getItem(ROW_COUNT_KEY));
const isGrid = () => accountStorage.getItem(GRID_KEY) === 'true';

function sortOrder() {
    return accountStorage.getItem(FAVORITES_FIRST_KEY) === 'true' ? 'favorites' : power_user.persona_sort_order;
}

function setSortOrder(order) {
    accountStorage.setItem(FAVORITES_FIRST_KEY, String(order === 'favorites'));
    power_user.persona_sort_order = order === 'desc' ? 'desc' : 'asc';
    saveSettingsDebounced();
}

function manageTags() {
    document.querySelector('#rm_characters_block .manageTags')?.click();
}

function openFolderManager() {
    return globalThis.SillyBunnyFolderManager?.open?.('personas')
        ?? import('./sillybunny-folder-manager.js').then(module => module.openFolderManager('personas'));
}

/** What a persona is besides the one in use, which its row shows as the list of characters shows the open one. */
function personaBadges(avatarId) {
    const state = getPersonaEditorStates(avatarId);
    return [
        [isPersonaFavorite(avatarId), 'star', t`Favorites`],
        [state.default, 'crown', t`Default Persona`],
        [state.locked.chat, 'lock', t`Persona Is Locked to the Current Chat`],
        [state.locked.character, 'link', t`Persona Is Locked to the Current Character`],
    ].filter(([shown]) => shown).map(([, glyph, label]) => {
        const badge = icon(glyph);
        badge.removeAttribute('aria-hidden');
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', label);
        badge.title = label;
        return badge;
    });
}

/**
 * @typedef {object} PersonaListState What Back restores.
 * @property {string} query
 * @property {number} batches
 * @property {number} scrollTop
 * @property {string|null} focusKey
 */

/**
 * Mounts the list of personas, which works like the lists of characters and groups: a click uses the persona, and the page
 * stays open.
 * @param {HTMLElement} container `#PersonaManagement`
 */
export function mountPersonaList(container) {
    if (!(container instanceof HTMLElement) || !container.matches('#PersonaManagement')) throw new TypeError('The persona list belongs in #PersonaManagement.');
    if (mountedLists.has(container)) return mountedLists.get(container);

    const rows = new Map();
    const factories = new WeakMap();
    const folderMotion = createFolderMotion();
    let allIds = [];
    let shownIds = [];
    let batches = 1;
    let avatarRevision = 0;
    let initialized = false;
    let destroyed = false;
    let revealing = false;
    let bulkBusy = false;
    let lastQuery = '';
    let listRequest = 0;
    let pendingChange = null;
    let refreshing = null;
    /** @type {PersonaListState|null} What the next reveal of the page restores. */
    let restoreState = null;

    const section = element('section', 'sb-character-list sb-persona-list');
    section.hidden = true;
    section.setAttribute('aria-label', t`Personas`);
    const header = createListHeader({
        title: t`Personas`,
        className: 'sb-character-list__header',
        actions: [
            { id: 'search', label: t`Search`, icon: 'magnifying-glass', toggle: true, onActivate: () => search.toggle() },
            { id: 'new', label: t`New`, icon: 'plus', onActivate: () => run(t`The persona list could not be updated`, createPersona) },
            {
                id: 'sort', label: t`View Options`, icon: 'caret-down', menu: true, toggle: true, onActivate: trigger => openViewMenu(trigger),
                main: { id: 'view', label: t`Grid View`, icon: 'table-cells-large', onActivate: () => setGrid(!isGrid()) },
            },
            { id: 'more', label: t`More…`, icon: 'ellipsis-vertical', menu: true, onActivate: openListMenu },
        ],
    });
    const viewControl = header.button('sort').parentElement;
    const stopFit = watchHeaderButton({
        bar: header.element, button: viewControl, title: header.element.querySelector('.sb-list-header__title'),
        menu: header.button('more'), controls: ['search', 'new', 'more'].map(id => header.button(id)),
    });
    const searchEntry = createSearchEntry({
        clearLabel: t`Clear Entry`, variant: 'bar', inputClassName: 'sb-persona-search',
        placeholder: t`Search…`, label: t`Search`, clearOnEscape: false,
    });
    const searchField = element('div', 'sb-character-list__search sb-list-search-bar');
    searchField.hidden = true;
    searchField.append(searchEntry.element);
    const searchStatus = element('div', 'sb-character-list__search-status');
    searchStatus.setAttribute('aria-live', 'polite');
    const filters = createPersonaFilters({
        onChange: () => {
            batches = 1;
            render();
        },
        onManageTags: manageTags,
    });
    const selectionHeader = element('header', 'sb-character-list__selection-header');
    const selectionBar = element('div', 'sb-character-list__selection-bar');
    const box = element('div', 'ds-entity-list sb-character-list__box');
    const rowsContainer = element('div', 'ds-entity-list__rows sb-character-list__rows sb-persona-list__rows');
    rowsContainer.setAttribute('role', 'list');
    const footer = element('div', 'ds-entity-list__footer');
    footer.hidden = true;
    const status = element('div', 'sb-character-list__status');
    status.hidden = true;
    const showMore = createListShowMore({ onShowMore: showMoreRows });
    footer.append(showMore.element);
    box.append(rowsContainer, footer, selectionBar);
    section.append(header.element, selectionHeader, searchField, filters.element, box, status, searchStatus);
    container.append(section);

    const search = createListSearch({
        field: searchField, input: searchEntry.input, trigger: header.button('search'), scope: section,
        status: searchStatus, scroller: box, debounce: 300, closeEmptyOnBlur: true,
        onChange: () => {
            batches = 1;
            render();
        },
    });

    const isOpen = () => !destroyed && !section.hidden && !section.closest('[hidden], [aria-hidden="true"]');

    function menu(trigger, title, sections, how = {}) {
        openActionMenu({ trigger, title, sections, ...how });
    }

    function openListMenu(trigger) {
        const transport = selector => () => document.querySelector(selector)?.click();
        menu(trigger, t`Personas`, [
            { items: viewControl.hidden ? [menuItem(t`View Options`, 'arrow-down-wide-short', () => openViewMenu(trigger, { folded: true }))] : [] },
            { items: [menuItem(t`Select`, 'check-double', () => selection.enter(null, trigger), { disabled: bulkBusy || !visibleRowKeys().length })] },
            { items: [
                menuItem(t`Manage Tags`, 'tags', manageTags),
                menuItem(t`Clear All Filters`, 'filter-circle-xmark', filters.clear, { disabled: !filters.isActive }),
            ] },
            { items: [menuItem(t`Rows Shown…`, 'list-ol', () => openRowCountMenu(trigger))] },
            { items: [menuItem(t`Manage Folders`, 'folder', openFolderManager, { failure: t`Manage Folders could not be opened` })] },
            { items: [menuItem(t`Backup`, 'file-export', transport('#personas_backup')), menuItem(t`Restore`, 'file-import', transport('#personas_restore'))] },
            { items: [menuItem(t`Usage Stats`, 'chart-simple', transport('.user_stats_button'))] },
            { items: [menuItem(t`Persona Settings`, 'gear', openSettings, { failure: t`Persona Settings could not be opened` })] },
        ].filter(({ items }) => items.length));
    }

    async function openSettings() {
        const { openPersonaSettings } = await import('./sillybunny-persona-settings.js');
        openPersonaSettings();
    }

    function setGrid(grid) {
        accountStorage.setItem(GRID_KEY, String(grid));
        syncView();
    }

    /** The first half of the split button names the view that it switches to. */
    function syncView() {
        const grid = isGrid();
        section.dataset.grid = String(grid);
        const button = header.button('view');
        button.title = grid ? t`List View` : t`Grid View`;
        button.setAttribute('aria-label', button.title);
        button.firstElementChild.className = `fa-solid fa-${grid ? 'list' : 'table-cells-large'}`;
        header.button('sort').setAttribute('aria-pressed', String(sortOrder() !== 'asc'));
    }

    /** `folded`: the split button gave way to the ⋮ menu, so the menu offers the views as well. */
    function openViewMenu(trigger, { folded = false } = {}) {
        const views = [[false, t`List`, 'list'], [true, t`Grid`, 'table-cells-large']].map(([grid, label, glyph]) => (
            menuItem(label, glyph, () => setGrid(grid), { kind: 'radio', checked: isGrid() === grid })
        ));
        menu(trigger, t`View Options`, [...(folded ? [{ title: t`View`, items: views }] : []), {
            title: t`Sort`,
            items: [['asc', t`A-Z`], ['desc', t`Z-A`], ['favorites', t`Favorites`]].map(([order, label]) => menuItem(label, 'arrow-down-wide-short', () => {
                setSortOrder(order);
                batches = 1;
                render();
            }, { kind: 'radio', checked: sortOrder() === order })),
        }]);
    }

    function openRowCountMenu(trigger) {
        const items = createRowCountItems(batchSize(), count => {
            accountStorage.setItem(ROW_COUNT_KEY, String(count));
            batches = 1;
            render();
        });
        menu(trigger, t`Rows Shown`, [{ title: t`Rows Shown`, items }]);
    }

    function openRowMenu(trigger, avatarId, how = {}) {
        const record = getPersonaRecord(avatarId);
        if (!record) return;
        const row = trigger.closest('.sb-persona-row');
        const select = row ? selection.menuItem(row) : null;
        menu(trigger, record.name, [
            ...(select ? [{ items: [select] }] : []),
            { items: [
                menuItem(t`Use This Persona`, 'circle-check', () => usePersona(avatarId), { failure: t`Your persona could not be switched to “${record.name}”`, disabled: getPersonaEditorStates(avatarId).inUse }),
                menuItem(t`Favorites`, 'star', () => setPersonasFavorite([avatarId], !isPersonaFavorite(avatarId)), { failure: t`Your favorite personas could not be updated`, kind: 'check', checked: isPersonaFavorite(avatarId) }),
            ] },
            { items: [
                menuItem(t`Duplicate`, 'copy', () => duplicatePersona(avatarId), { failure: t`Your persona “${record.name}” could not be duplicated` }),
                menuItem(t`Delete`, 'trash', () => deletePersonaRecord(avatarId), { failure: t`Your persona “${record.name}” could not be deleted`, danger: true }),
            ] },
        ], how);
    }

    const openEditor = target => objectNavigation.navigate(target, { from: () => ({ kind: 'persona-list' }) });
    const createPersona = () => openEditor({ kind: 'persona-create' });

    async function duplicatePersona(avatarId) {
        const duplicatedId = await duplicatePersonaRecord(avatarId);
        if (duplicatedId) await reveal(duplicatedId);
    }

    const existingSelected = () => selection.selectedKeys.filter(avatarId => getPersonaRecord(avatarId));

    async function bulkAction(action, actionId = null) {
        const avatarIds = existingSelected();
        if (bulkBusy || !avatarIds.length) return;
        bulkBusy = true;
        selection.setBusy(true, actionId);
        try {
            if (await action(avatarIds) !== false) selection.exit();
        } finally {
            bulkBusy = false;
            selection.setBusy(false);
        }
    }

    function moveSelected() {
        const avatarIds = existingSelected();
        if (!avatarIds.length) return;
        const folders = getFolders('personas');
        const folderOf = avatarId => {
            const folderId = getFolderId('personas', avatarId);
            return folders.some(folder => folder.id === folderId) ? folderId : null;
        };
        const item = (label, folderId) => menuItem(label, 'folder', () => {
            setFolder('personas', avatarIds, folderId);
            selection.exit();
        }, { failure: t`The selected personas could not be moved`, kind: 'radio', checked: avatarIds.every(avatarId => folderOf(avatarId) === folderId) });
        menu(selectionBar.querySelector('[data-action-id="folder"]'), t`Move to Folder`, [
            { items: [item(t`No Folder`, null), ...folders.map(folder => item(folder.name, folder.id))] },
        ]);
    }

    const favoriteSelected = avatarIds => setPersonasFavorite(avatarIds, !avatarIds.every(isPersonaFavorite));

    /** Ticks the tags that every selected persona has. A pick gives a tag to all of them, or takes it from all. */
    function tagSelected() {
        const avatarIds = existingSelected();
        if (!avatarIds.length) return;
        const isApplied = tagId => avatarIds.every(avatarId => getPersonaTags(avatarId).some(tag => tag.id === tagId));
        const picker = openPicker({
            trigger: selectionBar.querySelector('[data-action-id="tag"]'), title: t`Tag`, multiple: true, items: tagPickerItems(), bounds: section,
            getItemState: tagId => (isApplied(tagId) ? 'selected' : null),
            onSelect: tagId => run(t`The tags on your personas could not be updated`, () => setPersonasTag(avatarIds, tagId, !isApplied(tagId))),
            create: {
                label: text => t`Create Tag ${text}`,
                onCreate: name => run(t`The tags on your personas could not be updated`, async () => {
                    await addPersonasTagByName(avatarIds, name);
                    picker.refresh(tagPickerItems());
                }),
            },
        });
    }

    async function duplicateSelected(avatarIds) {
        for (const avatarId of avatarIds) await duplicatePersonaRecord(avatarId);
    }

    async function deleteSelected(avatarIds) {
        const text = avatarIds.length === 1 ? t`Delete this persona? This cannot be undone.` : t`Delete ${avatarIds.length} personas? This cannot be undone.`;
        if (!await confirmDestructiveAction({ text, confirmLabel: t`Delete` })) return false;
        const states = avatarIds.map(avatarId => getPersonaEditorStates(avatarId));
        const deleted = [];
        // One confirmation covers the set, so each persona goes through the single delete without its own.
        for (const [index, avatarId] of avatarIds.entries()) {
            if (await deletePersonaRecord(avatarId, { silent: true })) deleted.push(states[index]);
        }
        if (deleted.some(state => state.default)) {
            globalThis.toastr?.warning(t`The default persona was deleted. You will need to set a new default persona.`, t`Default persona deleted`);
        }
        if (deleted.some(state => state.locked.chat)) {
            globalThis.toastr?.warning(t`The locked persona was deleted. You will need to set a new persona for this chat.`, t`Persona deleted`);
        }
    }

    function rowContent(entry) {
        const { name, descriptor } = getPersonaRecord(entry.avatarId);
        return { label: name, subtitle: personaSubtitle(descriptor), badges: personaBadges(entry.avatarId) };
    }

    function createRow(entry) {
        if (entry.kind === 'folder') {
            const factory = createFolderRow(entry);
            factories.set(factory.row, factory);
            return factory.row;
        }
        const { avatarId } = entry;
        const factory = createEntityRow({
            key: entry.key,
            ...rowContent(entry),
            avatar: { src: getThumbnailUrlForViewport('persona', avatarId, isFirefox()), alt: '' },
            tags: true,
            suffix: [
                rowButton(t`Edit`, 'pen', () => openEditor({ kind: 'persona-editor', id: avatarId })),
                rowButton(t`Actions for ${getPersonaRecord(avatarId).name}`, 'ellipsis-vertical', trigger => openRowMenu(trigger, avatarId), { menu: true }),
            ],
            activation: 'activate',
            compatClasses: { row: ['sb-persona-row', 'entity_block'], badge: ['sb-persona-row-badges'], tags: ['tags', 'tags_inline'] },
            attributes: { 'data-avatar-id': avatarId, 'data-avatar-revision': String(avatarRevision) },
        });
        const dot = element('span', 'sb-character-list__active-dot');
        dot.setAttribute('aria-hidden', 'true');
        factories.set(factory.row, Object.assign(factory, { dot }));
        return factory.row;
    }

    function updateRow(row, entry) {
        const factory = factories.get(row);
        if (entry.kind === 'folder') {
            factory.update(entry);
            return;
        }
        const changes = rowContent(entry);
        if (row.dataset.avatarRevision !== String(avatarRevision)) {
            changes.avatar = { src: getThumbnailUrlForViewport('persona', entry.avatarId, true), alt: '' };
            changes.attributes = { 'data-avatar-revision': String(avatarRevision) };
        }
        factory.update(changes);
        factory.slots.title.prepend(factory.dot);
        const tagSignature = JSON.stringify(getPersonaTags(entry.avatarId).map(({ id, name, color, color2, is_hidden_on_character_card: hidden }) => [id, name, color, color2, hidden]));
        if (factory.tagSignature !== tagSignature) {
            factory.tagSignature = tagSignature;
            renderPersonaTags(factory.slots.tags, entry.avatarId);
        }
        const more = factory.slots.suffix.lastElementChild;
        more.title = t`Actions for ${changes.label}`;
        more.setAttribute('aria-label', more.title);
        const { inUse } = getPersonaEditorStates(entry.avatarId);
        row.classList.toggle('is-active-entity', inUse);
        // Before the row is in the page, because a fill that comes later fades in over the motion of its folder.
        row.classList.toggle('is-selected', inUse && !selection.isActive);
        if (inUse) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
    }

    /** Folder headers, each followed by its personas while it is open, then the personas that are in no folder. */
    function buildEntries() {
        const filtered = Boolean(search.query.trim()) || filters.isActive;
        const folders = getFolders('personas');
        const members = new Map(folders.map(folder => [folder.id, []]));
        const unfiled = [];
        for (const avatarId of shownIds) (members.get(getFolderId('personas', avatarId)) ?? unfiled).push(avatarId);
        const personaEntry = (avatarId, folderId) => ({ kind: 'persona', key: entityKey('persona', avatarId), avatarId, folderId });
        return [
            ...folders.filter(folder => !filtered || members.get(folder.id).length).flatMap(folder => {
                const avatarIds = members.get(folder.id);
                const expanded = filtered || folder.expanded;
                return [{
                    kind: 'folder', key: `folder:personas:${folder.id}`, scope: 'personas', folder: { ...folder, scope: 'personas' },
                    count: avatarIds.length, countLabel: folderCountLabel(avatarIds.length, 'personas'),
                    expanded, temporaryExpansion: filtered, inert: selection.isActive,
                }, ...(expanded ? avatarIds.map(avatarId => personaEntry(avatarId, folder.id)) : [])];
            }),
            ...unfiled.map(avatarId => personaEntry(avatarId, null)),
        ];
    }

    function renderStatus(hasRows) {
        const empty = !allIds.length;
        box.hidden = !hasRows;
        status.hidden = hasRows;
        if (hasRows) return;
        status.replaceChildren(createStatusPage({
            state: empty ? 'empty' : 'no-results',
            icon: empty ? 'user' : 'magnifying-glass',
            title: empty ? t`No Personas` : t`No Results Found`,
            description: empty ? undefined : t`Try a different search`,
            compact: true,
            actions: [
                ...(empty ? [{ label: t`New`, primary: true, onActivate: () => run(t`The persona list could not be updated`, createPersona) }] : []),
                ...(filters.isActive ? [{ label: t`Clear All Filters`, onActivate: filters.clear }] : []),
            ],
        }).element);
    }

    function render() {
        if (destroyed) return;
        if (initialized && !revealing && !isOpen()) {
            queueChange('states');
            return;
        }
        allIds = allIds.filter(avatarId => getPersonaRecord(avatarId));
        filters.setPersonas(allIds);
        shownIds = getPersonaDisplayAvatars(allIds, search.query).filter(filters.matches);
        if (sortOrder() === 'favorites' && !search.query) shownIds.sort((left, right) => Number(isPersonaFavorite(right)) - Number(isPersonaFavorite(left)));
        const entries = buildEntries();
        const size = batchSize();
        batches = Math.min(batches, Math.max(1, Math.ceil(entries.length / size)));
        const shown = entries.slice(0, batches * size);
        header.setSubtitle(folderCountLabel(allIds.length, 'personas'));
        syncView();
        renderStatus(entries.length > 0);
        showMore.update({ shown: shown.length, total: entries.length });
        footer.hidden = showMore.isComplete;
        const updateRows = () => {
            const kept = new Set(shown.map(entry => entry.key));
            for (const [key, { row }] of rows) {
                if (!kept.has(key)) releaseTagChips(row);
            }
            reconcileRows({ container: rowsContainer, cache: rows, entries: shown, key: entry => entry.key, signature: entry => entry.kind, create: createRow, update: updateRow });
            decorateFolderSections(rowsContainer);
            folderMotion.reveal(rowsContainer);
        };
        // A folder moves its own rows, and a search redraws while the user types.
        if (isOpen() && rows.size && !folderMotion.pending && lastQuery === search.query && shown.length <= ANIMATED_ROW_LIMIT) {
            animateListChange(rowsContainer, updateRows, { key: entityRowMotionKey });
        } else {
            updateRows();
        }
        lastQuery = search.query;
        if (selection.isActive) selection.decorate({ prune: true });
        syncSelection();
        search.report(shownIds.length, allIds.length);
    }

    /** Selection mode hides which persona is in use, and takes the folders and the rows' own buttons out of use. */
    function syncSelection() {
        const active = selection.isActive;
        if (active) filters.closePicker();
        for (const row of rowsContainer.children) {
            if (rowEntry(row)?.kind === 'folder') {
                row.inert = active;
                row.tabIndex = active ? -1 : 0;
                if (active) row.setAttribute('aria-disabled', 'true');
                else row.removeAttribute('aria-disabled');
                continue;
            }
            row.classList.toggle('is-selected', !active && row.classList.contains('is-active-entity'));
            factories.get(row).slots.suffix.inert = active;
        }
    }

    function showMoreRows() {
        const shownBefore = rowsContainer.children.length;
        const active = document.activeElement;
        batches++;
        render();
        // A button that hides itself would drop the keyboard focus: continue at the first row that was added.
        if (showMore.isComplete && (active === showMore.button || !section.contains(active))) {
            // Straight from a control after the list, the focus would count as Shift+Tab, which enters the list at its last row.
            active?.blur();
            rowsContainer.children[shownBefore]?.focus({ preventScroll: true });
        }
    }

    /** Rows that were never on screen have an estimated height, so the row moves once the ones around it are drawn. */
    function showRow(row) {
        const show = () => row?.scrollIntoView?.({ block: 'nearest' });
        show();
        requestAnimationFrame(() => requestAnimationFrame(show));
    }

    /** Loads the batch that holds the persona. The list only grows, so this never hides a batch that was shown. */
    function loadBatchOf(avatarId) {
        const index = buildEntries().findIndex(entry => entry.avatarId === avatarId);
        if (index >= 0) batches = Math.max(batches, Math.floor(index / batchSize()) + 1);
    }

    /**
     * Shows a persona in the list and moves the focus to its row: it clears a search and filters that leave it out, opens its
     * folder and loads its batch.
     * @param {string} avatarId
     * @returns {Promise<boolean>} False when the persona is not in the list.
     */
    async function reveal(avatarId) {
        await refreshing;
        if (destroyed || !allIds.includes(avatarId)) return false;
        if (!shownIds.includes(avatarId)) {
            search.setQuery('', { notify: false });
            search.close({ focus: false, animate: false });
            filters.clear();
        }
        const folderId = getFolderId('personas', avatarId);
        if (getFolders('personas').some(folder => folder.id === folderId && !folder.expanded)) setFolderExpanded('personas', folderId, true);
        loadBatchOf(avatarId);
        render();
        const row = rows.get(entityKey('persona', avatarId))?.row;
        showRow(row);
        row?.focus({ preventScroll: true });
        return Boolean(row);
    }

    async function applyChange(change) {
        if (change === 'list') {
            const request = ++listRequest;
            const avatarIds = await listPersonaAvatars();
            if (destroyed || request !== listRequest) return;
            allIds = avatarIds;
        }
        if (change === 'list' || change === 'avatar') avatarRevision++;
        render();
    }

    function queueChange(change) {
        if (!pendingChange || CHANGE_WEIGHT[change] > CHANGE_WEIGHT[pendingChange]) pendingChange = change;
    }

    async function applyPendingChanges() {
        while (!destroyed && pendingChange) {
            const change = pendingChange;
            pendingChange = null;
            try {
                await applyChange(change);
            } catch (error) {
                queueChange(change);
                throw error;
            }
        }
    }

    function captureState() {
        return {
            query: search.query, batches, scrollTop: box.scrollTop,
            focusKey: document.activeElement?.closest('[data-sb-list-key]')?.dataset.sbListKey ?? null,
        };
    }

    function refresh(change) {
        if (destroyed) return Promise.resolve();
        queueChange(change);
        if (!initialized || !isOpen()) return Promise.resolve();
        refreshing ??= Promise.resolve().then(applyPendingChanges).finally(() => { refreshing = null; });
        return refreshing;
    }

    const visibleRowKeys = () => [...rowsContainer.children].map(row => row.dataset.avatarId).filter(Boolean);
    const selection = createSelectionMode({
        root: section, list: rowsContainer, header: selectionHeader, actionBar: selectionBar,
        rowSelector: '.sb-persona-row', getKey: row => row.dataset.avatarId,
        iconOnlyAtNarrow: true,
        getRangeKeys: visibleRowKeys,
        canEnter: () => !bulkBusy && visibleRowKeys().length > 0,
        openRowMenu: (row, how) => openRowMenu(how.trigger, row.dataset.avatarId, how),
        actions: [
            { id: 'favorite', label: t`Favorite`, icon: 'fa-solid fa-star', onActivate: () => run(t`Your favorite personas could not be updated`, () => bulkAction(favoriteSelected, 'favorite')) },
            { id: 'tag', label: t`Tag`, icon: 'fa-solid fa-tags', onActivate: tagSelected },
            { id: 'folder', label: t`Move to Folder`, icon: 'fa-solid fa-folder', onActivate: moveSelected },
            { id: 'duplicate', label: t`Duplicate`, icon: 'fa-solid fa-copy', onActivate: () => run(t`Not all selected personas could be duplicated`, () => bulkAction(duplicateSelected, 'duplicate')) },
            { id: 'delete', label: t`Delete`, icon: 'fa-solid fa-trash', danger: true, onActivate: () => run(t`Not all selected personas could be deleted`, () => bulkAction(deleteSelected, 'delete')) },
        ],
        onChange: syncSelection, onExit: syncSelection,
    });
    const unbindRows = bindListKeyboard(rowsContainer, {
        rowSelector: '.ds-entity-row--activatable:not([aria-disabled="true"])',
        trailingStops: () => [showMore.button],
        onOpen: row => {
            const entry = rowEntry(row);
            if (selection.isActive || !entry) return true;
            if (entry.kind === 'persona') run(t`Your persona could not be switched to “${getPersonaRecord(entry.avatarId)?.name ?? ''}”`, () => usePersona(entry.avatarId));
            else if (!entry.temporaryExpansion) {
                folderMotion.toggle(row, entry.expanded, () => setFolderExpanded('personas', entry.folder.id, !entry.expanded));
                row.focus({ preventScroll: true });
            }
            return true;
        },
    });
    const unregisterView = registerPersonaView({ isOpen, refresh });
    const unregisterDestination = objectNavigation.register('persona-list', {
        async open(_target, { restore = null, isCurrent }) {
            restoreState = restore;
            const opened = await globalThis.SillyBunnyShell.openTab('characters', 'persona');
            return Boolean(opened) && isCurrent();
        },
        captureState,
    });
    const unsubscribeFolders = subscribeFolders(({ scope }) => {
        if (!scope || scope === 'personas') render();
    });

    const controller = {
        ready: null,
        reveal,
        /** Draws what changed while the page was hidden, before it is shown. */
        async prepareReveal() {
            if (destroyed) return;
            revealing = true;
            try {
                queueChange('states');
                if (restoreState) {
                    search.setQuery(restoreState.query, { notify: false });
                    if (restoreState.query) search.open({ focus: false, animate: false });
                    else search.close({ focus: false, animate: false });
                    batches = restoreState.batches;
                }
                await applyPendingChanges();
                if (!restoreState) {
                    const before = batches;
                    loadBatchOf(Object.keys(power_user.personas).find(avatarId => getPersonaEditorStates(avatarId).inUse));
                    if (batches !== before) render();
                }
            } finally { revealing = false; }
        },
        /** The page is on screen: Back returns to where the user was, any other way shows the persona in use. */
        onReveal() {
            const state = restoreState;
            restoreState = null;
            if (!state) {
                showRow(rowsContainer.querySelector('[aria-current="true"]'));
                return;
            }
            box.scrollTop = state.scrollTop;
            rows.get(state.focusKey)?.row?.focus({ preventScroll: true });
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            if ([...section.querySelectorAll('[aria-haspopup="menu"]')].some(trigger => isActionMenuOpen(trigger))) closeActionMenu({ animate: false });
            unregisterView();
            unregisterDestination();
            unsubscribeFolders();
            stopFit();
            unbindRows();
            selection.destroy();
            search.destroy();
            showMore.destroy();
            filters.destroy();
            for (const { row } of rows.values()) releaseTagChips(row);
            header.destroy();
            section.remove();
            container.classList.remove('sb-persona-list-mounted');
            mountedLists.delete(container);
        },
    };
    mountedLists.set(container, controller);
    controller.ready = applyChange('list').then(() => {
        if (destroyed) return;
        initialized = true;
        section.hidden = false;
        section.dataset.mounted = 'true';
        container.classList.add('sb-persona-list-mounted');
    }).catch(error => {
        controller.destroy();
        throw error;
    });
    return controller;
}
