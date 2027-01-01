import { saveSettingsDebounced } from '../../../script.js';
import { eventSource, event_types } from '../../events.js';
import { t, translate } from '../../i18n.js';
import { getPresetManager } from '../../preset-manager.js';
import { downloadJsonFiles } from '../export-files.js';

/**
 * What differs between the kinds. The titles are the headings that each kind already has: the backends' preset headings, which the
 * locales translate, and the headings of the template groups. `template` picks the noun of the alert. A Chat Completion preset has no
 * Export because its own export asks about proxy and secret fields, which one answer cannot give for a batch.
 */
const KINDS = Object.freeze({
    openai: { title: () => translate('Chat Completion Presets', 'openaipresets'), template: false, exportable: false },
    textgenerationwebui: { title: () => translate('Text Completion Presets', 'Text Completion presets'), template: false, exportable: true },
    kobold: { title: () => translate('Kobold Presets', 'kobldpresets'), template: false, exportable: true },
    novel: { title: () => translate('NovelAI Presets', 'novelaipresets'), template: false, exportable: true },
    sysprompt: { title: () => t`System Prompt`, template: false, exportable: true },
    instruct: { title: () => t`Instruct Template`, template: true, exportable: true },
    context: { title: () => t`Context Template`, template: true, exportable: true },
    reasoning: { title: () => t`Reasoning Template`, template: true, exportable: true },
});

/** The select that each preset manager keeps, which holds the presets and the one in use. */
function selectOf(id) {
    return $(getPresetManager(id)?.select)[0];
}

/**
 * The presets of one kind, as the Manage window lists and acts on them. The manager owns the presets and the select is the
 * list of its options, so the adapter reads the select and calls the manager for every write.
 * @param {keyof typeof KINDS} id The id the preset manager of the kind has.
 * @returns {object} A collection adapter, see `collection-list.js`.
 */
export function createAdapter(id) {
    const kind = KINDS[id];
    if (!kind) throw new TypeError(`${id} is not a kind of preset.`);

    const deleteAction = {
        id: 'delete',
        label: t`Delete`,
        icon: 'fa-solid fa-trash',
        danger: true,
        remove: true,
        confirm(count) {
            const question = kind.template
                ? (count === 1 ? t`Delete this template?` : t`Delete ${count} templates?`)
                : (count === 1 ? t`Delete this preset?` : t`Delete ${count} presets?`);
            return { text: `${question} ${t`This cannot be undone.`}`, confirmLabel: t`Delete` };
        },
        failure: (failed, total) => (kind.template
            ? t`${failed} of ${total} templates could not be deleted`
            : t`${failed} of ${total} presets could not be deleted`),
        async run(keys) {
            const manager = getPresetManager(id);
            if (!manager) return { done: [], failed: [...keys] };
            const done = [];
            const failed = [];
            for (const name of keys) {
                try {
                    (await manager.deletePreset(name) ? done : failed).push(name);
                } catch (error) {
                    console.error('Could not delete the preset.', error);
                    failed.push(name);
                }
            }
            // The change handler that stores the name of the chosen preset does not run when no preset is left to choose.
            if (id === 'openai' && done.length && !selectOf(id).options.length) manager.getPresetList().settings.preset_settings_openai = null;
            for (const name of done) await eventSource.emit(event_types.PRESET_DELETED, { apiId: id, name });
            if (done.length) saveSettingsDebounced();
            return { done, failed };
        },
    };

    const exportAction = {
        id: 'export',
        label: t`Export`,
        icon: 'fa-solid fa-file-export',
        failure: (failed, total) => (kind.template
            ? t`${failed} of ${total} templates could not be exported`
            : t`${failed} of ${total} presets could not be exported`),
        async run(keys) {
            const manager = getPresetManager(id);
            const inUse = manager?.getSelectedPresetName();
            const files = [];
            const failed = [];
            for (const name of keys) {
                try {
                    // The single Export writes the live settings under the chosen name, so unsaved edits go with it. Any other preset is read as it was saved.
                    const preset = name === inUse ? manager.getPresetSettings(name) : manager.getCompletionPresetByName(name);
                    if (!preset) throw new Error('The preset could not be read.');
                    files.push({ name, text: JSON.stringify(preset, null, 4) });
                } catch (error) {
                    console.error('Could not export the preset.', error);
                    failed.push(name);
                }
            }
            await downloadJsonFiles(files, { fallback: kind.template ? t`Template` : t`Preset`, archiveName: kind.title() });
            return { done: files.map(file => file.name), failed };
        },
    };

    return {
        id,
        title: kind.title,
        failure: () => (kind.template ? t`Your templates could not be listed` : t`Your presets could not be listed`),
        icon: 'fa-solid fa-sliders',
        emptyTitle: () => (kind.template ? t`No Templates` : t`No Presets`),
        async list() {
            const select = selectOf(id);
            const names = new Set();
            const items = [];
            for (const option of select?.options ?? []) {
                // `option.text` joins spaces that stand in a row, and the manager knows a preset by its exact name.
                const name = option.textContent;
                if (names.has(name)) continue;
                names.add(name);
                // The built-in Default cannot be deleted, so no action takes it.
                items.push({ key: name, label: name, current: option.selected, ...(option.value === 'gui' ? { selectable: false, badge: t`Built-in` } : {}) });
            }
            return items;
        },
        subscribe(onChange) {
            const select = selectOf(id);
            if (!select) return () => {};
            // jQuery's trigger('change') reaches only jQuery handlers, and upstream changes the select with both, so the bind goes through jQuery.
            const observer = new MutationObserver(() => onChange());
            observer.observe(select, { childList: true, subtree: true, characterData: true });
            $(select).on('change.sbManagePresets', onChange);
            return () => {
                observer.disconnect();
                $(select).off('change.sbManagePresets', onChange);
            };
        },
        async open(item) {
            const select = selectOf(id);
            const option = [...select?.options ?? []].find(candidate => candidate.textContent === item.key);
            if (!option) return false;
            if (option.selected) return undefined;
            // The write goes through the select, as a choice in the drop-down does, so the unsaved-changes guard and the autosave run.
            option.selected = true;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
            // A guard that asks first puts the old choice back, and the window stays under its question.
            return option.selected ? undefined : false;
        },
        actions: kind.exportable ? [deleteAction, exportAction] : [deleteAction],
    };
}
