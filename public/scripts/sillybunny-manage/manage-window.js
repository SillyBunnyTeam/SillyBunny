import { t } from '../i18n.js';
import { openDialog } from '../sillybunny-editor/dialog.js';
import { loadManageAdapter } from './adapters/index.js';
import { createCollectionList } from './collection-list.js';

const STYLESHEETS = [
    { href: 'css/sillybunny-editor-shell.css?v=da49608acc', id: 'deferred-editor-shell-css' },
    { href: 'css/sillybunny-entity-list.css?v=9f07c2a9b6', id: 'deferred-entity-list-css' },
    { href: 'css/sillybunny-manage.css?v=5337621a90', id: 'deferred-manage-css' },
];

let active = null;
let opening = null;

/** The rows need these sheets, so the window shows after they apply. A sheet that fails to load opens the window unstyled, with a warning. */
async function loadStyles() {
    const loader = globalThis.SillyBunnyAssets?.loadStylesheetAsync;
    if (!loader) return;
    await Promise.all(STYLESHEETS.map(async ({ href, id }) => {
        let link = document.getElementById(id);
        try {
            const pending = loader(href, { id });
            link = document.getElementById(id);
            await pending;
        } catch (error) {
            if (link instanceof HTMLLinkElement && document.getElementById(id) === link) link.remove();
            console.warn('Failed to load the Manage window styles.', error);
        }
    }));
}

/**
 * Builds the window of one collection: its list with selection mode as the body, a collapsed search in the header, and a header
 * menu only where the adapter has commands for the whole collection. Resolves when the window has closed.
 * @param {object} adapter
 */
async function showWindow(adapter) {
    const content = document.createElement('div');
    const selectionBar = document.createElement('div');
    selectionBar.className = 'sb-manage-window__selection-bar';
    /** @type {ReturnType<typeof createCollectionList>|null} */
    let list = null;
    const hasCommands = (adapter.collectionCommands?.() ?? []).length > 0;

    const frame = openDialog({
        tier: 'window',
        title: adapter.title(),
        className: 'sb-manage-window',
        content,
        search: {
            placeholder: t`Search…`,
            label: t`Search`,
            collapsed: true,
            escapeClearsFirst: true,
            typeToSearchSelector: '.sb-manage-row',
            debounce: 300,
            onChange: () => list?.render(),
        },
        menu: hasCommands
            ? () => [{ items: adapter.collectionCommands().map(item => ({ ...item, disabled: item.disabled || Boolean(list?.isBusy) })) }]
            : null,
        menuLabel: adapter.title(),
        // An action that runs keeps the window open, so its result has a list to show.
        canClose: () => !list?.isBusy,
    });
    frame.body.after(selectionBar);
    const slots = {
        get header() { return frame.header; },
        get headerStart() { return frame.headerStart; },
        get headerEnd() { return frame.headerEnd; },
        get titleNode() { return frame.titleNode; },
        get search() { return frame.search; },
        get closeButton() { return frame.closeButton; },
    };
    list = createCollectionList({
        adapter,
        root: frame.surface,
        headerSlots: slots,
        actionBar: selectionBar,
        getQuery: () => frame.search?.query ?? '',
        report: (shown, total) => frame.search?.report(shown, total),
        bounds: frame.surface,
        onOpened: () => frame.close('close', 'close'),
    });
    content.append(list.element);
    active = { focus: () => frame.searchToggle?.focus({ preventScroll: true }), closed: frame.closed.then(() => undefined) };
    try {
        await list.refresh();
    } catch (error) {
        console.error('The collection could not be read', error);
        globalThis.toastr?.error(String(error?.message || error));
        frame.close('close', 'close');
    }
    await frame.closed;
    list.destroy();
}

/**
 * Opens the Manage window of a collection, which the drop-down of that collection offers as its last footer item. One window shows at
 * a time: a call while one is open brings it forward. The adapter loads on first use (`adapters/index.js`).
 * @param {string} id The id of the collection in the adapter registry.
 * @returns {Promise<void>} Resolves when the window has closed, or at once for an id that has no adapter.
 */
export async function openManageWindow(id) {
    if (active) {
        active.focus();
        return active.closed;
    }
    if (opening) return opening;
    opening = (async () => {
        const adapter = await loadManageAdapter(id);
        if (!adapter) return;
        await loadStyles();
        try {
            await showWindow(adapter);
        } finally {
            active = null;
        }
    })();
    try {
        await opening;
    } finally {
        opening = null;
    }
}
