/**
 * Selection Mode of Chat History: choose chat files by clicking, by a rule (Select Older Than…, Keep Newest…) or all at once,
 * then export them as one ZIP of JSONL files or delete them. It loads the first time Chat History opens, so that nothing of it
 * is fetched at start-up.
 */

import { t } from './i18n.js';
import { closeActionMenu, openPopover } from './sillybunny-action-menu.js';
import { importOrReport } from './deferred-module.js';
import { confirmDestructiveAction } from './sillybunny-delete-confirm.js';
import { createPrefGroup, createSpinRow } from './sillybunny-editor/rows.js';
import { createSelectionMode } from './sillybunny-editor/selection-mode.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const OLDER_THAN_SHORTCUTS = Object.freeze([7, 30, 90, 180]);
const OLDER_THAN_DEFAULT = 30;
const KEEP_NEWEST_DEFAULT = 25;
const RULE_MAX = 9999;
/** Chat History gives each row the key `chat:<file name>`. */
const KEY_PREFIX = 'chat:';
const OBJECT_URL_LIFETIME = 30_000;

const keyOf = name => `${KEY_PREFIX}${name}`;
const nameOf = key => key.slice(KEY_PREFIX.length);

/**
 * The group or the character whose chats an action works on. The user can open another one while a run goes on, so a run keeps
 * the owner that it started with.
 * @typedef {{ groupId: string|null, avatar: string|null, name: string }} ChatOwner `name` names the ZIP.
 */

/**
 * What this module needs from the app, which a test replaces.
 * @typedef {object} ChatHistoryApi
 * @property {() => Promise<ChatOwner>} openOwner The owner that is open now.
 * @property {(owner: ChatOwner) => Promise<{ name: string, lastMessage: number }[]>} listChats Every chat of the owner, with the time of its last message in milliseconds, or 0 when it has none that can be read.
 * @property {() => string} openChatName The chat that is open, which no action may touch.
 * @property {(owner: ChatOwner, name: string) => Promise<boolean>} deleteChat
 * @property {(owner: ChatOwner, name: string) => Promise<string>} exportChat The JSONL text of a chat.
 * @property {() => Promise<void>} chatsChanged Redraws the list after chats went.
 * @property {(blob: Blob, fileName: string) => void} saveFile
 * @property {() => Promise<new () => object>} loadJsZip
 * @property {() => number} now
 */

const isSameOwner = (one, other) => one.groupId === other.groupId && one.avatar === other.avatar;

/** @returns {ChatHistoryApi} */
function createChatApi() {
    const loadChatModules = () => Promise.all([import('../script.js'), import('./group-chats.js'), import('./utils.js')]);
    const characterIdOf = (script, owner) => script.characters.findIndex(character => character.avatar === owner.avatar);
    return {
        async openOwner() {
            const [script, groupChats] = await loadChatModules();
            const groupId = groupChats.selected_group ?? null;
            return {
                groupId,
                avatar: groupId ? null : script.characters[script.this_chid]?.avatar ?? null,
                name: script.getCurrentChatDetails().characterName,
            };
        },
        async listChats(owner) {
            const [script, groupChats, utils] = await loadChatModules();
            const infos = owner.groupId
                ? await groupChats.getGroupPastChats(owner.groupId)
                : await script.getPastCharacterChats(characterIdOf(script, owner));
            return infos.map(info => ({
                name: String(info.file_id ?? String(info.file_name ?? '').replace(/\.jsonl$/i, '')),
                lastMessage: utils.timestampToMoment(info.last_mes).valueOf() || 0,
            }));
        },
        openChatName: () => globalThis.SillyTavern?.getContext?.().getCurrentChatId?.() ?? '',
        async deleteChat(owner, name) {
            const [script, groupChats] = await loadChatModules();
            return owner.groupId
                ? groupChats.deleteGroupChatByName(owner.groupId, name, { toastFailure: false })
                : script.deleteCharacterChatByName(characterIdOf(script, owner), name);
        },
        async exportChat(owner, name) {
            const script = await import('../script.js');
            const response = await fetch('/api/chats/export', {
                method: 'POST',
                headers: script.getRequestHeaders(),
                body: JSON.stringify({
                    is_group: Boolean(owner.groupId),
                    avatar_url: owner.avatar ?? undefined,
                    file: `${name}.jsonl`,
                    exportfilename: `${name}.jsonl`,
                    format: 'jsonl',
                }),
            });
            if (!response.ok) throw new Error(`The export answered ${response.status}.`);
            return (await response.json()).result;
        },
        async chatsChanged() {
            const script = await import('../script.js');
            await script.displayPastChats();
            window.dispatchEvent(new CustomEvent('sb:chat-list-mutated', { detail: { reason: 'delete' } }));
        },
        saveFile(blob, fileName) {
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            link.rel = 'noopener';
            document.body.append(link);
            link.click();
            link.remove();
            // A revoke right after the click can cancel the download in some browsers.
            setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_LIFETIME);
        },
        async loadJsZip() {
            return (await import('./sillybunny-manage/export-files.js')).loadJsZip();
        },
        now: () => Date.now(),
    };
}

/** The chats a rule selects: never the open chat, and never one whose date cannot be read, because its age is not known. */
const rules = {
    olderThan: (days, now) => (chats, openName) => {
        const cutoff = now - days * DAY_MS;
        return chats.filter(chat => chat.name !== openName && chat.lastMessage > 0 && chat.lastMessage < cutoff);
    },
    /** The open chat takes one of the places that are kept, when it is one of the chats. */
    keepNewest: count => (chats, openName) => {
        const open = openName !== '' && chats.some(chat => chat.name === openName);
        const others = chats.filter(chat => chat.name !== openName && chat.lastMessage > 0).sort((a, b) => b.lastMessage - a.lastMessage);
        return others.slice(Math.max(0, open ? count - 1 : count));
    },
};

/**
 * @param {object} options
 * @param {{ surface: HTMLElement, header: HTMLElement, headerStart: HTMLElement, headerEnd: HTMLElement, titleNode: HTMLElement,
 * body: HTMLElement, search?: any, closeButton?: HTMLElement|null }} options.frame The Chat History window.
 * @param {HTMLElement} options.list The element that holds the chat rows.
 * @param {(row: HTMLElement, how: object) => void} options.openRowMenu Opens the menu of a row, which has the Select item.
 * @param {() => boolean} [options.canEnter] False while the list is not what the mode acts on, such as when it is empty.
 * @param {ChatHistoryApi} [options.api]
 */
export function createChatHistorySelection({ frame, list, openRowMenu, canEnter = () => true, api = createChatApi() }) {
    const actionBar = document.createElement('div');
    actionBar.className = 'sb-chat-history-selection-bar';
    frame.body.after(actionBar);

    const toastError = message => globalThis.toastr?.error?.(message);
    const openKey = () => keyOf(api.openChatName());

    /**
     * Runs an action over the selected chats in turn, with the bar busy and the list marked.
     * @param {string} id
     * @param {(names: string[], owner: ChatOwner, begin: () => void) => Promise<string[]|null>} work Resolves to the names that failed, or null when the user called it off.
     */
    async function run(id, work) {
        const names = selection.selectedKeys.map(nameOf);
        if (!names.length || selection.isBusy) return;
        const owner = await api.openOwner();
        let failed;
        try {
            failed = await work(names, owner, () => selection.setBusy(true, id));
        } finally {
            selection.setBusy(false);
        }
        if (failed === null) return;
        // With another owner open, the list shows other chats, and a name that failed could name one of those too.
        const isOtherOwner = !isSameOwner(owner, await api.openOwner());
        if (failed.length === 0 || isOtherOwner) selection.exit();
        else selection.select(failed.map(keyOf));
    }

    async function deleteSelected() {
        await run('delete', async (names, owner, begin) => {
            const text = names.length === 1 ? t`Delete this chat? This cannot be undone.` : t`Delete ${names.length} chats? This cannot be undone.`;
            if (!await confirmDestructiveAction({ text, confirmLabel: t`Delete` })) return null;
            begin();
            const failed = [];
            for (const [index, name] of names.entries()) {
                if (!isSameOwner(owner, await api.openOwner())) {
                    failed.push(...names.slice(index));
                    break;
                }
                try {
                    if (name === api.openChatName() || !await api.deleteChat(owner, name)) failed.push(name);
                } catch (error) {
                    console.error('[SillyBunny] A chat could not be deleted.', error);
                    failed.push(name);
                }
            }
            const query = frame.search?.query;
            try {
                await api.chatsChanged();
            } catch (error) {
                console.error('[SillyBunny] The chat list could not be redrawn.', error);
            }
            // Drawing the list again empties the search, whose filter holds until the mode ends.
            if (query) frame.search.setQuery(query);
            if (failed.length) toastError(t`${failed.length} of ${names.length} chats could not be deleted`);
            return failed;
        });
    }

    async function exportSelected() {
        await run('export', async (names, owner, begin) => {
            begin();
            // The archive helpers load when an export starts, so that opening Chat History fetches one module only.
            const archive = await importOrReport(import('./sillybunny-conversation/details/bulk-archive.js'), 'the archive of chats');
            if (!archive) return names;
            const { createArchive, fetchArchiveEntries, planArchiveNames, sanitiseFileName } = archive;
            const fileNames = planArchiveNames(names.map(name => ({ name, fallback: 'Chat' })), '.jsonl');
            const nameOfFile = new Map(fileNames.map((fileName, index) => [fileName, names[index]]));
            const encoder = new TextEncoder();
            const { entries, failed } = await fetchArchiveEntries(
                fileNames.map((fileName, index) => ({ name: fileName, source: names[index] })),
                async name => encoder.encode(await api.exportChat(owner, name)),
            );
            let failedNames = failed.map(item => nameOfFile.get(item.name));
            if (entries.length) {
                try {
                    const blob = await createArchive(await api.loadJsZip(), entries);
                    api.saveFile(blob, `${sanitiseFileName(`${owner.name} Chats`, 'Chats')}.zip`);
                } catch (error) {
                    console.error('[SillyBunny] The archive of chats could not be made.', error);
                    failedNames = names;
                }
            }
            if (failedNames.length) toastError(t`${failedNames.length} of ${names.length} chats could not be exported`);
            return failedNames;
        });
    }

    const selection = createSelectionMode({
        root: frame.surface,
        list,
        rowSelector: '.sb-chat-history-row',
        rowLabel: row => row.querySelector('.select_chat_block_filename')?.textContent?.trim() ?? '',
        isSelectable: key => key !== openKey(),
        unselectableReason: () => t`Open Chat`,
        iconOnlyAtNarrow: true,
        actionBar,
        actions: [
            { id: 'export', label: t`Export`, icon: 'fa-solid fa-file-export', onActivate: () => { void exportSelected(); } },
            { id: 'delete', label: t`Delete`, icon: 'fa-solid fa-trash-can', danger: true, onActivate: () => { void deleteSelected(); } },
        ],
        headerSlots: {
            get header() { return frame.header; },
            get headerStart() { return frame.headerStart; },
            get headerEnd() { return frame.headerEnd; },
            get titleNode() { return frame.titleNode; },
            get search() { return frame.search; },
            get closeButton() { return frame.closeButton; },
        },
        canEnter,
        openRowMenu,
    });

    /** Selects what the rule picks and returns whether it picked any, entering the mode when it is not active. */
    async function applyRule(pick, trigger) {
        const chats = await api.listChats(await api.openOwner());
        // The list shows at least one chat, so no chat at all is a read that failed.
        if (!chats.length) throw new Error('The chats could not be read.');
        // A search can hide some of them. Entering the mode closes the popover, so a rule that takes no chat has to know it before.
        const shown = new Set([...list.querySelectorAll('.sb-chat-history-row')].map(row => row.dataset.sbListKey));
        const keys = pick(chats, api.openChatName()).map(chat => keyOf(chat.name)).filter(key => shown.has(key));
        if (!keys.length) return false;
        if (!selection.isActive) selection.enter(null, trigger);
        if (!selection.isActive) return false;
        selection.select(keys);
        return true;
    }

    /** A popover with the field of a rule and a Select button. */
    function openRulePopover({ trigger, title, field, label, value, shortcuts = [], pick }) {
        const spin = createSpinRow({ label, field, value, min: 1, max: RULE_MAX });
        const content = document.createElement('div');
        content.className = 'sb-chat-history-rule';
        content.append(createPrefGroup({ rows: [spin] }).section);
        if (shortcuts.length) {
            const row = document.createElement('div');
            row.className = 'sb-chat-history-rule__shortcuts';
            for (const days of shortcuts) {
                const shortcut = document.createElement('button');
                shortcut.type = 'button';
                shortcut.className = 'menu_button';
                shortcut.textContent = String(days);
                shortcut.addEventListener('click', () => spin.setValue(days));
                row.append(shortcut);
            }
            content.append(row);
        }
        const status = document.createElement('small');
        status.className = 'sb-chat-history-rule__status';
        status.setAttribute('role', 'status');
        const submit = document.createElement('button');
        submit.type = 'button';
        submit.className = 'menu_button menu_button_primary sb-chat-history-rule__submit';
        submit.textContent = t`Select`;
        submit.addEventListener('click', async () => {
            status.textContent = '';
            submit.disabled = true;
            try {
                if (await applyRule(pick(spin.getValue()), trigger)) closeActionMenu({ restoreFocus: false });
                else status.textContent = t`No Results Found`;
            } catch (error) {
                console.error('[SillyBunny] A rule could not read the chats.', error);
                toastError(t`Could not load chat data. Try reloading the page.`);
            } finally {
                submit.disabled = false;
            }
        });
        content.append(status, submit);
        openPopover({ trigger, title, content, bounds: frame.surface, initialFocus: () => spin.control });
    }

    return {
        selection,
        get isBusy() { return selection.isBusy; },

        /** The first section of the header menu of Chat History. */
        menuSection(trigger) {
            const disabled = !canEnter() || selection.isBusy;
            return { items: [
                { label: t`Select`, icon: 'fa-solid fa-check-double', disabled, onSelect: () => selection.enter(null, trigger) },
                { label: t`Select Older Than…`, icon: 'fa-solid fa-clock-rotate-left', disabled, onSelect: () => openRulePopover({
                    trigger,
                    title: t`Older Than`,
                    field: 'chat-history-older-than',
                    label: t`Older Than`,
                    value: OLDER_THAN_DEFAULT,
                    shortcuts: OLDER_THAN_SHORTCUTS,
                    pick: days => rules.olderThan(days, api.now()),
                }) },
                { label: t`Keep Newest…`, icon: 'fa-solid fa-arrow-down-wide-short', disabled, onSelect: () => openRulePopover({
                    trigger,
                    title: t`Keep Newest`,
                    field: 'chat-history-keep-newest',
                    label: t`Keep Newest`,
                    value: KEEP_NEWEST_DEFAULT,
                    pick: rules.keepNewest,
                }) },
            ] };
        },

        /** The Select item of the menu of a row, or null while the mode is active. */
        rowMenuItem: row => selection.menuItem(row),

        /** Starts the mode with nothing selected. */
        start: trigger => selection.enter(null, trigger),

        /** Brings the mode in line with a list that was drawn again: chats that are gone leave it, and the new rows get their checks. */
        sync() {
            if (selection.isActive) selection.decorate({ prune: true });
        },

        destroy() {
            selection.destroy();
            actionBar.remove();
        },
    };
}
