/**
 * Overlays that no click or key of a user opens in the audit, with the reason. The keyboard audit finds the opener of an overlay from the
 * trusted click or key that the open step makes, and judges that Esc returns the focus to it; an overlay that is listed here has none to
 * return to. A key of this list is the surface id, or `<surface id>~<state id>` for a state of a surface. The audit fails for an overlay that
 * has no opener and is not listed, and for a listed one that has an opener, so the list is exactly the overlays that have none.
 * `tests/unit/surface-openerless.test.js` checks that each entry names an overlay of the registry.
 */

const NO_CONTROL = 'the open step calls the dialog\'s function in the page and clicks no control, because the control that a user presses sits behind another flow that this step does not drive';
const NO_CONTROL_STATUS = 'a status page that the step\'s stubbed answer or empty data produces, with no control that opens it';
const HIDDEN_CONTROL = 'an upstream button that the shell hides opens it, and the step clicks that button through the DOM; a user reaches it through a SillyBunny row or menu item that this step does not click yet';

const reasons = (reason, ids) => ids.map(id => [id, reason]);

export const OPENERLESS = Object.freeze(Object.fromEntries([
    ...reasons(NO_CONTROL, [
        'dialog.alert.delete-media', 'dialog.alert.legacy-dialogue-popup', 'dialog.alert.popup-text', 'dialog.dialog.font-import-name', 'dialog.dialog.group-member-choice',
        'dialog.dialog.icon-picker', 'dialog.dialog.persona-selection', 'dialog.dialog.popup-input-text-area', 'dialog.dialog.preset-import', 'dialog.dialog.quick-reply-transfer',
        'dialog.dialog.regex-import-target', 'dialog.own-frame.crop', 'dialog.own-frame.image-zoom', 'dialog.window.prompt-itemization', 'dialog.window.quick-reply-editor',
        'editor.quick-reply', 'header.dialog.explicit', 'header.dialog.window-close', 'menu.select2.extension-dropdown', 'panel.moving.visual-novel',
    ]),
    ['home.welcome.first-run', 'the app shows it by itself at the first start, and the step shows it again with the shell\'s function'],
    ...reasons(NO_CONTROL_STATUS, [
        'status.assistant-picker.empty', 'status.companion-panel.empty', 'status.companion-panel.no-state', 'status.home.about-unknown', 'status.picker.empty',
        'status.settings.search-no-match',
    ]),
    ...reasons(HIDDEN_CONTROL, [
        'chat.conversation.details', 'dialog.dialog.connection-profile-create', 'dialog.dialog.connection-profile-delete-all', 'dialog.dialog.connection-profile-edit',
        'dialog.dialog.connection-profile-folders', 'dialog.dialog.connection-profile-view', 'dialog.dialog.custom-css-assistant', 'dialog.dialog.embedded-lorebook-import',
        'dialog.dialog.lorebook-persona', 'dialog.dialog.lorebook-sorting', 'dialog.dialog.persona-create', 'dialog.dialog.switch-branch', 'dialog.dialog.tts-voices',
        'dialog.window.api-key-manager', 'dialog.window.assets-browser', 'dialog.window.comfy-workflow-editor', 'dialog.window.custom-endpoint-parameters', 'dialog.window.data-maid',
        'dialog.window.debug-menu', 'dialog.window.debugger-report', 'dialog.window.maximized-editor', 'dialog.window.prompt-inspector', 'dialog.window.regex-debugger',
        'dialog.window.regex-editor', 'dialog.window.sampler-select', 'dialog.window.secrets-view', 'dialog.window.token-counter', 'panel.moving.group-members-popout',
        'status.databank.empty', 'status.secrets.no-keys',
    ]),
].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
