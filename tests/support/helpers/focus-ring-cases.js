/**
 * The controls that `focus-ring-one-per-stop*.e2e.js` focuses, by fix group of the keyboard audit's K-6 (two rings at once) and
 * K-11 (a focused control that shows no ring). `drawer` names the element that draws the ring: the control itself unless it
 * says otherwise. See `helpers/focus-ring-carriers.js`.
 *
 * `FREE` lists the surfaces that need no seeded fixture (every engine runs them, in the main suite); `SEEDED` those that need the
 * audit's agent, persona, lorebook, regex scripts, group or recent chats, which run on the seeded server of the audit config
 * (`playwright.audit.config.js`; CI does not run it). The composer, the Role control, the first Home card and the Summarize panel
 * need only the bundled character, and have their own main-suite specs (`focus-ring-composer`, `-character-editor`, `-home-and-panels`).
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
    // K-11: the accent swatches of Appearance draw the shared ring, round their own shape.
    { surface: 'settings.customize.appearance', state: 'expanded', checks: [{ selector: '.sb-accent-preset', name: 'accent swatch' }] },
    // K-11: an editor's buttons draw the shared ring, though a reset for the editor's buttons sets `box-shadow: none`.
    { surface: 'editor.prompt', checks: [
        { selector: '.sb-prompt-dropdown', name: 'dropdown button', viewports: ['1440x900'] },
        { selector: '.sb-prompt-property-summary', name: 'property summary button', viewports: ['390x844'] },
    ] },
];

/** @type {RingCase[]} */
export const SEEDED = [
    // K-6: a field that a row or a wrapper draws shows its ring there, and the input inside draws none.
    { surface: 'editor.agent', checks: [
        ENTRY_ROW_INPUT,
        CHIP_FIELD,
        // K-11
        { selector: '.sb-persona-entry-actions > button.menu_button_icon', name: 'header button' },
        { selector: '.sb-editor-label-row > button.menu_button_icon', name: 'label row button' },
        { selector: '.ica-agent-regex-list label.ds-row-switch > button.menu_button_icon', name: 'regex row button' },
        { selector: '.sb-prompt-dropdown', name: 'dropdown button', viewports: ['1440x900'] },
        { selector: '.sb-prompt-property-summary', name: 'property summary button', viewports: ['390x844'] },
    ] },
    { surface: 'editor.persona', checks: [
        ENTRY_ROW_INPUT,
        SELECT_TRIGGER,
        { selector: 'section.sb-persona-entry > header > button.menu_button_icon', name: 'header button' },
        // A control on a picture draws the ring outside: an inset shadow would paint under the picture.
        { selector: '.sb-persona-change-image', name: 'avatar button', form: 'outline' },
    ] },
    { surface: 'editor.worldinfo.entry', checks: [CHIP_FIELD, { selector: '.sb-chip__remove', name: 'chip remove button' }, SELECT_TRIGGER] },
    { surface: 'editor.worldinfo.entry', state: 'properties-open', checks: [{ selector: '.sb-wi-dropdown', name: 'dropdown button', viewports: ['390x844'] }] },
    { surface: 'settings.backend.sampling', state: 'expanded', checks: [{ selector: '#openai_logit_bias_new_preset', name: 'icon button in a select row' }] },
    // K-6: a Home card is one button laid over the card; the card draws the ring and the button draws none. The first card is in `focus-ring-home-and-panels.e2e.js`.
    { surface: 'home.home', checks: [{ selector: 'button.recentChatOpen', drawer: '.recentChat', name: 'recent chat' }] },
    { surface: 'status.home.offline', checks: [{ selector: 'button.sbHomeCardOpen', drawer: '.sbHomeCard', name: 'card' }] },
    // K-6: the group chat's text box draws its own accent ring, and its form draws none. The roleplay composer is in `focus-ring-composer.e2e.js`.
    { surface: 'chat.group.transcript', checks: [{ selector: '#send_textarea', name: 'send box' }] },
    // K-6: a checkbox that is not a switch draws the outline ring alone (DESIGN.md, Focus Ring), without upstream's inset ring. The Summarize panel's is in `focus-ring-home-and-panels.e2e.js`.
    { surface: 'list.regex-scripts', state: 'bulk-edit', checks: [{ selector: '.regex_bulk_checkbox', name: 'bulk checkbox' }] },
    // K-11
    { surface: 'dialog.dialog.quick-reply-transfer', checks: [{ selector: '.popup-button-custom', name: 'dialog button', viewports: ['390x844'] }] },
    // K-11: the tracker preview shows markup that a template wrote, whose summary carries a shadow of its own, so the ring is an outline.
    { surface: 'dialog.window.agent-tracker-kit', checks: [{ selector: '.ica--tracker-preview-frame details > summary', name: 'summary in the preview' }] },
];
