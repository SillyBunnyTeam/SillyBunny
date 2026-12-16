/**
 * Source files that open a dialog, menu, popover or popup and that no surface of the registry names as a source, with the reason that each
 * stays out. `tests/unit/surface-registry-coverage.test.js` scans `public/` for those calls and fails for a file that is neither a source of a
 * surface nor listed here, so a new dialog or menu is registered or explained in the change that adds it. An entry that is registered later
 * is removed from this list, which the same test asks for.
 *
 * The reasons that recur: the surface needs a live service that the audit's throwaway server does not have (a model, a Horde request, an
 * Android shell), or it is a popup that a user's own script or a model's answer fills, whose frame another surface already registers.
 */

export const LEFT_OUT_SOURCES = Object.freeze({
    'public/scripts/sillybunny-conversation/reactions-ui.js': 'the "who reacted" popover opens from a reaction chip, and a message of the audit chat has no reaction: the reactions are written to the chat file, and the audit keeps its writes off',
    'public/scripts/sillybunny-koboldcpp-models.js': 'the model list opens from a KoboldCpp connection that answers; the audit server has no KoboldCpp backend',
    'public/scripts/slash-commands.js': 'popups that a script fills (/popup, /input, /pick, /delete): the frames are the registered `dialog.alert.popup-text` and `dialog.dialog.popup-input-text-area`',
    'public/scripts/slash-commands/SlashCommandReturnHelper.js': 'the popup of /popup-style commands: the frame is the registered `dialog.alert.popup-text`',
    'public/scripts/sillybunny-android-bridge.js': 'the confirm opens from the Android app shell only; the browser has no native bridge',
    'public/scripts/chat-backups.js': 'the cleanup preview opens from a folder of backup files that the audit server does not hold',
    'public/scripts/sillybunny-editor/leave-dialog.js': 'the unsaved-changes confirm opens when an editor with edits is left; each editor registers its own states, and the confirm is the shared `Popup` confirm frame',
    'public/scripts/action-loader.js': 'a progress popup that shows while a long task runs and closes itself; it has no stable open state',
    'public/scripts/extensions/tts/novel.js': 'a voice prompt of the NovelAI speech provider, which needs the provider selected and an account',
    'public/scripts/extensions/tts/coqui.js': 'a voice prompt of the Coqui speech provider, which needs the provider selected and its server',
    'public/scripts/extensions/guided-generations/index.js': 'the action menu of a bundled extension that is off in the audit settings',
    'public/scripts/extensions/translate/index.js': 'the confirm of "remove translations" needs the Translate extension on and a translated chat',
    'public/scripts/extensions/caption/index.js': 'the prompt popup of "Caption" needs a message image and a configured caption model',
    'public/scripts/extensions/in-chat-agents/agent-runner.js': 'the review popup of an agent that intercepts the main reply needs a model answer to intercept',
    'public/scripts/extensions/in-chat-agents/pathfinder/tool-confirmation.js': 'the tool confirmation opens when a model calls a tool, which needs a model',
    'public/scripts/extensions/in-chat-agents/prompt-transform-history-ui.js': 'the history popup opens from a message that an agent has rewritten, which needs a model answer',
    'public/scripts/extensions/in-chat-agents/companion/lorebook-sender.js': 'the auxiliary lorebook confirm opens from the companion\'s send flow, which needs a model answer',
    'public/scripts/horde.js': 'the timeout popup opens when a Horde request times out, which needs a failing Horde request',
    'public/scripts/textgen-models.js': 'the model download popups open from an Ollama or Tabby connection that answers; the audit server has none',
    'public/scripts/card-script-runtime.js': 'the permission confirm opens for a character card that carries scripts, which no audit character does',
    'public/scripts/sillybunny-manage/manage-window.js': 'the Manage window opens from the "Manage" footer item of a collection\'s drop-down, which exists only for a collection that registers an adapter in `sillybunny-manage/adapters/index.js`',
    'public/scripts/sysprompt.js': 'the import confirm opens while an instruct template file is imported; the shared `Popup` confirm frame is registered',
});
