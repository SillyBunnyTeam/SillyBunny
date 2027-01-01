import { characters, chat_metadata, saveSettingsDebounced } from '../../../script.js';
import { eventSource, event_types } from '../../events.js';
import { t } from '../../i18n.js';
import { power_user } from '../../power-user.js';
import { confirmActiveEditorLeave } from '../../sillybunny-editor/navigation.js';
import { collectWorldInfoUsers } from '../../sillybunny-world-info-editor.js';
import { getWorldInfoExportText } from '../../sillybunny-world-info-export.js';
import {
    METADATA_KEY, deleteWorldInfo, getWorldInfoEditorState, loadWorldInfo, openWorldInfoEditor, world_info, world_names,
} from '../../world-info.js';
import { downloadJsonFiles } from '../export-files.js';

const CHANGE_EVENTS = [event_types.WORLDINFO_UPDATED, event_types.WORLDINFO_RENAMED, event_types.WORLDINFO_DELETED];

/** Whether a character, a persona or the open chat links to the book. Other chats keep their link in files that the page has not read. */
function isLinked(name) {
    return collectWorldInfoUsers(name, characters, world_info.charLore, power_user.personas, power_user.persona_descriptions).length > 0
        || chat_metadata[METADATA_KEY] === name;
}

/** The sentence that says some of the books to delete are in use; empty when none is. It holds a count and no name. */
function linkedSentence(count, keys) {
    const linked = keys.filter(isLinked).length;
    if (!linked) return '';
    if (count === 1) return t`It is linked to a character, persona or chat.`;
    return linked === 1
        ? t`${linked} of them is linked to a character, persona or chat.`
        : t`${linked} of them are linked to a character, persona or chat.`;
}

/**
 * Removes a deleted book from the extra books of every character. The same cleanup as the Delete of the World Info editor, which
 * does it inline; `deleteWorldInfo()` clears the persona's link, the global selection and the open character's link itself.
 * @returns {boolean} Whether a character held the book.
 */
function unlinkFromCharacters(name) {
    if (!world_info.charLore?.some(link => link.extraBooks?.includes(name))) return false;
    world_info.charLore = world_info.charLore
        .map(link => ({ ...link, extraBooks: link.extraBooks?.filter(book => book !== name) ?? [] }))
        .filter(link => link.extraBooks.length > 0);
    return true;
}

async function deleteBooks(keys) {
    const done = [];
    const failed = [];
    let unlinked = false;
    for (const name of keys) {
        try {
            if (await deleteWorldInfo(name)) {
                done.push(name);
                unlinked = unlinkFromCharacters(name) || unlinked;
            } else {
                failed.push(name);
            }
        } catch (error) {
            console.error('Could not delete the lorebook.', error);
            failed.push(name);
        }
    }
    if (unlinked) saveSettingsDebounced();
    return { done, failed };
}

async function exportBooks(keys) {
    const files = [];
    const failed = [];
    for (const name of keys) {
        try {
            const data = await loadWorldInfo(name);
            if (!data) throw new Error('The lorebook could not be read.');
            files.push({ name, text: await getWorldInfoExportText(data) });
        } catch (error) {
            console.error('Could not export the lorebook.', error);
            failed.push(name);
        }
    }
    await downloadJsonFiles(files, { fallback: t`Lorebook`, archiveName: t`Lorebooks` });
    return { done: files.map(file => file.name), failed };
}

/** The editor's own buttons run the creation and the import, with their dialogs; the leave guard comes first, as it does in the book switcher. */
function pressEditorButton(id) {
    return async () => {
        if (await confirmActiveEditorLeave()) document.getElementById(id)?.click();
    };
}

/**
 * The lorebooks of the World Info editor, listed and acted on by the Manage window.
 * @returns {object} A collection adapter, see `collection-list.js`.
 */
export function createAdapter() {
    return {
        id: 'lorebooks',
        title: () => t`Worlds/Lorebooks`,
        failure: () => t`Your lorebooks could not be listed`,
        icon: 'fa-solid fa-book-atlas',
        emptyTitle: () => t`No Lorebooks`,
        list: async () => {
            const open = getWorldInfoEditorState().name;
            return (world_names ?? []).map(name => ({ key: name, label: name, current: name === open }));
        },
        subscribe(onChange) {
            for (const type of CHANGE_EVENTS) eventSource.on(type, onChange);
            // The event of a new book comes before `world_names` holds it. The editor writes its options when the names are read again.
            const observer = new MutationObserver(() => onChange());
            const select = document.getElementById('world_editor_select');
            if (select) observer.observe(select, { childList: true });
            return () => {
                for (const type of CHANGE_EVENTS) eventSource.removeListener(type, onChange);
                observer.disconnect();
            };
        },
        async open(item) {
            if (item.key === getWorldInfoEditorState().name) return undefined;
            if (!await confirmActiveEditorLeave()) return false;
            return await openWorldInfoEditor(item.key) ? undefined : false;
        },
        collectionCommands: () => [
            { label: t`New`, icon: 'fa-solid fa-plus', onSelect: pressEditorButton('world_create_button') },
            { label: t`Import World Info`, icon: 'fa-solid fa-file-import', onSelect: pressEditorButton('world_import_button') },
        ],
        actions: [
            {
                id: 'delete',
                label: t`Delete`,
                icon: 'fa-solid fa-trash',
                danger: true,
                remove: true,
                confirm(count, keys = []) {
                    const question = count === 1 ? t`Delete this lorebook?` : t`Delete ${count} lorebooks?`;
                    const text = [question, t`This cannot be undone.`, linkedSentence(count, keys)].filter(Boolean).join(' ');
                    return { text, confirmLabel: t`Delete` };
                },
                failure: (failed, total) => t`${failed} of ${total} lorebooks could not be deleted`,
                // Deleting the open book leaves it, as the editor's own Delete does, so unsaved edits are asked about once, before the alert.
                choose: async keys => (keys.includes(getWorldInfoEditorState().name) && !await confirmActiveEditorLeave() ? null : true),
                run: deleteBooks,
            },
            {
                id: 'export',
                label: t`Export`,
                icon: 'fa-solid fa-file-export',
                failure: (failed, total) => t`${failed} of ${total} lorebooks could not be exported`,
                run: exportBooks,
            },
        ],
    };
}
