# Dialogs Reference

SillyBunny shows overlays through one frame with three tiers: Alert, Dialog and Window. This page is
the code reference for contributors and agents who build or change those surfaces, and menus,
popovers, sheets and side panels. What a surface looks like, when to use it and how it behaves for
the user is in [DESIGN.md](DESIGN.md#dialogs); this page gives only the API.

Code lives under `public/scripts/`:

- `sillybunny-editor/dialog.js`: `openDialog`, `openAlert`.
- `sillybunny-editor/popup-frame.js`: `framePopup`, the hook that `popup.js` calls.
- `sillybunny-editor/`: `overlay-host.js`, `page-chain.js`, `breakpoints.js`, `rows.js`,
  `toggle-row.js`, `select-row.js`, `selection-mode.js`, `sheet-gestures.js`, `list-shell.js`,
  `side-panel.js`, `dialog-aside.js` and `adapters/`.
- `sillybunny-action-menu.js`: `openActionMenu`, `openPopover`.
- `sillybunny-manage/`: `collection-list.js`, `run-action.js`, `manage-window.js` and `adapters/`.

Dialog CSS is in `public/css/sillybunny-theme.css`. Each exported function has a JSDoc block with
its full option list; this page names the options a caller usually needs.

## Choosing a Tier

The purpose and size of each tier are in [Dialogs](DESIGN.md#dialogs). In code:

- **Alert:** `openAlert`.
- **Dialog:** `openDialog`.
- **Window:** `openDialog({ tier: 'window' })`.

A `Popup` takes `tier: 'alert'`, `'dialog'` or `'window'`. Without it, `resolvePopupTier` decides in
this order:

1. CROP, `transparent` and image-zoom content keep their own frame above the overlay breakpoint. Under
   it they are bottom sheets in the tier `resolveOwnFrameSheetTier` gives: a crop is a Dialog with
   Cancel and Crop in the header, and a transparent popup or an enlarged picture is a Window with Close.
2. `large` gives Window. `wide`, `wider` and DISPLAY give Dialog.
3. Otherwise Alert, or Dialog after promotion.

An Alert is promoted to a Dialog (`shouldPromoteAlert`) when:

- its content and its `customInputs` hold more than one checkbox together;
- `.popup-content` holds a `select`, a `textarea`, a `button`, a `.menu_button`, a `[role="button"]`,
  or an `input` that is not a checkbox, hidden, button or submit input;
- it is an INPUT with more than three rows;
- or the content is taller than half the viewport.

The main input, and `customInputs` that are not checkboxes, do not count. A Dialog never becomes a
Window by itself. An explicit `tier` skips promotion, with one exception: DISPLAY has no responses,
so `tier: 'alert'` becomes a Dialog to show Close.

## openDialog and openAlert

Examples import from a file in `public/scripts/`. `openDialog(options)` returns a handle.

| Option | Default | Notes |
|---|---|---|
| `tier` | `'dialog'` | `'window'` selects Window. Any other value gives a Dialog. |
| `title`, `subtitle` | none, `''` | Header title (required) and a dimmed line under it. |
| `content` | `null` | An element, a fragment, or `(body) => void` that fills the scrolling body. |
| `size` | `'fill'` | Window only. `'content'` follows the content; the height only grows while open. |
| `className` | `''` | Added to the surface, or to the page when pushed. |
| `responses` | `null` | `null` is immediate apply, with Close at the header end. |
| `swipeToDismiss` | `true` | `false` removes the sheet's grab handle, so a drag neither closes the frame nor goes back a page. Read only by the call that opens the frame; a pushed page ignores it. |
| `sheetQuery` | `OVERLAY_SHEET_QUERY` | The media query under which the frame is a bottom sheet. A picker opened as a dialog passes `MENU_SHEET_QUERY`, so it is a sheet wherever menus and pickers are. |

`responses` is an object; any non-null value shows Cancel, even `{}`:

- `cancel: { label }` at the header start. The label defaults to "Cancel"; the id is `'cancel'`.
- `affirmative: { id, label, appearance, enabled }` at the header end. Defaults: id `'affirmative'`,
  appearance `'suggested'`, enabled `true`. Use `'destructive'` for destructive actions.
- `extra: [{ id, label, appearance, enabled }]` in a bottom bar, aligned to the end.

`canClose(reason)` returns a boolean or a promise; `false` keeps the frame open. Reasons: `'close'`,
`'cancel'`, `'back'`, `'affirmative'` (any affirmative id), an extra response id, `'escape'`,
`'scrim'`, `'swipe'` and `'programmatic'`. While an async check is pending, other close attempts are
ignored. For a frame that must never end on a swipe, set `swipeToDismiss: false`. Refusing `'swipe'`
in `canClose` also keeps the frame open, but the drag springs back and the handle still invites it.
A frame that must stay open until the user acts refuses `'close'` as well as `'escape'` and `'scrim'`,
because the Close of every page pushed into it, and a chain Close from a level above, ask its root
(see [Stacking and Pages](#stacking-and-pages)). Hide the Close of each page that it pushes (`closeButton` of the page
handle), because a Close that the root refuses does nothing.

`initialFocus` is `() => HTMLElement`. Without it, focus goes to the search field or toggle, the
first focusable body control, Cancel, Close, and finally the first focusable header control.

`search` takes:

- `onChange(query)`, `placeholder`, `label` (default "Search") and `debounce` (`0`).
- `collapsed`: hide the field until the toggle is used. `toggleLabel` (default "Search") is the
  accessible name and tooltip of that toggle. When another control in the same frame is also named
  "Search", give the toggle and `label` a more specific name that says what is searched.
- `input`: adopt an existing input, which is returned on close.
- `escapeClearsFirst` and `onEscape(event)` (return `true` to take the key).
- `closeEmptyOnBlur` (off by default): close an empty search when focus or a press leaves the bar.
- `ariaAutocomplete`, `ariaControls` and `enterKeyHint`: set `aria-autocomplete`, `aria-controls` and
  `enterkeyhint` on the search input, unless an adopted input already has them.

`menu(trigger)` returns `openActionMenu` sections on every click. The ⋮ button is named `menuLabel`,
or "Menu"; the menu title is `menuLabel`, or the page title.

The handle has:

- Elements: `root` (the `<dialog>`), `surface`, `page`, `header`, `headerStart`, `headerEnd`, `titles`,
  `titleNode` and `body`. `menuButton`, `closeButton`, `search` (a `createListSearch` control),
  `searchInput` and `searchToggle` are `null` when absent. `closeButton` is `null` with `responses`.
- `setTitle(text)`, `adoptTitle(node)`, `setSubtitle(text)` and `setResponseEnabled(id, enabled)`. `adoptTitle` puts a heading that the caller built, and may have named in `initialFocus`, in the place of the title and keeps its focus: moving a focused node on its own drops the focus to the page. The heading also names the dialog, takes `setTitle` and is `titleNode` from then on.
- `closed`, a promise of `{ response }`. Dismissal resolves `'cancel'` with responses and `'close'`
  without. A response button resolves its id.
- `close(response, reason = 'programmatic')` goes through `canClose` and returns a boolean or a
  promise. `forceClose()` skips it. `push(spec)` opens a page. `isOpen` tells whether it is still open.

```js
import { t } from './i18n.js';
import { openDialog } from './sillybunny-editor/dialog.js';
import { createEntryRow, createPrefGroup } from './sillybunny-editor/rows.js';

const name = createEntryRow({ label: t`Name`, field: 'profile-name' });
const dialog = openDialog({
    title: t`Create Profile`,
    content: createPrefGroup({ field: 'profile', rows: [name] }).section,
    responses: { affirmative: { id: 'create', label: t`Create` } },
});
const { response } = await dialog.closed;
if (response === 'create') saveProfile(name.getValue());
```

`dialog.js` also exports `createIconButton(label, glyph, className)` for a header button, and
`getTopmostDialog()`.

`openAlert(options)` resolves with the id of the activated response. `heading` and `responses`
(`[{ id, label, appearance, enabled }]`, in display order: Cancel first, the affirmative response
last) are required. `appearance` is `'suggested'` or `'destructive'`. Optional: `body`, `bodyNode`
(used instead of `body`), `extra` (a node below the body, for example one switch row),
`defaultResponse` (`null`), `closeResponse` (`'cancel'`) and `preferWide` (`false`). Escape, a scrim
click (floating only), a swipe or a native close resolve `closeResponse`. An Alert has no `canClose`
and no input option; a one-field prompt is a `Popup` of type INPUT.

Return activates `defaultResponse` only when focus is not on a button, textarea, select or link. For
a destructive Alert, leave `defaultResponse` as `null` and give Cancel the id in `closeResponse`:
focus then starts on Cancel and Return confirms nothing.

```js
const response = await openAlert({
    heading: t`Delete Tag?`,
    responses: [
        { id: 'cancel', label: t`Cancel` },
        { id: 'delete', label: t`Delete`, appearance: 'destructive' },
    ],
});
if (response === 'delete') deleteTag();
```

## Popup in the Frame

`Popup` takes four extra options: `tier` (default `null`), `title` (default `null`), `size` (`'fill'`
or `'content'`, Window only) and `onOpening` (default `null`). The constructor calls `framePopup`.

`onOpening(popup)` runs in the same task as `showModal()`: after the frame is built, if the popup has
one, and before the first paint. An error it throws is logged, and the dialog opens anyway. `onOpen`
runs after the opening animation. Reshape content, move controls and set classes in `onOpening`; keep
reads of bounding rects and scrolling in `onOpen`, because the opening animation scales or slides the
dialog.

A given `title` becomes the heading and does not remove a heading that the content has, so adapters
remove it. Without `title`, a Dialog or Window moves the leading `h2`, `h3` or `.popup-header` of the
content into its header (the element itself, so `data-i18n` stays). An Alert keeps it in place.

For third-party extensions the guarantee is functional, not visual
(`tests/unit/dialogs/popup-contract.test.js`):

- **Guaranteed:** the constructor signature, `POPUP_TYPE`, `POPUP_RESULT`, return values,
  `inputResults` keyed by id, `onOpen`, `onClosing` and `onClose` timing, the public element
  properties, and the classes `.popup`, `.popup-body`, `.popup-content`, `.popup-controls`,
  `.popup-input`, `.popup-inputs` and the OK, Cancel and Close classes. OK stays before Cancel in DOM
  order, `dlg` stays the native modal, and caller content stays directly inside `.popup-content`.
- **Not guaranteed:** where controls sit. Dialog and Window move `.popup-controls` into the header, so
  `.popup-body > .popup-controls` no longer matches; Alert moves it after the body. In a Dialog or
  Window the leading heading leaves `.popup-content`. The default CONFIRM negative button is
  relabelled "Cancel" unless the caller passes `cancelButton`. `customInputs` checkboxes become switch
  rows around the same input and id; other `customInputs` types keep their markup.
- **Tab order:** the frame draws Cancel first with CSS `order`, so Tab in a framed Popup reaches OK
  before Cancel. `openAlert` and `openDialog` build their responses in drawn order, so Tab follows the
  layout there.

## Moving a Popup Caller to the Frame

An adapter takes the upstream markup and returns `Popup` options, as `utilityFormOptions` and
`accountFormOptions` do. Callers spread the result: `new Popup(html, type, '', { okButton, ...options })`.

1. Keep the upstream template as the markup source. Put the adapter in `sillybunny-editor/adapters/`
   and return an explicit `tier`, and a `title` when the content has no leading heading.
2. Adopt controls, never clone them. Pass `input`, `select` or `inputs` to the factory so `id`, `name`,
   `value`, `data-*` and listeners survive. `field` is only a `data-sb-editor-field` marker. Move
   caption nodes into `.ds-row-label` with `moveCaption(target, source, options)` from `rows.js`. It
   copies `data-i18n` and removes the emptied source. `copyId`, `keepSource` and `stripColon`
   cover the adapters that need more. `adoptEditorFields` and `adoptExpanderRow` adopt whole groups.
3. Reshape Popup-built controls in `onOpening(popup)`: move `popup.mainInput` into a row, then empty
   and hide `popup.inputControls`. Popup still reads `inputResults` by id.
4. In `onClose`, call `releaseRowIds(popup.content)` and `row.destroy()`. Destroying a select row
   puts the adopted select, and its select2 container, back where it was, so code that reads the
   select after the dialog resolves finds it.
5. For a destructive confirmation, spread `confirmVerb(label, { destructive: true })` from
   `sillybunny-delete-confirm.js`. It sets `defaultResult: POPUP_RESULT.NEGATIVE` and adds
   `is-destructive` to `popup.okButton` in `onOpening`, so the button is red from the first frame.
   Its `negative` option names the negative response, which stops the frame from renaming it "Cancel".
6. An edit to an upstream-origin call site needs a `SillyBunny:` marker and an entry in
   [UPSTREAM-TOUCH-LEDGER.md](UPSTREAM-TOUCH-LEDGER.md).

```js
export function renameOptions() {
    return {
        tier: 'dialog',
        title: t`Rename`,
        onOpening(popup) {
            const row = createEntryRow({ label: t`Name`, field: 'rename', input: popup.mainInput });
            popup.content.append(createPrefGroup({ field: 'rename-fields', rows: [row] }).section);
            popup.inputControls.style.display = 'none';
        },
        onClose(popup) { releaseRowIds(popup.content); },
    };
}
```

Which control suits which choice is in [Selection Controls](DESIGN.md#selection-controls) and
[Boxed Lists and Rows](DESIGN.md#boxed-lists-and-rows). The factories:

| Control | Factory |
|---|---|
| Switch | `createSwitchRow` |
| Check | `createCheckRow` |
| Toggle group | `createToggleRow` (`choices`, `fill`, `inputs`), in `toggle-row.js` |
| Drop-down | `createComboRow`, or `createSelectRow` over an adopted select (`select-row.js`) |
| Text, number | `createEntryRow` (`floating`, `secret`), `createSpinRow` (`normalize: false` keeps upstream validation), `createTextAreaField` |
| Read-only value | `createPropertyRow` |
| Section, action | `createExpanderRow`, `createButtonRow` (`danger`), `createRow({ activatable: true })` |
| Group of rows | `createPrefGroup({ title, subtitle, rows, headingLevel })`, then use `.section` |

Every factory returns `{ row, setDisabled, setVisible, destroy }`, plus `control` when there is one.
Rows that hold an editable value add `getValue()` and `setValue(value, { silent = true })`; a
property row has `setValue(value)` only.

A group title is an `h3` by default, which suits a group under a page's `h2`. When the heading above
the group has another level, pass `headingLevel` (a whole number from 1 to 6) so the outline steps
down one level at a time, for example `4` under an `h3`. Any other value throws a `RangeError`.

## Stacking and Pages

The rules a user sees are in [Dialogs](DESIGN.md#dialogs) (Pages and stacking). In code:

- One Alert may open above any surface. It is its own host, never a page.
- `openDialog` called while an `openDialog` frame is on top pushes a page into that frame and returns
  a page handle. `tier` and `size` are ignored and the page takes the parent's geometry.
  `handle.push(spec)` does the same.
- A page handle has `closed`, `close`, `pop` (the same as `close`), `forceClose`, `push` and
  `isOpen`. Its default response is `'cancel'` with responses and `'back'` without.
- Page headers: with explicit responses, Cancel acts as Back and the affirmative stays at the end,
  with no Close. Without responses, Back is at the start and Close at the end.
- A `Popup` Dialog or Window opened over a frame stays its own native `<dialog>`. `framePopup` places
  it over the parent surface (`sb-dialog--page`) and makes the parent inert. Without responses it
  shows Back and Close; with OK and Cancel it shows neither, and Cancel goes back. An `openDialog`
  called while a framed Popup Dialog or Window is on top presents as a page over that Popup in the
  same way, never as a second visible frame.
- A chain level is a native `<dialog>`: a framed Popup or an `openDialog` frame
  (`sillybunny-editor/page-chain.js`). Pages pushed inside one frame share its level.
- Close walks the chain from the top level down to the chain root, one level at a time. Each level
  closes through its own path: a Popup completes with its cancel result, so `onClosing` can veto; an
  `openDialog` frame runs its root `canClose('close')`, not the `canClose` of a page pushed inside it,
  and closes with all its pages. The walk stops at the first level that refuses.
- When code removes a level that others cover, the levels above it close as Back would, from the top.
  A level that refuses stays open on its own, keeps its last position and dims itself.
- Escape closes an open search first. Then it pops the top page through that page's
  `canClose('escape')`. Only the last page asks the root `canClose('escape')`. Scrim clicks and swipes
  take the same path. Menus, pickers and popovers handle Escape before the frame does.
- Responses: Back, Escape and code resolve an `openDialog` page with `'back'` (`'cancel'` with
  responses). A chain Close resolves every page of a frame with that frame's close response: `'close'`,
  or `'cancel'` when the frame's root has responses. A Popup page resolves with its cancel result
  either way.
- Each page has `isolation: isolate`, so a `z-index` inside one page cannot paint over another while
  pages slide. Do not depend on z-index across pages.
- A modal `<dialog>` makes everything outside it inert. Mount floating layers that open from a dialog
  with `hostOverlayLayer(layer)`; `releaseOverlayLayers` moves them back on close. A surface that opens
  from inside a menu, such as a picker, calls `linkChildLayer(surface, owner, onParentClosed)`, so a
  press on it does not close the menu under it.

## The Settings Page

`#sb-settings-page` (markup in `public/index.html`, opened and closed by `sillybunny-tabs.js`) is a page of the
application. It is not an Alert, a Dialog or a Window, and it does not use the frame. What it looks like is in
[Shell](DESIGN.md#shell).

- **Role:** a `<div>` with `role="region"`, named by `aria-labelledby="sb-settings-sidebar-title"`, so a screen
  reader announces the title of the section ("Backend", "Customize" or "Characters"). It has no `role="dialog"` and no
  `aria-modal`. A dialog check, such as `closest('[role="dialog"]')`, does not match it, and a modal check on
  `[aria-modal="true"]` does not find it.
- **Not in the dialog layer:** it is not a `<dialog>`, so `getTopmostDialog()`, the page chain and `framePopup` do not
  list it, and `fixToastrForDialogs()` does not move the toasts into it. A Dialog, Window or Alert opened from the page
  is an ordinary frame above it, with `bounds` set to the page.
- **Above the shell:** it covers the whole window, and while it is open the chat is inert. Code that must rank it above
  the shell, as `side-panel.js` does for F9 and Escape (`findShownModalSurface()`), names `#sb-settings-page`.
- **Escape:** the page closes on Escape from inside it, and from the top-bar button that opened it. A dialog or popup
  above it takes Escape first, and so do a composing or already handled key.
- **Focus:** when the page opens, focus goes to Close, or on a phone that shows the sidebar to the selected tab. When
  it closes, focus goes back to the top-bar button that opened it, provided focus was in the page.

## The Notification Centre

The list under the top bar's title is a surface of its own. What it looks like is in
[Notification Centre](FEATURE-DESIGN-RULES.md#notification-centre).

- **Two halves:** `notificationStore` (`sillybunny-toast-notification.js`, its instance in `sillybunny-toast-motion.js`)
  loads at start: it keeps the live cards in a hidden element of the page and tells the title what to show.
  `sillybunny-notification-centre.js` and its stylesheet load on the first open and draw the panel around those cards.
  `toggleNotificationCentre()` in `sillybunny-tabs.js` opens and closes it.
- **Parts:** `createNotificationCentre()` has the panel, the entries, the keyboard and the motion. `createNotificationSide()`
  (`sillybunny-notification-side.js`) has the open chat's card and the rows of running work, and does not know where they stand:
  `arrange()` in the centre puts the parts into two columns or one, and the stylesheet does the rest.
- **A row is drawn from its card:** the live card of running work stays in a hidden element, and a press on a control of the row presses
  the control of the card. A caller changes its card as before, and the row follows. The row shows the title, the first line of the text,
  the progress and the buttons; anything else in such a card is not shown.
- **Swipes:** `sillybunny-notification-swipe.js` follows a finger or a pen on a card, as a banner and as an entry. It loads with the first
  card, and listens on the document, so a card needs nothing for it. `createSwipe()` decides from points and times. Sideways the swipe
  presses the card's own Dismiss, so its caller hears what it always hears. While a finger has a card, `drawSwipe()` holds it in an
  inline `transform` and `opacity`; `takeSwipe()` takes both away and gives the motion with which the card leaves from there.
  `sheet-gestures.js` stays a gesture of its own: a sheet has one direction and a scrim, and takes the pointer at the press. A card
  cannot do that, because it scrolls, is pressed and has text to select.
- **The first open:** the press asks for every file of the list at once (`loadNotificationParts()` in `sillybunny-tabs.js`), also for the module
  of the running work, so that the list does not open without the row of work that has begun. The task of the press reads no size,
  because the first read lays out the whole panel there. A `ResizeObserver` and the second frame read what they need.
- **What a message is about:** a `toastr` call takes the option `about`, which toastr ignores. It is a string that names the one
  thing the message is about, such as `chat:Maren.png/2026-12-29`. The newest message about a thing takes the place of the
  older one, whatever its type, words and buttons are, and two messages with the same words about two things stay two. Without
  `about`, type, title and text decide. A message that offers an action is never a repeat, and neither is a call with a function
  of its own (`onclick`, `onShown`, `onHidden`, `onCloseClick`), because its caller waits for this message. It works the same for
  a toast.
- **Who or what it is from:** the option `from` names it by an id of the app: `{ avatar }`, `{ group }`, `{ persona }`,
  `{ conversation }`, `{ page }` (one of `SHELL_TARGETS`) or `{ extension }`, the folder of a bundled one. The card gets its picture from it
  (`sillybunny-notification-picture.js`). A message of an extension needs no `from`: `readCaller()` reads the folder from the
  call's stack. `raiseNotice()` takes the owner of its `chat`. Leave it out when a message is about neither a person nor a feature.
- **Running work:** an info call with `timeOut: 0`. Its card is in `notificationStore.workshop`, a hidden element of the centre, once its
  banner is over. End it on every path, in a `finally`, with `toastr.clear($toast)`: nothing else does, and its
  card has no Dismiss.
  - Write how far the work is on the card, as a number from 0 to 1: `$toast.attr('data-sb-progress', done / all)`. Without it the
    centre reads a text such as "13/40" or "33%".
  - Work without a toast, such as a reply that is being written, calls `syncWork(key, work)` (`sillybunny-running-work.js`) with
    what runs now, or with null, as often as that may have changed. `showRunningWork(key, work)` and `withRunningWork(key, work, task)`
    (`sillybunny-request-errors.js`) load that module with the first work, and an answer that comes late brings no row back.
  - An extension that runs behind `loader` of `getContext()` changes its card with `update({ message, progress })` of the handle.
  - The title says what runs and the text what else there is, because a row of running work can show the title alone.
  - `stays: true` marks a message that is no work, because it asks something or covers the page. It stays on screen. One with an
    input, a select, a text area or an editable element stays too, without the option, because a row has no place for a field.
  - `canDismiss: true` gives the card a Dismiss, and its row one beside the buttons of the message. It is for a call whose end
    depends on a user's script. A third-party extension's card has it without the option.
- **After a load of the page:** `sillybunny-notification-storage.js` keeps the entries in `localStorage`, one key for each:
  `sb-notification:<start of the server>:<account>:<id>`. The store writes an entry a moment after it changes, and reads all of
  them at the start, where they are records without a card. `drawKeptCard()` (`sillybunny-notification-kept.js`) makes the cards
  when the list opens for the first time. The page takes the start of the server from `/version` and from the ping
  (`followServerRun()` in `csrf-token-refresh.js`); the entries of another start go unread.
  - The words come back as text, without markup, buttons and fields. The option `kept` of a call says what else there is.
  - `kept: false` is for a message that means nothing after a load ("keep this page open"), or that comes back by itself.
  - `kept: { action: { name, values, label } }` names what a press does, in the table `ACTIONS`, with plain values that the table
    checks. `label` is the text of its button; without it the whole entry is pressed. Let the message before the load and the table run the same function.
    A message without a name for its action keeps its words only.
  - `kept: { text }` replaces a text that offers what ends with the page, such as "Click here to undo".
  - `raiseNotice()` takes `action: { name, values }` beside its button or click, and `kept: false`. A notice from before the load
    is withdrawn by its key and settled by `holds` of its action, as any other. `isNews: false` leaves one that is there with the
    same words as it is.
  - While a temporary chat is open, only a message whose `from` names a conversation or a page is stored.
  - A page that goes breaks its running requests between `beforeunload` and `pagehide`, in every engine, and their messages come
    in that moment. The storage stays as it was at `beforeunload`, and goes on when the page is still there after 10 seconds.
    Safari on iOS has no `beforeunload`; there the messages of the last second are left out.
- **Not a menu:** it does not use `openPopover()`, because that turns into a bottom sheet in the mobile layout and this
  list stays a panel under the top bar at every width. It is not modal: it has `role="dialog"` without `aria-modal`, and
  the page behind it stays usable.
- **One at a time:** opening it closes an open menu, picker or popover, the composer's menus too
  (`closeShownMenus()`), and opening one of those closes it.
- **The first open loads it:** Escape, a press elsewhere and a modal dialog give up on an open that is still loading
  (`holdUntilGivenUp()`, which the quick switcher uses too).
- **Not in the dialog layer:** it is not a `<dialog>`, so `getTopmostDialog()` and the page chain do not list it. A modal
  dialog makes the title inert, so the list cannot open under one.
- **Escape and Back:** both close it before anything behind it.
- **Swipe:** `bindSheetGestures()` with `edge: 'top'` closes it with a swipe up.

## Selection Mode, Menus and Popovers

Rules: [Selection Mode](DESIGN.md#selection-mode) and [Menus and Popovers](DESIGN.md#menus-and-popovers).

- `createSelectionMode({ root, list, actionBar, actions, ... })` needs `root`, `list` and
  `actionBar`, and a standalone `header` unless `headerSlots` is given.
  - `headerSlots` (`header`, `headerStart`, `headerEnd`, `titleNode`, and optionally `search` and
    `closeButton`) puts Cancel, Select All and the count in a dialog header. It is read on every
    entry, so the caller may point it at another page between selections.
  - `search` in those slots is the handle of the frame's search (`createListSearch()`). The mode calls
    `suspend()`, which hides the field and leaves its query in force, and `resume()` when it ends, which
    shows the field with that query again. Until then Select All, a range, Ctrl+A and `select()` take only
    what the search shows, and `open()` shows nothing. A list that draws itself again meanwhile calls
    `decorate({ prune: true })`.
  - `actions` are `{ id, label, icon, danger, onActivate(keys) }`. `iconOnlyAtNarrow: true` hides
    their labels under the overlay breakpoint.
  - Every list takes the modifier selection of [Selection Mode](DESIGN.md#selection-mode), with no
    option: Ctrl+click toggles (Command+click on Apple systems, where Ctrl+click is the secondary
    click), Shift+click selects the range from the anchor, Space and Ctrl+Space toggle, Shift with a
    move key (Up, Down, Home, End, Page Up, Page Down, and Left and Right in a grid) extends it,
    Ctrl+A is Select All and Shift+Ctrl+A is Deselect All. The rows must let Shift pass in their key
    handlers: `bindListFocus` does, and a windowed list does the same in its own `keydown` guard. The
    mode reads these keys on `root`, so `root` encloses every box that has such a handler. Shift+Space
    and Shift+Return take no range. A modifier click on a link keeps its own action. Outside the mode
    so does one on a control inside a row, except on the row's `keySourceSelector` control, which
    stands for the row; inside the mode every other click on a row toggles it.
  - `entryGestures` (default `true`) lets those modifier clicks and keys start the mode from
    outside it. A list whose rows hold text that people select, such as the message list, passes
    `false` and starts the mode only from its own items; inside the mode the modifiers still work.
    `entryShiftClick: false` leaves out Shift+click alone, for a list whose items give it a meaning of
    their own: in Backgrounds it sets the background for every chat.
  - `getRangeKeys` gives the keys of every row that the list shows, in display order. A list passes it
    when the page does not hold exactly those rows: a windowed list or one with Show More has not
    mounted some, and a search can hide rows that stay in the page. Select All takes the same keys,
    unless `getAllKeys` gives it those of every filtered page.
  - `isSelectable(key)` marks an item that actions must not touch (the open chat, a built-in
    preset). It keeps its row and its place in the key order. Its check is insensitive
    (`disabled`, `aria-disabled`) and `data-sb-unselectable="true"` is set on the row. A click, a
    range, `toggle`, `select`, `selectAll`, Select All, `decorate` and the count pass over it. A
    modifier click on it outside the mode does nothing and does not open it.
    `unselectableReason(key)` returns the words for the check's `title` and `aria-description`.
    Call `decorate()` after the answer of `isSelectable` changes, which drops a selected item that
    is no longer selectable.
  - `setBusy(true, actionId?)` marks a running action and locks the mode for the user: the action bar
    is `inert`, its buttons, Cancel and Select All are disabled, Escape, Ctrl+A and Shift+Ctrl+A do
    nothing, and no click or key selects, clears or opens a row. The list has `aria-busy`, and the
    button named by `actionId` shows the spinner after its delay. `setBusy(false)` ends it and gives
    the focus back to the header or bar button that had it; `exit()` from code ends it too. `isBusy`
    is what a window that holds the list reads in its `canClose` to refuse closing.
  - The handle has `enter`, `enterRange` (a range from a row that the caller remembered), `exit`,
    `toggle`, `select`, `clear`, `selectAll`, `setBusy`, `menuItem` (the Select item of a row's menu),
    `decorate` and `destroy`, the read-only `isActive`, `isBusy`, `selectedKeys` and `count`, and the
    elements `cancelButton`, `selectAllButton` and `selectionTitle`.
- `openActionMenu({ trigger, sections, title, subtitle, bounds, forcePopover, alignment, onClose, returnFocusTo })`
  opens a popover, or a bottom sheet under `MENU_SHEET_QUERY`. A second call for the same trigger
  closes it, unless `point` is given. Sections are `{ items: [{ label, icon, danger, onSelect }] }`.
  From a dialog, pass `bounds: dialog.surface`, except in a Window that is sized by its content:
  a short list there would squeeze the menu. `point: { x, y }` opens the menu at a pointer
  position, for a context menu, and `keyboard: true` puts focus on the first row.
  `returnFocusTo` names the element that takes focus when the menu closes, where that is not the
  trigger: a menu that the Menu key opens on a transcript message returns to the message, and the
  same menu opened from the message's button returns to the button. Pass it only for a menu that a
  key opened, so that closing a menu that a tap opened does not show a ring; it is used only while
  it is connected, and the trigger is the fallback.
  `closeActionMenu({ animate, restoreFocus })` closes it from code.
- `openPopover({ trigger, content, title, bounds, initialFocus, onClose, arrowKeys, returnFocusTo })` shows an element the same
  way and returns `{ close, isOpen }`. `arrowKeys: true` lets Up, Down, Home and End move between its
  controls, for a short list of related controls; a field keeps the keys that it uses itself.
- `trackTrigger: false`, on either function, leaves `aria-expanded` (and `aria-controls` on action
  menus) of the trigger alone, for a trigger whose `aria-expanded` already says something else.
- For a new bottom sheet, use `createSheetHandle()` and
  `bindSheetSwipeClose({ sheet, backdrop, headerSelector, close })` from
  `sillybunny-editor/sheet-gestures.js`, or `bindSheetGestures` for full control.
  `presentMenuAsSheet({ node, getTrigger, close, getTitle })` presents a popover that a library
  positions as a sheet under `MENU_SHEET_QUERY`, and moves between its rows with Up, Down, Home and
  End (`getMenuKeyTarget()`); a row that is a bare element needs a Tab stop in `keyboard.js`.
- `createListEditor(config)` (`list-shell.js`) builds a [List → Split Editor](DESIGN.md#list--split-editor)
  in `config.container`, which may be a dialog body. Await `loadListEditorStyles()` before revealing
  it. `collapseAt` (default `720`) is the root width under which the panes stack; they also stack in
  the mobile layout. `isListEditorCollapsed({ viewportMobile, width, collapseAt })` is the same rule,
  for code that must agree with the editor. `transitionItemSwitch` (default `true`) cross-fades the
  detail when the open item changes, and `escapeCloses` (default `true`) closes the detail on Escape;
  an editor inside a dialog that handles both itself sets them to `false`.

## Manage Windows and the Collection List

Rules: [Manage Window](DESIGN.md#manage-window) and [Selection Mode](DESIGN.md#selection-mode). The per-collection table is in
[FEATURE-DESIGN-RULES.md](FEATURE-DESIGN-RULES.md#bulk-management).

- **Adapter:** One collection is one adapter, plain data and actions with no DOM and no host:
  - `id`, `title()`, `icon` (Font Awesome classes), `emptyTitle()`.
  - `list()` gives `{ key, label, subtitle?, current?, selectable?, badge? }[]`. `current` marks the item in use
    (`aria-current`, the selected fill). `selectable: false` keeps the item out of every action and out of Select All, and gives it no
    remove button; `badge` is the mark on its row and the reason on its insensitive check.
  - `subscribe?(onChange)` returns the unsubscribe function. The list reads the collection again when it fires.
  - `open?(item)` is what pressing a row does; a result of `false` declines, and the window stays.
  - `collectionCommands?()` gives the menu items of the header ⋮ (New, Import). The list does not read it; the host does, and a
    window with none has no header ⋮.
  - `actions` are `{ id, label, icon, danger?, remove?, confirm?(count, keys), failure(failed, total), choose?(keys, { trigger, bounds }), run(keys, choice) }`.
    `remove: true` marks the action that the remove button at the end of a row runs. `confirm(count, keys)` gives
    `{ text, confirmLabel }` for the one alert of the batch. The text holds counts, never a name: `keys` is for an adapter that
    counts something about the items (the lorebooks count those that are linked). `choose` opens a picker
    from the action's button inside `bounds` and answers the choice, or `null` to cancel. `run` answers `{ done, failed }`
    (keys); a throw fails every item. `failure(failed, total)` gives the toast for the items that failed, in the pattern
    "N of M <items> could not be <done>" ("2 of 5 lorebooks could not be deleted").
- `createCollectionList({ adapter, root, header | headerSlots, actionBar, getQuery, report, bounds, onOpened })`
  (`sillybunny-manage/collection-list.js`) builds the rows, Show More after 50, the selection mode and the remove buttons, and
  returns `{ element, selection, refresh, render, destroy, total, visibleCount, isBusy }`. It imports no dialog frame, so a window or
  a page mounts it the same way. The host calls `render()` when the search text changes, `refresh()` to read the collection again,
  and reads `isBusy` in its `canClose`.
  - A row has no ⋮. A secondary click, the Menu key, Shift+F10 and a long press select the row, because the list passes no
    `openRowMenu` to selection mode.
  - Select All and a range take every filtered key, also those behind Show More.
- `runAction({ action, keys, trigger, bounds, setBusy, afterRun })` (`sillybunny-manage/run-action.js`) is the one path of a
  bulk action and of a row's remove button: the choice, one alert with the count, `setBusy(true)`, the run, one toast for the
  items that failed, `afterRun(outcome)` while the list is still locked, then `setBusy(false)`.
- `openManageWindow(id)` (`sillybunny-manage/manage-window.js`) opens one window at a time through `openDialog({ tier: 'window' })`,
  with a collapsed search, a header ⋮ only where the adapter has `collectionCommands()`, and a `canClose` that refuses while
  the list is busy. A press on a row closes the window after `open()`. `adapters/index.js` maps an id to the loader of the module that
  exports `createAdapter(id)`; `loadManageAdapter(id)` loads it on first use.
- **Drop-down footer:** `createSelectRow` and `createProfileRow` take `manage: { id, label }`, which ends the picker's footer with
  an item of that label and the `fa-list-check` icon. The window loads on first use through `importOrReport`, after the picker has
  closed. A select marked `data-sb-manage="<id>"` and `data-sb-manage-label="<label>"` takes the same item when a generic adoption
  builds its row.
  A picker that does not come from a select row takes the item from `manageFooterItem({ id, label })`
  (`sillybunny-editor/select-row.js`); the book switcher of the World Info editor does.
- **Registered collections:** `lorebooks` (`adapters/lorebooks.js`): the list is `world_names`, a press opens the book through the
  editor's leave guard, Delete runs `deleteWorldInfo()` for each book and removes it from the extra books of the characters, and
  Export gives one JSON file, or one ZIP of those files for several.
- **Registered presets:** the eight kinds of `PresetManager` (`openai`, `textgenerationwebui`, `kobold`, `novel`, `sysprompt`,
  `instruct`, `context`, `reasoning`) share `adapters/presets.js`. The list is the options of the manager's select, and the
  built-in `gui` option is unselectable. A press writes the choice through the select with `input` and `change`, as the
  drop-down does, so the unsaved-changes guard and the autosave run. Delete calls `PresetManager.deletePreset()` for each, which
  takes a preset out of the list only after the server has deleted it, then emits `PRESET_DELETED` for each that went and calls
  `saveSettingsDebounced()` once. Export (not for Chat Completion presets) goes through `downloadJsonFiles()`
  (`sillybunny-manage/export-files.js`): one file, or one ZIP for several. The footer item comes from the `manage` option of the
  preset row (`backend-panels.js`) and of the template row (`sillybunny-backend-pages.js`).
- **Registered profiles and sets:** `connection-profiles` (`adapters/connection-profiles.js`) lists the saved profiles of the
  Connection Manager with the folder as the subtitle. A press selects the profile through `confirmProfileSwitch()` and the
  drop-down's `input` and `change`. Delete filters the profiles, clears `selectedProfile` when it was deleted, saves, emits
  `CONNECTION_PROFILE_DELETED` for each and dispatches `sb:connection-profiles-changed`, which a listener in
  `connection-manager/index.js` answers by redrawing. Move to Folder… asks for a folder in a picker (`choose`) and calls the
  exported `moveProfileToFolder()`. `quick-reply-sets` (`adapters/quick-reply-sets.js`) lists `quickReplyApi.listSets()`; a press
  picks the set in the editor's select; Delete calls `quickReplyApi.deleteSet()` and counts a set that `QuickReplySet.list` still
  holds as failed; Export serialises the set as the editor's Export does. The footer items come from `createProfileRow` in
  `sillybunny-connections-panel.js` and `adoptQuickReplySetPicker` in `sillybunny-editor/adapters/utility-dialogs.js`.
- **Registered regex presets:** `regex-presets` (`adapters/regex-presets.js`): the list is `extension_settings.regex_presets`, a
  press chooses the preset through `#regex_presets`, and Delete (the only action) splices the settings, keeps the selected preset
  unless it went (then the first is selected), saves once and sends `sb:regex-presets-changed`. The Regex extension listens for it
  (`regex/index.js`, `init()`), draws its select again and applies a preset that took the selection. The footer item comes from
  `data-sb-manage` and `data-sb-manage-label` on that select (`regex/dropdown.html`).
- **Inline Selection Mode on upstream rows:** the regex script lists have no Manage window. `armRegexSelection()`
  (`sillybunny-editor/adapters/utility-dialogs.js`) replaces the Bulk Edit button with Select and loads
  `extensions/regex/sillybunny-selection.js` the first time the extension is shown. One `createSelectionMode()` covers the three
  lists, and each action mirrors the selection into the hidden `.regex_bulk_checkbox` inputs and runs the handler of the hidden
  `#bulk_*` button, whose promise says when upstream has finished. `loadRegexScripts()` sends `sb:regex-scripts-rendered` after it
  draws the lists, which ends the mode (after an action) or prunes it (otherwise).

## Side Panels

Rules, widths and the sheet conditions: [Side Panels](DESIGN.md#side-panels). In `side-panel.js`:

- `registerSidePanel({ id, element, title, defaultSide, onOpen, onClose })`. `id` and `title` are
  non-empty strings, `defaultSide` is `'left'` or `'right'`, and `onOpen` and `onClose` are optional.
  `element` must already be attached. Registering wraps it in a panel shell, and `unregister()` puts
  it back. A second registration of one `id` throws.
- It returns `{ isOpen, open({ opener }), close({ restoreFocus, notify }), moveToOtherSide(),
  unregister() }`. `open` is async because it waits for the lazy stylesheet and the layout.
  `openSidePanel(id)`, `closeSidePanel(id, options)` and `unregisterSidePanel(id)` do the same by id.
- The side is saved under the panel `id` in `movingUIState` through
  `configureMovingUIState({ getState, setState })`. The open state is not saved.
- `computeSidePanelLayout` decides docking. The chat keeps its configured width beside docked panels
  while that width fits; when it does not, the chat narrows to the room that is left. In the phone
  layout (`LAYOUT_MOBILE_QUERY`) a panel is always a sheet. Above it, when the chat would drop under
  360px, the latest open panel becomes a sheet and the others close. A landscape phone is wider than
  768px, so it is not in the phone layout.
- Escape goes through `closeTopmostSidePanelOnEscape(event)`.
- A floating panel (a moving-UI window such as the gallery, the Quick Reply popout or the member popout) is no side panel. The code that the user's click or key runs to open it calls `globalThis.SillyBunnySidePanels.focusFloatingPanel(panel, { prefer })`, which takes the first shown control of its body that is no text field (`prefer` first), and Close when it has none. A panel that a saved setting opens at load is not given the focus. The call also records the control that opened the panel (or the trigger of its menu) for `returnFocusAfterFloatingClose()`, and a shown floating panel is a pane of F6 (`floatingPanelTarget()`).
- The chat moves with a transition only when a panel docks, changes side or leaves
  (`data-sb-dock-moving` on `#sheld`, set by `transitionChange()` in `sillybunny-motion.js`). A window
  resize never animates it.
- `git grep 'registerSidePanel('` lists the registered panels.

## Content Beside the Main Column

A Dialog or Window that shows something beside its main column, such as an illustration, is wider
by that width ([Dialogs](DESIGN.md#dialogs), Tiers). The tier width rules in
`css/sillybunny-theme.css` add `--sb-dialog-aside`, and `sillybunny-editor/dialog-aside.js` sets and
reads it (`writeDialogAside(surface, px)`, `readDialogAside(surface)`). A sheet ignores it, because
its width is the screen.

## Breakpoints

From `sillybunny-editor/breakpoints.js`. The conditions themselves are design rules
([Layout](DESIGN.md#4-layout), Breakpoints); use these constants in script, and the same condition in
`@media` in CSS.

- `OVERLAY_SHEET_QUERY`: `(max-width: 450px), (max-height: 360px)`. Alerts, Dialogs and Windows.
- `MENU_SHEET_QUERY`: `(max-width: 768px), (max-height: 360px)`. Menus, pickers and popovers
  (`openActionMenu`, `openPopover`, the shared picker, `presentMenuAsSheet`).
- `LAYOUT_MOBILE_QUERY`: `(max-width: 768px)`. Layout: the settings sidebar and the list editor
  collapse, and a side panel is a sheet. The message action row and touch target size follow
  `(pointer: coarse)` instead.
- `BOTTOM_BAR_COMPACT_QUERY`: `(max-width: 768px), (pointer: coarse) and (max-height: 450px)`. It
  switches the shell to its mobile bottom bar (`data-sb-mobile-ui-mode`).

## Testing Checklist

- Playwright starts its own server on a free port with a throwaway data root (see `AGENTS.md`,
  Commands). With `SILLYBUNNY_TEST_BASE_URL` set it uses that server instead, and it refuses
  `http://127.0.0.1:4444`, the default address of a normal install, outside CI unless
  `SILLYBUNNY_ALLOW_MAINTAINER_SERVER=1`. Never run a spec against a server that holds real data.
- Start the app with `bootApp(page, { writes: 'stubbed' })` from `tests/support/app/boot.js`.
  It stubs settings, chat, character, group, preset, secret and agent writes and hides toasts
  (`showToasts(page)` shows them again). Add your own `page.route` for any other write or
  destructive endpoint, and assert that Cancel never reaches it. The stubs are routes of the context, so a
  route of the page answers before them, whether you add it before or after the boot. End a catch-all
  handler with `route.fallback()`, not `route.continue()`, to keep the protection under it.
- In a route handler that reads the real response, use `fetchJsonOrSkip(route)` or
  `fetchBodyOrSkip(route, readBody)` from `tests/support/helpers/route-fetch.js`. A plain `route.fetch()`
  throws when the test ends while the request is still in flight.
- A spec that asserts motion sets `power_user.reduced_motion` to `false` through settings
  interception. With motion on, a closing `dialog.popup` keeps `[open]` with `[closing]` until it is
  removed, so match `:not([closing])`.
- Sizes: 1440×900 (floating), 390×844 (sheet) and 844×390. At 390px tall a landscape phone is not a
  sheet, because the height condition stops at 360px; use 360px or less to test the landscape sheet.
  Check menus, pickers and popovers at 768px and 769px wide too.
- The last content is reachable: scroll the body to the end, with and without the keyboard inset, and
  confirm the bottom bar does not cover the last row.
- Responses and focus follow [Dialogs](DESIGN.md#dialogs) (Headers, Keyboard, Destructive actions): assert the position
  of Cancel and the affirmative response, the focus of a destructive default, what Escape, a scrim
  click and a swipe resolve, that focus returns to the opener, and that Escape pops a page before it
  closes the frame.
- Suites to extend: in `tests/unit/`, `sillybunny-dialog`, `sillybunny-popup-frame`, `popup-contract`,
  `side-panel` and the `*-dialogs` adapter tests; in `tests/`, the `sillybunny-dialog-frame`,
  `sillybunny-dialog-tiers`, `popup-scroll`, `native-dialog-replacements`, `side-panel-engine` and
  `*-dialogs` e2e specs.
