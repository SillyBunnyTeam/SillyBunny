import { t } from './i18n.js';
import { openDialog } from './sillybunny-editor/dialog.js';
import { openActionMenu } from './sillybunny-action-menu.js';
import { importOrReport } from './deferred-module.js';
import { createStatusPage } from './sillybunny-editor/status-page.js';
import { bindListFocus } from './sillybunny-editor/list-focus.js';

// The rows are shared entity rows, which this deferred panel sheet draws. The idle activation skips panel sheets, so the dialog requests it.
const ENTITY_LIST_STYLESHEET = { href: 'css/sillybunny-entity-list.css?v=9f07c2a9b6', id: 'deferred-entity-list-css' };

/** Resolves when the row sheet applies. A failed load resolves too, so the dialog opens unstyled instead of not at all. */
async function loadChatHistoryStyles() {
    try {
        await globalThis.SillyBunnyAssets?.loadStylesheetAsync?.(ENTITY_LIST_STYLESHEET.href, { id: ENTITY_LIST_STYLESHEET.id });
    } catch (error) {
        console.warn('Failed to load the entity list stylesheet:', error);
    }
}

let activeChatHistoryDialog = null;
let activeChatHistorySelection = null;
let legacyChatHistoryRestoreObserver = null;

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

/**
 * @param {object} [options]
 * @param {boolean} [options.select=false] Starts Selection Mode in the window, as the Select Chats button of the bottom bar asks.
 */
export async function openChatHistoryDialog({ select = false } = {}) {
    const opener = document.activeElement;
    legacyChatHistoryRestoreObserver?.disconnect();
    legacyChatHistoryRestoreObserver = null;
    // The rows are built and shown in this call, so the sheet has to apply first. The checks and reads of the source nodes come after the wait, so a second call that arrives during it finds the dialog that the first call made.
    // Selection Mode loads with the sheet, so that no menu opens without its items. It is left out when it fails to load, which still leaves Chat History usable.
    const [, selectionModule] = await Promise.all([
        loadChatHistoryStyles(),
        importOrReport(import('./sillybunny-chat-history-selection.js'), 'Chat History selection'),
    ]);
    const currentDetails = window.SillyTavern?.getContext?.();
    if (activeChatHistoryDialog?.root.isConnected) {
        const sourceSearch = document.getElementById('select_chat_search');
        if (sourceSearch instanceof HTMLInputElement) {
            activeChatHistoryDialog.search?.setQuery(sourceSearch.value, { notify: false });
            if (sourceSearch.value && !activeChatHistoryDialog.search?.isOpen) activeChatHistoryDialog.search?.open();
        }
        const activeName = currentDetails?.name2 ?? '';
        activeChatHistoryDialog.setSubtitle?.(activeName);
        if (select) activeChatHistorySelection?.start();
        return activeChatHistoryDialog;
    }

    const popup = document.getElementById('select_chat_popup');
    const legacyHost = document.getElementById('shadow_select_chat_popup');
    const heading = popup?.querySelector('#selectChatPopupHeaderText');
    const searchInput = popup?.querySelector('#select_chat_search');
    const chatList = popup?.querySelector('#select_chat_div');
    const closeControl = popup?.querySelector('#select_chat_cross');
    const management = popup?.querySelector('#chat_management_tools');
    const legacyNewChat = popup?.querySelector('#newChatFromManageScreenButton');
    const legacyImport = popup?.querySelector('#chat_import_button');
    const backupsButton = popup?.querySelector('[aria-controls="chat_backups_list"]');
    const backupsList = popup?.querySelector('#chat_backups_list');
    if (!(popup instanceof HTMLElement) || !(legacyHost instanceof HTMLElement) || !(searchInput instanceof HTMLInputElement) || !(chatList instanceof HTMLElement)) {
        throw new Error('Chat History markup is incomplete: expected #select_chat_popup, #shadow_select_chat_popup, #select_chat_search, and #select_chat_div.');
    }
    const chatListSnapshot = chatList.cloneNode(true);
    const returnFocus = opener;
    const originalPositions = new Map();
    const originalNodes = new Map();
    const rememberPosition = node => {
        if (!(node instanceof Node) || originalPositions.has(node)) return;
        originalPositions.set(node, { parent: node.parentNode, next: node.nextSibling });
        originalNodes.set(node, node.cloneNode(false));
    };
    const managementTools = management instanceof HTMLElement ? management : element('div', 'chat_management_tools');
    const labelGroup = managementTools.querySelector('.chat_label_group') ?? element('div', 'chat_label_group');
    const status = popup.querySelector('#chat_cleanup_status') ?? element('div', 'chat_cleanup_status');
    const cancelButton = popup.querySelector('#chat_tools_cancel') ?? element('button', 'displayNone');
    [popup, heading, searchInput, closeControl, managementTools, labelGroup, status, cancelButton,
        legacyNewChat, legacyImport, backupsButton, backupsList, chatList].filter(Boolean).forEach(rememberPosition);
    const hiddenState = [heading, searchInput, closeControl, labelGroup, managementTools, legacyNewChat, legacyImport,
        backupsButton, backupsList, chatList].filter(Boolean).map(node => [node, node.hidden]);
    if (!(management instanceof HTMLElement)) popup.append(managementTools);
    if (!(labelGroup.parentNode instanceof HTMLElement)) managementTools.append(labelGroup);
    if (!(status.parentNode instanceof HTMLElement)) popup.append(status);
    if (!(cancelButton.parentNode instanceof HTMLElement)) popup.append(cancelButton);

    chatList.classList.add('ds-entity-list');
    legacyHost.style.display = 'block';
    legacyHost.classList.add('sb-chat-history-compat-open');
    if (heading) heading.hidden = true;
    searchInput.hidden = true;
    if (closeControl) closeControl.hidden = true;
    labelGroup.hidden = true;
    managementTools.hidden = true;
    if (legacyNewChat) legacyNewChat.hidden = true;
    if (legacyImport) legacyImport.hidden = true;
    if (backupsButton instanceof HTMLElement) backupsButton.hidden = true;

    const pageContent = document.createElement('div');
    pageContent.className = 'sb-chat-history-list-page';
    pageContent.append(chatList);
    if (backupsList instanceof HTMLElement) {
        backupsList.hidden = !popup.classList.contains('chatBackupsOpen');
        pageContent.append(backupsList);
    }
    popup.append(pageContent);
    const banner = document.createElement('div');
    banner.className = 'sb-chat-history-banner';
    banner.hidden = true;
    banner.append(status, cancelButton);
    const ownerName = currentDetails?.name2 ?? '';
    const title = heading?.querySelector('[data-i18n="Chat History"]')?.textContent?.trim() || t`Chat History`;
    // The mode is built after the window, which its header and body belong to. Menus read it when they open.
    let selecting = null;
    const menuItems = () => [...(selecting ? [selecting.menuSection(menuButton)] : []), { items: [
        { label: t`Import Chat`, icon: 'fa-solid fa-file-import', onSelect: () => popup.querySelector('#chat_import_button')?.click() },
        { label: t`Backups`, icon: 'fa-solid fa-box-archive', onSelect: () => popup.querySelector('[aria-controls="chat_backups_list"]')?.click() },
        { label: t`Label Current`, icon: 'fa-solid fa-wand-magic-sparkles', onSelect: () => popup.querySelector('#chat_auto_label_current')?.click() },
        { label: t`Label Dated`, icon: 'fa-solid fa-tags', onSelect: () => popup.querySelector('#chat_auto_label_dated')?.click() },
        { label: t`Help`, icon: 'fa-solid fa-circle-question', onSelect: () => {
            const helpUrl = popup.querySelector('.notes-link')?.href;
            if (helpUrl) window.open(helpUrl, '_blank', 'noopener');
        } },
    ] }];

    // The window records the focused control as its opener. Upstream focuses its own search field a moment after it draws the list, which can come before this point, so the control that opened the window takes the focus back first.
    if (opener instanceof HTMLElement && opener.isConnected && document.activeElement !== opener) opener.focus({ preventScroll: true });
    const frame = openDialog({
        tier: 'window',
        title,
        subtitle: ownerName,
        content: popup,
        className: 'sb-chat-history-dialog',
        // An action of Selection Mode that is running must end first, as its chats would be left half done.
        canClose: () => !selecting?.isBusy,
        search: {
            placeholder: searchInput.placeholder || t`Search…`,
            label: t`Search`,
            collapsed: true,
            onChange(query) {
                searchInput.value = query;
                searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            },
        },
    });
    const placeBanner = page => {
        const body = page?.querySelector('.sb-dialog__body');
        if (!body) return;
        body.before(banner);
    };
    placeBanner(frame.page);
    const headerEnd = frame.header?.querySelector('.sb-dialog__header-end');
    const newChatButton = document.createElement('button');
    newChatButton.type = 'button';
    newChatButton.className = 'sb-dialog__icon-button sb-chat-history-new-chat';
    newChatButton.title = t`New Chat`;
    newChatButton.setAttribute('aria-label', t`New Chat`);
    newChatButton.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i>';
    newChatButton.addEventListener('click', () => popup.querySelector('#newChatFromManageScreenButton')?.click());
    const menuButton = document.createElement('button');
    menuButton.type = 'button';
    menuButton.className = 'sb-dialog__icon-button sb-chat-history-menu';
    menuButton.title = t`Menu`;
    menuButton.setAttribute('aria-label', t`Menu`);
    menuButton.setAttribute('aria-haspopup', 'menu');
    menuButton.innerHTML = '<i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i>';
    menuButton.addEventListener('click', () => openActionMenu({ trigger: menuButton, title: t`Chat History`, sections: menuItems(), bounds: frame.surface }));
    headerEnd?.prepend(newChatButton, menuButton);

    const rowMenu = (trigger, row, how = {}) => {
        const select = selecting?.rowMenuItem(row);
        openActionMenu({
            trigger,
            title: t`Chat Action`,
            bounds: frame.surface,
            ...how,
            sections: [
                ...(select ? [{ items: [select] }] : []),
                { items: [{ label: row.querySelector('.renameChatButton')?.getAttribute('title') || t`Rename chat file`, icon: 'fa-solid fa-pencil', onSelect: () => row.querySelector('.renameChatButton')?.click() }] },
                { items: [
                    { label: row.querySelector('.exportRawChatButton')?.getAttribute('title') || t`Export JSONL chat file`, icon: 'fa-solid fa-file-export', onSelect: () => row.querySelector('.exportRawChatButton')?.click() },
                    { label: row.querySelector('.exportChatButton')?.getAttribute('title') || t`Download chat as plain text document`, icon: 'fa-solid fa-file-lines', onSelect: () => row.querySelector('.exportChatButton')?.click() },
                ] },
                { items: [{ label: row.querySelector('.PastChat_cross')?.getAttribute('title') || t`Delete chat file`, icon: 'fa-solid fa-trash-can', danger: true, onSelect: () => row.querySelector('.PastChat_cross')?.click() }] },
            ],
        });
    };
    const decorateRow = wrapper => {
        const chatRow = wrapper.querySelector('.select_chat_block');
        const filename = wrapper.querySelector('.select_chat_block_filename');
        const metadata = wrapper.querySelector('.select_chat_info');
        const fileSize = wrapper.querySelector('.chat_file_size');
        const messageCount = wrapper.querySelector('.chat_messages_num');
        const preview = wrapper.querySelector('.select_chat_block_mes');
        const rename = wrapper.querySelector('.renameChatButton');
        const remove = wrapper.querySelector('.PastChat_cross');
        const legacyExports = [...wrapper.querySelectorAll('.exportRawChatButton, .exportChatButton')];
        if (!(chatRow instanceof HTMLElement) || !(filename instanceof HTMLElement) || !(metadata instanceof HTMLElement) || !(preview instanceof HTMLElement)
            || !(rename instanceof HTMLElement) || !(remove instanceof HTMLElement) || chatRow.dataset.sbChatDecorated) return;
        chatRow.dataset.sbChatDecorated = 'true';
        if (fileSize instanceof HTMLElement) fileSize.textContent = fileSize.textContent.replace(/^\s*\(/, '').replace(/,\s*$/, '');
        if (messageCount instanceof HTMLElement) messageCount.textContent = messageCount.textContent.replace(/\)\s*$/, '');
        remove.classList.remove('fa-skull');
        remove.classList.add('fa-trash-can');
        // The row is the shared entity row on the upstream node: its click handler, file name and action nodes stay where
        // they are, and the actions that upstream shows as separate buttons become one row menu.
        chatRow.classList.add('sb-chat-history-row', 'ds-entity-row', 'ds-entity-row--activatable');
        chatRow.classList.toggle('is-selected', chatRow.hasAttribute('highlight'));
        // The dimming of this legacy class belongs to the upstream layout; the entity row styles its own title and metadata.
        for (const node of chatRow.querySelectorAll('.select_chat_block_filename_item')) node.classList.remove('select_chat_block_filename_item');
        // The row holds its own menu button, so it is a list item and not a button: a button's children are not reachable.
        wrapper.setAttribute('role', 'listitem');
        chatRow.tabIndex = 0;
        chatRow.dataset.sbListKey = `chat:${chatRow.getAttribute('file_name')}`;
        if (chatRow.hasAttribute('highlight')) chatRow.setAttribute('aria-current', 'true');
        const content = document.createElement('span');
        content.className = 'ds-entity-row__text sb-chat-history-row-content';
        filename.classList.add('ds-entity-row__title');
        metadata.classList.add('ds-entity-row__subtitle');
        preview.classList.add('ds-entity-row__preview');
        content.append(filename, metadata, preview);
        const actions = document.createElement('span');
        actions.className = 'ds-entity-row__suffix';
        const legacyActionStore = document.createElement('span');
        legacyActionStore.className = 'sb-chat-history-legacy-actions';
        legacyActionStore.setAttribute('aria-hidden', 'true');
        for (const node of [rename, remove, ...legacyExports]) {
            node.tabIndex = -1;
            legacyActionStore.append(node);
        }
        const name = filename.textContent.trim();
        const menuLabel = t`Actions for ${name}`;
        const menuButton = document.createElement('button');
        menuButton.type = 'button';
        menuButton.className = 'ds-entity-row__button sb-chat-history-row-menu';
        menuButton.title = menuLabel;
        menuButton.setAttribute('aria-label', menuLabel);
        menuButton.setAttribute('aria-haspopup', 'menu');
        menuButton.innerHTML = '<i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i>';
        menuButton.addEventListener('click', event => { event.stopPropagation(); rowMenu(menuButton, chatRow); });
        actions.append(menuButton);
        chatRow.replaceChildren(content, actions, legacyActionStore);
        chatRow.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.target !== chatRow) return;
            event.preventDefault();
            chatRow.click();
        });
    };
    const decorateAllRows = () => chatList.querySelectorAll('.select_chat_block_wrapper').forEach(decorateRow);
    const emptyState = createStatusPage({ state: 'empty', icon: 'comments', title: t`No Chats`, description: t`Saved chats appear here`, compact: true });
    let emptyStateMode = null;
    const syncEmptyState = () => {
        const hasRows = chatList.querySelector('.select_chat_block_wrapper') instanceof HTMLElement;
        const searching = Boolean(frame.search?.query.trim());
        emptyState.element.hidden = hasRows;
        if (hasRows) chatList.setAttribute('role', 'list');
        else chatList.removeAttribute('role');
        const mode = searching ? 'search' : 'empty';
        if (emptyStateMode !== mode) {
            emptyStateMode = mode;
            emptyState.update({
                state: searching ? 'no-results' : 'empty',
                icon: searching ? 'magnifying-glass' : 'comments',
                title: searching ? t`No Results Found` : t`No Chats`,
                description: searching ? t`Try a different search` : t`Saved chats appear here`,
            });
        }
        if (!hasRows && !chatList.contains(emptyState.element)) chatList.append(emptyState.element);
    };
    const rowObserver = new MutationObserver(() => {
        decorateAllRows();
        syncEmptyState();
        selecting?.sync();
    });
    rowObserver.observe(chatList, { childList: true, subtree: true });
    const listFocus = bindListFocus(chatList, { rowSelector: '.sb-chat-history-row' });
    decorateAllRows();
    syncEmptyState();
    const syncBackupsView = () => {
        if (!(backupsList instanceof HTMLElement)) return;
        const currentBackupsList = popup.querySelector('#chat_backups_list');
        if (!(currentBackupsList instanceof HTMLElement)) return;
        const showingBackups = pageContent.classList.contains('chatBackupsOpen');
        currentBackupsList.hidden = !showingBackups;
        chatList.hidden = showingBackups;
    };
    const backupsObserver = new MutationObserver(syncBackupsView);
    backupsObserver.observe(pageContent, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
    syncBackupsView();
    const statusObserver = new MutationObserver(() => {
        const isBusy = !cancelButton.classList.contains('displayNone');
        banner.hidden = !isBusy;
    });
    statusObserver.observe(status, { childList: true, characterData: true, subtree: true });
    const syncFrameSearch = () => {
        frame.search?.setQuery(searchInput.value, { notify: false });
        // A query that the legacy field already holds must show, or the list would be filtered by a field nobody sees. Selection Mode closes the field and keeps its filter.
        if (searchInput.value && !frame.search?.isOpen && !selecting?.selection.isActive) frame.search?.open();
    };
    const searchObserver = new MutationObserver(syncFrameSearch);
    searchObserver.observe(chatList, { childList: true });
    const closeFromLegacyVisibility = () => {
        if (legacyHost.hidden || getComputedStyle(legacyHost).display === 'none') {
            void frame.close('close', 'legacy-host-hidden');
        }
    };
    const legacyVisibilityObserver = new MutationObserver(closeFromLegacyVisibility);
    legacyVisibilityObserver.observe(legacyHost, { attributes: true, attributeFilter: ['hidden', 'style'] });
    syncFrameSearch();
    const closeFromLegacyControl = () => { void frame.close('close', 'close'); };
    closeControl?.addEventListener('click', closeFromLegacyControl);
    activeChatHistoryDialog = frame;
    selecting = selectionModule?.createChatHistorySelection({
        frame,
        list: chatList,
        canEnter: () => !pageContent.classList.contains('chatBackupsOpen') && chatList.querySelector('.sb-chat-history-row') instanceof HTMLElement,
        openRowMenu: (row, how) => rowMenu(how.trigger, row, how),
    }) ?? null;
    activeChatHistorySelection = selecting;
    if (select) selecting?.start(menuButton);
    frame.closed.then(() => {
        selecting?.destroy();
        if (activeChatHistorySelection === selecting) activeChatHistorySelection = null;
        searchObserver.disconnect();
        rowObserver.disconnect();
        listFocus.destroy();
        backupsObserver.disconnect();
        statusObserver.disconnect();
        const expectedChatListMarkup = chatListSnapshot.innerHTML;
        chatList.replaceChildren(...chatListSnapshot.cloneNode(true).childNodes);
        popup.querySelectorAll('[aria-controls="chat_backups_list"], #chat_backups_list').forEach(node => node.remove());
        pageContent.remove();
        legacyVisibilityObserver.disconnect();
        legacyHost.append(popup);
        legacyHost.classList.remove('sb-chat-history-compat-open');
        legacyHost.hidden = false;
        legacyHost.style.display = 'none';
        legacyHost.style.removeProperty('opacity');
        for (const [node, wasHidden] of hiddenState) node.hidden = wasHidden;
        const nodes = [...originalPositions.keys()];
        for (const node of nodes.reverse()) {
            if (node === backupsButton || node === backupsList) continue;
            const position = originalPositions.get(node);
            if (!position?.parent) continue;
            position.parent.insertBefore(node, position.next?.parentNode === position.parent ? position.next : null);
        }
        for (const node of originalNodes.keys()) {
            const original = originalNodes.get(node);
            if (!(original instanceof Element) || !(node instanceof Element)) continue;
            for (const attribute of [...node.attributes]) {
                if (!original.hasAttribute(attribute.name)) node.removeAttribute(attribute.name);
            }
            for (const attribute of [...original.attributes]) node.setAttribute(attribute.name, attribute.value);
        }
        for (const [node, wasHidden] of hiddenState) node.hidden = wasHidden;
        const mobileChatChip = document.querySelector('.sb-bottom-chat-chip');
        if (mobileChatChip instanceof HTMLElement && (!(returnFocus instanceof HTMLElement) || !returnFocus.isConnected || document.activeElement === document.body)) {
            mobileChatChip.focus({ preventScroll: true });
        }
        closeControl?.removeEventListener('click', closeFromLegacyControl);
        if (activeChatHistoryDialog === frame) activeChatHistoryDialog = null;
        legacyChatHistoryRestoreObserver = new MutationObserver(() => {
            if (activeChatHistoryDialog?.root.isConnected) {
                legacyChatHistoryRestoreObserver?.disconnect();
                legacyChatHistoryRestoreObserver = null;
                return;
            }
            if (chatList.innerHTML !== expectedChatListMarkup) {
                chatList.replaceChildren(...chatListSnapshot.cloneNode(true).childNodes);
            }
        });
        legacyChatHistoryRestoreObserver.observe(popup, { childList: true, subtree: true });
    });
    return frame;
}
