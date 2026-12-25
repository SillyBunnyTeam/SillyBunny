# Bars and fit decisions

**Read this when you change:** `public/scripts/sillybunny-home/footer-fit.js`, `public/scripts/sillybunny-tabs.js` (`fitTopbar`), `public/scripts/sillybunny-mobile-bottom-bar.js` (`createBottomChatBarController`), `public/scripts/sillybunny-editor/list-header.js` (`watchHeaderButton`), `public/scripts/sillybunny-prompt-editor.js` (`fitHeader`), `public/scripts/extensions/guided-generations/index.js`, `public/css/sillybunny-tabs.css`, `public/css/sillybunny-home.css`.

## Measuring whether a label or control fits

- **Rule:** Decide that something fits by measuring, never by a width breakpoint. Start every pass from the unfolded form with the labels shown. Read the widths in one pass and write the result in one pass inside an animation frame. Never read the state on screen.
- **Why:** A label's width follows `--fontScale` and the translation. A verdict that reads its own result flips between states or loops the `ResizeObserver`.
- **Guard:** `tests/unit/home/sillybunny-home-footer-fit.test.js`, `tests/unit/home/sillybunny-home-header-fit.test.js`, `tests/e2e/chat/composer-bar-fold.e2e.js` (bottom bar: one row at every width, folds in order)

## The natural width of a title above a subtitle

- **Rule:** Do not read `scrollWidth` for the width of a name that shares a column with other text. While the name is whole, measure its text with a `Range`, as `textWidth()` in `list-header.js` does.
- **Why:** A wider subtitle stretches the title's box, and then `scrollWidth` is the width of the subtitle. The Agents list hid its Filter button with 30px to spare.
- **Guard:** `tests/unit/lists/sillybunny-list-header.test.js` ("a subtitle that is wider than the name takes no room from the button"), `tests/e2e/extensions/in-chat-agents-editor.e2e.js` ("every ordered header popup pair replaces the previous surface")

## The width that a folded form needs

- **Rule:** Compute the minimum width of a folded form (a stacked footer needs the widest label, the buttons, the padding and the borders) from the labels and computed style alone. Publish it as a custom property (`--sb-home-card-need`) that the grid uses as its minimum track.
- **Why:** A need read from the container's width makes the grid and the fit chase each other. At 200% text a label ends in an ellipsis.
- **Guard:** `tests/unit/home/sillybunny-home-footer-fit.test.js`, `tests/e2e/home/home-layout.e2e.js`

## Fractional widths in fit code

- **Rule:** Compare a room with the sizes that must fit using widths with their fraction: `getComputedStyle(element).width` plus the edges for `content-box`, as `layoutWidth()` does. Do not use `clientWidth` or `offsetWidth`.
- **Why:** A column is a fraction of the window. Rounded widths keep a button that is 0.2px too wide, and the row wraps at one window width and not at its neighbours.
- **Guard:** `tests/e2e/chat/composer-bar-fold.e2e.js` (row stays on one row and the composer keeps its height at 0.1, 0.25 and 0.5px under each fold)

## Cached fit thresholds

- **Rule:** If a fit caches thresholds, key the cache on every input that changes a width (scales, compact mode, search state, button count, `--fontScale`). Watch the foldable controls with a `ResizeObserver` for what the key cannot see. A folded control reports no size, so skip it.
- **Why:** A theme or a custom CSS rule can change a button's width without changing the key, and the bar then folds on old thresholds.
- **Guard:** `tests/unit/chat/sillybunny-bottom-chat-bar.test.js` guards every cache-key input and the button `ResizeObserver` that drops the cache.

## Controls added to the top bar

- **Rule:** Add a top bar control as a child of a `.sb-topbar-group`, because the fit observes `:scope > .sb-topbar-group > *`. Hide it with `display: none`, not with zero width.
- **Why:** An unobserved control queues no fit when its size changes. A control with zero width still adds its gap to the group.
- **Guard:** `tests/e2e/settings/topbar-layout.e2e.js` (`builds the bar of two groups and the title, and hides a control with display none and not with zero width`; desktop and phone). No test reproduces the fit that a stray control skips.

## Upstream `.menu_button` width in a bar

- **Rule:** Give a `.menu_button` in a flex bar that sets no width of its own `width: auto`. Upstream sets `.menu_button { width: min-content }` in `public/style.css`.
- **Why:** The label wraps one word per line, and a one-digit chip is as wide as its glyph.
- **Guard:** partial: `tests/e2e/dialogs/sillybunny-overlays.e2e.js` (`mass delete`: chip width floor, footer label on one line), `tests/e2e/extensions/debugger-report-actions.e2e.js` cover those bars only.

## A layout threshold that follows the text size

- **Rule:** In an `@container` condition, write a threshold that must follow the text size in `em`, not `px`. The Home tiles use `calc(15em + 40px)` for this (`public/css/sillybunny-home.css`).
- **Why:** In a container query, `em` is the container's font size, so it moves with `--fontScale`. A `px` threshold at 200% text lets three tiles share a phone row and cut their titles.
- **Guard:** partial: the `home-page` surface in `tests/support/helpers/dialog-accessibility-surfaces.js` (no clipped labels at 200% text)
