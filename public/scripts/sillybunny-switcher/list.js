/**
 * The search field and the tree of the quick switcher. The focus stays in the field and the keys move the active row, as in the
 * shared picker, whose groups neither open and close nor hold rows of their own such as the Scenario Notes.
 */

import { t } from '../i18n.js';
import { createSearchEntry } from '../sillybunny-editor/search-entry.js';
import { createStatusPage } from '../sillybunny-editor/status-page.js';
import { setFolderExpanded } from '../sillybunny-folders.js';
import { readSections, switcherViews } from './library.js';
import { limitSections, locateCurrent, queryWords, searchSections } from './model.js';

const BATCH_SIZE = 50;
const ROWS_PER_PAGE_KEY = 8;
let nextId = 0;

/**
 * @typedef {object} ScenarioNotes The notes of the persona in use. Each chat mode keeps its own selection.
 * @property {() => { id: string, name: string }[]} list
 * @property {() => string[]} active
 * @property {(ids: string[]) => Promise<void>|void} set
 * @property {() => void} edit Opens them in the persona editor.
 */

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

export function icon(name, className = '') {
    const node = element('i', `fa-solid fa-${name} ${className}`.trim());
    node.setAttribute('aria-hidden', 'true');
    return node;
}

function textColumn(title, subtitle) {
    const text = element('div', 'sb-switcher__text');
    text.append(element('div', 'sb-switcher__title', title));
    if (subtitle) text.append(element('div', 'sb-switcher__subtitle', subtitle));
    return text;
}

/**
 * @param {object} options
 * @param {ScenarioNotes} options.notes
 * @param {(item: import('./model.js').SwitcherItem) => void} options.onPick
 * @param {() => void} options.onLeave Closes the switcher for a page that a row opens.
 * @param {() => void} options.onResize
 */
export function createSwitcherList({ notes, onPick, onLeave, onResize }) {
    const list = element('div', 'sb-switcher__list');
    list.id = `sb-switcher-list-${++nextId}`;
    list.setAttribute('role', 'tree');
    // Chromium makes a scroller without focusable content a Tab stop of its own.
    list.tabIndex = -1;
    const status = element('div', 'sb-switcher__status');
    status.setAttribute('aria-live', 'polite');
    const search = createSearchEntry({ variant: 'bar', clearLabel: t`Clear Entry`, className: 'sb-switcher__search', clearOnEscape: true, onInput: () => { limit = BATCH_SIZE; render(); } });
    const { input } = search;
    for (const [name, value] of Object.entries({
        role: 'combobox', 'aria-haspopup': 'tree', 'aria-expanded': 'true', 'aria-controls': list.id, 'aria-autocomplete': 'list', autocomplete: 'off',
    })) input.setAttribute(name, value);

    /** @type {{ key: string, node: HTMLElement, run: () => void }[]} */
    let rows = [];
    let active = null;
    let view = '';
    let limit = BATCH_SIZE;
    let notesOpen = false;
    let destroyed = false;
    /** The folder that holds the current item is open for this visit, without a change of the stored state. */
    let visitedFolder = null;

    function activate(row, { scroll = true } = {}) {
        active?.node.classList.remove('is-active');
        active = row ?? null;
        if (!active) {
            input.removeAttribute('aria-activedescendant');
            return;
        }
        active.node.classList.add('is-active');
        input.setAttribute('aria-activedescendant', active.node.id);
        if (scroll) active.node.scrollIntoView?.({ block: 'nearest' });
    }

    function addRow(host, key, className, run) {
        const node = element('div', `sb-switcher__row ${className}`);
        node.id = `sb-switcher-row-${++nextId}`;
        node.setAttribute('role', 'treeitem');
        node.dataset.sbListKey = key;
        const row = { key, node, run };
        // Keep focus in the search field when pressing a row without blocking drags on the list's own scrollbar.
        node.addEventListener('mousedown', event => event.preventDefault());
        node.addEventListener('click', () => {
            activate(row, { scroll: false });
            run();
        });
        node.addEventListener('pointermove', event => {
            if (event.pointerType === 'mouse' && active !== row) activate(row, { scroll: false });
        });
        host.append(node);
        rows.push(row);
        return node;
    }

    function addGroup(host, owner, className, label) {
        const group = element('div', className);
        group.id = `sb-switcher-group-${++nextId}`;
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label);
        owner?.setAttribute('aria-owns', group.id);
        host.append(group);
        return group;
    }

    function setExpanded(node, expanded) {
        node.setAttribute('aria-expanded', String(expanded));
        node.append(icon('chevron-down', 'sb-switcher__chevron'));
    }

    async function toggleNote(id) {
        const ids = notes.active();
        try {
            await notes.set(ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]);
        } catch (error) {
            console.error('[SillyBunny] Could not change the Scenario Notes:', error);
            globalThis.toastr?.error(error?.message ?? String(error));
        }
        render({ keepPlace: true });
    }

    function addNotes(host, owner, offered) {
        const group = addGroup(host, owner, 'sb-switcher__notes', t`Scenario Notes`);
        const activeIds = notes.active();
        for (const { id, name } of offered) {
            const isOn = activeIds.includes(id);
            const node = addRow(group, `note:${id}`, 'sb-switcher__note', () => void toggleNote(id));
            node.setAttribute('aria-checked', String(isOn));
            const box = element('span', 'sb-switcher__box');
            if (isOn) box.append(icon('check'));
            node.append(box, textColumn(name));
        }
        addRow(group, 'notes:edit', 'sb-switcher__note', () => {
            onLeave();
            notes.edit();
        }).append(icon('pen', 'sb-switcher__glyph'), textColumn(t`Edit Scenario Notes`));
    }

    function addItem(host, item) {
        const offered = item.current && item.kind === 'personas' ? notes.list() : [];
        const node = addRow(host, `${item.kind}:${item.id}`, 'sb-switcher__item', () => {
            if (!offered.length) {
                onPick(item);
                return;
            }
            notesOpen = !notesOpen;
            render({ keepPlace: true });
            if (notesOpen) revealChildren();
        });
        const avatar = item.avatar() ?? icon('user');
        avatar.classList.add('sb-switcher__avatar');
        const text = textColumn(item.label, item.subtitle);
        node.append(avatar, text);
        node.setAttribute('aria-selected', String(item.current));
        if (item.current) node.append(icon('check', 'sb-switcher__check'));
        if (!offered.length) return;
        const count = offered.filter(({ id }) => notes.active().includes(id)).length;
        if (count && !notesOpen) text.append(element('div', 'sb-switcher__subtitle', count === 1 ? t`1 Scenario Note on` : t`${count} Scenario Notes on`));
        setExpanded(node, notesOpen);
        if (notesOpen) addNotes(host, node, offered);
    }

    function addSection({ title, folder, items }, isSearch) {
        const section = addGroup(list, null, 'sb-switcher__section', title || switcherViews()[view].label);
        if (!folder) {
            if (title) {
                const heading = element('div', 'sb-switcher__heading', title);
                heading.setAttribute('aria-hidden', 'true');
                section.append(heading);
            }
            for (const item of items) addItem(section, item);
            return;
        }
        const isVisited = visitedFolder === folder.id;
        const isOpen = folder.expanded || isVisited;
        const node = addRow(section, `folder:${folder.id}`, 'sb-switcher__folder', () => {
            if (isSearch) return;
            visitedFolder = isVisited ? null : visitedFolder;
            // The list of characters, groups or personas shares this state.
            if (!isVisited || folder.expanded) setFolderExpanded(view, folder.id, !isOpen);
            render({ keepPlace: true });
            if (!isOpen) revealChildren();
        });
        const dot = element('span', 'sb-switcher__dot');
        if (folder.color) dot.style.setProperty('--sb-folder-color', folder.color);
        const count = element('span', 'sb-switcher__count', String(items.length));
        node.append(dot, element('div', 'sb-switcher__title', folder.name), count);
        setExpanded(node, isOpen);
        if (!isOpen) return;
        const members = addGroup(section, node, 'sb-switcher__members', folder.name);
        for (const item of items) addItem(members, item);
    }

    function centerActive() {
        if (active) list.scrollTop = active.node.offsetTop - (list.clientHeight - active.node.offsetHeight) / 2;
    }

    /** Shows what the active row has just opened, as far as the row itself stays in view. */
    function revealChildren() {
        document.getElementById(active?.node.getAttribute('aria-owns') ?? '')?.scrollIntoView?.({ block: 'nearest' });
        active?.node.scrollIntoView?.({ block: 'nearest' });
    }

    /**
     * @param {object} [options]
     * @param {boolean} [options.keepPlace] Keeps the active row and the scroll position.
     * @param {string} [options.activeKey] The row to make active and to show.
     */
    function render({ keepPlace = false, activeKey = '' } = {}) {
        if (destroyed) return;
        const words = queryWords(input.value);
        const wanted = activeKey || (keepPlace ? active?.key : '');
        const scrollTop = keepPlace ? list.scrollTop : 0;
        const found = searchSections(readSections(view), words);
        const { sections, next } = limitSections(found, limit);
        rows = [];
        active = null;
        list.replaceChildren();
        for (const section of sections) addSection(section, words.length > 0);
        if (next) {
            const more = addRow(list, 'more', 'sb-switcher__more', () => {
                limit += BATCH_SIZE;
                render({ keepPlace: true, activeKey: `${next.kind}:${next.id}` });
            });
            more.append(element('div', 'sb-switcher__title', t`Show More`));
        }
        list.hidden = !rows.length;
        input.setAttribute('aria-expanded', String(rows.length > 0));
        status.replaceChildren(...(rows.length ? [] : [createStatusPage({
            state: words.length ? 'no-results' : 'empty', icon: words.length ? 'magnifying-glass' : 'user',
            title: words.length ? t`No Results Found` : switcherViews()[view].emptyTitle,
            description: words.length ? t`Try a different search` : undefined, compact: true,
        }).element]));
        onResize();
        list.scrollTop = scrollTop;
        const isItem = row => row.node.classList.contains('sb-switcher__item');
        const current = words.length ? null : rows.find(row => row.node.getAttribute('aria-selected') === 'true');
        activate(rows.find(row => row.key === wanted) ?? current ?? rows.find(isItem) ?? rows[0], { scroll: !keepPlace || Boolean(activeKey) });
    }

    /** Opens the folder of the current item, or loads the batches down to it. */
    function show(nextView) {
        view = nextView;
        limit = BATCH_SIZE;
        const { searchLabel, placeholder } = switcherViews()[view];
        input.placeholder = placeholder;
        input.setAttribute('aria-label', searchLabel);
        list.setAttribute('aria-label', switcherViews()[view].label);
        const place = locateCurrent(readSections(view));
        visitedFolder = place?.folderId ?? null;
        if (place) limit = Math.ceil((place.position + 1) / BATCH_SIZE) * BATCH_SIZE;
        render();
        centerActive();
    }

    function handleKeydown(event) {
        if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const index = rows.indexOf(active);
        const target = { ArrowDown: index + 1, ArrowUp: index - 1, PageDown: index + ROWS_PER_PAGE_KEY, PageUp: index - ROWS_PER_PAGE_KEY }[event.key];
        if (target !== undefined) {
            event.preventDefault();
            activate(rows[Math.min(rows.length - 1, Math.max(0, target))]);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            active?.run();
        } else if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !input.value && active?.node.hasAttribute('aria-expanded')) {
            // In an empty field these keys move no caret, so they close and open a row, as in any tree.
            if ((active.node.getAttribute('aria-expanded') === 'true') === (event.key === 'ArrowRight')) return;
            event.preventDefault();
            active.run();
        }
    }

    input.addEventListener('keydown', handleKeydown);

    return {
        search, list, status, show,
        refresh: () => render({ keepPlace: true }),
        centerActive,
        handleKeydown,
        get view() { return view; },
        destroy: () => {
            destroyed = true;
            search.destroy();
        },
    };
}
