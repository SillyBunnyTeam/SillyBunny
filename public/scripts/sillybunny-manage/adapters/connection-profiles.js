import { saveSettings } from '../../../script.js';
import { eventSource, event_types } from '../../events.js';
import { extension_settings } from '../../extensions.js';
import { moveProfileToFolder } from '../../extensions/connection-manager/index.js';
import { confirmProfileSwitch } from '../../extensions/connection-manager/profile-dirty-state.js';
import { t } from '../../i18n.js';
import { openPicker } from '../../sillybunny-editor/picker.js';

/** The picker's value for the root, which a folder's id never equals. */
const ROOT = 'root';

function settings() {
    return extension_settings.connectionManager;
}

function profiles() {
    return Array.isArray(settings()?.profiles) ? settings().profiles : [];
}

function folders() {
    const list = Array.isArray(settings()?.folders) ? settings().folders : [];
    return list.toSorted((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
}

/** Tells the connection manager that the saved profiles changed outside its own controls, so its drop-down and details redraw. */
function announce(detail) {
    document.dispatchEvent(new CustomEvent('sb:connection-profiles-changed', { detail }));
}

/**
 * The saved connection profiles. The extension owns them, in its settings, and the drop-down that the connections panel shows is
 * a view of that list, so the adapter writes the settings and then announces the change for the extension to redraw.
 * @returns {object} A collection adapter, see `collection-list.js`.
 */
export function createAdapter() {
    const moveAction = {
        id: 'move',
        label: t`Move to Folder…`,
        icon: 'fa-solid fa-folder-open',
        failure: (failed, total) => t`${failed} of ${total} profiles could not be moved`,
        choose(keys, { trigger, bounds }) {
            return new Promise(resolve => {
                let picked = false;
                openPicker({
                    trigger,
                    title: t`Move to Folder`,
                    items: [{ value: ROOT, label: t`Root (No Folder)` }, ...folders().map(folder => ({ value: folder.id, label: folder.name }))],
                    selected: null,
                    bounds,
                    onSelect(value) {
                        picked = true;
                        resolve({ folderId: value === ROOT ? null : value });
                    },
                    onClose() {
                        if (!picked) resolve(null);
                    },
                });
            });
        },
        async run(keys, { folderId }) {
            const done = [];
            const failed = [];
            const moved = [];
            for (const id of keys) {
                const profile = profiles().find(candidate => candidate.id === id);
                if (!profile) {
                    failed.push(id);
                    continue;
                }
                const before = { ...profile };
                // A profile that is in the folder already has nothing to move and is done.
                if ((profile.folderId ?? null) === folderId) {
                    done.push(id);
                } else if (moveProfileToFolder(id, folderId)) {
                    done.push(id);
                    moved.push({ before, profile });
                } else {
                    failed.push(id);
                }
            }
            if (moved.length) {
                await saveSettings();
                for (const { before, profile } of moved) await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, before, profile);
                announce({ clearedSelected: false });
            }
            return { done, failed };
        },
    };

    const deleteAction = {
        id: 'delete',
        label: t`Delete`,
        icon: 'fa-solid fa-trash',
        danger: true,
        remove: true,
        confirm(count) {
            const question = count === 1 ? t`Delete this profile?` : t`Delete ${count} profiles?`;
            return { text: `${question} ${t`This cannot be undone.`}`, confirmLabel: t`Delete` };
        },
        failure: (failed, total) => t`${failed} of ${total} profiles could not be deleted`,
        async run(keys) {
            const asked = new Set(keys);
            const removed = profiles().filter(profile => asked.has(profile.id));
            const present = new Set(removed.map(profile => profile.id));
            const done = keys.filter(key => present.has(key));
            const failed = keys.filter(key => !present.has(key));
            if (!removed.length) return { done, failed };
            const clearedSelected = done.includes(settings().selectedProfile);
            settings().profiles = profiles().filter(profile => !asked.has(profile.id));
            if (clearedSelected) settings().selectedProfile = null;
            await saveSettings();
            for (const profile of removed) await eventSource.emit(event_types.CONNECTION_PROFILE_DELETED, profile);
            announce({ clearedSelected });
            return { done, failed };
        },
    };

    return {
        id: 'connection-profiles',
        title: () => t`Connection Profiles`,
        failure: () => t`Your connection profiles could not be listed`,
        icon: 'fa-solid fa-plug',
        emptyTitle: () => t`No Profiles`,
        async list() {
            const folderNames = new Map(folders().map(folder => [folder.id, folder.name]));
            return profiles()
                .toSorted((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))
                .map(profile => ({
                    key: profile.id,
                    label: profile.name || profile.id,
                    subtitle: folderNames.get(profile.folderId),
                    current: profile.id === settings().selectedProfile,
                }));
        },
        async open(item) {
            const select = document.getElementById('connection_profiles');
            if (!(select instanceof HTMLSelectElement) || ![...select.options].some(option => option.value === item.key)) return false;
            if (select.value === item.key) return undefined;
            // The guard is the one the drop-down asks: it offers to save or discard edits that the switch would lose.
            if (!(await confirmProfileSwitch(item.key))) return false;
            select.value = item.key;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return undefined;
        },
        actions: [moveAction, deleteAction],
    };
}
