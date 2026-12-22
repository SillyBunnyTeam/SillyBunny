# Testing: dialogs, motion and notifications

**Read this when you change:** `tests/support/helpers/dialog-pages.js`, `tests/support/helpers/toasts.js`, `tests/support/helpers/toast-theme-colours.js`, `tests/support/helpers/dialog-opening.js`, `tests/support/helpers/first-paint-probe.js`, `tests/e2e/home/welcome-transitions.e2e.js`, `tests/e2e/*/toast-*.e2e.js`, `tests/e2e/home/splash.e2e.js`, `tests/e2e/extensions/in-chat-agents-editor.e2e.js`, `tests/e2e/chat/chat-column-resize.e2e.js`, `tests/e2e/conversation/conversation-emoji-chooser.e2e.js`, `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js`.

## A message in front of the control

- **Rule:** At a phone width, dismiss an error notification before you click near the top of the window. A spec that needs a message to show leaves no other timed message in front of it; clear it, as `quietChatForSmoke` does.
- **Why:** An error stays until it is dismissed. At 390px its card covers the Home menu button or a Window's Close, and the click lands on Dismiss.
- **Guard:** none: `tests/e2e/home/home-windows.e2e.js` (`a window that fails to load…`) and `tests/e2e/extensions/pathfinder-settings.e2e.js` (`390px Pathfinder editor keeps…`) show the pattern.

## Stepped frames hide a late settle

- **Rule:** Test a slide in stepped frames (pause `document.getAnimations()`) and also in real time (`window.__live` in `tests/e2e/home/welcome-transitions.e2e.js`). Before you call `finish()`, filter the animations by `playState !== 'idle'`.
- **Why:** Paused frames hide a page that settles after the slide measured it. `finish()` on a cancelled animation revives it.
- **Guard:** `tests/e2e/home/welcome-transitions.e2e.js` (`Page transitions in real time`; it filters by `playState` before `finish()`).

## Reading a toast colour back

- **Rule:** Resolve a theme colour from the stylesheets with `tests/support/helpers/toast-theme-colours.js` and `tests/support/helpers/css-colour.js`. When you read the page, set `transition: none`, apply the theme's Custom CSS (Black Orange sets `--sb-accent` there), and paint a translucent colour over its surface first.
- **Why:** A theme read mid-fade gives a colour from the middle of the transition. A canvas `fillStyle` gamut-maps an `oklab()` colour, so it is not the pixel that the element paints.
- **Guard:** none: no test covers either point.

## Opening a dialog with a script click

- **Rule:** When a spec opens a dialog, sheet or menu with `evaluate(node => node.click())` and then checks where focus goes, call `focus()` on the opener first.
- **Why:** `openDialog` takes `document.activeElement` at open time and returns focus to it on close. A script `click()` does not move focus, so focus returns to `<body>`.
- **Guard:** none: no spec in the tree relies on this; `public/scripts/sillybunny-editor/dialog.js` is the code that causes it

## Closing a menu on a phone

- **Rule:** Close an item menu with Escape, not with a second click on its trigger, when a spec runs at a phone width.
- **Why:** Under `MENU_SHEET_QUERY` (768px wide or 360px high) the menu is a modal sheet (`aria-modal`) behind a backdrop button. The backdrop covers the trigger, so a second click on the trigger does not reach it.
- **Guard:** none: `tests/e2e/extensions/in-chat-agents-editor.e2e.js` closes with Escape or a second click, by case (widths 1440, 1024 and 768); nothing fails when a phone-width spec closes the menu the other way

## First-frame specs need motion on

- **Rule:** A spec that checks how a Popup looks in its first frames boots with `MOTION` (`reducedMotion: 'no-preference'`) from `tests/support/helpers/dialog-opening.js`, or calls `motionOn()` from `tests/support/helpers/first-paint-probe.js`. A call to `page.emulateMedia()` alone leaves `body.reduced-motion` set. Call `warmUpPopups()` first.
- **Why:** With reduced motion, `onOpen` runs in the same task as `show()`, so the jump never shows. The first Popup of a page can open without its animation in WebKit.
- **Guard:** `tests/support/helpers/dialog-opening.js` (`installOpeningSampler` fails when `body.reduced-motion` is set). The helper `bootMiscDialogs` in `tests/support/helpers/misc-dialogs.js` defaults to `reducedMotion: 'reduce'`.

## A sample inside the opening phase cannot wait for a frame

- **Rule:** To record a Popup while it opens, sample in the end of its opening phase: `startPaintProbe()` wraps `removeAttribute('opening')` on the dialog. Do not count on the first `requestAnimationFrame` coming inside the phase.
- **Why:** `runAfterAnimation` ends the phase with a 500 ms timer, whether the animation ran or not. Under load WebKit can delay the first frame past that.
- **Guard:** partial: `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`, which fails when the first sample is not opening; only a late first frame shows the case.

## A box read while a list editor's detail slides

- **Rule:** After a row opens the detail of a list editor, wait until `.sb-list-editor__detail--travelling` is gone before you read the boxes of its header (`toHaveCount(0)`). Do not poll a coordinate against a threshold.
- **Why:** The detail keeps that class while its spring runs. Its header still moves when the coordinate passes a threshold, so two reads differ by pixels, and under load both can fall in one frame and agree.
- **Guard:** `tests/e2e/editors/persona-editor.e2e.js` (`the editor header holds Save and the menu at 320px…`), `tests/e2e/editors/prompt-editor-frame.e2e.js`

## A toast container glides by a transition of its own

- **Rule:** Before a spec reads the box of a toast or a notification, wait until the placement has been written for the bar and the containers and the messages have no unfinished animation (`settled()` in `tests/e2e/conversation/toast-conversation-composer.e2e.js`). Do not count the animations of the messages alone.
- **Why:** A bar that moves makes the container glide with a transition that starts a moment later, and the animations of the messages do not list it.
- **Guard:** partial: `tests/e2e/conversation/toast-conversation-composer.e2e.js`; no test makes the bar move while a toast is shown.

## Layout transitions in specs

- **Rule:** To prove that a resize starts no transition, count `transitionrun` events on the element, as `tests/e2e/chat/chat-column-resize.e2e.js` does. Do not read a box two frames later.
- **Why:** Under load `setViewportSize` can return after a 250 ms transition has ended, so a late box read sees nothing.
- **Guard:** `tests/e2e/chat/chat-column-resize.e2e.js` (`qaTransitions` stays empty after a resize)

## A reduced-motion rule that the theme's global rule hides

- **Rule:** Test a component's own `@media (prefers-reduced-motion: reduce)` rule with the theme's global rule removed from the CSSOM, and assert that a rule was removed (`removeGlobalReducedMotionRules()` in `tests/e2e/home/splash.e2e.js`).
- **Why:** The global rule sets `animation: none !important` on every element, so a component rule that loses on specificity still looks right.
- **Guard:** partial: `tests/e2e/home/splash.e2e.js` covers the splash letters, sparkles and dots. Other components have no such check.

## An element that only its animation shows

- **Rule:** Make the finished state the base style, and let the animation only hold the element hidden until its turn (a `backwards` fill with `steps(1, end)`), as `public/css/loader.css` does. Do not use a `forwards` fill to reveal it.
- **Why:** The theme's global reduced-motion rule and `body.reduced-motion *` remove a `forwards` fill, so an element that starts hidden stays hidden.
- **Guard:** partial: `tests/e2e/home/splash.e2e.js` adds `body.reduced-motion` mid-reveal and expects every letter and sparkle visible. Other components have no such check.

## A live slide is judged by its states and its schedule

- **Rule:** In a real-time test of a slide, read each motion's start and end on the document timeline (`scheduledSlideLength()`), and require the page part-way in each frame that the motion's own curve puts part-way. Do not count frames.
- **Why:** The frame rate and a late first frame belong to the machine: a loaded WebKit paints one frame inside the slide. A schedule does not move.
- **Guard:** `tests/e2e/home/welcome-transitions.e2e.js` (`expectLiveSlide()`, `Shared page chain`)

## An animation that a step starts is counted when it starts

- **Rule:** To prove that a step plays or skips a motion, wrap `Element.prototype.animate` before the step and count the calls on its nodes, as `recordAnimations()` in `tests/e2e/editors/character-editor-rendering.e2e.js` does. Do not read `getAnimations()` after the step.
- **Why:** The motion of an earlier step can still be running and counts as this one, and a motion of this step can already be over when a slow page reads it.
- **Guard:** partial: `tests/e2e/editors/character-editor-rendering.e2e.js`, `tests/e2e/lists/character-folders.e2e.js` (the reduced-motion click); a new spec that reads `getAnimations()` is not found.

## A box read while a menu opens is scaled

- **Rule:** Read a rect, an offset or a gap of a popover or sheet after its animations have finished: `getAnimations({ subtree: true })`, then `finished` (`readIconGap()` in `tests/e2e/mobile/action-menu-viewport.e2e.js`).
- **Why:** A popover opens by scaling from 0.96, so a rect read while it runs is scaled. A 6 px gap reads as 5.5 px, and only a slow page is still inside the motion.
- **Guard:** partial: `tests/e2e/mobile/action-menu-viewport.e2e.js` (`keeps the same gap between its icon and its label`); another spec that reads a rect of a menu is not found.

## A slide that reports finished still has its transform

- **Rule:** Before a spec reads a box of a dialog, sheet or toast that slid in, wait for the `finished` promise of each finite animation in it, as well as for `playState` (`dialogSettled()` and `settled()` in `tests/e2e/dialogs/toast-over-dialog.e2e.js`).
- **Why:** WebKit reports a slide as `finished` while the element still has the transform of its last frame. The page drops that transform when `finished` resolves, so an earlier read is off by pixels.
- **Guard:** `tests/e2e/dialogs/toast-over-dialog.e2e.js` (`a tall sheet with an action row…`, `a toast is never drawn at a wrong place…`), `tests/e2e/conversation/conversation-emoji-chooser.e2e.js` (`the chooser is a bottom sheet…`)

## A sheet that is closing is still in the DOM

- **Rule:** When a spec closes a sheet and then opens another that a shared selector names, wait for the first to leave the DOM (`toHaveCount(0)`) before the next `toBeVisible()`.
- **Why:** A closing sheet stays in the DOM, `inert` and `hidden`, until its exit animation ends, so a selector such as `.sb-action-sheet:has(.sb-emoji-chooser)` names two elements and the strict-mode check fails at once.
- **Guard:** partial: `tests/e2e/conversation/conversation-emoji-chooser.e2e.js` (`falls back to the "+" menu…`); another spec that reopens a sheet is not found.

## A frame sample cannot wait for a short window of a motion

- **Rule:** To act while a motion is near its end, or after one of its parts has ended, `pause()` the motions and set `currentTime`. Pause the motions that the action starts in a wrapper of `Element.prototype.animate`, and release them in a frame that saw the state.
- **Why:** A starved WebKit page draws frames further apart than the window, so no sample lands in it.
- **Guard:** `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js` (`a height motion that outlasts the slide…`)
