# Toasts and in-app notifications

**Read this when you change:** `public/scripts/sillybunny-toast-form.js`, `public/scripts/sillybunny-toast-motion.js`, `public/scripts/sillybunny-toast-notification.js`, `public/scripts/sillybunny-toast-placement.js`, `public/css/sillybunny-theme.css` (toast rules), `public/scripts/sillybunny-connection-notices.js`, `public/scripts/chats.js`, `public/scripts/sillybunny-conversation/reply-events.js`, `tests/unit/dialogs/toast-sheet-css.test.js`, `tests/unit/dialogs/toast-theme-contrast.test.js`.

## Toast rules keyed on the form marker

- **Rule:** Key every toast rule on `#sb-toast-overlay > .sb-form-toast` or `#toast-container > .sb-form-notification`, never on `.toast`. Style a toast, or a button inside one, in no surface sheet.
- **Why:** A call can replace `toastClass` (`/echo cssClass=foo`), and the toast then loses its style and shows toastr's PNG icon.
- **Guard:** `tests/unit/dialogs/toast-sheet-css.test.js` (`are keyed on the marker of the form…` scans `sillybunny-theme.css`; `no surface styles a toast or a button inside one` scans every other app and bundled extension sheet).

## Properties that the toast measure reads

- **Rule:** No toast rule puts `!important` on `width`, `min-width`, `max-width`, `position` or `white-space`. `classifyToast()` measures the one-line width in a hidden `.sb-toast-measure` clone under the toast's own CSS.
- **Why:** The clone's rule stops winning, and one message takes a different form in different windows.
- **Guard:** partial: `tests/unit/dialogs/toast-sheet-css.test.js` (`no toast rule is important on what the measuring rule sets…`) scans `sillybunny-theme.css`; no other app sheet may style a toast.

## The timeOut of 0 in a call

- **Rule:** `timeOut: 0` makes an error or a warning critical: it stays until the user dismisses it. It makes an info or success message progress: the caller ends it with `toastr.clear()`, and the notification centre never keeps it. Leave it out of every other call.
- **Why:** A critical banner holds back the ones behind it, and a result with `timeOut: 0` stays for good.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-queue.test.js` (`the timing rule`); no test judges whether a call should be critical.

## onHidden ends the banner, not the message

- **Rule:** In `onHidden`, keep what a button of the message or a later `toastr.clear(toast)` needs. It runs once, when the banner is over or when a message without a banner enters the list. For a critical message it waits until the user dismisses it.
- **Why:** The card is still in the notification centre, where its buttons work and its caller can withdraw it.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-notification-queue.test.js` (`onHidden`); no test covers what a caller drops.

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

## Per-toast onHidden replaces the global hook

- **Rule:** A toastr toast that passes its own `onHidden` calls `fixToastrForDialogs()` from that function. Code that must not import `popup.js` calls `toastr.options.onHidden?.()`, the global hook, instead (`showDraftRecoveryToast()` in `public/scripts/sillybunny-editor/chrome.js`).
- **Why:** The per-toast option replaces the global hook that keeps the toast container alive inside open dialogs. `toastr.clear()` never runs `onHidden`; only a timeout, a tap or the close button does.
- **Guard:** partial: `tests/e2e/dialogs/toast-forms.e2e.js` (the draft recovery toast, closed inside a dialog), `tests/unit/editors/sillybunny-prompt-editor.test.js` and `tests/unit/connections/sillybunny-connection-notices.test.js` cover one toast each. `public/scripts/extensions/connection-manager/profile-kept-notices.js` makes the call and no test asserts it.

## A new composer is a bar for the toasts

- **Rule:** Add the id of a composer that a new style or page draws at the foot of the window to `COMPOSER_IDS` in `public/scripts/sillybunny-toast-placement.js`. Do not import the mode's own constants there.
- **Why:** A bottom toast sits above the composers on that list only, and covers any other one.
- **Guard:** partial: `tests/e2e/conversation/toast-conversation-composer.e2e.js` (the Conversation composer at the six positions, both widths). A new composer has no test.
