/**
 * The controls that `focus-ring-one-per-stop*.e2e.js` focuses, by fix group of the keyboard audit's K-6 (two rings at once) and
 * K-11 (a focused control that shows no ring). `drawer` names the element that draws the ring: the control itself unless it
 * says otherwise. See `helpers/focus-ring-carriers.js`.
 *
 * A group lists the cases of the surfaces that need no seeded fixture (`FREE`, run by every engine) apart from the ones that do
 * (`SEEDED`, run on the seeded server of the audit config).
 */

/** @typedef {import('./focus-ring-carriers.js').RingCase} RingCase */

const ENTRY_ROW_INPUT = { selector: 'input[id^="sb-row-"]', drawer: '.ds-row-entry--floating', name: 'entry row field' };
const CHIP_FIELD = { selector: '.sb-chip-entry__input', drawer: '.sb-chip-entry', name: 'chip field' };
const SELECT_TRIGGER = { selector: '.ds-select-row__trigger', drawer: '.ds-select-row', name: 'select row' };

/** @type {RingCase[]} */
export const FREE = [
    // K-6: a select row draws one ring round the row while its picker has focus, and a control beside the picker draws its own.
    { surface: 'settings.worldinfo.global', checks: [SELECT_TRIGGER] },
    { surface: 'settings.backend.presets', state: 'expanded', checks: [{ selector: 'a.note-link-span', name: 'help link in a select row' }] },
    { surface: 'settings.customize.interface', state: 'expanded', checks: [{ selector: '#movingui-preset-save-button', name: 'icon button in a select row' }] },
    { surface: 'settings.customize.extensions', state: 'detail-page', checks: [{ selector: '#expression_custom_add', name: 'button in a select row' }] },
];

/** @type {RingCase[]} */
export const SEEDED = [
    // K-6: a field that a row or a wrapper draws shows its ring there, and the input inside draws none.
    { surface: 'editor.agent', checks: [ENTRY_ROW_INPUT, CHIP_FIELD] },
    { surface: 'editor.persona', checks: [ENTRY_ROW_INPUT, SELECT_TRIGGER] },
    { surface: 'editor.worldinfo.entry', checks: [CHIP_FIELD, { selector: '.sb-chip__remove', name: 'chip remove button' }, SELECT_TRIGGER] },
    { surface: 'settings.backend.sampling', state: 'expanded', checks: [{ selector: '#openai_logit_bias_new_preset', name: 'icon button in a select row' }] },
    // K-6: a Home card is one button laid over the card; the card draws the ring and the button draws none.
    { surface: 'home.home', checks: [{ selector: 'button.sbHomeCardOpen', drawer: '.sbHomeCard', name: 'card' }, { selector: 'button.recentChatOpen', drawer: '.recentChat', name: 'recent chat' }] },
    { surface: 'status.home.offline', checks: [{ selector: 'button.sbHomeCardOpen', drawer: '.sbHomeCard', name: 'card' }] },
    // K-6: the composer's text box draws its own accent ring, and its form draws none.
    { surface: 'chat.group.transcript', checks: [{ selector: '#send_textarea', name: 'send box' }] },
    { surface: 'chat.roleplay.bubbles', checks: [{ selector: '#send_textarea', name: 'send box' }] },
    // K-6: a checkbox that is not a switch draws the outline ring alone (DESIGN.md, Focus Ring), without upstream's inset ring.
    { surface: 'panel.moving.summary-popout', checks: [{ selector: '#memory_frozen', name: 'checkbox' }] },
    { surface: 'list.regex-scripts', state: 'bulk-edit', checks: [{ selector: '.regex_bulk_checkbox', name: 'bulk checkbox' }] },
];
