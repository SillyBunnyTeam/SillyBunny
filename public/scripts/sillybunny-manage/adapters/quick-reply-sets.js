import { t } from '../../i18n.js';
import { quickReplyApi } from '../../extensions/quick-reply/index.js';
import { QuickReplySet } from '../../extensions/quick-reply/src/QuickReplySet.js';
import { downloadJsonFiles } from '../export-files.js';

/** The select of the set that the extension's editor shows. It is rebuilt whenever the settings redraw, so it is read each time. */
function editorSelect() {
    const select = document.getElementById('qr--set');
    return select instanceof HTMLSelectElement ? select : null;
}

/**
 * The Quick Reply sets of the extension. `quickReplyApi` owns the sets and every write goes through it, so a deleted set is
 * unlinked from the global, chat and character lists as the editor's own Delete does.
 * @returns {object} A collection adapter, see `collection-list.js`.
 */
export function createAdapter() {
    const deleteAction = {
        id: 'delete',
        label: t`Delete`,
        icon: 'fa-solid fa-trash',
        danger: true,
        remove: true,
        confirm(count) {
            const question = count === 1 ? t`Delete this Quick Reply set?` : t`Delete ${count} Quick Reply sets?`;
            return { text: `${question} ${t`This cannot be undone.`}`, confirmLabel: t`Delete` };
        },
        failure: (failed, total) => t`${failed} of ${total} Quick Reply sets could not be deleted`,
        async run(keys) {
            const done = [];
            const failed = [];
            for (const name of keys) {
                try {
                    await quickReplyApi.deleteSet(name);
                } catch (error) {
                    console.error('Could not delete the Quick Reply set.', error);
                    failed.push(name);
                    continue;
                }
                // The API answers nothing when the server refuses, so the list is what says whether the set went.
                (QuickReplySet.list.some(set => set.name === name) ? failed : done).push(name);
            }
            return { done, failed };
        },
    };

    const exportAction = {
        id: 'export',
        label: t`Export`,
        icon: 'fa-solid fa-file-export',
        failure: (failed, total) => t`${failed} of ${total} Quick Reply sets could not be exported`,
        async run(keys) {
            const files = [];
            const failed = [];
            for (const name of keys) {
                const set = QuickReplySet.get(name);
                // The editor's own Export writes the set as it serialises, which is what this does.
                if (set) files.push({ name, text: JSON.stringify(set) });
                else failed.push(name);
            }
            await downloadJsonFiles(files, { fallback: t`Quick Reply Set`, archiveName: t`Quick Reply Sets` });
            return { done: files.map(file => file.name), failed };
        },
    };

    return {
        id: 'quick-reply-sets',
        title: () => t`Quick Reply Sets`,
        failure: () => t`Your Quick Reply sets could not be listed`,
        icon: 'fa-solid fa-bolt',
        emptyTitle: () => t`No Quick Reply Sets`,
        async list() {
            const editing = editorSelect()?.value;
            return quickReplyApi.listSets().map(name => ({ key: name, label: name, current: name === editing }));
        },
        async open(item) {
            const select = editorSelect();
            if (!select || ![...select.options].some(option => option.value === item.key)) return false;
            if (select.value === item.key) return undefined;
            select.value = item.key;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return undefined;
        },
        actions: [deleteAction, exportAction],
    };
}
