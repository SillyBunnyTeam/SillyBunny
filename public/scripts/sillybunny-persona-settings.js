import { eventSource, event_types } from './events.js';
import { saveSettingsDebounced } from '../script.js';
import { t, translate } from './i18n.js';
import { power_user } from './power-user.js';
import { openDialog } from './sillybunny-editor/dialog.js';
import { createPrefGroup, createSwitchRow, releaseRowIds } from './sillybunny-editor/rows.js';
import { isPersonaMemoryOn } from './sillybunny-persona-memory.js';
import { SB_PERSONA_SETTINGS } from './sillybunny-settings-subpage-descriptors.js';

/** @type {ReturnType<typeof openDialog>|null} */
let dialog = null;

/**
 * The switches of SillyTavern keep their own inputs and handlers in the page, so that its code and extensions still find them. A
 * row here clicks its input, and follows it when other code changes it.
 * @param {string} id
 */
function upstreamSwitch(id) {
    const input = document.getElementById(id);
    if (!(input instanceof HTMLInputElement)) throw new Error(`Persona settings require #${id}.`);
    return { isOn: () => input.checked, toggle: () => input.click() };
}

const chatMemorySwitch = {
    isOn: isPersonaMemoryOn,
    toggle: () => {
        power_user.sb_persona_chat_memory = !isPersonaMemoryOn();
        saveSettingsDebounced();
    },
};

/** Opens the settings that hold for every persona. */
export function openPersonaSettings() {
    if (dialog?.isOpen) return dialog;
    const switches = SB_PERSONA_SETTINGS.map(({ id, label, subtitle, isCopyPlaceholder }) => {
        const control = id === 'sb_persona_chat_memory' ? chatMemorySwitch : upstreamSwitch(id);
        const row = createSwitchRow({
            label: translate(label), subtitle: subtitle && translate(subtitle), field: id, checked: control.isOn(),
            onChange: checked => { if (checked !== control.isOn()) control.toggle(); },
        });
        if (isCopyPlaceholder) row.row.querySelector('.ds-row-subtitle').dataset.sbCopyPlaceholder = 'true';
        return { control, row };
    });
    const sync = () => {
        for (const { control, row } of switches) row.setValue(control.isOn());
    };
    const { section, group } = createPrefGroup({ field: 'persona-settings', rows: switches.map(({ row }) => row) });
    group.setAttribute('aria-label', t`Persona Settings`);
    dialog = openDialog({ tier: 'dialog', title: t`Persona Settings`, content: section, className: 'sb-persona-settings' });
    eventSource.on(event_types.SETTINGS_UPDATED, sync);
    dialog.closed.then(() => {
        dialog = null;
        eventSource.removeListener(event_types.SETTINGS_UPDATED, sync);
        releaseRowIds(section);
    });
    return dialog;
}
