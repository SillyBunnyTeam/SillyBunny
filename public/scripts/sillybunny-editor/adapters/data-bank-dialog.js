import { t } from '../../i18n.js';
import { openActionMenu } from '../../sillybunny-action-menu.js';
import { bindListFocus } from '../list-focus.js';
import { createListSearch } from '../list-search.js';
import { createSelectionMode } from '../selection-mode.js';
import { createStatusPage } from '../status-page.js';

// The rows and their lists are shared entity rows, which this deferred panel sheet draws. The idle activation skips panel sheets, so the manager requests it.
const ENTITY_LIST_STYLESHEET = { href: 'css/sillybunny-entity-list.css?v=9f07c2a9b6', id: 'deferred-entity-list-css' };

/**
 * Resolves when the row sheet applies. A failed load resolves too, so the manager opens unstyled instead of not at all.
 * The caller waits for it before it opens the Window, because the rows are built before the Window exists.
 * @returns {Promise<void>}
 */
export async function loadDataBankStyles() {
    try {
        await globalThis.SillyBunnyAssets?.loadStylesheetAsync?.(ENTITY_LIST_STYLESHEET.href, { id: ENTITY_LIST_STYLESHEET.id });
    } catch (error) {
        console.warn('Failed to load the entity list stylesheet:', error);
    }
}

/** The selection mode of the open dialog: the menu of a row offers its Select item. */
let activeSelection = null;
/** @type {WeakMap<HTMLElement, (how?: { point?: { x: number, y: number }|null, keyboard?: boolean }) => void>} */
const rowMenus = new WeakMap();

function iconButton(label, glyph, className = '', base = 'sb-dialog__icon-button') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `${base} ${className}`.trim();
    button.title = label;
    button.setAttribute('aria-label', label);
    const icon = document.createElement('i');
    icon.className = `fa-solid fa-${glyph}`;
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return button;
}

function getFramePage(popup) {
    const page = popup?.dlg;
    if (!(page instanceof HTMLElement)) {
        throw new TypeError('The Data Bank manager needs a framed Popup page.');
    }
    return page;
}

function getSortItems(select) {
    return [...select.options].map(option => ({
        label: option.textContent.trim(),
        icon: 'fa-solid fa-arrow-down-a-z',
        kind: 'radio',
        checked: option.selected,
        onSelect: () => {
            select.selectedIndex = [...select.options].indexOf(option);
            select.dispatchEvent(new Event('change', { bubbles: true }));
        },
    }));
}

/** Keep the upstream controls as the source of truth while giving the manager shared Window chrome. */
export function frameDataBankManager(popup, { onSearch, onClose, sort = null } = {}) {
    const page = getFramePage(popup);
    page.classList.add('sb-data-bank-window');
    const header = page.querySelector(':scope > .sb-dialog__header');
    const body = page.querySelector('.popup-content');
    const searchInput = popup.dlg.querySelector('#attachmentSearch');
    const sortSelect = popup.dlg.querySelector('#attachmentSort');
    const bulkLabel = popup.dlg.querySelector('.attachmentsBulkEditButton');
    const managerRoot = popup.dlg.querySelector('.dataBankAttachments');
    if (!(header instanceof HTMLElement) || !(body instanceof HTMLElement) || !(searchInput instanceof HTMLInputElement)
        || !(sortSelect instanceof HTMLSelectElement) || !(bulkLabel instanceof HTMLElement) || !(managerRoot instanceof HTMLElement)) {
        throw new TypeError('The Data Bank manager is missing its source controls.');
    }

    const headerStart = document.createElement('div');
    headerStart.className = 'sb-dialog__header-start';
    const headerEnd = document.createElement('div');
    headerEnd.className = 'sb-dialog__header-end';
    header.prepend(headerStart);
    const responseControls = header.querySelector(':scope > .popup-controls');
    if (responseControls) headerEnd.append(responseControls);
    const closeButton = popup.closeButton;
    if (closeButton instanceof HTMLElement) {
        headerEnd.append(closeButton);
        header.append(headerEnd);
    } else {
        header.append(headerEnd);
    }

    const searchField = document.createElement('label');
    searchField.className = 'sb-dialog__search sb-data-bank-search';
    searchField.id = 'data-bank-search-field';
    searchField.hidden = true;
    const searchEntry = document.createElement('span');
    searchEntry.className = 'sb-dialog__search-entry';
    const searchIcon = document.createElement('i');
    searchIcon.className = 'fa-solid fa-magnifying-glass';
    searchIcon.setAttribute('aria-hidden', 'true');
    searchEntry.append(searchIcon);
    searchInput.classList.add('sb-dialog__entry', 'sb-dialog__search-input');
    searchEntry.append(searchInput);
    searchField.append(searchEntry);
    header.after(searchField);

    const status = document.createElement('div');
    status.className = 'sb-dialog__status data-bank-search-status';
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    managerRoot.append(status);
    const emptySearch = createStatusPage({ state: 'no-results', title: t`No Results Found`, description: t`Try a different search`, compact: true });
    emptySearch.element.classList.add('data-bank-empty-search');
    emptySearch.element.hidden = true;
    managerRoot.append(emptySearch.element);

    const searchToggle = iconButton(t`Search`, 'magnifying-glass', 'sb-data-bank-search-toggle');
    searchToggle.setAttribute('aria-controls', searchField.id);
    headerStart.prepend(searchToggle);
    const search = createListSearch({
        field: searchField,
        input: searchInput,
        trigger: searchToggle,
        scope: page,
        scroller: body,
        status,
        collapsed: true,
        debounce: 300,
        escapeClearsFirst: true,
        onChange: query => onSearch?.(query),
    });
    const toggleSearch = () => search.toggle();
    searchToggle.addEventListener('click', toggleSearch);

    const sortButton = iconButton(t`Sort`, 'arrow-down-wide-short', 'sb-data-bank-sort');
    // SillyTavern sorts the rows by the saved order but leaves the select on its first option.
    if (sort) {
        for (const option of sortSelect.options) option.selected = option.dataset.sortField === sort.field && option.dataset.sortOrder === sort.order;
    }
    const syncSort = () => {
        const option = sortSelect.selectedOptions[0];
        sortButton.setAttribute('aria-pressed', String(option?.dataset.sortField !== 'created' || option?.dataset.sortOrder !== 'desc'));
    };
    syncSort();
    sortSelect.addEventListener('change', syncSort);
    sortButton.setAttribute('aria-haspopup', 'menu');
    sortButton.setAttribute('aria-expanded', 'false');
    sortButton.addEventListener('click', () => {
        openActionMenu({
            trigger: sortButton,
            title: t`Sort`,
            sections: [{ items: getSortItems(sortSelect) }],
            bounds: popup.dlg,
        });
    });
    headerEnd.prepend(sortButton);

    // WebKit forwards focus() on a label to its control while a stylesheet loads, or does nothing, and the control is hidden. The
    // selection mode gives the focus back to this toggle, so the toggle is a div that clicks the control, as the label did.
    const bulkToggle = document.createElement('div');
    bulkToggle.className = bulkLabel.className;
    bulkToggle.append(...bulkLabel.childNodes);
    bulkLabel.remove();
    headerEnd.append(bulkToggle);
    bulkToggle.classList.remove('menu_button', 'menu_button_icon', 'margin0');
    bulkToggle.classList.add('sb-dialog__icon-button', 'sb-header-icon-button');
    bulkToggle.title = t`Bulk Edit`;
    bulkToggle.setAttribute('aria-label', t`Bulk Edit`);
    bulkToggle.setAttribute('role', 'button');
    // Without `menu_button` the keyboard layer no longer knows the toggle, and a label has no key route of its own.
    bulkToggle.classList.add('interactable');
    bulkToggle.querySelector('span')?.setAttribute('hidden', '');
    const bulkIcon = bulkToggle.querySelector('i');
    bulkIcon?.classList.replace('fa-edit', 'fa-check-square');
    bulkToggle.classList.add('sb-data-bank-bulk-toggle');
    bulkToggle.setAttribute('aria-pressed', String(Boolean(bulkToggle.querySelector('input')?.checked)));
    const bulkInput = bulkToggle.querySelector('input');
    if (bulkInput instanceof HTMLInputElement) {
        managerRoot.append(bulkInput);
        bulkToggle.addEventListener('click', () => bulkInput.click());
    }
    const onBulkChange = () => {
        if (!(bulkInput instanceof HTMLInputElement)) return;
        if (bulkInput.checked) selection.enter(null, bulkToggle);
        else selection.exit();
        syncBulk(selection.isActive);
    };
    bulkInput?.addEventListener('change', onBulkChange);

    for (const list of body.querySelectorAll('.attachmentsList')) list.classList.replace('ds-pref-group', 'ds-entity-list');
    // The "No data" row is built upstream; inside a list it has to be a list item.
    const markEmptyRows = () => {
        for (const empty of managerRoot.querySelectorAll('.attachmentsList > .attachmentEmptyRow:not([role])')) empty.setAttribute('role', 'listitem');
    };
    markEmptyRows();

    // The upstream bulk controls stay in the document as the source of the actions; the shared selection mode replaces what they drew.
    const bulkActions = popup.dlg.querySelector('.attachmentBulkActionsContainer');
    if (bulkActions instanceof HTMLElement) bulkActions.hidden = true;
    const clickBulk = name => popup.dlg.querySelector(`.bulkAction${name}`)?.click();
    const selectionBar = document.createElement('div');
    selectionBar.className = 'sb-data-bank-selection-bar';
    const popupBody = body.closest('.popup-body');
    if (popupBody instanceof HTMLElement) popupBody.after(selectionBar);
    else page.append(selectionBar);
    // The upstream row template sits in the same root, so only rows inside a list count.
    const ROW_SELECTOR = '.attachmentsList .attachmentListItem';
    const listFocus = bindListFocus(managerRoot, { rowSelector: ROW_SELECTOR });
    const rowKey = row => `${row.dataset.attachmentSource ?? ''}:${row.dataset.attachmentUrl ?? ''}`;
    const syncBulk = active => {
        if (bulkInput instanceof HTMLInputElement) bulkInput.checked = active;
        bulkToggle.setAttribute('aria-pressed', String(active));
    };
    const selection = createSelectionMode({
        root: page,
        list: managerRoot,
        rowSelector: ROW_SELECTOR,
        getKey: rowKey,
        rowLabel: row => row.querySelector('.attachmentListItemName')?.textContent?.trim() ?? '',
        headerSlots: {
            header,
            headerStart,
            headerEnd,
            get titleNode() { return header.querySelector('.sb-dialog__title'); },
            search,
            closeButton,
        },
        actionBar: selectionBar,
        openRowMenu: (row, how) => rowMenus.get(row)?.(how),
        rowMenuSelector: '.attachmentRowMenu',
        actions: [
            { id: 'disable', label: t`Disable`, icon: 'fa-solid fa-comment-slash', onActivate: () => clickBulk('Disable') },
            { id: 'enable', label: t`Enable`, icon: 'fa-solid fa-comment', onActivate: () => clickBulk('Enable') },
            { id: 'delete', label: t`Delete`, icon: 'fa-solid fa-trash', danger: true, onActivate: () => clickBulk('Delete') },
        ],
        onChange: keys => {
            // Upstream's bulk handlers read these checkboxes, so they mirror the selection.
            const chosen = new Set(keys);
            for (const row of managerRoot.querySelectorAll(ROW_SELECTOR)) {
                const checkbox = row.querySelector('.attachmentListItemCheckbox');
                if (checkbox instanceof HTMLInputElement) checkbox.checked = chosen.has(rowKey(row));
            }
            if (selection.isActive) syncBulk(true);
        },
        onExit: () => syncBulk(false),
        iconOnlyAtNarrow: true,
    });
    activeSelection = selection;

    for (const section of body.querySelectorAll('.globalAttachmentsBlock, .characterAttachmentsBlock, .chatAttachmentsBlock')) {
        const heading = section.querySelector('h3');
        const description = section.querySelector('small, .flex-container');
        if (!heading || !description) continue;
        heading.classList.add('ds-pref-group-heading');
        const groupHeader = document.createElement('div');
        groupHeader.className = 'ds-pref-group-header';
        const groupDescription = document.createElement('div');
        groupDescription.className = 'ds-pref-group-subtitle';
        groupDescription.append(description);
        heading.before(groupHeader);
        groupHeader.append(heading, groupDescription);
    }

    body.querySelector('.flex-container.marginTopBot5')?.setAttribute('hidden', '');
    popup.dlg.querySelector('.attachmentSort')?.setAttribute('aria-hidden', 'true');
    popup.dlg.querySelectorAll('.openActionModalButton').forEach(button => {
        button.setAttribute('aria-label', t`Add`);
        button.setAttribute('title', t`Add`);
    });

    return {
        search,
        report(shown, total) {
            search.report(shown, total);
            markEmptyRows();
            // A finished bulk action clears upstream's checkboxes, which ends the selection; a cancelled one keeps it.
            if (selection.isActive && bulkInput instanceof HTMLInputElement && !bulkInput.checked) selection.exit();
            else selection.decorate({ prune: true });
            status.hidden = shown !== 0 || !search.query;
            emptySearch.element.hidden = status.hidden;
        },
        destroy() {
            if (activeSelection === selection) activeSelection = null;
            listFocus.destroy();
            selection.destroy();
            selectionBar.remove();
            bulkInput?.removeEventListener('change', onBulkChange);
            search.destroy();
            searchToggle.removeEventListener('click', toggleSearch);
            searchToggle.remove();
            sortSelect.removeEventListener('change', syncSort);
            sortButton.remove();
            searchField.remove();
            status.remove();
            emptySearch.element.remove();
            onClose?.();
        },
    };
}

/** Add the shared row affordances without replacing any upstream action node. */
export function decorateDataBankRow(row, { view, actions }) {
    if (!(row instanceof HTMLElement)) return;
    row.classList.add('sb-data-bank-row', 'ds-entity-row', 'ds-entity-row--activatable');
    row.tabIndex = 0;
    row.setAttribute('role', 'listitem');

    const actionHost = row.querySelector('.attachmentRowActions') || document.createElement('div');
    actionHost.className = 'attachmentRowActions ds-entity-row__suffix';
    row.querySelector('.attachmentListItemText')?.classList.add('ds-entity-row__text');
    row.querySelector('.attachmentListItemName')?.classList.add('ds-entity-row__title');
    row.querySelector('.attachmentListItemMeta')?.classList.add('ds-entity-row__subtitle');
    row.querySelectorAll('.right_menu_button').forEach(button => button.classList.add('ds-entity-row__button'));
    const overflow = iconButton(t`Menu`, 'ellipsis-vertical', 'attachmentRowMenu', 'ds-entity-row__button');
    overflow.setAttribute('aria-haspopup', 'menu');
    actionHost.append(overflow);
    row.append(actionHost);

    // The destructive action comes last, in a section of its own.
    const actionItems = actions.map(action => ({
        label: action.label,
        icon: action.icon,
        danger: action.danger ?? action.button.classList.contains('deleteAttachmentButton'),
        onSelect: () => action.button.click(),
    }));
    const openMenu = (how = {}) => {
        const select = activeSelection?.menuItem(row);
        openActionMenu({
            trigger: how.trigger ?? overflow,
            title: row.querySelector('.attachmentListItemName')?.textContent?.trim() || t`Menu`,
            sections: [...(select ? [{ items: [select] }] : []), { items: actionItems.filter(item => !item.danger) }, { items: actionItems.filter(item => item.danger) }],
            bounds: row.closest('.sb-dialog'),
            ...how,
        });
    };
    overflow.addEventListener('click', () => openMenu());
    rowMenus.set(row, openMenu);

    const activate = event => {
        if (event.target instanceof Element && event.target.closest('button, input, a, .right_menu_button')) return;
        view.click();
    };
    row.addEventListener('click', activate);
    row.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.target !== row) return;
        event.preventDefault();
        activate(event);
    });
}
