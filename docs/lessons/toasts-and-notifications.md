# Toasts and in-app notifications

**Read this when you change:** `public/scripts/sillybunny-toast-form.js`, `public/scripts/sillybunny-toast-motion.js`, `public/scripts/sillybunny-toast-notification.js`, `public/scripts/sillybunny-toast-placement.js`, `public/scripts/sillybunny-notification-centre.js`, `public/scripts/sillybunny-notification-storage.js`, `public/scripts/sillybunny-notification-kept.js`, `public/scripts/sillybunny-notification-swipe.js`, `public/scripts/sillybunny-server-notifications.js`, `src/sillybunny-notifications.js`, `public/css/sillybunny-notification-centre.css`, `public/css/sillybunny-theme.css` (toast rules), `public/scripts/sillybunny-connection-notices.js`, `public/scripts/sillybunny-prompt-editor.js`, `public/scripts/sillybunny-request-errors.js`, `public/scripts/chats.js`, `public/scripts/sillybunny-conversation/reply-events.js`, `tests/unit/dialogs/toast-sheet-css.test.js`, `tests/unit/dialogs/toast-theme-contrast.test.js`.

## Toast rules keyed on the form marker

- **Rule:** Key every toast rule on `#sb-toast-overlay > .sb-form-toast` or `#toast-container > .sb-form-notification`, never on `.toast`. Style a toast, or a button inside one, in no surface sheet.
- **Why:** A call can replace `toastClass` (`/echo cssClass=foo`), and the toast then loses its style and shows toastr's PNG icon.
- **Guard:** `tests/unit/dialogs/toast-sheet-css.test.js` (`are keyed on the marker of the form…` scans `sillybunny-theme.css`; `no surface styles a toast or a button inside one` scans every other app and bundled extension sheet).

## Properties that the toast measure reads

- **Rule:** No toast rule puts `!important` on `width`, `min-width`, `max-width`, `position` or `white-space`. `classifyToast()` measures the one-line width in a hidden `.sb-toast-measure` clone under the toast's own CSS.
- **Why:** The clone's rule stops winning, and one message takes a different form in different windows.
- **Guard:** partial: `tests/unit/dialogs/toast-sheet-css.test.js` (`no toast rule is important on what the measuring rule sets…`) scans `sillybunny-theme.css`; no other app sheet may style a toast.

## The timeOut of 0 in a call

- **Rule:** `timeOut: 0` makes an error or a warning critical: it stays until the user dismisses it. It makes an info message running work, which the caller ends with `toastr.clear()` in a `finally`. A question adds `stays: true`. Leave it out of every other call.
- **Why:** A critical banner holds back the ones behind it. Running work has no Dismiss, so a path that forgets it leaves it for good.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-queue.test.js` (`the timing rule`); no test judges whether a call should be critical.

## onHidden ends the banner, not the message

- **Rule:** In `onHidden`, keep what a button of the message or a later `toastr.clear(toast)` needs. It runs once, when the banner is over or a message without one enters the list; for a critical message, when the user dismisses it.
- **Why:** The notification centre still has the card, and its buttons work. A caller that dropped its handle calls `toastr.clear(null)`, which takes every message on screen.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-lifecycle.test.js` (`its caller hears once`), `tests/unit/editors/sillybunny-prompt-editor.test.js` (Undo). A new caller has no test.

## A message says what it is about

- **Rule:** A notification that can come again, with a button, with other words, or for several chats, passes the option `about`: a string that names the one thing it is about (`showNotice()` in `sillybunny-connection-notices.js`). The newest message about a thing replaces the older one.
- **Why:** Without it the words decide: two chats become one entry, and a repeated failure with a button fills the list.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-lifecycle.test.js` (`a message whose call says what it is about`). A new caller has no test.

## One record holds the state of a message

- **Rule:** Change `state` only in the functions under "The life of a message" in `sillybunny-toast-motion.js`. Set it before you stop a motion, because a cancelled motion runs its end. Run a caller's function through `runForCaller()`, after the change.
- **Why:** A second flag or counter for the same fact drifts: a removed card came back into the list, and an error in `onHidden` stopped every later banner.
- **Guard:** `tests/unit/dialogs/sillybunny-notification-lifecycle.test.js`

## A card in the hand of a finger

- **Rule:** Code that takes a card to another place, animates it or lets it go calls `takeSwipe(card)` first, as `settleOnScreen()` and `leave()` of the list do, and starts its motion from the two keyframes that this returns.
- **Why:** A message ends or moves at any moment, also while a finger has its card. The inline `transform` and `opacity` of the swipe then stay, and the card is half way for good.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-model.test.js` (`a card that no finger has is in its place`, in random sequences); a new motion that starts elsewhere is not found.

## A notification has two homes

- **Rule:** Style what is inside a notification twice: for the banner in the theme sheet, keyed on `#toast-container`, and for the entry in `sillybunny-notification-centre.css`, keyed on `#sb-notification-list`. Find a card by its element, never by its container.
- **Why:** The same live card moves from the container into the list, and every rule and selector that names the container stops matching.
- **Guard:** partial: `tests/unit/dialogs/toast-sheet-css.test.js` (`no surface styles a toast…` names the two owners); no test compares their rules.

## What the server puts into the list

- **Rule:** Raise a server event with `raiseNotification()` (`src/sillybunny-notifications.js`): a kind and the values that its text needs. Add the kind to `KINDS` there and its words to `WORDS` in `public/scripts/sillybunny-server-notifications.js`. Send no text, path, address or error message, and raise nothing that a request without an account can cause.
- **Why:** The page would show what an attacker or a file system wrote, and a stranger could push out the user's own entries.
- **Guard:** partial: `tests/unit/server/sillybunny-notifications.test.js` (limits, allowed values, owners); no test judges who can cause a new event.

## Layout reads for each message

- **Rule:** Code that runs for every message, a global `onHidden` too, reads no layout or style after it has changed the page, and appends no element that is there already, such as a live region. The open list takes the cards of a burst together (`placeArrivals()`).
- **Why:** A card that comes into the list makes every entry's style stale, so each read restyles all of them, and a burst freezes the page.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-queue.test.js` (`are said in the same place`); no test measures the time.

## A pointer that has not moved

- **Rule:** Decide from the place of the pointer, not from `mouseenter`, whether the user came to a banner (`createBannerTimer()`).
- **Why:** A card that slides under or away from a resting pointer also sends `mouseenter`, and WebKit sends it before `pointermove`. A banner that takes it for a hover stays for good.
- **Guard:** `tests/unit/dialogs/sillybunny-notification-queue.test.js` (`after a hover`)

## Relative colours behind a matching `@supports`

- **Rule:** Put each relative colour (`oklab(from …)`, `hsl(from …)`) in an `@supports` whose condition uses the same colour function and the same maths functions (`calc()`, `min()`). Give a custom property that holds one a declaration outside any guard.
- **Why:** An engine can accept the colour function and still reject maths on its channels, as Safari 16.4 may. A custom property it cannot read turns the background that uses it transparent.
- **Guard:** partial: `tests/unit/dialogs/toast-theme-contrast.test.js` (`every relative colour of the two forms sits behind a guard…`) scans toast rules only, and no real Safari 16.4 has run it.

## A self-closing notice clears itself with force

- **Rule:** A notice that closes itself from its own link calls `toastr.clear(toast, { force: true })`, as `showLostReplyNotice()` does.
- **Why:** `toastr.clear()` leaves a toast that holds the focused element, and a clicked link has the focus.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-reply-events-page.test.js`, `tests/unit/connections/sillybunny-connection-notices.test.js`. A new notice has no test.

## A toast message is a string

- **Rule:** Pass `toastr.error()` and its siblings a string, as `getFileAttachment()` does with `String(error?.message ?? error)`, never an `Error`. A function that returns fetched text can return `undefined` after its toast, so each caller checks `typeof text === 'string'`, not truthiness.
- **Why:** A non-string message makes toastr throw out of the caller. `new File([undefined])` holds the text "undefined".
- **Guard:** `tests/unit/data/attachment-fetch-resilience.test.js` (a new fetch caller has no test)

## A helper that shows its own error

- **Rule:** Check what a helper returns when it catches its error and shows it (`translate()`, `uploadFileAttachmentToServer()`, `handleFileUpload()` of Expressions, `deleteAsset()`). Count only the results that succeeded, and raise a success message from that count.
- **Why:** The helper does not throw, so the caller's `catch` never runs. The caller reports success, or writes "undefined" into the user's text.
- **Guard:** partial: `tests/unit/extensions/translate-results.test.js`, `tests/unit/extensions/expressions-upload-results.test.js` and `tests/unit/data/data-bank-scrape-results.test.js` cover these callers; a new caller has no test.

## Per-toast onHidden replaces the global hook

- **Rule:** A toastr toast that passes its own `onHidden` calls `fixToastrForDialogs()` from that function. Code that must not import `popup.js` calls `toastr.options.onHidden?.()`, the global hook, instead (`showDraftRecoveryToast()` in `public/scripts/sillybunny-editor/chrome.js`).
- **Why:** The per-toast option replaces the global hook that keeps the toast container alive inside open dialogs. `toastr.clear()` does not run `onHidden` for a message with a `timeOut` of 0.
- **Guard:** partial: `tests/e2e/dialogs/toast-forms.e2e.js` (the draft recovery toast, closed inside a dialog), `tests/unit/editors/sillybunny-prompt-editor.test.js` and `tests/unit/connections/sillybunny-connection-notices.test.js` cover one toast each. `public/scripts/extensions/connection-manager/profile-kept-notices.js` makes the call and no test asserts it.

## A new composer is a bar for the toasts

- **Rule:** Add the id of a composer that a new style or page draws at the foot of the window to `COMPOSER_IDS` in `public/scripts/sillybunny-toast-placement.js`. Do not import the mode's own constants there.
- **Why:** A bottom toast sits above the composers on that list only, and covers any other one.
- **Guard:** partial: `tests/e2e/conversation/toast-conversation-composer.e2e.js` (the Conversation composer at the six positions, both widths). A new composer has no test.

## An action that is pressed late

- **Rule:** A message names what it is about when it is raised: a chat with its owner, a message with its text, a preset. That is its key and the reason why it ends. At the press, compare again, and ask before you leave an editor.
- **Why:** The message stays for hours. A name, an id or a file name alone also fits another chat, or an edited message.
- **Guard:** partial: `tests/unit/chat/lost-reply-notice.test.js`, `tests/unit/conversation/sillybunny-conversation-notices.test.js`. A new action has no test.

## What a message promises

- **Rule:** A message that says what the app will keep or do ("until the chat saves", Restore, Regenerate) holds against every later action of the user: leaving the chat, typing, another save. Each of these asks first, keeps what was promised apart, or ends the message.
- **Why:** The user relies on the words, and what they name is gone: the unsaved chat with its page, the offered draft under a newer backup.
- **Guard:** partial: `tests/unit/chat/unsaved-chat-notice.test.js` (`leaving a chat that only this page holds`), `tests/unit/editors/character-editor-draft-persistence.test.js` (`an offer of a stored draft`). A new message has no test.

## What a load of the page leaves of a message

- **Rule:** A call with a button or a click says what a load of the page leaves of it: a name in `ACTIONS` (`sillybunny-notification-kept.js`) with plain values, or `kept: false`. The function behind the name checks its target, and holds while its data has not loaded.
- **Why:** The words come back alone: "Click here to undo" then offers nothing, and "keep this page open" is wrong.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-kept.test.js` (`the callers`) reads calls with `onclick` or `button`; no test judges a button in the markup of a message, or its words.

## A retry that presses a button of the app

- **Rule:** An action that asks for a reply again calls `Generate()` or `resumeGroupRound()` with its own options, such as `suppressUserMessage`, never `.trigger('click')`. Its test runs a real generation and reads the chat file and the message box afterwards.
- **Why:** Regenerate removes the last reply or a whole group round, and Continue sends or runs what is in the message box.
- **Guard:** partial: `tests/e2e/chat/lost-reply-regenerate.e2e.js`. A new retry has no test.

## An error shown as it was thrown

- **Rule:** Report a failed action with `reportFailure(title, error)` from `sillybunny-request-errors.js`, and name the action in the title. Throw words that the user may read as a `StatedError`, or through `createAnswerError()` or `createFailedResponseError()`.
- **Why:** "Failed to fetch" does not say what failed, and the words of a plain `Error` go to the console only, so a reason that SillyBunny knows is lost.
- **Guard:** partial: `tests/unit/ci/raw-error-messages.test.js` (SillyBunny's own files); no test sees a known reason that is thrown as a plain `Error`.

## A step that fails after a save

- **Rule:** Run what follows a save, such as reading or drawing a list again, in `runAfterSave(title, step)`. Then leave the page in a state that the next save cannot use to write over the saved data.
- **Why:** In one `try`, a failed redraw reads as a failed save, the user repeats the action, and a stale list or file time lets the repeat replace what was saved.
- **Guard:** partial: `tests/unit/editors/world-info-save.test.js`, `tests/unit/server/sillybunny-server-tools-branch-switch.test.js` (a new lorebook and the thumbnail settings)
