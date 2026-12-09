/**
 * Overlays that no click or key of a user opens in the audit, with the reason. The keyboard audit finds the opener of an overlay from the
 * click or key of the open step on a control that was shown when it was pressed, and judges that Esc returns the focus to it; an overlay that
 * is listed here has none to return to. A key of this list is the surface id, `<surface id>~<state id>` for a state of a surface, and either
 * followed by `@<viewport>` for an overlay that has an opener at the other viewports. The audit fails for an overlay that has no opener and
 * is not listed, and for a listed one that has an opener, so the list is exactly the overlays that have none.
 * `tests/unit/surface-openerless.test.js` checks that each entry names an overlay of the registry.
 */

const NO_CONTROL = 'the open step calls the dialog\'s function in the page and clicks no control, because the control that a user presses sits behind another flow that this step does not drive';
const NO_CONTROL_STATUS = 'a status page that the step\'s stubbed answer or empty data produces, with no control that opens it';
const HIDDEN_CONTROL = 'an upstream button that the shell hides opens it, and the step clicks that button through the DOM; a user reaches it through a SillyBunny row or menu item that this step does not click yet';
const FIRST_RUN = 'the app shows it by itself at the first start, and the step shows it again with the shell\'s function';
const STATE_ROOT = 'the control that opens it lies inside the root of the state, which holds the surface\'s own header';

const reasons = (reason, ids) => ids.map(id => [id, reason]);

export const OPENERLESS = Object.freeze(Object.fromEntries([
    ...reasons(NO_CONTROL, [
        'chat.conversation.composer~emoji-chooser', 'chat.conversation.details', 'chat.conversation.details~advanced', 'chat.conversation.details~behaviour',
        'chat.conversation.details~chats', 'chat.conversation.details~chats-selecting', 'chat.conversation.details~files', 'chat.conversation.details~media',
        'chat.conversation.details~media-selecting', 'chat.conversation.details~pinned', 'chat.conversation.details~pinned-selecting',
        'chat.conversation.details~preferences', 'chat.conversation.details~profile', 'dialog.alert.delete-media', 'dialog.alert.legacy-dialogue-popup',
        'dialog.alert.popup-text', 'dialog.dialog.font-import-name', 'dialog.dialog.group-member-choice', 'dialog.dialog.icon-picker',
        'dialog.dialog.lorebook-character', 'dialog.dialog.lorebook-chat', 'dialog.dialog.persona-selection', 'dialog.dialog.popup-input-text-area',
        'dialog.dialog.preset-import', 'dialog.dialog.quick-reply-transfer', 'dialog.dialog.regex-import-target', 'dialog.own-frame.crop', 'dialog.own-frame.image-zoom',
        'dialog.window.prompt-itemization', 'dialog.window.quick-reply-editor', 'dialog.window.scenario-override', 'editor.quick-reply', 'header.dialog.explicit',
        'header.dialog.window-close', 'header.side-panel.chat-sidebar', 'menu.select2.extension-dropdown', 'panel.moving.expression-holder',
        'panel.moving.visual-novel', 'panel.side.chat-sidebar',
    ]),
    ...reasons(NO_CONTROL_STATUS, [
        'status.assistant-picker.empty', 'status.companion-panel.empty', 'status.companion-panel.no-state', 'status.home.about-unknown', 'status.logprobs.empty',
        'status.picker.empty', 'status.settings.search-no-match',
    ]),
    ...reasons(HIDDEN_CONTROL, [
        'dialog.dialog.color-picker', 'dialog.dialog.color-picker~invalid-hex', 'dialog.dialog.connection-profile-create', 'dialog.dialog.connection-profile-delete-all',
        'dialog.dialog.connection-profile-edit', 'dialog.dialog.connection-profile-folders', 'dialog.dialog.connection-profile-view',
        'dialog.dialog.custom-css-assistant', 'dialog.dialog.embedded-lorebook-import', 'dialog.dialog.lorebook-persona', 'dialog.dialog.lorebook-sorting',
        'dialog.dialog.message-screenshot', 'dialog.dialog.persona-create', 'dialog.dialog.tts-voices', 'dialog.window.api-key-manager', 'dialog.window.assets-browser',
        'dialog.window.comfy-workflow-editor', 'dialog.window.custom-endpoint-parameters', 'dialog.window.data-bank', 'dialog.window.data-bank~attachment-edit',
        'dialog.window.data-maid', 'dialog.window.debug-menu', 'dialog.window.debugger-report', 'dialog.window.maximized-editor', 'dialog.window.prompt-inspector',
        'dialog.window.regex-debugger', 'dialog.window.regex-editor', 'dialog.window.sampler-select', 'dialog.window.secrets-view', 'dialog.window.token-counter',
        'header.side-panel.authors-note', 'list.databank', 'panel.companion.panel', 'panel.moving.gallery', 'panel.moving.group-members-popout',
        'panel.moving.summary-popout', 'panel.side.authors-note', 'panel.side.authors-note~position-before', 'panel.side.cfg', 'panel.side.cfg~group-chat',
        'panel.side.stacked', 'panel.side.token-probabilities', 'panel.side.token-probabilities~token-selected', 'status.chat-history.empty', 'status.databank.empty',
        'status.secrets.no-keys',
    ]),
    ...reasons(STATE_ROOT, [
        'header.settings.sidebar~search-open',
    ]),
    ...reasons(FIRST_RUN, ['home.welcome.first-run', 'home.welcome.first-run~import-page', 'home.welcome.first-run~persona-named', 'home.welcome.first-run~persona-page', 'home.welcome.first-run~whats-next']),
    ['panel.moving.quick-reply-popout@390x844', 'an upstream button that the phone layout hides opens it; the desktop layout shows the button and the step clicks it'],
].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
