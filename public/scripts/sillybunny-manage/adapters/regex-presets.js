import { saveSettingsDebounced } from '../../../script.js';
import { extension_settings } from '../../extensions.js';
import { t } from '../../i18n.js';

/** Sent after the presets changed outside the Regex extension's own handlers, so that it redraws its select and applies the choice. */
const CHANGED_EVENT = 'sb:regex-presets-changed';

/**
 * The saved regex presets, as the Manage window lists and deletes them. The settings hold the presets, and the Regex extension
 * draws them into its select, so the adapter writes the settings and announces the change; the extension redraws.
 * Upstream's `deletePreset` asks once for each preset, so a batch cannot call it.
 * @param {string} id `regex-presets`
 * @returns {object} A collection adapter, see `collection-list.js`.
 */
export function createAdapter(id) {
    const presets = () => (Array.isArray(extension_settings.regex_presets) ? extension_settings.regex_presets : []);

    return {
        id,
        title: () => t`Regex Presets`,
        failure: () => t`Your regex presets could not be listed`,
        icon: 'fa-solid fa-sliders',
        emptyTitle: () => t`No Regex Presets`,
        async list() {
            return presets().map(preset => ({ key: preset.id, label: preset.name, current: Boolean(preset.isSelected) }));
        },
        subscribe(onChange) {
            window.addEventListener(CHANGED_EVENT, onChange);
            return () => window.removeEventListener(CHANGED_EVENT, onChange);
        },
        async open(item) {
            const select = document.getElementById('regex_presets');
            const option = [...select?.options ?? []].find(candidate => candidate.value === item.key);
            if (!option) return false;
            if (option.selected) return undefined;
            // The extension's own change handler asks about unsaved changes, applies the preset and stores the choice.
            option.selected = true;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return undefined;
        },
        actions: [{
            id: 'delete',
            label: t`Delete`,
            icon: 'fa-solid fa-trash',
            danger: true,
            remove: true,
            confirm(count) {
                const question = count === 1 ? t`Delete this regex preset?` : t`Delete ${count} regex presets?`;
                return { text: `${question} ${t`This cannot be undone.`}`, confirmLabel: t`Delete` };
            },
            failure: (failed, total) => t`${failed} of ${total} regex presets could not be deleted`,
            async run(keys) {
                const list = presets();
                const wanted = new Set(keys);
                const selectedId = list.find(preset => preset.isSelected)?.id;
                const done = [];
                for (let index = list.length - 1; index >= 0; index--) {
                    if (!wanted.has(list[index].id)) continue;
                    done.unshift(list[index].id);
                    list.splice(index, 1);
                }
                const failed = keys.filter(key => !done.includes(key));
                if (!done.length) return { done, failed };

                // The selected preset stays selected unless it went; then the first one is, as after the single Delete.
                if (done.includes(selectedId)) list.forEach((preset, index) => { preset.isSelected = index === 0; });
                saveSettingsDebounced();
                window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { deleted: done } }));
                return { done, failed };
            },
        }],
    };
}
