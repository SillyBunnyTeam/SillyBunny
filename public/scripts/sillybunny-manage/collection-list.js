import { t } from '../i18n.js';
import { createEntityRow } from '../sillybunny-editor/entity-row.js';
import { bindListKeyboard, reconcileRows } from '../sillybunny-editor/list-rows.js';
import { createListShowMore } from '../sillybunny-editor/list-show-more.js';
import { createSelectionMode } from '../sillybunny-editor/selection-mode.js';
import { createStatusPage } from '../sillybunny-editor/status-page.js';
import { runAction } from './run-action.js';

/*
 * The list of a collection with selection mode, built on one adapter and no host. It imports no dialog frame: the host owns the
 * header, the search, the action bar and where the list sits, and passes them in.
 *
 * The adapter is plain data and actions:
 *   id, title(), icon (Font Awesome classes), emptyTitle()
 *   list(): Promise<{ key, label, subtitle?, current?, selectable?, badge? }[]>
 *       `selectable: false` keeps an item out of every action and out of Select All; `badge` is the mark that says why.
 *   subscribe?(onChange) -> unsubscribe
 *   open?(item) -> Promise<void|false>        what pressing a row does; false declines
 *   collectionCommands?() -> menu items       read by the host for its header menu, not by the list
 *   actions: { id, label, icon, danger?, remove?, confirm?(count, keys), choose?(keys, { trigger, bounds }), run(keys, choice),
 *       failure(failed, total) }[]
 *       `remove` marks the action that the remove button of a row runs; `failure` gives the text of the toast for the items that failed.
 */

const PAGE_SIZE = 50;
const ROW_SELECTOR = '.sb-manage-row';

function createIcon(classes, className) {
    const node = document.createElement('i');
    node.className = `${classes} ${className}`.trim();
    node.setAttribute('aria-hidden', 'true');
    return node;
}

/**
 * @param {object} options
 * @param {object} options.adapter
 * @param {HTMLElement} options.root The element that holds the list and the action bar; selection mode keys (Escape, Ctrl+A) listen on it.
 * @param {HTMLElement} [options.header] A standalone selection header that the mode shows and hides. Needed unless `headerSlots` is given.
 * @param {object} [options.headerSlots] The slots of a window header that the mode reuses (see `createSelectionMode`).
 * @param {HTMLElement} options.actionBar
 * @param {() => string} [options.getQuery] The search text of the host.
 * @param {(shown: number, total: number) => void} [options.report] Tells the host how many items match the search.
 * @param {Element|null} [options.bounds] The surface that holds the list, which an action's picker stays inside.
 * @param {(item: object) => void} [options.onOpened] Called after the adapter opened an item, so a window can close.
 * @returns {{ element: HTMLElement, selection: ReturnType<typeof createSelectionMode>, refresh: () => Promise<void>, render: () => void,
 *   destroy: () => void, readonly total: number, readonly visibleCount: number, readonly isBusy: boolean }}
 */
export function createCollectionList({ adapter, root, header, headerSlots, actionBar, getQuery = () => '', report = () => {}, bounds = null, onOpened = null }) {
    const cache = new Map();
    const removeAction = adapter.actions.find(action => action.remove) ?? null;
    let items = [];
    let byKey = new Map();
    let filtered = [];
    let batches = 1;
    let lastQuery = '';
    let statusKey = '';
    let generation = 0;
    let destroyed = false;
    // Set from the press of an action to its end, including its choice and its alert; `acting` is the run itself.
    let engaged = false;
    let acting = false;

    const element = document.createElement('div');
    element.className = 'ds-entity-list sb-manage-list';
    const list = document.createElement('div');
    list.className = 'ds-entity-list__rows sb-manage-list__rows';
    const status = document.createElement('div');
    status.className = 'sb-manage-list__status';
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    const footer = document.createElement('div');
    footer.className = 'ds-entity-list__footer';
    footer.hidden = true;
    const showMore = createListShowMore({ onShowMore: () => {
        batches += 1;
        render();
    } });
    footer.append(showMore.element);
    element.append(list, status, footer);

    const canSelect = key => byKey.get(key)?.selectable !== false;
    const filteredKeys = () => filtered.map(item => item.key);
    const rowKey = row => row.dataset.sbListKey;

    const selection = createSelectionMode({
        root,
        list,
        rowSelector: ROW_SELECTOR,
        header,
        headerSlots,
        actionBar,
        iconOnlyAtNarrow: true,
        getAllKeys: filteredKeys,
        getRangeKeys: filteredKeys,
        isSelectable: canSelect,
        unselectableReason: key => byKey.get(key)?.badge ?? '',
        canEnter: () => items.length > 0 && !acting && !engaged,
        actions: adapter.actions.map(action => ({
            id: action.id,
            label: action.label,
            icon: action.icon,
            danger: action.danger,
            onActivate: keys => void activate(action, keys, actionBar.querySelector(`[data-action-id="${action.id}"]`)),
        })),
        onChange: () => syncRows(),
        onExit: () => syncRows(),
    });

    /** Rows take no remove press while they are being selected or while an action runs. */
    function syncRows() {
        const locked = selection.isActive || acting;
        for (const row of list.querySelectorAll(ROW_SELECTOR)) {
            const suffix = row.querySelector('.ds-entity-row__suffix');
            if (suffix && suffix.inert !== locked) suffix.inert = locked;
        }
    }

    function setBusy(busy, actionId = null) {
        acting = busy;
        if (selection.isActive) selection.setBusy(busy, actionId);
        else if (busy) list.setAttribute('aria-busy', 'true');
        else list.removeAttribute('aria-busy');
        syncRows();
    }

    function neighbourIndex() {
        const focused = document.activeElement instanceof Element ? document.activeElement.closest(ROW_SELECTOR) : null;
        return focused && list.contains(focused) ? [...list.querySelectorAll(ROW_SELECTOR)].indexOf(focused) : null;
    }

    /** Draws the new state while the list is still locked: the finished items leave, the failed ones stay selected, or the mode ends. */
    async function settleAfter({ failed }, focusIndex) {
        try {
            await refresh();
        } catch (error) {
            console.error('The list could not be read again', error);
        }
        if (selection.isActive) {
            if (failed.length) selection.select(failed.filter(key => byKey.has(key)));
            else selection.exit();
        }
        if (focusIndex !== null && !list.contains(document.activeElement)) {
            const rows = list.querySelectorAll(ROW_SELECTOR);
            const target = rows[Math.min(focusIndex, rows.length - 1)];
            if (target instanceof HTMLElement) target.focus({ preventScroll: true });
        }
    }

    async function activate(action, keys, trigger) {
        const live = keys.filter(key => byKey.has(key) && canSelect(key));
        if (!live.length || engaged || acting) return;
        engaged = true;
        const focusIndex = neighbourIndex();
        try {
            await runAction({
                action,
                keys: live,
                trigger,
                bounds,
                setBusy: busy => setBusy(busy, action.id),
                afterRun: outcome => settleAfter(outcome, focusIndex),
            });
        } catch (error) {
            // A run that throws is answered inside `runAction`; this is the choice or the confirmation of the adapter that threw.
            console.error(`The ${action.id} action could not start`, error);
            globalThis.toastr?.error(action.failure(live.length, live.length));
        } finally {
            engaged = false;
        }
    }

    async function openRow(row) {
        const item = byKey.get(rowKey(row));
        if (!item || engaged || acting || selection.isActive) return;
        engaged = true;
        try {
            if (await adapter.open(item) !== false) onOpened?.(item);
        } finally {
            engaged = false;
        }
    }

    function createRow(item) {
        const remove = removeAction && item.selectable !== false ? createRemoveButton(item) : null;
        const entity = createEntityRow({
            key: item.key,
            label: item.label,
            subtitle: item.subtitle ?? null,
            avatar: createIcon(adapter.icon, 'sb-manage-row__icon'),
            badges: item.badge ? [document.createTextNode(item.badge)] : [],
            suffix: remove ? [remove] : [],
            activation: adapter.open ? 'activate' : 'none',
        });
        entity.row.classList.add('sb-manage-row', 'ds-entity-row--surface');
        return entity.row;
    }

    function createRemoveButton(item) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ds-entity-row__button sb-manage-row__remove';
        button.title = removeAction.label;
        button.setAttribute('aria-label', t`Delete ${item.label}`);
        button.append(createIcon('fa-solid fa-trash-can', ''));
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            void activate(removeAction, [item.key], button);
        });
        return button;
    }

    function updateRow(row, item) {
        const current = Boolean(item.current);
        if (row.classList.contains('is-selected') !== current) row.classList.toggle('is-selected', current);
        if (current) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
    }

    function renderStatus(shown, query) {
        const key = shown ? '' : query ? 'no-results' : 'empty';
        if (key === statusKey) return;
        statusKey = key;
        status.hidden = !key;
        if (!key) {
            status.replaceChildren();
            return;
        }
        status.replaceChildren(createStatusPage({
            state: key,
            icon: query ? 'magnifying-glass' : 'inbox',
            title: query ? t`No Results Found` : (adapter.emptyTitle?.() ?? t`No Items`),
            description: query ? t`Try a different search` : '',
            compact: true,
        }).element);
    }

    function render() {
        if (destroyed) return;
        const query = getQuery().trim().toLowerCase();
        if (query !== lastQuery) {
            lastQuery = query;
            batches = 1;
        }
        filtered = query ? items.filter(item => item.label.toLowerCase().includes(query)) : items;
        const shown = filtered.slice(0, batches * PAGE_SIZE);
        reconcileRows({
            container: list,
            cache,
            entries: shown,
            key: item => item.key,
            signature: item => JSON.stringify([item.label, item.subtitle ?? null, item.badge ?? null, item.selectable !== false]),
            create: createRow,
            update: updateRow,
        });
        // ARIA wants list items in a list, so an empty one drops the role.
        if (shown.length) {
            list.setAttribute('role', 'list');
            list.setAttribute('aria-label', adapter.title());
        } else {
            list.removeAttribute('role');
            list.removeAttribute('aria-label');
        }
        list.hidden = !shown.length;
        renderStatus(shown.length, query);
        showMore.update({ shown: shown.length, total: filtered.length });
        footer.hidden = showMore.isComplete;
        report(filtered.length, items.length);
        selection.decorate({ prune: true });
        syncRows();
    }

    /**
     * Reads the collection again and draws it. A call that a later call overtakes draws nothing.
     * @returns {Promise<void>} Rejects with the adapter's error when the collection cannot be read.
     */
    async function refresh() {
        const mine = ++generation;
        const next = await adapter.list();
        if (destroyed || mine !== generation) return;
        items = next;
        byKey = new Map(items.map(item => [item.key, item]));
        render();
    }

    const unbindKeyboard = bindListKeyboard(list, {
        rowSelector: ROW_SELECTOR,
        onOpen: adapter.open ? row => void openRow(row) : null,
        trailingStops: () => (showMore.isComplete ? [] : [showMore.button]),
    });
    const unsubscribe = adapter.subscribe?.(() => {
        refresh().catch(error => console.error('The list could not be read again', error));
    });

    return {
        element,
        selection,
        refresh,
        render,
        destroy() {
            if (destroyed) return;
            destroyed = true;
            unsubscribe?.();
            unbindKeyboard();
            selection.destroy();
            showMore.destroy();
        },
        get total() { return items.length; },
        get visibleCount() { return filtered.length; },
        get isBusy() { return acting || selection.isBusy; },
    };
}
