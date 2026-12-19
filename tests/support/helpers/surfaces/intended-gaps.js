/**
 * Gaps that the keyboard audit finds and that are intended: a decision of the maintainers, or a line of `docs/DESIGN.md`, says the surface
 * behaves so. The audit does not record such a gap; it names it in the unit's notes with its decision, and it fails when an entry no longer
 * occurs, so the list can only shrink. A gap that no decision covers is a record of the baseline, whatever it looks like.
 *
 * A key is a unit: the surface id, or `<surface id>~<state id>` for a state of a surface, as `openerless.js` writes it. An entry names the
 * check and the kind of the gap, and `decision`: the source and what it says.
 * `tests/unit/ci/surface-intended-gaps.test.js` checks that each key names a surface or state of the registry and that each entry names a check
 * and a kind that the audit has.
 */

const FIRST_RUN_ESCAPE = {
    check: 'escape',
    kind: 'no-close',
    decision: 'docs/DESIGN.md, Dialogs, Keyboard: "Esc activates Cancel". The first-run Welcome has no Cancel or Close, because a persona name is required, and `sillybunny-welcome.js` (`stepGuard`) lets Escape do nothing on the first page of a first run.',
};
const NO_ESCAPE_ON_DISPLAY_MODE = {
    check: 'escape',
    kind: 'no-close',
    decision: 'decision-log.md, round "Overnight" (2026-12-10): "Esc on expression holder and Visual Novel panel: nothing". They are display modes that have no close control.',
};
const SECONDARY_CLICK_SELECTS = {
    check: 'menu',
    kind: 'secondary-click-acts',
    decision: 'docs/DESIGN.md Selection Mode, Entering: a secondary click on an item also selects it, and the Media page has no row menu; decision-log 2026-12-12 (K-7). The click starts selection, so it opens no menu.',
};
const SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW = {
    check: 'menu',
    kind: 'secondary-click-acts',
    decision: 'docs/DESIGN.md Manage Window, Rows: "A row has no ⋮. The secondary click, the Menu key, Shift+F10 or a long press on a row selects it and enters selection mode"; decision-log 2026-12-16 (revisited, fewer HIG deviations). The click selects the row, so it opens no menu.',
};
const SECONDARY_CLICK_IN_SELECTION_MODE = {
    check: 'menu',
    kind: 'secondary-click-acts',
    decision: 'docs/DESIGN.md Selection Mode, Secondary click while selecting; decision-log 2026-12-13 (K-7): once selection mode is active, a secondary click or the Menu key on an item does nothing (`selection-mode.js`, `handleContextMenu`), so the click, the Menu key and Shift+F10 open no menu and change nothing on these rows.',
};

/** @type {Readonly<Record<string, ReadonlyArray<{ check: string, kind: string, decision: string }>>>} */
export const INTENDED = Object.freeze({
    'chat.conversation.details~media': [SECONDARY_CLICK_SELECTS],
    'dialog.window.manage-lorebooks': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-lorebooks~selection-mode': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-presets': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-presets~selection-mode': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-profiles': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-quick-reply-sets': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-regex-presets': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'dialog.window.manage-regex-presets~selection-mode': [SECONDARY_CLICK_SELECTS_IN_MANAGE_WINDOW],
    'home.welcome.first-run': [FIRST_RUN_ESCAPE],
    'home.welcome.first-run~import-page': [FIRST_RUN_ESCAPE],
    'home.welcome.first-run~persona-named': [FIRST_RUN_ESCAPE],
    'home.welcome.first-run~persona-page': [FIRST_RUN_ESCAPE],
    'home.welcome.first-run~whats-next': [FIRST_RUN_ESCAPE],
    'list.agents~selection-mode': [SECONDARY_CLICK_IN_SELECTION_MODE],
    'list.backgrounds~selection-mode': [SECONDARY_CLICK_IN_SELECTION_MODE],
    'list.folder-manager~selection-mode': [SECONDARY_CLICK_IN_SELECTION_MODE],
    'panel.moving.expression-holder': [NO_ESCAPE_ON_DISPLAY_MODE],
    'panel.moving.visual-novel': [NO_ESCAPE_ON_DISPLAY_MODE],
});

/**
 * The entry that makes a gap intended, or `undefined`.
 * @param {{ surface: string, stateId?: string, check: string, kind: string }} gap
 */
export function intendedFor({ surface, stateId, check, kind }) {
    return INTENDED[stateId ? `${surface}~${stateId}` : surface]?.find(entry => entry.check === check && entry.kind === kind);
}
